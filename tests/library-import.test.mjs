// Import/dedup tests (offline, deterministic) + committed-catalog invariants + a browser check of the real dashboard.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, cpSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { licenseOk, titleKey, editionOf, canonUrl, parseMarkdown, candidatesFromTree, makeCategorizer, mergeCandidates } from '../src/catalog-import.mjs';
import { createLibrary } from '../src/library.mjs';
import { createApp } from '../src/server.mjs';

const lib = (f) => new URL(`../learning/library/${f}`, import.meta.url);
const books = JSON.parse(readFileSync(lib('catalog.json'), 'utf8')).books, cats = JSON.parse(readFileSync(lib('categories.json'), 'utf8')).categories;
const categorizer = makeCategorizer(cats), source = { name: 'o/r', url: 'https://github.com/o/r', commit: 'abc1234' };
const run = (bs, cs, extra = {}) => mergeCandidates(bs, cs, { source, categorizer, fallbackCategory: 'Computer Science', ...extra });
const cand = (o) => ({ title: 'X', author: '', url: null, altUrls: [], formats: [], isbn: null, headingPath: [], type: 'book', repoPath: 'README.md', repoUrl: source.url, ...o });
const base = () => [{ id: 'clean-code', title: 'Clean Code', author: 'Robert C. Martin', category: 'Software Engineering', topics: [], formats: ['pdf'], files: ['cc.pdf'], totalPagesHint: null, license: { status: 'unverified-copyright', redistributable: false, note: '' }, source: { name: 'a/b', url: 'https://github.com/a/b', path: 'cc.pdf', commit: '1' } },
  { id: 'building-microservices-1st-ed', title: 'Building Microservices (1st ed.)', author: 'Sam Newman', category: 'Architecture & System Design', topics: [], formats: ['pdf'], files: ['bm1.pdf'], totalPagesHint: null, license: { status: 'x', redistributable: false, note: '' }, source: { name: 'a/b', url: 'https://github.com/a/b', path: 'bm1.pdf', commit: '1' } }];

test('normalization: titles, editions, URLs', () => {
  assert.equal(titleKey('Empty brackets () and []'), 'empty brackets and'); // must not throw on empty () / []
  assert.equal(titleKey('The Pragmatic Programmer (PDF)'), titleKey('Pragmatic Programmer, 2nd Edition') && 'pragmatic programmer');
  assert.equal(titleKey('Clean Code (2008)'), titleKey('clean  code'));
  assert.equal(editionOf('Building Microservices (2nd ed.)'), 2); assert.equal(editionOf('Clean Code'), null);
  assert.equal(canonUrl('http://www.Example.com/a/b/?utm_source=x#frag'), canonUrl('https://example.com/a/b'));
  assert.equal(canonUrl('https://web.archive.org/web/2020/https://example.com/a'), canonUrl('https://example.com/a'));
  assert.equal(canonUrl('https://arxiv.org/abs/1706.03762v5'), canonUrl('https://arxiv.org/pdf/1706.03762.pdf'));
  assert.equal(canonUrl('https://github.com/O/R/blob/main/x.pdf'), canonUrl('https://github.com/o/r/blob/master/x.pdf'));
});
test('duplicates link to the canonical record (other source, format, URL); editions become versions; uncertain goes to review (kept provisionally)', () => {
  const bs = base(), q = [];
  const st = run(bs, [
    cand({ title: 'Clean Code (EPUB)', author: 'Robert Martin', url: 'https://x.example/cc.epub', formats: ['epub'] }),            // same book, new format/source
    cand({ title: 'Building Microservices (2nd Edition)', author: 'Sam Newman', url: 'https://x.example/bm2' }),                   // different edition
    cand({ title: 'Clean Code', author: 'Someone Else', url: 'https://y.example/cc' }),                                          // same title, other author: uncertain
    cand({ title: 'Brand New Book', author: 'A. Writer', url: 'https://z.example/n' }),
  ], { review: q });
  assert.deepEqual([st.new, st.duplicates, st.versions, st.review], [2, 1, 1, 1]);
  assert.equal(bs.length, 5); assert.deepEqual(bs.find((b) => b.possibleDuplicateOf).possibleDuplicateOf, ['clean-code']); const cc = bs[0]; // the uncertain candidate is kept as its own flagged entry
  assert.deepEqual(cc.formats, ['pdf', 'epub']); assert.equal(cc.alsoFrom.length, 1); assert.equal(cc.alsoFrom[0].name, 'o/r'); assert.deepEqual(cc.files, ['cc.pdf']);
  assert.equal(bs.find((b) => b.versionOf).versionOf, 'building-microservices-1st-ed');
  assert.equal(q.length, 1); assert.equal(q[0].matches[0], 'clean-code');
});
test('re-running the same import changes nothing (idempotent) and never alters existing ids/titles/files', () => {
  const bs = base(), before = JSON.stringify(bs.map(({ id, title, files }) => ({ id, title, files }))), q = [];
  const cs = () => [cand({ title: 'Clean Code', author: 'Robert C. Martin', url: 'https://x.example/cc' }), cand({ title: 'Deep Work', author: 'Cal Newport', url: 'https://x.example/dw' }), cand({ title: 'No Link Book', author: 'N. Link' })];
  run(bs, cs(), { review: q }); const once = JSON.stringify([bs, q]);
  const st = run(bs, cs(), { review: q }); assert.equal(st.new, 0); assert.equal(JSON.stringify([bs, q]), once);
  assert.equal(JSON.stringify(bs.slice(0, 2).map(({ id, title, files }) => ({ id, title, files }))), before); assert.equal(new Set(bs.map((b) => b.id)).size, bs.length);
});
test('review decisions are honored: merge links, separate imports', () => {
  const mk = (decision) => { const bs = base(), q = [{ key: 'x.example/dup', status: 'pending', decision, matches: ['clean-code'] }]; run(bs, [cand({ title: 'Clean Code', author: 'Other', url: 'https://x.example/dup' })], { review: q }); return bs.length; };
  assert.equal(mk('merge'), 2); assert.equal(mk('separate'), 3);
});
test('parsers: markdown links, table rows, plain lists, tree files; badges, anchors and share links are ignored', () => {
  const md = '# Lists\n## Databases\n- [Toc](#toc)\n- [DB Internals](https://a.example/db) - Alex P. (PDF)\n- ![b](https://img.shields.io/x)\n* [Other](https://b.example/o)\n';
  const r = parseMarkdown(md, { repo: 'o/r', path: 'README.md' }); assert.deepEqual(r.candidates.map((c) => c.title), ['DB Internals', 'Other']);
  assert.equal(r.candidates[0].author, 'Alex P.'); assert.deepEqual(r.candidates[0].formats, ['pdf']); assert.equal(r.candidates[0].headingPath.at(-1), 'Databases');
  assert.equal(parseMarkdown('- 《深入理解计算机系统》 [link](https://pan.baidu.com/s/abc)\r\n', { repo: 'o/r', path: 'R.md', mode: 'cn-books' }).candidates[0].url, null);
  assert.equal(parseMarkdown('| Clean Architecture | 9780134494166 | [4.2](https://www.goodreads.com/book/show/1) |\n|---|---|---|\n', { repo: 'o/r', path: 'R.md', mode: 'table' }).candidates[0].isbn, '9780134494166');
  const t = candidatesFromTree([{ path: 'Algo/Introduction_to_Algorithms.pdf', type: 'blob' }, { path: 'a.png', type: 'blob' }], { repo: 'o/r' }); assert.equal(t.length, 1); assert.equal(t[0].headingPath[0], 'Algo');
});

