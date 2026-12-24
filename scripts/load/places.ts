// Whether the players a test says it held were really there. Answer times alone do not show it: a bot
// that is turned away at every door asks little and gets quick answers. Pure.
import { PART_NAME, PARTS, type Counts, type Part } from './plan';

/** One time a player was in the plaza, a world, a match or a solo game. `to` is Infinity while it is there. */
export interface Stay { from: number; to: number }
export interface Placed { part: Part; stays: readonly Stay[] }

/** A player on its way between two games is away for a few seconds, a coop team for about 20. */
export const AWAY_MS = 60_000;

/** The longest time without a stay between two moments. */
export function longestAway(stays: readonly Stay[], from: number, to: number): number {
  let longest = 0;
  let last = from;
  for (const stay of stays) {
    if (stay.to <= from || stay.from >= to) continue;
    longest = Math.max(longest, stay.from - last);
    last = Math.max(last, stay.to);
  }
  return Math.max(longest, to - last);
}

/** Never there, or away for over a minute at a time; in a short hold for over half of it, but at least 15 s. */
export function stayedAway(stays: readonly Stay[], from: number, to: number): boolean {
  const away = longestAway(stays, from, to);
  return away >= to - from || away > Math.min(AWAY_MS, Math.max(15_000, (to - from) / 2));
}

/**
 * How many of a phase's players were in place, and which parts missed some. While they join: who got
 * in at all. In a hold: who did not stay away.
 */
export function inPlace(players: readonly Placed[], from: number, to: number, joining: boolean): { count: number; missing: string } {
  const all: Counts = { plaza: 0, pb: 0, coop: 0, solo: 0 };
  const out: Counts = { plaza: 0, pb: 0, coop: 0, solo: 0 };
  for (const { part, stays } of players) {
    all[part] += 1;
    if (joining ? longestAway(stays, from, to) >= to - from : stayedAway(stays, from, to)) out[part] += 1;
  }
  const short = PARTS.filter((part) => out[part]);
  return {
    count: players.length - short.reduce((sum, part) => sum + out[part], 0),
    missing: short.map((part) => `${out[part]} of ${all[part]} in ${part === 'plaza' ? 'the plaza' : PART_NAME[part]}`).join(', '),
  };
}
