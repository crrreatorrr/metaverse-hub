// Gait retarget and foot-plant checks on the shipped avatar GLBs (apps/hub/public/world/v2/avatar).
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { AnimationMixer, Box3, Object3D, Quaternion, Vector3, type AnimationClip, type SkinnedMesh } from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { AVATAR_BLEND, CHARACTERS, SPRINT_SPEED, WALK_SPEED, characterHeight, fliesWhenMoving, walksWithRun } from '../src/config';
import { createBootSupport } from '../src/rig/boot-support';
import { measureGroundSpeed, retargetClip } from '../src/rig/gait';
import { applyGaitProfile } from '../src/rig/gait-profile';
import { buildLocomotion, groundSpeedOf, onWizardSkeleton, P4_CLIPS } from '../src/rig/locomotion';
import { bindCondorTrails } from '../src/v2/condor';
import { loadGLB } from './support/load-glb';
import { idleMoves } from '../src/core/pet-idle';
import { petGestures } from '../src/v2/pet-gestures';
import PETS from '../src/v2/pets.json';
import FOLLOWERS from '../../../server/data/follower-pets.json';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));

function clip(clips: readonly AnimationClip[], name: string): AnimationClip {
  const found = clips.find((entry) => entry.name === name);
  assert.ok(found, `clip ${name}`);
  return found;
}

/** Rest-pose height of the whole rig. The rigs ship normalised, so this is close to the avatar fit's body span. */
function restHeight(root: Object3D): number {
  root.updateMatrixWorld(true);
  const box = new Box3().setFromObject(root, true);
  return box.max.y - box.min.y;
}

/** Boot geometry can be weighted to a shin instead of a foot or toe. */
function checkBootClearance(root: Object3D, clips: readonly AnimationClip[], fit: number): void {
  const boots: { mesh: SkinnedMesh; indices: number[] }[] = [];
  const vertex = new Vector3();
  root.traverse((obj) => {
    const mesh = obj as SkinnedMesh;
    if (!mesh.isSkinnedMesh) return;
    const joints = mesh.geometry.getAttribute('skinIndex');
    const weights = mesh.geometry.getAttribute('skinWeight');
    const indices = [];
    for (let i = 0; i < joints.count; i += 1) {
      let strongest = 0;
      for (let j = 1; j < weights.itemSize; j += 1) {
        if (weights.getComponent(i, j) > weights.getComponent(i, strongest)) strongest = j;
      }
      const bone = mesh.skeleton.bones[joints.getComponent(i, strongest)];
      if (bone && /^(Left|Right)(Leg|Foot|ToeBase)$/.test(bone.name)) indices.push(i);
    }
    if (indices.length) boots.push({ mesh, indices });
  });
  assert.ok(boots.length > 0);
  const lowest = () => {
    root.parent?.updateWorldMatrix(true, false);
    root.updateMatrixWorld(true);
    let y = Infinity;
    for (const { mesh, indices } of boots) {
      for (const index of indices) {
        mesh.getVertexPosition(index, vertex).applyMatrix4(mesh.matrixWorld);
        y = Math.min(y, vertex.y);
      }
    }
    return y;
  };
  const floor = lowest();
  const mixer = new AnimationMixer(root);
  for (const name of P4_CLIPS) {
    const gait = clip(clips, name);
    mixer.clipAction(gait).play();
    for (let i = 0; i < 120; i += 1) {
      mixer.setTime(gait.duration * i / 120);
      assert.ok(lowest() >= floor - 0.001, `Mega Tinubu's ${name} boot clips the floor at sample ${i}`);
    }
    mixer.stopAllAction();
  }
  const avatar = new Object3D();
  const pivot = new Object3D();
  avatar.position.set(2, 0.86, -3);
  avatar.rotation.y = 0.7;
  avatar.add(pivot);
  pivot.add(root);
  root.scale.setScalar(fit);
  root.position.y = -floor * fit;
  const support = createBootSupport(root, pivot, avatar);
  assert.ok(support);
  const idle = mixer.clipAction(clip(clips, 'idle')).play();
  mixer.update(0.5);
  const sprint = mixer.clipAction(clip(clips, 'dash')).play();
  sprint.timeScale = SPRINT_SPEED / (fit * groundSpeedOf(sprint.getClip()));
  idle.crossFadeTo(sprint, AVATAR_BLEND.idleToMove, false);
  for (let i = 0; i < 22; i += 1) {
    mixer.update(1 / 60);
    support(1 / 60, true);
  }
  idle.reset().setEffectiveWeight(1).play();
  sprint.crossFadeTo(idle, AVATAR_BLEND.moveToIdle, false);
  for (let i = 0; i < 12; i += 1) {
    mixer.update(1 / 60);
    support(1 / 60, true);
    assert.ok(lowest() >= avatar.position.y - 0.001, `Mega Tinubu's boot clips while stopping at frame ${i}`);
  }
  mixer.stopAllAction();
  mixer.uncacheRoot(root);
}

