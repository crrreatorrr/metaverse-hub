// The lists of games the server used to carry by hand, against the registry that replaced them
// (registry/games.json -> GameRegistry -> game.game_ref).
//
// These are the values stored rows, tokens and boards depend on, copied from the code at f7994bf, the
// last commit that had them. Never edit a line here to make a test pass: a difference means the server
// now accepts, refuses or orders something it did not. When a game is added, append it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadModule, plain, presence } from './harness';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../../..');

const LIVE = ['hpos10i', 'nobu', 'peoples-bitcoin', 'sproto', 'sproto-fighter', 'sproto-arcade', 'sproto-coop-battle', 'sproto-open-world', 'sproto-racer'];
const OLD = {
  /** rpcs.ts GAMES and play_lease.ts GAMES: the ids a game session may carry. */
  sessionGames: [...LIVE, 'vcoin'],
  /** hub_match.ts GAMES (travel) and leaderboard.ts GAMES. */
  travelGames: LIVE,
  boardSessionGames: LIVE,
  /** hub_rpcs.ts, in answer order. */
  PRESENCE_GAMES: LIVE,
  /** rpcs.ts, in the Wallet tab's order. */
  WALLET_GAMES: ['hpos10i', 'nobu', 'peoples-bitcoin', 'sproto', 'sproto-fighter', 'sproto-arcade', 'sproto-shooter', 'sproto-coop-battle'],
  BOARD_GAME: {
    hpos10i_act_time: 'hpos10i',
    nobu_trial_time: 'nobu',
    pb_total_xp: 'peoples-bitcoin',
    sproto_wins: 'sproto',
    fighter_rating: 'sproto-fighter',
    coop_stage_clear_ms_v1: 'sproto-coop-battle',
  },
  BOARD_MODE: {
    hpos10i_act_time: 'asc',
    nobu_trial_time: 'asc',
    pb_total_xp: 'desc',
    sproto_wins: 'incr',
    fighter_rating: 'desc',
    coop_stage_clear_ms_v1: 'asc',
  },
  SERVER_BOARDS: ['fighter_rating', 'meta', 'sproto_wins'],
  /** hub_feedback.ts, in filter order. */
  PREFIX: [
    ['hub', 'HUB'],
    ['hpos10i', 'HPOS'],
    ['nobu', 'NOBU'],
    ['peoples-bitcoin', 'PB'],
    ['sproto', 'DUEL'],
    ['sproto-fighter', 'FIGHTER'],
    ['sproto-arcade', 'ARCADE'],
    ['sproto-coop-battle', 'COOP'],
    ['sproto-open-world', 'WORLD'],
    ['sproto-racer', 'RACER'],
  ],
  /** effects.ts */
  RELIC_GAME: {
    hpos10i_core: 'hpos10i',
    genesis_shard: 'peoples-bitcoin',
    cones_tip: 'nobu',
    tinubu_crown: 'sproto',
    tidebreaker_belt: 'sproto-fighter',
    breakwater_coin: 'sproto-arcade',
    marina_anchor: 'sproto-coop-battle',
    dragon_scale: 'sproto-shooter',
  },
  META_SQL: "WITH scored AS ( SELECT user_id, board_id, variant, value, rank() OVER (PARTITION BY board_id, variant ORDER BY"
    + " CASE WHEN board_id IN ('hpos10i_act_time', 'nobu_trial_time') THEN value END ASC,"
    + " CASE WHEN board_id IN ('pb_total_xp', 'sproto_wins') THEN value END DESC) AS rnk,"
    + ' count(*) OVER (PARTITION BY board_id, variant) AS n FROM game.ranked_score'
    + " WHERE board_id IN ('hpos10i_act_time', 'nobu_trial_time', 'pb_total_xp', 'sproto_wins')"
    + " AND NOT (board_id = 'hpos10i_act_time' AND variant = 'open')"
    + ' ), per_variant AS ('
    + ' SELECT user_id, board_id, round((1000::numeric * (n - rnk + 1)) / NULLIF(n, 0)) AS score FROM scored'
    + ' ), per_board AS ('
    + ' SELECT user_id, board_id, avg(score) AS score FROM per_variant GROUP BY user_id, board_id'
    + ' ), contrib AS ('
    + ' SELECT user_id, round(SUM(score))::bigint AS meta_value FROM per_board GROUP BY user_id'
    + ' ), upserted AS ('
    + ' INSERT INTO game.ranked_score (user_id, board_id, variant, value, meta, session_id, updated_at)'
    + " SELECT user_id, 'meta', '', meta_value, '{}'::jsonb, NULL, now() FROM contrib WHERE meta_value IS NOT NULL"
    + " ON CONFLICT (user_id, board_id, variant) DO UPDATE SET value = EXCLUDED.value, meta = '{}'::jsonb, session_id = NULL, updated_at = now()"
    + ' WHERE game.ranked_score.value IS DISTINCT FROM EXCLUDED.value'
    + ' RETURNING user_id)'
    + " SELECT jsonb_build_object('players', (SELECT count(*) FROM contrib), 'updated', (SELECT count(*) FROM upserted))::text AS result",
  META_DROP_SQL: "WITH removed AS ( DELETE FROM game.ranked_score AS m WHERE m.board_id = 'meta' AND NOT EXISTS ("
    + ' SELECT 1 FROM game.ranked_score AS s WHERE s.user_id = m.user_id'
    + " AND s.board_id IN ('hpos10i_act_time', 'nobu_trial_time', 'pb_total_xp', 'sproto_wins')"
    + " AND NOT (s.board_id = 'hpos10i_act_time' AND s.variant = 'open')"
    + ' ) RETURNING m.user_id)'
    + " SELECT jsonb_build_object('removed', (SELECT count(*) FROM removed))::text AS result",
};

