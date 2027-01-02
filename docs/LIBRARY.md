# Learning Library

Nav: **Learning Library** (`#library`, `#library/<bookId>`). Code: `src/library.mjs`, `public/library.js`. Tests: `tests/library.test.mjs`.

## Layout
- `learning/library/catalog.json`: committed catalog, one canonical record per resource (books, courses, tutorials, roadmaps, references): title, author, category, type, topics, formats, `files` (private local copies), `url` (external link), `source` (first source) + `alsoFrom` (other sources), `altUrls`, `versionOf` (other edition), license. `totalPagesHint` is null until known; total pages are entered in the UI.
- `learning/library/books/`: private local files, gitignored. Any file named as in `files[]` makes the book "available" and openable (resume jumps to `#page=N` in the browser PDF viewer).
- `learning/progress/library.json` (+ `.bak`): reading status, current/total pages, percent, last opened, completion date, notes, bookmarks. Commit it yourself when you want a checkpoint.
- Env: `LEARNING_LIBRARY_DIR` overrides `learning/`.

## Import decisions
- Licensing: all entries are `redistributable: false` except 84 verified books: the goalkicker.com "Notes for Professionals" series and riptutorial.com "Learning X" books (Creative Commons BY-SA), translations of "Reverse Engineering for Beginners" (CC BY-SA 4.0), six Linux-training.be books and two GNU books (GNU Free Documentation License). Their files are committed in `learning/library/books/` because the publisher page and the book itself state "Text content is released under Creative Commons BY-SA" (images may belong to others); the evidence, official source URL, sha256, size and page count are in each entry's `license.verified`. Commercial titles (O'Reilly, Manning, Pearson...) are never downloaded or committed: add your own copy with *Import my copy*.
- Policy (public repo): only redistribution-friendly licenses (CC BY, BY-SA, CC0/public domain, GFDL, permissive open source). NonCommercial/NoDerivatives works are excluded, and so is any file over 50 MB. `license.verified.evidence` says where the grant was read; for the riptutorial, Linux-training and RE4B files it is the notice inside the book, fetched from the publisher's own URL.
- To make another book redistributable: verify the license at the official source, store the file, record `license.redistributable: true` + `license.verified` (`sourceUrl`, `evidence`, `sha256`, `bytes`, `pages`), add a `!` line to `.gitignore`. `npm run check:library` and `npm test` reject `redistributable: true` without it.
- Duplicates: the PDF and EPUB of Bonaccorso's ML Algorithms 2nd ed. are one entry with two files. Building Microservices 1st/2nd ed. are distinct editions.
- `Hands-on-data-science.pdf` title/author were inferred from the filename; edit the catalog if wrong.

## Reading, import and lesson progress
- **Reader**: `#read/<bookId>` (`public/reader.js`). PDFs render with pdf.js (vendored unmodified in `public/vendor/pdfjs/`, Apache-2.0, not an npm dependency); `.md`/`.txt` render as paged text. Page, zoom, fit, full screen, PDF search, bookmarks (named, editable), page notes and book notes. Progress saves to `learning/progress/library.json` through the revision-checked API; the indicator says "Saved" only after the server confirms, and a second tab that is out of date gets an error instead of overwriting.
- **Import your own copy** (book details page, shown when the file is missing): PDF, Markdown or text, 200 MB max, validated by content (PDF signature / valid UTF-8). Stored in `learning/library/books/` under the catalog file name or `<id>.<ext>`; an existing copy is never overwritten. Nothing is downloaded by the dashboard.
- **Lesson progress** is stored in `learning/progress/lessons.json` (completed lessons with timestamps, interactive-lesson state, history). Writes are single-key operations, so several tabs cannot clobber each other. The browser keeps only a cache.
- **One-time migration**: if the browser holds lesson progress the repository does not, the Overview shows "Save browser progress to the repository". It is merge-only and idempotent, makes a `lessons.pre-migration-<time>.json` recovery copy, verifies the result, and never deletes browser data.
- **Git**: `library.json` and `lessons.json` are personal state you commit when you want a checkpoint (on a second machine, merge by hand or use Export/Import progress; both files are plain JSON). `*.bak`, `lessons.pre-migration-*.json`, temp files and `books/*` are gitignored; back up `learning/progress/` and `learning/library/books/` yourself.

## Storage and recovery
Writes are atomic (temp file + rename), keep one `.bak`, and need the revision the client last saw (a stale tab gets 409 instead of overwriting). A corrupt progress file is never overwritten (requests fail until fixed).
- Browser cleared / different browser: nothing to restore; data is in the repo file.
- Bad write: copy `library.json.bak` over `library.json`, or `git checkout learning/progress/library.json` if committed.
- Backup/transfer: *Export progress* downloads JSON; *Import progress* merges it (adds unseen books, bookmarks and appends unseen notes; never overwrites existing status/pages/notes).

## Adding a book
Add an entry to `catalog.json` (unique `id`, `files`), run `npm test`, then optionally drop the file into `books/`.

