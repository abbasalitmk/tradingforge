#!/usr/bin/env bash
# Runs on the server, once per deploy, right before the containers start: next build number and the time of the deploy.
# The dashboard shows both under the TradeForger name (compose hands .env.build to `web`; /api/build reads it).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
FILE=.env.build
last=$(sed -n 's/^TF_BUILD_NUMBER=\([0-9][0-9]*\)$/\1/p' "$FILE" 2>/dev/null || true)
printf 'TF_BUILD_NUMBER=%s\nTF_BUILD_AT=%s\n' "$(( ${last:-0} + 1 ))" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$FILE.tmp"
mv "$FILE.tmp" "$FILE"
echo "build $(sed -n 's/^TF_BUILD_NUMBER=//p' "$FILE") at $(sed -n 's/^TF_BUILD_AT=//p' "$FILE")"
