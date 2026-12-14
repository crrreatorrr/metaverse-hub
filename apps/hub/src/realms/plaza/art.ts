import { AnimationMixer, type Group, type Mesh, type MeshStandardMaterial, type Object3D, Vector3 } from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { AVATAR_HEIGHT, type PortalConfig } from '../../config';
import { WORLD_ROOT, fixMaterials, loadGLTF, part } from '../../v2/core';
import { fitToBox } from '../../v2/fit';
import { PLACE_BUILDINGS, placeBuildingPose } from './building-colliders';
import { PATRON_HEIGHT, PATRON_MODEL, type PatronBuild, type PatronId } from './patrons';
import type { SagaDoorBuild, SagaDoorId } from './saga-doors';

/**
 * GLB art for the plaza's stand-ins: patrons, saga doors, the Bar's leaderboard bezel, the Hall of
 * Champions door and the Sproutvale and Paddock buildings. The logic modules keep their primitives
 * (and their tests need no loader); this file loads the models, fits them to the primitives and
 * hides those. A model that fails to load leaves the primitive in place.
 */

const WEB = `${WORLD_ROOT}v2/web/`;

function warn(what: string): (error: unknown) => void {
  return (error) => console.warn(`[art] ${what} did not load; the stand-in stays`, error);
}

/**
 * Load each patron's model into its node, scaled to `PATRON_HEIGHT` x the player's height, divided
 * by `parentScale` (the Bar interior is scaled up), and loop its `idle` clip from a random point.
 */
export function dressPatrons(build: PatronBuild, ids: readonly PatronId[], opts: { lod: 'lod0' | 'lod1'; parentScale?: number }): void {
  for (const id of ids) {
    const node = build.node(id);
    if (!node) continue;
    const file = `${WEB}${PATRON_MODEL[id]}${opts.lod === 'lod1' ? '-lod1' : ''}.glb`;
    loadGLTF(file).then((gltf) => {
      const model = SkeletonUtils.clone(gltf.scene);
      fixMaterials(model, { glow: 0.08 });
      model.traverse((obj) => {
        if ((obj as Mesh).isMesh) obj.frustumCulled = false; // skinned bounds do not follow the clip
      });
      // Skinned bounds are wrong before the first skeleton update; npc_patron.py puts `nameplate` 0.25 m above the head.
      const plate = model.getObjectByName('nameplate');
      const height = plate ? plate.position.y - 0.25 : 2.1;
      model.scale.setScalar((PATRON_HEIGHT[id] * AVATAR_HEIGHT) / height / (opts.parentScale ?? 1));
      model.name = `patron-${id}-model`;
      node.add(model);
      const clip = gltf.animations.find((anim) => anim.name === 'idle');
      if (clip) {
        const mixer = new AnimationMixer(model);
        const action = mixer.clipAction(clip);
        action.play();
        action.time = Math.random() * clip.duration;
        build.addTicker(id, mixer);
      }
    }).catch((error: unknown) => {
      build.fallback(id);
      warn(`patron ${id}`)(error);
    });
  }
}

/** Fit `model` into the primitive's box (in the primitive's parent space) and hide the primitive. */
function replacePrimitive(primitive: Mesh, model: Object3D, mode: 'height' | 'box'): Group {
  primitive.geometry.computeBoundingBox();
  const box = primitive.geometry.boundingBox!.clone();
  primitive.updateMatrix();
  box.applyMatrix4(primitive.matrix);
  const size = box.getSize(new Vector3());
  const wrap = fitToBox(model, mode === 'box' ? { sx: size.x, sy: size.y, sz: size.z } : { sy: size.y });
  const centre = box.getCenter(new Vector3());
  wrap.position.set(centre.x, box.min.y, centre.z);
  wrap.name = `${primitive.name}-art`;
  primitive.visible = false;
  primitive.parent?.add(wrap);
  return wrap;
}

