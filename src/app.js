"use strict";

/* Skin palette — must match the shader's table (index = skin id). */
const SKINS = [
  ["#34d399", "#059669"], ["#38bdf8", "#0369a1"], ["#a78bfa", "#6d28d9"], ["#f472b6", "#be185d"],
  ["#fbbf24", "#b45309"], ["#fb7185", "#be123c"], ["#a3e635", "#4d7c0f"], ["#22d3ee", "#0e7490"],
  ["#fb923c", "#c2410c"], ["#818cf8", "#4338ca"], ["#f1f5f9", "#64748b"], ["#facc15", "#27272a"],
];
// Skins 12..127: the colour picker's choices (everyone builds the same list, so only the number is sent).
// 24 hues x 4 lightnesses, 12 soft hues, 8 greys; the stripe colour is a darker shade of the same.
{
  const hsl = (h, s, l) => { const f = (n) => { const k = (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, "0"); }; return "#" + f(0) + f(8) + f(4); };
  const add = (h, s, l) => SKINS.push([hsl(h, s, l), hsl(h, s, l * 0.55)]);
  for (const l of [0.35, 0.5, 0.65, 0.8]) for (let h = 0; h < 360; h += 15) add(h, 0.85, l);
  for (let h = 0; h < 360; h += 30) add(h, 0.35, 0.6);
  for (let i = 0; i < 8; i++) add(0, 0, 0.12 + i * 0.115);
}
const nearestSkin = (hex) => { // the picker's colour → the closest skin from 12 on
  const c = (h) => [1, 3, 5].map((o) => parseInt(h.substr(o, 2), 16)), [r, g, b] = c(hex);
  let best = 12, bd = 1e9;
  for (let i = 12; i < SKINS.length; i++) { const [R, G, B] = c(SKINS[i][0]), d = 2 * (R - r) ** 2 + 4 * (G - g) ** 2 + 3 * (B - b) ** 2; if (d < bd) { bd = d; best = i; } }
  return best;
};
const BOT_NAMES = ["Noodle", "Slinky", "Viper", "Kaa", "Mamba", "Wiggles", "Nagini", "Zigzag", "Sir Hiss", "Boop", "Cobra Kai",
  "Pythonista", "Rattler", "Sidewinder", "Jormungandr", "Ouroboros", "Danger Noodle", "Spaghetti", "Slithers", "Taipan",
  "Adder", "Asp", "Basilisk", "Garter", "Krait", "Anaconda", "Boa", "Copperhead", "Hognose", "Kingsnake", "Milk Snake",
  "Racer", "Whip", "Coral", "Sssam", "Hisssy", "Zero Cool", "Lil Fang", "Mr. Scales", "Big Tony", "Worm", "Longboi", "Snek", "Nope Rope", "Sneaky", "Wriggle", "Laces",
  "Ziggy", "Pretzel", "Hissy Fit", "Captain Coil", "Medusa", "Twister", "Slurp", "Sir Slides-a-lot", "Wyrm", "Sssteve",
  "Fangs Out", "Noodle Doodle", "Scaley Dan", "Velvet Viper", "Zap"];

