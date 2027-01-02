// Feeds tab: RSS/Atom reader + learning-resource manager. Routes: #feeds[/<view>[/<arg>]] with view = all|latest|unread|later|bookmarks|favorites|library|cat|feed|manage|activity.
// All data lives on the server (/api/feeds/*, learning/feeds/); the browser holds only the current page of 50 articles, so thousands of feeds stay responsive.
// Article HTML arrives sanitized (allowlist) from the server; everything else is rendered with textContent.
(() => {
  const PAGE = 50, VIEWS = [['all', 'All Articles'], ['latest', 'Latest'], ['unread', 'Unread'], ['later', 'Read Later'], ['bookmarks', 'Bookmarks'], ['favorites', 'Favorites'], ['library', 'Saved to Library']];
  const S = { q: '', status: '', sort: 'new', rows: [], total: 0, sel: null, detail: null, timer: null, tree: null, sync: null, key: '', topic: '' };
  const api = async (path, method = 'GET', body, raw) => { const r = await fetch(`/api/feeds${path}`, { method, headers: raw ? {} : { 'content-type': 'application/json' }, body: raw ? body : body === undefined ? undefined : JSON.stringify(body) }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`); return j; };
  const ago = (iso) => { if (!iso) return 'never'; const m = Math.round((Date.now() - new Date(iso)) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(iso).toLocaleDateString(); };
  const day = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '');
  const debounce = (fn, ms = 250) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

  window.FeedsView = async function FeedsView({ main, el, setCrumbs, toast, view = 'all', arg = '' }) {
    clearInterval(S.timer); main.classList.add('feeds'); main.classList.remove('reading');
    view = view || 'all'; arg = decodeURIComponent(arg || '');
    const viewName = (VIEWS.find((v) => v[0] === view) || [])[1] || (view === 'cat' ? (arg || 'Uncategorized') : view === 'feed' ? 'Feed' : view === 'manage' ? 'Manage subscriptions' : view === 'activity' ? 'Reading activity' : 'All Articles');
    setCrumbs(['Overview', '#overview'], ['Feeds', '#feeds/all'], [viewName]);
    const key = `${view}/${arg}`; if (S.key !== key) { S.key = key; S.sel = null; S.detail = null; S.rows = []; S.total = 0; S.topic = ''; }
    const root = el('div', { class: 'feeds-app' }), rail = el('nav', { class: 'feeds-rail', 'aria-label': 'Feeds' }), pane = el('div', { class: 'feeds-pane' });
    root.append(rail, pane); main.replaceChildren(root);
    const alive = () => document.body.contains(root);

    // ---------- rail ----------
    const drawRail = () => {
      const t = S.tree; if (!t) return rail.replaceChildren(el('p', { class: 'fam-skeleton', style: 'width:80%' }));
      const a = (href, text, n, on) => el('a', { href, ...(on ? { 'aria-current': 'page' } : {}) }, el('span', {}, text), n ? el('small', {}, String(n)) : null);
      const counts = { all: t.views.all, latest: t.views.latest, unread: t.views.unread, later: t.views.later, bookmarks: t.views.bookmarks, favorites: t.views.favorites, library: t.views.library };
      rail.replaceChildren(...VIEWS.map(([v, l]) => a(`#feeds/${v}`, l, v === 'unread' || v === 'latest' ? counts[v] : counts[v], view === v)), el('div', { class: 'grp' }, 'Categories'),
        ...(t.categories.length ? t.categories.map((c) => a(`#feeds/cat/${encodeURIComponent(c.name)}`, c.name || 'Uncategorized', c.unread, view === 'cat' && arg === c.name)) : [el('p', { class: 'sub' }, 'No categories yet.')]),
        el('div', { class: 'grp' }, 'Tools'), a('#feeds/manage', 'Subscriptions', t.subscriptions, view === 'manage'), a('#feeds/activity', 'Activity', 0, view === 'activity'));
    };
    const loadTree = async () => { try { S.tree = await api('/tree'); } catch (e) { toast(`Feeds: ${e.message}`, 'error'); } if (alive()) drawRail(); };

    // ---------- sync status / refresh ----------
    const syncLine = el('span', { class: 'feeds-sync', role: 'status', 'aria-live': 'polite' });
    const drawSync = () => { const s = S.sync; if (!s) return; syncLine.textContent = s.running ? `Syncing ${s.done}/${s.total}${s.failed ? ` · ${s.failed} failed` : ''}…` : `Last successful update: ${s.lastSuccess ? ago(s.lastSuccess) : 'none yet'}${s.autoSync ? ` · auto every ${s.intervalMin} min` : ' · auto sync off'}`; };
    let wasRunning = false;
    const pollSync = async () => { if (!alive()) return clearInterval(S.timer); try { S.sync = await api('/status'); } catch { return; } drawSync(); if (wasRunning && !S.sync.running) { await loadTree(); if (view !== 'manage' && view !== 'activity') reload(); } wasRunning = S.sync.running; clearInterval(S.timer); S.timer = setInterval(pollSync, S.sync.running ? 2000 : 30000); };
    const refreshBtn = (body, label = 'Refresh') => el('button', { class: 'primary', onclick: async (e) => { e.target.disabled = true; try { const r = await api('/refresh', 'POST', body); toast(r.queued ? `Refreshing ${r.queued} feed(s)…` : 'Nothing to refresh (already queued or no enabled feeds)'); await pollSync(); } catch (x) { toast(x.message, 'error'); } e.target.disabled = false; } }, label);

    // ---------- article list + reader ----------
    const filters = () => { const p = new URLSearchParams({ view: ['cat', 'feed'].includes(view) ? 'all' : view, sort: S.sort, limit: PAGE, offset: S.rows.length }); if (view === 'cat') p.set('cat', arg); if (view === 'feed') p.set('feed', arg); if (S.q) p.set('q', S.q); if (S.status) p.set('status', S.status); if (S.topic) p.set('topic', S.topic); return p; };
    const list = el('ul', { class: 'feeds-list', 'aria-label': 'Articles' }), more = el('button', { class: 'feeds-more', hidden: '' }, 'Load more'), count = el('span', { class: 'sub' }), reader = el('article', { class: 'feeds-reader', 'aria-live': 'polite' });
    const flags = (r) => [r.read ? null : el('i', { class: 'dot', title: 'Unread' }), r.later ? el('span', { title: 'Read later' }, '⏱') : null, r.bookmark ? el('span', { title: 'Bookmarked' }, '🔖') : null, r.fav ? el('span', { title: 'Favorite' }, '★') : null, r.saved ? el('span', { title: `Library: ${r.topic}` }, '📚') : null].filter(Boolean);
    const rowEl = (r) => {
      const li = el('li', { class: `feeds-row${r.read ? ' read' : ''}${S.sel === r.id ? ' sel' : ''}`, 'data-id': r.id }), b = el('button', { class: 'feeds-item', onclick: () => open(r.id) }, el('span', { class: 'ft' }, r.title || '(untitled)'), el('span', { class: 'fm' }, `${r.feedTitle} · ${day(r.date)}`, ...flags(r)), el('span', { class: 'fs' }, r.summary));
      li.append(b); return li;
    };
    const drawCount = () => { count.textContent = S.total ? `${S.rows.length} of ${S.total} articles` : ''; more.hidden = S.rows.length >= S.total; };
    const reload = async () => {
      S.rows = []; list.replaceChildren(el('li', {}, el('p', { class: 'fam-skeleton', style: 'width:70%' }))); await page(true);
    };
    const page = async (first) => {
      try { const r = await api(`/articles?${filters()}`); if (!alive()) return; S.total = r.total; S.rows.push(...r.rows); if (first) list.replaceChildren(); list.append(...r.rows.map(rowEl)); if (first && !S.rows.length) list.replaceChildren(el('li', { class: 'fam-empty' }, view === 'unread' ? 'You are all caught up.' : S.q || S.status ? 'No articles match the filters.' : view === 'all' || view === 'latest' ? 'No articles yet. Import an OPML file under Subscriptions, then refresh.' : 'Nothing here yet.')); drawCount(); }
      catch (e) { list.replaceChildren(el('li', { class: 'fam-empty', role: 'alert' }, `Could not load articles: ${e.message}`)); }
    };
    more.onclick = () => page(false);
    const patch = async (id, p, redraw = true) => { try { const r = await api(`/article/${id}`, 'PATCH', p); const i = S.rows.findIndex((x) => x.id === id); if (i >= 0) { S.rows[i] = r.row; const n = rowEl(r.row); list.children[i].replaceWith(n); } if (S.detail && S.detail.id === id) { S.detail = { ...S.detail, ...r.row, ...('note' in p ? { note: r.note } : {}) }; if (redraw) drawReader(); } loadTree(); return r; } catch (e) { toast(`Not saved: ${e.message}`, 'error'); } };
    const open = async (id) => {
      S.sel = id; list.querySelectorAll('.feeds-row').forEach((n) => n.classList.toggle('sel', n.dataset.id === id)); root.classList.add('reading-article');
      reader.replaceChildren(el('p', { class: 'fam-skeleton', style: 'width:60%' }));
      try { S.detail = await api(`/article/${id}`); } catch (e) { return reader.replaceChildren(el('p', { class: 'fam-empty', role: 'alert' }, e.message)); }
      drawReader(); if (!S.detail.read) patch(id, { read: true }); // opening counts as reading; "Mark unread" undoes it
    };
    const topicInput = el('input', { type: 'text', list: 'feed-topics', placeholder: 'Learning topic (e.g. Rust)', 'aria-label': 'Learning topic', maxlength: '80' }), topicList = el('datalist', { id: 'feed-topics' });
    const drawReader = () => {
      const d = S.detail; if (!d) return reader.replaceChildren(el('p', { class: 'fam-empty' }, 'Select an article to read it here.'));
      const t = (on, label, key, icon) => el('button', { 'aria-pressed': String(on), class: on ? 'on' : '', onclick: () => patch(d.id, { [key]: !on }) }, `${icon} ${label}`);
      const body = el('div', { class: 'feed-body' }); if (d.html) body.innerHTML = d.html; else body.append(el('p', {}, d.summary || 'No preview available.')); // server-sanitized allowlist HTML
      const note = el('textarea', { rows: '3', placeholder: 'Personal notes…', 'aria-label': 'Personal notes', maxlength: '20000' }); note.value = d.note || '';
      const saveNote = debounce(() => patch(d.id, { note: note.value }, false), 600); note.oninput = saveNote; note.onblur = () => patch(d.id, { note: note.value }, false); // saved in place: redrawing would eat the click that caused the blur
      topicInput.value = d.topic || ''; api('/topics').then((r) => topicList.replaceChildren(...r.topics.map((x) => el('option', { value: x.name })))).catch(() => {});
      reader.replaceChildren(
        el('button', { class: 'feeds-back', onclick: () => root.classList.remove('reading-article') }, '← Back to list'),
        el('h2', {}, el('a', { href: d.link || '#', target: '_blank', rel: 'noopener noreferrer' }, d.title || '(untitled)')),
        el('p', { class: 'sub' }, el('a', { href: `#feeds/feed/${d.feed}` }, d.feedTitle), ` · ${d.author ? `${d.author} · ` : ''}${d.date ? new Date(d.date).toLocaleString() : ''} · `, el('b', {}, d.read ? 'Read' : 'Unread')),
        el('div', { class: 'toolbar feeds-actions' }, el('button', { onclick: () => patch(d.id, { read: !d.read }) }, d.read ? '○ Mark unread' : '● Mark read'), t(d.later, 'Read later', 'later', '⏱'), t(d.bookmark, 'Bookmark', 'bookmark', '🔖'), t(d.fav, 'Favorite', 'fav', '★'), d.link ? el('a', { class: 'btn', href: d.link, target: '_blank', rel: 'noopener noreferrer' }, 'Open original ↗') : null),
        body, d.full ? null : (d.link ? el('p', { class: 'sub' }, 'This feed only provides a summary. ', el('a', { href: d.link, target: '_blank', rel: 'noopener noreferrer' }, 'Read the full article on the original site ↗')) : null),
        el('section', { class: 'feeds-learn', 'aria-label': 'Learning' }, el('h3', {}, 'Learning'), note,
          el('div', { class: 'toolbar' }, topicInput, topicList, el('button', { class: 'primary', onclick: async () => { const v = topicInput.value.trim(); if (!v) return toast('Enter a learning topic first', 'error'); await patch(d.id, { topic: v }); toast(`Saved to Learning Library under “${v}”`, 'ok'); } }, d.saved ? 'Update topic' : 'Save to Library'), d.saved ? el('button', { onclick: () => patch(d.id, { topic: '' }) }, 'Remove from Library') : null)));
    };

    // ---------- views ----------
    const articlesView = async () => {
      const search = el('input', { type: 'search', placeholder: 'Search articles…', 'aria-label': 'Search articles', value: S.q });
      search.oninput = debounce(() => { S.q = search.value.trim(); reload(); });
      const status = el('select', { 'aria-label': 'Reading status' }, ...[['', 'All statuses'], ['unread', 'Unread'], ['read', 'Read']].map(([v, l]) => el('option', { value: v }, l))); status.value = S.status; status.onchange = () => { S.status = status.value; reload(); };
      const sort = el('select', { 'aria-label': 'Sort by publication date' }, el('option', { value: 'new' }, 'Newest first'), el('option', { value: 'old' }, 'Oldest first')); sort.value = S.sort; sort.onchange = () => { S.sort = sort.value; reload(); };
      const src = el('input', { type: 'search', list: 'feed-sources', placeholder: 'Source…', 'aria-label': 'Filter by source' }), srcList = el('datalist', { id: 'feed-sources' });
      src.oninput = debounce(async () => { try { const r = await api(`/subscriptions?limit=20&q=${encodeURIComponent(src.value)}`); srcList.replaceChildren(...r.rows.map((x) => el('option', { value: x.title, 'data-id': x.id }))); const hit = r.rows.find((x) => x.title === src.value); if (hit) location.hash = `#feeds/feed/${hit.id}`; } catch { /* ignore */ } });
      const markAll = el('button', { onclick: async () => { if (!S.total || !confirm(`Mark all matching articles as read (${view === 'unread' || S.status === 'unread' ? S.total : 'unread ones in this view'})?`)) return; const b = { view: ['cat', 'feed'].includes(view) ? 'all' : view }; if (view === 'cat') b.cat = arg; if (view === 'feed') b.feed = arg; if (S.q) b.q = S.q; try { const r = await api('/mark-read', 'POST', b); toast(`Marked ${r.marked} article(s) read`); loadTree(); reload(); } catch (e) { toast(e.message, 'error'); } } }, 'Mark all read');
      const refreshScope = view === 'feed' ? { feed: arg } : view === 'cat' ? { category: arg } : {};
      const topics = view === 'library' ? el('div', { class: 'chips', 'aria-label': 'Topics' }) : null;
      if (topics) api('/topics').then((r) => { const chip = (name, label) => el('button', { class: S.topic === name ? 'on' : '', 'aria-pressed': String(S.topic === name), onclick: () => { S.topic = name; topics.querySelectorAll('button').forEach((b) => b.classList.remove('on')); reload(); drawTopics(); } }, label); const drawTopics = () => topics.replaceChildren(chip('', 'All topics'), ...r.topics.map((x) => chip(x.name, `${x.name} (${x.count})`))); drawTopics(); }).catch(() => {});
      pane.replaceChildren(el('div', { class: 'toolbar feeds-bar' }, search, src, srcList, status, sort, refreshBtn(refreshScope), markAll), el('div', { class: 'feeds-meta' }, syncLine, count), topics,
        el('div', { class: 'feeds-split' }, el('div', { class: 'feeds-listwrap' }, list, more), reader));
      drawSync(); drawReader(); await reload(); if (S.sel && !S.detail) open(S.sel);
    };

    const manageView = async () => {
      const table = el('div'), report = el('div'), pg = { q: '', state: '', offset: 0 };
      const loadImports = async () => { const { imports } = await api('/imports'); const r = imports[0]; report.replaceChildren(...(r ? [el('h3', {}, `Last import (${ago(r.at)})`), el('div', { class: 'cards' }, ...[[r.found, 'Subscriptions found'], [r.added, 'Added'], [r.duplicates, `Duplicates skipped${r.categoriesMerged ? ` (${r.categoriesMerged} folder(s) merged)` : ''}`], [r.categories, 'Folders / categories'], [r.invalidCount, 'Failed to import']].map(([n, l]) => el('div', { class: 'card' }, el('div', { class: 'n' }, String(n)), el('div', { class: 'l' }, l)))), r.invalidCount ? el('details', { open: '' }, el('summary', {}, `${r.invalidCount} failed${r.invalid.length < r.invalidCount ? ` (showing first ${r.invalid.length})` : ''}`), el('ul', {}, ...r.invalid.map((x) => el('li', {}, `${x.title || '(no title)'} — ${x.url || 'no URL'}: `, el('b', {}, x.reason))))) : null] : [])); };
      const file = el('input', { type: 'file', accept: '.opml,.xml,text/xml,application/xml,text/x-opml', 'aria-label': 'OPML file' });
      const importBtn = el('button', { class: 'primary', onclick: async () => { if (!file.files[0]) return toast('Choose an OPML file first', 'error'); importBtn.disabled = true; try { const r = await api('/import', 'POST', await file.files[0].arrayBuffer(), true); toast(`Imported: ${r.added} added, ${r.duplicates} duplicate(s), ${r.invalidCount} failed`, r.invalidCount ? 'error' : 'ok'); file.value = ''; await loadImports(); loadTree(); drawTable(); pollSync(); } catch (e) { toast(`Import failed: ${e.message}`, 'error'); } importBtn.disabled = false; } }, 'Import OPML');
      const url = el('input', { type: 'url', placeholder: 'https://example.com/feed.xml', 'aria-label': 'Feed URL', style: 'min-width:260px' }), cat = el('input', { type: 'text', placeholder: 'Category (optional)', 'aria-label': 'Category' });
      const addBtn = el('button', { onclick: async () => { try { const r = await api('/subscriptions', 'POST', { url: url.value, category: cat.value }); toast(r.duplicate ? 'Already subscribed (category merged)' : 'Subscribed'); url.value = ''; loadTree(); drawTable(); if (!r.duplicate) refreshNew(); } catch (e) { toast(e.message, 'error'); } } }, 'Add feed');
      const refreshNew = () => api('/refresh', 'POST', {}).then(pollSync).catch(() => {});
      const search = el('input', { type: 'search', placeholder: 'Search subscriptions…', 'aria-label': 'Search subscriptions' }); search.oninput = debounce(() => { pg.q = search.value; pg.offset = 0; drawTable(); });
      const state = el('select', { 'aria-label': 'Filter by state' }, ...[['', 'All'], ['ok', 'Working'], ['failing', 'Failing'], ['pending', 'Not yet fetched'], ['disabled', 'Disabled'], ['hidden', 'Hidden']].map(([v, l]) => el('option', { value: v }, l))); state.onchange = () => { pg.state = state.value; pg.offset = 0; drawTable(); };
      const mutate = async (s, p, msg) => { try { await api(`/subscriptions/${s.id}`, 'PATCH', p); toast(msg); loadTree(); drawTable(); } catch (e) { toast(e.message, 'error'); } };
      const drawTable = async () => {
        try {
          const r = await api(`/subscriptions?limit=${PAGE}&offset=${pg.offset}&q=${encodeURIComponent(pg.q)}&state=${pg.state}`);
          table.replaceChildren(el('p', { class: 'sub' }, `${r.total} subscription(s)`), r.rows.length ? el('table', {}, el('thead', {}, el('tr', {}, ...['Feed', 'Categories', 'Status', 'Unread', 'Last update', ''].map((h) => el('th', {}, h)))), el('tbody', {}, ...r.rows.map((s) => el('tr', { class: s.enabled ? '' : 'muted' },
            el('td', {}, el('a', { href: `#feeds/feed/${s.id}` }, s.title), el('div', { class: 'sub', style: 'margin:0;word-break:break-all' }, s.xmlUrl)), el('td', {}, s.categories.join(', ') || '—'),
            el('td', {}, el('span', { class: `pill ${s.state}` }, s.state), s.hidden ? el('span', { class: 'pill' }, 'hidden') : null, s.lastError ? el('div', { class: 'sub', style: 'margin:0', title: s.lastError }, s.lastError.slice(0, 80)) : null), el('td', {}, String(s.unread)), el('td', {}, ago(s.lastOk)),
            el('td', { class: 'feeds-rowact' }, el('button', { title: 'Refresh this feed', onclick: async () => { await api('/refresh', 'POST', { feed: s.id }); pollSync(); } }, '↻'), el('button', { onclick: () => mutate(s, { enabled: !s.enabled }, s.enabled ? 'Disabled (no longer fetched)' : 'Enabled') }, s.enabled ? 'Disable' : 'Enable'), el('button', { onclick: () => mutate(s, { hidden: !s.hidden }, s.hidden ? 'Unhidden' : 'Hidden from All / Unread / Latest') }, s.hidden ? 'Unhide' : 'Hide'),
              el('button', { onclick: async () => { if (!confirm(`Unsubscribe from "${s.title}"? Its cached articles are removed; bookmarks, notes and Library items are kept.`)) return; try { await api(`/subscriptions/${s.id}`, 'DELETE'); toast('Unsubscribed'); loadTree(); drawTable(); } catch (e) { toast(e.message, 'error'); } } }, 'Unsubscribe'))))))
            : el('p', { class: 'fam-empty' }, r.total ? '' : 'No subscriptions match. Import an OPML file above.'),
            el('div', { class: 'toolbar' }, el('button', { disabled: pg.offset === 0 ? '' : null, onclick: () => { pg.offset = Math.max(0, pg.offset - PAGE); drawTable(); } }, '← Previous'), el('span', { class: 'sub', style: 'margin:0' }, r.total ? `${pg.offset + 1}–${Math.min(r.total, pg.offset + PAGE)}` : ''), el('button', { disabled: pg.offset + PAGE >= r.total ? '' : null, onclick: () => { pg.offset += PAGE; drawTable(); } }, 'Next →')));
        } catch (e) { table.replaceChildren(el('p', { class: 'fam-empty', role: 'alert' }, e.message)); }
      };
      pane.replaceChildren(el('h2', {}, 'Subscriptions'), el('p', { class: 'sub' }, 'Import the OPML file exported from Feedly (or any reader). Folders become categories; feeds already subscribed are detected and skipped. Import more files any time.'),
        el('div', { class: 'toolbar' }, file, importBtn, el('a', { class: 'btn', href: '/api/feeds/opml', download: '' }, 'Export OPML'), refreshBtn({}, 'Refresh all'), refreshBtn({ failedOnly: true }, 'Retry failed'), syncLine), report,
        el('h3', {}, 'Add a feed'), el('div', { class: 'toolbar' }, url, cat, addBtn), el('h3', {}, 'All subscriptions'), el('div', { class: 'toolbar' }, search, state), table);
      drawSync(); loadImports().catch(() => {}); drawTable();
    };

    const activityView = async () => {
      pane.replaceChildren(el('h2', {}, 'Reading activity'), el('p', { class: 'fam-skeleton', style: 'width:40%' }));
      try {
        const s = await api('/stats'), max = Math.max(1, ...s.byDay.map((d) => d.read)), card = (n, l) => el('div', { class: 'card' }, el('div', { class: 'n' }, String(n)), el('div', { class: 'l' }, l));
        pane.replaceChildren(el('h2', {}, 'Reading activity'), el('p', { class: 'sub' }, 'Stored in learning/feeds/state.json.'),
          el('div', { class: 'cards' }, card(s.readToday, 'Read today'), card(s.readWeek, 'Read in the last 7 days'), card(`${s.streak} d`, 'Reading streak'), card(s.totalRead, 'Articles read in total'), card(s.unread, 'Unread'), card(s.library, 'Saved to Library'), card(`${s.enabled} / ${s.subscriptions}`, 'Active subscriptions'), card(s.failing, 'Feeds failing')),
          el('h3', {}, 'Last 14 days'), el('div', { class: 'bars', role: 'img', 'aria-label': `Articles read per day: ${s.byDay.map((d) => `${d.day} ${d.read}`).join(', ')}` }, ...s.byDay.map((d) => el('div', { class: 'bar-col', title: `${d.day}: ${d.read} read, ${d.saved} saved` }, el('i', { style: `height:${Math.round((d.read / max) * 100)}%` }), el('small', {}, d.day.slice(8))))),
          el('h3', {}, 'Library topics'), s.topics.length ? el('div', { class: 'chips' }, ...s.topics.map((t) => el('a', { class: 'btn', href: '#feeds/library', onclick: () => { S.topic = t.name; S.key = ''; } }, `${t.name} (${t.count})`))) : el('p', { class: 'fam-empty' }, 'No articles saved to the Library yet.'),
          el('h3', {}, 'Recently read'), s.recent.length ? el('ul', {}, ...s.recent.map((r) => el('li', {}, r.title, el('span', { class: 'sub' }, ` — ${r.feedTitle} · ${ago(r.at)}`)))) : el('p', { class: 'fam-empty' }, 'Nothing read yet.'));
      } catch (e) { pane.replaceChildren(el('p', { class: 'fam-empty', role: 'alert' }, e.message)); }
    };

    drawRail(); loadTree(); pollSync();
    if (view === 'manage') await manageView(); else if (view === 'activity') await activityView(); else await articlesView();
  };
})();
