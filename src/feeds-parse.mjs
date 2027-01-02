// Feeds parsing (pure, zero-dependency): tolerant XML reader, RSS 2.0 / RSS 1.0 (RDF) / Atom normaliser, OPML reader/writer, HTML sanitizer.
// DTDs and custom entities are never expanded (no XXE / entity bombs); all article HTML is reduced to an allowlist before it is stored.
import { createHash } from 'node:crypto';

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', copy: '©', hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', middot: '·', bull: '•', trade: '™', reg: '®', euro: '€' };
export const decodeEntities = (s) => s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)); return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : ''; }
  return ENT[e.toLowerCase()] ?? m;
});
const escText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s) => escText(s).replace(/"/g, '&quot;');

// ---- bytes -> text: honour the HTTP charset, then the XML prolog, default UTF-8 ----
export function decodeBody(buf, contentType = '') {
  let label = (/charset=["']?([\w-]+)/i.exec(contentType) || [])[1];
  if (!label) label = (/^\s*<\?xml[^>]*encoding=["']([\w-]+)["']/i.exec(buf.subarray(0, 200).toString('latin1')) || [])[1];
  try { return new TextDecoder(label || 'utf-8').decode(buf).replace(/^\uFEFF/, ''); } catch { return new TextDecoder('utf-8').decode(buf).replace(/^\uFEFF/, ''); }
}

// ---- tolerant XML -> { name (lowercased qname), attrs, kids[], text } ----
const MAX_NODES = 200000, MAX_DEPTH = 60;
export function parseXml(src) {
  const root = { name: '#root', attrs: {}, kids: [], text: '' }, stack = [root]; let i = 0, nodes = 0;
  const top = () => stack[stack.length - 1];
  const addText = (t) => { if (t) top().kids.push({ text: t }); };
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt < 0) { addText(decodeEntities(src.slice(i))); break; }
    if (lt > i) addText(decodeEntities(src.slice(i, lt)));
    if (src.startsWith('<!--', lt)) { const e = src.indexOf('-->', lt + 4); i = e < 0 ? src.length : e + 3; continue; }
    if (src.startsWith('<![CDATA[', lt)) { const e = src.indexOf(']]>', lt + 9); top().kids.push({ text: src.slice(lt + 9, e < 0 ? src.length : e), cdata: true }); i = e < 0 ? src.length : e + 3; continue; }
    if (src.startsWith('<?', lt)) { const e = src.indexOf('?>', lt + 2); i = e < 0 ? src.length : e + 2; continue; }
    if (src.startsWith('<!', lt)) { let d = 1, j = lt + 2; while (j < src.length && d) { const c = src[j++]; if (c === '<') d++; else if (c === '>') d--; } i = j; continue; } // DOCTYPE incl. internal subset: skipped, never expanded
    let j = lt + 1, q = null; while (j < src.length) { const c = src[j]; if (q) { if (c === q) q = null; } else if (c === '"' || c === "'") q = c; else if (c === '>') break; j++; }
    const tag = src.slice(lt + 1, j); i = j + 1;
    if (tag[0] === '/') { const n = tag.slice(1).trim().toLowerCase(); for (let k = stack.length - 1; k > 0; k--) if (stack[k].name === n) { stack.length = k; break; } continue; }
    const self = tag.endsWith('/'), m = /^([^\s/>]+)([\s\S]*?)\/?$/.exec(tag); if (!m) continue;
    if (++nodes > MAX_NODES) throw new Error('feed has too many elements');
    const node = { name: m[1].toLowerCase(), attrs: {}, kids: [], text: '' };
    for (const a of m[2].matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) node.attrs[a[1].toLowerCase()] = decodeEntities(a[2] ?? a[3] ?? a[4] ?? '');
    top().kids.push(node);
    if (!self) { if (stack.length > MAX_DEPTH) throw new Error('feed is nested too deeply'); stack.push(node); }
  }
  return root;
}
const els = (n) => (n ? n.kids.filter((k) => k.name) : []);
const kid = (n, ...names) => els(n).find((k) => names.includes(k.name));
const textOf = (n) => (n ? n.kids.map((k) => (k.name ? textOf(k) : k.text)).join('') : '');
const val = (n, ...names) => { const k = kid(n, ...names); return k ? textOf(k).trim() : ''; };
const ser = (n) => n.kids.map((k) => (k.name ? `<${k.name}${Object.entries(k.attrs).map(([a, v]) => ` ${a}="${escAttr(v)}"`).join('')}>${ser(k)}</${k.name}>` : escText(k.text))).join(''); // xhtml content -> html string

export const plain = (s) => decodeEntities(String(s || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
export const absUrl = (u, base) => { try { const x = new URL(String(u || '').trim(), base); return x.protocol === 'http:' || x.protocol === 'https:' ? x.href : ''; } catch { return ''; } };
const date = (s) => { const t = Date.parse(String(s || '').trim()); return Number.isFinite(t) && t > 0 ? new Date(t).toISOString() : null; };

// ---- feed normaliser: RSS 2.0, RSS 1.0 (RDF), Atom 1.0 ----
export function parseFeed(text, feedUrl = '') {
  const doc = parseXml(text), root = els(doc)[0];
  if (!root) throw new Error('not a feed: empty document');
  const kind = root.name === 'rss' ? 'rss' : root.name === 'feed' ? 'atom' : root.name === 'rdf:rdf' ? 'rdf' : null;
  if (!kind) throw new Error(root.name === 'html' ? 'not a feed: the URL returned a web page' : `not a feed: unsupported root <${root.name}>`);
  const ch = kind === 'rss' ? kid(root, 'channel') : root, items = kind === 'atom' ? els(root).filter((k) => k.name === 'entry') : kind === 'rss' ? els(ch).filter((k) => k.name === 'item') : els(root).filter((k) => k.name === 'item');
  if (!ch) throw new Error('not a feed: no channel');
  let site = '';
  if (kind === 'atom') { const ls = els(ch).filter((k) => k.name === 'link'), l = ls.find((x) => !x.attrs.rel || x.attrs.rel === 'alternate'); site = absUrl(l && l.attrs.href, feedUrl); } else site = absUrl(val(ch, 'link'), feedUrl);
  const feed = { title: plain(val(ch, 'title')), siteUrl: site, description: plain(val(ch, 'description', 'subtitle', 'tagline')).slice(0, 300), lang: (plain(val(ch, 'language', 'dc:language')) || (kind === 'atom' && root.attrs['xml:lang']) || '').slice(0, 12), items: [] };
  for (const it of items.slice(0, 500)) {
    let link = '', body = '', summary = '', author = '';
    if (kind === 'atom') {
      const ls = els(it).filter((k) => k.name === 'link'), l = ls.find((x) => !x.attrs.rel || x.attrs.rel === 'alternate') || ls[0]; link = absUrl(l && l.attrs.href, site || feedUrl);
      const c = kid(it, 'content'), s = kid(it, 'summary'), render = (n) => (!n ? '' : n.attrs.type === 'xhtml' ? ser(n) : n.attrs.type === 'text' ? escText(textOf(n)) : textOf(n));
      body = render(c); summary = render(s); author = val(kid(it, 'author'), 'name');
    } else {
      link = absUrl(val(it, 'link') || (/^https?:/i.test(val(it, 'guid')) ? val(it, 'guid') : ''), site || feedUrl);
      body = val(it, 'content:encoded'); summary = val(it, 'description', 'summary'); author = val(it, 'dc:creator', 'author');
    }
    const title = plain(val(it, 'title')) || plain(summary || body).slice(0, 80) || link;
    if (!title && !link) continue;
    const full = body || '', sum = summary || '';
    feed.items.push({
      guid: val(it, 'id', 'guid') || '', title, link, author: plain(author),
      date: date(val(it, 'published', 'pubdate', 'dc:date', 'updated', 'issued', 'created')),
      tags: els(it).filter((k) => k.name === 'category' || k.name === 'dc:subject').map((k) => plain(k.attrs.term || textOf(k))).filter(Boolean).slice(0, 10),
      summary: plain(sum || full).slice(0, 400), html: full || sum, hasFull: !!full && plain(full).length > plain(sum).length + 20 || (!sum && !!full),
    });
  }
  return { kind, ...feed };
}

// ---- URL identity (duplicate detection): http/https and www. are the same subscription; trailing slash, fragment, default ports are ignored ----
export function canonFeedUrl(u) {
  try {
    const x = new URL(String(u).trim()); if (!/^https?:$/.test(x.protocol)) return null;
    let h = x.hostname.toLowerCase().replace(/^www\./, ''), p = x.pathname.replace(/\/+$/, '') || '';
    const port = x.port && !['80', '443'].includes(x.port) ? `:${x.port}` : '';
    const qs = [...x.searchParams].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => `${k}=${v}`).join('&');
    return `${h}${port}${p}${qs ? `?${qs}` : ''}`;
  } catch { return null; }
}
export const idOf = (s, n = 12) => createHash('sha1').update(s).digest('hex').slice(0, n);

// ---- OPML ----
export function parseOpml(text) {
  const doc = parseXml(text), root = els(doc).find((k) => k.name === 'opml'); if (!root) throw new Error('not an OPML file (no <opml> root)');
  const body = kid(root, 'body'); if (!body) throw new Error('OPML has no <body>');
  const out = [], walk = (n, path) => {
    for (const o of els(n).filter((k) => k.name === 'outline')) {
      const a = o.attrs, url = a.xmlurl || a.xmlUrl, title = plain(a.title || a.text || '');
      if (url) out.push({ title, xmlUrl: url.trim(), htmlUrl: a.htmlurl || '', categories: path.length ? [path.join(' / ')] : [] });
      else if (els(o).length) walk(o, [...path, title || 'Untitled']);
      else if ((a.type || '').toLowerCase() === 'rss' || a.htmlurl) out.push({ title, xmlUrl: '', htmlUrl: a.htmlurl || '', categories: path.length ? [path.join(' / ')] : [] }); // malformed: reported as a failure by the importer
    }
  };
  walk(body, []); return out;
}
export function buildOpml(subs) {
  const by = new Map(); for (const s of subs) for (const c of s.categories.length ? s.categories : ['']) (by.get(c) || by.set(c, []).get(c)).push(s);
  const line = (s, ind) => `${ind}<outline type="rss" text="${escAttr(s.title)}" title="${escAttr(s.title)}" xmlUrl="${escAttr(s.xmlUrl)}"${s.htmlUrl ? ` htmlUrl="${escAttr(s.htmlUrl)}"` : ''}/>`;
  const parts = [...by].sort((a, b) => a[0].localeCompare(b[0])).map(([c, l]) => (c ? `    <outline text="${escAttr(c)}" title="${escAttr(c)}">\n${l.map((s) => line(s, '      ')).join('\n')}\n    </outline>` : l.map((s) => line(s, '    ')).join('\n')));
  return `<?xml version="1.0" encoding="UTF-8"?>\n<opml version="1.0">\n  <head><title>Learning Dashboard subscriptions</title><dateCreated>${new Date().toUTCString()}</dateCreated></head>\n  <body>\n${parts.join('\n')}\n  </body>\n</opml>\n`;
}

// ---- HTML sanitizer: allowlist tags/attributes, http(s)/mailto links only, linear scanner (no backtracking regexes), balanced output ----
const OK_TAGS = new Set('p br hr a img ul ol li blockquote pre code em strong b i u s sub sup h1 h2 h3 h4 h5 h6 table thead tbody tfoot tr th td caption figure figcaption span div small del ins mark details summary dl dt dd cite abbr kbd q time'.split(' '));
const VOID = new Set(['br', 'hr', 'img']), DROP_WITH_CONTENT = new Set('script style iframe object embed noscript form svg math template textarea select button head title link meta audio video canvas applet frame frameset'.split(' '));
const safeHref = (v, base) => { const s = v.replace(/[\u0000-\u0020\u007f]+/g, ''); if (/^mailto:/i.test(s)) return s.slice(0, 500); return absUrl(decodeEntities(v).trim(), base); };
const attrsOf = (raw) => { const out = {}; for (const m of raw.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) out[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? ''); return out; };
export function sanitizeHtml(html, base = '', max = 300000) {
  html = String(html || '').slice(0, max * 2); let out = '', i = 0, skip = null; const stack = [];
  while (i < html.length && out.length < max) {
    const lt = html.indexOf('<', i);
    if (lt < 0) { if (!skip) out += escText(decodeEntities(html.slice(i))); break; }
    if (!skip && lt > i) out += escText(decodeEntities(html.slice(i, lt)));
    if (html.startsWith('<!--', lt)) { const e = html.indexOf('-->', lt + 4); i = e < 0 ? html.length : e + 3; continue; }
    if (html[lt + 1] === '!' || html[lt + 1] === '?') { const e = html.indexOf('>', lt); i = e < 0 ? html.length : e + 1; continue; }
    let j = lt + 1, q = null; while (j < html.length) { const c = html[j]; if (q) { if (c === q) q = null; } else if (c === '"' || c === "'") q = c; else if (c === '>') break; j++; }
    if (j >= html.length) { if (!skip) out += escText(html.slice(lt)); break; } // unterminated tag: treat as text
    const inner = html.slice(lt + 1, j), closing = inner[0] === '/', nm = /^\/?([a-zA-Z][\w:-]*)/.exec(inner); i = j + 1; if (!nm) { if (!skip) out += '&lt;'; i = lt + 1; continue; }
    const tag = nm[1].toLowerCase();
    if (skip) { if (closing && tag === skip) skip = null; continue; }
    if (DROP_WITH_CONTENT.has(tag)) { if (!closing && !inner.endsWith('/')) skip = tag; continue; }
    if (!OK_TAGS.has(tag)) continue; // unknown tag: keep its text, drop the tag
    if (closing) { const k = stack.lastIndexOf(tag); if (k >= 0) { while (stack.length > k) out += `</${stack.pop()}>`; } continue; }
    const a = attrsOf(inner.slice(nm[0].length)); let attrs = '';
    if (tag === 'a') { const h = a.href ? safeHref(a.href, base) : ''; if (!h) continue; attrs = ` href="${escAttr(h)}" target="_blank" rel="noopener noreferrer nofollow"`; if (a.title) attrs += ` title="${escAttr(a.title.slice(0, 200))}"`; }
    else if (tag === 'img') {
      const src = absUrl(a.src || a['data-src'] || '', base); if (!src) continue; if ((Number(a.width) <= 1 && a.width !== '') || (Number(a.height) <= 1 && a.height !== '')) continue; // tracking pixel
      attrs = ` src="${escAttr(src)}" alt="${escAttr((a.alt || '').slice(0, 300))}" loading="lazy" referrerpolicy="no-referrer"`;
    } else if ((tag === 'td' || tag === 'th')) { for (const k of ['colspan', 'rowspan']) if (/^\d{1,2}$/.test(a[k] || '')) attrs += ` ${k}="${a[k]}"`; }
    else if (tag === 'time' && a.datetime) attrs = ` datetime="${escAttr(a.datetime.slice(0, 40))}"`;
    out += `<${tag}${attrs}>`; if (!VOID.has(tag)) stack.push(tag);
  }
  while (stack.length) out += `</${stack.pop()}>`;
  return out;
}
