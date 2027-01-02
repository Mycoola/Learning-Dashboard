// Review-queue resolution, provisional entries, local file-hash matching, expanded-coverage invariants.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execSync } from 'node:child_process';
import { makeCategorizer, mergeCandidates, canonUrl } from '../src/catalog-import.mjs';
import { hashFileSync } from '../src/file-hash.mjs';
import { createLibrary } from '../src/library.mjs';
import { judge } from '../src/review-judge.mjs';

const lib = (f) => new URL(`../learning/library/${f}`, import.meta.url);
const books = JSON.parse(readFileSync(lib('catalog.json'), 'utf8')).books, cats = JSON.parse(readFileSync(lib('categories.json'), 'utf8')).categories;
const categorizer = makeCategorizer(cats), source = { name: 'o/r', url: 'https://github.com/o/r', commit: 'abc1234' };
const base = () => [{ id: 'kafka', title: 'Kafka: The Definitive Guide', author: 'Neha Narkhede', category: 'Databases', topics: [], formats: [], files: [], totalPagesHint: null, license: { status: 'link-only', redistributable: false, note: '' }, source: { name: 'a/b', url: 'https://github.com/a/b', path: 'README.md', commit: '1' }, url: 'https://a.example/kafka' }];
const cand = (o) => ({ title: 'Kafka: The Definitive Guide', author: 'Gwen Shapira', url: 'https://b.example/kafka', altUrls: [], formats: [], isbn: null, headingPath: [], type: 'book', repoPath: 'README.md', repoUrl: source.url, ...o });
const run = (bs, cs, review, extra = {}) => mergeCandidates(bs, cs, { source, categorizer, fallbackCategory: 'Databases', review, ...extra });
const item = (o) => ({ title: 'X', author: '', matches: ['x'], ...o });

