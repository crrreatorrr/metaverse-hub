// Sproto Fighter online duels: matchmaking, signaling relay, result
// verification and 10-Ticket wagers. See the Sproto-Fighter repo's
// docs/MULTIPLAYER-PLAN.md for the design.
//
// Peers play over a WebRTC data channel; this match relays their connection
// setup (and inputs, if a direct connection fails) and holds the wager in
// escrow. Each client also streams its OWN inputs here; the match runs the
// game's simulation (vendor/sproto-sim.js) frame by frame as both streams
// arrive, so the server itself sees the KO and pays the winner. No client
// reports a result, so a loser can't withhold one, and a player can only ever
// speak for their own inputs.

namespace SprotoDuel {
  export var GAME_ID = "sproto-fighter";
  export var MATCH_NAME = "sproto_duel";

  /** Replay a match log; error code on a malformed or mismatched log. */
  export function verifyLog(log: unknown): { ok: true; winner: 0 | 1 | 2 | null; frame: number; hash: number } | { ok: false; error: string } {
    var problem = SprotoSim.checkLog(log, SPROTO_SIM_VERSION);
    if (problem) return { ok: false, error: problem };
    try {
      var r = SprotoSim.replayMatch(log as { v: 1; sim: string; fighters: [string, string]; frames: number; inputs: string });
      return { ok: true, winner: r.winner, frame: r.frame, hash: r.hash };
    } catch (e) {
      return { ok: false, error: "malformed_inputs" };
    }
  }

  /**
   * Development-only RPC (answers only when SPROTO_DEV_RPCS=1): replay a log and
   * report the result and timing. Lets the game repo check that this runtime
   * computes the same states as browsers.
   */
  export function rpcReplay(ctx: nkruntime.Context, _logger: nkruntime.Logger, _nk: nkruntime.Nakama, payload: string): string {
    // Off, it answers not_found, as a missing RPC would be. Each refusal is a JSON { error, message }
    // body, not a throw, so Nakama attaches no stackTrace (SRV-017). The only caller is Sproto-Fighter's
    // scripts/hub-replay-smoke.mjs, which reads only a successful answer.
    if (!ctx.env || ctx.env["SPROTO_DEV_RPCS"] !== "1") return HubRpc.fail("not_found", "not_found");
    if (!ctx.userId) return HubRpc.fail("unauthenticated", "unauthenticated");
    var started = Date.now();
    var log: unknown;
    try {
      log = JSON.parse(payload);
    } catch (_e) {
      return HubRpc.fail("bad_json", "bad_json");
    }
    var result = verifyLog(log);
    return JSON.stringify({ result: result, ms: Date.now() - started, sim: SPROTO_SIM_VERSION });
  }

  // ---- Match protocol (opcodes are shared with src/net/hubDuel.ts in Sproto-Fighter) ----
  export var OP_HELLO = 1;    // client: {fighter, stage, sim}
  export var OP_START = 2;    // server: {seat, fighters, stage, names, wager, ranked?}
  export var OP_SIGNAL = 3;   // client <-> client via server: WebRTC offer/answer/ICE (opaque)
  export var OP_RELAY = 4;    // client <-> client via server: input packets when WebRTC fails (base64)
  // 5 was a client result upload in an earlier draft; the server's own simulation decides now.
  export var OP_INPUTS = 8;   // client: {start, masks} this player's own inputs, every few frames
  export var OP_OUTCOME = 6;  // server: {status, winnerSeat, reason, deltas, record?}
  export var OP_CANCEL = 7;   // server: {reason, seat?, record?}
  export var OP_ACK = 9;      // server: {have} how many of this seat's frames the server holds (resend from there)
  export var OP_DESYNC = 10;  // client: {frame, local, remote} the peers' state checksums differ
  export var OP_RATING = 11;  // server: {record} of a ranked duel whose OUTCOME said that it follows

  export var STAKE = 10;
  /** Wagered matches per pair of players per UTC day. */
  export var PAIR_LIMIT = 5;
  /** Net Tickets a player may win from wagers per UTC day. */
  export var DAILY_WIN_CAP = 200;

  /** Longest duel, in seconds of play: the loop closes a match as "timeout" after this (MAX_PLAY). */
  export var MAX_PLAY_S = 15 * 60;
  /**
   * Extra time before a held wager counts as abandoned. The stake is held right before
   * startedTick and a slow loop stretches MAX_PLAY in wall time, so the sweep age must
   * exceed MAX_PLAY_S or the sweep could refund a live match and the winner lose the pot.
   */
  export var WAGER_EXPIRE_MARGIN_S = 5 * 60;
  /** Wager escrow sweep (plan R.9 step 5): held rows older than this are refunded (20 minutes). */
  export var WAGER_EXPIRE_AGE = String(MAX_PLAY_S + WAGER_EXPIRE_MARGIN_S) + " seconds";
  /** At most one periodic sweep per this many ms on the node (node-wide localcache stamp). */
  export var WAGER_SWEEP_EVERY_MS = 5 * 60 * 1000;
  var WAGER_SWEEP_KEY = "sproto:wager_sweep:last";

  function expireHeld(nk: nkruntime.Nakama, age: string): number {
    var rows = nk.sqlQuery("SELECT game.sproto_wager_expire(interval '" + age + "') AS n", []);
    return rows && rows.length ? Number(rows[0]["n"]) || 0 : 0;
  }

