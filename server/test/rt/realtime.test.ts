// Live realtime checks against the compose stack (server/docker-compose.yml):
//   docker compose -f server/docker-compose.yml up --build -d && npm run test:rt
// Real sockets through the SDK client: plaza placement and pose propagation,
// chat guard (send/receive/history, rate limit, disallowed room), matchmaker
// scope, and NOBU scores from an unranked session through leaderboard.top.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createRealtime, HubSdkError, type HubRealtime, type MatchData } from '../../../packages/hub-sdk/src/index.ts';
import { call, guest, login, openGame, psql, waitReady } from '../dup/harness.ts';

const BASE = process.env.NAKAMA_URL ?? 'http://127.0.0.1:7350';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until<T>(what: string, fn: () => T | undefined | null | false, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

function socket(token: string): HubRealtime {
  return createRealtime({ serverUrl: BASE, getToken: () => token, reconnect: false });
}

interface LiveCount { hard: number; soft: number; kinds: { duel: number; arena: number; coop: number; racer: number } }
/** maint.live, asked until it counts a match of `kind` or three seconds pass. Returns the last answer. */
async function liveCount(kind: keyof LiveCount['kinds']): Promise<LiveCount> {
  let live = (await call('maint.live', {})).body as unknown as LiveCount;
  for (let i = 0; i < 30 && !(live.kinds[kind] >= 1); i += 1) {
    await sleep(100);
    live = (await call('maint.live', {})).body as unknown as LiveCount;
  }
  return live;
}

let failures = 0;
async function test(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL ${name}\n${error instanceof Error ? error.stack : String(error)}`);
  }
}

await waitReady();

await test('three hub sockets share a shard and see each other move', async () => {
  const users = await Promise.all([guest(), guest(), guest()]);
  const rts = users.map((u) => socket(u.token));
  await Promise.all(rts.map((rt) => rt.connect()));
  const placed = await Promise.all(rts.map((rt) => rt.rpc<{ matchId: string; shard: number; room: string }>('hub.join', {})));
  assert.equal(new Set(placed.map((p) => p.matchId)).size, 1, 'least-full placement keeps a quiet server on one shard');
  assert.equal(placed[0]!.room, `hub.${placed[0]!.shard}`);
  const inbox: MatchData[][] = [[], [], []];
  const matches = [];
  for (let i = 0; i < 3; i += 1) {
    const m = await rts[i]!.joinMatch({ matchId: placed[i]!.matchId });
    m.onMessage((msg) => inbox[i]!.push(msg));
    matches.push(m);
  }
  await until('snapshot for the third joiner', () => inbox[2]!.find((m) => m.opCode === 2));
  const snap = inbox[2]!.find((m) => m.opCode === 2)!.json<{ roster: { u: string }[] }>();
  for (const u of users) assert.ok(snap.roster.some((e) => e.u === u.userId), 'roster has everyone');
  matches[0]!.send(1, [150, 178, 4200, 10, 1]);
  const delta = await until('delta with player 0', () =>
    inbox[1]!.filter((m) => m.opCode === 3).map((m) => m.json<{ p: number[][] }>()).find((d) => d.p.some((r) => r[1] === 150)),
  );
  assert.ok(delta);
  const status = await call('hub.join', {}, (await login('nobu')).gameToken);
  assert.equal(status.body.error, 'wrong_scope', 'game sessions cannot enter the plaza');
  for (const rt of rts) rt.disconnect();
});

await test('chat: send, receive, history, rate limit, disallowed room', async () => {
  const [a, b] = await Promise.all([guest(), guest()]);
  const ra = socket(a.token);
  const rb = socket(b.token);
  await Promise.all([ra.connect(), rb.connect()]);
  const room = `hub.${9000 + Math.floor(Math.random() * 900)}`;
  const ca = await ra.joinChat({ room });
  const cb = await rb.joinChat({ room });
  const got: string[] = [];
  cb.onMessage((m) => got.push(m.content.text));
  await ca.send({ text: '  hello   plaza  ', color: 'red' });
  await until('message at b', () => got.includes('hello plaza'));
  await assert.rejects(ca.send('hello plaza'), (e: unknown) => e instanceof HubSdkError && e.code === 'chat_duplicate');
  for (let i = 0; i < 4; i += 1) await ca.send(`line ${i}`);
  await assert.rejects(ca.send('too fast'), (e: unknown) => e instanceof HubSdkError && e.code === 'chat_rate_limited');
  const history = await cb.history({ limit: 10 });
  assert.equal(history.messages[0]!.content.text, 'line 3', 'newest first');
  assert.equal(history.messages.at(-1)!.content.text, 'hello plaza');
  assert.equal(history.messages.at(-1)!.content.color, 'red');
  await assert.rejects(ra.joinChat({ room: 'pb.trade' }), (e: unknown) => e instanceof HubSdkError && e.code === 'room_not_allowed');
  const report = await ra.rpc<{ ok: boolean }>('chat.report', { channelId: ca.id, messageId: history.messages[0]!.messageId, userId: b.userId, reason: 'test' });
  assert.equal(report.ok, true);
  ra.disconnect();
  rb.disconnect();
});

await test('matchmaker scope: hub sessions only for hub-scope games', async () => {
  const hub = await guest();
  const rt = socket(hub.token);
  await rt.connect();
  await assert.rejects(
    rt.addMatchmaker({ query: '+properties.game:sproto', minCount: 2, maxCount: 2, stringProperties: { game: 'sproto' } }),
    (e: unknown) => e instanceof HubSdkError && e.code === 'wrong_scope',
  );
  const ok = await rt.addMatchmaker({ query: '+properties.game:sproto-fighter', minCount: 2, maxCount: 2, stringProperties: { game: 'sproto-fighter', wager: '0', sim: 'rt-test' } });
  assert.ok(ok.ticket, 'Sproto Fighter still matchmakes on the hub session');
  await rt.removeMatchmaker(ok.ticket);
  rt.disconnect();
});

// A duel's label has a game and no kind, so the drain tells it by the game (games/maint.ts).
await test('maint.live counts a live duel as a hard match', async () => {
  const [a, b] = await Promise.all([guest(), guest()]);
  const ra = socket(a.token);
  const rb = socket(b.token);
  await Promise.all([ra.connect(), rb.connect()]);
  try {
    const matched: string[] = [];
    ra.onMatchmakerMatched((m) => matched.push(m.matchId ?? ''));
    const ticket = { query: '+properties.game:sproto-fighter', minCount: 2, maxCount: 2, stringProperties: { game: 'sproto-fighter', wager: '0', sim: 'rt-test' } };
    await Promise.all([ra.addMatchmaker(ticket), rb.addMatchmaker(ticket)]);
    // Nakama's matchmaker runs on an interval (15 s by default).
    const matchId = await until('a duel from the matchmaker', () => matched[0], 45_000);
    const before = (await call('maint.live', {})).body as unknown as LiveCount;
    await ra.joinMatch({ matchId });
    await rb.joinMatch({ matchId });
    const live = await liveCount('duel');
    assert.ok(live.kinds.duel >= 1 && live.hard >= 1, JSON.stringify(live));
    assert.ok(live.soft <= before.soft, `the duel is not counted as soft: ${JSON.stringify(before)} then ${JSON.stringify(live)}`);
  } finally {
    ra.disconnect();
    rb.disconnect();
  }
});

// Sproto Fighter duel on the real runtime: a HELLO with the pinned fingerprint reaches START, and a
// scripted fight that presses every button (Block = 4096 included) settles with the winner the
// vendored simulation computes, instead of a forfeit from a refused input batch.
const SPROTO_PIN = JSON.parse(readFileSync(new URL('../../modules/vendor/sproto-sim.pin.json', import.meta.url), 'utf8')) as { simVersion: string };
const sprotoSim = (() => {
  const context = vm.createContext({});
  vm.runInContext(readFileSync(new URL('../../modules/vendor/sproto-sim.js', import.meta.url), 'utf8'), context);
  return vm.runInContext('SprotoSim', context) as {
    PLAYABLE_FIGHTERS: string[];
    createState(fighter: string, mode: string, opponent: string): { winner: number | null };
    step(state: object, inputs: [number, number]): void;
  };
})();
/**
 * Send one seat's whole input stream the way the game does (Sproto-Fighter src/net/rollback.ts):
 * the hub's ACK (op 9, {have}) says how many frames it holds, and the next batches go from there, so
 * a batch the server dropped is sent again. At most a few batches wait for an ACK: Nakama drops what
 * its match queue cannot hold, and a slow server steps the simulation for every frame it is given.
 */
async function streamInputs(match: { send(op: number, body: unknown): void }, mail: MatchData[], masks: number[], over: () => boolean): Promise<void> {
  const BATCH = 120; // the most one INPUTS message may carry
  const IN_FLIGHT = 4 * BATCH;
  let held = 0; // frames the hub has ACKed
  let sent = 0; // the next frame to send
  let read = 0;
  let progress = Date.now();
  while (held < masks.length && !over()) {
    for (; read < mail.length; read += 1) {
      if (mail[read]!.opCode !== 9) continue;
      const { have } = mail[read]!.json<{ have: number }>();
      assert.ok(Number.isInteger(have) && have >= held && have <= masks.length, `ACK ${have} after ${held}`);
      if (have > held) progress = Date.now();
      held = have;
      sent = have;
    }
    for (; sent < masks.length && sent < held + IN_FLIGHT; sent += BATCH) match.send(8, { start: sent, masks: masks.slice(sent, sent + BATCH) });
    if (Date.now() - progress > 15_000) throw new Error(`the hub stopped at frame ${held} of ${masks.length}`);
    await sleep(10);
  }
}

await test('sproto duel: the pinned sim starts, every button streams, the KO settles', async () => {
  const [a, b] = await Promise.all([guest(), guest()]);
  const ra = socket(a.token);
  const rb = socket(b.token);
  await Promise.all([ra.connect(), rb.connect()]);
  try {
    const matched: string[] = [];
    ra.onMatchmakerMatched((m) => matched.push(m.matchId ?? ''));
    const ticket = { query: `+properties.game:sproto-fighter +properties.sim:${SPROTO_PIN.simVersion}`, minCount: 2, maxCount: 2, stringProperties: { game: 'sproto-fighter', wager: '0', sim: SPROTO_PIN.simVersion } };
    await Promise.all([ra.addMatchmaker(ticket), rb.addMatchmaker(ticket)]);
    const matchId = await until('a duel from the matchmaker', () => matched[0], 45_000);
    const mailA: MatchData[] = [];
    const mailB: MatchData[] = [];
    const ma = await ra.joinMatch({ matchId });
    const mb = await rb.joinMatch({ matchId });
    ma.onMessage((msg) => mailA.push(msg));
    mb.onMessage((msg) => mailB.push(msg));
    ma.send(1, { fighter: sprotoSim.PLAYABLE_FIGHTERS[0], stage: 'ranch', sim: SPROTO_PIN.simVersion });
    mb.send(1, { fighter: sprotoSim.PLAYABLE_FIGHTERS[1], stage: 'ranch', sim: SPROTO_PIN.simVersion });
    const first = await until('START or CANCEL', () => mailA.find((m) => m.opCode === 2 || m.opCode === 7));
    assert.equal(first.opCode, 2, `HELLO with the pinned sim is accepted: ${JSON.stringify(first.json())}`);
    const start = first.json<{ seat: number; fighters: [string, string] }>();
    const [seat0, seat1] = start.seat === 0 ? [ma, mb] : [mb, ma];

    // Seat 0 walks in and attacks; seat 1 presses random buttons, Block often.
    const BTN = { left: 1, right: 2, up: 4, down: 8, light: 16, medium: 32, heavy: 64, launcher: 128, bolt: 256, grab: 512, special: 1024, dash: 2048, block: 4096 };
    let seed = 7;
    const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    const local = sprotoSim.createState(start.fighters[0], 'versus', start.fighters[1]);
    const script: [number, number][] = [];
    for (let f = 0; f < 36000 && local.winner === null; f++) {
      const m0 = BTN.right | (rand() < 0.5 ? BTN.heavy : BTN.light);
      let m1 = 0;
      for (const bit of Object.values(BTN)) if (rand() < (bit === BTN.block ? 0.3 : 0.1)) m1 |= bit;
      script.push([m0, m1]);
      sprotoSim.step(local, [m0, m1]);
    }
    assert.ok(local.winner === 0 || local.winner === 1, `the script reaches a KO (${local.winner})`);
    assert.ok(script.some((p) => p[1] & BTN.block), 'the script presses Block');
    const over = () => mailA.some((m) => m.opCode === 6 || m.opCode === 7);
    const [mail0, mail1] = start.seat === 0 ? [mailA, mailB] : [mailB, mailA];
    await Promise.all([
      streamInputs(seat0, mail0, script.map((p) => p[0]), over),
      streamInputs(seat1, mail1, script.map((p) => p[1]), over),
    ]);
    const outcome = (await until('OUTCOME', () => mailA.find((m) => m.opCode === 6 || m.opCode === 7), 15_000)).json<{ reason: string; winnerSeat: number }>();
    assert.equal(outcome.reason, 'verified', JSON.stringify(outcome));
    assert.equal(outcome.winnerSeat, local.winner, 'the server and the simulation agree on the winner');
  } finally {
    ra.disconnect();
    rb.disconnect();
  }
});

await test('sproto duel: a Relic fighter needs its Relic on the account', async () => {
  const [a, b] = await Promise.all([guest(), guest()]);
  const ra = socket(a.token);
  const rb = socket(b.token);
  await Promise.all([ra.connect(), rb.connect()]);
  /** Pair the two, HELLO with these fighters, and return the first START or CANCEL. */
  const pair = async (fighterA: string, fighterB: string): Promise<MatchData> => {
    const matched: string[] = [];
    const off = ra.onMatchmakerMatched((m) => matched.push(m.matchId ?? ''));
    const ticket = { query: `+properties.game:sproto-fighter +properties.sim:${SPROTO_PIN.simVersion}`, minCount: 2, maxCount: 2, stringProperties: { game: 'sproto-fighter', wager: '0', sim: SPROTO_PIN.simVersion } };
    await Promise.all([ra.addMatchmaker(ticket), rb.addMatchmaker(ticket)]);
    const matchId = await until('a duel from the matchmaker', () => matched[0], 45_000);
    if (typeof off === 'function') off();
    const mail: MatchData[] = [];
    const ma = await ra.joinMatch({ matchId });
    const mb = await rb.joinMatch({ matchId });
    ma.onMessage((msg) => mail.push(msg));
    ma.send(1, { fighter: fighterA, stage: 'ranch', sim: SPROTO_PIN.simVersion });
    mb.send(1, { fighter: fighterB, stage: 'ranch', sim: SPROTO_PIN.simVersion });
    const first = await until('START or CANCEL', () => mail.find((m) => m.opCode === 2 || m.opCode === 7));
    await Promise.all([ma.leave(), mb.leave()]);
    return first;
  };
  try {
    const refused = await pair('captain', 'rivet');
    assert.equal(refused.opCode, 7);
    assert.equal(refused.json<{ reason: string }>().reason, 'fighter_locked');
    // The Crown, earned the way a player earns it.
    const game = await openGame(a.token, 'sproto');
    const crown = await call('session.event', { eventId: 'sproto.boss_defeated', data: { boss: 'tinubu', elapsed: 60 }, key: 'rt-crown' }, game.gameToken);
    assert.equal(crown.body.granted, 'tinubu_crown', JSON.stringify(crown.body));
    const owner = await pair('captain', 'rivet');
    assert.equal(owner.opCode, 2, JSON.stringify(owner.json()));
  } finally {
    ra.disconnect();
    rb.disconnect();
  }
});

await test('sproto fighter: ranked players meet each other and nobody else', async () => {
  const flag = async (state: 'on' | 'off') => {
    psql(`UPDATE game.server_flags SET state = '${state}', updated_at = now() WHERE key = 'fighter_ranked'`);
    await sleep(6500); // a flag is cached for 5 s
  };
  const sim = SPROTO_PIN.simVersion;
  const signedIn = async () => {
    const who = await guest();
    const name = `rk${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const claimed = await call('account.claim', { username: name, email: `${name}@example.test`, password: crypto.randomUUID() }, who.token);
    assert.equal(claimed.body.claimed, true, JSON.stringify(claimed.body));
    return who;
  };
  interface Check { open?: boolean; reason?: string; rating?: number; duels?: number }
  /** fighter.ranked_check as Caddy passes it on, from this address (documentation addresses, RFC 5737). */
  const check = async (who: { token: string }, address: string): Promise<Check> => {
    const response = await fetch(`${BASE}/v2/rpc/fighter.ranked_check?unwrap=true`, {
      method: 'POST', body: '{}', signal: AbortSignal.timeout(20_000),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${who.token}`, 'X-Forwarded-For': address },
    });
    return (await response.json()) as Check;
  };
  const [a, b, c, d, stranger] = [await signedIn(), await signedIn(), await guest(), await signedIn(), await guest()];
  const [ra, rb, rc, rd, rs] = [a, b, c, d, stranger].map((who) => socket(who.token)) as [HubRealtime, HubRealtime, HubRealtime, HubRealtime, HubRealtime];
  await Promise.all([ra, rb, rc, rd, rs].map((rt) => rt.connect()));
  const matched = new Map<HubRealtime, string[]>();
  for (const rt of [ra, rb, rc, rd]) {
    matched.set(rt, []);
    rt.onMatchmakerMatched((m) => matched.get(rt)!.push(m.matchId ?? ''));
  }
  const ticket = (wager: string, query = `+properties.game:sproto-fighter +properties.wager:${wager} +properties.sim:${sim}`) =>
    ({ query, minCount: 2, maxCount: 2, stringProperties: { game: 'sproto-fighter', wager, sim, rematch: 'none' } });
  const refused = (code: string) => (e: unknown) => e instanceof HubSdkError && (e.code === code || e.message.includes(code));
  /** Joins the pair's match with both, says HELLO, and returns what each was told first. */
  const sit = async (matchId: string, other = rb) => {
    const mail: MatchData[][] = [[], []];
    const seats = [await ra.joinMatch({ matchId }), await other.joinMatch({ matchId })];
    seats.forEach((match, i) => {
      match.onMessage((msg) => mail[i]!.push(msg));
      match.send(1, { fighter: sprotoSim.PLAYABLE_FIGHTERS[i]!, stage: 'ranch', sim });
    });
    const first = await Promise.all(mail.map((box) => until('START or CANCEL', () => box.find((m) => m.opCode === 2 || m.opCode === 7))));
    assert.deepEqual(first.map((m) => m.opCode), [2, 2], JSON.stringify(first[0]!.json()));
    return { mail, seats, ranked: first.map((m) => m.json<{ ranked?: unknown }>().ranked) };
  };
  try {
    await flag('off');
    assert.deepEqual(await check(a, '203.0.113.7'), { open: false, reason: 'ranked_off' });
    await assert.rejects(ra.addMatchmaker(ticket('ranked')), refused('ranked_off'));
    await flag('on');
    assert.equal((await check(stranger, '203.0.113.9')).reason, 'sign_in_required');
    await assert.rejects(rs.addMatchmaker(ticket('ranked')), refused('sign_in_required'));
    await assert.rejects(ra.addMatchmaker(ticket('ranked')), refused('check_first'));
    await assert.rejects(ra.addMatchmaker({ ...ticket('ranked'), stringProperties: { game: 'sproto-fighter-ranked', wager: 'ranked', sim } }), refused('wrong_scope'));
    assert.deepEqual([(await check(a, '203.0.113.7')).open, (await check(b, '198.51.100.20')).open], [true, true]);

    // One ranked player, one quick player whose queries take anybody of this game, one wager: nobody fits. To Nakama a tab
    // or a line end is no space: what stands around it is one value.
    await ra.addMatchmaker(ticket('ranked'));
    const wide = ['+properties.game:sproto-fighter', ...['\t', '\n'].map((gap) => `+properties.wager:ranked x${gap}+properties.game:sproto-fighter`)];
    const quick = [];
    for (const query of wide) quick.push(await rc.addMatchmaker({ ...ticket('0'), query }));
    await sleep(20_000); // the matchmaker runs every 15 s
    for (const { ticket: id } of quick) await rc.removeMatchmaker(id);
    const wager = await rd.addMatchmaker(ticket('1'));
    await sleep(17_000);
    await rd.removeMatchmaker(wager.ticket);
    assert.deepEqual([ra, rc, rd].map((rt) => matched.get(rt)), [[], [], []]);
    await rb.addMatchmaker(ticket('ranked'));
    const matchId = await until('a ranked duel', () => matched.get(ra)![0], 45_000);
    assert.equal(await until('the same duel for the other one', () => matched.get(rb)![0]), matchId);

    const duel = await sit(matchId);
    assert.deepEqual(duel.ranked, [0, 1].map(() => ({ rated: true, rating: 1000, win: 16, draw: 0, lose: -16 })));
    await duel.seats[1]!.leave();
    const outcome = (await until('OUTCOME', () => duel.mail[0]!.find((m) => m.opCode === 6), 20_000)).json<{ reason: string; record: unknown }>();
    assert.deepEqual([outcome.reason, outcome.record], ['forfeit', { state: 'changed', change: 16, rating: 1016, duels: 1 }]);

    // The same two from one address: a duel without a rating.
    await sleep(3000); // the first match ends
    for (const who of [a, b]) assert.equal((await check(who, '203.0.113.7')).open, true);
    await Promise.all([ra, rb].map((rt) => rt.addMatchmaker(ticket('ranked'))));
    const again = await sit(await until('a second ranked duel', () => matched.get(ra)![1], 45_000));
    assert.deepEqual(again.ranked, [0, 1].map(() => ({ rated: false, reason: 'same_network' })));
    await Promise.all(again.seats.map((match) => match.leave()));
    const [mine, theirs] = [await check(a, '203.0.113.7'), await check(b, '198.51.100.20')];
    assert.deepEqual([mine.rating, mine.duels, theirs.rating, theirs.duels], [1016, 1, 984, 1]);
    assert.deepEqual([rc, rd].map((rt) => matched.get(rt)), [[], []]);

    // Two tickets of one player and two opponents: both pairs get a match, and the newer one is played.
    await sleep(3000);
    for (const [who, address] of [[a, '203.0.113.7'], [b, '198.51.100.20'], [d, '192.0.2.30']] as const) assert.equal((await check(who, address)).open, true);
    for (const rt of [ra, ra, rb, rd]) await rt.addMatchmaker(ticket('ranked'));
    await until('two duels', () => matched.get(ra)!.length === 4 && matched.get(rb)!.length === 3 && matched.get(rd)!.length === 1, 45_000);
    const pairs = [[rb, matched.get(rb)![2]!], [rd, matched.get(rd)![0]!]] as const;
    assert.deepEqual(new Set(pairs.map(([, id]) => id)), new Set(matched.get(ra)!.slice(2)));
    const first = await Promise.all(pairs.map(async ([rt, id]) => {
      const heard: MatchData[] = [];
      const match = await rt.joinMatch({ matchId: id });
      match.onMessage((msg) => heard.push(msg));
      await sleep(1000);
      return { rt, id, match, told: heard.map((m) => ({ op: m.opCode, body: m.json<{ reason?: string; record?: unknown }>() })) };
    }));
    const [over, open] = [first.filter((duel) => duel.told.length), first.filter((duel) => !duel.told.length)];
    assert.deepEqual(over.map((duel) => duel.told.map(({ op, body }) => [op, body.reason, body.record])), [[[7, 'other_duel', { state: 'unchanged', reason: 'no_result' }]]]);
    assert.equal(open.length, 1);

    // In that duel one stream goes on alone while the other player waits: nobody gains or loses.
    const rated = await sit(open[0]!.id, open[0]!.rt);
    assert.deepEqual(rated.ranked.map((own) => (own as { rated: boolean }).rated), [true, true]);
    const started = Date.now();
    for (let frame = 0; !rated.mail[0]!.some((m) => m.opCode === 6 || m.opCode === 7) && Date.now() - started < 20_000; frame += 6) {
      rated.seats[0]!.send(8, { start: frame, masks: [0, 0, 0, 0, 0, 0] });
      if (frame < 60) rated.seats[1]!.send(8, { start: frame, masks: [0, 0, 0, 0, 0, 0] });
      await sleep(100);
    }
    for (const box of rated.mail) {
      const end = box.find((m) => m.opCode === 6 || m.opCode === 7)!;
      assert.deepEqual([end.opCode, end.json<{ reason: string }>().reason, end.json<{ record: unknown }>().record], [7, 'stalled', { state: 'unchanged', reason: 'no_result' }]);
    }
    assert.ok(Date.now() - started > 9000, 'not before 10 s');
    const still = await check(a, '203.0.113.7');
    assert.deepEqual([still.rating, still.duels], [1016, 1]);
  } finally {
    for (const rt of [ra, rb, rc, rd, rs]) rt.disconnect();
    await flag('off');
  }
});

await test('sproto fighter: a room with a code, from create to the record', async () => {
  const [a, b, c] = await Promise.all([guest(), guest(), guest()]);
  const [ra, ra2, rb, rc] = [socket(a.token), socket(a.token), socket(b.token), socket(c.token)];
  await Promise.all([ra.connect(), ra2.connect(), rb.connect(), rc.connect()]);
  const sim = SPROTO_PIN.simVersion;
  const room = async (guest: { token: string }, name: 'create' | 'join', code?: string) =>
    (await call(`fighter.room_${name}`, { sim, code }, guest.token)).body as { code?: string; matchId?: string; error?: string };
  const sit = async (rt: HubRealtime, matchId: string) => {
    const mail: MatchData[] = [];
    const match = await rt.joinMatch({ matchId });
    match.onMessage((msg) => mail.push(msg));
    const first = () => until('START or CANCEL', () => mail.find((m) => m.opCode === 2 || m.opCode === 7));
    return { match, mail, first, hello: (fighter: string) => match.send(1, { fighter, stage: 'ranch', sim }) };
  };
  try {
    // A new room of the same account ends the one before, and tells whoever is in it.
    const before = await room(a, 'create');
    const old = await sit(ra, before.matchId!);
    const made = await room(a, 'create');
    assert.match(made.code ?? '', /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/, JSON.stringify(made));
    assert.equal((await old.first()).json<{ reason: string }>().reason, 'room_closed');
    assert.equal((await room(b, 'join', before.code)).error, 'room_not_found');

    const page = await sit(ra, made.matchId!);
    page.hello(sprotoSim.PLAYABLE_FIGHTERS[0]!);
    await assert.rejects(rb.joinMatch({ matchId: made.matchId! }), /not_a_player/, 'the match id is no invitation');
    assert.equal((await room(b, 'join', ` ${made.code!.toLowerCase()} `)).matchId, made.matchId);
    assert.equal((await room(c, 'join', made.code)).error, 'room_full');
    const friend = await sit(rb, made.matchId!);
    await until('the friend in the presences of the creator', () => page.match.presences.some((p) => p.userId === b.userId));
    assert.equal((await room(c, 'join', made.code)).error, 'room_not_found', 'the code ends when the friend is in');
    await assert.rejects(rc.joinMatch({ matchId: made.matchId! }), /not_a_player/);

    // The creator's page is loaded again: it was ready, the new one is not, so the friend alone starts nothing.
    const host = await sit(ra2, made.matchId!);
    friend.hello(sprotoSim.PLAYABLE_FIGHTERS[1]!);
    await sleep(1000);
    assert.deepEqual([...host.mail, ...friend.mail].map((m) => m.opCode), []);
    assert.deepEqual(page.mail.map((m) => [m.opCode, m.json<{ reason: string }>().reason]), [[7, 'open_elsewhere']], 'the page it took over from is told, and nobody else');
    host.hello(sprotoSim.PLAYABLE_FIGHTERS[0]!);
    const [startA, startB] = [await host.first(), await friend.first()];
    assert.deepEqual([startA.opCode, startB.opCode], [2, 2], JSON.stringify(startA.json()));
    const { seat, names } = startA.json<{ seat: number; names: string[] }>();
    assert.equal(seat, 0, 'the creator has the first seat');

    // The friend leaves for good: a loss, and both have it in their record.
    const masks = new Array<number>(120).fill(0);
    for (const side of [host, friend]) side.match.send(8, { start: 0, masks });
    await until('the frames at the hub', () => host.mail.some((m) => m.opCode === 9 && m.json<{ have: number }>().have === 120));
    rb.disconnect();
    const outcome = (await until('OUTCOME', () => host.mail.find((m) => m.opCode === 6), 20_000)).json<{ reason: string; winnerSeat: number }>();
    assert.deepEqual([outcome.reason, outcome.winnerSeat], ['forfeit', 0]);
    interface FighterRecord { wins: number; losses: number; draws: number; last: { result: string; mode: string; opponent: string; at: number }[] }
    // The record is written after OUTCOME, so the first answer may not have it yet.
    const record = async (who: { token: string }) => {
      let got = (await call('fighter.record', {}, who.token)).body as unknown as FighterRecord;
      for (let i = 0; i < 20 && !got.last.length; i += 1) {
        await sleep(200);
        got = (await call('fighter.record', {}, who.token)).body as unknown as FighterRecord;
      }
      return got;
    };
    const [mine, theirs] = [await record(a), await record(b)];
    assert.deepEqual([mine.wins, mine.losses, mine.draws, theirs.wins, theirs.losses, theirs.draws], [1, 0, 0, 0, 1, 0]);
    assert.deepEqual(mine.last.map((line) => [line.result, line.mode, line.opponent]), [['win', 'room', names[1]]]);
    assert.ok(names[1], 'the friend has a name');
    assert.ok(Math.abs(mine.last[0]!.at - Date.now()) < 120_000);

    // Several requests at once leave the account with one room.
    const burst = await Promise.all([1, 2, 3, 4].map(() => room(c, 'create')));
    const rooms = burst.filter((answer) => answer.code);
    assert.ok(rooms.length >= 1, JSON.stringify(burst));
    assert.ok(burst.every((answer) => answer.code || answer.error === 'rate_limited'), JSON.stringify(burst));
    const open: string[] = [];
    for (const answer of rooms) if ((await room(b, 'join', answer.code)).matchId) open.push(answer.matchId!);
    assert.equal(open.length, 1, JSON.stringify(burst));
  } finally {
    ra.disconnect();
    ra2.disconnect();
    rb.disconnect();
    rc.disconnect();
  }
});

await test('coop battle: a device given back and another one claimed at once: the answer names the new one', async () => {
  const { gameToken } = await login('sproto-coop-battle');
  const rt = socket(gameToken);
  await rt.connect();
  try {
    const pin = JSON.parse(readFileSync(new URL('../../modules/vendor/coop-sim.pin.json', import.meta.url), 'utf8')) as { contentSha256: string };
    const { matchId } = await rt.rpc<{ matchId: string }>('coop.room_create', {});
    const match = await rt.joinMatch({ matchId });
    const answers: string[][] = [];
    match.onMessage((msg) => { if (msg.opCode === 2 || msg.opCode === 14) answers.push(msg.json<{ yours: string[] }>().yours); });
    const claim = (device: string): void => match.send(1, { t: 'hello', protocol: 1, fingerprint: pin.contentSha256, devices: [device] });
    claim('k1');
    await until('the first seat', () => answers.length === 1);
    // Two messages sent together are nearly always in one step of the match, so a few rounds have one that is.
    const expected = [['k1']];
    for (let round = 0; round < 10; round += 1) {
      const [back, next] = round % 2 ? ['gp0', 'k1'] : ['k1', 'gp0'];
      match.send(16, { t: 'release', device: back });
      claim(next!);
      expected.push([next!]);
      await until('the answer', () => answers.length === expected.length);
    }
    assert.deepEqual(answers, expected);
  } finally {
    rt.disconnect();
  }
});

await test('NOBU score from an unranked session shows in leaderboard.top (ms); god mode posts nothing', async () => {
  const session = await login('nobu');
  const value = 15000 + Math.floor(Math.random() * 1000);
  const posted = await call('score.submit', { boardId: 'nobu_trial_time', value, meta: { level: 1 } }, session.gameToken);
  assert.deepEqual(posted.body, { accepted: true, posted: true, value, order: 'asc' });
  const top = await call('leaderboard.top', { boardId: 'nobu_trial_time', variant: '1' }, session.hub.token);
  assert.equal((top.body.me as { value?: number }).value, value);
  const god = await call('score.submit', { boardId: 'nobu_trial_time', value: 15000, meta: { level: 2, godMode: true } }, session.gameToken);
  assert.deepEqual(god.body, { accepted: false, reason: 'god_mode' });
  const level2 = await call('leaderboard.top', { boardId: 'nobu_trial_time', variant: '2' }, session.hub.token);
  assert.equal(level2.body.me, null);
});

// Sproto Racer online races (games/racer_match.ts): the vendored match host on the real runtime.
// The racer_online flag has no seeded row, and with no row nothing opens.
const RACER_PIN = JSON.parse(readFileSync(new URL('../../modules/vendor/racer-sim.pin.json', import.meta.url), 'utf8')) as { netVersion: string; simVersion: string };
const racerSim = (() => {
  const context = vm.createContext({});
  vm.runInContext(readFileSync(new URL('../../modules/vendor/racer-sim.js', import.meta.url), 'utf8'), context);
  return vm.runInContext('RacerSim', context) as {
    contentManifest(): { cars: { id: string }[]; drivers: string[] };
    api(): { controlsToIntentFrame(tick: number, controls: object): object; encodeIntentFrame(frame: object): Uint8Array };
  };
})();
const RACER_OP = { HELLO: 1, WELCOME: 2, READY: 3, START: 4, INPUT: 5, LOBBY: 9, PING: 10, PONG: 11, INPUTS: 14, KEYFRAME: 17, SEAT: 18, ERROR: 19 };
const racerVersions = { version: RACER_PIN.netVersion, simVersion: RACER_PIN.simVersion };
const racerTicket = {
  query: `+properties.game:sproto-racer +properties.version:${RACER_PIN.netVersion} +properties.simVersion:${RACER_PIN.simVersion} +properties.mode:race`,
  minCount: 2,
  maxCount: 6,
  stringProperties: { game: 'sproto-racer', mode: 'race', ...racerVersions },
};
const racerHello = (extra: Record<string, unknown> = {}) => {
  const content = racerSim.contentManifest();
  return { v: RACER_PIN.netVersion, sim: RACER_PIN.simVersion, car: content.cars[0]!.id, driver: content.drivers[0]!, ...extra };
};
/** INPUT: seat, one frame, then the 12-byte frame for `tick` with the throttle held. */
function racerInput(seat: number, tick: number): Uint8Array {
  const api = racerSim.api();
  const bytes = new Uint8Array(14);
  bytes[0] = seat;
  bytes[1] = 1;
  bytes.set(api.encodeIntentFrame(api.controlsToIntentFrame(tick, { throttle: 1, steer: 0 })), 2);
  return bytes;
}

// A stack that already ran this suite still has the row; start from none again.
if (psql(`DELETE FROM game.server_flags WHERE key = 'racer_online' RETURNING key`).includes('racer_online')) await sleep(6500);

await test('racer: with the flag off no room opens', async () => {
  const ada = await login('sproto-racer');
  const version = await call('racer.version', {}, ada.gameToken);
  assert.equal(version.body.simVersion, RACER_PIN.simVersion, 'the runtime loaded the pinned bundle');
  assert.equal(version.body.enabled, false);
  assert.equal((await call('racer.room_create', racerVersions, ada.gameToken)).body.error, 'online_off');
  const rt = socket(ada.gameToken);
  await rt.connect();
  await assert.rejects(rt.addMatchmaker(racerTicket), (e: unknown) => e instanceof HubSdkError);
  rt.disconnect();
  assert.equal((await call('racer.version', {}, (await guest()).token)).body.error, 'wrong_scope', 'a plaza session is not a game session');
});

psql(`INSERT INTO game.server_flags (key, state) VALUES ('racer_online', 'on') ON CONFLICT (key) DO UPDATE SET state = 'on', allowlist = '{}', percent = 0, updated_at = now()`);
await sleep(6500);

await test('racer: a private room races, a dropped player comes back', async () => {
  const ada = await login('sproto-racer');
  const bea = await login('sproto-racer');
  const cy = await login('sproto-racer');
  assert.equal((await call('racer.version', {}, ada.gameToken)).body.enabled, true);
  const created = await call('racer.room_create', { game: 'sproto-racer', ...racerVersions, courseId: 'track02', mode: 'race', maxSeats: 2 }, ada.gameToken);
  assert.equal(created.body.error, undefined, JSON.stringify(created.body));
  const matchId = String(created.body.matchId);
  const joined = await call('racer.room_join', { game: 'sproto-racer', code: created.body.code, ...racerVersions }, bea.gameToken);
  assert.equal(joined.body.matchId, matchId);
  const ra = socket(ada.gameToken);
  const rb = socket(bea.gameToken);
  const rc = socket(cy.gameToken);
  await Promise.all([ra.connect(), rb.connect(), rc.connect()]);
  await assert.rejects(rc.joinMatch({ matchId }), 'finding the match id is not an invitation');
  rc.disconnect();
  const mailA: MatchData[] = [];
  const mailB: MatchData[] = [];
  const ma = await ra.joinMatch({ matchId });
  const mb = await rb.joinMatch({ matchId });
  ma.onMessage((msg) => mailA.push(msg));
  mb.onMessage((msg) => mailB.push(msg));
  ma.send(RACER_OP.HELLO, racerHello({ name: 'admin <script>' }));
  mb.send(RACER_OP.HELLO, racerHello());
  const welcome = (await until('welcome', () => mailA.find((msg) => msg.opCode === RACER_OP.WELCOME))).json<{ sim: string; phase: string; room: { courseId: string } }>();
  assert.equal(welcome.sim, RACER_PIN.simVersion);
  assert.equal(welcome.phase, 'lobby');
  assert.equal(welcome.room.courseId, 'track02');
  const lobby = (await until('both in the lobby', () => mailA.filter((msg) => msg.opCode === RACER_OP.LOBBY).map((msg) => msg.json<{ players: { name: string }[] }>()).find((l) => l.players.length === 2)));
  assert.ok(lobby.players.every((p) => /^[A-Za-z0-9 _.-]{1,24}$/.test(p.name)), `hub names, cleaned: ${JSON.stringify(lobby.players.map((p) => p.name))}`);
  assert.ok(!lobby.players.some((p) => p.name.includes('admin')), 'the name in HELLO is not used');

  ma.send(RACER_OP.READY, { ready: true });
  mb.send(RACER_OP.READY, { ready: true });
  const startMsg = await until('start', () => mailA.find((msg) => msg.opCode === RACER_OP.START));
  const startedAt = Date.now();
  const start = startMsg.json<{ serverTick: number; you: number; race: { startTick: number; courseId: string; seats: { kind: string }[] } }>();
  assert.equal(start.race.courseId, 'track02');
  assert.deepEqual(start.race.seats.map((s) => s.kind), ['remote', 'remote', 'ai', 'ai', 'ai', 'ai']);
  // Each player holds the throttle, every input stamped a tenth of a second ahead of the server's tick.
  const raceTick = () => Math.floor(start.serverTick + ((Date.now() - startedAt) * 60) / 1000) - start.race.startTick;
  const seatB = (await until('start for the second player', () => mailB.find((msg) => msg.opCode === RACER_OP.START))).json<{ you: number }>().you;
  let driving = true;
  const pump = setInterval(() => {
    const tick = raceTick() + 6;
    if (!driving || tick < 0) return;
    ma.send(RACER_OP.INPUT, racerInput(start.you, tick));
    mb.send(RACER_OP.INPUT, racerInput(seatB, tick));
  }, 16);
  try {
    await until('one hundred relayed input batches', () => mailA.filter((msg) => msg.opCode === RACER_OP.INPUTS).length >= 100, 12_000);
    assert.ok(mailA.filter((msg) => msg.opCode === RACER_OP.INPUTS).every((msg) => msg.data.length >= 7), 'binary batches');
    assert.equal(mailA.filter((msg) => msg.opCode === RACER_OP.ERROR).length, 0);
    ma.send(RACER_OP.PING, new Uint8Array([7, 0, 0, 0]));
    const pong = await until('pong', () => mailA.find((msg) => msg.opCode === RACER_OP.PONG));
    assert.deepEqual([...pong.data.slice(0, 4)], [7, 0, 0, 0]);

    // The second player's socket drops: the AI takes the kart. A new socket gets the whole race state back.
    driving = false;
    rb.disconnect();
    const handed = await until('seat handed to the AI', () => mailA.find((msg) => msg.opCode === RACER_OP.SEAT));
    assert.deepEqual([...handed.data.slice(0, 2)], [seatB, 0]);
    const rb2 = socket(bea.gameToken);
    await rb2.connect();
    const back: MatchData[] = [];
    const mb2 = await rb2.joinMatch({ matchId });
    mb2.onMessage((msg) => back.push(msg));
    mb2.send(RACER_OP.HELLO, racerHello());
    const again = (await until('welcome back', () => back.find((msg) => msg.opCode === RACER_OP.WELCOME))).json<{ phase: string; you: number }>();
    assert.equal(again.phase, 'race');
    assert.equal(again.you, seatB);
    const chunk = await until('the full state', () => back.find((msg) => msg.opCode === RACER_OP.KEYFRAME));
    assert.ok(chunk.data.length > 4 && chunk.data.length <= 4096, `keyframe chunk of ${chunk.data.length} bytes`);

    const metrics = await call('racer.metrics', { matchId });
    const loop = metrics.body.loopMs as { count: number; mean: number; max: number; overBudget: number; recentP99: number };
    const host = metrics.body.host as Record<string, number>;
    console.log(`     racer loop: ${loop.count} loops, mean ${loop.mean} ms, recent p99 ${loop.recentP99} ms, max ${loop.max} ms, over budget ${loop.overBudget}`);
    assert.equal(metrics.body.phase, 'race');
    assert.ok(host.inputFrames! > 200, `input frames taken: ${host.inputFrames}`);
    assert.equal(host.rejectedMalformed, 0);
    assert.equal(host.rejectedSeat, 0);
    assert.equal(host.rejectedThrown, 0);
    assert.ok(loop.mean < 8, `mean loop ${loop.mean} ms`);
    assert.equal((await call('racer.metrics', { matchId }, ada.gameToken)).body.error, 'unauthorized');
    // A deploy drain waits for this race.
    const live = await liveCount('racer');
    assert.ok(live.kinds.racer >= 1 && live.hard >= 1, JSON.stringify(live));
    const count = await call('racer.online_count', { game: 'sproto-racer' }, ada.gameToken);
    assert.ok(Number(count.body.count) >= 2, JSON.stringify(count.body));
    rb2.disconnect();
  } finally {
    clearInterval(pump);
    ra.disconnect();
  }
});

await test('racer: a quick-race pair is given a public room', async () => {
  const ada = await login('sproto-racer');
  const bea = await login('sproto-racer');
  const ra = socket(ada.gameToken);
  const rb = socket(bea.gameToken);
  await Promise.all([ra.connect(), rb.connect()]);
  await assert.rejects(ra.addMatchmaker({ ...racerTicket, stringProperties: { ...racerTicket.stringProperties, simVersion: 'feedfacefeedface' } }), (e: unknown) => e instanceof HubSdkError);
  const matched: string[] = [];
  ra.onMatchmakerMatched((m) => matched.push(m.matchId ?? ''));
  await Promise.all([ra.addMatchmaker(racerTicket), rb.addMatchmaker(racerTicket)]);
  // Nakama's matchmaker runs on an interval (15 s by default).
  const matchId = await until('a room from the matchmaker', () => matched[0], 45_000);
  const mail: MatchData[] = [];
  const ma = await ra.joinMatch({ matchId });
  ma.onMessage((msg) => mail.push(msg));
  ma.send(RACER_OP.HELLO, racerHello());
  const welcome = (await until('welcome', () => mail.find((msg) => msg.opCode === RACER_OP.WELCOME))).json<{ phase: string; room: { maxHumans: number } }>();
  assert.equal(welcome.phase, 'lobby');
  assert.equal(welcome.room.maxHumans, 6);
  // The game's own search finds the room while it has places. A label is searchable about a second after it changes.
  const query = `+label.kind:sproto_racer +label.open:T +label.version:${RACER_PIN.netVersion} +label.simVersion:${RACER_PIN.simVersion} +label.mode:race +label.players:<6`;
  let listed: { label: string } | undefined;
  for (let i = 0; i < 50 && !listed; i += 1) {
    listed = (await rb.listMatches({ query })).find((m) => m.matchId === matchId && JSON.parse(m.label).players === 1);
    if (!listed) await sleep(100);
  }
  assert.ok(listed, 'the room is in the search with its one player counted');
  const found = await rb.joinMatchByQuery({ query, maxSize: 6, pick: 'fullest' });
  assert.equal(found?.matchId, matchId);
  assert.deepEqual(await rb.listMatches({ query: `${query} +label.players:<1` }), [], 'the player count in the label is a number the search can compare');
  ra.disconnect();
  rb.disconnect();
});

await test('racer: with the flag turned off, an open room takes nobody new, and its own player can still come back', async () => {
  const ada = await login('sproto-racer');
  const bea = await login('sproto-racer');
  const created = await call('racer.room_create', { game: 'sproto-racer', ...racerVersions, courseId: 'track02', mode: 'race' }, ada.gameToken);
  const matchId = String(created.body.matchId);
  const ra = socket(ada.gameToken);
  const again = socket(ada.gameToken);
  const rb = socket(bea.gameToken);
  await Promise.all([ra.connect(), again.connect(), rb.connect()]);
  const sit = async (rt: HubRealtime) => {
    const mail: MatchData[] = [];
    const match = await rt.joinMatch({ matchId });
    match.onMessage((msg) => mail.push(msg));
    match.send(RACER_OP.HELLO, racerHello());
    await until('welcome', () => mail.some((msg) => msg.opCode === RACER_OP.WELCOME));
  };
  await sit(ra);
  const invited = await call('racer.room_join', { game: 'sproto-racer', code: created.body.code, ...racerVersions }, bea.gameToken);
  assert.equal(invited.body.matchId, matchId, JSON.stringify(invited.body));
  psql(`DELETE FROM game.server_flags WHERE key = 'racer_online'`);
  await sleep(6500); // each node keeps a flag for 5 s
  assert.equal((await call('racer.room_join', { game: 'sproto-racer', code: created.body.code, ...racerVersions }, bea.gameToken)).body.error, 'online_off');
  await assert.rejects(rb.joinMatch({ matchId }), /online_off/, 'an invitation from before does not open the door either');
  await sit(again);
  ra.disconnect();
  again.disconnect();
  rb.disconnect();
});

// Leave the flags table as it was found: the duplication suite checks the seeded rows exactly.
psql(`DELETE FROM game.server_flags WHERE key = 'racer_online'`);

console.log('\nRealtime suite');
if (failures) {
  console.error(`${failures} realtime test(s) failed`);
  process.exit(1);
}
console.log('realtime docker tests ok');
