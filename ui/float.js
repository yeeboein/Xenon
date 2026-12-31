'use strict';
// The floating window only shows what the main window sends it.
window.__TAURI__.event.listen('float:update', ({ payload: p }) => {
  const set = (id, text) => { document.getElementById(id).textContent = text; };
  set('chat', `${p.running ? '● ' : ''}${p.chat}`);
  set('step', p.waiting ? 'Waiting for you in Xenon' : p.title);
  set('body', p.body);
  document.body.className = p.waiting ? 'wait' : '';
});
