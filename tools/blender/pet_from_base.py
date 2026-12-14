"""Fit a generated Sproto costume mesh onto the shared sproto16 rig and export LOD0 + LOD1.

Blender -b --python tools/blender/pet_from_base.py -- BASE.glb RAW.glb PET_ID OUT_DIR
  [--yaw -90] [--lod0 5800] [--lod1 2000] [--far 0.035] [--trick spin|wave|hop]

- RAW is an image-to-3D mesh (one mesh). --yaw turns it about the vertical so its front faces glTF +Z
  (Tripo H3.1 output faces +X: -90).
- The mesh is scaled so its nose sits at the base body's nose height, then centred on the base's feet.
- Weights come from the base body (nearest face, interpolated). Vertices more than --far metres from
  the base body and above the neck (hats, cones) are bound to `head` only.
- The base's eight clips are kept and an `idle_trick` one-shot is added (1.5 s).
- LOD0: <= --lod0 tris, base + ORM + normal at 1024. LOD1: --lod1 tris, base 512 + ORM 256, no normal.
Writes OUT_DIR/PET_ID.glb and OUT_DIR/PET_ID-lod1.glb (uncompressed; meshopt them afterwards).
"""
import bpy, bmesh, sys, os, math, argparse
from mathutils import Vector, Matrix, Quaternion
from mathutils.bvhtree import BVHTree

argv = sys.argv[sys.argv.index('--') + 1:]
p = argparse.ArgumentParser()
p.add_argument('base'); p.add_argument('raw'); p.add_argument('pet'); p.add_argument('out')
p.add_argument('--yaw', type=float, default=-90)
p.add_argument('--lod0', type=int, default=5800)
p.add_argument('--lod1', type=int, default=2000)
p.add_argument('--far', type=float, default=0.035)
p.add_argument('--trick', default='spin')
p.add_argument('--nose-z', type=float, default=0, help='override the fitted nose height (m)')
a = p.parse_args(argv)

FPS = 24
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.fps = FPS


def tris(me):
    return sum(len(poly.vertices) - 2 for poly in me.polygons)


# ---------- base rig ----------
bpy.ops.import_scene.gltf(filepath=os.path.abspath(a.base))
for o in list(scene.objects):
    if o.type == 'MESH' and o.name.startswith('Icosphere'):
        bpy.data.objects.remove(o)
rig = next(o for o in scene.objects if o.type == 'ARMATURE')
root_empty = rig.parent
base_body = next(o for o in scene.objects if o.type == 'MESH' and o.parent == rig)
fx = next((o for o in scene.objects if o.name.startswith('pet_fx_anchor')), None)
base_actions = [act for act in bpy.data.actions]
rig.data.pose_position = 'REST'
bpy.context.view_layer.update()


def world_verts(obj):
    mw = obj.matrix_world
    return [mw @ v.co for v in obj.data.vertices]


def nose_tip(verts, height, front_sign=-1):
    """Frontmost (Blender -Y) vertex near the centre line in the upper body."""
    cand = [v for v in verts if abs(v.x) < 0.06 * height and 0.35 * height < v.z < 0.95 * height]
    return min(cand, key=lambda v: front_sign * -v.y) if cand else None


