'use strict';
// Extras for conversations: maths, diagrams, reply buttons, find, stars, drafts.
const Extras = (() => {
  // ---------- maths: kept away from the markdown parser, drawn afterwards ----------
  const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const math = (name, level, start, rule, display) => ({
    name, level,
    start: (src) => src.match(start)?.index,
    tokenizer(src) { const m = rule.exec(src); return m ? { type: name, raw: m[0], tex: (m[1] ?? m[2]).trim() } : undefined; },
    renderer: (t) => `<code class="language-math${display ? ' display' : ''}">${esc(t.tex)}</code>`,
  });
  marked.use({ extensions: [
    math('mathBlock', 'block', /\$\$|\\\[/, /^(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\])(?:\n+|$)/, true),
    // A lone dollar sign is usually money, so require text hard against both signs.
    math('mathInline', 'inline', /\$|\\\(/, /^(?:\$(?![\s$])((?:\\.|[^\n$\\])+?)(?<!\s)\$(?!\d)|\\\(([\s\S]+?)\\\))/, false),
  ] });

  const loaded = {};
  const script = (src) => (loaded[src] ||= new Promise((ok, fail) => { document.head.append(h('script', { src, onload: ok, onerror: fail })); }));
  let diagram = 0;

  async function enrich(el) {
    const formulas = $$('code.language-math', el);
    if (formulas.length) {
      if (!$('link[href="vendor/katex.css"]')) document.head.append(h('link', { rel: 'stylesheet', href: 'vendor/katex.css' }));
      await script('vendor/katex.js');
      for (const code of formulas) {
        const display = code.classList.contains('display');
        const span = h(display ? 'div' : 'span', { class: 'math' });
        try { katex.render(code.textContent, span, { displayMode: display, throwOnError: false, trust: false }); (code.closest('pre') || code).replaceWith(span); } catch { /* keep the source */ }
      }
    }
    for (const code of $$('pre > code.language-mermaid', el)) {
      await script('vendor/mermaid.js');
      mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: settings.theme === 'light' ? 'default' : 'dark' });
      const id = `diagram${++diagram}`;
      try {
        const { svg } = await mermaid.render(id, code.textContent);
        const box = h('div', { class: 'diagram' });
        box.innerHTML = svg;
        code.parentElement.replaceWith(box);
      } catch { document.getElementById(`d${id}`)?.remove(); }
    }
  }

  // ---------- buttons under a reply ----------
  let speaking = null;
  const plain = (el) => el.innerText.trim();
  const copy = async (text) => { await navigator.clipboard.writeText(text); toast('Copied'); };

  /** Add the button row under the newest reply, if it does not have one yet. */
  function bar(chat, info = '') {
    const el = $$(':scope > .msg.md:not(.subagent)', chat.el).at(-1);
    if (!el || el.dataset.bar) return;
    el.dataset.bar = '1';
    const source = el.dataset.md || plain(el);
    const meta = chat.lastMeta;
    const speak = h('button', { onclick: async () => {
      const mine = speaking !== speak;
      if (speaking) speaking.textContent = 'Read aloud';
      speaking = mine ? speak : null;
      if (mine) speak.textContent = 'Stop reading';
      await call('speak', mine ? plain(el) : '');
    } }, 'Read aloud');
    const starred = () => (settings.stars || []).some((s) => s.text === source.slice(0, 4000));
    const star = h('button', { onclick: async () => {
      const s = open.get(chat.key);
      const next = starred() ? settings.stars.filter((x) => x.text !== source.slice(0, 4000))
        : [{ id: s.id, title: s.title, cwd: s.cwd, text: source.slice(0, 4000), at: Date.now() }, ...(settings.stars || [])].slice(0, 300);
      await saveSettings({ stars: next });
      star.textContent = starred() ? '★ Starred' : '☆ Star';
    } }, starred() ? '★ Starred' : '☆ Star');
    el.after(h('div', { class: 'reply-actions' },
      h('button', { onclick: () => copy(plain(el)) }, 'Copy'), h('button', { onclick: () => copy(source) }, 'Copy markdown'), speak, star,
      meta ? h('button', { class: 'regen', onclick: () => { if (editMessage(chat, meta)) send(); } }, 'Regenerate') : null,
      info ? h('small', {}, info) : null));
    clamp(el);
  }

  function clamp(el) {
    requestAnimationFrame(() => {
      if (el.scrollHeight < 700 || el.classList.contains('clamp')) return;
      el.classList.add('clamp');
      const more = h('button', { class: 'more', onclick: () => { more.textContent = el.classList.toggle('open') ? 'Show less' : 'Show more'; } }, 'Show more');
      el.after(more);
    });
  }

  /** Button rows for a saved conversation: after the last reply of each turn. */
  function bars(chat) {
    let last = null;
    for (const el of [...chat.el.children, null]) {
      if (el && !el.matches('.msg.user')) { if (el.matches('.msg.md:not(.subagent)')) last = el; continue; }
      if (last && !last.dataset.bar) {
        const reply = last;
        reply.dataset.bar = '1';
        reply.after(h('div', { class: 'reply-actions' }, h('button', { onclick: () => copy(plain(reply)) }, 'Copy'), h('button', { onclick: () => copy(reply.dataset.md) }, 'Copy markdown')));
        clamp(reply);
      }
      last = null;
    }
  }

  function cost(state, msg) {
    const spent = Math.max((msg.total_cost_usd || 0) - (state.cost || 0), 0);
    state.cost = msg.total_cost_usd || state.cost;
    const secs = (msg.duration_ms || 0) / 1000;
    return [secs ? (secs < 60 ? `${secs.toFixed(1)}s` : `${Math.floor(secs / 60)}m ${Math.round(secs % 60)}s`) : '', spent ? `≈$${spent.toFixed(spent < 0.1 ? 4 : 2)}` : ''].filter(Boolean).join(' · ');
  }

  // ---------- moving around a chat ----------
  function jump(step) {
    const t = current?.chat.el;
    if (!t) return;
    const tops = $$(':scope > .msg.user', t).map((m) => m.offsetTop - t.offsetTop - 12);
    const to = step < 0 ? tops.filter((y) => y < t.scrollTop - 4).at(-1) : tops.find((y) => y > t.scrollTop + 4);
    t.scrollTo({ top: to ?? (step < 0 ? 0 : t.scrollHeight), behavior: 'smooth' });
  }

  let findBox = null;
  function find(initial = '') {
    findBox?.remove();
    if (!current) return;
    const chat = current.chat;
    let hits = [];
    let at = -1;
    const count = h('small');
    const field = h('input', { type: 'text', value: initial, placeholder: 'Find in this chat' });
    const clear = () => { hits.forEach((x) => x.classList.remove('found', 'now')); hits = []; CSS.highlights?.delete('find'); };
    const go = (step) => {
      if (!hits.length) return;
      hits[at]?.classList.remove('now');
      at = (at + step + hits.length) % hits.length;
      hits[at].classList.add('now');
      hits[at].closest('.clamp')?.classList.add('open');
      hits[at].scrollIntoView({ block: 'center' });
      count.textContent = `${at + 1} of ${hits.length}`;
    };
    const run = () => {
      clear();
      const q = field.value.toLowerCase();
      at = -1;
      count.textContent = '';
      if (!q) return;
      hits = $$(':scope > .msg, :scope > details', chat.el).filter((m) => m.textContent.toLowerCase().includes(q));
      hits.forEach((x) => x.classList.add('found'));
      if (window.Highlight && CSS.highlights) {
        const ranges = [];
        for (const m of hits) {
          const walk = document.createTreeWalker(m, NodeFilter.SHOW_TEXT);
          for (let n = walk.nextNode(); n; n = walk.nextNode()) {
            for (let i = n.data.toLowerCase().indexOf(q); i >= 0; i = n.data.toLowerCase().indexOf(q, i + q.length)) {
              const r = new Range(); r.setStart(n, i); r.setEnd(n, i + q.length); ranges.push(r);
            }
          }
        }
        CSS.highlights.set('find', new Highlight(...ranges));
      }
      if (hits.length) go(1); else count.textContent = 'Nothing';
    };
    const close = () => { clear(); findBox.remove(); findBox = null; };
    field.addEventListener('input', run);
    field.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') close(); else if (e.key === 'Enter') go(e.shiftKey ? -1 : 1); });
    findBox = h('div', { id: 'find' }, field, count, h('button', { onclick: () => go(-1) }, '↑'), h('button', { onclick: () => go(1) }, '↓'), h('button', { onclick: close }, '×'));
    $('#view-chat').append(findBox);
    field.focus();
    if (initial) run();
  }

  // ---------- a draft for every chat, and ↑ to recall ----------
  const drafts = new Map(JSON.parse(localStorage.getItem('drafts') || '[]'));
  const draftKey = (s) => s?.id || s?.key || 'new';
  const keep = (s, text) => {
    if (text) drafts.set(draftKey(s), text); else drafts.delete(draftKey(s));
    localStorage.setItem('drafts', JSON.stringify([...drafts].slice(-100)));
  };
  let recalled = -1;
  function recall(step) {
    const said = (current?.chat.entries || []).filter((e) => e.type === 'user').map((e) => (e.message.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n')).filter(Boolean).reverse();
    if (!said.length || (input.value && input.value !== said[recalled])) return false;
    recalled = Math.min(Math.max(recalled + step, -1), said.length - 1);
    input.value = said[recalled] || '';
    autosize();
    return true;
  }

  return { enrich, bar, bars, cost, jump, find, keep, draft: (s) => drafts.get(draftKey(s)) || '', recall, typed: () => { recalled = -1; } };
})();
