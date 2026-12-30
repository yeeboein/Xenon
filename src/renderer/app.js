'use strict';
let settings;
let history = [];
let current = null; // the session being viewed
let folder = '';
let attachments = [];
let panel = '';
let slashIndex = 0;
const open = new Map(); // key -> session state
const input = $('#input');

// ---------- sessions ----------

function newState(cwd, extra = {}) {
  const key = crypto.randomUUID();
  const state = { key, cwd, id: '', title: 'New session', running: false, alive: false, commands: [], usage: '', mode: $('#mode').value, ...extra };
  state.chat = new Chat(key, answer);
  open.set(key, state);
  return state;
}

function answer(chat, requestId, response) {
  call('session:respond', { key: chat.key, requestId, response });
  renderSidebar();
}

async function ensureProcess(state) {
  if (state.alive) return;
  state.alive = true;
  try {
    await call('session:start', {
      key: state.key, cwd: state.cwd, resume: state.id || undefined, mode: state.mode,
      model: $('#model').value, effort: $('#effort').value, worktree: $('#worktree').checked,
    });
  } catch (e) {
    state.alive = false;
    throw e;
  }
}

function show(state) {
  current = state;
  for (const s of open.values()) s.chat.el.hidden = s !== state;
  if (state) {
    folder = state.cwd;
    $('#mode').value = state.mode;
    state.chat.scroll();
  }
  switchView('chat');
  refresh();
}

function refresh() {
  $('#view-chat').classList.toggle('empty', !current);
  $('#title').textContent = current ? current.title : 'New session';
  $('#usage').textContent = current?.usage || '';
  $('#working').hidden = !current?.running;
  $('#folder').textContent = `📁 ${shortPath(folder)}`;
  $('#folder').title = folder || settings.home;
  $('#worktree').disabled = !!current;
  renderSidebar();
  refreshPanel();
}

const shortPath = (p) => (!p || p === settings.home ? 'Home folder' : p.replace(`${settings.home}/`, '~/'));

function newSession() {
  current = null;
  for (const s of open.values()) s.chat.el.hidden = true;
  switchView('chat');
  refresh();
  input.focus();
}

async function openHistory(item) {
  const existing = [...open.values()].find((s) => s.id === item.id);
  if (existing) return show(existing);
  const state = newState(item.cwd, { id: item.id, title: item.title, mode: settings.mode });
  show(state);
  (await call('history:load', item.file)).forEach((e) => state.chat.replay(e));
  state.chat.stick = true;
  state.chat.scroll();
}

async function loadHistory() {
  history = await call('history:list');
  renderSidebar();
}

function groupName(time) {
  const start = new Date().setHours(0, 0, 0, 0);
  if (time >= start) return 'Today';
  if (time >= start - 86400e3) return 'Yesterday';
  return time >= start - 6 * 86400e3 ? 'Previous 7 days' : 'Older';
}

function renderSidebar() {
  const q = $('#search').value.toLowerCase();
  const items = history.map((i) => ({ ...i }));
  for (const s of open.values()) {
    const known = items.find((i) => i.id === s.id);
    if (known) known.state = s;
    else items.push({ id: s.id, title: s.title, cwd: s.cwd, updated: s.updated || Date.now(), state: s });
  }
  items.sort((a, b) => b.updated - a.updated);
  const list = $('#sessions');
  list.replaceChildren();
  let group = '';
  for (const item of items.filter((i) => `${i.title} ${i.cwd}`.toLowerCase().includes(q))) {
    const name = groupName(item.updated);
    if (name !== group) list.append(h('div', { class: 'group' }, (group = name)));
    const state = item.state;
    list.append(h('div', { class: state && state === current ? 'session active' : 'session' },
      state?.chat.asks.size ? h('span', { class: 'dot wait', title: 'Waiting for you' }) : state?.running ? h('span', { class: 'dot', title: 'Working' }) : null,
      h('button', { title: `${item.title}\n${item.cwd}`, onclick: () => (state ? show(state) : openHistory(item)) }, item.title),
      item.id ? h('button', { class: 'act', title: 'Rename', onclick: () => rename(item) }, '✎') : null,
      item.file ? h('button', { class: 'act', title: 'Move to trash', onclick: () => remove(item) }, '🗑') : null,
    ));
  }
}

function rename(item) {
  const field = h('input', { type: 'text', value: item.title });
  const row = [...$$('#sessions .session > button:not(.act)')].find((b) => b.title === `${item.title}\n${item.cwd}`);
  if (!row) return;
  const save = async () => {
    const title = field.value.trim();
    if (title && title !== item.title) {
      await saveSettings({ titles: { ...settings.titles, [item.id]: title } });
      for (const s of open.values()) if (s.id === item.id) s.title = title;
    }
    await loadHistory();
    refresh();
  };
  field.addEventListener('keydown', (e) => { if (e.key === 'Enter') field.blur(); });
  field.addEventListener('blur', save, { once: true });
  row.replaceWith(field);
  field.select();
}

