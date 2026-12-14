"""Give a processed static prop a small looping idle clip (headless Blender).

Blender -b --python tools/blender/prop_idle.py -- in.glb out.glb --kind sway [--from 0.45]
  [--amp 2] [--period 4] [--split 0.5]

The prop must be one mesh standing on y = 0 (tools/blender/process_static.py makes that). The
moving part is the faces whose centres pass the region test (`--from`: share of the height the
part starts at; `--split`: share of the width the part starts at, for flags), split off and
parented to an empty named `idle_pivot`. Kinds:

  sway    part tilts gently about its base (tree canopies)          --amp degrees
  flag    part swings about a vertical axis at --split (flags)     --amp degrees
  hover   part bobs and turns slowly (crystal balls)                --amp metres
  bubble  part swells and settles (a cauldron's brew)              --amp share of size
  wobble  part rocks side to side about its base (an egg)           --amp degrees
  spin    part turns about the up axis, one turn per period         (--from 0 = whole prop)
  pan     part turns left and right about the up axis (a camera)    --amp degrees
  rock    whole prop rolls and bobs (boats)                         --amp degrees
  hum     whole prop trembles a few millimetres (a busy server rack) --amp metres
  rattle  whole prop is still, then shakes for half a second (an overheating rack)

The clip is called `idle`, loops seamlessly over --period seconds, and is the only animation in
the file. The game plays it from a random point on every copy (src/render/idle.ts).
"""
import argparse
import math
import os
import random
import sys

import bmesh
import bpy
from mathutils import Vector

argv = sys.argv[sys.argv.index('--') + 1:]
p = argparse.ArgumentParser()
p.add_argument('inp')
p.add_argument('out')
p.add_argument('--kind', required=True,
               choices=['sway', 'flag', 'hover', 'bubble', 'wobble', 'spin', 'pan', 'rock', 'hum', 'rattle'])
p.add_argument('--from', dest='zfrom', type=float, default=0.0)
p.add_argument('--split', type=float, default=0.5)
p.add_argument('--amp', type=float, default=None)
p.add_argument('--period', type=float, default=None)
a = p.parse_args(argv)

DEFAULTS = {  # amp, period (s)
    'sway': (2.0, 4.0), 'flag': (14.0, 2.0), 'hover': (0.03, 6.0), 'bubble': (0.04, 1.2),
    'wobble': (5.0, 2.4), 'spin': (0.0, 12.0), 'pan': (14.0, 7.0), 'rock': (3.0, 4.0),
    'hum': (0.003, 0.8), 'rattle': (2.5, 4.0),
}
amp = a.amp if a.amp is not None else DEFAULTS[a.kind][0]
period = a.period if a.period is not None else DEFAULTS[a.kind][1]
FPS = 24

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.fps = FPS
bpy.ops.import_scene.gltf(filepath=os.path.abspath(a.inp))
meshes = [o for o in scene.objects if o.type == 'MESH']
assert len(meshes) == 1, f'expected one mesh, found {len(meshes)}'
body = meshes[0]

vs = [body.matrix_world @ v.co for v in body.data.vertices]
lo = Vector((min(v.x for v in vs), min(v.y for v in vs), min(v.z for v in vs)))
hi = Vector((max(v.x for v in vs), max(v.y for v in vs), max(v.z for v in vs)))
size = hi - lo
centre = (lo + hi) / 2
WHOLE = a.kind in ('rock', 'hum', 'rattle') or (a.kind == 'spin' and a.zfrom <= 0)


# Flags: the pole is whatever stands between 35 % and 50 % of the height; the flag is every
# face wholly to the right of it.
pole_right = lo.x + a.split * size.x
if a.kind == 'flag':
    col = [v.x for v in vs if lo.z + 0.35 * size.z < v.z < lo.z + 0.5 * size.z]
    pole_right = max(col) + 0.01 * size.x


def in_part(f) -> bool:
    ws = [body.matrix_world @ v.co for v in f.verts]
    if min(w.z for w in ws) < lo.z + a.zfrom * size.z:
        return False
    if a.kind == 'flag' and (min(w.x for w in ws) < pole_right or max(w.z for w in ws) > hi.z - 0.085 * size.z):
        return False  # the pole, and the finial on top of it
    return True


if WHOLE:
    part = body
else:
    bm = bmesh.new()
    bm.from_mesh(body.data)
    picked = [f for f in bm.faces if in_part(f)]
    assert picked and len(picked) < len(bm.faces), f'region holds {len(picked)} of {len(bm.faces)} faces'
    for f in bm.faces:
        f.select_set(f in picked)
    bm.to_mesh(body.data)
    bm.free()
    bpy.context.view_layer.objects.active = body
    for o in scene.objects:
        o.select_set(o == body)
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.separate(type='SELECTED')
    bpy.ops.object.mode_set(mode='OBJECT')
    part = next(o for o in scene.objects if o.type == 'MESH' and o != body)
    part.name = part.data.name = body.name + '_part'

