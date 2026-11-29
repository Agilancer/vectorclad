import * as THREE from '../../js/three.js';
import { Mech } from '../../js/mech.js';
import { loadTripoModel, refFrames, toJoint, skinToRig } from './tripo-rig.js';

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
    const { mesh, line } = skinToRig(model, this.root, K, bind, { outline: 0.0035 });
    this.skin = mesh;
    this.outlines = [line];
  }

  /** One skinned mesh already: nothing to merge but the weapons, which batch themselves */
  batch() { return this; }

  animate(dt, st) {
    const res = super.animate(dt, st);
    if (!this.skin) return res;
    const w = this.w;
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
    C.model = model;
    return true;
  } catch (e) {
    console.warn(`${def.code}: could not load ${def.key}.glb`, e);
    return false;
  }
}
