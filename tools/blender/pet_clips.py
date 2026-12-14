"""Author missing m6-pet-v1 clips on an existing pet's rig (headless Blender).

Blender -b --python tools/blender/pet_clips.py -- IN.glb OUT.glb --rig mixamo|sproto16|quadruped
  [--clips sit_enter,sit,spawn_poof,emote_happy,emote_dance] [--keep] [--lod0 6000 --lod1 2000 --lod1-out OUT1.glb]

Every clip starts from frame 0 of the pet's own `idle` and adds world-space bone turns on top, so it
blends with the clips the pet already has.

Without --keep, OUT.glb holds the rig and the new clips only, plus `idle__check` (the pet's own idle,
re-exported). tools/merge_clips.mjs copies the new clips into the shipped GLBs by node name and uses
idle__check to prove the node spaces match. With --keep (the Pepe Bull), OUT.glb is the whole pet
re-exported: decimated to --lod0, and --lod1-out gets the LOD1 (decimated, no normal map, base 512,
ORM 256).

Clips (frames at 30 fps):
  sit_enter 12 (0.4 s, once; its last key is sit's first)   sit 120 (4 s, loop)
  spawn_poof 15 (0.5 s, once)   emote_happy 45 (1.5 s, once)   emote_dance 60 (2 s, loop)
  idle_trick 36 (1.2 s, once): hop with a full turn
"""
import bpy, sys, os, math, argparse
from mathutils import Vector, Matrix, Quaternion

argv = sys.argv[sys.argv.index('--') + 1:]
p = argparse.ArgumentParser()
p.add_argument('inp'); p.add_argument('out')
p.add_argument('--rig', required=True, choices=['mixamo', 'sproto16', 'quadruped'])
p.add_argument('--clips', default='sit_enter,sit,spawn_poof,emote_happy,emote_dance')
p.add_argument('--keep', action='store_true')
p.add_argument('--lod0', type=int, default=0)
p.add_argument('--lod1', type=int, default=2000)
p.add_argument('--lod1-out', default='')
a = p.parse_args(argv)
CLIPS = [c for c in a.clips.split(',') if c]

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.fps = 30
bpy.ops.import_scene.gltf(filepath=os.path.abspath(a.inp))
rig = next(o for o in scene.objects if o.type == 'ARMATURE')
pbs = rig.pose.bones
A = rig.matrix_world.copy()
Ai = A.inverted()
orig_actions = list(bpy.data.actions)
acts = {x.name: x for x in orig_actions}
X, Y, Z = Vector((1, 0, 0)), Vector((0, 1, 0)), Vector((0, 0, 1))
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode='POSE')
for pb in pbs:
    pb.rotation_mode = 'QUATERNION'


def use(action, frame=0):
    rig.animation_data_create()
    rig.animation_data.action = action
    if action and action.slots:
        rig.animation_data.action_slot = action.slots[0]
    scene.frame_set(int(frame))


def snapshot():
    return {pb.name: (pb.location.copy(), pb.rotation_quaternion.copy(), pb.scale.copy()) for pb in pbs}


use(acts['idle'], 0)
REST = snapshot()
HAPPY = None
if a.rig == 'sproto16' and 'emote_happy' in acts:
    use(acts['emote_happy'], round(acts['emote_happy'].frame_range[1] * 0.35))
    HAPPY = snapshot()
rig.animation_data.action = None


def reset(base=None):
    for pb in pbs:
        loc, q, sc = (base or REST)[pb.name]
        pb.location = loc; pb.rotation_quaternion = q; pb.scale = sc
    bpy.context.view_layer.update()


def head_w(name):
    return A @ pbs[name].head


def rot(name, axis, deg):
    """Turn a bone by deg about a world axis through its head (children follow)."""
    if name not in pbs or abs(deg) < 1e-6:
        return
    bpy.context.view_layer.update()
    pb = pbs[name]
    h = head_w(name)
    W = Matrix.Translation(h) @ Quaternion(axis, math.radians(deg)).to_matrix().to_4x4() @ Matrix.Translation(-h)
    pb.matrix = Ai @ W @ A @ pb.matrix


def move(name, d):
    """Move a bone by a world offset (metres)."""
    bpy.context.view_layer.update()
    pb = pbs[name]
    pb.matrix = Ai @ Matrix.Translation(Vector(d)) @ A @ pb.matrix


def grow(name, s):
    pb = pbs[name]
    pb.scale = pb.scale * s


def key(frame):
    bpy.context.view_layer.update()
    for pb in pbs:
        pb.keyframe_insert('location', frame=frame)
        pb.keyframe_insert('rotation_quaternion', frame=frame)
        pb.keyframe_insert('scale', frame=frame)


def ease(t):
    return t * t * (3 - 2 * t)


