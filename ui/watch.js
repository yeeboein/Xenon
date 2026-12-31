'use strict';
// Extra terminals, running servers, CI, the live token count, the floating
// window and exporting a replay as a video.

/** More shells beside the main terminal. */
const Terms = (() => {
  const extra = new Map(); // id -> { term, fit, host }
  let shown = 'main';
  let count = 1;

  function bar() {
    const tab = (id, label) => h('span', { class: id === shown ? 'ttab active' : 'ttab' },
      h('button', { onclick: () => select(id) }, label),
      id === 'main' ? null : h('button', { title: 'Close', onclick: () => close(id) }, '×'));
    $('#termbar').replaceChildren(tab('main', 'Terminal 1'), ...[...extra.keys()].map((id) => tab(id, `Terminal ${id.split('-')[1]}`)),
      h('button', { title: 'New terminal', onclick: add }, '＋'));
  }

  function select(id) {
    shown = id;
    bar();
    $('#term').hidden = id !== 'main';
    for (const [key, t] of extra) t.host.hidden = key !== id;
    const t = extra.get(id);
    if (t) { t.fit.fit(); t.term.focus(); } else { fit?.fit(); window.term?.focus?.(); }
  }

  async function add() {
    if (extra.size >= 5) return toast('Six terminals is the limit.');
    const id = `shell-${++count}`;
    const host = h('div', { class: 'term-extra' });
    $('#term').after(host);
    const term = new Terminal({ fontFamily: '"JetBrains Mono", "Noto Sans Mono", monospace', fontSize: 13, cursorBlink: true, theme: { background: '#161618', cursor: settings.accent } });
    const fitter = new FitAddon.FitAddon();
    term.loadAddon(fitter);
    extra.set(id, { term, fit: fitter, host });
    select(id);
    term.open(host);
    fitter.fit();
    term.onData((data) => call('term:input', { id, data }));
    term.onResize(({ rows, cols }) => call('term:resize', { id, rows, cols }));
    new ResizeObserver(() => { if (!host.hidden && !$('#panel').hidden) fitter.fit(); }).observe(host);
    await call('term:open', { id, cwd: folder, kind: 'shell', value: '' });
    await call('term:resize', { id, rows: term.rows, cols: term.cols });
    term.focus();
  }

  async function close(id) {
    const t = extra.get(id);
    extra.delete(id);
    await call('term:close', { id });
    t.term.dispose();
    t.host.remove();
    select(shown === id ? 'main' : shown);
  }

  /** Called whenever the side panel changes. */
  function panel(name) {
    const on = name === 'terminal';
    $('#termbar').hidden = !on;
    if (on) select(shown);
    else for (const t of extra.values()) t.host.hidden = true;
  }

  const write = (id, data) => { const t = extra.get(id); if (t) t.term.write(data); return !!t; };
  return { panel, write, select, add, has: (id) => extra.has(id) };
})();

/** Servers you have running, above the preview. */
const Ports = (() => {
  async function show(box, go) {
    const list = await call('ports:list');
    box.replaceChildren(h('span', { class: 'dim' }, list.length ? 'Running:' : 'No servers running.'),
      ...list.slice(0, 20).map((p) => h('span', { class: 'port' },
        h('button', { title: `${p.name} in ${p.folder}. Click to preview.`, onclick: () => go(String(p.port)) }, `${p.port} · ${p.name}`),
        h('button', { title: 'Stop this server', onclick: async () => {
          if (!confirm(`Stop ${p.name} on port ${p.port}?`)) return;
          await call('ports:stop', p);
          setTimeout(() => show(box, go), 500);
        } }, '×'))),
      h('button', { title: 'Refresh', onclick: () => show(box, go) }, '⟳'));
  }
  return { show };
})();

/** The dot beside the branch name saying how CI is doing. */
const CI = (() => {
  let runs = [];
  const state = (r) => (r.status !== 'completed' ? 'run' : ['success', 'skipped', 'neutral'].includes(r.conclusion) ? 'ok' : 'bad');

  async function refresh() {
    const at = folder;
    const found = await call('ci:status', at).catch(() => []);
    if (at !== folder) return;
    runs = found;
    paint();
  }

  function paint() {
    const el = $('#ci');
    el.hidden = !runs.length;
    if (!runs.length) return;
    const states = runs.slice(0, 4).map(state);
    const worst = states.includes('bad') ? 'bad' : states.includes('run') ? 'run' : 'ok';
    el.className = `pill ci-${worst}`;
    el.textContent = { bad: '✗ CI failing', run: '● CI running', ok: '✓ CI passed' }[worst];
  }

  function open() {
    Sidebar.menu($('#ci'), [{ heading: 'Recent runs' }, ...runs.map((r) => ({ label: `${{ ok: '✓', bad: '✗', run: '●' }[state(r)]} ${r.workflowName}: ${r.displayTitle}`.slice(0, 80), run: () => call('link:open', r.url) })),
      { label: '⟳ Refresh', run: refresh }]);
  }

  return { refresh, open };
})();

