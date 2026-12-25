// Friends, blocks, reports and social settings (docs/contracts/social-travel.md §4.2, §4.3, §5.1, §5.2).
//
// Friends and blocks are Nakama's own rows (user_edge), and these RPCs are the only way to them: main.ts
// refuses Nakama's friend calls. game.friend_ask adds what Nakama does not keep: who asked whom and
// when, and the requests that someone sent to a person who had blocked them.
HubFeatures.add("friends.v1", "social_friends");

namespace HubFriends {
  var FRIENDS_MAX = 200;
  var BLOCKS_MAX = 500;
  var RECEIVED_SHOWN = 100;
  var LISTS_CACHE_S = 30;
  /** In an hour. A game page may be broken or hostile, and a block ends a friendship. */
  var GAME_BLOCKS_FRIENDS = 5;
  /** In an hour. Declining has its own limit: a list can hold a hundred requests. A refused call counts in the third only. */
  var REMOVES = 30;
  var DECLINES = 120;
  var REMOVE_CALLS = 300;
  /** Longer than any call runs. */
  var BLOCKING_S = 60;
  /** Requests for names from The People's Bitcoin, once per account. game.friend_ask_claim counts them. */
  var MOVES = 50;
  var REASONS = ["harassment", "hate", "sexual", "spam", "cheating", "name", "other"];
  var REPORT_TEXT = 512;
  var REPORT_CHANNEL = 128;
  var REPORT_MESSAGE = 64;
  var PREFS: { [key: string]: string[] } = {
    presence: ["everyone", "friends", "nobody"],
    invites: ["friends", "nobody"],
    dms: ["friends", "nobody"],
  };

  /** user_edge.state of the caller's own row. */
  var FRIEND = 0;
  var ASKED = 1;
  var ASKED_ME = 2;
  var BLOCKED = 3;

  /**
   * A row `a` of game.friend_ask that waits without an edge: hidden, or noted a moment ago and on its way to Nakama.
   * game.friend_ask_claim has the same rule. Whatever ends a request sets `ended`.
   */
  var WAITS = "(a.hidden OR (NOT a.ended AND a.asked_at > now() - interval '10 seconds'))";

  function edge(nk: nkruntime.Nakama, me: string, other: string): number | null {
    var rows = nk.sqlQuery("SELECT state FROM user_edge WHERE source_id = $1::uuid AND destination_id = $2::uuid", [me, other]);
    return rows && rows.length ? Number(rows[0].state) : null;
  }

  /**
   * After a friendsDelete. The caller's own page in another tab may have blocked this person since the
   * state was read, and Nakama's delete lifts a block too. Its friendsAdd does not.
   */
  function keepBlock(nk: nkruntime.Nakama, me: string, other: string): void {
    if (nk.localcacheGet("soc:bk:" + me + ":" + other) === "1") nk.friendsBlock(me, nameOf(nk, me), [other]);
  }

  function exists(nk: nkruntime.Nakama, id: string): boolean {
    if (!id) return false;
    var rows = nk.sqlQuery("SELECT 1 AS found FROM users WHERE id = $1::uuid", [id]);
    return !!(rows && rows.length);
  }

  /** The name Nakama stores in its own notifications. */
  function nameOf(nk: nkruntime.Nakama, id: string): string {
    return SocialPresence.names(nk, [id])[id];
  }

  function changed(nk: nkruntime.Nakama, logger: nkruntime.Logger, ids: string[]): void {
    SocialPresence.forget(nk, ids);
    for (var i = 0; i < ids.length; i++) SocialPresence.push(nk, logger, ids[i], 1104, "friends_changed", {});
  }

  // ---------------------------------------------------------------- friends.list

