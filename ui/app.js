'use strict';
let settings;
let history = [];
let current = null; // the session being viewed
let folder = '';
let attachments = [];
let panel = '';
let columns = []; // sessions shown side by side
const MAX_COLUMNS = 4;
let slashIndex = 0;
const open = new Map(); // key -> session state
const input = $('#input');

// ---------- sessions ----------

function newState(cwd, extra = {}) {
  const key = crypto.randomUUID();
  const state = { key, cwd, id: '', title: 'New session', running: false, alive: false, commands: [], queue: [], model: '', forkFrom: '', resumeAt: '', context: 0, window: 0, computer: false, log: '', mode: $('#mode').value, ...extra };
  state.chat = new Chat(key, answer);
  state.chat.close.addEventListener('click', (e) => { e.stopPropagation(); closeColumn(state); });
  state.chat.column.addEventListener('pointerdown', (e) => { if (current !== state && !e.target.closest('button, a, input, summary')) show(state); });
  state.chat.column.addEventListener('focusin', () => { if (current !== state) show(state); });
  open.set(key, state);
  return state;
}

function answer(chat, requestId, response) {
  call('session:respond', { key: chat.key, requestId, response });
  renderSidebar();
  Live.refresh();
}

async function ensureProcess(state) {
  if (state.alive) return;
  state.alive = true;
  try {
    await call('session:start', {
      key: state.key, cwd: state.cwd, resume: state.id || state.forkFrom || undefined, resumeAt: state.id ? undefined : state.resumeAt, mode: state.mode,
      model: state.model || $('#model').value, effort: $('#effort').value, worktree: $('#worktree').checked,
    });
  } catch (e) {
    state.alive = false;
    throw e;
  }
}

/** Each chat keeps its own half-written message. */
function swapDraft(next) {
  if (next === current) return;
  Extras.keep(current, input.value);
  input.value = Extras.draft(next);
  autosize();
}

/** Focus a session, putting it in the focused column if it is not on screen. */
function show(state, split = false) {
  swapDraft(state);
  if (state && !columns.includes(state)) {
    if (split && columns.length && columns.length < MAX_COLUMNS) columns.push(state);
    else {
      if (split && columns.length >= MAX_COLUMNS) toast(`Up to ${MAX_COLUMNS} columns. Replacing the current one.`);
      const at = columns.indexOf(current);
      if (at >= 0) columns[at] = state;
      else if (columns.length) columns[columns.length - 1] = state;
      else columns.push(state);
    }
  }
  current = state;
  if (state) {
    folder = state.cwd;
    $('#mode').value = state.mode;
  }
  layoutColumns();
  state?.chat.scroll();
  switchView('chat');
  refresh();
}

function layoutColumns() {
  for (const s of open.values()) s.chat.column.hidden = !current || !columns.includes(s);
  columns.forEach((s, i) => {
    // Moving a node resets its scroll position, so only move when out of order.
    if ($('#transcripts').children[i] !== s.chat.column) $('#transcripts').insertBefore(s.chat.column, $('#transcripts').children[i] || null);
    s.chat.column.classList.toggle('focused', s === current);
  });
  $('#transcripts').classList.toggle('split', columns.length > 1);
}

function closeColumn(state) {
  columns = columns.filter((s) => s !== state);
  if (current === state) current = columns[columns.length - 1] || null;
  show(current);
}

function refresh() {
  $('#view-chat').classList.toggle('empty', !current);
  $('#title').textContent = current ? current.title : 'New session';
  for (const s of columns) s.chat.name.textContent = s.title;
  const percent = current?.window ? Math.round((current.context / current.window) * 100) : null;
  $('#usage').hidden = percent === null;
  $('#usage').textContent = `${percent}% context`;
  $('#working').hidden = !current?.running;
  renderChips();
  $('#working-text').textContent = current?.computer ? 'Using your computer…' : 'Working…';
    $('#worktree').disabled = !!current;
  $('#to-cloud').hidden = !current || !!current.cloud;
  if (current) Meter.paint(current);
  input.placeholder = columns.length > 1 && current ? `Message “${current.title.slice(0, 40)}”` : 'Describe a task, or type / for commands';
  Shell.update();
  renderSidebar();
  refreshPanel();
  updatePet();
}

