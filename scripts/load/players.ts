// The four kinds of player in the mixed load test (mixed.ts). Each function plays until `field.stop`
// is set, then finishes what it was doing: a solo player still gets paid and reads the wallet.
import { randomUUID } from 'node:crypto';
import {
  createRealtime,
  HubSdkError,
  tokenExpiryMs,
  type HubRealtime,
  type MatchData,
  type MatchHandle,
  type NakamaClient,
} from '../../packages/hub-sdk/src/index';
import {
  COOP_DEVICE, COOP_OP, coopHello, coopReady, countingSocket, directFetch, guestDeviceId, mailHas, PLAZA_OP, PLAZA_POSE_MS, plazaWalk, sleep,
  type CoopPin, type WireBytes,
} from './bots';
import { coopBoss, coopFallen, coopKeys, CoopView, type CoopEnvelope, type CoopPicture } from './coop-brain';
import type { Meter } from './meter';
import type { Stay } from './places';
import type { Part } from './plan';
import { Pulse } from './pulse';
import type { Ledger, Reward, RewardBook } from './rewards';

export const PB = 'peoples-bitcoin';
export const COOP = 'sproto-coop-battle';

/** The end of the test. Waiting bots wake up at once, so all of them can finish. */
export class Stop {
  reason: string | null = null;
  private readonly waiting = new Set<() => void>();

  now(reason: string): void {
    if (this.reason !== null) return;
    this.reason = reason;
    for (const wake of [...this.waiting]) wake();
  }

  sleep(ms: number): Promise<void> {
    if (this.reason !== null) return Promise.resolve();
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        this.waiting.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.waiting.add(done);
    });
  }
}

/** What all bots share. */
export interface Field {
  url: string;
  client: NakamaClient;
  meter: Meter;
  book: RewardBook;
  stop: Stop;
  bytes: WireBytes;
  /** Every bot that was started. */
  players: Player[];
  /** The bots that are in the plaza, a world, a match or a solo game right now. */
  playing: Set<Player>;
  /** Every coop boss a bot saw fall, by match and boss, whether it was paid for or not. */
  bossesFallen: Set<string>;
}

const between = (from: number, to: number): number => from + Math.random() * (to - from);

/**
 * Answers that ask the player to wait. The real clients try again, so they are not errors, unless the
 * same player keeps getting them and stays outside for longer than MOST_WAIT_MS.
 */
const MOST_WAIT_MS = 60_000;
const WAIT_CODES = new Set(['too_soon', 'already_in_match', 'match_rejected:already_in_match', 'match_rejected:already_online', 'match_rejected:world_full']);

export function reasonOf(error: unknown): string {
  if (error instanceof HubSdkError) return error.status ? `${error.code} (HTTP ${error.status})` : error.code;
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause as { code?: string } | undefined;
  return cause?.code ?? error.message;
}

const counted = new WeakSet<object>();

/** One request: its answer time, or its error, counts for `kind`. */
async function ask<T>(player: Player, kind: string, run: () => Promise<T>): Promise<T> {
  const { field } = player;
  const from = performance.now();
  try {
    const answer = await run();
    field.meter.answer(kind, performance.now() - from);
    return answer;
  } catch (error) {
    if (!(error instanceof HubSdkError) || !WAIT_CODES.has(error.code)) field.meter.error(kind, reasonOf(error));
    else if (player.waitedMs() > MOST_WAIT_MS) field.meter.error(kind, `still asked to wait after ${MOST_WAIT_MS / 1000} s (${error.code})`);
    else field.meter.note(`${kind}: asked to wait (${error.code})`);
    if (error instanceof Error) counted.add(error);
    throw error;
  }
}

/** Repeats `cycle` until the test stops. After a failure it waits longer each time, up to 30 s. */
async function keepGoing(field: Field, cycle: () => Promise<void>): Promise<void> {
  let failed = 0;
  while (field.stop.reason === null) {
    try {
      await cycle();
      failed = 0;
    } catch (error) {
      // Not from a request: a fault in this script. It must show, not look like a quiet server.
      if (!(error instanceof Error) || !counted.has(error)) field.meter.error('this script', error instanceof Error ? (error.stack ?? error.message) : String(error));
      failed += 1;
      await field.stop.sleep(Math.min(30_000, 1000 * 2 ** failed) * between(0.5, 1));
    }
  }
}

