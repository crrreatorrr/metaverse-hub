// Sprotel's shelf in the Bar: what pets.store lists, the two-press purchase, and the lines he says.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  STORE_BROWSE,
  STORE_BUYING,
  STORE_BUY_FAILED,
  STORE_CLOSED,
  STORE_EMPTY,
  STORE_OFFLINE,
  STORE_OPEN_LINE,
  boughtLine,
  browseLine,
  buyErrorText,
  confirmLine,
  createSprotelStore,
  itemStatus,
  landedLine,
  ownedLine,
  priceLabel,
  shortLine,
  storeFromAnswer,
  storeHelp,
  storeKey,
  ticketsText,
  type Bought,
  type BuyResult,
  type StoreState,
} from '../src/v2/sprotel-store';
import { TICKET_PET_OWNED_LINE, TICKET_PET_PRICES, petSourceLine, ticketPriceLine } from '../src/v2/store-info';

const bull = { id: 'pet_pepe_bull', name: 'Pepe Bull', price: 10, owned: false };
const shelf = (tickets: number, over: Partial<StoreState> = {}): StoreState => ({ items: [bull], tickets, buyingEnabled: true, ...over });
const open = { open: true, index: 0 };

// The server's answer is cleaned: bad rows are dropped and buying needs an explicit true.
assert.deepEqual(
  storeFromAnswer({ items: [bull, { id: '', name: 'x', price: 1 }, { id: 'pet_free', name: 'Free', price: 0 }, { id: 'pet_x', name: 'X', price: 3.9, owned: 'yes' }], tickets: 12.7, buyingEnabled: true }),
  { items: [bull, { id: 'pet_x', name: 'X', price: 3, owned: false }], tickets: 12, buyingEnabled: true },
);
assert.deepEqual(storeFromAnswer({}), { items: [], tickets: 0, buyingEnabled: false });
assert.equal(storeFromAnswer({ items: [bull], buyingEnabled: 'true' as unknown as boolean }).buyingEnabled, false);

// A row is buyable only with enough Tickets, an open shelf and no copy already owned.
assert.equal(itemStatus(bull, shelf(10)), 'buy');
assert.equal(itemStatus(bull, shelf(9)), 'short');
assert.equal(itemStatus(bull, shelf(99, { buyingEnabled: false })), 'closed');
assert.equal(itemStatus({ ...bull, owned: true }, shelf(0)), 'owned');
assert.equal(priceLabel(bull, shelf(10)), '10 Tickets');
assert.equal(priceLabel(bull, shelf(10), true), 'Confirm · 10 Tickets');
assert.equal(priceLabel(bull, shelf(10), true, true), 'Buying…');
assert.equal(priceLabel(bull, shelf(3)), 'Need 10 Tickets');
assert.equal(priceLabel(bull, shelf(30, { buyingEnabled: false })), 'Not open yet');
assert.equal(priceLabel({ ...bull, owned: true }, shelf(30), true, true), 'Owned');
assert.equal(ticketsText(1), '1 Ticket');
assert.equal(ticketsText(1234), '1,234 Tickets');

// Two presses buy: the first arms the row, the second confirms. Enter, E, the digit and A all count.
{
  const first = storeKey(open, 'Enter', shelf(10), -1);
  assert.deepEqual(first, { state: { open: true, index: 0 }, action: 'arm', index: 0, armed: 0 });
  assert.deepEqual(storeKey(first.state, 'Enter', shelf(10), first.armed), { state: { open: true, index: 0 }, action: 'buy', index: 0, armed: -1 });
  assert.equal(storeKey(open, 'Digit1', shelf(10), -1).action, 'arm');
  assert.equal(storeKey(open, 'Digit1', shelf(10), 0).action, 'buy');
  assert.equal(storeKey(open, 'KeyE', shelf(10), 0).action, 'buy');
}
// Moving the highlight disarms, so the next press on the row only arms again.
{
  const moved = storeKey(open, 'ArrowDown', shelf(10), 0);
  assert.deepEqual(moved, { state: { open: true, index: 1 }, action: 'none', armed: -1 });
  const back = storeKey(moved.state, 'ArrowUp', shelf(10), moved.armed);
  assert.equal(storeKey(back.state, 'Enter', shelf(10), back.armed).action, 'arm');
  assert.equal(storeKey(open, 'KeyZ', shelf(10), 0).armed, 0, 'a key with no meaning keeps the row armed');
}
// Short, closed and owned rows never arm: he says why instead.
for (const state of [shelf(9), shelf(50, { buyingEnabled: false }), shelf(50, { items: [{ ...bull, owned: true }] })]) {
  assert.deepEqual(storeKey(open, 'Enter', state, -1), { state: { open: true, index: 0 }, action: 'say', index: 0, armed: -1 });
  assert.equal(storeKey(open, 'Enter', state, 0).action, 'say', 'a stale arm cannot buy');
}
// The last row, Esc and Q step back. An empty shelf has only that row.
assert.equal(storeKey(open, 'Digit2', shelf(10), 0).action, 'close');
assert.equal(storeKey({ open: true, index: 1 }, 'Enter', shelf(10), -1).action, 'close');
assert.equal(storeKey(open, 'Escape', shelf(10), 0).action, 'close');
assert.equal(storeKey(open, 'KeyQ', shelf(10), -1).action, 'close');
assert.equal(storeKey(open, 'Enter', shelf(0, { items: [] }), -1).action, 'close');
assert.equal(storeKey(open, 'Digit3', shelf(10), -1).action, 'none');
assert.equal(storeKey({ open: false, index: 0 }, 'Enter', shelf(10), 0).action, 'none');

