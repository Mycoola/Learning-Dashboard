# Feeds

A standalone RSS/Atom reader inside the dashboard (`#feeds`). No Feedly account or API: Feedly is only the source of the one-time OPML export. What it does compared with a hosted reader, and what was verified, is in [FEEDS-PARITY.md](FEEDS-PARITY.md).

## Import your Feedly OPML
1. Feedly: **Organize feeds → OPML** (or feedly.com/i/opml), download `feedly.opml`.
2. Dashboard: **Feeds → Manage Feeds**, drop the file on the drop zone (or **Import OPML**). A **preview** shows feeds found, categories, new, already subscribed and invalid entries. Untick categories or single feeds to leave them out, choose whether categories from the file are also added to feeds you already follow, then **Import**. Nothing is changed before that button. The report lists imported, already existing, failed (with the reason) and skipped. Folders become categories with their Feedly names; a feed in two folders keeps both. Import more files any time (merge-only, never overwrites).
3. Feeds sync in the background on the server (every 30 min by default). Change it under **Manage Feeds → Sync**, or **Refresh all** forces one run.
4. Export back out under **Export OPML**: everything, the ticked feeds, or chosen categories. The file imports again unchanged (tested round trip).

OPML holds subscriptions and categories only. Read state, bookmarks, notes and Library topics are not in it; **Manage Feeds → Backup** downloads them (restore only adds what is missing).

## Find and add new feeds (**Discover Feeds**)
- **Paste a website address** (`python.org`, `https://example.com/blog`): the server reads the page's `<link rel="alternate">` tags, known platform feed URLs (GitHub releases/commits/tags, Reddit, Medium, Substack, Blogspot, WordPress.com, YouTube channel IDs) and common paths (`/feed`, `/atom.xml`, ...). Every candidate is fetched and parsed before it is shown. Redirects are followed; unreachable hosts, private addresses and pages with no feed give a clear message and a manual add box.
- **Search a topic** (`python`, `devops`, `claude code`): searches the built-in directory `config/feeds-catalog.json` (13 collections, 83 feeds). It is not an internet-wide index; a keyword not in it returns nothing and says so.
- **Starter collections**: Salesforce Development, Apex and Lightning, Agentic AI, Claude Code, Python, Machine Learning, Data Science, Git and GitHub, DevOps, AWS, Software Architecture, Security, Career Development. Preview any source, tick the ones you want, **Follow selected** into a category. Re-verify the URLs with `node scripts/verify-feed-catalog.mjs` (`--write` drops dead or 2-year-stale feeds and stamps the date).
- **Recommended** and **Similar sources** come from topic overlap with catalog feeds you already follow. No popularity numbers are shown.
- Each result shows title, site, description, language, topics, collections, feed URL (copy), latest article date, recent-article preview, and Follow/Unfollow with a category.
- **Add by URL** accepts any feed address; the first refresh reports a broken one on the feed's health line.

## Reading
Left rail (collapsible, `☰ Feeds`): All Articles, Today, Unread, Read Later, Recently Read, Bookmarks, Favorites, Saved to Library, **Discover Feeds**, **My Feeds** (categories expand to sources with unread counts), **Manage Feeds**, Activity. The article list has search, source filter, status, sort (newest, oldest, source, title), learning-track filter, and paging; filters survive navigation. The reader has next/previous, read/unread, later, bookmark, favorite, copy link, Open original (summary-only feeds say so and are never padded), notes, Save to Library with a topic, a learning-track link, and **Aa** for font, size, width and theme.

Shortcuts: `J`/`K` next/previous, `M` read/unread, `B` bookmark, `L` read later, `F` favorite, `O` open original, `/` search, `Shift+R` refresh, `Esc` back, `?` help.

## Manage Feeds
Table with name, feed and site URL, categories, health (ok / failing / pending / disabled, last success, last attempt, error), article and unread counts and an enable switch. Per row: refresh, details/edit (rename, change feed URL or site, categories, similar sources, next scheduled check), copy URL, unsubscribe. Select rows (or **Select all N matching**) for bulk move, add category, uncategorize, enable, disable, refresh, remove. **Find duplicates** (same title) offers a merge that keeps one subscription and folds the categories together. The Categories panel creates, renames (onto an existing name = merge), deletes and reorders (drag); drop feed rows on a category to move them (Option/Alt adds). Deleting a category or unsubscribing never deletes bookmarks, notes, Library topics, track links or reading history.

## Storage (`learning/feeds/`)
| File | Content | Git |
|---|---|---|
| `subscriptions.json` | subscriptions, categories (with order), sync settings, last 10 import reports | user commits (like `learning/progress/`) |
| `state.json` | read/later/bookmark/favorite flags, notes, Library topics, track links, daily activity | user commits |
| `cache/` | fetch status (ETag, errors), article metadata and bodies | gitignored, rebuildable |

Writes are server-side, atomic (tmp + rename), keep one `.bak`, and a corrupt file is never overwritten. Unsubscribing removes cached articles but keeps bookmarked/noted items (snapshot in `state.json`). "Saved to Library" items are stored in `state.json` with a learning topic; they are not written to `learning/library/catalog.json` (that file is import-script-managed, see CLAUDE.md).

## Sync and safety
- Bounded concurrency (6 global, 2 per host), conditional GET (ETag / Last-Modified), exponential backoff per feed (`backoffMs`), `Retry-After` honoured, last 100 articles kept per feed (plus anything flagged). Interval 5 min to 24 h, persisted.
- SSRF guard (`src/feeds-net.mjs`): http/https only, ports 80/443/8080/8443, no credentials, no localhost/.local/internal names; the resolved IP is checked inside the socket lookup on every hop (redirects included), blocking loopback, private, link-local, CGNAT, metadata and reserved ranges. 5 MB cap (also after decompression), 20 s timeout. Discovery uses the same fetcher, runs at most 3 lookups at once, and probes at most about 35 URLs per lookup.
- Article HTML is reduced to an allowlist once at ingest (`sanitizeHtml`): no scripts, styles, iframes, forms, event handlers, or non-http(s) URLs; links open with `noopener noreferrer nofollow`; tracking pixels are dropped; images load lazily with no referrer.
- The XML parser never expands DTD entities. The browser UI builds everything with `textContent`; the only `innerHTML` is the server-sanitized article body.

## API (`/api/feeds/*`)
`GET status|tree|stats|topics|tracks|settings|articles|article/<id>|subscriptions|subscriptions/<id>|subscriptions/duplicates|imports|opml[?cat=&feed=]|backup`
`GET discover?q=|discover/preview?url=|discover/collections|discover/topics|discover/recommended|discover/similar?url=`
`POST import|import/preview|import/commit|restore|refresh|mark-read|subscriptions|subscriptions/add-many|subscriptions/bulk|subscriptions/merge|categories|categories/order`
`PATCH article/<id>|subscriptions/<id>|categories|settings`, `DELETE subscriptions/<id>|categories?name=`. Writes are same-origin only, like the other stores.

`FEEDS_SYNC=0` disables background sync (manual refresh still works). `FEEDS_INTERVAL_MIN` sets the default interval until you change it in the UI.

## Troubleshooting
- **"The dashboard server is running an older version that has no Feeds API"** (earlier shown as "Could not load articles: not found"): the server process started before the Feeds code was merged, and Node loads server modules only at startup. Use the Restart control in the top bar, or stop it and run `npm start`, then reload.
- A feed marked *failing* shows the last error and backs off (up to a day, then a 3-day probe). Fix its URL under details, or disable/remove it.
