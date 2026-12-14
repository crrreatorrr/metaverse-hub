"""Render a GLB headless for references and QA.

Blender -b --python tools/blender/render_ref.py -- in.glb out.png [--yaw 0,90,180,270] [--elev 10]
  [--size 768] [--action NAME --frames 1,10,20] [--bg 0.85] [--strip] [--fixed cx,cy,cz,r]

With several yaws or frames it writes one contact sheet (a row per action frame, a column per yaw).
"""
import bpy, sys, math, os, argparse
from mathutils import Vector

argv = sys.argv[sys.argv.index('--') + 1:]
p = argparse.ArgumentParser()
p.add_argument('inp'); p.add_argument('out')
p.add_argument('--yaw', default='0')
p.add_argument('--elev', type=float, default=8)
p.add_argument('--size', type=int, default=640)
p.add_argument('--action', default='')
p.add_argument('--frames', default='')
p.add_argument('--bg', type=float, default=0.85)
p.add_argument('--strip', action='store_true', help='frames left to right (one yaw per row)')
p.add_argument('--proxy-staff', action='store_true', help='hang a 1.894 m staff stand-in (orb at the muzzle) on socket_staff')
p.add_argument('--fixed', default='', help='fixed framing: cx,cy,cz,radius (world, Blender Z-up)')
a = p.parse_args(argv)

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=os.path.abspath(a.inp))
scene = bpy.context.scene
try:
    scene.render.engine = 'BLENDER_EEVEE_NEXT'
except TypeError:
    scene.render.engine = 'BLENDER_EEVEE'
scene.render.resolution_x = scene.render.resolution_y = a.size
scene.render.film_transparent = False
world = bpy.data.worlds.new('w'); scene.world = world
world.use_nodes = True
bg = next(n for n in world.node_tree.nodes if n.type == 'BACKGROUND')
bg.inputs[0].default_value = (a.bg, a.bg, a.bg, 1); bg.inputs[1].default_value = 1.0
scene.view_settings.view_transform = 'Standard'
sun = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN'))
sun.data.energy = 2.5; sun.rotation_euler = (math.radians(50), 0, math.radians(30))
scene.collection.objects.link(sun)

arm = next((o for o in scene.objects if o.type == 'ARMATURE'), None)
action = None
anim_target = arm or next((o for o in scene.objects if o.animation_data), None)
if a.action and anim_target and not arm:
    # Node-animated model (no skeleton): play the clip on the object that carries the animation.
    action = bpy.data.actions.get(a.action) or next((x for x in bpy.data.actions if x.name.startswith(a.action)), None)
    if action is None:
        print('NO ACTION', a.action, [x.name for x in bpy.data.actions]); sys.exit(2)
    for o in scene.objects:
        if o.animation_data:
            o.animation_data.action = None
            for tr in list(o.animation_data.nla_tracks):
                o.animation_data.nla_tracks.remove(tr)
    anim_target.animation_data.action = action
    if action.slots:
        anim_target.animation_data.action_slot = action.slots[0]
elif a.action and arm:
    action = bpy.data.actions.get(a.action)
    if action is None:
        cands = [x for x in bpy.data.actions if x.name.split('|')[-1] == a.action or x.name.startswith(a.action)]
        action = cands[0] if cands else None
    if action is None:
        print('NO ACTION', a.action, [x.name for x in bpy.data.actions]); sys.exit(2)
    arm.animation_data_create(); arm.animation_data.action = action
    try:
        if action.slots:
            arm.animation_data.action_slot = action.slots[0]
    except AttributeError:
        pass

def gltf_socket(path, name='socket_staff'):
    """(parent joint name, local 4x4) of a node straight from the GLB JSON (Blender's importer
    re-bases bone-parented empties, so its socket object can't be trusted)."""
    import json, struct
    from mathutils import Matrix, Quaternion
    with open(path, 'rb') as f:
        data = f.read()
    n = struct.unpack_from('<I', data, 12)[0]
    js = json.loads(data[20:20 + n])
    nodes = js['nodes']
    idx = next(i for i, nd in enumerate(nodes) if nd.get('name') == name)
    parent = next(nd['name'] for nd in nodes if idx in nd.get('children', []))
    nd = nodes[idx]
    t = nd.get('translation', [0, 0, 0]); r = nd.get('rotation', [0, 0, 0, 1]); sc = nd.get('scale', [1, 1, 1])
    m = Matrix.Translation(t) @ Quaternion((r[3], r[0], r[1], r[2])).to_matrix().to_4x4() @ Matrix.Diagonal((*sc, 1))
    return parent, m