async function remove(item) {
  if (!confirm(`Move “${item.title}” to the trash?`)) return;
  await call('history:delete', item.file);
  if (item.state) {
    await call('session:stop', { key: item.state.key });
    item.state.chat.el.remove();
    open.delete(item.state.key);
    if (current === item.state) newSession();
  }
  await loadHistory();
}

// ---------- composing ----------

async function addFiles(files) {
  for (const file of files) {
    if (/^image\/(png|jpeg|gif|webp)$/.test(file.type) && file.size < 5e6) {
      const url = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(file); });
      attachments.push({ name: file.name || 'pasted image', image: { type: 'image', source: { type: 'base64', media_type: file.type, data: url.split(',')[1] } } });
    } else {
      const path = window.xenon.pathFor(file);
      if (path) attachments.push({ name: file.name, path });
    }
  }
  renderChips();
}

function renderChips() {
  $('#chips').replaceChildren(...attachments.map((a, i) => h('span', { class: 'chip' }, a.name,
    h('button', { title: 'Remove', onclick: () => { attachments.splice(i, 1); renderChips(); } }, '×'))));
}

async function send(text = input.value.trim(), state = current) {
  const files = state === current ? attachments : [];
  if (!text && !files.length) return;
  if (!state) state = newState(folder);
  const paths = files.filter((a) => a.path).map((a) => `@"${a.path}"`);
  const content = files.filter((a) => a.image).map((a) => a.image);
  const full = [text, ...paths].filter(Boolean).join('\n');
  if (full) content.unshift({ type: 'text', text: full });

  await ensureProcess(state);
  if (state.title === 'New session') state.title = (text || files[0].name).slice(0, 80);
  state.running = true;
  state.updated = Date.now();
  state.chat.user(content);
  await call('session:send', { key: state.key, content });
  if (input.value.trim() === text) input.value = '';
  if (files === attachments) attachments = [];
  renderChips();
  autosize();
  show(state);
}

function stop() {
  if (!current?.running) return;
  current.chat.clearAsks();
  call('session:control', { key: current.key, request: { subtype: 'interrupt' } });
}

function autosize() {
  input.style.height = 'auto';
  input.style.height = `${input.scrollHeight}px`;
}

function slashMatches() {
  const m = input.value.match(/^\/([\w:-]*)$/);
  if (!m) return [];
  const commands = current?.commands.length ? current.commands : settings.commands || [];
  return commands.filter((c) => c.name.includes(m[1])).slice(0, 40);
}

function renderSlash() {
  const matches = slashMatches();
  const menu = $('#slash');
  menu.hidden = !matches.length;
  slashIndex = Math.min(slashIndex, Math.max(matches.length - 1, 0));
  menu.replaceChildren(...matches.map((c, i) => h('button', { class: i === slashIndex ? 'sel' : '', onclick: () => pickSlash(c) }, `/${c.name} `, h('small', {}, c.description || ''))));
  $('.sel', menu)?.scrollIntoView({ block: 'nearest' });
}

function pickSlash(command) {
  input.value = `/${command.name} `;
  $('#slash').hidden = true;
  input.focus();
}

// ---------- events from the CLI ----------

window.xenon.on('session:ready', ({ key, info }) => {
  const state = open.get(key);
  if (!state || !info?.commands) return;
  state.commands = info.commands;
  settings.commands = info.commands;
});

window.xenon.on('session:message', ({ key, msg }) => {
  const state = open.get(key);
  if (!state) return;
  const chat = state.chat;
  if (msg.type === 'system' && msg.subtype === 'init') {
    state.id = msg.session_id;
    if (msg.cwd) state.cwd = msg.cwd; // differs when a worktree is used
  } else if (msg.type === 'stream_event') {
    if (!msg.parent_tool_use_id) chat.stream(msg.event);
  } else if (msg.type === 'assistant') chat.assistant(msg.message, msg.parent_tool_use_id);
  else if (msg.type === 'user') chat.userEcho(msg.message);
  else if (msg.type === 'control_request' && msg.request.subtype === 'can_use_tool') {
    chat.ask(msg.request_id, msg.request);
    renderSidebar();
  } else if (msg.type === 'control_cancel_request') chat.cancelAsk(msg.request_id);
  else if (msg.type === 'system' && msg.subtype === 'local_command_output') chat.add(chat.text(msg.content));
  else if (msg.type === 'system' && msg.subtype === 'compact_boundary') chat.note('Conversation compacted');
  else if (msg.type === 'result') {
    state.running = false;
    chat.live = null;
    chat.clearAsks();
    if (msg.is_error) chat.note(msg.result || (msg.errors || []).join('\n') || 'Stopped', true);
    if (msg.total_cost_usd) state.usage = `$${msg.total_cost_usd.toFixed(3)}`;
    loadHistory();
    if (state === current) refresh();
  }
});

