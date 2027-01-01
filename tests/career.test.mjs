import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, loadTracks } from '../src/server.mjs';
import { createCareer, deriveState, suggestedProficiency } from '../src/career.mjs';

// Content dir with an EGM-like and a QA-like track; the skill map ties one skill to one real lesson (and one to a lesson that does not exist).
const content = mkdtempSync(join(tmpdir(), 'career-c-'));
for (const [id, file] of [['egm', '0001-a.html'], ['qa-dashboard', '12-tc-sources.html']]) {
  mkdirSync(join(content, id, 'lessons'), { recursive: true });
  writeFileSync(join(content, id, 'MISSION.md'), `# Mission: ${id}\n`); writeFileSync(join(content, id, 'lessons', file), `<title>${file}</title>`);
}
const snapshot = () => JSON.stringify(loadTracks(content));
const before = snapshot();
const setup = (jobsUrl = 'http://127.0.0.1:1', fetchImpl = fetch) => {
  const stateDir = mkdtempSync(join(tmpdir(), 'career-s-')), map = join(stateDir, 'map.json');
  writeFileSync(map, JSON.stringify({ 'apex-testing': { lessons: [{ track: 'qa-dashboard', lesson: '12-tc-sources.html' }] }, 'ghost-skill': { lessons: [{ track: 'egm', lesson: 'nope.html' }] } }));
  const career = createCareer({ stateDir, skillMapPath: map, jobsUrl, fetchImpl, getTracks: () => loadTracks(content) });
  const s = createApp(content, { career, trustedOrigins: [jobsUrl] }).listen(0), base = `http://127.0.0.1:${s.address().port}`;
  after(() => { s.closeAllConnections(); s.close(); });
  const call = (m, p, b, h = {}) => fetch(base + p, { method: m, headers: { 'content-type': 'application/json', ...h }, body: b && JSON.stringify(b) }).then(async (r) => ({ status: r.status, body: await r.json() }));
  return { s, call, career, stateDir };
};
const need = (skillId, skill, extra = {}) => ({ skillId, skill, priority: { score: 80, level: 'P0', explanation: 'why' }, demand: { jobs: 2, pct: 50 }, proficiency: null, jobs: [{ jobId: 1, title: 'Dev', company: 'A', level: 'required', text: `${skill} needed` }], ...extra });

test('A/B/C: needs arrive; existing lesson is reused; uncovered need is a recorded gap, not invented content', async () => {
  const { s, call } = setup();
  assert.equal((await call('PUT', '/api/career/needs', { needs: [need('apex-testing', 'Apex Testing'), need('mulesoft', 'MuleSoft'), need('ghost-skill', 'Ghost')] })).body.status, 'updated');
  const { needs } = (await call('GET', '/api/career/needs')).body, by = Object.fromEntries(needs.map((n) => [n.skillId, n]));
  assert.equal(by['apex-testing'].status, 'covered'); assert.equal(by['apex-testing'].coverage[0].lesson, '12-tc-sources.html');   // B: reuse
  assert.equal(by.mulesoft.status, 'gap'); assert.deepEqual(by.mulesoft.coverage, []);                                            // C: gap only
  assert.equal(by['ghost-skill'].status, 'gap');                                                                                   // mapping to a missing lesson does not count
  assert.equal((await call('GET', '/api/career/skill/mulesoft')).body.jobs[0].text, 'MuleSoft needed');                           // traceability
  s.close();
});

test('needs sync is idempotent; dropped needs are retired, never deleted (G)', async () => {
  const { s, call } = setup();
  const put = (needs) => call('PUT', '/api/career/needs', { needs });
  assert.equal((await put([need('a', 'A'), need('b', 'B')])).body.status, 'updated');
  assert.equal((await put([need('a', 'A'), need('b', 'B')])).body.status, 'unchanged');
  const r = (await put([need('a', 'A', { priority: { score: 99, level: 'P0' } })])).body;
  assert.equal(r.retired, 1);
  const { needs } = (await call('GET', '/api/career/needs')).body;
  assert.equal(needs.find((n) => n.skillId === 'b').status, 'retired'); assert.equal(needs[0].priority.score, 99);
  s.close();
});

