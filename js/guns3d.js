// The held guns (and the shoulder Vulcan): cut out of the gun sheets in assets/ (GUNS_-_*.glb) by
// tools/guns/cut_guns.py into assets/guns/<sheet>.glb, a named node per gun, each sheet sharing one set of
// textures. Same axes as the code-built models in weapons.js (+Z muzzle, grip at the origin), which stay as the
// fallback when a file fails to load.
// The guns wear their own painted textures. A paint skin tints them a little, and its stripe colour lights the
// muzzle marker; the glow colours belong to the beam cannon's charge lens.
import * as THREE from './three.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { fitModelTextures } from './device.js';

export const GUN_IDS = ['beamRifle', 'bazooka', 'machineGun', 'shotgun', 'grenade', 'beamCannon', 'vulcanPod'];
const SHEETS = ['heavy', 'brown', 'white'];
const GLOW = { beamRifle: 0xff4fc8, bazooka: 0xff6a2a, machineGun: 0x3ad8ff, shotgun: 0xff8a1e, grenade: 0x9dff5a, beamCannon: 0xffb84a, vulcanPod: 0x3ad8ff };
const cache = {};

export async function loadGuns(base = 'assets/guns/') {
  const loader = new GLTFLoader();
  await Promise.all(SHEETS.map((sheet) => loader.loadAsync(`${base}${sheet}.glb`)
    .then((g) => {
      fitModelTextures(g.scene); // a sheet's 2K textures at 1K on a phone
      g.scene.traverse((o) => {
        if (!o.isMesh) return;
        const m = o.material;
        for (const t of [m.map, m.normalMap, m.roughnessMap]) if (t) t.anisotropy = 8;
        // A baked gun carries the source mesh's normals in object space
        if (m.name === 'gun_os') { m.normalMapType = THREE.ObjectSpaceNormalMap; m.needsUpdate = true; }
      });
      for (const id of GUN_IDS) { const n = g.scene.getObjectByName(id); if (n) { n.removeFromParent(); cache[id] = n; } }
    })
    .catch((e) => console.warn(`guns ${sheet}: using the built-in models`, e))));
  return Object.keys(cache);
}

export const hasGun = (id) => !!cache[id];

const mats = new Map();
function materialsFor(id, skin, src) {
  const key = `${src.uuid}|${skin.id}`;
  let M = mats.get(key);
  if (M) return M;
  // The sheet's own paint, pulled a little toward the skin's tint; dark gunmetal keeps its sheen
  const body = src.clone();
  body.color.set(0xffffff).lerp(new THREE.Color(skin.tint), 0.34).multiplyScalar(1.9);
  body.envMapIntensity = 1.2;
  M = {
    body,
    metal: new THREE.MeshStandardMaterial({ color: 0x2a2c31, roughness: 0.3, metalness: 0.9 }),
    stripe: new THREE.MeshBasicMaterial({ color: new THREE.Color(skin.stripe), toneMapped: false }),
  };
  mats.set(key, M);
  return M;
}

const RING = new THREE.TorusGeometry(0.11, 0.022, 6, 20);

/** A model in the shape buildWeaponModel returns ({ group, muzzles, spin, rear, lens, root }), or null. */
export function gunModel(id, skin, { mounted = false } = {}) {
  const src = cache[id];
  if (!src) return null;
  const group = src.clone(true); // shares the geometry
  let M = null;
  const node = {}, muzzles = [], grips = [];
  group.traverse((o) => {
    if (o.isMesh) {
      M = M || materialsFor(id, skin, o.material);
      o.material = M.body;
      o.castShadow = o.receiveShadow = true;
    } else if (o !== group) {
      if (/^muzzle\d/.test(o.name)) muzzles[parseInt(o.name.slice(6), 10)] = o;   // (the loader renames a sheet's second muzzle0 to muzzle0_1)
      else node[o.name.replace(/_\d+$/, '')] = o;
    }
  });
  // A lit ring at the bore in the skin's stripe colour: the one part of the gun a colourway repaints outright
  for (const mz of muzzles) {
    if (!mz) continue;
    const ring = new THREE.Mesh(RING, M.stripe);
    ring.position.z = -0.06;
    ring.userData.noOutline = true;
    mz.add(ring);
  }
  const model = { group, muzzles: muzzles.filter(Boolean), gltf: true };
  if (node.spin) model.spin = node.spin;
  if (node.rear) model.rear = node.rear;
  if (node.lens) {
    // Beam cannon charge glow, scaled and faded by the weapon system
    const lens = new THREE.Mesh(new THREE.CircleGeometry(0.2, 16), new THREE.MeshBasicMaterial({ color: GLOW.beamCannon, toneMapped: false, transparent: true, opacity: 0.25 }));
    node.lens.add(lens);
    model.lens = lens;
  }
  if (mounted && node.root) {
    // Shoulder mount: lift the cannon onto a base and drop its hand grip
    node.root.position.set(0, 0.45, 0.2);
    for (const g of grips) g.visible = false;
    const base = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.6), M.metal);
    base.position.set(0, 0.2, -0.1);
    base.castShadow = base.receiveShadow = true;
    group.add(base);
  }
  return model;
}