window.xenon.on('session:exit', ({ key, code, detail }) => {
  const state = open.get(key);
  if (!state) return;
  state.alive = false;
  if (state.running || code > 0) state.chat.note(detail || `The session process ended (code ${code}).`, true);
  state.running = false;
  state.chat.clearAsks();
  refresh();
});

// ---------- side panel ----------

let term;
let fit;
const termId = 'main';

function ensureTerm() {
  if (term) return;
  term = new Terminal({ fontFamily: '"JetBrains Mono", "Noto Sans Mono", monospace', fontSize: 13, cursorBlink: true, theme: { background: '#0a0f1c', cursor: '#4f8cff' } });
  fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open($('#term'));
  term.onData((data) => call('term:input', { id: termId, data }));
  term.onResize(({ rows, cols }) => call('term:resize', { id: termId, rows, cols }));
  new ResizeObserver(() => { if (!$('#term').hidden && !$('#panel').hidden) fit.fit(); }).observe($('#term'));
}

let termLive = false;
async function terminal(kind = 'shell', value = '') {
  setPanel('terminal', false);
  ensureTerm();
  term.reset();
  fit.fit();
  termLive = true;
  await call('term:open', { id: termId, cwd: folder, kind, value });
  await call('term:resize', { id: termId, rows: term.rows, cols: term.cols });
  term.focus();
}
window.xenon.on('term:data', ({ data }) => term?.write(data));
window.xenon.on('term:exit', ({ code }) => { termLive = false; term?.write(`\r\n[exited ${code}]\r\n`); });

function setPanel(name, startShell = true) {
  panel = name;
  $('#panel').hidden = !name;
  $('#term').hidden = name !== 'terminal';
  $('#panel-body').hidden = name === 'terminal';
  $$('header .tab').forEach((b) => b.classList.toggle('active', b.dataset.panel === name));
  if (name === 'terminal' && startShell) {
    if (!termLive) terminal();
    else { fit.fit(); term.focus(); }
  } else refreshPanel();
}

async function refreshPanel() {
  const body = $('#panel-body');
  if (panel === 'changes') {
    const d = await call('project:diff', folder);
    if (panel !== 'changes') return;
    if (!d.repo) body.replaceChildren(h('p', { class: 'dim' }, 'This folder is not a git repository.'));
    else if (!d.status) body.replaceChildren(h('p', { class: 'dim' }, 'No uncommitted changes.'));
    else body.replaceChildren(h('pre', {}, d.status), d.diff ? diffBlock(d.diff) : '');
  } else if (panel === 'files') await listFiles('.');
}

async function listFiles(dir) {
  const cwd = folder;
  const entries = await call('project:list', { cwd, dir });
  if (panel !== 'files') return;
  const join = (name) => (dir === '.' ? name : `${dir}/${name}`);
  const up = dir === '.' ? null : h('button', { class: 'file', onclick: () => listFiles(dir.split('/').slice(0, -1).join('/') || '.') }, '↰ ..');
  $('#panel-body').replaceChildren(
    h('p', { class: 'dim' }, dir === '.' ? shortPath(cwd) : dir), ...[up].filter(Boolean),
    ...entries.map((e) => h('button', { class: 'file', onclick: () => (e.dir ? listFiles(join(e.name)) : preview(join(e.name), dir)) }, `${e.dir ? '📁' : '📄'} ${e.name}`)),
  );
}

async function preview(file, back) {
  const { text } = await call('project:read', { cwd: folder, file });
  const code = h('code', {}, text);
  const ext = file.split('.').pop();
  if (hljs.getLanguage(ext)) code.className = `language-${ext}`;
  const pre = h('pre', {}, code);
  $('#panel-body').replaceChildren(h('div', { class: 'form' },
    h('button', { onclick: () => listFiles(back) }, '← Back'),
    h('button', { onclick: () => call('project:open', { cwd: folder, file }) }, 'Open in default app'), h('b', {}, file)), pre);
  decorateCode($('#panel-body'));
}

// ---------- wiring ----------

