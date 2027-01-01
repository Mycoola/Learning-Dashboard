# Career integration

This app receives career learning needs from the Jobs Dashboard, matches them to tracks/resources, and records competency evidence. Full documentation (ownership, contracts, sync, migration): `jobs-dashboard/docs/INTEGRATION.md`.

- State: `LEARNING_STATE_DIR` (default `~/.learning-dashboard`): `needs.json`, `evidence.jsonl` (append-only), `resources.json`, `sync.json`. Tracks in `LEARNING_DIR` are never written.
- Skill map: `config/skill-map.json`. Code: `src/career.mjs`, `public/career.js`. Tests: `tests/career.test.mjs`.
- Run with `PORT=4179 JOBS_URL=http://127.0.0.1:8787 npm start`.
