// H0: sproto-coop-battle is registered with no client earn or leaderboard. It is a Bar cabinet
// game (no plaza portal). It cannot mint Tickets or scores from the client, and 0039 itself grants
// no Relic. Its Relic (Marina Anchor) comes from 0045; see server/test/games/stage_relics.test.ts.
// 0039 also widened the checks for sproto-shooter, which is no longer a game here: the checks
// still allow the id, but no portal, session or travel accepts it. vcoin stays on the session and
// ticket checks. Sproto Open World (0077, a ring beside the Range)
// and Sproto Racer (0081, a ring past Open World) go through the same portal, redeem, no-earn
// and travel paths. Their own files are server/test/games/sproto_open_world.test.ts and
// server/test/games/sproto_racer.test.ts.
// server/test/unit/run.ts globs this file; it does not need its own runner entry.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GAME_URLS } from '../../../apps/hub/src/games';
import { LIVE_GAMES } from '../../../apps/hub/src/registry.gen';
import { loadModule, plain, presence, type Presence } from './harness';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../../..');

const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const NOW = 1_700_000_000_000;
const KEPT = ['hpos10i', 'nobu', 'peoples-bitcoin', 'sproto', 'sproto-fighter', 'sproto-arcade', 'vcoin'];
const ADDED = ['sproto-coop-battle'];
/** In 0039's checks, with no game behind it now. */
const RETIRED = 'sproto-shooter';
/** Registered after 0039 with no Relic: 0077 widens its session and ticket checks. */
const LATER = ['sproto-open-world'];
/** Registered after 0077 with no Relic of its own: 0081 widens its session and ticket checks. */
const RACER = ['sproto-racer'];

const mod = loadModule();
mod.nk.onSql(/epoch FROM now\(\)/, () => [{ ms: String(NOW) }]);
mod.nk.onSql(/claim_portal_rate/, () => [{ result: JSON.stringify({ ok: true }) }]);
mod.nk.onSql(/open_portal/, () => [{ result: JSON.stringify({ exp: 1_700_000_060 }) }]);
mod.nk.onSql(/hub_gate/, () => [{ result: '[]' }]);

interface TicketRow {
  hash: string;
  userId: string;
  game: string;
  sessionId: string;
  ranked: boolean;
  used: boolean;
  expiresAt: number;
}
const tickets: TicketRow[] = [];

mod.nk.onSql((sql) => sql.includes('UPDATE game.auth_ticket SET used_at'), (args) => {
  const hash = String(args[0]);
  const row = tickets.find((ticket) => ticket.hash === hash && !ticket.used && ticket.expiresAt > NOW);
  if (!row) return [];
  row.used = true;
  return [{ user_id: row.userId, game: row.game, session_id: row.sessionId, ranked: row.ranked ? 't' : 'f' }];
});
mod.nk.onSql((sql) => sql.includes('UPDATE game.game_session SET ticket_redeemed_at'), () => [{ result: '1' }]);
mod.nk.onSql(/earn_tickets/, () => [{ result: JSON.stringify({ error: 'unknown_reason' }) }]);
mod.nk.onSql(/apply_event/, () => [{ result: JSON.stringify({}) }]);

function issue(game: string, opts: { userId?: string; expiresAt?: number } = {}): string {
  const secret = `ticket-${game}-${tickets.length}-${opts.userId ?? USER}`;
  const hash = createHash('sha256').update(secret, 'utf8').digest('hex');
  tickets.push({
    hash,
    userId: opts.userId ?? USER,
    game,
    sessionId: SID,
    ranked: false,
    used: false,
    expiresAt: opts.expiresAt ?? NOW + 60_000,
  });
  return secret;
}

function redeem(secret: string, game: string): { id: string; game: string; userId: string } {
  const HubRpc = mod.global.HubRpc as {
    beforeAuthenticateCustom: (
      ctx: unknown,
      logger: unknown,
      nk: unknown,
      data: { account: { id: string; vars: { game: string } } },
    ) => { account: { id: string; vars: { game: string; scope: string; sid: string } } };
  };
  const data = { account: { id: `t:${secret}`, vars: { game } } };
  const out = HubRpc.beforeAuthenticateCustom({}, mod.logger, mod.nk, data);
  const id = out.account.id;
  assert.ok(id.startsWith('hub:'), id);
  return { id, game: out.account.vars.game, userId: id.slice(4) };
}

