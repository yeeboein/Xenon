'use strict';
// Safety settings: private folders, sandbox, project rules, the record of what ran.
const Safety = (() => {
  const short = (p) => shortPath(p);

  function rows(s, ctx, row, redraw) {
    const save = (patch) => ctx.save(patch).then(redraw);
    const sandbox = row('Sandbox commands', 'Shell commands can only write inside the project and need permission to leave the sandbox. Needs bubblewrap and socat; new sessions.',
      h('input', { type: 'checkbox', checked: s.sandbox, onchange: (e) => save({ sandbox: e.target.checked }) }));
    const folders = row('Private folders', 'One per line, such as ~/Documents/taxes. Claude is refused reading or editing them. Without the sandbox a determined shell command could still reach them.',
      h('textarea', { rows: 2, placeholder: '~/private', value: s.privateFolders, onchange: (e) => save({ privateFolders: e.target.value }) }));
    let limit = null;
    if (s.autoBash) {
      const select = h('select', { onchange: (e) => save({ autoBashMinutes: Number(e.target.value), autoBashUntil: Number(e.target.value) ? Date.now() + Number(e.target.value) * 60000 : 0 }) },
        [[0, 'Never'], [15, '15 minutes'], [60, '1 hour'], [480, '8 hours']].map(([v, t]) => h('option', { value: v, selected: s.autoBashMinutes === v }, t)));
      const left = s.autoBashUntil ? Math.max(0, Math.round((s.autoBashUntil - Date.now()) / 60000)) : 0;
      limit = row('Stop auto-approving after', left ? `${left} minute(s) left. Then Claude asks again.` : 'Puts the question back by itself after a while.', select);
    }
    return [limit, sandbox, folders];
  }

  function section(cwd) {
    const log = h('pre', { class: 'log', hidden: true });
    const rules = h('div');
    const editRules = async () => {
      if (rules.childElementCount) return rules.replaceChildren();
      if (!cwd || cwd === settings.home) return toast('Choose a project folder first.');
      const current = await call('rules:get', cwd);
      const box = (key, label) => ({ key, el: h('textarea', { class: 'wide short', spellcheck: false, value: current[key].join('\n'), placeholder: label }) });
      const boxes = [box('allow', 'Bash(npm test:*)'), box('ask', 'Bash(git push:*)'), box('deny', 'Read(./.env)')];
      rules.replaceChildren(
        h('p', { class: 'dim' }, `Rules for ${short(cwd)}, saved in .claude/settings.local.json. One rule per line.`),
        h('b', {}, 'Always allow'), boxes[0].el, h('b', {}, 'Always ask'), boxes[1].el, h('b', {}, 'Never'), boxes[2].el,
        h('div', { class: 'form' }, h('button', { class: 'primary', onclick: async () => {
          await call('rules:set', { cwd, rules: Object.fromEntries(boxes.map((b) => [b.key, b.el.value.split('\n')])) });
          toast('Saved. New sessions follow these rules.');
          rules.replaceChildren();
        } }, 'Save rules')));
    };
    return h('section', {},
      h('h3', {}, 'Rules and records'),
      h('div', { class: 'sheet' },
        h('div', { class: 'form' },
          h('button', { onclick: () => editRules().catch((e) => toast(String(e))) }, 'Rules for this project'),
          h('button', { onclick: async () => {
            log.hidden = !log.hidden;
            if (!log.hidden) { log.textContent = await call('audit:read') || 'Nothing yet.'; log.scrollTop = log.scrollHeight; }
          } }, 'What Claude has run')),
        rules, log));
  }

  return { rows, section };
})();
