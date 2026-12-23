// Ticket QA (2026-12-01): input guards on the client Ticket RPCs.
// - tickets.earn / tickets.exchange refuse amounts that floor below 1 or overflow ::bigint.
// - session.event takes bodies up to 64 KB (boss replay logs), not 8 KB.
// - a peoples-bitcoin session can never earn, spend, sell or report an event from the client.
import assert from 'node:assert/strict';
import { loadModule } from './harness';

const U = '00000000-0000-4000-8000-0000000000a1';
const SID = '00000000-0000-4000-9000-0000000000a1';
const game = (id: string) => ({ userId: U, vars: { scope: 'game', game: id, sid: SID } });

function load(on: string[] = []) {
  const mod = loadModule();
  mod.nk.onSql(/FROM game\.server_flags/, (args) => (on.includes(String((args as unknown[])[0])) ? [{ result: JSON.stringify({ state: 'on', allowlist: [], percent: 0 }) }] : []));
  mod.nk.onSql(/game\.earn_tickets/, () => [{ result: JSON.stringify({ balance: 20, capped: false }) }]);
  mod.nk.onSql(/game\.exchange_tickets\(/, () => [{ result: JSON.stringify({ verse: 1, ticketsLeft: 0, balance: 0, receiptId: 'r', verseCapLeft: 49 }) }]);
  mod.nk.onSql(/game\.apply_event/, () => [{ result: JSON.stringify({}) }]);
  mod.nk.onSql(/game\.spend_tickets/, () => [{ result: JSON.stringify({ spent: 7, balance: 0 }) }]);
  mod.nk.onSql(/game\.sell_tickets/, () => [{ result: JSON.stringify({ credited: 2, balance: 2 }) }]);
  return mod;
}

function sqlFor(mod: ReturnType<typeof load>, fn: string) {
  return mod.nk.sqlCalls.filter((call) => call.sql.includes(`SELECT game.${fn}(`));
}

// Amounts.
{
  const mod = load();
  const earn = (amount: unknown, key: string) => mod.call<{ error?: string; balance?: number }>('tickets.earn', game('nobu'), { amount, reason: 'level_end', key });
  assert.equal(earn(0.5, 'a1').error, 'bad_amount', '0.5 floors to 0: refused, not a zero-credit success');
  assert.equal(earn(1e300, 'a2').error, 'bad_amount', '1e300 would overflow ::bigint');
  assert.equal(earn(1000001, 'a3').error, 'bad_amount');
  assert.equal(earn(-5, 'a4').error, 'bad_amount');
  assert.equal(earn('20', 'a5').error, 'bad_amount');
  assert.equal(sqlFor(mod, 'earn_tickets').length, 0);
  assert.equal(earn(20.7, 'a6').balance, 20);
  assert.equal(sqlFor(mod, 'earn_tickets')[0]?.args[3], 20, 'a fraction still floors');
  const exchange = (tickets: unknown, key: string) => mod.call<{ error?: string; verse?: number }>('tickets.exchange', game('nobu'), { tickets, key });
  assert.equal(exchange(1e300, 'x1').error, 'bad_amount');
  assert.equal(sqlFor(mod, 'exchange_tickets').length, 0);
  assert.equal(exchange(10, 'x2').verse, 1);
}

// session.event body size.
{
  const mod = load();
  const log = 'x'.repeat(30000);
  const big = mod.call<{ error?: string }>('session.event', game('sproto'), { eventId: 'sproto.boss_defeated', key: 'e1', data: { boss: 'sahil', elapsed: 60, log } });
  assert.equal(big.error, undefined, 'a 30 KB replay log reaches apply_event');
  assert.equal(sqlFor(mod, 'apply_event').length, 1);
  assert.equal(mod.call<{ error?: string }>('session.event', game('sproto'), { eventId: 'sproto.boss_defeated', key: 'e2', data: { log: 'x'.repeat(70000) } }).error, 'bad_json');
}

// People's Bitcoin: only its server creates or moves its Tickets. No flag row turns that off: not a
// missing row, not the retired trust_pb_server_economy set to 'off', not one set to 'on'.
for (const state of ['missing', 'off', 'on']) {
  const mod = load();
  if (state !== 'missing') mod.nk.onSql(/FROM game\.server_flags/, () => [{ result: JSON.stringify({ state, allowlist: [], percent: 0 }) }]);
  const pb = game('peoples-bitcoin');
  const shop = { game: 'peoples-bitcoin', shop_id: 'shop_terminal', item_id: 'item_rounds', packs: 1 };
  for (const reason of ['pb_drop', 'pb_bank', 'pb_sell', 'pb_lobby', 'pb_quest']) {
    assert.equal(mod.call<{ error?: string }>('tickets.earn', pb, { amount: 100, reason, key: `p-${reason}` }).error, 'server_reason', `${reason}, flag ${state}`);
  }
  assert.equal(mod.call<{ error?: string }>('tickets.sell', pb, { ...shop, key: 'p-sell' }).error, 'server_only', `sell, flag ${state}`);
  assert.equal(mod.call<{ error?: string }>('tickets.spend', pb, { ...shop, key: 'p-spend' }).error, 'server_only', `spend, flag ${state}`);
  assert.equal(mod.call<{ error?: string }>('session.event', pb, { eventId: 'pb.quest_complete', data: { questId: 'quest_tutorial' }, key: 'p-event' }).error, 'server_reason', `event, flag ${state}`);
  for (const fn of ['earn_tickets', 'sell_tickets', 'spend_tickets', 'apply_event']) assert.equal(sqlFor(mod, fn).length, 0, `${fn} was not reached, flag ${state}`);
}
{
  const mod = load();
  // Other games and PB's exchange are untouched.
  assert.equal(mod.call<{ balance?: number }>('tickets.earn', game('nobu'), { amount: 20, reason: 'level_end', key: 'p6' }).balance, 20);
  assert.equal(mod.call<{ verse?: number }>('tickets.exchange', game('peoples-bitcoin'), { tickets: 10, key: 'p7' }).verse, 1);
  // The PB world still banks through HubEconomy (the server path).
  const economy = mod.global.HubEconomy as { earn(nk: unknown, who: { userId: string; sid: string; game: string }, amount: number, reason: string, key: string): { error?: string; balance?: number } };
  assert.equal(economy.earn(mod.nk, { userId: U, sid: SID, game: 'peoples-bitcoin' }, 50, 'pb_drop', 'p8').balance, 20);
}

// docs/CONTRACTS.md, section 2: the SDK queues these five, and deletes the queued write on a code it does not
// know. A session problem or a server failure must therefore answer one of the codes it keeps the write for.
{
  const shop = { game: 'nobu', shop_id: 'shop', item_id: 'item', packs: 1 };
  const queued: Record<string, { body: Record<string, unknown>; sql: RegExp }> = {
    'session.event': { body: { eventId: 'nobu.ready', data: {} }, sql: /game\.apply_event/ },
    'tickets.earn': { body: { amount: 5, reason: 'level_end' }, sql: /game\.earn_tickets/ },
    'tickets.exchange': { body: { tickets: 10 }, sql: /game\.exchange_tickets\(/ },
    'tickets.spend': { body: shop, sql: /game\.spend_tickets/ },
    'tickets.sell': { body: shop, sql: /game\.sell_tickets/ },
  };
  for (const [rpc, { body, sql }] of Object.entries(queued)) {
    const answer = (ctx: Parameters<ReturnType<typeof load>['call']>[1], sqlAnswer?: () => { result: string }[]) => {
      const mod = loadModule();
      mod.nk.onSql(/FROM game\.server_flags/, () => []);
      if (sqlAnswer) mod.nk.onSql(sql, sqlAnswer);
      return mod.call<{ error?: string; status?: number }>(rpc, ctx, { ...body, key: 'q1' });
    };
    assert.equal(answer({ vars: { scope: 'game', game: 'nobu', sid: SID } }).error, 'unauthorized', rpc);
    for (const id of ['sproto-shooter', 'a-game-this-server-lacks']) assert.equal(answer(game(id)).error, 'not_game_session', `${rpc} ${id}`);
    assert.equal(answer(game('nobu'), () => [{ result: JSON.stringify({ error: 'session_closed' }) }]).error, 'session_closed', rpc);
    // A game id missing from game.game_ref, or a lock timeout: never a code that deletes the write.
    for (const text of ['violates foreign key constraint "game_beaten_game"', 'violates foreign key constraint "game_session_game"', 'canceling statement due to lock timeout']) {
      const failed = answer(game('nobu'), () => {
        throw new Error(text);
      });
      assert.deepEqual([failed.error, failed.status], ['rpc_failed', 500], `${rpc}: ${text}`);
    }
  }
}
console.log('ticket rpc guards ok');
