/** Shared movement and camera values. Changing these changes every realm. */
export const MOVEMENT = Object.freeze({
  gravity: -28, jump: 6.4, terminal: -40, walk: 7.8, sprint: 16,
  cameraArm: 7.6, fov: 78, yawRate: 2.4, pitchRate: 1.15,
  mouseYaw: 0.0017, mousePitch: 0.0014, pitchMin: -0.42, pitchMax: 1.05,
  armMin: 1.25, armOffset: 0.28, capsuleRadius: 0.34, capsuleLength: 1.08,
  bodyReference: 1.75, bodyScale: 1.25,
  standHeight: 0.34 * 1.25 + 1.08 * 1.25,
  initialPitch: 0.28, lookDrop: 0.15,
});

/** The longest single physics step (s). */
const MAX_STEP = 0.05;
/** A longer frame than this is a pause (a stall, a sleeping computer), not slow rendering. */
const MAX_SLOW_FRAME = 0.25;

/**
 * Splits a slow frame into physics steps, so walking covers the same ground at 5 to 20 fps without a
 * step long enough to pass through a wall. After a pause the player moves one step only.
 */
export function frameSteps(delta: number): { count: number; dt: number } {
  if (!(delta > MAX_STEP)) return { count: 1, dt: Math.max(0, delta || 0) };
  if (delta > MAX_SLOW_FRAME) return { count: 1, dt: MAX_STEP };
  const count = Math.ceil(delta / MAX_STEP);
  return { count, dt: delta / count };
}

/** Ignore small capsule corrections when choosing the grounded creature gait. */
export const CREATURE_STOP_SPEED = 0.02;