  export var list = SocialCall.serve({ rpc: "friends.list", flag: "social_friends", scope: "any", limit: 12 }, function (call) {
    var state = call.body.state;
    if (state !== undefined && state !== FRIEND && state !== ASKED && state !== ASKED_ME && state !== BLOCKED) throw SocialCall.refuse("bad_json");
    var nk = call.nk;
    var me = call.who.userId;
    // A hidden request looks like any other that waits (§5.1), also in its place: Nakama's position is
    // the time in nanoseconds. One that is on its way to Nakama is shown too, so the two look the same from the start.
    // Friends stand by the time they became friends. Nakama keeps the position of the request, which for one that a
    // block had hidden is a new one, so its order would show the block.
    var rows = nk.sqlQuery(
      "SELECT e.id::text AS id, e.state, u.username, COALESCE(p.presence, 'friends') AS presence FROM ("
        + "(SELECT destination_id AS id, 0 AS state, (extract(epoch FROM update_time) * 1000000000)::bigint AS position FROM user_edge WHERE source_id = $1::uuid AND state = 0 ORDER BY 3 DESC LIMIT " + String(FRIENDS_MAX) + ")"
        + " UNION ALL (SELECT destination_id, 1, position FROM user_edge WHERE source_id = $1::uuid AND state = 1 ORDER BY position DESC LIMIT " + String(FRIENDS_MAX) + ")"
        + " UNION ALL (SELECT a.to_user, 1, (extract(epoch FROM a.asked_at) * 1000000000)::bigint FROM game.friend_ask a WHERE a.from_user = $1::uuid AND " + WAITS
        + " AND NOT EXISTS (SELECT 1 FROM user_edge x WHERE x.source_id = $1::uuid AND x.destination_id = a.to_user))"
        + " UNION ALL (SELECT destination_id, 2, position FROM user_edge WHERE source_id = $1::uuid AND state = 2 ORDER BY position DESC LIMIT " + String(RECEIVED_SHOWN) + ")"
        + " UNION ALL (SELECT destination_id, 3, position FROM user_edge WHERE source_id = $1::uuid AND state = 3 ORDER BY position DESC LIMIT " + String(BLOCKS_MAX) + ")"
        + ") e JOIN users u ON u.id = e.id LEFT JOIN game.social_prefs p ON p.user_id = e.id"
        + " WHERE $2::integer < 0 OR e.state = $2::integer ORDER BY e.state, e.position DESC, e.id",
      [me, state === undefined ? -1 : state],
    ) || [];

    var friends: string[] = [];
    var shown: string[] = [];
    for (var i = 0; i < rows.length; i++) {
      if (Number(rows[i].state) !== FRIEND) continue;
      friends.push(String(rows[i].id));
      if (rows[i].presence !== "nobody") shown.push(String(rows[i].id));
    }
    var places = shown.length ? SocialPresence.places(nk, shown, SocialPresence.matureOk(nk, call.logger, me)) : {};
    var open = friends.length ? HubParty.joinable(call, friends) : {};
    var out: SocialCall.Json[] = [];
    for (var r = 0; r < rows.length; r++) {
      var id = String(rows[r].id);
      var row: SocialCall.Json = { userId: id, username: SocialPresence.shown(rows[r].username), online: false, state: Number(rows[r].state) };
      if (row.state === FRIEND) {
        var at = places[id] || { where: "offline" };
        row.online = at.where !== "offline";
        var place: SocialCall.Json = { where: at.where, joinable: open[id] === true };
        if (at.game) place.game = at.game;
        row.place = place;
      }
      out.push(row);
    }
    return { friends: out };
  });

  // ---------------------------------------------------------------- friends.add

  export var add = SocialCall.serve({ rpc: "friends.add", flag: "social_friends", scope: "any", limit: 30 }, function (call) {
    var nk = call.nk;
    var me = call.who.userId;
    var username = call.body.username;
    if ((call.body.userId === undefined) === (username === undefined)) throw SocialCall.refuse("bad_json");
    if (username !== undefined && call.who.scope !== "hub") throw SocialCall.refuse("wrong_scope");
    SocialCall.signedIn(call);
    var other = "";
    if (username === undefined) other = SocialCall.idIn(call.body, "userId");
    else {
      if (typeof username !== "string") throw SocialCall.refuse("bad_json");
      // Longer than any name, or with a character no name has: PostgreSQL would throw.
      if (username.length > 128 || username.indexOf("\u0000") >= 0) throw SocialCall.refuse("not_found");
      // Encoded, because Nakama writes the arguments of a failed query into its log, and people type their email here.
      var found = nk.sqlQuery("SELECT id::text AS id FROM users WHERE username = convert_from(decode($1::text, 'hex'), 'UTF8')", [nk.base16Encode(username)]);
      other = found && found.length ? String(found[0].id) : "";
    }
    mayAsk(nk, call.logger, me, other);
    return { state: ask(nk, call.logger, me, other, false) };
  });

