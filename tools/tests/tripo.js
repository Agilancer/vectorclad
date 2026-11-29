// The seven Tripo frames and the pilot's suit (assets/tripo-frames) in the live game: each frame's model loads when
// picked and is skinned to the rig, its soles stay on the ground standing and walking, weapons sit on its mounts,
// and the pilot climbs out wearing the suit. Prints each frame's shoulder height over the Vanguard's (FRAMES.<id>.rise)
// and takes hangar, walk, dash and on-foot shots.
// PILOT=1 skips the frames and only checks the pilot.
// Usage: node tools/tests/tripo.js [frame ...]   (server: python -m http.server 8251 --directory <repo>)
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:8251';
const OUT = path.join(__dirname, 'out', 'tripo_game');
const ARGS = (process.env.CHROMIUM_ARGS ?? (process.platform === 'win32' ? '--use-angle=d3d11 --enable-gpu --ignore-gpu-blocklist' : '')).split(' ').filter(Boolean);
const IDS = process.argv.slice(2).length ? process.argv.slice(2) : ['auric', 'viridian', 'indigo', 'azurite', 'alabaster', 'cobalt', 'eclipse'];
fs.mkdirSync(OUT, { recursive: true });

// Lowest skinned vertex of each foot and the shoulder height, over the ground the mech stands on
const MEASURE = () => {
  const G = window.__mech, m = G.mech, V3 = m.root.position.constructor;
  m.root.updateMatrixWorld(true);
  const ground = m.root.position.y;
  const sh = m.arms[0].sh.matrixWorld.elements[13] - ground;
  const out = { id: m.frameId || 'vanguard', sh, skinned: !!m.skin, soles: null, weapons: Object.values(m.mounts).filter((g) => g.children.length).length };
  if (m.skin) {
    const sk = m.skin, pos = sk.geometry.attributes.position, idx = sk.geometry.attributes.skinIndex, wt = sk.geometry.attributes.skinWeight;
    sk.skeleton.update();
    const names = m.constructor.model.order, v = new V3();
    out.soles = ['ankle_R', 'ankle_L'].map((n) => {
      const b = names.indexOf(n);
      let lo = Infinity;
      for (let i = 0; i < pos.count; i += 2) {
        if (idx.getX(i) !== b || wt.getX(i) < 0.9) continue;
        sk.getVertexPosition(i, v).applyMatrix4(sk.matrixWorld);
        lo = Math.min(lo, v.y);
      }
      return lo - ground;
    });
  }
  return out;
};

