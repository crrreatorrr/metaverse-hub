// Password reset by email (docs/contracts/sign-in-import.md §4), on the real page up to its login gate:
// "Forgot password?", the hint under the email field, and the page behind a reset link.
import assert from 'node:assert/strict';
import { hasResetLink, takeResetToken } from '../src/reset';
import { createHubBackend, type HubAnswer } from './support/hub-backend';
import { HUB, Tab } from './support/login-page';

const OFF = 'Password reset by email is not available yet.';
const SENT = 'If that account has an email, a link is on its way. It works once, for 30 minutes.';
const FAILED = 'Your password may have changed. Ask for a new link to finish.';
const PASSWORD = 'Passwords are 8 to 72 characters. Accents and emoji count as more than one.';
const HINT_ON = 'Used only to reset your password.';
const HINT_OFF = 'Saved for password reset, which is not available yet. Keep your password safe.';
const SILENT = 'The hub server is not answering. Try again in a moment.';
const TOKEN = 'ab'.repeat(32);
const LINK = `#reset=${TOKEN}`;
const AGAIN = 'Something went wrong. Try again.';
const TOO_MANY = 'Too many tries. Wait a while and try again.';

/** Everything the pages log, to look for the token at the end. */
const logged: string[] = [];
for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
  const print = console[level];
  console[level] = (...args: unknown[]) => {
    logged.push(args.map((arg) => (arg instanceof Error ? `${arg.message} ${arg.stack}` : JSON.stringify(arg))).join(' '));
    print(...args);
  };
}

/** The token is in memory only: a browser that others use must not give it to them. */
function noTrace(tab: Tab, when: string): void {
  const kept = [...tab.local.map, ...tab.session.map, ...tab.history.map((entry) => [entry.url, JSON.stringify(entry.state)])];
  assert.ok(!kept.join().includes(TOKEN), `${when}: the token is not in the storage or the history`);
}

/** A hub that can send mail, with kenji's link in `TOKEN`. */
async function mailHub(): Promise<Tab> {
  const backend = createHubBackend({ resetMail: true });
  backend.account('kenji', 'old password');
  backend.links.set(TOKEN, 'kenji');
  return new Tab(backend);
}

// ---------- §4.9: both texts, for "Forgot password?" and for the hint

for (const [name, tab] of [
  ['the flag is off', new Tab()],
  ['the status call fails', new Tab(createHubBackend({ resetMail: true }))],
  ['the status call gets no answer', new Tab(createHubBackend({ resetMail: true }))],
] as const) {
  const how = { 'the flag is off': [], 'the status call fails': ['offline', 'offline'], 'the status call gets no answer': ['silent', 'silent'] }[name] as ('offline' | 'silent')[];
  tab.backend.next('account.reset_status', ...how);
  await tab.open();
  assert.ok(tab.text.includes(HINT_OFF), name);
  assert.deepEqual(tab.backend.log, [], 'a page that is only looked at makes no guest');
  assert.ok(!tab.buttons.includes('Forgot password?'), 'only the log-in form has it');
  await tab.type('Username', 'mika');
  assert.equal(tab.backend.count('account.reset_status'), 1);
  assert.ok(tab.text.includes(HINT_OFF), name);
  assert.ok(!tab.text.includes(HINT_ON), name);
  await tab.choose('login');
  await tab.press('Forgot password?');
  assert.deepEqual(tab.alerts, [OFF], name);
  assert.ok(tab.buttons.includes('Log in'), 'the form stays');
}
{
  const tab = await mailHub();
  await tab.open();
  await tab.type('Username', 'mika');
  assert.ok(tab.text.includes(HINT_ON));
  assert.ok(!tab.text.includes(HINT_OFF));
  await tab.type('Password', 'password1');
  assert.equal(tab.backend.count('account.reset_status'), 1, 'asked once');
}

// ---------- Asking for a link

