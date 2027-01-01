import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createApp, loadTracks } from '../src/server.mjs';
import { buildQaTrack } from '../scripts/build-qa-track.mjs';

const base = mkdtempSync(join(tmpdir(), 'learn-'));
mkdirSync(join(base, 'egm', 'lessons'), { recursive: true });
writeFileSync(join(base, 'egm', 'MISSION.md'), '# Mission: Demo\n');
writeFileSync(join(base, 'egm', 'lessons', '0001-a.html'), '<title>Lesson A</title>');

test('loadTracks reads mission title and lessons', () => {
  const [t] = loadTracks(base);
  assert.equal(t.title, 'Demo'); assert.equal(t.lessons[0].title, 'Lesson A');
});
test('serves api, static files, blocks traversal', async () => {
  const s = createApp(base).listen(0); const port = s.address().port, get = (p) => fetch(`http://127.0.0.1:${port}${p}`);
  try {
    assert.equal((await get('/api/tracks')).status, 200);
    assert.equal((await get('/')).status, 200);
    assert.equal((await get('/api/file/egm/lessons/0001-a.html')).status, 200);
    assert.equal((await get('/api/file/egm/lessons/nope.html')).status, 404);
    assert.equal((await get('/..%2fpackage.json')).status, 404);
  } finally { s.close(); }
});

test('code viewer serves allowed files, blocks traversal, dotfiles and unknown roots', async () => {
  const code = mkdtempSync(join(tmpdir(), 'code-')); mkdirSync(join(code, 'server')); mkdirSync(join(code, 'node_modules'));
  writeFileSync(join(code, 'server', 'a.js'), 'const x = "<b>";\nline2'); writeFileSync(join(code, '.env'), 'SECRET=1'); writeFileSync(join(code, 'node_modules', 'm.js'), 'x');
  const s = createApp(base, { codeRoots: { qa: code } }).listen(0), get = (p) => fetch(`http://127.0.0.1:${s.address().port}${p}`);
  try {
    const ok = await get('/code/qa/server/a.js'), html = await ok.text();
    assert.equal(ok.status, 200); assert.match(html, /id="L2"/); assert.ok(!html.includes('<b>"'), 'source is escaped');
    for (const p of ['/code/qa/.env', '/code/qa/node_modules/m.js', '/code/qa/..%2f..%2fetc/passwd', '/code/qa/server', '/code/other/server/a.js', '/code/qa/missing.js']) assert.equal((await get(p)).status, 404, p);
  } finally { s.close(); }
});
const QA_SRC = process.env.QA_PORTAL_SRC || join(homedir(), 'Documents/repos/chartswapDocs/agents/qa-dashboard-learning-resources.html');
test('QA track builds from the portal source: 21 lessons + library, code links point at the viewer', { skip: !existsSync(QA_SRC) && 'source portal not present' }, () => {
  const out = join(mkdtempSync(join(tmpdir(), 'qa-')), 'qa-dashboard'); mkdirSync(join(out, 'lessons'), { recursive: true });
  assert.equal(buildQaTrack(QA_SRC, out).lessons, 22);
  const [t] = loadTracks(join(out, '..')); assert.equal(t.title, 'QA Dashboard'); assert.equal(t.lessons.length, 22);
  assert.ok(readdirSync(join(out, 'lessons')).includes('qa-portal.js'));
  assert.deepEqual(t.groups.map((g) => g[0]), ['Start', 'Understand', 'Run and find', 'Practice', 'Create QA tests', 'Review', 'Resource library']);
  assert.equal(t.groups.flatMap((g) => g[1]).length, 22); assert.equal(t.embed, true);
  assert.ok(!/href="(\.\.\/)+qa-dashboard\//.test(t.lessons.map((l) => l.file).join()));
});
