// Sproto Fighter rooms with a code (games/fighter_rooms.ts) and what sproto_duel.ts does in a room:
// codes, refusals, places, time limits, slots, and the signals admit, drop and end. That a duel without
// these parameters is as it was is server/test/unit/sproto_duel_pin.test.ts.
import assert from 'node:assert/strict';
import { loadModule, plain, presence, type LoadedModule, type MatchDriver } from '../unit/harness';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [A, B, C] = [id(1), id(2), id(3)];
const OP = { HELLO: 1, START: 2, OUTCOME: 6, CANCEL: 7, INPUTS: 8, ACK: 9 };
const SYSTEM = '00000000-0000-0000-0000-000000000000';
const NOW = 1_700_000_000_000;
const SECOND = 20;

interface Answer { code?: string; matchId?: string; error?: string; message?: string }
interface State { players: string[]; phase: string; wager: boolean; outcome: { reason: string } | null }

/** A server whose match state behaves as in Nakama: what is assigned into it is a copy. */
function server(): LoadedModule {
  const mod = loadModule({ clock: NOW, gojaState: true });
  mod.nk.onSql('game.fighter_duel_record', () => [{ result: '{"recorded": true}' }]);
  return mod;
}
let mod = server();
const sim = String(mod.global.SPROTO_SIM_VERSION);
const hub = (userId: string) => ({ userId, vars: { scope: 'hub' } });
const create = (userId: string, body: unknown = { sim }) => mod.call<Answer>('fighter.room_create', hub(userId), body);
const use = (userId: string, code: unknown, body: Record<string, unknown> = {}) => mod.call<Answer>('fighter.room_join', hub(userId), { code, sim, ...body });
const codeRow = (code: string) => mod.nk.storage.get(`sproto_fighter/code:${code}/${SYSTEM}`);
const later = (seconds: number) => { mod.clock!.now += seconds * 1000; };

const state = (m: MatchDriver) => m.state as State;
const user = (userId: string, name = `player ${userId.slice(-1)}`, socket = 's1') => presence(userId, name, `${userId.slice(-3)}-${socket}`);
const enter = (m: MatchDriver, who: ReturnType<typeof user>) => m.join([who], hub(who.userId))[0]!;
const hello = (who: ReturnType<typeof user>, fighter = 'rivet') => ({ sender: who, opCode: OP.HELLO, data: { fighter, stage: 'ranch', sim } });
const sent = (m: MatchDriver, op: number) => m.dispatcher.broadcasts.filter((message) => message.opCode === op)
  .map((message) => ({ to: [...(message.presences ?? [])].map((p) => p.userId), body: JSON.parse(String(message.data)) as Record<string, unknown> }));
const cancels = (m: MatchDriver) => sent(m, OP.CANCEL).map(({ to, body }) => [body.reason, ...to]);

/** A room with its creator in it. */
function room(creator = A) {
  later(61);
  const made = create(creator);
  assert.equal(made.error, undefined, JSON.stringify(made));
  const m = mod.driver(made.matchId!);
  const host = user(creator);
  assert.equal(enter(m, host).accept, true);
  return { m, host, code: made.code!, matchId: made.matchId! };
}
/** The same with the friend in it. */
function pair(creator = A) {
  const r = room(creator);
  assert.equal(use(B, r.code).matchId, r.matchId);
  const friend = user(B);
  assert.equal(enter(r.m, friend).accept, true);
  return { ...r, friend };
}

