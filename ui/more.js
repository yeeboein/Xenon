'use strict';
// Quote-reply, archiving, selecting several chats, and the secret check.

/** Select text in a chat and a button offers to quote it. */
const Quote = (() => {
  let button = null;
  const drop = () => { button?.remove(); button = null; };

  /** The selected text, with drawn maths turned back into what was typed. */
  function selected(sel) {
    const box = h('div', { style: 'position:fixed;left:-9999px;top:0;width:600px' }, sel.getRangeAt(0).cloneContents());
    for (const math of $$('.katex', box)) {
      const tex = $('annotation', math)?.textContent;
      if (tex) math.replaceWith(`$${tex}$`);
    }
    $$('button, .msg-actions, .reply-actions', box).forEach((x) => x.remove());
    if (!$('*', box)) return String(sel);
    document.body.append(box);
    const text = box.innerText;
    box.remove();
    return text.replace(/\n{3,}/g, '\n\n');
  }

  function quote(text) {
    const lines = text.trim().slice(0, 4000).split('\n').map((l) => `> ${l}`).join('\n');
    input.value = `${input.value ? `${input.value.replace(/\n*$/, '')}\n\n` : ''}${lines}\n\n`;
    autosize();
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    Extras.keep(current, input.value);
  }

  document.addEventListener('mouseup', (e) => {
    if (button?.contains(e.target)) return;
    // Wait for the selection to settle after the click.
    setTimeout(() => {
      drop();
      const sel = window.getSelection();
      const text = String(sel);
      const node = sel.rangeCount ? sel.getRangeAt(0).commonAncestorContainer : null;
      const inside = node && (node.nodeType === 1 ? node : node.parentElement)?.closest('.transcript');
      if (!inside || !text.trim()) return;
      const r = sel.getRangeAt(0).getBoundingClientRect();
      button = h('button', { class: 'quote-button', onmousedown: (ev) => ev.preventDefault(), onclick: () => { quote(selected(sel)); window.getSelection().removeAllRanges(); drop(); } }, '❝ Quote reply');
      document.body.append(button);
      button.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - button.offsetWidth - 8))}px`;
      button.style.top = `${r.top > 50 ? r.top - 36 : r.bottom + 6}px`;
    }, 10);
  });
  document.addEventListener('scroll', drop, true);
  return { quote };
})();

const Archive = (() => {
  const has = (id) => !!id && settings.archived.includes(id);

  async function set(ids, on) {
    const rest = settings.archived.filter((i) => !ids.includes(i));
    await saveSettings({ archived: on ? [...rest, ...ids] : rest });
    renderSidebar();
  }

  /** Archive everything untouched for `days`, leaving pinned chats alone. */
  async function old(days) {
    const before = Date.now() - days * 86400000;
    const ids = history.filter((i) => i.updated < before && !has(i.id) && !settings.pinned.includes(i.id)).map((i) => i.id);
    if (ids.length) await set(ids, true);
    toast(ids.length ? `Archived ${ids.length} chats.` : `No chats older than ${days} days.`);
  }

  return { has, set, old };
})();

/** Shift+click chats to act on several at once. */
const Selection = (() => {
  const picked = new Map(); // id -> sidebar item
  const has = (id) => picked.has(id);

  function toggle(item) {
    if (!item.id) return;
    if (picked.has(item.id)) picked.delete(item.id);
    else picked.set(item.id, item);
    renderSidebar();
  }

  function clear() {
    picked.clear();
    renderSidebar();
  }

  async function move(groupId) {
    const map = { ...settings.sessionGroup };
    for (const id of picked.keys()) {
      if (groupId) map[id] = groupId;
      else delete map[id];
    }
    await saveSettings({ sessionGroup: map });
    clear();
  }

  async function tag(anchor) {
    const field = h('input', { type: 'text', class: 'group-name', placeholder: 'Tag for all selected, then Enter' });
    field.addEventListener('keydown', async (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); return field.remove(); }
      if (e.key !== 'Enter') return;
      const name = field.value.trim().replace(/^#/, '').slice(0, 30);
      field.remove();
      if (!name) return;
      const tags = { ...settings.tags };
      for (const id of picked.keys()) tags[id] = [...new Set([...(tags[id] || []), name])];
      await saveSettings({ tags });
      clear();
    });
    anchor.parentElement.after(field);
    field.focus();
  }

  async function trash() {
    const items = [...picked.values()].filter((i) => i.file);
    if (!items.length || !confirm(`Move ${items.length} chats to the trash?`)) return;
    picked.clear();
    for (const item of items) {
      if (item.state) {
        await call('session:stop', { key: item.state.key });
        item.state.chat.column.remove();
        open.delete(item.state.key);
        columns = columns.filter((s) => s !== item.state);
        if (current === item.state) newSession();
      }
      await call('history:delete', item.file);
    }
    await loadHistory();
  }

  /** The bar above the list while something is selected. */
  function bar() {
    const old = $('#selection');
    old?.remove();
    if (!picked.size) return;
    const ids = [...picked.keys()];
    const allArchived = ids.every(Archive.has);
    $('#sessions').before(h('div', { id: 'selection' },
      h('b', {}, `${picked.size} selected`),
      h('button', { onclick: (e) => { e.stopPropagation(); Sidebar.menu(e.currentTarget, [...settings.groups.map((g) => ({ label: g.name, run: () => move(g.id) })), { label: 'Uncategorised', run: () => move('') }]); } }, 'Move'),
      h('button', { onclick: (e) => tag(e.currentTarget) }, 'Tag'),
      h('button', { onclick: async () => { picked.clear(); await Archive.set(ids, !allArchived); } }, allArchived ? 'Unarchive' : 'Archive'),
      h('button', { class: 'danger', onclick: trash }, 'Trash'),
      h('button', { title: 'Stop selecting', onclick: clear }, '✕')));
  }

  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && picked.size && !current?.running) clear(); });
  return { has, toggle, bar, clear, get size() { return picked.size; } };
})();

/** Saved prompts with {{blanks}} ask for them before filling the message box. */
const Template = (() => {
  const names = (text) => [...new Set([...text.matchAll(/\{\{\s*([^{}\n]{1,60}?)\s*\}\}/g)].map((m) => m[1]))];
  const fill = (text, values) => text.replace(/\{\{\s*([^{}\n]{1,60}?)\s*\}\}/g, (all, name) => values[name] ?? all);

  function put(text) {
    input.value = text;
    autosize();
    input.focus();
  }

  function use(text) {
    const blanks = names(text);
    if (!blanks.length) return put(text);
    $('#template-form')?.remove();
    const fields = blanks.map((name) => h('label', {}, name, h('input', { type: 'text', 'data-name': name })));
    const form = h('form', { id: 'template-form' }, ...fields, h('div', { class: 'form' },
      h('button', { class: 'primary', type: 'submit' }, 'Fill in'), h('button', { type: 'button', onclick: () => form.remove() }, 'Cancel')));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      put(fill(text, Object.fromEntries($$('input', form).map((i) => [i.dataset.name, i.value]))));
      form.remove();
    });
    $('#composer').prepend(form);
    $('input', form).focus();
  }

  return { use, names, fill };
})();

/** Warn before a key or password is sent. */
const Secrets = (() => {
  const PATTERNS = [
    ['a private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
    ['an Anthropic API key', /\bsk-ant-[\w-]{20,}/],
    ['an API secret key', /\bsk-(proj-)?[A-Za-z0-9_-]{32,}/],
    ['a GitHub token', /\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{40,})/],
    ['an AWS access key', /\b(AKIA|ASIA)[0-9A-Z]{16}\b/],
    ['a Google API key', /\bAIza[\w-]{35}/],
    ['a Slack token', /\bxox[abprs]-[\w-]{10,}/],
    ['a Stripe key', /\b[sr]k_live_[A-Za-z0-9]{20,}/],
    ['a login token', /\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}/],
    ['a password', /\b(password|passwd|pwd|secret|api[_-]?key|token)\s*[:=]\s*["']?(?![<$*{])[^\s"'<>]{8,}/i],
  ];

  const find = (text) => PATTERNS.find(([, p]) => p.test(text))?.[0] || '';

  /** Resolves true to go ahead. Nothing is sent until the person chooses. */
  function confirmSend(text) {
    const what = settings.secretCheck ? find(text) : '';
    if (!what) return Promise.resolve(true);
    $('#secret-warning')?.remove();
    return new Promise((resolve) => {
      const done = (ok) => { box.remove(); resolve(ok); };
      const box = h('div', { id: 'secret-warning' },
        h('span', {}, `⚠ This message looks like it contains ${what}. It would be sent to Claude and saved in the chat.`),
        h('button', { class: 'primary', onclick: () => { done(false); input.focus(); } }, 'Keep editing'),
        h('button', { onclick: () => done(true) }, 'Send anyway'));
      $('#composer').prepend(box);
    });
  }

  return { find, confirmSend };
})();
