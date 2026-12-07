import * as THREE from '../../js/three.js';
import { fitModelTextures } from '../../js/device.js';

// Shared by the Tripo frames (tripo-mech.js) and the pilot (js/pilot.js): load a GLB written by
// tools/tripo/build_tripo.py and skin it to a rig that was built in code.
//
// The GLB is one skinned mesh in a T-pose with a bone per game joint. The game never moves those bones:
// the rig's own groups are the skeleton. For each joint the caller says where its frame sits in the
// model's T-pose (a "reference" matrix, in model space), and the skin follows the rig from there:
//   vertex = jointNow * inverse(jointReference) * vertexInModelSpace

const V3 = THREE.Vector3, Q = THREE.Quaternion, M4 = THREE.Matrix4;
const DOWN = new V3(0, -1, 0), ONE = new V3(1, 1, 1), FWD = new V3(0, 0, 1);
const INK = 0x0b0d12;

const cache = new Map();

/**
 * Load <key>.glb once. Resolves to { geometry, material, joints, order, minY, maxY }:
 * joints[name] = { p: position, dir: the bone's own axis } in model space (+Y up, +Z forward, about 1 unit tall),
 * order = the skeleton's bone names (the geometry's skinIndex refers to these).
 */
export function loadTripoModel(key, url = new URL(`./${key}.glb`, import.meta.url).href) {
  if (!cache.has(key)) cache.set(key, (async () => {
    const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
    // Its 2K paint at 1K on a phone (js/device.js)
    const scene = fitModelTextures((await new GLTFLoader().loadAsync(url)).scene);
    scene.updateMatrixWorld(true);
    let skin = null;
    scene.traverse((o) => { if (o.isSkinnedMesh) skin = o; });
    if (!skin) throw new Error(`${key}.glb has no skinned mesh`);
    const joints = {};
    const q = new Q(), s = new V3();
    scene.traverse((o) => {
      if (!o.isBone) return;
      const p = new V3();
      o.matrixWorld.decompose(p, q, s);
      joints[o.name] = { p, dir: new V3(0, 1, 0).applyQuaternion(q).normalize() };
    });
    const geometry = skin.geometry;
    geometry.computeBoundingBox();
    const material = skin.material;
    material.name = `tripo_${key}`;
    for (const t of [material.map, material.normalMap, material.roughnessMap]) if (t) t.anisotropy = 8;
    return { key, geometry, material, joints, order: skin.skeleton.bones.map((b) => b.name), minY: geometry.boundingBox.min.y, maxY: geometry.boundingBox.max.y };
  })().catch((e) => { cache.delete(key); throw e; }));
  return cache.get(key);
}

/** Reference frames, in model space scaled by K. */
export function refFrames(model, K) {
  const J = (n) => model.joints[n].p.clone().multiplyScalar(K);
  const at = (p, q) => new M4().compose(p, q || new Q(), ONE);
  /** A leg bone: the rig's -Y runs down it, turned the least from upright */
  const hang = (from, to) => new Q().setFromUnitVectors(DOWN, to.clone().sub(from).normalize());
  /** An arm bone: the rig's -Y runs along it and +Z stays forward, so a T-pose arm reads as one hanging */
  const reach = (from, to) => {
    const y = from.clone().sub(to).normalize();
    const z = FWD.clone().addScaledVector(y, -FWD.dot(y)).normalize();
    return new Q().setFromRotationMatrix(new M4().makeBasis(new V3().crossVectors(y, z), y, z));
  };
  return { J, at, hang, reach };
}

/** Where a model-space point sits in a joint's own frame */
export const toJoint = (ref, p) => p.clone().applyMatrix4(ref.clone().invert());

/**
 * The skinned mesh (and its ink outline) under `root`, driven by rig objects.
 * bind[name] = { obj, ref }: the Object3D that moves the bone `name`, and its reference matrix (model space * K).
 * Bones without an entry (markers) follow `root`; nothing is weighted to them.
 */
export function skinToRig(model, root, K, bind, { outline = 0.004 } = {}) {
  const scale = new M4().makeScale(K, K, K);
  const bones = [], inverses = [];
  for (const name of model.order) {
    const b = bind[name];
    bones.push(b ? b.obj : root);
    inverses.push(b ? b.ref.clone().invert().multiply(scale) : scale.clone());
  }
  const skeleton = new THREE.Skeleton(bones, inverses);
  const mesh = new THREE.SkinnedMesh(model.geometry, model.material);
  mesh.name = `tripo ${model.key}`;
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.frustumCulled = false;   // the bounds are the T-pose's, in model units
  root.add(mesh);
  mesh.bind(skeleton, new M4());
  // Ink outline: the same skin pushed out along its normals, back faces only
  const line = new THREE.SkinnedMesh(model.geometry, outlineMaterial(outline));
  line.userData.isOutline = true;
  line.frustumCulled = false;
  line.raycast = () => {};
  root.add(line);
  line.bind(skeleton, new M4());
  return { mesh, line, skeleton };
}

const outlines = new Map();
export function outlineMaterial(t) {
  if (!outlines.has(t)) {
    const m = new THREE.MeshBasicMaterial({ color: INK, side: THREE.BackSide });
    m.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>\n  transformed += normalize(normal) * ${t.toFixed(5)};`);
    };
    m.customProgramCacheKey = () => `tripo-outline-${t}`;
    outlines.set(t, m);
  }
  return outlines.get(t);
}
