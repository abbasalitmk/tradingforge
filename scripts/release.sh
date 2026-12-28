#!/usr/bin/env bash
# Runs on the server after `tradeforger-engine:next` and/or `tradeforger-web:next` are built: puts them live.
#   ./scripts/release.sh engine web     (default: both)
# Refuses in market hours or with a real trade open, keeps the running images as :rollback, stamps the build.
# Never touches Caddy or Postgres, and never arms LIVE.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
[ $# -gt 0 ] || set -- engine web
for s in "$@"; do case "$s" in engine|web) ;; *) echo "unknown service: $s"; exit 1 ;; esac; done

dow=$(TZ=Asia/Kolkata date +%u); hhmm=$(TZ=Asia/Kolkata date +%H%M)
if (( dow <= 5 && 10#$hhmm >= 900 && 10#$hhmm <= 1535 )) && [ "${FORCE_DEPLOY:-}" != 1 ]; then
  echo "NSE market hours: not released"; exit 1
fi

ask() {
  docker compose exec -T engine node -e '
fetch("http://127.0.0.1:4000/state", { headers: { Authorization: "Bearer " + process.env.TF_ENGINE_TOKEN } }).then((r) => r.json()).then((s) =>
  console.log(s.openReal ?? s.positions.filter((p) => p.broker !== "PAPER" && !["CLOSED", "CANCELLED", "REJECTED"].includes(p.state)).length)).catch(() => process.exit(1))' </dev/null 2>/dev/null
}
open=$(ask || echo unknown)
[ "$open" = 0 ] || { echo "open real trades: $open, not released"; exit 1; }

for s in "$@"; do
  docker image inspect "tradeforger-$s:next" >/dev/null
  if [ "$(docker image inspect -f '{{.Id}}' "tradeforger-$s:next")" != "$(docker image inspect -f '{{.Id}}' "tradeforger-$s:latest")" ]; then
    docker tag "tradeforger-$s:latest" "tradeforger-$s:rollback"
    docker tag "tradeforger-$s:next" "tradeforger-$s:latest"
  fi
done
bash scripts/stamp-build.sh
# `web` always: it shows the new build number.
docker compose up -d --no-deps --no-build "$@" web

for _ in $(seq 1 40); do ask >/dev/null && { echo "engine answers"; exit 0; }; sleep 2; done
echo "the engine does not answer; go back with the :rollback images"; exit 1
