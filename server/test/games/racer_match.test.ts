// Sproto Racer online races (games/racer_match.ts, games/racer_protocol.ts, vendor/racer-sim.js).
// The vendored match host runs for real here: players join, say HELLO, ready up, send inputs,
// drop and come back, and the race runs to its result. The game's own tests cover the host and
// the client that corrects itself against it; these cover what the hub adds around the host.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { checkRegistrations, loadModule, plain, presence, type LoadedModule, type MatchDriver, type Presence } from '../unit/harness';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const BUNDLE = readFileSync(join(root, 'server/modules/vendor/racer-sim.js'), 'utf8');
const PIN = JSON.parse(readFileSync(join(root, 'server/modules/vendor/racer-sim.pin.json'), 'utf8')) as {
  kind: string; repo: string; commit: string; bundleBytes: number; game: string; netVersion: string; simVersion: string; bundleSha256: string; smokeHash240: string;
};

const GAME = 'sproto-racer';
const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const C = '00000000-0000-4000-8000-00000000000c';
const SID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OP = { HELLO: 1, WELCOME: 2, READY: 3, START: 4, INPUT: 5, RESULT: 7, LOBBY: 9, PING: 10, PONG: 11, INPUTS: 14, KEYFRAME: 17, SEAT: 18, ERROR: 19 };
const RATE = 60;
const COURSES = ['track01', 'track02', 'track03', 'track04', 'track05', 'track06', 'track07', 'track08', 'track09'];

const session = (userId: string, game = GAME) => ({ userId, vars: { scope: 'game', game, sid: SID } });
const server = {};
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const flagRow = (state: string) => (args: unknown[]) => (String(args[0]) === 'racer_online' ? [{ result: JSON.stringify({ state, allowlist: [], percent: 0 }) }] : []);

function load(flag: 'on' | 'off'): LoadedModule {
  // jsonState: Nakama hands the state back as plain data on every callback, so nothing live may sit in it.
  return loadModule({ clock: 1_700_000_000_000, jsonState: true, sql: [[/FROM game\.server_flags/, flagRow(flag)]] });
}

interface Sent { opCode: number; text: string | null; bytes: Uint8Array | null; buffer: ArrayBuffer | null; to: Presence[] }

/** Records every broadcast as the handler made it, and checks what Nakama 3.41 would reject. */
function tap(m: MatchDriver): Sent[] {
  const sent: Sent[] = [];
  const inner = m.dispatcher.broadcastMessage.bind(m.dispatcher);
  m.dispatcher.broadcastMessage = (opCode, data, presences, sender, reliable) => {
    const binary = Object.prototype.toString.call(data) === '[object ArrayBuffer]';
    assert.ok(typeof data === 'string' || binary, 'data is a string or an ArrayBuffer, never a typed array');
    assert.ok(Array.isArray(presences) && presences.length > 0, 'every message names who it goes to');
    const buffer = binary ? (data as ArrayBuffer) : null;
    sent.push({ opCode, text: binary ? null : (data as string), bytes: buffer ? new Uint8Array(buffer.slice(0)) : null, buffer, to: Array.from(presences, (p) => ({ ...p })) });
    inner(opCode, data, presences, sender, reliable);
  };
  return sent;
}

const json = <T = Record<string, unknown>>(sent: Sent[], opCode: number, userId?: string) =>
  sent.filter((s) => s.opCode === opCode && s.text !== null && (!userId || s.to.some((p) => p.userId === userId))).map((s) => JSON.parse(s.text!) as T);
const users = (s: Sent) => s.to.map((p) => p.userId).sort();

interface RacerState { broken: string; privateRoom: boolean; code: string; courseId: string; phase: string; players: number; open: boolean; label: string; ended: boolean; endReason: string; maxHumans: number }
const stateOf = (m: MatchDriver) => m.state as RacerState;
const labelOf = (m: MatchDriver) => JSON.parse(m.match.label) as Record<string, unknown>;

// The vendored file, its pin and the constants the module checks at run time all name one build.
{
  assert.equal(PIN.kind, 'sproto-racer-sim-pin');
  assert.equal(PIN.repo, 'crrreatorrr/Sproto-Racer');
  assert.equal(PIN.game, GAME);
  assert.match(PIN.commit, /^[0-9a-f]{40}$/);
  assert.equal(sha256(BUNDLE), PIN.bundleSha256, 'vendor/racer-sim.js is the pinned file');
  assert.equal(Buffer.byteLength(BUNDLE, 'utf8'), PIN.bundleBytes);
  const header = /^var RACER_SIM_VERSION = '([0-9a-f]{16})';\n/.exec(BUNDLE);
  assert.ok(header, 'generated header');
  assert.equal(header[1], PIN.simVersion);
  assert.equal(sha256(BUNDLE.slice(header[0].length)).slice(0, 16), PIN.simVersion, 'the version is the hash of the code it names');

  const mod = load('on');
  const proto = mod.global.RacerProto as Record<string, unknown> & { verifyRuntime(): string | null; courseIds(): string[] };
  assert.equal(proto.SIM_VERSION, PIN.simVersion);
  assert.equal(proto.NET_VERSION, PIN.netVersion);
  assert.equal(proto.BUNDLE_SHA256, PIN.bundleSha256);
  assert.equal(proto.COMMIT, PIN.commit);
  assert.equal(proto.verifyRuntime(), null);
  assert.deepEqual(plain(proto.courseIds()), COURSES);

  // The game's own smoke race: 240 ticks of one kart, to the same state hash the game built the pin from.
  const sim = mod.global.RacerSim as { createMatch(o: object): { step(i: object): unknown }; stateHash(w: unknown): string };
  const world = sim.createMatch({ courseId: 'track01', seed: 42 });
  for (let i = 0; i < 240; i += 1) world.step({ 0: { throttle: 1, steer: 0.15, driftHeld: i > 190, driftPressed: i === 191 } });
  assert.equal(sim.stateHash(world), PIN.smokeHash240);

  // What goes to broadcastMessage: a string as it is, or a buffer of its own holding exactly the view's bytes.
  const payloadOf = proto.payloadOf as (data: Uint8Array | string) => string | ArrayBuffer;
  const scratch = new Uint8Array([1, 2, 3, 4, 5]);
  const copied = payloadOf(scratch.subarray(1, 3)) as ArrayBuffer;
  scratch.fill(9);
  assert.deepEqual([...new Uint8Array(copied)], [2, 3]);
  assert.equal(payloadOf('{"a":1}'), '{"a":1}');

  assert.ok(mod.registered.matches.has('sproto_racer'));
  for (const id of ['racer.version', 'racer.room_create', 'racer.room_join', 'racer.online_count', 'racer.metrics']) assert.ok(mod.registered.rpcs.has(id), id);
  assert.deepEqual(checkRegistrations(mod.source).issues, []);
  // The game id keeps its one registration, now with the quick-race queue.
  const games = mod.global.HubGames as { list(): string[]; matchmakingAllowed(scope: string, game: string, target: string): boolean };
  assert.equal(plain(games.list()).filter((id) => id === GAME).length, 1);
  assert.equal(games.matchmakingAllowed('game', GAME, GAME), true);
  assert.equal(games.matchmakingAllowed('game', 'sproto-coop-battle', GAME), false);
  assert.equal(games.matchmakingAllowed('hub', '', GAME), false);
}

// With no row in game.server_flags (or the row off) nothing new opens.
{
  const mod = load('off');
  assert.equal(mod.call<{ enabled?: boolean }>('racer.version', session(A)).enabled, false);
  assert.equal(mod.call<{ error?: string }>('racer.room_create', session(A), { version: PIN.netVersion, simVersion: PIN.simVersion }).error, 'online_off');
  const ticket = { matchmakerAdd: { minCount: 2, maxCount: 6, query: '*', stringProperties: { game: GAME, version: PIN.netVersion, simVersion: PIN.simVersion, mode: 'race' } } };
  assert.throws(() => mod.rtBefore('MatchmakerAdd', { ...session(A), sessionId: 's-a' }, ticket), /online_off/);
  const props = { game: GAME, version: PIN.netVersion, simVersion: PIN.simVersion, mode: 'race' };
  assert.equal(mod.matchmake([{ presence: presence(A), properties: props }, { presence: presence(B), properties: props }]), undefined);
  assert.equal([...mod.nk.matches.values()].filter((m) => m.module === 'sproto_racer').length, 0);
  // Another game's ticket is none of this file's business.
  const noteAdd = (mod.global.RacerMatch as { noteAdd(ctx: unknown, logger: unknown, nk: unknown, env: unknown): void }).noteAdd;
  assert.doesNotThrow(() => noteAdd(mod.ctx(session(A, 'sproto-coop-battle')), mod.logger, mod.nk, { matchmakerAdd: { stringProperties: { game: 'sproto-coop-battle' } } }));
}

const on = load('on');
// The hub and these tests write some opcodes out. A new race bundle that moves one must not pass.
const opcodes = (on.global.RacerSim as { api(): { netInfo(): { op: Record<string, number> } } }).api().netInfo().op;
for (const [name, code] of Object.entries(OP)) assert.equal(opcodes[name], code, `opcode ${name}`);
const manifest = plain((on.global.RacerSim as { contentManifest(): { cars: { id: string }[]; drivers: string[] } }).contentManifest());
const CAR = manifest.cars[0]!.id;
const DRIVER = manifest.drivers[0]!;
const hello = (extra: Record<string, unknown> = {}) => ({ v: PIN.netVersion, sim: PIN.simVersion, car: CAR, driver: DRIVER, ...extra });

/** One INPUT message of one frame, as a client sends it. */
function inputFrom(mod: LoadedModule, seat: number, tick: number, throttle: number): Uint8Array {
  const api = (mod.global.RacerSim as { api(): { controlsToIntentFrame(tick: number, c: object): object; encodeIntentFrame(f: object, out: Uint8Array, at: number): void } }).api();
  // The bundle only writes into a Uint8Array of its own realm, so the packet is built there and copied out.
  const RealmBytes = vm.runInContext('Uint8Array', mod.global as vm.Context) as Uint8ArrayConstructor;
  const bytes = new RealmBytes(14);
  bytes[0] = seat;
  bytes[1] = 1;
  api.encodeIntentFrame(api.controlsToIntentFrame(tick, { throttle, steer: 0 }), bytes, 2);
  return new Uint8Array(bytes);
}

// The RPCs answer only a sproto-racer game session; racer.metrics only the http key.
{
  for (const id of ['racer.version', 'racer.room_create', 'racer.room_join', 'racer.online_count']) {
    assert.equal(on.call<{ error?: string }>(id, { userId: A, vars: { scope: 'hub' } }, {}).error, 'wrong_scope', id);
    assert.equal(on.call<{ error?: string }>(id, session(A, 'sproto-coop-battle'), {}).error, 'wrong_scope', id);
  }
  assert.equal(on.call<{ error?: string }>('racer.metrics', session(A), { matchId: 'x' }).error, 'unauthorized');
  const v = on.call<Record<string, unknown>>('racer.version', session(A));
  assert.equal(v.enabled, true);
  assert.equal(v.simVersion, PIN.simVersion);
  assert.equal(v.version, PIN.netVersion);
  assert.equal(v.match, 'sproto_racer');
  assert.equal(v.tickRate, 60);
  assert.equal(v.maxSeats, 6);
  assert.deepEqual(plain(v.courses), COURSES);
  assert.equal(on.call<{ error?: string }>('racer.room_create', session(A), { simVersion: 'feedfacefeedface' }).error, 'sim_version_mismatch');
  assert.equal(on.call<{ error?: string }>('racer.room_create', session(A), { version: '2' }).error, 'version_mismatch');
  assert.equal(on.call<{ error?: string }>('racer.room_create', session(A), { courseId: 'track99' }).error, 'invalid_course');
  assert.equal(on.call<{ error?: string }>('racer.room_create', session(A), { mode: 'trial' }).error, 'bad_mode');
  assert.equal(on.call<{ error?: string }>('racer.room_create', session(A), '[1]').error, 'bad_json');
}