/** One stay in a game: the game session behind a portal ticket. */
interface Visit { game: string; token: string; since: number }

/** Sessions last two hours. A bot signs in again, or enters its game again, well before that. */
const FRESH_MS = 20 * 60_000;
const LONGEST_VISIT_MS = 45 * 60_000;

export class Player {
  readonly name: string;
  ledger: Ledger | null = null;
  /** When it was in the plaza, a world, a match or a solo game. */
  readonly stays: Stay[] = [];
  private refusedSince: number | null = null;
  private readonly device = guestDeviceId();
  private token = '';

  constructor(readonly field: Field, readonly part: Part, number: number) {
    this.name = `${part}-${number}`;
    field.players.push(this);
  }

  /** It is somewhere now, and that place answers. Called for every picture, so it may be there already. */
  arrive(): void {
    if (this.field.playing.has(this)) return;
    this.field.playing.add(this);
    this.stays.push({ from: performance.now(), to: Infinity });
    this.refusedSince = null;
  }

  depart(): void {
    if (this.field.playing.delete(this)) this.stays[this.stays.length - 1]!.to = performance.now();
  }

  /** For how long it has been turned away. Called for each refusal; 0 for the first, and while it is somewhere. */
  waitedMs(): number {
    if (this.field.playing.has(this)) return 0;
    this.refusedSince ??= performance.now();
    return performance.now() - this.refusedSince;
  }

  async signIn(): Promise<void> {
    const { token, userId } = await ask(this, 'sign-in', () => this.field.client.authenticateDevice(this.device));
    this.token = token;
    this.ledger ??= this.field.book.open(this.name, userId);
  }

  /** The plaza session, renewed before it runs out. */
  async hub(): Promise<string> {
    if (!this.token || tokenExpiryMs(this.token) - Date.now() < FRESH_MS) await this.signIn();
    return this.token;
  }

  /** The first sign-in and the wallet the rewards are counted from. */
  async begin(): Promise<void> {
    if (this.ledger?.entries.length) return;
    await this.signIn();
    await this.readWallet();
  }

  async rpc<T>(id: string, body: object, token: string): Promise<T> {
    return ask(this, id, () => this.field.client.rpc<T>(id, body, { token }));
  }

  /** Every game's Tickets, written down for the comparison. */
  async readWallet(): Promise<void> {
    const token = await this.hub();
    const { wallets } = await this.rpc<{ wallets: { game: string; balance: number }[] }>('tickets.balances', {}, token);
    this.ledger!.entries.push({ type: 'wallet', tickets: Object.fromEntries(wallets.map((row) => [row.game, Number(row.balance)])) });
  }

  /** Travels to a game: portal, then the game's own sign-in with the ticket. */
  async enter(game: string): Promise<Visit> {
    const { ticket } = await this.rpc<{ ticket: string }>('portal.enter', { game, ranked: false }, await this.hub());
    const session = await ask(this, 'game sign-in', () => this.field.client.authenticateCustom!(`t:${ticket}`, false, { game }));
    return { game, token: session.token, since: Date.now() };
  }

  async leave(visit: Visit): Promise<void> {
    await this.rpc('session.close', {}, visit.token);
  }
}

/** One realtime connection. It reconnects like the real clients do; each loss is counted. */
class Link {
  readonly rt: HubRealtime;
  private leaving = false;
  private down = false;

