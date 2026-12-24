// Open World load bots: N guests enter Sproto Open World through the portal, join its rooms through
// openworld.join and walk. Prints what each one receives and sends, the biggest messages, how long a step
// takes to reach the others, and whether everybody saw the others.
//   npx tsx scripts/load/open-world-bots.ts --url http://<host>:<port> --bots 60 --spread 40 [--server-key <key>]
// --spread is the side of the square they walk in, in metres: 40 is one crowded spot, 1500 is a quiet world.
// The hub sends new players on to another room at 50. --one-room puts all of them into the first one, 60 at most.
// --url (or NAKAMA_URL) is required: there is no default target (see target.ts). A host that is not
// this computer also needs --test-server <host>: bots leave accounts behind, never use the live server.
// The test server needs the flags social_friends and open_world_presence.
// Budget (docs/realtime.md): p95 down <= 16 KB/s, up <= 1 KB/s, no message over 2,600 bytes of JSON.
import { NAKAMA_URL } from './require-target.ts';
import { createRealtime, type HubRealtime, type MatchHandle } from '../../packages/hub-sdk/src/index.ts';
import { botClient, countingSocket, directFetch, guestDeviceId, pct, sleep, type WireBytes } from './bots.ts';

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

const SERVER_KEY = arg('server-key', process.env.NAKAMA_SERVER_KEY ?? 'defaultkey');
const BOTS = Number(arg('bots', '60'));
const SECONDS = Number(arg('seconds', '60'));
const SPREAD_CM = Number(arg('spread', '40')) * 100;
const MOVING = Number(arg('moving', '0.7'));
const SLOW = Number(arg('slow', '0.33'));
const ONE_ROOM = process.argv.includes('--one-room');

const GAME = 'sproto-open-world';
const OP = { POSE: 1, SETTINGS: 2, GREET: 3, HELLO: 11, NEAR: 12, MOVES: 13, OUT: 15 };
const BUDGET = { downKb: 16, upKb: 1, messageBytes: 2600 };
/** The middle of the overworld. */
const MIDDLE = { x: 76_800, z: 128_000 };
const CELL = 6400;
const POSE_MS = 200;
const STILL_MS = 2000;
/** Centimetres in one step: a running player. */
const STEP = 100;
const WAVE_MS = 10_000;

interface Bot {
  rt: HubRealtime;
  match: MatchHandle;
  stats: WireBytes;
  slot: number;
  slow: boolean;
  moving: boolean;
  pose: number[];
  heading: number;
  sentAt: number;
  wavedAt: number;
  /** Slot to position, as the game would draw them. */
  drawn: Map<number, number[]>;
  lost: string;
}

const bots: Bot[] = [];
/** When each step went out, by room and row, to time how long the others take to hear of it. */
const sent = new Map<string, number>();
const biggest = new Map<number, number>();
const stepMs: number[] = [];
let measuring = false;

const within = (value: number, middle: number): number => Math.min(middle + SPREAD_CM / 2, Math.max(middle - SPREAD_CM / 2, value));

function read(bot: Bot, opCode: number, text: string): void {
  if (measuring) biggest.set(opCode, Math.max(biggest.get(opCode) ?? 0, Buffer.byteLength(text)));
  const body = JSON.parse(text) as { you?: number; reason?: string; all?: 1; add?: { s: number; p: number[] }[]; del?: number[]; p?: number[][] };
  if (opCode === OP.HELLO) bot.slot = body.you!;
  else if (opCode === OP.OUT) bot.lost = `out: ${body.reason}`;
  else if (opCode === OP.NEAR) {
    if (body.all) bot.drawn.clear();
    for (const slot of body.del ?? []) bot.drawn.delete(slot);
    for (const entry of body.add ?? []) bot.drawn.set(entry.s, entry.p);
  } else if (opCode === OP.MOVES) {
    for (const row of body.p!) {
      const [slot, ...pose] = row;
      if (bot.drawn.has(slot!)) bot.drawn.set(slot!, pose);
      const at = sent.get(`${bot.match.matchId}:${row.join()}`);
      if (measuring && !bot.slow && slot !== bot.slot && at !== undefined) stepMs.push(performance.now() - at);
    }
  }
}

function play(bot: Bot): void {
  const now = performance.now();
  if (bot.moving) {
    bot.heading += (Math.random() - 0.5) * 0.6;
    const [x, z] = [bot.pose[0]! + Math.sin(bot.heading) * STEP, bot.pose[2]! + Math.cos(bot.heading) * STEP];
    if (within(x, MIDDLE.x) !== x || within(z, MIDDLE.z) !== z) bot.heading += Math.PI / 2;
    bot.pose = [Math.round(within(x, MIDDLE.x)), 1350, Math.round(within(z, MIDDLE.z)), Math.round((bot.heading / (Math.PI * 2)) * 256) & 255, 2];
  }
  if (bot.moving || now - bot.sentAt >= STILL_MS) {
    bot.sentAt = now;
    if (bot.moving) sent.set(`${bot.match.matchId}:${[bot.slot, ...bot.pose].join()}`, now);
    bot.match.send(OP.POSE, bot.pose);
  }
  if (now - bot.wavedAt >= WAVE_MS && bot.drawn.size > 0) {
    bot.wavedAt = now;
    bot.match.send(OP.GREET, { to: [...bot.drawn.keys()][Math.floor(Math.random() * bot.drawn.size)]! });
  }
}

