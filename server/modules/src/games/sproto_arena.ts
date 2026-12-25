// Sproto Duel online 1v1 (game id "sproto"; see docs/games/sproto-arena.md).
//
// The duel's simulation needs Rapier WASM and three.js, which goja cannot run, so
// one client (the host, picked at random) runs the fight and this match relays and
// referees: guest INPUT goes only to the host, host SNAPSHOTs only to the guest,
// the host reports each ROUND, and both clients report a RESULT. It does not mint
// Tickets (migration 0031). A verified win, or a forfeit after at least one finished
// round and MIN_PLAY_S, writes a game.sproto_pvp_result row, and only a row inside the
// pair and daily caps posts to sproto_wins. Nothing else is recorded. A modified host
// can still lie (the OP.LOG upload is not replayed here); the random host pick and
// those caps bound what it can put on the board. Opcodes match src/net/protocol.ts
// in the sproto-duel repo.
//
// With the flag check_duel on, the match also keeps a record (sproto_arena_record.ts) and hands it to the check
// (docs/contracts/result-checks.md) when the pages agree or a result is disputed. A replay that confirms a winner
// gives the title, and the board win of a disputed duel (`confirmed` below).
//
// Two friends of a party get a room of their own (`partyRoom` below, docs/contracts/social-travel.md §7.4): a match
// with the parameter `joinS`. Without it `state.party` is null, and nothing here is different.

namespace SprotoArena {
  export var GAME_ID = "sproto";
  export var MATCH_NAME = "sproto_arena";
  export var KIND = "sproto_arena";
  /** Must equal NET_VERSION in sproto-duel src/net/protocol.ts. */
  export var NET_VERSION = "2";

  export var OP_HELLO = 1;     // c->s {v, staff, sim?}
  export var OP_START = 2;     // s->c {seat, hostSeat, names, staffs, rules, seed, record?}
  export var OP_SIGNAL = 3;    // c->s->peer (WebRTC, reserved)
  export var OP_INPUT = 10;    // guest->s->host, relayed unparsed
  export var OP_SNAPSHOT = 11; // host->s->guest, relayed unparsed
  export var OP_ROUND = 12;    // host->s {round, winnerSeat, reason, wins}
  export var OP_RESULT = 13;   // c->s {winnerSeat, wins, rounds}
  export var OP_OUTCOME = 14;  // s->c {status, winnerSeat, reason, paid, balances, checking?}
  export var OP_CANCEL = 15;   // s->c {reason, seat?}
  export var OP_PEER = 16;     // s->c {seat, present, graceS}
  export var OP_PING = 17;     // c->s->c {c} -> {c, s}
  export var OP_FORFEIT = 18;  // c->s {}
  export var OP_ACCEPT = 19;   // c->s {v, staff?} during the accept window (v optional after HELLO)
  export var OP_DECLINE = 20;  // c->s {} declines the accept window
  export var OP_FOUND = 21;    // s->c {acceptS, seat, accepted, names}
  export var OP_ACCEPT_END = 22; // s->c {status, bySeat, next}
  export var OP_REMATCH = 23;  // c->s {yes}
  export var OP_REMATCH_STATE = 24; // s->c {phase, waitS, seat?, matchId?, reason?, next?}
  export var OP_PIECE = 26;    // host->s {n, i, g, h}, once a second in a recorded match (25 is the page's LOG)

  /** Both seats must ACCEPT within this many seconds of the matchmaker pair. */
  export var ACCEPT_S = 10;
  /** Rematch offer, and the other seat's answer, each get this many seconds. */
  export var REMATCH_S = 15;

  export var TICK_RATE = 30;
  export var JOIN_TIMEOUT_S = 30;
  /** A private room with nobody else in it closes after this. */
  export var ROOM_TIMEOUT_S = 300;
  export var RECONNECT_S = 10;
  /** How long an accepted private-room join attempt holds the second seat without joining. */
  export var JOIN_HOLD_S = 15;
  export var STALL_S = 10;
  /** Above the longest legal match: D-W-D-L-D-D, six rounds of about 85.6 s (514 s). */
  export var MAX_PLAY_S = 10 * 60;
  export var MIN_PLAY_S = 15;
  export var LINGER_S = 2;
  /** One RESULT in and the other player gone: decide after this. Both present: disputed after 3x. */
  export var RESULT_WAIT_S = 5;
  /**
   * A round takes at least this long (the intro alone is 2.4 s). Round n can't be reported sooner
   * than n * MIN_ROUND_S after START: counted from START, not from the last ROUND, because queued
   * ROUNDs flushed after a re-join arrive together.
   */
  export var MIN_ROUND_S = 2;
  export var MAX_MSGS_PER_TICK = 4;
  export var MAX_INPUT_BYTES = 2048;
  export var MAX_SNAPSHOT_BYTES = 8192;
  export var ROUNDS_TO_WIN = 2;

  /** Online wins mint no Tickets. Migration 0031 also sets srv_pvp_win max_amount to 0. */
  export var PVP_WIN_TICKETS = 0;
  export var PVP_REASON = "srv_pvp_win";
  /** Paid wins per unordered pair of players per UTC day, and per winner per day. */
  export var PVP_PAIR_DAILY = 5;
  export var PVP_DAILY_PAID_WINS = 10;
  export var WINS_BOARD = "sproto_wins";

  /** Sproto Duel's staffs (src/sim-core/staffs.ts). Relic ownership comes through game.owned_item_ids. */
  export var STAFFS = ["duel_staff_sproto", "duel_staff_momentum", "duel_staff_moonward", "duel_staff_nobu", "duel_staff_fighters_might", "duel_staff_alien_ray", "duel_staff_shooter", "duel_staff_fighter"];
  export var ROOM_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

  export interface RoundRec { round: number; winnerSeat: number | null; reason: string; wins: number[]; tick: number }
  export interface ResultRec { winnerSeat: number | null; wins: number[]; rounds: number }
  export interface Outcome {
    status: string;
    winnerSeat: number | null;
    reason: string;
    paid: { [userId: string]: number };
    balances: { [userId: string]: number };
    /** Only on a disputed match that is stored for the check, when a confirmed win will count. */
    checking?: boolean;
  }

  export interface State extends EarlyMessages.Waiting {
    players: string[];
    names: { [userId: string]: string };
    sids: { [userId: string]: string };
    /** Session var ranked captured at join. Online wins mint no Tickets for any marker, so nothing reads it today. */
    ranked: { [userId: string]: string };
    staffs: { [userId: string]: string };
    /** Staff ids each player owns, read once per match (ownedStaffs). Plain JSON. */
    ownedStaffs: { [userId: string]: string[] };
    hostSeat: number;
    isPrivate: boolean;
    code: string;
    v: string;
    /** joining (private / rematch) | accept (quick match) | playing | done */
    phase: string;
    /** Quick-match pairs wait for ACCEPT. Private rooms and rematches skip it. */
    skipAccept: boolean;
    /** Matchmaker idempotency token. Empty for private rooms and rematches. */
    mmToken: string;
    accepted: { [userId: string]: boolean };
    /** Set when the accept window ends the match: declined | accept_timeout. */
    endReason: string;
    rematchOpen: boolean;
    /** Seat that offered a rematch, or -1. */
    rematchOffer: number;
    rematchSince: number;
    rematchClosed: number;
    rematchMatchId: string;
    present: { [userId: string]: nkruntime.Presence | null };
    leftTick: { [userId: string]: number };
    hello: { [userId: string]: boolean };
    /**
     * Private-room seats taken by an accepted join attempt that has not become a join yet, by tick.
     * Optional: states from before it have none.
     */
    pendingJoin?: { [userId: string]: number };
    createdTick: number;
    /**
     * When a private room's second seat was last taken. The join timeout counts from here, not from
     * the room's creation. Optional: states from before it, and queue pairs, count from createdTick.
     */
    pairedTick?: number;
    startedTick: number;
    lastInputTick: number;
    lastSnapTick: number;
    rounds: RoundRec[];
    implausible: boolean;
    results: { [seat: string]: ResultRec };
    firstResultTick: number;
    outcome: Outcome | null;
    doneTick: number;
    seed: number;
    /** The room of a party. Null in every other match. */
    party: PartyRoom | null;
  }

