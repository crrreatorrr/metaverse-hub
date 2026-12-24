// The account area (docs/contracts/sign-in-import.md): password reset by email code, the login cutoff
// behind it, hub sign-out, the 18+ answer, the "imported" note for progress made before signing in, and
// what happens to a deleted account's rows. Migration 0091.
//
// The rule everything here serves: after a password reset no login, ticket, recovery code or socket from
// before it may make a new login, also after a server restart. Nakama keeps its own logout list only in
// memory, so the cutoff lives in game.account_identity.sessions_valid_after, and every place that makes a
// login, ticket or code asks game.login_ok with the time at which the caller's login started (`auth_at`).
//
// Lock order: portal:<user>, then event:<user>, then economy:<user>, then rows. Nothing that holds a row
// or one of the later two may ask for portal:.
//
// lock_timeout as in 0090 (games/hub_game_ref.ts says why). Here the wait would be for game.game_ref, which
// progress_import refers to.
HubSchema.register({
  id: "0091_hub_identity",
  statements: [
    "SET LOCAL lock_timeout = '10s'",
    `CREATE TABLE IF NOT EXISTS game.account_identity (
  user_id uuid PRIMARY KEY,
  mature_ok_at timestamptz,
  verified_email text,
  email_verified_at timestamptz,
  sessions_valid_after timestamptz,
  games_signed_out_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
)`,
    `CREATE TABLE IF NOT EXISTS game.progress_import (
  user_id uuid NOT NULL,
  game_id text NOT NULL REFERENCES game.game_ref (id),
  decision text NOT NULL CHECK (decision = 'imported'),
  decided_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, game_id)
)`,
    // One row is one request, one mail and at most one working link.
    `CREATE TABLE IF NOT EXISTS game.account_mail (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind = 'password_reset'),
  user_id uuid,              -- null: no such account, or over the limit. Written anyway, so both cases do the same work
  email text,
  state text NOT NULL CHECK (state IN ('queued', 'claimed', 'sent', 'failed', 'void')),
  attempts integer NOT NULL DEFAULT 0,
  claimed_until timestamptz,
  token_hash bytea UNIQUE,
  token_expires_at timestamptz,
  token_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((user_id IS NULL) = (email IS NULL))
)`,
    `CREATE INDEX IF NOT EXISTS account_mail_due ON game.account_mail (created_at) WHERE state IN ('queued', 'claimed')`,
    `CREATE INDEX IF NOT EXISTS account_mail_user ON game.account_mail (user_id, created_at)`,
    // §4.10: deletions that were asked for, until the second clean-up.
    `CREATE TABLE IF NOT EXISTS game.account_erase (
  user_id uuid PRIMARY KEY,
  asked_at timestamptz NOT NULL DEFAULT now(),
  erased_at timestamptz       -- the first clean-up. A second one follows a day later and removes this row
)`,
    `INSERT INTO game.maint_sweep (name, ran_at) VALUES ('account_erase', now()) ON CONFLICT (name) DO NOTHING`,
    `INSERT INTO game.server_flags (key, state) VALUES
  ('password_reset_email', 'off'), ('portal_mature_gate', 'off')
ON CONFLICT (key) DO NOTHING`,
    // p_login_at: epoch second at which the login started. NULL is refused once there is a cutoff.
    // False too for an account that no longer exists.
    `CREATE OR REPLACE FUNCTION game.login_ok(p_user uuid, p_login_at bigint)
RETURNS boolean LANGUAGE sql STABLE AS $fn$
  SELECT EXISTS (SELECT 1 FROM users WHERE id = p_user) AND NOT EXISTS (
    SELECT 1 FROM game.account_identity
    WHERE user_id = p_user AND sessions_valid_after IS NOT NULL
      AND (p_login_at IS NULL OR p_login_at < extract(epoch FROM sessions_valid_after))
  )
$fn$`,
    `CREATE OR REPLACE FUNCTION game.account_revoke(p_user uuid)
RETURNS void LANGUAGE plpgsql AS $fn$
DECLARE
  v_now timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('portal:' || p_user::text, 0));
  v_now := clock_timestamp();  -- after the lock: now() is when the transaction began
  INSERT INTO game.account_identity AS i
    (user_id, verified_email, email_verified_at, sessions_valid_after, games_signed_out_at)
  VALUES (p_user, (SELECT email FROM users WHERE id = p_user), v_now, date_trunc('second', v_now) + interval '1 second', v_now)
  ON CONFLICT (user_id) DO UPDATE SET
    verified_email = EXCLUDED.verified_email,
    email_verified_at = EXCLUDED.email_verified_at,
    sessions_valid_after = EXCLUDED.sessions_valid_after,
    games_signed_out_at = EXCLUDED.games_signed_out_at,
    updated_at = v_now;
  DELETE FROM game.recovery_code WHERE user_id = p_user;
  UPDATE game.game_session SET state = 'closed' WHERE user_id = p_user AND state = 'open';
  UPDATE game.auth_ticket SET used_at = v_now WHERE user_id = p_user AND used_at IS NULL;
  UPDATE game.account_mail SET state = 'void'
  WHERE user_id = p_user AND token_used_at IS NULL AND created_at > now() - interval '1 day';
END;
$fn$`,
    `CREATE OR REPLACE FUNCTION game.account_sign_out(p_user uuid)
RETURNS void LANGUAGE plpgsql AS $fn$
DECLARE
  v_now timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('portal:' || p_user::text, 0));
  v_now := clock_timestamp();
  INSERT INTO game.account_identity (user_id, games_signed_out_at) VALUES (p_user, v_now)
  ON CONFLICT (user_id) DO UPDATE SET games_signed_out_at = v_now, updated_at = v_now;
  UPDATE game.game_session SET state = 'closed' WHERE user_id = p_user AND state = 'open';
  UPDATE game.auth_ticket SET used_at = v_now WHERE user_id = p_user AND used_at IS NULL;
END;
$fn$`,
    // Replaces the INSERT in portal.enter. False: the login is from before a reset, and the session just opened is closed.
    `CREATE OR REPLACE FUNCTION game.portal_ticket_store(
  p_ticket_hash text, p_user uuid, p_game text, p_session uuid,
  p_ranked boolean, p_exp double precision, p_login_at bigint
) RETURNS boolean LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('portal:' || p_user::text, 0));
  IF NOT game.login_ok(p_user, p_login_at) THEN
    UPDATE game.game_session SET state = 'closed' WHERE session_id = p_session AND state = 'open';
    RETURN false;
  END IF;
  INSERT INTO game.auth_ticket (ticket_hash, user_id, game_id, session_id, ranked, expires_at)
  VALUES (decode(p_ticket_hash, 'hex'), p_user, p_game, p_session, p_ranked, to_timestamp(p_exp));
  RETURN true;
END;
$fn$`,
    `CREATE OR REPLACE FUNCTION game.recovery_create_checked(p_user uuid, p_hash text, p_login_at bigint)
RETURNS jsonb LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('portal:' || p_user::text, 0));
  IF NOT game.login_ok(p_user, p_login_at) THEN
    RETURN jsonb_build_object('error', 'unauthorized');
  END IF;
  RETURN game.recovery_create(p_user, p_hash);
END;
$fn$`,
    // Moves the guest's device to the recovered account. False: a reset came after p_started_at, or the device is not the guest's any more.
    `CREATE OR REPLACE FUNCTION game.recovery_move_device(p_original uuid, p_guest uuid, p_device_hash text, p_started_at bigint)
RETURNS boolean LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('portal:' || p_original::text, 0));
  IF NOT game.login_ok(p_original, p_started_at) THEN RETURN false; END IF;
  UPDATE user_device SET user_id = p_original
  WHERE user_id = p_guest AND encode(sha256(convert_to(id, 'UTF8')), 'hex') = p_device_hash;
  RETURN FOUND;
END;
$fn$`,
    // p_identifier is already trimmed, lowercased and checked for shape. With '@' it is an email, else a username:
    // a device guest can give itself any username, somebody's email included.
    `CREATE OR REPLACE FUNCTION game.account_reset_request(p_id uuid, p_identifier text)
RETURNS void LANGUAGE plpgsql AS $fn$
DECLARE
  v_user uuid;
  v_email text;
  v_recent integer;
BEGIN
  -- Two queries, not one with a CASE: that one reads the whole table, and its time tells how old an account is.
  IF position('@' IN p_identifier) > 0 THEN
    SELECT id, email INTO v_user, v_email FROM users
    WHERE email = p_identifier AND disable_time = '1970-01-01 00:00:00+00';
  ELSE
    SELECT id, email INTO v_user, v_email FROM users
    WHERE username = p_identifier AND COALESCE(email, '') <> '' AND disable_time = '1970-01-01 00:00:00+00';
  END IF;
  -- The lock and the count also without an account, so that quick requests wait for each other in both cases.
  PERFORM pg_advisory_xact_lock(hashtextextended('account-mail:' || COALESCE(v_user::text, p_identifier), 0));
  -- Sent, or account_mail_claim may still send it. A link that was used is no help any more, so it does not count.
  SELECT count(*) INTO v_recent FROM game.account_mail
  WHERE user_id = v_user AND token_used_at IS NULL AND created_at > now() - interval '30 minutes'
    AND (state = 'sent' OR (state IN ('queued', 'claimed')
      AND created_at > now() - interval '15 minutes' AND (attempts < 3 OR claimed_until > now())));
  IF v_recent >= 3 THEN
    v_user := NULL;
    v_email := NULL;
  END IF;
  INSERT INTO game.account_mail (id, kind, user_id, email, state)
  VALUES (p_id, 'password_reset', v_user, v_email, CASE WHEN v_user IS NULL THEN 'void' ELSE 'queued' END);
END;
$fn$`,
    // Also the worker's heartbeat, whether or not there is mail.
    `CREATE OR REPLACE FUNCTION game.account_mail_claim(p_token_hash text)
RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_row game.account_mail%ROWTYPE;
  v_username text;
BEGIN
  INSERT INTO game.maint_sweep (name, ran_at) VALUES ('account_mail', now())
  ON CONFLICT (name) DO UPDATE SET ran_at = now();
  DELETE FROM game.account_mail WHERE created_at < now() - interval '1 day';
  SELECT * INTO v_row FROM game.account_mail
  WHERE (state = 'queued' OR (state = 'claimed' AND claimed_until < now()))
    AND attempts < 3 AND token_used_at IS NULL AND created_at > now() - interval '15 minutes'
  ORDER BY created_at
  LIMIT 1
  FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('mail', NULL);
  END IF;
  UPDATE game.account_mail SET
    state = 'claimed', attempts = attempts + 1, claimed_until = now() + interval '2 minutes',
    token_hash = decode(p_token_hash, 'hex'), token_expires_at = now() + interval '30 minutes'
  WHERE id = v_row.id;
  SELECT username INTO v_username FROM users WHERE id = v_row.user_id;
  RETURN jsonb_build_object('mail', jsonb_build_object(
    'id', v_row.id, 'kind', v_row.kind, 'to', v_row.email, 'username', v_username,
    'expiresAt', floor(extract(epoch FROM now() + interval '30 minutes') * 1000)::bigint));
END;
$fn$`,
    // Step 1 of account.reset_confirm. The lock comes before the row, or two links of one account could deadlock.
    `CREATE OR REPLACE FUNCTION game.account_reset_consume(p_token_hash text)
RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_user uuid;
  v_email text;
  v_username text;
BEGIN
  SELECT user_id INTO v_user FROM game.account_mail WHERE token_hash = decode(p_token_hash, 'hex');
  IF v_user IS NULL THEN
    RETURN jsonb_build_object('error', 'reset_invalid');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('portal:' || v_user::text, 0));
  UPDATE game.account_mail m SET token_used_at = now()
  FROM users u
  WHERE m.token_hash = decode(p_token_hash, 'hex')
    AND m.state <> 'void' AND m.token_used_at IS NULL AND m.token_expires_at > now()
    AND u.id = m.user_id AND u.email = m.email AND u.disable_time = '1970-01-01 00:00:00+00'
  RETURNING m.email, u.username INTO v_email, v_username;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'reset_invalid');
  END IF;
  PERFORM game.account_revoke(v_user);
  RETURN jsonb_build_object('userId', v_user, 'email', v_email, 'username', v_username);
END;
$fn$`,
    // What profile.get adds. 'session' is null when there is no such row; the RPC then leaves it out.
    `CREATE OR REPLACE FUNCTION game.account_view(p_user uuid, p_session uuid)
RETURNS jsonb LANGUAGE sql STABLE AS $fn$
  SELECT jsonb_build_object(
    'account', jsonb_build_object(
      'name', CASE WHEN COALESCE(u.email, '') = '' THEN NULL ELSE u.username END,
      'guest', COALESCE(u.email, '') = '',
      'matureOk', i.mature_ok_at IS NOT NULL),
    'session', (
      SELECT jsonb_build_object(
        'state', CASE
          WHEN s.state = 'open' AND s.lease_until > now() THEN 'open'
          WHEN i.games_signed_out_at IS NOT NULL AND s.opened_at <= i.games_signed_out_at THEN 'signed_out'
          WHEN s.lease_until <= now() THEN 'expired'
          WHEN EXISTS (SELECT 1 FROM game.game_session o WHERE o.user_id = u.id AND o.state = 'open') THEN 'superseded'
          ELSE 'closed' END,
        'leaseUntil', floor(extract(epoch FROM s.lease_until) * 1000)::bigint)
      FROM game.game_session s WHERE s.session_id = p_session AND s.user_id = u.id))
  FROM users u LEFT JOIN game.account_identity i ON i.user_id = u.id
  WHERE u.id = p_user
$fn$`,
    // §4.10. Only once Nakama has deleted the account. A second run changes nothing. False: the account still exists.
    `CREATE OR REPLACE FUNCTION game.account_erase_run(p_user uuid)
RETURNS boolean LANGUAGE plpgsql AS $fn$
BEGIN
  IF EXISTS (SELECT 1 FROM users WHERE id = p_user) THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('portal:' || p_user::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('event:' || p_user::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('economy:' || p_user::text, 0));
  UPDATE game.game_session SET state = 'closed' WHERE user_id = p_user AND state = 'open';
  DELETE FROM game.account_identity WHERE user_id = p_user;
  DELETE FROM game.progress_import WHERE user_id = p_user;
  DELETE FROM game.account_mail WHERE user_id = p_user;
  DELETE FROM game.recovery_code WHERE user_id = p_user;
  DELETE FROM game.auth_ticket WHERE user_id = p_user;
  DELETE FROM game.portal_attempt WHERE user_id = p_user;
  DELETE FROM game.play_lease WHERE user_id = p_user;
  DELETE FROM game.godmode_user WHERE user_id = p_user;
  DELETE FROM game.fault_arm WHERE user_id = p_user;
  DELETE FROM game.chat_mute WHERE user_id = p_user;
  DELETE FROM game.item_owned WHERE user_id = p_user;
  DELETE FROM game.item_owned_pending WHERE user_id = p_user;
  DELETE FROM game.relic_claim_pending WHERE user_id = p_user;
  DELETE FROM game.score_best WHERE user_id = p_user;
  DELETE FROM game.ranked_score WHERE user_id = p_user;
  DELETE FROM game.chat_report WHERE target = p_user;
  -- The channel of a direct chat is made of both players' ids, also in a report about the other one.
  UPDATE game.chat_report SET reporter = NULLIF(reporter, p_user),
    channel_id = CASE WHEN strpos(channel_id, p_user::text) > 0 THEN '' ELSE channel_id END
  WHERE reporter = p_user OR strpos(channel_id, p_user::text) > 0;
  DELETE FROM game.feedback_image WHERE feedback_id IN (SELECT id FROM game.feedback WHERE user_id = p_user);
  -- The history of a report has no id, only the name it was sent under. So before that name goes.
  UPDATE game.feedback_event e SET by_name = 'Deleted player' FROM game.feedback f
  WHERE f.id = e.feedback_id AND f.user_id = p_user AND e.by_name = f.username;
  UPDATE game.feedback SET username = 'Deleted player', meta = '{}'::jsonb, has_image = false WHERE user_id = p_user;
  -- Rows of the server, not of the player: Nakama leaves them.
  DELETE FROM storage WHERE user_id = '00000000-0000-0000-0000-000000000000'
    AND ((collection = 'coop_verified_progress' AND key = p_user::text)
      OR (collection = 'sproto_sa_rl' AND key = 'sproto:sa:u:' || p_user::text)
      OR (collection = 'sproto_coop' AND key LIKE 'ckpt:%' AND jsonb_exists(value->'names', p_user::text)));
  -- Once more in a day: a Coop battle that is still running saves the names of its players again.
  DELETE FROM game.account_erase WHERE user_id = p_user AND erased_at < now() - interval '1 day';
  IF NOT FOUND THEN
    INSERT INTO game.account_erase AS e (user_id, erased_at) VALUES (p_user, now())
    ON CONFLICT (user_id) DO UPDATE SET erased_at = COALESCE(e.erased_at, now());
  END IF;
  RETURN true;
END;
$fn$`,
    "SET LOCAL lock_timeout = DEFAULT",
  ],
});

