// SRV-010: account.claim's naming rules could be skipped two ways: email sign-up with
// create=true made an account with any username, and PUT /v2/account renamed an account
// or set a 200-character display name. Both hooks now hold the same line.
import assert from 'node:assert/strict';
import { loadModule } from './harness';

const USER = '11111111-1111-4111-8111-111111111111';
const SID = '33333333-3333-4333-8333-333333333333';
const mod = loadModule();

const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return String((e as { message?: unknown }).message ?? e);
  }
  return 'passed';
};

// ---- registerBeforeAuthenticateEmail
{
  const email = (create: unknown, username: unknown, address = 'pat@example.com', password = 'correct horse') => {
    const data: Record<string, unknown> = { account: { email: address, password }, username };
    if (create !== undefined) data.create = create;
    return mod.before('registerBeforeAuthenticateEmail', {}, data);
  };
  // A sign-up that meets account.claim's rules goes through, with the hub scope forced on.
  const ok = email(true, 'pat_01');
  assert.equal((ok.account as { vars: Record<string, string> }).vars.scope, 'hub');
  assert.equal(code(() => email({ value: true }, 'pat-01')), 'passed');
  // The QA cases: a mixed-case name with spaces and punctuation, and an "Admin…" name.
  assert.equal(code(() => email(true, 'SRV Weird Name!')), 'bad_username');
  assert.equal(code(() => email(true, 'Admin srv')), 'bad_username');
  assert.equal(code(() => email(true, 'x'.repeat(21))), 'bad_username');
  assert.equal(code(() => email(true, '')), 'bad_username', 'Nakama would invent a username');
  assert.equal(code(() => email(true, undefined)), 'bad_username');
  // No create flag means create to Nakama, so it is held to the same rules.
  assert.equal(code(() => email(undefined, 'Admin')), 'bad_username');
  assert.equal(code(() => email(true, 'pat_01', 'not-an-email')), 'bad_email');
  assert.equal(code(() => email(true, 'pat_01', `${'a'.repeat(250)}@x.io`)), 'bad_email');
  assert.equal(code(() => email(true, 'pat_01', 'pat@example.com', 'short')), 'bad_password');
  assert.equal(code(() => email(true, 'pat_01', 'pat@example.com', 'p'.repeat(129))), 'bad_password');
  // A log-in (the hub sends create=false, username and password, no email) is not checked.
  for (const create of [false, { value: false }]) {
    const login = mod.before('registerBeforeAuthenticateEmail', {}, { account: { email: '', password: 'x' }, username: 'Legacy Name', create });
    assert.equal((login.account as { vars: Record<string, string> }).vars.scope, 'hub');
  }
}

// ---- registerBeforeUpdateAccount
{
  const hub = { userId: USER, vars: { scope: 'hub' } };
  const update = (body: Record<string, unknown>, ctx: Record<string, unknown> = hub) => mod.before('registerBeforeUpdateAccount', ctx, body);
  // The username only changes through account.claim.
  assert.equal(code(() => update({ username: 'Admin srv' })), 'username_locked');
  assert.equal(code(() => update({ username: { value: 'pat' } })), 'username_locked');
  // Display names follow the plaza's rules: trimmed, single spaces, at most 12 characters.
  assert.equal(update({ displayName: '  Pat   the  Great  ' }).displayName, 'Pat the Grea');
  assert.equal(update({ displayName: 'x'.repeat(200) }).displayName, 'x'.repeat(12));
  assert.deepEqual(update({ displayName: { value: 'Pat' } }).displayName, { value: 'Pat' });
  assert.equal(update({ displayName: '' }).displayName, '', 'clearing the display name is allowed');
  assert.equal(code(() => update({ displayName: '\u0000\u0001' })), 'bad_display_name');
  // Avatar URLs: empty or https, bounded.
  assert.equal(update({ avatarUrl: 'https://example.com/a.png' }).avatarUrl, 'https://example.com/a.png');
  assert.equal(update({ avatarUrl: '' }).avatarUrl, '');
  assert.equal(code(() => update({ avatarUrl: 'javascript:alert(1)' })), 'bad_avatar_url');
  assert.equal(code(() => update({ avatarUrl: `https://example.com/${'a'.repeat(600)}` })), 'bad_avatar_url');
  assert.equal(code(() => update({ langTag: 'x'.repeat(40) })), 'bad_account_field');
  assert.equal(code(() => update({ location: 'x'.repeat(200) })), 'bad_account_field');
  assert.equal(code(() => update({ timezone: 'x'.repeat(200) })), 'bad_account_field');
  assert.equal(update({ langTag: 'en', location: 'Tokyo', timezone: 'Asia/Tokyo' }).timezone, 'Asia/Tokyo');
  // A game page's token cannot change the hub account.
  assert.equal(code(() => update({ displayName: 'Pat' }, { userId: USER, vars: { scope: 'game', game: 'nobu', sid: SID } })), 'not_hub_session');
}

// ---- a guest who becomes an account stops being a guest at once (HUB-12)
{
  const isGuest = (id: string) => (mod.global.HubChat as { isGuest(nk: unknown, logger: unknown, id: string): boolean }).isGuest(mod.nk, mod.logger, id);
  const nk = mod.nk as unknown as Record<string, (...args: string[]) => void>;
  const saved = { linkEmail: nk.linkEmail, unlinkDevice: nk.unlinkDevice, accountUpdateId: nk.accountUpdateId };
  const claimer = '55555555-5555-4555-8555-555555555555';
  mod.nk.accounts.set(claimer, { user: { userId: claimer, username: 'guest_5' }, devices: [{ id: 'device-5' }] });
  nk.accountUpdateId = () => undefined;
  nk.unlinkDevice = () => undefined;
  nk.linkEmail = () => { throw new Error('Email is already in use.'); };
  const claim = () => mod.call<{ claimed?: boolean; error?: string }>('account.claim', { userId: claimer, vars: { scope: 'hub' } }, { username: 'pat_05', email: 'pat5@example.com', password: 'correct horse' });
  assert.equal(isGuest(claimer), true);
  // The same rule as a reset: at most 72 bytes, or Nakama would store no password at all.
  const long = mod.call<{ error?: string }>('account.claim', { userId: claimer, vars: { scope: 'hub' } }, { username: 'pat_05', email: 'pat5@example.com', password: 'é'.repeat(37) });
  assert.equal(long.error, 'bad_password');
  assert.equal(claim().error, 'email_taken');
  assert.equal(isGuest(claimer), true, 'a refused claim leaves the guest a guest');
  nk.linkEmail = (id, email) => { mod.nk.accounts.set(id!, { ...mod.nk.accounts.get(id!), email }); };
  assert.equal(claim().claimed, true);
  assert.equal(isGuest(claimer), false, 'account.claim replaces the cached guest answer');
  Object.assign(nk, saved);

  // Nakama's own link-email endpoint is the other way in.
  const linker = '66666666-6666-4666-8666-666666666666';
  assert.equal(isGuest(linker), true);
  mod.nk.accounts.set(linker, { user: { userId: linker, username: 'guest_6' }, email: 'pat6@example.com' });
  mod.before('registerAfterLinkEmail', { userId: linker, vars: { scope: 'hub' } }, {});
  assert.equal(isGuest(linker), false);
}

console.log('account naming rules ok');
