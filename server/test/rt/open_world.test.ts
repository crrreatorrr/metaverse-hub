// The Open World rooms on the live stack: real accounts, friends, blocks and sessions, and real sockets
// through the SDK (docs/realtime.md "Open World room"). The rules themselves are in
// server/test/games/open_world_room.test.ts. Run it like realtime.test.ts:
//   docker compose -f server/docker-compose.yml up --build -d && npm run test:rt
// The two flags are on only while it runs. It waits twice for the check that every player gets each 30 s.
import assert from 'node:assert/strict';
import { createRealtime, HubSdkError, type HubRealtime, type MatchHandle } from '../../../packages/hub-sdk/src/index.ts';
import { BASE, call, guest, openGame, psql, sleep, waitReady } from '../dup/harness.ts';

const GAME = 'sproto-open-world';
const OP = { pose: 1, settings: 2, greet: 3, refresh: 4, hello: 11, near: 12, moves: 13, greeted: 14, out: 15 };
const HERE = [25_600, 1_350, 9_600, 64, 2];

interface Entry { s: number; u: string; c: number; p: number[]; n?: string }
interface Mail { op: number; body: { t?: number; all?: 1; add?: Entry[]; del?: number[]; you?: number; reason?: string; from?: number; to?: number; p?: number[][] } }

/** One game page: its session, its socket, and what the room sent. */
interface Page { userId: string; name: string; hub: string; token: string; rt: HubRealtime; match: MatchHandle; mail: Mail[]; slot: number }

const open: HubRealtime[] = [];

