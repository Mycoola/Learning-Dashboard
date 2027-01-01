# Tracks

A track is a folder under `LEARNING_DIR` (default `~/learning`) with `MISSION.md`, optional `lessons/*.html` and `learning-records/*.md`. The server lists them; progress (lesson ticks) is the browser's `learning-progress` key. Tracks: `egm` (hand-written) and `qa-dashboard` (generated).

## QA Dashboard track

Source: `chartswapDocs/agents/qa-dashboard-learning-resources.html` (read-only). Generate or refresh:

```bash
npm run build:qa            # -> $LEARNING_DIR/qa-dashboard  (override source with QA_PORTAL_SRC)
```

- 21 portal lessons + the resource library become `lessons/NN-<id>.html`; shared assets `qa-portal.{css,js}`, `qa-library.js`, `qa-shim.js` sit next to them (not listed as lessons). The generator fails loudly if the source's shape changes.
- **Progress**: one system. Lesson completion uses the dashboard's Mark complete. In-lesson state (quiz score, checklists, library ticks) is kept per track in `localStorage['learning-embed:qa-dashboard']` through a postMessage bridge (`public/app.js`, `scripts/qa-shim.js`), because lesson frames are sandboxed and have no storage.
- **Code references** open a read-only viewer: `/code/qa-dashboard/<path>#L<line>`, rooted at `QA_DASHBOARD_DIR` (default `~/Documents/repos/qa-dashboard`). Blocks `.git`, `node_modules`, `.env*`, keys/secrets, symlink escapes, files >2 MB. Line numbers match the revision named in the Start lesson.
- **Unsupported** (sandbox / single progress system): portal Export/Reset progress, library Export/Reset/Link-progress-file, the source's own theme toggle and sidebar (the dashboard's navigation and theme replace them), per-lesson "mark complete" checkbox (replaced by the dashboard's).
- Cross-lesson buttons ("Next", `data-go`) navigate the dashboard; external and code links open in a new tab via the bridge.
