/* Restart Dashboard button. Shared source: ~/.dashboard-manager/restart.js (copied into each dashboard).
 * Calls the dashboard's own POST /api/manager/restart (a fixed action, no parameters), then waits for
 * /api/health to report a NEW bootId before reloading the page. Never reloads on its own timer. */
(() => {
  if (window.DashboardRestart) return;
  const HEADER = { 'X-Requested-With': 'dashboard-restart' };
  const TIMEOUT_MS = 60000, POLL_MS = 1000;
  const css = `
.dash-restart{display:inline-flex;align-items:center;gap:6px;padding:6px 10px;border:1px solid var(--line,#8884);border-radius:8px;background:transparent;color:inherit;font:inherit;font-size:13px;cursor:pointer;white-space:nowrap}
.dash-restart:hover:not(:disabled){background:rgba(127,127,127,.15)}
.dash-restart:disabled{opacity:.75;cursor:progress}
.dash-restart svg{width:15px;height:15px;flex:none}
.dash-restart.busy svg{animation:dash-spin .9s linear infinite}
.dash-restart.failed{border-color:#d33;color:#d33}
@keyframes dash-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.dash-restart.busy svg{animation:none}}
.dash-restart-toast{position:fixed;right:16px;bottom:16px;z-index:9999;max-width:380px;padding:10px 14px;border-radius:8px;background:#222;color:#fff;font:13px/1.4 system-ui,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.3)}
.dash-restart-toast.bad{background:#a12;}
.dash-restart-toast button{margin-left:10px;padding:2px 8px;border-radius:6px;border:1px solid #fff8;background:transparent;color:#fff;cursor:pointer}
.dash-restart-toast pre{margin:6px 0 0;white-space:pre-wrap;font:11px/1.35 ui-monospace,Menlo,monospace;max-height:120px;overflow:auto}`;
  const ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9"/><path d="M13.5 2.5v3h-3"/></svg>';
  const POWER = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 3.6a5.5 5.5 0 1 0 6 0"/><path d="M8 1.5v6"/></svg>';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let dirty = false;
  addEventListener('input', (e) => { const t = e.target; if (t && /^(TEXTAREA|INPUT)$/.test(t.tagName) && !/^(search|checkbox|radio|range|button)$/.test(t.type || '') && t.value && !t.closest('[data-no-dirty]')) dirty = true; }, true);
  addEventListener('submit', () => { dirty = false; }, true);

  async function health() {
    try { const r = await fetch('/api/health', { cache: 'no-store', signal: AbortSignal.timeout(2500) }); return r.ok ? await r.json() : null; } catch { return null; }
  }

  function mount(host, opts = {}) {
    if (!host || host.querySelector('.dash-restart')) return;
    if (!document.getElementById('dash-restart-css')) { const s = document.createElement('style'); s.id = 'dash-restart-css'; s.textContent = css; document.head.append(s); }
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'dash-restart' + (opts.className ? ' ' + opts.className : '');
    btn.title = 'Restart Dashboard'; btn.setAttribute('aria-label', 'Restart Dashboard');
    const label = () => (opts.iconOnly ? '' : '<span class="dash-restart-label">Restart Dashboard</span>');
    const set = (state, text) => {
      btn.dataset.state = state;
      btn.classList.toggle('busy', state === 'restarting' || state === 'reconnecting');
      btn.classList.toggle('failed', state === 'failed');
      btn.disabled = state === 'restarting' || state === 'reconnecting';
      btn.innerHTML = (opts.icon === 'power' ? POWER : ICON) + (state === 'ready' ? label() : `<span class="dash-restart-label">${text || ''}</span>`);
    };
    let toast;
    const say = (html, bad, retry) => {
      toast?.remove(); toast = document.createElement('div');
      toast.className = 'dash-restart-toast' + (bad ? ' bad' : ''); toast.setAttribute('role', bad ? 'alert' : 'status');
      const span = document.createElement('span'); span.textContent = html.msg; toast.append(span);
      if (retry) { const b = document.createElement('button'); b.textContent = 'Retry'; b.onclick = () => go(); toast.append(b); }
      if (html.detail) { const pre = document.createElement('pre'); pre.textContent = html.detail; toast.append(pre); }
      document.body.append(toast);
      if (!bad) setTimeout(() => toast?.remove(), 4000);
    };
    const fail = (msg, detail) => { set('failed', 'Restart failed'); say({ msg: 'Restart failed: ' + msg, detail }, true, true); setTimeout(() => btn.dataset.state === 'failed' && set('ready'), 15000); };

    async function go() {
      if (btn.disabled) return;
      const extra = dirty ? '\n\nYou have unsaved text in a form on this page; it will be lost.' : '';
      if (!confirm('Restart this dashboard server?' + extra)) return;
      toast?.remove(); set('restarting', 'Restarting...');
      const before = await health();
      let token = '';
      try {
        const r = await fetch('/api/manager/restart', { method: 'POST', headers: HEADER });
        const j = await r.json().catch(() => ({}));
        if (r.status !== 202) return fail(j.error || `server answered ${r.status}`);
        token = j.token;
      } catch (e) { return fail('could not reach the server (' + e.message + '). Use the Desktop launcher for this dashboard.'); }
      const deadline = Date.now() + TIMEOUT_MS;
      while (Date.now() < deadline) {
        await sleep(POLL_MS);
        const h = await health();
        if (!h) { set('reconnecting', 'Reconnecting...'); continue; }
        if (h.restart && h.restart.token === token && h.restart.status === 'failed') return fail(h.restart.error?.split('\n')[0] || 'unknown error', h.restart.error);
        if (h.ok && (!before || h.bootId !== before.bootId)) {
          set('success', 'Restart successful'); btn.disabled = true;
          say({ msg: 'Restart successful. Reloading...' }, false, false);
          return void setTimeout(() => location.reload(), 900);
        }
      }
      fail(`the server did not come back within ${TIMEOUT_MS / 1000}s. Log: ~/.dashboard-manager/logs/. If it is down, double-click this dashboard's Desktop launcher.`);
    }
    btn.addEventListener('click', go);
    set('ready');
    host.append(btn);
    return btn;
  }
  window.DashboardRestart = { mount };
})();