let petShown = false;
function updatePet() {
  const busy = !!settings.pet && [...open.values()].some((s) => s.running);
  if (busy === petShown) return;
  petShown = busy;
  call('pet', busy);
}

const shortPath = (p) => (!p || p === settings.home ? 'Home folder' : p.replace(`${settings.home}/`, '~/'));

function newSession() {
  swapDraft(null);
  current = null;
  layoutColumns();
  switchView('chat');
  refresh();
  input.focus();
}

async function openHistory(item, split = false) {
  const existing = item.state || [...open.values()].find((s) => s.id === item.id);
  if (existing) return show(existing, split);
  const state = newState(item.cwd, { id: item.id, title: item.title, mode: settings.mode });
  show(state, split);
  (await call('history:load', item.file)).forEach((e) => state.chat.replay(e));
  Extras.bars(state.chat);
  state.chat.stick = true;
  state.chat.scroll();
}

async function loadHistory() {
  history = await call('history:list');
  renderSidebar();
}

function renderSidebar() {
  const q = $('#search').value.toLowerCase();
  const items = history.map((i) => ({ ...i }));
  for (const s of open.values()) {
    if (s.cloud) continue; // listed under Cloud
    const known = items.find((i) => i.id === s.id);
    if (known) known.state = s;
    else items.push({ id: s.id, title: s.title, cwd: s.cwd, updated: s.updated || Date.now(), state: s });
  }
  items.sort((a, b) => b.updated - a.updated);
  Sidebar.render(items.filter((i) => `${i.title} ${i.cwd} ${Organise.tagsOf(i.id).map((t) => `#${t}`).join(' ')}`.toLowerCase().includes(q)), current);
}

function rename(item) {
  const field = h('input', { type: 'text', value: item.title });
  const row = $$('#sessions .session > button[data-id]').find((b) => b.dataset.id === item.id);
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
    item.state.chat.column.remove();
    open.delete(item.state.key);
    columns = columns.filter((s) => s !== item.state);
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
      if (file.size > 20e6) { toast(`${file.name} is too large to drop here. Use the attach button.`); continue; }
      const url = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(file); });
      const path = await call('files:stash', { name: file.name, data: url.split(',')[1] });
      attachments.push({ name: file.name, path });
    }
  }
  renderChips();
}

function addImage(data, name) {
  attachments.push({ name, image: { type: 'image', source: { type: 'base64', media_type: 'image/png', data } } });
  renderChips();
  switchView('chat');
  input.focus();
}

function renderChips() {
  const queued = current?.queue || [];
  $('#chips').replaceChildren(
    ...queued.map((q, i) => h('span', { class: 'chip queued', title: q.label }, `⏳ ${q.label.slice(0, 40)}`,
      current.running ? h('button', { class: 'now', title: 'Hand this to Claude now, without stopping the task', onclick: () => sendNow(current, q) }, 'Send now') : null,
      h('button', { title: 'Remove from queue', onclick: () => { queued.splice(i, 1); renderChips(); } }, '×'))),
    ...(queued.length && !current.running ? [h('button', { class: 'chip', onclick: () => drain(current) }, 'Send queued now')] : []),
    ...attachments.map((a, i) => h('span', { class: 'chip' }, a.name,
      h('button', { title: 'Remove', onclick: () => { attachments.splice(i, 1); renderChips(); } }, '×'))));
}

/** Send now, or queue behind the task that is running. */
async function send(text = input.value.trim(), state = current, background = false) {
  const files = state === current && !background ? attachments : [];
  if (!text && !files.length) return;
  if (state?.cloud) {
    await terminal('cloud', state.cloud.id);
    return toast('This chat lives in the cloud: type your reply in the terminal that opened.');
  }
  if (state === current && !background && !await Secrets.confirmSend(text)) return;
  if (state === current && !background && await Shell.sendCloud(text)) return;
  const fresh = !state;
  if (!state) state = newState(folder);
  if (fresh || state.title === 'New session') state.fresh = true;
  const paths = files.filter((a) => a.path).map((a) => `@"${a.path}"`);
  const content = files.filter((a) => a.image).map((a) => a.image);
  const full = [text, ...paths].filter(Boolean).join('\n');
  if (full) content.unshift({ type: 'text', text: full });
  const item = { content, label: full || '[attachment]' };
  if (input.value.trim() === text) input.value = '';
  if (files === attachments) attachments = [];
  if (state.title === 'New session') state.title = (text || files[0].name).slice(0, 80);
  autosize();
  if (state.running) {
    state.queue.push(item);
    renderChips();
    return;
  }
  if (!background || fresh) show(state);
  await dispatch(state, item);
  if (settings.showCli && panel !== 'cli') setPanel('cli');
}

