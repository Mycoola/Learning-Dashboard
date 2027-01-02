// Discovery, categories, bulk management, OPML preview/selective import/export, reading views, settings and backup for the Feeds tab.
// Deterministic: every fetch is a stub, every store is a temp dir. The live catalog check is scripts/verify-feed-catalog.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server.mjs';
import { createFeeds } from '../src/feeds.mjs';
import { createDiscover, normalizeInput, platformFeeds, feedLinksInHtml } from '../src/feeds-discover.mjs';
import { parseOpml } from '../src/feeds-parse.mjs';

const NOW = Date.parse('2027-01-02T12:00:00Z');
const rss = (title, items = '', extra = '') => `<?xml version="1.0"?><rss version="2.0"><channel><title>${title}</title><link>https://${title.toLowerCase().replace(/\W/g, '')}.example.com/</link><description>About ${title}</description><language>en-GB</language>${extra}${items}</channel></rss>`;
const item = (t, date = new Date(NOW - 3600e3), body = '') => `<item><title>${t}</title><link>https://x.example.com/${t.replace(/\W/g, '')}</link><guid>${t}</guid><pubDate>${date.toUTCString()}</pubDate><description>${t} summary</description>${body ? `<content:encoded xmlns:content="http://purl.org/rss/1.0/modules/content/"><![CDATA[${body}]]></content:encoded>` : ''}</item>`;
const ATOM = '<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="fr"><title>Atom Site</title><subtitle>An atom subtitle</subtitle><link href="https://site.example.com/"/><entry><id>1</id><title>E1</title><link href="https://site.example.com/1"/><updated>2027-01-01T00:00:00Z</updated></entry></feed>';
const html = (head = '', body = '') => `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;

const SITE = {
  'https://site.example.com/': html('<link rel="alternate" type="application/rss+xml" title="Main feed" href="/feed.xml"><link rel="alternate" type="application/atom+xml" href="https://site.example.com/atom.xml"><link rel="alternate" type="application/feed+json" href="/feed.json"><link rel="stylesheet" href="/a.css">'),
  'https://site.example.com/feed.xml': rss('Main', item('Post One') + item('Post Two')), 'https://site.example.com/atom.xml': ATOM,
  'https://bare.example.com/': html('', '<p>no links</p>'), 'https://bare.example.com/feed': rss('Bare', item('Found by probing')),
  'https://none.example.com/': html('', 'nothing here'),
  'https://mixed.example.com/': html('', '<a href="/about">About</a> <a href="/feeds/all.rss">RSS</a>'), 'https://mixed.example.com/feeds/all.rss': rss('Mixed', item('M1')),
};
const stub = (map = SITE, log = []) => async (url) => {
  log.push(url); const u = new URL(url).href;
  if (u.startsWith('https://down.example.com')) throw new Error('host not found');
  if (u === 'https://redir.example.com/') return { status: 200, headers: { 'content-type': 'text/html' }, body: Buffer.from(map['https://site.example.com/']), url: 'https://site.example.com/' };
  const b = map[u]; if (b === undefined) return { status: 404, headers: {}, body: Buffer.alloc(0), url: u };
  return { status: 200, headers: { 'content-type': b.startsWith('<!doctype') ? 'text/html' : 'application/xml' }, body: Buffer.from(b), url: u };
};
const mk = (o = {}) => createFeeds({ dir: mkdtempSync(join(tmpdir(), 'feeds-m-')), fetcher: stub(o.map, o.log), now: () => NOW, ...o });
const q = (o) => new URLSearchParams(o);

test('URL input is normalised; platform feed URLs and <link> tags are extracted safely', () => {
  assert.equal(normalizeInput('python.org'), 'https://python.org'); assert.equal(normalizeInput('Claude Code'), null); assert.equal(normalizeInput('machine-learning'), null);
  assert.throws(() => normalizeInput('ftp://x.example.com'), /unsupported scheme/); assert.throws(() => normalizeInput('javascript:alert(1)'), /unsupported scheme/);
  assert.deepEqual(platformFeeds('https://github.com/anthropics/claude-code'), ['https://github.com/anthropics/claude-code/releases.atom', 'https://github.com/anthropics/claude-code/commits.atom', 'https://github.com/anthropics/claude-code/tags.atom']);
  assert.deepEqual(platformFeeds('https://www.reddit.com/r/python/'), ['https://www.reddit.com/r/python/.rss']); assert.deepEqual(platformFeeds('https://evil.example.com/r/python'), []);
  const { found, unsupported } = feedLinksInHtml(SITE['https://site.example.com/'], 'https://site.example.com/');
  assert.deepEqual(found.map((f) => f.url), ['https://site.example.com/feed.xml', 'https://site.example.com/atom.xml']); assert.equal(unsupported.length, 1); assert.match(unsupported[0].reason, /JSON Feed/);
  assert.deepEqual(feedLinksInHtml('<link rel=alternate type=application/rss+xml href="javascript:alert(1)"><link rel="alternate" type="application/rss+xml" href="data:text/xml,x">', 'https://a.example.com/').found, [], 'non-http(s) hrefs are dropped');
});

test('discovery: declared links, direct feed URL, path probing, redirects, missing feed, unreachable site', async () => {
  const d = createDiscover({ fetcher: stub() });
  const site = await d.discoverUrl('site.example.com'); assert.deepEqual(site.feeds.map((f) => f.kind).sort(), ['atom', 'rss']); assert.equal(site.unsupported.length, 1);
  const main = site.feeds.find((f) => f.kind === 'rss'); assert.equal(main.title, 'Main'); assert.equal(main.description, 'About Main'); assert.equal(main.lang, 'en-GB'); assert.equal(main.preview.length, 2); assert.equal(main.itemCount, 2);
  assert.equal(site.feeds.find((f) => f.kind === 'atom').lang, 'fr'); assert.equal(site.feeds.find((f) => f.kind === 'atom').description, 'An atom subtitle');
  const direct = await d.discoverUrl('https://site.example.com/feed.xml'); assert.equal(direct.feeds.length, 1);
  const probed = await d.discoverUrl('https://bare.example.com/'); assert.deepEqual(probed.feeds.map((f) => f.url), ['https://bare.example.com/feed']);
  const anchor = await d.discoverUrl('https://mixed.example.com/'); assert.equal(anchor.feeds.length, 1, 'feed-looking anchors are followed and validated');
  const redir = await d.discoverUrl('https://redir.example.com/'); assert.equal(redir.url, 'https://site.example.com/'); assert.equal(redir.feeds.length, 2, 'relative links resolve against the final URL');
  const none = await d.discoverUrl('https://none.example.com/'); assert.equal(none.feeds.length, 0); assert.match(none.errors.join(' '), /no RSS or Atom feed/);
  await assert.rejects(() => d.discoverUrl('https://down.example.com/'), (e) => e.code === 502 && /could not reach/.test(e.message));
  await assert.rejects(() => d.discoverUrl('not a url'), /website address/);
  await assert.rejects(() => d.preview('https://none.example.com/'), (e) => e.code === 422 && /web page/.test(e.message));
  const pv = await d.preview('https://site.example.com/feed.xml'); assert.equal(pv.preview[0].title, 'Post One');
});

test('discovery never reaches private hosts: the real fetcher refuses loopback, metadata and odd ports', async () => {
  const d = createDiscover({});
  for (const u of ['http://127.0.0.1/', 'http://169.254.169.254/latest', 'http://localhost/feed', 'https://intranet/feed', 'http://10.0.0.5/rss', 'https://example.com:22/']) await assert.rejects(() => d.discoverUrl(u), /could not reach|not allowed|blocked|local or internal/, u);
});

test('catalog: starter collections are verified, searchable by keyword and topic, and drive explainable recommendations', () => {
  const f = mk(), d = f.discover, cat = d.catalog(), raw = JSON.parse(readFileSync(new URL('../config/feeds-catalog.json', import.meta.url), 'utf8'));
  for (const want of ['Salesforce Development', 'Apex and Lightning', 'Agentic AI', 'Claude Code', 'Python', 'Machine Learning', 'Data Science', 'Git and GitHub', 'DevOps', 'AWS', 'Software Architecture', 'Security', 'Career Development']) assert.ok(raw.collections.some((c) => c.title === want && c.feeds.length >= 4), want);
  assert.match(raw.verified, /^\d{4}-\d\d-\d\d$/, 'catalog carries its verification date');
  for (const c of raw.collections) for (const x of c.feeds) { assert.match(x.url, /^https?:\/\//); assert.ok(x.title, `${x.url} has a live title`); }
  assert.ok(cat.feeds.size >= 60);
  assert.ok(d.searchCatalog('python').length >= 3); assert.ok(d.searchCatalog('salesforce').every((x) => /salesforce|apex|lightning/i.test(`${x.title} ${x.topics} ${x.collections.map((c) => c.title)} ${x.description} ${x.url} ${x.siteUrl}`)));
  assert.deepEqual(d.searchCatalog('python zzzznotthere'), [], 'every keyword must match');
  const py = d.collections().find((c) => c.id === 'python'), first = py.feeds[0]; assert.equal(first.subscribed, false);
  f.follow([{ url: first.url, title: first.title }], ['Python']);
  const sub = new Set(f.subscriptions(q({})).rows.map((r) => r.xmlUrl.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')));
  const subscribed = new Set([...cat.feeds.keys()].filter((k) => sub.has(k))), rec = d.recommend(subscribed);
  assert.ok(rec.length > 0 && rec.every((r) => !r.subscribed && r.reason)); assert.ok(!rec.some((r) => r.url === first.url), 'followed feeds are never recommended');
  assert.ok(d.similar(first.url, subscribed).every((r) => r.url !== first.url && r.reason)); assert.equal(d.recommend(new Set()).length, 0, 'nothing is recommended without a followed catalog feed');
  assert.equal((d.collections(subscribed).find((c) => c.id === 'python') || {}).followed, 1);
});

test('categories: create, rename/merge, reorder, delete keeps feeds and reading state', async () => {
  const f = mk(), ids = f.follow([{ url: 'https://site.example.com/feed.xml', title: 'Main' }, { url: 'https://bare.example.com/feed', title: 'Bare' }, { url: 'https://mixed.example.com/feeds/all.rss', title: 'Mixed' }], []).map((r) => r.id);
  assert.equal(f.createCategory('Salesforce').name, 'Salesforce'); assert.throws(() => f.createCategory('Salesforce'), (e) => e.code === 409); assert.throws(() => f.createCategory('  '), /required/);
  assert.ok(f.tree().categories.some((c) => c.name === 'Salesforce' && c.feeds === 0), 'an empty category is visible');
  f.bulk({ ids: [ids[0], ids[1]], action: 'addCategory', category: 'AI' }); f.bulk({ ids: [ids[2]], action: 'addCategory', category: 'Python' });
  assert.deepEqual(f.reorderCategories(['Python', 'AI']).order.slice(0, 3), ['Python', 'AI', 'Salesforce']); assert.deepEqual(f.tree().categories.map((c) => c.name).slice(0, 3), ['Python', 'AI', 'Salesforce']);
  f.refresh({}); await f.idle(); const a = f.articles(q({ view: 'all' })).rows[0]; f.patchArticle(a.id, { bookmark: true, note: 'keep' });
  const r = f.renameCategory('AI', 'Python'); assert.equal(r.merged, true); assert.equal(f.subscriptions(q({ cat: 'Python' })).total, 3); assert.ok(!f.tree().categories.some((c) => c.name === 'AI'));
  assert.equal(f.renameCategory('Python', 'Coding').name, 'Coding'); assert.throws(() => f.renameCategory('Nope', 'X'), (e) => e.code === 404);
  const del = f.deleteCategory('Coding'); assert.equal(del.feeds, 3); assert.equal(f.tree().subscriptions, 3, 'feeds stay subscribed'); assert.equal(f.subscriptions(q({ cat: '' })).total, 3, 'they become uncategorized');
  assert.equal(f.articles(q({ view: 'bookmarks' })).total, 1); assert.equal(f.detail(a.id).note, 'keep'); assert.equal(f.tree().views.all, 4, 'no articles were deleted');
});

test('bulk actions, edit, duplicates and merge', async () => {
  const f = mk(), [a, b, c] = f.follow([{ url: 'https://site.example.com/feed.xml', title: 'Same Blog' }, { url: 'https://bare.example.com/feed', title: 'same blog' }, { url: 'https://mixed.example.com/feeds/all.rss', title: 'Other' }], ['X']).map((r) => r.id);
  assert.equal(f.bulk({ ids: [a, b], action: 'disable' }).changed, 2); assert.equal(f.subscriptions(q({ state: 'disabled' })).total, 2); assert.equal(f.bulk({ ids: [a, b], action: 'enable' }).changed, 2);
  assert.equal(f.bulk({ ids: [a, b, c], action: 'move', category: 'Moved' }).changed, 3); assert.equal(f.subscriptions(q({ cat: 'Moved' })).total, 3); assert.equal(f.bulk({ ids: [c], action: 'move', category: '' }).changed, 1); assert.equal(f.subscriptions(q({ cat: '' })).total, 1);
  assert.equal(f.bulk({ ids: [a, 'bogus'], action: 'hide' }).selected, 1); assert.equal(f.bulk({ ids: [a], action: 'unhide' }).changed, 1);
  assert.throws(() => f.bulk({ ids: [], action: 'remove' }), /select at least one/); assert.throws(() => f.bulk({ ids: [a], action: 'explode' }), /unknown bulk action/); assert.throws(() => f.bulk({ ids: [a], action: 'addCategory', category: '' }), /required/);
  assert.equal(f.bulk({ ids: [a, b], action: 'refresh' }).queued, 2); await f.idle();
  const dup = f.duplicates(); assert.equal(dup.groups.length, 1); assert.equal(dup.groups[0].feeds.length, 2);
  const art = f.articles(q({ view: 'all' })).rows.find((r) => r.feed === b); f.patchArticle(art.id, { bookmark: true });
  const m = f.merge({ keep: a, remove: [b] }); assert.equal(m.merged, 1); assert.equal(f.tree().subscriptions, 2); assert.equal(f.articles(q({ view: 'bookmarks' })).total, 1, 'a bookmarked article of a merged-away feed survives');
  assert.throws(() => f.merge({ keep: a, remove: [a] }), /at least one/); assert.throws(() => f.merge({ keep: 'nope', remove: [c] }), (e) => e.code === 404);
  assert.equal(f.bulk({ ids: [a, c], action: 'remove' }).changed, 2); assert.equal(f.tree().subscriptions, 0); assert.equal(f.articles(q({ view: 'bookmarks' })).total, 1);
});

test('editing a subscription: rename, new feed URL (duplicates refused), website', async () => {
  const f = mk(), app = createApp(mkdtempSync(join(tmpdir(), 'l-')), { feeds: f }).listen(0), base = `http://127.0.0.1:${app.address().port}`, H = { 'content-type': 'application/json' };
  const j = async (path, init) => { const r = await fetch(base + path, init); return { status: r.status, body: await r.json().catch(() => null) }; };
  try {
    const [x, y] = f.follow([{ url: 'https://site.example.com/feed.xml', title: 'One' }, { url: 'https://bare.example.com/feed', title: 'Two' }]).map((r) => r.id);
    assert.equal((await j(`/api/feeds/subscriptions/${x}`, { method: 'PATCH', headers: H, body: JSON.stringify({ title: 'Renamed', htmlUrl: 'https://one.example.com', categories: ['N'] }) })).body.title, 'Renamed');
    assert.equal((await j(`/api/feeds/subscriptions/${x}`, { method: 'PATCH', headers: H, body: JSON.stringify({ xmlUrl: 'https://bare.example.com/feed/' }) })).status, 409);
    assert.equal((await j(`/api/feeds/subscriptions/${x}`, { method: 'PATCH', headers: H, body: JSON.stringify({ xmlUrl: 'http://127.0.0.1/feed' }) })).status, 400);
    const ok = await j(`/api/feeds/subscriptions/${y}`, { method: 'PATCH', headers: H, body: JSON.stringify({ xmlUrl: 'https://mixed.example.com/feeds/all.rss' }) }); assert.equal(ok.body.xmlUrl, 'https://mixed.example.com/feeds/all.rss'); assert.equal(ok.body.id, y, 'id is stable');
    const det = await j(`/api/feeds/subscriptions/${x}`); assert.equal(det.status, 200); assert.ok(Array.isArray(det.body.similar) && Array.isArray(det.body.recent)); assert.equal((await j('/api/feeds/subscriptions/zzzz')).status, 404);
  } finally { app.close(); }
});

