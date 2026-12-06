# Prepares the Tripo models (seven mechs and the pilot) for the game and writes assets/tripo-frames/<key>.glb.
# Run it in Blender (the MCP, or `blender -b -P`):  TRIPO_SRC=<folder of the Tripo GLBs>  TRIPO_EXPORT=1
# TRIPO_ONLY=gold,pilot limits it to some models.
#
# Each source is one skinned mesh on a 65-bone Mixamo skeleton in a T-pose, with 4K textures. The game drives a
# frame with its own rig (js/mech.js), so here every model is cut down to that rig's joints:
#   1. the Mixamo bones are merged into the game's joints (pelvis, waist, chest, head, shoulder, elbow, hand,
#      fingers, thumb, hip, knee, ankle), and the vertex weights with them;
#   2. the bare arms are cut from the shoulder boxes and capped, so an arm can hang from inside its box while the
#      box stays with the chest (the models are T-posed with the two fused), and the backpack is bound to the chest;
#   3. the weights are hardened, so armor stays rigid and only a narrow band at each joint flexes;
#   4. marker bones are added for the thrusters and the weapon mounts, found on the mesh, and a small rocket cone
#      is modeled at every calf thruster, so each plume leaves a nozzle (the back thrusters get the game's gimballed
#      nozzle from build_backparts.py instead; the Viridian also gets fin flares);
#   5. textures are resized (base color 2K, normal and roughness/metal 1K) and saved as JPEG in the GLB; the pilot
#      also gets an emissive map of its red piping and visor.
# js/tripoRig.js binds the result to the rig by joint name.
import bpy, bmesh, os, math
import numpy as np
from mathutils import Vector

try:
  HERE = os.path.dirname(os.path.abspath(__file__))
except NameError:
  HERE = os.environ['TRIPO_HERE']
REPO = os.path.dirname(os.path.dirname(HERE))
OUT = os.path.join(REPO, 'assets', 'tripo-frames')
SRC = os.environ.get('TRIPO_SRC', r'F:\!  VECTORCLAD\!  TRIPO MODELS')

FILES = {
  'pilot': '! BLACK SUITED CHARACTER MODEL OUTSIDE OF MECH.glb',
  'blackheavy': 'Black Heavy Mech with Thrusters.glb',
  'blueheavy': 'Blue Heavy Mech 1.glb',
  'bluemed': 'Blue Medium Mech 1.glb',
  'gold': 'Gold Light Mech 1.glb',
  'green': 'Green Light Mech - 1.glb',
  'purple': 'Purple Light Mech 1.glb',
  'white': 'White Medium Heavy Mech - 1.glb',
}

# Game joint <- Mixamo bones. The first bone listed is the one kept (its head is the joint's position).
JOINTS = {
  'pelvis': ['Hips'],
  'waist': ['Spine', 'Spine1'],
  'chest': ['Spine2', 'LeftShoulder', 'RightShoulder', 'Neck'],
  'head': ['Head', 'HeadTop_End'],
}
for S, k in (('Left', 'L'), ('Right', 'R')):
  JOINTS['shoulder_' + k] = [S + 'Arm']
  JOINTS['elbow_' + k] = [S + 'ForeArm']
  JOINTS['hand_' + k] = [S + 'Hand']
  JOINTS['fingers_' + k] = [S + 'Hand' + f + str(i) for f in ('Middle', 'Index', 'Ring', 'Pinky') for i in (1, 2, 3, 4)]
  JOINTS['thumb_' + k] = [S + 'HandThumb' + str(i) for i in (1, 2, 3, 4)]
  JOINTS['hip_' + k] = [S + 'UpLeg']
  JOINTS['knee_' + k] = [S + 'Leg']
  JOINTS['ankle_' + k] = [S + 'Foot', S + 'ToeBase', S + 'Toe_End']
PRE = 'mixamorig:'
ARM = ('shoulder', 'elbow', 'hand', 'fingers', 'thumb')

