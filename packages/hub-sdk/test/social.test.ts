// Friends, parties and party travel (docs/contracts/social-travel.md): the client in src/social.ts, and
// the flows of src/mock/social.ts that need an id the server makes. The single answers and refusals are
// in contract/social.json, checked by contract.test.ts.
import assert from 'node:assert/strict';
import { createHubSdk, type GameId, type HubSdk } from '../src/index';
import { HubSdkError } from '../src/errors';
import { SERVER_ONLY_GAME } from '../src/earnRules';
import { createMockHub, createMockRealtimeServer, type MockHub, type MockPage } from '../src/entry/mock';
import { createSocial, runPartyArrival, socialFromSdk, type HubSocial, type PartyArrival, type PartyGameAdapter, type PartyInvite, type PartyView, type SocialOptions } from '../src/entry/social';
import { mockArrival } from '../src/mock/social';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const COOP: GameId = 'sproto-coop-battle';
const FIGHTER: GameId = 'sproto-fighter';
const VERSIONS = { protocol: '3', fingerprint: 'abc' };

const codeOf = async (work: Promise<unknown>): Promise<string> => {
  try {
    await work;
    return 'ok';
  } catch (error) {
    return error instanceof HubSdkError ? error.code : `not a hub error: ${String(error)}`;
  }
};

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise((done) => setTimeout(done, 0));
}

/** A clock that only moves when the test says so. */
function handClock() {
  interface Timer {
    at: number;
    run: () => void;
  }
  let now = 0;
  let timers: Timer[] = [];
  const clear = (timer: unknown): void => void (timers = timers.filter((one) => one !== timer));
  return {
    now: () => now,
    set(run: () => void, ms: number): Timer {
      const timer = { at: now + ms, run };
      timers.push(timer);
      return timer;
    },
    clear,
    pending: () => timers.length,
    async advance(ms: number): Promise<void> {
      const end = now + ms;
      for (;;) {
        await settle();
        const next = timers.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        clear(next);
        now = next.at;
        next.run();
      }
      now = end;
    },
  };
}

/** A hub with a party of these people, the first of them the leader. All are friends of the leader. */
async function partyOf(...ids: string[]): Promise<{ hub: MockHub; at: (id: string) => HubSocial }> {
  const hub = createMockHub({ player: { id: ids[0]!, name: ids[0]! } });
  const pages = new Map(ids.map((id) => [id, hub.plaza(id).social]));
  const at = (id: string): HubSocial => pages.get(id)!;
  for (const id of ids.slice(1)) {
    hub.player(ids[0]).befriend(id);
    await at(ids[0]!).party.invite(id);
    const [invite] = await at(id).party.invites();
    await at(id).party.respond(invite!.inviteId, true);
  }
  return { hub, at };
}

async function enter(hub: MockHub, player: string, game: GameId, travel?: string, confirm?: boolean): Promise<MockPage> {
  return hub.page(game, { hash: await hub.enter(game, { player, travel, confirm }), device: player });
}

async function open(page: MockPage, game: GameId): Promise<{ sdk: HubSdk; social: HubSocial }> {
  const sdk = createHubSdk(page.env);
  await sdk.init(game);
  return { sdk, social: socialFromSdk(sdk)! };
}

/** A game that keeps the match ids it was told to join. */
function game(versions: Record<string, string> = VERSIONS): PartyGameAdapter & { joined: string[] } {
  const joined: string[] = [];
  return { joined, versions, join: async ({ matchId }) => void joined.push(matchId) };
}

const seatsOf = (party: PartyView | null): Record<string, string> =>
  Object.fromEntries((party?.travel?.seats ?? []).map((seat) => [seat.userId, seat.code ? `${seat.state}:${seat.code}` : seat.state]));

async function friends(): Promise<void> {
  const hub = createMockHub({ player: { id: 'ann', name: 'Ann' } });
  hub.player('bob').name = 'Bob';
  const ann = hub.plaza('ann').social;
  const socket = hub.realtime.connect({ userId: 'bob' });
  await socket.connect();
  const bob = createSocial({ rpc: hub.plaza('bob').rpc, realtime: socket });
  let news = 0;
  bob.onFriends(() => (news += 1));

  await ann.friends.add({ username: 'Bob' });
  await hub.realtime.flush();
  assert.equal(news, 1, 'the request arrives at once over the socket');
  assert.deepEqual((await bob.friends.list(2)).map((f) => f.username), ['Ann']);
  await bob.friends.add({ userId: 'ann' });
  assert.deepEqual((await ann.friends.list()).map((f) => [f.userId, f.state]), [['bob', 0]]);

  // The same calls over the socket, for games that hold a HubRealtime.
  assert.deepEqual((await socket.friends.list(0)).map((f) => f.userId), ['ann']);
  assert.equal(await codeOf(socket.friends.add({ userId: 'nobody' })), 'not_found');
  // Without any RPCs, as an older hub answers over a socket.
  const older = createMockRealtimeServer().connect({ userId: 'bob' });
  await older.connect();
  assert.equal(await codeOf(older.friends.list()), 'unsupported');
  older.disconnect();
  const oldHub = createMockHub({ features: [] }).realtime.connect({ userId: 'bob' });
  await oldHub.connect();
  assert.equal(await codeOf(oldHub.friends.list()), 'unsupported');
  oldHub.disconnect();
  socket.disconnect();
}

/** What the blocked person gets must be what an ignored person gets, call by call. */
async function blockedPersonCannotTell(): Promise<void> {
  async function story(block: boolean): Promise<unknown[]> {
    const hub = createMockHub({ player: { id: 'ann', name: 'Ann' } });
    // The mock makes an account when a test first names it.
    hub.player('ann');
    const bob = hub.plaza('bob');
    if (block) await hub.plaza('ann').social.friends.block('bob');
    const socket = hub.realtime.connect({ userId: 'bob' });
    await socket.connect();
    const pushes: number[] = [];
    socket.onNotification(({ code }) => pushes.push(code));
    const ask = (id: string, body: object): Promise<unknown> => bob.rpc(id, body).catch((error: HubSdkError) => ({ code: error.code, ...error.details }));
    const told = [
      await ask('friends.add', { userId: 'ann' }),
      await ask('friends.list', {}),
      await ask('friends.add', { userId: 'ann' }),
      await ask('party.invite', { userId: 'ann' }),
      await ask('friends.remove', { userId: 'ann' }),
      await ask('friends.list', {}),
      ((await ask('friends.add', { userId: 'ann' })) as { code: string }).code,
    ];
    await hub.realtime.flush();
    socket.disconnect();
    assert.equal((await hub.plaza('ann').social.friends.list(2)).length, 0);
    return [...told, pushes];
  }
  assert.deepEqual(await story(true), await story(false));

  // A friend who blocks you looks like a friend who removed you.
  async function lost(how: 'block' | 'remove'): Promise<unknown[]> {
    const hub = createMockHub({ player: { id: 'ann', name: 'Ann' } });
    hub.player('ann').befriend('bob');
    const bob = hub.plaza('bob').social;
    const socket = hub.realtime.connect({ userId: 'bob' });
    await socket.connect();
    const pushes: number[] = [];
    socket.onNotification(({ code }) => pushes.push(code));
    await hub.plaza('ann').social.friends[how]('bob');
    await hub.realtime.flush();
    socket.disconnect();
    const list = await bob.friends.list();
    return [pushes, list, await codeOf(bob.party.invite('ann')), await codeOf(bob.friends.add({ userId: 'ann' })), await bob.friends.list()];
  }
  assert.deepEqual(await lost('block'), await lost('remove'));

  // Bob asked while he was blocked. Ann unblocks him and asks him herself: friends at once, as if he had never been blocked.
  async function crossed(block: boolean): Promise<unknown[]> {
    const hub = createMockHub({ player: { id: 'ann', name: 'Ann' } });
    const ann = hub.plaza('ann').social;
    const bob = hub.plaza('bob').social;
    const socket = hub.realtime.connect({ userId: 'bob' });
    await socket.connect();
    const pushes: number[] = [];
    socket.onNotification(({ code }) => pushes.push(code));
    if (block) await ann.friends.block('bob');
    await bob.friends.add({ userId: 'ann' });
    if (block) await ann.friends.unblock('bob');
    const state = await ann.friends.add({ userId: 'bob' });
    await hub.realtime.flush();
    socket.disconnect();
    return [state, (await bob.friends.list()).map((f) => f.state), (await ann.friends.list()).map((f) => f.state), pushes];
  }
  assert.deepEqual(await crossed(true), await crossed(false));
  assert.deepEqual((await crossed(true)).slice(1, 3), [[0], [0]]);

  // While either of them blocks, it stays what it was.
  const hub = createMockHub({ player: { id: 'ann', name: 'Ann' } });
  const [ann, bob] = [hub.plaza('ann').social, hub.plaza('bob').social];
  await ann.friends.block('bob');
  await bob.friends.add({ userId: 'ann' });
  assert.equal(await codeOf(ann.friends.add({ userId: 'bob' })), 'blocked_by_you');
  assert.deepEqual((await bob.friends.list()).map((f) => f.state), [1]);
}

