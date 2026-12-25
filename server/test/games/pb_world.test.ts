// The People's Bitcoin worlds: pb_world match shell over vendor/pb-sim.js and
// the pb.worlds RPC. Opcodes: peoples-bitcoin src/net/protocol.ts.
import assert from 'node:assert/strict';
import { checkRegistrations, loadModule, plain, presence } from '../unit/harness';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const SID_A = '33333333-3333-4333-8333-333333333333';
const SID_B = '44444444-4444-4444-8444-444444444444';
const OP = { HELLO: 1, INTENTS: 2, CHAT: 3, TRADE: 4, WELCOME: 101, SNAPSHOT: 102, DELTA: 103, CHAT_OUT: 104, TRADE_OUT: 105, KICK: 107 };

const mod = loadModule();
const sim = (mod.global.PbSim as { version: string }).version;
assert.equal(typeof sim, 'string');
assert.equal(mod.global.PB_SIM_VERSION, sim);

// Registrations sit in InitModule.
{
  const { issues } = checkRegistrations(mod.source);
  assert.deepEqual(issues, []);
  assert.ok(mod.registered.matches.has('pb_world'));
  assert.ok(mod.registered.rpcs.has('pb.worlds'));
}

// Economy SQL answers for the fake nk.
let earned = 0;
mod.nk.onSql('game.earn_tickets', (args) => {
  earned += Number((args as unknown[])[3]);
  return [{ result: JSON.stringify({ balance: earned }) }];
});
mod.nk.onSql("json_build_object('balance'", () => [{ result: JSON.stringify({ balance: 50, sessionCapLeft: 200, dailyCapLeft: 1000 }) }]);
mod.nk.onSql('game.spend_tickets', () => [{ result: JSON.stringify({ balance: 40 }) }]);

// pb.worlds creates worlds 1..2, reuses them, and registers them.
const first = mod.call<{ worlds: { world: number; matchId: string; players: number; max: number; sim: string }[] }>('pb.worlds', { userId: A, vars: { scope: 'game', game: 'peoples-bitcoin', sid: SID_A } });
assert.equal(first.worlds.length, 2);
assert.deepEqual(first.worlds.map((w) => w.world), [1, 2]);
assert.equal(first.worlds[0].max, 100);
assert.equal(first.worlds[0].sim, sim);
const again = mod.call<typeof first>('pb.worlds', { userId: A, vars: { scope: 'game', game: 'peoples-bitcoin', sid: SID_A } });
assert.deepEqual(again.worlds.map((w) => w.matchId), first.worlds.map((w) => w.matchId));
assert.throws(() => mod.call('pb.worlds', {}), (e: unknown) => (e as { message?: unknown }).message === 'unauthenticated');

// Label is the contract JSON.
const world1 = mod.driver(first.worlds[0].matchId);
assert.deepEqual(plain(JSON.parse(world1.match.label)), { game: 'peoples-bitcoin', kind: 'pb_world', world: 1, players: 0, max: 100, open: true, sim });

// Join x2: only game sessions of this game get in.
const pa = presence(A, 'Alice');
const pb = presence(B, 'Bob');
assert.equal(world1.joinAttempt(presence(A), { vars: null }).accept, false);
assert.equal(world1.joinAttempt(presence(A), { vars: { scope: 'game', game: 'nobu', sid: SID_A } }).accept, false);
world1.join([pa], { vars: { scope: 'game', game: 'peoples-bitcoin', sid: SID_A } });
world1.join([pb], { vars: { scope: 'game', game: 'peoples-bitcoin', sid: SID_B } });
world1.loop([
  { sender: pa, opCode: OP.HELLO, data: { proto: 1, sim } },
  { sender: pb, opCode: OP.HELLO, data: { proto: 1, sim } },
]);
assert.equal(world1.dispatcher.sent(OP.WELCOME).length, 2);
assert.ok(mod.nk.storage.has(`pb_online/status/${A}`), 'online row written');