test('OPML: preview classifies, selective import, merge vs skip categories, never overwrites, selective export, round trip', () => {
  const f = mk(); f.follow([{ url: 'https://site.example.com/feed.xml', title: 'Mine' }], ['Keep']);
  const OPML = `<?xml version="1.0"?><opml version="1.0"><body><outline text="Tech"><outline type="rss" text="Renamed in file" xmlUrl="https://site.example.com/feed.xml"/><outline type="rss" text="Bare" xmlUrl="https://bare.example.com/feed"/></outline><outline text="News"><outline type="rss" text="Mixed" xmlUrl="https://mixed.example.com/feeds/all.rss"/><outline type="rss" text="Bad" xmlUrl="http://localhost/x"/><outline type="rss" text="No url"/></outline></body></opml>`;
  const p = f.previewOpml(OPML); assert.deepEqual([p.found, p.new, p.existing, p.invalid], [5, 2, 1, 2]); assert.deepEqual(p.categories.map((c) => c.name), ['News', 'Tech']);
  assert.equal(f.subscriptions(q({})).total, 1, 'preview changes nothing');
  const bare = p.entries.find((e) => e.title === 'Bare').i, r = f.commitPreview({ token: p.token, selected: [bare], mergeCategories: false });
  assert.deepEqual([r.added, r.duplicates, r.skipped, r.invalid.length], [1, 0, 4, 0]); assert.equal(f.subscriptions(q({})).total, 2);
  assert.throws(() => f.commitPreview({ token: p.token }), (e) => e.code === 410, 'a preview is single use');
  const r2 = f.commitPreview({ token: f.previewOpml(OPML).token, selected: null, mergeCategories: false });
  assert.deepEqual([r2.added, r2.duplicates, r2.invalid.length, r2.skipped], [1, 2, 2, 0]); const mine = f.subscriptions(q({ q: 'Mine' })).rows[0]; assert.equal(mine.title, 'Mine', 'existing title is not overwritten'); assert.deepEqual(mine.categories, ['Keep'], 'categories not merged when off');
  const r3 = f.commitPreview({ token: f.previewOpml(OPML).token, mergeCategories: true }); assert.equal(r3.categoriesMerged, 1); assert.deepEqual(f.subscriptions(q({ q: 'Mine' })).rows[0].categories.sort(), ['Keep', 'Tech']);
  assert.equal(parseOpml(f.exportOpml(q({ cat: 'News' }))).length, 1); assert.deepEqual(parseOpml(f.exportOpml(q({ cat: 'Tech' }))).map((o) => o.categories[0]), ['Tech', 'Tech']);
  const one = f.subscriptions(q({ q: 'Bare' })).rows[0]; assert.equal(parseOpml(f.exportOpml(q({ feed: one.id }))).length, 1);
  // round trip: export -> import into an empty dashboard -> identical subscriptions and categories
  const all = (x) => x.subscriptions(q({ limit: 200 })).rows.map((s) => `${s.xmlUrl}|${s.title}|${[...s.categories].sort().join(',')}`).sort(), g = mk(); f.follow([{ url: 'https://none.example.com/x', title: 'Loose & "odd" <name>' }], []);
  const out = f.exportOpml(); const rt = g.importOpml(out); assert.equal(rt.invalid.length, 0); assert.deepEqual(all(g), all(f)); assert.equal(g.exportOpml().replace(/<dateCreated>.*?<\/dateCreated>/, ''), out.replace(/<dateCreated>.*?<\/dateCreated>/, ''), 'second export is identical');
});

