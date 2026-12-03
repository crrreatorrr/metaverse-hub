// Sprotel's shelf in the Bar: what pets.store lists, the two-press purchase, and the lines he says.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  STORE_OPEN_LINE,
  buyErrorText,
  confirmLine,
  itemStatus,
  priceLabel,
  shortLine,
  storeFromAnswer,
  storeHelp,
  storeKey,
  ticketsText,
  type StoreState,
} from '../src/v2/sprotel-store';
import { TICKET_PET_PRICES, ticketPriceLine } from '../src/v2/store-info';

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
  const server = readFileSync(new URL('../../../server/modules/src/pets.ts', import.meta.url), 'utf8');
  assert.match(server, /\{ id: "pet_pepe_bull", relic: "", live: false, backfill: false, store: true \}/, 'the bull is a store pet with no free flag');
  assert.match(server, /var DEFAULT_PET = "pet_starter";/);
}

console.log('sprotel-store ok');
