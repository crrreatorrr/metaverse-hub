// What the identity tests share: accounts, reset mails and links, game sessions, moving time.
// docs/contracts/sign-in-import.md.
import { createHash, randomBytes } from 'node:crypto';
import type { LoadedModule } from '../unit/harness';
import { openGameSession, uuid, type Pg, type Row } from './rig';

/** A signed-up account: a `users` row with an email, and the same in the harness's fake Nakama accounts. */
export function addAccount(pg: Pg, username: string, email: string = `${username}@example.test`): string {
  const id = uuid(1);
  pg.run('INSERT INTO users (id, username, email) VALUES ($1::uuid, $2, $3)', [id, username, email]);
  pg.mod.nk.accounts.set(id, { user: { userId: id, username }, email });
  return id;
}

export const hex = (): string => randomBytes(32).toString('hex');
export const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

/** `value` of a query with one row and one column named v. */
export function one(pg: Pg, sql: string, args: readonly unknown[] = []): string | null {
  return pg.run(sql, args)[0]?.v ?? null;
}
export const isTrue = (pg: Pg, sql: string, args: readonly unknown[] = []): boolean => one(pg, sql, args) === 't';

// ---------------------------------------------------------------- reset mails

export interface Mail { id: string; kind: string; to: string; username: string; expiresAt: number }
export interface Consumed { error?: string; userId?: string; email?: string; username?: string }

/** game.account_reset_request. Returns the id of the one row it wrote. */
export function request(pg: Pg, identifier: string): string {
  const id = uuid(5);
  pg.run('SELECT game.account_reset_request($1::uuid, $2)', [id, identifier]);
  return id;
}

export const mailRow = (pg: Pg, id: string): Row => pg.run('SELECT *, encode(token_hash, \'hex\') AS hash FROM game.account_mail WHERE id = $1::uuid', [id])[0]!;
export const stateOf = (pg: Pg, id: string): string | null => one(pg, 'SELECT state AS v FROM game.account_mail WHERE id = $1::uuid', [id]);

/** game.account_mail_claim with the hash of a new link. */
export function claim(pg: Pg, hash: string = hex()): { mail: Mail | null; hash: string } {
  const answer = JSON.parse(one(pg, 'SELECT game.account_mail_claim($1)::text AS v', [hash])!) as { mail: Mail | null };
  return { mail: answer.mail, hash };
}

/** Asks for a mail, claims it and marks it sent. Returns the link's hash and the mail row's id. */
export function sentLink(pg: Pg, identifier: string): { hash: string; id: string } {
  const id = request(pg, identifier);
  const { mail, hash } = claim(pg);
  if (mail?.id !== id) throw new Error(`the claim gave ${JSON.stringify(mail)} and not the mail for ${identifier}`);
  pg.run("UPDATE game.account_mail SET state = 'sent' WHERE id = $1::uuid", [id]);
  return { hash, id };
}

export const consume = (pg: Pg, hash: string): Consumed => JSON.parse(one(pg, 'SELECT game.account_reset_consume($1)::text AS v', [hash])!) as Consumed;

/** Lets time pass for every reset mail. */
export function minutesPass(pg: Pg, minutes: number): void {
  pg.run(`UPDATE game.account_mail SET created_at = created_at - d, claimed_until = claimed_until - d,
      token_expires_at = token_expires_at - d, token_used_at = token_used_at - d
    FROM (SELECT $1 * interval '1 minute' AS d) t`, [minutes]);
}

// ---------------------------------------------------------------- what a reset ends

/** Leaves an open game session, an unused ticket and a recovery code, as a player in a game has. */
export function signedInGame(pg: Pg, user: string, game = 'nobu'): { sid: string; ticket: string } {
  const sid = openGameSession(pg, user, game);
  const ticket = hex();
  pg.run(`INSERT INTO game.auth_ticket (ticket_hash, user_id, game_id, session_id, ranked, expires_at)
      VALUES (decode($1, 'hex'), $2::uuid, $3, $4::uuid, false, now() + interval '60 seconds');
    INSERT INTO game.recovery_code (user_id, code_hash) VALUES ($2::uuid, decode($5, 'hex')) ON CONFLICT DO NOTHING`, [ticket, user, game, sid, hex()]);
  return { sid, ticket };
}

