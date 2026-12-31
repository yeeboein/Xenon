'use strict';
// Undo and edit, diff review, preview, replay, palette, compare and mascot moods.
// Loaded before app.js; everything here runs only after the app has started.

// ---------- edit, undo ----------

/** Branch the conversation just before a message and put its text back in the box. */
function editMessage(chat, meta) {
  const source = open.get(chat.key);
  if (!source) return false;
  if (source.running) { toast('Wait for the current task to finish, or stop it first.'); return false; }
  const fork = !!(meta.anchor && source.id);
  if (!fork && meta.index > 0) { toast('This message cannot be branched from.'); return false; }
  const state = newState(source.cwd, {
    title: `${source.title} (edited)`, mode: source.mode, model: source.model,
    forkFrom: fork ? source.id : '', resumeAt: fork ? meta.anchor : '',
  });
  chat.entries.slice(0, meta.index).forEach((e) => state.chat.replay(e));
  show(state);
  input.value = meta.text;
  autosize();
  input.focus();
  return true;
}

async function undoTo(meta) {
  const files = await call('checkpoint:changes', { cwd: meta.cwd, tree: meta.tree });
  if (!files.length) { toast('No files have changed since that message.'); return; }
  const list = files.slice(0, 15).map((f) => `${f.status} ${f.file}`).join('\n');
  if (!confirm(`Put ${files.length} file(s) back as they were before this message?\nThis also reverts your own edits made since then.\n\n${list}${files.length > 15 ? '\n…' : ''}`)) return;
  const done = await call('checkpoint:restore', { cwd: meta.cwd, tree: meta.tree });
  const note = h('div', { class: 'note' }, `Restored ${done.count} file(s). `, h('button', {
    onclick: async () => { await call('checkpoint:restore', { cwd: meta.cwd, tree: done.before }); note.textContent = 'Undo reversed.'; refreshPanel(); },
  }, 'Redo'));
  current?.chat.add(note);
  refreshPanel();
}

// ---------- changes panel: review comments, commit, push ----------

const review = new Map(); // folder -> [{ file, line, side, code, note }]

function reviewDiff(cwd, text) {
  const comments = review.get(cwd) || [];
  let file = '';
  let line = 0;
  let oldLine = 0;
  let inHunk = false;
  const rows = [];
  for (const raw of text.split('\n')) {
    let cls = '';
    let target = null;
    if (raw.startsWith('diff --git')) { inHunk = false; file = raw.replace(/^diff --git a\/.* b\//, ''); cls = 'file'; }
    else if (raw.startsWith('@@')) {
      const m = raw.match(/-(\d+)(?:,\d+)? \+(\d+)/);
      [oldLine, line] = m ? [Number(m[1]), Number(m[2])] : [0, 0];
      inHunk = true;
      cls = 'hunk';
    } else if (inHunk && raw.startsWith('-')) { cls = 'del'; target = { file, line: oldLine++, side: 'removed', code: raw.slice(1) }; }
    else if (inHunk && raw.startsWith('+')) { cls = 'add'; target = { file, line: line++, side: 'new', code: raw.slice(1) }; }
    else if (inHunk && raw.startsWith(' ')) { target = { file, line: line++, side: 'new', code: raw.slice(1) }; oldLine++; }
    const row = h('span', { class: `${cls}${target ? ' can-comment' : ''}` }, `${raw}\n`);
    if (target) row.addEventListener('click', () => commentOn(cwd, row, target));
    rows.push(row);
    const mine = target && comments.find((c) => c.file === target.file && c.line === target.line && c.side === target.side);
    if (mine) rows.push(h('span', { class: 'comment' }, `💬 ${mine.note}\n`));
  }
  return h('pre', { class: 'diff review' }, rows);
}

function commentOn(cwd, row, target) {
  if (row.nextElementSibling?.matches('input')) return;
  const field = h('input', { type: 'text', class: 'comment-input', placeholder: 'Comment on this line, then press Enter' });
  field.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); field.remove(); }
    if (e.key !== 'Enter' || !field.value.trim()) return;
    const rest = (review.get(cwd) || []).filter((c) => !(c.file === target.file && c.line === target.line && c.side === target.side));
    review.set(cwd, [...rest, { ...target, note: field.value.trim() }]);
    field.remove(); // a focused box would stop the repaint
    refreshPanel();
  });
  row.after(field);
  field.focus();
}

