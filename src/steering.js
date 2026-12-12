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
if (typeof module !== 'undefined') module.exports = { createSteering };
