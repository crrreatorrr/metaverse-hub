// Friends, parties and travelling together on the live stack (docs/contracts/social-travel.md §13, tests
// 1, 3, 25 and 26). Run it like realtime.test.ts:
//   docker compose -f server/docker-compose.yml up --build -d && npm run test:rt
// Real accounts, real sockets through the SDK, real rooms of Coop Battle, Sproto Fighter and Sproto Arcade. It kills
// the server once, in the middle of two trips. The switches are on only while it runs. With a word after the file name,
// only the tests with that word in their name run.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRealtime, HubSdkError, type HubRealtime, type MatchData, type MatchHandle } from '../../../packages/hub-sdk/src/index.ts';
import { createSocial, runPartyArrival, type HubSocial, type PartyArrivalResult, type PartyView } from '../../../packages/hub-sdk/src/social.ts';
import { BASE, call, compose, guest, openGame, psql, redeemPortalTicket, sleep, sqlId, waitReady } from '../dup/harness.ts';

const COOP = 'sproto-coop-battle';
const PIN = JSON.parse(readFileSync(new URL('../../modules/vendor/coop-sim.pin.json', import.meta.url), 'utf8')) as { contentSha256: string };
const VERSIONS = { protocol: '1', fingerprint: PIN.contentSha256 };
const OP = { hello: 1, welcome: 2, ready: 3, start: 4 };
const FIGHTER = 'sproto-fighter';
const SIM = /SPROTO_SIM_VERSION\s*=\s*['"]([0-9a-f]+)['"]/.exec(readFileSync(new URL('../../modules/vendor/sproto-sim.js', import.meta.url), 'utf8'))![1]!;
const DUEL = { hello: 1, start: 2, inputs: 8, outcome: 6, cancel: 7, ack: 9 };
const ARCADE = 'sproto-arcade';
const CLEAR = { hello: 1, lobby: 2, start: 3, ready: 4, go: 5, input: 10, desync: 12, result: 14, outcome: 15, peer: 16, seatDrop: 17, cancel: 19 };
const FLAGS = ['social_friends', 'social_party', 'party_coop_battle'];
/** They have no row until an owner adds it, and that is off. */
const NEW_FLAGS = ['party_fighter', 'party_arcade'];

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

const heard = (page: Page, op: number): Promise<MatchData> => until(`message ${op}`, () => page.mail.find((message) => message.opCode === op));
const seats = (party: PartyView | null): Record<string, string> =>
  Object.fromEntries((party?.travel?.seats ?? []).map((seat) => [seat.userId, seat.code ? `${seat.state}:${seat.code}` : seat.state]));
const openSessions = (who: Player): string[] => psql(`SELECT session_id FROM game.game_session WHERE user_id = '${sqlId(who.id)}' AND state = 'open'`).split('\n').filter(Boolean);
const same = (value: string, ...players: Player[]): Record<string, string> => Object.fromEntries(players.map((one) => [one.id, value]));

await waitReady();
const before = psql(`SELECT string_agg(key || '=' || state, ' ' ORDER BY key) FROM game.server_flags WHERE key IN ('${[...FLAGS, ...NEW_FLAGS].join("','")}')`);
psql(`UPDATE game.server_flags SET state = 'on' WHERE key IN ('${FLAGS.join("','")}')`);
for (const key of NEW_FLAGS) psql(`INSERT INTO game.server_flags (key, state) VALUES ('${key}', 'on') ON CONFLICT (key) DO UPDATE SET state = 'on', updated_at = now()`);
// A node keeps a flag for five seconds.
await sleep(5_500);

try {
  await test('the three flags came switched off, and those of the later rooms have no row', async () => {
    assert.equal(before, 'party_coop_battle=off social_friends=off social_party=off');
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
    // Nakama tells the others on its own time: first that the old connection is gone, then that Ben is here again.
    const others = [ann, ben, dan].map((one) => one.id).sort().join();
    await until('the other three, each once', () => pages[2]!.match!.presences.map((one) => one.userId).sort().join() === others);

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

  // Test 26, in the middle of two trips.
  await test('the server crashes during two trips: both parties are still there and get going again', async () => {
    const [ann, ben, cat, dan, eli, fay] = (await Promise.all(['ann', 'ben', 'cat', 'dan', 'eli', 'fay'].map(player))) as [Player, Player, Player, Player, Player, Player];
    const waiting = await together(ann, ben, cat, dan);
    const playing = await together(eli, fay);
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
    await Promise.all([ann, ben, cat, dan, eli, fay].map(back));
    for (const [was, ...members] of [[waiting, ann, ben, cat, dan], [playing, eli, fay]] as [PartyView, ...Player[]][]) {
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
  });
} finally {
  for (const rt of open) rt.disconnect();
  psql(`UPDATE game.server_flags SET state = 'off' WHERE key IN ('${FLAGS.join("','")}')`);
  psql(`DELETE FROM game.server_flags WHERE key IN ('${NEW_FLAGS.join("','")}')`);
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
