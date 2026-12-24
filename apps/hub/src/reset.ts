import { HubSdkError } from '@metaverse/hub-sdk';
import { AuthError, EMAIL_RULE, PASSWORD_TEXT, USERNAME_RULE, deviceGuest, forgetResetLogin, passwordFits, recheckLogin } from './auth';
import { SERVER_SILENT_TEXT, serverSilent } from './core/launch-errors';
import type { Gate, PlazaLogin } from './login';

/**
 * Password reset by email (docs/contracts/sign-in-import.md §4): asking for a link, and the page the
 * link opens. Both use this device's guest login, as sign-up does. Neither needs the plaza.
 */

export const RESET_OFF = 'Password reset by email is not available yet.';
export const RESET_SENT = 'If that account has an email, a link is on its way. It works once, for 30 minutes.';
export const RESET_FAILED = 'Your password may have changed. Ask for a new link to finish.';
/** Under the email field of the sign-up form. */
export const EMAIL_HINT = {
  on: 'Used only to reset your password.',
  off: 'Saved for password reset, which is not available yet. Keep your password safe.',
};
const AGAIN = 'Something went wrong. Try again.';
const LINK_DEAD = 'This link does not work any more. Links work once, for 30 minutes.';
const TOO_MANY = 'Too many tries. Wait a while and try again.';

/** Can this hub send mail right now? No answer counts as no. */
export async function resetAvailable(): Promise<boolean> {
  try {
    const { client, token } = await deviceGuest();
    const { available } = await client.rpc<{ available?: unknown }>('account.reset_status', {}, { token });
    return available === true;
  } catch {
    return false;
  }
}

function code(error: unknown): string {
  return error instanceof HubSdkError ? error.code : '';
}

function tooMany(error: unknown): boolean {
  return error instanceof HubSdkError && (error.code === 'rate_limited' || error.status === 429);
}

/**
 * The hub said no before it looked at the link (the guest login, the request itself), so the link is still
 * good. `reset_failed`, a 5xx and silence say nothing about that.
 */
function untouched(error: unknown): boolean {
  if (!(error instanceof HubSdkError) || serverSilent(error) || error.code === 'reset_failed') return false;
  // `rpc_failed` is an HTTP error: without a status nobody knows what happened.
  return error.code !== 'rpc_failed' || error.status !== undefined;
}

async function requestLink(identifier: string): Promise<void> {
  const { client, token } = await deviceGuest().catch(() => {
    throw new AuthError('form', SERVER_SILENT_TEXT);
  });
  try {
    await client.rpc('account.reset_request', { identifier }, { token });
  } catch (error) {
    if (code(error) === 'reset_unavailable') throw new AuthError('form', RESET_OFF);
    if (tooMany(error)) throw new AuthError('form', TOO_MANY);
    if (code(error) === 'bad_identifier') throw new AuthError('username', 'Enter your username or email.');
    throw new AuthError('form', serverSilent(error) ? SERVER_SILENT_TEXT : AGAIN);
  }
}

/** "Forgot password?": a username or an email. The answer is the same whether or not the account exists. */
export function askForLink(gate: Gate, options: { identifier: string; overForm?: boolean; toLogin(): void }): void {
  const { overForm = true } = options;
  const back = { label: 'Back to log in', run: options.toLogin };
  gate.card({
    ribbon: 'Password',
    title: 'Forgot your password?',
    text: 'We can send a link to the email on your account.',
    overForm,
    field: {
      label: 'Username or email',
      hint: '',
      value: options.identifier,
      submit: 'Send the link',
      busy: 'Sending…',
      async send(value) {
        // Phones like to start with a capital.
        const identifier = value.trim().toLowerCase();
        const known = identifier.includes('@') ? EMAIL_RULE.test(identifier) && identifier.length <= 254 : USERNAME_RULE.test(identifier);
        if (!known) throw new AuthError('username', 'Enter your username or email.');
        await requestLink(identifier);
        gate.card({ ribbon: 'Password', title: 'Check your email', text: RESET_SENT, overForm, buttons: [{ ...back, main: true }] });
      },
    },
    buttons: [back],
  });
}