def new_action(name):
    act = bpy.data.actions.new(name)
    act.use_fake_user = True
    rig.animation_data.action = act
    return act


SKINNED = [o for o in scene.objects if o.type == 'MESH' and any(m.type == 'ARMATURE' for m in o.modifiers)]


def mesh_min_z():
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    low = 1e9
    for o in SKINNED:
        ev = o.evaluated_get(dg); me = ev.to_mesh()
        low = min([low] + [(ev.matrix_world @ v.co).z for v in me.vertices])
        ev.to_mesh_clear()
    return low


reset()
GROUND = mesh_min_z()
LIFT = [0.0]


# ---------------- rig-specific poses ----------------
if a.rig == 'mixamo':
    M = 'mixamorig:'
    HIP = M + 'Hips'
    hip_h = head_w(HIP).z
    knee = (head_w(M + 'LeftLeg') - head_w(M + 'LeftUpLeg')).length
    up_leg_z = head_w(M + 'LeftUpLeg').z

    def sit_pose(t=1.0, ph=0.0):
        """t: 0 standing .. 1 seated. ph: phase of the seated loop (radians)."""
        drop = (up_leg_z - 0.32 * knee) * t
        move(HIP, (0, 0, -drop + LIFT[0] * t))
        rot(M + 'Spine', X, -7 * t - 1.2 * math.sin(2 * ph) * t)
        rot(M + 'Spine1', X, -3 * t)
        for side, s in (('Left', 1), ('Right', -1)):
            rot(M + side + 'UpLeg', X, -84 * t)
            rot(M + side + 'UpLeg', Y, s * -6 * t)
            kick = 7 * math.sin(2 * ph + (0 if s > 0 else math.pi)) * t
            rot(M + side + 'Leg', X, (18 + kick) * t)
            rot(M + side + 'Arm', X, -18 * t)
            rot(M + side + 'Arm', Y, s * 10 * t)
        rot(M + 'Head', Z, 10 * math.sin(ph) * t)
        rot(M + 'Head', X, 3 * math.sin(2 * ph + 1) * t)

    def happy_pose(u):
        """u in 0..1 over the clip: two hops with both arms up."""
        hop = max(0.0, math.sin(2 * math.pi * 2 * u)) * (1 - u) ** 0.3
        lift = min(1.0, u / 0.15) * min(1.0, (1 - u) / 0.2)
        move(HIP, (0, 0, 0.28 * hip_h * hop))
        rot(M + 'Spine', X, 6 * hop)
        for side, s in (('Left', 1), ('Right', -1)):
            rot(M + side + 'Arm', Y, s * -135 * lift)
            rot(M + side + 'ForeArm', Y, s * -20 * lift * (0.5 + 0.5 * math.sin(2 * math.pi * 4 * u)))
            rot(M + side + 'UpLeg', X, -18 * hop)
            rot(M + side + 'Leg', X, 30 * hop)
        rot(M + 'Head', X, 12 * hop)

    def dance_pose(u):
        w = 2 * math.pi * 2 * u  # two sways per loop
        move(HIP, (0.1 * hip_h * math.sin(w), 0, -0.05 * hip_h * (1 - math.cos(2 * w)) / 2))
        rot(HIP, Z, 16 * math.sin(w))
        rot(M + 'Spine', Y, -6 * math.sin(w))
        rot(M + 'Spine1', Y, -4 * math.sin(w))
        for side, s, off in (('Left', 1, 0.0), ('Right', -1, math.pi)):
            pump = 0.5 + 0.5 * math.sin(2 * w + off)
            rot(M + side + 'Arm', Y, s * -(70 + 50 * pump))
            rot(M + side + 'ForeArm', Y, s * -(30 + 40 * pump))
            bend = max(0.0, math.sin(w + off))
            rot(M + side + 'UpLeg', X, -20 * bend)
            rot(M + side + 'Leg', X, 34 * bend)
        rot(M + 'Head', Y, 8 * math.sin(w + 0.5))
        rot(M + 'Head', X, 5 * math.sin(2 * w))

    def poof_scale(s):
        grow(HIP, s)
        move(HIP, (0, 0, -(1 - s) * hip_h * 0.6))

    ROOT_SPIN = HIP

