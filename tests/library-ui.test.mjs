// Real-browser checks of the Library / Overview / Review UI on a small fixture library (fast, deterministic).
// Uses Playwright from the sibling jobs-dashboard install (no new dependency); skipped when it is not available.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server.mjs';
import { createLibrary } from '../src/library.mjs';

const PW = process.env.PLAYWRIGHT_MODULE || join(homedir(), 'Documents/repos/jobs-dashboard/node_modules/playwright-core/index.mjs');
const skip = existsSync(PW) ? false : 'playwright not installed';
const lic = { status: 'link-only', redistributable: false, note: 'External link; license unverified.' };
const mk = (o) => ({ id: o.id, title: o.title, author: '', category: 'Computer Science', topics: [], formats: [], files: [], type: 'book', totalPagesHint: null, license: lic, source: { name: 'o/list', url: 'https://github.com/o/list', path: 'README.md', commit: 'abc1234' }, ...o });
const fixture = () => {
  const books = [
    mk({ id: 'local-book', title: 'Local Book', author: 'Ann Author', files: ['local-book.pdf'], formats: ['pdf'], license: { status: 'unverified-copyright', redistributable: false, note: 'x' } }),
    mk({ id: 'linked', title: 'Linked Resource', url: 'https://ok.example/linked', category: 'Databases', alsoFrom: [{ name: 'p/other', url: 'https://github.com/p/other', path: 'R.md', commit: '1' }] }),
    mk({ id: 'gone', title: 'Gone Resource', url: 'https://dead.example/a', archiveUrl: 'https://web.archive.org/web/2020/https://dead.example/a' }),
    mk({ id: 'german', title: 'Ein deutsches Buch', url: 'https://de.example/b', language: 'de' }),
    mk({ id: 'ed1', title: 'Versioned Book (1st ed.)', author: 'V Author', url: 'https://v.example/1' }),
    mk({ id: 'ed2', title: 'Versioned Book (2nd ed.)', author: 'V Author', url: 'https://v.example/2', versionOf: 'ed1' }),
    mk({ id: 'dup-a', title: 'Kafka Guide', author: 'N Narkhede', url: 'https://a.example/k' }),
    mk({ id: 'dup-b', title: 'Kafka Guide', author: 'G Shapira', url: 'https://b.example/k', possibleDuplicateOf: ['dup-a'] }),
    ...Array.from({ length: 130 }, (_, i) => mk({ id: `bulk-${i}`, title: `Bulk Item ${String(i).padStart(3, '0')}`, url: `https://bulk.example/${i}`, category: 'Mathematics' })),
  ];
  const queue = { items: [{ id: 'rq-1', key: 'b.example/k', title: 'Kafka Guide', author: 'G Shapira', source: 'o/list', url: 'https://b.example/k', matches: ['dup-a'], recommendation: 'separate', confidence: 'medium', explanation: 'authors differ (may be a truncated co-author list)', evidence: { match: { id: 'dup-a', title: 'Kafka Guide', author: 'N Narkhede' }, signals: [] } }, { id: 'rq-2', key: 'x', title: 'Decided', matches: ['dup-a'], decision: 'separate' }] };
  return { books, queue };
};
const setup = ({ emptyQueue = false } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'ui-lib-')), { books, queue } = fixture(); mkdirSync(join(dir, 'library', 'books'), { recursive: true });
  writeFileSync(join(dir, 'library', 'catalog.json'), JSON.stringify({ version: 1, books })); writeFileSync(join(dir, 'library', 'review-queue.json'), JSON.stringify(emptyQueue ? { items: [] } : queue));
  writeFileSync(join(dir, 'library', 'link-status.json'), JSON.stringify({ results: { 'dead.example/a': { s: 'dead', c: 404, at: new Date().toISOString(), class: 'unavailable' } } })); writeFileSync(join(dir, 'library', 'books', 'local-book.pdf'), '%PDF-1.4 x');
  const content = mkdtempSync(join(tmpdir(), 'ui-lib-c-')); mkdirSync(join(content, 'egm', 'lessons'), { recursive: true }); writeFileSync(join(content, 'egm', 'MISSION.md'), '# Mission: EGM\n'); writeFileSync(join(content, 'egm', 'lessons', '0001-a.html'), '<title>Lesson A</title>');
  const srv = createApp(content, { library: createLibrary({ dir }) }).listen(0); after(() => { srv.closeAllConnections(); srv.close(); });
  return { url: `http://127.0.0.1:${srv.address().port}`, srv };
};
const withBrowser = async (fn) => { const { chromium } = await import(PW), browser = await chromium.launch(); try { await fn(browser); } finally { await browser.close(); } };
const count = (page) => page.locator('p.sub', { hasText: /of \d+ resources/ }).first().innerText();

