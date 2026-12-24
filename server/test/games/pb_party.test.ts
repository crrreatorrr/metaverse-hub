// The People's Bitcoin world of a party's trip: the adapter in games/pb_rpcs.ts, with the real worlds. The trip itself,
// through the RPCs, is in server/test/pg/pb_party.test.ts. That nothing changes for players without a party is in
// server/test/unit/pb_worlds_pin.test.ts.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadModule, plain, presence, type LoadedModule, type MatchDriver } from '../unit/harness';

const GAME = 'peoples-bitcoin';
const NOW = 1_700_000_000_000;
const OP = { HELLO: 1, KICK: 107 };
const PIN = JSON.parse(readFileSync(new URL('../../modules/vendor/pb-sim.pin.json', import.meta.url), 'utf8')) as { simVersion: string; protocolVersion: number };
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
/** Six friends, and somebody who is not with them. */
const CREW = [1, 2, 3, 4, 5, 6].map(id);
const [ANN, BEN] = CREW as [string, string];
const EVE = id(9);

interface Room { travelId: string; leaderId: string; roster: string[]; names: Record<string, string>; options: Record<string, string | number> }
interface Adapter {
  game: string; room: string; min: number; seats: number; flag: string;
  versions(): Record<string, string>;
  member(nk: unknown, logger: unknown, userId: string): string;
  check(ctx: unknown, logger: unknown, nk: unknown, options: Record<string, string | number>, coming?: number): string;
  open(ctx: unknown, logger: unknown, nk: unknown, room: Room): string;
  drop(nk: unknown, logger: unknown, matchId: string, userId: string): boolean;
  follow(nk: unknown, logger: unknown, matchId: string): string;
}
interface World { world: number; matchId: string; players: number }

/** A server with the worlds that PB_WORLDS says, each with this many players. */
function server(players: number[] = [0, 0], env: Record<string, string> = { PB_WORLDS: String(players.length) }) {
  const mod = loadModule({ clock: NOW, gojaState: true, env });
  const adapter = (mod.global.PartyTravel as { adapterOf(game: string): Adapter | null }).adapterOf(GAME)!;
  const list = () => mod.call<{ worlds: World[] }>('pb.worlds', { userId: EVE, vars: {} }).worlds;
  const first = list();
  const fill = (n: number, count: number) => {
    const { presences } = mod.driver(list()[n - 1]!.matchId).match;
    presences.clear();
    for (let i = 0; i < count; i += 1) presences.set(`filler ${i}`, presence(`filler ${i}`));
  };
  players.forEach((count, n) => fill(n + 1, count));
  const roster = (size: number) => CREW.slice(0, size);
  const open = (size: number) => adapter.open(mod.ctx({ userId: ANN }), mod.logger, mod.nk, { travelId: id(50), leaderId: ANN, roster: roster(size), names: {}, options: {} });
  const check = (options: Record<string, string | number> = {}, coming?: number) => adapter.check(mod.ctx({ userId: ANN }), mod.logger, mod.nk, options, coming);
  /** The number of the world with this match. */
  const number = (matchId: string) => list().find((world) => world.matchId === matchId)?.world;
  return { mod, adapter, first, list, fill, open, check, number };
}
const row = (mod: LoadedModule, n: number) => plain(mod.nk.storage.get(`pb_registry/world-${n}/00000000-0000-0000-0000-000000000000`)!.value) as { matchId: string; world: number; was?: string[] };
const session = (userId: string) => ({ userId, vars: { scope: 'game', game: GAME, sid: `10000000-0000-4000-8000-${userId.slice(-12)}` } });
const socket = (userId: string, page = 'a') => presence(userId, `name ${userId.slice(-2)}`, `${userId.slice(-3)}-${page}`);
const come = (m: MatchDriver, userId: string, page = 'a') => plain(m.join([socket(userId, page)], session(userId))[0]!);

