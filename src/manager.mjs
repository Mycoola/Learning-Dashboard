// Server-side half of "Restart Dashboard" (source of truth: ~/.dashboard-manager/manager.mjs; copied into each dashboard).
// The browser can only ask for one fixed thing: restart THIS dashboard. The id is hard-coded by the server,
// dashctl is the only program that is run, and it is run without a shell.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const HOME_DIR = process.env.DASHCTL_HOME || join(homedir(), '.dashboard-manager');
const DASHCTL = join(HOME_DIR, 'dashctl.mjs');
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

export function createManager({ id, port }) {
  const boot = { bootId: randomUUID(), pid: process.pid, startedAt: new Date().toISOString() };
  const stateFile = join(HOME_DIR, 'run', `${id}.restart.json`);
  const lastRestart = () => { try { const s = JSON.parse(readFileSync(stateFile, 'utf8')); return Date.now() - Date.parse(s.startedAt) < 10 * 60000 ? s : null; } catch { return null; } };
  return {
    /** Body for GET /api/health. */
    health() { return { ok: true, id, ...boot, restart: lastRestart() }; },
    /** null when the request may restart this dashboard, else the reason it may not. */
    check({ host, origin, header, secFetchSite, remote }) {
      if (!LOOPBACK.has(remote || '')) return 'local requests only';
      if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(host || '')) return 'unexpected Host header';
      if (origin && ![`http://127.0.0.1:${port}`, `http://localhost:${port}`].includes(origin)) return 'cross-origin request refused';
      if (secFetchSite && !['same-origin', 'none'].includes(secFetchSite)) return 'cross-site request refused';
      if (header !== 'dashboard-restart') return 'missing X-Requested-With header';
      return null;
    },
    /** Hands the restart to dashctl, a separate session that outlives this server. */
    trigger() {
      if (!existsSync(DASHCTL)) throw Object.assign(new Error(`Restart manager not installed at ${DASHCTL}`), { status: 500 });
      const cur = lastRestart();
      if (cur && cur.status === 'running') throw Object.assign(new Error('A restart is already in progress.'), { status: 409 });
      const token = randomUUID();
      setTimeout(() => { // after the 202 has been written
        const child = spawn(process.execPath, [DASHCTL, 'restart', id, '--token', token], { detached: true, stdio: 'ignore', cwd: homedir() });
        child.on('error', () => {});
        child.unref();
      }, 300);
      return { token, bootId: boot.bootId };
    },
  };
}
