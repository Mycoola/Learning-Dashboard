/* Dashboard family runtime: brand block, dashboard switcher, theme toggle. No dependencies.
   Usage: <div data-family-slot data-app="qa|dev|jobs|learning"></div>, or Family.mount(el, 'dev').
   Override URLs (deployed hosts) with window.FAMILY_URLS = { qa: '...', ... } before this script loads. */
(() => {
  const APPS = { qa: ['QA Dashboard', 'Test execution', 4177], dev: ['Development Dashboard', 'Command Center', 4174], jobs: ['Jobs Dashboard', 'Career Command Center', 8787], learning: ['Learning Dashboard', 'Lessons and progress', 4178] };
  const KEY = 'family-theme', root = document.documentElement, mq = matchMedia('(prefers-color-scheme: dark)');
  const qp = new URLSearchParams(location.search).get('theme');
  if (['dark', 'light', 'system'].includes(qp)) { localStorage.setItem(KEY, qp); const u = new URL(location.href); u.searchParams.delete('theme'); history.replaceState(null, '', u); }
  const pref = () => localStorage.getItem(KEY) || 'system';
  const apply = () => { const p = pref(), dark = p === 'dark' || (p === 'system' && mq.matches);
    if (p === 'system') root.removeAttribute('data-theme'); else root.setAttribute('data-theme', p);
    root.classList.toggle('dark', dark); document.querySelectorAll('.fam-theme').forEach(b => { b.textContent = dark ? '☀' : '☾'; b.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme'); b.title = b.getAttribute('aria-label'); }); };
  apply(); mq.addEventListener('change', apply);
  const url = (id) => (window.FAMILY_URLS && window.FAMILY_URLS[id]) || `http://${location.hostname || 'localhost'}:${APPS[id][2]}/`;
  const el = (tag, attrs = {}, text) => { const n = document.createElement(tag); for (const k in attrs) n.setAttribute(k, attrs[k]); if (text != null) n.textContent = text; return n; };
  function mount(host, id) {
    id = id || host.dataset.app; const me = APPS[id]; if (!me || host.dataset.famMounted) return; host.dataset.famMounted = '1'; host.classList.add('fam-brand');
    const mark = el('span', { class: 'fam-mark', 'aria-hidden': 'true' }, me[0][0]);
    const title = el('span', { class: 'fam-title' }); title.append(el('b', {}, me[0]), el('small', {}, me[1]));
    const tools = el('div', { class: 'fam-tools' });
    const sw = el('details', { class: 'fam-switch' }); sw.append(el('summary', { title: 'Switch dashboard' }, 'Apps ▾'));
    const menu = el('nav', { class: 'fam-menu', 'aria-label': 'Dashboards' });
    for (const k in APPS) { const a = el('a', { href: url(k) }); a.append(el('span', {}, APPS[k][0]), el('small', {}, k === id ? 'current' : ':' + APPS[k][2])); if (k === id) a.setAttribute('aria-current', 'true'); menu.append(a); }
    sw.append(menu);
    // carry the chosen theme to the other dashboards (each runs on its own origin, so storage is not shared)
    sw.addEventListener('toggle', () => { if (!sw.open) return; menu.querySelectorAll('a').forEach((a, i) => { const u = new URL(url(Object.keys(APPS)[i])); if (pref() !== 'system') u.searchParams.set('theme', pref()); a.href = u.href; }); });
    const th = el('button', { type: 'button', class: 'fam-theme' });
    th.onclick = () => { const dark = root.classList.contains('dark'); localStorage.setItem(KEY, dark ? 'light' : 'dark'); apply(); };
    tools.append(sw, th); host.append(mark, title, tools); apply();
    document.addEventListener('click', e => { if (sw.open && !sw.contains(e.target)) sw.open = false; });
    sw.addEventListener('keydown', e => { if (e.key === 'Escape' && sw.open) { sw.open = false; sw.firstChild.focus(); } });
  }
  const auto = () => document.querySelectorAll('[data-family-slot]').forEach(h => mount(h));
  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', auto) : auto();
  window.Family = { mount, apps: APPS };
})();
