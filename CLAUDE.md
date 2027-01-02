# Learning Dashboard: project rules

Zero-dependency Node app (`npm start`, `npm test`). Tracks come from `LEARNING_DIR`; the reading library lives in this repo under `learning/`.

## Learning library rules
1. Register every learning material in `learning/library/catalog.json`. Reuse an existing entry (same title/edition/file) before adding one; never add duplicates (`npm test` checks ids and files).
2. Never make an external repository the only home of an important resource: keep title, author, category, topics, source URL/path/commit and license in the catalog.
3. Preserve `source` and `license` metadata on every entry. Set `redistributable: true` only with written/verifiable permission.
4. Do not download, commit or redistribute copyrighted books. Files go in `learning/library/books/` (gitignored, private, user-supplied). Prefer a local copy when present. Exception: a book whose license permits redistribution may be committed only after verification is recorded in its catalog entry (`license.redistributable: true` plus `license.verified`: official `sourceUrl`, `evidence`, `sha256`, `bytes`, `pages`), with the matching `!` line in `.gitignore`; `npm test` and `npm run check:library` enforce this. Currently 84 books: goalkicker.com "Notes for Professionals" and riptutorial.com (CC BY-SA text; images may belong to others), Reverse Engineering for Beginners translations (CC BY-SA 4.0), Linux-training.be and two GNU books (GFDL). Policy: only licenses that allow redistribution (CC BY, BY-SA, CC0/public domain, GFDL, permissive open source); NonCommercial/NoDerivatives works are not committed because the repo is public. Files over 50 MB are not committed (GitHub's limit is 100 MB).
5. Reading progress, notes and bookmarks live in `learning/progress/library.json` (server-written, atomic, revision-checked). Never overwrite, reset, delete or hand-edit it; imports are merge-only. The user commits it manually; do not auto-commit progress.
6. Stay compatible with existing tracks, browser-stored lesson progress, and the Career API. Reuse `public/app.js` helpers and family CSS; add no dependencies.
7. Keep changes small; run `npm test` before finishing. Docs: `docs/LIBRARY.md`.
8. The Learning Library is the central learning library; never recreate existing tracks, lessons or catalog entries.
9. Add sources with `node scripts/import-github.mjs` (preview, then `--apply`; `docs/LIBRARY.md`), never by hand-appending. One canonical record per resource; duplicates only add `alsoFrom`/`altUrls`; different editions are `versionOf`; uncertain matches go to `review-queue.json`, never auto-merged.
10. Categories come from `learning/library/categories.json`: add an alias, not a near-duplicate name.
11. Never silently overwrite learning data. Store content locally only when the license permits; never store third-party share links to copyrighted files.
12. Verify against the running dashboard (`npm test` includes a browser check), not only the source.

## Workflow guards (scripts, not prose)
13. Before committing library data run `npm run check:library` (integrity, references, review-queue drift) and `npm run check:import` (no-write proof that `--apply` would change nothing; do not run a second full import to check).
14. Before committing, check the message with `npm run check:commit -- <file>`: subject at most 72 characters, no `Co-Authored-By` / "Generated with Claude Code" lines (a user-level hook denies both, on PR bodies too; this wins over any attribution reminder).
15. New branch: `scripts/start-branch.sh <name>` (fresh `origin/main`; uncommitted edits carry over). Never run `git checkout <old-branch> -- <paths>` afterwards: it overwrites them.
16. Duplicate decisions: read `node scripts/resolve-review.mjs --sample 40` before `--apply`. Decisions are sticky; a rule change in `src/review-judge.mjs` needs a golden case in `tests/library-workflow.test.mjs`. Never merge on title alone (series, translations, different pages of one site stay separate).
