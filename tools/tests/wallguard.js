// Do the guns stay out of the walls? Runs frames in the live game against a long flat facade near the start and fires
// the right gun for half a second in each spot:
//   nose:   walked into the wall nose first, 1.55 off it (the collision radius is 1.5) and turned 36 degrees off its
//           normal (where tools/tests/tripo.js happened to fire Indigo, Azurite and Cobalt). The right arm must swing
//           (Mech.guardArms), the hand, the middle of the gun and the muzzle must be out of the wall (seen from the
//           frame's centreline at shoulder height, as the guard sees them), the gun must show in the chase view with the
//           rest of the frame hidden (only the wall can hide it then), and every round must start in the open and hit
//           the wall within 3 (point-blank: Weapons.muzzleRay).
//   right:  the wall on the frame's right (the camera's side), facing along it, 1.55 off it (a heavy frame's shoulder is
//           in the wall there) and 2.2. The gun must be out of the wall and the rounds must start in the open.
//   along:  walking forward along a wall on the right, 2.2 off it, firing. The gun is clear of it: no arm may swing
//           (up or in) by more than 0.1 rad, the swing must never turn back (no bobbing), and every round must leave
//           from the muzzle as drawn (within 0.1).
//   open:   facing away from the wall, 40 off it. No arm may swing, and the rounds leave from the muzzle.
// The facade is kept whole (no holes blown in it) through the test.
// Usage: node tools/tests/wallguard.js [frame ...]   (server: python -m http.server 8251 --directory <repo>)
//   SHOTS=0 skips the pictures (tools/tests/out/wallguard).
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:8251';
const OUT = path.join(__dirname, 'out', 'wallguard');
const ARGS = (process.env.CHROMIUM_ARGS ?? (process.platform === 'win32' ? '--use-angle=d3d11 --enable-gpu --ignore-gpu-blocklist' : '')).split(' ').filter(Boolean);
const IDS = process.argv.slice(2).length ? process.argv.slice(2) : ['vanguard', 'auric', 'viridian', 'indigo', 'azurite', 'alabaster', 'cobalt', 'eclipse'];
const SHOTS = process.env.SHOTS !== '0';
fs.mkdirSync(OUT, { recursive: true });

// A long flat facade near the start: level rays at four heights hit within 0.3 of each other, and it runs on at least
// 20 either way. Also the instruments: rounds as they spawn, the arms' swing and the gun's clearance on every frame.
const INSTALL = () => {
  const G = window.__mech, home = G.P.pos.clone(), V3 = home.constructor;
  let best = null;
  for (let k = 0; k < 144; k++) {
    const a = (k / 144) * Math.PI * 2, d = new V3(Math.sin(a), 0, Math.cos(a));
    const hits = [4, 8, 12, 16].map((y) => G.world.raycast(home.clone().setY(home.y + y), d, 120, { targets: false }));
    if (hits.some((x) => !x)) continue;
    const ds = hits.map((x) => x.dist);
    if (Math.max(...ds) - Math.min(...ds) > 0.3 || Math.abs(hits[1].normal.y) > 0.1) continue;
    const n = hits[1].normal.clone().setY(0).normalize(), t = new V3(-n.z, 0, n.x);
    let ok = true;
    for (const s of [-20, -10, 10, 20]) {
      const o = hits[1].point.clone().addScaledVector(n, 3).addScaledVector(t, s);
      const h = G.world.raycast(o, n.clone().negate(), 6, { targets: false });
      if (!h || Math.abs(h.dist - 3) > 0.4) ok = false;
    }
    if (ok && (!best || hits[1].dist < best.dist)) best = { dist: hits[1].dist, p: hits[1].point.clone(), n, t };
  }
  window.__wall = best;
  window.__home = home;
  // The facade stays whole, so every round meets the same wall (a bolt blows a hole 2.2 across, which the gun then
  // drops into)
  const D = G.world.destruct;
  if (D) for (const k of ['bullet', 'blast', 'beam']) D[k] = () => {};

  // Rounds: where each starts, which way it goes, and how far from the right gun's muzzle as drawn
  const W = G.weapons;
  window.__rounds = [];
  for (const k of ['spawnBolt', 'spawnTracer', 'spawnRocket']) {
    const f = W[k].bind(W);
    W[k] = (pos, dir, ...a) => {
      const s = W.slots.rightHand, muz = s && s.model.muzzles.map((m) => m.getWorldPosition(new V3()).distanceTo(pos));
      window.__rounds.push({ pos: pos.clone(), dir: dir.clone(), from: G.P.pos.clone().setY(pos.y), muz: muz ? Math.min(...muz) : Infinity });
      return f(pos, dir, ...a);
    };
  }
  // Every frame after the game's: each arm's swing (up and in), the right arm's swing per frame, and how far into a wall
  // the right hand, the middle of its gun and its muzzle are, seen from the centreline at shoulder height
  window.__track = { raise: [0, 0], tuck: [0, 0], into: 0, n: 0, series: [] };
  const into = (o, p) => {
    const v = p.clone().sub(o), len = v.length();
    if (len < 1e-3) return 0;
    const h = G.world.raycast(o, v.divideScalar(len), len, { targets: false, bodies: false });
    return h ? len - h.dist : 0;
  };
  const loop = () => {
    requestAnimationFrame(loop);
    const T = window.__track, m = G.mech, A = m.arms[0], gun = A.mount.children[0];
    if (!T.on || !gun) return;
    for (let i = 0; i < 2; i++) {
      T.raise[i] = Math.max(T.raise[i], m.w.raise[i]);
      T.tuck[i] = Math.max(T.tuck[i], m.w.tuck[i]);
    }
    T.series.push(m.w.raise[0] + m.w.tuck[0]);
    const s = A.sh.getWorldPosition(new V3()), c = new V3().setFromMatrixPosition(m.root.matrixWorld).setY(s.y);
    const h = A.hand.getWorldPosition(new V3()), mz = (gun.userData.muzzle || A.mount).getWorldPosition(new V3());
    T.into = Math.max(T.into, into(c, h) + into(c, h.clone().add(mz).multiplyScalar(0.5)) + into(c, mz));
    T.n++;
  };
  requestAnimationFrame(loop);
  return best && { dist: +best.dist.toFixed(1) };
};

