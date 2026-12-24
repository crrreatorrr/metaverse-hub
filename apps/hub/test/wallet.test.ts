// B1: Wallet tab helpers. The offer is the largest multiple of 10 within balance and cap,
// retries reuse their key, and the game list matches the server's.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GAME_IDS, TICKETS_PER_VERSE, VERSE_DAILY_CAP } from '@metaverse/hub-sdk';
import {
  WALLET_CLOSED_TEXT,
  WALLET_GAMES,
  WALLET_OFFLINE_TEXT,
  WALLET_RATE_LINE,
  applyExchange,
  createExchangeKeys,
  createOpenSends,
  exchangeErrorText,
  exchangeOffer,
  offerLabel,
  serverAnswered,
  settleWhenAnswered,
  unconfirmedText,
  walletFromAnswer,
} from '../src/wallet';
import { HubSdkError } from '@metaverse/hub-sdk';
import { Tab, pageScript } from './support/login-page';

assert.deepEqual([TICKETS_PER_VERSE, VERSE_DAILY_CAP], [10, 50]);

// Offer: largest multiple of 10 within balance and today's cap.
assert.deepEqual(exchangeOffer(0, 50), { tickets: 0, verse: 0, blocked: 'need_tickets' });
assert.deepEqual(exchangeOffer(9, 50), { tickets: 0, verse: 0, blocked: 'need_tickets' });
assert.deepEqual(exchangeOffer(10, 50), { tickets: 10, verse: 1, blocked: 'none' });
assert.deepEqual(exchangeOffer(37, 50), { tickets: 30, verse: 3, blocked: 'none' });
assert.deepEqual(exchangeOffer(240, 50), { tickets: 240, verse: 24, blocked: 'none' });
assert.deepEqual(exchangeOffer(1000, 50), { tickets: 500, verse: 50, blocked: 'none' });
assert.deepEqual(exchangeOffer(1000, 20), { tickets: 200, verse: 20, blocked: 'none' });
assert.deepEqual(exchangeOffer(1000, 0), { tickets: 0, verse: 0, blocked: 'cap' });
assert.deepEqual(exchangeOffer(-5, -5), { tickets: 0, verse: 0, blocked: 'need_tickets' });
for (let balance = 0; balance <= 620; balance += 7) {
  for (const cap of [0, 1, 20, 50]) {
    const offer = exchangeOffer(balance, cap);
    assert.equal(offer.tickets % TICKETS_PER_VERSE, 0);
    assert.equal(offer.tickets, offer.verse * TICKETS_PER_VERSE);
    assert.ok(offer.tickets <= balance && offer.verse <= cap);
  }
}
assert.equal(offerLabel(exchangeOffer(240, 50)), 'Exchange 240 for 24 Verse');
assert.equal(offerLabel(exchangeOffer(5, 50)), 'Need 10 Tickets');
assert.equal(offerLabel(exchangeOffer(500, 0)), 'Daily cap reached');
assert.ok(WALLET_RATE_LINE.includes('10 Tickets = 1 Verse') && WALLET_RATE_LINE.includes('50 Verse'));

