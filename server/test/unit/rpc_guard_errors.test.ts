// SRV-017: the hub's guard re-threw every error it did not map, and parse() let JSON.parse's
// SyntaxError escape, so Nakama answered HTTP 500 with the JS error text and the stack of the
// original error. The dev replay gate threw JS Errors too.
//
// Now a bad body is bad_json; a hub code is still a JSON answer; a deliberate { message, code }
// refusal keeps its status; anything else is logged in full and answered as INTERNAL without the
// original error's text or stack.
//
// Limit: Nakama attaches a stackTrace to any thrown value, a { message, code } object included, so a
// real answer still carries the index.js lines of the throw site (the guard's own throw, or the
// refusal's). These tests check what the module throws, not that stackTrace. Removing it needs RPCs
// to return JSON error bodies instead of throwing (a follow-up).
import assert from 'node:assert/strict';
import { loadModule } from './harness';

const USER = '11111111-1111-4111-8111-111111111111';
const SID = '33333333-3333-4333-8333-333333333333';
const mod = loadModule();
const nobu = { userId: USER, vars: { scope: 'game', game: 'nobu', sid: SID } };
const duel = { userId: USER, vars: { scope: 'game', game: 'sproto', sid: SID } };
const hub = { userId: USER, vars: { scope: 'hub' } };

type Thrown = { message?: unknown; code?: unknown };

/**
 * The value an RPC threw: a { message, code } object, not a JS Error. Checks it has only those two
 * fields and no text of the original error. Nakama adds the throw site's stackTrace on top of this.
 */
