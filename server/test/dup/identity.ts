/**
 * Password reset, the login cutoff behind it, sign-out and account deletion against a real Nakama
 * (docs/contracts/sign-in-import.md §4, §3.6 and §12). The rule under test: after a reset nothing from
 * before it makes a login again, also after a server restart, which empties Nakama's own logout list.
 *
 * Every reset test leaves its old logins in `graveyard`. One restart near the end then checks them all
 * again, so the restart is paid for once.
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { OUTSIDE, account, claims, devices, exists, hasEmail, names, post, type Session } from './accounts.ts';
import {
  BASE,
  authenticate,
  call,
  compose,
  ensureNakama,
  guest,
  num,
  psql,
  psqlAsync,
  sleep,
  sqlId,
  ticketBalance,
  waitReady,
  type Guest,
  type RpcResult,
} from './harness.ts';

type TestFn = (category: string, name: string, fn: () => Promise<void>) => Promise<void>;

const RESET_FLAG = 'password_reset_email';
const OLD_PASSWORD = 'correct-horse-1';
const NEW_PASSWORD = 'battery-staple-2';
const PB = 'peoples-bitcoin';
/** session.token_expiry_sec */
const TOKEN_EXPIRY_S = 7200;

interface Tokens {
  token: string;
  refresh: string;
}

interface Owner {
  userId: string;
  username: string;
  email: string;
}

/** A login that a reset or a deletion cut off. */
interface Stale {
  what: string;
  owner: Owner;
  hub?: { token: string; refresh?: string };
  game?: Tokens;
  /** The account is gone altogether. */
  deleted?: boolean;
}

const graveyard: Stale[] = [];
/** Accounts whose new password has to work before and after the restart. */
const survivors: { owner: Owner; fresh: Tokens }[] = [];

// ---------------------------------------------------------------- logins

function tokens(session: Session, what: string): Tokens {
  assert.ok(session.token && session.refresh_token, `${what}: ${session.status} ${session.message ?? ''}`);
  return { token: session.token, refresh: session.refresh_token };
}

function logIn(owner: Owner, password: string): Promise<Session> {
  return post('/v2/account/authenticate/email?create=false', { email: owner.email, password });
}

function deviceLogIn(id: string): Promise<Session> {
  return post('/v2/account/authenticate/device?create=false', { id });
}

function refresh(token: string): Promise<Session> {
  return post('/v2/account/session/refresh', { token });
}

function redeemTicket(ticket: string, game: string): Promise<Session> {
  return post('/v2/account/authenticate/custom?create=false', { id: `t:${ticket}`, vars: { game } });
}

/** A key the test stack signs its logins with, from the environment or server/.env as compose reads it. */
function signingKey(name: 'NAKAMA_SESSION_ENCRYPTION_KEY' | 'NAKAMA_REFRESH_ENCRYPTION_KEY'): string {
  const inFile = () => new RegExp(`^${name}=(.+)$`, 'm').exec(readFileSync(new URL('../../.env', import.meta.url), 'utf8'))?.[1];
  const value = process.env[name] || inFile()?.trim();
  if (!value) throw new Error(`${name} not set; run server/scripts/dev-env.sh`);
  return value;
}

/** The same login as a release without `auth_at` made it at `iat`, signed with the test stack's own key. */
function fromBefore(token: string, key: Parameters<typeof signingKey>[0], iat: number): string {
  const old = claims(token);
  const { auth_at: _dropped, ...vrs } = old.vrs ?? {};
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const body = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ ...old, vrs, iat, exp: old.exp - (old.iat - iat) })}`;
  return `${body}.${createHmac('sha256', signingKey(key)).update(body).digest('base64url')}`;
}

/** portal.enter, and the game's own login from its ticket, with the refresh token a game page keeps. */
async function enterGame(hub: string, game: string): Promise<Tokens & { sid: string }> {
  const opened = await call('portal.enter', { game }, hub);
  assert.ok(opened.body.ticket && opened.body.sessionId, `portal.enter ${opened.status} ${opened.body.error ?? opened.body.message ?? ''}`);
  return { ...tokens(await redeemTicket(opened.body.ticket, game), 'ticket'), sid: opened.body.sessionId };
}

/** An account as the hub's sign-up makes it. */
async function signUp(): Promise<Owner> {
  const who = await guest();
  const { username, email } = names();
  const claimed = await call('account.claim', { username, email, password: OLD_PASSWORD }, who.token);
  assert.equal(claimed.body.claimed, true, JSON.stringify(claimed.body));
  return { userId: who.userId, username, email };
}

/** An account whose device still opens it: a guest that linked its email itself. */
async function signUpKeepingDevice(): Promise<Owner & { device: string }> {
  const device = crypto.randomUUID();
  const who = await authenticate(device);
  const { username, email } = names();
  const linked = await account(who.token, 'POST', '/v2/account/link/email', { email, password: OLD_PASSWORD });
  assert.equal(linked.status, 200, linked.message);
  psql(`UPDATE users SET username = '${username}' WHERE id = '${sqlId(who.userId)}'`);
  assert.equal(tokens(await deviceLogIn(device), 'linked device').token.length > 0, true);
  return { userId: who.userId, username, email, device };
}

// ---------------------------------------------------------------- the reset itself

/** Flags are cached for 5 s, so this returns once the server says the same. */
async function setReset(on: boolean): Promise<void> {
  psql(`UPDATE game.server_flags SET state = '${on ? 'on' : 'off'}' WHERE key = '${RESET_FLAG}'`);
  const who = await guest();
  for (let tries = 0; ; tries += 1) {
    if (on) await call('account.mail_claim', {});
    const answer = await call('account.reset_status', {}, who.token);
    if ((answer.body as { available?: boolean }).available === on) return;
    assert.ok(tries < 40, `reset_status stayed ${JSON.stringify(answer.body)}`);
    await sleep(250);
  }
}

const mailbox = new Map<string, string[]>();

/** The link's token as the mail worker gets it. Mail for somebody else is kept for its own test. */
async function mailFor(email: string): Promise<string> {
  for (let tries = 0; tries < 100; tries += 1) {
    const waiting = mailbox.get(email)?.shift();
    if (waiting) return waiting;
    const claimed = await call('account.mail_claim', {});
    const mail = (claimed.body as { mail?: { id: string; to: string; token: string } | null }).mail;
    if (!mail) {
      await sleep(50);
      continue;
    }
    mailbox.set(mail.to, [...(mailbox.get(mail.to) ?? []), mail.token]);
    assert.equal((await call('account.mail_done', { id: mail.id, ok: true })).body.ok, true);
  }
  throw new Error(`no mail came for ${email}`);
}

/** Queues the mail in SQL: account.reset_request allows an address 20 per hour, and has its own test. */
function resetLink(owner: Owner): Promise<string> {
  psql(`SELECT game.account_reset_request(gen_random_uuid(), '${owner.email}')`);
  return mailFor(owner.email);
}

function anyAddress(): string {
  const part = () => Math.floor(Math.random() * 254) + 1;
  return `10.${part()}.${part()}.${part()}`;
}

/** An RPC from an address of its own, as Caddy reports it: the limits on a password reset count per address. */
async function callFromElsewhere(name: string, body: object, token: string): Promise<RpcResult> {
  const response = await fetch(`${BASE}/v2/rpc/${name}?unwrap=true`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'X-Forwarded-For': anyAddress() },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  return { status: response.status, body: (await response.json()) as RpcResult['body'] };
}

/** A browser that opened the link: a new guest at an address of its own. */
async function confirm(link: string, password: string): Promise<RpcResult> {
  const browser = await guest();
  return callFromElsewhere('account.reset_confirm', { token: link, password }, browser.token);
}

function assertReset(result: RpcResult, owner: Owner): void {
  // The username, for the log-in form. Never a login.
  assert.deepEqual(result.body, { reset: true, username: owner.username }, `${result.status}`);
}

function cutoff(owner: Owner): number {
  return num(`SELECT extract(epoch FROM sessions_valid_after)::bigint FROM game.account_identity WHERE user_id = '${sqlId(owner.userId)}'`);
}

// ---------------------------------------------------------------- holding a call halfway

/**
 * `game_dup.pass('x')` waits for as long as the row 'x' is in game_dup.hold, 15 s at most. Two triggers
 * call it, per statement, so before any row is locked:
 * - 'entry': at the write that marks a ticket's game session as entered. The ticket is used by then, and
 *   Nakama has not made the login yet.
 * - 'unlink': when a device is taken off an account, which is step 2 of a reset. The first cutoff is there
 *   by then, and the old password still works.
 */
function installHolds(): void {
  dropHolds();
  psql(`CREATE SCHEMA game_dup;
