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
 * Back pylons for the frames whose models came without any: the booster pylon from backparts.glb (modeled in
 * Blender by tools/tripo/build_backparts.py), painted in the wearer's colors. Each hangs where the model's vernier
 * sits, and the vernier's nozzle rides in the socket at the back of its root block.
 * They spread out like wings, not up like ears: a pair of upright blades over the shoulders reads as a rabbit from
 * the chase camera. size: scale on the model-unit pylon. rake, splay: how far they lean back and out (radians);
 * twist turns each blade's face outward about its own length. up, out: the hinge's offset from the vernier marker
 * (model units). plate: the armor; trim: the edges and the band (linear RGB). The plate's color and metalness are the
 * body's own armor as measured off its texture, over what the baked wear (pylon_wear.png, about 0.62 on average, and
 * the vertex shading, about 0.9) and pylon_orm.png (metalness about 0.8) multiply in. roughness is the body's divided by
 * pylon_orm.png's average (about 0.69), which three.js multiplies by it: Auric renders at its body's 0.39. Alabaster's
 * 0.86 would need more than 1, so it is capped there and renders at about 0.69.
 */
const PYLONS = {
  auric: { size: 0.9, rake: 0.9, splay: 1.35, twist: 0.3, up: 0.006, out: 0.004, plate: [0.384, 0.271, 0.106], trim: [0.08, 0.08, 0.087], metalness: 1, roughness: 0.57 },
  alabaster: { size: 0.94, rake: 0.86, splay: 1.3, twist: 0.3, up: 0.0, out: 0.006, plate: [0.906, 0.917, 0.927], trim: [0.1, 0.1, 0.11], metalness: 0.04, roughness: 1 },
};

// The pylon's root socket, where the vernier's nozzle sits, and that nozzle's exhaust, in the left pylon's frame
// (model units; the right one mirrors x). The nozzle's mouth radius over its collar's, from build_backparts.py.
const SOCKET = new V3(0.005, 0.022, -0.026), SOCKET_R = 0.016, SOCKET_DIR = new V3(0.28, -0.22, -1).normalize();
const NOZZLE_R = 0.85, COLLAR_R = 0.78;
// Where a frame's main jets move off the model's marker (model units: out, up, back) so their collars clear its own
// armor: Viridian's sit hard against the pale brackets inside them
const JET_SHIFT = { viridian: [0.012, 0, 0] };

let backparts = null;
/**
 * The Blender-made back parts, loaded once: { mount, bell, heat, pylon } each a list of { geo, role } (role: the
 * Blender material, bp_metal, bp_dark, bp_heat, bp_core, bp_plate or bp_trim), `ink`, the pylon welded smooth for its
 * outline, and the pylon's baked wear maps `wear` and `orm`.
 */
function loadBackparts() {
  backparts = backparts || (async () => {
    const [{ GLTFLoader }, { mergeVertices }] = await Promise.all([import('three/addons/loaders/GLTFLoader.js'), import('three/addons/utils/BufferGeometryUtils.js')]);
    const scene = (await new GLTFLoader().loadAsync(new URL('./backparts.glb', import.meta.url).href)).scene;
    const piece = (name) => {
      const out = [];
      scene.getObjectByName(name).traverse((o) => { if (o.isMesh) out.push({ geo: o.geometry, role: o.material.name }); });
      return out;
    };
    const parts = { mount: piece('nozzle_mount'), bell: piece('nozzle_bell'), heat: piece('nozzle_heat'), pylon: piece('pylon') };
    // One welded copy of the pylon with smooth normals, so its ink outline doesn't crack at the hard edges
    const flat = parts.pylon.map((p) => { const g = p.geo.clone(); for (const k of Object.keys(g.attributes)) if (k !== 'position') g.deleteAttribute(k); return g.toNonIndexed(); });
    const n = flat.reduce((a, g) => a + g.attributes.position.count, 0), pos = new Float32Array(n * 3);
    let o = 0;
    for (const g of flat) { pos.set(g.attributes.position.array, o); o += g.attributes.position.array.length; }
    const all = new THREE.BufferGeometry();
    all.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    parts.ink = mergeVertices(all, 1e-4);
    parts.ink.computeVertexNormals();
    // The pylon's wear, baked in Blender off its own shape: the armor's shade (grime, seams, chipped edges) and its
    // roughness (green) and metalness (blue). Without them the pylon is flat paint.
    const tex = (f) => new THREE.TextureLoader().loadAsync(new URL(f, import.meta.url).href).then((t) => {
      t.flipY = false; t.colorSpace = THREE.NoColorSpace; t.anisotropy = 4;
      return t;
    });
    [parts.wear, parts.orm] = await Promise.all([tex('./pylon_wear.png'), tex('./pylon_orm.png')]).catch((e) => { console.warn('pylon wear maps could not load', e); return [null, null]; });
    return parts;
  })().catch((e) => { backparts = null; throw e; });
  return backparts;
}

