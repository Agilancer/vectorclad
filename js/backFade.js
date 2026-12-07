import * as THREE from './three.js';

// The chase camera squeezed in behind the frame (a wall at its shoulder: updateCamera in main.js) looks straight at
// the backpack, and a heavy frame's back pylons stand between it and the gun arm. Raised, it would push the frame off
// the bottom of the screen (its pitch is the aim, so it can't look down over them); on the other shoulder the body
// hides the right hand. Instead whatever of the frame stands between the camera and its right gun is drawn screen-door
// thin (an ordered dither, so no sorting): only in the gun's own footprint on screen (from just behind the hand out to
// the muzzle, about a gun's width either side, softening out to twice that) and only nearer the camera than the gun is
// there. A gun already in view has nothing in front of it, so nothing thins. The gun arm itself never thins: the
// shoulder and its box, the arm and the gun keep a solid zone round them (in 3D, so a Tripo frame's one skinned mesh
// splits along it). Every opaque material on the frame and its weapons carries the patch (fadeMaterials); shadows use
// their own depth material and keep the whole frame. At amount 0 (the open ground) nothing changes.

const MAX = 0.7;    // the most of the pixels dropped, in the middle of the window
const WIN = 0.55;   // the window's radius round the gun, in world units at its depth (the Vanguard's size)
const TAIL = 0.6;   // the gun's body behind the hand
// In front of the gun: from GAP nearer the camera than it, thinning in over BAND
const GAP = 0.3, BAND = 0.9;
// The solid zone round the gun arm (the Vanguard's size): round the shoulder (its box), the upper arm and forearm (to
// the hand), and the gun (to the muzzle). It firms up over the last 15% inward
const KEEP_SHOULDER = 0.85, KEEP_ARM = 0.6, KEEP_GUN = 0.45;

const U = {
  uFade: { value: 0 },
  uSeg: { value: new THREE.Vector4() },   // the gun on screen, its tail to its muzzle, as (x, y) / depth
  uWin: { value: new THREE.Vector2() },   // the window's radius round it, in the same units: full fade, none
  uGunZ: { value: new THREE.Vector2() },  // 1 / the gun's depth at its tail and at its muzzle
  uGap: { value: new THREE.Vector2(GAP, BAND) },
  uArmS: { value: new THREE.Vector3() },  // the gun arm in view space: shoulder, hand, muzzle
  uArmH: { value: new THREE.Vector3() },
  uArmM: { value: new THREE.Vector3() },
  uKeep: { value: new THREE.Vector3() },  // the solid zone's radii: shoulder, arm, gun
};

const VERT_HEAD = 'varying vec3 vFadeV;';
const VERT_BODY = 'vFadeV = mvPosition.xyz;';
const FRAG_HEAD = `
uniform float uFade; uniform vec4 uSeg; uniform vec2 uWin; uniform vec2 uGunZ; uniform vec2 uGap;
uniform vec3 uArmS; uniform vec3 uArmH; uniform vec3 uArmM; uniform vec3 uKeep;
varying vec3 vFadeV;
const float BAYER[16] = float[16](0., 8., 2., 10., 12., 4., 14., 6., 3., 11., 1., 9., 15., 7., 13., 5.);
float fadeSeg(vec3 p, vec3 a, vec3 b) { vec3 ab = b - a; return length(p - a - ab * clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0)); }`;
// (the gun's depth behind a pixel: 1 / depth runs straight across the screen)
const FRAG_BODY = `
if (uFade > 0.0 && vFadeV.z < 0.0) {
  vec2 qF = vFadeV.xy / -vFadeV.z, aF = uSeg.xy, abF = uSeg.zw - uSeg.xy;
  float tF = clamp(dot(qF - aF, abF) / max(dot(abF, abF), 1e-6), 0.0, 1.0);
  float gF = 1.0 / mix(uGunZ.x, uGunZ.y, tF);
  float kF = uFade * (1.0 - smoothstep(uWin.x, uWin.y, length(qF - aF - abF * tF))) * clamp((gF - uGap.x + vFadeV.z) / uGap.y, 0.0, 1.0);
  float keepF = min(length(vFadeV - uArmS) / uKeep.x, min(fadeSeg(vFadeV, uArmS, uArmH) / uKeep.y, fadeSeg(vFadeV, uArmH, uArmM) / uKeep.z));
  kF *= smoothstep(0.7, 1.0, keepF);
  ivec2 pF = ivec2(mod(gl_FragCoord.xy, 4.0));
  if ((BAYER[pF.y * 4 + pF.x] + 0.5) / 16.0 < kF) discard;
}`;

