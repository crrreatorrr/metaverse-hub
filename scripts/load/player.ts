// One bot of the mixed load test (mixed.ts): its account, its calls and its connection. What it plays is in players.ts.
import { randomUUID } from 'node:crypto';
import { createRealtime, HubSdkError, tokenExpiryMs, type HubRealtime, type MatchHandle } from '../../packages/hub-sdk/src/index';
import { countingSocket, directFetch, guestDeviceId, type BotClient, type Session, type WireBytes } from './bots';
import type { Feature, Offered } from './features';
import { Bag, type ItemDef, type ItemRow } from './items';
import type { Meter } from './meter';
import { Pace } from './pace';
import type { Stay } from './places';
import type { Part } from './plan';
import type { Pulse } from './pulse';
import type { Ledger, RewardBook } from './rewards';
import type { FriendWatch } from './friend-watch';
import type { PlazaPage } from './social';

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
  client: BotClient;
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
  /** What the hub offers the bots, and what this run leaves out. */
  offered: Offered;
  friends: FriendWatch;
  /** The plaza players who are friends of each other, by group. */
  groups: Map<number, Player[]>;
  /** The plaza's pages that are open on a hub with friends. */
  pages: Set<PlazaPage>;
  seen: Seen;
}

/** What the bots saw of items, friends and parties, for the report. */
export class Seen {
  itemsWon = 0;
  itemsWorn = 0;
  /** Each fault in an inventory, with the bot that has it. */
  readonly itemsWrong: string[] = [];
  readonly friendsWrong: string[] = [];
  /** Teams that set out as a party and came to one room, and teams that did not. */
  together = 0;
  apart = 0;
}

export const between = (from: number, to: number): number => from + Math.random() * (to - from);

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

/** Errors that are in the report already. */
const counted = new WeakSet<object>();

/** An error that no request had, for example a team that is not together. Throw it to start over. */
export function fault(field: Field, kind: string, reason: string): Error {
  const error = new Error(reason);
  // At the end of the test bots break off what they are doing.
  if (field.stop.reason === null) field.meter.error(kind, reason);
  counted.add(error);
  return error;
}

/** A request that got no answer, or one that says to try again. The hub's and the games' pages ask again then. It is in the report already. */
export function mayPass(error: unknown): boolean {
  if (error instanceof HubSdkError) return error.retryable || error.code === 'room_failed';
  return error instanceof Error && counted.has(error);
}

/** Not from a request: a fault in this script. It must show, not look like a quiet server. */
export function tell(field: Field, error: unknown): void {
  if (error instanceof Error && counted.has(error)) return;
  field.meter.error('this script', error instanceof Error ? (error.stack ?? error.message) : String(error));
}

