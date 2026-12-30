'use strict';
// Plugins, MCP servers, skills and memory files, managed through the CLI itself.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { configDir } = require('./history');

function run(bin, args, cwd) {
  return new Promise((resolve) => {
    execFile(bin, args, { cwd, timeout: 180000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: stdout, err: stderr || (err && err.message) || '' });
    });
  });
}

/** Reject values the CLI would read as options. */
function arg(value) {
  const s = String(value || '').trim();
  if (!s || s.startsWith('-')) throw new Error(`Invalid value: ${value}`);
  return s;
}

const parseJson = (text, fallback) => { try { return JSON.parse(text); } catch { return fallback; } };

function parseMcpList(text) {
  const servers = [];
  for (const line of text.split('\n')) {
    const m = line.match(/^(.+?): (.+) - (.+)$/);
    if (m) servers.push({ name: m[1], target: m[2], status: m[3] });
  }
  return servers;
}

const api = (bin) => ({
  async plugins(cwd) {
    const [r, m] = await Promise.all([
      run(bin, ['plugin', 'list', '--json', '--available'], cwd),
      run(bin, ['plugin', 'marketplace', 'list', '--json'], cwd),
    ]);
    const data = parseJson(r.out, {});
    return {
      installed: Array.isArray(data) ? data : data.installed || [],
      available: data.available || [],
      marketplaces: parseJson(m.out, []),
      error: r.ok ? '' : r.err,
    };
  },
  pluginAction(action, id, cwd) {
    if (!['install', 'uninstall', 'enable', 'disable', 'update'].includes(action)) throw new Error('bad action');
    return run(bin, ['plugin', action, arg(id)], cwd);
  },
  marketplaceAction(action, value, cwd) {
    if (!['add', 'remove', 'update'].includes(action)) throw new Error('bad action');
    return run(bin, ['plugin', 'marketplace', action, arg(value)], cwd);
  },
  async mcp(cwd) {
    const r = await run(bin, ['mcp', 'list'], cwd);
    return { servers: parseMcpList(r.out), error: r.ok ? '' : r.err };
  },
  mcpAdd({ name, transport, target, scope, env, headers }, cwd) {
    if (!['stdio', 'http', 'sse'].includes(transport)) throw new Error('bad transport');
    if (!['local', 'user', 'project'].includes(scope)) throw new Error('bad scope');
    const args = ['mcp', 'add', '--transport', transport, '--scope', scope, arg(name)];
    for (const e of env || []) args.push('-e', arg(e));
    for (const h of headers || []) args.push('-H', arg(h));
    if (transport === 'stdio') args.push('--', ...splitCommand(arg(target)));
    else args.push(arg(target));
    return run(bin, args, cwd);
  },
  mcpRemove(name, cwd) {
    return run(bin, ['mcp', 'remove', arg(name)], cwd);
  },
});

/** Split a command line into words, honouring single and double quotes. */
function splitCommand(line) {
  const words = line.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [];
  return words.map((w) => w.replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => a ?? b));
}

function skills(cwd) {
  const roots = [{ scope: 'personal', dir: path.join(configDir(), 'skills') }];
  if (cwd) roots.push({ scope: 'project', dir: path.join(cwd, '.claude', 'skills') });
  const out = [];
  for (const { scope, dir } of roots) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const name of names) {
      const file = path.join(dir, name, 'SKILL.md');
      try {
        const head = fs.readFileSync(file, 'utf8').slice(0, 2000);
        const desc = head.match(/^description:\s*(.+)$/m);
        out.push({ name, scope, description: desc ? desc[1] : '', file });
      } catch { /* not a skill */ }
    }
  }
  return out;
}

function memoryPath(scope, cwd) {
  if (scope === 'global') return path.join(configDir(), 'CLAUDE.md');
  if (!cwd) throw new Error('Pick a project folder first');
  return path.join(cwd, 'CLAUDE.md');
}

module.exports = { api, parseMcpList, splitCommand, skills, memoryPath };