  /** What a party's room knows more, until the duel starts. */
  export interface PartyRoom {
    /** Ticks the two have to be there, and then to be ready. */
    joinTicks: number;
    /** Tick from which joinTicks count: the room's first, then the one at which the second of them was there for the first time. */
    since: number;
    /** Who has been here. */
    came: { [userId: string]: boolean };
    /** Who was dropped while in the room: it ends when one of them leaves. */
    dropped: { [userId: string]: boolean };
  }

  function isObj(x: unknown): x is { [k: string]: unknown } {
    return typeof x === "object" && x !== null && Object.prototype.toString.call(x) !== "[object Array]";
  }

  function isPair(x: unknown): x is number[] {
    if (Object.prototype.toString.call(x) !== "[object Array]") return false;
    var a = x as unknown[];
    return a.length === 2 && typeof a[0] === "number" && typeof a[1] === "number" && a[0] >= 0 && a[1] >= 0 && a[0] <= 9 && a[1] <= 9 && Math.floor(a[0]) === a[0] && Math.floor(a[1]) === a[1];
  }

  function seatOrNull(x: unknown): number | null | undefined {
    if (x === null) return null;
    if (x === 0 || x === 1) return x;
    return undefined;
  }

  function text(nk: nkruntime.Nakama, data: string | ArrayBuffer): string {
    return typeof data === "string" ? data : nk.binaryToString(data);
  }

  function parse(raw: string): unknown {
    try {
      return JSON.parse(raw);
    } catch (e) {
      return null;
    }
  }

  export function label(state: State): string {
    var open = state.phase === "joining" && state.players.length < 2;
    return JSON.stringify({ game: GAME_ID, kind: KIND, v: state.v, open: open, code: state.isPrivate ? state.code : "" });
  }

  export function normalizeStaff(s: unknown): string {
    var id = String(s === undefined || s === null ? "" : s);
    return STAFFS.indexOf(id) >= 0 ? id : STAFFS[0];
  }

  var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  // game.owned_item_ids is the hub's ownership union (starter, relic-derived, item_owned,
  // minus held grants). Keep the legacy online Nobu Staff entitlement for the Breakwater Coin.
  var OWNED_STAFF_SQL = "SELECT jsonb_build_object("
    + "'owned', COALESCE(to_json(game.owned_item_ids($1::uuid)), '[]'::json),"
    + " 'coin', EXISTS (SELECT 1 FROM game.relic_claim c WHERE c.user_id = $1::uuid AND c.relic_id = 'breakwater_coin')"
    + ")::text AS result";

  /** Staff ids this player owns. The starter always; a read error or bad id gives the starter only. */
  export function readOwnedStaffs(nk: nkruntime.Nakama, logger: nkruntime.Logger, userId: string): string[] {
    var out = [STAFFS[0]];
    if (!userId || !UUID_RE.test(userId)) return out;
    try {
      var rows = nk.sqlQuery(OWNED_STAFF_SQL, [userId]);
      var raw = rows && rows.length ? rows[0].result : null;
      var body = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (!isObj(body)) return out;
      var owned = body["owned"];
      var list = Object.prototype.toString.call(owned) === "[object Array]" ? owned as unknown[] : [];
      for (var i = 0; i < list.length; i++) {
        var id = String(list[i]);
        if (STAFFS.indexOf(id) >= 0 && out.indexOf(id) < 0) out.push(id);
      }
      if (body["coin"] === true && out.indexOf("duel_staff_nobu") < 0) out.push("duel_staff_nobu");
    } catch (e) {
      logger.warn("sproto_arena staff ownership read failed " + String(e));
      return [STAFFS[0]];
    }
    return out;
  }

  /** The staff a player asked for if it is listed and owned, otherwise the starter. Ownership is read once per match. */
  export function acceptStaff(nk: nkruntime.Nakama, logger: nkruntime.Logger, state: State, userId: string, requested: unknown): string {
    var id = normalizeStaff(requested);
    if (id === STAFFS[0]) return id;
    if (!state.ownedStaffs) state.ownedStaffs = {};
    if (!state.ownedStaffs[userId]) state.ownedStaffs[userId] = readOwnedStaffs(nk, logger, userId);
    if (state.ownedStaffs[userId].indexOf(id) >= 0) return id;
    logger.info("sproto_arena staff " + id + " not owned by " + userId + ", using " + STAFFS[0]);
    return STAFFS[0];
  }

  export function roomCode(random?: () => number): string {
    var rnd = random || Math.random;
    var out = "";
    for (var i = 0; i < 6; i++) out += ROOM_ALPHABET.charAt(Math.floor(rnd() * ROOM_ALPHABET.length) % ROOM_ALPHABET.length);
    return out;
  }

  export function normalizeRoomCode(input: unknown): string | null {
    var code = String(input === undefined || input === null ? "" : input).toUpperCase().replace(/[\s-]/g, "");
    if (code.length !== 6) return null;
    for (var i = 0; i < code.length; i++) if (ROOM_ALPHABET.indexOf(code.charAt(i)) < 0) return null;
    return code;
  }

  function presenceList(state: State, seat: number): nkruntime.Presence[] {
    var uid = state.players[seat];
    var p = uid ? state.present[uid] : null;
    return p ? [p] : [];
  }

  function sendTo(d: nkruntime.MatchDispatcher, state: State, seat: number, op: number, body: unknown, sender?: nkruntime.Presence | null): void {
    var to = presenceList(state, seat);
    if (!to.length) return;
    d.broadcastMessage(op, typeof body === "string" ? body : JSON.stringify(body), to, sender || null, true);
  }

  function broadcast(d: nkruntime.MatchDispatcher, state: State, op: number, body: unknown): void {
    var to: nkruntime.Presence[] = [];
    for (var i = 0; i < state.players.length; i++) {
      var p = state.present[state.players[i]];
      if (p) to.push(p);
    }
    if (to.length) d.broadcastMessage(op, JSON.stringify(body), to, null, true);
  }

  function sendStart(ctx: nkruntime.Context, d: nkruntime.MatchDispatcher, state: State, seat: number): void {
    var names: string[] = [], staffs: string[] = [];
    for (var i = 0; i < 2; i++) {
      var uid = state.players[i];
      names.push(state.names[uid] || "Player " + (i + 1));
      staffs.push(state.staffs[uid] || STAFFS[0]);
    }
    var start: { [key: string]: unknown } = { seat: seat, hostSeat: state.hostSeat, names: names, staffs: staffs, rules: "online1", seed: state.seed };
    // Without it the host's page sends no pieces: an older hub would count them among the four messages of a tick.
    if (SprotoRecord.of(ctx.matchId || "")) start["record"] = true;
    sendTo(d, state, seat, OP_START, start);
  }

  function elapsedS(state: State, tick: number): number {
    return state.startedTick < 0 ? 0 : (tick - state.startedTick) / TICK_RATE;
  }

  /**
   * Record the result row (the match id makes a repeat a no-op) and, when that row is
   * inside the pair and daily caps, count the win on sproto_wins. Every ranked marker
   * goes through the caps: online wins mint no Tickets for any marker (there is no
   * HubEconomy.earn here, and migration 0031 sets srv_pvp_win max_amount to 0), so the
   * row's `paid` column now means "counted on the board". A missing row (SQL error)
   * posts nothing, and a repeat posts the same win again, which the board counts once.
   */
  export function payout(nk: nkruntime.Nakama, logger: nkruntime.Logger, matchId: string, players: string[], winnerSeat: number, status: string): void {
    var winner = players[winnerSeat], loser = players[1 - winnerSeat];
    if (!winner || !loser) return;
    var counted = false;
    try {
      nk.sqlExec(resultRowSql(matchId, winner, loser, status), []);
      counted = resultRow(nk, matchId) === true;
    } catch (e) {
      logger.error("sproto_arena result row failed " + matchId + ": " + String(e));
    }
    if (!counted) {
      logger.info("sproto_arena " + matchId + " win not counted (cap reached or no result row)");
      return;
    }
    try {
      HubBoards.recordWin(nk, winner, WINS_BOARD, matchId);
    } catch (e) {
      logger.warn("sproto_arena recordWin " + matchId + ": " + String(e));
    }
  }

