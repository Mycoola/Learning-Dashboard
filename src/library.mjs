// Learning Library: catalog (learning/library/catalog.json, committed metadata) + durable reading progress (learning/progress/library.json, written here).
// Book files live in learning/library/books/ (gitignored, private). Progress writes are atomic (tmp + rename), keep one .bak, and are revision-checked so a stale tab cannot clobber newer data.
import { readFileSync, writeFileSync, renameSync, copyFileSync, existsSync, mkdirSync, realpathSync, statSync, readdirSync, linkSync, unlinkSync } from 'node:fs';
import { join, dirname, sep } from 'node:path';
import { canonUrl, needsLicenseReview, titleKey } from './catalog-import.mjs';
import { localHashIndex } from './file-hash.mjs';

export const STATUSES = ['not_started', 'reading', 'completed', 'on_hold'];
const NOTE_MAX = 20000, MARKS_MAX = 200, PAGE_NOTES_MAX = 500, PAGE_NOTE_MAX = 5000;
export const UPLOAD_MAX = 200 * 1024 * 1024, UPLOAD_EXTS = { pdf: 'application/pdf', md: 'text/plain; charset=utf-8', txt: 'text/plain; charset=utf-8' };
const int = (v) => (v != null && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.floor(Number(v)) : null); // blank/null = unknown, not 0
const text = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');

// Validate one book's progress record; returns a clean copy or throws.
export function cleanRecord(r, prev = {}) {
  if (!r || typeof r !== 'object') throw new Error('invalid record');
  if (!STATUSES.includes(r.status)) throw new Error('invalid status');
  const total = int(r.totalPages), page = int(r.currentPage) ?? 0;
  if (total != null && page > total) throw new Error('current page exceeds total pages');
  const bookmarks = (Array.isArray(r.bookmarks) ? r.bookmarks : []).slice(0, MARKS_MAX).map((b) => ({ page: int(b.page) ?? 0, label: text(b.label, 200), at: text(b.at, 40) || new Date().toISOString() }));
  if (total != null && bookmarks.some((b) => b.page > total)) throw new Error('bookmark page exceeds total pages');
  const pageNotes = (Array.isArray(r.pageNotes) ? r.pageNotes : []).slice(0, PAGE_NOTES_MAX).map((n) => ({ page: int(n.page) ?? 0, text: text(n.text, PAGE_NOTE_MAX), at: text(n.at, 40) || new Date().toISOString() })).filter((n) => n.text.trim());
  const now = new Date().toISOString(), completedAt = r.status === 'completed' ? prev.completedAt || now : null;
  return { status: r.status, currentPage: r.status === 'completed' && total != null ? total : page, totalPages: total, notes: text(r.notes, NOTE_MAX), bookmarks, pageNotes, lastOpenedAt: now, completedAt };
}
export const percent = (r) => (r.status === 'completed' ? 100 : r.totalPages ? Math.min(100, Math.round((r.currentPage / r.totalPages) * 100)) : 0);