/** The leader learns who cannot come, and only that member why. Also when the trip does not start. */
async function whoCannotCome(): Promise<void> {
  const { hub, at } = await partyOf('ann', 'bob', 'cat');
  hub.advance(151_000);
  await hub.plaza('ann').rpc('social.beat', {});
  await hub.plaza('bob').rpc('social.beat', {});
  const refused = await at('ann').party.travel('nobu', { members: ['bob', 'cat'] }).catch((error: HubSdkError) => error);
  assert.ok(refused instanceof HubSdkError);
  assert.deepEqual([refused.code, refused.details?.userIds], ['members_unavailable', ['cat']]);
  assert.deepEqual((await at('cat').party.get())?.blocked, { game: 'nobu', code: 'away' });
  assert.equal((await at('ann').party.get())?.blocked, undefined);
  assert.equal((await at('bob').party.get())?.blocked, undefined);
}

/** Direct chat is closed on the live hub, so a game must not find it open here. */
async function noDirectChat(): Promise<void> {
  const hub = createMockHub({ player: { id: 'ann', name: 'Ann' } });
  hub.player('ann').befriend('bob');
  const socket = hub.realtime.connect({ userId: 'ann' });
  await socket.connect();
  assert.equal(await codeOf(socket.joinChat({ direct: 'bob' })), 'not_allowed');
  socket.disconnect();
}

async function invites(): Promise<void> {
  const { hub, at } = await partyOf('ann');
  hub.player('ann').befriend('bob');
  hub.player('ann').befriend('cat');
  const socket = hub.realtime.connect({ userId: 'bob' });
  await socket.connect();
  const bob = createSocial({ rpc: hub.plaza('bob').rpc, realtime: socket });
  const cat = hub.plaza('cat').social;
  const got: Record<string, PartyInvite[]> = { bob: [], cat: [] };
  const pushed: unknown[] = [];
  socket.onNotification(({ code, content }) => void (code === 1102 && pushed.push(content)));
  bob.onInvite((invite) => got.bob!.push(invite));
  cat.onInvite((invite) => got.cat!.push(invite));

  await at('ann').party.invite('bob');
  await at('ann').party.invite('cat');
  assert.equal(at('ann').party.current?.leaderId, 'ann', 'the first invite makes the party');
  await hub.realtime.flush();
  const [listed] = await hub.plaza('bob').social.party.invites();
  assert.deepEqual(got.bob, [listed], 'the push says what the list says');
  assert.deepEqual(pushed, [{ ...listed, from: 'ann', name: 'ann' }], 'in the words of the contract (§4.5), as the hub sends it');
  bob.start();
  cat.start();
  await settle();
  await bob.party.get();
  assert.deepEqual([got.bob!.length, got.cat!.length], [1, 1], 'once each, by push or by the next beat');
  bob.stop();
  cat.stop();
  socket.disconnect();

  // A no: ten minutes of peace. A yes to another party leaves the first one.
  await bob.party.respond(got.bob![0]!.inviteId, false);
  hub.advance(2 * MINUTE);
  assert.equal(await codeOf(at('ann').party.invite('bob')), 'rate_limited');
  assert.equal(await codeOf(bob.party.respond(got.bob![0]!.inviteId, true)), 'invite_invalid');
  const joined = await cat.party.respond(got.cat![0]!.inviteId, true);
  assert.deepEqual(joined!.members.map((m) => m.userId), ['ann', 'cat']);

  hub.player('dan').befriend('cat');
  const dan = hub.plaza('dan').social;
  await dan.party.invite('cat');
  const [second] = await cat.party.invites();
  hub.advance(11 * MINUTE);
  assert.equal(await codeOf(cat.party.respond(second!.inviteId, true)), 'invite_invalid', 'too late');
  assert.equal((await cat.party.get())?.members.length, 2, 'and the old party is still there');
}

/** Two members and one room, with the real SDK on both pages. Reloading leads to the same room. */
/** Ann is Lea's friend, and Bea has blocked them. No invite may tell Ann, or Lea, whatever comes first. */
async function invitesPastABlock(): Promise<void> {
  const { hub, at } = await partyOf('lea', 'bea');
  hub.player('lea').befriend('ann');
  const ann = hub.plaza('ann').social;
  const got: string[] = [];
  const gone: string[] = [];
  ann.onInvite(({ inviteId }) => got.push(inviteId));
  ann.onInviteGone((inviteId) => gone.push(inviteId));
  const invite = async (): Promise<number> => {
    hub.advance(2 * MINUTE);
    await at('lea').party.invite('ann');
    return (await ann.party.invites()).length;
  };
  assert.equal(await invite(), 1);
  await at('bea').friends.block('ann');
  assert.equal((await ann.party.invites()).length, 0, 'the one that waits goes away');
  assert.equal(gone.length, 1);
  assert.equal(await invite(), 0, 'and a new one never arrives');

  await at('bea').party.leave();
  assert.equal(await invite(), 1);
  hub.player('lea').befriend('bea');
  await at('lea').party.invite('bea');
  await at('bea').party.respond((await at('bea').party.invites())[0]!.inviteId, true);
  assert.equal((await ann.party.invites()).length, 0, 'it goes away when Bea comes back');
}

/** A page hears that an invite is over, however it ended. */
async function invitesThatEnd(): Promise<void> {
  const { hub, at } = await partyOf('ann');
  hub.player('ann').befriend('bob');
  const [tab, other] = [hub.plaza('bob').social, hub.plaza('bob').social];
  const gone: string[] = [];
  tab.onInviteGone((inviteId) => gone.push(inviteId));
  const invited = async (): Promise<string> => {
    hub.advance(11 * MINUTE);
    await at('ann').party.invite('bob');
    tab.start();
    await settle();
    tab.stop();
    return (await other.party.invites())[0]!.inviteId;
  };
  const beat = async (): Promise<string[]> => {
    tab.start();
    await settle();
    tab.stop();
    return gone.splice(0);
  };
  let id = await invited();
  assert.deepEqual(await beat(), [], 'still open');
  await other.party.respond(id, false);
  assert.deepEqual(await beat(), [id], 'answered in another tab');
  id = await invited();
  await tab.party.respond(id, false);
  assert.deepEqual(gone.splice(0), [id], 'answered here');
  assert.deepEqual(await beat(), [], 'and told once');
  id = await invited();
  await at('ann').party.leave();
  assert.deepEqual(await beat(), [id], 'the party is over');
}

