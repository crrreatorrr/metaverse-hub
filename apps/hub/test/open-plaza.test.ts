// A player stands in the open plaza when their login ends on another device: a password reset, or the
// account is deleted. The stored token has hours left, so only the hub knows. The next portal finds out.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { HubAnswer } from './support/hub-backend';
import { GAME, HUB } from './support/login-page';
import { PlazaTab } from './support/open-plaza';

const ENDED = 'Your session ended. Log in again.';
const NOT_OPENED = 'Could not open NOBU.';
const REFRESH = 'session/refresh';
const REFUSED: HubAnswer = { status: 401, body: { code: 16, message: 'Auth token invalid' } };

const remembered = (tab: PlazaTab) => JSON.parse(tab.local.getItem('hub:account') ?? '{}') as { token?: string; username?: string };
const expiry = (token: string): number => (JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()) as { exp: number }).exp;
/** Hours, not minutes: nothing renews this token by itself. */
function lastsLong(tab: PlazaTab): void {
  assert.ok(expiry(remembered(tab).token!) - Date.now() / 1000 > 3_600);
}

/** The clock stands 200 s before the end of the token: the plaza renews it by itself now. */
async function lastMinutes(token: string, run: () => Promise<void>): Promise<void> {
  const clock = Date.now;
  const late = expiry(token) * 1000 - 200_000 - clock();
  Date.now = () => clock() + late;
  try {
    await run();
  } finally {
    Date.now = clock;
  }
}

/** The log-in form of a player whose login is over: the name, the reason, and one page load to get there. */
function assertEnded(tab: PlazaTab, name = ''): void {
  assert.equal(tab.pages, 2, name);
  assert.deepEqual(tab.alerts, [ENDED], name);
  assert.equal(tab.field('Username').value, 'kenji', name);
  assert.ok(tab.buttons.includes('Log in'), `${name}: the log-in form, not the one to sign up`);
  assert.equal(tab.local.getItem('hub:account'), null, name);
}

/** What the plaza leaves for the next page when kenji's login is over. */
function noteEnded(tab: PlazaTab): void {
  tab.session.setItem('hub:session-ended', JSON.stringify({ userId: tab.backend.account('kenji').userId, username: 'kenji' }));
}

/** The form of a browser that knows nobody: no name, no sentence. */
function assertNobody(tab: PlazaTab, name: string): void {
  assert.deepEqual(tab.alerts, [], name);
  assert.equal(tab.field('Username').value, '', name);
  assert.ok(tab.field('Backup email'), `${name}: the form to sign up`);
}

function signOutElsewhere(tab: PlazaTab): void {
  tab.signOutInAnotherTab(tab.backend.account('kenji').userId);
  assert.equal(tab.local.getItem('hub:account'), null);
}

/** Kenji in the open plaza. */
async function kenji(hash = ''): Promise<PlazaTab> {
  const tab = new PlazaTab();
  tab.local.setItem('hub:account', await tab.backend.account('kenji').stored());
  await tab.open(hash);
  await tab.plaza.ready();
  assert.ok(tab.text.includes('Welcome back, kenji'));
  assert.equal(tab.pages, 1);
  lastsLong(tab);
  return tab;
}

