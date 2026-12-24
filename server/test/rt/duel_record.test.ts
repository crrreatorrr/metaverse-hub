// The record of an online duel on the live stack (docs/games/sproto-arena.md, "The record"): two real sockets play a
// scripted match, and what the check worker gets out of the queue is what the hub passed on. Then the answer to a
// disputed one: its win and the title. The flags are on only while this runs.
//   docker compose -f server/docker-compose.yml up --build -d && npm run test:rt
import assert from 'node:assert/strict';
import { createRealtime, type HubRealtime, type MatchData, type MatchHandle } from '../../../packages/hub-sdk/src/index.ts';
import { BASE, call, guest, num, openGame, psql, sleep, sqlId, waitReady } from '../dup/harness.ts';
import { readFrames, type DuelRecord } from '../games/duel_frames.ts';
import { FIRST_TICK, OP, input, piece, result, round } from '../games/sproto_arena_script.ts';

const SIM = 'rt-duel-record';
const FLAGS = "('check_duel', 'check_pays')";
const LOOP_MS = 1000 / 30;

async function until<T>(what: string, look: () => T | undefined | null | false, ms = 10_000): Promise<T> {
  for (const end = Date.now() + ms; ; await sleep(20)) {
    const found = look();
    if (found) return found;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
  }
}

interface Page { userId: string; rt: HubRealtime; match: MatchHandle; got: MatchData[] }
const open: HubRealtime[] = [];

