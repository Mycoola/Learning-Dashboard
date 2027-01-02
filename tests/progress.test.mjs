// Repository-backed lesson progress, one-time migration, book import (upload) and page notes. No browser needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProgress } from '../src/progress.mjs';
import { createLibrary } from '../src/library.mjs';
import { createApp } from '../src/server.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'prog-'));
const lic = { status: 'unverified-copyright', redistributable: false, note: 'x' };
const book = (id, files = []) => ({ id, title: `Book ${id}`, author: 'A', category: 'Programming Languages', topics: [], formats: ['pdf'], files, type: 'book', totalPagesHint: null, license: lic, source: { name: 'o/r', url: 'https://github.com/o/r', path: 'x.pdf', commit: 'abc' } });
const libDir = () => { const dir = tmp(); mkdirSync(join(dir, 'library', 'books'), { recursive: true }); writeFileSync(join(dir, 'library', 'catalog.json'), JSON.stringify({ books: [book('py', ['Py.pdf']), book('notes')] })); return dir; };
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
const serve = async (dir) => { const srv = createApp(tmp(), { library: createLibrary({ dir }), progress: createProgress({ dir }) }); await new Promise((ok) => srv.listen(0, '127.0.0.1', ok)); return { srv, base: `http://127.0.0.1:${srv.address().port}` }; };
const post = (base, path, body, headers = {}) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body) });

test('lesson progress persists across instances, is idempotent, and records history', () => {
  const dir = tmp(), a = createProgress({ dir });
  assert.deepEqual(a.toggle('qa/01.html', true), { rev: 1, changed: true });
  assert.equal(a.toggle('qa/01.html', true).changed, false);                       // repeat = no write, no duplicate history
  a.toggle('qa/02.html', true); a.toggle('qa/01.html', false);
  const s = createProgress({ dir }).get();                                           // "restart"
  assert.deepEqual(Object.keys(s.done), ['qa/02.html']); assert.equal(s.history.length, 3); assert.equal(s.history[0].id, 'qa/01.html'); assert.equal(s.history[0].on, false);
  assert.ok(existsSync(join(dir, 'progress', 'lessons.json.bak')));
  for (const bad of [['../x', true], ['a/b/c', true], ['a/b', 'yes'], [5, true]]) assert.throws(() => a.toggle(...bad), /invalid/);
});
test('corrupt lesson file is never overwritten', () => {
  const dir = tmp(); mkdirSync(join(dir, 'progress')); writeFileSync(join(dir, 'progress', 'lessons.json'), '{oops');
  assert.throws(() => createProgress({ dir }).toggle('a/b.html', true)); assert.equal(readFileSync(join(dir, 'progress', 'lessons.json'), 'utf8'), '{oops');
});
test('migration is merge-only, idempotent, validated, and leaves a recovery copy', () => {
  const dir = tmp(), p = createProgress({ dir }); p.toggle('egm/1.html', true);
  const portal = (o) => JSON.stringify({ sec: {}, ck: {}, quiz: {}, best: 0, ...o });
  p.setEmbed('qa', 'set', 'qaPortal.v1', portal({ sec: { a: 1 }, quiz: { q1: 'mine' }, best: 2 }));
  const data = { done: ['egm/1.html', 'qa/01.html', 'qa/01.html', '../evil', 42], embed: { qa: { 'qaPortal.v1': portal({ sec: { b: 1 }, quiz: { q1: 'theirs', q2: 'new' }, best: 5 }), extra: 'v' }, '..bad/': { k: 'v' } } };
  const r = p.migrate(data);
  assert.equal(r.addedLessons, 1); assert.equal(r.skippedLessons, 2); assert.equal(r.addedEmbedKeys, 1); assert.equal(r.mergedPortal, 1); assert.ok(r.migratedAt);
  const s = p.get(), q = JSON.parse(s.embed.qa['qaPortal.v1']);
  assert.deepEqual(Object.keys(s.done).sort(), ['egm/1.html', 'qa/01.html']);
  assert.deepEqual(q.sec, { a: 1, b: 1 }); assert.equal(q.quiz.q1, 'mine'); assert.equal(q.quiz.q2, 'new'); assert.equal(q.best, 5);   // existing answers win, best score is the max
  assert.ok(readdirSync(join(dir, 'progress')).some((f) => f.startsWith('lessons.pre-migration-')));
  const again = p.migrate(data); assert.equal(again.changed, false); assert.equal(again.addedLessons, 0); assert.equal(again.rev, r.rev);   // repeat changes nothing
  assert.throws(() => p.migrate({ nope: 1 }), /not browser lesson data/);
});
test('progress API: toggle/get/migrate over HTTP, cross-origin writes refused, bad input is a 400', async () => {
  const { srv, base } = await serve(libDir());
  try {
    assert.equal((await post(base, '/api/progress/lessons/toggle', { id: 'egm/1.html', on: true })).status, 200);
    assert.deepEqual(Object.keys((await (await fetch(`${base}/api/progress/lessons`)).json()).done), ['egm/1.html']);
    assert.equal((await post(base, '/api/progress/lessons/toggle', { id: 'egm/2.html', on: true }, { origin: 'http://evil.example' })).status, 403);
    assert.equal((await post(base, '/api/progress/lessons/toggle', { id: '../../etc/passwd', on: true })).status, 400);
    assert.equal((await post(base, '/api/progress/lessons/migrate', { done: ['qa/1.html'] })).status, 200);
    assert.equal((await post(base, '/api/progress/lessons/migrate', '{broken')).status, 400);
    assert.equal(Object.keys((await (await fetch(`${base}/api/progress/lessons`)).json()).done).length, 2);
  } finally { srv.closeAllConnections(); srv.close(); }
});