/** How many tokens the running task has used so far. */
const Meter = (() => {
  const counts = new WeakMap();
  const short = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

  function message(state, msg) {
    const c = counts.get(state) || { in: 0, out: 0, chars: 0, done: 0 };
    counts.set(state, c);
    if (msg.type === 'result') Object.assign(c, { in: 0, out: 0, chars: 0, done: 0 });
    else if (msg.type === 'stream_event' && !msg.parent_tool_use_id) {
      const e = msg.event;
      if (e.type === 'message_start') {
        const u = e.message?.usage || {};
        c.in = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
        c.done += c.out;
        c.out = 0;
        c.chars = 0;
      } else if (e.type === 'content_block_delta') c.chars += (e.delta.text || e.delta.thinking || e.delta.partial_json || '').length;
      else if (e.type === 'message_delta' && e.usage) { c.out = e.usage.output_tokens || c.out; c.chars = 0; }
    }
    if (state === current) paint(state);
  }

  function paint(state) {
    const c = counts.get(state);
    // Until the real figure arrives, about four characters make a token.
    const out = c ? c.done + Math.max(c.out, Math.round(c.chars / 4)) : 0;
    $('#meter').textContent = c && (c.in || out) ? `↑ ${short(c.in)} context · ↓ ${short(out)} written` : '';
  }

  return { message, paint };
})();

/** A small always-on-top window showing what Claude is doing. */
const Float = (() => {
  let open = false;
  let timer = 0;

  async function toggle(force) {
    open = force ?? !open;
    await call('float:set', open);
    if (open) push();
  }

  /** Send the latest step, at most a few times a second. */
  function push() {
    if (!open || timer) return;
    timer = setTimeout(() => {
      timer = 0;
      const state = [...window.floatStates()].find((s) => s.running) || current;
      const step = state?.steps?.at(-1);
      const d = step ? Live.describe(step) : null;
      call('float:push', { chat: state?.title || 'Xenon', running: !!state?.running, waiting: !!state?.chat.asks.size, title: d?.title || (state?.running ? 'Thinking…' : 'Nothing running'), kind: d?.kind || '', body: (d?.body || '').slice(-3000) });
    }, 200);
  }

  window.xenon.on('float:closed', () => { open = false; });
  return { toggle, push, get open() { return open; } };
})();

/** Draw the steps of a chat onto frames and have ffmpeg join them. */
const Video = (() => {
  const W = 1280;
  const H = 720;

  function wrap(g, text, width) {
    const lines = [];
    for (const raw of text.split('\n')) {
      let line = raw.replace(/\t/g, '    ');
      while (g.measureText(line).width > width && line.length > 8) {
        let cut = line.length;
        while (g.measureText(line.slice(0, cut)).width > width) cut = Math.floor(cut * 0.9);
        lines.push(line.slice(0, cut));
        line = line.slice(cut);
      }
      lines.push(line);
    }
    return lines;
  }

  function draw(g, chat, d, typed, at, of) {
    const accent = settings.accent;
    g.fillStyle = '#161618';
    g.fillRect(0, 0, W, H);
    g.fillStyle = accent;
    g.fillRect(0, H - 6, (W * at) / of, 6);
    g.font = '18px sans-serif';
    g.fillStyle = '#8d8d96';
    g.fillText(chat.slice(0, 90), 48, 46);
    g.textAlign = 'right';
    g.fillText(`Step ${at} of ${of}`, W - 48, 46);
    g.textAlign = 'left';
    g.font = 'bold 26px sans-serif';
    g.fillStyle = '#ececef';
    g.fillText(d.title.slice(0, 80), 48, 96);
    g.fillStyle = '#1f1f23';
    g.fillRect(32, 122, W - 64, H - 156);
    g.font = d.kind === 'say' ? '20px sans-serif' : '17px monospace';
    g.fillStyle = d.kind === 'run' ? accent : '#d8d8de';
    const lines = wrap(g, (d.kind === 'run' ? '$ ' : '') + d.body.slice(0, typed), W - 128);
    lines.slice(-20).forEach((line, i) => g.fillText(line, 56, 156 + i * 26));
  }

  async function save(state) {
    const all = (state?.steps || []).slice(0, 120);
    if (!all.length) return toast('There are no steps to export yet.');
    const canvas = h('canvas', { width: W, height: H });
    const g = canvas.getContext('2d');
    await call('video:start');
    let n = 0;
    const frame = async (repeat) => {
      const data = canvas.toDataURL('image/png').split(',')[1];
      for (let i = 0; i < repeat && n < 6000; i++) await call('video:frame', { n: n++, data });
    };
    for (const [i, step] of all.entries()) {
      const d = Live.describe(step);
      const size = Math.min(d.body.length, 4000);
      const hops = Math.min(24, Math.ceil(size / 40));
      for (let k = 1; k <= hops; k++) {
        draw(g, state.title, d, Math.ceil((size * k) / hops), i + 1, all.length);
        await frame(1);
      }
      draw(g, state.title, d, size, i + 1, all.length);
      await frame(12);
      toast(`Making the video… step ${i + 1} of ${all.length}`);
    }
    const file = await call('video:save', { name: state.title });
    toast(file ? `Saved ${file}` : 'Video not saved.');
  }

  return { save };
})();
