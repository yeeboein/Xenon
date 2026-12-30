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
