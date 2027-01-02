// Feeds: a standalone RSS/Atom reader inside the Learning Dashboard. Storage follows the repo's progress stores (server-written JSON, atomic tmp+rename,
// one .bak, a corrupt file throws and is never overwritten):
//   learning/feeds/subscriptions.json  subscriptions, categories, import reports          (committed by the user, like learning/progress/)
//   learning/feeds/state.json          read/later/bookmark/favorite flags, notes, topics, activity (committed by the user)
//   learning/feeds/cache/              fetch status (ETag, errors), article metadata and article bodies (gitignored, rebuildable)
// Sync: conditional GETs, bounded global + per-host concurrency, exponential backoff, Retry-After; feed URLs pass the SSRF guard in feeds-net.mjs;
// article HTML is sanitized once at ingest (feeds-parse.mjs). Lists are paginated on the server so the browser never receives the article history.
import { readFileSync, writeFileSync, renameSync, copyFileSync, existsSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { createDiscover } from './feeds-discover.mjs';
import { fetchFeed, checkFeedUrl, retryAfterMs } from './feeds-net.mjs';
import { parseFeed, parseOpml, buildOpml, canonFeedUrl, decodeBody, sanitizeHtml, idOf, plain } from './feeds-parse.mjs';

const HOUR = 36e5, DAY = 864e5, KEEP_PER_FEED = 100, FLAGS = ['later', 'bookmark', 'fav'], NOTE_MAX = 20000, TOPIC_MAX = 80, CAT_MAX = 120, STATE_CAP = 150000, IMPORT_MAX = 20 * 1024 * 1024;
const fail = (msg, code = 400) => Object.assign(new Error(msg), { code });
const str = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
// First image of the already-sanitized body (http/https only), shown as the list thumbnail. Empty when the article has none.
const thumbOf = (html) => { const m = /<img\b[^>]*?\ssrc\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(html || ''); return m ? (m[1] || m[2]).slice(0, 500) : ''; };
const dayKey = (t) => new Date(t).toLocaleDateString('sv-SE');

// Retry policy for a feed that just failed. `failures` = consecutive failures including this one, `retryAfter` = server hint in ms (0 if none),
// `intervalMs` = the normal refresh interval. Returns how long to wait before the next attempt.
//  - doubles from the normal interval (30 min, 1 h, 2 h, ...) and is capped at 24 h, so a feed that recovers is noticed within a day;
//  - after PROBE_AFTER consecutive failures (about two weeks of a dead feed) it drops to a slow probe every 3 days, which stops wasting requests on abandoned feeds;
//  - +/-10 % jitter so feeds that failed together (an outage, an imported batch) do not retry in lockstep;
//  - a server's Retry-After is a floor and is never shortened by the jitter.
const PROBE_AFTER = 20, PROBE_MS = 3 * DAY;
export function backoffMs(failures, retryAfter, intervalMs, random = Math.random) {
  const base = failures >= PROBE_AFTER ? PROBE_MS : Math.min(intervalMs * 2 ** Math.max(0, failures - 1), DAY);
  return Math.max(retryAfter, Math.round(base * (0.9 + random() * 0.2)));
}

export function createFeeds({ dir, autoSync = false, intervalMs = 30 * 60e3, concurrency = 6, perHost = 2, fetcher = fetchFeed, fetchOpts = {}, now = Date.now, allowPrivate = false, catalogPath = fileURLToPath(new URL('../config/feeds-catalog.json', import.meta.url)), getTracks = () => [] } = {}) {
  if (allowPrivate) fetchOpts = { ...fetchOpts, allowPrivate: true }; // tests only: lets a loopback fixture server be subscribed
  const discover = createDiscover({ fetcher, fetchOpts, catalogPath });
  const root = join(dir, 'feeds'), subsPath = join(root, 'subscriptions.json'), statePath = join(root, 'state.json'), cacheDir = join(root, 'cache'), statusPath = join(cacheDir, 'status.json'), artDir = join(cacheDir, 'articles'), bodyDir = join(cacheDir, 'content');
  let subs = null, state = null, status = null, arts = null, byId = null, all = null, ver = 0, treeCache = null, timer = null, tick = null, saveT = null; const dirty = new Set(), bodies = new Map();

  // ---------- persistence ----------
  const readJson = (p, fallback) => { if (!existsSync(p)) return fallback; return JSON.parse(readFileSync(p, 'utf8')); }; // corrupt file throws: never silently start empty and overwrite
  const writeJson = (p, data, bak = false) => { mkdirSync(dirname(p), { recursive: true }); if (bak && existsSync(p)) copyFileSync(p, `${p}.bak`); const tmp = `${p}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(data, null, bak ? 1 : 0) + '\n'); renameSync(tmp, p); };
  const init = () => {
    if (subs) return;
    const s = readJson(subsPath, { rev: 0, subs: {}, imports: [] }), st = readJson(statePath, { rev: 0, items: {}, activity: {} });
    if (typeof s.subs !== 'object' || typeof st.items !== 'object') throw new Error('feeds files are not valid feed data');
    const stat = readJson(statusPath, { feeds: {}, lastRunAt: null });
    arts = new Map(); if (existsSync(artDir)) for (const f of readdirSync(artDir)) if (f.endsWith('.json')) { try { arts.set(f.slice(0, -5), JSON.parse(readFileSync(join(artDir, f), 'utf8'))); } catch { /* rebuilt by the next sync */ } }
    subs = { rev: s.rev || 0, subs: s.subs, imports: s.imports || [], cats: Array.isArray(s.cats) ? s.cats : [], settings: s.settings && typeof s.settings === 'object' ? s.settings : {} }; if (subs.settings.intervalMin >= 5 && subs.settings.intervalMin <= 1440) intervalMs = subs.settings.intervalMin * 60000; state = { rev: st.rev || 0, items: st.items, activity: st.activity || {} }; status = { feeds: stat.feeds || {}, lastRunAt: stat.lastRunAt || null };
  };
  const touch = (what) => { dirty.add(what); ver++; treeCache = null; if (what === 'arts') all = null; if (!saveT) { saveT = setTimeout(flush, 300); saveT.unref(); } };
  const flush = () => {
    if (saveT) { clearTimeout(saveT); saveT = null; } if (!subs) return;
    if (dirty.has('subs')) { subs.rev++; writeJson(subsPath, { app: 'learning-feeds', rev: subs.rev, subs: subs.subs, cats: subs.cats, settings: subs.settings, imports: subs.imports }, true); }
    if (dirty.has('state')) { state.rev++; writeJson(statePath, { app: 'learning-feed-state', rev: state.rev, items: state.items, activity: state.activity }, true); }
    if (dirty.has('status')) writeJson(statusPath, status);
    dirty.clear();
  };
  const saveArts = (feed) => { writeJson(join(artDir, `${feed}.json`), arts.get(feed) || []); };
  const dropFeedFiles = (feed) => { for (const p of [join(artDir, `${feed}.json`), join(bodyDir, `${feed}.json`)]) try { unlinkSync(p); } catch { /* absent */ } bodies.delete(feed); };

  // ---------- article index ----------
  const rebuild = () => {
    if (all) return; all = []; byId = new Map();
    for (const list of arts.values()) for (const a of list) { all.push(a); byId.set(a.id, a); }
    all.sort((a, b) => b.ts.localeCompare(a.ts) || (a.id < b.id ? -1 : 1));
  };
  const flagged = (s) => s && (FLAGS.some((f) => s[f]) || s.topic || s.note || s.track);
  const rowOf = (a) => {
    const s = state.items[a.id] || {}, sub = subs.subs[a.feed];
    return { id: a.id, feed: a.feed, feedTitle: sub ? sub.title : a.feedTitle || '', title: a.title, link: a.link, author: a.author, date: a.ts, summary: a.summary, full: a.full, tags: a.tags, img: a.img || '', readAt: s.read || null, track: s.track || '', read: !!s.read, later: !!s.later, bookmark: !!s.bookmark, fav: !!s.fav, topic: s.topic || '', hasNote: !!s.note, saved: !!s.topic };
  };
  const metaOf = (id) => { rebuild(); const a = byId.get(id); if (a) return a; const s = state.items[id]; return s && s.snap ? { id, ...s.snap } : null; }; // pruned-from-cache articles still open from their snapshot

  // ---------- subscriptions ----------
  const ensureCat = (c) => { if (c && !subs.cats.includes(c)) subs.cats.push(c); };
  const canonIndex = () => new Map(Object.values(subs.subs).map((s) => [canonFeedUrl(s.xmlUrl), s.id]));
  const addSub = ({ xmlUrl, title = '', htmlUrl = '', categories = [], description = '' }, idx) => {
    const canon = canonFeedUrl(xmlUrl); if (!canon) throw new Error('not an http(s) URL');
    if (allowPrivate) new URL(xmlUrl); else checkFeedUrl(xmlUrl); // scheme, port, credentials, local/private host (final DNS check happens again on every fetch)
    const cats = [...new Set(categories.map((c) => str(c, CAT_MAX)).filter(Boolean))], known = idx.get(canon); cats.forEach(ensureCat);
    if (known) { const s = subs.subs[known], more = cats.filter((c) => !s.categories.includes(c)); if (more.length) { s.categories.push(...more); } return { duplicate: true, id: known, categoriesAdded: more.length }; }
    const id = idOf(canon), host = new URL(xmlUrl).hostname;
    subs.subs[id] = { id, title: plain(title) || host, xmlUrl: xmlUrl.trim(), htmlUrl: str(htmlUrl, 500), ...(description ? { description: str(plain(description), 300) } : {}), categories: cats, enabled: true, hidden: false, addedAt: new Date(now()).toISOString() };
    idx.set(canon, id); return { duplicate: false, id };
  };
  // OPML import in two steps so the UI can preview: analyze() classifies every outline (new / existing / invalid) without changing anything; commit() applies a selection.
  // Existing subscriptions are never overwritten: a duplicate only contributes its categories, and only when mergeCategories is on.
  const analyze = (text) => {
    let list; try { list = parseOpml(text); } catch (e) { throw fail(e.message); }
    const idx = canonIndex(), seen = new Set();
    return list.map((o, i) => {
      const e = { i, title: o.title, xmlUrl: (o.xmlUrl || '').slice(0, 500), htmlUrl: o.htmlUrl || '', categories: o.categories, status: 'new', reason: '' };
      if (!o.xmlUrl) return { ...e, status: 'invalid', reason: 'outline has no xmlUrl' };
      try {
        const canon = canonFeedUrl(o.xmlUrl); if (!canon) throw new Error('not an http(s) URL');
        if (allowPrivate) new URL(o.xmlUrl); else checkFeedUrl(o.xmlUrl);
        if (idx.has(canon) || seen.has(canon)) return { ...e, status: 'existing' }; seen.add(canon);
      } catch (x) { return { ...e, status: 'invalid', reason: x.message }; }
      return e;
    });
  };
  const commit = (entries, { selected = null, mergeCategories = true } = {}) => {
    const sel = selected ? new Set(selected.map(Number)) : null, idx = canonIndex(), cats = new Set(), fresh = [], r = { at: new Date(now()).toISOString(), found: entries.length, added: 0, duplicates: 0, skipped: 0, categoriesMerged: 0, invalid: [] };
    for (const e of entries) {
      if (sel && !sel.has(e.i)) { r.skipped++; continue; }
      e.categories.forEach((c) => cats.add(c));
      if (e.status === 'invalid') { r.invalid.push({ title: e.title, url: e.xmlUrl.slice(0, 300), reason: e.reason }); continue; }
      try { const x = addSub({ ...e, categories: e.status === 'existing' && !mergeCategories ? [] : e.categories }, idx); if (x.duplicate) { r.duplicates++; r.categoriesMerged += x.categoriesAdded; } else { r.added++; fresh.push(x.id); } } catch (x) { r.invalid.push({ title: e.title, url: e.xmlUrl.slice(0, 300), reason: x.message }); }
    }
    r.categories = cats.size; r.invalidCount = r.invalid.length; r.invalid = r.invalid.slice(0, 200);
    subs.imports = [r, ...subs.imports].slice(0, 10); touch('subs');
    if (autoSync && fresh.length) enqueue(fresh);
    return { ...r, newIds: fresh.length };
  };
  const importOpml = (text, opts) => commit(analyze(text), opts);
  const previews = new Map(); // token -> analyzed entries, kept 15 minutes so a large file is uploaded once for preview + import
  const previewOpml = (text) => {
    const entries = analyze(text), t = now(); for (const [k, v] of previews) if (t - v.at > 15 * 60e3) previews.delete(k); if (previews.size >= 5) previews.delete(previews.keys().next().value);
    const token = randomBytes(9).toString('hex'); previews.set(token, { entries, at: t });
    const n = (st) => entries.filter((e) => e.status === st).length, cm = new Map();
    for (const e of entries) for (const c of e.categories.length ? e.categories : ['']) { const x = cm.get(c) || cm.set(c, { name: c, count: 0, new: 0 }).get(c); x.count++; if (e.status === 'new') x.new++; }
    return { token, found: entries.length, new: n('new'), existing: n('existing'), invalid: n('invalid'), categories: [...cm.values()].sort((a, b) => a.name.localeCompare(b.name)), entries: entries.slice(0, 5000) };
  };
  const commitPreview = (b) => { const v = previews.get(String(b.token)); if (!v) throw fail('this preview expired; choose the file again', 410); previews.delete(String(b.token)); return commit(v.entries, { selected: Array.isArray(b.selected) ? b.selected : null, mergeCategories: b.mergeCategories !== false }); };
  const statusOfSub = (s) => { const st = status.feeds[s.id] || {}; return !s.enabled ? 'disabled' : st.failures ? 'failing' : st.lastOk ? 'ok' : 'pending'; };
  const subRow = (s, unread) => { const st = status.feeds[s.id] || {}; return { ...s, syncing: queuedSet.has(s.id) || inflight.has(s.id), nextCheck: st.nextCheck || null, lastNew: st.lastNew || null, state: statusOfSub(s), unread: unread.get(s.id) || 0, articles: (arts.get(s.id) || []).length, lastOk: st.lastOk || null, lastAttempt: st.lastAttempt || null, lastError: st.lastError || null, failures: st.failures || 0 }; };
  const unreadByFeed = () => { rebuild(); const m = new Map(); for (const a of all) if (!(state.items[a.id] || {}).read) m.set(a.feed, (m.get(a.feed) || 0) + 1); return m; };

  // ---------- queries ----------
  const inAggregate = (a) => { const s = subs.subs[a.feed]; return s && s.enabled && !s.hidden; }; // hidden or disabled feeds stay out of All / Latest / Unread / categories
  const match = (a, f, st) => {
    const s = st[a.id] || {}, sub = subs.subs[a.feed];
    if (f.feed && a.feed !== f.feed) return false;
    if (f.cat !== undefined && f.cat !== null && !(sub && (f.cat === '' ? !sub.categories.length : sub.categories.includes(f.cat)))) return false;
    if (f.view === 'unread' && s.read) return false;
    if (f.view === 'later' && !s.later) return false; if (f.view === 'bookmarks' && !s.bookmark) return false; if (f.view === 'favorites' && !s.fav) return false; if (f.view === 'library' && !s.topic) return false; if (f.view === 'today' && Date.parse(a.ts) < f.midnight) return false; if (f.view === 'recent' && !s.read) return false; if (f.track && s.track !== f.track) return false;
    if (f.view === 'latest' && Date.parse(a.ts) < f.since) return false;
    if (f.topic && s.topic !== f.topic) return false;
    if (f.status === 'unread' && s.read) return false; if (f.status === 'read' && !s.read) return false;
    if (!['later', 'bookmarks', 'favorites', 'library', 'recent'].includes(f.view) && !f.feed && !inAggregate(a)) return false;
    if (f.q.length) { let hay = `${a.title} ${a.summary} ${sub ? sub.title : ''} ${a.tags.join(' ')} ${s.note || ''} ${s.topic || ''}`.toLowerCase(); if (!f.q.every((w) => hay.includes(w))) { if (!f.bodyOf) return false; hay += ` ${f.bodyOf(a)}`; if (!f.q.every((w) => hay.includes(w))) return false; } }
    return true;
  };
  const filterOf = (q) => {
    const g = (k) => { const v = q.get(k); return v == null ? '' : v; };
    return { view: g('view') || 'all', feed: g('feed'), cat: q.has('cat') ? g('cat') : undefined, status: g('status'), topic: g('topic'), q: g('q').toLowerCase().split(/\s+/).filter(Boolean), since: now() - 48 * HOUR, midnight: new Date(now()).setHours(0, 0, 0, 0), track: g('track') };
  };
  const candidates = (f) => { // flag-based views start from the state (so pruned articles remain), everything else from the cached article list
    rebuild();
    if (f.view === 'recent') return Object.entries(state.items).filter(([, s]) => s.read).sort((a, b) => b[1].read.localeCompare(a[1].read)).map(([id]) => metaOf(id)).filter(Boolean);
    if (['later', 'bookmarks', 'favorites', 'library'].includes(f.view)) return Object.keys(state.items).filter((id) => flagged(state.items[id])).map(metaOf).filter(Boolean).sort((a, b) => b.ts.localeCompare(a.ts));
    return all;
  };
  // Search looks at title, summary, source, tags, notes and topic everywhere. Full article text (stored per feed) is searched too, but only when the view is one
  // source or one category of at most 40 feeds, so a global search never reads every stored article body; `contentSearched` tells the UI which it was.
  const bodyCache = (f) => {
    if (!f.q.length) return false; const scope = f.feed ? 1 : f.cat !== undefined ? Object.values(subs.subs).filter((s) => (f.cat === '' ? !s.categories.length : s.categories.includes(f.cat))).length : Infinity; if (scope > 40) return false;
    const files = new Map(), txt = new Map(); f.bodyOf = (a) => { let t = txt.get(a.id); if (t === undefined) { if (!files.has(a.feed)) { try { files.set(a.feed, readJson(join(bodyDir, `${a.feed}.json`), {})); } catch { files.set(a.feed, {}); } } t = plain(files.get(a.feed)[a.id] || '').toLowerCase(); txt.set(a.id, t); } return t; }; return true;
  };
  const SORTS = { old: (a, b) => a.ts.localeCompare(b.ts), title: (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }) || b.ts.localeCompare(a.ts) };
  const articles = (q) => {
    const f = filterOf(q), offset = Math.max(0, Number(q.get('offset')) || 0), limit = Math.min(200, Math.max(1, Number(q.get('limit')) || 50)), contentSearched = bodyCache(f), hits = candidates(f).filter((a) => match(a, f, state.items)), sort = q.get('sort');
    if (SORTS[sort]) hits.sort(SORTS[sort]); else if (sort === 'source') { const t = (a) => ((subs.subs[a.feed] || {}).title || a.feedTitle || '').toLowerCase(); hits.sort((a, b) => t(a).localeCompare(t(b)) || b.ts.localeCompare(a.ts)); }
    return { total: hits.length, offset, limit, contentSearched, rows: hits.slice(offset, offset + limit).map(rowOf) };
  };
  const tree = () => {
    if (treeCache) return treeCache; rebuild(); const v = { all: 0, unread: 0, today: 0, latest: 0, later: 0, bookmarks: 0, favorites: 0, library: 0 }, cats = new Map(), since = now() - 48 * HOUR, midnight = new Date(now()).setHours(0, 0, 0, 0);
    for (const s of Object.values(subs.subs)) for (const c of s.categories.length ? s.categories : ['']) { if (!cats.has(c)) cats.set(c, { name: c, feeds: 0, unread: 0 }); cats.get(c).feeds++; }
    for (const c of subs.cats) if (!cats.has(c)) cats.set(c, { name: c, feeds: 0, unread: 0 }); // declared but empty categories stay visible
    for (const a of all) { if (!inAggregate(a)) continue; const s = state.items[a.id] || {}, unread = !s.read, t = Date.parse(a.ts); v.all++; if (unread) v.unread++; if (t >= since) v.latest++; if (t >= midnight) v.today++; if (unread) for (const c of subs.subs[a.feed].categories.length ? subs.subs[a.feed].categories : ['']) cats.get(c).unread++; }
    for (const s of Object.values(state.items)) { if (s.later) v.later++; if (s.bookmark) v.bookmarks++; if (s.fav) v.favorites++; if (s.topic) v.library++; }
    const rank = (n) => { const i = subs.cats.indexOf(n); return i < 0 ? 1e9 : i; };
    return (treeCache = { views: v, categories: [...cats.values()].sort((a, b) => (a.name === '') - (b.name === '') || rank(a.name) - rank(b.name) || a.name.localeCompare(b.name)), subscriptions: Object.keys(subs.subs).length });
  };
  const subscriptions = (q) => {
    const text = (q.get('q') || '').toLowerCase().trim(), cat = q.get('cat'), stt = q.get('state') || '', offset = Math.max(0, Number(q.get('offset')) || 0), limit = Math.min(200, Math.max(1, Number(q.get('limit')) || 50)), un = unreadByFeed();
    const rows = Object.values(subs.subs).filter((s) => (!text || `${s.title} ${s.xmlUrl} ${s.categories.join(' ')}`.toLowerCase().includes(text)) && (cat == null || (cat === '' ? !s.categories.length : s.categories.includes(cat))) && (!stt || (stt === 'hidden' ? s.hidden : statusOfSub(s) === stt))).sort((a, b) => a.title.localeCompare(b.title));
    return { total: rows.length, offset, limit, rows: rows.slice(offset, offset + limit).map((s) => subRow(s, un)) };
  };

  // ---------- user state ----------
  const bump = (day, k, d = 1) => { const a = state.activity[day] || (state.activity[day] = { read: 0, saved: 0 }); a[k] = Math.max(0, (a[k] || 0) + d); }; // un-reading today's article takes it back out of today's count
  const entry = (id) => state.items[id] || (state.items[id] = {});
  const tidy = (id) => { const s = state.items[id]; if (s && !s.read && !flagged(s)) delete state.items[id]; };
  const setRead = (id, on) => { const s = entry(id), was = !!s.read; if (on === was) return false; if (on) { s.read = new Date(now()).toISOString(); bump(dayKey(now()), 'read'); } else { if (dayKey(Date.parse(s.read)) === dayKey(now())) bump(dayKey(now()), 'read', -1); delete s.read; } tidy(id); return true; };
  const snapOf = (a) => { const sub = subs.subs[a.feed]; return { feed: a.feed, feedTitle: sub ? sub.title : a.feedTitle || '', title: a.title, link: a.link, author: a.author, ts: a.ts, summary: a.summary, full: a.full, tags: a.tags }; };
  const patchArticle = (id, p) => {
    const a = metaOf(id); if (!a) throw fail('unknown article', 404); if (!p || typeof p !== 'object') throw fail('invalid patch');
    if (Object.keys(state.items).length >= STATE_CAP && !state.items[id]) throw fail('too many tracked articles');
    const s = entry(id); let changed = false;
    try {
    if ('read' in p) { if (typeof p.read !== 'boolean') throw fail('read must be boolean'); changed = setRead(id, p.read) || changed; }
    for (const f of FLAGS) if (f in p) { if (typeof p[f] !== 'boolean') throw fail(`${f} must be boolean`); if (!!s[f] !== p[f]) { p[f] ? (s[f] = true) : delete s[f]; changed = true; if (p[f]) bump(dayKey(now()), 'saved'); } }
    if ('note' in p) { if (typeof p.note !== 'string' || p.note.length > NOTE_MAX) throw fail('note too long'); if ((s.note || '') !== p.note) { p.note ? (s.note = p.note) : delete s.note; changed = true; } }
    if ('topic' in p) { if (typeof p.topic !== 'string') throw fail('topic must be text'); const t = str(p.topic, TOPIC_MAX); if ((s.topic || '') !== t) { if (t) { s.topic = t; s.savedAt = new Date(now()).toISOString(); bump(dayKey(now()), 'saved'); } else { delete s.topic; delete s.savedAt; } changed = true; } }
    if ('track' in p) { if (typeof p.track !== 'string') throw fail('track must be text'); const t = str(p.track, 80); if (t && !getTracks().some((x) => x.id === t)) throw fail('unknown learning track'); if ((s.track || '') !== t) { t ? (s.track = t) : delete s.track; changed = true; } }
    if (flagged(s)) s.snap = snapOf(a); else delete s.snap;
    } finally { tidy(id); }
    if (changed) touch('state'); return { changed, row: rowOf(a), note: (state.items[id] || {}).note || '' };
  };
  const markRead = (q) => { // marks every unread article matching the filter; never touches flags
    const f = filterOf(q); f.status = 'unread'; let n = 0; for (const a of candidates(f)) if (match(a, f, state.items) && setRead(a.id, true)) n++;
    if (n) touch('state'); return { marked: n };
  };
  const detail = (id) => {
    const a = metaOf(id); if (!a) throw fail('unknown article', 404);
    let html = ''; try { if (!bodies.has(a.feed)) { if (bodies.size > 20) bodies.delete(bodies.keys().next().value); bodies.set(a.feed, readJson(join(bodyDir, `${a.feed}.json`), {})); } html = bodies.get(a.feed)[id] || ''; } catch { /* no stored body */ }
    return { ...rowOf(a), html, note: (state.items[id] || {}).note || '', siteUrl: (subs.subs[a.feed] || {}).htmlUrl || '' };
  };
  const topics = () => { const m = new Map(); for (const s of Object.values(state.items)) if (s.topic) m.set(s.topic, (m.get(s.topic) || 0) + 1); return [...m].sort((a, b) => a[0].localeCompare(b[0])).map(([name, count]) => ({ name, count })); };
  const stats = () => {
    const t = tree(), day = now(), by = []; for (let i = 13; i >= 0; i--) { const k = dayKey(day - i * DAY), a = state.activity[k] || {}; by.push({ day: k, read: a.read || 0, saved: a.saved || 0 }); }
    let streak = 0; for (let i = 0; i < 400; i++) { const a = state.activity[dayKey(day - i * DAY)]; if (a && a.read) streak++; else if (i > 0) break; }
    const recent = Object.entries(state.items).filter(([, s]) => s.read).map(([id, s]) => ({ id, read: s.read })).sort((a, b) => b.read.localeCompare(a.read)).slice(0, 10).map((s) => { const m = metaOf(s.id); return m && { title: m.title, feedTitle: (subs.subs[m.feed] || {}).title || m.feedTitle || '', at: s.read, id: m.id }; }).filter(Boolean);
    const failing = Object.values(subs.subs).filter((s) => s.enabled && (status.feeds[s.id] || {}).failures).length;
    return { subscriptions: t.subscriptions, enabled: Object.values(subs.subs).filter((s) => s.enabled).length, failing, articles: t.views.all, unread: t.views.unread, later: t.views.later, bookmarks: t.views.bookmarks, favorites: t.views.favorites, library: t.views.library, readToday: (by[13] || {}).read || 0, readWeek: by.slice(7).reduce((n, d) => n + d.read, 0), streak, byDay: by, topics: topics(), recent, totalRead: Object.values(state.items).filter((s) => s.read).length };
  };

  // ---------- management: follow, categories, bulk actions, duplicates, settings, backup ----------
  const removeSub = (id) => { // unsubscribe: removes the feed and its cached articles; notes, bookmarks, Library topics and track links keep their snapshots
    const sub = subs.subs[id]; if (!sub) return false;
    for (const a of arts.get(id) || []) { const st = state.items[a.id]; if (flagged(st)) st.snap = snapOf(a); }
    delete subs.subs[id]; delete status.feeds[id]; arts.delete(id); dropFeedFiles(id); pendingQ = pendingQ.filter((i) => i !== id); queuedSet.delete(id); touch('subs'); touch('status'); touch('arts'); touch('state'); return true;
  };
  const follow = (items, categories = []) => {
    const idx = canonIndex(), out = [], fresh = [];
    for (const it of items.slice(0, 200)) {
      try { const r = addSub({ xmlUrl: str(it.url, 2000), title: str(it.title, 200), htmlUrl: it.htmlUrl, description: it.description, categories: [...categories, ...(Array.isArray(it.categories) ? it.categories : [])] }, idx); out.push({ url: it.url, ...r }); if (!r.duplicate) fresh.push(r.id); } catch (e) { out.push({ url: it.url, error: e.message }); }
    }
    touch('subs'); if (autoSync && fresh.length) enqueue(fresh, { front: true }); return out;
  };
  const catNames = () => { const set = new Set(subs.cats); for (const x of Object.values(subs.subs)) x.categories.forEach((c) => set.add(c)); return set; };
  const cleanCat = (v) => { const c = str(v, CAT_MAX); if (!c) throw fail('category name required'); return c; };
  const createCategory = (name) => { const c = cleanCat(name); if (catNames().has(c)) throw fail('category already exists', 409); ensureCat(c); touch('subs'); return { name: c }; };
  const renameCategory = (from, to) => { // renaming onto an existing name merges the two
    const a = cleanCat(from), b = cleanCat(to); if (!catNames().has(a)) throw fail('unknown category', 404); if (a === b) return { name: b, merged: false, feeds: 0 };
    const merged = catNames().has(b); let feeds = 0;
    for (const x of Object.values(subs.subs)) if (x.categories.includes(a)) { x.categories = [...new Set(x.categories.map((c) => (c === a ? b : c)))]; feeds++; }
    const i = subs.cats.indexOf(a); if (i >= 0) { if (subs.cats.includes(b)) subs.cats.splice(i, 1); else subs.cats[i] = b; } else ensureCat(b);
    touch('subs'); return { name: b, merged, feeds };
  };
  const deleteCategory = (name) => { // feeds stay subscribed (uncategorized when it was their only category); articles and reading state are untouched
    const c = cleanCat(name); if (!catNames().has(c)) throw fail('unknown category', 404); let feeds = 0;
    for (const x of Object.values(subs.subs)) if (x.categories.includes(c)) { x.categories = x.categories.filter((y) => y !== c); feeds++; }
    subs.cats = subs.cats.filter((y) => y !== c); touch('subs'); return { deleted: c, feeds };
  };
  const reorderCategories = (order) => {
    if (!Array.isArray(order)) throw fail('order must be a list'); const known = catNames(), next = [];
    for (const n of [...order.map((x) => str(x, CAT_MAX)), ...subs.cats, ...known]) if (known.has(n) && !next.includes(n)) next.push(n);
    subs.cats = next; touch('subs'); return { order: next };
  };
  const BULK = new Set(['enable', 'disable', 'hide', 'unhide', 'move', 'addCategory', 'removeCategory', 'remove', 'refresh']);
  const bulk = (b) => {
    const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(String))].filter((id) => subs.subs[id]).slice(0, 5000); if (!ids.length) throw fail('select at least one feed'); if (!BULK.has(b.action)) throw fail('unknown bulk action');
    let cat = '', n = 0; if (b.action === 'move') cat = str(b.category, CAT_MAX); else if (b.action === 'addCategory' || b.action === 'removeCategory') cat = cleanCat(b.category);
    if (b.action === 'refresh') return { queued: enqueue(ids), selected: ids.length };
    for (const id of ids) {
      const x = subs.subs[id];
      if (b.action === 'enable' || b.action === 'disable') { if (x.enabled !== (b.action === 'enable')) { x.enabled = b.action === 'enable'; n++; } }
      else if (b.action === 'hide' || b.action === 'unhide') { if (!!x.hidden !== (b.action === 'hide')) { x.hidden = b.action === 'hide'; n++; } }
      else if (b.action === 'move') { x.categories = cat ? [cat] : []; n++; }
      else if (b.action === 'addCategory') { if (!x.categories.includes(cat)) { x.categories.push(cat); n++; } }
      else if (b.action === 'removeCategory') { if (x.categories.includes(cat)) { x.categories = x.categories.filter((y) => y !== cat); n++; } }
      else if (b.action === 'remove') { if (removeSub(id)) n++; }
    }
    if (cat && b.action !== 'removeCategory') ensureCat(cat); touch('subs'); if (b.action === 'enable' && autoSync) enqueue(ids);
    return { changed: n, selected: ids.length };
  };
  const merge = (b) => { // keep one subscription, fold the categories of the others into it, unsubscribe the rest (their flagged articles keep snapshots)
    const keep = subs.subs[b.keep]; if (!keep) throw fail('unknown subscription', 404);
    const rest = [...new Set((Array.isArray(b.remove) ? b.remove : []).map(String))].filter((id) => id !== keep.id && subs.subs[id]); if (!rest.length) throw fail('choose at least one duplicate to merge');
    for (const id of rest) { for (const c of subs.subs[id].categories) if (!keep.categories.includes(c)) keep.categories.push(c); removeSub(id); }
    touch('subs'); return { kept: keep.id, merged: rest.length, categories: keep.categories };
  };
  const duplicates = () => { // possible duplicates = same normalized title (e.g. a FeedBurner URL and the blog's own feed); exact URL duplicates can never exist (canonical URL is the identity)
    const norm = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(), by = new Map(), un = unreadByFeed();
    for (const x of Object.values(subs.subs)) { const k = norm(x.title); if (k.length > 2) (by.get(k) || by.set(k, []).get(k)).push(x); }
    return { groups: [...by.values()].filter((g) => g.length > 1).slice(0, 100).map((g) => ({ reason: 'Same title', feeds: g.map((x) => subRow(x, un)) })) };
  };
  const feedDetail = (id) => {
    const x = subs.subs[id]; if (!x) throw fail('unknown subscription', 404); const un = unreadByFeed(), canon = canonIndex();
    const sim = discover.similar(x.xmlUrl, new Set(canon.keys()), x.categories).map((f) => ({ ...f, subId: canon.get(canonFeedUrl(f.url)) || null }));
    return { ...subRow(x, un), recent: (arts.get(id) || []).slice(0, 5).map((a) => ({ id: a.id, title: a.title, date: a.ts })), similar: sim };
  };
  const getSettings = () => ({ intervalMin: Math.round(intervalMs / 60000), minIntervalMin: 5, maxIntervalMin: 1440, autoSync });
  const setSettings = (b) => {
    if ('intervalMin' in b) {
      const m = Number(b.intervalMin); if (!Number.isFinite(m) || m < 5 || m > 1440) throw fail('refresh interval must be between 5 and 1440 minutes');
      subs.settings.intervalMin = Math.round(m); intervalMs = Math.round(m) * 60000; const t = now();
      for (const st of Object.values(status.feeds)) if (!st.failures && st.nextCheck > t + intervalMs * 1.2) st.nextCheck = t + intervalMs; // a shorter interval takes effect now, not after the old schedule
      touch('subs'); touch('status');
    }
    return getSettings();
  };
  const exportList = (q) => { // OPML scope: everything, or only the chosen categories (a feed keeps just the chosen categories) and/or feeds
    const cats = q.getAll('cat'), ids = new Set(q.getAll('feed')), all_ = Object.values(subs.subs); if (!cats.length && !ids.size) return all_;
    return all_.filter((x) => ids.has(x.id) || x.categories.some((c) => cats.includes(c)) || (cats.includes('') && !x.categories.length)).map((x) => (ids.has(x.id) || !cats.length ? x : { ...x, categories: x.categories.filter((c) => cats.includes(c)) }));
  };
  const backup = () => ({ app: 'learning-feeds-backup', version: 1, at: new Date(now()).toISOString(), note: 'Subscriptions, categories, settings, read state, notes, bookmarks, Library topics, track links and activity. Cached articles are not included; they re-sync. OPML cannot carry any of this except subscriptions and categories.', subscriptions: { subs: subs.subs, cats: subs.cats, settings: subs.settings }, state: { items: state.items, activity: state.activity } });
  const cleanItem = (it) => {
    const o = {}, t = (v, n) => (typeof v === 'string' ? v.slice(0, n) : ''); for (const f of FLAGS) if (it[f] === true) o[f] = true;
    for (const [k, n] of [['read', 40], ['topic', TOPIC_MAX], ['track', 80], ['savedAt', 40]]) if (t(it[k], n)) o[k] = t(it[k], n); if (t(it.note, NOTE_MAX)) o.note = t(it.note, NOTE_MAX);
    if (it.snap && typeof it.snap === 'object') o.snap = { feed: t(it.snap.feed, 40), feedTitle: t(it.snap.feedTitle, 200), title: t(it.snap.title, 300), link: t(it.snap.link, 2000), author: t(it.snap.author, 120), ts: t(it.snap.ts, 40), summary: t(it.snap.summary, 400), full: !!it.snap.full, tags: Array.isArray(it.snap.tags) ? it.snap.tags.map((x) => t(x, 60)).slice(0, 10) : [] };
    return o;
  };
  const restore = (text) => { // merge-only: nothing already present is overwritten or removed
    let j; try { j = JSON.parse(text); } catch { throw fail('not valid JSON'); } if (!j || j.app !== 'learning-feeds-backup' || !j.subscriptions || !j.state) throw fail('not a Learning Dashboard feeds backup');
    const idx = canonIndex(), r = { subscriptions: 0, existing: 0, invalid: 0, items: 0, itemsMerged: 0 };
    for (const o of Object.values(j.subscriptions.subs || {})) {
      try { const x = addSub({ xmlUrl: String(o.xmlUrl), title: o.title, htmlUrl: o.htmlUrl, description: o.description, categories: Array.isArray(o.categories) ? o.categories : [] }, idx); if (x.duplicate) r.existing++; else { r.subscriptions++; if (o.enabled === false) subs.subs[x.id].enabled = false; if (o.hidden === true) subs.subs[x.id].hidden = true; } } catch { r.invalid++; }
    }
    for (const c of j.subscriptions.cats || []) if (typeof c === 'string' && c.trim()) ensureCat(str(c, CAT_MAX));
    for (const [id, raw] of Object.entries(j.state.items || {})) {
      if (!/^\w{1,40}$/.test(id) || !raw || typeof raw !== 'object') continue; const it = cleanItem(raw), cur = state.items[id];
      if (!cur) { if (Object.keys(state.items).length < STATE_CAP && Object.keys(it).length) { state.items[id] = it; r.items++; } continue; }
      let ch = false; for (const [k, v] of Object.entries(it)) if (cur[k] === undefined) { cur[k] = v; ch = true; } if (ch) r.itemsMerged++;
    }
    for (const [d, a] of Object.entries(j.state.activity || {})) { if (!/^\d{4}-\d\d-\d\d$/.test(d) || !a) continue; const c = state.activity[d] || (state.activity[d] = { read: 0, saved: 0 }); c.read = Math.max(c.read || 0, Number(a.read) || 0); c.saved = Math.max(c.saved || 0, Number(a.saved) || 0); }
    touch('subs'); touch('state'); return r;
  };

  // ---------- sync ----------
  const run = { running: false, queued: 0, total: 0, done: 0, failed: 0, added: 0, startedAt: null, finishedAt: null }; let pendingQ = [], queuedSet = new Set(), active = 0; const inflight = new Set(); const hostBusy = new Map();
  const hostOf = (id) => { try { return new URL(subs.subs[id].xmlUrl).hostname; } catch { return ''; } };
  const ingest = (id, feed, url) => {
    const sub = subs.subs[id], list = arts.get(id) || [], have = new Set(list.map((a) => a.id)), t = now(), fresh = [], bodiesNew = {};
    for (const it of feed.items) {
      const aid = idOf(`${id}|${it.guid || it.link || `${it.title}|${it.date || ''}`}`, 16); if (have.has(aid)) continue; have.add(aid);
      const seen = new Date(t).toISOString(), ts = it.date && Date.parse(it.date) <= t + DAY ? it.date : seen, html = sanitizeHtml(it.html, it.link || url);
      fresh.push({ id: aid, feed: id, title: it.title.slice(0, 300), link: it.link, author: it.author.slice(0, 120), ts, seen, summary: it.summary, tags: it.tags, full: it.hasFull, img: thumbOf(html) }); if (html) bodiesNew[aid] = html;
    }
    if (fresh.length) {
      const merged = [...fresh, ...list].sort((a, b) => b.ts.localeCompare(a.ts)), keep = merged.filter((a, i) => i < KEEP_PER_FEED || flagged(state.items[a.id]));
      arts.set(id, keep); saveArts(id);
      let old = {}; try { old = readJson(join(bodyDir, `${id}.json`), {}); } catch { /* replaced */ } const nb = {}; for (const a of keep) { const b = bodiesNew[a.id] || old[a.id]; if (b) nb[a.id] = b; }
      writeJson(join(bodyDir, `${id}.json`), nb); bodies.delete(id); touch('arts');
    }
    if (feed.title && (!sub.title || sub.title === new URL(sub.xmlUrl).hostname)) { sub.title = feed.title.slice(0, 200); touch('subs'); }
    if (feed.siteUrl && !sub.htmlUrl) { sub.htmlUrl = feed.siteUrl; touch('subs'); }
    return fresh.length;
  };
  const syncOne = async (id) => {
    const sub = subs.subs[id]; if (!sub) return; const st = status.feeds[id] || (status.feeds[id] = {}), t = now();
    st.lastAttempt = new Date(t).toISOString();
    try {
      const r = await fetcher(sub.xmlUrl, { validators: { etag: st.etag, lastModified: st.lastModified }, ...fetchOpts });
      if (r.status === 304) { /* unchanged */ }
      else if (r.status === 429 || r.status === 503) throw Object.assign(new Error(`HTTP ${r.status} (rate limited or unavailable)`), { retryAfter: retryAfterMs(r.headers['retry-after']) });
      else if (r.status >= 400) throw new Error(`HTTP ${r.status}`);
      else if (r.status >= 300) throw new Error(`unexpected redirect status ${r.status}`);
      else { const added = ingest(id, parseFeed(decodeBody(r.body, r.headers['content-type']), r.url), r.url); run.added += added; st.etag = r.headers.etag || null; st.lastModified = r.headers['last-modified'] || null; st.lastNew = added ? new Date(t).toISOString() : st.lastNew; }
      st.lastOk = new Date(t).toISOString(); st.failures = 0; st.lastError = null; st.nextCheck = t + Math.round(intervalMs * (0.9 + Math.random() * 0.2));
    } catch (e) {
      st.failures = (st.failures || 0) + 1; st.lastError = String(e.message || e).slice(0, 300); st.nextCheck = t + backoffMs(st.failures, e.retryAfter || 0, intervalMs); run.failed++;
    }
    touch('status');
  };
  const pump = () => {
    while (active < concurrency) {
      const k = pendingQ.findIndex((id) => subs.subs[id] && (hostBusy.get(hostOf(id)) || 0) < perHost); if (k < 0) break;
      const [id] = pendingQ.splice(k, 1), h = hostOf(id); queuedSet.delete(id); inflight.add(id); active++; hostBusy.set(h, (hostBusy.get(h) || 0) + 1);
      syncOne(id).catch(() => {}).finally(() => { inflight.delete(id); active--; hostBusy.set(h, hostBusy.get(h) - 1); run.done++; setImmediate(pump); });
    }
    run.queued = pendingQ.length;
    if (!pendingQ.length && !active && run.running) { run.running = false; run.finishedAt = new Date(now()).toISOString(); status.lastRunAt = run.finishedAt; touch('status'); flush(); waiters.splice(0).forEach((w) => w()); }
  };
  const waiters = [];
  function enqueue(ids, { front = false } = {}) {
    init(); const add = ids.filter((id) => subs.subs[id] && subs.subs[id].enabled && !queuedSet.has(id)); if (!add.length) return 0;
    if (!run.running) Object.assign(run, { running: true, total: 0, done: 0, failed: 0, added: 0, startedAt: new Date(now()).toISOString(), finishedAt: null });
    add.forEach((id) => queuedSet.add(id)); run.total += add.length; pendingQ = front ? [...add, ...pendingQ] : [...pendingQ, ...add]; setImmediate(pump); return add.length;
  }
  const idle = () => (run.running ? new Promise((r) => waiters.push(r)) : Promise.resolve());
  const refresh = (b = {}) => {
    init(); let ids;
    if (b.feed) { if (!subs.subs[b.feed]) throw fail('unknown subscription', 404); ids = [b.feed]; }
    else { ids = Object.values(subs.subs).filter((s) => s.enabled && (b.category == null || (b.category === '' ? !s.categories.length : s.categories.includes(b.category))) && (!b.failedOnly || (status.feeds[s.id] || {}).failures)).map((s) => s.id); }
    return { queued: enqueue(ids, { front: !!b.feed }), total: ids.length };
  };
  const syncStatus = () => { init(); const last = Object.values(status.feeds).map((s) => s.lastOk).filter(Boolean).sort().pop() || null; return { ...run, lastSuccess: last, lastRunAt: status.lastRunAt, autoSync, intervalMin: Math.round(intervalMs / 60000) }; };
  const due = () => { init(); const t = now(); return Object.values(subs.subs).filter((s) => s.enabled && !queuedSet.has(s.id) && !((status.feeds[s.id] || {}).nextCheck > t)).map((s) => s.id).slice(0, 300); };
  const start = () => { if (!autoSync || timer) return; const go = () => { try { enqueue(due()); } catch (e) { console.error('feeds sync:', e.message); } }; tick = setTimeout(go, 5000); tick.unref(); timer = setInterval(go, 60000); timer.unref(); };
  const stop = () => { clearInterval(timer); clearTimeout(tick); timer = null; flush(); };

  // ---------- HTTP ----------
  let discoverBusy = 0;
  const handle = async (req, res, url, send, body) => {
    const p = url.pathname.replace(/^\/api\/feeds/, '') || '/', m = req.method, js = (o, h) => send(200, JSON.stringify(o), 'application/json', { 'cache-control': 'no-store', ...h });
    const subscribedSet = () => new Set(canonIndex().keys()), withId = (f) => ({ ...f, subId: canonIndex().get(canonFeedUrl(f.url)) || null });
    const guarded = async (fn) => { if (discoverBusy >= 3) throw fail('too many discovery requests in progress; try again in a moment', 429); discoverBusy++; try { return await fn(); } finally { discoverBusy--; } };
    try {
      init(); let x;
      if (m === 'GET') {
        if (p === '/discover') { const r = await guarded(() => discover.search(url.searchParams.get('q') || '', subscribedSet())); return js({ ...r, feeds: r.feeds.map(withId) }); }
        if (p === '/discover/preview') { const f = await guarded(() => discover.preview(url.searchParams.get('url') || '')); return js(withId(f)); }
        if (p === '/discover/collections') { const cs = discover.collections(subscribedSet()); return js({ verified: discover.catalog().verified, collections: cs.map((c) => ({ ...c, feeds: c.feeds.map(withId) })) }); }
        if (p === '/discover/topics') return js({ topics: discover.topics() });
        if (p === '/discover/recommended') return js({ feeds: discover.recommend(subscribedSet()).map(withId), basis: 'Based on the catalog topics of the feeds you already follow. No popularity data is used.' });
        if (p === '/discover/similar') return js({ feeds: discover.similar(url.searchParams.get('url') || '', subscribedSet(), url.searchParams.getAll('topic')).map(withId) });
        if (p === '/settings') return js(getSettings());
        if (p === '/tracks') return js({ tracks: getTracks().map((t) => ({ id: t.id, title: t.title })) });
        if (p === '/subscriptions/duplicates') return js(duplicates());
        if ((x = p.match(/^\/subscriptions\/(\w+)$/))) return js(feedDetail(x[1]));
        if (p === '/backup') return send(200, JSON.stringify(backup(), null, 1), 'application/json', { 'content-disposition': 'attachment; filename="learning-dashboard-feeds-backup.json"', 'cache-control': 'no-store' });
        if (p === '/status') return js(syncStatus());
        if (p === '/tree') return js(tree());
        if (p === '/stats') return js(stats());
        if (p === '/topics') return js({ topics: topics() });
        if (p === '/articles') return js(articles(url.searchParams));
        if (p === '/subscriptions') return js(subscriptions(url.searchParams));
        if (p === '/imports') return js({ imports: subs.imports });
        if ((x = p.match(/^\/article\/(\w+)$/))) return js(detail(x[1]));
        if (p === '/opml') return send(200, buildOpml(exportList(url.searchParams)), 'text/x-opml; charset=utf-8', { 'content-disposition': 'attachment; filename="learning-dashboard-feeds.opml"' });
      } else if (m === 'POST') {
        if (p === '/import') return js(importOpml((await body.raw(IMPORT_MAX)).toString('utf8').replace(/^\uFEFF/, '')));
        if (p === '/import/preview') return js(previewOpml((await body.raw(IMPORT_MAX)).toString('utf8').replace(/^\uFEFF/, '')));
        if (p === '/import/commit') return js(commitPreview(await body()));
        if (p === '/restore') return js(restore((await body.raw(IMPORT_MAX)).toString('utf8')));
        if (p === '/refresh') return js(refresh(await body()));
        if (p === '/categories') return js(createCategory((await body()).name));
        if (p === '/categories/order') return js(reorderCategories((await body()).order));
        if (p === '/subscriptions/bulk') return js(bulk(await body()));
        if (p === '/subscriptions/merge') return js(merge(await body()));
        if (p === '/subscriptions/add-many') { const b = await body(); if (!Array.isArray(b.feeds)) throw fail('feeds must be a list'); const cats = (Array.isArray(b.categories) ? b.categories : b.category ? [b.category] : []).map((c) => cleanCat(c)); return js({ results: follow(b.feeds, cats) }); }
        if (p === '/mark-read') { const b = await body(); const q = new URLSearchParams(Object.entries(b).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)])); return js(markRead(q)); }
        if (p === '/subscriptions') {
          const b = await body(), cats = (Array.isArray(b.categories) ? b.categories : b.category ? [b.category] : []).map((c) => cleanCat(c)), [r] = follow([{ url: b.url, title: b.title, htmlUrl: b.htmlUrl, description: b.description }], cats);
          if (r.error) throw fail(r.error); return js(r);
        }
      } else if (m === 'PATCH') {
        if (p === '/categories') { const b = await body(); return js(renameCategory(b.name, b.newName)); }
        if (p === '/settings') return js(setSettings(await body()));
        if ((x = p.match(/^\/article\/(\w+)$/))) return js(patchArticle(x[1], await body()));
        if ((x = p.match(/^\/subscriptions\/(\w+)$/))) {
          const s = subs.subs[x[1]]; if (!s) throw fail('unknown subscription', 404); const b = await body();
          for (const k of ['enabled', 'hidden']) if (k in b) { if (typeof b[k] !== 'boolean') throw fail(`${k} must be boolean`); s[k] = b[k]; }
          if ('title' in b) { const t = str(b.title, 200); if (!t) throw fail('title required'); s.title = t; }
          if ('categories' in b) { if (!Array.isArray(b.categories)) throw fail('categories must be a list'); s.categories = [...new Set(b.categories.map((c) => str(c, CAT_MAX)).filter(Boolean))].slice(0, 20); }
          if ('htmlUrl' in b) s.htmlUrl = str(b.htmlUrl, 500);
          if ('xmlUrl' in b) { // the id stays (article ids derive from it); only the address changes, and the fetch state restarts
            const u = str(b.xmlUrl, 2000), canon = canonFeedUrl(u); if (!canon) throw fail('not an http(s) URL'); if (!allowPrivate) try { checkFeedUrl(u); } catch (e) { throw fail(e.message); }
            const other = canonIndex().get(canon); if (other && other !== s.id) throw fail('another subscription already uses this feed URL (use Merge)', 409);
            if (u !== s.xmlUrl) { s.xmlUrl = u; status.feeds[s.id] = {}; touch('status'); if (autoSync) enqueue([s.id], { front: true }); }
          }
          s.categories.forEach(ensureCat);
          touch('subs'); if (b.enabled === true && autoSync) enqueue([s.id], { front: true }); return js(subRow(s, unreadByFeed()));
        }
      } else if (m === 'DELETE' && p === '/categories') return js(deleteCategory(url.searchParams.get('name')));
      else if (m === 'DELETE' && (x = p.match(/^\/subscriptions\/(\w+)$/))) { // unsubscribe: notes/bookmarks/Library items keep their snapshots
        if (!removeSub(x[1])) throw fail('unknown subscription', 404); return js({ removed: true });
      }
    } catch (e) { return send(e.code && Number.isInteger(e.code) ? e.code : 500, JSON.stringify({ error: e.message })); }
    send(404, '{"error":"not found"}');
  };
  const ready = (fn) => (...a) => { init(); return fn(...a); }; // direct callers (tests, scripts) get lazy loading too
  return { handle, init, flush, start, stop, idle, syncStatus, exportOpml: ready((q) => buildOpml(exportList(q || new URLSearchParams()))), discover, ...Object.fromEntries(Object.entries({ refresh, enqueue, importOpml, analyze, commit, previewOpml, commitPreview, follow, createCategory, renameCategory, deleteCategory, reorderCategories, bulk, merge, duplicates, feedDetail, getSettings, setSettings, backup, restore, articles, tree, subscriptions, patchArticle, markRead, detail, stats, due, topics }).map(([k, fn]) => [k, ready(fn)])) };
}
