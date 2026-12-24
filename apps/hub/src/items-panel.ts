/**
 * The shared inventory in the menu's Items tab: what the account owns, what it wears in the plaza and
 * in each game, and what can still be earned (docs/contracts/items-rewards.md).
 *
 * `createItemsStore` keeps the account's copy and talks to the hub. `createItemsPanel` draws it.
 * Every item name and item text comes from the hub's catalog.
 */
import { HubSdkError, type EquipInput, type EquipResponse, type Inventory, type ItemDef, type ItemTarget, type ItemType, type OwnedItem, type WornRow } from '@metaverse/hub-sdk';

/** What `createInventoryClient` of the SDK returns. */
export interface ItemsClient {
  get(): Promise<Inventory>;
  equip(input: EquipInput): Promise<EquipResponse>;
  forget(): void;
}

/** What a call needs of the plaza's session. A recovery code changes the player of the same object. */
export interface ItemsSession {
  readonly userId: string;
  readonly client: { rpc<T>(id: string, body: object, options: { token: string }): Promise<T> };
}

/** The items client's way to the hub. A call that waited for the token does not go out for the next player. */
export function createItemsCall<S extends ItemsSession>(session: () => Promise<S> | null, token: (session: S) => Promise<string>) {
  return async <T>(id: string, body: object): Promise<T> => {
    const opened = session();
    if (!opened) throw new Error('no hub session');
    const now = await opened;
    const { userId } = now;
    const pass = await token(now);
    if (now.userId !== userId) throw new HubSdkError('no_session', 'Another player is signed in');
    return now.client.rpc<T>(id, body, { token: pass });
  };
}

export interface ItemsAccess {
  /** This hub has the shared inventory (`items.v1`). */
  supported: boolean;
  /** The hub says this is a guest. An older hub does not say. */
  guest: boolean;
}

export const NO_ITEMS: ItemsAccess = { supported: false, guest: false };

/** Reads it from `profile.get`. A hub that does not send its features has none. */
export function readItemsAccess(profile: object): ItemsAccess {
  const { features, account } = profile as { features?: unknown; account?: { guest?: unknown } | null };
  return { supported: Array.isArray(features) && features.includes('items.v1'), guest: account?.guest === true };
}

// ---------- The account's copy

/** Opening the tab again this soon shows the copy it has. The hub allows 30 reads a minute. */
const REOPEN_MS = 5_000;
/** The least time between two reads that only look for a title's name. */
const NAMES_MS = 60_000;

export interface ItemsNotice { target: ItemTarget; slot: string; text: string }

export interface ItemsStore {
  readonly access: ItemsAccess;
  /** The last good answer, or null before the first one. */
  readonly inventory: Inventory | null;
  readonly loading: boolean;
  /** Why the last read failed, or ''. */
  readonly problem: string;
  /** The changes that were not saved, and why: one for each slot. */
  readonly notices: readonly ItemsNotice[];
  /** Another account: nothing of the old one stays. */
  reset(access: ItemsAccess): void;
  /** The Items tab was opened: read the inventory, unless the copy is new. */
  open(): void;
  /** Drops what was on screen when the tab was left. The rest is still there at the next `open`. */
  close(seen: (notice: ItemsNotice) => boolean): void;
  retry(): void;
  /** Wear an item, or null to take off what is there. The last tap on a slot wins. */
  equip(input: EquipInput): void;
  /** What is stored for a target. Null: nothing was changed there. Undefined: this hub does not say. */
  row(target: ItemTarget): WornRow | null | undefined;
  /** The choice on its way to the hub for this slot, or undefined. */
  saving(target: ItemTarget, slot: string): string | null | undefined;
  /** May this account see the item? */
  shows(def: ItemDef): boolean;
  /** The name of a title another player wears, or null when it is not known (yet). */
  titleName(itemId: string): string | null;
  onChange(changed: () => void): void;
}

const slotKey = (target: string, slot: string): string => `${target}\n${slot}`;

const codeOf = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : '';
};

/** The hub refuses this visit's login. Nakama itself says so with a bare 401. */
const sessionIsOver = (error: unknown): boolean =>
  ['unauthorized', 'session_ended', 'session_closed'].includes(codeOf(error)) || (error as { status?: unknown } | null)?.status === 401;

