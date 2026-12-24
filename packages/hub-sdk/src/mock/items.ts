import { SERVER_ONLY_GAME } from '../earnRules';
import { GOALS, type EquipResponse, type ItemDef, type ItemTarget, type Look, type OwnedItem, type WornRow } from '../inventory';
import { isGameId, type GameId, type HubGateView, type RelicId } from '../types';
import { requireHub, sessionIsOpen } from './core';
import { CATALOG, CATALOG_VERSION, FROM_RELIC, ITEM_RULES, SLOTS, STARTERS, TARGET_NAMES, type ItemRule } from './items.gen.js';
import { refuse, sized } from './refuse';
import type { MockArea, MockCtx, MockEvent, MockItem, MockOwned, MockStoryBoss } from './types';

/** The hub's catalog with a test's own rows. A row the real hub could not have is a mistake in the test, so it throws. */
export function catalogOf(added: readonly MockItem[] = []): ReadonlyMap<string, ItemDef> {
  const all = new Map<string, ItemDef>(CATALOG.map((def) => [def.id, def]));
  for (const row of added) {
    if (!/^[a-z0-9_]{1,48}$/.test(row.id)) throw new Error(`"${row.id}" is no item id: use a to z, 0 to 9 and _`);
    if (all.has(row.id)) throw new Error(`The hub already has an item "${row.id}"`);
    if (row.status !== undefined && !['live', 'unreleased', 'retired'].includes(row.status)) throw new Error(`"${row.id}": there is no status "${row.status}"`);
    for (const [target, use] of Object.entries(row.uses)) {
      if (!use) continue;
      if (target !== 'hub' && !isGameId(target)) throw new Error(`"${row.id}": there is no game "${target}"`);
      // The plaza's pet has a picker of its own, not a slot of `loadout.equip`.
      const slots = [...(SLOTS[target as ItemTarget] ?? []), ...(target === 'hub' && row.type === 'pet' ? ['pet'] : [])];
      if (use.slot !== null && !slots.includes(use.slot)) throw new Error(`"${row.id}": ${target} has no slot "${use.slot}", only ${slots.join(', ') || 'none'}`);
    }
    all.set(row.id, {
      name: row.id,
      type: 'wearable',
      sourceGame: 'hub',
      howTo: '',
      art: {},
      maxQty: 1,
      accountBound: true,
      mature: false,
      signedInOnly: false,
      status: 'live',
      sort: 100_000 + all.size,
      ...(Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined)) as MockItem),
    });
  }
  return all;
}

/** A page keeps the catalog by its version, so a test's own rows make another version. */
const versionOf = ({ hub }: MockCtx): string => (hub.catalog.size === CATALOG.length ? CATALOG_VERSION : `${CATALOG_VERSION}+${hub.catalog.size - CATALOG.length}`);

const DAY_MS = 86_400_000;
/** Items one account can get in one UTC day from goals that a browser reports. */
const REPORTED_A_DAY = 12;

/** Which plaza item wins when two fit the same slot of a game. */
const PLAZA_ORDER = ['trail', 'outfit', 'held', 'pet'];

/** Story bosses pay 20 Tickets, once a UTC day each. `MockHubOptions.storyBosses` says which one is missing, and adds it. */
const BOSS_TICKETS = 20;
const BOSSES: Partial<Record<GameId, { event: string; ids: readonly string[] }>> = {
  sproto: { event: 'sproto.boss_defeated', ids: ['sahil', 'broccoli', 'agent', 'tinubu'] },
  'sproto-fighter': {
    event: 'fighter.boss_defeated',
    ids: ['sproto3215', 'sproto2616', 'sproto3152', 'rivet', 'sproto865', 'sproto943', 'nick', 'guest07', 'vela', 'vaudream'],
  },
};

/** The bosses a test adds. One that could never pay, or gives an item that is not there, is a mistake in the test. */
export function bossesOf(added: readonly MockStoryBoss[] = [], catalog: ReadonlyMap<string, ItemDef>): readonly MockStoryBoss[] {
  for (const { game, boss, itemId } of added) {
    if (!BOSSES[game]) throw new Error(`"${boss}": ${game} has no story bosses, only ${Object.keys(BOSSES).join(' and ')}`);
    if (itemId !== undefined && !catalog.has(itemId)) throw new Error(`"${boss}": there is no item "${itemId}"`);
  }
  return added;
}

interface PlazaPet {
  pet: string | null;
  seq: number;
  updated_at: string | null;
}

