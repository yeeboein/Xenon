'use strict';
// Cloud chats in the sidebar, moving a chat to the cloud, and the master prompt.
const Cloud = (() => {
  let sessions = [];
  let problem = '';
  let loading = false;
  let shut = false;

  async function load() {
    if (loading || !settings.showCloud) return;
    loading = true;
    renderSidebar();
    try {
      sessions = await call('cloud:list');
      problem = '';
    } catch (e) {
      sessions = [];
      problem = String(e);
    }
    loading = false;
    renderSidebar();
  }

  /** The "Cloud" section at the bottom of the session list. */
  function section(list, current, filter) {
    if (!settings.showCloud) return;
    const items = sessions.filter((s) => s.title.toLowerCase().includes(filter));
    const head = h('div', { class: 'group', onclick: () => { shut = !shut; renderSidebar(); } },
      h('span', {}, `${shut ? '▸' : '▾'} ☁ Cloud${loading ? ' …' : ` (${items.length})`}`),
      h('button', { class: 'act', title: 'Refresh cloud chats', onclick: (e) => { e.stopPropagation(); load(); } }, '⟳'));
    list.append(head);
    if (shut) return;
    if (problem) list.append(h('p', { class: 'cloud-note' }, problem));
    for (const s of items) {
      list.append(h('div', { class: current?.cloud?.id === s.id ? 'session active' : 'session' },
        /run|work/i.test(s.status) ? h('span', { class: 'dot', title: 'Working' }) : null,
        h('button', { class: 'title', title: s.title, onclick: () => view(s) }, s.title)));
    }
  }

  const terminalFor = (kind, id) => terminal(kind, id);
  const web = (s) => call('link:open', `https://claude.ai/code/${s.id}`);

  /** Show a cloud chat's messages, with the ways of carrying it on. */
  async function view(s) {
    const already = [...open.values()].find((x) => x.cloud?.id === s.id);
    if (already) return show(already);
    const state = newState('', { title: s.title, cloud: s });
    state.chat.add(h('div', { class: 'cloud-bar' },
      h('b', {}, '☁ Cloud session'),
      h('button', { class: 'primary', onclick: () => terminalFor('cloud', s.id) }, 'Reply to it'),
      h('button', { title: 'Continue it on this computer', onclick: () => terminalFor('teleport', s.id) }, 'Bring to this computer'),
      h('button', { onclick: () => web(s) }, 'Open in browser'),
      h('button', { onclick: () => { columns = columns.filter((x) => x !== state); state.chat.column.remove(); open.delete(state.key); current = null; view(s); } }, '⟳ Refresh')));
    const status = h('div', { class: 'note' }, 'Loading…');
    state.chat.add(status);
    show(state);
    try {
      const events = await call('cloud:events', s.api);
      events.forEach((e) => state.chat.replay(e));
      Extras.bars(state.chat);
      status.textContent = events.length ? '' : 'No messages to show here. Open it in the browser to see it.';
      if (events.length) status.remove();
    } catch (e) {
      status.textContent = String(e);
    }
    state.chat.scroll();
  }

  /** Start a cloud session that carries on from the chat on screen. */
  async function move() {
    const state = current;
    const entries = state?.chat.entries || [];
    if (!state || state.cloud) return toast(state ? 'This chat is already in the cloud.' : 'Open a chat first.');
    if (state.running) return toast('Wait for the current task to finish, or stop it first.');
    const said = entries.flatMap((e) => (e.message.content || []).filter?.((b) => b.type === 'text').map((b) => `${e.type === 'user' ? 'Me' : 'You'}: ${b.text}`) || []);
    if (!said.length) return toast('There is nothing in this chat to move yet.');
    // Keep the first request and the most recent turns.
    let recent = said.slice(1).join('\n\n');
    if (recent.length > 24000) recent = `…\n${recent.slice(-24000)}`;
    const handoff = `We are moving a chat from my computer to a cloud session. Read it, tell me briefly where we are, and wait for my next message unless something was clearly left half done.\n\nTitle: ${state.title}\n\n${said[0].slice(0, 6000)}\n\n${recent}`;
    let note = 'The cloud works from your repository on GitHub: push anything it needs to see.';
    try {
      const d = await call('project:diff', state.cwd || settings.home);
      if (!d.repo) note = 'This folder is not a git repository, so the cloud session gets the conversation but none of the files.';
      else if (d.status.trim()) note = 'You have uncommitted changes. The cloud will not see them until you commit and push.';
    } catch { /* the general note is enough */ }
    folder = state.cwd;
    await terminal('cloud', handoff);
    toast(`Moving to the cloud. ${note}`);
    setTimeout(load, 8000);
  }

  /** Rewrite what is in the message box into something fuller. */
  async function master() {
    const button = $('#master');
    const before = input.value;
    if (!before.trim()) return toast('Type something first, then press Master prompt.');
    if (!await Secrets.confirmSend(before)) return;
    button.disabled = true;
    button.classList.add('busy');
    try {
      const better = await call('prompt:master', { text: before, cwd: folder });
      if (input.value !== before) return toast('You changed the message, so the rewrite was dropped.');
      input.value = better;
      autosize();
      input.focus();
      const undo = h('button', { class: 'chip', onclick: () => { input.value = before; autosize(); undo.remove(); input.focus(); } }, '↶ Undo master prompt');
      $('#chips').append(undo);
    } catch (e) {
      toast(String(e));
    } finally {
      button.disabled = false;
      button.classList.remove('busy');
    }
  }

  return { load, section, view, move, master };
})();
