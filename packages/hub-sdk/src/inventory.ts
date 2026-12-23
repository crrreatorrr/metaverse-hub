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
  /** Every item there is, 18+ ones too: draw those only with `matureOk`. */
  defs: ReadonlyMap<string, ItemDef>;
  /** The account's own answer about 18+ things, as `items` and `worn` were filtered with. */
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
 * Never throws. Call it when the goal is reached, and after `init` when the save shows it was reached
 * before: it sends nothing when `init.items` has the item, without a session, or a second time in one
 * page load. Only a send that got no answer may go out again.
 */
export async function reportGoal(
  sdk: Pick<HubSdk, 'reportEvent'>,
  init: Pick<InitResult, 'playerId' | 'items'>,
  goal: GoalEvent,
): Promise<string[]> {
  let send: GoalSend | undefined;
  try {
    const rule = Object.prototype.hasOwnProperty.call(GOALS, goal) ? GOALS[goal] : undefined;
    if (!rule || init.items?.includes(rule.itemId)) return [];
    const sends = goalSends.get(sdk) ?? new Map<string, GoalSend>();
    goalSends.set(sdk, sends);
    const id = `${init.playerId}\n${goal}`;
    // A new key per page load: an answer kept from before the hub had the rule would say "nothing" for good.
    send = sends.get(id) ?? { key: `goal:${goal}:${crypto.randomUUID()}`, open: true };
    sends.set(id, send);
    if (!send.open) return [];
    send.open = false;
    return itemIds((await sdk.reportEvent(goal, { ...rule.data }, send.key)).granted_items);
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
  return { catalogVersion: '', defs: new Map(), matureOk: false, items: [], worn: { hub: emptyRow('hub'), game: null }, shown: {} };
}

/** What `equipItem` answers without a hub session. */
export function noSessionEquip(input: EquipInput): EquipResponse {
  return { ok: false, v: 1, ...emptyRow(input.target), reason: 'no_session' };
}

interface InventoryAnswer {
  catalogVersion: string;
  catalog?: ItemDef[];
  matureOk?: unknown;
  items: OwnedItem[];
  worn: Worn;
  shown?: unknown;
  serverTime?: number;
}

export interface InventoryClient {
  get(): Promise<Inventory>;
  equip(input: EquipInput): Promise<EquipResponse>;
  /** Another account may sign in: drop what is known about this one. The catalog is the same for all. */
  forget(): void;
}

/** `inventory.get` and `loadout.equip`. Keeps the catalog, so it is sent once per version. */
export function createInventoryClient(options: { call<T>(id: string, body: object): Promise<T>; now(): number }): InventoryClient {
  let version = '';
  let defs: ReadonlyMap<string, ItemDef> = new Map();
  /** Target to the highest `seq` seen: a change must be newer than the stored one. */
  const seqs = new Map<string, number>();
  /** Hub clock minus this page's clock, so a page with a slow clock does not send an old `seq`. */
  let skew = 0;
  /** Changes go out one after the other: sent together, the older one could arrive last and be refused. */
  let queue: Promise<unknown> = Promise.resolve();

  function note(row: { target: string; seq: number } | null | undefined): void {
    if (row && Number.isSafeInteger(row.seq)) seqs.set(row.target, Math.max(seqs.get(row.target) ?? 0, row.seq));
  }

  async function ask(known: string): Promise<InventoryAnswer> {
    const answer = await options.call<InventoryAnswer>('inventory.get', known ? { v: 1, catalogVersion: known } : { v: 1 });
    if (typeof answer.serverTime === 'number') skew = answer.serverTime - options.now();
    if (Array.isArray(answer.catalog)) {
      version = answer.catalogVersion;
      defs = new Map(answer.catalog.map((def) => [def.id, def]));
    }
    return answer;
  }

  return {
    async get() {
      let answer = await ask(version);
      // The hub left the catalog out for a version this page does not hold: ask for all of it.
      if (answer.catalogVersion !== version) answer = await ask('');
      note(answer.worn.hub);
      note(answer.worn.game);
      for (const row of answer.worn.games ?? []) note(row);
      return { catalogVersion: version, defs, matureOk: answer.matureOk === true, items: answer.items, worn: answer.worn, shown: readLook(answer.shown) };
    },

    equip({ target, slot, itemId }) {
      const sent = queue.then(async () => {
        const seq = Math.max((seqs.get(target) ?? 0) + 1, Math.floor(options.now() + skew));
        const answer = await options.call<EquipResponse>('loadout.equip', { v: 1, target, slot, itemId, seq });
        note(answer);
        return answer;
      });
      queue = sent.catch(() => undefined);
      return sent;
    },

    forget() {
      seqs.clear();
    },
  };
}
