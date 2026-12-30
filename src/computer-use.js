#!/usr/bin/env node
'use strict';
// Minimal MCP server giving the assistant eyes and hands on a Linux desktop.
// X11 uses xdotool + maim/import. Wayland uses grim/spectacle/gnome-screenshot + ydotool/wtype.
const { execFile, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { lineReader } = require('./main/lines');

const wayland = () => !!process.env.WAYLAND_DISPLAY;
const has = (cmd) => {
  try { execFileSync('sh', ['-c', 'command -v "$1"', 'sh', cmd], { stdio: 'ignore' }); return true; } catch { return false; }
};
const sh = (cmd, args) => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout: 20000 }, (err, out, errOut) => (err ? reject(new Error(`${cmd}: ${errOut || err.message}`)) : resolve(out)));
});

let scale = 1; // screen pixels per screenshot pixel
const MAX_WIDTH = 1568;

async function screenshot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xenon-shot-'));
  const file = path.join(dir, 'shot.png');
  try {
    if (!wayland() && has('maim')) await sh('maim', [file]);
    else if (!wayland() && has('import')) await sh('import', ['-window', 'root', file]);
    else if (wayland() && has('grim')) await sh('grim', [file]);
    else if (has('spectacle')) await sh('spectacle', ['-b', '-n', '-f', '-o', file]);
    else if (has('gnome-screenshot')) await sh('gnome-screenshot', ['-f', file]);
    else throw new Error('No screenshot tool. Install maim (X11) or grim (Wayland).');
    const width = fs.readFileSync(file).readUInt32BE(16);
    scale = 1;
    if (width > MAX_WIDTH && has('magick')) {
      await sh('magick', [file, '-resize', `${MAX_WIDTH}x`, file]);
      scale = width / MAX_WIDTH;
    }
    return fs.readFileSync(file).toString('base64');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const px = (v) => {
  const n = Math.round(Number(v) * scale);
  if (!Number.isFinite(n) || n < 0) throw new Error('coordinates must be non-negative numbers');
  return String(n);
};

// Linux input event codes, used by ydotool.
const CODES = { ctrl: 29, shift: 42, alt: 56, super: 125, enter: 28, return: 28, tab: 15, escape: 1, esc: 1, backspace: 14, delete: 111, space: 57, up: 103, down: 108, left: 105, right: 106, home: 102, end: 107, pageup: 104, pagedown: 109 };
[['qwertyuiop', 16], ['asdfghjkl', 30], ['zxcvbnm', 44], ['1234567890', 2]].forEach(([keys, start]) => {
  [...keys].forEach((k, i) => { CODES[k] = start + i; });
});
for (let i = 1; i <= 10; i++) CODES[`f${i}`] = 58 + i;
CODES.f11 = 87;
CODES.f12 = 88;

const XNAMES = { enter: 'Return', return: 'Return', esc: 'Escape', escape: 'Escape', tab: 'Tab', backspace: 'BackSpace', delete: 'Delete', up: 'Up', down: 'Down', left: 'Left', right: 'Right', home: 'Home', end: 'End', pageup: 'Prior', pagedown: 'Next', space: 'space', super: 'super' };

async function pressKeys(combo) {
  const parts = String(combo).toLowerCase().split('+').filter(Boolean);
  if (!parts.length) throw new Error('empty key combination');
  if (!wayland()) {
    await sh('xdotool', ['key', '--', parts.map((p) => XNAMES[p] || (/^f\d+$/.test(p) ? p.toUpperCase() : p)).join('+')]);
    return;
  }
  const codes = parts.map((p) => {
    if (!CODES[p]) throw new Error(`unknown key: ${p}`);
    return CODES[p];
  });
  await sh('ydotool', ['key', ...codes.map((c) => `${c}:1`), ...codes.reverse().map((c) => `${c}:0`)]);
}

async function moveTo(x, y) {
  if (wayland()) await sh('ydotool', ['mousemove', '--absolute', '-x', px(x), '-y', px(y)]);
  else await sh('xdotool', ['mousemove', '--sync', px(x), px(y)]);
}

const num = { type: 'number' };
const str = { type: 'string' };
const tool = (name, description, properties = {}, required = Object.keys(properties)) => ({ name, description, inputSchema: { type: 'object', properties, required } });

const TOOLS = [
  tool('screenshot', 'Capture the screen. Coordinates for other tools are pixels in this image.'),
  tool('click', 'Click at a position.', { x: num, y: num, button: { type: 'string', enum: ['left', 'middle', 'right'] }, count: num }, ['x', 'y']),
  tool('move', 'Move the pointer.', { x: num, y: num }),
  tool('scroll', 'Scroll at a position. Positive amount scrolls down.', { x: num, y: num, amount: num }),
  tool('type', 'Type text into the focused window.', { text: str }),
  tool('key', 'Press a key or combination such as "ctrl+l" or "enter".', { keys: str }),
];

async function call(name, a = {}) {
  // Tell the app the screen is in use, so it can draw its border.
  if (process.env.XENON_ACTIVITY) {
    try { fs.writeFileSync(process.env.XENON_ACTIVITY, String(Date.now())); } catch { /* cosmetic only */ }
  }
  if (name === 'screenshot') return [{ type: 'image', data: await screenshot(), mimeType: 'image/png' }];
  if (name === 'move') await moveTo(a.x, a.y);
  else if (name === 'click') {
    await moveTo(a.x, a.y);
    const count = Math.min(Math.max(Number(a.count) || 1, 1), 3);
    const button = ['left', 'middle', 'right'].indexOf(a.button || 'left');
    if (button < 0) throw new Error('unknown button');
    for (let i = 0; i < count; i++) {
      if (wayland()) await sh('ydotool', ['click', ['0xC0', '0xC2', '0xC1'][button]]);
      else await sh('xdotool', ['click', String(button + 1)]);
    }
  } else if (name === 'scroll') {
    await moveTo(a.x, a.y);
    const n = Math.max(-50, Math.min(50, Math.round(Number(a.amount) || 0)));
    if (wayland()) await sh('ydotool', ['mousemove', '--wheel', '-x', '0', '-y', String(-n)]);
    else if (n) await sh('xdotool', ['click', '--repeat', String(Math.abs(n)), n > 0 ? '5' : '4']);
  } else if (name === 'type') {
    if (!wayland()) await sh('xdotool', ['type', '--delay', '8', '--', String(a.text)]);
    else if (has('wtype')) await sh('wtype', ['--', String(a.text)]);
    else await sh('ydotool', ['type', '--', String(a.text)]);
  } else if (name === 'key') await pressKeys(a.keys);
  else throw new Error(`unknown tool: ${name}`);
  return [{ type: 'text', text: 'done' }];
}

async function handle(msg) {
  if (msg.id === undefined) return null;
  const reply = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
  if (msg.method === 'initialize') {
    return reply({ protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'computer', version: '0.1.0' } });
  }
  if (msg.method === 'ping') return reply({});
  if (msg.method === 'tools/list') return reply({ tools: TOOLS });
  if (msg.method === 'tools/call') {
    try {
      return reply({ content: await call(msg.params.name, msg.params.arguments) });
    } catch (err) {
      return reply({ content: [{ type: 'text', text: err.message }], isError: true });
    }
  }
  return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'method not found' } };
}

if (require.main === module) {
  let queue = Promise.resolve();
  lineReader(process.stdin, (line) => {
    queue = queue.then(async () => {
      const out = await handle(JSON.parse(line));
      if (out) process.stdout.write(JSON.stringify(out) + '\n');
    }).catch((e) => process.stderr.write(`${e.message}\n`));
  });
}

module.exports = { handle, CODES };
