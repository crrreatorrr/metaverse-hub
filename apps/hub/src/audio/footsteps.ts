/**
 * Footstep timing from distance travelled (the rig's gait phase is private, and distance works for
 * remote players too). A step fires every half stride; stride grows with speed from walk to sprint.
 */

export type Surface = 'stone' | 'gloss';

export interface StepEvent {
  foot: 'left' | 'right';
  /** 0..1 from walk to sprint, for gain/pitch. */
  intensity: number;
}

const WALK_SPEED = 7.8;
const SPRINT_SPEED = 16;
const WALK_STEP = 1.55;
const SPRINT_STEP = 2.6;
const MIN_SPEED = 1.2;

/** Metres between footfalls at a ground speed (m/s). */
export function stepLength(speed: number): number {
  const t = Math.min(1, Math.max(0, (speed - WALK_SPEED) / (SPRINT_SPEED - WALK_SPEED)));
  const base = speed < WALK_SPEED ? WALK_STEP * Math.max(0.55, speed / WALK_SPEED) : WALK_STEP;
  return base + (SPRINT_STEP - WALK_STEP) * t;
}

export function stepIntensity(speed: number): number {
  return Math.min(1, Math.max(0, (speed - MIN_SPEED) / (SPRINT_SPEED - MIN_SPEED)));
}

export class FootstepClock {
  private travelled = 0;
  private left = true;
  private readonly event: StepEvent = { foot: 'left', intensity: 0 };

  /**
   * Advance by one frame. Returns a step when a footfall lands. Pass grounded=false while jumping
   * or flying: no steps, and the first step after landing comes half a step later.
   * The event belongs to the clock and is overwritten by the next step: read it, don't keep it.
   */
  advance(speed: number, dt: number, grounded: boolean): StepEvent | null {
    if (!grounded || speed < MIN_SPEED || !(dt > 0)) {
      if (!grounded) this.travelled = 0;
      else this.travelled = Math.min(this.travelled, stepLength(Math.max(speed, MIN_SPEED)) * 0.5);
      return null;
    }
    this.travelled += speed * Math.min(dt, 0.1);
    const length = stepLength(speed);
    if (this.travelled < length) return null;
    this.travelled -= length;
    if (this.travelled > length) this.travelled = 0;
    this.event.foot = this.left ? 'left' : 'right';
    this.event.intensity = stepIntensity(speed);
    this.left = !this.left;
    return this.event;
  }

  reset(): void {
    this.travelled = 0;
  }
}

/** Surface under the player: the Bar's gloss floor sits at y ≈ -300, the plaza is granite. */
export function surfaceAt(y: number): Surface {
  return y < -150 ? 'gloss' : 'stone';
}
