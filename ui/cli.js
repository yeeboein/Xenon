'use strict';
// A live, terminal-style view of what the command line tool is doing.
const Cli = (() => {
  const LIMIT = 300000;
  let term;
  let fit;
  let shown = null;

  // Content must not be able to send its own escape sequences to the terminal.
  const clean = (s) => String(s).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '').replace(/\n/g, '\r\n');
  const paint = (code, s) => `\x1b[${code}m${s}\x1b[0m`;
  const clip = (s, lines) => {
    const all = String(s).split('\n');
    return all.length > lines ? `${all.slice(0, lines).join('\n')}\n… ${all.length - lines} more lines` : all.join('\n');
  };

  function write(state, text) {
    state.log = (state.log + text).slice(-LIMIT);
    if (state === shown) term?.write(text);
  }

  /** Turn one message from the CLI into terminal text. */
  function message(state, msg) {
    if (msg.type === 'stream_event') {
      const e = msg.event;
      if (msg.parent_tool_use_id) return;
      if (e.type === 'content_block_start' && e.content_block.type === 'text') { state.streamed = true; write(state, `\r\n${paint('1;37', '●')} `); }
      else if (e.type === 'content_block_delta' && e.delta.text) write(state, clean(e.delta.text));
      else if (e.type === 'content_block_stop') write(state, '\r\n');
    } else if (msg.type === 'system' && msg.subtype === 'init') {
      write(state, paint('2', clean(`session ${msg.session_id} · ${msg.model} · ${msg.cwd}`)) + '\r\n');
    } else if (msg.type === 'assistant') {
      for (const b of msg.message.content || []) {
        if (b.type === 'tool_use') {
          const arg = b.input.command || b.input.file_path || b.input.pattern || b.input.url || JSON.stringify(b.input);
          write(state, `\r\n${paint('1;34', '●')} ${paint('1', clean(b.name))}(${clean(clip(arg, 4)).slice(0, 600)})\r\n`);
        } else if (b.type === 'text' && (msg.parent_tool_use_id || !state.streamed)) write(state, `\r\n● ${clean(b.text)}\r\n`);
      }
    } else if (msg.type === 'user' && Array.isArray(msg.message.content)) {
      for (const b of msg.message.content) {
        if (b.type !== 'tool_result') continue;
        const text = typeof b.content === 'string' ? b.content : (b.content || []).map((p) => p.text || `[${p.type}]`).join('\n');
        write(state, paint(b.is_error ? '31' : '2', `  ⎿ ${clean(clip(text, 12)).replace(/\r\n/g, '\r\n    ')}`) + '\r\n');
      }
    } else if (msg.type === 'control_request' && msg.request.subtype === 'can_use_tool') {
      write(state, paint('33', `  ? waiting for permission: ${clean(msg.request.tool_name)}`) + '\r\n');
    } else if (msg.type === 'result') {
      write(state, paint('2', clean(`— ${msg.subtype} in ${((msg.duration_ms || 0) / 1000).toFixed(1)}s`)) + '\r\n');
      state.streamed = false;
    }
  }

  function prompt(state, text) {
    write(state, `\r\n${paint('1;34', '>')} ${clean(text)}\r\n`);
  }

  function show(state) {
    if (!term) {
      term = new Terminal({ fontFamily: '"JetBrains Mono", "Noto Sans Mono", monospace', fontSize: 12.5, disableStdin: true, scrollback: 5000, theme: { background: '#161618' } });
      fit = new FitAddon.FitAddon();
      term.loadAddon(fit);
      term.open($('#cli'));
      new ResizeObserver(() => { if ($('#cli').offsetParent) fit.fit(); }).observe($('#cli'));
    }
    fit.fit();
    if (shown === state) return;
    shown = state;
    term.reset();
    term.write(state ? state.log || paint('2', 'Nothing has run in this session yet.\r\n') : paint('2', 'Start or open a session to watch it here.\r\n'));
  }

  const text = () => {
    if (!term) return '';
    const buf = term.buffer.active;
    return Array.from({ length: buf.length }, (_, i) => buf.getLine(i).translateToString(true)).join('\n');
  };

  return { message, prompt, show, text };
})();
