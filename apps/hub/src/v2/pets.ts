import {
  AnimationMixer, Box3, LOD, LoopOnce, LoopRepeat, Matrix4, Mesh, MeshStandardMaterial, SphereGeometry, Vector3,
  type AnimationAction, type AnimationClip, type Material, type Object3D,
} from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { createPetIdle, idleMoves } from '../core/pet-idle';
import { petGestures } from './pet-gestures';
import { bindCondorTrails } from './condor';
import { WORLD_ROOT, loadGLTF } from './core';
import { createPetMotion, PET_SCALE, type PetCollision } from '../core/pet-motion';
import { createBootSupport } from '../rig/boot-support';
import FOLLOWERS from '../../../../server/data/follower-pets.json';
import PETS_DATA from './pets.json';
import CLEARANCE from './pet-clearance.json';

/**
 * M6 hub pets (ken-games/pets/drop-for-tech, contract m6-pet-v1). One pet follows the local avatar.
 * Files: public/world/v2/pets/pet_<name>.glb (LOD0) + pet_<name>-lod1.glb (LOD1 beyond 12 m).
 * Metres, +Y up, +Z forward, origin on the ground; Sproto/Nobu 0.60 m, Pup 0.45 m, baked at scale 1.
 *
 * Equippable ids are exactly the server catalog ids in server/modules/src/pets.ts that have art in this
 * drop. pet_sproto_base / pet_nobu_base are the shared rigs (item_id null): shipped, not equippable.
 */
// Padded model-space bounds sampled across both GLBs at 60 Hz, as min XYZ then max XYZ.
const CLEARANCE_BOXES: Record<string, Record<string, readonly number[]>> = CLEARANCE;
type PetEntry = (typeof PETS_DATA.pets)[keyof typeof PETS_DATA.pets];
interface Pulse { node: string; material: string; min: number; max: number; hz: number }

/** Spark, the free starter: what a new account and an offline visit follow. */
export const DEFAULT_PET_ID = 'pet_starter';
export const CONDOR_PET_ID = 'pet_condor';
export const GORILLA_PET_ID = 'pet_gorilla';
export const isFreePet = (id: string): boolean => id === DEFAULT_PET_ID || id === CONDOR_PET_ID || id === GORILLA_PET_ID;
/** Pepe Bull, sold at Sprotel's shelf for Tickets. Its clips need their own ground clearance and cadence. */
export const BULL_PET_ID = 'pet_pepe_bull';

export const PET_ASSET_IDS = Object.keys(PETS_DATA.pets) as (keyof typeof PETS_DATA.pets)[];
export type PetAssetId = (typeof PET_ASSET_IDS)[number];
/** Server catalog ids (HubPets.PETS) that this drop has a model for. */
export const EQUIPPABLE_PET_IDS: readonly string[] = FOLLOWERS.map(pet => pet.id);

const PET_DIR = `${WORLD_ROOT}v2/pets/`;
const LOD1_DISTANCE: number = PETS_DATA.contract.lod.switch_m;
const STOP_TO_IDLE = 0.18;
const FADE = 0.2;
/**
 * Follow clips scale with the pet's real speed and displayed stride length, so legs slow down as the
 * follower settles instead of paddling at full rate. Run starts above
 * RUN_ENTER m/s and ends below RUN_EXIT, from the pet's own speed (it lags the avatar).
 */
const WALK_REF = 7.8 * PET_SCALE;
const RUN_REF = 16 * PET_SCALE;
const RUN_ENTER = 11;
const RUN_EXIT = 9;
const RATE_MIN = 0.45;
const RATE_MAX = 1.5;
const SPAWN_CLEARANCE_OFFSETS = [0.12, 0.24, 0.36, 0.48, 0.60];
// The baked clips are grounded individually. Leave room for blended joints.
const GROUND_CLEARANCE = 0.003;
const BULL_GROUND_CLEARANCE = 0.018;
const BULL_BLEND_LIFT = 0.032;
const SPAWN_CLEARANCE_STEPS = SPAWN_CLEARANCE_OFFSETS.flatMap(d => [[-d, 0], [d, 0], [0, -d], [0, d]]);

export function isPetAssetId(id: string): id is PetAssetId {
  return (PET_ASSET_IDS as string[]).includes(id);
}

/** One LOD level: its own scene clone + mixer. Only the visible level is advanced. */
interface Level {
  root: Object3D;
  mixer: AnimationMixer;
  moves: string[];
  gestures: Map<string, AnimationAction>;
  actions: Map<string, AnimationAction>;
  mats: { mat: MeshStandardMaterial; pulse: Pulse }[];
  bootSupport?: ReturnType<typeof createBootSupport>;
  beam?: Object3D;
  beamScaleY?: number;
  updateTrails?: (sprint: boolean, speed: number) => void;
}