# The pivot: base centre of the part (flags: the pole edge; whole-prop motions: the footprint).
pvs = [part.matrix_world @ v.co for v in part.data.vertices]
plo = Vector((min(v.x for v in pvs), min(v.y for v in pvs), min(v.z for v in pvs)))
phi = Vector((max(v.x for v in pvs), max(v.y for v in pvs), max(v.z for v in pvs)))
pivot_at = Vector(((plo.x + phi.x) / 2, (plo.y + phi.y) / 2, plo.z))
if a.kind == 'flag':
    pivot_at.x = pole_right
if a.kind in ('hover', 'bubble'):
    pivot_at.z = (plo.z + phi.z) / 2 if a.kind == 'hover' else plo.z
if WHOLE:
    pivot_at = Vector((centre.x, centre.y, lo.z))

pivot = bpy.data.objects.new('idle_pivot', None)
scene.collection.objects.link(pivot)
pivot.location = pivot_at
bpy.context.view_layer.update()
mw = part.matrix_world.copy()
part.parent = pivot
part.matrix_parent_inverse = pivot.matrix_world.inverted()
part.matrix_world = mw

frames = max(8, round(period * FPS))
rng = random.Random(7)
jitter = [(rng.uniform(-1, 1), rng.uniform(-1, 1), rng.uniform(-1, 1)) for _ in range(frames)]
jitter[-1] = jitter[0] = (0.0, 0.0, 0.0)
base = pivot.location.copy()
deg = math.radians


def pose(i: int) -> None:
    t = i / frames
    w = 2 * math.pi * t
    loc, rot, scl = base.copy(), [0.0, 0.0, 0.0], [1.0, 1.0, 1.0]
    k = a.kind
    if k == 'sway':
        rot[0] = deg(amp) * math.sin(w)
        rot[1] = deg(amp * 0.7) * math.sin(w + math.pi / 2)
    elif k == 'flag':
        rot[2] = deg(amp) * math.sin(w) + deg(amp * 0.3) * math.sin(2 * w)
    elif k == 'hover':
        loc.z += amp * math.sin(2 * w)
        rot[2] = w
    elif k == 'bubble':
        s = amp * math.sin(w)
        scl = [1 + s, 1 - s * 0.6, 1 + s * 0.8]
    elif k == 'wobble':
        rot[1] = deg(amp) * math.sin(w)
        rot[0] = deg(amp * 0.4) * math.sin(2 * w)
    elif k == 'spin':
        rot[2] = w
    elif k == 'pan':
        rot[2] = deg(amp) * math.sin(w)
    elif k == 'rock':
        rot[0] = deg(amp) * math.sin(w)
        rot[1] = deg(amp * 0.4) * math.sin(w + 1.0)
        loc.z += 0.01 * math.sin(2 * w)
    elif k == 'hum':
        jx, jy, _ = jitter[i % frames]
        loc.x += amp * jx
        loc.y += amp * jy
    elif k == 'rattle':
        shaking = t >= 0.85 and i % frames != 0
        if shaking:
            jx, jy, jz = jitter[i % frames]
            rot[0] = deg(amp) * jx
            rot[1] = deg(amp) * jy
            loc.z += 0.004 * abs(jz)
    pivot.location = loc
    pivot.rotation_euler = rot
    pivot.scale = scl


step = 1 if a.kind in ('hum', 'rattle') else 2
keys = list(range(0, frames, step)) + [frames]
for i in keys:
    pose(i)
    for path in ('location', 'rotation_euler', 'scale'):
        pivot.keyframe_insert(data_path=path, frame=i + 1)
pivot.animation_data.action.name = 'idle'
scene.frame_start, scene.frame_end = 1, frames + 1

# Linear keys sampled from the curve: the loop's last key equals its first.
for fc in getattr(pivot.animation_data.action, 'fcurves', []):
    for kp in fc.keyframe_points:
        kp.interpolation = 'LINEAR'

bpy.ops.export_scene.gltf(filepath=os.path.abspath(a.out), export_format='GLB', export_yup=True,
                          export_apply=True, export_animations=True, export_animation_mode='ACTIONS',
                          export_force_sampling=True, export_frame_range=True)
print('IDLE', a.kind, 'frames', frames, 'period_s', period, 'part_tris',
      sum(len(f.vertices) - 2 for f in part.data.polygons), 'pivot', [round(x, 3) for x in pivot_at])