/** One request: its answer time, or its error, counts for `kind`. */
export async function ask<T>(player: Player, kind: string, run: () => Promise<T>): Promise<T> {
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
export async function keepGoing(field: Field, cycle: () => Promise<void>): Promise<void> {
  let failed = 0;
  while (field.stop.reason === null) {
    try {
      await cycle();
      failed = 0;
    } catch (error) {
      tell(field, error);
      failed += 1;
      await field.stop.sleep(Math.min(30_000, 1000 * 2 ** failed) * between(0.5, 1));
    }
  }
}

interface Inventory {
  catalogVersion: string;
  catalog?: ItemDef[];
  items: ItemRow[];
  worn: { hub: { seq: number } };
  serverTime: number;
}

/** One stay in a game: the game session behind a portal ticket. */
export interface Visit { game: string; token: string; since: number }

/** Sessions last two hours. A bot signs in again, or enters its game again, well before that. */
const FRESH_MS = 20 * 60_000;
export const LONGEST_VISIT_MS = 45 * 60_000;

export class Player {
  readonly name: string;
  /** Its account's name in the hub. The `load-` start marks the accounts bots leave behind. */
  readonly username = `load-${randomUUID().replaceAll('-', '').slice(0, 14)}`;
  ledger: Ledger | null = null;
  /** What this bot takes part in. */
  features: ReadonlySet<Feature> = new Set();
  /** The items it has won. */
  readonly bag = new Bag();
  /** The bots it has asked to be friends, so that it asks each of them once. */
  readonly asked = new Set<string>();
  /** When it was in the plaza, a world, a match or a solo game. */
  readonly stays: Stay[] = [];
  private refusedSince: number | null = null;
  private readonly device = guestDeviceId();
  private readonly password = randomUUID();
  private readonly pace = new Pace();
  private guest = '';
  private claimed = false;
  private session: Session | null = null;
  private renewing: Promise<void> | null = null;
  private begun = false;
  private beats: Beats | null = null;
  private catalog: { version: string; items: ItemDef[] } | null = null;

  constructor(readonly field: Field, readonly part: Part, readonly number: number) {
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

  get userId(): string {
    return this.ledger!.userId;
  }

  /** The plaza session, renewed before it runs out. */
  async hub(): Promise<string> {
    if (!this.session || tokenExpiryMs(this.session.token) - Date.now() < FRESH_MS) await this.renew();
    return this.session!.token;
  }

  /** What every page of the hub does first with a login it still has. */
  renew(): Promise<void> {
    this.renewing ??= (async () => {
      const { token, refreshToken } = await ask(this, 'session refresh', () => this.field.client.sessionRefresh!(this.session!.refreshToken));
      this.session = { ...this.session!, token, refreshToken: refreshToken || this.session!.refreshToken };
    })().finally(() => { this.renewing = null; });
    return this.renewing;
  }

  /**
   * The first visit: a guest who makes an account at once, because friends and parties are only for
   * accounts, and logs in with it. Then what the rest of the test counts from. After a failure the next
   * try goes on where this one ended. `plaza` false: this bot goes into its game without a stay in the plaza, so
   * it asks here for what the plaza's page asks at its start.
   */
  async begin(plaza = true): Promise<void> {
    if (this.begun) return;
    const { client } = this.field;
    if (!this.guest) {
      const { token, userId } = await ask(this, 'sign-in', () => client.authenticateDevice(this.device));
      this.guest = token;
      this.ledger = this.field.book.open(this.name, userId);
    }
    if (!this.claimed) {
      try {
        await this.rpc('account.claim', { username: this.username, email: `${this.username}@example.test`, password: this.password }, this.guest);
      } catch (error) {
        // The answer to an earlier try was lost.
        if (!(error instanceof HubSdkError) || error.code !== 'account_claimed') throw error;
      }
      this.claimed = true;
    }
    this.session ??= await ask(this, 'log-in', () => client.logIn(this.username, this.password));
    if (!this.ledger!.entries.length) await this.readWallet();
    this.features = this.field.offered.read(await this.rpc('profile.get', {}, await this.hub()));
    this.begun = true;
    if (this.features.has('items')) await this.readItems(await this.hub());
    if (plaza) return;
    if (this.features.has('friends')) await this.rpc('friends.list', {}, await this.hub());
    if (this.features.has('parties')) await this.rpc('party.get', {}, await this.hub());
  }

  /** Whether this bot has been here before: it has an account and knows what the hub offers. */
  get known(): boolean {
    return this.begun;
  }

  /** How long this call has to wait for its turn. */
  delay(id: string): number {
    return this.pace.wait(id);
  }

  /** Waits until the hub takes one more of these calls from this player. A page does not ask more often either. */
  async turn(id: string): Promise<void> {
    for (let ms = this.pace.wait(id); ms > 0 && this.field.stop.reason === null; ms = this.pace.wait(id)) await this.field.stop.sleep(ms);
    this.pace.sent(id);
  }

  async rpc<T>(id: string, body: object, token: string): Promise<T> {
    await this.turn(id);
    return this.call(id, body, token);
  }

  /** Without waiting for its turn: the caller has. */
  call<T>(id: string, body: object, token: string): Promise<T> {
    return ask(this, id, () => this.field.client.rpc<T>(id, body, { token }));
  }

  /** The page this player has open from now on: it beats. A player has one page at a time. Only for a hub with friends. */
  openPage(token: () => string | Promise<string>, body: () => object = () => ({}), heard: (answer: BeatAnswer) => void = () => undefined): Beats {
    void this.beats?.stop();
    this.beats = new Beats(this, token, body, heard);
    return this.beats;
  }

  /** Every game's Tickets, written down for the comparison. */
  async readWallet(): Promise<void> {
    const token = await this.hub();
    const { wallets } = await this.rpc<{ wallets: { game: string; balance: number }[] }>('tickets.balances', {}, token);
    this.ledger!.entries.push({ type: 'wallet', tickets: Object.fromEntries(wallets.map((row) => [row.game, Number(row.balance)])) });
  }

  /** The whole inventory, held against what this bot has won. The catalog only comes when its copy is old, as for a page. */
  async readItems(token: string): Promise<Inventory> {
    const answer = await this.rpc<Inventory>('inventory.get', { v: 1, ...(this.catalog && { catalogVersion: this.catalog.version }) }, token);
    if (answer.catalog) this.catalog = { version: answer.catalogVersion, items: answer.catalog };
    for (const wrong of this.bag.check(answer.items)) {
      fault(this.field, 'items', wrong);
      this.field.seen.itemsWrong.push(`${this.name} (account ${this.userId}): ${wrong}`);
    }
    return answer;
  }

  /** In the plaza: opens the items and puts one on. */
  async dress(): Promise<void> {
    const token = await this.hub();
    const { items, worn, serverTime } = await this.readItems(token);
    const choice = this.bag.toWear(items, this.catalog?.items ?? []);
    if (!choice) return;
    const seq = Math.max(serverTime, worn.hub.seq + 1);
    const answer = await this.rpc<{ ok: boolean; reason?: string; slots: Record<string, string | null> }>('loadout.equip', { v: 1, target: 'hub', ...choice, seq }, token);
    if (answer.ok && answer.slots[choice.slot] === choice.itemId) this.field.seen.itemsWorn += 1;
    else fault(this.field, 'loadout.equip', `an item of its own was not put on (${answer.reason ?? 'the slot holds another'})`);
  }

  /** Travels to a game: portal, then the game's own sign-in with the ticket. `travel`: the party's trip. */
  async enter(game: string, travel?: string): Promise<Visit> {
    await this.beats?.stop();
    const { ticket } = await this.rpc<{ ticket: string }>('portal.enter', { game, ranked: false, ...(travel && { travel }) }, await this.hub());
    const session = await ask(this, 'game sign-in', () => this.field.client.authenticateCustom!(`t:${ticket}`, false, { game }));
    if (this.features.has('friends')) this.openPage(() => session.token);
    return { game, token: session.token, since: Date.now() };
  }

  async leave(visit: Visit): Promise<void> {
    await this.beats?.stop();
    await this.rpc('session.close', {}, visit.token);
  }
}

/** The hub's word for when the next beat is due, until an answer names one. */
const BEAT_MS = 45_000;

export interface Trip { travelId: string; game: string; room: 'private' | 'world' | 'none'; seats: { userId: string; state: string }[] }
export interface PartyView { partyId: string; rev: number; leaderId: string; members: { userId: string }[]; travel: Trip | null }
export interface BeatAnswer { party: PartyView | null; invites: number; requests: number; nextMs?: number }

/** "My player is here", at once and then every 45 s, from every page of the hub and of a game (packages/hub-sdk/src/social.ts). */
export class Beats {
  private open = true;
  private every = BEAT_MS;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The first pause is shorter, for each page by another part, so that the bots do not beat together. */
  private part = between(0.2, 1);
  private sending: Promise<void> = Promise.resolve();

  constructor(
    private readonly player: Player, private readonly token: () => string | Promise<string>,
    private readonly body: () => object, private readonly heard: (answer: BeatAnswer) => void,
  ) {
    this.now();
  }

  /** Beats now, and goes on from there. The plaza does that when its player gets a place. */
  now(): void {
    this.sending = this.sending.then(() => this.beat());
  }

  private async beat(): Promise<void> {
    if (!this.open) return;
    // After many page loads in a minute the hub takes no more. The page must not hang on that when it closes.
    const wait = this.player.delay('social.beat');
    if (wait) return this.next(wait);
    try {
      const answer = await this.player.rpc<BeatAnswer>('social.beat', this.body(), await this.token());
      if (answer.nextMs && answer.nextMs >= 1000) this.every = answer.nextMs;
      if (this.open) {
        this.player.field.friends.beat(this.player.userId);
        this.heard(answer);
      }
    } catch (error) {
      tell(this.player.field, error);
    }
    this.next(this.every * this.part);
  }

  private next(ms: number): void {
    if (!this.open) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.part = 1;
      this.now();
    }, ms);
  }

  /** Resolves when no beat is on its way any more. A page that ends its session waits for that, or the beat would come too late. */
  stop(): Promise<void> {
    if (this.open) this.player.field.friends.gone(this.player.userId);
    this.open = false;
    clearTimeout(this.timer);
    return this.sending;
  }
}

/** One realtime connection. It reconnects like the real clients do; each loss is counted. */
export class Link {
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

  async rpc<T>(id: string, body: object = {}): Promise<T> {
    await this.player.turn(id);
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
