#!/usr/bin/env bash
# (Re)start the AION runtime on the QNX target: aion_supervisor, then aion_bridge on tcp/7070.
#   scripts/qnx_start.sh [--deploy] [--priority N]
# --deploy copies build/aion_supervisor and build/aion_bridge first.
# Logs: /tmp/aion/supervisor.log and /tmp/aion/bridge.log on the target.
set -euo pipefail
cd "$(dirname "$0")/.."
PRIO=""
DEPLOY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --deploy) DEPLOY=1 ;;
    --priority) PRIO="-p $2"; shift ;;
    *) echo "usage: $0 [--deploy] [--priority N]" >&2; exit 2 ;;
  esac
  shift
done
# Running executables cannot be overwritten on QNX: stop them and wait until they have exited
# before deploying (a fixed short sleep once lost this race during E08). SIGTERM first, SIGKILL
# after 2 s; fail if they are still there after 4 s.
scripts/qnx_ssh.sh run 'slay -f aion_bridge aion_supervisor >/dev/null 2>&1
i=0
while pidin -f n | grep -q -e aion_bridge -e aion_supervisor; do
  i=$((i+1))
  if [ $i -eq 20 ]; then slay -f -s KILL aion_bridge aion_supervisor >/dev/null 2>&1; fi
  if [ $i -ge 40 ]; then echo "qnx_start: aion_bridge/aion_supervisor did not exit" >&2; exit 1; fi
  sleep 0.1
done
true'
if [ "$DEPLOY" = 1 ]; then scripts/qnx_ssh.sh deploy build/aion_supervisor build/aion_bridge; fi
scripts/qnx_ssh.sh run "cd /tmp/aion
slay -f aion_bridge aion_supervisor >/dev/null 2>&1; sleep 0.3
nohup ./aion_supervisor $PRIO > supervisor.log 2>&1 &
sleep 0.5
nohup ./aion_bridge -P 7070 $PRIO > bridge.log 2>&1 &
sleep 0.5
cat supervisor.log bridge.log
pidin -p aion_supervisor -p aion_bridge -f an 2>/dev/null || true"
