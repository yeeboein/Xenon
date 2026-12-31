'use strict';
// Customize, Cloud, Scheduled and Settings pages.
const Pages = (() => {
  let tab = 'plugins';
  let ctx;

  const title = (text) => h('h2', {}, text);
  const card = (name, detail, ...actions) => h('div', { class: 'card' }, h('div', {}, h('b', {}, name), h('small', {}, detail || '')), actions.flat(Infinity));
  const button = (label, fn, cls) => h('button', {
    class: cls,
    onclick: async (e) => {
      const b = e.currentTarget;
      b.disabled = true;
      try { await fn(); } finally { b.disabled = false; }
    },
  }, label);
  const report = (r, ok) => toast(r.ok ? ok : (r.err || r.out).trim().slice(0, 600));

  const STORE = 'anthropics/claude-plugins-official';
  const pluginActions = (cwd, again) => (action, id) => async () => {
    report(await call('ext:plugin', { action, id, cwd }), `${action}: ${id}. New sessions will pick this up.`);
    render(again);
  };
  const installedCards = (list, act) => list.filter((p) => !/@builtin$/.test(p.id)).map((p) => card(p.id, `${p.scope || ''} ${p.version === 'unknown' ? '' : p.version || ''}`,
    cost(p.id, ctx.cwd()),
    button(p.enabled ? 'Disable' : 'Enable', act(p.enabled ? 'disable' : 'enable', p.id)),
    /@synced$/.test(p.id) ? null : [button('Update', act('update', p.id)), button('Remove', act('uninstall', p.id), 'danger')]));

  // Well-known MCP servers, added with one click. Sign-in happens on first use.
  const CONNECTORS = [
    ['github', 'GitHub', 'http', 'https://api.githubcopilot.com/mcp/'],
    ['notion', 'Notion', 'http', 'https://mcp.notion.com/mcp'],
    ['linear', 'Linear', 'http', 'https://mcp.linear.app/mcp'],
    ['sentry', 'Sentry', 'http', 'https://mcp.sentry.dev/mcp'],
    ['context7', 'Context7 library docs', 'http', 'https://mcp.context7.com/mcp'],
    ['playwright', 'Playwright browser (needs Node)', 'stdio', 'npx -y @playwright/mcp@latest'],
  ];

  /** Plugins you can rate for yourself; the marketplaces publish no ratings. */
  function stars(id) {
    const mine = ctx.settings().pluginStars[id] || 0;
    return h('span', { class: 'rate', title: 'Your rating' }, [1, 2, 3, 4, 5].map((n) => h('button', { class: n <= mine ? 'on' : '', onclick: async (e) => {
      const row = e.currentTarget.parentElement;
      await ctx.save({ pluginStars: { ...ctx.settings().pluginStars, [id]: n === mine ? 0 : n } });
      row.replaceWith(stars(id));
    } }, '★')));
  }

  const cost = (id, cwd) => button('Cost', async () => {
    const text = await call('ext:details', { id, cwd });
    const box = h('div', { class: 'sheet details' }, h('pre', {}, text), h('button', { onclick: () => box.remove() }, 'Close'));
    $('#view-customize').append(box);
    box.scrollIntoView({ block: 'nearest' });
  });

  async function plugins(body) {
    body.append(h('p', { class: 'dim' }, 'Loading the plugin store…'));
    const cwd = ctx.cwd();
    let data = await call('ext:plugins', cwd);
    if (!data.error && !data.marketplaces.some((m) => m.name === 'claude-plugins-official')) {
      await call('ext:market', { action: 'add', value: STORE, cwd });
      data = await call('ext:plugins', cwd);
    }
    const act = pluginActions(cwd, 'customize');
    const market = h('input', { type: 'text', placeholder: 'owner/repo, git URL or local path' });
    const filter = h('input', { type: 'search', class: 'wide', placeholder: `Search ${data.available.length} plugins` });
    const list = h('div', { class: 'store' });
    const more = h('button', {}, 'Show more');
    let count = 40;
    const ranked = [...data.available].sort((a, b) => (b.installCount || 0) - (a.installCount || 0));
    const fill = () => {
      const q = filter.value.toLowerCase();
      const found = ranked.filter((p) => `${p.name} ${p.description}`.toLowerCase().includes(q) && (!category.value || p.category === category.value)
        && (!rated.checked || ctx.settings().pluginStars[p.pluginId || p.name]));
      list.replaceChildren(...found.slice(0, count).map((p) => card(p.name,
        `${p.category ? `${p.category} · ` : ''}${p.description || ''}${p.installCount ? ` · ${p.installCount.toLocaleString()} installs` : ''}`,
        stars(p.pluginId || p.name), button('Install', act('install', p.pluginId || p.name), 'primary'))));
      more.hidden = found.length <= count;
    };
    const category = h('select', {}, h('option', { value: '' }, 'All categories'), [...new Set(data.available.map((p) => p.category).filter(Boolean))].sort().map((c) => h('option', { value: c }, c)));
    category.hidden = category.options.length < 2;
    const rated = h('input', { type: 'checkbox' });
    for (const el of [category, rated]) el.addEventListener('change', () => { count = 40; fill(); });
    filter.addEventListener('input', () => { count = 40; fill(); });
    more.addEventListener('click', () => { count += 60; fill(); });
    fill();
    const installed = installedCards(data.installed, act);
    body.replaceChildren(
      data.error ? h('p', { class: 'note error' }, data.error) : '',
      h('h3', {}, 'Installed'),
      ...(installed.length ? installed : [h('p', { class: 'dim' }, 'Nothing installed yet. You can also ask in a chat: “make me a plugin that … and add it to Xenon”.')]),
      installed.length ? h('div', { class: 'form' }, button('Update all', async () => {
        const r = await call('ext:updateAll', cwd);
        toast(r.failed.length ? `Updated ${r.updated}. Could not update: ${r.failed.join(', ')}` : `Updated ${r.updated} plugins. New sessions will pick this up.`);
        render('customize');
      })) : '',
      h('h3', {}, 'Store'), filter, h('div', { class: 'form' }, category, h('label', {}, rated, ' Only ones I rated')), list, more,
      h('h3', {}, 'Marketplaces'),
      ...data.marketplaces.map((m) => card(m.name, m.repo || m.url || m.path || m.source,
        button('Remove', async () => { report(await call('ext:market', { action: 'remove', value: m.name, cwd }), 'Removed'); render('customize'); }, 'danger'))),
      h('div', { class: 'form' }, market, button('Add marketplace', async () => { report(await call('ext:market', { action: 'add', value: market.value, cwd }), 'Marketplace added'); render('customize'); })),
    );
  }

  async function connectors(body) {
    body.append(h('p', { class: 'dim' }, 'Checking servers…'));
    const cwd = ctx.cwd();
    const data = await call('ext:mcp', cwd);
    const name = h('input', { type: 'text', placeholder: 'Name' });
    const transport = h('select', {}, h('option', { value: 'stdio' }, 'Local command'), h('option', { value: 'http' }, 'Remote (HTTP)'), h('option', { value: 'sse' }, 'Remote (SSE)'));
    const target = h('input', { type: 'text', placeholder: 'Command or URL' });
    const env = h('input', { type: 'text', placeholder: 'ENV=value or "Header: value" (optional)' });
    const scope = h('select', {}, h('option', { value: 'user' }, 'All projects'), h('option', { value: 'local' }, 'This folder, just me'), h('option', { value: 'project' }, 'This folder, shared'));
    const add = async () => {
      const extra = env.value.trim() ? [env.value.trim()] : [];
      const server = { name: name.value, transport: transport.value, target: target.value, scope: scope.value, [transport.value === 'stdio' ? 'env' : 'headers']: extra };
      report(await call('ext:mcpAdd', { server, cwd }), 'Server added');
      render('customize');
    };
    body.replaceChildren(
      h('p', { class: 'dim' }, 'Local and remote MCP servers, plus any connectors linked to your account.'),
      data.error ? h('p', { class: 'note error' }, data.error) : '',
      ...(data.servers.length ? data.servers.map((s) => card(s.name, `${s.target} — ${s.status}`,
        button('Remove', async () => { report(await call('ext:mcpRemove', { name: s.name, cwd }), 'Removed'); render('customize'); }, 'danger'))) : [h('p', { class: 'dim' }, 'No servers yet.')]),
      h('h3', {}, 'One-click connectors'),
      ...CONNECTORS.map(([id, label, transport, target]) => {
        const added = data.servers.some((s) => s.name === id);
        return card(label, target, added ? h('span', { class: 'dim' }, 'Added') : button('Add', async () => {
          report(await call('ext:mcpAdd', { server: { name: id, transport, target, scope: 'user', env: [], headers: [] }, cwd }), `Added ${label}. If it asks you to sign in, use /mcp in the Terminal.`);
          render('customize');
        }, 'primary'));
      }),
      h('h3', {}, 'Add a server'), h('div', { class: 'form' }, name, transport, target, env, scope, button('Add', add, 'primary')),
    );
  }

  async function skills(body) {
    body.replaceChildren(Skills.panel(ctx.cwd()));
  }

  async function memory(body) {
    const cwd = ctx.cwd();
    const scope = h('select', {}, h('option', { value: 'global' }, 'Instructions for all projects'), cwd ? h('option', { value: 'project' }, 'Instructions for this folder') : null);
    const text = h('textarea', { class: 'wide', spellcheck: false });
    const load = async () => { text.value = await call('memory:read', { scope: scope.value, cwd }); };
    scope.addEventListener('change', load);
    await load();
    body.replaceChildren(h('div', { class: 'form' }, scope, button('Save', async () => { await call('memory:write', { scope: scope.value, cwd, text: text.value }); toast('Saved'); }, 'primary')), h('p'), text);
  }

  function customize(root) {
    const tabs = { plugins: ['Plugins', plugins], connectors: ['Connectors', connectors], skills: ['Skills', skills], memory: ['Memory', memory] };
    const body = h('div');
    root.append(title('Customize'), h('div', { class: 'tabs' }, Object.entries(tabs).map(([id, [label]]) =>
      h('button', { class: id === tab ? 'tab active' : 'tab', onclick: () => { tab = id; render('customize'); } }, label))), body);
    tabs[tab][1](body).catch((e) => body.replaceChildren(h('p', { class: 'note error' }, e.message)));
  }

  function cloud(root) {
    const task = h('input', { type: 'text', placeholder: 'What should the cloud session do?' });
    root.append(title('Cloud'),
      h('p', { class: 'dim' }, 'Cloud sessions run on remote servers against your repository. They open in the terminal panel.'),
      h('div', { class: 'form' }, task, button('Start cloud session', () => ctx.terminal('cloud', task.value.trim()), 'primary')),
      h('h3', {}, 'Continue a cloud session here'), card('Teleport', 'Pull a web session down into this folder.', button('Choose session', () => ctx.terminal('teleport'))),
      card('Web', 'Open your cloud sessions in the browser.', button('Open', () => call('link:open', 'https://claude.ai/code'))),
      card('Account connectors', 'Manage the connectors and plugins linked to your account.', button('Open', () => call('link:open', 'https://claude.ai/settings/connectors'))),
    );
  }

  function scheduled(root) {
    Auto.page(root, ctx, title, () => render('scheduled'));
  }

  let screens = [];
  function settings(root) {
    call('screen:list').then((list) => { if (list.length !== screens.length) { screens = list; render('settings'); } });
    const s = ctx.settings();
    const row = (label, help, control) => h('div', { class: 'setting' }, h('div', {}, label, h('small', {}, help)), control);
    const group = (name, ...rows) => h('section', {}, h('h3', {}, name), h('div', { class: 'group-card' }, rows));
    const toggle = (key) => h('input', { type: 'checkbox', checked: s[key], onchange: (e) => ctx.save({ [key]: e.target.checked }) });
    const theme = h('select', { onchange: (e) => ctx.save({ theme: e.target.value }) }, h('option', { value: 'dark' }, 'Dark'), h('option', { value: 'light' }, 'Light'));
    theme.value = s.theme;
    const bin = h('input', { type: 'text', value: s.bin, onchange: (e) => ctx.save({ bin: e.target.value.trim() || 'claude' }) });
    const who = Shell.account;
    const nameField = h('input', { type: 'text', value: s.displayName, placeholder: who?.name || 'Your name', onchange: async (e) => { await ctx.save({ displayName: e.target.value.trim().slice(0, 40) }); await Shell.loadAccount(); } });
    const pluginList = h('div', {}, h('p', { class: 'dim' }, 'Loading…'));
    const loadPlugins = async () => {
      const data = await call('ext:plugins', ctx.cwd());
      const cards = installedCards(data.installed, pluginActions(ctx.cwd(), 'settings'));
      pluginList.replaceChildren(...(cards.length ? cards : [h('p', { class: 'dim' }, 'No plugins yet. Ask in a chat to make one, or visit the store.')]));
    };
    loadPlugins().catch((e) => pluginList.replaceChildren(h('p', { class: 'note error' }, String(e))));
    root.append(title('Settings'),
      group('Account',
      row('Account', who?.loggedIn ? `Signed in${who.email ? ` as ${who.email}` : ''}` : 'Not signed in',
        who?.loggedIn ? button('Sign out', Shell.logout) : button('Log in', Shell.showLogin, 'primary')),
      row('Your name', 'Shown at the bottom of the sidebar.', nameField),
      row('Profile picture', 'Uses your system or GitHub picture unless you choose one.',
        button('Choose…', async () => { try { await call('profile:picture'); } catch (e) { toast(String(e)); } await ctx.save({}); await Shell.loadAccount(); }))),
      group('Look',
        ...Fun.rows(s, ctx, row, () => render('settings')),
      row('Theme', 'Appearance of the app.', theme),
      row('Accent color', 'Blue is the default. Xen, the icons and the computer-use border follow it.', h('div', { class: 'swatches' }, ['#5b93ff', '#8b7cf6', '#2fb8ac', '#46b96b', '#e56aa8', '#e2a03f'].map((c) =>
        h('button', { class: s.accent === c ? 'swatch on' : 'swatch', style: `background:${c}`, title: c, onclick: async () => { await ctx.save({ accent: c }); render('settings'); } }))))),
      group('What Claude may do',
      screens.length > 1 ? row('Screen Claude may see', 'Computer use only captures and clicks on this one. New sessions.',
        h('select', { onchange: (e) => ctx.save({ monitor: e.target.value }) }, [{ value: '', name: 'All screens' }, ...screens].map((m) => h('option', { value: m.value, selected: s.monitor === m.value }, m.name)))) : null,
      row('Computer use', 'Let sessions see your screen and control mouse and keyboard. A blue border shows while it happens; Ctrl+Alt+Esc stops it. Each action still follows the permission mode. Applies to new sessions.', toggle('computerUse')),
      row('Test the computer-use border', 'Shows the border round your screen for five seconds.', button('Test', () => call('rim:test'))),
      row('Pause computer use when I move the mouse', 'Works on X11 and Hyprland.', toggle('pauseOnMouse')),
      row('Apps computer use may control', 'Comma separated window classes, such as firefox, kitty. Empty means any app. Works on X11 and Hyprland. It limits clicks and typing, not commands run in a shell.',
        h('input', { type: 'text', value: s.allowApps, placeholder: 'any', onchange: (e) => ctx.save({ allowApps: e.target.value }) })),
      row('Record computer use for replay', 'Screenshots and typed text are kept on this computer for a week.', toggle('recordReplay')),
      row('Allow bypass permissions mode', 'Lets you pick a mode that runs every action without asking. Applies to new sessions.', toggle('allowBypass')),
      row('Let Claude run Bash commands always (NOT RECOMMENDED)', 'Commands run without asking, with your account’s permissions, including in scheduled tasks. A wrong one can delete files. Plan mode still asks.',
        h('input', { type: 'checkbox', checked: s.autoBash, onchange: async (e) => { await ctx.save({ autoBash: e.target.checked }); render('settings'); } })),
      ...Safety.rows(s, ctx, row, () => render('settings')),
      s.autoBash ? row('Blocked commands', 'Separated by commas, such as rm, sudo, git push. Claude is refused these. This catches ordinary use, not a command disguised inside a script, so it is not a safety guarantee. New sessions enforce it most strictly.',
        h('textarea', { rows: 2, value: s.blockedCommands, onchange: (e) => ctx.save({ blockedCommands: e.target.value }) })) : null),
      group('App',
      row('Show the CLI while working', 'Opens a live command line view beside the chat when a task starts.', toggle('showCli')),
      row('Change marks in the file tree', 'Shows which files are new or modified.', toggle('changeMarkers')),
      row('Control my browser', 'Uses the Claude in Chrome extension, which you install in Chrome or Chromium.', toggle('chrome')),
      row('Ask before “send” or “buy” clicks', 'A dialog appears before computer use clicks something that sends, spends or deletes. Needs kdialog or zenity.', toggle('confirmClicks')),
      row('Show where it will click', 'A ring flashes on screen just before each click.', toggle('ghostCursor')),
      row('Hide windows from screenshots', 'Titles or app names, separated by commas. They are blacked out. X11 and Hyprland, needs imagemagick.',
        h('input', { type: 'text', value: s.hideWindows, placeholder: 'keepassxc, Signal', onchange: (e) => ctx.save({ hideWindows: e.target.value }) })),
      row('Start at login, in the tray', 'So scheduled tasks run without you opening Xenon.', h('input', { type: 'checkbox', checked: s.startHidden, onchange: (e) => call('autostart:set', e.target.checked).then(() => { s.startHidden = e.target.checked; }) })),
      row('Tell my phone when a task finishes', 'A push address such as https://ntfy.sh/your-secret-topic. Only the task name is sent.',
        h('input', { type: 'text', value: s.ntfyUrl, placeholder: 'https://ntfy.sh/…', onchange: (e) => ctx.save({ ntfyUrl: e.target.value.trim() }) })),
      row('Follow the system colours', 'Uses the KDE accent colour and light or dark.', toggle('followSystem')),
      ...[['quick', 'New chat'], ['region', 'Screenshot a region'], ['mini', 'Pop-up question box'], ['explain', 'Explain what is on the clipboard']].map(([id, label]) =>
        row(`Shortcut: ${label}`, 'Works from any app, on X11. Write it like Ctrl+Alt+M, or leave it empty.', h('input', { type: 'text', value: s.shortcuts[id] || '', onchange: async (e) => {
          s.shortcuts = { ...s.shortcuts, [id]: e.target.value.trim() };
          const failed = await call('shortcuts:set', s.shortcuts);
          toast(failed.length ? `Could not use ${failed.join(', ')}. Another app may have it.` : 'Shortcuts saved.');
        } }))),
      row('Warn before sending secrets', 'Asks first if a message looks like it holds a key or password.', toggle('secretCheck')),
      row('Archive old chats', 'Moves chats untouched for 30 days out of the way. Pinned ones stay.', h('button', { onclick: () => Archive.old(30) }, 'Archive now')),
      row('Cloud chats in the sidebar', 'Lists your Claude Code cloud sessions, using your saved sign-in.', toggle('showCloud')),
      row('Name chats automatically', 'Asks a small model for a short title after the first reply. Uses a little of your plan.', toggle('autoTitle')),
      row('Keep running in the tray', 'Closing the window hides it, so scheduled tasks keep working.', toggle('closeToTray')),
      row('Usage warning at', 'Notify when this share of a plan limit is used.', h('select', { onchange: (e) => ctx.save({ warnAt: Number(e.target.value) }) },
        [50, 70, 80, 90, 95].map((n) => h('option', { value: n, selected: n === s.warnAt }, `${n}%`)))),
      row('Hold scheduled tasks near the limit', 'They run after the limit resets.', toggle('holdTasks')),
      row('Allow or deny from notifications', 'Buttons on permission notifications, for short commands only. Needs notify-send.', toggle('notifyButtons')),
      row('CLI command', 'Name or full path of the command line tool.', bin),
      row('Full terminal interface', 'For any command the graphical view does not cover.', button('Open', () => ctx.terminal('cli')))),
      h('h3', {}, 'Skills'), Skills.panel(ctx.cwd()),
      Safety.section(ctx.cwd()),
      Organise.settingsSection(),
      h('h3', {}, 'Plugins'), pluginList, h('div', { class: 'form' }, button('Open the plugin store', openStore)),
      h('h3', {}, 'Saved prompts'),
      ...(s.prompts.length ? s.prompts.map((p) => card(p.name, p.text.slice(0, 160), button('Delete', async () => { await ctx.save({ prompts: s.prompts.filter((x) => x.id !== p.id) }); render('settings'); }, 'danger')))
        : [h('p', { class: 'dim' }, 'Type a message, press Ctrl+K and choose “Save message box as a prompt”.')]),
      h('h3', {}, 'Bars and shortcuts'),
      h('p', { class: 'dim' }, 'For Wayland compositors, bind these commands to keys:'),
      h('pre', {}, 'xenon --quick    # new session\nxenon --region   # attach part of the screen\nxenon-ask        # ask from fuzzel or rofi'),
      h('p', { class: 'dim' }, 'Waybar module:'),
      h('pre', {}, '"custom/xenon": {\n  "exec": "xenon-waybar",\n  "return-type": "json",\n  "interval": 2,\n  "on-click": "xenon"\n}'),
      h('p', { class: 'dim' }, `Xenon ${s.version} · Ctrl+Alt+Space opens a new session from anywhere (X11 and supporting Wayland desktops).`),
    );
  }

  const views = { customize, cloud, scheduled, settings, usage: (root) => Usage.page(root, ctx) };
  function render(view) {
    const root = $(`#view-${view}`);
    if (!views[view] || root.hidden) return;
    root.replaceChildren();
    views[view](root);
  }

  function openStore() {
    tab = 'plugins';
    switchView('customize');
  }

  return { init: (c) => { ctx = c; }, render, openStore };
})();