function readProblem(error: unknown): string {
  const code = codeOf(error);
  if (code === 'rate_limited') return 'That was too many tries. Wait a minute.';
  if (code === 'inventory_unavailable') return 'The hub cannot read your items right now.';
  if (sessionIsOver(error)) return 'The hub no longer knows this visit. Load the page again.';
  return 'The hub did not answer.';
}

const REFUSED: Record<NonNullable<EquipResponse['reason']>, string> = {
  not_owned: 'That item is not on this account, so nothing changed.',
  bad_slot: 'That item cannot be worn there, so nothing changed.',
  stale_seq: 'This was changed on another screen. Here is what is saved now.',
  no_session: 'You are not connected to the hub, so nothing changed.',
};

function equipProblem(error: unknown): { text: string; unsure: boolean } {
  const code = codeOf(error);
  if (code === 'rate_limited') return { text: 'That was too many changes at once, so this one was not saved. Wait a minute.', unsure: false };
  if (sessionIsOver(error)) return { text: 'The hub no longer knows this visit, so nothing changed. Load the page again.', unsure: false };
  return { text: 'The hub did not answer, so this change may not be saved.', unsure: true };
}

export function createItemsStore(client: ItemsClient, now: () => number = Date.now): ItemsStore {
  let access = NO_ITEMS;
  let inventory: Inventory | null = null;
  let rows = new Map<ItemTarget, WornRow>();
  let problem = '';
  let notices: ItemsNotice[] = [];
  /** What was said about a slot goes when it is tapped again, and with each newer answer. */
  const unsay = ({ target, slot }: EquipInput) => { notices = notices.filter((one) => one.target !== target || one.slot !== slot); };
  /** Titles the last catalog did not have. */
  const asked = new Set<string>();
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) listener();
  };

  /** Counts accounts: an answer for an earlier one is dropped. */
  let account = 0;
  /** Reads started, and the newest one that has been applied. */
  let started = 0;
  let applied = 0;
  let settled = 0;
  let readAt = -Infinity;
  /** Counts stored rows, to know which came in while a read was on its way. */
  let stores = 0;
  let storedAt = new Map<ItemTarget, number>();

  function keep(row: WornRow): void {
    // A read has already brought what another screen stored after this.
    if (row.seq < (rows.get(row.target)?.seq ?? 0)) return;
    rows.set(row.target, { target: row.target, slots: row.slots, seq: row.seq, updatedAt: row.updatedAt });
    storedAt.set(row.target, (stores += 1));
  }

  function take(answer: Inventory, storesBefore: number): void {
    const next = new Map([answer.worn.hub, ...(answer.worn.games ?? [])].map((row) => [row.target, row]));
    for (const [target, row] of rows) {
      // A change that was stored while this read was on its way may be missing from it.
      const newer = (storedAt.get(target) ?? 0) > storesBefore && row.seq >= (next.get(target)?.seq ?? 0);
      const untold = !answer.worn.games && target !== 'hub';
      if (newer || untold) next.set(target, row);
    }
    rows = next;
    inventory = answer;
  }

  function read(): void {
    const mine = account;
    const turn = (started += 1);
    const storesBefore = stores;
    readAt = now();
    changed();
    client.get().then(
      (answer) => {
        // Another account, or a newer read was faster.
        if (mine !== account || turn < applied) return;
        applied = turn;
        settled = Math.max(settled, turn);
        take(answer, storesBefore);
        problem = '';
        changed();
      },
      (error: unknown) => {
        if (mine !== account || turn < settled) return;
        settled = turn;
        problem = readProblem(error);
        asked.clear();
        changed();
      },
    );
  }

  // Changes go out one at a time, so the last answer is what the hub has stored.
  let wanted = new Map<string, EquipInput>();
  let sending = false;

  async function send(): Promise<void> {
    if (sending) return;
    sending = true;
    const mine = account;
    for (let next = wanted.entries().next(); !next.done; next = wanted.entries().next()) {
      const [key, input] = next.value;
      let readAgain = false;
      try {
        const answer = await client.equip(input);
        if (mine !== account) return;
        keep(answer);
        unsay(input);
        if (!answer.ok) {
          notices.push({ target: input.target, slot: input.slot, text: REFUSED[answer.reason ?? 'bad_slot'] ?? REFUSED.bad_slot });
          readAgain = answer.reason === 'not_owned';
        }
        // A newer tap on this slot stays, and goes out next.
        if (wanted.get(key) === input) wanted.delete(key);
      } catch (error) {
        if (mine !== account) return;
        const { text, unsure } = equipProblem(error);
        // The other taps that waited would fail the same way. None of them is dropped without a word.
        for (const one of wanted.values()) {
          unsay(one);
          notices.push({ target: one.target, slot: one.slot, text });
        }
        readAgain = unsure;
        wanted.clear();
      }
      if (readAgain) read();
      else changed();
    }
    sending = false;
  }

  const shows = (def: ItemDef): boolean => !def.mature || inventory?.matureOk === true;

  return {
    get access() { return access; },
    get inventory() { return inventory; },
    get loading() { return settled < started; },
    get problem() { return problem; },
    get notices() { return notices; },
    reset(next) {
      account += 1;
      access = next;
      inventory = null;
      rows = new Map();
      storedAt = new Map();
      wanted = new Map();
      sending = false;
      settled = started;
      readAt = -Infinity;
      problem = '';
      notices = [];
      asked.clear();
      client.forget();
      changed();
    },
    open() {
      if (access.supported && now() - readAt >= REOPEN_MS) read();
    },
    close(seen) {
      notices = notices.filter((one) => !seen(one));
    },
    retry() {
      if (access.supported && settled === started) read();
    },
    equip(input) {
      if (!inventory) return;
      unsay(input);
      wanted.set(slotKey(input.target, input.slot), input);
      changed();
      void send();
    },
    row: (target) => rows.get(target) ?? (inventory?.worn.games ? null : undefined),
    saving: (target, slot) => wanted.get(slotKey(target, slot))?.itemId,
    shows,
    titleName(itemId) {
      const def = inventory?.defs.get(itemId);
      if (def) return shows(def) && def.status !== 'unreleased' ? def.name : null;
      if (access.supported && !asked.has(itemId) && now() - readAt >= NAMES_MS) {
        asked.add(itemId);
        read();
      }
      return null;
    },
    onChange(listener) {
      listeners.add(listener);
    },
  };
}