type Address = Pick<Location, 'pathname' | 'search' | 'hash'>;

const linkToken = (address: Address): string | null => new URLSearchParams(address.hash.slice(1)).get('reset');

/** A link that a mail program or a chat has changed: `#reset%3D…`, `#/reset=…`, `#Reset=…`, `?reset=…`. */
function changedLink(text: string): boolean {
  // Unlike decodeURIComponent this never throws, whatever else is in the address.
  const plain = text.replace(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  return /reset[^0-9a-f]{0,3}[0-9a-f]{64}/i.test(plain);
}

/** The page was opened by a reset link, whole or damaged. */
export function hasResetLink(address: Address): boolean {
  return linkToken(address) !== null || changedLink(address.hash) || changedLink(address.search);
}

/**
 * The token of a reset link, or null when this page was not opened by one. It leaves the address at once,
 * so it is not in the address bar, the history or a bookmark. A damaged link gives ''.
 */
export function takeResetToken(location: Address, history: Pick<History, 'state' | 'replaceState'>): string | null {
  if (!hasResetLink(location)) return null;
  const token = linkToken(location) ?? '';
  history.replaceState(history.state, '', `${location.pathname}${changedLink(location.search) ? '' : location.search}`);
  return /^[0-9a-f]{64}$/.test(token) ? token : '';
}

/** The page behind a reset link. `openPlaza` loads the plaza and asks for the log-in. */
export function startReset(gate: Gate, token: string, openPlaza: (login: PlazaLogin) => void): void {
  let left = false;
  const leave = (login: PlazaLogin): void => {
    left = true;
    openPlaza(login);
  };
  const toLogin = (): void => leave({ username: '', notice: '' });
  const back = { label: 'Back to log in', run: toLogin };

  /** The link is of no use any more, or may not be. It is never sent again. */
  function over(title: string, message: string): void {
    const askAgain = async (): Promise<void> => {
      gate.card({ ribbon: 'Password', title: 'One moment…', buttons: [back] });
      const available = await resetAvailable();
      if (left) return;
      if (available) askForLink(gate, { identifier: '', overForm: false, toLogin });
      else gate.card({ ribbon: 'Password', title, text: message, error: RESET_OFF, buttons: [back] });
    };
    gate.card({ ribbon: 'Password', title, error: message, buttons: [{ label: 'Ask for a new link', main: true, run: () => void askAgain() }, back] });
  }

  async function confirm(password: string): Promise<void> {
    if (!passwordFits(password)) throw new AuthError('password', PASSWORD_TEXT);
    // Without a login nothing has been sent, so the link still works.
    const { client, token: login } = await deviceGuest().catch(() => {
      throw new AuthError('form', SERVER_SILENT_TEXT);
    });
    let username: string;
    try {
      ({ username } = await client.rpc<{ username: string }>('account.reset_confirm', { token, password }, { token: login }));
    } catch (error) {
      // These do not use the link up.
      if (code(error) === 'bad_password') throw new AuthError('password', PASSWORD_TEXT);
      if (tooMany(error)) throw new AuthError('form', TOO_MANY);
      if (code(error) === 'reset_invalid') return over('Link not valid', LINK_DEAD);
      if (untouched(error)) throw new AuthError('form', AGAIN);
      // `reset_failed`, or no answer: the password may be the new one, and a used link would only say "not valid".
      void recheckLogin();
      return over('Not finished', RESET_FAILED);
    }
    forgetResetLogin(username);
    leave({ username, notice: 'Your password is changed. Log in with the new one.', short: 'Password changed. Log in again.', good: true });
  }

  if (!token) return over('Link not valid', LINK_DEAD);
  gate.card({
    ribbon: 'Password',
    title: 'Choose a new password',
    field: { label: 'New password', hint: '8 to 72 characters', newPassword: true, submit: 'Save password', busy: 'Saving…', send: confirm },
    buttons: [back],
  });
}