/** The SQL lists in force before 0090, each from the last migration that wrote it. Frozen with 0090. */
const SQL_SESSION_GAMES = ['hpos10i', 'nobu', 'peoples-bitcoin', 'sproto', 'sproto-fighter', 'sproto-arcade', 'vcoin', 'sproto-shooter', 'sproto-coop-battle', 'sproto-open-world', 'sproto-racer'];
const SQL_LISTS: Record<string, string[]> = {
  game_session_game: SQL_SESSION_GAMES,
  auth_ticket_game: SQL_SESSION_GAMES,
  game_beaten_game: ['hpos10i', 'nobu', 'peoples-bitcoin', 'sproto', 'sproto-fighter', 'sproto-arcade', 'sproto-shooter', 'sproto-coop-battle'],
  item_rule_game: ['hpos10i', 'nobu', 'peoples-bitcoin', 'sproto'],
  ranked_score_board: ['hpos10i_act_time', 'nobu_trial_time', 'pb_total_xp', 'sproto_wins', 'meta', 'shooter_story_clear_ms_v1', 'coop_stage_clear_ms_v1'],
  play_lease_surface: ['hub', 'hpos10i', 'nobu', 'peoples-bitcoin', 'sproto', 'sproto-fighter', 'sproto-arcade', 'sproto-shooter', 'sproto-coop-battle', 'sproto-open-world', 'sproto-racer', 'vcoin'],
};

/** Ids no list ever held: a retired game's, the hub's, misspelt ones and keys every object inherits. */
const NEVER = ['', 'hub', 'pb', 'sproto-duel', 'SPROTO', 'constructor', 'toString', '__proto__', 'hasOwnProperty'];

interface Game { id: string; live: boolean; wallet: boolean; mature: boolean; seats: number; trust: string; relic: string; prefix: string }
interface Board { id: string; game: string; live: boolean; mode: string; server: boolean; feedsMeta: boolean }
interface Registry {
  GAMES: Game[];
  BOARDS: Board[];
  get(id?: string): Game | null;
  isLive(id?: string): boolean;
  isKnown(id?: string): boolean;
  canOpenSession(id?: string): boolean;
  liveIds(): string[];
  walletIds(): string[];
  relicGame(relic: string): string;
  board(id?: string): Board | null;
}