CREATE TABLE game_dup.hold (point text PRIMARY KEY);
CREATE FUNCTION game_dup.pass(p_point text) RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  FOR i IN 1..300 LOOP
    EXIT WHEN NOT EXISTS (SELECT 1 FROM game_dup.hold WHERE point = p_point);
    PERFORM pg_sleep(0.05);
  END LOOP;
END;
$fn$;
CREATE FUNCTION game_dup.at_entry() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF position('ticket_redeemed_at' IN current_query()) > 0 THEN PERFORM game_dup.pass('entry'); END IF;
  RETURN NULL;
END;
$fn$;
CREATE TRIGGER dup_hold_entry BEFORE UPDATE ON game.game_session FOR EACH STATEMENT EXECUTE FUNCTION game_dup.at_entry();
CREATE FUNCTION game_dup.at_unlink() RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN PERFORM game_dup.pass('unlink'); RETURN NULL; END; $fn$;
CREATE TRIGGER dup_hold_unlink BEFORE DELETE ON public.user_device FOR EACH STATEMENT EXECUTE FUNCTION game_dup.at_unlink();`);
}

function dropHolds(): void {
  psql(`SET client_min_messages = warning; DROP TRIGGER IF EXISTS dup_hold_entry ON game.game_session;
DROP TRIGGER IF EXISTS dup_hold_unlink ON public.user_device; DROP SCHEMA IF EXISTS game_dup CASCADE`);
}

function hold(point: string): void {
  psql(`INSERT INTO game_dup.hold (point) VALUES ('${point}')`);
}

function release(point: string): void {
  psql(`DELETE FROM game_dup.hold WHERE point = '${point}'`);
}

async function until(what: string, check: () => boolean, timeoutMs = 10_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > end) throw new Error(`waited ${timeoutMs} ms for ${what}`);
    await sleep(50);
  }
}

/** Runs `inside` while another transaction holds the account's `portal:` lock; `waiting(n)` waits for n calls queued behind it. */
async function whileLocked(owner: Owner, inside: (waiting: (n: number) => Promise<void>) => Promise<void>): Promise<void> {
  const key = `hashtextextended('portal:${sqlId(owner.userId)}', 0)`;
  const lock = (granted: boolean) => num(`SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND granted = ${granted}
    AND classid::bigint = ((${key} >> 32) & 4294967295) AND objid::bigint = (${key} & 4294967295)`);
  hold('lock');
  const holder = psqlAsync(`BEGIN; SELECT pg_advisory_xact_lock(${key}); SELECT game_dup.pass('lock'); COMMIT`);
  try {
    await until('the lock', () => lock(true) === 1);
    await inside((n) => until(`${n} waiting calls`, () => lock(false) >= n));
  } finally {
    release('lock');
    await holder;
  }
}

// ---------------------------------------------------------------- a realtime socket, without the SDK

interface Envelope {
  cid?: string;
  error?: { message?: string };
  rpc?: { payload?: string };
  match?: { match_id?: string };
  match_data?: { op_code?: string; data?: string };
  channel?: { id?: string };
}

class Socket {
  closed = false;
  /** Match messages by op code. */
  readonly seen = new Map<number, number>();
  private readonly waiting = new Map<string, (envelope: Envelope) => void>();
  private cid = 0;

  private constructor(private readonly ws: WebSocket) {
    ws.onclose = () => {
      this.closed = true;
    };
    ws.onmessage = (event) => {
      const envelope = JSON.parse(String(event.data)) as Envelope;
      const op = Number(envelope.match_data?.op_code ?? 0);
      if (op) this.seen.set(op, (this.seen.get(op) ?? 0) + 1);
      this.waiting.get(envelope.cid ?? '')?.(envelope);
    };
  }

  /** Rejects when Nakama refuses the token. */
  static open(token: string): Promise<Socket> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/ws?lang=en&status=true&format=json&token=${encodeURIComponent(token)}`);
      const socket = new Socket(ws);
      ws.onopen = () => resolve(socket);
      ws.onerror = () => reject(new Error('socket refused'));
    });
  }

  ask(envelope: object): Promise<Envelope> {
    const cid = String((this.cid += 1));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no answer to ${JSON.stringify(envelope)}`)), 10_000);
      this.waiting.set(cid, (answer) => {
        clearTimeout(timer);
        this.waiting.delete(cid);
        resolve(answer);
      });
      this.ws.send(JSON.stringify({ cid, ...envelope }));
    });
  }

  async rpc(id: string, body: object): Promise<{ error?: string }> {
    const answer = await this.ask({ rpc: { id, payload: JSON.stringify(body) } });
    return answer.error ? { error: answer.error.message } : (JSON.parse(answer.rpc?.payload ?? '{}') as { error?: string });
  }

  sendMatch(matchId: string, op: number, body: object): void {
    this.ws.send(JSON.stringify({ match_data_send: { match_id: matchId, op_code: String(op), data: Buffer.from(JSON.stringify(body)).toString('base64') } }));
  }

  close(): void {
    this.ws.close();
  }
}

// ---------------------------------------------------------------- the check that everything is dead

const LOGIN_RPCS: [string, object][] = [
  ['portal.enter', { game: 'sproto' }],
  ['recovery.create', {}],
  ['sproto.standalone_session', { app: 'sproto-duel' }],
  ['account.sign_out', {}],
  ['account.mature_set', { ok: true }],
];

/**
 * Who refuses an old login.
 * - 'nakama': its own logout list knows the token, and refuses it before any code of ours.
 * - 'hub': the list does not know it (a restart, or a login made after the logout), so the answer has to be the hub's own rule.
 * - 'either': a deletion does not wait as a reset does, and the list spares a token made in the same second.
 */
type By = 'nakama' | 'hub' | 'either';

/** An old hub login makes nothing. */
async function assertHubDead(stale: Stale, token: string, by: By): Promise<void> {
  const { owner, what } = stale;
  const refused = (name: string, status: number, error: string | undefined) => {
    const said = `${what}: ${name} answered ${status} ${error ?? ''}`;
    if (by === 'nakama') assert.equal(status, 401, said);
    else if (by === 'hub') assert.equal(error, 'unauthorized', said);
    else assert.ok(status === 401 || error === 'unauthorized', said);
  };
  for (const [name, body] of LOGIN_RPCS) {
    const result = await call(name, body, token);
    refused(name, result.status, result.body.error);
  }
  const { username, email } = names();
  const claimed = await call('account.claim', { username, email, password: OLD_PASSWORD }, token);
  if (by === 'nakama') assert.equal(claimed.status, 401, `${what}: account.claim`);
  else if (!stale.deleted) assert.equal(claimed.body.error, 'account_claimed', `${what}: account.claim`);
  else assert.notEqual((claimed.body as { claimed?: boolean }).claimed, true, `${what}: account.claim`);

  const changes: ['POST' | 'DELETE', string, object?][] = [
    ['POST', '/v2/account/link/device', { id: crypto.randomUUID() }],
    ['POST', '/v2/account/unlink/device', { id: crypto.randomUUID() }],
    ['POST', '/v2/account/link/email', { email, password: OLD_PASSWORD }],
    ['POST', '/v2/account/unlink/email', { email: owner.email, password: OLD_PASSWORD }],
    ...OUTSIDE.map((provider): ['POST', string, object] => ['POST', `/v2/account/link/${provider}`, {}]),
    ['DELETE', '/v2/account'],
  ];
  for (const [method, path, body] of changes) {
    assert.equal((await account(token, method, path, body)).status, 401, `${what}: ${method} ${path}`);
  }
}

function assertRefused(result: RpcResult, what: string): void {
  assert.ok(result.status === 401 || result.body.error === 'unauthorized', `${what} answered ${result.status} ${result.body.error ?? ''}`);
}

async function assertStaleDead(stale: Stale, by: By): Promise<void> {
  if (stale.hub) {
    await assertHubDead(stale, stale.hub.token, by);
    if (stale.hub.refresh) assert.equal((await refresh(stale.hub.refresh)).status, 401, `${stale.what}: hub refresh`);
  }
  if (stale.game) assert.equal((await refresh(stale.game.refresh)).status, 401, `${stale.what}: game refresh`);
}

/** What a reset leaves behind: the email, and nothing that opens the account beside the new password. */
function assertClean(owner: Owner): void {
  const id = sqlId(owner.userId);
  assert.equal(exists(owner.userId) && hasEmail(owner.userId), true, 'the account and its email');
  assert.equal(devices(owner.userId), 0, 'linked devices');
  assert.equal(num(`SELECT count(*) FROM game.recovery_code WHERE user_id = '${id}'`), 0, 'recovery codes');
  assert.equal(num(`SELECT count(*) FROM game.auth_ticket WHERE user_id = '${id}' AND used_at IS NULL`), 0, 'unused tickets');
  assert.equal(num(`SELECT count(*) FROM game.game_session WHERE user_id = '${id}' AND state = 'open'`), 0, 'open game sessions');
}

/** The owner logs in and can do everything a login is for, at once. */
async function assertWorks(owner: Owner, password: string): Promise<Tokens> {
  const fresh = tokens(await logIn(owner, password), 'the new password');
  await enterGame(fresh.token, 'sproto');
  return tokens(await refresh(fresh.refresh), 'refresh of the new login');
}

/** Calls `once` again and again, without a pause, until `stop`. */
function storm(once: () => Promise<void>): { stop: () => Promise<number> } {
  let running = true;
  let rounds = 0;
  const loop = (async () => {
    while (running) {
      await once();
      rounds += 1;
    }
  })();
  loop.catch(() => undefined);
  return {
    stop: async () => {
      running = false;
      await loop;
      return rounds;
    },
  };
}

export async function runIdentity(test: TestFn): Promise<void> {
  await ensureNakama();
  graveyard.length = 0;
  survivors.length = 0;
  installHolds();
  try {
    await setReset(true);
    await resets(test);
    await emailChanges(test);
    await signOut(test);
    await deletions(test);
    await afterRestart(test);
  } finally {
    dropHolds();
    await setReset(false);
  }
}

// ---------------------------------------------------------------- resets

async function resets(test: TestFn): Promise<void> {
  await test('identity', 'a reset link comes by mail, works once, and is not a login', async () => {
    const owner = await signUp();
    const browser = await guest();
    const ask = (identifier: string) => callFromElsewhere('account.reset_request', { identifier }, browser.token);
    const known = await ask(` ${owner.email.toUpperCase()} `);
    const unknown = await ask(names().email);
    assert.deepEqual(known.body, { accepted: true });
    assert.deepEqual(unknown, known, 'a known and an unknown address get the same answer');
    const link = await mailFor(owner.email);
    assert.deepEqual(await ask(owner.username), known);
    assert.match(await mailFor(owner.email), /^[0-9a-f]{64}$/, 'by username the mail goes to the address of the account');

    // Only the worker, which has the HTTP key, gets mail.
    assert.equal((await call('account.mail_claim', {}, browser.token)).body.error, 'unauthorized');
    // A password that is refused does not use up the link.
    for (const password of ['short', 'é'.repeat(37)]) assert.equal((await confirm(link, password)).body.error, 'bad_password');
    assert.equal((await confirm('0'.repeat(64), NEW_PASSWORD)).body.error, 'reset_invalid');

    assertReset(await confirm(link, NEW_PASSWORD), owner);
    await assertWorks(owner, NEW_PASSWORD);
    assert.equal((await logIn(owner, OLD_PASSWORD)).status, 401);
    assert.equal((await confirm(link, OLD_PASSWORD)).body.error, 'reset_invalid');
    assert.equal((await logIn(owner, OLD_PASSWORD)).status, 401);
  });

  await test('identity', 'after a reset every older login, ticket, code, device and socket is dead', async () => {
    const owner = await signUpKeepingDevice();
    const hub = tokens(await logIn(owner, OLD_PASSWORD), 'log-in');
    const viaDevice = tokens(await deviceLogIn(owner.device), 'device log-in');
    const spinning = tokens(await logIn(owner, OLD_PASSWORD), 'log-in');
    const code = (await call('recovery.create', {}, hub.token)).body.code;
    assert.ok(code);
    const duel = await call('sproto.standalone_session', { app: 'sproto-duel' }, hub.token);
    assert.ok(duel.body.token, duel.body.error);
    const game = await enterGame(hub.token, 'sproto');
    const sockets = [await Socket.open(hub.token), await Socket.open(game.token)];
    // Another account's ticket: entering the game above used up this one's.
    const second = await signUp();
    const secondHub = tokens(await logIn(second, OLD_PASSWORD), 'log-in');
    const ticket = (await call('portal.enter', { game: 'sproto' }, secondHub.token)).body.ticket;
    assert.ok(ticket);
    const [link, spare, secondLink] = [await resetLink(owner), await resetLink(owner), await resetLink(second)];

    let latest = spinning;
    const renewing = storm(async () => {
      const next = await refresh(latest.refresh);
      if (next.token) latest = tokens(next, 'refresh');
      else await sleep(5);
    });
    const [answer, secondAnswer] = await Promise.all([confirm(link, NEW_PASSWORD), confirm(secondLink, NEW_PASSWORD)]);
    // At once: the answer comes only after the cutoff has passed.
    const fresh = await assertWorks(owner, NEW_PASSWORD);
    await renewing.stop();
    assertReset(answer, owner);
    assertReset(secondAnswer, second);
    assert.notEqual(latest.token, spinning.token, 'no refresh got through before the reset');

    await until('both sockets to close', () => sockets.every((socket) => socket.closed), 3_000);
    await assert.rejects(Socket.open(hub.token), /refused/);
    for (const socket of sockets) socket.close();
    assert.equal((await logIn(owner, OLD_PASSWORD)).status, 401, 'old password');
    assert.equal((await deviceLogIn(owner.device)).status, 404, 'linked device');
    const finder = { device: crypto.randomUUID() };
    const thief = await authenticate(finder.device);
    assert.equal((await call('recovery.redeem', { code, deviceId: finder.device }, thief.token)).body.error, 'recovery_invalid');
    assert.equal((await confirm(spare, OLD_PASSWORD)).body.error, 'reset_invalid', 'the other link');
    assert.equal((await redeemTicket(ticket, 'sproto')).status, 401, 'unused ticket');
    assert.equal((await call('profile.get', {}, game.token)).status, 401, 'game login over HTTP');
    assert.equal((await call('profile.get', {}, duel.body.token)).status, 401, 'Duel login over HTTP');
    assertClean(second);

    const stale: Stale[] = [
      { what: 'log-in', owner, hub, game },
      { what: 'device log-in', owner, hub: viaDevice },
      { what: 'login refreshed during the reset', owner, hub: latest },
      { what: 'log-in with an unused ticket', owner: second, hub: secondHub },
    ];
    graveyard.push(...stale);
    survivors.push({ owner, fresh });
    for (const one of stale) await assertStaleDead(one, 'nakama');
  });

  // Nakama reads the password hash, compares for a while, and only then writes the login's own time (iat).
  await test('identity', 'a log-in with the old password that is answered after the reset makes no other login', async () => {
    const owner = await signUp();
    const link = await resetLink(owner);
    // bcrypt keeps its cost in the hash: with 16 one comparison takes seconds, so the log-in below holds itself.
    const slow = await psqlAsync(`CREATE EXTENSION IF NOT EXISTS pgcrypto; SELECT crypt('${OLD_PASSWORD}', gen_salt('bf', 16))`, 'postgres');
    assert.match(slow, /^\$2a\$16\$/);
    psql(`UPDATE users SET password = convert_to('${slow}', 'UTF8') WHERE id = '${sqlId(owner.userId)}'`);
    let answered = false;
    const start = psql('SELECT clock_timestamp()');
    const halfway = logIn(owner, OLD_PASSWORD).finally(() => {
      answered = true;
    });
    // From here on it holds the old hash, and only compares.
    await until('the log-in to read the old password', () => num(`SELECT count(*) FROM pg_stat_activity
      WHERE query LIKE 'SELECT id, %password%FROM users WHERE%' AND query_start > '${start}'`) > 0);
    const answer = await confirm(link, NEW_PASSWORD);
    assert.equal(answered, false, 'the log-in was answered before the reset ended; the test held nothing');
    const fresh = await assertWorks(owner, NEW_PASSWORD);
    assertReset(answer, owner);

    const late = tokens(await halfway, 'the late log-in');
    const at = cutoff(owner);
    const { iat, vrs } = claims(late.token);
    assert.ok(iat >= at, `Nakama's own time ${iat} does not show that this login is old (cutoff ${at})`);
    assert.ok(Number(vrs?.auth_at) < at, `auth_at ${vrs?.auth_at} is not before the cutoff ${at}`);
    // Nakama made it after its logout and knows nothing against it. Only the hub's rule is left.
    const stale: Stale = { what: 'late log-in', owner, hub: late };
    graveyard.push(stale);
    survivors.push({ owner, fresh });
    await assertStaleDead(stale, 'hub');
  });

  // Between step 1 and step 3 the old password and the device still open the account, with a time after the
  // first cutoff. That is what the second cutoff is for.
  await test('identity', 'a log-in between the first cutoff and the new password is cut off too', async () => {
    const owner = await signUpKeepingDevice();
    const link = await resetLink(owner);
    hold('unlink');
    let resetting: Promise<RpcResult>;
    const between: Stale[] = [];
    try {
      resetting = confirm(link, NEW_PASSWORD);
      await until('the first cutoff', () => cutoff(owner) > 0);
      const first = cutoff(owner);
      await until('the first cutoff to pass', () => Date.now() / 1000 > first + 0.1);
      const typed = tokens(await logIn(owner, OLD_PASSWORD), 'the old password during the reset');
      const linked = tokens(await deviceLogIn(owner.device), 'the device during the reset');
      assert.ok(Number(claims(typed.token).vrs?.auth_at) >= first, 'this log-in is after the first cutoff');
      between.push({ what: 'log-in between 1 and 3', owner, hub: typed }, { what: 'device log-in between 1 and 2', owner, hub: linked });
    } finally {
      release('unlink');
    }
    assertReset(await resetting, owner);
    const fresh = await assertWorks(owner, NEW_PASSWORD);
    graveyard.push(...between);
    survivors.push({ owner, fresh });
    for (const stale of between) await assertStaleDead(stale, 'nakama');
  });

  await test('identity', 'a ticket that is halfway through a reset gives a game login that cannot be renewed', async () => {
    const owner = await signUp();
    const hub = tokens(await logIn(owner, OLD_PASSWORD), 'log-in');
    const link = await resetLink(owner);
    const opened = await call('portal.enter', { game: 'sproto' }, hub.token);
    assert.ok(opened.body.ticket);
    hold('entry');
    let halfway: Promise<Session>;
    try {
      halfway = redeemTicket(opened.body.ticket, 'sproto');
      await until('the ticket to be used', () => num(`SELECT count(*) FROM game.auth_ticket WHERE user_id = '${sqlId(owner.userId)}' AND used_at IS NOT NULL`) === 1);
      assertReset(await confirm(link, NEW_PASSWORD), owner);
    } finally {
      release('entry');
    }
    const late = await halfway;
    if (late.token) {
      const game = tokens(late, 'the late game login');
      assert.ok(Number(claims(game.token).vrs?.auth_at) < cutoff(owner), 'auth_at was read after the ticket was used');
      const profile = (await call('profile.get', {}, game.token)).body as { session?: { state?: string } };
      assert.equal(profile.session?.state, 'signed_out', JSON.stringify(profile));
      graveyard.push({ what: 'ticket halfway', owner, hub, game });
      assert.equal((await refresh(game.refresh)).status, 401, 'refresh of the late game login');
    }
    assertClean(owner);
  });

  await test('identity', 'a client that refreshes without a pause is out after each of 12 resets', async () => {
    const round = async () => {
      const owner = await signUp();
      const link = await resetLink(owner);
      const made: Tokens[] = [tokens(await logIn(owner, OLD_PASSWORD), 'log-in')];
      const logins: Tokens[] = [];
      const renewing = storm(async () => {
        const next = await refresh((made.at(-1) as Tokens).refresh);
        if (next.token) made.push(tokens(next, 'refresh'));
      });
      // Log-ins too: these get a time of their own, as late as Nakama can make it.
      const typing = storm(async () => {
        const next = await logIn(owner, OLD_PASSWORD);
        if (next.token) logins.push(tokens(next, 'log-in'));
      });
      await until('both loops to be under way', () => made.length > 3 && logins.length > 0);
      const answer = await confirm(link, NEW_PASSWORD);
      const fresh = await assertWorks(owner, NEW_PASSWORD);
      await Promise.all([renewing.stop(), typing.stop()]);
      assertReset(answer, owner);
      const at = cutoff(owner);
      survivors.push({ owner, fresh });
      for (const [what, list] of [['refreshed', made], ['typed', logins]] as const) {
        graveyard.push({ what: `${what} without a pause`, owner, hub: list.at(-1) as Tokens });
        for (const old of list.slice(-3)) {
          const stale: Stale = { what: `${what} without a pause`, owner, hub: old };
          assert.equal((await refresh(old.refresh)).status, 401, `${stale.what}: refresh`);
          const entered = await call('portal.enter', { game: 'sproto' }, old.token);
          assertRefused(entered, stale.what);
          // Nakama's logout covers what it made before the cutoff, without a restart. It goes by the expiry.
          if (claims(old.token).exp - TOKEN_EXPIRY_S < at) assert.equal((await call('profile.get', {}, old.token)).status, 401, `${stale.what}: over HTTP`);
        }
      }
    };
    for (let wave = 0; wave < 3; wave += 1) await Promise.all([round(), round(), round(), round()]);
  });

  // Players who are logged in when this release starts have logins without auth_at. The refresh hook gives them one.
  await test('identity', 'a login from before auth_at keeps its own time through a refresh, and ends with a reset', async () => {
    const owner = await signUp();
    const hub = tokens(await logIn(owner, OLD_PASSWORD), 'log-in');
    const game = await enterGame(hub.token, 'sproto');
    const { auth_at: _now, ...gameVars } = claims(game.token).vrs ?? {};
    const madeAt = Math.floor(Date.now() / 1000) - 3600;
    const old = {
      token: fromBefore(hub.token, 'NAKAMA_SESSION_ENCRYPTION_KEY', madeAt),
      refresh: fromBefore(hub.refresh, 'NAKAMA_REFRESH_ENCRYPTION_KEY', madeAt),
    };
    const oldGame = { token: game.token, refresh: fromBefore(game.refresh, 'NAKAMA_REFRESH_ENCRYPTION_KEY', madeAt) };
    // What a client asks for changes nothing.
    const asked = { scope: 'hub', auth_at: '9999999999' };
    const renew = async (token: string, what: string) => tokens(await post('/v2/account/session/refresh', { token, vars: asked }), what);
    const renewed = await renew(old.refresh, 'old hub login');
    const renewedGame = await renew(oldGame.refresh, 'old game login');
    for (const token of [renewed.token, renewed.refresh]) {
      assert.deepEqual(claims(token).vrs, { scope: 'hub', auth_at: String(madeAt) });
      assert.equal(claims(token).iat, madeAt);
    }
    for (const token of [renewedGame.token, renewedGame.refresh]) assert.deepEqual(claims(token).vrs, { ...gameVars, auth_at: String(madeAt) });
    // A second refresh keeps it, and both logins are good ones for now.
    assert.deepEqual(claims((await renew(renewed.refresh, 'second refresh')).refresh).vrs, { scope: 'hub', auth_at: String(madeAt) });
    for (const token of [old.token, renewed.token]) await enterGame(token, 'sproto');

    assertReset(await confirm(await resetLink(owner), NEW_PASSWORD), owner);
    const stale: Stale[] = [
      { what: 'login from before auth_at', owner, hub: old, game: oldGame },
      { what: 'login from before auth_at, renewed', owner, hub: renewed, game: renewedGame },
    ];
    graveyard.push(...stale);
    survivors.push({ owner, fresh: await assertWorks(owner, NEW_PASSWORD) });
    for (const one of stale) await assertStaleDead(one, 'nakama');
  });

  await test('identity', 'recovery.redeem still works, also on an account that had a reset', async () => {
    const owner = await signUp();
    assertReset(await confirm(await resetLink(owner), NEW_PASSWORD), owner);
    const hub = await assertWorks(owner, NEW_PASSWORD);
    const code = (await call('recovery.create', {}, hub.token)).body.code;
    assert.ok(code);
    const device = crypto.randomUUID();
    const finder = await authenticate(device);
    const restored = await call('recovery.redeem', { code, deviceId: device }, finder.token);
    assert.equal(restored.body.restored, true, restored.body.error);
    assert.equal(restored.body.userId, owner.userId);
    await enterGame(restored.body.token ?? '', 'sproto');
    const opens = tokens(await deviceLogIn(device), 'the moved device');
    assert.equal(claims(opens.token).uid, owner.userId);
    assert.equal(exists(finder.userId), true, 'the guest is still there');
  });

  // Both wait for the lock of the account to be restored. Whoever is first in the queue, the device is out at
  // the end. Meanwhile the device logs in all the time: none of its logins may outlive the reset.
  for (const first of ['reset', 'redeem'] as const) {
    await test('identity', `recovery.redeem halfway through a reset, ${first} first`, async () => {
      const owner = await signUp();
      const hub = tokens(await logIn(owner, OLD_PASSWORD), 'log-in');
      const code = (await call('recovery.create', {}, hub.token)).body.code;
      assert.ok(code);
      const link = await resetLink(owner);
      const device = crypto.randomUUID();
      const finder = await authenticate(device);
      const opened: Tokens[] = [];
      const knocking = storm(async () => {
        const next = await deviceLogIn(device);
        if (next.token && claims(next.token).uid === owner.userId) opened.push(tokens(next, 'device'));
      });
      const calls: Promise<RpcResult>[] = [];
      const start = {
        reset: () => confirm(link, NEW_PASSWORD),
        redeem: () => call('recovery.redeem', { code, deviceId: device }, finder.token),
      };
      const order = first === 'reset' ? (['reset', 'redeem'] as const) : (['redeem', 'reset'] as const);
      await whileLocked(owner, async (waiting) => {
        for (const [index, name] of order.entries()) {
          const answer = start[name]();
          calls.push(answer);
          const queued = waiting(index + 1);
          queued.catch(() => undefined);
          // A call that takes no lock is answered at once, and the checks below say what is wrong with that.
          await Promise.race([queued, answer]);
        }
      });
      const [one, two] = await Promise.all(calls);
      const [reset, redeemed] = (first === 'reset' ? [one, two] : [two, one]) as [RpcResult, RpcResult];
      await knocking.stop();
      assertReset(reset, owner);
      if (first === 'reset') {
        assert.equal(redeemed.body.error, 'restore_failed');
        assert.equal(claims(tokens(await deviceLogIn(device), 'the guest').token).uid, finder.userId, 'the device never left the guest');
        assert.equal(opened.length, 0);
      } else {
        assert.equal(redeemed.body.restored, true, redeemed.body.error);
        const token = redeemed.body.token ?? '';
        graveyard.push({ what: 'login from recovery.redeem', owner, hub: { token } });
        assert.ok(Number(claims(token).vrs?.auth_at) < cutoff(owner));
        assertRefused(await call('portal.enter', { game: 'sproto' }, token), 'login from recovery.redeem');
      }
      assert.equal((await call('recovery.redeem', { code, deviceId: device }, finder.token)).body.error, first === 'reset' ? 'recovery_invalid' : 'device_mismatch');
      const last = opened.at(-1);
      if (last) graveyard.push({ what: 'device log-in during recovery.redeem', owner, hub: last });
      for (const old of opened) {
        assert.equal((await refresh(old.refresh)).status, 401, 'refresh of a device log-in');
        for (const name of ['portal.enter', 'recovery.create']) {
          const result = await call(name, { game: 'sproto' }, old.token);
          assertRefused(result, `device log-in: ${name}`);
        }
      }
      assertClean(owner);
      survivors.push({ owner, fresh: await assertWorks(owner, NEW_PASSWORD) });
    });
  }
}