test('reading views: today, recently read, sorting, content search scope, learning-track link', async () => {
  const day = 864e5, SP = 'https://sort.example.com/';
  const map = { ...SITE, [`${SP}a.xml`]: rss('Zeta', item('Banana', new Date(NOW), '<p>contains rareword inside</p>') + item('apple', new Date(NOW - 3 * day))), [`${SP}b.xml`]: rss('Alpha', item('Cherry', new Date(NOW - 2 * day))) };
  const f = mk({ map, getTracks: () => [{ id: 'py', title: 'Python path' }] });
  f.follow([{ url: `${SP}a.xml`, title: 'Zeta' }, { url: `${SP}b.xml`, title: 'Alpha' }], ['Mix']); f.refresh({}); await f.idle();
  const titles = (o) => f.articles(q(o)).rows.map((r) => r.title);
  assert.deepEqual(titles({ view: 'all', sort: 'title' }), ['apple', 'Banana', 'Cherry']); assert.deepEqual(titles({ view: 'all', sort: 'source' }), ['Cherry', 'Banana', 'apple']); assert.deepEqual(titles({ view: 'all', sort: 'old' }), ['apple', 'Cherry', 'Banana']); assert.deepEqual(titles({ view: 'all' }), ['Banana', 'Cherry', 'apple']);
  assert.equal(f.tree().views.today, 1); assert.deepEqual(titles({ view: 'today' }), ['Banana']);
  const byTitle = Object.fromEntries(f.articles(q({ view: 'all' })).rows.map((r) => [r.title, r]));
  f.patchArticle(byTitle.apple.id, { read: true }); f.patchArticle(byTitle.Cherry.id, { read: true }); assert.equal(f.articles(q({ view: 'recent' })).total, 2); assert.equal(f.articles(q({ view: 'recent' })).rows[0].readAt !== null, true);
  assert.equal(f.articles(q({ view: 'all', status: 'read' })).total, 2); assert.equal(f.articles(q({ view: 'unread' })).total, 1);
  assert.equal(f.articles(q({ view: 'all', q: 'rareword' })).total, 0, 'global search is metadata only'); assert.equal(f.articles(q({ view: 'all', q: 'rareword' })).contentSearched, false);
  const scoped = f.articles(q({ view: 'all', cat: 'Mix', q: 'rareword' })); assert.equal(scoped.total, 1); assert.equal(scoped.contentSearched, true); assert.equal(f.articles(q({ view: 'all', q: 'cherry alpha' })).total, 1, 'title + source words combine');
  assert.throws(() => f.patchArticle(byTitle.Banana.id, { track: 'nope' }), /unknown learning track/); f.patchArticle(byTitle.Banana.id, { track: 'py' });
  assert.deepEqual(titles({ view: 'all', track: 'py' }), ['Banana']); assert.equal(f.detail(byTitle.Banana.id).track, 'py'); f.patchArticle(byTitle.Banana.id, { track: '' }); assert.equal(f.articles(q({ view: 'all', track: 'py' })).total, 0);
});

