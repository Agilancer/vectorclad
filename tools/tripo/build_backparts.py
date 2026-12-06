# The Tripo frames' back parts, modeled in Blender and written to assets/tripo-frames/backparts.glb:
#   nozzle_mount  the fixed octagonal collar a thruster sits in, sunk into the armor
#   nozzle_bell   the bell that gimbals: a dark core cone under twelve petals that fan out from a hinge ring and turn
#                 back in a little at a serrated mouth, heat-tinted toward their tips (vertex colors), and a black
#                 inner wall
#   nozzle_heat   the inside of the bell, drawn by the game as the additive glow that lights with the thrust
#   pylon         a booster pylon (the left one; the game mirrors it): a broad armor plate facing back, chisel-tipped
#                 up and out, with a raised panel, a trim band and a vent slot, on a dark root block with a hinge
#                 knuckle across its front and a socket in its back for the vernier nozzle
# Nozzle units: the mouth's radius is about 0.85 (NOZZLE_R in tripo-mech.js) and the exhaust runs down -Z (the game's
# -Y), throat at the origin.
# Pylon units: the frames' model units (a frame is about 1 tall), hinge at the origin, +X out, -Y front, +Z up.
# Materials are named by role (bp_metal, bp_dark, bp_heat, bp_core, bp_plate, bp_trim); the game paints them per frame.
#
#   pylon_wear.png, pylon_orm.png  the pylon's wear, baked off its own shape with Cycles (bake_wear)
# Run it in Blender (the MCP, or `blender -b -P tools/tripo/build_backparts.py`); BACKPARTS_EXPORT=1 writes the GLB
# and the two PNGs.
import bpy, bmesh, math, os
from mathutils import Vector

try:
  HERE = os.path.dirname(os.path.abspath(__file__))
except NameError:
  HERE = os.environ['TRIPO_HERE']
REPO = os.path.dirname(os.path.dirname(HERE))
OUT = os.path.join(REPO, 'assets', 'tripo-frames', 'backparts.glb')
TAU = 2 * math.pi

# Vertex colors (linear RGB) on the metal: gunmetal, a cooler steel at the collar, and the heat tint by the mouth
GUN = (0.105, 0.11, 0.12)
STEEL = (0.16, 0.17, 0.185)
HEAT = (0.26, 0.14, 0.06)      # straw-bronze where the bell runs hot
BLUE = (0.08, 0.09, 0.2)       # and a blued band at the very lip


def material(name, color, metal=0.8, rough=0.4):
  m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
  m.use_nodes = True
  # Built afresh every run, so nothing a preview hung on it (the pylon's wear image) rides along into the GLB
  nt = m.node_tree
  nt.nodes.clear()
  out = nt.nodes.new('ShaderNodeOutputMaterial')
  b = nt.nodes.new('ShaderNodeBsdfPrincipled')
  nt.links.new(b.outputs['BSDF'], out.inputs['Surface'])
  b.inputs['Metallic'].default_value = metal
  b.inputs['Roughness'].default_value = rough
  # The vertex colors multiply the base color (and the glTF exporter only writes COLOR_0 for a material that uses them)
  vc = nt.nodes.new('ShaderNodeVertexColor'); vc.layer_name = 'Col'
  mix = nt.nodes.new('ShaderNodeMix'); mix.data_type = 'RGBA'; mix.blend_type = 'MULTIPLY'
  mix.inputs['Factor'].default_value = 1.0
  nt.links.new(vc.outputs['Color'], mix.inputs[6])
  mix.inputs[7].default_value = (*color, 1)
  nt.links.new(mix.outputs[2], b.inputs['Base Color'])
  return m


def collection(name):
  col = bpy.data.collections.get(name)
  if not col:
    col = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(col)
  for o in list(col.objects): bpy.data.objects.remove(o, do_unlink=True)
  return col


