'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const EVENTS = ['session:ready', 'session:message', 'session:exit', 'term:data', 'term:exit', 'app:quick', 'app:task', 'computer:active', 'app:warning', 'app:action', 'app:image', 'notify:answer'];

contextBridge.exposeInMainWorld('xenon', {
  call: (channel, arg) => ipcRenderer.invoke(channel, arg),
  on: (channel, fn) => { if (EVENTS.includes(channel)) ipcRenderer.on(channel, (_e, data) => fn(data)); },
  pathFor: (file) => webUtils.getPathForFile(file),
});