// ---- the adapter: its values and its refusals
{
  const { mod, adapter, check } = server();
  assert.ok(adapter, "The People's Bitcoin has a world for a party");
  assert.deepEqual([adapter.game, adapter.room, adapter.min, adapter.seats, adapter.flag], [GAME, 'world', 1, 6, 'party_peoples_bitcoin']);
  assert.ok(adapter.seats <= (mod.global.GameRegistry as { get(id: string): { seats: number } }).get(GAME).seats);
  assert.equal(adapter.member(mod.nk, mod.logger, ANN), '', 'online play has no switch of its own');

  assert.equal(check(), '');
  for (const options of [{ world: 2 }, { sim: 'x' }] as Record<string, string | number>[]) assert.equal(check(options), 'bad_options');
  mod.call('maint.begin', {}, { deadline: Math.floor(NOW / 1000) + 60 });
  assert.equal(check(), 'maintenance');
  mod.call('maint.end', {}, {});
  assert.equal(check(), '');
}

// ---- the versions are the pins of HELLO: with these a page stays in the world, with others it is put out
{
  const { mod, adapter, first } = server();
  const { constants } = mod.global.PbSim as { constants(): { PROTOCOL_VERSION: number; SIM_VERSION: string } };
  assert.deepEqual(plain(adapter.versions()), { proto: String(constants().PROTOCOL_VERSION), sim: constants().SIM_VERSION });
  assert.deepEqual(plain(adapter.versions()), { proto: String(PIN.protocolVersion), sim: PIN.simVersion });
  const m = mod.driver(first[0]!.matchId);
  const { proto, sim } = adapter.versions() as { proto: string; sim: string };
  const hello = (userId: string, data: object) => {
    assert.deepEqual(come(m, userId), { accept: true });
    m.dispatcher.clear();
    m.loop([{ sender: socket(userId), opCode: OP.HELLO, data }]);
    m.ticks(2);
    return m.dispatcher.sent<{ reason: string }>(OP.KICK).map(({ body }) => body.reason);
  };
  assert.deepEqual(hello(ANN, { proto: Number(proto), sim }), []);
  assert.deepEqual(hello(BEN, { proto: Number(proto), sim: 'other' }), ['sim_mismatch']);
  assert.deepEqual(hello(CREW[2]!, { proto: Number(proto) + 1, sim }), ['sim_mismatch']);
}

// ---- one world for everybody: the lowest number in which the players and the whole party stay under the 90
for (const [players, size, goes] of [
  [[0, 0], 1, 1], [[0, 0], 6, 1],
  [[84, 0], 6, 1], [[85, 0], 6, 2], [[85, 0], 5, 1], [[89, 0], 1, 1], [[89, 0], 2, 2], [[90, 0], 1, 2],
  // Everybody for himself would still find a place, the party would not. So the next number opens.
  [[85, 86], 6, 3], [[89, 89], 2, 3], [[89, 89], 1, 1], [[100, 100], 1, 3],
  // An emptier world with a higher number is no reason.
  [[80, 0, 0], 6, 1],
] as [number[], number, number][]) {
  const what = `${size} into ${players.join(' and ')}`;
  const { mod, first, open, check, list, number } = server(players);
  const before = mod.nk.matches.size;
  assert.equal(check({}, size), '', what);
  assert.equal(mod.nk.matches.size, before, 'to look makes no world');
  const matchId = open(size);
  assert.equal(number(matchId), goes, what);
  assert.equal(mod.nk.matches.size, before + (goes > players.length ? 1 : 0), what);
  assert.deepEqual(list().slice(0, players.length).map((world) => world.matchId), first.map((world) => world.matchId), 'the others stay');
  assert.equal(open(size), matchId, 'nobody has come yet, so the next one goes there too');
}

// ---- the hard limit: 50 worlds, and then busy
{
  const { mod, open, check, fill, number } = server(new Array<number>(50).fill(88), { PB_WORLDS: '60' });
  assert.deepEqual([check({}, 2), check({}, 3), check()], ['', 'busy', '']);
  assert.equal(number(open(2)), 1);
  assert.throws(() => open(3), /no world has 3 places/, 'filled up between the question and the opening');
  assert.equal([...mod.nk.matches.values()].filter((match) => match.module === 'pb_world').length, 50);
  // A world whose match has ended has places, and gets its match when somebody goes there.
  mod.driver(row(mod, 40).matchId).match.ended = true;
  assert.equal(check({}, 6), '');
  assert.equal(number(open(6)), 40);
  fill(40, 88);
  fill(7, 84);
  assert.deepEqual([check({}, 6), number(open(6))], ['', 7]);
  assert.equal(check({}, 7), 'busy');
}
{
  // Below the limit a full house is no reason to refuse.
  const { check, open, number } = server(new Array<number>(49).fill(100));
  assert.equal(check({}, 6), '');
  assert.equal(number(open(6)), 50);
}

