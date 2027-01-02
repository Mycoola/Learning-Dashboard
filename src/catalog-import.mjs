// Catalog import core: parse candidates from fetched repo content, deduplicate against the catalog, merge additively.
// Pure functions (no network, no disk) so imports are testable and idempotent. CLI wrapper: scripts/import-github.mjs.
// Rules: one canonical record per resource; duplicates only add source attribution (alsoFrom/altUrls/formats); existing ids,
// titles, files and progress are never changed; uncertain matches go to a review queue instead of being merged.
import { createHash } from 'node:crypto';

const ascii = (s) => String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
const FORMAT_WORDS = 'pdf|epub|mobi|djvu|azw3|html|online|ebook|e-book|free|rar|zip|video|slides|code';
const ORD = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8 };

export function editionOf(s) {
  const t = ascii(s).toLowerCase();
  let m = t.match(/\b(\d{1,2})(?:st|nd|rd|th)\s+ed(?:ition|\.|\b)/) || t.match(/\bed(?:ition|\.)?\s*(\d{1,2})\b/) || t.match(/\b(?:version|v)\s?(\d{1,2})\b/);
  if (m) return Number(m[1]);
  m = t.match(/\b(first|second|third|fourth|fifth|sixth|seventh|eighth)\s+edition\b/);
  return m ? ORD[m[1]] : null;
}
export const isbnOf = (s) => { const m = String(s || '').replace(/[-\s](?=\d)/g, '').match(/\b(97[89]\d{10}|\d{9}[\dXx])\b/); return m ? m[1].toUpperCase() : null; };

