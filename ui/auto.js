'use strict';
// Scheduled tasks: the page, the results inbox, chains, and saving a computer
// task to repeat.
const Auto = (() => {
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const WHEN = { hourly: 'Every hour', daily: 'Every day', weekly: 'Every week', change: 'When a file changes', pull: 'After git pull', chain: 'Only after another task' };

  const describe = (t) => (t.every === 'daily' ? `every day at ${t.time}` : t.every === 'weekly' ? `${DAYS[t.day]}s at ${t.time}` : (WHEN[t.every] || t.every).toLowerCase());

  /** A task's run has ended: file the result, tell the phone, start what follows. */
  async function finished(state, msg) {
    const task = state.task;
    if (!task) return;
    state.task = null;
    const ok = !msg.is_error && msg.subtype === 'success';
    const entry = { id: crypto.randomUUID(), task: task.name, chat: state.id, cwd: state.cwd, at: Date.now(), ok, text: String(msg.result || (msg.errors || []).join('\n') || '').slice(0, 2000), read: false };
    await saveSettings({ inbox: [entry, ...settings.inbox].slice(0, 50) });
    // Its own edits must not start it again.
    await call('task:done', task.id);
    if (settings.ntfyUrl) call('phone:notify', `Xenon task "${task.name}" ${ok ? 'finished' : 'failed'}.`).catch((e) => toast(String(e)));
    const next = ok && settings.tasks.find((t) => t.id === task.then && t.enabled);
    const depth = state.chain || 0;
    if (next && depth < 10) runTask(next, depth + 1);
  }

  /** The next seven days, with what will run on each. */
  function week(tasks) {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    return h('div', { class: 'week' }, [...Array(7)].map((_, i) => {
      const day = new Date(start.getTime() + i * 86400000 + 43200000);
      const due = tasks.filter((t) => t.enabled && (t.every === 'daily' || (t.every === 'weekly' && t.day === day.getDay()))).sort((a, b) => a.time.localeCompare(b.time));
      const hourly = tasks.filter((t) => t.enabled && t.every === 'hourly').length;
      return h('div', { class: i ? 'day' : 'day today' }, h('b', {}, day.toLocaleDateString([], { weekday: 'short', day: 'numeric' })),
        hourly ? h('small', {}, `↻ ${hourly} hourly`) : null, ...due.map((t) => h('small', { title: t.prompt }, `${t.time} ${t.name}`)));
    }));
  }

  function page(root, ctx, title, render) {
    const s = ctx.settings();
    const button = (label, run, cls) => h('button', { class: cls, onclick: run }, label);
    const save = async (tasks) => { await ctx.save({ tasks }); render(); };
    const name = h('input', { type: 'text', placeholder: 'Task name' });
    const prompt = h('textarea', { rows: 3, placeholder: 'Prompt to run' });
    const every = h('select', {}, Object.entries(WHEN).map(([v, label]) => h('option', { value: v }, label)));
    every.value = 'daily';
    const day = h('select', {}, DAYS.map((d, i) => h('option', { value: i }, d)));
    const time = h('input', { type: 'time', value: '09:00' });
    const then = h('select', {}, h('option', { value: '' }, 'Then: nothing'), s.tasks.map((t) => h('option', { value: t.id }, `Then run: ${t.name}`)));
    const sync = () => { day.hidden = every.value !== 'weekly'; time.hidden = !['daily', 'weekly'].includes(every.value); };
    every.addEventListener('change', sync);
    sync();

    const unread = s.inbox.filter((r) => !r.read).length;
    root.append(title('Scheduled tasks'),
      h('p', { class: 'dim' }, `Tasks run while Xenon is open or in the tray, and use your usual permission prompts. New ones run in ${ctx.cwd() || 'your home folder'}.`),
      week(s.tasks),
      ...s.tasks.map((t) => h('div', { class: 'card' }, h('div', {}, h('b', {}, t.name),
        h('p', {}, `${describe(t)}${t.then && s.tasks.some((x) => x.id === t.then) ? ` → then ${s.tasks.find((x) => x.id === t.then).name}` : ''} — ${t.prompt}`)),
      button('Run now', () => ctx.runTask(t)),
      button(t.enabled ? 'Pause' : 'Resume', () => save(s.tasks.map((x) => (x.id === t.id ? { ...x, enabled: !x.enabled, mark: '' } : x)))),
      button('Delete', () => save(s.tasks.filter((x) => x.id !== t.id)), 'danger'))),
      h('h3', {}, 'New task'),
      h('div', { class: 'form' }, name, prompt, every, day, time, then, button('Add', () => {
        if (!name.value.trim() || !prompt.value.trim()) return toast('A task needs a name and a prompt.');
        if (['change', 'pull'].includes(every.value) && !ctx.cwd()) return toast('Pick a project folder first: that is what gets watched.');
        return save([...s.tasks, { id: crypto.randomUUID(), name: name.value.trim(), prompt: prompt.value.trim(), every: every.value, day: Number(day.value), time: time.value, then: then.value, cwd: ctx.cwd(), enabled: true, created: Date.now() }]);
      }, 'primary')),
      h('h3', {}, `Results${unread ? ` (${unread} new)` : ''}`),
      s.inbox.length ? h('div', { class: 'form' },
        button('Mark all read', async () => { await ctx.save({ inbox: s.inbox.map((r) => ({ ...r, read: true })) }); render(); }),
        button('Clear', async () => { await ctx.save({ inbox: [] }); render(); })) : h('p', { class: 'dim' }, 'When a task finishes, what it said lands here.'),
      ...s.inbox.map((r) => h('details', { class: `result${r.read ? '' : ' unread'}`, ontoggle: (e) => {
        if (e.target.open && !r.read) { r.read = true; e.target.classList.remove('unread'); ctx.save({ inbox: s.inbox }); }
      } }, h('summary', {}, `${r.ok ? '✓' : '✗'} ${r.task} · ${new Date(r.at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}`), h('pre', {}, r.text || '(no reply)'))));
  }

  /** Turn the computer actions of a chat into a prompt that can be run again. */
  async function record(state) {
    const steps = (state?.chat.entries || []).flatMap((e) => (e.type === 'assistant' ? e.message.content || [] : []))
      .filter((b) => b.type === 'tool_use' && b.name.startsWith('mcp__computer__') && !b.name.endsWith('screenshot'));
    if (!steps.length) return toast('This chat has no computer actions to save.');
    const asked = state.chat.entries.find((e) => e.type === 'user')?.message.content.find((b) => b.type === 'text')?.text || state.title;
    const lines = steps.slice(0, 80).map((b, i) => `${i + 1}. ${b.name.split('__').pop()} ${JSON.stringify(b.input)}`);
    const text = `Do this task on my computer again: ${asked}\n\nThis is what worked last time. Follow it, but take a screenshot before each step and adjust if the screen looks different (positions may have moved). Stop and tell me if something unexpected appears.\n\n${lines.join('\n')}`;
    await saveSettings({ prompts: [...settings.prompts, { id: crypto.randomUUID(), name: `Repeat: ${state.title.slice(0, 40)}`, text }] });
    toast('Saved. Run it again from Commands (Ctrl+K).');
  }

  return { page, finished, record };
})();
