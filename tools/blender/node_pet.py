"""A boneless m6-pet-v1 pet (a floating creature): node-animated clips on one body node.

Blender -b --python tools/blender/node_pet.py -- RAW.glb PET_ID OUT_DIR [--yaw -90] [--height 0.6]
  [--hover 0.08] [--lod0 5000] [--lod1 2000]

Writes OUT_DIR/PET_ID.glb (base + ORM + normal 1024) and OUT_DIR/PET_ID-lod1.glb (base 512 + ORM 256,
no normal). Nodes: PET_ID (root, origin on the ground) > PET_ID_body (mesh, origin at its centre,
animated) and pet_fx_anchor. Clips, all on PET_ID_body: idle 4 s, follow_walk 1 s, follow_run 0.6 s,
idle_trick 1.5 s, sit_enter 0.4 s, sit 4 s, emote_happy 1.5 s, emote_dance 2 s, spawn_poof 0.5 s.
"""
import bpy, bmesh, sys, os, math, argparse
from mathutils import Vector, Matrix

argv = sys.argv[sys.argv.index('--') + 1:]
p = argparse.ArgumentParser()
p.add_argument('raw'); p.add_argument('pet'); p.add_argument('out')
p.add_argument('--yaw', type=float, default=-90)
p.add_argument('--height', type=float, default=0.6)
p.add_argument('--hover', type=float, default=0.08)
p.add_argument('--lod0', type=int, default=5000)
p.add_argument('--lod1', type=int, default=2000)
a = p.parse_args(argv)

FPS = 30
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.fps = FPS
bpy.ops.import_scene.gltf(filepath=os.path.abspath(a.raw))
meshes = [o for o in scene.objects if o.type == 'MESH']
for o in meshes:
    mw = o.matrix_world.copy(); o.parent = None; o.matrix_world = mw
bpy.ops.object.select_all(action='DESELECT')
for o in meshes:
    o.select_set(True)
bpy.context.view_layer.objects.active = meshes[0]
if len(meshes) > 1:
    bpy.ops.object.join()
body = bpy.context.view_layer.objects.active
for o in list(scene.objects):
    if o != body:
        bpy.data.objects.remove(o)
body.matrix_world = Matrix.Rotation(math.radians(a.yaw), 4, 'Z') @ body.matrix_world
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)


def tris(me):
    return sum(len(poly.vertices) - 2 for poly in me.polygons)


bm = bmesh.new(); bm.from_mesh(body.data)
bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
bm.to_mesh(body.data); bm.free()
t0 = tris(body.data)
if t0 > a.lod0:
    d = body.modifiers.new('dec', 'DECIMATE'); d.ratio = a.lod0 / t0; d.use_collapse_triangulate = True
    bpy.ops.object.modifier_apply(modifier='dec')
print('LOD0 tris', t0, '->', tris(body.data))

vs = [v.co for v in body.data.vertices]
lo = Vector([min(v[i] for v in vs) for i in range(3)]); hi = Vector([max(v[i] for v in vs) for i in range(3)])
k = (a.height - a.hover) / (hi.z - lo.z)
centre = (lo + hi) / 2
body.data.transform(Matrix.Scale(k, 4) @ Matrix.Translation(-centre))
half = (hi.z - lo.z) * k / 2
rest_z = a.hover + half
pid = a.pet
root = bpy.data.objects.new(pid, None); scene.collection.objects.link(root)
body.parent = root; body.location = (0, 0, rest_z)
body.name = pid + '_body'; body.data.name = pid + '_body'
body.rotation_mode = 'XYZ'
fx = bpy.data.objects.new('pet_fx_anchor', None); scene.collection.objects.link(fx)
fx.parent = root; fx.location = (0, 0, a.height)
mat = body.data.materials[0]; mat.name = pid + '_body_mat'
print('height', round(a.height, 3), 'body centre z', round(rest_z, 3), 'half', round(half, 3))

# ---------- clips ----------
TAU = math.tau


def clip(name, seconds, fn, samples_per_s=FPS):
    act = bpy.data.actions.new(name); act.use_fake_user = True
    body.animation_data_create(); body.animation_data.action = act
    n = max(2, round(seconds * FPS))
    for f in range(n + 1):
        t = f / n  # 0..1
        dz, rx, ry, rz, sx, sy, sz, dx = fn(t)
        body.location = (dx, 0, rest_z + dz)
        body.rotation_euler = (math.radians(rx), math.radians(ry), math.radians(rz))
        body.scale = (sx, sy, sz)
        for path in ('location', 'rotation_euler', 'scale'):
            body.keyframe_insert(path, frame=f)
    print('clip', name, n, 'frames', round(n / FPS, 2), 's')


def still(dz=0.0, rx=0.0, ry=0.0, rz=0.0, sx=1.0, sy=1.0, sz=1.0, dx=0.0):
    return dz, rx, ry, rz, sx, sy, sz, dx


S = lambda t, c=1, ph=0.0: math.sin(TAU * (c * t + ph))
ease = lambda t: t * t * (3 - 2 * t)
ground = -a.hover  # body bottom touches the ground
# Blender: -Y is the pet's front, so a forward lean is a rotation about +X (top goes to -Y).


