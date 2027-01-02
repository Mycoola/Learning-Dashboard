// Durable lesson progress: learning/progress/lessons.json (server-written; atomic tmp+rename, one .bak, corrupt file is never overwritten).
// Lesson completion and interactive-lesson state used to live only in browser localStorage; this store is now the source of truth and the
// browser keeps a cache. Every write is a single-key operation (toggle one lesson, set one embed key), so writes from several tabs commute
// and cannot clobber each other. `migrate` is the one-time, merge-only, idempotent import of pre-existing browser data.
import { readFileSync, writeFileSync, renameSync, copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';

const LESSON_ID = /^(?!\.)[\w.-]{1,120}\/(?!\.)[\w.-]{1,200}$/, TRACK_ID = /^(?!\.)[\w.-]{1,120}$/; // no leading dots: '..' is never a valid track or lesson
const HISTORY_MAX = 1000, DONE_MAX = 20000, EMBED_KEY_MAX = 200, EMBED_VAL_MAX = 200000, EMBED_KEYS_MAX = 500;
const fail = (msg, code = 400) => Object.assign(new Error(msg), { code });
const str = (v, n) => (typeof v === 'string' && v.length <= n ? v : null);

// QA-portal state is one JSON string; merge like the browser's mergePortal: sections union, checklist OR, existing quiz answers win, best score max.
const portal = (s) => { try { const p = JSON.parse(s); if (p && ['sec', 'ck', 'quiz'].every((k) => p[k] && typeof p[k] === 'object')) return p; } catch { /* not portal state */ } return null; };
const mergePortal = (a, b) => ({ sec: { ...b.sec, ...a.sec }, ck: Object.fromEntries([...new Set([...Object.keys(a.ck), ...Object.keys(b.ck)])].map((k) => [k, !!(a.ck[k] || b.ck[k])])), quiz: { ...b.quiz, ...a.quiz }, best: Math.max(a.best || 0, b.best || 0) });

export function createProgress({ dir }) {
  const path = join(dir, 'progress', 'lessons.json');
  const load = () => {
    if (!existsSync(path)) return { rev: 0, done: {}, embed: {}, history: [], migratedAt: null };
    const d = JSON.parse(readFileSync(path, 'utf8')); // corrupt file throws: never silently start empty and overwrite
    if (!d || typeof d !== 'object' || typeof d.done !== 'object') throw new Error('lessons.json is not valid lesson progress');
    return { rev: d.rev || 0, done: d.done || {}, embed: d.embed || {}, history: Array.isArray(d.history) ? d.history : [], migratedAt: d.migratedAt || null };
  };
  const save = (d) => {
    mkdirSync(dirname(path), { recursive: true });
    if (existsSync(path)) copyFileSync(path, `${path}.bak`);
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ app: 'learning-lessons', rev: d.rev, migratedAt: d.migratedAt, done: d.done, embed: d.embed, history: d.history.slice(-HISTORY_MAX) }, null, 1) + '\n');
    renameSync(tmp, path);
  };
  const log = (d, id, on, at) => d.history.push({ id, on, at });

  const toggle = (id, on) => {
    if (typeof id !== 'string' || !LESSON_ID.test(id) || typeof on !== 'boolean') throw fail('invalid lesson toggle');
    const d = load(), has = id in d.done;
    if (on === has) return { rev: d.rev, changed: false }; // idempotent: nothing written, no duplicate history
    const at = new Date().toISOString();
    if (on) { if (Object.keys(d.done).length >= DONE_MAX) throw fail('too many completed lessons'); d.done[id] = at; } else delete d.done[id];
    log(d, id, on, at); d.rev++; save(d); return { rev: d.rev, changed: true };
  };
  const setEmbed = (track, type, k, v) => {
    if (typeof track !== 'string' || !TRACK_ID.test(track) || !['set', 'del'].includes(type) || !str(k, EMBED_KEY_MAX) || !k) throw fail('invalid embed update');
    if (type === 'set' && str(v, EMBED_VAL_MAX) == null) throw fail('embed value too large or not a string');
    const d = load(), t = d.embed[track] || {};
    if (type === 'set') { if (!(k in t) && Object.keys(t).length >= EMBED_KEYS_MAX) throw fail('too many embed keys'); if (t[k] === v) return { rev: d.rev, changed: false }; t[k] = v; }
    else { if (!(k in t)) return { rev: d.rev, changed: false }; delete t[k]; }
    d.embed[track] = t; d.rev++; save(d); return { rev: d.rev, changed: true };
  };

  // Merge-only import of browser data: { done: ['track/lesson.html', ...], embed: { track: { key: 'string value' } } }.
  // Adds what the repo lacks, never removes or overwrites (portal state is merged). Idempotent. Backs up an existing file first.
  const migrate = (data) => {
    if (!data || typeof data !== 'object' || !Array.isArray(data.done) || (data.embed != null && typeof data.embed !== 'object')) throw fail('not browser lesson data');
    const d = load(), stats = { addedLessons: 0, skippedLessons: 0, addedEmbedKeys: 0, mergedPortal: 0, skippedEmbed: 0 }, at = new Date().toISOString();
    const done = [...new Set(data.done)];
    if (done.length > DONE_MAX) throw fail('too many lessons');
    const before = JSON.stringify([d.done, d.embed]);
    for (const id of done) {
      if (typeof id !== 'string' || !LESSON_ID.test(id)) { stats.skippedLessons++; continue; }
      if (!(id in d.done)) { d.done[id] = at; log(d, id, true, at); stats.addedLessons++; }
    }
    for (const [track, st] of Object.entries(data.embed || {})) {
      if (!TRACK_ID.test(track) || !st || typeof st !== 'object') { stats.skippedEmbed++; continue; }
      const t = d.embed[track] || {};
      for (const [k, v] of Object.entries(st)) {
        if (!k || !str(k, EMBED_KEY_MAX) || str(v, EMBED_VAL_MAX) == null) { stats.skippedEmbed++; continue; }
        if (!(k in t)) { if (Object.keys(t).length >= EMBED_KEYS_MAX) { stats.skippedEmbed++; continue; } t[k] = v; stats.addedEmbedKeys++; continue; }
        const a = portal(t[k]), b = portal(v);
        if (a && b) { const m = JSON.stringify(mergePortal(a, b)); if (m !== t[k]) { t[k] = m; stats.mergedPortal++; } }
      }
      d.embed[track] = t;
    }
    const changed = before !== JSON.stringify([d.done, d.embed]);
    if (changed || !d.migratedAt) {
      if (existsSync(path)) copyFileSync(path, join(dirname(path), `lessons.pre-migration-${Date.now()}.json`)); // recovery point; one per applied migration
      d.migratedAt = d.migratedAt || at; d.rev++; save(d);
    }
    return { ...stats, rev: d.rev, changed, migratedAt: d.migratedAt };
  };
  const get = () => { const d = load(); return { rev: d.rev, migratedAt: d.migratedAt, done: d.done, embed: d.embed, history: d.history.slice(-50).reverse() }; };

  // HTTP: GET /api/progress/lessons, POST /api/progress/lessons/{toggle,embed,migrate}
  const handle = async (req, res, url, send, body) => {
    try {
      if (req.method === 'GET' && url.pathname === '/api/progress/lessons') return send(200, JSON.stringify(get()), 'application/json', { 'cache-control': 'no-store' });
      if (req.method === 'POST') {
        const b = await body();
        if (url.pathname === '/api/progress/lessons/toggle') return send(200, JSON.stringify(toggle(b.id, b.on)));
        if (url.pathname === '/api/progress/lessons/embed') return send(200, JSON.stringify(setEmbed(b.track, b.type, b.k, b.v)));
        if (url.pathname === '/api/progress/lessons/migrate') return send(200, JSON.stringify(migrate(b)));
      }
    } catch (e) { return send(e.code || 500, JSON.stringify({ error: e.message })); }
    send(404, '{"error":"not found"}');
  };
  return { handle, get, toggle, setEmbed, migrate };
}
