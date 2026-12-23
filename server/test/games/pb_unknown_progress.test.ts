// A character saved by a newer People's Bitcoin build enters a world whose vendored sim is older.
// The sim used to drop every item, quest and skill it did not know, and this world's next save made
// the loss final. They must survive the join, the save while playing and the leave, stay out of
// every message, and return once a sim knows them.
import assert from 'node:assert/strict';
import { loadModule, plain, presence, type Presence } from '../unit/harness';
import { addFuture, assertFutureKept, FUTURE, KEPT_NOTICE, type PbSave } from './pb_future';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const SID: Record<string, string> = { [A]: '33333333-3333-4333-8333-333333333333', [B]: '44444444-4444-4444-8444-444444444444' };
const OP = { HELLO: 1, INTENTS: 2, SNAPSHOT: 102, DELTA: 103, CHAT_OUT: 104 };
const ROW = `pb_character/main/${A}`;
/** Loops: three to a 600 ms tick. The world saves every 100 ticks, and 17 ticks after a leave. */
const SAVE_LOOPS = 3 * 101;
const LEAVE_LOOPS = 3 * 20;

const mod = loadModule();
mod.nk.onSql("json_build_object('balance'", () => [{ result: JSON.stringify({ balance: 50, sessionCapLeft: 200, dailyCapLeft: 1000 }) }]);
const sim = (mod.global.PbSim as { version: string }).version;
const varsOf = (userId: string) => ({ scope: 'game', game: 'peoples-bitcoin', sid: SID[userId]! });
const listed = mod.call<{ worlds: { matchId: string }[] }>('pb.worlds', { userId: A, vars: varsOf(A) });
const world = mod.driver(listed.worlds[0]!.matchId);

function enter(who: Presence): void {
  assert.equal(world.join([who], { vars: varsOf(who.userId) })[0]!.accept, true);
  world.loop([{ sender: who, opCode: OP.HELLO, data: { proto: 1, sim } }]);
}
const row = () => mod.nk.storage.get(ROW)!;
const saved = () => (plain(row().value) as { save: PbSave }).save;
/** Rewrites the stored character while its player is away. */
function store(change: (save: PbSave) => void): void {
  const save = saved();
  change(save);
  mod.nk.storage.set(ROW, { ...row(), value: { save }, version: `${row().version}-edited` });
}
const reached = (userId: string) => world.dispatcher.broadcasts.filter((b) => !b.presences || b.presences.some((p) => p.userId === userId));

const alice = presence(A, 'Alice');
const bob = presence(B, 'Bob');
enter(alice);
world.leave([alice]);
world.ticks(LEAVE_LOOPS);
store((save) => addFuture(save));

// Join, play beside Bob long enough for a save, and leave.
enter(bob);
enter(alice);
world.loop([{ sender: alice, opCode: OP.INTENTS, data: { seq: 1, intents: [{ type: 'walk', x: 27, y: 34 }] } }]);
const loaded = row().version;
world.ticks(SAVE_LOOPS);
assert.notEqual(row().version, loaded, 'the world saved while they played');
assertFutureKept(saved(), 'after a save while playing');
const played = row().version;
world.leave([alice]);
world.ticks(LEAVE_LOOPS);
assert.notEqual(row().version, played, 'the world saved after the leave');
assertFutureKept(saved(), 'after the leave');
assert.equal(row().permissionRead, 0, 'no client can read the stored character');

// Bob saw Alice, and neither was sent any of it. Alice is told once that something waits.
assert.ok(reached(B).some((b) => (b.opCode === OP.SNAPSHOT || b.opCode === OP.DELTA) && b.data.includes(A)), 'Bob saw Alice');
assert.ok(reached(A).some((b) => b.opCode === OP.SNAPSHOT && b.data.includes('"inventory"')), 'Alice got her own character');
for (const b of world.dispatcher.broadcasts) assert.ok(!b.data.includes(FUTURE), `op ${b.opCode} carries an unknown id: ${b.data.slice(0, 300)}`);
const notices = (userId: string) => reached(userId).filter((b) => b.opCode === OP.CHAT_OUT && KEPT_NOTICE.test(b.data)).length;
assert.equal(notices(A), 1);
assert.equal(notices(B), 0);

// A second visit starts from what this world wrote itself.
enter(alice);
world.leave([alice]);
world.ticks(LEAVE_LOOPS);
assertFutureKept(saved(), 'after a second visit');

// Once the sim knows an item, it goes back where it was.
store((save) => {
  for (const item of save.player.unknownItems!) if (item.from === 'pack') item.itemId = 'item_hash_crystal';
});
enter(alice);
world.leave([alice]);
world.ticks(LEAVE_LOOPS);
assert.deepEqual(saved().player.inventory[9], { itemId: 'item_hash_crystal', qty: 3 });
assert.equal(saved().player.unknownItems!.length, 2, 'the others still wait');

console.log('pb unknown progress ok');
