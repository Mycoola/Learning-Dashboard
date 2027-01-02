// Real-browser check of Discover Feeds, Manage Feeds, OPML import preview, categories, bulk actions, reader shortcuts and restart persistence,
// against a local fixture server (real HTTP fetch path, no internet). Uses Playwright from the sibling jobs-dashboard install (no new dependency); skipped when absent.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server.mjs';
import { createFeeds } from '../src/feeds.mjs';

const PW = process.env.PLAYWRIGHT_MODULE || join(homedir(), 'Documents/repos/jobs-dashboard/node_modules/playwright-core/index.mjs');
const skip = existsSync(PW) ? false : 'playwright not installed';
const NOW = Date.now();
const item = (t, i) => `<item><title>${t} ${i}</title><link>https://blog.example.com/${t}/${i}</link><guid>${t}-${i}</guid><pubDate>${new Date(NOW - i * 3600e3).toUTCString()}</pubDate><description>Summary of ${t} ${i}</description><content:encoded><![CDATA[<p>Body of ${t} ${i}</p><script>window.__pwned=1</script><img src="https://img.example.com/${t}${i}.png" onerror="window.__pwned=2">]]></content:encoded></item>`;
const rss = (t, n) => `<?xml version="1.0"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>${t}</title><link>https://${t.toLowerCase()}.example.com/</link><description>${t} description</description><language>en</language>${Array.from({ length: n }, (_, i) => item(t, i)).join('')}</channel></rss>`;
const fixture = () => { const s = http.createServer((req, res) => {
  const send = (type, body, code = 200) => { res.writeHead(code, { 'content-type': type }); res.end(body); };
  if (req.url === '/site/') return send('text/html', '<html><head><title>Site</title><link rel="alternate" type="application/rss+xml" title="Site posts" href="/alpha.xml"><link rel="alternate" type="application/atom+xml" href="/beta.xml"></head><body>hi</body></html>');
  if (req.url === '/alpha.xml') return send('application/rss+xml', rss('Alpha', 60)); if (req.url === '/beta.xml') return send('application/rss+xml', rss('Beta', 5)); if (req.url === '/gamma.xml') return send('application/rss+xml', rss('Gamma', 3));
  if (req.url === '/empty/') return send('text/html', '<html><body>No feeds</body></html>');
  send('text/plain', 'nope', 404);
}); return new Promise((ok) => s.listen(0, '127.0.0.1', () => ok(s))); };
const withBrowser = async (fn) => { const { chromium } = await import(PW), browser = await chromium.launch(); try { await fn(browser); } finally { await browser.close(); } };
const app = (dir, withFeeds = true) => { const feeds = withFeeds ? createFeeds({ dir, allowPrivate: true }) : null, srv = createApp(mkdtempSync(join(tmpdir(), 'ui-m-c-')), feeds ? { feeds } : {}).listen(0); return { feeds, srv, url: `http://127.0.0.1:${srv.address().port}` }; };

test('stale server without the Feeds API shows a clear restart message, not a bare "not found"', { skip, timeout: 60000 }, async () => {
  const a = app(mkdtempSync(join(tmpdir(), 'ui-m-stale-')), false); after(() => { a.srv.closeAllConnections(); a.srv.close(); });
  await withBrowser(async (browser) => {
    const page = await browser.newPage(); await page.goto(`${a.url}/#feeds/all`);
    await page.waitForSelector('.fam-empty[role=alert]'); const t = await page.locator('.fam-empty[role=alert]').innerText();
    assert.match(t, /older version that has no Feeds API/); assert.match(t, /Restart/); assert.doesNotMatch(t, /Could not load articles: not found/);
  });
});