  constructor(private readonly player: Player, getToken: () => string | Promise<string>, private readonly onLost: () => void = () => undefined) {
    const { field, part } = player;
    this.rt = createRealtime({
      serverUrl: field.url,
      getToken,
      reconnect: { maxDelayMs: 5000, giveUpAfterMs: 30_000 },
      WebSocketImpl: countingSocket(field.bytes),
      fetchImpl: directFetch,
    });
    this.rt.onState((state, info) => {
      if (this.leaving) return;
      if (state === 'reconnecting' && !this.down) {
        this.down = true;
        player.depart();
        field.meter.lost(part, `connection closed (${[info.code, info.reason].filter(Boolean).join(' ') || 'no reason'})`);
        this.onLost();
      } else if (state === 'open' && this.down) {
        this.down = false;
        field.meter.reconnected += 1;
      }
    });
  }

  /** Checks once a second that the match is alive, until the returned function is called. */
  watch(pulse: Pulse): () => void {
    const timer = setInterval(() => {
      if (this.down) pulse.restart();
      else pulse.check();
    }, 1000);
    return () => clearInterval(timer);
  }

  async open(): Promise<void> {
    await ask(this.player, 'connect', () => this.rt.connect());
  }

  async join(matchId: string, metadata?: Record<string, string>): Promise<MatchHandle> {
    return ask(this.player, 'match join', () => this.rt.joinMatch({ matchId }, metadata));
  }

  rpc<T>(id: string, body: object = {}): Promise<T> {
    return ask(this.player, id, () => this.rt.rpc<T>(id, body));
  }

  /** Resolves when the match closes. That is a loss, unless the bot left or `over` says the match was finished. */
  ended(match: MatchHandle, why: () => string = () => '', over: () => boolean = () => false): Promise<void> {
    return new Promise((resolve) => {
      match.onClose((reason) => {
        this.player.depart();
        // After a dropped connection the loss is counted already.
        if (!this.leaving && reason !== 'left' && !this.down && !over()) {
          this.player.field.meter.lost(this.player.part, `match closed: ${why() || reason}`);
          this.onLost();
        }
        resolve();
      });
    });
  }

  close(): void {
    this.leaving = true;
    this.player.depart();
    this.rt.disconnect();
  }
}

/** How often a plaza player times one of its own moves. */
const PLAZA_PING_MS = 5000;

/**
 * Joins the least crowded plaza the server names and walks there. Returns how to stop walking.
 *
 * The plaza answers no question of its own, but it shows every player its own moves too. So every 5 s
 * the bot turns a little and waits until the plaza shows it: 100 ms at most when all is well.
 */
async function joinPlaza(player: Player, link: Link): Promise<{ match: MatchHandle; stopWalking: () => void }> {
  const placed = await link.rpc<{ matchId: string }>('hub.join');
  const match = await link.join(placed.matchId);
  const pulse = new Pulse(player.field.meter, 'plaza', false);
  let slot = -1;
  let turn = 0;
  let nextPing = performance.now() + between(0, PLAZA_PING_MS);
  /** The timed move and every later one: the plaza shows only the newest of a turn. Empty: none is waited for. */
  const moves = new Set<string>();
  match.onMessage((msg) => {
    if (msg.opCode === PLAZA_OP.SNAPSHOT) {
      slot = msg.json<{ you: number }>().you;
      player.arrive();
    } else if (msg.opCode === PLAZA_OP.DELTA && moves.size) {
      const mine = msg.json<{ p: number[][] }>().p.find((row) => row[0] === slot);
      if (!mine || !moves.has(String(mine.slice(1)))) return;
      moves.clear();
      pulse.pong(turn);
    }
  });
  const next = plazaWalk(Math.random() < 0.3);
  const timer = setInterval(() => {
    const pose = next();
    if (!pose) return;
    const timed = performance.now() >= nextPing;
    if (timed) turn += 1;
    pose[3] = (pose[3]! + turn) & 255;
    if (!match.send(PLAZA_OP.POSE, pose)) return;
    if (timed) {
      nextPing = performance.now() + PLAZA_PING_MS;
      moves.clear();
      pulse.ping(turn);
    }
    if (timed || moves.size) moves.add(String(pose));
  }, PLAZA_POSE_MS);
  const unwatch = link.watch(pulse);
  return { match, stopWalking: () => { clearInterval(timer); unwatch(); } };
}