// The nozzles' metal (vertex colors: gunmetal, steel at the hinge ring, petals heat-tinted to a blued lip; satin, so
// the bell doesn't read as a chrome lampshade) and the black of their inner walls, shared by every frame
const NOZZLE = {
  metal: new THREE.MeshStandardMaterial({ name: 'tripo_nozzle', vertexColors: true, metalness: 0.8, roughness: 0.5, side: THREE.DoubleSide }),
  dark: new THREE.MeshStandardMaterial({ name: 'tripo_nozzle_dark', color: 0x040405, metalness: 0.3, roughness: 0.85, side: THREE.DoubleSide }),
};

/**
 * A pylon's materials in the wearer's colors (the vertex colors shade the armor: a darker chamfer and inner face),
 * worn by the baked maps
 */
function pylonMaterials(Y, id, parts) {
  const lin = (c) => new THREE.Color().setRGB(...c, THREE.LinearSRGBColorSpace);
  const worn = { map: parts.wear, roughnessMap: parts.orm, metalnessMap: parts.orm };
  return {
    bp_plate: new THREE.MeshStandardMaterial({ name: `tripo_pylon_${id}`, color: lin(Y.plate), vertexColors: true, metalness: Y.metalness, roughness: Y.roughness, ...worn }),
    bp_trim: new THREE.MeshStandardMaterial({ name: `tripo_pylon_trim_${id}`, color: lin(Y.trim), vertexColors: true, metalness: 0.93, roughness: 0.61, ...worn }),
    bp_dark: NOZZLE.dark,
    bp_metal: NOZZLE.metal,
  };
}

/**
 * The collar each frame's nozzles sit in, painted in its armor (linear RGB, measured off the model's texture), then
 * metalness and roughness: a housing of the frame's own, not a grey part bolted on
 */
const COLLARS = {
  auric: [0.2, 0.145, 0.06, 0.95, 0.4],
  viridian: [0.074, 0.102, 0.067, 0.75, 0.45],
  indigo: [0.125, 0.12, 0.181, 0.6, 0.5],
  azurite: [0.05, 0.075, 0.11, 0.75, 0.45],
  alabaster: [0.42, 0.425, 0.43, 0.1, 0.7],
  cobalt: [0.048, 0.068, 0.117, 0.75, 0.45],
  eclipse: [0.04, 0.04, 0.04, 0.8, 0.45],
};
// The collar's own vertex color (STEEL in build_backparts.py, its bolts a little darker), divided back out of the paint
const STEEL = 0.172;
function collarMaterial(id) {
  const c = COLLARS[id];
  if (!c) return NOZZLE.metal;
  return new THREE.MeshStandardMaterial({ name: `tripo_nozzle_collar_${id}`, vertexColors: true, color: new THREE.Color().setRGB(c[0] / STEEL, c[1] / STEEL, c[2] / STEEL, THREE.LinearSRGBColorSpace), metalness: c[3], roughness: c[4] });
}