{
  const tab = await mailHub();
  await tab.open();
  await tab.choose('login');
  await tab.type('Username', 'kenji');
  await tab.press('Forgot password?');
  assert.equal(tab.focused, 'Username or email');
  assert.equal(tab.field('Username or email').value, 'kenji');
  assert.equal(tab.backend.count('account.reset_request'), 0, 'the player sends it');

  // The same answer for a name that exists, one that does not, and an email. Phones start with a capital.
  for (const [typed, sent] of [['Kenji ', 'kenji'], ['nobody', 'nobody'], ['Mika@Example.test', 'mika@example.test']] as const) {
    await tab.type('Username or email', typed);
    await tab.press('Send the link');
    assert.ok(tab.text.includes(SENT), typed);
    assert.deepEqual(tab.backend.log.at(-1), { call: 'account.reset_request', body: { identifier: sent } });
    assert.equal(tab.focused, 'Check your email');
    await tab.press('Back to log in');
    assert.ok(tab.buttons.includes('Log in'));
    await tab.press('Forgot password?');
  }
  const asked = tab.backend.count('account.reset_request');
  for (const typed of ['', 'ab', 'two words', 'a@b', '@example.test']) {
    await tab.type('Username or email', typed);
    await tab.press('Send the link');
    assert.deepEqual(tab.alerts, ['Enter your username or email.'], typed);
  }
  assert.equal(tab.backend.count('account.reset_request'), asked, 'nothing is sent for those');

  await tab.type('Username or email', 'kenji');
  for (const [how, text] of [
    [{ error: 'rate_limited' }, 'Too many tries. Wait a while and try again.'],
    [{ error: 'reset_unavailable' }, OFF],
    ['offline', SILENT],
    ['silent', SILENT],
  ] as const) {
    tab.backend.next('account.reset_request', how);
    await tab.press('Send the link');
    assert.deepEqual(tab.alerts, [text]);
  }
  await tab.press('Send the link');
  assert.ok(tab.text.includes(SENT), 'the form can be sent again after an error');
}
{
  // On the way into a game the way back stays.
  const tab = await mailHub();
  await tab.open(`#signin=nobu&state=${'s'.repeat(43)}`);
  await tab.choose('login');
  await tab.press('Forgot password?');
  assert.deepEqual(tab.buttons, ['Send the link', 'Back to log in', 'Back to NOBU without signing in']);
  await tab.type('Username or email', 'kenji');
  await tab.press('Send the link');
  await tab.press('Back to log in');
  assert.deepEqual(tab.buttons, ['Forgot password?', 'Log in', 'Back to NOBU without signing in']);
  assert.equal(tab.plazaDownloads, 0);
}

// ---------- The page behind the link

{
  const tab = await mailHub();
  // This browser remembers kenji. That login is dead after the reset, though its token has hours left.
  const stored = await tab.backend.account('kenji', 'old password').stored();
  tab.local.setItem('hub:account', stored);
  await tab.open(LINK);
  assert.equal(tab.url, HUB, 'the token leaves the address at once');
  noTrace(tab, 'opened');
  assert.deepEqual(tab.backend.log.filter((entry) => entry.call.startsWith('account.')), [], 'opening the link does not use it up');
  assert.equal(tab.focused, 'New password');

  // The rule, before anything is sent. 'é' is two bytes and an emoji four.
  for (const typed of ['1234567', 'a'.repeat(73), 'é'.repeat(37), '🙂'.repeat(19)]) {
    await tab.type('New password', typed);
    await tab.press('Save password');
    assert.deepEqual(tab.alerts, [PASSWORD], `${typed}: a pasted password that is too long is not cut, the form says it`);
  }
  // The hub without a login, and its two refusals that keep the link: the form stays.
  await tab.type('New password', '🙂'.repeat(18));
  tab.backend.next('authenticate/device', 'offline');
  await tab.press('Save password');
  assert.deepEqual(tab.alerts, [SILENT]);
  assert.equal(tab.backend.count('account.reset_confirm'), 0, 'nothing was sent, so the link is still good');
  tab.backend.next('account.reset_confirm', { error: 'bad_password' }, { error: 'rate_limited' });
  await tab.press('Save password');
  assert.deepEqual(tab.alerts, [PASSWORD]);
  await tab.press('Save password');
  assert.deepEqual(tab.alerts, ['Too many tries. Wait a while and try again.']);
  assert.equal(tab.plazaDownloads, 0, 'the plaza waits until it is needed');

  noTrace(tab, 'refused');

  await tab.press('Save password');
  assert.deepEqual(tab.backend.log.at(-1), { call: 'account.reset_confirm', body: { token: TOKEN, password: '🙂'.repeat(18) } });
  noTrace(tab, 'used');
  assert.equal(tab.plazaDownloads, 1, 'now the player goes to the plaza');
  assert.equal(tab.field('Username').value, 'kenji');
  assert.equal(tab.focused, 'Password');
  assert.deepEqual(tab.alerts, ['Your password is changed. Log in with the new one.']);
  assert.match(tab.root.all().find((node) => node.getAttribute('role') === 'alert' && node.textContent)!.className, /is-good/, 'not in the red of an error');
  assert.equal(tab.local.getItem('hub:account'), null, 'the dead login is forgotten');
  await tab.type('Password', '🙂'.repeat(18));
  await tab.press('Log in');
  assert.match(tab.local.getItem('hub:account')!, /"username":"kenji"/);
  await tab.load();
  assert.ok(tab.text.includes('Welcome back, kenji'), 'the page does not hang on the old login');
}
{
  // Somebody else is remembered here: they stay.
  const tab = await mailHub();
  tab.local.setItem('hub:account', await tab.backend.account('ada').stored());
  await tab.open(LINK);
  await tab.type('New password', 'new password');
  await tab.press('Save password');
  assert.equal(tab.field('Username').value, 'kenji');
  assert.match(tab.local.getItem('hub:account')!, /"username":"ada"/);
}