// Loop x10 with a walk and chat: deltas flow, chat reaches Bob.
world1.loop([
  { sender: pa, opCode: OP.INTENTS, data: { seq: 1, intents: [{ type: 'walk', x: 27, y: 34 }] } },
  { sender: pa, opCode: OP.CHAT, data: { ch: 'public', text: 'hello world' } },
]);
world1.ticks(10);
type Body = { text?: string; reason?: string };
const toBob = world1.dispatcher.sent<Body>(OP.CHAT_OUT).filter((b) => (b.to ?? []).some((p) => p.userId === B));
assert.ok(toBob.some((b) => b.body.text === 'hello world'), 'public chat reached Bob');
assert.ok(world1.dispatcher.sent(OP.SNAPSHOT).length >= 2);
assert.ok(world1.dispatcher.sent(OP.DELTA).length > 0);
assert.match(world1.match.label, /"players":2/);

// Trade request reaches Bob.
world1.loop([{ sender: pa, opCode: OP.TRADE, data: { op: 'request', to: `p:${B}` } }]);
world1.ticks(1);
assert.ok(world1.dispatcher.sent<Body>(OP.CHAT_OUT).some((b) => (b.body.text ?? '').includes('wishes to trade')));

// Leave: after the grace period the character is saved with server-only permissions.
world1.leave([pa]);
world1.ticks(3 * 20);
const saved = mod.nk.storage.get(`pb_character/main/${A}`);
assert.ok(saved, 'character saved');
assert.equal(saved!.permissionRead, 0);
assert.equal(saved!.permissionWrite, 0);
assert.ok(!mod.nk.storage.has(`pb_online/status/${A}`), 'online row cleared');

// OCC: a newer write elsewhere supersedes this world's copy of Bob.
mod.nk.storage.set(`pb_character/main/${B}`, { value: { save: {} }, version: 'elsewhere', permissionRead: 0, permissionWrite: 0 });
world1.ticks(3 * 100);
const kicks = world1.dispatcher.sent<Body>(OP.KICK).map((b) => b.body.reason);
assert.ok(kicks.includes('superseded'), `kicks: ${kicks.join(',')}`);
assert.equal(mod.nk.storage.get(`pb_character/main/${B}`)!.version, 'elsewhere');

// Rejoining world 1 loads the saved character.
world1.join([presence(A, 'Alice', 's-again')], { vars: { scope: 'game', game: 'peoples-bitcoin', sid: SID_A } });
world1.loop([]);
assert.match(world1.match.label, /"players":1/);

// Signals: unknown and PM to someone offline.
assert.equal(world1.signal(JSON.stringify({ t: 'pm', to: B, from: 'x', fromName: 'X', fromWorld: 2, text: 'hi' })), 'offline');

// Terminate saves and kicks everyone.
world1.terminate(5);
assert.ok(world1.dispatcher.sent<Body>(OP.KICK).some((b) => b.body.reason === 'shutdown'));

// A second socket of the same user (another tab, or a reconnect before Nakama noticed the old
// socket died) takes over: the "superseded" KICK and the match kick reach the OLD socket, and
// the new one stays in and gets its welcome. The shell used to map the user id to the newest
// presence before host.join, so the host's user-addressed KICK reached the new socket instead
// and the old one stayed in the match as a ghost.
{
  const C = '55555555-5555-4555-8555-555555555555';
  const SID_C = '66666666-6666-4666-8666-666666666666';
  const world2 = mod.driver(first.worlds[1].matchId);
  const vars = { vars: { scope: 'game', game: 'peoples-bitcoin', sid: SID_C } };
  const oldTab = presence(C, 'Carol', 's-old');
  const newTab = presence(C, 'Carol', 's-new');
  world2.join([oldTab], vars);
  world2.loop([{ sender: oldTab, opCode: OP.HELLO, data: { proto: 1, sim } }]);
  assert.equal(world2.dispatcher.sent(OP.WELCOME).length, 1);
  world2.dispatcher.clear();
  world2.join([newTab], vars);
  world2.loop([{ sender: newTab, opCode: OP.HELLO, data: { proto: 1, sim } }]);
  world2.ticks(3);
  const kicked = world2.dispatcher.sent<Body>(OP.KICK).filter((b) => b.body.reason === 'superseded');
  assert.ok(kicked.length >= 1, 'the old socket is told it was superseded');
  for (const k of kicked) {
    assert.deepEqual(plain((k.to ?? []).map((p) => p.sessionId)), ['s-old'], 'superseded KICK goes to the old socket only');
  }
  assert.deepEqual(plain(world2.dispatcher.kicks.flat().map((p) => p.sessionId)), ['s-old'], 'the old socket is removed from the match');
  assert.ok(
    world2.dispatcher.sent(OP.WELCOME).some((b) => (b.to ?? []).some((p) => p.sessionId === 's-new')),
    'the new socket is welcomed',
  );
  // Nakama then reports the old socket's leave; the new socket stays the player.
  world2.leave([oldTab]);
  world2.dispatcher.clear();
  world2.ticks(3 * 20);
  assert.match(world2.match.label, /"players":1/);
  assert.ok(world2.dispatcher.sent(OP.DELTA).concat(world2.dispatcher.sent(OP.SNAPSHOT)).some((b) => (b.to ?? []).some((p) => p.sessionId === 's-new')), 'the new socket still gets world updates');
}

