// Career integration for the Learning Dashboard. Owns: learning evidence (append-only), career learning needs received from the Jobs Dashboard,
// and the career resources migrated from the Jobs Learning Hub. Does NOT own job data or the skill catalog: skill ids are slugs of the Jobs
// Dashboard's canonical skill names, and needs are a replaceable snapshot, never edited here. Contracts: docs/INTEGRATION.md.
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

export const STATES = ['not_started', 'learning', 'completed', 'practiced', 'demonstrated'];
const EVIDENCE_TYPES = ['started', 'lesson_completed', 'lesson_uncompleted', 'assessment', 'exercise', 'project'];
const RES_STATUS = ['not_started', 'learning', 'practicing', 'interview_ready', 'completed'];
const ID = /^[\w.-]{1,80}$/, isId = (v) => typeof v === 'string' && ID.test(v);   // strict: RegExp.test(undefined) would match "undefined"

/**
 * Suggested proficiency (0-5) for a skill from its derived learning state (owner-defined mapping). The Jobs Dashboard treats it as a SUGGESTION:
 * it never overwrites a level the user set, and a learning-sourced level can only be raised, never lowered.
 *   not started / in progress     -> null   ("None": no level is suggested; 0 is not written, so the skill stays unassessed)
 *   completed lessons or resources -> 2      (Practiced)
 *   exercise done                  -> 2      (Practiced)
 *   assessment                     -> 2      (Practiced) and stays there: a score alone never reaches 3
 *   verified practical work        -> 3      (Demonstrated): only an exercise/project marked verified
 * @param {string} state one of STATES  @param {{type:string,score?:number,verified?:boolean}[]} events evidence for the skill
 * @returns {number|null} 0-5, or null for "no suggestion"
 */
export function suggestedProficiency(state, events) {
  if (state === 'demonstrated') return 3;
  if (state === 'practiced' || state === 'completed') return 2;
  return null; // not_started, learning
}

/** Derives a skill's learning state from its evidence events and the status of its resources. Lesson completion tops out at `completed`. */
export function deriveState(events, resStatuses = []) {
  const t = (x) => events.some((e) => e.type === x);
  if (events.some((e) => (e.type === 'project' || e.type === 'exercise') && e.verified === true)) return 'demonstrated';
  if (t('exercise') || t('project') || t('assessment') || resStatuses.some((s) => s === 'practicing' || s === 'interview_ready')) return 'practiced';
  if (t('lesson_completed') || resStatuses.includes('completed')) return 'completed';
  if (t('started') || resStatuses.includes('learning')) return 'learning';
  return 'not_started';
}

export const skillSlug = (name) => String(name).toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const digestOf = (rows) => createHash('sha256').update(JSON.stringify(rows)).digest('hex').slice(0, 16);

