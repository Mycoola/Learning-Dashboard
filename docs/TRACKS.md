# Tracks

A track is a folder under `LEARNING_DIR` (default `~/learning`) with `MISSION.md`, optional `lessons/*.html` and `learning-records/*.md`. The server lists them; progress (lesson ticks) is the browser's `learning-progress` key. Tracks: `egm` (hand-written) and `qa-dashboard` (generated).

## QA Dashboard track

Source: `chartswapDocs/agents/qa-dashboard-learning-resources.html` (read-only). Generate or refresh:

```bash
npm run build:qa            # -> $LEARNING_DIR/qa-dashboard  (override source with QA_PORTAL_SRC)
```

- 21 portal lessons + the resource library become `lessons/NN-<id>.html`; shared assets `qa-portal.{css,js}`, `qa-library.js`, `qa-shim.js` sit next to them (not listed as lessons). The generator fails loudly if the source's shape changes.
- **Progress**: one system. Lesson completion uses the dashboard's Mark complete. In-lesson state (quiz score, checklists, library ticks) is kept per track in `localStorage['learning-embed:qa-dashboard']` through a postMessage bridge (`public/app.js`, `scripts/qa-shim.js`), because lesson frames are sandboxed and have no storage.
- **Code references** open a read-only viewer: `/code/qa-dashboard/<path>#L<line>`, rooted at `QA_DASHBOARD_DIR` (default `~/Documents/repos/qa-dashboard`). Blocks `.git`, `node_modules`, `.env*` (except `.env.example`/`.env.sample` templates), keys/secrets, symlink escapes, files >5 MB (the lessons link `scenarios/scenarios.json`, 3.1 MB). Line numbers match the revision named in the Start lesson.
- **Learning path**: `GROUPS.json` (generated from the source's `groups`) keeps the original hierarchy, Start, Understand, Run and find, Practice, Create QA tests, Review, plus the resource library; the track page renders lessons under those headings. Tracks without `GROUPS.json` stay flat (EGM).
- **Progress parity**: each lesson shows the source's own progress bar and "Mark this lesson complete" box. Its section flags (`qaPortal.v1.sec`) and the dashboard's lesson ticks are mirrored both ways (`pushSec`/`pullSec` in `public/app.js`), so there is still one completion state. The track page offers Export, Import and Reset progress (they replace the source's, which need a top-level page). Import is merge-only (adds missing progress, never overwrites or removes) and accepts the old portal's `portal-progress.json` or this dashboard's own export, so legacy progress from the `file://` page can be carried over. Migration audit: `docs/QA-MIGRATION-INVENTORY.md`. The lesson filter searches full lesson text for interactive tracks.
- **Unsupported** (sandbox / single progress system): portal Export/Reset progress, library Export/Reset/Link-progress-file, the source's own theme toggle and sidebar (the dashboard's navigation and theme replace them), and the sidebar's feature-name search hits (the Find the Code lesson keeps its feature search).
- Cross-lesson buttons ("Next", `data-go`) navigate the dashboard; external and code links open in a new tab via the bridge.
- **Skill mapping** (`config/skill-map.json`): JavaScript (04, 10, 11) and REST APIs (06). The test-creation lessons (12-19) are deliberately **not** mapped to Apex Testing: they teach Playwright scenario/spec creation for the Node dashboard, and lesson 04 states the repo has no Apex, while the job requirement reads "unit testing" in Salesforce. Map them only to a skill whose job text they actually cover.