// The hub's chat mute (game.chat_mute) counts here as in the plaza: typed lines stop, quick chat and the rest go on.
{
  // gojaState: what the world remembers must survive as Nakama's JS runtime keeps it, where an assignment stores a copy.
  const hub = loadModule({ clock: 1_800_000_000_000, gojaState: true });
  const MUTED = "You're muted. Quick-chat still works.";
  /** When each account's mute ends (ms), as game.chat_mute has it now; the read throws while `down`. */
  const mutes = new Map<string, number>();
  let down = false;
  const MUTE_READ = 'AS until FROM game.chat_mute';
  hub.nk.onSql(MUTE_READ, (args) => {
    if (down) throw new Error('database is down');
    const until = mutes.get(String(args[0])) ?? 0;
    return [{ until: String(until > hub.clock!.now ? until : 0) }];
  });
  const reads = () => hub.nk.sqlCalls.filter((c) => c.sql.includes(MUTE_READ)).length;
  const vars = (sid: string) => ({ vars: { scope: 'game', game: 'peoples-bitcoin', sid } });
  const listed = hub.call<typeof first>('pb.worlds', { userId: A, ...vars(SID_A) });
  const world = hub.driver(listed.worlds[0]!.matchId);
  const alice = presence(A, 'Alice');
  const bob = presence(B, 'Bob');
  world.join([alice], vars(SID_A));
  world.join([bob], vars(SID_B));
  world.loop([alice, bob].map((sender) => ({ sender, opCode: OP.HELLO, data: { proto: 1, sim } })));

  type Line = { ch: string; text: string };
  const linesTo = (userId: string) =>
    world.dispatcher.sent<Line>(OP.CHAT_OUT).filter((b) => (b.to ?? []).some((p) => p.userId === userId)).map((b) => `${b.body.ch}: ${b.body.text}`);
  /** One loop (200 ms) with these chat messages from Alice; what she and Bob got from it. */
  const say = (...bodies: object[]) => {
    world.dispatcher.clear();
    world.loop(bodies.map((data) => ({ sender: alice, opCode: OP.CHAT, data })));
    return { alice: linesTo(A), bob: linesTo(B) };
  };
  const wait = (seconds: number) => world.ticks(seconds * 5);
  const typed = (text: string) => ({ ch: 'public', text });
  const minutes = (n: number) => hub.clock!.now + n * 60_000;

  // Nobody is muted: everything arrives. A player who types a lot costs one read, a silent one none.
  world.ticks(50);
  assert.equal(reads(), 0, 'nobody typed');
  assert.equal(say({ ch: 'quick', phrase: 'hi' }).bob.length, 1);
  assert.equal(reads(), 0, 'quick chat reads nothing');
  assert.deepEqual(say(typed('one')).bob, ['public: one']);
  assert.deepEqual(say({ ch: 'pm', to: 'Bob', text: 'two' }).bob, ['pm_in: two']);
  assert.deepEqual(say({ ch: 'reply', text: 'three' }).bob, ['pm_in: three']);
  assert.equal(reads(), 1, 'one read for three lines');

  // A mute that begins while the player is in the world counts within five seconds, for every kind of typed line.
  mutes.set(A, minutes(1));
  wait(5);
  assert.deepEqual(say(typed('four')), { alice: [`system: ${MUTED}`], bob: [] });
  // The next answer is due five seconds after the last one. The lines in between are dropped too.
  assert.deepEqual(say({ ch: 'pm', to: 'Bob', text: 'five' }, { ch: 'reply', text: 'six' }, typed('seven')), { alice: [], bob: [] });
  wait(4);
  assert.ok(world.dispatcher.sent(OP.DELTA).length > 0);
  assert.ok(!world.dispatcher.broadcasts.some((b) => String(b.data).includes('seven')), 'the words are not above her head either');
  assert.deepEqual(say(typed('eight')), { alice: [], bob: [] }, 'no second answer after 4.4 s');
  wait(1);
  assert.deepEqual(say({ ch: 'pm', to: 'Bob', text: 'nine' }), { alice: [`system: ${MUTED}`], bob: [] });
  wait(5);
  assert.deepEqual(say({ ch: 'reply', text: 'ten' }), { alice: [`system: ${MUTED}`], bob: [] });

  // Quick chat, a trade request and the other players are not held back.
  const quick = say({ ch: 'quick', phrase: 'hi' });
  assert.equal(quick.bob.length, 1);
  assert.ok(!quick.alice.includes(`system: ${MUTED}`));
  assert.match(say({ ch: 'quick', phrase: 'hi', pm: 'Bob' }).bob.join(), /^pm_in: /);
  world.dispatcher.clear();
  world.loop([
    { sender: alice, opCode: OP.TRADE, data: { op: 'request', to: `p:${B}` } },
    { sender: bob, opCode: OP.CHAT, data: typed('eleven') },
  ]);
  assert.ok(linesTo(B).some((l) => l.includes('wishes to trade')), linesTo(B).join());
  assert.ok(linesTo(A).includes('public: eleven'));
  world.loop([{ sender: alice, opCode: OP.CHAT, data: 'not json' }]);
  assert.ok(hub.logger.lines.some((l) => /strike .* not json/.test(l.message)), 'a broken message is the host\'s to refuse, as before');

  // The mute runs out: the next line is heard at once.
  mutes.set(A, hub.clock!.now + 6_000);
  wait(5);
  assert.deepEqual(say(typed('twelve')).bob, []);
  wait(1);
  assert.deepEqual(say(typed('thirteen')).bob, ['public: thirteen']);

  // A mute that is lifted early counts within five seconds.
  mutes.set(A, minutes(60));
  wait(5);
  assert.deepEqual(say(typed('fourteen')).bob, []);
  mutes.delete(A);
  wait(5);
  assert.deepEqual(say(typed('fifteen')).bob, ['public: fifteen']);

  // The read fails: a mute the world knows stays, and a player it knows nothing about may talk, as in the plaza.
  mutes.set(A, hub.clock!.now + 20_000);
  wait(5);
  assert.deepEqual(say(typed('sixteen')).bob, []);
  down = true;
  wait(5);
  const before = reads();
  assert.deepEqual(say(typed('seventeen')), { alice: [`system: ${MUTED}`], bob: [] });
  assert.deepEqual(say(typed('eighteen')).bob, []);
  assert.equal(reads(), before + 1, 'a failed read is not repeated for every line');
  wait(10);
  assert.deepEqual(say(typed('nineteen')).bob, ['public: nineteen'], 'the known mute ran out');
  world.dispatcher.clear();
  world.loop([{ sender: bob, opCode: OP.CHAT, data: typed('twenty') }]);
  assert.deepEqual(linesTo(A), ['public: twenty']);
  down = false;

  // Muted before the first line: that line's read and answer count for the ones right after it, even though the
  // database fails in between.
  const C = '55555555-5555-4555-8555-555555555555';
  const carol = presence(C, 'Carol');
  mutes.set(C, minutes(60));
  world.join([carol], vars('66666666-6666-4666-8666-666666666666'));
  world.loop([{ sender: carol, opCode: OP.HELLO, data: { proto: 1, sim } }]);
  const earlier = reads();
  world.dispatcher.clear();
  world.loop([{ sender: carol, opCode: OP.CHAT, data: typed('first') }]);
  down = true;
  world.loop(['second', 'third'].map((text) => ({ sender: carol, opCode: OP.CHAT, data: typed(text) })));
  down = false;
  assert.deepEqual(linesTo(B), []);
  assert.deepEqual(linesTo(C), [`system: ${MUTED}`]);
  assert.equal(reads(), earlier + 1);

  // Typing without end still ends in the host's flood kick, muted or not.
  mutes.set(A, minutes(60));
  wait(5);
  say(...Array.from({ length: 41 }, (_v, i) => typed(`flood ${i}`)));
  assert.deepEqual(linesTo(B), []);
  assert.deepEqual(world.dispatcher.sent<Body>(OP.KICK).map((b) => b.body.reason), ['flood']);

  // Whoever leaves is forgotten, also when a line of theirs is still on its way.
  world.leave([alice, bob, carol]);
  assert.deepEqual(say(typed('twenty-one')), { alice: [], bob: [] });
  assert.deepEqual(plain((world.state as { mutes: object }).mutes), {});
}