const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const hub = { userId: USER, vars: { scope: 'hub' } };
const session = (game: string) => ({ userId: USER, vars: { scope: 'game', game, sid: SID, ranked: '0' } });
type Answer = { error?: string; reason?: string; ok?: boolean };

const mod = loadModule();
const registry = mod.global.GameRegistry as Registry;
const known = registry.GAMES.map((game) => game.id);
const every = [...known, ...NEVER];
const accepted = (test: (id: string) => boolean) => every.filter(test).sort();
const sorted = (ids: readonly string[]) => [...ids].sort();

// The lookups. An inherited key is no game: the old object literals said it was.
{
  assert.deepEqual(plain(registry.liveIds()), LIVE);
  assert.deepEqual(accepted((id) => registry.isLive(id)), sorted(LIVE));
  assert.deepEqual(accepted((id) => registry.isKnown(id)), sorted(known));
  assert.deepEqual(accepted((id) => registry.canOpenSession(id)), sorted(OLD.sessionGames));
  assert.equal(registry.isKnown('sproto-shooter'), true, 'known, but retired');
  assert.equal(registry.canOpenSession('sproto-shooter'), false, 'retired: no session, though vcoin has one');
  for (const lookup of [registry.isLive, registry.isKnown, registry.canOpenSession]) assert.equal(lookup(undefined), false);
  assert.equal(registry.get('constructor'), null);
  assert.equal(registry.board('constructor'), null);
  assert.equal(registry.relicGame(''), '', 'games with no Relic do not answer for ""');
}

// Sessions: portal.enter, the in-game RPCs, session.claim. A retired or unknown id opens nothing.
{
  mod.nk.onSql(/epoch FROM now\(\)/, () => [{ ms: '1700000000000' }]);
  mod.nk.onSql(/claim_portal_rate/, () => [{ result: JSON.stringify({ ok: true }) }]);
  mod.nk.onSql(/open_portal/, () => [{ result: JSON.stringify({ exp: 1_700_000_060 }) }]);
  mod.nk.onSql(/hub_gate/, () => [{ result: '[]' }]);
  mod.nk.onSql(/FROM game\.verse_wallet/, () => [{ result: JSON.stringify({ balance: 0, earned: [] }) }]);
  // Scripted before the first call: the server caches a flag for five seconds.
  mod.nk.onSql('FROM game.server_flags', (args) => (args[0] === 'hub_exchange' ? [{ result: JSON.stringify({ state: 'on', allowlist: [], percent: 0 }) }] : []));
  mod.nk.onSql(/game\.claim_play_lease/, () => [{ result: JSON.stringify({ ok: true, leaseId: SID }) }]);
  assert.deepEqual(accepted((game) => mod.call<Answer>('portal.enter', hub, { game }).error !== 'bad_game'), sorted(OLD.sessionGames), 'portal.enter');
  assert.deepEqual(accepted((game) => mod.call<Answer>('save.get', session(game), {}).error !== 'not_game_session'), sorted(OLD.sessionGames), 'in-game RPCs');
  assert.deepEqual(accepted((game) => mod.call<Answer>('session.claim', session(game), {}).error !== 'not_game_session'), sorted(OLD.sessionGames), 'session.claim');
  assert.deepEqual(accepted((game) => 'ticketsCapLeft' in mod.call<object>('profile.get', session(game), {})), sorted(OLD.sessionGames), 'profile.get');
}

// Plaza: travel and presence.
{
  const match = mod.startMatch('hub', { shard: '7' });
  const who = presence(USER, 'player');
  match.join([who], { vars: { scope: 'hub' } });
  const traveling = () => (match.state as { slots: ({ game: string } | null)[] }).slots.find((slot) => slot)!.game;
  const taken = every.filter((game) => {
    match.loop([{ sender: who, opCode: 7, data: { game: '' } }]);
    assert.equal(traveling(), '');
    match.loop([{ sender: who, opCode: 7, data: { game } }]);
    return traveling() !== '';
  });
  assert.deepEqual(sorted(taken), sorted(OLD.travelGames));
  mod.nk.onSql(/count\(DISTINCT user_id\)/, []);
  const { counts } = mod.call<{ counts: Record<string, number> }>('hub.presence', hub, {});
  assert.deepEqual(Object.keys(counts), OLD.PRESENCE_GAMES);
}

