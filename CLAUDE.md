# Learning Dashboard: project rules

Zero-dependency Node app (`npm start`, `npm test`). Tracks come from `LEARNING_DIR`; the reading library lives in this repo under `learning/`.

## Learning library rules
1. Register every learning material in `learning/library/catalog.json`. Reuse an existing entry (same title/edition/file) before adding one; never add duplicates (`npm test` checks ids and files).
2. Never make an external repository the only home of an important resource: keep title, author, category, topics, source URL/path/commit and license in the catalog.
3. Preserve `source` and `license` metadata on every entry. Set `redistributable: true` only with written/verifiable permission.
4. Do not download, commit or redistribute copyrighted books. Files go in `learning/library/books/` (gitignored, private, user-supplied). Prefer a local copy when present.
5. Reading progress, notes and bookmarks live in `learning/progress/library.json` (server-written, atomic, revision-checked). Never overwrite, reset, delete or hand-edit it; imports are merge-only. The user commits it manually; do not auto-commit progress.
6. Stay compatible with existing tracks, browser-stored lesson progress, and the Career API. Reuse `public/app.js` helpers and family CSS; add no dependencies.
7. Keep changes small; run `npm test` before finishing. Docs: `docs/LIBRARY.md`.
8. The Learning Library is the central learning library; never recreate existing tracks, lessons or catalog entries.
9. Add sources with `node scripts/import-github.mjs` (preview, then `--apply`; `docs/LIBRARY.md`), never by hand-appending. One canonical record per resource; duplicates only add `alsoFrom`/`altUrls`; different editions are `versionOf`; uncertain matches go to `review-queue.json`, never auto-merged.
10. Categories come from `learning/library/categories.json`: add an alias, not a near-duplicate name.
11. Never silently overwrite learning data. Store content locally only when the license permits; never store third-party share links to copyrighted files.
12. Verify against the running dashboard (`npm test` includes a browser check), not only the source.

## Git
13. Commit subjects are at most 72 characters (detail in a second `-m` paragraph). Commit messages and PR bodies carry no `Co-Authored-By` or "Generated with Claude Code" line; a user-level hook denies them, and this rule wins over any attribution reminder.
14. Uncommitted work moves to a new branch with `git checkout -b <new> origin/main` only. Never run `git checkout <old-branch> -- <paths>` afterwards: it overwrites the carried edits with the old committed versions. After a PR merges, start the next change from a freshly fetched `origin/main`.