// ---- a room from its code to the result
{
  const made = create(A);
  assert.deepEqual(Object.keys(made).sort(), ['code', 'matchId']);
  assert.match(made.code!, /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/);
  const row = codeRow(made.code!)!;
  assert.deepEqual([row.permissionRead, row.permissionWrite], [0, 0], 'no client reads or writes a code');
  const m = mod.driver(made.matchId!);
  assert.equal(m.match.label, '{"game":"sproto-fighter","wager":false}', 'the label says nothing about the code');

  // The match id alone lets nobody in.
  const [a, b, c] = [user(A, 'ada <b>'), user(B, 'bea'), user(C)];
  assert.deepEqual(m.joinAttempt(b, hub(B)), { accept: false, rejectMessage: 'not_a_player' });
  assert.equal(enter(m, a).accept, true);
  m.loop([hello(a, 'vela')]); // the creator may be ready before the friend is there, and may change their mind
  m.loop([hello(a, 'rivet')]);
  assert.equal(state(m).phase, 'joining');

  // Small letters, spaces and dashes are fine.
  const typed = ` ${made.code!.slice(0, 3).toLowerCase()}-${made.code!.slice(3)} `;
  assert.deepEqual(use(B, typed), { matchId: made.matchId });
  assert.ok(codeRow(made.code!), 'the code still works until the friend is in');
  assert.equal(enter(m, b).accept, true);
  assert.equal(codeRow(made.code!), undefined, 'the code ends when the friend is in');
  for (const who of [A, B, C]) assert.equal(use(who, made.code).error, 'room_not_found', 'a used code');
  assert.deepEqual(m.joinAttempt(c, hub(C)), { accept: false, rejectMessage: 'not_a_player' });

  mod.nk.sqlCalls.length = 0;
  m.loop([hello(b, 'vela')]);
  assert.equal(state(m).phase, 'playing');
  assert.deepEqual(sent(m, OP.START), [A, B].map((userId, seat) => ({
    to: [userId], body: { seat, fighters: ['rivet', 'vela'], stage: 'ranch', names: ['ada b', 'bea'], wager: null },
  })));
  // The fight and its end are a duel's like any other. The record says that it was a room.
  const masks = new Array<number>(20).fill(0);
  m.loop([{ sender: a, opCode: OP.INPUTS, data: { start: 0, masks } }, { sender: b, opCode: OP.INPUTS, data: { start: 0, masks } }]);
  m.leave([b]);
  m.ticks(10 * SECOND + 2);
  assert.deepEqual(sent(m, OP.OUTCOME), [{ to: [A], body: { status: 'settled', winnerSeat: 0, reason: 'forfeit', wager: false, stake: 10, deltas: {} } }]);
  const records = mod.nk.sqlCalls.filter((call) => call.sql.includes('fighter_duel_record')).map((call) => plain(call.args));
  assert.deepEqual(records, [[made.matchId, A, B, A, 'forfeit', 'room', 'rivet', 'vela', 20]]);
  assert.equal(mod.nk.sqlCalls.some((call) => call.sql.includes('wager')), false);
  assert.equal(m.ticks(60), false, 'and the match is gone');
}

// ---- refusals of the two RPCs
{
  const { code, m } = room();
  const rows = mod.nk.storage.size;
  const both = (ctx: { userId?: string; vars: Record<string, string> | null }, body: unknown) =>
    ['fighter.room_create', 'fighter.room_join'].map((rpc) => mod.call<Answer>(rpc, ctx, body).error);
  assert.deepEqual(both({ vars: null }, { sim, code }), ['unauthorized', 'unauthorized']);
  assert.deepEqual(both({ userId: C, vars: { scope: 'game', game: 'sproto-racer', sid: id(9) } }, { sim, code }), ['wrong_scope', 'wrong_scope']);
  for (const body of ['not json', 'null', '"text"', '7', { sim, code, more: 'x'.repeat(3000) }]) assert.deepEqual(both(hub(C), body), ['bad_json', 'bad_json'], String(body));
  for (const other of [{ code }, { sim: 'f00d', code }, { sim: [sim], code }]) assert.deepEqual(both(hub(C), other), ['version_mismatch', 'version_mismatch']);
  for (const wrong of [undefined, null, '', 'ABC', `${code}2`, '0OIL1U', 'ZZZZZZ', { code }]) {
    later(11);
    assert.equal(use(C, wrong).error, 'room_not_found', JSON.stringify(wrong));
  }
  const drain = (rpc: string, body = {}) => assert.equal(mod.call<{ ok?: boolean }>(rpc, { userId: undefined, vars: null }, body).ok, true);
  drain('maint.begin', { reason: 'deploy test', deadline: Math.floor(mod.clock!.now / 1000) + 120 });
  assert.deepEqual(both(hub(C), { sim, code }), ['maintenance', 'maintenance']);
  drain('maint.end');
  assert.equal(mod.nk.storage.size, rows);
  assert.deepEqual(plain(state(m).players), [A], 'no refusal took the place');
  // Fighter's own game session may do both, as it may use the matchmaker.
  later(61);
  const session = (userId: string) => ({ userId, vars: { scope: 'game', game: 'sproto-fighter', sid: id(9) } });
  const made = mod.call<Answer>('fighter.room_create', session(C), { sim });
  assert.equal(mod.call<Answer>('fighter.room_join', session(B), { sim, code: made.code }).matchId, made.matchId);
}

