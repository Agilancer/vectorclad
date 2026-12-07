// Do the held guns point at what they fire at? Runs frames in the live game with a gun in each hand, fires both at
// the crosshair looking level, up and down, and measures, for each hand, the angle between the barrel and the line
// from its muzzle to the aim point. Also checks the ready pose in the air and in a dash (the guns stay forward,
// not swept back), and that a target inside the guns' reach (a wall in the mech's face) leaves them on the crosshair
// line instead of folding the arms up, and takes chase-camera and side shots with each barrel drawn out as a line.
// Usage: node tools/tests/aim.js [frame ...]   (server: python -m http.server 8251 --directory <repo>)
//   MAX_DEG=4 is the largest barrel error allowed while aiming. SHOTS=0 skips the pictures. CHASE=vanguard,auric,cobalt
//   are the frames also fired at the real crosshair (standing, dashing forward and sideways, in the air) with the barrels
//   drawn in the game view, and every round's spawn point checked against its muzzle as that frame draws it. Mid-burst
//   the crosshair ray is stopped 2 units in front of the frame for 0.1 s, so the near-hit stand-in (ARM_NEAR) is fired
//   through. Barrels are measured against the point the arms were given: the crosshair's hit, or that stand-in.
//   HEAVY=auric,viridian,alabaster are the frames also fired at it with the big guns: a bazooka in the right hand and a
//   mega beam in the left (its beam holds the kick up for 1.4 s), checked on the rocket's frame and through the beam.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:8251';
const OUT = path.join(__dirname, 'out', 'aim');
const ARGS = (process.env.CHROMIUM_ARGS ?? (process.platform === 'win32' ? '--use-angle=d3d11 --enable-gpu --ignore-gpu-blocklist' : '')).split(' ').filter(Boolean);
const IDS = process.argv.slice(2).length ? process.argv.slice(2) : ['vanguard', 'obsidian', 'pontifex', 'amethyst', 'auric', 'viridian', 'indigo', 'azurite', 'alabaster', 'cobalt', 'eclipse'];
const MAX_DEG = +(process.env.MAX_DEG || 4);
const SHOTS = process.env.SHOTS !== '0';
const CHASE = (process.env.CHASE || 'vanguard,auric,cobalt').split(',');
const HEAVY = (process.env.HEAVY || 'auric,viridian,alabaster').split(',');
fs.mkdirSync(OUT, { recursive: true });

// Barrel error per hand: degrees between the barrel's axis and the line from its muzzle to the aim point
const MEASURE = () => {
  const G = window.__mech, W = G.weapons, aim = window.__aim, m = G.mech;
  const V3 = m.root.position.constructor, Q = m.root.quaternion.constructor;
  m.root.updateMatrixWorld(true);
  return ['rightHand', 'leftHand'].map((id, i) => {
    const s = W.slots[id];
    if (!s || !s.model.muzzles.length) return null;
    const muz = s.model.muzzles[0], p = muz.getWorldPosition(new V3());
    const fwd = new V3(0, 0, 1).applyQuaternion(muz.getWorldQuaternion(new Q()));
    const want = aim.point.clone().sub(p).normalize();
    return { hand: id, w: +m.w.aim[i].toFixed(2), deg: +(Math.acos(Math.min(1, fwd.dot(want))) * 180 / Math.PI).toFixed(2), dist: +aim.point.distanceTo(p).toFixed(1) };
  });
};

// A target inside the gun's own reach (a wall in the mech's face): each barrel's angle off the crosshair line, and
// how far it points up, in degrees. The arms should hold down the crosshair line, not fold up over the shoulder.
const WALL = () => {
  const G = window.__mech, W = G.weapons, aim = window.__aim, m = G.mech;
  const V3 = m.root.position.constructor, Q = m.root.quaternion.constructor;
  m.root.updateMatrixWorld(true);
  return ['rightHand', 'leftHand'].map((id, i) => {
    const s = W.slots[id];
    if (!s || !s.model.muzzles.length) return null;
    const fwd = new V3(0, 0, 1).applyQuaternion(s.model.muzzles[0].getWorldQuaternion(new Q()));
    const deg = (x) => +(x * 180 / Math.PI).toFixed(1);
    return { hand: id, w: +m.w.aim[i].toFixed(2), off: deg(Math.acos(Math.min(1, fwd.dot(aim.dir)))), up: deg(Math.asin(fwd.y) - Math.asin(aim.dir.y)) };
  });
};