/** An answer that left the hub before an invite was pushed does not end that invite. */
async function inviteDuringARead(): Promise<void> {
  let push: (code: number, content: unknown) => void = () => undefined;
  const answers: ((invites: PartyInvite[]) => void)[] = [];
  const social = createSocial({
    rpc: <T>() => new Promise<T>((done) => void answers.push((invites) => done({ party: null, invites } as T))),
    realtime: { onNotification: (heard: (note: { code: number; content: unknown }) => void) => { push = (code, content) => heard({ code, content }); return () => undefined; } } as unknown as Parameters<typeof createSocial>[0]['realtime'],
  });
  const news: string[] = [];
  social.onInvite(({ inviteId, from }) => news.push(`+${inviteId} ${from.userId} ${from.name}`));
  social.onInviteGone((inviteId) => news.push(`-${inviteId}`));
  const wire = { inviteId: 'i1', partyId: 'p1', from: 'ann', name: 'Ann', size: 1, expiresAt: 5 };
  const invite: PartyInvite = { ...wire, from: { userId: 'ann', name: 'Ann' } };
  void social.party.get();
  await settle();
  push(1102, wire);
  answers.shift()!([]);
  await settle();
  assert.deepEqual(news, ['+i1 ann Ann']);
  void social.party.get();
  await settle();
  answers.shift()!([invite]);
  await settle();
  assert.deepEqual(news, ['+i1 ann Ann'], 'once');
  // An answer from before the player's "no" still has the invite. It does not open again.
  void social.party.get();
  void social.party.get();
  await settle();
  const older = answers.shift()!;
  answers.shift()!([]);
  await settle();
  assert.deepEqual(news, ['+i1 ann Ann', '-i1']);
  older([invite]);
  await settle();
  void social.party.get();
  await settle();
  answers.shift()!([]);
  await settle();
  assert.deepEqual(news, ['+i1 ann Ann', '-i1'], 'over once');
  // A push that this page cannot read makes it ask.
  push(1102, { inviteId: 'i2' });
  await settle();
  answers.shift()!([{ ...invite, inviteId: 'i2' }]);
  await settle();
  assert.deepEqual(news.slice(1), ['-i1', '+i2 ann Ann']);
  // A read that sees the answer first, and then the answer: over once.
  void social.party.respond('i2', false);
  void social.party.get();
  await settle();
  answers.pop()!([]);
  await settle();
  answers.shift()!([]);
  await settle();
  assert.deepEqual(news.slice(3), ['-i2']);
}

/** Before a seat is taken over, the page hears what would end. */
async function takingASeatOver(): Promise<void> {
  const { hub, at } = await partyOf('ann', 'bob');
  const { travelId } = (await at('ann').party.travel(COOP)).travel!;
  const refusal = async (): Promise<unknown> => {
    try {
      return await hub.plaza('bob').rpc('portal.enter', { game: COOP, travel: travelId });
    } catch (error) {
      const { code, details } = error as HubSdkError;
      return details?.inUse === undefined ? code : `${code} ${String(details.inUse)}`;
    }
  };
  const hash = await hub.enter(COOP, { player: 'bob', travel: travelId });
  assert.equal(await refusal(), 'already_travelling false', 'nobody has used the ticket');
  const page = await open(hub.page(COOP, { hash, device: 'bob' }), COOP);
  assert.equal(await refusal(), 'already_travelling true');
  assert.deepEqual(await runPartyArrival(page.social, game()), { result: 'joined' });
  // Another game by now: that one would end.
  await open(await enter(hub, 'bob', 'nobu'), 'nobu');
  assert.equal(await refusal(), 'in_game');
}

async function smallAnswers(): Promise<void> {
  const { hub, at } = await partyOf('ann', 'bob');
  assert.equal((await at('bob').party.join('ann')).members.length, 2, 'into the party one is in: no change, and no refusal');
  const socket = hub.realtime.connect({ userId: 'ann' });
  await socket.connect();
  const ann = createSocial({ rpc: hub.plaza('ann').rpc, realtime: socket });
  hub.player('cat');
  await ann.friends.block('cat');
  await hub.realtime.flush();
  let news = 0;
  createSocial({ rpc: hub.plaza('ann').rpc, realtime: socket }).onFriends(() => (news += 1));
  await ann.friends.unblock('cat');
  await hub.realtime.flush();
  assert.equal(news, 1, 'another tab hears that a block is lifted');
  socket.disconnect();
}

async function travelTogether(): Promise<void> {
  const { hub, at } = await partyOf('ann', 'bob');
  hub.realtime.registerMatch<string[]>('sproto_coop', {
    init: (params) => ({ state: JSON.parse(params.roster!) as string[] }),
    joinAttempt: (roster, { userId }) => (roster.includes(userId) ? { accept: true } : { accept: false, reason: 'not_on_roster' }),
  });
  const travel = (await at('ann').party.travel(COOP)).travel!.travelId;
  const rooms: string[] = [];
  const adapterFor = (userId: string): PartyGameAdapter => ({
    versions: VERSIONS,
    async join({ matchId }) {
      const socket = hub.realtime.connect({ userId });
      await socket.connect();
      await socket.joinMatch({ matchId });
      rooms.push(matchId);
      socket.disconnect();
    },
  });

  const pages = { ann: await enter(hub, 'ann', COOP, travel), bob: await enter(hub, 'bob', COOP, travel) };
  for (const [id, page] of Object.entries(pages)) {
    const { social } = await open(page, COOP);
    assert.deepEqual(await runPartyArrival(social, adapterFor(id)), { result: 'joined' });
  }
  const { social: again } = await open(pages.bob.reload(), COOP);
  assert.deepEqual(await runPartyArrival(again, adapterFor('bob')), { result: 'joined' });
  assert.equal(rooms.length, 3);
  assert.equal(new Set(rooms).size, 1, 'one room, also after a reload');
  assert.deepEqual(seatsOf(await at('ann').party.get()), { ann: 'joined', bob: 'joined' });
  assert.equal(await codeOf(adapterFor('eve').join({ matchId: rooms[0]! } as never)), 'match_rejected:not_on_roster');

  // The trip is closed and the room still runs: whoever was in it can come back, and nobody else.
  await at('ann').party.cancelTravel();
  assert.equal(at('ann').party.current!.travel?.travelId, travel, 'so the plaza offers "Rejoin"');
  await at('ann').party.travel('nobu');
  await at('ann').party.cancelTravel();
  assert.equal(at('ann').party.current!.travel?.travelId, travel, 'also after another trip came to nothing');
  assert.equal(await codeOf(hub.enter(COOP, { player: 'bob', travel })), 'already_travelling');
  const { social: back } = await open(await enter(hub, 'bob', COOP, travel, true), COOP);
  assert.deepEqual(await runPartyArrival(back, adapterFor('bob')), { result: 'joined' });
}

async function kicked(): Promise<void> {
  const { hub, at } = await partyOf('ann', 'bob', 'cat');
  const old = await open(await enter(hub, 'bob', 'nobu'), 'nobu');
  const travel = (await at('ann').party.travel(COOP)).travel!.travelId;

  // Before the entry: refused, and the game they are in goes on.
  await at('ann').party.kick('bob');
  assert.equal(await codeOf(hub.enter(COOP, { player: 'bob', travel, confirm: true })), 'not_on_travel');
  assert.equal(await codeOf(old.social.friends.list()), 'ok');

  // While the page loads: no room for them, and the others have theirs.
  const cat = await open(await enter(hub, 'cat', COOP, travel), COOP);
  await at('ann').party.kick('cat');
  assert.deepEqual(await runPartyArrival(cat.social, game()), { result: 'failed', code: 'removed' });
  const ann = await open(await enter(hub, 'ann', COOP, travel), COOP);
  const found = await ann.social.arrival(VERSIONS);
  assert.deepEqual([found!.state, found!.seats.map((seat) => seat.userId)], ['ready', ['ann']]);

  // "I am in the room", before there is one, does not save a seat from the kick.
  const other = await partyOf('ann', 'bob');
  const trip = (await other.at('ann').party.travel(COOP)).travel!.travelId;
  const bob = await open(await enter(other.hub, 'bob', COOP, trip), COOP);
  assert.equal(await codeOf(bob.social.arrived(trip, { ok: true })), 'not_on_travel');
  assert.equal(seatsOf(await other.at('ann').party.get()).bob, 'entered');
  await other.at('ann').party.kick('bob');
  assert.equal((await bob.social.arrival(VERSIONS))!.code, 'removed');
  assert.equal(await codeOf(other.hub.enter(COOP, { player: 'bob', travel: trip, confirm: true })), 'not_on_travel');
  const alone = await open(await enter(other.hub, 'ann', COOP, trip), COOP);
  assert.deepEqual((await alone.social.arrival(VERSIONS))!.seats.map((seat) => seat.userId), ['ann']);

  // A new invite forgives the kick.
  hub.advance(MINUTE);
  await at('ann').party.invite('bob');
  assert.equal((await at('bob').party.invites()).length, 1);

  // Out of the party while in the room: they play on there, and nothing offers the way back in.
  const last = await partyOf('ann', 'bob', 'cat');
  const third = (await last.at('ann').party.travel(COOP)).travel!.travelId;
  const inRoom = await open(await enter(last.hub, 'bob', COOP, third), COOP);
  assert.deepEqual(await runPartyArrival(inRoom.social, game()), { result: 'joined' });
  await last.at('ann').party.kick('bob');
  assert.equal((await inRoom.social.arrival(VERSIONS))!.state, 'ready');
  last.hub.advance(MINUTE);
  await last.at('ann').party.invite('bob');
  await last.at('bob').party.respond((await last.at('bob').party.invites())[0]!.inviteId, true);
  assert.deepEqual((await last.at('bob').party.get())!.travel!.seats.find((seat) => seat.userId === 'bob'), { userId: 'bob', state: 'failed', code: 'removed' });
  assert.equal(await codeOf(last.hub.enter(COOP, { player: 'bob', travel: third, confirm: true })), 'not_on_travel');
  assert.equal(await codeOf(last.at('bob').party.stay(third)), 'not_on_travel');
  await last.at('ann').party.cancelTravel();
  assert.equal((await last.at('bob').party.get())!.travel, null);
}

