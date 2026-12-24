// Friends, status and parties without a database: who may call which RPC, in which order the checks come,
// and that Nakama's own friend, status and party calls are closed (docs/contracts/social-travel.md §4, §9).
// The behaviour itself is tested on Postgres: server/test/pg/social.test.ts, party.test.ts, party_rpc.test.ts.
import assert from 'node:assert/strict';
import { loadModule, plain, type LoadedModule } from './harness';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const SID = '33333333-3333-4333-8333-333333333333';
const HUB = { userId: A, vars: { scope: 'hub' } };
const GAME = { userId: A, vars: { scope: 'game', game: 'nobu', sid: SID, ranked: '0' } };
type Answer = { error?: string; message?: string };

/** Which session each RPC accepts. */
const FRIENDS = { 'friends.list': 'any', 'friends.add': 'any', 'friends.remove': 'any', 'friends.block': 'any', 'friends.unblock': 'hub', 'social.beat': 'any', 'social.prefs': 'any', 'social.report': 'any' } as const;
const PARTY = { 'party.get': 'any', 'party.invite': 'hub', 'party.respond': 'any', 'party.join': 'hub', 'party.leave': 'any', 'party.set': 'hub', 'party.travel': 'hub', 'party.stay': 'any', 'party.arrival': 'game', 'party.arrived': 'game' } as const;
const RPCS = Object.entries({ ...FRIENDS, ...PARTY });

function load(on: string[], open = true): LoadedModule {
  const mod = loadModule();
  mod.nk.onSql('FROM game.server_flags', (args) => (on.includes(String(args[0])) ? [{ result: JSON.stringify({ state: 'on' }) }] : []));
  mod.nk.onSql(/FROM game\.game_session WHERE session_id = .* AND state = 'open'/, () => (open ? [{ open: 1 }] : []));
  return mod;
}
const BOTH = ['social_friends', 'social_party'];

// Both features are off: every RPC says so, and nobody learns more.
{
  const mod = load([]);
  for (const [rpc] of RPCS) {
    assert.equal(mod.call<Answer>(rpc, HUB, {}).error, 'unsupported', rpc);
    assert.equal(mod.call<Answer>(rpc, GAME, {}).error, 'unsupported', rpc);
  }
}

// Friends work without parties. Parties need the heartbeat of the friends, so without it they are off as well.
{
  const friends = load(['social_friends']);
  for (const rpc of Object.keys(PARTY)) assert.equal(friends.call<Answer>(rpc, HUB, {}).error, 'unsupported', rpc);
  assert.notEqual(friends.call<Answer>('friends.list', HUB, {}).error, 'unsupported');
  const party = load(['social_party']);
  for (const [rpc] of RPCS) assert.equal(party.call<Answer>(rpc, HUB, {}).error, 'unsupported', rpc);
  const both = load(BOTH);
  assert.notEqual(both.call<Answer>('party.leave', HUB, {}).error, 'unsupported');
  const listed = (mod: LoadedModule) => (mod.global.HubFeatures as { list(...args: unknown[]): string[] }).list(mod.nk, A, mod.logger).filter((name) => /^(?:friends|party)\./.test(name));
  assert.deepEqual([friends, party, both].map((mod) => [...listed(mod)].sort()), [['friends.v1'], [], ['friends.v1', 'party.v1']]);
}

// A switch that cannot be read is not one that is off: a page would believe that and stop its heartbeat.
{
  for (const away of BOTH) {
    const mod = load(BOTH);
    mod.nk.onSql('FROM game.server_flags', (args) => {
      if (args[0] === away) throw new Error('the database is away');
      return [{ result: JSON.stringify({ state: 'on' }) }];
    });
    let seat: () => Record<string, unknown>[] = () => [{ seat: 1 }];
    mod.nk.onSql('FROM game.party_seat', () => seat());
    for (const [rpc, scope] of RPCS) {
      if (away === 'social_party' && rpc in FRIENDS && rpc !== 'social.beat') continue;
      const answer = mod.call<Answer>(rpc, scope === 'game' ? GAME : HUB, {});
      // Whoever came with a party reads that there is a seat: a page whose list has no parties would give up otherwise.
      assert.equal(answer.error, rpc === 'party.arrival' ? 'room_failed' : 'rpc_failed', `${rpc} without ${away}`);
    }
    // Whoever came to a game without a party does not wait for the switch. Unless nobody can tell.
    seat = () => [];
    assert.deepEqual(plain(mod.call('party.arrival', GAME, {})), { arrival: null });
    seat = () => { throw new Error('the database is away'); };
    assert.equal(mod.call<Answer>('party.arrival', GAME, {}).error, 'rpc_failed');
  }
}

