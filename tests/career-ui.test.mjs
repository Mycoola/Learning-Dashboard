// Browser check of the Career view. Uses Playwright from the sibling jobs-dashboard install (no new dependency here); skipped if it is not available.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { createApp, loadTracks } from '../src/server.mjs';
import { createCareer } from '../src/career.mjs';

const PW = process.env.PLAYWRIGHT_MODULE || join(homedir(), 'Documents/repos/jobs-dashboard/node_modules/playwright-core/index.mjs');
const skip = existsSync(PW) ? false : 'playwright not installed';

test('Career page: needs, gap vs covered, lesson evidence, recording evidence, Jobs unavailable', { skip, timeout: 60000 }, async () => {
  const { chromium } = await import(PW);
  const content = mkdtempSync(join(tmpdir(), 'ui-c-')), state = mkdtempSync(join(tmpdir(), 'ui-s-')), map = join(state, 'map.json');
  mkdirSync(join(content, 'egm', 'lessons'), { recursive: true });
  writeFileSync(join(content, 'egm', 'MISSION.md'), '# Mission: EGM\n'); writeFileSync(join(content, 'egm', 'lessons', '0001-a.html'), '<title>Lesson A</title>');
  writeFileSync(map, JSON.stringify({ git: { lessons: [{ track: 'egm', lesson: '0001-a.html' }] } }));
  const career = createCareer({ stateDir: state, skillMapPath: map, jobsUrl: 'http://127.0.0.1:1', getTracks: () => loadTracks(content) });
  const srv = createApp(content, { career }).listen(0), base = `http://127.0.0.1:${srv.address().port}`;
  after(() => { srv.closeAllConnections(); srv.close(); });
  const mkNeed = (skillId, skill, level) => ({ skillId, skill, priority: { score: 70, level, explanation: `${skill} appears in 2 jobs` }, demand: { jobs: 2, pct: 50 }, proficiency: null, jobs: [{ jobId: 7, title: 'SF Dev', company: 'Acme', level: 'required', text: `${skill} experience` }] });
  await fetch(`${base}/api/career/needs`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ needs: [mkNeed('git', 'Git', 'P1'), mkNeed('mulesoft', 'MuleSoft', 'P0')] }) });

  const browser = await chromium.launch(), page = await browser.newPage();
  try {
    await page.goto(`${base}/#career`);
    await page.getByRole('heading', { name: 'Career learning needs' }).waitFor();
    assert.equal(await page.locator('tbody tr').count(), 2);
    assert.match(await page.locator('tr', { hasText: 'MuleSoft' }).innerText(), /Gap: nothing yet/);          // C: gap, nothing invented
    assert.match(await page.locator('tr', { hasText: 'Git' }).innerText(), /1 item\(s\)/);                    // B: existing lesson reused

    await page.getByRole('link', { name: 'Git', exact: true }).click();                                       // traceability view
    await page.getByRole('heading', { name: 'Git' }).waitFor();
    await page.getByText('Git experience').waitFor();                                                         // job requirement text
    await page.getByRole('link', { name: /EGM: Lesson A/ }).waitFor();                                        // recommended lesson
    assert.ok((await page.locator('a[href*="#job/7"]').getAttribute('href')).includes('/#job/7'));           // deep link back to Jobs

    // D: completing the mapped lesson shows "Completed", never Demonstrated
    await page.goto(`${base}/#track/egm`); await page.getByLabel('Mark "Lesson A" complete').check();
    await page.waitForTimeout(300); await page.goto(`${base}/#career/git`);
    await page.getByText(/^Completed · evidence 1/).waitFor();

    // E: record verified practice
    await page.getByLabel('Evidence type').selectOption('exercise');
    await page.getByLabel('Note').fill('built a branching workflow');
    await page.getByLabel(/I verified this/).check(); await page.getByRole('button', { name: 'Record evidence' }).click();
    await page.getByText(/^Demonstrated · evidence 2/).waitFor();
    await page.getByText(/built a branching workflow/).waitFor();

    // H: Jobs unreachable -> clear message, page still works
    await page.getByRole('button', { name: 'Sync with Jobs' }).click();
    await page.getByText(/Jobs Dashboard unavailable/).waitFor();
    await page.getByRole('heading', { name: 'Git' }).waitFor();
  } finally { await browser.close(); }
});
