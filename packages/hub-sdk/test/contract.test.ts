// The contract samples: every case of packages/hub-sdk/contract/*.json, on the mock hub. The format is
// §6 of docs/contracts/registry-sdk-touch.md. The server runs the same files against Postgres.
//
// What a case may count on:
// - The player has one game session at a time. A call in the same game goes on in it, closed or not. A call
//   in another game enters that game through the portal first, which closes the session before it.
// - With `"as": "guest"` in the case or in a step, the player is a guest in the whole case.
// - A `null` in an answer also matches a field that is not there: an SDK reads both the same way.
// - A list must match item by item. In an object, extra fields are allowed at every depth.
// - `{ "$text": n }` in a request is a text of n characters, for the longest body the hub reads.
//
// An area with its own `given` key adds a line to PLAYER, OTHER or GIVEN. The shape check follows them.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInThisContext } from 'node:vm';
import { createMockHub, type MockHub, type MockPlayer } from '../src/entry/mock';
import { SERVER_ONLY_GAME } from '../src/earnRules';
import { HubSdkError, canonicalGameId, type GameId } from '../src/index';
import { seedGhosts, type GhostGiven } from '../src/mock/ghosts';
import { seedSocial, type SocialGiven } from '../src/mock/social';

type Json = Record<string, unknown>;
type Caller = 'hub' | 'game' | 'guest' | 'none';

interface Call {
  rpc: string;
  as?: Caller;
  game?: GameId;
  request: Json;
  answer?: Json;
}

interface Sample extends Call {
  name: string;
  as: Caller;
  given?: Json;
  steps?: Call[];
  answer: Json;
}

const CALL_KEYS = ['rpc', 'as', 'game', 'request', 'answer'];
const SAMPLE_KEYS = ['name', 'given', 'steps', ...CALL_KEYS];
const CALLERS: readonly string[] = ['hub', 'game', 'guest', 'none'];

// --- What is true before a case. One line per key: is the value right, and how does the hub get it. In this order. ---

interface Seed<T> {
  ok(value: unknown): boolean;
  put(to: T, value: never): void;
}

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const isGame = (value: unknown): value is GameId => typeof value === 'string' && canonicalGameId(value) !== null;
const isFlag = (value: unknown): boolean => typeof value === 'boolean';
const isCount = (value: unknown): boolean => Number.isInteger(value) && Number(value) >= 0;
const perGame = (value: unknown, ok: (one: unknown) => boolean): boolean => isObject(value) && Object.keys(value).every(isGame) && Object.values(value).every(ok);

const PLAYER: Record<string, Seed<MockPlayer>> = {
  name: { ok: (value) => typeof value === 'string' && value !== '', put: (player, name: string) => void (player.name = name) },
  guest: { ok: isFlag, put: (player, guest: boolean) => void (player.guest = guest) },
  matureOk: { ok: isFlag, put: (player, ok: boolean) => void (player.matureOk = ok) },
  verse: { ok: isCount, put: (player, verse: number) => void (player.verse = verse) },
  tickets: { ok: (value) => perGame(value, isCount), put: (player, tickets: MockPlayer['tickets']) => void Object.assign(player.tickets, tickets) },
  items: { ok: (value) => Array.isArray(value) && value.every((id) => typeof id === 'string'), put: (player, items: string[]) => items.forEach((id) => player.give(id)) },
  saves: {
    ok: (value) => perGame(value, isObject),
    put: (player, saves: Record<GameId, Json>) => Object.entries(saves).forEach(([game, data]) => player.save(game as GameId, data)),
  },
};

const OTHER: Record<string, Seed<{ hub: MockHub; player: MockPlayer }>> = {
  friend: { ok: isFlag, put: ({ hub, player }, friend: boolean) => friend && hub.player().befriend(player) },
  asked: { ok: isFlag, put: ({ hub, player }, asked: boolean) => seedSocial(hub, { others: { [player.id]: { asked } } }) },
  blocksYou: { ok: isFlag, put: ({ hub, player }, blocksYou: boolean) => seedSocial(hub, { others: { [player.id]: { blocksYou } } }) },
  blockedByYou: { ok: isFlag, put: ({ hub, player }, blockedByYou: boolean) => seedSocial(hub, { others: { [player.id]: { blockedByYou } } }) },
};