// The three new circuits must survive the public RPC and reach the authoritative match driver.
{
  const rooms = load('on');
  for (const courseId of ['track07', 'track08', 'track09']) {
    const made = rooms.call<{ matchId: string; error?: string }>('racer.room_create', session(A), {
      version: PIN.netVersion, simVersion: PIN.simVersion, courseId,
    });
    assert.equal(made.error, undefined, JSON.stringify(made));
    assert.equal(stateOf(rooms.driver(made.matchId)).courseId, courseId);
  }
}

// A private room, start to finish.
{
  const made = on.call<{ matchId: string; code: string; maxSeats: number; error?: string }>('racer.room_create', session(A), {
    game: GAME, version: PIN.netVersion, simVersion: PIN.simVersion, courseId: 'track01', mode: 'race', maxSeats: 2,
  });
  assert.equal(made.error, undefined, JSON.stringify(made));
  assert.match(made.code, /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/);
  assert.equal(made.maxSeats, 2);
  const m = on.driver(made.matchId);
  const sent = tap(m);
  assert.equal(m.match.tickRate, 60);
  assert.equal(stateOf(m).broken, '');
  assert.equal(stateOf(m).courseId, 'track01');
  const label = labelOf(m);
  assert.equal(label.kind, 'sproto_racer');
  assert.equal(label.game, GAME);
  assert.equal(label.open, false, 'a private room is never found by quick match');
  assert.equal(label.private, true);
  assert.equal(label.simVersion, PIN.simVersion);
  assert.equal(label.version, PIN.netVersion);
  assert.doesNotMatch(m.match.label, new RegExp(made.code), 'the label does not carry the code');
  assert.ok(on.nk.storage.has(`sproto_racer/code:${made.code}/00000000-0000-0000-0000-000000000000`));

  const a1 = presence(A, 'alice', '11111111-1111-4111-8111-111111111111');
  const b1 = presence(B, 'bob <b>', '22222222-2222-4222-8222-222222222222');
  const c1 = presence(C, 'carol', '33333333-3333-4333-8333-333333333333');

  // Who gets in.
  assert.deepEqual(m.joinAttempt(a1, { vars: { scope: 'hub' } }), { accept: false, rejectMessage: 'wrong_scope' });
  assert.deepEqual(m.joinAttempt(a1, session(A, 'sproto-coop-battle')), { accept: false, rejectMessage: 'wrong_scope' });
  assert.deepEqual(m.joinAttempt(b1, session(B)), { accept: false, rejectMessage: 'not_admitted' });
  assert.equal(on.call<{ error?: string }>('racer.room_join', session(B), { code: 'ZZZZZZ' }).error, 'room_not_found');
  assert.equal(on.call<{ error?: string }>('racer.room_join', session(B), { code: 'nope' }).error, 'room_not_found');
  assert.equal(on.call<{ error?: string }>('racer.room_join', session(B), { code: made.code, simVersion: 'feedfacefeedface' }).error, 'sim_version_mismatch');
  const found = on.call<{ matchId?: string; error?: string }>('racer.room_join', session(B), { game: GAME, code: made.code.toLowerCase(), version: PIN.netVersion, simVersion: PIN.simVersion });
  assert.equal(found.matchId, made.matchId, JSON.stringify(found));
  assert.deepEqual(m.join([a1], session(A)), [{ accept: true, rejectMessage: undefined }]);
  assert.deepEqual(m.joinAttempt(b1, session(B), { simVersion: 'feedfacefeedface' }), { accept: false, rejectMessage: 'sim_version_mismatch' });
  assert.deepEqual(m.join([b1], session(B)), [{ accept: true, rejectMessage: undefined }]);
  assert.equal(on.call<{ matchId?: string }>('racer.room_join', session(C), { code: made.code }).matchId, made.matchId);
  assert.deepEqual(m.joinAttempt(c1, session(C)), { accept: false, rejectMessage: 'match_full' });
  assert.equal(stateOf(m).players, 2);
  assert.equal(labelOf(m).players, 2);

  // HELLO: a wrong build is told so, alone. The name the others see is the hub account's, cleaned.
  m.loop([{ sender: b1, opCode: OP.HELLO, data: hello({ sim: 'feedfacefeedface' }) }]);
  const refused = sent.filter((s) => s.opCode === OP.ERROR);
  assert.equal(refused.length, 1);
  assert.deepEqual(users(refused[0]!), [B]);
  assert.equal(JSON.parse(refused[0]!.text!).error, 'sim_version_mismatch');
  // A HELLO the hub cannot read is not passed on with the client's name in it: the host is handed nothing.
  sent.length = 0;
  m.loop([{ sender: b1, opCode: OP.HELLO, data: hello({ name: 'admin', pad: 'x'.repeat(3000) }) }]);
  m.loop([{ sender: b1, opCode: OP.HELLO, data: new Uint8Array([0xff, 0xfe, 1, 2]) }]);
  m.loop([{ sender: b1, opCode: OP.HELLO, data: '["admin"]' }]);
  assert.deepEqual(sent.filter((s) => s.opCode === OP.ERROR).map((s) => [users(s).join(), JSON.parse(s.text!).error]), [[B, 'bad_hello'], [B, 'bad_hello'], [B, 'bad_hello']]);
  assert.equal(sent.filter((s) => s.opCode === OP.WELCOME || s.opCode === OP.LOBBY).length, 0, 'nobody entered the lobby that way');
  sent.length = 0;
  m.loop([
    { sender: a1, opCode: OP.HELLO, data: hello({ name: 'admin <script>' }) },
    { sender: b1, opCode: OP.HELLO, data: hello() },
  ]);
  const welcomeA = json<{ v: string; sim: string; phase: string; tickRate: number; you: number; room: { courseId: string; laps: number; seatCount: number; maxHumans: number } }>(sent, OP.WELCOME, A)[0]!;
  assert.equal(welcomeA.v, PIN.netVersion);
  assert.equal(welcomeA.sim, PIN.simVersion);
  assert.equal(welcomeA.phase, 'lobby');
  assert.equal(welcomeA.tickRate, 60);
  assert.deepEqual(welcomeA.room, { courseId: 'track01', laps: 3, seatCount: 6, maxHumans: 2 });
  assert.equal(sent.filter((s) => s.opCode === OP.WELCOME).every((s) => s.to.length === 1), true, 'WELCOME goes to one player');
  const lobby = json<{ phase: string; players: { name: string; ready: boolean }[] }>(sent, OP.LOBBY).at(-1)!;
  assert.deepEqual(lobby.players.map((p) => p.name), ['alice', 'bob b']);
  assert.deepEqual(users(sent.filter((s) => s.opCode === OP.LOBBY).at(-1)!), [A, B], 'the lobby list goes to everyone here');

  // PING is answered to the sender. A message from a socket that is not the account's own is dropped.
  sent.length = 0;
  m.loop([{ sender: a1, opCode: OP.PING, data: new Uint8Array([1, 2, 3, 4]) }]);
  const pong = sent.filter((s) => s.opCode === OP.PONG);
  assert.equal(pong.length, 1);
  assert.deepEqual(users(pong[0]!), [A]);
  assert.deepEqual([...pong[0]!.bytes!.slice(0, 4)], [1, 2, 3, 4]);
  sent.length = 0;
  m.loop([{ sender: presence(A, 'alice', '99999999-9999-4999-8999-999999999999'), opCode: OP.PING, data: new Uint8Array([1, 2, 3, 4]) }]);
  assert.equal(sent.filter((s) => s.opCode === OP.PONG).length, 0);

  // Both ready: the race is set up and nobody new gets in.
  sent.length = 0;
  m.loop([{ sender: a1, opCode: OP.READY, data: { ready: true } }, { sender: b1, opCode: OP.READY, data: { ready: true } }]);
  interface Start { serverTick: number; you: number; race: { courseId: string; laps: number; seed: number; startTick: number; seats: { kind: string; name: string; car: string; driver: string }[] } }
  const startA = json<Start>(sent, OP.START, A)[0]!;
  const startB = json<Start>(sent, OP.START, B)[0]!;
  assert.equal(startA.you, 0);
  assert.equal(startB.you, 1);
  assert.equal(startA.race.courseId, 'track01');
  assert.equal(startA.race.laps, 3);
  assert.ok(Number.isInteger(startA.race.seed) && startA.race.seed > 0, 'the server picked the seed');
  assert.deepEqual(startA.race.seats.map((s) => s.kind), ['remote', 'remote', 'ai', 'ai', 'ai', 'ai']);
  assert.deepEqual(startA.race.seats.map((s) => s.name), ['alice', 'bob b', 'CPU', 'CPU', 'CPU', 'CPU']);
  assert.deepEqual(plain(startA.race), plain(startB.race), 'both players are sent the same race');
  assert.equal(stateOf(m).phase, 'starting');
  assert.equal(labelOf(m).open, false);
  assert.deepEqual(m.joinAttempt(c1, session(C)), { accept: false, rejectMessage: 'race_started' });
  assert.equal(on.call<{ error?: string }>('racer.room_join', session(C), { code: made.code }).error, 'room_not_found', 'the code stops admitting new accounts');

  // Drive: both players hold the throttle, each input stamped two ticks ahead as a client would.
  const input = (seat: number, tick: number) => inputFrom(on, seat, tick, 1);
  let afterStart = 0;
  const drive = (who: [Presence, number][]) => {
    afterStart += 1;
    const tick = startA.serverTick + afterStart - startA.race.startTick + 2;
    return m.loop(tick < 0 ? [] : who.map(([p, seat]) => ({ sender: p, opCode: OP.INPUT, data: input(seat, tick) })));
  };
  sent.length = 0;
  for (let i = 0; i < 600; i += 1) assert.ok(drive([[a1, 0], [b1, 1]]));
  assert.equal(stateOf(m).phase, 'race');
  const batches = sent.filter((s) => s.opCode === OP.INPUTS);
  // 480 race ticks in batches of two, minus one at the start of the window.
  assert.ok(batches.length >= 230 && batches.length <= 245, `relayed input batches: ${batches.length}`);
  assert.ok(batches.every((s) => s.bytes !== null && users(s).join() === [A, B].join()), 'each batch is binary and goes to both players in one call');
  assert.equal(sent.filter((s) => s.opCode === OP.ERROR).length, 0);
  // The host reuses its buffers; what the hub handed to Nakama must not change afterwards.
  for (const s of batches) assert.deepEqual(new Uint8Array(s.buffer!), s.bytes);
  const mid = on.call<{ phase: string; raceTick: number; loopMs: { count: number }; dropped: number; host: Record<string, number> }>('racer.metrics', server, { matchId: made.matchId });
  assert.equal(mid.phase, 'race');
  assert.ok(mid.raceTick > 470, `race tick ${mid.raceTick}`);
  assert.ok(mid.host.inputFrames! > 950, `input frames taken: ${mid.host.inputFrames}`);
  assert.equal(mid.host.rejectedMalformed, 0);
  assert.equal(mid.host.rejectedSeat, 0);
  assert.equal(mid.host.rejectedWindow, 0);
  assert.equal(mid.host.rejectedRate, 0);
  assert.equal(mid.dropped, 1, 'only the message from the stale socket was dropped');
  assert.ok(mid.loopMs.count > 600);
  assert.equal(on.call<{ error?: string }>('racer.metrics', server, { matchId: 'nope' }).error, 'match_missing');

  // Bob's connection drops: the AI takes his kart at once, and the seat stays his.
  sent.length = 0;
  m.leave([b1]);
  const handover = sent.filter((s) => s.opCode === OP.SEAT);
  assert.equal(handover.length, 1);
  assert.deepEqual(users(handover[0]!), [A]);
  assert.deepEqual([...handover[0]!.bytes!.slice(0, 2)], [1, 0], 'seat 1 is driven by the AI');
  assert.equal(stateOf(m).players, 1);
  for (let i = 0; i < 120; i += 1) assert.ok(drive([[a1, 0]]));
  assert.deepEqual(m.joinAttempt(c1, session(C)), { accept: false, rejectMessage: 'race_started' });

  // He comes back on a new socket: WELCOME, the full state in chunks under the socket limit, and
  // the wheel again on his first input.
  const b2 = presence(B, 'bob <b>', '44444444-4444-4444-8444-444444444444');
  sent.length = 0;
  assert.deepEqual(m.join([b2], session(B)), [{ accept: true, rejectMessage: undefined }]);
  assert.ok(drive([[a1, 0]]));
  afterStart += 1;
  assert.ok(m.loop([{ sender: b2, opCode: OP.HELLO, data: hello() }]));
  const back = json<{ phase: string; you: number; race: { seats: unknown[] } }>(sent, OP.WELCOME, B)[0]!;
  assert.equal(back.phase, 'race');
  assert.equal(back.you, 1);
  assert.equal(back.race.seats.length, 6);
  const chunks = sent.filter((s) => s.opCode === OP.KEYFRAME);
  assert.ok(chunks.length >= 1, 'the full state was sent');
  assert.ok(chunks.every((s) => users(s).join() === B && s.bytes!.length <= 4096), 'to him alone, in chunks of at most 4096 bytes');
  sent.length = 0;
  for (let i = 0; i < 10; i += 1) assert.ok(drive([[a1, 0], [b2, 1]]));
  const retake = sent.filter((s) => s.opCode === OP.SEAT);
  assert.equal(retake.length, 1);
  assert.deepEqual([...retake[0]!.bytes!.slice(0, 2)], [1, 1], 'seat 1 is his again');
  assert.deepEqual(users(retake[0]!), [A, B]);

  // A second socket of the same account takes over; the first is kicked and its late leave changes nothing.
  const a2 = presence(A, 'alice', '55555555-5555-4555-8555-555555555555');
  sent.length = 0;
  assert.deepEqual(m.join([a2], session(A)), [{ accept: true, rejectMessage: undefined }]);
  assert.equal(m.dispatcher.kicks.length, 1);
  assert.equal(m.dispatcher.kicks[0]![0]!.sessionId, a1.sessionId);
  m.leave([a1]);
  assert.equal(sent.filter((s) => s.opCode === OP.SEAT).length, 0, 'her kart stays hers');
  assert.equal(stateOf(m).players, 2);
  for (let i = 0; i < 5; i += 1) assert.ok(drive([[a2, 0], [b2, 1]]));
  assert.ok(sent.filter((s) => s.opCode === OP.INPUTS).every((s) => s.to.some((p) => p.sessionId === a2.sessionId) && !s.to.some((p) => p.sessionId === a1.sessionId)));

  // To the flag. Nobody steers, so the AI wins and the race ends 25 s after the first kart is home.
  sent.length = 0;
  let loops = 0;
  while (stateOf(m).phase !== 'finished' && loops < 30000) {
    assert.ok(drive([[a2, 0], [b2, 1]]));
    loops += 1;
  }
  assert.equal(stateOf(m).phase, 'finished', `still racing after ${loops} loops`);
  const results = sent.filter((s) => s.opCode === OP.RESULT);
  assert.equal(results.length, 1);
  assert.deepEqual(users(results[0]!), [A, B]);
  const result = JSON.parse(results[0]!.text!) as { tick: number; hash: string; standings: { place: number; seat: number; human: boolean; name: string; finishUs: number | null; raceTicks: number; drivenTicks: number }[] };
  assert.match(result.hash, /^[0-9a-f]{16}$/);
  assert.equal(result.standings.length, 6);
  assert.deepEqual(result.standings.map((s) => s.place), [1, 2, 3, 4, 5, 6]);
  assert.equal(result.standings[0]!.human, false);
  assert.ok(result.standings[0]!.finishUs! > 0);
  assert.deepEqual(result.standings.filter((s) => s.human).map((s) => s.name).sort(), ['alice', 'bob b']);
  // How much of it each one drove: the computer's karts none, and bob less than alice, who was never away.
  const [alice, bob] = ['alice', 'bob b'].map((name) => result.standings.find((s) => s.name === name)!);
  assert.ok(result.standings.every((s) => s.raceTicks > 0 && (s.human || s.drivenTicks === 0)));
  assert.equal(alice!.drivenTicks, alice!.raceTicks);
  assert.ok(bob!.drivenTicks > 0 && bob!.drivenTicks < bob!.raceTicks, `${bob!.drivenTicks} of ${bob!.raceTicks}`);
  assert.ok(on.logger.lines.some((l) => l.level === 'info' && l.message.includes(`sproto_racer finished ${made.matchId}`) && l.message.includes(result.hash)));
  // No Ticket or score statement ran for any of it, and no Relic was written: the only Relic statements
  // are the reads of what each player owned on joining the lobby. The boot's GameRef.sync names wallets, not Tickets.
  const touched = on.nk.sqlCalls.filter((c) => !/server_flags|INTO game\.game_ref/.test(c.sql) && /ticket|ledger|score|relic|wallet/i.test(c.sql));
  assert.deepEqual(touched.map((c) => /^SELECT [^;]* FROM game\.relic_claim WHERE user_id = ANY/.test(c.sql)), [true, true]);

  // The finished race lingers, so a player who reconnects still gets in; then the match closes without an error.
  assert.equal(on.call<{ hard: number; kinds: { racer: number } }>('maint.live', server, {}).kinds.racer, 1);
  // RESULT went out once. A player who was away at that moment gets it again with the welcome back, alone.
  sent.length = 0;
  m.leave([b2]);
  const b3 = presence(B, 'bob <b>', '66666666-6666-4666-8666-666666666666');
  assert.deepEqual(m.join([b3], session(B)), [{ accept: true, rejectMessage: undefined }]);
  assert.ok(m.loop([{ sender: b3, opCode: OP.HELLO, data: hello() }]));
  assert.equal(json<{ phase: string }>(sent, OP.WELCOME, B)[0]!.phase, 'finished');
  const again = sent.filter((s) => s.opCode === OP.RESULT);
  assert.equal(again.length, 1);
  assert.deepEqual(users(again[0]!), [B]);
  assert.equal(again[0]!.text, results[0]!.text);
  sent.length = 0;
  assert.ok(m.ticks(60 * RATE - 1));
  assert.equal(stateOf(m).ended, false, 'open for a minute while somebody may want to race again');
  assert.ok(m.ticks(1));
  assert.equal(stateOf(m).ended, true);
  assert.equal(stateOf(m).endReason, 'finished');
  assert.equal(m.loop([]), false, 'the match is over');
  assert.equal(sent.filter((s) => s.opCode === OP.ERROR).length, 0);
  assert.equal(on.nk.storage.has(`sproto_racer/code:${made.code}/00000000-0000-0000-0000-000000000000`), false, 'the code is free again');
  assert.deepEqual(m.joinAttempt(a2, session(A)), { accept: false, rejectMessage: 'ended' });
}

