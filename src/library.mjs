// Learning Library: catalog (learning/library/catalog.json, committed metadata) + durable reading progress (learning/progress/library.json, written here).
// Book files live in learning/library/books/ (gitignored, private). Progress writes are atomic (tmp + rename), keep one .bak, and are revision-checked so a stale tab cannot clobber newer data.
import { readFileSync, writeFileSync, renameSync, copyFileSync, existsSync, mkdirSync, realpathSync, statSync } from 'node:fs';
import { join, dirname, sep } from 'node:path';
import { canonUrl, needsLicenseReview } from './catalog-import.mjs';

export const STATUSES = ['not_started', 'reading', 'completed', 'on_hold'];
const NOTE_MAX = 20000, MARKS_MAX = 200;
const int = (v) => (v != null && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.floor(Number(v)) : null); // blank/null = unknown, not 0
const text = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');

// Validate one book's progress record; returns a clean copy or throws.
export function cleanRecord(r, prev = {}) {
  if (!r || typeof r !== 'object') throw new Error('invalid record');
  if (!STATUSES.includes(r.status)) throw new Error('invalid status');
  const total = int(r.totalPages), page = int(r.currentPage) ?? 0;
  if (total != null && page > total) throw new Error('current page exceeds total pages');
  const bookmarks = (Array.isArray(r.bookmarks) ? r.bookmarks : []).slice(0, MARKS_MAX).map((b) => ({ page: int(b.page) ?? 0, label: text(b.label, 200), at: text(b.at, 40) || new Date().toISOString() }));
  const now = new Date().toISOString(), completedAt = r.status === 'completed' ? prev.completedAt || now : null;
  return { status: r.status, currentPage: r.status === 'completed' && total != null ? total : page, totalPages: total, notes: text(r.notes, NOTE_MAX), bookmarks, lastOpenedAt: now, completedAt };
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
  const localFile = (b) => { // first format file present in the private books dir, confined to it
    for (const f of b.files) { try { const p = realpathSync(join(booksDir, f)); if (p.startsWith(realpathSync(booksDir) + sep) && statSync(p).isFile()) return p; } catch { /* not present */ } }
    return null;
  };
  // availability: local (private file present) | external (link) | unavailable (link checked dead, no local copy) | catalog-only (metadata, no link or file)
  const view = () => {
    const p = load(), ls = links();
    return { rev: p.rev, books: catalog().map((b) => {
      const available = !!localFile(b), link = b.url ? (ls[canonUrl(b.url)] || null) : null, alsoFrom = (b.alsoFrom || []).map(({ key, ...r }) => r);
      const availability = available ? 'local' : link && link.s === 'dead' ? 'unavailable' : b.url ? 'external' : 'catalog-only';
      return { ...b, alsoFrom, available, availability, licenseReview: needsLicenseReview(b), linkStatus: link ? link.s : null, sources: [b.source.name, ...alsoFrom.map((x) => x.name)].filter((n, i, a) => a.indexOf(n) === i), progress: p.books[b.id] ? { ...p.books[b.id], percent: percent(p.books[b.id]) } : null };
    }) };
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
      if (more.length || note !== cur.notes) { d.books[id] = { ...cur, bookmarks: [...cur.bookmarks, ...more].slice(0, MARKS_MAX), notes: note }; merged++; }
    }
    if (added || merged) { d.rev++; save(d); }
    return { added, merged, skipped, rev: d.rev };
  };

  // HTTP: GET /api/library, PUT /api/library/progress/<id>, GET /api/library/export, POST /api/library/import, file at GET /library/file/<id>
  const handle = async (req, res, url, send, body) => {
    const m = url.pathname.match(/^\/api\/library\/progress\/([\w-]+)$/);
    try {
      if (req.method === 'GET' && url.pathname === '/api/library') return send(200, JSON.stringify(view()));
      if (req.method === 'GET' && url.pathname === '/api/library/export') return send(200, JSON.stringify(exportAll(), null, 1), 'application/json', { 'content-disposition': 'attachment; filename="learning-library-progress.json"' });
      if (req.method === 'PUT' && m) { const b = await body(); return send(200, JSON.stringify({ rev: put(m[1], b.progress, b.rev).rev })); }
      if (req.method === 'POST' && url.pathname === '/api/library/import') return send(200, JSON.stringify(importMerge(await body())));
    } catch (e) { return send(e.code || 400, JSON.stringify({ error: e.message })); }
    send(404, '{"error":"not found"}');
  };
  const file = (id) => { const b = catalog().find((x) => x.id === id), p = b && localFile(b); return p ? { path: p, type: p.endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream' } : null; };
  return { handle, file, view, put, importMerge, exportAll, load };
}