assert.equal(storeHelp(2), '1 / 2 or ↑ ↓ · Enter to buy · Esc to step back');
assert.equal(storeHelp(1), 'Esc to step back');
assert.equal(storeHelp(2, true), '↑ ↓ choose · A to buy · B to step back');
assert.equal(confirmLine(bull), 'Pepe Bull for 10 Tickets? Press Enter again to buy.');
assert.equal(confirmLine(bull, true), 'Pepe Bull for 10 Tickets? Press A again to buy.');
// A row that was clicked or tapped is not told to press a key.
assert.equal(confirmLine(bull, false, true), 'Pepe Bull for 10 Tickets? Choose it again to buy.');
assert.equal(confirmLine(bull, true, true), 'Pepe Bull for 10 Tickets? Choose it again to buy.');
assert.equal(browseLine(shelf(4)), STORE_BROWSE);
assert.equal(browseLine(shelf(4, { buyingEnabled: false })), STORE_CLOSED);
assert.equal(browseLine(shelf(4, { items: [] })), STORE_EMPTY);
assert.equal(shortLine(bull, shelf(4)), 'Pepe Bull costs 10 Tickets. You have 4 Tickets. Win in the games to earn more.');
assert.match(buyErrorText('insufficient_tickets'), /Not enough Tickets/);
assert.match(buyErrorText('anything_else'), /Nothing was taken/);
// His spoken handover names no price, like the rest of his lines.
assert.doesNotMatch(STORE_OPEN_LINE, /\d/);

// The Pets menu's price for the bull is the server catalog's, and the bull is not a free pet there.
{
  const catalog = JSON.parse(readFileSync(new URL('../../../server/data/follower-pets.json', import.meta.url), 'utf8')) as { id: string; ticketsPrice: number; relic: string }[];
  const priced = catalog.filter((pet) => pet.ticketsPrice > 0);
  assert.deepEqual(priced.map((pet) => [pet.id, pet.ticketsPrice, pet.relic]), Object.entries(TICKET_PET_PRICES).map(([id, price]) => [id, price, '']));
  assert.equal(ticketPriceLine('pet_pepe_bull'), "Sprotel's shelf: 10 Tickets");
  // Once owned, the Pets menu says where it came from and drops the price.
  assert.doesNotMatch(TICKET_PET_OWNED_LINE, /\d/);
  const row = { from: ticketPriceLine('pet_pepe_bull'), ownedFrom: TICKET_PET_OWNED_LINE };
  assert.equal(petSourceLine(row, false), "Sprotel's shelf: 10 Tickets");
  assert.equal(petSourceLine(row, true), "From Sprotel's shelf");
  assert.equal(petSourceLine({ from: 'Free starter companion' }, true), 'Free starter companion');
  const menu = readFileSync(new URL('../src/menu.ts', import.meta.url), 'utf8');
  assert.match(menu, /id: 'pet_pepe_bull'.*ownedFrom: TICKET_PET_OWNED_LINE/);
  assert.match(menu, /el\('span', 'pet-from', petSourceLine\(pet, has\)\)/, 'the Pets list renders that line');
  const server = readFileSync(new URL('../../../server/modules/src/pets.ts', import.meta.url), 'utf8');
  assert.match(server, /\{ id: "pet_pepe_bull", relic: "", live: false, backfill: false, store: true \}/, 'the bull is a store pet with no free flag');
  assert.match(server, /var DEFAULT_PET = "pet_starter";/);
}

// ----- The panel itself, on a stand-in for the few DOM calls it makes.

class FakeElement {
  children: (FakeElement | string)[] = [];
  style = { cssText: '' };
  dataset: Record<string, string> = {};
  attributes: Record<string, string> = {};
  hidden = false;
  className = '';
  private own = '';
  private clicks: (() => void)[] = [];
  set textContent(value: string) { this.children = []; this.own = value; }
  get textContent(): string { return this.own + this.children.map((child) => (typeof child === 'string' ? child : child.textContent)).join(''); }
  append(...nodes: (FakeElement | string)[]): void { this.children.push(...nodes); }
  replaceChildren(...nodes: (FakeElement | string)[]): void { this.own = ''; this.children = nodes; }
  setAttribute(name: string, value: string): void { this.attributes[name] = value; }
  addEventListener(type: string, listener: () => void): void { if (type === 'click') this.clicks.push(listener); }
  click(): void { for (const listener of this.clicks) listener(); }
}

(globalThis as { document?: unknown }).document = { createElement: () => new FakeElement() };

