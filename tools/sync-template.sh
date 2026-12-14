#!/usr/bin/env bash
# Copy the reused stylesheets of SovereignWebsite/Site__Template__Health-Check, byte for byte, at one pinned commit, into
# site/vendor/health-check/<commit>/ (the template's own paths), and write MANIFEST.json (sha256 of each, made from git).
# Never edit a copied file: what must differ lives in this site's own files. Move the pin only when
# cl-1.health.template says a commit is reviewed (cl-1.google.dev) and scanned (cl-1.security.semgrep).
# The template's JavaScript (G17 included) is not copied here: it comes from its frozen API, site/api/v0/v0.N/, copied
# whole by tools/sync-api.sh and checked against that version's manifest.json (tests/vendor.test.mjs).
#   bash tools/sync-template.sh 40f60a0 [path to a clone of the template]
set -euo pipefail
PIN="${1:?template commit, e.g. 75fd07e}"; SRC="${2:-}"
cd "$(git rev-parse --show-toplevel)"
FILES=(
  site/assets/visit.css site/assets/home.css site/assets/landing.css site/assets/doc.css
)
if [ -z "$SRC" ]; then SRC=$(mktemp -d); git clone -q https://github.com/SovereignWebsite/site__template__health-check "$SRC"; fi
FULL=$(git -C "$SRC" rev-parse "$PIN^{commit}")
OUT="site/vendor/health-check/$PIN"; rm -rf "$OUT"; mkdir -p "$OUT"
python3 - "$SRC" "$FULL" "$PIN" "$OUT" "${FILES[@]}" <<'PY'
import hashlib, json, os, subprocess, sys
src, full, pin, out, *files = sys.argv[1:]
entries = []
for f in files:
    data = subprocess.run(["git", "-C", src, "show", f"{full}:{f}"], check=True, capture_output=True).stdout
    rel = f[len("site/"):]
    os.makedirs(os.path.dirname(f"{out}/{rel}"), exist_ok=True)
    open(f"{out}/{rel}", "wb").write(data)
    entries.append({"path": rel, "from": f, "sha256": hashlib.sha256(data).hexdigest(), "size": len(data)})
json.dump({"template": "SovereignWebsite/Site__Template__Health-Check", "commit": full, "pin": pin,
           "rule": "Copied byte for byte; never edited. tests/vendor.test.mjs checks each file against this list.",
           "files": entries}, open(f"{out}/MANIFEST.json", "w"), indent=1)
open(f"{out}/MANIFEST.json", "a").write("\n")
print(f"copied {len(entries)} files from {full[:7]} into {out}")
PY
