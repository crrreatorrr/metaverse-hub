import { HubSdkError } from './errors';
import type { GameId, HubSdk, InitResult } from './types';

export type ItemType = 'relic' | 'pet' | 'wearable' | 'trophy' | 'title' | 'effect';
/** Where an item can be used: the plaza (`hub`) or one game. */
export type ItemTarget = 'hub' | GameId;

export interface ItemUse {
  /** The slot it fills at this target, or null when it is not worn (a key, for example). */
  slot: string | null;
  /** `perk` changes play, so it applies only in solo or private play that posts no score. */
  kind: 'look' | 'perk' | 'key';
  text: string;
}

/** One row of the hub's item catalog. */
export interface ItemDef {
  id: string;
  name: string;
  type: ItemType;
  /** A game id, or `hub`. */
  sourceGame: string;
  howTo: string;
  art: { icon?: string; model?: string };
  uses: Partial<Record<ItemTarget, ItemUse>>;
  maxQty: number;
  accountBound: boolean;
  /** 18+: the panel hides it until the account has said yes. */
  mature: boolean;
  /** Guests cannot win it: the hub's server gives it, to signed-in players only. */
  signedInOnly: boolean;
  status: 'live' | 'unreleased' | 'retired';
  sort: number;
}

export interface OwnedItem {
  id: string;
  qty: number;
  /** Epoch ms, or null for an item that has no date (a starter). */
  acquiredAt: number | null;
  from: 'relic' | 'derived' | 'starter' | 'event' | 'store' | 'migration' | 'meta';
}

/** What is worn at one target. A null slot is empty on purpose. */
export interface WornRow {
  target: ItemTarget;
  slots: Record<string, string | null>;
  seq: number;
  updatedAt: number;
}

/** What an account wears, as this session may read it. */
export interface Worn {
  hub: WornRow;
  /** This session's game. Null in the plaza. */
  game: WornRow | null;
  /** Plaza sessions only: one row for each game the account changed something in, for the items panel. */
  games?: WornRow[];
}

/** Slot to item id: what others see. */
export type Look = Record<string, string>;

export interface Inventory {
  catalogVersion: string;
  /** Every item there is, 18+ ones too: outside the 18+ game, draw those only with `matureOk`. */
  defs: ReadonlyMap<string, ItemDef>;
  /** Target to its name as players read it, `hub` included. The SDK itself holds no game's name. */
  targetNames: Readonly<Record<string, string>>;
  /** The account's own answer about 18+ things. `items` and `worn` were filtered with it, except in the 18+ game, which hides nothing. */
  matureOk: boolean;
  items: OwnedItem[];
  worn: Worn;
  /** What this session's target shows, after the hub has applied the account-wide looks. */
  shown: Look;
}

export interface EquipInput {
  target: ItemTarget;
  slot: string;
  /** Null empties the slot. */
  itemId: string | null;
}

export interface EquipResponse {
  ok: boolean;
  v: 1;
  target: ItemTarget;
  /** Always the stored row, also when `ok` is false. */
  slots: Record<string, string | null>;
  seq: number;
  updatedAt: number;
  /** `no_session` is the SDK's own answer standalone; the rest are the server's. */
  reason?: 'not_owned' | 'bad_slot' | 'stale_seq' | 'no_session';
}

/** Goals a game reports from the browser. Each one grants a single account-bound item, once. */
export type GoalEvent =
  | 'hpos10i.emeralds_complete'
  | 'nobu.kennel_complete'
  | 'sproto.gauntlet_complete'
  | 'openworld.boss_defeated'
  | 'arcade.campaign_complete';

/** What each goal sends, and the item it gives. A game names the goal and cannot get the data wrong. */
export const GOALS: Readonly<Record<GoalEvent, { data: Readonly<Record<string, unknown>>; itemId: string }>> = {
  'hpos10i.emeralds_complete': { data: { count: 8, godMode: false }, itemId: 'hpos_speed_trail' },
  'nobu.kennel_complete': { data: { all: true }, itemId: 'pet_kennel_pup' },
  'sproto.gauntlet_complete': { data: { complete: true, godMode: false }, itemId: 'duel_warlock_robe' },
  'openworld.boss_defeated': { data: { boss: 'scrapjaw', godMode: false }, itemId: 'pet_scrapjaw' },
  'arcade.campaign_complete': { data: { complete: true }, itemId: 'arc_the_remote' },
};

interface GoalSend {
  key: string;
  /** No answer came: a later call may send it again, under the same key. */
  open: boolean;
}