/** A shelf whose server answers arrive only when the test sends them. */
function panel() {
  const loads: ((state: StoreState | null) => void)[] = [];
  const buys: ((result: BuyResult) => void)[] = [];
  /** Breaks the matching call instead of answering it. */
  const loadFails: (() => void)[] = [];
  const buyFails: (() => void)[] = [];
  /** What each purchase asked for. */
  const asked: [string, number][] = [];
  const bought: [string, boolean][] = [];
  /** Lines said outside the shelf. */
  const announced: string[] = [];
  const host = new FakeElement();
  const store = createSprotelStore({
    api: {
      load: () => new Promise((resolve, reject) => { loads.push(resolve); loadFails.push(() => reject(new Error('load broke'))); }),
      buy: (id, price) => new Promise((resolve, reject) => { asked.push([id, price]); buys.push(resolve); buyFails.push(() => reject(new Error('buy broke'))); }),
    },
    onClose: () => {},
    onBought: (id, _owned, present) => bought.push([id, present]),
    announce: (text) => announced.push(text),
    icons: 'ui/',
  }, host as unknown as HTMLElement);
  const card = (host.children[0] as FakeElement).children[0] as FakeElement;
  const [head, line, list] = card.children as FakeElement[];
  return {
    store, loads, buys, loadFails, buyFails, asked, bought, announced,
    key: (code: string) => store.handleKey({ code, preventDefault() {} } as unknown as KeyboardEvent),
    line: () => line!.textContent,
    purse: () => (head!.children[1] as FakeElement).textContent,
    rows: () => (list!.children as FakeElement[]).map((row) => row.textContent),
    row: (index: number) => list!.children[index] as FakeElement,
    /** Index of the highlighted row. */
    at: () => (list!.children as FakeElement[]).findIndex((row) => row.attributes['aria-pressed'] === 'true'),
  };
}
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const paid: Bought = { ok: true, tickets: 3, owned: ['pet_pepe_bull', 'pet_starter'] };
const ownedShelf = shelf(3, { items: [{ ...bull, owned: true }] });

// Moving the highlight takes back the first press, and the line stops asking for the second.
{
  const p = panel();
  p.store.show();
  p.loads[0]!(shelf(13));
  await settle();
  assert.equal(p.line(), STORE_BROWSE);
  p.key('Enter');
  assert.equal(p.line(), confirmLine(bull));
  assert.match(p.rows()[0]!, /Confirm/);
  p.key('ArrowDown');
  assert.equal(p.line(), STORE_BROWSE, 'the confirm line goes with the armed row');
  p.key('ArrowUp');
  assert.doesNotMatch(p.rows()[0]!, /Confirm/);
  p.key('Enter');
  assert.equal(p.buys.length, 0, 'one press after moving only arms again');
  assert.equal(p.line(), confirmLine(bull));
}

// A click or tap on a row arms it with pointer wording; the same row again buys.
{
  const p = panel();
  p.store.show();
  p.loads[0]!(shelf(13));
  await settle();
  p.row(0).click();
  assert.equal(p.line(), confirmLine(bull, false, true));
  assert.equal(p.buys.length, 0);
  p.row(0).click();
  assert.equal(p.buys.length, 1);
  assert.deepEqual([p.line(), p.rows()[0]], [STORE_BUYING, '1  Pepe BullBuying…'], 'the line stops asking for a press that was made');
  p.row(0).click();
  p.key('Enter');
  assert.equal(p.buys.length, 1, 'nothing else is sent while one purchase is out');
  p.buys[0]!(paid);
  await settle();
  assert.deepEqual([p.purse(), p.rows()[0], p.bought], ['3 Tickets', '1  Pepe BullOwned', [['pet_pepe_bull', true]]]);
}

// The refresh after a refusal never paints over a retry that went through.
{
  const p = panel();
  p.store.show();
  p.loads[0]!(shelf(13));
  await settle();
  p.key('Enter');
  p.key('Enter');
  p.buys[0]!({ ok: false, text: buyErrorText('insufficient_tickets') });
  await settle();
  assert.equal(p.loads.length, 2, 'a refusal reads the shelf again');
  p.key('Enter');
  p.key('Enter');
  p.buys[1]!(paid);
  await settle();
  p.loads[1]!(shelf(13));
  await settle();
  assert.deepEqual([p.purse(), p.rows()[0]], ['3 Tickets', '1  Pepe BullOwned']);
}

// The answer was lost but the purchase went through: the refresh says so instead of the refusal.
{
  const p = panel();
  p.store.show();
  p.loads[0]!(shelf(13));
  await settle();
  p.key('Enter');
  p.key('Enter');
  p.buys[0]!({ ok: false, text: 'The hub server is not answering. Try again in a moment.' });
  await settle();
  assert.match(p.line(), /not answering/);
  p.loads[1]!(ownedShelf);
  await settle();
  assert.deepEqual([p.purse(), p.rows()[0], p.line()], ['3 Tickets', '1  Pepe BullOwned', 'Pepe Bull is already yours. Deploy it from the Pets menu.']);
  // A refresh that still shows it unowned keeps the refusal on screen.
  const q = panel();
  q.store.show();
  q.loads[0]!(shelf(13));
  await settle();
  q.key('Enter');
  q.key('Enter');
  q.buys[0]!({ ok: false, text: buyErrorText('rate_limited') });
  await settle();
  q.loads[1]!(shelf(13));
  await settle();
  assert.equal(q.line(), buyErrorText('rate_limited'));
}

