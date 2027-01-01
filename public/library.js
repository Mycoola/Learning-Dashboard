// Learning Library view (#library, #library/<bookId>): browse the repo-backed catalog, open private local copies, track reading progress, notes and bookmarks.
// Progress is stored by the server in learning/progress/library.json (durable, revision-checked); nothing important lives in localStorage.
window.LibraryView = async ({ main, el, setCrumbs, toast, bookId }) => {
  const STATUS = { not_started: 'Not started', reading: 'Reading', completed: 'Completed', on_hold: 'On hold' };
  const api = async (url, init) => { const r = await fetch(url, init && { ...init, headers: { 'content-type': 'application/json' }, body: JSON.stringify(init.body) }); const j = await r.json(); if (!r.ok) throw new Error(j.error || r.status); return j; };
  let lib; try { lib = await api('/api/library'); } catch { setCrumbs(['Learning Library']); return main.replaceChildren(el('h2', {}, 'Learning Library'), el('p', { class: 'fam-empty', role: 'alert' }, 'Library could not be loaded.')); }
  const bar = (p) => el('div', { class: 'bar' }, el('i', { style: `width:${p}%` }));
  const pct = (b) => (b.progress ? b.progress.percent : 0);

  if (bookId) {
    const b = lib.books.find((x) => x.id === bookId);
    setCrumbs(['Overview', '#overview'], ['Learning Library', '#library'], [b ? b.title : 'Not found']);
    if (!b) return main.replaceChildren(el('h2', {}, 'Not found'), el('p', { class: 'fam-empty' }, 'No such book in the catalog.'));
    const p = b.progress || { status: 'not_started', currentPage: 0, totalPages: null, notes: '', bookmarks: [] };
    let marks = [...p.bookmarks];
    const status = el('select', { 'aria-label': 'Reading status' }, ...Object.entries(STATUS).map(([v, t]) => el('option', { value: v }, t))); status.value = p.status;
    const page = el('input', { type: 'number', min: '0', value: String(p.currentPage), 'aria-label': 'Current page' }), total = el('input', { type: 'number', min: '0', value: p.totalPages ?? '', placeholder: 'total', 'aria-label': 'Total pages' });
    const notes = el('textarea', { rows: '8', style: 'width:100%', 'aria-label': 'Personal notes' }); notes.value = p.notes;
    const markList = el('ul', {}), drawMarks = () => markList.replaceChildren(...marks.map((m, i) => el('li', {}, el('a', { href: `/library/file/${b.id}#page=${m.page}`, target: '_blank', rel: 'noopener' }, `p.${m.page}`), ` ${m.label} `, el('button', { onclick: () => { marks.splice(i, 1); drawMarks(); } }, 'Remove')))); drawMarks();
    const mp = el('input', { type: 'number', min: '0', placeholder: 'page', 'aria-label': 'Bookmark page' }), ml = el('input', { placeholder: 'label', 'aria-label': 'Bookmark label' });
    const save = async (quiet) => { try { const r = await api(`/api/library/progress/${b.id}`, { method: 'PUT', body: { rev: lib.rev, progress: { status: status.value, currentPage: page.value, totalPages: total.value || null, notes: notes.value, bookmarks: marks } } }); lib.rev = r.rev; if (!quiet) toast('Saved', 'ok'); return true; } catch (e) { toast(e.message); return false; } };
    const open = async () => { if (status.value === 'not_started') status.value = 'reading'; if (await save(true)) window.open(`/library/file/${b.id}${+page.value ? `#page=${page.value}` : ''}`, '_blank', 'noopener'); };
    return main.replaceChildren(el('h2', {}, b.title), el('p', { class: 'sub' }, `${b.author || 'Author unknown'} · ${b.category} · ${b.formats.join(', ')} · ${pct(b)}% read`), bar(pct(b)),
      el('div', { class: 'toolbar', style: 'margin-top:12px' }, b.available ? el('button', { class: 'primary', onclick: open }, +p.currentPage ? `Resume (p.${p.currentPage})` : 'Open') : el('span', { class: 'sub' }, `Not available locally. Place the file at learning/library/books/${b.files[0]} to read it here.`)),
      el('p', { class: 'sub' }, el('b', {}, 'Source: '), el('a', { href: b.source.url, target: '_blank', rel: 'noopener' }, b.source.name), ` (${b.source.path}) · `, el('b', {}, 'License: '), `${b.license.status}, ${b.license.redistributable ? 'redistributable' : 'not redistributable'}. ${b.license.note}`),
      el('h3', {}, 'Progress'), el('div', { class: 'toolbar' }, status, 'page', page, 'of', total, p.lastOpenedAt ? el('span', { class: 'sub' }, `last opened ${new Date(p.lastOpenedAt).toLocaleString()}`) : null, p.completedAt ? el('span', { class: 'sub' }, `completed ${new Date(p.completedAt).toLocaleDateString()}`) : null),
      el('h3', {}, 'Bookmarks'), markList, el('div', { class: 'toolbar' }, mp, ml, el('button', { onclick: () => { if (mp.value === '') return; marks.push({ page: Number(mp.value), label: ml.value, at: new Date().toISOString() }); mp.value = ml.value = ''; drawMarks(); } }, 'Add bookmark')),
      el('h3', {}, 'Notes'), notes, el('div', { class: 'toolbar', style: 'margin-top:12px' }, el('button', { class: 'primary', onclick: () => save(false) }, 'Save progress')));
  }

  setCrumbs(['Overview', '#overview'], ['Learning Library']);
  const f = { q: '', cat: '', st: '' }, cats = [...new Set(lib.books.map((b) => b.category))].sort(), box = el('div', {});
  const draw = () => {
    const q = f.q.toLowerCase(), rows = lib.books.filter((b) => (!f.cat || b.category === f.cat) && (!f.st || (b.progress ? b.progress.status : 'not_started') === f.st) && (!q || [b.title, b.author, ...b.topics].join(' ').toLowerCase().includes(q)));
    box.replaceChildren(rows.length ? el('table', {}, el('thead', {}, el('tr', {}, ...['Title', 'Category', 'Status', 'Progress', 'Local'].map((h) => el('th', {}, h)))), el('tbody', {}, ...rows.map((b) => el('tr', {}, el('td', {}, el('a', { href: `#library/${b.id}` }, b.title), el('div', { class: 'sub', style: 'margin:0' }, b.author || '')), el('td', {}, b.category), el('td', {}, STATUS[b.progress ? b.progress.status : 'not_started']), el('td', {}, `${pct(b)}%`, bar(pct(b))), el('td', {}, b.available ? 'Yes' : 'No'))))) : el('p', { class: 'fam-empty' }, 'No books match.'));
  };
  const recent = lib.books.filter((b) => b.progress).sort((a, b) => b.progress.lastOpenedAt.localeCompare(a.progress.lastOpenedAt)).slice(0, 3), n = (s) => lib.books.filter((b) => (b.progress ? b.progress.status : 'not_started') === s).length;
  const search = el('input', { type: 'search', placeholder: 'Search title, author, topic…', 'aria-label': 'Search library', oninput: (e) => { f.q = e.target.value; draw(); } });
  const sel = (label, key, opts) => { const s = el('select', { 'aria-label': label, onchange: (e) => { f[key] = e.target.value; draw(); } }, el('option', { value: '' }, label), ...opts.map(([v, t]) => el('option', { value: v }, t))); return s; };
  const pick = el('input', { type: 'file', accept: 'application/json,.json', hidden: 'hidden', onchange: async (e) => { try { const r = await api('/api/library/import', { method: 'POST', body: JSON.parse(await e.target.files[0].text()) }); toast(`Imported: ${r.added} added, ${r.merged} merged, ${r.skipped} skipped`, 'ok'); location.reload(); } catch (err) { toast(err.message); } } });
  main.replaceChildren(el('h2', {}, 'Learning Library'), el('p', { class: 'sub' }, 'Catalog and reading progress are stored in this repository (learning/), not in the browser.'),
    el('div', { class: 'cards' }, ...[[lib.books.length, 'Books'], [n('reading'), 'Reading'], [n('completed'), 'Completed'], [n('on_hold'), 'On hold']].map(([v, l]) => el('div', { class: 'card' }, el('div', { class: 'n' }, String(v)), el('div', { class: 'l' }, l)))),
    recent.length ? el('div', {}, el('h3', {}, 'Recently accessed'), el('div', { class: 'cards' }, ...recent.map((b) => el('a', { class: 'card', href: `#library/${b.id}`, style: 'color:inherit;text-decoration:none' }, el('div', { class: 'n', style: 'font-size:var(--fs-md)' }, b.title), el('div', { class: 'l' }, `${STATUS[b.progress.status]} · p.${b.progress.currentPage} · ${pct(b)}%`), bar(pct(b)))))) : null,
    el('div', { class: 'toolbar' }, search, sel('All categories', 'cat', cats.map((c) => [c, c])), sel('All statuses', 'st', Object.entries(STATUS)), el('a', { href: '/api/library/export', download: '' }, 'Export progress'), el('button', { onclick: () => pick.click() }, 'Import progress'), pick), box);
  draw();
};
