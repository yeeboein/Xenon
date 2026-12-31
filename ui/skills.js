'use strict';
// Skills: the ones you have, and three ways to get more.
const Skills = (() => {
  const OFFICIAL = 'anthropics/skills';
  // Well-known servers. Sign-in happens in the command line the first time.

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
      const off = await call('skill:off');
      const turn = (name, on) => async () => { await call('skill:switch', { name, on }); await reload(); };
      list.replaceChildren(...(skills.length ? skills.map((s) => h('div', { class: 'card' },
        h('div', {}, h('b', {}, s.name), h('small', {}, `${s.scope} · ${s.description}`)),
        s.scope === 'personal' ? [
          btn('Turn off', turn(s.folder, false)),
          cwd ? btn('Copy to project', async () => { await call('skill:toProject', { name: s.folder, cwd }); toast('Copied into this folder’s .claude/skills.'); await reload(); }) : null,
          btn('Share', async () => { const file = await call('skill:export', s.folder); if (file) toast(`Saved ${file}`); }),
          btn('Edit', async () => editor(s.folder, await call('skill:read', s.folder))),
          btn('Remove', async () => { if (confirm(`Move the skill “${s.folder}” to the trash?`)) { await call('skill:remove', s.folder); await reload(); } }, 'danger'),
        ] : null)) : [h('p', { class: 'dim' }, 'No skills yet. Add one below.')]),
      ...off.map((s) => {
        const folder = String(s.path).split('/').pop();
        return h('div', { class: 'card off' }, h('div', {}, h('b', {}, s.name), h('small', {}, `switched off · ${s.description}`)), btn('Turn on', turn(folder, true)));
      }));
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

    const fromFile = async () => {
      const skills = await call('skill:import');
      if (!skills) return;
      close();
      show(skills);
    };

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
        btn('⤓ Get from GitHub', fromGit, 'choice'), btn('▤ Add from a folder', fromFolder, 'choice'), btn('⇪ Open a shared skill', fromFile, 'choice')),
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
    const pick = (label, options) => h('select', { title: label }, options.map(([value, text]) => h('option', { value }, text)));
    const when = pick('Date', [['', 'Any time'], ['1', 'Last day'], ['7', 'Last week'], ['31', 'Last month'], ['365', 'Last year']]);
    const where = pick('Project', [['', 'All projects'], ...[...new Set(history.map((i) => i.cwd))].filter(Boolean).slice(0, 80).map((c) => [c, shortPath(c)])]);
    const tag = pick('Tag', [['', 'Any tag'], ...Organise.allTags().map((t) => [t, `#${t}`])]);
    const starred = h('button', { class: 'pill', onclick: () => { starred.classList.toggle('on'); run(); } }, '★ Starred');
    const keep = (r) => (!when.value || r.updated > Date.now() - Number(when.value) * 86400000) && (!where.value || r.cwd === where.value) && (!tag.value || Organise.tagsOf(r.id).includes(tag.value));

    const go = async (r, q) => {
      close();
      await openHistory(r);
      if (q) Extras.find(q);
    };
    const show = (items, empty, q) => results.replaceChildren(...(items.length ? items.map((r) => h('button', { onclick: () => go(r, q) },
      h('span', {}, r.title), h('small', {}, r.snippet || shortPath(r.cwd)))) : [h('p', { class: 'dim' }, empty)]));
    const run = async () => {
      const mine = ++turn;
      const q = field.value.trim();
      if (starred.classList.contains('on')) {
        const stars = (settings.stars || []).filter((s) => s.text.toLowerCase().includes(q.toLowerCase()));
        return results.replaceChildren(...(stars.length ? stars.map((s) => h('button', {
          onclick: () => { const item = history.find((i) => i.id === s.id); if (item) go(item, s.text.split('\n')[0].replace(/[*_`#>]/g, '').slice(0, 30)); else toast('That chat has been removed.'); },
        }, h('span', {}, s.title), h('small', {}, s.text.slice(0, 160)))) : [h('p', { class: 'dim' }, 'Star a reply and it shows up here.')]));
      }
      if (q.length < 3) return show(history.filter(keep).slice(0, 30), 'No saved chats match.', '');
      results.replaceChildren(h('p', { class: 'dim' }, 'Searching…'));
      const found = await call('history:search', q);
      if (mine === turn && box) show(found.filter(keep), `Nothing mentions “${q}”.`, q);
    };
    for (const s of [when, where, tag]) s.addEventListener('change', run);
    field.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 250); });
    field.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') close();
      else if (e.key === 'Enter') $('button', results)?.click();
      e.stopPropagation();
    });
    box = h('div', { class: 'overlay', onclick: (e) => { if (e.target === box) close(); } }, h('div', { class: 'dialog palette' }, field, h('div', { class: 'filters' }, when, where, tag, starred), results));
    document.body.append(box);
    run();
    field.focus();
  }

  return { open };
})();
