// Career view (#career, #career/<skillId>): learning needs from the Jobs Dashboard, what covers them, and evidence recorded against them.
// Read-only toward Jobs; the only writes are evidence and resource progress, both owned by this app. Deep link: /#career/<skillId>.
window.CareerView = async ({ main, el, setCrumbs, toast, skillId }) => {
  const api = async (url, init) => { const r = await fetch(url, init && { ...init, headers: { 'content-type': 'application/json' }, body: JSON.stringify(init.body) }); const j = await r.json(); if (!r.ok) throw new Error(j.error || r.status); return j; };
  const STATE = { not_started: 'Not started', learning: 'Learning', completed: 'Completed', practiced: 'Practiced', demonstrated: 'Demonstrated' };
  const st = await api('/api/career/status').catch(() => null);
  if (!st) { setCrumbs(['Career']); return main.replaceChildren(el('h2', {}, 'Career'), el('p', { class: 'fam-empty', role: 'alert' }, 'Career data could not be loaded.')); }
  const jobs = (path) => `${st.jobsUrl}/${path}`;
  const syncLine = () => { const s = st.sync; return !s ? 'Never synced.' : s.ok ? `Synced ${new Date(s.at).toLocaleString()}.` : `${s.error} Last good sync: ${s.lastGood ? new Date(s.lastGood).toLocaleString() : 'never'}.`; };
  const sync = async (btn) => { btn.disabled = true; const r = await api('/api/career/sync', { method: 'POST', body: {} }).catch((e) => ({ ok: false, error: e.message })); toast(r.ok ? 'Synced with Jobs Dashboard' : 'Jobs Dashboard unavailable; data unchanged', r.ok ? 'ok' : ''); location.reload(); };

  const { needs } = await api('/api/career/needs');
  const top = el('div', { class: 'toolbar' }, el('button', { class: 'primary', onclick: (e) => sync(e.target) }, 'Sync with Jobs'),
    el('a', { href: jobs(''), target: '_blank', rel: 'noopener' }, 'Open Jobs Dashboard'), el('span', { class: 'sub' }, ` ${syncLine()}`));

  if (skillId) {
    const n = await api(`/api/career/skill/${encodeURIComponent(skillId)}`).catch(() => null);
    setCrumbs(['Overview', '#overview'], ['Career', '#career'], [n ? n.skill : 'Not found']);
    if (!n) return main.replaceChildren(el('h2', {}, 'Not found'), el('p', { class: 'fam-empty' }, 'No career need for that skill. Sync with the Jobs Dashboard.'), top);
    const form = el('form', { onsubmit: async (e) => { e.preventDefault(); const f = new FormData(e.target), type = f.get('type');
      try { await api('/api/career/evidence', { method: 'POST', body: { id: crypto.randomUUID(), skillId, type, score: f.get('score') ? Number(f.get('score')) : undefined, verified: f.get('verified') === 'on', note: f.get('note'), url: f.get('url') || undefined } }); toast('Evidence recorded', 'ok'); location.reload(); }
      catch (err) { toast(err.message); } } },
      el('select', { name: 'type', 'aria-label': 'Evidence type' }, ...['started', 'exercise', 'project', 'assessment'].map((t) => el('option', { value: t }, t))),
      el('input', { name: 'score', type: 'number', min: '0', max: '100', placeholder: 'score (assessment)', 'aria-label': 'Assessment score' }),
      el('input', { name: 'url', placeholder: 'link to work (https)', 'aria-label': 'Link to work' }), el('input', { name: 'note', placeholder: 'what you did', required: 'required', 'aria-label': 'Note' }),
      el('label', {}, el('input', { type: 'checkbox', name: 'verified' }), ' I verified this demonstrates the skill'), el('button', { class: 'primary' }, 'Record evidence'));
    return main.replaceChildren(el('h2', {}, n.skill), top,
      el('p', { class: 'sub' }, `${STATE[n.state]} · evidence ${n.evidence} · priority ${n.priority?.level ?? '–'} · your level ${n.proficiency ?? 'not assessed'} · ${n.status}`),
      el('p', {}, el('a', { href: jobs(`#skill/${n.skillId}`), target: '_blank', rel: 'noopener' }, 'View jobs requiring this skill and the readiness impact')),
      el('h3', {}, 'Why this was recommended'), el('p', {}, n.priority?.explanation || 'No explanation provided.'),
      el('h3', {}, 'Job requirements'), n.jobs?.length ? el('ul', {}, ...n.jobs.map((j) => el('li', {}, el('a', { href: jobs(`#job/${j.jobId}`), target: '_blank', rel: 'noopener' }, `${j.title} · ${j.company}`), ` (${j.level}): “${j.text}”`))) : el('p', { class: 'fam-empty' }, 'No jobs attached.'),
      el('h3', {}, 'Learning that covers it'), n.coverage.length ? el('ul', {}, ...n.coverage.map((c) => el('li', {}, c.kind === 'lesson' ? el('a', { href: c.href }, `${c.trackTitle}: ${c.title}`) : el('a', { href: c.url, target: '_blank', rel: 'noopener' }, `${c.title} (${c.provider}) · ${c.status}`)))) : el('p', { class: 'fam-empty' }, 'No existing track or resource covers this yet. It is recorded as a gap; nothing has been invented.'),
      el('h3', {}, 'Activities and evidence'), n.activities.length ? el('ul', {}, ...n.activities.map((a) => el('li', {}, `${a.at.slice(0, 10)} · ${a.type}${a.score != null ? ` ${a.score}%` : ''}${a.verified ? ' · verified' : ''}${a.note ? ` · ${a.note}` : ''}`))) : el('p', { class: 'fam-empty' }, 'No evidence yet. Completed lessons count as Practiced; only verified practical work counts as Demonstrated.'),
      el('h3', {}, 'Record evidence'), form);
  }

  setCrumbs(['Overview', '#overview'], ['Career']);
  const live = needs.filter((n) => n.status !== 'retired');
  main.replaceChildren(el('h2', {}, 'Career learning needs'), el('p', { class: 'sub' }, 'Derived from your target jobs by the Jobs Dashboard. This app decides how you learn each skill and records evidence.'), top,
    live.length ? el('table', {}, el('thead', {}, el('tr', {}, ...['Priority', 'Skill', 'Jobs', 'Learning state', 'Coverage'].map((h) => el('th', {}, h)))),
      el('tbody', {}, ...live.map((n) => el('tr', {}, el('td', {}, n.priority?.level ?? '–'), el('td', {}, el('a', { href: `#career/${n.skillId}` }, n.skill)), el('td', {}, String(n.demand?.jobs ?? 0)), el('td', {}, STATE[n.state]), el('td', {}, n.status === 'gap' ? 'Gap: nothing yet' : `${n.coverage.length} item(s)`))))) : el('p', { class: 'fam-empty' }, 'No needs yet. Use “Sync with Jobs” once the Jobs Dashboard is running.'));
};