// Closed while the purchase was out: it still counts, and the pet is not put out to follow.
{
  const p = panel();
  p.store.show();
  p.loads[0]!(shelf(13));
  await settle();
  p.key('Enter');
  p.key('Enter');
  p.key('Escape');
  assert.equal(p.store.open, false);
  p.buys[0]!(paid);
  await settle();
  assert.deepEqual(p.bought, [['pet_pepe_bull', false]]);
  assert.equal(p.loads.length, 1, 'a closed shelf reads nothing');
  assert.deepEqual(p.announced, [landedLine(bull)], 'with no shelf to say it, the news goes to the chat log');
  // A refusal for a shelf that has closed is not news.
  const q = panel();
  q.store.show();
  q.loads[0]!(shelf(13));
  await settle();
  q.key('Enter');
  q.key('Enter');
  q.key('Escape');
  q.buys[0]!({ ok: false, text: buyErrorText('rate_limited') });
  await settle();
  assert.deepEqual([q.bought, q.announced, q.loads.length], [[], [], 1]);
}

// Closed and reopened while the purchase was out: the reopened shelf is read again once it lands,
// and the read from before the purchase is dropped even if it arrives last.
{
  const p = panel();
  p.store.show();
  p.loads[0]!(shelf(13));
  await settle();
  p.key('Enter');
  p.key('Enter');
  p.key('Escape');
  p.store.show();
  assert.equal(p.loads.length, 2);
  p.buys[0]!(paid);
  await settle();
  assert.deepEqual(p.bought, [['pet_pepe_bull', false]]);
  assert.equal(p.loads.length, 3, 'read again after the purchase');
  p.loads[2]!(ownedShelf);
  await settle();
  p.loads[1]!(shelf(13));
  await settle();
  assert.deepEqual([p.purse(), p.rows()[0], p.line()], ['3 Tickets', '1  Pepe BullOwned', landedLine(bull)], 'the reopened shelf says the purchase landed');
  assert.deepEqual(p.announced, [], 'said on the shelf, so not in the chat log too');
}

// The same, with a request still out while the reopened shelf is on screen: nothing more is sent
// from it, the row says so, and the highlight the player moved afterwards is kept by the re-read.
{
  const p = panel();
  p.store.show();
  p.loads[0]!(shelf(13));
  await settle();
  p.key('Enter');
  p.key('Enter');
  p.key('Escape');
  p.store.show();
  p.loads[1]!(shelf(13));
  await settle();
  assert.match(p.rows()[0]!, /Buying…/, 'the request from the earlier visit is still out');
  p.key('Enter');
  p.key('Enter');
  p.row(0).click();
  p.row(0).click();
  assert.equal(p.buys.length, 1, 'one request at a time, across a close and a reopen');
  p.buys[0]!(paid);
  await settle();
  assert.doesNotMatch(p.rows()[0]!, /Buying…/);
  p.key('ArrowDown');
  assert.equal(p.at(), 1);
  p.loads[2]!(ownedShelf);
  await settle();
  assert.deepEqual([p.purse(), p.rows()[0], p.at()], ['3 Tickets', '1  Pepe BullOwned', 1]);
  p.key('Enter');
  assert.equal(p.store.open, false, 'the last row still steps back');
}

// Reopened, and the earlier request then times out: the shelf is read again all the same, so a
// purchase the server did finish shows as owned.
{
  const p = panel();
  p.store.show();
  p.loads[0]!(shelf(13));
  await settle();
  p.key('Enter');
  p.key('Enter');
  p.key('Escape');
  p.store.show();
  p.loads[1]!(shelf(13));
  await settle();
  p.buys[0]!({ ok: false, text: 'The hub server is not answering. Try again in a moment.' });
  await settle();
  assert.deepEqual(p.bought, []);
  assert.equal(p.loads.length, 3);
  p.loads[2]!(ownedShelf);
  await settle();
  assert.deepEqual([p.purse(), p.rows()[0], p.line()], ['3 Tickets', '1  Pepe BullOwned', ownedLine(bull)]);
  // The earlier request was refused and the pet is still for sale: the reopened shelf says why.
  const r = panel();
  r.store.show();
  r.loads[0]!(shelf(13));
  await settle();
  r.key('Enter');
  r.key('Enter');
  r.key('Escape');
  r.store.show();
  r.loads[1]!(shelf(13));
  await settle();
  r.buys[0]!({ ok: false, text: buyErrorText('rate_limited') });
  await settle();
  r.loads[2]!(shelf(13));
  await settle();
  assert.deepEqual([r.rows()[0], r.line()], ['1  Pepe Bull10 Tickets', buyErrorText('rate_limited')]);
  // A re-read that fails keeps what is on screen.
  const q = panel();
  q.store.show();
  q.loads[0]!(shelf(13));
  await settle();
  q.key('Enter');
  q.key('Enter');
  q.key('Escape');
  q.store.show();
  q.loads[1]!(shelf(13));
  await settle();
  q.buys[0]!({ ok: false, text: 'x' });
  await settle();
  q.loads[2]!(null);
  await settle();
  assert.deepEqual([q.purse(), q.rows()[0], q.line()], ['13 Tickets', '1  Pepe Bull10 Tickets', STORE_BROWSE]);
}

