"""Build Zeyno and Yazdan on Jamshid's rig.

  blender -b --factory-startup art/jamshid.blend --python art/build_characters.py -- zeyno [previewDir]

Opens jamshid.blend as a source (never saved), keeps its armature, actions,
body, head and hands, then resculpts the head and paints new textures by 3D
position. Hair, eyes, collars and glasses are generated here. Writes
art/<name>.blend, art/<name>_skin.png, art/<name>_clothes.png and
game/public/models/<name>.glb. With a preview directory it renders checks and
does not touch the game's GLB.
"""
import bpy, bmesh, sys, os, math, random
import numpy as np
from mathutils import Vector, noise
from mathutils.kdtree import KDTree

argv = sys.argv[sys.argv.index('--') + 1:]
NAME = argv[0]
PREVIEW = argv[1] if len(argv) > 1 else None
ART = os.path.dirname(os.path.abspath(__file__))
ZEYNO = NAME == 'zeyno'
R = random.Random(11 if ZEYNO else 23)
SIZE = 1024

EYE = Vector((0.034, -0.1795, 1.6705))
EYE_R = 0.0125

arm = bpy.data.objects['Armature']
arm.data.pose_position = 'REST'
body = bpy.data.objects['Jamshid']
body.name = body.data.name = NAME.capitalize()
for n in ('Cube', 'Light', 'Key', 'Fill'):
    if n in bpy.data.objects:
        bpy.data.objects.remove(bpy.data.objects[n])

# ------------------------------------------------------------------ islands
SKIN, CLOTH = 1, 0


def islands(bm):
    seen, out = set(), []
    for v in bm.verts:
        if v.index in seen:
            continue
        stack, isl = [v], []
        seen.add(v.index)
        while stack:
            a = stack.pop()
            isl.append(a)
            for e in a.link_edges:
                b = e.other_vert(a)
                if b.index not in seen:
                    seen.add(b.index)
                    stack.append(b)
        out.append(isl)
    return out


bm = bmesh.new()
bm.from_mesh(body.data)
bm.verts.ensure_lookup_table()
kind = bm.verts.layers.int.new('kind')  # 1 torso and legs, 2 shoe, 3 head, 4 ear, 5 hand, 6 hem, 7 arm
drop = []
for isl in islands(bm):
    n = len(isl)
    zmax = max(v.co.z for v in isl)
    mats = {f.material_index for v in isl for f in v.link_faces}
    k = 0
    if n > 4000: k = 3
    elif n > 2000: k = 1
    elif n in (86, 24) and zmax < 0.2: k = 2
    elif n == 128: k = 4
    elif SKIN in mats and zmax < 1: k = 5
    elif n == 222: k = 6
    if k == 0:
        drop += isl
    for v in isl:
        v[kind] = k
        if k == 1:
            arm_w = sum(w for i, w in v[bm.verts.layers.deform.active].items() if 'Arm' in body.vertex_groups[i].name)
            if arm_w > 0.5:
                v[kind] = 7
bmesh.ops.delete(bm, geom=drop, context='VERTS')
bm.verts.index_update()
bm.verts.ensure_lookup_table()


def g(d, s):
    return math.exp(-(d / s) ** 2)


