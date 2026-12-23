import { pickerKey, type PickerState } from './arcade-picker';
import { audio } from '../audio';

/**
 * Sprotel's shelf: the item selector behind "What are you selling?" in the Bar. Same card as his
 * talk panel (sprotel-talk.ts), with one row per pet sold for Tickets and a last row to step back.
 * The server decides everything (pets.store, pets.buy); this lists what it sent and asks to buy.
 * Buying takes two presses on the same row, so a stray Enter never spends Tickets.
 */

export interface StoreItem {
  id: string;
  name: string;
  /** Tickets. */
  price: number;
  owned: boolean;
}

export interface StoreState {
  items: StoreItem[];
  /** Tickets across every game wallet: what a purchase can draw on. */
  tickets: number;
  /** False while the server's `pet_buying` flag is off for this account. */
  buyingEnabled: boolean;
}

/** `pets.store` answer. */
export interface StoreAnswer {
  items?: { id?: unknown; name?: unknown; price?: unknown; owned?: unknown }[];
  tickets?: unknown;
  buyingEnabled?: unknown;
}

/** `pets.buy` answer on success. */
export interface BuyAnswer {
  item?: string;
  price?: number;
  tickets?: number;
  owned?: string[];
}

/** A purchase the server finished: the Tickets left and the account's pets. */
export interface Bought {
  ok: true;
  tickets: number;
  owned: readonly string[];
}

export type BuyResult =
  | Bought
  | {
      ok: false;
      text: string;
      /**
       * Set when the wait for the answer ran out with the request still with the server. It
       * resolves with the purchase if the server finishes it after all, and with null if not.
       */
      late?: Promise<Bought | null>;
    };

/** What the plaza gives the shelf: both calls use the hub session. */
export interface PetStoreApi {
  /** Null when the hub server cannot be reached. */
  load(): Promise<StoreState | null>;
  buy(id: string, price: number): Promise<BuyResult>;
}

