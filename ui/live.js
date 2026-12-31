'use strict';
// "View Claude": watch the assistant work, with its code typed out as it goes.
const Live = (() => {
  const DWELL = 700; // ms to rest on a finished step before moving on
  let box = null;
  let state = null;
  let index = 0;
  let shown = 0; // characters of the current step on screen
  let follow = true;
  let restedSince = 0;
  let painted = '';
  let frame = 0;
  let rate = 1; // replay speed, 0 is instant
  let only = null; // the agent lane being followed, null for all

  // ---------- turning messages into steps ----------

  /** Read a string field out of JSON that is still arriving. */
  function partialField(json, key) {
    const m = new RegExp(`"${key}"\\s*:\\s*"`).exec(json);
    if (!m) return '';
    let out = '';
    for (let i = m.index + m[0].length; i < json.length; i++) {
      const c = json[i];
      if (c === '"') break;
      if (c !== '\\') { out += c; continue; }
      const e = json[++i];
      if (e === undefined) break;
      if (e === 'u') {
        if (i + 4 >= json.length) break;
        out += String.fromCharCode(parseInt(json.slice(i + 1, i + 5), 16));
        i += 4;
      } else out += { n: '\n', t: '\t', r: '', b: '', f: '' }[e] ?? e;
    }
    return out;
  }

  const steps = (s) => (s.steps ||= []);
  const find = (s, id) => steps(s).find((x) => x.id === id);

  function addTool(s, id, name, input, lane = '') {
    let step = find(s, id);
    if (!step) { step = { id, name, lane, json: '', input: null, output: '', done: false }; steps(s).push(step); }
    if (input) step.input = input;
    return step;
  }

  function result(s, block) {
    const step = find(s, block.tool_use_id);
    if (!step) return;
    step.done = true;
    step.waiting = false;
    step.failed = !!block.is_error;
    const parts = typeof block.content === 'string' ? [{ type: 'text', text: block.content }] : block.content || [];
    step.output = parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n').slice(0, 30000);
    const image = parts.find((p) => p.type === 'image' && p.source);
    if (image) step.image = `data:${image.source.media_type};base64,${image.source.data}`;
  }

  function message(s, msg) {
    if (msg.type === 'stream_event' && !msg.parent_tool_use_id) {
      const e = msg.event;
      if (e.type === 'content_block_start') {
        const b = e.content_block;
        s.block = b.type === 'tool_use' ? addTool(s, b.id, b.name) : null;
        if (b.type === 'text' || b.type === 'thinking') {
          s.block = { id: `say-${steps(s).length}`, name: b.type === 'thinking' ? 'Thinking' : 'Says', text: '', done: false };
          steps(s).push(s.block);
          s.streamedText = true;
        }
      } else if (e.type === 'content_block_delta' && s.block) {
        if (e.delta.partial_json !== undefined) s.block.json += e.delta.partial_json;
        else if (s.block.text !== undefined) s.block.text += e.delta.text || e.delta.thinking || '';
      } else if (e.type === 'content_block_stop' && s.block) {
        if (s.block.text !== undefined) s.block.done = true;
        s.block = null;
      }
    } else if (msg.type === 'assistant') {
      for (const b of msg.message.content || []) {
        if (b.type === 'tool_use') addTool(s, b.id, b.name, b.input, msg.parent_tool_use_id || '');
        else if (b.type === 'text' && b.text && (msg.parent_tool_use_id || !s.streamedText)) steps(s).push({ id: `say-${steps(s).length}`, name: 'Says', lane: msg.parent_tool_use_id || '', text: b.text, done: true });
      }
    } else if (msg.type === 'user' && Array.isArray(msg.message.content)) {
      msg.message.content.filter((b) => b.type === 'tool_result').forEach((b) => result(s, b));
    } else if (msg.type === 'control_request' && msg.request.subtype === 'can_use_tool') {
      const step = find(s, msg.request.tool_use_id);
      if (step) step.waiting = true;
    } else if (msg.type === 'result') {
      steps(s).forEach((x) => { x.done = true; x.waiting = false; });
      s.streamedText = false;
    }
    if (box && s === state) schedule();
  }

  /** Steps for a saved session, rebuilt from its transcript. */
  function fromHistory(s) {
    s.streamedText = false;
    for (const e of s.chat.entries) message(s, { type: e.type, message: e.message });
    steps(s).forEach((x) => { x.done = true; });
  }

  // ---------- what a step looks like ----------

  const field = (step, ...keys) => {
    for (const k of keys) {
      const v = step.input ? step.input[k] : partialField(step.json || '', k);
      if (v) return String(v);
    }
    return '';
  };

  function describe(step) {
    const n = step.name;
    if (step.text !== undefined) return { kind: 'say', title: n, body: step.text };
    const path = field(step, 'file_path', 'path', 'notebook_path');
    if (n === 'Write') return { kind: 'code', title: `Writing ${path}`, path, body: field(step, 'content') };
    if (n === 'Edit' || n === 'NotebookEdit') return { kind: 'code', title: `Editing ${path}`, path, old: field(step, 'old_string'), body: field(step, 'new_string', 'new_source') };
    if (n === 'MultiEdit') return { kind: 'code', title: `Editing ${path}`, path, body: (step.input?.edits || []).map((e) => e.new_string).join('\n…\n') };
    if (n === 'Bash') return { kind: 'run', title: 'Running a command', body: field(step, 'command') };
    if (n === 'Read') return { kind: 'read', title: `Reading ${path}`, path, body: step.output };
    const label = n.startsWith('mcp__') ? n.split('__').slice(1).join(' · ') : n;
    const arg = field(step, 'pattern', 'url', 'query', 'description', 'text', 'keys');
    return { kind: 'other', title: `${label} ${arg}`.trim(), body: step.output || arg };
  }

  const language = (path) => {
    const ext = (path || '').split('.').pop().toLowerCase();
    const alias = { rs: 'rust', py: 'python', js: 'javascript', ts: 'typescript', sh: 'bash', md: 'markdown', yml: 'yaml', h: 'c', html: 'xml' };
    const name = alias[ext] || ext;
    return hljs.getLanguage(name) ? name : null;
  };

  function code(text, path) {
    const el = h('code', { class: 'hljs' });
    const lang = language(path);
    // highlight() escapes its input, so the result is safe to insert.
    if (lang && text.length < 30000) el.innerHTML = hljs.highlight(text, { language: lang, ignoreIllegals: true }).value;
    else el.textContent = text;
    return el;
  }

  function stage(step, d, visible, typing) {
    const cursor = typing ? h('span', { class: 'cursor' }) : null;
    const text = d.body.slice(0, visible);
    const nodes = [h('div', { class: 'live-title' }, h('b', {}, d.title),
      step.waiting ? h('span', { class: 'tag wait' }, 'waiting for your permission') : step.failed ? h('span', { class: 'tag bad' }, 'failed') : null)];
    // Questions and plans need their full card, so only plain permissions are answered here.
    const ask = [...state.chat.asks.values()].find((c) => c.toolUse === step.id);
    if (step.waiting && ask) {
      const answer = (ok) => { ask.decide(ok); step.waiting = false; painted = ''; schedule(); };
      nodes.push(['AskUserQuestion', 'ExitPlanMode'].includes(step.name)
        ? h('div', { class: 'form' }, h('button', { class: 'primary', onclick: close }, 'Answer in the chat'))
        : h('div', { class: 'form' }, h('button', { class: 'primary', onclick: () => answer(true) }, 'Allow once'), h('button', { class: 'danger', onclick: () => answer(false) }, 'Deny')));
    }
    if (step.image) nodes.push(h('img', { src: step.image, alt: 'screen' }));
    if (d.kind === 'code') {
      const first = d.old ? h('pre', { class: 'old' }, d.old) : null;
      nodes.push(h('div', { class: 'editor' }, first, h('pre', { class: d.old ? 'new' : '' }, code(text, d.path), cursor)));
    } else if (d.kind === 'run') {
      nodes.push(h('div', { class: 'editor' }, h('pre', { class: 'shell' }, h('span', { class: 'ps' }, '$ '), text, cursor),
        !typing && step.output ? h('pre', { class: 'out' }, step.output) : null));
    } else if (d.kind === 'say') {
      nodes.push(h('div', { class: 'speech' }, text, cursor));
    } else if (text) {
      nodes.push(h('div', { class: 'editor' }, h('pre', {}, code(text, d.path), cursor)));
    } else if (!step.done && !step.waiting) nodes.push(h('p', { class: 'dim' }, 'Working…'));
    return nodes;
  }

  // ---------- playback ----------

  /** One card per agent when sub-agents are working; click to follow only that one. */
  function lanes(all) {
    const ids = [...new Set(all.map((s) => s.lane || ''))].filter(Boolean);
    const bar = $('.live-lanes', box);
    bar.hidden = !ids.length;
    if (!ids.length) { only = null; return; }
    const card = (id, name) => {
      const mine = id === null ? all : all.filter((s) => (s.lane || '') === id);
      const last = mine.at(-1);
      return h('button', { class: only === id ? 'sel' : '', onclick: () => { only = id; const at = all.findLastIndex((s) => id === null || (s.lane || '') === id); $('.live-lanes', box).dataset.key = ''; if (at >= 0) jump(at); } },
        h('b', {}, `${name} · ${mine.length}`), h('small', {}, last ? describe(last).title : ''));
    };
    const label = (id, i) => { const task = all.find((s) => s.id === id); return (task && field(task, 'description')) || `Agent ${i + 1}`; };
    const key = `${only}|${all.length}`;
    if (bar.dataset.key === key) return;
    bar.dataset.key = key;
    bar.replaceChildren(card(null, 'Everything'), card('', 'Main'), ...ids.map((id, i) => card(id, label(id, i))));
  }

  function paint() {
    frame = 0;
    if (!box) return;
    const every = steps(state);
    lanes(every);
    const all = only === null ? every : every.filter((s) => (s.lane || '') === only);
    const slider = $('.live-time input', box);
    slider.max = Math.max(0, all.length - 1);
    const asking = new Set([...state.chat.asks.values()].map((c) => c.toolUse));
    all.forEach((s) => { if (s.waiting && !asking.has(s.id)) s.waiting = false; });
    const list = $('.live-steps', box);
    const view = $('.live-stage', box);
    // Anything waiting for you comes first, even if newer steps have arrived.
    const needsYou = all.findIndex((s) => s.waiting);
    if (follow && needsYou >= 0 && needsYou !== index) { index = needsYou; shown = 0; restedSince = 0; }
    index = Math.max(0, Math.min(index, all.length - 1));
    const step = all[index];
    slider.value = index;
    $('.live-count', box).textContent = all.length ? `${index + 1} / ${all.length}` : '';
    const running = state.running;
    $('.live-status', box).textContent = !all.length ? 'Waiting for something to happen'
      : running ? (index < all.length - 1 ? `Catching up, ${all.length - 1 - index} behind` : 'Live') : `Step ${index + 1} of ${all.length}`;
    const key = all.map((s) => `${describe(s).title}|${s.failed}|${s.waiting}`).join('\n') + index;
    if (list.dataset.key !== key) {
      list.dataset.key = key;
      list.replaceChildren(...all.map((s, i) => h('button', { class: `${i === index ? 'sel' : ''}${s.failed ? ' bad' : ''}`, onclick: () => jump(i) }, describe(s).title)));
      $('.sel', list)?.scrollIntoView({ block: 'nearest' });
    }
    if (!step) { view.replaceChildren(h('span', { class: 'mascot mood' })); return; }

    const d = describe(step);
    // Commands and code are typed out; anything read back appears quickly.
    const speed = (d.kind === 'code' || d.kind === 'run' ? 24 : 6) / rate;
    if (shown < d.body.length) shown = rate === 0 ? d.body.length : Math.min(d.body.length, shown + Math.max(1, Math.ceil((d.body.length - shown) / speed)));
    const typing = shown < d.body.length || !step.done;
    const signature = [step.id, shown, d.body.length, step.done, step.waiting, !!step.output, !!step.image, d.title].join();
    if (signature !== painted) {
      painted = signature;
      view.replaceChildren(...stage(step, d, shown, typing));
      const editor = $('.editor, .speech', view);
      if (editor) editor.scrollTop = editor.scrollHeight;
    }

    if (follow && shown >= d.body.length && step.done && index < all.length - 1) {
      restedSince ||= performance.now();
      if (performance.now() - restedSince > (rate ? DWELL / rate : DWELL / 4)) { index++; shown = 0; restedSince = 0; }
      schedule();
    } else {
      restedSince = 0;
      if (shown < d.body.length) schedule();
    }
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(paint);
  }

  function jump(i) {
    index = i;
    shown = Infinity;
    follow = i >= steps(state).filter((s) => only === null || (s.lane || '') === only).length - 1;
    $('#live-follow').checked = follow;
    painted = '';
    schedule();
  }

  function close() {
    box?.remove();
    box = null;
    cancelAnimationFrame(frame);
    frame = 0;
  }

  function watch(target) {
    close();
    if (!target) { toast('Start or open a session first, then watch it here.'); return; }
    state = target;
    if (!steps(state).length) fromHistory(state);
    // A running task opens at the newest step, a finished one plays from the start.
    index = state.running ? Math.max(0, steps(state).findIndex((s) => !s.done)) : 0;
    shown = 0;
    follow = true;
    painted = '';
    only = null;
    box = h('div', { id: 'live' },
      h('header', {}, h('span', { class: 'm mood' }), h('b', {}, state.title), h('span', { class: 'live-status' }),
        h('label', { class: 'pill' }, h('input', { type: 'checkbox', id: 'live-follow', checked: true, onchange: (e) => { follow = e.target.checked; schedule(); } }), ' Follow'),
        h('button', { onclick: () => { index = 0; shown = 0; follow = true; $('#live-follow').checked = true; painted = ''; schedule(); } }, 'Replay'),
        h('button', { onclick: () => Float.toggle(true).then(close) }, 'Float'),
        h('button', { onclick: () => Video.save(state) }, 'Export video'),
        h('button', { id: 'live-close', onclick: close }, 'Close')),
      h('div', { class: 'live-lanes', hidden: true }),
      h('div', { class: 'live-body' }, h('nav', { class: 'live-steps' }), h('div', { class: 'live-stage' })),
      h('div', { class: 'live-time' },
        h('input', { type: 'range', min: 0, max: 0, 'aria-label': 'Timeline', oninput: (e) => jump(Number(e.target.value)) }),
        h('span', { class: 'live-count dim' }),
        h('select', { title: 'Replay speed', onchange: (e) => { rate = Number(e.target.value); painted = ''; schedule(); } },
          [[0.5, '½×'], [1, '1×'], [2, '2×'], [4, '4×'], [0, 'Instant']].map(([v, label]) => h('option', { value: v, selected: v === rate }, label)))));
    document.body.append(box);
    schedule();
  }

  return { message, watch, close, partialField, describe, refresh: () => { if (box) schedule(); }, get open() { return !!box; } };
})();