test('settings: refresh interval is validated, applied and persisted across restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'feeds-s-')), f = createFeeds({ dir, fetcher: stub(), now: () => NOW });
  assert.equal(f.getSettings().intervalMin, 30); assert.equal(f.setSettings({ intervalMin: 90 }).intervalMin, 90); for (const bad of [1, 5000, 'x', null]) assert.throws(() => f.setSettings({ intervalMin: bad }), /between 5 and 1440/);
  f.flush(); const g = createFeeds({ dir, fetcher: stub(), now: () => NOW }); g.init(); assert.equal(g.getSettings().intervalMin, 90);
});

test('backup/restore: full state round trip is merge-only and rejects foreign files', async () => {
  const a = mk(); a.follow([{ url: 'https://site.example.com/feed.xml', title: 'Main' }, { url: 'https://bare.example.com/feed', title: 'Bare' }], ['Tech']); a.createCategory('Empty'); a.refresh({}); await a.idle();
  const row = a.articles(q({ view: 'all' })).rows[0]; a.patchArticle(row.id, { read: true, later: true, note: 'my note', topic: 'Rust' }); a.setSettings({ intervalMin: 45 });
  const b = mk(), text = JSON.stringify(a.backup()), r = b.restore(text); assert.equal(r.subscriptions, 2); assert.ok(r.items >= 1);
  assert.deepEqual(b.tree().categories.map((c) => c.name).sort(), ['Empty', 'Tech']); const item2 = b.detail(row.id); assert.equal(item2.note, 'my note'); assert.equal(item2.topic, 'Rust'); assert.equal(item2.later, true); assert.equal(item2.read, true);
  const again = b.restore(text); assert.equal(again.subscriptions, 0); assert.equal(again.existing, 2, 'restoring twice changes nothing');
  b.patchArticle(row.id, { note: 'newer note' }); b.restore(text); assert.equal(b.detail(row.id).note, 'newer note', 'existing data is not overwritten');
  assert.throws(() => b.restore('{"hello":1}'), /not a Learning Dashboard feeds backup/); assert.throws(() => b.restore('nope'), /not valid JSON/);
  const evil = JSON.parse(text); evil.state.items['../../etc/passwd'] = { note: 'x' }; evil.state.items.abc123 = { read: 5, note: { a: 1 }, later: 'yes', topic: 'T' }; const c = mk(); c.restore(JSON.stringify(evil)); assert.deepEqual(Object.keys(c.backup().state.items).filter((k) => !k.startsWith('.') && k === 'abc123'), ['abc123']);
  assert.equal(JSON.stringify(c.backup().state.items.abc123), '{"topic":"T"}', 'only well-typed fields survive a restore'); assert.ok(!('../../etc/passwd' in c.backup().state.items));
});

