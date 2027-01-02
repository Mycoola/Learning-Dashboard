// Real-browser check of the Feeds tab against a local fixture feed server (real HTTP fetch path, sanitizer, paging, persistence across a server restart).
// Uses Playwright from the sibling jobs-dashboard install (no new dependency); skipped when it is not available.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server.mjs';
import { createFeeds } from '../src/feeds.mjs';

const PW = process.env.PLAYWRIGHT_MODULE || join(homedir(), 'Documents/repos/jobs-dashboard/node_modules/playwright-core/index.mjs');
const skip = existsSync(PW) ? false : 'playwright not installed';
const NOW = Date.now();
const item = (i) => `<item><title>Post ${String(i).padStart(2, '0')}</title><link>https://blog.example.com/p/${i}</link><guid>p${i}</guid><pubDate>${new Date(NOW - i * 3600e3).toUTCString()}</pubDate><description>Summary ${i}</description>${i === 0 ? '<content:encoded><![CDATA[<p>Full article <b>body</b> here.</p><script>window.__pwned=1</script><img src="x" onerror="window.__pwned=1">]]></content:encoded>' : ''}</item>`;
const RSS = `<?xml version="1.0"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>Fixture Blog</title><link>https://blog.example.com/</link>${Array.from({ length: 60 }, (_, i) => item(i)).join('')}</channel></rss>`;
const ATOM = `<feed xmlns="http://www.w3.org/2005/Atom"><title>Fixture Atom</title><entry><id>a1</id><title>Atom entry</title><link href="https://atom.example.com/1"/><updated>${new Date(NOW - 5 * 3600e3).toISOString()}</updated><summary>atom summary</summary></entry></feed>`;

const fixtureServer = () => { const s = http.createServer((req, res) => { if (req.url === '/blog.xml') { res.writeHead(200, { 'content-type': 'application/rss+xml' }); return res.end(RSS); } if (req.url === '/atom.xml') { res.writeHead(200, { 'content-type': 'application/atom+xml' }); return res.end(ATOM); } res.writeHead(404); res.end(); }).listen(0); after(() => { s.closeAllConnections(); s.close(); }); return s; };
const withBrowser = async (fn) => { const { chromium } = await import(PW), browser = await chromium.launch(); try { await fn(browser); } finally { await browser.close(); } };
const app = (dir) => { const feeds = createFeeds({ dir, allowPrivate: true }), srv = createApp(mkdtempSync(join(tmpdir(), 'ui-feeds-c-')), { feeds }).listen(0); return { feeds, srv, url: `http://127.0.0.1:${srv.address().port}` }; };

