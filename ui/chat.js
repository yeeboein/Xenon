'use strict';
// Renders one conversation from the CLI's message stream or a saved transcript.
class Chat {
  constructor(key, onAnswer) {
    this.key = key;
    this.onAnswer = onAnswer;
    this.el = h('div', { class: 'transcript' });
    this.name = h('span');
    this.close = h('button', { class: 'act', title: 'Close column' }, '×');
    this.column = h('div', { class: 'column', hidden: true }, h('div', { class: 'column-head' }, this.name, this.close), this.el);
    this.tools = new Map();
    this.asks = new Map();
    this.live = null;
    this.entries = [];
    this.lastAssistant = '';
    this.stick = true;
    this.el.addEventListener('scroll', () => { this.stick = this.el.scrollHeight - this.el.scrollTop - this.el.clientHeight < 60; });
    $('#transcripts').append(this.column);
  }

  add(node) {
    this.el.append(node);
    this.scroll();
    return node;
  }

  scroll() {
    if (this.stick) requestAnimationFrame(() => { this.el.scrollTop = this.el.scrollHeight; });
  }

  note(text, error) {
    this.add(h('div', { class: error ? 'note error' : 'note' }, text));
  }

  user(content, undo = {}) {
    const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
    const box = h('div', { class: 'msg user' });
    for (const b of blocks) {
      if (b.type === 'text') box.append(b.text);
      else if (b.type === 'image' && b.source?.data) box.append(h('img', { src: `data:${b.source.media_type};base64,${b.source.data}`, alt: 'attachment' }));
    }
    if (!box.childNodes.length) return;
    const meta = { anchor: this.lastAssistant, index: this.entries.length, text: blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n'), ...undo };
    this.entries.push({ type: 'user', message: { content: blocks } });
    this.lastMeta = meta;
    this.stick = true;
    this.add(box);
    this.add(h('div', { class: 'msg-actions' },
      h('button', { title: 'Branch the conversation from here', onclick: () => editMessage(this, meta) }, 'Edit and retry'),
      meta.tree ? h('button', { title: 'Put the files back as they were before this message', onclick: () => undoTo(meta) }, 'Undo changes') : null));
  }

  get cwd() { return open.get(this.key)?.cwd || ''; }

  text(text) {
    const el = h('div', { class: 'msg md' });
    markdown(el, text);
    localImages(el, this.cwd);
    el.dataset.md = text;
    decorateCode(el);
    Extras.enrich(el);
    return el;
  }

  thought(text) {
    return h('details', { class: 'thought' }, h('summary', {}, 'Thinking'), h('div', {}, text));
  }

  toolSummary(name, input = {}) {
    return input.file_path || input.command || input.pattern || input.url || input.query || input.description || input.skill || name.replace(/^mcp__/, '');
  }

  toolDetail(name, input = {}) {
    if (name === 'Edit' || name === 'MultiEdit') {
      const edits = input.edits || [input];
      return diffBlock(edits.map((e) => `${String(e.old_string || '').split('\n').map((l) => `-${l}`).join('\n')}\n${String(e.new_string || '').split('\n').map((l) => `+${l}`).join('\n')}`).join('\n@@\n'));
    }
    if (name === 'Write') return diffBlock(String(input.content || '').split('\n').map((l) => `+${l}`).join('\n'));
    if (name === 'Bash') return h('pre', {}, input.command || '');
    if (name === 'ExitPlanMode') { const el = h('div', { class: 'md' }); markdown(el, input.plan || ''); return el; }
    return h('pre', {}, JSON.stringify(input, null, 2));
  }

  tool(block, parent) {
    const name = block.name.startsWith('mcp__') ? block.name.split('__').slice(1).join(' · ') : block.name;
    const body = h('div', {}, this.toolDetail(block.name, block.input));
    const el = h('details', { class: parent ? 'tool running subagent' : 'tool running' },
      h('summary', {}, h('b', {}, name), String(this.toolSummary(block.name, block.input))), body);
    if (block.name === 'TodoWrite') {
      el.open = true;
      body.replaceChildren(...(block.input.todos || []).map((t) => h('div', {}, `${{ completed: '☑', in_progress: '◐' }[t.status] || '☐'} ${t.content}`)));
    }
    this.tools.set(block.id, { el, body, name: block.name, input: block.input });
    this.add(el);
  }

  toolResult(block) {
    const tool = this.tools.get(block.tool_use_id);
    if (!tool) return;
    tool.el.classList.remove('running');
    if (block.is_error) tool.el.classList.add('failed');
    const parts = typeof block.content === 'string' ? [{ type: 'text', text: block.content }] : block.content || [];
    for (const p of parts) {
      if (p.type === 'text' && p.text) tool.body.append(h('pre', {}, p.text.slice(0, 20000)));
      else if (p.type === 'image' && p.source) {
        const src = `data:${p.source.media_type};base64,${p.source.data}`;
        tool.body.append(h('img', { src, alt: 'tool output' }));
        // Shown outside the folded step too, except screenshots taken while using the computer.
        if (!tool.name.startsWith('mcp__computer')) tool.el.after(h('img', { class: 'made-image', src, alt: 'tool output' }));
      }
    }
    if (!block.is_error && (tool.name === 'Write' || tool.name === 'NotebookEdit')) this.fileCard(tool);
    this.scroll();
  }

  /** A card for a file that was just written. */
  fileCard(tool) {
    const path = tool.input.file_path || tool.input.notebook_path;
    if (!path || tool.el.classList.contains('subagent')) return;
    const cwd = this.cwd;
    const thumb = h('img', { class: 'thumb', hidden: true, alt: '' });
    const card = h('div', { class: 'file-card' }, thumb,
      h('div', {}, h('b', {}, path.split('/').pop()), h('small', {}, path)),
      h('button', { onclick: () => call('project:open', { cwd, file: path }).catch((e) => toast(String(e))) }, 'Open'));
    tool.el.after(card);
    if (/\.(png|jpe?g|gif|webp|svg)$/i.test(path)) call('image:read', { cwd, path }).then((url) => { if (url) { thumb.src = url; thumb.hidden = false; } }).catch(() => {});
  }

  /** Partial output while a reply is being generated. */
  stream(event) {
    if (event.type === 'content_block_start' && ['text', 'thinking'].includes(event.content_block.type)) {
      const thinking = event.content_block.type === 'thinking';
      const el = thinking ? this.thought('') : h('div', { class: 'msg md' });
      this.live = { el, thinking, text: '', pending: false };
      this.add(el);
    } else if (event.type === 'content_block_delta' && this.live) {
      this.live.text += event.delta.text || event.delta.thinking || '';
      if (this.live.pending) return;
      this.live.pending = true;
      const live = this.live;
      requestAnimationFrame(() => {
        live.pending = false;
        if (live.thinking) live.el.lastChild.textContent = live.text;
        else { markdown(live.el, live.text); localImages(live.el, this.cwd); }
        this.scroll();
      });
    }
  }

  assistant(message, parent, uuid) {
    if (!parent) {
      if (uuid) this.lastAssistant = uuid;
      this.entries.push({ type: 'assistant', message, uuid });
    }
    for (const block of message.content || []) {
      if (block.type === 'text' || block.type === 'thinking') {
        const value = block.text ?? block.thinking;
        const live = parent ? null : this.live;
        if (live) this.live = null;
        if (!value) { live?.el.remove(); continue; }
        const el = block.type === 'text' ? this.text(value) : this.thought(value);
        if (parent) el.classList.add('subagent');
        if (live) live.el.replaceWith(el);
        else this.add(el);
      } else if (block.type === 'tool_use') this.tool(block, parent);
    }
  }

  userEcho(message) {
    if (!Array.isArray(message.content)) return;
    const results = message.content.filter((b) => b.type === 'tool_result');
    if (results.length) this.entries.push({ type: 'user', message: { content: results } });
    results.forEach((b) => this.toolResult(b));
  }

  replay(entry) {
    const { type, message } = entry;
    if (type === 'assistant') this.assistant(message, null, entry.uuid);
    else if (Array.isArray(message.content) && message.content.some((b) => b.type === 'tool_result')) this.userEcho(message);
    else this.user(message.content);
  }

  /** Permission prompt, question or plan approval raised by the CLI. */
  ask(requestId, req) {
    const card = h('div', { class: 'ask' });
    const done = (response) => { card.remove(); this.asks.delete(requestId); this.onAnswer(this, requestId, response); };
    const allow = (input, extra) => done({ behavior: 'allow', updatedInput: input, ...extra });
    const deny = (message) => done({ behavior: 'deny', message });

    if (req.tool_name === 'AskUserQuestion') {
      const fields = (req.input.questions || []).map((q, i) => {
        const other = h('input', { type: 'text', placeholder: 'Something else…' });
        const set = h('fieldset', {}, h('b', {}, q.question), (q.options || []).map((o) => h('label', {},
          h('input', { type: q.multiSelect ? 'checkbox' : 'radio', name: `${requestId}-${i}`, value: o.label }),
          ` ${o.label} `, h('small', { class: 'dim' }, o.description || ''))), other);
        return { q, set, other };
      });
      const submit = () => {
        const answers = {};
        for (const f of fields) {
          const picked = $$('input:checked', f.set).map((i) => i.value);
          if (f.other.value.trim()) picked.push(f.other.value.trim());
          if (!picked.length) return toast('Answer every question first.');
          answers[f.q.question] = picked.join(', ');
        }
        allow({ ...req.input, answers });
      };
      card.append(...fields.map((f) => f.set), h('div', { class: 'row' },
        h('button', { class: 'primary', onclick: submit }, 'Submit'),
        h('button', { onclick: () => deny('The user dismissed the question.') }, 'Skip')));
    } else {
      const plan = req.tool_name === 'ExitPlanMode';
      if (req.xenon_warning) card.classList.add('risky');
      card.append(h('h4', {}, plan ? 'Ready to start?' : `Allow ${req.display_name || req.tool_name}?`),
        req.xenon_warning ? h('p', { class: 'warning' }, `⚠ Careful: ${req.xenon_warning}`) : '',
        this.toolDetail(req.tool_name, req.input),
        h('div', { class: 'row' },
          h('button', { class: 'primary', onclick: () => allow(req.input) }, plan ? 'Approve plan' : 'Allow once'),
          !plan && req.permission_suggestions?.length
            ? h('button', { onclick: () => allow(req.input, { updatedPermissions: req.permission_suggestions }) }, 'Always allow') : null,
          h('button', { class: 'danger', onclick: () => deny(plan ? 'Keep planning.' : 'The user denied this action.') }, plan ? 'Keep planning' : 'Deny')),
        req.tool_name === 'Bash' && !settings.autoBash
          ? h('button', { class: 'quiet hint-link', onclick: () => switchView('settings') }, 'You can auto approve these in Settings') : null);
    }
    card.decide = (ok) => (ok ? allow(req.input) : deny('The user denied this action.'));
    card.toolUse = req.tool_use_id;
    this.asks.set(requestId, card);
    this.stick = true;
    this.add(card);
  }

  cancelAsk(requestId) {
    this.asks.get(requestId)?.remove();
    this.asks.delete(requestId);
  }

  clearAsks() {
    [...this.asks.keys()].forEach((id) => this.cancelAsk(id));
  }
}