/** What each SDK has sent in this page load, by player and goal. */
const goalSends = new WeakMap<object, Map<string, GoalSend>>();

const itemIds = (value: unknown): string[] => (Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string' && id !== '') : []);

/** Did the request fail before the hub decided? The hub may still have done the work. */
const undecided = (error: unknown): boolean => !(error instanceof HubSdkError) || error.retryable;

/**
 * Tells the hub that the player reached `goal`, and resolves with the item ids this call granted.
 * `facts` is what else the game knows about it. With `godMode` in it, nothing is sent: that run does not
 * count, and a later one without it still can. No rule reads the rest today; a stricter one could.
 * Never throws. Call it when the goal is reached, and after `init` when the save shows it was reached
 * before: it sends nothing when `init.items` has the item, without a session, or a second time in one
 * page load. Only a send that got no answer may go out again.
 */
export async function reportGoal(
  sdk: Pick<HubSdk, 'reportEvent'>,
  init: Pick<InitResult, 'playerId' | 'items'>,
  goal: GoalEvent,
  facts: Readonly<Record<string, unknown>> = {},
): Promise<string[]> {
  let send: GoalSend | undefined;
  try {
    const rule = Object.prototype.hasOwnProperty.call(GOALS, goal) ? GOALS[goal] : undefined;
    if (!rule || facts.godMode || init.items?.includes(rule.itemId)) return [];
    const sends = goalSends.get(sdk) ?? new Map<string, GoalSend>();
    goalSends.set(sdk, sends);
    const id = `${init.playerId}\n${goal}`;
    // A new key per page load: an answer kept from before the hub had the rule would say "nothing" for good.
    send = sends.get(id) ?? { key: `goal:${goal}:${crypto.randomUUID()}`, open: true };
    sends.set(id, send);
    if (!send.open) return [];
    send.open = false;
    return itemIds((await sdk.reportEvent(goal, { ...facts, ...rule.data }, send.key)).granted_items);
  } catch (error) {
    if (send) send.open = undecided(error);
    // A Ticket cap refuses the Tickets of an event, not its item.
    return error instanceof HubSdkError ? itemIds(error.details?.granted_items) : [];
  }
}

/**
 * How `target` uses this item now, or null: it has no use there, or it is a perk and the player is in
 * `competitive` play (ranked, PvP, a time trial, or any run that posts a score).
 */
export function usableHere(def: ItemDef | undefined, target: ItemTarget, competitive: boolean): ItemUse | null {
  const use = def?.uses[target];
  return use && !(competitive && use.kind === 'perk') ? use : null;
}

export interface EarnedItem {
  def: ItemDef;
  /** The line to show, from `earnedText`. */
  text: string;
}

/** "You earned Racing Stripes. Use it in …", with every place where the item can be used. */
export function earnedText(def: ItemDef, targetNames: Readonly<Record<string, string>>): string {
  const places = Object.entries(targetNames).filter(([target]) => def.uses[target as ItemTarget]).map(([, name]) => name);
  const last = places.pop();
  if (!last) return `You earned ${def.name}.`;
  return `You earned ${def.name}. Use it in ${places.length ? `${places.join(', ')} and ` : ''}${last}.`;
}

/** The hub did answer: not now. */
const NOT_NOW: readonly unknown[] = ['too_soon', 'rate_limited', 'maintenance'];

/** The line for a reward that `rewardWaits(error)` says is kept. `name` is what the player earned, such as "Marina Anchor". */
export function waitingText(name: string, error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'session_closed') return `Your ${name} is saved. Sign in to receive it.`;
  return `${NOT_NOW.includes(code) ? '' : 'The hub did not answer. '}Your ${name} is saved and will be sent again.`;
}

/** The words for an item in a game's own menu, and for a list that is not there yet. `failed`: only when there is no last copy to show. */
export const ITEM_TEXT = Object.freeze({
  worn: 'Worn',
  owned: 'Owned',
  locked: 'Locked',
  loading: 'Loading your items…',
  failed: 'Your items could not be loaded.',
});

/** What `equipItem` refuses with: the `reason` of an answer, or the `code` of an error. The plaza uses the same words, except for the end of the session: there a reload helps. */
const REFUSED: Readonly<Record<string, string>> = {
  not_owned: 'That item is not on this account, so nothing changed.',
  bad_slot: 'That item cannot be worn there, so nothing changed.',
  stale_seq: 'This was changed on another screen. Here is what is saved now.',
  no_session: 'You are not connected to the hub, so nothing changed.',
  session_closed: 'Your hub session has ended, so nothing changed. Sign in again.',
  unsupported: 'The hub does not have items yet, so nothing changed.',
  rate_limited: 'That was too many changes at once, so this one was not saved. Wait a minute.',
};