  /** What comes before every request, whoever sends it for the player. The caller has seen to it that `me` is no guest. */
  function mayAsk(nk: nkruntime.Nakama, logger: nkruntime.Logger, me: string, other: string): void {
    if (other === me) throw SocialCall.refuse("self");
    if (!exists(nk, other) || HubChat.isGuest(nk, logger, other)) throw SocialCall.refuse("not_found");
    // A muted player asks nobody new, but still answers the people who asked them.
    if (HubChat.mutedUntil(nk, logger, me) > Date.now() && edge(nk, me, other) !== ASKED_ME) throw SocialCall.refuse("muted");
  }

  /** Sends or accepts a request. 0: they are friends now. 1: it waits. Throws a refusal. */
  function ask(nk: nkruntime.Nakama, logger: nkruntime.Logger, me: string, other: string, moved: boolean): number {
    var claim = SocialCall.check(
      SocialCall.sql(nk, "SELECT game.friend_ask_claim($1::uuid, $2::uuid, $3::boolean)::text AS result", [me, other, moved]) || {},
    );
    if (claim.state === "friends") return FRIEND;
    if (claim.state === "waiting") return ASKED;
    // Many moved requests come in one call, so there a hidden one goes the way of any other and takes as long. Nakama does
    // nothing with it.
    if (claim.state === "new" && claim.hidden === true && !moved) {
      changed(nk, logger, [me]);
      return ASKED;
    }
    if (claim.state === "meet") {
      // Their request goes out now, and the one below accepts it.
      nk.friendsAdd(other, nameOf(nk, other), [me], null, {});
      nk.sqlExec("UPDATE game.friend_ask SET hidden = false WHERE from_user = $1::uuid AND to_user = $2::uuid", [other, me]);
      if (hasEnded(nk, other, me)) {
        // They took it back at this moment, so the caller is the only one who asks.
        part(nk, me, other);
        return ask(nk, logger, me, other, moved);
      }
    }
    try {
      // Nakama throws without the last argument.
      nk.friendsAdd(me, nameOf(nk, me), [other], null, {});
    } catch (e) {
      if (claim.state === "new") nk.sqlExec("SELECT game.friend_ask_undo($1::uuid, $2::uuid)", [me, other]);
      throw e;
    }
    var now = edge(nk, me, other);
    if (now === ASKED_ME) {
      // The other one asked at the same moment, and Nakama kept only their request. Asking again accepts it.
      nk.friendsAdd(me, nameOf(nk, me), [other], null, {});
      now = edge(nk, me, other);
    }
    if (now === null && claim.state === "new") {
      // They blocked the caller in between, and Nakama said nothing. The caller must not notice either.
      // Or it was declined or taken back in between: then it has ended, and nothing waits.
      nk.sqlExec("UPDATE game.friend_ask SET hidden = true WHERE from_user = $1::uuid AND to_user = $2::uuid AND NOT ended", [me, other]);
    }
    var seen = now !== null;
    if (seen && claim.hidden === true) {
      // The block ended a moment ago, so this one went out.
      nk.sqlExec("UPDATE game.friend_ask SET hidden = false WHERE from_user = $1::uuid AND to_user = $2::uuid", [me, other]);
    }
    if (now === ASKED && (claim.state !== "new" || hasEnded(nk, me, other))) {
      // The caller took it back before Nakama had it, or the request they said yes to was gone. Then nothing waits.
      part(nk, me, other);
      now = null;
    }
    changed(nk, logger, seen ? [me, other] : [me]);
    return now === FRIEND ? FRIEND : ASKED;
  }

  // ---------------------------------------------------------------- friends.remove, block, unblock

  /** Whatever one of the two asked the other has been answered or taken back. It never looks like a waiting request again. */
  function endAsks(nk: nkruntime.Nakama, me: string, other: string): void {
    nk.sqlExec("UPDATE game.friend_ask SET hidden = false, ended = true WHERE (from_user, to_user) IN (($1::uuid, $2::uuid), ($2::uuid, $1::uuid))", [me, other]);
  }