function unauthenticated(fn: () => void): void {
  assert.throws(fn, (error: unknown) => {
    const message = error && typeof error === 'object' && 'message' in error ? String((error as { message: unknown }).message) : String(error);
    return message.includes('unauthenticated');
  });
}

const hub = { userId: USER, vars: { scope: 'hub' } };
const gameSession = (game: string) => ({ userId: USER, vars: { scope: 'game', game, sid: SID, ranked: '0' } });

// Migration 0039 keeps every current id, including vcoin, and does not mint. Later Relic rules are 0045.
{
  const HubSchema = mod.global.HubSchema as { all(): { id: string; statements: string[] }[] };
  const all = plain(HubSchema.all());
  const ids = all.map((row) => row.id);
  assert.ok(ids.includes('0037_hub_life_medal'));
  assert.equal(ids.some((id) => id.startsWith('0036_')), false);
  assert.equal(ids.some((id) => id.startsWith('0038_')), false);
  const migration = all.find((row) => row.id === '0039_sproto_shooter_coop');
  assert.ok(migration, 'migration 0039 registered');
  assert.ok(ids.indexOf('0039_sproto_shooter_coop') > ids.indexOf('0037_hub_life_medal'));
  const sql = migration.statements.join('\n');
  for (const id of [...KEPT, ...ADDED, RETIRED]) {
    assert.match(sql, new RegExp(`'${id}'`));
  }
  assert.match(sql, /game_session_game CHECK \(game_id IN \([^)]*'vcoin'[^)]*'sproto-shooter'[^)]*'sproto-coop-battle'\)\)/);
  assert.match(sql, /auth_ticket_game CHECK \(game_id IN \([^)]*'vcoin'[^)]*'sproto-coop-battle'\)\)/);
  assert.equal(sql.includes('game_beaten'), false);
  assert.equal(sql.includes('event_rule'), false);
  assert.equal(sql.includes('relic'), false);
  assert.equal(sql.includes('tickets'), false);
  assert.equal(sql.includes('ranked_score'), false);
  const coop = mod.global.SprotoCoopBattle as { GAME_ID: string; ENTRY: string };
  assert.equal(coop.GAME_ID, 'sproto-coop-battle');
  assert.equal(coop.ENTRY, 'cabinet');
  const listed = plain((mod.global.HubGames as { list(): string[] }).list());
  assert.equal(listed.includes(RETIRED), false);
  assert.ok(listed.includes('sproto-open-world'));
  assert.ok(listed.includes('sproto-racer'));
  const world = all.find((row) => row.id === '0077_sproto_open_world');
  assert.ok(world, 'migration 0077 registered');
  assert.ok(ids.indexOf('0077_sproto_open_world') > ids.indexOf('0039_sproto_shooter_coop'));
  for (const id of [...KEPT, ...ADDED, RETIRED, ...LATER]) assert.match(world.statements.join('\n'), new RegExp(`'${id}'`));
  const racer = all.find((row) => row.id === '0081_sproto_racer');
  assert.ok(racer, 'migration 0081 registered');
  assert.equal(ids.filter((id) => id.startsWith('0081_')).length, 1);
  assert.ok(ids.indexOf('0081_sproto_racer') > ids.indexOf('0080_feedback_run_live'));
  assert.ok(ids.indexOf('0081_sproto_racer') > ids.indexOf('0077_sproto_open_world'));
  for (const id of [...KEPT, ...ADDED, RETIRED, ...LATER, ...RACER]) assert.match(racer.statements.join('\n'), new RegExp(`'${id}'`));
  assert.ok(listed.includes('sproto-coop-battle'));
  assert.equal(listed.filter((id) => id === 'sproto-coop-battle').length, 1);
}

