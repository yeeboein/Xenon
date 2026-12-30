'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, Menu, Tray, Notification, globalShortcut, nativeImage } = require('electron');
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Session } = require('./session');
const history = require('./history');
const ext = require('./extensions');
const { isDue } = require('./schedule');
const { createRim } = require('./rim');
const project = require('./project');
const linux = require('./linux');

const ROOT = path.join(__dirname, '..', '..');
const ICON = path.join(ROOT, 'assets', 'xenon.png');
const unpacked = (p) => p.replace('app.asar', 'app.asar.unpacked');

let win = null;
let tray = null;
let quitting = false;
const sessions = new Map();
const terms = new Map();
const allowedRoots = new Set();

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const DEFAULTS = { theme: 'dark', bin: 'claude', model: '', effort: '', mode: 'default', allowBypass: false, showCli: false, accent: '#5b93ff', warnAt: 80, holdTasks: true, notifyButtons: true, pauseOnMouse: true, allowApps: '', recordReplay: true, prompts: [], pinned: [], previewUrl: 'http://localhost:3000', groupBy: 'date', groups: [], sessionGroup: {}, limits: null, computerUse: false, closeToTray: true, recent: [], titles: {}, tasks: [] };
let settings = { ...DEFAULTS };

// Apps started from a launcher often miss the per-user bin folders.
process.env.PATH = [process.env.PATH, path.join(os.homedir(), '.local', 'bin'), path.join(os.homedir(), '.npm-global', 'bin')].filter(Boolean).join(path.delimiter);

function loadSettings() {
  try { settings = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) }; } catch { /* first run */ }
}
function saveSettings(patch) {
  settings = { ...settings, ...patch };
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(`${settingsFile()}.tmp`, JSON.stringify(settings, null, 2), { mode: 0o600 });
  fs.renameSync(`${settingsFile()}.tmp`, settingsFile());
  return settings;
}

const emit = (channel, data) => { if (win && !win.isDestroyed()) win.webContents.send(channel, data); };

/** Folder picked by the user, or found in their session history. */
function trust(dir) {
  if (dir) allowedRoots.add(path.resolve(dir));
}
function checkDir(dir) {
  if (!dir) return os.homedir();
  const full = path.resolve(dir);
  if (!allowedRoots.has(full) || !fs.existsSync(full)) throw new Error(`Folder not available: ${full}`);
  return full;
}
function inside(root, file) {
  const base = fs.realpathSync(checkDir(root));
  const full = fs.realpathSync(path.resolve(base, file));
  if (full !== base && !full.startsWith(base + path.sep)) throw new Error('outside the project folder');
  return full;
}

function notify(title, body) {
  if (!Notification.isSupported() || (win && win.isFocused())) return;
  const n = new Notification({ title, body, icon: ICON });
  n.on('click', showWindow);
  n.show();
}

const activityDir = () => path.join(app.getPath('userData'), 'activity');
// Window positions are ignored on native Wayland, so the rim needs X11 or XWayland.
const rimSupported = () => !process.env.WAYLAND_DISPLAY || app.commandLine.getSwitchValue('ozone-platform') === 'x11';
let rim = null;

function interrupt(keys) {
  for (const key of keys) {
    sessions.get(key)?.control({ subtype: 'interrupt' }).catch(() => {});
    rim.hide(key);
  }
}

/** The computer-use server touches a file named after the session on every action. */
function watchActivity() {
  fs.mkdirSync(activityDir(), { recursive: true });
  fs.watch(activityDir(), (_event, key) => {
    if (!sessions.has(key)) return;
    emit('computer:active', { key, active: true });
    if (rimSupported()) rim.show(key);
    else notify('Xenon', 'Xenon is using your computer.');
  });
}

const replayDir = () => path.join(app.getPath('userData'), 'replay');
const resumeFile = (key) => path.join(app.getPath('userData'), `resume-${path.basename(key)}`);

/** Replays hold screenshots, so they are only kept for a week. */
function pruneReplays() {
  let runs = [];
  try { runs = fs.readdirSync(replayDir()); } catch { return; }
  for (const run of runs) {
    const dir = path.join(replayDir(), run);
    if (Date.now() - fs.statSync(dir).mtimeMs > 7 * 86400e3) fs.rmSync(dir, { recursive: true, force: true });
  }
}