// Wallets, in the Wallet tab's order: the export, and the ids tickets.balances asks for.
{
  assert.deepEqual(plain(registry.walletIds()), OLD.WALLET_GAMES);
  assert.deepEqual(plain((mod.global.HubRpc as { WALLET_GAMES: string[] }).WALLET_GAMES), OLD.WALLET_GAMES);
  mod.nk.sqlCalls.length = 0;
  try { mod.call('tickets.balances', hub, {}); } catch { /* the scripted database has no answer */ }
  assert.ok(mod.nk.sqlCalls.some((call) => call.args.includes(OLD.WALLET_GAMES.join(','))), 'tickets.balances asks for the same wallets');
  mod.nk.onSql(/exchange_tickets_hub/, () => [{ result: JSON.stringify({ gained: 1 }) }]);
  const refused = every.filter((game) => mod.call<Answer>('verse.exchange', hub, { game, tickets: 10, key: `k-${game}` }).error === 'bad_game');
  assert.deepEqual(sorted(refused), sorted(every.filter((id) => !OLD.WALLET_GAMES.includes(id))));
}

// Boards: which game, which order, who may write, and the meta rollup's exact SQL.
{
  const boards = mod.global.HubBoards as {
    gameOf(board: string): string;
    recomputeMeta(nk: unknown, logger: unknown): unknown;
    recordWin(nk: unknown, user: string, board: string, match: string): boolean;
  };
  const ids = [...registry.BOARDS.map((board) => board.id), 'meta', ...NEVER];
  const open = Object.keys(OLD.BOARD_GAME);
  assert.deepEqual(Object.fromEntries(ids.map((id) => [id, boards.gameOf(id)]).filter(([, game]) => game)), OLD.BOARD_GAME);
  assert.deepEqual(plain(Object.fromEntries(open.map((id) => [id, registry.board(id)!.mode]))), OLD.BOARD_MODE);
  assert.deepEqual(ids.filter((id) => mod.call<Answer>('score.submit', session('nobu'), { boardId: id, value: 1 }).reason === 'server_board').sort(), OLD.SERVER_BOARDS);
  assert.equal(mod.call<Answer>('score.submit', session('sproto-coop-battle'), { boardId: 'coop_stage_clear_ms_v1', value: 1 }).error, 'bad_board', 'the Coop board says bad_board, not server_board');
  for (const id of ['shooter_story_clear_ms_v1', ...NEVER]) assert.equal(mod.call<Answer>('score.submit', session('nobu'), { boardId: id, value: 1 }).error, 'bad_board', id);
  assert.deepEqual(accepted((game) => mod.call<Answer>('score.submit', session(game), { boardId: 'none', value: 1 }).error !== 'not_game_session'), sorted(OLD.boardSessionGames), 'score.submit sessions');

  const orders: Record<string, string> = {};
  mod.nk.onSql('WITH ranked AS', (args) => {
    orders[String(args[0])] = String(args[1]);
    return [{ result: JSON.stringify({ rows: [], me: null }) }];
  });
  const variants: Record<string, string> = { nobu_trial_time: '1', coop_stage_clear_ms_v1: (mod.global.CoopRewards as { BOSSES: string[] }).BOSSES[0]! };
  const unread = ids.filter((id) => mod.call<Answer>('leaderboard.top', hub, { boardId: id, variant: variants[id] }).error === 'bad_board');
  assert.deepEqual(unread, ['shooter_story_clear_ms_v1', ...NEVER], 'every other board can be read');
  assert.deepEqual(orders, { hpos10i_act_time: 'asc', nobu_trial_time: 'asc', pb_total_xp: 'desc', sproto_wins: 'desc', fighter_rating: 'desc', coop_stage_clear_ms_v1: 'asc', meta: 'desc' });

  mod.nk.onSql(/INSERT INTO game\.win_record/, () => [{ result: JSON.stringify({ recorded: true }) }]);
  const incr = ids.filter((id) => { try { return boards.recordWin(mod.nk, USER, id, 'm'); } catch { return false; } });
  assert.deepEqual(incr, ['sproto_wins']);

  mod.nk.onSql(/^WITH (scored|removed) AS/, () => [{ result: '{}' }]);
  mod.nk.sqlCalls.length = 0;
  boards.recomputeMeta(mod.nk, mod.logger);
  assert.deepEqual(mod.nk.sqlCalls.map((call) => call.sql), [OLD.META_SQL, OLD.META_DROP_SQL], 'byte for byte');
}