HubFeatures.add("identity.v1");
HubFeatures.add("import.v1");

namespace HubIdentity {
  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var USERNAME = /^[a-z0-9_-]{3,20}$/;
  var EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  var EMAIL_MAX = 254;

  /**
   * Nakama's session.token_expiry_sec, which the runtime cannot read. An access token's own time is its
   * expiry minus this. A unit test compares it with deploy/nakama/config.yml and server/docker-compose.yml.
   */
  export var TOKEN_EXPIRY_S = 7200;

  export var RESET_FLAG = "password_reset_email";
  export var MATURE_FLAG = "portal_mature_gate";

  export var PASSWORD_MIN = 8;
  /** bcrypt reads 72 bytes. With more, nk.linkEmail reports success and stores no password at all. */
  export var PASSWORD_MAX_BYTES = 72;
  export var PASSWORD_TEXT = "Passwords are 8 to 72 characters. Accents and emoji count as more than one.";

  var HOUR_MS = 60 * 60 * 1000;
  var REQUESTS_PER_USER = 5;
  var REQUESTS_PER_IP = 20;
  var CONFIRM_WINDOW_MS = 10 * 60 * 1000;
  var CONFIRMS_PER_USER = 10;
  var CONFIRMS_PER_IP = 30;

  var RESET_INVALID_TEXT = "This link does not work any more. Ask for a new one.";
  var RESET_FAILED_TEXT = "Your password may have changed. Ask for a new link to finish.";
  var RATE_TEXT = "Too many tries. Wait a while and try again.";

