'use strict';
// Git work on the project folder: undo snapshots, commit, push and pull requests.
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function run(cmd, args, { cwd, env, input } = {}) {
  return new Promise((resolve) => {
    const child = execFile(cmd, args, { cwd, env: { ...process.env, ...env }, timeout: 120000, maxBuffer: 32 * 1024 * 1024 }, (err, out, errOut) => {
      resolve({ ok: !err, out: out || '', err: errOut || (err && err.message) || '' });
    });
    if (input !== undefined) { child.stdin.on('error', () => {}); child.stdin.end(input); }
  });
}
const git = (cwd, args, env) => run('git', ['-c', 'core.fsmonitor=false', ...args], { cwd, env });

async function must(promise) {
  const r = await promise;
  if (!r.ok) throw new Error(r.err.trim() || 'git failed');
  return r.out;
}

async function withIndex(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xenon-index-'));
  try {
    return await fn(path.join(dir, 'index'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Record the working tree as a git tree object without touching the user's index. */
async function snapshot(cwd) {
  const top = await git(cwd, ['rev-parse', '--show-toplevel']);
  if (!top.ok) return null;
  const root = top.out.trim();
  return withIndex(async (index) => {
    const real = path.resolve(root, (await must(git(root, ['rev-parse', '--git-path', 'index']))).trim());
    if (fs.existsSync(real)) fs.copyFileSync(real, index);
    const env = { GIT_INDEX_FILE: index };
    await must(git(root, ['add', '-A'], env));
    return { root, tree: (await must(git(root, ['write-tree'], env))).trim() };
  });
}

/** Files that differ between a snapshot and the folder as it is now. */
async function changes(cwd, tree) {
  if (!/^[0-9a-f]{40,64}$/.test(tree)) throw new Error('bad snapshot');
  const now = await snapshot(cwd);
  if (!now) throw new Error('Not a git repository');
  const out = await must(git(now.root, ['diff-tree', '-r', '-z', '--no-renames', '--name-status', tree, now.tree]));
  const parts = out.split('\0');
  const files = [];
  for (let i = 0; i + 1 < parts.length; i += 2) files.push({ status: parts[i], file: parts[i + 1] });
  return { ...now, files };
}

/** Put files back as they were. Returns a snapshot of the state being replaced. */
async function restore(cwd, tree) {
  const { root, files, tree: before } = await changes(cwd, tree);
  const bring = files.filter((f) => f.status !== 'A').map((f) => f.file);
  for (const f of files.filter((x) => x.status === 'A')) fs.rmSync(path.join(root, f.file), { force: true });
  if (bring.length) {
    await withIndex(async (index) => {
      const env = { GIT_INDEX_FILE: index };
      await must(git(root, ['read-tree', tree], env));
      await must(git(root, ['checkout-index', '-f', '--', ...bring], env));
    });
  }
  return { count: files.length, before };
}

const cleanMessage = (text) => String(text).replace(/^```\w*|```$/gm, '').split('\n')
  .filter((line) => !/^\s*(co-authored-by:|signed-off-by:|claude-session:|🤖|generated with)/i.test(line))
  .join('\n').trim();

async function suggestMessage(cwd, bin) {
  const status = await must(git(cwd, ['status', '--porcelain']));
  const diff = (await git(cwd, ['diff', '--no-ext-diff', '--no-textconv', 'HEAD'])).out.slice(0, 60000);
  const r = await run(bin, ['-p', 'Write a git commit message for the changes on standard input. Reply with the message only: a short summary line, then optionally a blank line and brief details. No attribution lines.', '--model', 'haiku', '--tools', '', '--no-session-persistence'], { cwd, input: `${status}\n${diff}` });
  if (!r.ok) throw new Error(r.err.trim().slice(0, 400));
  return cleanMessage(r.out);
}

async function commit(cwd, message) {
  if (!String(message).trim()) throw new Error('Write a commit message first.');
  await must(git(cwd, ['add', '-A']));
  return must(git(cwd, ['commit', '-m', String(message)]));
}
const push = (cwd) => git(cwd, ['push', '-u', 'origin', 'HEAD']);
const pullRequest = (cwd) => run('gh', ['pr', 'create', '--fill'], { cwd });

/** Project files for the @ picker. */
async function listFiles(cwd) {
  const r = await git(cwd, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
  if (r.ok) return r.out.split('\0').filter(Boolean).slice(0, 20000);
  const out = [];
  const walk = (dir, depth) => {
    let entries = [];
    try { entries = fs.readdirSync(path.join(cwd, dir), { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (out.length >= 3000 || e.name.startsWith('.') || e.name === 'node_modules') continue;
      const rel = path.join(dir, e.name);
      if (!e.isDirectory()) out.push(rel);
      else if (depth < 3) walk(rel, depth + 1);
    }
  };
  walk('', 0);
  return out;
}

module.exports = { snapshot, changes, restore, suggestMessage, cleanMessage, commit, push, pullRequest, listFiles };
