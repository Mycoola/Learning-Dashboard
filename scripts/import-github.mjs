#!/usr/bin/env node
// GitHub source importer for the Learning Library. Zero dependencies (Node >= 20).
//   node scripts/import-github.mjs                      preview every registered source (no writes except the fetch cache)
//   node scripts/import-github.mjs --source <id>        one source from learning/library/sources.json
//   node scripts/import-github.mjs --repo <github-url>  a repo not registered yet (registered on --apply)
//   add --apply to write catalog.json, snapshots/, review-queue.json, import-report.json
// Resumable: the repo tree and every fetched file are cached (learning/library/.import-cache, gitignored) and pinned to a commit;
// an interrupted run continues from the cache. Rate limits are reported per source and never abort the other sources.
// Idempotent: all matching is done by src/catalog-import.mjs against the catalog itself, so a re-run adds nothing.
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { titleKey, applyReviewDecisions, normalizeUrls, parseMarkdown, candidatesFromTree, candidatesFromDirs, candidatesFromJsonList, candidatesFromFccBlocks, candidatesFromRoadmapTopics, makeCategorizer, mergeCandidates, canonUrl } from '../src/catalog-import.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2), flag = (n) => args.includes(`--${n}`), opt = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : null; };
const LIB = join(process.env.LEARNING_LIBRARY_DIR || join(ROOT, 'learning'), 'library');
const P = { catalog: join(LIB, 'catalog.json'), cats: join(LIB, 'categories.json'), sources: join(LIB, 'sources.json'), review: join(LIB, 'review-queue.json'), report: join(LIB, 'import-report.json'), snaps: join(LIB, 'snapshots'), cache: join(LIB, '.import-cache') };
const readJson = (p, d) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : d);
const writeAtomic = (p, s) => { mkdirSync(dirname(p), { recursive: true }); const t = `${p}.${process.pid}.tmp`; writeFileSync(t, s); renameSync(t, p); };

let TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || ''; // optional; raises API limits. Falls back to an installed, logged-in `gh`.
if (!TOKEN) { const r = spawnSync('gh', ['auth', 'token'], { encoding: 'utf8' }); if (r.status === 0) TOKEN = r.stdout.trim(); }
const gh = async (path, accept = 'application/vnd.github+json', tries = 3) => {
  for (let i = 1; ; i++) {
    const r = await fetch(`https://api.github.com/${path}`, { headers: { accept, 'user-agent': 'learning-dashboard-importer', ...(TOKEN ? { authorization: `Bearer ${TOKEN}` } : {}) } });
    if (r.ok) return accept.endsWith('sha') ? r.text() : r.json();
    if ((r.status === 403 || r.status === 429) && r.headers.get('x-ratelimit-remaining') === '0') throw Object.assign(new Error(`GitHub API rate limit; resets ${new Date(Number(r.headers.get('x-ratelimit-reset')) * 1000).toISOString()}`), { rate: true });
    if (r.status >= 500 && i < tries) { await new Promise((s) => setTimeout(s, 1000 * i)); continue; }
    throw new Error(`GitHub API ${r.status} for ${path}`);
  }
};
const raw = async (repo, sha, path, tries = 3) => {
  for (let i = 1; ; i++) {
    try { const r = await fetch(`https://raw.githubusercontent.com/${repo}/${sha}/${path.split('/').map(encodeURIComponent).join('/')}`); if (r.ok) return r.text(); if (r.status === 404) throw Object.assign(new Error(`not found: ${path}`), { missing: true }); if (i >= tries) throw new Error(`raw ${r.status}`); } catch (e) { if (e.missing || i >= tries) throw e; }
    await new Promise((s) => setTimeout(s, 1000 * i));
  }
};