class Builder:
  """A bmesh with a vertex-color layer and a UV layer, faces tagged by material slot"""
  def __init__(self, mats):
    self.bm = bmesh.new()
    self.col = self.bm.loops.layers.float_color.new('Col')
    self.uv = self.bm.loops.layers.uv.new('UVMap')
    self.mats = mats

  def face(self, verts, mat, color=(1, 1, 1), uvs=None):
    f = self.bm.faces.new(verts)
    f.material_index = self.mats.index(mat)
    f.smooth = False
    for i, l in enumerate(f.loops):
      c = color(l.vert.co) if callable(color) else color
      l[self.col] = (*c, 1.0)
      l[self.uv].uv = uvs[i] if uvs else (0.5, 0.5)
    return f

  def rings(self, rings, mat, color=(1, 1, 1), closed=True, uv_v=None, smooth=False):
    """Bands of quads between consecutive rings of points; uv_v[i] gives ring i its v, u runs round the ring"""
    vs = [[self.bm.verts.new(p) for p in r] for r in rings]
    n = len(vs[0])
    out = []
    for k, (r0, r1) in enumerate(zip(vs, vs[1:])):
      for i in range(n if closed else n - 1):
        j = (i + 1) % n
        uvs = None
        if uv_v: uvs = [(i / n, uv_v[k]), (i / n, uv_v[k + 1]), ((i + 1) / n, uv_v[k + 1]), ((i + 1) / n, uv_v[k])]
        f = self.face((r0[i], r1[i], r1[j], r0[j]), mat, color, uvs)
        f.smooth = smooth
        out.append(f)
    return vs, out

  def cap(self, ring_verts, mat, color, flip=False):
    return self.face(ring_verts[::-1] if flip else ring_verts, mat, color)

  def solid(self, rings, mat, color, smooth=False):
    vs, fs = self.rings(rings, mat, color, smooth=smooth)
    self.cap(vs[0], mat, color, flip=True)
    self.cap(vs[-1], mat, color)
    return vs

  def finish(self, name, col, recalc=True, inward=None):
    """recalc: point every face out of its own piece. inward: a material whose faces must face the Z axis instead
    (the inside of a bell, an open surface seen from within)"""
    if recalc: bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces)
    if inward is not None:
      k = self.mats.index(inward)
      for f in self.bm.faces:
        c = f.calc_center_median()
        if f.material_index == k and f.normal.x * c.x + f.normal.y * c.y > 0: f.normal_flip()
    me = bpy.data.meshes.new(name)
    self.bm.to_mesh(me)
    self.bm.free()
    for m in self.mats: me.materials.append(m)
    ob = bpy.data.objects.new(name, me)
    col.objects.link(ob)
    return ob


def circle(r, z, n, a0=0.0):
  return [Vector((r * math.cos(a0 + TAU * i / n), r * math.sin(a0 + TAU * i / n), z)) for i in range(n)]


# ---- the nozzle -------------------------------------------------------------------------------------------------

L = 1.0                                          # throat to the petals' tips
def core_r(z):
  """The core bell's outer radius at depth z (0 at the throat): a near-straight cone whose end turns back in a little
  (about 12 degrees off the axis at the tips, against 20 down the bell), so the mouth reads as a nozzle, not a
  shuttlecock's skirt"""
  s = min(1.0, max(0.0, -z / L))
  return 0.47 + 0.38 * s ** 0.9 - 0.02 * s ** 6


def tint(p):
  """Gunmetal, warming to straw-bronze down the petals and blued at their tips"""
  s = min(1.0, max(0.0, -p.z / L))
  h = max(0.0, (s - 0.3) / 0.7) ** 1.3
  c = [STEEL[i] + (HEAT[i] - STEEL[i]) * h for i in range(3)]
  if s > 0.88: c = [c[i] + (BLUE[i] - c[i]) * min(1, (s - 0.88) / 0.12) * 0.8 for i in range(3)]
  return c