if a.proxy_staff:
    bone_name, local = gltf_socket(os.path.abspath(a.inp))
    mat = bpy.data.materials.new('staffproxy'); mat.use_nodes = True
    next(n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED').inputs['Base Color'].default_value = (0.9, 0.85, 0.7, 1)
    orbm = bpy.data.materials.new('orbproxy'); orbm.use_nodes = True
    next(n for n in orbm.node_tree.nodes if n.type == 'BSDF_PRINCIPLED').inputs['Base Color'].default_value = (1, 0.35, 0.1, 1)
    bpy.ops.mesh.primitive_cylinder_add(radius=0.025, depth=1.894, location=(0, (0.8 - 1.098) / 2, 0), rotation=(math.pi / 2, 0, 0))
    shaft = bpy.context.active_object; shaft.data.materials.append(mat)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    bpy.ops.mesh.primitive_uv_sphere_add(radius=0.07, location=(0, 0.64, 0))
    orb = bpy.context.active_object; orb.data.materials.append(orbm)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    from mathutils import Matrix as _M
    bone = arm.data.bones[bone_name]
    for o in (shaft, orb):
        o.parent = arm
        o.parent_type = 'BONE'
        o.parent_bone = bone_name
        o.matrix_parent_inverse = _M.Identity(4)
        # Bone parenting is relative to the tail; glTF children are relative to the joint (head).
        o.matrix_basis = _M.Translation((0, -bone.length, 0)) @ local
    bpy.context.view_layer.update()
    print('PROXY', bone_name, tuple(round(v, 3) for v in orb.matrix_world.to_translation()))

def bounds():
    pts = []
    dg = bpy.context.evaluated_depsgraph_get()
    for o in scene.objects:
        # Skip the glTF importer's hidden bone-shape icosphere.
        if o.type != 'MESH' or not o.visible_get() or o.hide_render:
            continue
        oe = o.evaluated_get(dg)
        m = oe.to_mesh()
        mw = o.matrix_world
        pts += [mw @ v.co for v in m.vertices]
        oe.to_mesh_clear()
    lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    return lo, hi

cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
scene.collection.objects.link(cam); scene.camera = cam
cam.data.type = 'ORTHO'

yaws = [float(y) for y in a.yaw.split(',')]
frames = [int(f) for f in a.frames.split(',')] if a.frames else [scene.frame_current]
tiles = []
tmp = os.path.splitext(os.path.abspath(a.out))[0] + '_tile'
fixed = [float(v) for v in a.fixed.split(',')] if a.fixed else None
for fi, fr in enumerate(frames):
    scene.frame_set(fr)
    if fixed:
        c = Vector(fixed[:3]); r = fixed[3]
    else:
        lo, hi = bounds(); c = (lo + hi) / 2; r = max((hi - lo).length / 2, 0.01)
    for yi, yaw in enumerate(yaws):
        # glTF +Z forward becomes Blender -Y; yaw 0 looks at the model's front.
        t = math.radians(yaw); e = math.radians(a.elev)
        d = Vector((math.sin(t) * math.cos(e), -math.cos(t) * math.cos(e), math.sin(e)))
        cam.location = c + d * (r * 4)
        cam.rotation_euler = (-d).to_track_quat('-Z', 'Y').to_euler()
        cam.data.ortho_scale = r * 2.1
        cam.data.clip_end = r * 10
        path = f'{tmp}_{fi}_{yi}.png'
        scene.render.filepath = path
        bpy.ops.render.render(write_still=True)
        tiles.append((fi, yi, path))

if len(tiles) == 1:
    os.replace(tiles[0][2], a.out)
else:
    rows, cols = len(frames), len(yaws)
    if a.strip:
        tiles = [(yi, fi, path) for fi, yi, path in tiles]
        rows, cols = cols, rows
    W = a.size
    sheet = bpy.data.images.new('sheet', W * cols, W * rows)
    import array
    buf = array.array('f', [0.0]) * (W * cols * W * rows * 4)
    for fi, yi, path in tiles:
        img = bpy.data.images.load(path)
        px = array.array('f', [0.0]) * (W * W * 4)
        img.pixels.foreach_get(px)
        r0 = rows - 1 - fi
        for y in range(W):
            dst = ((r0 * W + y) * W * cols + yi * W) * 4
            buf[dst:dst + W * 4] = px[y * W * 4:(y + 1) * W * 4]
        bpy.data.images.remove(img); os.remove(path)
    sheet.pixels.foreach_set(buf)
    sheet.filepath_raw = a.out; sheet.file_format = 'PNG'; sheet.save()
print('WROTE', a.out)
