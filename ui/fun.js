'use strict';
// Looks and fun: themes, text, compact, see-through, outfits, sounds, recap, badges.
const Fun = (() => {
  // bg, side, card, text; light themes say so.
  const THEMES = {
    'Default dark': { theme: 'dark' }, 'Default light': { theme: 'light' },
    Midnight: { theme: 'dark', colors: ['#0d1020', '#090b17', '#161a30', '#e6e9ff'] },
    Black: { theme: 'dark', colors: ['#000000', '#000000', '#121214', '#ececec'] },
    Nord: { theme: 'dark', colors: ['#2e3440', '#272c36', '#3b4252', '#eceff4'] },
    Dracula: { theme: 'dark', colors: ['#282a36', '#21222c', '#343746', '#f8f8f2'] },
    Gruvbox: { theme: 'dark', colors: ['#282828', '#1d2021', '#3c3836', '#ebdbb2'] },
    Forest: { theme: 'dark', colors: ['#121b16', '#0d140f', '#1b271f', '#dfeee2'] },
    Paper: { theme: 'light', colors: ['#fbf7ef', '#f3ecdf', '#f6f0e4', '#2b2621'] },
  };
  const NAMES = ['--bg', '--side', '--card', '--text'];

  // Extra pixels drawn onto the mascot, in its 12×8 grid widened upward to 12×11.
  const OUTFITS = {
    '': '', 'Top hat': 'M3 0h6v2H3zM2 2h8v1H2z', Crown: 'M2 0h1v1H2zM5 0h2v1H5zM9 0h1v1H9zM2 1h8v2H2z',
    Party: 'M6 0h1v1H6zM5 1h3v1H5zM4 2h5v1H4z', Halo: 'M3 0h6v1H3zM2 1h1v1H2zM9 1h1v1H9zM3 2h6v0H3z',
    Antenna: 'M6 0h1v1H6zM5 1h1v1H5zM6 2h1v1H6z', Headphones: 'M2 2h8v1H2zM0 3h1v4H0zM11 3h1v4h-1z',
  };
  const XEN = 'M1 3h2v1h-2zM9 3h2v1h-2zM1 4h3v1h-3zM8 4h3v1h-3zM0 5h12v1h-12zM0 6h12v1h-12zM0 7h2v1h-2zM4 7h4v1h-4zM10 7h2v1h-2zM0 8h2v1h-2zM4 8h4v1h-4zM10 8h2v1h-2zM0 9h12v1h-12zM0 10h12v1h-12z';

  function apply(s) {
    const root = document.documentElement;
    const see = s.opacity < 100;
    NAMES.forEach((name, i) => {
      let value = s.colors?.[i] || '';
      if (see && i < 2) value = `color-mix(in srgb, ${value || (s.theme === 'light' ? ['#ffffff', '#f7f7f8'][i] : ['#17171a', '#111113'][i])} ${s.opacity}%, transparent)`;
      if (value) root.style.setProperty(name, value); else root.style.removeProperty(name);
    });
    if (s.colors?.[2]) root.style.setProperty('--raised', s.colors[2]); else root.style.removeProperty('--raised');
    document.body.style.fontFamily = s.font ? `"${s.font.replace(/"/g, '')}", system-ui, sans-serif` : '';
    if (s.monoFont) root.style.setProperty('--mono', `"${s.monoFont.replace(/"/g, '')}", ui-monospace, monospace`); else root.style.removeProperty('--mono');
    document.body.classList.toggle('compact', !!s.compact);
    let style = $('#outfit');
    if (!style) document.head.append(style = h('style', { id: 'outfit' }));
    const hat = OUTFITS[s.outfit];
    if (!hat) { style.textContent = ''; return; }
    const url = `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 11" shape-rendering="crispEdges"><path d="${hat}${XEN}"/></svg>`)}")`;
    style.textContent = `.brand .m, #welcome .mascot, .login-card .mascot, #working .m { aspect-ratio: 12 / 11; -webkit-mask-image: ${url}; mask-image: ${url}; }`;
  }

  // ---------- sounds, made on the spot ----------
  let audio;
  function sound(kind) {
    if (!settings.sounds) return;
    audio ||= new AudioContext();
    const notes = kind === 'ask' ? [660, 660] : kind === 'fail' ? [330, 220] : [523, 784];
    notes.forEach((freq, i) => {
      const at = audio.currentTime + i * 0.13;
      const tone = audio.createOscillator();
      const gain = audio.createGain();
      tone.type = 'triangle';
      tone.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.12, at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.18);
      tone.connect(gain).connect(audio.destination);
      tone.start(at);
      tone.stop(at + 0.2);
    });
  }

  // ---------- recap, streaks, badges ----------
  const dayOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  function streaks(days) {
    const active = new Set(days);
    let best = 0;
    let run = 0;
    const d = new Date();
    d.setDate(d.getDate() - 370);
    for (let i = 0; i <= 370; i++) {
      d.setDate(d.getDate() + 1);
      const on = active.has(dayOf(d));
      // Today not being used yet does not end a streak.
      if (on) run += 1; else if (i !== 369) run = 0;
      best = Math.max(best, run);
      if (i === 369) break;
    }
    return { now: run, best };
  }

  async function recap() {
    const year = await call('usage:year');
    const week = Date.now() - 7 * 86400000;
    const recent = history.filter((i) => i.updated > week);
    // Each row's day is that midnight as a number; the week includes it.
    const tokens = year.filter((r) => r.day > week - 86400000).reduce((n, r) => n + r.output, 0);
    const projects = {};
    for (const i of recent) if (i.cwd && i.cwd !== settings.home) projects[i.cwd] = (projects[i.cwd] || 0) + 1;
    const top = Object.entries(projects).sort((a, b) => b[1] - a[1]).slice(0, 4);
    const s = streaks(year.map((r) => dayOf(new Date(r.day))));
    const total = year.reduce((n, r) => n + r.output, 0);
    const badges = [
      ['🐣', 'First chat', history.length >= 1], ['💬', '25 chats', history.length >= 25], ['🏛', '100 chats', history.length >= 100],
      ['🔥', '3 days running', s.best >= 3], ['⚡', '7 days running', s.best >= 7], ['🌋', '30 days running', s.best >= 30],
      ['🗺', '5 projects', new Set(history.map((i) => i.cwd)).size >= 5], ['📝', '1M tokens written', total >= 1e6], ['🗂', 'Organised: 3 groups', settings.groups.length >= 3],
      ['⭐', 'Starred a reply', (settings.stars || []).length >= 1], ['🧠', 'Made a saved prompt', settings.prompts.length >= 1], ['🦉', 'Night owl', history.some((i) => new Date(i.updated).getHours() < 4)],
    ];
    const stat = (big, label) => h('div', { class: 'stat' }, h('b', {}, big), h('small', {}, label));
    return h('section', {},
      h('h3', {}, 'Your week'),
      h('div', { class: 'stats' }, stat(recent.length, 'chats'), stat(Object.keys(projects).length, 'projects'), stat(tokens > 1000 ? `${Math.round(tokens / 1000)}k` : tokens, 'tokens written'), stat(`${s.now}🔥`, `day streak (best ${s.best})`)),
      top.length ? h('p', { class: 'dim' }, `Busiest: ${top.map(([c, n]) => `${shortPath(c)} (${n})`).join(', ')}`) : '',
      h('h3', {}, `Badges (${badges.filter((b) => b[2]).length} of ${badges.length})`),
      h('div', { class: 'badges' }, badges.map(([icon, name, got]) => h('div', { class: got ? 'badge got' : 'badge' }, h('span', {}, icon), h('small', {}, name)))));
  }

  // ---------- settings ----------
  function rows(s, ctx, row, redraw) {
    const save = (patch) => ctx.save(patch).then(redraw);
    const toggle = (key) => h('input', { type: 'checkbox', checked: s[key], onchange: (e) => save({ [key]: e.target.checked }) });
    const select = (value, options, onchange) => h('select', { onchange: (e) => onchange(e.target.value) }, options.map(([v, t]) => h('option', { value: v, selected: String(value) === String(v) }, t)));
    const same = (t) => THEMES[t].theme === s.theme && JSON.stringify(THEMES[t].colors || []) === JSON.stringify(s.colors || []);
    const picker = h('div', { class: 'swatches' }, ['Background', 'Sidebar', 'Cards', 'Text'].map((label, i) => h('input', {
      type: 'color', title: label, value: s.colors?.[i] || (s.theme === 'light' ? ['#ffffff', '#f7f7f8', '#f5f5f7', '#17171a'] : ['#17171a', '#111113', '#1f1f23', '#ededf0'])[i],
      onchange: () => save({ colors: $$('input[type=color]', picker).map((x) => x.value) }),
    })));
    const font = (key, placeholder) => h('input', { type: 'text', value: s[key], placeholder, onchange: (e) => save({ [key]: e.target.value.trim() }) });
    return [
      row('Theme preset', 'Ready-made colours.', select(Object.keys(THEMES).find(same) || '', [['', 'Your own'], ...Object.keys(THEMES).map((t) => [t, t])], (t) => { if (THEMES[t]) save({ theme: THEMES[t].theme, colors: THEMES[t].colors || [] }); })),
      row('Your own colours', 'Background, sidebar, cards, text.', picker),
      row('Font', 'Any font installed on your computer. Empty is the default.', font('font', 'Inter')),
      row('Code font', 'Used for code and terminals.', font('monoFont', 'JetBrains Mono')),
      row('Text size', 'Makes the whole window bigger or smaller.', select(s.zoom, [[0.85, 'Small'], [0.92, 'Smaller'], [1, 'Normal'], [1.1, 'Larger'], [1.25, 'Large'], [1.4, 'Huge']], (v) => save({ zoom: Number(v) }))),
      row('Compact', 'Less space between things.', toggle('compact')),
      row('See-through window', 'Needs a compositor. Takes full effect after restarting Xenon.', select(s.opacity, [[100, 'Off'], [92, 'A little'], [82, 'Clear'], [68, 'Very clear']], (v) => save({ opacity: Number(v) }))),
      s.opacity < 100 ? row('Blur behind the window', 'KDE with XWayland or X11. Needs xorg-xprop; restart Xenon.', toggle('blur')) : null,
      row('Mascot outfit', 'Dress up Xen.', select(s.outfit, Object.keys(OUTFITS).map((o) => [o, o || 'None']), (v) => save({ outfit: v }))),
      row('Desktop pet', 'Xen hops in the corner of your screen while a task runs. Click to come back.', toggle('pet')),
      row('Sounds', 'A chime when a task finishes or needs you.', h('div', { class: 'form' }, toggle('sounds'), h('button', { onclick: () => sound('done') }, 'Play'))),
    ];
  }

  return { apply, sound, recap, rows, streaks, THEMES };
})();