const LONG_MS = 24 * 3600_000;

/** Stays in the plaza for the whole test. */
export async function plazaPlayer(player: Player): Promise<void> {
  const { field } = player;
  await keepGoing(field, async () => {
    await player.begin();
    const link = new Link(player, () => player.hub());
    try {
      await link.open();
      const { match, stopWalking } = await joinPlaza(player, link);
      await Promise.race([link.ended(match), field.stop.sleep(LONG_MS)]);
      stopWalking();
    } finally {
      link.close();
    }
    // hub.join allows six joins a minute.
    await field.stop.sleep(10_000);
  });
}

/** The People's Bitcoin opcodes (docs/games/pb-world.md). */
const PB_OP = { HELLO: 1, INTENTS: 2, CHAT: 3, PING: 7, SNAPSHOT: 102, DELTA: 103, KICK: 107, PONG: 108 } as const;
const PB_STEP_MS = 600;

interface PbWorlds { sim: string; worlds: { world: number; matchId: string; players: number; max: number }[] }

/** Walks and chats in a world like scripts/pb-bots.mjs in the peoples-bitcoin repo. Earns nothing. */
export async function pbPlayer(player: Player): Promise<void> {
  const { field } = player;
  await keepGoing(field, async () => {
    await player.begin();
    const visit = await player.enter(PB);
    const link = new Link(player, () => visit.token);
    let timer: ReturnType<typeof setInterval> | undefined;
    let unwatch: () => void = () => undefined;
    try {
      await link.open();
      const { sim, worlds } = await player.rpc<PbWorlds>('pb.worlds', {}, visit.token);
      // The fullest world with room: one full world is the hardest case for the server.
      const world = worlds.filter((row) => row.players < row.max).sort((a, b) => b.players - a.players)[0];
      if (!world) throw new Error('pb.worlds: every world is full');
      const match = await link.join(world.matchId);
      let kicked = '';
      let seen = false;
      const from = performance.now();
      // The world sends every player a picture or the changes every 600 ms.
      const pulse = new Pulse(field.meter, "The People's Bitcoin", true);
      const hello = (): void => void match.send(PB_OP.HELLO, { proto: 1, sim, client: 'bot' });
      match.onMessage((msg) => {
        if (msg.opCode === PB_OP.KICK) kicked = `kicked: ${msg.json<{ reason?: string }>().reason ?? 'no reason'}`;
        else if (msg.opCode === PB_OP.PONG) pulse.pong(msg.json<{ t: number }>().t);
        else if (msg.opCode === PB_OP.SNAPSHOT || msg.opCode === PB_OP.DELTA) {
          pulse.picture();
          player.arrive();
          if (!seen) field.meter.world("The People's Bitcoin first picture", performance.now() - from);
          seen = true;
        }
      });
      match.onRejoin(hello);
      const over = link.ended(match, () => kicked);
      hello();
      unwatch = link.watch(pulse);
      let seq = 0;
      let step = Math.floor(between(0, 15));
      timer = setInterval(() => {
        step += 1;
        if (Math.random() < 0.3) {
          seq += 1;
          match.send(PB_OP.INTENTS, { seq, intents: [{ type: 'walk', x: Math.floor(between(12, 42)), y: Math.floor(between(20, 40)) }] });
        }
        if (Math.random() < 0.01) match.send(PB_OP.CHAT, { ch: 'quick', phrase: 'hi' });
        const t = performance.now();
        if (step % 15 === 0 && match.send(PB_OP.PING, { t })) pulse.ping(t);
      }, PB_STEP_MS);
      await Promise.race([over, field.stop.sleep(LONGEST_VISIT_MS * between(0.7, 1))]);
      clearInterval(timer);
      unwatch();
      await match.leave();
      await player.leave(visit);
    } finally {
      clearInterval(timer);
      unwatch();
      link.close();
    }
    await field.stop.sleep(5000);
  });
}

interface CoopSeat { player: Player; visit: Visit; link: Link }

