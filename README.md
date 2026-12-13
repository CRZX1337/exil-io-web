


# exil-io

A free, open-source slither.io-style snake game for the browser: a WebAssembly simulation
with WebGPU and WebGL 2 rendering. Play online at <https://crzx.space/exil-io/>, or download
it as a single offline file.

- **AI bots at five levels:** Rookie, Casual, Hunter, Elite and Legend. Every bot starts at 16 and grows by eating and cutting off others; far from the view one small shared drift applies to every tier, so no tier starts bigger. The best can reach **300,000 length** — killing one can make you huge.
- **A minimap** showing where the other snakes are.
- **Fast:** a WebAssembly simulation and WebGPU rendering (with WebGL 2 as a backup), so it runs smoothly even on older machines and doesn't hog resources.
- **Mouse, keyboard and touch controls.**
- **Runs with feedback:** a kill feed, a death screen with the snake that cut you off, a share button, a personal best and a career line.
- **Daily arena and three difficulties** in the offline game; procedural sound (no audio files); a short first-run tutorial.

## Online
The online version uses the same rules and bots. A server runs the world (the offline game's C simulation compiled to native code, plus Rust networking), and your browser only draws it. Details, measurements and how to run or deploy it: [online/README.md](online/README.md).

## Controls
| Action | Mouse | Keyboard | Touch |
| --- | --- | --- | --- |
| Steer | move the pointer | ← → / A D | drag or floating joystick |
| Boost (costs length) | hold click | Space / Shift / ↑ / W | hold a second finger or hold the joystick at the rim |
| Respawn / menu | | Enter / Esc | |
| Chat (online) | 💬 Chat button | Enter, type, Enter (Esc closes; "Hide" hides it) | tap 💬 |
| Sound on/off (remembered) | | M | |
| Performance overlay (off by default) | | P | |

On the menu you can also pick Quality (Sharp / Balanced / Fast: caps the pixel density at 2× / 1.25× / 1×), Renderer (Auto / WebGPU / WebGL) and, offline, the difficulty. `?renderer=webgl` in the address forces WebGL. The gear button holds the graphics, sound and difficulty options so the start page stays short.

## The game
- **Tiers:** bots from Rookie to Legend differ in how far they look ahead, how cleanly they steer, how much they hunt and how often they make a mistake. Every tier starts at 16 and grows by eating and cutting off others; far from the view a small shared drift applies to every tier, never a tier bonus. The top snakes reach 300,000 length (mass 30,000) only after a long run.
- **Map:** the player spawns on the outer rim; big snakes gather in the centre. The whole world wraps around the one snake you control. Two bots spawn near a fresh offline run, so the first seconds have food and danger.
- **Spawn shield:** 2.5 seconds of protection after a spawn. Boosting costs length and works from the first second (start mass 16).
- **Difficulty (offline):** Relaxed, Normal and Brutal change the mix of bot levels you meet. Online uses the server's normal balance.
- **Daily arena (offline):** the same seed for everyone on a given day, with its own best value. Starting a daily run restarts the world with that seed.
- **Feedback:** the kill feed names who cut off whom, the death screen shows the run's length, kills, best and the snake that ended it, and a share button copies a result line. Champions carry a ★ in the leaderboard and labels.

## How the game is fast
Each frame, JavaScript makes one **WebAssembly call*, and then **one upload* of a contiguous block of WebAssembly memory to the GPU, followed by five draws.

**Simulation** (`src/sim.c`, C compiled with clang to a ~33 KB WebAssembly module; no libc, no malloc, all memory static):
- Fixed 60 Hz steps with interpolated rendering, so the game plays the same at any refresh rate.
- Bodies never move. Each snake is a ring buffer of its head's trail in 16-bit fixed point, so movement is O(1) per snake.
- Snakes near the camera get collisions, eating and full AI. The rest move at quarter rate, drift slowly and live or die by one shared formula that runs every 16 steps. Food and the collision maps exist only around the camera, so cost does not grow with the map.
- Incremental spatial hash, and efficient bot steering candidate headings come from precomputed rotation tables (no trig). The goal direction is tried first, and the search stops at the first safe heading. Danger checks read a byte map of which snake is in which cell.
- Food pellets use small amounts of resources. Pellets are 8-byte records in exactly the layout the GPU reads. The array is uploaded while the vertex shader skips empty and off-screen slots. The array is compacted during the regular rebuild.

**Rendering** (`src/render-gpu.js` WebGPU, `src/render-gl.js` WebGL 2; same look and the same five draws):
- Snakes are built on the GPU, the vertex shader builds each ribbon straight from a GPU copy of the trail memory. Only the new trail points of snakes on screen are uploaded. The fragment shader works out which scale is on top at each pixel, so the scaled look costs about 1× overdraw. The CPU writes 48 bytes per visible snake.
- Labels (the name and level) are put into a texture atlas when they change, then drawn as one instanced draw.
- The minimap is drawn on the game canvas, with no Canvas2D.
- The floor costs almost nothing: it is one colour, so the screen is simply cleared to it (nearly free on GPUs); a honeycomb of tiny dots (gold in the middle zone, turning red near the edge) in flat colours; at the world edge a thin red line and darkness beyond. The GPU works out the floor's shapes itself, so nothing extra is uploaded.
- The minimap skips pixels that would add nothing.

## Measuring
Press **P* for:
- fps, and CPU time per part (sim, prep, draw, DOM);
- GPU time per pass (floor, food, snakes, labels, map), when the browser supports GPU timers;
- a simulation benchmark in µs per step, normal being 10–40 µs.

## Admin

Seven taps on the "Server-run world" line in the menu open the password prompt. In the iOS
app: Settings → About, seven taps on the version line.

The password never lives in the repository or the page. The server reads
`EXIL_ADMIN_HASH` (a sha256 hex digest of the password) from its environment; without it the
feature is off and every attempt is answered with `2`. On this host the unit loads
`/etc/exil-io/admin.env`, which survives deployments:

```
sudo install -d -m 700 /etc/exil-io
printf 'EXIL_ADMIN_HASH=%s\n' "$(printf '%s' 'the password' | sha256sum | cut -d' ' -f1)" \
  | sudo tee /etc/exil-io/admin.env >/dev/null
sudo chmod 600 /etc/exil-io/admin.env
sudo systemctl restart exil-io
```

The page hashes what is typed (`crypto.subtle`, so https only) and sends
`[20, 64 bytes of hex]`; the server answers `[20, status]`: `1` accepted, `0` wrong, `2` no
password configured, `4` too many tries. One try per 1.5 s and 8 per connection, plus 30 wrong
passwords a minute lock the door for everyone. Only an accepted connection may send
`[21, command, ...]`, answered with `[22, command, status]`:

- `0 on|off` god mode, `1 f32` length (mass), `2 f32` speed (0.25–4x)
- `3` kill my snake, `7 n` pellets around me

Every power changes **the admin's own snake** and nothing else: no kicking, no announcements,
no clearing the arena. They run in the simulation on the server (so they are real, not a picture
on your screen) and they end with the connection.

## Source layout
- `src/steering.js`: shared online/offline touch controls. Run `node --test tests/touch.test.cjs` for regression checks.
- `src/sim.c`: the whole simulation (WebAssembly).
- `src/app.js`: UI, input, HUD, labels and the main loop.
- `src/render-gpu.js` / `src/render-gl.js`: the two renderers.
- `src/index.html`: the page.
- `online/client/online.html` + `client.js`: the online page, built into `index.html`.
- `online/server/`: the Rust server and the native copy of the simulation.
- `manifest.webmanifest`, `og.png`, `icon-192.png`, `icon-512.png`, `apple-touch-icon.png`: install and social-preview assets served next to the pages.
- `build.sh` builds `offline.html` (the offline game) and `index.html` (the online front page).

## Rebuilding
```sh
./build.sh   # needs bash and clang with the wasm32 target; uses Binaryen's wasm-opt if it is on PATH
cd online/server && CC=clang cargo build --release
```
On Windows the server must be built with `CC=clang`: MSVC's `cc` cannot compile the C simulation that the Rust server links in. The pages themselves need no server build.

## Licence
MIT — see [LICENCE](LICENCE). Copy it, change it, host it, even commercially; just keep the
copyright notice with it. The software comes without warranty.