/** One line about what is left of a player's logins: 'open=1 tickets=1 code=1 cutoff=f'. */
export const left = (pg: Pg, user: string): string => one(pg, `SELECT format('open=%s tickets=%s code=%s cutoff=%s',
    (SELECT count(*) FROM game.game_session WHERE user_id = $1::uuid AND state = 'open'),
    (SELECT count(*) FROM game.auth_ticket WHERE user_id = $1::uuid AND used_at IS NULL),
    (SELECT count(*) FROM game.recovery_code WHERE user_id = $1::uuid),
    EXISTS (SELECT 1 FROM game.account_identity WHERE user_id = $1::uuid AND sessions_valid_after IS NOT NULL)) AS v`, [user])!;

export interface View {
  account: { name: string | null; guest: boolean; matureOk: boolean };
  session: { state: string; leaseUntil: number } | null;
}
export const view = (pg: Pg, user: string, sid: string | null): View | null =>
  JSON.parse(one(pg, "SELECT COALESCE(game.account_view($1::uuid, $2::uuid)::text, 'null') AS v", [user, sid]) ?? 'null') as View | null;

// ---------------------------------------------------------------- the parts of Nakama a login goes through

export interface Login { userId: string; vars: Record<string, string>; userSessionExp: number }
const TOKEN_SECONDS = 7200;
/** A log-in that starts now, as Nakama hands it to an RPC. `vars` come from the module's own log-in hook. */
export function logIn(mod: LoadedModule, user: string): Login {
  const { account } = mod.before('registerBeforeAuthenticateEmail', {}, { account: { email: 'x@example.test', password: 'whatever it is' }, create: false }) as { account: { vars: Record<string, string> } };
  return { userId: user, vars: { ...account.vars }, userSessionExp: Math.floor(Date.now() / 1000) + TOKEN_SECONDS };
}

/** The same for a portal ticket: the login of a game's page. Throws when the ticket is refused. */
export function redeem(mod: LoadedModule, ticket: string, game: string): Login {
  const { account } = mod.before('registerBeforeAuthenticateCustom', {}, { account: { id: `t:${ticket}`, vars: { game } }, create: false }) as { account: { id: string; vars: Record<string, string> } };
  return { userId: account.id.replace(/^hub:/, ''), vars: { ...account.vars }, userSessionExp: Math.floor(Date.now() / 1000) + TOKEN_SECONDS };
}

/** A refresh token of this login, with the claims Nakama writes. */
export function refreshToken(login: Login): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
  return [part({ alg: 'HS256' }), part({ uid: login.userId, usn: 'x', vrs: login.vars, iat: login.userSessionExp - TOKEN_SECONDS, exp: login.userSessionExp + 100 }), 'signature'].join('.');
}

export interface FakeNakama { passwords: Map<string, string>; logouts: { user: string; cutoffPassed: boolean }[] }
/** Nakama's account calls on this database's `users` and `user_device`, where the module's own SQL reads them. */
export function nakama(pg: Pg, mod: LoadedModule = pg.mod): FakeNakama {
  const fake: FakeNakama = { passwords: new Map(), logouts: [] };
  Object.assign(mod.nk, {
    accountGetId(userId: string) {
      const [row] = pg.run('SELECT username, email, custom_id, (SELECT json_agg(json_build_object(\'id\', d.id)) FROM user_device d WHERE d.user_id = u.id)::text AS devices FROM users u WHERE id = $1::uuid', [userId]);
      if (!row) throw new Error('account not found');
      return { user: { userId, username: row.username }, email: row.email || '', customId: row.custom_id || '', devices: JSON.parse(row.devices || '[]') as unknown[] };
    },
    linkEmail(userId: string, email: string, password: string) {
      pg.run('UPDATE users SET email = $2 WHERE id = $1::uuid', [userId, email]);
      fake.passwords.set(userId, password);
    },
    linkCustom: (userId: string, id: string) => void pg.run('UPDATE users SET custom_id = $2 WHERE id = $1::uuid', [userId, id]),
    unlinkDevice: (userId: string, id: string) => void pg.run('DELETE FROM user_device WHERE id = $2 AND user_id = $1::uuid', [userId, id]),
    sessionLogout(user: string) {
      fake.logouts.push({ user, cutoffPassed: isTrue(pg, 'SELECT clock_timestamp() >= sessions_valid_after AS v FROM game.account_identity WHERE user_id = $1::uuid', [user]) });
    },
    authenticateTokenGenerate: (userId: string, _name: string, _exp: number | null, vars: Record<string, string>) =>
      ({ token: refreshToken({ userId, vars, userSessionExp: Math.floor(Date.now() / 1000) + TOKEN_SECONDS }), exp: 0 }),
  });
  return fake;
}