def feet_centre(verts, height):
    low = [v for v in verts if v.z < 0.12 * height]
    xs = [v.x for v in low]; ys = [v.y for v in low]
    return Vector(((min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2, 0))


bv = world_verts(base_body)
bh = max(v.z for v in bv) - min(v.z for v in bv)
base_nose = nose_tip(bv, bh)
base_feet = feet_centre(bv, bh)
print('BASE height %.3f nose z %.3f y %.3f feet %s' % (bh, base_nose.z, base_nose.y, tuple(round(x, 3) for x in base_feet)))

# ---------- raw costume ----------
before = set(scene.objects)
bpy.ops.import_scene.gltf(filepath=os.path.abspath(a.raw))
new = [o for o in scene.objects if o not in before]
meshes = [o for o in new if o.type == 'MESH']
bpy.ops.object.select_all(action='DESELECT')
for o in meshes:
    o.select_set(True)
bpy.context.view_layer.objects.active = meshes[0]
for o in meshes:  # unparent, keep world transform
    mw = o.matrix_world.copy(); o.parent = None; o.matrix_world = mw
if len(meshes) > 1:
    bpy.ops.object.join()
body = bpy.context.view_layer.objects.active
for o in new:
    if o != body and o.name in bpy.data.objects:
        bpy.data.objects.remove(o)
body.matrix_world = Matrix.Rotation(math.radians(a.yaw), 4, 'Z') @ body.matrix_world
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

v = world_verts(body)
zmin = min(x.z for x in v); h = max(x.z for x in v) - zmin
body.data.transform(Matrix.Translation((0, 0, -zmin)))
v = world_verts(body)
nose = nose_tip(v, h)
target_nose = a.nose_z or base_nose.z
s = target_nose / nose.z
body.data.transform(Matrix.Scale(s, 4))
v = world_verts(body)
h = max(x.z for x in v)
fc = feet_centre(v, h)
body.data.transform(Matrix.Translation(base_feet - fc))
v = world_verts(body)
print('PET height %.3f (scale %.3f) nose z %.3f' % (max(x.z for x in v), s, target_nose))

# weld + decimate LOD0
bm = bmesh.new(); bm.from_mesh(body.data)
bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
bm.to_mesh(body.data); bm.free()
t0 = tris(body.data)
if t0 > a.lod0:
    dec = body.modifiers.new('dec', 'DECIMATE'); dec.ratio = a.lod0 / t0; dec.use_collapse_triangulate = True
    bpy.context.view_layer.objects.active = body
    bpy.ops.object.modifier_apply(modifier='dec')
print('LOD0 tris', t0, '->', tris(body.data))

# ---------- weights ----------
for g in base_body.vertex_groups:
    body.vertex_groups.new(name=g.name)
dt = body.modifiers.new('wt', 'DATA_TRANSFER')
dt.object = base_body
dt.use_vert_data = True
dt.data_types_verts = {'VGROUP_WEIGHTS'}
dt.vert_mapping = 'POLYINTERP_NEAREST'
dt.layers_vgroup_select_src = 'ALL'
dt.layers_vgroup_select_dst = 'NAME'
bpy.context.view_layer.objects.active = body
bpy.ops.object.modifier_apply(modifier='wt')

dg = bpy.context.evaluated_depsgraph_get()
bvh = BVHTree.FromObject(base_body, dg)
neck_z = rig.data.bones['head'].head_local.z
gi = {g.name: g.index for g in body.vertex_groups}
far = 0
for vert in body.data.vertices:
    co = body.matrix_world @ vert.co
    hit = bvh.find_nearest(co)
    if hit[0] is not None and hit[3] > a.far and co.z > neck_z + 0.02:
        for g in list(vert.groups):
            body.vertex_groups[g.group].remove([vert.index])
        body.vertex_groups['head'].add([vert.index], 1.0, 'REPLACE')
        far += 1
bpy.ops.object.vertex_group_limit_total(group_select_mode='ALL', limit=4)
bpy.ops.object.vertex_group_normalize_all(lock_active=False)
unweighted = sum(1 for vert in body.data.vertices if not vert.groups)
print('far->head', far, 'unweighted', unweighted)
if unweighted:
    for vert in body.data.vertices:
        if not vert.groups:
            body.vertex_groups['hips'].add([vert.index], 1.0, 'REPLACE')

# swap bodies
bpy.data.objects.remove(base_body)
body.parent = rig
body.matrix_parent_inverse = rig.matrix_world.inverted()
arm = body.modifiers.new('Armature', 'ARMATURE'); arm.object = rig
rig.data.pose_position = 'POSE'
pid = a.pet
root_empty.name = pid
rig.name = pid + '_rig'; rig.data.name = pid + '_rig'
body.name = pid + '_body'; body.data.name = pid + '_body'
mat = body.data.materials[0]
mat.name = pid + '_body_mat'

# ---------- idle_trick ----------
def pose_at(action, frame):
    rig.animation_data_create()
    rig.animation_data.action = action
    if action.slots:
        rig.animation_data.action_slot = action.slots[0]
    scene.frame_set(int(frame))
    return {pb.name: (pb.location.copy(), pb.rotation_quaternion.copy(), pb.scale.copy()) for pb in rig.pose.bones}


acts = {act.name: act for act in base_actions}
rest = pose_at(acts['idle'], 0)
happy_len = acts['emote_happy'].frame_range[1]
happy = pose_at(acts['emote_happy'], round(happy_len * 0.35))
trick = bpy.data.actions.new('idle_trick')
rig.animation_data.action = trick
L = 36  # 1.5 s


def key(frame, poses):
    for pb in rig.pose.bones:
        loc, rot, sc = poses.get(pb.name, rest[pb.name])
        pb.location = loc; pb.rotation_quaternion = rot; pb.scale = sc
        pb.keyframe_insert('location', frame=frame)
        pb.keyframe_insert('rotation_quaternion', frame=frame)
        pb.keyframe_insert('scale', frame=frame)


def with_root(base, up=0.0, spin=0.0, squash=1.0, arms=None):
    out = dict(base)
    loc, rot, sc = base['root']
    q = Quaternion((0, 1, 0), math.radians(spin)) @ rot
    out['root'] = (loc + Vector((0, up, 0)), q, Vector((sc.x / math.sqrt(squash), sc.y * squash, sc.z / math.sqrt(squash))))
    if arms:
        for n in ('arm_upper_L', 'arm_lower_L', 'arm_upper_R', 'arm_lower_R'):
            out[n] = arms[n]
    return out


# crouch, hop with a full turn and arms up, land with a squash, settle
plan = [
    (0, dict()),
    (6, dict(up=-0.012, squash=0.9)),
    (9, dict(up=0.02, spin=45, squash=1.08, arms=happy)),
    (12, dict(up=0.075, spin=135, arms=happy)),
    (15, dict(up=0.095, spin=225, arms=happy)),
    (18, dict(up=0.07, spin=315, arms=happy)),
    (21, dict(up=0.0, spin=360, squash=0.88, arms=happy)),
    (26, dict(up=-0.004, spin=360, squash=1.03)),
    (L, dict(spin=360)),
]
for frame, kw in plan:
    key(frame, with_root(rest, **kw))
# a little head nod after landing
for frame, deg in ((24, 10), (30, -4)):
    pb = rig.pose.bones['head']
    pb.rotation_quaternion = Quaternion((1, 0, 0), math.radians(deg)) @ rest['head'][1]
    pb.keyframe_insert('rotation_quaternion', frame=frame)
print('idle_trick keyed', L, 'frames')
for act in list(bpy.data.actions):
    act.use_fake_user = True
rig.animation_data.action = acts['idle']
rig.animation_data.action_slot = acts['idle'].slots[0]
scene.frame_set(0)

# ---------- export ----------
os.makedirs(a.out, exist_ok=True)
imgs = {}
for n in mat.node_tree.nodes:
    if n.type == 'TEX_IMAGE' and n.image:
        imgs[n.image.name] = n


def set_images(sizes):
    for name, node in imgs.items():
        img = node.image
        kind = 'normal' if 'Normal' in name else 'orm' if 'ORM' in name else 'color'
        sz = sizes.get(kind)
        if sz and img.size[0] != sz:
            img.scale(sz, sz)


def export(path):
    bpy.ops.object.select_all(action='DESELECT')
    bpy.ops.export_scene.gltf(
        filepath=path, export_format='GLB', export_yup=True, export_apply=False,
        export_animations=True, export_animation_mode='ACTIONS', export_skins=True,
        export_image_format='AUTO', export_jpeg_quality=88, export_def_bones=False,
        export_force_sampling=True, export_optimize_animation_size=True, use_selection=False,
        export_extras=False, export_cameras=False, export_lights=False)
    print('WROTE', path, os.path.getsize(path))


set_images({'color': 1024, 'orm': 1024, 'normal': 1024})
export(os.path.join(a.out, pid + '.glb'))

# LOD1: decimate, drop the normal map, smaller maps
dec = body.modifiers.new('dec1', 'DECIMATE'); dec.ratio = a.lod1 / tris(body.data); dec.use_collapse_triangulate = True
bpy.context.view_layer.objects.active = body
body.modifiers.move(len(body.modifiers) - 1, 0)
bpy.ops.object.modifier_apply(modifier='dec1')
print('LOD1 tris', tris(body.data))
for name, node in list(imgs.items()):
    if 'Normal' in name:
        for link in list(node.outputs[0].links):
            mat.node_tree.links.remove(link)
        nm = [x for x in mat.node_tree.nodes if x.type == 'NORMAL_MAP']
        for x in nm:
            mat.node_tree.nodes.remove(x)
        mat.node_tree.nodes.remove(node)
        del imgs[name]
set_images({'color': 512, 'orm': 256})
export(os.path.join(a.out, pid + '-lod1.glb'))
