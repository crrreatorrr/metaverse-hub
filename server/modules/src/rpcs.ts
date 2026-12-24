namespace HubRpc {
  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  export function fail(code: string, message: string): string {
    return JSON.stringify({ error: code, message: message });
  }

  function ok(body: { [key: string]: unknown }): string {
    return JSON.stringify(body);
  }

  export function mapError(e: unknown): string | null {
    var message = "";
    if (e && typeof e === "object" && "message" in e) message = String((e as { message: unknown }).message);
    else message = String(e);
    var codes = [
      "idempotency_mismatch",
      "session_superseded",
      "session_closed",
      "ticket_used",
      "ticket_expired",
      "ticket_invalid",
      "ticket_game",
      "recovery_exists",
      "recovery_invalid",
      "recovery_same_account",
      "bad_key",
      "bad_event",
      "bad_game",
      "bad_json",
      "unknown_item",
      "zero_value",
      "session_ticket_cap",
      "daily_ticket_cap",
      "amount_over_rule",
      "unknown_reason",
      "exchange_not_allowed",
      "unauthorized",
      "not_game_session",
      "not_hub_session",
      "device_mismatch",
      "restore_failed",
      "missing_ticket_key",
      "missing_recovery_pepper",
      "rate_limited",
      "bad_username",
      "bad_email",
      "bad_password",
      "username_taken",
      "email_taken",
      "account_claimed",
      "claim_failed",
      "bad_target",
      "wrong_game",
      "inventory_unavailable",
    ];
    for (var i = 0; i < codes.length; i++) {
      if (message.indexOf(codes[i]) >= 0) return codes[i];
    }
    // The whole code only: room_not_found and match_not_found are answers of their own.
    if (/(^|[^a-z0-9_])not_found($|[^a-z0-9_])/.test(message)) return "not_found";
    return null;
  }

  export interface Refusal {
    message: string;
    code: number;
  }

  /** A { message, code } object some server code throws (a gRPC-style refusal), not a JS Error. */
  export function isRefusal(e: unknown): e is Refusal {
    if (!e || typeof e !== "object" || Object.prototype.toString.call(e) !== "[object Object]") return false;
    var shaped = e as { message?: unknown; code?: unknown };
    return typeof shaped.message === "string" && typeof shaped.code === "number";
  }

  /**
   * A refusal's code as a JSON answer: the message when it is a bare code, else null (internal). An
   * "internal" refusal is a server failure, answered by internal() so clients retry it.
   */
  function refusalCode(e: Refusal): string | null {
    return e.message !== "internal" && /^[a-z0-9_]{1,64}$/.test(e.message) ? e.message : null;
  }

  /**
   * The answer for an error an RPC threw, as a JSON body: nothing leaves through Nakama's error path,
   * so the client gets no stackTrace (SRV-017). Nakama attaches the stack of the throw site to any
   * value a module throws, a plain object included, so a guarded RPC never throws. A hub code or a
   * { message, code } refusal is a { error, message } answer. Anything else is logged in full here
   * and answered by internal().
   */
  export function answerError(logger: nkruntime.Logger, e: unknown): string {
    var code = isRefusal(e) ? refusalCode(e) : mapError(e);
    if (code) return fail(code, code);
    return internal(logger, e);
  }

  /**
   * Logs an unexpected error in full, with its stack, and answers without its text or stack:
   * { error: "rpc_failed", message: "internal", status: 500 }. It is the code and status an SDK got
   * for the HTTP 500 this answer replaces, so every SDK keeps treating it as a failure to retry, not
   * a final refusal: the outbox keeps the write queued, and sign-in and the wallet read it as
   * offline. SDK 0.15.0 also reads `status` back onto HubSdkError.status.
   */
  export function internal(logger: nkruntime.Logger, e: unknown): string {
    var stack = e && typeof e === "object" && "stack" in e ? String((e as { stack: unknown }).stack) : "";
    logger.error("rpc failure " + String(e) + (stack ? "\n" + stack : ""));
    return JSON.stringify({ error: "rpc_failed", message: "internal", status: 500 });
  }

  export function guard(fn: nkruntime.RpcFunction, ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    try {
      return fn(ctx, logger, nk, payload);
    } catch (e) {
      return answerError(logger, e);
    }
  }

  export function wrap(fn: nkruntime.RpcFunction): nkruntime.RpcFunction {
    return function (ctx, logger, nk, payload) {
      return guard(fn, ctx, logger, nk, payload);
    };
  }

  /** JSON.parse for a request body. A body that is not JSON is bad_json, not a SyntaxError with the parser's text. */
  export function parseJson(payload: string): unknown {
    try {
      return JSON.parse(payload) as unknown;
    } catch (_e) {
      throw new Error("bad_json");
    }
  }

  export function parse(payload: string, maxLength?: number): { [key: string]: unknown } {
    if (!payload) return {};
    if (payload.length > (maxLength || 8192)) throw new Error("bad_json");
    var data = parseJson(payload);
    if (!data || typeof data !== "object" || Object.prototype.toString.call(data) === "[object Array]") {
      throw new Error("bad_json");
    }
    return data as { [key: string]: unknown };
  }

  export function text(data: { [key: string]: unknown }, key: string): string {
    var value = data[key];
    return typeof value === "string" ? value : "";
  }

  function failBody(result: { [key: string]: unknown }): string {
    var body: { [key: string]: unknown } = {
      error: String(result.error),
      message: String(result.message || result.error),
    };
    var left = result.capLeft;
    if (typeof left === "number" && isFinite(left)) body.capLeft = left;
    else if (typeof left === "string" && left !== "" && isFinite(Number(left))) body.capLeft = Number(left);
    var sessionLeft = result.sessionCapLeft;
    if (typeof sessionLeft === "number" && isFinite(sessionLeft)) body.sessionCapLeft = sessionLeft;
    else if (typeof sessionLeft === "string" && sessionLeft !== "" && isFinite(Number(sessionLeft))) body.sessionCapLeft = Number(sessionLeft);
    var dailyLeft = result.dailyCapLeft;
    if (typeof dailyLeft === "number" && isFinite(dailyLeft)) body.dailyCapLeft = dailyLeft;
    else if (typeof dailyLeft === "string" && dailyLeft !== "" && isFinite(Number(dailyLeft))) body.dailyCapLeft = Number(dailyLeft);
    if (typeof result.relic_granted === "boolean") body.relic_granted = result.relic_granted;
    // A refused Ticket cap still grants the event's items.
    var given = result.granted_items;
    if (Object.prototype.toString.call(given) === "[object Array]") {
      var itemIds = (given as unknown[]).filter(function (id) { return typeof id === "string"; });
      if (itemIds.length === (given as unknown[]).length) body.granted_items = itemIds;
    }
    // 0.12.0 SDKs keep these on HubSdkError.details.
    var extra = ["tickets", "verseCapLeft", "retryAt"];
    for (var i = 0; i < extra.length; i++) {
      var value = result[extra[i]];
      if (typeof value === "number" && isFinite(value)) body[extra[i]] = value;
      else if (typeof value === "string" && value !== "" && isFinite(Number(value))) body[extra[i]] = Number(value);
    }
    return JSON.stringify(body);
  }

  function wholeQty(value: unknown): number {
    if (typeof value !== "number" || !isFinite(value) || value <= 0 || Math.floor(value) !== value || value > 1000000) {
      return 0;
    }
    return value;
  }

  function flag(data: { [key: string]: unknown }, key: string): boolean {
    return data[key] === true;
  }

  export function requireUser(ctx: nkruntime.Context): string {
    if (!ctx.userId || !UUID.test(ctx.userId)) throw new Error("unauthorized");
    return ctx.userId;
  }

  /**
   * Write RPCs that may run with no ctx.userId (HTTP key / server-to-server).
   * Empty: this server has no such caller.
   */
  var SERVER_RPC_ALLOWLIST: { [id: string]: boolean } = {};

  function rejectAnonymousWrite(ctx: nkruntime.Context, rpc: string): void {
    if (ctx.userId && UUID.test(ctx.userId)) return;
    if (SERVER_RPC_ALLOWLIST[rpc]) return;
    throw new Error("unauthorized");
  }

  function unauthenticated(): never {
    throw { message: "unauthenticated", code: 16 };
  }

  function randomTicket(nk: nkruntime.Nakama): string {
    return nk.sha256Hash(nk.uuidv4() + nk.uuidv4()).substring(0, 32);
  }

  function ensureHubCustomId(nk: nkruntime.Nakama, userId: string): void {
    var customId = "hub:" + userId;
    var account = nk.accountGetId(userId);
    if (account && account.customId === customId) return;
    try {
      nk.linkCustom(userId, customId);
    } catch (e) {
      var message = String(e).toLowerCase();
      if (message.indexOf("already") < 0) throw e;
      var linked = nk.accountGetId(userId);
      if (!linked || linked.customId !== customId) throw e;
    }
  }

  // Game is not in the WHERE. A wrong-game redeem still burns the ticket.
  var BURN_TICKET_SQL =
    "UPDATE game.auth_ticket SET used_at = now() " +
    "WHERE ticket_hash = decode($1, 'hex') AND used_at IS NULL AND expires_at > now() " +
    "RETURNING user_id::text AS user_id, game_id AS game, session_id::text AS session_id, ranked";

  function sweepExpiredTickets(nk: nkruntime.Nakama): void {
    var claimed = nk.sqlQuery(
      "UPDATE game.maint_sweep SET ran_at = now() WHERE name = 'auth_ticket' AND ran_at < now() - interval '1 hour' RETURNING name",
      [],
    );
    if (!claimed || !claimed.length) return;
    nk.sqlExec("DELETE FROM game.auth_ticket WHERE created_at < now() - interval '1 hour'", []);
    nk.sqlExec("DELETE FROM game.portal_attempt WHERE created_at < now() - interval '1 hour'", []);
  }

  function boardPageSize(payload: string): number {
    var body = parse(payload);
    var raw: unknown = body.limit !== undefined ? body.limit : body.pageSize;
    if (raw === undefined) return 100;
    if (typeof raw !== "number" || !isFinite(raw) || Math.floor(raw) !== raw || raw < 1) {
      throw new Error("bad_json");
    }
    return raw > 100 ? 100 : raw;
  }

  function sessionEffects(nk: nkruntime.Nakama, userId: string, sid: string): { [key: string]: unknown } {
    if (!UUID.test(sid)) return {};
    var rows = nk.sqlQuery(
      "SELECT COALESCE((SELECT effects FROM game.game_session WHERE session_id = $1::uuid AND user_id = $2::uuid), '{}'::jsonb)::text AS result",
      [sid, userId],
    );
    if (!rows || !rows.length || rows[0].result === undefined || rows[0].result === null) return {};
    var raw = rows[0].result;
    if (typeof raw === "string") {
      try {
        var parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === "object" && Object.prototype.toString.call(parsed) !== "[object Array]") {
          return parsed as { [key: string]: unknown };
        }
      } catch (e) {
        return e ? {} : {};
      }
    }
    if (typeof raw === "object") return raw as { [key: string]: unknown };
    return {};
  }

  export function scopeOf(ctx: nkruntime.Context): string {
    return ctx.vars && ctx.vars.scope ? ctx.vars.scope : "";
  }

  export function requireHub(ctx: nkruntime.Context): string {
    var userId = requireUser(ctx);
    if (scopeOf(ctx) === "game") throw new Error("not_hub_session");
    return userId;
  }

  export function requireGame(ctx: nkruntime.Context): { userId: string; game: string; sid: string; ranked: boolean } {
    var userId = requireUser(ctx);
    var vars = ctx.vars || {};
    if (vars.scope !== "game" || !vars.game || !vars.sid || !GameRegistry.canOpenSession(vars.game) || !UUID.test(vars.sid)) {
      throw new Error("not_game_session");
    }
    return { userId: userId, game: vars.game, sid: vars.sid, ranked: vars.ranked === "1" };
  }

  export function queryJson(nk: nkruntime.Nakama, sql: string, args: unknown[]): { [key: string]: unknown } {
    var rows = nk.sqlQuery(sql, args);
    if (!rows || !rows.length || rows[0].result === undefined || rows[0].result === null) {
      throw new Error("empty_result");
    }
    var raw = rows[0].result;
    if (typeof raw === "string") return JSON.parse(raw) as { [key: string]: unknown };
    if (typeof raw === "object") return raw as { [key: string]: unknown };
    throw new Error("bad_json_cell " + typeof raw);
  }

  /** Epoch milliseconds from PostgreSQL now(), the Nakama server clock. */
  function serverNowMs(nk: nkruntime.Nakama): number {
    var rows = nk.sqlQuery("SELECT (floor(extract(epoch FROM now()) * 1000))::bigint::text AS ms", []);
    if (!rows || !rows.length || rows[0].ms === undefined || rows[0].ms === null) throw new Error("empty_result");
    var ms = Number(rows[0].ms);
    if (!isFinite(ms)) throw new Error("empty_result");
    return ms;
  }

  function queryList(nk: nkruntime.Nakama, sql: string, args: unknown[]): unknown[] {
    var rows = nk.sqlQuery(sql, args);
    if (!rows || !rows.length) return [];
    var raw = rows[0].result;
    var parsed: unknown = raw;
    if (typeof raw === "string") parsed = JSON.parse(raw);
    if (!parsed || Object.prototype.toString.call(parsed) !== "[object Array]") return [];
    return parsed as unknown[];
  }

  function stable(value: unknown): string {
    if (value === null || typeof value !== "object") return JSON.stringify(value) || "null";
    if (Object.prototype.toString.call(value) === "[object Array]") {
      var items = value as unknown[];
      var parts: string[] = [];
      for (var i = 0; i < items.length; i++) parts.push(stable(items[i]));
      return "[" + parts.join(",") + "]";
    }
    var obj = value as { [key: string]: unknown };
    var keys = Object.keys(obj).sort();
    var body: string[] = [];
    for (var j = 0; j < keys.length; j++) {
      body.push(JSON.stringify(keys[j]) + ":" + stable(obj[keys[j]]));
    }
    return "{" + body.join(",") + "}";
  }

  /** Daily Ticket room. Matches the 1000 cap inside game.earn_tickets. */
  function ticketsRoom(nk: nkruntime.Nakama, userId: string, game: string): number {
    var rows = nk.sqlQuery(
      "SELECT GREATEST(0, 1000 - COALESCE((SELECT amount FROM game.earn_window WHERE user_id = $1::uuid AND bucket = $2 AND day = (now() AT TIME ZONE 'utc')::date), 0))::text AS result",
      [userId, "tickets:" + game],
    );
    if (!rows || !rows.length || rows[0].result === undefined || rows[0].result === null) return 1000;
    var raw = rows[0].result;
    var parsed = typeof raw === "number" ? raw : Number(raw);
    if (!isFinite(parsed) || parsed < 0) return 0;
    return Math.floor(parsed);
  }

  export function relicIds(nk: nkruntime.Nakama, userId: string): string[] {
    var rows = queryList(
      nk,
      "SELECT COALESCE(json_agg(relic_id ORDER BY claimed_at), '[]'::json)::text AS result FROM game.relic_claim WHERE user_id = $1::uuid",
      [userId],
    );
    var out: string[] = [];
    for (var i = 0; i < rows.length; i++) if (typeof rows[i] === "string") out.push(rows[i] as string);
    return out;
  }

  function beatenRows(nk: nkruntime.Nakama, userId: string): { gameId: string; relicId: string }[] {
    var rows = queryList(
      nk,
      "SELECT COALESCE(json_agg(json_build_object('gameId', game_id, 'relicId', relic_id) ORDER BY game_id), '[]'::json)::text AS result FROM game.game_beaten WHERE user_id = $1::uuid",
      [userId],
    );
    var out: { gameId: string; relicId: string }[] = [];
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i] as { gameId?: unknown; relicId?: unknown };
      if (row && typeof row.gameId === "string" && typeof row.relicId === "string") {
        out.push({ gameId: row.gameId, relicId: row.relicId });
      }
    }
    return out;
  }

  function syncStorage(nk: nkruntime.Nakama, userId: string, rows: { gameId: string; relicId: string }[]): void {
    if (!rows.length) return;
    var writes: nkruntime.StorageWrite[] = [];
    for (var i = 0; i < rows.length; i++) {
      writes.push({
        collection: "metaverse",
        key: "game_beaten:" + rows[i].gameId,
        userId: userId,
        value: { beaten: true, gameId: rows[i].gameId, relicId: rows[i].relicId },
        permissionRead: 1,
        permissionWrite: 0,
      });
    }
    nk.storageWrite(writes);
  }

  export function pepper(ctx: nkruntime.Context): string {
    var value = ctx.env ? ctx.env.RECOVERY_PEPPER : "";
    if (!value) throw new Error("missing_recovery_pepper");
    return value;
  }

  function normalizeCode(input: string): string {
    var upper = input.toUpperCase();
    var stripped = "";
    for (var i = 0; i < upper.length; i++) {
      var c = upper.charAt(i);
      if ((c >= "0" && c <= "9") || (c >= "A" && c <= "F")) stripped += c;
    }
    if (stripped.length !== 16) throw new Error("recovery_invalid");
    return stripped;
  }

  function makeCode(nk: nkruntime.Nakama): string {
    var raw = nk.uuidv4().replace(/-/g, "").toUpperCase().substring(0, 16);
    return raw.substring(0, 4) + "-" + raw.substring(4, 8) + "-" + raw.substring(8, 12) + "-" + raw.substring(12, 16);
  }

  function usernameOf(nk: nkruntime.Nakama, userId: string): string {
    var account = nk.accountGetId(userId);
    var name = account && account.user ? account.user.username : "";
    if (!name) throw new Error("unauthorized");
    return name;
  }

  function deviceOwned(nk: nkruntime.Nakama, userId: string, deviceId: string): boolean {
    var account = nk.accountGetId(userId);
    var devices = account && account.devices ? account.devices : [];
    for (var i = 0; i < devices.length; i++) {
      var device = devices[i];
      if (device && device.id === deviceId) return true;
    }
    return false;
  }

  export function health(_ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama): string {
    nk.sqlQuery("SELECT 1 AS result", []);
    logger.debug("health ok");
    return ok({ ok: true });
  }

  export function profile(ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama): string {
    rejectAnonymousWrite(ctx, "profile.get");
    var userId = requireUser(ctx);
    var relics = relicIds(nk, userId);
    var beaten = beatenRows(nk, userId);
    try {
      syncStorage(nk, userId, beaten);
    } catch (e) {
      _logger.warn("storage sync failed " + String(e));
    }
    var games: string[] = [];
    for (var i = 0; i < beaten.length; i++) games.push(beaten[i].gameId);
    var wallet = queryJson(
      nk,
      "SELECT json_build_object('balance', COALESCE((SELECT balance FROM game.verse_wallet WHERE user_id = $1::uuid), 0), 'earned', COALESCE((SELECT json_agg(json_build_object('gameId', game_id, 'lifetime', lifetime) ORDER BY game_id) FROM game.verse_earned WHERE user_id = $1::uuid), '[]'::json))::text AS result",
      [userId],
    );
    var profileBody: { [key: string]: unknown } = {
      playerId: userId,
      relics: relics,
      gameBeaten: games,
      scope: scopeOf(ctx),
      verse: Number(wallet.balance) || 0,
      verseEarned: wallet.earned || [],
    };
    var profileGame = ctx.vars && ctx.vars.game ? ctx.vars.game : "";
    if (scopeOf(ctx) === "game" && GameRegistry.canOpenSession(profileGame)) {
      profileBody.ticketsCapLeft = ticketsRoom(nk, userId, profileGame);
      var sid = ctx.vars && ctx.vars.sid ? ctx.vars.sid : "";
      profileBody.effects = sessionEffects(nk, userId, sid);
      profileBody.ranked = !!(ctx.vars && ctx.vars.ranked === "1");
    }
    profileBody.serverTime = serverNowMs(nk);
    HubIdentity.addToProfile(ctx, _logger, nk, profileBody);
    profileBody.features = HubFeatures.list(nk, userId, _logger);
    profileBody.pets = HubPets.profilePets(nk, userId);
    // Same owned union as checkGate. gates carry unlocked bools only: no missing list,
    // no required item ids. A read error leaves both empty, which locks every prompt.
    var inventory = HubGate.forClient(nk, userId);
    profileBody.items = inventory.items;
    profileBody.gates = inventory.gates;
    try {
      profileBody.worn = HubInventory.shownFor(nk, ctx);
    } catch (e) {
      _logger.warn("worn read failed " + String(e));
    }
    return ok(profileBody);
  }

  export function verseBoard(_ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    var limit = boardPageSize(payload);
    var rows: unknown[] = [];
    try {
      rows = queryList(
        nk,
        "SELECT COALESCE((SELECT json_agg(json_build_object('userId', user_id, 'name', name, 'gameId', game_id, 'lifetime', lifetime) ORDER BY lifetime DESC, user_id, game_id) FROM (SELECT e.user_id, u.username AS name, e.game_id, e.lifetime FROM game.verse_earned e JOIN users u ON u.id = e.user_id ORDER BY e.lifetime DESC, e.user_id, e.game_id LIMIT LEAST($1::int, 100)) s), '[]'::json)::text AS result",
        [limit],
      );
    } catch (e) {
      _logger.warn("verse board query failed " + String(e));
      rows = [];
    }
    for (var i = 0; i < rows.length; i++) HubBoards.cleanRowName(rows[i]);
    return ok({ rows: rows });
  }

  export function portalEnter(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    rejectAnonymousWrite(ctx, "portal.enter");
    var userId = requireHub(ctx);
    // Before anything is opened: a refused call closes nothing. game.portal_ticket_store decides for good.
    HubIdentity.requireLogin(ctx, nk);
    sweepExpiredTickets(nk);
    HubIdentity.sweepErasures(nk, logger);
    // >>> area: checks
    HubChecks.sweep(nk, logger);
    // <<< area: checks
    var body = parse(payload);
    var game = text(body, "game");
    if (!GameRegistry.canOpenSession(game)) return fail("bad_game", "Unknown game");
    // A session gate for this game id must pass. Games with no such row are unchanged.
    // The client answer is GATE_LOCKED only: checkGate's missing list is not sent.
    var sessionGates = HubGate.sessionGateIds(nk, game);
    if (sessionGates === null) return fail(HubGate.GATE_LOCKED, HubGate.GATE_LOCKED);
    for (var g = 0; g < sessionGates.length; g++) {
      if (!HubGate.checkGate(nk, userId, sessionGates[g]).ok) return fail(HubGate.GATE_LOCKED, HubGate.GATE_LOCKED);
    }
    if (body.ranked !== undefined && typeof body.ranked !== "boolean") return fail("bad_json", "ranked must be boolean");
    var registered = GameRegistry.get(game);
    if (registered && registered.mature && Flags.on(nk, HubIdentity.MATURE_FLAG, userId, logger) && !HubIdentity.matureOk(nk, userId)) {
      return fail("mature_required", "This game is for players 18 and over");
    }
    // With `travel` the player takes their seat in a party's trip (party_travel.ts).
    var trip = body.travel === undefined ? null : PartyTravel.ask(nk, logger, userId, game, body);
    if (trip && trip.error) return fail(trip.error, trip.error);
    var rate = queryJson(nk, "SELECT game.claim_portal_rate($1::uuid)::text AS result", [userId]);
    if (rate.error) return fail("rate_limited", "Too many portal entries. Try again in a minute.");
    var ranked = flag(body, "ranked");
    var relics = relicIds(nk, userId);
    var effects = HubEffects.resolve(game, relics, ranked);
    var sessionId = nk.uuidv4();
    var ticketJti = nk.uuidv4();
    if (trip) {
      // Everything that can fail comes before the one transaction of the entry.
      ensureHubCustomId(nk, userId);
      var tripTicket = randomTicket(nk);
      var serverTime = serverNowMs(nk);
      var entered = PartyTravel.enter({ nk: nk, logger: logger }, trip, {
        userId: userId,
        game: game,
        sessionId: sessionId,
        effects: effects,
        jti: ticketJti,
        ticketHash: nk.sha256Hash(tripTicket),
        loginAt: HubIdentity.loginAt(ctx),
      });
      if (entered.error) {
        var refusal: { [key: string]: unknown } = { error: entered.error, message: entered.error };
        // Only for `already_travelling`: is the page that has the seat still running?
        if (entered.inUse !== undefined) refusal.inUse = entered.inUse;
        return ok(refusal);
      }
      logger.info("portal enter " + game + " user " + userId + " with a party");
      return ok({ ticket: tripTicket, sessionId: sessionId, expiresAt: Number(entered.exp), serverTime: serverTime });
    }
    var opened = queryJson(
      nk,
      "SELECT game.open_portal($1::uuid, $2::uuid, $3::text, $4::boolean, $5::jsonb, $6::uuid)::text AS result",
      [userId, sessionId, game, ranked, JSON.stringify(effects), ticketJti],
    );
    if (opened.error) return fail(String(opened.error), String(opened.error));
    SocialPresence.sessionOpened(nk, userId);
    var exp = Number(opened.exp);
    ensureHubCustomId(nk, userId);
    var ticket = randomTicket(nk);
    // Stores the ticket only while this login is still good, under the lock a password reset takes too.
    var stored = nk.sqlQuery(
      "SELECT game.portal_ticket_store($1::text, $2::uuid, $3::text, $4::uuid, $5::boolean, $6::double precision, $7::bigint)::text AS result",
      [nk.sha256Hash(ticket), userId, game, sessionId, ranked, exp, HubIdentity.loginAt(ctx)],
    );
    if (!stored || !stored.length) throw new Error("empty_result");
    if (!HubIdentity.isTrue(stored[0].result)) throw new Error("unauthorized");
    logger.info("portal enter " + game + " user " + userId);
    return ok({ ticket: ticket, sessionId: sessionId, expiresAt: exp, serverTime: serverNowMs(nk) });
  }

  export function sessionEvent(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    rejectAnonymousWrite(ctx, "session.event");
    var session = requireGame(ctx);
    // Boss-fight replay logs ride in `data` and run to 30 KB (sproto-duel); the default 8192 refused
    // them as bad_json, a final refusal the SDK outbox drops, so the win paid nothing.
    var body = parse(payload, EVENT_MAX_CHARS);
    var eventId = text(body, "eventId");
    var key = text(body, "key");
    var data = body.data;
    var seq: number | null = null;
    if (!eventId || eventId.length > 80) return fail("bad_event", "Event id is required");
    // Ids that start with srv. are for HubInventory.award.
    if (eventId.indexOf("srv.") === 0 || CoopRewards.clientBlocked(eventId)) return fail("server_reason", "This event is granted by the server");
    if (!key || key.length > 80) return fail("bad_key", "Idempotency key is required");
    if (!data || typeof data !== "object" || Object.prototype.toString.call(data) === "[object Array]") {
      return fail("bad_event", "Event data must be an object");
    }

    // People's Bitcoin reports its events (pb.quest_complete: genesis_shard, both PB pets, V Coin)
    // from its own world through HubRpc.grantEvent. Its client may not (PB-ON-006).
    if (session.game === PB_GAME) return fail("server_reason", "This game's events are granted by its server");
    if (body.seq !== undefined && body.seq !== null) {
      if (typeof body.seq !== "number" || !isFinite(body.seq) || Math.floor(body.seq) !== body.seq) {
        return fail("bad_event", "seq must be an integer");
      }
      seq = body.seq;
    }
    if (seq === null && Flags.on(nk, FLAG_EVENT_SEQ, session.userId, logger)) return fail("bad_event", "seq is required");
    // God Mode (body.godMode from SDK 0.12.0, or data.godMode as games already send it): with
    // trust_godmode_tickets on, the event pays no Tickets (tickets: 0). Relics and items are still
    // granted, as documented. godMode is not part of the request hash.
    var godMode = body.godMode === true || (data as { [key: string]: unknown }).godMode === true;
    var noPay = godMode && Flags.on(nk, FLAG_GODMODE_TICKETS, session.userId, logger);
    // Sproto Duel boss claims: too short a fight (always), or too new a session (flag trust_sproto_boss_claim). DUEL-ON-004.
    var bossRefusal = SprotoBossClaim.check(nk, logger, session.userId, session.game, eventId, data as { [key: string]: unknown }, function () { return sessionAgeS(nk, session.sid); });
    if (bossRefusal && bossRefusal.retryAfterS !== undefined) {
      // too_soon with retryAt keeps the event queued in the SDK outbox until the session is old enough.
      var bossNowMs: number;
      try {
        bossNowMs = serverNowMs(nk);
      } catch (_e) {
        bossNowMs = Date.now();
      }
      return JSON.stringify({ error: bossRefusal.error, message: bossRefusal.message, retryAt: bossNowMs + Math.ceil(bossRefusal.retryAfterS * 1000) });
    }
    if (bossRefusal) return fail(bossRefusal.error, bossRefusal.message);
    HubFault.apply(ctx, nk, session.userId, "grant.before_rpc");
    var hashed: { [key: string]: unknown } = { eventId: eventId, data: data };
    if (seq !== null) hashed.seq = seq;
    var reqHash = nk.sha256Hash("session.event\n" + stable(hashed));
    var result = queryJson(
      nk,
      "SELECT game.apply_event($1::uuid, $2::uuid, $3::text, $4::text, $5::jsonb, $6::text, $7::text, $8::bigint, $9::boolean)::text AS result",
      [session.userId, session.sid, session.game, eventId, JSON.stringify(data), key, reqHash, seq, noPay],
    );
    if (result.error) return failBody(result);
    HubFault.apply(ctx, nk, session.userId, "grant.after_commit");
    if (typeof result.granted === "string") {
      try {
        syncStorage(nk, session.userId, [{ gameId: session.game, relicId: result.granted }]);
      } catch (e) {
        logger.warn("storage sync failed " + String(e));
      }
      logger.info("relic granted " + result.granted + " user " + session.userId);
    }
    return ok(result);
  }

  /**
   * session.event for a match handler: the same game.apply_event call, request hash and Relic
   * storage sync as the RPC, for an account the match has seated (`who.sid` from its join).
   * Used by server-settled co-op clears so their Relic follows the single-player path exactly.
   * The event counts as verified, so rules that need this server's word match too. A match that only
   * relays what the players send passes "reported". The request hash stays as it is: the People's
   * Bitcoin worlds reuse fixed keys.
   */
  export function grantEvent(nk: nkruntime.Nakama, logger: nkruntime.Logger, who: { userId: string; sid: string; game: string }, eventId: string, data: { [key: string]: unknown }, key: string, trust?: "verified" | "reported"): { [key: string]: unknown } {
    if (!who || !UUID.test(who.userId || "") || !UUID.test(who.sid || "") || !GameRegistry.canOpenSession(who.game)) return { error: "not_game_session" };
    if (!eventId || eventId.length > 80 || !key || key.length > 80) return { error: "bad_event" };
    var reqHash = nk.sha256Hash("session.event\n" + stable({ eventId: eventId, data: data }));
    var result = queryJson(
      nk,
      trust === "reported"
        ? "SELECT game.apply_event($1::uuid, $2::uuid, $3::text, $4::text, $5::jsonb, $6::text, $7::text)::text AS result"
        : "SELECT game.apply_server_event($1::uuid, $2::uuid, $3::text, $4::text, $5::jsonb, $6::text, $7::text)::text AS result",
      [who.userId, who.sid, who.game, eventId, JSON.stringify(data), key, reqHash],
    );
    if (!result.error && typeof result.granted === "string") {
      try {
        syncStorage(nk, who.userId, [{ gameId: who.game, relicId: result.granted }]);
      } catch (e) {
        logger.warn("storage sync failed " + String(e));
      }
      logger.info("relic granted " + result.granted + " user " + who.userId);
    }
    return result;
  }

  /**
   * Trust hardening (handoff §4.3), each behind a server flag that is off until an operator turns
   * it on (a missing game.server_flags row is off), because it would refuse some live clients:
   * - trust_event_seq: session.event must carry `seq` (monotonicity itself is already enforced
   *   in game.apply_event whenever a seq is sent).
   * - trust_godmode_tickets: tickets.earn refuses a body that says godMode: true (SDK 0.12.0
   *   earnTickets(..., { godMode: true })), and session.event pays no Tickets for a God Mode event
   *   (body.godMode or data.godMode; Relics still granted).
   * - trust_min_session: tickets.earn refuses an earn within MIN_SESSION_S of the session opening.
   */
  export var FLAG_EVENT_SEQ = "trust_event_seq";
  /**
   * A peoples-bitcoin game session may never call tickets.earn, tickets.spend, tickets.sell or
   * session.event (PB-ON-006, PB-ON-007). People's Bitcoin banks, buys, sells and reports quests
   * only inside its online world (games/pb_world.ts through HubEconomy and HubRpc.grantEvent),
   * which checks the inventory and the quest. The client RPCs can check neither, so a browser
   * could make Tickets, sell items it does not own, or claim the PB Relic, pets and V Coin.
   * This is not a flag: no server_flags row turns it off. tickets.exchange stays open.
   */
  export var PB_GAME = "peoples-bitcoin";
  /** session.event body limit, in UTF-16 units: room for a 64 KB replay log. */
  export var EVENT_MAX_CHARS = 65536;
  /** Largest Ticket amount a tickets.earn or tickets.exchange body may name (as verse.exchange). */
  export var MAX_TICKET_AMOUNT = 1000000;

  export var FLAG_GODMODE_TICKETS = "trust_godmode_tickets";
  export var FLAG_MIN_SESSION = "trust_min_session";
  export var MIN_SESSION_S = 20;

  function sessionAgeS(nk: nkruntime.Nakama, sid: string): number {
    var rows = nk.sqlQuery("SELECT extract(epoch FROM (now() - opened_at))::float8::text AS age FROM game.game_session WHERE session_id = $1::uuid", [sid]);
    if (!rows || !rows.length) return -1;
    var age = Number(rows[0].age);
    return isFinite(age) ? age : -1;
  }

  /** Cloud saves: one owner-readable, server-written storage object per player per game. */
  export var SAVE_COLLECTION = "game_save";
  export var SAVE_MAX_BYTES = 16384;

  export function utf8Length(value: string): number {
    var n = 0;
    for (var i = 0; i < value.length; i++) {
      var c = value.charCodeAt(i);
      if (c < 0x80) n += 1;
      else if (c < 0x800) n += 2;
      else if (c >= 0xd800 && c <= 0xdbff) {
        n += 4;
        i++;
      } else n += 3;
    }
    return n;
  }

  /** Longest `ifVersion` save.put accepts. Nakama's storage versions are 32-character hashes. */
  var SAVE_VERSION_MAX = 128;

  /**
   * The stored save. `version` is the storage object's version (Nakama OCC), present whenever an
   * object is stored; `{ data: null, updatedAt: 0 }` with no version means there is no save.
   */
  function readSave(nk: nkruntime.Nakama, userId: string, game: string): { data: unknown; updatedAt: number; version?: string } {
    var rows = nk.storageRead([{ collection: SAVE_COLLECTION, key: game, userId: userId }]);
    if (!rows || !rows.length || !rows[0].value) return { data: null, updatedAt: 0 };
    var value = rows[0].value as { data?: unknown; updatedAt?: unknown };
    var data = value.data && typeof value.data === "object" && Object.prototype.toString.call(value.data) !== "[object Array]" ? value.data : null;
    var out: { data: unknown; updatedAt: number; version?: string } = { data: data, updatedAt: data && typeof value.updatedAt === "number" ? value.updatedAt : 0 };
    if (typeof rows[0].version === "string" && rows[0].version) out.version = rows[0].version;
    return out;
  }

  /** save_conflict: the save changed since `ifVersion` was read. Carries the current copy, so the SDK can merge and retry. */
  function saveConflict(current: { data: unknown; updatedAt: number; version?: string }): string {
    return JSON.stringify({
      error: "save_conflict",
      message: "The cloud save changed since it was read",
      data: current.data,
      updatedAt: current.updatedAt,
      version: current.version || "",
    });
  }

  /** save.get: this game session's cloud save and its `version`, or `{ data: null, updatedAt: 0 }`. */
  export function saveGet(ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama): string {
    var session = requireGame(ctx);
    return ok(readSave(nk, session.userId, session.game));
  }

  /**
   * save.put: replaces this game session's cloud save with `data`, a JSON object of at most
   * SAVE_MAX_BYTES. Saves never grant Relics, Tickets or items; games treat them as progress only.
   *
   * Compare-and-set (SDK 0.13.0, SRV-006): `ifVersion` is the `version` the caller last read
   * (`""` when it read no save). When the stored save has another version the put is refused with
   * `save_conflict`, which carries the current `data`, `updatedAt` and `version`. Without
   * `ifVersion` (SDK 0.12.0 and older) the put replaces the save unconditionally, as before.
   */
  export function savePut(ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    rejectAnonymousWrite(ctx, "save.put");
    var session = requireGame(ctx);
    // A save may be larger than other RPC bodies: room for SAVE_MAX_BYTES plus the `{"data":}` wrapper and ifVersion.
    var maxChars = SAVE_MAX_BYTES + 64 + SAVE_VERSION_MAX + 16;
    if (payload && payload.length > maxChars) return fail("save_too_large", "A save is at most " + SAVE_MAX_BYTES + " bytes");
    var body = parse(payload, maxChars);
    var data = body.data;
    if (!data || typeof data !== "object" || Object.prototype.toString.call(data) === "[object Array]") {
      return fail("bad_save", "A save must be a JSON object");
    }
    if (utf8Length(JSON.stringify(data)) > SAVE_MAX_BYTES) return fail("save_too_large", "A save is at most " + SAVE_MAX_BYTES + " bytes");
    var ifVersion: string | null = null;
    if (body.ifVersion !== undefined && body.ifVersion !== null) {
      if (typeof body.ifVersion !== "string" || body.ifVersion.length > SAVE_VERSION_MAX) return fail("bad_save", "ifVersion must be a save version string");
      ifVersion = body.ifVersion;
    }
    var write: nkruntime.StorageWrite = {
      collection: SAVE_COLLECTION,
      key: session.game,
      userId: session.userId,
      value: { data: data, updatedAt: 0 },
      permissionRead: 1,
      permissionWrite: 0,
    };
    if (ifVersion !== null) {
      var current = readSave(nk, session.userId, session.game);
      if ((current.version || "") !== ifVersion) return saveConflict(current);
      // Nakama checks the version again inside the write: "*" means "only if nothing is stored".
      write.version = ifVersion === "" ? "*" : ifVersion;
    }
    var updatedAt = serverNowMs(nk);
    write.value = { data: data, updatedAt: updatedAt };
    var acks: nkruntime.StorageWriteAck[];
    try {
      acks = nk.storageWrite([write]);
    } catch (e) {
      // Another write landed between the read and this one.
      if (ifVersion !== null) {
        var now = readSave(nk, session.userId, session.game);
        if ((now.version || "") !== ifVersion) return saveConflict(now);
      }
      throw e;
    }
    var out: { data: unknown; updatedAt: number; version?: string } = { data: data, updatedAt: updatedAt };
    if (acks && acks.length && typeof acks[0].version === "string" && acks[0].version) out.version = acks[0].version;
    return ok(out);
  }

  export function sessionClose(ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama): string {
    rejectAnonymousWrite(ctx, "session.close");
    var session = requireGame(ctx);
    var closed = nk.sqlQuery(
      "UPDATE game.game_session SET state = 'closed' WHERE session_id = $1::uuid AND user_id = $2::uuid AND state = 'open' RETURNING state",
      [session.sid, session.userId],
    );
    // A late call from an old page changes nothing for the game that is open now.
    if (closed && closed.length) SocialPresence.sessionClosed(nk, session.userId, session.sid);
    return ok({ ok: true });
  }

  /** Public boards are HubBoards (leaderboard.ts, Contract C13). game.score_best is no longer written. */
  export function scoreSubmit(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    rejectAnonymousWrite(ctx, "score.submit");
    return HubBoards.submit(ctx, logger, nk, payload);
  }

  export function ticketsEarn(ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    rejectAnonymousWrite(ctx, "tickets.earn");
    var session = requireGame(ctx);
    var body = parse(payload);
    var key = text(body, "key");
    var reason = text(body, "reason");
    if (!key || key.length > 80) return fail("bad_key", "Idempotency key is required");
    // Floored first: 0.5 would credit 0 and answer success, and 1e300 overflowed ::bigint (HTTP 500).
    var amount = typeof body.amount === "number" && isFinite(body.amount) ? Math.floor(body.amount) : 0;
    if (amount < 1 || amount > MAX_TICKET_AMOUNT) {
      return fail("bad_amount", "Ticket amount must be a positive whole number");
    }
    if (!reason || reason.length > 64) return fail("bad_reason", "Reason must be 1 to 64 characters");
    // srv_* reasons are granted by match handlers through HubEconomy only (Contract C6).
    // Coop boss clears are settled inside the server. A client cannot name that reason.
    if (reason.indexOf("srv_") === 0 || CoopRewards.clientBlocked(reason)) return fail("server_reason", "This reason is granted by the server");
    if (session.game === PB_GAME) return fail("server_reason", "This game's Tickets are granted by its server");
    if (body.godMode === true && Flags.on(nk, FLAG_GODMODE_TICKETS, session.userId, _logger)) return fail("god_mode", "God mode earns no Tickets");
    if (Flags.on(nk, FLAG_MIN_SESSION, session.userId, _logger)) {
      var age = sessionAgeS(nk, session.sid);
      if (age >= 0 && age < MIN_SESSION_S) {
        // retryAt (epoch ms) tells a 0.12.0 SDK when the same key can be sent again.
        var nowMs: number;
        try {
          nowMs = serverNowMs(nk);
        } catch (_e) {
          nowMs = Date.now();
        }
        return JSON.stringify({ error: "too_soon", message: "This session is too new to earn Tickets", retryAt: nowMs + Math.ceil((MIN_SESSION_S - age) * 1000) });
      }
    }
    HubFault.apply(ctx, nk, session.userId, "earn.before_rpc");
    var reqHash = nk.sha256Hash("tickets.earn\n" + stable({ amount: amount, reason: reason }));
    var result = queryJson(
      nk,
      "SELECT game.earn_tickets($1::uuid, $2::uuid, $3::text, $4::numeric::bigint, $5::text, $6::text, $7::text)::text AS result",
      [session.userId, session.sid, session.game, amount, reason, key, reqHash],
    );
    if (result.error) return failBody(result);
    HubFault.apply(ctx, nk, session.userId, "earn.after_commit");
    return ok(result);
  }

  /** Verse this game can still give the player today (the same window game.exchange_tickets checks). Read only. */
  function verseCapLeft(nk: nkruntime.Nakama, userId: string, game: string): number {
    var rows = nk.sqlQuery(
      "SELECT GREATEST(0, $3::int - COALESCE((SELECT amount FROM game.earn_window WHERE user_id = $1::uuid AND bucket = 'verse:' || $2::text AND day = (now() AT TIME ZONE 'utc')::date), 0))::text AS result",
      [userId, game, VERSE_DAILY_CAP],
    );
    if (!rows || !rows.length) throw new Error("empty_result");
    return Number(rows[0].result);
  }

  export function ticketsExchange(ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    rejectAnonymousWrite(ctx, "tickets.exchange");
    var session = requireGame(ctx);
    if (session.game === "hpos10i") return fail("exchange_not_allowed", "Exchange is not available for this game");
    var body = parse(payload);
    var key = text(body, "key");
    var raw = typeof body.tickets === "number" ? body.tickets : body.amount;
    if (!key || key.length > 80) return fail("bad_key", "Idempotency key is required");
    if (typeof raw !== "number" || !isFinite(raw) || raw <= 0 || raw > MAX_TICKET_AMOUNT) return fail("bad_amount", "Exchange amount must be positive");
    var tickets = Math.floor(raw);
    HubFault.apply(ctx, nk, session.userId, "exchange.before_rpc");
    var reqHash = nk.sha256Hash("tickets.exchange\n" + stable({ tickets: tickets }));
    var result = queryJson(
      nk,
      "SELECT game.exchange_tickets($1::uuid, $2::uuid, $3::text, $4::numeric::bigint, $5::text, $6::text)::text AS result",
      [session.userId, session.sid, session.game, tickets, key, reqHash],
    );
    // failBody keeps verseCapLeft (and the cap fields) that fail() dropped.
    if (result.error) {
      // Unlike game.exchange_tickets_hub, game.exchange_tickets names no verseCapLeft on verse_cap.
      if (result.error === "verse_cap" && result.verseCapLeft === undefined) {
        try {
          result.verseCapLeft = verseCapLeft(nk, session.userId, session.game);
        } catch (e) {
          _logger.warn("verse cap read failed " + errorText(e));
        }
      }
      return failBody(result);
    }
    HubFault.apply(ctx, nk, session.userId, "exchange.after_commit");
    return ok(result);
  }

  /**
   * Every Ticket wallet, in the Wallet tab's order (registry/games.json: `wallet`).
   * sproto-shooter has no game sessions now. Its wallet stays so the Tickets players hold there can still become Verse
   * here and pay for pets (game.buy_pet_tickets draws from it too).
   */
  export var WALLET_GAMES: string[] = GameRegistry.walletIds();
  export var VERSE_DAILY_CAP = 50;
  export var TICKETS_PER_VERSE = 10;

  /**
   * tickets.balances (hub scope, read only): one row per game with the Ticket balance and the
   * Verse this game can still give today. Game-scope sessions keep tickets.balance.
   */
  export function ticketsBalances(ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama, _payload: string): string {
    var userId = requireHub(ctx);
    var rows = queryList(
      nk,
      "SELECT COALESCE(jsonb_agg(jsonb_build_object("
        + "'game', g.id,"
        + " 'balance', COALESCE((SELECT balance FROM game.tickets_balance b WHERE b.user_id = $1::uuid AND b.game_id = g.id), 0),"
        + " 'verseCapLeft', GREATEST(0, $3::int - COALESCE((SELECT amount FROM game.earn_window w WHERE w.user_id = $1::uuid AND w.bucket = 'verse:' || g.id AND w.day = (now() AT TIME ZONE 'utc')::date), 0))"
        + ") ORDER BY g.ord), '[]'::jsonb)::text AS result"
        + " FROM unnest(string_to_array($2::text, ',')) WITH ORDINALITY AS g(id, ord)",
      [userId, WALLET_GAMES.join(","), VERSE_DAILY_CAP],
    );
    var verse = nk.sqlQuery("SELECT COALESCE((SELECT balance FROM game.verse_wallet WHERE user_id = $1::uuid), 0)::text AS verse", [userId]);
    return ok({
      wallets: rows,
      verse: verse && verse.length ? Number(verse[0].verse) || 0 : 0,
      ticketsPerVerse: TICKETS_PER_VERSE,
      verseDailyCap: VERSE_DAILY_CAP,
      // Launch flag hub_exchange (seeded off by 0042, turned on by 0062): the Wallet tab shows balances either way.
      exchangeEnabled: Flags.on(nk, "hub_exchange", userId, _logger),
    });
  }

  /**
   * verse.exchange (hub scope): turn one game's Tickets into Verse from the plaza. The SQL is
   * game.exchange_tickets_hub (0060): same lock, bucket, cap and ledger rows as tickets.exchange.
   * A game-scope token is refused, so a game page cannot drain another game's wallet.
   */
  export function verseExchange(ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    rejectAnonymousWrite(ctx, "verse.exchange");
    var userId = requireHub(ctx);
    // Open since 0062_hub_exchange_open. The owner closes it by setting the hub_exchange flag off
    // (or narrows it with an allowlist or a percent).
    // A missing row or a read error is off: nothing is exchanged.
    if (!Flags.on(nk, "hub_exchange", userId, _logger)) return fail("exchange_off", "The plaza exchange is not open yet");
    var body = parse(payload);
    var key = text(body, "key");
    var game = text(body, "game");
    var raw = body.tickets;
    if (!key || key.length > 80) return fail("bad_key", "Idempotency key is required");
    if (WALLET_GAMES.indexOf(game) < 0) return fail("bad_game", "Unknown game");
    if (typeof raw !== "number" || !isFinite(raw) || raw <= 0 || raw > 1000000) return fail("bad_amount", "Exchange amount must be positive");
    var tickets = Math.floor(raw);
    HubFault.apply(ctx, nk, userId, "exchange.before_rpc");
    var reqHash = nk.sha256Hash("verse.exchange\n" + stable({ game: game, tickets: tickets }));
    var result = queryJson(
      nk,
      "SELECT game.exchange_tickets_hub($1::uuid, $2::text, $3::numeric::bigint, $4::text, $5::text)::text AS result",
      [userId, game, tickets, key, reqHash],
    );
    if (result.error) {
      var failed: { [key: string]: unknown } = { error: String(result.error), message: String(result.error) };
      if (typeof result.verseCapLeft === "number") failed.verseCapLeft = result.verseCapLeft;
      return JSON.stringify(failed);
    }
    HubFault.apply(ctx, nk, userId, "exchange.after_commit");
    return ok(result);
  }

  /** Catalog pets sold for Tickets: a whole positive ticketsPrice and no Relic (server/data/follower-pets.json). */
  function petShelf(): { id: string; name: string; price: number }[] {
    var rows = HubPets.FOLLOWERS as { id: string; name: string; ticketsPrice: number; relic: string }[];
    var out: { id: string; name: string; price: number }[] = [];
    for (var i = 0; i < rows.length; i++) {
      var price = rows[i].ticketsPrice;
      if (rows[i].relic || typeof price !== "number" || !isFinite(price) || price <= 0 || Math.floor(price) !== price) continue;
      out.push({ id: rows[i].id, name: rows[i].name, price: price });
    }
    return out;
  }

  /** Tickets across the account's game wallets: what pets.buy can draw on. */
  function ticketTotal(nk: nkruntime.Nakama, userId: string): number {
    var rows = nk.sqlQuery(
      "SELECT COALESCE(sum(balance), 0)::text AS result FROM game.tickets_balance"
        + " WHERE user_id = $1::uuid AND game_id = ANY(string_to_array($2::text, ','))",
      [userId, WALLET_GAMES.join(",")],
    );
    var total = rows && rows.length ? Number(rows[0].result) : 0;
    return isFinite(total) && total > 0 ? Math.floor(total) : 0;
  }

  /**
   * pets.store (hub scope, read only): Sprotel's shelf. Each pet sold for Tickets with its price
   * and whether this account owns it, the account's Tickets across all game wallets, and whether
   * buying is open (the pet_buying flag, turned on by 0084_pet_ticket_store).
   */
  export function petStore(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, _payload: string): string {
    var userId = requireHub(ctx);
    var owned = HubPets.profilePets(nk, userId).owned;
    var shelf = petShelf();
    var items: { [key: string]: unknown }[] = [];
    for (var i = 0; i < shelf.length; i++) {
      items.push({ id: shelf[i].id, name: shelf[i].name, price: shelf[i].price, owned: owned.indexOf(shelf[i].id) >= 0 });
    }
    return ok({ items: items, tickets: ticketTotal(nk, userId), buyingEnabled: Flags.on(nk, "pet_buying", userId, logger) });
  }

  /**
   * pets.buy (hub scope): buy one shelf pet with Tickets. The price debited is the server
   * catalog's; `price` is what the player was shown, and a mismatch is refused before anything
   * moves. The SQL is game.buy_pet_tickets (0084): same economy lock and idempotency table as the
   * exchange. A game-scope token is refused, so a game page cannot spend the account's Tickets.
   */
  export function petBuy(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    rejectAnonymousWrite(ctx, "pets.buy");
    var userId = requireHub(ctx);
    // A missing row or a read error is off: nothing is sold.
    if (!Flags.on(nk, "pet_buying", userId, logger)) return fail("store_closed", "The pet shelf is not open yet");
    var body = parse(payload);
    var key = text(body, "key");
    var pet = text(body, "pet");
    if (!key || key.length > 80) return fail("bad_key", "Idempotency key is required");
    var shelf = petShelf();
    var price = 0;
    for (var i = 0; i < shelf.length; i++) if (shelf[i].id === pet) price = shelf[i].price;
    if (!price) return fail("unknown_item", "Unknown item");
    if (body.price !== price) return JSON.stringify({ error: "price_changed", message: "price_changed", price: price });
    var reqHash = nk.sha256Hash("pets.buy\n" + stable({ pet: pet, price: price }));
    var result = queryJson(
      nk,
      "SELECT game.buy_pet_tickets($1::uuid, $2::text, $3::numeric::bigint, $4::text, $5::text)::text AS result",
      [userId, pet, price, key, reqHash],
    );
    if (result.error) {
      var failed: { [key: string]: unknown } = { error: String(result.error), message: String(result.error) };
      if (typeof result.tickets === "number") failed.tickets = result.tickets;
      return JSON.stringify(failed);
    }
    logger.info("pet bought " + pet + " user " + userId);
    // Also refreshes the owner-readable pets/owned snapshot.
    result.owned = HubPets.profilePets(nk, userId).owned;
    return ok(result);
  }

  function shopBody(ctx: nkruntime.Context, payload: string): { session: { userId: string; game: string; sid: string }; shopId: string; itemId: string; packs: number; key: string } | string {
    var session = requireGame(ctx);
    var body = parse(payload);
    var key = text(body, "key");
    var shopId = text(body, "shop_id");
    var itemId = text(body, "item_id");
    var game = text(body, "game");
    var packs = wholeQty(body.packs);
    if (!key || key.length > 80) return fail("bad_key", "Idempotency key is required");
    if (!game || game !== session.game) return fail("bad_game", "Unknown game");
    if (!shopId || shopId.length > 64 || !itemId || itemId.length > 64) return fail("unknown_item", "Unknown item");
    if (!packs) return fail("bad_amount", "Quantity must be a positive integer");
    return { session: session, shopId: shopId, itemId: itemId, packs: packs, key: key };
  }

  export function ticketsSpend(ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    var shop = shopBody(ctx, payload);
    if (typeof shop === "string") return shop;
    if (shop.session.game === PB_GAME) return fail("server_only", "This shop is run by the game's server");
    var reqHash = nk.sha256Hash("tickets.spend\n" + stable({ game: shop.session.game, shop_id: shop.shopId, item_id: shop.itemId, packs: shop.packs }));
    var result = queryJson(
      nk,
      "SELECT game.spend_tickets($1::uuid, $2::uuid, $3::text, $4::text, $5::text, $6::bigint, $7::text, $8::text)::text AS result",
      [shop.session.userId, shop.session.sid, shop.session.game, shop.shopId, shop.itemId, shop.packs, shop.key, reqHash],
    );
    if (result.error) return failBody(result);
    return ok(result);
  }

  export function ticketsSell(ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    var shop = shopBody(ctx, payload);
    if (typeof shop === "string") return shop;
    if (shop.session.game === PB_GAME) return fail("server_only", "This shop is run by the game's server");
    var reqHash = nk.sha256Hash("tickets.sell\n" + stable({ game: shop.session.game, shop_id: shop.shopId, item_id: shop.itemId, packs: shop.packs }));
    var result = queryJson(
      nk,
      "SELECT game.sell_tickets($1::uuid, $2::uuid, $3::text, $4::text, $5::text, $6::bigint, $7::text, $8::text)::text AS result",
      [shop.session.userId, shop.session.sid, shop.session.game, shop.shopId, shop.itemId, shop.packs, shop.key, reqHash],
    );
    if (result.error) return failBody(result);
    return ok(result);
  }

  export function ticketsBalance(ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    var session = requireGame(ctx);
    var body = parse(payload);
    var game = text(body, "game");
    if (!game || game !== session.game) return fail("bad_game", "Unknown game");
    HubGodmode.topUp(nk, session.userId, session.game);
    var rows = nk.sqlQuery(
      "SELECT json_build_object('balance', COALESCE((SELECT balance FROM game.tickets_balance WHERE user_id = $1::uuid AND game_id = $2), 0), 'sessionCapLeft', GREATEST(0, game.session_ticket_cap() - COALESCE((SELECT SUM(delta) FROM game.tickets_ledger WHERE user_id = $1::uuid AND game_id = $2 AND ref_id = $3::uuid AND delta > 0 AND COALESCE(kind, '') <> 'refund' AND reason <> 'refund'), 0)), 'dailyCapLeft', GREATEST(0, 1000 - COALESCE((SELECT amount FROM game.earn_window WHERE user_id = $1::uuid AND bucket = 'tickets:' || $2 AND day = (now() AT TIME ZONE 'utc')::date), 0)), 'serverTime', floor(extract(epoch FROM now()) * 1000)::bigint)::text AS result",
      [session.userId, session.game, session.sid],
    );
    if (!rows || !rows.length || rows[0].result === undefined || rows[0].result === null) {
      return ok({ balance: 0, sessionCapLeft: 0, dailyCapLeft: 0, serverTime: serverNowMs(nk) });
    }
    var raw = rows[0].result;
    var parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    return ok(parsed as { [key: string]: unknown });
  }

  export function recoveryCreate(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama): string {
    rejectAnonymousWrite(ctx, "recovery.create");
    // Hub sessions only: game tokens reach third-party game pages through portals, and the
    // code is shown once, so a game page minting it would take it from the owner.
    var userId = requireHub(ctx);
    HubIdentity.requireLogin(ctx, nk);
    var code = makeCode(nk);
    var hash = nk.sha256Hash(pepper(ctx) + ":" + normalizeCode(code));
    var result = queryJson(nk, "SELECT game.recovery_create_checked($1::uuid, $2::text, $3::bigint)::text AS result", [userId, hash, HubIdentity.loginAt(ctx)]);
    if (result.error === "unauthorized") throw new Error("unauthorized");
    if (result.error) return fail(String(result.error), "A recovery code already exists and was shown once");
    logger.info("recovery code created for " + userId);
    return ok({ code: code });
  }

  export function recoveryRedeem(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    // First of all, as in the log-in hooks: a reset of the original account from here on refuses this login.
    var startedAt = HubIdentity.nowS();
    rejectAnonymousWrite(ctx, "recovery.redeem");
    var userId = requireHub(ctx);
    var body = parse(payload);
    var deviceId = text(body, "deviceId");
    var code = text(body, "code");
    if (!deviceId || deviceId.length < 6 || deviceId.length > 128) return fail("device_mismatch", "Device id is not valid");
    if (!deviceOwned(nk, userId, deviceId)) return fail("device_mismatch", "Device is not on this account");
    var hash = nk.sha256Hash(pepper(ctx) + ":" + normalizeCode(code));
    var consumed = queryJson(nk, "SELECT game.recovery_consume($1::text, $2::uuid)::text AS result", [hash, userId]);
    if (consumed.error) return fail(String(consumed.error), String(consumed.error));
    var originalId = String(consumed.userId);
    if (!UUID.test(originalId)) return fail("restore_failed", "Recovery target is not valid");
    try {
      // Before the device goes, so that the guest is never without a login.
      nk.linkCustom(userId, "hold" + nk.uuidv4().replace(/-/g, ""));
      // One transaction checks the original account's cutoff and moves the device. Nobody can log in with it before.
      var moved = nk.sqlQuery(
        "SELECT game.recovery_move_device($1::uuid, $2::uuid, $3::text, $4::bigint)::text AS result",
        // By its hash: a device id is a login, and Nakama writes the arguments of a failed query into its log.
        [originalId, userId, nk.sha256Hash(deviceId), startedAt],
      );
      if (!moved || !moved.length) throw new Error("empty_result");
      if (!HubIdentity.isTrue(moved[0].result)) throw new Error("the device did not move");
    } catch (e) {
      // The device is still the guest's. The code works again, unless a password reset is why: that deleted it.
      try {
        if (HubIdentity.loginOk(nk, originalId, startedAt)) {
          nk.sqlQuery("SELECT game.recovery_release($1::uuid)::text AS result", [originalId]);
        }
      } catch (releaseError) {
        logger.error("recovery release failed " + String(releaseError));
      }
      logger.error("device restore failed " + String(e));
      return fail("restore_failed", "Could not move this device onto the recovered account");
    }
    var minted = nk.authenticateTokenGenerate(originalId, usernameOf(nk, originalId), null, { scope: "hub", auth_at: HubIdentity.stamp(startedAt) });
    logger.info("recovery restored " + originalId + " from " + userId);
    return ok({ restored: true, userId: originalId, token: minted.token });
  }

  var USERNAME = /^[a-z0-9_-]{3,20}$/;
  var EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  function errorText(e: unknown): string {
    if (e && typeof e === "object" && "message" in e) return String((e as { message: unknown }).message);
    return String(e);
  }

  /**
   * Turn the calling hub guest into a password account: set the username, link the
   * email and password, then unlink every device so the device id stops opening it.
   * The guest keeps its Relics, Verse and boards. The email is not verified.
   */
  export function accountClaim(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    var userId = requireHub(ctx);
    var body = parse(payload);
    var username = text(body, "username").trim().toLowerCase();
    var email = text(body, "email").trim().toLowerCase();
    var password = text(body, "password");
    if (!USERNAME.test(username)) return fail("bad_username", "Usernames are 3 to 20 letters, numbers, _ or -");
    if (email.length > 254 || !EMAIL.test(email)) return fail("bad_email", "That email does not look right");
    if (!HubIdentity.passwordOk(password)) return fail("bad_password", HubIdentity.PASSWORD_TEXT);

    var account = nk.accountGetId(userId);
    if (account.email) return fail("account_claimed", "This guest already has a password");
    var previous = account.user && account.user.username ? account.user.username : "";

    if (previous !== username) {
      try {
        nk.accountUpdateId(userId, username, null, null, null, null, null, null);
      } catch (e) {
        if (/in use|already|exists|duplicate/i.test(errorText(e))) return fail("username_taken", "That username is taken");
        logger.error("claim username failed " + errorText(e));
        return fail("claim_failed", "Could not create the account");
      }
    }

    try {
      nk.linkEmail(userId, email, password);
    } catch (e) {
      if (previous && previous !== username) {
        try {
          nk.accountUpdateId(userId, previous, null, null, null, null, null, null);
        } catch (revert) {
          logger.error("claim username revert failed " + errorText(revert));
        }
      }
      if (/in use|already|exists|duplicate/i.test(errorText(e))) return fail("email_taken", "That email already has an account");
      logger.error("claim email failed " + errorText(e));
      return fail("claim_failed", "Could not create the account");
    }

    HubChat.markAccount(nk, userId);
    var devices = account.devices || [];
    for (var i = 0; i < devices.length; i++) {
      var deviceId = devices[i] && devices[i].id;
      if (!deviceId) continue;
      try {
        nk.unlinkDevice(userId, deviceId);
      } catch (e) {
        logger.warn("claim unlink device failed " + errorText(e));
      }
    }
    logger.info("guest claimed as " + username + " " + userId);
    return ok({ claimed: true, userId: userId, username: username });
  }

  export function forceScope(
    data: { [key: string]: unknown } | null,
    vars: { [key: string]: string },
  ): { [key: string]: unknown } {
    var next = data || {};
    var account = next.account;
    if (!account || typeof account !== "object") {
      next.account = { vars: vars };
    } else {
      (account as { [key: string]: unknown }).vars = vars;
    }
    return next;
  }

  export function beforeAuthenticateCustom(
    _ctx: nkruntime.Context,
    _logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    data: { [key: string]: unknown },
  ): { [key: string]: unknown } {
    // The time first, then the ticket. In the other order a password reset between the two finds the ticket
    // used, has nothing to burn, and the login gets a time after the cutoff: it could be renewed for ever.
    var startedAt = HubIdentity.nowS();
    var account = data.account;
    if (!account || typeof account !== "object") unauthenticated();
    var record = account as { [key: string]: unknown };
    var id = typeof record.id === "string" ? record.id : "";
    // A client-supplied hub: id never authenticates. Only a t: ticket is rewritten, and only after it burns.
    if (id.indexOf("t:") !== 0) unauthenticated();
    var ticket = id.substring(2);
    if (!ticket || ticket.length > 126) unauthenticated();
    var vars = record.vars;
    var game = "";
    if (vars && typeof vars === "object") {
      var rawGame = (vars as { [key: string]: unknown }).game;
      if (typeof rawGame === "string") game = rawGame;
    }
    var hash = nk.sha256Hash(ticket);
    if (!/^[0-9a-f]{64}$/.test(hash)) unauthenticated();
    var rows = nk.sqlQuery(BURN_TICKET_SQL, [hash]);
    if (!rows || !rows.length) unauthenticated();
    var burnedGame = String(rows[0].game || "");
    var userId = String(rows[0].user_id || "");
    var sessionId = String(rows[0].session_id || "");
    if (burnedGame !== game || !GameRegistry.canOpenSession(burnedGame) || !UUID.test(userId) || !UUID.test(sessionId)) unauthenticated();
    nk.sqlExec(
      "UPDATE game.game_session SET ticket_redeemed_at = now() WHERE session_id = $1::uuid AND user_id = $2::uuid AND game_id = $3 AND state = 'open' AND ticket_redeemed_at IS NULL",
      [sessionId, userId, burnedGame],
    );
    var rankedValue = rows[0].ranked;
    var ranked = rankedValue === true || rankedValue === "true" || rankedValue === "t";
    record.id = "hub:" + userId;
    record.vars = {
      scope: "game",
      game: burnedGame,
      sid: sessionId,
      ranked: ranked ? "1" : "0",
      auth_at: HubIdentity.stamp(startedAt),
    };
    data.account = record;
    data.create = false;
    return data;
  }

  export function beforeAuthenticateDevice(
    _ctx: nkruntime.Context,
    _logger: nkruntime.Logger,
    _nk: nkruntime.Nakama,
    data: { [key: string]: unknown },
  ): { [key: string]: unknown } {
    var startedAt = HubIdentity.nowS();
    return forceScope(data, { scope: "hub", auth_at: HubIdentity.stamp(startedAt) });
  }

  function refuse(code: string): never {
    throw { message: code, code: 3 };
  }

  /** A protobuf wrapper field as the runtime hands it over: a plain value or { value }. */
  function wrapped(value: unknown): unknown {
    if (value && typeof value === "object" && "value" in value) return (value as { value: unknown }).value;
    return value;
  }

  /** The text of an optional string field, or null when the request leaves it unset. */
  function optionalText(value: unknown): string | null {
    var inner = wrapped(value);
    if (inner === undefined || inner === null) return null;
    return typeof inner === "string" ? inner : String(inner);
  }

  function setText(data: { [key: string]: unknown }, key: string, text: string): void {
    var current = data[key];
    if (current && typeof current === "object" && "value" in current) (current as { value: unknown }).value = text;
    else data[key] = text;
  }

  /**
   * Email sign-in. A log-in (create=false) only gets the hub scope and its start time. A sign-up (create true or
   * unset, which Nakama reads as true) makes an account without account.claim, so it is held to
   * claim's rules first: a valid username, email and password.
   */
  export function beforeAuthenticateEmail(
    _ctx: nkruntime.Context,
    _logger: nkruntime.Logger,
    _nk: nkruntime.Nakama,
    data: { [key: string]: unknown },
  ): { [key: string]: unknown } {
    var startedAt = HubIdentity.nowS();
    var next = data || {};
    if (wrapped(next.create) !== false) {
      var account = next.account && typeof next.account === "object" ? (next.account as { [key: string]: unknown }) : {};
      var username = optionalText(next.username) || "";
      var email = typeof account.email === "string" ? account.email : "";
      var password = typeof account.password === "string" ? account.password : "";
      if (!USERNAME.test(username)) refuse("bad_username");
      if (email.length > 254 || !EMAIL.test(email)) refuse("bad_email");
      if (!HubIdentity.passwordOk(password)) refuse("bad_password");
    }
    return forceScope(next, { scope: "hub", auth_at: HubIdentity.stamp(startedAt) });
  }

  var AVATAR_URL = /^https:\/\/[^\s"'<>]{1,500}$/;

  /**
   * PUT /v2/account. The username changes only through account.claim. The display name follows
   * the plaza's rules (HubMatch.displayName), the avatar URL is empty or https, and the free-text
   * fields are bounded. A game page's token cannot change the hub account.
   */
  export function beforeUpdateAccount(
    ctx: nkruntime.Context,
    _logger: nkruntime.Logger,
    _nk: nkruntime.Nakama,
    data: { [key: string]: unknown },
  ): { [key: string]: unknown } {
    if (!ctx.userId || scopeOf(ctx) === "game") refuse("not_hub_session");
    var next = data || {};
    var username = optionalText(next.username);
    if (username !== null && username !== "") refuse("username_locked");
    var display = optionalText(next.displayName);
    if (display !== null) {
      var clean = HubMatch.displayName(display);
      if (!clean && display.trim()) refuse("bad_display_name");
      setText(next, "displayName", clean);
    }
    var avatar = optionalText(next.avatarUrl);
    if (avatar !== null && avatar !== "" && !AVATAR_URL.test(avatar)) refuse("bad_avatar_url");
    var limits: { [key: string]: number } = { langTag: 18, location: 64, timezone: 64 };
    for (var key in limits) {
      var value = optionalText(next[key]);
      if (value !== null && value.length > limits[key]) refuse("bad_account_field");
    }
    return next;
  }

  // Social providers are not configured on this server.
  export function beforeAuthenticateClosed(
    _ctx: nkruntime.Context,
    _logger: nkruntime.Logger,
    _nk: nkruntime.Nakama,
    _data: { [key: string]: unknown },
  ): { [key: string]: unknown } {
    unauthenticated();
  }

  // Clients never choose a custom id. The server links hub: itself via nk.linkCustom.
  export function beforeLinkCustom(
    _ctx: nkruntime.Context,
    _logger: nkruntime.Logger,
    _nk: nkruntime.Nakama,
    _data: { [key: string]: unknown },
  ): { [key: string]: unknown } {
    unauthenticated();
  }

  /**
   * Nakama lets any valid session link or unlink a login and delete its account. Device and email
   * log-ins mint hub scope, so a game page's token that could link one would gain lasting hub
   * access. Only a session whose scope is exactly hub may, and not one from before a password reset.
   * The server's own nk.link*, nk.unlink* calls (account.claim, account.reset_confirm) do not pass
   * through these hooks.
   */
  function hubLoginOnly(ctx: nkruntime.Context, nk: nkruntime.Nakama): void {
    if (!ctx.userId || scopeOf(ctx) !== "hub") refuse("not_hub_session");
    if (!HubIdentity.loginOk(nk, ctx.userId, HubIdentity.loginAt(ctx))) unauthenticated();
  }

  /**
   * An account with an email has one way in, and only a reset changes it. Otherwise an open session could
   * replace the password without knowing it, or take the email away and claim the account as a guest's.
   */
  function guestOnly(ctx: nkruntime.Context, nk: nkruntime.Nakama): void {
    if (nk.accountGetId(ctx.userId || "").email) refuse("account_claimed");
  }

  /** Unlink device and delete account: hub sessions only. */
  export function beforeHubLoginChange(
    ctx: nkruntime.Context,
    _logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    data: { [key: string]: unknown },
  ): { [key: string]: unknown } {
    hubLoginOnly(ctx, nk);
    return data;
  }

  /** Link email and unlink email: guests only. No page of ours calls either; account.claim is the way. */
  export function beforeEmailChange(
    ctx: nkruntime.Context,
    logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    data: { [key: string]: unknown },
  ): { [key: string]: unknown } {
    var next = beforeHubLoginChange(ctx, logger, nk, data);
    guestOnly(ctx, nk);
    return next;
  }

  /** Link email also sets a password. */
  export function beforeLinkEmail(
    ctx: nkruntime.Context,
    logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    data: { [key: string]: unknown },
  ): { [key: string]: unknown } {
    var next = beforeEmailChange(ctx, logger, nk, data);
    if (!HubIdentity.passwordOk(typeof next.password === "string" ? next.password : "")) refuse("bad_password");
    return next;
  }

  export function beforeLinkDevice(
    ctx: nkruntime.Context,
    _logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    data: { [key: string]: unknown },
  ): { [key: string]: unknown } {
    hubLoginOnly(ctx, nk);
    guestOnly(ctx, nk);
    var id = typeof data.id === "string" ? data.id : "";
    if (id.indexOf("hub:") === 0 || id.indexOf("t:") === 0) unauthenticated();
    return data;
  }

  /** A login from before a password reset is not renewed. A failed read is a server error, never a refusal. */
  export function beforeSessionRefresh(
    _ctx: nkruntime.Context,
    _logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    data: { [key: string]: unknown },
  ): { [key: string]: unknown } {
    var login = HubIdentity.readRefreshToken(nk, data.token);
    if (!login || !HubIdentity.loginOk(nk, login.userId, login.startedAt)) unauthenticated();
    // Nakama reuses the vars from the server-signed refresh token (api_session.go:64-66), unless it gets others.
    if (login.vars) data.vars = login.vars;
    else delete data.vars;
    return data;
  }
}