// ---- who gets the second place
{
  const { m, code, matchId } = room();
  assert.equal(use(A, code).matchId, matchId, 'the creator with their own code');
  assert.deepEqual(plain(state(m).players), [A], 'does not take the place');
  assert.equal(use(B, code).matchId, matchId);
  assert.equal(use(C, code).error, 'room_full', 'a third player while the friend is on the way');
  assert.equal(use(B, code).matchId, matchId, 'the friend may ask again');
  assert.deepEqual(plain(state(m).players), [A, B]);

  // The friend never comes: after 30 s the place is free for whoever has the code.
  m.ticks(29 * SECOND);
  assert.deepEqual(plain(state(m).players), [A, B]);
  m.ticks(2 * SECOND);
  assert.deepEqual(plain(state(m).players), [A]);
  assert.deepEqual(m.joinAttempt(user(B), hub(B)), { accept: false, rejectMessage: 'not_a_player' });
  assert.equal(use(C, code).matchId, matchId);
  assert.equal(enter(m, user(C)).accept, true);
  assert.equal(use(B, code).error, 'room_not_found');
  m.ticks(31 * SECOND);
  assert.deepEqual(plain(state(m).players), [A, C], 'whoever arrived keeps the place');
  assert.deepEqual(cancels(m), []);
}

// ---- the place is kept for 30 s from the last time the friend knocked, and nothing ends the room in between
{
  // They ask again, because the first try hung.
  const { m, code, matchId } = room();
  use(B, code);
  m.ticks(29 * SECOND);
  assert.equal(use(B, code).matchId, matchId);
  m.ticks(29 * SECOND);
  assert.equal(enter(m, user(B)).accept, true);
  // Asking again is for the one on the way. The creator's own code does not keep a place for the friend.
  const other = room(C);
  use(B, other.code);
  other.m.ticks(20 * SECOND);
  use(C, other.code);
  other.m.ticks(11 * SECOND);
  assert.deepEqual(plain(state(other.m).players), [C]);
}
{
  // The creator is away for two minutes just as the friend comes in.
  const { m, host, code, matchId } = room();
  m.leave([host]);
  m.ticks(118 * SECOND);
  assert.equal(use(B, code).matchId, matchId);
  m.ticks(5 * SECOND);
  assert.equal(enter(m, user(B)).accept, true);
  assert.deepEqual(cancels(m), []);
  m.ticks(60 * SECOND);
  assert.equal(state(m).phase, 'joining', 'and they wait for the creator');
}
{
  // The friend does not come: the empty room closes then.
  const { m, host, code } = room();
  m.leave([host]);
  m.ticks(118 * SECOND);
  use(B, code);
  m.ticks(29 * SECOND);
  assert.equal(state(m).phase, 'joining');
  m.ticks(2 * SECOND);
  assert.equal(state(m).outcome?.reason, 'room_closed');
}
{
  // The same, but the creator looked in meanwhile: their two minutes begin anew.
  const { m, host, code } = room();
  m.leave([host]);
  m.ticks(118 * SECOND);
  use(B, code);
  const back = user(A, 'ada', 's2');
  enter(m, back);
  m.ticks(1);
  m.leave([back]);
  m.ticks(119 * SECOND);
  assert.equal(state(m).phase, 'joining');
  m.ticks(2 * SECOND);
  assert.equal(state(m).outcome?.reason, 'room_closed');
}
{
  // Let in on the last tick, and in the room one tick later.
  const { m, host, code } = room();
  use(B, code);
  m.ticks(30 * SECOND);
  const friend = user(B);
  assert.equal(m.joinAttempt(friend, hub(B)).accept, true);
  m.ticks(1);
  assert.deepEqual(plain(state(m).players), [A, B]);
  m.join([friend], hub(B));
  assert.equal(codeRow(code), undefined);
  m.loop([hello(host), hello(friend)]);
  assert.equal(state(m).phase, 'playing');
}