const patched = new WeakSet();

/** Give every opaque material under root the fade (once each; materials shared with other objects included) */
export function fadeMaterials(root) {
  root.traverse((o) => {
    if (!o.isMesh) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      if (!m || patched.has(m) || m.isShaderMaterial || m.transparent) continue;
      patched.add(m);
      // Its own program: the key it had (the source of any shader patch of its own), marked
      const prev = m.onBeforeCompile, key = m.customProgramCacheKey() + '|backfade';
      m.onBeforeCompile = function (sh, renderer) {
        prev.call(this, sh, renderer);
        if (!sh.vertexShader.includes('#include <project_vertex>') || !sh.fragmentShader.includes('#include <clipping_planes_fragment>')) return;
        Object.assign(sh.uniforms, U);
        sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>\n${VERT_HEAD}`)
          .replace('#include <project_vertex>', `#include <project_vertex>\n${VERT_BODY}`);
        sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>\n${FRAG_HEAD}`)
          .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>\n${FRAG_BODY}`);
      };
      m.customProgramCacheKey = () => key;
      m.needsUpdate = true;
    }
  });
}

const _a = new THREE.Vector3(), _b = new THREE.Vector3();

/**
 * Set the fade for this frame, after the pose and the camera are final. amount: 0 solid .. 1 as thin as it goes.
 * rise: the frame's shoulder height over the Vanguard's (js/frames.js), to size the window and the solid zone.
 */
export function updateFade(camera, mech, amount, rise = 0) {
  // A gun arm carried up out of a wall (Mech.guardArms) is up by the head, clear of the pack (from 0.1 rad up to 0.6)
  const up = (mech.w.raise && mech.w.raise[0]) || 0;
  const t = Math.min(1, Math.max(0, (up - 0.1) / 0.5));
  amount *= 1 - t * t * (3 - 2 * t);
  // (off below the dither's first step, 1/32: the damped amount only ever tends to 0)
  U.uFade.value = amount * MAX < 1 / 32 ? 0 : amount * MAX;
  if (!U.uFade.value) return;
  camera.updateMatrixWorld();
  const view = camera.matrixWorldInverse;
  // The right arm (arms[0]) holds the gun the crosshair fires: from its shoulder to the muzzle (the hand bare)
  const A = mech.arms[0], gun = A.mount.children[0], tip = (gun && gun.userData.muzzle) || A.hand;
  A.sh.getWorldPosition(U.uArmS.value).applyMatrix4(view);
  A.hand.getWorldPosition(U.uArmH.value).applyMatrix4(view);
  tip.getWorldPosition(U.uArmM.value).applyMatrix4(view);
  const k = 1 + 0.3 * rise;
  // The gun on screen: from TAIL behind the hand (its body) out to the muzzle
  _b.copy(U.uArmM.value);
  _a.subVectors(U.uArmH.value, _b);
  const len = _a.length();
  _a.multiplyScalar(len > 1e-3 ? (len + TAIL * k) / len : 0).add(_b);
  const dA = Math.max(0.5, -_a.z), dB = Math.max(0.5, -_b.z);
  U.uSeg.value.set(_a.x / dA, _a.y / dA, _b.x / dB, _b.y / dB);
  U.uGunZ.value.set(1 / dA, 1 / dB);
  // About a gun's width either side of it (a bigger frame's gun is bigger), softening out to twice that
  const r = (WIN * k) / ((dA + dB) / 2);
  U.uWin.value.set(r, 2 * r);
  U.uKeep.value.set(KEEP_SHOULDER * k, KEEP_ARM * k, KEEP_GUN * k);
}