/** Seat the Blender nozzle in a thruster: the collar fixed in its housing, the bell and its glowing inside in the gimbal */
function seatNozzle(t, R, parts, collar = NOZZLE.metal) {
  const k = R / NOZZLE_R;
  // The flame holder in the throat: dark metal at rest, burning the plume's blue with the thrust (TripoMech.animate)
  t.coreMat = new THREE.MeshStandardMaterial({ name: 'tripo_nozzle_core', color: 0x08090b, metalness: 0.5, roughness: 0.6, emissive: 0x9fd0ff, emissiveIntensity: 0 });
  const add = (parent, list, metal = NOZZLE.metal) => {
    for (const p of list) {
      const m = new THREE.Mesh(p.geo, p.role === 'bp_heat' ? t.innerMat : p.role === 'bp_core' ? t.coreMat : p.role === 'bp_dark' ? NOZZLE.dark : metal);
      m.scale.setScalar(k);
      if (p.role !== 'bp_heat') m.castShadow = m.receiveShadow = true;
      else m.renderOrder = 4;
      parent.add(m);
    }
  };
  add(t.group, parts.mount, collar);
  add(t.gimbal, parts.bell);
  add(t.gimbal, parts.heat);
  // The plume leaves the petals' tips and is sized to the mouth
  t.size = R * 1.25;
  for (const m of [t.plume, t.shell]) m.position.y = -0.97 * k;
  t.glow.position.y = -0.99 * k;
  return k;
}

export class TripoMech extends Mech {
  static KNEE_OUT = 0.16;
  // Set per frame by loadTripoFrame(): the loaded model, the proportions read off it, and the back parts
  static def = null;
  static model = null;
  static parts = null;

