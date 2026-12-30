'use strict';
// Desktop integration: status file for bars, region capture and notification buttons.
const { execFile, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const runtimeDir = () => path.join(process.env.XDG_RUNTIME_DIR || path.join(os.tmpdir(), `xenon-${process.getuid()}`), 'xenon');

const has = (cmd) => {
  try { execFileSync('sh', ['-c', 'command -v "$1"', 'sh', cmd], { stdio: 'ignore' }); return true; } catch { return false; }
};

/** JSON in the shape a Waybar custom module expects. */
function statusJson({ working = 0, waiting = 0, limit = null }) {
  const state = waiting ? 'waiting' : working ? 'working' : 'idle';
  const text = waiting ? `Xenon: needs you (${waiting})` : working ? `Xenon: working (${working})` : 'Xenon';
  const pct = limit === null ? null : Math.round(limit);
  return JSON.stringify({ text: pct === null ? text : `${text} ${pct}%`, class: state, tooltip: pct === null ? state : `${state} · ${pct}% of your limit used` });
}

function writeStatus(status) {
  const dir = runtimeDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(dir, 'status.tmp'), `${statusJson(status)}\n`);
  fs.renameSync(path.join(dir, 'status.tmp'), path.join(dir, 'status.json'));
  fs.writeFileSync(path.join(dir, 'pid'), String(process.pid));
}

function clearStatus() {
  for (const f of ['status.json', 'pid']) fs.rmSync(path.join(runtimeDir(), f), { force: true });
}

const exec = (cmd, args) => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout: 60000 }, (err, out) => (err ? reject(err) : resolve(out)));
});

/** Let the user drag a box on screen. Resolves to base64 PNG, or null if cancelled. */
async function captureRegion() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xenon-region-'));
  const file = path.join(dir, 'region.png');
  const wayland = !!process.env.WAYLAND_DISPLAY;
  try {
    if (wayland && has('grim') && has('slurp')) await exec('grim', ['-g', (await exec('slurp', [])).trim(), file]);
    else if (!wayland && has('maim')) await exec('maim', ['-s', file]);
    else if (has('spectacle')) await exec('spectacle', ['-r', '-b', '-n', '-o', file]);
    else if (has('gnome-screenshot')) await exec('gnome-screenshot', ['-a', '-f', file]);
    else throw new Error('No region tool. Install maim (X11), or grim and slurp (Wayland).');
    return fs.existsSync(file) ? fs.readFileSync(file).toString('base64') : null;
  } catch (e) {
    if (e.code === 1) return null; // selection cancelled
    throw e;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** A notification with Allow and Deny buttons. Returns a function that withdraws it. */
function askNotification(title, body, onAnswer) {
  const child = execFile('notify-send', ['-a', 'Xenon', '-u', 'critical', '-A', 'allow=Allow', '-A', 'deny=Deny', '--', title, body], (err, out) => {
    const answer = String(out || '').trim();
    if (answer === 'allow' || answer === 'deny') onAnswer(answer === 'allow');
  });
  return () => child.kill();
}

/** Command line actions: --quick, --region and --ask=<prompt>. */
function parseActions(argv) {
  const ask = argv.find((a) => a.startsWith('--ask='));
  if (ask && ask.length > 6) return { type: 'ask', text: ask.slice(6) };
  if (argv.includes('--region')) return { type: 'region' };
  if (argv.includes('--quick')) return { type: 'quick' };
  return null;
}

module.exports = { has, statusJson, writeStatus, clearStatus, captureRegion, askNotification, parseActions };
