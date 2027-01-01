// Learning Library views: #library (browse), #library/<id> (detail), #library-review (ambiguous duplicate matches).
// The catalog is large, so the server filters/pages (GET /api/library?...) and details load on demand (GET /api/library/book/<id>).
// Progress is stored by the server in learning/progress/library.json (durable, revision-checked); nothing important lives in localStorage.
window.LibraryView = async ({ main, el, setCrumbs, toast, bookId, review }) => {
  const STATUS = { not_started: 'Not started', reading: 'Reading', completed: 'Completed', on_hold: 'On hold' };
  const AVAIL = { local: 'Available locally', external: 'External link', unavailable: 'Unavailable (link dead)', 'catalog-only': 'Catalog entry only' };
  const api = async (url, init) => { const r = await fetch(url, init && { ...init, headers: { 'content-type': 'application/json' }, body: JSON.stringify(init.body) }); let j = {}; try { j = await r.json(); } catch { /* non-JSON error body */ } if (!r.ok) throw new Error(j.error || r.status); return j; };
  const bar = (p) => el('div', { class: 'bar' }, el('i', { style: `width:${p}%` }));
  const failed = (title, retry) => { setCrumbs([title]); main.replaceChildren(el('h2', {}, title), el('p', { class: 'fam-empty', role: 'alert' }, `${title} could not be loaded.`), el('button', { onclick: retry }, 'Retry')); };
  const toLink = (href, text) => el('a', { href, target: '_blank', rel: 'noopener' }, text);

  // ---------- review queue (read-only) ----------
  if (review) {
    setCrumbs(['Overview', '#overview'], ['Learning Library', '#library'], ['Review queue']);
    let r; try { r = await api('/api/library/review'); } catch { return failed('Review queue', () => window.LibraryView({ main, el, setCrumbs, toast, review: true })); }
    return main.replaceChildren(el('h2', {}, 'Review queue'), el('p', { class: 'sub' }, `${r.counts.pending} ambiguous matches are kept as separate entries until decided. Decided so far: ${r.counts.merge} merged, ${r.counts.separate} kept separate. To decide one, set "decision" (merge or separate) on its item in learning/library/review-queue.json and run node scripts/import-github.mjs --apply (docs/LIBRARY.md).`),
      r.items.length ? el('div', { style: 'overflow-x:auto' }, el('table', {}, el('thead', {}, el('tr', {}, ...['Candidate', 'Existing record', 'Recommendation', 'Why'].map((h) => el('th', {}, h)))), el('tbody', {}, ...r.items.map((i) => el('tr', {}, el('td', {}, i.entryId ? el('a', { href: `#library/${i.entryId}` }, i.title) : i.title, el('div', { class: 'sub', style: 'margin:0' }, `${i.author || 'author unknown'} · ${(i.source || '').split('/').pop()}`)), el('td', {}, i.match ? el('a', { href: `#library/${i.match.id}` }, i.match.title) : '—', el('div', { class: 'sub', style: 'margin:0' }, i.match ? i.match.author || 'author unknown' : '')), el('td', {}, `${i.recommendation || 'undecided'}`, el('div', { class: 'sub', style: 'margin:0' }, `${i.confidence || 'no'} confidence`)), el('td', {}, i.explanation || ''))))))
        : el('p', { class: 'fam-empty' }, 'No ambiguous matches are waiting for review.'));
  }

  // ---------- detail ----------
  if (bookId) {
    let d; try { d = await api(`/api/library/book/${encodeURIComponent(bookId)}`); } catch (e) { setCrumbs(['Overview', '#overview'], ['Learning Library', '#library'], ['Not found']); return main.replaceChildren(el('h2', {}, 'Not found'), el('p', { class: e.message === 'unknown book' ? 'fam-empty' : 'fam-empty', role: 'alert' }, e.message === 'unknown book' ? 'No such book in the catalog.' : 'This entry could not be loaded.')); }
    const b = d.book; let rev = d.rev;
    setCrumbs(['Overview', '#overview'], ['Learning Library', '#library'], [b.title]);
    const pct = b.progress ? b.progress.percent : 0, p = b.progress || { status: 'not_started', currentPage: 0, totalPages: null, notes: '', bookmarks: [] };
    let marks = [...p.bookmarks];
    const status = el('select', { 'aria-label': 'Reading status' }, ...Object.entries(STATUS).map(([v, t]) => el('option', { value: v }, t))); status.value = p.status;
    const page = el('input', { type: 'number', min: '0', value: String(p.currentPage), 'aria-label': 'Current page' }), total = el('input', { type: 'number', min: '0', value: p.totalPages ?? '', placeholder: 'total', 'aria-label': 'Total pages' });
    const notes = el('textarea', { rows: '8', style: 'width:100%', 'aria-label': 'Personal notes' }); notes.value = p.notes;
    const markList = el('ul', {}), drawMarks = () => markList.replaceChildren(...marks.map((m, i) => el('li', {}, el('a', { href: `/library/file/${b.id}#page=${m.page}`, target: '_blank', rel: 'noopener' }, `p.${m.page}`), ` ${m.label} `, el('button', { onclick: () => { marks.splice(i, 1); drawMarks(); } }, 'Remove')))); drawMarks();
    const mp = el('input', { type: 'number', min: '0', placeholder: 'page', 'aria-label': 'Bookmark page' }), ml = el('input', { placeholder: 'label', 'aria-label': 'Bookmark label' });
    const save = async (quiet) => { try { const r = await api(`/api/library/progress/${b.id}`, { method: 'PUT', body: { rev, progress: { status: status.value, currentPage: page.value, totalPages: total.value || null, notes: notes.value, bookmarks: marks } } }); rev = r.rev; if (!quiet) toast('Saved', 'ok'); return true; } catch (e) { toast(e.message); return false; } };
    const open = async () => { if (status.value === 'not_started') status.value = 'reading'; if (await save(true)) window.open(`/library/file/${b.id}${+page.value ? `#page=${page.value}` : ''}`, '_blank', 'noopener'); };
    const link = (x) => el('a', { href: `#library/${x.id}` }, x.title);
    return main.replaceChildren(el('h2', {}, b.title), el('p', { class: 'sub' }, `${b.author || 'Author unknown'} · ${b.category} · ${(b.formats || []).join(', ') || 'online'} · ${pct}% read`), bar(pct),
      el('div', { class: 'toolbar', style: 'margin-top:12px' }, b.available ? el('button', { class: 'primary', onclick: open }, +p.currentPage ? `Resume (p.${p.currentPage})` : 'Open') : null,
        b.archiveUrl ? toLink(b.archiveUrl, 'Open archived copy') : null,
        b.url ? el('a', { class: b.available ? '' : 'primary', href: b.url, target: '_blank', rel: 'noopener', onclick: () => { if (!b.available && status.value === 'not_started') { status.value = 'reading'; save(true); } } }, b.availability === 'unavailable' ? 'Open link (last check: dead)' : 'Open link') : null,
        !b.available && (b.files || []).length ? el('span', { class: 'sub' }, `Local copy: place the file at learning/library/books/${b.files[0]}.`) : null, !b.available && !(b.files || []).length && b.hasBlobShas ? el('span', { class: 'sub' }, 'Have a legal copy? Put it in learning/library/books/ under any name; it is matched by content hash.') : null, !b.available && !b.url && !(b.files || []).length && !b.hasBlobShas ? el('span', { class: 'sub' }, 'Catalog entry only: no link or file recorded.') : null),
      d.duplicates.length ? el('p', { class: 'fam-empty', role: 'note' }, 'Possible duplicate under review of: ', ...d.duplicates.flatMap((x) => [link(x), ' ']), el('a', { href: '#library-review' }, '(review queue)')) : null,
      el('p', { class: 'sub' }, `${AVAIL[b.availability]}${b.language ? ` · language: ${b.language}` : ''} · ${b.type || 'book'}${b.linkStatus ? ` · link check: ${b.linkStatus}${b.linkClass ? ` (${b.linkClass})` : ''}` : ''}${(b.alsoIn || []).length ? ` · also in: ${b.alsoIn.join(', ')}` : ''}${b.edition ? ` · edition ${b.edition}` : ''}`),
      el('p', { class: 'sub' }, el('b', {}, 'Source: '), toLink(b.source.url, b.source.name), ` (${b.source.path})`, ...(b.alsoFrom || []).flatMap((x) => [', ', toLink(x.url, x.name)]), ' · ', el('b', {}, 'License: '), `${b.license.status}, ${b.license.redistributable ? 'redistributable' : 'not redistributable'}. ${b.license.note}${b.licenseReview ? ' (license review needed)' : ''}`),
      d.others.length ? el('p', { class: 'sub' }, el('b', {}, 'Other editions: '), ...d.others.flatMap((x) => [link(x), ' '])) : null,
      el('h3', {}, 'Progress'), el('div', { class: 'toolbar' }, status, 'page', page, 'of', total, p.lastOpenedAt ? el('span', { class: 'sub' }, `last opened ${new Date(p.lastOpenedAt).toLocaleString()}`) : null, p.completedAt ? el('span', { class: 'sub' }, `completed ${new Date(p.completedAt).toLocaleDateString()}`) : null),
      el('h3', {}, 'Bookmarks'), markList, el('div', { class: 'toolbar' }, mp, ml, el('button', { onclick: () => { if (mp.value === '') return; marks.push({ page: Number(mp.value), label: ml.value, at: new Date().toISOString() }); mp.value = ml.value = ''; drawMarks(); } }, 'Add bookmark')),
      el('h3', {}, 'Notes'), notes, el('div', { class: 'toolbar', style: 'margin-top:12px' }, el('button', { class: 'primary', onclick: () => save(false) }, 'Save progress')));
  }

  // ---------- list ----------
  setCrumbs(['Overview', '#overview'], ['Learning Library']);
  const f = { q: '', cat: '', st: '', src: '', type: '', av: '', lang: '', lic: false, dup: false }, PAGE = 100;
  let rows = [], matched = 0, facets = null, seq = 0;
  const box = el('div', {}), head = el('div', {}), tools = el('div', { class: 'toolbar' }), more = el('div', {});
  const qs = (offset) => { const p = new URLSearchParams({ offset, limit: PAGE }); for (const [k, v] of Object.entries(f)) if (v) p.set(k, v === true ? '1' : v); return p; };
  const drawRows = (loading) => {
    box.replaceChildren(el('p', { class: 'sub', 'aria-live': 'polite' }, loading ? 'Loading…' : `${matched} of ${head.total} resources`),
      rows.length ? el('div', { style: 'overflow-x:auto' }, el('table', {}, el('thead', {}, el('tr', {}, ...['Title', 'Category', 'Type', 'Access', 'Status', 'Progress'].map((h) => el('th', {}, h)))), el('tbody', {}, ...rows.map((b) => el('tr', {}, el('td', {}, el('a', { href: `#library/${b.id}` }, b.title), el('div', { class: 'sub', style: 'margin:0' }, b.author || '')), el('td', {}, b.category), el('td', {}, (b.type || 'book') + (b.language ? ` (${b.language})` : '')), el('td', {}, AVAIL[b.availability], b.possibleDuplicate ? ' · possible duplicate' : ''), el('td', {}, STATUS[b.status]), el('td', {}, `${b.percent}%`, bar(b.percent))))))) : loading ? null : el('p', { class: 'fam-empty' }, 'No resources match.'));
    more.replaceChildren(...(rows.length < matched && !loading ? [el('button', { onclick: () => load(false) }, `Show more (${matched - rows.length} left)`)] : []));
  };
  const load = async (reset) => {
    const my = ++seq; if (reset) rows = []; drawRows(true);
    try {
      const r = await api(`/api/library?${qs(reset ? 0 : rows.length)}`); if (my !== seq) return; // a newer request superseded this one
      head.total = r.total; matched = r.matched; rows = reset ? r.rows : [...rows, ...r.rows]; if (!facets) { facets = r.facets; first(r); } drawRows(false);
    } catch { if (my !== seq) return; box.replaceChildren(el('p', { class: 'fam-empty', role: 'alert' }, 'Library could not be loaded.'), el('button', { onclick: () => load(reset) }, 'Retry')); more.replaceChildren(); }
  };
  const sel = (label, key, opts) => el('select', { 'aria-label': label, onchange: (e) => { f[key] = e.target.value; load(true); } }, el('option', { value: '' }, label), ...opts.map(([v, t]) => el('option', { value: v }, t)));
  const n = (s, st) => st[s];
  const first = (r) => { // header, filters: built once from the first response (facets come from the server)
    const st = r.stats, pick = (a) => a.map(([v, c]) => [v, `${v} (${c})`]);
    const search = el('input', { type: 'search', placeholder: 'Search title, author, topic…', 'aria-label': 'Search library', oninput: (e) => { clearTimeout(search.h); search.h = setTimeout(() => { f.q = e.target.value; load(true); }, 200); } });
    const pickFile = el('input', { type: 'file', accept: 'application/json,.json', hidden: 'hidden', onchange: async (e) => { try { const x = await api('/api/library/import', { method: 'POST', body: JSON.parse(await e.target.files[0].text()) }); toast(`Imported: ${x.added} added, ${x.merged} merged, ${x.skipped} skipped`, 'ok'); location.reload(); } catch (err) { toast(err.message); } } });
    head.replaceChildren(el('div', { class: 'cards' }, ...[[st.total, 'Unique resources'], [n('reading', st), 'Reading'], [n('completed', st), 'Completed'], [n('on_hold', st), 'On hold'], [st.local, 'Available locally']].map(([v, l]) => el('div', { class: 'card' }, el('div', { class: 'n' }, String(v)), el('div', { class: 'l' }, l)))),
      r.recent.length ? el('div', {}, el('h3', {}, 'Recently accessed'), el('div', { class: 'cards' }, ...r.recent.map((b) => el('a', { class: 'card', href: `#library/${b.id}`, style: 'color:inherit;text-decoration:none' }, el('div', { class: 'n', style: 'font-size:var(--fs-md)' }, b.title), el('div', { class: 'l' }, `${STATUS[b.status]} · ${b.percent}%`), bar(b.percent))))) : null,
      el('details', {}, el('summary', {}, 'Resources by category'), el('p', { class: 'sub' }, [...r.facets.categories].sort((a, b) => b[1] - a[1]).map(([c, k]) => `${c} (${k})`).join(' · '))));
    tools.replaceChildren(search, sel('All categories', 'cat', pick(r.facets.categories)), sel('All statuses', 'st', Object.entries(STATUS)), sel('All sources', 'src', pick(r.facets.sources)), sel('All types', 'type', pick(r.facets.types)), sel('Any access', 'av', r.facets.availability.map(([v, c]) => [v, `${AVAIL[v]} (${c})`])), sel('All languages', 'lang', pick(r.facets.languages)),
      el('label', {}, el('input', { type: 'checkbox', onchange: (e) => { f.lic = e.target.checked; load(true); } }), ' License review'), el('label', {}, el('input', { type: 'checkbox', onchange: (e) => { f.dup = e.target.checked; load(true); } }), ' Possible duplicates'),
      el('a', { href: '/api/library/export', download: '' }, 'Export progress'), el('button', { onclick: () => pickFile.click() }, 'Import progress'), pickFile, el('a', { href: '#library-review' }, `Review queue (${r.reviewPending})`));
  };
  main.replaceChildren(el('h2', {}, 'Learning Library'), el('p', { class: 'sub' }, 'Catalog and reading progress are stored in this repository (learning/), not in the browser.'), head, tools, box, more);
  await load(true);
};
