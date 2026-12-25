// Blocks and friends of the hub in The People's Bitcoin's worlds (pb_social.ts; docs/games/pb-world.md, "Blocks of the
// hub" and "Friends of the hub").
// Two worlds, the real bundle, and a small stand-in for user_edge. The SQL itself runs in test/pg/pb_social.test.ts.
import assert from 'node:assert/strict';
import { loadModule, plain, presence, type Presence } from '../unit/harness';

const GAME = 'peoples-bitcoin';
const OP = { HELLO: 1, CHAT: 3, TRADE: 4, SOCIAL: 5, CHAT_OUT: 104, SOCIAL_OUT: 106, KICK: 107 };
const HOUR = 3_600_000;
const FULL = 'Your ignore list is full.';
const PLAZA = 'Unblock players in the plaza, under Friends.';
const FRIENDS_PLAZA = 'Remove friends in the plaza.';
const HERE_ONLY = (name: string) => `${name} could not be blocked in the hub. They are ignored in this game only.`;
const NO_FRIEND = (name: string) => `${name} is now blocked in every game, and no longer your friend.`;

interface Named { id: string; name: string }
interface Line { ch: string; text: string; from?: string; id?: string }
interface Lists { friends: { name: string; world: number | null }[]; ignores: string[] }

/** A hub with both worlds. `people` are accounts; everybody has the switch unless `off`. */
function hub(...people: string[]) {
  const mod = loadModule({ clock: 1_800_000_000_000, gojaState: true });
  const { nk } = mod;
  const sim = (mod.global.PbSim as { version: string }).version;
  const ids = new Map<string, string>();
  const names = new Map<string, string>();
  const add = (name: string) => {
    const id = `00000000-0000-4000-8000-${String(ids.size + 1).padStart(12, '0')}`;
    ids.set(name, id);
    names.set(id, name);
    nk.accounts.set(id, { user: { userId: id, username: name } });
    return id;
  };
  people.forEach(add);
  const id = (name: string) => ids.get(name)!;

  // ---- the database: user_edge is the friends map of the harness, and a part of it can be out of reach.
  const down = new Set<string>();
  const off = new Set<string>();
  const parties: string[][] = [];
  /** Who shows nobody where they are. */
  const quiet = new Set<string>();
  const edges = (of: string) => nk.friends.get(of)?.friends ?? [];
  const blockedBy = (of: string) => [...nk.friends].filter(([, rows]) => rows.friends.some((f) => f.user.userId === of && f.state === 3)).map(([by]) => by);
  const list = (value: unknown) => String(value).replace(/[{}]/g, '').split(',').filter(Boolean);
  const up = (part: string) => { if (down.has(part) || down.has('all')) throw new Error(`${part} is out of reach`); };
  nk.onSql(/^SELECT id::text AS id, username FROM users/, ([of]) => list(of).filter((one) => names.has(one)).map((one) => ({ id: one, username: names.get(one) })));
  nk.onSql('FROM game.server_flags', () => { up('switch'); return [{ result: JSON.stringify({ state: 'allowlist', allowlist: [...names.keys()].filter((one) => !off.has(one)) }) }]; });
  nk.onSql(/^SELECT destination_id::text AS id FROM user_edge WHERE source_id = \$1::uuid AND state = 0/, ([me]) => { up('blocks'); return edges(String(me)).filter((f) => f.state === 0).map((f) => ({ id: f.user.userId })); });
  nk.onSql(/json_agg.*FROM user_edge/s, ([of]) => {
    up('blocks');
    return list(of).map((me) => ({
      id: me,
      own: JSON.stringify(edges(me).filter((f) => f.state === 3).map((f) => ({ id: f.user.userId, name: names.get(f.user.userId) }))),
      others: JSON.stringify(blockedBy(me)),
      friends: JSON.stringify(edges(me).filter((f) => f.state === 0).reverse().map((f) => ({ id: f.user.userId, name: names.get(f.user.userId), quiet: quiet.has(f.user.userId) }))),
    }));
  });
  nk.onSql(/^SELECT u\.id::text AS id, COALESCE\(e\.state, -1\)/, ([me, of]) => {
    up('block');
    const n = edges(String(me)).filter((f) => f.state === 3).length;
    return list(of).filter((one) => names.has(one) && one !== me).map((one) => ({ id: one, state: edges(String(me)).find((f) => f.user.userId === one)?.state ?? -1, n }));
  });
  nk.onSql(/AS stays FROM users/, ([me, of], sql) => {
    up('copy');
    const states = /e\.state (?:=|IN) \(?([\d, ]+)/.exec(sql)![1]!.split(',').map(Number);
    return list(of).filter((one) => names.has(one) && one !== me).map((one) => ({
      id: one,
      stays: edges(String(me)).some((f) => f.user.userId === one && states.includes(f.state)) || parties.some((party) => party.includes(String(me)) && party.includes(one)),
    }));
  });
  nk.onSql('game.party_block(', () => { up('party'); return [{ result: '{}' }]; });
  (nk as unknown as { usersGetUsername(names: string[]): unknown }).usersGetUsername = (asked) => {
    const found = [...names].find(([, name]) => name.toLowerCase() === asked[0]!.toLowerCase());
    return found ? [{ userId: found[0], username: found[1] }] : [];
  };

  const vars = (who: string) => ({ vars: { scope: 'game', game: GAME, sid: `10000000-0000-4000-8000-${id(who).slice(-12)}` } });
  const worlds = () => mod.call<{ worlds: { matchId: string }[] }>('pb.worlds', { userId: id(people[0]!), vars: {} }).worlds;
  off.add(id(people[0]!));
  const drivers = worlds().slice(0, 2).map((w) => mod.driver(w.matchId));
  off.clear();
  nk.localcache.clear();
  const seats = new Map<string, { world: number; who: Presence }>();
  const world = (n: number) => drivers[n - 1]!;
  const viewOf = (who: string) => (world(seats.get(who)!.world).state as { host: { viewOf(id: string): { player: { social: { friends: Named[]; ignores: Named[] } } } } }).host.viewOf(id(who));
  const linesTo = (who: string) =>
    world(seats.get(who)!.world).dispatcher.sent<Line>(OP.CHAT_OUT).filter((b) => (b.to ?? []).some((p) => p.userId === id(who))).map((b) => b.body);
  const me = {
    mod, nk, id, add, down, off, parties, quiet, world, linesTo,
    open: (who: string) => mod.call<{ worlds: unknown[] }>('pb.worlds', { userId: id(who), ...vars(who) }),
    /** The page's way into a world: the list of worlds first, then the join and the greeting. */
    join(who: string, n = 1) {
      me.open(who);
      const p = presence(id(who), who, `s-${who}-${mod.clock!.now}`);
      const [verdict] = world(n).join([p], vars(who));
      assert.ok(verdict!.accept, `${who} gets in: ${verdict!.rejectMessage}`);
      seats.set(who, { world: n, who: p });
      world(n).loop([{ sender: p, opCode: OP.HELLO, data: { proto: 1, sim } }]);
      world(n).ticks(1);
    },
    /** The socket closes. The world keeps the character for ten seconds more. */
    drop(who: string) {
      const seat = seats.get(who)!;
      world(seat.world).leave([seat.who]);
    },
    /** Leaves, and stays away until the character is saved and gone. */
    leave(who: string) {
      me.drop(who);
      world(seats.get(who)!.world).ticks(60);
      assert.ok(!nk.storage.has(`pb_online/status/${id(who)}`), `${who} has left`);
    },
    /** One loop with these messages of one player. */
    send(who: string, ...messages: [number, object][]) {
      const seat = seats.get(who)!;
      drivers.forEach((d) => d.dispatcher.clear());
      world(seat.world).loop(messages.map(([opCode, data]) => ({ sender: seat.who, opCode, data })));
    },
    say: (who: string, data: object) => me.send(who, [OP.CHAT, data]),
    pm: (who: string, to: string, text: string) => me.say(who, { ch: 'pm', to, text }),
    trade: (who: string, to: string) => me.send(who, [OP.TRADE, { op: 'request', to: `p:${id(to)}` }]),
    ignore: (who: string, name: string) => me.send(who, [OP.SOCIAL, { op: 'addIgnore', name }]),
    unignore: (who: string, name: string) => me.send(who, [OP.SOCIAL, { op: 'delIgnore', name }]),
    befriend: (who: string, name: string) => me.send(who, [OP.SOCIAL, { op: 'addFriend', name }]),
    unfriend: (who: string, name: string) => me.send(who, [OP.SOCIAL, { op: 'delFriend', name }]),
    texts: (who: string) => linesTo(who).map((line) => `${line.ch}: ${line.text}`),
    /** Who has logged in or out, as the page was told since the last clear(). */
    logins: (who: string) => linesTo(who).map((line) => line.text).filter((text) => text.includes('has logged')),
    clear: () => drivers.forEach((d) => d.dispatcher.clear()),
    worldsOf: (who: string) => me.lists(who)!.friends.map((one) => one.world),
    /** The last list of friends a page got. */
    lists: (who: string) => plain(world(seats.get(who)!.world).dispatcher.sent<Lists>(OP.SOCIAL_OUT).filter((b) => (b.to ?? []).some((p) => p.userId === id(who))).at(-1)?.body),
    ignores: (who: string) => plain(viewOf(who).player.social.ignores.map((one) => one.name)),
    gameFriends: (who: string) => plain(viewOf(who).player.social.friends.map((one) => one.name)),
    social: (who: string) => viewOf(who).player.social,
    /** Whom this player has blocked in the hub. */
    blocks: (who: string) => edges(id(who)).filter((f) => f.state === 3).map((f) => names.get(f.user.userId)),
    row: (who: string) => plain(nk.storage.get(`pb_social/main/${id(who)}`)),
    /** The names in the row: who is ignored in this game only, and who is the hub's. */
    hereOnly: (who: string) => ((nk.storage.get(`pb_social/main/${id(who)}`)?.value.only ?? []) as string[]).map((one) => names.get(one)),
    theHubs: (who: string) => ((nk.storage.get(`pb_social/main/${id(who)}`)?.value.hub ?? []) as string[]).map((one) => names.get(one)),
    /** Who is on the list of friends because of the hub, as the row says. */
    hubFriends: (who: string) => ((nk.storage.get(`pb_social/main/${id(who)}`)?.value.friends ?? []) as string[]).map((one) => names.get(one)),
    friendsSaved: (who: string) => (nk.storage.get(`pb_character/main/${id(who)}`)!.value as { save: { player: { social: { friends: Named[] } } } }).save.player.social.friends.map((one) => one.name),
    ignoresSaved: (who: string) => (nk.storage.get(`pb_character/main/${id(who)}`)!.value as { save: { player: { social: { ignores: Named[] } } } }).save.player.social.ignores.map((one) => one.name),
    seat: (who: string) => seats.get(who)!.who,
    /** A saved character with these lists, as an earlier evening left it. */
    saved(who: string, lists: { ignores?: string[]; friends?: string[] }) {
      const key = `pb_character/main/${id(who)}`;
      if (!nk.storage.has(key)) {
        off.add(id(who));
        nk.localcache.clear();
        me.join(who, 2);
        me.leave(who);
        off.delete(id(who));
        nk.localcache.clear();
      }
      const social = (nk.storage.get(key)!.value as { save: { player: { social: Record<string, unknown> } } }).save.player.social;
      for (const [key2, value] of Object.entries(lists)) social[key2] = value.map((name) => ({ id: ids.get(name) ?? 'ffffffff-0000-4000-8000-000000000000', name }));
    },
    /** What the plaza does: the RPCs' own functions, with their marks. */
    plaza: {
      block: (who: string, other: string) => (mod.global.HubFriends as { blockFor(at: unknown, me: string, others: string[]): string[] }).blockFor({ nk, logger: mod.logger }, id(who), [id(other)]),
      unblock(who: string, other: string) {
        nk.friends.set(id(who), { friends: edges(id(who)).filter((f) => f.user.userId !== id(other)) });
        (mod.global.SocialPresence as { forget(nk: unknown, ids: string[]): void }).forget(nk, [id(who), id(other)]);
      },
      friends(a: string, b: string) {
        for (const [x, y] of [[a, b], [b, a]] as const) nk.friends.set(id(x), { friends: [...edges(id(x)), { user: { userId: id(y), username: y }, state: 0 }] });
        (mod.global.SocialPresence as { forget(nk: unknown, ids: string[]): void }).forget(nk, [id(a), id(b)]);
      },
      unfriend(a: string, b: string) {
        for (const [x, y] of [[a, b], [b, a]] as const) nk.friends.set(id(x), { friends: edges(id(x)).filter((f) => f.user.userId !== id(y)) });
        (mod.global.SocialPresence as { forget(nk: unknown, ids: string[]): void }).forget(nk, [id(a), id(b)]);
      },
    },
    /** Half a minute: every world has read the blocks again and sent the lists. */
    wait: (seconds = 31) => drivers.forEach((d) => d.ticks(seconds * 5)),
    errors: () => mod.logger.lines.filter((line) => line.level === 'error').map((line) => line.message),
  };
  return me;
}

const failed: string[] = [];
let cases = 0;
function test(name: string, run: () => void): void {
  cases += 1;
  try {
    run();
  } catch (e) {
    failed.push(name);
    console.error(`not ok: ${name}\n   ${String((e as Error).stack ?? e).split('\n').slice(0, 14).join('\n   ')}`);
  }
}

// ---------------------------------------------------------------- the way in

test('the bundle has what this file stands on', () => {
  const h = hub('Ann', 'Ben');
  h.join('Ann');
  const { host } = h.world(1).state as { host: { viewOf?: (id: string) => unknown } };
  assert.equal(typeof host.viewOf, 'function', 'viewOf is gone: pb_social.ts does nothing without it');
  assert.equal(host.viewOf!(h.id('Ben')) ?? null, null, 'nobody who is not in this world');
  const view = h.social('Ann');
  assert.deepEqual(plain([view.friends, view.ignores]), [[], []]);
  // It is the live list: what is written into it counts at once.
  h.join('Ben');
  view.ignores = [{ id: h.id('Ben'), name: 'Ben' }];
  h.say('Ben', { ch: 'public', text: 'hello there' });
  assert.deepEqual(h.texts('Ann'), []);
  h.send('Ann', [OP.SOCIAL, { op: 'filters', public: 'on', private: 'on', trade: 'on' }]);
  assert.deepEqual(h.lists('Ann')!.ignores, ['Ben']);
  assert.equal((h.mod.global.PbSim as { version: string }).version, '1ea462f9616c736e', 'the pinned bundle');
});

// ---------------------------------------------------------------- the copy

test('the ignores are copied once, before the first join', () => {
  const h = hub('Ann', 'Ben', 'Cat', 'Dan');
  h.saved('Ann', { ignores: ['Ben', 'Cat'] });
  assert.equal(h.row('Ann'), undefined);
  h.open('Ann');
  assert.deepEqual(h.blocks('Ann'), ['Ben', 'Cat']);
  const row = h.row('Ann')!;
  assert.deepEqual([row.value, row.permissionRead, row.permissionWrite], [{ only: [], hub: [h.id('Ben'), h.id('Cat')] }, 0, 0]);
  assert.equal(h.nk.friendCalls.filter((one) => one.call === 'block').length, 1, 'one call for both');
  // The people it names are told nothing.
  assert.deepEqual(h.nk.notifications.filter((one) => one.userId !== h.id('Ann')), []);
  h.join('Ann');
  assert.deepEqual(h.ignores('Ann'), ['Ben', 'Cat']);
});

test('nobody is copied twice', () => {
  const h = hub('Ann', 'Ben', 'Cat');
  h.saved('Ann', { ignores: ['Ben'] });
  h.open('Ann');
  h.plaza.unblock('Ann', 'Ben');
  const calls = h.nk.friendCalls.length;
  h.open('Ann');
  h.open('Ann');
  assert.deepEqual([h.nk.friendCalls.length, h.blocks('Ann')], [calls, []]);
  // Somebody new on the list, from a time when the game was alone, and still not the one from before.
  h.saved('Ann', { ignores: ['Ben', 'Cat'] });
  h.open('Ann');
  assert.deepEqual([h.blocks('Ann'), h.theHubs('Ann')], [['Cat'], ['Ben', 'Cat']]);
});

test('a copy that stops before the marker is made again', () => {
  const h = hub('Ann', 'Ben', 'Cat');
  h.saved('Ann', { ignores: ['Ben', 'Cat'] });
  const real = h.nk.storageWrite;
  h.nk.storageWrite = ((rows: { collection: string }[]) => {
    if (rows.some((one) => one.collection === 'pb_social')) throw new Error('the server stops here');
    return (real as (rows: unknown) => unknown)(rows);
  }) as unknown as typeof real;
  assert.equal(h.open('Ann').worlds.length, 2, 'the page still gets its worlds');
  assert.deepEqual([h.blocks('Ann'), h.row('Ann')], [['Ben', 'Cat'], undefined]);
  h.nk.storageWrite = real;
  h.open('Ann');
  assert.deepEqual([h.blocks('Ann'), h.hereOnly('Ann'), h.theHubs('Ann')], [['Ben', 'Cat'], [], ['Ben', 'Cat']]);
  // Also when it stops earlier: nobody is blocked, or the party could not be looked at.
  for (const part of ['copy', 'block', 'party']) {
    const other = hub('Ann', 'Ben');
    other.saved('Ann', { ignores: ['Ben'] });
    other.down.add(part);
    assert.equal(other.open('Ann').worlds.length, 2, part);
    assert.equal(other.row('Ann'), undefined, part);
    other.down.clear();
    other.open('Ann');
    assert.deepEqual([other.blocks('Ann'), other.hereOnly('Ann'), other.theHubs('Ann')], [['Ben'], [], ['Ben']], part);
  }
});

test('the copy leaves out the player, accounts that are gone, hub friends and the party', () => {
  const h = hub('Ann', 'Ben', 'Cat', 'Dan');
  h.plaza.friends('Ann', 'Cat');
  h.parties.push([h.id('Ann'), h.id('Dan')]);
  h.saved('Ann', { ignores: ['Ben', 'Ann', 'Gone', 'Cat', 'Dan'] });
  h.open('Ann');
  assert.deepEqual(h.blocks('Ann'), ['Ben']);
  assert.deepEqual(h.hereOnly('Ann'), ['Cat', 'Dan']);
  // They stay ignored in this game, also after another join.
  for (const round of [1, 2]) {
    h.join('Ann');
    assert.deepEqual(h.ignores('Ann'), ['Cat', 'Dan', 'Ben'], `join ${round}`);
    h.leave('Ann');
  }
});

test('a character without lists, and none at all', () => {
  const h = hub('Ann', 'Ben');
  h.open('Ann');
  const calls = h.nk.friendCalls.length;
  h.nk.storage.set(`pb_character/main/${h.id('Ben')}`, { value: { save: { player: {} } }, version: 'v', permissionRead: 0, permissionWrite: 0 });
  h.open('Ben');
  assert.deepEqual([h.row('Ann'), h.row('Ben'), h.nk.friendCalls.length], [undefined, undefined, calls]);
  assert.deepEqual(h.mod.logger.lines.filter((line) => line.message.includes('pb_social')), []);
});

test('the copy does not count towards the thirty an hour', () => {
  const crowd = Array.from({ length: 60 }, (_, n) => `Old ${n}`);
  const h = hub('Ann', 'Ben', ...crowd);
  h.saved('Ann', { ignores: crowd });
  h.join('Ann');
  assert.equal(h.blocks('Ann').length, 60);
  h.ignore('Ann', 'Ben');
  assert.deepEqual(h.texts('Ann'), []);
  assert.equal(h.blocks('Ann').length, 61);
});

test('who does not fit into the hub list stays ignored here', () => {
  const crowd = Array.from({ length: 499 }, (_, n) => `Full ${n}`);
  const h = hub('Ann', 'Ben', 'Cat', ...crowd);
  h.saved('Ann', { ignores: ['Ben', 'Cat'] });
  h.nk.friends.set(h.id('Ann'), { friends: crowd.map((name) => ({ user: { userId: h.id(name), username: name }, state: 3 })) });
  h.join('Ann');
  assert.equal(h.blocks('Ann').length, 500);
  assert.deepEqual(h.hereOnly('Ann'), ['Cat']);
  assert.equal(h.ignores('Ann').length, 501);
  assert.equal(h.ignores('Ann')[0], 'Cat', 'first, because a saved list is cut at a hundred when it is loaded');
});

// ---------------------------------------------------------------- the list

test('the list follows the hub: at the join, and within half a minute', () => {
  const h = hub('Ann', 'Ben', 'Cat');
  h.plaza.block('Ann', 'Ben');
  h.join('Ann');
  assert.deepEqual(h.ignores('Ann'), ['Ben']);
  h.plaza.block('Ann', 'Cat');
  h.wait();
  assert.deepEqual(h.ignores('Ann'), ['Ben', 'Cat']);
  assert.deepEqual(h.lists('Ann')!.ignores, ['Ben', 'Cat'], 'the page has it too');
  h.plaza.unblock('Ann', 'Ben');
  h.wait();
  assert.deepEqual(h.ignores('Ann'), ['Cat']);
});

test('one query for all players in the world, twice a minute', () => {
  const people = Array.from({ length: 12 }, (_, n) => `Player ${n}`);
  const h = hub(...people);
  for (const one of people) h.join(one);
  const reads = () => h.nk.sqlCalls.filter((call) => /json_agg.*FROM user_edge/s.test(call.sql));
  const before = reads().length;
  h.world(1).ticks(300);
  assert.equal(reads().length - before, 2);
  assert.equal(String(reads().at(-1)!.args[0]).split(',').length, 12);
});

test('whom a player unblocks in the plaza stays unblocked after a new join', () => {
  const h = hub('Ann', 'Ben', 'Cat');
  h.saved('Ann', { ignores: ['Ben', 'Cat'] });
  h.join('Ann');
  h.leave('Ann');
  h.plaza.unblock('Ann', 'Ben');
  h.join('Ann');
  assert.deepEqual([h.ignores('Ann'), h.blocks('Ann')], [['Cat'], ['Cat']]);
  h.leave('Ann');
  h.join('Ann');
  assert.deepEqual([h.ignores('Ann'), h.blocks('Ann')], [['Cat'], ['Cat']]);
});

test('nobody learns from the list who has blocked them', () => {
  const h = hub('Ann', 'Ben');
  h.plaza.block('Ben', 'Ann');
  h.join('Ann');
  h.wait();
  assert.deepEqual([h.ignores('Ann'), h.lists('Ann')!.ignores], [[], []]);
});

test('a failed read never empties the list', () => {
  const h = hub('Ann', 'Ben', 'Cat');
  h.saved('Ann', { ignores: ['Ben', 'Cat'] });
  h.open('Ann');
  h.down.add('blocks');
  h.join('Ann');
  assert.deepEqual(h.ignores('Ann'), ['Ben', 'Cat'], 'at the join');
  h.wait();
  assert.deepEqual(h.ignores('Ann'), ['Ben', 'Cat'], 'and later');
  h.down.clear();
  h.plaza.unblock('Ann', 'Ben');
  h.wait();
  assert.deepEqual(h.ignores('Ann'), ['Cat'], 'and it goes on when the database is back');
  h.down.add('all');
  h.wait();
  assert.deepEqual(h.ignores('Ann'), ['Cat'], 'also when nothing can be read');
  assert.deepEqual(h.errors(), []);
});

test('while the copy or the row is missing the hub only adds to the list', () => {
  const h = hub('Ann', 'Ben', 'Cat');
  h.saved('Ann', { ignores: ['Ben'] });
  h.plaza.block('Ann', 'Cat');
  h.down.add('copy');
  h.join('Ann');
  assert.deepEqual([h.hereOnly('Ann'), h.theHubs('Ann')], [[], ['Cat']], 'nobody has decided about Ben');
  assert.deepEqual(h.ignores('Ann'), ['Ben', 'Cat']);
  h.wait();
  assert.deepEqual(h.ignores('Ann'), ['Ben', 'Cat']);
  // The row of a player cannot be read: the same.
  const other = hub('Ann', 'Ben', 'Cat');
  other.saved('Ann', { ignores: ['Ben'] });
  other.open('Ann');
  other.plaza.unblock('Ann', 'Ben');
  const real = other.nk.storageRead;
  other.nk.storageRead = ((keys: { collection: string }[]) => {
    if (keys.some((one) => one.collection === 'pb_social')) throw new Error('storage is away');
    return (real as (keys: unknown) => unknown)(keys);
  }) as unknown as typeof real;
  other.join('Ann');
  assert.deepEqual(other.ignores('Ann'), ['Ben']);
  other.nk.storageRead = real;
  other.wait();
  assert.deepEqual(other.ignores('Ann'), [], 'the next read has it');
});

test('150 blocks count in a world, more than the game keeps itself', () => {
  const crowd = Array.from({ length: 150 }, (_, n) => `Block ${n}`);
  const h = hub('Ann', 'Ben', ...crowd);
  h.nk.friends.set(h.id('Ann'), { friends: crowd.map((name) => ({ user: { userId: h.id(name), username: name }, state: 3 })) });
  for (const who of ['Ann', 'Ben', 'Block 0', 'Block 149']) h.join(who);
  assert.equal(h.ignores('Ann').length, 150);
  for (const who of ['Block 0', 'Block 149']) {
    h.say(who, { ch: 'public', text: `heard by few, ${who}` });
    assert.deepEqual([h.texts('Ann').length, h.texts('Ben').length], [0, 1], who);
  }
  // One more from the game: the game's own limit of a hundred does not stop it.
  h.ignore('Ann', 'Ben');
  assert.deepEqual([h.texts('Ann'), h.blocks('Ann').length, h.ignores('Ann').length], [[], 151, 151]);
  h.ignore('Ann', 'Block 149');
  assert.deepEqual([h.texts('Ann'), h.ignores('Ann').length], [['system: Block 149 is already on your list.'], 151]);
  h.leave('Ann');
  h.join('Ann');
  assert.equal(h.ignores('Ann').length, 151, 'also after another join');
  // Logged out by the world, and back before Nakama says that the old socket has left.
  assert.equal(h.world(1).signal(JSON.stringify({ t: 'kick', uid: h.id('Ann') })), 'ok');
  h.world(1).ticks(3);
  h.join('Ann');
  assert.equal(h.ignores('Ann').length, 151, 'the saved list was cut at a hundred');
});

// ---------------------------------------------------------------- who hears whom

test('public chat is one way, as in the plaza', () => {
  const h = hub('Ann', 'Ben');
  h.plaza.block('Ann', 'Ben');
  h.join('Ann');
  h.join('Ben');
  h.say('Ben', { ch: 'public', text: 'from ben' });
  assert.deepEqual([h.texts('Ann'), h.texts('Ben')], [[], ['public: from ben']]);
  h.say('Ann', { ch: 'public', text: 'from ann' });
  assert.deepEqual([h.texts('Ann'), h.texts('Ben')], [['public: from ann'], ['public: from ann']]);
  h.say('Ben', { ch: 'quick', phrase: 'hi' });
  assert.equal(h.texts('Ann').length, 0);
  h.say('Ann', { ch: 'quick', phrase: 'hi' });
  assert.equal(h.texts('Ben').length, 1);
});

test('private messages reach nobody, whoever of the two blocked', () => {
  const h = hub('Ann', 'Ben', 'Cat');
  h.plaza.block('Ann', 'Ben');
  for (const who of ['Ann', 'Ben', 'Cat']) h.join(who);
  for (const [from, to] of [['Ann', 'Ben'], ['Ben', 'Ann']] as const) {
    h.pm(from, to, `typed by ${from}`);
    assert.deepEqual([h.texts(from), h.texts(to)], [[`system: ${to} is currently offline.`], []], from);
    h.say(from, { ch: 'quick', phrase: 'hi', pm: to });
    assert.deepEqual([h.texts(from), h.texts(to)], [[`system: ${to} is currently offline.`], []], `${from}, quick`);
  }
  // Between the others all goes on, and the lists are as they were.
  h.pm('Ben', 'Cat', 'hello cat');
  assert.deepEqual([h.texts('Cat'), h.texts('Ben')], [['pm_in: hello cat'], ['pm_out: hello cat']]);
  h.pm('Ann', 'Cat', 'me too');
  assert.deepEqual(h.texts('Cat'), ['pm_in: me too']);
  assert.deepEqual([h.ignores('Ann'), h.ignores('Ben'), h.ignores('Cat')], [['Ben'], [], []]);
});

test('a block stops the answer to an earlier message at once', () => {
  const h = hub('Ann', 'Ben');
  h.join('Ann');
  h.join('Ben');
  h.pm('Ann', 'Ben', 'first');
  assert.deepEqual(h.texts('Ben'), ['pm_in: first']);
  h.plaza.block('Ann', 'Ben');
  h.say('Ben', { ch: 'reply', text: 'second' });
  assert.deepEqual([h.texts('Ben'), h.texts('Ann')], [['system: Ann is currently offline.'], []]);
  h.say('Ann', { ch: 'reply', text: 'third' });
  assert.deepEqual([h.texts('Ann'), h.texts('Ben')], [['system: Ben is currently offline.'], []]);
  // Unblocked, the two can talk again within half a minute.
  h.plaza.unblock('Ann', 'Ben');
  h.wait();
  h.say('Ben', { ch: 'reply', text: 'fourth' });
  assert.deepEqual([h.texts('Ann'), h.texts('Ben')], [['pm_in: fourth'], ['pm_out: fourth']]);
});

test('private messages from another world, both ways', () => {
  const h = hub('Ann', 'Ben', 'Cat');
  h.plaza.block('Ann', 'Ben');
  h.join('Ann', 1);
  h.join('Ben', 2);
  h.join('Cat', 2);
  const far = (from: string, to: string, text: string) => {
    h.pm(from, to, text);
    const answer = h.texts(from);
    h.world(1).loop();
    h.world(2).loop();
    return [answer, h.texts(to)];
  };
  assert.deepEqual(far('Cat', 'Ann', 'one'), [['pm_out: one'], ['pm_in: one']]);
  assert.deepEqual(far('Ann', 'Ben', 'two'), [['system: Ben is currently offline.'], []]);
  assert.deepEqual(far('Ben', 'Ann', 'three'), [['system: Ann is currently offline.'], []]);
  // The very words for someone who is not there.
  h.leave('Ann');
  h.pm('Ben', 'Ann', 'four');
  assert.deepEqual(h.texts('Ben'), ['system: Ann is currently offline.']);
});

test('a trade request goes to nobody, whoever of the two blocked', () => {
  const h = hub('Ann', 'Ben', 'Cat');
  h.plaza.block('Ann', 'Ben');
  for (const who of ['Ann', 'Ben', 'Cat']) h.join(who);
  for (const [from, to] of [['Ann', 'Ben'], ['Ben', 'Ann']] as const) {
    h.trade(from, to);
    assert.deepEqual([h.texts(from), h.texts(to)], [['trade: Other player is busy at the moment.'], []], from);
  }
  h.trade('Ann', 'Cat');
  assert.deepEqual([h.texts('Ann'), h.texts('Cat')], [['trade: Sending trade offer...'], ['trade: Ann wishes to trade with you.']]);
  // An offer from before the block opens no trade.
  h.plaza.block('Cat', 'Ann');
  h.trade('Cat', 'Ann');
  assert.deepEqual(h.texts('Cat'), ['trade: Other player is busy at the moment.']);
});

test('blocks that cannot be read let no message and no trade through', () => {
  const h = hub('Ann', 'Ben', 'Cat');
  h.join('Ann', 1);
  h.join('Ben', 1);
  h.join('Cat', 2);
  h.down.add('blocks');
  h.plaza.block('Ben', 'Cat');
  h.wait();
  h.pm('Ann', 'Ben', 'one');
  assert.deepEqual([h.texts('Ann'), h.texts('Ben')], [['system: Ben is currently offline.'], []]);
  h.pm('Ann', 'Cat', 'two');
  assert.deepEqual(h.texts('Ann'), ['system: Cat is currently offline.']);
  h.trade('Ann', 'Ben');
  assert.deepEqual([h.texts('Ann'), h.texts('Ben')], [['trade: Other player is busy at the moment.'], []]);
  h.say('Ann', { ch: 'public', text: 'three' });
  assert.deepEqual(h.texts('Ben'), ['public: three'], 'public chat goes on');
  h.down.clear();
  h.wait(2);
  h.pm('Ann', 'Ben', 'four');
  assert.deepEqual(h.texts('Ben'), ['pm_in: four'], 'and the rest when they can be read again');
});

test('a private message carries the id of its sender', () => {
  const h = hub('Ann', 'Ben', 'Cat');
  h.join('Ann', 1);
  h.join('Ben', 1);
  h.join('Cat', 2);
  h.pm('Ben', 'Ann', 'near');
  assert.deepEqual(h.linesTo('Ann').map((line) => [line.from, line.id]), [['Ben', h.id('Ben')]]);
  h.say('Ben', { ch: 'quick', phrase: 'hi', pm: 'Ann' });
  assert.deepEqual(h.linesTo('Ann').map((line) => [line.from, line.id]), [['Ben', h.id('Ben')]]);
  h.pm('Cat', 'Ann', 'far');
  h.world(1).loop([]);
  assert.deepEqual(h.linesTo('Ann').map((line) => [line.from, line.id]), [['Cat', h.id('Cat')]]);
  // Two of the same name, one in each world: each line has its own sender.
  const signal = (from: string, fromName: string, text: string) => h.world(1).signal(JSON.stringify({ t: 'pm', from, fromName, fromWorld: 2, to: h.id('Ann'), text, quick: false }));
  h.world(1).dispatcher.clear();
  assert.equal(signal(h.id('Cat'), 'Ben', 'one'), 'ok');
  assert.equal(signal('20000000-0000-4000-8000-000000000000', 'Ben', 'two'), 'ok');
  h.world(1).loop([]);
  assert.deepEqual(h.linesTo('Ann').map((line) => [line.text, line.id]), [['one', h.id('Cat')], ['two', '20000000-0000-4000-8000-000000000000']]);
});

// ---------------------------------------------------------------- the list of friends

test('a blocked friend sees "Offline" and no login lines', () => {
  const h = hub('Ann', 'Ben', 'Cat');
  h.saved('Ben', { friends: ['Ann', 'Cat'] });
  h.plaza.block('Ann', 'Ben');
  h.join('Ben');
  h.wait();
  h.join('Ann');
  h.join('Cat', 2);
  h.wait();
  assert.deepEqual(h.lists('Ben')!.friends, [{ name: 'Ann', world: null }, { name: 'Cat', world: 2 }]);
  assert.deepEqual(h.texts('Ben').filter((line) => line.includes('has logged')), ['system: Cat has logged in.']);
  // The same for the one who blocked, whose list still has the other.
  h.befriend('Cat', 'Ann');
  h.wait();
  h.plaza.block('Cat', 'Ann');
  h.wait();
  assert.deepEqual(h.lists('Cat')!.friends, [{ name: 'Ann', world: null }]);
  h.world(1).dispatcher.clear();
  h.leave('Ann');
  h.leave('Cat');
  h.wait();
  assert.deepEqual(h.texts('Ben').filter((line) => line.includes('has logged')), ['system: Cat has logged out.']);
  // Unblocked, the world is there again.
  h.plaza.unblock('Ann', 'Ben');
  h.join('Ann', 2);
  h.wait();
  assert.deepEqual(h.lists('Ben')!.friends[0], { name: 'Ann', world: 2 });
});

test('blocks that cannot be read, or lists that differ, show every friend as offline', () => {
  const h = hub('Ann', 'Ben', 'Cat');
  h.saved('Ann', { friends: ['Ben', 'Cat'] });
  h.join('Ben');
  h.join('Ann');
  h.wait();
  assert.deepEqual(h.lists('Ann')!.friends.map((one) => one.world), [1, null]);
  h.down.add('blocks');
  h.join('Cat', 2);
  h.world(1).dispatcher.clear();
  h.wait();
  assert.deepEqual(h.lists('Ann')!.friends.map((one) => one.world), [null, null]);
  assert.deepEqual(h.texts('Ann').filter((line) => line.includes('has logged')), []);
  h.down.clear();
  h.wait();
  assert.deepEqual(h.lists('Ann')!.friends.map((one) => one.world), [1, 2]);
  // A bundle that orders the two lists differently.
  h.plaza.block('Ann', 'Cat');
  const { host } = h.world(1).state as { host: { loop(): { messages: { op: number; data: string }[] } } };
  const real = host.loop;
  host.loop = () => {
    const result = real();
    for (const m of result.messages) {
      if (m.op !== OP.SOCIAL_OUT) continue;
      const body = JSON.parse(m.data) as Lists;
      m.data = JSON.stringify({ ...body, friends: [...body.friends].reverse() });
    }
    return result;
  };
  h.wait();
  assert.deepEqual(h.lists('Ann')!.friends, [{ name: 'Cat', world: null }, { name: 'Ben', world: null }]);
});

// ---------------------------------------------------------------- ignore in the game

test('an ignore in the game is a block in the hub', () => {
  const h = hub('Ann', 'Ben', 'Cat', 'Dan');
  h.join('Ann');
  h.join('Ben');
  h.ignore('Ann', 'Ben');
  assert.deepEqual([h.blocks('Ann'), h.ignores('Ann'), h.texts('Ann')], [['Ben'], ['Ben'], []]);
  // By the name of somebody who is not in this world, and by the id of somebody who is.
  h.ignore('Ann', 'cat');
  assert.deepEqual([h.blocks('Ann'), h.ignores('Ann')], [['Ben', 'Cat'], ['Ben', 'Cat']]);
  h.join('Dan');
  h.send('Ann', [OP.SOCIAL, { op: 'addIgnore', name: 'Dan', id: `p:${h.id('Dan')}` }]);
  assert.deepEqual(h.blocks('Ann'), ['Ben', 'Cat', 'Dan']);
  h.ignore('Ann', 'Nobody');
  assert.deepEqual([h.blocks('Ann').length, h.texts('Ann')], [3, ['system: Unable to add Nobody - unknown player.']]);
  assert.deepEqual(h.nk.notifications.filter((one) => one.userId !== h.id('Ann')), [], 'nobody is told');
  h.leave('Ann');
  h.join('Ann');
  assert.deepEqual(h.ignores('Ann'), ['Ben', 'Cat', 'Dan']);
});

test('thirty an hour: the next ones are ignored here only, also after a new join', () => {
  const crowd = Array.from({ length: 32 }, (_, n) => `Many ${n}`);
  const h = hub('Ann', ...crowd);
  h.join('Ann');
  for (const name of crowd.slice(0, 30)) {
    h.ignore('Ann', name);
    h.world(1).ticks(11); // The game takes a name every two seconds.
  }
  assert.equal(h.blocks('Ann').length, 30);
  h.ignore('Ann', 'Many 30');
  assert.deepEqual([h.blocks('Ann').length, h.texts('Ann')], [30, [`system: ${HERE_ONLY('Many 30')}`]]);
  assert.ok(h.ignores('Ann').includes('Many 30'));
  h.world(1).ticks(30); // The row is written every five seconds at most.
  assert.deepEqual(h.hereOnly('Ann'), ['Many 30']);
  h.wait();
  h.leave('Ann');
  h.join('Ann');
  assert.equal(h.ignores('Ann')[0], 'Many 30');
  assert.equal(h.ignores('Ann').length, 31);
  h.mod.clock!.now += HOUR;
  h.world(1).loop([]);
  h.leave('Ann');
  h.join('Ann');
  h.ignore('Ann', 'Many 31');
  assert.equal(h.blocks('Ann').length, 31, 'the next hour');
});

test('a hub that is full, or away, leaves the ignore in the game', () => {
  const crowd = Array.from({ length: 500 }, (_, n) => `Full ${n}`);
  const h = hub('Ann', 'Ben', 'Cat', ...crowd);
  h.nk.friends.set(h.id('Ann'), { friends: crowd.map((name) => ({ user: { userId: h.id(name), username: name }, state: 3 })) });
  h.join('Ann');
  h.ignore('Ann', 'Ben');
  assert.deepEqual([h.blocks('Ann').length, h.texts('Ann')], [500, [`system: ${HERE_ONLY('Ben')}`]]);
  assert.equal(h.ignores('Ann')[0], 'Ben');
  const other = hub('Ann', 'Ben');
  other.join('Ann');
  other.down.add('block');
  other.ignore('Ann', 'Ben');
  assert.deepEqual([other.blocks('Ann'), other.ignores('Ann'), other.texts('Ann')], [[], ['Ben'], [`system: ${HERE_ONLY('Ben')}`]]);
  other.leave('Ann');
  other.join('Ann');
  assert.deepEqual(other.ignores('Ann'), ['Ben']);
});

test('a game page ends five hub friendships an hour, not more', () => {
  const crowd = Array.from({ length: 7 }, (_, n) => `Friend ${n}`);
  const h = hub('Ann', 'Ben', ...crowd);
  for (const name of crowd) h.plaza.friends('Ann', name);
  h.join('Ann');
  for (const name of crowd) {
    h.ignore('Ann', name);
    h.world(1).ticks(11); // The game takes a name every two seconds.
  }
  assert.deepEqual(h.blocks('Ann').sort(), crowd.slice(0, 5));
  h.world(1).ticks(30); // The row is written every five seconds at most.
  assert.deepEqual(h.hereOnly('Ann'), crowd.slice(5));
  assert.equal(h.ignores('Ann').length, 7);
  h.ignore('Ann', 'Ben');
  assert.ok(h.blocks('Ann').includes('Ben'), 'strangers do not count');
});

test('the game keeps a hundred of its own, and says when they are full', () => {
  const crowd = Array.from({ length: 101 }, (_, n) => `Own ${n}`);
  const h = hub('Ann', ...crowd);
  h.saved('Ann', { ignores: crowd.slice(0, 100) });
  h.nk.storage.set(`pb_social/main/${h.id('Ann')}`, { value: { only: crowd.slice(0, 100).map(h.id), hub: [] }, version: 'v', permissionRead: 0, permissionWrite: 0 });
  h.join('Ann');
  h.down.add('block');
  h.ignore('Ann', 'Own 100');
  assert.deepEqual([h.texts('Ann'), h.ignores('Ann').length], [[`system: ${FULL}`], 100]);
  assert.equal(h.hereOnly('Ann').length, 100);
});

test('"Del ignore" ends what is ignored here only, and names the plaza for the rest', () => {
  const h = hub('Ann', 'Ben', 'Cat', 'Dan');
  h.plaza.friends('Ann', 'Cat');
  h.saved('Ann', { ignores: ['Ben', 'Cat', 'Dan'] });
  h.join('Ann');
  h.unignore('Ann', 'ben');
  assert.deepEqual([h.ignores('Ann'), h.blocks('Ann'), h.texts('Ann')], [['Cat', 'Ben', 'Dan'], ['Ben', 'Dan'], [`system: ${PLAZA}`]]);
  assert.deepEqual(h.lists('Ann')?.ignores ?? ['Cat', 'Ben', 'Dan'], ['Cat', 'Ben', 'Dan']);
  h.unignore('Ann', 'Cat');
  assert.deepEqual([h.ignores('Ann'), h.texts('Ann'), h.hereOnly('Ann')], [['Ben', 'Dan'], [], []]);
  h.unignore('Ann', 'Nobody');
  assert.deepEqual([h.ignores('Ann'), h.texts('Ann')], [['Ben', 'Dan'], []]);
  h.leave('Ann');
  h.join('Ann');
  assert.deepEqual(h.ignores('Ann'), ['Ben', 'Dan']);
  // What the plaza has lifted a moment ago can be taken off here.
  h.plaza.unblock('Ann', 'Dan');
  h.unignore('Ann', 'Dan');
  assert.deepEqual([h.ignores('Ann'), h.texts('Ann')], [['Ben'], []]);
});

test('the hub forgets nobody whom the game makes a friend', () => {
  const h = hub('Ann', 'Ben', 'Cat');
  h.plaza.friends('Ann', 'Cat');
  h.saved('Ann', { ignores: ['Ben', 'Cat'] });
  h.join('Ann');
  h.befriend('Ann', 'Ben');
  assert.deepEqual([h.ignores('Ann'), h.gameFriends('Ann'), h.texts('Ann')], [['Cat', 'Ben'], [], [`system: ${PLAZA}`]]);
  h.befriend('Ann', 'Cat');
  assert.deepEqual([h.ignores('Ann'), h.gameFriends('Ann'), h.hereOnly('Ann')], [['Ben'], ['Cat'], []]);
});

test('who was ignored here only and is blocked later is the hub\'s from then on', () => {
  const h = hub('Ann', 'Cat');
  h.plaza.friends('Ann', 'Cat');
  h.saved('Ann', { ignores: ['Cat'] });
  h.join('Ann');
  assert.deepEqual(h.hereOnly('Ann'), ['Cat']);
  h.plaza.block('Ann', 'Cat');
  h.wait();
  assert.deepEqual([h.ignores('Ann'), h.hereOnly('Ann'), h.theHubs('Ann')], [['Cat'], [], ['Cat']]);
  h.plaza.unblock('Ann', 'Cat');
  h.wait();
  assert.deepEqual(h.ignores('Ann'), []);
});

test('the row is kept, also when a write fails or many come at once', () => {
  const h = hub('Ann', 'Ben', 'Cat', 'Dan');
  h.join('Ann');
  h.down.add('block');
  const real = h.nk.storageWrite;
  let writes = 0;
  h.nk.storageWrite = ((rows: { collection: string }[]) => {
    if (rows.some((one) => one.collection === 'pb_social') && (writes += 1) === 1) throw new Error('storage is away');
    return (real as (rows: unknown) => unknown)(rows);
  }) as unknown as typeof real;
  h.send('Ann', [OP.SOCIAL, { op: 'addIgnore', name: 'Ben' }], [OP.SOCIAL, { op: 'addIgnore', name: 'Cat' }], [OP.SOCIAL, { op: 'addIgnore', name: 'Dan' }]);
  assert.equal(h.ignores('Ann').length, 3);
  h.world(1).ticks(30);
  assert.deepEqual(h.hereOnly('Ann'), ['Ben', 'Cat', 'Dan']);
  assert.equal(writes, 2);
  h.unignore('Ann', 'Ben');
  h.unignore('Ann', 'Cat');
  h.leave('Ann');
  assert.deepEqual(h.hereOnly('Ann'), ['Dan']);
});

// ---------------------------------------------------------------- what goes wrong on the way

test('a friend who blocks leaves the list as one who logs out, and comes back as one who logs in', () => {
  for (const where of ['the plaza', 'the game'] as const) {
    const h = hub('Ann', 'Ben', 'Cat', 'Dan');
    h.saved('Ben', { friends: ['Ann', 'Cat', 'Dan'] });
    for (const who of ['Ann', 'Ben', 'Cat']) h.join(who);
    h.join('Dan', 2);
    h.wait();
    assert.deepEqual(h.worldsOf('Ben'), [1, 1, 2]);
    h.clear();
    if (where === 'the plaza') h.plaza.block('Ann', 'Ben');
    else h.ignore('Ann', 'Ben');
    h.drop('Cat');
    h.send('Dan', [OP.SOCIAL, { op: 'filters', public: 'on', private: 'off', trade: 'on' }]);
    h.wait();
    assert.deepEqual([h.worldsOf('Ben'), h.logins('Ben')], [[null, null, null], ['Ann has logged out.', 'Cat has logged out.', 'Dan has logged out.']], where);
    // While the block lasts, nothing more is said, whatever they do.
    h.clear();
    h.wait();
    h.leave('Ann');
    h.wait();
    h.join('Ann', 2);
    h.wait();
    assert.deepEqual([h.worldsOf('Ben')[0], h.logins('Ben')], [null, []], where);
    h.plaza.unblock('Ann', 'Ben');
    h.wait();
    assert.deepEqual([h.worldsOf('Ben')[0], h.logins('Ben')], [2, ['Ann has logged in.']], where);
    h.clear();
    h.wait();
    assert.deepEqual(h.logins('Ben'), [], `${where}: once`);
  }
});

test('a line comes together with the list that shows it', () => {
  const h = hub('Ann', 'Ben');
  h.saved('Ben', { friends: ['Ann'] });
  h.join('Ann');
  h.join('Ben');
  h.wait();
  h.plaza.block('Ann', 'Ben');
  h.clear();
  for (let loop = 0; loop < 160 && !h.logins('Ben').length; loop += 1) {
    h.clear();
    h.world(1).ticks(1);
  }
  const mine = h.world(1).dispatcher.broadcasts.filter((one) => (one.opCode === OP.CHAT_OUT || one.opCode === OP.SOCIAL_OUT) && one.presences?.some((p) => p.userId === h.id('Ben')));
  assert.deepEqual(mine.map((one) => one.opCode), [OP.CHAT_OUT, OP.SOCIAL_OUT]);
  assert.deepEqual(JSON.parse(mine[0]!.data), { ch: 'system', text: 'Ann has logged out.' });
  assert.deepEqual(h.worldsOf('Ben'), [null]);
});

test('a time without blocks says nothing about friends, and forgets nothing', () => {
  const h = hub('Ann', 'Ben', 'Cat', 'Dan', 'Eve');
  h.saved('Ben', { friends: ['Ann', 'Cat', 'Dan', 'Eve'] });
  for (const who of ['Ann', 'Ben', 'Cat', 'Dan']) h.join(who);
  h.wait();
  h.clear();
  h.down.add('blocks');
  h.wait();
  h.leave('Cat');
  h.join('Eve');
  h.plaza.block('Dan', 'Ben');
  h.wait();
  assert.deepEqual([h.worldsOf('Ben'), h.logins('Ben')], [[null, null, null, null], []]);
  h.down.clear();
  h.wait();
  assert.deepEqual([h.worldsOf('Ben'), h.logins('Ben')], [[1, null, null, 1], ['Cat has logged out.', 'Dan has logged out.', 'Eve has logged in.']]);
});

test('a block from before the switch goes on in the middle of the game', () => {
  const h = hub('Ann', 'Ben', 'Cat');
  h.saved('Ben', { friends: ['Ann', 'Cat'] });
  h.plaza.block('Ann', 'Ben');
  h.off.add(h.id('Ben'));
  h.nk.localcache.clear();
  for (const who of ['Ann', 'Ben', 'Cat']) h.join(who);
  h.wait();
  assert.deepEqual(h.worldsOf('Ben'), [1, 1]);
  h.clear();
  h.off.delete(h.id('Ben'));
  h.wait(36);
  assert.deepEqual([h.worldsOf('Ben'), h.logins('Ben')], [[null, 1], ['Ann has logged out.']]);
});

test('what the game changed alone while the switch was off stays', () => {
  const h = hub('Ann', 'Ben', 'Cat', 'Dan', 'Eve');
  h.plaza.friends('Ann', 'Cat');
  h.saved('Ann', { ignores: ['Cat', 'Dan'] });
  h.join('Ann');
  assert.deepEqual(h.ignores('Ann'), ['Cat', 'Dan']);
  h.off.add(h.id('Ann'));
  h.wait(36);
  h.ignore('Ann', 'Ben');
  h.unignore('Ann', 'Cat');
  assert.deepEqual([h.ignores('Ann'), h.blocks('Ann')], [['Dan', 'Ben'], ['Dan']]);
  h.off.delete(h.id('Ann'));
  h.wait(36);
  assert.deepEqual(h.ignores('Ann').sort(), ['Ben', 'Dan'], 'on again, in the same world');
  h.leave('Ann');
  h.join('Ann');
  assert.deepEqual([h.ignores('Ann').sort(), h.blocks('Ann')], [['Ben', 'Dan'], ['Dan', 'Ben']], 'the next visit makes a block of it');
  // Off for a whole visit.
  h.leave('Ann');
  h.off.add(h.id('Ann'));
  h.nk.localcache.clear();
  h.join('Ann');
  h.ignore('Ann', 'Eve');
  h.leave('Ann');
  h.off.delete(h.id('Ann'));
  h.nk.localcache.clear();
  h.join('Ann');
  assert.deepEqual([h.ignores('Ann').sort(), h.blocks('Ann')], [['Ben', 'Dan', 'Eve'], ['Dan', 'Ben', 'Eve']]);
});

test('an ignore from before the world knows the switch stays', () => {
  const h = hub('Ann', 'Ben');
  h.open('Ann');
  h.down.add('switch');
  h.nk.localcache.clear();
  h.join('Ann');
  h.ignore('Ann', 'Ben');
  assert.deepEqual([h.ignores('Ann'), h.blocks('Ann')], [['Ben'], []]);
  h.down.clear();
  h.wait(36);
  assert.deepEqual(h.ignores('Ann'), ['Ben']);
  h.wait();
  assert.deepEqual(h.ignores('Ann'), ['Ben']);
  h.leave('Ann');
  h.join('Ann');
  assert.deepEqual([h.ignores('Ann'), h.blocks('Ann')], [['Ben'], ['Ben']]);
});

/** Storage answers, but not for these rows. */
function without(h: ReturnType<typeof hub>, call: 'storageRead' | 'storageWrite', times = Infinity): () => void {
  const real = h.nk[call] as (rows: { collection: string }[]) => unknown;
  let left = times;
  h.nk[call] = (rows: { collection: string }[]) => {
    if (rows.some((one) => one.collection === 'pb_social') && left-- > 0) throw new Error('storage is away');
    return real(rows);
  };
  return () => { h.nk[call] = real; };
}

test('an ignore that the hub refuses stays, also when the row could not be read', () => {
  const h = hub('Ann', 'Ben', 'Cat', 'Dan');
  h.plaza.friends('Ann', 'Cat');
  h.saved('Ann', { ignores: ['Cat', 'Dan'] });
  h.open('Ann');
  const back = without(h, 'storageRead');
  h.join('Ann');
  h.down.add('block');
  h.ignore('Ann', 'Ben');
  assert.deepEqual(h.texts('Ann'), [`system: ${HERE_ONLY('Ben')}`]);
  h.unignore('Ann', 'Cat');
  back();
  h.wait();
  h.down.clear();
  assert.deepEqual(h.ignores('Ann').sort(), ['Ben', 'Dan']);
  for (const visit of [1, 2]) {
    h.leave('Ann');
    h.join('Ann');
    assert.deepEqual([h.ignores('Ann').sort(), h.blocks('Ann')], [['Ben', 'Dan'], ['Dan']], `only here, visit ${visit}`);
  }
});

test('a row that is not written when the player leaves costs no ignore, and is written later', () => {
  const h = hub('Ann', 'Ben', 'Cat');
  h.join('Ann');
  h.down.add('block');
  h.ignore('Ann', 'Ben');
  h.world(1).ticks(11);
  const back = without(h, 'storageWrite');
  h.ignore('Ann', 'Cat');
  h.leave('Ann');
  assert.deepEqual(h.hereOnly('Ann'), ['Ben']);
  h.down.clear();
  h.join('Ann');
  assert.deepEqual(h.ignores('Ann').sort(), ['Ben', 'Cat']);
  h.leave('Ann');
  back();
  h.world(1).ticks(30);
  assert.deepEqual(h.ignoresSaved('Ann').sort(), ['Ben', 'Cat']);
  // The same, and the player does not come back before the storage does.
  const other = hub('Ann', 'Ben', 'Cat');
  other.join('Ann');
  other.down.add('block');
  other.ignore('Ann', 'Ben');
  other.world(1).ticks(11);
  const again = without(other, 'storageWrite');
  other.ignore('Ann', 'Cat');
  other.leave('Ann');
  again();
  other.world(1).ticks(30);
  assert.deepEqual(other.hereOnly('Ann'), ['Ben', 'Cat']);
});

test('nothing is copied while a world still has the character', () => {
  for (const why of ['the switch was off', 'the copy failed'] as const) {
    const h = hub('Ann', 'Ben', 'Cat');
    h.saved('Ann', { ignores: ['Cat'] });
    if (why === 'the switch was off') h.off.add(h.id('Ann'));
    else h.down.add('copy');
    h.nk.localcache.clear();
    h.join('Ann');
    h.unignore('Ann', 'Cat');
    h.ignore('Ann', 'Ben');
    h.off.clear();
    h.down.clear();
    h.nk.localcache.clear();
    // The page is loaded again. What is saved is older than what the world has.
    h.drop('Ann');
    h.join('Ann');
    assert.deepEqual([h.ignores('Ann'), h.blocks('Ann').includes('Cat')], [['Ben'], false], why);
    h.wait();
    h.leave('Ann');
    h.join('Ann');
    assert.deepEqual([h.ignores('Ann'), h.blocks('Ann')], [['Ben'], ['Ben']], why);
  }
  // The row of a world that has stopped does not hold for ever.
  const h = hub('Ann', 'Ben');
  h.saved('Ann', { ignores: ['Ben'] });
  h.nk.storage.set(`pb_online/status/${h.id('Ann')}`, { value: { world: 1, matchId: 'gone', at: h.mod.clock!.now - 91_000, pf: 'on' }, version: 'v', permissionRead: 0, permissionWrite: 0 });
  h.open('Ann');
  assert.deepEqual(h.blocks('Ann'), ['Ben']);
});

test('the copy leaves a friend request of the player alone', () => {
  const h = hub('Ann', 'Ben', 'Cat');
  h.saved('Ann', { ignores: ['Ben', 'Cat'] });
  h.nk.friends.set(h.id('Ann'), { friends: [{ user: { userId: h.id('Ben'), username: 'Ben' }, state: 1 }, { user: { userId: h.id('Cat'), username: 'Cat' }, state: 2 }] });
  h.nk.friends.set(h.id('Ben'), { friends: [{ user: { userId: h.id('Ann'), username: 'Ann' }, state: 2 }] });
  h.nk.friends.set(h.id('Cat'), { friends: [{ user: { userId: h.id('Ann'), username: 'Ann' }, state: 1 }] });
  h.join('Ann');
  assert.deepEqual([h.ignores('Ann'), h.blocks('Ann'), h.hereOnly('Ann')], [['Ben', 'Cat'], ['Cat'], ['Ben']]);
  assert.equal(h.nk.friends.get(h.id('Ann'))!.friends.find((one) => one.user.userId === h.id('Ben'))!.state, 1, 'the request still waits');
});

test('an ignore that ends a hub friendship says so', () => {
  const h = hub('Ann', 'Ben', 'Cat');
  h.plaza.friends('Ann', 'Ben');
  h.join('Ann');
  h.ignore('Ann', 'Ben');
  assert.deepEqual([h.blocks('Ann'), h.texts('Ann')], [['Ben'], [`system: ${NO_FRIEND('Ben')}`]]);
  h.ignore('Ann', 'Cat');
  assert.deepEqual([h.blocks('Ann'), h.texts('Ann')], [['Ben', 'Cat'], []], 'nothing about a stranger');
});

test('a message from another world with the same number has no wrong sender', () => {
  const h = hub('Ann', 'Ben', 'Cat');
  h.join('Ann');
  h.join('Ben');
  const far = (from: string, fromName: string, fromWorld: number, text: string) =>
    assert.equal(h.world(1).signal(JSON.stringify({ t: 'pm', from, fromName, fromWorld, to: h.id('Ann'), text, quick: false })), 'ok');
  const twin = '20000000-0000-4000-8000-000000000000';
  h.clear();
  far(twin, 'Dan', 1, 'one');
  far(h.id('Cat'), 'Cat', 2, 'two');
  far(twin, 'Ben', 1, 'three');
  h.world(1).loop([{ sender: h.seat('Ben'), opCode: OP.CHAT, data: { ch: 'pm', to: 'Ann', text: 'four' } }]);
  const lines = h.linesTo('Ann').map((line) => [line.text, line.id]);
  assert.deepEqual(lines, [['one', undefined], ['two', h.id('Cat')], ['three', undefined], ['four', undefined]]);
  h.pm('Ben', 'Ann', 'five');
  assert.deepEqual(h.linesTo('Ann').map((line) => [line.text, line.id]), [['five', h.id('Ben')]], 'and later there is no doubt');
});

test('whom the player unblocks in the plaza stays unblocked, whenever the switch or the copy came', () => {
  for (const why of ['the switch goes on during the game', 'the copy failed once', 'the hub blocks are older'] as const) {
    const h = hub('Ann', 'Ben', 'Cat');
    h.saved('Ann', { ignores: ['Cat'] });
    if (why === 'the copy failed once') h.down.add('copy');
    else h.off.add(h.id('Ann'));
    h.nk.localcache.clear();
    if (why === 'the hub blocks are older') h.plaza.block('Ann', 'Ben');
    h.join('Ann');
    h.off.clear();
    h.down.clear();
    h.wait(36);
    if (why !== 'the hub blocks are older') h.ignore('Ann', 'Ben');
    assert.deepEqual([h.blocks('Ann'), h.ignores('Ann')], [['Ben'], ['Cat', 'Ben']], why);
    h.leave('Ann');
    h.plaza.unblock('Ann', 'Ben');
    for (const visit of [1, 2]) {
      h.join('Ann');
      assert.deepEqual([h.blocks('Ann'), h.ignores('Ann')], [['Cat'], ['Cat']], `${why}, visit ${visit}`);
      h.leave('Ann');
    }
  }
});

test('the switch goes off in the middle of the game', () => {
  const h = hub('Ann', 'Ben', 'Cat', 'Dan');
  h.plaza.friends('Ann', 'Cat');
  h.saved('Ann', { ignores: ['Cat'] });
  h.join('Ann');
  h.off.add(h.id('Ann'));
  h.nk.localcache.clear();
  // A change in the plaza makes the world read again before its next round.
  h.plaza.block('Dan', 'Ann');
  h.unignore('Ann', 'Cat');
  assert.deepEqual([h.world(1).dispatcher.kicks, h.errors(), h.ignores('Ann')], [[], [], []]);
  h.ignore('Ann', 'Ben');
  assert.deepEqual([h.ignores('Ann'), h.blocks('Ann'), h.texts('Ann')], [['Ben'], [], []], 'the game alone, from the first ignore on');
  // The same for a private message and for a list of friends.
  const other = hub('Ann', 'Ben', 'Cat');
  other.saved('Ann', { friends: ['Ben'] });
  other.join('Ann');
  other.join('Ben');
  other.off.add(other.id('Ann'));
  other.nk.localcache.clear();
  other.plaza.block('Cat', 'Ann');
  other.pm('Ann', 'Ben', 'hello');
  assert.deepEqual([other.texts('Ben'), other.errors()], [['pm_in: hello'], []]);
  other.wait();
  assert.deepEqual(other.worldsOf('Ann'), [1]);
});

test('blocks that fail slowly are asked for once, not once per player', () => {
  const people = Array.from({ length: 12 }, (_, n) => `Player ${n}`);
  const h = hub(...people);
  for (const one of people) h.saved(one, { friends: people.filter((other) => other !== one) });
  for (const one of people) h.join(one);
  h.wait();
  let reads = 0;
  h.nk.onSql(/json_agg.*FROM user_edge/s, () => {
    reads += 1;
    h.mod.clock!.now += 1100;
    throw new Error('blocks are out of reach');
  });
  let most = 0;
  let all = 0;
  const from = h.mod.clock!.now;
  for (let loop = 0; loop < 300; loop += 1) {
    reads = 0;
    h.world(1).loop(people.map((who) => ({ sender: h.seat(who), opCode: OP.CHAT, data: { ch: 'pm', to: 'Player 0', text: `${who} ${loop}` } })).slice(0, loop % 5 ? 0 : 12));
    most = Math.max(most, reads);
    all += reads;
  }
  assert.ok(most <= 2, `${most} reads in one loop`);
  assert.ok(all > 1 && all * 1100 < (h.mod.clock!.now - from) / 3, `${all} reads take most of the time`);
});

test('a block that fails slowly is not tried again at once, also when the blocks can be read', () => {
  const people = Array.from({ length: 8 }, (_, n) => `Player ${n}`);
  const h = hub(...people, 'Ben');
  for (const one of people) h.join(one);
  let tries = 0;
  h.nk.onSql(/^SELECT u\.id::text AS id, COALESCE\(e\.state, -1\)/, () => {
    tries += 1;
    h.mod.clock!.now += 2000;
    throw new Error('blocks cannot be written');
  });
  h.world(1).loop(people.map((who) => ({ sender: h.seat(who), opCode: OP.SOCIAL, data: { op: 'addIgnore', name: 'Ben' } })));
  assert.equal(tries, 1, 'one for all of them');
  for (const one of people) assert.deepEqual(h.ignores(one), ['Ben'], one);
  // And they are tried again when the time has passed.
  h.world(1).ticks(60);
  h.ignore('Player 1', 'Player 2');
  assert.equal(tries, 2);
});

test('a block that is there is not called a refusal', () => {
  const h = hub('Ann', 'Ben', 'Cat');
  h.join('Ann');
  h.down.add('party');
  h.ignore('Ann', 'Ben');
  assert.deepEqual([h.blocks('Ann'), h.ignores('Ann'), h.texts('Ann')], [['Ben'], ['Ben'], []]);
  h.world(1).ticks(30);
  assert.deepEqual(h.hereOnly('Ann'), []);
  // And a block that cannot be seen at once is one all the same.
  h.down.clear();
  h.down.add('blocks');
  h.nk.localcache.set(`soc:f:${h.id('Ann')}`, JSON.stringify({ at: h.nk.localcache.get(`soc:m:counts:${h.id('Ann')}`), ids: [] }));
  h.ignore('Ann', 'Cat');
  assert.deepEqual([h.blocks('Ann'), h.ignores('Ann').sort(), h.texts('Ann')], [['Ben', 'Cat'], ['Ben', 'Cat'], []]);
});

test('"already on your list" changes no list, however long it is', () => {
  const crowd = Array.from({ length: 120 }, (_, n) => `Block ${n}`);
  const h = hub('Ann', 'Ben', ...crowd);
  h.saved('Ann', { friends: ['Block 110', 'Ben'] });
  h.nk.friends.set(h.id('Ann'), { friends: crowd.map((name) => ({ user: { userId: h.id(name), username: name }, state: 3 })) });
  h.join('Ann');
  h.ignore('Ann', 'Block 110');
  assert.deepEqual([h.texts('Ann'), h.ignores('Ann').length, h.gameFriends('Ann')], [['system: Block 110 is already on your list.'], 120, ['Block 110', 'Ben']]);
});

// ---------------------------------------------------------------- friends of the hub

/** Ann's world has stopped in the middle of the game: nothing more is saved, and she can go to another one. */
const stopped = (h: ReturnType<typeof hub>) => h.nk.storage.delete(`pb_online/status/${h.id('Ann')}`);

test('the list of friends: first the old names, then the friends in the hub', () => {
  const h = hub('Ann', 'Ben', 'Cat', 'Dan', 'Eve');
  h.saved('Ann', { friends: ['Ben', 'Cat'] });
  for (const one of ['Cat', 'Dan', 'Eve']) h.plaza.friends('Ann', one);
  h.join('Eve', 2);
  h.join('Ann');
  assert.deepEqual(h.gameFriends('Ann'), ['Ben', 'Cat', 'Eve', 'Dan'], 'nobody twice, and the newest friend first');
  assert.deepEqual(h.lists('Ann')!.friends, [{ name: 'Ben', world: null }, { name: 'Cat', world: null }, { name: 'Eve', world: 2 }, { name: 'Dan', world: null }], 'the first list of the page has them');
  assert.deepEqual([h.hubFriends('Ann'), h.row('Ann')!.permissionRead, h.row('Ann')!.permissionWrite], [['Eve', 'Dan'], 0, 0]);
  // It is one list on both sides, and the next visit has it from the start.
  assert.deepEqual(h.gameFriends('Eve'), ['Ann']);
  h.leave('Ann');
  assert.deepEqual(h.friendsSaved('Ann'), ['Ben', 'Cat', 'Eve', 'Dan']);
  h.join('Ann');
  assert.deepEqual([h.gameFriends('Ann'), h.hubFriends('Ann')], [['Ben', 'Cat', 'Eve', 'Dan'], ['Eve', 'Dan']]);
});

test('a new friend in the plaza is on the list within half a minute, without a line', () => {
  const h = hub('Ann', 'Ben');
  h.join('Ann');
  h.join('Ben');
  h.wait();
  h.plaza.friends('Ann', 'Ben');
  h.clear();
  h.wait();
  assert.deepEqual([h.lists('Ann')!.friends, h.lists('Ben')!.friends], [[{ name: 'Ben', world: 1 }], [{ name: 'Ann', world: 1 }]]);
  assert.deepEqual([h.texts('Ann'), h.texts('Ben')], [[], []]);
  // From then on they come and go as every friend does.
  h.leave('Ben');
  h.wait();
  assert.deepEqual([h.worldsOf('Ann'), h.logins('Ann')], [[null], ['Ben has logged out.']]);
  h.join('Ben', 2);
  h.wait();
  assert.deepEqual([h.worldsOf('Ann'), h.logins('Ann').at(-1)], [[2], 'Ben has logged in.']);
});

test('a friend removed in the plaza leaves the list, and an old name stays', () => {
  const h = hub('Ann', 'Ben', 'Cat', 'Dan');
  h.saved('Ann', { friends: ['Ben'] });
  for (const one of ['Ben', 'Cat', 'Dan']) h.plaza.friends('Ann', one);
  h.join('Ann');
  assert.deepEqual(h.gameFriends('Ann'), ['Ben', 'Dan', 'Cat']);
  h.plaza.unfriend('Ann', 'Ben');
  h.plaza.unfriend('Cat', 'Ann');
  h.wait();
  assert.deepEqual([h.gameFriends('Ann'), h.lists('Ann')!.friends.map((one) => one.name)], [['Ben', 'Dan'], ['Ben', 'Dan']]);
  // The same between two visits.
  h.leave('Ann');
  h.plaza.unfriend('Ann', 'Dan');
  h.join('Ann');
  assert.deepEqual([h.gameFriends('Ann'), h.texts('Ann')], [['Ben'], []]);
  h.leave('Ann');
  assert.deepEqual([h.friendsSaved('Ann'), h.hubFriends('Ann')], [['Ben'], []]);
});

test('nobody is on the list before the stored row names them', () => {
  const h = hub('Ann', 'Ben', 'Cat');
  h.saved('Ann', { friends: ['Ben'] });
  h.plaza.friends('Ann', 'Cat');
  const back = without(h, 'storageWrite');
  h.join('Ann');
  h.wait();
  assert.deepEqual([h.gameFriends('Ann'), h.row('Ann')], [['Ben'], undefined]);
  back();
  const real = h.nk.storageWrite as (rows: { collection: string }[]) => unknown;
  let then: unknown;
  h.nk.storageWrite = (rows: { collection: string }[]) => {
    if (rows.some((one) => one.collection === 'pb_social')) then ??= h.gameFriends('Ann');
    return real(rows);
  };
  h.wait(25);
  assert.deepEqual([then, h.gameFriends('Ann'), h.hubFriends('Ann')], [['Ben'], ['Ben', 'Cat'], ['Cat']]);
  // A write that failed may have gone through all the same. Nobody new enters on the strength of the one before.
  h.nk.storageWrite = real;
  h.add('Dan');
  h.plaza.friends('Ann', 'Dan');
  const again = without(h, 'storageWrite');
  h.wait();
  assert.deepEqual(h.gameFriends('Ann'), ['Ben', 'Cat'], 'and nobody leaves');
  again();
  h.wait(50);
  assert.deepEqual([h.gameFriends('Ann'), h.hubFriends('Ann').sort()], [['Ben', 'Dan', 'Cat'], ['Cat', 'Dan']]);
});

test('a world that stops between the row and the saved character makes no old name', () => {
  const h = hub('Ann', 'Ben', 'Cat');
  h.saved('Ann', { friends: ['Ben'] });
  h.plaza.friends('Ann', 'Cat');
  h.join('Ann');
  assert.deepEqual([h.friendsSaved('Ann'), h.hubFriends('Ann')], [['Ben'], ['Cat']], 'the row is there first');
  stopped(h);
  h.join('Ann', 2);
  assert.deepEqual(h.gameFriends('Ann'), ['Ben', 'Cat']);
  h.leave('Ann');
  assert.deepEqual(h.friendsSaved('Ann'), ['Ben', 'Cat']);
  // And the other way round: the friend has left the list, and what is saved still has them.
  h.join('Ann');
  h.plaza.unfriend('Ann', 'Cat');
  h.wait();
  assert.deepEqual([h.gameFriends('Ann'), h.friendsSaved('Ann'), h.hubFriends('Ann')], [['Ben'], ['Ben', 'Cat'], ['Cat']], 'the row knows them until the character is saved');
  stopped(h);
  h.join('Ann', 2);
  assert.deepEqual(h.gameFriends('Ann'), ['Ben']);
});

test('200 old names and 200 friends in the hub', () => {
  const old = Array.from({ length: 200 }, (_, n) => `Old ${n}`);
  const pals = Array.from({ length: 200 }, (_, n) => `Pal ${n}`);
  const h = hub('Ann', 'Ben', ...old, ...pals);
  h.saved('Ann', { friends: old });
  h.nk.friends.set(h.id('Ann'), { friends: pals.map((name) => ({ user: { userId: h.id(name), username: name }, state: 0 })) });
  h.join('Ann');
  h.wait();
  assert.deepEqual(h.gameFriends('Ann'), old);
  assert.deepEqual(h.hubFriends('Ann'), [], 'only who is on the list');
  h.befriend('Ann', 'Ben');
  assert.deepEqual([h.texts('Ann'), h.gameFriends('Ann').length], [['system: Your friends list is full.'], 200]);
  // Two places are free: the newest two of the hub take them.
  h.unfriend('Ann', 'Old 7');
  h.unfriend('Ann', 'Old 9');
  h.wait();
  const rest = old.filter((name) => name !== 'Old 7' && name !== 'Old 9');
  assert.deepEqual(h.gameFriends('Ann'), [...rest, 'Pal 199', 'Pal 198']);
  h.leave('Ann');
  h.join('Ann');
  assert.deepEqual(h.gameFriends('Ann'), [...rest, 'Pal 199', 'Pal 198'], 'and no load cuts an old name off');
  // They make room again for somebody from the game: only the old names count towards its two hundred.
  h.befriend('Ann', 'Ben');
  assert.deepEqual([h.texts('Ann'), h.gameFriends('Ann')], [[], [...rest, 'Ben', 'Pal 199']]);
  h.wait();
  h.leave('Ann');
  assert.deepEqual([h.friendsSaved('Ann'), h.hubFriends('Ann')], [[...rest, 'Ben', 'Pal 199'], ['Pal 199']]);
  h.join('Ann');
  h.plaza.unfriend('Ann', 'Pal 199');
  h.wait();
  assert.deepEqual(h.gameFriends('Ann'), [...rest, 'Ben', 'Pal 198']);
});

test('a failed read empties no list of friends', () => {
  const h = hub('Ann', 'Ben', 'Cat');
  h.saved('Ann', { friends: ['Ben'] });
  h.plaza.friends('Ann', 'Cat');
  h.join('Ann');
  h.leave('Ann');
  for (const what of ['blocks', 'the row', 'all'] as const) {
    const back = what === 'the row' ? without(h, 'storageRead') : () => {};
    if (what !== 'the row') h.down.add(what);
    h.join('Ann');
    h.wait();
    assert.deepEqual(h.gameFriends('Ann'), ['Ben', 'Cat'], what);
    // While the row is not known, the friend in the hub is still one: they cannot be removed here.
    if (what === 'the row') {
      h.unfriend('Ann', 'Cat');
      assert.deepEqual([h.gameFriends('Ann'), h.texts('Ann')], [['Ben', 'Cat'], [`system: ${FRIENDS_PLAZA}`]]);
    }
    back();
    h.down.clear();
    h.wait(50);
    assert.deepEqual(h.gameFriends('Ann'), ['Ben', 'Cat'], `${what} is back`);
    h.leave('Ann');
  }
  assert.deepEqual(h.errors(), []);
});

test('"Del friend" takes off old names, and names the plaza for a friend in the hub', () => {
  const h = hub('Ann', 'Ben', 'Cat', 'Dan', 'Eve');
  h.saved('Ann', { friends: ['Ben', 'Cat', 'Dan'] });
  h.plaza.friends('Ann', 'Eve');
  h.plaza.friends('Ann', 'Cat');
  h.join('Ann');
  h.wait();
  const all = ['Ben', 'Cat', 'Dan', 'Eve'];
  const calls = h.nk.friendCalls.length;
  for (const name of ['eve', 'Cat']) {
    h.unfriend('Ann', name);
    assert.deepEqual([h.gameFriends('Ann'), h.texts('Ann')], [all, [`system: ${FRIENDS_PLAZA}`]], name);
    assert.deepEqual(h.lists('Ann')?.friends.map((one) => one.name) ?? all, all, 'the page keeps them');
  }
  assert.equal(h.nk.friendCalls.length, calls, 'the hub hears nothing of it');
  h.unfriend('Ann', 'Ben');
  assert.deepEqual([h.gameFriends('Ann'), h.texts('Ann')], [['Cat', 'Dan', 'Eve'], []]);
  h.unfriend('Ann', 'Nobody');
  assert.deepEqual([h.gameFriends('Ann'), h.texts('Ann')], [['Cat', 'Dan', 'Eve'], []]);
  // An old name is one again when the friendship in the hub has ended, and can go. What the plaza ended counts at once.
  h.plaza.unfriend('Ann', 'Cat');
  h.unfriend('Ann', 'Cat');
  assert.deepEqual([h.gameFriends('Ann'), h.texts('Ann')], [['Dan', 'Eve'], []]);
  h.plaza.unfriend('Ann', 'Eve');
  h.unfriend('Ann', 'Eve');
  assert.deepEqual([h.gameFriends('Ann'), h.texts('Ann')], [['Dan'], []]);
});

test('"Del friend" for a name that two people have takes the old name', () => {
  const h = hub('Ann', 'Ben', 'Cat');
  h.saved('Ann', { friends: ['Ben', 'Cat'] });
  h.plaza.friends('Ann', 'Ben');
  // Cat went by Ben's name when she came on the list.
  (h.nk.storage.get(`pb_character/main/${h.id('Ann')}`)!.value as { save: { player: { social: { friends: Named[] } } } }).save.player.social.friends[1]!.name = 'ben';
  h.join('Ann');
  assert.deepEqual(h.gameFriends('Ann'), ['Ben', 'ben']);
  h.unfriend('Ann', 'Ben');
  assert.deepEqual([plain(h.social('Ann').friends).map((one) => one.id), h.texts('Ann')], [[h.id('Ben')], []]);
  h.unfriend('Ann', 'Ben');
  assert.deepEqual([h.gameFriends('Ann'), h.texts('Ann')], [['Ben'], [`system: ${FRIENDS_PLAZA}`]]);
});

test('"Add friend" makes an old name, also of somebody who was a friend in the hub', () => {
  const h = hub('Ann', 'Ben', 'Cat');
  h.plaza.friends('Ann', 'Ben');
  h.join('Ann');
  h.befriend('Ann', 'Ben');
  assert.deepEqual([h.gameFriends('Ann'), h.texts('Ann')], [['Ben'], ['system: Ben is already on your list.']]);
  h.befriend('Ann', 'Cat');
  assert.deepEqual([h.gameFriends('Ann'), h.texts('Ann')], [['Cat', 'Ben'], []]);
  h.plaza.unfriend('Ann', 'Ben');
  h.wait();
  assert.deepEqual([h.gameFriends('Ann'), h.hubFriends('Ann')], [['Cat'], ['Ben']]);
  // At once in the row, or the next world would take Ben for one of the hub's.
  h.befriend('Ann', 'Ben');
  assert.deepEqual([h.gameFriends('Ann'), h.hubFriends('Ann'), h.texts('Ann')], [['Cat', 'Ben'], [], []]);
  h.wait();
  h.leave('Ann');
  h.join('Ann');
  assert.deepEqual([h.gameFriends('Ann'), h.hubFriends('Ann')], [['Cat', 'Ben'], []]);
  // Also when the row, which still names them, can only be read afterwards.
  h.leave('Ann');
  h.nk.storage.get(`pb_social/main/${h.id('Ann')}`)!.value.friends = [h.add('Dan')];
  const back = without(h, 'storageRead');
  h.join('Ann');
  h.befriend('Ann', 'Dan');
  back();
  h.wait();
  assert.deepEqual([h.gameFriends('Ann'), h.hubFriends('Ann')], [['Cat', 'Ben', 'Dan'], []]);
});

test('"Add friend" makes no old name of a new friend in the hub, and the row knows of a new old name at once', () => {
  const h = hub('Ann', 'Ben', 'Cat');
  h.plaza.friends('Ann', 'Ben');
  h.join('Ann');
  h.wait(5);
  h.plaza.unfriend('Ann', 'Ben');
  h.wait();
  // Cat is a friend since a moment ago, and the world has not looked yet.
  h.plaza.friends('Ann', 'Cat');
  h.befriend('Ann', 'Cat');
  assert.deepEqual([h.gameFriends('Ann'), h.hubFriends('Ann'), h.texts('Ann')], [['Cat'], ['Ben', 'Cat'], ['system: Cat is already on your list.']]);
  // This row waits for no five seconds since the last one, or the character could be saved before it.
  h.befriend('Ann', 'Ben');
  assert.deepEqual([h.gameFriends('Ann'), h.hubFriends('Ann')], [['Ben', 'Cat'], ['Cat']]);
  h.plaza.unfriend('Ann', 'Cat');
  h.wait();
  assert.deepEqual(h.gameFriends('Ann'), ['Ben']);
});

test('a friendship that ends just before the page asks for its list takes nobody else offline', () => {
  const h = hub('Ann', 'Ben', 'Cat', 'Dan');
  h.saved('Ann', { friends: ['Cat'] });
  h.plaza.friends('Ann', 'Dan');
  h.plaza.friends('Ann', 'Ben');
  for (const who of ['Ben', 'Cat', 'Dan', 'Ann']) h.join(who);
  h.wait();
  assert.deepEqual(h.lists('Ann')!.friends, [{ name: 'Cat', world: 1 }, { name: 'Ben', world: 1 }, { name: 'Dan', world: 1 }]);
  h.plaza.unfriend('Ben', 'Ann');
  // The host makes this list before the world looks at the hub again.
  h.send('Ann', [OP.SOCIAL, { op: 'filters', public: 'on', private: 'friends', trade: 'on' }]);
  assert.deepEqual(h.lists('Ann')!.friends, [{ name: 'Cat', world: 1 }, { name: 'Dan', world: 1 }]);
  h.wait();
  assert.deepEqual([h.lists('Ann')!.friends, h.logins('Ann')], [[{ name: 'Cat', world: 1 }, { name: 'Dan', world: 1 }], []]);
});

test('"Add friend" makes no old name of a friend in the hub who has no place on the list', () => {
  const old = Array.from({ length: 150 }, (_, n) => `Old ${n}`);
  const pals = Array.from({ length: 60 }, (_, n) => `Pal ${n}`);
  const h = hub('Ann', ...old, ...pals);
  h.saved('Ann', { friends: old });
  h.nk.friends.set(h.id('Ann'), { friends: pals.map((name) => ({ user: { userId: h.id(name), username: name }, state: 0 })) });
  h.join('Ann');
  h.wait();
  const list = h.gameFriends('Ann');
  assert.deepEqual([list.length, list.includes('Pal 0')], [200, false]);
  h.befriend('Ann', 'Pal 0');
  assert.deepEqual([h.texts('Ann'), h.gameFriends('Ann')], [['system: Your friends list is full.'], list]);
  // The next free place is theirs, as the hub's friend.
  h.nk.friends.set(h.id('Ann'), { friends: [{ user: { userId: h.id('Pal 0'), username: 'Pal 0' }, state: 0 }] });
  h.wait(62);
  assert.deepEqual([h.gameFriends('Ann'), h.hubFriends('Ann').includes('Pal 0')], [[...old, 'Pal 0'], true]);
});

test('"Add friend" makes no old name of a friend in the hub before the row could be read', () => {
  const h = hub('Ann', 'Ben');
  h.plaza.friends('Ann', 'Ben');
  const back = without(h, 'storageRead');
  h.join('Ann');
  h.befriend('Ann', 'Ben');
  assert.deepEqual([h.gameFriends('Ann'), h.texts('Ann')], [[], ['system: Ben is already on your list.']]);
  back();
  h.wait(62);
  assert.deepEqual([h.gameFriends('Ann'), h.hubFriends('Ann')], [['Ben'], ['Ben']]);
  h.plaza.unfriend('Ann', 'Ben');
  h.wait();
  assert.deepEqual(h.gameFriends('Ann'), []);
});

test('"Add friend" ends an ignore in this game only, and a friend in the hub comes back as one', () => {
  // Ignored since an earlier evening, or a moment ago while the hub did not take the block.
  for (const since of ['before', 'now'] as const) {
    const h = hub('Ann', 'Ben', 'Cat', 'Dan');
    h.plaza.friends('Ann', 'Ben');
    h.saved('Ann', { friends: ['Cat'], ignores: since === 'before' ? ['Ben'] : [] });
    h.join('Ann');
    assert.deepEqual(h.gameFriends('Ann'), since === 'now' ? ['Cat', 'Ben'] : ['Cat']);
    h.down.add('block');
    h.ignore('Ann', since === 'now' ? 'Ben' : 'Dan');
    h.down.clear();
    const rest = since === 'now' ? [] : ['Dan'];
    assert.deepEqual([h.gameFriends('Ann'), h.ignores('Ann')], [['Cat'], ['Ben', ...rest]], since);
    // The row has just been written for that ignore. This write waits for no five seconds, so the page sees both at once.
    h.befriend('Ann', 'Ben');
    assert.deepEqual([h.gameFriends('Ann'), h.ignores('Ann'), h.hubFriends('Ann'), h.hereOnly('Ann'), h.texts('Ann')], [['Cat', 'Ben'], rest, ['Ben'], rest, []], since);
    h.world(1).ticks(5);
    assert.deepEqual([h.lists('Ann')!.friends.map((one) => one.name), h.lists('Ann')!.ignores], [['Cat', 'Ben'], rest], since);
    h.leave('Ann');
    h.join('Ann');
    assert.deepEqual([h.gameFriends('Ann'), h.ignores('Ann')], [['Cat', 'Ben'], rest], since);
    h.plaza.unfriend('Ann', 'Ben');
    h.wait();
    assert.deepEqual(h.gameFriends('Ann'), ['Cat'], since);
  }
});

test('a write of the row that failed and went through all the same', () => {
  const h = hub('Ann', 'Ben');
  h.plaza.friends('Ann', 'Ben');
  h.join('Ann');
  h.wait(62);
  assert.deepEqual([h.gameFriends('Ann'), h.friendsSaved('Ann'), h.hubFriends('Ann')], [['Ben'], ['Ben'], ['Ben']]);
  h.plaza.unfriend('Ann', 'Ben');
  const real = h.nk.storageWrite as (rows: { collection: string }[]) => unknown;
  let through = true;
  h.nk.storageWrite = (rows: { collection: string }[]) => {
    if (!rows.some((one) => one.collection === 'pb_social')) return real(rows);
    if (through) real(rows);
    through = false;
    throw new Error('the answer is lost');
  };
  h.wait(100);
  assert.deepEqual([h.gameFriends('Ann'), h.friendsSaved('Ann'), h.hubFriends('Ann'), through], [[], [], [], false]);
  // The world has not heard that the row forgot Ben. He is a friend again, and still waits for a row with him in it.
  h.plaza.friends('Ann', 'Ben');
  h.wait();
  assert.deepEqual([h.gameFriends('Ann'), h.hubFriends('Ann')], [[], []]);
  h.nk.storageWrite = real;
  h.wait(50);
  assert.deepEqual([h.gameFriends('Ann'), h.hubFriends('Ann')], [['Ben'], ['Ben']]);
});

test('the row forgets a friend of the hub when the character is saved without them', () => {
  const h = hub('Ann', 'Ben', 'Cat');
  h.plaza.friends('Ann', 'Ben');
  h.join('Ann');
  h.world(1).ticks(320);
  assert.deepEqual(h.friendsSaved('Ann'), ['Ben']);
  h.plaza.unfriend('Ann', 'Ben');
  h.world(1).ticks(330);
  assert.deepEqual([h.gameFriends('Ann'), h.friendsSaved('Ann'), h.hubFriends('Ann')], [[], [], []]);
  // So the game can make them an old name also while the switch is off, and they stay when it goes on again.
  h.off.add(h.id('Ann'));
  h.wait(36);
  h.befriend('Ann', 'Ben');
  h.off.delete(h.id('Ann'));
  h.wait(36);
  assert.deepEqual(h.gameFriends('Ann'), ['Ben']);
});

test('a friend in the hub who is ignored in this game only is on one list, not on both', () => {
  const h = hub('Ann', 'Ben', 'Cat', 'Dan');
  h.plaza.friends('Ann', 'Ben');
  h.plaza.friends('Ann', 'Cat');
  h.saved('Ann', { ignores: ['Ben'] });
  h.join('Ann');
  h.wait();
  assert.deepEqual([h.gameFriends('Ann'), h.ignores('Ann')], [['Cat'], ['Ben']]);
  // Ignored in the game, and the hub does not take it.
  h.down.add('block');
  h.ignore('Ann', 'Cat');
  h.wait();
  assert.deepEqual([h.gameFriends('Ann'), h.ignores('Ann').sort()], [[], ['Ben', 'Cat']]);
  h.down.clear();
  // The end of the ignore brings them back, with the next list.
  h.unignore('Ann', 'Ben');
  h.world(1).ticks(30);
  assert.deepEqual([h.gameFriends('Ann'), h.ignores('Ann')], [['Ben'], ['Cat']]);
  // A block ends the friendship.
  h.ignore('Ann', 'Ben');
  h.wait();
  assert.deepEqual([h.gameFriends('Ann'), h.blocks('Ann')], [[], ['Ben']]);
});

test('a friend in the hub who hides where they are is offline', () => {
  const h = hub('Ann', 'Ben', 'Cat');
  h.saved('Ann', { friends: ['Cat'] });
  h.plaza.friends('Ann', 'Ben');
  h.plaza.friends('Ann', 'Cat');
  h.quiet.add(h.id('Ben')).add(h.id('Cat'));
  for (const who of ['Ben', 'Cat', 'Ann']) h.join(who);
  h.wait();
  assert.deepEqual([h.lists('Ann')!.friends, h.logins('Ann')], [[{ name: 'Cat', world: null }, { name: 'Ben', world: null }], []]);
  h.quiet.clear();
  h.wait();
  assert.deepEqual([h.worldsOf('Ann'), h.logins('Ann')], [[1, 1], ['Cat has logged in.', 'Ben has logged in.']]);
});

test('"Friends" in the filters means hub friends and old names', () => {
  const h = hub('Ann', 'Ben', 'Cat', 'Dan');
  h.saved('Ann', { friends: ['Cat'] });
  h.plaza.friends('Ann', 'Ben');
  for (const who of ['Ann', 'Ben', 'Cat', 'Dan']) h.join(who);
  h.send('Ann', [OP.SOCIAL, { op: 'filters', public: 'on', private: 'friends', trade: 'on' }]);
  for (const [who, heard] of [['Ben', true], ['Cat', true], ['Dan', false]] as const) {
    h.pm(who, 'Ann', `from ${who}`);
    assert.deepEqual(h.texts('Ann'), heard ? [`pm_in: from ${who}`] : [], who);
  }
});

test('the copy of the ignores leaves the friends in the row alone', () => {
  const h = hub('Ann', 'Ben', 'Cat');
  h.plaza.friends('Ann', 'Cat');
  h.join('Ann');
  h.leave('Ann');
  h.saved('Ann', { ignores: ['Ben'] });
  h.open('Ann');
  assert.deepEqual([h.theHubs('Ann'), h.hubFriends('Ann')], [['Ben'], ['Cat']]);
  h.plaza.unfriend('Ann', 'Cat');
  h.join('Ann');
  assert.deepEqual(h.gameFriends('Ann'), []);
});

test('a page from before the friends of the hub gets what it knows', () => {
  const h = hub('Ann', '<b>Ben</b>');
  h.plaza.friends('Ann', '<b>Ben</b>');
  h.join('Ann');
  h.wait();
  const list = h.lists('Ann')!;
  assert.deepEqual(list, { friends: [{ name: 'bBenb', world: null }], ignores: [], filters: { public: 'on', private: 'on', trade: 'on' } });
  // Its "Del friend" sends the name that it shows, and the answer is a line like any other.
  h.unfriend('Ann', list.friends[0]!.name);
  assert.deepEqual(plain(h.linesTo('Ann')), [{ ch: 'system', text: FRIENDS_PLAZA }]);
  h.world(1).ticks(5);
  assert.deepEqual(h.lists('Ann')!.friends, list.friends);
});

// ---------------------------------------------------------------- the switch

test('a world that closes writes the rows that still wait', () => {
  for (const how of ['shutdown', 'error'] as const) {
    const h = hub('Ann', 'Ben', 'Cat');
    h.join('Ann');
    h.down.add('block');
    h.ignore('Ann', 'Ben');
    h.world(1).ticks(11);
    h.ignore('Ann', 'Cat');
    const only = () => h.hereOnly('Ann');
    assert.deepEqual(only(), ['Ben'], 'the second one waits');
    if (how === 'shutdown') h.world(1).terminate(5);
    else {
      (h.world(1).state as { host: { loop(): never } }).host.loop = () => { throw new Error('boom'); };
      h.world(1).ticks(1);
    }
    assert.deepEqual(only(), ['Ben', 'Cat'], how);
  }
});

test('a row that waits for a player who is gone holds nobody else back', () => {
  const h = hub('Ann', 'Ben', 'Cat', 'Dan');
  h.plaza.friends('Ann', 'Dan');
  for (const who of ['Ann', 'Ben']) h.join(who);
  h.down.add('block');
  const back = without(h, 'storageWrite');
  h.ignore('Ann', 'Cat');
  h.leave('Ann');
  h.wait(20);
  h.ignore('Ben', 'Cat');
  back();
  // Ann's character is no longer in the world when it closes.
  h.world(1).terminate(5);
  assert.deepEqual([h.hereOnly('Ann'), h.hubFriends('Ann'), h.hereOnly('Ben')], [['Cat'], ['Dan'], ['Cat']]);
  assert.deepEqual(h.mod.logger.lines.map((line) => line.message).filter((text) => text.includes('TypeError')), []);
});

test('the row of a deleted account is given up at once, and nobody else waits for it', () => {
  const h = hub('Ann', 'Ben', 'Cat');
  for (const who of ['Ann', 'Ben']) h.join(who);
  h.down.add('block');
  h.world(1).ticks(30);
  const real = h.nk.storageWrite as (rows: { collection: string; userId: string }[]) => unknown;
  let refused = 0;
  h.nk.storageWrite = (rows: { collection: string; userId: string }[]) => {
    if (rows.some((one) => one.collection === 'pb_social' && one.userId === h.id('Ann'))) {
      refused += 1;
      throw new Error('GoError: failed to write storage objects: ERROR: insert or update on table "storage" violates foreign key constraint "storage_user_id_fkey" (SQLSTATE 23503)');
    }
    return real(rows);
  };
  h.ignore('Ann', 'Cat');
  h.leave('Ann');
  h.ignore('Ben', 'Cat');
  h.world(1).ticks(26);
  assert.deepEqual(h.hereOnly('Ben'), ['Cat'], 'the row of somebody else waits');
  h.wait(120);
  assert.equal(refused, 1, 'it is tried again');
});

test('a character that is stored only after its player has gone', () => {
  const h = hub('Ann', 'Ben');
  h.plaza.friends('Ann', 'Ben');
  h.join('Ann');
  const real = h.nk.storageWrite as (rows: { collection: string }[]) => unknown;
  h.nk.storageWrite = (rows: { collection: string }[]) => {
    if (rows.some((one) => one.collection === 'pb_character')) throw new Error('storage is away');
    return real(rows);
  };
  h.drop('Ann');
  h.world(1).ticks(60);
  h.nk.storageWrite = real;
  h.wait();
  assert.deepEqual([h.friendsSaved('Ann'), h.hubFriends('Ann')], [['Ben'], ['Ben']]);
  assert.deepEqual(h.mod.logger.lines.map((line) => line.message).filter((text) => text.includes('TypeError')), []);
});

test('switched off, everything is as before', () => {
  const h = hub('Ann', 'Ben', 'Cat');
  h.saved('Ann', { ignores: ['Ben'], friends: ['Cat'] });
  h.plaza.block('Ben', 'Cat');
  h.plaza.block('Cat', 'Ann');
  h.add('Dan');
  h.plaza.friends('Ann', 'Dan');
  for (const who of ['Ann', 'Ben', 'Cat']) h.off.add(h.id(who));
  h.nk.localcache.clear();
  const from = h.nk.sqlCalls.length;
  const calls = h.nk.friendCalls.length;
  for (const who of ['Ann', 'Ben', 'Cat']) h.join(who);
  h.wait();
  assert.deepEqual([h.ignores('Ann'), h.ignores('Ben'), h.ignores('Cat')], [['Ben'], [], []]);
  assert.deepEqual(h.lists('Ann')!.friends, [{ name: 'Cat', world: 1 }]);
  h.pm('Cat', 'Ann', 'hello');
  assert.deepEqual(plain(h.linesTo('Ann')), [{ ch: 'pm_in', from: 'Cat', text: 'hello' }], 'not one field more');
  h.trade('Cat', 'Ben');
  assert.deepEqual(h.texts('Ben'), ['trade: Cat wishes to trade with you.']);
  h.ignore('Ann', 'Cat');
  assert.deepEqual([h.ignores('Ann'), h.texts('Ann')], [['Ben', 'Cat'], []]);
  h.unignore('Ann', 'Ben');
  assert.deepEqual([h.ignores('Ann'), h.texts('Ann')], [['Cat'], []]);
  // Friends: only the game's, and its "Add friend" and "Del friend" for whoever it is.
  h.befriend('Ann', 'Dan');
  assert.deepEqual([h.gameFriends('Ann'), h.texts('Ann')], [['Dan'], []]);
  h.wait();
  h.unfriend('Ann', 'Dan');
  assert.deepEqual([h.gameFriends('Ann'), h.texts('Ann')], [[], []]);
  h.wait(70);
  assert.deepEqual(h.gameFriends('Ann'), []);
  assert.equal(h.nk.friendCalls.length, calls, 'no block, and no copy');
  assert.equal(h.row('Ann'), undefined);
  assert.deepEqual(h.nk.sqlCalls.slice(from).filter((call) => call.sql.includes('user_edge')), [], 'the blocks are not read');
  // Then it goes on for one of them, in the middle of the game: within half a minute, and nothing on the list is lost.
  h.off.delete(h.id('Ann'));
  h.wait(36);
  h.pm('Ann', 'Cat', 'are you there');
  assert.deepEqual([h.texts('Ann'), h.texts('Cat')], [['system: Cat is currently offline.'], []]);
  assert.deepEqual(h.ignores('Ann'), ['Cat']);
  h.off.add(h.id('Ann'));
  h.wait(36);
  assert.deepEqual(h.ignores('Ann'), ['Cat'], 'and off again');
  h.unignore('Ann', 'Cat');
  assert.deepEqual([h.ignores('Ann'), h.texts('Ann')], [[], []]);
});

test('a switch that cannot be read stays as it was', () => {
  const h = hub('Ann', 'Ben');
  h.plaza.block('Ben', 'Ann');
  h.join('Ann');
  h.join('Ben');
  h.down.add('switch');
  h.wait(36);
  h.pm('Ann', 'Ben', 'one');
  assert.deepEqual([h.texts('Ann'), h.texts('Ben')], [['system: Ben is currently offline.'], []]);
  // And nobody is switched on by a fault.
  const other = hub('Ann', 'Ben');
  other.saved('Ann', { ignores: ['Ben'] });
  other.down.add('switch');
  other.join('Ann');
  assert.deepEqual([other.ignores('Ann'), other.blocks('Ann'), other.row('Ann')], [['Ben'], [], undefined]);
});

test('a host without viewOf plays as before', () => {
  const h = hub('Ann', 'Ben');
  h.plaza.block('Ben', 'Ann');
  const { host } = h.world(1).state as { host: { viewOf?: unknown } };
  const { viewOf } = host;
  delete host.viewOf;
  h.join('Ann');
  h.join('Ben');
  h.wait();
  h.pm('Ann', 'Ben', 'hello');
  assert.deepEqual(h.texts('Ben'), ['pm_in: hello']);
  host.viewOf = viewOf;
  assert.deepEqual(h.errors(), []);
});

assert.deepEqual(failed, [], `${failed.length} of ${cases} cases failed`);
console.log(`pb social ok (${cases} cases)`);