test('Feeds tab: OPML import, sync, paging, reading, bookmarks, notes, Library topics, restart persistence', { skip, timeout: 120000 }, async () => {
  const fx = fixtureServer(), fb = `http://127.0.0.1:${fx.address().port}`, dir = mkdtempSync(join(tmpdir(), 'ui-feeds-')); mkdirSync(dir, { recursive: true });
  const opml = join(dir, 'feedly.opml');
  writeFileSync(opml, `<?xml version="1.0"?><opml version="1.0"><body><outline text="Tech"><outline type="rss" text="Fixture Blog" xmlUrl="${fb}/blog.xml"/><outline type="rss" text="Fixture Atom" xmlUrl="${fb}/atom.xml"/></outline><outline text="Again"><outline type="rss" text="Blog dup" xmlUrl="${fb}/blog.xml/"/></outline><outline type="rss" text="Bad" xmlUrl="ftp://x.example.com/f"/></body></opml>`);
  let a = app(dir); after(() => { a.srv.closeAllConnections(); a.srv.close(); });
  await withBrowser(async (browser) => {
    const page = await browser.newPage(), errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${a.url}/#overview`); assert.ok(await page.locator('#nav a', { hasText: 'Feeds' }).count(), 'Feeds is in the main navigation');
    await page.locator('#nav a', { hasText: 'Feeds' }).click(); await page.getByText('No articles yet').waitFor();
    // import: preview first (nothing is imported yet), then import; same outcome as the old one-step import
    await page.getByRole('link', { name: /^Manage Feeds/ }).click(); await page.getByLabel('OPML file', { exact: true }).setInputFiles(opml); await page.locator('dialog .cards').waitFor();
    const pv = await page.locator('dialog .cards .card').allInnerTexts(); assert.match(pv.join('|'), /4\s*\nFeeds found.*\|2\s*\nCategories found.*\|2\s*\nNew subscriptions.*\|1\s*\nAlready subscribed.*\|1\s*\nInvalid entries/s);
    assert.equal((await (await fetch(`${a.url}/api/feeds/subscriptions`)).json()).total, 0, 'preview imports nothing');
    await page.locator('dialog').getByRole('button', { name: /^Import 2 new feeds/ }).click(); await page.getByText('Import finished').waitFor();
    const cards = await page.locator('dialog .cards .card').allInnerTexts(); assert.match(cards.join('|'), /2\s*\nImported.*\|1\s*\nAlready existing.*\|1\s*\nFailed.*\|0\s*\nSkipped/s);
    await page.getByText(/ftp:\/\/x.example.com\/f/).waitFor(); await page.locator('dialog').getByRole('button', { name: 'Done' }).click(); await page.waitForFunction(() => document.querySelectorAll('tbody tr').length === 2); assert.equal(await page.locator('tbody tr').count(), 2);
    // sync (real HTTP to the fixture server)
    await page.getByRole('button', { name: 'Refresh all' }).first().click(); await page.waitForFunction(() => /Last successful update: (just now|\d+ min)/.test(document.querySelector('.feeds-sync')?.textContent || ''), null, { timeout: 20000 });
    // list: first page of 50, then load more; categories in the rail
    await page.getByRole('link', { name: /^All Articles/ }).click(); await page.waitForFunction(() => document.querySelectorAll('.feeds-row').length === 50);
    assert.match(await page.locator('.feeds-meta').innerText(), /50 of 61 articles/); await page.getByRole('button', { name: 'Load more' }).click(); await page.waitForFunction(() => document.querySelectorAll('.feeds-row').length === 61);
    assert.ok(await page.locator('.feeds-rail a', { hasText: 'Tech' }).count());
    // search / status filters
    await page.getByLabel('Search articles').fill('atom entry'); await page.waitForFunction(() => document.querySelectorAll('.feeds-row').length === 1); await page.getByLabel('Search articles').fill('');
    await page.waitForFunction(() => document.querySelectorAll('.feeds-row').length === 50);
    // read: full content is sanitized, opening marks read, summary-only shows a link
    await page.locator('.feeds-row', { hasText: 'Post 00' }).locator('button').click(); await page.locator('.feed-body', { hasText: 'Full article body here.' }).waitFor();
    assert.equal(await page.evaluate(() => window.__pwned), undefined); assert.equal(await page.locator('.feed-body script, .feed-body [onerror]').count(), 0);
    await page.locator('.feeds-row.read', { hasText: 'Post 00' }).waitFor();
    await page.getByRole('button', { name: /Bookmark/ }).click(); await page.getByRole('button', { name: /Bookmark/ }).and(page.locator('[aria-pressed=true]')).waitFor();
    await page.getByLabel('Personal notes').fill('check the tradeoffs'); await page.getByLabel('Learning topic').fill('Rust'); await page.getByRole('button', { name: 'Save to Library' }).click(); await page.getByRole('button', { name: 'Update topic' }).waitFor();
    await page.locator('.feeds-row', { hasText: 'Post 03' }).locator('button').click(); await page.getByText('This feed only provides a summary.').waitFor();
    await page.getByRole('button', { name: /Read later/ }).click(); await page.getByRole('button', { name: /Read later/ }).and(page.locator('[aria-pressed=true]')).waitFor();
    // views
    await page.getByRole('link', { name: /^Bookmarks/ }).click(); await page.waitForFunction(() => document.querySelectorAll('.feeds-row').length === 1);
    await page.getByRole('link', { name: /^Read Later/ }).click(); await page.waitForFunction(() => document.querySelectorAll('.feeds-row').length === 1);
    await page.getByRole('link', { name: /^Saved to Library/ }).click(); await page.waitForFunction(() => document.querySelectorAll('.feeds-row').length === 1); await page.getByRole('button', { name: 'Rust (1)' }).waitFor();
    await page.getByRole('link', { name: /^Unread/ }).click(); await page.waitForFunction(() => /of 59 articles|59/.test(document.querySelector('.feeds-meta')?.textContent || '')); // 61 - 2 opened
    assert.deepEqual(errors, []);
  });
  // restart: new server + new feeds instance on the same directory
  a.feeds.flush(); a.srv.closeAllConnections(); a.srv.close(); a = app(dir);
  await withBrowser(async (browser) => {
    const page = await browser.newPage(); await page.goto(`${a.url}/#feeds/bookmarks`); await page.waitForFunction(() => document.querySelectorAll('.feeds-row').length === 1);
    await page.locator('.feeds-row button').click(); await page.locator('.feed-body', { hasText: 'Full article body here.' }).waitFor(); assert.equal(await page.getByLabel('Personal notes').inputValue(), 'check the tradeoffs'); assert.equal(await page.getByLabel('Learning topic').inputValue(), 'Rust');
    await page.goto(`${a.url}/#feeds/activity`); await page.getByText('Reading activity').first().waitFor(); assert.equal((await page.locator('.cards .card .n').first().innerText()), '2');
    await page.goto(`${a.url}/#feeds/manage`); await page.waitForFunction(() => document.querySelectorAll('tbody tr').length === 2);
    const dl = await page.evaluate(async () => (await fetch('/api/feeds/opml')).text()); assert.match(dl, /Fixture Blog/);
  });
});