function thrown(fn: () => unknown): Thrown & { text: string } {
  let caught: unknown;
  try {
    fn();
  } catch (e) {
    caught = e;
  }
  assert.ok(caught !== undefined, 'did not throw');
  assert.equal(Object.prototype.toString.call(caught), '[object Object]', 'a { message, code } object, not a JS Error');
  assert.equal('stack' in (caught as object), false, 'not an Error with the original stack');
  const own = { ...(caught as Thrown) };
  assert.deepEqual(Object.keys(own).sort(), ['code', 'message'], 'only message and code');
  const wire = JSON.stringify(own);
  assert.doesNotMatch(wire, /index\.js|stackTrace|SyntaxError|at \w+ \(/, 'no text of the original error');
  return { ...own, text: String(caught) };
}

type Guard = (fn: (...args: unknown[]) => string, ctx: unknown, logger: unknown, nk: unknown, payload: string) => string;
const HubRpc = mod.global.HubRpc as { mapError(e: unknown): string | null; wrap(fn: (...args: unknown[]) => string): (...args: unknown[]) => string; guard: Guard };
const mainGuard = mod.global.guard as Guard;
const throwing = (e: unknown) => () => {
  throw e;
};
const logged = (text: string) => mod.logger.lines.some((l) => l.level === 'error' && l.message.includes(text));

// A body that is not JSON, or is cut short, is bad_json like any other bad body. session.event's
// parse() let the SyntaxError out; the others already caught it, and stay as they are.
for (const body of ['not json', '{"eventId":']) {
  assert.deepEqual(mod.call('session.event', nobu, body), { error: 'bad_json', message: 'bad_json' }, `session.event ${body}`);
  assert.equal(mod.call<{ error?: string }>('score.submit', nobu, body).error, 'bad_json', `score.submit ${body}`);
  assert.equal(mod.call<{ error?: string }>('session.claim', nobu, body).error, 'bad_json', `session.claim ${body}`);
  assert.equal(mod.call<{ error?: string }>('loadout.set_hub', hub, body).error, 'bad_json', `loadout.set_hub ${body}`);
}

// An unexpected failure is logged in full, with its stack, and answered as INTERNAL without its text.
mod.nk.onSql(/SELECT 1 AS result/, () => {
  throw new Error('pq: connection refused at 10.0.0.5:5432');
});
const health = thrown(() => mod.call('healthcheck', hub, {}));
assert.deepEqual({ message: health.message, code: health.code }, { message: 'internal', code: 13 });
assert.equal(health.text, 'internal', 'String() of the answer is its code, not [object Object]');
assert.ok(logged('connection refused at 10.0.0.5:5432'), 'the detail stays in the server log');
assert.ok(mod.logger.lines.some((l) => l.level === 'error' && /connection refused[\s\S]*\n\s+at /.test(l.message)), 'the log has the stack');

for (const [label, run] of [
  ['main guard', (e: unknown) => mainGuard(throwing(e), mod.ctx(hub), mod.logger, mod.nk, '')],
  ['HubRpc.guard', (e: unknown) => HubRpc.guard(throwing(e), mod.ctx(hub), mod.logger, mod.nk, '')],
  ['HubRpc.wrap', (e: unknown) => HubRpc.wrap(throwing(e))(mod.ctx(hub), mod.logger, mod.nk, '')],
] as const) {
  const boom = thrown(() => run(new TypeError("Cannot read properties of undefined (reading 'x')")));
  assert.deepEqual({ message: boom.message, code: boom.code }, { message: 'internal', code: 13 }, label);
  const syntax = thrown(() => run(new SyntaxError('Unexpected end of JSON input')));
  assert.deepEqual({ message: syntax.message, code: syntax.code }, { message: 'internal', code: 13 }, `${label}: a SyntaxError that is not the body`);
  // A hub code is a JSON answer, exactly as before.
  assert.deepEqual(JSON.parse(run(new Error('ticket_used'))), { error: 'ticket_used', message: 'ticket_used' }, label);
  assert.deepEqual(JSON.parse(run(new Error('ERROR: rate_limited (SQLSTATE P0001)'))), { error: 'rate_limited', message: 'rate_limited' }, label);
  // not_found is a hub code now, but only as a whole code.
  assert.deepEqual(JSON.parse(run(new Error('not_found'))), { error: 'not_found', message: 'not_found' }, `${label} not_found`);
  assert.deepEqual({ ...thrown(() => run(new Error('room_not_found'))), text: '' }, { message: 'internal', code: 13, text: '' }, `${label} room_not_found is not not_found`);
  // A deliberate refusal leaves as it is, even when its message is a hub code.
  assert.deepEqual({ ...thrown(() => run({ message: 'bad_json', code: 3 })), text: '' }, { message: 'bad_json', code: 3, text: '' }, label);
  assert.deepEqual({ ...thrown(() => run({ message: 'groups_closed', code: 7 })), text: '' }, { message: 'groups_closed', code: 7, text: '' }, label);
}
assert.equal(HubRpc.mapError(new Error('not_found')), 'not_found');
assert.equal(HubRpc.mapError(new Error('pq: not_found')), 'not_found');
assert.equal(HubRpc.mapError(new Error('room_not_found')), null);
assert.equal(HubRpc.mapError(new Error('match_not_found')), null);
assert.equal(HubRpc.mapError(new Error('not_founded')), null);

// sproto.dev_replay is development only. Off, it answers like a missing RPC, as pb.bench does.
const off = thrown(() => mod.call('sproto.dev_replay', hub, {}));
assert.deepEqual({ message: off.message, code: off.code }, { message: 'not_found', code: 5 });
assert.equal(off.text, 'not_found');
const devEnv = { SPROTO_DEV_RPCS: '1' };
const anon = thrown(() => mod.call('sproto.dev_replay', { env: devEnv }, {}));
assert.deepEqual({ message: anon.message, code: anon.code }, { message: 'unauthenticated', code: 16 });
for (const body of ['not json', '{"inputs":', '']) {
  const bad = thrown(() => mod.call('sproto.dev_replay', { ...hub, env: devEnv }, body));
  assert.deepEqual({ message: bad.message, code: bad.code }, { message: 'bad_json', code: 3 }, `dev_replay ${JSON.stringify(body)}`);
}
// On, with a user and a log, it still replays.
const replayed = mod.call<{ result?: { ok?: boolean }; sim?: string }>('sproto.dev_replay', { ...hub, env: devEnv }, {});
assert.equal(typeof replayed.result?.ok, 'boolean');
assert.equal(typeof replayed.sim, 'string');

// Sproto Duel's room RPCs are left as main has them: outside the guard, a JS Error with the code as
// its message. The Duel client reads that code (`err.code ?? err.message`), so changing what they
// throw is a client change for its own PR.
function roomError(name: string, ctx: Parameters<typeof mod.call>[1], body: unknown): unknown {
  try {
    mod.call(name, ctx, body);
  } catch (e) {
    return e;
  }
  return assert.fail(`${name} did not throw`);
}
for (const [name, ctx, body, code] of [
  ['sproto.room_create', hub, { v: 'x' }, 'wrong_scope'],
  ['sproto.room_join', hub, { code: 'ABC234' }, 'wrong_scope'],
  ['sproto.room_create', duel, { v: 'x' }, 'version_mismatch'],
  ['sproto.room_join', duel, { code: 'ABC234', v: 'x' }, 'room_not_found'],
] as const) {
  const e = roomError(name, ctx, body);
  assert.equal(Object.prototype.toString.call(e), '[object Error]', `${name} still throws a JS Error`);
  assert.equal((e as Error).message, code, `${name} ${code}`);
}

console.log('rpc guard errors ok');
