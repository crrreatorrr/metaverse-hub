// SRV-017: the hub's guard re-threw every error it did not map, and parse() let JSON.parse's
// SyntaxError escape, so Nakama answered HTTP 500 with the JS error text and the stack of the
// original error. The dev replay gate threw JS Errors too.
//
// Nakama attaches the throw site's stackTrace to any value a module throws, a { message, code }
// object included. So a guarded RPC never throws now: a bad body is bad_json, a hub code or a
// { message, code } refusal is a JSON { error, message } answer, and anything else is logged in full
// and answered { error: "rpc_failed", message: "internal", status: 500 }, with no text or stack of
// the original error.
import assert from 'node:assert/strict';
import { loadModule } from './harness';

const USER = '11111111-1111-4111-8111-111111111111';
const SID = '33333333-3333-4333-8333-333333333333';
const mod = loadModule();
const nobu = { userId: USER, vars: { scope: 'game', game: 'nobu', sid: SID } };
const duel = { userId: USER, vars: { scope: 'game', game: 'sproto', sid: SID } };
const hub = { userId: USER, vars: { scope: 'hub' } };

const INTERNAL = { error: 'rpc_failed', message: 'internal', status: 500 };

/**
 * What a guarded RPC answered: it must return, never throw (a throw carries Nakama's stackTrace), and
 * the answer must hold no text of the original error.
 */
function answered(fn: () => unknown): Record<string, unknown> {
  let out: unknown;
  try {
    out = fn();
  } catch (e) {
    return assert.fail(`threw ${String(e)}: a throw reaches the client with Nakama's stackTrace`);
  }
  const wire = typeof out === 'string' ? out : JSON.stringify(out);
  assert.doesNotMatch(wire, /index\.js|stackTrace|SyntaxError|TypeError|connection refused|at \w+ \(/, 'no text of the original error');
  return (typeof out === 'string' ? JSON.parse(out) : out) as Record<string, unknown>;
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
assert.deepEqual(answered(() => mod.call('healthcheck', hub, {})), INTERNAL);
assert.ok(logged('connection refused at 10.0.0.5:5432'), 'the detail stays in the server log');
assert.ok(mod.logger.lines.some((l) => l.level === 'error' && /connection refused[\s\S]*\n\s+at /.test(l.message)), 'the log has the stack');

for (const [label, run] of [
  ['main guard', (e: unknown) => mainGuard(throwing(e), mod.ctx(hub), mod.logger, mod.nk, '')],
  ['HubRpc.guard', (e: unknown) => HubRpc.guard(throwing(e), mod.ctx(hub), mod.logger, mod.nk, '')],
  ['HubRpc.wrap', (e: unknown) => HubRpc.wrap(throwing(e))(mod.ctx(hub), mod.logger, mod.nk, '')],
] as const) {
  assert.deepEqual(answered(() => run(new TypeError("Cannot read properties of undefined (reading 'x')"))), INTERNAL, label);
  assert.deepEqual(answered(() => run(new SyntaxError('Unexpected end of JSON input'))), INTERNAL, `${label}: a SyntaxError that is not the body`);
  assert.deepEqual(answered(() => run('a thrown string')), INTERNAL, `${label}: a thrown string`);
  // A hub code is a JSON answer, exactly as before.
  assert.deepEqual(answered(() => run(new Error('ticket_used'))), { error: 'ticket_used', message: 'ticket_used' }, label);
  assert.deepEqual(answered(() => run(new Error('ERROR: rate_limited (SQLSTATE P0001)'))), { error: 'rate_limited', message: 'rate_limited' }, label);
  // not_found is a hub code, but only as a whole code.
  assert.deepEqual(answered(() => run(new Error('not_found'))), { error: 'not_found', message: 'not_found' }, `${label} not_found`);
  assert.deepEqual(answered(() => run(new Error('room_not_found'))), INTERNAL, `${label} room_not_found is not not_found`);
  // A { message, code } refusal is answered with its code, even when its message is a hub code.
  assert.deepEqual(answered(() => run({ message: 'bad_json', code: 3 })), { error: 'bad_json', message: 'bad_json' }, label);
  assert.deepEqual(answered(() => run({ message: 'groups_closed', code: 7 })), { error: 'groups_closed', message: 'groups_closed' }, label);
  // A refusal whose message is not a bare code is internal: its text stays in the log.
  assert.deepEqual(answered(() => run({ message: 'internal', code: 13 })), INTERNAL, `${label} an internal refusal`);
  assert.deepEqual(answered(() => run({ message: 'pq: connection refused', code: 13 })), INTERNAL, `${label} refusal with text`);
}
assert.equal(HubRpc.mapError(new Error('not_found')), 'not_found');
assert.equal(HubRpc.mapError(new Error('pq: not_found')), 'not_found');
assert.equal(HubRpc.mapError(new Error('room_not_found')), null);
assert.equal(HubRpc.mapError(new Error('match_not_found')), null);
assert.equal(HubRpc.mapError(new Error('not_founded')), null);

// sproto.dev_replay is development only. Off, it answers like a missing RPC, as pb.bench does.
assert.deepEqual(answered(() => mod.call('sproto.dev_replay', hub, {})), { error: 'not_found', message: 'not_found' });
const devEnv = { SPROTO_DEV_RPCS: '1' };
assert.deepEqual(answered(() => mod.call('sproto.dev_replay', { env: devEnv }, {})), { error: 'unauthenticated', message: 'unauthenticated' });
for (const body of ['not json', '{"inputs":', '']) {
  assert.deepEqual(answered(() => mod.call('sproto.dev_replay', { ...hub, env: devEnv }, body)), { error: 'bad_json', message: 'bad_json' }, `dev_replay ${JSON.stringify(body)}`);
}
// On, with a user and a log, it still replays.
const replayed = mod.call<{ result?: { ok?: boolean }; sim?: string }>('sproto.dev_replay', { ...hub, env: devEnv }, {});
assert.equal(typeof replayed.result?.ok, 'boolean');
assert.equal(typeof replayed.sim, 'string');

// Sproto Duel's room RPCs are left as main has them: outside the guard, a JS Error with the code as
// its message, so their answers still carry Nakama's stackTrace. The Duel client reads that code from
// the socket RPC's rejection (`err.code ?? err.message` in OnlineSession.ts), so answering with a body
// is a client change: it needs a sproto-duel release that reads both before the hub switches.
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
