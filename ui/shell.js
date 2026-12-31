'use strict';
// The row under the message box (folder, local or cloud, branch, model, effort),
// signing in, your profile and the update button.
const Shell = (() => {
  const EFFORTS = ['', 'low', 'medium', 'high', 'xhigh', 'max'];
  let cloud = false;
  let branch = null;
  let branchFor = null;
  let me = null;
  let gate = null;

  // ---------- where to work ----------

  async function useFolder(dir) {
    if (!dir) return;
    if (current && current.cwd !== dir) newSession();
    folder = dir;
    await saveSettings({});
    refresh();
  }

  /** Ask for one line of text above the composer. */
  function ask(placeholder, action, run, choices = []) {
    $('#ask-box')?.remove();
    const field = h('input', { type: 'text', placeholder });
    field.setAttribute('list', 'ask-choices');
    const go = async () => {
      const value = field.value.trim();
      if (!value) return;
      box.classList.add('busy');
      try { await run(value); box.remove(); } catch (e) { toast(String(e.message || e)); box.classList.remove('busy'); }
    };
    const box = h('div', { id: 'ask-box', class: 'form' }, field, h('datalist', { id: 'ask-choices' }, choices.map((c) => h('option', { value: c }))),
      h('button', { class: 'primary', onclick: go }, action), h('button', { onclick: () => box.remove() }, 'Cancel'));
    field.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') go();
      else if (e.key === 'Escape') box.remove();
    });
    $('#composer').before(box);
    field.focus();
  }

  function sourceMenu(anchor) {
    Sidebar.menu(anchor, [
      { label: 'Open a folder…', run: async () => useFolder(await call('folder:pick')) },
      { label: 'Open a file…', run: async () => {
        const files = await call('files:pick', { open: true });
        if (!files.length) return;
        await useFolder(files[0].slice(0, files[0].lastIndexOf('/')) || '/');
        for (const path of files) attachments.push({ name: path.split('/').pop(), path });
        renderChips();
      } },
      { label: 'Clone a GitHub repo…', run: async () => {
        const repos = await call('github:repos');
        ask('owner/repo or git address', 'Clone', async (v) => useFolder(await call('project:clone', v)), repos);
      } },
      { label: 'Start from scratch…', run: () => ask('Name of the new project', 'Create', async (v) => useFolder(await call('project:new', v))) },
      settings.recent.length && { heading: 'Recent' },
      ...settings.recent.map((d) => ({ label: shortPath(d), run: async () => useFolder(await call('project:recent', d)) })),
    ].filter(Boolean));
  }

  function envMenu(anchor) {
    if (current) return toast('Local or Cloud is chosen when a session starts. Press New session first.');
    Sidebar.menu(anchor, [
      { label: 'Local: run on this computer', run: () => { cloud = false; refresh(); } },
      { label: 'Cloud: run on a remote server', run: () => { cloud = true; refresh(); } },
    ]);
  }

  function branchMenu(anchor) {
    Sidebar.menu(anchor, [{ heading: 'Switch branch' }, ...branch.all.map((name) => ({
      label: name === branch.current ? `✓ ${name}` : name,
      run: async () => {
        if ([...open.values()].some((s) => s.running && s.cwd === folder)) return toast('A task is running in this folder.');
        try { await call('git:switch', { cwd: folder, name }); } catch (e) { toast(String(e)); }
        branchFor = null;
        refresh();
      },
    }))]);
  }

  async function loadBranch() {
    const cwd = folder;
    branchFor = cwd;
    branch = cwd ? await call('git:branches', cwd).catch(() => null) : null;
    if (cwd !== folder) return;
    $('#branch').hidden = !branch;
    CI.refresh();
    $('#branch-name').textContent = branch?.current || 'detached';
  }

  /** Called whenever the chat view is redrawn. */
  function update() {
    $('#env-name').textContent = cloud && !current ? 'Cloud' : 'Local';
    $('#env').classList.toggle('on', cloud && !current);
    $('#source-name').textContent = folder ? folder.split('/').pop() || '/' : 'Home folder';
    $('#folder').title = folder || settings.home;
    if (cloud && !current) input.placeholder = 'Describe a task for a cloud session';
    if (branchFor !== folder) loadBranch();
  }

  /** Cloud sessions are run by the command line tool itself, in the terminal. */
  async function sendCloud(text) {
    if (!cloud || current) return false;
    if (!text) return true;
    if (attachments.length) { toast('Cloud sessions take text only. Remove the attachments first.'); return true; }
    input.value = '';
    autosize();
    await terminal('cloud', text);
    return true;
  }

  // ---------- model and effort ----------

  function showEffort() {
    const at = Math.max(0, EFFORTS.indexOf($('#effort').value));
    $('#effort-slider').value = at;
    $('#effort-slider').style.setProperty('--fill', `${(at / (EFFORTS.length - 1)) * 100}%`);
  }

  async function loadModels() {
    const models = await call('models:list').catch(() => null) || [];
    const def = models.find((m) => m.value === 'default');
    const named = models.find((m) => m.value !== 'default' && m.resolvedModel === def?.resolvedModel);
    const options = [{ value: '', label: named?.displayName || 'Default model' },
      ...models.filter((m) => m.value !== 'default' && m !== named).map((m) => ({ value: m.value, label: m.displayName }))];
    if (named) options.splice(1, 0, { value: named.value, label: `${named.displayName} (always)` });
    for (const id of [...settings.extraModels, settings.model]) {
      if (id && !options.some((o) => o.value === id)) options.push({ value: id, label: id });
    }
    options.push({ value: OTHER, label: 'Another model…' });
    $('#model').replaceChildren(...options.map((o) => h('option', { value: o.value }, o.label)));
    $('#model').value = settings.model;
  }

  // Any model can be asked for by name; Anthropic decides which ones still run.
  const OTHER = '__other';
  const OLD = { '3 opus': 'claude-3-opus-20240229', '3 sonnet': 'claude-3-sonnet-20240229', '3 haiku': 'claude-3-haiku-20240307',
    '3.5 sonnet': 'claude-3-5-sonnet-20241022', '3.5 haiku': 'claude-3-5-haiku-20241022', '3.7 sonnet': 'claude-3-7-sonnet-20250219' };

  /** Turn "opus 3", "opus5.5" or "Sonnet 5" into the model's id. */
  function modelId(text) {
    const t = text.trim().toLowerCase();
    if (t.startsWith('claude-')) return t;
    const family = /opus|sonnet|haiku|fable/.exec(t)?.[0];
    const version = /(\d+)(?:[.\- ](\d+))?/.exec(t);
    if (!family) return t;
    if (!version) return family;
    const [, major, minor] = version;
    if (Number(major) < 4) return OLD[`${major}${Number(minor) ? `.${minor}` : ''} ${family}`] || `claude-${major}${minor ? `-${minor}` : ''}-${family}`;
    return `claude-${family}-${major}${minor === undefined || (minor === '0' && major !== '4') ? '' : `-${minor}`}`;
  }

  function otherModel() {
    $('#model').value = settings.model;
    ask('Any model, for example: opus 3, opus 5.5, sonnet 5', 'Use model', async (value) => {
      const id = modelId(value);
      if (!/^[a-z0-9._\-[\]]+$/.test(id) || id.startsWith('-')) throw new Error('That is not a model name.');
      await saveSettings({ extraModels: [id, ...settings.extraModels.filter((m) => m !== id)].slice(0, 8) });
      await loadModels();
      $('#model').value = id;
      $('#model').dispatchEvent(new Event('change'));
    });
  }

  /** Say so when a reply comes from a different model than the one picked. */
  function checkModel(state, served) {
    const picked = $('#model').value;
    if (!served || served.startsWith('<') || !picked.startsWith('claude-') || served.startsWith(picked) || state.toldModel === picked) return;
    state.toldModel = picked;
    state.chat.note(`You picked ${picked}, but this reply came from ${served}. Anthropic may have retired the older one.`);
  }

  // ---------- account ----------

  function face(who) {
    return who?.avatar ? h('img', { src: who.avatar, alt: '' }) : h('span', { class: 'initial' }, (who?.name || '?').slice(0, 1).toUpperCase());
  }

  async function loadAccount() {
    me = await call('auth:status').catch(() => null);
    if (!me) return me;
    const plan = me.subscriptionType ? `${me.subscriptionType[0].toUpperCase()}${me.subscriptionType.slice(1)} plan` : me.email;
    $('#profile').hidden = !me.loggedIn;
    $('#profile').replaceChildren(face(me), h('span', {}, h('b', {}, me.name || ''), h('small', {}, plan || '')));
    return me;
  }

  /** Covers the app until you are signed in. */
  function showLogin() {
    if (gate) return;
    let shell = null;
    let text = '';
    let link = '';
    let timer = 0;
    const close = () => {
      clearTimeout(timer);
      call('term:close', { id: 'login' });
      shell?.dispose();
      gate.root.remove();
      gate = null;
    };
    const note = h('p', { class: 'dim' }, 'Sign in with your Claude account to start using Xenon.');
    const box = h('div', { class: 'login-term', hidden: true });
    const code = h('input', { type: 'text', placeholder: 'Paste the code from the browser here' });
    const submit = () => {
      const value = code.value.trim();
      if (!value) return;
      call('term:input', { id: 'login', data: value });
      setTimeout(() => call('term:input', { id: 'login', data: '\r' }), 150);
    };
    code.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    const after = h('div', { class: 'login-after', hidden: true },
      h('button', { onclick: () => link && call('link:open', link) }, 'Open the sign-in page'),
      h('div', { class: 'form' }, code, h('button', { class: 'primary', onclick: submit }, 'Finish')));
    const start = async (extra) => {
      text = '';
      link = '';
      box.hidden = false;
      after.hidden = false;
      shell?.dispose();
      shell = new Terminal({ rows: 8, cols: 76, fontSize: 12, fontFamily: '"JetBrains Mono", monospace', theme: { background: '#161618', cursor: settings.accent } });
      shell.open(box);
      shell.onData((data) => call('term:input', { id: 'login', data }));
      note.textContent = 'Your browser should open. Sign in there, then paste the code below if it asks for one.';
      await call('term:open', { id: 'login', cwd: '', kind: 'login', value: extra });
    };
    const check = async () => {
      const who = await loadAccount();
      if (!gate) return;
      if (who?.loggedIn) {
        close();
        toast(`Signed in as ${who.name}`);
        loadModels();
        loadHistory();
      } else if (who?.missing) {
        note.textContent = 'The claude command is not installed. In a terminal run: curl -fsSL https://claude.ai/install.sh | bash';
        timer = setTimeout(check, 4000);
      } else timer = setTimeout(check, 2500);
    };
    const root = h('div', { id: 'login' }, h('div', { class: 'login-card' },
      h('span', { class: 'mascot mood' }), h('h1', {}, 'Please log in'), note,
      h('div', { class: 'form' },
        h('button', { class: 'primary', onclick: () => start('') }, 'Log in with Claude'),
        h('button', { onclick: () => start('console') }, 'Use an API account')),
      box, after,
      h('button', { class: 'quiet', onclick: close }, 'Skip for now')));
    document.body.append(root);
    gate = {
      root,
      data(chunk) {
        shell?.write(chunk);
        text = (text + chunk).slice(-4000);
        link = /https:\/\/[^\s\x07\x1b"]*oauth[^\s\x07\x1b"]*/.exec(text)?.[0] || link;
      },
    };
    timer = setTimeout(check, 2500);
  }

  async function logout() {
    if (!confirm('Sign out? Running sessions keep going until they finish.')) return;
    await call('auth:logout');
    const who = await loadAccount();
    if (!who?.loggedIn) showLogin();
    switchView('chat');
  }

  // ---------- updates ----------

  async function checkUpdate() {
    $('#update').hidden = !(await call('update:check').catch(() => false));
  }

  function init() {
    $('#folder').addEventListener('click', (e) => { e.stopPropagation(); sourceMenu(e.currentTarget); });
    $('#env').addEventListener('click', (e) => { e.stopPropagation(); envMenu(e.currentTarget); });
    $('#branch').addEventListener('click', (e) => { e.stopPropagation(); branchMenu(e.currentTarget); });
    $('#effort-slider').addEventListener('input', (e) => {
      $('#effort').value = EFFORTS[e.target.value];
      $('#effort').dispatchEvent(new Event('change'));
    });
    $('#effort').addEventListener('change', showEffort);
    $('#profile').addEventListener('click', () => switchView('settings'));
    $('#plugin-store').addEventListener('click', () => Pages.openStore());
    $('#update').addEventListener('click', async () => {
      if (confirm('Update Xenon now? It builds in the terminal panel, asks for your password to install, and takes several minutes.')) await terminal('update');
    });
    showEffort();
    loadModels();
    loadAccount().then((who) => { if (who && !who.loggedIn) showLogin(); });
    checkUpdate();
    setInterval(checkUpdate, 6 * 3600e3);
  }

  return { OTHER, modelId, otherModel, checkModel, init, update, sendCloud, showLogin, logout, loadAccount, face, get account() { return me; }, loginData: (d) => gate?.data(d), refreshBranch: () => { branchFor = null; } };
})();