// Forward reach of each gun in the body's frame while flying: how far ahead of the shoulder the muzzle sits,
// and how far the barrel points forward (1 = straight ahead, -1 = straight back)
const READY = () => {
  const G = window.__mech, W = G.weapons, m = G.mech;
  const V3 = m.root.position.constructor, Q = m.root.quaternion.constructor;
  m.root.updateMatrixWorld(true);
  const fwdBody = new V3(0, 0, 1).applyQuaternion(m.root.getWorldQuaternion(new Q()));
  return ['rightHand', 'leftHand'].map((id, i) => {
    const s = W.slots[id];
    if (!s || !s.model.muzzles.length) return null;
    const muz = s.model.muzzles[0], p = muz.getWorldPosition(new V3());
    const sh = m.arms[i].sh.getWorldPosition(new V3());
    const fwd = new V3(0, 0, 1).applyQuaternion(muz.getWorldQuaternion(new Q()));
    return { hand: id, ahead: +p.sub(sh).dot(fwdBody).toFixed(2), point: +fwd.dot(fwdBody).toFixed(2) };
  });
};

// A side view (or any view) of the mech with each barrel drawn out and the aim point marked, as a PNG data URL
const SIDE = ([yaw, dist, h]) => {
  const G = window.__mech, m = G.mech, THREE_ = window.__THREE, aim = window.__aim;
  const V3 = m.root.position.constructor;
  const scene = G.scene, renderer = G.renderer;
  const c = m.root.position.clone().add(new V3(0, 5.5, 0));
  const yawW = m.root.rotation.y + yaw;
  const cam = new THREE_.PerspectiveCamera(40, renderer.domElement.width / renderer.domElement.height, 0.5, 2000);
  cam.position.set(c.x + Math.sin(yawW) * dist, c.y + h, c.z + Math.cos(yawW) * dist);
  cam.lookAt(c);
  const extra = new THREE_.Group();
  for (const id of ['rightHand', 'leftHand']) {
    const s = G.weapons.slots[id];
    if (!s || !s.model.muzzles.length) continue;
    const muz = s.model.muzzles[0], p = muz.getWorldPosition(new V3());
    const fwd = new V3(0, 0, 1).applyQuaternion(muz.getWorldQuaternion(new THREE_.Quaternion()));
    const g = new THREE_.BufferGeometry().setFromPoints([p, p.clone().addScaledVector(fwd, 80)]);
    extra.add(new THREE_.Line(g, new THREE_.LineBasicMaterial({ color: id === 'rightHand' ? 0xff2020 : 0x20a0ff, depthTest: false })));
    const g2 = new THREE_.BufferGeometry().setFromPoints([p, aim.point.clone()]);
    extra.add(new THREE_.Line(g2, new THREE_.LineBasicMaterial({ color: 0x30ff60, depthTest: false, transparent: true, opacity: 0.6 })));
  }
  extra.traverse((o) => { o.renderOrder = 999; o.frustumCulled = false; });
  scene.add(extra);
  renderer.render(scene, cam);
  const url = renderer.domElement.toDataURL('image/png');
  scene.remove(extra);
  return url;
};

const save = (url, file) => fs.writeFileSync(file, Buffer.from(url.split(',')[1], 'base64'));

