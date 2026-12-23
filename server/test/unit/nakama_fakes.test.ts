// The harness's stand-ins for Nakama 3.41 calls act like the server's own code
// (server/runtime_javascript_nakama.go and core_friend.go at v3.41.0). A fake that is kinder than
// the server lets a call pass here that throws in production.
import assert from 'node:assert/strict';
import { loadModule, plain, type LoadedModule } from './harness';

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
const jwt = (claims: unknown) => ['{"alg":"HS256"}', JSON.stringify(claims), 'signature'].map((part) => Buffer.from(part, 'utf8').toString('base64url')).join('.');
const nkOf = (mod: LoadedModule) => mod.nk as unknown as Record<string, Fn>;
const state = (mod: LoadedModule, from: string, to: string) => mod.nk.friends.get(from)?.friends.find((f) => f.user.userId === to)?.state;
const codes = (mod: LoadedModule, user: string) => mod.nk.notifications.filter((n) => n.userId === user).map((n) => n.code);

// ---- login and socket calls
{
  const mod = load();
  const nk = nkOf(mod);
  const own = jwt({ uid: A });
  nk.sessionLogout!(A);
  nk.sessionLogout!(A, own, own);
  assert.deepEqual(mod.nk.logouts, [{ userId: A, token: '', refreshToken: '' }, { userId: A, token: own, refreshToken: own }]);
  // Nakama reads the token: junk and somebody else's are both refused, and nobody is logged out.
  assert.throws(() => nk.sessionLogout!(A, 'junk'), /session token invalid/);
  assert.throws(() => nk.sessionLogout!(A, jwt({ uid: B })), /session token invalid/);
  assert.throws(() => nk.sessionLogout!(A, own, 'junk'), /refresh token invalid/);
  assert.equal(mod.nk.logouts.length, 2);
  assert.throws(() => nk.sessionLogout!('nobody'), /valid user id/);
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
  assert.throws(() => nk.streamUserList!(undefined), /stream object/);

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

console.log('nakama_fakes: ok');