  /**
   * Writes the row. A duel can end while the check settles another one of the same player, so both players are locked,
   * always in the same order. The locks are statements of their own: the counts then start after the payout that held
   * the lock, and see its row.
   *
   * A DO block, because nk has no transactions. It takes no parameters, so the values stand in its text: they are the
   * hub's own, and anything that does not look like one is refused.
   */
  function resultRowSql(matchId: string, winner: string, loser: string, status: string): string {
    if (!UUID_RE.test(winner) || !UUID_RE.test(loser) || !/^[\w.-]{1,128}$/.test(matchId) || !/^[a-z]+$/.test(status)) throw new Error("bad result row");
    var both = [winner, loser].sort();
    return "DO $pay$ BEGIN " +
      "PERFORM pg_advisory_xact_lock(hashtextextended('sproto_pvp:" + both[0] + "', 0)); " +
      "PERFORM pg_advisory_xact_lock(hashtextextended('sproto_pvp:" + both[1] + "', 0)); " +
      "INSERT INTO game.sproto_pvp_result (match_id, winner, loser, day, status, paid) " +
      "SELECT '" + matchId + "', w, l, today, '" + status + "', " +
      "(SELECT count(*) FROM game.sproto_pvp_result r WHERE r.day = today AND r.paid " +
      "AND LEAST(r.winner, r.loser) = LEAST(w, l) AND GREATEST(r.winner, r.loser) = GREATEST(w, l)) < " + PVP_PAIR_DAILY + " AND " +
      "(SELECT count(*) FROM game.sproto_pvp_result r WHERE r.day = today AND r.paid AND r.winner = w) < " + PVP_DAILY_PAID_WINS + " " +
      "FROM (SELECT '" + winner + "'::uuid AS w, '" + loser + "'::uuid AS l, (now() AT TIME ZONE 'utc')::date AS today) duel " +
      "ON CONFLICT (match_id) DO NOTHING; END $pay$";
  }

  /** Whether the match's row counts on the board. Null: it has no row. */
  function resultRow(nk: nkruntime.Nakama, matchId: string): boolean | null {
    var rows = nk.sqlQuery("SELECT paid FROM game.sproto_pvp_result WHERE match_id = $1", [matchId]);
    return rows && rows.length ? rows[0].paid === true : null;
  }

  function finish(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, d: nkruntime.MatchDispatcher, tick: number, state: State, status: string, winnerSeat: number | null, reason: string): void {
    if (state.phase === "done") return;
    var recorder = SprotoRecord.end(ctx.matchId || "");
    var out: Outcome = { status: status, winnerSeat: winnerSeat, reason: reason, paid: {}, balances: {} };
    // Recorded at all: a verified result, or a forfeit after a finished round and MIN_PLAY_S. An
    // earlier forfeit (a quit or leave in the first seconds) posts nothing, not even sproto_wins.
    var pays = status === "verified" || (status === "forfeit" && elapsedS(state, tick) >= MIN_PLAY_S && state.rounds.length >= 1);
    if (winnerSeat !== null && pays) payout(nk, logger, ctx.matchId || "", state.players, winnerSeat, status);
    // Stored before the pages hear of the outcome, because it tells them. Any other record waits until they know.
    if (status === "disputed" && storeRecord(ctx, logger, nk, state, recorder, out) && willCount(nk, logger, state, out)) out.checking = true;
    state.outcome = out;
    state.phase = "done";
    state.doneTick = tick;
    broadcast(d, state, OP_OUTCOME, out);
    d.matchLabelUpdate(label(state));
    // A shutdown is not a rematch. Any other finish with both sockets still here
    // opens the offer. Guests go through the same result row and caps as everyone else.
    if (status !== "server_shutdown" && bothHere(state)) openRematch(d, tick, state);
    else releasePlayers(nk, state, ctx.matchId || "");
    logger.info("sproto_arena " + (ctx.matchId || "") + " " + status + " " + reason + " winner " + String(winnerSeat));
    if (status === "verified" || status === "draw") storeRecord(ctx, logger, nk, state, recorder, out);
  }

  // ---------------------------------------------------------------- the check of a finished match

  /**
   * By seat: may this seat get something from the check? Of an agreed match the winner. A disputed one is paid to the
   * winner that the replay shows, but not to the host when the guest's RESULT names itself or a draw: such a match is
   * only counted (docs/games/sproto-arena.md).
   */
  function canEarn(state: State, out: Outcome): boolean[] {
    if (out.status !== "disputed") return [out.winnerSeat === 0, out.winnerSeat === 1];
    var guest = state.results[String(1 - state.hostSeat)];
    var earns = [true, true];
    earns[state.hostSeat] = !guest || guest.winnerSeat === state.hostSeat;
    return earns;
  }

  /** Hands the match to the check worker's queue. False, and nothing else, when it was not recorded or the queue refuses it. */
  function storeRecord(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, state: State, recorder: SprotoRecord.Recorder | null, out: Outcome): boolean {
    if (!recorder) return false;
    try {
      var results: (ResultRec | null)[] = [];
      for (var seat = 0; seat < 2; seat++) {
        var r = state.results[String(seat)];
        results.push(r ? { winnerSeat: r.winnerSeat, wins: [r.wins[0], r.wins[1]], rounds: r.rounds } : null);
      }
      // The check compares the replay with the host's RESULT. That is for a match in which the pages agree: in a disputed
      // one only the replay decides, so its record goes without the RESULTs, and `said` keeps them.
      var record = SprotoRecord.finish(recorder, out.status === "disputed" ? [null, null] : results);
      if (!record) {
        logger.info("sproto_arena " + (ctx.matchId || "") + " has no record: " + (recorder.lost ? "too long" : "no pieces from the host " + state.players[state.hostSeat]));
        return false;
      }
      return HubChecks.add(nk, logger, {
        game: GAME_ID, matchId: ctx.matchId || "", sim: recorder.head.sim, players: [state.players[0], state.players[1]], title: canEarn(state, out),
        said: { status: out.status, reason: out.reason, winnerSeat: out.winnerSeat, hostSeat: state.hostSeat, results: results },
        record: record,
      });
    } catch (e) {
      logger.warn("sproto_arena " + (ctx.matchId || "") + " record failed: " + String(e));
      return false;
    }
  }

  /** Whoever the replay may name: is the win paid then? */
  function willCount(nk: nkruntime.Nakama, logger: nkruntime.Logger, state: State, out: Outcome): boolean {
    var earns = canEarn(state, out);
    for (var seat = 0; seat < 2; seat++) if (earns[seat] && !Flags.on(nk, HubChecks.PAYS_FLAG, state.players[seat], logger)) return false;
    return true;
  }

  /** The text-only item for a confirmed win (server/data/items.json), and the event that gives it. */
  export var TITLE = { itemId: "duel_spellbreaker_title", eventId: "srv.sproto.duel_won" };

  interface Confirmed { matchId: string; disputed: boolean; players: (string | null)[]; winnerSeat: number }

  // The queue hands over the winner and the key, and the key ends with the first 16 digits of the match id's hash.
  var CONFIRMED_SQL =
    "SELECT json_build_object('matchId', c.match_id, 'disputed', c.said->>'status' = 'disputed', " +
    "'players', json_build_array(c.player_a, c.player_b), 'winnerSeat', c.winner_seat)::text AS result " +
    "FROM game.result_check c WHERE c.game_id = $1 AND c.state = 'settling' AND $2::uuid IN (c.player_a, c.player_b) " +
    "AND left(encode(sha256(convert_to(c.match_id, 'UTF8')), 'hex'), 16) = $3";

