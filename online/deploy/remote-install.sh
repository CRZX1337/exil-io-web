#!/usr/bin/env bash
# Runs ON the Linux box as root: installs or updates exil-io (binary, pages, systemd unit,
# nginx route) and rolls back if the server does not answer /status afterwards.
#
# Inputs (environment):
#   EXIL_PORT      loopback port for the game server            (default 8010)
#   EXIL_DOMAIN    domain whose nginx site serves it            (default crzx.space)
#   EXIL_PREFIX    public path prefix                           (default /exil-io)
#   EXIL_BIN       binary to install                            (default /tmp/exil-io-server)
#   EXIL_BUILD     1 = build from EXIL_SRC_TGZ on this box, 0 = EXIL_BIN is ready
#   EXIL_SRC_TGZ   source tarball of online/server              (default /tmp/exil-io-src.tgz)
#   EXIL_PAGES     dir with index.html + offline.html           (default /tmp/exil-io-pages)
#   EXIL_DEPLOY    dir with exil-io.service, nginx/, nginx-add-include.py (default /tmp/exil-io-deploy)
#   EXIL_VERSION   version string baked into the binary         (default "manual")
#
# Idempotent: running it again updates in place. Every nginx edit keeps a timestamped backup.
set -euo pipefail

PORT="${EXIL_PORT:-8010}"
DOMAIN="${EXIL_DOMAIN:-crzx.space}"
PREFIX="${EXIL_PREFIX:-/exil-io}"
BUILD="${EXIL_BUILD:-1}"
SRC_TGZ="${EXIL_SRC_TGZ:-/tmp/exil-io-src.tgz}"
BIN="${EXIL_BIN:-/tmp/exil-io-server}"
PAGES="${EXIL_PAGES:-/tmp/exil-io-pages}"
DEPLOY="${EXIL_DEPLOY:-/tmp/exil-io-deploy}"
DIR=/srv/apps/exil-io

say() { printf '\n== %s\n' "$*"; }
[ "$(id -u)" = 0 ] || { echo "must run as root"; exit 1; }

say "port check ($PORT)"
if ss -ltn | awk '{print $4}' | grep -q ":$PORT\$" && ! systemctl is-active --quiet exil-io; then
  echo "port $PORT is taken by something else: pick another EXIL_PORT"; exit 1
fi

if [ "$BUILD" = 1 ]; then
  say "build on this box"
  [ -f "$SRC_TGZ" ] || { echo "no source tarball at $SRC_TGZ"; exit 1; }
  SRC="$HOME/exil-io-src"; mkdir -p "$SRC"
  find "$SRC" -mindepth 1 -maxdepth 1 ! -name target -exec rm -rf {} +
  tar xzf "$SRC_TGZ" -C "$SRC"
  if [ ! -x "$HOME/.cargo/bin/cargo" ]; then
    echo "-- installing rustup (minimal profile)"
    curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain stable >/tmp/rustup.log 2>&1
  fi
  # shellcheck disable=SC1091
  . "$HOME/.cargo/env"
  ( cd "$SRC" && CC=clang EXIL_VERSION="${EXIL_VERSION:-manual}" nice cargo build --release -j1 )
  BIN="$SRC/target/release/exil-io-server"
fi

say "user + directories"
id exil-io >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin exil-io
install -d -o root -g root "$DIR"

say "install binary + pages"
[ -x "$BIN" ] || { echo "no binary at $BIN"; exit 1; }
[ -f "$DIR/exil-io-server" ] && cp -a "$DIR/exil-io-server" "$DIR/exil-io-server.prev"
install -m 755 "$BIN" "$DIR/exil-io-server"
for f in index.html offline.html manifest.webmanifest og.png icon-192.png icon-512.png apple-touch-icon.png; do
  install -m 644 "$PAGES/$f" "$DIR/"
done

say "systemd unit"
sed -e "s|^WorkingDirectory=.*|WorkingDirectory=$DIR|" \
    -e "s|^Environment=.*|Environment=PORT=$PORT BIND=127.0.0.1 BOTS=60 WEB_ROOT=$DIR|" \
    -e "s|^ExecStart=.*|ExecStart=$DIR/exil-io-server|" \
    "$DEPLOY/exil-io.service" > /etc/systemd/system/exil-io.service
systemctl daemon-reload
systemctl enable --quiet exil-io
systemctl reset-failed exil-io 2>/dev/null || true   # a previous broken binary may have tripped the start limit
systemctl restart exil-io

say "wait for /status"
up=0
for _ in $(seq 1 20); do
  sleep 1
  if curl -fsS "http://127.0.0.1:$PORT/status" >/tmp/exil-status.json 2>/dev/null; then up=1; break; fi
done
if [ "$up" != 1 ]; then
  echo "server did not answer /status: rolling the binary back"
  if [ -f "$DIR/exil-io-server.prev" ]; then
    cp -a "$DIR/exil-io-server.prev" "$DIR/exil-io-server.restore" && mv "$DIR/exil-io-server.restore" "$DIR/exil-io-server"
    systemctl reset-failed exil-io 2>/dev/null || true
    systemctl restart exil-io
  fi
  journalctl -u exil-io -n 20 --no-pager
  exit 1
fi
echo "status: $(cat /tmp/exil-status.json)"

say "nginx route for $DOMAIN$PREFIX"
install -d /etc/nginx/snippets
install -m 644 "$DEPLOY/nginx/exil-io.conf" /etc/nginx/snippets/exil-io.conf
sed -i "s|proxy_pass http://127.0.0.1:8010/;|proxy_pass http://127.0.0.1:$PORT/;|" /etc/nginx/snippets/exil-io.conf
if ! grep -rqs 'connection_upgrade' /etc/nginx/conf.d /etc/nginx/sites-enabled /etc/nginx/nginx.conf; then
  install -m 644 "$DEPLOY/nginx/websocket-upgrade.conf" /etc/nginx/conf.d/websocket-upgrade.conf
fi
CFG=""
for f in /etc/nginx/sites-enabled/*; do
  real=$(readlink -f "$f")
  if grep -qs "server_name[^;]*[[:space:]]$DOMAIN\b" "$real"; then CFG="$real"; break; fi
done
[ -n "$CFG" ] || { echo "no nginx site file serves $DOMAIN"; exit 1; }
python3 "$DEPLOY/nginx-add-include.py" "$CFG" "$DOMAIN"
if ! nginx -t; then
  echo "nginx -t failed: restoring the newest backup of $CFG"
  cp "$(ls -t "$CFG".bak.* | head -1)" "$CFG"
  nginx -t || true
  exit 1
fi
systemctl reload nginx

say "check over HTTPS"
# a graceful reload lets the old workers finish their connections, so the first requests may
# still be answered by the previous config: give it a few tries before calling it broken
code=000
for i in $(seq 1 10); do
  code=$(curl -s -o /dev/null -w '%{http_code}' "https://$DOMAIN$PREFIX/status")
  echo "https://$DOMAIN$PREFIX/status -> $code (try $i)"
  [ "$code" = 200 ] && break
  sleep 2
done
[ "$code" = 200 ] || { echo "public route did not answer 200"; exit 1; }
free -m | head -2
