// Feed discovery for the Feeds tab: website URL -> feeds, feed preview, search over the curated catalog, recommendations. No third-party search
// service and no Feedly API: discovery = (1) the URL itself, (2) <link rel="alternate"> tags in the page, (3) well-known platform feed URLs
// (GitHub, Reddit, Medium, Substack, ...), (4) common feed paths. Every candidate is fetched through the SSRF-guarded fetcher and must parse as
// RSS/Atom/RDF before it is offered, so nothing unverified is ever shown as a "feed".
// The catalog (config/feeds-catalog.json) is a small curated directory used for keyword search, starter collections and recommendations.
// It is NOT a search index of the internet: keywords that are not in it return no result and the UI points to "paste the website URL".
import { readFileSync, existsSync } from 'node:fs';
import { fetchFeed } from './feeds-net.mjs';
import { parseFeed, decodeBody, absUrl, canonFeedUrl, decodeEntities, plain } from './feeds-parse.mjs';

const COMMON_PATHS = ['/feed', '/feed/', '/rss', '/rss.xml', '/atom.xml', '/feed.xml', '/index.xml', '/feeds/posts/default', '/blog/feed', '/blog/rss.xml', '/rss/'];
const fail = (msg, code = 400) => Object.assign(new Error(msg), { code });
const PREVIEW_ITEMS = 8, HTML_MAX = 1024 * 1024;

