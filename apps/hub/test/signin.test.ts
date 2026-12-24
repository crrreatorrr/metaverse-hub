// Signing in for a game (docs/contracts/sign-in-import.md §2, §6, §10), on the real page up to its login
// gate: hub/index.html, realms/plaza/entry.ts and everything it loads, against the SDK's mock hub.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { matureStep, parseSignIn, portalUrl, signInReturnUrl } from '../src/travel';
import { createHubBackend, type HubBackend } from './support/hub-backend';
import { GAME, HUB, Tab, entryFiles } from './support/login-page';

const STATE = 'aB3_-'.repeat(9).slice(0, 43);
const SIGN_IN = `#signin=nobu&state=${STATE}`;
const CANCELLED = `${GAME}#signin=cancelled&state=${STATE}`;
const PB = 'https://play.hub.test/peoples-bitcoin/';
const PB_SIGN_IN = `#signin=peoples-bitcoin&state=${STATE}`;
const NOTE = "Creating an account keeps a guest's Relics and Verse. Logging in to another account does not.";
const SILENT = 'The hub server is not answering. Try again in a moment.';
const MADE = 'Your account was created, but the log-in did not go through. Try again. It opens with the username and password you signed up with.';

/** A tab whose browser remembers kenji. */
async function kenji(backend: HubBackend = createHubBackend(), leftS?: number): Promise<{ tab: Tab; userId: string }> {
  const tab = new Tab(backend);
  const account = backend.account('kenji');
  tab.local.setItem('hub:account', await account.stored(leftS));
  return { tab, userId: account.userId };
}

const playerOf = (token: string): string => (JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()) as { uid: string }).uid;