export function createCareer({ stateDir, skillMapPath, jobsUrl, getTracks, fetchImpl = fetch, now = () => new Date().toISOString() }) {
  mkdirSync(stateDir, { recursive: true });
  const f = (n) => join(stateDir, n);
  const readJson = (n, dflt) => { try { return JSON.parse(readFileSync(f(n), 'utf8')); } catch { return dflt; } };
  const writeJson = (n, v) => { writeFileSync(f(`${n}.tmp`), JSON.stringify(v, null, 2)); renameSync(f(`${n}.tmp`), f(n)); };  // atomic replace
  const skillMap = () => { try { return JSON.parse(readFileSync(skillMapPath, 'utf8')); } catch { return {}; } };
  const events = () => (existsSync(f('evidence.jsonl')) ? readFileSync(f('evidence.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const resources = () => readJson('resources.json', {});                                  // keyed by url
  const needsDoc = () => readJson('needs.json', { rev: null, receivedAt: null, needs: {} });

  // Lessons completed right now: the latest completed/uncompleted event per lesson wins, older events stay in the log.
  const lessonsDone = (evs) => { const m = new Map(); for (const e of evs) if (e.type === 'lesson_completed' || e.type === 'lesson_uncompleted') m.set(`${e.ref?.track}/${e.ref?.lesson}`, e); return m; };

  /** Evidence per skill: direct events plus lesson completions expanded through the skill map (so remapping never loses history). */
  function evidenceBySkill() {
    const evs = events(), map = skillMap(), out = {}, add = (sid, e) => (out[sid] ||= []).push(e);
    for (const e of evs) if (e.skillId && e.type !== 'lesson_completed' && e.type !== 'lesson_uncompleted') add(e.skillId, e);
    for (const [key, e] of lessonsDone(evs)) {
      if (e.type !== 'lesson_completed') continue;
      for (const [sid, m] of Object.entries(map)) if ((m.lessons || []).some((l) => `${l.track}/${l.lesson}` === key)) add(sid, { ...e, skillId: sid });
    }
    return out;
  }
  const resBySkill = () => { const out = {}; for (const r of Object.values(resources())) for (const s of r.skills || []) (out[s] ||= []).push(r); return out; };

  function coverage(skillId) {
    const tracks = getTracks(), items = [];
    for (const l of skillMap()[skillId]?.lessons || []) {
      const t = tracks.find((x) => x.id === l.track), ls = t?.lessons.find((x) => x.file === l.lesson);
      if (ls) items.push({ kind: 'lesson', track: t.id, trackTitle: t.title, lesson: ls.file, title: ls.title, href: `/#lesson/${t.id}/${ls.file}` });  // only lessons that really exist
    }
    for (const r of resBySkill()[skillId] || []) items.push({ kind: 'resource', title: r.title, url: r.url, provider: r.provider, status: r.status });
    return items;
  }

  function skillView(skillId) {
    const ev = evidenceBySkill()[skillId] || [], rs = resBySkill()[skillId] || [], state = deriveState(ev, rs.map((r) => r.status));
    return { skillId, state, suggestedProficiency: suggestedProficiency(state, ev), evidence: ev.length, lastAt: ev.map((e) => e.at).sort().pop() || null };
  }

  function needsView() {
    const doc = needsDoc();
    const list = Object.values(doc.needs).map((n) => {
      const cov = coverage(n.skillId), v = skillView(n.skillId);
      return { ...n, ...v, coverage: cov, status: n.retired ? 'retired' : cov.length ? 'covered' : 'gap' };   // gap = nothing covers it; we never invent content
    });
    return { rev: doc.rev, receivedAt: doc.receivedAt, needs: list.sort((a, b) => (b.priority?.score ?? 0) - (a.priority?.score ?? 0)) };
  }

  // Idempotent snapshot: same rev is a no-op; needs missing from a new snapshot are retired (kept, flagged), never deleted.
  function putNeeds(b) {
    if (!Array.isArray(b.needs) || !b.needs.every((n) => n && isId(n.skillId) && typeof n.skill === 'string')) throw new Error('needs[] with skillId and skill required');
    const rev = b.rev || digestOf(b.needs), doc = needsDoc();
    if (doc.rev === rev) return { status: 'unchanged', rev, count: b.needs.length };
    const next = {}, seen = new Set();
    for (const n of b.needs) { next[n.skillId] = { ...n, retired: false, firstSeenAt: doc.needs[n.skillId]?.firstSeenAt || now() }; seen.add(n.skillId); }
    for (const [id, n] of Object.entries(doc.needs)) if (!seen.has(id)) next[id] = { ...n, retired: true };
    writeJson('needs.json', { rev, receivedAt: now(), needs: next });
    return { status: 'updated', rev, count: b.needs.length, retired: Object.values(next).filter((n) => n.retired).length };
  }

  function addEvidence(b) {
    if (!EVIDENCE_TYPES.includes(b.type)) throw new Error(`type must be one of ${EVIDENCE_TYPES.join(', ')}`);
    const isLesson = b.type === 'lesson_completed' || b.type === 'lesson_uncompleted';
    if (isLesson ? !(isId(b.ref?.track) && isId(b.ref?.lesson)) : !isId(b.skillId)) throw new Error(isLesson ? 'ref.track and ref.lesson required' : 'skillId required');
    if (b.score !== undefined && !(b.score >= 0 && b.score <= 100)) throw new Error('score must be 0-100');
    const id = isId(b.id) ? b.id : `${b.type}:${b.skillId || ''}:${b.ref?.track || ''}/${b.ref?.lesson || ''}:${now()}`;
    if (events().some((e) => e.id === id)) return { status: 'duplicate', id };
    const e = { id, type: b.type, skillId: b.skillId, ref: b.ref, score: b.score, verified: b.verified === true, note: String(b.note || '').slice(0, 1000), url: b.url && /^https?:\/\//.test(b.url) ? b.url : undefined, at: now() };
    appendFileSync(f('evidence.jsonl'), `${JSON.stringify(e)}\n`);
    return { status: 'recorded', id };
  }

  // What Jobs pulls: one row per (event, skill), plus the derived per-skill state. Full list every time; Jobs upserts by id.
  function evidenceExport() {
    const rows = [], by = evidenceBySkill();
    for (const [sid, evs] of Object.entries(by)) for (const e of evs) rows.push({ id: `${e.id}#${sid}`, skillId: sid, type: e.type, score: e.score, verified: e.verified, note: e.note, ref: e.ref, url: e.url, at: e.at });
    const skills = Object.fromEntries([...new Set([...Object.keys(by), ...Object.keys(resBySkill())])].map((s) => [s, skillView(s)]));
    return { generatedAt: now(), skills, events: rows };
  }

  function importResources(list) {
    const cur = resources(); let imported = 0, skipped = 0;
    for (const r of list) {
      if (!r?.url || !/^https:\/\//.test(r.url) || !r.title) throw new Error('each resource needs title and https url');
      if (cur[r.url]) { skipped++; continue; }              // existing Learning progress is never overwritten by a re-import
      cur[r.url] = { title: r.title, provider: r.provider || '', type: r.type, url: r.url, cost: r.cost ?? null, difficulty: r.difficulty ?? null, duration: r.duration ?? null, why: r.why ?? null,
        skills: r.skills || [], status: RES_STATUS.includes(r.status) ? r.status : 'not_started', bookmarked: !!r.bookmarked, notes: r.notes ?? null, origin: r.origin || 'curated', migratedAt: now() };
      imported++;
    }
    writeJson('resources.json', cur);
    return { imported, skipped, total: Object.keys(cur).length };
  }
  const resourceDigest = (list) => digestOf(list.map((r) => [r.url, r.status, r.bookmarked ? 1 : 0, r.notes || ''].join('|')).sort());
  function setResource(b) {
    const cur = resources(), r = cur[b.url]; if (!r) throw new Error('unknown resource');
    if (b.status !== undefined) { if (!RES_STATUS.includes(b.status)) throw new Error('invalid status'); r.status = b.status; }
    if (b.bookmarked !== undefined) r.bookmarked = !!b.bookmarked;
    if (b.notes !== undefined) r.notes = String(b.notes).slice(0, 2000);
    writeJson('resources.json', cur); return r;
  }

  async function sync() {
    try {
      const r = await fetchImpl(`${jobsUrl}/api/integration/sync`, { method: 'POST', signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const out = { ok: true, at: now(), result: await r.json() }; writeJson('sync.json', out); return out;
    } catch (e) {
      const prev = readJson('sync.json', {}), out = { ok: false, at: now(), error: `Jobs Dashboard unavailable (${e.message}). Local data is unchanged.`, lastGood: prev.ok ? prev.at : prev.lastGood || null };
      writeJson('sync.json', out); return out;
    }
  }

  /** Returns true when the request was handled. `send(code, body)` JSON-encodes. */
  async function handle(req, res, url, send, body) {
    const p = url.pathname, m = req.method, ok = (v, c = 200) => send(c, JSON.stringify(v));
    try {
      if (m === 'GET' && p === '/api/career/needs') return ok(needsView());
      if (m === 'PUT' && p === '/api/career/needs') return ok(putNeeds(await body()));
      if (m === 'GET' && p === '/api/career/evidence') return ok(evidenceExport());
      if (m === 'POST' && p === '/api/career/evidence') { const r = addEvidence(await body()); return ok(r, r.status === 'recorded' ? 201 : 200); }
      if (m === 'GET' && p === '/api/career/resources') return ok(Object.values(resources()));
      if (m === 'POST' && p === '/api/career/resources/import') { const b = await body(); return ok(importResources(Array.isArray(b.resources) ? b.resources : [])); }
      if (m === 'POST' && p === '/api/career/resources/progress') return ok(setResource(await body()));
      if (m === 'GET' && p === '/api/career/resources/digest') { const l = Object.values(resources()); return ok({ count: l.length, digest: resourceDigest(l) }); }
      if (m === 'POST' && p === '/api/career/sync') return ok(await sync());
      if (m === 'GET' && p === '/api/career/status') return ok({ jobsUrl, sync: readJson('sync.json', null), needs: { rev: needsDoc().rev, receivedAt: needsDoc().receivedAt } });
      const s = p.match(/^\/api\/career\/skill\/([\w.-]+)$/);
      if (m === 'GET' && s) { const n = needsView().needs.find((x) => x.skillId === s[1]); return n ? ok({ ...n, activities: (evidenceBySkill()[s[1]] || []).map((e) => ({ type: e.type, at: e.at, note: e.note, score: e.score, verified: e.verified, ref: e.ref })) }) : ok({ error: 'unknown skill' }, 404); }
      return ok({ error: 'not found' }, 404);
    } catch (e) { return ok({ error: e.message }, 400); }
  }
  return { handle, needsView, putNeeds, addEvidence, evidenceExport, importResources, setResource, resourceDigest, sync, skillView };
}