// ---------- What the panel says

/** Labels of the slots in the contract, in the order they are shown. */
const SLOT_LABELS: Readonly<Record<string, string>> = {
  pet: 'Pet',
  title: 'Title',
  outfit: 'Outfit',
  trail: 'Trail',
  held: 'In your hand',
  feet: 'Feet',
  raft: 'Raft',
  staff_look: 'Staff',
  bolt: 'Bolts',
  nameplate: 'Nameplate',
  vehicle: 'Vehicle',
  weapon: 'Weapon',
  passenger: 'Passenger',
  decal: 'Decal',
};
const SLOT_ORDER = Object.keys(SLOT_LABELS);
/** The plaza has art for these. The other choices are saved, and wait for theirs. */
const DRAWN_IN_PLAZA = ['pet', 'title'];
/** Which plaza item a game takes when two fit the same slot. */
const PLAZA_ORDER = ['trail', 'outfit', 'held', 'pet'] as const;

interface Card { id: string; type: ItemType; icon: string; name: string; lines: string[]; owned: boolean }

interface SlotView {
  slot: string;
  label: string;
  /** Items that fit, by catalog order. Empty for a slot that only shows what the plaza gives. */
  choices: { id: string; name: string }[];
  /** The item that shows, null for none, undefined when this hub does not say. */
  worn: string | null | undefined;
  status: string;
  saving: boolean;
}

interface TargetView { id: ItemTarget; label: string; note: string; slots: SlotView[] }

export interface PanelView { targets: TargetView[]; owned: Card[]; earn: Card[] }

export interface PanelGames {
  /** The games on offer, in menu order. */
  list: readonly { id: ItemTarget; label: string }[];
  /** The name of any game, retired ones too. */
  nameOf(id: string): string | undefined;
}

export interface PlazaPet {
  active(): string | null;
  /** Follows the avatar and is saved by the Pets page's own call. Null: no pet. */
  set(id: string | null): void;
  /** Pets the plaza has a model for. */
  deployable: readonly string[];
}