// ---- how long a room waits
{
  // Ten minutes for the friend.
  const { m, code } = room();
  m.ticks(600 * SECOND);
  assert.equal(state(m).phase, 'joining');
  m.ticks(2);
  assert.deepEqual(cancels(m), [['join_timeout', A]]);
  assert.equal(codeRow(code), undefined);
  assert.equal(use(B, code).error, 'room_not_found');
  assert.equal(m.ticks(60), false);
}
{
  // Then two minutes for both to be ready, from the friend's arrival and not from the room's beginning.
  const { m, host, code, matchId } = room();
  m.ticks(590 * SECOND);
  assert.equal(use(B, code).matchId, matchId);
  m.ticks(20 * SECOND); // the friend is on the way while the ten minutes end
  assert.equal(state(m).phase, 'joining');
  const friend = user(B);
  assert.equal(enter(m, friend).accept, true);
  m.loop([hello(host)]);
  m.ticks(119 * SECOND);
  assert.equal(state(m).phase, 'joining');
  m.ticks(2 * SECOND);
  assert.deepEqual(cancels(m), [['join_timeout', A, B]]);
}
{
  // The clock decides about the code as well: ten minutes, also when the match is slower.
  const { code } = room();
  later(599);
  assert.equal(use(A, code).error, undefined);
  later(2);
  assert.equal(use(A, code).error, 'room_not_found');
  assert.equal(codeRow(code), undefined);
}

// ---- a deploy: nobody can use the code then, so a room that waits for its friend ends. One with both goes on.
{
  mod = server();
  const drain = (rpc: string, body = {}) => assert.equal(mod.call<{ ok?: boolean }>(rpc, { userId: undefined, vars: null }, body).ok, true);
  const begin = () => drain('maint.begin', { reason: 'deploy test', deadline: Math.floor(mod.clock!.now / 1000) + 1200 });
  const hard = () => mod.call<{ hard: number }>('maint.live', { userId: undefined, vars: null }).hard;
  const alone = room();
  const both = pair(id(6));
  const coming = room(C);
  use(id(4), coming.code);
  assert.equal(hard(), 3);
  begin();
  for (const { m } of [alone, both, coming]) m.ticks(2 * SECOND);
  assert.deepEqual(cancels(alone.m), [['maintenance', A]]);
  assert.equal(codeRow(alone.code), undefined);
  assert.deepEqual([cancels(both.m), cancels(coming.m)], [[], []]);
  alone.m.ticks(3 * SECOND);
  assert.equal(hard(), 2, 'the deploy does not wait for it');
  both.m.loop([hello(both.host), hello(both.friend)]);
  assert.equal(state(both.m).phase, 'playing');
  // The friend who was on the way may arrive. If they do not, the room waits for somebody who cannot come.
  coming.m.ticks(30 * SECOND);
  assert.deepEqual(cancels(coming.m), [['maintenance', C]]);
  drain('maint.end');
  const after = room(id(5));
  after.m.ticks(5 * SECOND);
  assert.equal(state(after.m).phase, 'joining');
}

// ---- leaving before the friend comes
{
  const { m, host, code, matchId } = room();
  m.loop([hello(host)]);
  m.leave([host]);
  m.ticks(119 * SECOND);
  assert.equal(state(m).phase, 'joining', 'time to send the code from another app');
  const back = user(A, 'ada', 's2');
  assert.equal(enter(m, back).accept, true);
  m.ticks(119 * SECOND);
  assert.equal(use(B, code).matchId, matchId);
  const friend = user(B);
  enter(m, friend);
  m.loop([hello(friend, 'vela')]);
  m.ticks(20 * SECOND);
  assert.equal(state(m).phase, 'joining', 'they were ready before they left. The page that came back has not said so');
  m.loop([hello(back, 'vela')]);
  assert.equal(state(m).phase, 'playing');
  assert.deepEqual(sent(m, OP.START)[0]!.body.fighters, ['vela', 'vela'], 'with the fighter of the new page');
}
{
  const { m, host, code } = room();
  m.leave([host]);
  m.ticks(122 * SECOND);
  assert.equal(state(m).outcome?.reason, 'room_closed');
  assert.equal(codeRow(code), undefined);
  assert.equal(use(B, code).error, 'room_not_found');
  // A room nobody ever entered closes as well.
  later(61);
  const made = create(A);
  const empty = mod.driver(made.matchId!);
  empty.ticks(122 * SECOND);
  assert.equal(state(empty).outcome?.reason, 'room_closed');
}
{
  // The friend waits for a creator who is away, and the other way round.
  const { m, friend, host } = pair();
  m.leave([host]);
  m.loop([hello(friend, 'vela')]);
  m.ticks(60 * SECOND);
  const back = user(A, 'ada', 's2');
  enter(m, back);
  m.leave([friend]);
  m.loop([hello(back)]);
  assert.equal(state(m).phase, 'joining');
  // Two pages of one account: the newer one counts, and it is not ready yet.
  const [tab, tab2] = [user(B, 'bea', 's2'), user(B, 'bea', 's3')];
  enter(m, tab);
  m.ticks(1);
  assert.equal(state(m).phase, 'joining');
  enter(m, tab2);
  m.loop([hello(tab, 'vela')]);
  assert.equal(state(m).phase, 'joining');
  m.loop([hello(tab2, 'vela')]);
  assert.equal(state(m).phase, 'playing');
  // In the fight a new page changes nothing: it goes on, and the record still knows both fighters.
  const again = user(B, 'bea', 's4');
  enter(m, again);
  mod.nk.sqlCalls.length = 0;
  m.leave([again]);
  m.ticks(10 * SECOND + 2);
  assert.deepEqual(plain(mod.nk.sqlCalls.filter((call) => call.sql.includes('fighter_duel_record')).map((call) => call.args.slice(4, 8))), [['forfeit', 'room', 'rivet', 'vela']]);
}