// No answer, or half of it: the password may have changed. The link is never sent again.
for (const how of ['lost', 'offline', 'silent', { error: 'reset_failed', message: 'x' }, { status: 502, body: {} }, { status: 200, body: { error: 'rpc_failed', status: 500 } }] as const) {
  const tab = await mailHub();
  tab.local.setItem('hub:account', await tab.backend.account('kenji', 'old password').stored());
  tab.backend.next('account.reset_confirm', how);
  await tab.open(LINK);
  await tab.type('New password', 'new password');
  await tab.press('Save password');
  assert.deepEqual(tab.alerts, [FAILED], JSON.stringify(how));
  assert.deepEqual(tab.buttons, ['Ask for a new link', 'Back to log in']);
  assert.equal(tab.local.getItem('hub:account') === null, how === 'lost', 'the remembered login is checked: gone if the reset went through');
  await tab.press('Ask for a new link');
  assert.equal(tab.focused, 'Username or email');
  await tab.press('Back to log in');
  await tab.load();
  await tab.settle();
  assert.equal(tab.backend.count('account.reset_confirm'), 1, 'sent once');
}
{
  // The same when new links cannot be sent: it says so, and what happened stays readable.
  const tab = new Tab();
  tab.backend.next('account.reset_confirm', 'offline');
  await tab.open(LINK);
  await tab.type('New password', 'new password');
  await tab.press('Save password');
  await tab.press('Ask for a new link');
  assert.deepEqual(tab.alerts, [OFF]);
  assert.ok(tab.text.includes(FAILED));
  await tab.press('Back to log in');
  assert.ok(tab.buttons.includes('Log in'));
}

// Refused before the hub looked at the link: it is still good, so the form stays and sends it again.
for (const [how, text] of [
  [{ error: 'unauthorized' }, AGAIN],
  [{ error: 'not_hub_session' }, AGAIN],
  [{ status: 401, body: { code: 16, message: 'Auth token invalid' } }, AGAIN],
  [{ status: 400, body: { message: 'bad request' } }, AGAIN],
  [{ status: 413, body: {} }, AGAIN],
  [{ status: 429, body: {} }, TOO_MANY],
] as [HubAnswer | { error: string }, string][]) {
  const tab = await mailHub();
  tab.backend.next('account.reset_confirm', how);
  await tab.open(LINK);
  await tab.type('New password', 'new password');
  await tab.press('Save password');
  assert.deepEqual(tab.alerts, [text], JSON.stringify(how));
  assert.deepEqual(tab.buttons, ['Save password', 'Back to log in']);
  await tab.press('Save password');
  assert.deepEqual(tab.alerts, ['Your password is changed. Log in with the new one.'], JSON.stringify(how));
}

