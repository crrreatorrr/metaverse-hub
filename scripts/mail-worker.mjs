#!/usr/bin/env node
// Sends the password reset mails (docs/contracts/sign-in-import.md §4.8). It runs on the server, beside
// Nakama, from deploy/systemd/metaverse-mail.service; deploy/README.md, "Password reset mail", says how
// to start it. Plain node, no build step and no packages.
//
// Every 10 s it asks Nakama for one mail (account.mail_claim), sends it and says how that went
// (account.mail_done). After a mail that went out it asks again a second later: a mail that waits
// longer than 15 minutes is dropped, and one every 10 s would be too slow for a crowd. Only the claim
// makes the link's token, so the token exists in the mail and here, and nowhere else: a log line never
// has the token, the address or the key. The `log` provider prints the whole mail, which is what it is
// for, so it is taken only for a hub on this computer.
//
//   NAKAMA_HTTP_KEY  the runtime HTTP key of this Nakama
//   PUBLIC_HUB_URL   where the plaza is, https://<domain>/hub. The link in the mail is built from it
//   MAIL_PROVIDER    a name from scripts/mail/providers.mjs
//   NAKAMA_URL       leave it out. Anything but http://127.0.0.1:7350 is refused
//
// A setting it does not accept ends it with exit code 2, which the unit does not restart.
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PROVIDERS } from './mail/providers.mjs';
import { resetMail } from './mail/reset-mail.mjs';

/** @typedef {import('./mail/provider.ts').EmailProvider} EmailProvider */
/** @typedef {import('./mail/provider.ts').MailResult} MailResult */
/** @typedef {{ id: string, kind: string, to: string, username: string, token: string, expiresAt: number }} Mail */

/** The key goes there on every call, so no setting may point it anywhere else. */
export const NAKAMA = 'http://127.0.0.1:7350';

/**
 * A claimed mail is given out again after 2 minutes, with a new token that kills the one in hand. So a
 * claim, a send and every try to report it must fit in that time together.
 */
export const TIMES = { pollMs: 10_000, nextMs: 1000, callMs: 10_000, sendMs: 30_000, doneTries: 3, doneWaitMs: 1000 };

/** @param {string} host */
const isLocal = (host) => host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '[::1]';

/**
 * The settings, or every reason to refuse them. A reason never repeats a value.
 * @param {Record<string, string | undefined>} env
 */
export function readSettings(env, providers = PROVIDERS) {
  const problems = [];
  if ((env.NAKAMA_URL ?? NAKAMA) !== NAKAMA) problems.push(`NAKAMA_URL must be ${NAKAMA}, or left out`);

  const httpKey = env.NAKAMA_HTTP_KEY ?? '';
  if (!/^[A-Za-z0-9_-]+$/.test(httpKey)) problems.push('NAKAMA_HTTP_KEY is missing, or has other characters than letters, digits, _ and -');

  let hubUrl = '';
  let local = false;
  const raw = env.PUBLIC_HUB_URL ?? '';
  const url = URL.canParse(raw) ? new URL(raw) : null;
  if (!url || url.username || url.password || url.search || url.hash) {
    problems.push('PUBLIC_HUB_URL must be a plain address such as https://<domain>/hub');
  } else {
    local = isLocal(url.hostname);
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) problems.push('PUBLIC_HUB_URL must start with https:// (http:// only for this computer)');
    hubUrl = url.origin + url.pathname.replace(/\/+$/, '');
  }

  const name = env.MAIL_PROVIDER ?? '';
  const provider = Object.hasOwn(providers, name) ? providers[name] : null;
  if (!provider) problems.push(`MAIL_PROVIDER must be one of: ${Object.keys(providers).join(', ')}`);
  else if (provider.localOnly && !local) problems.push(`MAIL_PROVIDER=${name} sends no mail: it is only for a PUBLIC_HUB_URL on this computer`);

  return { problems, httpKey, hubUrl, provider };
}

/** The plaza reads the token from the fragment, which a browser sends to no server. @param {string} hubUrl @param {string} token */
export const resetLink = (hubUrl, token) => `${hubUrl}/#reset=${token}`;