const GIVEN: Record<string, Seed<MockHub>> = {
  player: { ok: (value) => isObject(value) && seedProblems(value, PLAYER).length === 0, put: (hub, fields: Json) => put(PLAYER, hub.player(), fields) },
  others: {
    ok: (value) => isObject(value) && Object.values(value).every((fields) => isObject(fields) && seedProblems(fields, { ...PLAYER, ...OTHER }).length === 0),
    put(hub, others: Record<string, Json>) {
      for (const [id, fields] of Object.entries(others)) {
        const player = hub.player(id);
        put(PLAYER, player, fields);
        put(OTHER, { hub, player }, fields);
      }
    },
  },
  party: {
    ok: (value) => isObject(value) && Array.isArray(value.members) && value.members.includes(value.leader) && Object.keys(value).every((key) => ['leader', 'members', 'open'].includes(key)),
    put: (hub, party: SocialGiven['party']) => seedSocial(hub, { party }),
  },
  ghosts: { ok: isObject, put: (hub, ghosts: Record<string, Record<string, GhostGiven>>) => seedGhosts(hub, ghosts) },
};

function put<T>(seeds: Record<string, Seed<T>>, to: T, fields: Json): void {
  for (const [key, one] of Object.entries(seeds)) if (key in fields) one.put(to, fields[key] as never);
}

function seedProblems(fields: Json, seeds: Record<string, Pick<Seed<never>, 'ok'>>): string[] {
  return Object.entries(fields).flatMap(([key, value]) => {
    const seed = Object.prototype.hasOwnProperty.call(seeds, key) ? seeds[key] : undefined;
    if (!seed) return [`given has an unknown key "${key}"`];
    return seed.ok(value) ? [] : [`given.${key} is not valid`];
  });
}

/** Puts a case's `given` on a fresh hub. */
export function seed(hub: MockHub, given: Json = {}): void {
  put(GIVEN, hub, given);
}

// --- Who calls. Each opens that kind of session for the hub's main player. ---

/** Sends one RPC. A refusal is an answer too: `{ error, …details }`. */
export type Ask = (rpc: string, request: Json) => Promise<Json>;

async function answerOf(call: Promise<unknown>): Promise<Json> {
  try {
    return (await call) as Json;
  } catch (error) {
    if (!(error instanceof HubSdkError)) throw error;
    return { ...error.details, error: error.code, message: error.message, ...(error.status === undefined ? {} : { status: error.status }) };
  }
}

/** The plaza, signed in. */
export function hubSession(hub: MockHub): Ask {
  const plaza = hub.plaza();
  return (rpc, request) => answerOf(plaza.rpc(rpc, request));
}

/** The plaza, as a guest: an account with no email. */
export function guestSession(hub: MockHub): Ask {
  hub.player().guest = true;
  return hubSession(hub);
}

/** A game's page, through the portal, unranked. It closes the game session the player had. */
export async function gameSession(hub: MockHub, game: GameId): Promise<Ask> {
  const { ticket } = await hub.plaza().rpc<{ ticket: string }>('portal.enter', { game, ranked: false });
  const { token } = await hub.client.authenticateCustom!(`t:${ticket}`, false, { game });
  return (rpc, request) => answerOf(hub.client.rpc(rpc, request, { token }));
}

/** No login at all. */
export function noSession(hub: MockHub): Ask {
  return (rpc, request) => answerOf(hub.client.rpc(rpc, request));
}

// --- The checks ---

const probe = createMockHub();

/** Does the mock, with every feature on, have this RPC? One it does not have answers HTTP 404. */
async function hasRpc(rpc: string): Promise<boolean> {
  return (await hubSession(probe)(rpc, {}).catch((): Json => ({}))).status !== 404;
}