elif a.rig == 'quadruped':
    T = 'tripo::'
    ROOT = T + 'Root'
    FRONT = [T + '0_Left_Limb_', T + '0_Right_Limb_']
    HIND = [T + '1_Left_Limb_', T + '1_Right_Limb_']
    body_h = head_w(T + 'Spine_0').z
    centre = (head_w(T + 'Spine_0') + head_w(T + 'Spine_1')) / 2

    def sit_pose(t=1.0, ph=0.0):
        """Lie down (a sploot): body lowered, forelegs stretched forward, hind legs stretched back.
        Limb_0 is the shoulder / hip joint, Limb_1 the elbow / knee."""
        move(ROOT, (0, 0, -0.55 * body_h * t + LIFT[0] * t))
        for f in FRONT:
            rot(f + '0', X, -62 * t)
            rot(f + '1', X, -18 * t)
            rot(f + '2', X, 10 * t)
        for h in HIND:
            rot(h + '0', X, 80 * t)
            rot(h + '1', X, -12 * t)
            rot(h + '2', X, 8 * t)
        rot(T + 'Spine_1', X, (1.2 * math.sin(2 * ph)) * t)
        rot(T + 'Head_0', Z, 12 * math.sin(ph) * t)
        rot(T + 'Head_0', X, (-6 + 3 * math.sin(2 * ph + 1)) * t)
        rot(T + 'TailBase', Z, 14 * math.sin(3 * ph) * t)

    def happy_pose(u):
        hop = max(0.0, math.sin(2 * math.pi * 2 * u)) * (1 - u) ** 0.3
        move(ROOT, (0, 0, 0.3 * body_h * hop))
        rot(T + 'Spine_1', X, -8 * hop)
        rot(T + 'Head_0', X, -18 * hop)
        for f in FRONT:
            rot(f + '1', X, -35 * hop)
            rot(f + '2', X, 50 * hop)
        for h in HIND:
            rot(h + '1', X, 20 * hop)
        rot(T + 'TailBase', Z, 25 * math.sin(2 * math.pi * 6 * u))

    def dance_pose(u):
        w = 2 * math.pi * 2 * u
        rot(ROOT, Y, 7 * math.sin(w))
        move(ROOT, (0.03 * math.sin(w), 0, -0.04 * body_h * (1 - math.cos(2 * w)) / 2))
        rot(T + 'Spine_1', Z, 8 * math.sin(w + 0.4))
        rot(T + 'Head_0', Y, -10 * math.sin(w + 0.8))
        rot(T + 'Head_0', X, -6 * max(0.0, math.sin(2 * w)))
        for i, f in enumerate(FRONT):
            step = max(0.0, math.sin(w + i * math.pi))
            rot(f + '1', X, -30 * step)
            rot(f + '2', X, 40 * step)
        rot(T + 'TailBase', Z, 30 * math.sin(2 * w))

    def poof_scale(s):
        grow(ROOT, s)

    ROOT_SPIN = ROOT

else:  # sproto16: only idle_trick is built here (pet_from_base.py has the others)
    ROOT_SPIN = 'root'


if a.rig != 'sproto16':
    reset(); sit_pose(1.0)
    LIFT[0] = GROUND - mesh_min_z()
    print('SIT LIFT', round(LIFT[0], 4))

def clamp():
    """Lift the body if this key's pose pushes the mesh below the idle's ground line."""
    low = mesh_min_z()
    if low < GROUND - 0.003:
        move(ROOT_SPIN, (0, 0, GROUND - low))


# ---------------- clips ----------------
def build_sit_enter():
    new_action('sit_enter')
    for f in range(0, 13, 2):
        reset(); sit_pose(ease(f / 12)); clamp(); key(f)


def build_sit():
    new_action('sit')
    for f in range(0, 121, 4):
        reset(); sit_pose(1.0, 2 * math.pi * f / 120); clamp(); key(f)


def build_poof():
    new_action('spawn_poof')
    for f, s, spin in ((0, 0.05, -180), (4, 0.6, -90), (8, 1.16, -20), (11, 0.94, 0), (15, 1.0, 0)):
        reset(); rot(ROOT_SPIN, Z, spin); poof_scale(s); key(f)


def build_happy():
    new_action('emote_happy')
    for f in range(0, 46, 3):
        reset(); happy_pose(f / 45); clamp(); key(f)


def build_dance():
    new_action('emote_dance')
    for f in range(0, 61, 3):
        reset(); dance_pose(f / 60); clamp(); key(f)


