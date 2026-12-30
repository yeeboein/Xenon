'use strict';
// Context, plan limits, cost and token history.
const Usage = (() => {
  const num = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n || 0));
  const LABELS = { five_hour: '5-hour limit', seven_day: 'Weekly limit', seven_day_opus: 'Weekly Opus limit', seven_day_sonnet: 'Weekly Sonnet limit' };

  function meter(label, percent, detail, warn = true) {
    const p = Math.max(0, Math.min(100, percent || 0));
    return h('div', { class: 'meter' },
      h('div', { class: 'meter-top' }, h('span', {}, label), h('small', {}, detail || `${Math.round(p)}%`)),
      h('div', { class: 'track' }, h('div', { class: warn && p >= 90 ? 'fill high' : 'fill', style: `width:${p}%` })));
  }

  const resets = (when) => {
    const date = new Date(typeof when === 'number' ? when * 1000 : when);
    return Number.isNaN(date.getTime()) ? '' : ` · resets ${date.toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}`;
  };

  /** Limits as reported on request (percentages) or seen while working (fractions). */
  function limitMeters(fresh, seen) {
    const source = fresh ? [fresh, 1] : seen ? [seen, 100] : null;
    if (!source) return [];
    return Object.entries(source[0])
      .filter(([, w]) => w && typeof w.utilization === 'number')
      .map(([key, w]) => {
        const p = w.utilization * source[1];
        return meter(LABELS[key] || key.replace(/_/g, ' '), p, `${Math.round(p)}%${resets(w.resets_at ?? w.resetsAt)}`);
      });
  }

  async function page(root, ctx) {
    const limits = h('div', {}, h('p', { class: 'dim' }, 'Checking…'));
    const session = h('div');
    const days = h('div');
    root.append(h('h2', {}, 'Usage'), h('h3', {}, 'Plan limits'), limits, h('h3', {}, 'This session'), session, h('h3', {}, 'Tokens, last 30 days'), days);

    const state = ctx.current();
    const ask = (subtype) => call('session:control', { key: state.key, request: { subtype } }).catch(() => null);

    call('usage:plan').catch(() => null).then((plan) => {
      const meters = limitMeters(plan?.rate_limits, ctx.settings().limits);
      limits.replaceChildren(...(meters.length ? meters : [h('p', { class: 'dim' }, 'No plan limits reported. They appear for subscription accounts after a task has run.')]));
    });

    call('usage:history').then((rows) => {
      const max = Math.max(1, ...rows.map((r) => r.input + r.output));
      days.replaceChildren(...(rows.length ? rows.slice().reverse().map((r) => meter(
        new Date(r.day).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }),
        ((r.input + r.output) / max) * 100,
        `${num(r.input)} in · ${num(r.output)} out · ${num(r.cached)} cached`, false)) : [h('p', { class: 'dim' }, 'No saved sessions yet.')]));
    });

    if (!state?.alive) {
      session.replaceChildren(h('p', { class: 'dim' }, 'Send a message in a session to see its context and cost.'));
      return;
    }
    const [context, usage] = await Promise.all([ask('get_context_usage'), ask('get_usage')]);
    const parts = [];
    if (context) {
      parts.push(meter('Context window', context.percentage, `${num(context.totalTokens)} of ${num(context.maxTokens)}`),
        h('div', { class: 'breakdown' }, context.categories.filter((c) => c.kind === 'used').map((c) => h('div', {}, h('span', {}, c.name), h('small', {}, num(c.tokens))))));
    }
    const s = usage?.session;
    if (s) {
      parts.push(h('p', { class: 'dim' }, `Estimated cost at API prices: $${s.total_cost_usd.toFixed(3)} · ${s.total_lines_added} lines added, ${s.total_lines_removed} removed`),
        h('div', { class: 'breakdown' }, Object.entries(s.model_usage).map(([m, u]) => h('div', {}, h('span', {}, m), h('small', {}, `${num(u.inputTokens + u.cacheCreationInputTokens)} in · ${num(u.outputTokens)} out · ${num(u.cacheReadInputTokens)} cached`)))));
    }
    session.replaceChildren(...(parts.length ? parts : [h('p', { class: 'dim' }, 'This version of the CLI did not report usage.')]));
  }

  return {
    page(...args) {
      const made = page(...args);
      Promise.resolve(made).then(() => Fun.recap()).then((section) => args[0].append(section));
      return made;
    },
  };
})();
