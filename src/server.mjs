// Learning Dashboard: zero-dependency server. Reads tracks from LEARNING_DIR (default ~/learning); each track is a folder with MISSION.md,
// optional lessons/*.html and learning-records/*.md. Lesson progress is stored by the server in learning/progress/lessons.json (browser localStorage is only a cache). Lesson code references open in the read-only /code/<root>/<path> viewer (roots from env).
import { createServer } from 'node:http';
import { readdirSync, readFileSync, existsSync, statSync, realpathSync } from 'node:fs';
import { join, extname, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createCareer } from './career.mjs';
import { createLibrary } from './library.mjs';
import { createProgress } from './progress.mjs';
import { createFeeds } from './feeds.mjs';
import { createManager } from './manager.mjs';

const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.md': 'text/markdown; charset=utf-8', '.json': 'application/json', '.mjs': 'text/javascript' };
const LESSON_THEME = { dark: '<style>:root{color-scheme:dark;--ink:#fff;--bg:#1a1a19;--line:#302f2d;--accent:#3987e5}</style>', light: '<style>:root{color-scheme:light;--ink:#0b0b0b;--bg:#fcfcfb;--line:#e1e0d9;--accent:#1f65b8}</style>' };
const SAFE = /^[\w.-]+$/;

const titleOf = (text, ext) => {
  const m = ext === '.html' ? text.match(/<title[^>]*>([^<]+)<\/title>/i) || text.match(/<h1[^>]*>([^<]+)<\/h1>/i) : text.match(/^#\s+(.+)$/m);
  return m ? m[1].trim() : null;
};
const list = (dir, exts) => (existsSync(dir) ? readdirSync(dir).filter((f) => exts.includes(extname(f)) && SAFE.test(f)).sort().map((file) => ({ file, title: titleOf(readFileSync(join(dir, file), 'utf8'), extname(file)) || file })) : []);

export function loadTracks(base) {
  if (!existsSync(base)) return [];
  return readdirSync(base).filter((d) => SAFE.test(d) && statSync(join(base, d)).isDirectory() && existsSync(join(base, d, 'MISSION.md'))).sort().map((id) => {
    const mission = readFileSync(join(base, id, 'MISSION.md'), 'utf8');
    const extra = {}; // optional GROUPS.json: [[groupName, [lessonFile, ...]], ...] keeps an authored learning path; lessons/qa-shim.js marks an interactive (embed) track
    try { extra.groups = JSON.parse(readFileSync(join(base, id, 'GROUPS.json'), 'utf8')); } catch { /* flat list */ }
    if (existsSync(join(base, id, 'lessons', 'qa-shim.js'))) extra.embed = true;
    return { id, title: (titleOf(mission, '.md') || id).replace(/^Mission:\s*/i, ''), mission, lessons: list(join(base, id, 'lessons'), ['.html']), records: list(join(base, id, 'learning-records'), ['.md']), ...extra };
  });
}

// Read-only code viewer for lesson code references: /code/<root>/<path>#L<line>. Roots come from env (QA_DASHBOARD_DIR), never from the URL.
const BLOCKED = /(^|\/)(\.git|node_modules|\.env(?!\.(?:example|sample)(?:\/|$))[^/]*|[^/]*\.(pem|key|p12)|[^/]*(secret|credential)[^/]*)(\/|$)/i;
const codePage = (name, text) => `<!doctype html><meta charset="utf-8"><title>${name}</title><style>body{margin:0;font:13px/1.5 ui-monospace,Menlo,monospace;background:#fcfcfb;color:#0b0b0b}@media(prefers-color-scheme:dark){body{background:#1a1a19;color:#fff}}h1{font:600 14px system-ui;margin:0;padding:10px 16px;border-bottom:1px solid #8884;position:sticky;top:0;background:inherit}pre{margin:0;padding:8px 0}pre span{display:block;padding:0 16px 0 64px;position:relative;white-space:pre-wrap}pre span::before{content:attr(data-n);position:absolute;left:0;width:48px;text-align:right;opacity:.5}pre span:target{background:#3987e54d}</style><h1>${name}</h1><pre>${text.split('\n').map((l, i) => `<span id="L${i + 1}" data-n="${i + 1}">${l.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])) || ' '}</span>`).join('')}</pre>`;

