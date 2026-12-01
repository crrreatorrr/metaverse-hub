import { BoxGeometry, BufferGeometry, CylinderGeometry, Float32BufferAttribute, Quaternion, Vector3 } from 'three';
import type { InstanceTransform } from '../../v2/instance-transform';
import { BUILDING_SOLIDS, buildingPoint, type BuildingKey } from './building-colliders';
import { CLUB_PALMS, CLUB_TABLES, hillPalms, kennelBones, PLAZA_BENCHES, PLAZA_PALMS } from './prop-layout';
import hulls from './prop-collision.json';

/** Blender-decimated prop surfaces, in the same centred, unit-height space as part() and instanced(). */
function hull(name: keyof typeof hulls): BufferGeometry {
  const data = hulls[name];
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(data.positions, 3));
  geo.setIndex(data.indices);
  return geo;
}

/** Follow the trunk's lean. The foliage begins above the trunk and stays permeable. */
function trunk(base: Vector3, crown: Vector3, bottomRadius: number, topRadius: number): BufferGeometry {
  const axis = crown.clone().sub(base);
  const geo = new CylinderGeometry(topRadius, bottomRadius, axis.length(), 10);
  geo.applyQuaternion(new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), axis.normalize()));
  const centre = base.clone().lerp(crown, 0.5);
  return geo.translate(centre.x, centre.y, centre.z);
}

export function propColliders(open: readonly BuildingKey[]): BufferGeometry[] {
  const parts: BufferGeometry[] = [];
  function place(shape: BufferGeometry, transforms: readonly InstanceTransform[], height: number, key?: BuildingKey): void {
    if (key && open.includes(key)) return;
    for (const { p, r = 0, s = 1 } of transforms) {
      const size = height * s;
      const geo = shape.clone().scale(size, size, size).rotateY(r).translate(...p);
      if (key) {
        const b = BUILDING_SOLIDS[key];
        const world = buildingPoint(key, 0, 0);
        geo.scale(b.scale, b.scale, b.scale).rotateY(world.yaw).translate(world.x, 0, world.z);
      }
      parts.push(geo);
    }
  }
  // The body capsule fits neither under a seat nor between its slats.
  place(new BoxGeometry(0.66, 0.5, 1.94).translate(0.04, 0.25, 0), PLAZA_BENCHES, 1);
  place(new BoxGeometry(0.09, 0.68, 1.94).rotateZ(0.23).translate(-0.30, 0.76, 0), PLAZA_BENCHES, 1);
  const beachTrunk = trunk(new Vector3(0.02, 0, 0.094), new Vector3(0, 0.57, 0.016), 0.041, 0.025);
  place(beachTrunk, PLAZA_PALMS, 20);
  place(beachTrunk, CLUB_PALMS, 26, 'club');
  // Footprints of the loaded 34 m G1 terrain and 50 m K1 house, after their -90° yaw.
  const hillTrunk = trunk(new Vector3(0.09, 0, 0.12), new Vector3(0.06, 0.56, 0.09), 0.052, 0.033);
  place(hillTrunk, hillPalms(41.8234, 48.1410), 16, 'hills');
  // Beneath the tabletop the aisle stays open. The two seats have less than standing clearance.
  for (const side of [-1, 1]) {
    place(new BoxGeometry(2.56, 0.56, 0.48).translate(0, 0.28, side * 0.95), CLUB_TABLES, 3.2, 'club');
    place(new BoxGeometry(0.22, 0.89, 0.23).translate(side * 1.12, 0.445, 0.02), CLUB_TABLES, 3.2, 'club');
  }
  place(new BoxGeometry(2.81, 0.14, 1.1).translate(0, 0.93, 0.015), CLUB_TABLES, 3.2, 'club');
  place(hull('bone'), kennelBones(53.0296, 48.4917), 3.4, 'kennel');
  place(hull('monument'), [{ p: [0, 3.9, 0], r: -Math.PI / 2 }], 30);
  place(new BoxGeometry(0.36, 4.2, 0.36), [
    { p: [-19.6, 2.1, 22] }, { p: [-14.4, 2.1, 22] },
  ], 1, 'club');
  return parts;
}
