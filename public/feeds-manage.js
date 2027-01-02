// Feeds tab, part 2: Discover Feeds and Manage Feeds (subscriptions, categories, OPML import/export, backup, sync settings).
// feeds.js owns the reader and hands this file a small "kit" (api, toast, tree refresh, sync controls). Everything here renders with textContent/attributes only;
// the only innerHTML in the Feeds tab is the server-sanitized article body in feeds.js.
(() => {
  // Element helper: null/false attributes are skipped (the dashboard's el() turns `disabled: null` into disabled="null"), on* are handlers, true is a bare attribute.
  const h = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const k in attrs) { const v = attrs[k]; if (v == null || v === false) continue; if (k.startsWith('on')) n[k] = v; else if (k === 'value') n.value = v; else n.setAttribute(k, v === true ? '' : v); }
    n.append(...kids.flat().filter((x) => x != null && x !== false)); return n;
  };
  // replaceChildren() turns null into the text "null"; put() drops null/false/nested-array holes like h() does.
  const put = (node, ...kids) => node.replaceChildren(...kids.flat().filter((x) => x != null && x !== false));
  const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
  const copy = async (text, toast) => { try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { const t = h('textarea', { value: text }); document.body.append(t); t.select(); try { document.execCommand('copy'); toast('Copied'); } catch { toast('Copy failed', 'error'); } t.remove(); } };
  const card = (n, l, cls = '') => h('div', { class: `card ${cls}` }, h('div', { class: 'n' }, String(n)), h('div', { class: 'l' }, l));
  const avatar = (f) => { const box = h('span', { class: 'fd-ico', 'aria-hidden': 'true' }, (f.title || '?').trim().charAt(0).toUpperCase()); const site = f.siteUrl || ''; if (/^https?:\/\//.test(site)) { const img = h('img', { src: `${new URL(site).origin}/favicon.ico`, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', width: 20, height: 20 }); img.onload = () => { box.textContent = ''; box.append(img); }; } return box; };
  const dialog = (title, body, { wide = false } = {}) => { const d = h('dialog', { class: `fd-dialog${wide ? ' wide' : ''}`, 'aria-label': title }, h('div', { class: 'fd-dhead' }, h('h3', {}, title), h('button', { 'aria-label': 'Close', onclick: () => d.close() }, '✕')), body); d.onclose = () => d.remove(); document.body.append(d); d.showModal(); return d; };

  // One discovery/collection result. `nested` cards (similar sources) skip the "Similar" button to keep the tree finite.
  function feedCard(kit, f, { cat = '', nested = false, pick = null, onChange = () => {} } = {}) {
    const { api, toast, loadTree } = kit, state = { subId: f.subId || null };
    const catIn = h('input', { type: 'text', list: 'feed-cats', placeholder: 'Category', 'aria-label': `Category for ${f.title}`, value: cat, maxlength: '120', class: 'fd-cat' });
    const follow = h('button', { class: 'primary' }), extra = h('div', { class: 'fd-extra' }), pill = h('span', { class: 'pill ok' }, 'Following');
    const draw = () => { follow.textContent = state.subId ? 'Unfollow' : 'Follow'; follow.classList.toggle('primary', !state.subId); pill.hidden = !state.subId; };
    follow.onclick = async () => {
      follow.disabled = true;
      try {
        if (state.subId) { if (!confirm(`Unfollow "${f.title}"? Its cached articles are removed; bookmarks, notes and Library items are kept.`)) { follow.disabled = false; return; } await api(`/subscriptions/${state.subId}`, 'DELETE'); state.subId = null; toast(`Unfollowed ${f.title}`); }
        else { const r = await api('/subscriptions', 'POST', { url: f.url, title: f.title, htmlUrl: f.siteUrl, description: f.description, category: catIn.value.trim() || undefined }); state.subId = r.id; toast(r.duplicate ? 'Already following (category merged)' : `Following ${f.title}`, 'ok'); }
        draw(); loadTree(); onChange(state);
      } catch (e) { toast(e.message, 'error'); }
      follow.disabled = false;
    };
    const showItems = (items) => put(extra, items.length ? h('ul', { class: 'fd-prev' }, ...items.map((i) => h('li', {}, i.link ? h('a', { href: i.link, target: '_blank', rel: 'noopener noreferrer' }, i.title) : i.title, h('span', { class: 'sub' }, ` ${i.date ? new Date(i.date).toLocaleDateString() : ''}`)))) : h('p', { class: 'sub' }, 'This feed has no articles yet.'));
    const preview = h('button', { 'aria-expanded': 'false', onclick: async (e) => {
      const b = e.currentTarget; if (b.getAttribute('aria-expanded') === 'true') { b.setAttribute('aria-expanded', 'false'); return put(extra); } b.setAttribute('aria-expanded', 'true');
      if (f.preview) return showItems(f.preview); put(extra, h('p', { class: 'fam-skeleton', style: 'width:60%' }));
      try { const p = await api(`/discover/preview?url=${encodeURIComponent(f.url)}`); f.preview = p.preview; showItems(p.preview); } catch (x) { put(extra, h('p', { class: 'fam-empty', role: 'alert' }, `Cannot preview: ${x.message}`)); }
    } }, 'Preview');
    const similar = nested ? null : h('button', { onclick: async (e) => { e.currentTarget.disabled = true; try { const r = await api(`/discover/similar?url=${encodeURIComponent(f.url)}${(f.topics || []).map((t) => `&topic=${encodeURIComponent(t)}`).join('')}`); put(extra, h('h4', {}, 'Similar sources'), r.feeds.length ? h('div', { class: 'fd-list nested' }, ...r.feeds.map((x) => feedCard(kit, x, { nested: true, cat: catIn.value }))) : h('p', { class: 'sub' }, 'No similar sources in the built-in directory.')); } catch (x) { toast(x.message, 'error'); } e.currentTarget.disabled = false; } }, 'Similar sources');
    const box = pick ? h('input', { type: 'checkbox', class: 'fd-pick', 'aria-label': `Select ${f.title}`, onchange: (e) => pick(f, e.target.checked) }) : null;
    const el = h('article', { class: 'fd-card' },
      h('div', { class: 'fd-top' }, box, avatar(f), h('div', { class: 'fd-title' }, h('h3', {}, f.siteUrl ? h('a', { href: f.siteUrl, target: '_blank', rel: 'noopener noreferrer' }, f.title) : f.title), h('div', { class: 'sub' }, [host(f.siteUrl || f.url), f.lang ? `Language: ${f.lang}` : '', f.kind ? f.kind.toUpperCase() : '', f.latest ? `Latest: ${new Date(f.latest).toLocaleDateString()}` : ''].filter(Boolean).join(' · '))), pill),
      f.description ? h('p', { class: 'fd-desc' }, f.description) : null, f.reason ? h('p', { class: 'sub' }, f.reason) : null,
      (f.topics && f.topics.length) || (f.collections && f.collections.length) ? h('div', { class: 'chips' }, ...(f.topics || []).map((t) => h('a', { class: 'btn', href: `#feeds/discover/q=${encodeURIComponent(t)}` }, t)), ...(f.collections || []).map((c) => h('a', { class: 'btn', href: `#feeds/discover/c=${c.id}`, title: 'Collection' }, `▦ ${c.title}`))) : null,
      h('div', { class: 'fd-url' }, h('code', {}, f.url), h('button', { 'aria-label': 'Copy feed URL', onclick: () => copy(f.url, toast) }, '⎘')),
      h('div', { class: 'toolbar' }, preview, catIn, follow, f.siteUrl ? h('a', { class: 'btn', href: f.siteUrl, target: '_blank', rel: 'noopener noreferrer' }, 'Open website ↗') : null, similar), extra);
    draw(); if (f.preview && f.preview.length && !nested) { /* preview data arrived with the result: shown on demand */ }
    return el;
  }

  // ---------------------------------------------------------------- Discover
  async function discover(kit, { pane, arg }) {
    const { api, toast, loadTree } = kit, mode = /^[qc]=/.test(arg) ? arg[0] : '', value = mode ? arg.slice(2) : '';
    const cats = h('datalist', { id: 'feed-cats' }), out = h('div', { class: 'fd-out' });
    api('/tree').then((t) => put(cats, ...t.categories.filter((c) => c.name).map((c) => h('option', { value: c.name })))).catch(() => {});
    const input = h('input', { type: 'search', value: mode === 'q' ? value : '', placeholder: 'Search topics (Python, Salesforce, DevOps…) or paste a website or feed URL', 'aria-label': 'Search feeds', style: 'flex:1;min-width:260px' });
    const form = h('form', { class: 'toolbar fd-search', role: 'search', onsubmit: (e) => { e.preventDefault(); const v = input.value.trim(); location.hash = v ? `#feeds/discover/q=${encodeURIComponent(v)}` : '#feeds/discover'; } }, input, h('button', { class: 'primary', type: 'submit' }, 'Search'));
    put(pane, h('h2', {}, 'Discover Feeds'), h('p', { class: 'sub' }, 'Paste a website address to find its feeds, search the built-in directory by topic, or start from a collection. Nothing is followed until you press Follow.'), form, cats, out);
    const manualAdd = (prefill = '') => {
      const url = h('input', { type: 'url', placeholder: 'https://example.com/feed.xml', 'aria-label': 'Feed URL', value: prefill, style: 'min-width:280px' }), cat = h('input', { type: 'text', list: 'feed-cats', placeholder: 'Category (optional)', 'aria-label': 'Category' });
      return h('section', { class: 'fd-sec' }, h('h3', {}, 'Add a feed by URL'), h('p', { class: 'sub' }, 'If you already know the feed address (or discovery could not find it), add it directly. The first refresh reports any problem with it.'),
        h('div', { class: 'toolbar' }, url, cat, h('button', { onclick: async () => { try { const r = await api('/subscriptions', 'POST', { url: url.value.trim(), category: cat.value.trim() || undefined }); toast(r.duplicate ? 'Already subscribed (category merged)' : 'Subscribed; fetching articles…', 'ok'); url.value = ''; loadTree(); api('/refresh', 'POST', { feed: r.id }).then(kit.pollSync).catch(() => {}); } catch (e) { toast(e.message, 'error'); } } }, 'Add feed')));
    };
    const sec = (title, ...kids) => h('section', { class: 'fd-sec' }, h('h3', {}, title), ...kids);

    if (mode === 'q') { // keyword -> directory, URL -> live discovery
      put(out, h('p', { class: 'fam-skeleton', style: 'width:50%' }), h('p', { class: 'sub', role: 'status' }, 'Searching…'));
      try {
        const r = await api(`/discover?q=${encodeURIComponent(value)}`), kids = [];
        if (r.mode === 'url') {
          kids.push(h('h3', {}, r.feeds.length ? `${r.feeds.length} feed${r.feeds.length === 1 ? '' : 's'} found on ${host(r.url)}` : `No feed found on ${host(r.url)}`));
          if (host(r.url) !== host(/^https?:/i.test(r.input) ? r.input : `https://${r.input}`)) kids.push(h('p', { class: 'sub' }, `Redirected to ${r.url}`));
          kids.push(r.feeds.length ? h('div', { class: 'fd-list' }, ...r.feeds.map((f) => feedCard(kit, f))) : h('div', { class: 'fam-empty', role: 'alert' }, ...r.errors.slice(0, 3).map((e) => h('div', {}, e))));
          if (r.unsupported.length) kids.push(h('p', { class: 'sub' }, `Also found (not supported): ${r.unsupported.map((u) => `${u.url} (${u.reason})`).join(', ')}`));
          if (!r.feeds.length) kids.push(manualAdd(value));
        } else {
          kids.push(h('h3', {}, r.feeds.length ? `${r.feeds.length} source${r.feeds.length === 1 ? '' : 's'} for “${r.query}”` : `No sources for “${r.query}” in the directory`), h('p', { class: 'sub' }, r.note));
          if (r.feeds.length) kids.push(h('div', { class: 'fd-list' }, ...r.feeds.map((f) => feedCard(kit, f))));
          else { const t = await api('/discover/topics'); kids.push(h('p', { class: 'fam-empty' }, 'Try a website address (for example salesforce.com/blog) or one of these topics:'), h('div', { class: 'chips' }, ...t.topics.slice(0, 24).map((x) => h('a', { class: 'btn', href: `#feeds/discover/q=${encodeURIComponent(x.name)}` }, `${x.name} (${x.count})`))), manualAdd()); }
        }
        put(out, ...kids);
      } catch (e) { put(out, h('div', { class: 'fam-empty', role: 'alert' }, e.message), manualAdd(/\s/.test(value) ? '' : value)); }
      return;
    }
    if (mode === 'c') { // one starter collection
      try {
        const all = await api('/discover/collections'), c = all.collections.find((x) => x.id === value);
        if (!c) return put(out, h('p', { class: 'fam-empty', role: 'alert' }, 'Unknown collection.'), h('a', { href: '#feeds/discover' }, '← Back to Discover'));
        const picked = new Set(c.feeds.filter((f) => !f.subscribed).map((f) => f.url)), cat = h('input', { type: 'text', list: 'feed-cats', value: c.title, 'aria-label': 'Category for followed feeds', maxlength: '120' });
        const followBtn = h('button', { class: 'primary', onclick: async (e) => { const feeds = c.feeds.filter((f) => picked.has(f.url)).map((f) => ({ url: f.url, title: f.title, htmlUrl: f.siteUrl, description: f.description })); if (!feeds.length) return toast('Nothing selected'); e.currentTarget.disabled = true; try { const r = await api('/subscriptions/add-many', 'POST', { feeds, category: cat.value.trim() || undefined }); const ok = r.results.filter((x) => !x.error && !x.duplicate).length, bad = r.results.filter((x) => x.error); toast(`Followed ${ok} feed(s)${bad.length ? `, ${bad.length} failed` : ''}`, bad.length ? 'error' : 'ok'); loadTree(); kit.pollSync(); location.reload(); } catch (x) { toast(x.message, 'error'); } e.currentTarget.disabled = false; } }, 'Follow selected');
        const upd = () => { followBtn.textContent = `Follow selected (${picked.size})`; }; upd();
        put(out, h('p', {}, h('a', { href: '#feeds/discover' }, '← All collections')), h('h3', {}, c.title), h('p', { class: 'sub' }, `${c.description} ${c.feeds.length} sources. URLs were fetched and parsed on ${all.verified || 'an earlier date'}; preview any source before following.`),
          h('div', { class: 'toolbar' }, h('label', {}, 'Put followed feeds in category '), cat, followBtn, h('button', { onclick: () => { out.querySelectorAll('.fd-pick').forEach((b) => { if (!b.checked) b.click(); }); } }, 'Select all'), h('button', { onclick: () => { picked.clear(); out.querySelectorAll('.fd-pick').forEach((b) => { b.checked = false; }); upd(); } }, 'Select none')),
          h('div', { class: 'fd-list' }, ...c.feeds.map((f) => { const el = feedCard(kit, f, { cat: c.title, pick: (x, on) => { on ? picked.add(x.url) : picked.delete(x.url); upd(); }, onChange: () => {} }); const b = el.querySelector('.fd-pick'); if (b) { b.checked = picked.has(f.url); b.disabled = f.subscribed; } return el; })));
      } catch (e) { put(out, h('p', { class: 'fam-empty', role: 'alert' }, e.message)); }
      return;
    }
    // landing: recommendations, topics, collections, manual add
    put(out, h('p', { class: 'fam-skeleton', style: 'width:50%' }));
    try {
      const [rec, top, col] = await Promise.all([api('/discover/recommended'), api('/discover/topics'), api('/discover/collections')]), kids = [];
      if (rec.feeds.length) kids.push(sec('Recommended for you', h('p', { class: 'sub' }, rec.basis), h('div', { class: 'fd-list' }, ...rec.feeds.slice(0, 6).map((f) => feedCard(kit, f)))));
      kids.push(sec('Explore by topic', h('div', { class: 'chips' }, ...top.topics.map((t) => h('a', { class: 'btn', href: `#feeds/discover/q=${encodeURIComponent(t.name)}` }, `${t.name} (${t.count})`)))));
      kids.push(sec('Starter collections', h('p', { class: 'sub' }, `Curated sources whose feed URLs were fetched and parsed on ${col.verified || 'an earlier date'}.`), h('div', { class: 'fd-cols' }, ...col.collections.map((c) => h('a', { class: 'fd-col', href: `#feeds/discover/c=${c.id}` }, h('b', {}, c.title), h('span', { class: 'sub' }, c.description), h('span', { class: 'sub' }, `${c.feeds.length} sources${c.followed ? ` · ${c.followed} followed` : ''}`))))));
      kids.push(manualAdd()); put(out, ...kids);
    } catch (e) { put(out, h('p', { class: 'fam-empty', role: 'alert' }, e.message), manualAdd()); }
  }

  // ---------------------------------------------------------------- Import dialog
  function importDialog(kit, file, done) {
    const { api, toast } = kit, body = h('div', { class: 'fd-import' }, h('p', { class: 'fam-skeleton', style: 'width:60%' }), h('p', { class: 'sub', role: 'status' }, `Reading ${file.name}…`)), dlg = dialog(`Import OPML: ${file.name}`, body, { wide: true });
    (async () => {
      let p; try { p = await api('/import/preview', 'POST', await file.arrayBuffer(), true); } catch (e) { return put(body, h('p', { class: 'fam-empty', role: 'alert' }, e.message)); }
      const chosen = new Set(p.entries.filter((e) => e.status !== 'invalid').map((e) => e.i)), merge = h('input', { type: 'checkbox', checked: true, id: 'imp-merge' }), go = h('button', { class: 'primary' }), catBox = h('div', { class: 'fd-imp-cats' });
      const upd = () => { const n = p.entries.filter((e) => e.status === 'new' && chosen.has(e.i)).length; go.textContent = `Import ${n} new feed${n === 1 ? '' : 's'}`; go.disabled = !chosen.size; };
      const byCat = new Map(); for (const e of p.entries) for (const c of e.categories.length ? e.categories : ['']) (byCat.get(c) || byCat.set(c, []).get(c)).push(e);
      const badge = (s) => h('span', { class: `pill ${s === 'new' ? 'ok' : s === 'invalid' ? 'failing' : ''}` }, s === 'existing' ? 'already subscribed' : s);
      for (const [name, list] of [...byCat].sort((a, b) => a[0].localeCompare(b[0]))) {
        const usable = list.filter((e) => e.status !== 'invalid'), cb = h('input', { type: 'checkbox', checked: true, 'aria-label': `Import category ${name || 'Uncategorized'}` }), det = h('details', {});
        const sync = () => { const n = usable.filter((e) => chosen.has(e.i)).length; cb.checked = n === usable.length && n > 0; cb.indeterminate = n > 0 && n < usable.length; };
        cb.onchange = () => { usable.forEach((e) => (cb.checked ? chosen.add(e.i) : chosen.delete(e.i))); det.querySelectorAll('input').forEach((i) => { i.checked = cb.checked; }); upd(); };
        det.append(h('summary', {}, `${list.filter((e) => e.status === 'new').length} new of ${list.length}`), h('ul', { class: 'fd-imp-list' }, ...list.slice(0, 300).map((e) => h('li', {}, e.status === 'invalid' ? h('span', { class: 'fd-pad' }) : h('input', { type: 'checkbox', checked: chosen.has(e.i), 'aria-label': `Import ${e.title || e.xmlUrl}`, onchange: (ev) => { ev.target.checked ? chosen.add(e.i) : chosen.delete(e.i); sync(); upd(); } }), ` ${e.title || e.xmlUrl} `, badge(e.status), e.reason ? h('span', { class: 'sub' }, ` ${e.reason}`) : null)), list.length > 300 ? h('li', { class: 'sub' }, `…and ${list.length - 300} more (use the category checkbox to include all of them)`) : null));
        catBox.append(h('div', { class: 'fd-imp-cat' }, h('label', {}, cb, ` ${name || 'Uncategorized'}`), det)); if (!usable.length) cb.disabled = true;
      }
      upd();
      go.onclick = async () => {
        go.disabled = true; go.textContent = 'Importing…';
        try {
          const invalid = p.entries.filter((e) => e.status === 'invalid').map((e) => e.i), r = await api('/import/commit', 'POST', { token: p.token, selected: [...chosen, ...invalid], mergeCategories: merge.checked });
          put(body, h('h3', {}, 'Import finished'), h('div', { class: 'cards' }, card(r.added, 'Imported', 'ok'), card(r.duplicates, 'Already existing'), card(r.invalidCount, 'Failed', r.invalidCount ? 'bad' : ''), card(r.skipped, 'Skipped (not selected)')),
            r.categoriesMerged ? h('p', { class: 'sub' }, `${r.categoriesMerged} category assignment(s) merged into feeds you already followed.`) : null,
            r.invalid.length ? h('details', { open: true }, h('summary', {}, `${r.invalidCount} failed`), h('ul', { class: 'fd-imp-list' }, ...r.invalid.map((x) => h('li', {}, `${x.title || x.url || '(no title)'} `, h('span', { class: 'sub' }, `${x.url ? `${x.url.slice(0, 90)} · ` : ''}${x.reason}`))))) : null,
            h('p', { class: 'sub' }, r.added ? 'New feeds are being fetched in the background; articles appear as each one finishes.' : ''), h('p', { class: 'sub' }, 'OPML stores subscriptions and categories only. It does not contain articles, read/unread state, bookmarks or notes; use Backup for those.'), h('div', { class: 'toolbar' }, h('button', { class: 'primary', onclick: () => dlg.close() }, 'Done')));
          done(r);
        } catch (e) { toast(e.message, 'error'); go.disabled = false; upd(); }
      };
      put(body, h('div', { class: 'cards' }, card(p.found, 'Feeds found'), card(p.categories.filter((c) => c.name).length, 'Categories found'), card(p.new, 'New subscriptions', 'ok'), card(p.existing, 'Already subscribed'), card(p.invalid, 'Invalid entries', p.invalid ? 'bad' : '')),
        h('p', { class: 'sub' }, 'Nothing has been imported yet. Choose what to import. Feeds you already follow are never replaced.'),
        h('div', { class: 'toolbar' }, h('button', { onclick: () => { p.entries.forEach((e) => e.status !== 'invalid' && chosen.add(e.i)); catBox.querySelectorAll('input').forEach((i) => { if (!i.disabled) { i.checked = true; i.indeterminate = false; } }); upd(); } }, 'Select all'), h('button', { onclick: () => { chosen.clear(); catBox.querySelectorAll('input').forEach((i) => { i.checked = false; i.indeterminate = false; }); upd(); } }, 'Select none'), h('span', { class: 'sub' }, 'Categories keep their Feedly folder names; a feed in several folders keeps all of them.')),
        catBox, h('div', { class: 'toolbar' }, merge, h('label', { for: 'imp-merge' }, 'Add categories from the file to feeds I already follow'), h('span', { class: 'spacer' }), go, h('button', { onclick: () => dlg.close() }, 'Cancel')));
    })();
  }

  // ---------------------------------------------------------------- Feed details + edit dialog
  async function detailsDialog(kit, id, changed) {
    const { api, ago, toast } = kit, body = h('div', {}, h('p', { class: 'fam-skeleton', style: 'width:60%' })), dlg = dialog('Feed details', body, { wide: true });
    const draw = async () => {
      let s, cats; try { [s, cats] = await Promise.all([api(`/subscriptions/${id}`), api('/tree')]); } catch (e) { return put(body, h('p', { class: 'fam-empty', role: 'alert' }, e.message)); }
      const row = (k, v) => h('tr', {}, h('th', { scope: 'row' }, k), h('td', {}, v)), when = (t) => (t ? `${new Date(t).toLocaleString()} (${ago(t)})` : 'never');
      const name = h('input', { type: 'text', value: s.title, maxlength: '200', 'aria-label': 'Name' }), xml = h('input', { type: 'url', value: s.xmlUrl, 'aria-label': 'Feed URL' }), site = h('input', { type: 'url', value: s.htmlUrl || '', 'aria-label': 'Website URL' }), extra = h('input', { type: 'text', placeholder: 'New category…', 'aria-label': 'New category', maxlength: '120' });
      const boxes = cats.categories.filter((c) => c.name).map((c) => h('label', { class: 'fd-chk' }, h('input', { type: 'checkbox', value: c.name, checked: s.categories.includes(c.name) }), ` ${c.name}`));
      const save = async () => { const cs = [...boxes.map((b) => b.querySelector('input')).filter((i) => i.checked).map((i) => i.value), ...(extra.value.trim() ? [extra.value.trim()] : [])]; try { await api(`/subscriptions/${id}`, 'PATCH', { title: name.value, xmlUrl: xml.value.trim(), htmlUrl: site.value.trim(), categories: cs }); toast('Saved', 'ok'); changed(); draw(); } catch (e) { toast(e.message, 'error'); } };
      put(body, 
        h('table', { class: 'fd-kv' }, h('tbody', {}, row('Name', s.title), row('Feed URL', h('span', {}, h('code', {}, s.xmlUrl), ' ', h('button', { onclick: () => copy(s.xmlUrl, toast) }, 'Copy'))), row('Website', s.htmlUrl ? h('a', { href: s.htmlUrl, target: '_blank', rel: 'noopener noreferrer' }, s.htmlUrl) : '—'), row('Description', s.description || '—'), row('Categories', s.categories.join(', ') || 'Uncategorized'),
          row('Health', h('span', {}, h('span', { class: `pill ${s.state}` }, s.state), s.syncing ? ' syncing now' : '', s.failures ? ` · ${s.failures} consecutive failure(s)` : '')), row('Last successful refresh', when(s.lastOk)), row('Last attempted refresh', when(s.lastAttempt)), row('Next scheduled check', s.nextCheck && s.enabled ? new Date(s.nextCheck).toLocaleString() : '—'), row('Last error', s.lastError || '—'),
          row('Articles cached', `${s.articles} (${s.unread} unread)`), row('Enabled', s.enabled ? 'Yes' : 'No'), row('Added', when(s.addedAt)))),
        h('div', { class: 'toolbar' }, h('a', { class: 'btn', href: `#feeds/feed/${id}`, onclick: () => dlg.close() }, 'Read articles'), h('button', { onclick: async () => { await api('/refresh', 'POST', { feed: id }); toast('Refreshing…'); kit.pollSync(); setTimeout(draw, 2500); } }, '↻ Refresh now')),
        s.recent.length ? h('div', {}, h('h4', {}, 'Latest cached articles'), h('ul', {}, ...s.recent.map((a) => h('li', {}, a.title, h('span', { class: 'sub' }, ` ${new Date(a.date).toLocaleDateString()}`))))) : null,
        h('h4', {}, 'Edit'), h('div', { class: 'fd-form' }, h('label', {}, 'Name', name), h('label', {}, 'Feed URL', xml), h('label', {}, 'Website', site), h('fieldset', {}, h('legend', {}, 'Categories'), h('div', { class: 'fd-chks' }, ...boxes), extra)), h('div', { class: 'toolbar' }, h('button', { class: 'primary', onclick: save }, 'Save changes')),
        s.similar.length ? h('div', {}, h('h4', {}, 'Similar sources'), h('div', { class: 'fd-list nested' }, ...s.similar.slice(0, 4).map((f) => feedCard(kit, f, { nested: true })))) : null);
    };
    draw();
  }

  // ---------------------------------------------------------------- Manage
  async function manage(kit, { pane }) {
    const { api, ago, debounce, toast, loadTree, pollSync, refreshBtn, syncLine } = kit, PAGE = 50;
    const sel = new Set(), pg = { q: '', state: '', cat: undefined, offset: 0 }; let rows = [], total = 0, cats = [];
    const table = h('div'), report = h('div'), catPanel = h('div', { class: 'fd-catlist' }), bar = h('div', { class: 'fd-bulk', hidden: true }), catList = h('datalist', { id: 'feed-cats' });

    // ----- table
    const fetchRows = async () => { const p = new URLSearchParams({ limit: PAGE, offset: pg.offset, q: pg.q, state: pg.state }); if (pg.cat !== undefined) p.set('cat', pg.cat); const r = await api(`/subscriptions?${p}`); rows = r.rows; total = r.total; return r; };
    const after = async () => { await Promise.all([loadTree(), drawCats(), drawTable()]); };
    const act = async (action, category, ids = [...sel]) => { try { const r = await api('/subscriptions/bulk', 'POST', { ids, action, category }); if (action === 'refresh') { toast(`Refreshing ${r.queued} feed(s)…`); pollSync(); } else toast(`${r.changed} feed(s) updated`, 'ok'); if (action !== 'refresh') { if (action === 'remove') ids.forEach((i) => sel.delete(i)); await after(); } } catch (e) { toast(e.message, 'error'); } };
    const drawBar = () => {
      put(exportHost, exportMenu()); bar.hidden = !sel.size; if (!sel.size) return put(bar);
      const cat = h('input', { type: 'text', list: 'feed-cats', placeholder: 'Category…', 'aria-label': 'Target category', maxlength: '120' });
      put(bar, h('b', {}, `${sel.size} selected`), total > rows.length && sel.size < total ? h('button', { onclick: selectAllMatching }, `Select all ${total} matching`) : null, cat,
        h('button', { onclick: () => (cat.value.trim() ? act('move', cat.value.trim()) : toast('Type a category first (or use “Uncategorize”)', 'error')) }, 'Move to'), h('button', { onclick: () => (cat.value.trim() ? act('addCategory', cat.value.trim()) : toast('Type a category first', 'error')) }, 'Also add to'), h('button', { onclick: () => act('move', '') }, 'Uncategorize'),
        h('button', { onclick: () => act('enable') }, 'Enable'), h('button', { onclick: () => act('disable') }, 'Disable'), h('button', { onclick: () => act('refresh') }, '↻ Refresh'),
        h('button', { class: 'danger', onclick: () => { if (confirm(`Unsubscribe from ${sel.size} feed(s)?\n\nTheir cached articles are removed. Bookmarks, notes, Library items and track links are kept.`)) act('remove'); } }, 'Remove'), h('button', { onclick: () => { sel.clear(); drawBar(); drawTable(); } }, 'Clear'));
    };
    const selectAllMatching = async () => { let off = 0; const p = () => new URLSearchParams({ limit: 200, offset: off, q: pg.q, state: pg.state, ...(pg.cat !== undefined ? { cat: pg.cat } : {}) }); for (;;) { const r = await api(`/subscriptions?${p()}`); r.rows.forEach((x) => sel.add(x.id)); off += 200; if (off >= r.total || sel.size >= 5000) break; } drawBar(); drawTable(); };
    const health = (s) => h('div', {}, h('span', { class: `pill ${s.state}` }, s.syncing ? 'syncing' : s.state), s.hidden ? h('span', { class: 'pill' }, 'hidden') : null, h('div', { class: 'sub fd-tight' }, `OK ${s.lastOk ? ago(s.lastOk) : 'never'} · tried ${s.lastAttempt ? ago(s.lastAttempt) : 'never'}`), s.lastError ? h('div', { class: 'sub fd-tight fd-err', title: s.lastError }, s.lastError.slice(0, 90)) : null);
    const drawTable = async () => {
      try {
        const r = await fetchRows(), all = h('input', { type: 'checkbox', 'aria-label': 'Select all feeds on this page', checked: rows.length > 0 && rows.every((s) => sel.has(s.id)), onchange: (e) => { rows.forEach((s) => (e.target.checked ? sel.add(s.id) : sel.delete(s.id))); drawBar(); drawTable(); } });
        drawBar();
        put(table, h('p', { class: 'sub' }, `${r.total} subscription${r.total === 1 ? '' : 's'}${pg.cat !== undefined ? ` in ${pg.cat || 'Uncategorized'}` : ''}${pg.q || pg.state ? ' (filtered)' : ''}`),
          rows.length ? h('div', { class: 'fd-tablewrap' }, h('table', { class: 'fd-table' }, h('thead', {}, h('tr', {}, h('th', {}, all), ...['Feed', 'Categories', 'Health', 'Articles', 'On', ''].map((t) => h('th', {}, t)))), h('tbody', {}, ...rows.map((s) => h('tr', { class: s.enabled ? '' : 'muted', draggable: 'true', ondragstart: (e) => { const ids = sel.has(s.id) ? [...sel] : [s.id]; e.dataTransfer.setData('application/x-feed-ids', JSON.stringify(ids)); e.dataTransfer.effectAllowed = 'copyMove'; } },
            h('td', {}, h('input', { type: 'checkbox', checked: sel.has(s.id), 'aria-label': `Select ${s.title}`, onchange: (e) => { e.target.checked ? sel.add(s.id) : sel.delete(s.id); drawBar(); } })),
            h('td', {}, h('a', { href: `#feeds/feed/${s.id}` }, s.title), h('div', { class: 'sub fd-tight fd-url2' }, s.xmlUrl), s.htmlUrl ? h('div', { class: 'sub fd-tight' }, h('a', { href: s.htmlUrl, target: '_blank', rel: 'noopener noreferrer' }, host(s.htmlUrl))) : null, s.description ? h('div', { class: 'sub fd-tight' }, s.description.slice(0, 120)) : null),
            h('td', {}, s.categories.join(', ') || '—'), h('td', {}, health(s)), h('td', {}, `${s.articles}`, h('div', { class: 'sub fd-tight' }, `${s.unread} unread`)),
            h('td', {}, h('input', { type: 'checkbox', class: 'fd-switch', role: 'switch', checked: s.enabled, 'aria-label': `${s.enabled ? 'Disable' : 'Enable'} ${s.title}`, onchange: (e) => act(e.target.checked ? 'enable' : 'disable', undefined, [s.id]) })),
            h('td', { class: 'feeds-rowact' }, h('button', { title: 'Refresh this feed', 'aria-label': `Refresh ${s.title}`, onclick: async () => { await api('/refresh', 'POST', { feed: s.id }); toast('Refreshing…'); pollSync(); } }, '↻'), h('button', { title: 'Details and edit', 'aria-label': `Details for ${s.title}`, onclick: () => detailsDialog(kit, s.id, after) }, 'ⓘ'), h('button', { title: 'Copy feed URL', 'aria-label': `Copy URL of ${s.title}`, onclick: () => copy(s.xmlUrl, toast) }, '⎘'),
              h('button', { title: 'Unsubscribe', 'aria-label': `Remove ${s.title}`, onclick: () => { if (confirm(`Unsubscribe from "${s.title}"? Its cached articles are removed; bookmarks, notes and Library items are kept.`)) act('remove', undefined, [s.id]); } }, '✕'))))))) : h('p', { class: 'fam-empty' }, r.total ? '' : pg.q || pg.state || pg.cat !== undefined ? 'No subscriptions match.' : 'No subscriptions yet. Import an OPML file, or use Discover Feeds.'),
          h('div', { class: 'toolbar' }, h('button', { disabled: pg.offset === 0, onclick: () => { pg.offset = Math.max(0, pg.offset - PAGE); drawTable(); } }, '← Previous'), h('span', { class: 'sub', style: 'margin:0' }, r.total ? `${pg.offset + 1}–${Math.min(r.total, pg.offset + PAGE)} of ${r.total}` : ''), h('button', { disabled: pg.offset + PAGE >= r.total, onclick: () => { pg.offset += PAGE; drawTable(); } }, 'Next →')));
      } catch (e) { put(table, h('p', { class: 'fam-empty', role: 'alert' }, e.message)); }
    };

    // ----- categories panel (create, rename, delete, drag to reorder, drop feeds to move)
    const drawCats = async () => {
      try { cats = (await api('/tree')).categories; } catch { return; }
      put(catList, ...cats.filter((c) => c.name).map((c) => h('option', { value: c.name })));
      put(exportHost, exportMenu());
      const newName = h('input', { type: 'text', placeholder: 'New category', 'aria-label': 'New category name', maxlength: '120' });
      const drop = (name) => ({ ondragover: (e) => { e.preventDefault(); e.currentTarget.classList.add('drop'); }, ondragleave: (e) => e.currentTarget.classList.remove('drop'),
        ondrop: async (e) => { e.preventDefault(); e.currentTarget.classList.remove('drop'); const fc = e.dataTransfer.getData('application/x-feed-cat'); if (fc) { if (fc === name || !name) return; const order = cats.map((c) => c.name).filter((n) => n && n !== fc); order.splice(order.indexOf(name), 0, fc); try { await api('/categories/order', 'POST', { order }); await after(); } catch (x) { toast(x.message, 'error'); } return; } const ids = JSON.parse(e.dataTransfer.getData('application/x-feed-ids') || '[]'); if (ids.length) await act(e.altKey ? 'addCategory' : 'move', name, ids).then(() => name && toast(`${e.altKey ? 'Added to' : 'Moved to'} ${name}`, 'ok')); } });
      const item = (c) => h('li', { class: `fd-cat-item${pg.cat === c.name ? ' on' : ''}`, draggable: c.name ? 'true' : null, ondragstart: (e) => e.dataTransfer.setData('application/x-feed-cat', c.name), ...drop(c.name) },
        h('button', { class: 'linklike', onclick: () => { pg.cat = pg.cat === c.name ? undefined : c.name; pg.offset = 0; drawCats(); drawTable(); }, 'aria-pressed': String(pg.cat === c.name), title: 'Filter the table by this category' }, c.name || 'Uncategorized'), h('small', {}, `${c.feeds} feeds${c.unread ? ` · ${c.unread} unread` : ''}`),
        c.name ? h('span', { class: 'fd-cat-act' }, h('a', { class: 'btn', href: `#feeds/cat/${encodeURIComponent(c.name)}`, title: 'Read this category', 'aria-label': `Read ${c.name}` }, '▶'), h('button', { title: 'Rename', 'aria-label': `Rename ${c.name}`, onclick: async () => { const to = prompt(`Rename category “${c.name}” to:`, c.name); if (!to || to.trim() === c.name) return; try { const r = await api('/categories', 'PATCH', { name: c.name, newName: to.trim() }); toast(r.merged ? `Merged into existing “${r.name}”` : 'Renamed', 'ok'); if (pg.cat === c.name) pg.cat = r.name; await after(); } catch (e) { toast(e.message, 'error'); } } }, '✎'),
          h('button', { title: 'Delete category', 'aria-label': `Delete ${c.name}`, onclick: async () => { if (!confirm(`Delete category “${c.name}”?\n\nThe ${c.feeds} feed(s) in it stay subscribed (uncategorized if this was their only category). Articles, bookmarks, notes and reading progress are not touched.`)) return; try { await api(`/categories?name=${encodeURIComponent(c.name)}`, 'DELETE'); toast('Category deleted', 'ok'); if (pg.cat === c.name) pg.cat = undefined; await after(); } catch (e) { toast(e.message, 'error'); } } }, '🗑')) : null);
      put(catPanel, h('h3', {}, 'Categories'), h('p', { class: 'sub' }, 'Drag feed rows onto a category to move them (hold Option/Alt to add instead). Drag categories to reorder.'), h('ul', { class: 'fd-cats' }, ...cats.map(item)),
        h('form', { class: 'toolbar', onsubmit: async (e) => { e.preventDefault(); if (!newName.value.trim()) return; try { await api('/categories', 'POST', { name: newName.value }); toast('Category created', 'ok'); await after(); } catch (x) { toast(x.message, 'error'); } } }, newName, h('button', { type: 'submit' }, 'Create')));
    };

    // ----- OPML, duplicates, backup, settings
    const fileIn = h('input', { type: 'file', accept: '.opml,.xml,text/xml,application/xml,text/x-opml', 'aria-label': 'OPML file', hidden: true, onchange: (e) => { if (e.target.files[0]) startImport(e.target.files[0]); e.target.value = ''; } });
    const startImport = (file) => importDialog(kit, file, async () => { await after(); loadImports(); });
    const exportHost = h('span');
    const exportMenu = () => {
      const picks = new Set(), link = h('a', { class: 'btn', download: '', href: '/api/feeds/opml' }, 'Export checked categories'), upd = () => { link.href = `/api/feeds/opml?${[...picks].map((c) => `cat=${encodeURIComponent(c)}`).join('&')}`; link.hidden = !picks.size; }; upd();
      return h('details', { class: 'fd-menu' }, h('summary', { class: 'btn' }, 'Export OPML ▾'), h('div', { class: 'fd-pop' }, h('a', { class: 'btn', download: '', href: '/api/feeds/opml' }, 'All subscriptions'),
        sel.size ? (sel.size <= 300 ? h('a', { class: 'btn', download: '', href: `/api/feeds/opml?${[...sel].map((i) => `feed=${i}`).join('&')}` }, `Selected feeds (${sel.size})`) : h('span', { class: 'sub' }, 'Select at most 300 feeds to export them directly; use categories for more.')) : h('span', { class: 'sub' }, 'Tick feeds in the table to export just those.'),
        h('div', { class: 'fd-chks' }, ...cats.map((c) => h('label', { class: 'fd-chk' }, h('input', { type: 'checkbox', onchange: (e) => { e.target.checked ? picks.add(c.name) : picks.delete(c.name); upd(); } }), ` ${c.name || 'Uncategorized'} (${c.feeds})`))), link));
    };
    const loadImports = async () => { try { const { imports } = await api('/imports'), r = imports[0]; put(report, ...(r ? [h('p', { class: 'sub' }, `Last import ${ago(r.at)}: ${r.added} added, ${r.duplicates} already existed, ${r.invalidCount} failed, ${r.skipped || 0} skipped.`)] : [])); } catch { /* optional */ } };
    const dupBox = h('div'), dupBtn = h('button', { onclick: async () => {
      try { const r = await api('/subscriptions/duplicates'); if (!r.groups.length) return put(dupBox, h('p', { class: 'sub' }, 'No possible duplicates found (same title).'));
        put(dupBox, h('h3', {}, 'Possible duplicates'), ...r.groups.map((g) => { const keep = `keep-${g.feeds[0].id}`; return h('fieldset', { class: 'fd-dup' }, h('legend', {}, g.reason), ...g.feeds.map((s, i) => h('label', { class: 'fd-chk' }, h('input', { type: 'radio', name: keep, value: s.id, checked: i === 0 }), ` Keep “${s.title}” `, h('span', { class: 'sub' }, `${s.xmlUrl} · ${s.articles} articles`))), h('button', { onclick: async () => { const k = g.feeds.find((s) => document.querySelector(`input[name="${keep}"]:checked`).value === s.id); try { await api('/subscriptions/merge', 'POST', { keep: k.id, remove: g.feeds.filter((s) => s.id !== k.id).map((s) => s.id) }); toast('Merged', 'ok'); await after(); dupBtn.click(); } catch (e) { toast(e.message, 'error'); } } }, 'Merge into the selected one')); })); } catch (e) { toast(e.message, 'error'); }
    } }, 'Find duplicates');
    const restoreIn = h('input', { type: 'file', accept: '.json,application/json', hidden: true, 'aria-label': 'Backup file', onchange: async (e) => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; try { const r = await api('/restore', 'POST', await f.arrayBuffer(), true); toast(`Restored: ${r.subscriptions} feed(s), ${r.items} item(s) (${r.itemsMerged} merged, ${r.existing} already present)`, 'ok'); await after(); } catch (x) { toast(x.message, 'error'); } } });
    const interval = h('input', { type: 'number', min: '5', max: '1440', step: '5', 'aria-label': 'Refresh interval in minutes', style: 'width:90px' }), autoNote = h('span', { class: 'sub' });
    api('/settings').then((s) => { interval.value = s.intervalMin; autoNote.textContent = s.autoSync ? '' : 'Automatic sync is turned off on this server (FEEDS_SYNC=0); manual refresh still works.'; }).catch(() => {});
    const file = (label, input, cls = '') => h('button', { class: cls, onclick: () => input.click() }, label);

    const state = h('select', { 'aria-label': 'Filter by health', onchange: (e) => { pg.state = e.target.value; pg.offset = 0; drawTable(); } }, ...[['', 'All health states'], ['ok', 'Working'], ['failing', 'Failing'], ['pending', 'Not yet fetched'], ['disabled', 'Disabled'], ['hidden', 'Hidden']].map(([v, l]) => h('option', { value: v }, l)));
    const search = h('input', { type: 'search', placeholder: 'Search subscriptions…', 'aria-label': 'Search subscriptions', oninput: debounce((e) => { pg.q = e.target.value; pg.offset = 0; drawTable(); }) });
    const addUrl = h('input', { type: 'url', placeholder: 'https://example.com/feed.xml', 'aria-label': 'Feed URL', style: 'min-width:240px' }), addCat = h('input', { type: 'text', list: 'feed-cats', placeholder: 'Category (optional)', 'aria-label': 'Category' });
    const addBtn = h('button', { onclick: async () => { try { const r = await api('/subscriptions', 'POST', { url: addUrl.value.trim(), category: addCat.value.trim() || undefined }); toast(r.duplicate ? 'Already subscribed (category merged)' : 'Subscribed', 'ok'); addUrl.value = ''; if (!r.duplicate) api('/refresh', 'POST', { feed: r.id }).then(pollSync).catch(() => {}); await after(); } catch (e) { toast(e.message, 'error'); } } }, 'Add feed');
    const dz = h('div', { class: 'fd-drop', tabindex: '0', role: 'button', 'aria-label': 'Drop an OPML file here or press Enter to choose one', onclick: () => fileIn.click(), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileIn.click(); } },
      ondragover: (e) => { e.preventDefault(); dz.classList.add('drop'); }, ondragleave: () => dz.classList.remove('drop'), ondrop: (e) => { e.preventDefault(); dz.classList.remove('drop'); const f = [...e.dataTransfer.files][0]; if (f) startImport(f); } }, 'Drop an OPML file here, or click to choose one (e.g. your Feedly export)');

    put(pane, h('h2', {}, 'Manage Feeds'), catList, fileIn, restoreIn,
      h('div', { class: 'fd-manage' }, h('div', { class: 'fd-main' },
        h('p', { class: 'sub' }, 'Import the OPML file exported from Feedly (Feedly: Organize → OPML) or any other reader. You get a preview first; folders become categories and nothing you already follow is overwritten.'), dz,
        h('div', { class: 'toolbar' }, file('Import OPML', fileIn, 'primary'), exportHost, refreshBtn({}, 'Refresh all'), refreshBtn({ failedOnly: true }, 'Retry failed'), dupBtn, syncLine), report, dupBox,
        h('div', { class: 'toolbar' }, addUrl, addCat, addBtn, h('a', { class: 'btn', href: '#feeds/discover' }, 'Find feeds…')),
        h('div', { class: 'toolbar' }, search, state), bar, table),
      h('aside', { class: 'fd-side' }, catPanel,
        h('section', {}, h('h3', {}, 'Sync'), h('div', { class: 'toolbar' }, h('label', {}, 'Refresh every '), interval, h('span', {}, ' min'), h('button', { onclick: async () => { try { const s = await api('/settings', 'PATCH', { intervalMin: Number(interval.value) }); interval.value = s.intervalMin; toast(`Refreshing every ${s.intervalMin} min`, 'ok'); pollSync(); } catch (e) { toast(e.message, 'error'); } } }, 'Save')), autoNote, h('p', { class: 'sub' }, 'The server refreshes feeds in the background, even when this page is closed. Failing feeds back off automatically.')),
        h('section', {}, h('h3', {}, 'Backup'), h('p', { class: 'sub' }, 'OPML keeps subscriptions and categories only. The backup also holds read state, bookmarks, Read Later, favorites, notes, Library topics, track links and settings. Restore only adds missing data.'), h('div', { class: 'toolbar' }, h('a', { class: 'btn', href: '/api/feeds/backup', download: '' }, 'Download backup'), file('Restore backup…', restoreIn))))));
    await Promise.all([drawCats(), drawTable()]); loadImports();
  }

  window.FeedsKit = { h, put, host, copy };
  window.FeedsManage = { discover, manage };
})();