// Used, expired or damaged links.
{
  const tab = await mailHub();
  await tab.open(`#reset=${'cd'.repeat(32)}`);
  await tab.type('New password', 'new password');
  await tab.press('Save password');
  assert.match(tab.alerts[0]!, /^This link does not work any more\./);
  assert.deepEqual(tab.buttons, ['Ask for a new link', 'Back to log in']);
}
for (const hash of ['#reset=', '#reset=abc', `#reset=${TOKEN}.`, `#reset=${'AB'.repeat(32)}`, `#reset=${TOKEN}0`]) {
  const tab = await mailHub();
  await tab.open(hash);
  assert.equal(tab.url, HUB, hash);
  assert.match(tab.alerts[0]!, /^This link does not work any more\./, hash);
  assert.equal(tab.backend.count('account.reset_confirm'), 0);
}
// Changed by a mail program or a chat: the token must leave the address all the same.
const CHANGED = [
  `#reset%3D${TOKEN}`, `#reset%3d${TOKEN}`, `#reset%253D${TOKEN}`, `#/reset=${TOKEN}`, `#Reset=${TOKEN}`, `#RESET=${TOKEN.toUpperCase()}`,
  `#%52eset%3D${TOKEN}`, `#reset=%20${TOKEN}`, `#x=%E0%A4%A&/reset=${TOKEN}`, `?reset=${TOKEN}`, `?reset%3D${TOKEN}`, `?utm=1&reset=${TOKEN}#x`,
];
for (const link of CHANGED) {
  const tab = await mailHub();
  await tab.open(link);
  assert.equal(tab.url, HUB, link);
  assert.equal(tab.focused, 'Link not valid', link);
  assert.match(tab.alerts[0] ?? '', /^This link does not work any more\./, link);
  assert.equal(tab.backend.count('account.reset_confirm'), 0);
}
for (const link of [LINK, ...CHANGED.filter((changed) => changed.startsWith('#'))]) {
  // Pasted into an open plaza: only the fragment changes, and the page must notice.
  const tab = await mailHub();
  await tab.open();
  await tab.hash(link);
  assert.equal(tab.focused, link === LINK ? 'New password' : 'Link not valid', link);
  assert.equal(tab.url, HUB, link);
}
for (const [search, hash] of [['', ''], ['?v=2', '#from=nobu'], ['', '#preset'], ['?reset', ''], ['', `#from=${TOKEN}`]] as const) {
  assert.equal(hasResetLink({ pathname: '/hub/', search, hash }), false, `${search}${hash} opens the plaza`);
}
{
  // The token is out of the address before anything else runs, and the rest of the address stays.
  let url = '';
  const history = { state: 7, replaceState: (state: unknown, _: string, to?: string | URL | null) => { url = `${String(state)} ${String(to)}`; } };
  assert.equal(takeResetToken({ pathname: '/hub/', search: '?v=2', hash: LINK }, history), TOKEN);
  assert.equal(url, '7 /hub/?v=2');
}

// ---------- The password rule on the other two forms (§4.7)

{
  const tab = new Tab();
  await tab.open();
  await tab.type('Username', 'mika');
  await tab.type('Backup email', 'mika@example.test');
  for (const typed of ['1234567', 'a'.repeat(73), 'é'.repeat(37), 'x'.repeat(200)]) {
    await tab.type('Password', typed);
    await tab.press('Create account');
    assert.ok(tab.text.includes(PASSWORD), typed);
  }
  assert.equal(tab.backend.count('account.claim'), 0);
  // An account from before the rule may have a longer password.
  const long = 'p'.repeat(100);
  tab.backend.account('oldtimer', long);
  await tab.choose('login');
  await tab.type('Username', 'oldtimer');
  await tab.type('Password', long);
  await tab.press('Log in');
  assert.ok(tab.text.includes('Welcome back, oldtimer'));
}

