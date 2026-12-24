// Who may call the friends and party RPCs, and where players are (docs/contracts/social-travel.md §4, §5.3).
//
// Presence lives in nk.localcache only: one Nakama node, empty after a restart, and the next beat of
// every page fills it again. The entries carry their own time, so an answer never depends on when the
// cache drops them.

/** What every RPC of friends.ts, party.ts and party_travel.ts does before its own work. */
namespace SocialCall {
  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  var BODY_MAX = 4096;
  /** How long a good login or an open session is believed without asking the database. */
  export var SESSION_CHECK_S = 10;
  /** Longer than anything that carries a mark is kept. */
  var MARK_S = 7200;
  export var MINUTE_MS = 60000;
  export var HOUR_MS = 3600000;

  export interface Json {
    [key: string]: unknown;
  }

  export interface Who {
    userId: string;
    scope: "hub" | "game";
    /** Both "" for a plaza session. */
    sid: string;
    game: string;
  }

  /** What work outside a request has too: a clean-up, or a deleted account. */
  export interface Server {
    nk: nkruntime.Nakama;
    logger: nkruntime.Logger;
  }

  export interface Call extends Server {
    ctx: nkruntime.Context;
    who: Who;
    body: Json;
    /** The mark of the caller's login or session from before it was checked. */
    mark: string;
  }

  export interface Rule {
    /** The RPC's name, for its counter. */
    rpc: string;
    flag: "social_friends" | "social_party";
    scope: "any" | "hub" | "game";
    limit: number;
    windowMs?: number;
    /** While the switch cannot be read: the answer for a caller whom this call does not concern. Null, or a refusal, for everybody else, who asks again. */
    unread?: (nk: nkruntime.Nakama, userId: string, sid: string) => Json | null;
  }

  interface Refusal {
    refusal: Json;
  }

  /** Throw this: serve() answers it. */
  export function refuse(code: string, details?: Json): Refusal {
    var out: Json = { error: code, message: code };
    for (var key in details || {}) out[key] = (details as Json)[key];
    return { refusal: out };
  }

  /** What a refusal answers, or null for any other exception. */
  export function refused(e: unknown): Json | null {
    var mine = e as Refusal | null;
    return mine && typeof mine === "object" && mine.refusal ? mine.refusal : null;
  }

  /** Throws when a SQL function refused, with the details it gave. */
  export function check(result: Json): Json {
    if (!result.error) return result;
    var details: Json = {};
    for (var key in result) if (key !== "error" && key !== "notify" && key !== "drops") details[key] = result[key];
    throw refuse(String(result.error), details);
  }

  /**
   * What the cache keeps about someone counts only under the mark it was read with. Without one, a call
   * that read just before a change could store its old answer just after it.
   */
  export function mark(nk: nkruntime.Nakama, kind: "login" | "counts", userId: string): string {
    var found = nk.localcacheGet("soc:m:" + kind + ":" + userId);
    return typeof found === "string" ? found : "";
  }

  /** Everything kept of this kind about them is out of date. */
  export function remark(nk: nkruntime.Nakama, kind: "login" | "counts", userId: string): void {
    nk.localcachePut("soc:m:" + kind + ":" + userId, nk.uuidv4(), MARK_S);
  }

  /**
   * Is this switch on for them? Parties need the heartbeat of `social_friends`: without it everyone in one would be
   * away. So they are off without it. Throws when the switch cannot be read: a page must not take that for "off".
   */
  export function on(nk: nkruntime.Nakama, flag: string, userId: string, logger: nkruntime.Logger): boolean {
    var flags = flag === "social_party" ? ["social_friends", flag] : [flag];
    for (var i = 0; i < flags.length; i++) {
      if (Flags.on(nk, flags[i], userId, logger)) continue;
      if (Flags.on(nk, flags[i], userId, logger, { onReadError: true })) throw new Error("switch not read " + flags[i]);
      return false;
    }
    return true;
  }

  /** The caller's session is still the account's open one. Only its state counts, not the lease. */
  function sessionOpen(nk: nkruntime.Nakama, userId: string, sid: string, at: string): boolean {
    if (!UUID.test(sid)) return false;
    // The entry may only confirm. A stale one would otherwise stop a new page for good.
    if (nk.localcacheGet("soc:open:" + userId) === sid + at) return true;
    var rows = nk.sqlQuery(
      "SELECT 1 AS open FROM game.game_session WHERE session_id = $1::uuid AND user_id = $2::uuid AND state = 'open'",
      [sid, userId],
    );
    if (!rows || !rows.length) return false;
    nk.localcachePut("soc:open:" + userId, sid + at, SESSION_CHECK_S);
    return true;
  }