/** Why the server may refuse to pay a coop boss clear without anything being wrong (coop_rewards.ts, decide). */
const COOP_RULES = new Set(['practice', 'god_mode', 'stage_select', 'unknown_boss', 'cpu_takeover', 'late_join', 'afk', 'knocked_out']);
const COOP_BOSS_TICKETS = 20;
const COOP_ENDS = new Set(['gameover', 'victory', 'max_play']);

/**
 * One seat in a running match: plays 20 times a second, three frames per message, as the real client
 * does, and writes down each boss that falls and what the server says it paid.
 */
class CoopHand {
  readonly mail: number[] = [];
  /** Resolves at the end screen, or when the bot loses its place. */
  readonly over: Promise<void>;
  private slot = -1;
  /** How many server steps ahead of the last picture a message must aim to arrive in time. */
  private lead = 0;
  private movedLead = 0;
  private lastFrame = 0;
  private beat = 0;
  private readonly view = new CoopView();
  private picture: CoopPicture | null = null;
  private readonly fallen = new Set<string>();
  private readonly receipts = new Set<string>();
  private readonly pulse: Pulse;
  private readonly ping: ReturnType<typeof setInterval>;
  private unwatch: () => void = () => undefined;
  private finished = false;
  private left = false;

  constructor(readonly seat: CoopSeat, readonly match: MatchHandle, pin: CoopPin) {
    const { field, ledger } = seat.player;
    this.pulse = new Pulse(field.meter, 'Coop Battle', true);
    let endReason = '';
    let finish: () => void = () => undefined;
    const ended = new Promise<void>((resolve) => { finish = resolve; });
    match.onMessage((msg) => {
      if (this.left) return;
      if (!this.mail.includes(msg.opCode)) this.mail.push(msg.opCode);
      if (msg.opCode === COOP_OP.WELCOME || msg.opCode === COOP_OP.START) {
        const mine = msg.json<{ seats?: { slot: number; accountId: string }[] }>().seats?.find((row) => row.accountId === ledger!.userId);
        if (mine) this.slot = mine.slot;
      } else if (msg.opCode === COOP_OP.SNAPSHOT) this.play(msg.json<CoopEnvelope>());
      else if (msg.opCode === COOP_OP.PONG) this.pulse.pong(msg.json<{ c: number }>().c);
      else if (msg.opCode === COOP_OP.RECEIPT) this.receipt(msg);
      else if (msg.opCode === COOP_OP.REJECT) this.rejected(msg.json<{ reason?: string }>().reason ?? 'no reason');
      else if (msg.opCode === COOP_OP.END) {
        endReason = msg.json<{ reason?: string }>().reason ?? 'no reason';
        if (!COOP_ENDS.has(endReason) && field.stop.reason === null) field.meter.lost('coop', `match ended: ${endReason}`);
        finish();
      }
    });
    match.onRejoin(() => coopHello(match, pin));
    this.over = Promise.race([ended, seat.link.ended(match, undefined, () => endReason !== '')]).then(() => {
      this.finished = true;
      this.unwatch();
    });
    // One every 5 s. A match that is a little behind takes 16 messages of a player per turn and drops the
    // rest, a ping too. That is not silence, so the same ping goes out again each second until it is answered.
    let seconds = 0;
    this.ping = setInterval(() => {
      seconds += 1;
      const open = this.pulse.waiting;
      if (open === null && seconds % 5 !== 0) return;
      const c = open ?? performance.now();
      if (match.send(COOP_OP.PING, { t: 'ping', c }) && open === null) this.pulse.ping(c);
    }, 1000);
    coopHello(match, pin);
  }

  /** From the start on, the match sends a picture ten times a second. */
  started(): void {
    if (this.finished) return;
    this.pulse.restart();
    this.unwatch = this.seat.link.watch(this.pulse);
  }