test('library list: stats, search, every filter, paging and the empty state', { skip, timeout: 90000 }, async () => {
  const { url } = setup();
  await withBrowser(async (browser) => {
    const page = await browser.newPage(); await page.goto(`${url}/#library`);
    await page.getByRole('heading', { name: 'Learning Library' }).waitFor(); await page.locator('tbody tr').first().waitFor();
    assert.equal(await page.locator('.card .n').first().innerText(), '138');                                   // unique resources, canonical count
    assert.match(await count(page), /^138 of 138 resources/); assert.equal(await page.locator('tbody tr').count(), 100);  // one page only
    await page.getByRole('button', { name: /Show more \(38 left\)/ }).click(); await page.waitForFunction(() => document.querySelectorAll('tbody tr').length === 138);
    await page.getByLabel('Search library').fill('kafka'); await page.waitForFunction(() => document.querySelectorAll('tbody tr').length === 2);
    await page.getByLabel('Possible duplicates').check(); await page.waitForFunction(() => document.querySelectorAll('tbody tr').length === 1); assert.match(await page.locator('tbody tr').innerText(), /possible duplicate/i);
    await page.getByLabel('Possible duplicates').uncheck(); await page.getByLabel('Search library').fill('');
    await page.getByLabel('All languages').selectOption('de'); await page.waitForFunction(() => document.querySelectorAll('tbody tr').length === 1); assert.match(await page.locator('tbody tr').innerText(), /Ein deutsches Buch/); assert.match(await page.locator('tbody tr').innerText(), /\(de\)/);
    await page.getByLabel('All languages').selectOption(''); await page.getByLabel('Any access').selectOption('unavailable'); await page.waitForFunction(() => document.querySelectorAll('tbody tr').length === 1); assert.match(await page.locator('tbody tr').innerText(), /Gone Resource/);
    await page.getByLabel('Any access').selectOption('local'); await page.waitForFunction(() => document.querySelectorAll('tbody tr').length === 1); assert.match(await page.locator('tbody tr').innerText(), /Local Book/);
    await page.getByLabel('Any access').selectOption(''); await page.getByLabel('All categories').selectOption('Databases'); await page.waitForFunction(() => document.querySelectorAll('tbody tr').length === 1);
    await page.getByLabel('All categories').selectOption(''); await page.getByLabel('All sources').selectOption('p/other'); await page.waitForFunction(() => document.querySelectorAll('tbody tr').length === 1);   // alsoFrom source counts
    await page.getByLabel('All sources').selectOption(''); await page.getByLabel('License review').check(); assert.match(await count(page), /of 138/);
    await page.getByLabel('Search library').fill('zzz-no-such-thing'); await page.getByText('No resources match.').waitFor();                                                                           // empty state
  });
});