async function callProblems(call: Json, keys: string[], caller: unknown, game: unknown): Promise<string[]> {
  const problems = Object.keys(call).filter((key) => !keys.includes(key)).map((key) => `unknown key "${key}"`);
  if (typeof call.rpc !== 'string' || !(await hasRpc(call.rpc))) problems.push(`no RPC "${String(call.rpc)}"`);
  if (!CALLERS.includes(caller as string)) problems.push(`"as" is ${JSON.stringify(caller)}`);
  if (caller === 'game' && !isGame(game)) problems.push('"as": "game" needs a game id');
  if (caller !== 'game' && call.game !== undefined) problems.push('"game" goes with "as": "game" only');
  if (!isObject(call.request)) problems.push('"request" is not an object');
  if (call.answer !== undefined && !isObject(call.answer)) problems.push('"answer" is not an object');
  return problems;
}

async function sampleProblems(sample: Json): Promise<string[]> {
  const problems = await callProblems(sample, SAMPLE_KEYS, sample.as, sample.game);
  if (typeof sample.name !== 'string' || !sample.name) problems.push('no name');
  if (sample.answer === undefined) problems.push('no answer');
  if (sample.given !== undefined) problems.push(...(isObject(sample.given) ? seedProblems(sample.given, GIVEN) : ['"given" is not an object']));
  const steps = sample.steps ?? [];
  if (!Array.isArray(steps)) return [...problems, '"steps" is not a list'];
  for (const [i, step] of steps.entries()) {
    const found = isObject(step) ? await callProblems(step, CALL_KEYS, step.as ?? sample.as, step.game ?? sample.game) : ['not an object'];
    problems.push(...found.map((problem) => `step ${i + 1}: ${problem}`));
  }
  return problems;
}

/** The request as it is sent: `{ "$text": n }` becomes the letter x, n times. */
function written(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(written);
  if (!isObject(value)) return value;
  if (typeof value.$text === 'number') return 'x'.repeat(value.$text);
  return Object.fromEntries(Object.entries(value).map(([key, field]) => [key, written(field)]));
}

/** Where `got` is not what `expected` says, or null. */
function difference(expected: unknown, got: unknown, at = 'answer'): string | null {
  if (expected === '*') return got === undefined ? `${at} is missing` : null;
  if (expected === null) return got === null || got === undefined ? null : `${at} is there`;
  if (Array.isArray(expected)) {
    if (!Array.isArray(got) || got.length !== expected.length) return `${at} is not a list of ${expected.length}`;
    return expected.map((item, i) => difference(item, got[i], `${at}[${i}]`)).find(Boolean) ?? null;
  }
  if (isObject(expected)) {
    if (!isObject(got)) return `${at} is not an object`;
    return Object.keys(expected).map((key) => difference(expected[key], got[key], `${at}.${key}`)).find(Boolean) ?? null;
  }
  return Object.is(expected, got) ? null : `${at} differs`;
}

/** Runs one case on a fresh hub. Returns what went wrong, or null. */
async function run(sample: Sample): Promise<string | null> {
  // The mock leaves this boss out. `items.json` has it, because the real hub knows it.
  const hub = createMockHub({ storyBosses: [{ game: 'sproto', boss: 'obama', itemId: 'pet_presidential_sproto' }] });
  seed(hub, sample.given);
  const calls: Call[] = [...(sample.steps ?? []), sample];
  if (calls.some((call) => (call.as ?? sample.as) === 'guest')) hub.player().guest = true;
  let seat: { game: GameId; ask: Ask } | null = null;

  async function askerFor(call: Call): Promise<Ask> {
    const as = call.as ?? sample.as;
    if (as === 'hub') return hubSession(hub);
    if (as === 'guest') return guestSession(hub);
    if (as === 'none') return noSession(hub);
    const game = (call.game ?? sample.game)!;
    if (seat?.game !== game) seat = { game, ask: await gameSession(hub, game) };
    return seat.ask;
  }

  for (const [i, call] of calls.entries()) {
    const got = await (await askerFor(call))(call.rpc, written(call.request) as Json);
    const wrong = call.answer === undefined ? null : difference(call.answer, got);
    if (!wrong) continue;
    const where = call === sample ? wrong : `step ${i + 1} (${call.rpc}): ${wrong}`;
    return `${where}\n  expected ${JSON.stringify(call.answer)}\n  got      ${JSON.stringify(got)}`;
  }
  return null;
}

// --- The checks find what they are for. ---