  /**
   * Called once from InitModule, after HubSchema.apply: refunds EVERY held wager,
   * whatever its age (interval '0').
   *
   * SINGLE-NODE ASSUMPTION: this hub runs one Nakama node (OSS Nakama cannot share
   * matches across nodes; plan R.9). Matches live in process memory, so at boot no
   * duel match can be running and every 'held' row belongs to a match that died
   * with the previous process. If the hub ever runs two nodes at once, this must
   * become age-based or match-aware, or it would refund a live match on the other node.
   * Refunds are idempotent (sproto_wager_refund locks the row and skips non-held rows).
   * A failure is logged and does not stop the runtime: the periodic sweep retries.
   */
  export function expireAllHeldAtBoot(nk: nkruntime.Nakama, logger: nkruntime.Logger): void {
    try {
      var n = expireHeld(nk, "0");
      logger.info("sproto wager boot sweep refunded " + String(n) + " held wager(s)");
    } catch (e) {
      logger.error("sproto wager boot sweep failed " + String(e));
    }
  }

  /**
   * Periodic escrow sweep, called from every hub shard loop (shard 1 is always on).
   * The node-wide localcache stamp limits it to one run per WAGER_SWEEP_EVERY_MS;
   * the SQL is safe to repeat if two shards race. The first call after boot only
   * stamps (the boot sweep just ran), so the first periodic sweep is one window later.
   * The lazy call in onMatched stays.
   */
  export function maybeSweepWagers(nk: nkruntime.Nakama, logger: nkruntime.Logger, nowMs: number): boolean {
    var last = Number(nk.localcacheGet(WAGER_SWEEP_KEY) || 0);
    if (!last) {
      nk.localcachePut(WAGER_SWEEP_KEY, nowMs, 0);
      return false;
    }
    if (nowMs - last < WAGER_SWEEP_EVERY_MS) return false;
    nk.localcachePut(WAGER_SWEEP_KEY, nowMs, 0);
    var n = expireHeld(nk, WAGER_EXPIRE_AGE);
    if (n > 0) logger.info("sproto wager sweep refunded " + String(n) + " held wager(s)");
    return true;
  }

  var TICK_RATE = 20;
  var JOIN_TIMEOUT = 30 * TICK_RATE;
  var RECONNECT = 10 * TICK_RATE;
  /** A player whose input stream stops this long while the other's continues forfeits. */
  var STALL = 10 * TICK_RATE;
  var MAX_PLAY = MAX_PLAY_S * TICK_RATE;
  var LINGER = 2 * TICK_RATE;
  /**
   * Last simulated frame of a duel (14 minutes at 60 fps). Online rounds have no clock, so at this
   * frame the server decides by remaining health (`time_up`; even health is a refunded draw). It is a
   * minute short of MAX_PLAY_S, so two players streaming in real time get a result before the
   * wall-clock `timeout`. Replaces the simulation's 10-minute MAX_LOG_FRAMES cap (SRV-007).
   */
  export var FRAME_LIMIT = (MAX_PLAY_S - 60) * 60;
  /** Frames of one seat's stream the server takes (the limit plus 10 s of post-KO linger). */
  export var INPUT_CAP = FRAME_LIMIT + 600;
  /** Clients report an input-log hash every this many frames (and at the KO). */
  export var CHECK_EVERY = 60;
  /** Server checkpoints kept for comparing reports. */
  var CHECKS_KEPT = 8;
  /** After a KO, wait at most this long for both reporting seats' checks at the KO frame. */
  var VERDICT_WAIT = 3 * TICK_RATE;
  /** Messages a seat may send per second (a real client sends about 100 at most: INPUTS, RELAY at 60/s, ICE). */
  export var MAX_MSGS_PER_S = 240;
  /**
   * Messages a seat may send in one tick (a real client sends under 20). Nakama queues only about
   * 128 messages between ticks and drops the rest, so a short burst can push the opponent's inputs
   * out while the second's total stays under MAX_MSGS_PER_S.
   */
  export var MAX_MSGS_PER_TICK = 64;
  /** Frames of play (30 s at 60 fps) before a forfeit can win the Duelist title. */
  export var TITLE_FORFEIT_FRAMES = 1800;
  /** Each seat is told how many of its frames the server holds this often. */
  var ACK_EVERY = TICK_RATE / 2;
  var FNV_START = 0x811c9dc5;