  /**
   * What a confirmed win gives: HubChecks calls `award` for the winner, and again every few minutes for as long as it
   * answers an error or throws. First the board win of a disputed duel, then the title.
   */
  export var confirmed: HubChecks.Inventory = {
    /** Guests win no items. Their board wins count like everybody's, so `award` asks and not this. */
    mayWin: function () { return true; },
    award: function (nk, logger, who, eventId, data, key) {
      var rows = nk.sqlQuery(CONFIRMED_SQL, [who.game, who.userId, key.substring(key.length - 16)]);
      if (!rows || !rows.length) return { error: "no_match" };
      var match = JSON.parse(String(rows[0].result)) as Confirmed;
      if (match.disputed && !countWin(nk, logger, match)) return { error: "win_not_recorded" };
      if (!HubInventory.mayWin(nk, logger, who.userId)) return {};
      return HubInventory.award(nk, logger, who, eventId, data, key);
    },
  };

  /** The disputed match pays as a verified one does, with the caps of today. False: the row could not be written. */
  function countWin(nk: nkruntime.Nakama, logger: nkruntime.Logger, match: Confirmed): boolean {
    var winner = match.players[match.winnerSeat], loser = match.players[1 - match.winnerSeat];
    // The daily cap of a pair needs both. One of them has deleted the account.
    if (!winner || !loser) return true;
    var paid = resultRow(nk, match.matchId);
    if (paid === null) {
      payout(nk, logger, match.matchId, [match.players[0]!, match.players[1]!], match.winnerSeat, "checked");
      paid = resultRow(nk, match.matchId);
    }
    if (paid === null) return false;
    // Once more for a row that counts: when the hub stopped between the row and the board, nobody else makes up for it.
    // recordWin counts a match once, and throws when it cannot.
    if (paid) HubBoards.recordWin(nk, winner, WINS_BOARD, match.matchId);
    return true;
  }

  function cancel(ctx: nkruntime.Context, nk: nkruntime.Nakama, d: nkruntime.MatchDispatcher, tick: number, state: State, reason: string, seat?: number): void {
    if (state.phase === "done") return;
    SprotoRecord.end(ctx.matchId || "");
    broadcast(d, state, OP_CANCEL, seat === undefined ? { reason: reason } : { reason: reason, seat: seat });
    state.phase = "done";
    state.doneTick = tick;
    d.matchLabelUpdate(label(state));
    releasePlayers(nk, state, ctx.matchId || "");
  }

  function bothHere(state: State): boolean {
    return state.players.length >= 2 && !!state.present[state.players[0]] && !!state.present[state.players[1]];
  }

  function releasePlayers(nk: nkruntime.Nakama, state: State, matchId: string): void {
    for (var i = 0; i < state.players.length; i++) SprotoMm.clearLive(nk, state.players[i], matchId);
    if (state.mmToken) SprotoMm.forgetPair(nk, state.mmToken);
  }

  function sendFound(d: nkruntime.MatchDispatcher, state: State, seat: number): void {
    var names: string[] = [];
    var accepted: boolean[] = [];
    for (var i = 0; i < 2; i++) {
      var uid = state.players[i] || "";
      names.push(uid ? (state.names[uid] || ("Player " + (i + 1))) : "");
      accepted.push(!!(uid && state.accepted[uid]));
    }
    sendTo(d, state, seat, OP_FOUND, { acceptS: ACCEPT_S, seat: seat, accepted: accepted, names: names });
  }

  /** Accept window ended. No payout, no sproto_pvp_result row, no sproto_wins. */
  function endAccept(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, d: nkruntime.MatchDispatcher, tick: number, state: State, status: string, bySeat: number | null): void {
    if (state.phase === "done") return;
    SprotoRecord.end(ctx.matchId || "");
    state.phase = "done";
    state.doneTick = tick;
    state.endReason = status;
    for (var seat = 0; seat < state.players.length; seat++) {
      var next = "lobby";
      if (status === "declined") next = seat === bySeat ? "lobby" : "queue";
      else if (state.accepted[state.players[seat]]) next = "queue";
      sendTo(d, state, seat, OP_ACCEPT_END, { status: status, bySeat: bySeat, next: next });
    }
    d.matchLabelUpdate(label(state));
    releasePlayers(nk, state, ctx.matchId || "");
    logger.info("sproto_arena " + (ctx.matchId || "") + " " + status + " by " + String(bySeat));
  }

  function openRematch(d: nkruntime.MatchDispatcher, tick: number, state: State): void {
    state.rematchOpen = true;
    state.rematchOffer = -1;
    state.rematchSince = tick;
    state.rematchClosed = -1;
    state.rematchMatchId = "";
    broadcast(d, state, OP_REMATCH_STATE, { phase: "open", waitS: REMATCH_S });
  }

  function closeRematch(ctx: nkruntime.Context, nk: nkruntime.Nakama, d: nkruntime.MatchDispatcher, tick: number, state: State, reason: string): void {
    if (state.rematchClosed >= 0) return;
    state.rematchClosed = tick;
    // "started" already told both clients the new match id. Decline and timeout send them to the lobby.
    if (reason !== "started") broadcast(d, state, OP_REMATCH_STATE, { phase: "closed", reason: reason, next: "lobby", waitS: 0 });
    releasePlayers(nk, state, ctx.matchId || "");
  }

  /** One new match for this pair. A second yes re-sends the same id and creates nothing. */
  function startRematch(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, d: nkruntime.MatchDispatcher, tick: number, state: State): void {
    if (!state.rematchMatchId) {
      state.rematchMatchId = nk.matchCreate(MATCH_NAME, {
        players: JSON.stringify(state.players.slice(0, 2)),
        names: JSON.stringify(state.names),
        v: NET_VERSION,
        private: "0",
        rematch: "1",
      });
      // Seat them on the new match before the old one releases, so a queue add cannot sneak in.
      for (var s = 0; s < state.players.length; s++) SprotoMm.setLive(nk, state.players[s], state.rematchMatchId);
      logger.info("sproto_arena rematch " + state.rematchMatchId + " from " + (ctx.matchId || ""));
    }
    broadcast(d, state, OP_REMATCH_STATE, { phase: "started", matchId: state.rematchMatchId, waitS: 0 });
    closeRematch(ctx, nk, d, tick, state, "started");
  }

  function onRematchYes(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, d: nkruntime.MatchDispatcher, tick: number, state: State, seat: number): void {
    if (state.rematchMatchId) {
      broadcast(d, state, OP_REMATCH_STATE, { phase: "started", matchId: state.rematchMatchId, waitS: 0 });
      return;
    }
    if (state.rematchOffer < 0) {
      state.rematchOffer = seat;
      state.rematchSince = tick;
      broadcast(d, state, OP_REMATCH_STATE, { phase: "offered", seat: seat, waitS: REMATCH_S });
      return;
    }
    if (state.rematchOffer === seat) return;
    startRematch(ctx, logger, nk, d, tick, state);
  }

  /** The ROUND the host reported for round number n, if it arrived. */
  function roundNo(state: State, n: number): RoundRec | null {
    for (var i = 0; i < state.rounds.length; i++) if (state.rounds[i].round === n) return state.rounds[i];
    return null;
  }

  /**
   * The RESULT is a legal end of an online match (sproto-duel src/sim-core/world.ts nextRound):
   * the winner reached ROUNDS_TO_WIN first, or a second drawn round in a row ended it with the
   * winner ahead (the stale rule, e.g. W-D-D 1-0). Every ROUND that arrived must agree with it.
   * A ROUND that did not arrive (dropped across a reconnect) is not held against two agreeing
   * RESULTs, but at least one ROUND must have arrived.
   */
  function legalEnd(state: State, r: ResultRec): boolean {
    var w = r.winnerSeat as number;
    var ww = r.wins[w], lw = r.wins[1 - w];
    var draws = r.rounds - ww - lw;
    if (r.rounds < 1 || draws < 0 || !state.rounds.length || state.implausible) return false;
    var decisive = ww === ROUNDS_TO_WIN && lw < ROUNDS_TO_WIN;
    var stale = ww > lw && ww < ROUNDS_TO_WIN && draws >= 2;
    if (stale) {
      // The last two rounds were draws. A ROUND that arrived for either must say so.
      for (var k = r.rounds - 1; k <= r.rounds; k++) {
        var d = roundNo(state, k);
        if (d && d.winnerSeat !== null) return false;
      }
    } else if (!decisive) return false;
    for (var i = 0; i < state.rounds.length; i++) {
      var rec = state.rounds[i];
      if (rec.round > r.rounds || rec.wins[0] > r.wins[0] || rec.wins[1] > r.wins[1]) return false;
      // Rounds left after this ROUND must cover the wins still to come.
      if (r.wins[0] - rec.wins[0] + r.wins[1] - rec.wins[1] > r.rounds - rec.round) return false;
      if (rec.round === r.rounds && (rec.wins[0] !== r.wins[0] || rec.wins[1] !== r.wins[1])) return false;
    }
    return true;
  }