function sendReview(cwd) {
  const comments = review.get(cwd) || [];
  const text = `Please address these review comments:\n\n${comments.map((c) => `- ${c.file}:${c.line}${c.side === 'removed' ? ' (removed line)' : ''} \`${c.code.trim().slice(0, 100)}\`\n  ${c.note}`).join('\n')}`;
  review.delete(cwd);
  send(text, current?.cwd === cwd ? current : newState(cwd));
}

async function changesPanel(body, cwd) {
  const d = await call('project:diff', cwd);
  if (panel !== 'changes') return;
  if (!d.repo) { body.replaceChildren(h('p', { class: 'dim' }, 'This folder is not a git repository.')); return; }
  // A repaint must not throw away a half-written comment or commit message.
  if (document.activeElement?.matches('.comment-input, .commit-message') && body.contains(document.activeElement)) return;
  const comments = review.get(cwd) || [];
  const message = h('textarea', { class: 'commit-message', rows: 2, placeholder: 'Commit message', value: body.dataset.cwd === cwd ? $('.commit-message', body)?.value || '' : '' });
  body.dataset.cwd = cwd;
  const busy = (label, fn) => h('button', { onclick: async (e) => { const b = e.currentTarget; b.disabled = true; try { await fn(); } finally { b.disabled = false; } } }, label);
  const report = (r, ok) => toast(r.ok ? `${ok}\n${r.out.trim().slice(-300)}` : r.err.trim().slice(0, 500));
  const flip = (key, label) => h('button', { class: settings[key] ? 'pill on' : 'pill', onclick: async () => { await saveSettings({ [key]: !settings[key] }); refreshPanel(); } }, label);
  const view = settings.reviewEdits ? await Code.review(cwd) : d.diff ? (settings.sideBySide ? Code.sideBySide(d.diff) : reviewDiff(cwd, d.diff)) : '';
  if (panel !== 'changes') return;
  body.replaceChildren(
    h('div', { class: 'form' }, flip('sideBySide', 'Side by side'), flip('reviewEdits', 'Accept or reject')),
    h('div', { class: 'form' }, message),
    h('div', { class: 'form' },
      busy('Write message', async () => { message.value = await call('git:suggest', cwd); }),
      busy('Commit all', async () => { await call('git:commit', { cwd, message: message.value }); message.value = ''; toast('Committed'); await refreshPanel(); }),
      busy('Push', async () => { if (confirm('Push the current branch to origin?')) report(await call('git:push', cwd), 'Pushed'); }),
      busy('Create PR', async () => { if (confirm('Create a pull request for the current branch?')) report(await call('git:pr', cwd), 'Pull request created'); })),
    comments.length ? h('div', { class: 'form' }, h('button', { class: 'primary', onclick: () => sendReview(cwd) }, `Send ${comments.length} comment(s)`)) : '',
    d.status ? h('pre', {}, d.status) : h('p', { class: 'dim' }, 'No uncommitted changes.'),
    view,
  );
}

// ---------- live preview ----------

function buildPreview() {
  const box = $('#preview');
  if (box.childElementCount) return;
  const url = h('input', { type: 'text', value: settings.previewUrl });
  const frame = h('iframe', { sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups', title: 'Preview' });
  const go = () => {
    let target = url.value.trim();
    if (/^\d+$/.test(target)) target = `http://localhost:${target}`;
    if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(target)) { toast('Preview only loads http://localhost pages.'); return; }
    url.value = target;
    frame.src = target;
    saveSettings({ previewUrl: target });
  };
  url.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  const shoot = async () => {
    const r = frame.getBoundingClientRect();
    const data = await call('preview:capture', { x: r.x, y: r.y, width: r.width, height: r.height });
    addImage(data, 'preview.png');
  };
  const running = h('div', { class: 'ports' });
  box.append(h('div', { class: 'form' }, url, h('button', { onclick: go }, 'Load'), h('button', { onclick: shoot }, 'Send screenshot to chat')), running, frame);
  Ports.show(running, (port) => { url.value = port; go(); });
}

// ---------- computer use replay ----------