  // ---------------------------------------------------------------- the login's own time

  /** Epoch second now. Every hook that makes a login reads it on its first line, before any other work. */
  export function nowS(): number {
    return Math.floor(Date.now() / 1000);
  }

  /** The `auth_at` session variable: when the login started. */
  export function stamp(startedAt: number): string {
    return String(startedAt);
  }

  function epochSecond(value: unknown): number | null {
    if (typeof value === "string" && /^[0-9]{1,12}$/.test(value)) return Number(value);
    if (typeof value === "number" && isFinite(value) && value > 0) return Math.floor(value);
    return null;
  }

  /** The earlier of the two, or the only one there is. */
  function earlier(a: number | null, b: number | null): number | null {
    if (a === null) return b;
    if (b === null) return a;
    return a < b ? a : b;
  }

  /**
   * The epoch second at which the caller's login started. `auth_at` alone is not enough for a login from
   * before this release, and the token's own time alone is not enough because Nakama writes it only after
   * the password was checked, and anew at each refresh. Null: neither can be read.
   */
  export function loginAt(ctx: nkruntime.Context): number | null {
    var started = epochSecond(ctx.vars ? ctx.vars.auth_at : null);
    var expires = epochSecond(ctx.userSessionExp);
    return earlier(started, expires === null ? null : expires - TOKEN_EXPIRY_S);
  }