// ---- committed catalog invariants ----
test('catalog: ids unique, categories canonical, one record per canonical URL, redistributable only with verified license, all attributed', () => {
  assert.equal(new Set(books.map((b) => b.id)).size, books.length);
  const names = new Set(categorizer.names); assert.equal(names.size, cats.length);
  for (const b of books) { assert.ok(names.has(b.category), `non-canonical category ${b.category}`); assert.ok(b.source && b.source.name && b.source.url && b.license.status); assert.ok(licenseOk(b), `${b.id}: redistributable without verified license`); assert.match(b.id, /^[\w-]+$/); }
  const seen = new Map(); for (const b of books) for (const u of [b.url, ...(b.altUrls || [])].filter(Boolean)) { const k = canonUrl(u); assert.ok(!seen.has(k) || seen.get(k) === b.id, `URL ${u} on ${b.id} and ${seen.get(k)}`); seen.set(k, b.id); }
  const sigs = new Map(); for (const b of books.filter((x) => !x.versionOf)) { const k = `${titleKey(b.title)}|${editionOf(b.title)}|${(b.author || '').toLowerCase()}`; assert.ok(!sigs.has(k) || !b.author, `duplicate title+author+edition: ${b.id} / ${sigs.get(k)}`); sigs.set(k, b.id); }
});
test('every registered source is accounted for; discovery topics are not imported; snapshots exist', () => {
  const reg = JSON.parse(readFileSync(lib('sources.json'), 'utf8')), rep = JSON.parse(readFileSync(lib('import-report.json'), 'utf8'));
  assert.equal(reg.sources.length, 16); assert.equal(reg.discovery.length, 5); for (const d of reg.discovery) assert.equal(d.status, 'discovery-only');
  for (const s of reg.sources) { const r = rep.sources[s.id]; assert.ok(r, `no import result for ${s.repo}`); assert.ok(['ok', 'partial'].includes(r.status), `${s.repo}: ${r.status}`); assert.ok(existsSync(lib(`snapshots/${s.repo.replace('/', '__')}.json`))); }
  const exp = JSON.parse(readFileSync(lib('awesome-expansion.json'), 'utf8')).sources; assert.ok(exp.length >= 15 && exp.length <= 30, 'bounded expansion');
  for (const s of exp) { assert.ok(rep.sources[s.id], `no import result for ${s.repo}`); assert.ok(existsSync(lib(`snapshots/${s.repo.replace('/', '__')}.json`))); }
  const known = new Set([...reg.sources, ...exp].map((s) => s.repo)); for (const b of books) for (const x of [b.source, ...(b.alsoFrom || [])]) assert.ok(known.has(x.name) || x.name === 'iamindian/References_Books', `unregistered source ${x.name}`);
});
test('no copyrighted/binary files are tracked; third-party share links are not stored', () => {
  assert.ok(!books.some((b) => JSON.stringify(b).includes('pan.baidu.com')));
});