{
  // The harness itself: a portal opens its game.
  const tab = await kenji();
  await tab.enter();
  assert.match(tab.left ?? '', /^https:\/\/play\.hub\.test\/nobu\/#t=/);
}

for (const how of [REFUSED, { error: 'unauthorized' }]) {
  // The login can be renewed: nobody loads anything, and the next try uses the new one.
  const tab = await kenji();
  const old = remembered(tab).token;
  const refreshes = tab.backend.count(REFRESH);
  tab.backend.next('portal.enter', how);
  await tab.enter();
  assert.equal(tab.pages, 1, 'the same page');
  assert.equal(tab.url, HUB);
  assert.equal(tab.backend.count(REFRESH), refreshes + 1);
  assert.equal(tab.plaza.hint, `${NOT_OPENED} Try again.`);
  assert.equal(tab.plaza.busy, false);
  const now = remembered(tab).token;
  assert.notEqual(now, old);
  assert.equal(await tab.plaza.token(), now, 'the socket, the wallet and the rest ask for the login here');
  await tab.enter();
  assert.equal(tab.backend.tokens.at(-1), now, 'the second try goes out with the new login');
  assert.ok(tab.left?.startsWith(`${GAME}#t=`));
  assert.equal(tab.backend.count(REFRESH), refreshes + 1);
}

{
  // The plaza has been open for two hours and has renewed the login once, as it always does. Then that one ends.
  const tab = await kenji();
  const first = remembered(tab).token!;
  await lastMinutes(first, async () => {
    const second = await tab.plaza.token();
    assert.notEqual(second, first);
    lastsLong(tab);
    tab.backend.next('portal.enter', REFUSED);
    await tab.enter();
    assert.equal(tab.pages, 1);
    assert.notEqual(remembered(tab).token, second, 'the refused login is the second one, not the one the page came with');
    await tab.enter();
    assert.equal(tab.backend.tokens.at(-1), remembered(tab).token);
    assert.ok(tab.left?.startsWith(`${GAME}#t=`));
  });
}

for (const hash of ['', '#from=nobu']) {
  // Another tab has switched to ada: this page is ada's from now on, with one load.
  const tab = await kenji(hash);
  tab.session.setItem('hub:trip', 'kenji’s trip');
  // A minute left: ada's own page renews it, and kenji's leaves it alone.
  tab.local.setItem('hub:account', await tab.backend.account('ada').stored(60));
  const refreshes = tab.backend.count(REFRESH);
  tab.backend.next('portal.enter', REFUSED);
  const { plaza } = tab;
  await tab.enter();
  assert.equal(plaza.busy, true, 'the page that leaves lets nobody start again');
  assert.equal(tab.pages, 2, 'one load, also when the look still says kenji');
  assert.equal(tab.backend.count(REFRESH), refreshes + 1);
  assert.equal(tab.url, `${HUB}${hash}`);
  assert.ok(tab.text.includes('Welcome back, ada'));
  assert.equal(remembered(tab).username, 'ada');
  assert.equal(tab.session.getItem('hub:trip'), null);
  await tab.plaza.ready();
  await tab.enter();
  assert.equal(tab.backend.tokens.at(-1), remembered(tab).token);
  assert.ok(tab.left?.startsWith(`${GAME}#t=`), 'and ada can play');
}

for (const hash of ['', '#from=nobu']) {
  // The login is over: the form, with the name and the reason, after one load.
  const tab = await kenji(hash);
  tab.local.setItem('hub.look.v1', 'kenji’s look');
  tab.backend.endLogins('kenji');
  const { plaza } = tab;
  await tab.enter();
  assertEnded(tab);
  assert.equal(plaza.busy, true, 'the page that leaves lets nobody start again');
  assert.equal(tab.url, `${HUB}${hash}`);
  await tab.settle();
  assert.equal(tab.pages, 2, 'nothing loads again by itself');

  await tab.type('Password', 'password1');
  await tab.press('Log in');
  assert.ok(tab.text.includes('Welcome back, kenji'));
  assert.equal(tab.pages, 2);
  assert.equal(tab.local.getItem('hub.look.v1'), 'kenji’s look');
  await tab.plaza.ready();
  await tab.enter();
  assert.ok(tab.left?.startsWith(`${GAME}#t=`));
}
{
  // The sentence and the name are for the next page only.
  const tab = await kenji();
  tab.backend.endLogins('kenji');
  await tab.enter();
  await tab.load();
  assert.deepEqual(tab.alerts, []);
  assert.equal(tab.field('Username').value, '');
}
{
  // Ada has logged in in another tab before that page loads: she is not told that a session ended, then or later.
  const tab = await kenji();
  const ada = await tab.backend.account('ada').stored();
  tab.backend.endLogins('kenji');
  await tab.enter();
  noteEnded(tab);
  tab.local.setItem('hub:account', ada);
  await tab.load();
  assert.ok(tab.text.includes('Welcome back, ada'));
  tab.local.removeItem('hub:account');
  await tab.load();
  assert.deepEqual(tab.alerts, []);
}

for (const [name, how] of [
  ['offline', 'offline'], ['silent', 'silent'], ['throttled', { status: 429, body: {} }], ['a 5xx', { status: 503, body: {} }],
  ['a proxy', { status: 403, body: '<html>Forbidden</html>' }],
] as const) {
  // Nobody knows whether the login is over: the error as before, and the login stays for the next try.
  const tab = await kenji();
  const stored = tab.local.getItem('hub:account');
  tab.backend.next('portal.enter', REFUSED);
  tab.backend.next(REFRESH, how);
  await tab.enter();
  assert.equal(tab.pages, 1, name);
  assert.equal(tab.plaza.hint, NOT_OPENED, name);
  assert.equal(tab.plaza.busy, false, name);
  assert.equal(tab.local.getItem('hub:account'), stored, name);
  await tab.enter();
  assert.ok(tab.left?.startsWith(`${GAME}#t=`), name);
}

for (const [name, how, hint] of [
  ['a closed game', { error: 'GATE_LOCKED' }, 'That door is locked.'],
  ['a 5xx', { status: 503, body: {} }, 'The hub server is not answering. Try again in a moment.'],
  ['offline', 'offline', 'The hub server is not answering. Try again in a moment.'],
] as const) {
  // Not about the login: nobody asks.
  const tab = await kenji();
  const refreshes = tab.backend.count(REFRESH);
  tab.backend.next('portal.enter', how);
  await tab.enter();
  assert.equal(tab.plaza.hint, hint, name);
  assert.equal(tab.backend.count(REFRESH), refreshes, name);
  assert.equal(tab.pages, 1, name);
}

for (const account of [false, true]) {
  // A guest has no login to renew, also when the browser remembers an account.
  const tab = new PlazaTab();
  const stored = account ? await tab.backend.account('kenji').stored() : null;
  await tab.open();
  await tab.press('Continue as guest');
  if (stored) tab.local.setItem('hub:account', stored);
  await tab.plaza.ready();
  tab.backend.next('portal.enter', REFUSED);
  await tab.enter();
  assert.equal(tab.pages, 1);
  assert.equal(tab.plaza.hint, NOT_OPENED);
  assert.equal(tab.backend.count(REFRESH), 0);
  assert.equal(tab.local.getItem('hub:account'), stored);
}

{
  // "Entering NOBU…" stays until the hub has said what is left of the login, so a second try cannot start a second page load.
  const tab = await kenji();
  tab.backend.endLogins('kenji');
  const answer = tab.backend.hold(REFRESH);
  const { done } = await tab.enterUntilHeld();
  assert.equal(tab.plaza.busy, true);
  assert.equal(tab.pages, 1);
  answer();
  await done;
  await tab.settle();
  assertEnded(tab);
}

for (const ended of [false, true]) {
  // The hub is slow to say what is left of the login. After 4 s the plaza is free again, and the answer counts for the next try.
  const tab = await kenji();
  const old = remembered(tab).token;
  if (ended) tab.backend.endLogins('kenji');
  else tab.backend.next('portal.enter', REFUSED);
  const answer = tab.backend.hold(REFRESH);
  await tab.plaza.enter();
  assert.equal(tab.backend.holding, 1, 'still no answer');
  assert.equal(tab.plaza.hint, NOT_OPENED);
  assert.equal(tab.plaza.busy, false);
  answer();
  await tab.settle();
  assert.equal(tab.pages, 1, 'a late answer loads nothing');
  if (ended) {
    await tab.enter();
    assertEnded(tab);
  } else {
    await tab.settle();
    assert.equal(tab.session.getItem('hub:session-ended'), null);
    assert.notEqual(remembered(tab).token, old);
    const refreshes = tab.backend.count(REFRESH);
    await tab.enter();
    assert.equal(tab.backend.tokens.at(-1), remembered(tab).token);
    assert.equal(tab.backend.count(REFRESH), refreshes);
    assert.ok(tab.left?.startsWith(`${GAME}#t=`));
  }
}

for (const next of ['loads the page again', 'signs out in another tab and loads the page again']) {
  // The same slow answer: the login is over. The player does not try again.
  const tab = await kenji();
  tab.backend.endLogins('kenji');
  const answer = tab.backend.hold(REFRESH);
  await tab.plaza.enter();
  answer();
  await tab.settle();
  assert.equal(tab.pages, 1);
  if (next !== 'loads the page again') signOutElsewhere(tab);
  await tab.load();
  if (next === 'loads the page again') assertEnded(tab, next);
  else assertNobody(tab, next);
}

for (const asks of ['the plaza by itself', 'a portal']) {
  // Kenji has signed out in another tab, and this one stayed open. It ends without saying who was here.
  const tab = await kenji();
  const { token } = remembered(tab);
  signOutElsewhere(tab);
  if (asks === 'a portal') {
    tab.backend.endLogins('kenji');
    await tab.enter();
  } else {
    await lastMinutes(token!, async () => {
      await assert.rejects(tab.plaza.token());
      await tab.settle();
    });
  }
  assert.equal(tab.pages, 2, asks);
  assertNobody(tab, asks);
}

for (const ended of [false, true]) {
  // Another tab of kenji's has renewed the login since, so the stored one is newer than the refused one. Is it good? The first try says so.
  const tab = await kenji();
  tab.local.setItem('hub:account', await tab.backend.account('kenji').stored());
  const refreshes = tab.backend.count(REFRESH);
  if (ended) tab.backend.endLogins('kenji');
  else tab.backend.next('portal.enter', REFUSED);
  await tab.enter();
  assert.equal(tab.backend.count(REFRESH), refreshes + 1);
  if (ended) assertEnded(tab, 'the first try tells');
  else assert.equal(tab.plaza.hint, `${NOT_OPENED} Try again.`);
}
{
  // Two tabs are refused at once. The other one's new login arrives first: this page takes it and asks no more.
  const tab = await kenji();
  tab.backend.next('portal.enter', REFUSED);
  const refreshes = tab.backend.count(REFRESH);
  const answer = tab.backend.hold(REFRESH);
  const { done } = await tab.enterUntilHeld();
  const others = await tab.backend.account('kenji').stored();
  tab.local.setItem('hub:account', others);
  answer();
  await done;
  assert.equal(tab.local.getItem('hub:account'), others, 'the other tab keeps its login');
  assert.equal(await tab.plaza.token(), remembered(tab).token);
  assert.equal(tab.plaza.hint, `${NOT_OPENED} Try again.`);
  assert.equal(tab.backend.count(REFRESH), refreshes + 1);
}

for (const asks of ['the wallet or the socket', 'a portal']) for (const hash of ['', '#from=nobu']) {
  // The last five minutes of the token: the plaza renews it by itself, and that is how it finds out.
  const tab = await kenji(hash);
  tab.backend.endLogins('kenji');
  const { plaza } = tab;
  await lastMinutes(remembered(tab).token!, async () => {
    if (asks === 'a portal') await plaza.enter();
    else await assert.rejects(plaza.token());
    await tab.settle();
    assertEnded(tab, asks);
    assert.equal(tab.url, `${HUB}${hash}`);
    assert.equal(plaza.busy, asks === 'a portal', 'nobody starts a second launch while the page leaves');
    await assert.rejects(plaza.token());
    await tab.settle();
    assert.equal(tab.pages, 2, 'the plaza asks again before it has gone, and loads nothing more');
  });
}
{
  // The same minutes, and another tab has switched to ada.
  const tab = await kenji();
  const { token } = remembered(tab);
  await lastMinutes(token!, async () => {
    tab.local.setItem('hub:account', await tab.backend.account('ada').stored());
    await assert.rejects(tab.plaza.token());
    await tab.settle();
    assert.equal(tab.pages, 2, 'one load, also when the look still says kenji');
    assert.ok(tab.text.includes('Welcome back, ada'));
  });
}
{
  // The same minutes without an answer: the login stays, and so does the page.
  const tab = await kenji();
  await lastMinutes(remembered(tab).token!, async () => {
    tab.backend.next(REFRESH, 'offline');
    await tab.enter();
    assert.equal(tab.pages, 1);
    assert.equal(tab.plaza.busy, false);
    await tab.enter();
    assert.ok(tab.left?.startsWith(`${GAME}#t=`));
  });
}
{
  // A guest signs up in another tab, so this device has a new guest now. The page loads again as that one, and nobody's session "ended".
  const tab = new PlazaTab();
  await tab.open();
  await tab.press('Continue as guest');
  await tab.plaza.ready();
  const token = await tab.plaza.token();
  await lastMinutes(token, async () => {
    const other = JSON.parse(await tab.backend.account('ada').stored()) as { token: string; refreshToken: string };
    tab.backend.next('authenticate/device', { status: 200, body: { token: other.token, refresh_token: other.refreshToken } });
    await assert.rejects(tab.plaza.token());
    await tab.settle();
    assert.equal(tab.pages, 2);
    assert.equal(tab.session.getItem('hub:guest'), '1');
    assert.deepEqual(tab.alerts, []);
  });
}
{
  // "Sign out" in those minutes finds out as well. The player asked to be signed out: that is what the page says, without their name.
  const tab = new PlazaTab();
  noteEnded(tab);
  tab.local.setItem('hub:look-owner', tab.backend.account('kenji').userId);
  tab.session.setItem('hub:signed-out-here', '1');
  await tab.open();
  assert.deepEqual(tab.alerts, ['You are signed out here. Close any open game tabs on this computer.']);
  assert.equal(tab.field('Username').value, '');
}
{
  // Storage is blocked: nothing can be left for the next page. One load, and the form for somebody new.
  const tab = await kenji();
  const blocked = (): never => { throw new Error('SecurityError'); };
  for (const store of [tab.local, tab.session]) Object.assign(store, { getItem: blocked, setItem: blocked, removeItem: blocked });
  tab.backend.endLogins('kenji');
  await tab.enter();
  assert.equal(tab.pages, 2);
  assert.deepEqual(tab.alerts, []);
  assert.ok(tab.field('Backup email'), 'the form to sign up');
}

for (const ended of [false, true]) {
  // The plaza opened without an answer from the hub, so with the stored login, and that one is dead: it has no session yet.
  const tab = new PlazaTab();
  tab.local.setItem('hub:account', await tab.backend.account('kenji').stored());
  if (ended) tab.backend.endLogins('kenji');
  tab.backend.next(REFRESH, 'offline');
  tab.backend.next('profile.get', REFUSED, REFUSED, REFUSED);
  await tab.open();
  await tab.plaza.ready();
  await tab.enter();
  assert.equal(tab.pages, ended ? 2 : 1);
  if (ended) {
    assert.deepEqual(tab.alerts, [ENDED]);
    assert.equal(tab.field('Username').value, 'kenji');
  } else {
    assert.equal(tab.plaza.hint, `${NOT_OPENED} Try again.`);
    await tab.enter();
    assert.equal(tab.backend.tokens.at(-1), remembered(tab).token);
    assert.ok(tab.left?.startsWith(`${GAME}#t=`), 'the session opens with the new login');
  }
}

// ---------- One answer to "where do the games live"
{
  const read = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
  assert.match(read('games.ts'), /export function playDomain\(\): string \| undefined \{[^}]*import\.meta\.env\.DEV\) return undefined;/);
  for (const file of ['signin.ts', 'core/shell.ts']) {
    assert.doesNotMatch(read(file), /function playDomain/, file);
    assert.match(read(file), /import \{[^}]*\bplayDomain\b[^}]*\} from '\.\.?\/(?:\.\.\/)?games';/, file);
  }
}
console.log('open plaza ok');