/**
 * What a provider or an exception says, fit for a log line. Their texts can quote the address, the
 * link or a key, so whatever looks like one goes too, not only the values of this mail.
 * @param {unknown} text
 * @param {string[]} [secrets]
 */
export function scrub(text, secrets = []) {
  let out = String(text);
  for (const secret of secrets) if (secret.length > 2) out = out.replaceAll(secret, '[…]');
  return out
    .replace(/[^\s"'<>()=,;]+(@|%40)[^\s"'<>(),;]+/gi, '[…]')
    .replace(/[A-Za-z0-9_-]{20,}/g, '[…]')
    .replace(/[\s\p{C}]+/gu, ' ')
    .trim()
    .slice(0, 200);
}

class CallError extends Error {
  /** @param {string} code @param {boolean} again whether the same call may go through later */
  constructor(code, again) {
    super(code);
    this.again = again;
  }
}

/** What is wrong with a claimed mail, or ''. @param {any} mail */
function faultOf(mail) {
  if (mail.kind !== 'password_reset') return 'unknown_kind';
  if (typeof mail.to !== 'string' || !/^[^\s\p{C}<>,;"]+@[^\s\p{C}<>,;"@]+$/u.test(mail.to)) return 'bad_address';
  if (typeof mail.username !== 'string' || !mail.username) return 'bad_username';
  if (typeof mail.token !== 'string' || !/^[0-9a-f]{64}$/.test(mail.token)) return 'bad_token';
  return Number.isFinite(mail.expiresAt) ? '' : 'bad_expiry';
}

/**
 * @param {{
 *   httpKey: string, hubUrl: string, provider: EmailProvider, times?: typeof TIMES,
 *   fetchImpl?: typeof fetch, say?: (line: string) => void,
 * }} options
 */
export function createWorker({ httpKey, hubUrl, provider, times = TIMES, fetchImpl = fetch, say = (line) => console.log(`[mail-worker] ${line}`) }) {
  // In a header, not as ?http_key=: addresses are logged.
  const authorization = `Basic ${Buffer.from(`${httpKey}:`).toString('base64')}`;
  let stopping = false;
  let wake = () => {};
  let trouble = '';

  /** @param {number} ms */
  const pause = (ms) =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      wake = () => {
        clearTimeout(timer);
        resolve(undefined);
      };
    });

  /** One RPC with the HTTP key. `unwrap` makes the body and the answer plain JSON. @param {string} rpc @param {object} body */
  async function call(rpc, body) {
    let status;
    let text;
    try {
      const response = await fetchImpl(`${NAKAMA}/v2/rpc/${rpc}?unwrap=true`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: authorization },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(times.callMs),
      });
      status = response.status;
      text = await response.text();
    } catch (error) {
      const { name, cause } = /** @type {any} */ (error);
      throw new CallError(name === 'TimeoutError' ? 'timeout' : /^[A-Z_]+$/.test(cause?.code) ? cause.code : 'network error', true);
    }
    if (status !== 200) throw new CallError(`HTTP ${status}`, status >= 500);
    let answer;
    try {
      answer = JSON.parse(text);
    } catch {
      // Falls through: not an object.
    }
    if (!answer || typeof answer !== 'object') throw new CallError('an answer that is not JSON', true);
    if (answer.error) throw new CallError(`refused: ${/^[a-z_]{1,40}$/.test(answer.error) ? answer.error : 'unknown'}`, false);
    return answer;
  }

  /** The next mail, or null. */
  async function claim() {
    const { mail } = await call('account.mail_claim', {});
    if (mail === null) return null;
    // Without an id there is nothing to report on. The row is given out again by itself.
    if (typeof mail?.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(mail.id)) throw new CallError('an answer without a mail', true);
    return mail;
  }

  /** @param {Mail} mail @returns {Promise<MailResult>} */
  async function send(mail) {
    const fault = faultOf(mail);
    if (fault) return { ok: false, retry: false, error: fault };
    if (mail.expiresAt <= Date.now()) return { ok: false, retry: false, error: 'expired' };
    const outgoing = { id: mail.id, to: mail.to, ...resetMail({ username: mail.username, link: resetLink(hubUrl, mail.token) }) };
    /** @type {NodeJS.Timeout | undefined} */
    let timer;
    /** @type {Promise<MailResult>} */
    const late = new Promise((resolve) => {
      timer = setTimeout(() => resolve({ ok: false, retry: true, error: 'timeout' }), times.sendMs);
    });
    try {
      const result = await Promise.race([provider.send(outgoing), late]);
      if (result?.ok === true) return { ok: true };
      return { ok: false, retry: result?.retry !== false, error: scrub(result?.error || 'no result', [mail.to, mail.token, mail.username]) };
    } catch (error) {
      return { ok: false, retry: true, error: scrub(/** @type {any} */ (error)?.message || 'exception', [mail.to, mail.token, mail.username]) };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Tried a few times: if the server never hears that a mail was sent, it gives it out again, and the
   * player gets a second mail while the link in the first one stops working.
   * @param {string} id @param {MailResult} result
   */
  async function done(id, result) {
    const body = result.ok ? { id, ok: true } : { id, ok: false, retry: result.retry, error: result.error };
    for (let left = times.doneTries; ; left -= 1) {
      try {
        await call('account.mail_done', body);
        return;
      } catch (error) {
        const { message, again } = /** @type {CallError} */ (error);
        // The server took an earlier try and only its answer got lost.
        if (left < times.doneTries && message === 'refused: not_found') return;
        if (!again || left <= 1) {
          say(`mail ${id}: the server did not take the result (${message})`);
          return;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, times.doneWaitMs));
    }
  }

  /** One round: at most one mail. True: it went out, and there may be more. */
  async function tick() {
    let mail;
    try {
      mail = await claim();
    } catch (error) {
      // Said once, not every 10 s for as long as Nakama is down.
      const { message } = /** @type {Error} */ (error);
      if (message !== trouble) say(`no mail from Nakama: ${message}`);
      trouble = message;
      return false;
    }
    if (trouble) say('Nakama answers again');
    trouble = '';
    if (!mail) return false;
    const result = await send(mail);
    say(result.ok ? `mail ${mail.id} sent` : `mail ${mail.id} not sent${result.retry ? ', to be tried again' : ''}: ${result.error}`);
    await done(mail.id, result);
    return result.ok;
  }

  return {
    tick,
    /** Rounds until stop(). A mail in hand is finished first: half done, its link would work for nobody. */
    async run() {
      while (!stopping) {
        let more = false;
        try {
          more = await tick();
        } catch (error) {
          say(`round failed: ${/** @type {any} */ (error)?.name}`);
        }
        if (!stopping) await pause(more ? times.nextMs : times.pollMs);
      }
    },
    stop() {
      stopping = true;
      wake();
    },
  };
}

async function main() {
  const settings = readSettings(process.env);
  if (settings.problems.length > 0 || !settings.provider) {
    for (const problem of settings.problems) console.error(`[mail-worker] ${problem}`);
    process.exit(2);
  }
  // Node prints an error nobody caught with its whole text, which may quote a mail. Only its name goes
  // to the log. A promise a provider forgot about does not stop the worker.
  process.on('unhandledRejection', (error) => console.error(`[mail-worker] an error nobody handled: ${/** @type {any} */ (error)?.name}`));
  process.on('uncaughtException', (error) => {
    console.error(`[mail-worker] stopped by an error: ${error?.name}`);
    process.exit(1);
  });
  const provider = settings.provider.create(process.env);
  const worker = createWorker({ httpKey: settings.httpKey, hubUrl: settings.hubUrl, provider });
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => worker.stop());
  console.log(`[mail-worker] started, provider ${provider.name}`);
  await worker.run();
  console.log('[mail-worker] stopped');
  // A send that hangs would keep the process alive.
  process.exit(0);
}

// realpath: node resolves a symlinked checkout for import.meta.url, but not for argv.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
