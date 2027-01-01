#!/usr/bin/env node
// Investigate links the checker marked dead/error/blocked and look for legitimate replacements. Evidence-based, resumable, never deletes anything.
//   node scripts/repair-links.mjs [--apply] [--limit N]
// 1. Re-verify "dead" links (GET, 2 attempts, different times). Only a repeated 404/410/DNS failure stays dead.
// 2. Re-check "blocked"/"error" links with browser-like headers, longer timeout, 2 attempts; a success upgrades them to ok. They are never downgraded to dead.
// 3. For confirmed-dead links look for: URL variants (http/https, www, index.html), GitHub renames (API), Wayback Machine snapshot.
// Output: learning/library/link-repairs.json. With --apply: a verified live replacement becomes the entry's `url` (old URL kept in `altUrls`,
// so source attribution and dedup keys survive); an archive snapshot is stored as `archiveUrl`. Link status is updated.
import { readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { canonUrl, parseMarkdown, titleKey, validReplacement } from '../src/catalog-import.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..'), args = process.argv.slice(2), apply = args.includes('--apply');
const LIB = join(process.env.LEARNING_LIBRARY_DIR || join(ROOT, 'learning'), 'library'), P = { cat: join(LIB, 'catalog.json'), st: join(LIB, 'link-status.json'), rep: join(LIB, 'link-repairs.json') };
const limit = args.includes('--limit') ? Number(args[args.indexOf('--limit') + 1]) : Infinity;
const readJson = (p, d) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : d), write = (p, o, pretty) => { const t = `${p}.${process.pid}.tmp`; writeFileSync(t, JSON.stringify(o, null, pretty ? 1 : 0) + '\n'); renameSync(t, p); };
const catalog = readJson(P.cat), status = readJson(P.st, { results: {} }), repairs = readJson(P.rep, { results: {} });
let TOKEN = process.env.GITHUB_TOKEN || ''; if (!TOKEN) { const r = spawnSync('gh', ['auth', 'token'], { encoding: 'utf8' }); if (r.status === 0) TOKEN = r.stdout.trim(); }
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function probe(url, ms = 20000) { // -> { ok, code, final, dns }
  try { const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(ms), headers: { 'user-agent': UA, accept: 'text/html,application/pdf,*/*' } }); r.body?.cancel(); return { ok: r.status >= 200 && r.status < 400, code: r.status, final: r.url }; }
  catch (e) { const c = (e.cause && e.cause.code) || e.name; return { ok: false, code: 0, err: String(c), dns: /ENOTFOUND/.test(c) }; }
}
const twice = async (url, ms) => { const a = await probe(url, ms); if (a.ok) return a; await sleep(2500); return probe(url, ms); };
const variants = (u) => { const x = new URL(u), out = new Set(), host = x.hostname;
  for (const scheme of ['https:', 'http:']) for (const h of [host, host.startsWith('www.') ? host.slice(4) : `www.${host}`]) { const v = new URL(u); v.protocol = scheme; v.hostname = h; out.add(v.href); if (/\/index\.html?$/.test(v.pathname)) { const w = new URL(v.href); w.pathname = w.pathname.replace(/index\.html?$/, ''); out.add(w.href); } }
  out.delete(u); return [...out]; };
async function gh(path) { const r = await fetch(`https://api.github.com/${path}`, { headers: { 'user-agent': 'learning-dashboard-repair', accept: 'application/vnd.github+json', ...(TOKEN ? { authorization: `Bearer ${TOKEN}` } : {}) } }); return r.ok ? r.json() : null; }
const mem = new Map(); async function latest(repo, path) { const key = `${repo}/${path}`; if (!mem.has(key)) mem.set(key, fetch(`https://raw.githubusercontent.com/${repo}/HEAD/${path.split('/').map(encodeURIComponent).join('/')}`, { signal: AbortSignal.timeout(20000) }).then((r) => (r.ok ? r.text() : null)).catch(() => null)); return mem.get(key); }
async function waybackAny(url) { for (const v of [url, ...variants(url).slice(0, 3), url.replace(/\/$/, '')]) { const w = await wayback(v); if (w) return w; } return null; }
async function wayback(url) { try { const r = await fetch(`https://archive.org/wayback/available?url=${encodeURIComponent(url)}`, { signal: AbortSignal.timeout(20000) }); const j = await r.json(), c = j.archived_snapshots && j.archived_snapshots.closest; return c && c.available ? c.url.replace(/^http:/, 'https:') : null; } catch { return null; } }

