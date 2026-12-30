'use strict';
// Session list with grouping: by date, project, status or your own groups.
const Sidebar = (() => {
  let ctx;
  let menu = null;
  let naming = false;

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

  function dayGroup(time) {
    const start = new Date().setHours(0, 0, 0, 0);
    if (time >= start) return 'Today';
    if (time >= start - 86400e3) return 'Yesterday';
    return time >= start - 6 * 86400e3 ? 'Previous 7 days' : 'Older';
  }

  const statusOf = (item) => (item.state?.chat.asks.size ? 'Needs you' : item.state?.running ? 'Working' : 'Done');

  /** Split sessions into ordered [{ id, name, items }] sections. */
  function sections(items, settings) {
    const pinned = items.filter((i) => settings.pinned.includes(i.id));
    const rest = items.filter((i) => !settings.pinned.includes(i.id));
    return [...(pinned.length ? [{ id: 'pinned', name: 'Pinned', items: pinned }] : []), ...grouped(rest, settings)];
  }

  function grouped(items, settings) {
    const by = settings.groupBy;
    if (by === 'group') {
      const out = settings.groups.map((g) => ({ id: g.id, name: g.name, items: [], custom: g }));
      const rest = { id: '', name: 'Ungrouped', items: [] };
      for (const item of items) (out.find((s) => s.id === settings.sessionGroup[item.id]) || rest).items.push(item);
      return [...out, rest];
    }
    const name = by === 'project' ? (i) => ctx.shortPath(i.cwd) : by === 'status' ? statusOf : (i) => dayGroup(i.updated);
    const map = new Map(by === 'status' ? ['Needs you', 'Working', 'Done'].map((n) => [n, []]) : []);
    for (const item of items) {
      if (!map.has(name(item))) map.set(name(item), []);
      map.get(name(item)).push(item);
    }
    return [...map].filter(([, list]) => list.length).map(([n, list]) => ({ id: n, name: n, items: list }));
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
        await ctx.save({ groups: [...ctx.settings().groups, { id, name }], groupBy: 'group' });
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

  async function updateGroups(groups) {
    await ctx.save({ groups });
    ctx.render();
  }

  function itemMenu(anchor, item) {
    const groups = ctx.settings().groups;
    openMenu(anchor, [
      { label: 'Open in new column', run: () => ctx.openColumn(item) },
      item.id && { label: ctx.settings().pinned.includes(item.id) ? 'Unpin' : 'Pin to top', run: () => ctx.pin(item.id) },
      { label: 'Export as Markdown', run: () => ctx.export(item) },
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
      class: state && state === current ? 'session active' : 'session',
      draggable: !!item.id,
      ondragstart: (e) => e.dataTransfer.setData('text/x-session', item.id),
      oncontextmenu: (e) => { e.preventDefault(); itemMenu(e.currentTarget, item); },
    },
    state?.chat.asks.size ? h('span', { class: 'dot wait', title: 'Waiting for you' }) : state?.running ? h('span', { class: 'dot', title: 'Working' }) : null,
    h('button', { title: `${item.title}\n${item.cwd}`, 'data-id': item.id, onclick: (e) => (e.ctrlKey ? ctx.openColumn(item) : open()) }, item.title),
    h('button', { class: 'act', title: 'More', onclick: (e) => { e.stopPropagation(); itemMenu(e.currentTarget, item); } }, '⋯'));
  }

  function render(items, current) {
    if (naming) return;
    const settings = ctx.settings();
    const list = $('#sessions');
    list.replaceChildren();
    for (const section of sections(items, settings)) {
      const g = section.custom;
      const collapsed = g?.collapsed;
      const head = h('div', { class: 'group' },
        h('span', {}, g ? `${collapsed ? '▸' : '▾'} ${section.name}` : section.name),
        g ? h('button', { class: 'act', title: 'Delete group (sessions are kept)', onclick: (e) => { e.stopPropagation(); updateGroups(settings.groups.filter((x) => x.id !== g.id)); } }, '×') : null);
      if (g) head.addEventListener('click', () => updateGroups(settings.groups.map((x) => (x.id === g.id ? { ...x, collapsed: !x.collapsed } : x))));
      if (settings.groupBy === 'group' && section.id !== 'pinned') {
        head.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('text/x-session')) { e.preventDefault(); e.stopPropagation(); head.classList.add('drop'); } });
        head.addEventListener('dragleave', () => head.classList.remove('drop'));
        head.addEventListener('drop', (e) => { e.preventDefault(); e.stopPropagation(); assign(e.dataTransfer.getData('text/x-session'), section.id); });
      }
      list.append(head);
      if (!collapsed) section.items.forEach((item) => list.append(row(item, current)));
    }
  }

  return {
    init(c) {
      ctx = c;
      $('#group-by').value = c.settings().groupBy;
      $('#group-by').addEventListener('change', async (e) => { await c.save({ groupBy: e.target.value }); c.render(); });
      $('#new-group').addEventListener('click', () => newGroup());
    },
    render(items, current) {
      $('#group-by').value = ctx.settings().groupBy;
      render(items, current);
    },
    sections,
  };
})();