export function createApp(base, { codeRoots = {}, career = null, library = null, progress = null, feeds = null, trustedOrigins = [], manager = null } = {}) {
  return createServer((req, res) => {
    const send = (code, body, type = 'application/json', extra = {}) => { res.writeHead(code, { 'content-type': type, 'x-content-type-options': 'nosniff', ...extra }); res.end(body); };
    const url = new URL(req.url, 'http://x');
    if (manager && url.pathname === '/api/health' && req.method === 'GET') return send(200, JSON.stringify(manager.health()), 'application/json', { 'cache-control': 'no-store' });
    if (manager && url.pathname === '/api/manager/restart') { // restarts THIS server via ~/.dashboard-manager (dashctl); loopback + same-origin + custom header only
      if (req.method !== 'POST') return send(405, '{"error":"method not allowed"}');
      const bad = manager.check({ host: req.headers.host, origin: req.headers.origin, header: req.headers['x-requested-with'], secFetchSite: req.headers['sec-fetch-site'], remote: req.socket.remoteAddress });
      if (bad) return send(403, JSON.stringify({ error: bad }));
      try { return send(202, JSON.stringify(manager.trigger())); } catch (e) { return send(e.status || 500, JSON.stringify({ error: e.message })); }
    }
    if (career && url.pathname.startsWith('/api/career/')) { // career integration: JSON API; writes only from this app's own pages or the trusted Jobs origin (no cross-site posts)
      const origin = req.headers.origin, self = `http://${req.headers.host}`;
      if (req.method !== 'GET' && origin && origin !== self && !trustedOrigins.includes(origin)) return send(403, '{"error":"forbidden origin"}');
      const body = () => new Promise((ok, no) => { let b = ''; req.on('data', (c) => { b += c; if (b.length > 2e6) { no(new Error('body too large')); req.destroy(); } }); req.on('end', () => { try { ok(JSON.parse(b || '{}')); } catch { no(new Error('invalid JSON')); } }); });
      career.handle(req, res, url, send, body).catch((e) => send(500, JSON.stringify({ error: e.message })));
      return;
    }
    const local = (library && url.pathname.startsWith('/api/library') && library) || (progress && url.pathname.startsWith('/api/progress/') && progress) || (feeds && url.pathname.startsWith('/api/feeds') && feeds); // durable stores; writes only from this app's own pages
    if (local) {
      const origin = req.headers.origin;
      if (req.method !== 'GET' && (origin ? origin !== `http://${req.headers.host}` : req.headers['sec-fetch-site'] === 'cross-site')) return send(403, '{"error":"forbidden origin"}');
      const body = () => new Promise((ok, no) => { let b = ''; req.on('data', (c) => { b += c; if (b.length > 2e6) { no(Object.assign(new Error('body too large'), { code: 413 })); req.destroy(); } }); req.on('end', () => { try { ok(JSON.parse(b || '{}')); } catch { no(Object.assign(new Error('invalid JSON'), { code: 400 })); } }); });
      body.raw = (max) => new Promise((ok, no) => { const parts = []; let n = 0; req.on('data', (c) => { n += c.length; if (n > max) { no(Object.assign(new Error(`file is too large (${Math.round(max / 1048576)} MB max)`), { code: 413 })); req.destroy(); } else parts.push(c); }); req.on('end', () => ok(Buffer.concat(parts))); req.on('error', no); });
      local.handle(req, res, url, send, body).catch((e) => send(e.code || 400, JSON.stringify({ error: e.message })));
      return;
    }
    if (req.method !== 'GET') return send(405, '{"error":"method not allowed"}');
    if (url.pathname === '/api/tracks') return send(200, JSON.stringify(loadTracks(base)));
    const lf = library && url.pathname.match(/^\/library\/file\/([\w-]+)$/); // private local copy, opened read-only in the browser's viewer
    if (lf) { const f = library.file(lf[1]); if (!f) return send(404, '{"error":"not available locally"}'); return send(200, readFileSync(f.path), f.type, { 'content-disposition': 'inline', 'cache-control': 'no-store' }); }
    const c = url.pathname.match(/^\/code\/([\w-]+)\/(.+)$/);
    if (c) {
      let rel, root = codeRoots[c[1]], p;
      try { rel = decodeURIComponent(c[2]); root = root && realpathSync(root); p = root && realpathSync(join(root, rel)); } catch { /* missing root or file */ }
      if (!p || rel.includes('\0') || !p.startsWith(root + sep) || BLOCKED.test(rel) || BLOCKED.test(p.slice(root.length)) || !statSync(p).isFile() || statSync(p).size > 5e6) return send(404, '{"error":"not found"}');
      return send(200, codePage(rel.replace(/[<&]/g, ''), readFileSync(p, 'utf8')), 'text/html; charset=utf-8', { 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" });
    }
    const f = url.pathname.match(/^\/api\/file\/([\w.-]+)\/(lessons|learning-records)\/([\w.-]+)$/);
    if (f) {
      const p = join(base, f[1], f[2], f[3]);
      if (!p.startsWith(resolve(base) + sep) || !existsSync(p)) return send(404, '{"error":"not found"}');
      const body = extname(p) === '.html' ? readFileSync(p, 'utf8').replace(/<\/head>|(?=<body)/i, `<link rel="stylesheet" href="/lesson.css">${LESSON_THEME[url.searchParams.get('t')] || ''}$&`) : readFileSync(p); // family look for lessons
      return send(200, body, TYPES[extname(p)] || 'text/plain', { 'content-security-policy': 'sandbox allow-scripts' });
    }
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const p = resolve(ROOT, 'public', rel);
    if (!p.startsWith(join(ROOT, 'public') + sep) || !existsSync(p) || !statSync(p).isFile()) return send(404, '{"error":"not found"}');
    send(200, readFileSync(p), TYPES[extname(p)] || 'application/octet-stream');
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const jobsUrl = process.env.JOBS_URL || 'http://127.0.0.1:8787', port = Number(process.env.PORT || 4178), base = process.env.LEARNING_DIR || join(homedir(), 'learning'), libDir = process.env.LEARNING_LIBRARY_DIR || join(ROOT, 'learning');
  const feeds = createFeeds({ dir: libDir, getTracks: () => loadTracks(base), autoSync: process.env.FEEDS_SYNC !== '0', intervalMs: Number(process.env.FEEDS_INTERVAL_MIN || 30) * 60e3 }); feeds.start();
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { feeds.stop(); process.exit(0); }); process.on('exit', () => feeds.flush());
  createApp(base, { manager: createManager({ id: 'learning', port }), library: createLibrary({ dir: libDir }), progress: createProgress({ dir: libDir }), feeds, career: createCareer({ stateDir: process.env.LEARNING_STATE_DIR || join(homedir(), '.learning-dashboard'), skillMapPath: join(ROOT, 'config', 'skill-map.json'), jobsUrl, getTracks: () => loadTracks(base) }), trustedOrigins: [jobsUrl], codeRoots: { 'qa-dashboard': process.env.QA_DASHBOARD_DIR || join(homedir(), 'Documents/repos/qa-dashboard') } }).listen(port, '127.0.0.1', () => console.log(`Learning Dashboard on http://127.0.0.1:${port} (content: ${base})`));
}