/** A trip never ends a game that is being played, unless the player says so. */
async function inAGame(): Promise<void> {
  const { hub, at } = await partyOf('ann', 'bob');
  const playing = await open(await enter(hub, 'bob', 'nobu'), 'nobu');
  playing.social.start();
  await settle();
  const travel = (await at('ann').party.travel(COOP)).travel!.travelId;
  assert.equal(await codeOf(hub.enter(COOP, { player: 'bob', travel })), 'in_game');
  assert.equal((await playing.sdk.earnTickets(5, 'level_end', 'k1')).balance, 5, 'the run and its reward go on');
  assert.equal(seatsOf(await at('bob').party.get()).bob, 'held');

  const { social } = await open(await enter(hub, 'bob', COOP, travel, true), COOP);
  assert.equal((await social.arrival(VERSIONS))!.state, 'ready');
  assert.equal(await codeOf(playing.social.friends.list()), 'session_closed');
  playing.social.stop();

  // A page that sent beats and then stopped is not being played.
  const quiet = await partyOf('ann', 'bob');
  const left = await open(await enter(quiet.hub, 'bob', 'nobu'), 'nobu');
  left.social.start();
  await settle();
  left.social.stop();
  quiet.hub.advance(3 * MINUTE);
  quiet.at('ann').start();
  quiet.at('bob').start();
  await settle();
  const leader = (await quiet.at('ann').party.get())!.leaderId;
  const next = (await quiet.at(leader).party.travel(COOP)).travel!.travelId;
  assert.equal(await codeOf(quiet.hub.enter(COOP, { player: 'bob', travel: next })), 'ok');
  for (const id of ['ann', 'bob']) quiet.at(id).stop();

  // A game on an older SDK sends no beats: it counts as being played for two hours.
  const old = await partyOf('ann', 'bob');
  await open(await enter(old.hub, 'bob', 'nobu'), 'nobu');
  const later = async (ms: number): Promise<string> => {
    old.hub.advance(ms);
    for (const id of ['ann', 'bob']) await old.hub.plaza(id).rpc('social.beat');
    const { party } = await old.hub.plaza('ann').rpc<{ party: PartyView }>('party.get');
    const trip = (await old.at(party.leaderId).party.travel(COOP)).travel!.travelId;
    return codeOf(old.hub.enter(COOP, { player: 'bob', travel: trip }));
  };
  for (const minutes of [29, 29, 29, 29]) assert.equal(await later(minutes * MINUTE), 'in_game');
  assert.equal(await later(5 * MINUTE), 'ok');
}

async function tripsThatDoNotHappen(): Promise<void> {
  const { hub, at } = await partyOf('ann', 'bob');
  const trip = async (to: GameId): Promise<string> => (await at('ann').party.travel(to)).travel!.travelId;

  // Cancelled before the entry; cancelled on the way, with and without a room.
  let travel = await trip(COOP);
  await at('ann').party.cancelTravel();
  assert.equal(at('ann').party.current!.travel, null);
  assert.equal(await codeOf(hub.enter(COOP, { player: 'bob', travel })), 'travel_closed');
  travel = await trip(COOP);
  const early = await open(await enter(hub, 'bob', COOP, travel), COOP);
  await at('ann').party.cancelTravel();
  assert.deepEqual(await runPartyArrival(early.social, game()), { result: 'none' }, 'no room yet: the normal menu');
  travel = await trip(COOP);
  const late = await open(await enter(hub, 'bob', COOP, travel, true), COOP);
  const coming = async () => (await late.social.arrival(VERSIONS))!.seats.map((seat) => seat.userId).sort();
  assert.ok((await coming()).includes('ann'));
  await at('ann').party.cancelTravel();
  assert.deepEqual(await coming(), ['bob'], 'whoever has not entered is not coming any more');
  assert.deepEqual(await runPartyArrival(late.social, game()), { result: 'joined' }, 'a room that runs is not touched');

  // Two players needed, and one stays.
  travel = await trip(FIGHTER);
  await at('bob').party.stay(travel);
  assert.notEqual(at('bob').party.current!.travel?.travelId, travel, 'only their last room, which still runs, is on offer');
  assert.equal(await codeOf(hub.enter(FIGHTER, { player: 'ann', travel })), 'travel_closed');
  travel = await trip(FIGHTER);
  const alone = await open(await enter(hub, 'ann', FIGHTER, travel), FIGHTER);
  await at('bob').party.stay(travel);
  // The server compares the version that the page's HELLO carries, so a page has to name it.
  assert.deepEqual(await runPartyArrival(alone.social, game({})), { result: 'failed', code: 'version_mismatch' });
  assert.deepEqual(await runPartyArrival(alone.social, game({ sim: '7' })), { result: 'failed', code: 'party_too_small' });
  // The plaza cannot choose a circuit, so the server takes none. Arcade's level is the only option there is.
  assert.equal(await codeOf(at('ann').party.travel('sproto-racer', { options: { courseId: 'reef' } })), 'bad_options');
  assert.equal(await codeOf(at('ann').party.travel('sproto-arcade', { options: { level: 15 } })), 'bad_options');
  assert.equal(await codeOf(at('ann').party.travel('sproto-arcade', { options: { level: 14 } })), 'ok');
  await at('bob').party.leave();
  assert.equal(await codeOf(at('ann').party.travel(FIGHTER)), 'party_too_small');

  // The wrong game, and ten minutes.
  travel = await trip(COOP);
  assert.equal(await codeOf(hub.enter('nobu', { player: 'ann', travel, confirm: true })), 'travel_wrong_game');
  hub.advance(10 * MINUTE);
  assert.equal(await codeOf(hub.enter(COOP, { player: 'ann', travel, confirm: true })), 'travel_closed');
}

async function eighteenPlus(): Promise<void> {
  const { hub, at } = await partyOf('ann', 'bob');
  const travel = (await at('ann').party.travel(SERVER_ONLY_GAME)).travel!.travelId;
  assert.equal(await codeOf(hub.enter(SERVER_ONLY_GAME, { player: 'ann', travel })), 'mature_required');
  hub.player('ann').matureOk = true;
  const { social } = await open(await enter(hub, 'ann', SERVER_ONLY_GAME, travel), SERVER_ONLY_GAME);
  assert.equal(await codeOf(social.arrival()), 'version_mismatch', 'a world has versions too');
  assert.equal((await social.arrival({ proto: '1', sim: 'abc' }))!.room, 'world');
  social.start();
  await settle();
  social.stop();
  const seenBy = async (id: string): Promise<unknown> => (await at(id).friends.list(0))[0]?.place;
  assert.deepEqual(await seenBy('bob'), { where: 'game', joinable: false }, 'without the name of the game');
  hub.player('bob').matureOk = true;
  assert.deepEqual(await seenBy('bob'), { where: 'game', game: SERVER_ONLY_GAME, joinable: false });
  await at('ann').setPrefs({ presence: 'nobody' });
  assert.deepEqual(await seenBy('bob'), { where: 'offline', joinable: false });
}

