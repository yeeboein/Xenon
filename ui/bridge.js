'use strict';
// Connects the page to the Rust side.
window.xenon = (() => {
  const { invoke } = window.__TAURI__.core;
  const { listen } = window.__TAURI__.event;
  const listening = [];
  return {
    // Wait for every listener first, so nothing the app sends in reply is missed.
    call: async (channel, arg) => {
      await Promise.all(listening);
      return invoke('ipc', { channel, arg: arg ?? null });
    },
    on: (channel, fn) => { listening.push(listen(channel, (e) => fn(e.payload))); },
  };
})();