// ---------- After a sign-out that the hub did not confirm (§3.6; the sign-out itself is in auth.test.ts)
{
  const tab = new Tab();
  tab.session.setItem('hub:signed-out-here', '1');
  await tab.open();
  assert.deepEqual(tab.alerts, ['You are signed out here. Close any open game tabs on this computer.']);
  assert.ok(tab.text.includes('Forgot password?'), 'whoever signed out has an account: the form to log in');
  await tab.load();
  assert.deepEqual(tab.alerts, [], 'said once');
}

// ---------- The plaza opens with a remembered login that was ended on another device

for (const [name, how, opens] of [
  ['the login is good', undefined, true],
  ['reset or deleted elsewhere', 'ended', false],
  ['offline', 'offline', true],
  ['no answer', 'silent', true],
  ['a 5xx', { status: 503, body: {} }, true],
  ['throttled', { status: 429, body: { message: 'busy' } }, true],
] as const) {
  const tab = await mailHub();
  const stored = await tab.backend.account('kenji').stored();
  tab.local.setItem('hub:account', stored);
  if (how === 'ended') tab.backend.endLogins('kenji');
  else if (how) tab.backend.next('session/refresh', how);
  await tab.open();
  assert.equal(tab.backend.count('session/refresh'), 1, `${name}: asked once, though the token has hours left, and no second wait`);
  if (opens) {
    assert.ok(tab.text.includes('Welcome back, kenji'), name);
    assert.equal(tab.local.getItem('hub:account') === stored, how !== undefined, `${name}: a renewed login is kept`);
  } else {
    assert.deepEqual(tab.alerts, ['Your session ended. Log in again.'], name);
    assert.equal(tab.field('Username').value, 'kenji');
    assert.equal(tab.local.getItem('hub:account'), null);
    await tab.type('Password', 'password1');
    await tab.press('Log in');
    assert.ok(tab.text.includes('Welcome back, kenji'), 'and the player can log in again');
  }
}
for (const status of [403, 407]) {
  // A proxy's page, not the hub: the player goes on, as when the hub does not answer.
  const tab = await mailHub();
  const stored = await tab.backend.account('kenji').stored();
  tab.local.setItem('hub:account', stored);
  tab.backend.next('session/refresh', { status, body: '<html>Forbidden</html>' });
  await tab.open();
  assert.ok(tab.text.includes('Welcome back, kenji'), `${status}`);
  assert.equal(tab.local.getItem('hub:account'), stored);
}

// ---------- Whose name, look, pet, trip and game sessions these are

const BROWSER = ['hub.look.v1', 'hub:pet'];
const IN_TAB = ['hub:trip', 'hub:plaza:match', 'hub:nobu:session'];
/** What a player leaves behind in the browser and in this tab. */
function leaves(tab: Tab, who: string): void {
  for (const key of BROWSER) tab.local.setItem(key, `${who}’s`);
  for (const key of IN_TAB) tab.session.setItem(key, `${who}’s`);
}
function holds(tab: Tab): { browser: string[]; tab: string[] } {
  const left = (keys: string[], store: Tab['local']) => [...new Set(keys.map((key) => store.getItem(key) ?? 'nothing'))];
  return { browser: left(BROWSER, tab.local), tab: left(IN_TAB, tab.session) };
}
const NOTHING = { browser: ['nothing'], tab: ['nothing'] };
const all = (who: string) => ({ browser: [`${who}’s`], tab: [`${who}’s`] });

/** `marked`: kenji has opened the plaza in this tab since the owner is written down. Otherwise only the login says so. */
async function kenjis(marked: boolean): Promise<Tab> {
  const tab = await mailHub();
  tab.backend.account('ada');
  tab.local.setItem('hub:account', await tab.backend.account('kenji').stored());
  if (marked) await tab.open();
  leaves(tab, 'kenji');
  return tab;
}

