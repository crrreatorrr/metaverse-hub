// The login ends elsewhere while friends and parties are open in the plaza: openSocial() of core/shell.ts as it
// stands there, with the calls it gives the screens.
import assert from 'node:assert/strict';
import { loginRefused } from '../src/auth';
import { codeOf } from '../src/social/texts';
import type { HubAnswer } from './support/hub-backend';
import { PlazaTab } from './support/open-plaza';

const REFRESH = 'session/refresh';
const REFUSED: HubAnswer[] = [{ status: 401, body: { code: 16, message: 'Auth token invalid' } }, { error: 'unauthorized' } as unknown as HubAnswer];
const BEAT: HubAnswer = { status: 200, body: { rev: 1 } };
const token = (tab: PlazaTab) => (JSON.parse(tab.local.getItem('hub:account') ?? '{}') as { token?: string }).token;
const code = (error: unknown) => (error as { code?: string }).code;

async function kenji(): Promise<PlazaTab> {
  const tab = new PlazaTab();
  tab.local.setItem('hub:account', await tab.backend.account('kenji').stored());
  await tab.open();
  await tab.plaza.ready();
  return tab;
}
const beat = (tab: PlazaTab) => tab.plaza.social('social.beat', {});
const beats = (tab: PlazaTab) => tab.backend.count('social.beat');

for (const refused of REFUSED) {
  // The login can be renewed: the call goes out again with the new one, and the heartbeat hears nothing of it.
  const tab = await kenji();
  const old = token(tab);
  tab.backend.next('social.beat', refused, BEAT);
  assert.deepEqual(await beat(tab), { rev: 1 });
  assert.equal(beats(tab), 2);
  assert.notEqual(token(tab), old);
  assert.equal(tab.backend.tokens.at(-1), token(tab));
  assert.equal(tab.pages, 1);
}
{
  // Three calls refused at the same time: one renewal.
  const tab = await kenji();
  const before = tab.backend.count(REFRESH);
  tab.backend.next('social.beat', REFUSED[0]!, REFUSED[0]!, REFUSED[0]!, BEAT, BEAT, BEAT);
  assert.deepEqual(await Promise.all([beat(tab), beat(tab), beat(tab)]), [{ rev: 1 }, { rev: 1 }, { rev: 1 }]);
  assert.equal(tab.backend.count(REFRESH), before + 1);
}
{
  // Still refused with the new login: once more, not for ever.
  const tab = await kenji();
  tab.backend.next('social.beat', REFUSED[0]!, REFUSED[0]!, BEAT);
  await assert.rejects(beat(tab), (error) => (error as { status?: number }).status === 401);
  assert.equal(beats(tab), 2);
}
{
  // Any other refusal is not about the login.
  const tab = await kenji();
  const before = tab.backend.count(REFRESH);
  tab.backend.next('social.beat', { error: 'rate_limited' });
  await assert.rejects(beat(tab), (error) => code(error) === 'rate_limited');
  assert.deepEqual([beats(tab), tab.backend.count(REFRESH)], [1, before]);
}
{
  // Also while another call waits for a new login: this one is not sent again with it.
  const tab = await kenji();
  tab.backend.next('social.beat', REFUSED[0]!, { error: 'rate_limited' }, BEAT, BEAT);
  const [first, second] = await Promise.allSettled([beat(tab), beat(tab)]);
  assert.deepEqual([first.status, second.status === 'rejected' && code(second.reason), beats(tab)], ['fulfilled', 'rate_limited', 3]);
}
{
  // The login is over: the log-in form after one load, as in a portal.
  const tab = await kenji();
  tab.backend.endLogins('kenji');
  await assert.rejects(beat(tab));
  await tab.settle();
  assert.equal(tab.pages, 2);
  assert.deepEqual(tab.alerts, ['Your session ended. Log in again.']);
}
{
  // Nobody knows whether it is over: the page stays. The heartbeat must not take it for the end, so the call fails as
  // without an answer, and the next one asks for a login again.
  const tab = await kenji();
  tab.backend.next('social.beat', REFUSED[0]!);
  tab.backend.next(REFRESH, 'offline');
  await assert.rejects(beat(tab), (error) => codeOf(error) === 'network' && !loginRefused(error));
  assert.equal(tab.pages, 1);
  tab.backend.next('social.beat', REFUSED[0]!, BEAT);
  assert.deepEqual(await beat(tab), { rev: 1 });
}
console.log('social renewal OK');