// RACE-ON-001: a takeover (second socket or SDK reconnect) must not leave a phantom player in the
// host. After the kicked socket's leave and then the new socket's leave, the account is gone: out of
// the lobby, and mid-race its kart goes to the AI.
{
  // Its own module, so the rooms left open here do not count in the later blocks' census.
  const mod = load('on');
  const room = () => {
    const made = mod.call<{ matchId: string; code: string }>('racer.room_create', session(A), {
      game: GAME, version: PIN.netVersion, simVersion: PIN.simVersion, courseId: 'track01', mode: 'race', maxSeats: 2,
    });
    mod.call('racer.room_join', session(B), { game: GAME, code: made.code, version: PIN.netVersion, simVersion: PIN.simVersion });
    const m = mod.driver(made.matchId);
    const sent = tap(m);
    const a1 = presence(A, 'alice', 'a1a1a1a1-1111-4111-8111-111111111111');
    const b1 = presence(B, 'bob', 'b1b1b1b1-2222-4222-8222-222222222222');
    assert.equal(m.join([a1], session(A))[0]!.accept, true);
    assert.equal(m.join([b1], session(B))[0]!.accept, true);
    m.loop([{ sender: a1, opCode: OP.HELLO, data: hello() }, { sender: b1, opCode: OP.HELLO, data: hello() }]);
    return { m, sent, a1, b1 };
  };
  const takeOverThenGo = (m: MatchDriver, a1: Presence) => {
    const a2 = presence(A, 'alice', 'a2a2a2a2-5555-4555-8555-555555555555');
    assert.equal(m.join([a2], session(A))[0]!.accept, true);
    m.loop([{ sender: a2, opCode: OP.HELLO, data: hello() }]);
    m.leave([a1]);
    m.leave([a2]);
  };

  // Lobby: Alice takes over, then leaves. Bob's lobby list no longer has her.
  {
    const { m, sent, a1 } = room();
    sent.length = 0;
    takeOverThenGo(m, a1);
    const last = json<{ players: { name: string }[] }>(sent, OP.LOBBY, B).at(-1)!;
    assert.deepEqual(last.players.map((p) => p.name), ['bob'], 'the account that left is out of the lobby');
    assert.equal(stateOf(m).players, 1);
  }

  // Race: Alice takes over mid-race, then leaves. Her kart goes to the AI at once.
  {
    const { m, sent, a1, b1 } = room();
    m.loop([{ sender: a1, opCode: OP.READY, data: { ready: true } }, { sender: b1, opCode: OP.READY, data: { ready: true } }]);
    for (let i = 0; i < 600 && stateOf(m).phase !== 'race'; i += 1) m.loop([]);
    assert.equal(stateOf(m).phase, 'race');
    sent.length = 0;
    takeOverThenGo(m, a1);
    const seats = sent.filter((s) => s.opCode === OP.SEAT);
    assert.equal(seats.length, 1, 'one SEAT hand-over after the last socket left');
    assert.deepEqual([...seats[0]!.bytes!.slice(0, 2)], [0, 0], 'seat 0 is driven by the AI');
    assert.deepEqual(users(seats[0]!), [B]);
  }
}