// Files to fetch for a source: explicit `files`, files matched in the repo tree (`filesFromTree`, language taken from the file-name suffix), and a JSON list.
function specsOf(s, tree) {
  const out = [...(s.files || [])];
  for (const g of s.filesFromTree || []) for (const n of tree) {
    const m = n.type === 'blob' && n.size > 0 && n.path.match(new RegExp(g.pattern)); if (!m) continue;
    const rd = n.path.match(/README-([A-Za-z]{2,3}(?:[-_][A-Za-z]{2,4})?)\.md$/), suf = (n.path.match(/-([a-z]{2,3}(?:_[A-Z]{2})?)\.md$/) || [])[1];
    const lang = rd ? rd[1].replace('_', '-') : suf && suf !== 'cp' ? suf.replace('_', '-') : 'en';
    out.push({ path: n.path, defaultType: g.defaultType, fallbackCategory: g.fallbackCategory, lang });
  }
  if (s.readme) { const r = tree.find((n) => n.type === 'blob' && /^readme(\.md)?$/i.test(n.path)); if (r) out.push({ path: r.path, ...s.readme }); }
  if (s.jsonList) out.push({ path: s.jsonList.path, json: true });
  return out;
}
async function fetchSource(s) { // -> { commit, license, tree, files: {path: text}, errors: [] }
  const dir = join(P.cache, s.repo.replace('/', '__')); mkdirSync(dir, { recursive: true });
  const metaP = join(dir, 'meta.json'); let meta = flag('refresh') ? null : readJson(metaP, null);
  if (!meta) {
    const info = await gh(`repos/${s.repo}`), commit = (await gh(`repos/${s.repo}/commits/HEAD`, 'application/vnd.github.sha')).trim();
    const t = await gh(`repos/${s.repo}/git/trees/${commit}?recursive=1`);
    meta = { commit, license: info.license ? info.license.spdx_id : null, branch: info.default_branch, archived: info.archived, truncated: !!t.truncated, tree: t.tree.map((n) => ({ path: n.path, type: n.type, size: n.size, sha: n.sha })) };
    writeAtomic(metaP, JSON.stringify(meta));
  }
  const files = {}, errors = [], specs = specsOf(s, meta.tree);
  const pool = async (items, n, fn) => { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) await fn(items[i++]); })); };
  const getFile = async (path) => { // cached per commit: an interrupted run resumes here
    const cp = join(dir, meta.commit, path);
    if (existsSync(cp)) return (files[path] = readFileSync(cp, 'utf8'));
    try { files[path] = await raw(s.repo, meta.commit, path); writeAtomic(cp, files[path]); return files[path]; } catch (e) { errors.push(`${path}: ${e.message}`); return null; }
  };
  await pool(specs, 12, (f) => getFile(f.path));
  if (s.fccBlocks) { // live superblocks -> their block lists
    const cur = files[s.jsonList.path] && JSON.parse(files[s.jsonList.path]);
    await pool(cur ? cur.superblocks : [], 12, (slug) => getFile(`curriculum/structure/superblocks/${slug}.json`));
  }
  if (s.topics) { // roadmap topic files in sorted order, stopping once the per-roadmap link cap is reached (bounded, deterministic)
    const treePaths = new Set(meta.tree.map((n) => n.path));
    for (const r of s.topics.roadmaps) {
      if (!treePaths.has(`roadmaps/${r.slug}/${r.slug}.md`) && !meta.tree.some((n) => n.path.startsWith(`roadmaps/${r.slug}/content/`))) continue;
      const paths = meta.tree.filter((n) => n.type === 'blob' && n.path.startsWith(`roadmaps/${r.slug}/content/`) && n.path.endsWith('.md')).map((n) => n.path).sort();
      let links = 0;
      for (let i = 0; i < paths.length && links < s.topics.maxLinksPerRoadmap; i += 16) {
        const batch = paths.slice(i, i + 16); await pool(batch, 16, (p) => getFile(p));
        for (const p of batch) links += ((files[p] || '').match(/^\s*[-*]\s+\[@\w+@/gm) || []).length;
      }
    }
  }
  return { ...meta, files, errors, specs };
}

function candidatesFor(s, got) {
  const c = [], errs = [...got.errors]; let skipped = 0;
  if (s.self) c.push({ title: s.self.title, author: '', url: s.self.url || null, altUrls: [], formats: ['html'], isbn: null, headingPath: [s.self.category], type: s.self.type, repoPath: '', repoUrl: `https://github.com/${s.repo}`, self: true });
  for (const f of got.specs.filter((x) => !x.json)) if (got.files[f.path] != null) { const r = parseMarkdown(got.files[f.path], { repo: s.repo, path: f.path, defaultType: f.defaultType || 'book', mode: f.mode || 'links', dropHosts: f.dropHosts || [], includeHeadings: f.includeHeadings || null, includeHeadingPattern: f.includeHeadingPattern || null, maxItems: f.maxItems || Infinity, headingLinks: !!f.headingLinks, titleSuffix: f.titleSuffix || '', lang: f.lang || null }); skipped += r.skipped; for (const x of r.candidates) c.push({ ...x, fallbackCategory: f.fallbackCategory }); }
  if (s.tree) c.push(...candidatesFromTree(got.tree, { repo: s.repo, branch: got.branch || 'HEAD', exts: s.tree.exts, under: s.tree.under || '' }));
  if (s.jsonList && got.files[s.jsonList.path] != null) c.push(...candidatesFromJsonList(JSON.parse(got.files[s.jsonList.path]), { repo: s.repo, ...s.jsonList }));
  if (s.fccBlocks && s.jsonList && got.files[s.jsonList.path] != null) {
    const dirs = new Set(got.tree.filter((n) => n.type === 'tree' && n.path.startsWith(`${s.fccBlocks.under}`)).map((n) => n.path.slice(s.fccBlocks.under.length)).filter((x) => x && !x.includes('/')));
    const blocksOf = (j) => (Array.isArray(j) ? j.flatMap(blocksOf) : j && typeof j === 'object' ? Object.entries(j).flatMap(([k, v]) => (k === 'blocks' && Array.isArray(v) ? v.filter((x) => typeof x === 'string') : blocksOf(v))) : []); // flat list, or chapters > modules > blocks
    const sbs = JSON.parse(got.files[s.jsonList.path]).superblocks.map((slug) => ({ slug, blocks: [...new Set(blocksOf(got.files[`curriculum/structure/superblocks/${slug}.json`] ? JSON.parse(got.files[`curriculum/structure/superblocks/${slug}.json`]) : {}))] }));
    c.push(...candidatesFromFccBlocks(sbs, dirs, { repo: s.repo, branch: got.branch || 'main', under: s.fccBlocks.under }));
  }
  if (s.topics) for (const r of s.topics.roadmaps) { const files = Object.keys(got.files).filter((p) => p.startsWith(`roadmaps/${r.slug}/content/`)).sort().map((path) => ({ path, text: got.files[path] })); if (files.length) c.push(...candidatesFromRoadmapTopics(files, { repo: s.repo, roadmap: r.slug, title: r.title, category: r.category, max: s.topics.maxLinksPerRoadmap })); }
  if (s.dirs) c.push(...candidatesFromDirs(got.tree, { repo: s.repo, ...s.dirs }));
  if (got.truncated) errs.push('tree truncated by GitHub API: partial listing');
  return { candidates: c, skipped, errors: errs };
}