  export interface DuelState extends EarlyMessages.Waiting {
    players: string[];          // seat order
    wager: boolean;
    sim: string;
    names: { [userId: string]: string };
    present: { [userId: string]: nkruntime.Presence | null };
    hello: { [userId: string]: { fighter: string; stage: string } };
    phase: string;              // joining | playing | done
    createdTick: number;
    startedTick: number;
    leftTick: { [userId: string]: number };
    /** Each seat's own inputs by frame, not yet simulated. */
    inputs: number[][];
    /** Frame index of inputs[seat][0]. */
    inputBase: number;
    /** Last tick each seat's stream advanced. */
    streamTick: number[];
    /**
     * The server's own copy of the match, as JSON text. Nakama converts match
     * state to Go values between ticks, which loses JavaScript property order
     * (the simulation depends on it), so the game state is kept as a string.
     */
    game: string | null;
    simFrame: number;
    /** FNV-1a hash of every simulated input pair so far (see hashPair). */
    logHash: number;
    /** The server's log hash at recent checkpoint frames and at the verdict frame. */
    checks: { [frame: string]: number };
    /** Each seat's latest reported [frame, hash] checks, compared after each simulation step. */
    claims: number[][][];
    /** Whether each seat reports checks (newer clients send `checks` with every INPUTS). */
    checking: boolean[];
    /** Highest frame at which each seat's report matched the server's log. */
    checked: number[];
    /** The simulation's decision, waiting for both seats' KO checks (FIGHT-ON-006). */
    verdict: { seat: number | null; reason: string; frame: number; tick: number } | null;
    /** Messages from each seat in the current one-second window, and the window's first tick. */
    msgCount: number[];
    msgWindow: number;
    /** Seats owed an ACK at the end of this loop. */
    ackDue: boolean[];
    doneTick: number;
    outcome: { [key: string]: unknown } | null;
    /** What a private room adds (games/fighter_rooms.ts). Null for a matchmade duel. */
    room: FighterRooms.Room | null;
    /** What a ranked duel adds (games/fighter_ranked.ts). Null for every other duel. */
    ranked: FighterRanked.Ranked | null;
  }

  function seatOf(state: DuelState, userId: string): number {
    return state.players.indexOf(userId);
  }

  function messageText(nk: nkruntime.Nakama, data: string | ArrayBuffer): string {
    return typeof data === "string" ? data : nk.binaryToString(data);
  }

  function presences(state: DuelState): nkruntime.Presence[] {
    var out: nkruntime.Presence[] = [];
    for (var i = 0; i < state.players.length; i++) {
      var p = state.present[state.players[i]];
      if (p) out.push(p);
    }
    return out;
  }

  function sendTo(dispatcher: nkruntime.MatchDispatcher, state: DuelState, userId: string, op: number, body: unknown): void {
    var p = state.present[userId];
    if (p) dispatcher.broadcastMessage(op, JSON.stringify(body), [p], null, true);
  }

  function broadcast(dispatcher: nkruntime.MatchDispatcher, state: DuelState, op: number, body: unknown): void {
    var targets = presences(state);
    if (targets.length) dispatcher.broadcastMessage(op, JSON.stringify(body), targets, null, true);
  }

  function sql(nk: nkruntime.Nakama, query: string, args: unknown[]): { [key: string]: unknown } {
    var rows = nk.sqlQuery(query, args);
    var value = rows.length ? rows[0]["r"] : null;
    return (typeof value === "string" ? JSON.parse(value) : value) as { [key: string]: unknown };
  }

  function finish(dispatcher: nkruntime.MatchDispatcher, tick: number, state: DuelState, outcome: { [key: string]: unknown }, ratings: FighterRanked.Rating[] | null): void {
    state.phase = "done";
    state.doneTick = tick;
    state.outcome = outcome;
    if (!ratings) {
      broadcast(dispatcher, state, OP_OUTCOME, outcome);
      return;
    }
    for (var s = 0; s < 2; s++) {
      outcome.record = ratings[s];
      sendTo(dispatcher, state, state.players[s], OP_OUTCOME, outcome);
    }
  }

  /** Close the match: pay the verified winner, or refund. `winnerSeat` null means refund. */
  function close(nk: nkruntime.Nakama, logger: nkruntime.Logger, dispatcher: nkruntime.MatchDispatcher, ctx: nkruntime.Context,
    tick: number, state: DuelState, winnerSeat: number | null, reason: string): void {
    var outcome: { [key: string]: unknown } = { status: winnerSeat === null ? "refunded" : "settled", winnerSeat: winnerSeat, reason: reason, wager: state.wager, stake: STAKE, deltas: {} };
    logOutcome(logger, ctx, state, String(outcome.status), "reason=" + reason + " winner=" + String(winnerSeat));
    if (state.wager) {
      var r = winnerSeat === null
        ? sql(nk, "SELECT game.sproto_wager_refund($1, $2)::text AS r", [ctx.matchId, reason])
        : sql(nk, "SELECT game.sproto_wager_settle($1, $2::uuid, $3)::text AS r", [ctx.matchId, state.players[winnerSeat], reason]);
      if (!r || r["error"]) logger.error("sproto wager close failed " + JSON.stringify(r));
      var shown = wagerOutcome(state.players, winnerSeat, r);
      var expected = outcome.status;
      outcome.status = shown.status;
      outcome.deltas = shown.deltas;
      if (shown.wagerError) outcome.wagerError = true;
      if (shown.status !== expected || shown.wagerError) logOutcome(logger, ctx, state, "wager " + shown.status, "error=" + String(shown.wagerError));
    }
    // Only a ranked duel writes before the result, because the result says what the rating is now.
    var ratings = state.ranked ? FighterRanked.settle(nk, logger, String(ctx.matchId), tick, state, TICK_RATE, winnerSeat, reason) : null;
    finish(dispatcher, tick, state, outcome, ratings);
    // After the result, so the title can neither delay nor change it or the wager. Ranked gives no items.
    if (winnerSeat !== null && !state.ranked) awardDuelist(nk, logger, ctx, state, winnerSeat, reason);
    // Last: the match stands still during a write, and nothing the players get may wait for this one.
    if (!FighterRanked.rated(state)) FighterRecords.write(nk, logger, String(ctx.matchId), state, winnerSeat, reason);
  }

