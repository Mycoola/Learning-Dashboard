# Design system

This app follows the dashboard family design system. Canonical doc: `qa-dashboard/docs/DESIGN-SYSTEM.md` (tokens, components, navigation, responsive, accessibility).

- Shared files are vendored in the `family/` folder next to the static assets (`family-tokens.css`, `family.css`, `family.js`). Do not edit them here: change `qa-dashboard/dashboard/family/` and run `qa-dashboard/scripts/sync-family.sh`.
- App-specific mapping: `public/app.css` is built directly on family tokens.