const client = botClient(NAKAMA_URL, SERVER_KEY);
console.log(`starting ${BOTS} bots against ${NAKAMA_URL}`);
for (let i = 0; i < BOTS; i += 1) {
  const stats = { down: 0, up: 0 };
  const hub = await client.authenticateDevice(guestDeviceId());
  const { ticket } = await client.rpc<{ ticket: string }>('portal.enter', { game: GAME, ranked: false }, { token: hub.token });
  const { token } = await client.authenticateCustom!(`t:${ticket}`, false, { game: GAME });
  const rt = createRealtime({ serverUrl: NAKAMA_URL, getToken: () => token, WebSocketImpl: countingSocket(stats), fetchImpl: directFetch, reconnect: false });
  await rt.connect();
  const match = ONE_ROOM && bots[0]
    ? await rt.joinMatch({ matchId: bots[0].match.matchId }, { v: '1' })
    : await rt.joinViaRpc('openworld.join', { v: 1 }, { v: '1' });
  const bot: Bot = {
    rt, match, stats, slot: -1, slow: Math.random() < SLOW, moving: Math.random() < MOVING,
    pose: [Math.round(MIDDLE.x + (Math.random() - 0.5) * SPREAD_CM), 1350, Math.round(MIDDLE.z + (Math.random() - 0.5) * SPREAD_CM), 0, 0],
    heading: Math.random() * Math.PI * 2, sentAt: -Infinity, wavedAt: performance.now() + Math.random() * WAVE_MS, drawn: new Map(), lost: '',
  };
  match.onMessage((message) => read(bot, message.opCode, message.text()));
  match.onClose((reason) => { bot.lost ||= reason; });
  match.send(OP.SETTINGS, { class: i % 4, show: 0, slow: bot.slow ? 1 : 0 });
  bots.push(bot);
}
const timers = bots.map((bot, i) => setTimeout(() => { timers[i] = setInterval(() => play(bot), POSE_MS); }, Math.random() * POSE_MS));
await sleep(5000);
console.log('all bots in; measuring');
for (const { stats } of bots) Object.assign(stats, { down: 0, up: 0 });
measuring = true;
await sleep(SECONDS * 1000);
measuring = false;

const down = bots.map((bot) => bot.stats.down / 1024 / SECONDS);
const up = bots.map((bot) => bot.stats.up / 1024 / SECONDS);
// Everybody has to have everyone near them. Who is just crossing into another cell is one message behind.
const cellOf = (value: number): number => Math.floor(value / CELL);
let missing = 0;
let pairs = 0;
for (const bot of bots) {
  for (const other of bots) {
    if (bot === other || bot.match.matchId !== other.match.matchId) continue;
    if ([0, 2].some((axis) => Math.abs(cellOf(bot.pose[axis]!) - cellOf(other.pose[axis]!)) > 1)) continue;
    pairs += 1;
    if (!bot.drawn.has(other.slot)) missing += 1;
  }
}
const rooms = new Map<string, number>();
for (const { match } of bots) rooms.set(match.matchId, (rooms.get(match.matchId) ?? 0) + 1);
const lost = bots.filter((bot) => bot.lost);
const line = (values: number[], digits: number): string => `p50 ${pct(values, 50).toFixed(digits)} p95 ${pct(values, 95).toFixed(digits)} max ${values.reduce((a, b) => Math.max(a, b), 0).toFixed(digits)}`;
console.log(`rooms ${[...rooms.values()].join(', ')}`);
console.log(`down KB/s ${line(down, 2)}`);
console.log(`up   KB/s ${line(up, 2)}`);
console.log(`biggest message, bytes of JSON: near ${biggest.get(OP.NEAR) ?? 0}, moves ${biggest.get(OP.MOVES) ?? 0}`);
console.log(`a step reaches the others after ms ${line(stepMs, 0)} (${stepMs.length} steps, bots without "slow")`);
console.log(`near each other ${pairs}, not shown ${missing}; connections lost ${lost.length}${lost.length ? ` (${[...new Set(lost.map((bot) => bot.lost))].join(', ')})` : ''}`);
const wrong = [
  pct(down, 95) > BUDGET.downKb && 'down', pct(up, 95) > BUDGET.upKb && 'up',
  [OP.NEAR, OP.MOVES].some((op) => (biggest.get(op) ?? 0) > BUDGET.messageBytes) && 'message size',
  lost.length > 0 && 'lost connections', missing > pairs * 0.02 && 'people not shown', (pairs > 0 && !stepMs.length) && 'nobody moved',
].filter(Boolean);
console.log(wrong.length ? `NOT within the budget: ${wrong.join(', ')}` : 'within the budget');
for (const timer of timers) clearInterval(timer);
for (const { rt } of bots) rt.disconnect();
process.exit(wrong.length ? 1 : 0);