  /** False: the login is from before a password reset, or the account is gone. A failed read throws. */
  export function loginOk(nk: nkruntime.Nakama, userId: string, startedAt: number | null): boolean {
    var rows = nk.sqlQuery("SELECT game.login_ok($1::uuid, $2::bigint)::text AS result", [userId, startedAt]);
    if (!rows || !rows.length) throw new Error("empty_result");
    return isTrue(rows[0].result);
  }

  /** The same for the caller. Throws the code `unauthorized`. */
  export function requireLogin(ctx: nkruntime.Context, nk: nkruntime.Nakama): void {
    if (!ctx.userId || !UUID.test(ctx.userId) || !loginOk(nk, ctx.userId, loginAt(ctx))) throw new Error("unauthorized");
  }

  export function isTrue(value: unknown): boolean {
    return value === true || value === "true" || value === "t";
  }

  /**
   * Whose refresh token this is and when that login started, from its middle part. Nakama checks the
   * signature right after the hook, so a changed token gains nothing. Null: not readable.
   *
   * `vars` is set for a login from before `auth_at` existed: its own variables with `auth_at` added. Without
   * it, the new access token would count from the refresh and not from the login.
   */
  export function readRefreshToken(nk: nkruntime.Nakama, token: unknown): { userId: string; startedAt: number | null; vars: { [key: string]: string } | null } | null {
    if (typeof token !== "string") return null;
    var parts = token.split(".");
    if (parts.length !== 3) return null;
    try {
      // false: a token's parts carry no padding. With the default, two of three lengths fail.
      var claims = JSON.parse(nk.binaryToString(nk.base64UrlDecode(parts[1], false))) as { uid?: unknown; iat?: unknown; vrs?: { [key: string]: string } | null };
      if (!claims || typeof claims.uid !== "string" || !UUID.test(claims.uid)) return null;
      var own = claims.vrs || {};
      var said = epochSecond(own["auth_at"]);
      var issued = epochSecond(claims.iat);
      var vars: { [key: string]: string } | null = null;
      if (said === null && issued !== null) {
        vars = { auth_at: stamp(issued) };
        for (var key in own) if (key !== "auth_at") vars[key] = own[key];
      }
      return { userId: claims.uid, startedAt: earlier(said, issued), vars: vars };
    } catch (_e) {
      return null;
    }
  }

