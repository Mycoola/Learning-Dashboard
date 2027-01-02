// Learning Dashboard UI: hash-routed views (#overview, #feeds/<view>/<arg>, #track/<id>, #lesson/<id>/<file>, #record/<id>/<file>). Lesson progress is stored by the server (learning/progress/lessons.json); localStorage is a cache plus the source of the one-time migration.
(() => {
  const $ = (s) => document.querySelector(s), main = $('#main'), nav = $('#nav'), crumbs = $('#crumbs'), q = $('#q');
  const KEY = 'learning-progress'; let tracks = [], done = new Set(JSON.parse(localStorage.getItem(KEY) || '[]'));
  const el = (tag, attrs = {}, ...kids) => { const n = document.createElement(tag); for (const k in attrs) k.startsWith('on') ? (n[k] = attrs[k]) : n.setAttribute(k, attrs[k]); n.append(...kids.filter((x) => x != null)); return n; };
  const save = () => localStorage.setItem(KEY, JSON.stringify([...done])); // browser cache only
  const jpost = async (u, b) => { const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`); return j; };
  let lesson = { history: [], migratedAt: null, online: false, pending: 0 }; // repository state; pending = browser-only items not yet migrated
  // Mark one lesson. The repository write is the real save: if it fails the change is undone and the user is told (never a fake "saved").
  const setDone = (id, on) => { on ? done.add(id) : done.delete(id); save(); return jpost('/api/progress/lessons/toggle', { id, on }).then((r) => { if (r.changed) lesson.history.unshift({ id, on, at: new Date().toISOString() }); }).catch((e) => { on ? done.delete(id) : done.add(id); save(); toast(`Progress was NOT saved: ${e.message}`, 'error'); route(); }); };
  let embedWarned = false; const embedPost = (track, type, k, v) => jpost('/api/progress/lessons/embed', { track, type, k, v }).catch((e) => { if (!embedWarned) { embedWarned = true; toast(`Lesson state was NOT saved to the repository: ${e.message}`, 'error'); } });
  const embedKeys = () => Object.keys(localStorage).filter((k) => k.startsWith('learning-embed:'));
  const browserData = () => ({ done: [...done], embed: Object.fromEntries(embedKeys().map((k) => { try { return [k.slice(15), JSON.parse(localStorage.getItem(k)) || {}]; } catch { return [k.slice(15), {}]; } })) });
  // Startup sync. Once migrated, the repository wins and refreshes the browser cache. Before that the browser copy is kept and merged in memory, and a banner offers the one-time migration.
  const hydrate = async () => {
    let s; try { const r = await fetch('/api/progress/lessons'); if (!r.ok) throw new Error(r.status); s = await r.json(); } catch { toast('Progress service unavailable: changes will not be saved to the repository', 'error'); return; }
    lesson = { ...lesson, history: s.history, migratedAt: s.migratedAt, online: true };
    const server = Object.keys(s.done);
    if (s.migratedAt) { done = new Set(server); save(); for (const [t, st] of Object.entries(s.embed)) { const k = `learning-embed:${t}`; let cur = {}; try { cur = JSON.parse(localStorage.getItem(k)) || {}; } catch { /* replace broken cache */ } localStorage.setItem(k, JSON.stringify({ ...cur, ...st })); } return; }
    const b = browserData(); lesson.pending = b.done.filter((id) => !(id in s.done)).length + Object.entries(b.embed).reduce((n, [t, st]) => n + Object.keys(st).filter((k) => !((s.embed[t] || {})[k] === st[k])).length, 0);
    for (const id of server) done.add(id);
  };
  const migrate = async () => {
    const b = browserData();
    try {
      const r = await jpost('/api/progress/lessons/migrate', b), v = await (await fetch('/api/progress/lessons')).json();
      const missing = b.done.filter((id) => /^[\w.-]+\/[\w.-]+$/.test(id) && !(id in v.done));
      if (missing.length || !v.migratedAt) throw new Error(`verification failed: ${missing.length} lesson(s) not found in the repository copy`);
      lesson.migratedAt = v.migratedAt; lesson.pending = 0; lesson.history = v.history; done = new Set(Object.keys(v.done)); save(); // browser data is kept as a backup; it is never deleted
      toast(`Saved to the repository: ${r.addedLessons} lesson(s), ${r.addedEmbedKeys + r.mergedPortal} interactive state item(s)`, 'ok'); route();
    } catch (e) { toast(`Migration failed, nothing was changed in your browser: ${e.message}`, 'error'); }
  };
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
  const pushSec = (t, file, on) => { if (!t.embed) return; const st = embedState(t), p = portalOf(st); on ? (p.sec[secId(file)] = 1) : delete p.sec[secId(file)]; st['qaPortal.v1'] = JSON.stringify(p); localStorage.setItem(embedKey(t), JSON.stringify(st)); embedPost(t.id, 'set', 'qaPortal.v1', st['qaPortal.v1']); };
  const pullSec = (t, file) => { const id = `${t.id}/${file}`, on = !!portalOf(embedState(t)).sec[secId(file)]; if (on === done.has(id)) return; setDone(id, on); report(t, file, on); drawNav(`track/${t.id}`); };
  const groupRows = (t, ls) => (t.groups ? t.groups.flatMap(([name, files]) => { const g = ls.filter((l) => files.includes(l.file)); return g.length ? [{ group: name }, ...g] : []; }) : ls);
  const textIdx = (t) => t.idx || (t.idx = Promise.all(t.lessons.map(async (l) => { const d = new DOMParser().parseFromString(await (await fetch(`/api/file/${t.id}/lessons/${l.file}`)).text(), 'text/html'), k = d.querySelector('[data-kw]'); return [l.file, ((k ? k.dataset.kw + ' ' : '') + d.body.textContent).replace(/\s+/g, ' ').toLowerCase()]; })).then(Object.fromEntries));
  const resetTrack = (t) => { if (!confirm(`Reset all progress in "${t.title}" (lessons, quizzes, checklists)? Other tracks are unaffected.`)) return; Object.keys(embedState(t)).forEach((k) => embedPost(t.id, 'del', k)); localStorage.removeItem(embedKey(t)); t.lessons.forEach((l) => setDone(`${t.id}/${l.file}`, false)); route(); toast('Track progress reset'); };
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
    st['qaPortal.v1'] = JSON.stringify(mergePortal(portalOf(st), inc)); localStorage.setItem(embedKey(t), JSON.stringify(st)); Object.entries(st).forEach(([k, v]) => embedPost(t.id, 'set', k, v));
    t.lessons.forEach((l) => pullSec(t, l.file)); route(); toast('Progress imported (merged, nothing overwritten)');
  };
  const pickImport = (t) => { const i = el('input', { type: 'file', accept: 'application/json,.json' }); i.onchange = async () => { if (i.files[0]) importTrack(t, await i.files[0].text()); }; i.click(); };

  function drawNav(cur) {
    nav.replaceChildren(el('div', { class: 'grp' }, 'Learning'), link('#overview', 'Overview', '', cur === 'overview'), link('#library', 'Learning Library', '', cur === 'library'), link('#feeds', 'Feeds', '', cur === 'feeds'), link('#career', 'Career', '', cur === 'career'), el('div', { class: 'grp' }, 'Tracks'),
      ...(tracks.length ? tracks.map((t) => link(`#track/${t.id}`, t.title, `${pct(t)}%`, cur === `track/${t.id}`)) : [el('div', { class: 'grp' }, 'none found')]));
  }
  const link = (href, text, small, on) => { const a = el('a', { href }, el('span', {}, text), small ? el('small', {}, small) : null); if (on) a.setAttribute('aria-current', 'page'); return a; };
  const setCrumbs = (...parts) => crumbs.replaceChildren(...parts.flatMap((p, i) => [i ? ' / ' : '', i === parts.length - 1 ? el('b', {}, p[0]) : el('a', { href: p[1] }, p[0])]));

  const when = (iso) => { const m = Math.round((Date.now() - new Date(iso)) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(iso).toLocaleDateString(); };
  const lessonOf = (id) => { const [tid, ...f] = id.split('/'), t = tracks.find((x) => x.id === tid), file = f.join('/'); return t ? { t, l: t.lessons.find((x) => x.file === file) } : null; };
  const nextLesson = () => { // continue where the latest completion happened; otherwise the first track with work left
    for (const h of lesson.history) { if (!h.on) continue; const r = lessonOf(h.id); const n = r && r.t.lessons.find((l) => !done.has(`${r.t.id}/${l.file}`)); if (n) return { t: r.t, l: n }; }
    for (const t of tracks) { const n = t.lessons.find((l) => !done.has(`${t.id}/${l.file}`)); if (n) return { t, l: n }; }
    return null;
  };
  const overview = () => {
    setCrumbs(['Overview']); const total = tracks.reduce((n, t) => n + t.lessons.length, 0), got = tracks.reduce((n, t) => n + t.lessons.filter((l) => done.has(`${t.id}/${l.file}`)).length, 0);
    const started = tracks.filter((t) => { const c = t.lessons.filter((l) => done.has(`${t.id}/${l.file}`)).length; return c > 0 && c < t.lessons.length; }).length, nx = nextLesson();
    const banner = lesson.online && !lesson.migratedAt && lesson.pending ? el('div', { class: 'notice', role: 'region', 'aria-label': 'Save browser progress' }, el('b', {}, 'Your progress is still only in this browser. '), `${lesson.pending} item(s) can be saved to the repository (learning/progress/lessons.json). Nothing in your browser is deleted; a backup of the repository file is made first.`, ' ', el('button', { class: 'primary', onclick: migrate }, 'Save browser progress to the repository')) : !lesson.online ? el('div', { class: 'notice', role: 'alert' }, 'The progress service is unavailable, so changes cannot be saved to the repository. Start the dashboard with npm start.') : null;
    const lib = el('section', { id: 'overview-library', 'aria-label': 'Reading library' }, el('h3', {}, el('a', { href: '#library' }, 'Reading library')), el('p', { class: 'fam-skeleton', style: 'width:40%' }));
    main.replaceChildren(...[el('h2', {}, 'Overview'), el('p', { class: 'sub' }, 'Lesson completion and book reading are tracked separately. Both are stored in this repository (learning/progress/).'), banner,
      el('h3', {}, 'Lessons'), el('div', { class: 'cards' }, stat(tracks.length, 'Learning tracks'), stat(`${got} / ${total}`, 'Lessons completed'), stat(total ? `${Math.round((got / total) * 100)}%` : '–', 'Lesson completion'), stat(started, 'Tracks in progress'), stat(tracks.reduce((n, t) => n + t.records.length, 0), 'Learning records')),
      nx ? el('p', {}, el('a', { class: 'primary', href: `#lesson/${nx.t.id}/${nx.l.file}`, style: 'text-decoration:none;padding:6px 12px;border:1px solid var(--baseline);border-radius:8px;background:var(--surface-3);font-weight:600' }, 'Continue learning'), el('span', { class: 'sub', style: 'margin-left:10px' }, `${nx.t.title}: ${nx.l.title}`)) : null,
      tracks.length ? el('div', { class: 'cards' }, ...tracks.map((t) => el('a', { class: 'card', href: `#track/${t.id}`, style: 'color:inherit;text-decoration:none' }, el('div', { class: 'n' }, t.title), el('div', { class: 'l' }, `${t.lessons.filter((l) => done.has(`${t.id}/${l.file}`)).length} of ${t.lessons.length} lessons · ${pct(t)}%`), el('div', { class: 'bar' }, el('i', { style: `width:${pct(t)}%` }))))) : empty('No tracks found. Set LEARNING_DIR to a folder whose sub-folders contain MISSION.md.'), lib].filter(Boolean)); // absent optional parts are null: never hand null to replaceChildren (it prints "null")
    const acts = lesson.history.slice(0, 5).map((h) => { const r = lessonOf(h.id); return r && { at: h.at, node: el('li', {}, `${h.on ? 'Completed' : 'Unmarked'} `, el('a', { href: `#lesson/${r.t.id}/${r.l ? r.l.file : ''}` }, r.l ? r.l.title : h.id), ` · ${r.t.title} · ${when(h.at)}`) }; }).filter(Boolean);
    fetch('/api/library/summary').then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }).then((sm) => { // library totals count unique resources (server-stored progress), not source references
      if (location.hash !== '' && location.hash !== '#overview') return; const reading = sm.recent.filter((b) => b.status === 'reading');
      lib.replaceChildren(...[el('h3', {}, el('a', { href: '#library' }, 'Reading library')), el('div', { class: 'cards' }, stat(sm.total, 'Books & resources'), stat(sm.local, 'Available to read here'), stat(sm.reading, 'Currently reading'), stat(sm.completed, 'Books completed'), stat(sm.on_hold, 'On hold')),
        reading.length ? el('div', {}, el('h3', {}, 'Continue reading'), el('div', { class: 'cards' }, ...reading.map((b) => el('a', { class: 'card', href: b.availability === 'local' ? `#read/${b.id}` : `#library/${b.id}`, style: 'color:inherit;text-decoration:none' }, el('div', { class: 'n', style: 'font-size:var(--fs-md)' }, b.title), el('div', { class: 'l' }, `${b.percent}% read${b.availability === 'local' ? '' : ' · file missing'}`), el('div', { class: 'bar' }, el('i', { style: `width:${b.percent}%` })))))) : null,
        sm.recent.length ? el('p', { class: 'sub' }, 'Recently opened: ', ...sm.recent.flatMap((b, i) => [i ? ', ' : '', el('a', { href: `#library/${b.id}` }, b.title)])) : null].filter(Boolean));
      const all = [...acts.map((a) => a.node)]; main.append(el('section', { 'aria-label': 'Recent activity' }, el('h3', {}, 'Recent lesson activity'), all.length ? el('ul', { class: 'reader-list', style: 'display:block' }, ...all) : empty('No lesson activity yet.'), el('p', { class: 'sub' }, 'Go to: ', el('a', { href: '#library' }, 'Learning Library'), ' · ', el('a', { href: '#career' }, 'Career'), ' · ', el('a', { href: '#library' }, 'Books with notes and bookmarks'))));
    }).catch(() => { lib.replaceChildren(el('h3', {}, 'Reading library'), el('p', { class: 'fam-empty', role: 'alert' }, 'Library statistics could not be loaded.')); });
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
        const id = `${t.id}/${l.file}`, cb = el('input', { type: 'checkbox', 'aria-label': `Mark "${l.title}" complete`, onchange: () => { setDone(id, cb.checked); report(t, l.file, cb.checked); pushSec(t, l.file, cb.checked); drawNav(`track/${t.id}`); toast(cb.checked ? 'Marked complete' : 'Marked incomplete', 'ok'); } });
        cb.checked = done.has(id); return el('tr', {}, el('td', {}, cb), el('td', {}, el('a', { href: `#lesson/${t.id}/${l.file}` }, l.title)));
      }))) : empty(t.lessons.length ? 'No lessons match the filter.' : 'This track has no lessons yet.'),
      el('h3', {}, 'Learning records'), t.records.length ? el('table', {}, el('tbody', {}, ...t.records.map((r) => el('tr', {}, el('td', {}, el('a', { href: `#record/${t.id}/${r.file}` }, r.title)))))) : empty('No learning records yet.'));
  };

  async function fileView(kind, t, file) {
    const item = (kind === 'lesson' ? t.lessons : t.records).find((x) => x.file === file); if (!item) return missing();
    const dir = kind === 'lesson' ? 'lessons' : 'learning-records', url = `/api/file/${t.id}/${dir}/${file}?t=${document.documentElement.classList.contains('dark') ? 'dark' : 'light'}`; setCrumbs(['Overview', '#overview'], [t.title, `#track/${t.id}`], [item.title]);
    if (kind === 'lesson') { const id = `${t.id}/${file}`; main.replaceChildren(el('h2', {}, item.title), el('div', { class: 'toolbar' }, el('button', { class: 'primary', onclick: (e) => { setDone(id, true); report(t, file, true); pushSec(t, file, true); e.target.textContent = 'Completed ✓'; toast('Lesson marked complete', 'ok'); drawNav(`track/${t.id}`); } }, done.has(id) ? 'Completed ✓' : 'Mark complete')), el('iframe', { src: url, title: item.title, sandbox: 'allow-scripts' })); return; }
    main.replaceChildren(el('h2', {}, item.title), el('p', { class: 'fam-skeleton', style: 'width:60%' }));
    try { const r = await fetch(url); if (!r.ok) throw new Error(r.status); main.replaceChildren(el('h2', {}, item.title), el('pre', { class: 'mission' }, await r.text())); } catch (e) { main.replaceChildren(el('h2', {}, item.title), el('p', { class: 'fam-empty', role: 'alert' }, `Could not load record (${e.message}).`)); }
  }
  const missing = () => { setCrumbs(['Overview', '#overview'], ['Not found']); main.replaceChildren(el('h2', {}, 'Not found'), empty('That page does not exist.')); };

  function route() {
    main.classList.remove('reading', 'feeds'); document.body.classList.remove('nav-open'); $('#side-toggle').setAttribute('aria-expanded', 'false');
    const [kind, id, file] = location.hash.slice(1).split('/'), t = tracks.find((x) => x.id === id); drawNav(kind === 'career' || kind === 'library' || kind === 'feeds' ? kind : kind === 'read' ? 'library' : kind === 'library-review' ? 'library' : kind === 'track' ? `track/${id}` : kind === 'lesson' || kind === 'record' ? `track/${id}` : 'overview');
    if (kind === 'feeds') window.FeedsView({ main, el, setCrumbs, toast, view: id, arg: file }).then(() => { document.title = 'Feeds · Learning Dashboard'; });
    else if (kind === 'career') window.CareerView({ main, el, setCrumbs, toast, skillId: id }).then(() => { document.title = 'Career · Learning Dashboard'; });
    else if (kind === 'read') window.ReaderView({ main, el, setCrumbs, toast, bookId: id });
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
    else if (d.type === 'set' || d.type === 'del') { const s = st(); d.type === 'set' ? (s[String(d.k)] = String(d.v)) : delete s[String(d.k)]; localStorage.setItem(k, JSON.stringify(s)); embedPost(t.id, d.type, String(d.k), String(d.v)); if (d.k === 'qaPortal.v1') pullSec(t, cur); }
    else if (d.type === 'go') { const l = t.lessons.find((x) => x.file.replace(/^\d+-|\.html$/g, '') === d.section); if (l) location.hash = `#lesson/${t.id}/${l.file}`; }
    else if (d.type === 'open' && /^(https?:\/\/|\/code\/)/.test(d.url) && new URL(d.url, location.href).protocol.startsWith('http')) open(d.url, '_blank', 'noopener');
  });
  $('#side-toggle').onclick = () => { const on = document.body.classList.toggle('nav-open'); $('#side-toggle').setAttribute('aria-expanded', String(on)); };
  q.addEventListener('input', () => { if (location.hash.startsWith('#track/')) route(); });
  addEventListener('hashchange', route);
  new MutationObserver(() => { const f = $('iframe'); if (f) { const u = new URL(f.src); u.searchParams.set('t', document.documentElement.classList.contains('dark') ? 'dark' : 'light'); f.src = u.href; } }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  main.replaceChildren(el('p', { class: 'fam-skeleton', style: 'width:40%' }));
  Promise.all([fetch('/api/tracks').then((r) => r.json()), hydrate()]).then(([d]) => { tracks = d; route(); }).catch(() => { main.replaceChildren(el('p', { class: 'fam-empty', role: 'alert' }, 'Could not load tracks. Is the server running (npm start)?')); });
})();