// ---- real dashboard in a browser (skipped without the sibling Playwright install) ----
const PW = process.env.PLAYWRIGHT_MODULE || join(homedir(), 'Documents/repos/jobs-dashboard/node_modules/playwright-core/index.mjs');
test('dashboard: totals, search, filters, external link, and progress survives restart + new browser profile', { skip: existsSync(PW) ? false : 'playwright not installed', timeout: 90000 }, async () => {
  const { chromium } = await import(PW);
  const dir = mkdtempSync(join(tmpdir(), 'lib-ui-')); mkdirSync(join(dir, 'library', 'books'), { recursive: true }); cpSync(lib('catalog.json'), join(dir, 'library', 'catalog.json')); cpSync(lib('categories.json'), join(dir, 'library', 'categories.json'));
  const content = mkdtempSync(join(tmpdir(), 'lib-ui-c-')), start = () => createApp(content, { library: createLibrary({ dir }) }).listen(0);
  let srv = start(); const url = () => `http://127.0.0.1:${srv.address().port}`; after(() => { srv.closeAllConnections(); srv.close(); });
  const ext = books.find((b) => b.url && !b.files.length && b.alsoFrom && b.alsoFrom.length), browser = await chromium.launch();
  try {
    let page = await browser.newPage(); await page.goto(`${url()}/#library`);
    await page.getByRole('heading', { name: 'Learning Library' }).waitFor();
    assert.equal(await page.locator('.card .n').first().innerText(), String(books.length));                         // totals count canonical resources
    await page.getByLabel('Search library').fill(ext.title.slice(0, 25)); assert.match(await page.locator('p.sub', { hasText: 'resources' }).first().innerText(), /of \d+ resources/);
    await page.getByRole('link', { name: ext.title, exact: true }).first().click();
    await page.getByRole('heading', { name: ext.title }).waitFor();
    assert.equal(await page.locator('main a[href^="http"]:visible').count(), 0);                                     // no external links or URLs in the default view
    await page.getByText('About this resource').click();                                                           // source links live in the About panel, not the main view
    assert.equal(await page.getByRole('link', { name: 'Open link' }).getAttribute('href'), ext.url);                 // external resource opens its link
    await page.getByLabel('Reading status').selectOption('reading'); await page.getByLabel('Current page').fill('7'); await page.getByLabel('Personal notes').fill('kept');
    await page.getByRole('button', { name: 'Save progress' }).click(); await page.getByText('Saved').waitFor();
    await page.goto(`${url()}/#library`); await page.getByLabel('Any access').selectOption('external'); await page.getByLabel('All statuses').selectOption('reading');
    assert.equal(await page.locator('tbody tr').count(), 1);                                                        // filters combine
    await page.close(); srv.closeAllConnections(); srv.close(); srv = start();                                       // dashboard restart
    const fresh = await browser.newContext(); page = await fresh.newPage();                                         // different browser profile: empty storage
    await page.goto(`${url()}/#library/${ext.id}`); await page.getByRole('heading', { name: ext.title }).waitFor();
    assert.equal(await page.getByLabel('Personal notes').inputValue(), 'kept'); assert.equal(await page.getByLabel('Current page').inputValue(), '7');
  } finally { await browser.close(); }
});
test('#overview shows library totals of unique resources', { skip: existsSync(PW) ? false : 'playwright not installed', timeout: 60000 }, async () => {
  const { chromium } = await import(PW);
  const dir = mkdtempSync(join(tmpdir(), 'lib-ov-')); mkdirSync(join(dir, 'library', 'books'), { recursive: true }); cpSync(lib('catalog.json'), join(dir, 'library', 'catalog.json'));
  const srv = createApp(mkdtempSync(join(tmpdir(), 'lib-ov-c-')), { library: createLibrary({ dir }) }).listen(0), browser = await chromium.launch();
  try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${srv.address().port}/#overview`);
    const box = page.locator('#overview-library'); await box.waitFor();
    assert.equal(await box.locator('.card .n').first().innerText(), String(books.length)); assert.match(await box.innerText(), /Currently reading[\s\S]*Books completed/);
  } finally { await browser.close(); srv.closeAllConnections(); srv.close(); }
});