def smooth(a, b, x):
    t = max(0.0, min(1.0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


# ------------------------------------------------------------- resculpting
def sculpt_head(co):
    """Turn Jamshid's long narrow head into the new character's."""
    x, y, z = co
    sx = 1 if x >= 0 else -1
    ax = abs(x)
    front = smooth(-0.10, -0.17, y)
    inhead = smooth(1.53, 1.57, z)
    if ZEYNO:
        w = 1.13 + 0.07 * g(z - 1.605, 0.035)      # fuller cheeks and jaw
    else:
        w = 1.11 + 0.03 * g(z - 1.59, 0.03)
    x *= 1 + (w - 1) * inhead
    ax = abs(x)
    # nose: shorter and rounder for Zeyno, straight bridge for Yazdan
    nose = g(x, 0.013) * front
    if ZEYNO:
        y += 0.005 * nose * g(z - 1.632, 0.016)
        x += sx * 0.004 * g(ax - 0.013, 0.008) * g(z - 1.627, 0.009) * front
    else:
        y -= 0.003 * nose * g(z - 1.655, 0.02)
    # sockets, so that the eyeballs sit in and not on the face
    y += 0.004 * g(ax - EYE.x, 0.016) * g(z - EYE.z, 0.010) * front
    y -= 0.0035 * g(ax - 0.033, 0.022) * g(z - 1.694, 0.007) * front   # brow ridge
    # cheeks
    y -= (0.007 if ZEYNO else 0.002) * g(ax - 0.042, 0.018) * g(z - 1.628, 0.016) * front
    # lips
    y -= 0.0035 * g(x, 0.019) * (g(z - 1.6005, 0.0035) + g(z - 1.5885, 0.004)) * front
    if ZEYNO:   # smile
        lift = 0.0075 * min(1.4, (ax / 0.026) ** 2) * g(z - 1.595, 0.013) * smooth(0.05, 0.03, ax) * front
        z += lift
        y += 0.0025 * g(ax - 0.033, 0.006) * g(z - 1.602, 0.008) * front
    # chin
    y -= (0.003 if ZEYNO else 0.006) * g(x, 0.02) * g(z - 1.562, 0.012) * front
    if not ZEYNO:   # short full beard has volume
        b = beard_mask(ax, y, z)
        d = Vector((x, y + 0.09, 0))
        if d.length > 0:
            d.normalize()
            x += d.x * 0.0045 * b
            y += d.y * 0.0045 * b
            z -= 0.004 * b * smooth(1.57, 1.55, z)
    return Vector((x, y, z))


def beard_mask(ax, y, z):
    """0..1 where the beard (or stubble) grows. Works on scalars."""
    jaw = smooth(1.535, 1.552, z)
    # upper edge: cheeks slope from the sideburn (back) down to the mouth (front)
    top = 1.603 + 0.055 * smooth(-0.165, -0.105, y)
    m = jaw * smooth(top + 0.007, top - 0.005, z) * smooth(-0.075, -0.095, y)
    lipgap = g(ax, 0.022) * g(z - 1.5945, 0.0085)
    m *= 1 - min(1, 1.3 * lipgap)
    tache = smooth(0.036, 0.026, ax) * g(z - 1.6085, 0.0068) * smooth(-0.16, -0.175, y)
    return max(0.0, min(1.0, max(m, tache)))


for v in bm.verts:
    k = v[kind]
    if k == 3:
        v.co = sculpt_head(v.co)
    elif k == 4:
        v.co.x *= 1.115
    elif k == 6:
        v.co.x *= 0.955
        v.co.y = 0.01 + (v.co.y - 0.01) * 0.955
    elif k == 7:
        ax = abs(v.co.x)
        if ZEYNO:
            # bare forearms: shrink the jumper's sleeve down to an arm below the elbow
            if ax > 0.15 and v.co.z < 1.215:
                t = smooth(1.215, 1.19, v.co.z)
                f = (1.215 - v.co.z) / 0.33
                cx = 0.197 if v.co.x > 0 else -0.197
                cy = -0.032 - 0.045 * max(0, min(1, (1.113 - v.co.z) / 0.243))
                s = 1 - t * (0.24 + 0.16 * f)
                v.co.x = cx + (v.co.x - cx) * s
                v.co.y = cy + (v.co.y - cy) * s

# ------------------------------------------------------------ mesh builders
uvl = bm.loops.layers.uv.active
dl = bm.verts.layers.deform.active
VG = {vg.name: vg.index for vg in body.vertex_groups}
HAIR, METAL = 2, 3


def add_mesh(verts, faces, mat, weights, uvs=None, k=9):
    """weights: dict, or function of the coordinate returning a dict."""
    vs = []
    for c in verts:
        v = bm.verts.new(c)
        v[kind] = k
        for name, w in (weights(Vector(c)) if callable(weights) else weights).items():
            v[dl][VG[name]] = w
        vs.append(v)
    for f in faces:
        try:
            face = bm.faces.new([vs[i] for i in f])
        except ValueError:
            continue
        face.material_index = mat
        face.smooth = True
        for l, i in zip(face.loops, f):
            l[uvl].uv = uvs[i] if uvs else (0.5, 0.5)


def tube(path, radii, sides, mat, weights, k=9, flat=1.0, uv=None):
    """Tapered tube along a path; flat < 1 squashes it into a lock of hair."""
    verts, faces, uvs = [], [], []
    ref = Vector((0.3, 0.1, 1)).normalized()
    for i, p in enumerate(path):
        t = (path[min(i + 1, len(path) - 1)] - path[max(i - 1, 0)]).normalized()
        a = t.cross(ref)
        a = a.normalized() if a.length > 1e-4 else Vector((1, 0, 0))
        b = t.cross(a)
        for s in range(sides):
            an = 2 * math.pi * s / sides
            verts.append(p + a * math.cos(an) * radii[i] + b * math.sin(an) * radii[i] * flat)
            uvs.append(uv or (s / sides, i / (len(path) - 1)))
    for i in range(len(path) - 1):
        for s in range(sides):
            faces.append((i * sides + s, i * sides + (s + 1) % sides, (i + 1) * sides + (s + 1) % sides, (i + 1) * sides + s))
    faces.append(tuple(range(sides))[::-1])
    faces.append(tuple((len(path) - 1) * sides + s for s in range(sides)))
    add_mesh(verts, faces, mat, weights, uvs, k)


HEADW = {'Head': 1.0}
EYE_UV, EYE_UVR = (0.88, 0.12), 0.09
LID_UV = (0.62, 0.05)


def sphere_part(center, r, mat, uvfn, keep, seg=20, rings=14):
    verts, faces, uvs = [], [], []
    for i in range(rings + 1):
        ph = math.pi * i / rings
        for j in range(seg):
            th = 2 * math.pi * j / seg
            d = Vector((math.sin(ph) * math.cos(th), -math.cos(ph), math.sin(ph) * math.sin(th)))
            verts.append(center + d * r)
            uvs.append(uvfn(d))
    for i in range(rings):
        for j in range(seg):
            f = (i * seg + j, i * seg + (j + 1) % seg, (i + 1) * seg + (j + 1) % seg, (i + 1) * seg + j)
            c = sum((verts[q] - center for q in f), Vector()) / (4 * r)
            if keep(c):
                faces.append(f)
    used = sorted({q for f in faces for q in f})
    m = {q: n for n, q in enumerate(used)}
    add_mesh([verts[q] for q in used], [tuple(m[q] for q in f) for f in faces], mat, HEADW, [uvs[q] for q in used], 8)


for sx in (1, -1):
    c = Vector((EYE.x * sx, EYE.y, EYE.z))
    sphere_part(c, EYE_R, SKIN, lambda d: (EYE_UV[0] + d.x * EYE_UVR, EYE_UV[1] + d.z * EYE_UVR), lambda q: q.y < 0.35)
    top = 0.24 if ZEYNO else 0.20
    low = -0.40 if ZEYNO else -0.48
    sphere_part(c, EYE_R * 1.09, SKIN, lambda d: LID_UV, lambda q: q.y < 0.2 and q.z > top - 0.35 * q.x * q.x, 22, 18)
    sphere_part(c, EYE_R * 1.08, SKIN, lambda d: LID_UV, lambda q: q.y < 0.2 and q.z < low + 0.35 * q.x * q.x, 22, 18)
    # lash line
    path = []
    for i in range(9):
        a = -0.88 + 1.76 * i / 8
        z = top - 0.35 * a * a + 0.02
        path.append(c + Vector((a, -math.sqrt(max(0.02, 1 - a * a - z * z)), z)) * EYE_R * 1.1)
    tube(path, [0.0004] + [0.0009] * 7 + [0.0004], 4, HAIR, HEADW, 8)

# -------------------------------------------------------------------- hair
bm.verts.ensure_lookup_table()
bm.normal_update()
head_faces = [f for f in bm.faces if all(v[kind] == 3 for v in f.verts)]


def hairline(p):
    """> 0 on the scalp: how far (m) the point is inside the hairline."""
    ax = abs(p.x)
    az = math.atan2(ax, -(p.y + 0.10))          # 0 front, pi back
    if ZEYNO:
        front = 1.742 - 0.012 * smooth(0.55, 0.8, az)
    else:
        front = 1.739 + 0.006 * smooth(0.3, 0.6, az) - 0.010 * smooth(0.7, 0.9, az)
    temple = front - 0.030 * smooth(0.85, 1.15, az)
    side = temple - 0.062 * smooth(1.2, 1.45, az)           # sideburn in front of the ear
    behind = 1.690 - 0.095 * smooth(1.85, 2.5, az)          # over the ear, down to the nape
    edge = side if az < 1.55 else side + (behind - side) * smooth(1.55, 1.85, az)
    return p.z - edge


# solid under-cap, so no scalp shows between locks
cap = [f for f in head_faces if all(hairline(v.co) > -0.001 for v in f.verts)]
cv = {}
for f in cap:
    for v in f.verts:
        cv.setdefault(v, len(cv))


def volume(p):
    """Hair thickness above the scalp."""
    h = hairline(p)
    top = smooth(1.735, 1.785, p.z)
    front = smooth(-0.08, -0.165, p.y)
    if ZEYNO:
        return 0.0012 + smooth(0, 0.022, h) * (0.006 + 0.014 * top + 0.012 * top * front)
    return 0.0012 + smooth(0, 0.02, h) * (0.005 + 0.010 * top)


capv = [v.co + v.normal * volume(v.co) for v in cv]
capf = [tuple(cv[v] for v in f.verts) for f in cap]
roots = [(v.co.copy(), v.normal.copy()) for v in cv]
add_mesh(capv, capf, HAIR, HEADW, [(0.5, 0.2)] * len(capv))


scalp = KDTree(len(roots))
for i, (p, n) in enumerate(roots):
    scalp.insert(p + n * volume(p), i)
scalp.balance()


def on_hair(q, lift):
    """Move a point onto the hair volume, `lift` above it, so locks follow the cap."""
    near = scalp.find_n(q, 4)
    w = [1 / (d + 1e-4) for _, _, d in near]
    n = sum((roots[i][1] * k for (_, i, _), k in zip(near, w)), Vector()).normalized()
    c = sum((co * k for (co, _, _), k in zip(near, w)), Vector()) / sum(w)
    return q - n * (q - c).dot(n) + n * lift


def lock_zeyno(p, n):
    """Broad wavy locks lying on the hair volume, swept back and to one side."""
    front = smooth(-0.09, -0.17, p.y)
    top = max(smooth(1.735, 1.775, p.z), front)      # the fringe is brushed up too
    L = 0.026 + 0.022 * top + 0.008 * top * front
    wave = noise.noise(p * 24)
    flow = Vector((0.45 + 0.5 * wave, 0.8, 0.15 + 0.5 * front)) * top + Vector((0.25 * wave, 0.75, -0.75)) * (1 - top)
    flow = (flow - n * flow.dot(n)).normalized()
    path = []
    for i in range(5):
        t = i / 4
        arch = 0.0045 * math.sin(math.pi * t) + 0.0050 * top * front * t
        path.append(on_hair(p + n * volume(p) + flow * L * (t - 0.15), arch - 0.002 * (1 - top) * t))
    r = 0.0058 + 0.0030 * top
    return path, [r * 0.55, r, r, r * 0.7, r * 0.1], 0.5


def lock_yazdan(p, n):
    """Short waves: each lock curls over on the hair volume."""
    top = smooth(1.73, 1.77, p.z)
    a = n.cross(Vector((R.uniform(-1, 1), R.uniform(-1, 1), R.uniform(-1, 1)))).normalized()
    b = n.cross(a)
    ph, turn = R.uniform(0, 6.28), R.choice((-1, 1)) * R.uniform(2.6, 4.2)
    rr = 0.0062 + 0.0030 * top
    path = []
    for i in range(5):
        t = i / 4
        path.append(on_hair(p + n * volume(p) + (a * math.cos(ph + turn * t) + b * math.sin(ph + turn * t)) * rr, 0.0045 * math.sin(math.pi * t) * (0.5 + 0.6 * top) - 0.0005))
    r = 0.0040 + 0.0016 * top
    return path, [r * 0.6, r, r * 1.05, r * 0.85, r * 0.2], 0.75


R.shuffle(roots)
roots.sort(key=lambda q: q[0].y > -0.15)      # cover the visible front first
taken = []
want, gap = (400, 0.0085) if ZEYNO else (460, 0.0080)
for p, n in roots:
    if len(taken) >= want:
        break
    if p.z < 1.705 and -0.145 < p.y < -0.06:      # keep locks off the ears
        continue
    if hairline(p) < 0.002 or any((p - q).length < gap for q in taken):
        continue
    taken.append(p)
    path, radii, flat = (lock_zeyno if ZEYNO else lock_yazdan)(p, n)
    edge = smooth(0, 0.02, hairline(p))
    radii = [r * (0.55 + 0.45 * edge) for r in radii]
    tube(path, radii, 4, HAIR, HEADW, 9, flat)
# the scalp under the cap is never visible
bmesh.ops.delete(bm, geom=[f for f in cap if all(hairline(v.co) > 0.012 for v in f.verts)], context='FACES')
print('LOCKS', len(taken))

# ---------------------------------------------------- collar and accessories


def neckw(c):
    t = smooth(1.45, 1.53, c.z)
    return {'Neck': t, 'Chest': 1 - t} if 0 < t < 1 else ({'Neck': 1.0} if t >= 1 else {'Chest': 1.0})


def collar(rows, gap, cols=40, k=10, cy=-0.052):
    """Loft around the neck, open at the front by `gap` radians. rows: (rx, ry, z, extra drop and spread at the points)."""
    verts, faces = [], []
    for rx, ry, z, drop_, spread in rows:
        for j in range(cols + 1):
            a = -math.pi + gap / 2 + (2 * math.pi - gap) * j / cols     # 0 = back
            tip = smooth(0.62, 1.0, abs(a) / (math.pi - gap / 2)) if gap else 0
            x = math.sin(a) * rx * (1 + spread * tip)
            y = cy + math.cos(a) * ry - 0.012 * tip
            verts.append(Vector((x, y - (0.040 * (1.515 - z) / 0.05 if y < cy else 0) * tip, z - drop_ * tip - 0.018 * smooth(cy + 0.03, cy - 0.06, y))))
    n = cols + 1
    for i in range(len(rows) - 1):
        for j in range(cols):
            faces.append((i * n + j, i * n + j + 1, (i + 1) * n + j + 1, (i + 1) * n + j))
    add_mesh(verts, faces, CLOTH, neckw, [(0.0, 0.0)] * len(verts), k)


if ZEYNO:
    collar([(0.062, 0.064, 1.462, 0, 0), (0.060, 0.062, 1.500, 0, 0), (0.064, 0.066, 1.506, 0, 0), (0.078, 0.080, 1.482, 0.012, 0.0), (0.090, 0.090, 1.462, 0.030, -0.12)], 0.55)
    for sx in (1, -1):      # sleeve hems
        ring = []
        for i in range(21):
            a = 2 * math.pi * i / 20
            ring.append(Vector((0.198 * sx + 0.045 * math.cos(a), -0.034 + 0.053 * math.sin(a), 1.212)))
        tube(ring, [0.0055] * 21, 6, CLOTH, {'UpperArm.L' if sx > 0 else 'UpperArm.R': 1.0}, 11, 1.0, (0, 0))
else:
    collar([(0.060, 0.062, 1.462, 0, 0), (0.057, 0.060, 1.512, 0, 0), (0.060, 0.063, 1.518, 0, 0)], 0, k=12)      # dark roll-neck
    collar([(0.074, 0.074, 1.462, 0, 0), (0.073, 0.073, 1.508, 0, 0), (0.077, 0.077, 1.514, 0, 0), (0.092, 0.090, 1.484, 0.020, 0), (0.104, 0.098, 1.452, 0.062, -0.10)], 0.75)
    # glasses: thin round metal frames
    gz, gy, gr = 1.668, -0.2085, 0.0225
    for sx in (1, -1):
        ring = [Vector((sx * 0.0345 + gr * 1.04 * math.cos(2 * math.pi * i / 28), gy + 0.0025 * abs(math.cos(2 * math.pi * i / 28)), gz + gr * 0.96 * math.sin(2 * math.pi * i / 28))) for i in range(29)]
        tube(ring, [0.0010] * 29, 6, METAL, HEADW)
        hinge = Vector((sx * 0.058, gy + 0.003, gz + 0.006))
        tube([hinge, Vector((sx * 0.077, gy + 0.018, gz + 0.007)), Vector((sx * 0.0865, -0.150, gz + 0.007)), Vector((sx * 0.0885, -0.100, gz + 0.008)), Vector((sx * 0.088, -0.080, gz - 0.006))], [0.0010] * 5, 6, METAL, HEADW)
        tube([Vector((sx * 0.013, gy, gz - 0.004)), Vector((sx * 0.010, gy + 0.006, gz - 0.010))], [0.0008, 0.0014], 5, METAL, HEADW)
    tube([Vector((-0.0125, gy, gz + 0.005)), Vector((0, gy - 0.004, gz + 0.008)), Vector((0.0125, gy, gz + 0.005))], [0.0010] * 3, 6, METAL, HEADW)

# ----------------------------------------------------------------- painting
bm.verts.index_update()
bmesh.ops.recalc_face_normals(bm, faces=[f for f in bm.faces if any(v[kind] in (8, 9, 10, 11, 12) for v in f.verts)])
# generated cloth pieces get small UV patches of their own, filled per kind below
PATCH = {10: (0.004, 0.004), 11: (0.004, 0.004), 12: (0.030, 0.004)}


def raster(mat):
    """Per-texel 3D position and part kind of every face using this material."""
    pos = np.zeros((SIZE, SIZE, 3), np.float32)
    kd = np.zeros((SIZE, SIZE), np.int16)
    for f in bm.faces:
        if f.material_index != mat or f.verts[0][kind] > 7:
            continue
        ls = list(f.loops)
        for a, b, c in [(ls[0], ls[i], ls[i + 1]) for i in range(1, len(ls) - 1)]:
            T = np.array([[l[uvl].uv.x * SIZE - 0.5, l[uvl].uv.y * SIZE - 0.5] for l in (a, b, c)])
            P = np.array([l.vert.co[:] for l in (a, b, c)])
            lo = np.clip(np.floor(T.min(0)).astype(int) - 1, 0, SIZE - 1)
            hi = np.clip(np.ceil(T.max(0)).astype(int) + 1, 0, SIZE - 1)
            den = (T[1, 1] - T[2, 1]) * (T[0, 0] - T[2, 0]) + (T[2, 0] - T[1, 0]) * (T[0, 1] - T[2, 1])
            if abs(den) < 1e-9:
                continue
            X, Y = np.meshgrid(np.arange(lo[0], hi[0] + 1), np.arange(lo[1], hi[1] + 1))
            w0 = ((T[1, 1] - T[2, 1]) * (X - T[2, 0]) + (T[2, 0] - T[1, 0]) * (Y - T[2, 1])) / den
            w1 = ((T[2, 1] - T[0, 1]) * (X - T[2, 0]) + (T[0, 0] - T[2, 0]) * (Y - T[2, 1])) / den
            w2 = 1 - w0 - w1
            m = (w0 >= -0.02) & (w1 >= -0.02) & (w2 >= -0.02)
            pos[Y[m], X[m]] = w0[m, None] * P[0] + w1[m, None] * P[1] + w2[m, None] * P[2]
            kd[Y[m], X[m]] = f.verts[0][kind]
    return pos, kd


def ss(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def G(d, s):
    return np.exp(-(d / s) ** 2)


rng = np.random.default_rng(3)


def blur(a, n):
    for _ in range(n):
        a = (a + np.roll(a, 1, 0) + np.roll(a, -1, 0) + np.roll(a, 1, 1) + np.roll(a, -1, 1)) / 5
    return a


def nz(n):
    a = blur(rng.standard_normal((SIZE, SIZE)), n)
    return a / a.std()


fine, mid, big = nz(1), nz(8), nz(60)
strands = nz(1)
for _ in range(5):      # vertical streaks: hairs
    strands = (strands + np.roll(strands, 1, 0) + np.roll(strands, -1, 0)) / 3
strands /= strands.std()


def mix(img, col, m):
    m = np.clip(m, 0, 1)[..., None]
    return img * (1 - m) + np.array(col) / 255 * m


def dilate(img, kd, n=10):
    known = kd > 0
    for _ in range(n):
        for ax, sh in ((0, 1), (0, -1), (1, 1), (1, -1)):
            src = np.roll(known, sh, ax) & ~known
            img[src] = np.roll(img, sh, ax)[src]
            known = known | src
    return img


def skin_texture():
    pos, kd = raster(SKIN)
    x, y, z = pos[..., 0], pos[..., 1], pos[..., 2]
    ax = np.abs(x)
    base = (205, 153, 122) if ZEYNO else (196, 146, 116)
    img = np.ones((SIZE, SIZE, 3)) * np.array(base) / 255
    img *= (1 + 0.012 * fine + 0.018 * mid + 0.02 * big)[..., None]
    h = kd == 3
    fr = ss(-0.12, -0.165, y) * h
    dark = (120, 74, 56)
    # blood under the skin, then sockets, nose and jaw shading
    img = mix(img, (205, 122, 98), fr * (0.42 * G(ax - 0.045, 0.018) * G(z - 1.632, 0.016) + 0.45 * G(x, 0.013) * G(z - 1.630, 0.010)))
    img = mix(img, dark, fr * 0.50 * G(ax - 0.033, 0.019) * G(z - 1.676, 0.009))
    img = mix(img, dark, fr * 0.35 * G(ax - 0.016, 0.005) * G(z - 1.672, 0.012))
    img = mix(img, (150, 100, 82), fr * 0.28 * G(ax - 0.034, 0.015) * G(z - 1.6545, 0.004))
    img = mix(img, dark, fr * 0.45 * G(ax - 0.0185, 0.0028) * G(z - 1.627, 0.006))
    img = mix(img, (70, 35, 28), fr * 0.9 * G(ax - 0.0075, 0.0034) * G(z - 1.6165, 0.0020))
    img = mix(img, (236, 190, 160), fr * 0.22 * (G(x, 0.005) * G(z - 1.655, 0.022) + G(x, 0.03) * G(z - 1.725, 0.016)))
    # nasolabial folds
    fold = 0.0185 + 0.020 * np.clip((1.630 - z) / 0.032, 0, 1)
    img = mix(img, dark, fr * (0.42 if ZEYNO else 0.22) * G(ax - fold, 0.0028) * ss(1.594, 1.604, z) * ss(1.634, 1.626, z))
    # beard or stubble
    bm_ = np.vectorize(beard_mask)(ax, y, z) * h
    if ZEYNO:
        img = mix(img, (96, 82, 76), bm_ * (0.34 + 0.05 * strands))
    else:
        img = mix(img, (34, 24, 20), blur(bm_, 6) * (0.90 + 0.07 * strands))
        img = mix(img, (34, 24, 20), fr * 0.7 * G(x, 0.007) * G(z - 1.578, 0.006))
    # brows
    if ZEYNO:
        by = 1.6965 + 0.0045 * np.sin(np.clip((ax - 0.010) / 0.048, 0, 1) * 2.5) - 0.10 * np.clip(ax - 0.045, 0, 1)
        th, a0, a1 = 0.0062, 0.0085, 0.060
    else:
        by = 1.6955 + 0.0035 * np.sin(np.clip((ax - 0.012) / 0.046, 0, 1) * 2.6) - 0.10 * np.clip(ax - 0.045, 0, 1)
        th, a0, a1 = 0.0054, 0.0105, 0.058
    taper = 1 - 0.55 * ss(0.035, a1, ax)
    brow = np.exp(-np.abs((z - by) / (th * taper)) ** 3) * ss(a0 - 0.003, a0 + 0.004, ax) * ss(a1 + 0.002, a1 - 0.008, ax)
    img = mix(img, (24, 17, 15), fr * brow * (1.05 + 0.10 * strands))
    # mouth
    if ZEYNO:
        curve = 0.0075 * np.minimum(1.4, (ax / 0.026) ** 2)
        mz = z - curve - 1.5945
        wide = ss(0.0315, 0.0275, ax)
        openh = 0.0036 * np.sqrt(np.clip(1 - (ax / 0.027) ** 2, 0, 1))
        img = mix(img, (176, 98, 86), fr * wide * ss(0.0092, 0.0066, np.abs(mz)))
        img = mix(img, (62, 24, 22), fr * wide * ss(openh + 0.0012, openh, np.abs(mz)))
        teeth = ss(openh, openh - 0.0008, np.abs(mz - 0.0004)) * ss(0.026, 0.023, ax)
        gaps = 1 - 0.22 * np.exp(-((((ax + 0.00001) % 0.0062) - 0.0031) / 0.00035) ** 2)
        img = mix(img, (232, 224, 208), fr * teeth * gaps)
        img = mix(img, dark, fr * 0.5 * G(ax - 0.032, 0.003) * G(z - 1.6055, 0.005))
    else:
        mz = z - 1.5945 + 0.0015 * (ax / 0.024) ** 2
        wide = ss(0.0265, 0.018, ax)
        shape = np.sqrt(np.clip(1 - (ax / 0.026) ** 2, 0, 1))
        img = mix(img, (34, 24, 20), fr * 0.85 * ss(0.030, 0.024, ax) * ss(0.012, 0.009, np.abs(mz)))
        img = mix(img, (150, 94, 80), fr * wide * ss(0.0068 * shape + 0.0012, 0.0048 * shape, np.abs(mz + 0.0008)))
        img = mix(img, (72, 32, 28), fr * wide * G(mz, 0.0011))
    # scalp tint under the hair
    hl = np.vectorize(lambda a, b, c: hairline(Vector((a, b, c))))(x, y, z)
    img = mix(img, (26, 19, 17), h * ss(-0.003, 0.004, hl + 0.0016 * strands))
    # ears and hands
    img = mix(img, (190, 112, 92), (kd == 4) * 0.35)
    img = mix(img, (180, 118, 92), (kd == 5) * (0.15 + 0.12 * np.clip(mid, 0, 2)))
    img = dilate(img, kd)
    # patches: lids and eyeball (projected from the front)
    V, U = np.mgrid[0:SIZE, 0:SIZE] / SIZE
    lid = (np.abs(U - LID_UV[0]) < 0.03) & (np.abs(V - LID_UV[1]) < 0.03)
    img[lid] = np.array((176, 124, 98)) / 255
    r = np.hypot(U - EYE_UV[0], V - EYE_UV[1]) / EYE_UVR
    e = r < 1.15
    eye = np.ones_like(img) * np.array((226, 219, 208)) / 255
    eye = mix(eye, (196, 150, 138), ss(0.65, 1.0, r) * 0.6)
    eye = mix(eye, (58, 34, 20), ss(0.50, 0.46, r))
    eye = mix(eye, (92, 56, 30), ss(0.40, 0.30, r) * 0.6)
    eye = mix(eye, (8, 6, 6), ss(0.23, 0.20, r))
    eye = mix(eye, (255, 255, 255), ss(0.075, 0.05, np.hypot(U - EYE_UV[0] + 0.016, V - EYE_UV[1] - 0.018) / EYE_UVR) * 0.95)
    img[e] = eye[e]
    return img


def cloth_texture():
    pos, kd = raster(CLOTH)
    x, y, z = pos[..., 0], pos[..., 1], pos[..., 2]
    ax = np.abs(x)
    front = y < -0.04
    arms = kd == 7
    torso = (kd == 1) | arms
    weave = 0.022 * fine + 0.007 * mid + 0.012 * big
    if ZEYNO:
        shirt, legs, shoe = (66, 190, 164), (48, 62, 92), (222, 220, 214)
    else:
        shirt, legs, shoe = (74, 55, 45), (36, 36, 42), (40, 28, 22)
    img = np.ones((SIZE, SIZE, 3)) * np.array(shirt) / 255
    leg = (torso | (kd == 6)) & ~arms & (z < (0.889 if ZEYNO else 0.884))
    img = mix(img, legs, leg)
    img *= (1 + weave + 0.05 * np.sin(z * 90 + 6 * big) * (torso & ~arms))[..., None]
    if ZEYNO:
        # denim wear on the thighs and shins
        img = mix(img, (98, 118, 152), leg * front * 0.35 * G(ax - 0.095, 0.035) * (G(z - 0.7, 0.12) + 0.6 * G(z - 0.42, 0.08)))
        # placket and buttons
        pl = torso & front
        img = mix(img, (34, 118, 102), pl * 0.8 * (np.abs(np.abs(x) - 0.017) < 0.0013) * (z > 1.30))
        img = mix(img, (34, 118, 102), pl * 0.8 * (np.abs(z - 1.30) < 0.0014) * (ax < 0.017))
        for bz in (1.325, 1.375, 1.425):
            img = mix(img, (238, 240, 232), pl * ss(0.0058, 0.0048, np.hypot(x, z - bz)))
        # bare forearms
        skin = arms & (z < 1.212)
        img = np.where(skin[..., None], np.array((205, 153, 122)) / 255 * (1 + 0.012 * fine + 0.03 * mid)[..., None], img)
        img = mix(img, (70, 48, 40), skin * 0.16 * ss(0.6, 1.8, strands))
    else:
        # jacket: front opening over a dark roll-neck, seams, pockets, zip
        op = 0.008 + 0.055 * ss(1.18, 1.46, z)
        inner = torso & front & ~arms & (ax < op) & (z > 1.0)
        img = np.where(inner[..., None], np.array((26, 26, 30)) / 255 * (1 + weave)[..., None], img)
        edge = torso & front & ~arms & (np.abs(ax - op) < 0.0028) & (z > 0.9)
        img = mix(img, (38, 27, 22), edge * 0.9)
        img = mix(img, (38, 27, 22), (torso & front & ~arms & (z > 0.9) & (z < 1.0) & (ax < 0.004)) * 0.9)
        pk = torso & front & ~arms & (np.abs(ax - (0.085 + 0.35 * (z - 0.97))) < 0.0018) & (z > 0.94) & (z < 1.06)
        img = mix(img, (34, 24, 19), pk * 0.9)
        img = mix(img, (46, 33, 27), torso & ~arms & (np.abs(z - 1.36) < 0.0016) & ~inner & (ax > op + 0.004))
        img = mix(img, (98, 76, 62), torso * (z > 0.9) * 0.07 * np.clip(mid, 0, 2))
    # shoes
    sh = kd == 2
    img = np.where(sh[..., None], np.array(shoe) / 255 * (1 + 0.02 * fine + 0.03 * mid)[..., None], img)
    img = mix(img, (245, 245, 240) if ZEYNO else (18, 15, 14), sh & (z < 0.022))
    img = mix(img, (60, 60, 64) if ZEYNO else (22, 16, 13), sh * 0.8 * (np.abs(z - 0.024) < 0.002))
    img = dilate(img, kd)
    return np.clip(img, 0, 1), kd


def save(img, name):
    im = bpy.data.images.new(f'{NAME}_{name}', SIZE, SIZE)
    px = np.ones((SIZE, SIZE, 4), np.float32)
    px[..., :3] = np.clip(img, 0, 1)
    im.pixels.foreach_set(px.ravel())
    im.filepath_raw = os.path.join(ART, f'{NAME}_{name}.png')
    im.file_format = 'PNG'
    im.save()
    im.pack()
    return im


skin_img = save(skin_texture(), 'skin')
cloth, ckd = cloth_texture()
free = blur((ckd > 0).astype(float), 12) < 1e-6      # texels far from any island
ys, xs = np.nonzero(free)
spots = {}
for k, col in {10: (58, 176, 151) if ZEYNO else (64, 47, 38), 11: (50, 160, 138), 12: (28, 28, 32)}.items():
    i = int(len(ys) * (0.2 + 0.25 * (k - 10)))
    cy_, cx_ = int(np.clip(ys[i], 6, SIZE - 7)), int(np.clip(xs[i], 6, SIZE - 7))
    cloth[cy_ - 5:cy_ + 6, cx_ - 5:cx_ + 6] = np.array(col) / 255
    spots[k] = ((cx_ + 0.5) / SIZE, (cy_ + 0.5) / SIZE)
for f in bm.faces:
    k = f.verts[0][kind]
    if k in spots:
        for l in f.loops:
            l[uvl].uv = spots[k]
cloth_img = save(cloth, 'clothes')

# ---------------------------------------------------------------- materials


def material(name, image=None, color=(1, 1, 1), rough=0.8, metal=0.0, double=False):
    m = bpy.data.materials.new(f'{NAME.capitalize()}{name}')
    m.use_nodes = True
    nt = m.node_tree
    p = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    p.inputs['Roughness'].default_value = rough
    p.inputs['Metallic'].default_value = metal
    p.inputs['Base Color'].default_value = (*color, 1)
    if image:
        t = nt.nodes.new('ShaderNodeTexImage')
        t.image = image
        nt.links.new(t.outputs['Color'], p.inputs['Base Color'])
    m.use_backface_culling = not double
    return m


me = body.data
bm.to_mesh(me)
bm.free()
# replace slots in place: clearing them would reset every face's material index
me.materials[CLOTH] = material('Clothes', cloth_img, rough=0.9 if ZEYNO else 0.7, double=True)
me.materials[SKIN] = material('Skin', skin_img, rough=0.55)
me.materials[HAIR] = material('Hair', color=(0.012, 0.009, 0.008) if ZEYNO else (0.018, 0.011, 0.008), rough=0.68, double=True)
if ZEYNO:
    me.materials.pop(index=METAL)
else:
    me.materials[METAL] = material('Metal', color=(0.35, 0.33, 0.30), rough=0.3, metal=1.0)
me.attributes.remove(me.attributes['kind'])
for m in list(bpy.data.materials):
    if not m.users:
        bpy.data.materials.remove(m)
for i in list(bpy.data.images):
    if not i.name.startswith(NAME):
        bpy.data.images.remove(i)
me.calc_loop_triangles()
print('TRIS', len(me.loop_triangles), 'VERTS', len(me.vertices), 'UNWEIGHTED', sum(1 for v in me.vertices if not v.groups))
arm.data.pose_position = 'POSE'


def export(path):
    bpy.ops.object.select_all(action='DESELECT')
    body.select_set(True)
    arm.select_set(True)
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_animations=True, export_animation_mode='NLA_TRACKS', export_image_format='JPEG', export_image_quality=88, export_yup=True)


if not PREVIEW:
    for t in arm.animation_data.nla_tracks:
        t.mute = False
    export(os.path.join(ART, '..', 'game', 'public', 'models', f'{NAME}.glb'))
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(ART, f'{NAME}.blend'), copy=True)
else:
    s = bpy.context.scene
    cam = bpy.data.objects['Camera']
    s.camera = cam
    s.render.engine = 'BLENDER_EEVEE' if 'BLENDER_EEVEE' in [e.identifier for e in bpy.types.RenderSettings.bl_rna.properties['engine'].enum_items] else s.render.engine
    s.world = bpy.data.worlds.new('w')
    s.world.color = (0.22, 0.23, 0.26)
    s.world.use_nodes = False
    for loc, e in (((-1.5, -3, 3), 200), ((2.5, -2, 2), 90), ((0, 3, 3), 120)):
        ld = bpy.data.lights.new('l', 'AREA')
        ld.energy, ld.size = e, 1.5
        lo = bpy.data.objects.new('l', ld)
        lo.location = loc
        lo.rotation_euler = (Vector((0, 0, 1.4)) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
        s.collection.objects.link(lo)
    s.view_settings.view_transform = 'Standard'

    def shot(name, loc, tgt, scale, w=480, h=600):
        s.render.resolution_x, s.render.resolution_y = w, h
        cam.data.type = 'ORTHO'
        cam.data.ortho_scale = scale
        cam.location = loc
        cam.rotation_euler = (Vector(tgt) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
        s.render.filepath = os.path.join(PREVIEW, f'{NAME}_{name}.png')
        bpy.ops.render.render(write_still=True)

    arm.data.pose_position = 'REST'
    c = (0, -0.1, 1.655)
    shot('f1', (0, -4, 1.66), c, 0.36)
    shot('f2', (2.2, -3.2, 1.75), c, 0.36)
    shot('f3', (-4, -0.1, 1.66), c, 0.36)
    shot('b1', (0, -5, 0.93), (0, 0, 0.93), 1.95)
    shot('b2', (3, -4, 1.3), (0, 0, 0.93), 1.95)
    shot('b3', (-2, 4.5, 1.5), (0, 0, 0.93), 1.95)
    arm.data.pose_position = 'POSE'
    tracks = arm.animation_data.nla_tracks
    for t in tracks:
        t.mute = True
    for t in tracks:
        if t.name == 'Idle' or t.name.startswith('Turn'):
            continue
        t.mute = False
        a = t.strips[0].action.frame_range
        s.frame_set(int(a[0] + (a[1] - a[0]) * 0.35))
        shot('a_' + t.name, (2.4, -4, 1.4), (0, -0.1, 0.93), 2.05)
        t.mute = True
