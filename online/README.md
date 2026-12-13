# exil-io online

Many people play together in one world, with the same rules and bots as the
offline game. The server runs the world; each player's browser only draws it.

```
online/
  server/            the game server
    sim-server.c     the simulation: a copy of src/sim.c (same rules), extended for many
                     players; compiled to native code and linked into the server
    src/main.rs      Rust: 60 Hz game loop, WebSockets, serves the pages
  client/            the online page (built into /index.html by `./build.sh`)
    client.js        receives the world and feeds it to the offline game's renderers
  deploy/            systemd service + nginx route (HTTPS), deploy.sh, remote-install.sh
```

## How it works
- **One game thread** steps the C simulation at a fixed 60 Hz. Around every player
  there is full detail (collisions, eating, bot AI); bots far from everyone use the
  offline game's cheap statistical model, so cost grows with players, not map size.
- **Every 2 steps (30 Hz)** each client gets a binary snapshot of only what is near it:
  for each nearby snake only its **head and size**, 4-6 bytes (a head move in bytes, the size
  when it changed), and the food changes in its view. The browser lays the body points
  along the head's path itself, exactly as the simulation does; a snake's whole body is
  sent once, when it comes into view (a byte per coordinate from point to point).
- **Food** changes are 8 bytes (added) or 2 bytes (gone); the minimap is 4 bytes per
  snake, twice a second.
- **Food is event-driven, not compared.** The simulation logs every pellet that spawns,
  is eaten or moves. The server files pellets into 200-unit sectors (slither.io uses 300);
  a client subscribed to the sectors its view covers gets a sector's food once when it
  comes into view, then only the logged changes in it, each pellet at most once per
  snapshot. Food cells in the simulation are exact lists too, so nothing ever checks
  "is this pellet still here?".
- **Networking** is async Rust (tokio + axum). A client that can't keep up is resynced
  instead of queueing a backlog.
- **The browser** draws ~70 ms in the past and interpolates between snapshots, so
  movement is smooth at any refresh rate, using the offline game's WebGPU/WebGL renderers.
- **Delay compensation:** the page measures its round trip with tiny pings when it connects
  and every 4 s, and tells the server. When judging whether *you* crashed, the server ignores the
  part of other snakes that was laid too recently to be on your screen yet, given your delay.
- **Chat:** bottom-left, on the start page too: "💬 Chat" turns it on or off (remembered); the small green ➤ next to it (or Enter) opens a box to type in and sends.
  one line per 1.2 s, 160 characters, shown as plain text; the last 6 lines, fading after 10 s.
- **Lag spikes don't kill you:** each input carries the time it was made, so the server sees
  how late each one arrives compared with your usual delay. If you hit a snake, it waits a moment
  for late inputs and replays your last steps with them on time; if that path is clear, you
  live. Inputs that arrived on time are never moved, so turning after a hit doesn't help.
- **Your own snake is predicted** in the browser (same turning and speed rules as the
  simulation), so it turns the moment you move the mouse instead of a round trip plus
  ~70 ms later; the server stays in charge and the prediction is corrected smoothly
  toward it. With a 240 ms round trip, turning starts after ~55 ms instead of ~460 ms.

Measured on a 4-core 2.1 GHz Xeon, 60 bots (each step has a 16.7 ms budget):

| players | simulation | networking (game thread) | whole process | RAM | download per player |
| --- | --- | --- | --- | --- | --- |
| 8  | 0.05 ms/step | 0.03 ms/step | 4% of one core | 7 MB | ~12 KB/s |
| 50 | 0.11 ms/step | 0.10 ms/step | 8% of one core | 9 MB | ~12 KB/s |
| 66 | 0.12 ms/step | 0.16 ms/step | 8% of one core | 10 MB | ~12 KB/s |