/** Everything the panel draws, as plain data. An 18+ item is in none of it without the account's yes. */
export function describeItems(store: ItemsStore, pet: PlazaPet, games: PanelGames): PanelView | null {
  const { inventory } = store;
  if (!inventory) return null;
  const bySort = (a: ItemDef, b: ItemDef) => a.sort - b.sort;
  const defs = [...inventory.defs.values()].sort(bySort);
  const shown = defs.filter(store.shows);
  const held = new Map(inventory.items.filter((item) => item.qty > 0).map((item) => [item.id, item]));
  const secrets = defs.filter((def) => !store.shows(def) || (def.status === 'unreleased' && !held.has(def.id))).map((def) => def.name);
  // The text of another item can name one that is kept back: "Comes with the …".
  const tells = (text: string): boolean => secrets.some((name) => text.includes(name));
  const owned = shown.filter((def) => held.has(def.id));
  const mine = new Map(owned.map((def) => [def.id, def]));

  const targets: TargetView[] = [];
  for (const { id, label } of [{ id: 'hub' as ItemTarget, label: 'Plaza' }, ...games.list]) {
    const view = describeTarget(store, pet, id, owned, mine);
    if (view) targets.push({ id, label, ...view });
  }

  const place = (source: string): string => (source === 'hub' ? 'the plaza' : games.nameOf(source) ?? 'a game');
  const from = (def: ItemDef, how: OwnedItem['from']): string => {
    if (how === 'relic') return `Relic from ${place(def.sourceGame)}`;
    if (how === 'store') return 'Bought in the plaza';
    if (how === 'meta') return 'From the plaza';
    if (how === 'derived' || how === 'starter') return tells(def.howTo) ? 'Comes with a Relic you own.' : def.howTo;
    return `Earned in ${place(def.sourceGame)}`;
  };
  const card = (def: ItemDef, lines: string[], has: boolean): Card => {
    const { qty } = held.get(def.id) ?? { qty: 0 };
    return { id: def.id, type: def.type, icon: def.art.icon ?? '', name: qty > 1 ? `${def.name} ×${qty}` : def.name, lines: lines.filter(Boolean), owned: has };
  };
  return {
    targets,
    owned: owned.map((def) => {
      const uses = targets.filter(({ id }) => def.uses[id]?.slot).map(({ label }) => label);
      return card(def, [from(def, held.get(def.id)!.from), ...(uses.length ? [`Use it in: ${uses.join(', ')}`] : [])], true);
    }),
    // What this player can really get: nothing from a retired game, and for a guest nothing that needs an account.
    earn: shown.filter((def) => def.status === 'live' && !mine.has(def.id) && !tells(def.howTo) && !(store.access.guest && def.signedInOnly)).map((def) => card(def, [def.howTo], false)),
  };
}

