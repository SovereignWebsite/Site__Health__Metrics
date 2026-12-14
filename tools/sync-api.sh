#!/usr/bin/env bash
# Copy one released version of Site__Template__Health-Check's API, byte for byte and whole, into site/api/vN/vN.M/,
# and check its manifest.json against the sha256 the release named. The folder is never edited: a fix is a new
# version. tests/vendor.test.mjs checks every file against that manifest; tools/stamp-assets.mjs leaves it unstamped.
# Pin a version only once cl-1.google.dev has reviewed it and cl-1.security.semgrep has attested it.
#   bash tools/sync-api.sh v0/v0.2 <template commit> <manifest sha256> [path to a clone of the template]
set -euo pipefail
VER="${1:?API version, e.g. v0/v0.2}"; PIN="${2:?template commit}"; WANT="${3:?manifest.json sha256 from the release}"; SRC="${4:-}"
cd "$(git rev-parse --show-toplevel)"
if [ -z "$SRC" ]; then SRC=$(mktemp -d); git clone -q https://github.com/SovereignWebsite/site__template__health-check "$SRC"; fi
FULL=$(git -C "$SRC" rev-parse "$PIN^{commit}")
rm -rf site/api; mkdir -p site
git -C "$SRC" archive "$FULL" "site/api/$VER" | tar -x -C .
GOT=$(sha256sum "site/api/$VER/manifest.json" | cut -d' ' -f1)
[ "$GOT" = "$WANT" ] || { echo "manifest.json is $GOT, not the released $WANT" >&2; exit 1; }
echo "copied API $VER from ${FULL:0:7} into site/api/$VER (manifest $GOT); set the pin in tests/vendor.test.mjs"
