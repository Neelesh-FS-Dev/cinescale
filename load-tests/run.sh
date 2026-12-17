#!/usr/bin/env bash
# Reproducible load run: prepare fixtures, run one k6 scenario, verify invariants.
# Usage: SCENARIO=contested RATE=200 DURATION=5s ./load-tests/run.sh <label>
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LABEL="${1:?usage: run.sh <label>}"
export SCENARIO="${SCENARIO:-contested}"
export DATABASE_URL="postgresql://neeleshyadav@localhost:5432/cinescale_loadtest"
export JWT_SECRET="load-test-secret-that-is-long-enough-123"
OUT="$ROOT/docs/benchmarks/results/${LABEL}.json"
mkdir -p "$(dirname "$OUT")"

node "$ROOT/load-tests/prepare.mjs"
SHOW=$(node -e 'const f=require(process.argv[1]); console.log(process.env.SCENARIO==="rush"?f.rush.showId:f.contested.showId)' "$ROOT/load-tests/.generated/fixtures.json")
RUN_ID="$LABEL-$(date +%s)" k6 run --quiet --summary-export="$OUT" "$ROOT/load-tests/k6/booking.js" || true
node "$ROOT/load-tests/verify.mjs" "$SHOW" | tee "$ROOT/docs/benchmarks/results/${LABEL}.invariants.json"