assert.equal(difference({ a: '*', b: { c: [1] }, d: null }, { a: 0, b: { c: [1], more: true } }), null);
assert.equal(difference({ a: '*' }, {}), 'answer.a is missing');
assert.equal(difference({ a: null }, { a: 1 }), 'answer.a is there');
assert.equal(difference({ b: { c: [1] } }, { b: { c: [2] } }), 'answer.b.c[0] differs');
assert.equal(difference({ rows: [] }, { rows: [1] }), 'answer.rows is not a list of 0');
assert.deepEqual(
  await sampleProblems({ name: 'x', rpc: 'no.such_rpc', as: 'game', given: { player: { verse: -1 }, gold: 1 }, request: {}, answer: {}, expect: 1 }),
  ['unknown key "expect"', 'no RPC "no.such_rpc"', '"as": "game" needs a game id', 'given.player is not valid', 'given has an unknown key "gold"'],
);

// --- Every case of every file ---

const folder = fileURLToPath(new URL('../contract/', import.meta.url));
const files = readdirSync(folder).filter((file) => file.endsWith('.json')).sort();
assert.ok(files.includes('core.json'), 'core.json has the samples of the RPCs in src/mock/core.ts');

const failures: string[] = [];
const samples: Record<string, Sample[]> = {};
for (const file of files) {
  const list: unknown = JSON.parse(readFileSync(join(folder, file), 'utf8'));
  assert.ok(Array.isArray(list) && list.length > 0, `${file} is a list of cases`);
  samples[file] = list as Sample[];
  const names = new Set<unknown>();
  for (const [i, sample] of (list as unknown[]).entries()) {
    const title = `${file}: ${isObject(sample) && sample.name ? String(sample.name) : `case ${i + 1}`}`;
    const problems = isObject(sample) ? await sampleProblems(sample) : ['not an object'];
    if (isObject(sample) && names.has(sample.name)) problems.push('another case has this name');
    if (isObject(sample)) names.add(sample.name);
    const wrong = problems.length ? problems.join('; ') : await run(sample as Sample).catch((error: unknown) => `threw ${error instanceof Error ? error.stack : String(error)}`);
    if (wrong) failures.push(`${title}\n  ${wrong}`);
  }
}
assert.equal(failures.length, 0, `${failures.length} contract sample(s) failed\n\n${failures.join('\n\n')}\n`);

// §5.3: nobody takes these out. A browser never makes Tickets or Relics of SERVER_ONLY_GAME.
const closed: [rpc: string, code: string, reason?: string][] = [
  ...['pb_bank', 'pb_drop', 'pb_lobby', 'pb_sell', 'pb_quest'].map((reason): [string, string, string] => ['tickets.earn', 'server_reason', reason]),
  ['session.event', 'server_reason'],
  ['tickets.spend', 'server_only'],
  ['tickets.sell', 'server_only'],
];
for (const [rpc, code, reason] of closed) {
  const found = samples['core.json']!.some((s) => s.rpc === rpc && s.game === SERVER_ONLY_GAME && s.request.reason === reason && s.answer.error === code);
  assert.ok(found, `core.json refuses ${rpc} ${reason ?? ''} from a page of SERVER_ONLY_GAME`);
}

// --- Tickets at the door. A login is no RPC, so no sample can say this. ---

{
  const hub = createMockHub();
  const login = (ticket: string, game: GameId) => hub.client.authenticateCustom!(`t:${ticket}`, false, { game });
  const refused = { code: 'auth_failed', status: 401 };
  const enter = async (game: GameId): Promise<string> => (await hub.plaza().rpc<{ ticket: string }>('portal.enter', { game })).ticket;

  const first = await enter('nobu');
  await assert.rejects(login(first, 'sproto-arcade'), refused);
  await assert.rejects(login(first, 'nobu'), refused, 'the wrong game used the ticket up');

  // Two games opened quickly: the first page still logs in, and its session is over.
  const older = await enter('nobu');
  const newer = await enter('sproto-arcade');
  const { token } = await login(older, 'nobu');
  await assert.rejects(hub.client.rpc('tickets.earn', { amount: 5, reason: 'level_end', key: 'k1' }, { token }), { code: 'session_closed' });
  await assert.rejects(login(older, 'nobu'), refused, 'a ticket works once');
  const open = await login(newer, 'sproto-arcade');
  assert.deepEqual(await hub.client.rpc('tickets.earn', { amount: 5, reason: 'arcade_clear', key: 'k2' }, { token: open.token }), { balance: 5, capped: false });

  // Signing out in the plaza ends every ticket that is still out, also the one a newer portal left alone.
  const left = [await enter('nobu'), await enter('sproto-arcade')] as const;
  await hub.plaza().rpc('account.sign_out');
  await assert.rejects(login(left[0], 'nobu'), refused);
  await assert.rejects(login(left[1], 'sproto-arcade'), refused);
}

