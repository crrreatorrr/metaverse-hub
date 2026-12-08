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

console.log('account naming rules ok');
