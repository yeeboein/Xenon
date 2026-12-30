'use strict';
// Skills: the ones you have, and three ways to get more.
const Skills = (() => {
  const OFFICIAL = 'anthropics/skills';

  const btn = (label, fn, cls) => h('button', {
    class: cls,
    onclick: async (e) => {
      const b = e.currentTarget;
      b.disabled = true;
      try { await fn(b); } catch (err) { toast(String(err.message || err)); } finally { b.disabled = false; }
    },
  }, label);

  /** Start a chat where Claude writes the skill from a description. */
  async function makeWithClaude(description) {
    const dir = await call('skill:dir');
    const prompt = `Make me a skill: ${description}\n\nSave it as ${dir}/<short-name>/SKILL.md, with name and description frontmatter that says when to use it, plus any helper files it needs. Then tell me in two sentences how to use it.`;
    newSession();
    await send(prompt, newState(folder, { title: `Skill: ${description.slice(0, 50)}` }));
  }

  function panel(cwd) {
    const list = h('div', { class: 'cards' });
    const work = h('div');
    const found = h('div', { class: 'cards' });

    const reload = async () => {
      const skills = await call('ext:skills', cwd);
      list.replaceChildren(...(skills.length ? skills.map((s) => h('div', { class: 'card' },
        h('div', {}, h('b', {}, s.name), h('small', {}, `${s.scope} · ${s.description}`)),
        s.scope === 'personal' ? [
          btn('Edit', async () => editor(s.folder, await call('skill:read', s.folder))),
          btn('Remove', async () => { if (confirm(`Move the skill “${s.folder}” to the trash?`)) { await call('skill:remove', s.folder); await reload(); } }, 'danger'),
        ] : null)) : [h('p', { class: 'dim' }, 'No skills yet. Add one below.')]));
    };

    const close = () => { work.replaceChildren(); found.replaceChildren(); };

    function editor(name = '', text = '') {
      close();
      const title = h('input', { type: 'text', value: name, placeholder: 'Skill name (optional if the code has one)', disabled: !!name });
      const code = h('textarea', { class: 'wide', spellcheck: false, value: text, placeholder: '---\nname: my-skill\ndescription: When to use it\n---\n\nWhat Claude should do…' });
      work.replaceChildren(h('div', { class: 'sheet' }, title, code, h('div', { class: 'form' },
        btn('Save skill', async () => { const saved = await call('skill:save', { name: title.value, text: code.value, replace: !!name }); toast(`Saved ${saved}. It works in new sessions.`); close(); await reload(); }, 'primary'),
        btn('Cancel', close))));
      code.focus();
    }

    function make() {
      close();
      const want = h('textarea', { rows: 3, class: 'grow', placeholder: 'Describe the skill, for example: write commit messages the way I like them, short and in lowercase' });
      work.replaceChildren(h('div', { class: 'sheet' }, want, h('div', { class: 'form' },
        btn('Make it', async () => { if (want.value.trim()) await makeWithClaude(want.value.trim()); }, 'primary'), btn('Cancel', close))));
      want.focus();
    }

    function show(skills) {
      found.replaceChildren(h('p', { class: 'note' }, 'Only add skills you trust: a skill can tell Claude to run commands.'),
        ...skills.map((s) => h('div', { class: 'card' }, h('div', {}, h('b', {}, s.name), h('small', {}, s.description)),
          btn('Add', async (b) => { await call('skill:install', s.path); b.textContent = 'Added'; await reload(); }, 'primary'))));
    }

    function fromGit() {
      close();
      const source = h('input', { type: 'text', value: OFFICIAL, placeholder: 'owner/repo or git address' });
      const go = () => btn('Show skills', async () => { found.replaceChildren(h('p', { class: 'dim' }, 'Fetching…')); try { show(await call('skill:fetch', source.value)); } catch (e) { found.replaceChildren(h('p', { class: 'note error' }, String(e))); } }, 'primary');
      work.replaceChildren(h('div', { class: 'sheet' }, h('p', { class: 'dim' }, `${OFFICIAL} is Anthropic’s own collection. Any repository with SKILL.md files works.`),
        h('div', { class: 'form' }, source, go(), btn('Cancel', close))));
    }

    const fromFolder = async () => {
      const dir = await call('folder:pick');
      if (!dir) return;
      close();
      const skills = await call('skill:scan', dir);
      if (!skills.length) return toast('No SKILL.md files in that folder.');
      show(skills);
    };

    reload().catch((e) => list.replaceChildren(h('p', { class: 'note error' }, String(e))));
    return h('div', {},
      h('div', { class: 'choices' },
        btn('✦ Make a skill with Claude', make, 'choice'), btn('＋ Add skill code', () => editor(), 'choice'),
        btn('⤓ Get from GitHub', fromGit, 'choice'), btn('▤ Add from a folder', fromFolder, 'choice')),
      work, found, list);
  }

  return { panel };
})();

// Search inside every saved chat, not only the titles.
const ChatSearch = (() => {
  let box = null;
  let timer = 0;
  let turn = 0;

  const close = () => { box?.remove(); box = null; };

  function open() {
    if (box) return close();
    const results = h('div', { class: 'results' });
    const field = h('input', { type: 'text', placeholder: 'Search every chat…' });
    const show = (items, empty) => results.replaceChildren(...(items.length ? items.map((r) => h('button', { onclick: () => { close(); openHistory(r); } },
      h('span', {}, r.title), h('small', {}, r.snippet || shortPath(r.cwd)))) : [h('p', { class: 'dim' }, empty)]));
    const run = async () => {
      const mine = ++turn;
      const q = field.value.trim();
      if (q.length < 3) return show(history.slice(0, 30), 'No saved chats yet.');
      results.replaceChildren(h('p', { class: 'dim' }, 'Searching…'));
      const found = await call('history:search', q);
      if (mine === turn && box) show(found, `Nothing mentions “${q}”.`);
    };
    field.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 250); });
    field.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') close();
      else if (e.key === 'Enter') $('button', results)?.click();
      e.stopPropagation();
    });
    box = h('div', { class: 'overlay', onclick: (e) => { if (e.target === box) close(); } }, h('div', { class: 'dialog palette' }, field, results));
    document.body.append(box);
    run();
    field.focus();
  }

  return { open };
})();