// Normalized title: no diacritics/case/punctuation, no edition or format noise, no leading article.
export function titleKey(title) {
  let t = ascii(title).toLowerCase();
  t = t.replace(/\(([^)]*)\)|\[([^\]]*)\]/g, (m, a, b) => (new RegExp(`^(${FORMAT_WORDS}|\\d{4}|\\d+(st|nd|rd|th) ed\\w*|ed\\w* \\d+|v\\d+|draft|work in progress|wip|updated)( .*)?$`).test((a ?? b ?? '').trim()) ? ' ' : m));
  t = t.replace(/\b\d{1,2}(st|nd|rd|th)\s+ed(ition|\.)?\b/g, ' ').replace(/\bedition\s+\d+\b|\b(first|second|third|fourth|fifth|sixth)\s+edition\b/g, ' ').replace(/\b(19|20)\d\d\b/g, ' ');
  t = t.replace(new RegExp(`\\b(${FORMAT_WORDS})\\b`, 'g'), ' ').replace(/\s+by\s+.*$/, ' ');
  return t.replace(/&/g, ' and ').replace(/[^\p{L}\p{N}+#.]+/gu, ' ').replace(/\.+(?=\s|$)/g, '').trim().replace(/^(the|a|an)\s+/, '').replace(/\s+/g, ' ');
}
// Title before any subtitle separator; used only with author agreement.
export const mainKey = (title) => titleKey(String(title).split(/\s[:\u2013\u2014-]\s|:\s/)[0]);
const STOP = new Set('the a an of and for to in on with by to your you using guide introduction'.split(' '));
const tokens = (k) => k.split(' ').filter((w) => w && !STOP.has(w));
export const surnames = (a) => [...new Set(ascii(a).toLowerCase().replace(/\bet al\.?/g, ' ').split(/,|&|;|\band\b|\bwith\b/).map((p) => p.trim().split(/\s+/).pop()).filter((w) => w && w.length > 1))];
const authorsAgree = (a, b) => { const x = surnames(a), y = surnames(b); return x.length && y.length ? x.some((s) => y.includes(s)) : null; }; // null = unknown
export const slug = (s) => ascii(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');

// Canonical URL: one key for http/https/www/trailing slash/fragment/tracking/archive-wrapper/GitHub ref variants.
export function canonUrl(u) {
  try {
    let x = new URL(String(u).trim());
    const arc = x.pathname.match(/^\/web\/\d+(?:[a-z_]+)?\/(https?:.*)$/);
    if (/(^|\.)archive\.org$/.test(x.hostname) && arc) x = new URL(arc[1] + x.search);
    const host = x.hostname.toLowerCase().replace(/^www\./, '');
    let p; try { p = decodeURIComponent(x.pathname); } catch { p = x.pathname; }
    p = p.replace(/\/+$/, '').replace(/\.git$/, '');
    if (host === 'github.com' || host === 'raw.githubusercontent.com') p = p.toLowerCase().replace(/^(\/[^/]+\/[^/]+)\/(?:blob|tree|raw)\/[^/]+/, '$1/blob/*');
    const ax = host.endsWith('arxiv.org') && p.match(/^\/(?:abs|pdf)\/(.+?)(?:v\d+)?(?:\.pdf)?$/); if (ax) return `arxiv.org/${ax[1]}`;
    const q = [...x.searchParams].filter(([k]) => !/^(utm_|ref$|fbclid|gclid|spm|source$)/.test(k)).map(([k, v]) => `${k}=${v}`).sort().join('&');
    return `${host}${p}${q ? `?${q}` : ''}`;
  } catch { return null; }
}

// ---------- candidate extraction ----------
const SKIP_HOSTS = /(^|\.)(shields\.io|badges\.toozhao\.com|views\.whatilearened\.today|visitor-badge|img\.youtube\.com|camo\.githubusercontent\.com|buymeacoffee\.com|patreon\.com|twitter\.com|x\.com|linkedin\.com|discord\.gg|t\.me)$/;
const TYPE_HINTS = [[/course|mooc|bootcamp|lecture/i, 'course'], [/talk|video|podcast|screencast|youtube|conference/i, 'talk'], [/roadmap/i, 'roadmap'], [/practice|problem|exercise|challenge|kata|interactive|playground/i, 'exercise'], [/cheat|reference|documentation|manual|specification|rfc/i, 'reference'], [/tutorial|guide|handbook|workshop|lesson|article|blog|paper/i, 'tutorial']];
const typeFrom = (path, dflt) => { for (const [re, t] of TYPE_HINTS) if (re.test(path)) return t; return dflt; };
const fmtFrom = (text, url) => { const f = new Set(); for (const m of String(text).toLowerCase().matchAll(/\b(pdf|epub|mobi|djvu|html)\b/g)) f.add(m[1]); const e = String(url).toLowerCase().match(/\.(pdf|epub|mobi|djvu)(?:[?#]|$)/); if (e) f.add(e[1]); return [...f]; };
const clean = (s) => String(s).replace(/<[^>]+>/g, '').replace(/[*_`]+/g, '').replace(/\s+/g, ' ').replace(/^[\s"'“”《]+|[\s"'“”》]+$/g, '').trim();

// Markdown: headings give the category path; list items give candidates. mode: 'links' (first external link per item),
// 'plain' (items without links: "Title by Author"), 'cn-books' (《Title》; third-party share links are dropped, never stored).
export function parseMarkdown(text, { repo, path, defaultType = 'book', mode = 'links', dropHosts = [], includeHeadings = null, includeHeadingPattern = null, maxItems = Infinity, headingLinks = false, titleSuffix = '', lang = null } = {}) {
  const out = [], heads = []; let skipped = 0, inFence = false;
  const repoUrl = `https://github.com/${repo}`;
  for (const raw of String(text).split(/\r?\n/)) {
    if (/^\s*```/.test(raw)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const h = raw.match(/^(#{1,6})\s+(.*?)\s*#*$/);
    if (h) {
      if (headingLinks && h[1].length >= 3 && out.length < maxItems) { // "#### [Title](url)" or "#### Title [[Store]](url)": the heading itself is the item
        const lk = h[2].match(/(?<!!)\[+([^\]]+)\]+\((https?:\/\/(?:[^()\s]|\([^()\s]*\))+)\)/), bare = clean(h[2].replace(/\[+[^\]]*\]+\([^)]*\)/g, ''));
        if (lk) { let hn = ''; try { hn = new URL(lk[2]).hostname; } catch { /* skip */ } const t = /^\s*\[/.test(h[2]) ? clean(lk[1]) : bare; if (hn && !SKIP_HOSTS.test(hn) && t.length >= 3 && t.length <= 200) out.push({ title: t, author: '', url: lk[2], altUrls: [], formats: fmtFrom(t, lk[2]), isbn: null, headingPath: heads.filter(Boolean), type: typeFrom(heads.filter(Boolean).slice(-1).join(' '), defaultType), repoPath: path, repoUrl, ...(lang && lang !== 'en' ? { lang } : {}) }); }
      }
      heads.length = h[1].length - 1; heads[h[1].length - 1] = clean(h[2].replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')); continue;
    }
    const li = mode === 'table' ? raw.match(/^\s*\|\s*([^|\s][^\n]*)$/) : raw.match(/^\s*(?:[-*+]|\d+\.)\s+(.*)$/); if (!li) continue;
    if (out.length >= maxItems) break;
    if (includeHeadingPattern && !heads.some((h) => h && new RegExp(includeHeadingPattern, 'i').test(h))) continue;
    if (includeHeadings && !heads.some((h) => h && includeHeadings.some((x) => x.toLowerCase() === h.toLowerCase()))) continue; // only the listed sections
    const item = mode === 'table' ? li[1].replace(/\|\s*$/, '') : li[1], headingPath = heads.filter(Boolean);
    if (mode === 'table' && (/^[-:\s|]+$/.test(item) || /^\*?\*?(title|name|book)\b/i.test(item))) continue; // separator / header row
    if (/^\[[^\]]*\]\(#[^)]*\)\s*$/.test(item) || /^\[[^\]]*\]\(#/.test(item)) continue; // table-of-contents entry
    let title, url = null, rest = '', alt = [];
    if (mode === 'cn-books') { const m = item.match(/《([^》]+)》/); if (!m) { skipped++; continue; } title = m[1]; url = null; }
    else if (mode === 'table') { const cells = item.split('|').map((x) => x.trim()), l = item.match(/(?<!!)\[[^\]]+\]\((https?:\/\/(?:[^()\s]|\([^()\s]*\))+)\)/); title = clean(cells[0].replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')); url = l ? l[1] : null; rest = ''; }
    else if (mode === 'plain') { const m = item.match(/^(.*?)(?:\s+by\s+(.+?))?(?:\s*\((?:free)\))?\s*$/i); title = clean(m[1]); rest = m[2] || ''; if (!title || /^\[/.test(title)) { skipped++; continue; } }
    else {
      const links = [...item.matchAll(/(?<!!)\[([^\]]+)\]\((https?:\/\/(?:[^()\s]|\([^()\s]*\))+)\)/g)].filter((m) => { try { const hn = new URL(m[2]).hostname; return !SKIP_HOSTS.test(hn) && !dropHosts.some((d) => hn.endsWith(d)); } catch { return false; } });
      if (!links.length) { skipped++; continue; }
      title = clean(links[0][1]); url = links[0][2]; alt = links.slice(1).map((m) => m[2]);
      rest = item.slice(item.indexOf(links[0][0]) + links[0][0].length);
      if (/^(link|here|source|download|pdf|epub|website|read)$/i.test(title)) { skipped++; continue; }
    }
    if (titleSuffix) title = `${title}${titleSuffix}`;
    if (title.length < 3 || title.length > 200) { skipped++; continue; }
    const am = rest.match(/^\s*(?:[-\u2013\u2014:]|by)\s+([^-\u2013\u2014(\[]+?)\s*(?:$|[-\u2013\u2014(\[])/i) || (mode === 'plain' ? [0, rest] : null);
    const author = am ? clean(am[1]).replace(/(\w{2,})\.$/, '$1') : '';
    out.push({ title, author: /^(free|pdf|epub|html)$/i.test(author) || author.length > 120 ? '' : author, url, altUrls: alt, formats: fmtFrom(`${title} ${rest}`, url || ''), isbn: isbnOf(item), headingPath, type: typeFrom(headingPath.slice(-1).join(' '), defaultType), repoPath: path, repoUrl, ...(lang && lang !== 'en' ? { lang } : {}) });
  }
  return { candidates: out, skipped };
}

// Files in the repo tree that are books (pdf/epub/...). Title comes from the filename; directory is the heading.
export function candidatesFromTree(tree, { repo, branch = 'HEAD', exts = ['pdf', 'epub', 'mobi', 'djvu', 'azw3', 'rar'], under = '' } = {}) {
  const out = [];
  for (const n of tree) {
    const m = n.type === 'blob' && n.path.startsWith(under) && n.path.match(/^(.*?)([^/]+)\.([A-Za-z0-9]+)$/);
    if (!m || !exts.includes(m[3].toLowerCase())) continue;
    let name = m[2].replace(/^\d+[-_.]\s*(?=\D)/, ''); if (!/\s/.test(name)) name = name.replace(/[_-]+/g, ' '); name = name.replace(/_/g, "'");
    name = name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\s*\(\d+\)\s*$/, '');
    const by = name.match(/^(.*?)\s+by\s+(.+)$/i), sq = name.match(/^(.*?)\s*\[([^\]]+)\]\s*$/);
    const title = clean(by ? by[1] : sq ? sq[1] : name), author = clean(by ? by[2] : sq ? sq[2].replace(/_/g, ' ') : '');
    out.push({ title, author, url: `https://github.com/${repo}/blob/${branch}/${n.path.split('/').map(encodeURIComponent).join('/')}`, altUrls: [], formats: [m[3].toLowerCase()], isbn: null, headingPath: m[1].replace(/\/$/, '').split('/').filter(Boolean).map((d) => d.replace(/[^\w &+#.-]+/g, ' ').trim()), type: 'book', repoPath: n.path, repoUrl: `https://github.com/${repo}`, fromFile: true, sizeBytes: n.size, blobSha: n.sha || null });
  }
  return out;
}

// One resource per sub-directory (e.g. roadmaps/<slug>/): roadmaps whose pages live on an external site.
export function candidatesFromDirs(tree, { repo, under, type = 'roadmap', urlTemplate, titleCase = true } = {}) {
  const seen = new Set(), out = [];
  for (const n of tree) { const m = n.path.startsWith(under) && n.path.slice(under.length).match(/^([^/]+)\//); if (!m || seen.has(m[1])) continue; seen.add(m[1]); const t = m[1].replace(/-/g, ' ').replace(/\b\w/g, (c) => (titleCase ? c.toUpperCase() : c)); out.push({ title: `${t} Roadmap`, author: '', url: urlTemplate.replace('{slug}', m[1]), altUrls: [], formats: ['html'], isbn: null, headingPath: [], type, repoPath: `${under}${m[1]}`, repoUrl: `https://github.com/${repo}`, fromDir: true }); }
  return out;
}

const titleCase = (slug) => slug.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
// freeCodeCamp: one course entry per lesson block (directory of lesson files) of each live superblock, linked to the block's folder in the repo.
// superblocks: [{ slug, blocks: [block slugs] }]; blockDirs: Set of block slugs that exist in the repo tree.
export function candidatesFromFccBlocks(superblocks, blockDirs, { repo, branch = 'main', under = 'curriculum/challenges/english/blocks/' } = {}) {
  const out = [];
  for (const sb of superblocks) for (const b of sb.blocks) if (blockDirs.has(b)) out.push({ title: titleCase(b), author: '', url: `https://github.com/${repo}/tree/${branch}/${under}${b}`, altUrls: [], formats: ['html'], isbn: null, headingPath: [titleCase(sb.slug)], type: 'course', repoPath: `${under}${b}`, repoUrl: `https://github.com/${repo}`, fromDir: true });
  return out;
}
// developer-roadmap topic pages: "- [@article@Title](url)" lines are the real learning resources. files: [{ path, text }] in a fixed order; capped per roadmap.
const TAG_TYPE = { article: 'tutorial', video: 'talk', course: 'course', podcast: 'talk', book: 'book', official: 'reference', opensource: 'reference', feed: 'reference', roadmap: 'roadmap', website: 'tutorial', documentation: 'reference' };
export function candidatesFromRoadmapTopics(files, { repo, roadmap, title, category, max = 100 } = {}) {
  const out = [];
  for (const f of files) {
    const topic = titleCase(f.path.split('/').pop().replace(/\.md$/, '').replace(/@[\w-]+$/, ''));
    for (const m of f.text.matchAll(/^\s*[-*]\s+\[@(\w+)@([^\]]+)\]\((https?:\/\/(?:[^()\s]|\([^()\s]*\))+)\)/gm)) {
      if (out.length >= max) return out;
      let host; try { host = new URL(m[3]).hostname; } catch { continue; }
      if (SKIP_HOSTS.test(host)) continue;
      out.push({ title: clean(m[2]), author: '', url: m[3], altUrls: [], formats: fmtFrom(m[2], m[3]), isbn: null, headingPath: [title, topic], type: TAG_TYPE[m[1].toLowerCase()] || 'tutorial', repoPath: f.path, repoUrl: `https://github.com/${repo}`, fallbackCategory: category });
    }
  }
  return out;
}

// A JSON file listing slugs (e.g. freeCodeCamp curriculum.json) -> one resource per slug.
export function candidatesFromJsonList(json, { repo, path, key, urlTemplate, type = 'course', exclude = [] } = {}) {
  const list = key.split('.').reduce((o, k) => (o ? o[k] : null), json) || [];
  return list.filter((slug) => !exclude.includes(slug)).map((slug) => ({ title: slug.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()), author: '', url: urlTemplate.replace('{slug}', slug), altUrls: [], formats: ['html'], isbn: null, headingPath: [slug.replace(/-/g, ' ')], type, repoPath: path, repoUrl: `https://github.com/${repo}` }));
}

// ---------- categories ----------
// categories.json: [{ name, aliases[], keywords[] }]. Headings/titles map to one canonical name; first keyword hit wins (order = priority).
export function makeCategorizer(cats) {
  const byAlias = new Map(); for (const c of cats) for (const a of [c.name, ...(c.aliases || [])]) byAlias.set(ascii(a).toLowerCase(), c.name);
  const canon = (name) => byAlias.get(ascii(name).toLowerCase()) || null;
  const pick = (headingPath, title, fallback) => {
    for (const h of [...headingPath].reverse()) { const c = canon(h); if (c) return c; }
    const hay = ` ${ascii([...headingPath, title].join(' | ')).toLowerCase()} `;
    for (const c of cats) if ((c.keywords || []).some((k) => hay.includes(k.length > 3 ? k.toLowerCase() : ` ${k.toLowerCase()} `))) return c.name;
    return canon(fallback) || fallback;
  };
  return { canon, pick, names: cats.map((c) => c.name) };
}

// ---------- dedup index ----------
const srcKey = (s) => (s && s.name && s.path ? `src:${s.name}::${s.path}`.toLowerCase() : null);
export const itemKey = (repo, title, url) => `item:${repo}::${titleKey(title)}::${(url && canonUrl(url)) || ''}`.toLowerCase();
const urlKeys = (b) => [b.url, ...(b.altUrls || [])].map((u) => u && canonUrl(u)).filter(Boolean);
export function buildIndex(books) {
  const ix = { key: new Map(), isbn: new Map(), full: new Map(), main: new Map(), tok: new Map(), ids: new Set(books.map((b) => b.id)), byId: new Map(books.map((b) => [b.id, b])) };
  for (const b of books) indexBook(ix, b);
  return ix;
}
const push = (m, k, v) => { if (!k) return; const a = m.get(k); if (a) { if (!a.includes(v)) a.push(v); } else m.set(k, [v]); };
function indexBook(ix, b) {
  for (const k of [...urlKeys(b), srcKey(b.source), ...(b.alsoFrom || []).map(srcKey), ...(b.source && b.source.name ? [itemKey(b.source.name, b.title, b.url), ...(b.altUrls || []).map((u) => itemKey(b.source.name, b.title, u))] : []), ...(b.alsoFrom || []).map((x) => x.key), ...(b.source && b.source.name ? (b.files || []).map((f) => srcKey({ name: b.source.name, path: f })) : [])]) if (k) ix.key.set(k, b.id);
  if (b.isbn) push(ix.isbn, b.isbn, b.id);
  const fk = titleKey(b.title); push(ix.full, fk, b.id); push(ix.main, mainKey(b.title), b.id);
  for (const t of new Set(tokens(fk))) push(ix.tok, t, b.id);
}
const candKeys = (c) => [...[c.url, ...(c.altUrls || [])].map((u) => u && canonUrl(u)).filter(Boolean), (c.fromFile || c.fromDir) && `src:${c.repoName}::${c.repoPath}`.toLowerCase()].filter(Boolean);

// Classify a candidate against the index: { kind: 'duplicate'|'version'|'review'|'new', id?, ids?, reason }.
export function classify(ix, c) {
  const ik = itemKey(c.repoName, c.title, c.url); if (ix.key.has(ik)) return { kind: 'duplicate', id: ix.key.get(ik), seen: true };
  for (const k of candKeys(c)) if (ix.key.has(k)) return { kind: 'duplicate', id: ix.key.get(k), reason: 'same URL or source path' };
  const fk = titleKey(c.title), ed = editionOf(c.title);
  if (!fk) return { kind: 'new' };
  if (c.isbn && ix.isbn.has(c.isbn)) return { kind: 'duplicate', id: ix.isbn.get(c.isbn)[0], reason: 'same ISBN' };
  const sameWork = [];
  for (const id of ix.full.get(fk) || []) sameWork.push(id);
  const specific = tokens(fk).length >= 3;
  const main = mainKey(c.title);
  if (!sameWork.length && main && main !== fk) for (const id of ix.main.get(main) || []) { const b = ix.byId.get(id), ag = authorsAgree(c.author, b.author); if (ag === true) sameWork.push(id); else if (tokens(main).length >= 2) return { kind: 'review', ids: [id], reason: `same main title, author ${ag === false ? 'differs' : 'unknown'}` }; }
  if (!sameWork.length && main && main === fk) for (const id of ix.main.get(main) || []) if (!sameWork.includes(id)) { const b = ix.byId.get(id), ag = authorsAgree(c.author, b.author); if (ag === true) sameWork.push(id); }
  if (sameWork.length) {
    const editionsDiffer = []; let hit = null, doubt = null;
    for (const id of sameWork) {
      const b = ix.byId.get(id), ee = editionOf(b.title) ?? b.edition ?? null, ag = authorsAgree(c.author, b.author);
      if (ag === false) { doubt = doubt || { ids: [id], reason: 'same title, different author' }; continue; }
      if (ed && ee && ed !== ee) { editionsDiffer.push(id); continue; }
      if ((ed && !ee) || (!ed && ee)) { doubt = doubt || { ids: [id], reason: 'same title, edition only known on one side' }; continue; }
      if (ag === true || specific) { hit = id; break; }
      doubt = doubt || { ids: [id], reason: 'same short title, author unknown' };
    }
    if (hit) return { kind: 'duplicate', id: hit, reason: 'same title/edition' };
    if (doubt) return { kind: 'review', ...doubt };
    if (editionsDiffer.length) return { kind: 'version', id: editionsDiffer[0], reason: `different edition (${ed})` };
  }
  // fuzzy: high token overlap, never auto-merged
  const mine = new Set(tokens(fk)); if (mine.size >= 3) {
    const pool = new Map(); for (const t of mine) { const ids = ix.tok.get(t); if (ids && ids.length < 300) for (const id of ids) pool.set(id, (pool.get(id) || 0) + 1); }
    for (const [id, n] of pool) { if (n < 3) continue; const other = new Set(tokens(titleKey(ix.byId.get(id).title))), inter = [...mine].filter((t) => other.has(t)).length, j = inter / (mine.size + other.size - inter); if (j >= 0.8 && authorsAgree(c.author, ix.byId.get(id).author) !== false) return { kind: 'review', ids: [id], reason: `similar title (${Math.round(j * 100)}%)` }; }
  }
  return { kind: 'new' };
}

// ---------- URL hygiene ----------
const normPath = (u) => { try { const x = new URL(u); let p; try { p = decodeURIComponent(x.pathname); } catch { p = x.pathname; } return { host: x.hostname.toLowerCase().replace(/^www\./, ''), path: p.toLowerCase().replace(/\/(index\.html?)?$/, '').replace(/\/+$/, '') }; } catch { return null; } };
// A replacement is only legitimate if it is the same resource: same host and path (scheme/www/trailing-slash variants), a GitHub rename, or a unique
// specific title in the source list that now links elsewhere (evidence recorded in `how`). A redirect to some other page on the same site is not.
export function validReplacement(from, to, how = '') {
  if (/^closing parenthesis restored/.test(how)) return to.startsWith(from) && /^\)+$/.test(to.slice(from.length));
  if (/^GitHub repository renamed/.test(how) || /^source list .* now links here/.test(how)) return true;
  const a = normPath(from), b = normPath(to); return !!a && !!b && a.host === b.host && a.path === b.path;
}
const unbalanced = (u) => u && (u.split('(').length - 1) > (u.split(')').length - 1);
// Idempotent, network-free cleanup: (1) revert URL repairs that fail validReplacement (earlier rule was too lax), (2) restore a ")" that an earlier
// parser cut off a URL at. Originals stay in altUrls, so attribution and dedup keys are preserved. Returns counts.
export function normalizeUrls(books, now = new Date().toISOString()) {
  const res = { reverted: 0, parens: 0 };
  for (const b of books) {
    if (b.urlRepair && !validReplacement(b.urlRepair.from, b.url, b.urlRepair.how)) { const bad = b.url; b.url = b.urlRepair.from; b.altUrls = (b.altUrls || []).filter((u) => u !== b.url && u !== bad); if (!b.altUrls.length) delete b.altUrls; delete b.urlRepair; res.reverted++; }
    if (unbalanced(b.url)) { const fixed = b.url + ')'.repeat((b.url.split('(').length - 1) - (b.url.split(')').length - 1)); b.altUrls = [...new Set([...(b.altUrls || []), b.url])]; b.urlRepair = { from: b.url, how: 'closing parenthesis restored (an earlier parser cut the URL off)', at: b.urlRepair ? b.urlRepair.at : now }; b.url = fixed; res.parens++; }
  }
  return res;
}

// ---------- decisions ----------
// Applies queue decisions straight to flagged (provisional) entries, independent of whether their candidate is still produced by the current
// parse: `separate` clears the flag; `merge` folds the entry into the record it may duplicate as attribution (refused while it has reading progress).
export function applyReviewDecisions(books, items, { hasProgress = () => false } = {}) {
  const byKey = new Map(items.filter((i) => i.decision).map((i) => [i.key, i])), res = { separated: 0, merged: 0, blocked: 0 };
  for (const e of [...books.filter((b) => b.possibleDuplicateOf)]) {
    const it = byKey.get((e.url && canonUrl(e.url)) || `src:${e.source.name}::${titleKey(e.title)}`.toLowerCase()); if (!it) continue;
    if (it.decision === 'separate') { delete e.possibleDuplicateOf; res.separated++; continue; }
    const m = books.find((b) => b.id === e.possibleDuplicateOf[0]); if (!m || hasProgress(e.id)) { if (m) res.blocked++; continue; }
    (m.alsoFrom = m.alsoFrom || []).push({ name: e.source.name, url: e.source.url, path: e.source.path, commit: e.source.commit, key: itemKey(e.source.name, e.title, e.url) }, ...(e.alsoFrom || []));
    const have = new Set(urlKeys(m)); const extra = [e.url, ...(e.altUrls || [])].filter((u) => u && !have.has(canonUrl(u))); if (extra.length) m.altUrls = [...(m.altUrls || []), ...extra];
    m.formats = [...new Set([...(m.formats || []), ...(e.formats || [])])]; books.splice(books.indexOf(e), 1); res.merged++;
  }
  return res;
}

// ---------- merge ----------
const REVIEW_STATUS = new Set(['unverified-copyright', 'link-only', 'cc-by-sa-claimed']);
export const needsLicenseReview = (b) => REVIEW_STATUS.has(b.license && b.license.status);
// A book may be marked redistributable (and its file committed) only with a recorded verification: official source URL, evidence text, and the sha256 of the verified file.
export const licenseOk = (b) => !!b.license && (b.license.redistributable === false || (b.license.redistributable === true && !!b.license.verified && /^https:\/\//.test(b.license.verified.sourceUrl || '') && /^[0-9a-f]{64}$/.test(b.license.verified.sha256 || '') && !!b.license.verified.evidence && !!b.license.note));
const mkId = (ix, title, key) => { let id = slug(title); if (id.length < 4) id = 'resource'; if (id === 'resource' || ix.ids.has(id)) id = `${id.slice(0, 53)}-${createHash('sha1').update(key || title).digest('hex').slice(0, 6)}`; return id; };

// Merge candidates into `books` (array, mutated). Returns a per-source summary. `review` is the persistent review queue
// (array of { key, status, decision? }); a decision of 'merge' links to the first match, 'separate' imports as new.
export function mergeCandidates(books, candidates, { source, categorizer, fallbackCategory, review = [], license, type, hasProgress = () => false }) {
  let ix = buildIndex(books); const stat = { discovered: candidates.length, new: 0, duplicates: 0, versions: 0, review: 0, withinBatch: 0, blocked: 0 };
  const rev = new Map(review.map((r) => [r.key, r]));
  const ref = (c) => ({ name: source.name, url: c.repoUrl || source.url, path: c.repoPath || '', commit: source.commit });
  for (const c0 of candidates) {
    const c = { ...c0, repoName: source.name }, key = candKeys(c)[0] || `src:${source.name}::${titleKey(c.title)}`.toLowerCase();
    const q = rev.get(key), own = ix.byId.get(ix.key.get(itemKey(source.name, c.title, c.url)));
    if (own && own.possibleDuplicateOf) { // provisional entry kept while its review is pending
      if (q && q.decision === 'separate') { delete own.possibleDuplicateOf; continue; }
      if (q && q.decision === 'merge') { if (hasProgress(own.id)) { stat.blocked++; continue; } books.splice(books.indexOf(own), 1); ix = buildIndex(books); } // safe only while it has no reading progress
      else { stat.review++; if (!q) { const item = { key, status: 'pending', title: c.title, author: c.author, url: c.url || null, source: source.name, matches: own.possibleDuplicateOf, reason: 'provisional entry (queue item restored)' }; rev.set(key, item); review.push(item); } continue; }
    }
    let r = classify(ix, c);
    if (r.kind === 'review' && q && q.decision === 'merge') r = { kind: 'duplicate', id: r.ids[0], reason: 'review decision: merge' };
    else if (r.kind === 'review' && q && q.decision === 'separate') r = { kind: 'new' };
    const holder = ix.byId.get(ix.key.get(key)); // another source's provisional entry may share this URL key and still need its queue item
    if (r.kind !== 'review' && q && !q.decision && !(holder && holder.possibleDuplicateOf)) { rev.delete(key); review.splice(review.indexOf(q), 1); } // resolved by later data: no longer uncertain
    if (r.kind === 'duplicate') {
      const b = ix.byId.get(r.id); stat.duplicates++;
      if (c.blobSha && c.repoPath) (b.blobShas = b.blobShas || {})[c.repoPath] = c.blobSha; // lets a local copy be matched by hash
      if (r.seen) continue; // this exact item from this source is already recorded: no mutation
      const sameFile = (c.fromFile || c.fromDir) && (srcKey(ref(c)) === srcKey(b.source) || (b.files || []).some((f) => srcKey({ name: source.name, path: f }) === srcKey(ref(c))));
      if (!sameFile) (b.alsoFrom = b.alsoFrom || []).push({ ...ref(c), key: itemKey(source.name, c.title, c.url) });
      const have = new Set(urlKeys(b)); const extra = [c.url, ...(c.altUrls || [])].filter((u) => u && !have.has(canonUrl(u)));
      if (extra.length) b.altUrls = [...(b.altUrls || []), ...extra];
      const f = new Set(b.formats || []); for (const x of c.formats) f.add(x); b.formats = [...f];
      if (!b.author && c.author) b.author = c.author;
      const cat = categorizer.pick(c.headingPath, c.title, fallbackCategory); if (cat !== b.category && !(b.alsoIn || []).includes(cat)) b.alsoIn = [...(b.alsoIn || []), cat];
      indexBook(ix, b); continue;
    }
    let provisional = null;
    if (r.kind === 'review') { stat.review++; provisional = r.ids; const item = { key, status: 'pending', title: c.title, author: c.author, url: c.url || null, source: source.name, matches: r.ids, reason: r.reason }; if (!rev.has(key)) { rev.set(key, item); review.push(item); } }
    const cat = categorizer.pick(c.headingPath, c.title, fallbackCategory);
    const lic = license || { status: 'link-only', redistributable: false, note: 'External link; license of the linked work not verified.' };
    const b = { id: mkId(ix, c.title, key), title: c.title, author: c.author || '', category: cat, topics: [...new Set(c.headingPath.slice(-2).map((h) => h.toLowerCase()).filter((h) => h && h.length < 40))].slice(0, 3), formats: c.formats.length ? c.formats : [], files: [], type: c.type || type || 'book', totalPagesHint: null, license: c.fromFile ? { status: 'unverified-copyright', redistributable: false, note: 'File hosted in a third-party repository; assumed in copyright. Not copied here.' } : lic, source: ref(c) };
    if (c.url) b.url = c.url; if (c.altUrls && c.altUrls.length) b.altUrls = [...new Set(c.altUrls)].filter((u) => canonUrl(u) !== canonUrl(c.url)); if (c.isbn) b.isbn = c.isbn; if (c.lang) b.language = c.lang; if (r.kind === 'version') { b.versionOf = r.id; stat.versions++; } if (provisional) b.possibleDuplicateOf = provisional;
    if (c.sizeBytes) b.source.sizeBytes = c.sizeBytes; if (c.blobSha) b.blobShas = { [c.repoPath]: c.blobSha };
    books.push(b); ix.ids.add(b.id); ix.byId.set(b.id, b); indexBook(ix, b); if (!provisional) stat.new++;
  }
  return stat;
}
