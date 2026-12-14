"""Turn a Tripo GLB into a plaza world piece (headless Blender), LOD0 + LOD1, full PBR kept.

Blender -b --python tools/blender/world_piece.py -- RAW.glb OUT_DIR NAME --lod0 8000 --lod1 2000
  [--yaw -90] [--height 2.0] [--tex0 1024] [--tex1 512] [--min-part 0] [--split-z 0]

One mesh, one material (Tripo's base colour + ORM + normal). Turned by --yaw about the vertical
so its front faces glTF +Z (Tripo H3.1 faces +X: -90), origin at the centre of the base, scaled to
--height metres (the plaza's part() also normalises height). LOD0 keeps the normal map; LOD1 has no
normal map and smaller maps. Writes OUT_DIR/NAME.glb and OUT_DIR/NAME-lod1.glb (uncompressed: run
gltf-transform meshopt + webp/ktx2 afterwards).

--split-z H --split-names top,base: split the mesh into two nodes, NAME_top (faces whose centre is
above H metres) and NAME_base (the rest), same origin and material, so code can move one of them
(a trophy on a plinth, say).
"""
import bpy, bmesh, sys, os, math, argparse
from mathutils import Vector, Matrix

argv = sys.argv[sys.argv.index('--') + 1:]
p = argparse.ArgumentParser()
p.add_argument('raw'); p.add_argument('out'); p.add_argument('name')
p.add_argument('--lod0', type=int, required=True)
p.add_argument('--lod1', type=int, required=True)
p.add_argument('--yaw', type=float, default=-90)
p.add_argument('--height', type=float, default=1.0)
p.add_argument('--tex0', type=int, default=1024)
p.add_argument('--tex1', type=int, default=512)
p.add_argument('--min-part', type=float, default=0.0)
p.add_argument('--split-z', type=float, default=0.0)
p.add_argument('--split-names', default='top,base')
a = p.parse_args(argv)

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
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
ob = bpy.context.view_layer.objects.active
for o in list(scene.objects):
    if o != ob:
        bpy.data.objects.remove(o)
ob.matrix_world = Matrix.Rotation(math.radians(a.yaw), 4, 'Z') @ ob.matrix_world
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)


def tris(o):
    return sum(len(poly.vertices) - 2 for poly in o.data.polygons)


bm = bmesh.new(); bm.from_mesh(ob.data)
bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
if a.min_part > 0:
    bm.verts.ensure_lookup_table()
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
    drop = [v for isl in islands if len(isl) < a.min_part * len(bm.verts) for v in isl]
    bmesh.ops.delete(bm, geom=drop, context='VERTS')
    print('islands', len(islands), 'dropped verts', len(drop))
bm.to_mesh(ob.data); bm.free()

t0 = tris(ob)
if t0 > a.lod0:
    d = ob.modifiers.new('dec', 'DECIMATE'); d.ratio = a.lod0 / t0; d.use_collapse_triangulate = True
    bpy.ops.object.modifier_apply(modifier='dec')
vs = [v.co for v in ob.data.vertices]
lo = Vector([min(v[i] for v in vs) for i in range(3)]); hi = Vector([max(v[i] for v in vs) for i in range(3)])
k = a.height / (hi.z - lo.z)
ob.data.transform(Matrix.Scale(k, 4) @ Matrix.Translation(-Vector(((lo.x + hi.x) / 2, (lo.y + hi.y) / 2, lo.z))))
ob.name = ob.data.name = a.name
mat = ob.data.materials[0]
mat.name = a.name + '_mat'
for i in range(len(ob.material_slots) - 1, 0, -1):
    ob.active_material_index = i
    bpy.ops.object.material_slot_remove()
size = (hi - lo) * k
print('PIECE', a.name, 'tris', t0, '->', tris(ob), 'size_xyz_m', [round(size.x, 3), round(size.y, 3), round(size.z, 3)])

parts = [ob]
if a.split_z > 0:
    top_name, base_name = (a.name + '_' + x for x in a.split_names.split(','))
    bpy.context.view_layer.objects.active = ob
    bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='DESELECT'); bpy.ops.object.mode_set(mode='OBJECT')
    for poly in ob.data.polygons:
        poly.select = poly.center.z > a.split_z
    bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.separate(type='SELECTED'); bpy.ops.object.mode_set(mode='OBJECT')
    top = next(o for o in scene.objects if o != ob and o.type == 'MESH')
    top.name = top.data.name = top_name
    ob.name = ob.data.name = base_name
    parts = [top, ob]
    print('SPLIT', top_name, tris(top), base_name, tris(ob))

imgs = {n.image.name: n for n in mat.node_tree.nodes if n.type == 'TEX_IMAGE' and n.image}


def set_images(sz):
    for node in imgs.values():
        if node.image.size[0] > sz:
            node.image.scale(sz, sz)


def export(path):
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', export_yup=True, export_animations=False,
                              export_image_format='AUTO', export_jpeg_quality=88, use_selection=False,
                              export_extras=False, export_cameras=False, export_lights=False)
    print('WROTE', path, os.path.getsize(path))


os.makedirs(a.out, exist_ok=True)
set_images(a.tex0)
export(os.path.join(a.out, a.name + '.glb'))
total = sum(tris(o) for o in parts)
for o in parts:
    if total > a.lod1:
        bpy.context.view_layer.objects.active = o
        d = o.modifiers.new('dec1', 'DECIMATE'); d.ratio = a.lod1 / total; d.use_collapse_triangulate = True
        bpy.ops.object.modifier_apply(modifier='dec1')
for name, node in list(imgs.items()):
    if 'Normal' in name:
        for x in [x for x in mat.node_tree.nodes if x.type == 'NORMAL_MAP']:
            mat.node_tree.nodes.remove(x)
        mat.node_tree.nodes.remove(node); del imgs[name]
set_images(a.tex1)
print('LOD1 tris', sum(tris(o) for o in parts))
export(os.path.join(a.out, a.name + '-lod1.glb'))
