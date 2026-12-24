/**
 * Which CI job runs which suite. The `dup-part` jobs in .github/workflows/ci.yml run all parts at the same time,
 * each on its own new Postgres and Nakama, with DUP_PART set to the part's name. With DUP_PART unset, the suite
 * runs everything in order.
 *
 * An entry is a group in suite.ts `main`. The `fault` group is two thirds of all the time, so each flow of it in
 * cases.ts has an entry of its own: `fault:<flow id>`.
 *
 * A new group or flow needs an entry here, or `npm test` and every part fail. Put it in the part that takes the
 * least time (the `duplication` job prints them), unless one of these holds:
 * - `migration` replays old migrations over the rows that the suites before it left. Keep a suite that fills a
 *   table no other suite in part 1 fills in front of it, in part 1.
 * - `migration` ends by dropping the database, so the suites after it in `main` start from an empty one. They are
 *   part 2, and ci.yml runs the realtime and Coop checks there after them.
 */
export const PARTS: Readonly<Record<string, readonly string[]>> = {
  1: [
    'session-cap', 'idempotency', 'race', 'forged', 'wallet', 'pb-exchange', 'nobu', 'shop', 'shop-stock', 'pb-client',
    'pb-world', 'game_beaten', 'pets', 'inventory', 'hub-exchange', 'hold', 'migration',
  ],
  2: ['accounts', 'identity', 'story-boss', 'coop', 'wager', 'hub-gate', 'standalone'],
  3: ['fault:sproto.tinubu_crown', 'fault:sproto-arcade.tickets_to_verse', 'gated'],
  4: ['fault:hpos10i.hpos10i_core', 'fault:nobu.tickets_to_verse', 'same-tab', 'redeem-fix'],
  5: ['fault:nobu.cones_tip', 'fault:sproto-fighter.tidebreaker_belt', 'fault:sproto-fighter.tickets_to_verse'],
  6: ['fault:sproto-arcade.breakwater_coin', 'fault:sproto-coop-battle.marina_anchor', 'fault:sproto.tickets_to_verse'],
};

/** What one part writes to the file DUP_RESULT, for merge.ts. */
export interface PartResult {
  part: string;
  seconds: number;
  outcomes: { category: string; name: string; status: 'pass' | 'fail' | 'pending' | 'expected-fail' }[];
}

/** Whether this process runs `group`. `fault` is in every part that has a flow of it. */
export function inPart(group: string, part = process.env.DUP_PART): boolean {
  if (!part) return true;
  if (!PARTS[part]) throw new Error(`DUP_PART=${part} is not a part. Parts: ${Object.keys(PARTS).join(', ')}`);
  const has = (name: string): boolean => PARTS[name]!.some((entry) => entry === group || entry.startsWith(`${group}:`));
  if (!Object.keys(PARTS).some(has)) {
    throw new Error(`${group} is in no part, so CI would skip it. Add it to server/test/dup/parts.ts`);
  }
  return has(part);
}