/**
 * The line for what `equipItem` answered or rejected with, or an empty text when the change is saved. Anything it does
 * not know, a lost connection above all, reads as "no answer": the hub may have saved the change.
 */
export function equipText(result: unknown): string {
  const { ok, reason, code } = (result ?? {}) as { ok?: unknown; reason?: unknown; code?: unknown };
  if (ok === true) return '';
  const why = String(reason ?? code);
  return Object.prototype.hasOwnProperty.call(REFUSED, why) ? REFUSED[why]! : 'The hub did not answer, so this change may not be saved.';
}

/** The items each SDK need not announce any more, by player: owned when the game started, or announced since. */
const known = new WeakMap<object, Map<string, Set<string>>>();

const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/**
 * Calls `show` once for each item the player has just earned in this game. The game draws the message.
 *
 * - After a finished match, call it without `granted`: the hub's server grants the item, which can be after the
 *   page has the result. It asks the hub 2 and 6 seconds later. It does nothing for guests: they win nothing in a match.
 * - After `reportGoal`, pass what that resolved with. It asks at once, for these items only. This works also when
 *   `init` could not read the profile.
 * - After `init`, pass `init.newItems ?? []`: what a waiting reward has just brought. The call after a match leaves those out.
 *
 * What comes with a Relic is not announced, only the Relic. It does nothing offline, without a session, or on a hub without `items.v1`, and never rejects because of the hub.
 */
export async function announceEarned(
  sdk: Pick<HubSdk, 'supports' | 'getInventory' | 'onSessionState' | 'getSession'>,
  init: Pick<InitResult, 'playerId' | 'items' | 'newItems' | 'relics' | 'otherRelics' | 'account'>,
  show: (item: EarnedItem) => void,
  granted?: readonly string[],
): Promise<void> {
  // Every account has the starters: an empty list says that the hub could not read what is owned, so after a match
  // an old item would look new. What a goal has just granted is new in any case.
  if (granted ? !granted.length : !init.items?.length || init.account?.guest !== false) return;
  const players = known.get(sdk) ?? new Map<string, Set<string>>();
  known.set(sdk, players);
  const old = players.get(init.playerId) ?? new Set<string>();
  players.set(init.playerId, old);
  const { items: had = [], newItems = [] } = init;
  // `init.items` leaves Relics out; the inventory has them.
  for (const id of [...had.filter((item) => !newItems.includes(item)), ...init.relics, ...(init.otherRelics ?? [])]) old.add(id);

  let ended = false;
  const off = sdk.onSessionState?.((state) => {
    if (state.status !== 'live') ended = true;
  });
  /** The session ended, or another player has signed in, which `redeemTicket` does without an end: what the hub answers now is not about this one. */
  const over = (): boolean => ended || (sdk.getSession !== undefined && sdk.getSession()?.playerId !== init.playerId);
  try {
    let waited = 0;
    for (const at of granted ? [0, 4_000] : [2_000, 6_000]) {
      await pause(at - waited);
      waited = at;
      // Only a hub with items grants one, and `getInventory` reads the features when `init` could not.
      if (over() || (!granted && !sdk.supports?.('items.v1'))) return;
      const inventory = await sdk.getInventory?.().catch(() => null);
      if (over()) return;
      if (!inventory) continue;
      const { defs, items, targetNames, worn } = inventory;
      const fromHere = (def: ItemDef): boolean => (granted ? granted.includes(def.id) : def.sourceGame === worn.game?.target && !newItems.includes(def.id));
      for (const { id, from } of items) {
        const def = defs.get(id);
        if (!def || !fromHere(def) || old.has(id)) continue;
        old.add(id);
        if (from !== 'derived') show({ def, text: earnedText(def, targetNames) });
      }
      // Nothing is left to win here.
      if (![...defs.values()].some((def) => def.status === 'live' && fromHere(def) && !old.has(def.id))) return;
    }
  } finally {
    off?.();
  }
}

const LOOK_ID = /^[a-z0-9_]{1,48}$/;

