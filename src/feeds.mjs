// Feeds: a standalone RSS/Atom reader inside the Learning Dashboard. Storage follows the repo's progress stores (server-written JSON, atomic tmp+rename,
// one .bak, a corrupt file throws and is never overwritten):
//   learning/feeds/subscriptions.json  subscriptions, categories, import reports          (committed by the user, like learning/progress/)
//   learning/feeds/state.json          read/later/bookmark/favorite flags, notes, topics, activity (committed by the user)
//   learning/feeds/cache/              fetch status (ETag, errors), article metadata and article bodies (gitignored, rebuildable)
// Sync: conditional GETs, bounded global + per-host concurrency, exponential backoff, Retry-After; feed URLs pass the SSRF guard in feeds-net.mjs;
// article HTML is sanitized once at ingest (feeds-parse.mjs). Lists are paginated on the server so the browser never receives the article history.
import { readFileSync, writeFileSync, renameSync, copyFileSync, existsSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fetchFeed, checkFeedUrl, retryAfterMs } from './feeds-net.mjs';
import { parseFeed, parseOpml, buildOpml, canonFeedUrl, decodeBody, sanitizeHtml, idOf, plain } from './feeds-parse.mjs';

const HOUR = 36e5, DAY = 864e5, KEEP_PER_FEED = 100, FLAGS = ['later', 'bookmark', 'fav'], NOTE_MAX = 20000, TOPIC_MAX = 80, CAT_MAX = 120, STATE_CAP = 150000, IMPORT_MAX = 20 * 1024 * 1024;
const fail = (msg, code = 400) => Object.assign(new Error(msg), { code });
const str = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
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

