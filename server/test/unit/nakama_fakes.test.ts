// The harness's stand-ins for Nakama 3.41 calls act like the server's own code
// (server/runtime_javascript_nakama.go and core_friend.go at v3.41.0). A fake that is kinder than
// the server lets a call pass here that throws in production.
import assert from 'node:assert/strict';
import { loadModule, plain, signToken, type LoadedModule } from './harness';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const S1 = '33333333-3333-4333-8333-333333333333';
const S2 = '44444444-4444-4444-8444-444444444444';

type Fn = (...args: unknown[]) => unknown;
/** A module whose two players have accounts. */
const load = () => {
  const mod = loadModule({ noInit: true });
  for (const [userId, username] of [[A, 'ann'], [B, 'bob']] as const) mod.nk.accounts.set(userId, { user: { userId, username } });
  return mod;
};
const nkOf = (mod: LoadedModule) => mod.nk as unknown as Record<string, Fn>;
const state = (mod: LoadedModule, from: string, to: string) => mod.nk.friends.get(from)?.friends.find((f) => f.user.userId === to)?.state;
const codes = (mod: LoadedModule, user: string) => mod.nk.notifications.filter((n) => n.userId === user).map((n) => n.code);

// ---- login and socket calls
{
  const mod = load();
  const nk = nkOf(mod);
  const exp = Math.floor(Date.now() / 1000) + 600;
  const access = signToken('session', { uid: A, exp });
  const refresh = signToken('refresh', { uid: A, exp });
  nk.sessionLogout!(A);
  nk.sessionLogout!(A, access, refresh);
  nk.sessionLogout!(A, '', refresh);
  nk.sessionLogout!(A.toUpperCase(), access);
  assert.deepEqual(mod.nk.logouts.map((l) => [l.userId, l.token, l.refreshToken]), [[A, '', ''], [A, access, refresh], [A, '', refresh], [A, access, '']]);
  // Nakama reads a token it is given. When it refuses one, nobody is logged out.
  const bad: [string, (kind: 'session' | 'refresh') => string][] = [
    ['junk', () => 'junk'],
    ["somebody else's", (kind) => signToken(kind, { uid: B, exp })],
    ['the other kind', (kind) => (kind === 'session' ? refresh : access)],
    ['run out', (kind) => signToken(kind, { uid: A, exp: exp - 601 })],
    ['without exp', (kind) => signToken(kind, { uid: A })],
    ['exp as text', (kind) => signToken(kind, { uid: A, exp: String(exp) as unknown as number })],
    ['without the signature', (kind) => signToken(kind, { uid: A, exp }).replace(/\.[^.]*$/, '')],
  ];
  for (const [what, token] of bad) {
    assert.throws(() => nk.sessionLogout!(A, token('session')), /^Error: failed to logout: session token invalid$/, what);
    assert.throws(() => nk.sessionLogout!(A, access, token('refresh')), /^Error: failed to logout: refresh token invalid$/, what);
  }
  assert.throws(() => nk.sessionLogout!(A, 'junk', 'junk'), /session token invalid/, 'the access token is read first');
  assert.throws(() => nk.sessionLogout!(A, 'junk', 5), /refresh token to be a string/, 'and the types before either');
  assert.equal(mod.nk.logouts.length, 4);
  assert.throws(() => nk.sessionLogout!('nobody'), /valid user id/);
  assert.throws(() => nk.sessionLogout!(''), /expects a user id/);
  assert.throws(() => nk.sessionLogout!(A, null), /token to be a string/, 'null is not undefined there');

  // The server tracks a socket in its owner's own stream as hidden (socket_ws.go).
  mod.nk.connect(A, S1);
  mod.nk.connect(A, S2, { hidden: false });
  const stream = { mode: 0, subject: A };
  const seen = nk.streamUserList!(stream) as { userId: string; sessionId: string; nodeId: string; hidden: boolean }[];
  assert.deepEqual(seen.map((p) => [p.userId, p.sessionId, p.nodeId, p.hidden]), [[A, S1, 'nakama', true], [A, S2, 'nakama', false]]);
  const ids = (...flags: boolean[]) => (nk.streamUserList!(stream, ...flags) as { sessionId: string }[]).map((p) => p.sessionId);
  assert.deepEqual(ids(false), [S2], 'includeHidden false: a real socket is not in the list');
  assert.deepEqual(ids(true, false), [S1]);
  assert.equal(nk.streamCount!(stream), 2);
  assert.equal(nk.streamCount!({ mode: 0, subject: B }), 0);
  assert.equal(nk.streamCount!({ mode: 1, subject: A }), 0, 'the mode is part of the stream');
  assert.throws(() => nk.streamCount!({ mode: 0, subject: 'nobody' }), /valid identifier/);
  assert.equal(nk.streamCount!({ mode: 0, subject: A.toUpperCase() }), 2);
  assert.throws(() => nk.streamUserList!(undefined), /expects stream object/);
  for (const what of [null, [], 'text']) assert.throws(() => nk.streamCount!(what), /expects a stream object/);
  // A key that is there counts, whatever its value. Only one that is left out is no part of the stream.
  assert.equal(nk.streamCount!({}), 0);
  for (const value of [undefined, null, 5]) {
    assert.throws(() => nk.streamCount!({ mode: 0, subject: value }), /stream subject must be a string/);
    assert.throws(() => nk.streamCount!({ mode: 0, subject: A, subcontext: value }), /stream subcontext must be a string/);
    assert.throws(() => nk.streamCount!({ mode: 0, subject: A, label: value }), /stream label must be a string/);
  }
  for (const value of [undefined, null, '0', 1.5]) assert.throws(() => nk.streamUserList!({ mode: value, subject: A }), /stream mode must be a number/);
  assert.throws(() => nk.streamCount!({ mode: '0', subject: 5, subcontext: 5, label: 5 }), /mode/, 'in this order');
  assert.throws(() => nk.streamCount!({ subject: 5, subcontext: 5, label: 5 }), /subject/);
  assert.throws(() => nk.streamCount!({ subcontext: 5, label: 5 }), /subcontext/);
  for (const flags of [[null], [1], [true, null]]) assert.throws(() => nk.streamUserList!({ mode: '0' }, ...flags), /expects boolean/, 'the flags are read before the stream');

  nk.sessionDisconnect!(S1);
  assert.equal(nk.streamCount!(stream), 1);
  nk.sessionDisconnect!(S1);
  assert.deepEqual(mod.nk.disconnects.map((d) => d.sessionId), [S1, S1], 'a socket that is gone is no error');
  assert.throws(() => nk.sessionDisconnect!('nope'), /valid session id/);
  assert.throws(() => nk.sessionDisconnect!(S2, 9), /0-4/);
}