interface ItemsState {
  /** `user\ntarget` to what is worn there. */
  worn: Map<string, WornRow>;
  pets: Map<string, PlazaPet>;
  /** `user\nday` to the items reported goals gave. */
  reported: Map<string, number>;
  /** `user\nday\ngame\nboss` for a boss that has paid. */
  bossesPaid: Set<string>;
}

function state(ctx: MockCtx): ItemsState {
  return ctx.hub.state('items', () => ({ worn: new Map(), pets: new Map(), reported: new Map(), bossesPaid: new Set() }));
}

const today = (ctx: MockCtx): string => `${ctx.player.id}\n${new Date(ctx.now).toISOString().slice(0, 10)}`;

function wornAt(ctx: MockCtx, target: ItemTarget): WornRow {
  return state(ctx).worn.get(`${ctx.player.id}\n${target}`) ?? { target, slots: {}, seq: 0, updatedAt: 0 };
}

/** An account that never chose a plaza pet has the first starter pet. */
function plazaPet(ctx: MockCtx): PlazaPet {
  return state(ctx).pets.get(ctx.player.id) ?? { pet: 'pet_starter', seq: 0, updated_at: null };
}

/** May this answer hold the item? 18+ items wait for the account's yes, except in the game they come from. */
function mayShow(ctx: MockCtx, id: string): boolean {
  return ctx.player.matureOk || ctx.game === SERVER_ONLY_GAME || !ctx.hub.catalog.get(id)?.mature;
}

/** A stored row as an answer may show it. */
function visible(ctx: MockCtx, row: WornRow): WornRow {
  return { ...row, slots: Object.fromEntries(Object.entries(row.slots).filter(([, id]) => id === null || mayShow(ctx, id))) };
}

/** For the plaza's items panel: the row of each game this account changed something in, by game id. */
function gameRows(ctx: MockCtx): WornRow[] {
  const mine = `${ctx.player.id}\n`;
  const rows = [...state(ctx).worn].filter(([key, row]) => key.startsWith(mine) && row.target !== 'hub').map(([, row]) => visible(ctx, row));
  return rows.sort((a, b) => (a.target < b.target ? -1 : 1));
}

/** What this session's target shows: its own choice first, then what is worn in the plaza and fits. */
function shown(ctx: MockCtx): Look {
  const target = ctx.game ?? 'hub';
  const own = wornAt(ctx, target).slots;
  const plaza: Record<string, string | null | undefined> = { ...wornAt(ctx, 'hub').slots, pet: plazaPet(ctx).pet };
  const out: Look = {};
  const show = (slot: string, id: string | null | undefined): void => {
    if (id && ctx.player.items.includes(id) && mayShow(ctx, id)) out[slot] = id;
  };
  for (const slot of SLOTS[target] ?? []) {
    if (slot in own) show(slot, own[slot]);
    else show(slot, PLAZA_ORDER.map((from) => plaza[from]).find((id) => id && ctx.hub.catalog.get(id)?.uses[target]?.slot === slot));
  }
  show('title', plaza.title);
  if (target === 'hub') show('pet', plaza.pet);
  return out;
}

function inventoryGet(ctx: MockCtx, body: Record<string, unknown>): object {
  if (body.v !== 1 || (body.catalogVersion !== undefined && typeof body.catalogVersion !== 'string')) throw refuse('bad_json');
  return {
    ok: true,
    v: 1,
    catalogVersion: versionOf(ctx),
    matureOk: ctx.player.matureOk,
    ...(body.catalogVersion === versionOf(ctx) ? {} : { catalog: [...ctx.hub.catalog.values()], targetNames: TARGET_NAMES }),
    items: ownedItems(ctx.hub.owned(ctx.player.id)).filter(({ id }) => mayShow(ctx, id)),
    worn: {
      hub: visible(ctx, wornAt(ctx, 'hub')),
      ...(ctx.game ? { game: visible(ctx, wornAt(ctx, ctx.game)) } : { game: null, games: gameRows(ctx) }),
    },
    shown: shown(ctx),
    serverTime: ctx.now,
  };
}

