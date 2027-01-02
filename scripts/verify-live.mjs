#!/usr/bin/env node
// Proves WHICH code a running dashboard serves before you test or report on it: process, cwd, commit vs origin/main, health, library API.
// A merged PR changes nothing in a checkout that was never pulled, so never assume the worktree you edited is the one the browser hits.
//   node scripts/verify-live.mjs [port]      (default 4179; exit 0 = live checkout is clean, at origin/main, and serves the library API)
import { execFileSync } from 'node:child_process';
const port = process.argv[2] || '4179', run = (cmd, args, cwd) => { try { return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
const out = [], bad = [], say = (k, v) => out.push(`${k.padEnd(10)} ${v}`);
const pid = run('lsof', ['-nP', '-tiTCP:' + port, '-sTCP:LISTEN']).split('\n')[0];
if (!pid) { console.error(`nothing is listening on ${port}`); process.exit(2); }
const cwd = run('lsof', ['-p', pid, '-a', '-d', 'cwd', '-Fn']).split('\n').find((l) => l.startsWith('n'))?.slice(1) || '';
say('pid', `${pid}  (${run('ps', ['-o', 'lstart=,command=', '-p', pid]).slice(0, 90)})`); say('cwd', cwd);
const head = run('git', ['rev-parse', '--short', 'HEAD'], cwd), remote = (run('git', ['fetch', '-q', 'origin', 'main'], cwd), run('git', ['rev-parse', '--short', 'origin/main'], cwd));
const dirty = run('git', ['status', '--short'], cwd).split('\n').filter(Boolean).length;
say('commit', `${head}  (origin/main ${remote}, ${dirty} uncommitted)`);
if (!head || head !== remote) bad.push(`checkout is not at origin/main (${head} vs ${remote}): pull, then restart`);
if (dirty) bad.push('checkout has uncommitted changes');
const get = async (p) => { try { const r = await fetch(`http://127.0.0.1:${port}${p}`, { signal: AbortSignal.timeout(3000) }); return { s: r.status, b: await r.text() }; } catch { return { s: 0, b: '' }; } };
const h = await get('/api/health'), sm = await get('/api/library/summary'), idx = await get('/');
say('health', h.s === 200 ? h.b.slice(0, 120) : `HTTP ${h.s}`); if (h.s !== 200) bad.push('/api/health is not 200');
say('library', sm.s === 200 ? sm.b : `HTTP ${sm.s}`); if (sm.s !== 200) bad.push('/api/library/summary is not 200: the library is not wired in this build');
if (!idx.b.includes('library.js')) bad.push('index.html does not load library.js');
console.log(out.join('\n')); console.log(bad.length ? `FAIL\n- ${bad.join('\n- ')}` : 'OK: live target matches origin/main and serves the library');
process.exit(bad.length ? 1 : 0);