// ---- a second page of the same player takes the place in a waiting room: the first one is told, and then loses it
{
  const { m, host, friend, matchId } = pair();
  const told: unknown[] = [];
  const kick = m.dispatcher.matchKick.bind(m.dispatcher);
  m.dispatcher.matchKick = (who) => { told.push(sent(m, OP.CANCEL).length); kick(who); };
  const page = (message: { presences?: { sessionId: string }[] | null }) => [...(message.presences ?? [])].map((p) => p.sessionId);
  const news = () => m.dispatcher.broadcasts.filter((message) => message.opCode === OP.CANCEL).map((message) => [page(message), JSON.parse(String(message.data))]);
  const ELSEWHERE = { status: 'cancelled', reason: 'open_elsewhere', seat: null };
  const [host2, friend2] = [user(A, 'ada', 's2'), user(B, 'bea', 's2')];
  enter(m, host2);
  assert.deepEqual(news(), [[[host.sessionId], ELSEWHERE]], 'that page alone');
  assert.deepEqual([told, plain(m.dispatcher.kicks).flat().map((p) => (p as { sessionId: string }).sessionId)], [[1], [host.sessionId]], 'while it still has its place');
  enter(m, friend2);
  assert.deepEqual(news()[1], [[friend.sessionId], ELSEWHERE], 'the friend as well');
  // The room itself goes on, and the old page leaving takes nothing from the new one.
  m.leave([host, friend]);
  assert.deepEqual([state(m).phase, state(m).outcome, matchId === m.match.matchId], ['joining', null, true]);
  // A page that lost its connection and comes back, after the hub saw it go, replaces nobody.
  m.leave([host2]);
  const back = user(A, 'ada', 's3');
  enter(m, back);
  assert.equal(news().length, 2);
  // In the fight a page that takes over changes nothing that is sent: it may be the same one, back on a new connection.
  m.loop([hello(back), hello(friend2)]);
  assert.equal(state(m).phase, 'playing');
  enter(m, user(A, 'ada', 's4'));
  assert.equal(news().length, 2);
  // A matchmade duel says nothing either, as before.
  for (const more of [{ wager: '0' }, { wager: '1' }, { wager: '0', ranked: 'rated' }]) {
    const duel = mod.driver((mod.nk.matchCreate as (name: string, params: object) => string)('sproto_duel', { players: JSON.stringify([A, B]), names: '{}', sim, ...more }));
    enter(duel, host);
    enter(duel, host2);
    assert.deepEqual([duel.dispatcher.kicks.length, duel.dispatcher.broadcasts.length], [1, 0]);
  }
}