function describeTarget(
  store: ItemsStore,
  pet: PlazaPet,
  target: ItemTarget,
  owned: readonly ItemDef[],
  mine: ReadonlyMap<string, ItemDef>,
): Pick<TargetView, 'note' | 'slots'> | null {
  const plaza = target === 'hub';
  const row = store.row(target);
  const hub = store.row('hub')?.slots ?? {};
  const inPlaza = (slot: string): string | null | undefined => (slot === 'pet' ? pet.active() : hub[slot]);

  /** The item, when this account has it, may see it, and it fits here. */
  const fits = (id: string | null | undefined, slot: string): ItemDef | undefined => {
    const def = id ? mine.get(id) : undefined;
    return def?.uses[target]?.slot === slot ? def : undefined;
  };
  const say = (def: ItemDef, lead = ''): string => `${lead}${def.name}. ${def.uses[target]?.text ?? ''}`.trim();

  const slots: SlotView[] = [];
  const found = new Set(owned.map((def) => def.uses[target]?.slot).filter((slot): slot is string => typeof slot === 'string'));
  if (plaza) found.add('pet');
  const order = (slot: string): number => (SLOT_ORDER.indexOf(slot) + 1 || SLOT_ORDER.length + 1);
  for (const slot of [...found].sort((a, b) => order(a) - order(b))) {
    const isPlazaPet = plaza && slot === 'pet';
    const choices = owned.filter((def) => fits(def.id, slot) && (!isPlazaPet || pet.deployable.includes(def.id)));
    const base = { slot, label: SLOT_LABELS[slot] ?? 'Other', choices: choices.map(({ id, name }) => ({ id, name })), saving: false };
    if (isPlazaPet) {
      const id = pet.active();
      const def = fits(id, slot);
      const status = def ? say(def) : id ? 'Your pet is chosen on the Pets page.' : 'No pet follows you.';
      slots.push({ ...base, worn: def?.id ?? (id ? undefined : null), status });
      continue;
    }
    const saving = store.saving(target, slot);
    if (saving !== undefined) {
      slots.push({ ...base, worn: saving, status: 'Saving…', saving: true });
    } else if (row === undefined) {
      slots.push({ ...base, worn: undefined, status: 'This hub does not say what you chose here before.' });
    } else if (row && row.slots[slot] !== undefined) {
      const id = row.slots[slot];
      const def = fits(id, slot);
      const worn = def && plaza && !DRAWN_IN_PLAZA.includes(slot)
        ? `${def.name}. Saved, but the plaza cannot draw it yet.`
        : def && say(def, plaza ? '' : 'Chosen here: ');
      const status = worn ?? (id === null ? 'Nothing, as you chose.' : 'Nothing.');
      slots.push({ ...base, worn: def?.id ?? null, status });
    } else {
      // The first plaza item that fits wins, also when this account may no longer show it.
      const first = plaza ? undefined : PLAZA_ORDER.map(inPlaza).find((id) => id && store.inventory?.defs.get(id)?.uses[target]?.slot === slot);
      const def = fits(first, slot);
      slots.push({ ...base, worn: def?.id ?? null, status: def ? say(def, 'From your plaza look: ') : 'Nothing.' });
    }
  }
  if (!slots.length) return null;
  if (plaza) return { slots, note: 'What you wear here also shows in every game that has a use for it.' };

  const title = mine.get(hub.title ?? '');
  if (title && !found.has('title')) {
    slots.push({ slot: 'title', label: SLOT_LABELS.title!, choices: [], worn: title.id, status: `From your plaza look: ${title.name}.`, saving: false });
  }
  return { slots, note: 'Your plaza look shows here until you change a slot. A change counts for this game only.' };
}

// ---------- The panel

/** Cards shown at first, and added by each press on "Show more". */
const CARDS = 6;

export type ItemIcon = 'gem' | 'paw' | 'helmet' | 'star' | 'palette';
/** Drawn when an item has no icon of its own. A title gets letters. */
const TYPE_ICONS: Partial<Record<ItemType, ItemIcon>> = { relic: 'gem', pet: 'paw', wearable: 'helmet', trophy: 'star', effect: 'palette' };

export interface ItemsPanelOptions {
  store: ItemsStore;
  pet: PlazaPet;
  games: PanelGames;
  /** The menu's pixel icons. */
  icon(name: ItemIcon): HTMLElement;
  /** Address of a file under the plaza's public folder. */
  asset(path: string): string;
}