async function main() {
  const reg = readJson(P.sources, { sources: [], discovery: [] }), cats = readJson(P.cats, { categories: [] }).categories, categorizer = makeCategorizer(cats);
  reg.sources = [...reg.sources, ...readJson(join(LIB, 'awesome-expansion.json'), { sources: [] }).sources];
  let targets = reg.sources;
  const repoArg = opt('repo'), idArg = opt('source');
  if (repoArg) { const m = repoArg.match(/github\.com\/([^/\s]+\/[^/\s#?]+?)(?:\.git)?\/?$/); if (!m) throw new Error('expected https://github.com/<owner>/<repo>'); targets = reg.sources.filter((s) => s.repo.toLowerCase() === m[1].toLowerCase()); if (!targets.length) { targets = [{ id: m[1].toLowerCase().replace(/\W+/g, '-'), repo: m[1], role: 'link-list', files: [{ path: 'README.md' }], tree: { exts: ['pdf', 'epub'] }, unregistered: true }]; } }
  else if (idArg) targets = reg.sources.filter((s) => s.id === idArg);
  if (!targets.length) throw new Error('no matching source');

  const catalog = readJson(P.catalog, null); const before = catalog.books.length, books = catalog.books;
  const queue = readJson(P.review, { items: [] }), report = readJson(P.report, { sources: {} }), rows = [];
  const progressFile = join(dirname(LIB), 'progress', 'library.json'), hasProgress = (id) => { try { return !!JSON.parse(readFileSync(progressFile, 'utf8')).books[id]; } catch { return false; } };
  const plans = [];
  for (const s of targets) { // phase 1: fetch + parse (cached, resumable)
    const row = { id: s.id, repo: s.repo, status: 'ok', discovered: 0, new: 0, duplicates: 0, versions: 0, review: 0, skippedLines: 0, errors: [] };
    try {
      const got = await fetchSource(s), { candidates, skipped, errors } = candidatesFor(s, got);
      Object.assign(row, { skippedLines: skipped, errors, commit: got.commit, license: got.license });
      if (errors.length) row.status = candidates.length ? 'partial' : 'failed';
      plans.push({ s, got, candidates, row });
    } catch (e) { row.status = e.rate ? 'interrupted (rate limit)' : 'failed'; row.errors.push(e.message); }
    rows.push(row);
  }
  // phase 2: merge. Repeat until nothing changes so the result never depends on source order (uncertain items resolve against the full catalog).
  const fixed = normalizeUrls(books, '2027-01-01T00:00:00.000Z'); if (fixed.reverted || fixed.parens) console.log(`url cleanup:`, fixed);
  let prev = '';
  for (let pass = 1; pass <= 4; pass++) {
    applyReviewDecisions(books, queue.items, { hasProgress });
    for (const { s, got, candidates, row } of plans) {
      const source = { name: s.repo, url: `https://github.com/${s.repo}`, commit: got.commit.slice(0, 7) }, listLicense = s.listLicense || null;
      const groups = new Map(); for (const c of candidates) { const k = c.fallbackCategory || (s.self && s.self.category) || 'Computer Science'; (groups.get(k) || groups.set(k, []).get(k)).push(c); }
      const tot = { discovered: 0, new: 0, versions: 0 };
      for (const [fallbackCategory, list] of groups) {
        const st = mergeCandidates(books, list, { source, categorizer, fallbackCategory, review: queue.items, hasProgress, license: { status: 'link-only', redistributable: false, note: `External link; the linked work's own license is unverified.${listLicense ? ` The list itself is ${listLicense}.` : ''}` }, type: s.self && s.self.type });
        for (const k of Object.keys(tot)) tot[k] += st[k];
      }
      if (pass === 1) Object.assign(row, tot);
    }
    const state = JSON.stringify([books, queue.items]); if (state === prev) break; prev = state;
  }
  const flagged = new Set(books.filter((b) => b.possibleDuplicateOf).map((b) => (b.url && canonUrl(b.url)) || `src:${b.source.name}::${titleKey(b.title)}`.toLowerCase()));
  queue.items = queue.items.filter((i) => i.decision || flagged.has(i.key)); // drop pending items whose provisional entry no longer exists
  for (const { s, row, candidates, got } of plans) { // final per-source numbers: duplicates and review derive from the settled queue
    row.review = queue.items.filter((i) => i.source === s.repo && i.status === 'pending' && !i.decision).length;
    row.duplicates = row.discovered - row.new - row.versions - row.review;
    if (flag('apply')) { // keep the old fetchedAt when nothing changed, so an unchanged re-run leaves the snapshot byte-identical
      const sp = join(P.snaps, `${s.repo.replace('/', '__')}.json`), lines = candidates.map((c) => JSON.stringify({ title: c.title, author: c.author, url: c.url, formats: c.formats, path: c.repoPath, heading: c.headingPath.join(' / '), ...(c.lang ? { lang: c.lang } : {}) })).join(',\n');
      const prev = readJson(sp, null), same = prev && prev.commit === got.commit && prev.candidates.length === candidates.length && JSON.stringify(prev.candidates) === JSON.stringify(JSON.parse(`[${lines}]`));
      writeAtomic(sp, `{"repo":${JSON.stringify(s.repo)},"commit":${JSON.stringify(got.commit)},"license":${JSON.stringify(got.license)},"fetchedAt":${JSON.stringify(same ? prev.fetchedAt : new Date().toISOString())},"candidates":[\n${lines}\n]}\n`);
    }
  }
  for (const row of rows) { const prev = report.sources[row.id] || {}; const importedNew = (prev.importedNew || 0) + row.new; report.sources[row.id] = { ...row, importedNew, importedVersions: (prev.importedVersions || 0) + row.versions, duplicates: Math.max(0, row.discovered - importedNew - row.review), at: new Date().toISOString() }; } // cumulative: a no-op re-run must not erase what earlier runs imported
  const bad = books.filter((b) => !categorizer.canon(b.category));
  if (bad.length) console.error(`WARNING: ${bad.length} entries use a non-canonical category (first: ${bad[0].category}); add it to categories.json or an alias`);
  console.table(rows.map((r) => ({ source: r.repo, discovered: r.discovered, new: r.new, duplicates: r.duplicates, versions: r.versions, review: r.review, status: r.status })));
  for (const r of rows) for (const e of r.errors) console.error(`  ${r.repo}: ${e}`);
  console.log(`catalog ${before} -> ${books.length} resources${flag('apply') ? '' : ' (PREVIEW: nothing written; rerun with --apply)'}`);
  if (flag('check')) { // verify without writing: would an --apply change anything?
    const same = (p, o) => existsSync(p) && readFileSync(p, 'utf8') === JSON.stringify(o, null, 1) + '\n', stale = [same(P.catalog, catalog) ? null : 'catalog.json', same(P.review, queue) ? null : 'review-queue.json'].filter(Boolean);
    console.log(stale.length ? `NOT up to date: --apply would change ${stale.join(', ')}` : 'up to date: --apply would change nothing'); process.exit(stale.length ? 1 : 0);
  }
  if (!flag('apply')) return;
  if (targets[0].unregistered) { const { unregistered, ...s } = targets[0]; reg.sources.push(s); writeAtomic(P.sources, JSON.stringify(reg, null, 1) + '\n'); }
  writeAtomic(P.catalog, JSON.stringify(catalog, null, 1) + '\n');
  writeAtomic(P.review, JSON.stringify(queue, null, 1) + '\n');
  report.totals = { resources: books.length, pendingReview: queue.items.filter((i) => i.status === 'pending' && !i.decision).length }; report.updatedAt = new Date().toISOString();
  writeAtomic(P.report, JSON.stringify(report, null, 1) + '\n');
}
main().catch((e) => { console.error(process.env.DEBUG ? e.stack : e.message); process.exit(1); });
export { canonUrl };