  /** Ends a friendship, or a request of either of them. */
  function part(nk: nkruntime.Nakama, me: string, other: string): void {
    endAsks(nk, me, other);
    nk.friendsDelete(me, nameOf(nk, me), [other]);
    keepBlock(nk, me, other);
  }

  function hasEnded(nk: nkruntime.Nakama, from: string, to: string): boolean {
    var rows = nk.sqlQuery("SELECT 1 AS found FROM game.friend_ask WHERE from_user = $1::uuid AND to_user = $2::uuid AND ended", [from, to]);
    return !!(rows && rows.length);
  }

  function allow(call: SocialCall.Call, what: string, limit: number): void {
    if (!HubRealtimeRpc.allow(call.nk, SocialCall.counter(what, call.who), limit, SocialCall.HOUR_MS, Date.now())) throw SocialCall.refuse("rate_limited");
  }

  export var remove = SocialCall.serve({ rpc: "friends.remove", flag: "social_friends", scope: "any", limit: REMOVE_CALLS, windowMs: SocialCall.HOUR_MS }, function (call) {
    var nk = call.nk;
    var me = call.who.userId;
    var other = SocialCall.idIn(call.body, "userId");
    var state = other ? edge(nk, me, other) : null;
    if (state === ASKED_ME) allow(call, "friends.decline", DECLINES);
    else allow(call, "friends.undo", REMOVES);
    // Nakama's delete would also lift a block.
    if (!other || state === BLOCKED) throw SocialCall.refuse("not_found");
    if (state === null) {
      nk.sqlExec("UPDATE game.friend_ask a SET hidden = false, ended = true WHERE a.from_user = $1::uuid AND a.to_user = $2::uuid AND " + WAITS, [me, other]);
      // Nakama may have got it since. If it gets it from here on, the call that hands it over sees that it has ended.
      state = edge(nk, me, other);
      if (state === null || state === BLOCKED) {
        // Also when there was nothing: of two calls at the same moment, both take back a request that Nakama has,
        // and only one could take back a hidden one. The answer must not show which it was.
        changed(nk, call.logger, [me]);
        return { ok: true };
      }
    }
    // A broken game page must not be able to empty a friends list.
    if (state === FRIEND && call.who.scope !== "hub") throw SocialCall.refuse("wrong_scope");
    part(nk, me, other);
    changed(nk, call.logger, [me, other]);
    return { ok: true };
  });

  export var block = SocialCall.serve({ rpc: "friends.block", flag: "social_friends", scope: "any", limit: 30, windowMs: SocialCall.HOUR_MS }, function (call) {
    var me = call.who.userId;
    var other = SocialCall.idIn(call.body, "userId");
    if (other === me) throw SocialCall.refuse("self");
    if (!exists(call.nk, other)) throw SocialCall.refuse("not_found");
    if (call.who.scope !== "hub" && edge(call.nk, me, other) === FRIEND) allow(call, "friends.block.friend", GAME_BLOCKS_FRIENDS);
    if (blockFor(call, me, [other]).length) throw SocialCall.refuse("blocks_full");
    return { ok: true };
  });