def build_nozzle(col, mats):
  metal, dark, heat, core = mats['bp_metal'], mats['bp_dark'], mats['bp_heat'], mats['bp_core']
  n, petals = 36, 12
  CORE = tuple(c * 0.55 for c in GUN)
  zs = [0.04 - (0.96 + 0.04) * (i / 10) for i in range(11)]

  B = Builder([metal, dark, core])
  # The core: a dark cone under the petals, and its black inner wall back up to the throat
  B.rings([circle(core_r(z), z, n) for z in zs] + [circle(core_r(-0.96) - 0.045, -0.96, n)], metal, CORE, smooth=True)
  B.rings([circle(core_r(-0.96) - 0.045, -0.96, n)] + [circle(core_r(z) - 0.045, z, n) for z in reversed(zs)], dark, (0.015, 0.015, 0.018))
  # Twelve petals, hinged at a ring by the throat and fanning out to a serrated mouth: each a plate with chamfered
  # edges, narrow at the root and nearly touching its neighbors at the tip, which is cut to a shallow point
  sector = TAU / petals
  pz = [-0.11 - (L - 0.11) * (i / 8) for i in range(9)]
  for k in range(petals):
    a0 = sector * (k + 0.5)
    rings = []
    for i, z in enumerate(pz):
      s = i / (len(pz) - 1)
      half = sector * (0.3 + 0.13 * s)
      r, t = core_r(z) + 0.004, 0.045 - 0.012 * s
      pts = []
      for da, dr in ((-half, 0), (-half * 0.92, t), (-half * 0.6, t * 1.15), (half * 0.6, t * 1.15), (half * 0.92, t), (half, 0)):
        a = a0 + da
        pts.append(Vector(((r + dr) * math.cos(a), (r + dr) * math.sin(a), z)))
      rings.append(pts)
    vs, fs = B.rings(rings, metal, tint)
    B.cap(vs[0], metal, tint, flip=True)
    tip = B.cap(vs[-1], metal, tint)
    for j, v in enumerate(vs[-1]): v.co.z += 0.045 * abs(j - 2.5) / 2.5      # the pointed tip
  # The throat closed by a flame holder: a plate with a spike at its center, so the bell can't be seen through. Its
  # own material (bp_core): the game lights it with the thrust, or from behind it reads as a pupil in a glowing eye
  fr = core_r(-0.03) - 0.045
  B.rings([circle(fr, -0.03, n), circle(fr * 0.35, -0.04, n), circle(0.02, -0.26, n)], core, (1, 1, 1))
  # The hinge ring the petals swing from, with a knuckle at every petal's root
  hr = core_r(-0.08)
  B.rings([circle(hr - 0.01, -0.02, n), circle(hr + 0.06, -0.04, n), circle(hr + 0.06, -0.15, n), circle(hr - 0.01, -0.17, n)], metal, STEEL)
  for k in range(petals):
    a = sector * (k + 0.5)
    c = Vector((math.cos(a), math.sin(a), 0))
    t = Vector((-math.sin(a), math.cos(a), 0))
    box = lambda z, w: [c * (hr + 0.05) + t * w, c * (hr + 0.1) + t * w, c * (hr + 0.1) - t * w, c * (hr + 0.05) - t * w]
    B.solid([[p + Vector((0, 0, z)) for p in box(0, 0.05)] for z in (-0.06, -0.14)], metal, GUN)
  bell = B.finish('nozzle_bell', col, inward=dark)

  # The fixed collar: an octagon sunk into the armor, chamfered where the bell comes out, with eight bolt heads
  C = Builder([metal])
  o = [(0.72, 0.34), (0.72, 0.03), (0.64, -0.05), (0.5, -0.05), (0.5, 0.34)]
  rings = [circle(r / math.cos(math.pi / 8), z, 8, math.pi / 8) for r, z in o]
  C.rings(rings + [rings[0]], metal, STEEL)
  for k in range(8):
    a = TAU * (k + 0.5) / 8
    c = Vector((0.62 * math.cos(a), 0.62 * math.sin(a), 0.0))
    C.solid([[p + c for p in circle(0.035, z, 6, a)] for z in (-0.04, -0.08)], metal, GUN)
  mount = C.finish('nozzle_mount', col)

  # The inside of the bell for the glow: outward normals (the game draws its back faces), v = 1 at the throat
  H = Builder([heat])
  hz = [0.0 - 0.96 * (i / 8) for i in range(9)]
  H.rings([circle(core_r(z) - 0.055, z, 24) for z in hz], heat, (1, 1, 1), uv_v=[1 - i / 8 for i in range(9)])
  heat_ob = H.finish('nozzle_heat', col, recalc=False)
  for f in heat_ob.data.polygons: f.use_smooth = True
  return mount, bell, heat_ob


