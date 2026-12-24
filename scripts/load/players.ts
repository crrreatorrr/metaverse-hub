// The four kinds of player in the mixed load test (mixed.ts). Each function plays until `field.stop`
// is set, then finishes what it was doing: a solo player still gets paid and reads the wallet.
import { randomUUID } from 'node:crypto';
import { HubSdkError, type MatchData, type MatchHandle } from '../../packages/hub-sdk/src/index';
import { COOP_DEVICE, COOP_OP, coopHello, coopReady, mailHas, sleep, type CoopPin } from './bots';
import { coopBoss, coopFallen, coopKeys, CoopView, type CoopEnvelope, type CoopPicture } from './coop-brain';
import { Goals, type ItemGoal } from './items';
import { between, keepGoing, Link, LONGEST_VISIT_MS, reasonOf, tell, type Field, type Player, type Visit } from './player';
import { openPlaza } from './plaza';
import { Pulse } from './pulse';
import type { Reward } from './rewards';
import { all, isParty, passPlaza, setsOut, sitTogether, travelAsParty, type Placed, type Seat } from './trip';

export const PB = 'peoples-bitcoin';
export const COOP = 'sproto-coop-battle';

const LONG_MS = 24 * 3600_000;

/** Of every ten plaza players the first three are friends of each other, and the first one keeps the friends panel open. */
const GROUP = { of: 10, friends: 3, panel: 1 } as const;

