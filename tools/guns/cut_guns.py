"""Cut the held guns out of the gun sheets in assets/ (GUNS_-_*.glb: Tripo models, eight guns to a mesh) and
write them as game-ready GLBs in assets/guns/: one file per sheet, a named node per gun, sharing the sheet's
textures.

  python3 tools/guns/cut_guns.py            # needs numpy, scipy, pillow, meshoptimizer

Each gun is one welded island of its sheet (two sheets have a pair fused, which is split between them in Y).
A gun is turned to the game's axes (+Z muzzle, +Y up), scaled to its length in game units, moved so the
trigger hand's grip is at the origin, and simplified from 100k+ triangles to a few thousand, keeping the
sheet's UVs and normals. The single gun of Just_1 is cut into UV charts too small for that to work (it sticks at
200k triangles), so it is simplified with its seams welded and given a new atlas, a cell per triangle, baked from
the source: base color, roughness/metal, and the source mesh's own normals as an object-space normal map
(material "gun_os"). Marker nodes: muzzle0 at the bore, rear (the bazooka's back-blast), lens and root
(the beam cannon's charge glow and its shoulder mount).
"""
import io, json, os, struct, sys
import numpy as np
from PIL import Image
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree
import meshoptimizer as mo

ROOT = os.path.join(os.path.dirname(__file__), '..', '..')
CT = {5123: np.uint16, 5125: np.uint32, 5126: np.float32}
NC = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}

# sheet: the source file. y: the gun's band on the sheet (the islands whose middle falls in it, and for a fused
# pair the faces). nose: which way the muzzle points on the sheet (-1: toward -X). length: muzzle to butt, game units.
# grip: the trigger hand's spot as (share of the length from the butt, share of the height from the bottom).
# tris: triangle budget.
GUNS = {
  'grenade':    dict(sheet='Just_1',    y=(0.0, 1.0),     nose=-1, length=3.0, grip=(0.19, 0.24), tris=9000, bake=True),
  'beamRifle':  dict(sheet='Set_Brown', y=(0.126, 0.249), nose=1,  length=4.2, grip=(0.30, 0.20), tris=7000),
  'machineGun': dict(sheet='Set_Brown', y=(0.373, 0.505), nose=1,  length=4.0, grip=(0.22, 0.25), tris=8000),
  'bazooka':    dict(sheet='Set_White', y=(0.615, 0.757), nose=-1, length=4.8, grip=(0.47, 0.20), tris=7000, plain=(0.07, 0.34)),
  'vulcanPod':  dict(sheet='Set_White', y=(0.505, 0.635), nose=-1, length=2.8, grip=(0.30, 0.05), tris=7000),
  'shotgun':    dict(sheet='Set_White', y=(0.244, 0.38),  nose=-1, length=3.6, grip=(0.07, 0.27), tris=6000),
  'beamCannon': dict(sheet='Set_White', y=(0.0, 0.115),   nose=-1, length=5.0, grip=(0.22, 0.20), tris=8000),
}
OUT = {'Just_1': 'heavy', 'Set_Brown': 'brown', 'Set_White': 'white'}
TEX = dict(base=2048, normal=1024, orm=1024)