// Quick race: tickets, a public lobby, and the start it forces.
{
  const props = { game: GAME, version: PIN.netVersion, simVersion: PIN.simVersion, mode: 'race' };
  const ticket = (stringProperties: Record<string, string>) => ({ matchmakerAdd: { minCount: 2, maxCount: 6, query: '*', stringProperties } });
  const queued = on.rtBefore('MatchmakerAdd', { ...session(A), sessionId: 's-a' }, ticket(props));
  assert.deepEqual(plain(queued), { matchmakerAdd: { ...ticket(props).matchmakerAdd, query: `+properties.game:${GAME}` } }, 'a good ticket passes, its query pinned to the game (SRV-020)');
  assert.throws(() => on.rtBefore('MatchmakerAdd', { ...session(A), sessionId: 's-a' }, ticket({ ...props, simVersion: 'feedfacefeedface' })), /sim_version_mismatch/);
  assert.throws(() => on.rtBefore('MatchmakerAdd', { ...session(A), sessionId: 's-a' }, ticket({ ...props, version: '2' })), /version_mismatch/);
  assert.throws(() => on.rtBefore('MatchmakerAdd', { ...session(A), sessionId: 's-a' }, ticket({ ...props, mode: 'trial' })), /bad_mode/);
  assert.throws(() => on.rtBefore('MatchmakerAdd', { ...session(A), sessionId: 's-a' }, ticket({ ...props, courseId: 'track99' })), /invalid_course/);
  assert.throws(() => on.rtBefore('MatchmakerAdd', { ...session(A, 'sproto-coop-battle'), sessionId: 's-a' }, ticket(props)), /wrong_game/);
  // The game asks for groups of up to twelve; a group this server could not seat is never formed.
  const wide = on.rtBefore('MatchmakerAdd', { ...session(A), sessionId: 's-a' }, { matchmakerAdd: { minCount: 1, maxCount: 12, query: '*', stringProperties: props } });
  assert.deepEqual([(wide.matchmakerAdd as { minCount: number }).minCount, (wide.matchmakerAdd as { maxCount: number }).maxCount], [2, 6]);

  assert.equal(on.matchmake([{ presence: presence(A), properties: props }]), undefined, 'one ticket is not a race');
  assert.equal(on.matchmake([{ presence: presence(A), properties: props }, { presence: presence(B), properties: { ...props, simVersion: 'feedfacefeedface' } }]), undefined);
  const both = { ...props, courseId: 'track03' };
  const id = on.matchmake([{ presence: presence(A), properties: both }, { presence: presence(B), properties: both }]);
  assert.ok(id, 'a matched pair gets a room');
  const m = on.driver(id);
  const sent = tap(m);
  assert.equal(stateOf(m).courseId, 'track03', 'the circuit they both asked for');
  assert.equal(stateOf(m).privateRoom, false);
  assert.equal(labelOf(m).open, true);
  assert.equal(labelOf(m).players, 0);
  assert.equal(labelOf(m).maxSeats, 6);
  // The game's quick-match search finds it.
  const query = `+label.kind:sproto_racer +label.open:T +label.version:${PIN.netVersion} +label.simVersion:${PIN.simVersion} +label.mode:race +label.players:<6`;
  const listed = (on.nk.matchList as (limit: number, auth: boolean, label: null, min: null, max: null, query: string) => { matchId: string }[])(10, true, null, null, null, query);
  assert.deepEqual(listed.map((row) => row.matchId), [id]);

  const a = presence(A, 'alice', '11111111-1111-4111-8111-111111111111');
  const b = presence(B, 'bob', '22222222-2222-4222-8222-222222222222');
  const c = presence(C, 'carol', '33333333-3333-4333-8333-333333333333');
  assert.equal(m.join([a], session(A))[0]!.accept, true, 'no code needed');
  assert.equal(labelOf(m).players, 1);
  assert.equal(on.call<{ count: number; rooms: number }>('racer.online_count', session(A)).count, 1);
  // A join that was accepted holds its place until it arrives or ten seconds pass.
  assert.equal(m.joinAttempt(b, session(B)).accept, true);
  assert.equal(m.joinAttempt(c, session(C)).accept, true);
  m.ticks(1);
  m.loop([{ sender: a, opCode: OP.HELLO, data: hello() }]);
  assert.equal(stateOf(m).phase, 'lobby');
  // The room was made for two. One of them being ready does not start it without the other.
  m.loop([{ sender: a, opCode: OP.READY, data: { ready: true } }]);
  assert.equal(stateOf(m).phase, 'lobby');
  // The other never arrives. 45 s after the first player was in, the race starts anyway.
  assert.ok(m.ticks(44 * RATE));
  assert.equal(stateOf(m).phase, 'lobby');
  assert.ok(m.ticks(2 * RATE));
  assert.equal(stateOf(m).phase, 'starting');
  assert.equal(json<{ you: number }>(sent, OP.START, A)[0]!.you, 0);
  assert.equal(labelOf(m).open, false);
  assert.equal(m.joinAttempt(b, session(B)).rejectMessage, 'race_started');

  // Everyone leaves the race: it runs on for 30 s in case they come back, then closes.
  m.leave([a]);
  assert.ok(m.ticks(30 * RATE));
  assert.equal(stateOf(m).ended, false);
  assert.ok(m.ticks(1));
  assert.equal(stateOf(m).ended, true);
  assert.equal(stateOf(m).endReason, 'abandoned');
  assert.equal(m.loop([]), false);
}

// A matched group's places are kept for them, and the room starts once they are all in and ready.
{
  const props = { game: GAME, version: PIN.netVersion, simVersion: PIN.simVersion, mode: 'race' };
  const six = [0, 1, 2, 3, 4, 5].map((i) => presence(`00000000-0000-4000-8000-0000000002${String(i).padStart(2, '0')}`, `racer${i}`, `77777777-7777-4777-8777-0000000000${String(i).padStart(2, '0')}`));
  // Signed in, so only the missing finish time keeps the Racing Stripes away below.
  for (const p of six) on.nk.accounts.set(p.userId, { user: { userId: p.userId, username: p.username }, email: `${p.username}@example.test` });
  const id = on.matchmake(six.map((p) => ({ presence: p, properties: props })));
  assert.ok(id);
  const m = on.driver(id);
  const sent = tap(m);
  const outsider = presence(C, 'carol', '33333333-3333-4333-8333-333333333333');
  assert.equal(labelOf(m).open, false, 'every place is spoken for, so the search does not offer the room');
  assert.deepEqual(m.joinAttempt(outsider, session(C)), { accept: false, rejectMessage: 'match_full' });
  for (const p of six) assert.equal(m.join([p], session(p.userId))[0]!.accept, true);
  m.loop(six.map((p) => ({ sender: p, opCode: OP.HELLO, data: hello() })));
  m.loop(six.slice(0, 5).map((p) => ({ sender: p, opCode: OP.READY, data: { ready: true } })));
  assert.equal(stateOf(m).phase, 'lobby', 'five of six ready is not everyone');
  m.loop([{ sender: six[5]!, opCode: OP.READY, data: { ready: true } }]);
  assert.equal(stateOf(m).phase, 'starting');
  assert.deepEqual(json<{ race: { seats: { kind: string }[] } }>(sent, OP.START)[0]!.race.seats.map((s) => s.kind), ['remote', 'remote', 'remote', 'remote', 'remote', 'remote']);

  // Six players who are there and keep their hands off (a page that runs says so in its inputs; one
  // that says nothing for three seconds has the AI drive for it): no kart ever finishes. The sim's own race time limit (Sproto Racer
  // sim 3016e0d02dbd1c72, RACE_TIME_LIMIT_SECONDS 600) ends the race with results, well before the
  // hub's 15-minute race_timeout would.
  sent.length = 0;
  const handsOff = (loops: number) => {
    let open = true;
    for (let i = 0; i < loops && open; i += RATE) {
      const tick = (on.call<{ raceTick: number }>('racer.metrics', server, { matchId: id }).raceTick || 0) + 2;
      open = m.loop(six.map((p, seat) => ({ sender: p, opCode: OP.INPUT, data: inputFrom(on, seat, tick, 0) }))) && m.ticks(Math.min(RATE, loops - i) - 1);
    }
    return open;
  };
  assert.ok(handsOff(119 + 590 * RATE));
  assert.equal(stateOf(m).phase, 'race', 'still racing just before the time limit');
  assert.equal(sent.filter((s) => s.opCode === OP.RESULT).length, 0);
  assert.equal(sent.filter((s) => s.opCode === OP.SEAT).length, 0, 'and nobody lost the wheel for doing nothing');
  assert.ok(handsOff(20 * RATE));
  assert.equal(stateOf(m).phase, 'finished', 'the time limit ends the race');
  const results = sent.filter((s) => s.opCode === OP.RESULT);
  assert.ok(results.length >= 1, 'everyone is sent the results');
  assert.equal(sent.filter((s) => s.opCode === OP.ERROR).length, 0, 'no race_timeout error');
  const top = (JSON.parse(results[0]!.text!) as { standings: { human: boolean; finishUs: number | null }[] }).standings[0]!;
  assert.deepEqual([top.human, top.finishUs], [true, null]);
  assert.equal(on.nk.sqlCalls.filter((c) => c.sql.includes('SELECT game.award_event(')).length, 0, 'first place without a finish wins no Racing Stripes');

  // A matched account that does not turn up loses its place after 15 s.
  const pair = on.matchmake(six.slice(0, 2).map((p) => ({ presence: p, properties: props })));
  const held = on.driver(pair!);
  const five = [0, 1, 2, 3, 4].map((i) => presence(`00000000-0000-4000-8000-0000000003${String(i).padStart(2, '0')}`, `late${i}`, `88888888-8888-4888-8888-0000000000${String(i).padStart(2, '0')}`));
  // Four others fill the room up to its two kept places; a fifth is turned away until the hold runs out.
  for (const p of five.slice(0, 4)) assert.equal(held.join([p], session(p.userId))[0]!.accept, true);
  assert.equal(held.joinAttempt(five[4]!, session(five[4]!.userId)).rejectMessage, 'match_full');
  assert.equal(labelOf(held).open, false);
  held.ticks(15 * RATE + 2);
  assert.equal(labelOf(held).open, true);
  assert.equal(held.joinAttempt(five[4]!, session(five[4]!.userId)).accept, true);
}

// A lobby nobody is in closes after 30 s. A shutdown tells everyone and ends the match.
{
  const made = on.call<{ matchId: string; code: string }>('racer.room_create', session(B), {});
  const m = on.driver(made.matchId);
  assert.ok(on.call<Record<string, unknown>>('racer.metrics', server, { matchId: made.matchId }).courseId, 'the server picked a circuit');
  assert.ok(m.ticks(30 * RATE));
  assert.equal(m.ticks(3), false);
  assert.equal(stateOf(m).endReason, 'empty');
  assert.equal(on.nk.storage.has(`sproto_racer/code:${made.code}/00000000-0000-0000-0000-000000000000`), false);
  assert.equal(on.call<{ error?: string }>('racer.room_join', session(C), { code: made.code }).error, 'room_not_found');

  const again = on.call<{ matchId: string; code: string }>('racer.room_create', session(B), {});
  const t = on.driver(again.matchId);
  const sent = tap(t);
  const b = presence(B, 'bob', '22222222-2222-4222-8222-222222222222');
  assert.equal(t.join([b], session(B))[0]!.accept, true);
  t.loop([{ sender: b, opCode: OP.HELLO, data: hello() }]);
  sent.length = 0;
  t.terminate(30, 2);
  const told = sent.filter((s) => s.opCode === OP.ERROR);
  assert.equal(told.length, 1);
  assert.deepEqual(users(told[0]!), [B]);
  assert.equal(JSON.parse(told[0]!.text!).error, 'server_shutdown');
  assert.equal(on.nk.storage.has(`sproto_racer/code:${again.code}/00000000-0000-0000-0000-000000000000`), false);
}

