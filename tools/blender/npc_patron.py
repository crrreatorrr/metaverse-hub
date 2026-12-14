"""Meshy-rigged patron GLB -> plaza NPC (hub-npc-v1), headless Blender.

Blender -b --python tools/blender/npc_patron.py -- RIGGED.glb NPC_ID OUT_DIR
  [--lod0 9000] [--lod1 3000] [--seed 0] [--arms 68] [--tex0 1024] [--tex1 512]

Input: a Meshy 3d_rigging GLB (24-joint skeleton in centimetres under a 0.01 armature, T-pose rest,
front at Blender -Y = glTF +Z, feet at 0). Any clip in it is dropped. Output OUT_DIR/NPC_ID.glb and
NPC_ID-lod1.glb with:
  - root node NPC_ID (origin between the feet, +Z forward, metres)
  - one clip `idle`: 4 s loop at 30 fps, arms lowered from the T-pose, breathing, a slow sway from
    the spine up (feet stay planted) and a slow head look. --seed varies phase and amplitude.
  - markers: patron_spot (anchor, at the origin), interact_trigger (sphere centre, mid height),
    nameplate (above the head), look_target_eyes (child of Head), hand_R_socket (child of RightHand)
LOD0 keeps base colour + ORM + normal at --tex0; LOD1 drops the normal map, maps at --tex1.
"""
import bpy, sys, os, math, argparse, random
from mathutils import Matrix, Vector, Quaternion

argv = sys.argv[sys.argv.index('--') + 1:]
p = argparse.ArgumentParser()
p.add_argument('rigged'); p.add_argument('npc_id'); p.add_argument('out')
p.add_argument('--lod0', type=int, default=9000)
p.add_argument('--lod1', type=int, default=3000)
p.add_argument('--seed', type=int, default=0)
p.add_argument('--arms', type=float, default=68.0)
p.add_argument('--tex0', type=int, default=1024)
p.add_argument('--tex1', type=int, default=512)
a = p.parse_args(argv)
rng = random.Random(a.seed)

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.fps = 30
bpy.ops.import_scene.gltf(filepath=os.path.abspath(a.rigged))
for o in list(scene.objects):
    if o.type == 'MESH' and o.parent is None:
        bpy.data.objects.remove(o)  # Meshy's stray Icosphere
for act in list(bpy.data.actions):
    bpy.data.actions.remove(act)
arm = next(o for o in scene.objects if o.type == 'ARMATURE')
body = next(o for o in scene.objects if o.type == 'MESH')
if arm.animation_data:
    arm.animation_data.action = None
    for tr in list(arm.animation_data.nla_tracks):
        arm.animation_data.nla_tracks.remove(tr)
arm.name = a.npc_id + '_rig'
body.name = body.data.name = a.npc_id + '_body'


def tris(o):
    return sum(len(poly.vertices) - 2 for poly in o.data.polygons)


def decimate(target):
    t = tris(body)
    if t <= target:
        return
    mods = [(m.name, m.object) for m in body.modifiers if m.type == 'ARMATURE']
    for m in [m for m in body.modifiers if m.type == 'ARMATURE']:
        body.modifiers.remove(m)
    bpy.context.view_layer.objects.active = body
    d = body.modifiers.new('dec', 'DECIMATE'); d.ratio = target / t; d.use_collapse_triangulate = True
    bpy.ops.object.modifier_apply(modifier='dec')
    for name, ob in mods:
        m = body.modifiers.new(name, 'ARMATURE'); m.object = ob


t_raw = tris(body)
decimate(a.lod0)
vs = [body.matrix_world @ v.co for v in body.data.vertices]
height = max(v.z for v in vs)
print('NPC', a.npc_id, 'tris', t_raw, '->', tris(body), 'height', round(height, 3))

mat = body.data.materials[0]
mat.name = a.npc_id + '_mat'
imgs = {n.image.name: n for n in mat.node_tree.nodes if n.type == 'TEX_IMAGE' and n.image}

# ---------- markers ----------
bpy.ops.object.empty_add(type='PLAIN_AXES', location=(0, 0, 0))
root = bpy.context.active_object; root.name = a.npc_id
mw = arm.matrix_world.copy(); arm.parent = root; arm.matrix_world = mw


def empty(name, loc, parent=root, bone=None, extras=None):
    bpy.ops.object.empty_add(type='PLAIN_AXES', location=loc)
    e = bpy.context.active_object; e.name = name; e.empty_display_size = 0.05
    m = e.matrix_world.copy()
    if bone:
        e.parent = arm; e.parent_type = 'BONE'; e.parent_bone = bone
    else:
        e.parent = parent
    e.matrix_world = m
    for k, v in (extras or {}).items():
        e[k] = v
    return e