function listReplays() {
  let runs = [];
  try { runs = fs.readdirSync(replayDir()); } catch { return []; }
  return runs.map((run) => {
    let steps = [];
    try {
      steps = fs.readFileSync(path.join(replayDir(), run, 'log.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).slice(-200);
    } catch { /* empty run */ }
    return { run, steps };
  }).filter((r) => r.steps.length).sort((a, b) => b.steps[0].t - a.steps[0].t).slice(0, 10);
}

/** Highest usage among limit windows that have not reset yet, as a percentage. */
function limitUsed() {
  const open = Object.values(settings.limits || {}).filter((w) => w && typeof w.utilization === 'number' && (!w.resetsAt || w.resetsAt * 1000 > Date.now()));
  return open.length ? Math.max(...open.map((w) => w.utilization * 100)) : null;
}

const warned = new Set();
function warnUsage(windows) {
  for (const [name, w] of Object.entries(windows)) {
    const pct = w.utilization * 100;
    const id = `${name}:${w.resetsAt}`;
    if (!(pct >= settings.warnAt) || warned.has(id)) continue;
    warned.add(id);
    const text = `${Math.round(pct)}% of your ${name.replace(/_/g, ' ')} limit is used.`;
    emit('app:warning', text);
    if (Notification.isSupported()) new Notification({ title: 'Xenon usage', body: text, icon: ICON }).show();
  }
}

// Permission requests waiting on a notification button.
const offered = new Map();
function withdraw(id) {
  offered.get(id)?.();
  offered.delete(id);
}
function offerButtons(key, msg) {
  const req = msg.request;
  const summary = String(req.input?.command || req.input?.file_path || req.input?.url || '');
  // Anything too long to read in full must be approved in the app.
  if (!settings.notifyButtons || (win && win.isFocused()) || ['AskUserQuestion', 'ExitPlanMode'].includes(req.tool_name)
    || !summary || summary.length > 180 || summary.includes('\n') || !linux.has('notify-send')) return false;
  offered.set(msg.request_id, linux.askNotification(`Allow ${req.tool_name}?`, summary.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c])), (allow) => {
    offered.delete(msg.request_id);
    emit('notify:answer', { key, requestId: msg.request_id, allow });
  }));
  return true;
}

/** Actions passed on the command line, held until the window is ready. */
let pendingAction = null;
let rendererReady = false;
function runAction(action) {
  if (!action) return showWindow();
  if (!rendererReady) { pendingAction = action; return undefined; }
  if (action.type === 'region') return grabRegion();
  showWindow();
  emit('app:action', action);
  return undefined;
}

async function grabRegion() {
  const hidden = win && win.isVisible();
  if (hidden) win.hide();
  try {
    await new Promise((r) => setTimeout(r, 250));
    const data = await linux.captureRegion();
    showWindow();
    if (data) emit('app:image', data);
  } catch (e) {
    showWindow();
    emit('app:warning', e.message);
  }
}

function released(key) {
  rim?.hide(key);
  emit('computer:active', { key, active: false });
}

function startSession({ key, cwd, mode, model, effort, resume, resumeAt, worktree }) {
  if (sessions.has(key)) sessions.get(key).kill();
  const mcpConfig = settings.computerUse
    ? { mcpServers: { computer: { command: process.execPath, args: [unpacked(path.join(ROOT, 'src', 'computer-use.js'))], env: {
      ELECTRON_RUN_AS_NODE: '1',
      XENON_ACTIVITY: path.join(activityDir(), path.basename(key)),
      XENON_RESUME: resumeFile(key),
      XENON_PAUSE_ON_MOUSE: settings.pauseOnMouse ? '1' : '0',
      XENON_ALLOW_APPS: String(settings.allowApps || ''),
      ...(settings.recordReplay ? { XENON_REPLAY: path.join(replayDir(), path.basename(key)) } : {}),
    } } } }
    : null;
  const s = new Session({ bin: settings.bin, cwd: checkDir(cwd), mode, model, effort, resume, resumeAt, worktree, allowBypass: settings.allowBypass, mcpConfig });
  sessions.set(key, s);
  s.on('ready', (info) => emit('session:ready', { key, info }));
  s.on('message', (msg) => {
    if (msg.type === 'system' && msg.subtype === 'init') trust(msg.cwd); // worktrees get their own folder
    emit('session:message', { key, msg });
    if (msg.type === 'result') { released(key); notify('Xenon', 'Your task has finished.'); }
    if (msg.type === 'rate_limit_event' && msg.rate_limit_info?.unifiedWindows) { saveSettings({ limits: msg.rate_limit_info.unifiedWindows }); warnUsage(msg.rate_limit_info.unifiedWindows); }
    if (msg.type === 'control_request' && !offerButtons(key, msg)) notify('Xenon needs you', 'A permission request is waiting.');
    if (msg.type === 'control_cancel_request') withdraw(msg.request_id);
  });
  s.on('exit', (info) => {
    if (sessions.get(key) === s) { sessions.delete(key); released(key); }
    emit('session:exit', { key, ...info });
  });
}

