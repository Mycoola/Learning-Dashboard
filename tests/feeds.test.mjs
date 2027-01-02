import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server.mjs';
import { createFeeds, backoffMs } from '../src/feeds.mjs';
import { parseFeed, parseOpml, buildOpml, sanitizeHtml, canonFeedUrl, decodeBody } from '../src/feeds-parse.mjs';
import { checkFeedUrl, isBlockedIp, fetchFeed } from '../src/feeds-net.mjs';

const RSS = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>Blog &amp; Co</title><link>https://blog.example.com/</link>
<item><title>Full post</title><link>/p/1</link><guid>g-1</guid><pubDate>Mon, 01 Jan 2027 10:00:00 GMT</pubDate><dc:creator>Ann</dc:creator><category>rust</category><description>Short summary</description><content:encoded><![CDATA[<p>Full <b>body</b> text that is clearly longer than the summary, with enough words.</p><script>alert(1)</script><img src="/i.png" onerror="x()">]]></content:encoded></item>
<item><title>Summary only</title><link>https://blog.example.com/p/2</link><description>&lt;p&gt;Only a summary&lt;/p&gt;</description></item></channel></rss>`;
const ATOM = `<feed xmlns="http://www.w3.org/2005/Atom"><title>Atom Site</title><link href="https://atom.example.com/"/><entry><id>tag:x,1</id><title>Entry One</title><link rel="alternate" href="https://atom.example.com/1"/><updated>2027-01-02T08:00:00Z</updated><summary>sum</summary><content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>Hello <em>atom</em> world with a fairly long body for the reader.</p></div></content><author><name>Bob</name></author></entry></feed>`;
const RDF = `<?xml version="1.0"?><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>RDF Feed</title><link>https://rdf.example.com/</link></channel><item><title>Old style</title><link>https://rdf.example.com/a</link><dc:date>2026-12-30T00:00:00Z</dc:date><description>rdf desc</description></item></rdf:RDF>`;
const OPML = `<?xml version="1.0"?><opml version="1.0"><head><title>Feedly</title></head><body>
<outline text="Tech" title="Tech"><outline type="rss" text="Blog" title="Blog" xmlUrl="https://blog.example.com/feed" htmlUrl="https://blog.example.com"/><outline type="rss" text="Atom" xmlUrl="https://atom.example.com/atom.xml"/></outline>
<outline text="Learning"><outline type="rss" text="Blog again" xmlUrl="http://www.blog.example.com/feed/"/><outline text="Deep"><outline type="rss" text="Nested" xmlUrl="https://rdf.example.com/rdf"/></outline></outline>
<outline type="rss" text="Loose" xmlUrl="https://loose.example.com/rss"/><outline type="rss" text="Local" xmlUrl="http://localhost/feed"/><outline type="rss" text="Meta" xmlUrl="http://169.254.169.254/latest"/><outline type="rss" text="FTP" xmlUrl="ftp://x.example.com/f"/><outline type="rss" text="Empty"/></body></opml>`;
const BODIES = { 'https://blog.example.com/feed': RSS, 'https://atom.example.com/atom.xml': ATOM, 'https://rdf.example.com/rdf': RDF, 'https://loose.example.com/rss': 'HTML' };

const stub = (log = []) => async (url, { validators = {} }) => {
  log.push({ url, validators });
  if (url.includes('loose')) return { status: 404, headers: {}, body: Buffer.alloc(0), url };
  const b = BODIES[url] || BODIES[url.replace('http://www.', 'https://')]; if (!b) throw new Error('host not found');
  if (validators.etag === 'v1') return { status: 304, headers: {}, body: Buffer.alloc(0), url };
  return { status: 200, headers: { etag: 'v1', 'content-type': 'application/xml' }, body: Buffer.from(b), url };
};
const mk = (dir, log) => createFeeds({ dir, fetcher: stub(log), now: () => Date.parse('2027-01-02T12:00:00Z') });
const q = (o) => new URLSearchParams(o);

