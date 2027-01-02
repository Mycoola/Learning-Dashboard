// In-dashboard reader: #read/<bookId>. PDFs render with the vendored pdf.js (public/vendor/pdfjs); Markdown/text render as paged text.
// Everything the reader changes (page, status, bookmarks, notes, page notes) is saved through PUT /api/library/progress/<id> (revision-checked,
// stored in learning/progress/library.json). The save indicator only says "Saved" after the server confirmed the write.
window.ReaderView = async ({ main, el, setCrumbs, toast, bookId }) => {
  const api = async (url, init) => { const r = await fetch(url, init); let j = {}; try { j = await r.json(); } catch { /* non-JSON error body */ } if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`); return j; };
  const crumbs = (title) => setCrumbs(['Overview', '#overview'], ['Learning Library', '#library'], [title, `#library/${bookId}`], ['Reading']);
  const message = (title, ...kids) => { main.classList.remove('reading'); main.replaceChildren(el('h2', {}, title), ...kids); };
  main.replaceChildren(el('p', { class: 'fam-skeleton', style: 'width:40%' }));
  let d; try { d = await api(`/api/library/book/${encodeURIComponent(bookId)}`); } catch (e) { setCrumbs(['Overview', '#overview'], ['Learning Library', '#library'], ['Reader']); return message('Could not open this book', el('p', { class: 'fam-empty', role: 'alert' }, e.message === 'unknown book' ? 'No such book in the catalog.' : `The book could not be loaded (${e.message}).`), el('a', { href: '#library' }, 'Back to the library')); }
  const b = d.book; crumbs(b.title); document.title = `${b.title} · Learning Dashboard`;
  if (!b.available) return message(b.title, el('p', { class: 'fam-empty' }, 'This book has no file in the local library yet, so it cannot be read here.'), el('p', {}, el('a', { class: 'primary', href: `#library/${b.id}`, style: 'text-decoration:none' }, 'Go to book details to import your copy')));

  // ---- load the file (type comes from the server's content-type) ----
  let kind, pdf = null, text = '';
  try {
    const r = await fetch(`/library/file/${encodeURIComponent(b.id)}`); if (!r.ok) throw new Error(`HTTP ${r.status}`);
    if ((r.headers.get('content-type') || '').includes('pdf')) {
      kind = 'pdf'; const lib = await import('/vendor/pdfjs/pdf.min.mjs'); lib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs';
      pdf = await lib.getDocument({ data: new Uint8Array(await r.arrayBuffer()) }).promise;
    } else { kind = 'text'; text = await r.text(); }
  } catch (e) { return message(b.title, el('p', { class: 'fam-empty', role: 'alert' }, `The file could not be opened: ${/password|Invalid PDF|Missing PDF/i.test(e.message) ? 'it is not a readable PDF (damaged or password-protected)' : e.message}.`), el('a', { href: `#library/${b.id}` }, 'Back to book details')); }

  // ---- state ----
  const p0 = b.progress || { status: 'not_started', currentPage: 0, notes: '', bookmarks: [], pageNotes: [] };
  const S = { page: 1, total: pdf ? pdf.numPages : 1, zoom: 1, fit: 'width', status: p0.status === 'not_started' ? 'reading' : p0.status, notes: p0.notes || '', marks: [...(p0.bookmarks || [])], pnotes: [...(p0.pageNotes || [])], rev: d.rev, dirty: false, ver: 0, saving: false, error: '' };
  const resume = p0.status === 'completed' ? 1 : Math.max(1, +p0.currentPage || 1); // a completed book is re-read from the start (its saved page is the last one)

  // ---- saving: serialized, revision-aware, honest about failures ----
  const state = el('span', { class: 'sub', role: 'status', 'aria-live': 'polite', style: 'margin:0' }, 'Not saved yet');
  const showState = () => { state.textContent = S.saving ? 'Saving…' : S.error ? `Not saved: ${S.error}` : S.dirty ? 'Unsaved changes' : 'Saved'; state.style.color = S.error ? 'var(--bad)' : ''; };
  let timer = null, chain = Promise.resolve();
  const body = () => ({ rev: S.rev, progress: { status: S.status, currentPage: S.status === 'completed' ? Math.max(S.total, ...S.marks.map((m) => m.page)) : S.page, totalPages: Math.max(S.total, ...S.marks.map((m) => m.page)), notes: S.notes, bookmarks: S.marks, pageNotes: S.pnotes } });
  const flush = (keepalive) => { clearTimeout(timer); chain = chain.then(async () => {
    if (!S.dirty) return; const sent = S.ver; S.saving = true; S.error = ''; showState(); // edits made while this request is in flight bump S.ver and are saved by the next flush
    try { const r = await api(`/api/library/progress/${encodeURIComponent(b.id)}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body()), keepalive: !!keepalive }); S.rev = r.rev; S.dirty = S.ver !== sent; if (S.dirty) timer = setTimeout(flush, 300); }
    catch (e) { S.error = /changed elsewhere/.test(e.message) ? 'this book was changed in another tab; reload the page to continue safely' : e.message; }
    S.saving = false; showState();
  }); return chain; };
  const touch = (now) => { S.dirty = true; S.ver++; S.error = ''; showState(); clearTimeout(timer); timer = now ? (flush(), null) : setTimeout(flush, 1200); };
  const leave = () => { if (S.dirty) flush(true); };
  addEventListener('beforeunload', leave); addEventListener('hashchange', function once() { removeEventListener('hashchange', once); removeEventListener('beforeunload', leave); removeEventListener('keydown', keys); document.removeEventListener('fullscreenchange', sizeChanged); leave(); });

  // ---- viewer ----
  const view = el('div', { class: 'reader-view', tabindex: '0', 'aria-label': `${b.title} document`, role: 'document' }), stage = el('div', { class: 'reader-stage' });
  view.append(stage);
  const canvas = el('canvas', { 'aria-label': 'Page' }); let renderTask = null, rendering = 0;
  if (pdf) stage.append(canvas); else { stage.append(el('pre', { class: 'reader-text' }, text)); }
  const textEl = () => stage.querySelector('.reader-text');
  const pageHeight = () => view.clientHeight || 600;
  const drawPdf = async () => {
    const my = ++rendering; if (renderTask) try { renderTask.cancel(); } catch { /* already done */ }
    const pg = await pdf.getPage(S.page), v1 = pg.getViewport({ scale: 1 }), pad = 24;
    const fw = (view.clientWidth - pad * 2) / v1.width, fp = Math.min(fw, (view.clientHeight - pad * 2) / v1.height);
    const scale = S.fit === 'width' ? fw : S.fit === 'page' ? fp : S.zoom; S.zoom = Math.max(0.2, Math.min(5, scale));
    const vp = pg.getViewport({ scale: S.zoom * (devicePixelRatio || 1) });
    if (my !== rendering) return;
    canvas.width = vp.width; canvas.height = vp.height; canvas.style.width = `${vp.width / (devicePixelRatio || 1)}px`; canvas.style.height = `${vp.height / (devicePixelRatio || 1)}px`;
    renderTask = pg.render({ canvasContext: canvas.getContext('2d'), viewport: vp }); try { await renderTask.promise; } catch (e) { if (e && e.name !== 'RenderingCancelledException') { stage.replaceChildren(el('p', { class: 'fam-empty', role: 'alert' }, `This page could not be drawn (${e.message}).`)); } }
    label.textContent = `${Math.round(S.zoom * 100)}%`;
  };
  const textPages = () => Math.max(1, Math.ceil(view.scrollHeight / pageHeight()));
  const draw = async () => { // redraw for the current page/zoom, then reflect it in the controls
    if (pdf) { await drawPdf(); view.scrollTop = 0; } else { S.total = textPages(); S.page = Math.min(S.page, S.total); view.scrollTop = (S.page - 1) * pageHeight(); }
    pageIn.value = String(S.page); pageIn.max = String(S.total); totalEl.textContent = `of ${S.total}`; prev.disabled = S.page <= 1; next.disabled = S.page >= S.total;
    bar.firstChild.style.width = `${S.total ? Math.round((S.page / S.total) * 100) : 0}%`; pct.textContent = `${S.total ? Math.round((S.page / S.total) * 100) : 0}% read`; drawSide();
  };
  const go = (n, save = true) => { n = Math.max(1, Math.min(S.total, Math.round(+n) || 1)); if (n === S.page && canvas.width) return; S.page = n; pageIn.value = String(n); if (save && S.status !== 'completed') touch(); draw(); };
  if (!pdf) view.addEventListener('scroll', () => { const n = Math.min(S.total, Math.floor(view.scrollTop / pageHeight() + 0.5) + 1); if (n !== S.page) { S.page = n; pageIn.value = String(n); prev.disabled = n <= 1; next.disabled = n >= S.total; pct.textContent = `${Math.round((n / S.total) * 100)}% read`; bar.firstChild.style.width = `${Math.round((n / S.total) * 100)}%`; if (S.status !== 'completed') touch(); } });
  const zoomBy = (f) => { S.fit = null; S.zoom = Math.max(0.2, Math.min(5, S.zoom * f)); if (pdf) draw(); else { textEl().style.fontSize = `${Math.round(S.zoom * 100)}%`; label.textContent = `${Math.round(S.zoom * 100)}%`; S.total = textPages(); } };

  // ---- toolbar ----
  const tb = (text, label, fn, extra = {}) => el('button', { type: 'button', 'aria-label': label, title: label, onclick: fn, ...extra }, text);
  const prev = tb('‹', 'Previous page', () => go(S.page - 1)), next = tb('›', 'Next page', () => go(S.page + 1));
  const pageIn = el('input', { type: 'number', min: '1', value: '1', 'aria-label': 'Page number', style: 'width:72px', onchange: (e) => go(e.target.value) }), totalEl = el('span', { class: 'sub', style: 'margin:0' }, `of ${S.total}`);
  const label = el('span', { class: 'sub', style: 'margin:0;min-width:3.5em;text-align:center', 'aria-live': 'polite' }, '100%');
  const fitW = tb('Fit width', 'Fit to width', () => { S.fit = 'width'; if (pdf) draw(); else { S.zoom = 1; textEl().style.fontSize = '100%'; label.textContent = '100%'; } }), fitP = tb('Fit page', 'Fit whole page', () => { S.fit = 'page'; draw(); });
  const full = tb('⛶', 'Toggle full screen', () => { const box = wrap; document.fullscreenElement ? document.exitFullscreen() : box.requestFullscreen && box.requestFullscreen().catch(() => toast('Full screen is not available here')); });
  const panelBtn = tb('Bookmarks & notes', 'Show or hide the bookmarks and notes panel', () => { side.hidden = !side.hidden; panelBtn.setAttribute('aria-expanded', String(!side.hidden)); if (pdf && S.fit) draw(); }, { 'aria-expanded': 'true', 'aria-controls': 'reader-side' });
  const done = tb('Mark completed', 'Mark this book as completed', () => { S.status = S.status === 'completed' ? 'reading' : 'completed'; done.textContent = S.status === 'completed' ? 'Completed ✓ (undo)' : 'Mark completed'; touch(true); });
  done.textContent = S.status === 'completed' ? 'Completed ✓ (undo)' : 'Mark completed';
  const bar = el('div', { class: 'bar', style: 'width:120px;margin:0' }, el('i', { style: 'width:0%' })), pct = el('span', { class: 'sub', style: 'margin:0' }, '');
  // search: PDFs only (text is searched with the browser's own find)
  const hits = []; let hitAt = -1, idx = null, searching = 0;
  const sq = el('input', { type: 'search', placeholder: 'Search this book…', 'aria-label': 'Search in document', style: 'width:180px', onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); runSearch(e.shiftKey ? -1 : 1); } } }), sres = el('span', { class: 'sub', style: 'margin:0', 'aria-live': 'polite' }, '');
  const pageTexts = async (n) => { idx = idx || []; if (idx[n] == null) { const c = await (await pdf.getPage(n)).getTextContent(); idx[n] = c.items.map((i) => i.str).join(' ').toLowerCase(); } return idx[n]; };
  const runSearch = async (dir) => {
    const term = sq.value.trim().toLowerCase(); if (!term) { sres.textContent = ''; return; }
    if (sq.dataset.term !== term) { // new term: scan every page (text is cached per page)
      sq.dataset.term = term; hits.length = 0; hitAt = -1; const my = ++searching;
      for (let n = 1; n <= S.total; n++) { if (my !== searching) return; sres.textContent = `Searching… ${n}/${S.total}`; const t = await pageTexts(n); let at = -1; while ((at = t.indexOf(term, at + 1)) !== -1) hits.push(n); }
      if (!hits.length) { sres.textContent = 'No matches'; return; }
      hitAt = Math.max(0, hits.findIndex((n) => n >= S.page)) - 1;
    }
    if (!hits.length) return; hitAt = (hitAt + dir + hits.length) % hits.length; sres.textContent = `Match ${hitAt + 1} of ${hits.length} (page ${hits[hitAt]})`; go(hits[hitAt], true);
  };
  const toolbar = el('div', { class: 'toolbar reader-bar', role: 'toolbar', 'aria-label': 'Reader controls' }, prev, 'Page', pageIn, totalEl, next, tb('−', 'Zoom out', () => zoomBy(1 / 1.2)), label, tb('+', 'Zoom in', () => zoomBy(1.2)), fitW, pdf ? fitP : null, full, pdf ? sq : null, pdf ? sres : null);
  const infoBar = el('div', { class: 'toolbar' }, bar, pct, state, el('span', { class: 'spacer', style: 'flex:1' }), done, panelBtn);

  // ---- side panel: bookmarks + notes ----
  const side = el('aside', { class: 'reader-side', id: 'reader-side', 'aria-label': 'Bookmarks and notes' });
  const bmName = el('input', { 'aria-label': 'Bookmark name', placeholder: 'Bookmark name (optional)' }), pnText = el('textarea', { rows: '3', 'aria-label': 'Note for this page', placeholder: 'Note for this page…', style: 'width:100%' });
  const bookNotes = el('textarea', { rows: '6', 'aria-label': 'Notes on this book', style: 'width:100%', placeholder: 'Notes on the whole book…', oninput: (e) => { S.notes = e.target.value; touch(); } }); bookNotes.value = S.notes;
  const date = (s) => (s ? new Date(s).toLocaleDateString() : '');
  function drawSide() {
    const marks = S.marks.map((m, i) => ({ m, i })).sort((a, c) => a.m.page - c.m.page);
    const mlist = el('ul', { class: 'reader-list' }, ...marks.map(({ m, i }) => { const nm = el('input', { value: m.label, 'aria-label': `Name of bookmark on page ${m.page}`, onchange: (e) => { m.label = e.target.value.slice(0, 200); touch(); } });
      return el('li', {}, el('button', { type: 'button', onclick: () => go(m.page) }, `p.${m.page}`), nm, el('button', { type: 'button', 'aria-label': `Delete bookmark on page ${m.page}`, onclick: () => { S.marks.splice(i, 1); touch(true); drawSide(); } }, '✕')); }));
    const notesHere = S.pnotes.map((n, i) => ({ n, i })).sort((a, c) => a.n.page - c.n.page);
    const plist = el('ul', { class: 'reader-list' }, ...notesHere.map(({ n, i }) => { const t = el('textarea', { rows: '2', 'aria-label': `Note on page ${n.page}`, style: 'width:100%', onchange: (e) => { if (!e.target.value.trim()) return toast('A note cannot be empty; delete it instead'); n.text = e.target.value.slice(0, 5000); touch(true); } }); t.value = n.text;
      return el('li', { class: 'note' }, el('div', { class: 'toolbar', style: 'margin:0' }, el('button', { type: 'button', onclick: () => go(n.page) }, `p.${n.page}`), el('span', { class: 'sub', style: 'margin:0' }, date(n.at)), el('button', { type: 'button', 'aria-label': `Delete note on page ${n.page}`, onclick: () => { S.pnotes.splice(i, 1); touch(true); drawSide(); } }, 'Delete')), t); }));
    const bmHere = S.marks.some((m) => m.page === S.page);
    side.replaceChildren(
      el('h3', {}, `Bookmarks (${S.marks.length})`), marks.length ? mlist : el('p', { class: 'sub' }, 'No bookmarks yet.'),
      el('div', { class: 'toolbar' }, bmName, el('button', { type: 'button', onclick: () => { if (S.marks.length >= 200) return toast('Bookmark limit reached (200)'); S.marks.push({ page: S.page, label: bmName.value.trim().slice(0, 200) || `Page ${S.page}`, at: new Date().toISOString() }); bmName.value = ''; touch(true); drawSide(); } }, bmHere ? `Bookmark p.${S.page} again` : `Bookmark p.${S.page}`)),
      el('h3', {}, `Page notes (${S.pnotes.length})`), notesHere.length ? plist : el('p', { class: 'sub' }, 'No page notes yet.'),
      pnText, el('div', { class: 'toolbar', style: 'margin-top:8px' }, el('button', { type: 'button', onclick: () => { const t = pnText.value.trim(); if (!t) return toast('Write a note first'); if (S.pnotes.length >= 500) return toast('Note limit reached (500)'); S.pnotes.push({ page: S.page, text: t.slice(0, 5000), at: new Date().toISOString() }); pnText.value = ''; touch(true); drawSide(); } }, `Add note to p.${S.page}`)),
      el('h3', {}, 'Book notes'), bookNotes);
  }

  // ---- keyboard: arrows/PageUp/PageDown, + / - zoom, when not typing in a field ----
  const keys = (e) => { if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.ctrlKey || e.metaKey || e.altKey || location.hash !== `#read/${b.id}`) return; const k = e.key;
    if (k === 'ArrowRight' || k === 'PageDown') { if (pdf || k === 'ArrowRight') { e.preventDefault(); go(S.page + 1); } } else if (k === 'ArrowLeft' || k === 'PageUp') { if (pdf || k === 'ArrowLeft') { e.preventDefault(); go(S.page - 1); } }
    else if (k === '+' || k === '=') zoomBy(1.2); else if (k === '-') zoomBy(1 / 1.2); else if (k === 'Home') go(1); else if (k === 'End') go(S.total); };
  addEventListener('keydown', keys);
  const sizeChanged = () => { if (pdf && S.fit) draw(); }; document.addEventListener('fullscreenchange', sizeChanged); let rz; addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(sizeChanged, 150); });

  const wrap = el('div', { class: 'reader' }, toolbar, infoBar, el('div', { class: 'reader-body' }, view, side));
  main.classList.add('reading'); main.replaceChildren(el('div', { class: 'toolbar', style: 'margin-bottom:4px' }, el('h2', { style: 'margin:0' }, b.title), el('span', { class: 'sub', style: 'margin:0' }, [b.author, b.category].filter(Boolean).join(' · '))), wrap);
  showState(); S.page = Math.min(resume, S.total); await draw(); if (!pdf) { S.total = textPages(); S.page = Math.min(resume, S.total); await draw(); }
  if (!b.progress || b.progress.status === 'not_started') touch(true); else state.textContent = 'Saved'; // opening a new book starts it (status: reading)
  view.focus({ preventScroll: true });
};