test('HTTP: discovery, collections, follow many, bulk, categories, OPML preview/commit, settings, backup; writes stay same-origin', async () => {
  const f = mk(), app = createApp(mkdtempSync(join(tmpdir(), 'l-')), { feeds: f }).listen(0), base = `http://127.0.0.1:${app.address().port}`, H = { 'content-type': 'application/json' };
  const j = async (path, init) => { const r = await fetch(base + path, init); return { status: r.status, body: await r.json().catch(() => null), res: r }; }, post = (path, b, extra = {}) => j(path, { method: 'POST', headers: { ...H, ...extra }, body: JSON.stringify(b) });
  try {
    const d = await j('/api/feeds/discover?q=site.example.com'); assert.equal(d.body.mode, 'url'); assert.equal(d.body.feeds.length, 2); assert.equal(d.body.feeds[0].subscribed, false);
    const kw = await j('/api/feeds/discover?q=python'); assert.equal(kw.body.mode, 'keyword'); assert.ok(kw.body.feeds.length > 0); assert.match(kw.body.note, /built-in directory/);
    assert.equal((await j('/api/feeds/discover?q=ftp://x.example.com')).status, 400); assert.equal((await j('/api/feeds/discover?q=down.example.com')).status, 502); assert.equal((await j('/api/feeds/discover/preview?url=https://none.example.com/')).status, 422);
    const pv = await j('/api/feeds/discover/preview?url=https://site.example.com/feed.xml'); assert.equal(pv.body.preview.length, 2); assert.equal(pv.body.subId, null);
    const cols = await j('/api/feeds/discover/collections'); assert.equal(cols.body.collections.length, 13); assert.match(cols.body.verified, /^\d{4}/); assert.ok((await j('/api/feeds/discover/topics')).body.topics.length > 5);
    const add = await post('/api/feeds/subscriptions/add-many', { categories: ['Picked'], feeds: [{ url: 'https://site.example.com/feed.xml', title: 'Main', htmlUrl: 'https://site.example.com', description: 'desc' }, { url: 'http://127.0.0.1/x' }, { url: 'https://bare.example.com/feed' }] });
    assert.deepEqual(add.body.results.map((r) => !!r.error), [false, true, false]); const after = await j('/api/feeds/discover?q=site.example.com'); assert.equal(after.body.feeds[0].subscribed, true); assert.ok(after.body.feeds[0].subId);
    const rows = (await j('/api/feeds/subscriptions?cat=Picked')).body.rows; assert.equal(rows.length, 2); assert.equal(rows.find((r) => r.title === 'Main').description, 'desc');
    const bulk = await post('/api/feeds/subscriptions/bulk', { ids: rows.map((r) => r.id), action: 'move', category: 'Moved' }); assert.equal(bulk.body.changed, 2); assert.equal((await post('/api/feeds/subscriptions/bulk', { ids: [], action: 'remove' })).status, 400);
    assert.equal((await post('/api/feeds/categories', { name: 'Fresh' })).status, 200); assert.equal((await post('/api/feeds/categories', { name: 'Fresh' })).status, 409);
    assert.equal((await j('/api/feeds/categories', { method: 'PATCH', headers: H, body: JSON.stringify({ name: 'Fresh', newName: 'Fresher' }) })).body.name, 'Fresher'); assert.equal((await post('/api/feeds/categories/order', { order: ['Moved', 'Fresher'] })).body.order[0], 'Moved');
    assert.equal((await j('/api/feeds/categories?name=Fresher', { method: 'DELETE' })).body.deleted, 'Fresher'); assert.equal((await j('/api/feeds/categories?name=Nope', { method: 'DELETE' })).status, 404);
    const prev = await j('/api/feeds/import/preview', { method: 'POST', body: '<opml><body><outline text="A"><outline type="rss" text="Mixed" xmlUrl="https://mixed.example.com/feeds/all.rss"/></outline></body></opml>' }); assert.equal(prev.body.new, 1);
    const com = await post('/api/feeds/import/commit', { token: prev.body.token, selected: [0], mergeCategories: true }); assert.equal(com.body.added, 1); assert.equal((await post('/api/feeds/import/commit', { token: prev.body.token })).status, 410);
    assert.equal((await j('/api/feeds/opml?cat=A')).res.headers.get('content-disposition').includes('.opml'), true); assert.equal(parseOpml(await (await fetch(`${base}/api/feeds/opml?cat=A`)).text()).length, 1);
    assert.equal((await j('/api/feeds/settings', { method: 'PATCH', headers: H, body: JSON.stringify({ intervalMin: 60 }) })).body.intervalMin, 60); assert.equal((await j('/api/feeds/settings', { method: 'PATCH', headers: H, body: JSON.stringify({ intervalMin: 1 }) })).status, 400);
    const bk = await fetch(`${base}/api/feeds/backup`); assert.match(bk.headers.get('content-disposition'), /backup\.json/); const bj = await bk.json(); assert.equal(bj.app, 'learning-feeds-backup');
    assert.equal((await j('/api/feeds/restore', { method: 'POST', body: JSON.stringify(bj) })).body.existing, 3); assert.equal((await j('/api/feeds/tracks')).body.tracks.length, 0);
    for (const [path, body] of [['/api/feeds/subscriptions/bulk', { ids: ['x'], action: 'remove' }], ['/api/feeds/categories', { name: 'Evil' }], ['/api/feeds/subscriptions/add-many', { feeds: [] }], ['/api/feeds/restore', bj]]) assert.equal((await post(path, body, { origin: 'http://evil.example' })).status, 403, path);
    assert.equal((await j('/api/feeds/settings', { method: 'PATCH', headers: { ...H, 'sec-fetch-site': 'cross-site' }, body: '{"intervalMin":10}' })).status, 403);
  } finally { app.closeAllConnections(); app.close(); }
});