test('judge: high-confidence merges/separations only; series and generic cases stay out of auto-merge', () => {
  const m = (title, author) => ({ id: 'm', title, author });
  assert.equal(judge(item({ title: 'Cracking the Coding Interview', author: 'Gayle Laakmann Mc Dowell' }), m('Cracking the Coding Interview', 'Gayle Laakmann McDowell')).decision, 'merge');
  assert.equal(judge(item({ title: 'Python Notes for Professionals', author: 'Compiled from StackOverflow Documentation' }), m('Python Notes for Professionals', 'GoalKicker.com (Stack Overflow Documentation)')).decision, 'merge');
  assert.equal(judge(item({ title: 'Calculus', author: 'Kenneth E. Iverson' }), m('Calculus', 'Gilbert Strang')).decision, 'separate');
  assert.equal(judge(item({ title: 'Think Java: How to Think Like a Computer Scientist', author: 'Allen B. Downey' }), m('How to Think Like a Computer Scientist', 'Peter Wentworth, Allen B. Downey')).decision, undefined); // series, not the same book
  assert.equal(judge(item({ title: 'Kafka: The Definitive Guide', author: 'Gwen Shapira' }), m('Kafka, The definitive Guide', 'Neha Narkhede')).decision, undefined);                              // co-authors: never auto-separated as unrelated
  assert.equal(judge(item({ title: 'Wikipedia', author: '' }), m('Wikipedia', '')).decision, undefined);                                                                                            // same generic title, different articles
  assert.equal(judge(item({ title: 'Algorithms, 4th Edition', author: 'Sedgewick' }), m('Algorithms (3rd ed.)', 'Sedgewick')).decision, undefined);
});
test('ambiguous candidate is kept as its own provisional entry; decisions resolve it without losing anything', () => {
  const bs = base(), q = [], c = () => [cand()];
  let st = run(bs, c(), q); assert.equal(bs.length, 2); assert.deepEqual(bs[1].possibleDuplicateOf, ['kafka']); assert.equal(q.length, 1); assert.equal(st.review, 1);
  const snapshot = JSON.stringify([bs, q]); run(bs, c(), q); assert.equal(JSON.stringify([bs, q]), snapshot);                    // idempotent while pending
  q[0].decision = 'separate'; run(bs, c(), q); assert.equal(bs.length, 2); assert.equal(bs[1].possibleDuplicateOf, undefined);       // kept, flag cleared
  const bs2 = base(), q2 = []; run(bs2, c(), q2); q2[0].decision = 'merge';
  st = run(bs2, c(), q2, { hasProgress: (id) => id === bs2[1].id }); assert.equal(bs2.length, 2); assert.equal(st.blocked, 1);        // progress on the provisional entry: merge refused
  const bs3 = base(), q3 = []; run(bs3, c(), q3); q3[0].decision = 'merge'; run(bs3, c(), q3);
  assert.equal(bs3.length, 1); assert.equal(bs3[0].alsoFrom.length, 1); assert.ok(bs3[0].altUrls.includes('https://b.example/kafka'));   // folded in as attribution
  const again = JSON.stringify(bs3); run(bs3, c(), q3); assert.equal(JSON.stringify(bs3), again);
});
test('local file-hash matching: git blob sha matches a renamed local file; filename matching still works without hashes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hash-')); mkdirSync(join(dir, 'library', 'books'), { recursive: true });
  const f = join(dir, 'library', 'books', 'my-own-name.pdf'); writeFileSync(f, '%PDF-1.4 hello hash');
  const h = hashFileSync(f); assert.equal(h.blob, execSync(`git hash-object ${JSON.stringify(f)}`, { encoding: 'utf8' }).trim());   // same value GitHub's tree API lists
  const mk = (extra) => ({ id: 'b1', title: 'B1', author: '', category: 'Computer Science', topics: [], formats: ['pdf'], files: [], totalPagesHint: null, license: { status: 'unverified-copyright', redistributable: false, note: '' }, source: { name: 'o/r', url: 'u', path: 'b1.pdf', commit: '1' }, ...extra });
  const put = (books) => writeFileSync(join(dir, 'library', 'catalog.json'), JSON.stringify({ books }));
  put([mk({ blobShas: { 'b1.pdf': h.blob } }), mk({ id: 'b2', title: 'B2', blobShas: { 'b2.pdf': '0'.repeat(40) } }), mk({ id: 'b3', title: 'B3', files: ['named.pdf'] })]); writeFileSync(join(dir, 'library', 'books', 'named.pdf'), 'other');
  const v = Object.fromEntries(createLibrary({ dir }).view().books.map((b) => [b.id, b.available]));
  assert.deepEqual(v, { b1: true, b2: false, b3: true });                                  // b1 by hash, b2 no match, b3 by file name (no hash needed)
  assert.ok(createLibrary({ dir }).file('b1') && !createLibrary({ dir }).file('b2'));
});
test('expanded coverage: freeCodeCamp courses, awesome sections, non-English entries carry language metadata', () => {
  assert.ok(books.filter((b) => b.source.name === 'freeCodeCamp/freeCodeCamp' || (b.alsoFrom || []).some((x) => x.name === 'freeCodeCamp/freeCodeCamp')).length >= 30);
  assert.ok(books.filter((b) => b.source.name === 'sindresorhus/awesome').length >= 200);
  const nonEn = books.filter((b) => b.language); assert.ok(nonEn.length > 1000); for (const b of nonEn) assert.match(b.language, /^[a-z]{2,3}(-[A-Z]{2})?$/);
  assert.ok(!books.some((b) => b.language === 'en'));
});
test('provisional entries and review queue are consistent', () => {
  const ids = new Set(books.map((b) => b.id)), q = JSON.parse(readFileSync(lib('review-queue.json'), 'utf8')).items;
  for (const b of books.filter((x) => x.possibleDuplicateOf)) for (const id of b.possibleDuplicateOf) assert.ok(ids.has(id), `${b.id} -> missing ${id}`);
  const pending = q.filter((i) => !i.decision), flagged = books.filter((b) => b.possibleDuplicateOf); assert.equal(pending.length, new Set(flagged.filter((b) => b.url).map((b) => canonUrl(b.url))).size + flagged.filter((b) => !b.url).length); // one pending item per flagged URL, none stale
  for (const i of q.filter((x) => x.decision)) assert.ok(['merge', 'separate'].includes(i.decision));
  for (const b of books.filter((x) => x.urlRepair)) assert.ok((b.altUrls || []).some((u) => canonUrl(u) === canonUrl(b.urlRepair.from)), `${b.id}: original URL not preserved`); // repairs keep the old URL
});
test('no binary book files are tracked, except the files of catalog entries with a verified redistributable license', () => {
  const cat = JSON.parse(readFileSync(new URL('../learning/library/catalog.json', import.meta.url), 'utf8')).books;
  const allowed = new Set(cat.filter((x) => x.license.redistributable === true && x.license.verified).flatMap((x) => x.files.map((f) => `learning/library/books/${f}`)));
  const tracked = execSync('git ls-files -co --exclude-standard', { encoding: 'utf8' }).split('\n').filter((f) => /\.(pdf|epub|mobi|djvu|rar|zip)$/i.test(f) || f.includes('.import-cache') || f.endsWith('.hash-cache.json'));
  assert.deepEqual(tracked.filter((f) => !allowed.has(f)), []);
});