  // ---------------------------------------------------------------- passwords

  /** The one rule for every place that sets a password: reset, account.claim, sign-up and link email. */
  export function passwordOk(password: string): boolean {
    return password.length >= PASSWORD_MIN && HubRpc.utf8Length(password) <= PASSWORD_MAX_BYTES;
  }

  // ---------------------------------------------------------------- password reset by email

  function pepperedHash(ctx: nkruntime.Context, nk: nkruntime.Nakama, token: string): string {
    return nk.sha256Hash(HubRpc.pepper(ctx) + ":reset:" + token);
  }

  /** Both counters are used up by each call. An address is missing only on calls from the server itself. */
  function allowed(ctx: nkruntime.Context, nk: nkruntime.Nakama, name: string, perUser: number, perIp: number, windowMs: number): boolean {
    var now = Date.now();
    if (!HubRealtimeRpc.allow(nk, name + ":u:" + ctx.userId, perUser, windowMs, now)) return false;
    return !ctx.clientIp || HubRealtimeRpc.allow(nk, name + ":ip:" + ctx.clientIp, perIp, windowMs, now);
  }

  /** The flag is on for the caller, and the mail worker asked for mail in the last 5 minutes. */
  function resetAvailable(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama): boolean {
    if (!Flags.on(nk, RESET_FLAG, ctx.userId || "", logger)) return false;
    var rows = nk.sqlQuery(
      "SELECT EXISTS (SELECT 1 FROM game.maint_sweep WHERE name = 'account_mail' AND ran_at > now() - interval '5 minutes')::text AS result",
      [],
    );
    return !!rows && rows.length > 0 && isTrue(rows[0].result);
  }

  /** account.reset_status {} → { available }. Any login: the hub decides what the log-in form says. */
  export function resetStatus(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama): string {
    HubRpc.requireUser(ctx);
    return JSON.stringify({ available: resetAvailable(ctx, logger, nk) });
  }

  /**
   * account.reset_request { identifier } → { accepted: true }, whether or not the account exists. The mail
   * is only queued here: no token exists until the worker asks for it.
   */
  export function resetRequest(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    HubRpc.requireHub(ctx);
    var identifier = HubRpc.text(HubRpc.parse(payload), "identifier").trim().toLowerCase();
    var shaped = identifier.indexOf("@") >= 0 ? identifier.length <= EMAIL_MAX && EMAIL.test(identifier) : USERNAME.test(identifier);
    if (!shaped) return HubRpc.fail("bad_identifier", "Enter your username or your email");
    // About the service, never about the account.
    if (!resetAvailable(ctx, logger, nk)) return HubRpc.fail("reset_unavailable", "Password reset by email is not available yet.");
    if (!allowed(ctx, nk, "resetreq", REQUESTS_PER_USER, REQUESTS_PER_IP, HOUR_MS)) return HubRpc.fail("rate_limited", RATE_TEXT);
    // Encoded, because Nakama writes the arguments of a failed query into its log. That only keeps the address from
    // standing there in clear. A hash would not do: the lookup needs the index.
    nk.sqlExec("SELECT game.account_reset_request($1::uuid, convert_from(decode($2::text, 'hex'), 'UTF8'))", [nk.uuidv4(), nk.base16Encode(identifier)]);
    return JSON.stringify({ accepted: true });
  }

  /** Every device the account has now. One that cannot be unlinked throws: it would log in without a password. */
  function unlinkDevices(nk: nkruntime.Nakama, userId: string): number {
    var devices = nk.accountGetId(userId).devices || [];
    for (var i = 0; i < devices.length; i++) nk.unlinkDevice(userId, devices[i].id || "");
    return devices.length;
  }