function switchView(view) {
  $$('.view').forEach((v) => { v.hidden = v.id !== `view-${view}`; });
  $$('.nav[data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  Pages.render(view);
}

async function saveSettings(patch) {
  Object.assign(settings, await call('settings:set', patch));
  document.documentElement.dataset.theme = settings.theme;
}

async function runTask(task) {
  const state = newState(task.cwd || '', { title: `◷ ${task.name}`, mode: settings.mode });
  await send(task.prompt, state);
}

async function pickFolder() {
  const dir = await call('folder:pick');
  if (!dir) return;
  if (current && current.cwd !== dir) newSession();
  folder = dir;
  refresh();
}

$('#new-session').addEventListener('click', newSession);
$$('.nav[data-view]').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.view)));
$$('header .tab').forEach((b) => b.addEventListener('click', () => setPanel(panel === b.dataset.panel ? '' : b.dataset.panel)));
$('#toggle-sidebar').addEventListener('click', () => document.body.classList.toggle('no-sidebar'));
$('#search').addEventListener('input', renderSidebar);
$('#folder').addEventListener('click', pickFolder);
$('#send').addEventListener('click', () => send());
$('#attach').addEventListener('click', async () => {
  (await call('files:pick')).forEach((path) => attachments.push({ name: path.split('/').pop(), path }));
  renderChips();
});

$('#mode').addEventListener('change', async () => {
  const mode = $('#mode').value;
  if (mode === 'bypassPermissions' && !settings.allowBypass) {
    toast('Turn on “Allow bypass permissions mode” in Settings first.');
    $('#mode').value = current?.mode || 'default';
    return;
  }
  if (current) {
    current.mode = mode;
    if (current.alive) await call('session:control', { key: current.key, request: { subtype: 'set_permission_mode', mode } });
  }
  if (mode !== 'bypassPermissions') await saveSettings({ mode });
});
$('#model').addEventListener('change', async () => {
  await saveSettings({ model: $('#model').value });
  if (current?.alive) await call('session:control', { key: current.key, request: { subtype: 'set_model', model: $('#model').value || 'default' } });
});
$('#effort').addEventListener('change', () => saveSettings({ effort: $('#effort').value }));

input.addEventListener('input', () => { autosize(); slashIndex = 0; renderSlash(); });
input.addEventListener('keydown', (e) => {
  const matches = $('#slash').hidden ? [] : slashMatches();
  if (matches.length && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
    e.preventDefault();
    slashIndex = (slashIndex + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length;
    renderSlash();
  } else if (matches.length && (e.key === 'Tab' || (e.key === 'Enter' && input.value !== `/${matches[slashIndex].name}`))) {
    e.preventDefault();
    pickSlash(matches[slashIndex]);
  } else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    $('#slash').hidden = true;
    send();
  }
});
input.addEventListener('paste', (e) => { if (e.clipboardData.files.length) { e.preventDefault(); addFiles(e.clipboardData.files); } });
for (const type of ['dragover', 'drop']) {
  document.addEventListener(type, (e) => {
    e.preventDefault();
    $('#composer').classList.toggle('drag', type === 'dragover');
    if (type === 'drop') addFiles(e.dataTransfer.files);
  });
}

document.addEventListener('keydown', (e) => {
  if (e.target.closest('#term')) return;
  const ctrl = e.ctrlKey || e.metaKey;
  if (e.key === 'Escape') { if (!$('#slash').hidden) $('#slash').hidden = true; else stop(); }
  else if (ctrl && e.key === 'n') { e.preventDefault(); newSession(); }
  else if (ctrl && e.key === 'b') { e.preventDefault(); document.body.classList.toggle('no-sidebar'); }
  else if (ctrl && e.key === '`') { e.preventDefault(); setPanel(panel === 'terminal' ? '' : 'terminal'); }
  else if (e.shiftKey && e.key === 'Tab' && e.target === input) {
    e.preventDefault();
    const modes = ['default', 'acceptEdits', 'plan'];
    $('#mode').value = modes[(modes.indexOf($('#mode').value) + 1) % modes.length];
    $('#mode').dispatchEvent(new Event('change'));
  }
});

document.addEventListener('click', (e) => {
  const link = e.target.closest('a[href]');
  if (link) { e.preventDefault(); call('link:open', link.href); }
});

window.xenon.on('app:quick', () => newSession());
window.xenon.on('app:task', runTask);

(async () => {
  settings = await call('settings:get');
  document.documentElement.dataset.theme = settings.theme;
  $('#mode').value = settings.mode;
  $('#model').value = settings.model;
  $('#effort').value = settings.effort;
  folder = settings.recent[0] || '';
  Pages.init({ cwd: () => folder, settings: () => settings, save: saveSettings, terminal, runTask });
  newSession();
  await loadHistory();
})();