// ---- no world could be registered: the hub hears it, and lets the page try again
{
  const { mod, open } = server([0]);
  mod.driver(row(mod, 1).matchId).match.ended = true;
  mod.nk.matchCreate = () => { throw new Error('no match'); };
  assert.throws(() => open(2), /no match/);
}

// ---- 20 and 23. the world is public. A drop is confirmed at once and does nothing, in the world or for the next visit
{
  const { mod, adapter, first } = server();
  const m = mod.driver(first[0]!.matchId);
  for (const who of [ANN, BEN, EVE]) assert.deepEqual(come(m, who), { accept: true }, 'also somebody who is not of the party');
  const sim = PIN.simVersion;
  m.loop([ANN, BEN, EVE].map((who) => ({ sender: socket(who), opCode: OP.HELLO, data: { proto: 1, sim } })));
  m.dispatcher.clear();
  const before = [mod.nk.sqlCalls.length, mod.nk.storage.size, mod.logger.lines.length];
  for (const who of [BEN, EVE, id(77)]) for (const matchId of [m.match.matchId, 'gone', '']) assert.equal(adapter.drop(mod.nk, mod.logger, matchId, who), true);
  assert.deepEqual([mod.nk.signals, mod.nk.sqlCalls.length, mod.nk.storage.size, mod.logger.lines.length], [[], ...before]);
  m.ticks(10);
  assert.deepEqual([m.dispatcher.kicks, m.dispatcher.sent(OP.KICK), m.match.presences.size], [[], [], 3], 'nobody is put out');
  m.leave([socket(BEN)]);
  assert.deepEqual(come(m, BEN, 'b'), { accept: true });
}

// ---- the friend who comes last, when the world has filled up meanwhile: its own limit counts, not the 90 of the choice
{
  const { mod, first } = server();
  const m = mod.driver(first[0]!.matchId);
  for (let n = 100; n < 199; n += 1) assert.deepEqual(come(m, id(n)), { accept: true });
  assert.deepEqual(come(m, ANN), { accept: true }, 'the hundredth');
  assert.deepEqual(come(m, BEN), { accept: false, rejectMessage: 'world_full' });
}

// ---- a restart: the world with the same number goes on in another match, and the old id leads to it
{
  const { mod, adapter, first, list, fill } = server([0, 0, 0]);
  const follow = (matchId: string) => adapter.follow(mod.nk, mod.logger, matchId);
  const end = (n: number) => { const { matchId } = row(mod, n); mod.driver(matchId).match.ended = true; return matchId; };
  const third = first[2]!.matchId;
  assert.deepEqual(row(mod, 3), { matchId: third, world: 3 }, 'the first match of a world: the row is as it always was');
  assert.equal(follow(third), third, 'it still runs');

  for (const n of [1, 2, 3]) end(n);
  const next = follow(third);
  assert.notEqual(next, third);
  assert.deepEqual(row(mod, 3), { matchId: next, world: 3, was: [third] });
  assert.equal((mod.driver(next).state as { worldNo: number }).worldNo, 3);
  assert.equal(follow(third), next, 'the next friend goes to the same one');
  assert.notEqual(row(mod, 1).matchId, next);

  // The list of the worlds may be asked first. It is the same match, also when the world is busy by then.
  end(3);
  const listed = list();
  assert.deepEqual(Object.keys(listed[2]!), ['world', 'matchId', 'players', 'max', 'sim']);
  fill(3, 95);
  for (const old of [third, next]) assert.equal(follow(old), listed[2]!.matchId);

  // Some restarts back, and not all of them.
  const ids = [listed[2]!.matchId];
  for (let n = 0; n < 6; n += 1) { end(3); ids.unshift(follow(ids[0]!)); }
  assert.deepEqual(row(mod, 3), { matchId: ids[0], world: 3, was: ids.slice(1, 6) });
  const matches = mod.nk.matches.size;
  for (const unknown of [third, 'another game', '']) assert.equal(follow(unknown), '');
  assert.equal(mod.nk.matches.size, matches, 'and nothing is made for it');
}

console.log('pb party tests ok');
