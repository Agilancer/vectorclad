import * as THREE from './three.js';
import { B, BODY_SHEET, frontPrism, sidePrism, chamferBox, cylZ, cylX, loft, mesh, place, canvasTexture, pieceGeo, addOutline, batchRigid } from './atlas.js';

const V3 = THREE.Vector3;
const P = (geo, mat, faces, opts) => mesh(geo, mat, BODY_SHEET, faces, opts);
const mirror = (pts, s) => pts.map(([x, y]) => [x * s, y]);
const damp = (cur, target, rate, dt) => cur + (target - cur) * (1 - Math.exp(-rate * dt));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// Leg segment lengths (pelvis → hip joint, thigh, shin, ankle → sole).
// Long legs with a short thigh and a long shin, for a tall, hunched stance.
export const LEG = { hipDrop: 0.22, thigh: 1.8, shin: 2.6, foot: 0.55 };
// Leg splay (roll outward) and yaw (knees out) for the airborne and dash poses
const STANCE = { splay: 0.16, splayIdle: 0.14, yaw: 0.14, yawIdle: 0.14 };
const _leg = new THREE.Vector3();

// Walking gait. Planted feet lock to the ground in world space; a swinging foot
// lifts, travels to a landing spot predicted from the velocity and comes down
// heel first. Two-bone IK puts the legs wherever the feet are.
const GAIT = {
  swing: 0.4,       // fraction of the cycle a foot spends in the air (duty factor 0.6)
  bodyH: 4.3,       // pelvis height over the feet when standing, knees bent
  dip: 0.2,         // how far the body sinks after each footfall
  homeX: 1.08,      // lateral foot spacing while walking
  settle: 0.42,     // standing still: re-step a foot that strays this far from its spot
  settleTime: 0.42, // duration of a settling step
};
const LEG_SIDE = [-1, 1];
// The flying ready pose: the upper arm's pitch forward from hanging (before the waist's lean is taken off), how far it
// swings in across the chest, and the elbow's bend. Upper arm plus elbow puts the barrel a little under the horizon.
const READY = { sh: -0.78, in: 0.2, el: -0.62 };
// The most the aim solve turns a shoulder past the posed arm, so a target behind the frame can't wrench the arm round
const AIM_REACH = 1.5;
// How far a shot's kick lifts the muzzle off the aim line, per unit of recoil (radians), and the most it lifts: about
// 2.3 degrees for a beam rifle shot, 3.4 at most. The rest of the kick is the gun sliding back along its line (finishArms).
const RECOIL_LIFT = 0.04, RECOIL_LIFT_MAX = 0.06;
// Standing foot spots relative to the hips, [right, left]: staggered, left foot forward
const IDLE_FEET = [new THREE.Vector3(-1.1, 0, -0.7), new THREE.Vector3(1.16, 0, 0.92)];
const _q1 = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _q3 = new THREE.Quaternion();
const _m1 = new THREE.Matrix4();
const _m2 = new THREE.Matrix4();
const _eu = new THREE.Euler();
const _ga = new THREE.Vector3();
const _gb = new THREE.Vector3();
const _gc = new THREE.Vector3();
const _gd = new THREE.Vector3();
const _ge = new THREE.Vector3();
const _gf = new THREE.Vector3();
const _pole = new THREE.Vector3();
const smoothstep = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// ---------------------------------------------------------------------------
// Thruster
//
// A bell nozzle hung from a gimbal ring, with hydraulic actuators linking the
// bell to its housing. The exhaust is a camera-facing plume with shock
// diamonds, a hot inner bell and a glow sprite at the exit.
// ---------------------------------------------------------------------------

const PLUME_VERT = /* glsl */`
uniform float uWidth;
varying float vT;
varying float vX;
void main() {
  vT = -position.y;
  vX = position.x * 2.0;
  vec3 base = (modelMatrix * vec4(0.0, position.y, 0.0, 1.0)).xyz;
  vec3 axis = normalize((modelMatrix * vec4(0.0, -1.0, 0.0, 0.0)).xyz);
  vec3 side = cross(axis, cameraPosition - base);
  float L = length(side);
  side = L > 1e-5 ? side / L : vec3(1.0, 0.0, 0.0);
  float t = vT;
  float w = uWidth * (1.0 + 0.6 * t * (1.0 - t)) * mix(1.0, 0.4, t);
  gl_Position = projectionMatrix * viewMatrix * vec4(base + side * position.x * w, 1.0);
}`;

const PLUME_FRAG = /* glsl */`
uniform float uTime;
uniform float uPower;
uniform float uSeed;
uniform vec3 uCore;
uniform vec3 uMid;
uniform vec3 uEdge;
varying float vT;
varying float vX;
float hash(float n) { return fract(sin(n) * 43758.5453); }
float noise(float x) { float i = floor(x), f = fract(x); return mix(hash(i), hash(i + 1.0), f * f * (3.0 - 2.0 * f)); }
void main() {
  float r = abs(vX);
  float t = vT;
  float body = (1.0 - smoothstep(0.0, 1.0, r)) * pow(1.0 - t, 1.4);
  float core = exp(-r * r * 22.0) * pow(1.0 - t, 0.7);
  // Shock diamonds: stationary bright knots along the core
  float knots = pow(abs(cos(t * 5.5 * 3.14159 + 0.4)), 10.0) * smoothstep(0.85, 0.05, t);
  float flick = 0.8 + 0.4 * noise(t * 9.0 - uTime * 30.0 + uSeed);
  vec3 col = mix(uMid, uEdge, smoothstep(0.15, 0.9, t)) * body * flick;
  col += uCore * core * (0.35 + 1.3 * knots) * flick;
  gl_FragColor = vec4(col * uPower, 1.0);
}`;