  /** The rating of a finished ranked duel is still owed: writes it, and tells the players once it is settled. */
  function settleLate(nk: nkruntime.Nakama, logger: nkruntime.Logger, dispatcher: nkruntime.MatchDispatcher, ctx: nkruntime.Context, tick: number, state: DuelState): void {
    var ratings = FighterRanked.again(nk, logger, String(ctx.matchId), tick, state, TICK_RATE);
    if (!ratings) return;
    state.doneTick = tick;
    for (var s = 0; s < 2; s++) sendTo(dispatcher, state, state.players[s], OP_RATING, { record: ratings[s] });
  }

  /**
   * Is this win worth the Duelist title? A result the simulation decided always is. A forfeit is only
   * after TITLE_FORFEIT_FRAMES and with more health: a loser cannot take the win away by leaving, and
   * two accounts cannot trade instant forfeits.
   */
  function winsTitle(state: DuelState, winnerSeat: number, reason: string): boolean {
    if (reason === "verified" || reason === "time_up") return true;
    if (reason !== "forfeit" || state.simFrame < TITLE_FORFEIT_FRAMES || !state.game) return false;
    var fighters = (JSON.parse(state.game) as { fighters: { hp: number }[] }).fighters;
    return Number(fighters[winnerSeat].hp) > Number(fighters[1 - winnerSeat].hp);
  }

  /** The Duelist title for the winner (items contract, section 5.4), when both players are signed in. Never throws. */
  function awardDuelist(nk: nkruntime.Nakama, logger: nkruntime.Logger, ctx: nkruntime.Context, state: DuelState, winnerSeat: number, reason: string): void {
    try {
      if (!winsTitle(state, winnerSeat, reason)) return;
      if (!HubInventory.mayWin(nk, logger, state.players[0]) || !HubInventory.mayWin(nk, logger, state.players[1])) return;
      HubInventory.award(nk, logger, { userId: state.players[winnerSeat], game: GAME_ID }, "srv.fighter.duel_won", { online: true },
        "srv:fighter_duelist_title:" + nk.sha256Hash(String(ctx.matchId)).slice(0, 16));
    } catch (e) {
      logger.error("sproto duel " + ctx.matchId + " fighter_duelist_title not given to " + state.players[winnerSeat] + ": " + String(e));
    }
  }

  /**
   * What the clients are told a wager close did. Stakes show as moved (+STAKE / -STAKE) only when
   * the settle answer says the pot was paid: an {error} answer (no_wager, not_a_player) or no answer
   * moved nothing, so every delta is 0 and the outcome carries wagerError. Exported for tests.
   */
  export function wagerOutcome(players: string[], winnerSeat: number | null, r: { [key: string]: unknown } | null): { status: string; deltas: { [userId: string]: number }; wagerError: boolean } {
    var failed = !r || !!r["error"];
    var status = winnerSeat === null ? "refunded" : "settled";
    if (!failed && typeof r!["status"] === "string") status = String(r!["status"]);
    var deltas: { [userId: string]: number } = {};
    for (var i = 0; i < players.length; i++) {
      deltas[players[i]] = !failed && status === "settled" && winnerSeat !== null ? (i === winnerSeat ? STAKE : -STAKE) : 0;
    }
    return { status: status, deltas: deltas, wagerError: failed };
  }

  /** One log line per result or cancel (FIGHT-ON-009), so a storm of cancels is visible. */
  function logOutcome(logger: nkruntime.Logger, ctx: nkruntime.Context, state: DuelState, status: string, detail: string): void {
    logger.info("sproto duel " + ctx.matchId + " " + status + " " + detail + " frame=" + String(state.simFrame) +
      " wager=" + String(state.wager) + " players=" + state.players.join(","));
  }

  function cancel(nk: nkruntime.Nakama, logger: nkruntime.Logger, dispatcher: nkruntime.MatchDispatcher, ctx: nkruntime.Context, tick: number, state: DuelState,
    reason: string, seat: number | null, expected?: string): void {
    logOutcome(logger, ctx, state, "cancelled", "reason=" + reason + " seat=" + String(seat));
    if (state.wager) nk.sqlQuery("SELECT game.sproto_wager_refund($1, $2)::text AS r", [ctx.matchId, reason]);
    state.phase = "done";
    state.doneTick = tick;
    state.outcome = { status: "cancelled", reason: reason, seat: seat };
    if (expected) state.outcome.expected = expected;
    if (state.ranked) state.outcome.record = FighterRanked.cancelled(nk, logger, String(ctx.matchId), state, reason, seat);
    FighterRooms.releaseCode(nk, state);
    broadcast(dispatcher, state, OP_CANCEL, state.outcome);
  }

  var MAX_BATCH = 120;
  /**
   * Largest valid input mask: every button bit of Fighter's simulation set (its ALL_INPUTS,
   * 13 buttons from left = 1 to block = 4096). The bundle does not export it, and adding the
   * export would change its fingerprint; server/test/unit/sproto_duel_inputs.test.ts checks
   * this value against the input table in vendor/sproto-sim.js.
   */
  export var MAX_INPUT_MASK = 8191;

  /** Frames of `seat`'s stream the server holds: the client resends from here. */
  export function heldFrames(state: DuelState, seat: number): number {
    return state.inputBase + state.inputs[seat].length;
  }

