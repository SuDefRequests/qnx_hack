#!/usr/bin/env bash
# Deploy build/ outputs to the QNX target and run a command there.
#   scripts/qnx_ssh.sh deploy [files...]   copy files (default: all of build/ except toolchain.txt) to /tmp/aion
#                                          (or to AION_TARGET_DIR, e.g. /tmp/aion/fleet/arm_cell)
#   scripts/qnx_ssh.sh run '<command>'     run a shell command on the target
# Target from AION_QNX_HOST (default 192.168.91.128), key from AION_QNX_KEY.
set -euo pipefail
HOST="${AION_QNX_HOST:-192.168.91.128}"
KEY="${AION_QNX_KEY:-$HOME/.ssh/aion_qnx_ed25519}"
DIR="${AION_TARGET_DIR:-/tmp/aion}"
case "$DIR" in /tmp/aion|/tmp/aion/*) ;; *) echo "qnx_ssh: AION_TARGET_DIR must be under /tmp/aion" >&2; exit 2 ;; esac
OPTS=(-q -i "$KEY" -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile="$HOME/.ssh/aion_known_hosts" -o ConnectTimeout=10 -o BatchMode=yes)
cd "$(dirname "$0")/.."
case "${1:-}" in
  deploy)
    shift
    files=("$@")
    if [ ${#files[@]} -eq 0 ]; then mapfile -t files < <(find build -maxdepth 1 -type f ! -name '*.txt'); fi
    # Upload into a staging folder, then rename into place. Writing over an executable that is
    # running (or has only just exited) fails on QNX with "dest open ... Failure"; a rename
    # replaces the directory entry instead and is safe even while the old binary still runs.
    ssh "${OPTS[@]}" "root@$HOST" "mkdir -p $DIR/.incoming"
    scp "${OPTS[@]}" "${files[@]}" "root@$HOST:$DIR/.incoming/"
    names=()
    for f in "${files[@]}"; do names+=("$(basename "$f")"); done
    ssh "${OPTS[@]}" "root@$HOST" "cd $DIR/.incoming && chmod +x ${names[*]} && mv -f ${names[*]} $DIR/"
    echo "qnx_ssh: deployed ${#files[@]} file(s) to $HOST:$DIR"
    ;;
  run)
    shift
    ssh "${OPTS[@]}" "root@$HOST" "$*"
    ;;
  *)
    echo "usage: $0 deploy [files...] | run '<command>'" >&2
    exit 2
    ;;
esac