// ---- bytes and text
{
  const mod = load();
  const nk = nkOf(mod);
  for (const text of ['', 'a', 'ab', 'abc', 'abcd', '{"uid":"x","é":"🙂"}', '???>>>']) {
    const raw = Buffer.from(text, 'utf8').toString('base64url');
    assert.equal(nk.binaryToString!(nk.base64UrlDecode!(raw, false)), text);
    if (raw.length % 4) assert.throws(() => nk.base64UrlDecode!(raw), /decode string/, 'padding is expected by default');
    else assert.equal(nk.binaryToString!(nk.base64UrlDecode!(raw)), text);
  }
  assert.throws(() => nk.base64UrlDecode!('a+b/', false), /decode string/);
  assert.throws(() => nk.base64UrlDecode!('a', false), /decode string/);
  assert.throws(() => nk.binaryToString!('text'), /ArrayBuffer/);
  assert.throws(() => nk.binaryToString!(new Uint8Array([0xff, 0xfe]).buffer), /UTF-8/);

  const bytes = nk.secureRandomBytes!(32) as ArrayBuffer;
  assert.equal(bytes.byteLength, 32);
  assert.match(nk.base16Encode!(bytes) as string, /^[0-9a-f]{64}$/);
  assert.notEqual(nk.base16Encode!(bytes), nk.base16Encode!(nk.secureRandomBytes!(32)));
  assert.equal(nk.base16Encode!('hi'), '6869');
  for (const count of [0, 1001]) assert.throws(() => nk.secureRandomBytes!(count), /1-1000/);
  assert.throws(() => nk.base16Encode!(null), /string or ArrayBuffer/);
}

// ---- friends: ask, accept, remove
{
  const mod = load();
  const nk = nkOf(mod);
  nk.friendsAdd!(A, 'ann', [B], [], {});
  assert.deepEqual([state(mod, A, B), state(mod, B, A)], [1, 2]);
  assert.deepEqual(codes(mod, B), [-2]);
  nk.friendsAdd!(A, 'ann', [B], [], {});
  assert.deepEqual(codes(mod, B), [-2], 'asking again does nothing');
  nk.friendsAdd!(B, 'bob', [A], [], {});
  assert.deepEqual([state(mod, A, B), state(mod, B, A)], [0, 0]);
  assert.deepEqual(codes(mod, A), [-3]);
  assert.deepEqual(plain((nk.friendsList!(A, 100, 0) as { friends: unknown[] }).friends).length, 1);
  nk.friendsDelete!(A, 'ann', [B]);
  assert.deepEqual([state(mod, A, B), state(mod, B, A)], [undefined, undefined]);
  assert.deepEqual(codes(mod, B), [-2, -9]);
  nk.friendsDelete!(A, 'ann', [B]);
  assert.deepEqual(codes(mod, B), [-2, -9], 'nothing to remove, nothing to tell');
  assert.deepEqual(mod.nk.friendCalls.map((c) => c.call), ['add', 'add', 'add', 'delete', 'delete']);
  assert.equal(mod.nk.friendCalls[0]!.username, 'ann');
}