function openTerm({ id, cwd, kind, value }) {
  closeTerm(id);
  const shellCmd = [process.env.SHELL || '/bin/bash'];
  const commands = {
    shell: shellCmd,
    login: [settings.bin, 'auth', 'login'],
    cli: [settings.bin],
    cloud: [settings.bin, '--cloud', ...(value ? [value] : [])],
    teleport: [settings.bin, '--teleport'],
  };
  const cmd = commands[kind] || shellCmd;
  if (kind === 'cloud' && value && value.startsWith('-')) throw new Error('Description cannot start with "-"');
  const p = spawn('python3', [unpacked(path.join(ROOT, 'src', 'terminal_bridge.py')), ...cmd], { cwd: checkDir(cwd), stdio: ['pipe', 'pipe', 'pipe', 'pipe'] });
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', (data) => emit('term:data', { id, data }));
  p.stderr.on('data', (data) => emit('term:data', { id, data: String(data) }));
  p.stdin.on('error', () => {});
  p.stdio[3].on('error', () => {});
  p.on('error', (e) => emit('term:data', { id, data: `\r\n${e.message}\r\n` }));
  p.on('close', (code) => { if (terms.get(id) === p) { terms.delete(id); emit('term:exit', { id, code }); } });
  terms.set(id, p);
}
function closeTerm(id) {
  const p = terms.get(id);
  if (p) { terms.delete(id); p.kill(); }
}

const git = (cwd, args) => new Promise((resolve) => {
  execFile('git', ['-c', 'core.fsmonitor=false', ...args], { cwd, maxBuffer: 16 * 1024 * 1024 }, (err, out) => resolve({ ok: !err, out: out || '' }));
});