/** Versions are compared before anyone joins. A page that is out of date can reload and try again. */
async function outOfDate(): Promise<void> {
  const { hub, at } = await partyOf('ann', 'bob');
  const travel = (await at('ann').party.travel(COOP)).travel!.travelId;
  const ann = await open(await enter(hub, 'ann', COOP, travel), COOP);
  assert.deepEqual(await runPartyArrival(ann.social, game()), { result: 'joined' });
  const page = await enter(hub, 'bob', COOP, travel);
  const stale = await open(page, COOP);
  const old = game({ ...VERSIONS, fingerprint: 'old' });
  assert.deepEqual(await runPartyArrival(stale.social, old), { result: 'failed', code: 'version_mismatch' });
  assert.deepEqual(old.joined, []);
  assert.equal(seatsOf(await at('ann').party.get()).bob, 'entered:version_mismatch');
  const fresh = await open(page.reload(), COOP);
  assert.deepEqual(await runPartyArrival(fresh.social, game()), { result: 'joined' });
  assert.equal(seatsOf(await at('ann').party.get()).bob, 'joined');
}

/** An empty room that is gone is replaced, three rooms at most. One that someone was in is not. */
async function roomsThatClose(): Promise<void> {
  for (const wasIn of [false, true]) {
    const { hub, at } = await partyOf('ann', 'bob');
    hub.realtime.registerMatch('sproto_coop', { init: () => ({ state: null }), loop: (_state, _messages, room) => room.end() });
    const travel = (await at('ann').party.travel(COOP)).travel!.travelId;
    const { social } = await open(await enter(hub, 'ann', COOP, travel), COOP);
    const ids = new Set<string>();
    for (let room = 1; room <= (wasIn ? 1 : 3); room += 1) {
      ids.add((await social.arrival(VERSIONS))!.matchId!);
      if (wasIn) await social.arrived(travel, { ok: true });
      hub.realtime.tick();
    }
    assert.equal(ids.size, wasIn ? 1 : 3);
    const end = await social.arrival(VERSIONS);
    assert.deepEqual([end!.state, end!.code], ['ended', 'room_ended']);
  }
}

async function timePasses(): Promise<void> {
  const { hub, at } = await partyOf('ann', 'bob', 'cat');
  const bob = async (): Promise<PartyView | null> => (await hub.plaza('bob').rpc<{ party: PartyView | null }>('social.beat')).party;
  hub.advance(2 * MINUTE);
  await bob();
  hub.advance(MINUTE);
  let party = await bob();
  assert.equal(party!.leaderId, 'bob', 'the leader is away, and the next one who is here leads');
  assert.deepEqual(party!.members.map((m) => m.state), ['away', 'here', 'away']);
  hub.advance(26 * MINUTE);
  assert.equal((await bob())!.members.length, 3, 'being away does not cost the place');
  hub.advance(2 * MINUTE);
  party = await bob();
  assert.deepEqual(party!.members.map((m) => m.userId), ['bob'], 'half an hour does');
  hub.advance(31 * MINUTE);
  assert.equal(await at('bob').party.get(), null, 'a party of one closes');

  // The leader leaves while everyone else is away: the longest-standing member follows.
  const asleep = await partyOf('ann', 'bob', 'cat');
  asleep.hub.advance(5 * MINUTE);
  await asleep.at('ann').party.leave();
  assert.equal((await asleep.at('cat').party.get())!.leaderId, 'bob');

  // In a game that sends no beats, the place lasts for two hours.
  const long = await partyOf('ann', 'bob');
  await open(await enter(long.hub, 'bob', 'nobu'), 'nobu');
  for (let i = 0; i < 4; i += 1) {
    long.hub.advance(29 * MINUTE);
    await long.hub.plaza('ann').rpc('social.beat');
  }
  assert.equal((await long.at('ann').party.get())!.members.length, 2);
  long.hub.advance(10 * MINUTE);
  await long.hub.plaza('ann').rpc('social.beat');
  assert.equal((await long.at('ann').party.get())!.members.length, 1);
}

async function olderHub(): Promise<void> {
  const hub = createMockHub({ features: [] });
  const { social } = await open(await enter(hub, 'player-1', 'nobu'), 'nobu');
  const opened = hub.calls().length;
  assert.deepEqual(await runPartyArrival(social, game()), { result: 'none' });
  assert.deepEqual(hub.calls().slice(opened).map(({ rpc }) => rpc), ['party.arrival']);
  assert.equal(await codeOf(social.friends.list()), 'unsupported');
  assert.equal(await codeOf(social.party.get()), 'unsupported');
  social.start();
  await settle();
  assert.deepEqual(hub.calls().slice(opened).map(({ rpc }) => rpc), ['party.arrival', 'profile.get'], 'one question about a trip, and the list is read once more');
  assert.equal(socialFromSdk(createHubSdk(hub.page('nobu').env)), null, 'no session, no friends');

  // `init` lost its profile, so the SDK knows of no feature. One more read, and the party still meets.
  const trip = await mockArrival({ game: COOP, size: 2 });
  trip.hub.fail('profile.get', 'offline');
  const unlucky = await open(trip.page, COOP);
  assert.equal(unlucky.sdk.supports!('party.v1'), false);
  assert.deepEqual(await runPartyArrival(unlucky.social, game()), { result: 'joined' });
}

async function arrivalsForAGamesTests(): Promise<void> {
  const told = async (state: PartyArrival['state']): Promise<PartyArrival | null> => {
    const trip = await mockArrival({ game: COOP, size: 3, state });
    assert.equal(trip.others.length, 2);
    return (await open(trip.page, COOP)).social.arrival(VERSIONS);
  };
  const ready = await told('ready');
  assert.ok(ready!.matchId);
  assert.deepEqual(ready!.seats[1], { userId: 'player-2', name: 'Player 2' });
  assert.equal((await told('wait'))!.retryMs, 500);
  assert.equal((await told('solo'))!.state, 'solo');
  assert.equal((await told('ended'))!.code, 'room_ended');
  await assert.rejects(mockArrival({ game: FIGHTER, size: 3 }), (error) => error instanceof HubSdkError && error.code === 'party_too_large');
}