(async () => {
  const $ = (id) => document.getElementById(id);
  if (location.protocol === "file:") $("dl")?.remove(); // already a downloaded copy
  const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } },
                  set(k, v) { try { localStorage.setItem(k, v); } catch {} } };
  // carry saved settings (name, best, skin, quality...) over from the game's previous name
  try { const legacy = Object.keys(localStorage).filter((k) => k.startsWith("serpent."));
    for (const k of legacy) { const v = localStorage.getItem(k); if (v !== null && localStorage.getItem("exil." + k.slice(8)) === null) localStorage.setItem("exil." + k.slice(8), v); } } catch {}

  // WKWebView loads a file URL; Swift supplies the settings before any game code runs.
  const APP = !!window.exilOffline;
  const params = new URLSearchParams(window.exilOffline || location.search);
  if (APP && new URLSearchParams(location.search).get("renderer") === "webgl") params.set("renderer", "webgl");
  const appPost = message => window.webkit?.messageHandlers?.exil?.postMessage(message);
  const SETTINGS_ONLY = params.get("settings") === "1" || new URLSearchParams(location.search).get("settings") === "1";
  if (APP) { document.body.classList.add("app"); $("toStart").textContent = "Home"; appPost({ t: "ready" }); }

  // Sound: procedural, created on the first gesture. The iOS app hands its setting in.
  if (APP && params.get("sound") !== null) store.set("exil.sound", params.get("sound") === "1" ? "on" : "off");
  const sfx = createSfx(store.get("exil.sound") !== "off");
  addEventListener("pointerdown", () => sfx.resume(), { once: true });
  addEventListener("keydown", () => sfx.resume(), { once: true });

  /* ---------------- WebAssembly ---------------- */
  const bin = Uint8Array.from(atob(WASM_BASE64), (c) => c.charCodeAt(0));
  const { instance } = await WebAssembly.instantiate(bin, { env: { now: () => performance.now() } });
  const W = instance.exports;
  const BOTS = 60;
  if (params.get("diff") !== null) store.set("exil.diff", params.get("diff"));
  let diff = Math.max(0, Math.min(2, +(store.get("exil.diff") ?? 1) | 0));
  W.setDifficulty(diff);
  W.init((Math.random() * 4294967295) >>> 0, BOTS);
  const WR = W.worldRadius();
  Career.init({ mode: "offline", sfx });
  Career.setDanger(() => !!(W.playerDanger && W.playerDanger()));
  {
    const d = (Career.config && Career.config.danger) || {};
    if (W.setDangerParams) W.setDangerParams(+(d.massRatio || 0.4), +(d.head || 320), +(d.body || 220));
  }

  /* ---------------- Zero-copy views into WebAssembly memory ----------------
     Memory never grows (all static), so these stay valid forever. */
  const mem = W.memory.buffer, NS = W.snakeCount(), RING = W.ring();
  const SN = 8, snap = new Float32Array(mem, W.snapPtr(), NS * SN); // per snake: alive, x, y, mass, skin, tier, near, kills
  const lb = new Int32Array(mem, W.rankPrep(), 12);
  const frameBlk = new Float32Array(mem, W.frameBlkPtr(), 12); // std140 Frame block, written by WASM
  const frameOut = new Int32Array(mem, W.frameOutPtr(), 8);    // counts for this frame
  const frameMs = new Float32Array(mem, W.frameMsPtr(), 2);    // WASM-side timings
  // label atlas at the screen's own pixel density (not always 2x): smaller texture, same sharpness
  const SLOT_W = 150, SLOT_H = 34, LS = Math.min(2, Math.max(1, window.devicePixelRatio || 1)), CELLS_X = 8, CELLS_Y = Math.ceil(NS / CELLS_X);
  const E = {
    mem, NS, RING, SLOT_W, SLOT_H, CELLS_X, CELLS_Y, AW: SLOT_W * LS * CELLS_X, AH: SLOT_H * LS * CELLS_Y,
    frameBlk, frameOut,
    trail: new Int16Array(mem, W.trailPtr(), NS * RING * 2),
    tup: new Uint32Array(mem, W.tupPtr(), NS * 6),          // trail uploads: (row, first index, count)...
    ptr: { trail: W.trailPtr() },
  };
  // The per-frame GPU block in WASM memory: offsets relative to its start (frame uniforms at 0)
  const base = W.frameBlkPtr();
  E.arena = { base, hdr: W.hdrPtr() - base, mini: W.miniPtr() - base,
              food: W.foodPtr() - base, size: W.foodPtr() - base + W.maxFood() * 8 };
  E.arenaBytes = new Uint8Array(mem, base, E.arena.size);
  // skin palette as 24 vec4s (12 main colours, then 12 stripe colours) for a uniform buffer
  E.palette = new Float32Array(SKINS.length * 8); // 128 main colours, then 128 stripe colours
  SKINS.forEach(([a, b], i) => [a, b].forEach((h, k) => [1, 3, 5].forEach((o, c) => { E.palette[(k * SKINS.length + i) * 4 + c] = parseInt(h.substr(o, 2), 16) / 255; })));

  // Auto falls back in place. Only an explicit WebGPU selection needs a dialog.
  const canvas = $("gl");
  const saved = store.get("exil.renderer") || "auto";
  // "webgl-alpha" and "webgl-nofill" were test settings (19 Nov 2026, no gain): plain WebGL now
  const want = (params.get("renderer") || saved).replace(/^webgl-(alpha|nofill)$/, "webgl");
  // Is this browser running the site with its JavaScript/WebAssembly optimizer off
  // (Edge "Enhance your security on the web", Chrome "V8 optimizer" blocked)? That
  // mode also turns WebGPU off and makes the game ~30x slower. A tight loop tells:
  // a few ms with the optimizer, 10x more without it.
  function optimizerOff() { // fastest of 3 runs: the first one includes compiling
    let best = 1e9;
    for (let k = 0; k < 3; k++) {
      const t = performance.now(); let x = 0;
      for (let i = 0; i < 3e6; i++) x = (x + i * 7) | 0;
      best = Math.min(best, performance.now() - t + (x & 0));
    }
    return best > 25; // ~5 ms with the optimizer, 50+ without
  }
  const site = location.hostname || "this file";
  const securityHint = () => `<p style="margin:0 0 14px;padding:10px;border-radius:10px;background:rgba(56,189,248,.08);border:1px solid rgba(56,189,248,.3);font-size:14px;line-height:1.5">
    <b>Likely cause:</b> your browser runs this site in a high-security mode (its JavaScript/WebAssembly optimizer is off here), which also turns off WebGPU and makes the game run about 30× slower.
    <b>Edge:</b> Settings → Privacy, search and services → “Enhance your security on the web” → Exceptions → add <b>${site}</b> (or choose Basic).
    <b>Chrome:</b> Settings → Privacy and security → Site settings → JavaScript optimization → allow <b>${site}</b>. Then reload.</p>`;
  function gpuProblem(title, detail) {
    if (APP || want === "auto") {
      if (APP) appPost({ t: "gpu-fallback" });
      return Promise.resolve();
    }
    return new Promise((done) => {
      const el = document.createElement("div");
      el.className = "screen"; el.style.cssText = "z-index:50;background:rgba(4,6,12,.9)";
      el.innerHTML = `<div class="card glass" style="text-align:left"><h2 style="font-size:24px;margin-bottom:10px">${title}</h2>
        <p style="font:12.5px/1.5 ui-monospace,monospace;color:#fde68a;background:rgba(251,191,36,.08);border:1px solid rgba(251,191,36,.3);border-radius:10px;padding:10px;word-break:break-word"></p>
        <p style="margin:12px 0 18px;color:var(--dim);font-size:14px;line-height:1.5">Step-by-step fixes: <a href="https://developer.chrome.com/docs/web-platform/webgpu/troubleshooting-tips"
        target="_blank" rel="noopener" style="color:var(--accent2)">WebGPU troubleshooting guide</a>.</p>
        ${optimizerOff() ? securityHint() : ""}
        <button class="play" data-a="retry">TRY AGAIN</button>
        <button class="play" data-a="gl" style="margin-top:10px;background:rgba(255,255,255,.08);color:var(--text);box-shadow:none">Use WebGL instead</button></div>`;
      el.querySelector("p").textContent = detail;
      el.querySelector('[data-a="retry"]').onclick = () => { location.href = location.pathname; };
      el.querySelector('[data-a="gl"]').onclick = () => { store.set("exil.renderer", "webgl"); el.remove(); done(); }; // remembered; the menu switch changes it back
      document.body.appendChild(el);
    });
  }
  const toWebGL = () => {
    const url = new URL(location.href);
    url.searchParams.set("renderer", "webgl");
    location.replace(url.href);
  };
  let R = null, gpuDown = false, gpuRestarts = 0;
  const touchDevice = matchMedia("(hover: none)").matches || navigator.maxTouchPoints > 0;
  if (want !== "webgl") {
    try { R = await createGPU(canvas, E); }
    catch (e) {
      console.warn("WebGPU failed:", e);
      if (APP) appPost({ t: "gpu-fallback" });
      else if (want === "webgpu") await gpuProblem("WebGPU isn't working", String(e && e.message || e));
      R = null;
      if (canvas.getContext("webgpu")) canvas.replaceWith(canvas.cloneNode()); // a failed WebGPU attempt holds the canvas
    }
    if (R) watchGPU(R);
  }
  // Phones and tablets drop the graphics device when you leave the page (another app, the
  // home screen, a locked screen). There WebGPU is simply made again when you come back,
  // with every snake's trail and name label sent anew; elsewhere a lost device is shown.
  function watchGPU(r) {
    r.device.lost.then((info) => {
      if (info.reason === "destroyed" || R !== r) return;
      if (touchDevice || document.hidden) restartGPU();
      else gpuProblem("WebGPU stopped", `The graphics device was lost: ${info.message || "no reason given"}`).then(toWebGL);
    });
    let shown = false; // a WebGPU error while playing: show the first one (the rest are usually the same)
    r.device.addEventListener("uncapturederror", (ev) => { if (!shown && R === r && !gpuDown) { shown = true; gpuProblem("WebGPU error", ev.error.message).then(toWebGL); } });
  }
  async function restartGPU() {
    if (gpuDown) return;
    gpuDown = true; // the main loop skips drawing meanwhile
    if (document.hidden) await new Promise((ok) => { const f = () => { if (!document.hidden) { document.removeEventListener("visibilitychange", f); ok(); } }; document.addEventListener("visibilitychange", f); });
    for (let i = 0; i < 4; i++) {
      try {
        const r = await createGPU(canvas, E);
        R = r; watchGPU(r); resize(); slotKey.fill(""); gpuDown = false; gpuRestarts++;
        return;
      } catch (e) { console.warn("WebGPU restart failed:", e); await new Promise((ok) => setTimeout(ok, 400 * (i + 1))); }
    }
    gpuProblem("WebGPU stopped", "The graphics device was lost and could not be started again.").then(toWebGL);
  }
  if (!R) R = createGL($("gl"), E);
  if (!R) { document.body.innerHTML = '<p style="padding:40px;font:18px system-ui;color:#fff">This game needs WebGPU or WebGL 2.</p>'; return; }
  const cv = $("gl");
  // Pixel density cap: GPU cost is mostly pixels, so on integrated graphics a
  // lower cap is the biggest single saving (Sharp = up to 2x, Balanced 1.25x, Fast 1x).
  const QUAL = { sharp: 2, balanced: 1.25, fast: 1 };
  let quality = params.get("quality") || store.get("exil.quality") || "sharp";
  $("tech").textContent = `WebAssembly sim · GPU-built snakes`;
  // Renderer switch (Auto = WebGPU if available). Applying it needs a fresh page.
  const rsEl = $("rsw");
  for (const b of rsEl.querySelectorAll("button")) {
    b.setAttribute("aria-pressed", b.dataset.r === (store.get("exil.renderer") || "auto")); // after any "Use WebGL instead"
    b.onclick = () => { store.set("exil.renderer", b.dataset.r); location.href = location.pathname; };
  }
  $("rnow").textContent = R.name;
  const qEl = $("qsw");
  const markQ = () => { for (const b of qEl.querySelectorAll("button")) b.setAttribute("aria-pressed", b.dataset.q === quality); };
  for (const b of qEl.querySelectorAll("button")) b.onclick = () => { quality = b.dataset.q; store.set("exil.quality", quality); markQ(); resize(); };
  markQ();

  let vw = 0, vh = 0;
  const miniEl = $("mini");
  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, QUAL[quality] || 2);  // always full sharpness: never lowered automatically
    vw = Math.max(1, Math.round(innerWidth * dpr)); vh = Math.max(1, Math.round(innerHeight * dpr)); // at least 1: a page opened in a background tab has no size yet, and a 0x0 canvas made WebGPU fail to start
    if (cv.width !== vw || cv.height !== vh) { cv.width = vw; cv.height = vh; }
    R.resize(vw, vh);
    const r = miniEl.getBoundingClientRect();
    R.placeMini(((r.left + r.width / 2) / innerWidth) * 2 - 1, 1 - ((r.top + r.height / 2) / innerHeight) * 2, (r.width / 2 - 3) * (vw / innerWidth));
  }
  addEventListener("resize", resize); resize();

  /* ---------------- UI ---------------- */
  let skinSel = (+(params.get("skin") ?? store.get("exil.skin") ?? 0) | 0) & 127;
  const skinsEl = $("skins");
  const pickSkin = (i) => { skinSel = i; store.set("exil.skin", i); [...skinsEl.children].forEach((c, j) => c.setAttribute("aria-pressed", j === Math.min(i, 12))); };
  const stripes = ([a, b]) => `repeating-linear-gradient(135deg, ${a} 0 7px, ${b} 7px 14px)`;
  SKINS.slice(0, 12).forEach((sk, i) => {
    const el = document.createElement("button");
    el.className = "skin"; el.title = `Skin ${i + 1}`; el.style.background = stripes(sk);
    el.onclick = () => pickSkin(i);
    skinsEl.appendChild(el);
  });
  { // last: any colour (a colour picker; the snake gets the nearest of 116 shades)
    const el = document.createElement("label"), inp = document.createElement("input");
    el.className = "skin pick"; el.title = "Pick your own colour"; inp.type = "color";
    const show = () => { el.style.background = skinSel >= 12 ? stripes(SKINS[skinSel]) : ""; };
    inp.value = SKINS[skinSel >= 12 ? skinSel : 12][0];
    inp.addEventListener("input", () => { pickSkin(nearestSkin(inp.value)); show(); });
    el.onclick = () => { if (skinSel < 12) { pickSkin(nearestSkin(inp.value)); show(); } };
    el.appendChild(inp); skinsEl.appendChild(el); show();
  }
  pickSkin(skinSel);
  const nameEl = $("name"); nameEl.value = params.get("name") ?? store.get("exil.name") ?? "";
  // One best and one career across offline and online (same origin, same browser).
  let best = Math.max(+(store.get("exil.best") ?? 0), +(store.get("exil.best.online") ?? 0));
  const names = []; for (let i = 0; i < NS; i++) names.push(BOT_NAMES[(i * 7 + 3) % BOT_NAMES.length] + ["", " II", " III", " IV"][Math.min(3, Math.floor(i / BOT_NAMES.length))]);
  // No nickname typed: a random name from the computer snakes' list, picked anew each game
  let autoName = BOT_NAMES[Math.floor(Math.random() * BOT_NAMES.length)];
  const playerName = () => nameEl.value.trim() || autoName;
  const dayKey = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  const daySeed = () => { let h = 2166136261; for (const c of "exil-io-daily" + dayKey()) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return (h >>> 0) || 1; };
  let daily = (() => { try { return JSON.parse(store.get("exil.daily") || "{}") || {}; } catch { return {}; } })();
  if (daily.key !== dayKey()) daily = { key: dayKey(), best: 0 };
  let dailyMode = false;

  let state = "menu"; // menu | play | dead

  // this run's numbers, for the information sheet
  const run = { t0: 0, peak: 0, rankBest: 0, rankNow: 0, total: 0 }; let lastRun = null, grabPending = false;
  let hitStopUntil = 0, deathSlowUntil = 0;
  function start(opts) {
    const isDaily = !!(opts && opts.daily);
    releaseInputs(); sfx.click();
    // A daily run is the same world for everyone that day; a normal run after a daily gets
    // a fresh random world. Between normal runs the arena keeps living, as before.
    if (isDaily) { W.setDifficulty(diff); W.init(daySeed(), BOTS); W.snapshot(); }
    else if (dailyMode) { W.setDifficulty(diff); W.init((Math.random() * 4294967295) >>> 0, BOTS); W.snapshot(); }
    dailyMode = isDaily;
    Object.assign(run, { t0: performance.now(), peak: 0, rankBest: 0, rankNow: 0, total: 0 });
    hitStopUntil = deathSlowUntil = 0;
    lastMass = -1; champId = -1;
    store.set("exil.name", nameEl.value.trim());
    if (!nameEl.value.trim()) autoName = BOT_NAMES[Math.floor(Math.random() * BOT_NAMES.length)];
    W.spawnPlayer(skinSel); // also moves the camera there and fills food around it
    Career.startRun(isDaily ? "daily" : "offline");
    state = "play"; document.body.classList.add("playing");
    $("menu").classList.add("hidden"); $("over").classList.add("hidden");
    closeTut();
    nameEl.blur();
    requestAnimationFrame(resize);
    if (APP) appPost({ t: "started" });
  }
  function toMenu() {
    releaseInputs(); sfx.boost(false);
    if (APP) { appPost({ t: "home" }); return; }
    if (state === "play" && !confirm("End this run and go back to the start screen?")) return;
    if (state === "play") W.killPlayer();
    state = "menu"; document.body.classList.remove("playing");
    $("over").classList.add("hidden"); $("menu").classList.remove("hidden");
    renderDaily(); Career.renderMenu();
  }
  function onDeath() {
    releaseInputs();
    state = "dead";
    sfx.boost(false);
    const len = Math.floor(Math.max(0, lastMass) * 10), k = W.kills(0);
    const isBest = len > best; if (isBest) { best = len; store.set("exil.best", best); }
    $("oLen").textContent = len; $("oKills").textContent = k; $("oBest").textContent = best;
    $("oBest").classList.toggle("new", isBest);
    if (APP) appPost({ t: "death", len, kills: k, best });
    const killer = W.killer();
    const causeCode = W.playerCause ? W.playerCause() : 2;
    const deathCause = ["CUT", "HEAD_ON", "EDGE", "RISK", "ADMIN"][causeCode] || "CUT";
    const killerName = killer > 0 ? names[killer] : "The edge";
    const killerSkin = killer > 0 ? snap[killer * SN + 4] : 0;
    const killerTier = killer > 0 ? snap[killer * SN + 5] : 0;
    const killerMass = killer > 0 ? snap[killer * SN + 3] : 0;
    const secs = (performance.now() - run.t0) / 1000;
    $("runline").textContent = `${run.rankNow ? `Rank #${run.rankNow} of ${run.total} · ` : ""}${secs >= 60 ? `${Math.floor(secs / 60)} min ${Math.round(secs % 60)} s` : `${Math.round(secs)} s`}${dailyMode ? ` · Daily ${dayKey()}` : ""}`;
    Career.endRun({ mode: dailyMode ? "daily" : "offline", length: len, rank: run.rankNow, players: run.total, durationMs: secs * 1000, deathCause, killerName, killerSkin, killerTier, killerMass });
    deathSlowUntil = performance.now() + Career.fxSlowMo();
    if (dailyMode) { daily = { key: dayKey(), best: Math.max(daily.best || 0, len) }; store.set("exil.daily", JSON.stringify(daily)); renderDaily(); }
    lastRun = { name: playerName(), mode: dailyMode ? "Daily" : "Offline", daily: dailyMode ? dayKey() : "", length: len, peak: Math.max(run.peak, len), best, kills: k, rankNow: run.rankNow, rankBest: run.rankBest,
      total: run.total, killer: killerName, seconds: secs, colour: SKINS[skinSel][0] };
    grabPending = true; // the next frame drawn is copied for the sheet
    setTimeout(() => { if (state === "dead") { $("over").classList.remove("hidden"); document.body.classList.remove("playing"); } }, 900);
  }
  function shareRun() {
    if (!lastRun) return;
    const d = lastRun, text = `${d.length.toLocaleString()} length · ${d.kills} kill${d.kills === 1 ? "" : "s"}${d.rankNow ? ` · #${d.rankNow} of ${d.total}` : ""} — exil-io${d.daily ? ` daily ${d.daily}` : ""}`;
    const url = location.href.split(/[?#]/)[0];
    if (navigator.share) { navigator.share({ title: "exil-io", text, url }).catch(() => {}); return; }
    if (navigator.clipboard) { navigator.clipboard.writeText(text + " " + url).then(() => toast("Copied to clipboard")).catch(() => {}); return; }
    toast(text);
  }
  $("play").onclick = () => start(); $("again").onclick = () => start({ daily: dailyMode });
  $("revenge").onclick = () => start({ daily: false });
  $("toStart").onclick = toMenu;
  $("daily").onclick = () => start({ daily: true });
  $("share").onclick = shareRun;
  $("sheet").onclick = () => { if (lastRun) downloadDeathSheet(lastRun); };
  nameEl.addEventListener("keydown", (e) => { if (e.key === "Enter") start(); e.stopPropagation(); });

  /* ---------------- Input ---------------- */
  let aim = 0, mouseBoost = false, keyBoost = false, keyTurn = 0, usingKeys = false; const keysDown = new Set();
  let mx = innerWidth / 2 + 100, my = innerHeight / 2;
  // The mouse takes over again only when it really moves: browsers also send "moves" when
  // the page changes under a still cursor, which used to swing the snake toward it.
  let keyAnchorX = 0, keyAnchorY = 0;
  cv.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse") return;
    touch.mouse();
    mx = e.clientX; my = e.clientY;
    if (usingKeys && Math.hypot(mx - keyAnchorX, my - keyAnchorY) > 6) usingKeys = false;
  });
  cv.addEventListener("mousedown", () => { mouseBoost = true; });
  addEventListener("mouseup", () => { mouseBoost = false; });
  const touch = bindSteering(cv, params, store, () => state === "play", () => aim,
    now => { usingKeys = false;  });
  function releaseInputs() {
    touch.reset(); keyBoost = mouseBoost = usingKeys = false; keyTurn = 0; keysDown.clear();
  }
  function interrupt() {
    releaseInputs();
  }
  addEventListener("blur", interrupt);
  addEventListener("pagehide", interrupt);
  addEventListener("orientationchange", interrupt);
  document.addEventListener("visibilitychange", () => { if (document.hidden) interrupt(); });
  addEventListener("keydown", (e) => {
    if (e.repeat) return;
    const k = e.key;
    if (k === " " || k === "Shift" || k === "ArrowUp" || k === "w") { keyBoost = true; e.preventDefault(); }
    else if (k === "ArrowLeft" || k === "a" || k === "ArrowRight" || k === "d") {
      keysDown.add(k === "ArrowLeft" || k === "a" ? "L" : "R"); keyTurn = (keysDown.has("R") ? 1 : 0) - (keysDown.has("L") ? 1 : 0);
      if (!usingKeys) { usingKeys = true; keyAnchorX = mx; keyAnchorY = my; }
    }
    else if (k === "p" || k === "P") $("perf").classList.toggle("off");
    else if (k === "m" || k === "M") { const on = store.get("exil.sound") === "off"; store.set("exil.sound", on ? "on" : "off"); sfx.setEnabled(on); markSnd(); if (on) sfx.click(); }
    else if (k === "Enter" && state !== "play") start();
    else if (k === "Escape" && state !== "menu") toMenu();
  });
  addEventListener("keyup", (e) => {
    const k = e.key;
    if (k === " " || k === "Shift" || k === "ArrowUp" || k === "w") keyBoost = false;
    else if (k === "ArrowLeft" || k === "a" || k === "ArrowRight" || k === "d") {
      keysDown.delete(k === "ArrowLeft" || k === "a" ? "L" : "R"); keyTurn = (keysDown.has("R") ? 1 : 0) - (keysDown.has("L") ? 1 : 0);
    }
  });


  /* ---------------- HUD (throttled DOM work; ranking done in WASM) ---------------- */
  const TIERS = ["ROOKIE", "CASUAL", "HUNTER", "ELITE", "LEGEND"];
  const TIER_COL = ["#6ee7b7", "#7dd3fc", "#fcd34d", "#fda4af", "#fbbf24"];
  const lbEl = $("lb");
  // leaderboard text size: − / + in its title; remembered (phones start smaller).
  // On phones and touch screens the level shows as one coloured letter until the board is made full size.
  const boardEl = $("board"), smallScreen = matchMedia("(max-width: 640px), (hover: none)");
  let lbScale = parseFloat(store.get("exil.lbscale"));
  if (!(lbScale >= 0.6 && lbScale <= 1.5)) lbScale = matchMedia("(max-width: 640px)").matches ? 0.8 : 1;
  const setLbScale = (v, save) => {
    lbScale = Math.round(Math.max(0.6, Math.min(1.5, v)) * 100) / 100;
    boardEl.style.setProperty("--lbs", lbScale);
    boardEl.classList.toggle("short", smallScreen.matches && lbScale < 1);
    if (save) store.set("exil.lbscale", lbScale);
  };
  setLbScale(lbScale);
  smallScreen.addEventListener("change", () => setLbScale(lbScale));
  for (const bt of document.querySelectorAll(".lbsz button[data-d]")) {
    bt.addEventListener("pointerdown", (e) => e.stopPropagation());
    bt.onclick = (e) => { setLbScale(lbScale + 0.1 * +bt.dataset.d, true); e.currentTarget.blur(); };
  }
  // Resize in any direction: the left edge sets the width, the bottom edge the height (rows
  // past it are cut off), the bottom-left corner both. The board is pinned top-right, so
  // dragging left/down grows it. × folds it to its title bar (▾ opens it). All remembered.
  const lbOl = $("lb"), lbX = $("lbX");
  // free drag (follows the pointer, no snapping); 0: fit the content. A name cut by the bottom
  // edge fades out (class "cut") instead of ending in a hard strip
  let lbW = parseFloat(store.get("exil.lbw")) || 0, lbH = parseFloat(store.get("exil.lbh")) || 0;
  if (!lbH && parseInt(store.get("exil.lbrows")) > 0) lbH = parseInt(store.get("exil.lbrows")) * 22; // a row count saved by the 19 Nov version
  const applyLbSize = () => {
    boardEl.style.width = lbW ? lbW + "px" : ""; lbOl.style.maxHeight = lbH ? lbH + "px" : "";
    boardEl.classList.toggle("sized", !!(lbW || lbH));
    lbOl.classList.toggle("cut", !!lbH && lbOl.scrollHeight > lbOl.clientHeight + 1);
    // made narrow by hand: the level badges shrink to one coloured letter, then go, so the room shows names
    boardEl.classList.toggle("tgS", lbW > 0 && lbW < 250); boardEl.classList.toggle("tgX", lbW > 0 && lbW < 190);
  };
  const setLbClosed = (c) => { boardEl.classList.toggle("closed", c); document.body.classList.toggle("lbOpen", !c); lbX.textContent = c ? "▾" : "×"; lbX.title = c ? "Show the leaderboard" : "Hide the leaderboard"; };
  applyLbSize(); setLbClosed(store.get("exil.lbclosed") === "1");
  lbX.addEventListener("pointerdown", (e) => e.stopPropagation());
  lbX.onclick = (e) => { const c = !boardEl.classList.contains("closed"); setLbClosed(c); store.set("exil.lbclosed", c ? "1" : "0"); e.currentTarget.blur(); };
  for (const h of boardEl.querySelectorAll("[data-rs]")) h.addEventListener("pointerdown", (e) => {
    e.preventDefault(); e.stopPropagation(); h.setPointerCapture(e.pointerId);
    const dir = h.dataset.rs, x0 = e.clientX, y0 = e.clientY, w0 = boardEl.offsetWidth, h0 = lbOl.offsetHeight;
    const move = (m) => { // screen pixels → the board's own (it may be scaled)
      if (dir.includes("w")) lbW = Math.round(Math.max(150, Math.min(640, w0 + (x0 - m.clientX) / lbScale)));
      if (dir.includes("s")) { const h = h0 + (m.clientY - y0) / lbScale; lbH = h >= lbOl.scrollHeight ? 0 : Math.round(Math.max(20, h)); } // past the last name: fit
      applyLbSize();
    };
    const up = () => { h.removeEventListener("pointermove", move); h.removeEventListener("pointerup", up); h.removeEventListener("pointercancel", up); store.set("exil.lbw", lbW); store.set("exil.lbh", lbH); store.set("exil.lbrows", 0); };
    h.addEventListener("pointermove", move); h.addEventListener("pointerup", up); h.addEventListener("pointercancel", up);
  });
  // a double click on any edge goes back to fitting the content
  for (const h of boardEl.querySelectorAll("[data-rs]")) h.addEventListener("dblclick", () => { lbW = lbH = 0; applyLbSize(); store.set("exil.lbw", 0); store.set("exil.lbrows", 0); store.set("exil.lbh", 0); });
  const esc = (t) => t.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  let lastMass = -1, lastLb = "", champId = -1;
  function feed(text) {
    const el = $("feed"); if (!el) return;
    const line = document.createElement("div"); line.className = "fe"; line.textContent = text;
    el.prepend(line); while (el.children.length > 5) el.lastChild.remove();
    setTimeout(() => { line.classList.add("out"); setTimeout(() => line.remove(), 400); }, 5200);
  }
  let toastTimer = 0;
  function toast(text) {
    const el = $("toast"); if (!el) return;
    el.textContent = text; el.classList.add("on");
    clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove("on"), 1400);
  }
  function closeTut() { const t = $("tut"); if (t) t.classList.add("hidden"); store.set("exil.seen", "1"); }
  function renderDaily() {
    const el = $("daily"); if (!el) return;
    el.textContent = daily.best ? `Daily arena · best ${daily.best.toLocaleString()}` : `Daily arena · ${daily.key}`;
  }
  function updateHud() {
    W.rankPrep(); // fills lb: [alive, player rank, top 10 ids...]
    champId = lb[2] >= 0 ? lb[2] : -1;
    let html = "";
    for (let i = 0; i < 10 && lb[2 + i] >= 0; i++) {
      const s = lb[2 + i], b = s * SN, t = snap[b + 5];
      const tag = s === 0 ? `<span class="tg you" data-l="YOU" data-s="Y"></span>` : `<span class="tg t${t}" title="${TIERS[t]}" data-l="${TIERS[t]}" data-s="${TIERS[t][0]}"></span>`;
      html += `<li class="${s === 0 ? "me" : ""}"><span class="n">${i + 1}</span><span class="dot" style="background:${SKINS[snap[b + 4]][0]}"></span><span class="nm">${i === 0 ? "★ " : ""}${esc(s === 0 ? playerName() : names[s])}</span>${tag}<span class="sc">${Math.floor(snap[b + 3] * 10)}</span></li>`;
    }
    if (html !== lastLb) { lbEl.innerHTML = html; lastLb = html; if (lbH) applyLbSize(); }
    // keep label atlas slots in sync (bots change level when they respawn; the champion gets a star)
    for (let s = 0; s < NS; s++) {
      const base = s === 0 ? "p:" + playerName() : snap[s * SN] ? "t" + snap[s * SN + 5] : slotKey[s].replace(/\*$/, "");
      const key = base + (s === champId ? "*" : "");
      if (key !== slotKey[s]) drawSlot(s, base);
    }
    if (state !== "play") return;
    $("len").textContent = Math.floor(snap[3] * 10);
    run.peak = Math.max(run.peak, Math.floor(snap[3] * 10)); run.rankNow = lb[1]; run.total = lb[0];
    if (lb[1] > 0) run.rankBest = run.rankBest ? Math.min(run.rankBest, lb[1]) : lb[1];
    $("rank").textContent = lb[1];
    $("total").textContent = lb[0];
    $("kills").textContent = snap[7];
    Career.renderHud();
  }

  /* ---------------- Name + level labels (GPU) ----------------
     Each snake owns one slot of a texture atlas. A slot is re-drawn with Canvas2D
     only when its text changes (bot respawns with another level); every frame
     the labels are a single instanced draw that reuses the snake headers. */
  const slotKey = new Array(NS).fill("");
  const slotCanvas = document.createElement("canvas");
  slotCanvas.width = SLOT_W * LS; slotCanvas.height = SLOT_H * LS;
  const sc = slotCanvas.getContext("2d");
  const FONT = 'Outfit, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';
  function drawSlot(s, base) {
    slotKey[s] = base + (s === champId ? "*" : "");
    sc.setTransform(LS, 0, 0, LS, 0, 0);
    sc.clearRect(0, 0, SLOT_W, SLOT_H);
    sc.textAlign = "center"; sc.textBaseline = "alphabetic";
    sc.shadowColor = "rgba(0,0,0,.6)"; sc.shadowBlur = 2.5; sc.shadowOffsetY = 0.5;
    const name = (s === champId ? "★ " : "") + (s === 0 ? playerName() : names[s]);
    sc.font = `600 12px ${FONT}`; sc.fillStyle = s === champId ? "#ffd166" : Career.isRevenge(name, snap[s * SN + 4]) ? "#ff7a7a" : "rgba(255,255,255,.92)";
    if (s === 0) { sc.fillText(name, SLOT_W / 2, SLOT_H - 6); }
    else {
      const t = +base.slice(1);
      sc.fillText(name, SLOT_W / 2, SLOT_H - 17);
      sc.font = `600 9.5px ${FONT}`; sc.fillStyle = TIER_COL[t]; sc.letterSpacing = "0.6px";
      sc.fillText(`LV ${t + 1} · ${TIERS[t]}`, SLOT_W / 2, SLOT_H - 6);
      sc.letterSpacing = "0px";
    }
    R.labelSlot(slotCanvas, (s % CELLS_X) * SLOT_W * LS, Math.floor(s / CELLS_X) * SLOT_H * LS);
  }
  // re-draw every label once the web font has loaded
  document.fonts?.ready.then(() => slotKey.fill(""));

  /* ---------------- Main loop ----------------
     JS gathers input, makes ONE WebAssembly call and hands its output to the GPU. */
  const perfEl = $("perf");
  const T = { sim: 0, prep: 0, gl: 0, hud: 0, n: 0 };
  let frameNo = 0, last = performance.now(), fpsAcc = 0, perfT = 0, hudT = 0;

  const MENU_DIM = 0.4; let dimV = MENU_DIM;
  function frame(now) {
    requestAnimationFrame(frame);
    const playing = state === "play";
    if (!playing && now - last < 30) return; // menu / game-over: ~30 fps is plenty
    const dt = Math.min((now - last) / 1000, 0.25); last = now;
    if (playing) {
      // Keys steer relative to where the snake is heading NOW: aim a little to that side
      // (it then turns at its own top speed) or straight ahead. An aim that ran on by itself
      // could get more than half a turn ahead of a slow-turning big snake, which then turned
      // the other way.
      if (usingKeys) aim = W.playerAng() + keyTurn * 0.6;
      else aim = touch.aim(now, mx, my);
    }

    // --- everything but drawing: input, 60 Hz sim, camera, culling, render data, draw counts
    const boosting = !!(mouseBoost || keyBoost || touch.boost(now));
    const gdt = (playing && now < hitStopUntil) ? 0 : (state === "dead" && now < deathSlowUntil) ? dt * 0.35 : dt;
    W.frame(gdt, aim, boosting ? 1 : 0, playing ? 0 : state === "dead" ? 1 : 2, vw, vh, innerWidth, (now / 1000) % 3600);
    if (playing && !snap[0]) onDeath();
    if (playing) {
      const n = W.eventsCount();
      if (n) {
        const ev = new Int32Array(mem, W.eventsPtr(), n * 9);
        for (let i = 0; i < n; i++) {
          const o = i * 9;
          const v = ev[o + 1];
          const victimColor = v >= 0 && v < NS && SKINS[snap[v * SN + 4]] ? SKINS[snap[v * SN + 4]][0] : "";
          const info = Career.onKill({ killer: ev[o], victim: v, cause: ev[o + 2], victimTier: ev[o + 3], victimMass: ev[o + 4],
            killerTier: ev[o + 5], killerMass: ev[o + 6], hitX: ev[o + 7], hitY: ev[o + 8], victimColor, names, me: 0 });
          if (info && info.hitStop) hitStopUntil = performance.now() + info.hitStop;
        }
        W.eventsClear();
      }
    } else if (W.eventsCount()) W.eventsClear();
    if (snap[0]) {
      if (lastMass >= 0 && snap[3] > lastMass + 0.01) sfx.eat(Math.min(1, (snap[3] - lastMass) / 5));
      lastMass = snap[3];
      sfx.boost(boosting && snap[3] > 14);
    } else sfx.boost(false);
    const t2 = performance.now();

    const timing = !perfEl.classList.contains("off");
    if (grabPending) W.deathPose(); // the moment of death: this one frame shows your snake where it crashed
    // start page / game over: the floor is drawn darker (frame block [11]), free, instead of a
    // see-through full-screen layer over the game (that was every pixel painted twice)
    dimV += ((playing || grabPending ? 0 : MENU_DIM) - dimV) * Math.min(1, dt * 8);
    frameBlk[11] = grabPending ? 0 : dimV;
    if (!gpuDown) { try { R.draw(frameNo++, playing, timing); } catch (e) { if (R.device && touchDevice) restartGPU(); else throw e; } }
    if (grabPending && !gpuDown) { grabPending = false; grabDeathShot(cv); } // copied right after drawing, while the canvas holds it
    const t3 = performance.now();

    if ((hudT += dt) > 0.25) { hudT = 0; updateHud(); } // DOM: 4x per second
    const t4 = performance.now();

    T.sim += frameMs[0]; T.prep += frameMs[1]; T.gl += t3 - t2; T.hud += t4 - t3; T.n++; fpsAcc += dt;
    if ((perfT += dt) > 0.5 && !perfEl.classList.contains("off")) {
      const a = (v) => (v / T.n).toFixed(2);
      let near = 0; for (let s = 1; s < NS; s++) near += snap[s * SN] && snap[s * SN + 6] ? 1 : 0;
      const gpu = R.gpuMs >= 0 ? `<b>${R.gpuMs.toFixed(2)} ms</b>` + (R.passMs ? " (" + R.passMs.map((v, i) => `${R.passNames[i]} ${v.toFixed(2)}`).join(" · ") + ")" : "") : R.canTime ? "…" : "n/a";
      perfEl.innerHTML = `<b>${Math.round(T.n / fpsAcc)}</b> fps · <b>${R.name}</b> · CPU/frame: sim <b>${a(T.sim)}</b> · prep <b>${a(T.prep)}</b> · draw <b>${a(T.gl)}</b> · dom <b>${a(T.hud)}</b> ms` +
        `<br>GPU ${gpu}<br>${frameOut[0]} food slots (GPU-culled) · ${frameOut[1]} snakes drawn · full-detail bots <b>${near}</b> / ${NS - 1}` + ramLine() + benchTxt;
      perfT = 0; fpsAcc = 0; T.sim = T.prep = T.gl = T.hud = T.n = 0;
    }
  }
  // Simulation speed on this device, measured once warmed up (the first calls include
  // compiling). Timing 120 steps in one go keeps coarse/jittered browser timers out of it.
  // RAM line for the P panel: the page's JavaScript heap (Chrome/Edge report it), the game's own
  // data (WebAssembly memory offline; the snapshot/trail arrays online), what the game put in
  // graphics memory, and the screen images (canvas size x 4 bytes x about 3 buffers: an estimate)
  const MB = (b) => (b / 1048576).toFixed(1);
  // Exact page memory needs a cross-origin-isolated page (measureUserAgentSpecificMemory);
  // otherwise Chrome/Edge round performance.memory and update it rarely, so it shows as "≈".
  let pageMem = null, pageMemT = 0;
  const ramLine = () => {
    const t = performance.now();
    if (self.crossOriginIsolated && performance.measureUserAgentSpecificMemory && t - pageMemT > 5000) {
      pageMemT = t; performance.measureUserAgentSpecificMemory().then((m) => { pageMem = m.bytes; }, () => {});
    }
    const js = pageMem != null ? `page <b>${MB(pageMem)}</b> MB · `
      : performance.memory ? `page JS ≈<b>${MB(performance.memory.usedJSHeapSize)}</b> MB · ` : "";
    return `<br>RAM: ${js}game data <b>${MB(mem.byteLength)}</b> MB · graphics <b>${MB(R.gpuBytes || 0)}</b> MB + screen ~${MB(cv.width * cv.height * 4 * 3)} MB`;
  };
  let benchTxt = "";
  setTimeout(() => {
    if (state !== "menu") return;
    const us = W.bench(120);
    benchTxt = `<br>sim benchmark: <b>${us.toFixed(1)} µs</b> per step`;
    if (us > 150) {
      const n = $("slowNote"); n.hidden = false;
      n.innerHTML = optimizerOff() ? securityHint() :
        `The simulation is running slowly here (${Math.round(us)} µs per step; typical is 10–40). Check for battery saver / efficiency mode or a busy CPU.`;
    }
  }, 2500);
  const advBtn = $("advBtn"), adv = $("adv");
  advBtn.onclick = () => { const open = adv.hidden; adv.hidden = !open; advBtn.setAttribute("aria-expanded", String(open)); sfx.click(); };
  const sndEl = $("snd");
  const markSnd = () => { const on = store.get("exil.sound") !== "off"; for (const b of sndEl.querySelectorAll("button")) b.setAttribute("aria-pressed", String((b.dataset.s === "on") === on)); };
  for (const b of sndEl.querySelectorAll("button")) b.onclick = () => { const on = b.dataset.s === "on"; store.set("exil.sound", on ? "on" : "off"); sfx.setEnabled(on); markSnd(); if (on) sfx.click(); };
  markSnd();
  const difEl = $("dif");
  const markDif = () => { for (const b of difEl.querySelectorAll("button")) b.setAttribute("aria-pressed", String(+b.dataset.d === diff)); };
  for (const b of difEl.querySelectorAll("button")) b.onclick = () => { diff = +b.dataset.d; store.set("exil.diff", String(diff)); W.setDifficulty(diff); dailyMode = false; W.init((Math.random() * 4294967295) >>> 0, BOTS); W.snapshot(); markDif(); sfx.click(); toast("Bots: " + b.textContent); };
  markDif();
  Career.renderMenu(); renderDaily();
  if (!APP && !store.get("exil.seen") && params.get("tut") !== "0") $("tut").classList.remove("hidden");
  $("tutOk").onclick = () => { store.set("exil.seen", "1"); closeTut(); sfx.click(); };
  W.snapshot(); updateHud();
  if (APP && !SETTINGS_ONLY) start();
  window.__exil = { W, snap, names, renderer: () => R.name, get device() { return R.device; } }; // debugging / automated tests
  requestAnimationFrame((t) => { last = t; frame(t); });
})();