// ---- one waiting room for each account
{
  mod = server(); // the rooms above that did not end still have their slots
  const first = room();
  const second = create(A);
  assert.deepEqual(cancels(first.m), [['room_closed', A]], 'a new room ends the one before');
  assert.equal(use(B, first.code).error, 'room_not_found');
  assert.equal(use(B, second.code).matchId, second.matchId);
  // A room of somebody else is not touched, and neither is a fight.
  const fight = pair();
  fight.m.loop([hello(fight.host), hello(fight.friend)]);
  assert.equal(state(fight.m).phase, 'playing');
  later(61);
  for (const who of [A, B]) assert.equal(create(who).error, undefined);
  assert.equal(state(fight.m).phase, 'playing');
  const other = pair();
  later(61);
  create(B);
  assert.equal(state(other.m).phase, 'joining', 'the friend making a room does not end this one');
}
{
  // Several requests at the same moment: one of them makes the room.
  mod = server();
  const make = mod.nk.matchCreate as (...args: unknown[]) => string;
  const meanwhile: Answer[] = [];
  mod.nk.matchCreate = (...args: unknown[]) => {
    if (meanwhile.length < 3) meanwhile.push(create(A));
    return make(...args);
  };
  const made = create(A);
  mod.nk.matchCreate = make;
  assert.equal(made.error, undefined);
  assert.deepEqual(meanwhile.map((answer) => answer.error), ['rate_limited']);
  assert.equal([...mod.nk.storage.keys()].filter((key) => key.includes('code:')).length, 1);
  assert.equal(use(B, made.code).matchId, made.matchId);
  assert.deepEqual([...mod.nk.storage.keys()].filter((key) => key.includes(A)), [], 'no row with the account stays behind');
  // A request that failed does not stand in the way of the next one, and neither does one the server lost.
  mod.nk.matchCreate = () => { throw new Error('no match'); };
  assert.equal(create(C).error, 'room_failed');
  mod.nk.matchCreate = make;
  assert.equal(create(C).error, undefined);
  const remove = mod.nk.storageDelete;
  mod.nk.storageDelete = () => { throw new Error('database is down'); };
  assert.equal(create(B).error, undefined);
  mod.nk.storageDelete = remove;
  const row = mod.nk.storage.get(`sproto_fighter/making/${B}`)!;
  assert.deepEqual([row.permissionRead, row.permissionWrite], [0, 0]);
  assert.equal(create(B).error, 'rate_limited');
  later(11);
  assert.equal(create(B).error, undefined);
}
{
  // The server remembers an account's room for as long as one can wait: ten minutes, 30 s and two minutes.
  mod = server();
  const put = mod.nk.localcachePut as (key: string, value: unknown, ttl: number) => void;
  const kept: number[] = [];
  mod.nk.localcachePut = (key: string, value: unknown, ttl: number) => { if (key === `fighter:room:${A}`) kept.push(ttl); put(key, value, ttl); };
  create(A);
  mod.nk.localcachePut = put;
  assert.equal(kept.length, 1);
  assert.ok(kept[0]! > 751, String(kept));
}

