// One touch model for both clients. Only a new down can own steering.
function createSteering(mode = 'drag', rim = true, response = 'smooth') {
  const travel = 54;
  let x0, y0, target, last, rimAt, secondAt, active;
  const extra = new Set();
  const s = { mode, rim, response, angle: 0, owner: null, dx: 0, dy: 0,
    down(id, x, y, cx, cy, now) {
      if (s.owner !== null) {
        if (id !== s.owner) {
          if (!extra.size) secondAt = now;
          extra.add(id);
        }
        return;
      }
      s.owner = id;
      x0 = s.mode === 'stick' ? x : cx;
      y0 = s.mode === 'stick' ? y : cy;
      s.move(id, x, y, now);
    },
    move(id, x, y, now) {
      if (id !== s.owner) return;
      const dx = x - x0, dy = y - y0, d = Math.hypot(dx, dy);
      const scale = d > travel ? travel / d : 1;
      s.dx = dx * scale; s.dy = dy * scale;
      if (s.mode === 'stick' && s.rim) {
        if (d >= 51 && rimAt === null) rimAt = now;
        if (d < 44) rimAt = null;
      }
      if (d < (s.mode === 'stick' ? 7 : 12)) return;
      s.sample(now);
      target = Math.atan2(dy, dx);
      const delta = Math.atan2(Math.sin(target - s.angle), Math.cos(target - s.angle));
      // First intent and sharp turns are immediate. Only trim small thumb jitter.
      if (!active || s.response === 'direct' || Math.abs(delta) >= 0.22) s.angle = target;
      else s.angle += delta * 0.35;
      active = true; last = now;
    },
    sample(now) {
      if (active && now > last) {
        const delta = Math.atan2(Math.sin(target - s.angle), Math.cos(target - s.angle));
        s.angle += delta * -Math.expm1((last - now) / 15);
        last = now;
      }
      if (s.angle > Math.PI) s.angle -= 2 * Math.PI;
      if (s.angle < -Math.PI) s.angle += 2 * Math.PI;
      return s.angle;
    },
    boost(now) {
      return (rimAt !== null && now - rimAt >= 140) || (extra.size > 0 && now - secondAt >= 150);
    },
    up(id) {
      if (id === s.owner) s.reset();
      else extra.delete(id);
    },
    reset() {
      s.owner = null; active = false; rimAt = null; extra.clear(); s.dx = s.dy = 0;
    }
  };
  s.reset();
  return s;
}
// Keep touch delivery in the game loop: no per-move WebKit bridge calls.
function bindSteering(canvas, params, store, playing, currentAim, onInput) {
  const get = key => document.getElementById(key);
  const stick = get('stick'), knob = get('stickKnob');
  const pref = key => params.get(key) || store.get('exil.' + key);
  const pad = createSteering(pref('control') === 'stick' ? 'stick' : 'drag',
    pref('rim') !== '0', pref('response') === 'direct' ? 'direct' : 'smooth');
  let usingTouch = false;
  function reset() {
    pad.reset(); stick.classList.remove('on', 'boost');
  }
  function mode(value) {
    reset();
    pad.mode = value === 'stick' ? 'stick' : 'drag';
    store.set('exil.control', pad.mode);
    mark();
  }
  const controls = get('csw');
  function mark() {
    for (const b of controls.querySelectorAll('button')) b.setAttribute('aria-pressed', b.dataset.c === pad.mode);
  }
  for (const b of controls.querySelectorAll('button')) b.onclick = () => mode(b.dataset.c);
  mark();
  if (!matchMedia('(hover: none)').matches && !navigator.maxTouchPoints) controls.style.display = 'none';
  function handle(event) {
    if (!playing()) return;
    if (event.cancelable) event.preventDefault();
    const now = performance.now();
    let changed = false;
    for (const pt of event.changedTouches) {
      const {identifier: id, clientX: x, clientY: y} = pt;
      if (event.type === 'touchstart') {
        if (pad.owner === null) {
          pad.angle = currentAim(); usingTouch = true;
          if (pad.mode === 'stick') {
            stick.style.left = x + 'px'; stick.style.top = y + 'px';
            stick.classList.add('on');
          }
        }
        pad.down(id, x, y, innerWidth / 2, innerHeight / 2, now);
      } else if (event.type === 'touchmove') {
        if (id !== pad.owner) continue;
        pad.move(id, x, y, now);
      } else {
        if (pad.owner === null) continue;
        pad.up(id);
      }
      changed = true;
    }
    if (!changed) return;
    if (pad.owner === null) reset();
    else if (pad.mode === 'stick') knob.style.transform = `translate3d(${pad.dx}px,${pad.dy}px,0)`;
    onInput(now);
  }
  for (const type of ['touchstart','touchmove','touchend','touchcancel']) {
    canvas.addEventListener(type, handle, { passive: false });
  }
  return { mode, reset,
    mouse() { if (pad.owner === null) usingTouch = false; },
    aim(now, mx, my) { return usingTouch ? pad.sample(now) : Math.atan2(my - innerHeight / 2, mx - innerWidth / 2); },
    boost(now) {
      const active = pad.boost(now);
      if (pad.mode === 'stick' && pad.owner !== null) stick.classList.toggle('boost', active);
      return active;
    }
  };
}
/* Procedural sound: no audio files, so the single-file build stays one file. The
   context is created on the first gesture (browsers block sound before one). */