const handlers = {
  'settings:get': () => ({ ...settings, home: os.homedir(), version: app.getVersion() }),
  'settings:set': (patch) => {
    const allowed = Object.fromEntries(Object.entries(patch).filter(([k]) => k in DEFAULTS && k !== 'recent'));
    return saveSettings(allowed);
  },
  'folder:pick': async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled) return null;
    const dir = r.filePaths[0];
    trust(dir);
    saveSettings({ recent: [dir, ...settings.recent.filter((d) => d !== dir)].slice(0, 8) });
    return dir;
  },
  'files:pick': async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'] });
    return r.canceled ? [] : r.filePaths;
  },
  'session:start': startSession,
  'session:send': ({ key, content }) => {
    fs.writeFileSync(resumeFile(key), String(Date.now())); // a new message lifts a mouse pause
    sessions.get(key)?.send(content);
  },
  'session:respond': ({ key, requestId, response }) => {
    withdraw(requestId);
    sessions.get(key)?.respond(requestId, response);
  },
  'session:control': ({ key, request }) => {
    if (!['interrupt', 'set_permission_mode', 'set_model', 'get_context_usage', 'get_usage'].includes(request.subtype)) throw new Error('bad request');
    return sessions.get(key)?.control(request);
  },
  'session:stop': ({ key }) => sessions.get(key)?.kill(),
  // Asking for usage sends no prompt, so a throwaway process costs nothing.
  'usage:plan': async () => {
    const s = new Session({ bin: settings.bin, cwd: os.homedir() });
    const timer = setTimeout(() => s.kill(), 30000);
    try {
      return await s.control({ subtype: 'get_usage' });
    } finally {
      clearTimeout(timer);
      s.kill();
    }
  },
  'usage:history': () => history.usageStats(30),
  'history:search': async (q) => {
    const found = await history.searchSessions(q);
    found.forEach((s) => trust(s.cwd));
    return found;
  },

  'checkpoint:take': async (cwd) => {
    // Never snapshot the whole home folder, even if it is a repository.
    const dir = checkDir(cwd);
    if (dir === os.homedir()) return null;
    const snap = await project.snapshot(dir).catch(() => null);
    return snap && snap.tree;
  },
  'checkpoint:changes': async ({ cwd, tree }) => (await project.changes(checkDir(cwd), tree)).files,
  'checkpoint:restore': ({ cwd, tree }) => project.restore(checkDir(cwd), tree),
  'git:suggest': (cwd) => project.suggestMessage(checkDir(cwd), settings.bin),
  'git:commit': ({ cwd, message }) => project.commit(checkDir(cwd), message),
  'git:push': (cwd) => project.push(checkDir(cwd)),
  'git:pr': (cwd) => project.pullRequest(checkDir(cwd)),
  'project:files': (cwd) => project.listFiles(checkDir(cwd)),

  'preview:capture': async (rect) => {
    const r = Object.fromEntries(['x', 'y', 'width', 'height'].map((k) => [k, Math.max(0, Math.round(Number(rect[k]) || 0))]));
    return (await win.webContents.capturePage(r)).toPNG().toString('base64');
  },
  'replay:list': () => listReplays(),
  'replay:image': ({ run, file }) => fs.readFileSync(path.join(replayDir(), path.basename(run), path.basename(file).replace(/[^\w.-]/g, ''))).toString('base64'),
  'replay:clear': () => fs.rmSync(replayDir(), { recursive: true, force: true }),
  'chat:export': async ({ name, text }) => {
    const safe = String(name).replace(/[^\w -]+/g, '').trim().slice(0, 60) || 'chat';
    const r = await dialog.showSaveDialog(win, { defaultPath: path.join(os.homedir(), `${safe}.md`) });
    if (r.canceled) return null;
    fs.writeFileSync(r.filePath, String(text));
    return r.filePath;
  },
  'status:set': (status) => linux.writeStatus({ ...status, limit: limitUsed() }),
  'region:grab': () => grabRegion(),
  'app:ready': () => {
    rendererReady = true;
    const action = pendingAction;
    pendingAction = null;
    if (action) runAction(action);
  },
  'history:list': async () => {
    const list = await history.listSessions();
    list.forEach((s) => { trust(s.cwd); if (settings.titles[s.id]) s.title = settings.titles[s.id]; });
    return list;
  },
  'history:load': (file) => history.loadTranscript(file),
  'history:delete': (file) => shell.trashItem(history.checkTranscript(file)),

  'project:diff': async (cwd) => {
    const dir = checkDir(cwd);
    const status = await git(dir, ['status', '--porcelain', '--untracked-files=all']);
    if (!status.ok) return { repo: false };
    const head = await git(dir, ['rev-parse', '--verify', 'HEAD']);
    const diff = await git(dir, ['diff', '--no-ext-diff', '--no-textconv', ...(head.ok ? ['HEAD'] : ['--cached'])]);
    return { repo: true, status: status.out, diff: diff.out.slice(0, 600000) };
  },
  'project:list': ({ cwd, dir }) => {
    const full = inside(cwd, dir || '.');
    return fs.readdirSync(full, { withFileTypes: true })
      .filter((e) => e.name !== '.git' && e.name !== 'node_modules')
      .map((e) => ({ name: e.name, dir: e.isDirectory() }))
      .sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name));
  },
  'project:read': ({ cwd, file }) => {
    const full = inside(cwd, file);
    if (fs.statSync(full).size > 800000) return { text: '(file too large to preview)' };
    return { text: fs.readFileSync(full, 'utf8') };
  },
  'project:open': ({ cwd, file }) => shell.openPath(inside(cwd, file || '.')),

  'ext:plugins': (cwd) => ext.api(settings.bin).plugins(checkDir(cwd)),
  'ext:plugin': ({ action, id, cwd }) => ext.api(settings.bin).pluginAction(action, id, checkDir(cwd)),
  'ext:market': ({ action, value, cwd }) => ext.api(settings.bin).marketplaceAction(action, value, checkDir(cwd)),
  'ext:mcp': (cwd) => ext.api(settings.bin).mcp(checkDir(cwd)),
  'ext:mcpAdd': ({ server, cwd }) => ext.api(settings.bin).mcpAdd(server, checkDir(cwd)),
  'ext:mcpRemove': ({ name, cwd }) => ext.api(settings.bin).mcpRemove(name, checkDir(cwd)),
  'ext:skills': (cwd) => ext.skills(cwd && checkDir(cwd)),
  'memory:read': ({ scope, cwd }) => {
    try { return fs.readFileSync(ext.memoryPath(scope, cwd && checkDir(cwd)), 'utf8'); } catch (e) {
      if (e.code === 'ENOENT') return '';
      throw e;
    }
  },
  'memory:write': ({ scope, cwd, text }) => {
    const file = ext.memoryPath(scope, cwd && checkDir(cwd));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, String(text));
  },

  'term:open': openTerm,
  'term:input': ({ id, data }) => terms.get(id)?.stdin.write(data),
  'term:resize': ({ id, rows, cols }) => terms.get(id)?.stdio[3].write(`${Number(rows) | 0} ${Number(cols) | 0}\n`),
  'term:close': ({ id }) => closeTerm(id),
  'link:open': (url) => { if (/^(https?|mailto):/i.test(url)) return shell.openExternal(url); },
};

