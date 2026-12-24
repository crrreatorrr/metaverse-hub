// Sproto Fighter: ranked duels (docs/sproto-online-duels.md, Ranked). Behind the flag `fighter_ranked`.
//
// A page asks `fighter.ranked_check` and then the matchmaker. The hook writes the whole ticket itself, so
// every ranked ticket is the same and fits no other one. Two of them become an ordinary `sproto_duel` match
// with the parameter `ranked`. This file has what a ranked duel does on top: what START says about the
// points, the rating, which is written before OUTCOME, and the log. Without the parameter `state.ranked` is
// null and nothing here runs.
//
// The rules of the rating are in the SQL functions of migration 0096. A ranked duel moves no Tickets and
// gives no items.
//
// A player's network address is only compared with the opponent's. It is hashed at once, and the hash stays
// in this node's memory: neither goes into a ticket, a match, a message, the database or a log line.
namespace FighterRanked {
  export var FLAG = "fighter_ranked";
  export var BOARD_ID = "fighter_rating";
  /** What a page puts into the `wager` of its ticket to play ranked. */
  export var WAGER = "ranked";
  /**
   * The `game` of a ranked ticket behind the hook. Every query names its ticket's own game, so no other
   * ticket finds this one. Only the hook writes it: it is no registered game, so a page cannot send it.
   */
  export var QUEUE = SprotoDuel.GAME_ID + "-ranked";
  /** A player is on the list from this many rated duels against this many opponents on. */
  export var LIST_DUELS = 10;
  export var LIST_OPPONENTS = 5;
  /** How long a check opens the matchmaker. */
  export var CHECK_S = 15 * 60;
  /** How long the hub remembers a ticket. Longer than a page waits in the queue. */
  var TICKET_S = 24 * 60 * 60;
  /** How long the hub remembers which ranked duel of a player is the newest. Longer than a duel waits to start. */
  var NEWEST_S = 5 * 60;
  var CHECKS_PER_MINUTE = 30;
  /** A rating that the database did not take is written again every second, for this long. */
  export var RETRY_S = 30;

  // ---- who may play

