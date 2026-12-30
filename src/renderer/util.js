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
function markdown(el, text) {
  el.innerHTML = DOMPurify.sanitize(marked.parse(text, { gfm: true }), { FORBID_TAGS: ['style', 'form', 'input', 'button'], FORBID_ATTR: ['style', 'id', 'class'], ADD_ATTR: (name, tag) => tag === 'code' && name === 'class' });
}

function decorateCode(el) {
  for (const code of $$('pre code', el)) {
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