// Cabinet vs ring in the URL contract. Coop is a cabinet choice. No entry names sproto-shooter.
{
  const pages = Object.fromEntries(GAME_URLS.map(({ id, slug, env, entry }) => [id, [slug, env, entry]]));
  assert.equal(RETIRED in pages, false);
  assert.deepEqual(pages['sproto-coop-battle'], ['sproto-coop-battle', 'VITE_GAME_URL_SPROTO_COOP_BATTLE', 'cabinet']);
  assert.deepEqual(pages['sproto-fighter'], ['sproto-fighter', 'VITE_GAME_URL_SPROTO_FIGHTER', 'cabinet']);
  assert.deepEqual(pages['sproto-arcade'], ['sproto-arcade', 'VITE_GAME_URL_SPROTO_ARCADE', 'cabinet']);
  assert.deepEqual(pages['sproto-open-world'], ['sproto-open-world', 'VITE_GAME_URL_SPROTO_OPEN_WORLD', 'ring']);
  assert.deepEqual(pages['sproto-racer'], ['sproto-racer', 'VITE_GAME_URL_SPROTO_RACER', 'ring']);
  // The cabinet's games in picker order.
  const cabinet = LIVE_GAMES.filter((game) => game.entry === 'cabinet').sort((x, y) => x.order - y.order);
  assert.deepEqual(cabinet.map(({ id, name }) => [id, name]), [
    ['sproto-arcade', 'Sproto Arcade'],
    ['sproto-fighter', 'Sproto Fighter'],
    ['sproto-coop-battle', 'Sproto Coop Battle'],
  ]);
  // Where the rings stand. Read as text: the plaza's config needs the built SDK, and apps/hub/test/registry.test.ts
  // checks every ring and cabinet row it makes. None of the cabinet's games has a ring.
  const plaza = readFileSync(join(repoRoot, 'apps/hub/src/realms/plaza/config.ts'), 'utf8');
  assert.equal(plaza.includes(RETIRED), false);
  const rings = plaza.slice(plaza.indexOf('const RING_PLACES'), plaza.indexOf('};', plaza.indexOf('const RING_PLACES')));
  const places = [...rings.matchAll(/^ {2}'?([a-z0-9-]+)'?: \{ place: '([^']+)', angle: (.+) \},$/gm)].map((m) => [m[1], m[2], m[3]]);
  assert.deepEqual(places.map(([id]) => id).sort(), ['hpos10i', 'nobu', 'peoples-bitcoin', 'sproto', ...LATER, ...RACER]);
  // Open World: one ring on the fifth slot's avenue. Racer: the next one along.
  assert.deepEqual(places.filter(([id]) => id === 'sproto-open-world'), [['sproto-open-world', 'Sproutvale', 'BAR_ANGLE - OPEN_WORLD_ARC / PORTAL_DISTANCE']]);
  assert.deepEqual(places.filter(([id]) => id === 'sproto-racer'), [['sproto-racer', 'The Paddock', 'BAR_ANGLE - (OPEN_WORLD_ARC + RACER_ARC) / PORTAL_DISTANCE']]);
  for (const [id, name] of [['sproto-open-world', 'Sproto Open World'], ['sproto-racer', 'Sproto Racer']]) assert.equal(LIVE_GAMES.find((game) => game.id === id)?.name, name);
}

// Portal tickets open for the new ids and for vcoin. Unknown ids still fail.
{
  assert.equal((mod.call('portal.enter', hub, { game: 'nope' }) as { error?: string }).error, 'bad_game');
  assert.equal((mod.call('portal.enter', hub, { game: 'sproto-duel' }) as { error?: string }).error, 'bad_game');
  assert.equal((mod.call('portal.enter', hub, { game: RETIRED }) as { error?: string }).error, 'bad_game');
  for (const game of [...ADDED, ...LATER, ...RACER, 'vcoin', 'sproto']) {
    const opened = mod.call('portal.enter', hub, { game, ranked: false }) as { ticket?: string; error?: string };
    assert.ok(opened.ticket, `${game} ${JSON.stringify(opened)}`);
    const insert = mod.nk.sqlCalls.filter((call) => call.kind === 'exec' && call.sql.includes('INSERT INTO game.auth_ticket')).at(-1);
    assert.equal(insert?.args[2], game);
  }
}

// Redeem once. Wrong game, wrong account, expiry, and replay do not open a session.
// A ticket row naming sproto-shooter (one issued before it left) opens nothing.
{
  unauthenticated(() => redeem(issue(RETIRED), RETIRED));
  for (const game of [...KEPT, ...ADDED, ...LATER, ...RACER]) {
    const secret = issue(game);
    const first = redeem(secret, game);
    assert.equal(first.userId, USER);
    assert.equal(first.game, game);
    unauthenticated(() => redeem(secret, game));

    const foreign = issue(game);
    unauthenticated(() => redeem(foreign, game === 'sproto' ? 'nobu' : 'sproto'));
    unauthenticated(() => redeem(foreign, game));

    const expired = issue(game, { expiresAt: NOW - 1000 });
    unauthenticated(() => redeem(expired, game));
    assert.equal(tickets.find((row) => row.hash === createHash('sha256').update(expired).digest('hex'))?.used, false);

    const owned = issue(game, { userId: OTHER });
    const asOwner = redeem(owned, game);
    assert.equal(asOwner.userId, OTHER);
    assert.notEqual(asOwner.id, `hub:${USER}`);
  }
}

// No earn and no score board for the new ids. Another game's boss event grants nothing here.
{
  for (const game of [...ADDED, ...LATER, ...RACER]) {
    const earned = mod.call('tickets.earn', gameSession(game), { key: 'k1', amount: 20, reason: 'boss' }) as { error?: string; balance?: number };
    assert.equal(earned.error, 'unknown_reason');
    assert.equal(earned.balance, undefined);
    const event = mod.call('session.event', gameSession(game), { eventId: 'sproto.boss_defeated', key: 'k2', data: { boss: 'sahil', elapsed: 60 } }) as { granted?: string; tickets?: number };
    assert.equal(event.granted, undefined);
    assert.equal(event.tickets, undefined);
    const coopBoard = mod.call('score.submit', gameSession(game), { boardId: 'coop_stage_clear_ms_v1', value: 10, meta: {} }) as { error?: string };
    assert.equal(coopBoard.error, 'bad_board');
  }
}

// Travel allowlist accepts the new ids and still rejects an unknown or retired one.
{
  const m = mod.startMatch('hub', { shard: '9' });
  const who: Presence = presence(USER, 'player');
  assert.equal(m.joinAttempt(who, { vars: { scope: 'hub' } }).accept, true);
  m.join([who], { vars: { scope: 'hub' } });
  m.loop([{ sender: who, opCode: 7, data: { game: 'sproto-coop-battle' } }]);
  let upd = m.dispatcher.sent<{ upd: { g: string }[] }>(4);
  assert.equal(upd.at(-1)?.body.upd[0]?.g, 'sproto-coop-battle');
  m.dispatcher.clear();
  m.loop([{ sender: who, opCode: 7, data: { game: 'not-a-game' } }]);
  assert.equal(m.dispatcher.sent(4).length, 0);
  const state = m.state as { slots: ({ game: string } | null)[] };
  assert.equal(state.slots.find((slot) => slot)?.game, 'sproto-coop-battle');
  m.dispatcher.clear();
  m.loop([{ sender: who, opCode: 7, data: { game: RETIRED } }]);
  assert.equal(m.dispatcher.sent(4).length, 0);
  m.loop([{ sender: who, opCode: 7, data: { game: 'sproto-open-world' } }]);
  upd = m.dispatcher.sent<{ upd: { g: string }[] }>(4);
  assert.equal(upd.at(-1)?.body.upd[0]?.g, 'sproto-open-world');
  m.loop([{ sender: who, opCode: 7, data: { game: 'sproto-racer' } }]);
  upd = m.dispatcher.sent<{ upd: { g: string }[] }>(4);
  assert.equal(upd.at(-1)?.body.upd[0]?.g, 'sproto-racer');
}

console.log('game registration ok');