# Per model, in Blender's frame (x: the mech's left, -y: front, z: up; every model is about 1 unit tall):
#   xp      the shoulder box ends and the bare arm begins at |x| = xp. The mesh is cut there and both ends capped.
#   xc      the arm's pivot, inside the shoulder box: the arm hangs from here, so its cut end stays out of sight.
#   back    how far behind the arm's axis the backpack starts; everything behind that plane above the waist
#           (pods, pylons, wings) rides the chest.
#   harden  weights are raised to this power and renormalized: armor stays rigid, a narrow band at each joint flexes.
#   main    main thruster (position, exhaust direction) where the model has real nozzles; otherwise found on the back.
#   drop    how far below the waist the backpack's parts hang (wings, pods): they are followed down from the back
#           and bound to the chest whole, or their lower halves would swing with the hips.
#   w       weight class, 0 light to 1 heavy (the same number as in tripo-mech.js): it sizes the rocket cones.
#   fins    add the fin flares (FINS below).
PARAMS = {
  'pilot':      dict(harden=1.6),
  'blackheavy': dict(xp=0.255, xc=0.200, back=0.085, harden=4, w=1, drop=0.16, main=((0.185, 0.165, 0.69), (0.1, 1, -0.6))),
  'blueheavy':  dict(xp=0.245, xc=0.195, back=0.075, harden=4, w=1),
  'bluemed':    dict(xp=0.245, xc=0.195, back=0.075, harden=4, w=0.5),
  'gold':       dict(xp=0.200, xc=0.155, back=0.085, harden=4, w=0),
  'green':      dict(xp=0.225, xc=0.175, back=0.055, harden=4, w=0, drop=0.32, fins=True),
  'purple':     dict(xp=0.225, xc=0.175, back=0.065, harden=4, w=0.15),
  'white':      dict(xp=0.185, xc=0.145, back=0.085, harden=4, w=0.7),
}


def collection(name):
  col = bpy.data.collections.get(name)
  if not col:
    col = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(col)
  return col


def load_source(key):
  col = collection('SRC_' + key)
  if not any(o.type == 'ARMATURE' for o in col.objects):
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=os.path.join(SRC, FILES[key]))
    for o in [o for o in bpy.data.objects if o not in before]:
      for c in list(o.users_collection): c.objects.unlink(o)
      col.objects.link(o)
      if o.type == 'MESH' and not o.parent: o.hide_set(True); o.hide_render = True   # the importer's bone shape
  arm = next(o for o in col.objects if o.type == 'ARMATURE')
  mesh = next(o for o in col.objects if o.type == 'MESH' and o.parent == arm)
  return arm, mesh


def base_color(mesh):
  """The base color map as a (height, width) brightness array."""
  for n in mesh.data.materials[0].node_tree.nodes:
    if n.type == 'TEX_IMAGE' and n.image and 'basecolor' in n.image.name:
      w, h = n.image.size
      px = np.empty(w * h * 4, dtype=np.float32)
      n.image.pixels.foreach_get(px)
      return px.reshape(h, w, 4)[:, :, :3].sum(axis=2)
  return np.zeros((8, 8), dtype=np.float32)