async function until<T>(what: string, look: () => T | undefined | null | false, ms = 5_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const found = look();
    if (found) return found;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

const refusal = async (work: Promise<unknown>): Promise<string> => work.then(() => 'ok', (error: unknown) => (error instanceof HubSdkError ? error.code : String(error)));

async function socket(token: string): Promise<HubRealtime> {
  const rt = createRealtime({ serverUrl: BASE, getToken: () => token, reconnect: false });
  open.push(rt);
  await rt.connect();
  return rt;
}

async function page(who: { userId: string; name: string; hub: string }, token: string): Promise<Page> {
  const rt = await socket(token);
  const match = await rt.joinViaRpc('openworld.join', { v: 1 }, { v: '1' });
  const one: Page = { ...who, token, rt, match, mail: [], slot: -1 };
  match.onMessage((message) => one.mail.push({ op: message.opCode, body: message.json() }));
  one.slot = (await until('HELLO', () => one.mail.find(({ op }) => op === OP.hello))).body.you!;
  return one;
}

let made = 0;
async function player(): Promise<Page> {
  const who = await guest();
  const name = `ow${(made += 1)}${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`;
  const claimed = await call('account.claim', { username: name, email: `${name}@example.test`, password: 'correct-horse-1' }, who.token);
  assert.equal(claimed.body.error, undefined, JSON.stringify(claimed.body));
  return page({ userId: who.userId, name, hub: who.token }, (await openGame(who.token, GAME)).gameToken);
}

function stand(one: Page, pose = HERE): void {
  one.match.send(OP.settings, { class: 1, show: 0, slow: 0 });
  one.match.send(OP.pose, pose);
}

/** Everyone who is not told to do something else stays awake, as the game does: the page says again where its player stands. */
const awake = new Map<Page, number[]>();
const beat = setInterval(() => { for (const [one, pose] of awake) one.match.send(OP.pose, pose); }, 2_000);

/** Their player goes there and stays. A beat with the old place could reach the room before it has told anybody of the new one. */
function walk(one: Page, pose: number[]): void {
  awake.set(one, pose);
  one.match.send(OP.pose, pose);
}

/** The entries this page would draw now. */
function drawn(one: Page): Map<number, Entry> {
  const map = new Map<number, Entry>();
  for (const { op, body } of one.mail) {
    if (op !== OP.near) continue;
    if (body.all) map.clear();
    for (const slot of body.del ?? []) map.delete(slot);
    for (const entry of body.add ?? []) map.set(entry.s, entry);
  }
  return map;
}
/** Nakama tells a connection that was sent away nothing: this message is all the page gets. */
const sentAway = (one: Page): string | undefined => (one.mail.at(-1)?.op === OP.out ? one.mail.at(-1)!.body.reason : undefined);
const sees = (one: Page, other: Page): Entry | undefined => drawn(one).get(other.slot);

const flag = (key: string, state: string): string => psql(`INSERT INTO game.server_flags (key, state) VALUES ('${key}', '${state}') ON CONFLICT (key) DO UPDATE SET state = EXCLUDED.state, updated_at = now()`);

await waitReady();
const before = psql("SELECT state FROM game.server_flags WHERE key = 'social_friends'");
try {
  // Both flags are off after every migration, and the second one has no row at all.
  assert.deepEqual([before, psql("SELECT count(*) FROM game.server_flags WHERE key = 'open_world_presence'")], ['off', '0']);
  const early = await openGame((await guest()).token, GAME);
  const first = await socket(early.gameToken);
  assert.equal(await refusal(first.rpc('openworld.join', { v: 1 })), 'unsupported');
  flag('social_friends', 'on');
  await sleep(5_500);
  assert.equal(await refusal(first.rpc('openworld.join', { v: 1 })), 'unsupported');
  flag('open_world_presence', 'on');
  await sleep(5_500);
  const features = await call('profile.get', {}, early.gameToken) as { body: { features?: string[] } };
  assert.ok(features.body.features?.includes('openworld.v1'), JSON.stringify(features.body.features));
  assert.equal(await refusal(first.rpc('openworld.join', { v: 2 })), 'version_mismatch');
  assert.equal(await refusal((await socket((await guest()).token)).rpc('openworld.join', { v: 1 })), 'wrong_scope');

  // Two strangers in one room see each other, without names.
  const [ann, bob] = [await player(), await player()];
  // New players go to the emptiest room. After a load test there may be several: they close after two minutes.
  assert.equal(ann.match.matchId, bob.match.matchId, 'both in the only room');
  for (const one of [ann, bob]) {
    stand(one);
    awake.set(one, HERE);
  }
  await until('both to see each other', () => sees(ann, bob) && sees(bob, ann));
  assert.deepEqual(sees(ann, bob), { s: bob.slot, u: bob.userId, c: 1, p: HERE });
  walk(bob, [25_700, 1_350, 9_600, 64, 2]);
  await until('a row', () => ann.mail.some(({ op, body }) => op === OP.moves && body.p!.some(([slot, x]) => slot === bob.slot && x === 25_700)));

  // Friends see the name as soon as the game asks for a new look.
  for (const [me, other] of [[ann, bob], [bob, ann]] as const) await me.rt.rpc('friends.add', { userId: other.userId });
  bob.match.send(OP.refresh, {});
  await until('the names', () => sees(ann, bob)?.n === bob.name && sees(bob, ann)?.n === ann.name);
  ann.match.send(OP.greet, { to: bob.slot });
  await until('the wave', () => bob.mail.some(({ op, body }) => op === OP.greeted && body.from === ann.slot && body.to === bob.slot));

  // Nobody hears of a muted player's waves, and they are not told.
  psql(`INSERT INTO game.chat_mute (user_id, until) VALUES ('${ann.userId}', now() + interval '1 hour')`);
  ann.match.send(OP.refresh, {});
  await sleep(3_200);
  const waves = () => bob.mail.filter(({ op }) => op === OP.greeted).length;
  ann.match.send(OP.greet, { to: bob.slot });
  await sleep(1_000);
  assert.equal(waves(), 1);
  psql(`DELETE FROM game.chat_mute WHERE user_id = '${ann.userId}'`);
  ann.match.send(OP.refresh, {});
  await sleep(3_200);
  ann.match.send(OP.greet, { to: bob.slot });
  await until('a wave after the mute', () => waves() === 2);

  // Whoever sends far more than the game does is sent away for a minute. The others play on.
  const loud = await player();
  stand(loud);
  await until('the third player', () => sees(ann, loud) && sees(bob, loud));
  // Over several ticks: of one burst the room gets only what its queue holds, 128 here and 256 on the server.
  const noise = setInterval(() => { for (let i = 0; i < 100; i += 1) loud.match.send(OP.refresh, {}); }, 100);
  await until('flood', () => sentAway(loud) === 'flood').finally(() => clearInterval(noise));
  await until('the third player to be gone', () => !sees(ann, loud) && !sees(bob, loud));
  assert.equal(await refusal(loud.rt.joinMatch({ matchId: ann.match.matchId }, { v: '1' })), 'match_rejected:try_later');
  walk(bob, [25_750, 1_350, 9_600, 64, 2]);
  await until('a row after it', () => ann.mail.some(({ op, body }) => op === OP.moves && body.p!.some(([slot, x]) => slot === bob.slot && x === 25_750)));

  // A block takes both away, for good.
  await ann.rt.rpc('friends.block', { userId: bob.userId });
  ann.match.send(OP.refresh, {});
  await until('both to be gone', () => !sees(ann, bob) && !sees(bob, ann));
  const [annHad, bobHad] = [ann.mail.length, bob.mail.length];
  for (const one of [ann, bob]) walk(one, [25_800, 1_350, 9_600, 64, 2]);
  await sleep(1_000);
  assert.deepEqual([ann.mail.slice(annHad), bob.mail.slice(bobHad)], [[], []]);

  // A second page of the same account gets the same room and takes over.
  const again = await page(ann, ann.token);
  assert.equal(again.match.matchId, ann.match.matchId);
  await until('the old page to be told', () => sentAway(ann) === 'replaced');
  awake.delete(ann);
  assert.notEqual(again.slot, ann.slot);
  stand(again);
  awake.set(again, HERE);
  await until('the new page to be visible', () => again.mail.some(({ op, body }) => op === OP.near && body.all));
  // What the old page still sends does not count. The new one hears nothing of the blocked player either, wherever they go.
  const seenFrom = again.mail.length;
  stand(ann);
  walk(bob, [25_850, 1_350, 9_600, 64, 2]);
  await sleep(1_000);
  assert.deepEqual([again.mail.slice(seenFrom), sentAway(ann)], [[], 'replaced']);

  // The session ends elsewhere: the room notices with its next check.
  await call('session.close', {}, bob.token);
  await until('session_closed', () => sentAway(bob) === 'session_closed', 35_000);
  awake.delete(bob);
  assert.equal(await refusal(bob.rt.joinMatch({ matchId: bob.match.matchId }, { v: '1' })), 'match_rejected:session_closed');

  // The switch goes off: everyone out, and nobody in.
  flag('open_world_presence', 'off');
  await until('off', () => sentAway(again) === 'off', 40_000);
  assert.equal(await refusal(first.joinMatch({ matchId: again.match.matchId }, { v: '1' })), 'match_rejected:unsupported');
  console.log('open world rooms on the live stack ok');
} finally {
  clearInterval(beat);
  for (const rt of open) rt.disconnect();
  if (before) flag('social_friends', before);
  psql("DELETE FROM game.server_flags WHERE key = 'open_world_presence'");
}
process.exit(0);