def load(sheet):
  b = open(os.path.join(ROOT, 'assets', f'GUNS_-_{sheet}.glb'), 'rb').read()
  n = struct.unpack('<I', b[12:16])[0]
  j = json.loads(b[20:20 + n]); binc = b[20 + n + 8:]
  def acc(i):
    a = j['accessors'][i]; v = j['bufferViews'][a['bufferView']]
    o = v.get('byteOffset', 0) + a.get('byteOffset', 0)
    return np.frombuffer(binc, CT[a['componentType']], a['count'] * NC[a['type']], o).reshape(a['count'], -1)
  p = j['meshes'][0]['primitives'][0]
  A = {k: acc(v).astype(np.float32) for k, v in p['attributes'].items()}
  tri = acc(p['indices']).reshape(-1, 3).astype(np.int64)
  def image(tex):
    v = j['bufferViews'][j['images'][j['textures'][tex['index']]['source']]['bufferView']]
    return Image.open(io.BytesIO(binc[v.get('byteOffset', 0):v.get('byteOffset', 0) + v['byteLength']]))
  m = j['materials'][0]
  imgs = dict(base=image(m['pbrMetallicRoughness']['baseColorTexture']), orm=image(m['pbrMetallicRoughness']['metallicRoughnessTexture']), normal=image(m['normalTexture']))
  # islands, welded by position (the UV seams split vertices)
  _, w = np.unique(np.round(A['POSITION'] / 1e-5).astype(np.int64), axis=0, return_inverse=True)
  w = w.ravel(); t = w[tri]; nv = w.max() + 1
  g = coo_matrix((np.ones(len(t) * 2), (np.r_[t[:, 0], t[:, 1]], np.r_[t[:, 1], t[:, 2]])), shape=(nv, nv))
  nc, lab = connected_components(g, directed=False)
  return dict(A=A, tri=tri, island=lab[t[:, 0]], n_islands=nc, imgs=imgs)


def cut(S, spec):
  """The gun's triangles: islands whose middle lies in the band; an island that runs past the band is a fused pair and is cut face by face"""
  pos, tri = S['A']['POSITION'], S['tri']
  y0, y1 = spec['y']
  cy = pos[tri][:, :, 1].mean(1)
  keep = np.zeros(len(tri), bool)
  for c in range(S['n_islands']):
    m = S['island'] == c
    lo, hi = cy[m].min(), cy[m].max()
    if y0 <= (lo + hi) / 2 <= y1 and lo > y0 - 0.02 and hi < y1 + 0.02: keep |= m
    elif min(hi, y1) - max(lo, y0) > 0.5 * (y1 - y0) and (hi - lo) > (y1 - y0) * 1.3: keep |= m & (cy > y0) & (cy < y1)   # fused with a neighbor
  return tri[keep]


def simplify(pos, nor, uv, tri, budget):
  idx = tri.astype(np.uint32).ravel()
  dst = np.zeros_like(idx)
  # Position-only: weighting the UVs and normals leaves the sheets' many UV seams uncollapsed. Vertices are never
  # moved, only dropped, so each survivor keeps its own UV and normal.
  n = mo.simplify(dst, idx, np.ascontiguousarray(pos), target_index_count=budget * 3, target_error=1.0)
  t = dst[:n].reshape(-1, 3)
  used, inv = np.unique(t, return_inverse=True)
  return used, inv.reshape(-1, 3).astype(np.uint32)