## Import pipeline (GitHub sources)
- Registry: `learning/library/sources.json` (16 repos + 5 GitHub topic pages, which are discovery-only and never imported). Categories: `categories.json` (canonical names + aliases + keywords).
- Run: `node scripts/import-github.mjs` previews every source (no writes); `--apply` writes. `--source <id>` or `--repo <github-url>` for one (an unregistered repo is added to `sources.json` on `--apply`; default parse is README links + pdf/epub files).
- Fetch is resumable: repo tree and files are cached per commit in `learning/library/.import-cache/` (gitignored) and pinned to a commit; only the tree (1 API call) and README files are fetched, never the books. Rate limits are reported per source (`interrupted`) without aborting the others. Uses `GITHUB_TOKEN`/`gh auth token` if present.
- Outputs: `catalog.json`, `snapshots/<owner>__<repo>.json` (parsed metadata per source, survives repo deletion), `review-queue.json`, `import-report.json` (per-source counts/status).
- Dedup (`src/catalog-import.mjs`): canonical URL (scheme/www/slash/tracking/archive.org wrapper/GitHub ref), source path, ISBN, normalized title (no edition/format noise) + author surnames + edition. Same work, compatible author/edition = duplicate (adds attribution only). Different edition = new record with `versionOf`. Same title with a different/unknown author, one-sided edition info, or >=80% token overlap = **review queue** (not merged). Set `decision` to `merge` or `separate` on a queue item and re-run to resolve it. Merging repeats until stable, so results do not depend on source order; a second run changes nothing.
- Existing ids, titles, files and progress are never touched; duplicates only add `alsoFrom`, `altUrls`, `formats`, `alsoIn`.
- Link check: `node scripts/check-links.mjs` (resumable, `learning/library/link-status.json`). `dead` links show as "Unavailable"; `blocked`/`error` (bot-blocking, timeouts) stay "External link".

## Availability and licensing states
Local (private file present) · External link · Unavailable (link dead) · Catalog entry only. "License review" = link-only or unverified-copyright entries. Only the 84 verified books above are `redistributable`; no other book files or third-party share links (e.g. Baidu pan) are stored. `forthespada/CS-Books` is imported by title only for that reason.

## Review queue, provisional entries
`node scripts/resolve-review.mjs --apply` judges each `review-queue.json` item (`src/review-judge.mjs`: title/main title, author surnames, edition, ISBN) and records `evidence`, `recommendation`, `confidence`. Only high-confidence cases get a `decision` (same author + title + edition = `merge`; generic title with one different named author each = `separate`). Everything else stays pending: the importer keeps the candidate as its own entry flagged `possibleDuplicateOf` (shown on its detail page) and `docs/REVIEW-REPORT.md` lists it with a recommendation. Decide an item by setting `decision` (`merge`/`separate`) and re-running `node scripts/import-github.mjs --apply`: `separate` clears the flag, `merge` folds the entry into the canonical record as attribution, but is refused while the flagged entry has reading progress. `--accept-separate` bulk-accepts the "probably different books" recommendations.

## Languages and coverage
Entries from non-English lists carry `language` (ISO code; English is the default and omitted) and have a language filter. Free Programming Books is imported from all `books/`, `courses/`, `casts/` and `more/` lists. freeCodeCamp is imported as one course per live superblock (`curriculum.json`). `awesome` is imported as a curated subset (learning-relevant sections only); the repos it links to are reference entries, not crawled.

## Local file hashes
`learning/library/books/` files are matched to entries by file name first. Otherwise by content: entries from repo-hosted files store `blobShas` (the git blob SHA GitHub's tree API lists, so no download was needed), and a local file with the same git blob SHA-1 (or an entry `sha256`) is treated as that resource's local copy, whatever it is named. Hashes are computed only for local files (`src/file-hash.mjs`, cache in `books/.hash-cache.json`, gitignored). Matching never requires hashes.

## Link repair
`node scripts/repair-links.mjs [--apply]` re-verifies dead links twice, re-checks blocked/error links with browser-like headers (a success upgrades them; they are never downgraded to dead without a repeated 404/410/DNS failure), then looks for a replacement: URL variant, GitHub rename (API), Wayback snapshot. Results: `link-repairs.json`. `--apply` moves a verified replacement into `url` (old URL kept in `altUrls` so attribution and dedup survive) or stores `archiveUrl`.

## API and performance
The catalog is large (17k entries, ~15 MB), so the browser never downloads it: `GET /api/library?q=&cat=&st=&src=&type=&av=&lang=&lic=1&dup=1&offset=&limit=` filters, counts and pages on the server (default 100 rows, max 500) and returns facet counts (for the filter lists), status stats and recently accessed items; `GET /api/library/book/<id>` loads one entry on demand (other editions, possible duplicates, link status); `GET /api/library/summary` backs the Overview totals; `GET /api/library/review` lists pending review items. Derived per-entry facts are cached until the catalog, link results or local book files change. Measured: first Library page 9.88 MB (old full payload, 12k entries) -> 27 KB.

## Coverage notes
- freeCodeCamp: live superblocks plus their English lesson blocks (folders in the repo). Not imported: individual lesson files and translated curricula.
- developer-roadmap: the 98 roadmap pages plus the learning links of 34 curated roadmaps (first 100 links each, path order). Other roadmaps' topic pages are not imported.
- awesome: the curated subset, plus `awesome-expansion.json` (generated by `scripts/plan-awesome.mjs`, at most 30 learning-related lists, learning sections only, 100 items each). Lists whose README has no parseable items (e.g. image-only roadmaps) yield nothing.
- system-design-primer: translated READMEs are imported with their language. Free Programming Books `docs/` are contributor documents, not learning resources, and are not imported.

## Workflow scripts
`npm run check:library` (integrity + queue drift), `npm run check:import` (would `--apply` change anything?), `npm run check:commit -- <file>` (commit message rules), `scripts/start-branch.sh <name>`, `node scripts/resolve-review.mjs --sample N` (inspect auto decisions before applying). Review page: `#library-review`.