const byKey = new Map(); for (const b of catalog.books) { const k = b.url && canonUrl(b.url); if (k) (byKey.get(k) || byKey.set(k, []).get(k)).push(b); }
// What still needs a network probe: anything never examined, plus dead links that v1 found no replacement/snapshot for (re-tried with the v2 strategies).
const needsProbe = (k, r) => { const x = repairs.results[k]; return !x || (r.s === 'dead' && x.v !== 2 && !x.replacement && !x.archiveUrl); };
const todo = Object.entries(status.results).filter(([k, r]) => byKey.has(k) && ['dead', 'error', 'blocked'].includes(r.s) && needsProbe(k, r)).slice(0, limit);
// Class without a network call: separates resources that are gone from temporary failures and from sites that merely refuse bots.
const classOf = (r) => (r.s === 'ok' ? 'ok' : r.s === 'dead' ? 'unavailable' : r.s === 'blocked' ? ([401, 403, 429, 451, 999].includes(r.c) ? 'access-restricted' : r.c >= 500 ? 'temporary' : 'unknown') : /TIMEOUT|ABORT|RESET|EPIPE|REFUSED|UND_ERR|SOCKET/i.test(r.e || '') ? 'temporary' : /CERT|SSL|TLS|UNABLE_TO/i.test(r.e || '') ? 'tls-problem' : 'unknown');
const counts = { confirmedDead: 0, upgraded: 0, stillUnknown: 0, replaced: 0, archived: 0 };
let i = 0; await Promise.all(Array.from({ length: 8 }, async () => {
  while (i < todo.length) {
    const [k, r] = todo[i++], url = byKey.get(k)[0].url, res = { url, was: r.s, evidence: [], v: 2, at: new Date().toISOString() };
    const a = await twice(url, r.s === 'dead' ? 15000 : 25000);
    if (a.ok) { status.results[k] = { s: 'ok', c: a.code, at: res.at, rechecked: true }; res.final = 'ok'; counts.upgraded++; res.evidence.push(`now reachable (${a.code})`); repairs.results[k] = res; continue; }
    if ([401, 403, 429, 451, 999].includes(a.code)) { status.results[k] = { s: 'blocked', c: a.code, at: res.at, rechecked: true }; res.final = 'blocked'; res.evidence.push(`HTTP ${a.code}: the site refuses automated checks; not proof the link is dead`); counts.stillUnknown++; repairs.results[k] = res; continue; }
    if (r.s !== 'dead') { // never downgrade blocked/error to dead without the hard evidence below
      const hard = a.code === 404 || a.code === 410 || a.dns; res.final = hard ? 'dead' : r.s; res.evidence.push(hard ? `repeat ${a.dns ? 'DNS failure' : a.code}` : `still ${a.code || a.err}: inconclusive`);
      if (hard) { status.results[k] = { s: 'dead', c: a.code, e: a.dns ? 'dns' : undefined, at: res.at, rechecked: true }; counts.confirmedDead++; } else counts.stillUnknown++;
      if (!hard) { repairs.results[k] = res; continue; }
    } else { res.final = 'dead'; res.evidence.push(`repeat ${a.dns ? 'DNS failure' : a.code}`); counts.confirmedDead++; }
    // confirmed dead: look for a legitimate replacement
    const m = url.match(/^https?:\/\/(?:www\.)?github\.com\/([^/]+)\/([^/#?]+)(.*)$/i);
    if (m) { const info = await gh(`repos/${m[1]}/${m[2].replace(/\.git$/, '')}`); if (info && info.html_url.toLowerCase() !== `https://github.com/${m[1]}/${m[2]}`.toLowerCase()) { const cand = info.html_url + m[3], v = await probe(cand); if (v.ok) { res.replacement = cand; res.evidence.push(`GitHub repository renamed/moved to ${info.full_name}`); } } }
    if (!res.replacement) for (const v of variants(url).slice(0, 6)) { const pr = await probe(v, 12000); if (pr.ok && canonUrl(pr.final) !== canonUrl(url) ? true : pr.ok) { if (validReplacement(url, pr.final)) { res.replacement = pr.final; res.evidence.push(`same resource reachable via URL variant (${pr.code})`); break; } } }
    if (!res.replacement) { // the source list may have fixed this link since our pinned commit
      const b = byKey.get(k)[0], srcs = [b.source, ...(b.alsoFrom || [])].filter((x) => x && /\.md$/i.test(x.path || '') && /^[\w.-]+\/[\w.-]+$/.test(x.name));
      for (const x of srcs) { const text = await latest(x.name, x.path); if (!text) continue; const all = parseMarkdown(text, { repo: x.name, path: x.path }).candidates.filter((c) => c.url && titleKey(c.title) === titleKey(b.title)), specific = titleKey(b.title).split(' ').filter((w) => w.length > 2).length >= 3; // a title shared by several entries ("Assignments") proves nothing
      const now = specific && all.length === 1 && canonUrl(all[0].url) !== k ? all[0] : null; if (now && (await probe(now.url, 15000)).ok) { res.replacement = now.url; res.evidence.push(`source list ${x.name}/${x.path} now links here`); break; } }
    }
    if (res.replacement) counts.replaced++; else { const w = await waybackAny(url); if (w) { res.archiveUrl = w; counts.archived++; res.evidence.push('Wayback Machine snapshot'); } else res.evidence.push('no replacement or snapshot found'); }
    repairs.results[k] = res;
    if ((i % 25) === 0) { write(P.rep, repairs); write(P.st, status); console.log(i, '/', todo.length, counts); }
  }
}));
for (const [k, r] of Object.entries(status.results)) if (byKey.has(k) && r.s !== 'ok') { r.class = classOf(r); (repairs.results[k] = repairs.results[k] || { url: byKey.get(k)[0].url, was: r.s, final: r.s, evidence: [], at: new Date().toISOString() }).class = r.class; }
write(P.rep, repairs); write(P.st, status);
console.log(`examined ${todo.length}`, counts);
if (apply) {
  let changed = 0;
  for (const [k, res] of Object.entries(repairs.results)) for (const b of byKey.get(k) || []) {
    if (res.replacement && canonUrl(b.url) === k && validReplacement(res.url, res.replacement, res.evidence[res.evidence.length - 1])) { b.altUrls = [...new Set([...(b.altUrls || []), b.url])]; b.url = res.replacement; b.urlRepair = { from: res.url, how: res.evidence[res.evidence.length - 1], at: res.at }; status.results[canonUrl(res.replacement)] = { s: 'ok', c: 200, at: res.at, repaired: true }; changed++; }
    else if (res.archiveUrl && b.archiveUrl !== res.archiveUrl && res.final === 'dead') { b.archiveUrl = res.archiveUrl; changed++; }
  }
  write(P.cat, catalog, true); write(P.st, status); console.log('catalog entries updated:', changed);
}