(async () => {
  const browser = await chromium.launch({ args: ARGS });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' || /could not load|not loaded/.test(m.text())) errors.push(m.text()); });
  let failed = false;
  const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failed = true; };
  const wait = (s) => page.waitForTimeout(s * 1000);

  await page.goto(BASE + '/index.html');
  await page.waitForFunction(() => !document.querySelector('#boot') || !document.querySelector('#boot-start').hidden, null, { timeout: 120000 });
  if (await page.$('#boot-start:not([hidden])')) await page.click('#boot-start');
  await page.waitForSelector('#title-start', { timeout: 60000 });
  await page.click('#title-start');
  await page.waitForFunction(() => window.__mech && window.__mech.mode === 'intro', null, { timeout: 180000 }).catch((e) => { console.log(errors.join('\n')); throw e; });

  await page.evaluate(() => { window.__mech.openFrames(); });
  await wait(1);
  await page.screenshot({ path: path.join(OUT, 'frames.png') });
  await page.evaluate(() => { window.__mech.openLoadout(); });
  await wait(1.5);
  const van = await page.evaluate(MEASURE);
  for (const id of process.env.PILOT ? [] : IDS) {
    console.log(id);
    await page.evaluate((id) => window.__mech.setFrame(id), id);
    await page.waitForFunction((id) => window.__mech.mech.frameId === id, id, { timeout: 30000 });
    await wait(2);
    const m = await page.evaluate(MEASURE);
    check(m.skinned, 'model loaded and skinned to the rig');
    check(m.soles.every((s) => Math.abs(s) < 0.15), `standing soles on the ground (${m.soles.map((s) => s.toFixed(3)).join(', ')})`);
    check(m.weapons > 0, `${m.weapons} weapon mounts filled`);
    console.log(`  shoulder ${m.sh.toFixed(2)} -> rise ${(m.sh - van.sh).toFixed(2)}`);
    await page.screenshot({ path: path.join(OUT, `${id}_hangar.png`) });
  }

  // Deploy in the last frame: walk, dash, then climb out
  await page.evaluate(() => { window.__mech.startPlay(); if (window.__mech.dismissBrief) window.__mech.dismissBrief(); });
  await page.waitForFunction(() => window.__mech.mode === 'play', null, { timeout: 60000 }).catch(() => {});
  await wait(2.5);
  for (const id of process.env.PILOT ? [] : IDS) {
    await page.evaluate((id) => window.__mech.setFrame(id), id);
    await wait(1.2);
    await page.keyboard.down('KeyW');
    const samples = [];
    for (let i = 0; i < 25; i++) { await wait(0.08); samples.push(await page.evaluate(MEASURE)); }
    await page.screenshot({ path: path.join(OUT, `${id}_walk.png`) });
    const planted = samples.map((s) => Math.min(...s.soles));
    check(Math.min(...planted) > -0.4 && Math.max(...planted) < 0.4, `${id} walking: the lower sole stays near the ground (${Math.min(...planted).toFixed(2)} .. ${Math.max(...planted).toFixed(2)})`);
    await page.keyboard.down('ShiftLeft');
    await wait(0.6);
    await page.screenshot({ path: path.join(OUT, `${id}_dash.png`) });
    await page.keyboard.up('ShiftLeft'); await page.keyboard.up('KeyW');
    await wait(1.0);
    await page.mouse.down();
    await wait(0.5);
    await page.screenshot({ path: path.join(OUT, `${id}_fire.png`) });
    await page.mouse.up();
    await wait(0.5);
  }
  // On foot, third person
  const suit = await page.evaluate(() => {
    const G = window.__mech;
    G.pilot.exit(G.P, G.P.bodyYaw);
    G.pilot.third = true;
    let skinned = false;
    G.pilot.body.root.traverse((o) => { if (o.isSkinnedMesh) skinned = true; });
    return skinned;
  });
  check(suit, 'the pilot wears the suit model');
  // Walk clear of the frame, then stand, run, jet and look back at the suit from the front
  const clip = { x: 340, y: 120, width: 600, height: 560 };
  await page.keyboard.down('KeyW'); await wait(1.1);
  await page.screenshot({ path: path.join(OUT, 'pilot_run.png'), clip });
  await page.keyboard.up('KeyW'); await wait(0.8);
  await page.screenshot({ path: path.join(OUT, 'pilot_stand.png'), clip });
  await page.keyboard.down('Space'); await wait(0.5);
  await page.screenshot({ path: path.join(OUT, 'pilot_jet.png'), clip });
  await page.keyboard.up('Space'); await wait(1.5);
  // Turn the suit on the spot to see it from the front and the side (the camera stays behind the pilot)
  for (const [name, turn] of [['front', Math.PI], ['side', Math.PI / 2]]) {
    await page.evaluate((turn) => {
      const p = window.__mech.pilot;
      p.__animate = p.__animate || p.animate;
      p.animate = function (...a) { p.__animate.apply(p, a); p.body.root.rotation.y += turn; };
    }, turn);
    await wait(0.3);
    await page.screenshot({ path: path.join(OUT, `pilot_${name}.png`), clip });
  }
  check(!errors.length, `no page errors${errors.length ? ':\n' + errors.join('\n') : ''}`);
  await browser.close();
  console.log(failed ? 'FAILED' : 'all ok');
  process.exit(failed ? 1 : 0);
})();