def dark_texel(lum):
  """UV of the darkest patch of the base color map: the hidden cut ends are capped with it."""
  h, w = lum.shape
  b = 32
  blocks = lum[:h // b * b, :w // b * b].reshape(h // b, b, w // b, b).max(axis=(1, 3))
  iy, ix = np.unravel_index(np.argmin(blocks), blocks.shape)
  return ((ix + 0.5) * b / w, (iy + 0.5) * b / h)


def armor_texel(lum, uvs, at=0.6):
  """Of the given UVs, the one of median brightness: the shoulder box's own paint, for the collar of its hub."""
  h, w = lum.shape
  if not uvs: return (0.5, 0.5)
  val = sorted((float(lum[min(h - 1, int(v % 1 * h)), min(w - 1, int(u % 1 * w))]), u, v) for u, v in uvs)
  return val[int(len(val) * at)][1:]


def cut_arms(bm, P, zc, yb):
  """Cut the bare arms from the shoulder boxes at |x| = xp, split them off and cap both cut ends."""
  xp = P['xp']
  for sx in (1, -1):
    faces = [f for f in bm.faces if max(v.co.z for v in f.verts) > zc and max(v.co.x * sx for v in f.verts) > xp - 0.02]
    geom = set(faces)
    for f in faces: geom.update(f.edges); geom.update(f.verts)
    bmesh.ops.bisect_plane(bm, geom=list(geom), dist=1e-6, plane_co=(sx * xp, 0, 0), plane_no=(sx, 0, 0), clear_inner=False, clear_outer=False)
  def is_arm(f):
    c = f.calc_center_median()
    return abs(c.x) > xp and c.z > zc and c.y < yb
  arm = [f for f in bm.faces if is_arm(f)]
  armset = set(arm)
  # edges between an arm face and a body face, matched by position (the mesh is split along its UV seams)
  key = lambda v: (round(v.co.x, 5), round(v.co.y, 5), round(v.co.z, 5))
  by_edge = {}
  for f in bm.faces:
    if max(abs(v.co.x) for v in f.verts) < xp - 1e-4 or max(v.co.z for v in f.verts) < zc: continue
    for e in f.edges:
      k = tuple(sorted((key(e.verts[0]), key(e.verts[1]))))
      by_edge.setdefault(k, [0, 0])[0 if f in armset else 1] += 1
  seams = [k for k, (a, b) in by_edge.items() if a and b]
  bmesh.ops.split(bm, geom=arm, use_only_faces=True)
  # caps: one facing in on the arm's end, one facing out on the shoulder box
  caps = []
  for sx in (1, -1):
    side = [k for k in seams if k[0][0] * sx > 0]
    if not side: continue
    cx = sum(k[0][0] for k in side) / len(side)
    cy = sum(k[0][1] + k[1][1] for k in side) / (2 * len(side))
    cz = sum(k[0][2] + k[1][2] for k in side) / (2 * len(side))
    def loop(r, out):
      """The cut outline shrunk toward its middle by r and stepped out by `out`, as fresh verts and edges"""
      vs, edges = {}, []
      for a, b in side:
        for p_ in (a, b):
          if p_ not in vs: vs[p_] = bm.verts.new((cx + sx * out, cy + (p_[1] - cy) * r, cz + (p_[2] - cz) * r))
        try: edges.append(bm.edges.new((vs[a], vs[b])))
        except ValueError: pass
      return vs, edges
    def face(vs, facing):
      try: f = bm.faces.new(vs)
      except ValueError: return None
      f.smooth = False
      f.normal_update()
      # flat bands look along the arm, the steps between them look out from the middle
      m = f.calc_center_median()
      out = Vector((0, m.y - cy, m.z - cz)).normalized() + Vector((facing * 0.5, 0, 0))
      if f.normal.dot(out) < 0: f.normal_flip()
      return f
    def fill(edges, facing):
      fs = [g for g in bmesh.ops.triangle_fill(bm, edges=edges, use_beauty=True)['geom'] if isinstance(g, bmesh.types.BMFace)]
      for f in fs:
        f.smooth = False
        f.normal_update()
        if f.normal.x * facing < 0: f.normal_flip()
      return fs
    def band(v0, v1, facing):
      return [f for f in (face([v0[a], v0[b], v1[b], v1[a]], facing) for a, b in side) if f]
    # the arm's end: a flat dark cap looking back at the body, out of sight inside the box
    caps.append((fill(loop(1, 0)[1], -sx), 'arm', sx))
    # the box's end becomes a hub: a painted collar, a ring stepped out from it and a boss in the box's own darker shades, where the arm's axle sits
    v0, _ = loop(1, 0)
    v1, _ = loop(0.7, 0.003)
    v2, _ = loop(0.7, 0.008)
    v3, _ = loop(0.4, 0.008)
    v4, e4 = loop(0.4, 0.012)
    caps.append((band(v0, v1, sx), 'collar', sx))
    caps.append((band(v1, v2, sx) + band(v2, v3, sx), 'hub', sx))
    caps.append((band(v3, v4, sx) + fill(e4, sx), 'box', sx))
  return caps


def solid(bm, dl, uv, group, rings=None, outline=None, thick=None, taper=None, uv_at=None):
  """
  A closed part bound whole to one joint. Either `rings` (lists of points, joined ring to ring and capped at both
  ends) or a flat `outline` given thickness `thick` (a vector, scaled per point by `taper`, so a blade thins to its edge). uv_at(face, point) -> its UV. Returns the faces.
  """
  faces = []
  if outline:
    taper = taper or [1] * len(outline)
    a = [bm.verts.new(p + thick * 0.5 * k) for p, k in zip(outline, taper)]
    b = [bm.verts.new(p - thick * 0.5 * k) for p, k in zip(outline, taper)]
    n = len(outline)
    faces += [bm.faces.new(a), bm.faces.new(b[::-1])]
    faces += [bm.faces.new((a[i], b[i], b[(i + 1) % n], a[(i + 1) % n])) for i in range(n)]
  else:
    vs = [[bm.verts.new(p) for p in ring] for ring in rings]
    n = len(vs[0])
    for r0, r1 in zip(vs, vs[1:]):
      faces += [bm.faces.new((r0[i], r0[(i + 1) % n], r1[(i + 1) % n], r1[i])) for i in range(n)]
    faces += [bm.faces.new(vs[0][::-1]), bm.faces.new(vs[-1])]
  bmesh.ops.recalc_face_normals(bm, faces=faces)
  for i, f in enumerate(faces):
    f.smooth = False
    for l in f.loops:
      l[uv].uv = uv_at(i, l.vert.co)
      l.vert[dl].clear()
      l.vert[dl][group] = 1.0
  return faces


def cone(bm, dl, uv, group, at, direction, length, radius, metal, dark, n=10):
  """A rocket cone: a bell flaring from a throat at `at` to its mouth `length` along `direction`, hollow and dark inside."""
  d = Vector(direction).normalized()
  u = d.orthogonal().normalized(); v = d.cross(u)
  ring = lambda dist, r: [Vector(at) + d * dist + (u * math.cos(6.2832 * i / n) + v * math.sin(6.2832 * i / n)) * r for i in range(n)]
  L, R = length, radius
  rings = [ring(-0.15 * L, 0.62 * R), ring(0.08 * L, 0.5 * R), ring(0.55 * L, 0.84 * R), ring(L, R),   # collar, throat, bell, lip
           ring(L, 0.86 * R), ring(0.3 * L, 0.42 * R)]                                               # and back down the inside
  # (rings 0-3 are the outside: three bands of n faces; then the lip, the inside wall and the two end caps)
  return solid(bm, dl, uv, group, rings=rings, uv_at=lambda i, p_: metal if i < 3 * n else dark)


# The Viridian's fin flares, in Blender's frame for the left side (mirrored for the right): (joint, plane normal,
# thickness at the root, anchor, outline). Each outline point is (x, y, z, share of the thickness there) from an
# anchor measured on the mesh (`anchors` in build()), so a blade is thick where it meets the armor and thin at its tip.
FINS = [
  # a blade off the back of each calf, swept up and back
  ('knee', (1, 0, 0), 0.016, 'calf', [(0, -0.012, 0.04, 1), (0, 0.022, 0.054, 0.6), (0, 0.062, 0.078, 0.15), (0, 0.034, 0.016, 0.5), (0, 0.018, -0.032, 0.7), (0, -0.012, -0.042, 1)]),
  # a blade along the top of each forearm (the outer side once the arm hangs), raked back toward the elbow
  ('elbow', (0, 1, 0), 0.014, 'forearm', [(0.03, 0, -0.008, 1), (0.092, 0, -0.008, 1), (0.074, 0, 0.014, 0.6), (0.022, 0, 0.034, 0.4), (-0.024, 0, 0.05, 0.15), (0.004, 0, 0.018, 0.8)]),
  # a stabilizer either side of the main jets, raked down and back from the pack
  ('chest', (1, 0, 0), 0.014, 'pack', [(0, -0.014, 0.035, 1), (0, 0.03, 0.03, 0.8), (0, 0.105, -0.07, 0.15), (0, 0.092, -0.088, 0.15), (0, 0.03, -0.045, 0.8), (0, -0.014, -0.03, 1)]),
]


def build(key, x=0.0):
  P = PARAMS[key]
  arm_src, mesh_src = load_source(key)
  col = collection('OUT_' + key)
  for o in list(col.objects): bpy.data.objects.remove(o, do_unlink=True)
  arm = arm_src.copy(); arm.data = arm_src.data.copy(); arm.name = 'RIG_' + key
  mesh = mesh_src.copy(); mesh.data = mesh_src.data.copy(); mesh.name = 'MESH_' + key
  col.objects.link(arm); col.objects.link(mesh)
  mesh.parent = arm
  for m in mesh.modifiers:
    if m.type == 'ARMATURE': m.object = arm
  arm.location = (x, 0, 0)
  arm.hide_set(False); mesh.hide_set(False)
  bone = lambda n: arm.data.bones[PRE + n].head_local.copy()
  cut = 'xp' in P
  names = list(JOINTS) + (['pauldron_L', 'pauldron_R'] if cut else [])
  owner = {}
  for joint, bones in JOINTS.items():
    for b in bones: owner[PRE + b] = joint
  old = {g.index: owner.get(g.name) for g in mesh.vertex_groups}
  n_old = len(mesh.vertex_groups)
  new = {n: mesh.vertex_groups.new(name=n).index for n in names}

  bm = bmesh.new()
  bm.from_mesh(mesh.data)
  dl = bm.verts.layers.deform.verify()
  uv = bm.loops.layers.uv.verify()
  elbow, head, waist = bone('LeftForeArm'), bone('Head'), bone('Spine')
  zc = waist.z + 0.02
  yb = elbow.y + P.get('back', 9)
  arm_verts, cap_verts = set(), {}
  if cut:
    caps = cut_arms(bm, P, zc, yb)
    lum = base_color(mesh)
    duv = dark_texel(lum)
    capped = {f for fs, kind, sx in caps for f in fs}
    near = [tuple(l[uv].uv) for f in bm.faces if f not in capped for l in f.loops
            if P['xp'] - 0.03 < abs(l.vert.co.x) < P['xp'] - 0.002 and l.vert.co.z > zc and l.vert.co.y < yb]
    auv = armor_texel(lum, near)
    huv = armor_texel(lum, near, 0.5)    # a shade under the box's paint
    buv = armor_texel(lum, near, 0.38)   # and one under that, for the boss
    for fs, kind, sx in caps:
      for f in fs:
        for l in f.loops:
          l[uv].uv = {'collar': auv, 'hub': huv, 'box': buv}.get(kind, duv)
          cap_verts[l.vert] = (kind, sx)
    for f in bm.faces:
      c = f.calc_center_median()
      if abs(c.x) > P['xp'] and c.z > zc and c.y < yb: arm_verts.update(f.verts)
  # The backpack: everything behind the arms above the waist, followed down through the mesh to the ends of
  # whatever hangs from it (the mesh is split along its UV seams, so neighbours are also matched by position)
  pack = set()
  if cut:
    pos = lambda v: (round(v.co.x, 5), round(v.co.y, 5), round(v.co.z, 5))
    same = {}
    for v in bm.verts: same.setdefault(pos(v), []).append(v)
    pack = {v for v in bm.verts if v.co.z > zc and v.co.y > yb and v not in arm_verts and v not in cap_verts}
    stack, low = list(pack), zc - P.get('drop', 0)
    while stack:
      v = stack.pop()
      for n in [e.other_vert(v) for e in v.link_edges] + same[pos(v)]:
        if n in pack or n in arm_verts or n in cap_verts: continue
        if n.co.y > yb + 0.012 and n.co.z > low and abs(n.co.x) > 0.085:
          pack.add(n); stack.append(n)
  hard = P.get('harden', 4)
  for v in bm.verts:
    s = 'L' if v.co.x > 0 else 'R'
    w = {}
    for g, x_ in v[dl].items():
      j = old.get(g)
      if j and x_ > 0: w[j] = w.get(j, 0.0) + x_
    if cut:
      chain = [a + '_' + s for a in ARM]
      cap = cap_verts.get(v)
      if cap: w = {('shoulder_' if cap[0] == 'arm' else 'pauldron_') + ('L' if cap[1] > 0 else 'R'): 1.0}
      elif v in arm_verts:
        # the bare arm: nothing but its own chain moves it
        lost = sum(x_ for j, x_ in w.items() if j not in chain)
        w = {j: x_ for j, x_ in w.items() if j in chain}
        w[chain[0]] = w.get(chain[0], 0.0) + lost + 1e-6
      else:
        a = sum(x_ for j, x_ in w.items() if j.split('_')[0] in ARM)
        w = {j: x_ for j, x_ in w.items() if j.split('_')[0] not in ARM}
        if v in pack: w = {'chest': 1.0}                                             # backpack
        elif v.co.z > head.z + 0.02 and abs(v.co.x) < 0.07: w = {'head': 1.0}        # crest and antennas
        elif a > 0: w['pauldron_' + s] = a                                            # the shoulder box
    tot = sum(x_ ** hard for x_ in w.values()) or 1.0
    w = {j: (x_ ** hard) / tot for j, x_ in w.items() if (x_ ** hard) / tot > 0.03}
    tot = sum(w.values())
    v[dl].clear()
    if tot > 0:
      for j, x_ in w.items(): v[dl][new[j]] = x_ / tot
    else: v[dl][new['chest']] = 1.0
  # where things are on the mesh, for the markers
  co = [v.co.copy() for v in bm.verts]
  def back_of(x0, z0, r=0.035):
    ys = [c.y for c in co if abs(abs(c.x) - x0) < r and abs(c.z - z0) < r]
    return max(ys) if ys else 0.0
  chest, knee, ankle = bone('Spine2'), bone('LeftLeg'), bone('LeftFoot')
  shin = knee.lerp(ankle, 0.5)
  markers = {
    'thr_main': P.get('main') or ((0.07, back_of(0.07, chest.z - 0.03) - 0.01, chest.z - 0.03), (0.2, 0.45, -1)),
    'thr_vern': ((0.11, back_of(0.11, chest.z + 0.05) - 0.01, chest.z + 0.05), (0.25, 1, 0.05)),
    'thr_calf': ((shin.x, max([c.y for c in co if abs(c.x - shin.x) < 0.04 and abs(c.z - shin.z) < 0.03] or [shin.y]) - 0.012, shin.z), (0, 0.6, -0.8)),
    'thr_sole': ((ankle.x, ankle.y + 0.01, 0.012), (0, 0.15, -1)),
    'mount_back': ((0.1, back_of(0.1, chest.z + 0.05) - 0.055, chest.z + 0.06), (0, 0, 1)),
    'mount_leg': ((max([c.x for c in co if c.x > 0 and abs(c.z - shin.z) < 0.012 and abs(c.y - shin.y) < 0.03] or [shin.x]) - 0.03, shin.y, shin.z), (1, 0, 0)),
  }

  if cut:
    # Rocket cones at the calf thrusters, sized like the plumes the game lights there (tripo-mech.js: a plume starts
    # 1.2 nozzle sizes out from its marker), in the model's own dark metal. The back thrusters (main and vernier) get
    # the gimballed nozzle from tools/tripo/build_backparts.py in the game instead, so they have no cone here.
    sample = [tuple(l[uv].uv) for i, f in enumerate(bm.faces) if i % 5 == 0 and f not in capped for l in f.loops]
    metal = armor_texel(lum, sample, 0.34)
    big = 1 + 0.35 * P.get('w', 0)
    for name, size, joint in (('thr_calf', 0.1, 'knee'),):
      at, d = markers[name]
      for sx in (1, -1):
        g = new[joint if joint == 'chest' else f"{joint}_{'L' if sx > 0 else 'R'}"]
        for off in ((-0.012, 0.012) if name == 'thr_calf' else (0,)):
          cone(bm, dl, uv, g, (at[0] * sx + off, at[1], at[2]), (d[0] * sx, d[1], d[2]), 1.2 * size * big / 8.3,
               (0.6 if name == 'thr_main' else 0.72) * size * big / 8.3, metal, duv)
    if P.get('fins'):
      # Fin flares, painted from the wings: a small patch of their texture is laid flat across each blade
      wing = [tuple(l[uv].uv) for v in pack for l in v.link_loops] or sample
      fuv = armor_texel(lum, wing, 0.8)
      euv = armor_texel(lum, wing, 0.97)   # the wings' pale trim
      el, hand = bone('LeftForeArm'), bone('LeftHand')
      anchors = {
        'calf': Vector((shin.x + 0.012, markers['thr_calf'][0][1] + 0.012, shin.z + 0.03)),
        'forearm': Vector((el.x, el.y, el.z + max([c.z - el.z for c in co if el.x + 0.03 < c.x < el.x + 0.1 and abs(c.y - el.y) < 0.02] or [0.03]))),
        'pack': Vector((0.045, back_of(0.045, chest.z - 0.03), chest.z - 0.03)),
      }
      for joint, normal, thick, anchor, outline in FINS:
        for sx in (1, -1):
          g = new[joint if joint == 'chest' else f"{joint}_{'L' if sx > 0 else 'R'}"]
          pts = [Vector(((anchors[anchor].x + q[0]) * sx, anchors[anchor].y + q[1], anchors[anchor].z + q[2])) for q in outline]
          taper = [q[3] for q in outline]
          nrm = Vector(normal)
          a_, b_ = nrm.orthogonal().normalized(), nrm.cross(nrm.orthogonal()).normalized()
          solid(bm, dl, uv, g, outline=pts, thick=nrm * thick, taper=taper,
                uv_at=lambda i, p_, o=pts[0]: (fuv[0] + (p_ - o).dot(a_) * 0.03, fuv[1] + (p_ - o).dot(b_) * 0.03))
          # a pale edge strip round the blade's free edge, standing a little proud of it, like the wings' own trim
          mid = sum(pts, Vector()) / len(pts)
          free = [i for i, k in enumerate(taper) if k < 1]
          rim = [pts[i] for i in free] + [pts[i].lerp(mid, 0.3) for i in reversed(free)]
          rim_taper = [taper[i] + 0.3 for i in free] + [taper[i] + 0.45 for i in reversed(free)]
          solid(bm, dl, uv, g, outline=rim, thick=nrm * thick, taper=rim_taper, uv_at=lambda i, p_: euv)

  bm.to_mesh(mesh.data)
  bm.free()
  for g in list(mesh.vertex_groups)[:n_old]: mesh.vertex_groups.remove(g)
  if key == 'pilot': markers = {'thr_main': ((0.045, back_of(0.045, chest.z + 0.02) - 0.005, chest.z), (0, 0.2, -1))}

  # the bones: keep one per joint, drop the rest, add the shoulder boxes and the markers
  bpy.context.view_layer.objects.active = arm
  bpy.ops.object.mode_set(mode='EDIT')
  eb = arm.data.edit_bones
  keep = {PRE + bones[0]: joint for joint, bones in JOINTS.items()}
  for b in list(eb):
    if b.name in keep: b.name = keep[b.name]
    else: eb.remove(b)
  for b in eb: b.use_connect = False
  if cut:
    for k, sx in (('L', 1), ('R', -1)):
      b, e = eb['shoulder_' + k], eb['elbow_' + k]
      t = (P['xc'] - abs(b.head.x)) / (abs(e.head.x) - abs(b.head.x))
      b.head = b.head.lerp(e.head, t)
      b.tail = e.head
      p = eb.new('pauldron_' + k)
      p.head = b.head; p.tail = b.head + Vector((0, 0, 0.05)); p.parent = eb['chest']
  for name, (head_, direction) in markers.items():
    for k, sx in (('L', 1), ('R', -1)):
      b = eb.new(f'{name}_{k}')
      h = Vector((head_[0] * sx, head_[1], head_[2]))
      b.head = h; b.tail = h + Vector((direction[0] * sx, direction[1], direction[2])).normalized() * 0.05
      b.use_deform = False
  bpy.ops.object.mode_set(mode='OBJECT')
  return arm, mesh


def shrink_textures(mesh, key):
  """Copies of the material's images at game sizes; the source images are left alone."""
  old = bpy.data.materials.get('tripo_' + key)
  mat = load_source(key)[1].data.materials[0].copy()
  if old: bpy.data.materials.remove(old)
  mat.name = 'tripo_' + key
  mesh.data.materials[0] = mat
  for n in mat.node_tree.nodes:
    if n.type != 'TEX_IMAGE' or not n.image: continue
    src = n.image
    kind = 'color' if 'basecolor' in src.name else 'normal' if 'normal' in src.name else 'rm'
    size = 2048 if kind == 'color' else 1024
    old = bpy.data.images.get(f'{key}_{kind}')
    if old: bpy.data.images.remove(old)
    img = src.copy()
    img.name = f'{key}_{kind}'
    img.scale(size, size)
    n.image = img
  if key == 'pilot': glow_lines(mat, key)
  return mat


def glow_lines(mat, key):
  """An emissive map for the pilot's suit: only what is painted red (its piping and visor) glows."""
  nodes = mat.node_tree.nodes
  color = bpy.data.images[f'{key}_color']
  w, h = color.size
  px = np.empty(w * h * 4, dtype=np.float32)
  color.pixels.foreach_get(px)
  px = px.reshape(h, w, 4)[::2, ::2]
  red = np.clip((px[:, :, 0] - np.maximum(px[:, :, 1], px[:, :, 2]) - 0.06) * 4.0, 0, 1)
  out = np.zeros((h // 2, w // 2, 4), dtype=np.float32)
  out[:, :, 0] = red; out[:, :, 1] = red * 0.12; out[:, :, 2] = red * 0.1; out[:, :, 3] = 1
  old = bpy.data.images.get(f'{key}_glow')
  if old: bpy.data.images.remove(old)
  img = bpy.data.images.new(f'{key}_glow', w // 2, h // 2)
  img.pixels.foreach_set(out.ravel())
  img.pack()
  tex = nodes.new('ShaderNodeTexImage')
  tex.image = img
  bsdf = next(n for n in nodes if n.type == 'BSDF_PRINCIPLED')
  mat.node_tree.links.new(tex.outputs['Color'], bsdf.inputs['Emission Color'])
  bsdf.inputs['Emission Strength'].default_value = 1.0


def export(key, arm, mesh):
  os.makedirs(OUT, exist_ok=True)
  shrink_textures(mesh, key)
  bpy.ops.object.select_all(action='DESELECT')
  arm.select_set(True); mesh.select_set(True)
  bpy.context.view_layer.objects.active = arm
  x = arm.location.x
  arm.location.x = 0
  path = os.path.join(OUT, key + '.glb')
  bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_image_format='JPEG', export_jpeg_quality=84,
                            export_animations=False, export_skins=True, export_def_bones=False, export_yup=True, export_apply=False,
                            export_tangents=False, export_morph=False)
  arm.location.x = x
  return os.path.getsize(path)


def run(keys=None, do_export=False):
  keys = keys or [k for k in os.environ.get('TRIPO_ONLY', '').split(',') if k] or list(FILES)
  out = {}
  for key in keys:
    arm, mesh = build(key, x=list(FILES).index(key) * 1.3)
    out[key] = export(key, arm, mesh) if do_export else len(mesh.data.vertices)
  return out


if __name__ == '__main__':
  print(run(do_export=os.environ.get('TRIPO_EXPORT') == '1'))