  /** No password reset since this login started, and nobody has signed out with it. */
  function loginGood(ctx: nkruntime.Context, nk: nkruntime.Nakama, userId: string, at: string): boolean {
    // One login of an account: a token refresh keeps its time, and a new log-in has its own.
    var login = HubIdentity.loginAt(ctx);
    var key = "soc:login:" + userId + ":" + String(login);
    if (nk.localcacheGet(key) === "ok" + at) return true;
    var rows = nk.sqlQuery(
      "SELECT game.login_ok($1::uuid, $2::bigint)::text AS result,"
        + " EXISTS (SELECT 1 FROM game.social_signed_out WHERE user_id = $1::uuid AND login_at = $2::bigint)::text AS out",
      [userId, login],
    );
    if (!rows || !rows.length) throw new Error("empty_result");
    if (!HubIdentity.isTrue(rows[0].result) || HubIdentity.isTrue(rows[0].out)) return false;
    nk.localcachePut(key, "ok" + at, SESSION_CHECK_S);
    return true;
  }

  function parse(payload: string): Json {
    if (!payload) return {};
    if (payload.length > BODY_MAX) throw refuse("bad_json");
    var data = HubRpc.parseJson(payload);
    if (!data || typeof data !== "object" || Object.prototype.toString.call(data) === "[object Array]") throw refuse("bad_json");
    return data as Json;
  }

  /** A game page may be broken or hostile. Its calls count for themselves, so it cannot use up what the player may do in the plaza. */
  export function counter(what: string, who: { userId: string; scope: string }): string {
    return "soc:r:" + (who.scope === "game" ? "game:" : "") + what + ":" + who.userId;
  }

  /** The checks in the order of the contract: login, flag, scope, open session or good login, body, counter. */
  export function serve(rule: Rule, run: (call: Call) => Json): nkruntime.RpcFunction {
    return function (ctx, logger, nk, payload) {
      try {
        var userId = String(ctx.userId || "").toLowerCase();
        if (!UUID.test(userId)) throw refuse("unauthorized");
        var vars = ctx.vars || {};
        try {
          if (!on(nk, rule.flag, userId, logger)) throw refuse("unsupported");
        } catch (e) {
          var aside = rule.unread && !(e as Refusal).refusal ? rule.unread(nk, userId, String(vars.sid || "").toLowerCase()) : null;
          if (!aside) throw e;
          return JSON.stringify(aside);
        }
        var scope = vars.scope || "hub";
        if (scope !== "hub" && scope !== "game") throw refuse("wrong_scope");
        if (rule.scope !== "any" && rule.scope !== scope) throw refuse("wrong_scope");
        var who: Who = { userId: userId, scope: scope, sid: "", game: "" };
        var at = mark(nk, "login", userId);
        if (scope === "game") {
          who.sid = String(vars.sid || "").toLowerCase();
          who.game = String(vars.game || "");
          if (!sessionOpen(nk, userId, who.sid, at)) throw refuse("session_closed");
        } else if (!loginGood(ctx, nk, userId, at)) throw refuse("unauthorized");
        var body = parse(payload);
        if (!HubRealtimeRpc.allow(nk, counter(rule.rpc, who), rule.limit, rule.windowMs || MINUTE_MS, Date.now())) {
          throw refuse("rate_limited");
        }
        return JSON.stringify(run({ who: who, body: body, mark: at, ctx: ctx, logger: logger, nk: nk }));
      } catch (e) {
        var no = refused(e);
        if (no) return JSON.stringify(no);
        throw e;
      }
    };
  }

  export function isId(value: unknown): value is string {
    return typeof value === "string" && UUID.test(value.toLowerCase());
  }

  /** An id a body names, or bad_json when it is no text. Text that is no id belongs to nobody: "". */
  export function idIn(body: Json, key: string): string {
    var value = body[key];
    if (typeof value !== "string" || !value) throw refuse("bad_json");
    return isId(value) ? value.toLowerCase() : "";
  }

  /** The one jsonb a SQL function answers, as an object. */
  export function sql(nk: nkruntime.Nakama, text: string, args: unknown[]): Json | null {
    var rows = nk.sqlQuery(text, args);
    if (!rows || !rows.length) throw new Error("empty_result");
    var raw = rows[0].result;
    if (raw === undefined || raw === null) return null;
    return (typeof raw === "string" ? JSON.parse(raw) : raw) as Json;
  }

  /** For `$n::uuid[]`. */
  export function uuids(ids: string[]): string {
    return "{" + ids.join(",") + "}";
  }