function makeLevel(scene: Object3D, clips: readonly AnimationClip[], id: string, pulses: readonly Pulse[]): Level {
  const root = SkeletonUtils.clone(scene);
  const mats: Level['mats'] = [];
  root.traverse((obj) => {
    const mesh = obj as Mesh;
    if (!mesh.isMesh) return;
    if ((mesh as unknown as { isSkinnedMesh?: boolean }).isSkinnedMesh) mesh.frustumCulled = false;
    const list = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).map((m: Material) => {
      const pulse = pulses.find((p) => p.material === m.name);
      if (!pulse) return m;
      const own = m.clone() as MeshStandardMaterial;
      mats.push({ mat: own, pulse });
      return own;
    });
    mesh.material = Array.isArray(mesh.material) ? list : list[0];
  });
  const mixer = new AnimationMixer(root);
  const actions = new Map<string, AnimationAction>();
  const idle = FOLLOWERS.find(pet => pet.id === id)?.idleAnimation ?? 'idle';
  const moves = idleMoves(clips, idle);
  for (const clip of new Set([...clips, ...moves])) {
    const action = mixer.clipAction(clip);
    if (clip.name !== idle && clip.name !== 'follow_walk' && clip.name !== 'follow_run' && !clip.name.endsWith('_parts')) {
      action.setLoop(LoopOnce, 1);
      action.clampWhenFinished = true;
    } else action.setLoop(LoopRepeat, Infinity);
    actions.set(clip.name, action);
  }
  actions.get(`${id}_parts`)?.play(); // always on, only touches part nodes
  const updateTrails = id === CONDOR_PET_ID ? bindCondorTrails(root) : undefined;
  const gestures = new Map<string, AnimationAction>();
  const rig = isPetAssetId(id) ? PETS_DATA.pets[id].rig : 'orb';
  // Express overlay rotations relative to the actual idle pose, not the exported T-pose.
  const rest = actions.get(idle);
  rest?.play();
  mixer.update(0);
  for (const clip of petGestures(root, rig, id)) {
    gestures.set(clip.name, mixer.clipAction(clip).setLoop(LoopOnce, 1));
  }
  rest?.stop();
  return { root, mixer, moves: moves.map(c => c.name), gestures, actions, mats, updateTrails, beam: root.getObjectByName('Laser_Beam') };
}

export interface PetFollower {
  readonly group: LOD;
  readonly active: string | null;
  /** Body clip currently playing (debug / tests). */
  readonly current: string;
  /** Equip a pet by id (null = none). Unknown ids are ignored with a warning. */
  setPet(id: string | null): Promise<void>;
  /** Per frame. `player` is the avatar rig position (capsule centre), `standY` its height above the ground. */
  update(dt: number, player: Vector3, standY: number, sprint: boolean, spawnYaw?: number): void;
  dispose(): void;
  /** Play a one-shot emote (emote_happy / emote_dance / spawn_poof). */
  emote(name: 'emote_happy' | 'emote_dance' | 'spawn_poof'): void;
}

/**
 * `nearOnly`: load only the LOD0 model. For the local player's pet, which follows the camera and
 * never gets far enough to switch to LOD1, so the LOD1 file would be a wasted download.
 */