for (const marked of [true, false]) {
  const when = marked ? 'marked' : 'from before';
  for (const how of ['the login is good', 'offline', 'nearly out'] as const) {
    // An ordinary way back from a game: the trip is what the return card needs.
    const tab = await kenjis(marked);
    if (how === 'offline') tab.backend.next('session/refresh', 'offline');
    if (how === 'nearly out') tab.local.setItem('hub:account', await tab.backend.account('kenji').stored(60));
    await tab.open('#from=nobu');
    assert.ok(tab.text.includes('Welcome back, kenji'));
    assert.deepEqual(holds(tab), all('kenji'), `${when}, ${how}: everything stays`);
  }
  for (const next of ['kenji', 'ada', 'mika', 'guest, then mika', 'guest, then kenji'] as const) {
    // The session has ended, and somebody uses the form.
    const tab = await kenjis(marked);
    tab.backend.endLogins('kenji');
    await tab.open('#from=nobu');
    assert.deepEqual(tab.alerts, ['Your session ended. Log in again.']);
    if (next.startsWith('guest')) {
      await tab.press('Continue as guest');
      assert.deepEqual(holds(tab), { browser: ['kenji’s'], tab: ['nothing'] }, `${when}: kenji's trip is not the guest's`);
      tab.session.setItem('hub:trip', 'the guest’s');
      // "Sign up or log in" in the plaza ends the guest's visit (core/shell.ts).
      tab.session.removeItem('hub:guest');
      await tab.open();
    }
    const name = next.replace('guest, then ', '');
    if (name === 'mika') {
      await tab.choose('signup');
      await tab.type('Backup email', 'mika@example.test');
    } else {
      await tab.choose('login');
    }
    await tab.type('Username', name);
    await tab.type('Password', 'password1');
    const downloads = tab.plazaDownloads;
    await tab.press(name === 'mika' ? 'Create account' : 'Log in');
    assert.ok(tab.text.includes(`, ${name}`), tab.text);
    // The plaza behind the form has read the look already. Only a new page load gets kenji's out of its memory.
    assert.equal(tab.plazaDownloads - downloads, name === 'kenji' ? 0 : 1, `${when}, ${next}: page loads after the log-in`);
    if (next === 'kenji') assert.deepEqual(holds(tab), all('kenji'), `${when}: kenji again, everything stays`);
    else if (next === 'guest, then kenji') assert.equal(tab.local.getItem('hub.look.v1'), 'kenji’s', `${when}: kenji again`);
    else assert.deepEqual(holds(tab).browser, ['nothing'], `${when}: nothing of kenji's look stays for ${next}`);
    if (next === 'ada' || next === 'mika') assert.deepEqual(holds(tab), NOTHING, `${when}: nothing of kenji's stays for ${next}`);
    assert.equal(tab.session.getItem('hub:trip'), next === 'kenji' ? 'kenji’s' : next === 'guest, then mika' ? 'the guest’s' : null, `${when}, ${next}`);
  }
}
// kenji's login has ended, and a guest edits the avatar. That look is the guest's own, there is no other copy.
for (const [saved, kept] of [
  [{ v: 1, character: 'nun', name: 'Mika', aura: 'crown' }, { character: 'nun', name: 'Mika' }],
  // Only the character is new. The name is still kenji's.
  [{ v: 1, character: 'nun', name: 'Kenji', aura: 'crown' }, { character: 'nun' }],
  // The menu takes off what a guest has no Relic for, and saves that by itself (menu.ts, setRelics).
  [{ v: 1, character: 'king', name: 'Kenji', aura: 'none' }, { aura: 'none' }],
  // Nothing is new: all of it is kenji's.
  [{ v: 1, character: 'king', name: 'Kenji', aura: 'crown' }, null],
] as const) {
  for (const next of ['mika', 'ada'] as const) {
    const tab = await kenjis(true);
    tab.local.setItem('hub.look.v1', JSON.stringify({ v: 1, character: 'king', name: 'Kenji', aura: 'crown' }));
    tab.backend.endLogins('kenji');
    await tab.open();
    await tab.press('Continue as guest');
    tab.local.setItem('hub.look.v1', JSON.stringify(saved));
    // Back from a game, then "Sign up or log in", and once more in as a guest: still the same guest.
    for (let visit = 0; visit < 2; visit += 1) {
      tab.session.removeItem('hub:guest');
      await tab.open();
      if (visit === 0) await tab.press('Continue as guest');
    }
    await tab.choose(next === 'mika' ? 'signup' : 'login');
    if (next === 'mika') await tab.type('Backup email', 'mika@example.test');
    await tab.type('Username', next);
    await tab.type('Password', 'password1');
    await tab.press(next === 'mika' ? 'Create account' : 'Log in');
    assert.ok(tab.text.includes(`, ${next}`), tab.text);
    assert.deepEqual(JSON.parse(tab.local.getItem('hub.look.v1') ?? 'null'), kept, `${next} keeps the look the guest made`);
    assert.equal(tab.local.getItem('hub:pet'), null, `kenji's pet does not go to ${next}`);
    // From now on it is this account's look, and no longer a guest's.
    tab.backend.endLogins(next);
    await tab.open();
    await tab.choose('login');
    await tab.type('Username', 'kenji');
    await tab.type('Password', 'password1');
    await tab.press('Log in');
    assert.equal(tab.local.getItem('hub.look.v1'), null, `kenji does not get the look of ${next}`);
  }
}
{
  // A guest was here once, then kenji again, who has changed the look since. That is not the guest's work.
  const tab = await kenjis(true);
  const look = (character: string) => tab.local.setItem('hub.look.v1', JSON.stringify({ v: 1, character, name: 'Kenji' }));
  const logIn = async (name: string) => {
    await tab.choose('login');
    await tab.type('Username', name);
    await tab.type('Password', 'password1');
    await tab.press('Log in');
    assert.ok(tab.text.includes(`, ${name}`), tab.text);
  };
  look('king');
  tab.backend.endLogins('kenji');
  await tab.open();
  await tab.press('Continue as guest');
  tab.session.removeItem('hub:guest');
  await tab.open();
  await logIn('kenji');
  look('nun');
  tab.backend.endLogins('kenji');
  await tab.open();
  await logIn('ada');
  assert.equal(tab.local.getItem('hub.look.v1'), null, 'ada gets nothing of kenji’s later look');
}
for (const how of ['ada logged in there', 'kenji signed out there'] as const) {
  // Two tabs show the form, and tab 2 is quicker. The plaza of tab 1 has read kenji's look when the page loaded.
  const tab = await kenjis(true);
  tab.backend.endLogins('kenji');
  await tab.open();
  for (const key of BROWSER) tab.local.removeItem(key);
  if (how === 'ada logged in there') tab.local.setItem('hub:look-owner', tab.backend.account('ada').userId);
  else tab.local.removeItem('hub:look-owner');
  await tab.choose('login');
  await tab.type('Username', 'ada');
  await tab.type('Password', 'password1');
  const downloads = tab.plazaDownloads;
  await tab.press('Log in');
  assert.ok(tab.text.includes(', ada'), tab.text);
  assert.equal(tab.plazaDownloads - downloads, 1, `${how}: the plaza of this tab loads again, once`);
}
{
  // The claim worked, the log-in after it did not, and the guest presses "Create account" again.
  const tab = await mailHub();
  await tab.open();
  await tab.press('Continue as guest');
  tab.session.setItem('hub:trip', 'the guest’s');
  tab.session.removeItem('hub:guest');
  await tab.open();
  await tab.choose('signup');
  await tab.type('Username', 'mika');
  await tab.type('Backup email', 'mika@example.test');
  await tab.type('Password', 'password1');
  tab.backend.next('authenticate/email?create=false', 'offline');
  await tab.press('Create account');
  assert.equal(tab.local.getItem('hub:account'), null, 'the log-in after the claim failed');
  // The account is there, and a guest would start with nothing: the form says both.
  const MADE = 'Your account was created, but the log-in did not go through. Try again. It opens with the username and password you signed up with.';
  assert.deepEqual(tab.alerts, [MADE]);
  assert.deepEqual(tab.buttons, ['Create account', 'Continue as a new guest']);
  // As long as the hub stays away, whichever request finds out, and on both forms.
  for (const [call, how] of [
    ['authenticate/device', 'offline'],
    ['account.claim', { error: 'claim_failed' }],
    ['authenticate/email?create=false', { status: 429, body: { code: 8, message: 'Too many requests' } }],
  ] as const) {
    tab.backend.next(call, how);
    await tab.press('Create account');
    assert.deepEqual(tab.alerts, [MADE], call);
  }
  await tab.choose('login');
  tab.backend.next('authenticate/email?create=false', 'offline');
  await tab.press('Log in');
  assert.deepEqual(tab.alerts, [MADE]);
  assert.deepEqual(tab.buttons, ['Forgot password?', 'Log in', 'Continue as a new guest']);
  // What is wrong with the typed words is still said.
  await tab.type('Password', 'password2');
  await tab.press('Log in');
  assert.deepEqual(tab.alerts, ['Wrong username or password.']);
  await tab.type('Username', 'somebody');
  tab.backend.next('authenticate/email?create=false', 'offline');
  await tab.press('Log in');
  assert.deepEqual(tab.alerts, ['The hub server is not answering. Try again in a moment.'], 'nobody is sent on as a guest');
  await tab.type('Username', 'mika');
  await tab.type('Password', 'password1');
  await tab.choose('signup');
  const downloads = tab.plazaDownloads;
  await tab.press('Create account');
  assert.ok(tab.text.includes(', mika'), tab.text);
  assert.equal(tab.plazaDownloads, downloads, 'nobody was here before: the plaza behind the form is the right one');
  assert.equal(tab.session.getItem('hub:trip'), 'the guest’s', 'the trip of the guest who became mika');
}
{
  // The same, and this browser remembers kenji, whose login has to be renewed first. The hub is still away: a guest would be a new one.
  const tab = await mailHub();
  tab.local.setItem('hub:account', await tab.backend.account('kenji').stored(60));
  tab.session.setItem('hub:guest', 'asked');
  await tab.open();
  await tab.type('Username', 'mika');
  await tab.type('Backup email', 'mika@example.test');
  await tab.type('Password', 'password1');
  tab.backend.next('authenticate/email?create=false', 'offline');
  await tab.press('Create account');
  tab.backend.next('session/refresh', 'offline');
  await tab.press('Continue as kenji');
  assert.deepEqual(tab.alerts, ['The hub server is not answering. Try again in a moment.']);
  assert.deepEqual(tab.buttons, ['Forgot password?', 'Log in', 'Continue as kenji', 'Continue as a new guest']);
}
{
  // Tab 1 went to a game as kenji, tab 2 switched the browser to ada, tab 1 comes back. Then the other way round.
  const tab = await kenjis(true);
  for (const [name, before] of [['ada', 'kenji'], ['kenji', 'ada']] as const) {
    tab.local.setItem('hub:account', await tab.backend.account(name).stored());
    leaves(tab, before);
    await tab.open('#from=nobu');
    assert.ok(tab.text.includes(`Welcome back, ${name}`));
    assert.deepEqual(holds(tab), NOTHING, `${name} gets nothing of ${before}'s`);
  }
}
{
  // The sentence after a sign-out is about that sign-out. Somebody else has logged in here since.
  for (const entry of ['ada', 'a guest'] as const) {
    const tab = await mailHub();
    tab.session.setItem('hub:signed-out-here', '1');
    if (entry === 'ada') tab.local.setItem('hub:account', await tab.backend.account('ada').stored());
    else tab.session.setItem('hub:guest', '1');
    await tab.open();
    assert.ok(tab.text.includes(entry === 'ada' ? 'Welcome back, ada' : 'Entering as a guest'));
    tab.local.removeItem('hub:account');
    tab.session.removeItem('hub:guest');
    await tab.open();
    assert.deepEqual(tab.alerts, [], `${entry}: not said later either`);
  }
}
{
  // Too little time left to go on without an answer: as before, the form says why.
  const tab = await mailHub();
  tab.local.setItem('hub:account', await tab.backend.account('kenji').stored(60));
  tab.backend.next('session/refresh', 'offline');
  await tab.open();
  assert.ok(tab.buttons.includes('Log in'));
  assert.equal(tab.alerts.length, 1);
}

assert.ok(!logged.join().includes(TOKEN), 'the token is in no log');
console.log('password reset ok');
