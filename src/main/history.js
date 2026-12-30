'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const readline = require('readline');

const configDir = () => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const projectsDir = () => path.join(configDir(), 'projects');

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
}

/** Text the CLI injects on the user's behalf, which should not be shown. */
const isInjected = (text) => /^\s*<(command-|local-command|system-reminder)/.test(text);

async function eachEntry(file, fn) {
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (fn(entry) === false) { rl.close(); break; }
  }
}

const cache = new Map();

async function summarize(file, stat) {
  const hit = cache.get(file);
  if (hit && hit.mtime === stat.mtimeMs) return hit.info;
  let cwd = '';
  let title = '';
  let first = '';
  await eachEntry(file, (e) => {
    if (e.cwd && !cwd) cwd = e.cwd;
    if (e.type === 'custom-title') title = e.customTitle || title;
    else if (e.type === 'ai-title') title = title || e.aiTitle || '';
    else if (e.type === 'summary') title = title || e.summary || '';
    else if (e.type === 'user' && !e.isMeta && !e.isSidechain && !first) {
      const t = textOf(e.message && e.message.content).trim();
      if (t && !isInjected(t)) first = t;
    }
  });
  const label = (title || first).replace(/\s+/g, ' ').slice(0, 80);
  const info = label ? { id: path.basename(file, '.jsonl'), file, cwd, title: label, updated: stat.mtimeMs } : null;
  cache.set(file, { mtime: stat.mtimeMs, info });
  return info;
}

async function listSessions(limit = 150) {
  let dirs = [];
  try { dirs = fs.readdirSync(projectsDir(), { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { return []; }
  const files = [];
  for (const d of dirs) {
    const dir = path.join(projectsDir(), d.name);
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.jsonl') || name.startsWith('agent-')) continue;
      const file = path.join(dir, name);
      try { files.push({ file, stat: fs.statSync(file) }); } catch { /* removed meanwhile */ }
    }
  }
  files.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
  const out = await Promise.all(files.slice(0, limit).map((f) => summarize(f.file, f.stat).catch(() => null)));
  return out.filter(Boolean);
}

/** Resolve a transcript path, refusing anything outside the projects folder. */
function checkTranscript(file) {
  const full = path.resolve(file);
  if (!full.startsWith(projectsDir() + path.sep) || !full.endsWith('.jsonl')) throw new Error('not a transcript');
  return full;
}

async function loadTranscript(file) {
  const messages = [];
  await eachEntry(checkTranscript(file), (e) => {
    if ((e.type !== 'user' && e.type !== 'assistant') || e.isMeta || e.isSidechain || !e.message) return;
    if (e.type === 'user' && isInjected(textOf(e.message.content))) return;
    messages.push({ type: e.type, message: e.message, uuid: e.uuid });
  });
  return messages;
}

/** Tokens per local day across all saved sessions, newest last. */
async function usageStats(days) {
  const since = new Date().setHours(0, 0, 0, 0) - (days - 1) * 86400e3;
  const seen = new Set();
  const byDay = new Map();
  let dirs = [];
  try { dirs = fs.readdirSync(projectsDir(), { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { /* no history */ }
  for (const d of dirs) {
    const dir = path.join(projectsDir(), d.name);
    for (const name of fs.readdirSync(dir)) {
      const file = path.join(dir, name);
      try {
        if (!name.endsWith('.jsonl') || fs.statSync(file).mtimeMs < since) continue;
        await eachEntry(file, (e) => {
          const u = e.type === 'assistant' && e.message && e.message.usage;
          const at = Date.parse(e.timestamp);
          // One reply is written as several entries sharing an id.
          if (!u || !(at >= since) || seen.has(e.message.id)) return;
          seen.add(e.message.id);
          const day = new Date(at).setHours(0, 0, 0, 0);
          const row = byDay.get(day) || { day, input: 0, output: 0, cached: 0 };
          row.input += (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0);
          row.output += u.output_tokens || 0;
          row.cached += u.cache_read_input_tokens || 0;
          byDay.set(day, row);
        });
      } catch { /* unreadable transcript */ }
    }
  }
  return [...byDay.values()].sort((a, b) => a.day - b.day);
}

/** Sessions whose messages contain the text, newest first, with a snippet. */
async function searchSessions(query, limit = 30) {
  const q = String(query).toLowerCase().trim();
  if (q.length < 3) return [];
  const out = [];
  for (const s of await listSessions(300)) {
    await eachEntry(s.file, (e) => {
      if ((e.type !== 'user' && e.type !== 'assistant') || e.isMeta || !e.message) return true;
      const text = textOf(e.message.content);
      const at = text.toLowerCase().indexOf(q);
      if (at < 0 || isInjected(text)) return true;
      out.push({ ...s, snippet: text.slice(Math.max(0, at - 40), at + q.length + 60).replace(/\s+/g, ' ') });
      return false;
    }).catch(() => {});
    if (out.length >= limit) break;
  }
  return out;
}

module.exports = { searchSessions, usageStats, listSessions, loadTranscript, checkTranscript, configDir, textOf };
