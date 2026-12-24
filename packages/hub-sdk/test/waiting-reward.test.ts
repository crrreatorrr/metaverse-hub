// `rewardWaits(error)` tells a game whether the SDK keeps a refused reward and sends it later. Each case is checked
// against what the SDK then does: at the next visit the same key is sent again, or it is not.
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { createMockHub, type MockFailure } from '../src/entry/mock';
import { HubSdkError, createHubSdk, rewardWaits, waitingText, type HubSdk } from '../src/index';
import { resetOutboxHandle } from '../src/live';

const realWarn = console.warn;
console.warn = () => undefined;

const NOT_ANSWERED = 'The hub did not answer. Your Marina Anchor is saved and will be sent again.';
const SIGN_IN = 'Your Marina Anchor is saved. Sign in to receive it.';
const refusal = (error: string, status?: number): MockFailure => ({ error, ...(status ? { status } : {}) });
const caught = (work: Promise<unknown>): Promise<unknown> => work.then(() => assert.fail('it was not refused'), (error: unknown) => error);

const CALLS = {
  'session.event': (sdk: HubSdk) => sdk.reportEvent('coop.stage_clear', { stage: 1 }, 'reward'),
  'tickets.earn': (sdk: HubSdk) => sdk.earnTickets(5, 'level_end', 'reward'),
} as const;

const CASES: [name: string, how: MockFailure, waits: boolean, text?: string][] = [
  ['no network', 'offline', true, NOT_ANSWERED],
  ['the answer was lost', 'lost_answer', true, NOT_ANSWERED],
  ['timeout', 'timeout', true, NOT_ANSWERED],
  ['maintenance', refusal('maintenance'), true, NOT_ANSWERED],
  ['maintenance as HTTP 503', refusal('maintenance', 503), true, NOT_ANSWERED],
  ['a server failure', refusal('rpc_failed', 500), true, NOT_ANSWERED],
  ['the session is over', 'session_closed', true, SIGN_IN],
  ['replaced by a newer session', refusal('session_superseded'), true, SIGN_IN],
  ['the amount is over the rule', refusal('amount_over_rule'), false],
  ['the key was used for something else', refusal('idempotency_mismatch'), false],
  ['the daily cap is full', refusal('daily_ticket_cap'), false],
  ['a page of a server-only game', refusal('server_reason'), false],
];

for (const [rpc, send] of Object.entries(CALLS)) {
  const game = rpc === 'session.event' ? 'sproto-coop-battle' : 'hpos10i';
  for (const [name, how, waits, text] of CASES) {
    const at = `${rpc}: ${name}`;
    Object.defineProperty(globalThis, 'indexedDB', { value: new IDBFactory(), configurable: true });
    resetOutboxHandle();
    const hub = createMockHub();
    const page = hub.page(game, { hash: await hub.enter(game) });
    const sdk = createHubSdk(page.env);
    await sdk.init(game);
    hub.fail(rpc, how);
    const error = await caught(send(sdk));
    assert.equal(rewardWaits(error), waits, at);
    if (text) assert.equal(waitingText('Marina Anchor', error), text, at);

    const before = hub.calls(rpc).length;
    await createHubSdk(page.reload(await hub.enter(game)).env).init(game);
    const later = hub.calls(rpc).slice(before);
    assert.equal(later.length, waits ? 1 : 0, `${at}: sent again at the next visit`);
    if (waits) assert.equal(later[0]!.body.key, 'reward', at);
  }
}

// After the end of the session was noticed, a reward is not even tried, and still waits. A purchase does not.
{
  const hub = createMockHub();
  const sdk = createHubSdk(hub.page('hpos10i', { hash: await hub.enter('hpos10i') }).env);
  await sdk.init('hpos10i');
  await hub.enter('hpos10i');
  await caught(sdk.earnTickets(5, 'level_end', 'first'));
  const reward = await caught(sdk.earnTickets(5, 'level_end', 'second'));
  const purchase = await caught(sdk.exchange(1, 'third'));
  assert.deepEqual([rewardWaits(reward), rewardWaits(purchase)], [true, false]);
  assert.deepEqual([(reward as HubSdkError).details!.queued, (purchase as HubSdkError).details!.queued], [true, false]);
}

// Without `queued` the rule of the outbox decides: a session that is over is no final refusal.
assert.equal(rewardWaits(new HubSdkError('session_closed', 'over')), true);
assert.equal(rewardWaits(new HubSdkError('session_closed', 'over', undefined, undefined, undefined, undefined, { queued: false })), false);
// What the SDK itself refuses was never stored.
{
  const hub = createMockHub();
  const sdk = createHubSdk(hub.page('hpos10i', { hash: await hub.enter('hpos10i') }).env);
  await sdk.init('hpos10i');
  for (const work of [sdk.earnTickets(0, 'level_end', 'k'), sdk.earnTickets(5, 'level_end', ''), sdk.reportEvent('x', [] as never, 'k')]) {
    assert.equal(rewardWaits(await caught(work)), false);
  }
}

console.warn = realWarn;
console.log('hub-sdk waiting reward tests ok');