// Room creation is limited per account, per node and during a deploy drain.
{
  const mod = load('on');
  const D = '00000000-0000-4000-8000-00000000000d';
  for (let i = 0; i < 5; i += 1) assert.equal(mod.call<{ error?: string }>('racer.room_create', session(D), {}).error, undefined);
  assert.equal(mod.call<{ error?: string }>('racer.room_create', session(D), {}).error, 'rate_limited');
  for (let i = 0; i < 7; i += 1) {
    const who = `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`;
    assert.equal(mod.call<{ error?: string }>('racer.room_create', session(who), {}).error, undefined);
  }
  assert.equal(mod.call<{ error?: string }>('racer.room_create', session(A), {}).error, 'busy', 'twelve rooms is the node limit');
  const props = { game: GAME, version: PIN.netVersion, simVersion: PIN.simVersion, mode: 'race' };
  assert.equal(mod.matchmake([{ presence: presence(A), properties: props }, { presence: presence(B), properties: props }]), undefined);
  assert.throws(() => mod.rtBefore('MatchmakerAdd', { ...session(A), sessionId: 's-a' }, { matchmakerAdd: { stringProperties: props } }), /busy/, 'a ticket nobody could seat is refused when it is added');
  const slots = () => [...mod.nk.storage.keys()].filter((key) => key.startsWith('sproto_racer/slot:')).length;
  assert.equal(slots(), 12, 'each room holds one slot');
  // A room that closes gives its slot back.
  const first = [...mod.nk.matches.values()].find((row) => row.module === 'sproto_racer')!;
  assert.equal(mod.driver(first.matchId).ticks(30 * RATE + 3), false);
  assert.equal(slots(), 11);
  const E = '00000000-0000-4000-8000-00000000000e';
  const fresh = mod.call<{ matchId: string; error?: string }>('racer.room_create', session(E), {});
  assert.equal(fresh.error, undefined);
  assert.equal(mod.call<{ error?: string }>('racer.room_create', session(E), {}).error, 'busy');
  // A room that died without closing (a crash) still has its row. Once the row is ten seconds old
  // and its match is gone, the slot is taken over.
  const dead = mod.nk.matches.get(fresh.matchId)!;
  dead.ended = true;
  assert.equal(mod.call<{ error?: string }>('racer.room_create', session(E), {}).error, 'busy', 'not within ten seconds of the claim');
  mod.clock!.now += 11_000;
  assert.equal(mod.call<{ matchId?: string }>('racer.room_create', session(E), {}).matchId !== undefined, true);
  assert.equal(slots(), 12);
  assert.ok([...mod.nk.storage.entries()].every(([key, row]) => !key.startsWith('sproto_racer/slot:') || row.value.matchId !== dead.matchId));

  // The limit does not lean on the match listing, which shows a new room only after about a second.
  const lagged = load('on');
  lagged.nk.listLagMs = 60_000;
  for (let i = 0; i < 12; i += 1) {
    const who = `00000000-0000-4000-8000-0000000004${String(i).padStart(2, '0')}`;
    assert.equal(lagged.call<{ error?: string }>('racer.room_create', session(who), {}).error, undefined);
  }
  assert.equal(lagged.call<{ error?: string }>('racer.room_create', session(A), {}).error, 'busy');
  // Guessing codes: eight lookups in ten seconds, then none.
  for (let i = 0; i < 8; i += 1) assert.equal(mod.call<{ error?: string }>('racer.room_join', session(C), { code: 'ZZZZZZ' }).error, 'room_not_found');
  assert.equal(mod.call<{ error?: string }>('racer.room_join', session(C), { code: 'ZZZZZZ' }).error, 'rate_limited');

  const drained = load('on');
  const deadline = Math.floor(1_700_000_000_000 / 1000) + 600;
  assert.equal(drained.call<{ ok?: boolean }>('maint.begin', server, { reason: 'deploy', deadline }).ok, true);
  assert.equal(drained.call<{ error?: string }>('racer.room_create', session(A), {}).error, 'maintenance');
  assert.throws(() => drained.rtBefore('MatchmakerAdd', { ...session(A), sessionId: 's-a' }, { matchmakerAdd: { stringProperties: props } }), /maintenance/);
  assert.equal(drained.matchmake([{ presence: presence(A), properties: props }, { presence: presence(B), properties: props }]), undefined);
}

// Racing Stripes (docs/contracts/items-rewards.md, section 5.4): the rule on its own. Each kart is
// [account, driven ticks, race ticks], in the order of the finish. '' is a computer driver.
{
  type Row = { place: number; seat: number; human: boolean; finishUs: number | null; raceTicks?: number; drivenTicks?: number };
  type Kart = readonly [owner: string, driven: number | undefined, race: number | undefined, more?: Partial<Row>];
  const { stripesOf } = on.global.RacerMatch as { stripesOf(rows: Row[], seats: { id: number; owner: string | null }[]): { winner: string; rivals: string[] } | null };
  const LAP = 6480;
  const full = [LAP, LAP] as const;
  const cases: [string, Kart[], string | null, string[]?][] = [
    ['both drove throughout', [[A, ...full], [B, ...full]], A, [B]],
    ['the computer drove, with one input at the end', [[A, 30, LAP], [B, ...full]], null],
    ['one tick less than half', [[A, LAP / 2 - 1, LAP], [B, ...full]], null],
    ['exactly half, both', [[A, LAP / 2, LAP], [B, LAP / 2, LAP]], A, [B]],
    ['the player drove most of it, and the computer over the line', [[A, 6000, LAP, { human: false }], [B, ...full]], null],
    ['the other one joined and never drove', [[A, ...full], [B, 0, LAP, { human: false, finishUs: null }]], null],
    ['the other one drove one tick less than half', [[A, ...full], [B, LAP / 2 - 1, LAP]], null],
    ['the other one drove, but was too slow to finish', [[A, ...full], [B, 7000, 8000, { finishUs: null }]], A, [B]],
    ['the other one left near the end', [[A, ...full], [B, 5000, 8000, { human: false, finishUs: null }]], A, [B]],
    ['phones locked for 6 seconds, both', [[A, LAP - 390, LAP], [B, LAP - 390, LAP]], A, [B]],
    ['two seats of the same account', [[A, ...full], [A, ...full]], null],
    ['two seats of the same account, and somebody else', [[A, ...full], [A, ...full], [B, ...full], [C, ...full], [B, ...full]], A, [B, C]],
    ['alone against the computer', [[A, ...full], ['', 0, LAP], ['', 0, LAP]], null],
    ['a computer driver wins', [['', 0, LAP, { human: false }], [A, ...full], [B, ...full]], null],
    ['first place without a finish', [[A, ...full, { finishUs: null }], [B, ...full]], null],
    ['a race that never started', [[A, 0, 0], [B, 0, 0]], null],
    ['an older race version: no numbers', [[A, undefined, undefined], [B, undefined, undefined]], null],
    ['no numbers for the winner', [[A, undefined, undefined], [B, ...full]], null],
    ['no numbers for the other one', [[A, ...full], [B, undefined, undefined]], null],
    ['nobody', [], null],
  ];
  for (const [label, karts, winner, rivals = []] of cases) {
    // Seats are not in the order of the finish: the last kart home sits on seat 0.
    const seats = karts.map(([owner], i) => ({ id: karts.length - 1 - i, owner: owner || null })).reverse();
    const rows = karts.map(([, drivenTicks, raceTicks, more], i): Row => ({ place: i + 1, seat: karts.length - 1 - i, human: true, finishUs: 108_000_000 + i, raceTicks, drivenTicks, ...more }));
    assert.deepEqual(plain(stripesOf(rows, seats)), winner && { winner, rivals }, label);
  }
}

// The award around that rule: once a race, for signed-in players, before anybody has the result. The
// vendored host runs every race here. Nobody drives three laps: the test puts the karts just before the line.
{
  interface Host { phase: string; raceTick: number; world: { track: { length: number }; state: { actors: { finish: number | null; kart: { s: number; speed: number } }[] } } }
  const awards = (mod: LoadedModule) => mod.nk.sqlCalls.filter((c) => c.sql.includes('SELECT game.award_event('));

  /** A race that just started, `who` on seats 0, 1, … `guests` have no email on their account. */
  const race = (who: string[], guests: string[] = []) => {
    const mod = load('on');
    for (const id of who) mod.nk.accounts.set(id, { user: { userId: id, username: 'racer' }, ...(guests.includes(id) ? {} : { email: `${id.slice(-2)}@example.test` }) });
    /** How many RESULT messages were out when the award ran. */
    const sentBefore: number[] = [];
    mod.nk.onSql(/game\.award_event/, () => {
      sentBefore.push(sent.filter((s) => s.opCode === OP.RESULT).length);
      return [{ result: JSON.stringify({ granted_items: ['racer_racing_stripes'] }) }];
    });
    const sim = mod.global.RacerSim as { createMatchHost(options: object): Host };
    // The same race every time: in one of some 270 the kart that is put in front is just falling off the track.
    (mod.global.RacerProto as { serverSeed(): number }).serverSeed = () => 1;
    const make = sim.createMatchHost;
    let host: Host | null = null;
    sim.createMatchHost = (options) => (host = make(options));
    /** Seats whose player sends nothing. The computer drives their kart after 3 s, until they send again. */
    const silent = new Set<number>();
    const made = mod.call<{ matchId: string; code: string }>('racer.room_create', session(who[0]!), { courseId: 'track01' });
    const m = mod.driver(made.matchId);
    const sent = tap(m);
    const here = who.map((id, i) => presence(id, `racer${i}`, `99999999-9999-4999-8999-00000000000${i}`));
    for (const p of here) {
      if (p !== here[0]) mod.call('racer.room_join', session(p.userId), { code: made.code });
      assert.equal(m.join([p], session(p.userId))[0]!.accept, true);
    }
    m.loop(here.map((p) => ({ sender: p, opCode: OP.HELLO, data: hello() })));
    m.loop(here.map((p) => ({ sender: p, opCode: OP.READY, data: { ready: true } })));
    assert.equal(stateOf(m).phase, 'starting');
    /** One tick. Ten times a second everyone who is not silent sends what they steer. */
    const step = (): void => {
      const { raceTick } = host!;
      const driving = raceTick % 6 ? [] : here.filter((_, seat) => !silent.has(seat));
      assert.ok(m.loop(driving.map((sender) => ({ sender, opCode: OP.INPUT, data: inputFrom(mod, here.indexOf(sender), raceTick + 2, 0) }))));
    };
    const until = (raceTick: number) => { while (host!.raceTick < raceTick) step(); };
    /** Everyone crosses the line, `first` ahead of the rest. Returns the standing with place 1. */
    const finish = (first: number, afterLine?: () => void) => {
      const { track, state } = host!.world;
      state.actors.forEach((a, seat) => { a.kart.s = track.length * 3 - (seat === first ? 2 : 20 + seat * 8); a.kart.speed = 60; });
      for (let i = 0; i < 30 * RATE && stateOf(m).phase !== 'finished'; i += 1) {
        step();
        if (!afterLine || state.actors[first]!.finish === null) continue;
        assert.notEqual(stateOf(m).phase, 'finished', 'the others are still racing');
        afterLine();
        afterLine = undefined;
      }
      assert.equal(afterLine, undefined);
      assert.equal(stateOf(m).phase, 'finished');
      const standing = json<{ standings: { seat: number; human: boolean; finishUs: number | null; raceTicks: number; drivenTicks: number }[] }>(sent, OP.RESULT).at(-1)!.standings[0]!;
      assert.equal(standing.seat, first, 'the kart the test put in front won');
      return standing;
    };
    /** To the end of the match, however long the room stays open after a race. */
    const close = () => {
      for (let i = 0; i < 300 * RATE && stateOf(m).endReason !== 'finished'; i += 1) assert.ok(m.loop([]));
      assert.equal(stateOf(m).endReason, 'finished');
      assert.equal(m.loop([]), false);
      assert.equal(sent.filter((s) => s.opCode === OP.ERROR).length, 0);
    };
    return { mod, m, here, matchId: made.matchId, sent, sentBefore, silent, until, finish, close };
  };

  // The award names the winner, and fits the rule in the catalog. A race gives one.
  {
    const run = race([A, B]);
    run.until(600);
    run.finish(1);
    assert.equal(awards(run.mod).length, 1, 'awarded when the race finishes');
    assert.deepEqual([run.sentBefore, json(run.sent, OP.RESULT).length], [[0], 1], 'a game that reads the inventory on RESULT finds the item');
    const args = plain(awards(run.mod)[0]!.args);
    assert.deepEqual(args.slice(0, 5), [B, GAME, 'srv.racer.race_won', '{"online":true}', `srv:racer_racing_stripes:${sha256(run.matchId).slice(0, 16)}`]);
    const rule = plain((run.mod.global.ItemCatalog as { RULES: { itemId: string; game: string; event: string; match: object }[] }).RULES).find((row) => row.itemId === 'racer_racing_stripes')!;
    assert.deepEqual([rule.game, rule.event, rule.match], [args[1], args[2], JSON.parse(String(args[3]))]);
    run.close();
    assert.equal(awards(run.mod).length, 1, 'one award per race');
  }
  // Who really drove, as the race code counts it. In every row but the last two, the winner is at the wheel on the line.
  for (const [label, seat, from, to, count] of [
    ['the computer drove most of it, and the winner came back for the end', 0, 120, 1700, 0],
    ['the other one stopped after 10 s', 1, 600, 9999, 0],
    ['the winner had a locked phone for 6 s', 0, 600, 960, 1],
    ['the other one had a locked phone for 6 s', 1, 600, 960, 1],
    ['the other one never drove', 1, 0, 9999, 0],
    ['the winner drove most of it, and the computer over the line', 0, 1500, 9999, 0],
  ] as const) {
    const run = race([A, B]);
    for (let tick = 0; tick < 1800; tick += 1) {
      if (tick >= from && tick < to) run.silent.add(seat);
      else run.silent.delete(seat);
      run.until(tick + 1);
    }
    const winner = run.finish(0);
    assert.equal(winner.human, !(seat === 0 && to === 9999), label);
    assert.ok(winner.raceTicks > 1600 && winner.drivenTicks <= winner.raceTicks, label);
    assert.equal(awards(run.mod).length, count, label);
  }
  // Guests neither win the item nor count as an opponent. Computer drivers never do.
  for (const [label, who, guests, first, count] of [
    ['the winner is a guest', [A, B], [A], 0, 0],
    ['the only opponent is a guest', [A, B], [B], 0, 0],
    ['a guest and a signed-in opponent', [A, B, C], [B], 0, 1],
    ['alone against the computer', [A], [], 0, 0],
    ['a computer driver wins', [A, B], [], 2, 0],
  ] as const) {
    const run = race([...who], [...guests]);
    run.until(600);
    assert.equal(run.finish(first).human, first < who.length, label);
    assert.equal(awards(run.mod).length, count, label);
  }
  // The winner left and the computer took their kart over the line: the seat is still theirs, the win is not.
  {
    const run = race([A, B]);
    run.until(600);
    run.m.leave([run.here[0]!]);
    assert.equal(run.finish(0).human, false);
    assert.equal(awards(run.mod).length, 0, 'the computer drove');
  }
  // The winner drove home and closed the page before the others were in: the win stays.
  {
    const run = race([A, B]);
    run.until(600);
    assert.equal(run.finish(0, () => run.m.leave([run.here[0]!])).human, true);
    assert.equal(awards(run.mod).length, 1, 'gone after the line');
    // Everyone has the result before the offer to race again.
    const { OP_REMATCH_STATE: offer } = run.mod.global.RacerProto as { OP_REMATCH_STATE: number };
    const order = run.sent.map((s) => s.opCode).filter((op) => op === OP.RESULT || op === offer);
    assert.deepEqual(order.slice(0, 2), [OP.RESULT, offer]);
  }
  // The account cannot be read as the race ends. HubChat.isGuest says "guest" then. The log names the
  // player and the item. A player who was read before the race still gets it.
  for (const known of [false, true]) {
    const run = race([A, B]);
    const isGuest = (run.mod.global.HubChat as { isGuest(nk: unknown, logger: unknown, userId: string): boolean }).isGuest;
    for (const id of [A, B]) {
      run.mod.nk.localcache.delete(`guest:${id}`);
      if (known) assert.equal(isGuest(run.mod.nk, run.mod.logger, id), false);
    }
    run.until(600);
    run.mod.nk.accountGetId = () => { throw new Error('accounts down'); };
    run.finish(0);
    assert.equal(awards(run.mod).length, known ? 1 : 0);
    assert.equal(run.mod.logger.lines.some((l) => l.level === 'error' && l.message.includes('racer_racing_stripes') && l.message.includes(A) && l.message.includes('accounts down')), !known);
    assert.equal(json(run.sent, OP.RESULT).length, 1, 'the players have their result');
  }
  // One rival whose account cannot be read does not hide the next one.
  {
    const run = race([A, B, C]);
    for (const id of [A, B, C]) run.mod.nk.localcache.delete(`guest:${id}`);
    const read = run.mod.nk.accountGetId as (id: string) => unknown;
    run.mod.nk.accountGetId = (id: string) => { if (id === B) throw new Error('account not found'); return read(id); };
    run.until(600);
    run.finish(0);
    assert.equal(awards(run.mod).length, 1, 'the third player is a signed-in rival');
    assert.equal(run.mod.logger.lines.some((l) => l.message.includes('not given')), false);
  }
  // A failed award changes nothing about how the race ends.
  for (const broken of ['the database', 'the award itself']) {
    const run = race([A, B]);
    if (broken === 'the database') run.mod.nk.onSql(/game\.award_event/, () => { throw new Error('db down'); });
    else (run.mod.global.HubInventory as { award: unknown }).award = () => { throw new Error('award broke'); };
    run.until(600);
    run.finish(0);
    assert.ok(run.mod.logger.lines.some((l) => l.level === 'error' && /db down|award broke/.test(l.message)), `${broken}: logged`);
    assert.equal(json(run.sent, OP.RESULT).length, 1, 'the players have their result');
    run.close();
  }
}

