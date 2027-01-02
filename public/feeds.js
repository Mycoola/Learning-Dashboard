// Feeds tab: RSS/Atom reader + learning-resource manager. Routes: #feeds[/<view>[/<arg>]] with view = all|today|unread|later|recent|bookmarks|favorites|library|cat|feed|discover|manage|activity.
// All data lives on the server (/api/feeds/*, learning/feeds/); the browser holds only the current page of 50 articles, so thousands of feeds stay responsive.
// Article HTML arrives sanitized (allowlist) from the server; everything else is rendered with textContent. Discover/Manage live in feeds-manage.js.
(() => {
  const PAGE = 50, VIEWS = [['all', 'All Articles'], ['today', 'Today'], ['unread', 'Unread'], ['later', 'Read Later'], ['recent', 'Recently Read'], ['bookmarks', 'Bookmarks'], ['favorites', 'Favorites'], ['library', 'Saved to Library']];
  const LS = { get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } } }; // UI preferences only; all data is on the server
  const saved = (() => { try { return JSON.parse(sessionStorage.getItem('feeds.filters')) || {}; } catch { return {}; } })();
  const S = { q: saved.q || '', status: saved.status || '', sort: saved.sort || 'new', track: saved.track || '', rows: [], total: 0, sel: null, detail: null, timer: null, tree: null, sync: null, key: '', topic: '', tracks: null, sources: new Map(), contentSearched: false,
    open: new Set(LS.get('feeds.open', [])), prefs: { font: 'sans', size: 17, width: 'medium', theme: 'app', ...LS.get('feeds.reader', {}) }, kbd: null };
  const keepFilters = () => { try { sessionStorage.setItem('feeds.filters', JSON.stringify({ q: S.q, status: S.status, sort: S.sort, track: S.track })); } catch { /* ignore */ } };
  const api = async (path, method = 'GET', body, raw) => { const r = await fetch(`/api/feeds${path}`, { method, headers: raw ? {} : { 'content-type': 'application/json' }, body: raw ? body : body === undefined ? undefined : JSON.stringify(body) }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`); return j; };
  const ago = (iso) => { if (!iso) return 'never'; const m = Math.round((Date.now() - new Date(iso)) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(iso).toLocaleDateString(); };
  const day = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '');
  const debounce = (fn, ms = 250) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  const typing = (t) => t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable);

  window.FeedsView = async function FeedsView({ main, setCrumbs, toast, view = 'all', arg = '' }) {
    const el = window.FeedsKit.h, put = window.FeedsKit.put; // null-safe element helpers (see feeds-manage.js)
    clearInterval(S.timer); document.removeEventListener('keydown', S.kbd); S.kbd = null; main.classList.add('feeds'); main.classList.remove('reading');
    view = view || 'all'; arg = decodeURIComponent(arg || '');
    const viewName = (VIEWS.find((v) => v[0] === view) || [])[1] || (view === 'cat' ? (arg || 'Uncategorized') : view === 'feed' ? 'Feed' : view === 'manage' ? 'Manage Feeds' : view === 'discover' ? 'Discover Feeds' : view === 'activity' ? 'Reading activity' : 'All Articles');
    setCrumbs(['Overview', '#overview'], ['Feeds', '#feeds/all'], [viewName]);
    const key = `${view}/${arg}`; if (S.key !== key) { S.key = key; S.sel = null; S.detail = null; S.rows = []; S.total = 0; S.topic = ''; }
    const root = el('div', { class: `feeds-app${LS.get('feeds.rail', true) ? '' : ' rail-collapsed'}` }), rail = el('nav', { class: 'feeds-rail', 'aria-label': 'Feeds' }), pane = el('div', { class: 'feeds-pane' });
    const railToggle = el('button', { class: 'feeds-railtoggle', 'aria-expanded': String(!root.classList.contains('rail-collapsed')), 'aria-controls': 'feeds-rail', title: 'Show or hide the feed list', onclick: () => { const c = root.classList.toggle('rail-collapsed'); railToggle.setAttribute('aria-expanded', String(!c)); LS.set('feeds.rail', !c); } }, '☰ Feeds');
    rail.id = 'feeds-rail'; root.append(rail, pane); put(main, root);
    const alive = () => document.body.contains(root);

    // A server started before the Feeds code was merged has no /api/feeds routes: say so instead of "not found" everywhere.
    try { S.sync = await api('/status'); } catch (e) {
      if (/not found/i.test(e.message)) return put(pane, el('div', { class: 'fam-empty', role: 'alert' }, el('b', {}, 'The dashboard server is running an older version that has no Feeds API.'), el('p', {}, 'Restart it (the restart control in the top bar, or stop it and run `npm start`), then reload this page. Your data is untouched.')));
    }

    // ---------- rail: views, Discover, My Feeds (categories → sources, collapsible), Manage ----------
    const link = (href, text, n, on, cls = '') => el('a', { href, class: cls, 'aria-current': on ? 'page' : null }, el('span', {}, text), n ? el('small', {}, String(n)) : null);
    const toggleCat = async (name) => { S.open.has(name) ? S.open.delete(name) : S.open.add(name); LS.set('feeds.open', [...S.open]); drawRail(); };
    const loadSources = async (name) => { try { S.sources.set(name, (await api(`/subscriptions?limit=200&cat=${encodeURIComponent(name)}`)).rows); } catch { S.sources.set(name, []); } if (alive()) drawRail(); };
    const drawRail = () => {
      const t = S.tree; if (!t) return put(rail, el('p', { class: 'fam-skeleton', style: 'width:80%' }));
      const counts = { all: t.views.all, today: t.views.today, unread: t.views.unread, later: t.views.later, bookmarks: t.views.bookmarks, favorites: t.views.favorites, library: t.views.library };
      const catRow = (c) => {
        const open = S.open.has(c.name), srcs = open ? S.sources.get(c.name) : null; if (open && !srcs && !S.sources.has(c.name)) { S.sources.set(c.name, null); loadSources(c.name); }
        return el('div', { class: 'feeds-cat' }, el('div', { class: 'feeds-cathead' }, el('button', { class: 'feeds-caret', 'aria-expanded': String(open), 'aria-label': `${open ? 'Collapse' : 'Expand'} ${c.name || 'Uncategorized'}`, onclick: () => toggleCat(c.name) }, open ? '▾' : '▸'), link(`#feeds/cat/${encodeURIComponent(c.name)}`, c.name || 'Uncategorized', c.unread, view === 'cat' && arg === c.name)),
          open ? el('div', { class: 'feeds-srcs' }, ...(srcs || []).map((s) => link(`#feeds/feed/${s.id}`, s.title, s.unread, view === 'feed' && arg === s.id, s.enabled ? (s.state === 'failing' ? 'failing' : '') : 'off')), srcs && !srcs.length ? el('p', { class: 'sub' }, 'No feeds here yet.') : null, !srcs ? el('p', { class: 'fam-skeleton', style: 'width:70%' }) : null) : null);
      };
      put(rail, el('div', { class: 'grp' }, 'Read'), ...VIEWS.map(([v, l]) => link(`#feeds/${v}`, l, counts[v], view === v)), el('div', { class: 'grp' }, 'Sources'), link('#feeds/discover', 'Discover Feeds', 0, view === 'discover'),
        el('div', { class: 'grp' }, `My Feeds (${t.subscriptions})`), ...(t.categories.length ? t.categories.map(catRow) : [el('p', { class: 'sub' }, 'No feeds yet. Discover feeds or import an OPML file.')]),
        el('div', { class: 'grp' }, 'Tools'), link('#feeds/manage', 'Manage Feeds', 0, view === 'manage'), link('#feeds/activity', 'Activity', 0, view === 'activity'));
    };
    const loadTree = async () => { S.sources.clear(); try { S.tree = await api('/tree'); } catch (e) { toast(`Feeds: ${e.message}`, 'error'); } if (alive()) drawRail(); };

    // ---------- sync status / refresh ----------
    const syncLine = el('span', { class: 'feeds-sync', role: 'status', 'aria-live': 'polite' });
    const drawSync = () => { const s = S.sync; if (!s) return; syncLine.textContent = s.running ? `Syncing ${s.done}/${s.total}${s.added ? ` · ${s.added} new` : ''}${s.failed ? ` · ${s.failed} failed` : ''}…` : `Last successful update: ${s.lastSuccess ? ago(s.lastSuccess) : 'none yet'}${s.finishedAt && s.added ? ` · ${s.added} new in last run` : ''}${s.failed ? ` · ${s.failed} failed` : ''}${s.autoSync ? ` · auto every ${s.intervalMin} min` : ' · auto sync off'}`; };
    let wasRunning = false;
    const pollSync = async () => { if (!alive()) return clearInterval(S.timer); try { S.sync = await api('/status'); } catch { return; } drawSync(); if (wasRunning && !S.sync.running) { await loadTree(); if (!['manage', 'activity', 'discover'].includes(view)) reload(); } wasRunning = S.sync.running; clearInterval(S.timer); S.timer = setInterval(pollSync, S.sync.running ? 2000 : 30000); };
    const refreshBtn = (body, label = 'Refresh') => el('button', { class: 'primary', onclick: async (e) => { const b = e.currentTarget; b.disabled = true; try { const r = await api('/refresh', 'POST', body); toast(r.queued ? `Refreshing ${r.queued} feed(s)…` : 'Nothing to refresh (already queued or no enabled feeds)'); await pollSync(); } catch (x) { toast(x.message, 'error'); } b.disabled = false; } }, label);
    const kit = { ...window.FeedsKit, api, ago, day, debounce, toast, loadTree, pollSync, refreshBtn, syncLine };

    // ---------- article list + reader ----------
    const filters = () => { const p = new URLSearchParams({ view: ['cat', 'feed'].includes(view) ? 'all' : view, sort: S.sort, limit: PAGE, offset: S.rows.length }); if (view === 'cat') p.set('cat', arg); if (view === 'feed') p.set('feed', arg); if (S.q) p.set('q', S.q); if (S.status) p.set('status', S.status); if (S.topic) p.set('topic', S.topic); if (S.track) p.set('track', S.track); return p; };
    const list = el('ul', { class: 'feeds-list', 'aria-label': 'Articles' }), more = el('button', { class: 'feeds-more', hidden: true }, 'Load more'), count = el('span', { class: 'sub' }), reader = el('article', { class: 'feeds-reader', 'aria-live': 'polite', tabindex: '-1' });
    const flags = (r) => [r.read ? null : el('i', { class: 'dot', title: 'Unread' }), r.later ? el('span', { title: 'Read later' }, '⏱') : null, r.bookmark ? el('span', { title: 'Bookmarked' }, '🔖') : null, r.fav ? el('span', { title: 'Favorite' }, '★') : null, r.saved ? el('span', { title: `Library: ${r.topic}` }, '📚') : null, r.track ? el('span', { title: 'Linked to a learning track' }, '🧭') : null].filter(Boolean);
    const rowEl = (r) => el('li', { class: `feeds-row${r.read ? ' read' : ''}${S.sel === r.id ? ' sel' : ''}`, 'data-id': r.id }, el('button', { class: 'feeds-item', onclick: () => open(r.id) },
      r.img ? el('img', { class: 'feeds-thumb', src: r.img, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', onerror: (e) => e.target.remove() }) : null,
      el('span', { class: 'fbody' }, el('span', { class: 'ft' }, r.title || '(untitled)'), el('span', { class: 'fm' }, `${r.feedTitle} · ${day(r.date)}`, ...flags(r)), el('span', { class: 'fs' }, r.summary))));
    const drawCount = () => { count.textContent = S.total ? `${S.rows.length} of ${S.total} articles${S.q ? (S.contentSearched ? ' · full text searched' : ' · title, summary, source and notes') : ''}` : ''; more.hidden = S.rows.length >= S.total; };
    const reload = async () => { S.rows = []; put(list, el('li', {}, el('p', { class: 'fam-skeleton', style: 'width:70%' }))); await page(true); };
    const page = async (first) => {
      try { const r = await api(`/articles?${filters()}`); if (!alive()) return; S.total = r.total; S.contentSearched = r.contentSearched; S.rows.push(...r.rows); if (first) put(list); list.append(...r.rows.map(rowEl)); if (first && !S.rows.length) put(list, el('li', { class: 'fam-empty' }, view === 'unread' ? 'You are all caught up.' : S.q || S.status || S.track ? 'No articles match the filters.' : view === 'all' || view === 'today' ? 'No articles yet. Import an OPML file or discover feeds, then refresh.' : view === 'recent' ? 'Articles you open appear here.' : 'Nothing here yet.')); drawCount(); }
      catch (e) { put(list, el('li', { class: 'fam-empty', role: 'alert' }, `Could not load articles: ${e.message}`)); }
    };
    more.onclick = () => page(false);
    const patch = async (id, p, redraw = true) => { try { const r = await api(`/article/${id}`, 'PATCH', p); const i = S.rows.findIndex((x) => x.id === id); if (i >= 0 && list.children[i]) { S.rows[i] = r.row; list.children[i].replaceWith(rowEl(r.row)); } if (S.detail && S.detail.id === id) { S.detail = { ...S.detail, ...r.row, ...('note' in p ? { note: r.note } : {}) }; if (redraw) drawReader(); } loadTree(); return r; } catch (e) { toast(`Not saved: ${e.message}`, 'error'); } };
    const open = async (id) => {
      S.sel = id; list.querySelectorAll('.feeds-row').forEach((n) => n.classList.toggle('sel', n.dataset.id === id)); root.classList.add('reading-article');
      const cur = list.querySelector(`.feeds-row[data-id="${id}"]`); if (cur) cur.scrollIntoView({ block: 'nearest' });
      put(reader, el('p', { class: 'fam-skeleton', style: 'width:60%' }));
      try { S.detail = await api(`/article/${id}`); } catch (e) { return put(reader, el('p', { class: 'fam-empty', role: 'alert' }, e.message)); }
      drawReader(); reader.scrollTop = 0; if (!S.detail.read) patch(id, { read: true }); // opening counts as reading; "Mark unread" undoes it
    };
    const step = async (d) => { // next/previous article in the list; loads the next page when the end of the loaded rows is reached
      let i = S.rows.findIndex((x) => x.id === S.sel) + d; if (i < 0) return; if (i >= S.rows.length && S.rows.length < S.total) { await page(false); }
      if (S.rows[i]) open(S.rows[i].id); else toast('No more articles');
    };
    const applyPrefs = () => { const p = S.prefs; reader.dataset.font = p.font; reader.dataset.width = p.width; reader.dataset.rt = p.theme; reader.style.setProperty('--rs', `${p.size}px`); };
    const setPref = (k, v) => { S.prefs[k] = v; LS.set('feeds.reader', S.prefs); applyPrefs(); };
    const prefsMenu = () => {
      const sel = (label, k, opts) => el('label', {}, label, el('select', { 'aria-label': label, onchange: (e) => setPref(k, e.target.value) }, ...opts.map(([v, l]) => el('option', { value: v, selected: S.prefs[k] === v }, l))));
      return el('details', { class: 'fd-menu feeds-prefs' }, el('summary', { class: 'btn', title: 'Reader settings' }, 'Aa'), el('div', { class: 'fd-pop' }, sel('Font', 'font', [['sans', 'Sans-serif'], ['serif', 'Serif'], ['mono', 'Monospace']]),
        el('div', { class: 'toolbar' }, el('span', {}, 'Size'), el('button', { 'aria-label': 'Smaller text', onclick: () => setPref('size', Math.max(13, S.prefs.size - 1)) }, 'A−'), el('button', { 'aria-label': 'Larger text', onclick: () => setPref('size', Math.min(26, S.prefs.size + 1)) }, 'A+')),
        sel('Width', 'width', [['narrow', 'Narrow'], ['medium', 'Medium'], ['wide', 'Wide']]), sel('Theme', 'theme', [['app', 'Match dashboard'], ['light', 'Light'], ['dark', 'Dark'], ['sepia', 'Sepia']])));
    };
    const topicInput = el('input', { type: 'text', list: 'feed-topics', placeholder: 'Learning topic (e.g. Rust)', 'aria-label': 'Learning topic', maxlength: '80' }), topicList = el('datalist', { id: 'feed-topics' });
    const drawReader = () => {
      const d = S.detail; if (!d) return put(reader, el('p', { class: 'fam-empty' }, 'Select an article to read it here. Shortcuts: J/K next/previous, M read, B bookmark, L read later, F favorite, O open original, ? all shortcuts.'));
      const t = (on, label, key, icon) => el('button', { 'aria-pressed': String(on), class: on ? 'on' : '', onclick: () => patch(d.id, { [key]: !on }) }, `${icon} ${label}`);
      const body = el('div', { class: 'feed-body' }); if (d.html) body.innerHTML = d.html; else body.append(el('p', {}, d.summary || 'No preview available.')); // server-sanitized allowlist HTML
      const note = el('textarea', { rows: '3', placeholder: 'Personal notes…', 'aria-label': 'Personal notes', maxlength: '20000' }); note.value = d.note || '';
      const saveNote = debounce(() => patch(d.id, { note: note.value }, false), 600); note.oninput = saveNote; note.onblur = () => patch(d.id, { note: note.value }, false); // saved in place: redrawing would eat the click that caused the blur
      topicInput.value = d.topic || ''; api('/topics').then((r) => put(topicList, ...r.topics.map((x) => el('option', { value: x.name })))).catch(() => {});
      const track = el('select', { 'aria-label': 'Learning track', onchange: (e) => patch(d.id, { track: e.target.value }, false).then((r) => r && toast(e.target.value ? 'Linked to the learning track' : 'Track link removed', 'ok')) }, el('option', { value: '' }, 'No learning track'), ...(S.tracks || []).map((x) => el('option', { value: x.id, selected: d.track === x.id }, x.title)));
      const i = S.rows.findIndex((x) => x.id === d.id);
      put(reader, 
        el('div', { class: 'toolbar feeds-readbar' }, el('button', { class: 'feeds-back', onclick: () => root.classList.remove('reading-article') }, '← Back to list'), el('button', { 'aria-label': 'Previous article (K)', title: 'Previous (K)', disabled: i <= 0, onclick: () => step(-1) }, '↑ Prev'), el('button', { 'aria-label': 'Next article (J)', title: 'Next (J)', disabled: i < 0 || (i >= S.rows.length - 1 && S.rows.length >= S.total), onclick: () => step(1) }, 'Next ↓'), el('span', { class: 'spacer' }), prefsMenu()),
        el('h2', {}, el('a', { href: d.link || '#', target: '_blank', rel: 'noopener noreferrer' }, d.title || '(untitled)')),
        el('p', { class: 'sub' }, el('a', { href: `#feeds/feed/${d.feed}` }, d.feedTitle), ` · ${d.author ? `${d.author} · ` : ''}${d.date ? new Date(d.date).toLocaleString() : ''} · `, el('b', {}, d.read ? 'Read' : 'Unread')),
        el('div', { class: 'toolbar feeds-actions' }, el('button', { onclick: () => patch(d.id, { read: !d.read }) }, d.read ? '○ Mark unread' : '● Mark read'), t(d.later, 'Read later', 'later', '⏱'), t(d.bookmark, 'Bookmark', 'bookmark', '🔖'), t(d.fav, 'Favorite', 'fav', '★'), d.link ? el('a', { class: 'btn', href: d.link, target: '_blank', rel: 'noopener noreferrer' }, 'Open original ↗') : null, d.link ? el('button', { onclick: () => window.FeedsKit.copy(d.link, toast) }, '⎘ Copy link') : null),
        body, d.full ? null : (d.link ? el('p', { class: 'sub feeds-excerpt' }, 'This feed only provides a summary. ', el('a', { class: 'btn', href: d.link, target: '_blank', rel: 'noopener noreferrer' }, 'Open original ↗')) : null),
        el('section', { class: 'feeds-learn', 'aria-label': 'Learning' }, el('h3', {}, 'Learning'), note,
          el('div', { class: 'toolbar' }, topicInput, topicList, el('button', { class: 'primary', onclick: async () => { const v = topicInput.value.trim(); if (!v) return toast('Enter a learning topic first', 'error'); await patch(d.id, { topic: v }); toast(`Saved to Learning Library under “${v}”`, 'ok'); } }, d.saved ? 'Update topic' : 'Save to Library'), d.saved ? el('button', { onclick: () => patch(d.id, { topic: '' }) }, 'Remove from Library') : null),
          S.tracks && S.tracks.length ? el('div', { class: 'toolbar' }, el('label', {}, 'Learning track '), track) : null));
      applyPrefs();
    };
    const helpKeys = [['J / ↓', 'Next article'], ['K / ↑', 'Previous article'], ['M', 'Mark read / unread'], ['B', 'Bookmark'], ['L', 'Read later'], ['F', 'Favorite'], ['O', 'Open original'], ['/', 'Search'], ['Shift+R', 'Refresh'], ['Esc', 'Back to list'], ['?', 'This help']];
    const showHelp = () => { const d = el('dialog', { class: 'fd-dialog', 'aria-label': 'Keyboard shortcuts' }, el('div', { class: 'fd-dhead' }, el('h3', {}, 'Keyboard shortcuts'), el('button', { 'aria-label': 'Close', onclick: () => d.close() }, '✕')), el('table', { class: 'fd-kv' }, el('tbody', {}, ...helpKeys.map(([k, v]) => el('tr', {}, el('th', { scope: 'row' }, el('kbd', {}, k)), el('td', {}, v)))))); d.onclose = () => d.remove(); document.body.append(d); d.showModal(); };
    const onKey = (ev) => {
      if (!alive()) return document.removeEventListener('keydown', S.kbd); if (ev.ctrlKey || ev.metaKey || ev.altKey || typing(ev.target) || document.querySelector('dialog[open]')) return;
      const d = S.detail, k = ev.key, act = (fn) => { ev.preventDefault(); fn(); };
      if (k === 'j' || k === 'ArrowDown') { if (ev.target.closest && ev.target.closest('.feeds-reader')) return; act(() => (S.sel ? step(1) : S.rows[0] && open(S.rows[0].id))); }
      else if (k === 'k' || k === 'ArrowUp') { if (ev.target.closest && ev.target.closest('.feeds-reader')) return; act(() => step(-1)); }
      else if (k === '/') act(() => { const s = pane.querySelector('input[type=search]'); if (s) s.focus(); });
      else if (k === '?') act(showHelp); else if (k === 'R') act(() => api('/refresh', 'POST', view === 'feed' ? { feed: arg } : view === 'cat' ? { category: arg } : {}).then(() => { toast('Refreshing…'); pollSync(); }));
      else if (k === 'Escape') root.classList.remove('reading-article');
      else if (d && k === 'm') act(() => patch(d.id, { read: !d.read })); else if (d && k === 'b') act(() => patch(d.id, { bookmark: !d.bookmark })); else if (d && k === 'l') act(() => patch(d.id, { later: !d.later })); else if (d && k === 'f') act(() => patch(d.id, { fav: !d.fav })); else if (d && k === 'o' && d.link) act(() => window.open(d.link, '_blank', 'noopener,noreferrer'));
    };

    // ---------- views ----------
    const articlesView = async () => {
      if (!S.tracks) api('/tracks').then((r) => { S.tracks = r.tracks; if (S.detail) drawReader(); }).catch(() => { S.tracks = []; });
      const search = el('input', { type: 'search', placeholder: 'Search articles…', 'aria-label': 'Search articles', value: S.q, oninput: debounce((e) => { S.q = e.target.value.trim(); keepFilters(); reload(); }) });
      const status = el('select', { 'aria-label': 'Reading status', onchange: (e) => { S.status = e.target.value; keepFilters(); reload(); } }, ...[['', 'All statuses'], ['unread', 'Unread'], ['read', 'Read']].map(([v, l]) => el('option', { value: v, selected: S.status === v }, l)));
      const sort = el('select', { 'aria-label': 'Sort articles', onchange: (e) => { S.sort = e.target.value; keepFilters(); reload(); } }, ...[['new', 'Newest first'], ['old', 'Oldest first'], ['source', 'Source A–Z'], ['title', 'Title A–Z']].map(([v, l]) => el('option', { value: v, selected: S.sort === v }, l)));
      const src = el('input', { type: 'search', list: 'feed-sources', placeholder: 'Source…', 'aria-label': 'Filter by source' }), srcList = el('datalist', { id: 'feed-sources' });
      src.oninput = debounce(async () => { try { const r = await api(`/subscriptions?limit=20&q=${encodeURIComponent(src.value)}`); put(srcList, ...r.rows.map((x) => el('option', { value: x.title }))); const hit = r.rows.find((x) => x.title === src.value); if (hit) location.hash = `#feeds/feed/${hit.id}`; } catch { /* ignore */ } });
      const trackSel = el('select', { 'aria-label': 'Filter by learning track', hidden: true, onchange: (e) => { S.track = e.target.value; keepFilters(); reload(); } });
      const markAll = el('button', { onclick: async () => { if (!S.total || !confirm(`Mark all matching articles as read (${view === 'unread' || S.status === 'unread' ? S.total : 'unread ones in this view'})?`)) return; const b = { view: ['cat', 'feed'].includes(view) ? 'all' : view }; if (view === 'cat') b.cat = arg; if (view === 'feed') b.feed = arg; if (S.q) b.q = S.q; if (S.track) b.track = S.track; try { const r = await api('/mark-read', 'POST', b); toast(`Marked ${r.marked} article(s) read`); loadTree(); reload(); } catch (e) { toast(e.message, 'error'); } } }, 'Mark all read');
      const refreshScope = view === 'feed' ? { feed: arg } : view === 'cat' ? { category: arg } : {};
      const topics = view === 'library' ? el('div', { class: 'chips', 'aria-label': 'Topics' }) : null;
      if (topics) api('/topics').then((r) => { const chip = (name, label) => el('button', { class: S.topic === name ? 'on' : '', 'aria-pressed': String(S.topic === name), onclick: () => { S.topic = name; reload(); drawTopics(); } }, label); const drawTopics = () => put(topics, chip('', 'All topics'), ...r.topics.map((x) => chip(x.name, `${x.name} (${x.count})`))); drawTopics(); }).catch(() => {});
      api('/tracks').then((r) => { if (!r.tracks.length) return; put(trackSel, el('option', { value: '' }, 'All tracks'), ...r.tracks.map((x) => el('option', { value: x.id, selected: S.track === x.id }, x.title))); trackSel.hidden = false; }).catch(() => {});
      const head = view === 'feed' ? el('h2', { class: 'feeds-h' }, 'Feed') : view === 'cat' ? el('h2', { class: 'feeds-h' }, arg || 'Uncategorized') : null;
      if (view === 'feed') api(`/subscriptions/${arg}`).then((s) => { put(head, s.title, ' ', el('small', { class: 'sub' }, s.htmlUrl ? el('a', { href: s.htmlUrl, target: '_blank', rel: 'noopener noreferrer' }, 'website ↗') : ''), ' ', el('button', { onclick: () => location.hash = '#feeds/manage' }, 'Manage')); }).catch(() => put(head, 'Feed not found'));
      put(pane, ...[railToggle, head, el('div', { class: 'toolbar feeds-bar' }, search, src, srcList, status, sort, trackSel, refreshBtn(refreshScope), markAll, el('button', { title: 'Keyboard shortcuts', 'aria-label': 'Keyboard shortcuts', onclick: showHelp }, '⌨')), el('div', { class: 'feeds-meta' }, syncLine, count), topics,
        el('div', { class: 'feeds-split' }, el('div', { class: 'feeds-listwrap' }, list, more), reader)].filter(Boolean));
      S.kbd = onKey; document.addEventListener('keydown', S.kbd); applyPrefs(); drawSync(); drawReader(); await reload(); if (S.sel && !S.detail) open(S.sel);
    };

    const activityView = async () => {
      put(pane, railToggle, el('h2', {}, 'Reading activity'), el('p', { class: 'fam-skeleton', style: 'width:40%' }));
      try {
        const s = await api('/stats'), max = Math.max(1, ...s.byDay.map((d) => d.read)), card = (n, l) => el('div', { class: 'card' }, el('div', { class: 'n' }, String(n)), el('div', { class: 'l' }, l));
        put(pane, railToggle, el('h2', {}, 'Reading activity'), el('p', { class: 'sub' }, 'Stored in learning/feeds/state.json.'),
          el('div', { class: 'cards' }, card(s.readToday, 'Read today'), card(s.readWeek, 'Read in the last 7 days'), card(`${s.streak} d`, 'Reading streak'), card(s.totalRead, 'Articles read in total'), card(s.unread, 'Unread'), card(s.library, 'Saved to Library'), card(`${s.enabled} / ${s.subscriptions}`, 'Active subscriptions'), card(s.failing, 'Feeds failing')),
          el('h3', {}, 'Last 14 days'), el('div', { class: 'bars', role: 'img', 'aria-label': `Articles read per day: ${s.byDay.map((d) => `${d.day} ${d.read}`).join(', ')}` }, ...s.byDay.map((d) => el('div', { class: 'bar-col', title: `${d.day}: ${d.read} read, ${d.saved} saved` }, el('i', { style: `height:${Math.round((d.read / max) * 100)}%` }), el('small', {}, d.day.slice(8))))),
          el('h3', {}, 'Library topics'), s.topics.length ? el('div', { class: 'chips' }, ...s.topics.map((t) => el('a', { class: 'btn', href: '#feeds/library', onclick: () => { S.topic = t.name; S.key = ''; } }, `${t.name} (${t.count})`))) : el('p', { class: 'fam-empty' }, 'No articles saved to the Library yet.'),
          el('h3', {}, 'Recently read'), s.recent.length ? el('ul', {}, ...s.recent.map((r) => el('li', {}, r.title, el('span', { class: 'sub' }, ` — ${r.feedTitle} · ${ago(r.at)}`)))) : el('p', { class: 'fam-empty' }, 'Nothing read yet.'));
      } catch (e) { put(pane, el('p', { class: 'fam-empty', role: 'alert' }, e.message)); }
    };

    drawRail(); loadTree(); pollSync();
    if (view === 'manage') { await window.FeedsManage.manage(kit, { pane }); pane.prepend(railToggle); }
    else if (view === 'discover') { await window.FeedsManage.discover(kit, { pane, arg }); pane.prepend(railToggle); }
    else if (view === 'activity') await activityView(); else await articlesView();
  };
})();
