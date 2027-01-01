#!/usr/bin/env node
// Link checker for catalog resources. Resumable: results are keyed by canonical URL in learning/library/link-status.json
// and saved every 100 checks; entries younger than --max-age days (default 30) are skipped. `--recheck` ignores age.
//   node scripts/check-links.mjs [--limit N] [--concurrency 16] [--recheck]
// Status: ok (2xx/3xx) | dead (404/410/DNS failure) | blocked (401/403/429/5xx: server refuses bots, unknown) | error (timeout/other).
// Only "dead" marks a resource Unavailable in the dashboard; blocked/error stay "external".
import { readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonUrl } from '../src/catalog-import.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..'), args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? Number(args[i + 1]) : d; };
const LIB = join(process.env.LEARNING_LIBRARY_DIR || join(ROOT, 'learning'), 'library'), OUT = join(LIB, 'link-status.json');
const books = JSON.parse(readFileSync(join(LIB, 'catalog.json'), 'utf8')).books;
const db = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : { results: {} };
const maxAge = opt('max-age', 30) * 864e5, now = Date.now(), recheck = args.includes('--recheck');
const todo = new Map();
for (const b of books) { const k = b.url && canonUrl(b.url); if (!k || todo.has(k)) continue; const r = db.results[k]; if (!recheck && r && now - Date.parse(r.at) < maxAge) continue; todo.set(k, b.url); }
const queue = [...todo].slice(0, opt('limit', Infinity));
const save = () => { db.checkedAt = new Date().toISOString(); const t = `${OUT}.${process.pid}.tmp`; writeFileSync(t, JSON.stringify(db) + '\n'); renameSync(t, OUT); };
const classify = (c) => (c >= 200 && c < 400 ? 'ok' : c === 404 || c === 410 ? 'dead' : 'blocked');
async function check(url) {
  for (const method of ['HEAD', 'GET']) {
    try {
      const r = await fetch(url, { method, redirect: 'follow', signal: AbortSignal.timeout(12000), headers: { 'user-agent': 'Mozilla/5.0 (learning-dashboard link check)', accept: '*/*' } });
      if (method === 'GET') r.body?.cancel();
      if (method === 'HEAD' && r.status >= 400 && r.status !== 404 && r.status !== 410) continue; // many servers reject HEAD
      return { s: classify(r.status), c: r.status };
    } catch (e) { const code = (e.cause && e.cause.code) || e.name; if (/ENOTFOUND/.test(code)) return { s: 'dead', c: 0, e: 'dns' }; if (method === 'GET') return { s: 'error', c: 0, e: String(code).slice(0, 30) }; }
  }
}
let done = 0; const counts = {};
await Promise.all(Array.from({ length: opt('concurrency', 16) }, async () => {
  while (queue.length) {
    const [k, url] = queue.shift(), r = await check(url); db.results[k] = { ...r, at: new Date().toISOString() }; counts[r.s] = (counts[r.s] || 0) + 1;
    if (++done % 100 === 0) { save(); console.log(`${done} checked`, counts); }
  }
}));
save(); console.log(`checked ${done}; skipped ${books.length - todo.size} fresh/no-url`, counts);
