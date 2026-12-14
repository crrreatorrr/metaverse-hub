import { BoxGeometry, BufferGeometry, CylinderGeometry } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Collider } from '../../collider';
import { gateCollider } from '../../core/gate-collider';
import { SANDBOX_GATE } from './layout';
import { propColliders } from './prop-colliders';
import { CLUB_COLLIDERS } from './club-interior-colliders';
import { CLUB_INTERIOR_SCALE, scaleClubBounds } from './club-interior-scale';
import { BELT_PLINTH_BOX } from './arcade-layout';
import { BAR_BILLBOARD, BAR_BILLBOARD_BOXES } from './billboard-layout';
import { buildingBoxes, buildingDrums, entrancePostBoxes, placeBuildingBoxes, type BuildingKey } from './building-colliders';
import { PLAZA_PEDESTAL_SEGMENTS, PLAZA_PEDESTAL_TIERS, PORTALS } from './config';

function positionsOnly(source: BufferGeometry): BufferGeometry {
  const geo = source.index ? source.toNonIndexed() : source.clone();
  const out = new BufferGeometry();
  const position = geo.getAttribute('position');
  if (!position) throw new Error('Collider geometry is missing positions');
  out.setAttribute('position', position);
  return out;
}

function addBox(
  parts: BufferGeometry[],
  sx: number,
  sy: number,
  sz: number,
  x: number,
  y: number,
  z: number,
): void {
  const geo = new BoxGeometry(sx, sy, sz);
  geo.translate(x, y, z);
  parts.push(positionsOnly(geo));
}

/**
 * Walkable collider for Sproto Plaza. The legacy `buildCollider` stays in
 * place for the capsule sim; this one matches the 220 m plaza and the Bar.
 * `open` leaves out a building's solids (the dev sandbox gate stands inside the castle).
 */
export function buildPlazaCollider(clubScale = CLUB_INTERIOR_SCALE, open: readonly BuildingKey[] = [], sandboxGate = false): Collider {
  const parts: BufferGeometry[] = [];
  const ground = new CylinderGeometry(400, 400, 8, 24);
  ground.translate(0, -4, 0);
  parts.push(positionsOnly(ground));

  // Keep the primary tree's original triangle layout: changing its ordering changes how the
  // capsule settles between the Bar stools. The secondary tree also covers the visible bevels.
  const tierSurfaces: BufferGeometry[] = [];
  let y = 0;
  for (const [rt, rb, h] of PLAZA_PEDESTAL_TIERS) {
    const drum = new CylinderGeometry(rb, rb, h, 12).translate(0, y + h / 2, 0);
    parts.push(positionsOnly(drum));
    const bevel = new CylinderGeometry(rt, rb, h, PLAZA_PEDESTAL_SEGMENTS).translate(0, y + h / 2, 0);
    tierSurfaces.push(positionsOnly(bevel));
    y += h;
  }

  // HPOS10I Club interior (club-interior.glb), mounted standalone at y = -300 like before.
  // Keep in sync with buildClubInterior(): same boxes, same mount. The neon sign box sits inside the back bar, so it is skipped here.
  const floorY = -300;
  for (const source of [...CLUB_COLLIDERS, BELT_PLINTH_BOX]) {
    const box = scaleClubBounds(source, clubScale);
    addBox(
      parts,
      box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2],
      (box.min[0] + box.max[0]) / 2, floorY + (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2,
    );
  }

  for (const box of BAR_BILLBOARD_BOXES) {
    const geo = new BoxGeometry(box.sx, box.sy, box.sz);
    geo.rotateX(box.rotX);
    geo.translate(box.x, box.y, box.z);
    geo.scale(BAR_BILLBOARD.scale, BAR_BILLBOARD.scale, BAR_BILLBOARD.scale);
    geo.rotateY(BAR_BILLBOARD.yaw);
    geo.translate(BAR_BILLBOARD.x, 0, BAR_BILLBOARD.z);
    parts.push(positionsOnly(geo));
  }

  const segments = 18;
  const radius = 320;
  for (let i = 0; i < segments; i += 1) {
    const angle = (i / segments) * Math.PI * 2;
    const arc = (Math.PI * 2 * radius) / segments;
    const geo = new BoxGeometry(arc + 2, 14, 6);
    geo.rotateY(-angle);
    geo.translate(Math.sin(angle) * radius, 7, -Math.cos(angle) * radius);
    parts.push(positionsOnly(geo));
  }

  // The five buildings and the posts of each entrance (building-colliders.ts), in their own tree:
  // see Collider.solids.
  const solidParts: BufferGeometry[] = tierSurfaces;
  for (const box of [...buildingBoxes(open), ...entrancePostBoxes(PORTALS), ...placeBuildingBoxes(PORTALS)]) {
    const geo = new BoxGeometry(box.sx, box.sy, box.sz);
    geo.rotateY(box.rotY);
    geo.translate(box.x, box.y, box.z);
    solidParts.push(positionsOnly(geo));
  }
  for (const drum of buildingDrums(open)) {
    const geo = new CylinderGeometry(drum.radius, drum.radius, drum.height, 12);
    geo.translate(drum.x, drum.height / 2, drum.z);
    solidParts.push(positionsOnly(geo));
  }
  for (const prop of propColliders(open)) solidParts.push(positionsOnly(prop));
  if (sandboxGate) solidParts.push(positionsOnly(gateCollider(SANDBOX_GATE.x, SANDBOX_GATE.z)));
  const solids = mergeGeometries(solidParts, false);

  const geometry = mergeGeometries(parts, false);
  if (!geometry || !solids) throw new Error('Failed to merge the plaza collider');
  return { bvh: new MeshBVH(geometry), geometry, solids: new MeshBVH(solids) };
}
