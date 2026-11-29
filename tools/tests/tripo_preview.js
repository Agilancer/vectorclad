// Contact sheets of the Tripo frames (assets/tripo-frames/preview.html): every frame in a few motions and views.
// Usage: node tools/tests/tripo_preview.js [frame ...]   (server: python -m http.server 8251 --directory <repo>)
//   D=36 is the camera distance. SHOTS="idle:three,walk:side" picks the motion:camera pairs; T=1.2 the seconds each motion runs before the shot.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:8251';
const OUT = path.join(__dirname, 'out', 'tripo');
const ARGS = (process.env.CHROMIUM_ARGS ?? (process.platform === 'win32' ? '--use-angle=d3d11 --enable-gpu --ignore-gpu-blocklist' : '')).split(' ').filter(Boolean);
const FRAMES = process.argv.slice(2).length ? process.argv.slice(2) : ['auric', 'viridian', 'indigo', 'azurite', 'alabaster', 'cobalt', 'eclipse'];
const SHOTS = (process.env.SHOTS || 'idle:three,idle:rear3,walk:side,aim:three').split(',').map((s) => s.split(':'));
const T = +(process.env.T || 1.6), D = +(process.env.D || 36);
fs.mkdirSync(OUT, { recursive: true });

(async () => {
  const browser = await chromium.launch({ args: ARGS });
  const page = await browser.newPage({ viewport: { width: 760, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.text()); });
  await page.goto(BASE + '/assets/tripo-frames/preview.html?' + Date.now());
  await page.waitForFunction(() => window.viewer && window.viewer.mech, null, { timeout: 60000 }).catch((e) => { console.log(errors.join('\n')); throw e; });
  await page.addStyleTag({ content: 'header,.bar,#status{display:none} #view{width:100vw;height:100vh;margin:0;border-radius:0}' });
  for (const frame of FRAMES) {
    for (const [motion, cam] of SHOTS) {
      await page.evaluate(async ([frame, motion, cam, T, D]) => {
        const v = window.viewer;
        v.S.paused = true;
        await v.set({ frame, motion, cam });
        v.S.dist = D;
        for (let i = 0; i < T * 60; i++) v.step(1 / 60);
        v.draw();
      }, [frame, motion, cam, T, D]);
      await page.locator('#view').screenshot({ path: path.join(OUT, `${frame}_${motion}_${cam}.png`) });
    }
    console.log('shot', frame);
  }
  if (errors.length) console.log('page messages:\n' + [...new Set(errors)].join('\n'));
  await browser.close();
})();