  /**
   * `me` blocks all of these people: for the RPC above, and for a game's own server code (§10). It has no limit per hour,
   * that is the caller's. Accounts that do not exist are left out. Answers who did not fit into the list of BLOCKS_MAX.
   */
  export function blockFor(call: SocialCall.Server, me: string, others: string[]): string[] {
    var nk = call.nk;
    var found = nk.sqlQuery(
      "SELECT u.id::text AS id, COALESCE(e.state, -1) AS state, (SELECT count(*)::integer FROM user_edge WHERE source_id = $1::uuid AND state = 3) AS n"
        + " FROM users u LEFT JOIN user_edge e ON e.source_id = $1::uuid AND e.destination_id = u.id WHERE u.id = ANY ($2::uuid[]) AND u.id <> $1::uuid",
      [me, SocialCall.uuids(others)],
    ) || [];
    var states: { [id: string]: number } = {};
    for (var f = 0; f < found.length; f++) states[String(found[f].id)] = Number(found[f].state);
    var room = found.length ? BLOCKS_MAX - Number(found[0].n) : 0;
    var ids: string[] = [];
    var full: string[] = [];
    var knew: string[] = [];
    for (var o = 0; o < others.length; o++) {
      var state = states[others[o]];
      if (state === undefined || ids.indexOf(others[o]) >= 0 || full.indexOf(others[o]) >= 0) continue;
      if (state !== BLOCKED && room-- <= 0) {
        full.push(others[o]);
        continue;
      }
      ids.push(others[o]);
      if (state >= 0 && state !== BLOCKED) knew.push(others[o]);
    }
    if (!ids.length) return full;
    var name = nameOf(nk, me);
    for (var b = 0; b < ids.length; b++) nk.localcachePut("soc:bk:" + me + ":" + ids[b], "1", BLOCKING_S);
    try {
      if (knew.length) {
        // First a removal: a block alone sends the other person nothing, and they could tell the two apart.
        for (var k = 0; k < knew.length; k++) endAsks(nk, me, knew[k]);
        nk.friendsDelete(me, name, knew);
      }
      nk.sqlExec("UPDATE game.friend_ask SET hidden = false, ended = true WHERE from_user = $1::uuid AND to_user = ANY ($2::uuid[])", [me, SocialCall.uuids(ids)]);
      nk.friendsBlock(me, name, ids);
    } catch (e) {
      // There is no block, so a removal that follows is only that.
      for (var c = 0; c < ids.length; c++) nk.localcacheDelete("soc:bk:" + me + ":" + ids[c]);
      throw e;
    }
    // At once, because what follows may have to wait or fail: no kept list may miss a block that is there.
    SocialPresence.forget(nk, [me].concat(ids));
    // A request of theirs that came since the state was read went with the block, and they were told
    // nothing. It has to look like one that waits. An older row without an answer never went out.
    nk.sqlExec(
      "UPDATE game.friend_ask SET hidden = true WHERE from_user = ANY ($1::uuid[]) AND to_user = $2::uuid AND NOT hidden AND NOT ended AND asked_at > now() - interval '1 minute'",
      [SocialCall.uuids(ids), me],
    );
    // Last: from here on nobody can join past the block, and whoever did before is taken out. One at a time, because
    // each takes the locks of the two in their order.
    for (var p = 0; p < ids.length; p++) {
      HubParty.settle(call, SocialCall.sql(nk, "SELECT game.party_block($1::uuid, $2::uuid)::text AS result", [me, ids[p]]) || {});
    }
    changed(nk, call.logger, [me].concat(knew));
    return full;
  }

  export var unblock = SocialCall.serve({ rpc: "friends.unblock", flag: "social_friends", scope: "hub", limit: 30, windowMs: SocialCall.HOUR_MS }, function (call) {
    var other = SocialCall.idIn(call.body, "userId");
    if (!other || edge(call.nk, call.who.userId, other) !== BLOCKED) throw SocialCall.refuse("not_found");
    call.nk.localcacheDelete("soc:bk:" + call.who.userId + ":" + other);
    // A request of their own from the moment of the block must not come up again, also when it was hidden.
    call.nk.sqlExec("UPDATE game.friend_ask SET hidden = false, ended = true WHERE from_user = $1::uuid AND to_user = $2::uuid", [call.who.userId, other]);
    call.nk.friendsDelete(call.who.userId, nameOf(call.nk, call.who.userId), [other]);
    // Again: another tab may have blocked them just now, and the delete has lifted that too. Its note would make a
    // later removal block them.
    call.nk.localcacheDelete("soc:bk:" + call.who.userId + ":" + other);
    SocialPresence.forget(call.nk, [other]);
    changed(call.nk, call.logger, [call.who.userId]);
    return { ok: true };
  });

  // ---------------------------------------------------------------- social.prefs