async function dispatch(state, item) {
  state.running = true;
  state.updated = Date.now();
  refresh();
  try {
    // A new worktree does not exist yet, so there is nothing to snapshot for it.
    const newTree = !state.id && !state.forkFrom && $('#worktree').checked;
    const tree = newTree ? null : await call('checkpoint:take', state.cwd);
    await ensureProcess(state);
    state.chat.user(item.content, tree ? { tree, cwd: state.cwd || settings.home } : {});
    Cli.prompt(state, item.label);
    await call('session:send', { key: state.key, content: item.content });
  } catch (e) {
    state.running = false;
    refresh();
    throw e;
  }
}

/** Give a queued message to the running task. The CLI reads it at its next step. */
async function sendNow(state, item) {
  const at = state.queue.indexOf(item);
  if (at < 0 || !state.alive) return;
  state.queue.splice(at, 1);
  renderChips();
  // No snapshot: this belongs to the turn that is already running.
  state.chat.user(item.content, {});
  state.chat.scroll();
  Cli.prompt(state, item.label);
  await call('session:send', { key: state.key, content: item.content });
}

function drain(state) {
  const next = state.queue.shift();
  if (next) dispatch(state, next);
  renderChips();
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

const fileCache = { folder: null, at: 0, files: [] };

function projectFiles() {
  if (fileCache.folder !== folder || Date.now() - fileCache.at > 15000) {
    Object.assign(fileCache, { folder, at: Date.now(), files: fileCache.folder === folder ? fileCache.files : [] });
    call('project:files', folder).then((files) => { fileCache.files = files; renderSlash(); });
  }
  return fileCache.files;
}

/** Entries for the menu above the message box: /commands or @files. */
function slashMatches() {
  const command = input.value.match(/^\/([\w:-]*)$/);
  if (command) {
    const all = current?.commands.length ? current.commands : settings.commands || [];
    return all.filter((c) => c.name.includes(command[1])).slice(0, 40)
      .map((c) => ({ text: `/${c.name}`, detail: c.description || '', insert: () => pickSlash(c) }));
  }
  const before = input.value.slice(0, input.selectionStart);
  const at = before.match(/(^|\s)@([\w./-]*)$/);
  if (!at) return [];
  const q = at[2].toLowerCase();
  return projectFiles().filter((f) => f.toLowerCase().includes(q)).sort((a, b) => a.length - b.length).slice(0, 30).map((file) => ({
    text: `@${file}`,
    detail: '',
    insert: () => {
      const start = before.length - at[2].length - 1;
      const mention = /\s/.test(file) ? `@"${file}" ` : `@${file} `;
      input.value = input.value.slice(0, start) + mention + input.value.slice(before.length);
      input.setSelectionRange(start + mention.length, start + mention.length);
      $('#slash').hidden = true;
      input.focus();
    },
  }));
}

function renderSlash() {
  const matches = slashMatches();
  const menu = $('#slash');
  menu.hidden = !matches.length;
  slashIndex = Math.min(slashIndex, Math.max(matches.length - 1, 0));
  menu.replaceChildren(...matches.map((m, i) => h('button', { class: i === slashIndex ? 'sel' : '', onclick: m.insert }, `${m.text} `, h('small', {}, m.detail))));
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
  if (msg.type === 'assistant' && !msg.parent_tool_use_id) Shell.checkModel(state, msg.message.model);
  if (!state.running && msg.type === 'stream_event') { state.running = true; refresh(); }
  Cli.message(state, msg);
  Live.message(state, msg);
  Meter.message(state, msg);
  Float.push();
  if (msg.type === 'assistant') Code.editingFrom(state, msg.message);
  if (msg.type === 'result') Code.editingDone(state);
  if (msg.type === 'assistant' && !msg.parent_tool_use_id && msg.message.usage) {
    const u = msg.message.usage;
    state.context = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.output_tokens || 0);
  }
  if (msg.type === 'rate_limit_event' && msg.rate_limit_info?.unifiedWindows) settings.limits = msg.rate_limit_info.unifiedWindows;
  if (msg.type === 'system' && msg.subtype === 'init') {
    state.id = msg.session_id;
    if (msg.cwd) state.cwd = msg.cwd; // differs when a worktree is used
  } else if (msg.type === 'stream_event') {
    if (!msg.parent_tool_use_id) chat.stream(msg.event);
  } else if (msg.type === 'assistant') chat.assistant(msg.message, msg.parent_tool_use_id, msg.uuid);
  else if (msg.type === 'user') chat.userEcho(msg.message);
  else if (msg.type === 'control_request' && msg.request.subtype === 'can_use_tool') {
    chat.ask(msg.request_id, msg.request);
    Fun.sound('ask');
    renderSidebar();
  } else if (msg.type === 'control_cancel_request') chat.cancelAsk(msg.request_id);
  else if (msg.type === 'system' && msg.subtype === 'local_command_output') chat.add(chat.text(msg.content));
  else if (msg.type === 'system' && msg.subtype === 'compact_boundary') chat.note('Conversation compacted');
  else if (msg.type === 'result') {
    state.running = false;
    Shell.refreshBranch();
    chat.live = null;
    chat.clearAsks();
    const said = chat.entries.at(-1)?.message.content;
    const repeated = Array.isArray(said) && said.some((b) => b.type === 'text' && b.text === msg.result);
    if (msg.is_error && !repeated) chat.note(msg.result || (msg.errors || []).join('\n') || 'Stopped', true);
    Extras.bar(chat, Extras.cost(state, msg));
    Auto.finished(state, msg);
    Fun.sound(msg.is_error ? 'fail' : 'done');
    state.window = Math.max(state.window, ...Object.values(msg.modelUsage || {}).map((m) => m.contextWindow || 0));
    loadHistory();
    refresh();
    updatePet(); // a task in a column you are not looking at
    // Queued messages wait for a person if the task failed or was stopped.
    if (!msg.is_error && msg.subtype === 'success') { drain(state); Organise.autoTitle(state); }
  }
});