export interface ItemsPanel {
  readonly element: HTMLElement;
  /** The Items tab came on screen, or left it. */
  setVisible(visible: boolean): void;
  /** The pet that follows the avatar has changed. */
  petChanged(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function button(className: string, text: string, key: string, press: () => void): HTMLButtonElement {
  const node = el('button', className, text);
  node.type = 'button';
  node.dataset.key = key;
  node.addEventListener('click', press);
  return node;
}

function noticeLine(): HTMLElement {
  const line = el('p', 'menu-note small items-notice');
  line.setAttribute('role', 'status');
  line.hidden = true;
  return line;
}

export function createItemsPanel(options: ItemsPanelOptions): ItemsPanel {
  const { store, pet, games } = options;
  const element = el('div', 'items-panel');
  element.hidden = true;

  const status = el('p', 'menu-note items-status');
  status.setAttribute('role', 'status');
  const retry = button('menu-reset items-retry', 'Try again', 'retry', () => store.retry());
  /** A refusal for a slot that is no longer there. The others stand in their own slot. */
  const notice = noticeLine();
  const wear = el('div', 'items-wear');
  const owned = el('div', 'items-owned');
  const earn = el('div', 'items-earn');
  element.append(status, retry, notice, wear, owned, earn);

  let visible = false;
  let target: ItemTarget = 'hub';
  let more = { owned: CARDS, earn: CARDS };
  let account = store.access;

  /**
   * A part is built again only when `shape` differs. Everything else changes in place, so a second
   * quick tap still finds the button it started on.
   */
  const shapes = new Map<HTMLElement, string>();
  function build(host: HTMLElement, shape: unknown, make: () => HTMLElement[]): void {
    const next = JSON.stringify(shape);
    if (shapes.get(host) === next) return;
    shapes.set(host, next);
    const active = document.activeElement as HTMLElement | null;
    const key = active && host.contains(active) ? active.dataset.key : undefined;
    host.replaceChildren(...make());
    if (!key) return;
    const buttons = Array.from(host.querySelectorAll('button'));
    (buttons.find((node) => node.dataset.key === key) ?? buttons[0])?.focus({ preventScroll: true });
  }

  // ---------- Wear
  let targetChips: { id: ItemTarget; node: HTMLElement }[] = [];
  let slotRows: { slot: string; status: HTMLElement; notice: HTMLElement; row: HTMLElement; chips: { id: string | null; node: HTMLElement }[] }[] = [];

  const say = (line: HTMLElement, text: string): void => {
    line.textContent = text;
    line.hidden = !text;
  };
  const press = (node: HTMLElement, on: boolean): void => {
    node.classList.toggle('on', on);
    node.setAttribute('aria-pressed', String(on));
  };

  function choose(slot: SlotView, itemId: string | null): void {
    if (target === 'hub' && slot.slot === 'pet') pet.set(itemId);
    else {
      const saving = store.saving(target, slot.slot);
      const stored = store.row(target)?.slots[slot.slot];
      // Already on its way, or stored. A look that comes from the plaza can still be chosen here.
      if ((saving !== undefined ? saving : stored) !== itemId) store.equip({ target, slot: slot.slot, itemId });
    }
  }

  function buildWear(view: PanelView, current: TargetView): HTMLElement[] {
    targetChips = view.targets.map(({ id, label }) => ({
      id,
      node: button('chip', label, `target:${id}`, () => {
        target = id;
        paint();
      }),
    }));
    const tabs = el('div', 'chip-row items-targets');
    tabs.setAttribute('role', 'group');
    tabs.setAttribute('aria-label', 'Where to wear it');
    tabs.append(...targetChips.map(({ node }) => node));

    slotRows = current.slots.map((slot) => {
      const row = el('div', 'menu-field items-slot');
      row.setAttribute('role', 'group');
      row.setAttribute('aria-label', slot.label);
      const line = el('p', 'menu-note small');
      const refused = noticeLine();
      const chips = slot.choices.length
        ? [{ id: null, name: 'Nothing' }, ...slot.choices].map(({ id, name }) => ({
            id,
            node: button('chip', name, `wear:${current.id}:${slot.slot}:${id ?? ''}`, () => choose(slot, id)),
          }))
        : [];
      row.append(el('span', 'menu-label', slot.label), line, refused);
      if (chips.length) {
        const choices = el('div', 'chip-row');
        choices.append(...chips.map(({ node }) => node));
        row.append(choices);
      }
      return { slot: slot.slot, status: line, notice: refused, row, chips };
    });
    return [el('h3', 'menu-h', 'Wear'), tabs, el('p', 'menu-note small', current.note), ...slotRows.map(({ row }) => row)];
  }

  function paintWear(view: PanelView): void {
    const current = view.targets.find(({ id }) => id === target) ?? view.targets[0];
    if (!current) {
      build(wear, null, () => []);
      return;
    }
    target = current.id;
    const shape = [view.targets.map(({ id, label }) => [id, label]), current.id, current.note, current.slots.map(({ label, choices }) => [label, choices])];
    build(wear, shape, () => buildWear(view, current));
    for (const { id, node } of targetChips) press(node, id === current.id);
    current.slots.forEach((slot, i) => {
      const row = slotRows[i]!;
      row.status.textContent = slot.status;
      row.row.setAttribute('aria-busy', String(slot.saving));
      say(row.notice, store.notices.find((one) => one.target === current.id && one.slot === slot.slot)?.text ?? '');
      for (const { id, node } of row.chips) press(node, id === slot.worn);
    });
  }

  // ---------- Cards
  function picture(card: Card): HTMLElement {
    const box = el('span', 'pet-icon');
    const drawn = (): HTMLElement => {
      const icon = TYPE_ICONS[card.type];
      return icon ? options.icon(icon) : el('span', 'items-letters', 'Aa');
    };
    // Only a file of the plaza itself: `//host` and `/\host` would leave the site.
    if (!/^(\/[\w.-]+)+$/.test(card.icon)) {
      box.append(drawn());
      return box;
    }
    const img = el('img', 'px-icon');
    img.alt = '';
    img.loading = 'lazy';
    img.draggable = false;
    img.addEventListener('error', () => box.replaceChildren(drawn()));
    img.src = options.asset(card.icon.slice(1));
    box.append(img);
    return box;
  }

  function paintCards(part: 'owned' | 'earn', host: HTMLElement, heading: string, cards: readonly Card[], empty: string): void {
    const count = more[part];
    build(host, [cards, count], () => {
      const list = el('ul', 'menu-grid pets');
      const items = cards.slice(0, count).map((card) => {
        const item = el('li', `pet-card${card.owned ? ' owned' : ''}`);
        item.dataset.item = card.id;
        const text = el('div', 'pet-text');
        text.append(el('strong', '', card.name), ...card.lines.map((line) => el('span', 'pet-from', line)));
        item.append(picture(card), text);
        return item;
      });
      list.append(...items);
      const nodes: HTMLElement[] = [el('h3', 'menu-h', `${heading} (${cards.length})`), cards.length ? list : el('p', 'menu-note', empty)];
      if (cards.length > CARDS) {
        const left = cards.length - count;
        nodes.push(button('menu-reset items-more', left > 0 ? `Show ${Math.min(CARDS, left)} more` : 'Show fewer', `more:${part}`, () => {
          more[part] = left > 0 ? count + CARDS : CARDS;
          paint();
          // The new cards come in at the top, so a controller goes through the whole list by pressing on.
          (left > 0 ? host.querySelectorAll('.pet-card')[count] : host)?.scrollIntoView({ block: 'start' });
        }));
      }
      return nodes;
    });
  }

  /** Is the slot of this message anywhere on the page? Then the message stands there, and else at the top. */
  const hasPlace = (view: PanelView | null, one: ItemsNotice): boolean =>
    view?.targets.some(({ id, slots }) => id === one.target && slots.some(({ slot }) => slot === one.slot)) === true;

  function paint(): void {
    if (account !== store.access) {
      account = store.access;
      target = 'hub';
      more = { owned: CARDS, earn: CARDS };
      for (const host of [wear, owned, earn]) build(host, null, () => []);
      if (visible) store.open();
    }
    element.hidden = !store.access.supported;
    if (element.hidden || !visible) return;

    const { problem, loading } = store;
    const view = describeItems(store, pet, games);
    const leaving = document.activeElement === retry && !problem;
    if (problem) say(status, loading ? 'Trying again…' : view ? `${problem} This is the last copy.` : `${problem} Your items could not be loaded.`);
    else say(status, view ? '' : 'Loading your items…');
    retry.hidden = !problem;
    say(notice, store.notices.find((one) => !hasPlace(view, one))?.text ?? '');

    if (!view) {
      for (const host of [wear, owned, earn]) build(host, null, () => []);
      return;
    }
    paintWear(view);
    paintCards('owned', owned, 'Your items', view.owned, 'Nothing yet. Below is what you can earn.');
    paintCards('earn', earn, 'Still to earn', view.earn, 'You have everything there is to earn today.');
    if (leaving) targetChips[0]?.node.focus({ preventScroll: true });
  }

  store.onChange(paint);

  return {
    element,
    setVisible(next) {
      if (next === visible) return;
      visible = next;
      if (!next) {
        const view = describeItems(store, pet, games);
        const top = store.notices.find((one) => !hasPlace(view, one));
        store.close((one) => one === top || (one.target === target && hasPlace(view, one)));
        return;
      }
      store.open();
      paint();
    },
    petChanged: paint,
  };
}

// ---------- Name tags in the plaza

/** A player's name, and the title they wear under it. */
export function paintNameTag(label: HTMLElement, name: string, title: string | null): void {
  label.textContent = name;
  if (title) label.append(el('span', 'remote-title', title));
}