export function createFeeds({ dir, autoSync = false, intervalMs = 30 * 60e3, concurrency = 6, perHost = 2, fetcher = fetchFeed, fetchOpts = {}, now = Date.now, allowPrivate = false } = {}) {
  if (allowPrivate) fetchOpts = { ...fetchOpts, allowPrivate: true }; // tests only: lets a loopback fixture server be subscribed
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
    subs = { rev: s.rev || 0, subs: s.subs, imports: s.imports || [] }; state = { rev: st.rev || 0, items: st.items, activity: st.activity || {} }; status = { feeds: stat.feeds || {}, lastRunAt: stat.lastRunAt || null };
  };
  const touch = (what) => { dirty.add(what); ver++; treeCache = null; if (what === 'arts') all = null; if (!saveT) { saveT = setTimeout(flush, 300); saveT.unref(); } };
  const flush = () => {
    if (saveT) { clearTimeout(saveT); saveT = null; } if (!subs) return;
    if (dirty.has('subs')) { subs.rev++; writeJson(subsPath, { app: 'learning-feeds', rev: subs.rev, subs: subs.subs, imports: subs.imports }, true); }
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
  const flagged = (s) => s && (FLAGS.some((f) => s[f]) || s.topic || s.note);
  const rowOf = (a) => {
    const s = state.items[a.id] || {}, sub = subs.subs[a.feed];
    return { id: a.id, feed: a.feed, feedTitle: sub ? sub.title : a.feedTitle || '', title: a.title, link: a.link, author: a.author, date: a.ts, summary: a.summary, full: a.full, tags: a.tags, read: !!s.read, later: !!s.later, bookmark: !!s.bookmark, fav: !!s.fav, topic: s.topic || '', hasNote: !!s.note, saved: !!s.topic };
  };
  const metaOf = (id) => { rebuild(); const a = byId.get(id); if (a) return a; const s = state.items[id]; return s && s.snap ? { id, ...s.snap } : null; }; // pruned-from-cache articles still open from their snapshot

  // ---------- subscriptions ----------
  const canonIndex = () => new Map(Object.values(subs.subs).map((s) => [canonFeedUrl(s.xmlUrl), s.id]));
  const addSub = ({ xmlUrl, title = '', htmlUrl = '', categories = [] }, idx) => {
    const canon = canonFeedUrl(xmlUrl); if (!canon) throw new Error('not an http(s) URL');
    if (allowPrivate) new URL(xmlUrl); else checkFeedUrl(xmlUrl); // scheme, port, credentials, local/private host (final DNS check happens again on every fetch)
    const cats = [...new Set(categories.map((c) => str(c, CAT_MAX)).filter(Boolean))], known = idx.get(canon);
    if (known) { const s = subs.subs[known], more = cats.filter((c) => !s.categories.includes(c)); if (more.length) { s.categories.push(...more); } return { duplicate: true, id: known, categoriesAdded: more.length }; }
    const id = idOf(canon), host = new URL(xmlUrl).hostname;
    subs.subs[id] = { id, title: plain(title) || host, xmlUrl: xmlUrl.trim(), htmlUrl: str(htmlUrl, 500), categories: cats, enabled: true, hidden: false, addedAt: new Date(now()).toISOString() };
    idx.set(canon, id); return { duplicate: false, id };
  };
  const importOpml = (text) => {
    let list; try { list = parseOpml(text); } catch (e) { throw fail(e.message); }
    const idx = canonIndex(), r = { at: new Date(now()).toISOString(), found: list.length, added: 0, duplicates: 0, categoriesMerged: 0, invalid: [] }, fresh = [], cats = new Set();
    for (const o of list) {
      o.categories.forEach((c) => cats.add(c));
      if (!o.xmlUrl) { r.invalid.push({ title: o.title, url: '', reason: 'outline has no xmlUrl' }); continue; }
      try { const x = addSub(o, idx); if (x.duplicate) { r.duplicates++; r.categoriesMerged += x.categoriesAdded; } else { r.added++; fresh.push(x.id); } } catch (e) { r.invalid.push({ title: o.title, url: o.xmlUrl.slice(0, 300), reason: e.message }); }
    }
    r.categories = cats.size; r.invalidCount = r.invalid.length; r.invalid = r.invalid.slice(0, 200);
    subs.imports = [r, ...subs.imports].slice(0, 10); touch('subs');
    if (autoSync && fresh.length) enqueue(fresh);
    return { ...r, newIds: fresh.length };
  };
  const statusOfSub = (s) => { const st = status.feeds[s.id] || {}; return !s.enabled ? 'disabled' : st.failures ? 'failing' : st.lastOk ? 'ok' : 'pending'; };
  const subRow = (s, unread) => { const st = status.feeds[s.id] || {}; return { ...s, state: statusOfSub(s), unread: unread.get(s.id) || 0, articles: (arts.get(s.id) || []).length, lastOk: st.lastOk || null, lastAttempt: st.lastAttempt || null, lastError: st.lastError || null, failures: st.failures || 0 }; };
  const unreadByFeed = () => { rebuild(); const m = new Map(); for (const a of all) if (!(state.items[a.id] || {}).read) m.set(a.feed, (m.get(a.feed) || 0) + 1); return m; };

  // ---------- queries ----------
  const inAggregate = (a) => { const s = subs.subs[a.feed]; return s && s.enabled && !s.hidden; }; // hidden or disabled feeds stay out of All / Latest / Unread / categories
  const match = (a, f, st) => {
    const s = st[a.id] || {}, sub = subs.subs[a.feed];
    if (f.feed && a.feed !== f.feed) return false;
    if (f.cat !== undefined && f.cat !== null && !(sub && (f.cat === '' ? !sub.categories.length : sub.categories.includes(f.cat)))) return false;
    if (f.view === 'unread' && s.read) return false;
    if (f.view === 'later' && !s.later) return false; if (f.view === 'bookmarks' && !s.bookmark) return false; if (f.view === 'favorites' && !s.fav) return false; if (f.view === 'library' && !s.topic) return false;
    if (f.view === 'latest' && Date.parse(a.ts) < f.since) return false;
    if (f.topic && s.topic !== f.topic) return false;
    if (f.status === 'unread' && s.read) return false; if (f.status === 'read' && !s.read) return false;
    if (!['later', 'bookmarks', 'favorites', 'library'].includes(f.view) && !f.feed && !inAggregate(a)) return false;
    if (f.q) { const hay = `${a.title} ${a.summary} ${sub ? sub.title : ''} ${a.tags.join(' ')} ${s.note || ''} ${s.topic || ''}`.toLowerCase(); if (!f.q.every((w) => hay.includes(w))) return false; }
    return true;
  };
  const filterOf = (q) => {
    const g = (k) => { const v = q.get(k); return v == null ? '' : v; };
    return { view: g('view') || 'all', feed: g('feed'), cat: q.has('cat') ? g('cat') : undefined, status: g('status'), topic: g('topic'), q: g('q').toLowerCase().split(/\s+/).filter(Boolean), since: now() - 48 * HOUR };
  };
  const candidates = (f) => { // flag-based views start from the state (so pruned articles remain), everything else from the cached article list
    rebuild();
    if (['later', 'bookmarks', 'favorites', 'library'].includes(f.view)) return Object.keys(state.items).filter((id) => flagged(state.items[id])).map(metaOf).filter(Boolean).sort((a, b) => b.ts.localeCompare(a.ts));
    return all;
  };
  const articles = (q) => {
    const f = filterOf(q), offset = Math.max(0, Number(q.get('offset')) || 0), limit = Math.min(200, Math.max(1, Number(q.get('limit')) || 50)), hits = candidates(f).filter((a) => match(a, f, state.items));
    if (q.get('sort') === 'old') hits.sort((a, b) => a.ts.localeCompare(b.ts));
    return { total: hits.length, offset, limit, rows: hits.slice(offset, offset + limit).map(rowOf) };
  };
  const tree = () => {
    if (treeCache) return treeCache; rebuild(); const v = { all: 0, unread: 0, latest: 0, later: 0, bookmarks: 0, favorites: 0, library: 0 }, cats = new Map(), since = now() - 48 * HOUR;
    for (const s of Object.values(subs.subs)) for (const c of s.categories.length ? s.categories : ['']) { if (!cats.has(c)) cats.set(c, { name: c, feeds: 0, unread: 0 }); cats.get(c).feeds++; }
    for (const a of all) { if (!inAggregate(a)) continue; const s = state.items[a.id] || {}, unread = !s.read; v.all++; if (unread) v.unread++; if (Date.parse(a.ts) >= since) v.latest++; if (unread) for (const c of subs.subs[a.feed].categories.length ? subs.subs[a.feed].categories : ['']) cats.get(c).unread++; }
    for (const s of Object.values(state.items)) { if (s.later) v.later++; if (s.bookmark) v.bookmarks++; if (s.fav) v.favorites++; if (s.topic) v.library++; }
    return (treeCache = { views: v, categories: [...cats.values()].sort((a, b) => (a.name === '' ) - (b.name === '') || a.name.localeCompare(b.name)), subscriptions: Object.keys(subs.subs).length });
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

  // ---------- sync ----------
  const run = { running: false, queued: 0, total: 0, done: 0, failed: 0, added: 0, startedAt: null, finishedAt: null }; let pendingQ = [], queuedSet = new Set(), active = 0; const hostBusy = new Map();
  const hostOf = (id) => { try { return new URL(subs.subs[id].xmlUrl).hostname; } catch { return ''; } };
  const ingest = (id, feed, url) => {
    const sub = subs.subs[id], list = arts.get(id) || [], have = new Set(list.map((a) => a.id)), t = now(), fresh = [], bodiesNew = {};
    for (const it of feed.items) {
      const aid = idOf(`${id}|${it.guid || it.link || `${it.title}|${it.date || ''}`}`, 16); if (have.has(aid)) continue; have.add(aid);
      const seen = new Date(t).toISOString(), ts = it.date && Date.parse(it.date) <= t + DAY ? it.date : seen, html = sanitizeHtml(it.html, it.link || url);
      fresh.push({ id: aid, feed: id, title: it.title.slice(0, 300), link: it.link, author: it.author.slice(0, 120), ts, seen, summary: it.summary, tags: it.tags, full: it.hasFull }); if (html) bodiesNew[aid] = html;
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
      const [id] = pendingQ.splice(k, 1), h = hostOf(id); queuedSet.delete(id); active++; hostBusy.set(h, (hostBusy.get(h) || 0) + 1);
      syncOne(id).catch(() => {}).finally(() => { active--; hostBusy.set(h, hostBusy.get(h) - 1); run.done++; setImmediate(pump); });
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
  const handle = async (req, res, url, send, body) => {
    const p = url.pathname.replace(/^\/api\/feeds/, '') || '/', m = req.method, js = (o, h) => send(200, JSON.stringify(o), 'application/json', { 'cache-control': 'no-store', ...h });
    try {
      init(); let x;
      if (m === 'GET') {
        if (p === '/status') return js(syncStatus());
        if (p === '/tree') return js(tree());
        if (p === '/stats') return js(stats());
        if (p === '/topics') return js({ topics: topics() });
        if (p === '/articles') return js(articles(url.searchParams));
        if (p === '/subscriptions') return js(subscriptions(url.searchParams));
        if (p === '/imports') return js({ imports: subs.imports });
        if ((x = p.match(/^\/article\/(\w+)$/))) return js(detail(x[1]));
        if (p === '/opml') return send(200, buildOpml(Object.values(subs.subs)), 'text/x-opml; charset=utf-8', { 'content-disposition': 'attachment; filename="learning-dashboard-feeds.opml"' });
      } else if (m === 'POST') {
        if (p === '/import') return js(importOpml((await body.raw(IMPORT_MAX)).toString('utf8').replace(/^\uFEFF/, '')));
        if (p === '/refresh') return js(refresh(await body()));
        if (p === '/mark-read') { const b = await body(); const q = new URLSearchParams(Object.entries(b).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)])); return js(markRead(q)); }
        if (p === '/subscriptions') {
          const b = await body(), idx = canonIndex(); let r; try { r = addSub({ xmlUrl: str(b.url, 2000), title: str(b.title, 200), categories: b.category ? [b.category] : [] }, idx); } catch (e) { throw fail(e.message); }
          touch('subs'); if (!r.duplicate && autoSync) enqueue([r.id], { front: true }); return js(r);
        }
      } else if (m === 'PATCH') {
        if ((x = p.match(/^\/article\/(\w+)$/))) return js(patchArticle(x[1], await body()));
        if ((x = p.match(/^\/subscriptions\/(\w+)$/))) {
          const s = subs.subs[x[1]]; if (!s) throw fail('unknown subscription', 404); const b = await body();
          for (const k of ['enabled', 'hidden']) if (k in b) { if (typeof b[k] !== 'boolean') throw fail(`${k} must be boolean`); s[k] = b[k]; }
          if ('title' in b) { const t = str(b.title, 200); if (!t) throw fail('title required'); s.title = t; }
          if ('categories' in b) { if (!Array.isArray(b.categories)) throw fail('categories must be a list'); s.categories = [...new Set(b.categories.map((c) => str(c, CAT_MAX)).filter(Boolean))].slice(0, 20); }
          touch('subs'); if (b.enabled === true && autoSync) enqueue([s.id], { front: true }); return js(subRow(s, unreadByFeed()));
        }
      } else if (m === 'DELETE' && (x = p.match(/^\/subscriptions\/(\w+)$/))) { // unsubscribe: removes the feed and its cached articles; user notes/bookmarks keep their snapshots
        const s = subs.subs[x[1]]; if (!s) throw fail('unknown subscription', 404);
        for (const a of arts.get(s.id) || []) { const st = state.items[a.id]; if (flagged(st)) st.snap = snapOf(a); }
        delete subs.subs[s.id]; delete status.feeds[s.id]; arts.delete(s.id); dropFeedFiles(s.id); pendingQ = pendingQ.filter((i) => i !== s.id); queuedSet.delete(s.id); touch('subs'); touch('status'); touch('arts'); touch('state'); return js({ removed: true });
      }
    } catch (e) { return send(e.code && Number.isInteger(e.code) ? e.code : 500, JSON.stringify({ error: e.message })); }
    send(404, '{"error":"not found"}');
  };
  const ready = (fn) => (...a) => { init(); return fn(...a); }; // direct callers (tests, scripts) get lazy loading too
  return { handle, init, flush, start, stop, idle, syncStatus, exportOpml: ready(() => buildOpml(Object.values(subs.subs))), ...Object.fromEntries(Object.entries({ refresh, enqueue, importOpml, articles, tree, subscriptions, patchArticle, markRead, detail, stats, due, topics }).map(([k, fn]) => [k, ready(fn)])) };
}
