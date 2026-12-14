import {
  AdditiveAnimationBlendMode, AnimationClip, NumberKeyframeTrack, Quaternion,
  QuaternionKeyframeTrack, Vector3, VectorKeyframeTrack, type Object3D,
} from 'three';

/** Small additive gestures keep the underlying breathing and wing beats running. */
export function petGestures(root: Object3D, rig: string): AnimationClip[] {
  if (rig === 'orb') {
    const pulse = (name: string, times: number[], glow: number[], stretch: number[]) =>
      new AnimationClip(name, -1, [
        new NumberKeyframeTrack('.material.emissiveIntensity', times, glow),
        new VectorKeyframeTrack('.scale', times, stretch.flatMap(y => [-y / 2, y, -y / 2])),
      ], AdditiveAnimationBlendMode);
    return [
      pulse('spark_flash', [0, 0.22, 0.48, 0.72, 1.25], [0, 4, 0.4, 3, 0], [0, 0.22, -0.08, 0.15, 0]),
      pulse('spark_charge', [0, 0.7, 0.92, 1.3, 1.7], [0, 2, 5, 1, 0], [0, -0.2, 0.25, -0.1, 0]),
    ];
  }
  const flying = rig === 'condor';
  const joint = flying ? root : root.getObjectByName(rig === 'pepe_quadruped' ? 'tripoHead_0' : 'mixamorigHead');
  if (!joint) return [];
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
    turn('bank', new Vector3(0, 0, 1), [0, 0.55, 1.45, 2], [0, -0.38, 0.38, 0]),
    turn('swoop', new Vector3(1, 0, 0), [0, 0.45, 1.1, 1.7], [0, 0.32, -0.36, 0]),
  ];
  return [
    turn('look_around', new Vector3(0, 1, 0), [0, 0.4, 0.85, 1.55, 2, 2.5], [0, -0.5, -0.5, 0.48, 0.48, 0]),
    turn('nod', new Vector3(1, 0, 0), [0, 0.2, 0.5, 0.75, 1.05, 1.4], [0, -0.12, 0.32, -0.08, 0.26, 0]),
  ];
}