  private play(message: CoopEnvelope): void {
    this.pulse.picture();
    this.seat.player.arrive();
    this.picture = this.view.see(message) ?? this.picture;
    const stage = this.picture && coopFallen(this.picture);
    if (stage !== null) this.fallen.add(coopBoss(stage));
    const { tick } = message;
    // The server steps every 50 ms and sends a picture every second step. Aim between two steps.
    setTimeout(() => this.press(tick + 3 * this.lead), 25);
    setTimeout(() => this.press(tick + 3 * (this.lead + 1)), 75);
  }

  private press(from: number): void {
    const first = Math.max(from, this.lastFrame) + 1;
    if (this.slot < 0 || !this.picture || first > from + 3) return;
    this.beat += 1;
    const mask = coopKeys(this.picture, this.slot, this.beat);
    const batch = [];
    for (let frame = first; frame <= from + 3; frame += 1) {
      batch.push({ t: 'input', seq: frame, frame, seats: [{ slot: this.slot, device: COOP_DEVICE, mask }] });
    }
    this.lastFrame = from + 3;
    this.match.send(COOP_OP.INPUT, { t: 'inputs', batch });
  }

  private rejected(reason: string): void {
    this.seat.player.field.meter.note(`Coop Battle input: ${reason}`);
    const now = performance.now();
    if (now - this.movedLead < 500) return;
    if (reason === 'stale') this.lead = Math.min(8, this.lead + 1);
    else if (reason === 'future') this.lead = Math.max(0, this.lead - 1);
    else return;
    this.movedLead = now;
  }

  private receipt(msg: MatchData): void {
    const { boss, status, tickets, reason } = msg.json<{ boss: string; status: string; tickets: number; reason: string }>();
    // The server may repeat a receipt; the boss counts once per match.
    if (this.receipts.has(boss)) return;
    this.receipts.add(boss);
    const reward: Reward = { game: COOP, key: this.key(boss), amount: tickets, outcome: 'paid' };
    if (status === 'paid') this.seat.player.ledger!.entries.push({ type: 'reward', reward });
    else if (status === 'not_paid' && !COOP_RULES.has(reason)) {
      this.seat.player.ledger!.entries.push({ type: 'reward', reward: { ...reward, amount: COOP_BOSS_TICKETS, outcome: 'refused', detail: reason } });
    } else this.seat.player.field.meter.note(`Coop Battle boss not paid by the rules: ${status}${reason ? ` (${reason})` : ''}`);
  }

  private key(boss: string): string {
    return `boss ${boss} in match ${this.match.matchId}`;
  }

  /**
   * Leaves the match. The server pays as soon as a boss falls and sends the receipt ahead of the
   * picture that shows it, so a boss without a receipt by now was not paid for, whatever the reason.
   */
  async done(): Promise<void> {
    const { player } = this.seat;
    this.left = true;
    this.unwatch();
    clearInterval(this.ping);
    player.depart();
    for (const boss of this.fallen) {
      player.field.bossesFallen.add(this.key(boss));
      if (this.receipts.has(boss)) continue;
      const reward: Reward = { game: COOP, key: this.key(boss), amount: COOP_BOSS_TICKETS, outcome: 'unanswered', detail: 'the boss fell, but no receipt came' };
      player.ledger!.entries.push({ type: 'reward', reward });
    }
    await this.match.leave();
  }
}

async function takeSeat(player: Player): Promise<CoopSeat> {
  await player.begin();
  const visit = await player.enter(COOP);
  const link = new Link(player, () => visit.token, () => player.ledger!.entries.push({ type: 'gap', game: COOP, why: 'its connection dropped during a match' }));
  await link.open();
  return { player, visit, link };
}

async function createRoom(seat: CoopSeat): Promise<{ matchId: string; code: string }> {
  // The last match blocks a new one until the server has closed it.
  for (let i = 0; ; i += 1) {
    try {
      return await seat.link.rpc<{ matchId: string; code: string }>('coop.room_create');
    } catch (error) {
      if (i >= 5 || !(error instanceof HubSdkError) || error.code !== 'already_in_match') throw error;
      await seat.player.field.stop.sleep(13_000);
    }
  }
}

