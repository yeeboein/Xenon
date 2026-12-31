'use strict';
// Session list, filed into your own groups. Anything not filed is Uncategorised.
const Sidebar = (() => {
  let ctx;
  let menu = null;
  let naming = false;
  let showArchived = false;

  const closeMenu = () => { menu?.remove(); menu = null; };
  document.addEventListener('click', (e) => { if (menu && !menu.contains(e.target)) closeMenu(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });

  function openMenu(anchor, entries) {
    closeMenu();
    menu = h('div', { class: 'popup' }, entries.map((e) => (e.heading
      ? h('div', { class: 'group' }, e.heading)
      : h('button', { onclick: (ev) => { ev.stopPropagation(); closeMenu(); e.run(); } }, e.label))));
    document.body.append(menu);
    const r = anchor.getBoundingClientRect();
    menu.style.left = `${Math.min(r.left, window.innerWidth - menu.offsetWidth - 8)}px`;
    menu.style.top = `${Math.min(r.bottom + 4, window.innerHeight - menu.offsetHeight - 8)}px`;
  }

  /** Split sessions into ordered [{ id, name, items }] sections. */
  function sections(items, settings) {
    const archived = items.filter((i) => Archive.has(i.id));
    const live = items.filter((i) => !Archive.has(i.id));
    const pinned = live.filter((i) => settings.pinned.includes(i.id));
    const rest = live.filter((i) => !settings.pinned.includes(i.id));
    // A search looks inside the archive too.
    const collapsed = !showArchived && !$('#search').value;
    return [...(pinned.length ? [{ id: 'pinned', name: 'Pinned', items: pinned }] : []), ...grouped(rest, settings),
      ...(archived.length ? [{ id: 'archived', name: 'Archived', collapsed, items: archived }] : [])];
  }

  function grouped(items, settings) {
    const out = settings.groups.map((g) => ({ id: g.id, name: g.name, collapsed: g.collapsed, custom: g, items: [] }));
    const rest = { id: '', name: 'Uncategorised', collapsed: settings.uncategorisedCollapsed, items: [] };
    for (const item of items) (out.find((s) => s.id === settings.sessionGroup[item.id]) || rest).items.push(item);
    return [...out, rest];
  }

  async function assign(id, groupId) {
    const map = { ...ctx.settings().sessionGroup };
    if (groupId) map[id] = groupId;
    else delete map[id];
    await ctx.save({ sessionGroup: map });
    ctx.render();
  }

  function newGroup(forSession) {
    const field = h('input', { type: 'text', class: 'group-name', placeholder: 'Group name' });
    naming = true;
    let finished = false;
    const finish = async (keep) => {
      if (finished) return;
      finished = true;
      naming = false;
      const name = field.value.trim().slice(0, 60);
      field.remove();
      if (keep && name) {
        const id = crypto.randomUUID();
        await ctx.save({ groups: [...ctx.settings().groups, { id, name }] });
        if (forSession) await assign(forSession, id);
      }
      ctx.render();
    };
    field.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') finish(true);
      else if (e.key === 'Escape') { e.stopPropagation(); finish(false); }
    });
    field.addEventListener('blur', () => finish(true));
    $('#sessions').before(field);
    field.focus();
  }


  function itemMenu(anchor, item) {
    const groups = ctx.settings().groups;
    openMenu(anchor, [
      { label: 'Open in new column', run: () => ctx.openColumn(item) },
      item.id && { label: ctx.settings().pinned.includes(item.id) ? 'Unpin' : 'Pin to top', run: () => ctx.pin(item.id) },
      { label: 'Export as Markdown', run: () => ctx.export(item) },
      item.id && { label: Selection.has(item.id) ? 'Unselect' : 'Select (or Shift+click)', run: () => Selection.toggle(item) },
      item.id && { label: Archive.has(item.id) ? 'Unarchive' : 'Archive', run: () => Archive.set([item.id], !Archive.has(item.id)) },
      item.id && { label: 'Tags…', run: () => Organise.editTags(anchor, item.id) },
      item.file && { label: 'Add to current message as context', run: () => Organise.addAsContext(item) },
      item.id && { label: 'Rename', run: () => ctx.rename(item) },
      item.id && { heading: 'Move to group' },
      ...(item.id ? groups.map((g) => ({ label: g.name, run: () => assign(item.id, g.id) })) : []),
      item.id && { label: '＋ New group…', run: () => newGroup(item.id) },
      item.id && ctx.settings().sessionGroup[item.id] && { label: 'Remove from group', run: () => assign(item.id, '') },
      item.file && { heading: '' },
      item.file && { label: 'Move to trash', run: () => ctx.remove(item) },
    ].filter(Boolean));
  }

  function row(item, current) {
    const state = item.state;
    const open = () => ctx.open(item);
    return h('div', {
      class: `session${state && state === current ? ' active' : ''}${Selection.has(item.id) ? ' picked' : ''}`,
      draggable: !!item.id,
      ondragstart: (e) => e.dataTransfer.setData('text/x-session', item.id),
      oncontextmenu: (e) => { e.preventDefault(); itemMenu(e.currentTarget, item); },
    },
    state?.chat.asks.size ? h('span', { class: 'dot wait', title: 'Waiting for you' }) : state?.running ? h('span', { class: 'dot', title: 'Working' }) : null,
    h('button', { class: 'title', title: `${item.title}\n${item.cwd}`, 'data-id': item.id, onclick: (e) => (e.shiftKey || Selection.size ? Selection.toggle(item) : e.ctrlKey ? ctx.openColumn(item) : open()) }, item.title),
    Organise.tagsOf(item.id).slice(0, 2).map((t) => h('span', { class: 'tag-chip' }, t)),
    h('button', { class: 'act', title: 'More', onclick: (e) => { e.stopPropagation(); itemMenu(e.currentTarget, item); } }, '⋯'));
  }

  function render(items, current) {
    if (naming) return;
    const settings = ctx.settings();
    const list = $('#sessions');
    list.replaceChildren();
    for (const section of sections(items, settings)) {
      const g = section.custom;
      const pinned = section.id === 'pinned';
      const head = h('div', { class: 'group' },
        h('span', { style: g?.color ? `color:${g.color}` : '' }, pinned ? section.name : `${section.collapsed ? '▸' : '▾'} ${g?.icon ? `${g.icon} ` : ''}${section.name} (${section.items.length})`),
        g ? h('button', { class: 'act', title: 'Colour, icon, order', onclick: (e) => { e.stopPropagation(); Organise.groupMenu(e.currentTarget, g); } }, '⋯') : null);
      if (g) Organise.draggableGroup(head, g);
      if (section.id === 'archived') head.addEventListener('click', () => { showArchived = !showArchived; ctx.render(); });
      else if (!pinned) {
        head.addEventListener('click', async () => {
          if (g) {
            await ctx.save({ groups: settings.groups.map((x) => (x.id === g.id ? { ...x, collapsed: !x.collapsed } : x)) });
            return ctx.render();
          }
          await ctx.save({ uncategorisedCollapsed: !section.collapsed });
          ctx.render();
        });
        head.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('text/x-session')) { e.preventDefault(); e.stopPropagation(); head.classList.add('drop'); } });
        head.addEventListener('dragleave', () => head.classList.remove('drop'));
        head.addEventListener('drop', (e) => { e.preventDefault(); e.stopPropagation(); assign(e.dataTransfer.getData('text/x-session'), section.id); });
      }
      list.append(head);
      if (!section.collapsed) section.items.forEach((item) => list.append(row(item, current)));
    }
    Cloud.section(list, current, $('#search').value.toLowerCase());
    Selection.bar();
  }

  return {
    init(c) {
      ctx = c;
      $('#new-group').addEventListener('click', () => newGroup());
    },
    render,
    sections,
    menu: openMenu,
  };
})();