// ---------------------------------------------------------------- the email of an account

async function emailChanges(test: TestFn): Promise<void> {
  await test('identity', 'a stolen session cannot take the email away and claim the account', async () => {
    const owner = await signUp();
    const stolen = tokens(await logIn(owner, OLD_PASSWORD), 'log-in');
    // Entering a game gives the account a second login, its custom id. Without one Nakama itself keeps the email.
    await enterGame(stolen.token, 'sproto');
    const other = names();
    const attempts: [string, object][] = [
      ['/v2/account/unlink/email', { email: owner.email, password: OLD_PASSWORD }],
      ['/v2/account/link/email', { email: other.email, password: 'attacker-pass-1' }],
      // The same email with another password would replace the password.
      ['/v2/account/link/email', { email: owner.email, password: 'attacker-pass-1' }],
      ['/v2/account/link/device', { id: crypto.randomUUID() }],
    ];
    for (const [path, body] of attempts) {
      const refused = await account(stolen.token, 'POST', path, body);
      assert.ok(refused.status >= 400, `${path} answered ${refused.status}`);
      assert.match(refused.message ?? '', /account_claimed/, path);
    }
    const claimed = await call('account.claim', { ...other, password: 'attacker-pass-1' }, stolen.token);
    assert.equal(claimed.body.error, 'account_claimed');
    assert.equal(devices(owner.userId), 0);
    const mine = tokens(await logIn(owner, OLD_PASSWORD), 'the owner');
    assert.equal(claims(mine.token).uid, owner.userId);

    // A guest has no email yet and may link one. The owner may delete the account.
    const newcomer = await guest();
    const own = names();
    assert.equal((await account(newcomer.token, 'POST', '/v2/account/link/email', { email: own.email, password: OLD_PASSWORD })).status, 200);
    assert.equal(hasEmail(newcomer.userId), true);
    assert.equal((await account(mine.token, 'DELETE', '/v2/account')).status, 200);
    assert.equal(exists(owner.userId), false);
  });

  await test('identity', 'unlinking the email before, during and after a reset is refused', async () => {
    const owner = await signUp();
    const stolen = tokens(await logIn(owner, OLD_PASSWORD), 'log-in');
    await enterGame(stolen.token, 'sproto'); // as above: from here on only the hub's rule keeps the email
    const unlink = () => account(stolen.token, 'POST', '/v2/account/unlink/email', { email: owner.email, password: OLD_PASSWORD });
    const answers: number[] = [];
    const link = await resetLink(owner);
    answers.push((await unlink()).status);
    const trying = [1, 2, 3].map(() => storm(async () => {
      answers.push((await unlink()).status);
    }));
    const answer = await confirm(link, NEW_PASSWORD);
    const rounds = await Promise.all(trying.map((one) => one.stop()));
    answers.push((await unlink()).status);
    assertReset(answer, owner);
    assert.ok(rounds.every((n) => n > 2), `only ${rounds.join(' ')} tries during the reset`);
    assert.deepEqual(answers.filter((status) => status < 400), [], 'one was accepted');
    assert.equal(answers.some((status) => status >= 500), false, `a server error among ${[...new Set(answers)].join(' ')}`);
    assertClean(owner);
    survivors.push({ owner, fresh: await assertWorks(owner, NEW_PASSWORD) });
    graveyard.push({ what: 'log-in that tried to unlink', owner, hub: stolen });
  });
}