/** Plays one match from the room code to the end screen, or until the test stops. */
async function coopMatch(field: Field, seats: CoopSeat[]): Promise<void> {
  const host = seats[0]!;
  const pin = await host.link.rpc<CoopPin>('coop.version');
  const room = await createRoom(host);
  const hands = await Promise.all(seats.map(async (seat) => {
    const { matchId } = seat === host ? room : await seat.link.rpc<{ matchId: string }>('coop.room_join', { code: room.code });
    // snapDelta: pictures as differences, which the real client asks for too.
    return new CoopHand(seat, await seat.link.join(matchId, { snapDelta: '1' }), pin);
  }));
  try {
    const seated = await Promise.all(hands.map((hand) => mailHas(hand.mail, COOP_OP.WELCOME, 10_000)));
    for (const hand of hands) coopReady(hand.match);
    const started = await Promise.all(hands.map((hand) => mailHas(hand.mail, COOP_OP.START, 10_000)));
    if (!seated.every(Boolean) || !started.every(Boolean)) {
      field.meter.error('coop match start', 'no answer from the match');
      return;
    }
    for (const hand of hands) hand.started();
    await Promise.race([Promise.all(hands.map((hand) => hand.over)), field.stop.sleep(LONG_MS)]);
    if (field.stop.reason !== null) {
      // The seats go to the CPU. A boss that falls from now on pays nobody; receipts on their way still arrive.
      for (const hand of hands) hand.match.send(COOP_OP.RELEASE, { t: 'release', device: COOP_DEVICE });
      await sleep(2000);
    }
  } finally {
    await Promise.all(hands.map((hand) => hand.done()));
  }
}

/** Up to four bots who play Coop Battle together, match after match. */
export async function coopTeam(field: Field, players: Player[]): Promise<void> {
  let seats: CoopSeat[] = [];
  const goHome = async (): Promise<void> => {
    const old = seats;
    seats = [];
    for (const seat of old) seat.link.close();
    await Promise.all(old.map((seat) => seat.player.leave(seat.visit)));
  };
  await keepGoing(field, async () => {
    try {
      if (!seats.length) {
        const taken = await Promise.allSettled(players.map(takeSeat));
        seats = taken.flatMap((row) => (row.status === 'fulfilled' ? [row.value] : []));
        const failed = taken.find((row) => row.status === 'rejected');
        if (failed) throw failed.reason;
      }
      await coopMatch(field, seats);
      await Promise.all(players.map((player) => player.readWallet()));
      if (field.stop.reason !== null || Date.now() - seats[0]!.visit.since > LONGEST_VISIT_MS) await goHome();
      else await field.stop.sleep(between(3000, 6000));
    } catch (error) {
      await goHome().catch(() => undefined);
      throw error;
    }
  });
  await goHome().catch(() => undefined);
}

/** Games a client may report wins for, with the reason they pay under and the most one win pays. */
const EARN_GAMES = [
  { game: 'hpos10i', reason: 'level_end' },
  { game: 'nobu', reason: 'level_end' },
  { game: 'sproto-arcade', reason: 'arcade_clear' },
] as const;
const MOST_PER_WIN = 20;
/** Sproto's story bosses pay 20 each, once per day. */
const BOSSES = ['sahil', 'obama', 'broccoli', 'agent', 'tinubu'] as const;
/** The server pays at most 1000 Tickets per game and day. Stay under it, or a right refusal looks like a missing reward. */
const MOST_PER_DAY = 900;

interface Win { game: string; amount: number; rpc: 'tickets.earn' | 'session.event'; body: Record<string, unknown> }

/** Which game a solo player visits next, and what it wins there. */
class WinList {
  private trip = Math.floor(Math.random() * 4);
  private bosses = [...BOSSES] as string[];
  private readonly today = new Map<string, number>();

