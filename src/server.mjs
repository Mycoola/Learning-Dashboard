// Learning Dashboard: zero-dependency server. Reads tracks from LEARNING_DIR (default ~/learning); each track is a folder with MISSION.md,
// optional lessons/*.html and learning-records/*.md. Progress lives in the browser (localStorage), nothing is written to disk.
import { createServer } from 'node:http';
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.md': 'text/markdown; charset=utf-8', '.json': 'application/json' };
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
    return { id, title: (titleOf(mission, '.md') || id).replace(/^Mission:\s*/i, ''), mission, lessons: list(join(base, id, 'lessons'), ['.html']), records: list(join(base, id, 'learning-records'), ['.md']) };
  });
}

export function createApp(base) {
  return createServer((req, res) => {
    const send = (code, body, type = 'application/json', extra = {}) => { res.writeHead(code, { 'content-type': type, 'x-content-type-options': 'nosniff', ...extra }); res.end(body); };
    const url = new URL(req.url, 'http://x');
    if (req.method !== 'GET') return send(405, '{"error":"method not allowed"}');
    if (url.pathname === '/api/tracks') return send(200, JSON.stringify(loadTracks(base)));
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
  const port = Number(process.env.PORT || 4178), base = process.env.LEARNING_DIR || join(homedir(), 'learning');
  createApp(base).listen(port, '127.0.0.1', () => console.log(`Learning Dashboard on http://127.0.0.1:${port} (content: ${base})`));
}
