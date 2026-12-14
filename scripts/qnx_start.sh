#!/usr/bin/env bash
# (Re)start the AION fleet runtime on the QNX target: for every machine of specifications/fleet.yaml,
# its aion_supervisor (own channel name) and its aion_bridge (own TCP port, 7070 for warehouse_bot).
#   scripts/qnx_start.sh [--deploy] [--priority N] [--no-faults] [--only <machine>]
# --deploy     copies each machine's build output (supervisor, bridge, policy_tests) first.
# --no-faults  starts the bridges without -F (STALL / RESUME fault injection refused).
# --only       starts only the reference machine set by name (other fleet processes are left alone).
# Logs: <target_dir>/supervisor.log and <target_dir>/bridge.log on the target.
set -euo pipefail
cd "$(dirname "$0")/.."
PRIO=""
DEPLOY=0
FAULTS="-F"
ONLY=""
while [ $# -gt 0 ]; do
  case "$1" in
    --deploy) DEPLOY=1 ;;
    --priority) PRIO="-p $2"; shift ;;
    --no-faults) FAULTS="" ;;
    --only) ONLY="$2"; shift ;;
    *) echo "usage: $0 [--deploy] [--priority N] [--no-faults] [--only machine]" >&2; exit 2 ;;
  esac
  shift
done
mapfile -t FLEET < <(node scripts/fleet.ts list | tr -d '\r')
if [ -n "$ONLY" ]; then
  mapfile -t FLEET < <(printf '%s\n' "${FLEET[@]}" | awk -v m="$ONLY" '$1 == m')
  [ ${#FLEET[@]} -eq 1 ] || { echo "qnx_start: unknown machine $ONLY" >&2; exit 2; }
fi

# Running executables cannot be overwritten on QNX: stop them and wait until they have exited
# before deploying (a fixed short sleep once lost this race during E08). SIGTERM first, SIGKILL
# after 2 s; fail if they are still there after 4 s. Every fleet process has one of these names.
scripts/qnx_ssh.sh run 'slay -f aion_bridge aion_supervisor >/dev/null 2>&1
i=0
while pidin -f n | grep -q -e aion_bridge -e aion_supervisor; do
  i=$((i+1))
  if [ $i -eq 20 ]; then slay -f -s KILL aion_bridge aion_supervisor >/dev/null 2>&1; fi
  if [ $i -ge 40 ]; then echo "qnx_start: aion_bridge/aion_supervisor did not exit" >&2; exit 1; fi
  sleep 0.1
done
true'

START=""
for row in "${FLEET[@]}"; do
  read -r id port _gen build dir name <<<"$row"
  if [ "$DEPLOY" = 1 ]; then
    AION_TARGET_DIR="$dir" scripts/qnx_ssh.sh deploy "$build/aion_supervisor" "$build/aion_bridge" "$build/policy_tests"
  fi
  START+="cd $dir
nohup ./aion_supervisor -n $name $PRIO > supervisor.log 2>&1 &
sleep 0.3
nohup ./aion_bridge -P $port -n $name $FAULTS $PRIO > bridge.log 2>&1 &
sleep 0.3
echo \"== $id (tcp/$port, channel $name)\"; cat supervisor.log bridge.log
"
done
scripts/qnx_ssh.sh run "$START
pidin -p aion_supervisor -p aion_bridge -f an 2>/dev/null || true"
