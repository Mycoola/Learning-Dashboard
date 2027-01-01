// Builds the "qa-dashboard" learning track from the single-file QA Dashboard learning portal (read-only source).
// Usage: node scripts/build-qa-track.mjs [source.html] [outDir]   (defaults: $QA_PORTAL_SRC, $LEARNING_DIR/qa-dashboard)
// Output (same layout as every other track): MISSION.md + lessons/NN-<id>.html (one per portal lesson, plus the resource library)
// and three shared lesson assets: qa-portal.css, qa-portal.js, qa-library.js, qa-shim.js. Re-running overwrites generated files only.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CODE_BASE = '/code/qa-dashboard/';

const once = (src, from, to) => { // exact, single replacement: fail loudly if the source portal changed shape
  const n = src.split(from).length - 1;
  if (n !== 1) throw new Error(`build-qa-track: expected 1 match, found ${n} for: ${from.slice(0, 70)}`);
  return src.replace(from, () => to);
};
const between = (s, a, b, from = 0) => { const i = s.indexOf(a, from); if (i < 0) throw new Error(`marker not found: ${a}`); const j = s.indexOf(b, i + a.length); if (j < 0) throw new Error(`marker not found: ${b}`); return [s.slice(i + a.length, j), j]; };
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function buildQaTrack(srcPath, outDir) {
  const html = readFileSync(srcPath, 'utf8');
  const [css] = between(html, '<style>', '</style>');
  const [pdataRaw] = between(html, '<script id="pdata" type="application/json">', '</script>');
  const PD = JSON.parse(pdataRaw);
  const [meta] = between(html, '<div class="pmeta" id="pmeta">', '</div>');
  const [pprog] = between(html, '<main id="pmain">', '<section class="ps"');
  const [portalJs] = between(html, '<script>(function () {', '})();\n</script>');
  const libStart = html.indexOf('<div id="lib" hidden>'), libJsAt = html.indexOf('<script>\nconst tabs=');
  const [libJs] = between(html, '<script>\nconst tabs=', '</script></body>', libJsAt - 1);
  const libHtml = html.slice(libStart, html.indexOf('<script id="pdata"')).replace('<div id="lib" hidden>', '<div id="lib">').trimEnd();

  // sections: <section class="ps" id="p-ID" data-title="..."> ... </section>
  const sections = {};
  for (const m of html.slice(0, libStart).matchAll(/<section class="ps" id="p-([\w-]+)" data-title="([^"]*)"[\s\S]*?\n(?=<section class="ps"|<\/main><\/div>)/g)) sections[m[1]] = { title: m[2], html: m[0].trimEnd() };
  const ids = PD.order;
  for (const id of ids) if (!sections[id]) throw new Error(`section not found: ${id}`);
  if (Object.keys(sections).length !== ids.length) throw new Error('section count differs from PD.order');

  // ---- shared portal script: same code, adapted to one-lesson-per-page + parent bridge
  let js = portalJs;
  js = once(js, "const PD = JSON.parse(document.getElementById('pdata').textContent);", `const PD = ${JSON.stringify(PD)};`);
  js = once(js, 'const REL = PD.rel;', `const REL = '${CODE_BASE}';`);
  js = once(js, 'href="${REL}${esc(r.p)}" target="_blank"', 'href="${REL}${esc(r.p)}#L${r.l}" target="_blank"');
  js = once(js, "const $ = (s, c) => (c || document).querySelector(s),", "const $ = (s, c) => (c || document).querySelector(s) || document.createElement('input') /* element lives on another lesson page: inert stand-in */,");
  js = once(js, " else if (matchMedia('(prefers-color-scheme: dark)').matches) root.dataset.theme = 'dark';", '');
  js = once(js, "if (!document.getElementById('p-' + id)) id = 'start';", "if (!document.getElementById('p-' + id)) { window.__qaGo(id); return; }");
  js = once(js, "  if (push !== false && location.hash !== '#s-' + id) history.pushState(null, '', '#s-' + id);\n", '');
  js = once(js, "addEventListener('popstate', () => { const m = location.hash.match(/^#s-([\\w-]+)/); if (m) show(m[1], false); });\n", '');
  js = once(js, "const hm = location.hash.match(/^#s-([\\w-]+)/); show(hm ? hm[1] : 'start', false); if (m === 'lib' && !hm) mode('lib');", 'show(window.__QA_SECTION__, false);');
  writeFileSync(join(outDir, 'lessons', 'qa-portal.js'), `(function () {${js}})();\n`);

  let lib = 'const tabs=' + libJs; // `between` dropped the marker text
  lib = once(lib, "if('showSaveFilePicker' in window&&window.indexedDB){", 'if(false){ /* file linking needs a top-level page; progress lives in the dashboard instead */');
  writeFileSync(join(outDir, 'lessons', 'qa-library.js'), lib);

  writeFileSync(join(outDir, 'lessons', 'qa-portal.css'), css + `
/* --- Learning Dashboard embedding overrides (lesson.css is injected after this file, so win on specificity/!important) --- */
html body{max-width:none!important;padding:0!important;margin:0!important;font-size:18px!important;line-height:1.55!important;background:transparent!important}
html body.lib{max-width:1000px!important;padding:12px!important;background:var(--p-bg)!important}
html[data-theme=dark] body.lib{color:var(--p-fg)!important}
#portal{display:block!important;margin:0!important;padding:12px}
.ps{margin:0}
#exp,#rst,#lnk{display:none!important} /* library export/reset/file-link need a top-level page; the track page offers Export/Reset */
.pmeta{margin:0 0 12px}
`);
  writeFileSync(join(outDir, 'lessons', 'qa-shim.js'), readFileSync(join(HERE, 'qa-shim.js'), 'utf8'));

  // ---- lessons
  const page = (title, bodyClass, body, lessonKey, script) => `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><link rel="stylesheet" href="qa-portal.css"></head><body class="${bodyClass}">\n${body}\n<script>window.__QA_SECTION__=${JSON.stringify(lessonKey)};window.__QA_SCRIPT__=${JSON.stringify(script)}</script><script src="qa-shim.js"></script></body></html>\n`;
  const files = [];
  ids.forEach((id, i) => {
    const file = `${String(i + 1).padStart(2, '0')}-${id}.html`, sec = sections[id];
    const note = id === 'start' ? `<div class="pmeta">${meta.replace(/\.\.\/\.\.\/qa-dashboard\//g, CODE_BASE)}</div>` : '';
    writeFileSync(join(outDir, 'lessons', file), page(sec.title, 'portal-on', `${note}<div id="portal"><main id="pmain">${pprog}${sec.html.replace('class="ps"', 'class="ps on"')}</main></div>`, id, 'qa-portal.js'));
    files.push(file);
  });
  const libFile = `${String(ids.length + 1).padStart(2, '0')}-resources.html`;
  writeFileSync(join(outDir, 'lessons', libFile), page('Resource library: articles, videos, courses', 'lib', libHtml, 'resources', 'qa-library.js'));
  files.push(libFile);

  const lessonOf = (id) => files[ids.indexOf(id)];
  writeFileSync(join(outDir, 'GROUPS.json'), JSON.stringify([...PD.groups.map(([n, g]) => [n, g.map(lessonOf)]), ['Resource library', [libFile]]]));
  const hrefFix = (h) => h.replace(/href="(?:\.\.\/)+qa-dashboard\/([^"]*)"/g, `href="${CODE_BASE}$1"`); // static code links -> /code viewer
  for (const f of files) { const p = join(outDir, 'lessons', f); writeFileSync(p, hrefFix(readFileSync(p, 'utf8'))); }

  writeFileSync(join(outDir, 'MISSION.md'), `# Mission: QA Dashboard

## Why
Understand how the ChartSwap QA Dashboard is built, routed, run and extended, and how its tests are created, so you can find the code for any feature, debug it and make safe changes.

## Success looks like
- Explain the architecture (browser UI, Node server, runner, reporter) and trace a real feature end to end.
- Find the code for any dashboard feature, and read it step by step (variables, async, error handling, tests).
- Run and debug the dashboard locally, then add or change a small feature.
- Explain where test cases come from, whether AI is required, and create and validate a first QA test.

## How this track works
- ${ids.length} lessons plus a resource library, generated from \`qa-dashboard-learning-resources.html\` (run \`npm run build:qa\`).
- Code references (\`path:line\`) open in the dashboard's read-only code viewer at the inspected revision; the copy buttons copy the path.
- Progress: tick each lesson complete here; quiz answers, checklists and library ticks are saved per browser.

## Out of scope
- Changing the QA Dashboard itself.
`);
  return { lessons: files.length, files };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const src = resolve(process.argv[2] || process.env.QA_PORTAL_SRC || join(homedir(), 'Documents/repos/chartswapDocs/agents/qa-dashboard-learning-resources.html'));
  const out = resolve(process.argv[3] || join(process.env.LEARNING_DIR || join(homedir(), 'learning'), 'qa-dashboard'));
  mkdirSync(join(out, 'lessons'), { recursive: true });
  const r = buildQaTrack(src, out);
  console.log(`Built ${r.lessons} lessons from ${src} into ${out}`);
}
