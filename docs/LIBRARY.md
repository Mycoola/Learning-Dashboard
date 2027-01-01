# Learning Library

Nav: **Learning Library** (`#library`, `#library/<bookId>`). Code: `src/library.mjs`, `public/library.js`. Tests: `tests/library.test.mjs`.

## Layout
- `learning/library/catalog.json`: committed catalog (54 books imported from `iamindian/References_Books` @ `71177c0`): title, author, category, topics, formats, files, source, license. `totalPagesHint` is null until known; total pages are entered in the UI.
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