test('book import: valid PDF opens, invalid/unsupported/empty/duplicate/unknown are refused, nothing escapes books/', async () => {
  const dir = libDir(), { srv, base } = await serve(dir), up = (id, ext, body) => post(base, `/api/library/upload/${id}?ext=${ext}`, body, { 'content-type': 'application/octet-stream' });
  try {
    assert.equal((await fetch(`${base}/library/file/py`)).status, 404);                              // missing until imported
    const bad = await up('py', 'pdf', 'this is not a pdf'); assert.equal(bad.status, 400); assert.match((await bad.json()).error, /valid PDF/);
    assert.equal((await up('py', 'exe', PDF)).status, 400); assert.equal((await up('py', 'pdf', Buffer.alloc(0))).status, 400);
    assert.equal((await up('nope', 'pdf', PDF)).status, 404); assert.equal((await up('py', 'txt', Buffer.from([0, 1, 2, 3]))).status, 400);
    assert.equal((await up('py', 'md', Buffer.from([0xff, 0xfe, 0x41]))).status, 400);              // not UTF-8
    assert.equal((await post(base, '/api/library/upload/py?ext=pdf', PDF, { origin: 'http://evil.example' })).status, 403);
    assert.equal((await up('..%2F..%2Fetc', 'pdf', PDF)).status, 404);
    assert.ok(!existsSync(join(dir, 'library', 'books', 'Py.pdf')));                                 // refusals wrote nothing
    const ok = await up('py', 'pdf', PDF); assert.equal(ok.status, 200);
    const f = await fetch(`${base}/library/file/py`); assert.equal(f.headers.get('content-type'), 'application/pdf'); assert.deepEqual(Buffer.from(await f.arrayBuffer()), PDF);
    assert.equal((await up('py', 'pdf', PDF)).status, 409);                                          // never overwritten
    assert.equal((await up('py', 'md', Buffer.from('# hi'))).status, 409);
    assert.equal((await up('notes', 'md', Buffer.from('# Notes\nhello'))).status, 200);             // no catalog file name: stored as <id>.md
    assert.ok(existsSync(join(dir, 'library', 'books', 'notes.md'))); assert.match(await (await fetch(`${base}/library/file/notes`)).text(), /hello/);
    assert.equal((await (await fetch(`${base}/api/library/book/py`)).json()).book.availability, 'local');
    assert.ok(readdirSync(join(dir, 'library', 'books')).every((n) => !n.endsWith('.tmp')));
  } finally { srv.closeAllConnections(); srv.close(); }
});

test('page notes and bookmarks persist; invalid values are rejected without changing data', () => {
  const dir = libDir(), lib = createLibrary({ dir }), rec = (o = {}) => ({ status: 'reading', currentPage: 3, totalPages: 10, notes: '', bookmarks: [{ page: 2, label: 'Intro' }], pageNotes: [{ page: 3, text: 'remember this' }], ...o });
  lib.put('py', rec(), 0);
  const s = createLibrary({ dir }).load().books.py; assert.equal(s.pageNotes[0].text, 'remember this'); assert.equal(s.bookmarks[0].label, 'Intro');
  assert.throws(() => lib.put('py', rec({ bookmarks: [{ page: 99, label: 'x' }] }), 1), /bookmark page exceeds/);
  assert.equal(lib.put('py', rec({ pageNotes: [{ page: 1, text: '   ' }, { page: 2, text: 'kept' }] }), 1).books.py.pageNotes.length, 1);   // blank notes are dropped
  assert.throws(() => lib.put('py', rec(), 1), /changed elsewhere/);                                                                         // stale tab cannot overwrite
  const merged = lib.importMerge({ app: 'learning-library', books: { py: rec({ pageNotes: [{ page: 2, text: 'kept' }, { page: 5, text: 'new one' }] }) } });
  assert.equal(lib.load().books.py.pageNotes.length, 2); assert.equal(merged.merged, 1);                                                    // merge-only, no duplicates
});