// The price changed under a first press: the refresh takes the press back, so the second press
// never buys at a price the line did not name.
{
  const p = panel();
  const dear = shelf(40, { items: [{ ...bull, price: 20 }] });
  p.store.show();
  p.loads[0]!(shelf(40));
  await settle();
  p.key('Enter');
  p.key('Enter');
  p.buys[0]!({ ok: false, text: buyErrorText('price_changed') });
  await settle();
  p.key('Enter');
  assert.equal(p.line(), confirmLine(bull), 'armed at the old price while the refresh is out');
  p.loads[1]!(dear);
  await settle();
  assert.equal(p.line(), STORE_BROWSE);
  assert.equal(p.rows()[0], '1  Pepe Bull20 Tickets', 'no longer armed');
  p.key('Enter');
  assert.equal(p.buys.length, 1, 'that press only arms, at the new price');
  assert.equal(p.line(), confirmLine({ ...bull, price: 20 }));
  p.key('Enter');
  assert.deepEqual(p.asked, [['pet_pepe_bull', 10], ['pet_pepe_bull', 20]], 'the second purchase asks at the price the line named');
  // A refresh that changes nothing about the armed row leaves it armed.
  const q = panel();
  q.store.show();
  q.loads[0]!(shelf(13));
  await settle();
  q.key('Enter');
  q.key('Enter');
  q.buys[0]!({ ok: false, text: buyErrorText('rate_limited') });
  await settle();
  q.key('Enter');
  q.loads[1]!(shelf(12));
  await settle();
  assert.match(q.rows()[0]!, /Confirm/);
  assert.equal(q.line(), confirmLine(bull));
  // Armed, then the refresh leaves too few Tickets: the press is taken back.
  const r = panel();
  r.store.show();
  r.loads[0]!(shelf(13));
  await settle();
  r.key('Enter');
  r.key('Enter');
  r.buys[0]!({ ok: false, text: buyErrorText('insufficient_tickets') });
  await settle();
  r.key('Enter');
  r.loads[1]!(shelf(4));
  await settle();
  assert.equal(r.rows()[0], '1  Pepe BullNeed 10 Tickets');
  assert.equal(r.line(), STORE_BROWSE, 'and the line stops asking for the second press');
  r.key('Enter');
  assert.equal(r.buys.length, 1);
  assert.deepEqual([p.buys.length, q.buys.length, r.buys.length], [2, 1, 1]);
}

// Reopened, the earlier request is refused and its re-read is still out when a retry goes through:
// that read is from before the retry and never paints over it.
{
  const p = panel();
  p.store.show();
  p.loads[0]!(shelf(13));
  await settle();
  p.key('Enter');
  p.key('Enter');
  p.key('Escape');
  p.store.show();
  p.loads[1]!(shelf(13));
  await settle();
  p.buys[0]!({ ok: false, text: buyErrorText('rate_limited') });
  await settle();
  assert.equal(p.loads.length, 3);
  p.key('Enter');
  p.key('Enter');
  p.buys[1]!(paid);
  await settle();
  p.loads[2]!(shelf(13));
  await settle();
  assert.deepEqual([p.purse(), p.rows()[0], p.line()], ['3 Tickets', '1  Pepe BullOwned', 'Pepe Bull is yours. It is following you now.']);
  p.key('Enter');
  p.key('Enter');
  assert.equal(p.buys.length, 2, 'an owned pet is not bought again');
}

// A purchase call that breaks instead of answering does not leave the shelf stuck on "Buying…".
{
  const p = panel();
  p.store.show();
  p.loads[0]!(shelf(13));
  await settle();
  p.key('Enter');
  p.key('Enter');
  p.buyFails[0]!();
  await settle();
  assert.deepEqual([p.line(), p.rows()[0]], [STORE_BUY_FAILED, '1  Pepe Bull10 Tickets']);
  assert.equal(p.loads.length, 2, 'and the shelf is read again');
  p.key('ArrowDown');
  assert.equal(p.at(), 1, 'the keys work again');
  // The same across a close and a reopen.
  const q = panel();
  q.store.show();
  q.loads[0]!(shelf(13));
  await settle();
  q.key('Enter');
  q.key('Enter');
  q.key('Escape');
  q.buyFails[0]!();
  await settle();
  q.store.show();
  q.loads[1]!(shelf(13));
  await settle();
  q.key('Enter');
  q.key('Enter');
  assert.equal(q.buys.length, 2, 'the reopened shelf can buy');
  // A shelf read that breaks is shown as no answer.
  const r = panel();
  r.store.show();
  r.loadFails[0]!();
  await settle();
  assert.deepEqual([r.line(), r.rows()], [STORE_OFFLINE, ["1  That's all."]]);
}

// The shelf closes in the same turn as its read arrives: it stays closed and takes no keys.
{
  const p = panel();
  p.store.show();
  p.loads[0]!(shelf(13));
  queueMicrotask(() => p.store.hide());
  await settle();
  assert.equal(p.store.open, false);
  assert.equal(p.key('Enter'), false);
  // Closed before its read arrives: the late answer does not bring it back.
  const q = panel();
  q.store.show();
  q.key('Escape');
  q.loads[0]!(shelf(13));
  await settle();
  assert.equal(q.store.open, false);
  assert.equal(q.key('Enter'), false);
}