Download per player after the "head and size only" protocol (load test, bots steering
randomly, 5% boosting): **4.2 KB/s** with 40 players crowded together (was 10.3 KB/s),
**3.3 KB/s** with 5 (was 8.1). Snake data went from 3.6 to 0.9 KB/s; most of what is left
is food appearing (1.8 KB/s) and the minimap.

Notable wins, each measured: food as events instead of comparisons (networking
1.2-1.4 -> 0.27 ms/step), per-sector subscriber lists, shared snake headers with
trail points copied as raw bytes, grid-based food counting, and small WebSocket
read buffers (the library zero-filled a 128 KB buffer on every read: ~70% of all
server CPU). Building snapshots on several threads was measured slower and is not used.

## Run it
```sh
./build.sh                           # builds /index.html (online) and /offline.html
cd online/server
cargo build --release                # needs Rust (rustup.rs) and a C compiler
WEB_ROOT=../.. ./target/release/exil-io-server   # http://localhost:8080
```
Settings (environment): `PORT` (8080), `BOTS` (60), `WEB_ROOT` (folder with index.html),
`MAX_PER_IP` (8 connections per address), `LOG_SECS` (30). `GET /status` returns players online and the server's version (commit).

## Deploy
It runs on a Linux box behind nginx: the game server listens on loopback (`127.0.0.1:8010`)
and nginx serves it under a path prefix (today `https://crzx.space/exil-io/`), so the same
server can host other sites.

**One command, from the repository root:**
```sh
EXIL_HOST=root@<address> EXIL_KEY=~/.ssh/key ./online/deploy/deploy.sh
```
It rebuilds the pages, uploads the server source and the page assets (`manifest.webmanifest`,
`og.png`, the icons), builds the release binary there (installing rustup if the box has no
Rust yet), installs `/srv/apps/exil-io/`, the systemd unit
`exil-io.service` (loopback only, memory- and CPU-capped) and the nginx route
(`/etc/nginx/snippets/exil-io.conf` plus one `include` line in the site's HTTPS block), runs
`nginx -t` before reloading, checks `/status` and puts the previous binary back if the new one
does not answer. Passing `EXIL_BIN=/path/to/exil-io-server` skips the build and ships that
binary instead. All settings come from the environment, never from the repository:
`EXIL_HOST`, `EXIL_KEY`, and optionally `EXIL_DOMAIN` (crzx.space), `EXIL_PREFIX` (/exil-io),
`EXIL_PORT` (8010), `EXIL_VERSION`.

**Automatic:** `.github/workflows/deploy.yml` runs the same path on every push to `main` that
touches the server or the pages. It needs two repository secrets (Settings → Secrets and
variables → Actions): `EXIL_HOST` and `EXIL_SSH_KEY`. The runner builds the binary itself
(with `EXIL_PORTABLE=1`: its CPU is not the server's and `-march=native` would crash there)
and checks the server's host key fingerprint before doing anything.

**Pieces** (`online/deploy/`): `deploy.sh` is the full install (as root: user, directories,
unit, nginx route) and calls `remote-install.sh`, which does that work on the box and is also
usable on its own. `ci-deploy.sh` is the narrow path CI takes: it ships the binary and the
pages to a box that is already installed and calls `remote-swap.sh`, which swaps them in,
restarts the service and rolls back if `/status` does not report the expected version. That
user needs no root: one sudo rule allows only `systemctl restart|reset-failed|is-active
exil-io`. `nginx-add-include.py` inserts the `include` line idempotently and keeps a
timestamped backup, `nginx/exil-io.conf` is the route (the trailing slash in `proxy_pass`
strips the prefix, so the server still sees `/`, `/offline.html`, `/ws`, `/status`) and
`nginx/websocket-upgrade.conf` is the `Connection` map it needs.

Other host or port: set `EXIL_DOMAIN`, `EXIL_PREFIX` and `EXIL_PORT`; nothing in the repo is
tied to crzx.space. A GitHub Pages copy is not used — the pages are served by the game server
itself, so relative URLs mean the page always talks to the host that delivered it.