/** Every row of §3.2, from a hub that answers by a script. */
async function arrivalRules(): Promise<void> {
  const base: PartyArrival = { travelId: 't1', game: COOP, room: 'private', state: 'ready', matchId: 'm1', leaderId: 'ann', seats: [], options: {} };
  /** `silence`: a request that nobody ever answers. A number: seconds until the hub answers with `base`. */
  type Answer = PartyArrival | null | Error | 'silence' | number;
  const never = new Promise<never>(() => undefined);
  /** The last answer repeats. `listed`: whether the page's own list has parties, or an error or silence when it cannot be read. */
  async function play(answers: Answer[], joins: (Error | null | 'silence')[] = [null], ms = 100 * SECOND, lost = false, listed?: boolean | Error | 'silence') {
    const clock = handClock();
    const reports: unknown[] = [];
    let asked = 0;
    let tried = 0;
    const social = createSocial({
      async rpc<T>(id: string, body: object): Promise<T> {
        if (id === 'party.arrived') {
          reports.push(body);
          return lost ? never : ({ ok: true } as T);
        }
        assert.equal(id, 'party.arrival');
        const answer = answers[Math.min(asked++, answers.length - 1)]!;
        if (answer instanceof Error) throw answer;
        if (answer === 'silence') return never;
        if (typeof answer === 'number') await new Promise<void>((done) => void clock.set(done, answer * SECOND));
        return { arrival: typeof answer === 'number' ? base : answer } as T;
      },
      ...(listed === undefined ? {} : {
        supports() {
          if (listed instanceof Error) throw listed;
          return listed === 'silence' ? never : listed;
        },
      }),
    });
    let doneAt = -1;
    const work = runPartyArrival(social, {
      versions: VERSIONS,
      async join() {
        const error = joins[Math.min(tried++, joins.length - 1)];
        if (error === 'silence') return never;
        if (error) throw error;
      },
    }, clock).then((result) => {
      doneAt = clock.now();
      return result;
    });
    await clock.advance(ms);
    return { result: await work, reports, asked, tried, seconds: doneAt / SECOND };
  }
  const refused = (code: string, status?: number): HubSdkError => new HubSdkError(code, code, status);
  const wait: PartyArrival = { ...base, state: 'wait', matchId: undefined, retryMs: 500 };
  const ok = { travelId: 't1', ok: true };
  const no = (code: string): object => ({ travelId: 't1', ok: false, code });

  assert.deepEqual((await play([null])).result, { result: 'none' });
  assert.deepEqual((await play([{ ...base, state: 'solo' }])).result, { result: 'solo' });
  assert.deepEqual((await play([{ ...base, state: 'ended', code: 'removed' }])).result, { result: 'failed', code: 'removed' });
  let run = await play([wait, wait, base]);
  assert.deepEqual([run.result, run.reports, run.seconds], [{ result: 'joined' }, [ok], 1]);
  for (const error of [refused('room_failed'), refused('timeout'), refused('rate_limited'), refused('rpc_failed', 503), refused('unsupported'), new TypeError('Failed to fetch')]) {
    run = await play([error, base]);
    assert.deepEqual([run.result, run.seconds], [{ result: 'joined' }, 2], error.message);
  }
  for (const code of ['version_mismatch', 'session_closed', 'game_unavailable']) {
    run = await play([refused(code)]);
    assert.deepEqual([run.result, run.asked, run.reports], [{ result: 'failed', code }, 1, []]);
  }
  // A switch that is off at this moment, all the time: the trip is not known, so there is nothing to report.
  run = await play([refused('unsupported')]);
  assert.deepEqual([run.result, run.asked, run.reports, run.seconds], [{ result: 'failed', code: 'room_failed' }, 15, [], 30]);
  // A hub that does not have parties is asked once.
  run = await play([refused('rpc_failed', 404)]);
  assert.deepEqual([run.result, run.asked, run.reports], [{ result: 'none' }, 1, []]);
  // The page's list has no parties: the hub could not read the switch when the page loaded. The others are waiting, so the hub is asked.
  run = await play([refused('rpc_failed', 500), refused('rpc_failed', 500), base], [null], undefined, false, false);
  assert.deepEqual([run.result, run.reports, run.seconds], [{ result: 'joined' }, [ok], 4]);
  // When the hub answers, whoever came alone does not wait, and neither does anybody while parties are switched off.
  // A refusal that names no trip says nothing about a party either.
  for (const answer of [null, refused('unsupported'), refused('rpc_failed', 404), refused('session_closed'), refused('wrong_scope')]) {
    run = await play([answer], [null], undefined, false, false);
    assert.deepEqual([run.result, run.asked, run.reports, run.seconds], [{ result: 'none' }, 1, [], 0], String(answer));
  }
  // When it does not answer, a page without parties in its list gives up after three tries, and says nothing about a room.
  for (const answer of [new TypeError('Failed to fetch'), refused('rpc_failed', 503), refused('timeout')]) {
    run = await play([answer], [null], undefined, false, false);
    assert.deepEqual([run.result, run.asked, run.reports, run.seconds], [{ result: 'none' }, 3, [], 4], answer.message);
  }
  run = await play(['silence'], [null], undefined, false, false);
  assert.deepEqual([run.result, run.asked, run.reports, run.seconds], [{ result: 'none' }, 1, [], 6]);
  run = await play([new TypeError('Failed to fetch'), 'silence'], [null], undefined, false, false);
  assert.deepEqual([run.result, run.asked, run.reports, run.seconds], [{ result: 'none' }, 2, [], 6]);
  run = await play([5], [null], undefined, false, false);
  assert.deepEqual([run.result, run.reports, run.seconds], [{ result: 'joined' }, [ok], 5], 'a slow answer still counts');
  // Three refusals only go to a player with a seat, who waits like any other or reads what is wrong.
  for (const code of ['version_mismatch', 'game_unavailable']) {
    run = await play([refused(code)], [null], undefined, false, false);
    assert.deepEqual([run.result, run.asked], [{ result: 'failed', code }, 1]);
  }
  run = await play([refused('room_failed'), ...Array.from({ length: 4 }, () => new TypeError('Failed to fetch')), base], [null], undefined, false, false);
  assert.deepEqual([run.result, run.reports, run.seconds], [{ result: 'joined' }, [ok], 10]);
  run = await play([wait, new TypeError('Failed to fetch')], [null], undefined, false, false);
  assert.deepEqual([run.result, run.reports, run.seconds], [{ result: 'failed', code: 'room_failed' }, [no('room_failed')], 30]);
  // With parties in the list, or while nobody can read the list, the party may be waiting: the whole 30 s.
  for (const list of [true, refused('rpc_failed', 503), 'silence'] as const) {
    run = await play([new TypeError('Failed to fetch')], [null], undefined, false, list);
    assert.deepEqual([run.result, run.reports, run.seconds], [{ result: 'failed', code: 'room_failed' }, [], 30], String(list));
    // Not a moment is lost over the list, also when it hangs.
    run = await play([6.5], [null], undefined, false, list);
    assert.deepEqual([run.result, run.asked, run.reports, run.seconds], [{ result: 'joined' }, 1, [ok], 6.5], String(list));
    run = await play([...Array.from({ length: 5 }, () => new TypeError('Failed to fetch')), base], [null], undefined, false, list);
    assert.deepEqual([run.result, run.reports, run.seconds], [{ result: 'joined' }, [ok], 10], String(list));
    run = await play([refused('session_closed')], [null], undefined, false, list);
    assert.deepEqual([run.result, run.asked, run.seconds], [{ result: 'failed', code: 'session_closed' }, 1, 0], String(list));
  }
  run = await play([wait]);
  assert.deepEqual([run.result, run.reports, run.seconds], [{ result: 'failed', code: 'room_failed' }, [no('room_failed')], 30]);
  run = await play([new TypeError('Failed to fetch')]);
  assert.deepEqual([run.result, run.reports, run.seconds], [{ result: 'failed', code: 'room_failed' }, [], 30]);
  // It ends in time, whatever stays without an answer.
  run = await play(['silence']);
  assert.deepEqual([run.result, run.reports, run.seconds], [{ result: 'failed', code: 'room_failed' }, [], 30]);
  run = await play([wait, wait, 'silence']);
  assert.deepEqual([run.result, run.reports, run.seconds], [{ result: 'failed', code: 'room_failed' }, [no('room_failed')], 30]);
  run = await play([{ ...wait, retryMs: 29_000 }]);
  assert.deepEqual([run.asked, run.seconds], [2, 30], 'the last wait is cut short too');
  run = await play([base], ['silence']);
  assert.deepEqual([run.result, run.reports, run.seconds], [{ result: 'failed', code: 'timeout' }, [no('timeout')], 60]);
  run = await play([base], [null], undefined, true);
  assert.deepEqual([run.result, run.reports, run.seconds], [{ result: 'joined' }, [ok], 2], 'in the room, and the report hangs');

  // The last match lets go of the player after a few seconds, or not in time.
  const busy = refused('match_rejected:already_in_match');
  run = await play([base], [busy, busy, busy, null]);
  assert.deepEqual([run.result, run.reports, run.seconds], [{ result: 'joined' }, [ok], 6]);
  run = await play([base], [busy]);
  assert.deepEqual([run.result, run.reports, run.seconds], [{ result: 'failed', code: 'already_in_match' }, [no('already_in_match')], 20]);
  // The connection was lost on the way into the room. The seat is still there, for as long as the room waits.
  for (const code of ['rt_disconnected', 'rt_timeout', 'rt_connect_failed', 'rt_closed', 'timeout', 'rate_limited']) {
    run = await play([base], [refused(code), refused(code), null]);
    assert.deepEqual([run.result, run.tried, run.reports, run.seconds], [{ result: 'joined' }, 3, [ok], 4], code);
  }
  run = await play([base], [new TypeError('Failed to fetch'), null]);
  assert.deepEqual([run.result, run.reports, run.seconds], [{ result: 'joined' }, [ok], 2]);
  run = await play([base], [refused('rt_disconnected')]);
  assert.deepEqual([run.result, run.reports, run.seconds], [{ result: 'failed', code: 'rt_disconnected' }, [no('rt_disconnected')], 58], 'no try starts when the room has stopped waiting');
  run = await play([base], [...Array.from({ length: 12 }, () => refused('rt_timeout')), busy, busy, null]);
  assert.deepEqual([run.result, run.seconds], [{ result: 'joined' }, 28], 'the wait for the last match starts with its first answer');
  // The room closed just before this page came. The seat is not given up: the hub opens another room, or says it is over.
  for (const code of ['match_rejected:match_ended', 'match_not_found']) {
    run = await play([base, wait, { ...base, matchId: 'm2' }], [refused(code), null]);
    assert.deepEqual([run.result, run.tried, run.reports, run.seconds], [{ result: 'joined' }, 2, [ok], 2.5], code);
    run = await play([base, { ...base, state: 'ended', code: 'room_ended' }], [refused(code)]);
    assert.deepEqual([run.result, run.tried, run.reports, run.seconds], [{ result: 'failed', code: 'room_ended' }, 1, [], 2], code);
    run = await play([base], [refused(code)]);
    assert.deepEqual([run.result, run.reports, run.seconds], [{ result: 'failed', code: 'room_failed' }, [no('room_failed')], 30], code);
  }
  run = await play([base], [refused('match_rejected:full')]);
  assert.deepEqual([run.result, run.tried], [{ result: 'failed', code: 'full' }, 1]);
  run = await play([base], [new Error('<b>Something</b> broke')]);
  assert.deepEqual([run.result, run.reports, run.seconds], [{ result: 'failed', code: 'failed' }, [no('failed')], 58], 'an unknown error is never passed on as text');
}