export function createLibrary({ dir }) {
  const catalogPath = join(dir, 'library', 'catalog.json'), booksDir = join(dir, 'library', 'books'), progressPath = join(dir, 'progress', 'library.json');
  const cached = (path, parse, fallback) => { // re-parse only when the file changed (the catalog holds thousands of entries)
    let st; try { st = statSync(path); } catch { return fallback; }
    const c = cache.get(path); if (c && c.m === st.mtimeMs && c.s === st.size) return c.v;
    const v = parse(readFileSync(path, 'utf8')); cache.set(path, { m: st.mtimeMs, s: st.size, v }); return v;
  };
  const cache = new Map(), linkPath = join(dir, 'library', 'link-status.json');
  const catalog = () => cached(catalogPath, (t) => JSON.parse(t).books, []);
  const links = () => cached(linkPath, (t) => JSON.parse(t).results || {}, {});
  const load = () => { if (!existsSync(progressPath)) return { rev: 0, books: {} }; const d = JSON.parse(readFileSync(progressPath, 'utf8')); return { rev: d.rev || 0, books: d.books || {} }; }; // corrupt file throws: never silently start empty and overwrite
  const save = (d) => { mkdirSync(dirname(progressPath), { recursive: true }); if (existsSync(progressPath)) copyFileSync(progressPath, `${progressPath}.bak`); const tmp = `${progressPath}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify({ app: 'learning-library', rev: d.rev, books: d.books }, null, 1) + '\n'); renameSync(tmp, progressPath); };
  // Local copy of a book: by catalog file name first (works without any hash); otherwise by content hash (git blob sha listed by the source repo,
  // or a user-provided sha256) for files in the private dir that no catalog entry names. Always confined to the books dir.
  const inBooks = (f) => { try { const p = realpathSync(join(booksDir, f)); return p.startsWith(realpathSync(booksDir) + sep) && statSync(p).isFile() ? p : null; } catch { return null; } };
  let hashIdx = { sig: '', byHash: new Map() }, namedFor = null, named = null;
  const namedSet = () => { const c = catalog(); if (namedFor !== c) { namedFor = c; named = new Set(c.flatMap((b) => b.files)); } return named; };
  const byHash = () => { // hash every unnamed local file once; re-done only when the books dir listing changes
    let names; try { names = readdirSync(booksDir).filter((n) => !n.startsWith('.')).sort(); } catch { return hashIdx.byHash; }
    const named = namedSet(), loose = names.filter((n) => !named.has(n)), sig = loose.join('\0') + catalog().length;
    if (sig === hashIdx.sig) return hashIdx.byHash;
    const m = new Map(); if (loose.length) for (const [n, h] of localHashIndex(booksDir)) if (loose.includes(n)) { m.set(h.blob, n); m.set(h.sha256, n); }
    hashIdx = { sig, byHash: m }; return m;
  };
  const localFile = (b, idx = byHash()) => {
    for (const f of [...b.files, ...Object.keys(UPLOAD_EXTS).map((e) => `${b.id}.${e}`)]) { const p = inBooks(f); if (p) return p; } // catalog names, then files imported through the dashboard (<id>.<ext>)
    if (!idx.size) return null;
    for (const h of [...Object.values(b.blobShas || {}), b.sha256].filter(Boolean)) { const n = idx.get(h); const p = n && inBooks(n); if (p) return p; }
    return null;
  };
  // availability: local (private file present) | external (link) | unavailable (link checked dead, no local copy) | catalog-only (metadata, no link or file)
  const view = () => {
    const p = load(), ls = links(), idx = byHash();
    return { rev: p.rev, books: catalog().map((b) => {
      const available = !!localFile(b, idx), link = b.url ? (ls[canonUrl(b.url)] || null) : null, alsoFrom = (b.alsoFrom || []).map(({ key, ...r }) => r);
      const availability = available ? 'local' : link && link.s === 'dead' ? 'unavailable' : b.url ? 'external' : 'catalog-only';
      return { ...b, alsoFrom, available, availability, licenseReview: needsLicenseReview(b), linkStatus: link ? link.s : null, sources: [b.source.name, ...alsoFrom.map((x) => x.name)].filter((n, i, a) => a.indexOf(n) === i), progress: p.books[b.id] ? { ...p.books[b.id], percent: percent(p.books[b.id]) } : null };
    }) };
  };
  // ---- paginated API ----
  // Per-book derived facts (availability, search text, ...) are rebuilt only when the catalog, link results or local book files change.
  let ixCache = null;
  const index = () => {
    const cat = catalog(), ls = links(), idx = byHash(); let names = ''; try { names = readdirSync(booksDir).join('\0'); } catch { /* no books dir */ }
    if (ixCache && ixCache.cat === cat && ixCache.ls === ls && ixCache.idx === idx && ixCache.names === names) return ixCache;
    const count = (m, k) => m.set(k, (m.get(k) || 0) + 1), f = { categories: new Map(), sources: new Map(), types: new Map(), languages: new Map(), availability: new Map() };
    const rows = cat.map((b) => {
      const available = !!localFile(b, idx), link = b.url ? (ls[canonUrl(b.url)] || null) : null, sources = [b.source.name, ...(b.alsoFrom || []).map((x) => x.name)].filter((n, i, a) => a.indexOf(n) === i);
      const r = { b, available, link, sources, availability: available ? 'local' : link && link.s === 'dead' ? 'unavailable' : b.url ? 'external' : 'catalog-only', licenseReview: needsLicenseReview(b), lang: b.language || 'en', type: b.type || 'book', dup: !!b.possibleDuplicateOf, hay: [b.title, b.author, ...(b.topics || []), ...sources].join(' ').toLowerCase() };
      count(f.categories, b.category); for (const a of b.alsoIn || []) count(f.categories, a); for (const x of sources) count(f.sources, x); count(f.types, r.type); count(f.languages, r.lang); count(f.availability, r.availability); return r;
    });
    const fac = Object.fromEntries(Object.entries(f).map(([k, m]) => [k, [...m].sort((a, b) => a[0].localeCompare(b[0]))]));
    return (ixCache = { cat, ls, idx, names, rows, byId: new Map(rows.map((r) => [r.b.id, r])), facets: fac });
  };
  const statusOf = (p, id) => (p.books[id] ? p.books[id].status : 'not_started');
  const slim = (r, p) => ({ id: r.b.id, title: r.b.title, author: r.b.author || '', category: r.b.category, type: r.type, language: r.lang === 'en' ? undefined : r.lang, availability: r.availability, licenseReview: r.licenseReview || undefined, possibleDuplicate: r.dup || undefined, status: statusOf(p, r.b.id), percent: p.books[r.b.id] ? percent(p.books[r.b.id]) : 0 });
  const list = (q) => { // q: URLSearchParams. Filtering, counting and paging happen here so the browser never downloads the whole catalog.
    const p = load(), ix = index(), g = (k) => q.get(k) || '', text = g('q').toLowerCase().trim(), cat = g('cat'), st = g('st'), src = g('src'), type = g('type'), av = g('av'), lang = g('lang'), lic = g('lic') === '1', dup = g('dup') === '1';
    const offset = Math.max(0, Number(g('offset')) || 0), limit = Math.min(500, Math.max(1, Number(g('limit')) || 100));
    const hits = ix.rows.filter((r) => (!cat || r.b.category === cat || (r.b.alsoIn || []).includes(cat)) && (!st || statusOf(p, r.b.id) === st) && (!src || r.sources.includes(src)) && (!type || r.type === type) && (!av || r.availability === av) && (!lang || r.lang === lang) && (!lic || r.licenseReview) && (!dup || r.dup) && (!text || text.split(/\s+/).every((w) => r.hay.includes(w))));
    const stats = { total: ix.rows.length, not_started: 0, reading: 0, completed: 0, on_hold: 0, local: 0 }; for (const r of ix.rows) { stats[statusOf(p, r.b.id)]++; if (r.available) stats.local++; }
    const recent = Object.entries(p.books).filter(([id]) => ix.byId.has(id)).sort((a, b) => String(b[1].lastOpenedAt).localeCompare(String(a[1].lastOpenedAt))).slice(0, 3).map(([id]) => slim(ix.byId.get(id), p));
    const qi = cached(queuePath, (t) => JSON.parse(t).items || [], []);
    return { rev: p.rev, reviewPending: qi.filter((i) => !i.decision).length, total: ix.rows.length, matched: hits.length, offset, limit, rows: hits.slice(offset, offset + limit).map((r) => slim(r, p)), facets: ix.facets, stats, recent };
  };
  const detail = (id) => {
    const ix = index(), r = ix.byId.get(id); if (!r) throw Object.assign(new Error('unknown book'), { code: 404 });
    const p = load(), b = r.b, ref = (x) => ({ id: x.b.id, title: x.b.title });
    const others = ix.rows.filter((x) => x.b.id !== id && (x.b.id === b.versionOf || x.b.versionOf === id || (b.versionOf && x.b.versionOf === b.versionOf))).map(ref);
    const { blobShas, ...rest } = b, alsoFrom = (b.alsoFrom || []).map(({ key, ...x }) => x);
    return { rev: p.rev, book: { ...rest, hasBlobShas: !!blobShas, alsoFrom, available: r.available, availability: r.availability, licenseReview: r.licenseReview, linkStatus: r.link ? r.link.s : null, linkClass: r.link ? r.link.class || null : null, sources: r.sources, progress: p.books[id] ? { ...p.books[id], percent: percent(p.books[id]) } : null }, others, duplicates: (b.possibleDuplicateOf || []).filter((d) => ix.byId.has(d)).map((d) => ref(ix.byId.get(d))) };
  };
  const queuePath = join(dir, 'library', 'review-queue.json');
  const review = () => { // pending review items with evidence, plus decided counts (read-only; decisions are made in review-queue.json)
    const items = cached(queuePath, (t) => JSON.parse(t).items || [], []), ix = index(), flagged = new Map();
    for (const r of ix.rows) if (r.dup) flagged.set((r.b.url && canonUrl(r.b.url)) || `src:${r.b.source.name}::${titleKey(r.b.title)}`.toLowerCase(), r.b.id);
    const count = (d) => items.filter((i) => i.decision === d).length, pending = items.filter((i) => !i.decision);
    return { counts: { merge: count('merge'), separate: count('separate'), pending: pending.length }, items: pending.map((i) => ({ id: i.id || null, title: i.title, author: i.author || '', source: i.source, url: i.url || null, recommendation: i.recommendation || null, confidence: i.confidence || null, explanation: i.explanation || i.reason, signals: (i.evidence && i.evidence.signals) || [], entryId: flagged.get(i.key) || null, match: i.evidence ? i.evidence.match : null })) };
  };
  const put = (id, rec, rev) => { // rev = revision the client last saw; mismatch means another tab/browser wrote since
    if (!catalog().some((b) => b.id === id)) throw Object.assign(new Error('unknown book'), { code: 404 });
    const d = load(); if (rev !== d.rev) throw Object.assign(new Error('progress changed elsewhere; reload'), { code: 409 });
    d.books[id] = cleanRecord(rec, d.books[id]); d.rev++; save(d); return d;
  };
  const exportAll = () => ({ app: 'learning-library', exportedAt: new Date().toISOString(), books: load().books });
  const importMerge = (data) => { // merge-only: adds books/bookmarks the file lacks, never overwrites or deletes existing records
    if (!data || data.app !== 'learning-library' || typeof data.books !== 'object') throw new Error('not a learning-library export');
    const d = load(), known = new Set(catalog().map((b) => b.id)); let added = 0, merged = 0, skipped = 0;
    for (const [id, r] of Object.entries(data.books)) {
      if (!known.has(id)) { skipped++; continue; }
      let c; try { c = cleanRecord(r, r); c.lastOpenedAt = r.lastOpenedAt || c.lastOpenedAt; c.completedAt = r.completedAt || c.completedAt; } catch { skipped++; continue; }
      const cur = d.books[id];
      if (!cur) { d.books[id] = c; added++; continue; }
      const seen = new Set(cur.bookmarks.map((b) => `${b.page}|${b.label}`)), more = c.bookmarks.filter((b) => !seen.has(`${b.page}|${b.label}`));
      const note = c.notes && !cur.notes.includes(c.notes) ? (cur.notes ? `${cur.notes}\n\n--- imported ---\n${c.notes}` : c.notes).slice(0, NOTE_MAX) : cur.notes;
      const curPn = cur.pageNotes || [], seenPn = new Set(curPn.map((n) => `${n.page}|${n.text}`)), morePn = c.pageNotes.filter((n) => !seenPn.has(`${n.page}|${n.text}`));
      if (more.length || morePn.length || note !== cur.notes) { d.books[id] = { ...cur, bookmarks: [...cur.bookmarks, ...more].slice(0, MARKS_MAX), pageNotes: [...curPn, ...morePn].slice(0, PAGE_NOTES_MAX), notes: note }; merged++; }
    }
    if (added || merged) { d.rev++; save(d); }
    return { added, merged, skipped, rev: d.rev };
  };

  // HTTP: GET /api/library, PUT /api/library/progress/<id>, GET /api/library/export, POST /api/library/import, file at GET /library/file/<id>
  const handle = async (req, res, url, send, body) => {
    const m = url.pathname.match(/^\/api\/library\/progress\/([\w-]+)$/);
    try {
      const bk = url.pathname.match(/^\/api\/library\/book\/([\w-]+)$/);
      if (req.method === 'GET' && url.pathname === '/api/library') return send(200, JSON.stringify(list(url.searchParams)));
      if (req.method === 'GET' && bk) return send(200, JSON.stringify(detail(bk[1])));
      if (req.method === 'GET' && url.pathname === '/api/library/review') return send(200, JSON.stringify(review()));
      if (req.method === 'GET' && url.pathname === '/api/library/summary') { const l = list(new URLSearchParams('limit=1')); return send(200, JSON.stringify({ ...l.stats, recent: l.recent }), 'application/json', { 'cache-control': 'no-store' }); }
      const up = url.pathname.match(/^\/api\/library\/upload\/([\w-]+)$/);
      if (req.method === 'POST' && up) return send(200, JSON.stringify(upload(up[1], url.searchParams.get('ext'), await body.raw(UPLOAD_MAX))));
      if (req.method === 'GET' && url.pathname === '/api/library/export') return send(200, JSON.stringify(exportAll(), null, 1), 'application/json', { 'content-disposition': 'attachment; filename="learning-library-progress.json"' });
      if (req.method === 'PUT' && m) { const b = await body(); return send(200, JSON.stringify({ rev: put(m[1], b.progress, b.rev).rev })); }
      if (req.method === 'POST' && url.pathname === '/api/library/import') return send(200, JSON.stringify(importMerge(await body())));
    } catch (e) { return send(e.code || 400, JSON.stringify({ error: e.message })); }
    send(404, '{"error":"not found"}');
  };
  const file = (id) => { const b = catalog().find((x) => x.id === id), p = b && localFile(b); return p ? { path: p, type: UPLOAD_EXTS[p.split('.').pop().toLowerCase()] || 'application/octet-stream' } : null; };
  // Import the user's own copy of a book into books/. Validated by type (magic bytes / valid UTF-8), size and name; never overwrites an existing file.
  const upload = (id, ext, buf) => {
    const b = catalog().find((x) => x.id === id); if (!b) throw Object.assign(new Error('unknown book'), { code: 404 });
    ext = String(ext || '').toLowerCase(); if (!UPLOAD_EXTS[ext]) throw new Error('unsupported file type (use PDF, Markdown or text)');
    if (!buf || !buf.length) throw new Error('file is empty');
    if (buf.length > UPLOAD_MAX) throw Object.assign(new Error('file is too large (200 MB max)'), { code: 413 });
    if (ext === 'pdf') { if (!buf.subarray(0, 1024).includes('%PDF-')) throw new Error('not a valid PDF file'); }
    else { if (buf.includes(0)) throw new Error('not a text file'); try { new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { throw new Error('file is not valid UTF-8 text'); } }
    const name = b.files.find((f) => f.toLowerCase().endsWith(`.${ext}`) && /^[\w.-]+$/.test(f)) || `${id}.${ext}`;
    if (!/^[\w.-]+$/.test(name) || name.startsWith('.')) throw new Error('unsafe file name');
    mkdirSync(booksDir, { recursive: true });
    if (localFile(b)) throw Object.assign(new Error('a local copy already exists; it is never overwritten'), { code: 409 });
    const target = join(booksDir, name), tmp = join(booksDir, `.${name}.${process.pid}.tmp`);
    writeFileSync(tmp, buf); try { linkSync(tmp, target); } catch (e) { unlinkSync(tmp); throw e.code === 'EEXIST' ? Object.assign(new Error('a local copy already exists; it is never overwritten'), { code: 409 }) : e; } unlinkSync(tmp); // link = atomic create-if-absent
    return { ok: true, availability: 'local', bytes: buf.length };
  };
  return { handle, file, upload, view, list, detail, review, put, importMerge, exportAll, load };
}
