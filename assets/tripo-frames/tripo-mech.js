import * as THREE from '../../js/three.js';
import { Mech } from '../../js/mech.js';
import { loadTripoModel, refFrames, toJoint, skinToRig, outlineMaterial } from './tripo-rig.js';

const V3 = THREE.Vector3, Q = THREE.Quaternion;
const DOWN = new V3(0, -1, 0);
const damp = (cur, target, rate, dt) => cur + (target - cur) * (1 - Math.exp(-rate * dt));

/**
 * The seven Tripo frames. Each is one skinned model (<key>.glb, prepared in Blender by
 * tools/tripo/build_tripo.py, which also models a rocket cone at every back and calf thruster) worn by the stock rig: the rig's joints, sockets, thrusters and
 * Mech.animate() are kept, the rig's proportions are read off the model's own joints, and the model's
 * skin follows the rig (tripo-rig.js). So every stock motion drives them: the planted-foot gait, leg IK,
 * aiming, recoil, reload, the shield guard, jumps and dashes.
 * scale: game units per model unit (the models are about 1 unit tall). weight: 0 light to 1 heavy; it sets how
 * hard the frame sinks on a footfall, how far it leans into a walk and how big its jets burn.
 * look: multipliers on the model's material. +Y up, +Z forward.
 */
export const TRIPO_FRAMES = {
  auric: { key: 'gold', code: 'AU-03', name: 'Auric', scale: 8.3, weight: 0, look: { roughness: 1.3, metalness: 0.85 } },
  viridian: { key: 'green', code: 'VR-06', name: 'Viridian', scale: 8.3, weight: 0 },
  indigo: { key: 'purple', code: 'IN-09', name: 'Indigo', scale: 8.4, weight: 0.15 },
  azurite: { key: 'bluemed', code: 'AZ-04', name: 'Azurite', scale: 9.1, weight: 0.5, look: { color: [0.72, 1.12, 1.08] } },
  alabaster: { key: 'white', code: 'AL-10', name: 'Alabaster', scale: 9.5, weight: 0.7 },
  cobalt: { key: 'blueheavy', code: 'CB-08', name: 'Cobalt', scale: 10.2, weight: 1 },
  // Black armor would be one dark shape in the chase camera: lifted to charcoal, less mirror, more sky in it
  eclipse: { key: 'blackheavy', code: 'EC-13', name: 'Eclipse', scale: 10.0, weight: 1, look: { color: [2.3, 2.25, 2.2], metalness: 0.55, roughness: 1.15, envMapIntensity: 1.6 } },
};

/**
 * Back pylons for the frames whose models came without any: cut off a donor frame's model, repainted in the
 * wearer's colors and reshaped a little, so no two frames carry the same pair.
 * from: the donor frame. cut: the donor's pylons are its chest-bound faces behind z, outside |x| and above y (model units).
 * size: [across, up, back] scale. rake, splay: how far they lean back and apart (radians). sink: how far they are
 * pushed into the wearer's back. plate, trim: the wearer's armor and frame colors (linear RGB); the donor's
 * painted plates take `plate` and its bare metal `trim`, each keeping its own shading. gamma < 1 lifts the plates.
 */
const PYLONS = {
  auric: { from: 'azurite', cut: { x: 0.092, y: 0.705, z: -0.098 }, size: [1.0, 1.16, 0.95], rake: 0.3, splay: 0.36, sink: 0.026,
    plate: [1.5, 0.92, 0.28], trim: [1.25, 0.8, 0.36], gamma: 0.8, metalness: 0.85, roughness: 0.55 },
  alabaster: { from: 'cobalt', cut: { x: 0.088, y: 0.7, z: -0.125 }, size: [0.84, 1.04, 0.8], rake: 0.1, splay: 0.3, sink: 0.03,
    plate: [2.6, 2.6, 2.55], trim: [1.7, 1.7, 1.8], gamma: 0.55, metalness: 0.25, roughness: 0.6 },
};

