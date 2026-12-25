// The message a page says once can reach a match before the matchJoin of its socket (src/early_messages.ts).
// What each room does with it is in the room's own test. Here: what waits, and that nothing stays behind.
// Run: npx tsx server/test/unit/early_messages.test.ts
import assert from 'node:assert/strict';
import { loadModule, plain, presence, type Presence } from './harness';

type Message = { sender: Presence; opCode: number; data: string | ArrayBuffer };
type Room = { early?: Record<string, { tick: number; text: string }> };
type Sort = (nk: unknown, room: Room, messages: Message[], tick: number, opCode: number, here: (userId: string) => Presence | null | undefined) => Message[];

const mod = loadModule();
const { sort, KEEP_TICKS } = mod.global.EarlyMessages as { sort: Sort; KEEP_TICKS: number };
const HELLO = 1;
const [ann, annAgain, ben] = [presence('ann', 'ann', 'a1'), presence('ann', 'ann', 'a2'), presence('ben', 'ben', 'b1')];
const say = (sender: Presence, data: string | ArrayBuffer, opCode = HELLO): Message => ({ sender, opCode, data });

const present: Record<string, Presence | null> = {};
const room: Room = {};
const loop = (tick: number, ...messages: Message[]) =>
  sort(mod.nk, room, messages, tick, HELLO, (userId) => present[userId]).map((m) => [m.sender.sessionId, m.opCode, m.data]);
const waiting = () => Object.keys(room.early ?? {});

// Who is here is heard at once, and nothing is kept.
present.ben = ben;
assert.deepEqual(plain(loop(1, say(ben, 'hi'), say(ben, 'x', 2))), [['b1', HELLO, 'hi'], ['b1', 2, 'x']]);
assert.equal('early' in room, false);

// Who is not here waits: the newest message of a socket, and only of the kind that is said once.
const bytes = new TextEncoder().encode('second').buffer as ArrayBuffer;
assert.deepEqual(plain(loop(2, say(ann, 'first'), say(ann, bytes), say(ann, 'x', 2), say(ben, 'y', 2))), [['a1', 2, 'x'], ['b1', 2, 'y']]);
assert.deepEqual([waiting(), room.early!.a1!.text], [['a1'], 'second']);
assert.deepEqual(plain(loop(3)), []);
// It comes once, before what the page said since.
present.ann = ann;
assert.deepEqual(plain(loop(4, say(ann, 'third'))), [['a1', HELLO, 'second'], ['a1', HELLO, 'third']]);
assert.equal('early' in room, false);
assert.deepEqual(plain(loop(5)), []);

// A page that loads again has a new socket. The old one's words do not count for it.
loop(6, say(annAgain, 'new'));
present.ann = annAgain;
assert.deepEqual(plain(loop(7, say(ann, 'late'))), [['a2', HELLO, 'new']]);
assert.deepEqual(waiting(), ['a1']);

// A socket that never comes is forgotten. So is a message that is not text.
for (let tick = 8; tick < 7 + KEEP_TICKS; tick += 1) loop(tick);
assert.deepEqual(waiting(), ['a1']);
loop(7 + KEEP_TICKS);
assert.equal('early' in room, false);
loop(500, say(ann, new Uint8Array([0xff, 0xfe]).buffer));
assert.equal('early' in room, false);

console.log('early messages ok');