// Feedback: who may send, the note prefix, and the admin filter's order.
{
  const feedback = mod.global.HubFeedback as { games(): string[] };
  assert.deepEqual(plain(feedback.games()), OLD.PREFIX.map(([game]) => game));
  const prefixes: string[][] = [];
  mod.nk.onSql(/INSERT INTO game\.feedback_seq/, (args) => {
    prefixes.push([String(args[0]), String(args[1])]);
    return [{ public_id: 'X-0001' }];
  });
  // One account per note: an account may send six in ten minutes.
  ['hub', ...known].forEach((id, i) => {
    const userId = `aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, '0')}`;
    mod.nk.accounts.set(userId, { user: { userId, username: `player${i}` }, email: `p${i}@example.test` });
    mod.call('feedback.submit', { ...(id === 'hub' ? hub : session(id)), userId }, { note: 'x' });
  });
  assert.deepEqual(prefixes, OLD.PREFIX);
  mod.nk.accounts.set(USER, { user: { userId: USER, username: 'alice' }, email: 'alice@example.test' });
  assert.deepEqual(accepted((game) => mod.call<Answer>('feedback.can', session(game), {}).ok === true), sorted(OLD.PREFIX.map(([game]) => game)));
}

// Which game grants each Relic. A session never gets its own game's Relic effects.
{
  const { gameForRelic } = mod.global.HubEffects as { gameForRelic(relic: string): string };
  const relics = registry.GAMES.filter((game) => game.relic).map((game) => game.relic);
  assert.deepEqual(Object.fromEntries(relics.map((relic) => [relic, gameForRelic(relic)])), OLD.RELIC_GAME);
  for (const relic of NEVER) assert.equal(gameForRelic(relic), '');
}

// A Relic is in more lists than its game's row, each with its rules or its order. One missing from the
// claim CHECKs would fail in the database when the first player earns it, and one missing from the
// others would never be shown.
{
  const relics = sorted(registry.GAMES.filter((game) => game.relic).map((game) => game.relic));
  const statements = (mod.global.HubSchema as { all(): { statements: string[] }[] }).all().flatMap((row) => plain(row.statements)).join('\n');
  const quoted = (list: string) => [...list.matchAll(/["']([a-z0-9_]+)["']/g)].map((m) => m[1]!).sort();
  for (const name of ['relic_claim_known', 'relic_claim_pending_known']) {
    const lists = [...statements.matchAll(new RegExp(`${name} CHECK \\(\\s*relic_id IN \\(([^)]*)\\)`, 'g'))];
    assert.deepEqual(quoted(lists.at(-1)![1]!), relics, `${name} as last written: a new Relic needs a migration`);
  }
  const match = readFileSync(join(repoRoot, 'server/modules/src/hub_match.ts'), 'utf8');
  assert.deepEqual(quoted(/var RELIC_ORDER = \[([^\]]*)\]/.exec(match)![1]!), relics, 'RELIC_ORDER in hub_match.ts');
  assert.deepEqual(quoted(/AND relic_id IN \(([^)]*)\)/.exec(match)![1]!), relics, 'the Relic query in hub_match.ts');
  const sdk = readFileSync(join(repoRoot, 'packages/hub-sdk/src/types.ts'), 'utf8');
  assert.deepEqual(quoted(/export const RELIC_IDS = \[([^\]]*)\]/.exec(sdk)![1]!), relics, 'RELIC_IDS in the SDK');
}