// ---- Finishing online racing: the switch at the door, Relics, and racing again as a group ----

const versions = { game: GAME, version: PIN.netVersion, simVersion: PIN.simVersion };
const OP_REMATCH = 20;
const OP_REMATCH_STATE = 21;
interface Rematch { phase: string; waitS: number; matchId?: string; name?: string; reason?: string }

/** The owner changes the switch; a node sees it once its five-second copy of the row is gone. */
function setFlag(mod: LoadedModule, state: 'on' | 'off'): void {
  mod.nk.onSql(/FROM game\.server_flags/, flagRow(state));
  mod.nk.localcache.delete('flag:racer_online');
}

/** A private room with Alice and Bob in it, both past HELLO. */
function pairRoom(mod: LoadedModule, extra: Record<string, unknown> = {}) {
  const made = mod.call<{ matchId: string; code: string; error?: string }>('racer.room_create', session(A), { ...versions, courseId: 'track01', mode: 'race', maxSeats: 2, ...extra });
  assert.equal(made.error, undefined, JSON.stringify(made));
  mod.call('racer.room_join', session(B), { ...versions, code: made.code });
  const m = mod.driver(made.matchId);
  const sent = tap(m);
  const a = presence(A, 'alice', 'a1a1a1a1-1111-4111-8111-111111111111');
  const b = presence(B, 'bob', 'b1b1b1b1-2222-4222-8222-222222222222');
  assert.equal(m.join([a], session(A))[0]!.accept, true);
  assert.equal(m.join([b], session(B))[0]!.accept, true);
  m.loop([{ sender: a, opCode: OP.HELLO, data: hello() }, { sender: b, opCode: OP.HELLO, data: hello() }]);
  return { made, m, sent, a, b };
}
const bothReady = (m: MatchDriver, ...who: Presence[]) => m.loop(who.map((p) => ({ sender: p, opCode: OP.READY, data: { ready: true } })));
/** One lap with two karts instead of three with six, so a whole race takes a second or two to run here. */
function shortRace(mod: LoadedModule): LoadedModule {
  Object.assign(mod.global.RacerProto as object, { LAPS: 1, SEATS: 2 });
  return mod;
}
function toTheFlag(m: MatchDriver): void {
  for (let i = 0; i < 20000 && stateOf(m).phase !== 'finished'; i += 1) assert.ok(m.loop([]));
  assert.equal(stateOf(m).phase, 'finished');
}
const racerMatches = (mod: LoadedModule) => [...mod.nk.matches.values()].filter((row) => row.module === 'sproto_racer').length;

// With the flag off nobody new joins a room that already exists, by code or by match id. A player
// who holds a seat in a running race may still come back to it.
{
  const mod = load('on');
  const made = mod.call<{ matchId: string; code: string }>('racer.room_create', session(A), { ...versions, courseId: 'track01', maxSeats: 3 });
  assert.equal(mod.call<{ matchId?: string }>('racer.room_join', session(B), { ...versions, code: made.code }).matchId, made.matchId);
  const m = mod.driver(made.matchId);
  const a = presence(A, 'alice', 'a1a1a1a1-1111-4111-8111-111111111111');
  const b = presence(B, 'bob', 'b1b1b1b1-2222-4222-8222-222222222222');
  setFlag(mod, 'off');
  const refused = mod.call<{ error?: string; message?: string; matchId?: string }>('racer.room_join', session(C), { ...versions, code: made.code });
  assert.equal(refused.error, 'online_off');
  assert.equal(refused.matchId, undefined, 'and is not told where the room is');
  assert.deepEqual(m.joinAttempt(a, session(A)), { accept: false, rejectMessage: 'online_off' }, 'not even the player who made the room');
  assert.deepEqual(m.joinAttempt(b, session(B)), { accept: false, rejectMessage: 'online_off' }, 'nor one who was let in before');
  setFlag(mod, 'on');
  assert.equal(m.join([a], session(A))[0]!.accept, true);
  assert.equal(m.join([b], session(B))[0]!.accept, true);
  m.loop([{ sender: a, opCode: OP.HELLO, data: hello() }, { sender: b, opCode: OP.HELLO, data: hello() }]);
  bothReady(m, a, b);
  for (let i = 0; i < 200; i += 1) m.loop([]);
  assert.equal(stateOf(m).phase, 'race');
  setFlag(mod, 'off');
  m.leave([b]);
  const back = presence(B, 'bob', 'b2b2b2b2-2222-4222-8222-222222222222');
  assert.equal(m.join([back], session(B))[0]!.accept, true, 'the race they are in is theirs to finish');
}

// What an account owns is read by the server when it joins, and nothing the client says adds to it.
{
  const mod = load('on');
  const reads: string[][] = [];
  let broken = false;
  mod.nk.onSql(/FROM game\.relic_claim/, (args) => {
    if (broken) throw new Error('db down');
    const ids = Array.from(args[0] as string[]);
    reads.push(ids);
    return ids.filter((id) => owned[id]).map((id) => ({ user_id: id, relics: JSON.stringify(owned[id]) }));
  });
  const owned: { [userId: string]: string[] } = { [A]: ['cones_tip', 'dragon_scale'] };
  const joins: [string, { name: string; relics: string[] }][] = [];
  const sim = mod.global.RacerSim as { createMatchHost(o: object): { playerCount: number; join(id: string, meta: object): boolean } };
  let host = null as unknown as ReturnType<typeof sim.createMatchHost>;
  const real = sim.createMatchHost;
  sim.createMatchHost = (options) => {
    host = real(options);
    const join = host.join;
    host.join = (id, meta) => {
      joins.push([id, plain(meta) as { name: string; relics: string[] }]);
      return join(id, meta);
    };
    return host;
  };
  const { m, a, b } = pairRoom(mod);
  assert.deepEqual(joins, [[A, { name: 'alice', relics: ['cones_tip', 'dragon_scale'] }], [B, { name: 'bob', relics: [] }]]);
  assert.deepEqual(reads, [[A], [B]], 'one read for each account that joins');
  m.loop([{ sender: b, opCode: OP.HELLO, data: hello({ relics: ['tinubu_crown'] }) }]);
  assert.equal(joins.length, 2, 'a list in HELLO is not a claim the hub reads');
  // A second page of the same account, with more in the inventory by now: the host hears of the new
  // list, and still counts one player.
  {
    const again = presence(B, 'bob', 'b3b3b3b3-2222-4222-8222-222222222222');
    owned[B] = ['dragon_scale'];
    m.join([again], session(B));
    assert.deepEqual(joins.pop(), [B, { name: 'bob', relics: ['dragon_scale'] }]);
    m.join([b], session(B));
    joins.pop();
    m.leave([again]);
    assert.equal(stateOf(m).players, 2);
    m.leave([b]);
    assert.equal(host.playerCount, 1, 'one leave is enough');
    m.join([b], session(B));
    m.loop([{ sender: b, opCode: OP.HELLO, data: hello() }]);
    joins.pop();
  }
  // A failed read keeps what is known. It never locks a player out of the room.
  broken = true;
  m.leave([a]);
  assert.equal(m.join([presence(A, 'alice', 'a2a2a2a2-1111-4111-8111-111111111111')], session(A))[0]!.accept, true);
  assert.deepEqual(joins[2], [A, { name: 'alice', relics: ['cones_tip', 'dragon_scale'] }]);
  // In a race the choice is made: coming back reads nothing.
  broken = false;
  const a3 = presence(A, 'alice', 'a2a2a2a2-1111-4111-8111-111111111111');
  m.loop([{ sender: a3, opCode: OP.HELLO, data: hello() }]);
  bothReady(m, a3, b);
  assert.equal(stateOf(m).phase, 'starting');
  reads.length = 0;
  m.leave([b]);
  assert.equal(m.join([presence(B, 'bob', 'b2b2b2b2-2222-4222-8222-222222222222')], session(B))[0]!.accept, true);
  assert.equal(reads.length, 0);
}