// A re-read that changes the rows keeps the highlight on what the player chose, not on its number.
{
  const cat = { id: 'pet_cat', name: 'Cat', price: 5, owned: false };
  const more = shelf(13, { items: [cat, bull] });
  // On the last row: it stays on the last row when a pet is added.
  const p = panel();
  p.store.show();
  p.loads[0]!(shelf(13));
  await settle();
  p.key('Enter');
  p.key('Enter');
  p.buys[0]!({ ok: false, text: buyErrorText('rate_limited') });
  await settle();
  p.key('ArrowDown');
  p.loads[1]!(more);
  await settle();
  assert.deepEqual([p.rows().length, p.at()], [3, 2]);
  p.key('Enter');
  assert.equal(p.store.open, false, 'Enter steps back and arms nothing');
  // On a pet waiting for its second press: the press stays with that pet when a row is added above it.
  const q = panel();
  q.store.show();
  q.loads[0]!(shelf(13));
  await settle();
  q.key('Enter');
  q.key('Enter');
  q.buys[0]!({ ok: false, text: buyErrorText('rate_limited') });
  await settle();
  q.key('Enter');
  q.loads[1]!(more);
  await settle();
  assert.deepEqual([q.at(), q.rows()[0], q.rows()[1]], [1, '1  Cat5 Tickets', '2  Pepe BullConfirm · 10 Tickets']);
  q.key('Enter');
  assert.deepEqual(q.asked, [['pet_pepe_bull', 10], ['pet_pepe_bull', 10]]);
  // The highlighted pet left the shelf: nothing is armed and the line says what the shelf is now.
  const r = panel();
  r.store.show();
  r.loads[0]!(shelf(13));
  await settle();
  r.key('Enter');
  r.key('Enter');
  r.buys[0]!({ ok: false, text: buyErrorText('unknown_item') });
  await settle();
  r.key('Enter');
  r.loads[1]!(shelf(13, { items: [cat] }));
  await settle();
  assert.deepEqual([r.rows()[0], r.line()], ['1  Cat5 Tickets', STORE_BROWSE]);
  r.key('Enter');
  assert.equal(r.buys.length, 1, 'that press only arms the pet now on the row');
}

// Reopened while buying, and the re-read finds the shelf emptied: the refusal is said over it.
{
  const p = panel();
  p.store.show();
  p.loads[0]!(shelf(13));
  await settle();
  p.key('Enter');
  p.key('Enter');
  p.key('Escape');
  p.store.show();
  p.loads[1]!(shelf(13));
  await settle();
  assert.equal(p.line(), STORE_BROWSE);
  p.buys[0]!({ ok: false, text: 'x' });
  await settle();
  p.loads[2]!(shelf(13, { items: [] }));
  await settle();
  assert.deepEqual([p.rows(), p.line()], [["1  That's all."], 'x']);
}

// While a purchase is out nothing else is chosen, but the last row still steps back like Esc.
{
  const p = panel();
  p.store.show();
  p.loads[0]!(shelf(13));
  await settle();
  p.key('Enter');
  p.key('Enter');
  p.key('ArrowDown');
  assert.equal(p.at(), 0, 'the highlight stays put');
  p.row(1).click();
  assert.equal(p.store.open, false, 'a click on the last row steps back');
  p.store.show();
  p.loads[1]!(shelf(13));
  await settle();
  assert.match(p.rows()[0]!, /Buying…/);
  p.key('Digit2');
  assert.equal(p.store.open, false, 'so does its number');
  // On a reopened shelf that is still loading, the only row is the way back.
  p.store.show();
  assert.deepEqual(p.rows(), ["1  That's all."]);
  p.key('Enter');
  assert.equal(p.store.open, false);
  assert.equal(p.buys.length, 1);
}

// The wait for the answer ran out, the refresh still shows the pet for sale, and then the server
// finishes the purchase after all: the shelf shows it, as if the answer had come in time.
const silent = 'The hub server is not answering. Try again in a moment.';
const lateAnswer = () => {
  let land!: (value: Bought | null) => void;
  let fail!: () => void;
  const late = new Promise<Bought | null>((resolve, reject) => { land = resolve; fail = () => reject(new Error('late broke')); });
  return { late, land, fail };
};
{
  const p = panel();
  const slow = lateAnswer();
  p.store.show();
  p.loads[0]!(shelf(13));
  await settle();
  p.key('Enter');
  p.key('Enter');
  p.buys[0]!({ ok: false, text: silent, late: slow.late });
  await settle();
  p.loads[1]!(shelf(13));
  await settle();
  assert.deepEqual([p.purse(), p.rows()[0], p.line()], ['13 Tickets', '1  Pepe Bull10 Tickets', silent]);
  p.key('Enter');
  assert.match(p.rows()[0]!, /Confirm/, 'a first press made in the meantime');
  slow.land(paid);
  await settle();
  assert.deepEqual([p.purse(), p.rows()[0], p.line(), p.bought], ['3 Tickets', '1  Pepe BullOwned', boughtLine(bull), [['pet_pepe_bull', true]]]);
  p.key('ArrowDown');
  assert.equal(p.line(), boughtLine(bull), 'that first press is gone with the purchase: moving on has nothing to take back');
  p.key('ArrowUp');
  p.key('Enter');
  assert.equal(p.buys.length, 1);
  // The late answer beats the refresh: the refresh is from before it and is dropped.
  const q = panel();
  const slower = lateAnswer();
  q.store.show();
  q.loads[0]!(shelf(13));
  await settle();
  q.key('Enter');
  q.key('Enter');
  q.buys[0]!({ ok: false, text: silent, late: slower.late });
  await settle();
  slower.land(paid);
  await settle();
  q.loads[1]!(shelf(13));
  await settle();
  assert.deepEqual([q.purse(), q.rows()[0], q.line()], ['3 Tickets', '1  Pepe BullOwned', boughtLine(bull)]);
}

