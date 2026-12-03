import { pickerKey, type PickerState } from './arcade-picker';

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

export type BuyResult =
  | { ok: true; tickets: number; owned: readonly string[] }
  | { ok: false; text: string };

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

export function ownedLine(item: StoreItem): string {
  return `${item.name} is already yours. Deploy it from the Pets menu.`;
}

export function shortLine(item: StoreItem, state: StoreState): string {
  return `${item.name} costs ${ticketsText(item.price)}. You have ${ticketsText(state.tickets)}. Win in the games to earn more.`;
}

export function confirmLine(item: StoreItem, pad = false): string {
  return `${item.name} for ${ticketsText(item.price)}? ${pad ? 'Press A' : 'Press Enter'} again to buy.`;
}

export function boughtLine(item: StoreItem): string {
  return `${item.name} is yours. It is following you now.`;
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
  let buying = -1;
  let pad = false;
  /** Bumped on every show and hide, so a late answer for an earlier visit is dropped. */
  let visit = 0;
  /** Bumped on every purchase attempt, so the refresh after a refusal never undoes a later attempt. */
  let attempt = 0;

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
  help.style.cssText = 'margin-top:10px;font-size:12px;color:#b9a9c9';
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
      price.textContent = priceLabel(item, store, armed === index, buying === index);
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
    if (buying >= 0) return;
    const code = index === state.index ? 'Enter' : `Digit${index + 1}`;
    apply(storeKey({ open: true, index: state.index }, code, store, armed));
  }

  function apply(step: StoreStep): void {
    if (step.action === 'close') {
      hide();
      return;
    }
    state = step.state;
    armed = step.armed;
    const item = step.index === undefined ? undefined : store.items[step.index];
    if (item && step.action === 'say') {
      const status = itemStatus(item, store);
      say(status === 'owned' ? ownedLine(item) : status === 'short' ? shortLine(item, store) : STORE_CLOSED);
    } else if (item && step.action === 'arm') say(confirmLine(item, pad));
    else if (item && step.action === 'buy') void buy(step.index!, item);
    paint();
  }

  async function buy(index: number, item: StoreItem): Promise<void> {
    const at = visit;
    const mine = ++attempt;
    buying = index;
    paint();
    const result = await options.api.buy(item.id, item.price);
    if (at !== visit) {
      // The shelf closed while the request was out. The purchase still counts.
      if (result.ok) options.onBought?.(item.id, result.owned, false);
      return;
    }
    buying = -1;
    if (result.ok) {
      store = {
        ...store,
        tickets: result.tickets,
        items: store.items.map((row) => (row.id === item.id ? { ...row, owned: true } : row)),
      };
      say(boughtLine(item));
      paint();
      options.onBought?.(item.id, result.owned, true);
      return;
    }
    say(result.text);
    paint();
    // A refusal usually means the shelf or the wallet changed: show what the server has now.
    const fresh = await options.api.load();
    if (at !== visit || mine !== attempt || !fresh) return;
    store = fresh;
    paint();
  }

  async function load(): Promise<void> {
    const at = visit;
    const fresh = await options.api.load();
    if (at !== visit) return;
    loaded = fresh !== null;
    store = fresh ?? EMPTY;
    state = { open: true, index: 0 };
    say(!fresh ? STORE_OFFLINE : !fresh.items.length ? STORE_EMPTY : fresh.buyingEnabled ? STORE_BROWSE : STORE_CLOSED);
    paint();
  }

  function hide(): void {
    if (!state.open) return;
    visit += 1;
    state = { open: false, index: 0 };
    armed = -1;
    buying = -1;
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
      armed = -1;
      buying = -1;
      say(STORE_LOADING);
      paint();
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
      // A purchase in flight finishes before anything else is chosen. Esc still steps back.
      if (buying >= 0 && event.code !== 'Escape' && event.code !== 'KeyQ') return true;
      apply(storeKey(state, event.code, store, armed));
      return true;
    },
  };
}