function createSfx(enabled = true) {
  let ctx = null, master = null, fxGain = null, uiGain = null, effectsVol = 1, uiVol = 1, boostOsc = null, boostGain = null, noiseBuf = null;
  const AC = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
  const ensure = () => {
    if (ctx || !AC) return ctx;
    try {
      ctx = new AC();
      master = ctx.createGain(); master.gain.value = 0.16; master.connect(ctx.destination);
      fxGain = ctx.createGain(); fxGain.gain.value = effectsVol; fxGain.connect(master);
      uiGain = ctx.createGain(); uiGain.gain.value = uiVol; uiGain.connect(master);
      noiseBuf = ctx.createBuffer(1, Math.max(1, Math.floor(ctx.sampleRate * 0.5)), ctx.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    } catch { ctx = null; }
    return ctx;
  };
  const live = () => enabled && !!ensure() && ctx.state === 'running';
  const resume = () => { ensure(); if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {}); };
  const tone = (f0, f1, dur, type, vol, delay = 0, bus = "fx") => {
    if (!live()) return;
    const t = ctx.currentTime + delay, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(bus === "ui" ? uiGain : fxGain); o.start(t); o.stop(t + dur + 0.02);
  };
  const noise = (dur, vol, cut, delay = 0) => {
    if (!live()) return;
    const t = ctx.currentTime + delay, s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    s.buffer = noiseBuf; f.type = 'lowpass'; f.frequency.value = cut;
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f).connect(g).connect(fxGain); s.start(t); s.stop(t + dur);
  };
  const stopBoost = () => { if (boostGain) boostGain.gain.setTargetAtTime(0, ctx.currentTime, 0.04); };
  const boost = (on) => {
    if (!ensure()) return;
    if (!boostOsc) {
      boostOsc = ctx.createOscillator(); boostGain = ctx.createGain();
      const f = ctx.createBiquadFilter();
      boostOsc.type = 'sawtooth'; boostOsc.frequency.value = 62;
      f.type = 'lowpass'; f.frequency.value = 380;
      boostGain.gain.value = 0;
      boostOsc.connect(f).connect(boostGain).connect(fxGain); boostOsc.start();
    }
    boostGain.gain.setTargetAtTime(on && live() ? 0.055 : 0, ctx.currentTime, 0.05);
  };
  return {
    resume,
    setEnabled(v) { enabled = !!v; if (!enabled) { stopBoost(); } else resume(); },
    setVolumes(v) {
      if (!v) return;
      effectsVol = Math.max(0, Math.min(1, +v.effects || 0));
      uiVol = Math.max(0, Math.min(1, +v.ui || 0));
      if (fxGain && ctx) fxGain.gain.setTargetAtTime(effectsVol, ctx.currentTime, 0.02);
      if (uiGain && ctx) uiGain.gain.setTargetAtTime(uiVol, ctx.currentTime, 0.02);
    },
    eat(v) { tone(520 + 420 * v, 900 + 520 * v, 0.06, 'triangle', 0.16 + 0.18 * v); },
    kill() { tone(520, 170, 0.18, 'sawtooth', 0.42); tone(780, 240, 0.22, 'square', 0.2, 0.03); noise(0.2, 0.32, 900); },
    death() { tone(180, 48, 0.5, 'sawtooth', 0.4); noise(0.45, 0.3, 500); },
    tier() { [392, 523, 659].forEach((f, i) => tone(f, f, 0.11, 'triangle', 0.26, i * 0.085, 'ui')); },
    click() { tone(340, 260, 0.04, 'square', 0.1, 0, 'ui'); },
    boost
  };
}

if (typeof module !== 'undefined') module.exports = { createSteering, createSfx };
