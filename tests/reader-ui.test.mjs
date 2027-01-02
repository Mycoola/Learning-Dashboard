// Real-browser check of the in-dashboard reader, book import, repository-backed persistence (incl. server restart) and the one-time
// browser-data migration. Uses Playwright from the sibling jobs-dashboard install (no new dependency); skipped when it is not available.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server.mjs';
import { createLibrary } from '../src/library.mjs';
import { createProgress } from '../src/progress.mjs';

const PW = process.env.PLAYWRIGHT_MODULE || join(homedir(), 'Documents/repos/jobs-dashboard/node_modules/playwright-core/index.mjs');
const skip = existsSync(PW) ? false : 'playwright not installed';
const at = (pg, n) => pg.waitForFunction((v) => document.querySelector('[aria-label="Page number"]').value === String(v) && !document.querySelector('.reader-view[aria-busy]'), n);
const SHOTS = process.env.SHOT_DIR; // optional: screenshots for manual review
const lic = { status: 'unverified-copyright', redistributable: false, note: 'Verify before redistributing.' };
const book = (id, title, files = []) => ({ id, title, author: 'Ann Author', category: 'Programming Languages', topics: [], formats: ['pdf'], files, type: 'book', totalPagesHint: null, license: lic, source: { name: 'o/repo', url: 'https://github.com/o/repo', path: 'x.pdf', commit: 'abc1234' }, url: 'https://example.invalid/book' });