  export function signedIn(call: Call): void {
    if (HubChat.isGuest(call.nk, call.logger, call.who.userId)) throw refuse("sign_in_required");
  }
}

namespace SocialPresence {
  /** Presence, away and the change of the leader. */
  export var AWAY_S = 150;
  export var BEAT_MS = 45000;
  var LAST_BEAT_S = 7200;
  var COUNTS_S = 3600;
  /** A match id on the live hub. Anything else is not kept. */
  var SHARD = /^[A-Za-z0-9_.-]{1,128}$/;

  export interface Where {
    where: "offline" | "plaza" | "game";
    game?: string;
  }

  interface Beat {
    at: number;
    game?: string;
    sid?: string;
    shard?: string;
  }

  /** What a beat has to know. */
  interface Counts {
    party: string;
    invites: number;
    requests: number;
    mark: string;
  }

  function read<T>(nk: nkruntime.Nakama, key: string): T | null {
    var raw = nk.localcacheGet(key);
    return typeof raw === "string" && raw ? (JSON.parse(raw) as T) : null;
  }

  function fresh(nk: nkruntime.Nakama, key: string): Beat | null {
    var beat = read<Beat>(nk, key);
    return beat && Date.now() - beat.at < AWAY_S * 1000 ? beat : null;
  }

  // ---------------------------------------------------------------- what happens to a session

  /** portal.enter has opened a session. The one before it is closed, and its page is nowhere now. */
  export function sessionOpened(nk: nkruntime.Nakama, userId: string): void {
    // First: a beat that is on its way sees either this or its own entry gone.
    SocialCall.remark(nk, "login", userId);
    nk.localcacheDelete("soc:g:" + userId);
    nk.localcacheDelete("soc:b:" + userId);
  }

  /** A page closed its session. A newer game's entry stays. */
  export function sessionClosed(nk: nkruntime.Nakama, userId: string, sid: string): void {
    SocialCall.remark(nk, "login", userId);
    var game = read<Beat>(nk, "soc:g:" + userId);
    if (game && game.sid === sid.toLowerCase()) nk.localcacheDelete("soc:g:" + userId);
  }

  /** Signed out, a new password, or a deleted account: the player is offline at once. */
  export function clear(nk: nkruntime.Nakama, userId: string): void {
    sessionOpened(nk, userId);
    nk.localcacheDelete("soc:h:" + userId);
  }

  /**
   * The player signs out: `end` does the rest of it. Another tab with the same login may not know yet, and
   * would put them back in the plaza with its next beat, also after a restart of the hub. So the login is
   * stored first: the page asks only once, whatever becomes of the call. A login on another device goes on.
   * Signing out matters more than the note and the clean-up, so neither of them can fail it.
   */
  export function signOut(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, userId: string, end: () => void): void {
    try {
      nk.sqlExec(
        "INSERT INTO game.social_signed_out (user_id, login_at) SELECT $1::uuid, $2::bigint WHERE $2::bigint IS NOT NULL ON CONFLICT DO NOTHING",
        [userId, HubIdentity.loginAt(ctx)],
      );
    } catch (e) {
      logger.error("sign-out: the login is not noted " + String(e));
    }
    try {
      end();
    } finally {
      clear(nk, userId);
    }
    // These rows are written with the switches off too, and then there is no beat to remove the old ones.
    SocialCleanup.maybe(nk, logger);
  }

  /** The hub has started and has heard from no page yet: nobody is away, and playing() has to ask. */
  export function booted(nk: nkruntime.Nakama): void {
    nk.sqlExec("UPDATE game.party_member SET seen_at = now()", []);
    nk.sqlExec("INSERT INTO game.maint_sweep (name, ran_at) VALUES ('social_boot', now()) ON CONFLICT (name) DO UPDATE SET ran_at = now()", []);
  }

  /** For game.party_travel_enter: the session that beats now, and one that sent beats and stopped. */
  export function playing(nk: nkruntime.Nakama, userId: string): { beatSid: string | null; quietSid: string | null } {
    var game = fresh(nk, "soc:g:" + userId);
    if (game) return { beatSid: game.sid || null, quietSid: null };
    var last = nk.localcacheGet("soc:b:" + userId);
    if (typeof last === "string" && last) return { beatSid: null, quietSid: last };
    // Right after a start every page is silent, so a session that is open counts as one that beats.
    var open = nk.sqlQuery(
      "SELECT session_id::text AS sid FROM game.game_session WHERE user_id = $1::uuid AND state = 'open' AND ticket_redeemed_at IS NOT NULL"
        + " AND EXISTS (SELECT 1 FROM game.maint_sweep WHERE name = 'social_boot' AND ran_at > now() - make_interval(secs => $2::integer))",
      [userId, AWAY_S],
    );
    return { beatSid: open && open.length ? String(open[0].sid) : null, quietSid: null };
  }