/** Slot to item id. Anything else on the wire is dropped. */
export function readLook(value: unknown): Look {
  const out: Look = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [slot, id] of Object.entries(value)) {
    if (LOOK_ID.test(slot) && typeof id === 'string' && LOOK_ID.test(id)) out[slot] = id;
  }
  return out;
}

const emptyRow = (target: ItemTarget): WornRow => ({ target, slots: {}, seq: 0, updatedAt: 0 });

/** What `getInventory` answers without a hub session. */
export function noSessionInventory(): Inventory {
  return { catalogVersion: '', defs: new Map(), targetNames: {}, matureOk: false, items: [], worn: { hub: emptyRow('hub'), game: null }, shown: {} };
}

/** What `equipItem` answers without a hub session. */
export function noSessionEquip(input: EquipInput): EquipResponse {
  return { ok: false, v: 1, ...emptyRow(input.target), reason: 'no_session' };
}

interface InventoryAnswer {
  catalogVersion: string;
  catalog?: ItemDef[];
  targetNames?: Record<string, string>;
  matureOk?: unknown;
  items: OwnedItem[];
  worn: Worn;
  shown?: unknown;
  serverTime?: number;
}

export interface InventoryClient {
  /** What is worn is never older than the last change that the hub has confirmed. Waits up to five seconds for the changes under way. */
  get(): Promise<Inventory>;
  equip(input: EquipInput): Promise<EquipResponse>;
  /** Another account may sign in: drop what is known about this one. The catalog is the same for all. */
  forget(): void;
}

export interface InventoryClientOptions {
  /** Sends one RPC for whoever is signed in at that moment. */
  call<T>(id: string, body: object): Promise<T>;
  now(): number;
  /** The session `call` would use now, null for none. Left out: `forget` alone says when another player is here. */
  session?(): string | null;
}

/** A read waits at most this long for the changes under way. */
const READ_WAIT_MS = 5_000;

/** For the SDK itself, not part of `InventoryClient`. */
interface HiddenItems {
  /** Is it an 18+ item, which the hub hides from a player who has not said yes? Also true when its catalog row is not here. */
  mayHide(itemId: string): boolean;
}