// A retry takes over from the late answer: the purchase is reported once, by the retry.
{
  const p = panel();
  const slow = lateAnswer();
  p.store.show();
  p.loads[0]!(shelf(13));
  await settle();
  p.key('Enter');
  p.key('Enter');
  p.buys[0]!({ ok: false, text: silent, late: slow.late });
  await settle();
  p.key('Enter');
  p.key('Enter');
  assert.equal(p.buys.length, 2);
  slow.land(paid);
  await settle();
  assert.deepEqual([p.bought, p.rows()[0]], [[], '1  Pepe BullBuying…'], 'the retry is the one being waited on');
  p.buys[1]!(paid);
  await settle();
  assert.deepEqual([p.bought, p.rows()[0], p.line()], [[['pet_pepe_bull', true]], '1  Pepe BullOwned', boughtLine(bull)]);
}

// The refresh already showed the pet owned, and then the late answer comes: the purchase is
// reported as it would have been in time, whichever of the two the server answers first.
{
  const p = panel();
  const slow = lateAnswer();
  p.store.show();
  p.loads[0]!(shelf(13));
  await settle();
  p.key('Enter');
  p.key('Enter');
  p.buys[0]!({ ok: false, text: silent, late: slow.late });
  await settle();
  p.loads[1]!(ownedShelf);
  await settle();
  assert.equal(p.line(), ownedLine(bull));
  slow.land(paid);
  await settle();
  assert.deepEqual([p.line(), p.bought, p.announced], [boughtLine(bull), [['pet_pepe_bull', true]], []]);
}

// The late answer finds the shelf closed, or closed and reopened: the pet is owned, not put out
// to follow, and the player is told where it is.
{
  const p = panel();
  const slow = lateAnswer();
  p.store.show();
  p.loads[0]!(shelf(13));
  await settle();
  p.key('Enter');
  p.key('Enter');
  p.buys[0]!({ ok: false, text: silent, late: slow.late });
  await settle();
  p.key('Escape');
  slow.land(paid);
  await settle();
  assert.deepEqual([p.bought, p.announced], [[['pet_pepe_bull', false]], [landedLine(bull)]]);
  const q = panel();
  const slower = lateAnswer();
  q.store.show();
  q.loads[0]!(shelf(13));
  await settle();
  q.key('Enter');
  q.key('Enter');
  q.buys[0]!({ ok: false, text: silent, late: slower.late });
  await settle();
  q.key('Escape');
  q.store.show();
  q.loads[2]!(shelf(13));
  await settle();
  slower.land(paid);
  await settle();
  assert.equal(q.loads.length, 4, 'the reopened shelf is read again');
  q.loads[3]!(ownedShelf);
  await settle();
  assert.deepEqual([q.purse(), q.rows()[0], q.line(), q.bought, q.announced], ['3 Tickets', '1  Pepe BullOwned', landedLine(bull), [['pet_pepe_bull', false]], []]);
}

// A late answer that never comes, or breaks, changes nothing.
{
  for (const end of ['null', 'break'] as const) {
    const p = panel();
    const slow = lateAnswer();
    p.store.show();
    p.loads[0]!(shelf(13));
    await settle();
    p.key('Enter');
    p.key('Enter');
    p.buys[0]!({ ok: false, text: silent, late: slow.late });
    await settle();
    p.loads[1]!(shelf(13));
    await settle();
    if (end === 'null') slow.land(null);
    else slow.fail();
    await settle();
    assert.deepEqual([p.purse(), p.rows()[0], p.line(), p.bought], ['13 Tickets', '1  Pepe Bull10 Tickets', silent, []]);
  }
}

// A refusal for a request from an earlier visit, with a first press made on the reopened shelf
// before its refresh answers: the line keeps asking for the second press.
{
  const p = panel();
  p.store.show();
  p.loads[0]!(shelf(13));
  await settle();
  p.key('Enter');
  p.key('Enter');
  p.key('Escape');
  p.store.show();
  p.loads[1]!(shelf(13));
  await settle();
  p.buys[0]!({ ok: false, text: buyErrorText('rate_limited') });
  await settle();
  p.key('Enter');
  assert.equal(p.line(), confirmLine(bull));
  p.loads[2]!(shelf(13));
  await settle();
  assert.deepEqual([p.rows()[0], p.line()], ['1  Pepe BullConfirm · 10 Tickets', confirmLine(bull)]);
}