/** The donor's two pylons as static geometries (R then L), each about its own vernier marker, in model units */
function cutPylons(model, cut) {
  const g = model.geometry, P = g.attributes.position, N = g.attributes.normal, U = g.attributes.uv, SI = g.attributes.skinIndex, I = g.index;
  const chest = model.order.indexOf('chest');
  const inside = (i) => SI.getX(i) === chest && P.getZ(i) < cut.z && Math.abs(P.getX(i)) > cut.x && P.getY(i) > cut.y;
  return [-1, 1].map((s) => {
    const o = model.joints['thr_vern_' + (s > 0 ? 'L' : 'R')].p, pos = [], nor = [], uv = [];
    for (let t = 0; t < I.count; t += 3) {
      const a = I.getX(t), b = I.getX(t + 1), c = I.getX(t + 2);
      if (!inside(a) || !inside(b) || !inside(c) || P.getX(a) * s < 0) continue;
      for (const i of [a, b, c]) { pos.push(P.getX(i) - o.x, P.getY(i) - o.y, P.getZ(i) - o.z); nor.push(N.getX(i), N.getY(i), N.getZ(i)); uv.push(U.getX(i), U.getY(i)); }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.computeBoundingBox(); geo.computeBoundingSphere();
    return geo;
  });
}

/** The donor's material in the wearer's colors: painted plate (saturated) and bare metal (gray) are told apart per texel */
function repaint(src, P, id) {
  const m = src.clone();
  m.name = `tripo_pylon_${id}`;
  m.color.setRGB(1, 1, 1);
  m.metalness = P.metalness; m.roughness = P.roughness;
  const v3 = (c) => `vec3(${c.map((x) => x.toFixed(3)).join(',')})`;
  m.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
  {
    vec3 c0 = diffuseColor.rgb;
    float l = dot(c0, vec3(0.299, 0.587, 0.114));
    float sat = max(c0.r, max(c0.g, c0.b)) - min(c0.r, min(c0.g, c0.b));
    vec3 plate = pow(vec3(l), vec3(${P.gamma.toFixed(3)})) * ${v3(P.plate)};
    diffuseColor.rgb = mix(l * ${v3(P.trim)}, plate, smoothstep(0.015, 0.07, sat));
  }`);
  };
  m.customProgramCacheKey = () => `tripo-pylon-${id}`;
  return m;
}

export class TripoMech extends Mech {
  static KNEE_OUT = 0.16;
  // Set per frame by loadTripoFrame(): the loaded model, and the proportions read off it
  static def = null;
  static model = null;

  constructor(mats, glowTex) {
    super(mats, glowTex);
    const C = this.constructor, def = C.def, model = C.model;
    this.frameId = def.id;
    this.frameName = `${def.code} ${def.name}`;
    if (!model) {
      console.warn(`${def.code}: ${def.key}.glb not loaded, showing the stock armor`);
      return;
    }
    // Strip the stock armor, nozzles and hydraulics: the model brings its own. Joints, sockets and exhaust stay.
    const keep = new Set();
    for (const t of this.allThrusters()) { keep.add(t.plume); keep.add(t.shell); keep.add(t.glow); t.rams = []; }
    // ...and the back jets keep their heat-tinted bells, collars and glowing throats: the models' own cones are too
    // small to read from the chase camera, so a real nozzle is seated over each (see the seating below)
    const belled = [...this.thrusters.main, ...this.thrusters.vern];
    for (const t of belled) { keep.add(t.group.children[0]); t.gimbal.traverse((o) => { if (o.isMesh) keep.add(o); }); }   // the collar and what swings in it; not the rams
    const old = [];
    this.root.traverse((o) => { if ((o.isMesh || o.isSprite) && !keep.has(o)) old.push(o); });
    for (const o of old) o.removeFromParent();
    this.pistons = [];

    const K = def.scale;
    const { J, at, hang, reach } = refFrames(model, K);
    const ref = { pelvis: at(J('pelvis')), waist: at(J('waist')), chest: at(J('chest')), head: at(J('head')) };
    const bind = { pelvis: { obj: this.pelvis, ref: ref.pelvis }, waist: { obj: this.waist, ref: ref.waist }, chest: { obj: this.chest, ref: ref.chest }, head: { obj: this.head, ref: ref.head } };
    const pivot = (parent, parentRef, p) => {
      const g = new THREE.Group();
      g.position.copy(toJoint(parentRef, p));
      g.quaternion.setFromRotationMatrix(parentRef).invert();   // its axes are the model's in the T-pose
      g.userData.rest = g.quaternion.clone();
      parent.add(g);
      return g;
    };

    // Spine and head
    this.waist.position.copy(J('waist')).sub(J('pelvis'));
    this.chest.position.copy(J('chest')).sub(J('waist'));
    this.head.position.copy(J('head')).sub(J('chest'));
    this.head.scale.setScalar(1);
    this.backpack.position.set(0, 0, 0);

    // Arms: each hangs from a pivot inside its shoulder box, and the box turns with it part of the way
    this.pauldrons = [];
    for (const A of this.arms) {
      const k = A.s > 0 ? 'L' : 'R';
      const sh = J('shoulder_' + k), el = J('elbow_' + k), hand = J('hand_' + k), fingers = J('fingers_' + k);
      const rs = at(sh, reach(sh, el)), re = at(el, reach(el, hand)), rh = at(hand, reach(hand, fingers));
      A.sh.position.copy(sh).sub(J('chest'));
      A.elbow.position.copy(toJoint(rs, el));
      A.hand.position.copy(toJoint(re, hand));
      const palm = hand.distanceTo(fingers);
      A.mount.position.set(0, -palm * 0.66, palm * 0.06);
      A.grip = pivot(A.hand, rh, fingers);
      A.curl = 0.3;
      bind['shoulder_' + k] = { obj: A.sh, ref: rs };
      bind['elbow_' + k] = { obj: A.elbow, ref: re };
      bind['hand_' + k] = bind['thumb_' + k] = { obj: A.hand, ref: rh };
      bind['fingers_' + k] = { obj: A.grip, ref: at(fingers) };
      const box = pivot(this.chest, ref.chest, sh);
      bind['pauldron_' + k] = { obj: box, ref: at(sh) };
      this.pauldrons.push({ A, g: box });
    }

    // Legs (the lengths come from LEG through the stock buildLeg)
    const seat = (t, r, p, dir) => {
      t.group.position.copy(toJoint(r, p));
      t.group.quaternion.setFromUnitVectors(DOWN, dir.clone().applyQuaternion(new Q().setFromRotationMatrix(r).invert()).normalize());
    };
    const mark = (n) => ({ p: J(n), dir: model.joints[n].dir });
    this.legs.forEach((L, i) => {
      const k = L.s > 0 ? 'L' : 'R';
      const hip = J('hip_' + k), knee = J('knee_' + k), ankle = J('ankle_' + k);
      const rh = at(hip, hang(hip, knee)), rk = at(knee, hang(knee, ankle)), ra = at(ankle);
      L.hip.position.copy(hip).sub(J('pelvis'));
      L.mount.position.copy(toJoint(rk, J('mount_leg_' + k)));
      L.mount.scale.setScalar(0.72 + 0.28 * def.weight);   // leg pods sized to the shin they hang on
      bind['hip_' + k] = { obj: L.hip, ref: rh };
      bind['knee_' + k] = { obj: L.knee, ref: rk };
      bind['ankle_' + k] = { obj: L.ankle, ref: ra };
      const calf = mark('thr_calf_' + k), sole = mark('thr_sole_' + k);
      for (const j of [0, 1]) seat(this.thrusters.calf[2 * i + j], rk, calf.p.clone().add(new V3((j ? 1 : -1) * 0.012 * K, 0, 0)), calf.dir);
      seat(this.thrusters.sole[i], ra, sole.p, sole.dir);
      const main = mark('thr_main_' + k), vern = mark('thr_vern_' + k);
      seat(this.thrusters.main[i], ref.chest, main.p, main.dir);
      seat(this.thrusters.vern[i], ref.chest, vern.p, vern.dir);
      const back = this.mounts[L.s > 0 ? 'shoulderL' : 'shoulderR'];
      back.position.copy(J('mount_back_' + k)).sub(J('chest'));
      back.scale.setScalar(0.85 + 0.15 * def.weight);
    });
    this.thrustLight.position.copy(J('thr_main_L')).sub(J('chest')).setX(0);

    // Bigger frames burn bigger jets
    const jet = (K / 8.3) * (1 + 0.35 * def.weight);
    for (const t of this.allThrusters()) t.size *= jet;
    for (const t of this.thrusters.sole) t.size *= 1.5;
    // Seat the bells: scaled with the jet, and sunk back along the exhaust so the throat is buried in the pack
    // and the lip stands proud of the model's own cone. The plume leaves from the lip.
    for (const t of belled) {
      const main = this.thrusters.main.includes(t), up = main ? 0.92 + 0.2 * def.weight + (def.id === 'eclipse' ? 0.3 : 0) : 1.2, k = jet * up;   // (the Eclipse's pods are the frame: they burn hardest)
      t.size *= up;
      t.group.traverse((o) => { if (o.isMesh && !o.material.isShaderMaterial) { o.scale.multiplyScalar(k); o.position.multiplyScalar(k); } });
      t.group.position.addScaledVector(_axis.set(0, 1, 0).applyQuaternion(t.group.quaternion), t.size * (main ? 0.88 : 0.75));
      for (const m of [t.plume, t.shell]) m.position.y = -1.2 * t.size;
      t.glow.position.y = -1.22 * t.size;
    }
    // The shock ring a dash throws off the back as the jets light
    this.burstSize = 0.9 * jet;
    this.burst = new THREE.Mesh(RING, new THREE.MeshBasicMaterial({ color: 0xbfe0ff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
    this.burst.position.copy(this.thrustLight.position).add(new V3(0, 0, -0.5 * jet));
    this.burst.visible = false;
    this.burst.renderOrder = 6;
    this.chest.add(this.burst);
    // Borrowed pylons, hung where the model's own verniers sit (the donor's pylons carry its verniers too)
    this.pylons = [];
    if (C.pylons) {
      const Y = C.pylons.def, ink = outlineMaterial(0.0035);
      C.pylons.geos.forEach((geo, i) => {
        const s = i ? 1 : -1, g = new THREE.Group();
        g.position.copy(J('thr_vern_' + (s > 0 ? 'L' : 'R'))).sub(J('chest')).add(new V3(0, 0, Y.sink * K));
        g.rotation.set(-Y.rake, 0, -s * Y.splay, 'ZXY');
        for (const mat of [C.pylons.material, ink]) {
          const me = new THREE.Mesh(geo, mat);
          me.scale.set(Y.size[0] * K, Y.size[1] * K, Y.size[2] * K);
          if (mat === ink) { me.userData.isOutline = true; me.raycast = () => {}; } else me.castShadow = me.receiveShadow = true;
          g.add(me);
        }
        this.chest.add(g);
        this.pylons.push({ g, s, rake: Y.rake, splay: Y.splay, v: 0, a: 0 });
      });
    }
    const { mesh, line } = skinToRig(model, this.root, K, bind, { outline: 0.0035 });
    this.skin = mesh;
    this.outlines = [line];
  }

  /** One skinned mesh already: nothing to merge but the weapons, which batch themselves */
  batch() { return this; }

  /**
   * Swing a main bell so its exhaust runs against the way the frame is flying: straight back (and a touch down)
   * in a dash, down in a climb. The models' jets sit at all angles, so the stock fixed swing would throw
   * some plumes up over the shoulders.
   */
  aimNozzle(x, stock) {
    if (!this.skin) return stock;
    const w = this.w, k = Math.max(w.dash, w.air);
    if (k < 0.01) return 0;
    // Wanted exhaust direction in the root's frame, then in the nozzle housing's
    _axis.set(0, -(0.2 * w.dash + (1 - w.dash)), -(w.dash + 0.25 * (1 - w.dash))).normalize();
    _axis.applyQuaternion(this.root.getWorldQuaternion(_q)).applyQuaternion(x.group.getWorldQuaternion(_q).invert());
    const rx = Math.atan2(-_axis.z, -_axis.y);
    return Math.max(-1.05, Math.min(1.05, rx)) * k;
  }

  animate(dt, st) {
    // Dash: the jets flare as they light, then settle to a hard steady burn
    const C = this.constructor, wt = C.def ? C.def.weight : 0;
    if (st.dash && !this._dashOn) this.dashKick = 1;
    this._dashOn = !!st.dash;
    this.dashKick = Math.max(0, (this.dashKick || 0) - dt * (3.2 - 1.2 * wt));
    this.thrustBoost = 1 + 0.8 * this.dashKick * this.dashKick;
    const res = super.animate(dt, st);
    if (!this.skin) return res;
    const w = this.w;
    // Dash posture: the whole frame pitches into the way it is flying and banks into a strafe, chest low,
    // head up on the target, the off arm swept back like a sprinter's, one knee driven forward and the other
    // leg trailing. A heavy frame leans less and takes longer over it.
    this.body.rotation.x = 0;
    if (w.dash > 0.002) {
      const d = w.dash, v = st.vel, sp = Math.hypot(v.x, v.z);
      let fz = 1, fx = 0;
      if (sp > 0.5) { const c = Math.cos(st.bodyYaw || 0), s = Math.sin(st.bodyYaw || 0); fz = (v.x * s + v.z * c) / sp; fx = (v.x * c - v.z * s) / sp; }
      this.lean = this.lean || { x: 0, z: 0 };
      this.lean.x = dt > 0 ? damp(this.lean.x, fz, 7, dt) : fz;
      this.lean.z = dt > 0 ? damp(this.lean.z, fx, 7, dt) : fx;
      const pitch = (0.42 - 0.24 * wt) * d * this.lean.x + 0.1 * this.dashKick * this.lean.x, bank = (0.32 - 0.12 * wt) * d * this.lean.z;
      this.body.rotation.x = pitch;                             // (the stock rig never pitches the body, so nothing else sets it)
      this.body.rotation.z -= bank;
      this.head.rotation.x -= pitch * 0.85;                    // eyes stay on the horizon
      const fwd = Math.max(0, this.lean.x) * d;
      // Legs: the trailing leg streams out behind, the lead knee tucks; feet point back like fins
      this.legs.forEach((L, i) => {
        const trail = 1 - 0.45 * wt;   // a heavy keeps its legs under it
        L.hip.rotateX(fwd * (i === 1 ? -0.62 : 0.3 * trail));
        L.knee.rotation.x += fwd * (i === 1 ? 0.5 : -0.42 * trail);
        L.ankle.rotateX(fwd * 0.5);
      });
      // Arms: an idle hand sweeps back and out; an aiming one stays on target (the aim solve already allowed for the waist)
      this.arms.forEach((A, i) => {
        const free = fwd * (1 - w.aim[i]) * (1 - w.shield * (i === 1 ? 1 : 0));
        A.sh.rotation.x += (i === 1 ? 0.8 : 0.42) * free;      // the off hand trails further: no mirrored A-pose from behind
        A.sh.rotation.z += A.s * (i === 1 ? 0.3 : 0.16) * free;
        A.elbow.rotation.x += (i === 1 ? 0.5 : 0.2) * free;
        A.curl = Math.max(A.curl, 1.1 * free);                   // fists
        A.sh.rotation.x -= pitch * w.aim[i];
      });
    }
    // Pylons: sprung on their mounts. They sweep back in a dash, flare apart in the air and nod on a footfall.
    for (const Y of this.pylons) {
      const want = 0.32 * w.dash + 0.12 * w.air + 0.5 * this.dashKick;
      if (dt > 0) { Y.v += ((want - Y.a) * 90 - Y.v * 11) * dt; Y.a += Y.v * dt; } else Y.a = want;
      Y.g.rotation.set(-(Y.rake + Y.a), 0, -Y.s * (Y.splay + 0.22 * w.air * (1 - w.dash)), 'ZXY');
    }
    this.burst.visible = this.dashKick > 0.02;
    if (this.burst.visible) {
      const k = 1 - this.dashKick;
      this.burst.scale.setScalar(this.burstSize * (0.5 + 3.2 * k));
      this.burst.material.opacity = 0.9 * this.dashKick * this.dashKick;
    }
    // Stand upright: take most of the stock hunch out of the spine, keep the head and aim level
    // ...but lean into a walk, the heavies most
    const lift = 0.22 * (1 - w.crouch) * (1 - 0.6 * w.dash) * (1 - (0.55 + 0.4 * this.constructor.def.weight) * (w.walk || 0));
    this.waist.rotation.x -= lift;
    this.head.rotation.x += lift * 0.7;
    this.arms.forEach((A, i) => { A.sh.rotation.x += lift * w.aim[i]; });
    // The shoulder boxes ride the chest and follow their arms part of the way
    for (const P of this.pauldrons) {
      const r = P.A.sh.rotation;
      // (less when the arm lifts to aim, or the boxes shrug up round the head)
      P.g.rotation.set(r.x * (r.x < 0 ? 0.1 : 0.3), 0, r.z * 0.18);
    }
    // Fingers close round a held weapon and hang loose otherwise
    for (const A of this.arms) {
      const holding = A.mount.children.length > 0;
      A.curl = dt > 0 ? damp(A.curl, holding ? 1.25 : 0.3, 10, dt) : A.curl;
      A.grip.quaternion.copy(A.grip.userData.rest).multiply(_q.setFromAxisAngle(_axis.set(0, 0, -A.s), A.curl));
    }
    this.root.updateMatrixWorld(true);
    return res;
  }
}

const _q = new Q(), _axis = new V3();
const RING = new THREE.RingGeometry(0.82, 1, 40);

const classes = {};
/** The frame's class. Its proportions are filled in by loadTripoFrame(), which must finish before the first build. */
export function tripoFrame(id) {
  if (!classes[id]) {
    const def = { id, ...TRIPO_FRAMES[id] };
    classes[id] = class extends TripoMech { static def = def; };
    Object.defineProperty(classes[id], 'name', { value: `${def.name}Mech` });
  }
  return classes[id];
}

/** Load a frame's model and read the rig's proportions off it. Resolves to true when the frame is ready to build. */
export async function loadTripoFrame(id) {
  const C = tripoFrame(id), def = C.def;
  if (C.model) return true;
  try {
    const model = await loadTripoModel(def.key);
    const K = def.scale, J = (n) => model.joints[n].p.clone().multiplyScalar(K);
    const hip = J('hip_L'), knee = J('knee_L'), ankle = J('ankle_L'), pelvis = J('pelvis'), ground = model.minY * K;
    C.LEG = { hipDrop: pelvis.y - hip.y, thigh: hip.distanceTo(knee), shin: knee.distanceTo(ankle), foot: ankle.y - ground };
    // Stands a little under its T-pose height, so the knees stay bent through the stride
    C.GAIT = { ...Mech.GAIT, bodyH: (pelvis.y - ground) * (0.96 - 0.02 * def.weight), homeX: Math.abs(ankle.x) * 0.92, dip: 0.15 + 0.2 * def.weight };
    const hx = Math.abs(ankle.x);
    C.IDLE_FEET = [new V3(-hx, 0, -hx * 0.55), new V3(hx * 1.04, 0, hx * 0.7)];
    C.shoulderY = J('shoulder_L').y - ground;
    if (def.look) {
      const m = model.material = model.material.clone(), L = def.look;
      if (L.color) m.color.setRGB(...L.color);
      for (const k of ['roughness', 'metalness', 'envMapIntensity']) if (L[k] != null) m[k] = L[k];
    }
    const Y = PYLONS[id];
    if (Y) {
      const donor = await loadTripoModel(TRIPO_FRAMES[Y.from].key);
      C.pylons = { def: Y, geos: cutPylons(donor, Y.cut), material: repaint(donor.material, Y, id) };
    }
    C.model = model;
    return true;
  } catch (e) {
    console.warn(`${def.code}: could not load ${def.key}.glb`, e);
    return false;
  }
}
