'use strict';
// Tags, group looks, auto-grouping, titles, voice, backups and the first-run tour.
const Organise = (() => {
  const COLOURS = ['', '#5b93ff', '#8b7cf6', '#2fb8ac', '#46b76a', '#e06aa9', '#e3a03c', '#f4707a'];
  const ICONS = ['', '🎮', '🛠', '🌐', '🤖', '📚', '🎨', '🧪', '⭐', '🔒', '💼', '🏠'];

  const tagsOf = (id) => settings.tags?.[id] || [];
  const allTags = () => [...new Set(Object.values(settings.tags || {}).flat())].sort();

  function editTags(anchor, id) {
    const field = h('input', { type: 'text', value: tagsOf(id).join(' '), placeholder: 'Tags, separated by spaces' });
    const box = h('div', { class: 'popup' }, field);
    document.body.append(box);
    const r = anchor.getBoundingClientRect();
    box.style.left = `${r.left}px`;
    box.style.top = `${Math.min(r.bottom + 4, window.innerHeight - 60)}px`;
    let done = false;
    const finish = async (keep) => {
      if (done) return;
      done = true;
      box.remove();
      if (!keep) return;
      const tags = { ...settings.tags };
      const list = [...new Set(field.value.toLowerCase().split(/[\s,#]+/).filter(Boolean))].slice(0, 8);
      if (list.length) tags[id] = list; else delete tags[id];
      await saveSettings({ tags });
      renderSidebar();
    };
    field.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') finish(true); else if (e.key === 'Escape') finish(false); });
    field.addEventListener('blur', () => finish(true));
    field.focus();
  }

  /** Colour, icon and order for one of your groups. */
  function groupMenu(anchor, group) {
    const update = async (patch) => {
      await saveSettings({ groups: settings.groups.map((g) => (g.id === group.id ? { ...g, ...patch } : g)) });
      renderSidebar();
    };
    const move = async (by) => {
      const list = [...settings.groups];
      const at = list.findIndex((g) => g.id === group.id);
      const [g] = list.splice(at, 1);
      list.splice(Math.max(0, at + by), 0, g);
      await saveSettings({ groups: list });
      renderSidebar();
    };
    const box = h('div', { class: 'popup' },
      h('div', { class: 'group' }, 'Colour'),
      h('div', { class: 'picks' }, COLOURS.map((c) => h('button', { class: 'swatch', title: c || 'None', style: `background:${c || 'transparent'};border-color:var(--line-2)`, onclick: () => update({ color: c }) }))),
      h('div', { class: 'group' }, 'Icon'),
      h('div', { class: 'picks' }, ICONS.map((i) => h('button', { onclick: () => update({ icon: i }) }, i || '∅'))),
      h('button', { onclick: () => move(-1) }, 'Move up'), h('button', { onclick: () => move(1) }, 'Move down'),
      h('button', { onclick: async () => { box.remove(); await saveSettings({ groups: settings.groups.filter((g) => g.id !== group.id) }); renderSidebar(); } }, 'Delete group (chats are kept)'));
    document.body.append(box);
    const r = anchor.getBoundingClientRect();
    box.style.left = `${r.left}px`;
    box.style.top = `${Math.min(r.bottom + 4, window.innerHeight - box.offsetHeight - 8)}px`;
    setTimeout(() => document.addEventListener('click', function away(e) { if (!box.contains(e.target)) { box.remove(); document.removeEventListener('click', away); } }));
  }

  /** Drag one group heading onto another to reorder. */
  function draggableGroup(head, group) {
    head.draggable = true;
    head.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/x-group', group.id));
    head.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('text/x-group')) { e.preventDefault(); head.classList.add('drop'); } });
    head.addEventListener('drop', async (e) => {
      const id = e.dataTransfer.getData('text/x-group');
      if (!id || id === group.id) return;
      e.preventDefault();
      const list = [...settings.groups];
      const [moved] = list.splice(list.findIndex((g) => g.id === id), 1);
      list.splice(list.findIndex((g) => g.id === group.id), 0, moved);
      await saveSettings({ groups: list });
      renderSidebar();
    });
  }

  /** File every uncategorised chat under a group named after its project folder. */
  async function autoGroup() {
    const loose = history.filter((i) => !settings.sessionGroup[i.id] && i.cwd && i.cwd !== settings.home);
    if (!loose.length) return toast('Every chat from a project folder is already in a group.');
    const groups = [...settings.groups];
    const map = { ...settings.sessionGroup };
    for (const item of loose) {
      const name = item.cwd.split('/').filter(Boolean).pop().slice(0, 60);
      let g = groups.find((x) => x.name === name);
      if (!g) { g = { id: crypto.randomUUID(), name }; groups.push(g); }
      map[item.id] = g.id;
    }
    if (!confirm(`File ${loose.length} chat(s) into groups named after their project folders?`)) return;
    await saveSettings({ groups, sessionGroup: map });
    renderSidebar();
  }

  /** Attach another chat to the message box, so this one knows what was said there. */
  async function addAsContext(item) {
    const lines = [`# Earlier chat: ${item.title}`, ''];
    for (const e of await call('history:load', item.file)) {
      for (const b of typeof e.message.content === 'string' ? [{ type: 'text', text: e.message.content }] : e.message.content || []) {
        if (b.type === 'text') lines.push(e.type === 'user' ? '## User' : '## Assistant', '', b.text, '');
      }
    }
    const bytes = new TextEncoder().encode(lines.join('\n').slice(-200_000));
    let raw = '';
    for (const byte of bytes) raw += String.fromCharCode(byte);
    const name = `chat-${item.title.replace(/[^\w-]+/g, '-').slice(0, 40)}.md`;
    attachments.push({ name, path: await call('files:stash', { name, data: btoa(raw) }) });
    renderChips();
    switchView('chat');
    input.focus();
  }

  /** Give a new chat a short name. */
  async function autoTitle(state) {
    const first = state.chat.entries.find((e) => e.type === 'user')?.message.content;
    const text = Array.isArray(first) ? first.find((b) => b.type === 'text')?.text : '';
    if (!settings.autoTitle || !state.fresh || !state.id || !text || settings.titles[state.id]) return;
    state.fresh = false;
    try {
      const title = await call('title:suggest', { text, cwd: state.cwd });
      if (settings.titles[state.id]) return;
      await saveSettings({ titles: { ...settings.titles, [state.id]: title } });
      state.title = title;
      await loadHistory();
      refresh();
    } catch { /* the first message stays as the title */ }
  }

  // ---------- voice ----------
  let recording = false;
  async function voice() {
    const button = $('#mic');
    if (recording) {
      recording = false;
      button.classList.remove('rec');
      button.disabled = true;
      try {
        const text = await call('voice:stop');
        if (text) { input.value = `${input.value}${input.value ? ' ' : ''}${text}`; autosize(); input.focus(); }
      } finally { button.disabled = false; }
      return;
    }
    let result = await call('voice:start');
    if (result?.need === 'model') {
      if (!confirm('Voice input runs on your computer and needs a speech model (148 MB, downloaded once from huggingface.co). Download it now?')) return;
      toast('Downloading the speech model…');
      await call('voice:model');
      result = await call('voice:start');
    }
    if (result?.recording) { recording = true; button.classList.add('rec'); toast('Listening. Click the microphone again to finish.'); }
  }

  // ---------- setup, tour, backup, log ----------
  async function checks(body) {
    body.replaceChildren(h('p', { class: 'dim' }, 'Checking…'));
    const items = await call('setup:check');
    body.replaceChildren(...items.map((i) => h('div', { class: 'check' },
      h('b', { class: i.ok ? 'ok' : i.need ? 'bad' : 'dim' }, i.ok ? '✓' : i.need ? '✗' : '○'),
      h('span', {}, i.name), i.ok ? null : h('code', {}, i.hint))));
  }

  function tour() {
    const steps = [
      ['Welcome to Xenon', 'Type what you want done under the mascot. Pick a folder first if it is about a project.'],
      ['Watch and steer', 'View Claude shows the work live. Send a message while it works and press “Send now” to steer it.'],
      ['Stay safe', 'It asks before running things. Undo changes under any message puts your files back.'],
      ['Your computer', 'Green ticks are ready to use. Anything else is optional unless it has a red cross.'],
    ];
    let at = 0;
    const box = h('div', { class: 'overlay' });
    const close = () => { box.remove(); saveSettings({ toured: true }); };
    const draw = () => {
      const list = h('div', { class: 'checks' });
      if (at === steps.length - 1) checks(list);
      box.replaceChildren(h('div', { class: 'dialog tour' }, h('span', { class: 'mascot' }), h('h2', {}, steps[at][0]), h('p', {}, steps[at][1]), list,
        h('div', { class: 'form' }, h('button', { onclick: close }, 'Skip'), h('span', { class: 'grow' }), h('small', { class: 'dim' }, `${at + 1} / ${steps.length}`),
          h('button', { class: 'primary', onclick: () => { if (at === steps.length - 1) close(); else { at += 1; draw(); } } }, at === steps.length - 1 ? 'Start' : 'Next'))));
    };
    draw();
    document.body.append(box);
  }

  function settingsSection() {
    const list = h('div', { class: 'checks' });
    const log = h('pre', { class: 'log', hidden: true });
    const act = (label, fn) => h('button', { onclick: async (e) => { const b = e.currentTarget; b.disabled = true; try { await fn(b); } finally { b.disabled = false; } } }, label);
    return h('section', {},
      h('h3', {}, 'Backup and troubleshooting'),
      h('div', { class: 'sheet' },
        h('div', { class: 'form' },
          act('Back up…', async () => { const file = await call('backup:save'); if (file) toast(`Saved ${file}\nIt contains your chats, so keep it private.`); }),
          act('Restore…', async () => { if (await call('backup:load')) { toast('Restored. Restarting the window.'); location.reload(); } }),
          act('Check my setup', () => checks(list)),
          act('Show the log', async (b) => {
            log.hidden = !log.hidden;
            b.textContent = log.hidden ? 'Show the log' : 'Hide the log';
            if (!log.hidden) { log.textContent = await call('log:read') || 'Nothing has gone wrong yet.'; log.scrollTop = log.scrollHeight; }
          }),
          act('Tour', tour)),
        list, log));
  }

  return { tagsOf, allTags, editTags, groupMenu, draggableGroup, autoGroup, addAsContext, autoTitle, voice, settingsSection, tour };
})();
