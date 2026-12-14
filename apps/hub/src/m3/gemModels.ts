import { BufferAttribute, type BufferGeometry, Color, type Mesh, type MeshStandardMaterial } from 'three';
import { WORLD_ROOT, loadGLTF } from '../v2/core';
import { RELIC_GEMS } from './types';
import type { GemName, OrbitGems } from './orbitGems';

/** One GLB, eight nodes named after `RELIC_GEMS[].gem`, about 0.28 m across. */
export const RELIC_GEMS_URL = `${WORLD_ROOT}v2/web/relic_gems.glb`;

/**
 * The node's geometry with the node's own transform baked in and centred on the origin. Meshopt
 * quantization keeps positions as integers and puts their scale and offset on the node, so the raw
 * geometry alone is the wrong size.
 */
function bakedGeometry(node: Mesh): BufferGeometry {
  const geometry = node.geometry.clone();
  const source = geometry.getAttribute('position');
  const positions = new Float32Array(source.count * 3);
  for (let i = 0; i < source.count; i += 1) {
    positions[i * 3] = source.getX(i);
    positions[i * 3 + 1] = source.getY(i);
    positions[i * 3 + 2] = source.getZ(i);
  }
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  node.updateWorldMatrix(true, false);
  geometry.applyMatrix4(node.matrixWorld);
  geometry.center();
  return geometry;
}

/** Load the gem meshes and hand them to the orbit. A failed load keeps the octahedron stand-in. */
export async function loadGemModels(gems: OrbitGems): Promise<void> {
  const gltf = await loadGLTF(RELIC_GEMS_URL);
  const models: Partial<Record<GemName, { geometry: BufferGeometry; material: MeshStandardMaterial }>> = {};
  for (const spec of RELIC_GEMS) {
    const node = gltf.scene.getObjectByName(spec.gem) as Mesh | undefined;
    if (!node?.isMesh) continue;
    const material = (node.material as MeshStandardMaterial).clone();
    // Lit by its own colour so a gem reads against the night plaza, tinted toward its Relic colour.
    material.emissive = new Color(spec.color);
    material.emissiveMap = material.map;
    material.emissiveIntensity = 0.55;
    models[spec.gem] = { geometry: bakedGeometry(node), material };
  }
  gems.setGemModels(models);
}
