# Learning Library

Nav: **Learning Library** (`#library`, `#library/<bookId>`). Code: `src/library.mjs`, `public/library.js`. Tests: `tests/library.test.mjs`.

## Layout
- `learning/library/catalog.json`: committed catalog, one canonical record per resource (books, courses, tutorials, roadmaps, references): title, author, category, type, topics, formats, `files` (private local copies), `url` (external link), `source` (first source) + `alsoFrom` (other sources), `altUrls`, `versionOf` (other edition), license. `totalPagesHint` is null until known; total pages are entered in the UI.
- `learning/library/books/`: private local files, gitignored. Any file named as in `files[]` makes the book "available" and openable (resume jumps to `#page=N` in the browser PDF viewer).
- `learning/progress/library.json` (+ `.bak`): reading status, current/total pages, percent, last opened, completion date, notes, bookmarks. Commit it yourself when you want a checkpoint.
- Env: `LEARNING_LIBRARY_DIR` overrides `learning/`.

## Import decisions
- Licensing: all entries `redistributable: false`. Four "Notes for Professionals" titles are flagged `cc-by-sa-claimed` (verify in the book). No PDFs were copied.
- Duplicates: the PDF and EPUB of Bonaccorso's ML Algorithms 2nd ed. are one entry with two files. Building Microservices 1st/2nd ed. are distinct editions.
- `Hands-on-data-science.pdf` title/author were inferred from the filename; edit the catalog if wrong.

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
Local (private file present) · External link · Unavailable (link dead) · Catalog entry only. "License review" = link-only or unverified-copyright entries. Nothing is `redistributable`; no book files or third-party share links (e.g. Baidu pan) are stored. `forthespada/CS-Books` is imported by title only for that reason.

## Review queue, provisional entries
`node scripts/resolve-review.mjs --apply` judges each `review-queue.json` item (`src/review-judge.mjs`: title/main title, author surnames, edition, ISBN) and records `evidence`, `recommendation`, `confidence`. Only high-confidence cases get a `decision` (same author + title + edition = `merge`; generic title with one different named author each = `separate`). Everything else stays pending: the importer keeps the candidate as its own entry flagged `possibleDuplicateOf` (shown on its detail page) and `docs/REVIEW-REPORT.md` lists it with a recommendation. Decide an item by setting `decision` (`merge`/`separate`) and re-running `node scripts/import-github.mjs --apply`: `separate` clears the flag, `merge` folds the entry into the canonical record as attribution, but is refused while the flagged entry has reading progress. `--accept-separate` bulk-accepts the "probably different books" recommendations.

## Languages and coverage
Entries from non-English lists carry `language` (ISO code; English is the default and omitted) and have a language filter. Free Programming Books is imported from all `books/`, `courses/`, `casts/` and `more/` lists. freeCodeCamp is imported as one course per live superblock (`curriculum.json`). `awesome` is imported as a curated subset (learning-relevant sections only); the repos it links to are reference entries, not crawled.

## Local file hashes
`learning/library/books/` files are matched to entries by file name first. Otherwise by content: entries from repo-hosted files store `blobShas` (the git blob SHA GitHub's tree API lists, so no download was needed), and a local file with the same git blob SHA-1 (or an entry `sha256`) is treated as that resource's local copy, whatever it is named. Hashes are computed only for local files (`src/file-hash.mjs`, cache in `books/.hash-cache.json`, gitignored). Matching never requires hashes.

## Link repair
`node scripts/repair-links.mjs [--apply]` re-verifies dead links twice, re-checks blocked/error links with browser-like headers (a success upgrades them; they are never downgraded to dead without a repeated 404/410/DNS failure), then looks for a replacement: URL variant, GitHub rename (API), Wayback snapshot. Results: `link-repairs.json`. `--apply` moves a verified replacement into `url` (old URL kept in `altUrls` so attribution and dedup survive) or stores `archiveUrl`.