// A real n-page PDF (valid xref) whose page i contains "Chapter i" and "needle" on page 4 only.
const makePdf = (n) => {
  const objs = ['<</Type/Catalog/Pages 2 0 R>>', `<</Type/Pages/Kids[${Array.from({ length: n }, (_, i) => `${4 + i * 2} 0 R`).join(' ')}]/Count ${n}>>`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'];
  for (let i = 1; i <= n; i++) { const t = `BT /F1 36 Tf 60 400 Td (Chapter ${i}${i === 4 ? ' needle' : ''}) Tj ET`; objs.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 500]/Resources<</Font<</F1 3 0 R>>>>/Contents ${5 + (i - 1) * 2} 0 R>>`, `<</Length ${t.length}>>\nstream\n${t}\nendstream`); }
  let out = '%PDF-1.4\n'; const off = [];
  objs.forEach((o, i) => { off.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = out.length; out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${off.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
};

const setup = async () => {
  const dir = mkdtempSync(join(tmpdir(), 'reader-')); mkdirSync(join(dir, 'library', 'books'), { recursive: true });
  writeFileSync(join(dir, 'library', 'catalog.json'), JSON.stringify({ books: [book('py-notes', 'Python Notes'), book('no-file', 'Missing Book', ['Missing.pdf'])] }));
  const content = mkdtempSync(join(tmpdir(), 'reader-c-')); mkdirSync(join(content, 'egm', 'lessons'), { recursive: true });
  writeFileSync(join(content, 'egm', 'MISSION.md'), '# Mission: EGM\n'); for (const f of ['a.html', 'b.html']) writeFileSync(join(content, 'egm', 'lessons', f), `<title>Lesson ${f}</title><body>${f}</body>`);
  let srv, port = 0; const start = () => { srv = createApp(content, { library: createLibrary({ dir }), progress: createProgress({ dir }) }).listen(port, '127.0.0.1'); return srv; };
  start(); srv.once('listening', () => { port = srv.address().port; }); after(() => { srv.closeAllConnections(); srv.close(); });
  await new Promise((ok) => (srv.listening ? ok() : srv.once('listening', ok)));
  return { dir, url: () => `http://127.0.0.1:${srv.address().port}`, restart: async () => { srv.closeAllConnections(); await new Promise((ok) => srv.close(ok)); start(); await new Promise((ok) => srv.once('listening', ok)); } }; // same port: an open tab keeps working across a restart
};

test('reader: import, open, navigate, zoom, search, bookmarks, notes, resume, restart persistence, missing file', { skip, timeout: 120000 }, async () => {
  const { chromium } = await import(PW), app = await setup(), browser = await chromium.launch(), problems = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`); }); page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`)); page.on('requestfailed', (r) => problems.push(`failed: ${r.url()}`));
    page.on('response', (r) => { if (r.status() >= 400 && !/\/library\/file\//.test(r.url())) problems.push(`http ${r.status()}: ${r.url()}`); });

    // missing file: clear message, no reader, import offered (and an invalid file is refused with a clear message)
    await page.goto(`${app.url()}/#library/py-notes`); await page.getByRole('heading', { name: 'Python Notes' }).waitFor();
    assert.equal(await page.locator('main a[href^="http"]:visible').count(), 0);
    assert.doesNotMatch(await page.locator('main').innerText(), /null|undefined/);                                 // absent optional parts must not print as text                                   // no external URLs in the default view
    await page.getByText('Missing file (online source)').first().waitFor();
    await page.getByLabel('Choose your copy of this book').setInputFiles({ name: 'fake.pdf', mimeType: 'application/pdf', buffer: Buffer.from('not a pdf') });
    await page.getByText(/Import failed: not a valid PDF/).waitFor();
    await page.goto(`${app.url()}/#read/no-file`); await page.getByText(/no file in the local library/).waitFor();

    // import a real PDF, then it can be read
    await page.goto(`${app.url()}/#library/py-notes`); await page.getByRole('heading', { name: 'Python Notes' }).waitFor();
    await page.getByLabel('Choose your copy of this book').setInputFiles({ name: 'my.pdf', mimeType: 'application/pdf', buffer: makePdf(5) });
    await page.getByRole('link', { name: 'Start reading' }).click(); await page.getByLabel('Page number').waitFor();
    await page.getByText('of 5').waitFor(); assert.equal(await page.getByLabel('Page number').inputValue(), '1');
    await page.waitForFunction(() => document.querySelector('canvas').width > 300);
    await page.getByText('Saved', { exact: true }).waitFor();                                                      // opening starts the book

    // navigate: buttons, page field, keyboard
    await page.getByRole('button', { name: 'Next page' }).click(); await at(page, 2);
    await page.getByLabel('Page number').fill('4'); await page.getByLabel('Page number').press('Enter'); await at(page, 4);
    await page.locator('.reader-view').focus(); await page.keyboard.press('ArrowRight'); await at(page, 5);
    await page.waitForFunction(() => document.querySelector('[aria-label="Next page"]').disabled);
    await page.keyboard.press('ArrowLeft'); await at(page, 4);
    // zoom + fit
    const w0 = await page.locator('canvas').evaluate((c) => c.getBoundingClientRect().width);
    await page.getByRole('button', { name: 'Zoom in' }).click(); await page.waitForFunction((w) => document.querySelector('canvas').getBoundingClientRect().width > w * 1.1, w0);
    await page.getByRole('button', { name: 'Fit to width' }).click(); await page.waitForFunction((w) => Math.abs(document.querySelector('canvas').getBoundingClientRect().width - w) < 3, w0);
    await page.getByRole('button', { name: 'Fit whole page' }).click();
    // search (needle is only on page 4)
    await page.getByLabel('Search in document').fill('needle'); await page.getByLabel('Search in document').press('Enter');
    await page.getByText('Match 1 of 1 (page 4)').waitFor(); await at(page, 4);
    await page.getByLabel('Search in document').fill('zzzz'); await page.getByLabel('Search in document').press('Enter'); await page.getByText('No matches').waitFor();

    // bookmarks: add (named), rename, persist
    await page.getByLabel('Bookmark name').fill('Key chapter'); await page.getByRole('button', { name: 'Bookmark p.4' }).click();
    await page.getByLabel('Name of bookmark on page 4').waitFor(); await page.getByLabel('Name of bookmark on page 4').fill('Renamed'); await page.getByLabel('Name of bookmark on page 4').press('Tab');
    // page note + book note
    await page.getByLabel('Note for this page').fill('needle is here'); await page.getByRole('button', { name: 'Add note to p.4' }).click(); await page.getByLabel('Note on page 4', { exact: true }).waitFor();
    await page.getByLabel('Notes on this book').fill('overall thoughts'); await page.getByText('Saved', { exact: true }).waitFor({ timeout: 8000 });
    if (SHOTS) await page.screenshot({ path: join(SHOTS, 'reader-light.png') });
    const saved = JSON.parse(readFileSync(join(app.dir, 'progress', 'library.json'), 'utf8')).books['py-notes'];   // the file in the repo, not the browser
    assert.equal(saved.currentPage, 4); assert.equal(saved.totalPages, 5); assert.equal(saved.status, 'reading'); assert.equal(saved.bookmarks[0].label, 'Renamed'); assert.equal(saved.pageNotes[0].text, 'needle is here'); assert.equal(saved.notes, 'overall thoughts');

    // reload + new profile + server restart: resume on page 4 with everything intact
    await app.restart(); const fresh = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    await fresh.goto(`${app.url()}/#read/py-notes`); await fresh.getByText('of 5').waitFor();
    assert.equal(await fresh.getByLabel('Page number').inputValue(), '4'); assert.equal(await fresh.getByLabel('Name of bookmark on page 4').inputValue(), 'Renamed'); assert.equal(await fresh.getByLabel('Note on page 4', { exact: true }).inputValue(), 'needle is here'); assert.equal(await fresh.getByLabel('Notes on this book').inputValue(), 'overall thoughts');
    // edit + delete survive too
    await fresh.getByLabel('Note on page 4', { exact: true }).fill('edited'); await fresh.getByLabel('Note on page 4', { exact: true }).press('Tab'); await fresh.getByText('Saved', { exact: true }).waitFor();
    await fresh.getByRole('button', { name: 'Delete bookmark on page 4' }).click(); await fresh.getByText('Saved', { exact: true }).waitFor();
    const after2 = JSON.parse(readFileSync(join(app.dir, 'progress', 'library.json'), 'utf8')).books['py-notes']; assert.equal(after2.bookmarks.length, 0); assert.equal(after2.pageNotes[0].text, 'edited');
    await fresh.getByRole('button', { name: 'Mark this book as completed' }).click(); await fresh.getByText('Saved', { exact: true }).waitFor();

    // overview + library reflect persisted data
    await fresh.goto(`${app.url()}/#overview`); await fresh.locator('#overview-library .card').first().waitFor();
    assert.match(await fresh.locator('#overview-library').innerText(), /Books completed/); const stats = await fresh.locator('#overview-library .card .n').allInnerTexts(); assert.deepEqual(stats, ['2', '1', '0', '1', '0']);
    await fresh.goto(`${app.url()}/#library`); await fresh.locator('tbody tr').first().waitFor(); assert.match(await fresh.locator('tbody tr', { hasText: 'Python Notes' }).innerText(), /Completed[\s\S]*100%/);

    // a stale second tab cannot silently overwrite: the reader reports it
    const a = await browser.newPage(), c = await browser.newPage(); await a.goto(`${app.url()}/#read/py-notes`); await c.goto(`${app.url()}/#read/py-notes`); await a.getByText('of 5').waitFor(); await c.getByText('of 5').waitFor();
    await a.getByLabel('Notes on this book').fill('from tab A'); await a.getByText('Saved', { exact: true }).waitFor();
    await c.getByLabel('Notes on this book').fill('from tab C'); await c.getByText(/Not saved: this book was changed in another tab/).waitFor();
    assert.equal(JSON.parse(readFileSync(join(app.dir, 'progress', 'library.json'), 'utf8')).books['py-notes'].notes, 'from tab A');
    const expected = (p) => /http 400: .*\/api\/library\/upload\/py-notes\?ext=pdf$/.test(p) || p === 'console: Failed to load resource: the server responded with a status of 400 (Bad Request)'; // the deliberate invalid-file import
    assert.equal(problems.filter(expected).length, 2); assert.deepEqual(problems.filter((p) => !expected(p)), []);                  // no other console errors, failed requests or 4xx/5xx
  } finally { await browser.close(); }
});

test('reader: Markdown/text books, dark theme, narrow (mobile) layout', { skip, timeout: 90000 }, async () => {
  const { chromium } = await import(PW), app = await setup(), browser = await chromium.launch();
  try {
    const long = Array.from({ length: 400 }, (_, i) => `Line ${i + 1}: the quick brown fox`).join('\n');
    const r = await fetch(`${app.url()}/api/library/upload/py-notes?ext=md`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: `# Guide\n${long}` }); assert.equal(r.status, 200);
    const page = await browser.newPage({ viewport: { width: 390, height: 800 }, colorScheme: 'dark' }), errs = []; page.on('pageerror', (e) => errs.push(e.message));
    await page.goto(`${app.url()}/#read/py-notes`); await page.locator('.reader-text').waitFor();
    await page.waitForFunction(() => Number(document.querySelector('.reader-bar span.sub').textContent.slice(3)) > 3).catch(() => {});
    const total = Number((await page.getByText(/^of \d+$/).innerText()).slice(3)); assert.ok(total > 3, `text is split into pages (${total})`);
    await page.getByRole('button', { name: 'Next page' }).click(); await page.getByText('Saved', { exact: true }).waitFor({ timeout: 8000 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);      // no horizontal page overflow on mobile
    if (SHOTS) await page.screenshot({ path: join(SHOTS, 'reader-mobile-dark.png') });
    const saved = JSON.parse(readFileSync(join(app.dir, 'progress', 'library.json'), 'utf8')).books['py-notes']; assert.equal(saved.currentPage, 2);
    assert.deepEqual(errs, []);
  } finally { await browser.close(); }
});

test('lessons: completion is stored in the repository, survives restart/new profile, drives the Overview; one-time migration of browser data', { skip, timeout: 90000 }, async () => {
  const { chromium } = await import(PW), app = await setup(), browser = await chromium.launch();
  try {
    // pre-existing browser-only progress (what the dashboard stored before this change)
    const old = await browser.newContext(), page = await old.newPage(); await page.goto(`${app.url()}/#overview`); await page.getByRole('heading', { name: 'Overview' }).waitFor();
    await page.evaluate(() => { localStorage.setItem('learning-progress', JSON.stringify(['egm/a.html'])); localStorage.setItem('learning-embed:egm', JSON.stringify({ note: 'kept' })); });
    await page.reload(); await page.getByText('Your progress is still only in this browser.').waitFor();
    assert.doesNotMatch(await page.locator('main').innerText(), /null|undefined/);
    assert.equal(existsSync(join(app.dir, 'progress', 'lessons.json')), false);                                       // nothing written until the user migrates
    await page.getByRole('button', { name: 'Save browser progress to the repository' }).click(); await page.getByText(/Saved to the repository: 1 lesson/).waitFor();
    const file = () => JSON.parse(readFileSync(join(app.dir, 'progress', 'lessons.json'), 'utf8'));
    assert.deepEqual(Object.keys(file().done), ['egm/a.html']); assert.equal(file().embed.egm.note, 'kept'); assert.ok(file().migratedAt);
    assert.equal(await page.evaluate(() => localStorage.getItem('learning-progress')), '["egm/a.html"]');          // browser data is never deleted
    await page.reload(); await page.getByRole('heading', { name: 'Overview' }).waitFor(); assert.equal(await page.getByText('Your progress is still only in this browser.').count(), 0);
    const files = readdirSync(join(app.dir, 'progress')); const before = JSON.stringify(file().done);
    // migrating the same browser again changes nothing (idempotent); a second click is impossible (banner gone), so use the API directly
    const again = await (await fetch(`${app.url()}/api/progress/lessons/migrate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ done: ['egm/a.html'], embed: { egm: { note: 'kept' } } }) })).json(); assert.equal(again.changed, false); assert.equal(JSON.stringify(file().done), before); assert.deepEqual(readdirSync(join(app.dir, 'progress')), files);

    // complete a second lesson in the UI, verify track + Overview, restart server, brand-new browser profile
    await page.goto(`${app.url()}/#track/egm`); await page.getByLabel('Mark "Lesson b.html" complete').check(); await page.getByText('Marked complete').waitFor();
    await page.waitForFunction(() => document.querySelector('#nav a[href="#track/egm"] small').textContent === '100%');
    assert.deepEqual(Object.keys(file().done).sort(), ['egm/a.html', 'egm/b.html']); assert.equal(file().history.filter((h) => h.id === 'egm/b.html').length, 1);
    await app.restart(); const p2 = await (await browser.newContext()).newPage(); await p2.goto(`${app.url()}/#overview`); await p2.getByText('2 / 2').waitFor();
    assert.match(await p2.locator('main').innerText(), /Lessons completed[\s\S]*/); assert.equal(await p2.getByText('Continue learning').count(), 0);  // nothing left to continue
    await p2.goto(`${app.url()}/#track/egm`); assert.equal(await p2.getByLabel('Mark "Lesson a.html" complete').isChecked(), true);
    // un-complete works and is recorded; a failed save is reported, not faked
    await p2.getByLabel('Mark "Lesson a.html" complete').uncheck(); await p2.getByText('Marked incomplete').waitFor(); assert.deepEqual(Object.keys(file().done), ['egm/b.html']);
    await app.restart(); await p2.route('**/api/progress/lessons/toggle', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"disk full"}' }));
    await p2.reload(); await p2.getByLabel('Mark "Lesson a.html" complete').check(); await p2.getByText(/Progress was NOT saved: disk full/).waitFor();
    await p2.waitForFunction(() => !document.querySelector('input[aria-label="Mark \\"Lesson a.html\\" complete"]').checked);   // UI rolled back
  } finally { await browser.close(); }
});
