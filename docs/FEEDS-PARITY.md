# Feeds: feature parity with a hosted RSS reader

The Feeds tab is a standalone reader. It does not call Feedly, use its API, or share any of its code or assets; Feedly is only the reference for *what an RSS reader should do* and the source of your one-time OPML export.

## What was actually inspected (and what was not)

| Source | Result |
|---|---|
| `feedly.com/i/discover`, opened in a browser **without logging in** (2027-01-02) | **Verified.** Public page offers "Follow sources" tabs (Websites, Newsletters, Google News), a language filter, and topic categories (Tech, Cybersecurity, Marketing, Business, Industries, ...) listing "featured" sources. |
| Your collection URL (`/i/collection/content/user/.../category/global.all`) | **Not inspectable.** It redirects to the marketing homepage without a login. The authenticated reader (article list, keyboard shortcuts, Read Later, Saved, Organize, OPML screens) was **not** observed. |
| `docs.feedly.com` help articles | Landing page reachable; the OPML help article URL tried returned 404. Nothing from it is relied on. |

Everything in the "Reference behavior" column below is therefore **the conventional behavior of hosted RSS readers** (Feedly, Inoreader, NewsBlur, Miniflux) as generally documented, marked **Assumed**. Only the Discover landing rows are **Verified**. No claim here depends on an authenticated Feedly session.

## Parity matrix

Status key: **Done** = implemented and covered by an automated test (`npm test`). **Browser** = also exercised in a real browser against live public feeds on 2027-01-02. **Limit** = deliberately different; see "Limitations".

| # | Feature | Reference behavior | Before this work | Now | Priority | Reference verified? |
|---|---|---|---|---|---|---|
| 1 | Discover / add feeds | Dedicated page to search and follow | Paste-a-URL box only | `#feeds/discover`: search, URL discovery, collections, topics, recommendations | P0 | Verified (landing layout) |
| 2 | Follow sources | One-click follow with category | Add by exact feed URL | Follow / Unfollow on every result, category chosen at follow time | P0 | Assumed |
| 3 | Feed search | Search by name/topic/URL | none | Keyword search over the built-in directory (83 verified feeds); URL input runs live discovery | P0 | Assumed. **Limit**: no internet-wide keyword index |
| 4 | Recommendations | "Because you follow..." | none | Recommended + Similar sources from catalog topic overlap; no popularity data is claimed | P1 | Assumed |
| 5 | Categories / folders | Folders with unread counts | Read-only list from import | Create, rename (merging), delete, reorder (drag), expand/collapse, unread counts | P0 | Assumed |
| 6 | Subscription management | Table of sources with health | Basic table | Health, last OK/attempt, error, counts, edit, rename, details, copy URL, per-feed refresh | P0 | Assumed |
| 7 | Organize / drag and drop | Drag sources between folders | none | Drag rows onto a category (Option/Alt adds instead of moves); drag categories to reorder | P1 | Assumed |
| 8 | OPML import | Upload, folders preserved | One-step import | Preview (counts, invalid, duplicates), select by category or feed, merge-or-skip categories, report | P0 | Assumed |
| 9 | OPML export | Download all | All only | All, selected categories, or selected feeds; round-trip tested | P0 | Assumed |
| 10 | Article reading | 3-pane, summary vs full text | List + reader | Adds thumbnails, next/previous, excerpt notice with Open original | P0 | Assumed |
| 11 | Read later | Queue | Done | Unchanged | P0 | Assumed |
| 12 | Recently read | History | Activity page only | `Recently Read` view ordered by read time | P1 | Assumed |
| 13 | Saved articles | Boards / saved | Bookmarks, Library topics | Unchanged, plus learning-track link | P1 | Assumed |
| 14 | Search and filter | Title/source search, unread | Title/summary/source | Adds full-text search (single source or category), track filter, Today view | P1 | Assumed |
| 15 | Reader preferences | Font, size, width, theme | none | Font, size, width, theme (match/light/dark/sepia), remembered | P1 | Assumed |
| 16 | Refresh behavior | Background refresh | 30 min, fixed | Configurable 5 min to 24 h, server-side, backoff, conditional GET, manual refresh per feed/category/all | P0 | Assumed |
| 17 | Article actions | Read, later, star, open, share | Done | Adds copy link, keyboard shortcuts (J K M B L F O / ? Shift+R Esc) | P1 | Assumed |
| 18 | Bulk management | Multi-select | none | Select page or all matching; move, add category, enable, disable, refresh, remove | P0 | Assumed |
| 19 | Discovery by topic | Topic browse | none | Explore by topic chips, 13 starter collections | P1 | Verified (topic categories exist) |
| 20 | Similar sources | Related feeds | none | On each result and in feed details, from shared catalog topics | P2 | Assumed |

## Limitations (read these)

- **Keyword search is not the internet.** It searches the built-in directory (`config/feeds-catalog.json`, 83 feeds in 13 collections, re-verified with `node scripts/verify-feed-catalog.mjs`). A keyword that is not in it returns nothing and the page says so. For anything else, paste the website address: discovery reads `<link rel="alternate">` tags, known platform URLs (GitHub, Reddit, Medium, Substack, Blogspot, WordPress.com, YouTube) and common paths such as `/feed` and `/atom.xml`, and validates every candidate by fetching and parsing it.
- **Not supported:** JSON Feed (detected and reported as unsupported), newsletters-to-RSS, Google News feeds, AI features, team boards, mobile apps, and following websites that publish no feed at all.
- **No popularity ranking.** Nothing here has reliable cross-user data, so none is shown.
- **Full-text search scope.** Titles, summaries, source, tags and notes are searched everywhere. Stored article bodies are searched only inside one source or one category of at most 40 feeds, so a global search never reads every body; the UI says which kind ran.
- **Library resources** saved from Feeds live in `learning/feeds/state.json` (topic, note, snapshot with source and URL), not in `learning/library/catalog.json`, which the import script owns (see `CLAUDE.md`). Track links are stored the same way.
- **Selected-feed OPML export** is limited to 300 feeds per click (URL length); use categories for more.
- OPML carries subscriptions and categories only, never articles, read state or notes. Use **Backup** for those.