// "python.org" / "https://python.org/x" -> URL string; plain keywords -> null. Only http(s) is accepted.
export function normalizeInput(raw) {
  const s = String(raw || '').trim(); if (!s || /\s/.test(s)) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[a-z0-9.-]+:\d+/i.test(s)) { if (!/^https?:\/\//i.test(s)) throw fail(`unsupported scheme in "${s.slice(0, 40)}" (only http and https)`); return s; }
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?([/?#].*)?$/i.test(s) ? `https://${s}` : null;
}

// Known platforms whose feed URL is derivable from the page URL (each result is still fetched and validated).
export function platformFeeds(u) {
  let x; try { x = new URL(u); } catch { return []; }
  const h = x.hostname.replace(/^www\./, '').toLowerCase(), seg = x.pathname.split('/').filter(Boolean), out = [];
  if (h === 'github.com' && seg[0]) {
    if (seg[1]) out.push(`https://github.com/${seg[0]}/${seg[1]}/releases.atom`, `https://github.com/${seg[0]}/${seg[1]}/commits.atom`, `https://github.com/${seg[0]}/${seg[1]}/tags.atom`); else out.push(`https://github.com/${seg[0]}.atom`);
  } else if (h === 'reddit.com' && seg[0] === 'r' && seg[1]) out.push(`https://www.reddit.com/r/${seg[1]}/.rss`);
  else if (h === 'medium.com' && seg[0]) out.push(`https://medium.com/feed/${seg[0]}`);
  else if (h.endsWith('.medium.com') && h !== 'medium.com') out.push(`https://${h}/feed`);
  else if (h.endsWith('.substack.com')) out.push(`https://${h}/feed`);
  else if (h.endsWith('.wordpress.com') || h.endsWith('.blogspot.com')) out.push(h.endsWith('.blogspot.com') ? `https://${h}/feeds/posts/default` : `https://${h}/feed/`);
  else if (h === 'youtube.com' && x.searchParams.get('channel_id')) out.push(`https://www.youtube.com/feeds/videos.xml?channel_id=${x.searchParams.get('channel_id')}`);
  else if (h === 'youtube.com' && seg[0] === 'channel' && seg[1]) out.push(`https://www.youtube.com/feeds/videos.xml?channel_id=${seg[1]}`);
  return out;
}

// <link rel="alternate" type="application/rss+xml" href="..."> and obvious feed anchors. Linear scan, no backtracking patterns.
export function feedLinksInHtml(html, base) {
  const found = [], unsupported = [], seen = new Set(), add = (href, title, type) => { const url = absUrl(decodeEntities(href || ''), base); if (!url || seen.has(url)) return; seen.add(url); if (/json/i.test(type || '')) unsupported.push({ url, title, reason: 'JSON Feed is not supported' }); else found.push({ url, title: plain(title || '') }); };
  const attr = (tag, name) => { const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(tag); return m ? m[1] ?? m[2] ?? m[3] : ''; };
  for (const m of html.matchAll(/<link\b[^>]{0,2000}>/gi)) { const t = m[0]; if (/alternate/i.test(attr(t, 'rel')) && /(rss|atom|xml|feed\+json)/i.test(attr(t, 'type'))) add(attr(t, 'href'), attr(t, 'title'), attr(t, 'type')); }
  let n = 0; for (const m of html.matchAll(/<a\b[^>]{0,1000}>/gi)) { const href = attr(m[0], 'href'); if (href && /(^|[/.=])(feed|rss|atom)([/.?=]|$)/i.test(href) && n++ < 10) add(href, '', ''); }
  return { found, unsupported };
}

export function createDiscover({ fetcher = fetchFeed, fetchOpts = {}, catalogPath = null, timeout = 12000 } = {}) {
  let catalog = null;
  const loadCatalog = () => {
    if (catalog) return catalog;
    const raw = catalogPath && existsSync(catalogPath) ? JSON.parse(readFileSync(catalogPath, 'utf8')) : { collections: [] };
    const feeds = new Map(); // canonical feed URL -> feed (a feed can sit in several collections)
    for (const c of raw.collections) for (const f of c.feeds) {
      const key = canonFeedUrl(f.url); if (!key) continue;
      const e = feeds.get(key) || feeds.set(key, { ...f, topics: [...(f.topics || [])], collections: [] }).get(key);
      e.collections.push({ id: c.id, title: c.title }); for (const t of c.topics || []) if (!e.topics.includes(t)) e.topics.push(t);
    }
    return (catalog = { collections: raw.collections, feeds, verified: raw.verified || null });
  };
  const get = (url) => fetcher(url, { timeout, ...fetchOpts });

  // Fetch + parse one candidate. Resolves { ok, feed } or { ok:false, reason } and never throws.
  const validate = async (url) => {
    try {
      const r = await get(url);
      if (r.status >= 400) return { ok: false, url, reason: `HTTP ${r.status}` };
      if (r.status >= 300) return { ok: false, url, reason: `unexpected redirect status ${r.status}` };
      const f = parseFeed(decodeBody(r.body, r.headers['content-type']), r.url), dated = f.items.map((i) => Date.parse(i.date)).filter(Number.isFinite).sort((a, b) => b - a);
      return { ok: true, feed: { url: r.url, requestedUrl: url, title: f.title || new URL(r.url).hostname, siteUrl: f.siteUrl, description: f.description, lang: f.lang, kind: f.kind, itemCount: f.items.length, latest: dated[0] ? new Date(dated[0]).toISOString() : null, preview: f.items.slice(0, PREVIEW_ITEMS).map(previewItem) } };
    } catch (e) { return { ok: false, url, reason: String(e.message || e).slice(0, 200) }; }
  };
  const previewItem = (i) => ({ title: i.title, link: i.link, date: i.date, summary: i.summary.slice(0, 200) });
  const validateAll = async (urls, width = 4) => { const out = [], q = [...urls]; await Promise.all(Array.from({ length: Math.min(width, q.length) }, async () => { while (q.length) out.push(await validate(q.shift())); })); return out; };

  // Website (or feed) URL -> validated feeds. Result: { input, url, feeds, unsupported, errors, tried }.
  async function discoverUrl(input) {
    const start = normalizeInput(input); if (!start) throw fail('enter a website address or feed URL');
    const res = { input: String(input).trim(), url: start, feeds: [], unsupported: [], errors: [], tried: 0 }, seen = new Set(), keep = (f) => { const k = canonFeedUrl(f.url); if (!k || seen.has(k)) return; seen.add(k); res.feeds.push(f); };
    let page; try { page = await get(start); } catch (e) { throw fail(`could not reach ${new URL(start).hostname}: ${e.message}`, 502); }
    res.url = page.url; res.tried++;
    if (page.status >= 400) res.errors.push(`the page returned HTTP ${page.status}`);
    else if (page.status < 300) {
      const direct = await validate(start); // the URL may itself be a feed (the common case)
      if (direct.ok) { keep(direct.feed); return res; }
      const text = decodeBody(page.body.subarray(0, HTML_MAX), page.headers['content-type']), { found, unsupported } = feedLinksInHtml(text, page.url);
      res.unsupported = unsupported; const cands = [...found.map((f) => f.url), ...platformFeeds(page.url)].slice(0, 20);
      res.tried += cands.length; for (const v of await validateAll(cands)) v.ok ? keep(v.feed) : res.errors.push(`${v.url}: ${v.reason}`);
    }
    if (!res.feeds.length) { // nothing declared: probe the usual paths, first under the given path, then at the site root
      const u = new URL(res.url), bases = [...new Set([u.origin + u.pathname.replace(/\/+$/, ''), u.origin])], paths = bases.flatMap((b) => COMMON_PATHS.map((p) => b + p)).filter((p) => canonFeedUrl(p) !== canonFeedUrl(start)).slice(0, 14);
      res.tried += paths.length; for (const v of await validateAll(paths, 5)) if (v.ok) keep(v.feed);
    }
    if (!res.feeds.length) res.errors.push('no RSS or Atom feed was found on this site');
    return res;
  }

  async function preview(url) {
    const n = normalizeInput(url); if (!n) throw fail('enter a feed URL');
    const v = await validate(n); if (!v.ok) throw fail(v.reason, 422); return v.feed;
  }

  // ---------- catalog: search, collections, topics, recommendations ----------
  const shape = (f, subscribed) => ({ title: f.title, url: f.url, siteUrl: f.siteUrl || '', description: f.description || '', lang: f.lang || 'en', topics: f.topics, collections: f.collections, subscribed: subscribed.has(canonFeedUrl(f.url)) });
  const topics = () => { const m = new Map(); for (const f of loadCatalog().feeds.values()) for (const t of f.topics) m.set(t, (m.get(t) || 0) + 1); return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name, count]) => ({ name, count })); };
  const collections = (subscribed = new Set()) => loadCatalog().collections.map((c) => ({ id: c.id, title: c.title, description: c.description || '', topics: c.topics || [], feeds: c.feeds.map((f) => shape(loadCatalog().feeds.get(canonFeedUrl(f.url)) || f, subscribed)), followed: c.feeds.filter((f) => subscribed.has(canonFeedUrl(f.url))).length }));
  const searchCatalog = (q, subscribed = new Set(), limit = 40) => {
    const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean); if (!words.length) return [];
    const hits = []; for (const f of loadCatalog().feeds.values()) {
      const fields = [[f.title, 4], [f.topics.join(' '), 3], [f.collections.map((c) => c.title).join(' '), 3], [f.description || '', 2], [`${f.url} ${f.siteUrl || ''}`, 1]].map(([t, w]) => [String(t).toLowerCase(), w]);
      let score = 0; for (const w of words) { const best = Math.max(0, ...fields.filter(([t]) => t.includes(w)).map(([, wt]) => wt)); if (!best) { score = 0; break; } score += best; } // every word must match somewhere
      if (score) hits.push([score, f]);
    }
    return hits.sort((a, b) => b[0] - a[0] || a[1].title.localeCompare(b[1].title)).slice(0, limit).map(([, f]) => shape(f, subscribed));
  };
  // Keyword OR URL search. Keywords search the catalog; URLs run live discovery. `catalog` hits are verified-at-curation-time, `discovered` are verified now.
  async function search(q, subscribed = new Set()) {
    const n = normalizeInput(q);
    if (n) { const d = await discoverUrl(q); return { mode: 'url', ...d, feeds: d.feeds.map((f) => ({ ...f, subscribed: subscribed.has(canonFeedUrl(f.url)) })) }; }
    return { mode: 'keyword', query: String(q || '').trim(), feeds: searchCatalog(q, subscribed), note: 'Keyword search covers the built-in directory only. To find any other source, paste its website address.' };
  }

  // TODO(human): tune how strongly a candidate feed matches what the user already follows. `profile.topics` is a Map(topic -> how many followed feeds carry it),
  // `profile.collections` is a Set of collection ids the user follows at least one feed from. Higher = recommended earlier. Must stay 0 for no overlap.
  const relatedScore = (candidate, profile) => {
    let s = 0; for (const t of candidate.topics) s += profile.topics.get(t) || 0;
    for (const c of candidate.collections) if (profile.collections.has(c.id)) s += 2;
    return s;
  };
  const profileOf = (subscribed) => { const p = { topics: new Map(), collections: new Set() }; for (const k of subscribed) { const f = loadCatalog().feeds.get(k); if (!f) continue; for (const t of f.topics) p.topics.set(t, (p.topics.get(t) || 0) + 1); for (const c of f.collections) p.collections.add(c.id); } return p; };
  // Recommended = catalog feeds not yet followed that overlap with the user's followed catalog feeds (explainable; no popularity data is claimed).
  const recommend = (subscribed = new Set(), limit = 12) => {
    const p = profileOf(subscribed), out = [];
    for (const [k, f] of loadCatalog().feeds) { if (subscribed.has(k)) continue; const s = relatedScore(f, p); if (s > 0) out.push([s, f, f.topics.filter((t) => p.topics.has(t)).slice(0, 3)]); }
    return out.sort((a, b) => b[0] - a[0] || a[1].title.localeCompare(b[1].title)).slice(0, limit).map(([, f, why]) => ({ ...shape(f, subscribed), reason: why.length ? `Shares topics with your sources: ${why.join(', ')}` : 'In a collection you already follow' }));
  };
  // Similar sources for one feed: catalog neighbours sharing a collection or topic (empty when the feed is not in the catalog and no hint is given).
  const similar = (url, subscribed = new Set(), hintTopics = [], limit = 8) => {
    const key = canonFeedUrl(url), me = loadCatalog().feeds.get(key), tset = new Set([...(me ? me.topics : []), ...hintTopics]), out = [];
    for (const [k, f] of loadCatalog().feeds) { if (k === key) continue; const shared = f.topics.filter((t) => tset.has(t)), sameCol = me ? f.collections.filter((c) => me.collections.some((m) => m.id === c.id)).length : 0, s = shared.length * 2 + sameCol; if (s) out.push([s, f, shared]); }
    return out.sort((a, b) => b[0] - a[0] || a[1].title.localeCompare(b[1].title)).slice(0, limit).map(([, f, sh]) => ({ ...shape(f, subscribed), reason: sh.length ? `Also covers ${sh.slice(0, 3).join(', ')}` : 'Same collection' }));
  };

  return { discoverUrl, preview, search, searchCatalog, collections, topics, recommend, similar, catalog: loadCatalog, validate };
}