  // ---------------------------------------------------------------- where players are

  /**
   * Where each of them is, for one viewer. The caller decides whom the viewer may see at all.
   * A game for 18+ has no name for a viewer who has not said they are.
   */
  export function places(nk: nkruntime.Nakama, ids: string[], matureOk: boolean): { [userId: string]: Where } {
    var out: { [userId: string]: Where } = {};
    var sockets: string[] = [];
    for (var i = 0; i < ids.length; i++) {
      var game = fresh(nk, "soc:g:" + ids[i]);
      if (game) out[ids[i]] = inGame(String(game.game), matureOk);
      else if (fresh(nk, "soc:h:" + ids[i])) out[ids[i]] = { where: "plaza" };
      else {
        out[ids[i]] = { where: "offline" };
        if (nk.streamCount({ mode: 0, subject: ids[i] }) > 0) sockets.push(ids[i]);
      }
    }
    // A game from before the heartbeat (SDK 0.16.1): a socket, and a session whose ticket was used.
    var rows = sockets.length
      ? nk.sqlQuery(
        "SELECT user_id::text AS user_id, game_id FROM game.game_session WHERE user_id = ANY($1::uuid[]) AND state = 'open' AND ticket_redeemed_at IS NOT NULL",
        [SocialCall.uuids(sockets)],
      ) || []
      : [];
    for (var r = 0; r < rows.length; r++) out[String(rows[r].user_id)] = inGame(String(rows[r].game_id), matureOk);
    return out;
  }

  function inGame(id: string, matureOk: boolean): Where {
    var game = GameRegistry.get(id);
    return game && (matureOk || !game.mature) ? { where: "game", game: id } : { where: "game" };
  }

  /** The plaza instance someone stands in, or "". */
  export function shardOf(nk: nkruntime.Nakama, userId: string): string {
    if (fresh(nk, "soc:g:" + userId)) return "";
    var plaza = fresh(nk, "soc:h:" + userId);
    return (plaza && plaza.shard) || "";
  }

  // ---------------------------------------------------------------- people

  /** Shown names: cleaned, never the raw username. */
  export function names(nk: nkruntime.Nakama, ids: string[]): { [userId: string]: string } {
    var out: { [userId: string]: string } = {};
    var rows = ids.length ? nk.sqlQuery("SELECT id::text AS id, username FROM users WHERE id = ANY($1::uuid[])", [SocialCall.uuids(ids)]) || [] : [];
    for (var i = 0; i < ids.length; i++) out[ids[i]] = "Player";
    for (var r = 0; r < rows.length; r++) out[String(rows[r].id)] = shown(rows[r].username);
    return out;
  }

  export function shown(username: unknown): string {
    return HubMatch.cleanName(username) || "Player";
  }

  /** The account has said it is 18 or older. No answer, or no way to read it, is a no. */
  export function matureOk(nk: nkruntime.Nakama, logger: nkruntime.Logger, userId: string): boolean {
    try {
      return HubIdentity.matureOk(nk, userId);
    } catch (e) {
      logger.warn("18+ answer not read " + String(e));
      return false;
    }
  }

  /** Never kept by Nakama, and a push that fails is no error: the next beat tells the page. */
  export function push(nk: nkruntime.Nakama, logger: nkruntime.Logger, userId: string, code: number, subject: string, content: SocialCall.Json): void {
    try {
      nk.notificationSend(userId, subject, content, code, null, false);
    } catch (e) {
      logger.warn("push " + String(code) + " failed " + String(e));
    }
  }

  // ---------------------------------------------------------------- the heartbeat

  /** Their party, invites or requests have changed: the next beat reads them again. */
  export function forget(nk: nkruntime.Nakama, userIds: string[]): void {
    for (var i = 0; i < userIds.length; i++) SocialCall.remark(nk, "counts", userIds[i]);
  }