  export var prefs = SocialCall.serve({ rpc: "social.prefs", flag: "social_friends", scope: "any", limit: 30 }, function (call) {
    var set = call.body.set;
    if (set !== undefined) {
      if (call.who.scope !== "hub") throw SocialCall.refuse("wrong_scope");
      if (!set || typeof set !== "object" || Object.prototype.toString.call(set) === "[object Array]") throw SocialCall.refuse("bad_json");
      var patch = set as SocialCall.Json;
      for (var key in patch) {
        if (!Object.prototype.hasOwnProperty.call(PREFS, key) || PREFS[key].indexOf(patch[key] as string) < 0) throw SocialCall.refuse("bad_json");
      }
      call.nk.sqlExec(
        "INSERT INTO game.social_prefs AS p (user_id, presence, invites, dms)"
          + " VALUES ($1::uuid, COALESCE($2::text, 'friends'), COALESCE($3::text, 'friends'), COALESCE($4::text, 'friends'))"
          + " ON CONFLICT (user_id) DO UPDATE SET presence = COALESCE($2::text, p.presence), invites = COALESCE($3::text, p.invites),"
          + " dms = COALESCE($4::text, p.dms), updated_at = now()",
        [call.who.userId, patch.presence || null, patch.invites || null, patch.dms || null],
      );
    }
    var rows = call.nk.sqlQuery("SELECT presence, invites, dms FROM game.social_prefs WHERE user_id = $1::uuid", [call.who.userId]);
    if (!rows || !rows.length) return { presence: "friends", invites: "friends", dms: "friends" };
    return { presence: rows[0].presence, invites: rows[0].invites, dms: rows[0].dms };
  });

  // ---------------------------------------------------------------- social.report

  export interface Report {
    from: string;
    target: string;
    reason: string;
    /** "plaza:", "party:<id>" or "game:<game>:". The server says where, never the page. */
    origin: string;
    /** From a game's page. */
    game?: boolean;
    text?: unknown;
    channelId?: unknown;
    messageId?: unknown;
  }

  /** Stores a report. From the plaza it shares its hourly limit with chat.report. Throws a refusal. */
  export function report(nk: nkruntime.Nakama, logger: nkruntime.Logger, input: Report): void {
    var cut = function (value: unknown, max: number): string { return typeof value === "string" ? value.slice(0, max) : ""; };
    if (input.target === input.from || !exists(nk, input.target)) throw SocialCall.refuse("bad_target");
    if (REASONS.indexOf(input.reason) < 0) throw SocialCall.refuse("bad_reason");
    if (!HubRealtimeRpc.allow(nk, "chatreport:" + (input.game ? "game:" : "") + input.from, HubRealtimeRpc.REPORTS_PER_HOUR, SocialCall.HOUR_MS, Date.now())) {
      throw SocialCall.refuse("rate_limited");
    }
    HubChat.storeReport(
      nk, input.from, input.target, (input.origin + cut(input.channelId, REPORT_CHANNEL)).slice(0, REPORT_CHANNEL),
      cut(input.messageId, REPORT_MESSAGE), cut(input.text, REPORT_TEXT), input.reason,
    );
    logger.info("social report " + input.from + " -> " + input.target);
  }

  export var reportRpc = SocialCall.serve({ rpc: "social.report", flag: "social_friends", scope: "any", limit: 30 }, function (call) {
    var target = SocialCall.isId(call.body.userId) ? call.body.userId.toLowerCase() : "";
    var origin = call.who.scope === "game" ? "game:" + call.who.game + ":" : "plaza:";
    if (!call.body.channelId && target) {
      var shared = call.nk.sqlQuery(
        "SELECT a.party_id::text AS id FROM game.party_member a JOIN game.party_member b USING (party_id) WHERE a.user_id = $1::uuid AND b.user_id = $2::uuid",
        [call.who.userId, target],
      );
      if (shared && shared.length) origin = "party:" + String(shared[0].id);
    }
    report(call.nk, call.logger, {
      from: call.who.userId,
      target: target,
      reason: typeof call.body.reason === "string" ? call.body.reason : "",
      origin: origin,
      game: call.who.scope === "game",
      text: call.body.text,
      channelId: call.body.channelId,
      messageId: call.body.messageId,
    });
    return { ok: true };
  });

  // ---------------------------------------------------------------- for a game's own server code (§10)

  function cachedIds(nk: nkruntime.Nakama, key: string, sql: string, userId: string): string[] {
    // Kept under the mark from before the read: every change of a friend or a block sets a new one.
    var at = SocialCall.mark(nk, "counts", userId);
    var kept = nk.localcacheGet(key + userId);
    var hit = typeof kept === "string" && kept ? (JSON.parse(kept) as { at: string; ids: string[] }) : null;
    if (hit && hit.at === at) return hit.ids;
    var ids: string[] = [];
    var rows = nk.sqlQuery(sql, [userId]) || [];
    for (var i = 0; i < rows.length; i++) ids.push(String(rows[i].id));
    nk.localcachePut(key + userId, JSON.stringify({ at: at, ids: ids }), LISTS_CACHE_S);
    return ids;
  }