function showWindow() {
  if (!win) return createWindow();
  win.show();
  win.focus();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 840, minWidth: 780, minHeight: 520,
    title: 'Xenon', icon: ICON, backgroundColor: '#1f1f21', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { handlers['link:open'](url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('did-start-loading', () => { rendererReady = false; });
  win.on('close', (e) => {
    if (!quitting && settings.closeToTray && tray) { e.preventDefault(); win.hide(); }
  });
  win.on('closed', () => {
    win = null;
    // Rim windows must not keep the app alive on their own.
    if (!settings.closeToTray || !tray) app.quit();
  });
}

function quickEntry() {
  showWindow();
  emit('app:quick', {});
}

function runDueTasks() {
  for (const task of settings.tasks) {
    if (!isDue(task)) continue;
    // Held tasks are not marked as run, so they start once the limit resets.
    if (settings.holdTasks && limitUsed() >= settings.warnAt) continue;
    saveSettings({ tasks: settings.tasks.map((t) => (t.id === task.id ? { ...t, lastRun: Date.now() } : t)) });
    emit('app:task', task);
  }
}

if (!app.requestSingleInstanceLock({ action: linux.parseActions(process.argv) })) app.quit();
else {
  app.on('second-instance', (_e, _argv, _cwd, data) => runAction(data && data.action));
  app.whenReady().then(() => {
    loadSettings();
    settings.recent.forEach(trust);
    settings.tasks.forEach((t) => trust(t.cwd));
    trust(os.homedir());
    for (const [name, fn] of Object.entries(handlers)) {
      ipcMain.handle(name, (event, arg) => {
        if (!win || event.sender !== win.webContents) throw new Error('unknown sender');
        return fn(arg);
      });
    }
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { role: 'fileMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' },
    ]));
    rim = createRim(interrupt);
    watchActivity();
    pruneReplays();
    pendingAction = linux.parseActions(process.argv);
    linux.writeStatus({ limit: limitUsed() });
    createWindow();
    try {
      tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 22, height: 22 }));
      tray.setToolTip('Xenon');
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: 'Open Xenon', click: showWindow },
        { label: 'New session', click: quickEntry },
        { type: 'separator' },
        { label: 'Quit', click: () => app.quit() },
      ]));
      tray.on('click', showWindow);
    } catch { tray = null; }
    globalShortcut.register('CommandOrControl+Alt+Space', quickEntry);
    globalShortcut.register('CommandOrControl+Alt+S', grabRegion);
    setInterval(runDueTasks, 30000);
  });
  app.on('before-quit', () => { quitting = true; });
  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    linux.clearStatus();
    offered.forEach((stop) => stop());
    sessions.forEach((s) => s.kill());
    terms.forEach((p) => p.kill());
  });
  app.on('window-all-closed', () => app.quit());
}