# ---- the pylon ----------------------------------------------------------------------------------------------------

# The pylon's plate seen from behind (x out, z up), counterclockwise: a narrow root, a broad middle and a chisel tip
# swept up and out
PLATE = [(-0.016, 0.06), (0.026, 0.06), (0.052, 0.12), (0.056, 0.19), (0.046, 0.262), (0.014, 0.232), (-0.024, 0.168), (-0.028, 0.098)]


def inset(pts, d):
  """The outline moved in by d (each point toward the centroid, scaled per axis so the border is even)"""
  cx = sum(p[0] for p in pts) / len(pts); cz = sum(p[1] for p in pts) / len(pts)
  out = []
  for x, z in pts:
    vx, vz = x - cx, z - cz
    l = math.hypot(vx, vz) or 1
    out.append((x - vx / l * d, z - vz / l * d))
  return out


def build_pylon(col, mats):
  plate, trim, dark, metal = mats['bp_plate'], mats['bp_trim'], mats['bp_dark'], mats['bp_metal']
  P = Builder([plate, trim, dark, metal])
  at = lambda pts, y: [Vector((x, y, z)) for x, z in pts]
  # The plate: the edges are the trim color, the back (+Y) is the armor with a chamfer round it, and the face toward
  # the frame is the armor a shade darker
  F, Bk = -0.01, 0.014
  rings = [at(PLATE, F), at(PLATE, Bk), at(inset(PLATE, 0.005), Bk + 0.005)]
  vs, fs = P.rings(rings, trim, (1, 1, 1))
  n = len(PLATE)
  for f in fs[n:]: f.material_index = 0                       # the chamfer is armor
  for f in fs[n:]:
    for l in f.loops: l[P.col] = (0.8, 0.8, 0.8, 1)           # a shade darker than the panel
  P.cap(vs[0], plate, (0.55, 0.55, 0.55), flip=True)          # the face toward the frame: the armor in shadow
  back = P.cap(vs[-1], plate, (0.8, 0.8, 0.8))
  # A raised panel on the back, the armor's full color, and a trim band across its foot
  pan = inset(PLATE, 0.016)
  P.solid([at(pan, Bk + 0.004), at(pan, Bk + 0.0095)], plate, (1, 1, 1))
  band = [(-0.012, 0.084), (0.03, 0.084), (0.04, 0.104), (-0.018, 0.104)]
  P.solid([at(band, Bk + 0.004), at(band, Bk + 0.0105)], trim, (1, 1, 1))
  # A dark vent slot up the panel's outer side
  slot = [(0.03, 0.13), (0.04, 0.13), (0.04, 0.2), (0.03, 0.2)]
  P.solid([at(slot, Bk + 0.008), at(slot, Bk + 0.0115)], dark, (1, 1, 1))
  # The root block under the plate: dark metal, chamfered, with the hinge knuckle across its front and a socket in its
  # back where the vernier nozzle sits
  blk = [(-0.018, -0.016), (0.028, -0.016), (0.033, -0.006), (0.033, 0.062), (-0.024, 0.062), (-0.024, -0.006)]
  P.solid([at(blk, -0.018), at(blk, 0.02)], metal, GUN)
  kn = [[Vector((x, -0.016 + 0.011 * math.cos(TAU * i / 10), 0.01 + 0.011 * math.sin(TAU * i / 10))) for i in range(10)] for x in (-0.03, 0.04)]
  P.solid(kn, metal, STEEL, smooth=True)
  sock = [Vector((0.005 + 0.016 * math.cos(TAU * i / 8 + math.pi / 8), 0.02, 0.022 + 0.016 * math.sin(TAU * i / 8 + math.pi / 8))) for i in range(8)]
  P.solid([sock, [v + Vector((0, 0.004, 0)) for v in sock]], metal, STEEL)
  return P.finish('pylon', col)


