// SRV-001 / PB-001: an exception inside pb_world's matchLoop made Nakama stop the world without
// matchTerminate, so nobody was saved and every pb_online row stayed (the first rejoin was then
// refused already_online). The shell now drops a failing message and kicks only its sender, and
// on a failing loop saves everyone through host.shutdown() before ending the match. Stale
// pb_online rows are swept at boot and once a minute. The vendored sim is pinned.
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { loadModule, plain, presence, type MatchDriver } from '../unit/harness';
// @ts-expect-error -- plain .mjs script without types
import { checkPbSim } from '../../../scripts/check-pb-sim-version.mjs';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const SID_A = '33333333-3333-4333-8333-333333333333';
const SID_B = '44444444-4444-4444-8444-444444444444';
const OP = { HELLO: 1, CHAT: 3, CHAT_OUT: 104, KICK: 107 };
const GAME = { scope: 'game', game: 'peoples-bitcoin' };

// The vendored bundle matches its pin and calls no locale API goja lacks.
{
  const { errors } = checkPbSim() as { errors: string[] };
  assert.deepEqual(errors, []);
}

// Goja's locale rules in the module's context: no Intl, and Number#toLocaleString(arg) is
// toString(arg as radix), so toLocaleString('en-US') throws a RangeError.
const GOJA_LOCALE = `
(function () {
  var toStr = Number.prototype.toString;
  Number.prototype.toLocaleString = function (arg) {
    if (arg === undefined) return toStr.call(this);
    var r = Math.trunc(Number(arg)) || 0;
    if (r < 2 || r > 36) throw new RangeError('toString() radix argument must be between 2 and 36');
    return toStr.call(this, r);
  };
  delete globalThis.Intl;
})();`;

type Host = { message: (...a: unknown[]) => void; loop: () => unknown; shutdown: () => unknown };
const hostOf = (w: MatchDriver) => (w.state as { host: Host }).host;

function world() {
  const mod = loadModule();
  vm.runInContext(GOJA_LOCALE, mod.global as vm.Context);
  mod.nk.onSql("json_build_object('balance'", () => [{ result: JSON.stringify({ balance: 12345, sessionCapLeft: 200, dailyCapLeft: 1000 }) }]);
  const sim = (mod.global.PbSim as { version: string }).version;
  const listed = mod.call<{ worlds: { matchId: string }[] }>('pb.worlds', { userId: A, vars: { ...GAME, sid: SID_A } });
  const w = mod.driver(listed.worlds[0].matchId);
  const pa = presence(A, 'Alice');
  const pb = presence(B, 'Bob');
  w.join([pa], { vars: { ...GAME, sid: SID_A } });
  w.join([pb], { vars: { ...GAME, sid: SID_B } });
  w.loop([
    { sender: pa, opCode: OP.HELLO, data: { proto: 1, sim } },
    { sender: pb, opCode: OP.HELLO, data: { proto: 1, sim } },
  ]);
  w.ticks(6);
  assert.ok(mod.nk.storage.has(`pb_online/status/${A}`));
  assert.ok(mod.nk.storage.has(`pb_online/status/${B}`));
  return { mod, w, pa, pb, matchId: listed.worlds[0].matchId };
}

// The quick-chat that used to end the world: "tickets" goes out and nobody is kicked.
{
  const { w, pa } = world();
  w.dispatcher.clear();
  assert.equal(w.loop([{ sender: pa, opCode: OP.CHAT, data: { ch: 'quick', phrase: 'tickets' } }]), true);
  assert.equal(w.ticks(3), true);
  const texts = w.dispatcher.sent<{ text?: string }>(OP.CHAT_OUT).map((b) => b.body.text ?? '');
  assert.ok(texts.some((t) => /^I have [\d,]+ Tickets\.$/.test(t)), `chat: ${texts.join(' | ')}`);
  assert.equal(w.dispatcher.kicks.length, 0);
  assert.match(w.match.label, /"players":2/);
}

// A message the host throws on: dropped, only its sender is kicked, the world goes on, and the
// sender is saved and released after the logout grace.
{
  const { mod, w, pa, pb } = world();
  const host = hostOf(w);
  const real = host.message;
  host.message = function (sender: unknown, ...rest: unknown[]) {
    if ((sender as { userId: string }).userId === A) throw new RangeError('boom from a message');
    return real.call(host, sender, ...rest);
  };
  w.dispatcher.clear();
  const alive = w.loop([
    { sender: pa, opCode: OP.CHAT, data: { ch: 'public', text: 'one' } },
    { sender: pa, opCode: OP.CHAT, data: { ch: 'public', text: 'two' } },
    { sender: pb, opCode: OP.CHAT, data: { ch: 'public', text: 'still here' } },
  ]);
  host.message = real;
  assert.equal(alive, true, 'a message error does not end the match');
  assert.equal(w.match.ended, false);
  assert.deepEqual(plain(w.dispatcher.kicks.map((k) => k.map((p) => p.userId))), [[A]], 'only the sender is kicked, once');
  assert.ok(mod.logger.lines.some((l) => l.level === 'error' && /message op 3 from 1111.*boom from a message/.test(l.message)));
  w.ticks(3 * 20);
  assert.ok(w.dispatcher.sent<{ text?: string }>(OP.CHAT_OUT).some((b) => b.body.text === 'still here'), "the other player's chat is handled");
  assert.ok(!mod.nk.storage.has(`pb_online/status/${A}`), "the kicked sender's online row is released");
  assert.ok(mod.nk.storage.has(`pb_character/main/${A}`), 'the kicked sender is saved');
  assert.ok(mod.nk.storage.has(`pb_online/status/${B}`), 'the other player is still online');
  assert.match(w.match.label, /"players":1/);
}