/** A signed-in player with a Sproto Duel session and its socket. */
async function player(): Promise<{ userId: string; rt: HubRealtime }> {
  const who = await guest();
  const username = `duel${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const claimed = await call('account.claim', { username, email: `${username}@example.test`, password: 'correct-horse-1' }, who.token);
  assert.equal(claimed.body.error, undefined, JSON.stringify(claimed.body));
  const { gameToken } = await openGame(who.token, 'sproto', true);
  const rt = createRealtime({ serverUrl: BASE, getToken: () => gameToken, reconnect: false });
  open.push(rt);
  await rt.connect();
  return { userId: who.userId, rt };
}

type Result = ReturnType<typeof result>;
interface Played { id: string; bySeat: Page[]; hostSeat: number; seed: number; outcome: Record<string, unknown>; pieces: number }

/** Seat 0 wins two rounds in 17 seconds; `says` is what the pages report. */
async function play(says: [Result, Result]): Promise<Played> {
  const [a, b] = await Promise.all([player(), player()]);
  const { matchId } = await a.rt.rpc<{ matchId: string }>('sproto.room_create', { v: '2' });
  const join = async (who: { userId: string; rt: HubRealtime }): Promise<Page> => {
    const match = await who.rt.joinMatch({ matchId });
    const got: MatchData[] = [];
    match.onMessage((message) => got.push(message));
    match.send(OP.HELLO, { v: '2', staff: 'duel_staff_sproto', sim: SIM });
    return { ...who, match, got };
  };
  const first = await join(a);
  const second = await join(b);
  const start = await until('START', () => second.got.find((message) => message.opCode === OP.START)?.json<{ seat: number; hostSeat: number; seed: number; record?: boolean }>());
  assert.equal(start.record, true, 'START says that the match is recorded');
  const bySeat = start.seat ? [first, second] : [second, first];
  const host = bySeat[start.hostSeat]!;
  const other = bySeat[1 - start.hostSeat]!;

  const began = Date.now();
  let pieces = 0;
  const todo: [number, () => void][] = [
    [6_000, () => host.match.send(OP.ROUND, round(1, 0, [1, 0]))],
    [12_000, () => host.match.send(OP.ROUND, round(2, 0, [2, 0]))],
    [17_000, () => bySeat.forEach((page, seat) => page.match.send(OP.RESULT, says[seat]!))],
  ];
  for (let t = 1; Date.now() - began < 20_000 && !host.got.some((message) => message.opCode === OP.OUTCOME); t += 1) {
    other.match.send(OP.INPUT, input(t));
    host.match.send(OP.SNAPSHOT, { t });
    if (t % 30 === 0) host.match.send(OP.PIECE, piece(pieces++));
    while (todo.length && Date.now() - began > todo[0]![0]) todo.shift()![1]();
    await sleep(Math.max(0, began + t * LOOP_MS - Date.now()));
  }
  const outcome = (await until('OUTCOME', () => host.got.find((message) => message.opCode === OP.OUTCOME))).json<Record<string, unknown>>();
  return { id: matchId, bySeat, hostSeat: start.hostSeat, seed: start.seed, outcome, pieces };
}

const row = (id: string) => psql(`SELECT state || ' ' || (said->>'status') FROM game.result_check WHERE match_id = '${id}'`);
const wins = (page: Page) => num(`SELECT COALESCE((SELECT value FROM game.ranked_score WHERE user_id = '${sqlId(page.userId)}' AND board_id = 'sproto_wins' AND variant = ''), 0)`);
const titles = (page: Page) => psql(`SELECT count(*) || ' ' || COALESCE(min(trust), '-') FROM game.item_ledger WHERE user_id = '${sqlId(page.userId)}' AND item_id = 'duel_spellbreaker_title'`);
const saved = (id: string) => psql(`SELECT status || ' ' || paid || ' ' || (winner = (SELECT player_a FROM game.result_check WHERE match_id = '${id}')) FROM game.sproto_pvp_result WHERE match_id = '${id}'`);

await waitReady();
const before = psql(`SELECT string_agg(key || '=' || state, ' ' ORDER BY key) FROM game.server_flags WHERE key IN ${FLAGS}`);
assert.equal(before, 'check_duel=off check_pays=off', 'the flags are off');
try {
  psql(`UPDATE game.server_flags SET state = 'on' WHERE key IN ${FLAGS}`);
  await sleep(6500); // Nakama keeps a flag for five seconds.
  const won = result(0, [2, 0], 2);
  const [agreed, disputed] = await Promise.all([play([won, won]), play([won, result(0, [2, 1], 3)])]);
  assert.deepEqual([agreed.outcome.status, agreed.outcome.checking], ['verified', undefined]);
  assert.deepEqual([disputed.outcome.status, disputed.outcome.checking], ['disputed', true]);
  // An agreed match is stored after its pages have heard of the outcome.
  await until('the agreed match in the queue', () => row(agreed.id));
  assert.deepEqual([row(agreed.id), row(disputed.id)], ['waiting verified', 'waiting disputed']);
  assert.deepEqual([wins(agreed.bySeat[0]!), wins(disputed.bySeat[0]!)], [1, 0]);

  const claimed = (await call('check.claim', { worker: 'rt', limit: 5 })).body as unknown as { rows: { id: string; lease: string; sim: string; record: DuelRecord }[] };
  for (const match of [agreed, disputed]) {
    const id = psql(`SELECT id FROM game.result_check WHERE match_id = '${match.id}'`);
    const { lease, sim, record } = claimed.rows.find((one) => one.id === id)!;
    const { frames, pieces, ...rest } = record;
    assert.equal(sim, SIM);
    assert.deepEqual(rest, {
      format: 1, sim: SIM, seed: match.seed, staffs: ['duel_staff_sproto', 'duel_staff_sproto'], hostSeat: match.hostSeat, broken: [],
      results: match === agreed ? [won, won] : [won, result(0, [2, 1], 3)],
    });
    // The host's page got every frame that is in the record, in the same order, and no other.
    const seen = new Set<number>();
    const passed = match.bySeat[match.hostSeat]!.got.filter((message) => message.opCode === OP.INPUT).flatMap((message) => {
      const { f } = message.json<{ f: number[] }>();
      return Array.from({ length: f.length / 8 }, (_, k) => f.slice(8 * k, 8 * k + 8)).filter(([tick]) => !seen.has(tick!) && seen.add(tick!));
    });
    const written = readFrames(frames);
    assert.deepEqual(written.map((one) => one.f), passed);
    assert.ok(passed.length > 900 && passed[0]![0] === FIRST_TICK, `${passed.length} frames`);
    assert.deepEqual(pieces.map(({ t: _t, ...one }) => one), Array.from({ length: match.pieces }, (_, n) => piece(n)));
    const inOrder = (ticks: number[]) => ticks.every((t, n) => Number.isInteger(t) && t >= (ticks[n - 1] ?? 0) && t < 20 * 30);
    assert.ok(inOrder(written.map((one) => one.t)) && inOrder(pieces.map((one) => one.t)), 'hub ticks since START');

    // The replay says that seat 0 won. The answer comes twice, as after a lost reply.
    for (let i = 0; i < 2; i += 1) {
      const done = await call('check.done', { id, lease, outcome: 'passed', winnerSeat: 0, ticks: 1200, reason: '' });
      assert.equal(done.body.ok, true, JSON.stringify(done.body));
    }
    assert.equal(row(match.id), `passed ${match === agreed ? 'verified' : 'disputed'}`);
    assert.equal(saved(match.id), `${match === agreed ? 'verified' : 'checked'} true true`);
    assert.deepEqual(match.bySeat.map(wins), [1, 0], 'one win, whichever way it came');
    assert.deepEqual(match.bySeat.map(titles), ['1 verified', '0 -']);
  }
} finally {
  psql(`UPDATE game.server_flags SET state = 'off' WHERE key IN ${FLAGS}`);
  for (const rt of open) rt.disconnect();
}
console.log('duel records on the live stack ok');
process.exit(0);