function whole(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

/** Rows without an id, a name or a positive price are dropped. Only an explicit true opens buying. */
export function storeFromAnswer(answer: StoreAnswer): StoreState {
  const items: StoreItem[] = [];
  for (const row of Array.isArray(answer.items) ? answer.items : []) {
    const price = whole(row?.price);
    if (typeof row?.id !== 'string' || !row.id || typeof row.name !== 'string' || !row.name || price <= 0) continue;
    items.push({ id: row.id, name: row.name, price, owned: row.owned === true });
  }
  return { items, tickets: whole(answer.tickets), buyingEnabled: answer.buyingEnabled === true };
}

export type ItemStatus = 'owned' | 'closed' | 'short' | 'buy';

export function itemStatus(item: StoreItem, state: StoreState): ItemStatus {
  if (item.owned) return 'owned';
  if (!state.buyingEnabled) return 'closed';
  return state.tickets >= item.price ? 'buy' : 'short';
}

export function ticketsText(amount: number): string {
  return `${amount.toLocaleString('en-US')} ${amount === 1 ? 'Ticket' : 'Tickets'}`;
}

/** Right-hand text of a row. `armed`: the row was chosen once and waits for the second press. */
export function priceLabel(item: StoreItem, state: StoreState, armed = false, buying = false): string {
  const status = itemStatus(item, state);
  if (status === 'owned') return 'Owned';
  if (buying) return 'Buying…';
  if (status === 'closed') return 'Not open yet';
  if (status === 'short') return `Need ${ticketsText(item.price)}`;
  return armed ? `Confirm · ${ticketsText(item.price)}` : ticketsText(item.price);
}

export const STORE_TITLE = "Sprotel's shelf";
export const STORE_BACK = "That's all.";
/** Spoken as the talk panel hands over to the shelf. Names no price. */
export const STORE_OPEN_LINE = 'The Verse shelf is still locked. Pets I can do, for Tickets. Have a look.';
export const STORE_LOADING = 'Let me see what is on the shelf…';
export const STORE_OFFLINE = 'The shelf needs the hub server. Offline: playing solo.';
export const STORE_EMPTY = 'Nothing on the shelf today. Come back later.';
export const STORE_BROWSE = 'Pick one. Tickets from any game count.';
export const STORE_CLOSED = 'The shelf is not open yet. You can look.';
export const STORE_DONE = 'Anything else?';
/** Said while a purchase request is out, in place of the line that asked for the second press. */
export const STORE_BUYING = 'One moment…';
/** The purchase call broke before any answer. The shelf is read again, so the rows show what happened. */
export const STORE_BUY_FAILED = 'That did not go through. Have another look.';

export function ownedLine(item: StoreItem): string {
  return `${item.name} is already yours. Deploy it from the Pets menu.`;
}

export function shortLine(item: StoreItem, state: StoreState): string {
  return `${item.name} costs ${ticketsText(item.price)}. You have ${ticketsText(state.tickets)}. Win in the games to earn more.`;
}

/** `pointer`: the row was clicked or tapped, so the second press is named as another click or tap. */
export function confirmLine(item: StoreItem, pad = false, pointer = false): string {
  const again = pointer ? 'Choose it again' : pad ? 'Press A again' : 'Press Enter again';
  return `${item.name} for ${ticketsText(item.price)}? ${again} to buy.`;
}

/** What Sprotel says over a shelf that was just read. */
export function browseLine(state: StoreState): string {
  return !state.items.length ? STORE_EMPTY : state.buyingEnabled ? STORE_BROWSE : STORE_CLOSED;
}

export function boughtLine(item: StoreItem): string {
  return `${item.name} is yours. It is following you now.`;
}

/** A purchase that finished after the shelf closed: the pet is owned but was not put out to follow. */
export function landedLine(item: StoreItem): string {
  return `${item.name} is yours. Deploy it from the Pets menu.`;
}

/** Sentence for a refused purchase. `code` is the server's error code. */
export function buyErrorText(code: string): string {
  switch (code) {
    case 'insufficient_tickets': return 'Not enough Tickets for that one.';
    case 'already_owned': return 'You already own that one.';
    case 'store_closed': return 'The shelf is not open yet.';
    case 'price_changed': return 'The price changed. Have another look.';
    case 'unknown_item': return 'That one is off the shelf.';
    case 'rate_limited': return 'Too many requests. Try again in a moment.';
    case 'unauthorized': return 'Sign in again to buy.';
    default: return 'The purchase did not go through. Nothing was taken.';
  }
}

/** Help line under the list. `count` includes the last row, which steps back. */
export function storeHelp(count: number, pad = false): string {
  const shown = Math.max(0, Math.min(9, Math.floor(count)));
  if (pad) return shown > 1 ? '↑ ↓ choose · A to buy · B to step back' : 'B to step back';
  if (shown <= 1) return 'Esc to step back';
  const digits = Array.from({ length: shown }, (_, index) => String(index + 1)).join(' / ');
  return `${digits} or ↑ ↓ · Enter to buy · Esc to step back`;
}

export interface StoreStep {
  state: PickerState;
  /** `arm`: first press on a buyable row. `buy`: the second. `say`: owned, short or closed. */
  action: 'none' | 'close' | 'arm' | 'buy' | 'say';
  /** Row acted on, for `arm`, `buy` and `say`. */
  index?: number;
  /** The row waiting for its second press after this key, or -1. */
  armed: number;
}

/**
 * Keyboard for the shelf, on the cabinet picker's keys. `rows` is the item count; the row after
 * them steps back. Moving the highlight disarms. Pure, so the panel and the tests share it.
 */
export function storeKey(state: PickerState, code: string, store: StoreState, armed: number): StoreStep {
  const rows = store.items.length;
  const next = pickerKey(state, code, rows + 1);
  if (next.action.type === 'close') return { state: { open: false, index: 0 }, action: 'close', armed: -1 };
  if (next.action.type === 'none') {
    const moved = next.state.index !== state.index;
    return { state: next.state, action: 'none', armed: moved ? -1 : armed };
  }
  const index = next.action.index;
  if (index >= rows) return { state: { open: false, index: 0 }, action: 'close', armed: -1 };
  const at: PickerState = { open: true, index };
  if (itemStatus(store.items[index]!, store) !== 'buy') return { state: at, action: 'say', index, armed: -1 };
  if (armed === index) return { state: at, action: 'buy', index, armed: -1 };
  return { state: at, action: 'arm', index, armed: index };
}

export interface SprotelStoreOptions {
  api: PetStoreApi;
  /** The shelf closed (Esc, the last row, or `hide`). */
  onClose: () => void;
  /**
   * A purchase went through: `owned` is the account's pet list from the server. `present` is false
   * when the answer arrived after the shelf closed, so the pet is owned but not put out to follow
   * over whatever the player chose since.
   */
  onBought?: (id: string, owned: readonly string[], present: boolean) => void;
  /** Says a line outside the shelf: a purchase finished while it was closed. */
  announce?: (text: string) => void;
  /** Folder of the UI icons, with its trailing slash (the plaza passes `<base>world/ui/`). */
  icons: string;
}

export interface SprotelStore {
  readonly open: boolean;
  show(): void;
  hide(): void;
  /** Returns true when the shelf consumed the key. */
  handleKey(event: KeyboardEvent): boolean;
  /** Show controller prompts (true) or keyboard prompts (false). */
  setPad(on: boolean): void;
}

const EMPTY: StoreState = { items: [], tickets: 0, buyingEnabled: false };

/** DOM overlay in the talk panel's place and style. */
export function createSprotelStore(options: SprotelStoreOptions, parent: HTMLElement = document.body): SprotelStore {
  let state: PickerState = { open: false, index: 0 };
  let store: StoreState = EMPTY;
  let loaded = false;
  let armed = -1;
  /**
   * Id of the pet whose purchase request is still out, or null. It outlives a close and a reopen,
   * so one request is out at a time whatever the player does with the panel.
   */
  let pending: string | null = null;
  /** True once this visit has shown a read of the shelf. */
  let shown = false;
  let pad = false;
  /** Bumped on every show and hide, so a late answer for an earlier visit is dropped. */
  let visit = 0;
  /**
   * Bumped on every shelf read and every purchase, so a read is shown only when nothing newer has
   * started: an answer from before a purchase never paints over what the purchase did.
   */
  let reads = 0;
  /** Pets whose purchase this shelf has already reported, so a late answer does not report it twice. */
  const settled = new Set<string>();

  const root = document.createElement('div');
  root.className = 'sprotel-store';
  root.hidden = true;
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-label', STORE_TITLE);
  root.style.cssText =
    'position:fixed;left:0;right:0;bottom:84px;display:flex;justify-content:center;z-index:40;pointer-events:none;font:600 15px system-ui,sans-serif;color:#fff4e0';
  const card = document.createElement('div');
  card.style.cssText =
    'pointer-events:auto;box-sizing:border-box;width:min(560px,calc(100vw - 32px));padding:18px 20px;border:2px solid #ffc233;border-radius:10px;background:#140a1cf2;box-shadow:0 0 40px #ffc23355';
  const head = document.createElement('div');
  head.style.cssText = 'display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin-bottom:8px';
  const name = document.createElement('div');
  name.textContent = STORE_TITLE.toUpperCase();
  name.style.cssText = 'letter-spacing:.18em;font-size:12px;color:#ffcf6b';
  const purse = document.createElement('div');
  purse.className = 'sprotel-store-tickets';
  purse.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:12px;letter-spacing:.06em;color:#ffcf6b;white-space:nowrap';
  head.append(name, purse);
  const line = document.createElement('p');
  line.setAttribute('aria-live', 'polite');
  line.style.cssText = 'margin:0 0 12px;font-size:16px;line-height:1.4;color:#fff4e0';
  const list = document.createElement('div');
  list.style.cssText = 'display:grid;gap:6px';
  const help = document.createElement('div');
  help.className = 'key-help';
  help.style.cssText = 'margin-top:10px;font-size:12px;color:#b9a9c9';
  card.className = 'overlay-card';
  card.append(head, line, list, help);
  root.append(card);
  parent.append(root);

  function icon(file: string, size: number): HTMLImageElement {
    const img = document.createElement('img');
    img.src = `${options.icons}icon-${file}.png`;
    img.alt = '';
    img.draggable = false;
    img.style.cssText = `width:${size}px;height:${size}px;image-rendering:pixelated;flex:none`;
    return img;
  }

  function rowButton(index: number, selected: boolean): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-pressed', String(selected));
    button.style.cssText = `display:flex;align-items:center;gap:10px;text-align:left;padding:7px 10px;border-radius:6px;cursor:pointer;font:inherit;font-size:14px;color:inherit;background:${
      selected ? '#2a1636' : '#1b1024'
    };border:2px solid ${selected ? '#ffc233' : '#3b2a48'}`;
    button.addEventListener('click', () => choose(index));
    return button;
  }

  function paint(): void {
    purse.replaceChildren();
    if (loaded) purse.append(icon('coin', 16), ticketsText(store.tickets));
    list.replaceChildren();
    help.textContent = storeHelp(store.items.length + 1, pad);
    store.items.forEach((item, index) => {
      const button = rowButton(index, index === state.index);
      const status = itemStatus(item, store);
      const label = document.createElement('span');
      label.textContent = `${index + 1}  ${item.name}`;
      label.style.cssText = 'flex:1;min-width:0';
      const price = document.createElement('span');
      price.textContent = priceLabel(item, store, armed === index, pending === item.id);
      price.style.cssText = `white-space:nowrap;font-size:13px;color:${
        status === 'owned' ? '#8fe3a1' : status === 'buy' ? '#ffcf6b' : '#b9a9c9'
      }`;
      button.dataset.item = item.id;
      button.dataset.status = status;
      button.append(icon(status === 'owned' ? 'pet' : 'paw', 20), label, price);
      list.append(button);
    });
    const back = rowButton(store.items.length, state.index === store.items.length);
    back.textContent = `${store.items.length + 1}  ${STORE_BACK}`;
    list.append(back);
  }

  function say(text: string): void {
    line.textContent = text;
  }

  function choose(index: number): void {
    const code = index === state.index ? 'Enter' : `Digit${index + 1}`;
    const step = storeKey({ open: true, index: state.index }, code, store, armed);
    // A purchase in flight finishes before anything else is chosen. Stepping back is still allowed.
    if (pending && step.action !== 'close') return;
    apply(step, true);
  }

  /** `pointer`: the step came from a click or tap on a row, not from a key. */
  function apply(step: StoreStep, pointer = false): void {
    if (step.action === 'close') {
      hide();
      return;
    }
    const disarmed = armed >= 0 && step.armed < 0 && step.action === 'none';
    if (step.action === 'none' && step.state.index !== state.index) audio.play('ui_move');
    state = step.state;
    armed = step.armed;
    const item = step.index === undefined ? undefined : store.items[step.index];
    if (item && step.action === 'say') {
      const status = itemStatus(item, store);
      audio.play(status === 'owned' ? 'ui_click' : 'ui_locked');
      say(status === 'owned' ? ownedLine(item) : status === 'short' ? shortLine(item, store) : STORE_CLOSED);
    } else if (item && step.action === 'arm') {
      audio.play('ui_click');
      say(confirmLine(item, pad, pointer));
    } else if (item && step.action === 'buy') {
      audio.play('ui_confirm');
      void buy(item);
    }
    // Moving the highlight takes back the first press: the line stops asking for the second.
    else if (disarmed) say(browseLine(store));
    paint();
  }

  /**
   * Reads the shelf and hands the answer to `use` (null: no answer). `use` runs in the same step
   * as the check that the answer is still wanted: the shelf has not closed since, and no newer
   * read or purchase has started.
   */
  async function read(use: (fresh: StoreState | null) => void): Promise<void> {
    const at = visit;
    const mine = ++reads;
    let fresh: StoreState | null = null;
    try {
      fresh = await options.api.load();
    } catch {
      // Shown as no answer.
    }
    if (at === visit && mine === reads) use(fresh);
  }

  /**
   * Shows a newer read in place. The highlight stays on the same pet (or on the last row), and a
   * first press is taken back when its row is no longer the same offer, so the second press never
   * buys at a price the line did not name.
   */
  function adopt(fresh: StoreState): void {
    const held = store.items[state.index];
    const was = armed >= 0 ? store.items[armed] : undefined;
    const row = held ? fresh.items.findIndex((item) => item.id === held.id) : -1;
    const now = was ? fresh.items.findIndex((item) => item.id === was.id) : -1;
    const offer = fresh.items[now];
    store = fresh;
    loaded = true;
    // A highlighted pet that left the shelf leaves the highlight where it was.
    state = { open: true, index: !held ? fresh.items.length : row >= 0 ? row : Math.min(state.index, fresh.items.length) };
    if (was && offer && offer.price === was.price && itemStatus(offer, fresh) === 'buy') armed = now;
    else if (was) {
      armed = -1;
      say(browseLine(fresh));
    }
  }

  async function buy(item: StoreItem): Promise<void> {
    const at = visit;
    // A read still out is from before this purchase: its answer is not shown.
    reads += 1;
    pending = item.id;
    say(STORE_BUYING);
    paint();
    let result: BuyResult;
    try {
      result = await options.api.buy(item.id, item.price);
    } catch {
      result = { ok: false, text: STORE_BUY_FAILED };
    }
    pending = null;
    land(item, at, result);
    if (result.ok || !result.late) return;
    // The wait ran out, but the request is still with the server. If it buys the pet after all,
    // that is reported like an answer in time, unless a retry has reported it by then. A retry
    // still out is left to report it: its own answer, or the read after it, comes later than this.
    const late = await result.late.catch(() => null);
    if (late && pending !== item.id && !settled.has(item.id)) land(item, at, late);
  }

  /**
   * Acts on the answer to a purchase sent during visit `at`. The answer can come long after: the
   * shelf may have closed, or closed and reopened, since.
   */
  function land(item: StoreItem, at: number, result: BuyResult): void {
    if (result.ok) {
      settled.add(item.id);
      // The plaza's onBought layers sfx_pet_buy on this.
      audio.play('ui_purchase');
    }
    if (at !== visit) {
      // The shelf closed while the request was out. The purchase still counts, but the pet is not
      // put out to follow over whatever the player chose since.
      if (result.ok) options.onBought?.(item.id, result.owned, false);
      if (!state.open) {
        if (result.ok) options.announce?.(landedLine(item));
        return;
      }
      // Reopened since: what it shows may be from before the answer, so read it again, then say
      // what became of the purchase.
      paint();
      void load((fresh) => {
        const now = fresh?.items.find((row) => row.id === item.id);
        if (result.ok) {
          // With no fresh read to show it, the purchase is marked on what is on screen.
          if (!fresh) own(item, result.tickets);
          say(landedLine(item));
        } else if (now?.owned) say(ownedLine(now));
        // A first press made since keeps its question on the line.
        else if (fresh && armed < 0) say(result.text);
      });
      return;
    }
    if (result.ok) {
      // A read still out is from before the purchase finished: its answer is not shown.
      reads += 1;
      armed = -1;
      own(item, result.tickets);
      say(boughtLine(item));
      paint();
      options.onBought?.(item.id, result.owned, true);
      return;
    }
    audio.play('ui_error');
    say(result.text);
    paint();
    // A refusal usually means the shelf or the wallet changed: show what the server has now.
    void load((fresh) => {
      // The answer was lost but the purchase went through: say so instead of the refusal.
      const now = fresh?.items.find((row) => row.id === item.id);
      if (now?.owned) say(ownedLine(now));
    });
  }

  /** Marks a bought pet on the shelf as it stands, with the Tickets the server says are left. */
  function own(item: StoreItem, tickets: number): void {
    store = {
      ...store,
      tickets,
      items: store.items.map((row) => (row.id === item.id ? { ...row, owned: true } : row)),
    };
  }

  /**
   * The visit's first read sets the panel up; a later one updates it in place. `after` runs once
   * the read is on screen and before it is painted, with null for a read that got no answer.
   */
  function load(after?: (fresh: StoreState | null) => void): Promise<void> {
    return read((fresh) => {
      if (fresh && loaded) adopt(fresh);
      // A failed re-read keeps what is on screen.
      else if (!shown || fresh) {
        loaded = fresh !== null;
        store = fresh ?? EMPTY;
        state = { open: true, index: 0 };
        armed = -1;
        say(fresh ? browseLine(fresh) : STORE_OFFLINE);
      }
      shown = true;
      after?.(fresh);
      paint();
    });
  }

  function hide(): void {
    if (!state.open) return;
    visit += 1;
    audio.play('ui_close');
    state = { open: false, index: 0 };
    armed = -1;
    root.hidden = true;
    options.onClose();
  }

  return {
    get open() {
      return state.open;
    },
    show() {
      if (state.open) return;
      visit += 1;
      state = { open: true, index: 0 };
      store = EMPTY;
      loaded = false;
      shown = false;
      armed = -1;
      say(STORE_LOADING);
      paint();
      audio.play('ui_open');
      root.hidden = false;
      void load();
    },
    hide,
    setPad(on) {
      if (on === pad) return;
      pad = on;
      help.textContent = storeHelp(store.items.length + 1, pad);
    },
    handleKey(event) {
      if (!state.open) return false;
      // Browser shortcuts (reload, dev tools, F-keys) pass through untouched.
      if (event.ctrlKey || event.metaKey || event.altKey || /^F\d{1,2}$/.test(event.code)) return false;
      if (event.repeat) return true;
      event.preventDefault();
      const step = storeKey(state, event.code, store, armed);
      // A purchase in flight finishes before anything else is chosen. Esc, Q and the last row still step back.
      if (pending && step.action !== 'close') return true;
      apply(step);
      return true;
    },
  };
}