  /**
   * Store a batch of one seat's own inputs; overlapping frames already received are ignored.
   * Only a batch that adds a frame counts as the stream advancing: re-sending an old batch does not
   * keep a frozen seat alive (FIGHT-ON-005). A gap is answered with an ACK.
   */
  function acceptInputs(state: DuelState, seat: number, body: { [key: string]: unknown }, tick: number): void {
    var start = Number(body["start"]), masks = body["masks"];
    if (!Array.isArray(masks) || masks.length > MAX_BATCH || !(start >= 0) || Math.floor(start) !== start) return;
    takeClaims(state, seat, body["checks"]);
    var have = heldFrames(state, seat);
    if (start > have) { state.ackDue[seat] = true; return; } // a gap: tell the client to resend from `have`
    var added = 0;
    for (var i = have - start; i < masks.length && have + added < INPUT_CAP; i++) {
      var mask = masks[i];
      if (typeof mask !== "number" || mask < 0 || mask > MAX_INPUT_MASK || Math.floor(mask) !== mask) break;
      state.inputs[seat].push(mask);
      added++;
    }
    if (added > 0) state.streamTick[seat] = tick;
    // The fight begins with the first frame of both: whoever loaded faster has waited until now (see standing).
    if (added > 0 && have === 0 && FighterRanked.rated(state)) state.streamTick[1 - seat] = tick;
  }

  /** A seat's stream advanced within STALL, or it has sent every frame the server takes (then it waits for the other). */
  function streamAlive(state: DuelState, seat: number, tick: number): boolean {
    return tick - state.streamTick[seat] <= STALL || heldFrames(state, seat) >= INPUT_CAP;
  }

  /** For a rated duel: the seats whose stream stands still. Until its first frame a page may take as long as for joining. */
  function standing(state: DuelState, tick: number): number[] {
    var loading = [0, 1].filter(function (seat) { return heldFrames(state, seat) === 0; });
    if (loading.length) return tick - state.startedTick > JOIN_TIMEOUT ? loading : [];
    return [0, 1].filter(function (seat) { return !streamAlive(state, seat, tick); });
  }

  /** Keep a seat's reported input-log checks ([frame, hash], at most 4) for comparison after the next step. */
  function takeClaims(state: DuelState, seat: number, checks: unknown): void {
    if (!Array.isArray(checks)) return;
    state.checking[seat] = true;
    var out: number[][] = [];
    for (var i = 0; i < checks.length && out.length < 4; i++) {
      var c = checks[i];
      if (!Array.isArray(c) || c.length !== 2) continue;
      var f = c[0], h = c[1];
      if (typeof f !== "number" || typeof h !== "number" || Math.floor(f) !== f || f < 0 || Math.floor(h) !== h || h < 0 || h > 0xffffffff) continue;
      out.push([f, h]);
    }
    state.claims[seat] = out;
  }

  /**
   * Compare each seat's reported checks with the server's log. Returns the first seat whose report
   * differs (its view of the inputs is not what the server simulated), or -1.
   */
  function compareClaims(state: DuelState): number {
    for (var seat = 0; seat < 2; seat++) {
      var claims = state.claims[seat];
      for (var i = 0; i < claims.length; i++) {
        var mine = state.checks[String(claims[i][0])];
        if (mine === undefined) continue;
        if (mine !== claims[i][1]) return seat;
        if (claims[i][0] > state.checked[seat]) state.checked[seat] = claims[i][0];
      }
    }
    return -1;
  }

  /** FNV-1a over one frame's input pair; Sproto-Fighter's src/net/rollback.ts computes the same. */
  export function hashPair(h: number, m0: number, m1: number): number {
    h = Math.imul(h ^ m0, 16777619) >>> 0;
    return Math.imul(h ^ m1, 16777619) >>> 0;
  }

  /**
   * Step the server's simulation for every frame both seats have sent, hashing the input log as it
   * goes. Returns the decision once there is one: a KO (`verified`), a double KO (`draw`), or the
   * frame limit (`time_up`, more health wins).
   */
  function advanceSim(state: DuelState): { seat: number | null; reason: string } | null {
    if (!state.game) return null;
    var game = JSON.parse(state.game) as { [key: string]: unknown };
    var n = Math.min(state.inputs[0].length, state.inputs[1].length);
    if (n === 0) return null;
    var decided: { seat: number | null; reason: string } | null = null;
    var stepped = 0;
    while (stepped < n && !decided) {
      var m0 = state.inputs[0][stepped], m1 = state.inputs[1][stepped];
      SprotoSim.step(game, [m0, m1]);
      stepped++;
      state.logHash = hashPair(state.logHash, m0, m1);
      var frame = state.simFrame++;
      var winner = game["winner"] as 0 | 1 | 2 | null;
      if (winner === 0 || winner === 1) decided = { seat: winner, reason: "verified" };
      else if (winner === 2) decided = { seat: null, reason: "draw" };
      else if (state.simFrame >= FRAME_LIMIT) {
        var fighters = game["fighters"] as { hp: number }[];
        var hp0 = Number(fighters[0].hp), hp1 = Number(fighters[1].hp);
        decided = { seat: hp0 > hp1 ? 0 : hp1 > hp0 ? 1 : null, reason: "time_up" };
      }
      if (decided || (frame + 1) % CHECK_EVERY === 0) state.checks[String(frame)] = state.logHash;
    }
    state.inputs[0].splice(0, stepped);
    state.inputs[1].splice(0, stepped);
    state.inputBase += stepped;
    for (var key in state.checks) if (Number(key) < state.simFrame - CHECK_EVERY * CHECKS_KEPT) delete state.checks[key];
    state.game = JSON.stringify(game);
    return decided;
  }

