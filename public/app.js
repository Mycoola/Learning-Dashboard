// Learning Dashboard UI: hash-routed views (#overview, #track/<id>, #lesson/<id>/<file>, #record/<id>/<file>). Progress is stored in localStorage.
(() => {
  const $ = (s) => document.querySelector(s), main = $('#main'), nav = $('#nav'), crumbs = $('#crumbs'), q = $('#q');
  const KEY = 'learning-progress'; let tracks = [], done = new Set(JSON.parse(localStorage.getItem(KEY) || '[]'));
  const el = (tag, attrs = {}, ...kids) => { const n = document.createElement(tag); for (const k in attrs) k.startsWith('on') ? (n[k] = attrs[k]) : n.setAttribute(k, attrs[k]); n.append(...kids.filter((x) => x != null)); return n; };
  const save = () => localStorage.setItem(KEY, JSON.stringify([...done]));
  // Career integration: lesson completion is also logged (append-only) so it can count toward skills. Best effort; progress above stays authoritative for the UI.
  const report = (t, lesson, on) => fetch('/api/career/evidence', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: on ? 'lesson_completed' : 'lesson_uncompleted', ref: { track: t.id, lesson } }) }).catch(() => {});
  const toast = (msg, kind) => { const t = $('#toast'); t.textContent = msg; t.dataset.kind = kind || ''; t.hidden = false; clearTimeout(toast.h); toast.h = setTimeout(() => (t.hidden = true), 2500); };
  const pct = (t) => (t.lessons.length ? Math.round((t.lessons.filter((l) => done.has(`${t.id}/${l.file}`)).length / t.lessons.length) * 100) : 0);
  const empty = (msg) => el('p', { class: 'fam-empty' }, msg);

  // Interactive (embed) tracks keep their own lesson state in localStorage['learning-embed:<track>']; the QA portal stores its section-complete flags
  // in 'qaPortal.v1'.sec. Lesson completion stays single-sourced in `done`: these helpers mirror it both ways so the lesson's own progress bar agrees.
  const secId = (file) => file.replace(/^\d+-|\.html$/g, ''), embedKey = (t) => `learning-embed:${t.id}`;
  const embedState = (t) => { try { return JSON.parse(localStorage.getItem(embedKey(t))) || {}; } catch { return {}; } };
  const portalOf = (st) => { try { const p = JSON.parse(st['qaPortal.v1']); if (p && p.sec && p.ck && p.quiz) return p; } catch { /* fall through */ } return { sec: {}, ck: {}, quiz: {}, best: 0 }; };
  const pushSec = (t, file, on) => { if (!t.embed) return; const st = embedState(t), p = portalOf(st); on ? (p.sec[secId(file)] = 1) : delete p.sec[secId(file)]; st['qaPortal.v1'] = JSON.stringify(p); localStorage.setItem(embedKey(t), JSON.stringify(st)); };
  const pullSec = (t, file) => { const id = `${t.id}/${file}`, on = !!portalOf(embedState(t)).sec[secId(file)]; if (on === done.has(id)) return; on ? done.add(id) : done.delete(id); save(); report(t, file, on); drawNav(`track/${t.id}`); };
  const groupRows = (t, ls) => (t.groups ? t.groups.flatMap(([name, files]) => { const g = ls.filter((l) => files.includes(l.file)); return g.length ? [{ group: name }, ...g] : []; }) : ls);
  const textIdx = (t) => t.idx || (t.idx = Promise.all(t.lessons.map(async (l) => { const d = new DOMParser().parseFromString(await (await fetch(`/api/file/${t.id}/lessons/${l.file}`)).text(), 'text/html'), k = d.querySelector('[data-kw]'); return [l.file, ((k ? k.dataset.kw + ' ' : '') + d.body.textContent).replace(/\s+/g, ' ').toLowerCase()]; })).then(Object.fromEntries));
  const resetTrack = (t) => { if (!confirm(`Reset all progress in "${t.title}" (lessons, quizzes, checklists)? Other tracks are unaffected.`)) return; localStorage.removeItem(embedKey(t)); t.lessons.forEach((l) => done.delete(`${t.id}/${l.file}`)); save(); route(); toast('Track progress reset'); };
  const exportTrack = (t) => { const blob = new Blob([JSON.stringify({ app: 'learning-dashboard', track: t.id, exportedAt: new Date().toISOString(), completed: t.lessons.map((l) => l.file).filter((f) => done.has(`${t.id}/${f}`)), lessonState: embedState(t) }, null, 2)], { type: 'application/json' }), a = el('a', { href: URL.createObjectURL(blob), download: `${t.id}-progress.json` }); a.click(); URL.revokeObjectURL(a.href); };
  // Import is merge-only: it adds progress the browser does not have yet and never overwrites or removes what it does (existing answers win, best score is the max).
  // Accepts the old portal's "portal-progress.json" ({app:'qa-dashboard-portal', progress}) and this dashboard's own export.
  const okPortal = (p) => p && typeof p === 'object' && ['sec', 'ck', 'quiz'].every((k) => p[k] && typeof p[k] === 'object');
  const mergePortal = (a, b) => ({ sec: { ...b.sec, ...a.sec }, ck: Object.fromEntries([...new Set([...Object.keys(a.ck), ...Object.keys(b.ck)])].map((k) => [k, !!(a.ck[k] || b.ck[k])])), quiz: { ...b.quiz, ...a.quiz }, best: Math.max(a.best || 0, b.best || 0) });
  const importTrack = (t, text) => {
    let d; try { d = JSON.parse(text); } catch { return toast('Not a JSON progress file', 'error'); }
    let inc = null, extra = {};
    if (d && d.app === 'qa-dashboard-portal' && okPortal(d.progress)) inc = d.progress;
    else if (d && d.app === 'learning-dashboard' && d.track === t.id && d.lessonState && typeof d.lessonState === 'object') { inc = portalOf(d.lessonState); extra = d.lessonState; }
    if (!inc || !okPortal(inc)) return toast('Unrecognised progress file for this track', 'error');
    const st = embedState(t); for (const k in extra) if (k !== 'qaPortal.v1' && !(k in st)) st[k] = extra[k]; // library ticks etc.: add missing keys only
    st['qaPortal.v1'] = JSON.stringify(mergePortal(portalOf(st), inc)); localStorage.setItem(embedKey(t), JSON.stringify(st));
    t.lessons.forEach((l) => pullSec(t, l.file)); route(); toast('Progress imported (merged, nothing overwritten)');
  };
  const pickImport = (t) => { const i = el('input', { type: 'file', accept: 'application/json,.json' }); i.onchange = async () => { if (i.files[0]) importTrack(t, await i.files[0].text()); }; i.click(); };

  function drawNav(cur) {
    nav.replaceChildren(el('div', { class: 'grp' }, 'Learning'), link('#overview', 'Overview', '', cur === 'overview'), link('#library', 'Learning Library', '', cur === 'library'), link('#career', 'Career', '', cur === 'career'), el('div', { class: 'grp' }, 'Tracks'),
      ...(tracks.length ? tracks.map((t) => link(`#track/${t.id}`, t.title, `${pct(t)}%`, cur === `track/${t.id}`)) : [el('div', { class: 'grp' }, 'none found')]));
  }
  const link = (href, text, small, on) => { const a = el('a', { href }, el('span', {}, text), small ? el('small', {}, small) : null); if (on) a.setAttribute('aria-current', 'page'); return a; };
  const setCrumbs = (...parts) => crumbs.replaceChildren(...parts.flatMap((p, i) => [i ? ' / ' : '', i === parts.length - 1 ? el('b', {}, p[0]) : el('a', { href: p[1] }, p[0])]));

  const overview = () => {
    setCrumbs(['Overview']); const total = tracks.reduce((n, t) => n + t.lessons.length, 0), got = tracks.reduce((n, t) => n + t.lessons.filter((l) => done.has(`${t.id}/${l.file}`)).length, 0);
    main.replaceChildren(el('h2', {}, 'Overview'), el('p', { class: 'sub' }, 'Your tracks, lessons and progress. Progress is saved in this browser.'),
      el('div', { class: 'cards' }, stat(tracks.length, 'Tracks'), stat(`${got}/${total}`, 'Lessons completed'), stat(tracks.reduce((n, t) => n + t.records.length, 0), 'Learning records')),
      tracks.length ? el('div', { class: 'cards' }, ...tracks.map((t) => el('a', { class: 'card', href: `#track/${t.id}`, style: 'color:inherit;text-decoration:none' }, el('div', { class: 'n' }, t.title), el('div', { class: 'l' }, `${t.lessons.length} lessons · ${pct(t)}% done`), el('div', { class: 'bar' }, el('i', { style: `width:${pct(t)}%` }))))) : empty('No tracks found. Set LEARNING_DIR to a folder whose sub-folders contain MISSION.md.'));
    fetch('/api/library/summary').then((r) => r.json()).then((sm) => { // library totals count unique resources (server-stored progress), not source references
      const box = el('div', { id: 'overview-library' }, el('h3', {}, el('a', { href: '#library' }, 'Learning Library')), el('div', { class: 'cards' }, stat(sm.total, 'Unique resources'), stat(sm.reading, 'In progress'), stat(sm.completed, 'Completed'), stat(sm.on_hold, 'On hold')));
      if (location.hash === '' || location.hash === '#overview') main.append(box);
    }).catch(() => {});
  };
  const stat = (n, l) => el('div', { class: 'card' }, el('div', { class: 'n' }, String(n)), el('div', { class: 'l' }, l));

  const trackView = (t) => {
    setCrumbs(['Overview', '#overview'], [t.title]); const f = q.value.trim().toLowerCase(), ix = t.embed && f && t.idx && t.idx.done, ls = t.lessons.filter((l) => l.title.toLowerCase().includes(f) || (ix && ix[l.file] && ix[l.file].includes(f)));
    if (t.embed && f && !t.idx) textIdx(t).then((o) => { t.idx.done = o; if (location.hash === `#track/${t.id}`) route(); }).catch(() => {});
    main.replaceChildren(el('h2', {}, t.title), el('p', { class: 'sub' }, `${pct(t)}% complete`), el('div', { class: 'bar', style: 'margin:0 0 16px' }, el('i', { style: `width:${pct(t)}%` })),
      el('h3', {}, 'Mission'), el('pre', { class: 'mission' }, t.mission), el('h3', {}, 'Lessons'),
      t.embed ? el('div', { class: 'toolbar' }, el('button', { onclick: () => exportTrack(t) }, 'Export progress'), el('button', { onclick: () => pickImport(t) }, 'Import progress'), el('button', { onclick: () => resetTrack(t) }, 'Reset progress')) : null,
      ls.length ? el('table', {}, el('thead', {}, el('tr', {}, ...['Done', 'Lesson'].map((h) => el('th', {}, h)))), el('tbody', {}, ...groupRows(t, ls).map((l) => {
        if (l.group) return el('tr', {}, el('th', { colspan: '2', scope: 'colgroup' }, l.group));
        const id = `${t.id}/${l.file}`, cb = el('input', { type: 'checkbox', 'aria-label': `Mark "${l.title}" complete`, onchange: () => { cb.checked ? done.add(id) : done.delete(id); save(); report(t, l.file, cb.checked); pushSec(t, l.file, cb.checked); drawNav(`track/${t.id}`); toast(cb.checked ? 'Marked complete' : 'Marked incomplete', 'ok'); } });
        cb.checked = done.has(id); return el('tr', {}, el('td', {}, cb), el('td', {}, el('a', { href: `#lesson/${t.id}/${l.file}` }, l.title)));
      }))) : empty(t.lessons.length ? 'No lessons match the filter.' : 'This track has no lessons yet.'),
      el('h3', {}, 'Learning records'), t.records.length ? el('table', {}, el('tbody', {}, ...t.records.map((r) => el('tr', {}, el('td', {}, el('a', { href: `#record/${t.id}/${r.file}` }, r.title)))))) : empty('No learning records yet.'));
  };

  async function fileView(kind, t, file) {
    const item = (kind === 'lesson' ? t.lessons : t.records).find((x) => x.file === file); if (!item) return missing();
    const dir = kind === 'lesson' ? 'lessons' : 'learning-records', url = `/api/file/${t.id}/${dir}/${file}?t=${document.documentElement.classList.contains('dark') ? 'dark' : 'light'}`; setCrumbs(['Overview', '#overview'], [t.title, `#track/${t.id}`], [item.title]);
    if (kind === 'lesson') { const id = `${t.id}/${file}`; main.replaceChildren(el('h2', {}, item.title), el('div', { class: 'toolbar' }, el('button', { class: 'primary', onclick: (e) => { done.add(id); save(); report(t, file, true); pushSec(t, file, true); e.target.textContent = 'Completed ✓'; toast('Lesson marked complete', 'ok'); drawNav(`track/${t.id}`); } }, done.has(id) ? 'Completed ✓' : 'Mark complete')), el('iframe', { src: url, title: item.title, sandbox: 'allow-scripts' })); return; }
    main.replaceChildren(el('h2', {}, item.title), el('p', { class: 'fam-skeleton', style: 'width:60%' }));
    try { const r = await fetch(url); if (!r.ok) throw new Error(r.status); main.replaceChildren(el('h2', {}, item.title), el('pre', { class: 'mission' }, await r.text())); } catch (e) { main.replaceChildren(el('h2', {}, item.title), el('p', { class: 'fam-empty', role: 'alert' }, `Could not load record (${e.message}).`)); }
  }
  const missing = () => { setCrumbs(['Overview', '#overview'], ['Not found']); main.replaceChildren(el('h2', {}, 'Not found'), empty('That page does not exist.')); };

  function route() {
    document.body.classList.remove('nav-open'); $('#side-toggle').setAttribute('aria-expanded', 'false');
    const [kind, id, file] = location.hash.slice(1).split('/'), t = tracks.find((x) => x.id === id); drawNav(kind === 'career' || kind === 'library' ? kind : kind === 'library-review' ? 'library' : kind === 'track' ? `track/${id}` : kind === 'lesson' || kind === 'record' ? `track/${id}` : 'overview');
    if (kind === 'career') window.CareerView({ main, el, setCrumbs, toast, skillId: id }).then(() => { document.title = 'Career · Learning Dashboard'; });
    else if (kind === 'library-review') window.LibraryView({ main, el, setCrumbs, toast, review: true }).then(() => { document.title = 'Review queue · Learning Dashboard'; });
    else if (kind === 'library') window.LibraryView({ main, el, setCrumbs, toast, bookId: id }).then(() => { document.title = 'Learning Library · Learning Dashboard'; });
    else if (!kind || kind === 'overview') overview(); else if (kind === 'track' && t) trackView(t); else if ((kind === 'lesson' || kind === 'record') && t) fileView(kind, t, file); else missing();
    document.title = `${crumbs.textContent.split(' / ').pop()} · Learning Dashboard`;
  }
  // Lesson frames are sandboxed (no storage, no popups), so interactive lessons talk to us via postMessage: they keep their own state
  // (quiz answers, checklists) in localStorage['learning-embed:<track>'], jump to sibling lessons and open links in a new tab.
  addEventListener('message', (e) => {
    const f = $('iframe'), d = e.data, [kind, id] = location.hash.slice(1).split('/'), t = tracks.find((x) => x.id === id);
    if (!f || e.source !== f.contentWindow || !d || d.embed !== 'learning' || kind !== 'lesson' || !t) return;
    const k = `learning-embed:${t.id}`, st = () => { try { return JSON.parse(localStorage.getItem(k)) || {}; } catch { return {}; } };
    const cur = id && location.hash.split('/')[2];
    if (d.type === 'hello') { pushSec(t, cur, done.has(`${t.id}/${cur}`)); e.source.postMessage({ embed: 'learning', type: 'state', state: st() }, '*'); }
    else if (d.type === 'set' || d.type === 'del') { const s = st(); d.type === 'set' ? (s[String(d.k)] = String(d.v)) : delete s[String(d.k)]; localStorage.setItem(k, JSON.stringify(s)); if (d.k === 'qaPortal.v1') pullSec(t, cur); }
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