# ---- the pylon's surface: wear baked off its own shape ------------------------------------------------------------

WEAR = os.path.join(REPO, 'assets', 'tripo-frames', 'pylon_wear.png')   # gray: the armor's shade (0.8 = as painted)
ORM = os.path.join(REPO, 'assets', 'tripo-frames', 'pylon_orm.png')     # green: roughness, blue: metalness (glTF order)
BAKE = 512


def unwrap(ob):
  """Smart UV islands for the pylon (it was modeled with no UVs worth baking to)"""
  vl = bpy.context.view_layer
  prev = vl.objects.active
  if bpy.context.mode != 'OBJECT': bpy.ops.object.mode_set(mode='OBJECT')
  vl.objects.active = ob
  try:
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=math.radians(60), island_margin=0.02, scale_to_bounds=True)
  finally:
    bpy.ops.object.mode_set(mode='OBJECT')
    vl.objects.active = prev


def bake_wear(ob, do_save=False):
  """Bake the pylon's wear into two images, through a throwaway material on a copy of it (Cycles, emission only):
  grime in the crevices (ambient occlusion), worn bright edges where a bevel turns the normal on a convex corner,
  a mottled grunge with a few streaks running down the plate, and two engraved panel seams across the back.
  The second image is the roughness (grime rougher, worn edges polished) and metalness (worn edges bare metal)."""
  scn = bpy.context.scene
  prev_engine = scn.render.engine
  try: scn.render.engine = 'CYCLES'
  except TypeError as e: raise RuntimeError(f'Cycles is needed to bake the pylon: {e}')
  scn.cycles.samples = 48
  scn.cycles.device = 'CPU'
  bk = ob.copy(); bk.data = ob.data.copy(); bk.name = 'pylon_bake'
  for c in ob.users_collection: c.objects.link(bk)
  m = bpy.data.materials.new('bp_bake'); m.use_nodes = True
  nt = m.node_tree; N = nt.nodes; Lk = nt.links.new
  for n in list(N):
    if n.type != 'OUTPUT_MATERIAL': N.remove(n)
  out = next(n for n in N if n.type == 'OUTPUT_MATERIAL')
  bk.data.materials.clear(); bk.data.materials.append(m)
  for p in bk.data.polygons: p.material_index = 0

  def node(kind, **inputs):
    n = N.new(kind)
    for k, v in inputs.items(): n.inputs[k].default_value = v
    return n
  def math_(op, a, b=None, clamp=False):
    n = N.new('ShaderNodeMath'); n.operation = op; n.use_clamp = clamp
    for i, v in enumerate((a, b)):
      if v is None: continue
      if isinstance(v, (int, float)): n.inputs[i].default_value = v
      else: Lk(v, n.inputs[i])
    return n.outputs[0]
  tc = N.new('ShaderNodeTexCoord')
  geo = N.new('ShaderNodeNewGeometry')
  ao = N.new('ShaderNodeAmbientOcclusion'); ao.samples = 16; ao.only_local = True
  ao.inputs['Distance'].default_value = 0.01
  bev = N.new('ShaderNodeBevel'); bev.samples = 8; bev.inputs['Radius'].default_value = 0.0008
  dot = N.new('ShaderNodeVectorMath'); dot.operation = 'DOT_PRODUCT'
  Lk(bev.outputs['Normal'], dot.inputs[0]); Lk(geo.outputs['Normal'], dot.inputs[1])
  # Grunge: noise in object space, and streaks stretched down the plate
  def noise(scale, detail=4.0):
    n = N.new('ShaderNodeTexNoise'); n.noise_dimensions = '3D'
    n.inputs['Scale'].default_value = 1.0; n.inputs['Detail'].default_value = detail
    mp = N.new('ShaderNodeMapping'); mp.inputs['Scale'].default_value = scale
    Lk(tc.outputs['Object'], mp.inputs['Vector']); Lk(mp.outputs['Vector'], n.inputs['Vector'])
    return n.outputs['Fac']
  grunge = math_('MULTIPLY', noise((120, 120, 120)), noise((420, 420, 420), 2.0))
  dirt = math_('MINIMUM', noise((35, 35, 35), 2.0), 0.5)          # broad patches, flattened at the top
  streak = math_('POWER', noise((260, 260, 22), 2.0), 3.0)
  # Edge: where the bevel bends the normal, only on open (convex) corners, which the occlusion leaves lit, and
  # chipped: broken up by a fine noise, so it reads as wear and not as an outline
  chips = math_('GREATER_THAN', noise((700, 700, 700), 3.0), 0.5)
  edge = math_('MULTIPLY', math_('MULTIPLY', math_('SUBTRACT', 1.0, dot.outputs['Value']), 14.0, clamp=True),
               math_('MULTIPLY', math_('GREATER_THAN', ao.outputs['AO'], 0.82), chips))
  # Panel seams: thin grooves across the back of the plate (object space, the left pylon's units)
  sep = N.new('ShaderNodeSeparateXYZ'); Lk(tc.outputs['Object'], sep.inputs['Vector'])
  seam1 = math_('LESS_THAN', math_('ABSOLUTE', math_('SUBTRACT', sep.outputs['Z'], 0.152)), 0.0011)
  diag = math_('SUBTRACT', sep.outputs['X'], math_('ADD', math_('MULTIPLY', sep.outputs['Z'], 0.32), -0.05))
  seam2 = math_('MULTIPLY', math_('LESS_THAN', math_('ABSOLUTE', diag), 0.0011), math_('GREATER_THAN', sep.outputs['Z'], 0.152))
  seams = math_('MAXIMUM', seam1, seam2)
  grime = math_('SUBTRACT', 1.0, ao.outputs['AO'])
  # The shade: 0.8 is the armor as painted; grime and seams darken it, grunge mottles it, worn edges lift it
  shade = math_('ADD', 0.9, math_('MULTIPLY', grunge, -0.5))
  shade = math_('SUBTRACT', shade, math_('MULTIPLY', math_('SUBTRACT', 0.5, dirt), 0.3))
  shade = math_('SUBTRACT', shade, math_('MULTIPLY', grime, 0.55))
  shade = math_('SUBTRACT', shade, math_('MULTIPLY', streak, 0.2))
  shade = math_('MULTIPLY', shade, math_('SUBTRACT', 1.0, math_('MULTIPLY', seams, 0.6)))
  shade = math_('ADD', shade, math_('MULTIPLY', edge, 0.28), clamp=True)
  rough = math_('ADD', 0.55, math_('MULTIPLY', grime, 0.4))
  rough = math_('ADD', rough, math_('MULTIPLY', grunge, 0.25))
  rough = math_('SUBTRACT', rough, math_('MULTIPLY', edge, 0.3), clamp=True)
  metal = math_('ADD', 0.8, math_('MULTIPLY', edge, 0.2), clamp=True)
  em = N.new('ShaderNodeEmission'); Lk(em.outputs['Emission'], out.inputs['Surface'])
  rgb = N.new('ShaderNodeCombineXYZ'); tex = N.new('ShaderNodeTexImage')
  imgs = {}
  # The bake works on the selection: only the copy, made active, for the length of it
  vl = bpy.context.view_layer
  was = [o for o in vl.objects if o.select_get()], vl.objects.active
  for o in was[0]: o.select_set(False)
  bk.select_set(True); vl.objects.active = bk
  try:
    for key, chans in (('wear', (shade, shade, shade)), ('orm', (1.0, rough, metal))):
      img = bpy.data.images.get('bp_pylon_' + key) or bpy.data.images.new('bp_pylon_' + key, BAKE, BAKE, alpha=False, float_buffer=False)
      img.colorspace_settings.name = 'Non-Color'
      for i, c in enumerate(chans):
        for l in list(rgb.inputs[i].links): nt.links.remove(l)
        if isinstance(c, float): rgb.inputs[i].default_value = c
        else: Lk(c, rgb.inputs[i])
      Lk(rgb.outputs['Vector'], em.inputs['Color'])
      tex.image = img; N.active = tex
      bpy.ops.object.bake(type='EMIT', margin=6, use_clear=True)
      imgs[key] = img
    if do_save:
      for key, path in (('wear', WEAR), ('orm', ORM)):
        imgs[key].filepath_raw = path; imgs[key].file_format = 'PNG'; imgs[key].save()
  finally:
    bpy.data.objects.remove(bk, do_unlink=True)
    bpy.data.materials.remove(m)
    scn.render.engine = prev_engine
    for o in was[0]: o.select_set(True)
    vl.objects.active = was[1]
  return imgs


