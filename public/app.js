// Learning Dashboard UI: hash-routed views (#overview, #track/<id>, #lesson/<id>/<file>, #record/<id>/<file>). Progress is stored in localStorage.
(() => {
  const $ = (s) => document.querySelector(s), main = $('#main'), nav = $('#nav'), crumbs = $('#crumbs'), q = $('#q');
  const KEY = 'learning-progress'; let tracks = [], done = new Set(JSON.parse(localStorage.getItem(KEY) || '[]'));
  const el = (tag, attrs = {}, ...kids) => { const n = document.createElement(tag); for (const k in attrs) k.startsWith('on') ? (n[k] = attrs[k]) : n.setAttribute(k, attrs[k]); n.append(...kids.filter((x) => x != null)); return n; };
  const save = () => localStorage.setItem(KEY, JSON.stringify([...done]));
  const toast = (msg, kind) => { const t = $('#toast'); t.textContent = msg; t.dataset.kind = kind || ''; t.hidden = false; clearTimeout(toast.h); toast.h = setTimeout(() => (t.hidden = true), 2500); };
  const pct = (t) => (t.lessons.length ? Math.round((t.lessons.filter((l) => done.has(`${t.id}/${l.file}`)).length / t.lessons.length) * 100) : 0);
  const empty = (msg) => el('p', { class: 'fam-empty' }, msg);

  function drawNav(cur) {
    nav.replaceChildren(el('div', { class: 'grp' }, 'Learning'), link('#overview', 'Overview', '', cur === 'overview'), el('div', { class: 'grp' }, 'Tracks'),
      ...(tracks.length ? tracks.map((t) => link(`#track/${t.id}`, t.title, `${pct(t)}%`, cur === `track/${t.id}`)) : [el('div', { class: 'grp' }, 'none found')]));
  }
  const link = (href, text, small, on) => { const a = el('a', { href }, el('span', {}, text), small ? el('small', {}, small) : null); if (on) a.setAttribute('aria-current', 'page'); return a; };
  const setCrumbs = (...parts) => crumbs.replaceChildren(...parts.flatMap((p, i) => [i ? ' / ' : '', i === parts.length - 1 ? el('b', {}, p[0]) : el('a', { href: p[1] }, p[0])]));

  const overview = () => {
    setCrumbs(['Overview']); const total = tracks.reduce((n, t) => n + t.lessons.length, 0), got = tracks.reduce((n, t) => n + t.lessons.filter((l) => done.has(`${t.id}/${l.file}`)).length, 0);
    main.replaceChildren(el('h2', {}, 'Overview'), el('p', { class: 'sub' }, 'Your tracks, lessons and progress. Progress is saved in this browser.'),
      el('div', { class: 'cards' }, stat(tracks.length, 'Tracks'), stat(`${got}/${total}`, 'Lessons completed'), stat(tracks.reduce((n, t) => n + t.records.length, 0), 'Learning records')),
      tracks.length ? el('div', { class: 'cards' }, ...tracks.map((t) => el('a', { class: 'card', href: `#track/${t.id}`, style: 'color:inherit;text-decoration:none' }, el('div', { class: 'n' }, t.title), el('div', { class: 'l' }, `${t.lessons.length} lessons · ${pct(t)}% done`), el('div', { class: 'bar' }, el('i', { style: `width:${pct(t)}%` }))))) : empty('No tracks found. Set LEARNING_DIR to a folder whose sub-folders contain MISSION.md.'));
  };
  const stat = (n, l) => el('div', { class: 'card' }, el('div', { class: 'n' }, String(n)), el('div', { class: 'l' }, l));

  const trackView = (t) => {
    setCrumbs(['Overview', '#overview'], [t.title]); const f = q.value.trim().toLowerCase(), ls = t.lessons.filter((l) => l.title.toLowerCase().includes(f));
    main.replaceChildren(el('h2', {}, t.title), el('p', { class: 'sub' }, `${pct(t)}% complete`), el('div', { class: 'bar', style: 'margin:0 0 16px' }, el('i', { style: `width:${pct(t)}%` })),
      el('h3', {}, 'Mission'), el('pre', { class: 'mission' }, t.mission), el('h3', {}, 'Lessons'),
      ls.length ? el('table', {}, el('thead', {}, el('tr', {}, ...['Done', 'Lesson'].map((h) => el('th', {}, h)))), el('tbody', {}, ...ls.map((l) => {
        const id = `${t.id}/${l.file}`, cb = el('input', { type: 'checkbox', 'aria-label': `Mark "${l.title}" complete`, onchange: () => { cb.checked ? done.add(id) : done.delete(id); save(); drawNav(`track/${t.id}`); toast(cb.checked ? 'Marked complete' : 'Marked incomplete', 'ok'); } });
        cb.checked = done.has(id); return el('tr', {}, el('td', {}, cb), el('td', {}, el('a', { href: `#lesson/${t.id}/${l.file}` }, l.title)));
      }))) : empty(t.lessons.length ? 'No lessons match the filter.' : 'This track has no lessons yet.'),
      el('h3', {}, 'Learning records'), t.records.length ? el('table', {}, el('tbody', {}, ...t.records.map((r) => el('tr', {}, el('td', {}, el('a', { href: `#record/${t.id}/${r.file}` }, r.title)))))) : empty('No learning records yet.'));
  };

  async function fileView(kind, t, file) {
    const item = (kind === 'lesson' ? t.lessons : t.records).find((x) => x.file === file); if (!item) return missing();
    const dir = kind === 'lesson' ? 'lessons' : 'learning-records', url = `/api/file/${t.id}/${dir}/${file}?t=${document.documentElement.classList.contains('dark') ? 'dark' : 'light'}`; setCrumbs(['Overview', '#overview'], [t.title, `#track/${t.id}`], [item.title]);
    if (kind === 'lesson') { const id = `${t.id}/${file}`; main.replaceChildren(el('h2', {}, item.title), el('div', { class: 'toolbar' }, el('button', { class: 'primary', onclick: (e) => { done.add(id); save(); e.target.textContent = 'Completed ✓'; toast('Lesson marked complete', 'ok'); drawNav(`track/${t.id}`); } }, done.has(id) ? 'Completed ✓' : 'Mark complete')), el('iframe', { src: url, title: item.title, sandbox: 'allow-scripts' })); return; }
    main.replaceChildren(el('h2', {}, item.title), el('p', { class: 'fam-skeleton', style: 'width:60%' }));
    try { const r = await fetch(url); if (!r.ok) throw new Error(r.status); main.replaceChildren(el('h2', {}, item.title), el('pre', { class: 'mission' }, await r.text())); } catch (e) { main.replaceChildren(el('h2', {}, item.title), el('p', { class: 'fam-empty', role: 'alert' }, `Could not load record (${e.message}).`)); }
  }
  const missing = () => { setCrumbs(['Overview', '#overview'], ['Not found']); main.replaceChildren(el('h2', {}, 'Not found'), empty('That page does not exist.')); };

  function route() {
    document.body.classList.remove('nav-open'); $('#side-toggle').setAttribute('aria-expanded', 'false');
    const [kind, id, file] = location.hash.slice(1).split('/'), t = tracks.find((x) => x.id === id); drawNav(kind === 'track' ? `track/${id}` : kind === 'lesson' || kind === 'record' ? `track/${id}` : 'overview');
    if (!kind || kind === 'overview') overview(); else if (kind === 'track' && t) trackView(t); else if ((kind === 'lesson' || kind === 'record') && t) fileView(kind, t, file); else missing();
    document.title = `${crumbs.textContent.split(' / ').pop()} · Learning Dashboard`;
  }
  // Lesson frames are sandboxed (no storage, no popups), so interactive lessons talk to us via postMessage: they keep their own state
  // (quiz answers, checklists) in localStorage['learning-embed:<track>'], jump to sibling lessons and open links in a new tab.
  addEventListener('message', (e) => {
    const f = $('iframe'), d = e.data, [kind, id] = location.hash.slice(1).split('/'), t = tracks.find((x) => x.id === id);
    if (!f || e.source !== f.contentWindow || !d || d.embed !== 'learning' || kind !== 'lesson' || !t) return;
    const k = `learning-embed:${t.id}`, st = () => { try { return JSON.parse(localStorage.getItem(k)) || {}; } catch { return {}; } };
    if (d.type === 'hello') e.source.postMessage({ embed: 'learning', type: 'state', state: st() }, '*');
    else if (d.type === 'set' || d.type === 'del') { const s = st(); d.type === 'set' ? (s[String(d.k)] = String(d.v)) : delete s[String(d.k)]; localStorage.setItem(k, JSON.stringify(s)); }
    else if (d.type === 'go') { const l = t.lessons.find((x) => x.file.replace(/^\d+-|\.html$/g, '') === d.section); if (l) location.hash = `#lesson/${t.id}/${l.file}`; }
    else if (d.type === 'open' && /^(https?:\/\/|\/code\/)/.test(d.url) && new URL(d.url, location.href).protocol.startsWith('http')) open(d.url, '_blank', 'noopener');
  });
  $('#side-toggle').onclick = () => { const on = document.body.classList.toggle('nav-open'); $('#side-toggle').setAttribute('aria-expanded', String(on)); };
  q.addEventListener('input', () => { if (location.hash.startsWith('#track/')) route(); });
  addEventListener('hashchange', route);
  new MutationObserver(() => { const f = $('iframe'); if (f) { const u = new URL(f.src); u.searchParams.set('t', document.documentElement.classList.contains('dark') ? 'dark' : 'light'); f.src = u.href; } }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  main.replaceChildren(el('p', { class: 'fam-skeleton', style: 'width:40%' }));
  fetch('/api/tracks').then((r) => r.json()).then((d) => { tracks = d; route(); }).catch(() => { main.replaceChildren(el('p', { class: 'fam-empty', role: 'alert' }, 'Could not load tracks. Is the server running (npm start)?')); });
})();