def build_trick():
    new_action('idle_trick')
    if a.rig == 'sproto16':
        root = 'root'
        plan = [(0, 0, 0, 1.0, False), (6, -0.012, 0, 0.9, False), (9, 0.02, 45, 1.08, True), (12, 0.075, 135, 1.0, True),
                (15, 0.095, 225, 1.0, True), (18, 0.07, 315, 1.0, True), (21, 0.0, 360, 0.88, True),
                (26, -0.004, 360, 1.03, False), (36, 0.0, 360, 1.0, False)]
        for f, up, spin, sq, arms in plan:
            reset()
            if arms and HAPPY:
                for n in ('arm_upper_L', 'arm_lower_L', 'arm_upper_R', 'arm_lower_R'):
                    loc, q, sc = HAPPY[n]
                    pbs[n].location = loc; pbs[n].rotation_quaternion = q; pbs[n].scale = sc
            loc, q, sc = REST[root]
            pbs[root].location = loc + Vector((0, up, 0))
            pbs[root].rotation_quaternion = Quaternion((0, 1, 0), math.radians(spin)) @ q
            pbs[root].scale = Vector((sc.x / math.sqrt(sq), sc.y * sq, sc.z / math.sqrt(sq)))
            key(f)
        for f, deg in ((24, 10), (30, -4)):
            pbs['head'].rotation_quaternion = Quaternion((1, 0, 0), math.radians(deg)) @ REST['head'][1]
            pbs['head'].keyframe_insert('rotation_quaternion', frame=f)
        return
    # quadruped / mixamo: crouch, hop with a full turn, land, settle
    hop_h = 0.25 * (body_h if a.rig == 'quadruped' else hip_h)
    plan = [(0, 0, 0), (6, -0.08, 0), (10, 0.5, 60), (14, 1.0, 180), (18, 0.6, 300), (21, 0.0, 360), (26, -0.06, 360), (36, 0, 360)]
    for f, up, spin in plan:
        reset(); rot(ROOT_SPIN, Z, spin); move(ROOT_SPIN, (0, 0, hop_h * up)); key(f)


BUILD = {'sit_enter': build_sit_enter, 'sit': build_sit, 'spawn_poof': build_poof,
         'emote_happy': build_happy, 'emote_dance': build_dance, 'idle_trick': build_trick}
for c in CLIPS:
    BUILD[c]()
    print('CLIP', c, rig.animation_data.action.frame_range[:])

bpy.ops.object.mode_set(mode='OBJECT')
rig.animation_data.action = None
reset()

if not a.keep:
    # rig + new clips + the pet's own idle as idle__check
    acts['idle'].name = 'idle__check'
    for act in orig_actions:
        if act is not acts['idle']:
            bpy.data.actions.remove(act)
    acts['idle'].use_fake_user = True


def tris(o):
    return sum(len(f.vertices) - 2 for f in o.data.polygons)


def decimate(body, target):
    if tris(body) <= target:
        return
    mods = [(m.name, m.object) for m in body.modifiers if m.type == 'ARMATURE']
    for name, _ in mods:
        body.modifiers.remove(body.modifiers[name])
    d = body.modifiers.new('dec', 'DECIMATE'); d.ratio = target / tris(body); d.use_collapse_triangulate = True
    bpy.context.view_layer.objects.active = body
    bpy.ops.object.modifier_apply(modifier='dec')
    for name, ob in mods:
        m = body.modifiers.new(name, 'ARMATURE'); m.object = ob


def export(path):
    bpy.ops.object.select_all(action='DESELECT')
    bpy.ops.export_scene.gltf(
        filepath=path, export_format='GLB', export_yup=True, export_apply=False,
        export_animations=True, export_animation_mode='ACTIONS', export_skins=True,
        export_image_format='AUTO', export_jpeg_quality=88, export_def_bones=False,
        export_force_sampling=True, export_optimize_animation_size=False, use_selection=False,
        export_extras=True, export_cameras=False, export_lights=False)
    print('WROTE', path, os.path.getsize(path))


skinned = [o for o in scene.objects if o.type == 'MESH' and any(m.type == 'ARMATURE' for m in o.modifiers)]
if a.keep:
    # the importer's bone-shape sphere and orphan nodes (the Bull's unused 2 m Cube) are not the pet
    for o in [o for o in scene.objects if o.type == 'MESH' and o not in skinned and o.name.split('.')[0] in ('Icosphere', 'Cube')]:
        bpy.data.objects.remove(o)
    for other in [x for x in bpy.data.scenes if x != scene]:
        bpy.data.scenes.remove(other)
    body = max(skinned, key=tris)
    if a.lod0:
        decimate(body, a.lod0)
    print('LOD0 tris', tris(body))
    export(os.path.abspath(a.out))
    if a.lod1_out:
        decimate(body, a.lod1)
        print('LOD1 tris', tris(body))
        for mat in body.data.materials:
            nt = mat.node_tree
            for n in list(nt.nodes):
                if n.type == 'NORMAL_MAP':
                    nt.nodes.remove(n)
            for n in list(nt.nodes):
                if n.type == 'TEX_IMAGE' and n.image and not any(l.to_node.type == 'BSDF_PRINCIPLED' or l.to_node.type == 'SEPARATE_COLOR' for l in n.outputs[0].links):
                    nt.nodes.remove(n)
            for n in nt.nodes:
                if n.type == 'TEX_IMAGE' and n.image:
                    base = any(l.to_socket.name == 'Base Color' for l in n.outputs[0].links)
                    sz = 512 if base else 256
                    if n.image.size[0] > sz:
                        n.image.scale(sz, sz)
        export(os.path.abspath(a.lod1_out))
else:
    export(os.path.abspath(a.out))