// The registry against what InitModule registers, both ways, and against the seat counts in code.
{
  const file = JSON.parse(readFileSync(join(repoRoot, 'registry/games.json'), 'utf8')) as {
    games: { id: string; status: string; seats?: number; online?: { match: string; create?: string; join?: string; resume?: string } | null }[];
  };
  const live = file.games.filter((game) => game.status === 'live');
  assert.deepEqual(live.map((game) => game.id), LIVE);
  const online = live.flatMap((game) => game.online ?? []);
  // The rooms of Open World show other players in a single-player game. Nobody is matched or seated in them, so
  // the registry has `online: null` and one seat for it.
  assert.deepEqual([...mod.registered.matches.keys()].filter((name) => name !== 'hub' && name !== 'open_world').sort(), online.map((entry) => entry.match).sort());
  const rpcs = online.flatMap((entry) => [entry.create, entry.join, entry.resume].filter((name) => name !== undefined));
  assert.deepEqual([...mod.registered.rpcs.keys()].filter((name) => /[._](create|join|resume)$/.test(name) && !/^(hub|recovery|party|openworld)\./.test(name)).sort(), rpcs.sort());

  // These three run on the hub's shared RPCs alone and have never had a HubGames.register.
  const listed = plain((mod.global.HubGames as { list(): string[] }).list());
  assert.deepEqual(LIVE.filter((id) => !listed.includes(id)), ['hpos10i', 'nobu', 'peoples-bitcoin']);
  assert.deepEqual(listed.filter((id) => !LIVE.includes(id)), [], 'nothing registers a game the registry does not have live');

  const seats = Object.fromEntries(registry.GAMES.map((game) => [game.id, game.seats]));
  assert.equal(seats['sproto-coop-battle'], (mod.global.CoopProto as { MAX_SEATS: number }).MAX_SEATS);
  assert.equal(seats['sproto-racer'], (mod.global.RacerProto as { SEATS: number }).SEATS);
  assert.equal(seats['sproto-arcade'], (mod.global.ArcadeCoop as { SEATS: number }).SEATS);
  assert.equal(seats['peoples-bitcoin'], 100);
}