  function revoke(nk: nkruntime.Nakama, userId: string): void {
    nk.sqlExec("SELECT game.account_revoke($1::uuid)", [userId]);
  }

  /**
   * Nakama's own logout and the open sockets. The logout comes first, so a dropped socket cannot come back
   * with its old token. A socket that stays open anyway still makes no login: game.login_ok refuses it.
   */
  function dropSessions(nk: nkruntime.Nakama, logger: nkruntime.Logger, userId: string): void {
    nk.sessionLogout(userId);
    var sockets = nk.streamUserList({ mode: 0, subject: userId });
    var failed: unknown = null;
    for (var i = 0; i < sockets.length; i++) {
      try {
        nk.sessionDisconnect(sockets[i].sessionId);
      } catch (e) {
        logger.warn("reset disconnect failed " + String(e));
        failed = failed || e;
      }
    }
    if (failed) throw failed;
  }

  /**
   * account.reset_confirm { token, password } → { reset: true, username }. The order is the contract's
   * §4.2, and each step is there for a reason: the link is used up and every old login cut off in one
   * transaction first, so a server that stops halfway leaves nobody in.
   */
  export function resetConfirm(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    HubRpc.requireHub(ctx);
    var body = HubRpc.parse(payload);
    var token = HubRpc.text(body, "token");
    var password = HubRpc.text(body, "password");
    // Neither of these uses up the link.
    if (!allowed(ctx, nk, "resetconf", CONFIRMS_PER_USER, CONFIRMS_PER_IP, CONFIRM_WINDOW_MS)) return HubRpc.fail("rate_limited", RATE_TEXT);
    if (!passwordOk(password)) return HubRpc.fail("bad_password", PASSWORD_TEXT);
    if (!/^[0-9a-f]{64}$/.test(token)) return HubRpc.fail("reset_invalid", RESET_INVALID_TEXT);

    // 1. The link, and the cutoff.
    var consumed = HubRpc.queryJson(nk, "SELECT game.account_reset_consume($1::text)::text AS result", [pepperedHash(ctx, nk, token)]);
    if (consumed.error) return HubRpc.fail("reset_invalid", RESET_INVALID_TEXT);
    var userId = String(consumed.userId);
    var email = String(consumed.email);
    try {
      // 2. A linked device would log in without a password.
      unlinkDevices(nk, userId);
      // 3. For the account's own email this replaces the password.
      nk.linkEmail(userId, email, password);
      // 4. Cuts off a log-in with the old password, and a device, that came between 1 and 3.
      revoke(nk, userId);
      if (unlinkDevices(nk, userId) > 0) revoke(nk, userId);
      // Nakama's logout spares tokens made in the same second, so the cutoff must have passed. At most 1 s.
      // After it, the player's own log-in with the new password works at once.
      nk.sqlQuery(
        "SELECT (pg_sleep(LEAST(1, GREATEST(0, extract(epoch FROM sessions_valid_after - clock_timestamp())))) IS NULL)::text AS result"
          + " FROM game.account_identity WHERE user_id = $1::uuid",
        [userId],
      );
      dropSessions(nk, logger, userId);
    } catch (e) {
      // The link is used and the old logins are cut off. A new link repeats everything.
      logger.error("password reset did not finish for " + userId + ": " + String(e));
      return HubRpc.fail("reset_failed", RESET_FAILED_TEXT);
    } finally {
      // Also when it did not finish: the old logins are cut off either way.
      SocialPresence.clear(nk, userId);
    }
    logger.info("password reset for " + userId);
    return JSON.stringify({ reset: true, username: String(consumed.username) });
  }

  /** The worker's calls carry the HTTP key and no user, as maint.* does. Caddy also answers 404 for them. */
  function fromWorker(ctx: nkruntime.Context): boolean {
    return !ctx.userId;
  }

  /**
   * account.mail_claim {} → { mail: null | { id, kind, to, username, token, expiresAt } }. The token is made
   * here and shown once; the table holds only its peppered hash. Each call is also the worker's heartbeat.
   */
  export function mailClaim(ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama): string {
    if (!fromWorker(ctx)) return HubRpc.fail("unauthorized", "Server only");
    var token = nk.base16Encode(nk.secureRandomBytes(32));
    var mail = HubRpc.queryJson(nk, "SELECT game.account_mail_claim($1::text)::text AS result", [pepperedHash(ctx, nk, token)]).mail as { [key: string]: unknown } | null;
    if (!mail) return JSON.stringify({ mail: null });
    return JSON.stringify({
      mail: { id: mail.id, kind: mail.kind, to: mail.to, username: mail.username, token: token, expiresAt: mail.expiresAt },
    });
  }

  /** What a worker's error may leave in the log: no address and no token. */
  function safeError(value: unknown): string {
    if (typeof value !== "string") return "";
    return value.substring(0, 500).replace(/\S*@\S*/g, "<address>").replace(/[0-9a-f]{32,}/gi, "<token>").replace(/\s+/g, " ").substring(0, 200);
  }