// Nakama 3.41 freezes the global after InitModule. The sim loads on the first world, so its
// bundled zod must not write globalThis (it threw "Cannot add property __zod_globalConfig").
// Goja throws on that write; node:vm runs the bundle sloppy and drops it, so check the source too.
{
  const frozen = loadModule();
  assert.doesNotMatch(frozen.source, /globalThis\)?\.__zod_/, 'pb-sim zod globals are rewritten to a local holder');
  Object.freeze(frozen.global);
  const listed = frozen.call<typeof first>('pb.worlds', { userId: A, vars: { scope: 'game', game: 'peoples-bitcoin', sid: SID_A } });
  assert.equal(listed.worlds.length, 2);
  const w = frozen.driver(listed.worlds[0].matchId);
  w.join([presence(A, 'Alice')], { vars: { scope: 'game', game: 'peoples-bitcoin', sid: SID_A } });
  w.loop([{ sender: presence(A, 'Alice'), opCode: OP.HELLO, data: { proto: 1, sim } }]);
  assert.equal(w.dispatcher.sent(OP.WELCOME).length, 1);
  assert.equal(Object.keys(frozen.global).some((k) => k.startsWith('__zod_')), false, 'zod globals stay inside the sim');
}

// The Gavel for a player who finished The Way Out before the item existed (docs/contracts/items-rewards.md,
// section 5.4). The world reports a quest once, so a join reads the saved character and awards from that.
{
  interface Save { save: { player: { quests: Record<string, { done: unknown[]; complete: boolean; choices: unknown[] }>; ledger: { questReports: Record<string, unknown> } } } }
  const late = loadModule();
  const PbSim = late.global.PbSim as { createWorldHost(options: { io: Record<string, unknown> }): unknown };
  const make = PbSim.createWorldHost;
  let io: { loadProfile(who: object): unknown } | null = null;
  PbSim.createWorldHost = (options) => { io ??= options.io as unknown as typeof io; return make(options); };
  const owned = new Set<string>();
  late.nk.onSql(/FROM game\.item_owned WHERE user_id = \$1::uuid AND item_id = 'pb_gavel'/, (args) => (owned.has(String(args[0])) ? [{ owned: 1 }] : []));
  late.nk.onSql(/SELECT game\.award_event\(/, (args) => { owned.add(String(args[0])); return [{ result: JSON.stringify({ granted_items: ['pb_gavel'] }) }]; });
  late.nk.onSql(/FROM game\.relic_claim WHERE user_id = \$1::uuid/, () => [{ result: JSON.stringify(['genesis_shard']) }]);
  const awards = () => late.nk.sqlCalls.filter((c) => c.sql.includes('SELECT game.award_event('));
  const vars = (sid: string) => ({ scope: 'game', game: 'peoples-bitcoin', sid });
  const world = late.driver(late.call<typeof first>('pb.worlds', { userId: A, vars: vars(SID_A) }).worlds[0]!.matchId);
  /** One visit: join, play a moment, leave, and let the world save the character. */
  const visit = (socket: string, sid: string) => {
    const p = presence(A, 'Alice', socket);
    assert.equal(world.join([p], { vars: vars(sid) })[0]!.accept, true);
    world.loop([{ sender: p, opCode: OP.HELLO, data: { proto: 1, sim } }]);
    world.leave([p]);
    world.ticks(3 * 20);
  };
  const row = () => late.nk.storage.get(`pb_character/main/${A}`)!;
  const setQuest = (complete: boolean) => {
    const value = plain(row().value) as unknown as Save;
    value.save.player.quests.quest_way_out = { done: [], complete, choices: [] };
    // Reported long ago: the world itself will not report it again.
    value.save.player.ledger.questReports = { quest_way_out: { tick: 1, acked: true } };
    row().value = { ...value };
  };

  visit('s-1', SID_A);
  assert.equal(awards().length, 0, 'a new player has no saved character');
  setQuest(false);
  visit('s-2', SID_A);
  assert.equal(awards().length, 0, 'the quest is not finished');
  setQuest(true);
  visit('s-3', SID_B);
  assert.equal(awards().length, 1, 'a finished quest gives the Gavel at the next join');
  const args = plain(awards()[0]!.args);
  assert.deepEqual(args.slice(0, 5), [A, 'peoples-bitcoin', 'pb.quest_complete', '{"questId":"quest_way_out"}', `srv:pb_gavel:${SID_B}`]);
  const rule = plain((late.global.ItemCatalog as { RULES: { itemId: string; game: string; event: string; match: object }[] }).RULES).find((r) => r.itemId === 'pb_gavel')!;
  assert.deepEqual([rule.game, rule.event, rule.match], [args[1], args[2], JSON.parse(String(args[3]))]);
  visit('s-4', SID_A);
  assert.equal(awards().length, 1, 'an owner is not awarded again');

  // The profile the host gets is the same with the award, without it, and when any step of it fails.
  const load = () => plain(io!.loadProfile({ userId: A, sid: SID_A })) as { relics: string[]; effects: object };
  const expected = load();
  assert.deepEqual(expected.relics, ['genesis_shard']);
  owned.clear();
  assert.deepEqual(load(), expected);
  assert.equal(awards().length, 2, 'that load made the award');
  const read = late.nk.storageRead;
  const inventory = late.global.HubInventory as { award: unknown };
  const award = inventory.award;
  const fail = (what: string) => () => { throw new Error(`${what} failed`); };
  for (const [what, break_, mend] of [
    ['owned read', () => late.nk.onSql(/FROM game\.item_owned WHERE user_id = \$1::uuid AND item_id = 'pb_gavel'/, fail('owned read')), () => late.nk.onSql(/FROM game\.item_owned WHERE user_id = \$1::uuid AND item_id = 'pb_gavel'/, () => [])],
    ['character read', () => { late.nk.storageRead = fail('character read') as typeof read; }, () => { late.nk.storageRead = read; }],
    ['award', () => { inventory.award = fail('award'); }, () => { inventory.award = award; }],
  ] as const) {
    owned.clear();
    late.logger.lines.length = 0;
    break_();
    assert.deepEqual(load(), expected, `${what}: the same profile`);
    assert.ok(late.logger.lines.some((l) => l.level === 'warn' && l.message.includes('gavel catch-up failed') && l.message.includes(`${what} failed`)), `${what}: logged`);
    mend();
  }
  assert.equal(awards().length, 2);
  // A character row in a shape this code does not know is left alone.
  for (const value of [{}, { save: null }, { save: { player: {} } }, { save: { player: { quests: { quest_way_out: { complete: 'yes' } } } } }]) {
    row().value = value;
    assert.deepEqual(load(), expected);
  }
  assert.equal(awards().length, 2);
}

// Nakama answers a join before it calls matchJoin, so what a page says once can come before that (early_messages.ts).
{
  const hub = loadModule({ gojaState: true });
  const vars = { vars: { scope: 'game', game: 'peoples-bitcoin', sid: SID_A } };
  const world = hub.driver(hub.call<typeof first>('pb.worlds', { userId: A, ...vars }).worlds[0]!.matchId);
  const alice = presence(A, 'Alice');
  assert.equal(world.joinAttempt(alice, vars).accept, true);
  world.loop([{ sender: alice, opCode: OP.HELLO, data: { proto: 1, sim } }]);
  assert.equal(world.dispatcher.broadcasts.length, 0);
  world.join([alice], vars);
  world.ticks(5);
  assert.deepEqual([OP.WELCOME, OP.SNAPSHOT].map((op) => world.dispatcher.sent(op).length), [1, 1]);
  // Whoever has not said HELLO after 20 s is sent away.
  world.ticks(30 * 5);
  assert.deepEqual([world.dispatcher.sent(OP.KICK).length, world.dispatcher.kicks.length], [0, 0]);
}

console.log('pb_world ok');