def run(do_export=False):
  col = collection('BACKPARTS')
  mats = {
    'bp_metal': material('bp_metal', (1, 1, 1), 0.8, 0.5),   # tinted by the vertex colors
    'bp_dark': material('bp_dark', (0.03, 0.03, 0.035), 0.6, 0.7),
    'bp_heat': material('bp_heat', (1.0, 0.6, 0.3), 0.0, 1.0),
    'bp_core': material('bp_core', (0.03, 0.03, 0.034), 0.5, 0.6),
    'bp_plate': material('bp_plate', (0.8, 0.62, 0.22), 0.8, 0.35),
    'bp_trim': material('bp_trim', (0.25, 0.26, 0.28), 0.8, 0.4),
  }
  parts = build_nozzle(col, mats) + (build_pylon(col, mats),)
  for i, o in enumerate(parts): o.location = (3.0 * i, 6.0, 0) if o.name != 'pylon' else (9.0, 6.0, 0)
  pylon = parts[-1]
  unwrap(pylon)
  imgs = bake_wear(pylon, do_save=do_export)
  # Shown on the pylon in Blender: the wear over the armor's color (the game does the same with the frame's paint).
  # Not when exporting: the GLB carries no images, the game loads the two PNGs itself
  for key in (() if do_export else ('bp_plate', 'bp_trim')):
    nt = mats[key].node_tree
    t = nt.nodes.new('ShaderNodeTexImage'); t.image = imgs['wear']
    mix = next(n for n in nt.nodes if n.type == 'MIX')
    mul = nt.nodes.new('ShaderNodeMix'); mul.data_type = 'RGBA'; mul.blend_type = 'MULTIPLY'; mul.inputs['Factor'].default_value = 1.0
    b = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    nt.links.new(mix.outputs[2], mul.inputs[6]); nt.links.new(t.outputs['Color'], mul.inputs[7]); nt.links.new(mul.outputs[2], b.inputs['Base Color'])
  if do_export:
    # From a scene of their own, so nothing else open in Blender (selected or not) can ride along into the file
    exp = bpy.data.scenes.new('BACKPARTS_EXPORT')
    keep = {o.name: o.location.copy() for o in parts}
    for o in parts:
      exp.collection.objects.link(o)
      o.location = (0, 0, 0)
    win = bpy.context.window
    prev = win.scene if win else None
    try:
      if win: win.scene = exp
      with bpy.context.temp_override(scene=exp, view_layer=exp.view_layers[0]):
        bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', use_selection=False, use_active_scene=True, export_yup=True,
                                  export_apply=True, export_animations=False, export_skins=False, export_morph=False, export_tangents=False)
    finally:
      if win: win.scene = prev
      for o in parts: o.location = keep[o.name]
      bpy.data.scenes.remove(exp)
    return os.path.getsize(OUT)
  return {o.name: (len(o.data.vertices), len(o.data.polygons)) for o in parts}


if __name__ == '__main__':
  print(run(do_export=os.environ.get('BACKPARTS_EXPORT') == '1'))
