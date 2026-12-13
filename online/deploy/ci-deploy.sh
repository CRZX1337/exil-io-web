#!/usr/bin/env bash
# CI deploy: ships a prebuilt binary plus the pages to a box where exil-io is already
# installed, and restarts the service.
#
#   EXIL_HOST=deploy@host EXIL_KEY=~/.ssh/ci-key EXIL_BIN=online/server/target/release/exil-io-server \
#     ./online/deploy/ci-deploy.sh
#
# The key belongs to the unprivileged `deploy` user, which may only replace these files and
# run `sudo -n systemctl restart exil-io` (see online/deploy/README notes in online/README.md).
# It cannot get a root shell, touch nginx or create users — first-time setup on a new box is
# `deploy.sh` as root. Rollback on a binary that does not answer /status: remote-swap.sh.
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${EXIL_HOST:?set EXIL_HOST=deploy@host}" "${EXIL_KEY:?set EXIL_KEY=/path/to/key}" "${EXIL_BIN:?set EXIL_BIN=/path/to/exil-io-server}"

DOMAIN="${EXIL_DOMAIN:-crzx.space}"
PREFIX="${EXIL_PREFIX:-/exil-io}"
PORT="${EXIL_PORT:-8010}"
DIR="${EXIL_DIR:-/srv/apps/exil-io}"
VER="${EXIL_VERSION:-$(git rev-parse --short HEAD 2>/dev/null || echo manual)}"
SCP=(scp -i "$EXIL_KEY" -o IdentitiesOnly=yes -o BatchMode=yes)
SSH=(ssh -i "$EXIL_KEY" -o IdentitiesOnly=yes -o BatchMode=yes "$EXIL_HOST")

echo "== pages"
./build.sh

echo "== upload (version $VER)"
"${SCP[@]}" "$EXIL_BIN" "$EXIL_HOST:$DIR/exil-io-server.new"
"${SCP[@]}" index.html offline.html manifest.webmanifest og.png icon-192.png icon-512.png apple-touch-icon.png "$EXIL_HOST:$DIR/"
"${SCP[@]}" online/deploy/remote-swap.sh "$EXIL_HOST:/tmp/exil-io-swap.sh"

echo "== swap + restart"
"${SSH[@]}" "EXIL_DIR='$DIR' EXIL_PORT='$PORT' EXIL_VERSION='$VER' bash /tmp/exil-io-swap.sh"

echo "== check over HTTPS"
code=000
for i in $(seq 1 10); do
  code=$(curl -s -o /dev/null -w '%{http_code}' "https://$DOMAIN$PREFIX/status")
  echo "https://$DOMAIN$PREFIX/status -> $code (try $i)"
  [ "$code" = 200 ] && break
  sleep 2
done
[ "$code" = 200 ] || { echo "public route did not answer 200"; exit 1; }
echo "== done: https://$DOMAIN$PREFIX/"