// ---------------------------------------------------------------- hub sign-out

async function signOut(test: TestFn): Promise<void> {
  await test('identity', 'signing out of the hub ends the game in the same browser, not the login', async () => {
    const owner = await signUp();
    const hub = tokens(await logIn(owner, OLD_PASSWORD), 'log-in');
    const game = await enterGame(hub.token, 'sproto');
    const state = async (token: string) => ((await call('profile.get', {}, token)).body as { session?: { state?: string } }).session?.state;
    assert.equal(await state(game.token), 'open');
    assert.equal((await call('account.sign_out', {}, game.token)).body.error, 'not_hub_session');
    assert.equal(await state(game.token), 'open');

    assert.deepEqual((await call('account.sign_out', {}, hub.token)).body, { ok: true });
    assert.equal(await state(game.token), 'signed_out');
    const late = await call('session.event', { eventId: 'sproto.boss_defeated', data: { boss: 'obama', elapsed: 60 }, key: 'after-sign-out' }, game.token);
    assert.ok(late.body.error, JSON.stringify(late.body));
    assert.equal(ticketBalance(owner.userId, 'sproto'), 0);

    // A ticket that was on its way when the player signed out.
    const waiting = await call('portal.enter', { game: 'sproto' }, hub.token);
    assert.ok(waiting.body.ticket);
    await call('account.sign_out', {}, hub.token);
    assert.equal((await redeemTicket(waiting.body.ticket, 'sproto')).status, 401);

    // Signing in again opens a new session; the old one stays signed out.
    const again = await enterGame(tokens(await logIn(owner, OLD_PASSWORD), 'log-in').token, 'sproto');
    assert.equal(await state(again.token), 'open');
    assert.equal(await state(game.token), 'signed_out');
  });
}

