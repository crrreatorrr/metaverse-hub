// Coop: a player's HELLO never kicks the socket that sent it.
// - On a match resumed from a checkpoint, restored accounts have no session id, so the first
//   HELLO looked like a session change and kick() kicked state.present[user], the sender itself.
// - A replaced (older) socket's HELLO after the new one joined kicked the NEW socket and rebound
//   the account to the old one.
import assert from 'node:assert/strict';
import { loadModule, plain, presence } from '../unit/harness';

const FP = '215e37dfc3dde16f03aecea79e3180a340b057d10c1e8ac5dd5fa1e2bb7ea98f';
const U0 = '00000000-0000-4000-8000-000000000000';
const U1 = '00000000-0000-4000-8000-000000000001';
const OP = { HELLO: 1, READY: 3, INPUT: 10 };

function game(userId: string, sessionId = `s-${userId}`) {
  return { userId, sessionId, username: 'ada', vars: { scope: 'game', game: 'sproto-coop-battle', sid: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' } };
}
const hello = { t: 'hello', protocol: 1, fingerprint: FP, devices: ['k1'] };

const mod = loadModule({ env: { COOP_AUTHORITATIVE: '1' } });

// Resumed match: the first HELLO keeps its own socket.
{
  const created = mod.call<{ matchId: string }>('coop.room_create', game(U0), {});
  const p = presence(U0, 'ada', 's-a');
  const m = mod.driver(created.matchId);
  m.join([p], game(U0, 's-a'));
  m.loop([{ sender: p, opCode: OP.HELLO, data: hello }]);
  m.loop([{ sender: p, opCode: OP.READY, data: { t: 'ready' } }]);
  m.loop([{ sender: p, opCode: OP.INPUT, data: { t: 'input', seq: 1, frame: 1, seats: [{ slot: 0, device: 'k1', mask: 2 }] } }]);
  m.terminate(1);
  const resumed = mod.call<{ matchId: string; error?: string }>('coop.resume', game(U0, 's-b'), { matchId: created.matchId });
  assert.equal(resumed.error, undefined, JSON.stringify(resumed));
  const next = mod.driver(resumed.matchId);
  const p2 = presence(U0, 'ada', 's-b');
  next.join([p2], game(U0, 's-b'));
  next.dispatcher.kicks.length = 0;
  next.loop([{ sender: p2, opCode: OP.HELLO, data: hello }]);
  assert.deepEqual(plain(next.dispatcher.kicks), [], 'the sender of the first HELLO is not kicked');
}

// A replaced socket's HELLO does not kick the socket that replaced it.
{
  const created = mod.call<{ matchId: string }>('coop.room_create', game(U1), {});
  const m = mod.driver(created.matchId);
  const oldTab = presence(U1, 'ada', 's-old');
  const newTab = presence(U1, 'ada', 's-new');
  m.join([oldTab], game(U1, 's-old'));
  m.loop([{ sender: oldTab, opCode: OP.HELLO, data: hello }]);
  m.join([newTab], game(U1, 's-new'));
  assert.deepEqual(plain(m.dispatcher.kicks.flat().map((k) => k.sessionId)), ['s-old'], 'the new socket kicks the old one');
  m.dispatcher.kicks.length = 0;
  // The old socket's HELLO was already in flight.
  m.loop([{ sender: oldTab, opCode: OP.HELLO, data: hello }]);
  assert.deepEqual(plain(m.dispatcher.kicks.flat().map((k) => k.sessionId)).filter((s) => s === 's-new'), [], 'the new socket is not kicked');
  const state = m.state as { accounts: Record<string, { sessionId: string }> };
  assert.equal(state.accounts[U1]!.sessionId, 's-new', 'the account stays on the new socket');
}

console.log('coop session tests ok');
