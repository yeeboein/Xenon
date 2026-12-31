'use strict';
const send = (channel, arg) => window.__TAURI__.core.invoke('ipc', { channel, arg });
const field = document.getElementById('ask');
field.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') send('mini:send', '');
  if (e.key === 'Enter' && field.value.trim()) send('mini:send', field.value.trim());
});
field.focus();