/** The ticket in the address the player was sent to, which must be exactly `page#t=…&state=…`. */
function ticketIn(tab: Tab, page = GAME, tail = ''): string {
  const match = /^([^#]*)#t=([^&]+)&state=([^&]+)(.*)$/.exec(tab.left ?? '');
  assert.ok(match, `went to ${tab.left}: ${tab.text}`);
  assert.deepEqual([match[1], match[3], match[4]], [page, STATE, tail]);
  return match[2]!;
}

// ---------- Addresses (pure)

assert.deepEqual(parseSignIn(SIGN_IN), { game: 'nobu', state: STATE });
const BAD = [
  '', '#', '#signin=nobu', `#signin=https://evil.example&state=${STATE}`, `#signin=//evil.example&state=${STATE}`,
  `#signin=nosuchgame&state=${STATE}`, `#signin=NOBU&state=${STATE}`, `#signin=&state=${STATE}`, `#state=${STATE}`,
  `#signin=nobu&state=${STATE.slice(1)}`, `#signin=nobu&state=${STATE}x`, `#signin=nobu&state=${STATE.slice(1)}!`,
  `#signin=nobu&state=${STATE.slice(1)}%0A`, `#signin=cancelled&state=${STATE}`,
  // The page's slug is no id: the SDK always sends the id.
  `#signin=sproto-duel&state=${STATE}`,
];
for (const hash of BAD) assert.equal(parseSignIn(hash), null, hash);
assert.equal(signInReturnUrl('/play/nobu/?v=2', STATE, 'abc', 'low'), `/play/nobu/?v=2#t=abc&state=${STATE}&g=low`);
assert.equal(signInReturnUrl(GAME, STATE, null, 'low'), `${GAME}#signin=cancelled&state=${STATE}&g=low`);
assert.equal(portalUrl(GAME, 'abc', 'low'), `${GAME}#t=abc&g=low`, 'the plaza portals are as before');

// The 18+ question of a launch from the plaza: asked once, and only a yes launches.
{
  const satire = { mature: true };
  assert.equal(matureStep({}, false), 'go');
  assert.equal(matureStep(satire, true), 'go', 'the account has said yes before');
  assert.equal(matureStep(satire, false), 'ask');
  assert.equal(matureStep(satire, false, false), 'stay', '"Stay here" stays');
  assert.equal(matureStep(satire, false, true), 'store', 'a yes goes on the account first');
}

// ---------- Which page opens

for (const hash of BAD) {
  const tab = new Tab();
  await tab.open(hash);
  assert.equal(tab.plazaDownloads, 1, `${hash} opens the plaza`);
  assert.ok(tab.buttons.includes('Continue as guest'), hash);
  assert.equal(tab.left, null);
  assert.equal(tab.backend.count('portal.enter'), 0, 'no ticket');
}
{
  // The plaza's chunk is loaded by `import()` only: nothing of the 3D world is in the entry script.
  assert.ok(entryFiles.some((file) => file.endsWith('src/signin.ts')));
  assert.deepEqual(entryFiles.filter((file) => /node_modules\/three|core\/(?:shell|engine)\.ts|style\.css/.test(file)), []);
  const entry = readFileSync(new URL('../src/realms/plaza/entry.ts', import.meta.url), 'utf8');
  assert.match(entry, /boot\(\(\) => import\('\.\.\/\.\.\/main'\)/);
}

// ---------- Signed in: one tap

{
  const { tab, userId } = await kenji();
  await tab.open(SIGN_IN);
  assert.deepEqual(tab.buttons, ['Continue to NOBU as kenji', 'Use another account', 'Back to NOBU']);
  assert.equal(tab.focused, 'Sign in to NOBU', 'the new card is read out');
  assert.equal(tab.left, null, 'nothing happens without a tap');
  assert.equal(tab.backend.log.length, 0);
  await tab.load();
  assert.equal(tab.url, `${HUB}${SIGN_IN}`, 'a reload keeps the card');
  assert.equal(tab.buttons[0], 'Continue to NOBU as kenji');
  await tab.press('Continue to NOBU as kenji');
  const ticket = ticketIn(tab);
  assert.deepEqual(tab.backend.log, [{ call: 'portal.enter', body: { game: 'nobu', ranked: false } }], 'no 18+ question, so no profile');
  assert.equal((await tab.backend.hub.client.authenticateCustom!(`t:${ticket}`, false, { game: 'nobu' })).userId, userId, 'the ticket is kenji’s');
  // Back in the game goes to where the player was, not to a finished sign-in.
  assert.deepEqual(tab.history.slice(0, tab.at).map((entry) => entry.url), [`${GAME}?room=ABCD`]);
  assert.equal(tab.plazaDownloads, 0, 'the plaza is never downloaded');
}
{
  // A login that is nearly out is renewed first, and a renewal that fails can be tried again.
  const { tab } = await kenji(undefined, 60);
  tab.backend.next('session/refresh', 'offline');
  await tab.open(SIGN_IN);
  assert.deepEqual(tab.alerts, [SILENT]);
  assert.deepEqual(tab.buttons, ['Try again', 'Back to NOBU']);
  await tab.press('Try again');
  await tab.press('Continue to NOBU as kenji');
  ticketIn(tab);
}

// ---------- The card may be old when it is tapped: other tabs share the login

{
  // Signed out in another tab.
  const { tab } = await kenji();
  await tab.open(SIGN_IN);
  tab.local.removeItem('hub:account');
  await tab.press('Continue to NOBU as kenji');
  assert.deepEqual(tab.alerts, ['Your session ended. Log in again.']);
  assert.equal(tab.field('Username').value, 'kenji');
  assert.equal(tab.backend.count('portal.enter'), 0);
}
{
  // Switched to ada: asked again, with that name.
  const { tab } = await kenji();
  const ada = tab.backend.account('ada');
  await tab.open(SIGN_IN);
  tab.local.setItem('hub:account', await ada.stored());
  await tab.press('Continue to NOBU as kenji');
  assert.equal(tab.backend.count('portal.enter'), 0, 'no ticket for somebody the player did not see');
  assert.deepEqual(tab.buttons, ['Continue to NOBU as ada', 'Use another account', 'Back to NOBU']);
  await tab.press('Continue to NOBU as ada');
  const { userId } = await tab.backend.hub.client.authenticateCustom!(`t:${ticketIn(tab)}`, false, { game: 'nobu' });
  assert.equal(userId, ada.userId);
}
{
  // Renewed: the newer login is used.
  const { tab } = await kenji();
  await tab.open(SIGN_IN);
  const newer = await tab.backend.account('kenji').stored();
  tab.local.setItem('hub:account', newer);
  await tab.press('Continue to NOBU as kenji');
  ticketIn(tab);
  assert.equal(tab.backend.tokens.at(-1), (JSON.parse(newer) as { token: string }).token);
}
{
  // Switched while the hub was turning kenji's login down: ada does not go in without a tap.
  const { tab } = await kenji();
  const ada = await tab.backend.account('ada').stored();
  await tab.open(SIGN_IN);
  const release = tab.backend.hold('portal.enter');
  tab.backend.next('portal.enter', { error: 'unauthorized' });
  await tab.press('Continue to NOBU as kenji');
  tab.local.setItem('hub:account', ada);
  release();
  await tab.settle();
  assert.equal(tab.left, null);
  assert.equal(tab.backend.count('portal.enter'), 1);
  assert.equal(tab.buttons[0], 'Continue to NOBU as ada');
}
{
  // Private mode: the browser keeps no log-in, so there is nothing to look up before "Try again".
  const tab = new Tab();
  tab.backend.account('kenji');
  tab.local.setItem = () => { throw new Error('QuotaExceededError'); };
  tab.backend.next('portal.enter', 'offline');
  await tab.open(SIGN_IN);
  await tab.choose('login');
  await tab.type('Username', 'kenji');
  await tab.type('Password', 'password1');
  await tab.press('Log in');
  await tab.press('Try again');
  ticketIn(tab);
}

// ---------- Another account

{
  const { tab } = await kenji();
  tab.backend.account('ada', 'long password');
  tab.local.setItem('hub.look.v1', 'kenji’s look');
  tab.session.setItem('hub:trip', 'kenji’s trip');
  await tab.open(SIGN_IN);
  await tab.press('Use another account');
  assert.deepEqual(tab.buttons, ['Forgot password?', 'Log in', 'Back to NOBU']);
  assert.ok(tab.text.includes(NOTE), 'the form says what logging in does to a guest');
  assert.equal(tab.field('Username').value, '');
  await tab.type('Username', 'ada');
  await tab.type('Password', 'long password');
  await tab.press('Log in');
  ticketIn(tab);
  assert.match(tab.local.getItem('hub:account')!, /"username":"ada"/);
  assert.equal(tab.local.getItem('hub.look.v1'), null, 'ada does not play under kenji’s name and look');
  assert.equal(tab.session.getItem('hub:trip'), null);
}

// ---------- Remembered, but the login has expired

{
  const { tab } = await kenji(undefined, 60);
  tab.backend.endLogins('kenji');
  await tab.open(SIGN_IN);
  assert.deepEqual(tab.alerts, ['Your session ended. Log in again.']);
  assert.equal(tab.field('Username').value, 'kenji');
  assert.deepEqual(tab.buttons, ['Forgot password?', 'Log in', 'Back to NOBU']);
  await tab.type('Password', 'password1');
  await tab.press('Log in');
  ticketIn(tab);
}
{
  // The login looks good here, but a password reset elsewhere has ended it: the tap finds out.
  const { tab } = await kenji();
  await tab.open(SIGN_IN);
  tab.backend.endLogins('kenji');
  await tab.press('Continue to NOBU as kenji');
  assert.equal(tab.left, null);
  assert.deepEqual(tab.alerts, ['Your session ended. Log in again.']);
  assert.equal(tab.field('Username').value, 'kenji');
  assert.equal(tab.local.getItem('hub:account'), null);
  assert.equal(tab.backend.count('session/refresh'), 1, 'it asked once whether the login can be renewed');
}
{
  // The hub answers `unauthorized` in the body, and the renewed login works.
  const { tab } = await kenji();
  tab.backend.next('portal.enter', { error: 'unauthorized' });
  await tab.open(SIGN_IN);
  await tab.press('Continue to NOBU as kenji');
  ticketIn(tab);
}
{
  // Refused again with a renewed login: ask for the password instead of going round in circles.
  const { tab } = await kenji();
  tab.backend.next('portal.enter', { error: 'unauthorized' }, { error: 'unauthorized' });
  await tab.open(SIGN_IN);
  await tab.press('Continue to NOBU as kenji');
  assert.equal(tab.backend.count('portal.enter'), 2);
  assert.deepEqual(tab.alerts, ['Your session ended. Log in again.']);
}

{
  // The same while another tab switches to ada: only kenji's login is forgotten.
  const { tab } = await kenji();
  const ada = await tab.backend.account('ada').stored();
  tab.backend.next('portal.enter', { error: 'unauthorized' }, { error: 'unauthorized' });
  await tab.open(SIGN_IN);
  const renewed = tab.backend.hold('session/refresh');
  await tab.press('Continue to NOBU as kenji');
  const second = tab.backend.hold('portal.enter');
  renewed();
  await tab.settle();
  assert.equal(tab.backend.count('portal.enter'), 2);
  tab.local.setItem('hub:account', ada);
  second();
  await tab.settle();
  assert.deepEqual(tab.alerts, ['Your session ended. Log in again.']);
  assert.equal(tab.local.getItem('hub:account'), ada);
}

// ---------- A guest's tab that goes on as the remembered account

for (const left of [undefined, 60]) {
  const when = left ? 'a token that is nearly out' : 'a fresh token';
  const guestTab = async (): Promise<Tab> => {
    const { tab } = await kenji(undefined, left);
    tab.local.setItem('hub.look.v1', 'kenji’s look');
    tab.session.setItem('hub:guest', '1');
    tab.session.setItem('hub:trip', 'the guest’s trip');
    tab.session.setItem('hub:nobu:session', 'the guest’s game');
    return tab;
  };
  {
    const tab = await guestTab();
    await tab.open(SIGN_IN);
    assert.equal(tab.session.getItem('hub:guest'), '1', `${when}: a card alone changes nobody`);
    await tab.press('Continue to NOBU as kenji');
    ticketIn(tab);
    assert.deepEqual(['hub:guest', 'hub:trip', 'hub:nobu:session'].map((key) => tab.session.getItem(key)), [null, null, null], when);
    assert.equal(tab.local.getItem('hub.look.v1'), 'kenji’s look');
    await tab.open('#from=nobu');
    assert.ok(tab.text.includes('Welcome back, kenji'), `${when}: kenji's tab in the plaza too`);
  }
  {
    // Back before the ticket: still the guest's tab, with the guest's game.
    const tab = await guestTab();
    await tab.open(SIGN_IN);
    const release = tab.backend.hold('portal.enter');
    await tab.press('Continue to NOBU as kenji');
    await tab.press('Back to NOBU');
    release();
    await tab.settle();
    assert.equal(tab.left, CANCELLED);
    assert.deepEqual(['hub:guest', 'hub:trip', 'hub:nobu:session'].map((key) => tab.session.getItem(key)), ['1', 'the guest’s trip', 'the guest’s game'], when);
  }
}
{
  // Another tab switches to ada while kenji's ticket is made: this tab is kenji's, the look stays ada's.
  const { tab } = await kenji();
  const ada = await tab.backend.account('ada').stored();
  await tab.open(SIGN_IN);
  const release = tab.backend.hold('portal.enter');
  await tab.press('Continue to NOBU as kenji');
  tab.local.setItem('hub:account', ada);
  tab.local.setItem('hub.look.v1', 'ada’s look');
  release();
  await tab.settle();
  ticketIn(tab);
  assert.equal(tab.local.getItem('hub.look.v1'), 'ada’s look');
  tab.session.setItem('hub:trip', 'kenji’s trip');
  await tab.open('#from=nobu');
  assert.ok(tab.text.includes('Welcome back, ada'));
  assert.equal(tab.local.getItem('hub.look.v1'), 'ada’s look');
  assert.equal(tab.session.getItem('hub:trip'), null);
}

// ---------- Guest or new

{
  const tab = new Tab();
  tab.session.setItem('hub:guest', '1');
  await tab.open(SIGN_IN);
  assert.deepEqual(tab.buttons, ['Create account', 'Back to NOBU without signing in'], 'a guest of this tab is asked too');
  assert.ok(tab.text.includes(NOTE));
  assert.ok(!tab.text.includes('Plaza loading'), 'nothing says that the plaza loads');
  assert.equal(tab.focused, 'Username');
  await tab.choose('login');
  assert.ok(tab.text.includes(NOTE));
  await tab.press('Back to NOBU without signing in');
  assert.equal(tab.left, CANCELLED);
  assert.equal(tab.backend.count('portal.enter'), 0);
  assert.equal(tab.plazaDownloads, 0);
}
{
  // Creating an account turns this device's guest into it, and goes on to the game.
  const backend = createHubBackend();
  const tab = new Tab(backend);
  await tab.open(SIGN_IN);
  await tab.type('Username', 'Mika');
  await tab.type('Password', 'password1');
  await tab.type('Backup email', 'mika@example.test');
  await tab.press('Create account');
  const ticket = ticketIn(tab);
  const claim = backend.log.find((entry) => entry.call === 'account.claim');
  assert.deepEqual(claim?.body, { username: 'mika', email: 'mika@example.test', password: 'password1' });
  const { userId } = await backend.hub.client.authenticateCustom!(`t:${ticket}`, false, { game: 'nobu' });
  assert.equal(backend.hub.player(userId).name, 'mika');
  assert.match(userId, /^guest-/, 'the same user as the guest, so the Relics stay');
  assert.equal(tab.plazaDownloads, 0);
}
{
  // Errors stay on the form. "Continue as a guest" is no choice here, so the text does not offer it.
  const tab = new Tab();
  tab.backend.account('kenji');
  await tab.open(SIGN_IN);
  await tab.choose('login');
  await tab.type('Username', 'kenji');
  await tab.type('Password', 'wrong password');
  await tab.press('Log in');
  assert.deepEqual(tab.alerts, ['Wrong username or password.']);
  tab.backend.next('authenticate/email?create=false', 'offline');
  await tab.press('Log in');
  assert.deepEqual(tab.alerts, [SILENT]);
  // While the hub does not answer, the way back still works, and a late answer changes nothing.
  tab.backend.next('authenticate/email?create=false', 'silent');
  tab.tap('Log in');
  await tab.press('Back to NOBU without signing in');
  assert.equal(tab.left, CANCELLED);
}

// ---------- Going back

{
  // The browser's Back does what the button does.
  const { tab } = await kenji();
  await tab.open(SIGN_IN);
  await tab.back();
  assert.equal(tab.left, CANCELLED);
  assert.equal(tab.backend.count('portal.enter'), 0, 'no ticket is made');
  assert.deepEqual(tab.history.slice(0, tab.at).map((entry) => entry.url), [`${GAME}?room=ABCD`]);
}
{
  // Forward again after that, then Back: the card has its own entry under it once more.
  const { tab } = await kenji();
  await tab.open(SIGN_IN);
  await tab.press('Back to NOBU');
  assert.equal(tab.left, CANCELLED);
  tab.at += 1;
  await tab.load();
  assert.equal(tab.buttons[0], 'Continue to NOBU as kenji');
  await tab.press('Continue to NOBU as kenji');
  ticketIn(tab);
}
{
  // Back while the ticket is on its way: the player has left, and the ticket goes nowhere.
  const { tab } = await kenji();
  await tab.open(SIGN_IN);
  const release = tab.backend.hold('portal.enter');
  await tab.press('Continue to NOBU as kenji');
  assert.equal(tab.backend.count('portal.enter'), 1);
  await tab.press('Back to NOBU');
  release();
  await tab.settle();
  assert.equal(tab.left, CANCELLED);
}

// Back during a log-in, or before a sign-up has reached the hub, calls it off: what the hub still answers changes
// nothing in this browser. A claim cannot be called off, and the guest's things are the account's then.
for (const way of ['button', 'browser'] as const) {
  const goBack = (tab: Tab, label: string) => (way === 'button' ? tab.press(label) : tab.back());
  {
    const { tab } = await kenji();
    tab.backend.account('ada');
    tab.local.setItem('hub.look.v1', 'kenji’s look');
    await tab.open(SIGN_IN);
    await tab.press('Use another account');
    await tab.type('Username', 'ada');
    await tab.type('Password', 'password1');
    const before = [[...tab.local.map], [...tab.session.map]].join();
    const release = tab.backend.hold('authenticate/email?create=false');
    await tab.press('Log in');
    await goBack(tab, 'Back to NOBU');
    release();
    await tab.settle();
    assert.equal(tab.left, CANCELLED, way);
    assert.match(tab.local.getItem('hub:account')!, /"username":"kenji"/, `${way}: kenji stays`);
    tab.session.setItem('hub:signin:guard', '1');
    assert.equal([[...tab.local.map], [...tab.session.map]].join(), before, `${way}: nothing is written`);
    assert.equal(tab.backend.count('portal.enter'), 0);
  }
  // The guest login before the claim, the claim itself, or the log-in after it.
  for (const call of ['authenticate/device', 'account.claim', 'authenticate/email?create=false']) {
    const claims = call === 'authenticate/device' ? 0 : 1;
    const tab = new Tab();
    await tab.open(SIGN_IN);
    await tab.type('Username', 'mika');
    await tab.type('Password', 'password1');
    await tab.type('Backup email', 'mika@example.test');
    const release = tab.backend.hold(call);
    await tab.press('Create account');
    await goBack(tab, 'Back to NOBU without signing in');
    // Leaving a page drops its requests, so this one stays until the claim has its login.
    assert.equal(tab.left === CANCELLED, !claims, `${way}, ${call}: ${tab.left}`);
    if (claims) assert.ok(tab.text.includes('Back to NOBU… Saving your account first.'), tab.text);
    release();
    await tab.settle();
    assert.equal(tab.left, CANCELLED, `${way}, ${call}`);
    assert.equal(tab.backend.count('account.claim'), claims);
    assert.equal(tab.backend.count('authenticate/email?create=false'), claims);
    assert.equal(tab.backend.count('portal.enter'), 0, `${way}, ${call}: no ticket`);
    if (!claims) {
      assert.equal(tab.local.getItem('hub:account'), null, `${way}, ${call}: not logged in here`);
      continue;
    }
    const kept = JSON.parse(tab.local.getItem('hub:account') ?? '{}') as { token?: string; username?: string };
    assert.equal(kept.username, 'mika', `${way}, ${call}: the browser has the login`);
    // The guest that signed up, and not a new one.
    const guest = tab.backend.tokens[tab.backend.log.findIndex((entry) => entry.call === 'account.claim')]!;
    assert.equal(playerOf(kept.token!), playerOf(guest));
    await tab.open(SIGN_IN);
    assert.equal(tab.buttons[0], 'Continue to NOBU as mika', `${way}, ${call}: the next visit`);
  }
  // The hub turns the sign-up down, or says nothing: back all the same, with nothing stored.
  for (const how of [{ error: 'username_taken' }, 'silent'] as const) {
    const tab = new Tab();
    tab.backend.next('account.claim', how);
    await tab.open(SIGN_IN);
    await tab.type('Username', 'mika');
    await tab.type('Password', 'password1');
    await tab.type('Backup email', 'mika@example.test');
    tab.tap('Create account');
    while (!tab.backend.count('account.claim')) await new Promise((next) => { setImmediate(next); });
    await goBack(tab, 'Back to NOBU without signing in');
    await tab.settle();
    assert.equal(tab.left, CANCELLED, `${way}, ${JSON.stringify(how)}`);
    assert.equal(tab.local.getItem('hub:account'), null);
    assert.equal(tab.backend.count('portal.enter'), 0);
  }
}
// The claim works and the log-in after it does not. The player is told once that the account is there; the next press leaves.
for (const way of ['button', 'browser'] as const) {
  const goBack = (tab: Tab, label: string) => (way === 'button' ? tab.press(label) : tab.back());
  const LOG_IN = 'authenticate/email?create=false';
  const tick = () => new Promise((next) => { setImmediate(next); });
  const signUpMika = async (): Promise<Tab> => {
    const tab = new Tab();
    await tab.open(SIGN_IN);
    await tab.type('Username', 'mika');
    await tab.type('Password', 'password1');
    await tab.type('Backup email', 'mika@example.test');
    return tab;
  };
  const assertTold = (tab: Tab, name: string): void => {
    assert.equal(tab.left, null, name);
    assert.equal(tab.focused, 'Your account was created', `${name}: read out`);
    assert.ok(tab.text.includes('You are not logged in yet. Next time, log in as mika with the password you signed up with.'), tab.text);
    assert.deepEqual(tab.buttons, ['Back to NOBU'], name);
  };
  for (const again of ['button', 'browser'] as const) {
    // Back from the form that says so.
    const name = `${way}, then ${again}`;
    const tab = await signUpMika();
    tab.backend.next(LOG_IN, 'offline');
    await tab.press('Create account');
    assert.deepEqual(tab.alerts, [MADE]);
    const short = tab.root.all().find((node) => node.id === 'login-error')!.all().find((node) => node.className === 'login-short');
    assert.equal(short?.textContent, 'Account created. Use the password you signed up with.', 'two lines on a small phone');
    assert.deepEqual(tab.buttons, ['Create account', 'Back to NOBU without signing in']);
    await goBack(tab, 'Back to NOBU without signing in');
    assertTold(tab, name);
    if (again === 'button') await tab.press('Back to NOBU');
    else await tab.back();
    // The page answers the browser's Back once. The second one is the browser's own, to the game's old address.
    assert.equal(tab.left, name === 'browser, then browser' ? `${GAME}?room=ABCD` : CANCELLED, name);
    assert.equal(tab.backend.count('portal.enter'), 0);
  }
  // Other words are in the form by the time of Back, or the hub has just turned them down. What the player reads is still true.
  const NO = { status: 401, body: { code: 16, message: 'Invalid credentials.' } };
  for (const [name, mode, how, typed, said] of [
    ['another password, refused', 'login', null, { Password: 'password2' }, 'Wrong username or password.'],
    ['another password, hub away', 'signup', 'offline', { Password: 'password2' }, MADE],
    ['another name, hub away', 'login', 'offline', { Username: 'somebody', Password: 'password2' }, SILENT],
    ['refused right after the claim', 'signup', null, null, MADE],
  ] as const) {
    const tab = await signUpMika();
    tab.backend.next(LOG_IN, typed ? 'offline' : NO);
    await tab.press('Create account');
    if (typed) {
      await tab.choose(mode);
      for (const [field, value] of Object.entries(typed)) await tab.type(field, value);
      if (how) tab.backend.next(mode === 'signup' ? 'authenticate/device' : LOG_IN, how);
      await tab.press(mode === 'signup' ? 'Create account' : 'Log in');
    }
    assert.deepEqual(tab.alerts, [said], name);
    await goBack(tab, 'Back to NOBU without signing in');
    assertTold(tab, `${way}, ${name}`);
  }
  for (const [held, how] of [['account.claim', 'offline'], ['account.claim', 'silent'], [LOG_IN, 'offline']] as const) {
    // Back while it is under way: the page waits for the hub first, for at most 12 s, and then says it.
    const name = `${way}, ${held}, ${how}`;
    const tab = await signUpMika();
    const release = tab.backend.hold(held);
    tab.backend.next(LOG_IN, how);
    await tab.press('Create account');
    await goBack(tab, 'Back to NOBU without signing in');
    assert.ok(tab.text.includes('Back to NOBU… Saving your account first.'), tab.text);
    release();
    await tab.settle();
    assertTold(tab, name);
    await tab.press('Back to NOBU');
    assert.equal(tab.left, CANCELLED, name);
  }
  {
    // The 12 s are over and the log-in is still out: the button works all the same.
    const tab = await signUpMika();
    const release = tab.backend.hold('account.claim');
    tab.backend.next(LOG_IN, 'silent');
    tab.tap('Create account');
    while (!tab.backend.holding) await new Promise((next) => { setImmediate(next); });
    if (way === 'button') tab.tap('Back to NOBU without signing in');
    else void tab.back();
    await new Promise((next) => { setTimeout(next, 6_000); });
    release();
    while (!tab.text.includes('Your account was created')) await new Promise((next) => { setImmediate(next); });
    tab.tap('Back to NOBU');
    assert.equal(tab.left, CANCELLED, way);
    await tab.settle();
  }
  {
    // The 12 s are over, and then the log-in works while the player reads. There is nothing left to tell, so the page goes on.
    const tab = await signUpMika();
    const release = tab.backend.hold('account.claim');
    const answer = tab.backend.hold(LOG_IN);
    tab.tap('Create account');
    while (!tab.backend.holding) await tick();
    if (way === 'button') tab.tap('Back to NOBU without signing in');
    else void tab.back();
    // The page's clock runs slower from here: the log-in's own 12 s last longer than those of the way back.
    const { setTimeout: quick } = globalThis;
    Object.assign(globalThis, { setTimeout: (run: () => void, ms = 0) => quick(run, ms * 50) });
    release();
    while (!tab.text.includes('Your account was created')) await tick();
    Object.assign(globalThis, { setTimeout: quick });
    answer();
    await tab.settle();
    assert.equal(tab.left, CANCELLED, `${way}: ${tab.text}`);
    await tab.open(SIGN_IN);
    assert.equal(tab.buttons[0], 'Continue to NOBU as mika', `${way}: the next visit`);
  }
  {
    // The second try logs in to it. From then on there is nothing to tell.
    const tab = await signUpMika();
    tab.backend.next(LOG_IN, 'offline');
    await tab.press('Create account');
    tab.backend.next('portal.enter', 'offline');
    await tab.press('Create account');
    assert.deepEqual(tab.alerts, [SILENT], 'the ticket failed, not the log-in');
    await goBack(tab, 'Back to NOBU');
    assert.equal(tab.left, CANCELLED, way);
    await tab.open(SIGN_IN);
    assert.equal(tab.buttons[0], 'Continue to NOBU as mika', `${way}: the next visit`);
  }
}
{
  // The message stands at the end of the form, over the button. A window that is too low for both scrolls to them.
  const tab = new Tab();
  await tab.open(SIGN_IN);
  const form = tab.root.all().find((node) => node.id === 'login-form-view')!;
  form.scrollHeight = 700;
  await tab.type('Username', 'mika');
  await tab.press('Create account');
  assert.equal(form.scrollTop, 0, 'a word that is missing has its own field, which gets the focus');
  await tab.type('Password', 'password1');
  await tab.type('Backup email', 'mika@example.test');
  tab.backend.next('authenticate/email?create=false', 'offline');
  await tab.press('Create account');
  assert.deepEqual(tab.alerts, [MADE]);
  assert.equal(form.scrollTop, 700);
}
{
  // Back while the login is being renewed, before the first card and after a tap.
  for (const tapped of [false, true]) {
    const { tab } = await kenji(undefined, tapped ? undefined : 60);
    const release = tab.backend.hold('session/refresh');
    await tab.open(SIGN_IN);
    if (tapped) {
      tab.local.setItem('hub:account', await tab.backend.account('kenji').stored(60));
      await tab.press('Continue to NOBU as kenji');
    }
    await tab.press('Back to NOBU');
    // Signed out in another tab as well, which would bring up the form.
    if (tapped) tab.local.removeItem('hub:account');
    release();
    await tab.settle();
    assert.equal(tab.left, CANCELLED);
    assert.deepEqual(tab.buttons, [], 'the card does not come back');
    assert.equal(tab.backend.count('portal.enter'), 0);
  }
}
for (const call of ['profile.get', 'account.mature_set']) {
  // Back while the hub reads or stores the 18+ answer: no ticket, which would close the game in another tab.
  const { tab } = await kenji();
  await tab.open(PB_SIGN_IN);
  const release = tab.backend.hold(call);
  await tab.press("Continue to People's Bitcoin as kenji");
  if (call === 'account.mature_set') await tab.press('Enter');
  await tab.press("Back to People's Bitcoin");
  release();
  await tab.settle();
  assert.equal(tab.left, `${PB}#signin=cancelled&state=${STATE}`);
  assert.deepEqual(tab.buttons, [], call);
  assert.equal(tab.backend.count('portal.enter'), 0, call);
}

// ---------- A guest's tab: the trip and the match belong to whoever made them

for (const existing of [true, false]) {
  const tab = new Tab();
  tab.backend.account('kenji');
  tab.session.setItem('hub:trip', 'the guest’s trip');
  tab.session.setItem('hub:plaza:match', 'the guest’s match');
  await tab.open(SIGN_IN);
  if (existing) await tab.choose('login');
  await tab.type('Username', existing ? 'kenji' : 'mika');
  await tab.type('Password', 'password1');
  if (!existing) await tab.type('Backup email', 'mika@example.test');
  await tab.press(existing ? 'Log in' : 'Create account');
  ticketIn(tab);
  const kept = existing ? null : 'the guest’s trip';
  assert.equal(tab.session.getItem('hub:trip'), kept, existing ? 'no false "Back from NOBU" for kenji' : 'mika is that guest');
  assert.equal(tab.session.getItem('hub:plaza:match') === null, existing);
}

// ---------- Low graphics

for (const [name, prepare] of [['a phone', (tab: Tab) => { tab.coarse = true; }], ['the saved choice', (tab: Tab) => tab.local.setItem('hub:graphics', 'low')]] as const) {
  const { tab } = await kenji();
  prepare(tab);
  await tab.open(SIGN_IN);
  await tab.press('Continue to NOBU as kenji');
  assert.ok(ticketIn(tab, GAME, '&g=low'), name);
  const { tab: other } = await kenji();
  prepare(other);
  await other.open(SIGN_IN);
  await other.press('Back to NOBU');
  assert.equal(other.left, `${CANCELLED}&g=low`, name);
}

// ---------- 18+

{
  const { tab, userId } = await kenji();
  await tab.open(PB_SIGN_IN);
  await tab.press("Continue to People's Bitcoin as kenji");
  assert.ok(tab.text.includes('18+ satire. Enter?'));
  assert.deepEqual(tab.buttons, ['Enter', 'Go back']);
  assert.equal(tab.backend.count('portal.enter'), 0, 'asked before the ticket');
  tab.backend.next('portal.enter', 'offline');
  await tab.press('Enter');
  assert.deepEqual(tab.alerts, [SILENT]);
  await tab.press('Try again');
  ticketIn(tab, PB);
  assert.equal(tab.backend.hub.player(userId).matureOk, true, 'the yes is on the account');
  assert.deepEqual(tab.backend.log.map((entry) => entry.call), ['profile.get', 'account.mature_set', 'portal.enter', 'account.mature_set', 'portal.enter']);
  // The same account is not asked again.
  tab.at = 0;
  await tab.open(PB_SIGN_IN);
  await tab.press("Continue to People's Bitcoin as kenji");
  ticketIn(tab, PB);
}
{
  const { tab, userId } = await kenji();
  await tab.open(PB_SIGN_IN);
  await tab.press("Continue to People's Bitcoin as kenji");
  await tab.press('Go back');
  assert.equal(tab.left, `${PB}#signin=cancelled&state=${STATE}`, 'No goes back as Back does');
  assert.equal(tab.backend.hub.player(userId).matureOk, false);
  assert.equal(tab.backend.count('portal.enter'), 0);
}
{
  // Flag `portal_mature_gate` on: the yes is stored before the ticket is asked for.
  const { tab } = await kenji(createHubBackend({ matureGate: true }));
  await tab.open(PB_SIGN_IN);
  await tab.press("Continue to People's Bitcoin as kenji");
  await tab.press('Enter');
  ticketIn(tab, PB);
}
{
  // The profile said yes, the hub says no (taken back elsewhere): ask, do not fail.
  const { tab, userId } = await kenji();
  tab.backend.hub.player(userId).matureOk = true;
  tab.backend.next('portal.enter', { error: 'mature_required' });
  await tab.open(PB_SIGN_IN);
  await tab.press("Continue to People's Bitcoin as kenji");
  assert.deepEqual(tab.buttons, ['Enter', 'Go back']);
  await tab.press('Enter');
  ticketIn(tab, PB);
}

{
  // Kenji's yes is not ada's, who takes this browser over before "Try again".
  const { tab } = await kenji();
  const ada = await tab.backend.account('ada').stored();
  await tab.open(PB_SIGN_IN);
  await tab.press("Continue to People's Bitcoin as kenji");
  tab.backend.next('portal.enter', 'offline');
  await tab.press('Enter');
  tab.local.setItem('hub:account', ada);
  await tab.press('Try again');
  await tab.press("Continue to People's Bitcoin as ada");
  assert.deepEqual(tab.buttons, ['Enter', 'Go back']);
  assert.equal(tab.backend.count('portal.enter'), 1);
}

for (const how of ['offline', 'silent', { status: 503, body: {} }] as const) {
  // No answer to the yes: nobody knows whether it is stored, so there is no ticket yet.
  const { tab } = await kenji();
  await tab.open(PB_SIGN_IN);
  await tab.press("Continue to People's Bitcoin as kenji");
  tab.backend.next('account.mature_set', how);
  await tab.press('Enter');
  assert.deepEqual(tab.alerts, [SILENT]);
  assert.equal(tab.backend.count('portal.enter'), 0);
  await tab.press('Try again');
  assert.equal(tab.backend.count('account.mature_set'), 2);
  assert.equal(tab.backend.count('portal.enter'), 1);
}

// ---------- Refusals of `portal.enter`

for (const [how, text] of [
  [{ error: 'rate_limited', message: 'Too many portals. Wait a minute.' }, 'Too many portals. Wait a minute.'],
  [{ error: 'GATE_LOCKED' }, 'That door is locked.'],
  ['offline', SILENT],
  ['silent', SILENT],
  [{ error: 'bad_game', message: 'x' }, 'Could not open NOBU.'],
] as const) {
  const { tab } = await kenji();
  tab.backend.next('portal.enter', how);
  await tab.open(SIGN_IN);
  tab.tap('Continue to NOBU as kenji');
  if (how === 'silent') assert.deepEqual(tab.buttons, ['Back to NOBU'], 'the player can leave while it waits');
  await tab.settle();
  assert.deepEqual(tab.alerts, [text]);
  assert.deepEqual(tab.buttons, ['Try again', 'Back to NOBU']);
  assert.equal(tab.left, null);
  await tab.press('Try again');
  ticketIn(tab);
}

// A request put into the address of an open plaza loads the page again, now without the plaza.
{
  const { tab } = await kenji();
  await tab.open();
  assert.equal(tab.plazaDownloads, 1);
  await tab.hash(SIGN_IN);
  assert.equal(tab.buttons[0], 'Continue to NOBU as kenji');
  assert.equal(tab.plazaDownloads, 1);
}

// ---------- The plaza itself (core/shell.ts needs WebGL, so its lines are read, and played in a browser)
{
  const shell = readFileSync(new URL('../src/core/shell.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(shell, /MATURE_OK_KEY|hub:mature-ok/, 'the 18+ answer is the account’s, not the browser’s');
  assert.equal(shell.match(/matureOk = saidMature\(profile\);/g)?.length, 2, 'read with the first profile, and again after a recovery code');
  assert.match(shell, /error\.code === 'mature_required'\) \{\s+matureOk = false;\s+launch\(\{ \.\.\.portal, mature: true \}, page\);/);
  // `matureStep` decides, and nothing else in the launch does.
  const launch = /\n {2}function launch\([\s\S]*?\n {2}\}\n/.exec(shell)?.[0] ?? '';
  assert.match(launch, /const step = matureStep\([^;]*, matureOk, answer\);\s+if \(step === 'stay'\) return;\s+if \(step !== 'ask'\) \{\s+void travel\(game, page, step === 'store'\);\s+return;\s+\}/);
  assert.match(launch, /'Stay here'\)\.then\(\(yes\) => \{\s+keys\.clear\(\);\s+launch\(game, page, yes\);\s+\}\);/);
  assert.equal(launch.match(/travel\(/g)?.length, 1);
}

// ---------- Styles: what is in sight on a small phone is measured in a browser, these are the rules it needs
{
  const read = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
  assert.match(read('login.ts'), /import '\.\/login\.css';\nimport '\.\/signin\.css';/, 'after the panel it adds to');
  assert.doesNotMatch(read('login.css'), /login-(?:note|notice|link|card|go|name|long|short)\b/, 'login.css is not ours');
  const css = read('signin.css');
  assert.match(css, /html\[data-keyboard="open"\] :is\(\.login-note, \.login-link, [^{]*\{\s+display: none;/);
  assert.match(css, /@media \(max-height: 700px\) \{\s+\.login-long \{\s+display: none;\s+\}\s+\.login-short \{\s+display: inline;/);
}
console.log('sign-in for a game ok');