  next(): Win | null {
    this.trip += 1;
    if (this.trip % 4 === 3 && this.bosses.length) {
      const boss = this.bosses.shift()!;
      return { game: 'sproto', amount: 20, rpc: 'session.event', body: { eventId: 'sproto.boss_defeated', data: { boss, elapsed: Math.floor(between(30, 90)) } } };
    }
    const amount = 1 + Math.floor(Math.random() * MOST_PER_WIN);
    const day = new Date().toISOString().slice(0, 10);
    for (let i = 0; i < EARN_GAMES.length; i += 1) {
      const { game, reason } = EARN_GAMES[(this.trip + i) % EARN_GAMES.length]!;
      const had = this.today.get(`${day} ${game}`) ?? 0;
      if (had + amount > MOST_PER_DAY) continue;
      this.today.set(`${day} ${game}`, had + amount);
      return { game, amount, rpc: 'tickets.earn', body: { amount, reason } };
    }
    return null;
  }
}

/** Reports a win until the server answers, with the same key each time, as the games' outbox does. */
async function claim(player: Player, visit: Visit, win: Win): Promise<void> {
  const reward: Reward = { game: win.game, key: randomUUID(), amount: win.amount, outcome: 'unanswered' };
  player.ledger!.entries.push({ type: 'reward', reward });
  const send = (): Promise<unknown> => player.rpc(win.rpc, { ...win.body, key: reward.key }, visit.token);
  for (let i = 0; i < 5; i += 1) {
    try {
      await send();
      reward.outcome = 'paid';
      delete reward.detail;
      break;
    } catch (error) {
      reward.detail = reasonOf(error);
      if (error instanceof HubSdkError && !error.retryable) {
        reward.outcome = 'refused';
        return;
      }
      const wait = error instanceof HubSdkError && error.retryAt ? error.retryAt - Date.now() + 500 : 1000 * 2 ** i;
      await sleep(Math.min(25_000, Math.max(500, wait)));
    }
  }
  // A lost answer makes a real game send a win again. The second one must not pay.
  if (reward.outcome === 'paid' && Math.random() < 0.25) {
    player.field.meter.note('the same win sent a second time, on purpose');
    await send().catch(() => undefined);
  }
}

/** Plaza, portal, a solo game with saves and one win, back, wallet; again and again. */
export async function soloPlayer(player: Player): Promise<void> {
  const { field } = player;
  const wins = new WinList();
  /** The last save this bot wrote per game, to notice one that got lost. */
  const saved = new Map<string, number>();
  let saves = 0;
  await keepGoing(field, async () => {
    if (player.ledger?.entries.length) await player.signIn();
    else await player.begin();
    const win = wins.next();
    const game = win?.game ?? 'nobu';
    const link = new Link(player, () => player.hub());
    try {
      await player.rpc('profile.get', {}, await player.hub());
      await link.open();
      const { match, stopWalking } = await joinPlaza(player, link);
      await Promise.race([link.ended(match), field.stop.sleep(between(8000, 15_000))]);
      stopWalking();
      match.send(PLAZA_OP.TRAVEL, { game });
    } finally {
      link.close();
    }
    if (field.stop.reason !== null) return;

    const visit = await player.enter(game);
    player.arrive();
    try {
      await player.rpc('profile.get', {}, visit.token);
      const cloud = await player.rpc<{ data: { save?: number } | null; version?: string }>('save.get', {}, visit.token);
      if (saved.has(game) && (cloud.data?.save ?? 0) < saved.get(game)!) field.meter.error('save.get', 'an older save came back');
      let version = cloud.version ?? '';
      for (let i = 0; i < 3; i += 1) {
        await field.stop.sleep(between(8000, 12_000));
        saves += 1;
        const data = { save: saves, level: i + 1, items: Array.from({ length: 40 }, (_, n) => ({ id: `item-${n}`, count: n * saves })) };
        version = (await player.rpc<{ version?: string }>('save.put', { data, ifVersion: version }, visit.token)).version ?? '';
        saved.set(game, saves);
        if (field.stop.reason !== null) break;
      }
      if (win) await claim(player, visit, win);
      await player.leave(visit);
    } finally {
      player.depart();
    }
    await player.readWallet();
    await field.stop.sleep(between(3000, 6000));
  });
}
