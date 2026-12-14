"""Pack the eight Relic gems into one GLB (headless Blender).

Blender -b --python tools/blender/relic_gems.py -- RAW_DIR OUT.glb [--tris 300] [--size 0.28] [--tex 128] [--yaw -90]

RAW_DIR holds gem_hpos.glb ... gem_scale.glb (Tripo output). Each becomes one mesh node named after its
file (gem_hpos, ...), welded, decimated to --tris, centred on its bounding box and scaled so its
largest side is --size metres, with one material (<name>_mat) that keeps only the base colour map,
resized to --tex. The nodes sit side by side 0.5 m apart along X; code reads each node's geometry and
material, not its place.
"""
import bpy, bmesh, sys, os, math, argparse
from mathutils import Matrix, Vector

argv = sys.argv[sys.argv.index('--') + 1:]
p = argparse.ArgumentParser()
p.add_argument('raw_dir'); p.add_argument('out')
p.add_argument('--tris', type=int, default=300)
p.add_argument('--size', type=float, default=0.28)
p.add_argument('--tex', type=int, default=128)
p.add_argument('--yaw', type=float, default=-90)
a = p.parse_args(argv)
GEMS = ['gem_hpos', 'gem_pb', 'gem_nobu', 'gem_duel', 'gem_fighter', 'gem_coin', 'gem_anchor', 'gem_scale']

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene


def tris(o):
    return sum(len(poly.vertices) - 2 for poly in o.data.polygons)


for i, name in enumerate(GEMS):
    before = set(scene.objects)
    bpy.ops.import_scene.gltf(filepath=os.path.join(a.raw_dir, name + '.glb'))
    new = [o for o in scene.objects if o not in before]
    meshes = [o for o in new if o.type == 'MESH']
    for o in meshes:
        mw = o.matrix_world.copy(); o.parent = None; o.matrix_world = mw
    bpy.ops.object.select_all(action='DESELECT')
    for o in meshes:
        o.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    if len(meshes) > 1:
        bpy.ops.object.join()
    ob = bpy.context.view_layer.objects.active
    for o in new:
        if o != ob and o.name in bpy.data.objects:
            bpy.data.objects.remove(o)
    ob.matrix_world = Matrix.Rotation(math.radians(a.yaw), 4, 'Z') @ ob.matrix_world
    bpy.ops.object.select_all(action='DESELECT'); ob.select_set(True)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    bm = bmesh.new(); bm.from_mesh(ob.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-4)
    bm.to_mesh(ob.data); bm.free()
    t0 = tris(ob)
    # Very dense meshes collapse badly in one step; go down in stages.
    for _ in range(8):
        if tris(ob) <= a.tris:
            break
        d = ob.modifiers.new('dec', 'DECIMATE'); d.ratio = max(a.tris / tris(ob), 0.1); d.use_collapse_triangulate = True
        bpy.ops.object.modifier_apply(modifier='dec')
    vs = [v.co for v in ob.data.vertices]
    lo = Vector([min(v[k] for v in vs) for k in range(3)]); hi = Vector([max(v[k] for v in vs) for k in range(3)])
    k = a.size / max(hi - lo)
    ob.data.transform(Matrix.Scale(k, 4) @ Matrix.Translation(-(lo + hi) / 2))
    ob.location = (i * 0.5, 0, 0)
    ob.name = ob.data.name = name
    mat = ob.data.materials[0]
    for s in range(len(ob.material_slots) - 1, 0, -1):
        ob.active_material_index = s
        bpy.ops.object.material_slot_remove()
    mat.name = name + '_mat'
    nt = mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    for n in [n for n in nt.nodes if n.type in ('TEX_IMAGE', 'NORMAL_MAP', 'SEPARATE_COLOR', 'SEPRGB')]:
        is_base = n.type == 'TEX_IMAGE' and any(l.to_socket == bsdf.inputs['Base Color'] for l in n.outputs[0].links)
        if not is_base:
            nt.nodes.remove(n)
        else:
            n.image.name = name + '_color'
            if n.image.size[0] > a.tex:
                n.image.scale(a.tex, a.tex)
    bsdf.inputs['Metallic'].default_value = 0.25
    bsdf.inputs['Roughness'].default_value = 0.3
    print('GEM', name, 'tris', t0, '->', tris(ob), 'size', [round(x * k, 3) for x in (hi - lo)])

bpy.ops.export_scene.gltf(filepath=os.path.abspath(a.out), export_format='GLB', export_yup=True, export_animations=False,
                          export_image_format='JPEG', export_jpeg_quality=85, export_cameras=False, export_lights=False)
print('WROTE', a.out, os.path.getsize(a.out))