const SHELL_VERT = /* glsl */`
varying vec2 vUv;
varying vec3 vN;
varying vec3 vV;
void main() {
  vUv = uv;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vN = normalize(normalMatrix * normal);
  vV = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;

const SHELL_FRAG = /* glsl */`
uniform float uTime;
uniform float uPower;
uniform float uSeed;
uniform vec3 uCore;
uniform vec3 uMid;
varying vec2 vUv;
varying vec3 vN;
varying vec3 vV;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
void main() {
  float t = 1.0 - vUv.y;
  float fres = 0.3 + 0.7 * abs(dot(vN, vV));
  float n = noise(vec2(vUv.x * 9.0 + uSeed, t * 6.0 - uTime * 26.0));
  float a = pow(fres, 1.5) * pow(1.0 - t, 2.0) * (0.6 + 0.6 * n) * uPower;
  vec3 col = mix(uCore, uMid, smoothstep(0.0, 0.5, t));
  gl_FragColor = vec4(col * a * 1.6, 1.0);
}`;

let nozzleKit;
function getNozzleKit(glowTex) {
  if (nozzleKit) return nozzleKit;
  // Bell nozzle: tight throat that flares quickly, then straightens out.
  const bell = (rt, re, len, n = 12) => {
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const s = i / n;
      pts.push(new THREE.Vector2(rt + (re - rt) * (1 - Math.pow(1 - s, 2.3)), -len * s));
    }
    return pts;
  };
  const outer = bell(0.32, 0.74, 1.2);
  const lip = [new THREE.Vector2(0.81, -1.2), new THREE.Vector2(0.81, -1.26), new THREE.Vector2(0.7, -1.26)];
  const profile = [new THREE.Vector2(0.4, 0.06), new THREE.Vector2(0.4, 0.0), ...outer.map((p) => new THREE.Vector2(p.x + 0.05, p.y)), ...lip];
  const inner = bell(0.28, 0.7, 1.2).reverse();

  // Heat-tinted metal: gold near the throat through violet and blue to steel at the lip,
  // with machined rib bands.
  const heat = canvasTexture(64, (g, s) => {
    const gr = g.createLinearGradient(0, s, 0, 0); // bottom = throat (v=0)
    gr.addColorStop(0.0, '#2a2826');
    gr.addColorStop(0.1, '#3a3632');
    gr.addColorStop(0.2, '#a07a36');
    gr.addColorStop(0.36, '#7a4f6e');
    gr.addColorStop(0.52, '#3f4f7c');
    gr.addColorStop(0.72, '#4a4e56');
    gr.addColorStop(1.0, '#5d6168');
    g.fillStyle = gr;
    g.fillRect(0, 0, s, s);
    g.fillStyle = 'rgba(15,15,18,0.55)';
    for (const v of [0.18, 0.34, 0.52, 0.7, 0.86]) g.fillRect(0, s - v * s - 1, s, 2);
  });
  const glow = canvasTexture(64, (g, s) => {
    const gr = g.createLinearGradient(0, 0, 0, s); // inner lathe is reversed: top = throat
    gr.addColorStop(0.0, 'rgba(40,60,120,0)');
    gr.addColorStop(0.55, 'rgba(120,180,255,0.6)');
    gr.addColorStop(1.0, 'rgba(255,250,240,1)');
    g.fillStyle = gr;
    g.fillRect(0, 0, s, s);
  }, false);

  nozzleKit = {
    bellGeo: new THREE.LatheGeometry(profile, 24),
    innerGeo: new THREE.LatheGeometry(inner, 24),
    bandGeo: new THREE.TorusGeometry(0.5, 0.045, 6, 24).rotateX(Math.PI / 2),
    collarGeo: new THREE.CylinderGeometry(0.48, 0.48, 0.16, 20),
    plumeGeo: new THREE.PlaneGeometry(1, 1, 1, 12).translate(0, -0.5, 0),
    shellGeo: new THREE.CylinderGeometry(0.66, 0.08, 1, 18, 1, true).translate(0, -0.5, 0),
    pistonGeo: new THREE.CylinderGeometry(1, 1, 1, 8),
    bellMat: new THREE.MeshStandardMaterial({ map: heat, roughness: 0.5, metalness: 0.7, envMapIntensity: 0.5, side: THREE.DoubleSide }),
    collarMat: new THREE.MeshStandardMaterial({ color: 0x2b2e34, roughness: 0.35, metalness: 0.85 }),
    rodMat: new THREE.MeshStandardMaterial({ color: 0xc9ccd2, roughness: 0.15, metalness: 1.0 }),
    glowMap: glow,
    glowTex,
  };
  return nozzleKit;
}

const _a = new V3();
const _b = new V3();
const _up = new V3(0, 1, 0);
// aimArms()
const _ap = new V3(), _af = new V3(), _ad = new V3(), _as = new V3(), _at = new V3(), _ax = new V3(1, 0, 0);
const _aq = new THREE.Quaternion(), _aq0 = new THREE.Quaternion(), _aqp = new THREE.Quaternion(), _aqi = new THREE.Quaternion(), _aqt = new THREE.Quaternion();
// guardArms(): a gun inside a wall (deeper than GUARD_TOUCH) turns the guard on; it then holds the gun GUARD_PAD clear,
// and lets go once the arm's own pose is GUARD_PAD clear. For a wall across the barrel the arm comes up into a high
// carry: up at the shoulder about the wall's level line (at most GUARD_UP, about 75 degrees), the elbow folding the
// forearm up to GUARD_BEND as much again toward the vertical leaned GUARD_BACK (about 30 degrees) away from the wall, so
// the gun rides up and back by the head, muzzle up. For one alongside it the arm comes in toward the body (about the
// vertical at the shoulder, at most GUARD_IN), the wrist turning the gun back onto its line. The swing only drops back
// once the pose needs GUARD_DEAD less, so the walk cycle can't bob the arm.
export const GUARD_PAD = 0.5, GUARD_UP = 1.31, GUARD_IN = 0.7, GUARD_BEND = 0.6, GUARD_BACK = 0.5;
const GUARD_TOUCH = 0.02, GUARD_DEAD = 0.15;
const _ws = new V3(), _wc = new V3(), _wh = new V3(), _wm = new V3(), _wg = new V3(), _wf = new V3(), _wx = new V3(), _wy = new V3();
const _wv = new V3(), _wn = new V3(), _wk = new V3(), _we = new V3(), _wa = new V3(), _wt = new V3(), _wu = new V3();
const _wq = new THREE.Quaternion(), _wq2 = new THREE.Quaternion(), _wqh = new THREE.Quaternion(), _aqh = new THREE.Quaternion();

export class Thruster {
  /**
   * parent: Object3D the thruster hangs from
   * pos: position in parent space; dir: exhaust direction in parent space
   * size: nozzle scale; opts.actuators: anchor points (parent space) for hydraulic rams
   */
  constructor(parent, pos, dir, size, glowTex, opts = {}) {
    const K = getNozzleKit(glowTex);
    this.size = size;
    this.level = 0;
    this.gimbalTarget = 0;
    this.seed = Math.random() * 100;
    this.flaps = [];
    const g = (this.group = new THREE.Group());
    g.position.copy(pos);
    g.quaternion.setFromUnitVectors(new V3(0, -1, 0), dir.clone().normalize());
    parent.add(g);

    // Fixed collar the gimbal swings inside
    const collar = new THREE.Mesh(K.collarGeo, K.collarMat);
    collar.scale.setScalar(size);
    collar.position.y = 0.06 * size;
    collar.castShadow = true;
    g.add(collar);

    const gim = (this.gimbal = new THREE.Group());
    g.add(gim);
    const bell = new THREE.Mesh(K.bellGeo, K.bellMat);
    bell.scale.setScalar(size);
    bell.castShadow = true;
    gim.add(bell);
    const band = new THREE.Mesh(K.bandGeo, K.collarMat);
    band.scale.setScalar(size * 1.12);
    band.position.y = -0.5 * size;
    gim.add(band);

    // Hot inner wall, visible when looking into the nozzle
    this.innerMat = new THREE.MeshBasicMaterial({
      map: K.glowMap, color: 0x9fd0ff, transparent: true, opacity: 0.2, side: THREE.BackSide,
      blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
    });
    const inner = new THREE.Mesh(K.innerGeo, this.innerMat);
    inner.scale.setScalar(size * 0.99);
    gim.add(inner);

    // Exhaust: soft plume ribbon + turbulent inner shell + exit glow
    const uni = (core, mid, edge) => ({
      uTime: { value: 0 }, uPower: { value: 0 }, uSeed: { value: this.seed }, uWidth: { value: 1 },
      uCore: { value: new THREE.Color(core) }, uMid: { value: new THREE.Color(mid) }, uEdge: { value: new THREE.Color(edge) },
    });
    const additive = { transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor };
    this.plume = new THREE.Mesh(K.plumeGeo, new THREE.ShaderMaterial({
      vertexShader: PLUME_VERT, fragmentShader: PLUME_FRAG, uniforms: uni(0xf4f8ff, 0x5aa0ff, 0x6a3cff), ...additive,
    }));
    this.shell = new THREE.Mesh(K.shellGeo, new THREE.ShaderMaterial({
      vertexShader: SHELL_VERT, fragmentShader: SHELL_FRAG, uniforms: uni(0xe8f2ff, 0x5a8cff, 0x5a3cff), ...additive,
    }));
    for (const m of [this.plume, this.shell]) {
      m.position.y = -1.2 * size;
      m.frustumCulled = false;
      m.renderOrder = 5;
      gim.add(m);
    }
    this.glow = new THREE.Sprite(new THREE.SpriteMaterial({
      map: K.glowTex, color: 0xa8d4ff, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, toneMapped: false,
    }));
    this.glow.position.y = -1.22 * size;
    this.glow.renderOrder = 6;
    gim.add(this.glow);

    // Hydraulic rams from the housing to the bell's band
    this.rams = [];
    const qInv = g.quaternion.clone().invert();
    for (const anchor of opts.actuators || []) {
      const a = new THREE.Object3D();
      a.position.copy(anchor).sub(pos).applyQuaternion(qInv);
      g.add(a);
      const b = new THREE.Object3D();
      // Attach on the band, on the same side as the anchor
      const side = new V3(a.position.x, 0, a.position.z).normalize().multiplyScalar(0.56 * size);
      b.position.set(side.x, -0.5 * size, side.z);
      gim.add(b);
      const barrel = new THREE.Mesh(K.pistonGeo, K.collarMat);
      const rod = new THREE.Mesh(K.pistonGeo, K.rodMat);
      barrel.castShadow = rod.castShadow = true;
      g.add(barrel, rod);
      this.rams.push({ a, b, barrel, rod, r: 0.045 * Math.max(1, size * 1.6) });
    }
    this.set(0, 0, 0);
  }

  set(level, time, dt = 0) {
    this.level = level;
    const k = 1 - Math.exp(-(dt || 0.016) * 6);
    this.gimbal.rotation.x += (this.gimbalTarget - this.gimbal.rotation.x) * k;
    for (const f of this.flaps) f.pivot.rotation.x += (f.open * Math.min(1, level * 3) - f.pivot.rotation.x) * Math.min(1, k * 2);
    this.innerMat.opacity = 0.05 + 0.95 * Math.min(1, level * 1.4);
    const on = level > 0.01;
    this.plume.visible = this.shell.visible = this.glow.visible = on;
    if (!on) return;
    const s = this.size;
    const flick = 0.9 + Math.random() * 0.2;
    const len = s * (1.2 + 9 * level) * flick * (this.reach || 1);   // reach: a frame can run its plumes longer than its nozzles are wide
    this.plume.scale.set(1, len, 1);
    this.plume.material.uniforms.uWidth.value = s * (1.0 + 0.3 * level);
    this.shell.scale.set(s * (0.9 + 0.25 * level), len * 0.5, s * (0.9 + 0.25 * level));
    for (const m of [this.plume, this.shell]) {
      m.material.uniforms.uTime.value = time;
      m.material.uniforms.uPower.value = (0.25 + 0.6 * Math.min(1, level)) * (m === this.shell ? 0.6 : 1);
    }
    this.glow.scale.setScalar(s * (1.6 + 2.4 * level) * flick);
    this.glow.material.opacity = Math.min(0.85, level * 1.2);
  }

  updateRams() {
    if (!this.rams.length) return;
    for (const R of this.rams) {
      _a.copy(R.a.position);
      R.b.getWorldPosition(_b);
      this.group.worldToLocal(_b);
      const len = _a.distanceTo(_b);
      const dir = _b.clone().sub(_a).normalize();
      const q = new THREE.Quaternion().setFromUnitVectors(_up, dir);
      const bl = len * 0.58;
      R.barrel.position.copy(_a).addScaledVector(dir, bl / 2);
      R.barrel.quaternion.copy(q);
      R.barrel.scale.set(R.r, bl, R.r);
      R.rod.position.copy(_a).addScaledVector(dir, len / 2);
      R.rod.quaternion.copy(q);
      R.rod.scale.set(R.r * 0.5, len, R.r * 0.5);
    }
  }

  worldExhaust(pos, dir) {
    this.glow.getWorldPosition(pos);
    dir.set(0, -1, 0).applyQuaternion(this.gimbal.getWorldQuaternion(new THREE.Quaternion()));
  }
}

// ---------------------------------------------------------------------------
// Geometry shaping for sharp, faceted armor
// ---------------------------------------------------------------------------

/**
 * Move every vertex through fn(v, n), where n is the vertex position normalized
 * to 0..1 inside the bounding box, then give the result flat, faceted normals.
 */
function warp(geo, fn) {
  if (geo.index) geo = geo.toNonIndexed();
  geo.computeBoundingBox();
  const bb = geo.boundingBox, size = bb.getSize(new V3());
  const p = geo.attributes.position, v = new V3(), n = new V3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    n.set((v.x - bb.min.x) / (size.x || 1), (v.y - bb.min.y) / (size.y || 1), (v.z - bb.min.z) / (size.z || 1));
    fn(v, n);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  geo.deleteAttribute('normal');
  geo.computeVertexNormals();
  return geo;
}

/**
 * Side-profile blade ([z, y] points) extruded across X. Its thickness scales
 * from zs[0] at the back to zs[1] at the front, and ys[0] at the bottom to
 * ys[1] at the top, so edges taper to a point.
 */
function blade(pts, width, zs = [1, 1], ys = [1, 1], bevel = 0.02) {
  return warp(sidePrism(pts, width, bevel), (v, n) => {
    v.x *= (zs[0] + (zs[1] - zs[0]) * n.z) * (ys[0] + (ys[1] - ys[0]) * n.y);
  });
}

/** loft() run along Z: sections { z, w, h, c?, x?, y? }, w wide and h tall, centered on x/y. */
function loftZ(secs) {
  return loft(secs.map((s) => ({ y: s.z, w: s.w, d: s.h, c: s.c, x: s.x, z: -(s.y || 0) }))).rotateX(Math.PI / 2);
}

// ---------------------------------------------------------------------------
// Hydraulic piston between two parts that move relative to each other
// ---------------------------------------------------------------------------

let pistonGeo, pistonMats;
class Piston {
  constructor(parentA, posA, parentB, posB, r, mats, barrel) {
    if (!pistonGeo) {
      pistonGeo = new THREE.CylinderGeometry(1, 1, 1, 8);
      pistonMats = {
        barrel: mats.trim,
        rod: new THREE.MeshStandardMaterial({ color: 0xd2d5da, roughness: 0.15, metalness: 1.0 }),
      };
    }
    this.parent = parentA;
    this.a = posA.clone();
    this.b = new THREE.Object3D();
    this.b.position.copy(posB);
    parentB.add(this.b);
    this.barrel = new THREE.Mesh(pistonGeo, barrel || pistonMats.barrel);
    this.rod = new THREE.Mesh(pistonGeo, pistonMats.rod);
    this.barrel.castShadow = this.rod.castShadow = true;
    this.barrel.userData.noOutline = this.rod.userData.noOutline = true;
    parentA.add(this.barrel, this.rod);
    this.r = r;
  }

  update() {
    this.b.getWorldPosition(_b);
    this.parent.worldToLocal(_b);
    const len = this.a.distanceTo(_b);
    const dir = _b.sub(this.a).normalize();
    const q = this.barrel.quaternion.setFromUnitVectors(_up, dir);
    this.rod.quaternion.copy(q);
    const bl = len * 0.55;
    this.barrel.position.copy(this.a).addScaledVector(dir, bl / 2);
    this.barrel.scale.set(this.r, bl, this.r);
    this.rod.position.copy(this.a).addScaledVector(dir, len / 2);
    this.rod.scale.set(this.r * 0.5, len, this.r * 0.5);
  }
}

// ---------------------------------------------------------------------------
// Mech model, after Armored Core: a tall, hunched frame under sharp, swept
// plate armor. A beast head thrust forward between raised collar plates, long
// arms with heavy forearms, blade knees, thin shins and talon feet, and a
// booster pack with swept stabilizer fins.
// ---------------------------------------------------------------------------

export class Mech {
  constructor(mats, glowTex) {
    // Leg lengths and gait come from the class, so a frame can bring its own proportions
    this.LEG = this.constructor.LEG;
    this.GAIT = this.constructor.GAIT;
    this.mats = mats;
    this.glowTex = glowTex;
    this.thrusters = { main: [], vern: [], calf: [], sole: [] };
    this.pistons = [];
    this.mounts = {};
    // hold: how far each arm is up in a firing pose, aimed or at the flying ready (a frame's own posture on top of
    // animate() keeps those arms level by it)
    // raise, tuck: how far each arm is swung up, and in toward the body, to keep its gun out of a wall (guardArms)
    this.w = { gait: 0, air: 0, dash: 0, crouch: 0, aim: [0, 0], hold: [0, 0], shield: 0, reload: [0, 0], recoil: [0, 0], kick: [0, 0], raise: [0, 0], tuck: [0, 0], legYaw: 0, twist: 0 };
    this.prevCos = 1;
    // Each arm's wall guard (guardArms): on, which way (up or in), the swing it holds, the line it swings up about, and
    // which way round the vertical is in toward the body
    this.guard = [0, 1].map(() => ({ on: false, mode: 'up', along: false, hold: 0, ax: new V3(1, 0, 0), side: 1 }));
    // The aiming arms are solved onto the target last, after the whole pose including whatever a frame's own animate()
    // adds on top of this one (an upright stance, a dash lean): see finishArms()
    const animate = this.animate;
    this.animate = (dt, st) => {
      const res = animate.call(this, dt, st);
      this.finishArms(dt, st);
      return res;
    };

    const root = (this.root = new THREE.Group());
    const body = (this.body = new THREE.Group());
    root.add(body);
    this.pelvis = new THREE.Group();
    body.add(this.pelvis);
    this.buildPelvis();
    this.legs = [-1, 1].map((s) => this.buildLeg(s));
    this.buildTorso();
    this.buildHead();
    this.arms = [-1, 1].map((s) => this.buildArm(s)); // [right, left]
    this.buildBackpack();

    this.mounts.rightHand = this.arms[0].mount;
    this.mounts.leftHand = this.arms[1].mount;
    this.mounts.leftShield = this.arms[1].shieldMount;
    this.mounts.legR = this.legs[0].mount;
    this.mounts.legL = this.legs[1].mount;
    this.outlines = addOutline(this.root, 0.016);
  }

  /** Fewer draw calls (batchRigid in atlas.js), once the frame and any subclass's skin are built */
  batch() {
    this.outlines = batchRigid(this.root, this);
    return this;
  }

  // ---- construction --------------------------------------------------------

  /** Bolt a cut-out armor piece from the sheet onto a part. */
  plate(parent, name, width, x, y, z, rx = 0, ry = 0, rz = 0, mat = this.mats.armor) {
    const m = new THREE.Mesh(pieceGeo(name, width), mat);
    m.castShadow = m.receiveShadow = true;
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, rz);
    parent.add(m);
    return m;
  }

  buildPelvis() {
    const M = this.mats, p = this.pelvis;
    // Hip block: dark frame core on a hip axle
    place(p, P(loft([
      { y: 0.26, w: 0.84, d: 0.76, c: 0.18 },
      { y: 0.02, w: 0.98, d: 0.84, c: 0.2 },
      { y: -0.3, w: 0.5, d: 0.58, c: 0.14 },
    ]), M.second, { all: B.mechA }));
    place(p, P(cylX(0.2, 1.6), M.joint), 0, -0.16, 0);
    // Pointed codpiece and rear plate
    place(p, P(frontPrism([[-0.3, 0.16], [0.3, 0.16], [0.18, -0.2], [0, -0.46], [-0.18, -0.2]], 0.16, 0.03), M.armor, { all: B.plainA }), 0, 0, 0.42);
    place(p, P(chamferBox(0.28, 0.04, 0.05, 0.015), M.trim), 0, 0.07, 0.51);
    place(p, P(frontPrism([[-0.42, 0.2], [0.42, 0.2], [0.28, -0.32], [-0.28, -0.32]], 0.12, 0.03), M.armor, { all: B.plainA }), 0, 0, -0.44);
    // Hip blades swept back along the sides
    this.hipPads = [-1, 1].map((s) => {
      const g = new THREE.Group();
      g.position.set(s * 0.8, 0.12, -0.02);
      g.rotation.z = s * 0.16;
      p.add(g);
      place(g, P(blade([[0.36, 0.12], [-0.3, 0.2], [-1.0, -0.06], [-0.64, -0.32], [0.22, -0.48]], 0.14, [0.35, 1]), M.armor, { all: B.plainA }));
      place(g, P(chamferBox(0.05, 0.04, 0.7, 0.012), M.trim), s * 0.075, 0.1, -0.16);
      return g;
    });
  }

  buildLeg(s) {
    const M = this.mats;
    const hip = new THREE.Group();
    hip.position.set(s * 0.62, -this.LEG.hipDrop, 0);
    this.pelvis.add(hip);
    place(hip, P(new THREE.SphereGeometry(0.27, 16, 10), M.joint));
    place(hip, P(cylX(0.13, 0.08, 12), M.trim), s * 0.27, 0, 0);
    // Thigh: frame strut inside a shell that pinches toward the knee
    const TH = this.LEG.thigh;
    place(hip, P(new THREE.CylinderGeometry(0.15, 0.17, TH - 0.2, 10), M.joint), 0, -TH / 2, -0.02);
    place(hip, P(loft([
      { y: -0.12, w: 0.66, d: 0.8, c: 0.18, z: 0.02 },
      { y: -0.8, w: 0.62, d: 0.78, c: 0.18, z: 0.07 },
      { y: -TH + 0.32, w: 0.42, d: 0.5, c: 0.13, z: 0.04 },
    ]), M.second, { all: B.plainB }));
    // Outer thigh fin sweeping back past the hip, layered over a front plate
    place(hip, P(blade([[0.48, 0.02], [0.44, -0.9], [0.06, -1.42], [-0.46, -1.16], [-1.08, -0.3], [-0.56, -0.12], [-0.42, 0.04]], 0.12, [0.3, 1], [0.6, 1]), M.armor,
      { all: B.plainA }), s * 0.36, 0, 0.02);
    place(hip, P(frontPrism([[-0.26, -0.16], [0.26, -0.16], [0.24, -0.86], [0, -1.08], [-0.24, -0.86]], 0.1, 0.03), M.armor, { all: B.plainA }), 0, 0, 0.44);
    this.plate(hip, 'redPlate', 0.17, s * 0.425, -0.64, 0.08, 0, s * Math.PI / 2);

    const knee = new THREE.Group();
    knee.position.y = -TH;
    hip.add(knee);
    place(knee, P(cylX(0.24, 0.56), M.joint));
    for (const x of [-0.3, 0.3]) place(knee, P(cylX(0.13, 0.06, 10), M.trim), x, 0, 0);
    // Big knee blade jutting forward and up, and a spur raking back off the joint
    place(knee, P(blade([[0.04, -0.52], [0.48, -0.26], [0.76, 0.38], [0.58, 0.92], [0.36, 0.38], [0.1, 0.08]], 0.54, [1, 1], [1, 0.32]), M.armor,
      { all: B.plainA }));
    place(knee, P(blade([[-0.16, 0.2], [-0.98, 0.5], [-0.86, 0.32], [-0.3, -0.22]], 0.16, [0.3, 1]), M.armor, { all: B.plainA }));
    this.pistons.push(new Piston(hip, new V3(s * 0.22, -0.5, -0.3), knee, new V3(s * 0.22, -0.45, -0.32), 0.06, M));

    // Shin: long, pinched thin through the middle
    const SH = this.LEG.shin;
    place(knee, P(loft([
      { y: -0.02, w: 0.6, d: 0.76, c: 0.16, z: -0.08 },
      { y: -0.7, w: 0.6, d: 0.84, c: 0.17, z: -0.16 },
      { y: -1.5, w: 0.38, d: 0.48, c: 0.11, z: -0.08 },
      { y: -SH + 0.36, w: 0.32, d: 0.38, c: 0.09, z: -0.02 },
      { y: -SH + 0.08, w: 0.38, d: 0.44, c: 0.1, z: 0 },
    ]), M.second, { all: B.plainB, x: B.sideVents }));
    // Front shin blade with the tall vented panel from the sheet
    place(knee, P(blade([[0.24, -0.12], [0.46, -0.55], [0.34, -1.6], [0.18, -SH + 0.3], [0.1, -1.3], [0.1, -0.22]], 0.46, [1, 1], [0.45, 1]), M.armor,
      { all: B.plainA }));
    this.plate(knee, 'shinPlate', 0.24, 0, -1.0, 0.44, 0.1);
    // Big calf fin swept back, with the verniers tucked under its root
    place(knee, P(blade([[-0.3, -0.22], [-1.08, -0.46], [-1.12, -0.6], [-0.62, -1.18], [-0.32, -1.22]], 0.24, [0.3, 1]), M.armor, { all: B.plainA }));
    const bayY = -1.4;
    place(knee, P(chamferBox(0.34, 0.36, 0.1, 0.04), M.frame, { all: B.ventDark }), 0, bayY, -0.36);
    const calfThr = [];
    for (const x of [-0.08, 0.08]) {
      const t = new Thruster(knee, new V3(x, bayY + 0.04, -0.4), new V3(0, -0.85, -0.6), 0.1, this.glowTex);
      calfThr.push(t);
      this.thrusters.calf.push(t);
    }
    for (const [hy, open] of [[bayY + 0.2, 1.1], [bayY + 0.0, 1.5]]) {
      const pivot = new THREE.Group();
      pivot.position.set(0, hy, -0.44);
      knee.add(pivot);
      place(pivot, P(chamferBox(0.38, 0.2, 0.05, 0.03), M.armor, { all: B.plainA, nz: B.hot }), 0, -0.1, 0);
      for (const t of calfThr) t.flaps.push({ pivot, open });
    }

    const mount = new THREE.Group();
    mount.position.set(s * 0.3, -1.05, -0.06);
    mount.rotation.z = -s * Math.PI / 2;
    knee.add(mount);

    const ankle = new THREE.Group();
    ankle.position.y = -SH;
    knee.add(ankle);
    place(ankle, P(new THREE.SphereGeometry(0.2, 14, 10), M.trim));
    place(ankle, P(loft([{ y: 0.3, w: 0.42, d: 0.5, c: 0.1 }, { y: -0.1, w: 0.5, d: 0.6, c: 0.12 }]), M.second, { all: B.plainB }));
    // Talon foot: long center blade, splayed side claws and a raised heel blade
    place(ankle, P(blade([[-0.14, -0.06], [0.3, -0.12], [1.14, -0.47], [1.16, -0.55], [-0.24, -0.55]], 0.44, [1, 0.35]), M.armor,
      { all: B.plainA, y: B.plainB }));
    for (const sd of [-1, 1]) {
      const toe = place(ankle, P(blade([[0, -0.22], [0.7, -0.47], [0.72, -0.55], [0, -0.55]], 0.15, [1, 0.35]), M.second,
        { all: B.plainB }), sd * 0.22, 0, 0.1);
      toe.rotation.y = sd * 0.36;
    }
    place(ankle, P(blade([[0.04, -0.08], [-0.22, 0.08], [-0.96, -0.46], [-0.9, -0.56], [0.04, -0.55]], 0.26, [0.3, 1]), M.armor,
      { all: B.plainA }));
    place(ankle, P(chamferBox(0.48, 0.04, 1.28, 0.02), M.joint), 0, -0.535, 0.18);
    this.thrusters.sole.push(new Thruster(ankle, new V3(0, -0.36, 0.22), new V3(0, -1, -0.15), 0.15, this.glowTex));

    return { s, hip, knee, ankle, mount };
  }

  buildTorso() {
    const M = this.mats;
    const waist = (this.waist = new THREE.Group());
    waist.position.y = 0.3;
    waist.rotation.order = 'YXZ';
    this.body.add(waist);
    // Exposed spine with gold struts and a small belly plate
    place(waist, P(new THREE.CylinderGeometry(0.3, 0.36, 0.72, 12), M.joint), 0, 0.2, -0.04);
    for (const sd of [-1, 1]) place(waist, P(new THREE.CylinderGeometry(0.04, 0.04, 0.64, 8), M.trim), sd * 0.24, 0.24, 0.24, 0, 0, sd * 0.12);
    place(waist, P(loft([{ y: 0.44, w: 0.56, d: 0.26, c: 0.07, z: 0.3 }, { y: 0.02, w: 0.36, d: 0.22, c: 0.06, z: 0.27 }]), M.armor, { all: B.plainA }));

    const chest = (this.chest = new THREE.Group());
    chest.position.y = 0.5;
    waist.add(chest);
    // Core: narrow at the waist, broad and deep across the shoulders
    place(chest, P(loft([
      { y: 0.0, w: 0.96, d: 0.8, c: 0.18, z: -0.08 },
      { y: 0.55, w: 1.8, d: 1.2, c: 0.3, z: -0.1 },
      { y: 1.1, w: 2.12, d: 1.26, c: 0.32, z: -0.14 },
      { y: 1.36, w: 1.5, d: 0.96, c: 0.26, z: -0.2 },
    ]), M.second, { all: B.plainB, x: B.sideVents }));
    // Arrowhead chest plates that sweep back to the shoulders
    for (const sd of [-1, 1]) {
      const g = new THREE.Group();
      g.position.set(0, 0, 0.66);
      g.rotation.y = sd * 0.34;
      chest.add(g);
      place(g, P(frontPrism(mirror([[0.03, 0.34], [0.68, 0.48], [1.1, 0.9], [1.05, 1.28], [0.36, 1.38], [0.03, 1.2]], sd), 0.16, 0.03),
        M.armor, { all: B.plainA }));
      place(g, P(frontPrism(mirror([[0.56, 0.6], [0.98, 0.94], [0.94, 1.0], [0.52, 0.68]], sd), 0.04, 0.005), M.trim), 0, 0, 0.09);
    }
    // Center keel and a V plate pointing down to the waist
    place(chest, P(blade([[0.0, 0.32], [0.16, 0.52], [0.12, 0.98], [0.0, 1.08]], 0.14, [1, 0.5]), M.second, { all: B.plainA }), 0, 0, 0.7);
    place(chest, P(frontPrism([[-0.48, 0.42], [0.48, 0.42], [0.26, 0.02], [0, -0.3], [-0.26, 0.02]], 0.14, 0.03), M.armor, { all: B.plainA }), 0, 0, 0.6);
    place(chest, P(chamferBox(0.06, 0.06, 0.04, 0.01), M.eye), 0, 0.2, 0.68).userData.noOutline = true;
    for (const sd of [-1, 1]) {
      // Raised collar plates flanking the head
      place(chest, P(blade([[0.36, 0], [0.26, 0.24], [-0.08, 0.4], [-0.42, 0.3], [-0.4, 0]], 0.24, [1, 1], [1, 0.5]), M.armor,
        { all: B.plainA }), sd * 0.7, 1.26, -0.04);
      // Heat-sink fins on the side torso
      for (let f = 0; f < 4; f++) place(chest, P(chamferBox(0.14, 0.42, 0.03, 0.015), M.joint), sd * 0.98, 0.6, -0.18 - f * 0.08);
    }

    // Back weapon mounts sit on top of the booster pack
    for (const [key, s] of [['shoulderR', -1], ['shoulderL', 1]]) {
      const m = new THREE.Group();
      m.position.set(s * 0.84, 1.36, -0.96);
      m.rotation.x = -0.12;
      chest.add(m);
      this.mounts[key] = m;
    }
  }

  buildHead() {
    const M = this.mats;
    const head = (this.head = new THREE.Group());
    head.position.set(0, 1.36, 0.56);
    head.scale.setScalar(1.15);
    head.rotation.order = 'YXZ';
    this.chest.add(head);
    // An armor plate given as a [z, y] side profile, turned about its pivot so the
    // pair hugs the skull: yaw draws the fronts together, roll leans the tops in.
    const plate = (parent, sd, pts, [pz, py], x, yaw, roll, w = 0.07, mat = M.armor) =>
      place(parent, P(blade(pts.map(([z, y]) => [z - pz, y - py]), w, [1, 0.5], [1, 0.6]), mat, { all: B.plainA }),
        sd * x, py, pz, 0, -sd * yaw, sd * roll);
    const throat = new THREE.MeshBasicMaterial({ color: 0x5c0d14, toneMapped: false });
    const iris = new THREE.MeshBasicMaterial({ color: 0xffa04a, toneMapped: false });

    place(head, P(new THREE.CylinderGeometry(0.14, 0.18, 0.36, 10), M.joint), 0, 0.02, -0.16);
    // Skull: a dark wedge leaning forward to a prow over the mouth. The armor
    // plates layer over it, and the gaps between them show through dark.
    place(head, P(loftZ([
      { z: -0.16, w: 0.38, h: 0.56, y: 0.3, c: 0.12 },
      { z: 0.2, w: 0.38, h: 0.52, y: 0.28, c: 0.12 },
      { z: 0.5, w: 0.2, h: 0.3, y: 0.24, c: 0.07 },
      { z: 0.64, w: 0.04, h: 0.06, y: 0.27, c: 0.015 },
    ]), M.joint));
    // Ridge over the prow and back across the crown
    place(head, P(blade([[0.67, 0.28], [0.5, 0.52], [0.3, 0.68], [0.0, 0.78], [-0.3, 0.82], [-0.14, 0.6], [0.2, 0.48], [0.44, 0.26]], 0.2, [1, 0.45]),
      M.armor, { all: B.plainA }));
    // Maw: a dim red throat behind the teeth, with a hot seam at its core
    place(head, P(sidePrism([[0.46, 0.05], [-0.02, 0.05], [-0.02, -0.08], [0.36, -0.1]], 0.12, 0.01), throat));
    place(head, new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.014, 0.34), M.sensor), 0, -0.01, 0.18);
    for (const sd of [-1, 1]) {
      // Prow: an arrowhead plate forming the front of the face
      const prow = plate(head, sd, [[0.66, 0.28], [0.52, 0.48], [0.36, 0.62], [0.14, 0.68], [0.08, 0.5], [0.2, 0.3], [0.3, 0.1], [0.46, 0.02]], [0.36, 0.34], 0.1, 0.3, 0.5, 0.09);
      place(prow, new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.03, 0.012), M.sensor), sd * 0.04, -0.02, 0.06);
      // Crest: plates layered up and back over the skull, ending in swept fins,
      // over a temple plate that fills in behind the prow
      const crest = plate(head, sd, [[0.44, 0.46], [0.28, 0.64], [0.06, 0.8], [-0.32, 0.92], [-0.14, 0.66], [0.02, 0.56], [0.2, 0.5]], [0.1, 0.64], 0.13, 0.3, 0.4, 0.09);
      place(crest, new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.014, 0.07), M.sensor), sd * 0.04, -0.05, 0.08, -0.6, 0, 0);
      plate(head, sd, [[0.38, 0.32], [0.18, 0.5], [-0.08, 0.62], [-0.44, 0.66], [-0.26, 0.48], [-0.12, 0.38], [0.12, 0.32]], [0.02, 0.46], 0.2, 0.34, 0.3, 0.09);
      plate(head, sd, [[0.52, 0.28], [0.4, 0.44], [0.2, 0.56], [-0.02, 0.58], [0.06, 0.42], [0.2, 0.32], [0.36, 0.26]], [0.24, 0.42], 0.17, 0.25, 0.3, 0.08);
      // Brow overhanging the eye, with a hot seam along its lower edge
      const brow = plate(head, sd, [[0.48, 0.2], [0.3, 0.3], [0.0, 0.36], [-0.26, 0.4], [-0.1, 0.28], [0.2, 0.2]], [0.1, 0.28], 0.24, 0.25, 0.2);
      place(brow, new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.012, 0.3), M.sensor), sd * 0.035, -0.075, 0.18, 0.18, 0, 0);
      // Cheek guard behind the eye, over the jaw hinge
      plate(head, sd, [[0.2, 0.1], [0.06, 0.18], [-0.1, 0.3], [-0.36, 0.36], [-0.26, 0.12], [-0.12, -0.04], [0.12, -0.02]], [0.0, 0.14], 0.25, 0.18, -0.1, 0.09);
      // Nape: plates closing over the back of the skull in a V
      place(head, P(frontPrism(mirror([[0, 0.02], [0.24, 0.08], [0.26, 0.4], [0.12, 0.62], [0, 0.6]], sd), 0.07, 0.02), M.armor, { all: B.plainA }),
        0, 0, -0.17, -0.1, sd * 0.5, 0);
      // Fangs along the upper jaw
      for (const z of [0.22, 0.32, 0.42]) {
        place(head, P(new THREE.ConeGeometry(0.024, 0.08, 4), M.frame, { all: B.mechA }), sd * (0.15 - (z - 0.2) * 0.3), 0.02, z, Math.PI, 0, 0);
      }
      // Eye: a slanted slit burning red deep under the brow, with a glint at its core
      const eye = new THREE.Group();
      eye.position.set(sd * 0.235, 0.14, 0.36);
      eye.rotation.y = -sd * 0.3;
      eye.scale.setScalar(1.15);
      head.add(eye);
      place(eye, P(sidePrism([[0.2, -0.05], [0.0, 0.03], [-0.16, 0.08], [-0.08, 0.0], [0.06, -0.055]], 0.04, 0.01), M.joint));
      place(eye, P(sidePrism([[0.16, -0.04], [-0.02, 0.025], [-0.14, 0.065], [-0.07, 0.0], [0.05, -0.045]], 0.03, 0.004), M.sensor), sd * 0.01, 0, 0);
      place(eye, P(sidePrism([[0.07, -0.018], [-0.02, 0.016], [-0.07, 0.03], [-0.03, -0.004]], 0.03, 0.004), iris), sd * 0.016, 0, 0);
      place(eye, new THREE.Mesh(new THREE.BoxGeometry(0.01, 0.012, 0.03), M.eye), sd * 0.03, 0.006, -0.012, 0.45, 0, 0);
      const glow = new THREE.Sprite(new THREE.SpriteMaterial({
        map: this.glowTex, color: 0xff3a30, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, toneMapped: false, opacity: 0.7,
      }));
      glow.scale.setScalar(0.42);
      glow.renderOrder = 6;
      place(eye, glow, sd * 0.03, 0, 0.02);
    }

    // Lower jaw, hinged under the cheeks and hanging open
    const jaw = new THREE.Group();
    jaw.position.set(0, 0.0, -0.02);
    jaw.rotation.x = 0.18;
    head.add(jaw);
    place(jaw, P(loftZ([
      { z: -0.06, w: 0.34, h: 0.12, y: -0.06, c: 0.04 },
      { z: 0.42, w: 0.1, h: 0.06, y: -0.04, c: 0.02 },
    ]), M.joint));
    for (const sd of [-1, 1]) {
      plate(jaw, sd, [[0.46, -0.02], [0.2, 0.0], [-0.06, 0.0], [-0.1, -0.1], [0.1, -0.16], [0.3, -0.1]], [0.17, -0.06], 0.13, 0.25, -0.1);
      for (const z of [0.2, 0.3, 0.4]) place(jaw, P(new THREE.ConeGeometry(0.02, 0.06, 4), M.frame, { all: B.mechA }), sd * (0.13 - (z - 0.17) * 0.25), 0.01, z);
    }
    // Pointed chin hanging under the jaw
    place(jaw, P(blade([[0.44, -0.04], [0.3, -0.1], [0.22, -0.34], [0.1, -0.2], [-0.02, -0.1]], 0.12, [1, 0.4]), M.armor, { all: B.plainA }));

    // Red hydraulic rams brace the head against the collar plates
    for (const sd of [-1, 1]) {
      this.pistons.push(new Piston(this.chest, new V3(sd * 0.5, 1.3, 0.0), head, new V3(sd * 0.19, 0.12, -0.1), 0.05, M, M.red));
    }
  }

  buildArm(s) {
    const M = this.mats;
    const sh = new THREE.Group();
    sh.position.set(s * 1.32, 1.0, -0.04);
    sh.rotation.order = 'YXZ';
    this.chest.add(sh);
    place(sh, P(new THREE.SphereGeometry(0.3, 14, 10), M.joint));
    // Shoulder block with a fin sweeping up and back
    const pauldron = new THREE.Group();
    pauldron.position.set(s * 0.3, 0.12, 0);
    sh.add(pauldron);
    // Faceted dome capping the joint, with a lip that curls down in front of the arm
    const dome = warp(new THREE.SphereGeometry(1, 9, 6), (v) => {
      v.set(v.x * 0.64, v.y * 0.5, v.z * 0.8);
      if (v.y < -0.1) v.y = -0.1 + (v.y + 0.1) * 0.35;  // flatten the underside
      v.z += Math.max(0, v.y) * 0.25;                  // lean the crown forward
    });
    place(pauldron, P(dome, M.armor, { all: B.plainA }), s * 0.1, 0.06, 0);
    place(pauldron, P(blade([[0.42, 0.22], [0.86, 0.02], [0.92, -0.52], [0.7, -0.8], [0.58, -0.3], [0.3, -0.02]], 0.9, [1, 0.7], [0.6, 1]), M.armor,
      { all: B.plainA }), s * 0.12, 0, 0);
    // Layered outer plate carrying a cut-out panel from the sheet
    place(pauldron, P(blade([[0.62, -0.08], [0.32, 0.26], [-0.5, 0.2], [-0.72, -0.26], [-0.2, -0.52], [0.46, -0.56]], 0.08, [0.6, 1]), M.second,
      { all: B.plainA }), s * 0.66, -0.34, 0);
    if (s > 0) this.plate(pauldron, 'slash', 0.44, s * 0.705, -0.36, -0.02, 0, s * Math.PI / 2);
    else this.plate(pauldron, 'e07', 0.5, s * 0.705, -0.36, -0.02, 0, s * Math.PI / 2);
    // Fin rising off the back of the shoulder
    place(pauldron, P(blade([[0.0, 0.0], [-0.46, 0.3], [-1.0, 0.92], [-0.86, 0.5], [-0.36, -0.08]], 0.08, [0.4, 1]), M.armor, { all: B.plainA }),
      s * 0.18, 0.52, -0.2);
    place(pauldron, P(cylX(0.1, 0.46, 10), M.trim), s * 0.14, -0.22, 0.34);

    // Upper arm: frame strut with a light shell
    place(sh, P(new THREE.CylinderGeometry(0.15, 0.15, 0.9, 10), M.joint), 0, -0.5, 0);
    place(sh, P(loft([{ y: -0.34, w: 0.4, d: 0.46, c: 0.1 }, { y: -0.82, w: 0.44, d: 0.5, c: 0.11 }]), M.second, { all: B.plainB }), s * 0.04, 0, 0);

    const elbow = new THREE.Group();
    elbow.position.y = -1.0;
    sh.add(elbow);
    place(elbow, P(cylX(0.2, 0.48), M.joint));
    for (const x of [-0.26, 0.26]) place(elbow, P(cylX(0.11, 0.05, 10), M.trim), x, 0, 0);
    // Heavy forearm, widest at mid-length, with a guard jutting back past the elbow
    place(elbow, P(loft([
      { y: -0.04, w: 0.5, d: 0.58, c: 0.12, z: -0.02 },
      { y: -0.5, w: 0.66, d: 0.8, c: 0.16, z: 0.02 },
      { y: -1.02, w: 0.6, d: 0.72, c: 0.15, z: 0.02 },
      { y: -1.18, w: 0.46, d: 0.56, c: 0.12 },
    ]), M.armor, { all: B.plainA }));
    // Outer blade plate running the forearm's length and raking back past the elbow
    place(elbow, P(blade([[0.38, -0.12], [0.44, -0.92], [0.2, -1.18], [-0.42, -1.02], [-0.7, 0.26], [-0.34, 0.3]], 0.1, [0.5, 1]), M.armor,
      { all: B.plainA }), s * 0.36, 0, 0);
    if (s < 0) this.plate(elbow, 'r07', 0.34, s * 0.415, -0.58, 0.0, 0, s * Math.PI / 2);
    else this.plate(elbow, 'redPlate', 0.19, s * 0.415, -0.56, 0.0, 0, s * Math.PI / 2);
    // Elbow hydraulics
    this.pistons.push(new Piston(sh, new V3(0, -0.42, 0.24), elbow, new V3(0, -0.3, 0.32), 0.055, M));

    const shieldMount = new THREE.Group();
    shieldMount.position.set(s * 0.48, -0.55, 0.04);
    {
      const Z = new V3(s, 0, 0), Y = new V3(0, 0, 1), X = new V3().crossVectors(Y, Z);
      shieldMount.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(X, Y, Z));
    }
    shieldMount.scale.setScalar(0.8);
    elbow.add(shieldMount);

    const hand = new THREE.Group();
    hand.position.set(0, -1.24, 0.02);
    elbow.add(hand);
    place(hand, P(chamferBox(0.36, 0.38, 0.44, 0.07), M.joint), 0, -0.16, 0);
    place(hand, P(chamferBox(0.34, 0.18, 0.44, 0.05), M.joint), 0, -0.38, 0.06, 0.35);
    place(hand, P(chamferBox(0.38, 0.05, 0.1, 0.02), M.trim), 0, -0.08, 0.2);
    place(hand, P(chamferBox(0.11, 0.26, 0.13, 0.03), M.joint), -s * 0.18, -0.23, 0.18, 0.3);
    const mount = new THREE.Group();
    mount.position.set(0, -0.26, 0.02);
    mount.rotation.x = Math.PI / 2;
    hand.add(mount);
    return { s, sh, pauldron, elbow, hand, mount, shieldMount };
  }

  buildBackpack() {
    const M = this.mats;
    const bp = new THREE.Group();
    bp.position.set(0, 0.72, -0.66);
    this.chest.add(bp);
    this.backpack = bp;
    // Booster pack
    place(bp, P(loft([
      { y: 0.62, w: 1.2, d: 0.5, c: 0.14, z: -0.2 },
      { y: 0.05, w: 1.36, d: 0.62, c: 0.18, z: -0.26 },
      { y: -0.38, w: 1.1, d: 0.52, c: 0.16, z: -0.22 },
    ]), M.armor, { all: B.plainA, x: B.vent }));
    place(bp, P(chamferBox(0.54, 0.72, 0.1, 0.06), M.second, { all: B.mechA }), 0, 0.12, -0.56);
    this.plate(bp, 'hotPanel', 0.36, 0, 0.12, -0.62, 0, Math.PI);

    for (const s of [-1, 1]) {
      // Stabilizer fins sweeping back and out
      const wing = new THREE.Group();
      wing.position.set(s * 0.56, 0.3, -0.4);
      wing.rotation.set(0.2, s * 0.35, -s * 1.12);
      bp.add(wing);
      place(wing, P(blade([[0.1, 0.0], [-0.42, 0.32], [-1.5, 0.92], [-1.36, 0.58], [-0.4, -0.2]], 0.08, [0.4, 1]), M.armor, { all: B.plainA }));
      place(wing, P(blade([[-0.5, 0.2], [-1.3, 0.7], [-1.26, 0.62], [-0.5, 0.12]], 0.1, [0.5, 1]), M.trim));

      // Main thruster housing under the pack's lower corner
      const hx = s * 0.4;
      place(bp, P(loft([
        { y: -0.2, w: 0.54, d: 0.68, c: 0.14, z: -0.36 },
        { y: -0.62, w: 0.58, d: 0.72, c: 0.16, z: -0.42 },
        { y: -0.84, w: 0.48, d: 0.58, c: 0.14, z: -0.44 },
      ]), M.second, { x: B.hot, all: B.plainA }), hx, 0, 0);
      place(bp, P(chamferBox(0.6, 0.1, 0.74, 0.04), M.joint), hx, -0.36, -0.42);
      const dir = new V3(0, -1, -0.45).normalize();
      const mountPos = new V3(hx, -0.84, -0.6);
      const ring = place(bp, P(new THREE.CylinderGeometry(0.34, 0.38, 0.12, 16), M.joint), mountPos.x, mountPos.y, mountPos.z);
      ring.quaternion.setFromUnitVectors(new V3(0, -1, 0), dir);
      place(bp, P(new THREE.CylinderGeometry(0.05, 0.05, 0.5, 8), M.trim), hx + s * 0.3, -0.42, -0.62, 0.3, 0, 0);
      this.thrusters.main.push(new Thruster(bp, mountPos.clone().addScaledVector(dir, 0.02), dir, 0.44, this.glowTex, {
        actuators: [new V3(hx + 0.3, -0.7, -0.5), new V3(hx - 0.3, -0.7, -0.5), new V3(hx, -0.72, -0.82)],
      }));

      // Vernier pods on the pack's outer corners
      const vx = s * 0.72;
      place(bp, P(loft([{ y: 0.4, w: 0.24, d: 0.42, c: 0.07, z: -0.3 }, { y: 0.02, w: 0.28, d: 0.48, c: 0.08, z: -0.34 }]), M.second,
        { all: B.plainA, x: B.ventB }), vx, 0, 0);
      this.thrusters.vern.push(new Thruster(bp, new V3(vx, 0.2, -0.6), new V3(s * 0.25, 0.05, -1), 0.16, this.glowTex));
    }

    this.thrustLight = new THREE.PointLight(0x8fb8ff, 0, 22, 1.8);
    this.thrustLight.position.set(0, -1.6, -0.9);
    bp.add(this.thrustLight);
  }

  allThrusters() {
    const t = this.thrusters;
    return [...t.main, ...t.vern, ...t.calf, ...t.sole];
  }

  // ---- weapons -------------------------------------------------------------

  attach(slot, obj) {
    const m = this.mounts[slot];
    if (!m) return;
    for (const c of [...m.children]) m.remove(c);
    if (obj) m.add(obj);
  }

  // ---- animation -----------------------------------------------------------

  legPose(L, hip, knee, splay, yaw) {
    L.hip.rotation.set(hip, L.s * yaw, L.s * splay);
    L.knee.rotation.set(knee, 0, 0);
  }

  /** How far below the body origin a leg's ankle sits, through the real joint transforms. */
  drop(L) {
    L.knee.updateMatrix(); L.hip.updateMatrix(); this.pelvis.updateMatrix();
    _leg.copy(L.ankle.position).applyMatrix4(L.knee.matrix).applyMatrix4(L.hip.matrix).applyMatrix4(this.pelvis.matrix);
    return -_leg.y;
  }

  /** Two-bone IK: aim the hip and bend the knee so the ankle reaches `target` (pelvis space). */
  solveLegIK(L, target, pole) {
    const T = this.LEG.thigh, S = this.LEG.shin;
    const V = _ga.subVectors(target, L.hip.position);
    const D = clamp(V.length(), Math.abs(T - S) + 0.05, T + S - 0.03);
    const k = Math.acos(clamp((D * D - T * T - S * S) / (2 * T * S), -1, 1));
    L.knee.rotation.set(k, 0, 0);
    // Hip-to-ankle line and knee direction in the leg's own frame...
    const al = _gb.set(0, -T - S * Math.cos(k), -S * Math.sin(k)).normalize();
    const pl = _gc.set(0, -T, 0);
    pl.addScaledVector(al, -pl.dot(al)).normalize();
    // ...and where they need to point
    const A = V.normalize();
    const Pp = _gd.copy(pole).addScaledVector(A, -pole.dot(A)).normalize();
    _m1.makeBasis(A, Pp, _ge.crossVectors(A, Pp));
    _m2.makeBasis(al, pl, _gf.crossVectors(al, pl)).transpose();
    L.hip.quaternion.setFromRotationMatrix(_m1.multiply(_m2));
  }

  /** Turn the ankle so the foot faces world `yaw`, pitched toe-down by `pitch`. Returns the local quaternion in `out`. */
  footQuat(L, yaw, pitch, out) {
    L.knee.updateWorldMatrix(true, false);
    L.knee.getWorldQuaternion(_q1).invert();
    _q2.setFromEuler(_eu.set(pitch, yaw, 0, 'YXZ'));
    return out.multiplyQuaternions(_q1, _q2);
  }

  /**
   * Advance the gait: choose footholds, run swings and touchdowns. Updates
   * this.feet[i].cur (current ground point), .lift and .pitch, and the body's
   * walk motion. Returns the index of a foot that just landed, or -1.
   */
  stepFeet(dt, st, plant) {
    if (!this.feet) {
      this.gaitPhase = 0;
      this.walking = false;
      this.feet = [0, 1].map(() => ({ pos: new V3(), from: new V3(), to: new V3(), cur: new V3(), swing: false, t: 0, late: 0, lift: 0, pitch: 0, init: false }));
    }
    const F = this.feet, w = this.w;
    const vel = st.vel || _ga.set(0, 0, 0);
    const vx = vel.x, vz = vel.z;
    const speed = Math.hypot(vx, vz);
    const heading = (st.bodyYaw || 0) + w.legYaw;
    const ch = Math.cos(heading), sh = Math.sin(heading);
    const rp = this.root.position, ground = st.ground ?? rp.y;
    // size: a frame scaled at its root (PontifexMech.SIZE); footholds are world points, so they scale with it
    const S = this.size || 1, IDLE = this.constructor.IDLE_FEET;
    const home = (i, idle, out) => {
      const ox = (idle ? IDLE[i].x : LEG_SIDE[i] * this.GAIT.homeX) * S, oz = (idle ? IDLE[i].z : 0) * S;
      return out.set(rp.x + ox * ch + oz * sh, ground, rp.z - ox * sh + oz * ch);
    };
    for (let i = 0; i < 2; i++) if (!F[i].init) { home(i, true, F[i].pos); F[i].init = true; }

    // Walk or stand, with hysteresis
    if (!this.walking && speed > 0.9 && plant > 0.5) {
      this.walking = true;
      // Lead with a foot already in the air, else the one furthest from where it needs to be
      let lead = 0, best = -1;
      for (let i = 0; i < 2; i++) {
        if (F[i].swing) { lead = i; best = Infinity; break; }
        const e = home(i, false, _gb).set(_gb.x + vx * 0.4, ground, _gb.z + vz * 0.4).distanceTo(F[i].pos);
        if (e > best) { best = e; lead = i; }
      }
      const s0 = F[lead].swing ? F[lead].t : 0;
      this.gaitPhase = ((s0 * this.GAIT.swing - lead * 0.5) % 1 + 1) % 1;
    } else if (this.walking && (speed < 0.45 || plant < 0.5)) this.walking = false;

    let step = -1;
    const cycle = 1 / (0.5 + 0.11 * speed); // seconds per full cycle (two steps)
    if (plant < 0.5) {
      // Airborne or dashing: the legs follow the canned pose; keep footholds under the hips for landing
      for (let i = 0; i < 2; i++) { F[i].swing = false; F[i].late = 0; home(i, true, F[i].pos); }
    } else if (this.walking) {
      this.gaitPhase = (this.gaitPhase + dt / cycle) % 1;
      for (let i = 0; i < 2; i++) {
        const f = F[i];
        const phi = (this.gaitPhase + i * 0.5) % 1;
        const inSwing = phi < this.GAIT.swing;
        if (inSwing && !f.swing) { f.swing = true; f.from.copy(f.pos); }
        if (f.swing && inSwing) {
          f.t = phi / this.GAIT.swing;
          // Land ahead of the hip by half a stance's travel, so the foot passes under it mid-stance
          const lead = cycle * this.GAIT.swing * (1 - f.t) + cycle * (1 - this.GAIT.swing) * 0.5;
          home(i, false, f.to);
          f.to.x += vx * lead; f.to.z += vz * lead;
        } else if (f.swing) {
          // Touchdown on the spot the swing was already heading for
          f.t = 1; f.swing = false; f.pos.copy(f.to); step = i;
        }
        f.late = inSwing ? 0 : (phi - this.GAIT.swing) / (1 - this.GAIT.swing);
      }
    } else {
      // Standing: finish a step in progress, then re-step a foot that strayed from its spot
      for (let i = 0; i < 2; i++) {
        const f = F[i];
        f.late = 0;
        if (f.swing) {
          f.t = Math.min(1, f.t + dt / this.GAIT.settleTime);
          home(i, true, f.to);
          if (f.t >= 1) { f.swing = false; f.pos.copy(f.to); step = i; }
        }
      }
      if (!F[0].swing && !F[1].swing) {
        let worst = -1, err = this.GAIT.settle;
        for (let i = 0; i < 2; i++) {
          const e = home(i, true, _gb).distanceTo(F[i].pos);
          if (e > err) { err = e; worst = i; }
        }
        if (worst >= 0) { const f = F[worst]; f.swing = true; f.t = 0; f.from.copy(f.pos); }
      }
    }

    // Foot paths: an arcing swing with toe-off and heel strike; planted feet peel the heel before lifting
    for (let i = 0; i < 2; i++) {
      const f = F[i];
      let pitch, lift = 0;
      if (f.swing) {
        const s = f.t, e = s * s * (3 - 2 * s);
        f.cur.lerpVectors(f.from, f.to, e);
        const h = this.walking ? 0.36 + 0.04 * speed : 0.3;
        lift = h * Math.pow(Math.sin(Math.PI * s), 0.8);
        pitch = 0.5 * Math.pow(1 - s, 3) - 0.32 * Math.sin(Math.PI * clamp((s - 0.4) / 0.62, 0, 1));
      } else {
        f.cur.copy(f.pos);
        pitch = 0.45 * smoothstep(0.72, 1, f.late);
      }
      f.pitch += (pitch - f.pitch) * (1 - Math.exp(-dt * 30));
      f.lift = lift;
    }
    this.walkSpeed = speed;
    return step;
  }

  /**
   * st: {
   *   phase, gait (0..1), air (0/1), dash (0/1), crouch (0..1), legYaw,
   *   aimYaw (torso twist relative to root), aimPitch,
   *   aim: [right, left] 0..1, recoil: [r, l], reload: [r, l], shield (0/1),
   *   thrust: { main, vern, calf, sole }, time
   * }
   * Returns body height above feet so the caller can place the mech.
   */
  animate(dt, st) {
    const w = this.w;
    w.gait = damp(w.gait, st.gait, 8, dt);
    w.air = damp(w.air, st.air, 7, dt);
    w.dash = damp(w.dash, st.dash, 6, dt);
    w.crouch = damp(w.crouch, st.crouch, 16, dt);
    w.legYaw = damp(w.legYaw, st.legYaw, 7, dt);
    w.twist = damp(w.twist, st.aimYaw, 14, dt);
    w.shield = damp(w.shield, st.shield ? 1 : 0, 9, dt);
    for (let i = 0; i < 2; i++) {
      w.aim[i] = damp(w.aim[i], st.aim[i], st.aim[i] > w.aim[i] ? 11 : 4, dt);
      w.reload[i] = damp(w.reload[i], st.reload[i] ? 1 : 0, 8, dt);
      w.recoil[i] = st.recoil[i];
      // The kick's running level: under sustained fire (a beam held on, a machine gun) the lift rides on top of it,
      // so the muzzle shakes about the aim line instead of sitting above it
      w.kick[i] += (w.recoil[i] - w.kick[i]) * (1 - Math.exp(-4 * dt));
    }
    const g = w.gait, t = st.time;
    // How much of the standing idle stance shows through
    const idle = (1 - g) * (1 - w.air) * (1 - w.dash) * (1 - w.crouch);

    // --- legs ---
    const plant = (1 - w.air) * (1 - w.dash); // 1 when the feet belong to the ground
    const blendFK = 1 - plant;
    const step = this.stepFeet(dt, st, plant);
    w.walk = damp(w.walk || 0, this.walking ? clamp(this.walkSpeed / 7.5, 0.35, 1) : 0, 6, dt);
    const W = w.walk, gp = this.gaitPhase;
    // Body motion over the gait: sink after each footfall and rise at the passing pose,
    // shift weight over the planted foot, twist the hips with the stride
    const u = ((((gp - this.GAIT.swing) % 0.5) + 0.5) % 0.5) / 0.5; // 0 at each footfall
    const bob = -this.GAIT.dip * W * (0.5 + 0.5 * Math.cos(2 * Math.PI * (u - 0.15)));
    const jolt = Math.exp(-u * 9) * W;
    const sway = -0.14 * W * Math.cos(2 * Math.PI * (gp - 0.7));
    const roll = 0.05 * W * Math.cos(2 * Math.PI * (gp - 0.7));
    const hipTwist = -0.1 * W * Math.cos(2 * Math.PI * (gp - 0.9));
    this.armPhase = 2 * Math.PI * (gp - 0.9) + Math.PI / 2;
    const breath = Math.sin(t * 1.5);

    // Canned leg pose for jumps and dashes
    const splay = STANCE.splay + 0.04 * w.air;
    const yaw = STANCE.yaw;
    const fk = [];
    let heightFK = 0;
    if (blendFK > 0.001) {
      for (let i = 0; i < 2; i++) {
        const L = this.legs[i];
        let hip = -0.3, knee = 0.66;
        const airHip = i === 1 ? -0.8 : -0.05, airKnee = i === 1 ? 1.3 : 0.65;
        const dHip = i === 1 ? -0.05 : 0.2, dKnee = i === 1 ? 0.9 : 1.0;
        const a = w.air / Math.max(1e-3, w.air + w.dash);
        hip = airHip * a + dHip * (1 - a) - 0.6 * w.crouch;
        knee = airKnee * a + dKnee * (1 - a) + 1.15 * w.crouch;
        this.legPose(L, hip, knee, splay, yaw);
        heightFK = Math.max(heightFK, this.drop(L) + this.LEG.foot);
        fk.push({ hip, knee, q: L.hip.quaternion.clone() });
      }
    }

    const heightIK = this.GAIT.bodyH - 0.95 * w.crouch + bob + breath * 0.015 * idle;
    const height = blendFK > 0.001 ? heightIK + (heightFK - heightIK) * blendFK : heightIK;
    this.body.position.set(sway * plant, height, 0);
    this.body.rotation.z = 0.03 * idle - roll * 0.3;
    this.pelvis.rotation.set(0, w.legYaw - 0.22 * idle + hipTwist, roll);
    this.root.updateMatrixWorld(true);

    const footYaw = (st.bodyYaw || 0) + w.legYaw;
    for (let i = 0; i < 2; i++) {
      const L = this.legs[i], s = L.s, f = this.feet[i];
      let kIK = 0;
      if (plant > 0.001) {
        // Ankle target: the foothold, raised by the swing arc and by the heel peeling up at toe-off
        _gf.set(f.cur.x, f.cur.y + (this.LEG.foot + f.lift + Math.max(0, Math.sin(f.pitch)) * 0.85) * (this.size || 1), f.cur.z);
        this.pelvis.worldToLocal(_gf);
        _pole.set(s * this.constructor.KNEE_OUT, 0.05, 1).normalize();
        this.solveLegIK(L, _gf, _pole);
        kIK = L.knee.rotation.x;
      }
      if (blendFK > 0.001) {
        const F = fk[i];
        if (plant > 0.001) {
          _q3.copy(L.hip.quaternion);
          L.hip.quaternion.slerpQuaternions(_q3, F.q, blendFK);
          L.knee.rotation.x = kIK + (F.knee - kIK) * blendFK;
        } else {
          L.hip.quaternion.copy(F.q);
          L.knee.rotation.x = F.knee;
        }
      }
      // Foot: flat and pointed slightly outward when planted, pitched through toe-off and heel strike
      if (plant > 0.001) this.footQuat(L, footYaw + s * 0.12, f.pitch, _q3);
      if (blendFK > 0.001) {
        const F = fk[i];
        _q2.setFromEuler(_eu.set(-(F.hip + F.knee) + (0.4 + (F.hip + F.knee)) * w.air * 0.6 + w.dash * 0.25, -s * yaw * 0.6, -s * splay, 'XYZ'));
        if (plant > 0.001) L.ankle.quaternion.slerpQuaternions(_q3, _q2, blendFK);
        else L.ankle.quaternion.copy(_q2);
      } else L.ankle.quaternion.copy(_q3);
      // Front skirt plate follows the thigh
      _gb.set(0, -1, 0).applyQuaternion(L.hip.quaternion);
      this.hipPads[i].rotation.x = Math.min(0, -Math.atan2(_gb.z, -_gb.y)) * 0.45;
    }

    // --- torso ---
    // Hunched forward over the hips, more so when idle
    // The torso counter-twists against the hips and jolts forward on each footfall
    this.waist.rotation.y = clamp(w.twist, -1.1, 1.1) - hipTwist * 0.7 + 0.16 * idle;
    this.waist.rotation.x = 0.26 + w.dash * 0.3 + w.crouch * 0.25 - st.aimPitch * 0.12 + breath * 0.012 + W * 0.08 + jolt * 0.06 + 0.14 * idle;
    this.waist.rotation.z = -0.03 * idle;
    const sweep = Math.pow(Math.sin(t * 0.42), 5) * 0.5 * idle * (1 - w.aim[0]);
    this.head.rotation.y = clamp((st.aimYaw - w.twist) * 0.8, -0.6, 0.6) - 0.12 * idle + sweep;
    this.head.rotation.x = clamp(-st.aimPitch * 0.65, -0.5, 0.45) - (w.dash * 0.25) - this.waist.rotation.x * 0.7 + 0.08 * idle;
    this.head.rotation.z = 0.04 * idle;

    // --- arms ---
    // In the air or a dash the guns come up to a high ready: upper arms forward, elbows bent, barrels level just under
    // the horizon, so a trigger pull only has to lift them onto the target (the arms used to stream out behind, where no
    // gun could fire from). The shield arm holds its guard. Both are set against the waist's lean so they stay level.
    const fly = Math.max(w.air, w.dash), lean = this.waist.rotation.x;
    for (let i = 0; i < 2; i++) {
      const A = this.arms[i], s = A.s;
      const swing = -Math.sin(this.armPhase + (i === 0 ? 0 : Math.PI)) * 0.28 * W * (1 - fly);
      const isShield = i === 1 && st.hasShield;
      let shx = 0.05 + swing, shy = 0, shz = s * (0.2 + 0.16 * idle), elx = isShield ? -1.2 : -0.75;
      // Idle: rifle at low ready across the body; shield arm in a guard
      if (isShield) {
        shx += (-0.42 - shx) * idle; shy += (-s * 0.12 - shy) * idle; elx += (-1.15 - elx) * idle;
      } else {
        shx += (-0.5 - shx) * idle; shy += (-s * 0.34 - shy) * idle; elx += (-0.9 - elx) * idle;
      }
      shx += breath * 0.02 * idle;
      if (isShield) {
        shx += (-0.02 - lean - shx) * fly; shy += (-s * 0.14 - shy) * fly; shz += (s * 0.1 - shz) * fly; elx += (-1.2 - elx) * fly;
      } else {
        shx += (READY.sh - lean - shx) * fly; shy += (-s * READY.in - shy) * fly; shz += (s * 0.1 - shz) * fly; elx += (READY.el - elx) * fly;
      }
      w.hold[i] = Math.max(w.aim[i], fly);
      const a = w.aim[i];
      const aimX = -Math.PI / 2 - st.aimPitch - this.waist.rotation.x + 0.06;
      shx += (aimX - shx) * a;
      shy += (-s * 0.14 - shy) * a;
      shz += (s * 0.05 - shz) * a;
      elx += (-0.12 - elx) * a;
      if (isShield) {
        const b = w.shield;
        shx += (-1.05 - shx) * b;
        shy += (-s * 0.75 - shy) * b;
        elx += (-1.45 - elx) * b;
      }
      const r = w.reload[i];
      shx += (0.15 - shx) * r;
      elx += (-1.7 - elx) * r;
      // (recoil goes on in finishArms(), around the aim solve: folded in before it, so the solve slides the gun back
      // along its line, and a small lift after it)
      A.sh.rotation.set(shx, shy, shz);
      // (whole: the wall guard turns the elbow and the wrist about other axes than their hinges, guardArms)
      A.elbow.rotation.set(elx, 0, 0);
      A.hand.rotation.set(-0.05, 0, 0);
      A.pauldron.rotation.x = -shx * 0.4;
    }

    // --- thrusters ---
    // Main nozzles gimbal to push the way the suit is going: back for a dash, down for a climb.
    const T = this.thrusters, th = st.thrust;
    const mainGimbal = 0.5 * w.dash - 0.22 * w.air * (1 - w.dash);
    const boost = this.thrustBoost || 1;   // a frame can flare its jets (a dash's launch kick)
    for (const x of T.main) { x.gimbalTarget = this.aimNozzle ? this.aimNozzle(x, mainGimbal, st) : mainGimbal; x.set(th.main * boost, t, dt); }
    for (const x of T.vern) x.set(th.vern * boost, t, dt);
    for (const x of T.calf) x.set(th.calf, t, dt);
    for (const x of T.sole) x.set(th.sole, t, dt);
    this.thrustLight.intensity = (th.main + th.sole * 0.4) * 45 * (0.85 + Math.random() * 0.3);

    // Hydraulics follow the joints
    this.root.updateMatrixWorld(true);
    for (const x of T.main) x.updateRams();
    for (const pst of this.pistons) pst.update();

    return { height, step, soft: !this.walking };
  }

  /**
   * Turn each aiming arm at the shoulder so the barrel of the gun it holds runs through st.aimPoint (world space). The
   * pose only points the arms the aim's general way, from the middle of the chest: the guns hang out at the shoulders,
   * off to the side of and below that line, so on their own they fire past the crosshair at an angle.
   * The barrel is a line that passes the shoulder at some offset p (perpendicular to it). Turning the shoulder carries
   * both round, so the barrel has to point along (target - shoulder - p): each pass turns it that way, and since p is
   * short next to the distance to the target the next pass only has p's small swing to make up.
   */
  aimArms(st) {
    const P = st.aimPoint;
    if (!P) return false;
    let fresh = false;
    for (let i = 0; i < 2; i++) {
      // Eased out, so the arm snaps up onto the line and is on it by the time the gun goes off (at an aim of 0.8)
      const a = 1 - (1 - this.w.aim[i]) ** 3, A = this.arms[i], gun = A.mount.children[0];
      if (a < 0.01 || !gun) continue;
      if (!fresh) { this.root.updateMatrixWorld(true); fresh = true; }
      const muz = gun.userData.muzzle || A.mount;
      _aq0.copy(A.sh.quaternion);
      _as.setFromMatrixPosition(A.sh.matrixWorld);
      _at.subVectors(P, _as);
      if (_at.lengthSq() < 9) continue;   // the target is at the shoulder: hold the pose
      for (let k = 0; k < 3; k++) {
        _af.set(0, 0, 1).transformDirection(muz.matrixWorld);
        _ap.setFromMatrixPosition(muz.matrixWorld).sub(_as);
        _ap.addScaledVector(_af, -_ap.dot(_af));          // p: where the barrel's line passes the shoulder
        _ad.subVectors(_at, _ap).normalize();               // the way the barrel must point
        if (_af.dot(_ad) > 0.99999) break;
        // The world turn from the barrel onto that, taken into the shoulder's parent frame
        A.sh.parent.getWorldQuaternion(_aqp);
        _aq.setFromUnitVectors(_af, _ad).premultiply(_aqi.copy(_aqp).invert()).multiply(_aqp);
        A.sh.quaternion.premultiply(_aq);
        A.sh.updateMatrixWorld(true);
      }
      // Weighted by how far the arm is up to aim, and kept within reach
      const turn = 2 * Math.acos(Math.min(1, Math.abs(_aq0.dot(A.sh.quaternion))));
      const t = a * Math.min(1, AIM_REACH / Math.max(turn, 1e-6));
      if (t < 0.999) A.sh.quaternion.slerpQuaternions(_aq0, _aqt.copy(A.sh.quaternion), t);
    }
    return fresh;
  }

  /**
   * After the pose: each gun's recoil kick, then the aim solve. The kick folds the elbow and breaks the wrist, and the
   * solve then turns the shoulder to put the barrel back on the target, so the gun slides back along its own line
   * toward the shoulder instead of flipping up off it. Only a small lift (RECOIL_LIFT) is left on top.
   */
  finishArms(dt, st) {
    const w = this.w;
    let kicked = false;
    for (let i = 0; i < 2; i++) {
      const r = w.recoil[i], A = this.arms[i];
      if (r < 1e-3) continue;
      A.elbow.rotation.x -= r * 0.4;
      A.hand.rotation.x += r * 0.15;
      kicked = true;
    }
    const solved = this.aimArms(st);
    if (kicked) {
      if (!solved) this.root.updateMatrixWorld(true);
      for (let i = 0; i < 2; i++) {
        const A = this.arms[i], gun = A.mount.children[0];
        if (w.recoil[i] < 1e-3 || !gun) continue;
        // About the level line across the barrel, so it is a pitch up whichever way the gun points. Turning at the
        // shoulder also raises the muzzle, which against a near target adds to the angle: scaled down to match
        const muz = (gun.userData.muzzle || A.mount).matrixWorld;
        _af.set(0, 0, 1).transformDirection(muz);
        _ad.crossVectors(_af, _up);
        if (_ad.lengthSq() < 1e-6) continue;
        _ap.setFromMatrixPosition(muz);
        const arm = _as.setFromMatrixPosition(A.sh.matrixWorld).distanceTo(_ap);
        const far = st.aimPoint ? Math.max(1, st.aimPoint.distanceTo(_ap)) : Infinity;
        const lift = Math.min(RECOIL_LIFT_MAX, RECOIL_LIFT * (w.recoil[i] - 0.9 * w.kick[i])) / (1 + arm / far);
        A.sh.parent.getWorldQuaternion(_aqp);
        _aq.setFromAxisAngle(_ad.normalize(), lift).premultiply(_aqi.copy(_aqp).invert()).multiply(_aqp);
        A.sh.quaternion.premultiply(_aq);
      }
    }
    // Last, the guns are kept out of the walls (where the game gives a world to test them against)
    const raised = st.wall ? this.guardArms(dt, st) : false;
    if (!kicked && !solved && !raised) return;
    for (const A of this.arms) if (A.pauldron) A.pauldron.rotation.x = -A.sh.rotation.x * 0.4;
    if (this.afterArms) this.afterArms(dt, st);
    this.root.updateMatrixWorld(true);
    for (const pst of this.pistons) pst.update();
  }

  /**
   * Keep the guns out of the walls. A frame pressed up to a building holds its gun inside it: aimed down the crosshair
   * line (ARM_NEAR in main.js) or at the ready, the barrel is longer than the gap, and a heavy frame's shoulder can be in
   * the wall itself. With the pose final (aimed and kicked), each gun arm is tested against the world, st.wall(origin,
   * unit dir, max) giving the first wall along a ray ({ dist, normal }, or null), from the frame's centreline at shoulder
   * height (always in the open) to the hand, the middle of the gun and the muzzle. Only a gun actually inside something
   * turns the guard on. The arm then moves by the least that holds the gun GUARD_PAD clear: in toward the body at the
   * shoulder for a wall alongside the barrel, the wrist turning the gun back to point the way it did; or, for one across
   * it (or when tucking in can't clear it), up into a high carry, the shoulder swinging up and away about the wall's own
   * level line and the elbow folding with it. Up or in is picked again when the wall turns well past the line between
   * them, or whenever the hold is back to nothing (a frame that went up at a corner and slides on along the wall comes
   * down and in). The guard lets go once the arm's own pose is GUARD_PAD clear; the swing drops back only by more than
   * GUARD_DEAD at a time, and is eased (up or in at 12, back at 6). Returns whether any arm was moved. A guarded arm
   * whose barrel can't reach the aim point fires point-blank (Weapons.muzzleRay).
   */
  guardArms(dt, st) {
    const w = this.w;
    let moved = false;
    this.guardWall = st.wall;
    for (let i = 0; i < 2; i++) {
      const A = this.arms[i], g = this.guard[i], gun = A.mount.children[0], muz = gun && gun.userData.muzzle;
      if (!muz || (i === 1 && st.hasShield)) { w.raise[i] = w.tuck[i] = 0; g.on = false; g.hold = 0; continue; }
      A.sh.parent.updateWorldMatrix(true, false);
      A.sh.updateMatrixWorld(true);
      _ws.setFromMatrixPosition(A.sh.matrixWorld);
      _wc.setFromMatrixPosition(this.root.matrixWorld).setY(_ws.y);
      _we.setFromMatrixPosition(A.elbow.matrixWorld).sub(_ws);
      _wh.setFromMatrixPosition(A.hand.matrixWorld).sub(_ws);
      _wm.setFromMatrixPosition(muz.matrixWorld).sub(_ws);
      _wg.addVectors(_wh, _wm).multiplyScalar(0.5);
      _wf.set(0, 0, 1).transformDirection(muz.matrixWorld);
      this.guardHold(g, dt, st.bodyYaw || 0);
      const up = g.on && g.mode === 'up' ? g.hold : 0, tuck = g.on && g.mode === 'in' ? g.hold : 0;
      w.raise[i] = damp(w.raise[i], up, up > w.raise[i] ? 12 : 6, dt);
      w.tuck[i] = damp(w.tuck[i], tuck, tuck > w.tuck[i] ? 12 : 6, dt);
      if (w.raise[i] < 1e-3) w.raise[i] = 0;
      if (w.tuck[i] < 1e-3) w.tuck[i] = 0;
      if (!w.raise[i] && !w.tuck[i]) continue;
      // World turns about the shoulder, taken into its parent's frame: in first, then up
      A.sh.parent.getWorldQuaternion(_aqp);
      _aqi.copy(_aqp).invert();
      if (w.tuck[i]) {
        _wq.setFromAxisAngle(_wy.set(0, g.side, 0), w.tuck[i]);
        // The wrist turns the gun back by as much (in the elbow's frame as it stood), so it points the way it did
        A.hand.parent.getWorldQuaternion(_wqh);
        _aq.copy(_wq).invert().premultiply(_aqh.copy(_wqh).invert()).multiply(_wqh);
        A.hand.quaternion.premultiply(_aq);
        _aq.copy(_wq).premultiply(_aqi).multiply(_aqp);
        A.sh.quaternion.premultiply(_aq);
      }
      if (w.raise[i]) {
        // The high carry: the elbow folds the forearm toward the vertical, then the shoulder swings up
        this.guardCarry(g, w.raise[i]);
        A.sh.getWorldQuaternion(_wqh);
        _aq.copy(_wq2).premultiply(_aqh.copy(_wqh).invert()).multiply(_wqh);
        A.elbow.quaternion.premultiply(_aq);
        _aq.copy(_wq).premultiply(_aqi).multiply(_aqp);
        A.sh.quaternion.premultiply(_aq);
      }
      moved = true;
    }
    return moved;
  }

  /** Whether arm i is (or is still easing back from being) swung out of a wall */
  guarded(i) {
    return this.guard[i].on || this.w.raise[i] > 0.05 || this.w.tuck[i] > 0.05;
  }

  /**
   * Turn arm g's guard on or off, and set the swing it holds (g.hold), from its unguarded pose: the shoulder _ws, the
   * centreline beside it _wc, the elbow _we, and the hand, the middle of the gun and the muzzle (_wh, _wg, _wm, all from
   * the shoulder).
   */
  guardHold(g, dt, yaw) {
    if (!g.on) {
      if (this.guardInto(g, null, 0, 0) < GUARD_TOUCH) return;
      g.on = true;
      g.hold = 0;
      // Which way out: in toward the body for a wall alongside the barrel (its face within 60 degrees of the barrel's
      // line), up for one across it
      g.along = this.guardAlong(0.5);
      g.mode = g.along ? 'in' : 'up';
      this.guardSide(g);
      this.guardAxis(g, 1, yaw);
    } else if (!this.guardInto(g, null, 0, GUARD_PAD)) {
      g.on = false;
      g.hold = 0;
      return;
    } else {
      this.guardAxis(g, 1 - Math.exp(-4 * dt), yaw);
      // Up or in again whenever the hold is back to nothing, and while held once the wall has turned well past the
      // line between them (40 and 53 degrees off the barrel's line either way, so a wall near it can't flick the arm
      // between the two): in only if that clears it
      const along = this.guardAlong(!g.hold ? 0.5 : g.along ? 0.6 : 0.4);
      if (along !== g.along) {
        g.along = along;
        if (along && g.mode === 'up') {
          this.guardSide(g);
          if (this.guardSwing(g, 'in') >= 0) { g.mode = 'in'; g.hold = 0; }
        } else if (!along && g.mode === 'in') { g.mode = 'up'; g.hold = 0; }
      }
    }
    let need = this.guardSwing(g, g.mode);
    // A wall alongside that tucking in can't clear (the shoulder deep in it, or a corner): up instead
    if (need < 0 && g.mode === 'in') {
      g.mode = 'up';
      g.hold = 0;
      need = this.guardSwing(g, 'up');
    }
    need = Math.abs(need);
    if (need > g.hold || need < g.hold - GUARD_DEAD) g.hold = need;
  }

  /** Whether the wall the gun is deepest in (_wk) runs alongside the barrel: |cos| of the angle between them under c */
  guardAlong(c) {
    _wx.copy(_wk).setY(0);
    _wv.copy(_wf).setY(0);
    return _wx.lengthSq() > 0.09 && _wv.lengthSq() > 0.04 && Math.abs(_wx.normalize().dot(_wv.normalize())) < c;
  }

  /** Which way round the vertical tucking in turns: the way that takes the muzzle off the wall (_wk) */
  guardSide(g) {
    g.side = _wv.crossVectors(_up, _wm).dot(_wk) < 0 ? -1 : 1;
  }

  /** Ease g's swing-up line (by k) toward the level line along the wall the gun is deepest in (_wk) */
  guardAxis(g, k, yaw) {
    // Up and away from that wall. Into a floor or a ledge's top: up off the barrel's line
    _wx.copy(_wk).setY(0);
    if (_wx.lengthSq() > 0.09) _wx.negate();
    else {
      _wx.copy(_wf).setY(0);
      if (_wx.lengthSq() < 0.04) _wx.set(Math.sin(yaw), 0, Math.cos(yaw));
    }
    _wx.cross(_up).normalize();
    if (g.ax.dot(_wx) < 0 || k >= 1) g.ax.copy(_wx); else g.ax.lerp(_wx, k).normalize();
  }

  /**
   * The high carry at swing th, as world turns: _wq the shoulder's, up th about g.ax, and _wq2 the elbow's, taken before
   * it (in the pose as it stands): the forearm (_we to _wh) folded GUARD_BEND * th (no further) toward the vertical
   * leaned GUARD_BACK away from the wall, as it will stand once swung. Its axis is square to the forearm, so the forearm
   * doesn't roll.
   */
  guardCarry(g, th) {
    _wq.setFromAxisAngle(g.ax, th);
    // That line seen from before the swing (the swing and the lean are both about g.ax); the forearm turned toward it
    _wu.copy(_up).applyAxisAngle(g.ax, GUARD_BACK - th);
    _wt.subVectors(_wh, _we);
    _wa.crossVectors(_wt, _wu);
    const l = _wa.length();
    if (l < 1e-4) _wq2.identity();
    else _wq2.setFromAxisAngle(_wa.divideScalar(l), Math.min(GUARD_BEND * th, _wt.angleTo(_wu)));
  }

  /**
   * How far the hand, the middle of the gun and the muzzle are inside the walls, each seen from the centreline and run on
   * `pad` past, summed: as posed (mode null), or with g's arm moved by th, as guardArms moves it ('up': guardCarry;
   * 'in': the shoulder turns th about the vertical and the wrist turns the gun back, so the gun only moves with the
   * hand). The deepest hit's normal goes into _wk.
   */
  guardInto(g, mode, th, pad) {
    if (mode === 'up') this.guardCarry(g, th);
    else if (mode === 'in') {
      _wt.copy(_wh).applyQuaternion(_wq.setFromAxisAngle(_wy.set(0, g.side, 0), th)).sub(_wh);
    }
    let sum = 0, deep = 0;
    for (const p of [_wh, _wg, _wm]) {
      _wv.copy(p);
      if (mode === 'up') _wv.sub(_we).applyQuaternion(_wq2).add(_we).applyQuaternion(_wq);
      else if (mode === 'in') _wv.add(_wt);
      _wv.add(_ws).sub(_wc);
      const len = _wv.length();
      if (len < 1e-3) continue;
      const h = this.guardWall(_wc, _wn.copy(_wv).divideScalar(len), len + pad);
      if (!h) continue;
      const d = len + pad - h.dist;
      sum += d;
      if (d > deep) { deep = d; _wk.copy(h.normal); }
    }
    return sum;
  }

  /**
   * The least swing (up, or in) that holds g's gun GUARD_PAD clear. If none does, below 0: minus the swing that takes it
   * furthest out (0 if none does much better than staying put).
   */
  guardSwing(g, mode) {
    const max = mode === 'up' ? GUARD_UP : GUARD_IN;
    const into = (th) => this.guardInto(g, mode, th, GUARD_PAD);
    const at0 = into(0);
    if (!at0) return 0;
    const N = 8;
    let lo = 0, hi = -1, best = 0, bestIn = at0;
    for (let n = 1; n <= N; n++) {
      const th = (max * n) / N, d = into(th);
      if (!d) { hi = th; break; }
      lo = th;
      if (d < bestIn) { bestIn = d; best = th; }
    }
    if (hi < 0) return -(bestIn < at0 - 0.3 ? best : 0) - 1e-9;
    for (let n = 0; n < 3; n++) {
      const mid = (lo + hi) / 2;
      if (into(mid)) lo = mid; else hi = mid;
    }
    return hi;
  }

  /** Forget where it stood (the planted footholds, and any wall its arms were kept out of), e.g. after it is moved */
  resetFeet() {
    this.feet = null;
    this.w.raise[0] = this.w.raise[1] = this.w.tuck[0] = this.w.tuck[1] = 0;
    for (const g of this.guard) { g.on = false; g.hold = 0; }
  }

  footWorld(i, out) {
    return this.legs[i].ankle.getWorldPosition(out);
  }
}
Mech.LEG = LEG;
Mech.GAIT = GAIT;
// How far the walking knees point outward (the IK pole's sideways lean per unit forward); a frame can set its own
Mech.KNEE_OUT = 0.55;
// Standing foot spots; a frame with a wider or narrower stance can set its own
Mech.IDLE_FEET = IDLE_FEET;