/** The checks run in the hub's order: a request that breaks two rules gets the first one's answer. */
function equip(ctx: MockCtx, body: Record<string, unknown>): EquipResponse {
  const { target, slot, itemId, seq } = body;
  if (body.v !== 1 || typeof target !== 'string' || typeof slot !== 'string' || !slot) throw refuse('bad_json');
  if (itemId !== null && (typeof itemId !== 'string' || !itemId)) throw refuse('bad_json');
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq <= 0 || seq > ctx.now + DAY_MS) throw refuse('bad_json');
  if (target !== 'hub' && !isGameId(target)) throw refuse('bad_target');
  if (ctx.scope === 'game' && target === 'hub') throw refuse('not_hub_session');
  if (ctx.scope === 'game' && target !== ctx.game) throw refuse('wrong_game');

  const stored = wornAt(ctx, target);
  const yes = (row: WornRow): EquipResponse => ({ ok: true, v: 1, ...visible(ctx, row) });
  const no = (reason: EquipResponse['reason']): EquipResponse => ({ ok: false, v: 1, ...visible(ctx, stored), reason });
  if (!SLOTS[target]?.includes(slot)) return no('bad_slot');
  if (itemId !== null && ctx.hub.catalog.get(itemId)?.uses[target]?.slot !== slot) return no('bad_slot');
  if (ctx.session && !sessionIsOpen(ctx.session, ctx.now)) throw refuse('session_closed');
  const same = slot in stored.slots && stored.slots[slot] === itemId;
  if (seq < stored.seq || (seq === stored.seq && !same)) return no('stale_seq');
  if (seq === stored.seq) return yes(stored);
  if (itemId !== null && !ctx.player.items.includes(itemId)) return no('not_owned');
  const next: WornRow = { target, slots: { ...stored.slots, [slot]: itemId }, seq, updatedAt: ctx.now };
  state(ctx).worn.set(`${ctx.player.id}\n${target}`, next);
  return yes(next);
}

/** The pets of `profile.get`. Never filtered: players own and see them today (items-rewards.md §2.5). */
export function pets(ctx: MockCtx): { owned: string[]; active: string | null } {
  const owned = ctx.player.items.filter((id) => ctx.hub.catalog.get(id)?.type === 'pet').sort();
  const { pet } = plazaPet(ctx);
  return { owned, active: pet !== null && owned.includes(pet) ? pet : null };
}

/** The plaza's pet picker, which the hub had before 0.17.0. */
export function setHubPet(ctx: MockCtx, body: Record<string, unknown>): object {
  requireHub(ctx);
  sized(body);
  const { pet, seq } = body;
  if ((body.v !== undefined && body.v !== 1) || (pet !== null && (typeof pet !== 'string' || !pet))) throw refuse('bad_json');
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq <= 0) throw refuse('bad_json');
  const stored = plazaPet(ctx);
  const answer = (row: PlazaPet, reason?: string): object => ({
    ok: !reason,
    v: 1,
    slots: { pet: row.pet },
    seq: row.seq,
    updated_at: row.updated_at,
    ...(reason ? { reason } : {}),
  });
  if (pet !== null && (ctx.hub.catalog.get(pet)?.type !== 'pet' || !ctx.player.items.includes(pet))) return answer(stored, 'not_owned');
  if (seq === stored.seq && pet === stored.pet) return answer(stored);
  if (seq <= stored.seq) return answer(stored, 'stale_seq');
  const next: PlazaPet = { pet, seq, updated_at: new Date(ctx.now).toISOString() };
  state(ctx).pets.set(ctx.player.id, next);
  return answer(next);
}

/** The rules of the bosses that the test named itself. */
function addedRules(ctx: MockCtx): ItemRule[] {
  return ctx.hub.storyBosses.flatMap(({ game, boss, itemId }) => {
    const event = BOSSES[game]?.event;
    return event && itemId ? [{ game, event, match: { boss }, itemId, trust: 'reported' as const }] : [];
  });
}

/** The items a rule gives for this event. What the browser sent only picks the rule: the item comes from the rule. */
function grant(ctx: MockCtx, event: MockEvent): string[] {
  const { reported } = state(ctx);
  const verified = event.trust === 'verified';
  const isNewGoal = Object.prototype.hasOwnProperty.call(GOALS, event.eventId);
  if (isNewGoal && !ctx.hub.has('rewards.v1')) return [];
  const granted: string[] = [];
  for (const rule of [...ITEM_RULES, ...addedRules(ctx)]) {
    if (rule.game !== ctx.game || rule.event !== event.eventId || rule.held) continue;
    if (rule.trust === 'verified' && !verified) continue;
    if (!Object.entries(rule.match).every(([field, value]) => event.data[field] === value)) continue;
    if (ctx.player.items.includes(rule.itemId) || !(rule.requires ?? []).every((id) => ctx.player.items.includes(id))) continue;
    if (!verified) {
      const used = reported.get(today(ctx)) ?? 0;
      if (used >= REPORTED_A_DAY) continue;
      reported.set(today(ctx), used + 1);
    }
    ctx.player.give(rule.itemId);
    granted.push(rule.itemId);
  }
  return granted.sort();
}

