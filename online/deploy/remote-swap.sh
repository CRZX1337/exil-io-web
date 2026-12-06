#!/usr/bin/env bash
# Runs on the box as the unprivileged `deploy` user: puts a new binary in place, restarts
# the service (the one sudo rule that user has) and rolls back if the new binary does not
# answer /status with the expected version.
#
# Inputs (environment): EXIL_DIR (/srv/apps/exil-io), EXIL_PORT (8010), EXIL_VERSION
set -euo pipefail
DIR="${EXIL_DIR:-/srv/apps/exil-io}"
PORT="${EXIL_PORT:-8010}"
VER="${EXIL_VERSION:-manual}"
cd "$DIR"

# A binary that dies immediately trips systemd's start limit ("start request repeated too
# quickly"), and then even a good binary refuses to start until the limit is reset.
restart() {
  sudo -n systemctl reset-failed exil-io 2>/dev/null || true
  sudo -n systemctl restart exil-io && return 0
  sleep 3
  sudo -n systemctl reset-failed exil-io 2>/dev/null || true
  sudo -n systemctl restart exil-io
}

[ -f exil-io-server.new ] || { echo "no exil-io-server.new in $DIR"; exit 1; }
cp -a exil-io-server exil-io-server.prev 2>/dev/null || true
mv exil-io-server.new exil-io-server          # rename, not cp: cp onto a running binary gives ETXTBSY
chmod 755 exil-io-server
restart || true                               # a failure here is handled by the status check below

status=""
for _ in $(seq 1 20); do
  sleep 1
  status=$(curl -fsS "http://127.0.0.1:$PORT/status" 2>/dev/null || true)
  [ -n "$status" ] && break
done

if [ -z "$status" ] || ! printf '%s' "$status" | grep -q "\"version\":\"$VER\""; then
  echo "new binary did not come up as $VER (status: ${status:-none}): rolling back"
  if [ -f exil-io-server.prev ]; then
    cp -a exil-io-server.prev exil-io-server.restore && mv exil-io-server.restore exil-io-server  # rename: cp onto a running binary gives ETXTBSY
  fi
  restart
  journalctl -u exil-io -n 10 --no-pager 2>/dev/null || true
  exit 1
fi
echo "running: $status"