(async () => {
  const browser = await chromium.launch({ args: ARGS });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  let failed = false;
  const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failed = true; };
  const wait = (s) => page.waitForTimeout(s * 1000);

  await page.goto(BASE + '/index.html');
  await page.waitForFunction(() => !document.querySelector('#boot') || !document.querySelector('#boot-start').hidden, null, { timeout: 120000 });
  if (await page.$('#boot-start:not([hidden])')) await page.click('#boot-start');
  await page.waitForSelector('#title-start', { timeout: 60000 });
  await page.click('#title-start');
  await page.waitForFunction(() => window.__mech && window.__mech.mode === 'intro', null, { timeout: 180000 }).catch((e) => { console.log(errors.join('\n')); throw e; });
  await page.evaluate(async () => {
    window.__THREE = await import('/js/three.js');
    const G = window.__mech, W = G.weapons, up = W.update, world = G.world, ray = world.raycast;
    // Keep a hand on the aim object the game hands the weapons each frame
    W.update = function (dt, c, aim, cam) { window.__aim = aim; return up.call(this, dt, c, aim, cam); };
    // Where each round, rocket and beam leaves from, against its muzzle as drawn on that frame (checked in fx.update,
    // after the pose and the weapons, just before the frame renders): into __spawn while it is set
    const muzzleRay = W.muzzleRay;
    window.__spawnPending = [];
    W.muzzleRay = function (s, a, spread) {
      const r = muzzleRay.call(this, s, a, spread);
      if (window.__spawn) window.__spawnPending.push({ muz: s.model.muzzles[(s.muzzleIdx - 1) % s.model.muzzles.length], pos: r.pos.clone(), kind: s.def.kind });
      return r;
    };
    const fxUp = W.fx.update;
    W.fx.update = function (dt) {
      if (window.__spawn) for (const q of window.__spawnPending) window.__spawn.push({ kind: q.kind, d: q.muz.getWorldPosition(q.pos.clone()).distanceTo(q.pos) });
      window.__spawnPending = [];
      return fxUp.call(this, dt);
    };
    // The crosshair ray (the only 700-unit cast) lands on a fixed test target while one is set
    world.raycast = function (o, d, max, opts) {
      if (window.__target && max === 700) return { point: window.__target.clone(), normal: d.clone().negate() };
      return ray.call(this, o, d, max, opts);
    };
    const T = window.__THREE;
    window.__marker = new T.Mesh(new T.SphereGeometry(0.7, 16, 12), new T.MeshBasicMaterial({ color: 0x30ff60, toneMapped: false }));
    window.__marker.visible = false;
    G.scene.add(window.__marker);
    // Each barrel drawn out as a line (red: right hand, blue: left), shown in the game's own view while __showLines
    window.__lines = [0xff2020, 0x20a0ff].map((color) => {
      const g = new T.BufferGeometry().setFromPoints([new T.Vector3(), new T.Vector3(0, 0, 1)]);
      const l = new T.Line(g, new T.LineBasicMaterial({ color, depthTest: false, toneMapped: false }));
      l.renderOrder = 999; l.frustumCulled = false; l.visible = false;
      G.scene.add(l);
      return l;
    });
  });
  // Watch every frame after the arms are finished (aim solve and recoil): each barrel's angle off the line from its
  // muzzle to the point the arms were given, into __rec while it is set, and the barrel lines moved onto the guns. That
  // point is the crosshair's hit, or, when the hit is nearer than ARM_NEAR (js/main.js), the point ARM_NEAR down the
  // crosshair line that stands in for it (near: true)
  const HOOK = () => {
    const G = window.__mech, m = G.mech, W = G.weapons, T = window.__THREE;
    if (m.__hooked) return;
    m.__hooked = true;
    const fin = m.finishArms;
    m.finishArms = function (dt, st) {
      const res = fin.call(this, dt, st);
      const aim = window.__aim;
      ['rightHand', 'leftHand'].forEach((id, i) => {
        const s = W.slots[id], L = window.__lines[i];
        L.visible = !!(window.__showLines && s && s.model.muzzles.length);
        if (!aim || !s || !s.model.muzzles.length) return;
        const muz = s.model.muzzles[0], p = muz.getWorldPosition(new T.Vector3());
        const fwd = new T.Vector3(0, 0, 1).applyQuaternion(muz.getWorldQuaternion(new T.Quaternion()));
        const at = st.aimPoint || aim.point, near = at.distanceToSquared(aim.point) > 1e-6;
        const deg = Math.acos(Math.min(1, fwd.dot(at.clone().sub(p).normalize()))) * 180 / Math.PI;
        if (window.__rec) window.__rec.push({ i, deg, r: this.w.recoil[i], a: this.w.aim[i], near });
        const e = p.clone().addScaledVector(fwd, 400), a = L.geometry.attributes.position;
        a.setXYZ(0, p.x, p.y, p.z); a.setXYZ(1, e.x, e.y, e.z); a.needsUpdate = true;
      });
      // Each back pylon's blade (hinge to tip) as degrees off the vertical, into __pyl while it is set
      if (window.__pyl && this.pylons && this.pylons.length) {
        window.__pyl.push(this.pylons.map((Y) => {
          if (!Y.tip) {
            const me = Y.g.children.find((c) => c.isMesh), pos = me.geometry.attributes.position;
            let top = 0;
            for (let k = 1; k < pos.count; k++) if (pos.getY(k) > pos.getY(top)) top = k;
            Y.tip = new T.Vector3().fromBufferAttribute(pos, top).multiply(me.scale);
          }
          const d = Y.tip.clone().applyQuaternion(Y.g.getWorldQuaternion(new T.Quaternion())).normalize();
          return Math.acos(Math.max(-1, Math.min(1, d.y))) * 180 / Math.PI;
        }));
      }
      return res;
    };
  };
  // A burst's record, per hand: the worst barrel error on the frames a shot went off (its recoil jumped), and over
  // every frame from the first shot on, and how many of those frames had a near hit in place of the crosshair's
  const burst = (rec) => [0, 1].map((i) => {
    let prev = 0, shots = 0, shot = 0, all = 0, near = 0, on = false;
    for (const f of rec.filter((f) => f.i === i)) {
      if (f.r > prev + 0.05) { shots++; shot = Math.max(shot, f.deg); on = true; }
      if (on) { all = Math.max(all, f.deg); near += f.near ? 1 : 0; }
      prev = f.r;
    }
    return { shots, shot: +shot.toFixed(2), all: +all.toFixed(2), near };
  });
  // Every round, rocket and beam frame leaves within SPAWN_LIMIT of its muzzle as drawn that frame
  const SPAWN_LIMIT = 0.1;
  const spawned = (how, list) => {
    for (const kind of [...new Set(list.map((q) => q.kind))]) {
      const ds = list.filter((q) => q.kind === kind).map((q) => q.d), worst = Math.max(...ds);
      check(worst <= SPAWN_LIMIT, `crosshair ${how}: ${ds.length} ${kind} spawns, at most ${worst.toFixed(3)} from the muzzle as drawn`);
    }
  };
  const FIRE_LIMIT = [4, 2];   // the beam rifle's kick may show, up to 4 degrees on the shot; the machine gun holds the line
  await page.evaluate(() => { window.__mech.startPlay(); if (window.__mech.dismissBrief) window.__mech.dismissBrief(); });
  await page.waitForFunction(() => window.__mech.mode === 'play', null, { timeout: 60000 }).catch(() => {});
  await wait(2.5);
  // Home: the open plaza the frame starts on, facing the way it starts
  await page.evaluate(() => { const P = window.__mech.P; window.__home = { pos: P.pos.clone(), yaw: P.yaw }; });
  const HOME = () => {
    const G = window.__mech, P = G.P, h = window.__home;
    P.pos.copy(h.pos); P.vel.set(0, 0, 0); P.yaw = P.bodyYaw = h.yaw; P.pitch = 0.05;
    G.mech.resetFeet();
  };
  // A target given in the frame's own axes (x to its left, z ahead) from the home spot
  const TARGET = ([x, y, z]) => {
    const h = window.__home, c = Math.cos(h.yaw), s = Math.sin(h.yaw);
    const p = h.pos.clone();
    p.x += x * c + z * s; p.y += y; p.z += -x * s + z * c;
    window.__target = p;
    window.__marker.position.copy(p); window.__marker.visible = true;
  };
  const CLEAR = () => { window.__target = null; window.__marker.visible = false; };

  const GUNS = { slots: { rightHand: ['beamRifle', 'gunmetal'], leftHand: ['machineGun', 'gunmetal'], shoulderL: ['missilePod', 'gunmetal'], shoulderR: ['microPod', 'gunmetal'], legL: ['missilePod', 'gunmetal'], legR: ['missilePod', 'gunmetal'] } };
  const HEAVY_GUNS = { slots: { ...GUNS.slots, rightHand: ['bazooka', 'gunmetal'], leftHand: ['beamCannon', 'gunmetal'] } };
  const CASES = [['level', [0, 6.5, 45]], ['high', [-5, 30, 28]], ['low', [2, 0, 16]], ['wide', [-26, 8, 32]], ['near', [1, 7, 9]]];
  const worst = {};
  for (const id of IDS) {
    console.log(id);
    await page.evaluate((id) => window.__mech.setFrame(id), id);
    await page.waitForFunction((id) => ({ heavy: 'obsidian' }[window.__mech.mech.frameId] || window.__mech.mech.frameId || 'vanguard') === id, id, { timeout: 30000 });
    await page.evaluate((g) => window.__mech.weapons.equip(g), GUNS);
    await page.evaluate(HOOK);
    await page.evaluate(HOME);
    await wait(1.2);
    worst[id] = 0;
    for (const [name, at] of CASES) {
      await page.evaluate(HOME);
      await page.evaluate(TARGET, at);
      // Full magazines, so neither hand drops to reload mid-case
      await page.evaluate(() => { for (const s of Object.values(window.__mech.weapons.slots)) if (s.def.ammo) { s.ammo = s.def.ammo; s.reloadT = 0; } });
      await page.evaluate(() => { window.__rec = []; });
      await page.mouse.down({ button: 'left' });
      await page.mouse.down({ button: 'right' });
      await wait(0.8);
      await page.mouse.up({ button: 'left' });
      await page.mouse.up({ button: 'right' });
      // While firing: every frame, the shots' own frames included
      const rec0 = await page.evaluate(() => { const r = window.__rec; window.__rec = null; return r; });
      if (process.env.DUMP === name) console.log(rec0.filter((f) => f.i === 0).map((f) => `${f.deg.toFixed(1)}/${f.r.toFixed(2)}/${f.a.toFixed(2)}`).join(' '));
      const fired = burst(rec0);
      fired.forEach((b, i) => {
        check(b.shots > 0 && b.shot <= FIRE_LIMIT[i] && (i === 0 || b.all <= FIRE_LIMIT[i]), `${name} firing: ${i ? 'leftHand' : 'rightHand'} ${b.shots} shots, barrel at most ${b.shot}° off on a shot's frame, ${b.all}° through the burst`);
      });
      // ...and once the triggers are released: the arms stay up on the aim for a while
      await wait(0.45);
      const m = await page.evaluate(MEASURE);
      for (const h of m.filter(Boolean)) {
        worst[id] = Math.max(worst[id], h.deg);
        check(h.w > 0.8 && h.deg < MAX_DEG, `${name}: ${h.hand} barrel ${h.deg}° off the aim point ${h.dist} away (aim weight ${h.w})`);
      }
      if (SHOTS && name !== 'near') {
        // ...and pictured firing
        await page.mouse.down({ button: 'left' });
        await page.mouse.down({ button: 'right' });
        await wait(0.35);
        await page.screenshot({ path: path.join(OUT, `${id}_${name}_chase.png`) });
        await page.evaluate(() => { window.__mech.skipRender = true; });
        save(await page.evaluate(SIDE, [Math.PI / 2 + 0.35, 30, 3]), path.join(OUT, `${id}_${name}_side.png`));
        await page.evaluate(() => { window.__mech.skipRender = false; });
        await page.mouse.up({ button: 'left' });
        await page.mouse.up({ button: 'right' });
      }
      await page.evaluate(CLEAR);
      await wait(1.6);
    }
    // Flying with the triggers off: the guns stay forward, ready to fire
    // A wall in its face: the target 2.6 ahead, inside the guns' reach
    await page.evaluate(HOME);
    await page.evaluate(TARGET, [0.6, 6.8, 2.6]);
    await page.mouse.down({ button: 'left' });
    await page.mouse.down({ button: 'right' });
    await wait(0.8);
    await page.mouse.up({ button: 'left' });
    await page.mouse.up({ button: 'right' });
    await wait(0.45);
    for (const h of (await page.evaluate(WALL)).filter(Boolean)) {
      check(h.off < 25 && Math.abs(h.up) < 20, `wall: ${h.hand} barrel ${h.off}° off the crosshair line, ${h.up}° up from it (aim weight ${h.w})`);
    }
    if (SHOTS) await page.screenshot({ path: path.join(OUT, `${id}_wall_chase.png`) });
    await page.evaluate(CLEAR);
    await wait(1.6);
    await page.evaluate(HOME);
    await page.keyboard.down('KeyW');
    await page.keyboard.down('ShiftLeft');
    await wait(0.5);
    const dash = await page.evaluate(READY);
    if (SHOTS) {
      await page.screenshot({ path: path.join(OUT, `${id}_dash_chase.png`) });
      await page.evaluate(() => { window.__mech.skipRender = true; });
      save(await page.evaluate(SIDE, [Math.PI / 2 + 0.3, 26, 2]), path.join(OUT, `${id}_dash_side.png`));
      await page.evaluate(() => { window.__mech.skipRender = false; });
    }
    await page.keyboard.up('ShiftLeft');
    await page.keyboard.up('KeyW');
    await wait(1.2);
    await page.evaluate(HOME);
    await page.keyboard.down('Space');
    await wait(0.9);
    const air = await page.evaluate(READY);
    if (SHOTS) {
      await page.evaluate(() => { window.__mech.skipRender = true; });
      save(await page.evaluate(SIDE, [Math.PI / 2 + 0.3, 26, 2]), path.join(OUT, `${id}_air_side.png`));
      save(await page.evaluate(SIDE, [Math.PI - 0.6, 24, 3]), path.join(OUT, `${id}_air_rear.png`));
      await page.evaluate(() => { window.__mech.skipRender = false; });
    }
    await page.keyboard.up('Space');
    for (const [name, r] of [['dash', dash], ['air', air]]) {
      for (const h of r.filter(Boolean)) check(h.point > 0.3, `${name}: ${h.hand} held forward (barrel ${h.point} ahead, muzzle ${h.ahead} in front of the shoulder)`);
    }
    await wait(2.5);
    // At the real crosshair, from the player's own camera: firing standing, dashing and in the air, with the barrels
    // drawn out. Both lines should run through the crosshair.
    if (CHASE.includes(id)) {
      await page.evaluate(() => { window.__showLines = true; });
      for (const how of ['stand', 'dash', 'strafe', 'air']) {
        await page.evaluate(HOME);
        await page.evaluate(() => { for (const s of Object.values(window.__mech.weapons.slots)) if (s.def.ammo) { s.ammo = s.def.ammo; s.reloadT = 0; } });
        const keys = { stand: [], dash: ['KeyW', 'ShiftLeft'], strafe: ['KeyD', 'ShiftLeft'], air: ['Space'] }[how];
        await page.evaluate(() => { window.__pyl = []; });   // from the dash's first frame, kick and all
        for (const k of keys) await page.keyboard.down(k);
        await wait(how === 'air' ? 0.45 : 0.2);
        await page.evaluate(() => { window.__rec = []; window.__spawn = []; });
        await page.mouse.down({ button: 'left' });
        await page.mouse.down({ button: 'right' });
        // Mid-burst, something crosses the crosshair just in front of the frame for 0.1 s (debris, a passing unit): the
        // crosshair ray (cast from the frame's depth) stops on it 2 units out, and the arms take the point ARM_NEAR down
        // the crosshair line instead
        await wait(0.3);
        await page.evaluate(() => {
          const G = window.__mech, c = G.camera, T = window.__THREE, d = c.getWorldDirection(new T.Vector3());
          const depth = G.P.pos.clone().setY(G.P.pos.y + 6.2).sub(c.position).dot(d);
          window.__target = c.position.clone().addScaledVector(d, Math.max(0, depth) + 2);
        });
        await wait(0.1);
        await page.evaluate(() => { window.__target = null; });
        await wait(0.2);
        await page.screenshot({ path: path.join(OUT, `${id}_crosshair_${how}.png`) });
        spawned(how, await page.evaluate(() => { const r = window.__spawn; window.__spawn = null; return r; }));
        // The pylons in a dash: spread out like wings, at least 50 degrees off the vertical, never an upright V
        const pyl = await page.evaluate(() => { const r = window.__pyl; window.__pyl = null; return r; });
        if (pyl.length) {
          const lo = Math.min(...pyl.flat()), hi = Math.max(...pyl.flat());
          check(how !== 'dash' && how !== 'strafe' || lo >= 50, `crosshair ${how}: pylon blades ${lo.toFixed(1)}° to ${hi.toFixed(1)}° off the vertical`);
        }
        await page.mouse.up({ button: 'left' });
        await page.mouse.up({ button: 'right' });
        for (const k of keys) await page.keyboard.up(k);
        const fired = burst(await page.evaluate(() => { const r = window.__rec; window.__rec = null; return r; }));
        fired.forEach((b, i) => check(b.shots > 0 && b.near > 0 && b.shot <= FIRE_LIMIT[i] && (i === 0 || b.all <= FIRE_LIMIT[i]), `crosshair ${how}: ${i ? 'leftHand' : 'rightHand'} ${b.shots} shots, barrel at most ${b.shot}° off on a shot's frame, ${b.all}° through the burst (${b.near} frames on a near hit)`));
        await wait(2);
      }
      await page.evaluate(() => { window.__showLines = false; });
    }
    // The big guns at the real crosshair, standing: the bazooka's kick on its rocket's frame, and the mega beam's
    // through the whole beam (pictured mid-beam, just after the second rocket)
    if (HEAVY.includes(id)) {
      await page.evaluate((g) => window.__mech.weapons.equip(g), HEAVY_GUNS);
      await page.evaluate(() => { window.__showLines = true; });
      await page.evaluate(HOME);
      await page.evaluate(() => { for (const s of Object.values(window.__mech.weapons.slots)) if (s.def.ammo) { s.ammo = s.def.ammo; s.reloadT = 0; } });
      await wait(1);
      await page.evaluate(() => { window.__rec = []; window.__spawn = []; });
      await page.mouse.down({ button: 'left' });
      await page.mouse.down({ button: 'right' });
      await wait(1.05);
      await page.screenshot({ path: path.join(OUT, `${id}_crosshair_heavy.png`) });
      await wait(1.2);
      spawned('heavy', await page.evaluate(() => { const r = window.__spawn; window.__spawn = null; return r; }));
      await page.mouse.up({ button: 'left' });
      await page.mouse.up({ button: 'right' });
      const fired = burst(await page.evaluate(() => { const r = window.__rec; window.__rec = null; return r; }));
      fired.forEach((b, i) => check(b.shots > 0 && (i ? b.all : b.shot) <= FIRE_LIMIT[i], `crosshair heavy: ${i ? 'leftHand mega beam' : 'rightHand bazooka'} ${b.shots} kicks, barrel at most ${b.shot}° off on a kick's frame, ${b.all}° through the burst`));
      await page.evaluate(() => { window.__showLines = false; });
      await wait(2);
    }
  }
  console.log('worst barrel error (deg):', JSON.stringify(worst));
  check(!errors.length, `no page errors${errors.length ? ':\n' + [...new Set(errors)].join('\n') : ''}`);
  await browser.close();
  console.log(failed ? 'FAILED' : 'all ok');
  process.exit(failed ? 1 : 0);
})();
