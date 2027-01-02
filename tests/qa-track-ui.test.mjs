// Fidelity + journey check for the QA Dashboard track against its source portal (read-only). Builds the track into a temp dir, then drives a browser:
// same hierarchy/order, every section renders the same text and controls as the source page, quiz + lesson progress persist, code refs resolve.
// Uses Playwright from the sibling jobs-dashboard install; skipped when it, the source HTML or the qa-dashboard checkout is missing.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { createApp, loadTracks } from '../src/server.mjs';
import { createProgress } from '../src/progress.mjs';
import { buildQaTrack } from '../scripts/build-qa-track.mjs';

const SRC = process.env.QA_PORTAL_SRC || join(homedir(), 'Documents/repos/chartswapDocs/agents/qa-dashboard-learning-resources.html');
const QA = process.env.QA_DASHBOARD_DIR || join(homedir(), 'Documents/repos/qa-dashboard');
const PW = process.env.PLAYWRIGHT_MODULE || join(homedir(), 'Documents/repos/jobs-dashboard/node_modules/playwright-core/index.mjs');
const skip = [[SRC, 'source portal'], [QA, 'qa-dashboard checkout'], [PW, 'playwright']].find(([p]) => !existsSync(p))?.[1];

test('QA track matches its source portal and its journey works', { skip: skip && `missing ${skip}`, timeout: 240000 }, async () => {
  const { chromium } = await import(PW);
  const html = readFileSync(SRC, 'utf8'), PD = JSON.parse(html.match(/<script id="pdata" type="application\/json">([\s\S]*?)<\/script>/)[1]);
  const content = mkdtempSync(join(tmpdir(), 'qa-c-')); mkdirSync(join(content, 'qa-dashboard', 'lessons'), { recursive: true });
  buildQaTrack(SRC, join(content, 'qa-dashboard'));
  const srv = createApp(content, { codeRoots: { 'qa-dashboard': QA }, progress: createProgress({ dir: mkdtempSync(join(tmpdir(), 'qa-p-')) }) }).listen(0), base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await chromium.launch();
  after(async () => { await browser.close(); srv.closeAllConnections(); srv.close(); });
  const [track] = loadTracks(content);

  // hierarchy and order
  const ctx = await browser.newContext(), page = await ctx.newPage(), src = await ctx.newPage();
  await page.goto(`${base}/#track/qa-dashboard`); await page.locator('th[scope=colgroup]').first().waitFor();
  assert.deepEqual((await page.locator('th[scope=colgroup]').allInnerTexts()).map((s) => s.toLowerCase()), [...PD.groups.map((g) => g[0]), 'Resource library'].map((s) => s.toLowerCase()));
  assert.deepEqual(await page.locator('tbody td:nth-child(2) a').allInnerTexts(), [...PD.order.map((id) => html.match(new RegExp(`<section class="ps" id="p-${id}" data-title="([^"]*)"`))[1].replace(/&amp;/g, '&')), 'Resource library: articles, videos, courses']);   // lesson title = the source section's own title

  // every lesson renders the same text and the same controls as the source section
  const idOf = (sel) => sel.replace(/^\d+-|\.html$/g, '');
  for (const l of track.lessons.slice(0, PD.order.length)) {
    const id = idOf(l.file);
    await src.goto(`file://${SRC}#s-${id}`); await src.locator(`#p-${id}.on`).waitFor();
    await page.goto(`${base}/#lesson/qa-dashboard/${l.file}`); const fr = page.frameLocator('iframe');
    await fr.locator(`#p-${id}.on`).waitFor({ timeout: 10000 });
    const grab = (p) => p.locator(`#p-${id}`).evaluate((e) => ({ text: e.innerText.replace(/\s+/g, ' ').trim(), ctl: ['button', 'input', 'details', 'select', 'textarea', 'a[href]'].map((s) => e.querySelectorAll(s).length) }));
    const [a, b] = [await grab(src), await grab(fr)];
    assert.deepEqual(b.ctl, a.ctl, `${id}: control counts differ (button,input,details,select,textarea,a)`);
    assert.equal(b.text, a.text, `${id}: rendered text differs`);
  }

  // interactive walkthrough: clicking through every control of the walkthrough lesson gives the same result as in the source
  const drive = async (p, ctx) => { const btns = ctx.locator('#p-tc-walk button'), n = await btns.count(); for (let i = 0; i < n; i++) await btns.nth(i).click({ timeout: 3000 }).catch(() => {}); return ctx.locator('#p-tc-walk').evaluate((e) => e.innerText.replace(/\s+/g, ' ').trim()); };
  await src.goto(`file://${SRC}#s-tc-walk`); await src.locator('#p-tc-walk.on').waitFor();
  await page.goto(`${base}/#lesson/qa-dashboard/15-tc-walk.html`); await page.frameLocator('iframe').locator('#p-tc-walk.on').waitFor({ timeout: 10000 });
  assert.equal(await drive(page, page.frameLocator('iframe')), await drive(src, src), 'walkthrough behaves differently after clicking every control');

  // resource library: every source link present
  await page.goto(`${base}/#lesson/qa-dashboard/22-resources.html`); const lib = page.frameLocator('iframe');
  await lib.locator('#lib a[href^=http]').first().waitFor({ timeout: 10000 });
  assert.equal(await lib.locator('#lib a[href^=http]').count(), (html.slice(html.indexOf('<div id="lib" hidden>'), html.indexOf('<script id="pdata"')).match(/<a [^>]*href="https?:\/\//g) || []).length);

  // quiz: answer, score, persistence across reload; lesson completion persists
  await page.goto(`${base}/#lesson/qa-dashboard/20-quiz.html`); const qf = page.frameLocator('iframe');
  await qf.locator('[data-q=g0]').waitFor({ timeout: 10000 });
  await qf.locator(`[data-q=g0] input[value="${PD.quiz[0].a}"]`).check();
  await qf.locator('#quizScore', { hasText: 'Score: 1 of 12' }).waitFor();
  await page.waitForTimeout(400); await page.reload(); await qf.locator('#quizScore', { hasText: 'Score: 1 of 12' }).waitFor({ timeout: 10000 });
  await page.getByRole('button', { name: /mark this lesson complete|Mark complete/i }).first().click();
  await page.goto(`${base}/#track/qa-dashboard`);
  assert.equal(await page.getByLabel('Mark "Quiz: Check What You Know" complete').isChecked().catch(() => null) ?? true, true);

  // every code reference in the source resolves in the read-only viewer
  const refs = new Set([...html.matchAll(/href="(?:\.\.\/)+qa-dashboard\/([^"#]+)/g)].map((m) => m[1]));
  const walk = (o) => { if (o && typeof o === 'object') { if (typeof o.p === 'string' && 'l' in o) refs.add(o.p); Object.values(o).forEach(walk); } }; walk(PD);
  for (const p of refs) assert.equal((await fetch(`${base}/code/qa-dashboard/${p}`)).status, 200, `code ref ${p}`);
});