// No login, the wrong kind of session, and a session that is closed.
{
  const mod = load(BOTH);
  const closed = load(BOTH, false);
  for (const [rpc, scope] of RPCS) {
    assert.equal(mod.call<Answer>(rpc, {}, {}).error, 'unauthorized', rpc);
    assert.equal(mod.call<Answer>(rpc, { userId: A, vars: { scope: 'admin' } }, {}).error, 'wrong_scope', rpc);
    if (scope === 'hub') assert.equal(mod.call<Answer>(rpc, GAME, {}).error, 'wrong_scope', rpc);
    else assert.equal(closed.call<Answer>(rpc, GAME, {}).error, 'session_closed', rpc);
    if (scope === 'game') assert.equal(mod.call<Answer>(rpc, HUB, {}).error, 'wrong_scope', rpc);
  }
  // A closed page leaves no trace of itself.
  assert.deepEqual([...closed.nk.localcache.keys()].filter((key) => /^soc:[ghb]:/.test(key)), []);
  // The entry that says "open" only confirms: with another session's id in it, the database is asked.
  mod.nk.localcache.set(`soc:open:${A}`, B);
  assert.equal(mod.call<Answer>('social.prefs', GAME, {}).error, undefined);
}

// A body that is no object, or is too large.
{
  const mod = load(BOTH);
  for (const [rpc, scope] of RPCS) {
    const as = scope === 'game' ? GAME : HUB;
    for (const body of ['[]', '"x"', '7', '{', JSON.stringify({ text: 'x'.repeat(4096) })]) assert.equal(mod.call<Answer>(rpc, as, body).error, 'bad_json', `${rpc} ${body.slice(0, 12)}`);
  }
}

// Each RPC has its own limit, and a refusal for another reason does not count.
{
  const mod = load(BOTH);
  const limits: Record<string, number> = {
    'friends.list': 12, 'friends.add': 30, 'friends.remove': 300, 'friends.block': 30, 'friends.unblock': 30, 'social.beat': 6, 'social.prefs': 30, 'social.report': 30,
    'party.get': 30, 'party.invite': 30, 'party.respond': 20, 'party.join': 10, 'party.leave': 20, 'party.set': 30, 'party.travel': 30, 'party.stay': 20, 'party.arrival': 40, 'party.arrived': 20,
  };
  assert.deepEqual(Object.keys(limits).sort(), RPCS.map(([rpc]) => rpc).sort());
  const answer = (rpc: string, as: typeof HUB): string | undefined => {
    try {
      return mod.call<Answer>(rpc, as, {}).error;
    } catch {
      return 'no database here';
    }
  };
  for (const [rpc, scope] of RPCS) {
    const as = scope === 'game' ? GAME : HUB;
    assert.equal(mod.call<Answer>(rpc, as, '[]').error, 'bad_json');
    for (let n = 1; n <= limits[rpc]!; n += 1) assert.notEqual(answer(rpc, as), 'rate_limited', `${rpc} call ${n}`);
    assert.equal(answer(rpc, as), 'rate_limited', rpc);
  }
}

// Nakama's own calls would go around blocks and limits. ListFriendsOfFriends is closed in Lua, and only the
// live stack shows that Nakama calls the hooks (server/test/rt/party.test.ts).
{
  const mod = load(BOTH);
  const refused = (error: unknown): boolean => {
    assert.deepEqual({ ...(error as object) }, { message: 'social_rpc_only', code: 7 });
    return true;
  };
  for (const call of ['AddFriends', 'BlockFriends', 'DeleteFriends', 'ListFriends', 'ImportFacebookFriends', 'ImportSteamFriends', 'GetUsers', 'GetAccount']) {
    for (const as of [HUB, GAME]) assert.throws(() => mod.before(`registerBefore${call}`, as, {}), refused, call);
  }
  for (const message of ['StatusFollow', 'StatusUpdate', 'PartyCreate', 'PartyJoin']) {
    for (const as of [HUB, GAME]) assert.throws(() => mod.rtBefore(message, as, {}), refused, message);
  }
}

// Direct chat is closed for everyone, friends too, and in every session.
{
  const mod = load(BOTH);
  for (const as of [HUB, GAME, { userId: A }]) {
    for (const target of [B, A, 'x']) assert.throws(() => mod.rtBefore('ChannelJoin', as, { channelJoin: { type: 2, target } }), /not_allowed/);
  }
}

console.log('social access ok');
