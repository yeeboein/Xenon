'use strict';
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const { lineReader } = require('./lines');

const MODES = ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

function buildArgs(opts) {
  const args = [
    '-p', '--input-format', 'stream-json', '--output-format', 'stream-json',
    '--verbose', '--include-partial-messages', '--permission-prompt-tool', 'stdio',
  ];
  args.push('--permission-mode', MODES.includes(opts.mode) ? opts.mode : 'default');
  if (opts.allowBypass) args.push('--allow-dangerously-skip-permissions');
  if (opts.model && /^[\w.\-[\]]+$/.test(opts.model)) args.push('--model', opts.model);
  if (EFFORTS.includes(opts.effort)) args.push('--effort', opts.effort);
  if (opts.resume && /^[\w-]+$/.test(opts.resume)) args.push('--resume', opts.resume);
  if (opts.worktree && !opts.resume) args.push('--worktree');
  // Branch from an earlier reply, leaving the original conversation alone.
  if (opts.resume && /^[0-9a-f-]{36}$/.test(opts.resumeAt || '')) args.push('--resume-session-at', opts.resumeAt, '--fork-session');
  if (opts.mcpConfig) args.push('--mcp-config', JSON.stringify(opts.mcpConfig));
  return args;
}

/** One running CLI process speaking newline-delimited JSON. */
class Session extends EventEmitter {
  constructor(opts) {
    super();
    this.counter = 0;
    this.pending = new Map();
    this.closed = false;
    this.proc = spawn(opts.bin, buildArgs(opts), { cwd: opts.cwd, env: opts.env || process.env });
    this.stderr = '';
    lineReader(this.proc.stdout, (line) => this.onLine(line));
    this.proc.stderr.on('data', (d) => { this.stderr = (this.stderr + d).slice(-4000); });
    this.proc.stdin.on('error', () => {});
    this.proc.on('error', (err) => this.finish(-1, err.message));
    this.proc.on('close', (code) => this.finish(code, this.stderr.trim()));
    this.control({ subtype: 'initialize' }).then((r) => this.emit('ready', r)).catch(() => {});
  }

  finish(code, detail) {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pending.values()) p.reject(new Error('session closed'));
    this.pending.clear();
    this.emit('exit', { code, detail });
  }

  onLine(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.type === 'control_response') {
      const res = msg.response || {};
      const p = this.pending.get(res.request_id);
      if (!p) return;
      this.pending.delete(res.request_id);
      if (res.subtype === 'error') p.reject(new Error(res.error));
      else p.resolve(res.response);
      return;
    }
    this.emit('message', msg);
  }

  write(obj) {
    if (!this.closed) this.proc.stdin.write(JSON.stringify(obj) + '\n');
  }

  control(request) {
    const id = `x${++this.counter}`;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.write({ type: 'control_request', request_id: id, request });
    });
  }

  send(content) {
    this.write({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, session_id: '' });
  }

  /** Answer a permission prompt raised by the CLI. */
  respond(requestId, response) {
    this.write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });
  }

  kill() {
    if (this.closed) return;
    this.proc.stdin.end();
    const t = setTimeout(() => this.proc.kill('SIGKILL'), 3000);
    this.proc.once('close', () => clearTimeout(t));
    this.proc.kill('SIGTERM');
  }
}

module.exports = { Session, buildArgs, MODES, EFFORTS };