// --- A board keeps the player's best. The hub takes one score per list every 5 s, so no sample can post two. ---

{
  // A clock that stands still, so the 5 s are exact.
  const start = Date.now();
  const hub = createMockHub({ now: () => start });
  const ask = await gameSession(hub, 'nobu');
  const post = (value: number, level: string, more: Json = {}): Promise<Json> => ask('score.submit', { boardId: 'nobu_trial_time', value, meta: { level }, ...more });
  assert.equal((await post(20000, '1')).posted, true);
  assert.equal((await post(19000, '1')).error, 'rate_limited');
  assert.equal((await post(1, '1')).error, 'implausible_score', 'a score the list cannot take is refused first');
  assert.equal((await post(20000, '2')).posted, true, 'another list');
  hub.advance(4999);
  assert.equal((await post(19000, '1')).error, 'rate_limited', 'a refused score does not start the 5 s again');
  hub.advance(1);
  assert.deepEqual(await post(19000, '1', { godMode: true }), { accepted: false, reason: 'god_mode' });
  assert.equal((await post(19000, '1')).error, 'rate_limited', 'one that did not count does');
  hub.advance(5000);
  assert.equal((await post(19000, '1')).value, 19000);
}

{
  const hub = createMockHub();
  const post = async (game: GameId, boardId: string, values: number[], meta: Json = {}): Promise<unknown[]> => {
    const ask = await gameSession(hub, game);
    const answers: unknown[] = [];
    for (const value of values) {
      hub.advance(5000);
      const { posted, value: best } = await ask('score.submit', { boardId, value, meta });
      answers.push([posted, best]);
    }
    return answers;
  };
  assert.deepEqual(await post(SERVER_ONLY_GAME, 'pb_total_xp', [1000, 10, 1200]), [[true, 1000], [false, 1000], [true, 1200]]);
  assert.deepEqual(await post('nobu', 'nobu_trial_time', [20000, 30000, 18000], { level: '1' }), [[true, 20000], [false, 20000], [true, 18000]]);
}

// --- The Ticket cap on an event. A session is full only after a whole day of Fighter bosses, so it takes two days. ---

{
  let time = Date.UTC(2026, 0, 1, 23);
  const hub = createMockHub({ now: () => time });
  const ask = await gameSession(hub, 'sproto-fighter');
  const win = (boss: string, key: string): Promise<Json> => ask('session.event', { eventId: 'fighter.boss_defeated', data: { boss }, key });
  const bosses = ['sproto3215', 'sproto2616', 'sproto3152', 'rivet', 'sproto865', 'sproto943', 'nick', 'guest07', 'vela', 'vaudream'];
  for (const boss of bosses) assert.equal((await win(boss, boss)).tickets, 20);
  time += 90 * 60_000;
  const refusal = await win('rivet', 'next-day');
  assert.equal(difference({ error: 'session_ticket_cap', capLeft: 0, sessionCapLeft: 0, dailyCapLeft: null, relic_granted: false, tickets: 0 }, refusal), null, JSON.stringify(refusal));
  assert.deepEqual(await win('rivet', 'next-day'), refusal, 'the same key gives the same refusal');
  assert.equal(hub.player().tickets['sproto-fighter'], 200);
  // The cap refused it, so the boss has not paid today: the next session is paid for it, once.
  const { ticket } = await hub.plaza().rpc<{ ticket: string }>('portal.enter', { game: 'sproto-fighter' });
  const { token } = await hub.client.authenticateCustom!(`t:${ticket}`, false, { game: 'sproto-fighter' });
  const again = (key: string) => hub.client.rpc<Json>('session.event', { eventId: 'fighter.boss_defeated', data: { boss: 'rivet' }, key }, { token });
  assert.equal((await again('new-session')).tickets, 20);
  assert.equal((await again('second-win')).tickets, 0);
}

