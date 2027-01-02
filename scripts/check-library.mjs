#!/usr/bin/env node
// Fast catalog integrity check (no network, no writes): run it before committing library data; `npm run check:library`.
// Catches queue drift and reference problems without a full import. Exit code 1 lists every problem.
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonUrl, titleKey, makeCategorizer, licenseOk } from '../src/catalog-import.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..'), LIB = join(process.env.LEARNING_LIBRARY_DIR || join(ROOT, 'learning'), 'library');
const read = (f, d) => (existsSync(join(LIB, f)) ? JSON.parse(readFileSync(join(LIB, f), 'utf8')) : d);
const books = read('catalog.json').books, cats = read('categories.json').categories, queue = read('review-queue.json', { items: [] }).items, cz = makeCategorizer(cats);
const bad = [], ids = new Set(), urls = new Map(), flagKey = (b) => (b.url && canonUrl(b.url)) || `src:${b.source.name}::${titleKey(b.title)}`.toLowerCase();
for (const b of books) {
  if (ids.has(b.id)) bad.push(`duplicate id ${b.id}`); ids.add(b.id);
  if (!/^[\w-]+$/.test(b.id)) bad.push(`${b.id}: id must match [\\w-]+`);
  if (!cz.canon(b.category)) bad.push(`${b.id}: non-canonical category "${b.category}"`);
  if (!b.source || !b.source.name || !licenseOk(b)) bad.push(`${b.id}: missing source, or redistributable without a verified license (license.verified: sourceUrl, evidence, sha256)`);
  if (b.language && !/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(b.language)) bad.push(`${b.id}: bad language ${b.language}`);
  for (const u of [b.url, b.archiveUrl, ...(b.altUrls || [])].filter(Boolean)) { try { const x = new URL(u); if (!/^https?:$/.test(x.protocol) || /\s/.test(u)) throw 0; } catch { bad.push(`${b.id}: malformed URL ${u}`); } }
  for (const u of [b.url, ...(b.altUrls || [])].filter(Boolean)) { const k = canonUrl(u); if (urls.has(k) && urls.get(k) !== b.id && !b.possibleDuplicateOf && !books.find((x) => x.id === urls.get(k)).possibleDuplicateOf) bad.push(`URL ${u} on ${b.id} and ${urls.get(k)}`); urls.set(k, b.id); }
  if (/pan\.baidu\.com/.test(JSON.stringify(b))) bad.push(`${b.id}: third-party share link stored`);
}
for (const b of books) { if (b.versionOf && !ids.has(b.versionOf)) bad.push(`${b.id}: versionOf ${b.versionOf} missing`); for (const d of b.possibleDuplicateOf || []) if (!ids.has(d)) bad.push(`${b.id}: possibleDuplicateOf ${d} missing`); }
const pendingKeys = new Set(queue.filter((i) => !i.decision).map((i) => i.key)), flagged = books.filter((b) => b.possibleDuplicateOf);
for (const b of flagged) if (!pendingKeys.has(flagKey(b))) bad.push(`${b.id}: flagged but has no pending review item (queue drift)`);
const flaggedKeys = new Set(flagged.map(flagKey)); for (const i of queue.filter((x) => !x.decision)) if (!flaggedKeys.has(i.key)) bad.push(`review item ${i.id || i.key}: pending but no flagged entry (stale)`);
const qIds = new Set(); for (const i of queue) { if (i.id && qIds.has(i.id)) bad.push(`duplicate review id ${i.id}`); qIds.add(i.id); if (i.decision && !['merge', 'separate'].includes(i.decision)) bad.push(`review ${i.id}: bad decision`); if (i.decision && !i.decidedBy) bad.push(`review ${i.id}: decision without decidedBy`); }
console.log(`${books.length} resources, ${queue.length} review items (${pendingKeys.size} pending), ${flagged.length} flagged: ${bad.length ? `${bad.length} problem(s)` : 'OK'}`);
for (const p of bad.slice(0, 40)) console.error(`  ${p}`); if (bad.length > 40) console.error(`  ...and ${bad.length - 40} more`);
process.exit(bad.length ? 1 : 0);