export function createPetFollower(parent: Object3D, collide?: PetCollision, opts: { nearOnly?: boolean } = {}): PetFollower {
  const group = new LOD();
  group.name = 'hub-pet';
  group.scale.setScalar(PET_SCALE);
  group.visible = false;
  parent.add(group);
  let active: string | null = null;
  let levels: Level[] = [];
  let current = '';
  let idleAnimation = 'idle';
  let token = 0;

  let stillFor = 0;
  const idle = createPetIdle();
  let gesture = '';
  let manualEmote = false;
  let tricks: string[] = [];
  let poseFadeUntil = 0;
  let fadingPose = '';
  let visibleLevel: Level | undefined;
  let hasPose = false;
  const transform = new Matrix4();
  const bounds = new Box3();
  const beamOrigin = new Vector3();
  const beamDirection = new Vector3();
  let time = 0;
  const motion = createPetMotion(collide);
  const orbGeometry = new SphereGeometry((FOLLOWERS.find(pet => pet.id === DEFAULT_PET_ID)?.size ?? 0.45) / 2, 8, 6);
  const orbMaterial = new MeshStandardMaterial({ color: '#94e9ff', emissive: '#225577' });
  const orb = new Mesh(orbGeometry, orbMaterial);
  orb.position.y = 0.28;

  function play(name: string, fade = FADE): void {
    if (name === current || !levels[0]?.actions.has(name)) return;
    const phase = visibleLevel?.actions.get(current)?.time;
    for (const level of levels) {
      const next = level.actions.get(name);
      if (!next) continue;
      const prev = level.actions.get(current);
      next.reset().play();
      if (prev && prev !== next) {
        if (phase !== undefined) prev.time = phase;
        prev.crossFadeTo(next, fade, false);
      }
    }
    fadingPose = fade > 0 ? current : '';
    poseFadeUntil = fadingPose ? time + fade : 0;
    current = name;
  }

  function syncVisibleLevel(): void {
    const nextLevel = levels.find(level => level.root.visible);
    if (nextLevel && visibleLevel && nextLevel !== visibleLevel) {
      const previous = visibleLevel.actions.get(current);
      const next = nextLevel.actions.get(current);
      if (previous && next && previous.time !== next.time) {
        next.time = previous.time;
        nextLevel.mixer.update(0);
      }
    }
    visibleLevel = nextLevel;
  }

  group.update = (camera) => {
    LOD.prototype.update.call(group, camera);
    // Three selects the level during rendering. Pose it before its first draw.
    syncVisibleLevel();
  };

  function onFinished(event: { action: AnimationAction }): void {
    const name = event.action.getClip().name;
    if (name === gesture) gesture = '';
    if (name !== current) return;
    if (name === 'sit_enter') play('sit', 0); // sit's first key = sit_enter's last key
    else {
      manualEmote = false;
      play(idleAnimation);
    }
  }

  function clear(): void {
    for (const level of levels) {
      level.mixer.stopAllAction();
      level.mixer.uncacheRoot(level.root);
      for (const { mat } of level.mats) mat.dispose();
      level.mixer.removeEventListener('finished', onFinished);
    }
    group.clear();
    group.levels.length = 0;
    levels = [];
    current = '';
    motion.reset();
    stillFor = 0;
    idle.reset();
    gesture = '';
    manualEmote = false;
    tricks = [];
    poseFadeUntil = 0;
    fadingPose = '';
    visibleLevel = undefined;
    hasPose = false;
    group.visible = false;
  }

  function clearance(clip: string) {
    if (!active) return;
    const boxes = CLEARANCE_BOXES[active];
    if (clip.startsWith('show_')) return boxes?.[clip.slice(5)] ?? boxes?.base;
    return boxes?.[clip];
  }

  function fits(clip: string): boolean {
    const extent = clearance(clip);
    if (!extent) return true;
    bounds.min.set(extent[0], extent[1], extent[2]).multiplyScalar(PET_SCALE);
    bounds.max.set(extent[3], extent[4], extent[5]).multiplyScalar(PET_SCALE);
    return !collide?.blocked?.(bounds, transform);
  }

  function stopGesture(): void {
    if (!gesture) return;
    for (const level of levels) level.gestures.get(gesture)?.stop();
    gesture = '';
  }

  function updateIdle(dt: number, moving: boolean, placed: boolean): void {
    if (moving || placed) {
      idle.interrupt();
      stillFor = 0;
      stopGesture();
      if (placed && !manualEmote && levels[0].actions.get(current)?.loop === LoopOnce && current !== 'spawn_poof') play(idleAnimation);
    }
    if (moving) return;
    stillFor += dt;
    if (stillFor > STOP_TO_IDLE && (current === 'follow_walk' || current === 'follow_run')) play(idleAnimation);
    if (gesture && !fits(gesture)) stopGesture();
    const ready = current === idleAnimation && !gesture;
    const name = idle.advance(dt, ready ? tricks : undefined, fits);
    if (!name) return;
    if (levels[0].gestures.has(name)) {
      gesture = name;
      for (const level of levels) level.gestures.get(name)!.reset().play();
    } else {
      play(name, 0.12);
    }
  }

  function clipBeam(beam: Object3D): void {
    if (!collide?.beamRange || beam.scale.y <= 0.001) return;
    beam.updateWorldMatrix(true, false);
    beamOrigin.setFromMatrixPosition(beam.matrixWorld);
    beamDirection.set(0, 1, 0).transformDirection(beam.matrixWorld);
    // The authored peak beam is two metres before the uniform display scale.
    const length = 2 * PET_SCALE * beam.scale.y;
    beam.scale.y *= collide.beamRange(beamOrigin, beamDirection, length) / length;
  }

  return {
    group,
    get active() { return active; },
    get current() { return gesture || current; },
    async setPet(id) {
      const mine = ++token;
      if (id === active) return;
      const definition = FOLLOWERS.find(pet => pet.id === id);
      if (id === null) { clear(); active = null; return; }
      if (id === DEFAULT_PET_ID) {
        clear();
        active = id;
        idleAnimation = current = 'idle';
        const level = makeLevel(orb, [], id, []);
        levels = [level];
        tricks = [...level.gestures.keys()];
        level.mixer.addEventListener('finished', onFinished);
        group.addLevel(level.root, 0);
        motion.setFollowSpeed(definition?.followSpeed ?? 8);
        return;
      }
      if (!isPetAssetId(id)) { console.warn('[pets] unknown pet id', id); return; }
      const entry = PETS_DATA.pets[id] as PetEntry;
      const pulses = (entry.pulses ?? []) as Pulse[];
      const file = (path: string) => `${PET_DIR}${path.replace(/^glb\//, '')}`;
      const [near, far] = await Promise.all([
        loadGLTF(file(definition?.model ?? entry.file)),
        opts.nearOnly ? Promise.resolve(null) : loadGLTF(file(entry.lod1)),
      ]);
      if (mine !== token) return;
      clear();
      motion.setFollowSpeed(definition?.followSpeed ?? 8);
      idleAnimation = definition?.idleAnimation ?? 'idle';
      levels = [makeLevel(near.scene, near.animations, id, pulses)];
      if (far) levels.push(makeLevel(far.scene, far.animations, id, pulses));
      tricks = levels[0].moves.filter(name => levels.every(level => level.moves.includes(name)));
      for (const name of levels[0].gestures.keys()) {
        if (levels.every(level => level.gestures.has(name))) tricks.push(name);
      }
      const height = id === 'pet_sproto_pup' ? PETS_DATA.contract.height_m.sproto_pup : PETS_DATA.contract.height_m.sproto;
      for (const level of levels) {
        level.root.scale.setScalar((definition?.size ?? height) / height);
        // The Condor is centred on the keel. Hover above the follower's ground lane.
        if (id === CONDOR_PET_ID) level.root.position.y = 0.60;
        else if (id === BULL_PET_ID) level.root.position.y += BULL_GROUND_CLEARANCE;
        else if (CLEARANCE_BOXES[id] && id !== 'pet_mecha') level.root.position.y += GROUND_CLEARANCE;
      }
      group.addLevel(levels[0].root, 0);
      if (levels[1]) group.addLevel(levels[1].root, LOD1_DISTANCE);
      for (const level of levels) {
        level.mixer.addEventListener('finished', onFinished);
        if ((entry.rig === 'mixamo' && id !== 'pet_mecha') || id === 'pet_speed_sproto') {
          level.bootSupport = createBootSupport(level.root, level.root, group, true);
        }
      }
      active = id;
      play(levels[0].actions.has('spawn_poof') ? 'spawn_poof' : idleAnimation, 0);
      for (const level of levels) level.mixer.update(0);
    },
    dispose() { ++token; clear(); active = null; parent.remove(group); orbGeometry.dispose(); orbMaterial.dispose(); },
    emote(name) {
      const clip = active === GORILLA_PET_ID && name === 'emote_happy' ? 'idle_trick' : name;
      if (levels[0]?.actions.has(clip) && fits(clip)) {
        stopGesture();
        manualEmote = true;
        play(clip, 0.1);
      }
    },
    update(dt, player, standY, sprint, spawnYaw) {
      if (!active) return;
      time += dt;
      const placed = motion.update(dt, player, standY, spawnYaw);
      if (placed) hasPose = false;
      let speed = motion.speed;
      const turn = Math.atan2(Math.sin(motion.facingYaw - group.rotation.y), Math.cos(motion.facingYaw - group.rotation.y));
      const maxTurn = 6 * Math.min(Math.max(dt, 0), 0.05);
      let yaw = group.rotation.y;
      if (!hasPose) yaw = motion.facingYaw;
      else if (speed > 0.6) yaw += Math.max(-maxTurn, Math.min(maxTurn, turn));
      transform.makeRotationY(yaw).setPosition(motion.position);
      let canMove = fits('base');
      if (!canMove && hasPose && yaw !== group.rotation.y) {
        // In a narrow passage the pet can keep its current angle until it clears the wall.
        yaw = group.rotation.y;
        transform.makeRotationY(yaw).setPosition(motion.position);
        canMove = fits('base');
      }
      if (!canMove && !hasPose) {
        const { x, y, z } = motion.position;
        for (const [dx, dz] of SPAWN_CLEARANCE_STEPS) {
          transform.setPosition(x + dx, y, z + dz);
          if (!fits('base')) continue;
          motion.position.set(x + dx, y, z + dz);
          speed = 0;
          canMove = true;
          break;
        }
      }
      if (canMove || !hasPose) {
        group.position.copy(motion.position);
        group.rotation.y = yaw;
        transform.setPosition(group.position);
        hasPose = true;
      } else {
        // Keep the visible pose when scenery blocks the next step.
        motion.holdAt(group.position);
        transform.makeRotationY(group.rotation.y).setPosition(group.position);
        speed = 0;
      }
      group.visible = true;
      const moving = speed > 0.6;
      updateIdle(dt, moving, placed);
      if (active === DEFAULT_PET_ID) {
        current = moving ? 'follow_walk' : 'idle';
        const level = levels[0];
        level.mixer.update(dt);
        const bob = Math.sin(time * (moving ? 14 : 3)) * 0.04;
        level.root.position.y = 0.28 + bob + Math.max(0, level.root.scale.y - 1) * orbGeometry.parameters.radius;
        return;
      }
      // Keep the flight phase continuous. Both models need the same flame state before a LOD swap.
      if (active === CONDOR_PET_ID) {
        for (const level of levels) level.updateTrails?.(sprint, speed);
        syncVisibleLevel();
        const rate = 0.85 + 0.35 * Math.min(speed / RUN_ENTER, 1);
        const updateBoth = !!gesture;
        for (const level of levels) {
          if (level === visibleLevel || updateBoth) level.mixer.update(dt * rate);
        }
        return;
      }
      let refreshBoth = false;
      if (!fits(current)) {
        refreshBoth = true;
        for (const level of levels) level.actions.get(current)?.stop();
        manualEmote = false;
        play(idleAnimation, 0);
      }
      if (time <= poseFadeUntil && !fits(fadingPose)) {
        refreshBoth = true;
        for (const level of levels) level.actions.get(fadingPose)?.stop();
        poseFadeUntil = 0;
      }
      if (moving && current !== 'spawn_poof' && !manualEmote) {
        const running = current === 'follow_run' ? speed > RUN_EXIT : speed > RUN_ENTER || (sprint && speed > RUN_EXIT);
        play(running ? 'follow_run' : 'follow_walk');
      }
      // The Bull, Gorilla and Mecha loops are authored to play at full cadence at normal plaza speeds.
      const pace = speed * (active === BULL_PET_ID || active === GORILLA_PET_ID || active === 'pet_mecha' ? PET_SCALE : 1);
      const rate = current === 'follow_run' ? pace / RUN_REF : current === 'follow_walk' ? pace / WALK_REF : 1;
      const timeScale = current === 'follow_run' || current === 'follow_walk' ? Math.min(RATE_MAX, Math.max(RATE_MIN, rate)) : 1;
      // Advance both LODs through a fade, then carry the visible loop phase across LOD switches.
      const blending = time - dt < poseFadeUntil;
      const updateBoth = refreshBoth || !!gesture || levels[0].actions.get(current)?.loop === LoopOnce || blending;
      syncVisibleLevel();
      const groundBoots = (blending && (current === 'follow_walk' || fadingPose === 'follow_walk'
        || current === 'show_follow_walk' || fadingPose === 'show_follow_walk'))
        || (active === 'pet_speed_sproto' && (current === 'follow_run' || current === 'show_follow_run'));
      for (const level of levels) {
        const action = level.actions.get(current);
        if (action) action.timeScale = timeScale;
        if (level.root.visible || updateBoth) {
          // Restore the authored scale first. The mixer skips writing a
          // property when its keyed value stays constant across frames.
          if (level.beam && level.beamScaleY !== undefined) level.beam.scale.y = level.beamScaleY;
          level.mixer.update(dt);
          level.bootSupport?.(dt, groundBoots);
          if (active === BULL_PET_ID) {
            const weight = action?.getEffectiveWeight() ?? 1;
            // A shallow arc keeps the hooves clear while changing gait.
            level.root.position.y = BULL_GROUND_CLEARANCE + BULL_BLEND_LIFT * 4 * weight * (1 - weight);
          }
          if (level.beam) {
            level.beamScaleY = level.beam.scale.y;
            clipBeam(level.beam);
          }
        }
        for (const { mat, pulse } of level.mats) {
          mat.emissiveIntensity = pulse.min + (pulse.max - pulse.min) * (0.5 + 0.5 * Math.sin(time * Math.PI * 2 * pulse.hz));
        }
      }
    },
  };
}
