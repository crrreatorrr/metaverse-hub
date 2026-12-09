/**
 * 0085_shooter_wager_refund. Nothing settles a Sproto Shooter wager any more and no boot sweep
 * refunds one, so the migration gives back the escrow of every wager still held: both 10-Ticket
 * stakes return, the wager is refunded with reason server_shutdown, both seat locks go, and the
 * escrow drift stays 0. Wagers that already settled or refunded are not touched, and applying the
 * migration again changes nothing.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { call, compose, guest, num, psql, sleep, sqlId, ticketBalance, waitReady, type Guest } from './harness.ts';

type TestFn = (category: string, name: string, fn: () => Promise<void>) => Promise<void>;

const GAME = 'sproto-shooter';
const MIGRATION = '0085_shooter_wager_refund';
const RULE = createHash('sha256').update('shooter-wager-rule-v1').digest('hex');
const PASSWORD = 'correct-horse-1';

function matchKey(): string {
  return `m${randomUUID().replace(/-/g, '')}`;
}

function result(raw: string): { error?: string; status?: string } {
  const line = raw.split('\n').map((item) => item.trim()).filter((item) => item.startsWith('{')).at(-1);
  if (!line) throw new Error(`no jsonb from psql: ${raw}`);
  return JSON.parse(line) as { error?: string; status?: string };
}

async function claimed(): Promise<Guest> {
  const who = await guest();
  const tag = randomUUID().replace(/-/g, '').slice(0, 10);
  const res = await call('account.claim', { username: `u${tag}`, email: `u${tag}@example.com`, password: PASSWORD }, who.token);
  assert.equal(res.body.claimed, true, JSON.stringify(res.body));
  return who;
}

/** Tickets as an earn leaves them (balance, ledger row, idempotency row), so the economy audit balances. */
function fund(userId: string, amount: number): void {
  const key = `w${randomUUID().replace(/-/g, '').slice(0, 20)}`;
  psql(
    `INSERT INTO game.idempotency (user_id, key, rpc, req_hash, response)
     VALUES ('${sqlId(userId)}', '${key}', 'tickets.earn', decode('00', 'hex'), '{}'::jsonb);
     INSERT INTO game.tickets_ledger (event_id, user_id, game_id, delta, balance_after, reason, kind)
     VALUES (
       gen_random_uuid(), '${sqlId(userId)}', '${GAME}', ${amount},
       COALESCE((SELECT balance FROM game.tickets_balance WHERE user_id = '${sqlId(userId)}' AND game_id = '${GAME}'), 0) + ${amount},
       'shooter_fund', 'earn'
     );
     INSERT INTO game.tickets_balance (user_id, game_id, balance)
     VALUES ('${sqlId(userId)}', '${GAME}', ${amount})
     ON CONFLICT (user_id, game_id) DO UPDATE SET balance = game.tickets_balance.balance + ${amount}`,
  );
}

function hold(matchId: string, a: string, b: string): void {
  const held = result(psql(`SELECT game.shooter_wager_hold('${matchId}', '${sqlId(a)}'::uuid, '${sqlId(b)}'::uuid, '${RULE}')::text`));
  assert.equal(held.status, 'held', JSON.stringify(held));
}

function wager(matchId: string): string {
  return psql(`SELECT status || ':' || COALESCE(reason, '') || ':' || md5(COALESCE(receipt::text, '')) FROM game.shooter_wager WHERE match_id = '${matchId}'`);
}

function refunds(matchId: string): string {
  return psql(
    `SELECT count(*) || ':' || COALESCE(sum(delta), 0) FROM game.tickets_ledger
     WHERE kind = 'shooter_refund' AND ref_id = (SELECT wager_id FROM game.shooter_wager WHERE match_id = '${matchId}')`,
  );
}

/**
 * The healthcheck RPC is served by the HTTP gateway, which can answer before the gRPC port does.
 * A device auth goes through gRPC, so the next test only starts once sessions open again.
 */
async function sessionsOpen(): Promise<void> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      await guest();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await sleep(500);
    }
  }
}

async function reapply(): Promise<void> {
  // The runner refuses an unapplied id below the highest recorded one, so the rows of every later
  // migration go too and the boot replays them after 0085 (hold.ts replays them all from 0061).
  psql(`DELETE FROM game.schema_migrations WHERE id >= '${MIGRATION}'`);
  compose(['restart', 'nakama'], 180_000);
  await waitReady();
  await sessionsOpen();
  assert.equal(num(`SELECT count(*) FROM game.schema_migrations WHERE id = '${MIGRATION}'`), 1, `${MIGRATION} applied on boot`);
}

export async function runShooterWagerRefund(test: TestFn): Promise<void> {
  await test('migration', '0085 refunds every held Shooter wager once and leaves closed wagers alone', async () => {
    const [a, b, c, d] = [await claimed(), await claimed(), await claimed(), await claimed()];
    for (const who of [a, b, c, d]) fund(who.userId, 30);
    const open = matchKey();
    hold(open, a.userId, b.userId);
    const closed = matchKey();
    hold(closed, c.userId, d.userId);
    assert.equal(result(psql(`SELECT game.shooter_wager_settle('${closed}', 0, 'ko')::text`)).status, 'settled');
    assert.equal(ticketBalance(a.userId, GAME), 20);
    assert.equal(ticketBalance(b.userId, GAME), 20);
    const settled = wager(closed);

    await reapply();
    assert.match(wager(open), /^refunded:server_shutdown:/);
    assert.equal(refunds(open), '2:20');
    assert.equal(ticketBalance(a.userId, GAME), 30);
    assert.equal(ticketBalance(b.userId, GAME), 30);
    assert.equal(num(`SELECT count(*) FROM game.shooter_wager_active WHERE match_id IN ('${open}', '${closed}')`), 0);
    assert.equal(wager(closed), settled, 'a settled wager is not touched');
    assert.equal(ticketBalance(c.userId, GAME), 40);
    assert.equal(ticketBalance(d.userId, GAME), 20);
    assert.equal(num(`SELECT count(*) FROM game.shooter_wager WHERE status = 'held'`), 0);
    assert.equal(num('SELECT game.shooter_wager_drift()'), 0);

    const refunded = wager(open);
    await reapply();
    assert.equal(wager(open), refunded, 'a second run refunds nothing');
    assert.equal(refunds(open), '2:20');
    assert.equal(ticketBalance(a.userId, GAME), 30);
    assert.equal(ticketBalance(b.userId, GAME), 30);
    assert.equal(num('SELECT game.shooter_wager_drift()'), 0);
  });
}