// ---------------------------------------------------------------- deleted accounts

function rows(table: string, userId: string): number {
  return num(`SELECT count(*) FROM game.${table} WHERE user_id = '${sqlId(userId)}'`);
}

/** Where the clean-up after a deletion stands: a second one follows a day after the first, and ends it. */
function cleanUp(owner: Owner): string {
  return psql(`SELECT COALESCE((SELECT CASE WHEN erased_at IS NULL THEN 'asked' ELSE 'done once' END FROM game.account_erase WHERE user_id = '${sqlId(owner.userId)}'), 'over')`);
}

async function friends(token: string): Promise<string[]> {
  const response = await fetch(`${BASE}/v2/friend`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
  assert.equal(response.status, 200);
  const list = (await response.json()) as { friends?: { user?: { id?: string } }[] };
  return (list.friends ?? []).map((friend) => friend.user?.id ?? '');
}

/** An account with a pet, Tickets, a Relic, a cloud save and a recovery code. */
async function richAccount(): Promise<{ owner: Owner; hub: Tokens; game: Tokens }> {
  const owner = await signUp();
  const hub = tokens(await logIn(owner, OLD_PASSWORD), 'log-in');
  const game = await enterGame(hub.token, 'sproto');
  for (const boss of ['tinubu', 'obama']) {
    const beaten = await call('session.event', { eventId: 'sproto.boss_defeated', data: { boss, elapsed: 60 }, key: `rich-${boss}` }, game.token);
    assert.equal(beaten.body.error, undefined, JSON.stringify(beaten.body));
  }
  assert.ok((await call('recovery.create', {}, hub.token)).body.code);
  assert.ok(rows('item_owned', owner.userId) > 0 && rows('relic_claim', owner.userId) > 0);
  assert.ok(ticketBalance(owner.userId, 'sproto') > 0);
  return { owner, hub, game };
}

async function deletions(test: TestFn): Promise<void> {
  await test('identity', 'a deleted account is gone, and the same email starts at zero', async () => {
    const { owner, hub, game } = await richAccount();
    const friend = await guest();
    assert.equal((await account(hub.token, 'POST', `/v2/friend?ids=${friend.userId}`)).status, 200);
    assert.equal((await account(friend.token, 'POST', `/v2/friend?ids=${owner.userId}`)).status, 200);
    assert.deepEqual(await friends(friend.token), [owner.userId]);
    const ledger = rows('tickets_ledger', owner.userId);
    const socket = await Socket.open(hub.token);
    // A report from a direct chat, whose id is made of both players' ids.
    const chat = (await socket.ask({ channel_join: { target: friend.userId, type: 2, persistence: true, hidden: false } })).channel?.id ?? '';
    assert.ok(chat.includes(owner.userId), `direct chat ${chat}`);
    const report = { channelId: chat, messageId: 'dup', userId: friend.userId, text: 'rude words', reason: 'abuse' };
    assert.deepEqual((await call('chat.report', report, hub.token)).body, { ok: true });

    assert.ok((await account(game.token, 'DELETE', '/v2/account')).status >= 400, 'a game login deleted the account');
    assert.equal(exists(owner.userId), true);
    assert.equal((await account(hub.token, 'DELETE', '/v2/account')).status, 200);

    assert.equal(exists(owner.userId), false);
    for (const table of ['item_owned', 'recovery_code', 'auth_ticket', 'portal_attempt', 'account_identity']) {
      assert.equal(rows(table, owner.userId), 0, table);
    }
    assert.equal(cleanUp(owner), 'done once');
    assert.equal(rows('tickets_ledger', owner.userId), ledger, 'money stays in the books');
    const kept = psql(`SELECT COALESCE(reporter::text, 'nobody') || '|' || channel_id || '|' || text FROM game.chat_report WHERE target = '${sqlId(friend.userId)}'`);
    assert.equal(kept, 'nobody||rude words', 'the report stays, without the reporter');
    assert.equal(num(`SELECT count(*) FROM game.game_session WHERE user_id = '${sqlId(owner.userId)}' AND state = 'open'`), 0);
    assert.deepEqual(await friends(friend.token), []);
    await until('the socket to close', () => socket.closed, 3_000);
    socket.close();
    const stale: Stale = { what: 'deleted account', owner, hub, game, deleted: true };
    graveyard.push(stale);
    await assertStaleDead(stale, 'either');

    // The same name and email, by the hub's own sign-up.
    const newcomer = await guest();
    const claimed = await call('account.claim', { username: owner.username, email: owner.email, password: NEW_PASSWORD }, newcomer.token);
    assert.equal(claimed.body.claimed, true, JSON.stringify(claimed.body));
    const mine = tokens(await logIn(owner, NEW_PASSWORD), 'the new account');
    assert.equal(claims(mine.token).uid, newcomer.userId);
    assert.notEqual(newcomer.userId, owner.userId);
    assert.deepEqual(await friends(mine.token), []);
    const profile = (await call('profile.get', {}, mine.token)).body as { relics?: string[]; tickets?: Record<string, number> };
    assert.deepEqual(profile.relics, [], JSON.stringify(profile));
    assert.equal(ticketBalance(newcomer.userId, 'sproto'), 0);
    assert.equal(rows('item_owned', newcomer.userId), 0);
    assert.equal((await logIn(owner, OLD_PASSWORD)).status, 401, 'the old password');
  });

  // Nakama drops the error of an after-hook: the player gets a 200 and nobody would ever know.
  await test('identity', 'a deletion whose clean-up failed is finished by the hourly run', async () => {
    const { owner, hub } = await richAccount();
    psql(`CREATE FUNCTION game_dup.refuse() RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN RAISE EXCEPTION 'dup: clean-up refused'; END; $fn$;
      CREATE TRIGGER dup_refuse BEFORE DELETE ON game.item_owned FOR EACH ROW WHEN (OLD.user_id = '${sqlId(owner.userId)}') EXECUTE FUNCTION game_dup.refuse()`);
    try {
      assert.equal((await account(hub.token, 'DELETE', '/v2/account')).status, 200);
    } finally {
      psql('DROP TRIGGER IF EXISTS dup_refuse ON game.item_owned');
    }
    assert.equal(exists(owner.userId), false);
    assert.ok(rows('item_owned', owner.userId) > 0, 'the clean-up did not fail; the test held nothing');
    assert.equal(rows('recovery_code', owner.userId), 1, 'a failed clean-up is undone as a whole');
    assert.equal(cleanUp(owner), 'asked', 'the note for the hourly run');

    const walkIn = async () => {
      const passer = await guest();
      assert.ok((await call('portal.enter', { game: 'sproto' }, passer.token)).body.ticket);
    };
    // Not due yet: the last run was less than an hour ago.
    psql(`UPDATE game.account_erase SET asked_at = now() - interval '2 minutes' WHERE user_id = '${sqlId(owner.userId)}';
      UPDATE game.maint_sweep SET ran_at = now() WHERE name = 'account_erase'`);
    await walkIn();
    assert.equal(cleanUp(owner), 'asked');
    const hourLater = `UPDATE game.maint_sweep SET ran_at = now() - interval '2 hours' WHERE name = 'account_erase'`;
    psql(hourLater);
    await walkIn();
    for (const table of ['item_owned', 'recovery_code']) assert.equal(rows(table, owner.userId), 0, table);
    assert.equal(cleanUp(owner), 'done once');

    // Something that was still running wrote the player's name again. A day later that goes too.
    psql(`INSERT INTO game.account_identity (user_id) VALUES ('${sqlId(owner.userId)}'); ${hourLater}`);
    await walkIn();
    assert.equal(cleanUp(owner), 'done once', 'the second clean-up came too early');
    psql(`UPDATE game.account_erase SET erased_at = now() - interval '25 hours' WHERE user_id = '${sqlId(owner.userId)}'; ${hourLater}`);
    await walkIn();
    assert.equal(cleanUp(owner), 'over');
    assert.equal(rows('account_identity', owner.userId), 0);
    assert.ok(rows('tickets_ledger', owner.userId) > 0, 'money stays in the books');
  });

  /**
   * A world writes characters with nk.storageWrite, which is one transaction, and storage rows refer to
   * users. The deleted player here was never saved, which is the harder case for the world: their save fails.
   * One write with both characters, when a world shuts down, is in unit/identity_world.test.ts.
   */
  await test('identity', "deleting an account in a People's Bitcoin world does not stop others there from being saved", async () => {
    const enter = async () => {
      const who = await guest();
      const game = await enterGame(who.token, PB);
      const listed = await call('pb.worlds', {}, game.token);
      const { worlds } = listed.body as { worlds?: { matchId: string; sim: string }[] };
      const world = worlds?.[0];
      assert.ok(world, JSON.stringify(listed.body));
      const socket = await Socket.open(game.token);
      const joined = await socket.ask({ match_join: { match_id: world.matchId } });
      assert.ok(joined.match, JSON.stringify(joined));
      socket.sendMatch(world.matchId, 1, { proto: 1, sim: world.sim });
      await until('the world to answer', () => (socket.seen.get(101) ?? 0) > 0);
      return { who, socket, matchId: world.matchId };
    };
    /** '' while there is no saved character. Each save has a new version. */
    const saved = (who: Guest) => psql(`SELECT max(version) FROM storage WHERE collection = 'pb_character' AND user_id = '${sqlId(who.userId)}'`);
    const [gone, leaving, staying] = [await enter(), await enter(), await enter()];
    assert.equal(gone.matchId, leaving.matchId);
    assert.equal(gone.matchId, staying.matchId);

    assert.equal((await account(gone.who.token, 'DELETE', '/v2/account')).status, 200);
    await until('the deleted player to drop out', () => gone.socket.closed, 3_000);
    // The world saves a player about 10 s after they left, and each of them once a minute besides.
    const failed = `logout save of ${gone.who.userId} failed`;
    await until('the save of the deleted player to fail', () => compose(['logs', '--no-log-prefix', '--since', '2m', 'nakama']).includes(failed), 30_000);
    const version = saved(leaving.who);
    leaving.socket.close();
    await until('the other player to be saved after that', () => saved(leaving.who) !== version, 30_000);
    assert.equal(saved(gone.who), '');

    // The world itself goes on for the third.
    const before = staying.socket.seen.get(103) ?? 0;
    await until('the world to go on', () => (staying.socket.seen.get(103) ?? 0) > before, 5_000);
    assert.equal(staying.socket.closed, false);
    staying.socket.close();
  });
}

// ---------------------------------------------------------------- the same again after a restart

async function afterRestart(test: TestFn): Promise<void> {
  await test('identity', 'after a server restart every old login is still dead and every new one still works', async () => {
    assert.ok(graveyard.length > 0 && survivors.length > 0, 'nothing to check: run the whole identity group');
    compose(['restart', 'nakama']);
    await waitReady();
    // Nakama's logout list is empty now. An old token that has not expired is a good one to it.
    for (const stale of graveyard) await assertStaleDead(stale, 'hub');

    const first = graveyard.find((stale) => stale.hub && stale.game && !stale.deleted) as Required<Stale>;
    // The same over a socket, which looks at its token only when it opens.
    const socket = await Socket.open(first.hub.token);
    assert.equal((await socket.rpc('portal.enter', { game: 'sproto' })).error, 'unauthorized');
    assert.equal((await socket.rpc('recovery.create', {})).error, 'unauthorized');
    socket.close();
    // A game page that comes back learns that it was signed out.
    const profile = (await call('profile.get', {}, first.game.token)).body as { session?: { state?: string } };
    assert.equal(profile.session?.state, 'signed_out', JSON.stringify(profile));

    for (const { owner, fresh } of survivors) {
      assertCleanLogins(owner);
      assert.equal((await logIn(owner, OLD_PASSWORD)).status, 401, 'old password');
      await enterGame(tokens(await refresh(fresh.refresh), 'the login made after the reset').token, 'sproto');
    }
  });
}

/** After the owner has played again: no device and no code came back. */
function assertCleanLogins(owner: Owner): void {
  assert.equal(devices(owner.userId), 0, 'linked devices');
  assert.equal(rows('recovery_code', owner.userId), 0, 'recovery codes');
}
