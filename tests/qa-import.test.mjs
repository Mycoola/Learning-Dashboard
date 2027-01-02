// Progress import on the QA track page: merge-only, accepts the old portal export and the dashboard's own export, rejects anything else.
// Same prerequisites as qa-track-ui.test.mjs (source portal, qa-dashboard checkout, Playwright from jobs-dashboard); skipped when missing.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { createProgress } from '../src/progress.mjs';
import { createApp } from '../src/server.mjs';
import { buildQaTrack } from '../scripts/build-qa-track.mjs';

const SRC = process.env.QA_PORTAL_SRC || join(homedir(), 'Documents/repos/chartswapDocs/agents/qa-dashboard-learning-resources.html');
const QA = process.env.QA_DASHBOARD_DIR || join(homedir(), 'Documents/repos/qa-dashboard');
const PW = process.env.PLAYWRIGHT_MODULE || join(homedir(), 'Documents/repos/jobs-dashboard/node_modules/playwright-core/index.mjs');
const skip = [[SRC, 'source portal'], [QA, 'qa-dashboard checkout'], [PW, 'playwright']].find(([p]) => !existsSync(p))?.[1];

test('importing progress merges into existing progress and never overwrites it', { skip: skip && `missing ${skip}`, timeout: 120000 }, async () => {
  const { chromium } = await import(PW);
  const content = mkdtempSync(join(tmpdir(), 'qa-i-')); mkdirSync(join(content, 'qa-dashboard', 'lessons'), { recursive: true });
  buildQaTrack(SRC, join(content, 'qa-dashboard'));
  const srv = createApp(content, { codeRoots: { 'qa-dashboard': QA }, progress: createProgress({ dir: mkdtempSync(join(tmpdir(), 'qa-p-')) }) }).listen(0), base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await chromium.launch();
  after(async () => { await browser.close(); srv.closeAllConnections(); srv.close(); });
  const page = await (await browser.newContext()).newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));

  // existing state: roadmap check "a" (true), quiz q1 answered, best 2, one lesson ticked on the dashboard, another track's progress
  const existing = { sec: { roadmap: 1 }, ck: { a: true, b: false }, quiz: { q1: 'mine' }, best: 2 };
  await page.goto(`${base}/#overview`);
  await page.evaluate((p) => {
    localStorage.setItem('learning-embed:qa-dashboard', JSON.stringify({ 'qaPortal.v1': JSON.stringify(p), 'lib.keep': 'x' }));
    localStorage.setItem('learning-progress', JSON.stringify(['qa-dashboard/02-roadmap.html', 'egm/01-anything.html']));
  }, existing);
  await page.goto(`${base}/#track/qa-dashboard`); await page.reload(); await page.locator('button', { hasText: 'Import progress' }).waitFor();

  const pick = async (name, body) => {
    const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.locator('button', { hasText: 'Import progress' }).click()]);
    await fc.setFiles({ name, mimeType: 'application/json', buffer: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)) });
  };
  const state = () => page.evaluate(() => { const s = JSON.parse(localStorage.getItem('learning-embed:qa-dashboard')); return { p: JSON.parse(s['qaPortal.v1']), s, done: JSON.parse(localStorage.getItem('learning-progress')) }; });

  // 1) legacy portal export
  await pick('portal-progress.json', { app: 'qa-dashboard-portal', version: 1, progress: { sec: { start: 1, quiz: 1 }, ck: { a: false, b: true, c: true }, quiz: { q1: 'legacy', q2: 'legacy2' }, best: 5 } });
  await page.locator('#toast:not([hidden])').waitFor();
  let r = await state();
  assert.deepEqual(Object.keys(r.p.sec).sort(), ['quiz', 'roadmap', 'start'], 'section flags are unioned');
  assert.deepEqual(r.p.ck, { a: true, b: true, c: true }, 'a checked item stays checked; new ticks are added');
  assert.deepEqual(r.p.quiz, { q1: 'mine', q2: 'legacy2' }, 'existing answers win, missing ones are added');
  assert.equal(r.p.best, 5); assert.equal(r.s['lib.keep'], 'x');
  for (const f of ['qa-dashboard/01-start.html', 'qa-dashboard/02-roadmap.html', 'qa-dashboard/20-quiz.html', 'egm/01-anything.html']) assert.ok(r.done.includes(f), `${f} stays/gets completed`);

  // 2) dashboard's own export for this track: adds missing library keys only
  await pick('qa-dashboard-progress.json', { app: 'learning-dashboard', track: 'qa-dashboard', lessonState: { 'lib.keep': 'OVERWRITE', 'lib.new': 'y', 'qaPortal.v1': JSON.stringify({ sec: { glossary: 1 }, ck: {}, quiz: {}, best: 1 }) } });
  await page.waitForTimeout(150); r = await state();
  assert.equal(r.s['lib.keep'], 'x', 'existing key not overwritten'); assert.equal(r.s['lib.new'], 'y');
  assert.ok(r.p.sec.glossary && r.p.best === 5);

  // 3) wrong track / not JSON: rejected, state untouched
  const before = JSON.stringify(await state());
  await pick('x.json', { app: 'learning-dashboard', track: 'egm', lessonState: {} }); await page.waitForTimeout(150);
  assert.match(await page.locator('#toast').innerText(), /Unrecognised/);
  await pick('y.json', 'not json{'); await page.waitForTimeout(150);
  assert.match(await page.locator('#toast').innerText(), /Not a JSON/);
  assert.equal(JSON.stringify(await state()), before);
  assert.deepEqual(errors, []);
});