  /** Both RESULTs in: verified when equal, a legal end, consistent with the ROUNDs that arrived and long enough. */
  export function decide(state: State, tick: number): { status: string; winnerSeat: number | null; reason: string } {
    var a = state.results["0"], b = state.results["1"];
    var same = a.winnerSeat === b.winnerSeat && a.wins[0] === b.wins[0] && a.wins[1] === b.wins[1] && a.rounds === b.rounds;
    if (!same) return { status: "disputed", winnerSeat: null, reason: "results_differ" };
    if (a.winnerSeat === null) return { status: "draw", winnerSeat: null, reason: "draw" };
    if (!legalEnd(state, a) || elapsedS(state, tick) < MIN_PLAY_S) return { status: "disputed", winnerSeat: null, reason: "implausible" };
    return { status: "verified", winnerSeat: a.winnerSeat, reason: "agreed" };
  }

  export var handler: nkruntime.MatchHandler<State> = {
    matchInit: function (_ctx, _logger, _nk, params) {
      var players: string[] = [];
      var names: { [userId: string]: string } = {};
      try {
        players = JSON.parse(String(params["players"] || "[]")) as string[];
        names = HubMatch.cleanNameMap(JSON.parse(String(params["names"] || "{}")), 32);
      } catch (e) {
        players = [];
      }
      var isPrivate = String(params["private"] || "0") === "1";
      // Private rooms and rematches already chose each other, so they skip ACCEPT.
      var skipAccept = isPrivate || String(params["rematch"] || "") === "1";
      var joinTicks = (Number(params["joinS"]) || 0) * TICK_RATE;
      var state: State = {
        players: players.slice(0, 2),
        names: names,
        sids: {},
        ranked: {},
        staffs: {},
        ownedStaffs: {},
        hostSeat: Math.random() < 0.5 ? 0 : 1,
        isPrivate: isPrivate,
        code: isPrivate ? String(params["code"] || "") : "",
        v: String(params["v"] || NET_VERSION),
        phase: skipAccept ? "joining" : "accept",
        skipAccept: skipAccept,
        mmToken: String(params["token"] || ""),
        accepted: {},
        endReason: "",
        rematchOpen: false,
        rematchOffer: -1,
        rematchSince: -1,
        rematchClosed: -1,
        rematchMatchId: "",
        present: {},
        leftTick: {},
        hello: {},
        createdTick: 0,
        startedTick: -1,
        lastInputTick: 0,
        lastSnapTick: 0,
        rounds: [],
        implausible: false,
        results: {},
        firstResultTick: -1,
        outcome: null,
        doneTick: -1,
        seed: Math.floor(Math.random() * 2147483647),
        party: joinTicks > 0 ? { joinTicks: joinTicks, since: 0, came: {}, dropped: {} } : null,
      };
      return { state: state, tickRate: TICK_RATE, label: label(state) };
    },

    matchJoinAttempt: function (ctx, _logger, nk, _d, tick, state, presence, _metadata) {
      if (state.phase === "done") return { state: state, accept: false, rejectMessage: state.endReason || "match_over" };
      var vars = ctx.vars || null;
      if (!vars || vars["scope"] !== "game" || vars["game"] !== GAME_ID) return { state: state, accept: false, rejectMessage: "wrong_scope" };
      var uid = presence.userId;
      var busy = SprotoMm.liveMatch(nk, uid);
      if (busy && ctx.matchId && busy !== ctx.matchId) return { state: state, accept: false, rejectMessage: "already_in_match" };
      // A seat an accepted attempt took but whose join never came (the tab closed mid-join) is
      // freed after JOIN_HOLD_S, so it cannot hold a private room shut.
      var pending = state.pendingJoin || {};
      for (var held in pending) {
        if (held === uid || tick - pending[held] < JOIN_HOLD_S * TICK_RATE || state.present[held]) continue;
        var heldSeat = state.players.indexOf(held);
        if (heldSeat > 0 && state.phase === "joining") {
          state.players.splice(heldSeat, 1);
          delete state.names[held];
          delete state.sids[held];
          delete state.ranked[held];
        }
        delete pending[held];
      }
      state.pendingJoin = pending;
      var seat = state.players.indexOf(uid);
      if (seat < 0) {
        if (!state.isPrivate || state.players.length >= 2 || state.phase !== "joining") return { state: state, accept: false, rejectMessage: "match_full" };
        pending[uid] = tick;
        state.players.push(uid);
        state.pairedTick = tick;
        state.names[uid] = HubMatch.cleanName(presence.username, 32);
      }
      if (!state.party && state.present[uid] && state.present[uid]!.sessionId !== presence.sessionId && state.phase === "joining") {
        return { state: state, accept: false, rejectMessage: "already_joined" };
      }
      // The joiner's game session id (ctx.vars are the joining user's here): Tickets need it open.
      if (vars["sid"]) state.sids[uid] = vars["sid"];
      // Captured as sent. No marker mints Tickets online; every win goes through the same caps.
      state.ranked[uid] = typeof vars["ranked"] === "string" ? vars["ranked"] : "";
      return { state: state, accept: true };
    },

    matchJoin: function (ctx, _logger, nk, d, tick, state, presences) {
      var recorder = SprotoRecord.of(ctx.matchId || "");
      for (var i = 0; i < presences.length; i++) {
        var p = presences[i];
        var seat = state.players.indexOf(p.userId);
        if (seat < 0) continue;
        var back = state.leftTick[p.userId] !== undefined;
        if (state.party && arrived(d, state, p, tick)) back = true;
        if (state.pendingJoin) delete state.pendingJoin[p.userId];
        state.present[p.userId] = p;
        delete state.leftTick[p.userId];
        if (!state.names[p.userId]) state.names[p.userId] = HubMatch.cleanName(p.username, 32);
        SprotoMm.setLive(nk, p.userId, ctx.matchId || "");
        SprotoMm.clearQueue(nk, p.userId);
        if (state.phase === "accept") sendFound(d, state, seat);
        if (recorder) SprotoRecord.broke(recorder, tick - state.startedTick, seat);
        if (back && state.phase === "playing") {
          sendTo(d, state, 1 - seat, OP_PEER, { seat: seat, present: true, graceS: 0 });
          sendStart(ctx, d, state, seat);
        }
      }
      d.matchLabelUpdate(label(state));
      return { state: state };
    },

    matchLeave: function (ctx, logger, nk, d, tick, state, presences) {
      var recorder = SprotoRecord.of(ctx.matchId || "");
      for (var i = 0; i < presences.length; i++) {
        var p = presences[i];
        var cur = state.present[p.userId];
        if (!cur || cur.sessionId !== p.sessionId) continue;
        var seat = state.players.indexOf(p.userId);
        state.present[p.userId] = null;
        state.leftTick[p.userId] = tick;
        if (recorder) SprotoRecord.broke(recorder, tick - state.startedTick, seat);
        if (state.phase === "accept") {
          // Leaving the accept window is a decline: the stayer can re-queue.
          endAccept(ctx, logger, nk, d, tick, state, "declined", seat);
        } else if (state.phase === "joining" && state.party && !state.party.dropped[p.userId]) {
          // Their place in a party's room stays theirs, and they are free to play somewhere else.
          SprotoMm.clearLive(nk, p.userId, ctx.matchId || "");
        } else if (state.phase === "joining") {
          // Before START: whoever is still here is told, and the match closes.
          cancel(ctx, nk, d, tick, state, "opponent_left", seat);
        } else if (state.phase === "playing") {
          sendTo(d, state, 1 - seat, OP_PEER, { seat: seat, present: false, graceS: RECONNECT_S });
        } else if (state.phase === "done" && state.rematchOpen && state.rematchClosed < 0) {
          closeRematch(ctx, nk, d, tick, state, "declined");
        }
      }
      return { state: state };
    },

    matchLoop: function (ctx, logger, nk, d, tick, state, messages) {
      var T = TICK_RATE;
      if (state.phase === "done") {
        if (state.rematchOpen && state.rematchClosed < 0) {
          for (var ri = 0; ri < messages.length; ri++) {
            var rm = messages[ri];
            var rseat = state.players.indexOf(rm.sender.userId);
            if (rseat < 0) continue;
            if (rm.opCode === OP_PING) {
              var rpg = parse(text(nk, rm.data));
              if (isObj(rpg) && typeof rpg["c"] === "number") sendTo(d, state, rseat, OP_PING, { c: rpg["c"], s: tick });
            } else if (rm.opCode === OP_REMATCH) {
              var ry = parse(text(nk, rm.data));
              if (!isObj(ry) || typeof ry["yes"] !== "boolean") continue;
              if (ry["yes"]) onRematchYes(ctx, logger, nk, d, tick, state, rseat);
              else closeRematch(ctx, nk, d, tick, state, "declined");
            }
            if (state.rematchClosed >= 0) break;
          }
          if (state.rematchClosed < 0 && state.rematchSince >= 0 && tick - state.rematchSince > REMATCH_S * T) {
            closeRematch(ctx, nk, d, tick, state, "rematch_timeout");
          }
          return { state: state };
        }
        var anchor = state.rematchClosed >= 0 ? state.rematchClosed : state.doneTick;
        if (tick - anchor >= LINGER_S * T) {
          releasePlayers(nk, state, ctx.matchId || "");
          return null;
        }
        return { state: state };
      }
      var recorder = SprotoRecord.of(ctx.matchId || "");
      var pieces = 0;
      var counts: { [userId: string]: number } = {};
      // A page that comes back to a party's room says HELLO as soon as its join is answered. Elsewhere HELLO counts at once.
      if (state.party) messages = EarlyMessages.sort(nk, state, messages, tick, OP_HELLO, function (id) { return state.present[id]; });
      for (var i = 0; i < messages.length; i++) {
        var m = messages[i];
        var uid = m.sender.userId;
        var seat = state.players.indexOf(uid);
        if (seat < 0) continue;
        // In a party's room a new socket has taken the place of the old one, which may still have something on the way.
        if (state.party && (!state.present[uid] || state.present[uid]!.sessionId !== m.sender.sessionId)) continue;
        if (recorder && m.opCode === OP_PIECE) {
          if (seat === state.hostSeat && ++pieces <= SprotoRecord.MAX_PIECES_PER_TICK) SprotoRecord.piece(recorder, tick - state.startedTick, nk, m.data);
          continue;
        }
        counts[uid] = (counts[uid] || 0) + 1;
        if (counts[uid] > MAX_MSGS_PER_TICK) continue;
        var raw = text(nk, m.data);
        switch (m.opCode) {
          case OP_HELLO: {
            // HELLO belongs to the start handshake. Once playing, a bad version must not void the
            // fight (no forfeit, no win row) and the staff START locked in must not change.
            if (state.phase !== "joining" && state.phase !== "accept") break;
            var h = parse(raw);
            if (!isObj(h) || String(h["v"]) !== state.v || state.v !== NET_VERSION) {
              cancel(ctx, nk, d, tick, state, "version_mismatch", seat);
              return { state: state };
            }
            state.hello[uid] = true;
            state.staffs[uid] = acceptStaff(nk, logger, state, uid, h["staff"]);
            SprotoRecord.hello(ctx.matchId || "", uid, h["sim"]);
            break;
          }
          case OP_INPUT:
            if (state.phase !== "playing" || seat === state.hostSeat || raw.length > MAX_INPUT_BYTES) break;
            // What a recorded match passes on is what stands in its record.
            if (recorder && !SprotoRecord.input(recorder, tick - state.startedTick, raw)) break;
            state.lastInputTick = tick;
            sendTo(d, state, state.hostSeat, OP_INPUT, raw, m.sender);
            break;
          case OP_SNAPSHOT:
            if (state.phase !== "playing" || seat !== state.hostSeat || raw.length > MAX_SNAPSHOT_BYTES) break;
            state.lastSnapTick = tick;
            sendTo(d, state, 1 - state.hostSeat, OP_SNAPSHOT, raw, m.sender);
            break;
          case OP_SIGNAL:
            if (state.phase === "playing" && raw.length <= MAX_INPUT_BYTES) sendTo(d, state, 1 - seat, OP_SIGNAL, raw, m.sender);
            break;
          case OP_ROUND: {
            if (state.phase !== "playing" || seat !== state.hostSeat) break;
            var r = parse(raw);
            if (!isObj(r) || typeof r["round"] !== "number" || !isPair(r["wins"])) break;
            var ws = seatOrNull(r["winnerSeat"]);
            if (ws === undefined) break;
            var prev = state.rounds[state.rounds.length - 1];
            var rn = r["round"] as number;
            var rw = r["wins"] as number[];
            // A re-join resend of the last ROUND is ignored.
            if (prev && rn === prev.round && ws === prev.winnerSeat && rw[0] === prev.wins[0] && rw[1] === prev.wins[1]) break;
            // ROUNDs may be missing (dropped across a reconnect), so a gap is allowed when the wins
            // gained fit the rounds skipped and include this round's winner.
            var pr = prev ? prev.round : 0;
            var pw = prev ? prev.wins : [0, 0];
            var gap = rn - pr;
            var g0 = rw[0] - pw[0], g1 = rw[1] - pw[1];
            var fits = Math.floor(rn) === rn && gap >= 1 && g0 >= 0 && g1 >= 0 && g0 + g1 <= gap && (ws === null ? g0 + g1 <= gap - 1 : (ws === 0 ? g0 : g1) >= 1);
            if (fits && gap === 1) fits = ws === null ? g0 + g1 === 0 : g0 + g1 === 1;
            if (!fits || tick - state.startedTick < rn * MIN_ROUND_S * T) state.implausible = true;
            state.rounds.push({ round: rn, winnerSeat: ws, reason: String(r["reason"]), wins: [rw[0], rw[1]], tick: tick });
            break;
          }
          case OP_RESULT: {
            if (state.phase !== "playing" || state.results[String(seat)]) break;
            var res = parse(raw);
            if (!isObj(res) || !isPair(res["wins"]) || typeof res["rounds"] !== "number") break;
            var rs = seatOrNull(res["winnerSeat"]);
            if (rs === undefined) break;
            var rwins = res["wins"] as number[];
            state.results[String(seat)] = { winnerSeat: rs, wins: [rwins[0], rwins[1]], rounds: res["rounds"] as number };
            if (state.firstResultTick < 0) state.firstResultTick = tick;
            if (state.results["0"] && state.results["1"]) {
              var verdict = decide(state, tick);
              finish(ctx, logger, nk, d, tick, state, verdict.status, verdict.winnerSeat, verdict.reason);
            }
            break;
          }
          case OP_PING: {
            var pg = parse(raw);
            if (isObj(pg) && typeof pg["c"] === "number") sendTo(d, state, seat, OP_PING, { c: pg["c"], s: tick });
            break;
          }
          case OP_FORFEIT:
            if (state.phase === "playing") finish(ctx, logger, nk, d, tick, state, "forfeit", 1 - seat, "forfeit");
            break;
          case OP_ACCEPT: {
            if (state.phase !== "accept") break;
            var acc = parse(raw);
            if (!isObj(acc)) break;
            if (!state.hello[uid]) {
              if (String(acc["v"]) !== state.v || state.v !== NET_VERSION) {
                cancel(ctx, nk, d, tick, state, "version_mismatch", seat);
                return { state: state };
              }
              state.hello[uid] = true;
              state.staffs[uid] = acceptStaff(nk, logger, state, uid, acc["staff"]);
            } else if (acc["staff"] !== undefined) {
              state.staffs[uid] = acceptStaff(nk, logger, state, uid, acc["staff"]);
            }
            state.accepted[uid] = true;
            sendFound(d, state, 0);
            sendFound(d, state, 1);
            break;
          }
          case OP_DECLINE:
            if (state.phase === "accept") {
              endAccept(ctx, logger, nk, d, tick, state, "declined", seat);
              return { state: state };
            }
            break;
          default:
            break;
        }
        if (state.phase === "done") return { state: state };
      }

      if (state.phase === "accept" || state.phase === "joining") {
        var ready = state.players.length === 2;
        for (var k = 0; k < state.players.length; k++) {
          var pid = state.players[k];
          if (!state.present[pid] || !state.hello[pid]) ready = false;
          if (state.phase === "accept" && !state.accepted[pid]) ready = false;
        }
        if (ready) {
          state.phase = "playing";
          state.startedTick = state.lastInputTick = state.lastSnapTick = tick;
          var staffs: string[] = [];
          for (var n = 0; n < 2; n++) staffs.push(state.staffs[state.players[n]] || STAFFS[0]);
          SprotoRecord.begin(nk, logger, GAME_ID, ctx.matchId || "", [state.players[0], state.players[1]], state.seed, staffs, state.hostSeat);
          sendStart(ctx, d, state, 0);
          sendStart(ctx, d, state, 1);
          d.matchLabelUpdate(label(state));
        } else if (state.phase === "accept") {
          if (tick - state.createdTick > ACCEPT_S * T) endAccept(ctx, logger, nk, d, tick, state, "accept_timeout", null);
        } else if (state.party) {
          if (tick - state.party.since > state.party.joinTicks) cancel(ctx, nk, d, tick, state, "join_timeout");
        } else {
          var alone = state.isPrivate && state.players.length < 2;
          var limit = alone ? ROOM_TIMEOUT_S : JOIN_TIMEOUT_S;
          var since = !alone && state.pairedTick !== undefined ? state.pairedTick : state.createdTick;
          if (tick - since > limit * T) cancel(ctx, nk, d, tick, state, state.players.length < 2 ? "room_expired" : "join_timeout");
        }
        return { state: state };
      }

      // Playing.
      var gone: boolean[] = [];
      for (var s = 0; s < 2; s++) {
        var lt = state.leftTick[state.players[s]];
        gone.push(lt !== undefined && tick - lt > RECONNECT_S * T);
      }
      if (gone[0] && gone[1]) finish(ctx, logger, nk, d, tick, state, "both_left", null, "both_left");
      else if (gone[0] || gone[1]) finish(ctx, logger, nk, d, tick, state, "forfeit", gone[0] ? 1 : 0, "left");
      else if (state.present[state.players[0]] && state.present[state.players[1]]) {
        var guest = 1 - state.hostSeat;
        if (tick - state.lastInputTick > STALL_S * T && tick - state.lastSnapTick <= T) finish(ctx, logger, nk, d, tick, state, "forfeit", state.hostSeat, "guest_stalled");
        else if (tick - state.lastSnapTick > STALL_S * T && tick - state.lastInputTick <= T) finish(ctx, logger, nk, d, tick, state, "forfeit", guest, "host_stalled");
      }
      if (state.phase === "playing" && elapsedS(state, tick) > MAX_PLAY_S) finish(ctx, logger, nk, d, tick, state, "timeout", null, "max_play");
      if (state.phase === "playing" && state.firstResultTick >= 0 && tick - state.firstResultTick > RESULT_WAIT_S * T) {
        var missing = state.results["0"] ? 1 : 0;
        if (!state.present[state.players[missing]]) finish(ctx, logger, nk, d, tick, state, "forfeit", 1 - missing, "left_before_result");
        else if (tick - state.firstResultTick > 3 * RESULT_WAIT_S * T) finish(ctx, logger, nk, d, tick, state, "disputed", null, "no_result");
      }
      return { state: state };
    },

    matchTerminate: function (ctx, logger, nk, d, tick, state, _grace) {
      if (state.phase === "playing") finish(ctx, logger, nk, d, tick, state, "server_shutdown", null, "server_shutdown");
      SprotoRecord.end(ctx.matchId || "");
      releasePlayers(nk, state, ctx.matchId || "");
      return { state: state };
    },

    matchSignal: function (ctx, _logger, nk, d, tick, state, data) {
      return { state: state, data: state.party ? hear(ctx, nk, d, tick, state, data) : data };
    },
  };