  constructor(mats, glowTex) {
    super(mats, glowTex);
    const C = this.constructor, def = C.def, model = C.model;
    this.frameId = def.id;
    this.frameName = `${def.code} ${def.name}`;
    if (!model) {
      console.warn(`${def.code}: ${def.key}.glb not loaded, showing the stock armor`);
      return;
    }
    // Strip the stock armor, nozzles and hydraulics: the model brings its own, and the back jets get the Blender-made
    // nozzle (seated below). Joints, sockets and exhaust stay.
    const keep = new Set();
    for (const t of this.allThrusters()) { keep.add(t.plume); keep.add(t.shell); keep.add(t.glow); t.rams = []; }
    const belled = [...this.thrusters.main, ...this.thrusters.vern];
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
      const main = mark('thr_main_' + k), vern = mark('thr_vern_' + k), shift = JET_SHIFT[def.id];
      if (shift) main.p.add(new V3(L.s * shift[0], shift[1], shift[2]).multiplyScalar(K));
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
    // The back pylons, for the frames whose models came without any: hung where the model's verniers sit, and each
    // vernier moved into its pylon's root socket, so it swings with it
    const parts = C.parts, Y = PYLONS[def.id];
    this.pylons = [];
    if (parts && Y) {
      const mats = pylonMaterials(Y, def.id, parts), ink = outlineMaterial(0.0028), k = K * Y.size;
      this.thrusters.vern.forEach((t, i) => {
        const s = i ? 1 : -1, g = new THREE.Group();
        g.position.copy(J('thr_vern_' + (s > 0 ? 'L' : 'R'))).sub(J('chest')).add(new V3(s * Y.out * K, Y.up * K, 0));
        g.rotation.set(-Y.rake, s * Y.twist, -s * Y.splay, 'ZXY');
        for (const p of parts.pylon) {
          const me = new THREE.Mesh(p.geo, mats[p.role]);
          me.scale.set(s * k, k, k);
          me.castShadow = me.receiveShadow = true;
          g.add(me);
        }
        const line = new THREE.Mesh(parts.ink, ink);
        line.scale.set(s * k, k, k);
        line.userData.isOutline = true; line.raycast = () => {};
        g.add(line);
        this.chest.add(g);
        g.add(t.group);
        t.group.position.copy(SOCKET).multiplyScalar(k).setX(s * SOCKET.x * k);
        t.group.quaternion.setFromUnitVectors(DOWN, _axis.copy(SOCKET_DIR).setX(s * SOCKET_DIR.x));
        t.socket = SOCKET_R * k / COLLAR_R * NOZZLE_R;   // the nozzle's mouth radius that fills the socket
        this.pylons.push({ g, s, rake: Y.rake, splay: Y.splay, twist: Y.twist, v: 0, a: 0 });
      });
    }
    // Seat the nozzles: compact, sized to the frame (a heavy's a little broader), the throat at the armor and the
    // petals standing out of it. The plume leaves the petals' tips.
    if (parts) {
      const collar = collarMaterial(def.id);
      for (const t of belled) {
        const main = this.thrusters.main.includes(t);
        const R = t.socket || (main ? 0.0283 : 0.0123) * K * (1 + 0.25 * def.weight);
        seatNozzle(t, R, parts, collar);
        t.reach = main ? 1.5 : 1.2;   // the plume runs longer than the nozzle is wide
      }
    }
    // The shock ring a dash throws off the back as the jets light
    this.burstSize = 0.75 * jet;
    this.burst = new THREE.Mesh(RING, new THREE.MeshBasicMaterial({ color: 0xbfe0ff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
    this.burst.position.copy(this.thrustLight.position).add(new V3(0, 0, -0.5 * jet));
    this.burst.visible = false;
    this.burst.renderOrder = 6;
    this.chest.add(this.burst);
    const { mesh, line } = skinToRig(model, this.root, K, bind, { outline: 0.0035 });
    this.skin = mesh;
    this.outlines = [line];
  }

  /** The shoulder boxes ride the chest and follow their arms part of the way; again once the aim is solved */
  afterArms() {
    if (!this.pauldrons) return;
    for (const P of this.pauldrons) {
      const r = P.A.sh.rotation;
      // (less when the arm lifts to aim, or the boxes shrug up round the head)
      P.g.rotation.set(r.x * (r.x < 0 ? 0.1 : 0.3), 0, r.z * 0.18);
    }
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
    // (past about 45 degrees the bell's petals would swing into the armor round its collar)
    return Math.max(-0.8, Math.min(0.8, rx)) * k;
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
    // head up on the target, one knee driven forward and the other leg trailing, the guns held level at the ready.
    // A heavy frame leans less and takes longer over it.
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
      // Arms: held at the ready, raised against the lean so the guns stay level and on the target (Mech.aimArms
      // finishes the aim); an empty hand balls into a fist
      this.arms.forEach((A, i) => {
        A.sh.rotation.x -= pitch * w.hold[i];
        if (!A.mount.children.length) A.curl = Math.max(A.curl, 1.1 * fwd);
      });
    }
    // Pylons: sprung on their hinges. In a dash they sweep back and flare further out, they spread flat in the air,
    // and nod on a footfall. They are also raked back by however far the chest leans past standing, so a dash's
    // forward pitch can't stand them up into a V over the head.
    if (this.pylons.length) {
      _up.set(0, 1, 0).applyQuaternion(this.chest.getWorldQuaternion(_q).premultiply(this.root.getWorldQuaternion(_q2).invert()));
      const over = Math.max(0, Math.atan2(_up.z, _up.y) - REST_LEAN);
      for (const Y of this.pylons) {
        const want = 0.24 * w.dash + 0.1 * w.air + 0.32 * this.dashKick;
        if (dt > 0) { Y.v += ((want - Y.a) * 90 - Y.v * 11) * dt; Y.a += Y.v * dt; } else Y.a = want;
        Y.g.rotation.set(-(Y.rake + Y.a), Y.s * Y.twist, -Y.s * (Y.splay + 0.6 * Y.a + 0.14 * w.air * (1 - w.dash)), 'ZXY');
        if (over > 0) Y.g.quaternion.premultiply(_q.setFromAxisAngle(_X, -over));   // about the chest's own axis
      }
    }
    for (const t of this.allThrusters()) if (t.coreMat) t.coreMat.emissiveIntensity = 2.2 * Math.max(0, t.innerMat.opacity - 0.05);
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
    this.arms.forEach((A, i) => { A.sh.rotation.x += lift * w.hold[i]; });
    this.afterArms();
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

const _q = new Q(), _q2 = new Q(), _axis = new V3(), _up = new V3(), _X = new V3(1, 0, 0);
// How far forward the chest leans standing (measured in the preview): the pylons are tuned to it
const REST_LEAN = 0.17;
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
    // The nozzles and pylons from backparts.glb; without them the frame keeps the bare plumes
    C.parts = await loadBackparts().catch((e) => { console.warn('backparts.glb could not load', e); return null; });
    C.model = model;
    return true;
  } catch (e) {
    console.warn(`${def.code}: could not load ${def.key}.glb`, e);
    return false;
  }
}