// 0090: the rows it inserts are the lists that were in force, and nothing else in the database changes.
{
  const all = plain((mod.global.HubSchema as { all(): { id: string; statements: string[] }[] }).all());
  const at = all.findIndex((row) => row.id === '0090_game_ref');
  assert.ok(at > all.findIndex((row) => row.id === '0089_coop_same_day_best_time'));
  const before = all.slice(0, at).flatMap((row) => row.statements);
  const statements = all[at]!.statements;
  const ids = (list: string) => [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]!);

  for (const [name, want] of Object.entries(SQL_LISTS)) {
    const lists = [...before.join('\n').matchAll(new RegExp(`${name} CHECK \\(\\s*\\w+ IN \\(([^)]*)\\)`, 'g'))];
    assert.deepEqual(ids(lists.at(-1)![1]!), want, `${name} as last written before 0090`);
  }

  const rows = (table: string) => statements.find((sql) => sql.startsWith(`INSERT INTO game.${table} `))!;
  const games = [...rows('game_ref').matchAll(/\('([^']+)', (true|false)\)/g)].map((m) => ({ id: m[1]!, wallet: m[2] === 'true' }));
  assert.deepEqual(games.map((row) => row.id), SQL_SESSION_GAMES);
  assert.deepEqual(games.filter((row) => row.wallet).map((row) => row.id), OLD.WALLET_GAMES);
  const boards = ids(rows('board_ref').replace(/^[^V]*VALUES/, ''));
  assert.deepEqual(sorted(boards), sorted(SQL_LISTS.ranked_score_board!));
  assert.deepEqual(sorted(SQL_LISTS.play_lease_surface!), sorted(['hub', ...SQL_SESSION_GAMES]), "claim_play_lease's rule: the hub or any game");
  for (const row of games) assert.equal(registry.get(row.id)?.wallet, row.wallet, `${row.id} is still in the registry, with the same wallet`);
  for (const id of boards) assert.equal(registry.board(id) !== null, id !== 'meta', id);

  // Each function is the body last in force with only its list replaced.
  const define = (list: string[], name: string) => list.filter((sql) => sql.startsWith(`CREATE OR REPLACE FUNCTION game.${name}(`)).at(-1)!;
  const swaps: Record<string, [list: RegExp, times: number, lookup: string]> = {
    claim_play_lease: [/p_surface NOT IN \('hub',[^)]*\)/g, 1, "p_surface <> 'hub' AND NOT EXISTS (SELECT 1 FROM game.game_ref WHERE id = p_surface)"],
    exchange_tickets_hub: [/p_game_id NOT IN \([^)]*\)/g, 1, 'NOT EXISTS (SELECT 1 FROM game.game_ref WHERE id = p_game_id AND wallet)'],
    buy_pet_tickets: [/game_id IN \(\s*'hpos10i'[^)]*\)/g, 3, 'game_id IN (SELECT id FROM game.game_ref WHERE wallet)'],
  };
  for (const [name, [list, times, lookup]] of Object.entries(swaps)) {
    const was = define(before, name);
    const lists = [...was.matchAll(list)].map((m) => sorted(ids(m[0])));
    const want = name === 'claim_play_lease' ? SQL_LISTS.play_lease_surface! : OLD.WALLET_GAMES;
    assert.deepEqual(lists, Array.from({ length: times }, () => sorted(want)), `${name}'s list before 0090`);
    const words = (sql: string) => sql.replace(/\s+/g, ' ');
    assert.equal(words(define(statements, name)), words(was.replace(list, () => lookup)), `${name} changes only its list`);
  }

  // A boot that cannot get a lock gives up, and later migrations do not inherit the limit.
  assert.equal(statements[0], "SET LOCAL lock_timeout = '10s'");
  assert.equal(statements.at(-1), 'SET LOCAL lock_timeout = DEFAULT');
  assert.equal(statements.filter((sql) => /^ALTER TABLE .* ADD CONSTRAINT/.test(sql) && !/ NOT VALID$/.test(sql)).length, 0, 'no table is scanned under the lock');

  // What server/test/dup/migrations.ts needs (it runs in CI only): it finds the id and the statements
  // in the source, replays them on a database that has them, drops the constraints by their old names,
  // and knows every game_id and bucket column.
  const source = readFileSync(join(repoRoot, 'server/modules/src/games/hub_game_ref.ts'), 'utf8');
  assert.match(source, /HubSchema\.register\(\s*\{\s*id:\s*"0090_game_ref"/);
  assert.equal(source.includes('${'), false);
  for (const sql of statements) {
    if (/^CREATE TABLE/.test(sql)) {
      assert.match(sql, /^CREATE TABLE IF NOT EXISTS /);
      assert.doesNotMatch(sql, /\b(game_id|bucket)\b/);
    } else if (/^INSERT/.test(sql)) assert.match(sql, /ON CONFLICT \(id\) DO NOTHING$/);
    else if (/ADD CONSTRAINT/.test(sql)) {
      const [, table, name] = /^ALTER TABLE (\S+) ADD CONSTRAINT (\w+) FOREIGN KEY/.exec(sql)!;
      assert.ok(name! in SQL_LISTS, `${name} is an old name`);
      assert.equal(statements[statements.indexOf(sql) - 1], `ALTER TABLE ${table} DROP CONSTRAINT IF EXISTS ${name}`);
    }
  }
}

// GameRef.sync: the whole registry goes in, straight after the migrations; a failure stops the boot,
// as a failed migration does.
{
  const booted = loadModule();
  const calls = booted.nk.sqlCalls;
  const schema = calls.findIndex((call) => call.sql.includes('DO $hub_lock$'));
  const sync = calls[schema + 1]!;
  assert.match(sync.sql, /INSERT INTO game\.game_ref/);
  assert.doesNotMatch(sync.sql, /\bDELETE\b|wallet = false/);
  assert.deepEqual(plain(sync.args), [known.join(','), OLD.WALLET_GAMES.join(','), registry.BOARDS.map((board) => board.id).join(',')]);

  assert.throws(() => loadModule({ sql: [[/INSERT INTO game\.game_ref AS g/, () => { throw new Error('connection lost'); }]] }), /connection lost/);
}

console.log('game registry ok');