  // ---------------------------------------------------------------- the room of a party

  /** How long two friends have to be in their room, and then how long both have to be ready. */
  export var PARTY_JOIN_S = 120;

  /**
   * The room of a party's trip, for its two travellers and nobody else. The match has no code and stands in no list, and
   * both seats are taken from the start. Its duel is one like any other, and counts as one from a room with a code does.
   */
  export var partyRoom: PartyTravel.RoomAdapter = {
    game: GAME_ID,
    room: "private",
    min: 2,
    seats: 2,
    // No migration adds a row for it. A missing row is off, and the owner's INSERT turns it on (docs/social.md).
    flag: "party_duel",
    // The pin that HELLO carries: a page with another one would cancel the duel for both.
    versions: function () {
      return { v: NET_VERSION };
    },
    member: function () {
      return "";
    },
    check: function (_ctx, _logger, nk, options) {
      if (Object.keys(options || {}).length) return "bad_options";
      return Maint.on(nk) ? "maintenance" : "";
    },
    // The first seat is for the player who started the trip, as in a room with a code for the one who made it.
    open: function (_ctx, logger, nk, req) {
      var players = req.roster[1] === req.leaderId ? [req.roster[1], req.roster[0]] : req.roster;
      var matchId = nk.matchCreate(MATCH_NAME, {
        players: JSON.stringify(players), names: JSON.stringify(req.names), v: NET_VERSION, private: "1", code: "", joinS: String(PARTY_JOIN_S),
      });
      logger.info("sproto_arena party room " + matchId);
      return matchId;
    },
    // A match that is no party's room sends the signal back, and that is not a yes.
    drop: function (nk, _logger, matchId, userId) {
      try {
        var answer = parse(nk.matchSignal(matchId, "drop:" + userId));
        return isObj(answer) && answer["ok"] === true;
      } catch (_e) {
        return false;
      }
    },
  };