// A loop the host throws on: everyone is saved, pb_online is cleared, and the match ends.
{
  const { mod, w } = world();
  const host = hostOf(w);
  host.loop = () => {
    throw new RangeError('toString() radix argument must be between 2 and 36');
  };
  w.dispatcher.clear();
  assert.equal(w.loop([]), false, 'the match ends');
  assert.ok(w.match.ended);
  assert.ok(!mod.nk.storage.has(`pb_online/status/${A}`), 'A online row cleared');
  assert.ok(!mod.nk.storage.has(`pb_online/status/${B}`), 'B online row cleared');
  assert.ok(mod.nk.storage.has(`pb_character/main/${A}`), 'A saved');
  assert.ok(mod.nk.storage.has(`pb_character/main/${B}`), 'B saved');
  const kicks = w.dispatcher.sent<{ reason?: string }>(OP.KICK).map((b) => b.body.reason);
  assert.deepEqual(plain(kicks), ['shutdown', 'shutdown']);
  assert.ok(mod.logger.lines.some((l) => l.level === 'error' && /loop failed, saving everyone/.test(l.message)));
  // The next pb.worlds opens a new world 1, and the same player gets straight in.
  const again = mod.call<{ worlds: { matchId: string }[] }>('pb.worlds', { userId: A, vars: { ...GAME, sid: SID_A } });
  assert.notEqual(again.worlds[0].matchId, w.match.matchId);
  const w2 = mod.driver(again.worlds[0].matchId);
  assert.equal(w2.joinAttempt(presence(A, 'Alice', 's-2'), { vars: { ...GAME, sid: SID_A } }).accept, true);
}

// Even when shutdown throws too, the rows that point at this match are released.
{
  const { mod, w, matchId } = world();
  const host = hostOf(w);
  host.loop = () => {
    throw new Error('loop');
  };
  host.shutdown = () => {
    throw new Error('shutdown');
  };
  // A row of another (live) world for B must stay.
  mod.nk.storage.set(`pb_online/status/${B}`, { value: { world: 2, matchId: 'other', at: 1 }, version: 'v-other', permissionRead: 0, permissionWrite: 0 });
  assert.equal(w.loop([]), false);
  assert.ok(!mod.nk.storage.has(`pb_online/status/${A}`), 'A row of this match released');
  assert.equal((mod.nk.storage.get(`pb_online/status/${B}`)!.value as { matchId: string }).matchId, 'other');
  assert.notEqual(matchId, 'other');
}

// The sweep removes pb_online rows of matches that are gone and keeps live ones.
{
  const mod = loadModule({ clock: 1_000_000 });
  const listed = mod.call<{ worlds: { matchId: string }[] }>('pb.worlds', { userId: A, vars: { ...GAME, sid: SID_A } });
  const liveId = listed.worlds[0].matchId;
  const C = '55555555-5555-4555-8555-555555555555';
  const row = (matchId: string) => ({ value: { world: 1, matchId, at: 1 }, version: 'v1', permissionRead: 0, permissionWrite: 0 });
  mod.nk.storage.set(`pb_online/status/${A}`, row(liveId));
  mod.nk.storage.set(`pb_online/status/${B}`, row('dead-match.nakama'));
  mod.nk.storage.set(`pb_online/status/${C}`, row(''));
  const PbWorld = mod.global.PbWorld as {
    sweepOnline(nk: unknown, logger: unknown): number;
    maybeSweepOnline(nk: unknown, logger: unknown, now: number): boolean;
  };
  assert.equal(PbWorld.sweepOnline(mod.nk, mod.logger), 2);
  assert.ok(mod.nk.storage.has(`pb_online/status/${A}`), 'live world row kept');
  assert.ok(!mod.nk.storage.has(`pb_online/status/${B}`), 'dead world row removed');
  assert.ok(!mod.nk.storage.has(`pb_online/status/${C}`), 'row without a match removed');
  // Periodic: the first call stamps, then once a minute.
  mod.nk.storage.set(`pb_online/status/${B}`, row('dead-match.nakama'));
  assert.equal(PbWorld.maybeSweepOnline(mod.nk, mod.logger, 5_000_000), false);
  assert.equal(PbWorld.maybeSweepOnline(mod.nk, mod.logger, 5_030_000), false);
  assert.ok(mod.nk.storage.has(`pb_online/status/${B}`));
  assert.equal(PbWorld.maybeSweepOnline(mod.nk, mod.logger, 5_060_000), true);
  assert.ok(!mod.nk.storage.has(`pb_online/status/${B}`));
}

console.log('pb_world guard ok');