async function replayPanel(body) {
  const runs = await call('replay:list');
  if (panel !== 'replay') return;
  body.dataset.cwd = '';
  if (!runs.length) { body.replaceChildren(h('button', { onclick: () => Auto.record(current) }, 'Save this chat’s computer task to repeat'), h('p', { class: 'dim' }, 'Nothing recorded yet. Computer use actions from the last week show up here.')); return; }
  const view = h('div', { class: 'shot' });
  const open1 = async (run, step) => {
    if (!step.shot) return;
    const img = h('img', { alt: 'screen at this step' });
    img.addEventListener('load', () => {
      if (step.args.x === undefined) return;
      view.append(h('span', { class: 'marker', style: `left:${(step.args.x / img.naturalWidth) * 100}%;top:${(step.args.y / img.naturalHeight) * 100}%` }));
    });
    img.src = `data:image/png;base64,${await call('replay:image', { run, file: step.shot })}`;
    view.replaceChildren(img);
  };
  body.replaceChildren(
    h('div', { class: 'form' }, h('button', { onclick: () => Auto.record(current) }, 'Save this chat’s computer task to repeat'), h('button', { class: 'danger', onclick: async () => { await call('replay:clear'); refreshPanel(); } }, 'Delete recordings')),
    view,
    ...runs.flatMap((r) => [h('div', { class: 'group' }, new Date(r.steps[0].t).toLocaleString()),
      ...r.steps.map((s) => h('button', { class: 'file', onclick: () => open1(r.run, s) },
        `${new Date(s.t).toLocaleTimeString()}  ${s.action}  ${s.args.text ?? s.args.keys ?? (s.args.x === undefined ? '' : `${s.args.x}, ${s.args.y}`)}`))]),
  );
}

// ---------- export, prompts, compare ----------

async function exportChat(state) {
  const lines = [`# ${state.title}`, ''];
  for (const e of state.chat.entries) {
    const blocks = typeof e.message.content === 'string' ? [{ type: 'text', text: e.message.content }] : e.message.content || [];
    for (const b of blocks) {
      if (b.type === 'text') lines.push(e.type === 'user' ? '## You' : '## Assistant', '', b.text, '');
      else if (b.type === 'tool_use') lines.push(`> **${b.name}** ${state.chat.toolSummary(b.name, b.input)}`.replace(/\n/g, ' '), '');
    }
  }
  const saved = await call('chat:export', { name: state.title, text: lines.join('\n') });
  if (saved) toast(`Saved to ${saved}`);
}

async function savePrompt() {
  const text = input.value.trim();
  if (!text) { toast('Type the prompt in the message box first.'); return; }
  await saveSettings({ prompts: [...settings.prompts, { id: crypto.randomUUID(), name: text.replace(/\s+/g, ' ').slice(0, 50), text }] });
  toast('Saved. Find it with Ctrl+K.');
}

function compareDialog() {
  const text = input.value.trim();
  if (!text) { toast('Type a question first, then compare.'); return; }
  const pick = (value) => { const s = h('select', {}, ['opus', 'sonnet', 'fable'].map((m) => h('option', { value: m }, m))); s.value = value; return s; };
  const a = pick('opus');
  const b = pick('sonnet');
  const box = h('div', { class: 'overlay', onclick: (e) => { if (e.target === box) box.remove(); } },
    h('div', { class: 'dialog' }, h('b', {}, 'Ask two models side by side'),
      h('p', { class: 'dim' }, 'Both run in plan mode, so neither edits your files.'),
      h('div', { class: 'form' }, a, h('span', {}, 'vs'), b, h('button', {
        class: 'primary',
        onclick: async () => {
          box.remove();
          const states = [a.value, b.value].map((model) => newState(folder, { model, mode: 'plan', title: `${model}: ${text.slice(0, 50)}` }));
          columns = states.slice();
          current = states[0];
          input.value = '';
          await Promise.all(states.map((s) => send(text, s, true)));
          show(states[0]);
        },
      }, 'Compare'))));
  document.body.append(box);
}

// ---------- command palette ----------