  /**
   * A player's socket comes into a party's room. True when it takes over from one that is still here: that one goes.
   * HELLO means "ready" and can be minutes old, so a page that comes before the start has to say it itself.
   */
  function arrived(d: nkruntime.MatchDispatcher, state: State, presence: nkruntime.Presence, tick: number): boolean {
    var uid = presence.userId;
    var party = state.party!;
    if (state.phase === "joining") delete state.hello[uid];
    if (!party.came[uid]) {
      party.came[uid] = true;
      // The time to be ready starts once, when both have been here.
      if (party.came[state.players[1 - state.players.indexOf(uid)]]) party.since = tick;
    }
    var old = state.present[uid];
    if (!old || old.sessionId === presence.sessionId) return false;
    d.matchKick([old]);
    return true;
  }

  /**
   * `drop:<user>`: this friend is not coming, or no longer belongs to the party. Before the start that ends the room: at
   * once, or when they leave if they are in it. In the duel nothing changes.
   */
  function hear(ctx: nkruntime.Context, nk: nkruntime.Nakama, d: nkruntime.MatchDispatcher, tick: number, state: State, data: string): string {
    if (data.indexOf("drop:") !== 0) return JSON.stringify({ ok: false, error: "unknown_signal" });
    var uid = data.slice(5);
    var seat = state.players.indexOf(uid);
    if (seat >= 0 && state.phase === "joining") {
      if (state.present[uid]) state.party!.dropped[uid] = true;
      else cancel(ctx, nk, d, tick, state, "opponent_left", seat);
    }
    return JSON.stringify({ ok: true });
  }