test('large OPML (2,000 feeds, 20 folders): preview, selective import and a second import stay fast and exact', () => {
  const f = mk(), outlines = (from, to) => Array.from({ length: to - from }, (_, k) => { const i = from + k; return `<outline type="rss" text="Feed ${i}" xmlUrl="https://h${i % 50}.example.com/feed${i}.xml" htmlUrl="https://h${i % 50}.example.com/"/>`; }).join('');
  const folders = Array.from({ length: 20 }, (_, n) => `<outline text="Folder ${n}">${outlines(n * 100, n * 100 + 100)}</outline>`).join('');
  const xml = `<?xml version="1.0"?><opml version="1.0"><body>${folders}<outline text="Extras"><outline type="rss" text="Dup" xmlUrl="https://h0.example.com/feed0.xml"/><outline type="rss" text="Bad" xmlUrl="ftp://x.example.com/f"/></outline></body></opml>`;
  const t0 = Date.now(), p = f.previewOpml(xml); assert.deepEqual([p.found, p.new, p.existing, p.invalid, p.categories.length], [2002, 2000, 1, 1, 21]); assert.ok(Date.now() - t0 < 3000, 'preview is fast');
  const first = p.entries.filter((e) => e.categories[0] && /^Folder (0|1)$/.test(e.categories[0])).map((e) => e.i), r = f.commitPreview({ token: p.token, selected: first, mergeCategories: true });
  assert.deepEqual([r.added, r.skipped], [200, 1802]); assert.equal(f.subscriptions(q({ limit: 200, cat: 'Folder 1' })).total, 100); assert.equal(f.tree().categories.length, 2);
  const r2 = f.importOpml(xml); assert.deepEqual([r2.added, r2.duplicates, r2.invalidCount], [1800, 201, 1], 'a later full import adds only what is missing'); assert.equal(f.tree().subscriptions, 2000); assert.ok(Date.now() - t0 < 6000);
});