  export function friendIds(nk: nkruntime.Nakama, userId: string): string[] {
    return cachedIds(nk, "soc:f:", "SELECT destination_id::text AS id FROM user_edge WHERE source_id = $1::uuid AND state = 0", userId);
  }

  /** Blocked by this player, or blocking them. Throws when it cannot be read: then nobody gets through. */
  export function blockedIds(nk: nkruntime.Nakama, userId: string): string[] {
    return cachedIds(
      nk,
      "soc:x:",
      "SELECT destination_id::text AS id FROM user_edge WHERE source_id = $1::uuid AND state = 3"
        + " UNION SELECT source_id::text FROM user_edge WHERE destination_id = $1::uuid AND state = 3",
      userId,
    );
  }

  /**
   * One friend request for a name from The People's Bitcoin's old list: its own allowance, once per account. 0: they are
   * friends now. 1: it waits. Refuses what friends.add refuses, but for `from` being a guest, which the caller looks at.
   */
  export function askMoved(nk: nkruntime.Nakama, logger: nkruntime.Logger, from: string, to: string): number {
    mayAsk(nk, logger, from, to);
    return ask(nk, logger, from, to, true);
  }

  /** How many new requests askMoved still sends for this account. */
  export function movesLeft(nk: nkruntime.Nakama, me: string): number {
    var rows = nk.sqlQuery("SELECT pb_moved FROM game.social_prefs WHERE user_id = $1::uuid", [me]);
    return Math.max(0, MOVES - (rows && rows.length ? Number(rows[0].pb_moved) : 0));
  }

  /**
   * What askMoved would find for each of these people. `ask`: they can be asked, or have asked `me`. `waits`: the request
   * of `me` waits. `friends`. `no`: they cannot be asked, because there is no such account, it is a guest or `me`, `me` has
   * blocked them, or an earlier request has ended and `retryAt` is still to come. Somebody who has blocked `me` looks like
   * anybody else, before a request and after it.
   */
  export function movable(nk: nkruntime.Nakama, me: string, ids: string[]): { [userId: string]: { state: string; retryAt?: number } } {
    var out: { [userId: string]: { state: string; retryAt?: number } } = {};
    for (var i = 0; i < ids.length; i++) out[ids[i]] = { state: "no" };
    var rows = ids.length ? nk.sqlQuery(
      "SELECT u.id::text AS id, COALESCE(e.state, -1) AS state, COALESCE(" + WAITS + ", false)::text AS waits,"
        + " CASE WHEN a.asked_at > now() - interval '24 hours' THEN game.social_ms(a.asked_at + interval '24 hours') END::text AS retry_at"
        + " FROM users u LEFT JOIN user_edge e ON e.source_id = $1::uuid AND e.destination_id = u.id"
        + " LEFT JOIN game.friend_ask a ON a.from_user = $1::uuid AND a.to_user = u.id"
        + " WHERE u.id = ANY ($2::uuid[]) AND u.id <> $1::uuid AND COALESCE(u.email, '') <> ''",
      [me, SocialCall.uuids(ids)],
    ) || [] : [];
    for (var r = 0; r < rows.length; r++) {
      var one = out[String(rows[r].id)];
      var state = Number(rows[r].state);
      if (state === BLOCKED) continue;
      if (state === FRIEND) one.state = "friends";
      else if (state === ASKED_ME) one.state = "ask";
      else if (state === ASKED || HubIdentity.isTrue(rows[r].waits)) one.state = "waits";
      else if (rows[r].retry_at) one.retryAt = Number(rows[r].retry_at);
      else one.state = "ask";
    }
    return out;
  }

  // ---------------------------------------------------------------- Nakama's own calls (§9)

  /** Before-hook of every Nakama call that this area replaces. */
  export function closed(): never {
    throw { message: "social_rpc_only", code: 7 };
  }
}