// ---- friends: the list
{
  const mod = load();
  const nk = nkOf(mod);
  const id = (n: number) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`;
  for (let n = 1; n <= 8; n += 1) mod.nk.accounts.set(id(n), { user: { userId: id(n), username: `f${n}` } });
  const ask = (n: number) => nk.friendsAdd!(A, 'ann', [id(n)], [], {});
  const answer = (n: number) => nk.friendsAdd!(id(n), `f${n}`, [A], [], {});
  const block = (n: number) => nk.friendsBlock!(A, 'ann', [id(n)]);
  ask(1); answer(1); ask(2); ask(6); ask(3); ask(7); answer(7); answer(6); answer(4); block(5); ask(8); block(3);
  type List = { friends: { user: { username: string }; state: number }[]; cursor?: string };
  const list = (...args: unknown[]) => nk.friendsList!(...args) as List;
  const names = (found: List) => found.friends.map((f) => `${f.state}${f.user.username}`).join(' ');

  // By state, then by when the row was made: 6 was asked before 7 and accepted after it, 3 was asked before 5 was blocked.
  const all = '0f1 0f6 0f7 1f2 1f8 2f4 3f3 3f5';
  for (const args of [[], [undefined, undefined, undefined], [null, null, null], [1000], [8, -1, '']]) assert.equal(names(list(A, ...args)), all);
  assert.equal(names(list(A.toUpperCase())), all);
  assert.deepEqual([0, 1, 2, 3].map((s) => names(list(A, 100, s))), ['0f1 0f6 0f7', '1f2 1f8', '2f4', '3f3 3f5']);
  assert.deepEqual(plain(list(B)), { friends: [] });
  assert.deepEqual(plain(list('99999999-9999-4999-8999-999999999999')), { friends: [] }, 'an account that does not exist has an empty list');

  // Pages. The cursor names the next row, so it is there only when one follows.
  const first = list(A, 3);
  assert.equal(names(first), '0f1 0f6 0f7');
  assert.equal(names(list(A, 3, undefined, first.cursor)), '1f2 1f8 2f4');
  assert.equal(names(list(A, 100, null, first.cursor)), '1f2 1f8 2f4 3f3 3f5');
  assert.equal('cursor' in list(A, 8), false);
  assert.equal(typeof list(A, 7).cursor, 'string');
  const inState = list(A, 1, 0);
  assert.equal(names(list(A, 1, 0, inState.cursor)), '0f6');
  assert.equal(names(list(A, 100, -1, inState.cursor)), '0f6 0f7 1f2 1f8 2f4 3f3 3f5');
  assert.throws(() => list(A, 1, 3, inState.cursor), /friend cursor invalid/, 'a cursor of another state');
  assert.throws(() => list(A, 3, 0, first.cursor), /friend cursor invalid/);
  assert.throws(() => list(A, 100, undefined, 'junk'), /^Error: error while trying to list friends for a user: friend cursor invalid$/);
  nk.friendsDelete!(A, 'ann', [id(6)]);
  assert.equal(names(list(A, 100, 0, inState.cursor)), '0f7', 'the row it names may be gone');
  nk.friendsDelete!(A, 'ann', [id(2)]);
  ask(2);
  assert.equal(names(list(A, 100, 1)), '1f8 1f2', 'asked anew is a new row');

  // What the server refuses, in its order: user, limit, state, cursor.
  for (const user of [undefined, null, 5]) assert.throws(() => list(user), /expects string/);
  assert.throws(() => list(''), /expects a user ID string/);
  assert.throws(() => list('ann', 0, 9, 5), /user ID to be a valid identifier/);
  for (const limit of [0, -1, 1001]) assert.throws(() => list(A, limit, 9, 5), /limit to be 1-1000/);
  for (const limit of [1.5, '5', true]) assert.throws(() => list(A, limit), /expects number/);
  for (const other of [-2, 4]) assert.throws(() => list(A, 100, other, 5), /state to be 0-3/);
  for (const other of [1.5, '0']) assert.throws(() => list(A, 100, other), /expects number/);
  assert.throws(() => list(A, 100, 0, 5), /expects string/);
}

// ---- friends: blocks
{
  const mod = load();
  const nk = nkOf(mod);
  nk.friendsAdd!(A, 'ann', [B], [], {});
  nk.friendsBlock!(B, 'bob', [A]);
  assert.deepEqual([state(mod, A, B), state(mod, B, A)], [undefined, 3], 'the other row goes');
  assert.deepEqual(codes(mod, A), [], 'and nobody is told');
  nk.friendsAdd!(A, 'ann', [B], [], {});
  assert.deepEqual([state(mod, A, B), state(mod, B, A)], [undefined, 3], 'a request to someone who blocked you does nothing');
  nk.friendsAdd!(B, 'bob', [A], [], {});
  assert.equal(state(mod, B, A), 3, 'nor does a request to someone you blocked');
  nk.friendsDelete!(A, 'ann', [B]);
  assert.equal(state(mod, B, A), 3, 'the blocked person cannot take the block away');
  nk.friendsBlock!(A, 'ann', [B]);
  assert.deepEqual([state(mod, A, B), state(mod, B, A)], [3, 3], 'both may block');
  nk.friendsDelete!(B, 'bob', [A]);
  assert.deepEqual([state(mod, A, B), state(mod, B, A)], [3, undefined], 'deleting your own block unblocks');
  assert.deepEqual(codes(mod, A), []);
}

// ---- friends: accounts that do not exist
{
  const mod = load();
  const nk = nkOf(mod);
  const gone = '99999999-9999-4999-8999-999999999999';
  nk.friendsAdd!(A, 'ann', [gone], [], {});
  nk.friendsBlock!(A, 'ann', [gone]);
  assert.deepEqual([state(mod, A, gone), state(mod, gone, A)], [undefined, undefined], 'no row, and no error either');
  assert.deepEqual(codes(mod, gone), []);
  nk.friendsAdd!(A, 'ann', [], ['bob', 'nobody'], {});
  assert.equal(state(mod, A, B), 1, 'an unknown name is skipped beside a known one');
  for (const call of ['friendsAdd', 'friendsDelete', 'friendsBlock']) assert.throws(() => nk[call]!(A, 'ann', [], ['nobody'], {}), /no valid ID/, 'but not alone');
}

// ---- friends: what the server refuses
{
  const mod = load();
  const nk = nkOf(mod);
  assert.throws(() => nk.friendsAdd!(A, 'ann', [B], []), /metadata/, 'the fifth argument must be an object');
  assert.throws(() => nk.friendsAdd!(A, 'ann', [B], [], null), /metadata/);
  assert.throws(() => nk.friendsAdd!(A, 'ann', [B], [], []), /metadata/, 'an array is not an object there');
  assert.equal(state(mod, A, B), undefined);
  for (const call of ['friendsAdd', 'friendsDelete', 'friendsBlock']) {
    assert.throws(() => nk[call]!(A, '', [B], [], {}), /username/);
    assert.throws(() => nk[call]!(A, 'ann', [A], [], {}), /self/);
    assert.throws(() => nk[call]!(A, 'ann', ['bob'], [], {}), /invalid user id/);
    assert.throws(() => nk[call]!(A, 'ann', ['00000000-0000-0000-0000-000000000000'], [], {}), /invalid user id/);
    assert.throws(() => nk[call]!('ann', 'ann', [B], [], {}), /valid identifier/);
    assert.throws(() => nk[call]!(A, 'ann', [], [], {}), /no valid ID/);
  }
  // Without either list, removing and blocking do nothing, but asking is an error.
  nk.friendsDelete!(A, 'ann');
  nk.friendsBlock!(A, 'ann', null, null);
  assert.throws(() => nk.friendsAdd!(A, 'ann', undefined, undefined, {}), /no valid ID/);
  assert.deepEqual(mod.nk.friendCalls, []);
}

// ---- before-hooks of a request without a body: null comes in, and only a throw counts
{
  const mod = loadModule({ noInit: true });
  const got: unknown[][] = [];
  const hook = (...args: unknown[]) => {
    got.push(args);
    return { userId: B };
  };
  for (const id of ['registerBeforeGetAccount', 'registerBeforeDeleteAccount', 'registerBeforeGetUsers']) mod.initializer[id]!(hook);
  const run = (id: string) => mod.before(id, { userId: A }, { ids: [A] });
  for (const id of ['registerBeforeGetAccount', 'registerBeforeDeleteAccount']) assert.equal(run(id), undefined, `${id}: its answer is ignored`);
  assert.deepEqual(got.map((args) => [args.length, args[3]]), [[4, null], [4, null]]);
  assert.deepEqual(run('registerBeforeGetUsers'), { userId: B }, 'any other hook may change the request');
  assert.deepEqual(got[2]![3], { ids: [A] });
  mod.initializer.registerBeforeDeleteAccount!(() => {
    throw new Error('not now');
  });
  assert.throws(() => mod.before('registerBeforeDeleteAccount', { userId: A }), /not now/);
}

console.log('nakama_fakes: ok');