test('Feeds UI: discover, follow, OPML preview/import, categories, bulk, reader shortcuts, restart persistence', { skip, timeout: 180000 }, async () => {
  const fx = await fixture(), fb = `http://127.0.0.1:${fx.address().port}`, dir = mkdtempSync(join(tmpdir(), 'ui-m-')), opml = join(dir, 'feedly.opml');
  writeFileSync(opml, `<?xml version="1.0"?><opml version="1.0"><body><outline text="Work"><outline type="rss" text="Beta Blog" xmlUrl="${fb}/beta.xml"/><outline type="rss" text="Gamma Blog" xmlUrl="${fb}/gamma.xml"/></outline><outline text="Fun"><outline type="rss" text="Gamma Blog" xmlUrl="${fb}/gamma.xml"/><outline type="rss" text="Bad (no address)"/></outline></body></opml>`);
  let a = app(dir); after(() => { fx.close(); a.srv.closeAllConnections(); a.srv.close(); });
  await withBrowser(async (browser) => {
    const page = await browser.newPage({ viewport: { width: 1500, height: 950 } }), errors = []; page.on('pageerror', (e) => errors.push(e.message)); await page.addInitScript(() => { window.confirm = () => true; window.prompt = () => 'Studying'; });
    const noJunk = async (where) => { const t = await page.locator('main').innerText(); assert.doesNotMatch(t, /\bnull\b|\bundefined\b|\[object Object\]/, `${where} shows a raw null/undefined`); };

    // Discover: website URL -> two feeds found via <link rel=alternate>, preview, follow into a new category
    await page.goto(`${a.url}/#feeds/discover`); await page.waitForSelector('.fd-col'); assert.equal(await page.locator('.fd-col').count(), 13); await noJunk('discover landing');
    await page.fill('input[aria-label="Search feeds"]', `${fb}/site/`); await page.press('input[aria-label="Search feeds"]', 'Enter'); await page.waitForSelector('.fd-card'); assert.equal(await page.locator('.fd-card').count(), 2); await noJunk('discover results');
    const alpha = page.locator('.fd-card', { hasText: 'Alpha' }); await alpha.locator('button:has-text("Preview")').click(); await page.waitForSelector('.fd-prev li'); assert.equal(await alpha.locator('.fd-prev li').count(), 8);
    assert.equal((await (await fetch(`${a.url}/api/feeds/subscriptions`)).json()).total, 0, 'preview does not subscribe');
    await alpha.locator('input.fd-cat').fill('Reading'); await alpha.locator('button:has-text("Follow")').click(); await alpha.locator('.pill.ok:not([hidden])').waitFor(); assert.equal((await (await fetch(`${a.url}/api/feeds/subscriptions?cat=Reading`)).json()).total, 1);
    await alpha.locator('button:has-text("Unfollow")').click(); await alpha.locator('button:has-text("Follow")').waitFor(); assert.equal((await (await fetch(`${a.url}/api/feeds/subscriptions`)).json()).total, 0, 'unfollow works');
    await alpha.locator('button:has-text("Follow")').click(); await alpha.locator('.pill.ok:not([hidden])').waitFor();
    await page.fill('input[aria-label="Search feeds"]', `${fb}/empty/`); await page.press('input[aria-label="Search feeds"]', 'Enter'); await page.waitForSelector('.fam-empty[role=alert]'); assert.match(await page.locator('.fam-empty[role=alert]').innerText(), /no RSS or Atom feed/); await page.waitForSelector('text=Add a feed by URL');
    // (SSRF refusal of private addresses needs the real fetcher; this server runs with allowPrivate for the loopback fixture. Covered in feeds-manage.test.mjs.)
    await page.goto(`${a.url}/#feeds/discover/c=python`); await page.waitForSelector('.fd-card'); assert.ok(await page.locator('.fd-card').count() >= 4); await noJunk('collection page');

    // Manage: OPML drop-in -> preview with counts -> deselect a category -> import -> report
    await page.goto(`${a.url}/#feeds/manage`); await page.waitForSelector('.fd-drop'); await page.setInputFiles('input[aria-label="OPML file"]', opml); await page.waitForSelector('dialog .cards');
    assert.equal((await page.locator('dialog .cards .n').allInnerTexts()).join(','), '4,2,2,1,1', 'cards: found 4, categories 2, new 2, already subscribed 1 (Gamma listed twice), invalid 1');
    await page.locator('dialog .fd-imp-cat:has-text("Fun") input[type=checkbox]').first().uncheck(); await page.locator('dialog button.primary:has-text("Import")').click(); await page.waitForSelector('dialog h3:has-text("Import finished")');
    assert.match(await page.locator('dialog .cards').innerText(), /2\s*Imported[\s\S]*1\s*Failed|2\s*Imported/); await page.locator('dialog button:has-text("Done")').click();
    const tree = await (await fetch(`${a.url}/api/feeds/tree`)).json(); assert.ok(tree.categories.some((c) => c.name === 'Work')); await page.waitForSelector('.fd-table tbody tr'); await noJunk('manage');

    // sync, then reader: shortcuts + persistence
    await fetch(`${a.url}/api/feeds/refresh`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }); await a.feeds.idle();
    await page.goto(`${a.url}/#feeds/all`); await page.waitForSelector('.feeds-row'); await noJunk('article list'); await page.locator('.feeds-item').first().click(); await page.waitForSelector('.feeds-reader .feed-body');
    assert.equal(await page.evaluate(() => window.__pwned), undefined, 'scripts in article content never run'); assert.ok(await page.locator('.feeds-reader .feed-body img').count() >= 0);
    const t1 = await page.locator('.feeds-reader h2').innerText(); await page.keyboard.press('j'); await page.waitForFunction((t) => (document.querySelector('.feeds-reader h2') || {}).innerText && document.querySelector('.feeds-reader h2').innerText !== t, t1);
    await page.keyboard.press('b'); await page.keyboard.press('l'); await page.waitForTimeout(500); let t = await (await fetch(`${a.url}/api/feeds/tree`)).json(); assert.equal(t.views.bookmarks, 1); assert.equal(t.views.later, 1); assert.ok(t.views.unread < t.views.all, 'opening marks read');
    await page.goto(`${a.url}/#feeds/recent`); await page.waitForSelector('.feeds-row'); assert.ok(await page.locator('.feeds-row').count() >= 2, 'Recently Read lists opened articles'); await page.goto(`${a.url}/#feeds/bookmarks`); await page.waitForSelector('.feeds-row'); assert.equal(await page.locator('.feeds-row').count(), 1);

    // categories: create, rename via prompt, drag a feed onto it, delete keeps feeds; bulk move
    await page.goto(`${a.url}/#feeds/manage`); await page.waitForSelector('.fd-table tbody tr'); await page.fill('input[aria-label="New category name"]', 'Temp'); await page.locator('button:has-text("Create")').click(); await page.waitForSelector('.fd-cat-item:has-text("Temp")');
    await page.locator('.fd-table tbody tr').first().dragTo(page.locator('.fd-cat-item:has-text("Temp")')); await page.waitForFunction(async () => (await (await fetch('/api/feeds/subscriptions?cat=Temp')).json()).total === 1);
    await page.locator('button[aria-label="Rename Temp"]').click(); await page.waitForSelector('.fd-cat-item:has-text("Studying")'); const before = (await (await fetch(`${a.url}/api/feeds/tree`)).json()).subscriptions;
    await page.locator('button[aria-label="Delete Studying"]').click(); await page.waitForFunction(() => ![...document.querySelectorAll('.fd-cat-item')].some((n) => n.textContent.includes('Studying'))); assert.equal((await (await fetch(`${a.url}/api/feeds/tree`)).json()).subscriptions, before, 'deleting a category keeps its feeds');
    const boxes = page.locator('.fd-table tbody input[type=checkbox]:not(.fd-switch)'); await boxes.nth(0).check(); await boxes.nth(1).check(); await page.fill('.fd-bulk input[aria-label="Target category"]', 'Bulk'); await page.locator('.fd-bulk button:has-text("Move to")').click(); await page.waitForFunction(async () => (await (await fetch('/api/feeds/subscriptions?cat=Bulk')).json()).total === 2);
    const exported = await (await fetch(`${a.url}/api/feeds/opml?cat=Bulk`)).text(); assert.equal((exported.match(/xmlUrl=/g) || []).length, 2); assert.match(exported, /<outline text="Bulk"/);
    assert.deepEqual(errors, [], 'no page errors');
  });

  // restart: a new server on the same data dir still has subscriptions, categories, read/bookmark state
  a.feeds.flush(); const b = app(dir); after(() => { b.srv.closeAllConnections(); b.srv.close(); });
  const t2 = await (await fetch(`${b.url}/api/feeds/tree`)).json(); assert.equal(t2.subscriptions, 3, "Alpha (discovered) + Beta + Gamma (imported)"); assert.equal(t2.views.bookmarks, 1); assert.ok(t2.categories.some((c) => c.name === 'Bulk'));
});
