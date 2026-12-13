#!/usr/bin/env bash
# E08 build reproducibility: fresh checkout -> regenerate -> compile -> deploy -> run -> reproduce E02.
#
#   scripts/e08_reproduce.sh <reference-results-dir> [commit]
#
# Clones this repository at <commit> (default HEAD) into .e08/<sha>/ (gitignored), installs with
# `npm ci`, regenerates generated/ and checks it is byte-identical to the committed files, builds
# the QNX binaries with q++ (QNX SDP from QNX_SDP, default D:\QNXHACKS), deploys and starts them
# on the guest, runs E02 from the clone, and compares the per-tick (mask, target, reason, x, v)
# trace of the LiDAR run with the reference run in <reference-results-dir>.
# Writes E08.log and E08.json into <reference-results-dir>. Never deletes anything.
set -euo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
REF="${1:?usage: scripts/e08_reproduce.sh <reference-results-dir> [commit]}"
REF="$(cd "$REF" && pwd)"
SHA="$(git -C "$REPO" rev-parse "${2:-HEAD}")"
DIR="$REPO/.e08/${SHA:0:10}-$(date +%Y%m%d-%H%M%S)"
LOG="$REF/E08.log"
mkdir -p "$REPO/.e08"
: > "$LOG"
step() { echo "== $*" | tee -a "$LOG"; }
run() { echo "\$ $*" >> "$LOG"; "$@" >> "$LOG" 2>&1; }

step "commit $SHA -> $DIR"
run git clone --quiet --no-local "$REPO" "$DIR"
run git -C "$DIR" checkout --quiet --detach "$SHA"
run git -C "$DIR" log -1 --format='%H %s'

step "npm ci"
(cd "$DIR" && run npm ci --no-audit --no-fund)

step "regenerate generated/ from specifications/warehouse_bot.yaml"
(cd "$DIR" && run npm run compile:spec)
REGEN_DIFF="$(git -C "$DIR" status --porcelain -- generated)"
if [ -z "$REGEN_DIFF" ]; then REGEN=identical; else REGEN=different; echo "$REGEN_DIFF" >> "$LOG"; fi
echo "regenerated artifacts: $REGEN" | tee -a "$LOG"

step "engine and host tests in the clone"
(cd "$DIR" && run npm test)

step "q++ build"
(cd "$DIR" && run cmd //c "scripts\\build_qnx.bat")
BUILD_ID="$(sed -n 's/.*"\(.*\)".*/\1/p' "$DIR/build/build_id.h")"
echo "build id: $BUILD_ID" | tee -a "$LOG"
(cd "$DIR/build" && sha256sum aion_supervisor aion_bridge policy_tests) | tee -a "$LOG"

step "deploy and start on the guest"
(cd "$DIR" && run bash scripts/qnx_start.sh --deploy)

step "generated truth table on the guest"
(cd "$DIR" && run bash scripts/qnx_ssh.sh deploy build/policy_tests)
(cd "$DIR" && run bash scripts/qnx_ssh.sh run '/tmp/aion/policy_tests')

step "run E02 from the clone"
(cd "$DIR" && run node host/src/cli/experiments.ts --only E02 --out "$DIR/e08-results")

step "compare with the reference E02"
node - "$REF/E02-lidar.csv" "$DIR/e08-results/E02-lidar.csv" "$DIR/e08-results/summary.json" "$REF/E08.json" \
  "$SHA" "$BUILD_ID" "$REGEN" <<'EOF' | tee -a "$LOG"
const fs = require("fs");
const [refCsv, newCsv, newSummary, out, sha, buildId, regen] = process.argv.slice(2);
// Normalized tuple per tick: tick, mask, target, reason, x, v (timing columns excluded).
const tuples = (f) => {
  const [head, ...rows] = fs.readFileSync(f, "utf8").trim().split("\n");
  const h = head.split(",");
  const col = (r, n) => r.split(",")[h.indexOf(n)];
  return rows.map((r) => ["tick", "mask", "target_mm_s", "reason", "x_mm", "v_mm_s"].map((n) => col(r, n)).join("|"));
};
const a = tuples(refCsv);
const b = tuples(newCsv);
let mismatches = 0;
let first = null;
for (let i = 0; i < Math.max(a.length, b.length); i++) {
  if (a[i] !== b[i]) {
    mismatches++;
    if (first === null) first = i;
  }
}
const e02 = JSON.parse(fs.readFileSync(newSummary, "utf8")).experiments.find((e) => e.id === "E02-lidar");
const result = {
  commit: sha,
  build_id: buildId,
  regenerated_artifacts: regen,
  e02_pass_in_clone: e02 ? e02.pass : false,
  guest_revocation_tick: e02 ? e02.metrics.guest_revocation_tick : null,
  reference_ticks: a.length,
  reproduced_ticks: b.length,
  tuple_mismatches: mismatches,
  first_mismatch_row: first,
  pass: regen === "identical" && !!e02 && e02.pass && mismatches === 0 && a.length === b.length,
};
fs.writeFileSync(out, JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(result, null, 2));
process.exit(result.pass ? 0 : 1);
EOF
step "done: the guest now runs build $BUILD_ID from $DIR"