def build(name, S, spec):
  A = S['A']; tri = cut(S, spec)
  used, t = np.unique(tri, return_inverse=True); t = t.reshape(-1, 3)
  p, n, uv = A['POSITION'][used].copy(), A['NORMAL'][used].copy(), A['TEXCOORD_0'][used].copy()
  # sheet axes (X along the gun, Y up, Z across) -> game axes (+Z muzzle, +Y up): a quarter turn about Y
  s = -spec['nose']                      # nose -1: z = -x, x = z ; nose +1: z = x, x = -z
  turn = lambda v: np.stack([s * v[:, 2], v[:, 1], -s * v[:, 0]], 1)
  p, n = turn(p), turn(n)
  lo, hi = p.min(0), p.max(0)
  k = spec['length'] / (hi[2] - lo[2])
  gx, gy = spec['grip']
  origin = np.array([(lo[0] + hi[0]) / 2, lo[1] + gy * (hi[1] - lo[1]), lo[2] + gx * (hi[2] - lo[2])])
  p = (p - origin) * k
  if spec.get('bake'): return bake(name, S, spec, p, n, uv, t)
  used2, t2 = simplify(p, n, uv, t, spec['tris'])
  p, n, uv = p[used2], n[used2], uv[used2]
  n /= np.maximum(1e-6, np.linalg.norm(n, axis=1, keepdims=True))
  if spec.get('plain'):
    # A stretch of the gun (fractions of its length from the back) painted flat in the darkest paint found there:
    # the sheet's texture has lettering on it that the game has no use for
    z0, z1 = p[:, 2].min() + np.array(spec['plain']) * (p[:, 2].max() - p[:, 2].min())
    inside = (p[:, 2] > z0) & (p[:, 2] < z1)
    sel = inside[t2].all(1)
    im = np.asarray(S['imgs']['base'].convert('L'), np.float32); h, w = im.shape
    cand = np.unique(t2[sel])
    lum = im[np.clip((uv[cand, 1] % 1.0) * h, 0, h - 1).astype(int), np.clip((uv[cand, 0] % 1.0) * w, 0, w - 1).astype(int)]
    dark = cand[np.argsort(lum)[len(cand) // 4]]
    old, new = np.unique(t2[sel], return_inverse=True)
    t2 = t2.copy(); t2[sel] = len(p) + new.reshape(-1, 3)
    p, n = np.concatenate([p, p[old]]), np.concatenate([n, n[old]])
    uv = np.concatenate([uv, np.repeat(uv[dark][None], len(old), 0)])
  muzzle, rear = markers(p, spec)
  print(f'  {name}: {len(tri)} -> {len(t2)} tris, {len(p)} verts, box {np.round(p.min(0), 2)} {np.round(p.max(0), 2)}, muzzle {np.round(muzzle, 2)}')
  return dict(name=name, pos=p.astype(np.float32), nor=n.astype(np.float32), uv=uv.astype(np.float32), tri=t2, muzzle=muzzle, rear=rear)


def markers(p, spec):
  front = p[p[:, 2] > p[:, 2].max() - 0.015 * spec['length']]
  muzzle = [0.0, float((front[:, 1].min() + front[:, 1].max()) / 2), float(p[:, 2].max())]
  return muzzle, [0.0, muzzle[1], float(p[:, 2].min())]


def bake(name, S, spec, p, n, uv, t, size=2048, pad=1.5):
  """Simplify with the seams welded, then a new atlas: every triangle gets half of a square cell sized to its longest edge"""
  _, first, w = np.unique(np.round(p / 1e-4).astype(np.int64), axis=0, return_index=True, return_inverse=True)
  w = w.ravel(); pw = np.ascontiguousarray(p[first])
  idx = w[t].astype(np.uint32).ravel(); dst = np.zeros_like(idx)
  k = mo.simplify(dst, idx, pw, target_index_count=spec['tris'] * 3, target_error=1.0)
  tri = dst[:k].reshape(-1, 3)
  V = pw[tri]                                              # (T, 3, 3)
  edge = np.linalg.norm(V - np.roll(V, 1, axis=1), axis=2).max(1)
  dens = 400.0
  while True:                                              # texels per game unit: as dense as fits the atlas
    cell = np.clip(2 ** np.ceil(np.log2(np.maximum(1e-6, edge * dens))), 8, 128).astype(int)
    if (cell.astype(float) ** 2).sum() / 2 < 0.86 * size * size: break
    dens *= 0.93
  order = np.argsort(-cell, kind='stable'); tri, V, cell = tri[order], V[order], cell[order]
  # shelf-pack the squares (two triangles to a square), biggest first
  T = len(tri); ox = np.zeros(T, int); oy = np.zeros(T, int); upper = np.zeros(T, bool)
  x = y = 0; i = 0
  while i < T:
    c = cell[i]
    if x + c > size: x = 0; y += rowh
    if x == 0: rowh = c
    ox[i] = x; oy[i] = y
    if i + 1 < T and cell[i + 1] == c: ox[i + 1] = x; oy[i + 1] = y; upper[i + 1] = True; i += 1
    x += c; i += 1
  assert y + rowh <= size, 'atlas overflow'
  tree = cKDTree(p)
  src = {k2: np.asarray(S['imgs'][k2].convert('RGB')) for k2 in ('base', 'orm')}
  out = {k2: np.zeros((size, size, 3), np.uint8) for k2 in ('base', 'orm', 'normal')}
  out['normal'][:] = (128, 128, 255)
  uvs = np.zeros((T, 3, 2), np.float32)
  for c in np.unique(cell):
    for up in (False, True):
      sel = np.where((cell == c) & (upper == up))[0]
      if not len(sel): continue
      g = pad
      corners = np.array([[c - g, c - g], [3 * g, c - g], [c - g, 3 * g]] if up else [[g, g], [c - 3 * g, g], [g, c - 3 * g]], float)
      yy, xx = np.mgrid[0:c, 0:c]; px = np.stack([xx.ravel() + 0.5, yy.ravel() + 0.5], 1)
      px = px[(px.sum(1) > c) if up else (px.sum(1) <= c)]
      M = np.linalg.inv(np.array([corners[1] - corners[0], corners[2] - corners[0]]).T)
      bc = (px - corners[0]) @ M.T
      bary = np.clip(np.stack([1 - bc.sum(1), bc[:, 0], bc[:, 1]], 1), -0.25, 1.25)   # outside the triangle: padding
      for s0 in range(0, len(sel), 4000):
        ss = sel[s0:s0 + 4000]
        P3 = np.einsum('pk,tkd->tpd', bary, V[ss]).reshape(-1, 3)
        _, near = tree.query(P3, workers=-1)
        X = (ox[ss][:, None] + px[None, :, 0].astype(int)).ravel(); Y = (oy[ss][:, None] + px[None, :, 1].astype(int)).ravel()
        for k2 in ('base', 'orm'):
          h, w2 = src[k2].shape[:2]
          u = np.clip((uv[near, 0] % 1.0) * w2, 0, w2 - 1).astype(int); v = np.clip((uv[near, 1] % 1.0) * h, 0, h - 1).astype(int)
          out[k2][Y, X] = src[k2][v, u]
        out['normal'][Y, X] = np.clip((n[near] * 0.5 + 0.5) * 255, 0, 255).astype(np.uint8)
      uvs[sel] = (corners[None] + np.stack([ox[sel], oy[sel]], 1)[:, None, :]) / size
  pos = V.reshape(-1, 3).astype(np.float32)
  fn = np.cross(V[:, 1] - V[:, 0], V[:, 2] - V[:, 0]); fn /= np.maximum(1e-9, np.linalg.norm(fn, axis=1, keepdims=True))
  muzzle, rear = markers(pos, spec)
  print(f'  {name}: {len(t)} -> {T} tris, baked at {dens:.0f} texels/unit, box {np.round(pos.min(0), 2)} {np.round(pos.max(0), 2)}, muzzle {np.round(muzzle, 2)}')
  imgs = {k2: Image.fromarray(a) for k2, a in out.items()}
  return dict(name=name, pos=pos, nor=np.repeat(fn, 3, axis=0).astype(np.float32), uv=uvs.reshape(-1, 2), tri=np.arange(T * 3, dtype=np.uint32).reshape(-1, 3),
              muzzle=muzzle, rear=rear, imgs=imgs, material='gun_os')


def write(path, guns, imgs):
  imgs = guns[0].get('imgs', imgs); material = guns[0].get('material', 'gun')
  chunks = []; views = []; accessors = []
  def view(data, target=None):
    off = sum(len(c) for c in chunks); pad = (-len(data)) % 4
    chunks.append(data + b'\0' * pad)
    v = dict(buffer=0, byteOffset=off, byteLength=len(data))
    if target: v['target'] = target
    views.append(v); return len(views) - 1
  def accessor(arr, typ, target, minmax=False):
    a = dict(bufferView=view(arr.tobytes(), target), componentType={np.dtype('float32'): 5126, np.dtype('uint32'): 5125, np.dtype('uint16'): 5123}[arr.dtype], count=len(arr) if typ != 'SCALAR' else arr.size, type=typ)
    if minmax: a['min'] = arr.min(0).tolist(); a['max'] = arr.max(0).tolist()
    accessors.append(a); return len(accessors) - 1
  nodes = []; meshes = []; roots = []
  for g in guns:
    idx = g['tri'].ravel()
    idx = idx.astype(np.uint16) if len(g['pos']) < 65536 else idx.astype(np.uint32)
    meshes.append(dict(name=g['name'], primitives=[dict(attributes=dict(POSITION=accessor(g['pos'], 'VEC3', 34962, True), NORMAL=accessor(g['nor'], 'VEC3', 34962), TEXCOORD_0=accessor(g['uv'], 'VEC2', 34962)), indices=accessor(idx, 'SCALAR', 34963), material=0)]))
    kids = []
    def node(**kw): nodes.append(kw); kids.append(len(nodes) - 1)
    node(name=g['name'] + '_mesh', mesh=len(meshes) - 1)
    node(name='muzzle0', translation=g['muzzle'])
    if g['name'] == 'bazooka': node(name='rear', translation=g['rear'])
    if g['name'] == 'beamCannon': node(name='lens', translation=[0, g['muzzle'][1], g['muzzle'][2] - 0.04])
    inner = list(kids)
    if g['name'] == 'beamCannon':
      nodes.append(dict(name='root', children=inner)); inner = [len(nodes) - 1]
    nodes.append(dict(name=g['name'], children=inner)); roots.append(len(nodes) - 1)
  images = []; textures = []
  for key in ('base', 'orm', 'normal'):
    im = imgs[key].convert('RGB').resize((TEX[key],) * 2, Image.LANCZOS)
    buf = io.BytesIO(); im.save(buf, 'JPEG', quality=86 if key == 'base' else 82, optimize=True)
    images.append(dict(bufferView=view(buf.getvalue()), mimeType='image/jpeg', name=key)); textures.append(dict(sampler=0, source=len(images) - 1))
  j = dict(asset=dict(version='2.0', generator='vectorclad cut_guns.py'), scene=0, scenes=[dict(nodes=roots)], nodes=nodes, meshes=meshes,
           materials=[dict(name=material, pbrMetallicRoughness=dict(baseColorTexture=dict(index=0), metallicRoughnessTexture=dict(index=1)), normalTexture=dict(index=2))],
           textures=textures, images=images, samplers=[dict(magFilter=9729, minFilter=9987, wrapS=10497, wrapT=10497)],
           accessors=accessors, bufferViews=views, buffers=[dict(byteLength=sum(len(c) for c in chunks))])
  js = json.dumps(j, separators=(',', ':')).encode(); js += b' ' * ((-len(js)) % 4)
  binc = b''.join(chunks)
  with open(path, 'wb') as f:
    f.write(struct.pack('<4sII', b'glTF', 2, 12 + 8 + len(js) + 8 + len(binc)))
    f.write(struct.pack('<I4s', len(js), b'JSON')); f.write(js)
    f.write(struct.pack('<I4s', len(binc), b'BIN\0')); f.write(binc)
  print(f'{path}: {os.path.getsize(path) / 1e6:.2f} MB')


if __name__ == '__main__':
  out = os.path.join(ROOT, 'assets', 'guns'); os.makedirs(out, exist_ok=True)
  only = sys.argv[1:]
  for sheet, key in OUT.items():
    if only and key not in only: continue
    print(sheet); S = load(sheet)
    guns = [build(n, S, g) for n, g in GUNS.items() if g['sheet'] == sheet]
    write(os.path.join(out, key + '.glb'), guns, S['imgs'])
