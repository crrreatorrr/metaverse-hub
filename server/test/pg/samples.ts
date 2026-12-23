// Runs the contract samples of packages/hub-sdk/contract/<area>.json against the real module on Postgres.
// The same files run on the mock hub in packages/hub-sdk/test/contract.test.ts, which has the rules for a
// case. So a change to only one of the two hubs fails.
//
// An area's test calls `runSamples(pg, 'items', seed)`. `seed` puts the case's `given` into the database.
// Not covered here: what Nakama itself does before an RPC (the log-in, the portal ticket, `as: "none"`).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { addUser, gameCtx, hubCtx, openGameSession, withEmail, type Pg } from './rig';

type Json = Record<string, unknown>;
type Caller = 'hub' | 'game' | 'guest' | 'none';
interface Call { rpc: string; as?: Caller; game?: string; request: Json; answer?: Json }
export interface Sample extends Call { name: string; as: Caller; given?: Json; steps?: Call[]; answer: Json }

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The request as it is sent: `{ "$text": n }` becomes the letter x, n times. */
function written(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(written);
  if (!isObject(value)) return value;
  if (typeof value.$text === 'number') return 'x'.repeat(value.$text);
  return Object.fromEntries(Object.entries(value).map(([key, field]) => [key, written(field)]));
}

/** The short ids of a file ("ann", "travel-1") and the real ones behind them. */
export type Ids = Record<string, string>;

function realIds(value: unknown, ids: Ids): unknown {
  if (typeof value === 'string') return ids[value] ?? value;
  if (Array.isArray(value)) return value.map((one) => realIds(one, ids));
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, field]) => [key, realIds(field, ids)]));
}

/** Where `got` is not what `expected` says, or null. The rules of the mock's runner. */
export function difference(expected: unknown, got: unknown, at = 'answer'): string | null {
  if (expected === '*') return got === undefined ? `${at} is missing` : null;
  if (expected === null) return got === null || got === undefined ? null : `${at} is there`;
  if (Array.isArray(expected)) {
    if (!Array.isArray(got) || got.length !== expected.length) return `${at} is not a list of ${expected.length}`;
    return expected.map((item, i) => difference(item, got[i], `${at}[${i}]`)).find(Boolean) ?? null;
  }
  if (isObject(expected)) {
    if (!isObject(got)) return `${at} is not an object`;
    return Object.keys(expected).map((key) => difference(expected[key], got[key], `${at}.${key}`)).find(Boolean) ?? null;
  }
  return Object.is(expected, got) ? null : `${at} differs`;
}

export function samplesOf(area: string): Sample[] {
  return JSON.parse(readFileSync(new URL(`../../../packages/hub-sdk/contract/${area}.json`, import.meta.url), 'utf8')) as Sample[];
}

/**
 * Runs every case of one file, each with a player of its own. Throws with all that failed. Returns how many ran.
 * `seed` may answer the ids of the people it made, and `learn` may add one that an answer brings.
 */
export function runSamples(
  pg: Pg,
  area: string,
  seed: (userId: string, given: Json) => Ids | void,
  learn: (ids: Ids, rpc: string, answer: Json) => void = () => undefined,
): number {
  const failures: string[] = [];
  const samples = samplesOf(area);
  assert.ok(samples.length > 0, `${area}.json has cases`);
  samples.forEach((sample, n) => {
    const calls: Call[] = [...(sample.steps ?? []), sample];
    const user = addUser(pg, `${area}_${n + 1}`);
    // A guest is an account with no email.
    if (!calls.some((call) => (call.as ?? sample.as) === 'guest')) withEmail(pg, user);
    const ids: Ids = { ...seed(user, sample.given ?? {}) };
    let seat: { game: string; sid: string } | null = null;
    for (const [i, call] of calls.entries()) {
      const as = call.as ?? sample.as;
      const game = call.game ?? sample.game ?? '';
      if (as === 'game' && seat?.game !== game) seat = { game, sid: openGameSession(pg, user, game) };
      const ctx = as === 'game' ? gameCtx(user, game, seat!.sid) : as === 'none' ? {} : hubCtx(user);
      let got: Json;
      try {
        got = pg.mod.call<Json>(call.rpc, ctx, realIds(written(call.request), ids) as Json);
      } catch (error) {
        got = { error: String((error as { message?: unknown }).message ?? error) };
      }
      const expected = realIds(call.answer, ids);
      const wrong = call.answer === undefined ? null : difference(expected, got);
      learn(ids, call.rpc, got);
      if (!wrong) continue;
      const where = call === sample ? wrong : `step ${i + 1} (${call.rpc}): ${wrong}`;
      failures.push(`${area}.json: ${sample.name}\n  ${where}\n  expected ${JSON.stringify(expected)}\n  got      ${JSON.stringify(got).slice(0, 1500)}`);
      break;
    }
  });
  assert.equal(failures.length, 0, `${failures.length} contract sample(s) failed on the server\n\n${failures.join('\n\n')}\n`);
  return samples.length;
}