/** The row of `bossesPaid` for this win, or null when it is no story boss. */
function bossRow(ctx: MockCtx, { eventId, data }: MockEvent): string | null {
  const rule = ctx.game ? BOSSES[ctx.game] : undefined;
  if (rule?.event !== eventId || typeof data.boss !== 'string') return null;
  if (!rule.ids.includes(data.boss) && !ctx.hub.storyBosses.some(({ game, boss }) => game === ctx.game && boss === data.boss)) return null;
  return `${today(ctx)}\n${ctx.game}\n${data.boss}`;
}

/** The Tickets of this win: 0 when the boss has paid today, null when it is no story boss. */
export function bossTickets(ctx: MockCtx, event: MockEvent): number | null {
  const row = bossRow(ctx, event);
  if (!row) return null;
  return state(ctx).bossesPaid.has(row) ? 0 : BOSS_TICKETS;
}

export function bossPaid(ctx: MockCtx, event: MockEvent): void {
  const row = bossRow(ctx, event);
  if (row) state(ctx).bossesPaid.add(row);
}

/** The catalog, what an account owns, goals and what is worn. */
export const itemsArea: MockArea = {
  name: 'items',
  rpcs: { 'items.v1': { 'inventory.get': inventoryGet, 'loadout.equip': equip } },
  profile: (ctx) => (ctx.hub.has('items.v1') ? { worn: shown(ctx) } : {}),
  onEvent: grant,
};

/** Everything this account owns, each id once: Relics, what they stand for, starters and granted items. */
export function ownedItems(owned: MockOwned): OwnedItem[] {
  const all = new Map<string, OwnedItem>();
  // The first way an account has an item is the one that is told.
  const add = (row: OwnedItem): void => {
    if (!all.has(row.id)) all.set(row.id, row);
  };
  for (const [id, at] of owned.relics) add({ id, qty: 1, acquiredAt: at, from: 'relic' });
  for (const [id, { qty, at, from }] of owned.items) add({ id, qty, acquiredAt: at, from });
  for (const [relic, at] of [...owned.relics].sort((a, b) => a[1] - b[1])) {
    for (const id of FROM_RELIC[relic as RelicId] ?? []) add({ id, qty: 1, acquiredAt: at, from: 'derived' });
  }
  for (const id of STARTERS) add({ id, qty: 1, acquiredAt: null, from: 'starter' });
  return [...all.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
}

const GATES: readonly { gateId: string; actionType: string; target: string; needs: readonly string[]; hints: readonly string[] }[] = [
  {
    gateId: 'hub_arcade_vcoin_game',
    actionType: 'session',
    target: 'vcoin',
    needs: ['hub_v_coin'],
    hints: [
      "The screen's dark. The coin slot isn't the usual shape.",
      'INSERT V. ...Whatever that means.',
      "It hums like it's waiting for someone in particular.",
      'Regular coins just bounce back out.',
      'Someone scratched a tiny letter next to the slot. Just one.',
    ],
  },
  {
    gateId: 'hub_hatchery',
    actionType: 'portal',
    target: 'hatchery',
    needs: ['arc_the_remote', 'duel_time_spirit_potion', 'pb_space_goggles', 'hub_v_coin', 'hub_life_medal', 'quantum_cell'],
    hints: [
      "Something about this door wants proof you've been everywhere.",
      "Warm, like an egg nobody's ready to hatch yet.",
      "You've stood in this place before. In a ring, in a cabinet, in a coin queue. Never like this.",
      'Scratches on the shell-shaped door. Souvenirs from every world, it seems to say. Bring them home.',
      "Not yet. Eggs don't hatch because you knock.",
      "It doesn't want money. It wants the things you only get by finishing.",
    ],
  },
  {
    gateId: 'hub_quantum_door',
    actionType: 'zone',
    target: 'quantum_door',
    needs: ['quantum_cell'],
    hints: [
      'No handle. No keyhole. Just a slot shaped like a heartbeat.',
      "Something hums on the other side. It wants what you don't have yet.",
      "It's listening for a song. You're not humming it.",
      'Whatever opens this was broken up and scattered a long way from here.',
      'Put your ear to it. Somewhere, very far off, a dog barks.',
    ],
  },
];

/** The hub's locked doors. For a guest every one stays locked. */
export function gates(owned: MockOwned, guest = false): HubGateView[] {
  const have = new Set(ownedItems(owned).map(({ id }) => id));
  return GATES.map(({ gateId, actionType, target, needs, hints }) => ({
    gateId,
    unlocked: !guest && needs.every((id) => have.has(id)),
    actionType,
    target,
    lockedHintPool: `${hints.join('\n')}\n`,
  }));
}