def idle(t):
    b = 1 + 0.03 * S(t, 2)
    return still(dz=0.03 * S(t, 2), rz=8 * S(t, 1), sx=b, sy=b, sz=2 - b)


def walk(t):
    return still(dz=0.03 * abs(S(t, 1)), rx=8 + 3 * S(t, 2), ry=4 * S(t, 1))


def run(t):
    return still(dz=0.025 * abs(S(t, 1)), rx=18, ry=6 * S(t, 1), sx=0.96, sy=0.96, sz=1.08)


def trick(t):
    # crouch, rise with a full turn, land with a squash
    if t < 0.15:
        u = ease(t / 0.15); return still(dz=-0.02 * u, sx=1 + 0.08 * u, sy=1 + 0.08 * u, sz=1 - 0.12 * u)
    if t < 0.7:
        u = (t - 0.15) / 0.55
        return still(dz=-0.02 + 0.16 * math.sin(math.pi * u), rz=360 * ease(u), sx=0.95, sy=0.95, sz=1.1)
    u = (t - 0.7) / 0.3
    sq = 0.12 * math.sin(math.pi * u) * (1 - u)
    return still(dz=-0.02 * (1 - u), rz=360, sx=1 + sq, sy=1 + sq, sz=1 - 1.5 * sq)


SIT = dict(dz=ground + half * 0.08, sx=1.08, sy=1.08, sz=0.9)


def sit_enter(t):
    u = ease(t)
    return still(dz=SIT['dz'] * u, sx=1 + 0.08 * u, sy=1 + 0.08 * u, sz=1 - 0.1 * u)


def sit(t):
    b = 0.015 * S(t, 1)
    return still(dz=SIT['dz'], sx=1.08 + b, sy=1.08 + b, sz=0.9 - b)


def happy(t):
    h = abs(math.sin(math.pi * 3 * t))
    sq = 0.1 * (1 - h)
    return still(dz=0.08 * h, sx=1 + sq, sy=1 + sq, sz=1 - sq + 0.06 * h, rz=10 * S(t, 1.5))


def dance(t):
    return still(dz=0.03 * abs(S(t, 2)), dx=0.03 * S(t, 1), ry=15 * S(t, 1), rz=20 * S(t, 1))


def poof(t):
    if t < 0.6:
        s = 1.15 * ease(t / 0.6)
    else:
        s = 1.15 - 0.15 * ease((t - 0.6) / 0.4)
    s = max(s, 0.001)
    return still(sx=s, sy=s, sz=s)


for args in (('idle', 4, idle), ('follow_walk', 1.0, walk), ('follow_run', 0.6, run), ('idle_trick', 1.5, trick),
             ('sit_enter', 0.4, sit_enter), ('sit', 4, sit), ('emote_happy', 1.5, happy),
             ('emote_dance', 2, dance), ('spawn_poof', 0.5, poof)):
    clip(*args)
# One NLA track per clip: the exporter's ACTIONS mode only finds the active object action.
body.animation_data.action = None
for act in [x for x in bpy.data.actions]:
    tr = body.animation_data.nla_tracks.new(); tr.name = act.name
    st = tr.strips.new(act.name, 0, act)
    st.action_slot = act.slots[0]
scene.frame_set(0)

# ---------- export ----------
imgs = {n.image.name: n for n in mat.node_tree.nodes if n.type == 'TEX_IMAGE' and n.image}


def set_images(sizes):
    for name, node in imgs.items():
        kind = 'normal' if 'Normal' in name else 'orm' if 'ORM' in name else 'color'
        sz = sizes.get(kind)
        if sz and node.image.size[0] != sz:
            node.image.scale(sz, sz)


def export(path):
    bpy.ops.export_scene.gltf(
        filepath=path, export_format='GLB', export_yup=True, export_animations=True,
        export_animation_mode='NLA_TRACKS', export_image_format='AUTO', export_jpeg_quality=88,
        export_force_sampling=True, export_optimize_animation_size=False,
        export_optimize_animation_keep_anim_object=True, use_selection=False,
        export_extras=False, export_cameras=False, export_lights=False)
    print('WROTE', path, os.path.getsize(path))


os.makedirs(a.out, exist_ok=True)
set_images({'color': 1024, 'orm': 1024, 'normal': 1024})
export(os.path.join(a.out, pid + '.glb'))
d = body.modifiers.new('dec1', 'DECIMATE'); d.ratio = a.lod1 / tris(body.data); d.use_collapse_triangulate = True
bpy.context.view_layer.objects.active = body
bpy.ops.object.modifier_apply(modifier='dec1')
print('LOD1 tris', tris(body.data))
for name, node in list(imgs.items()):
    if 'Normal' in name:
        for x in [x for x in mat.node_tree.nodes if x.type == 'NORMAL_MAP']:
            mat.node_tree.nodes.remove(x)
        mat.node_tree.nodes.remove(node); del imgs[name]
set_images({'color': 512, 'orm': 256})
export(os.path.join(a.out, pid + '-lod1.glb'))
