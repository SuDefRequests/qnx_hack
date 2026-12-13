#!/usr/bin/env bash
# Build the AION native runtime for a QNX SDP 8.0 target.
#
#   scripts/build_qnx.sh <generated_dir> <out_dir> <build_id> <variant>
#
#   generated_dir  compiler output containing capabilities.hpp + manifest.json
#   out_dir        new, empty directory for binaries and build_info.json
#   build_id       [A-Za-z0-9._-]{1,47}, embedded in the binaries (HELLO)
#   variant        q++ -V variant, e.g. gcc_ntox86_64 or gcc_ntoaarch64le
#
# Environment: QNX_SDP_ENV (optional) - path to qnxsdp-env.sh to source.
# Exit codes: 0 ok, 2 bad arguments, 3 toolchain missing, 4 artifacts invalid, 5 compile failed.
set -euo pipefail

if [[ $# -ne 4 ]]; then
  echo "usage: $0 <generated_dir> <out_dir> <build_id> <variant>" >&2
  exit 2
fi
GEN="$1"; OUT="$2"; BUILD_ID="$3"; VARIANT="$4"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

[[ "$BUILD_ID" =~ ^[A-Za-z0-9._-]{1,47}$ ]] || { echo "invalid build id" >&2; exit 2; }
[[ "$VARIANT" =~ ^gcc_nto[a-z0-9_]{1,24}$ ]] || { echo "invalid variant" >&2; exit 2; }
[[ -d "$GEN" ]] || { echo "generated dir not found: $GEN" >&2; exit 4; }

if [[ -n "${QNX_SDP_ENV:-}" ]]; then
  if [[ -f "$QNX_SDP_ENV" ]]; then
    # shellcheck disable=SC1090
    source "$QNX_SDP_ENV" >/dev/null
  else
    echo "QNX_SDP_ENV=$QNX_SDP_ENV does not exist" >&2
    exit 3
  fi
fi
if ! command -v q++ >/dev/null 2>&1; then
  echo "q++ not found: install QNX SDP 8.0 and source qnxsdp-env.sh (or set QNX_SDP_ENV)" >&2
  exit 3
fi
echo "toolchain: $(command -v q++)"
echo "QNX_HOST=${QNX_HOST:-unset} QNX_TARGET=${QNX_TARGET:-unset} variant=$VARIANT"

for f in capabilities.hpp manifest.json graph.json generated_tests.cpp; do
  [[ -f "$GEN/$f" ]] || { echo "missing artifact $f" >&2; exit 4; }
done
HDR_HASH="$(sed -n 's/^inline constexpr char SPEC_HASH\[\] = "\([0-9a-f]\{64\}\)";$/\1/p' "$GEN/capabilities.hpp")"
MAN_HASH="$(sed -n 's/^  "spec_hash": "\([0-9a-f]\{64\}\)",$/\1/p' "$GEN/manifest.json")"
if [[ -z "$HDR_HASH" || "$HDR_HASH" != "$MAN_HASH" ]]; then
  echo "spec hash mismatch between capabilities.hpp ($HDR_HASH) and manifest.json ($MAN_HASH)" >&2
  exit 4
fi
echo "spec_hash: $HDR_HASH"

mkdir -p "$OUT"
CXXFLAGS=(-V"$VARIANT" -std=c++17 -O2 -Wall -Wextra -I"$GEN" -I"$ROOT/runtime/include" "-DAION_BUILD_ID=\"$BUILD_ID\"")

set -x
q++ "${CXXFLAGS[@]}" "$ROOT/runtime/supervisor.cpp" -o "$OUT/aion_supervisor" || exit 5
q++ "${CXXFLAGS[@]}" "$ROOT/runtime/bridge.cpp" -o "$OUT/aion_bridge" -lsocket || exit 5
q++ "${CXXFLAGS[@]}" "$ROOT/runtime/controller.cpp" -o "$OUT/aion_controller" -lsocket || exit 5
q++ "${CXXFLAGS[@]}" "$GEN/generated_tests.cpp" -o "$OUT/aion_policy_tests" || exit 5
q++ "${CXXFLAGS[@]}" "$ROOT/runtime/tests/controller_core_test.cpp" -o "$OUT/aion_controller_tests" || exit 5
set +x

sha() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
cat > "$OUT/build_info.json" <<EOF
{
  "build_id": "$BUILD_ID",
  "spec_hash": "$HDR_HASH",
  "variant": "$VARIANT",
  "binaries": {
    "aion_supervisor": "$(sha "$OUT/aion_supervisor")",
    "aion_bridge": "$(sha "$OUT/aion_bridge")",
    "aion_controller": "$(sha "$OUT/aion_controller")",
    "aion_policy_tests": "$(sha "$OUT/aion_policy_tests")",
    "aion_controller_tests": "$(sha "$OUT/aion_controller_tests")"
  }
}
EOF
echo "BUILD OK $BUILD_ID"
