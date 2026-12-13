"use strict";
/* exil-io Career Level and kill/death feedback — shared by the offline page
   (src/app.js) and the online page (online/client/client.js). One config, one
   XP engine, one UI. The page only feeds it names, events and the current run. */
(function () {
  const CFG = window.CAREER_CONFIG;
  if (!CFG || !Array.isArray(CFG.levels)) { console.warn("career-config.json missing"); return; }
  const $ = (id) => document.getElementById(id);
  const esc = (t) => String(t == null ? "" : t).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  const nf = (n) => Math.max(0, Math.round(+n || 0)).toLocaleString("en-US");
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch {} },
    del(k) { try { localStorage.removeItem(k); } catch {} }
  };
  const offline = window.exilOffline || null;
  const params = offline ? new URLSearchParams(offline) : new URLSearchParams(location.search);
  const pageParams = new URLSearchParams(location.search);
  const APP = !!window.exilOffline || pageParams.get("app") === "1";
  const SETTINGS_ONLY = pageParams.get("settings") === "1" || params.get("settings") === "1";
  const bridge = (m) => { try { window.webkit?.messageHandlers?.exil?.postMessage(m); } catch {} };

  const KEY = { uuid: "exil.career.uuid", cache: "exil.career.cache", queue: "exil.career.queue", fx: "exil.career.fx", old: "exil.career" };
  const EMPTY_STATS = () => ({ bestLength: 0, bestRank: 0, bestKills: 0, runs: 0, kills: 0, deaths: 0, seconds: 0, legendsKilled: 0, lastKillerName: "", lastKillerSkin: 0, lengthMilestones: [] });
  const FX_DEFAULTS = () => ({ shake: true, flash: true, hitstop: true, slowmo: true, haptics: true, effects: 0.8, ui: 0.7, reduceMotion: false });
  const CAUSE = { CUT: 0, HEAD_ON: 1, EDGE: 2, RISK: 3, ADMIN: 4, RESPAWN: 5 };
  const CAUSE_NAME = ["CUT OFF", "HEAD-ON", "THE EDGE", "RISK", "ADMIN", "RESPAWN"];

  function validUuid(u) {
    return typeof u === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(u.trim());
  }
  function newUuid() {
    try { if (crypto.randomUUID) return crypto.randomUUID(); } catch {}
    try {
      const b = new Uint8Array(16); crypto.getRandomValues(b);
      b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
      const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
    } catch { return "00000000-0000-4000-8000-" + String(Date.now()).padStart(12, "0").slice(0, 12); }
  }
  function parse(raw, fallback) { try { return raw ? (JSON.parse(raw) || fallback) : fallback; } catch { return fallback; } }
  function apiBase() {
    const raw = (offline && offline.careerApi) || params.get("careerApi") || "";
    if (raw) return raw.endsWith("/") ? raw : raw + "/";
    if ((location.protocol === "http:" || location.protocol === "https:") && !location.hostname.endsWith("github.io"))
      return location.origin + location.pathname.replace(/[^/]*$/, "");
    return CFG.api.endsWith("/") ? CFG.api : CFG.api + "/";
  }
  function loadFx() {
    const base = FX_DEFAULTS();
    if (matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches) base.reduceMotion = true;
    Object.assign(base, parse(store.get(KEY.fx), {}));
    const appRaw = (offline && offline.careerSettings) || params.get("careerSettings") || "";
    if (appRaw) Object.assign(base, parse(appRaw, {}));
    base.shake = !!base.shake; base.flash = !!base.flash; base.hitstop = !!base.hitstop;
    base.slowmo = !!base.slowmo; base.haptics = !!base.haptics; base.reduceMotion = !!base.reduceMotion;
    base.effects = Math.max(0, Math.min(1, +base.effects || 0)); base.ui = Math.max(0, Math.min(1, +base.ui || 0));
    return base;
  }
  let fx = loadFx();
  let uuid = (offline && offline.careerUuid) || params.get("careerUuid") || store.get(KEY.uuid) || "";
  if (!validUuid(uuid)) uuid = newUuid();
  store.set(KEY.uuid, uuid);

  let state = normalize(parse(store.get(KEY.cache), null));
  let pending = [];
  try {
    const q = parse(store.get(KEY.queue), []);
    if (Array.isArray(q)) pending = q.filter((e) => e && e.report && e.report.runId).map((e) => ({ report: e.report, preview: e.preview || null }));
  } catch {}
  let loaded = false, syncing = false, lastError = "", mode = "offline", hooks = {};
  let run = null, lastDeath = null, lastResult = null, lastReport = null;
  let lastShownLevel = levelInfo(state.xp).level;
  let bannerTimer = 0, levelTimer = 0;
  let settingsBuilt = false, feedbackBuilt = false;

  function normalize(c) {
    if (!c || typeof c !== "object") c = {};
    const xp = Math.max(0, Math.round(+c.xp || 0));
    const info = levelInfo(xp);
    const s = Object.assign(EMPTY_STATS(), c.stats || {});
    s.lengthMilestones = Array.isArray(s.lengthMilestones) ? s.lengthMilestones.map(Number).filter((n) => n > 0) : [];
    return {
      xp, level: info.level, rank: info.rank, xpInto: info.xpInto, xpToNext: info.xpToNext,
      unlocked: Array.isArray(c.unlocked) ? c.unlocked : [],
      stats: s, configVersion: +c.configVersion || CFG.version
    };
  }
  function levelInfo(xp) {
    xp = Math.max(0, Math.round(+xp || 0));
    const levels = CFG.levels, cap = CFG.levelCap || levels.length;
    let idx = 0;
    for (let i = 0; i < levels.length; i++) { if (xp >= levels[i]) idx = i; else break; }
    const level = Math.min(cap, idx + 1), start = levels[idx] || 0, next = levels[idx + 1];
    const rank = rankFor(level);
    return { xp, level, rank, xpInto: xp - start, xpToNext: next == null ? 0 : Math.max(0, next - start) };
  }
  function rankFor(level) {
    let name = (CFG.ranks && CFG.ranks[0] && CFG.ranks[0].name) || "Drifter";
    for (const r of CFG.ranks || []) if (level >= r.level) name = r.name;
    return name;
  }
  function displayXp() {
    let xp = state.xp;
    for (const e of pending) if (e.preview) xp += Math.max(0, +e.preview.xp || 0);
    return xp;
  }
  function displayStats() {
    for (let i = pending.length - 1; i >= 0; i--) if (pending[i].preview && pending[i].preview.afterStats) return pending[i].preview.afterStats;
    return state.stats;
  }
  function pendingXp() { return pending.reduce((a, e) => a + Math.max(0, +((e.preview && e.preview.xp) || 0)), 0); }
  function saveCache() { store.set(KEY.cache, JSON.stringify(state)); }
  function saveQueue() { store.set(KEY.queue, JSON.stringify(pending)); }
  function saveFx() {
    store.set(KEY.fx, JSON.stringify(fx));
    bridge({ t: "career-settings", settings: { ...fx } });
    applyVolumes();
  }
  function applyVolumes() {
    if (hooks.sfx && hooks.sfx.setVolumes) hooks.sfx.setVolumes({ effects: fx.effects, ui: fx.ui });
  }
  function legacyStats() {
    const old = parse(store.get(KEY.old), {});
    const best = Math.max(+old.best || 0, +store.get("exil.best") || 0, +store.get("exil.best.online") || 0);
    if (!(old.runs || old.best || old.kills || old.seconds || best)) return undefined;
    return { bestLength: Math.max(0, Math.round(best)), bestKills: 0, runs: Math.max(0, Math.round(+old.runs || 0)),
      kills: Math.max(0, Math.round(+old.kills || 0)), seconds: Math.max(0, Math.round(+old.seconds || 0)) };
  }
  function postCareer() {
    if (!APP) return;
    const info = levelInfo(displayXp());
    bridge({ t: "career", uuid, level: info.level, rank: info.rank, xp: displayXp(), xpInto: info.xpInto, xpToNext: info.xpToNext, pending: pending.length });
  }

  /* ---------------- server ---------------- */
  async function loadRemote(create = true) {
    const legacy = legacyStats();
    const body = { uuid, create };
    if (create && legacy) body.legacy = legacy;
    const r = await fetch(apiBase() + "api/career/load", {
      method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    if (!r.ok) throw new Error("load " + r.status);
    state = normalize(await r.json()); loaded = true; saveCache(); lastError = "";
  }
  async function fetchImported(next) {
    const r = await fetch(apiBase() + "api/career/load", {
      method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ uuid: next, create: false })
    });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error("load " + r.status);
    return normalize(await r.json());
  }
  async function postRun(entry) {
    const r = await fetch(apiBase() + "api/career/run", {
      method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.assign({ uuid }, entry.report))
    });
    if (!r.ok) throw new Error("run " + r.status);
    return r.json();
  }
  async function sync() {
    if (syncing) return;
    syncing = true;
    try {
      if (!loaded) await loadRemote();
      while (pending.length) {
        const entry = pending[0];
        const res = await postRun(entry);
        const before = levelInfo(displayXp()).level;
        pending.shift();
        if (res && res.career) state = normalize(res.career);
        saveQueue(); saveCache();
        const after = levelInfo(displayXp()).level;
        if (lastResult && lastReport && entry.report.runId === lastReport.runId) {
          lastResult.server = res;
          lastResult.awardedXp = +res.awardedXp || 0;
          lastResult.xp = +res.awardedXp || 0;
          lastResult.afterStats = state.stats;
          lastResult.afterLevel = levelInfo(state.xp).level;
          renderDeath();
        }
        if (after > before) maybeLevelUp(after, run && run.dead === false ? "live" : "menu");
        renderAll();
      }
      lastError = "";
    } catch (e) {
      lastError = "Saved on this device · sync when online";
    } finally { syncing = false; renderAll(); }
  }

  function killXpValue(tier, mass) {
    const a = CFG.awards;
    const raw = a.killBase + a.killTier * Math.max(0, Math.min(4, +tier || 0)) +
      Math.min(a.killMassCap, Math.round(a.killMassFactor * Math.sqrt(Math.max(0, +mass || 0))));
    return Math.min(a.killCap, raw);
  }
  function multiplier(n) {
    const m = CFG.antiFarm.repeatMultipliers;
    return +m[Math.min(Math.max(0, n), m.length - 1)] || 0;
  }
  function killAward(name, tier, mass, seen) {
    const key = String(name || "").trim().toLowerCase();
    const n = seen[key] || 0; seen[key] = n + 1;
    return Math.round(killXpValue(tier, mass) * multiplier(n));
  }
  function previewRun(input) {
    const a = CFG.awards, caps = CFG.caps;
    const base = displayStats();
    const duration = Math.max(0, +input.durationMs || 0);
    const kills = Array.isArray(input.kills) ? input.kills : [];
    const seen = {};
    let killXp = 0;
    for (const k of kills) killXp += killAward(k.name, k.tier, k.mass, seen);
    const first = kills.length ? a.firstBlood : 0;
    let place = 0;
    if (+input.rank === 1) place = a.top1;
    else if (+input.rank >= 2 && +input.rank <= 3) place = a.top3;
    else if (+input.rank >= 4 && +input.rank <= 10) place = a.top10;
    const newBest = +input.length > (+base.bestLength || 0);
    const survival = duration >= caps.minDurationMs ? Math.min(a.survivalCap, Math.floor(duration / 10000)) * a.survivalPer10 : 0;
    let milestones = 0; const milestoneList = [...(base.lengthMilestones || [])];
    if (duration >= caps.minDurationMs) {
      for (const [key, val] of Object.entries(a.length || {})) {
        const th = +key;
        if (+input.length >= th && !milestoneList.includes(th)) { milestones += val; milestoneList.push(th); }
      }
    }
    milestoneList.sort((x, y) => x - y);
    let xp = killXp + first + place + (newBest ? a.newBest : 0) + survival + milestones;
    if (duration < caps.minDurationMs) xp = 0;
    xp = Math.max(0, Math.min(caps.run, xp));
    const after = Object.assign({}, base, {
      bestLength: Math.max(+base.bestLength || 0, +input.length || 0),
      bestKills: Math.max(+base.bestKills || 0, kills.length),
      runs: (+base.runs || 0) + 1,
      kills: (+base.kills || 0) + kills.length,
      deaths: (+base.deaths || 0) + 1,
      seconds: (+base.seconds || 0) + Math.floor(duration / 1000),
      legendsKilled: (+base.legendsKilled || 0) + kills.filter((k) => +k.tier === 4).length,
      lastKillerName: String(input.killerName || "The edge").slice(0, 32),
      lastKillerSkin: +input.killerSkin || 0,
      lengthMilestones: milestoneList
    });
    if (+input.rank > 0) after.bestRank = after.bestRank > 0 ? Math.min(after.bestRank, +input.rank) : +input.rank;
    const beforeLevel = levelInfo(displayXp()).level;
    return { xp, killXp, firstBlood: first, placement: place, newBest: newBest ? a.newBest : 0,
      survival, milestones, breakdown: { kills: killXp, firstBlood: first, placement: place, newBest: newBest ? a.newBest : 0, survival, milestones },
      afterStats: after, beforeLevel, afterLevel: levelInfo(displayXp() + xp).level, newBestRun: newBest };
  }

  /* ---------------- run ---------------- */
  function startRun(runMode) {
    const effective = displayXp();
    run = { id: newUuid(), mode: runMode || mode, t0: Date.now(), kills: [], seen: {}, killXp: 0, rank: 0, players: 0,
      startLevel: levelInfo(effective).level, lastShownLevel: levelInfo(effective).level, revengeDone: false, dead: false };
    lastDeath = null; lastResult = null; lastReport = null;
    renderHud(); postCareer();
    return run;
  }
  function onKill(ev) {
    if (!ev) return null;
    const names = ev.names || [];
    const nameOf = (slot) => {
      if (slot === 255 || slot < 0) return "The edge";
      if (typeof names === "function") return names(slot) || "Snake";
      return names[slot] || "Snake";
    };
    const me = +ev.me;
    const killer = +ev.killer, victim = +ev.victim, cause = +ev.cause;
    const edge = killer < 0 || killer === 255;
    const vn = nameOf(victim), kn = edge ? "The edge" : nameOf(killer);
    const vt = Math.max(0, Math.min(4, +ev.victimTier || 0)), vm = Math.max(0, +ev.victimMass || 0);
    const kt = Math.max(0, Math.min(4, +ev.killerTier || 0)), km = Math.max(0, +ev.killerMass || 0);
    if (victim === me) {
      lastDeath = { killer: kn, killerSkin: +ev.killerSkin || 0, killerTier: kt, killerMass: km, cause, at: Date.now() };
      const line = cause === CAUSE.EDGE ? "You hit the edge of the world" : cause === CAUSE.HEAD_ON ? `You hit ${kn} head-on` : `${kn} cut you off`;
      if (run) feedLine(line, "", "bad");
      return { youDie: true, cause, killer: kn, causeName: CAUSE_NAME[cause] || "CUT OFF" };
    }
    if (killer === me && run) {
      const first = run.kills.length === 0;
      const xp = killAward(vn, vt, vm, run.seen) + (first ? CFG.awards.firstBlood : 0);
      run.kills.push({ name: vn, tier: vt, mass: vm });
      run.killXp += xp;
      const revenge = !run.revengeDone && vn && vn.toLowerCase() === String(displayStats().lastKillerName || "").toLowerCase();
      if (revenge) run.revengeDone = true;
      const title = revenge ? "REVENGE" : cause === CAUSE.HEAD_ON ? `YOU HIT ${vn.toUpperCase()} HEAD-ON` : `YOU CUT OFF ${vn.toUpperCase()}`;
      const sub = `${tierName(vt)} · ${nf(vm * 10)} · +${nf(xp)} XP`;
      showBanner(title, sub, revenge ? "revenge" : "kill", ev.victimColor);
      feedLine(cause === CAUSE.HEAD_ON ? `You hit ${vn} head-on` : `You cut off ${vn}`, `+${nf(xp)} XP`, "good");
      if (hooks.sfx && hooks.sfx.kill) hooks.sfx.kill();
      haptic("kill");
      impact(revenge ? "revenge" : "kill");
      const liveLevel = levelInfo(displayXp() + run.killXp).level;
      if (liveLevel > run.lastShownLevel) { run.lastShownLevel = liveLevel; maybeLevelUp(liveLevel, "live"); }
      renderHud(); renderMenu(); postCareer();
      return { youKill: true, xp, first, revenge, victim: vn, victimTier: vt, victimMass: vm,
        hitStop: fx.hitstop && !fx.reduceMotion ? 80 : 0, slowMo: 0 };
    }
    if (run) {
      const line = cause === CAUSE.HEAD_ON ? `${kn} hit ${vn} head-on` : `${kn} cut off ${vn}`;
      feedLine(line, "", "other");
    }
    return { other: true, killer: kn, victim: vn, cause };
  }
  function tierName(t) { return ["ROOKIE", "CASUAL", "HUNTER", "ELITE", "LEGEND"][Math.max(0, Math.min(4, +t || 0))]; }
  function endRun(input) {
    input = input || {};
    const kills = (run ? run.kills : []) || [];
    const durationMs = Math.max(0, Math.round(+input.durationMs || (run ? Date.now() - run.t0 : 0)));
    const report = {
      runId: (run && run.id) || newUuid(), mode: input.mode || (run ? run.mode : mode), startedAt: new Date(run ? run.t0 : Date.now()).toISOString(),
      durationMs, length: Math.max(0, Math.round(+input.length || 0)), rank: Math.max(0, Math.round(+input.rank || 0)),
      players: Math.max(0, Math.round(+input.players || 0)), deathCause: input.deathCause || "CUT",
      kills: kills.map((k) => ({ name: k.name, tier: k.tier, mass: k.mass })),
      killerName: input.killerName || (lastDeath && lastDeath.killer) || "The edge",
      killerSkin: +input.killerSkin || (lastDeath && lastDeath.killerSkin) || 0
    };
    const preview = previewRun(report);
    const entry = { report, preview };
    pending.push(entry); saveQueue(); saveCache();
    lastReport = report; lastResult = Object.assign({}, preview, { report, input, server: null });
    if (run) run.dead = true;
    renderDeath(); renderAll(); maybeLevelUp(preview.afterLevel, "death");
    if (hooks.sfx && hooks.sfx.death) hooks.sfx.death(); haptic("death"); impact("death");
    const slow = fx.slowmo && !fx.reduceMotion ? 800 : 0;
    run = null;
    if (navigator.onLine) sync(); else lastError = "Saved on this device · sync when online";
    return lastResult;
  }
  function best() { return Math.max(displayStats().bestLength || 0, lastResult ? (lastResult.afterStats.bestLength || 0) : 0); }
  function isRevenge(name, skin) {
    const target = String(displayStats().lastKillerName || "").toLowerCase();
    if (!target || target === "the edge" || String(name || "").toLowerCase() !== target) return false;
    const s = +displayStats().lastKillerSkin || 0;
    return !s || skin == null || +skin === s;
  }
  function revengeTarget() { const n = displayStats().lastKillerName || ""; return n && n !== "The edge" ? n : ""; }

  /* ---------------- level-up and danger ---------------- */
  let dangerFn = null;
  function maybeLevelUp(level, kind) {
    if (!(level > lastShownLevel)) return;
    lastShownLevel = level;
    showLevelUp(level, { kind, danger: kind === "live" ? (dangerFn ? !!dangerFn() : false) : false });
  }
  function showLevelUp(level, opts) {
    opts = opts || {};
    ensureUi();
    const el = $("careerLevelUp"); if (!el) return;
    const info = levelInfo(CFG.levels[Math.max(0, Math.min(CFG.levels.length - 1, level - 1))] || 0);
    const rank = info.rank;
    const top = opts.kind === "live" && opts.danger;
    el.className = "careerLevelUp show " + (top ? "top" : "center") + (fx.reduceMotion ? " calm" : "");
    el.innerHTML = `<div class="lu"><div class="luRing"><b>${level}</b></div><div class="luText"><span>LEVEL UP</span><b>Lv ${level} · ${esc(rank)}</b><i>${top ? "Keep steering" : "Your rank rises"}</i></div></div>`;
    el.setAttribute("aria-live", "assertive");
    if (hooks.sfx && hooks.sfx.tier) hooks.sfx.tier();
    haptic("level");
    clearTimeout(levelTimer);
    levelTimer = setTimeout(() => { el.className = "careerLevelUp"; }, 1050);
  }
  function setDanger(fn) { dangerFn = typeof fn === "function" ? fn : null; }

  /* ---------------- effects ---------------- */
  function ensureUi() {
    if (!$("careerBanner")) {
      const b = document.createElement("div"); b.id = "careerBanner"; b.className = "careerBanner"; b.setAttribute("aria-live", "polite"); document.body.appendChild(b);
    }
    if (!$("careerLevelUp")) {
      const l = document.createElement("div"); l.id = "careerLevelUp"; l.className = "careerLevelUp"; l.setAttribute("aria-live", "assertive"); document.body.appendChild(l);
    }
    if (!$("careerFlash")) { const f = document.createElement("div"); f.id = "careerFlash"; f.className = "careerFlash"; document.body.appendChild(f); }
    if (!$("careerFx")) { const f = document.createElement("div"); f.id = "careerFx"; f.className = "careerFx"; document.body.appendChild(f); }
    if (!$("careerVignette")) { const v = document.createElement("div"); v.id = "careerVignette"; v.className = "careerVignette"; document.body.appendChild(v); }
  }
  function active(k) { return !!fx[k] && !fx.reduceMotion; }
  function haptic(kind) {
    if (!fx.haptics) return;
    if (typeof hooks.haptic === "function") { hooks.haptic(kind); return; }
    if (APP) { bridge({ t: "haptic", kind }); return; }
    try { if (navigator.vibrate) navigator.vibrate(kind === "level" ? [12, 30, 12] : kind === "death" ? 22 : 8); } catch {}
  }
  function feedLine(text, xp, tone) {
    const el = $("feed"); if (!el) return;
    const line = document.createElement("div");
    line.className = "fe careerFe" + (tone ? " " + tone : "");
    line.innerHTML = `<span>${esc(text)}</span>${xp ? `<b>${esc(xp)}</b>` : ""}`;
    el.prepend(line);
    while (el.children.length > 5) el.lastChild.remove();
    setTimeout(() => { line.classList.add("out"); setTimeout(() => line.remove(), 400); }, 5200);
  }
  function showBanner(title, sub, tone, accent) {
    ensureUi();
    const el = $("careerBanner"); if (!el) return;
    el.className = "careerBanner show " + (tone || "kill");
    el.style.setProperty("--fxAccent", accent || "");
    el.innerHTML = `<div class="cbIcon">${tone === "revenge" ? "!" : "✂"}</div><div class="cbText"><b>${esc(title)}</b><span>${esc(sub)}</span></div>`;
    clearTimeout(bannerTimer); bannerTimer = setTimeout(() => { el.className = "careerBanner"; }, 1900);
  }
  function callImpact(kind) {
    const color = kind === "death" ? "#ff5470" : kind === "revenge" ? "#ff9f1c" : "#ffd166";
    if (active("flash")) {
      const f = $("careerFlash");
      if (f) { f.style.setProperty("--fxColor", color); f.classList.remove("on"); void f.offsetWidth; f.classList.add("on"); }
    }
    if (active("shake")) {
      document.body.classList.remove("careerShake"); void document.body.offsetWidth; document.body.classList.add("careerShake");
      setTimeout(() => document.body.classList.remove("careerShake"), 280);
    }
    const layer = $("careerFx");
    if (layer && !fx.reduceMotion) {
      const r = document.createElement("i"); r.className = "shock"; r.style.setProperty("--fxColor", color);
      layer.appendChild(r); setTimeout(() => r.remove(), 650);
      for (let i = 0; i < 10; i++) {
        const p = document.createElement("i"); p.className = "pellet";
        const a = Math.random() * Math.PI * 2, d = 38 + Math.random() * 92;
        p.style.setProperty("--dx", `${Math.cos(a) * d}px`); p.style.setProperty("--dy", `${Math.sin(a) * d}px`);
        p.style.setProperty("--fxColor", color); p.style.animationDelay = `${Math.random() * 40}ms`;
        layer.appendChild(p); setTimeout(() => p.remove(), 700);
      }
    }
    if (kind === "death" && !fx.reduceMotion) {
      const v = $("careerVignette"); if (v) { v.classList.add("on"); setTimeout(() => v.classList.remove("on"), 950); }
    }
  }
  function impact(kind) { callImpact(kind); }
  function death() { impact("death"); }
  function fxHitStop() { return active("hitstop") ? 80 : 0; }
  function fxSlowMo() { return active("slowmo") ? 800 : 0; }

  /* ---------------- rendering ---------------- */
  function levelMarkup(info, extra) {
    const pct = info.xpToNext ? Math.max(0, Math.min(100, info.xpInto / info.xpToNext * 100)) : 100;
    return `<div class="ccTop"><span class="ccLv">Lv ${info.level} · ${esc(info.rank)}</span><span class="ccXp">${info.xpToNext ? `${nf(info.xpInto)} / ${nf(info.xpToNext)} XP` : "MAX"}</span></div>
      <div class="ccBar"><i style="width:${pct.toFixed(2)}%"></i></div>
      <div class="ccSub">${info.xpToNext ? `${nf(info.xpToNext - info.xpInto)} to ${info.level + 1}` : "Mythic — the top"}${extra ? ` · ${esc(extra)}` : ""}</div>`;
  }
  function renderMenu() {
    const el = $("careerMenu"); if (!el) return;
    const info = levelInfo(displayXp()), stats = displayStats();
    const extra = pending.length ? `${pending.length} run${pending.length === 1 ? "" : "s"} to sync` : lastError ? "saved on this device" : "";
    el.innerHTML = `<div class="careerCard">
      <div class="ccRing" style="--pct:${info.xpToNext ? Math.max(0, Math.min(100, info.xpInto / info.xpToNext * 100)) : 100}"><div class="ccRingIn"><b>${info.level}</b><span>${esc(info.rank)}</span></div></div>
      <div class="ccMain">${levelMarkup(info, extra)}<div class="ccStats">${nf(stats.runs)} run${stats.runs === 1 ? "" : "s"}${stats.bestLength ? ` · Best ${nf(stats.bestLength)}` : ""}${stats.kills ? ` · ${nf(stats.kills)} kills` : ""}</div></div>
    </div>`;
    postCareer();
  }
  function renderHud() {
    const el = $("careerHud"); if (!el) return;
    const xp = displayXp() + (run ? run.killXp : 0), info = levelInfo(xp);
    const pct = info.xpToNext ? Math.max(0, Math.min(100, info.xpInto / info.xpToNext * 100)) : 100;
    el.innerHTML = `<div class="chTop"><b>Lv ${info.level} · ${esc(info.rank)}</b>${run && run.killXp ? `<span>+${nf(run.killXp)} XP</span>` : ""}</div><div class="chBar"><i style="width:${pct.toFixed(2)}%"></i></div>`;
    postCareer();
  }
  function renderDeath() {
    if (!lastResult) return;
    const r = lastResult;
    const after = levelInfo(displayXp());
    const dc = r.input && r.input.deathCause;
    const cause = typeof dc === "number" ? dc : dc === "HEAD_ON" ? CAUSE.HEAD_ON : dc === "EDGE" ? CAUSE.EDGE : (lastDeath && lastDeath.cause != null ? lastDeath.cause : CAUSE.CUT);
    const killer = r.report.killerName || "The edge";
    const isEdge = !killer || killer === "The edge";
    const el = $("careerDeath");
    if ($("overTitle")) $("overTitle").textContent = CAUSE_NAME[cause] || "RUN OVER";
    if ($("by")) {
      const km = +((r.input && r.input.killerMass) || 0);
      $("by").innerHTML = isEdge ? "You hit the edge of the world" : `<b>${esc(killer)}</b> · ${tierName(r.input && r.input.killerTier)}${km ? ` · ${nf(km * 10)} length` : ""}`;
    }
    if (el) {
      const xp = r.server ? (+r.server.awardedXp || 0) : r.xp;
      const b = r.breakdown || {};
      const parts = xp > 0 ? [["Kills", b.kills], ["First blood", b.firstBlood], ["Place", b.placement], ["New best", b.newBest], ["Survival", b.survival], ["Length", b.milestones]].filter(([, v]) => v) : [];
      const barPct = after.xpToNext ? Math.max(0, Math.min(100, after.xpInto / after.xpToNext * 100)) : 100;
      el.innerHTML = `<div class="cdXp"><span>RUN XP</span><b>+${nf(xp)} XP</b></div>
        <div class="cdBar"><i style="width:${barPct.toFixed(2)}%"></i></div>
        <div class="cdLevel"><b>Lv ${after.level} · ${esc(after.rank)}</b><span>${after.xpToNext ? `${nf(after.xpInto)} / ${nf(after.xpToNext)} XP` : "MAX"}</span></div>
        ${parts.length ? `<div class="cdBreak">${parts.map(([k, v]) => `${esc(k)} ${nf(v)}`).join(" · ")}</div>` : ""}
        ${pending.length ? `<div class="cdPending">Saved on this device · ${pending.length} run${pending.length === 1 ? "" : "s"} to sync</div>` : ""}`;
    }
    const rev = $("revenge");
    if (rev) { const target = revengeTarget(); rev.hidden = !target; if (target) rev.textContent = `REVENGE ON ${target.toUpperCase()}`; }
    if ($("oBest")) { const b = r.afterStats && r.afterStats.bestLength; if (b != null) $("oBest").textContent = nf(b); }
  }
  function renderAll() { ensureUi(); renderMenu(); renderHud(); renderDeath(); postCareer(); }

  /* ---------------- settings ---------------- */
  function openSettings() {
    const adv = $("adv"); if (adv) adv.hidden = false;
    const btn = $("advBtn"); if (btn) btn.setAttribute("aria-expanded", "true");
    if (SETTINGS_ONLY) document.body.classList.add("careerSettingsOnly");
    setTimeout(() => { const el = $("careerSettings"); if (el) el.scrollIntoView({ block: "center" }); }, 60);
  }
  function renderSettings() {
    const el = $("careerSettings"); if (!el) return;
    el.innerHTML = `<div class="csTitle">CAREER CODE</div>
      <div class="csRow"><input id="csCode" class="csCode" readonly value="${esc(uuid)}" aria-label="Career code"><button id="csCopy" class="csBtn" type="button">Copy</button></div>
      <div class="csHint">Keep this code. Import it on another device to restore this career. Anyone with the code can use it.</div>
      <div class="csRow"><input id="csImport" class="csCode" placeholder="Paste a career code" autocomplete="off" spellcheck="false" aria-label="Paste a career code"><button id="csImportGo" class="csBtn" type="button">Import</button></div>
      <p id="csMsg" class="csMsg" role="status"></p>`;
    const copy = $("csCopy"), imp = $("csImportGo"), inp = $("csImport"), msg = $("csMsg");
    const say = (t, bad) => { if (msg) { msg.textContent = t || ""; msg.className = "csMsg" + (bad ? " bad" : ""); } };
    if (copy) copy.onclick = async () => {
      try { await navigator.clipboard.writeText(uuid); say("Career code copied."); }
      catch { const i = $("csCode"); if (i) { i.focus(); i.select(); try { document.execCommand("copy"); say("Career code copied."); } catch { say("Select the code and copy it.", true); } } }
    };
    if (imp && inp) imp.onclick = () => {
      const next = inp.value.trim();
      if (!validUuid(next)) { say("That is not a valid career code.", true); return; }
      if (next === uuid) { say("This is already your career."); return; }
      if ((pending.length || (run && run.kills.length)) && !confirm("Importing another career discards this device's unsent runs. Continue?")) return;
      importUuid(next); say("Career imported. Loading…");
    };
    if (inp) inp.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Enter") imp && imp.click(); });
  }
  function renderFeedback() {
    const el = $("feedback"); if (!el) return;
    const on = (k) => active(k);
    el.innerHTML = `<div class="csTitle">FEEDBACK</div>
      <label class="fbMaster"><input type="checkbox" id="fbReduce" ${fx.reduceMotion ? "checked" : ""}> <span>Reduce motion <small>turns off shake, flashes, hit-stop and slow-mo</small></span></label>
      <div class="fbGrid">
        <label class="fbToggle"><input type="checkbox" data-fx="shake" ${on("shake") ? "checked" : ""} ${fx.reduceMotion ? "disabled" : ""}> Screen shake</label>
        <label class="fbToggle"><input type="checkbox" data-fx="flash" ${on("flash") ? "checked" : ""} ${fx.reduceMotion ? "disabled" : ""}> Flashes</label>
        <label class="fbToggle"><input type="checkbox" data-fx="hitstop" ${on("hitstop") ? "checked" : ""} ${fx.reduceMotion ? "disabled" : ""}> Hit-stop</label>
        <label class="fbToggle"><input type="checkbox" data-fx="slowmo" ${on("slowmo") ? "checked" : ""} ${fx.reduceMotion ? "disabled" : ""}> Slow-mo</label>
        <label class="fbToggle"><input type="checkbox" data-fx="haptics" ${fx.haptics ? "checked" : ""}> Haptics</label>
      </div>
      <label class="fbVol">Effects volume <b>${Math.round(fx.effects * 100)}%</b><input type="range" min="0" max="100" step="5" data-vol="effects" value="${Math.round(fx.effects * 100)}"></label>
      <label class="fbVol">UI volume <b>${Math.round(fx.ui * 100)}%</b><input type="range" min="0" max="100" step="5" data-vol="ui" value="${Math.round(fx.ui * 100)}"></label>`;
    const reduce = $("fbReduce");
    if (reduce) reduce.onchange = () => { fx.reduceMotion = !!reduce.checked; saveFx(); renderFeedback(); };
    for (const cb of el.querySelectorAll("input[data-fx]")) cb.onchange = () => { fx[cb.dataset.fx] = !!cb.checked; saveFx(); renderFeedback(); };
    for (const r of el.querySelectorAll("input[data-vol]")) r.oninput = () => { fx[r.dataset.vol] = +r.value / 100; saveFx(); const b = r.parentElement && r.parentElement.querySelector("b"); if (b) b.textContent = Math.round(fx[r.dataset.vol] * 100) + "%"; };
  }
  async function importUuid(next) {
    const say = (t, bad) => { const m = $("csMsg"); if (m) { m.textContent = t || ""; m.className = "csMsg" + (bad ? " bad" : ""); } };
    try {
      const imported = await fetchImported(next);
      if (!imported) { say("Career not found. Check the code.", true); return false; }
      uuid = next; store.set(KEY.uuid, uuid); store.del(KEY.cache); store.del(KEY.queue);
      state = imported; pending = []; loaded = true; lastError = ""; lastResult = null; lastReport = null;
      lastShownLevel = levelInfo(state.xp).level;
      bridge({ t: "career-uuid", uuid }); renderAll(); openSettings(); say("Career imported.");
      return true;
    } catch {
      say("Could not load that career. Try again.", true); return false;
    }
  }

  /* ---------------- init / API ---------------- */
  function init(opts) {
    opts = opts || {}; hooks = opts; mode = opts.mode || (location.protocol === "http:" && !APP ? "online" : "offline");
    if (opts.sfx) { hooks.sfx = opts.sfx; applyVolumes(); }
    ensureUi(); renderSettings(); renderFeedback(); renderAll();
    if (SETTINGS_ONLY) openSettings();
    if (displayXp() > state.xp) maybeLevelUp(levelInfo(displayXp()).level, "menu");
    if (navigator.onLine) sync();
    addEventListener("online", () => sync());
    addEventListener("offline", () => { lastError = "Saved on this device · sync when online"; renderMenu(); });
    document.addEventListener("visibilitychange", () => { if (!document.hidden && pending.length) sync(); });
    setTimeout(function retry() { if (pending.length) sync(); setTimeout(retry, 30000); }, 30000);
    return api;
  }
  const api = {
    init, startRun, onKill, endRun, showLevelUp, setDanger, renderAll, renderMenu, renderHud, renderSettings,
    current: () => (run ? { id: run.id, startedAt: new Date(run.t0).toISOString(), mode: run.mode, kills: run.kills.length } : null),
    best, isRevenge, revengeTarget, openSettings, uuid: () => uuid, importUuid,
    display: () => ({ ...levelInfo(displayXp()), stats: displayStats(), pending: pending.length }),
    fx, haptic, sync,
    fxSlowMo, // the page uses this for its own frame timing
    config: CFG
  };
  window.Career = api;
})();
