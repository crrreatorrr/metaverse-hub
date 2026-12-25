// Friends, parties and travelling together on the live stack (docs/contracts/social-travel.md §13, tests
// 1, 3, 25 and 26). Run it like realtime.test.ts:
//   docker compose -f server/docker-compose.yml up --build -d && npm run test:rt
// Real accounts, real sockets through the SDK, real rooms of Coop Battle, Sproto Fighter, Sproto Racer, Sproto Duel and
// Sproto Arcade, and a real world of The People's Bitcoin. It kills the server once, in the middle of three trips. The
// switches are on only while it runs. With a word after the file name, only the tests with that word in their name run.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createRealtime, HubSdkError, type HubRealtime, type MatchData, type MatchHandle } from '../../../packages/hub-sdk/src/index.ts';
import { createSocial, runPartyArrival, type HubSocial, type PartyArrivalResult, type PartyView } from '../../../packages/hub-sdk/src/social.ts';
import { BASE, call, compose, guest, openGame, psql, redeemPortalTicket, sleep, sqlId, waitReady } from '../dup/harness.ts';
import { FIRST_TICK, OP as ARENA, inputAt, result, round } from '../games/sproto_arena_script.ts';

const COOP = 'sproto-coop-battle';
const PIN = JSON.parse(readFileSync(new URL('../../modules/vendor/coop-sim.pin.json', import.meta.url), 'utf8')) as { contentSha256: string };
const VERSIONS = { protocol: '1', fingerprint: PIN.contentSha256 };
const OP = { hello: 1, welcome: 2, ready: 3, start: 4, seats: 12 };
const FIGHTER = 'sproto-fighter';
const SIM = /SPROTO_SIM_VERSION\s*=\s*['"]([0-9a-f]+)['"]/.exec(readFileSync(new URL('../../modules/vendor/sproto-sim.js', import.meta.url), 'utf8'))![1]!;
const DUEL = { hello: 1, start: 2, inputs: 8, outcome: 6, cancel: 7, ack: 9 };
const BITCOIN = 'peoples-bitcoin';
const PB_PIN = JSON.parse(readFileSync(new URL('../../modules/vendor/pb-sim.pin.json', import.meta.url), 'utf8')) as { simVersion: string; protocolVersion: number };
const WORLD = { hello: 1, social: 5, welcome: 101, snapshot: 102, delta: 103, chat: 104, friends: 106, kick: 107 };
const RACER = 'sproto-racer';
const RACER_PIN = JSON.parse(readFileSync(new URL('../../modules/vendor/racer-sim.pin.json', import.meta.url), 'utf8')) as { netVersion: string; simVersion: string };
const RACER_VERSIONS = { version: RACER_PIN.netVersion, simVersion: RACER_PIN.simVersion };
/** The cars and drivers that the race server knows. */
const GARAGE = (() => {
  const context = vm.createContext({});
  vm.runInContext(readFileSync(new URL('../../modules/vendor/racer-sim.js', import.meta.url), 'utf8'), context);
  return vm.runInContext('RacerSim.contentManifest()', context) as { cars: { id: string }[]; drivers: string[] };
})();
const RACE = { hello: 1, welcome: 2, ready: 3, start: 4, inputs: 14, seat: 18, error: 19 };
const SPROTO = 'sproto';
const ARCADE = 'sproto-arcade';
const CLEAR = { hello: 1, lobby: 2, start: 3, ready: 4, go: 5, input: 10, desync: 12, result: 14, outcome: 15, peer: 16, seatDrop: 17, cancel: 19 };
/** With `check_duel` the hub looks at every frame that it passes on, as in any duel that is recorded for the check. */
const FLAGS = ['social_friends', 'social_party', 'party_coop_battle', 'check_duel'];
/** These have no row until an owner adds it, and that is off. Racer's room also needs the switch of online races. */
const OWNERS_FLAGS = ['party_fighter', 'party_racer', 'racer_online', 'party_duel', 'party_arcade', 'party_peoples_bitcoin'];

let failures = 0;
async function test(name: string, fn: () => Promise<void>): Promise<void> {
  if (!name.includes(process.argv[2] ?? '')) return;
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL ${name}\n${error instanceof Error ? error.stack : String(error)}`);
  }
}

async function until<T>(what: string, look: () => T | undefined | null | false | Promise<T | undefined | null | false>, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const found = await look();
    if (found) return found;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

const codeOf = async (work: Promise<unknown>): Promise<string> => {
  try {
    await work;
    return 'ok';
  } catch (error) {
    return error instanceof HubSdkError ? error.code : `not a hub error: ${String(error)}`;
  }
};

const open: HubRealtime[] = [];
async function socket(token: string): Promise<HubRealtime> {
  const rt = createRealtime({ serverUrl: BASE, getToken: () => token, reconnect: false });
  open.push(rt);
  await rt.connect();
  return rt;
}

/** A signed-in player with the plaza open. */
interface Player {
  id: string;
  name: string;
  token: string;
  rt: HubRealtime;
  social: HubSocial;
  /** Every notification that reached the plaza page, as `code subject`. */
  heard: string[];
}

let made = 0;
async function player(name: string): Promise<Player> {
  const who = await guest();
  const username = `${name}${(made += 1)}${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`;
  const claimed = await call('account.claim', { username, email: `${username}@example.test`, password: 'correct-horse-1' }, who.token);
  assert.equal(claimed.body.error, undefined, JSON.stringify(claimed.body));
  const rt = await socket(who.token);
  const heard: string[] = [];
  rt.onNotification(({ code, subject }) => heard.push(`${code} ${subject}`));
  return { id: who.userId, name: username, token: who.token, rt, heard, social: createSocial({ rpc: (id, body) => rt.rpc(id, body), realtime: rt }) };
}

async function befriend(a: Player, b: Player): Promise<void> {
  await a.social.friends.add({ username: b.name });
  assert.deepEqual((await b.social.friends.list(2)).map((one) => one.userId), [a.id]);
  await b.social.friends.add({ userId: a.id });
}

/** Everyone in one party, each by their own yes. The yeses come at the same time. */
async function together(leader: Player, ...others: Player[]): Promise<PartyView> {
  for (const other of others) {
    await befriend(leader, other);
    await leader.social.party.invite(other.id);
    assert.equal(await other.social.party.get(), null, 'an invite puts nobody in');
  }
  await Promise.all(others.map(async (other) => {
    const [invite] = await other.social.party.invites();
    await other.social.party.respond(invite!.inviteId, true);
  }));
  const party = (await leader.social.party.get())!;
  assert.deepEqual([party.leaderId, party.members.map((one) => one.userId).sort()], [leader.id, [leader, ...others].map((one) => one.id).sort()]);
  return party;
}

/** A game page: its own session and socket, and the mail of the match it is in. */
interface Page {
  who: Player;
  sid: string;
  token: string;
  rt: HubRealtime;
  social: HubSocial;
  matchId: string | null;
  match: MatchHandle | null;
  mail: MatchData[];
}

type Entry = { ticket: string; sessionId: string };
const enter = (who: Player, travel: string, confirm?: boolean, game = COOP): Promise<Entry> => who.rt.rpc<Entry>('portal.enter', { game, travel, ...(confirm === undefined ? {} : { confirm }) });

async function load(who: Player, token: string, sid: string): Promise<Page> {
  const rt = await socket(token);
  return { who, sid, token, rt, social: createSocial({ rpc: (id, body) => rt.rpc(id, body), realtime: rt }), matchId: null, match: null, mail: [] };
}

async function pageOf(who: Player, entry: Entry, game = COOP): Promise<Page> {
  const redeemed = await redeemPortalTicket(entry.ticket, game);
  assert.ok(redeemed.token, redeemed.body);
  return load(who, redeemed.token, entry.sessionId);
}

/** What the game does with a party's room: join it and say hello. */
const arrive = (page: Page): Promise<PartyArrivalResult> => runPartyArrival(page.social, {
  versions: VERSIONS,
  join: async ({ matchId }) => {
    page.matchId = matchId;
    page.match = await page.rt.joinMatch({ matchId }, VERSIONS);
    page.match.onMessage((message) => page.mail.push(message));
    page.match.send(OP.hello, { t: 'hello', ...VERSIONS, protocol: 1, devices: ['k1'] });
  },
});

/** The same for Sproto Fighter, whose page says hello only when its player presses Ready. */
const arriveInFighter = (page: Page): Promise<PartyArrivalResult> => runPartyArrival(page.social, {
  versions: { sim: SIM },
  join: async ({ matchId }) => {
    page.matchId = matchId;
    page.match = await page.rt.joinMatch({ matchId });
    page.match.onMessage((message) => page.mail.push(message));
  },
});
const readyToFight = (page: Page, fighter: string): void => page.match!.send(DUEL.hello, { fighter, stage: 'ranch', sim: SIM });

/** And for Sproto Racer: the page says hello as soon as it is in the room, and its player presses Ready there. */
const arriveInRacer = (page: Page): Promise<PartyArrivalResult> => runPartyArrival(page.social, {
  versions: RACER_VERSIONS,
  join: async ({ matchId }) => {
    page.matchId = matchId;
    page.match = await page.rt.joinMatch({ matchId });
    page.match.onMessage((message) => page.mail.push(message));
    page.match.send(RACE.hello, { v: RACER_PIN.netVersion, sim: RACER_PIN.simVersion, car: GARAGE.cars[0]!.id, driver: GARAGE.drivers[0]! });
  },
});
const readyToRace = (page: Page): void => page.match!.send(RACE.ready, { ready: true });
const got = (page: Page, op: number): number => page.mail.filter((message) => message.opCode === op).length;

/** And for Sproto Duel. Its page says hello when its player is ready, too. */
const arriveInDuel = (page: Page): Promise<PartyArrivalResult> => runPartyArrival(page.social, {
  versions: { v: '2' },
  join: async ({ matchId }) => {
    page.matchId = matchId;
    page.match = await page.rt.joinMatch({ matchId });
    page.match.onMessage((message) => page.mail.push(message));
  },
});
const readyToDuel = (page: Page): void => { page.match!.send(ARENA.HELLO, { v: '2', staff: 'duel_staff_sproto', sim: 'rt-duel-party' }); };

/** The same for Sproto Arcade, whose page says hello at once. It names no level: the room's comes with START. */
const helloArcade = (page: Page): void => page.match!.send(CLEAR.hello, { v: 1, pilot: 'rivet', sim: '0a5eecd1cd944362' });
const arriveInArcade = (page: Page, hello = true): Promise<PartyArrivalResult> => runPartyArrival(page.social, {
  versions: { v: '1' },
  join: async ({ matchId }) => {
    page.matchId = matchId;
    page.match = await page.rt.joinMatch({ matchId });
    page.match.onMessage((message) => page.mail.push(message));
    if (hello) helloArcade(page);
  },
});

/** And for The People's Bitcoin, whose page is in the world when it has its WELCOME. */
const arriveInWorld = (page: Page): Promise<PartyArrivalResult> => runPartyArrival(page.social, {
  versions: { proto: String(PB_PIN.protocolVersion), sim: PB_PIN.simVersion },
  join: async ({ matchId }) => {
    page.matchId = matchId;
    page.match = await page.rt.joinMatch({ matchId });
    page.match.onMessage((message) => page.mail.push(message));
    page.match.send(WORLD.hello, { proto: PB_PIN.protocolVersion, sim: PB_PIN.simVersion });
    await heard(page, WORLD.welcome);
  },
});
const adult = (who: Player): Promise<unknown> => who.rt.rpc('account.mature_set', { ok: true });
interface World { world: number; matchId: string; players: number }

const heard = (page: Page, op: number): Promise<MatchData> => until(`message ${op}`, () => page.mail.find((message) => message.opCode === op));
const seats = (party: PartyView | null): Record<string, string> =>
  Object.fromEntries((party?.travel?.seats ?? []).map((seat) => [seat.userId, seat.code ? `${seat.state}:${seat.code}` : seat.state]));
const openSessions = (who: Player): string[] => psql(`SELECT session_id FROM game.game_session WHERE user_id = '${sqlId(who.id)}' AND state = 'open'`).split('\n').filter(Boolean);
const same = (value: string, ...players: Player[]): Record<string, string> => Object.fromEntries(players.map((one) => [one.id, value]));

await waitReady();
const before = psql(`SELECT string_agg(key || '=' || state, ' ' ORDER BY key) FROM game.server_flags WHERE key IN ('${[...FLAGS, ...OWNERS_FLAGS].join("','")}')`);
psql(`UPDATE game.server_flags SET state = 'on' WHERE key IN ('${FLAGS.join("','")}')`);
psql(`INSERT INTO game.server_flags (key, state) VALUES ${OWNERS_FLAGS.map((key) => `('${key}', 'on')`).join(', ')} ON CONFLICT (key) DO UPDATE SET state = 'on', updated_at = now()`);
// A node keeps a flag for five seconds.
await sleep(5_500);

try {
  await test('the flags came switched off, and those of the later rooms have no row', async () => {
    assert.equal(before, 'check_duel=off party_coop_battle=off social_friends=off social_party=off');
  });

  // Test 1. A unit test cannot show this: Nakama accepts hooks that it never calls.
  await test("Nakama's own friend, status and party calls are closed for plaza, guest and game sessions", async () => {
    const [owner, other] = await Promise.all([player('own'), player('oth')]);
    const visitor = await guest();
    const game = await openGame(owner.token, COOP);
    const rest: [string, string, string, object?][] = [
      ['AddFriends', 'POST', `/v2/friend?ids=${other.id}`],
      ['BlockFriends', 'POST', `/v2/friend/block?ids=${other.id}`],
      ['DeleteFriends', 'DELETE', `/v2/friend?ids=${other.id}`],
      ['ListFriends', 'GET', '/v2/friend'],
      ['ListFriendsOfFriends', 'GET', '/v2/friend/friends'],
      ['ImportFacebookFriends', 'POST', '/v2/friend/facebook', { token: 'x' }],
      ['ImportSteamFriends', 'POST', '/v2/friend/steam', { token: 'x' }],
      ['GetUsers', 'GET', `/v2/user?ids=${other.id}`],
      ['GetAccount', 'GET', '/v2/account'],
    ];
    const live: [string, object][] = [
      ['StatusFollow', { status_follow: { user_ids: [other.id] } }],
      ['StatusUpdate', { status_update: { status: 'here' } }],
      ['PartyCreate', { party_create: { open: true, max_size: 4 } }],
      ['PartyJoin', { party_join: { party_id: `${crypto.randomUUID()}.metaverse` } }],
    ];
    for (const [who, token] of [['plaza', owner.token], ['guest', visitor.token], ['game', game.gameToken]] as const) {
      for (const [name, method, path, body] of rest) {
        const response = await fetch(`${BASE}${path}`, {
          method,
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          ...(body ? { body: JSON.stringify(body) } : {}),
          signal: AbortSignal.timeout(20_000),
        });
        const text = await response.text();
        // Steam's hook never runs. Without Steam keys Nakama refuses the call before it does anything.
        if (name === 'ImportSteamFriends') assert.equal(response.status, 400, `${who} ${name}: ${text}`);
        else assert.ok(response.status === 403 && text.includes('social_rpc_only'), `${who} ${name}: ${response.status} ${text}`);
      }
      for (const [name, message] of live) assert.match(await raw(token, message), /social_rpc_only/, `${who} ${name}`);
    }
  });

  // Test 3. What a player hears and reads must not show that they were blocked.
  await test('a block looks like a removal, and like a declined request', async () => {
    const story = async (friends: boolean, how: 'block' | 'remove'): Promise<unknown> => {
      const [ann, bob] = await Promise.all([player('ann'), player('bob')]);
      if (friends) await befriend(bob, ann);
      else await bob.social.friends.add({ userId: ann.id });
      await until('the news of the request', () => bob.heard.length > 0);
      await ann.social.friends[how](bob.id);
      await sleep(700);
      const list = await bob.social.friends.list();
      // Also what waits in Nakama's own inbox, for a page that was closed.
      const inbox = await fetch(`${BASE}/v2/notification?limit=100`, { headers: { Authorization: `Bearer ${bob.token}` } });
      const kept = ((await inbox.json()) as { notifications?: { code: number; subject: string }[] }).notifications ?? [];
      return {
        heard: bob.heard.map((line) => line.replaceAll(ann.name, 'ANN')),
        kept: kept.map((one) => `${one.code} ${one.subject}`.replaceAll(ann.name, 'ANN')),
        list: list.map(({ userId, username, state }) => [userId === ann.id, username === ann.name, state]),
        invite: await codeOf(bob.social.party.invite(ann.id)),
        again: await codeOf(bob.social.friends.add({ userId: ann.id })),
      };
    };
    const [blockedFriend, removedFriend, blockedRequest, declinedRequest] = await Promise.all([story(true, 'block'), story(true, 'remove'), story(false, 'block'), story(false, 'remove')]);
    assert.deepEqual(blockedFriend, removedFriend);
    assert.deepEqual(blockedRequest, declinedRequest);
  });

  await test('status: friends see where someone is, and nothing after they sign out', async () => {
    const [ann, bob] = await Promise.all([player('ann'), player('bob')]);
    await befriend(ann, bob);
    const where = async (): Promise<unknown> => (await ann.social.friends.list(0))[0]!.place?.where;
    await bob.rt.rpc('social.beat', {});
    assert.equal(await where(), 'plaza');
    const tab = await load(bob, (await openGame(bob.token, COOP)).gameToken, '');
    await tab.rt.rpc('social.beat', {});
    assert.equal(await where(), 'game');
    // Signed out in the plaza. The game's tab is still open, with its socket.
    await bob.rt.rpc('account.sign_out', {});
    assert.equal(await where(), 'offline');
    assert.equal(await codeOf(tab.rt.rpc('social.beat', {})), 'session_closed');
    assert.equal(await codeOf(tab.social.friends.list()), 'session_closed');
    assert.equal(await where(), 'offline', 'a tab that was left open does not bring it back');
  });

  // Test 25, with four players.
  await test('four friends travel into one Coop Battle room; one loses the connection, the leader leaves', async () => {
    const crew = await Promise.all(['ann', 'ben', 'cat', 'dan'].map(player));
    const [ann, ben, cat, dan] = crew as [Player, Player, Player, Player];
    const eve = await player('eve');
    await together(ann, ben, cat, dan);
    const trip = (await ann.social.party.travel(COOP)).travel!.travelId;
    for (const one of crew) {
      await until('the news of the trip', () => one.heard.includes('1103 party_travel'));
      assert.deepEqual(openSessions(one), [], 'told, not moved');
    }

    // All at once, and Ben clicks three times: one session each.
    const clicks = [ann, ben, ben, ben, cat, dan];
    const answers = await Promise.allSettled(clicks.map((one) => enter(one, trip)));
    const entries = new Map<Player, Entry>();
    answers.forEach((answer, n) => {
      if (answer.status === 'fulfilled') {
        assert.ok(!entries.has(clicks[n]!), 'one seat, one entry');
        entries.set(clicks[n]!, answer.value);
      } else assert.equal((answer.reason as HubSdkError).code, 'already_travelling');
    });
    for (const one of crew) assert.deepEqual(openSessions(one), [entries.get(one)!.sessionId]);
    assert.equal(await codeOf(enter(eve, trip)), 'not_on_travel');

    const pages = await Promise.all(crew.map((one) => pageOf(one, entries.get(one)!)));
    assert.deepEqual(await Promise.all(pages.map(arrive)), pages.map(() => ({ result: 'joined' })));
    const [matchId] = pages.map((page) => page.matchId);
    assert.deepEqual(new Set(pages.map((page) => page.matchId)), new Set([matchId]), 'one room for all');
    assert.deepEqual(seats(await ann.social.party.get()), same('joined', ...crew));
    // Someone else with the room's id, on a Coop session of their own.
    const stranger = await load(eve, (await openGame(eve.token, COOP)).gameToken, '');
    assert.match(await codeOf(stranger.rt.joinMatch({ matchId: matchId! }, VERSIONS)), /not_in_roster/);

    await Promise.all(pages.map((page) => heard(page, OP.welcome)));
    for (const page of pages) page.match!.send(OP.ready, { t: 'ready' });
    await Promise.all(pages.map((page) => heard(page, OP.start)));

    // Ben's connection is gone. The page loads again with the same session, and is back in the same room.
    const bens = pages[1]!;
    bens.rt.disconnect();
    const again = await load(ben, bens.token, bens.sid);
    assert.deepEqual(await arrive(again), { result: 'joined' });
    assert.equal(again.matchId, matchId);
    await until('the running match', () => again.mail.length > 0);
    // The room tells the others that Ben is back on his seat, and that nobody has two. Who sits there comes from the room's
    // own message: the presences can lack a friend who joined in the same moment, whom Nakama then never names.
    const cats = pages[2]!;
    const everyone = crew.map((one) => one.id).sort().join();
    await until('the seats, with Ben back on his', () => {
      const told = cats.mail.filter((message) => message.opCode === OP.seats).at(-1)?.json<{ seats: { accountId: string; generation: number }[] }>();
      const taken = (told?.seats ?? []).filter((one) => one.accountId);
      return taken.map((one) => one.accountId).sort().join() === everyone && taken.find((one) => one.accountId === ben.id)!.generation === 2;
    });
    // Nakama tells them on its own time: first that the old connection is gone, then that Ben is here again.
    await until('Ben, once, on the new connection', () => cats.match!.presences.filter((one) => one.userId === ben.id).map((one) => one.sessionId).join() === again.match!.self.sessionId);

    // The leader leaves the party. The others play on, in the same room, and one of them leads.
    await ann.social.party.leave();
    const after = (await cat.social.party.get())!;
    assert.deepEqual(after.members.map((one) => one.userId).sort(), [ben.id, cat.id, dan.id].sort());
    assert.ok([ben.id, cat.id, dan.id].includes(after.leaderId), 'a member leads');
    assert.deepEqual(seats(after), { ...same('joined', ben, cat, dan), [ann.id]: 'failed:removed' }, 'the others see that the leader left');
    // The room keeps the one who left, and the game goes on.
    const got = pages[0]!.mail.length;
    await until('the running match, for the one who left', () => pages[0]!.mail.length > got);
    const next = crew.find((one) => one.id === after.leaderId)!;
    assert.equal((await again.social.arrival(VERSIONS))?.matchId, matchId, 'the trip still leads to the same room');

    // The new leader starts another trip. Nobody's running game ends without their own yes.
    const second = (await next.social.party.travel(COOP)).travel!.travelId;
    const quiet = [ben, cat, dan].find((one) => one !== next)!;
    const running = openSessions(quiet);
    assert.equal(await codeOf(enter(quiet, second)), 'in_game');
    assert.equal(await codeOf(enter(quiet, second, false)), 'in_game');
    assert.deepEqual(openSessions(quiet), running, 'a refusal closes nothing');
    const moved = await enter(quiet, second, true);
    assert.deepEqual(openSessions(quiet), [moved.sessionId]);

    // A block takes the other one out of the party at once.
    await next.social.friends.block(quiet.id);
    assert.equal(await quiet.social.party.get(), null);
    assert.equal(await codeOf(enter(quiet, second, true)), 'not_on_travel');
  });

  // Sproto Fighter's version of test 25. It has no way back into a fight after a reload, so the reload comes before.
  await test('two friends travel into one Sproto Fighter room and fight; nobody else gets in', async () => {
    const [ann, ben] = (await Promise.all(['ann', 'ben'].map(player))) as [Player, Player];
    const [cat, dan] = (await Promise.all(['cat', 'dan'].map(player))) as [Player, Player];
    await together(ann, ben);
    const party = (await ann.social.party.travel(FIGHTER)).travel!;
    assert.equal(party.room, 'private');
    const pages = await Promise.all([ann, ben].map(async (one) => pageOf(one, await enter(one, party.travelId, undefined, FIGHTER), FIGHTER))) as [Page, Page];
    assert.deepEqual(await Promise.all(pages.map(arriveInFighter)), [{ result: 'joined' }, { result: 'joined' }]);
    const room = pages[0].matchId!;
    assert.equal(pages[1].matchId, room, 'one room for both');
    assert.deepEqual(seats(await ann.social.party.get()), same('joined', ann, ben));

    // Someone else with the room's id, from a game page and from the plaza.
    const stranger = await load(cat, (await openGame(cat.token, FIGHTER)).gameToken, '');
    for (const rt of [stranger.rt, cat.rt]) assert.equal(await codeOf(rt.joinMatch({ matchId: room })), 'match_rejected:not_a_player');
    // Two who look for a quick duel meanwhile get a match of their own.
    const queue = async (one: Player): Promise<string> => {
      const found = new Promise<string>((done) => { one.rt.onMatchmakerMatched(({ matchId }) => done(matchId ?? '')); });
      await one.rt.addMatchmaker({ query: `+properties.game:${FIGHTER} +properties.sim:${SIM}`, minCount: 2, maxCount: 2, stringProperties: { game: FIGHTER, wager: '0', sim: SIM, rematch: 'none' } });
      return found;
    };
    const quick = await Promise.all([queue(cat), queue(dan)]);
    assert.ok(quick[0] && quick[0] === quick[1] && quick[0] !== room);

    // Ben is ready, and his page loads again. The new one is in the same room, and has to say it anew.
    readyToFight(pages[1], 'vela');
    await sleep(500); // the room has to have heard it
    pages[1].rt.disconnect();
    const again = await load(ben, pages[1].token, pages[1].sid);
    assert.deepEqual(await arriveInFighter(again), { result: 'joined' });
    assert.equal(again.matchId, room);
    readyToFight(pages[0], 'rivet');
    await sleep(1_000);
    assert.deepEqual([pages[0].mail.length, again.mail.length], [0, 0], 'no start without him');
    readyToFight(again, 'rivet');
    const starts = await Promise.all([pages[0], again].map((page) => heard(page, DUEL.start)));
    assert.deepEqual(starts.map((message) => message.json()), [0, 1].map((seat) => ({ seat, fighters: ['rivet', 'rivet'], stage: 'ranch', names: [ann.name, ben.name], wager: null })));

    // Ben leaves the party in the fight. The hub tells the room, and the fight goes on: he loses it when he leaves it.
    await ben.social.party.leave();
    const masks = new Array<number>(30).fill(0);
    for (const page of [pages[0], again]) page.match!.send(DUEL.inputs, { start: 0, masks });
    await sleep(1_500);
    assert.deepEqual([pages[0], again].flatMap((page) => page.mail).filter((message) => message.opCode === DUEL.cancel || message.opCode === DUEL.outcome), []);
    again.rt.disconnect();
    const outcome = (await until('the result', () => pages[0].mail.find((message) => message.opCode === DUEL.outcome), 20_000)).json() as Record<string, unknown>;
    assert.deepEqual([outcome.status, outcome.winnerSeat, outcome.reason, outcome.wager], ['settled', 0, 'forfeit', false]);
    assert.equal(await until('the record', () => psql(`SELECT mode || ' ' || reason FROM game.fighter_duel WHERE match_id = '${room.replace(/'/g, '')}'`)), 'room forfeit');
  });

  await test('Sproto Fighter: who is dropped in the room stays until they leave; who never comes ends it', async () => {
    const [ann, ben, cat, dan] = (await Promise.all(['ann', 'ben', 'cat', 'dan'].map(player))) as [Player, Player, Player, Player];
    const go = async (leader: Player, friend: Player): Promise<{ id: string; page: Page }> => {
      await together(leader, friend);
      const id = (await leader.social.party.travel(FIGHTER)).travel!.travelId;
      const page = await pageOf(leader, await enter(leader, id, undefined, FIGHTER), FIGHTER);
      assert.deepEqual(await arriveInFighter(page), { result: 'joined' });
      return { id, page };
    };
    const cancelled = async (page: Page): Promise<unknown> => ((await heard(page, DUEL.cancel)).json() as { reason: string }).reason;

    // Kicked while both are in the room, before the start.
    const first = await go(ann, ben);
    const bens = await pageOf(ben, await enter(ben, first.id, undefined, FIGHTER), FIGHTER);
    assert.deepEqual(await arriveInFighter(bens), { result: 'joined' });
    await ann.social.party.kick(ben.id);
    await sleep(1_000);
    assert.deepEqual([first.page.mail.length, bens.mail.length], [0, 0], 'nobody is put out');
    bens.rt.disconnect();
    assert.equal(await cancelled(first.page), 'player_left');
    const back = await load(ben, bens.token, bens.sid);
    assert.match(await codeOf(back.rt.joinMatch({ matchId: first.page.matchId! })), /^match_(rejected:match_over|not_found)$/);
    assert.equal(await codeOf(enter(ben, first.id, true, FIGHTER)), 'not_on_travel');

    // "Stay here", while the leader waits in the room.
    const second = await go(cat, dan);
    await dan.social.party.stay(second.id);
    assert.equal(await cancelled(second.page), 'player_left');
  });

  // Sproto Racer's version of test 25.
  await test('two friends travel into one Sproto Racer room and race; nobody else gets in', async () => {
    const [ann, ben] = (await Promise.all(['ann', 'ben'].map(player))) as [Player, Player];
    const [cat, dan] = (await Promise.all(['cat', 'dan'].map(player))) as [Player, Player];
    await together(ann, ben);
    const party = (await ann.social.party.travel(RACER)).travel!;
    assert.equal(party.room, 'private');
    const pages = await Promise.all([ann, ben].map(async (one) => pageOf(one, await enter(one, party.travelId, undefined, RACER), RACER))) as [Page, Page];
    assert.deepEqual(await Promise.all(pages.map(arriveInRacer)), [{ result: 'joined' }, { result: 'joined' }]);
    const room = pages[0].matchId!;
    assert.equal(pages[1].matchId, room, 'one room for both');
    assert.deepEqual(seats(await ann.social.party.get()), same('joined', ann, ben));
    const welcome = (await heard(pages[0], RACE.welcome)).json<{ phase: string }>();
    assert.equal(welcome.phase, 'lobby');

    // Someone else with the room's id, from a game page and from the plaza.
    const strangers = await Promise.all([cat, dan].map(async (one) => load(one, (await openGame(one.token, RACER)).gameToken, '')));
    assert.equal(await codeOf(strangers[0]!.rt.joinMatch({ matchId: room })), 'match_rejected:not_admitted');
    assert.equal(await codeOf(cat.rt.joinMatch({ matchId: room })), 'match_rejected:wrong_scope');
    // The two look for a quick race meanwhile. The room is not in the search, and the queue gives them one of their own.
    await sleep(1_500); // a label is searchable about a second after it changes
    assert.deepEqual(await strangers[0]!.rt.listMatches({ query: '+label.kind:sproto_racer +label.open:T' }), []);
    const queue = async ({ rt }: Page): Promise<string> => {
      const found = new Promise<string>((done) => { rt.onMatchmakerMatched(({ matchId }) => done(matchId ?? '')); });
      await rt.addMatchmaker({
        query: `+properties.game:${RACER} +properties.version:${RACER_PIN.netVersion} +properties.simVersion:${RACER_PIN.simVersion} +properties.mode:race`,
        minCount: 2, maxCount: 2, stringProperties: { game: RACER, mode: 'race', ...RACER_VERSIONS },
      });
      return found;
    };
    const quick = await Promise.all(strangers.map(queue));
    assert.ok(quick[0] && quick[0] === quick[1] && quick[0] !== room);

    // Ben is ready, and his page loads again. The new one is in the same room, and he presses Ready anew.
    readyToRace(pages[1]);
    await sleep(500); // the room has to have heard it
    pages[1].rt.disconnect();
    const again = await load(ben, pages[1].token, pages[1].sid);
    assert.deepEqual(await arriveInRacer(again), { result: 'joined' });
    assert.equal(again.matchId, room);
    readyToRace(pages[0]);
    await sleep(2_000);
    assert.deepEqual([pages[0], again].map((page) => got(page, RACE.start)), [0, 0], 'no start without him');
    readyToRace(again);
    const starts = (await Promise.all([pages[0], again].map((page) => heard(page, RACE.start)))).map((message) => message.json<{ you: number; race: { seats: { kind: string; name: string }[] } }>());
    // The host gives the karts in the order of the lobby, and Ben came anew.
    assert.deepEqual(starts.map(({ you, race }) => [you, race.seats[you]!.name]), [[0, ann.name], [1, ben.name]]);
    assert.deepEqual(starts[0]!.race.seats.map((seat) => seat.kind), ['remote', 'remote', 'ai', 'ai', 'ai', 'ai']);

    // Ben's connection is gone in the race. The page loads again, and he is back in his kart.
    again.rt.disconnect();
    assert.deepEqual([...(await heard(pages[0], RACE.seat)).data.slice(0, 2)], [1, 0], 'the computer drives for him');
    const back = await load(ben, again.token, again.sid);
    assert.deepEqual(await arriveInRacer(back), { result: 'joined' });
    assert.equal(back.matchId, room);
    const inRace = (await heard(back, RACE.welcome)).json<{ phase: string; you: number }>();
    assert.deepEqual([inRace.you, ['starting', 'race'].includes(inRace.phase)], [1, true], inRace.phase);

    // Ben leaves the party in the race. The hub tells the room, and he races on.
    await ben.social.party.leave();
    const sent = got(back, RACE.inputs);
    await until('the race, for him too', () => got(back, RACE.inputs) > sent + 5);
    assert.deepEqual([pages[0], back].map((page) => got(page, RACE.error)), [0, 0]);
    // His kart is his until the race ends, also when his page loads once more. From the plaza no way leads there.
    back.rt.disconnect();
    const last = await load(ben, back.token, back.sid);
    assert.deepEqual([await arriveInRacer(last), last.matchId], [{ result: 'joined' }, room]);
    assert.equal(await codeOf(enter(ben, party.travelId, true, RACER)), 'not_on_travel');
    assert.equal(await codeOf(strangers[1]!.rt.joinMatch({ matchId: room })), 'match_rejected:race_started');
  });

  await test('Sproto Racer: who is dropped in the room stays and is waited for; who never comes is not', async () => {
    const [ann, ben, cat, dan] = (await Promise.all(['ann', 'ben', 'cat', 'dan'].map(player))) as [Player, Player, Player, Player];
    const go = async (leader: Player, friend: Player): Promise<{ id: string; page: Page }> => {
      await together(leader, friend);
      const id = (await leader.social.party.travel(RACER)).travel!.travelId;
      const page = await pageOf(leader, await enter(leader, id, undefined, RACER), RACER);
      assert.deepEqual(await arriveInRacer(page), { result: 'joined' });
      await heard(page, RACE.welcome);
      readyToRace(page);
      return { id, page };
    };
    const karts = async (page: Page): Promise<string[]> => (await heard(page, RACE.start)).json<{ race: { seats: { kind: string; name: string }[] } }>().race.seats.filter((seat) => seat.kind === 'remote').map((seat) => seat.name);

    // Kicked while both are in the lobby. He keeps his place, and the start waits for him.
    const first = await go(ann, ben);
    const bens = await pageOf(ben, await enter(ben, first.id, undefined, RACER), RACER);
    assert.deepEqual(await arriveInRacer(bens), { result: 'joined' });
    await heard(bens, RACE.welcome);
    await ann.social.party.kick(ben.id);
    await sleep(2_000);
    assert.deepEqual([got(first.page, RACE.start), got(bens, RACE.error)], [0, 0], 'nobody is put out, and nobody starts without him');
    readyToRace(bens);
    assert.deepEqual((await karts(first.page)).sort(), [ann.name, ben.name].sort());

    // "Stay here", while the leader waits in the room. She races at once, and the door is closed for him.
    const second = await go(cat, dan);
    await sleep(2_000);
    assert.equal(got(second.page, RACE.start), 0, 'she waits for him');
    const door = (await load(dan, (await openGame(dan.token, RACER)).gameToken, '')).rt;
    await dan.social.party.stay(second.id);
    assert.match(await codeOf(door.joinMatch({ matchId: second.page.matchId! })), /^match_rejected:(not_admitted|race_started)$/);
    assert.deepEqual(await karts(second.page), [cat.name]);
  });

  // Sproto Duel's version of test 25.
  await test('two friends travel into one Sproto Duel match and play it; nobody else gets in', async () => {
    const [ann, ben] = (await Promise.all(['ann', 'ben'].map(player))) as [Player, Player];
    const [cat, dan] = (await Promise.all(['cat', 'dan'].map(player))) as [Player, Player];
    await together(ann, ben);
    const party = (await ann.social.party.travel(SPROTO)).travel!;
    assert.equal(party.room, 'private');
    const pages = await Promise.all([ann, ben].map(async (one) => pageOf(one, await enter(one, party.travelId, undefined, SPROTO), SPROTO))) as [Page, Page];
    assert.deepEqual(await Promise.all(pages.map(arriveInDuel)), [{ result: 'joined' }, { result: 'joined' }]);
    const room = pages[0].matchId!;
    assert.equal(pages[1].matchId, room, 'one room for both');
    assert.deepEqual(seats(await ann.social.party.get()), same('joined', ann, ben));

    // Someone else with the room's id, from a game page and from the plaza.
    const others = await Promise.all([cat, dan].map(async (one) => load(one, (await openGame(one.token, SPROTO)).gameToken, '')));
    assert.equal(await codeOf(others[0]!.rt.joinMatch({ matchId: room })), 'match_rejected:match_full');
    assert.equal(await codeOf(cat.rt.joinMatch({ matchId: room })), 'match_rejected:wrong_scope');
    // Two who look for a quick duel meanwhile get a match of their own. They do not go into it.
    const quick = await Promise.all(others.map(async ({ rt }) => {
      let found: string | null = null;
      rt.onMatchmakerMatched(({ matchId }) => { found = matchId; });
      await rt.addMatchmaker({ query: `+properties.game:${SPROTO} +properties.v:2`, minCount: 2, maxCount: 2, stringProperties: { game: SPROTO, v: '2' } });
      return until('a quick duel', () => found, 30_000);
    }));
    assert.ok(quick[0] === quick[1] && quick[0] !== room);

    // Ben is ready, and opens the game once more while the old page is still there. The new one takes the place, and has
    // to say anew that he is ready. The old one stays connected and hears nothing any more.
    readyToDuel(pages[1]);
    await sleep(500); // the room has to have heard it
    const old = pages[1];
    let bens = await load(ben, pages[1].token, pages[1].sid);
    assert.deepEqual(await arriveInDuel(bens), { result: 'joined' });
    assert.equal(bens.matchId, room);
    readyToDuel(old);
    readyToDuel(pages[0]);
    await sleep(1_000);
    assert.deepEqual([pages[0].mail.length, bens.mail.length], [0, 0], 'no start without him');
    // Now the page is gone for a moment before it is back.
    bens.rt.disconnect();
    await until('Ben to be away', () => pages[0].match!.presences.length === 0);
    bens = await load(ben, bens.token, bens.sid);
    assert.deepEqual([await arriveInDuel(bens), bens.matchId, pages[0].mail.length], [{ result: 'joined' }, room, 0]);
    readyToDuel(bens);
    type Start = { seat: number; hostSeat: number; seed: number; names: string[]; record?: boolean };
    const starts = (await Promise.all([pages[0], bens].map((page) => heard(page, ARENA.START)))).map((message) => message.json<Start>());
    const { hostSeat, seed } = starts[0]!;
    assert.deepEqual(starts.map((one) => [one.seat, one.hostSeat, one.seed, one.names, one.record]), [0, 1].map((seat) => [seat, hostSeat, seed, [ann.name, ben.name], true]));

    old.match!.send(ARENA.PING, { c: 1 });
    await sleep(500);
    assert.equal(old.mail.length, 0);
    old.rt.disconnect();

    // Ann wins two rounds in 17 seconds. After three, Ben leaves the party: the hub tells the room, and the duel goes on.
    // After seven, the page of the guest loses its connection and loads again.
    const seat = (n: number): Page => (n === 0 ? pages[0] : bens);
    const began = Date.now();
    // What the host's page does with the guest's frames: it plays each one once, and none older than the last.
    let read = 0;
    const played: number[] = [];
    const ack = (): number => {
      const { mail } = seat(hostSeat);
      for (; read < mail.length; read += 1) {
        if (mail[read]!.opCode !== ARENA.INPUT) continue;
        const { f } = mail[read]!.json<{ f: number[] }>();
        for (let k = 0; k < f.length; k += 8) if (f[k]! > (played.at(-1) ?? -1)) played.push(f[k]!);
      }
      return played.at(-1) ?? -1;
    };
    const wins = [0, 0];
    const roundEnds = (): void => {
      wins[0]! += 1;
      seat(hostSeat).match!.send(ARENA.ROUND, round(wins[0]!, 0, [...wins]));
    };
    // The guest's page numbers its frames from its own start. One that was loaded again does not know how far the one
    // before it was, nor how many rounds are over: it goes on from the snapshots (contract §7.4).
    type Snapshot = { a: number; m: number[] };
    let guest: { first: number; next: number } | null = { first: FIRST_TICK, next: FIRST_TICK };
    let playedBefore = 0;
    let again: Promise<Page> | null = null;
    const back = async (): Promise<Page> => {
      const was = seat(1 - hostSeat);
      guest = null;
      was.rt.disconnect();
      const page = await load(was.who, was.token, was.sid);
      // Ben is no longer in the party, so his page goes back by the match id it has kept.
      if (was.who === ben) {
        page.match = await page.rt.joinMatch({ matchId: room });
        page.match.onMessage((message) => page.mail.push(message));
      } else assert.deepEqual(await arriveInDuel(page), { result: 'joined' });
      assert.equal(page.match!.matchId, room);
      assert.deepEqual((await heard(page, ARENA.START)).json<Start>(), starts[1 - hostSeat], 'the same start, once more');
      const first = (await heard(page, ARENA.SNAPSHOT)).json<Snapshot>().a + 1;
      guest = { first, next: first };
      playedBefore = played.length;
      return page;
    };
    const rounds = (n: number): number => (n === hostSeat ? wins[0]! : seat(n).mail.filter((message) => message.opCode === ARENA.SNAPSHOT).at(-1)!.json<Snapshot>().m[1]!);
    const todo: [number, () => unknown][] = [
      [3_000, () => ben.social.party.leave()],
      [6_000, roundEnds],
      [7_000, () => { again = back(); again.then((page) => { if (hostSeat) pages[0] = page; else bens = page; }, () => undefined); }],
      [12_000, roundEnds],
      [17_000, () => { for (const n of [0, 1]) seat(n).match!.send(ARENA.RESULT, result(0, [2, 0], rounds(n))); }],
    ];
    for (let t = 1; todo.length; t += 1) {
      if (guest) {
        seat(1 - hostSeat).match!.send(ARENA.INPUT, inputAt(guest.next, guest.first));
        guest.next += 2;
      }
      seat(hostSeat).match!.send(ARENA.SNAPSHOT, { a: ack(), m: [2, Math.min(wins[0]! + 1, 2), ...wins] });
      while (todo.length && Date.now() - began > todo[0]![0]) await todo.shift()![1]();
      await sleep(Math.max(0, began + (t * 1000) / 30 - Date.now()));
    }
    await again;
    const outcomes = await Promise.all([pages[0], bens].map((page) => heard(page, ARENA.OUTCOME)));
    ack();
    // Not every one: of a page that has to catch up, the hub takes four messages per tick.
    const since = [played.length - playedBefore, guest!.next - guest!.first] as const;
    assert.ok(since[1] > 200 && since[0] > 0.8 * since[1], `the host played ${since[0]} of the ${since[1]} frames since the reload`);
    for (const outcome of outcomes) {
      const { status, winnerSeat, paid } = outcome.json<Record<string, unknown>>();
      assert.deepEqual([status, winnerSeat, paid], ['verified', 0, {}]);
    }
    assert.deepEqual([pages[0], bens].flatMap((page) => page.mail).filter((message) => message.opCode === ARENA.CANCEL), []);
    const id = room.replace(/'/g, '');
    assert.equal(await until('the row', () => psql(`SELECT status || ' ' || paid || ' ' || (winner = '${sqlId(ann.id)}') || ' ' || (loser = '${sqlId(ben.id)}') FROM game.sproto_pvp_result WHERE match_id = '${id}'`)), 'verified true true true');
    assert.equal(psql(`SELECT value::int FROM game.ranked_score WHERE user_id = '${sqlId(ann.id)}' AND board_id = 'sproto_wins' AND variant = ''`), '1');
  });

  await test('Sproto Duel: who is dropped in the room stays until they leave; who never comes ends it', async () => {
    const [ann, ben, cat, dan] = (await Promise.all(['ann', 'ben', 'cat', 'dan'].map(player))) as [Player, Player, Player, Player];
    const go = async (leader: Player, friend: Player): Promise<{ id: string; page: Page }> => {
      await together(leader, friend);
      const id = (await leader.social.party.travel(SPROTO)).travel!.travelId;
      const page = await pageOf(leader, await enter(leader, id, undefined, SPROTO), SPROTO);
      assert.deepEqual(await arriveInDuel(page), { result: 'joined' });
      return { id, page };
    };
    const cancelled = async (page: Page): Promise<unknown> => (await heard(page, ARENA.CANCEL)).json();

    // Kicked while both are in the room, before the start.
    const first = await go(ann, ben);
    const bens = await pageOf(ben, await enter(ben, first.id, undefined, SPROTO), SPROTO);
    assert.deepEqual(await arriveInDuel(bens), { result: 'joined' });
    await ann.social.party.kick(ben.id);
    await sleep(1_000);
    assert.deepEqual([first.page.mail.length, bens.mail.length], [0, 0], 'nobody is put out');
    bens.rt.disconnect();
    assert.deepEqual(await cancelled(first.page), { reason: 'opponent_left', seat: 1 });
    const back = await load(ben, bens.token, bens.sid);
    assert.match(await codeOf(back.rt.joinMatch({ matchId: first.page.matchId! })), /^match_(rejected:match_over|not_found)$/);
    assert.equal(await codeOf(enter(ben, first.id, true, SPROTO)), 'not_on_travel');

    // "Stay here", while the leader waits in the room.
    const second = await go(cat, dan);
    await dan.social.party.stay(second.id);
    assert.deepEqual(await cancelled(second.page), { reason: 'opponent_left', seat: 1 });
  });

  // Sproto Arcade's version of test 25. Its rooms take a reloaded page back at any time, so one reloads four times.
  await test('two friends travel into one Sproto Arcade run and clear it; nobody else gets in', async () => {
    const [ann, ben, cat] = (await Promise.all(['ann', 'ben', 'cat'].map(player))) as [Player, Player, Player];
    await together(ann, ben);
    const party = (await ann.social.party.travel(ARCADE)).travel!;
    assert.equal(party.room, 'private');
    const [annsPage, bensPage] = await Promise.all([ann, ben].map(async (one) => pageOf(one, await enter(one, party.travelId, undefined, ARCADE), ARCADE))) as [Page, Page];
    /** Ben's page loads again, with the same session. */
    const reload = async (old: Page, gone: boolean, hello = true): Promise<Page> => {
      if (gone) old.rt.disconnect();
      const page = await load(ben, bensPage.token, bensPage.sid);
      assert.deepEqual(await arriveInArcade(page, hello), { result: 'joined' });
      assert.equal(page.matchId, old.matchId, 'the same room');
      return page;
    };
    const said = (page: Page, ...ops: number[]): number[] => page.mail.map((message) => message.opCode).filter((op) => ops.includes(op));

    // Ben waits alone, and loads the page again, twice. Nobody has a start without Ann. The second time the hub still has
    // the old connection, which had said hello, and the new page has not.
    assert.deepEqual(await arriveInArcade(bensPage), { result: 'joined' });
    const room = bensPage.matchId!;
    const replaced = await reload(bensPage, true);
    await until("his old page's hello in the lobby", () => replaced.mail.find((message) => message.opCode === CLEAR.lobby && (message.json() as { seats: { pilot: string }[] }).seats[0]?.pilot));
    const early = await reload(replaced, false, false);

    // Someone else with the room's id, from a game page and from the plaza. The quick search and codes lead elsewhere.
    const stranger = await load(cat, (await openGame(cat.token, ARCADE)).gameToken, '');
    const outside = async (): Promise<void> => assert.equal(await codeOf(stranger.rt.joinMatch({ matchId: room })), 'match_rejected:not_in_roster');
    await outside();
    assert.equal(await codeOf(cat.rt.joinMatch({ matchId: room })), 'match_rejected:wrong_scope');
    const quick = await stranger.rt.rpc<{ match_id: string }>('arcade.coop_quick', { level: 1, pilot: 'rivet' });
    assert.ok(quick.match_id && quick.match_id !== room);
    for (const code of ['', 'AAAAA']) assert.equal(await codeOf(stranger.rt.rpc('arcade.coop_join', { code })), 'not_found');
    assert.deepEqual(said(early, CLEAR.start, CLEAR.cancel), []);

    // Ann comes and says hello. When Ben's page has said it too, it starts by itself: the level that the trip has, and the
    // same one for both.
    assert.deepEqual(await arriveInArcade(annsPage), { result: 'joined' });
    assert.equal(annsPage.matchId, room, 'one room for both');
    await sleep(1_000);
    assert.deepEqual([annsPage, early].map((page) => said(page, CLEAR.start)), [[], []], "no start on the word of Ben's old page");
    helloArcade(early);
    assert.deepEqual(seats(await ann.social.party.get()), same('joined', ann, ben));
    const starts = await Promise.all([early, annsPage].map(async (page) => (await heard(page, CLEAR.start)).json() as { seat: number; levelIndex: number; names: string[]; seed: number }));
    const names = [ben.name, ann.name].map((name) => name.slice(0, 16));
    assert.deepEqual(starts.map(({ seat, levelIndex, names: who }) => [seat, levelIndex, who]), [[0, 0, names], [1, 0, names]], 'whoever came first has the first seat');
    assert.equal(starts[0]!.seed, starts[1]!.seed);

    // Ben had loaded the level. His page loads again while the hub still has its old connection. The run waits for it.
    early.match!.send(CLEAR.ready, {});
    await sleep(500); // the room has to have heard it
    const second = await reload(early, false);
    assert.deepEqual((await heard(second, CLEAR.start)).json(), starts[0]);
    annsPage.match!.send(CLEAR.ready, {});
    await sleep(1_000);
    assert.deepEqual([said(annsPage, CLEAR.go), said(second, CLEAR.go)], [[], []], 'no run without him');
    second.match!.send(CLEAR.ready, {});
    await Promise.all([annsPage, second].map((page) => heard(page, CLEAR.go)));
    await outside();

    // Both play. Ben leaves the party: the hub tells the room, and the run goes on. A reload brings him back into it.
    const play = (from: number, ...pages: Page[]): void => { for (const page of pages) page.match!.send(CLEAR.input, { from, frames: new Array<number>(30).fill(1) }); };
    play(5, annsPage, second);
    await ben.social.party.leave();
    second.rt.disconnect();
    await until('that Ben is away', () => annsPage.mail.find((message) => message.opCode === CLEAR.peer && !(message.json() as { present: boolean }).present));
    // The hub no longer leads him there. The page still holds the room's id, and the seat is his for 15 seconds.
    const third = await load(ben, bensPage.token, bensPage.sid);
    third.match = await third.rt.joinMatch({ matchId: room });
    third.match.onMessage((message) => third.mail.push(message));
    helloArcade(third);
    await heard(third, CLEAR.start);
    third.match.send(CLEAR.ready, {});
    await Promise.all([heard(third, CLEAR.go), heard(annsPage, CLEAR.desync)]);
    for (let from = 35; from <= 95; from += 30) play(from, annsPage, third);
    await sleep(500);
    for (const page of [annsPage, third]) page.match!.send(CLEAR.result, { status: 'clear', level: 1, tick: 120, god: false });
    const outcomes = await Promise.all([annsPage, third].map(async (page) => (await heard(page, CLEAR.outcome)).json()));
    assert.deepEqual(outcomes, [ann, ben].map(() => ({ status: 'clear', rewards: { tickets: 20, relics: ['breakwater_coin'] } })));
    assert.deepEqual([annsPage, replaced, early, second, third].flatMap((page) => said(page, CLEAR.cancel, CLEAR.seatDrop)), []);

    // The run is over, and the trip with it.
    const back = async (): Promise<string | undefined> => {
      const arrival = await annsPage.social.arrival({ v: '1' });
      return arrival?.state === 'ended' ? arrival.code : undefined;
    };
    assert.equal(await until('the end of the trip', back), 'room_ended');
  });

  await test('Sproto Arcade: a page that comes in while the old one of its player leaves has a seat', async () => {
    const [ann, ben] = (await Promise.all(['ann', 'ben'].map(player))) as [Player, Player];
    await together(ann, ben);
    const party = (await ann.social.party.travel(ARCADE)).travel!;
    let here = await pageOf(ben, await enter(ben, party.travelId, undefined, ARCADE), ARCADE);
    assert.deepEqual(await arriveInArcade(here, false), { result: 'joined' });
    const room = here.matchId!;
    let next = await load(ben, here.token, here.sid);
    for (let i = 0; i < 40; i += 1) {
      const comes = next.rt.joinMatch({ matchId: room });
      // The old one leaves at once, and up to 1.9 ms later. A timer is too coarse for that.
      const later = performance.now() + (i % 20) / 10;
      while (performance.now() < later) { /* wait */ }
      const leaves = here.match!.leave();
      next.match = await comes;
      const mail: MatchData[] = [];
      next.mail = mail;
      next.match.onMessage((message) => mail.push(message));
      await leaves;
      // Only a page with a seat hears of the lobby.
      await heard(next, CLEAR.lobby);
      [here, next] = [next, here];
    }
  });

  await test('Sproto Arcade: whoever is dropped before the start ends the room, in it or not', async () => {
    const [ann, ben, cat, dan] = (await Promise.all(['ann', 'ben', 'cat', 'dan'].map(player))) as [Player, Player, Player, Player];
    const go = async (leader: Player, friend: Player): Promise<{ id: string; page: Page }> => {
      await together(leader, friend);
      const id = (await leader.social.party.travel(ARCADE)).travel!.travelId;
      const page = await pageOf(leader, await enter(leader, id, undefined, ARCADE), ARCADE);
      assert.deepEqual(await arriveInArcade(page), { result: 'joined' });
      return { id, page };
    };
    const cancelled = async (page: Page): Promise<unknown> => ((await heard(page, CLEAR.cancel)).json() as { reason: string }).reason;

    // Kicked while both are in the room and Ben's page has not said hello yet.
    const first = await go(ann, ben);
    const bens = await pageOf(ben, await enter(ben, first.id, undefined, ARCADE), ARCADE);
    assert.deepEqual(await arriveInArcade(bens, false), { result: 'joined' });
    await ann.social.party.kick(ben.id);
    assert.deepEqual(await Promise.all([first.page, bens].map(cancelled)), ['peer_left', 'peer_left']);
    const back = await load(ben, bens.token, bens.sid);
    assert.match(await codeOf(back.rt.joinMatch({ matchId: first.page.matchId! })), /^match_(rejected:ended|not_found)$/);
    assert.equal(await codeOf(enter(ben, first.id, true, ARCADE)), 'not_on_travel');
    // He opens the game by himself. That visit is no trip, and it does not lead to the room either.
    const visit = await load(ben, (await openGame(ben.token, ARCADE)).gameToken, '');
    assert.equal(await visit.social.arrival({ v: '1' }), null);
    assert.match(await codeOf(visit.rt.joinMatch({ matchId: first.page.matchId! })), /^match_(rejected:ended|not_found)$/);
    assert.ok(![first.page, bens].some((page) => page.mail.some((message) => message.opCode === CLEAR.start)));

    // "Stay here", while the leader waits in the room.
    const second = await go(cat, dan);
    await dan.social.party.stay(second.id);
    assert.equal(await cancelled(second.page), 'peer_left');
  });

  // The People's Bitcoin's version of test 25. The world is public, so a stranger comes in as well.
  await test("three friends travel into one world of The People's Bitcoin, and a kick puts nobody out", async () => {
    const crew = (await Promise.all(['ann', 'ben', 'cat'].map(player))) as [Player, Player, Player];
    const [ann, ben, cat] = crew;
    const eve = await player('eve');
    await Promise.all([ann, ben, eve].map(adult));
    await together(ann, ben, cat);
    const party = (await ann.social.party.travel(BITCOIN)).travel!;
    assert.equal(party.room, 'world');
    // Cat has not said yet that she is 18 or older. Nothing opens before she does.
    assert.equal(await codeOf(enter(cat, party.travelId, true, BITCOIN)), 'mature_required');
    assert.deepEqual([openSessions(cat), seats(await ann.social.party.get())], [[], same('held', ...crew)]);
    await adult(cat);

    const pages = (await Promise.all(crew.map(async (one) => pageOf(one, await enter(one, party.travelId, undefined, BITCOIN), BITCOIN)))) as [Page, Page, Page];
    // A page with another version than the world's hears so, and can come back.
    assert.equal(await codeOf(pages[0].social.arrival({ proto: '1', sim: 'other' })), 'version_mismatch');
    assert.deepEqual(await Promise.all(pages.map(arriveInWorld)), pages.map(() => ({ result: 'joined' })));
    const matchId = pages[0].matchId!;
    assert.deepEqual(new Set(pages.map((page) => page.matchId)), new Set([matchId]), 'one world for all');
    assert.deepEqual(seats(await ann.social.party.get()), same('joined', ...crew));
    // Each has a character there: the world answers their HELLO, and the version is its own.
    await Promise.all(pages.map((page) => heard(page, WORLD.snapshot)));
    const number = (await heard(pages[0], WORLD.welcome)).json<{ world: number }>().world;

    // Somebody else picks it from the list of the worlds.
    const stranger = await load(eve, (await openGame(eve.token, BITCOIN)).gameToken, '');
    const listed = async (): Promise<World> => (await stranger.rt.rpc<{ worlds: World[] }>('pb.worlds', {})).worlds.find((one) => one.matchId === matchId)!;
    assert.deepEqual(await until('three players in the list', async () => { const one = await listed(); return one.players === 3 && one; }), { ...(await listed()), world: number, players: 3 });
    await stranger.rt.joinMatch({ matchId });

    // Ben's page loads again. The world still has his character, and the new page takes it over.
    pages[1].rt.disconnect();
    const again = await load(ben, pages[1].token, pages[1].sid);
    assert.deepEqual(await arriveInWorld(again), { result: 'joined' });
    assert.equal(again.matchId, matchId);

    // Cat is kicked from the party. The world goes on for her, and the trip leads there no more.
    await ann.social.party.kick(cat.id);
    const got = pages[2].mail.length;
    await sleep(1_500);
    assert.ok(pages[2].mail.length > got, 'she still hears the world');
    for (const page of [pages[0], again, pages[2]]) assert.deepEqual(page.mail.filter((message) => message.opCode === WORLD.kick), []);
    assert.equal(await codeOf(enter(cat, party.travelId, true, BITCOIN)), 'not_on_travel');
    // Not when her page loads again either: it shows the list of the worlds.
    pages[2].rt.disconnect();
    const cats = await load(cat, pages[2].token, pages[2].sid);
    assert.deepEqual([await arriveInWorld(cats), cats.matchId], [{ result: 'failed', code: 'removed' }, null]);

    // Ann calls the trip off. The world runs on, and the plaza offers no way back to it any more.
    await ann.social.party.cancelTravel();
    assert.deepEqual([(await ann.social.party.get())!.travel, (await listed()).matchId], [null, matchId]);
  });

  // Test 10j on the live stack, and the list of friends in a world.
  await test("a world of The People's Bitcoin lists hub friends, and old names of the game are asked", async () => {
    const [ann, ben, cat, dan] = (await Promise.all(['ann', 'ben', 'cat', 'dan'].map(player))) as [Player, Player, Player, Player];
    await Promise.all([ann, ben, cat, dan].map(adult));
    await befriend(ann, cat);
    await dan.social.friends.block(ann.id);
    // Ann, Ben and Dan stand in the same world. Cat stays in the plaza.
    const visit = async (page: Page): Promise<void> => {
      const { worlds } = await page.rt.rpc<{ worlds: World[] }>('pb.worlds', {});
      page.matchId = worlds[0]!.matchId;
      page.match = await until('a place in the world', () => page.rt.joinMatch({ matchId: page.matchId! }).catch(() => null), 30_000);
      page.match.onMessage((message) => page.mail.push(message));
      page.match.send(WORLD.hello, { proto: PB_PIN.protocolVersion, sim: PB_PIN.simVersion });
      await heard(page, WORLD.snapshot);
    };
    const pages = await Promise.all([ann, ben, dan].map(async (one) => {
      const { gameToken, sessionId } = await openGame(one.token, BITCOIN);
      return load(one, gameToken, sessionId);
    })) as [Page, Page, Page];
    await Promise.all(pages.map(visit));
    const [anns] = pages;
    const listed = (page: Page): string[] => (page.mail.filter((message) => message.opCode === WORLD.friends).at(-1)?.json<{ friends: { name: string }[] }>().friends ?? []).map((one) => one.name);
    const shows = (page: Page, ...names: Player[]) => until(`the friends ${names.map((one) => one.name).join(', ')}`, () => JSON.stringify(listed(page)) === JSON.stringify(names.map((one) => one.name)), 40_000);
    await shows(anns, cat);
    for (const one of [ben, dan]) anns.match!.send(WORLD.social, { op: 'addFriend', name: one.name });
    await shows(anns, ben, dan, cat);
    // Only the plaza takes a hub friend off.
    anns.match!.send(WORLD.social, { op: 'delFriend', name: cat.name });
    await until('the answer', () => anns.mail.some((message) => message.opCode === WORLD.chat && message.json<{ text?: string }>().text === 'Remove friends in the plaza.'));
    await shows(anns, ben, dan, cat);
    await ann.social.friends.remove(cat.id);
    await shows(anns, ben, dan);

    // The world saves her character when she leaves.
    anns.rt.disconnect();
    interface Moved { names: { userId: string; name: string; state: string }[]; left: number }
    interface Asked { asked: { userId: string; state?: string; error?: string }[]; left: number }
    const move = <T>(body: object): Promise<T> => again.rt.rpc<T>('pb.friends_move', body);
    const again = await load(ann, anns.token, anns.sid);
    const [bens, dans] = [ben, dan].map((one) => ({ userId: one.id, name: one.name, state: 'ask' })) as [Moved['names'][0], Moved['names'][0]];
    // Twenty calls a minute.
    const saved = async () => { const now = await move<Moved>({}); if (now.names.length === 2) return now; await sleep(4_000); return null; };
    assert.deepEqual(await until('the old names', saved, 80_000), { names: [bens, dans], left: 50 });
    assert.equal(await codeOf(ann.rt.rpc('pb.friends_move', {})), 'wrong_scope');
    // Ben says yes later. Dan has blocked her: she cannot tell, and he hears nothing.
    const quiet = dan.heard.length;
    assert.deepEqual(await move<Asked>({ ask: [ben.id, dan.id, cat.id] }), { asked: [{ userId: ben.id, state: 'waits' }, { userId: dan.id, state: 'waits' }, { userId: cat.id, error: 'not_found' }], left: 48 });
    assert.deepEqual(await move<Moved>({}), { names: [{ ...bens, state: 'waits' }, { ...dans, state: 'waits' }], left: 48 });
    const states = async (one: Player, state: 1 | 2) => (await one.social.friends.list(state)).map((other) => other.userId).sort();
    assert.deepEqual([await states(ann, 1), await states(ben, 2), await states(dan, 2)], [[ben.id, dan.id].sort(), [ann.id], []]);
    await until('the request', () => ben.heard.some((line) => line.startsWith('-2 ')));
    assert.deepEqual(dan.heard.slice(quiet), []);
    await ben.social.friends.add({ userId: ann.id });
    assert.deepEqual((await move<Moved>({})).names.map((one) => one.state), ['friends', 'waits']);
    // Now she is on his list as well, where nobody stood.
    await shows(pages[1], ann);
  });

  // Tests 26 and 26p, in the middle of three trips.
  await test('the server crashes during three trips: the parties are still there and get going again', async () => {
    const [ann, ben, cat, dan, eli, fay, gil, hal] = (await Promise.all(['ann', 'ben', 'cat', 'dan', 'eli', 'fay', 'gil', 'hal'].map(player))) as [Player, Player, Player, Player, Player, Player, Player, Player];
    const waiting = await together(ann, ben, cat, dan);
    const playing = await together(eli, fay);
    // Gil is in a world of The People's Bitcoin, and Hal still in the plaza.
    const visiting = await together(gil, hal);
    await Promise.all([gil, hal].map(adult));
    const visit = (await gil.social.party.travel(BITCOIN)).travel!.travelId;
    const gils = await pageOf(gil, await enter(gil, visit, undefined, BITCOIN), BITCOIN);
    assert.deepEqual(await arriveInWorld(gils), { result: 'joined' });
    const numberOf = async (page: Page): Promise<number> => (await heard(page, WORLD.welcome)).json<{ world: number }>().world;
    const world = await numberOf(gils);
    // Ann and Ben are on their way and have a room, but are not in it yet. Cat and Dan have not left the plaza.
    const early = (await ann.social.party.travel(COOP)).travel!.travelId;
    const [annsPage, bensPage] = await Promise.all([ann, ben].map(async (one) => pageOf(one, await enter(one, early)))) as [Page, Page];
    const room = await until('a room', async () => (await annsPage.social.arrival(VERSIONS))?.matchId);
    assert.equal((await until('the same room', async () => (await bensPage.social.arrival(VERSIONS))?.matchId)), room);
    // Eli and Fay are in the middle of their game.
    const late = (await eli.social.party.travel(COOP)).travel!.travelId;
    const inGame = await Promise.all([eli, fay].map(async (one) => pageOf(one, await enter(one, late))));
    assert.deepEqual(await Promise.all(inGame.map(arrive)), [{ result: 'joined' }, { result: 'joined' }]);

    // Killed, not stopped: nothing gets to tidy up.
    compose(['kill', 'nakama']);
    compose(['start', 'nakama']);
    await waitReady();

    const back = async (one: Player): Promise<void> => {
      one.rt = await socket(one.token);
      one.social = createSocial({ rpc: (id, body) => one.rt.rpc(id, body), realtime: one.rt });
    };
    await Promise.all([ann, ben, cat, dan, eli, fay, gil, hal].map(back));
    for (const [was, ...members] of [[waiting, ann, ben, cat, dan], [playing, eli, fay], [visiting, gil, hal]] as [PartyView, ...Player[]][]) {
      for (const one of members) {
        const now = (await one.social.party.get())!;
        assert.deepEqual([now.partyId, now.leaderId, now.members.map((m) => m.userId)], [was.partyId, was.leaderId, was.members.map((m) => m.userId)]);
      }
    }

    // The first trip goes on: Cat and Dan still take their seats, and all four meet in a new room.
    assert.deepEqual(seats(await ann.social.party.get()), { ...same('entered', ann, ben), ...same('held', cat, dan) });
    const pages = await Promise.all([
      load(ann, annsPage.token, annsPage.sid),
      load(ben, bensPage.token, bensPage.sid),
      ...[cat, dan].map(async (one) => pageOf(one, await enter(one, early))),
    ]);
    assert.deepEqual(await Promise.all(pages.map(arrive)), pages.map(() => ({ result: 'joined' })));
    assert.equal(new Set(pages.map((page) => page.matchId)).size, 1);
    assert.notEqual(pages[0]!.matchId, room, 'the old room is gone');

    // The second trip had people in its room, so it is over. The leader starts another one right away.
    const elis = await load(eli, inGame[0]!.token, inGame[0]!.sid);
    assert.deepEqual(await arrive(elis), { result: 'failed', code: 'room_ended' });
    const fresh = (await eli.social.party.travel(COOP)).travel!.travelId;
    const restarted = await Promise.all([eli, fay].map(async (one) => pageOf(one, await enter(one, fresh, true))));
    assert.deepEqual(await Promise.all(restarted.map(arrive)), [{ result: 'joined' }, { result: 'joined' }]);
    assert.equal(new Set(restarted.map((page) => page.matchId)).size, 1);
    for (const one of [eli, fay]) assert.equal(openSessions(one).length, 1);

    // The third one goes on although Gil was in the world: it has the same number and another match.
    assert.deepEqual(seats(await gil.social.party.get()), { ...same('joined', gil), ...same('held', hal) });
    const visitors = await Promise.all([load(gil, gils.token, gils.sid), pageOf(hal, await enter(hal, visit, undefined, BITCOIN), BITCOIN)]);
    assert.deepEqual(await Promise.all(visitors.map(arriveInWorld)), [{ result: 'joined' }, { result: 'joined' }]);
    assert.equal(visitors[0]!.matchId, visitors[1]!.matchId);
    assert.notEqual(visitors[0]!.matchId, gils.matchId);
    assert.deepEqual(await Promise.all(visitors.map(numberOf)), [world, world]);
  });
} finally {
  for (const rt of open) rt.disconnect();
  psql(`UPDATE game.server_flags SET state = 'off' WHERE key IN ('${FLAGS.join("','")}')`);
  psql(`DELETE FROM game.server_flags WHERE key IN ('${OWNERS_FLAGS.join("','")}')`);
}

/** One message on a bare socket, as any program could send it. Returns what came back for it. */
async function raw(token: string, message: object): Promise<string> {
  const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/ws?lang=en&status=false&format=json&token=${encodeURIComponent(token)}`);
  try {
    return await new Promise<string>((done, fail) => {
      const timer = setTimeout(() => fail(new Error(`no answer to ${JSON.stringify(message)}`)), 10_000);
      ws.onopen = () => ws.send(JSON.stringify({ cid: '1', ...message }));
      ws.onerror = () => fail(new Error('the socket failed'));
      ws.onmessage = ({ data }) => {
        if (!String(data).includes('"cid":"1"')) return;
        clearTimeout(timer);
        done(String(data));
      };
    });
  } finally {
    ws.close();
  }
}

if (failures) process.exit(1);
console.log('friends and parties on the live stack ok');
process.exit(0);
