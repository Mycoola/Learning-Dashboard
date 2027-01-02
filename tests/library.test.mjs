import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createLibrary } from '../src/library.mjs';
import { licenseOk } from '../src/catalog-import.mjs';
import { createApp } from '../src/server.mjs';

const real = JSON.parse(readFileSync(new URL('../learning/library/catalog.json', import.meta.url), 'utf8')).books;
const mk = () => { const dir = mkdtempSync(join(tmpdir(), 'lib-')); mkdirSync(join(dir, 'library', 'books'), { recursive: true }); cpSync(new URL('../learning/library/catalog.json', import.meta.url), join(dir, 'library', 'catalog.json')); return dir; };
const id = real[0].id, rec = (o = {}) => ({ status: 'reading', currentPage: 10, totalPages: 200, notes: 'n', bookmarks: [{ page: 5, label: 'x' }], ...o });

test('catalog: unique ids and files, required metadata, redistributable only with a verified license', () => {
  assert.equal(new Set(real.map((b) => b.id)).size, real.length);
  const files = real.flatMap((b) => b.files); assert.equal(new Set(files).size, files.length);
  for (const b of real) { assert.ok(b.title && b.category && b.source.url && b.license.status); assert.ok(licenseOk(b), `${b.id}: redistributable without a verified license`); }
});
// Only books whose license was verified are committed: each must be a catalog entry with a checksum-matching, openable PDF, and nothing else may be tracked.
const open = real.filter((b) => b.license.redistributable === true), booksDir = new URL('../learning/library/books/', import.meta.url);
test('no book files are tracked by git except verified redistributable ones', () => {
  const tracked = execSync('git ls-files -co --exclude-standard learning/library/books', { encoding: 'utf8' }).trim().split('\n').filter(Boolean).filter((f) => !f.endsWith('.gitkeep'));
  assert.deepEqual(tracked.sort(), open.flatMap((b) => b.files.map((f) => `learning/library/books/${f}`)).sort());
});
test('verified open books: file present, valid PDF, checksum and size match the recorded verification', () => {
  assert.ok(open.length >= 1);
  for (const b of open) for (const f of b.files) {
    const buf = readFileSync(new URL(f, booksDir)), v = b.license.verified;
    assert.equal(buf.subarray(0, 5).toString(), '%PDF-', `${f} is not a PDF`); assert.equal(createHash('sha256').update(buf).digest('hex'), v.sha256, `${f} checksum`); assert.equal(buf.length, v.bytes, `${f} size`);
    assert.equal(b.totalPagesHint, v.pages); if (b.source.sizeBytes != null) assert.equal(buf.length, b.source.sizeBytes, `${f} matches the size recorded at import`); assert.match(v.sourceUrl, /^https:\/\//); assert.match(b.license.status, /^(cc-by-sa(-4\.0)?|gfdl-[\d.]+)$/, `${b.id}: unexpected license status`); assert.ok(v.evidence.length > 40 && v.at);
  }
});
test('progress persists across instances, completion fields, percent', () => {
  const dir = mk(), a = createLibrary({ dir }); a.put(id, rec(), 0);
  const v = createLibrary({ dir }).view().books.find((b) => b.id === id).progress; assert.equal(v.percent, 5); assert.equal(v.notes, 'n');
  a.put(id, rec({ status: 'completed' }), 1); const c = a.load().books[id]; assert.equal(c.currentPage, 200); assert.ok(c.completedAt);
  assert.ok(existsSync(join(dir, 'progress', 'library.json.bak')));
});
test('stale revision and invalid input are rejected without changing data', () => {
  const dir = mk(), a = createLibrary({ dir }); a.put(id, rec(), 0);
  assert.throws(() => a.put(id, rec({ notes: 'clobber' }), 0), /changed elsewhere/);
  assert.throws(() => a.put(id, rec({ status: 'bogus' }), 1), /status/);
  assert.throws(() => a.put(id, rec({ currentPage: 300 }), 1), /exceeds/);
  assert.throws(() => a.put('nope', rec(), 1), /unknown/);
  assert.equal(a.load().books[id].notes, 'n');
});
test('corrupt progress file is never overwritten', () => {
  const dir = mk(); mkdirSync(join(dir, 'progress')); writeFileSync(join(dir, 'progress', 'library.json'), '{bad');
  assert.throws(() => createLibrary({ dir }).put(id, rec(), 0)); assert.equal(readFileSync(join(dir, 'progress', 'library.json'), 'utf8'), '{bad');
});
test('import is merge-only: keeps existing notes/status, adds new books and bookmarks', () => {
  const dir = mk(), a = createLibrary({ dir }); a.put(id, rec({ notes: 'mine' }), 0);
  const other = real[1].id, r = a.importMerge({ app: 'learning-library', books: { [id]: rec({ status: 'on_hold', notes: 'theirs', bookmarks: [{ page: 9, label: 'y' }] }), [other]: rec(), ghost: rec() } });
  assert.deepEqual([r.added, r.merged, r.skipped], [1, 1, 1]);
  const d = a.load().books; assert.equal(d[id].status, 'reading'); assert.match(d[id].notes, /mine[\s\S]*theirs/); assert.equal(d[id].bookmarks.length, 2); assert.ok(d[other]);
  assert.throws(() => a.importMerge({ app: 'x' }));
});
test('HTTP: list, save, file serving only for present catalog files, foreign origin blocked', async () => {
  const dir = mk(), f = real[0].files[0]; writeFileSync(join(dir, 'library', 'books', f), '%PDF-1.4 test');
  const srv = createApp(mk(), { library: createLibrary({ dir }) }); await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const u = `http://127.0.0.1:${srv.address().port}`;
  try {
    const list = await (await fetch(`${u}/api/library`)).json(); assert.equal(list.total, real.length); assert.equal(list.rows.length, Math.min(100, real.length)); assert.equal(list.stats.local, 1); // paged: only one page is sent
    const full = await (await fetch(`${u}/api/library?limit=500&av=local`)).json(); assert.equal(full.matched, 1); assert.equal(full.rows[0].availability, 'local');
    const put = (h = {}) => fetch(`${u}/api/library/progress/${id}`, { method: 'PUT', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify({ rev: 0, progress: rec() }) });
    assert.equal((await put({ origin: 'http://evil.example' })).status, 403); assert.equal((await put()).status, 200); assert.equal((await put()).status, 409);
    const ok = await fetch(`${u}/library/file/${id}`); assert.equal(ok.status, 200); assert.equal(ok.headers.get('content-type'), 'application/pdf');
    assert.equal((await fetch(`${u}/library/file/${real[1].id}`)).status, 404); assert.equal((await fetch(`${u}/library/file/..%2F..%2Fetc%2Fpasswd`)).status, 404);
    assert.equal((await fetch(`${u}/api/library/export`)).status, 200);
  } finally { srv.close(); }
});
test('UI assets are wired into the shell', () => {
  assert.match(readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'), /\/library\.js/);
  assert.match(readFileSync(new URL('../public/app.js', import.meta.url), 'utf8'), /#library', 'Learning Library'/);
});
