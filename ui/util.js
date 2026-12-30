'use strict';
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const call = (channel, arg) => window.xenon.call(channel, arg);

/** Create an element. Strings become text nodes, so content is never parsed as HTML. */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k in el) el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

let toastTimer;
function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 6000);
}
window.addEventListener('unhandledrejection', (e) => toast(String(e.reason?.message || e.reason).replace(/^Error invoking remote method '[^']+': /, '')));

// Remote images are dropped by the CSP; forms and styles are not wanted in replies.
// The only classes a reply may set are the ones naming a code block's language.
DOMPurify.addHook('uponSanitizeAttribute', (node, data) => {
  if (data.attrName === 'class' && !(node.nodeName === 'CODE' && /^language-[\w+#-]+( display)?$/.test(data.attrValue))) data.keepAttr = false;
});
function markdown(el, text) {
  el.innerHTML = DOMPurify.sanitize(marked.parse(text, { gfm: true }), { FORBID_TAGS: ['style', 'form', 'input', 'button'], FORBID_ATTR: ['style', 'id'] });
}

const imageCache = new Map();

/** Show pictures a reply names. Local files are read by the app; web ones are never fetched. */
function localImages(el, cwd) {
  for (const img of $$('img', el)) {
    const src = img.getAttribute('src') || '';
    if (src.startsWith('data:')) continue;
    img.removeAttribute('src');
    if (/^[a-z][a-z0-9+.-]*:/i.test(src) && !src.startsWith('file:')) {
      img.replaceWith(h('a', { href: src }, img.alt || src));
      continue;
    }
    let path = src;
    try { path = decodeURI(src); } catch { /* a literal % in the name */ }
    const key = `${cwd}\n${path}`;
    // Replies are redrawn while they stream, so remember a read for a few seconds.
    if (!imageCache.has(key)) {
      imageCache.set(key, call('image:read', { cwd, path }).catch(() => null));
      setTimeout(() => imageCache.delete(key), 5000);
    }
    img.classList.add('shown');
    imageCache.get(key).then((url) => {
      if (url) img.src = url;
      else img.replaceWith(h('span', { class: 'note error' }, `Could not show ${path}`));
    });
  }
}

function decorateCode(el) {
  for (const code of $$('pre code:not(.language-math):not(.language-mermaid)', el)) {
    hljs.highlightElement(code);
    const copy = h('button', { class: 'copy', onclick: () => { navigator.clipboard.writeText(code.textContent); copy.textContent = 'Copied'; } }, 'Copy');
    code.parentElement.append(copy);
  }
}

function diffBlock(text) {
  return h('pre', { class: 'diff' }, text.split('\n').map((line) => {
    const cls = line.startsWith('@@') ? 'hunk' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : '';
    return h('span', { class: cls }, `${line}\n`);
  }));
}