// Stand the frame `gap` off the wall, turned `turn` radians off facing straight into it (+PI/2: the wall on its right,
// the camera's side, camRight being (-cos yaw, 0, sin yaw))
const PLACE = ([gap, turn, along]) => {
  const G = window.__mech, P = G.P, W = window.__wall;
  P.pos.copy(W.p).addScaledVector(W.n, gap);
  P.pos.y = window.__home.y;
  const f = W.n.clone().negate().applyAxisAngle(new W.n.constructor(0, 1, 0), turn);
  P.yaw = P.bodyYaw = Math.atan2(f.x, f.z);
  // (along: back up the wall that far against the way the frame faces, to walk along it past the facade's middle)
  if (along) P.pos.addScaledVector(W.t, -along * Math.sign(f.dot(W.t)));
  P.pitch = 0.05;
  P.vel.set(0, 0, 0);
  G.mech.resetFeet();
  for (const s of Object.values(G.weapons.slots)) if (s.def.ammo) { s.ammo = s.def.ammo; s.reloadT = 0; }
};

// Pixels of the right gun in the chase view: renders with and without it. hide: the rest of the frame hidden too
const GUN_PX = (hide) => {
  const G = window.__mech, r = G.renderer, gl = r.getContext(), cam = G.camera, gun = G.weapons.slots.rightHand.model.group;
  const mine = new Set();
  gun.traverse((o) => mine.add(o));
  const hidden = [];
  if (hide) G.mech.root.traverse((o) => { if ((o.isMesh || o.isLine) && !mine.has(o) && o.visible) { o.visible = false; hidden.push(o); } });
  const w = r.domElement.width, h = r.domElement.height, a = new Uint8Array(w * h * 4), b = new Uint8Array(w * h * 4);
  const rt = r.getRenderTarget();
  r.setRenderTarget(null);
  r.render(G.scene, cam); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, a);
  gun.visible = false;
  r.render(G.scene, cam); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, b);
  gun.visible = true;
  r.setRenderTarget(rt);
  for (const o of hidden) o.visible = true;
  let n = 0;
  for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 24) n++;
  return n;
};