  /** account.mail_done { id, ok, retry?, error? } → { ok: true }. With `retry` the row stays claimed, for the next try. */
  export function mailDone(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    if (!fromWorker(ctx)) return HubRpc.fail("unauthorized", "Server only");
    var body = HubRpc.parse(payload);
    var id = HubRpc.text(body, "id");
    if (!UUID.test(id) || typeof body.ok !== "boolean") throw new Error("bad_json");
    if (body.retry !== undefined && typeof body.retry !== "boolean") throw new Error("bad_json");
    var rows = nk.sqlQuery(
      "UPDATE game.account_mail SET state = CASE WHEN $2::boolean THEN 'sent' WHEN $3::boolean THEN state ELSE 'failed' END"
        + " WHERE id = $1::uuid AND state = 'claimed' RETURNING state",
      [id, body.ok, body.retry === true],
    );
    if (!rows || !rows.length) return HubRpc.fail("not_found", "No such mail is being sent");
    if (!body.ok) logger.warn("mail " + id + " not sent" + (body.retry === true ? ", to be tried again: " : ": ") + safeError(body.error));
    return JSON.stringify({ ok: true });
  }

  // ---------------------------------------------------------------- hub sign-out

  /** account.sign_out {} → { ok: true }. Ends the player's game session on every device. The login itself stays good. */
  export function signOut(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama): string {
    var userId = HubRpc.requireHub(ctx);
    requireLogin(ctx, nk);
    SocialPresence.signOut(ctx, logger, nk, userId, function () { nk.sqlExec("SELECT game.account_sign_out($1::uuid)", [userId]); });
    return JSON.stringify({ ok: true });
  }

  // ---------------------------------------------------------------- the 18+ answer

  /** The account's stored answer. No row, or a deleted account: no. */
  export function matureOk(nk: nkruntime.Nakama, userId: string): boolean {
    var rows = nk.sqlQuery("SELECT 1 AS result FROM game.account_identity WHERE user_id = $1::uuid AND mature_ok_at IS NOT NULL", [userId]);
    return !!rows && rows.length > 0;
  }

  /** account.mature_set { ok } → { matureOk }. From the hub, or from a game that is itself 18+. Guests too. */
  export function matureSet(ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    var userId = HubRpc.requireUser(ctx);
    if (HubRpc.scopeOf(ctx) === "game") {
      var game = GameRegistry.get(ctx.vars ? ctx.vars.game : "");
      if (!game || !game.mature) return HubRpc.fail("wrong_scope", "This game cannot store the 18+ answer");
    }
    var ok = HubRpc.parse(payload).ok;
    if (typeof ok !== "boolean") return HubRpc.fail("bad_json", "ok must be boolean");
    // Checked and stored in one statement. A repeated yes keeps the first time, a no clears it.
    var rows = nk.sqlQuery(
      "INSERT INTO game.account_identity AS i (user_id, mature_ok_at)"
        + " SELECT $1::uuid, CASE WHEN $2::boolean THEN now() END WHERE game.login_ok($1::uuid, $3::bigint)"
        + " ON CONFLICT (user_id) DO UPDATE SET mature_ok_at = CASE WHEN $2::boolean THEN COALESCE(i.mature_ok_at, now()) END, updated_at = now()"
        + " RETURNING 1 AS result",
      [userId, ok, loginAt(ctx)],
    );
    if (!rows || !rows.length) throw new Error("unauthorized");
    return JSON.stringify({ matureOk: ok });
  }

  // ---------------------------------------------------------------- progress made before signing in

  /** The player's name and earlier import, for the game in the token. Null: a guest, or no such account. */
  function importView(nk: nkruntime.Nakama, userId: string, game: string): { name: string; decision: string | null } | null {
    var rows = nk.sqlQuery(
      "SELECT u.username AS name, (SELECT p.decision FROM game.progress_import p WHERE p.user_id = u.id AND p.game_id = $2::text) AS decision"
        + " FROM users u WHERE u.id = $1::uuid AND COALESCE(u.email, '') <> ''",
      [userId, game],
    );
    if (!rows || !rows.length) return null;
    return { name: String(rows[0].name), decision: rows[0].decision === "imported" ? "imported" : null };
  }

  function signInRequired(): string {
    return HubRpc.fail("sign_in_required", "Sign in to a hub account first");
  }

  /** account.import_get {} → { decision, name }. */
  export function importGet(ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama): string {
    var who = HubRpc.requireGame(ctx);
    var view = importView(nk, who.userId, who.game);
    return view ? JSON.stringify({ decision: view.decision, name: view.name }) : signInRequired();
  }

  /**
   * account.import_decide { decision: "imported" } → { decision, first }. Only a note that it happened, once
   * per game and account. The progress itself is an ordinary cloud save; nothing here reads or grants anything.
   */
  export function importDecide(ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    var who = HubRpc.requireGame(ctx);
    var body = HubRpc.parse(payload);
    if (!importView(nk, who.userId, who.game)) return signInRequired();
    if (body.decision !== "imported") return HubRpc.fail("bad_decision", "Only \"imported\" is stored");
    // The login is checked in the same statement. Without a row to return, a refused login looks like a second time.
    var rows = nk.sqlQuery(
      "WITH login AS (SELECT game.login_ok($1::uuid, $3::bigint) AS ok),"
        + " noted AS (INSERT INTO game.progress_import (user_id, game_id, decision)"
        + " SELECT $1::uuid, $2::text, 'imported' FROM login WHERE ok ON CONFLICT (user_id, game_id) DO NOTHING RETURNING 1)"
        + " SELECT login.ok::text AS ok, EXISTS (SELECT 1 FROM noted)::text AS first FROM login",
      [who.userId, who.game, loginAt(ctx)],
    );
    if (!rows || !rows.length) throw new Error("empty_result");
    if (!isTrue(rows[0].ok)) throw new Error("unauthorized");
    return JSON.stringify({ decision: "imported", first: isTrue(rows[0].first) });
  }