/** Exercise the production support against native bones after Three sanitizes their names. */
function checkNativeSupport(id: string, root: Object3D, clips: readonly AnimationClip[]): void {
  const avatar = new Object3D();
  const pivot = new Object3D();
  root.updateMatrixWorld(true);
  const restFloor = new Box3().setFromObject(root, true).min.y;
  avatar.position.set(-2, 0.86, 3);
  avatar.rotation.y = -0.4;
  avatar.add(pivot);
  pivot.add(root);
  root.position.y = -restFloor;
  const support = createBootSupport(root, pivot, avatar, true);
  assert.ok(support, 'native creature supplies foot probes');
  const feet: { mesh: SkinnedMesh; indices: number[] }[] = [];
  root.traverse((object) => {
    const mesh = object as SkinnedMesh;
    if (!mesh.isSkinnedMesh) return;
    const joints = mesh.geometry.getAttribute('skinIndex');
    const weights = mesh.geometry.getAttribute('skinWeight');
    const indices: number[] = [];
    for (let i = 0; i < joints.count; i++) {
      let footWeight = 0;
      for (let j = 0; j < weights.itemSize; j++) {
        const name = mesh.skeleton.bones[joints.getComponent(i, j)]?.name ?? '';
        if (/foot|toe/i.test(name)) footWeight += weights.getComponent(i, j);
      }
      if (footWeight >= 0.55) indices.push(i);
    }
    if (indices.length) feet.push({ mesh, indices });
  });
  assert.ok(feet.length);
  const mixer = new AnimationMixer(root);
  let previous = mixer.clipAction(clip(clips, 'idle')).play();
  const point = new Vector3();
  for (const name of ['run', 'idle', 'jump', 'run', 'idle']) {
    const next = mixer.clipAction(clip(clips, name)).reset().setEffectiveWeight(1).play();
    previous.crossFadeTo(next, 0.2, false);
    for (let frame = 0; frame < 30; frame++) {
      mixer.update(1 / 60);
      support(1 / 60, true);
      if (frame < 6) continue;
      avatar.updateMatrixWorld(true);
      for (const { mesh, indices } of feet) {
        for (const index of indices) {
          mesh.getVertexPosition(index, point).applyMatrix4(mesh.matrixWorld);
          assert.ok(point.y >= avatar.position.y - 0.001, `${id} foot ${point.y-avatar.position.y} clips during ${name} at frame ${frame}`);
        }
      }
    }
    previous = next;
  }
  mixer.stopAllAction();
  mixer.uncacheRoot(root);
}