async function heartbeat(): Promise<void> {
  const clock = handClock();
  const fine = (): object => ({ rev: 0, party: null, invites: 0, requests: 0, nextMs: 45_000 });
  let answer: () => object | Promise<object> = fine;
  const beats: [number, object][] = [];
  let listed = true;
  let supports = (): boolean | Promise<boolean> => listed;
  const socket = { heard: new Set<(news: { code: number; content: unknown }) => void>() };
  const page = (): HubSocial => createSocial({
    timers: clock,
    supports: () => supports(),
    realtime: {
      onNotification(cb: (news: { code: number; content: unknown }) => void) {
        socket.heard.add(cb);
        return () => void socket.heard.delete(cb);
      },
    } as unknown as SocialOptions['realtime'],
    async rpc<T>(id: string, body: object): Promise<T> {
      if (id === 'social.beat') beats.push([clock.now() / SECOND, body]);
      return (await answer()) as T;
    },
  });
  const social = page();
  let friendNews = 0;
  social.onFriends(() => (friendNews += 1));

  let visible = 'visible';
  const heard = new Set<() => void>();
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      get visibilityState() {
        return visible;
      },
      addEventListener: (_: string, run: () => void) => heard.add(run),
      removeEventListener: (_: string, run: () => void) => heard.delete(run),
    },
  });
  const show = (state: string): void => {
    visible = state;
    heard.forEach((run) => run());
  };

  social.start({ shard: 'hub-1' });
  await clock.advance(100 * SECOND);
  assert.deepEqual(beats.splice(0), [[0, { shard: 'hub-1' }], [45, { shard: 'hub-1' }], [90, { shard: 'hub-1' }]]);
  show('visible');
  await settle();
  assert.equal(beats.length, 0, 'the last beat is new enough');
  social.start({ shard: 'hub-2' });
  await settle();
  assert.deepEqual(beats.splice(0), [[100, { shard: 'hub-2' }]], 'another instance is told at once');
  assert.equal(clock.pending(), 1, 'and there is still one heartbeat');

  // A lost beat waits for the next one. A count that changed is news.
  answer = () => {
    throw new TypeError('Failed to fetch');
  };
  await clock.advance(45 * SECOND);
  answer = () => ({ rev: 0, party: null, invites: 0, requests: 2, nextMs: 45_000 });
  await clock.advance(45 * SECOND);
  assert.deepEqual([beats.splice(0).length, friendNews], [2, 1]);

  // One answer from a hub whose switch was off, or could not be read, at that moment. The next beat is sent all the same.
  answer = () => {
    throw new HubSdkError('unsupported', 'unsupported');
  };
  await clock.advance(45 * SECOND);
  answer = () => ({ rev: 0, party: null, invites: 0, requests: 3, nextMs: 45_000 });
  await clock.advance(45 * SECOND);
  assert.deepEqual([beats.splice(0).length, friendNews, clock.pending()], [2, 2, 1]);

  // An access token that is too old, and a renewal that failed for a moment. The login is still good.
  answer = () => {
    throw new HubSdkError('rpc_failed', '{"code":16,"message":"Auth token invalid"}', 401);
  };
  await clock.advance(45 * SECOND);
  answer = fine;
  await clock.advance(45 * SECOND);
  assert.deepEqual([beats.splice(0).length, clock.pending()], [2, 1]);

  // The page read its list again while the hub could not read the switch: no friends in it. The hub is asked all the same.
  listed = false;
  await clock.advance(90 * SECOND);
  assert.deepEqual([beats.splice(0).length, clock.pending()], [2, 1]);

  // Not even "no such function" ends it for a page that had friends: the hub is being replaced.
  answer = () => {
    throw new HubSdkError('rpc_failed', 'RPC function not found', 404);
  };
  await clock.advance(45 * SECOND);
  answer = fine;
  await clock.advance(45 * SECOND);
  assert.deepEqual([beats.splice(0).length, clock.pending()], [2, 1]);

  // The page was frozen with a beat on its way. It beats as soon as it is back, and there is still one heartbeat.
  const late: ((news: object) => void)[] = [];
  answer = () => new Promise((done) => late.push(done));
  await clock.advance(45 * SECOND);
  show('hidden');
  await clock.advance(100 * SECOND);
  answer = fine;
  show('visible');
  await settle();
  assert.deepEqual([beats.splice(0).length, clock.pending()], [2, 1]);
  late[0]!(fine());
  await settle();
  assert.equal(clock.pending(), 1);
  social.stop();
  await clock.advance(200 * SECOND);
  assert.deepEqual([beats.splice(0).length, clock.pending(), heard.size], [0, 0, 0]);

  // A page that is stopped hears nothing more, so another one on the same socket is the only one that does.
  assert.equal(socket.heard.size, 0);
  social.start();
  social.start();
  assert.equal(socket.heard.size, 1);
  social.stop();
  await settle();
  beats.length = 0;

  for (const code of ['session_closed', 'unauthorized', 'no_session']) {
    answer = () => {
      throw new HubSdkError(code, code);
    };
    social.start();
    await clock.advance(200 * SECOND);
    assert.deepEqual([beats.splice(0).length, clock.pending(), heard.size], [1, 0, 0], `${code} ends the heartbeat`);
  }
  // A hub that never had friends on this page: older, or without them in its list.
  const older = page();
  older.start();
  await clock.advance(200 * SECOND);
  assert.deepEqual([beats.splice(0).length, clock.pending(), heard.size], [0, 0, 0]);
  listed = true;
  answer = () => {
    throw new HubSdkError('rpc_failed', 'RPC function not found', 404);
  };
  older.start();
  await clock.advance(200 * SECOND);
  assert.deepEqual([beats.splice(0).length, clock.pending(), heard.size], [1, 0, 0]);
  assert.equal(await older.arrival(), null);
  await settle();
  assert.deepEqual([beats.length, clock.pending(), heard.size], [0, 0, 0], 'and the question about a trip starts nothing there');

  // The list was read while the hub could not read its switches. The page has started its heartbeat, as the guide says,
  // and then asks for its room: the hub answers, so the player must not turn "away" in the middle of the game.
  answer = fine;
  listed = false;
  const unlucky = page();
  unlucky.start({ shard: 'hub-3' });
  await settle();
  assert.deepEqual([beats.length, clock.pending(), heard.size], [0, 0, 0]);
  await unlucky.arrival();
  await clock.advance(45 * SECOND);
  assert.deepEqual([beats.splice(0).map(([, body]) => body), clock.pending(), heard.size], [[{ shard: 'hub-3' }, { shard: 'hub-3' }], 1, 1]);
  await unlucky.arrival();
  await settle();
  assert.equal(beats.length, 0, 'one heartbeat, however often the page asks');
  unlucky.stop();
  // The same when the list takes longer than the answer about the trip.
  let tell = (_: boolean): void => {};
  supports = () => new Promise((done) => (tell = done));
  const slow = page();
  slow.start();
  await slow.arrival();
  tell(false);
  await settle();
  assert.deepEqual([beats.splice(0).length, clock.pending(), heard.size], [1, 1, 1]);
  slow.stop();
  // Stopped before the hub answered: it stays stopped.
  supports = () => false;
  const ended = page();
  ended.start();
  await settle();
  ended.stop();
  await ended.arrival();
  await clock.advance(100 * SECOND);
  assert.deepEqual([beats.length, clock.pending(), heard.size], [0, 0, 0]);
  Reflect.deleteProperty(globalThis, 'document');
}