test('detail page: archive link, language, possible duplicate, other editions, external link, not found', { skip, timeout: 90000 }, async () => {
  const { url } = setup();
  await withBrowser(async (browser) => {
    const page = await browser.newPage();
    await page.goto(`${url}/#library/gone`); await page.getByRole('heading', { name: 'Gone Resource' }).waitFor(); await page.getByText('About this resource').click();
    assert.equal(await page.getByRole('link', { name: 'Open archived copy' }).getAttribute('href'), 'https://web.archive.org/web/2020/https://dead.example/a');
    assert.match(await page.getByText(/Unavailable \(link dead\)/).first().innerText(), /dead/); assert.equal(await page.locator('main a[href^="http"]:visible').count(), 3); // only inside the opened About panel
    assert.match(await page.locator('#about-resource dd', { hasText: 'last check' }).innerText(), /last check: Unavailable \(link dead\)/);
    await page.goto(`${url}/#library/german`); await page.getByText('About this resource').click(); await page.getByText('book (de)').waitFor();
    await page.goto(`${url}/#library/dup-b`); await page.getByText(/Possible duplicate under review of/).waitFor(); await page.getByRole('link', { name: 'Kafka Guide' }).first().click(); await page.getByRole('heading', { name: 'Kafka Guide' }).waitFor(); assert.match(page.url(), /#library\/dup-a$/);
    await page.goto(`${url}/#library/ed2`); await page.getByText('Other editions:').waitFor(); await page.getByRole('link', { name: 'Versioned Book (1st ed.)' }).click(); await page.getByRole('heading', { name: 'Versioned Book (1st ed.)' }).waitFor();
    await page.goto(`${url}/#library/linked`); await page.getByRole('heading', { name: 'Linked Resource' }).waitFor(); await page.getByText('About this resource').click(); assert.equal(await page.getByRole('link', { name: 'Open link' }).getAttribute('href'), 'https://ok.example/linked'); assert.match(await page.locator('#about-resource dd', { hasText: 'o/list' }).first().innerText(), /o\/list/); assert.match(await page.locator('#about-resource dd', { hasText: 'p/other' }).innerText(), /p\/other/);
    await page.goto(`${url}/#library/local-book`); await page.getByRole('link', { name: 'Start reading' }).waitFor();
    await page.goto(`${url}/#library/does-not-exist`); await page.getByRole('heading', { name: 'Not found' }).waitFor();
  });
});

test('review page: pending items with evidence and links; empty state', { skip, timeout: 90000 }, async () => {
  const a = setup();
  await withBrowser(async (browser) => {
    const page = await browser.newPage(); await page.goto(`${a.url}/#library-review`);
    await page.getByRole('heading', { name: 'Review queue' }).waitFor(); assert.equal(await page.locator('tbody tr').count(), 1);
    const row = await page.locator('tbody tr').innerText(); assert.match(row, /separate/); assert.match(row, /medium confidence/); assert.match(row, /truncated co-author list/);
    assert.match(await page.locator('p.sub').first().innerText(), /1 ambiguous.*1 kept separate/s);
    await page.locator('tbody tr').getByRole('link', { name: 'Kafka Guide' }).first().click(); await page.getByRole('heading', { name: 'Kafka Guide' }).waitFor();
    await page.goto(`${a.url}/#library`); await page.getByRole('link', { name: /Review queue \(1\)/ }).click(); await page.getByRole('heading', { name: 'Review queue' }).waitFor();
    const b = setup({ emptyQueue: true }); await page.goto(`${b.url}/#library-review`); await page.getByText('No ambiguous matches are waiting for review.').waitFor();
  });
});

test('loading, error and retry states; review and list failures are visible', { skip, timeout: 90000 }, async () => {
  const { url } = setup();
  await withBrowser(async (browser) => {
    const page = await browser.newPage();
    await page.route('**/api/library?*', async (r) => { await new Promise((ok) => setTimeout(ok, 600)); r.continue(); });
    await page.goto(`${url}/#library`); await page.getByText('Loading…').waitFor(); await page.locator('tbody tr').first().waitFor();          // loading state, then data
    await page.unroute('**/api/library?*'); await page.route('**/api/library?*', (r) => r.abort());
    await page.goto(`${url}/#overview`); await page.goto(`${url}/#library`); await page.getByRole('alert').filter({ hasText: 'Library could not be loaded.' }).waitFor();   // error state
    await page.unroute('**/api/library?*'); await page.getByRole('button', { name: 'Retry' }).click(); await page.locator('tbody tr').first().waitFor();       // retry recovers
    await page.route('**/api/library/review', (r) => r.fulfill({ status: 500, body: '{"error":"boom"}', contentType: 'application/json' }));
    await page.goto(`${url}/#library-review`); await page.getByRole('alert').filter({ hasText: 'Review queue could not be loaded.' }).waitFor();
  });
});

test('overview totals, existing tracks, navigation and mobile layout', { skip, timeout: 90000 }, async () => {
  const { url } = setup();
  await withBrowser(async (browser) => {
    const page = await browser.newPage({ viewport: { width: 375, height: 700 } }); await page.goto(`${url}/#overview`);
    const box = page.locator('#overview-library'); await box.waitFor(); assert.equal(await box.locator('.card .n').first().innerText(), '138');
    await page.locator('a.card', { hasText: 'EGM' }).waitFor();                                                                                      // existing track still listed
    const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    assert.ok(await noOverflow(), 'overview overflows horizontally on mobile');
    await page.goto(`${url}/#library`); await page.locator('tbody tr').first().waitFor(); assert.ok(await noOverflow(), 'library overflows horizontally on mobile');
    await page.goto(`${url}/#library/linked`); await page.getByRole('heading', { name: 'Linked Resource' }).waitFor(); assert.ok(await noOverflow(), 'detail overflows horizontally on mobile');
    await page.goto(`${url}/#library-review`); await page.getByRole('heading', { name: 'Review queue' }).waitFor(); assert.ok(await noOverflow(), 'review overflows horizontally on mobile');
    await page.goto(`${url}/#overview`); await page.locator('a.card', { hasText: 'EGM' }).click(); await page.getByText('Lesson A').first().waitFor();       // track navigation still works
  });
});
