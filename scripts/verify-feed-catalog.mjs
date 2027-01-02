// Verifies config/feeds-catalog.json against the live web: every feed must fetch and parse as RSS/Atom. Usage:
//   node scripts/verify-feed-catalog.mjs          report only (exit 1 if any feed fails)
//   node scripts/verify-feed-catalog.mjs --write  drop failing feeds, fill title/site/description/language/latest, stamp `verified`
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { createDiscover } from '../src/feeds-discover.mjs';

const path = join(dirname(fileURLToPath(import.meta.url)), '..', 'config', 'feeds-catalog.json'), cat = JSON.parse(readFileSync(path, 'utf8')), d = createDiscover({});
const urls = [...new Set(cat.collections.flatMap((c) => c.feeds.map((f) => f.url)))], res = new Map(), q = [...urls];
await Promise.all(Array.from({ length: 6 }, async () => { while (q.length) { const u = q.shift(); res.set(u, await d.validate(u)); } }));
let bad = 0; const YEAR = 365 * 864e5;
for (const c of cat.collections) {
  c.feeds = c.feeds.filter((f) => {
    const r = res.get(f.url); if (!r.ok) { bad++; console.log(`FAIL  ${f.url}  ${r.reason}`); return false; }
    const x = r.feed; Object.assign(f, { title: x.title, siteUrl: x.siteUrl, description: x.description, lang: x.lang || 'en', latest: x.latest });
    if (x.latest && Date.now() - Date.parse(x.latest) > 2 * YEAR) { console.log(`STALE ${f.url}  last item ${x.latest.slice(0, 10)} (dropped)`); return false; }
    return true;
  });
}
console.log(`${urls.length - bad} ok, ${bad} failed`);
if (process.argv.includes('--write')) { cat.verified = new Date().toISOString().slice(0, 10); writeFileSync(path, JSON.stringify(cat, null, 1) + '\n'); console.log('catalog written'); } else if (bad) process.exit(1);
