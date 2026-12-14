"""Turn a Tripo GLB into a game-ready static prop (headless Blender).

Blender -b --python tools/blender/process_static.py -- in.glb out.glb --height 5.5 --tris 4000
  [--yaw 0] [--rough 0.85] [--metal 0] [--name pillar] [--keep-normal] [--fitw 1.9] [--box 2.9,1.9,0.05]

One mesh, one material (base colour, plus the normal map with --keep-normal), turned by --yaw
degrees about the up axis so the front faces glTF +Z, decimated to --tris, origin at the centre of
the base, fitted to --height metres. Run gltf-transform afterwards for meshopt + WebP.
"""
import bpy, bmesh, sys, os, math, argparse, json
from mathutils import Vector, Matrix

argv = sys.argv[sys.argv.index('--') + 1:]
p = argparse.ArgumentParser()
p.add_argument('inp'); p.add_argument('out')
p.add_argument('--height', type=float, required=True)
p.add_argument('--tris', type=int, required=True)
p.add_argument('--yaw', type=float, default=0.0)
p.add_argument('--rough', type=float, default=0.85)
p.add_argument('--metal', type=float, default=0.0)
p.add_argument('--name', default='prop')
p.add_argument('--keep-normal', action='store_true')
p.add_argument('--squash', type=float, default=1.0, help='scale the up axis by this before fitting (1 = none)')
p.add_argument('--fitw', type=float, default=0.0, help='also cap the widest horizontal side at this many metres')
p.add_argument('--box', default='', help='W,D,H: stretch to exactly this size (flat props such as rugs)')
p.add_argument('--min-part', type=float, default=0.0, help='drop islands below this share of the vertices')
a = p.parse_args(argv)

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=os.path.abspath(a.inp))
meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH']
for o in bpy.context.scene.objects:
    o.select_set(o in meshes)
bpy.context.view_layer.objects.active = meshes[0]
if len(meshes) > 1:
    bpy.ops.object.join()
ob = bpy.context.view_layer.objects.active
# Unparent, keeping the world transform, then bake it into the vertices.
mw = ob.matrix_world.copy()
ob.parent = None
ob.matrix_world = mw
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
for o in list(bpy.context.scene.objects):
    if o != ob:
        bpy.data.objects.remove(o, do_unlink=True)

# Drop stray islands smaller than --min-part of the vertex count (floating specks).
if a.min_part > 0:
    bm = bmesh.new(); bm.from_mesh(ob.data)
    # Tripo splits vertices at UV seams; weld them (UVs live on loops) so islands are real parts.
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bm.verts.ensure_lookup_table(); bm.verts.index_update()
    seen, islands = set(), []
    for v in bm.verts:
        if v.index in seen:
            continue
        stack, isl = [v], []
        seen.add(v.index)
        while stack:
            x = stack.pop(); isl.append(x)
            for e in x.link_edges:
                y = e.other_vert(x)
                if y.index not in seen:
                    seen.add(y.index); stack.append(y)
        islands.append(isl)
    total = len(bm.verts)
    drop = [v for isl in islands if len(isl) < a.min_part * total for v in isl]
    bmesh.ops.delete(bm, geom=drop, context='VERTS')
    bm.to_mesh(ob.data); bm.free()
    print('ISLANDS', len(islands), 'dropped verts', len(drop))

# Yaw about Blender's Z (glTF up).
if a.yaw:
    ob.data.transform(Matrix.Rotation(math.radians(a.yaw), 4, 'Z'))
if a.squash != 1.0:
    ob.data.transform(Matrix.Diagonal((1, 1, a.squash, 1)))

def tri_count(o):
    return sum(len(p.vertices) - 2 for p in o.data.polygons)

before = tri_count(ob)
if before > a.tris:
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.mesh.quads_convert_to_tris()
    bpy.ops.object.mode_set(mode='OBJECT')
    m = ob.modifiers.new('dec', 'DECIMATE')
    m.ratio = (a.tris * 0.98) / tri_count(ob)
    bpy.ops.object.modifier_apply(modifier='dec')
after = tri_count(ob)

# Origin at the base centre, fitted height.
vs = [v.co for v in ob.data.vertices]
lo = Vector((min(v.x for v in vs), min(v.y for v in vs), min(v.z for v in vs)))
hi = Vector((max(v.x for v in vs), max(v.y for v in vs), max(v.z for v in vs)))
k = a.height / (hi.z - lo.z)
if a.box:
    bw, bd, bh = (float(x) for x in a.box.split(','))
    ob.data.transform(Matrix.Diagonal((bw / (hi.x - lo.x), bd / (hi.y - lo.y), bh / (hi.z - lo.z), 1)))
    vs = [v.co for v in ob.data.vertices]
    lo = Vector((min(v.x for v in vs), min(v.y for v in vs), min(v.z for v in vs)))
    hi = Vector((max(v.x for v in vs), max(v.y for v in vs), max(v.z for v in vs)))
    k = 1.0
if a.fitw > 0 and not a.box:
    k = min(k, a.fitw / max(hi.x - lo.x, hi.y - lo.y))
ob.data.transform(Matrix.Diagonal((k, k, k, 1)) @ Matrix.Translation(-Vector(((lo.x + hi.x) / 2, (lo.y + hi.y) / 2, lo.z))))
ob.name = ob.data.name = a.name

# One material: base colour (+ normal), factors for the rest.
mats = [s.material for s in ob.material_slots if s.material]
mat = mats[0]
for i in range(len(ob.material_slots) - 1, 0, -1):
    ob.active_material_index = i
    bpy.ops.object.material_slot_remove()
for poly in ob.data.polygons:
    poly.material_index = 0
mat.name = a.name
nt = mat.node_tree
bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
for inp_name in ('Metallic', 'Roughness'):
    for l in list(bsdf.inputs[inp_name].links):
        nt.links.remove(l)
bsdf.inputs['Metallic'].default_value = a.metal
bsdf.inputs['Roughness'].default_value = a.rough
if not a.keep_normal:
    for l in list(bsdf.inputs['Normal'].links):
        nt.links.remove(l)
for n in list(nt.nodes):
    if n.type == 'TEX_IMAGE' and not n.outputs['Color'].links and not n.outputs['Alpha'].links:
        nt.nodes.remove(n)
for n in list(nt.nodes):
    if n.type == 'NORMAL_MAP' and not n.outputs[0].links:
        nt.nodes.remove(n)

vs = [v.co for v in ob.data.vertices]
lo = Vector((min(v.x for v in vs), min(v.y for v in vs), min(v.z for v in vs)))
hi = Vector((max(v.x for v in vs), max(v.y for v in vs), max(v.z for v in vs)))
bpy.ops.export_scene.gltf(filepath=os.path.abspath(a.out), export_format='GLB', use_selection=False,
                          export_yup=True, export_apply=True, export_materials='EXPORT', export_animations=False)
print('STATIC', json.dumps({'tris_before': before, 'tris': after, 'materials': len(ob.material_slots),
      'size_xyz_m': [round(hi.x - lo.x, 3), round(hi.y - lo.y, 3), round(hi.z - lo.z, 3)]}))