  export var handler: nkruntime.MatchHandler<DuelState> = {
    matchInit: function (_ctx, _logger, _nk, params) {
      var players = JSON.parse(String(params["players"])) as string[];
      var names = HubMatch.cleanNameMap(JSON.parse(String(params["names"] || "{}")), 32);
      var room = FighterRooms.fromParams(params, TICK_RATE);
      var state: DuelState = {
        players: players, wager: !room && params["wager"] === "1", sim: String(params["sim"]), names: names,
        present: {}, hello: {}, phase: "joining", createdTick: 0, startedTick: -1, leftTick: {},
        inputs: [[], []], inputBase: 0, streamTick: [0, 0], game: null, simFrame: 0, logHash: FNV_START, checks: {},
        claims: [[], []], checking: [false, false], checked: [-1, -1], verdict: null, msgCount: [0, 0], msgWindow: 0, ackDue: [false, false],
        doneTick: -1, outcome: null, room: room, ranked: FighterRanked.fromParams(params),
      };
      return { state: state, tickRate: TICK_RATE, label: JSON.stringify({ game: GAME_ID, wager: state.wager }) };
    },
    matchJoinAttempt: function (_ctx, _logger, _nk, _dispatcher, tick, state, presence) {
      if (state.phase === "done") return { state: state, accept: false, rejectMessage: "match_over" };
      if (seatOf(state, presence.userId) < 0) return { state: state, accept: false, rejectMessage: "not_a_player" };
      if (state.room) FighterRooms.expect(state, presence.userId, tick);
      return { state: state, accept: true };
    },
    matchJoin: function (_ctx, _logger, nk, dispatcher, tick, state, joined) {
      for (var i = 0; i < joined.length; i++) {
        // A second socket of the same player (reconnect, another tab) takes the seat; the old one goes.
        var old = state.present[joined[i].userId];
        if (old && old.sessionId !== joined[i].sessionId) {
          // The room goes on, so this CANCEL is for the old page alone, before it loses its place.
          if (FighterRooms.tellsReplaced(state)) sendTo(dispatcher, state, old.userId, OP_CANCEL, { status: "cancelled", reason: "open_elsewhere", seat: null });
          dispatcher.matchKick([old]);
        }
        state.present[joined[i].userId] = joined[i];
        delete state.leftTick[joined[i].userId];
        if (state.room) FighterRooms.joined(nk, state, joined[i], tick);
        // A rejoin mid-match: tell the new socket where to resume its stream (FIGHT-ON-004).
        var seat = seatOf(state, joined[i].userId);
        if (state.phase === "playing" && seat >= 0) sendTo(dispatcher, state, joined[i].userId, OP_ACK, { have: heldFrames(state, seat) });
      }
      return { state: state };
    },
    matchLeave: function (_ctx, _logger, _nk, _dispatcher, tick, state, left) {
      for (var i = 0; i < left.length; i++) {
        // Only the seat's current socket leaving counts; a replaced socket's late leave does not.
        var cur = state.present[left[i].userId];
        if (!cur || cur.sessionId !== left[i].sessionId) continue;
        state.present[left[i].userId] = null;
        state.leftTick[left[i].userId] = tick;
      }
      return { state: state };
    },
    matchLoop: function (ctx, logger, nk, dispatcher, tick, state, messages) {
      if (state.phase === "done") {
        if (state.ranked && state.ranked.owed) settleLate(nk, logger, dispatcher, ctx, tick, state);
        else if (tick - state.doneTick > LINGER) return null;
        return { state: state };
      }
      if (tick - state.msgWindow >= TICK_RATE) { state.msgWindow = tick; state.msgCount = [0, 0]; }
      var tickCount = [0, 0];
      // The page says HELLO once, as soon as its join is answered.
      messages = EarlyMessages.sort(nk, state, messages, tick, OP_HELLO, function (id) { return state.present[id]; });
      for (var m = 0; m < messages.length; m++) {
        var msg = messages[m], from = msg.sender.userId, seat = seatOf(state, from);
        if (seat < 0) continue;
        var live = state.present[from];
        if (!live || live.sessionId !== msg.sender.sessionId) continue; // a replaced or departed socket
        // A flood fills Nakama's match queue and pushes the opponent's inputs out: the flooder forfeits (FIGHT-ON-003).
        if (++state.msgCount[seat] > MAX_MSGS_PER_S || ++tickCount[seat] > MAX_MSGS_PER_TICK) {
          dispatcher.matchKick([live]);
          if (state.phase === "playing") close(nk, logger, dispatcher, ctx, tick, state, 1 - seat, "forfeit");
          else cancel(nk, logger, dispatcher, ctx, tick, state, "flood", seat);
          return { state: state };
        }
        var other = state.players[1 - seat];
        if (msg.opCode === OP_SIGNAL || msg.opCode === OP_RELAY) {
          var peer = state.present[other];
          if (peer && state.phase === "playing") dispatcher.broadcastMessage(msg.opCode, messageText(nk, msg.data), [peer], null, msg.opCode === OP_SIGNAL);
          continue;
        }
        var body: { [key: string]: unknown };
        try { body = JSON.parse(messageText(nk, msg.data)); } catch (e) { continue; }
        if (msg.opCode === OP_HELLO && state.phase === "joining") {
          if (body["sim"] !== SPROTO_SIM_VERSION) { cancel(nk, logger, dispatcher, ctx, tick, state, "sim_mismatch", seat, SPROTO_SIM_VERSION); return { state: state }; }
          if (SprotoSim.PLAYABLE_FIGHTERS.indexOf(String(body["fighter"])) < 0) { cancel(nk, logger, dispatcher, ctx, tick, state, "bad_fighter", seat); return { state: state }; }
          state.hello[from] = { fighter: String(body["fighter"]), stage: String(body["stage"] || "ranch").slice(0, 64) };
        } else if (msg.opCode === OP_INPUTS && state.phase === "playing") {
          acceptInputs(state, seat, body, tick);
        } else if (msg.opCode === OP_DESYNC && state.phase === "playing") {
          // The two screens disagree: neither view can be trusted to match the server's, so nobody is paid.
          logger.warn("sproto duel " + ctx.matchId + " desync reported by seat " + String(seat) + " " + JSON.stringify(body).slice(0, 200));
          cancel(nk, logger, dispatcher, ctx, tick, state, "desync", seat);
          return { state: state };
        }
      }
      if (state.phase === "joining") {
        var elsewhere = state.ranked ? FighterRanked.elsewhere(nk, String(ctx.matchId), state) : -1;
        if (elsewhere >= 0) { cancel(nk, logger, dispatcher, ctx, tick, state, "other_duel", elsewhere); return { state: state }; }
        if (state.hello[state.players[0]] && state.hello[state.players[1]] && state.present[state.players[0]] && state.present[state.players[1]]) {
          // Before any stake: a fighter another game's Relic unlocks needs that Relic on the account.
          for (var p = 0; p < 2; p++) {
            if (FighterRelics.allowed(nk, state.players[p], state.hello[state.players[p]].fighter)) continue;
            cancel(nk, logger, dispatcher, ctx, tick, state, "fighter_locked", p);
            return { state: state };
          }
          if (state.wager) {
            var guestSeat = -1;
            if (HubChat.isGuest(nk, logger, state.players[0])) guestSeat = 0;
            else if (HubChat.isGuest(nk, logger, state.players[1])) guestSeat = 1;
            if (guestSeat >= 0) {
              cancel(nk, logger, dispatcher, ctx, tick, state, "wager_guest", guestSeat);
              return { state: state };
            }
            if (!Flags.on(nk, "sproto_duel_wager", state.players[0], logger) || !Flags.on(nk, "sproto_duel_wager", state.players[1], logger)) {
              cancel(nk, logger, dispatcher, ctx, tick, state, "stakes_disabled", null);
              return { state: state };
            }
            var held = sql(nk, "SELECT game.sproto_wager_hold($1, $2::uuid, $3::uuid, $4, $5, $6)::text AS r",
              [ctx.matchId, state.players[0], state.players[1], STAKE, PAIR_LIMIT, DAILY_WIN_CAP]);
            if (!held || held["error"]) {
              var who = held && typeof held["user"] === "string" ? seatOf(state, String(held["user"])) : null;
              cancel(nk, logger, dispatcher, ctx, tick, state, held ? String(held["error"]) : "hold_failed", who);
              return { state: state };
            }
          }
          var terms = state.ranked ? FighterRanked.terms(nk, logger, String(ctx.matchId), state) : null;
          state.phase = "playing";
          state.startedTick = tick;
          state.streamTick = [tick, tick];
          var fighters = [state.hello[state.players[0]].fighter, state.hello[state.players[1]].fighter];
          state.game = JSON.stringify(SprotoSim.createState(fighters[0], "versus", fighters[1]));
          state.simFrame = 0;
          for (var s = 0; s < 2; s++) {
            var start: { [key: string]: unknown } = {
              seat: s, fighters: fighters, stage: state.hello[state.players[0]].stage,
              names: [state.names[state.players[0]] || "Player 1", state.names[state.players[1]] || "Player 2"],
              wager: state.wager ? { stake: STAKE, pot: STAKE * 2 } : null,
            };
            if (terms) start.ranked = terms[s];
            sendTo(dispatcher, state, state.players[s], OP_START, start);
          }
        } else {
          var over = state.room ? FighterRooms.over(nk, state, tick, TICK_RATE) : tick - state.createdTick > JOIN_TIMEOUT ? "join_timeout" : "";
          if (over) cancel(nk, logger, dispatcher, ctx, tick, state, over, null);
        }
        return { state: state };
      }
      // playing: advance the server's simulation as far as both input streams allow
      if (!state.verdict) {
        var decided = advanceSim(state);
        if (decided) state.verdict = { seat: decided.seat, reason: decided.reason, frame: state.simFrame - 1, tick: tick };
      }
      // Each seat's view of the inputs must be the log the server simulated (FIGHT-ON-006).
      var differs = compareClaims(state);
      if (differs >= 0) { cancel(nk, logger, dispatcher, ctx, tick, state, "input_mismatch", differs); return { state: state }; }
      if (state.verdict) {
        // Settle once every seat that reports checks has confirmed the decided frame, or after VERDICT_WAIT.
        var v = state.verdict;
        var confirmed = (!state.checking[0] || state.checked[0] >= v.frame) && (!state.checking[1] || state.checked[1] >= v.frame);
        if (confirmed || tick - v.tick >= VERDICT_WAIT) close(nk, logger, dispatcher, ctx, tick, state, v.seat, v.reason);
        return { state: state };
      }
      if ((tick - state.startedTick) % ACK_EVERY === 0) state.ackDue = [true, true];
      for (var k = 0; k < 2; k++) {
        if (state.ackDue[k]) sendTo(dispatcher, state, state.players[k], OP_ACK, { have: heldFrames(state, k) });
        state.ackDue[k] = false;
      }
      var gone: number[] = [];
      var rated = FighterRanked.rated(state);
      for (var g = 0; g < 2; g++) {
        var left = state.leftTick[state.players[g]];
        var stalled = !rated && !streamAlive(state, g, tick) && streamAlive(state, 1 - g, tick);
        if ((left !== undefined && tick - left > RECONNECT) || stalled) gone.push(g);
      }
      if (gone.length === 2) { close(nk, logger, dispatcher, ctx, tick, state, null, "both_left"); return { state: state }; }
      if (gone.length === 1) { close(nk, logger, dispatcher, ctx, tick, state, 1 - gone[0], "forfeit"); return { state: state }; }
      if (rated && presences(state).length === 2) {
        // Both are here and the fight stands still. The hub cannot see on which side the trouble is, so no rating changes.
        var still = standing(state, tick);
        if (still.length) { cancel(nk, logger, dispatcher, ctx, tick, state, "stalled", still.length === 1 ? still[0] : null); return { state: state }; }
      }
      if (tick - state.startedTick > MAX_PLAY) close(nk, logger, dispatcher, ctx, tick, state, null, "timeout");
      return { state: state };
    },
    matchTerminate: function (ctx, logger, nk, dispatcher, tick, state, graceSeconds) {
      if (state.phase !== "done") cancel(nk, logger, dispatcher, ctx, tick, state, "server_shutdown", null);
      else if (state.ranked && state.ranked.owed) {
        // The match goes on until that time is up.
        FighterRanked.stopping(state, tick, TICK_RATE, graceSeconds);
        settleLate(nk, logger, dispatcher, ctx, tick, state);
      }
      return { state: state };
    },
    matchSignal: function (ctx, logger, nk, dispatcher, tick, state, data) {
      if (!state.room) return { state: state, data: data };
      var heard = FighterRooms.hear(state, data, tick);
      if (heard.ends) cancel(nk, logger, dispatcher, ctx, tick, state, heard.ends, null);
      return { state: state, data: JSON.stringify(heard.error ? { ok: false, error: heard.error } : { ok: true }) };
    },
  };

