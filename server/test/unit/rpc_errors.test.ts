// SRV-017: RPCs registered without the hub's guard threw JS Error objects, and Nakama answered
// HTTP 500 with the error and its stack (index.js line numbers). They now throw Nakama's
// { message, code } shape: a status that fits, the bare code as the message, and no stack.
import assert from 'node:assert/strict';
import { loadModule, plain } from './harness';

const USER = '11111111-1111-4111-8111-111111111111';
const mod = loadModule();

function refusal(rpc: string, ctx: Parameters<typeof mod.call>[1], body?: unknown): { message?: unknown; code?: unknown } {
  try {
    mod.call(rpc, ctx, body);
  } catch (e) {
    assert.equal(Object.prototype.toString.call(e), '[object Object]', `${rpc} throws a plain error object, not a JS Error`);
    assert.equal('stack' in (e as object), false, `${rpc} carries no stack`);
    return e as { message?: unknown; code?: unknown };
  }
  assert.fail(`${rpc} did not refuse`);
}

const hub = { userId: USER, vars: { scope: 'hub' } };
const pbGame = { userId: USER, vars: { scope: 'game', game: 'peoples-bitcoin', sid: '33333333-3333-4333-8333-333333333333' } };

// pb.bench is development only: with the flag off it looks like a missing RPC (gRPC NOT_FOUND).
assert.deepEqual({ ...refusal('pb.bench', pbGame, {}) }, { message: 'not_found', code: 5 });
const dev = { PB_DEV_RPCS: '1', TICKET_HMAC_KEY: 'test-ticket-key' };
assert.deepEqual({ ...refusal('pb.bench', { env: dev }, {}) }, { message: 'unauthenticated', code: 16 });
assert.deepEqual({ ...refusal('pb.bench', { ...pbGame, env: dev }, 'not json') }, { message: 'bad_json', code: 3 });

// pb.worlds needs a session user.
assert.deepEqual({ ...refusal('pb.worlds', {}, {}) }, { message: 'unauthenticated', code: 16 });

// sproto.online_count is for Sproto Duel's own game sessions.
assert.deepEqual({ ...refusal('sproto.online_count', hub, {}) }, { message: 'wrong_scope', code: 7 });
assert.deepEqual({ ...refusal('sproto.online_count', {}, {}) }, { message: 'wrong_scope', code: 7 });

// tickets.exchange names the Verse left today on verse_cap, as verse.exchange does (HUB-52). The
// SQL function does not, so the RPC reads it; a failed read still answers verse_cap.
{
  const cap = loadModule();
  const nobu = { userId: USER, vars: { scope: 'game', game: 'nobu', sid: '33333333-3333-4333-8333-333333333333' } };
  let answer: Record<string, unknown> = { error: 'verse_cap' };
  let left = (): Record<string, unknown>[] => [{ result: '3' }];
  cap.nk.onSql('game.exchange_tickets(', () => [{ result: JSON.stringify(answer) }]);
  cap.nk.onSql(/^SELECT GREATEST\(0, \$3::int - COALESCE\(\(SELECT amount FROM game\.earn_window/, (args) => {
    assert.deepEqual([...args], [USER, 'nobu', 50]);
    return left();
  });
  const exchange = () => ({ ...cap.call('tickets.exchange', nobu, { key: 'k1', tickets: 100 }) });
  assert.deepEqual(exchange(), { error: 'verse_cap', message: 'verse_cap', verseCapLeft: 3 });
  left = () => { throw new Error('db down'); };
  assert.deepEqual(exchange(), { error: 'verse_cap', message: 'verse_cap' });
  answer = { error: 'insufficient_tickets' };
  assert.deepEqual(exchange(), { error: 'insufficient_tickets', message: 'insufficient_tickets' }, 'other refusals run no extra read');
}

// A Ticket cap refuses the Tickets of an event and still grants its items: the answer names both.
{
  const capped = loadModule();
  const nobu = { userId: USER, vars: { scope: 'game', game: 'nobu', sid: '33333333-3333-4333-8333-333333333333' } };
  let answer: Record<string, unknown> = {};
  capped.nk.onSql('SELECT game.apply_event(', () => [{ result: JSON.stringify(answer) }]);
  const report = () => plain(capped.call('session.event', nobu, { eventId: 'nobu.boss_defeated', data: { boss: 'bird' }, key: 'k1' }));
  answer = { error: 'daily_ticket_cap', dailyCapLeft: 0, granted_items: ['pet_mecha_sproto'], relic_granted: false };
  assert.deepEqual(report(), { error: 'daily_ticket_cap', message: 'daily_ticket_cap', dailyCapLeft: 0, relic_granted: false, granted_items: ['pet_mecha_sproto'] });
  answer = { error: 'session_closed' };
  assert.deepEqual(report(), { error: 'session_closed', message: 'session_closed' }, 'no list where nothing was granted');
  answer = { error: 'daily_ticket_cap', granted_items: ['a', 7] };
  assert.equal('granted_items' in report(), false, 'and never a broken one');
  // What only a match decides is not for a browser to report.
  assert.equal(plain(capped.call('session.event', nobu, { eventId: 'srv.racer.race_won', data: { online: true }, key: 'k2' })).error, 'server_reason');
}

// The items RPCs answer with their own codes.
{
  const { mapError } = mod.global.HubRpc as { mapError: (e: unknown) => string | null };
  for (const code of ['bad_target', 'wrong_game', 'inventory_unavailable']) assert.equal(mapError(new Error(code)), code);
}

console.log('rpc error shape ok');