window.xenon.on('computer:active', ({ key, active }) => {
  const state = open.get(key);
  if (!state || state.computer === active) return;
  state.computer = active;
  // A frame inside the window too, whatever the desktop does with the screen border.
  document.body.classList.toggle('rim', [...open.values()].some((s) => s.computer));
  if (state === current) refresh();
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
  term = new Terminal({ fontFamily: '"JetBrains Mono", "Noto Sans Mono", monospace', fontSize: 13, cursorBlink: true, theme: { background: '#161618', cursor: settings.accent } });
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
window.xenon.on('term:data', ({ id, data }) => { if (id === termId) term?.write(data); else if (!Terms.write(id, data)) Shell.loginData(data); });
window.xenon.on('term:exit', ({ id, code }) => {
  if (Terms.write(id, `\r\n[exited ${code}]\r\n`)) return;
  if (id !== termId) return; termLive = false; term?.write(`\r\n[exited ${code}]\r\n`); });

function setPanel(name, startShell = true) {
  if (name !== panel) Code.leaveEditor();
  panel = name;
  $('#panel').hidden = !name;
  $('#term').hidden = name !== 'terminal';
  $('#cli').hidden = name !== 'cli';
  $('#preview').hidden = name !== 'preview';
  if (name === 'preview') buildPreview();
  $('#panel-body').hidden = ['terminal', 'cli', 'preview'].includes(name);
  Terms.panel(name);
  $$('header .tab').forEach((b) => b.classList.toggle('active', b.dataset.panel === name));
  if (name === 'terminal' && startShell) {
    if (!termLive) terminal();
    else { fit.fit(); term.focus(); }
  } else refreshPanel();
}

async function refreshPanel() {
  const body = $('#panel-body');
  if (panel === 'cli') Cli.show(current);
  else if (panel === 'changes') await changesPanel(body, folder || settings.home);
  else if (panel === 'replay') await replayPanel(body);
  else if (panel === 'files') await Code.files(body, folder || settings.home);
  else if (panel === 'tests') await Code.tests(body, folder || settings.home);
  else if (panel === 'git') await Code.gitPanel(body, folder || settings.home);
}

// ---------- wiring ----------

function switchView(view) {
  $$('.view').forEach((v) => { v.hidden = v.id !== `view-${view}`; });
  $$('.nav[data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  Pages.render(view);
}

async function saveSettings(patch) {
  Object.assign(settings, await call('settings:set', patch));
  applySettings();
}

async function togglePin(id) {
  if (!id) { toast('Send a message first, then pin it.'); return; }
  await saveSettings({ pinned: settings.pinned.includes(id) ? settings.pinned.filter((p) => p !== id) : [...settings.pinned, id] });
  renderSidebar();
}

async function exportItem(item) {
  if (item.state) { await exportChat(item.state); return; }
  const state = newState(item.cwd, { id: item.id, title: item.title });
  (await call('history:load', item.file)).forEach((e) => state.chat.replay(e));
  await exportChat(state);
  state.chat.column.remove();
  open.delete(state.key);
}

let system = {}; // the desktop's accent and light or dark, when following it

async function followSystem() {
  if (!settings.followSystem) return;
  const next = await call('system:theme');
  if (next.accent !== system.accent || next.theme !== system.theme) { system = next; applySettings(); }
}

function applySettings() {
  const follow = settings.followSystem ? system : {};
  const accent = follow.accent || settings.accent;
  document.documentElement.dataset.theme = follow.theme || settings.theme;
  document.documentElement.style.setProperty('--accent', accent);
  if (term) term.options.theme = { ...term.options.theme, cursor: accent };
  document.documentElement.style.setProperty('--accent-soft', `color-mix(in srgb, ${accent} 13%, transparent)`);
  Fun.apply(settings);
  if (settings.followSystem && system.theme === undefined && system.accent === undefined) followSystem();
  $('header .tab[data-panel=cli]').hidden = !settings.showCli;
  if (!settings.showCli && panel === 'cli') setPanel('');
}

async function runTask(task, chain = 0) {
  const state = newState(task.cwd || '', { title: `◷ ${task.name}`, mode: settings.mode, task, chain });
  await send(task.prompt, state);
}

$('#new-session').addEventListener('click', newSession);
$('#search-chats').addEventListener('click', ChatSearch.open);
// Ideas under the message box on an empty screen.
$('#suggestions').replaceChildren(...[['Explain this project', 'Explain how this project is put together.'], ['Find a bug', 'Look for a bug in this project and explain it before changing anything.'],
  ['Make a plugin', 'Make a plugin that '], ['Make a skill', 'Make a skill that ']].map(([label, text]) => h('button', { onclick: () => { input.value = text; autosize(); input.focus(); input.setSelectionRange(text.length, text.length); } }, label)));
$('#palette-button').addEventListener('click', Palette.toggle);
$('#usage').addEventListener('click', () => switchView('usage'));
$('#view-claude').addEventListener('click', () => Live.watch(current));
$('#watch-working').addEventListener('click', () => Live.watch(current));
$$('.nav[data-view]').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.view)));
$$('header .tab').forEach((b) => b.addEventListener('click', () => setPanel(panel === b.dataset.panel ? '' : b.dataset.panel)));
$('#toggle-sidebar').addEventListener('click', () => document.body.classList.toggle('no-sidebar'));
$('#search').addEventListener('input', renderSidebar);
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
  if ($('#model').value === Shell.OTHER) return Shell.otherModel();
  await saveSettings({ model: $('#model').value });
  if (current?.alive) await call('session:control', { key: current.key, request: { subtype: 'set_model', model: $('#model').value || 'default' } });
});
$('#effort').addEventListener('change', () => saveSettings({ effort: $('#effort').value }));