  /**
   * Matchmaker: two "sproto" tickets of the same protocol version, different users.
   * One sproto_arena match per pair token. A repeat call returns that match id.
   */
  export function onMatched(_ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, matches: nkruntime.MatchmakerResult[]): string | void {
    if (matches.length !== 2) return;
    var a = matches[0], b = matches[1];
    if (!a.presence || !b.presence) return;
    // Nakama has already dropped these tickets. Clear our rows even when we refuse the pair.
    SprotoMm.clearQueue(nk, a.presence.userId);
    SprotoMm.clearQueue(nk, b.presence.userId);
    for (var i = 0; i < 2; i++) if (!matches[i].properties || matches[i].properties["game"] !== GAME_ID) return;
    if (String(a.properties["v"]) !== String(b.properties["v"]) || String(a.properties["v"]) !== NET_VERSION) return;
    if (a.presence.userId === b.presence.userId) return;
    if (Maint.on(nk)) return;
    var token = SprotoMm.pairToken(matches);
    var existing = SprotoMm.livePair(nk, token);
    if (existing) {
      SprotoMm.setLive(nk, a.presence.userId, existing);
      SprotoMm.setLive(nk, b.presence.userId, existing);
      logger.info("sproto_arena reuse " + existing);
      return existing;
    }
    if (SprotoMm.liveMatch(nk, a.presence.userId) || SprotoMm.liveMatch(nk, b.presence.userId)) {
      logger.info("sproto_arena skip, already in a match");
      return;
    }
    var names: { [userId: string]: string } = {};
    names[a.presence.userId] = HubMatch.cleanName(a.presence.username, 32);
    names[b.presence.userId] = HubMatch.cleanName(b.presence.username, 32);
    var id = nk.matchCreate(MATCH_NAME, {
      players: JSON.stringify([a.presence.userId, b.presence.userId]), names: JSON.stringify(names), v: NET_VERSION, private: "0", token: token,
    });
    SprotoMm.rememberPair(nk, token, id);
    SprotoMm.setLive(nk, a.presence.userId, id);
    SprotoMm.setLive(nk, b.presence.userId, id);
    logger.info("sproto_arena created " + id);
    return id;
  }

  function gameSession(ctx: nkruntime.Context): boolean {
    var vars = ctx.vars || null;
    return !!ctx.userId && !!vars && vars["scope"] === "game" && vars["game"] === GAME_ID;
  }

  function body(payload: string): { [k: string]: unknown } {
    var b = payload ? parse(payload) : {};
    return isObj(b) ? b : {};
  }

  /** sproto.room_create {v} → {matchId, code}. The creator joins the match id directly (listing lags ~1 s). */
  export function rpcRoomCreate(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    if (!gameSession(ctx)) throw new Error("wrong_scope");
    var req = body(payload);
    if (String(req["v"]) !== NET_VERSION) throw new Error("version_mismatch");
    if (Maint.on(nk)) throw new Error("maintenance");
    var code = "";
    for (var attempt = 0; attempt < 5 && !code; attempt++) {
      var c = roomCode();
      var taken = nk.matchList(1, true, null, null, null, "+label.kind:" + KIND + " +label.code:" + c);
      if (!taken || !taken.length) code = c;
    }
    if (!code) throw new Error("room_code_busy");
    var names: { [userId: string]: string } = {};
    names[ctx.userId!] = HubMatch.cleanName(ctx.username, 32);
    var matchId = nk.matchCreate(MATCH_NAME, { players: JSON.stringify([ctx.userId]), names: JSON.stringify(names), v: NET_VERSION, private: "1", code: code });
    SprotoMm.setLive(nk, ctx.userId || "", matchId);
    logger.info("sproto_arena room " + code + " " + matchId);
    return JSON.stringify({ matchId: matchId, code: code });
  }

  /** sproto.room_join {code, v} → {matchId}, or room_not_found / version_mismatch. */
  export function rpcRoomJoin(ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    if (!gameSession(ctx)) throw new Error("wrong_scope");
    var req = body(payload);
    var code = normalizeRoomCode(req["code"]);
    if (!code) throw new Error("room_not_found");
    var found = nk.matchList(1, true, null, 0, 1, "+label.kind:" + KIND + " +label.code:" + code + " +label.open:T");
    if (!found || !found.length) throw new Error("room_not_found");
    var lab = parse(found[0].label || "");
    if (!isObj(lab) || String(lab["v"]) !== String(req["v"])) throw new Error("version_mismatch");
    return JSON.stringify({ matchId: found[0].matchId });
  }
}

// Top-level wrappers: Nakama resolves match handlers and RPCs by global function name.
function sprotoArenaInit(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, params: { [key: string]: unknown }) {
  return SprotoArena.handler.matchInit(ctx, logger, nk, params);
}
function sprotoArenaJoinAttempt(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, d: nkruntime.MatchDispatcher, tick: number, state: SprotoArena.State, presence: nkruntime.Presence, metadata: { [key: string]: unknown }) {
  return SprotoArena.handler.matchJoinAttempt(ctx, logger, nk, d, tick, state, presence, metadata);
}
function sprotoArenaJoin(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, d: nkruntime.MatchDispatcher, tick: number, state: SprotoArena.State, presences: nkruntime.Presence[]) {
  return SprotoArena.handler.matchJoin(ctx, logger, nk, d, tick, state, presences);
}
function sprotoArenaLeave(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, d: nkruntime.MatchDispatcher, tick: number, state: SprotoArena.State, presences: nkruntime.Presence[]) {
  return SprotoArena.handler.matchLeave(ctx, logger, nk, d, tick, state, presences);
}
function sprotoArenaLoop(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, d: nkruntime.MatchDispatcher, tick: number, state: SprotoArena.State, messages: nkruntime.MatchMessage[]) {
  return SprotoArena.handler.matchLoop(ctx, logger, nk, d, tick, state, messages);
}
function sprotoArenaTerminate(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, d: nkruntime.MatchDispatcher, tick: number, state: SprotoArena.State, grace: number) {
  return SprotoArena.handler.matchTerminate(ctx, logger, nk, d, tick, state, grace);
}
function sprotoArenaSignal(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, d: nkruntime.MatchDispatcher, tick: number, state: SprotoArena.State, data: string) {
  return SprotoArena.handler.matchSignal(ctx, logger, nk, d, tick, state, data);
}
// room_create and room_join throw a JS Error with the code as its message, outside the hub's guard.
// SRV-017 leaves them like that on purpose. The Duel client reads that code from the socket RPC's
// rejection (`err.code ?? err.message` in sproto-duel's OnlineSession.ts), so changing what these
// throw is a client change. It belongs in its own PR, together with sproto-duel.
function rpcSprotoRoomCreate(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return SprotoArena.rpcRoomCreate(ctx, logger, nk, payload);
}
function rpcSprotoRoomJoin(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return SprotoArena.rpcRoomJoin(ctx, logger, nk, payload);
}
function rpcSprotoStandaloneSession(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return HubRpc.guard(SprotoStandalone.session, ctx, logger, nk, payload);
}

HubGames.register({ game: SprotoArena.GAME_ID, matchmaker: SprotoArena.onMatched });
PartyTravel.registerRoom(SprotoArena.partyRoom);
HubChecks.setTitle(SprotoArena.GAME_ID, { itemId: SprotoArena.TITLE.itemId, eventId: SprotoArena.TITLE.eventId, to: "winner", inventory: SprotoArena.confirmed });

HubSchema.register({
  id: "0020_sproto_pvp",
  statements: [
    `CREATE TABLE IF NOT EXISTS game.sproto_pvp_result (
      match_id text PRIMARY KEY,
      winner uuid NOT NULL,
      loser uuid NOT NULL,
      day date NOT NULL,
      status text NOT NULL,
      paid boolean NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )`,
    "CREATE INDEX IF NOT EXISTS sproto_pvp_result_paid_day ON game.sproto_pvp_result (day, winner) WHERE paid",
    // Server-only reason (srv_ is refused by tickets.earn), at most 20 per grant.
    `INSERT INTO game.event_rule (game_id, event_type, relic_id, tickets, session_limit, day_limit, match, max_amount)
     VALUES ('sproto', 'srv_pvp_win', NULL, NULL, NULL, NULL, '{}'::jsonb, 20)
     ON CONFLICT (game_id, event_type) DO UPDATE SET max_amount = EXCLUDED.max_amount`,
  ],
});
