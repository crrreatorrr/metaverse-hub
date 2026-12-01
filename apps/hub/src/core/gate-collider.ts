import { BufferGeometry, Float32BufferAttribute } from 'three';
import shape from './portal-collision.json';

export const REALM_GATE_HEIGHT = 5;
export const SANDBOX_RETURN_GATE = { x: 0, z: -20 } as const;

/** Blender-decimated arch. Its opening and the swirling travel trigger remain walkable. */
export function gateCollider(x: number, z: number): BufferGeometry {
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(shape.positions, 3));
  geo.setIndex(shape.indices);
  return geo.scale(REALM_GATE_HEIGHT, REALM_GATE_HEIGHT, REALM_GATE_HEIGHT).rotateY(-Math.PI / 2).translate(x, 0, z);
}