  /** Addresses of the server's own side: a proxy, a container, this machine. They say nothing about the player. */
  var OWN_V4 = /^(?:0|10|127|169\.254|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./;

  /** The network of an address: all of an IPv4 address, the first half (/64) of an IPv6 one. "" when it is no player's. */
  export function network(address: unknown): string {
    var text = String(address || "").trim().toLowerCase().replace(/%.*$/, "");
    var dotted = /^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
    if (dotted) return v4(dotted[1].split(".").map(Number));
    if (!/^[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,7}$/.test(text)) return "";
    var halves = text.split("::");
    var head = halves[0] ? halves[0].split(":") : [];
    var tail = halves[1] ? halves[1].split(":") : [];
    if (halves.length > 2 || (halves.length === 1 ? head.length !== 8 : head.length + tail.length > 7)) return "";
    while (head.length + tail.length < 8) head.push("0");
    var groups: number[] = [];
    var all = head.concat(tail);
    for (var i = 0; i < 8; i++) {
      if (!all[i]) return "";
      groups.push(parseInt(all[i], 16));
    }
    var front = groups.slice(0, 4);
    if (!(front[0] | front[1] | front[2] | front[3])) {
      // An IPv4 address written as IPv6. Anything else here is this machine.
      return !groups[4] && groups[5] === 0xffff ? v4([groups[6] >> 8, groups[6] & 255, groups[7] >> 8, groups[7] & 255]) : "";
    }
    if ((front[0] & 0xfe00) === 0xfc00 || (front[0] & 0xffc0) === 0xfe80) return "";
    return front.map(function (group) { return group.toString(16); }).join(":") + "::/64";
  }

  function v4(parts: number[]): string {
    for (var i = 0; i < 4; i++) if (parts[i] > 255) return "";
    var address = parts.join(".");
    return OWN_V4.test(address) ? "" : address;
  }

  /** The caller's network as a hash, in a list to compare. Empty when the server sees no address of theirs. */
  function networks(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama): string[] {
    var net = network(ctx.clientIp);
    if (net) {
      var key = ctx.env && ctx.env.TICKET_HMAC_KEY ? ctx.env.TICKET_HMAC_KEY : "";
      return [nk.sha256Hash(key + "|fighter-network|" + net + "|" + key)];
    }
    if (!nk.localcacheGet("fighter:ranked:no_address")) {
      nk.localcachePut("fighter:ranked:no_address", "1", 0);
      logger.warn("fighter ranked: this server sees no address of a player. Ratings go by the limit per opponent alone");
    }
    return [];
  }

  /** Why this account cannot play ranked, or "". */
  function closed(nk: nkruntime.Nakama, logger: nkruntime.Logger, userId: string): string {
    if (!Flags.on(nk, FLAG, userId, logger)) return "ranked_off";
    return HubChat.isGuest(nk, logger, userId) ? "sign_in_required" : "";
  }

  var CHECK_SQL = "SELECT json_build_object('rating', game.fighter_rating_of($1::uuid),"
    + " 'duels', COALESCE((SELECT duels FROM game.fighter_rating WHERE user_id = $1::uuid), 0),"
    + " 'opponents', COALESCE((SELECT opponents FROM game.fighter_rating WHERE user_id = $1::uuid), 0),"
    + " 'listed', EXISTS (SELECT 1 FROM game.ranked_score WHERE user_id = $1::uuid AND board_id = $2::text AND variant = ''))::text AS result";

  /**
   * `fighter.ranked_check`: the caller's rating, and whether they can queue now or why not. The answer
   * `open: true` lets them add ranked tickets for the next quarter of an hour.
   */
  export function rpcCheck(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, _payload: string): string {
    var refused = FighterRecords.refuse(ctx);
    if (refused) return refused;
    var userId = String(ctx.userId);
    if (!HubRealtimeRpc.allow(nk, "fighter:ranked_check:" + userId, CHECKS_PER_MINUTE, 60000, Date.now())) return HubRpc.fail("rate_limited", "Too many checks");
    var why = closed(nk, logger, userId);
    if (why) return JSON.stringify({ open: false, reason: why });
    sweepList(nk, logger);
    var answer = HubRpc.queryJson(nk, CHECK_SQL, [userId, BOARD_ID]);
    answer.listFrom = { duels: LIST_DUELS, opponents: LIST_OPPONENTS };
    var maintenance = Maint.deny(nk);
    answer.open = !maintenance;
    if (maintenance) {
      answer.reason = "maintenance";
      answer.retryAt = (JSON.parse(maintenance) as { retryAt: number }).retryAt;
    } else {
      nk.localcachePut("fighter:ranked:check:" + userId, JSON.stringify(networks(ctx, logger, nk)), CHECK_S);
    }
    return JSON.stringify(answer);
  }

  /**
   * At most once an hour: players without a rated duel for 30 days leave the list. Their rating stays, and the
   * next rated duel puts them back. The board row says when that last duel was. Never in the way of the caller.
   */
  function sweepList(nk: nkruntime.Nakama, logger: nkruntime.Logger): void {
    try {
      nk.sqlExec(
        "WITH due AS (UPDATE game.maint_sweep SET ran_at = now() WHERE name = 'fighter_ranked' AND ran_at < now() - interval '1 hour' RETURNING name)"
          + " DELETE FROM game.ranked_score WHERE board_id = $1::text AND updated_at < now() - interval '30 days' AND EXISTS (SELECT 1 FROM due)",
        [BOARD_ID],
      );
    } catch (e) {
      logger.error("fighter ranked list sweep failed " + String(e));
    }
  }

  // ---- the queue

  interface Ticket { at: number; networks: string[] }

  /**
   * Runs after the hub scope check on MatchmakerAdd. A ranked ticket is refused here, where the page still
   * gets the reason, or written anew: nothing the page sent stays in it. Any other ticket is left alone.
   */
  export function noteAdd(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, envelope: nkruntime.Envelope): void {
    var add = envelope.matchmakerAdd;
    if (!add || !ctx.userId) return;
    var props = add.stringProperties || {};
    if (props["game"] !== SprotoDuel.GAME_ID || props["wager"] !== WAGER) return;
    var why = closed(nk, logger, ctx.userId);
    if (why) throw new Error(why);
    if (Maint.on(nk)) throw new Error("maintenance");
    if (props["sim"] !== SPROTO_SIM_VERSION) throw new Error("version_mismatch");
    var checked = nk.localcacheGet("fighter:ranked:check:" + ctx.userId);
    if (typeof checked !== "string") throw new Error("check_first");
    // The check came over HTTP and the ticket over the socket, so there can be two addresses.
    var ticket: Ticket = { at: Date.now(), networks: (JSON.parse(checked) as string[]).concat(networks(ctx, logger, nk)) };
    nk.localcachePut("fighter:ranked:ticket:" + ctx.userId, JSON.stringify(ticket), TICKET_S);
    envelope.matchmakerAdd = {
      minCount: 2,
      maxCount: 2,
      query: "+properties.game:" + QUEUE + " +properties.wager:" + WAGER + " +properties.sim:" + SPROTO_SIM_VERSION,
      stringProperties: { game: QUEUE, wager: WAGER, sim: SPROTO_SIM_VERSION, rematch: "none" },
      numericProperties: {},
    };
  }

  /** Two ranked tickets become a duel. Both have to come from the hook, and from two single players. */
  export function onMatched(_ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, matches: nkruntime.MatchmakerResult[]): string | void {
    if (matches.length !== 2 || matches[0].presence.userId === matches[1].presence.userId || Maint.on(nk)) return;
    var tickets: Ticket[] = [];
    var players: string[] = [];
    var names: { [userId: string]: string } = {};
    for (var i = 0; i < 2; i++) {
      var userId = matches[i].presence.userId;
      var kept = nk.localcacheGet("fighter:ranked:ticket:" + userId);
      if (matches[i].properties["game"] !== QUEUE || matches[i].properties["wager"] !== WAGER || matches[i].properties["sim"] !== SPROTO_SIM_VERSION || matches[i].partyId || typeof kept !== "string") {
        logger.warn("fighter ranked: no duel for a ticket that is not from the hook, player " + userId);
        return;
      }
      if (closed(nk, logger, userId)) return;
      tickets.push(JSON.parse(kept) as Ticket);
      players.push(userId);
      names[userId] = HubMatch.cleanName(matches[i].presence.username, 32);
    }
    var unrated = "";
    for (var n = 0; n < tickets[0].networks.length; n++) if (tickets[1].networks.indexOf(tickets[0].networks[n]) >= 0) unrated = "same_network";
    var id = nk.matchCreate(SprotoDuel.MATCH_NAME, {
      players: JSON.stringify(players), names: JSON.stringify(names), wager: "0", sim: SPROTO_SIM_VERSION, ranked: unrated || "rated",
    });
    var waited = [0, 1].map(function (seat) { return Math.round((Date.now() - tickets[seat].at) / 1000); });
    logger.info("sproto duel created " + id + " ranked " + (unrated || "rated") + " waited_s=" + waited.join(","));
    for (var p = 0; p < 2; p++) nk.localcachePut(newestKey(players[p]), id, NEWEST_S);
    return id;
  }

  /** Where the id of the player's newest ranked duel is kept. */
  function newestKey(userId: string): string {
    return "fighter:ranked:newest:" + userId;
  }

  /**
   * A player has one ranked duel to start at a time, the newest one, however many tickets they had. This one still
   * waits for its players: the seat that has a newer one, or -1. It is said when somebody is there to hear it.
   */
  export function elsewhere(nk: nkruntime.Nakama, matchId: string, state: SprotoDuel.DuelState): number {
    if (!state.present[state.players[0]] && !state.present[state.players[1]]) return -1;
    for (var seat = 0; seat < 2; seat++) {
      var newest = nk.localcacheGet(newestKey(state.players[seat]));
      if (typeof newest === "string" && newest !== matchId) return seat;
    }
    return -1;
  }

  // ---- in the match, for a ranked duel

  export interface Ranked {
    /** "" for a rated duel, or why this one is not. */
    unrated: string;
    /** What START told each seat about a defeat. */
    lose: number[];
    /** A result whose rating the database has not taken yet: the ticks of the next try and of the last one. */
    owed: { winnerSeat: number | null; reason: string; next: number; last: number } | null;
  }

  /** What a duel did to a player's rating: `record` in OUTCOME, CANCEL and RATING. Each player gets their own. */
  export interface Rating {
    /** `later`: a RATING message follows. */
    state: "changed" | "unchanged" | "later";
    /** Why it is unchanged: same_network, no_result or not_saved. */
    reason?: string;
    change?: number;
    rating?: number;
    duels?: number;
    /** Why the change is smaller than usual: `opponent` or `zero`. */
    limit?: string;
  }

  /** What a match's parameters say, or null for a duel that is not ranked. */
  export function fromParams(params: { [key: string]: unknown }): Ranked | null {
    if (!params["ranked"]) return null;
    return { unrated: params["ranked"] === "rated" ? "" : String(params["ranked"]), lose: [0, 0], owed: null };
  }

  function both(rating: Rating): Rating[] {
    return [rating, rating];
  }

  // Points are counted for the first seat: what it gains, the second one loses.
  var TERMS_SQL = "SELECT json_build_object('ratings', json_build_array(game.fighter_rating_of($1::uuid), game.fighter_rating_of($2::uuid)),"
    + " 'win', (SELECT row_to_json(p) FROM game.fighter_ranked_points($1::uuid, $2::uuid, 1) p),"
    + " 'draw', (SELECT row_to_json(p) FROM game.fighter_ranked_points($1::uuid, $2::uuid, 0.5) p),"
    + " 'loss', (SELECT row_to_json(p) FROM game.fighter_ranked_points($1::uuid, $2::uuid, 0) p))::text AS result";
  type Points = { points: number; cut: string | null };

  /** `ranked` in each player's START: their rating and what each end would change, or why the duel is not rated. */
  export function terms(nk: nkruntime.Nakama, logger: nkruntime.Logger, matchId: string, state: SprotoDuel.DuelState): { [key: string]: unknown }[] {
    var unrated = state.ranked!.unrated;
    if (unrated) return [0, 1].map(function () { return { rated: false, reason: unrated }; });
    var row = HubRpc.queryJson(nk, TERMS_SQL, [state.players[0], state.players[1]]) as unknown as { ratings: number[]; win: Points; draw: Points; loss: Points };
    state.ranked!.lose = [row.loss.points, 0 - row.win.points];
    logger.info("sproto duel " + matchId + " ranked ratings=" + row.ratings.join(","));
    var first: { [key: string]: unknown } = { rated: true, rating: row.ratings[0], win: row.win.points, draw: row.draw.points, lose: row.loss.points };
    var second: { [key: string]: unknown } = { rated: true, rating: row.ratings[1], win: 0 - row.loss.points, draw: 0 - row.draw.points, lose: 0 - row.win.points };
    if (row.win.cut) first.limit = row.win.cut;
    if (row.loss.cut) second.limit = row.loss.cut;
    return [first, second];
  }

  /** Is the duel's row written here, with the rating, and not with the other duels' after OUTCOME? */
  export function rated(state: SprotoDuel.DuelState): boolean {
    return !!state.ranked && !state.ranked.unrated;
  }

  /** A ranked duel is over: writes the rating, and answers what each player is told in OUTCOME. Never throws. */
  export function settle(nk: nkruntime.Nakama, logger: nkruntime.Logger, matchId: string, tick: number, state: SprotoDuel.DuelState, tickRate: number, winnerSeat: number | null, reason: string): Rating[] {
    if (state.ranked!.unrated) return both({ state: "unchanged", reason: state.ranked!.unrated });
    if (FighterRecords.RESULTS.indexOf(reason) < 0) return both({ state: "unchanged", reason: "no_result" });
    state.ranked!.owed = { winnerSeat: winnerSeat, reason: reason, next: tick + tickRate, last: tick + RETRY_S * tickRate };
    return write(nk, logger, matchId, state) || both({ state: "later" });
  }

  /**
   * Writes the duel and both ratings, or answers null when the database did not take them. The first call for a
   * match id counts, so it can be repeated after any error. A lock that is not free is given up after a second.
   */
  function write(nk: nkruntime.Nakama, logger: nkruntime.Logger, matchId: string, state: SprotoDuel.DuelState): Rating[] | null {
    var owed = state.ranked!.owed!;
    var a = state.players[0], b = state.players[1];
    try {
      var row = HubRpc.queryJson(nk,
        "SELECT game.fighter_ranked_record($1::text, $2::uuid, $3::uuid, $4::uuid, $5::text, $6::text, $7::text, $8::integer, $9::integer, $10::integer)::text AS result",
        [matchId, a, b, owed.winnerSeat === null ? null : state.players[owed.winnerSeat], owed.reason, state.hello[a].fighter, state.hello[b].fighter, state.simFrame, LIST_DUELS, LIST_OPPONENTS],
      ) as unknown as { points: number; cut: string | null; ratings: number[]; duels: number[] };
      state.ranked!.owed = null;
      return [0, 1].map(function (seat) {
        var rating: Rating = { state: "changed", change: seat ? 0 - row.points : row.points, rating: row.ratings[seat], duels: row.duels[seat] };
        if (row.cut) rating.limit = row.cut;
        return rating;
      });
    } catch (e) {
      logger.warn("sproto duel " + matchId + " rating not written yet: " + String(e));
      return null;
    }
  }

  /**
   * The server stops in `graceS` seconds, and the match may go on until then. A try waits for a lock for up to a
   * second, so only half of that time counts, less a few seconds to tell the players. The next try is now.
   */
  export function stopping(state: SprotoDuel.DuelState, tick: number, tickRate: number, graceS: number): void {
    var owed = state.ranked!.owed!;
    owed.next = tick;
    owed.last = Math.min(owed.last, tick + Math.max(0, Math.floor(graceS / 2) - 3) * tickRate);
  }

  /**
   * The duel is over and its rating is still owed: tries again once a second. Answers what the players are told
   * now, or null while it goes on. Never throws.
   */
  export function again(nk: nkruntime.Nakama, logger: nkruntime.Logger, matchId: string, tick: number, state: SprotoDuel.DuelState, tickRate: number): Rating[] | null {
    var owed = state.ranked!.owed!;
    if (tick < owed.next) return null;
    var last = tick >= owed.last;
    owed.next = Math.min(tick + tickRate, Math.max(tick, owed.last));
    var written = write(nk, logger, matchId, state);
    if (written || !last) return written;
    state.ranked!.owed = null;
    logger.error("sproto duel " + matchId + " rating given up, players=" + state.players.join(","));
    return both({ state: "unchanged", reason: "not_saved" });
  }

  /** The cancels of a running fight that name a seat: whose page reported it, or whose stream stopped first. */
  var NAMES_SEAT = ["desync", "input_mismatch", "stalled"];

  /** A ranked duel is cancelled: no rating changes. Some of these are logged. Never throws. */
  export function cancelled(nk: nkruntime.Nakama, logger: nkruntime.Logger, matchId: string, state: SprotoDuel.DuelState, reason: string, seat: number | null): Rating {
    try {
      if (state.startedTick < 0) noteNoStart(logger, matchId, state, reason);
      if (reason === "stalled") logger.info("sproto duel " + matchId + " ranked stalled frames=" + SprotoDuel.heldFrames(state, 0) + "," + SprotoDuel.heldFrames(state, 1));
      if (rated(state) && seat !== null && NAMES_SEAT.indexOf(reason) >= 0 && behind(state, seat)) noteBehind(nk, logger, matchId, state, reason, seat);
    } catch (e) {
      logger.warn("sproto duel " + matchId + " ranked note failed " + String(e));
    }
    return { state: "unchanged", reason: state.ranked!.unrated || "no_result" };
  }

  /** Who was there and who was ready, for a duel that did not start. */
  function noteNoStart(logger: nkruntime.Logger, matchId: string, state: SprotoDuel.DuelState, reason: string): void {
    var seats = state.players.map(function (userId) { return userId + ":" + (state.hello[userId] ? "ready" : state.present[userId] ? "here" : "away"); });
    logger.info("sproto duel " + matchId + " ranked not started reason=" + reason + " " + seats.join(" "));
  }

  /** Had this seat lost the fight, or less health in the hub's simulation? */
  function behind(state: SprotoDuel.DuelState, seat: number): boolean {
    if (state.verdict) return state.verdict.seat === 1 - seat;
    if (!state.game) return false;
    var fighters = (JSON.parse(state.game) as { fighters: { hp: number }[] }).fighters;
    return Number(fighters[seat].hp) < Number(fighters[1 - seat].hp);
  }

  /**
   * The cancel names a player who was behind. This version only logs it: how many different opponents that was
   * today (UTC), and the points a later rule would take from the second one on.
   */
  function noteBehind(nk: nkruntime.Nakama, logger: nkruntime.Logger, matchId: string, state: SprotoDuel.DuelState, reason: string, seat: number): void {
    var userId = state.players[seat], opponent = state.players[1 - seat];
    var key = "fighter:ranked:behind:" + userId + ":" + new Date(Date.now()).toISOString().slice(0, 10);
    var seen = nk.localcacheGet(key);
    var opponents = typeof seen === "string" && seen ? seen.split(",") : [];
    if (opponents.indexOf(opponent) < 0) opponents.push(opponent);
    nk.localcachePut(key, opponents.join(","), 25 * 60 * 60);
    logger.info("sproto duel " + matchId + " ranked noted " + userId + " reason=" + reason + " opponents_today=" + opponents.length
      + " points=" + (opponents.length > 1 ? state.ranked!.lose[seat] : 0) + " (only logged)");
  }

  /** After the account is deleted (HubIdentity.erase). The board row goes with the other boards; duels stay. */
  export function erase(nk: nkruntime.Nakama, userId: string): void {
    nk.sqlExec("DELETE FROM game.fighter_rating WHERE user_id = $1::uuid", [userId]);
  }
}

// The two matchmaker hooks, in front of what is there. The queue is no registered game, so the scope check
// lets no page add a ticket to it, and its pairs are told apart here.
var fighterPrevMatched: typeof HubRt.onMatched = HubRt.onMatched;
(HubRt as { onMatched: typeof HubRt.onMatched }).onMatched = function (ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, matches: nkruntime.MatchmakerResult[]): string | void {
  var ranked = matches && matches.length && matches[0].properties && matches[0].properties["game"] === FighterRanked.QUEUE;
  return ranked ? FighterRanked.onMatched(ctx, logger, nk, matches) : fighterPrevMatched(ctx, logger, nk, matches);
};

var fighterPrevMatchmakerAdd: typeof HubRt.beforeMatchmakerAdd = HubRt.beforeMatchmakerAdd;
(HubRt as { beforeMatchmakerAdd: typeof HubRt.beforeMatchmakerAdd }).beforeMatchmakerAdd = function (ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, envelope: nkruntime.Envelope): nkruntime.Envelope {
  var out = fighterPrevMatchmakerAdd(ctx, logger, nk, envelope);
  FighterRanked.noteAdd(ctx, logger, nk, out);
  return out;
};

function rpcFighterRankedCheck(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return HubRpc.guard(FighterRanked.rpcCheck, ctx, logger, nk, payload);
}

HubSchema.register({
  id: "0096_fighter_ranked",
  statements: [
    "SET LOCAL lock_timeout = '10s'",
    `INSERT INTO game.server_flags (key, state) VALUES ('fighter_ranked', 'off') ON CONFLICT (key) DO NOTHING`,
    `INSERT INTO game.board_ref (id) VALUES ('fighter_rating') ON CONFLICT (id) DO NOTHING`,
    `INSERT INTO game.maint_sweep (name, ran_at) VALUES ('fighter_ranked', now()) ON CONFLICT (name) DO NOTHING`,
    // A player without a row has the rating everybody starts with.
    `CREATE TABLE IF NOT EXISTS game.fighter_rating (
      user_id uuid PRIMARY KEY,
      rating integer NOT NULL,
      duels integer NOT NULL,     -- rated ones
      opponents integer NOT NULL, -- different ones in them
      CONSTRAINT fighter_rating_floor CHECK (rating >= 0)
    )`,
    // What player_a gained and player_b lost. Null: the duel is not rated.
    "ALTER TABLE game.fighter_duel ADD COLUMN IF NOT EXISTS points integer",
    "ALTER TABLE game.fighter_duel DROP CONSTRAINT IF EXISTS fighter_duel_mode",
    "ALTER TABLE game.fighter_duel ADD CONSTRAINT fighter_duel_mode CHECK (mode IN ('quick', 'room', 'wager', 'ranked'))",
    // The rated duels of two players, whoever had which seat.
    "CREATE INDEX IF NOT EXISTS fighter_duel_rated ON game.fighter_duel (LEAST(player_a, player_b), GREATEST(player_a, player_b)) WHERE points IS NOT NULL",
    `CREATE OR REPLACE FUNCTION game.fighter_rating_of(p_user uuid)
     RETURNS integer LANGUAGE sql STABLE AS $fn$
       SELECT COALESCE((SELECT rating FROM game.fighter_rating WHERE user_id = p_user), 1000)
     $fn$`,
    // Elo with K 32 in whole points: what p_a gains from p_b (below 0: loses to them) with 1 for a win, 0.5
    // for a draw and 0 for a defeat. One player never holds more than 60 points of another, and nobody falls
    // below 0. `cut` says which of the two made the number smaller.
    `CREATE OR REPLACE FUNCTION game.fighter_ranked_points(p_a uuid, p_b uuid, p_score numeric, OUT points integer, OUT cut text)
     LANGUAGE plpgsql STABLE AS $fn$
     DECLARE
       v_a integer := game.fighter_rating_of(p_a);
       v_b integer := game.fighter_rating_of(p_b);
       v_held integer;
       v_full integer;
     BEGIN
       SELECT COALESCE(sum(CASE WHEN d.player_a = p_a THEN d.points ELSE -d.points END), 0) INTO v_held
       FROM game.fighter_duel d
       WHERE d.points IS NOT NULL AND LEAST(d.player_a, d.player_b) = LEAST(p_a, p_b) AND GREATEST(d.player_a, d.player_b) = GREATEST(p_a, p_b);
       v_full := round((32 * (p_score - 1 / (1 + power(10::float8, (v_b - v_a) / 400.0::float8))))::numeric);
       points := GREATEST(LEAST(v_full, 60 - v_held, v_b), -60 - v_held, -v_a);
       cut := CASE WHEN points = v_full THEN NULL WHEN points IN (60 - v_held, -60 - v_held) THEN 'opponent' ELSE 'zero' END;
     END;
     $fn$`,
    // A rated duel with a result: its row, both ratings and the list, in one transaction. The first call for a
    // match id counts; a repeat answers what that one did. Every lock is waited for one second at most,
    // because the two players wait for the answer.
    `CREATE OR REPLACE FUNCTION game.fighter_ranked_record(
       p_match_id text, p_a uuid, p_b uuid, p_winner uuid, p_reason text, p_fighter_a text, p_fighter_b text, p_frames integer,
       p_list_duels integer, p_list_opponents integer
     ) RETURNS jsonb LANGUAGE plpgsql SET lock_timeout = '1s' AS $fn$
     DECLARE
       v_points integer;
       v_cut text;
       v_new integer;
     BEGIN
       PERFORM pg_advisory_xact_lock(hashtextextended('fighter_rating:' || LEAST(p_a, p_b)::text, 0));
       PERFORM pg_advisory_xact_lock(hashtextextended('fighter_rating:' || GREATEST(p_a, p_b)::text, 0));
       SELECT points INTO v_points FROM game.fighter_duel WHERE match_id = p_match_id;
       IF NOT FOUND THEN
         SELECT p.points, p.cut INTO v_points, v_cut
         FROM game.fighter_ranked_points(p_a, p_b, CASE WHEN p_winner IS NULL THEN 0.5 WHEN p_winner = p_a THEN 1 ELSE 0 END) p;
         v_new := CASE WHEN EXISTS (
           SELECT 1 FROM game.fighter_duel d
           WHERE d.points IS NOT NULL AND LEAST(d.player_a, d.player_b) = LEAST(p_a, p_b) AND GREATEST(d.player_a, d.player_b) = GREATEST(p_a, p_b)
         ) THEN 0 ELSE 1 END;
         PERFORM game.fighter_duel_record(p_match_id, p_a, p_b, p_winner, p_reason, 'ranked', p_fighter_a, p_fighter_b, p_frames);
         UPDATE game.fighter_duel SET points = v_points WHERE match_id = p_match_id;
         INSERT INTO game.fighter_rating AS r (user_id, rating, duels, opponents)
         VALUES (p_a, game.fighter_rating_of(p_a) + v_points, 1, 1), (p_b, game.fighter_rating_of(p_b) - v_points, 1, 1)
         ON CONFLICT (user_id) DO UPDATE SET rating = EXCLUDED.rating, duels = r.duels + 1, opponents = r.opponents + v_new;
         INSERT INTO game.ranked_score (user_id, board_id, variant, value, meta, session_id, updated_at)
         SELECT r.user_id, 'fighter_rating', '', r.rating, '{}'::jsonb, NULL, now() FROM game.fighter_rating r
         WHERE r.user_id IN (p_a, p_b) AND r.duels >= p_list_duels AND r.opponents >= p_list_opponents
         ON CONFLICT (user_id, board_id, variant) DO UPDATE SET value = EXCLUDED.value, updated_at = now();
       END IF;
       RETURN jsonb_build_object('points', v_points, 'cut', v_cut,
         'ratings', jsonb_build_array(game.fighter_rating_of(p_a), game.fighter_rating_of(p_b)),
         'duels', jsonb_build_array(
           (SELECT duels FROM game.fighter_rating WHERE user_id = p_a),
           (SELECT duels FROM game.fighter_rating WHERE user_id = p_b)));
     END;
     $fn$`,
    // 0093's function (0091's, the loadout, and friends and parties) with one line more. A server that is rolled back
    // to an older release deletes an account with this function only. A test compares them: a change in an earlier one
    // has to come here too. The rating goes before the list, the order in which a duel writes them.
    `CREATE OR REPLACE FUNCTION game.account_erase_run(p_user uuid)
RETURNS boolean LANGUAGE plpgsql AS $fn$
BEGIN
  IF EXISTS (SELECT 1 FROM users WHERE id = p_user) THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('portal:' || p_user::text, 0));
  PERFORM game.social_erase(p_user);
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
  DELETE FROM game.loadout WHERE user_id = p_user;
  DELETE FROM game.item_owned WHERE user_id = p_user;
  DELETE FROM game.item_owned_pending WHERE user_id = p_user;
  DELETE FROM game.relic_claim_pending WHERE user_id = p_user;
  DELETE FROM game.score_best WHERE user_id = p_user;
  DELETE FROM game.fighter_rating WHERE user_id = p_user;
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