// ---- slots, limits and trouble
{
  mod = server();
  const rooms = Array.from({ length: 12 }, (_, i) => create(id(100 + i)));
  assert.deepEqual(rooms.map((made) => made.error), new Array(12).fill(undefined));
  assert.equal(new Set(rooms.map((made) => made.code)).size, 12);
  assert.equal(create(A).error, 'busy');
  later(11);
  assert.equal(create(A).error, 'busy', 'the rooms are still there');
  mod.driver(rooms[4]!.matchId!).ticks(130 * SECOND);
  assert.equal(create(A).error, undefined, 'a room that is gone leaves its slot');
  assert.equal(create(B).error, 'busy');

  // Every room is in use, and one is the caller's own: the new one takes its place at once.
  const own = rooms[7]!;
  assert.equal(create(id(107)).error, undefined);
  assert.equal(use(B, own.code).error, 'room_not_found');
  assert.equal(create(B).error, 'busy');
  mod.driver(own.matchId!).ticks(3 * SECOND);
  later(11);
  assert.equal(create(B).error, 'busy', 'still twelve rooms');
  // Their own, but in a fight: that one is not theirs to end, and the answer stays busy.
  const fight = mod.driver(rooms[8]!.matchId!);
  const [one, two] = [user(id(108)), user(C)];
  enter(fight, one);
  assert.equal(use(C, rooms[8]!.code).matchId, rooms[8]!.matchId);
  enter(fight, two);
  fight.loop([hello(one), hello(two)]);
  assert.equal(create(id(108)).error, 'busy');
  assert.equal(state(fight).phase, 'playing');
  // Once it is over it is, although the match stays for two more seconds.
  fight.leave([two]);
  fight.ticks(10 * SECOND + 2);
  assert.equal(state(fight).phase, 'done');
  assert.equal(create(id(108)).error, undefined);
  assert.equal(state(mod.driver(rooms[5]!.matchId!)).phase, 'joining', 'nobody else lost a room');

  // The server restarts: its matches are gone, the rows are not.
  const rows = [...mod.nk.storage];
  mod = server();
  for (const [key, row] of rows) mod.nk.storage.set(key, row);
  later(200);
  const code = rooms[5]!.code!;
  assert.ok(codeRow(code));
  assert.equal(use(B, code).error, 'room_not_found');
  assert.equal(codeRow(code), undefined);
  for (let i = 0; i < 12; i += 1) assert.equal(create(id(200 + i)).error, undefined, 'the old slots are free');
}
{
  mod = server();
  for (let i = 0; i < 5; i += 1) assert.equal(create(A).error, undefined);
  assert.equal(create(A).error, 'rate_limited');
  assert.equal(create(B).error, undefined);
  later(61);
  assert.equal(create(A).error, undefined);
  for (let i = 0; i < 8; i += 1) assert.equal(use(C, 'ZZZZZZ').error, 'room_not_found');
  assert.equal(use(C, 'ZZZZZZ').error, 'rate_limited');
  later(11);
  assert.equal(use(C, 'ZZZZZZ').error, 'room_not_found');
}
{
  mod = server();
  // The match cannot be made: the room before stays, no code is left behind, and the slot is free again after ten seconds.
  const before = room(B);
  const make = mod.nk.matchCreate;
  const codes = () => [...mod.nk.storage.keys()].filter((key) => key.includes('code:')).length;
  mod.nk.matchCreate = () => { throw new Error('no match'); };
  for (const who of [B, ...Array.from({ length: 10 }, (_, i) => id(100 + i))]) assert.equal(create(who).error, 'room_failed');
  mod.nk.matchCreate = make;
  assert.equal(codes(), 1);
  assert.equal(use(C, before.code).matchId, before.matchId);
  assert.equal(create(A).error, 'busy');
  later(11);
  assert.equal(create(A).error, undefined);

  // Every code that comes up is taken.
  const proto = mod.global.RacerProto as { roomCode: () => string };
  const real = proto.roomCode;
  proto.roomCode = () => 'AAAAAA';
  const taken = create(B);
  assert.equal(taken.code, 'AAAAAA');
  assert.equal(create(C).error, 'room_code_busy');
  assert.equal((codeRow('AAAAAA')!.value as { matchId: string }).matchId, taken.matchId, 'and stays with its room');
  proto.roomCode = real;

  // A code that cannot be removed does not stop the room.
  const { m, host, code, matchId } = room();
  use(B, code);
  const remove = mod.nk.storageDelete;
  mod.nk.storageDelete = () => { throw new Error('database is down'); };
  const friend = user(B);
  enter(m, friend);
  mod.nk.storageDelete = remove;
  m.loop([hello(host), hello(friend)]);
  assert.equal(state(m).phase, 'playing');
  assert.equal(use(C, code).error, 'room_full', `${matchId} is full, whatever the code says`);
}
{
  // The server stops: both are told as in any duel, and the code goes.
  const { m, code } = room();
  m.terminate(10);
  assert.deepEqual(cancels(m), [['server_shutdown', A]]);
  assert.equal(codeRow(code), undefined);
}

// ---- drop:<user>
{
  mod = server();
  const OK = '{"ok":true}';
  // Somebody who is not in the room: it ends at once.
  const waiting = room();
  use(B, waiting.code);
  assert.equal(waiting.m.signal(`drop:${B}`), OK);
  assert.deepEqual(cancels(waiting.m), [['player_left', A]]);
  assert.equal(waiting.m.signal(`drop:${A}`), OK, 'a room that is over confirms too');

  // Somebody who is in it stays and can still play ...
  const staying = pair();
  assert.equal(staying.m.signal(`drop:${B}`), OK);
  staying.m.ticks(5 * SECOND);
  assert.equal(state(staying.m).phase, 'joining');
  staying.m.loop([hello(staying.host), hello(staying.friend)]);
  assert.equal(state(staying.m).phase, 'playing');
  // ... and in a fight a drop changes nothing: a lost connection has its ten seconds as always.
  assert.equal(staying.m.signal(`drop:${A}`), OK);
  staying.m.leave([staying.friend]);
  assert.equal(staying.m.signal(`drop:${B}`), OK);
  staying.m.ticks(5 * SECOND);
  assert.equal(enter(staying.m, user(B, 'bea', 's2')).accept, true);
  assert.equal(state(staying.m).phase, 'playing');
  assert.deepEqual(cancels(staying.m), []);

  // ... but when they leave before the start, the room ends and they cannot come back.
  for (const both of [false, true]) {
    const leaving = pair();
    leaving.m.signal(`drop:${B}`);
    if (both) leaving.m.signal(`drop:${A}`);
    leaving.m.leave([leaving.friend]);
    leaving.m.ticks(1);
    assert.deepEqual(cancels(leaving.m), [['player_left', A]]);
    assert.deepEqual(leaving.m.joinAttempt(leaving.friend, hub(B)), { accept: false, rejectMessage: 'match_over' });
  }

  // Somebody who is not on the list.
  const quiet = pair();
  assert.equal(quiet.m.signal(`drop:${C}`), OK);
  assert.equal(quiet.m.signal(`end:${B}`), '{"ok":false,"error":"not_waiting"}', 'only the creator ends a room');
  for (const odd of ['', 'hello', A, `other:${A}`]) assert.equal(quiet.m.signal(odd), '{"ok":false,"error":"unknown_signal"}');
  quiet.m.ticks(5);
  assert.equal(state(quiet.m).phase, 'joining');
}

