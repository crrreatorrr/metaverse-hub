/**
 * Attacks: a browser holding a real People's Bitcoin game token tries to make Tickets, Relics, pets
 * and the V Coin over HTTP. `call` here is the client RPC from harness.ts, never pb_server.ts.
 */
import assert from 'node:assert/strict';
import { createHubSdk, createNakamaClient, memoryKeyValue } from '../../../packages/hub-sdk/src/index.ts';
import type { GateRunner } from './gated.ts';
import { BASE, SERVER_KEY, call, guest, login, num, psql, sqlId, ticketBalance, type GameLogin } from './harness.ts';
import { seedOwned } from './hub_gate.ts';
import { PB, earn as serverEarn } from './pb_server.ts';

/** The flag that used to turn the refusal on. No state of it may reopen these RPCs. */
const RETIRED_FLAG = 'trust_pb_server_economy';
const GRANTING_QUESTS = ['quest_tutorial', 'quest_moonward', 'quest_hatchery', 'quest_way_out'];

/** Every row a grant, trade or replay key would leave for this player. */
function footprint(userId: string): string {
  const tables = ['tickets_ledger', 'tickets_balance', 'item_ledger', 'item_owned', 'item_owned_pending', 'relic_claim', 'relic_claim_pending', 'game_beaten', 'idempotency', 'earn_window', 'verse_ledger'];
  return tables.map((table) => `${table}=${num(`SELECT count(*) FROM game.${table} WHERE user_id = '${sqlId(userId)}'`)}`).join(' ');
}

async function attack(session: GameLogin, tag: string): Promise<void> {
  const refused = async (rpc: string, body: object, code: string) => {
    const result = await call(rpc, body, session.gameToken);
    assert.equal(result.body.error, code, `${rpc} ${JSON.stringify(body)} -> ${JSON.stringify(result.body)}`);
  };
  for (const reason of ['pb_drop', 'pb_bank', 'pb_sell', 'pb_lobby', 'pb_quest']) {
    await refused('tickets.earn', { amount: 100, reason, key: `${tag}-earn-${reason}` }, 'server_reason');
  }
  // item_rounds sells for 1 or more; the player owns none.
  const shop = { game: PB, shop_id: 'shop_terminal', item_id: 'item_rounds', packs: 100 };
  await refused('tickets.sell', { ...shop, key: `${tag}-sell` }, 'server_only');
  await refused('tickets.spend', { ...shop, packs: 1, price: 0, key: `${tag}-spend` }, 'server_only');
  for (const questId of GRANTING_QUESTS) {
    await refused('session.event', { eventId: 'pb.quest_complete', data: { questId, tick: 3 }, key: `${tag}-${questId}` }, 'server_reason');
  }
}

export async function runPbClient(runner: GateRunner): Promise<void> {
  await runner.test('forged', 'pb client cannot make Tickets, Relics, pets or the V Coin', async () => {
    const session = await login(PB);
    const user = session.hub.userId;
    // The goggles are what quest_way_out checks before it grants the V Coin.
    seedOwned(user, ['pb_space_goggles']);
    const before = footprint(user);
    await attack(session, 'plain');
    assert.equal(footprint(user), before);
    assert.equal(ticketBalance(user, PB), 0);
  });

  await runner.test('forged', 'pb client stays refused whatever the retired flag says', async () => {
    try {
      for (const state of ['off', 'on']) {
        psql(`INSERT INTO game.server_flags (key, state) VALUES ('${RETIRED_FLAG}', '${state}') ON CONFLICT (key) DO UPDATE SET state = EXCLUDED.state`);
        const session = await login(PB);
        const before = footprint(session.hub.userId);
        await attack(session, state);
        assert.equal(footprint(session.hub.userId), before, state);
      }
    } finally {
      psql(`DELETE FROM game.server_flags WHERE key = '${RETIRED_FLAG}'`);
    }
  });

  await runner.test('forged', 'pb client still exchanges the Tickets its server paid', async () => {
    const session = await login(PB);
    await serverEarn(session.gameToken, 20, 'pb_drop', 'served');
    const traded = await call('tickets.exchange', { tickets: 10, key: 'served-ex' }, session.gameToken);
    assert.equal(traded.body.error, undefined, JSON.stringify(traded.body));
    assert.equal(traded.body.verse, 1);
    assert.equal(ticketBalance(session.hub.userId, PB), 10);
  });

  await runner.test('outbox', 'an old pb client drops a refused earn instead of retrying it', async () => {
    await import('fake-indexeddb/auto');
    const sent: string[] = [];
    const who = await guest();
    const opened = await call('portal.enter', { game: PB, ranked: false }, who.token);
    let hash = `#t=${opened.body.ticket}`;
    const session = memoryKeyValue();
    const open = () => createHubSdk({
      serverUrl: BASE,
      client: createNakamaClient({
        serverUrl: BASE,
        serverKey: SERVER_KEY,
        fetchImpl: (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
          if (String(input).includes('tickets.earn')) sent.push(String(init?.body));
          return fetch(input, init);
        },
      }),
      local: memoryKeyValue(),
      session,
      hubUrl: '/hub/',
      now: () => Date.now(),
      readHash: () => hash,
      writeHash: (next: string) => {
        hash = next;
      },
      assign: () => undefined,
      releasePointer: () => undefined,
      clearBeforeUnload: () => undefined,
    });
    const sdk = open();
    await sdk.init(PB);
    await assert.rejects(sdk.earnTickets(10, 'pb_drop', 'old-client-earn'), { code: 'server_reason' });
    assert.equal(sent.length, 1);
    await open().init(PB);
    assert.equal(sent.length, 1, 'the refused earn was sent again after a reload');
    assert.equal(ticketBalance(who.userId, PB), 0);
  });
}