  // ---------------------------------------------------------------- profile.get

  /** Adds `account`, and `session` for a game login. When the read fails both are left out: the rest still works. */
  export function addToProfile(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, body: { [key: string]: unknown }): void {
    var sid = HubRpc.scopeOf(ctx) === "game" && ctx.vars && UUID.test(ctx.vars.sid || "") ? ctx.vars.sid : null;
    try {
      var view = HubRpc.queryJson(nk, "SELECT game.account_view($1::uuid, $2::uuid)::text AS result", [ctx.userId, sid]);
      body.account = view.account;
      if (view.session) body.session = view.session;
    } catch (e) {
      logger.warn("account view failed " + String(e));
    }
  }

  // ---------------------------------------------------------------- a deleted account

  /** DELETE /v2/account, before Nakama. Only a note: Nakama can still fail, and then nothing was lost. */
  export function beforeDeleteAccount(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama): void {
    HubRpc.beforeHubLoginChange(ctx, logger, nk, {});
    nk.sqlExec(
      "INSERT INTO game.account_erase (user_id) VALUES ($1::uuid) ON CONFLICT (user_id) DO UPDATE SET asked_at = now()",
      [ctx.userId],
    );
  }

  function accountExists(nk: nkruntime.Nakama, userId: string): boolean {
    var rows = nk.sqlQuery("SELECT EXISTS (SELECT 1 FROM users WHERE id = $1::uuid)::text AS result", [userId]);
    if (!rows || !rows.length) throw new Error("empty_result");
    return isTrue(rows[0].result);
  }

  /**
   * Removes a deleted account's rows in every area's tables. Every part can run twice. Never for an account
   * that still exists: the areas' own functions do not ask, so it is asked here first.
   */
  export function erase(nk: nkruntime.Nakama, logger: nkruntime.Logger, userId: string): boolean {
    if (accountExists(nk, userId)) return false;
    // >>> area: checks
    HubChecks.erase(nk, userId);
    // <<< area: checks
    HubParty.erase(nk, logger, userId);
    HubInventory.erase(nk, userId);
    FighterRanked.erase(nk, userId);
    // Last, because it also marks the note that brings the hourly run back here as done.
    var done = nk.sqlQuery("SELECT game.account_erase_run($1::uuid)::text AS result", [userId]);
    if (!done || !done.length || !isTrue(done[0].result)) return false;
    logger.info("deleted account " + userId + " erased");
    return true;
  }

  /** After Nakama has deleted the account. Nakama drops an error of this hook, so it is logged and the note stays. */
  export function afterDeleteAccount(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama): void {
    if (!ctx.userId) return;
    try {
      erase(nk, logger, ctx.userId);
    } catch (e) {
      logger.error("erasing deleted account " + ctx.userId + " failed, the hourly run repeats it: " + String(e));
    }
  }

  /** How many deletions one hourly run takes on: it runs inside a player's portal.enter. */
  var ERASE_PER_RUN = 20;

  /**
   * Once an hour, from portal.enter: finishes deletions whose hook failed, and cleans up a second time a day
   * after the first. Never in the way of the player who triggers it.
   */
  export function sweepErasures(nk: nkruntime.Nakama, logger: nkruntime.Logger): void {
    try {
      var claimed = nk.sqlQuery(
        "UPDATE game.maint_sweep SET ran_at = now() WHERE name = 'account_erase' AND ran_at < now() - interval '1 hour' RETURNING name",
        [],
      );
      if (!claimed || !claimed.length) return;
      // account_mail_claim does this too, but not when the mail worker is off for good.
      nk.sqlExec("DELETE FROM game.account_mail WHERE created_at < now() - interval '1 day'", []);
      // Still there after a day: that deletion never happened.
      nk.sqlExec("DELETE FROM game.account_erase e WHERE e.asked_at < now() - interval '1 day' AND EXISTS (SELECT 1 FROM users u WHERE u.id = e.user_id)", []);
      var rows = nk.sqlQuery(
        "SELECT e.user_id::text AS user_id FROM game.account_erase e"
          + " WHERE CASE WHEN e.erased_at IS NULL THEN e.asked_at < now() - interval '1 minute' ELSE e.erased_at < now() - interval '1 day' END"
          + " AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = e.user_id) ORDER BY e.asked_at LIMIT $1::int",
        [ERASE_PER_RUN],
      );
    } catch (e) {
      logger.error("account erase sweep failed " + String(e));
      return;
    }
    for (var i = 0; rows && i < rows.length; i++) {
      try {
        erase(nk, logger, String(rows[i].user_id));
      } catch (e) {
        logger.error("erasing deleted account " + String(rows[i].user_id) + " failed again: " + String(e));
      }
    }
  }
}