/** The leader invites again: a new invite takes the place of the last. The push is lost, so the page still shows the old one. */
async function replacedInvite(): Promise<void> {
  const invite = (inviteId: string): object => ({ inviteId, partyId: 'p1', from: { userId: 'ann', name: 'Ann' }, size: 1, expiresAt: 120_000 });
  let open: object[] | null = [invite('i1')];
  const social = createSocial({
    async rpc<T>(id: string): Promise<T> {
      if (id === 'party.respond') throw new HubSdkError('invite_invalid', 'invite_invalid');
      if (!open) throw new TypeError('Failed to fetch');
      return { party: null, invites: open } as T;
    },
  });
  const shown: string[] = [];
  social.onInvite((one) => shown.push(`+${one.inviteId}`));
  social.onInviteGone((id) => shown.push(`-${id}`));
  await social.party.get();
  open = [invite('i2')];
  assert.equal(await codeOf(social.party.respond('i1', true)), 'invite_invalid');
  await settle();
  assert.deepEqual(shown, ['+i1', '-i1', '+i2']);
  // It goes even when the list cannot be read at that moment.
  open = null;
  assert.equal(await codeOf(social.party.respond('i2', true)), 'invite_invalid');
  await settle();
  assert.deepEqual(shown.slice(3), ['-i2']);
}

/** Small things in which the mock has to be like the server. */
async function mockLikeTheServer(): Promise<void> {
  const hub = createMockHub({ player: { id: 'ann', name: 'Ann' } });
  const ann = hub.plaza('ann');
  const pushesOf = async (id: string, work: () => Promise<unknown>): Promise<number[]> => {
    const socket = hub.realtime.connect({ userId: id });
    await socket.connect();
    const codes: number[] = [];
    socket.onNotification(({ code }) => codes.push(code));
    await work();
    await hub.realtime.flush();
    socket.disconnect();
    return codes;
  };
  const ask = (who: string, body: object): Promise<string> => codeOf(hub.plaza(who).social.friends.add(body as { userId: string }));

  // friends.add says what came of it, over both ways.
  for (const id of ['bob', 'cat', 'dan', 'eve']) hub.player(id);
  assert.deepEqual(await ann.social.friends.add({ userId: 'bob' }), { state: 1 });
  assert.deepEqual(await hub.plaza('bob').social.friends.add({ userId: 'ann' }), { state: 0 });

  // The newest first, in every part of the list.
  hub.advance(SECOND);
  await ask('ann', { userId: 'cat' });
  hub.advance(SECOND);
  await ask('ann', { userId: 'dan' });
  const list = async (who: string, state: 0 | 1 | 2 | 3): Promise<string[]> => (await hub.plaza(who).social.friends.list(state)).map((f) => f.userId);
  assert.deepEqual(await list('ann', 1), ['dan', 'cat']);
  hub.player('ann').befriend('hal');
  assert.deepEqual(await list('ann', 0), ['hal', 'bob']);
  await ask('cat', { userId: 'eve' });
  hub.advance(SECOND);
  await ask('dan', { userId: 'eve' });
  hub.advance(SECOND);
  await ask('bob', { userId: 'eve' });
  assert.deepEqual(await list('eve', 2), ['bob', 'dan', 'cat']);

  // Whoever got the request sees it go when the sender blocks them. A hidden request never came, and nothing may show it.
  assert.deepEqual(await pushesOf('cat', () => ann.social.friends.block('cat')), [1104]);
  await ann.social.friends.block('dan');
  assert.deepEqual(await list('ann', 3), ['dan', 'cat']);
  for (const id of ['fay', 'gus']) hub.player(id);
  await hub.plaza('fay').social.friends.block('gus');
  await ask('gus', { userId: 'fay' });
  assert.deepEqual(await pushesOf('fay', () => hub.plaza('gus').social.friends.block('fay')), []);

  // A beat without a place leaves the last one.
  const pair = await partyOf('ann', 'bob');
  await pair.hub.plaza('ann').rpc('social.beat', { shard: 'hub-7' });
  await pair.hub.plaza('ann').rpc('social.beat', {});
  assert.equal((await pair.at('bob').party.get())!.leaderShard, 'hub-7');

  // What is missing or too long is bad_json.
  for (const [rpc, body] of [['party.respond', { accept: true }], ['party.stay', {}], ['party.leave', { long: 'x'.repeat(4097) }]] as const) {
    assert.equal(await codeOf(ann.rpc(rpc, body)), 'bad_json', rpc);
  }
  const trip = await mockArrival({ game: COOP, size: 2 });
  assert.equal(await codeOf((await open(trip.page, COOP)).sdk.rpc!('party.arrived', { ok: true })), 'bad_json');

  // Parties are off without friends.
  const half = createMockHub({ player: { id: 'ann', name: 'Ann' }, features: ['party.v1'] });
  assert.equal(await codeOf(half.plaza('ann').rpc('party.get')), 'unsupported');
  assert.deepEqual((await half.plaza('ann').rpc<{ features: string[] }>('profile.get')).features, []);
}

/** Answers that cross on the way must not bring an old party back. */
async function crossedAnswers(): Promise<void> {
  const view = (partyId: string, rev: number): PartyView => ({ partyId, rev, leaderId: 'ann', open: 'invite', max: 6, members: [], travel: null });
  const open: { id: string; answer: (party: PartyView | null) => void }[] = [];
  const social = createSocial({
    rpc: <T>(id: string) => new Promise<T>((done) => void open.push({ id, answer: (party) => done({ party, invites: [] } as T) })),
  });
  const seen: (string | null)[] = [];
  social.onParty((party) => seen.push(party && `${party.partyId}.${party.rev}`));
  const next = async (party: PartyView | null, from = 0): Promise<void> => {
    await settle();
    open.splice(from, 1)[0]!.answer(party);
    await settle();
  };

  void social.party.get();
  void social.party.get();
  await next(view('a', 3), 1);
  await next(view('a', 2));
  assert.deepEqual(seen, ['a.3'], 'a lower rev of the same party is old');

  void social.party.get();
  void social.party.leave();
  await next(null, 1);
  await next(view('a', 4));
  assert.deepEqual(seen, ['a.3', null], 'the read was sent before the player left');
  assert.equal(open.length, 1, 'so it asks once more');
  await next(null);
  assert.equal(social.party.current, null);
}

await friends();
await blockedPersonCannotTell();
await whoCannotCome();
await noDirectChat();
await replacedInvite();
await mockLikeTheServer();
await invites();
await invitesPastABlock();
await invitesThatEnd();
await inviteDuringARead();
await takingASeatOver();
await smallAnswers();
await travelTogether();
await kicked();
await inAGame();
await tripsThatDoNotHappen();
await eighteenPlus();
await outOfDate();
await roomsThatClose();
await timePasses();
await olderHub();
await arrivalsForAGamesTests();
await arrivalRules();
await heartbeat();
await crossedAnswers();
console.log('hub-sdk social tests ok');
