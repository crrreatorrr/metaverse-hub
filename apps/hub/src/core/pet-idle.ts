import { AnimationClip } from 'three';
import PETS_DATA from '../v2/pets.json';

const INTERVAL = PETS_DATA.contract.clips.idle_trick.delay_s;

/**
 * Keep independent one-shot actions for the in-place gaits and spawn effect. They share the
 * original tracks, but playing a trick can't change the loop mode or speed of a following pet.
 * All other body moves, including attacks, are already one-shots.
 */
export function idleMoves(clips: readonly AnimationClip[], idle: string): AnimationClip[] {
  const moves: AnimationClip[] = [];
  for (const clip of clips) {
    const { name } = clip;
    if (name === idle || name.endsWith('_parts')) continue;
    if (name === 'sit' && clips.some(c => c.name === 'sit_enter')) continue;
    if (name === 'sit_enter' && !clips.some(c => c.name === 'sit')) continue;
    if (name === 'follow_walk' || name === 'follow_run' || name === 'spawn_poof') {
      moves.push(new AnimationClip(`show_${name}`, clip.duration, clip.tracks, clip.blendMode));
    } else moves.push(clip);
  }
  return moves;
}

/** A full pass through the available moves in random order, at fixed start-to-start intervals. */
export function createPetIdle() {
  let elapsed = 0;
  let last = '';
  const played = new Set<string>();
  return {
    reset() { elapsed = 0; last = ''; played.clear(); },
    interrupt() { elapsed = 0; },
    advance(dt: number, choices: readonly string[] | undefined, fits: (name: string) => boolean): string | undefined {
      elapsed += dt;
      if (elapsed + 1e-8 < INTERVAL) return;
      // Carry frame overshoot, but never queue a burst after a slow frame.
      elapsed = Math.max(0, elapsed - INTERVAL) % INTERVAL;
      if (!choices) return;
      const available = choices.filter(fits);
      if (!available.length) return;
      let remaining = available.filter(name => !played.has(name));
      if (!remaining.length) {
        played.clear();
        remaining = available.length > 1 ? available.filter(name => name !== last) : available;
      }
      last = remaining[Math.floor(Math.random() * remaining.length)];
      played.add(last);
      return last;
    },
  };
}