// Two pets on the shelf: buying the second does not drop a late answer for the first.
{
  const cat = { id: 'pet_cat', name: 'Cat', price: 2, owned: false };
  const both = (tickets: number): StoreState => ({ items: [bull, cat], tickets, buyingEnabled: true });
  const p = panel();
  const slow = lateAnswer();
  p.store.show();
  p.loads[0]!(both(13));
  await settle();
  p.key('Enter');
  p.key('Enter');
  p.buys[0]!({ ok: false, text: silent, late: slow.late });
  await settle();
  p.loads[1]!(both(13));
  await settle();
  p.key('ArrowDown');
  p.key('Enter');
  p.key('Enter');
  assert.deepEqual(p.asked, [['pet_pepe_bull', 10], ['pet_cat', 2]]);
  slow.land(paid);
  await settle();
  assert.deepEqual([p.rows()[0], p.rows()[1], p.bought], ['1  Pepe BullOwned', '2  CatBuying…', [['pet_pepe_bull', true]]]);
  p.buys[1]!({ ok: true, tickets: 1, owned: ['pet_pepe_bull', 'pet_cat'] });
  await settle();
  assert.deepEqual([p.purse(), p.rows()[1], p.bought], ['1 Ticket', '2  CatOwned', [['pet_pepe_bull', true], ['pet_cat', true]]]);
}

// The retry answered first and bought the pet: the late answer to the first try adds nothing.
{
  const p = panel();
  const slow = lateAnswer();
  p.store.show();
  p.loads[0]!(shelf(13));
  await settle();
  p.key('Enter');
  p.key('Enter');
  p.buys[0]!({ ok: false, text: silent, late: slow.late });
  await settle();
  p.key('Enter');
  p.key('Enter');
  p.buys[1]!(paid);
  await settle();
  slow.land(paid);
  await settle();
  assert.deepEqual([p.bought, p.line(), p.announced], [[['pet_pepe_bull', true]], boughtLine(bull), []]);
}

// The retry failed too, and the refresh after it was from before the server finished: the late
// answer to the first try is still shown.
{
  const p = panel();
  const slow = lateAnswer();
  p.store.show();
  p.loads[0]!(shelf(13));
  await settle();
  p.key('Enter');
  p.key('Enter');
  p.buys[0]!({ ok: false, text: silent, late: slow.late });
  await settle();
  p.key('Enter');
  p.key('Enter');
  p.buys[1]!({ ok: false, text: silent });
  await settle();
  assert.equal(p.loads.length, 3);
  p.loads[2]!(shelf(13));
  await settle();
  assert.deepEqual([p.rows()[0], p.line()], ['1  Pepe Bull10 Tickets', silent]);
  slow.land(paid);
  await settle();
  assert.deepEqual([p.purse(), p.rows()[0], p.line(), p.bought], ['3 Tickets', '1  Pepe BullOwned', boughtLine(bull), [['pet_pepe_bull', true]]]);
}

// Reopened while the request was out, the wait ran out, and the refresh showed the pet owned:
// the late answer still reports the purchase, as it does when it comes before the refresh.
{
  const p = panel();
  const slow = lateAnswer();
  p.store.show();
  p.loads[0]!(shelf(13));
  await settle();
  p.key('Enter');
  p.key('Enter');
  p.key('Escape');
  p.store.show();
  p.loads[1]!(shelf(13));
  await settle();
  p.buys[0]!({ ok: false, text: silent, late: slow.late });
  await settle();
  p.loads[2]!(ownedShelf);
  await settle();
  assert.equal(p.line(), ownedLine(bull));
  slow.land(paid);
  await settle();
  assert.equal(p.loads.length, 4);
  p.loads[3]!(ownedShelf);
  await settle();
  assert.deepEqual([p.bought, p.line(), p.announced], [[['pet_pepe_bull', false]], landedLine(bull), []]);
}

// A purchase lands on a reopened shelf and the read after it gets no answer: the shelf still
// says so, and marks the pet on what it was showing.
{
  const p = panel();
  p.store.show();
  p.loads[0]!(shelf(13));
  await settle();
  p.key('Enter');
  p.key('Enter');
  p.key('Escape');
  p.store.show();
  p.loads[1]!(shelf(13));
  await settle();
  p.buys[0]!(paid);
  await settle();
  p.loads[2]!(null);
  await settle();
  assert.deepEqual([p.purse(), p.rows()[0], p.line()], ['3 Tickets', '1  Pepe BullOwned', landedLine(bull)]);
  // The reopened shelf had not shown anything yet: it has no rows to mark, but says the news.
  const q = panel();
  q.store.show();
  q.loads[0]!(shelf(13));
  await settle();
  q.key('Enter');
  q.key('Enter');
  q.key('Escape');
  q.store.show();
  q.buys[0]!(paid);
  await settle();
  q.loads[1]!(shelf(13));
  q.loadFails[2]!();
  await settle();
  assert.deepEqual([q.purse(), q.rows(), q.line()], ['', ["1  That's all."], landedLine(bull)]);
  // A refusal with no read after it leaves the reopened shelf as it was.
  const r = panel();
  r.store.show();
  r.loads[0]!(shelf(13));
  await settle();
  r.key('Enter');
  r.key('Enter');
  r.key('Escape');
  r.store.show();
  r.loads[1]!(shelf(13));
  await settle();
  r.buys[0]!({ ok: false, text: buyErrorText('rate_limited') });
  await settle();
  r.loads[2]!(null);
  await settle();
  assert.deepEqual([r.rows()[0], r.line()], ['1  Pepe Bull10 Tickets', STORE_BROWSE]);
}

console.log('sprotel-store ok');