/** The three saga doors (I10 V-coin slot, I11 quantum door, I12 hatchery shell). Their glow follows setOpen. */
export function dressSagaDoors(build: SagaDoorBuild): void {
  const doors: [SagaDoorId, string, 'height' | 'box', string][] = [
    ['hub_arcade_vcoin_game', 'I10-vcoin-slot', 'height', '#b06bff'],
    ['hub_quantum_door', 'I11-quantum-door', 'height', '#ff3d7a'],
    ['hub_hatchery', 'I12-hatchery-shell', 'height', '#ffb36b'],
  ];
  for (const [id, name, mode, colour] of doors) {
    loadGLTF(`${WEB}${name}.glb`).then((gltf) => {
      const primitive = build.primitive(id);
      if (!primitive) return;
      const model = gltf.scene.clone(true);
      model.traverse((obj) => {
        const mesh = obj as Mesh;
        if (!mesh.isMesh) return;
        const material = (mesh.material as MeshStandardMaterial).clone();
        material.emissive.set(colour);
        material.emissiveMap = material.map;
        mesh.material = material;
        build.addGlow(id, material, 0.12, 0.85);
      });
      replacePrimitive(primitive, model, mode);
    }).catch(warn(name));
  }
}

/** The Bar's leaderboard frame (I14), squeezed flat to the wall behind the canvas screen. */
export function dressBarBezel(root: Object3D): void {
  loadGLTF(`${WEB}I14-leaderboard-bezel.glb`).then((gltf) => {
    const bezel = root.getObjectByName('m3-bar-bezel') as Mesh | undefined;
    if (!bezel) return;
    const model = gltf.scene.clone(true);
    fixMaterials(model, { glow: 0.5 });
    // A frame a little larger than the 4.8 x 2.7 m screen, 0.14 m deep, its back where the box's was.
    const wrap = fitToBox(model, { sx: 5.45, sy: 3.2, sz: 0.14 });
    wrap.position.set(0, -1.6, -0.01);
    wrap.name = 'm3-bar-bezel-art';
    bezel.visible = false;
    bezel.parent?.add(wrap);
  }).catch(warn('bar bezel'));
}

/** The Hall of Champions door (H1): the arch replaces the box frame; the seal and plaque stay. */
export function dressHallDoor(door: Object3D): void {
  loadGLTF(`${WEB}H1-hall-door.glb`).then((gltf) => {
    const model = gltf.scene.clone(true);
    fixMaterials(model, { glow: 0.12 });
    // The arch's opening is about 2.1 m wide: 3.45 m tall overall keeps the seal inside it.
    const wrap = fitToBox(model, { sy: 3.45 });
    wrap.name = 'm3-hall-door-art';
    for (const child of door.children) {
      if (child.name === 'm3-hall-frame') child.visible = false;
    }
    const seal = door.getObjectByName('m3-hall-seal');
    if (seal) seal.scale.set(0.78, 0.86, 1);
    if (seal) seal.position.y = 1.32;
    const plaque = door.getObjectByName('m3-hall-plaque');
    if (plaque) plaque.position.set(0, 3.82, 0.78);
    door.add(wrap);
  }).catch(warn('hall door'));
}

/**
 * Sproutvale and The Paddock behind their rings. Returns the groups so the plaza can add them;
 * each is a `part()` LOD (lod1 until close, see upgradeToLod0).
 */
export async function placeBuildings(portals: readonly PortalConfig[]): Promise<Object3D[]> {
  const out: Object3D[] = [];
  await Promise.all(portals.map(async (portal) => {
    const place = PLACE_BUILDINGS[portal.id];
    const pose = placeBuildingPose(portal);
    if (!place || !pose) return;
    try {
      const lod = await part(place.model, { h: place.height, glow: 0.1 });
      lod.position.set(pose.x, 0, pose.z);
      lod.rotation.y = pose.yaw;
      lod.name = `place-${portal.id}`;
      out.push(lod);
    } catch (error) {
      warn(place.model)(error);
    }
  }));
  return out;
}
