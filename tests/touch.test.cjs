// node --test tests/touch.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSteering } = require('../src/steering.js');
const near = (v, expected) => assert.ok(Math.abs(v - expected) < 0.001, `${v} vs ${expected}`);

test('drag: first move immediate, no snap through the centre or on lift', () => {
  const s = createSteering();
  s.down(1, 100, 40, 100, 100, 0);
  near(s.angle, -Math.PI/2);
  s.move(1, 101, 100, 1);
  s.up(1); near(s.angle, -Math.PI/2);
});
for (const mode of ['drag', 'stick']) test(`${mode}: no boost finger takeover or stale moves`, () => {
  const s = createSteering(mode);
  s.down(0, 0, 0, 0, 0, 0); s.move(0, 0, 40, 1);
  s.down(1, 150, 40, 0, 0, 10);
  assert.equal(s.boost(50), false); assert.equal(s.boost(170), true);
  s.up(0); s.move(1, -100, 0, 190); s.move(0, 10, 0, 195);
  assert.equal(s.owner, null); assert.equal(s.boost(200), false); near(s.angle, Math.PI/2);
  s.down(2, 0, 0, 0, 0, 201); s.move(2, -35, 0, 205);
  near(Math.abs(s.angle), Math.PI); assert.equal(s.boost(400), false);
});
test('rim hold has hysteresis and is optional; reset kills pending boosts', () => {
  for (const rim of [true,false]) {
    const s = createSteering('stick', rim);
    s.down(1, 0, 0, 0, 0, 0); s.move(1, 54, 0, 0);
    assert.equal(s.boost(139), false); assert.equal(s.boost(141), rim);
    s.move(1, 49, 0, 150); assert.equal(s.boost(151), rim);
    s.move(1, 28, 0, 152); assert.equal(s.boost(153), false);
    s.move(1, 80, 0, 155); s.reset(); assert.equal(s.boost(500), false);
  }
});
test('filter follows short arc across π, snaps on a deliberate turn, converges at rest', () => {
  const s = createSteering('stick'); s.down(0,0,0,0,0,0);
  s.move(0,-36,1,1); s.move(0,-36,-1,9);
  assert.ok(Math.abs(s.sample(10))>3.1); near(s.sample(200), Math.atan2(-1,-36));
  s.move(0,0,-40,201); near(s.sample(201),-Math.PI/2);
});
test('same response at 60 and 120 Hz; direct mode bypasses filtering', () => {
  function turn(hz, response) {
    const s = createSteering('stick',true,response); s.down(1,0,0,0,0,0);
    s.move(1,32,0,0); s.move(1,32,2,1);
    for(let n=1;n<=hz/60;n++) s.sample(1+n*1000/hz);
    return s.angle;
  }
  near(turn(60,'smooth'),turn(120,'smooth'));
  near(turn(60,'direct'),Math.atan2(2,32)); assert.ok(turn(60,'smooth') < turn(60,'direct'));
});