/** Stays in the plaza for the whole test. */
export async function plazaPlayer(player: Player): Promise<void> {
  const { field } = player;
  const place = (player.number - 1) % GROUP.of;
  /** The friends who came before this player. It asks them, and whoever comes later asks this one. */
  let mates: Player[] = [];
  let arrived = false;
  await keepGoing(field, async () => {
    await player.begin();
    if (!arrived && place < GROUP.friends && player.features.has('friends')) {
      const group = Math.floor((player.number - 1) / GROUP.of);
      mates = field.groups.get(group) ?? [];
      field.groups.set(group, [...mates, player]);
      for (const mate of mates) field.friends.plan(mate.userId, player.userId);
    }
    arrived = true;
    const stay = await openPlaza(player, { panel: place < GROUP.panel, ask: () => mates });
    await Promise.race([stay.over, field.stop.sleep(LONG_MS)]);
    await stay.close();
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
    await player.begin(false);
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

  constructor(readonly seat: Seat, readonly match: MatchHandle, pin: CoopPin) {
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

/** The player's own way into the game, for a team with a room code. */
async function takeSeat(player: Player): Promise<Seat> {
  const visit = await player.enter(COOP);
  const link = new Link(player, () => visit.token, () => player.ledger!.entries.push({ type: 'gap', game: COOP, why: 'its connection dropped during a match' }));
  await link.open();
  return { player, visit, link };
}

async function createRoom(seat: Seat): Promise<{ matchId: string; code: string }> {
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

/** One player opens a room, and the others come with its code. */
async function byCode(seats: readonly Seat[]): Promise<Placed[]> {
  const host = seats[0]!;
  const room = await createRoom(host);
  return Promise.all(seats.map(async (seat) => ({
    ...seat, matchId: seat === host ? room.matchId : (await seat.link.rpc<{ matchId: string }>('coop.room_join', { code: room.code })).matchId,
  })));
}

/** A party's room can still find a player in its last match. The page tries again for this long (packages/hub-sdk/src/social.ts). */
const JOIN_GIVE_UP_MS = 20_000;
const JOIN_RETRY_MS = 2000;
/** It also tries again for this long when the connection was lost on the way. */
const JOIN_LOST_MS = 60_000;
const JOIN_LOST: ReadonlySet<string> = new Set(['rt_disconnected', 'rt_timeout', 'rt_closed']);

/** Takes the seat's place in the room. A party tells the hub that it is there. */
async function sit(seat: Placed, pin: CoopPin): Promise<CoopHand> {
  const { player, visit, link, matchId, travelId } = seat;
  const from = performance.now();
  for (;;) {
    try {
      // snapDelta: pictures as differences, which the real client asks for too.
      const hand = new CoopHand(seat, await link.join(matchId, { snapDelta: '1' }), pin);
      // The page goes on without an answer: the player is in the room.
      if (travelId) await player.rpc('party.arrived', { travelId, ok: true }, visit.token).catch((error: unknown) => tell(player.field, error));
      return hand;
    } catch (error) {
      const code = error instanceof HubSdkError ? error.code : '';
      const most = code === 'match_rejected:already_in_match' ? JOIN_GIVE_UP_MS : JOIN_LOST.has(code) ? JOIN_LOST_MS : 0;
      if (!travelId || player.field.stop.reason !== null || performance.now() - from > most) throw error;
      await player.field.stop.sleep(JOIN_RETRY_MS);
    }
  }
}

/** Plays one match from the room to the end screen, or until the test stops. */
async function coopMatch(field: Field, seats: readonly Placed[], pin: CoopPin): Promise<void> {
  const hands: CoopHand[] = [];
  try {
    await sitTogether(field, seats, async (seat) => { hands.push(await sit(seat, pin)); });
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
  const fromPlaza = setsOut(players);
  /** Until a trip tells that the hub opens no room for this team's party. */
  let rooms = true;
  let seats: Seat[] = [];
  let pin: Promise<CoopPin> | null = null;
  /** A real game page knows its versions. The team asks once. */
  const versionsOf = (link: Link): Promise<CoopPin> => {
    pin ??= link.rpc<CoopPin>('coop.version').catch((error: unknown) => {
      pin = null;
      throw error;
    });
    return pin;
  };
  const goHome = async (): Promise<void> => {
    const old = seats;
    seats = [];
    for (const seat of old) seat.link.close();
    await Promise.all(old.map((seat) => seat.player.leave(seat.visit)));
  };
  await keepGoing(field, async () => {
    try {
      let party: Placed[] | null = null;
      if (!seats.length) {
        await Promise.all(players.map((player) => player.begin(fromPlaza)));
        if (rooms && isParty(players)) {
          seats = party = await travelAsParty(field, players, COOP, versionsOf) ?? [];
          rooms = !!party.length;
        } else if (fromPlaza) await all(players.map((player) => passPlaza(player, COOP)));
        if (field.stop.reason !== null) return;
      }
      if (!seats.length) {
        const taken = await Promise.allSettled(players.map(takeSeat));
        seats = taken.flatMap((row) => (row.status === 'fulfilled' ? [row.value] : []));
        const failed = taken.find((row) => row.status === 'rejected');
        if (failed) throw failed.reason;
      }
      const versions = await versionsOf(seats[0]!.link);
      await coopMatch(field, party?.length ? party : await byCode(seats), versions);
      await Promise.all(players.map((player) => player.readWallet()));
      if (fromPlaza || field.stop.reason !== null || Date.now() - seats[0]!.visit.since > LONGEST_VISIT_MS) await goHome();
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

interface WinAnswer { granted_items?: string[] }

/** Sends until the server answers, with the same key each time, as the games' outbox does. */
async function report(send: () => Promise<WinAnswer>): Promise<{ outcome: Reward['outcome']; detail?: string; items: string[] }> {
  let detail = '';
  for (let i = 0; i < 5; i += 1) {
    try {
      return { outcome: 'paid', items: (await send()).granted_items ?? [] };
    } catch (error) {
      detail = reasonOf(error);
      if (error instanceof HubSdkError && !error.retryable) return { outcome: 'refused', detail, items: [] };
      const wait = error instanceof HubSdkError && error.retryAt ? error.retryAt - Date.now() + 500 : 1000 * 2 ** i;
      await sleep(Math.min(25_000, Math.max(500, wait)));
    }
  }
  return { outcome: 'unanswered', detail, items: [] };
}

/** A lost answer makes a real game send a win again. The second one must not pay, and must bring no second item. */
async function again(player: Player, send: () => Promise<WinAnswer>): Promise<void> {
  player.field.meter.note('the same win sent a second time, on purpose');
  await send().catch(() => undefined);
}

function keep(player: Player, items: readonly string[]): void {
  for (const item of items) if (player.bag.add(item)) player.field.seen.itemsWon += 1;
}

/** A win that pays Tickets. */
async function claim(player: Player, visit: Visit, win: Win): Promise<void> {
  const reward: Reward = { game: win.game, key: randomUUID(), amount: win.amount, outcome: 'unanswered' };
  player.ledger!.entries.push({ type: 'reward', reward });
  const send = (): Promise<WinAnswer> => player.rpc(win.rpc, { ...win.body, key: reward.key }, visit.token);
  const { items, ...result } = await report(send);
  Object.assign(reward, result);
  keep(player, items);
  if (reward.outcome === 'paid' && Math.random() < 0.25) await again(player, send);
}

/** A win that brings an item. The hub confirms it, so from then on the item must be there. */
async function claimItem(player: Player, visit: Visit, { eventId, data, item }: ItemGoal): Promise<void> {
  const key = randomUUID();
  const send = (): Promise<WinAnswer> => player.rpc('session.event', { eventId, data, key }, visit.token);
  const { outcome, items } = await report(send);
  if (outcome !== 'paid') return;
  keep(player, [item, ...items]);
  if (Math.random() < 0.5) await again(player, send);
}

/** A game reads the items twice after a win: the hub can need a moment (packages/hub-sdk/src/inventory.ts, announceEarned). */
const READ_AGAIN_MS = 4000;

/** Plaza, portal, a solo game with saves and its wins, back, wallet; again and again. */
export async function soloPlayer(player: Player): Promise<void> {
  const { field } = player;
  const wins = new WinList();
  const goals = new Goals();
  /** The last save this bot wrote per game, to notice one that got lost. */
  const saved = new Map<string, number>();
  let saves = 0;
  await keepGoing(field, async () => {
    if (player.known) {
      await player.renew();
      await player.rpc('profile.get', {}, await player.hub());
    } else await player.begin();
    const items = player.features.has('items');
    const win = wins.next();
    const game = win?.game ?? 'nobu';
    const stay = await openPlaza(player);
    try {
      if (items && Math.random() < 0.5) await player.dress();
      await Promise.race([stay.over, field.stop.sleep(between(8000, 15_000))]);
      stay.bye(game);
    } finally {
      await stay.close();
    }
    if (field.stop.reason !== null) return;

    const visit = await player.enter(game);
    player.arrive();
    try {
      await player.rpc('profile.get', {}, visit.token);
      const cloud = await player.rpc<{ data: { save?: number } | null; version?: string }>('save.get', {}, visit.token);
      if (saved.has(game) && (cloud.data?.save ?? 0) < saved.get(game)!) field.meter.error('save.get', 'an older save came back');
      // The first visit with the account finds progress on the device, and asks whether it was taken over already.
      if (!saved.has(game) && player.features.has('import')) await player.rpc('account.import_get', {}, visit.token);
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
      const goal = items ? goals.next(game) : null;
      if (goal) await claimItem(player, visit, goal);
      if (items) {
        await player.readItems(visit.token);
        await field.stop.sleep(READ_AGAIN_MS);
        await player.readItems(visit.token);
      }
      await player.leave(visit);
    } finally {
      player.depart();
    }
    await player.readWallet();
    await field.stop.sleep(between(3000, 6000));
  });
}
