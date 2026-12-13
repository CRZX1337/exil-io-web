#!/usr/bin/env bash
# Deploy exil-io to the Linux box that runs nginx. Run from the repository root.
#
#   EXIL_HOST=root@host  EXIL_KEY=~/.ssh/key  ./online/deploy/deploy.sh
#
# Environment:
#   EXIL_HOST    user@host over SSH (required). root, or a user with passwordless sudo.
#   EXIL_KEY     SSH private key file (required; kept outside the repository)
#   EXIL_DOMAIN  domain whose nginx site serves the game      (default crzx.space)
#   EXIL_PORT    loopback port for the game server            (default 8010)
#   EXIL_PREFIX  public path prefix                           (default /exil-io)
#   EXIL_BIN     prebuilt x86-64 Linux binary; skips the build on the box
#   EXIL_VERSION version string shown by /status              (default: short git SHA)
#
# It rebuilds the pages, ships the server source (or the binary), and runs
# online/deploy/remote-install.sh there: user + /srv/apps/exil-io, systemd unit, nginx
# route (snippet + include, validated with nginx -t, reloaded only when valid), health
# checks, and rollback of the previous binary if the new one does not answer /status.
set -euo pipefail
cd "$(dirname "$0")/../.."

: "${EXIL_HOST:?set EXIL_HOST=user@host}" "${EXIL_KEY:?set EXIL_KEY=/path/to/private/key}"
DOMAIN="${EXIL_DOMAIN:-crzx.space}"
PORT="${EXIL_PORT:-8010}"
PREFIX="${EXIL_PREFIX:-/exil-io}"
VER="${EXIL_VERSION:-$(git rev-parse --short HEAD 2>/dev/null || echo manual)}"
SSH=(ssh -i "$EXIL_KEY" -o IdentitiesOnly=yes -o BatchMode=yes "$EXIL_HOST")
SCP=(scp -i "$EXIL_KEY" -o IdentitiesOnly=yes -o BatchMode=yes)

echo "== pages"
./build.sh

echo "== pack"
TMP="$(mktemp -d)"
tar czf "$TMP/src.tgz" --exclude=target -C online/server .
tar czf "$TMP/pages.tgz" index.html offline.html manifest.webmanifest og.png icon-192.png icon-512.png apple-touch-icon.png
tar czf "$TMP/deploy.tgz" -C online/deploy exil-io.service remote-install.sh nginx-add-include.py nginx

echo "== upload"
"${SCP[@]}" "$TMP/src.tgz" "$TMP/pages.tgz" "$TMP/deploy.tgz" "$EXIL_HOST":/tmp/

BUILD_ENV="EXIL_BUILD=1"
if [ -n "${EXIL_BIN:-}" ]; then
  echo "== upload prebuilt binary"
  "${SCP[@]}" "$EXIL_BIN" "$EXIL_HOST":/tmp/exil-io-server
  BUILD_ENV="EXIL_BUILD=0 EXIL_BIN=/tmp/exil-io-server"
fi

echo "== install on $EXIL_HOST ($DOMAIN$PREFIX -> 127.0.0.1:$PORT)"
"${SSH[@]}" "set -e
  mkdir -p /tmp/exil-io-pages /tmp/exil-io-deploy
  tar xzf /tmp/pages.tgz -C /tmp/exil-io-pages
  tar xzf /tmp/deploy.tgz -C /tmp/exil-io-deploy
  RUN=bash; [ \"\$(id -u)\" = 0 ] || RUN='sudo -n bash'
  EXIL_PORT='$PORT' EXIL_DOMAIN='$DOMAIN' EXIL_PREFIX='$PREFIX' EXIL_VERSION='$VER' \
  EXIL_SRC_TGZ=/tmp/src.tgz $BUILD_ENV \$RUN /tmp/exil-io-deploy/remote-install.sh"

rm -rf "$TMP"
echo "== done: https://$DOMAIN$PREFIX/"