input.addEventListener('input', () => { autosize(); slashIndex = 0; renderSlash(); Extras.typed(); Extras.keep(current, input.value); });
input.addEventListener('keydown', (e) => {
  const matches = $('#slash').hidden ? [] : slashMatches();
  if (matches.length && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
    e.preventDefault();
    slashIndex = (slashIndex + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length;
    renderSlash();
  } else if (!matches.length && !e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && Extras.recall(e.key === 'ArrowUp' ? 1 : -1)) {
    e.preventDefault();
  } else if (matches.length && (e.key === 'Tab' || (e.key === 'Enter' && input.value !== matches[slashIndex].text))) {
    e.preventDefault();
    matches[slashIndex].insert();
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
    if (!e.dataTransfer.types.includes('Files')) return;
    $('#composer').classList.toggle('drag', type === 'dragover');
    if (type === 'drop') addFiles(e.dataTransfer.files);
  });
}

document.addEventListener('keydown', (e) => {
  if (e.target.closest('#term, #cli, .group-name, #login')) return;
  const ctrl = e.ctrlKey || e.metaKey;
  if (Live.open) { if (e.key === 'Escape') Live.close(); return; }
  if (e.key === 'Escape') { if (!$('#slash').hidden) $('#slash').hidden = true; else stop(); }
  else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); Extras.jump(e.key === 'ArrowUp' ? -1 : 1); }
  else if (ctrl && !e.shiftKey && e.key === 'f') { e.preventDefault(); Extras.find(); }
  else if (ctrl && e.shiftKey && e.key.toLowerCase() === 'f') { e.preventDefault(); ChatSearch.open(); }
  else if (ctrl && e.key === 'k') { e.preventDefault(); Palette.toggle(); }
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

// Click a picture to see it full size.
document.addEventListener('click', (e) => {
  const img = e.target.closest('.transcript img, #lightbox');
  if (!img) return;
  if (img.id === 'lightbox') img.remove();
  else if (img.src) document.body.append(h('div', { id: 'lightbox' }, h('img', { src: img.src, alt: img.alt })));
});

document.addEventListener('click', (e) => {
  const link = e.target.closest('a[href]');
  if (link) { e.preventDefault(); call('link:open', link.href); }
});

window.xenon.on('app:quick', () => newSession());
window.xenon.on('app:settings', (patch) => { Object.assign(settings, patch); toast('Auto-approval of commands has ended. Claude will ask again.'); });
window.xenon.on('app:open-chat', (key) => { const s = open.get(key); if (s) show(s); });
window.addEventListener('error', (e) => call('log:ui', `${e.message} (${e.filename}:${e.lineno})`));
$('#new-auto').addEventListener('click', () => Organise.autoGroup());
$('#mic').addEventListener('click', () => Organise.voice());
window.floatStates = () => open.values();
$('#ci').addEventListener('click', (e) => { e.stopPropagation(); CI.open(); });
setInterval(() => { if (!document.hidden && !$('#branch').hidden) CI.refresh(); }, 60000);
$('#master').addEventListener('click', () => Cloud.master());
$('#to-cloud').addEventListener('click', () => Cloud.move());
setInterval(() => { if (!document.hidden) Cloud.load(); }, 300000);
window.xenon.on('app:task', runTask);
window.xenon.on('app:warning', toast);
window.xenon.on('app:image', (data) => addImage(data, 'screen-region.png'));
window.xenon.on('app:action', (action) => {
  if (action.type === 'open') folder = action.folder;
  newSession();
  if (action.type !== 'ask') return;
  // Anything that looks like a key waits in the box for you to decide.
  if (Secrets.find(action.text)) { input.value = action.text; autosize(); toast('That looks like it holds a key or password, so it was not sent.'); return; }
  send(action.text, newState(folder, { mode: 'default' }));
});
window.addEventListener('focus', followSystem);
window.xenon.on('notify:answer', ({ key, requestId, allow }) => {
  open.get(key)?.chat.asks.get(requestId)?.decide(allow);
  refresh();
});

(async () => {
  settings = await call('settings:get');
  Sidebar.init({ settings: () => settings, save: saveSettings, render: renderSidebar, shortPath, rename, remove,
    open: (item) => openHistory(item), openColumn: (item) => openHistory(item, true), pin: togglePin, export: exportItem });
  applySettings();
  $('#mode').value = settings.mode;
  $('#model').value = settings.model;
  $('#effort').value = settings.effort;
  folder = settings.recent[0] || '';
  Pages.init({ cwd: () => folder, current: () => current, settings: () => settings, save: saveSettings, terminal, runTask });
  Shell.init();
  newSession();
  await loadHistory();
  await call('app:ready');
  Cloud.load(); // not awaited: the list can take a few seconds
  if (!settings.toured) Organise.tour();
})();
