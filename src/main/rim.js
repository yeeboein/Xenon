'use strict';
// A blue border round every screen while the computer is being driven.
// Four thin strips rather than one big overlay, so the middle of the screen can
// never swallow a click and no compositor is needed for transparency.
const electron = require('electron');

const COLOR = '#3d82ff';
const SIZE = 6;
const STOP_KEY = 'CommandOrControl+Alt+Escape';

const page = (body, style = '') => `data:text/html;charset=utf-8,${encodeURIComponent(
  `<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><body style="margin:0;overflow:hidden;user-select:none;${style}">${body}`)}`;

const BADGE = page(
  '<span>Xenon is using your computer</span><a href="https://stop.invalid/" style="color:#fff;background:#0004;border-radius:6px;padding:3px 10px;text-decoration:none">Stop</a>',
  `background:${COLOR};color:#fff;font:600 13px system-ui,sans-serif;display:flex;align-items:center;justify-content:center;gap:12px;height:100vh`,
);

function strips({ x, y, width, height }) {
  return [
    { x, y, width, height: SIZE },
    { x, y: y + height - SIZE, width, height: SIZE },
    { x, y, width: SIZE, height },
    { x: x + width - SIZE, y, width: SIZE, height },
  ];
}

function overlay(bounds, url, onStop) {
  const { BrowserWindow } = electron;
  const w = new BrowserWindow({
    ...bounds, show: false, frame: false, resizable: false, movable: false, focusable: false,
    skipTaskbar: true, hasShadow: false, alwaysOnTop: true, enableLargerThanScreen: true,
    minWidth: 1, minHeight: 1, backgroundColor: COLOR, type: 'notification',
    webPreferences: { sandbox: true, javascript: false },
  });
  w.setAlwaysOnTop(true, 'screen-saver');
  w.setVisibleOnAllWorkspaces(true);
  w.webContents.on('will-navigate', (e) => { e.preventDefault(); onStop(); });
  w.loadURL(url);
  // Never take focus: typed text has to reach the window being driven.
  w.once('ready-to-show', () => { w.setBounds(bounds); w.showInactive(); });
  return w;
}

function createRim(onStop) {
  const { screen, globalShortcut } = electron;
  const active = new Set();
  let windows = [];
  const clear = () => {
    windows.forEach((w) => w.destroy());
    windows = [];
    globalShortcut.unregister(STOP_KEY);
  };
  const stopAll = () => onStop([...active]);
  return {
    show(key) {
      active.add(key);
      if (windows.length) return;
      for (const display of screen.getAllDisplays()) {
        for (const b of strips(display.bounds)) windows.push(overlay(b, page('', `background:${COLOR}`), stopAll));
      }
      const { x, y, width } = screen.getPrimaryDisplay().bounds;
      windows.push(overlay({ x: x + Math.round(width / 2) - 170, y: y + SIZE, width: 340, height: 34 }, BADGE, stopAll));
      globalShortcut.register(STOP_KEY, stopAll);
    },
    hide(key) {
      active.delete(key);
      if (!active.size) clear();
    },
    windows: () => windows,
  };
}

module.exports = { createRim, strips };
