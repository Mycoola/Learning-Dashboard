# Feeds

A standalone RSS/Atom reader inside the dashboard (`#feeds`). No Feedly account or API: Feedly is only the source of the one-time OPML export.

## Import your Feedly OPML
1. Feedly: **Organize feeds → OPML** (or feedly.com/i/opml), download `feedly.opml`.
2. Dashboard: **Feeds → Subscriptions → Choose file → Import OPML**. Folders become categories; a feed in two folders keeps both; feeds already subscribed are skipped; failures are listed with a reason. Import more files any time (merge-only).
3. Feeds sync automatically (every 30 min, `FEEDS_INTERVAL_MIN`); **Refresh all** forces it. Export back out with **Export OPML**.

## Storage (`learning/feeds/`)
| File | Content | Git |
|---|---|---|
| `subscriptions.json` | subscriptions, categories, enabled/hidden, last 10 import reports | user commits (like `learning/progress/`) |
| `state.json` | read/later/bookmark/favorite flags, notes, Library topics, daily activity | user commits |
| `cache/` | fetch status (ETag, errors), article metadata and bodies | gitignored, rebuildable |

Writes are server-side, atomic (tmp + rename), keep one `.bak`, and a corrupt file is never overwritten. Unsubscribing removes cached articles but keeps bookmarked/noted items (snapshot in `state.json`). "Saved to Library" items are stored in `state.json` with a learning topic; they are not written to `learning/library/catalog.json` (that file is import-script-managed, see CLAUDE.md).

## Sync and safety
- Bounded concurrency (6 global, 2 per host), conditional GET (ETag / Last-Modified), exponential backoff per feed (`backoffMs`), `Retry-After` honoured, last 100 articles kept per feed (plus anything flagged).
- SSRF guard (`src/feeds-net.mjs`): http/https only, ports 80/443/8080/8443, no credentials, no localhost/.local/internal names; the resolved IP is checked inside the socket lookup on every hop (redirects included), blocking loopback, private, link-local, CGNAT, metadata and reserved ranges. 5 MB cap (also after decompression), 20 s timeout.
- Article HTML is reduced to an allowlist once at ingest (`sanitizeHtml`): no scripts, styles, iframes, forms, event handlers, or non-http(s) URLs; links open with `noopener noreferrer nofollow`; tracking pixels are dropped.
- The XML parser never expands DTD entities.

## API (`/api/feeds/*`)
`GET status|tree|stats|topics|articles|article/<id>|subscriptions|imports|opml`, `POST import|refresh|mark-read|subscriptions`, `PATCH article/<id>|subscriptions/<id>`, `DELETE subscriptions/<id>`. Writes are same-origin only, like the other stores.

`FEEDS_SYNC=0` disables background sync (manual refresh still works).