/** `inventory.get` and `loadout.equip`. Keeps the catalog, so it is sent once per version. */
export function createInventoryClient(options: InventoryClientOptions): InventoryClient & HiddenItems {
  let version = '';
  let defs: ReadonlyMap<string, ItemDef> = new Map();
  let targetNames: Readonly<Record<string, string>> = {};
  /** Counts `forget`, so nothing of one account reaches the next. */
  let visit = 0;
  /** The newest row of each target that an answer has brought, and the last `seq` sent: a change must be newer than both. */
  const stored = new Map<string, WornRow>();
  const sentLast = new Map<string, number>();
  /** The session these two are about. */
  let holder: string | null = null;
  /** Hub clock minus this page's clock. Null: not known. The hub refuses a `seq` that is old, or a day ahead. */
  let skew: number | null = null;
  /** Changes go out one after the other: sent together, the older one could arrive last and be refused. */
  let queue: Promise<unknown> = Promise.resolve();

  const sessionNow = (): string | null => options.session?.() ?? null;

  /**
   * Holds the player who makes a call. What waits asks again before it sends, in the same step: the session can
   * change without `forget`. Without a session the answer is yes, because the call itself then says what is wrong,
   * unless another player has called since.
   */
  function caller(): () => boolean {
    const mine = visit;
    const asked = sessionNow();
    if (asked !== null && asked !== holder) {
      stored.clear();
      sentLast.clear();
      holder = asked;
    }
    return () => {
      const now = sessionNow();
      return mine === visit && (now === null ? asked === null || asked === holder : now === asked);
    };
  }

  const overForThem = (): HubSdkError => new HubSdkError('no_session', 'The session of this call is over');

  const copy = ({ target, slots, seq, updatedAt }: WornRow): WornRow => ({ target, slots: { ...slots }, seq, updatedAt });

  function note(row: WornRow | null | undefined): void {
    if (!row || !Number.isSafeInteger(row.seq) || row.seq < (stored.get(row.target)?.seq ?? 0)) return;
    stored.set(row.target, copy(row));
  }

  /**
   * Puts the rows that are known to be newer into an answer, and what they change about the look. In a game this
   * can only be the game's own row: the look there also depends on the plaza's, which only the hub works out.
   * A newer row leaves out an 18+ item that the hub hides (§2.5). It is from after the answer, so that counts.
   */
  function upToDate(answer: Inventory): Inventory {
    const { hub, game, games } = answer.worn;
    const own = game ?? hub;
    const renewed = (row: WornRow): WornRow => {
      const known = stored.get(row.target);
      return known && known.seq > row.seq ? copy(known) : row;
    };

    const { slots } = renewed(own);
    const shown = { ...answer.shown };
    for (const slot of Object.keys({ ...own.slots, ...slots })) {
      const itemId = slots[slot];
      if (itemId === own.slots[slot]) continue;
      if (itemId) shown[slot] = itemId;
      else delete shown[slot];
    }
    const worn: Worn = game ? { hub, game: renewed(game) } : { hub: renewed(hub), game };
    if (games) {
      const added = [...stored.values()].filter(({ target, seq }) => target !== 'hub' && seq > 0 && !games.some((row) => row.target === target));
      worn.games = [...games.map(renewed), ...added.map(copy)];
    }
    return { ...answer, worn, shown };
  }

  async function ask(known: string): Promise<InventoryAnswer> {
    const answer = await options.call<InventoryAnswer>('inventory.get', known ? { v: 1, catalogVersion: known } : { v: 1 });
    if (typeof answer.serverTime === 'number') skew = answer.serverTime - options.now();
    if (Array.isArray(answer.catalog)) {
      version = answer.catalogVersion;
      defs = new Map(answer.catalog.map((def) => [def.id, def]));
      targetNames = answer.targetNames ?? {};
    }
    return answer;
  }

  /** One read. A change reads like this too, from inside the queue. */
  async function read(same: () => boolean): Promise<Inventory> {
    let answer = await ask(version);
    // The hub left the catalog out for a version this page does not hold: ask for all of it.
    if (answer.catalogVersion !== version) {
      if (!same()) throw overForThem();
      answer = await ask('');
    }
    // Another session answers its own reads: these items are not that player's.
    if (!same()) throw overForThem();
    for (const row of [answer.worn.hub, answer.worn.game, ...(answer.worn.games ?? [])]) note(row);
    return { catalogVersion: version, defs, targetNames, matureOk: answer.matureOk === true, items: answer.items, worn: answer.worn, shown: readLook(answer.shown) };
  }

  /**
   * Waits for the changes under way and asks the hub once. A change that begins meanwhile may be missing from the
   * answer, so its own answer is waited for too: it has the whole new row.
   */
  async function get(): Promise<Inventory> {
    const same = caller();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const enough = new Promise<void>((done) => { timer = setTimeout(done, READ_WAIT_MS); });
    /** Every change puts a new promise into `queue`: the same one afterwards says that none began meanwhile. */
    const quiet = async (): Promise<void> => {
      let changes: Promise<unknown>;
      do {
        changes = queue;
        await Promise.race([changes, enough]);
      } while (changes !== queue);
      if (!same()) throw overForThem();
    };
    try {
      await quiet();
      const answer = await read(same);
      await quiet();
      return upToDate(answer);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    get,

    equip({ target, slot, itemId }) {
      const same = caller();
      const sent = queue.then(async () => {
        // This page's clock can be days off, so the hub says the time first. Without an answer, this clock has to do.
        if (same() && skew === null) await read(same).catch(() => undefined);
        if (!same()) throw overForThem();
        const seq = Math.max(stored.get(target)?.seq ?? 0, sentLast.get(target) ?? 0, Math.floor(options.now() + (skew ?? 0)) - 1) + 1;
        // Before the answer: it can get lost, and the next change must still be newer. Not from this page's own
        // clock: one that is days ahead would spoil every later change.
        if (skew !== null) sentLast.set(target, seq);
        try {
          const answer = await options.call<EquipResponse>('loadout.equip', { v: 1, target, slot, itemId, seq });
          // A 200 with nothing in it does not say whether the change is saved.
          if (typeof answer.ok !== 'boolean') throw new HubSdkError('rpc_failed', 'The hub sent an empty answer', 502);
          if (same()) note(answer);
          return answer;
        } catch (error) {
          // The `seq` is too far ahead. Keep neither it nor the time it came from.
          if (same() && error instanceof HubSdkError && error.code === 'bad_json') {
            sentLast.delete(target);
            skew = null;
          }
          throw error;
        }
      });
      queue = sent.catch(() => undefined);
      return sent;
    },

    mayHide: (itemId) => defs.get(itemId)?.mature !== false,

    forget() {
      visit += 1;
      stored.clear();
      sentLast.clear();
      queue = Promise.resolve();
    },
  };
}