bones = arm.data.bones
head_b = bones['Head']
hz0 = (arm.matrix_world @ head_b.head_local).z
hz1 = (arm.matrix_world @ bones['head_end'].head_local).z
eye_z = hz0 + 0.45 * (hz1 - hz0)
band = [v for v in vs if abs(v.z - eye_z) < 0.03 and abs(v.x) < 0.08]
eye_y = min(v.y for v in band) if band else (arm.matrix_world @ bones['headfront'].head_local).y
rh = bones['RightHand']
hand = (arm.matrix_world @ rh.head_local + arm.matrix_world @ rh.tail_local) / 2
empty('patron_spot', (0, 0, 0), extras={'marker': 'anchor'})
empty('interact_trigger', (0, 0, height / 2), extras={'marker': 'trigger', 'shape': 'sphere', 'radius': 2.0})
empty('nameplate', (0, 0, height + 0.25), extras={'marker': 'ui'})
empty('look_target_eyes', (0, eye_y + 0.01, eye_z), bone='Head', extras={'marker': 'eyes'})
empty('hand_R_socket', tuple(hand), bone='RightHand', extras={'marker': 'socket'})

# ---------- idle ----------
bpy.context.view_layer.objects.active = arm
bpy.ops.object.mode_set(mode='POSE')
pbs = arm.pose.bones
for pb in pbs:
    pb.rotation_mode = 'QUATERNION'


def rot(name, axis, deg):
    """Rotate a pose bone by deg about a world axis through its head (armature space = world here)."""
    pb = pbs[name]
    bpy.context.view_layer.update()
    h = pb.head.copy()
    R = Matrix.Translation(h) @ Quaternion(Vector(axis), math.radians(deg)).to_matrix().to_4x4() @ Matrix.Translation(-h)
    pb.matrix = R @ pb.matrix


ph = [rng.uniform(0, 2 * math.pi) for _ in range(4)]
amp = 1.0 + rng.uniform(-0.25, 0.25)
look = rng.choice([-1, 1])
FR, LEN = 30, 120
act = bpy.data.actions.new('idle')
arm.animation_data_create(); arm.animation_data.action = act
X, Y, Z = (1, 0, 0), (0, 1, 0), (0, 0, 1)
for f in range(0, LEN + 1, 4):
    u = 2 * math.pi * f / LEN
    for pb in pbs:
        pb.rotation_quaternion = (1, 0, 0, 0); pb.location = (0, 0, 0)
    breath = math.sin(2 * u + ph[0])
    sway = math.sin(u + ph[1]) * amp
    lk = math.sin(u + ph[2])
    # spine: breathe (pitch) and sway (roll), split down the chain
    rot('Spine02', Y, 1.6 * sway); rot('Spine02', X, -0.6 * breath)
    rot('Spine01', Y, 1.0 * sway); rot('Spine01', X, -0.9 * breath)
    rot('Spine', X, -0.7 * breath)
    rot('LeftShoulder', X, 0.8 * breath); rot('RightShoulder', X, 0.8 * breath)
    # arms down from the T-pose, elbows a little bent and forward, slight swing
    rot('LeftArm', Y, a.arms + 1.5 * math.sin(u + ph[3])); rot('LeftArm', X, -6)
    rot('RightArm', Y, -a.arms - 1.5 * math.sin(u + ph[3] + 0.6)); rot('RightArm', X, -6)
    rot('LeftForeArm', X, -14); rot('RightForeArm', X, -14)
    rot('LeftForeArm', Z, -8); rot('RightForeArm', Z, 8)
    # head: slow look one way and back, small nod, counter the sway
    rot('neck', Y, -0.8 * sway)
    rot('Head', Z, look * 9 * lk * amp); rot('Head', X, 2.0 * math.sin(2 * u + ph[2]))
    bpy.context.view_layer.update()
    for pb in pbs:
        pb.keyframe_insert('rotation_quaternion', frame=f)
bpy.ops.object.mode_set(mode='OBJECT')
scene.frame_start, scene.frame_end = 0, LEN


def set_images(sz):
    for node in imgs.values():
        if node.image.size[0] > sz:
            node.image.scale(sz, sz)


def export(path):
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', export_yup=True, export_animations=True,
                              export_animation_mode='ACTIONS', export_force_sampling=True, export_frame_step=1,
                              export_image_format='AUTO', export_jpeg_quality=88, export_extras=True,
                              export_cameras=False, export_lights=False, export_def_bones=False)
    print('WROTE', path, os.path.getsize(path))


os.makedirs(a.out, exist_ok=True)
set_images(a.tex0)
export(os.path.join(a.out, a.npc_id + '.glb'))
decimate(a.lod1)
for name, node in list(imgs.items()):
    if 'Normal' in name:
        for x in [x for x in mat.node_tree.nodes if x.type == 'NORMAL_MAP']:
            mat.node_tree.nodes.remove(x)
        mat.node_tree.nodes.remove(node); del imgs[name]
set_images(a.tex1)
print('LOD1 tris', tris(body))
export(os.path.join(a.out, a.npc_id + '-lod1.glb'))
print('MARKERS eyes', round(eye_y, 3), round(eye_z, 3), 'height', round(height, 3))
