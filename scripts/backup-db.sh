#!/usr/bin/env bash
# Daily database backup, run on the VPS by /etc/cron.d/tradeforger-backup (16:30 IST).
# Keeps the newest 30 `daily-*.dump` files and touches nothing else in the folder.
#
# Restore into a NEW database first and check it, never straight over the live one:
#   docker compose exec -T postgres createdb -U tradeforger restore_check
#   docker compose exec -T postgres pg_restore -U tradeforger -d restore_check < FILE
set -euo pipefail
umask 077

APP_DIR="${APP_DIR:-/opt/tradeforger}"
DIR="${BACKUP_DIR:-/root/tf-backups}"
KEEP="${KEEP:-30}"

mkdir -p "$DIR"
cd "$APP_DIR"
file="$DIR/daily-$(TZ=Asia/Kolkata date +%Y%m%d-%H%M%S).dump"
part="$file.part"
trap 'rm -f "$part"' EXIT

docker compose exec -T postgres pg_dump -U tradeforger -d tradeforger -Fc < /dev/null > "$part"

# A dump cut short cannot be listed; an old good one is only dropped after a new one passes.
tables=$(docker compose exec -T postgres pg_restore --list < "$part")
for t in audit_log trade_log positions setup_history history_events engine_state; do
  grep -q "TABLE DATA public $t " <<< "$tables" || { echo "backup FAILED: table $t is missing" >&2; exit 1; }
done
mv "$part" "$file"

mapfile -t old < <(ls -1 "$DIR"/daily-*.dump | sort -r | tail -n "+$((KEEP + 1))")
if (( ${#old[@]} )); then rm -f -- "${old[@]}"; fi
echo "backup ok: $file ($(stat -c %s "$file") bytes), $(ls -1 "$DIR"/daily-*.dump | wc -l) kept"
