// Plays the contract samples (packages/hub-sdk/contract/*.json) against the built server module on Postgres.
// packages/hub-sdk/test/contract.test.ts plays the same files on the mock hub and holds the format: who calls,
// what "*", null and { "$text": n } mean, and one game session at a time.
import { seedTickets, uuid, type Pg } from './rig';

type Json = Record<string, unknown>;
type Caller = 'hub' | 'game' | 'guest' | 'none';

export interface Call { rpc: string; as?: Caller; game?: string; request: Json; answer?: Json }
export interface Sample extends Call { name: string; as: Caller; given?: Json; steps?: Call[]; answer: Json }

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The request as it is sent: `{ "$text": n }` becomes the letter x, n times. */
function written(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(written);
  if (!isObject(value)) return value;
  if (typeof value.$text === 'number') return 'x'.repeat(value.$text);
  return Object.fromEntries(Object.entries(value).map(([key, field]) => [key, written(field)]));
}

/** Where `got` is not what `expected` says, or null. */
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

// ---------------------------------------------------------------- what is true before a case

type Put = (pg: Pg, user: string, value: never) => void;
/** `given.player`. An area with a key of its own adds a line. */
const PLAYER: Record<string, Put> = {
  name: (pg, user, name: string) => void pg.run('UPDATE users SET username = $2 WHERE id = $1::uuid', [user, name]),
  guest: () => undefined, // The account is made without an email, see newPlayer.
  matureOk: (pg, user, ok: boolean) => void (ok && pg.run('INSERT INTO game.account_identity (user_id, mature_ok_at) VALUES ($1::uuid, now())', [user])),
  verse: (pg, user, verse: number) => void pg.run(`INSERT INTO game.verse_wallet (user_id, balance) VALUES ($1::uuid, $2);
    INSERT INTO game.verse_ledger (event_id, user_id, delta, balance_after, source) VALUES (gen_random_uuid(), $1::uuid, $2, $2, 'seed')`, [user, verse]),
  tickets: (pg, user, tickets: Record<string, number>) => Object.entries(tickets).forEach(([game, amount]) => amount > 0 && seedTickets(pg, user, game, amount)),
  items: (pg, user, items: string[]) => items.forEach((id) => pg.run(`
    WITH r AS (INSERT INTO game.relic_claim (user_id, relic_id, session_id, event_id)
      SELECT $1::uuid, $2, gen_random_uuid(), gen_random_uuid() WHERE EXISTS (SELECT 1 FROM game.event_rule WHERE relic_id = $2) RETURNING event_id),
    l AS (INSERT INTO game.item_ledger (event_id, user_id, op, item_id, source, ref_id)
      SELECT COALESCE((SELECT event_id FROM r), gen_random_uuid()), $1::uuid, CASE WHEN EXISTS (SELECT 1 FROM r) THEN 'grant_relic' ELSE 'grant_item' END, $2, 'seed', gen_random_uuid() RETURNING ref_id)
    INSERT INTO game.item_owned (user_id, item_id, source, ref_id) SELECT $1::uuid, $2, 'event', ref_id FROM l WHERE NOT EXISTS (SELECT 1 FROM r)`, [user, id])),
  saves: (pg, user, saves: Record<string, Json>) => Object.entries(saves).forEach(([game, data]) =>
    (pg.mod.nk.storageWrite as (rows: unknown[]) => unknown)([{ collection: (pg.mod.global.HubRpc as { SAVE_COLLECTION: string }).SAVE_COLLECTION, key: game, userId: user, value: { data, updatedAt: Date.now() }, permissionRead: 1, permissionWrite: 0 }])),
};

/** The parts of `given` that have no line above. A sample with one cannot run here. */
export function missingSeeds(given: Json = {}): string[] {
  const player = isObject(given.player) ? given.player : {};
  return [...Object.keys(given).filter((key) => key !== 'player').map((key) => `given.${key}`), ...Object.keys(player).filter((key) => !(key in PLAYER)).map((key) => `given.player.${key}`)];
}

let players = 0;
function newPlayer(pg: Pg, given: Json, guest: boolean): string {
  players += 1;
  const id = uuid(6);
  const name = `sample_${players}`;
  const fields = isObject(given.player) ? given.player : {};
  // One name can be in many samples: the player who had it before is done.
  if (fields.name) pg.run("UPDATE users SET username = 'was_' || left(id::text, 8) || right(id::text, 8) WHERE username = $1", [fields.name]);
  pg.run('INSERT INTO users (id, username, email) VALUES ($1::uuid, $2, $3)', [id, name, guest ? null : `${name}@example.test`]);
  for (const [key, value] of Object.entries(fields)) PLAYER[key]!(pg, id, value as never);
  pg.mod.nk.accounts.set(id, { user: { userId: id, username: String(fields.name ?? name) }, ...(guest ? {} : { email: `${name}@example.test` }) });
  return id;
}

// ---------------------------------------------------------------- playing one case

/** Runs one case with a player of its own. Returns what went wrong, or null. */
export function play(pg: Pg, sample: Sample): string | null {
  const calls: Call[] = [...(sample.steps ?? []), sample];
  const given = sample.given ?? {};
  const guest = calls.some((call) => (call.as ?? sample.as) === 'guest') || (isObject(given.player) && given.player.guest === true);
  // Boards are the one thing players share: a sample's list has only its own player's row.
  pg.run('DELETE FROM game.score_best; DELETE FROM game.ranked_score');
  const user = newPlayer(pg, given, guest);
  const login = () => ({ auth_at: String(Math.floor(Date.now() / 1000)) });
  const hub = () => ({ userId: user, vars: { scope: 'hub', ...login() } });
  let seat: { game: string; ctx: { userId: string; vars: Record<string, string> } } | null = null;

  /** A game's page: through the portal and the log-in hook, as a browser does it. */
  function enter(game: string): NonNullable<typeof seat> {
    const { ticket, error } = pg.mod.call<{ ticket?: string; error?: string }>('portal.enter', hub(), { game, ranked: false });
    if (!ticket) throw new Error(`the portal to ${game} did not open: ${error}`);
    const { account } = pg.mod.before('registerBeforeAuthenticateCustom', {}, { account: { id: `t:${ticket}`, vars: { game } }, create: false }) as { account: { id: string; vars: Record<string, string> } };
    if (account.id !== `hub:${user}`) throw new Error(`the ticket logged in ${account.id}`);
    return { game, ctx: { userId: user, vars: JSON.parse(JSON.stringify(account.vars)) as Record<string, string> } };
  }

  for (const [i, call] of calls.entries()) {
    const as = call.as ?? sample.as;
    const game = call.game ?? sample.game;
    if (as === 'game' && seat?.game !== game) seat = enter(game!);
    const ctx = as === 'none' ? {} : as === 'game' ? seat!.ctx : hub();
    const got = JSON.parse(JSON.stringify(pg.mod.call(call.rpc, ctx, written(call.request)))) as Json;
    const wrong = call.answer === undefined ? null : difference(call.answer, got);
    if (wrong) return `${call === sample ? '' : `step ${i + 1} (${call.rpc}): `}${wrong}\n    expected ${JSON.stringify(call.answer)}\n    got      ${JSON.stringify(got).slice(0, 600)}`;
  }
  return null;
}