  // When matchLoop throws, Nakama stops the match without calling matchTerminate, so a held
  // wager would wait for the 20-minute sweep. End the match here through cancel instead
  // (refund, CANCEL to both players).
  var unguardedLoop = handler.matchLoop;
  handler.matchLoop = function (ctx, logger, nk, dispatcher, tick, state, messages) {
    try {
      return unguardedLoop(ctx, logger, nk, dispatcher, tick, state, messages);
    } catch (e) {
      logger.error("sproto duel " + ctx.matchId + " loop error " + String(e));
      if (state.phase === "done") return null;
      try {
        cancel(nk, logger, dispatcher, ctx, tick, state, "server_error", null);
      } catch (e2) {
        logger.error("sproto duel " + ctx.matchId + " cancel after loop error failed " + String(e2));
        return null;
      }
      return { state: state };
    }
  };

  /** Matchmaker pairs for this game become a duel match (both players must ask for the same wager setting and simulation). */
  export function onMatched(_ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, matches: nkruntime.MatchmakerResult[]): string | void {
    if (matches.length !== 2) return;
    for (var i = 0; i < 2; i++) if (matches[i].properties["game"] !== GAME_ID) return;
    var a = matches[0], b = matches[1];
    if (a.presence.userId === b.presence.userId) return;
    if (a.properties["wager"] !== b.properties["wager"] || a.properties["sim"] !== b.properties["sim"]) return;
    if (Maint.on(nk)) return;
    if (a.properties["wager"] === "1" && (!Flags.on(nk, "sproto_duel_wager", a.presence.userId, logger) || !Flags.on(nk, "sproto_duel_wager", b.presence.userId, logger))) return;
    // Refund anything a crashed match left in escrow.
    expireHeld(nk, WAGER_EXPIRE_AGE);
    var names: { [userId: string]: string } = {};
    names[a.presence.userId] = HubMatch.cleanName(a.presence.username, 32);
    names[b.presence.userId] = HubMatch.cleanName(b.presence.username, 32);
    var id = nk.matchCreate(MATCH_NAME, {
      players: JSON.stringify([a.presence.userId, b.presence.userId]), names: JSON.stringify(names),
      wager: a.properties["wager"] === "1" ? "1" : "0", sim: String(a.properties["sim"]),
    });
    logger.info("sproto duel created " + id);
    return id;
  }
}

// Sproto Fighter runs on the hub session, so hub-scope tickets may matchmake for it.
HubGames.register({ game: SprotoDuel.GAME_ID, matchmaker: SprotoDuel.onMatched, hubScope: true });

// Default off. Free duels do not read it. A missing row stays off.
HubSchema.register({
  id: "0049_sproto_duel_wager_flag",
  statements: [
    `INSERT INTO game.server_flags (key, state) VALUES ('sproto_duel_wager', 'off') ON CONFLICT (key) DO NOTHING`,
  ],
});