// --- The other cap: five full sessions fill the day. The answer names only the cap that was hit. ---

{
  const hub = createMockHub();
  const earn = (ask: Ask, key: string): Promise<Json> => ask('tickets.earn', { amount: 20, reason: 'level_end', key });
  for (let session = 0; session < 5; session += 1) {
    const ask = await gameSession(hub, 'nobu');
    for (let i = 0; i < 10; i += 1) assert.equal((await earn(ask, `${session}-${i}`)).balance, session * 200 + (i + 1) * 20);
  }
  const refusal = await earn(await gameSession(hub, 'nobu'), 'over');
  assert.equal(difference({ error: 'daily_ticket_cap', capLeft: 0, dailyCapLeft: 0, sessionCapLeft: null }, refusal), null, JSON.stringify(refusal));
}

// --- Equal scores share a rank, and a list has 1 to 50 rows. A sample has one player who posts, so not there. ---

{
  const hub = createMockHub();
  for (const [id, value] of [['b', 20000], ['c', 19000], ['a', 20000], ['d', 21000]] as const) {
    const hash = await hub.enter('nobu', { player: id });
    const { token } = await hub.client.authenticateCustom!(`t:${hash.slice(3)}`, false, { game: 'nobu' });
    await hub.client.rpc('score.submit', { boardId: 'nobu_trial_time', value, meta: { level: '1' } }, { token });
  }
  const top = async (limit?: number) => (await hubSession(hub)('leaderboard.top', { boardId: 'nobu_trial_time', variant: '1', limit })).rows as { userId: string; rank: number }[];
  assert.deepEqual((await top()).map((row) => [row.userId, row.rank]), [['c', 1], ['a', 2], ['b', 2], ['d', 4]]);
  assert.equal((await top(0)).length, 1);
  assert.equal((await top(2.9)).length, 2);
}

// --- A hub from before 0.17.0 has every RPC of core.json. ---

for (const rpc of new Set(samples['core.json']!.map((sample) => sample.rpc))) {
  const { status } = await hubSession(createMockHub({ features: [] }))(rpc, {});
  assert.notEqual(status, 404, `${rpc} on an older hub`);
}

// --- The classic builds: the mock is a script of its own, and a game's script never brings it. ---

const out = mkdtempSync(join(tmpdir(), 'hub-sdk-classic-'));
try {
  const script = fileURLToPath(new URL('../../../scripts/build-sdk-iife.mjs', import.meta.url));
  const [sdkFile, mockFile] = [join(out, 'hub-sdk.iife.js'), join(out, 'hub-mock.iife.js')];
  execFileSync(process.execPath, [script, '--unreleased', '--out', sdkFile, '--mock-out', mockFile]);
  const [sdkText, mockText] = [readFileSync(sdkFile, 'utf8'), readFileSync(mockFile, 'utf8')];
  const definesMock = /function createMockHub\b/;
  assert.match(mockText, definesMock);
  assert.doesNotMatch(sdkText, definesMock, 'hub-sdk.iife.js has no mock hub');

  runInThisContext(sdkText);
  runInThisContext(mockText);
  const page = globalThis as unknown as { HubSDK: typeof import('../src/index'); HubSDKMock: typeof import('../src/entry/mock') };
  assert.notEqual(page.HubSDK.HubSdkError, HubSdkError, 'the classic script has a class of its own');
  const hub = page.HubSDKMock.createMockHub();
  const sdk = page.HubSDK.createHubSdk(hub.page('nobu', { hash: await hub.enter('nobu') }).env);
  await sdk.init('nobu');
  assert.deepEqual(await sdk.earnTickets(5, 'level_end', 'k1'), { balance: 5, capped: false });
  await assert.rejects(sdk.earnTickets(5, 'no_such_reason', 'k2'), (error) => error instanceof page.HubSDK.HubSdkError && error.code === 'unknown_reason');
} finally {
  rmSync(out, { recursive: true, force: true });
}

console.log(`hub-sdk contract samples ok (${files.map((file) => `${file} ${samples[file]!.length}`).join(', ')})`);