// Eight rows, the server's list and order: every SDK game id but Open World and Racer (no Tickets),
// and the Sproto Shooter wallet.
{
  const games = readFileSync(new URL('../../../server/modules/src/game_registry.gen.ts', import.meta.url), 'utf8');
  const server = [...games.matchAll(/\{ id: "([^"]+)", live: \w+, wallet: true,/g)].map((m) => m[1]);
  assert.deepEqual(WALLET_GAMES.map((game) => game.id), server);
  assert.deepEqual([...WALLET_GAMES.map((game) => game.id)].sort(), [...GAME_IDS.filter((id) => id !== 'sproto-open-world' && id !== 'sproto-racer'), 'sproto-shooter'].sort());
  assert.equal(WALLET_GAMES.length, 8);
}

// Answer → rows. Missing games read as empty wallets; junk is clamped.
{
  const state = walletFromAnswer({
    verse: 12,
    wallets: [
      { game: 'sproto-coop-battle', balance: 240, verseCapLeft: 26 },
      { game: 'nobu', balance: 15.9, verseCapLeft: 999 },
      { game: 'vcoin', balance: 5, verseCapLeft: 50 },
    ],
  });
  assert.equal(state.rows.length, 8);
  assert.deepEqual(state.rows.find((row) => row.game === 'sproto-coop-battle'), { game: 'sproto-coop-battle', label: 'Sproto Coop Battle', balance: 240, verseCapLeft: 26 });
  assert.deepEqual(state.rows.find((row) => row.game === 'nobu'), { game: 'nobu', label: 'NOBU: Saviour Dog', balance: 15, verseCapLeft: 50 });
  assert.equal(state.rows.find((row) => row.game === 'hpos10i')?.balance, 0);
  assert.equal(state.verse, 12);
  const after = applyExchange(state, 'sproto-coop-battle', { verse: 36, gained: 24, ticketsLeft: 0, verseCapLeft: 2 });
  assert.equal(after.verse, 36);
  assert.deepEqual(after.rows.find((row) => row.game === 'sproto-coop-battle'), { game: 'sproto-coop-battle', label: 'Sproto Coop Battle', balance: 0, verseCapLeft: 2 });
  assert.equal(after.rows.find((row) => row.game === 'nobu')?.balance, 15, 'other rows untouched');
  assert.equal(walletFromAnswer({}).rows.every((row) => row.balance === 0 && row.verseCapLeft === 50), true);
  // The hub_exchange flag: only an explicit true from the server opens the buttons.
  assert.equal(state.exchangeEnabled, false, 'a missing field keeps the exchange closed');
  assert.equal(walletFromAnswer({ exchangeEnabled: true }).exchangeEnabled, true);
  assert.equal(walletFromAnswer({ exchangeEnabled: 'yes' as unknown as boolean }).exchangeEnabled, false);
  assert.equal(applyExchange(walletFromAnswer({ exchangeEnabled: true }), 'nobu', { verse: 1, ticketsLeft: 0, verseCapLeft: 49 }).exchangeEnabled, true);
  assert.equal(exchangeErrorText('exchange_off'), WALLET_CLOSED_TEXT);
  const menu = readFileSync(new URL('../src/menu.ts', import.meta.url), 'utf8');
  assert.match(menu, /const closed = !walletState\.exchangeEnabled;/);
  assert.match(menu, /button\.disabled = closed \|\|/, 'a closed exchange disables every Exchange button');
}

// A retry reuses its key until the server answers; a new request after that gets a new key.
{
  let made = 0;
  const keys = createExchangeKeys(() => `key-${made += 1}`);
  const first = keys.keyFor('nobu', 100);
  assert.equal(keys.keyFor('nobu', 100), first, 'retry after a dropped connection: same key');
  assert.notEqual(keys.keyFor('nobu', 50), first, 'another amount is another request');
  assert.notEqual(keys.keyFor('sproto', 100), first, 'another game is another request');
  keys.settle('nobu', 100);
  assert.notEqual(keys.keyFor('nobu', 100), first, 'after an answer the next click is a new exchange');
  assert.equal(made, 4);
}

for (const code of ['exchange_off', 'verse_cap', 'insufficient_tickets', 'below_rate', 'rate_limited', 'anything_else']) {
  const text = exchangeErrorText(code);
  assert.ok(text.length > 10 && !text.includes('_'), text);
}

// A client-side timeout keeps the key, but the late answer settles it, so the same amount later
// is a new exchange instead of a replay of the old stored answer.
{
  assert.equal(serverAnswered(new HubSdkError('verse_cap', 'cap')), true);
  assert.equal(serverAnswered(new HubSdkError('timeout', 'slow', undefined, undefined, undefined, undefined, { timeoutMs: 15000 })), false, 'an SDK timeout is not an answer');
  assert.equal(serverAnswered(new HubSdkError('rpc_failed', 'bad gateway', 502)), false);
  // SRV-017: the hub's 2xx answer for a server failure, as SDK 0.15.0 and older SDKs read it.
  assert.equal(serverAnswered(new HubSdkError('rpc_failed', 'internal', 500)), false);
  assert.equal(serverAnswered(new HubSdkError('rpc_failed', 'internal')), false);
  assert.equal(serverAnswered(new TypeError('offline')), false);
  let made = 0;
  const keys = createExchangeKeys(() => `late-${made += 1}`);
  const key = keys.keyFor('nobu', 100);
  let land!: (value: { verse: number }) => void;
  const request = settleWhenAnswered(keys, 'nobu', 100, new Promise<{ verse: number }>((resolve) => { land = resolve; }));
  // The wallet's own timeout fires first: the key must survive for a retry.
  assert.equal(keys.keyFor('nobu', 100), key, 'still pending while the request is in flight');
  land({ verse: 10 });
  await request;
  await Promise.resolve();
  assert.notEqual(keys.keyFor('nobu', 100), key, 'the late success settled the stale key');

  const timedOut = createExchangeKeys(() => `t-${made += 1}`);
  const tkey = timedOut.keyFor('nobu', 100);
  await settleWhenAnswered(timedOut, 'nobu', 100, Promise.reject(new HubSdkError('timeout', 'slow'))).catch(() => undefined);
  await Promise.resolve();
  assert.equal(timedOut.keyFor('nobu', 100), tkey, 'an SDK timeout keeps the key for a replay');
  const refused = createExchangeKeys(() => `r-${made += 1}`);
  const rkey = refused.keyFor('nobu', 100);
  await settleWhenAnswered(refused, 'nobu', 100, Promise.reject(new HubSdkError('verse_cap', 'cap'))).catch(() => undefined);
  await Promise.resolve();
  assert.notEqual(refused.keyFor('nobu', 100), rkey, 'a refusal is an answer');
}

// A send that may have gone through. A refused login leaves the key for the retry, but nothing was done with it.
{
  const http401 = new HubSdkError('rpc_failed', 'Auth token invalid', 401);
  const lost = [new TypeError('offline'), new HubSdkError('timeout', 'slow'), new HubSdkError('rpc_failed', 'bad gateway', 502), new SyntaxError('html')];
  const refused = [http401, new HubSdkError('unauthorized', 'unauthorized'), new HubSdkError('verse_cap', 'cap')];
  const sends = createOpenSends();
  const send = (key: string, error: Error) => sends.watch(key, Promise.reject(error)).catch(() => undefined);
  for (const [at, error] of refused.entries()) {
    await send(`refused-${at}`, error);
    assert.equal(sends.has(`refused-${at}`), false, String(error));
  }
  for (const [at, error] of lost.entries()) {
    await send(`lost-${at}`, error);
    await send(`lost-${at}`, http401);
    assert.equal(sends.has(`lost-${at}`), true, `${error}, then a refused login`);
  }
  assert.equal(sends.has('another key'), false);
  assert.equal(sends.answer('lost-0'), undefined);
  // It went through after all: the hub has said so, whatever became of the other sends.
  await sends.watch('lost-0', Promise.resolve({ verse: 1 }));
  assert.deepEqual(sends.answer('lost-0'), { verse: 1 });
  assert.equal(sends.has('lost-0'), true, 'and it does not count as nothing');
  // Still out, and then turned down after all.
  let fail!: (error: Error) => void;
  const slow = sends.watch('slow', new Promise<never>((_, reject) => { fail = reject; }));
  await send('slow', http401);
  assert.equal(sends.has('slow'), true, 'still with the hub');
  fail(new HubSdkError('insufficient_tickets', 'no'));
  await slow.catch(() => undefined);
  assert.equal(sends.has('slow'), false, 'nothing was taken');
  assert.equal(unconfirmedText('exchange', false), 'The hub has not confirmed the exchange yet. Sign in again, then try again. You will not pay twice.');
  assert.equal(unconfirmedText('purchase', true), 'The hub has not confirmed the purchase yet. Try again. You will not pay twice.');
}

// The Wallet tab itself, on the small DOM of the login page. The exchange fails and the hub does not send the balances either:
// the sentence says "Try again", so the button for the same offer stays.
{
  const tab = new Tab(undefined, await pageScript(`
import { createMenu } from './menu';
const nothing = () => undefined;
globalThis.makeMenu = (wallet) => createMenu({
  look: () => ({ character: 'king', name: '', staff: 'none', aura: 'none' }), sims: () => ({ list: [], speed: 1 }), simAct: () => '', moveStick: () => 'left',
  // The Items tab asks for its store. A hub without items: it stays hidden.
  items: { access: { supported: false }, onChange: nothing },
  games: [], deployablePets: [], hiddenRelics: () => [], onOpen: nothing, onClose: nothing, lastGame: nothing, invertLook: nothing, otherPetsHidden: nothing, activePet: nothing, ...wallet,
});`));
  await tab.open();
  const balances = { rows: [{ game: 'nobu', label: 'NOBU', balance: 14, verseCapLeft: 9 }], verse: 3, exchangeEnabled: true };
  let state: typeof balances | null = balances;
  const asked: unknown[] = [];
  const menu = (globalThis as unknown as { makeMenu(wallet: object): { show(tab: string): void } }).makeMenu({
    loadWallet: async () => state,
    exchangeTickets: async (...offer: unknown[]) => { asked.push(offer); return { ok: false, text: 'Try again.' }; },
  });
  menu.show('wallet');
  await tab.settle();
  const part = (name: string) => tab.root.all().filter((node) => node.className.split(' ').includes(name));
  const exchange = async () => { part('wallet-exchange')[0]!.emit('click'); await tab.settle(); };
  assert.deepEqual(part('wallet-exchange').map((node) => node.visibleText), ['Exchange 10 for 1 Verse']);
  state = null;
  await exchange();
  assert.equal(part('wallet-status')[0]!.visibleText, 'Try again.', 'why it failed stays up');
  assert.deepEqual(part('wallet-exchange').map((node) => [node.visibleText, node.disabled]), [['Exchange 10 for 1 Verse', false]]);
  await exchange();
  assert.deepEqual(asked, [['nobu', 10], ['nobu', 10]], 'the same offer, so the same key');
  // Opened again without an answer, the tab shows no old balances.
  menu.show('wallet');
  await tab.settle();
  assert.deepEqual([part('wallet-exchange').length, part('wallet-status')[0]!.visibleText], [0, WALLET_OFFLINE_TEXT]);
}

console.log('wallet ok');