async function main(): Promise<void> {
  const wizard = await loadGLB(`${PUBLIC}world/v2/avatar/wizard.glb`);

  // 1. The planted-foot measurement reproduces P4's authored speeds (speed_mps is in fitted hub metres).
  for (const name of P4_CLIPS) {
    const authored = clip(wizard.animations, name).userData as { speed_mps: number; fit_scale: number };
    const measured = measureGroundSpeed(SkeletonUtils.clone(wizard.scene), clip(wizard.animations, name));
    const expected = authored.speed_mps / authored.fit_scale;
    assert.ok(Math.abs(measured - expected) / expected < 0.02, `wizard ${name}: measured ${measured}, authored ${expected}`);
    const source = clip(wizard.animations, name);
    const played = applyGaitProfile(source, wizard.scene.userData.native_locomotion_v1);
    assert.notEqual(played, source, `Wizard playback has its own ${name} calibration`);
    assert.equal(source.userData.speed_mps, authored.speed_mps, 'the donor retains its authored speed');
  }
  assert.equal(measureGroundSpeed(SkeletonUtils.clone(wizard.scene), clip(wizard.animations, 'idle')), 0, 'idle has no stride');

  // 2. Retargeting a rig onto itself is the identity (up to the 60 fps resample).
  const jog = clip(wizard.animations, 'jog');
  const self = retargetClip(SkeletonUtils.clone(wizard.scene), jog, SkeletonUtils.clone(wizard.scene));
  {
    const a = SkeletonUtils.clone(wizard.scene);
    const b = SkeletonUtils.clone(wizard.scene);
    const mixA = new AnimationMixer(a);
    const mixB = new AnimationMixer(b);
    mixA.clipAction(jog).play();
    mixB.clipAction(self).play();
    const qa = new Quaternion();
    const qb = new Quaternion();
    for (const t of [0, 0.13, 0.27, 0.41, jog.duration]) {
      mixA.setTime(t);
      mixB.setTime(t);
      a.updateMatrixWorld(true);
      b.updateMatrixWorld(true);
      for (const name of ['Hips', 'Spine', 'LeftUpLeg', 'RightLeg', 'LeftFoot', 'RightForeArm', 'Head']) {
        a.getObjectByName(name)!.getWorldQuaternion(qa);
        b.getObjectByName(name)!.getWorldQuaternion(qb);
        assert.ok(qa.angleTo(qb) < 0.03, `self retarget ${name} at ${t}: ${qa.angleTo(qb)} rad`);
      }
      const ha = a.getObjectByName('Hips')!.getWorldPosition(new Vector3());
      const hb = b.getObjectByName('Hips')!.getWorldPosition(new Vector3());
      assert.ok(ha.distanceTo(hb) < 0.005, `self retarget hips at ${t}`);
    }
  }

  let onSkeleton = 0;
  let offSkeleton = 0;
  // 3. Every pickable character on the wizard's skeleton gets jog + dash with a measured stride, and plays them inside the clamp band
  //    (0.5–2.5x, see avatar.ts), so the feet stay planted at the controller's 7.8 and 16 m/s.
  for (const character of CHARACTERS) {
    const rig = await loadGLB(`${PUBLIC}${character.asset}`);
    const clips = buildLocomotion(rig, wizard);
    if (!onWizardSkeleton(rig.scene)) {
      // Mixamo cast, the beast, the dragon: their own clips, not retargeted (avatar.ts resolves them).
      // Only gait clips with a planted foot are measured; the dragon flies, so nothing of his is.
      assert.equal(clips, rig.animations, `${character.id} keeps its own clips`);
      for (const gait of clips) {
        if (groundSpeedOf(gait) > 0) assert.ok(['walk', 'run', 'walk_slow', ...P4_CLIPS].includes(gait.name), `${character.id} ${gait.name} is not a gait clip`);
      }
      if (character.id === 'dragon') assert.ok(clips.every((gait) => groundSpeedOf(gait) === 0), 'the dragon has no foot contact');
      offSkeleton += 1;
      continue;
    }
    onSkeleton += 1;
    if (character.id === 'hexsahil') {
      const original = SkeletonUtils.clone(rig.scene);
      const { dash } = original.userData.locomotion_v1 as {
        dash: { phase: number; lift: number[]; groundSpeed: number };
      };
      delete original.userData.locomotion_v1;
      const uncalibrated = clip(buildLocomotion({ scene: original, animations: rig.animations }, wizard), 'dash');
      const calibrated = clip(clips, 'dash');
      const time = (1 + dash.phase) * calibrated.duration;
      const value = (gait: AnimationClip, track: string, t: number) => {
        const key = gait.tracks.find((entry) => entry.name === track);
        assert.ok(key);
        return key.InterpolantFactoryMethodLinear().evaluate(t);
      };
      const before = value(uncalibrated, 'Hips.position', time);
      const after = value(calibrated, 'Hips.position', 0);
      assert.ok(Math.abs(after[0]! - before[0]!) < 1e-5 && Math.abs(after[2]! - before[2]!) < 1e-5);
      assert.ok(Math.abs(after[1]! - before[1]! - dash.lift[0]!) < 1e-5);
      const sourceHand = new Quaternion().fromArray(value(uncalibrated, 'LeftHand.quaternion', time)).normalize();
      const fittedHand = new Quaternion().fromArray(value(calibrated, 'LeftHand.quaternion', 0)).normalize();
      assert.ok(sourceHand.angleTo(fittedHand) < 0.001, 'gait phase shifts the existing hand pose with the feet');
      assert.equal(groundSpeedOf(calibrated), dash.groundSpeed);
    }
    const fit = characterHeight(character) / restHeight(SkeletonUtils.clone(rig.scene));
    for (const [name, actual] of [['jog', WALK_SPEED], ['dash', SPRINT_SPEED]] as const) {
      const gait = clip(clips, name);
      const ground = groundSpeedOf(gait) * fit;
      assert.ok(ground > 0, `${character.id} ${name} has a measured stride`);
      const rate = actual / ground;
      assert.ok(rate > 0.5 && rate < 2.5, `${character.id} ${name}: playback ${rate.toFixed(2)}x is outside 0.5–2.5x`);
      if (character.id !== 'wizard') {
        assert.equal((gait.userData as { retargeted?: boolean }).retargeted, true, `${character.id} ${name} is retargeted`);
        assert.equal(gait.userData.speed_mps, undefined, `${character.id} ${name} drops the wizard's speed_mps`);
      }
    }
    // Retargeted feet still reach the floor: lowest toe within a few cm of the rig's own idle.
    const probe = SkeletonUtils.clone(rig.scene);
    const lowest = (gait: AnimationClip) => {
      const mixer = new AnimationMixer(probe);
      mixer.clipAction(gait).play();
      let low = Infinity;
      for (let i = 0; i <= 40; i += 1) {
        mixer.setTime((gait.duration * i) / 40);
        probe.updateMatrixWorld(true);
        for (const toe of ['LeftToeBase', 'RightToeBase']) low = Math.min(low, probe.getObjectByName(toe)!.getWorldPosition(new Vector3()).y);
      }
      mixer.stopAllAction();
      mixer.uncacheRoot(probe);
      return low;
    };
    const floor = lowest(clip(clips, 'idle'));
    for (const name of P4_CLIPS) {
      const drift = Math.abs(lowest(clip(clips, name)) - floor) * fit;
      assert.ok(drift < 0.06, `${character.id} ${name}: toes ${drift.toFixed(3)} m off the idle floor`);
    }
    if (character.id === 'megatinubu') checkBootClearance(SkeletonUtils.clone(rig.scene), clips, fit);
  }
  // 4. The Mixamo cast ship a standing `idle` and a measured `run` (the plaza plays it for both gaits, see
  //    `walksWithRun`); the jade dragon hovers in `idle` and flies `walk` and `run`.
  //    The Sproto Soldier's `walk` is a jog authored for the plaza, so it keeps it.
  const mixamoCast = ['soldier', 'laser', 'shooterbot', 'monster', 'beast', 'cargolem', 'mole'];
  for (const character of CHARACTERS.filter((entry) => mixamoCast.includes(entry.id))) {
    assert.equal(walksWithRun(character), character.id !== 'soldier', `${character.id} walk gait`);
    const rig = await loadGLB(`${PUBLIC}${character.asset}`);
    const clips = buildLocomotion(rig, null);
    clip(clips, 'idle');
    for (const name of ['walk', 'run']) assert.ok(groundSpeedOf(clip(clips, name)) > 0, `${character.id} ${name} has a planted-foot stride`);
    if (character.id !== 'soldier') checkNativeSupport(character.id, SkeletonUtils.clone(rig.scene), clips);
  }
  {
    const dragon = CHARACTERS.find((entry) => entry.id === 'dragon');
    assert.ok(dragon && !walksWithRun(dragon), 'the dragon flies its own walk');
    const rig = await loadGLB(`${PUBLIC}${dragon.asset}`);
    for (const name of ['idle', 'walk', 'run', 'fly', 'fireball']) clip(rig.animations, name);
  }

  // The Wizard-guided rigs use their own clips and sync their feet to travel speed.
  for (const character of CHARACTERS.filter((entry) => entry.id === 'soldier' || entry.id.startsWith('pepe'))) {
    const rig = await loadGLB(`${PUBLIC}${character.asset}`);
    const fit = characterHeight(character) / restHeight(rig.scene);
    assert.equal(rig.scene.userData.boot_support, true, `${character.id} corrects boot clearance during blends`);
    assert.equal(rig.scene.userData.speed_matched_gaits, true, `${character.id} advances gait by travel distance`);
    const slow = clip(rig.animations, 'walk_slow');
    assert.ok(measureGroundSpeed(rig.scene, slow) > 0, `${character.id} has a measured slow walk`);
    const [jog, dash] = character.id === 'soldier' ? ['walk', 'run'] : ['jog', 'dash'];
    for (const [name, speed] of [[jog, WALK_SPEED], [dash, SPRINT_SPEED]] as const) {
      const plantedSpeed = fit * measureGroundSpeed(rig.scene, clip(rig.animations, name));
      const rate = speed / plantedSpeed;
      assert.ok(rate >= 0.8 && rate <= 1.25, `${character.id} ${name} keeps its cadence at plaza speed`);
    }
    const mixer = new AnimationMixer(rig.scene);
    const toes = ['Left', 'Right'].map(side => rig.scene.getObjectByName(`mixamorig${side}ToeBase`)!);
    const hand = rig.scene.getObjectByName('mixamorigLeftHand')!;
    const restHand = hand.getWorldQuaternion(new Quaternion()).invert();
    const worldHand = new Quaternion();
    const point = new Vector3();
    const otherToe = new Vector3();
    const up = new Vector3(0, 1, 0);
    for (const name of ['idle', 'walk_slow', jog, dash, 'jump']) {
      const motion = clip(rig.animations, name);
      const action = mixer.clipAction(motion).play();
      if (name !== 'idle' && name !== 'jump') {
        mixer.setTime(0);
        toes[0].getWorldPosition(point);
        toes[1].getWorldPosition(otherToe);
        assert.ok(point.z > otherToe.z && point.y <= otherToe.y + 0.012,
          `${character.id} starts ${name} on the left foot`);
        mixer.setTime(motion.duration * 0.5);
        toes[1].getWorldPosition(point);
        toes[0].getWorldPosition(otherToe);
        assert.ok(point.z > otherToe.z && point.y <= otherToe.y + 0.012,
          `${character.id} reaches the right footfall halfway through ${name}`);
      }
      if (name === 'jump') {
        for (const toe of toes) {
          const heightAt = (phase: number) => {
            mixer.setTime(motion.duration * phase);
            return toe.getWorldPosition(point).y * fit;
          };
          const apex = heightAt(0.5);
          assert.ok(apex - Math.max(heightAt(0.15), heightAt(0.85)) > 0.08,
            `${character.id} tucks both feet at the jump apex`);
        }
      }
      if (character.id === 'pepe-tux') {
        for (let i = 0; i < 24; i += 1) {
          mixer.setTime(motion.duration * i / 24);
          hand.getWorldQuaternion(worldHand).multiply(restHand);
          assert.ok(point.copy(up).applyQuaternion(worldHand).angleTo(up) < 0.06,
            `Pepe Tux keeps his glass upright in ${name}`);
        }
      }
      action.stop();
    }
  }
  // A switch in camera distance must never silently remove a follower's attacks.
  for (const pet of FOLLOWERS) {
    const entry = PETS.pets[pet.id as keyof typeof PETS.pets];
    const sets: Set<string>[] = [];
    for (const file of [entry.file, entry.lod1]) {
      const { scene, animations } = await loadGLB(PUBLIC + 'world/v2/pets/' + file.replace(/^glb\//, ''));
      const mixer = new AnimationMixer(scene);
      mixer.clipAction(clip(animations, pet.idleAnimation)).play();
      mixer.update(0);
      const moves = idleMoves(animations, pet.idleAnimation);
      const overlays = petGestures(scene, entry.rig, pet.id);
      const names = new Set([...moves, ...overlays].map(move => move.name));
      // These three pets have their attacks authored as signature tricks.
      const attack = pet.id === 'pet_soldier' ? 'idle_trick_2'
        : ['pet_fighter', 'pet_wizard'].includes(pet.id) ? 'idle_trick' : undefined;
      assert.ok(attack ? names.has(attack) : [...names].some(name => name.startsWith('attack_')), file);
      sets.push(names);
    }
    assert.deepEqual(sets[0], sets[1], pet.id + ' has the same moves at both detail levels');
  }
  for (const file of ['pet_gorilla', 'pet_gorilla-lod1']) {
    const { scene, animations } = await loadGLB(`${PUBLIC}world/v2/pets/${file}.glb`);
    const mixer = new AnimationMixer(scene);
    const box = new Box3();
    for (const name of ['idle', 'follow_walk', 'follow_run', 'idle_trick', 'walk', 'run', 'stance',
      'attack_swipe_l', 'attack_swipe_r', 'attack_ground_slam', 'attack_charge']) {
      const motion = clip(animations, name);
      if (name === 'idle_trick') assert.ok(motion.tracks.some(t => t.name.endsWith('.morphTargetInfluences')));
      const action = mixer.clipAction(motion).play();
      for (let i = 0; i < 24; i++) {
        mixer.setTime(i * motion.duration / 24);
        scene.updateMatrixWorld(true);
        box.setFromObject(scene, true);
        // The charge bounds forward with a brief airborne phase between footfalls.
        const lift = name === 'attack_charge' && i > 0 ? 0.06 : 0.015;
        assert.ok(box.min.y >= -0.003 && box.min.y <= lift, `${file} stays grounded in ${name}`);
        assert.ok(box.max.y < (name === 'attack_ground_slam' ? 0.915 : 0.73) && box.max.y > 0.5);
        assert.ok(box.max.z < 0.75 && box.min.z > -0.32, `${file} stays in place in ${name}`);
      }
      action.stop();
    }
  }
  for (const file of ['pet_condor', 'pet_condor-lod1']) {
    const { scene, animations } = await loadGLB(`${PUBLIC}world/v2/pets/${file}.glb`);
    const updateTrails = bindCondorTrails(scene);
    assert.ok(updateTrails);
    const exhaust = scene.getObjectByName('Flight____Leg_and_wingtip_jets')!;
    assert.equal(exhaust.visible, false);
    for (const [sprint, speed, lit] of [
      [false, WALK_SPEED, false], [true, 0, false], [true, WALK_SPEED, false],
      [true, SPRINT_SPEED, true], [false, SPRINT_SPEED, false], [true, SPRINT_SPEED, true],
    ] as const) {
      updateTrails(sprint, speed);
      assert.equal(exhaust.visible, lit);
    }
    const flight = clip(animations, 'flight');
    assert.equal(flight.duration, 6);
    const mixer = new AnimationMixer(scene);
    mixer.clipAction(flight).play();
    const jets: Object3D[] = [];
    scene.traverse(o => { if (/^(Ankle|Wingtip)_jet_01/.test(o.name)) jets.push(o); });
    assert.equal(jets.length, 4);
    const span = new Box3();
    for (let i = 0; i < 90; i++) {
      mixer.setTime(i / 15);
      for (const jet of jets) {
        assert.ok(jet.scale.y > 0.4, 'all four plumes animate during superspeed');
        if (jet.name.startsWith('Wingtip')) span.expandByPoint(jet.getWorldPosition(new Vector3()));
      }
    }
    assert.ok(span.max.y - span.min.y > 0.45, 'wingtips flap');
    updateTrails(true, 0);
    mixer.update(0.1);
    assert.equal(exhaust.visible, false, 'hovering turns off the trails without stopping flight');
    mixer.stopAllAction();
  }

  for (const file of ['pet_pepe_bull', 'pet_pepe_bull-lod1']) {
    const { scene, animations } = await loadGLB(`${PUBLIC}world/v2/pets/${file}.glb`);
    const names = ['tripo0_Left_Limb_3', 'tripo0_Right_Limb_3', 'tripo1_Left_Limb_3', 'tripo1_Right_Limb_3'];
    for (const name of ['idle', 'follow_walk', 'follow_run']) {
      const motion = clip(animations, name);
      const mixer = new AnimationMixer(scene);
      mixer.clipAction(motion).play();
      const joints = name === 'idle' ? ['tripoHead_1', 'tripoTailTip'] : names;
      for (const joint of joints) {
        const bone = scene.getObjectByName(joint);
        assert.ok(bone, `${file} has ${joint}`);
        const extent = new Box3();
        for (let step = 0; step < 24; step += 1) {
          mixer.setTime(motion.duration * step / 24);
          extent.expandByPoint(bone.getWorldPosition(new Vector3()));
        }
        assert.ok(extent.getSize(new Vector3()).length() > 0.02, `${file} ${name} moves ${joint}`);
      }
      mixer.stopAllAction();
    }
  }

  // 5. The Flying Midget stays airborne in the clip it moves with (avatar.ts plays its own `run` for walk and sprint).
  {
    const flyer = CHARACTERS.find((entry) => entry.id === 'flyer');
    assert.ok(flyer && fliesWhenMoving(flyer), 'the Flying Midget flies when it moves');
    assert.ok(CHARACTERS.filter((entry) => fliesWhenMoving(entry)).length === 1, 'only the Flying Midget flies');
    const rig = await loadGLB(`${PUBLIC}${flyer.asset}`);
    const probe = SkeletonUtils.clone(rig.scene);
    const rest = new Box3().setFromObject(probe, true).min.y;
    const mixer = new AnimationMixer(probe);
    mixer.clipAction(clip(rig.animations, 'run')).play();
    let low = Infinity;
    for (let i = 0; i <= 40; i += 1) {
      mixer.setTime((clip(rig.animations, 'run').duration * i) / 40);
      probe.updateMatrixWorld(true);
      for (const toe of ['LeftToeBase', 'RightToeBase']) low = Math.min(low, probe.getObjectByName(toe)!.getWorldPosition(new Vector3()).y);
    }
    assert.ok(low - rest > 0.15, `Flying Midget run: toes reach ${(low - rest).toFixed(3)} above the rest floor`);
  }

  // The Sproto Duel cast (wizard, the stage-one bosses and the later duel stages) is on the wizard's skeleton.
  assert.ok(onSkeleton >= 15, `wizard-skeleton characters: ${onSkeleton}`);
  console.log(`rig: ${onSkeleton} characters on the wizard skeleton, ${offSkeleton} on their own clips`);
  console.log('rig tests passed');
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
