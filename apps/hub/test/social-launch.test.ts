// The party goes to a game: travel() of core/shell.ts as it stands there, with a seat on the trip. A refusal
// belongs to the trip's card (src/social/trip.ts), not to the line at the bottom of the plaza.
import assert from 'node:assert/strict';
import { codeOf, refusalOf } from '../src/social/texts';
import type { HubAnswer } from './support/hub-backend';
import { GAME } from './support/login-page';
import { PlazaTab } from './support/open-plaza';

const REFRESH = 'session/refresh';
const REFUSED: HubAnswer = { status: 401, body: { code: 16, message: 'Auth token invalid' } };
const TICKET: HubAnswer = { status: 200, body: { ticket: 'party-ticket' } };
const TRIP = { game: 'nobu', travel: '00000000-0000-4000-8000-000000000001', confirm: false } as const;

const token = (tab: PlazaTab) => (JSON.parse(tab.local.getItem('hub:account') ?? '{}') as { token?: string }).token;
const asked = (tab: PlazaTab) => tab.backend.log.filter(({ call }) => call === 'portal.enter').at(-1)?.body;

async function kenji(): Promise<PlazaTab> {
  const tab = new PlazaTab();
  tab.local.setItem('hub:account', await tab.backend.account('kenji').stored());
  await tab.open();
  await tab.plaza.ready();
  return tab;
}
async function go(tab: PlazaTab, trip: Parameters<PlazaTab['plaza']['enterWithParty']>[0] = TRIP): Promise<unknown> {
  const refusal = await tab.plaza.enterWithParty(trip);
  await tab.settle();
  return refusal;
}

for (const confirm of [false, true]) {
  const tab = await kenji();
  tab.backend.next('portal.enter', TICKET);
  assert.equal(await go(tab, { ...TRIP, confirm }), undefined);
  assert.deepEqual(asked(tab), { game: 'nobu', ranked: false, travel: TRIP.travel, ...(confirm ? { confirm: true } : {}) });
  assert.ok(tab.left?.startsWith(`${GAME}#t=party-ticket`), tab.left ?? 'still here');
}
{
  // Without a party nothing of it is sent.
  const tab = await kenji();
  await tab.enter();
  assert.deepEqual(asked(tab), { game: 'nobu', ranked: false });
}
{
  // Not about the login: the card gets the refusal as it came, and the plaza is free again.
  const tab = await kenji();
  const refreshes = tab.backend.count(REFRESH);
  tab.backend.next('portal.enter', { error: 'travel_closed' });
  assert.equal(codeOf(await go(tab)), 'travel_closed');
  assert.equal(tab.plaza.hint, '');
  assert.equal(tab.plaza.busy, false);
  assert.equal(tab.backend.count(REFRESH), refreshes);
}
for (const how of [REFUSED, { error: 'unauthorized' }]) {
  // The login was renewed, so the card must not ask for a log-in. "Try again" goes out with the new one.
  const tab = await kenji();
  const old = token(tab);
  tab.backend.next('portal.enter', how, TICKET);
  assert.equal(refusalOf(codeOf(await go(tab))).act, 'again');
  assert.equal(tab.pages, 1);
  assert.equal(tab.plaza.busy, false);
  assert.notEqual(token(tab), old);
  assert.equal(await go(tab), undefined);
  assert.equal(tab.backend.tokens.at(-1), token(tab));
  assert.ok(tab.left?.startsWith(`${GAME}#t=party-ticket`));
}
{
  // The login is over: the log-in form after one load. The seat stays held meanwhile.
  const tab = await kenji();
  tab.backend.endLogins('kenji');
  assert.equal(await go(tab), undefined, 'the page is leaving: no card');
  assert.equal(tab.pages, 2);
  assert.deepEqual(tab.alerts, ['Your session ended. Log in again.']);
}
{
  // Nobody knows whether it is over: the card offers the log-in.
  const tab = await kenji();
  tab.backend.next('portal.enter', REFUSED);
  tab.backend.next(REFRESH, 'offline');
  assert.equal(refusalOf(codeOf(await go(tab))).act, 'signIn');
  assert.equal(tab.pages, 1);
  assert.equal(tab.plaza.busy, false);
}
console.log('social launch OK');