  /**
   * Kept while nothing waits for an answer. An invite or a request can end without anyone who could tell
   * this player: its time is over, the party is gone, or the account that sent it.
   */
  function counts(nk: nkruntime.Nakama, userId: string): Counts {
    var at = SocialCall.mark(nk, "counts", userId);
    var known = read<Counts>(nk, "soc:c:" + userId);
    if (known && known.mark === at && !Number(known.invites) && !Number(known.requests)) return known;
    var found = SocialCall.sql(
      nk,
      "SELECT jsonb_build_object("
        + "'party', COALESCE((SELECT party_id::text FROM game.party_member WHERE user_id = $1::uuid), ''),"
        + "'invites', (SELECT count(*) FROM game.party_invite WHERE to_user = $1::uuid AND expires_at > now()),"
        + "'requests', (SELECT count(*) FROM user_edge WHERE source_id = $1::uuid AND state = 2))::text AS result",
      [userId],
    ) as unknown as Counts;
    found.mark = at;
    nk.localcachePut("soc:c:" + userId, JSON.stringify(found), COUNTS_S);
    return found;
  }

  /** social.beat { shard? }: "I am here", and what a lost push would have told. */
  export var beat = SocialCall.serve({ rpc: "social.beat", flag: "social_friends", scope: "any", limit: 6 }, function (call) {
    var nk = call.nk;
    var me = call.who.userId;
    var shard = call.body.shard;
    if (shard !== undefined && typeof shard !== "string") throw SocialCall.refuse("bad_json");
    if (call.who.scope === "game") {
      // The game is the session's, never the body's.
      nk.localcachePut("soc:g:" + me, JSON.stringify({ at: Date.now(), game: call.who.game, sid: call.who.sid }), AWAY_S);
      nk.localcachePut("soc:b:" + me, call.who.sid, LAST_BEAT_S);
    } else {
      // A page that has no place in the plaza yet says nothing about where another tab stands.
      var stands = shard === undefined ? shardOf(nk, me) : shard;
      nk.localcachePut("soc:h:" + me, JSON.stringify({ at: Date.now(), shard: SHARD.test(stands) ? stands : "" }), AWAY_S);
    }
    if (SocialCall.mark(nk, "login", me) !== call.mark) {
      // The login or the session ended while this beat was on its way. It leaves nothing behind.
      nk.localcacheDelete((call.who.scope === "game" ? "soc:g:" : "soc:h:") + me);
      if (call.who.scope === "game") nk.localcacheDelete("soc:b:" + me);
    }
    SocialCleanup.maybe(nk, call.logger);

    var parties = SocialCall.on(nk, "social_party", me, call.logger);
    var now = counts(nk, me);
    var party = parties && now.party ? HubParty.beat(call) : null;
    return {
      rev: party ? party.rev : 0,
      party: party,
      invites: parties ? Number(now.invites) : 0,
      requests: Number(now.requests),
      nextMs: BEAT_MS,
    };
  });
}

/** Once an hour, from a beat or a sign-out: rows nobody needs any more (§6.7). */
namespace SocialCleanup {
  var PARTIES_PER_RUN = 500;

  export function maybe(nk: nkruntime.Nakama, logger: nkruntime.Logger): void {
    try {
      // The claim is one indexed write that finds nothing most of the time. Asking once a minute is enough.
      if (nk.localcacheGet("soc:sweep") === "1") return;
      nk.localcachePut("soc:sweep", "1", 60);
      var claimed = nk.sqlQuery("UPDATE game.maint_sweep SET ran_at = now() WHERE name = 'social' AND ran_at < now() - interval '1 hour' RETURNING name", []);
      if (claimed && claimed.length) run(nk);
    } catch (e) {
      // Neither a beat nor a sign-out may fail because of it. The next hour tries again.
      logger.warn("social clean-up failed " + String(e));
    }
  }

  export function run(nk: nkruntime.Nakama): void {
    nk.sqlExec("DELETE FROM game.party_ask WHERE asked_at < now() - interval '1 day'", []);
    nk.sqlExec("DELETE FROM game.friend_ask WHERE NOT hidden AND asked_at < now() - interval '1 day'", []);
    nk.sqlExec("DELETE FROM game.social_signed_out WHERE signed_out_at < now() - interval '90 days'", []);
    var due = SocialCall.sql(nk, "SELECT game.social_clean_list($1::integer)::text AS result", [PARTIES_PER_RUN]) as unknown as string[] | null;
    // One transaction each: a party whose lock is taken waits for the next hour.
    for (var i = 0; due && i < due.length; i++) nk.sqlQuery("SELECT game.party_clean($1::uuid) AS cleaned", [due[i]]);
    // Nakama stores its own friend notices for good, with the sender's name, also after that account is deleted.
    // No page reads them: it hears the live ones, and reads the list when it opens.
    nk.sqlExec("DELETE FROM notification WHERE code IN (-2, -3, -9) AND create_time < now() - interval '1 day'", []);
  }
}
