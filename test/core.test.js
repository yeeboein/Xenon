'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xenon-test-'));
process.env.CLAUDE_CONFIG_DIR = tmp;

const history = require('../src/main/history');
const { buildArgs } = require('../src/main/session');
const ext = require('../src/main/extensions');
const { isDue } = require('../src/main/schedule');
const computer = require('../src/computer-use');

test('arguments ignore values that could be read as options', () => {
  const args = buildArgs({ mode: 'nonsense', model: '; rm', effort: 'huge', resume: '--x y' });
  assert.strictEqual(args[args.indexOf('--permission-mode') + 1], 'default');
  for (const flag of ['--model', '--effort', '--resume']) assert.ok(!args.includes(flag));
});

test('history lists, titles and loads transcripts', async () => {
  const dir = path.join(tmp, 'projects', 'p');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'abc.jsonl');
  fs.writeFileSync(file, [
    { type: 'user', cwd: '/w', message: { content: '<command-name>/x</command-name>' } },
    { type: 'user', cwd: '/w', message: { content: 'fix the bug' } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'ok' }] } },
  ].map((e) => JSON.stringify(e)).join('\n') + '\nnot json\n');
  const [s] = await history.listSessions();
  assert.deepStrictEqual([s.id, s.cwd, s.title], ['abc', '/w', 'fix the bug']);
  assert.strictEqual((await history.loadTranscript(file)).length, 2);
  assert.throws(() => history.checkTranscript('/etc/passwd'));
  assert.throws(() => history.checkTranscript(path.join(dir, '..', '..', 'x.jsonl')));
});

test('server list and command lines are parsed', () => {
  assert.deepStrictEqual(ext.parseMcpList('Checking…\n\nfs: npx srv /a - ✔ Connected\n'), [{ name: 'fs', target: 'npx srv /a', status: '✔ Connected' }]);
  assert.deepStrictEqual(ext.splitCommand('npx -y srv "/my dir"'), ['npx', '-y', 'srv', '/my dir']);
  assert.throws(() => ext.api('claude').mcpRemove('--help'));
});

test('scheduled tasks fire once per slot', () => {
  const now = new Date(2026, 0, 5, 10, 0);
  const task = { enabled: true, every: 'daily', time: '09:00', created: 0 };
  assert.ok(isDue(task, now));
  assert.ok(!isDue({ ...task, lastRun: now.getTime() }, now));
  assert.ok(!isDue({ ...task, time: '11:00' }, now));
  assert.ok(!isDue({ ...task, created: now.getTime() }, now));
  assert.ok(!isDue({ ...task, every: 'weekly', day: (now.getDay() + 1) % 7 }, now));
});

test('computer use server lists tools and reports errors', async () => {
  const list = await computer.handle({ id: 1, method: 'tools/list' });
  assert.ok(list.result.tools.some((t) => t.name === 'screenshot'));
  const bad = await computer.handle({ id: 2, method: 'tools/call', params: { name: 'nope' } });
  assert.ok(bad.result.isError);
});

test('undo restores edits, deletions and new files without touching the index', async () => {
  const { execFileSync } = require('child_process');
  const project = require('../src/main/project');
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'xenon-repo-'));
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: repo }).toString();
  const put = (f, text) => fs.writeFileSync(path.join(repo, f), text);
  git('init', '-q');
  put('a', '1'); put('b', '2');
  git('add', '-A'); git('commit', '-qm', 'i');
  put('a', 'mine'); put('untracked', 'keep');
  const before = await project.snapshot(repo);
  put('a', 'changed'); fs.rmSync(path.join(repo, 'b')); put('new file', 'x'); put('untracked', 'clobbered');
  const done = await project.restore(repo, before.tree);
  const read = (f) => fs.readFileSync(path.join(repo, f), 'utf8');
  assert.deepStrictEqual([read('a'), read('b'), read('untracked')], ['mine', '2', 'keep']);
  assert.ok(!fs.existsSync(path.join(repo, 'new file')));
  assert.strictEqual(git('diff', '--cached'), '');
  await project.restore(repo, done.before);
  assert.strictEqual(read('new file'), 'x');
});

test('commit messages lose attribution lines', () => {
  const { cleanMessage } = require('../src/main/project');
  assert.strictEqual(cleanMessage('Fix bug\n\nCo-Authored-By: X <x@y>\n🤖 Generated with Y'), 'Fix bug');
});

test('computer use refuses unlisted apps and its own window', () => {
  assert.strictEqual(computer.refusal('firefox', []), '');
  assert.strictEqual(computer.refusal('org.mozilla.firefox', ['firefox']), '');
  assert.ok(computer.refusal('kitty', ['firefox']));
  assert.ok(computer.refusal('', ['firefox']));
  assert.ok(computer.refusal('Xenon', []));
});

test('command line actions and the status line', () => {
  const linux = require('../src/main/linux');
  assert.deepStrictEqual(linux.parseActions(['xenon', '--ask=hi there']), { type: 'ask', text: 'hi there' });
  assert.strictEqual(linux.parseActions(['xenon']), null);
  assert.strictEqual(JSON.parse(linux.statusJson({ waiting: 1, limit: 81.4 })).class, 'waiting');
});

test('search finds words inside past chats', async () => {
  const [hit] = await history.searchSessions('the bug');
  assert.strictEqual(hit.id, 'abc');
});