// ---- a room made with both players, as a trip of a party makes it: no code, no ten minutes
{
  mod.nk.sqlCalls.length = 0;
  const party = (wager = '0', joinS = '120') => mod.startMatch('sproto_duel', { players: JSON.stringify([A, B]), names: JSON.stringify({ [A]: 'ada', [B]: 'bea' }), wager, sim, joinS });
  const late = party();
  enter(late, user(A));
  late.ticks(119 * SECOND);
  assert.equal(state(late).phase, 'joining');
  late.ticks(2 * SECOND);
  assert.deepEqual(cancels(late), [['join_timeout', A]]);

  const nobody = party();
  nobody.ticks(121 * SECOND);
  assert.equal(state(nobody).outcome?.reason, 'join_timeout');
  const patient = party('0', '300');
  patient.ticks(299 * SECOND);
  assert.equal(state(patient).phase, 'joining', 'it waits as long as it was told, also with nobody in it');

  const gone = party();
  enter(gone, user(A));
  assert.equal(gone.signal(`drop:${B}`), '{"ok":true}');
  assert.deepEqual(cancels(gone), [['player_left', A]]);

  // Both in, late and one after the other, is a normal start. A room is never a wager, whatever it is asked for.
  for (const wager of ['0', '1']) {
    const m = party(wager);
    const [a, b] = [user(A, 'ada'), user(B, 'bea')];
    enter(m, a);
    m.loop([hello(a)]);
    m.ticks(100 * SECOND);
    enter(m, b);
    m.loop([hello(b)]);
    assert.equal(state(m).phase, 'playing');
    assert.equal(state(m).wager, false);
    assert.deepEqual(sent(m, OP.START).map(({ body }) => [body.names, body.wager]), [[['ada', 'bea'], null], [['ada', 'bea'], null]]);
  }
  assert.equal(mod.nk.sqlCalls.some((call) => call.sql.includes('wager')), false);
}

// Nakama answers a join before it calls matchJoin, so what a page says once can come before that (early_messages.ts).
// ---- a matchmade duel, whose pages say HELLO at once, and a page that comes back to a room it was ready in
{
  mod = server();
  const duel = mod.driver((mod.nk.matchCreate as (name: string, params: object) => string)('sproto_duel', { players: JSON.stringify([A, B]), names: '{}', sim, wager: '0' }));
  const early = (m: MatchDriver, who: ReturnType<typeof user>, fighter?: string) => {
    assert.equal(m.joinAttempt(who, hub(who.userId)).accept, true);
    m.loop([hello(who, fighter)]);
    assert.equal(sent(m, OP.START).length, 0);
    enter(m, who);
    m.ticks(1);
  };
  early(duel, user(A), 'vela');
  early(duel, user(B));
  assert.deepEqual(sent(duel, OP.START).map(({ to, body }) => [to, body.fighters]), [[[A], ['vela', 'rivet']], [[B], ['vela', 'rivet']]]);

  const { m, host, friend } = pair();
  m.leave([friend]);
  m.loop([hello(host)]);
  early(m, user(B, 'bea', 's2'));
  assert.equal(state(m).phase, 'playing');
}

console.log('fighter rooms tests ok');