const Palette = (() => {
  let box = null;
  let items = [];
  let selected = 0;
  let timer;

  const close = () => { box?.remove(); box = null; clearTimeout(timer); };

  /** True if every character of the query appears in order. */
  const fuzzy = (text, q) => {
    let i = 0;
    for (const c of text.toLowerCase()) if (c === q[i]) i++;
    return i >= q.length;
  };

  function commands() {
    const action = (label, run, detail = '') => ({ label, run, detail });
    return [
      action('New session', newSession, 'Ctrl+N'),
      current && action('View Claude: watch it work', () => Live.watch(current)),
      action('Open folder…', async () => { const dir = await call('folder:pick'); if (dir) { newSession(); folder = dir; refresh(); } }),
      action('Compare two models', compareDialog),
      action('Grab a screen region', () => call('region:grab'), 'Ctrl+Alt+S'),
      current && action('Export chat as Markdown', () => exportChat(current)),
      current && action(settings.pinned.includes(current.id) ? 'Unpin session' : 'Pin session', () => togglePin(current.id)),
      action('Save message box as a prompt', savePrompt),
      ...['changes', 'files', 'terminal', 'preview', 'replay'].map((p) => action(`Show ${p}`, () => setPanel(p))),
      ...['chat', 'customize', 'cloud', 'scheduled', 'usage', 'settings'].map((v) => action(`Go to ${v === 'chat' ? 'code' : v}`, () => switchView(v))),
      action(`Switch to ${settings.theme === 'dark' ? 'light' : 'dark'} theme`, () => saveSettings({ theme: settings.theme === 'dark' ? 'light' : 'dark' })),
      action(`${settings.showCli ? 'Hide' : 'Show'} CLI while working`, () => saveSettings({ showCli: !settings.showCli })),
      ...settings.prompts.map((p) => action(`Prompt: ${p.name}`, () => { switchView('chat'); input.value = p.text; autosize(); input.focus(); })),
      ...history.map((s) => action(s.title, () => openHistory(s), shortPath(s.cwd))),
      ...settings.recent.map((d) => action(`Folder: ${shortPath(d)}`, () => { newSession(); folder = d; refresh(); })),
      ...(settings.commands || []).map((c) => action(`/${c.name}`, () => { switchView('chat'); pickSlash(c); }, c.description)),
    ].filter(Boolean);
  }

  function draw() {
    const list = $('.results', box);
    selected = Math.max(0, Math.min(selected, items.length - 1));
    list.replaceChildren(...items.map((it, i) => h('button', { class: i === selected ? 'sel' : '', onclick: () => { close(); it.run(); } },
      h('span', {}, it.label), h('small', {}, it.detail || ''))));
    $('.sel', list)?.scrollIntoView({ block: 'nearest' });
  }

  function open_() {
    if (box) { close(); return; }
    const field = h('input', { type: 'text', placeholder: 'Search commands, sessions and chat contents' });
    box = h('div', { class: 'overlay', onclick: (e) => { if (e.target === box) close(); } }, h('div', { class: 'dialog palette' }, field, h('div', { class: 'results' })));
    document.body.append(box);
    const all = commands();
    const update = () => {
      const q = field.value.toLowerCase().trim();
      const hits = all.filter((c) => c.label.toLowerCase().includes(q));
      items = [...hits, ...all.filter((c) => !hits.includes(c) && fuzzy(c.label, q))].slice(0, 40);
      selected = 0;
      draw();
      clearTimeout(timer);
      if (q.length < 3) return;
      timer = setTimeout(async () => {
        const found = await call('history:search', q);
        if (!box || field.value.toLowerCase().trim() !== q) return;
        items = [...items, ...found.map((s) => ({ label: s.title, detail: `…${s.snippet}…`, run: () => openHistory(s) }))];
        draw();
      }, 250);
    };
    field.addEventListener('input', update);
    field.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') close();
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); selected += e.key === 'ArrowDown' ? 1 : -1; draw(); }
      else if (e.key === 'Enter' && items[selected]) { const it = items[selected]; close(); it.run(); }
      else if (e.key === 'k' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); close(); }
    });
    update();
    field.focus();
  }

  return { toggle: open_ };
})();

// ---------- mascot and status ----------

let lastActivity = Date.now();
let lastStatus = '';
for (const type of ['keydown', 'pointermove', 'pointerdown']) document.addEventListener(type, () => { lastActivity = Date.now(); }, { passive: true });

function updateMood() {
  const states = [...open.values()];
  const waiting = states.filter((s) => s.chat.asks.size).length;
  const working = states.filter((s) => s.running && !s.chat.asks.size).length;
  const blink = working && Date.now() % 3000 < 300;
  const mood = waiting ? 'mascot-alert' : blink || (!working && Date.now() - lastActivity > 5 * 60e3) ? 'mascot-sleep' : 'mascot';
  for (const el of $$('.mood')) if (el.dataset.mood !== mood) el.dataset.mood = mood;
  const key = `${working}:${waiting}:${JSON.stringify(settings?.limits || null)}`;
  if (settings && key !== lastStatus) { lastStatus = key; call('status:set', { working, waiting }); }
}
setInterval(updateMood, 250);
