import PETS_DATA from '../v2/pets.json';

const INTERVAL = PETS_DATA.contract.clips.idle_trick.delay_s;

/** Count stationary time through the tricks themselves, so a four-second clip still starts every ten seconds. */
export function createPetIdle() {
  let elapsed = 0;
  let last = '';
  return {
    reset() { elapsed = 0; last = ''; },
    advance(dt: number, choices: readonly string[], fits: (name: string) => boolean): string | undefined {
      elapsed += dt;
      if (elapsed + 1e-8 < INTERVAL) return;
      // Carry frame overshoot, but never queue a burst after a slow frame.
      elapsed = Math.max(0, elapsed - INTERVAL) % INTERVAL;
      const available = choices.filter(fits);
      if (!available.length) return;
      const previous = available.indexOf(last);
      if (previous >= 0 && available.length > 1) available.splice(previous, 1);
      last = available[Math.floor(Math.random() * available.length)];
      return last;
    },
  };
}
