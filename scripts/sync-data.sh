#!/usr/bin/env bash
# Refresh data/ from the live site's public JSON, then commit and push if anything changed.
# Run after each site data update. Usage: scripts/sync-data.sh [--no-push]
set -euo pipefail
cd "$(dirname "$0")/.."
BASE="https://canmyagenttrade.com/api/v1"
for f in platforms clients countries docs; do
  tmp="$(mktemp)"
  curl -fsS --max-time 30 "$BASE/$f.json" -o "$tmp"
  python3 -c 'import json,sys; json.dump(json.load(open(sys.argv[1])), open(sys.argv[2],"w"), indent=1, ensure_ascii=False, sort_keys=True)' "$tmp" "data/$f.json"
  rm -f "$tmp"
done
date -u +%Y-%m-%dT%H:%M:%SZ > data/SYNCED_AT
git add data
if git diff --cached --quiet -- data ':!data/SYNCED_AT'; then
  git restore --staged data/SYNCED_AT 2>/dev/null || true
  git checkout -- data/SYNCED_AT 2>/dev/null || true
  echo "data unchanged"
  exit 0
fi
git commit -q -m "data: sync from canmyagenttrade.com $(cat data/SYNCED_AT)"
[ "${1:-}" = "--no-push" ] || git push -q origin main
echo "data synced"
