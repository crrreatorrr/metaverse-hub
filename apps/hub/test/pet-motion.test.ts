import assert from 'node:assert/strict';
import { AnimationClip, AnimationMixer, Group, LoopOnce, Box3, BoxGeometry, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, Vector3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { createPetIdle, idleMoves } from '../src/core/pet-idle';
import { petGestures } from '../src/v2/pet-gestures';
import { createPetMotion } from '../src/core/pet-motion';
import { createPetCollision } from '../src/core/pet-collision';

const player = new Vector3(0, 1.8, 0);
const pet = createPetMotion();
assert.equal(pet.update(1 / 60, player, 1.8), true, 'initial placement');
assert.ok(pet.position.distanceTo(new Vector3(1.6, 0, 2.5)) < 1e-8, 'spawns in a diagonal lane beside the owner');
for (let i = 0; i < 120; i++) pet.update(1 / 60, player, 1.8);
assert.ok(pet.position.distanceTo(new Vector3(1.6, 0, 2.5)) < 1e-8, 'does not slide into position on idle');
const retainedPosition = pet.position;
player.z = -0.1;
pet.update(1 / 60, player, 1.8);
assert.ok(pet.speed > 0);
assert.equal(pet.position, retainedPosition, 'mutates its preallocated position');
player.set(0, -298.2, -0.1);
assert.equal(pet.update(1 / 60, player, 1.8), true, 'vertical-only portal warp');
assert.ok(pet.position.distanceTo(new Vector3(0, -300, -0.1)) < 3.1, 'portal snap');
pet.update(5, player, 1.8);
assert.ok(Number.isFinite(pet.position.x), 'long frames remain stable');

const spawnEast = createPetMotion();
spawnEast.update(1 / 60, new Vector3(0, 1.8, 0), 1.8, Math.PI / 2);
assert.ok(spawnEast.position.distanceTo(new Vector3(-2.5, 0, 1.6)) < 1e-8, 'spawn lane starts from the avatar facing');
spawnEast.update(1 / 60, new Vector3(0, 1.8, 0), 1.8, 0);
assert.ok(spawnEast.position.distanceTo(new Vector3(-2.5, 0, 1.6)) < 1e-8, 'a stationary owner turning their view does not drag the pet');

function walkTurn(hz: number): Vector3 {
  const owner = new Vector3(0, 1.8, 0);
  const follower = createPetMotion();
  const dt = 1 / hz;
  const stride = 7.8 * dt;
  follower.update(dt, owner, 1.8);
  for (let i = 0; i < hz * 2; i++) {
    owner.z -= stride;
    follower.update(dt, owner, 1.8);
  }
  const beforeTurn = follower.position.clone();
  const facing = follower.facingYaw;
  owner.z += stride;
  follower.update(dt, owner, 1.8);
  assert.ok(follower.position.z < beforeTurn.z, 'a sudden owner reversal keeps the pet moving on its own path at first');
  assert.ok(Math.abs(follower.facingYaw - facing) < 0.25, 'the pet does not snap around on the first reversed frame');
  assert.ok(follower.position.distanceTo(beforeTurn) < 16 * dt + 0.001, 'a sudden turn stays within the movement cap');
  for (let i = 1; i < hz * 2; i++) {
    owner.z += stride;
    follower.update(dt, owner, 1.8);
  }
  assert.ok(follower.position.x < -1, 'the pet settles in its own lane when the owner reverses');
  const stop = follower.position.clone();
  for (let i = 0; i < hz; i++) follower.update(dt, owner, 1.8);
  assert.deepEqual(follower.position.toArray(), stop.toArray(), 'a stopped owner leaves the pet exactly where it stopped');
  assert.equal(follower.speed, 0, 'a stopped owner has no horizontal follow speed');
  return stop;
}
const steady = walkTurn(60);
for (const hz of [30, 120]) {
  assert.ok(walkTurn(hz).distanceTo(steady) < 0.15, 'follow lane and reversal are stable across frame rates');
}


const waiting = new Vector3();
const traveler = new Vector3(0, 1.8, 0);
let obstructed = true;
const leftBehind = createPetMotion(position => {
  if (obstructed) position.copy(waiting);
});
assert.equal(leftBehind.update(1 / 60, traveler, 1.8), true);
for (let i = 0; i < 100; i++) {
  traveler.z -= 0.2;
  assert.equal(leftBehind.update(1 / 60, traveler, 1.8), false, 'walking out of range does not snap a stuck pet');
}
assert.deepEqual(leftBehind.position.toArray(), waiting.toArray(), 'pet stays where it got stuck');
obstructed = false;
traveler.x += 0.2;
assert.equal(leftBehind.update(1 / 60, traveler, 1.8), false, 'turning after getting far away cannot snap a pet');
assert.ok(leftBehind.position.length() <= 16 / 60, 'pet resumes its path at its normal speed');
for (let i = 0; i < 60; i++) {
  traveler.z -= 0.2;
  leftBehind.update(1 / 60, traveler, 1.8);
  leftBehind.holdAt(waiting);
}
traveler.z -= 0.2;
leftBehind.update(1 / 60, traveler, 1.8);
assert.ok(leftBehind.position.length() < 0.05, 'pet eases back into motion after repeated hull rejections');
const stopFarAway = leftBehind.position.clone();
assert.equal(leftBehind.update(1 / 60, traveler, 1.8), false);
assert.deepEqual(leftBehind.position.toArray(), stopFarAway.toArray(), 'distant pets stop when their owners do');

const descent = createPetMotion(position => { position.y = 0; });
const fallingOwner = new Vector3(0, 1.8, 0);
descent.update(0.05, fallingOwner, 1.8);
for (let i = 0; i < 4; i++) {
  // Terminal fall plus sprint on a capped frame is still normal movement.
  fallingOwner.add(new Vector3(0, -2, -0.8));
  assert.equal(descent.update(0.05, fallingOwner, 1.8), false, 'falling below a stuck pet is not an owner warp');
}

// Put a wall between the owner and trailing offset; the capsule must remain on the owner's side.
const geometry = new BoxGeometry(8, 5, 0.1);
geometry.translate(0, 1, 0.75);
const wall = new Mesh(geometry, new MeshBasicMaterial());
const collision = createPetCollision(new MeshBVH(wall.geometry));
const blocked = createPetMotion(collision);
player.set(0, 1.8, 0);
for (let i = 0; i < 180; i++) blocked.update(1 / 60, player, 1.8);
assert.ok(blocked.position.z <= 0.21, `double-size pet crossed wall: ${blocked.position.z}`);
for (let i = 0; i < 12; i++) {
  player.z -= 0.1;
  blocked.update(1 / 60, player, 1.8);
  assert.ok(blocked.position.z <= 0.21, 'a moving pet remains on the owner’s side of the wall');
}
const settled = blocked.position.clone();
for (let i = 0; i < 60; i++) blocked.update(1 / 60, player, 1.8);
assert.deepEqual(blocked.position.toArray(), settled.toArray(), 'a blocked pet does not inch along the wall while the owner is idle');
const clearance = new Box3(new Vector3(-0.3, 0.02, -0.3), new Vector3(0.3, 0.8, 0.3));
const transform = new Matrix4().makeTranslation(0, 0, 0.45);
assert.equal(collision.blocked?.(clearance, transform), true, 'animated envelope crosses the wall even when the capsule stops');
assert.equal(collision.blocked?.(clearance, transform.setPosition(0, 0, 0.2)), false, 'clear placement');
const muzzle = new Vector3(0, 0.4, 0.2);
assert.equal(collision.beamRange?.(muzzle, new Vector3(0, 0, -1), 2), 2, 'beam keeps its open-air range');
assert.ok(Math.abs((collision.beamRange?.(muzzle, new Vector3(0, 0, 1), 2) ?? 2) - 0.495) < 1e-5, 'beam ends just before the wall');
assert.equal(collision.beamRange?.(muzzle, new Vector3(0, 0, 1), 0.2), 0.2, 'short animated beam does not reach the wall');
geometry.dispose();
wall.material.dispose();
console.log('pet diagonal lane, reversal, stop, blocked-pet continuity, portal, frame rates and wall collision tests ok');

// Arbitrary attack names are discovered directly from each model. Sitting starts at
// sit_enter, parts stay layered and the following actions keep their own loop state.
const source = ['idle', 'follow_run', 'follow_walk', 'spawn_poof', 'sit', 'sit_enter', 'pet_test_parts', 'ground_slam', 'attack_2']
  .map(name => new AnimationClip(name, 1, []));
const moves = idleMoves(source, 'idle');
assert.deepEqual(moves.map(c => c.name), ['show_follow_run', 'show_follow_walk', 'show_spawn_poof', 'sit_enter', 'ground_slam', 'attack_2']);
assert.equal(source[1].name, 'follow_run');
assert.notEqual(moves[0].uuid, source[1].uuid);
assert.equal(moves[0].tracks, source[1].tracks);
const options = moves.map(c => c.name);
const cycle = createPetIdle();
for (let pass = 0; pass < 3; pass++) {
  const seen = new Set();
  for (let n = 0; n < options.length; n++) {
    cycle.advance(5, options, () => true);
    cycle.interrupt();
    assert.equal(cycle.advance(9, options, () => true), undefined);
    seen.add(cycle.advance(1, options, () => true));
  }
  assert.deepEqual(seen, new Set(options), 'every available move plays before a repeat, even across short stops');
}
const fits = () => true;
for (const hz of [30, 60, 144]) {
  const idle = createPetIdle();
  let last = '';
  for (let frame = 1; frame <= 40 * hz; frame++) {
    const name = idle.advance(1 / hz, options, fits);
    if (frame % (10 * hz) === 0) {
      assert.ok(name && options.includes(name), 'one gesture at each ten-second mark');
      assert.notEqual(name, last, 'avoid consecutive repeats');
      last = name;
    } else assert.equal(name, undefined);
  }
}
const idle = createPetIdle();
const limited = ['nod', 'look_around'];
assert.equal(idle.advance(9.9, options, fits), undefined);
idle.reset();
assert.equal(idle.advance(9.9, options, fits), undefined, 'movement restarts the full wait');
assert.equal(idle.advance(0.15, limited, name => name === 'nod'), 'nod', 'only choose poses that fit');
assert.equal(idle.advance(9.95, options, () => false), undefined, 'skip a blocked interval');
assert.equal(idle.advance(10, limited, name => name === 'nod'), 'nod', 'one safe option may repeat');
assert.ok(idle.advance(35, options, fits));
assert.equal(idle.advance(0, options, fits), undefined, 'no catch-up burst');
assert.ok(idle.advance(5, options, fits), 'retain fractional intervals');

// Exercise the real additive tracks, including pets with no authored tricks.
for (const rig of ['condor', 'mixamo', 'gorilla', 'pepe_quadruped', 'nobu20']) {
  const root = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
  const head = new Group();
  head.name = rig === 'pepe_quadruped' ? 'tripoHead_0' : rig === 'nobu20' ? 'head' : 'mixamorigHead';
  root.add(head);
  const clips = petGestures(root, rig);
  assert.ok(clips.length >= 2);
  const mixer = new AnimationMixer(root);
  for (const clip of clips) {
    mixer.clipAction(clip).setLoop(LoopOnce, 1).play();
    mixer.update(0.25);
    assert.ok(root.scale.y !== 1 || root.quaternion.w !== 1 || head.quaternion.w !== 1, clip.name);
    mixer.update(clip.duration);
    assert.equal(root.scale.y, 1);
    assert.equal(root.quaternion.w, 1);
    assert.equal(head.quaternion.w, 1);
  }
  root.geometry.dispose();
  root.material.dispose();
}
console.log('pet idle timing, variety, clearance, resets and gesture playback tests ok');