// The whole way, with a car that needs a Relic (the game's own table is empty today): the owner may
// race it, somebody else may not, whatever their HELLO says.
{
  const mod = load('on');
  mod.nk.onSql(/FROM game\.relic_claim/, (args) => (Array.from(args[0] as string[]).includes(A) ? [{ user_id: A, relics: JSON.stringify(['cones_tip']) }] : []));
  const sim = mod.global.RacerSim as { createMatchHost(o: object): object };
  const real = sim.createMatchHost;
  sim.createMatchHost = (options) => real({ ...options, unlockTable: [{ relic: 'cones_tip', kind: 'car', id: 'gecko' }] });
  const { m, sent, a, b } = pairRoom(mod);
  sent.length = 0;
  m.loop([{ sender: a, opCode: OP.HELLO, data: hello({ car: 'gecko' }) }, { sender: b, opCode: OP.HELLO, data: hello({ car: 'gecko', relics: ['cones_tip'] }) }]);
  assert.deepEqual(json(sent, OP.ERROR, A), []);
  assert.deepEqual(json<{ error: string }>(sent, OP.ERROR, B).map((e) => e.error), ['locked_car']);
}

// Race again: the finished room makes one new room for the same group.
{
  const mod = shortRace(load('on'));
  const { made, m, sent, a, b } = pairRoom(mod);
  bothReady(m, a, b);
  // Once it runs, a stranger is told so before the flag is looked up, which costs a query.
  setFlag(mod, 'off');
  assert.equal(m.joinAttempt(presence(C, 'carol', 'c1c1c1c1-3333-4333-8333-333333333333'), session(C)).rejectMessage, 'race_started');
  setFlag(mod, 'on');
  // Nobody can ask before the finish.
  m.loop([{ sender: a, opCode: OP_REMATCH, data: { yes: true } }]);
  assert.equal(json(sent, OP_REMATCH_STATE).length, 0);
  assert.equal(racerMatches(mod), 1);
  toTheFlag(m);
  const opened = sent.filter((s) => s.opCode === OP_REMATCH_STATE);
  assert.equal(opened.length, 1, 'said once');
  assert.deepEqual(users(opened[0]!), [A, B]);
  assert.deepEqual(JSON.parse(opened[0]!.text!), { phase: 'open', waitS: 60 });

  // Only a yes is a yes.
  sent.length = 0;
  for (const data of [{ yes: false }, {}, 'yes', 'null']) m.loop([{ sender: a, opCode: OP_REMATCH, data }]);
  assert.equal(racerMatches(mod), 1);
  assert.equal(sent.filter((s) => s.opCode === OP_REMATCH_STATE).length, 0);

  // Bob is first. One room is made and both are told where it is and who asked.
  sent.length = 0;
  m.loop([{ sender: b, opCode: OP_REMATCH, data: { yes: true } }]);
  assert.equal(racerMatches(mod), 2);
  const started = sent.filter((s) => s.opCode === OP_REMATCH_STATE);
  assert.equal(started.length, 1);
  assert.deepEqual(users(started[0]!), [A, B]);
  const next = JSON.parse(started[0]!.text!) as Rematch;
  assert.equal(next.phase, 'started');
  assert.equal(next.name, 'bob');
  assert.equal(next.waitS, 30, 'how long that match waits for the group');
  assert.ok(next.matchId && next.matchId !== made.matchId, 'a race of its own, so nothing keyed by match id is ever given twice');
  // Alice says yes too: the same room, told to her alone.
  sent.length = 0;
  m.loop([{ sender: a, opCode: OP_REMATCH, data: { yes: true } }, { sender: a, opCode: OP_REMATCH, data: { yes: true } }]);
  assert.equal(racerMatches(mod), 2, 'a second yes makes nothing');
  assert.deepEqual(sent.filter((s) => s.opCode === OP_REMATCH_STATE).map((s) => [users(s).join(), (JSON.parse(s.text!) as Rematch).matchId]), [[A, next.matchId], [A, next.matchId]]);
  assert.ok(m.ticks(10 * RATE));
  sent.length = 0;
  m.loop([{ sender: a, opCode: OP_REMATCH, data: { yes: true } }]);
  assert.deepEqual(json<Rematch>(sent, OP_REMATCH_STATE).map((r) => [r.phase, r.waitS]), [['started', 20]], 'the seconds that are really left');
  // A page that will not stop asking gets no more answers.
  sent.length = 0;
  for (let i = 0; i < 100; i++) m.loop([{ sender: b, opCode: OP_REMATCH, data: { yes: true } }]);
  assert.equal(sent.filter((s) => s.opCode === OP_REMATCH_STATE).length, 19, 'twenty in all, and one was above');
  // Someone whose connection dropped at the finish hears of it with the welcome back.
  m.leave([a]);
  const a2 = presence(A, 'alice', 'a2a2a2a2-1111-4111-8111-111111111111');
  assert.equal(m.join([a2], session(A))[0]!.accept, true);
  sent.length = 0;
  m.loop([{ sender: a2, opCode: OP.HELLO, data: hello() }]);
  assert.deepEqual(json<Rematch>(sent, OP_REMATCH_STATE, A).map((r) => [r.phase, r.matchId]), [['started', next.matchId]]);

  // The room code and the place on the node moved with the group; closing the old room frees neither.
  const slotRows = () => [...mod.nk.storage.entries()].filter(([key]) => key.startsWith('sproto_racer/slot:')).map(([, row]) => row.value.matchId);
  assert.deepEqual(slotRows(), [next.matchId]);
  m.leave([a2, b]);
  assert.equal(m.ticks(60 * RATE), false, 'the old room closes');
  assert.deepEqual(slotRows(), [next.matchId]);
  const n = mod.driver(next.matchId);
  const nsent = tap(n);
  assert.equal(stateOf(n).courseId, 'track01', 'the same circuit');
  assert.equal(stateOf(n).privateRoom, true);
  assert.equal(stateOf(n).code, made.code);
  assert.equal(stateOf(n).maxHumans, 2);

  // The group needs no code. A stranger with the match id still does.
  assert.deepEqual(n.joinAttempt(presence(C, 'carol', 'c1c1c1c1-3333-4333-8333-333333333333'), session(C)), { accept: false, rejectMessage: 'not_admitted' });
  assert.equal(n.join([b], session(B))[0]!.accept, true);
  n.loop([{ sender: b, opCode: OP.HELLO, data: hello() }]);
  bothReady(n, b);
  n.ticks(5 * RATE);
  assert.equal(stateOf(n).phase, 'lobby', 'one of two ready waits for the other');
  assert.equal(n.join([a2], session(A))[0]!.accept, true);
  n.loop([{ sender: a2, opCode: OP.HELLO, data: hello() }]);
  bothReady(n, a2);
  assert.equal(stateOf(n).phase, 'starting');
  assert.deepEqual(json<{ race: { seats: { kind: string; name: string }[] } }>(nsent, OP.START)[0]!.race.seats.slice(0, 2).map((s) => s.name), ['bob', 'alice']);
  // And that race ends with its own result, sent once, and its own offer.
  nsent.length = 0;
  toTheFlag(n);
  assert.equal(nsent.filter((s) => s.opCode === OP.RESULT).length, 1);
  assert.deepEqual(json<Rematch>(nsent, OP_REMATCH_STATE).map((r) => r.phase), ['open']);

  // Nobody asks: the offer ends after a minute, everyone is told, and the room gives all back.
  nsent.length = 0;
  assert.ok(n.ticks(59 * RATE));
  assert.equal(stateOf(n).ended, false);
  n.ticks(2 * RATE);
  assert.equal(stateOf(n).endReason, 'finished');
  assert.deepEqual(json<Rematch>(nsent, OP_REMATCH_STATE).map((r) => [r.phase, r.reason]), [['closed', 'timeout']]);
  assert.deepEqual(slotRows(), []);
  assert.equal(mod.nk.storage.has(`sproto_racer/code:${made.code}/00000000-0000-0000-0000-000000000000`), false);
}

// Turning the flag off, or a deploy drain, stops the next race too: nothing is made, and it is said
// why. Then: a rematch does not wait for ever for someone who went away, and an empty finished room
// still closes after twenty seconds.
{
  const mod = shortRace(load('on'));
  const { m, sent, a, b } = pairRoom(mod);
  bothReady(m, a, b);
  toTheFlag(m);
  sent.length = 0;
  setFlag(mod, 'off');
  m.loop([{ sender: a, opCode: OP_REMATCH, data: { yes: true } }]);
  assert.deepEqual(sent.filter((s) => s.opCode === OP_REMATCH_STATE).map((s) => [users(s).join(), JSON.parse(s.text!)]), [[A, { phase: 'closed', waitS: 0, reason: 'online_off' }]]);
  setFlag(mod, 'on');
  assert.equal(mod.call<{ ok?: boolean }>('maint.begin', server, { reason: 'deploy', deadline: Math.floor(1_700_000_000_000 / 1000) + 600 }).ok, true);
  sent.length = 0;
  m.loop([{ sender: a, opCode: OP_REMATCH, data: { yes: true } }]);
  assert.deepEqual(json<Rematch>(sent, OP_REMATCH_STATE, A), [{ phase: 'closed', waitS: 0, reason: 'maintenance' }]);
  assert.equal(racerMatches(mod), 1);
  mod.call('maint.end', server, {});
  sent.length = 0;
  m.loop([{ sender: a, opCode: OP_REMATCH, data: { yes: true } }]);
  const next = json<Rematch>(sent, OP_REMATCH_STATE)[0]!.matchId!;
  m.leave([a, b]);
  assert.ok(m.ticks(19 * RATE));
  assert.equal(m.ticks(2 * RATE), false, 'nobody is here to ask');
  const n = mod.driver(next);
  assert.equal(n.join([a], session(A))[0]!.accept, true);
  n.loop([{ sender: a, opCode: OP.HELLO, data: hello() }]);
  bothReady(n, a);
  assert.ok(n.ticks(28 * RATE));
  assert.equal(stateOf(n).phase, 'lobby');
  assert.ok(n.ticks(3 * RATE));
  assert.equal(stateOf(n).phase, 'starting', 'half a minute, then whoever is in and ready races');
}

