import {
  AdditiveAnimationBlendMode, AnimationClip, NumberKeyframeTrack, Quaternion,
  QuaternionKeyframeTrack, Vector3, VectorKeyframeTrack, type Object3D,
} from 'three';

/** Small additive gestures keep the underlying breathing and wing beats running. */
export function petGestures(root: Object3D, rig: string, id = ''): AnimationClip[] {
  if (rig === 'orb') {
    const pulse = (name: string, times: number[], glow: number[], stretch: number[]) =>
      new AnimationClip(name, -1, [
        new NumberKeyframeTrack('.material.emissiveIntensity', times, glow),
        new VectorKeyframeTrack('.scale', times, stretch.flatMap(y => [-y / 2, y, -y / 2])),
      ], AdditiveAnimationBlendMode);
    return [
      pulse('attack_burst', [0, 0.32, 0.45, 0.56, 0.82, 1.08], [0, 0.1, 7, 4, 1, 0], [0, 0.32, -0.34, -0.22, 0.1, 0]),
      pulse('spark_flash', [0, 0.22, 0.48, 0.72, 1.25], [0, 4, 0.4, 3, 0], [0, 0.22, -0.08, 0.15, 0]),
      pulse('spark_charge', [0, 0.7, 0.92, 1.3, 1.7], [0, 2, 5, 1, 0], [0, -0.2, 0.25, -0.1, 0]),
    ];
  }
  const gestures: AnimationClip[] = [];
  if (['pet_nobu', 'pet_speed_sproto', 'pet_president', 'pet_runner', 'pet_mecha'].includes(id)) {
    const strike = jab(root);
    if (strike) gestures.push(strike);
  }
  const flying = rig === 'condor';
  const joint = flying ? root : root.getObjectByName(rig === 'pepe_quadruped' ? 'tripoHead_0' : 'mixamorigHead');
  if (!joint) return gestures;
  // Rig axes vary. Express model-space turns in the joint's local coordinates.
  // Match the idle clip's binding path so both actions share a PropertyMixer.
  const path = flying ? '.quaternion' : `${joint.name}.quaternion`;
  const inverse = joint.getWorldQuaternion(new Quaternion()).invert();
  function turn(name: string, direction: Vector3, times: number[], angles: number[]) {
    const axis = direction.applyQuaternion(inverse);
    const keys = angles.flatMap(angle => new Quaternion().setFromAxisAngle(axis, angle).toArray());
    return new AnimationClip(name, -1, [
      new QuaternionKeyframeTrack(path, times, keys),
    ], AdditiveAnimationBlendMode);
  }
  if (flying) return [
    new AnimationClip('attack_dive', -1, [
      new VectorKeyframeTrack('.position', [0, 0.4, 0.72, 0.9, 1.45], [
        0, 0, 0, 0, 0.08, -0.09, 0, -0.16, 0.27, 0, -0.1, 0.2, 0, 0, 0,
      ]),
      ...turn('pitch', new Vector3(1, 0, 0), [0, 0.36, 0.59, 0.82, 1.13, 1.45], [0, -0.18, 0.62, 0.1, -0.23, 0]).tracks,
    ], AdditiveAnimationBlendMode),
    turn('bank', new Vector3(0, 0, 1), [0, 0.55, 1.45, 2], [0, -0.38, 0.38, 0]),
    turn('swoop', new Vector3(1, 0, 0), [0, 0.45, 1.1, 1.7], [0, 0.32, -0.36, 0]),
  ];
  gestures.push(
    turn('look_around', new Vector3(0, 1, 0), [0, 0.4, 0.85, 1.55, 2, 2.5], [0, -0.5, -0.5, 0.48, 0.48, 0]),
    turn('nod', new Vector3(1, 0, 0), [0, 0.2, 0.5, 0.75, 1.05, 1.4], [0, -0.12, 0.32, -0.08, 0.26, 0]),
  );
  if (rig === 'pepe_quadruped') {
    gestures.push(turn('attack_headbutt', new Vector3(1, 0, 0), [0, 0.45, 0.58, 0.76, 1.25], [0, 0.56, -0.46, -0.35, 0]));
  }
  return gestures;
}

/** A short feint and jab for the humanoid rigs without their own attack clip. */
function jab(root: Object3D): AnimationClip | undefined {
  const arm = root.getObjectByName('mixamorigRightArm') ?? root.getObjectByName('RightArm') ?? root.getObjectByName('arm_upper_R');
  const elbow = root.getObjectByName('mixamorigRightForeArm') ?? root.getObjectByName('RightForeArm') ?? root.getObjectByName('arm_lower_R');
  const spine = root.getObjectByName('mixamorigSpine2') ?? root.getObjectByName('Spine02') ?? root.getObjectByName('spine');
  if (!arm || !elbow || !spine) return;
  const times = [0, 0.32, 0.47, 0.55, 0.79, 1.1];
  const reach = elbow.getWorldPosition(new Vector3()).sub(arm.getWorldPosition(new Vector3())).normalize();
  const aim = new Vector3(-0.25, 0.06, 1).normalize();
  const axis = reach.clone().cross(aim).normalize();
  const angle = reach.angleTo(aim);
  function swing(node: Object3D, direction: Vector3, angles: number[]) {
    const local = direction.applyQuaternion(node.getWorldQuaternion(new Quaternion()).invert());
    const keys = angles.flatMap(a => new Quaternion().setFromAxisAngle(local, a).toArray());
    return new QuaternionKeyframeTrack(`${node.name}.quaternion`, times, keys);
  }
  return new AnimationClip('attack_jab', -1, [
    swing(spine, new Vector3(0, 1, 0), [0, -0.29, 0.38, 0.34, -0.06, 0]),
    swing(arm, axis, [0, -0.2, angle, angle * 0.96, 0.42, 0]),
    swing(elbow, new Vector3(1, 0, 0), [0, -1.05, 0.12, 0.08, -0.7, 0]),
  ], AdditiveAnimationBlendMode);
}
