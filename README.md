# Site__Health__Metrics
metrics.health.sovereignweb.site: Submit and follow your health metrics; your data stays in your own Google Drive, with a Google sign-in.

## Expected console line: a blocked Google style

On /records/, the browser console shows one Content Security Policy error: Google's sign-in client
(accounts.google.com/gsi/client) inserts a `<style>` element, and `style-src 'self'` blocks it. This is expected and
harmless. That style only draws Google's rendered button and its One Tap prompt; this site uses the token client
(a pop-up, initTokenClient), which draws nothing on the page, and sign-in works with it blocked. Do not widen
`style-src` to silence it. Only if this site ever renders Google's button or uses One Tap, add exactly
`https://accounts.google.com/gsi/style` to `style-src` then (cl-1.google.dev gen 5, 14 Dec 2026).

## Where the template's code comes from

- `site/api/v0/v0.4/`: Site__Template__Health-Check's API v0.4 (ceae0f9), copied whole and never edited (`tools/sync-api.sh`);
  this site uses G17, measures.mjs and import-csv.mjs from it (never agent-grants.mjs or qr.mjs). `tests/vendor.test.mjs` checks every file against its `manifest.json`.
- `site/vendor/health-check/75fd07e/`: the template's four stylesheets (`tools/sync-template.sh`).