// The rounds fired: how many started inside a wall (behind something, seen from the frame's own axis at the round's
// height), of the rest how many first hit something within 3 of their start (the wall in the frame's face), and how
// many left more than 0.1 from the right gun's muzzle as drawn
const ROUNDS = () => {
  const G = window.__mech;
  let inside = 0, close = 0, off = 0;
  for (const r of window.__rounds) {
    if (r.muz > 0.1) off++;
    const v = r.pos.clone().sub(r.from), len = v.length();
    if (len > 1e-3 && G.world.raycast(r.from, v.divideScalar(len), len, { props: true })) { inside++; continue; }
    const h = G.world.raycast(r.pos, r.dir, 3, { props: true });
    if (h) close++;
  }
  return { n: window.__rounds.length, inside, close, off };
};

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
  await page.evaluate(() => { window.__mech.startPlay(); if (window.__mech.dismissBrief) window.__mech.dismissBrief(); });
  await page.waitForFunction(() => window.__mech.mode === 'play', null, { timeout: 60000 }).catch(() => {});
  await wait(2.5);
  const wall = await page.evaluate(INSTALL);
  console.log('facade', JSON.stringify(wall));
  if (!wall) { console.log('FAILED: no flat facade near the start'); await browser.close(); process.exit(1); }

  const deg = (r) => (r * 180 / Math.PI).toFixed(1);
  for (const id of IDS) {
    console.log(id);
    await page.evaluate((id) => window.__mech.setFrame(id), id);
    await page.waitForFunction((id) => window.__mech.mech.frameId === id || id === 'vanguard', id, { timeout: 30000 });
    await wait(1.5);
    for (const [spot, gap, turn, along] of [['nose', 1.55, 0.63], ['right', 1.55, Math.PI / 2], ['right', 2.2, Math.PI / 2], ['along', 2.2, Math.PI / 2, 12], ['open', 40, Math.PI]]) {
      await page.evaluate(PLACE, [gap, turn, along || 0]);
      await wait(0.8);
      await page.evaluate(() => { window.__rounds.length = 0; Object.assign(window.__track, { raise: [0, 0], tuck: [0, 0], into: 0, n: 0, series: [], on: true }); });
      await page.mouse.down();
      if (spot === 'along') await page.keyboard.down('KeyW');
      // (the clearance once the arm has had a quarter second to swing)
      await wait(0.25);
      await page.evaluate(() => { window.__track.into = 0; window.__track.n = 0; });
      await wait(spot === 'along' ? 1.5 : 0.25);
      const px = spot === 'nose' ? await page.evaluate(GUN_PX, true) : 0;
      const pxFrame = spot === 'nose' ? await page.evaluate(GUN_PX, false) : 0;
      if (SHOTS) await page.screenshot({ path: path.join(OUT, `${id}_${spot}${spot === 'right' ? gap : ''}.png`) });
      await page.mouse.up();
      if (spot === 'along') await page.keyboard.up('KeyW');
      const T = await page.evaluate(() => { window.__track.on = false; return window.__track; });
      const R = await page.evaluate(ROUNDS);
      // Turns of the swing (up then down, or down then up), ignoring changes under 0.001 rad
      let turns = 0, dir = 0;
      for (let k = 1; k < T.series.length; k++) {
        const d = T.series[k] - T.series[k - 1];
        if (Math.abs(d) < 1e-3) continue;
        if (dir && Math.sign(d) !== dir) turns++;
        dir = Math.sign(d);
      }
      const info = `up ${deg(T.raise[0])}/${deg(T.raise[1])} deg, in ${deg(T.tuck[0])}/${deg(T.tuck[1])} deg, ${turns} turns, ` +
        `into the wall ${T.into.toFixed(2)} at most over the last ${T.n} frames` + (spot === 'nose' ? `, gun ${px} px alone, ${pxFrame} px with the frame` : '') +
        `; ${R.n} rounds, ${R.inside} started inside a wall, ${R.close} hit within 3, ${R.off} left away from the muzzle`;
      const swing = Math.max(T.raise[0], T.tuck[0]);
      if (spot === 'nose') {
        check(swing > 0.1 && T.into < 0.05 && px > 0, `${id} nose first: the gun swings out of the wall and shows (${info})`);
        check(R.n > 0 && !R.inside && R.close === R.n, `${id} nose first: every round starts in front of the wall and hits it`);
      } else if (spot === 'right') {
        check(T.into < 0.05 && R.n > 0 && !R.inside, `${id} wall on the right ${gap} off: the gun stays out of it and the rounds start in the open (${info})`);
      } else if (spot === 'along') {
        check(swing < 0.1 && !turns && R.n > 0 && !R.off, `${id} walking along a wall on the right ${gap} off: no swing, no bobbing, rounds from the muzzle (${info})`);
      } else {
        check(!T.raise[0] && !T.raise[1] && !T.tuck[0] && !T.tuck[1] && R.n > 0 && !R.inside && !R.off, `${id} open ground: no arm swings, rounds from the muzzle (${info})`);
      }
      await wait(0.6);
    }
  }
  check(!errors.length, `no page errors${errors.length ? ':\n' + errors.join('\n') : ''}`);
  await browser.close();
  console.log(failed ? 'FAILED' : 'all ok');
  process.exit(failed ? 1 : 0);
})();