test('parses RSS 2.0, Atom (xhtml content) and RSS 1.0 feeds', () => {
  const r = parseFeed(RSS, 'https://blog.example.com/feed');
  assert.equal(r.title, 'Blog & Co'); assert.equal(r.items.length, 2);
  assert.equal(r.items[0].link, 'https://blog.example.com/p/1'); assert.equal(r.items[0].author, 'Ann'); assert.equal(r.items[0].hasFull, true); assert.deepEqual(r.items[0].tags, ['rust']);
  assert.equal(r.items[1].hasFull, false); assert.equal(r.items[1].summary, 'Only a summary');
  const a = parseFeed(ATOM, 'https://atom.example.com/atom.xml');
  assert.equal(a.items[0].title, 'Entry One'); assert.equal(a.items[0].author, 'Bob'); assert.match(a.items[0].html, /<em>atom<\/em>/); assert.equal(a.items[0].date, '2027-01-02T08:00:00.000Z');
  const d = parseFeed(RDF, 'https://rdf.example.com/rdf'); assert.equal(d.items[0].title, 'Old style'); assert.equal(d.items[0].date, '2026-12-30T00:00:00.000Z');
});
test('rejects non-feeds, ignores DTD entities, decodes declared charsets', () => {
  assert.throws(() => parseFeed('<html><body>hi</body></html>'), /web page/); assert.throws(() => parseFeed(''), /empty/); assert.throws(() => parseFeed('<foo/>'), /unsupported/);
  const bomb = `<?xml version="1.0"?><!DOCTYPE r [<!ENTITY a "AAAA"><!ENTITY b "&a;&a;&a;">]><rss><channel><title>&b;</title><item><title>t</title><link>https://e.com/1</link></item></channel></rss>`;
  assert.equal(parseFeed(bomb).title, '&b;'); // custom entities are never expanded
  assert.equal(decodeBody(Buffer.from([0x3c, 0x61, 0x3e, 0xe9, 0x3c, 0x2f, 0x61, 0x3e]), 'text/xml; charset=iso-8859-1'), '<a>é</a>');
  assert.throws(() => parseFeed('<rss><channel>' + '<item><title>x</title></item>'.repeat(10) + '</channel></rss>'.replace('</channel>', '') + '<a>'.repeat(70)), /nested too deeply/);
});
test('sanitizer strips scripts, handlers, unsafe URLs and tracking pixels; keeps safe markup', () => {
  const out = sanitizeHtml('<p onclick="x()">Hi <a href="javascript:alert(1)">bad</a> <a href=" JaVa\nscript:alert(1)">bad2</a> <a href="/ok">ok</a></p><script>alert(1)</script><iframe src="//e.com"></iframe><img src="https://t.example/p.gif" width="1" height="1"><img src="data:text/html,x"><img src="/i.png" onerror="x()"><style>p{}</style><!-- c --><div><b>unclosed', 'https://s.example/');
  assert.equal(out, '<p>Hi bad bad2 <a href="https://s.example/ok" target="_blank" rel="noopener noreferrer nofollow">ok</a></p><img src="https://s.example/i.png" alt="" loading="lazy" referrerpolicy="no-referrer"><div><b>unclosed</b></div>');
  assert.equal(sanitizeHtml('a < b && c > d'), 'a &lt; b &amp;&amp; c &gt; d'); assert.equal(sanitizeHtml('<scr<script>ipt>alert(1)</script>'), 'ipt&gt;alert(1)'); // stays inert text
  assert.ok(!/<script|onerror|javascript:/i.test(sanitizeHtml('<svg onload=alert(1)><a href="&#106;avascript:alert(1)">x</a></svg>')));
});
test('URL guard blocks local, private, metadata and odd-port targets', () => {
  for (const u of ['http://localhost/f', 'http://127.0.0.1/f', 'http://10.1.2.3/f', 'http://192.168.0.1/f', 'http://172.16.0.1/f', 'http://169.254.169.254/x', 'http://[::1]/f', 'http://[::ffff:127.0.0.1]/f', 'http://[fd00::1]/f', 'http://0.0.0.0/f', 'http://100.64.0.1/f', 'http://intranet/f', 'http://printer.local/f', 'ftp://a.example.com/f', 'file:///etc/passwd', 'http://u:p@a.example.com/f', 'http://a.example.com:22/f', 'not a url']) assert.throws(() => checkFeedUrl(u), undefined, u);
  for (const u of ['https://a.example.com/f', 'http://1.1.1.1/f', 'https://a.example.com:8443/f']) assert.ok(checkFeedUrl(u));
  assert.ok(isBlockedIp('::ffff:7f00:1')); assert.ok(!isBlockedIp('8.8.8.8')); assert.ok(!isBlockedIp('2606:4700::1111'));
});
test('canonical URLs: http/https, www, trailing slash, fragment and query order are one subscription', () => {
  const c = canonFeedUrl('https://www.Blog.example.com/feed/#x'); for (const u of ['http://blog.example.com/feed', 'https://blog.example.com:443/feed/']) assert.equal(canonFeedUrl(u), c);
  assert.equal(canonFeedUrl('https://a.com/f?b=2&a=1'), canonFeedUrl('https://a.com/f?a=1&b=2')); assert.notEqual(canonFeedUrl('https://a.com/f'), canonFeedUrl('https://a.com/g'));
});
test('OPML: folders, nesting, duplicates and failures are reported; export round-trips', () => {
  const list = parseOpml(OPML); assert.equal(list.length, 9);
  assert.deepEqual(list.find((s) => s.title === 'Nested').categories, ['Learning / Deep']);
  const dir = mkdtempSync(join(tmpdir(), 'feeds-')), f = mk(dir), r = f.importOpml(OPML);
  assert.equal(r.found, 9); assert.equal(r.added, 4); assert.equal(r.duplicates, 1); assert.equal(r.categoriesMerged, 1); assert.equal(r.invalidCount, 4);
  assert.deepEqual(r.invalid.map((x) => x.title).sort(), ['Empty', 'FTP', 'Local', 'Meta']); assert.ok(r.invalid.every((x) => x.reason));
  const blog = f.subscriptions(q({ q: 'blog.example.com/feed' })).rows[0]; assert.deepEqual(blog.categories.sort(), ['Learning', 'Tech']); // same feed in two folders = one subscription, both categories kept
  assert.equal(f.importOpml(OPML).added, 0); // re-import is idempotent
  const again = parseOpml(f.exportOpml()); assert.equal(again.length, 5); assert.deepEqual(again.filter((s) => s.title === 'Blog').map((s) => s.categories[0]).sort(), ['Learning', 'Tech']);
  assert.equal(parseOpml(buildOpml([{ title: 'A & "B"', xmlUrl: 'https://a.example.com/f?x=1&y=2', htmlUrl: '', categories: [] }]))[0].xmlUrl, 'https://a.example.com/f?x=1&y=2');
  assert.throws(() => f.importOpml('<rss/>'), /not an OPML/);
});
test('imports a large OPML (2,000 feeds) quickly and pages the subscription list', () => {
  const body = Array.from({ length: 2000 }, (_, i) => `<outline type="rss" text="Feed ${i}" xmlUrl="https://h${i % 50}.example.com/f/${i}"/>`).join('');
  const f = mk(mkdtempSync(join(tmpdir(), 'feeds-'))), t = Date.now(), r = f.importOpml(`<opml><body><outline text="Big">${body}</outline></body></opml>`);
  assert.equal(r.added, 2000); assert.ok(Date.now() - t < 5000); const p = f.subscriptions(q({ limit: 50, offset: 100 })); assert.equal(p.total, 2000); assert.equal(p.rows.length, 50);
  assert.equal(f.subscriptions(q({ q: 'feed 1999' })).total, 1);
});
test('sync: ingests articles, dedupes on re-sync, uses ETag, records failures, sanitizes content', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'feeds-')), log = [], f = mk(dir, log); f.importOpml(OPML);
  f.refresh(); await f.idle();
  const all = f.articles(q({ view: 'all' })); assert.equal(all.total, 4); // 2 rss + 1 atom + 1 rdf
  const st = f.syncStatus(); assert.equal(st.done, 4); assert.equal(st.failed, 1); assert.ok(st.lastSuccess); assert.equal(st.added, 4);
  const failing = f.subscriptions(q({ state: 'failing' })); assert.equal(failing.total, 1); assert.match(failing.rows[0].lastError, /404/);
  const post = all.rows.find((a) => a.title === 'Full post'), d = f.detail(post.id);
  assert.match(d.html, /<p>Full <b>body<\/b>/); assert.ok(!/script|onerror/.test(d.html)); assert.ok(d.html.includes('src="https://blog.example.com/i.png"')); assert.equal(post.full, true);
  const before = log.length; f.refresh(); await f.idle(); assert.equal(f.articles(q({ view: 'all' })).total, 4); assert.equal(f.syncStatus().added, 0); // no duplicates
  assert.ok(log.slice(before).some((c) => c.validators.etag === 'v1'), 'conditional request sent');
  assert.equal(f.articles(q({ view: 'latest' })).total, 3); // the RDF item is from 3 days before the fixed clock; dateless items count as first seen now
  assert.equal(f.articles(q({ q: 'entry one' })).total, 1); assert.equal(f.articles(q({ q: 'nomatchxyz' })).total, 0);
  assert.equal(f.articles(q({ sort: 'old' })).rows[0].title, 'Old style');
});
test('sync respects disabled / hidden feeds and the per-host and global concurrency bounds', async () => {
  let live = 0, max = 0; const perHost = new Map(); let hostMax = 0;
  const fetcher = async (url) => { live++; max = Math.max(max, live); const h = new URL(url).hostname; perHost.set(h, (perHost.get(h) || 0) + 1); hostMax = Math.max(hostMax, perHost.get(h)); await new Promise((r) => setTimeout(r, 15)); live--; perHost.set(h, perHost.get(h) - 1); return { status: 200, headers: {}, body: Buffer.from(RSS), url }; };
  const f = createFeeds({ dir: mkdtempSync(join(tmpdir(), 'feeds-')), fetcher, concurrency: 4, perHost: 2 });
  f.importOpml(`<opml><body>${Array.from({ length: 24 }, (_, i) => `<outline type="rss" text="F${i}" xmlUrl="https://${i < 12 ? 'same' : `h${i}`}.example.com/${i}"/>`).join('')}</body></opml>`);
  f.refresh(); await f.idle(); assert.ok(max <= 4 && max >= 2, `global max ${max}`); assert.ok(hostMax <= 2, `host max ${hostMax}`);
  const s = f.subscriptions(q({ limit: 5 })).rows; 
  const id = s[0].id; const before = f.articles(q({ view: 'all' })).total; assert.ok(before > 0);
  const res = []; await f.handle({ method: 'PATCH' }, null, new URL(`http://x/api/feeds/subscriptions/${id}`), (c, b) => res.push([c, b]), async () => ({ hidden: true })); assert.equal(res[0][0], 200);
  assert.ok(f.articles(q({ view: 'all' })).total < before); assert.ok(f.articles(q({ view: 'all', feed: id })).total > 0, 'hidden feed is still readable directly');
  await f.handle({ method: 'PATCH' }, null, new URL(`http://x/api/feeds/subscriptions/${id}`), () => {}, async () => ({ hidden: false, enabled: false })); const n = f.refresh(); assert.equal(n.queued, 23); await f.idle();
});
test('failures back off, honour Retry-After and recover', async () => {
  let mode = 'fail', t = Date.parse('2027-01-02T12:00:00Z'); const fetcher = async (url) => { if (mode === 'fail') throw new Error('connection refused'); if (mode === 'limit') return { status: 429, headers: { 'retry-after': '7200' }, body: Buffer.alloc(0), url }; return { status: 200, headers: {}, body: Buffer.from(ATOM), url }; };
  const f = createFeeds({ dir: mkdtempSync(join(tmpdir(), 'feeds-')), fetcher, now: () => t, intervalMs: 3600e3 }); f.importOpml('<opml><body><outline type="rss" text="A" xmlUrl="https://atom.example.com/atom.xml"/></body></opml>');
  const run = async () => { f.refresh(); await f.idle(); return f.subscriptions(q({})).rows[0]; };
  let r = await run(); assert.equal(r.failures, 1); assert.equal(r.state, 'failing'); assert.equal(f.due().length, 0); t += 1.25 * 3600e3; assert.equal(f.due().length, 1); // 1 h backoff + up to 10 % jitter
  mode = 'limit'; r = await run(); assert.equal(r.failures, 2); t += 3600e3; assert.equal(f.due().length, 0, 'Retry-After (2 h) extends the wait past the computed backoff'); t += 1.25 * 3600e3; assert.equal(f.due().length, 1);
  mode = 'ok'; t += 24 * 3600e3; r = await run(); assert.equal(r.failures, 0); assert.equal(r.state, 'ok'); assert.equal(f.articles(q({})).total, 1);
  const lo = () => 0, hi = () => 0.999999;
  assert.equal(backoffMs(1, 0, 1000, lo), 900); assert.ok(backoffMs(1, 0, 1000, hi) <= 1100); assert.equal(backoffMs(3, 0, 1000, () => 0.5), 4000); // doubling
  assert.ok(backoffMs(15, 0, 3600e3, hi) <= 864e5 * 1.1 && backoffMs(15, 0, 3600e3, lo) >= 864e5 * 0.9, 'capped near 24 h');
  assert.ok(backoffMs(20, 0, 3600e3, lo) >= 3 * 864e5 * 0.9, 'dead feeds are probed every ~3 days');
  assert.equal(backoffMs(1, 5000, 1000, hi), 5000, 'Retry-After is a floor'); assert.equal(backoffMs(1, 864e5, 1000, lo), 864e5);
});
test('reading state: read/unread, later, bookmarks, favorites, notes, library topics, activity, mark-all-read', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'feeds-')), f = mk(dir); f.importOpml(OPML); f.refresh(); await f.idle();
  const rows = f.articles(q({})).rows, [a, b, c] = rows;
  assert.equal(f.tree().views.unread, 4); f.patchArticle(a.id, { read: true }); assert.equal(f.tree().views.unread, 3); assert.equal(f.articles(q({ view: 'unread' })).total, 3);
  f.patchArticle(a.id, { read: false }); assert.equal(f.articles(q({ view: 'unread' })).total, 4);
  f.patchArticle(a.id, { later: true }); f.patchArticle(b.id, { bookmark: true, fav: true }); f.patchArticle(c.id, { note: 'remember this', topic: 'Rust' });
  assert.deepEqual([f.articles(q({ view: 'later' })).total, f.articles(q({ view: 'bookmarks' })).total, f.articles(q({ view: 'favorites' })).total, f.articles(q({ view: 'library' })).total], [1, 1, 1, 1]);
  assert.deepEqual(f.topics(), [{ name: 'Rust', count: 1 }]); assert.equal(f.articles(q({ view: 'library', topic: 'Rust' })).rows[0].id, c.id); assert.equal(f.detail(c.id).note, 'remember this');
  assert.equal(f.articles(q({ q: 'remember' })).total, 1, 'notes are searchable');
  assert.throws(() => f.patchArticle(a.id, { later: 'yes' }), /boolean/); assert.throws(() => f.patchArticle('deadbeef', { read: true }), /unknown article/); assert.throws(() => f.patchArticle(a.id, { note: 'x'.repeat(20001) }), /too long/);
  f.patchArticle(c.id, { note: '', topic: '' }); assert.equal(f.articles(q({ view: 'library' })).total, 0);
  const techUnread = f.articles(q({ view: 'unread', cat: 'Tech' })).total; assert.equal(f.markRead(q({ view: 'unread', cat: 'Tech' })).marked, techUnread); assert.equal(f.articles(q({ view: 'unread', cat: 'Tech' })).total, 0); assert.ok(techUnread > 0);
  f.markRead(q({ view: 'all' })); assert.equal(f.tree().views.unread, 0); const s = f.stats(); assert.equal(s.readToday, 4); assert.equal(s.streak, 1); assert.equal(s.byDay[13].read, 4); assert.equal(s.recent.length, 4);
});
test('persistence: subscriptions, state and cache survive a restart; corrupt files are never overwritten', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'feeds-')), f = mk(dir); f.importOpml(OPML); f.refresh(); await f.idle();
  const post = f.articles(q({})).rows.find((a) => a.title === 'Full post'); f.patchArticle(post.id, { read: true, bookmark: true, note: 'keep me', topic: 'Rust' }); f.patchArticle(f.articles(q({})).rows[1].id, { later: true }); f.flush();
  const g = mk(dir); g.init(); // "restart"
  assert.equal(g.subscriptions(q({})).total, 4); assert.equal(g.articles(q({})).total, 4); const p2 = g.articles(q({ view: 'bookmarks' })).rows[0];
  assert.equal(p2.id, post.id); assert.equal(p2.read, true); assert.equal(g.detail(post.id).note, 'keep me'); assert.equal(g.detail(post.id).html.includes('Full'), true); assert.equal(g.articles(q({ view: 'later' })).total, 1); assert.ok(g.syncStatus().lastSuccess);
  assert.equal(g.stats().readToday, 1); const state = join(dir, 'feeds', 'state.json'); assert.ok(existsSync(join(dir, 'feeds', 'subscriptions.json')));
  g.patchArticle(post.id, { fav: true }); g.flush(); assert.ok(existsSync(`${state}.bak`));
  writeFileSync(state, '{ not json'); const h = mk(dir); assert.throws(() => h.init()); assert.equal(readFileSync(state, 'utf8'), '{ not json', 'corrupt state is left untouched');
  assert.ok(!readdirSync(join(dir, 'feeds')).some((n) => n.endsWith('.tmp')));
});
test('articles that leave the feed window keep their snapshot when bookmarked; retention caps history', async () => {
  const items = (from, n) => Array.from({ length: n }, (_, i) => `<item><title>Post ${from + i}</title><link>https://h.example.com/${from + i}</link><guid>${from + i}</guid><pubDate>${new Date(Date.parse('2026-06-01T00:00:00Z') + (from + i) * 3600e3).toUTCString()}</pubDate><description>d</description></item>`).join('');
  let xml = `<rss><channel><title>H</title>${items(0, 120)}</channel></rss>`; const f = createFeeds({ dir: mkdtempSync(join(tmpdir(), 'feeds-')), fetcher: async (u) => ({ status: 200, headers: {}, body: Buffer.from(xml), url: u }), now: () => Date.parse('2027-01-02T12:00:00Z') });
  f.importOpml('<opml><body><outline type="rss" text="H" xmlUrl="https://h.example.com/feed"/></body></opml>'); f.refresh(); await f.idle();
  assert.equal(f.articles(q({})).total, 100); const oldest = f.articles(q({ sort: 'old', limit: 1 })).rows[0]; f.patchArticle(oldest.id, { bookmark: true });
  xml = `<rss><channel><title>H</title>${items(120, 30)}</channel></rss>`; f.refresh(); await f.idle();
  assert.equal(f.articles(q({})).total, 101, 'newest 100 plus the bookmarked old article'); assert.equal(f.articles(q({ view: 'bookmarks' })).rows[0].id, oldest.id);
});
test('fetchFeed: gzip, ETag 304, redirects, oversize/bomb/slow responses fail cleanly; the guarded fetcher never reaches loopback', async () => {
  let hits = 0; const srv = http.createServer((req, res) => {
    hits++;
    if (req.url === '/gz') { res.writeHead(200, { 'content-encoding': 'gzip', etag: '"e1"', 'content-type': 'application/rss+xml' }); return res.end(zlib.gzipSync(RSS)); }
    if (req.url === '/cond') { if (req.headers['if-none-match'] === '"e1"') { res.writeHead(304); return res.end(); } res.writeHead(200, { etag: '"e1"' }); return res.end(RSS); }
    if (req.url === '/r1') { res.writeHead(302, { location: '/gz' }); return res.end(); }
    if (req.url === '/meta') { res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data' }); return res.end(); }
    if (req.url === '/big') { res.writeHead(200); return res.end('x'.repeat(2_000_000)); }
    if (req.url === '/bomb') { res.writeHead(200, { 'content-encoding': 'gzip' }); return res.end(zlib.gzipSync(Buffer.alloc(20_000_000, 97))); }
    if (req.url === '/slow') return; res.writeHead(404); res.end();
  }).listen(0); const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const o = { allowPrivate: true }, g = await fetchFeed(`${base}/gz`, o); assert.equal(g.status, 200); assert.match(decodeBody(g.body, ''), /Blog &/); assert.equal(g.headers.etag, '"e1"');
    assert.equal((await fetchFeed(`${base}/cond`, { ...o, validators: { etag: '"e1"' } })).status, 304);
    assert.equal((await fetchFeed(`${base}/r1`, o)).url, `${base}/gz`);
    await assert.rejects(fetchFeed(`${base}/big`, { ...o, max: 1_000_000 }), /larger than/); await assert.rejects(fetchFeed(`${base}/bomb`, { ...o, max: 1_000_000 }), /decompress/);
    await assert.rejects(fetchFeed(`${base}/slow`, { ...o, timeout: 150 }), /timed out/);
    const before = hits; await assert.rejects(fetchFeed(`${base}/gz`), /not allowed/); await assert.rejects(fetchFeed('http://localtest.me:80/x'), /./); assert.equal(hits, before, 'the guarded fetcher never touched the loopback server');
  } finally { srv.closeAllConnections(); srv.close(); }
});
test('HTTP API: import, refresh, browse, state, OPML export and cross-site write protection', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'feeds-')), feeds = mk(dir), s = createApp(mkdtempSync(join(tmpdir(), 'learn-')), { feeds }).listen(0), base = `http://127.0.0.1:${s.address().port}`;
  const j = async (path, init) => { const r = await fetch(base + path, init); return { status: r.status, body: await r.json().catch(() => null), res: r }; };
  try {
    const imp = await j('/api/feeds/import', { method: 'POST', body: OPML }); assert.equal(imp.status, 200); assert.equal(imp.body.added, 4);
    assert.equal((await j('/api/feeds/import', { method: 'POST', body: '<nope/>' })).status, 400);
    assert.equal((await j('/api/feeds/refresh', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).body.queued, 4); await feeds.idle();
    const list = await j('/api/feeds/articles?view=all&limit=2'); assert.equal(list.body.total, 4); assert.equal(list.body.rows.length, 2);
    const id = list.body.rows[0].id, art = await j(`/api/feeds/article/${id}`); assert.equal(art.status, 200); assert.ok('html' in art.body);
    const put = await j(`/api/feeds/article/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ read: true, bookmark: true }) }); assert.equal(put.body.row.bookmark, true);
    assert.equal((await j('/api/feeds/articles?view=bookmarks')).body.total, 1); assert.equal((await j('/api/feeds/tree')).body.views.unread, 3); assert.equal((await j('/api/feeds/nope')).status, 404);
    const opml = await fetch(`${base}/api/feeds/opml`); assert.match(opml.headers.get('content-disposition'), /\.opml/); assert.equal(parseOpml(await opml.text()).length, 5);
    const evil = await j('/api/feeds/refresh', { method: 'POST', headers: { origin: 'http://evil.example', 'content-type': 'application/json' }, body: '{}' }); assert.equal(evil.status, 403);
    const add = await j('/api/feeds/subscriptions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: 'http://127.0.0.1/x' }) }); assert.equal(add.status, 400);
    const dup = await j('/api/feeds/subscriptions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: 'https://blog.example.com/feed/', category: 'Extra' }) }); assert.equal(dup.body.duplicate, true);
    const sid = (await j('/api/feeds/subscriptions?q=atom')).body.rows[0].id; assert.equal((await j(`/api/feeds/subscriptions/${sid}`, { method: 'DELETE' })).body.removed, true); assert.equal((await j('/api/feeds/tree')).body.subscriptions, 3);
  } finally { s.close(); }
});