// A quick race's group races again in a public room that keeps their places and lets others in.
{
  const mod = shortRace(load('on'));
  const props = { ...versions, mode: 'race' };
  const a = presence(A, 'alice', 'a1a1a1a1-1111-4111-8111-111111111111');
  const b = presence(B, 'bob', 'b1b1b1b1-2222-4222-8222-222222222222');
  const m = mod.driver(mod.matchmake([{ presence: a, properties: props }, { presence: b, properties: props }])!);
  const sent = tap(m);
  m.join([a], session(A));
  m.join([b], session(B));
  m.loop([{ sender: a, opCode: OP.HELLO, data: hello() }, { sender: b, opCode: OP.HELLO, data: hello() }]);
  bothReady(m, a, b);
  toTheFlag(m);
  (mod.global.RacerProto as { SEATS: number }).SEATS = 6;
  sent.length = 0;
  m.loop([{ sender: b, opCode: OP_REMATCH, data: { yes: true } }]);
  const n = mod.driver(json<Rematch>(sent, OP_REMATCH_STATE)[0]!.matchId!);
  assert.equal(stateOf(n).privateRoom, false);
  assert.equal(labelOf(n).open, true, 'quick match may fill the other places');
  const others = [0, 1, 2, 3, 4].map((i) => presence(`00000000-0000-4000-8000-0000000005${String(i).padStart(2, '0')}`, `new${i}`, `99999999-9999-4999-8999-0000000000${String(i).padStart(2, '0')}`));
  for (const p of others.slice(0, 4)) assert.equal(n.join([p], session(p.userId))[0]!.accept, true);
  assert.equal(n.joinAttempt(others[4]!, session(others[4]!.userId)).rejectMessage, 'match_full', 'two places are kept for the group');
  assert.equal(n.join([a], session(A))[0]!.accept, true);
  // Five are in and ready. Bob, who is on the way, is not outvoted by the new ones.
  const here = [...others.slice(0, 4), a];
  n.loop(here.map((sender) => ({ sender, opCode: OP.HELLO, data: hello() })));
  bothReady(n, ...here);
  assert.equal(stateOf(n).phase, 'lobby');
  assert.equal(n.join([b], session(B))[0]!.accept, true);
  n.loop([{ sender: b, opCode: OP.HELLO, data: hello() }]);
  bothReady(n, b);
  assert.equal(stateOf(n).phase, 'starting');
}

// A start that is forced (45 s in a quick race, 30 s in a rematch) does not go over the head of somebody
// who was let in and whose HELLO is still on its way: after the start the host turns them away.
{
  const mod = load('on');
  const props = { ...versions, mode: 'race' };
  const a = presence(A, 'alice', 'a1a1a1a1-1111-4111-8111-111111111111');
  const b = presence(B, 'bob', 'b1b1b1b1-2222-4222-8222-222222222222');
  const c = presence(C, 'carol', 'c1c1c1c1-3333-4333-8333-333333333333');
  const quick = () => {
    const m = mod.driver(mod.matchmake([{ presence: a, properties: props }, { presence: b, properties: props }])!);
    const sent = tap(m);
    assert.equal(m.join([a], session(A))[0]!.accept, true);
    m.loop([{ sender: a, opCode: OP.HELLO, data: hello() }]);
    assert.ok(m.ticks(43 * RATE));
    return { m, sent };
  };
  // Bob has a slow line: let in at 43 s, his socket is there at 46 s, his HELLO at 47 s.
  const { m, sent } = quick();
  assert.equal(m.joinAttempt(b, session(B)).accept, true);
  assert.ok(m.ticks(3 * RATE));
  assert.equal(stateOf(m).phase, 'lobby', 'let in, not here yet');
  assert.equal(m.join([b], session(B))[0]!.accept, true);
  assert.ok(m.ticks(RATE));
  assert.equal(stateOf(m).phase, 'lobby', 'here, no HELLO yet');
  m.loop([{ sender: b, opCode: OP.HELLO, data: hello() }]);
  assert.ok(m.ticks(RATE));
  assert.equal(stateOf(m).phase, 'starting', 'and then it does not wait any longer');
  assert.deepEqual(json<{ race: { seats: { kind: string; name: string }[] } }>(sent, OP.START)[0]!.race.seats.filter((s) => s.kind === 'remote').map((s) => s.name), ['alice', 'bob']);
  assert.equal(json(sent, OP.ERROR).length, 0);

  // Somebody who never says HELLO holds the others up for five seconds, and nobody after them for longer.
  const late = quick();
  assert.equal(late.m.join([b], session(B))[0]!.accept, true);
  assert.ok(late.m.ticks(6 * RATE));
  assert.equal(stateOf(late.m).phase, 'lobby');
  assert.equal(late.m.join([c], session(C))[0]!.accept, true);
  assert.ok(late.m.ticks(2 * RATE));
  assert.equal(stateOf(late.m).phase, 'starting');
}
{
  const mod = shortRace(load('on'));
  const { m, sent, a, b } = pairRoom(mod);
  bothReady(m, a, b);
  toTheFlag(m);
  sent.length = 0;
  m.loop([{ sender: a, opCode: OP_REMATCH, data: { yes: true } }]);
  const n = mod.driver(json<Rematch>(sent, OP_REMATCH_STATE)[0]!.matchId!);
  const nsent = tap(n);
  assert.equal(n.join([a], session(A))[0]!.accept, true);
  n.loop([{ sender: a, opCode: OP.HELLO, data: hello() }]);
  bothReady(n, a);
  assert.ok(n.ticks(29 * RATE));
  assert.equal(n.join([b], session(B))[0]!.accept, true);
  assert.ok(n.ticks(3 * RATE));
  assert.equal(stateOf(n).phase, 'lobby', 'the wait is over, but Bob is just coming in');
  n.loop([{ sender: b, opCode: OP.HELLO, data: hello() }]);
  assert.ok(n.ticks(RATE));
  bothReady(n, b);
  assert.equal(stateOf(n).phase, 'starting');
  assert.deepEqual(json<{ race: { seats: { name: string }[] } }>(nsent, OP.START)[0]!.race.seats.map((s) => s.name), ['alice', 'bob']);
  assert.equal(json(nsent, OP.ERROR).length, 0);
}

// The node slot and the room code move to the next match each by itself, and what the database did not
// take is written again while the old room is open.
for (const broken of ['slot:', 'code:']) {
  const mod = shortRace(load('on'));
  const { made, m, sent, a, b } = pairRoom(mod);
  bothReady(m, a, b);
  toTheFlag(m);
  const rowOf = (kind: string) => [...mod.nk.storage.entries()].filter(([key]) => key.startsWith(`sproto_racer/${kind}`)).map(([, row]) => row.value.matchId);
  const write = mod.nk.storageWrite as (objects: { key: string }[]) => unknown;
  let failing = true;
  mod.nk.storageWrite = ((objects: { key: string }[]) => {
    if (failing && objects.some((o) => o.key.startsWith(broken))) throw new Error('database away');
    return write(objects);
  }) as typeof mod.nk.storageWrite;
  sent.length = 0;
  m.loop([{ sender: a, opCode: OP_REMATCH, data: { yes: true } }]);
  const next = json<Rematch>(sent, OP_REMATCH_STATE)[0]!.matchId!;
  const other = broken === 'slot:' ? 'code:' : 'slot:';
  assert.deepEqual([rowOf(broken), rowOf(other)], [[made.matchId], [next]], `only the ${broken} row waits`);
  assert.ok(m.ticks(2 * RATE));
  assert.deepEqual(rowOf(broken), [made.matchId]);
  failing = false;
  assert.ok(m.ticks(2 * RATE));
  assert.deepEqual([rowOf(broken), rowOf(other)], [[next], [next]], 'written once the database is back');
  assert.deepEqual(mod.call<{ matchId?: string }>('racer.room_join', session(C), { ...versions, code: made.code }).matchId, next, 'a friend with the code gets to the next race');
}
// The write failed and the next match closed: what was never passed on is still this room's.
{
  const mod = shortRace(load('on'));
  const { made, m, sent, a, b } = pairRoom(mod);
  bothReady(m, a, b);
  toTheFlag(m);
  const slots = () => [...mod.nk.storage.entries()].filter(([key]) => key.startsWith('sproto_racer/slot:')).map(([key, row]) => [key.split('/')[1], row.value.matchId]);
  const write = mod.nk.storageWrite as (objects: { key: string }[]) => unknown;
  mod.nk.storageWrite = (() => { throw new Error('database away'); }) as typeof mod.nk.storageWrite;
  sent.length = 0;
  m.loop([{ sender: a, opCode: OP_REMATCH, data: { yes: true } }]);
  assert.equal(mod.driver(json<Rematch>(sent, OP_REMATCH_STATE)[0]!.matchId!).ticks(32 * RATE), false);
  assert.deepEqual(slots(), [['slot:0', made.matchId]], 'it frees only what names it');
  mod.nk.storageWrite = write as typeof mod.nk.storageWrite;
  sent.length = 0;
  m.loop([{ sender: a, opCode: OP_REMATCH, data: { yes: true } }]);
  assert.deepEqual(slots(), [['slot:0', json<Rematch>(sent, OP_REMATCH_STATE).at(-1)!.matchId]], 'the same place, not a second one');
}

// The next match may close while the old room is still open (the one who asked went away again). Nobody
// is sent there any more, and the next yes makes another one, with the same code.
{
  const mod = shortRace(load('on'));
  const { made, m, sent, a, b } = pairRoom(mod);
  bothReady(m, a, b);
  toTheFlag(m);
  const rowOf = (kind: string) => [...mod.nk.storage.entries()].filter(([key]) => key.startsWith(`sproto_racer/${kind}`)).map(([, row]) => row.value.matchId);
  const ask = (who: Presence) => {
    sent.length = 0;
    m.loop([{ sender: who, opCode: OP_REMATCH, data: { yes: true } }]);
    return json<Rematch>(sent, OP_REMATCH_STATE, who.userId);
  };
  const first = ask(b)[0]!.matchId!;
  const close = (id: string) => { assert.equal(mod.driver(id).ticks(32 * RATE), false, 'nobody came'); };
  close(first);
  assert.deepEqual([rowOf('slot:'), rowOf('code:')], [[], []], 'it gave both back');
  sent.length = 0;
  assert.ok(m.ticks(RATE));
  const again = sent.filter((s) => s.opCode === OP_REMATCH_STATE);
  assert.deepEqual(again.map((s) => [users(s), (JSON.parse(s.text!) as Rematch).phase]), [[[A, B], 'open']], 'everyone who is still here is told once');
  const second = ask(a).at(-1)!;
  assert.equal(second.phase, 'started');
  assert.ok(second.matchId && second.matchId !== first);
  assert.equal(second.waitS, 30);
  assert.deepEqual([rowOf('slot:'), rowOf('code:')], [[second.matchId], [second.matchId]]);
  assert.equal(stateOf(mod.driver(second.matchId)).code, made.code);

  // Asked in the same second as it closes: no detour over the room that is gone.
  close(second.matchId);
  const third = ask(b).at(-1)!;
  assert.equal(third.phase, 'started');
  assert.ok(third.matchId && third.matchId !== second.matchId);

  // The code or the last room of the node went to somebody else meanwhile: no race now, but the offer stands.
  close(third.matchId);
  const codeKey = `sproto_racer/code:${made.code}/00000000-0000-0000-0000-000000000000`;
  const elsewhere = mod.call<{ matchId: string }>('racer.room_create', session(C), versions).matchId;
  mod.nk.storage.set(codeKey, { value: { matchId: elsewhere, expiresAt: 9e15 }, version: 'x', permissionRead: 0, permissionWrite: 0 });
  assert.deepEqual(ask(a).at(-1), { phase: 'closed', waitS: 0, reason: 'room_failed' });
  assert.equal(mod.nk.storage.get(codeKey)!.value.matchId, elsewhere, 'their room keeps it');
  mod.nk.storage.delete(codeKey);
  const rooms = mod.global.RacerProto as { MAX_ROOMS: number };
  rooms.MAX_ROOMS = 1;
  assert.deepEqual(ask(a).at(-1), { phase: 'closed', waitS: 0, reason: 'room_failed' });
  rooms.MAX_ROOMS = 12;
  const fourth = ask(a).at(-1)!;
  assert.equal(fourth.phase, 'started');
  assert.deepEqual(rowOf('code:').includes(fourth.matchId), true);
  // And the old room frees nothing that is not its own when it closes.
  m.leave([a, b]);
  assert.equal(m.ticks(62 * RATE), false);
  assert.deepEqual(rowOf('slot:').sort(), [elsewhere, fourth.matchId!].sort());
}

console.log('racer_match tests ok');