test('D/E: lesson completion is not mastery; verified practice is evidence; history is append-only', async () => {
  const { s, call, stateDir } = setup();
  await call('PUT', '/api/career/needs', { needs: [need('apex-testing', 'Apex Testing')] });
  const lesson = { type: 'lesson_completed', ref: { track: 'qa-dashboard', lesson: '12-tc-sources.html' } };
  assert.equal((await call('POST', '/api/career/evidence', lesson)).status, 201);
  let feed = (await call('GET', '/api/career/evidence')).body;
  assert.equal(feed.skills['apex-testing'].state, 'completed'); assert.equal(feed.skills['apex-testing'].suggestedProficiency, 2);   // completed = Practiced (2), never 3
  assert.equal((await call('POST', '/api/career/evidence', { id: 'p1', skillId: 'apex-testing', type: 'project', verified: true, note: 'wrote tests' })).status, 201);
  assert.equal((await call('POST', '/api/career/evidence', { id: 'p1', skillId: 'apex-testing', type: 'project', verified: true })).body.status, 'duplicate');   // idempotent
  feed = (await call('GET', '/api/career/evidence')).body;
  assert.equal(feed.skills['apex-testing'].state, 'demonstrated'); assert.equal(feed.events.length, 2);
  await call('POST', '/api/career/evidence', { type: 'lesson_uncompleted', ref: lesson.ref });                       // un-ticking a lesson adds history, removes nothing
  assert.equal(readFileSync(join(stateDir, 'evidence.jsonl'), 'utf8').trim().split('\n').length, 3);
  assert.equal((await call('POST', '/api/career/evidence', { type: 'exercise' })).status, 400);                      // skillId required
  s.close();
});

test('state rules: completion tops out at completed; practice needs exercise/assessment; demonstrated needs verification', () => {
  assert.equal(deriveState([]), 'not_started'); assert.equal(deriveState([{ type: 'started' }]), 'learning');
  assert.equal(deriveState([{ type: 'lesson_completed' }]), 'completed'); assert.equal(deriveState([], ['completed']), 'completed');
  assert.equal(deriveState([{ type: 'assessment', score: 90 }]), 'practiced'); assert.equal(deriveState([{ type: 'exercise', verified: false }]), 'practiced');
  assert.equal(deriveState([{ type: 'exercise', verified: true }]), 'demonstrated');
  // owner-defined mapping: none -> null, completed/practiced/assessment -> 2, verified practical work -> 3
  for (const st of ['not_started', 'learning']) assert.equal(suggestedProficiency(st, []), null);
  assert.equal(suggestedProficiency('completed', []), 2); assert.equal(suggestedProficiency('practiced', []), 2);
  assert.equal(suggestedProficiency(deriveState([{ type: 'assessment', score: 100 }]), [{ type: 'assessment', score: 100 }]), 2);   // a perfect score alone stays at 2
  assert.equal(suggestedProficiency(deriveState([{ type: 'project', verified: false }]), []), 2); assert.equal(suggestedProficiency('demonstrated', []), 3);
});

test('resources import is idempotent and never overwrites Learning progress; digest matches', async () => {
  const { s, call, career } = setup();
  const r = { title: 'LWC Guide', url: 'https://x.test/lwc', provider: 'Salesforce', type: 'docs', skills: ['lightning-web-components'], status: 'not_started' };
  assert.deepEqual((await call('POST', '/api/career/resources/import', { resources: [r] })).body, { imported: 1, skipped: 0, total: 1 });
  await call('POST', '/api/career/resources/progress', { url: r.url, status: 'completed' });
  assert.equal((await call('POST', '/api/career/resources/import', { resources: [r] })).body.skipped, 1);
  assert.equal((await call('GET', '/api/career/resources')).body[0].status, 'completed');
  assert.equal((await call('POST', '/api/career/resources/import', { resources: [{ ...r, url: 'http://insecure' }] })).status, 400);
  assert.equal((await call('GET', '/api/career/resources/digest')).body.digest, career.resourceDigest((await call('GET', '/api/career/resources')).body));
  await call('PUT', '/api/career/needs', { needs: [need('lightning-web-components', 'Lightning Web Components')] });
  assert.equal((await call('GET', '/api/career/needs')).body.needs[0].status, 'covered');   // a migrated resource covers the need too
  s.close();
});

test('H: Jobs Dashboard unavailable: sync reports it, stored data is untouched', async () => {
  const { s, call, stateDir } = setup('http://127.0.0.1:1');
  await call('PUT', '/api/career/needs', { needs: [need('a', 'A')] });
  const r = (await call('POST', '/api/career/sync', {})).body;
  assert.equal(r.ok, false); assert.match(r.error, /unavailable.*unchanged/i);
  assert.equal((await call('GET', '/api/career/needs')).body.needs.length, 1);
  assert.equal((await call('GET', '/api/career/status')).body.sync.ok, false);
  s.close();
});

test('writes from a foreign origin are rejected; own and Jobs origins are accepted', async () => {
  const { s, call } = setup('http://127.0.0.1:8787');
  assert.equal((await call('PUT', '/api/career/needs', { needs: [] }, { origin: 'https://evil.test' })).status, 403);
  assert.equal((await call('PUT', '/api/career/needs', { needs: [] }, { origin: 'http://127.0.0.1:8787' })).status, 200);
  s.close();
});

test('I: career integration never modifies tracks', () => { assert.equal(snapshot(), before); });
