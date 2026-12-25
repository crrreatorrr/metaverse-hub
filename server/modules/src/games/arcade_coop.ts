// Sproto Arcade 2P co-op (protocol v1, the shared contract with crrreatorrr/Sproto-Arcade).
//
// A lockstep relay: the two clients run the same deterministic story sim from a server-issued
// seed, and the match only relays inputs, compares state hashes and settles the reward. It runs
// no sim. Rooms are 2 seats (0 and 1), found by a 5-letter code or by the quick list.
//
// Rewards are settled here once per match: a clear both present seats report, on the match's
// level, with hashes agreeing through the last checked tick and no god mode, pays each present
// account that passes the AFK check (its non-zero input frames are at least half the ticks it
// received) 20 Tickets as `arcade_clear` (levels 1-14) and, on level 1, the Breakwater Coin through
// `arcade.boss_defeated` {boss:"bront"}. Both go through the single-player calls (game.earn_tickets
// via HubEconomy.earn, game.apply_event via HubRpc.grantEvent) with the seat's own game session,
// so caps, the session lease and idempotency are the same; keys are scoped to this match.
//
// Resync (additions within protocol v1; older clients keep working as before):
// - OP_DESYNC carries `source`, the seat whose OP_SNAPSHOT is relayed. It is seat 0 until a seat
//   comes back mid-run; then it is the seat that stayed. Only the source's snapshot is relayed.
// - A seat back mid-run gets START but no GO (GO would restart a run in progress). If it sends
//   READY (a reloaded page that has loaded) it gets GO. Each time both seats are sent OP_DESYNC
//   {tick, count, source, resync:"rejoin"}, which is a request to resync, not a failed check.
// - A snapshot may go up in parts, {tick, part, parts, data}, each body at most
//   SNAPSHOT_PART_BYTES encoded, so it fits the socket limit; the other seat gets {tick, state}
//   with the `data` strings joined in part order.
//
// The check (docs/contracts/result-checks.md): with the flag `check_arcade` on, a match of two pages of the same
// game version, which they name as `sim` in HELLO, is written down while it runs. A clear that counts is stored
// when the match closes, long after its OUTCOME, and the check worker plays it again. The format is the game's:
// docs/COOP-CHECK.md in its repository. No message depends on it.
//
// A party's trip has a room of its own for its two travellers (`partyRoom` below, docs/contracts/social-travel.md §7.5).
// It is a room with a `roster` among its parameters. Without one `state.party` is null, and nothing here is different.
namespace ArcadeCoop {
  export var MATCH_NAME = "sproto_arcade_coop";
  export var GAME_ID = "sproto-arcade";
  export var PROTOCOL = 1;
  export var SEATS = 2;
  export var TICK_RATE = 30;
  export var LEVELS = 14;
  export var GRACE_S = 15;
  export var LOBBY_TIMEOUT_S = 600;
  export var LOAD_TIMEOUT_S = 120;
  /** How long a party's room waits for its two travellers, and once more from the moment both have been there. */
  export var JOIN_S = 120;
  export var MAX_DESYNCS = 3;
  /** OP_SEAT_DROP's tick is at least this far past the latest relayed input. */
  export var DROP_LEAD_TICKS = 10;
  export var TICKETS = 20;
  export var CLEAR_REASON = "arcade_clear";
  export var RELIC_EVENT = "arcade.boss_defeated";
  export var RELIC_DATA = { boss: "bront" };
  export var CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  export var CODE_LENGTH = 5;
  export var COLLECTION = "arcade_coop";
  export var SYSTEM_USER = "00000000-0000-0000-0000-000000000000";
  /** Frames per OP_INPUT and the largest snapshot body we relay. */
  export var MAX_FRAMES = 32;
  export var MAX_SNAPSHOT = 262144;
  /**
   * A snapshot over the socket limit (4,096 bytes a message in dev, 8,192 in production; a larger
   * one closes the sender's socket with 1009) goes up in parts. Each OP_SNAPSHOT part's JSON body
   * should be at most this many UTF-8 bytes: with base64 and Nakama's envelope that is under 3 KB.
   */
  export var SNAPSHOT_PART_BYTES = 2048;
  export var MAX_SNAPSHOT_PARTS = 128;

  export var OP = {
    HELLO: 1,
    LOBBY: 2,
    START: 3,
    READY: 4,
    GO: 5,
    INPUT: 10,
    HASH: 11,
    DESYNC: 12,
    SNAPSHOT: 13,
    RESULT: 14,
    OUTCOME: 15,
    PEER: 16,
    SEAT_DROP: 17,
    PING: 18,
    CANCEL: 19,
  };

  var PILOT = /^[A-Za-z0-9_-]{1,32}$/;
  var CODE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{5}$/;
  /** The version of the game's simulation, as its pages name it. */
  var SIM = /^[0-9a-f]{16}$/;

  export interface Seat {
    seat: number;
    userId: string;
    /** Game session id (ctx.vars.sid) from the join, for the reward calls. */
    sid: string;
    name: string;
    pilot: string;
    /** From HELLO; "" when the page did not say. */
    sim: string;
    presence: nkruntime.Presence | null;
    present: boolean;
    hello: boolean;
    ready: boolean;
    /** Server tick the seat went away, -1 while present. */
    awayTick: number;
    /** Sim ticks this seat's inputs cover (the next expected `from`). */
    covered: number;
    /** Distinct ticks actually received (a reconnect gap is not counted). */
    received: number;
    /** Non-zero frames among those ticks. */
    nonZero: number;
    result: { status: string; level: number; tick: number; god: boolean } | null;
    dropped: boolean;
  }

  /** A snapshot coming up in parts from the source seat. */
  export interface SnapshotParts {
    tick: number;
    parts: number;
    got: number;
    bytes: number;
    data: { [part: string]: string };
  }

  /** What a room of a party's trip knows more than any other. */
  export interface Party {
    /** Who may come in. Whoever is dropped is taken off it. Empty: nobody. */
    roster: string[];
    joinTicks: number;
    /** Tick the current wait began. */
    since: number;
    /** Who was there first, "" before that. */
    first: string;
    /** The other one has been there as well. */
    both: boolean;
    /** Why the room was called off, "" while it was not. */
    ended: string;
    /** By account: the game session of the page that was let in last. Only the join check hears it. */
    sids: { [userId: string]: string };
  }

  export interface State extends EarlyMessages.Waiting {
    code: string;
    quick: boolean;
    /** A quick room's game version, "" when the page that opened it did not say. */
    sim: string;
    level: number;
    seed: number;
    phase: string;
    seats: (Seat | null)[];
    createdTick: number;
    phaseTick: number;
    /** Hashes by sim tick: [seat0, seat1]. */
    hashes: { [tick: string]: (string | null)[] };
    lastChecked: number;
    lastCheckOk: boolean;
    desyncs: number;
    /** The seat whose snapshot is relayed: 0, or after a rejoin mid-run the seat that stayed. */
    source: number;
    snap: SnapshotParts | null;
    /** Highest sim tick any relayed input covers. */
    lastInputTick: number;
    settled: boolean;
    endTick: number;
    /** null: a room with a code, or a quick one. */
    party: Party | null;
  }

  function seatsOf(state: State): Seat[] {
    var out: Seat[] = [];
    for (var i = 0; i < state.seats.length; i++) if (state.seats[i]) out.push(state.seats[i] as Seat);
    return out;
  }

  function seatOfUser(state: State, userId: string): Seat | null {
    for (var i = 0; i < state.seats.length; i++) {
      var s = state.seats[i];
      if (s && s.userId === userId) return s;
    }
    return null;
  }

  function livePresences(state: State, except?: number): nkruntime.Presence[] {
    var out: nkruntime.Presence[] = [];
    for (var i = 0; i < state.seats.length; i++) {
      var s = state.seats[i];
      if (s && s.present && s.presence && s.seat !== except) out.push(s.presence);
    }
    return out;
  }

  function send(dispatcher: nkruntime.MatchDispatcher, op: number, body: unknown, to: nkruntime.Presence[]): void {
    if (!to.length) return;
    dispatcher.broadcastMessage(op, JSON.stringify(body), to, null, true);
  }

  function text(nk: nkruntime.Nakama, data: string | ArrayBuffer | null | undefined): string {
    if (typeof data === "string") return data;
    if (data && typeof (data as ArrayBuffer).byteLength === "number") return nk.binaryToString(data as ArrayBuffer);
    return "";
  }

  function parse(raw: string, max: number): { [key: string]: unknown } | null {
    if (!raw || raw.length > max) return null;
    try {
      var v = JSON.parse(raw) as unknown;
      if (!v || typeof v !== "object" || Object.prototype.toString.call(v) === "[object Array]") return null;
      return v as { [key: string]: unknown };
    } catch (_e) {
      return null;
    }
  }

  function isInt(v: unknown): boolean {
    return typeof v === "number" && isFinite(v) && Math.floor(v) === v;
  }

  function labelOf(state: State): string {
    var n = 0;
    for (var i = 0; i < state.seats.length; i++) if (state.seats[i]) n++;
    return JSON.stringify({
      game: GAME_ID,
      mode: "coop",
      v: PROTOCOL,
      quick: state.quick ? 1 : 0,
      level: state.level,
      open: state.phase === "lobby" && n < SEATS && !state.party ? 1 : 0,
      players: n,
      sim: state.sim || undefined,
    });
  }

  function relabel(dispatcher: nkruntime.MatchDispatcher, state: State): void {
    dispatcher.matchLabelUpdate(labelOf(state));
  }

  function lobbyBody(state: State): { [key: string]: unknown } {
    var seats: { [key: string]: unknown }[] = [];
    for (var i = 0; i < state.seats.length; i++) {
      var s = state.seats[i];
      if (s) seats.push({ seat: s.seat, name: s.name, pilot: s.pilot, present: s.present });
    }
    return { code: state.code, level: state.level, seats: seats };
  }

  function startBody(state: State, seat: number): { [key: string]: unknown } {
    var a = state.seats[0], b = state.seats[1];
    return {
      levelIndex: state.level - 1,
      pilots: [a ? a.pilot : "", b ? b.pilot : ""],
      seed: state.seed,
      seat: seat,
      names: [a ? a.name : "", b ? b.name : ""],
    };
  }

  /** A uint32 from the server's CSPRNG (uuidv4), never from a client. */
  function serverSeed(nk: nkruntime.Nakama): number {
    var hex = nk.sha256Hash(nk.uuidv4()).slice(0, 8);
    return parseInt(hex, 16) >>> 0;
  }

  function shortHash(nk: nkruntime.Nakama, value: string): string {
    return nk.sha256Hash(value).slice(0, 16);
  }

  // ----- codes (server-only storage, permission 0) -----

  function readCode(nk: nkruntime.Nakama, code: string): nkruntime.StorageObject | null {
    var rows = nk.storageRead([{ collection: COLLECTION, key: "code:" + code, userId: SYSTEM_USER }]);
    return rows && rows.length ? rows[0] : null;
  }

  function reserveCode(nk: nkruntime.Nakama, code: string): boolean {
    try {
      nk.storageWrite([{ collection: COLLECTION, key: "code:" + code, userId: SYSTEM_USER, value: { matchId: "" }, version: "*", permissionRead: 0, permissionWrite: 0 }]);
      return true;
    } catch (_e) {
      return false;
    }
  }

  function bindCode(nk: nkruntime.Nakama, code: string, matchId: string): void {
    nk.storageWrite([{ collection: COLLECTION, key: "code:" + code, userId: SYSTEM_USER, value: { matchId: matchId }, permissionRead: 0, permissionWrite: 0 }]);
  }

  export function releaseCode(nk: nkruntime.Nakama, code: string): void {
    if (!code) return;
    try {
      nk.storageDelete([{ collection: COLLECTION, key: "code:" + code, userId: SYSTEM_USER }]);
    } catch (_e) {
      // Already gone.
    }
  }

  function newCode(nk: nkruntime.Nakama): string {
    for (var attempt = 0; attempt < 16; attempt++) {
      var hex = nk.sha256Hash(nk.uuidv4());
      var code = "";
      for (var i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET.charAt(parseInt(hex.substr(i * 2, 2), 16) % CODE_ALPHABET.length);
      var row = readCode(nk, code);
      if (row) {
        // A code whose match ended can be reused.
        var held = String(row.value["matchId"] || "");
        if (held && nk.matchGet(held)) continue;
        releaseCode(nk, code);
      }
      if (reserveCode(nk, code)) return code;
    }
    return "";
  }

  // ----- the record for the check -----

  /** 30 minutes, the longest run the check file takes. */
  var MAX_RUN_TICKS = 60 * 60 * 30;
  /** Pages send no frame for the first ticks, and both play empty ones there. */
  var INPUT_DELAY = 4;
  /** A record of more characters than this is not stored (checks.ts), so it is not kept either: see grow. */
  var MAX_RECORD = 64 * 1024;

  interface Recording {
    sim: string;
    level: number;
    seed: number;
    players: string[];
    pilots: string[];
    /** By seat: the mask of each tick, plus 1. 0: no frame came. */
    masks: Uint16Array[];
    hashes: { [tick: string]: (string | null)[] };
    drops: { seat: number; tick: number }[];
    results: ({ status: string; level: number; tick: number; god: boolean } | null)[];
    /** By seat: its connection was gone, or it joined again, since START. */
    broken: boolean[];
    rejoined: boolean;
    /** The characters it takes at least. */
    size: number;
    /** More of them than the queue takes, so nothing is kept any more. */
    tooLong: boolean;
    /**
     * By seat, once the match has ended with a clear that counts: it stayed and was not idle, so it can earn the
     * title. That a cap or a closed session refused its Tickets does not matter. null: nothing to store.
     */
    title: boolean[] | null;
  }

  // Here and not in the match state, which Nakama copies. Each match has its own engine, so this holds one entry.
  let recordings: { [matchId: string]: Recording } | null = null;

  function recordingOf(matchId: string): Recording | null {
    return (recordings && recordings[matchId]) || null;
  }

  /** At START. Never throws. */
  function startRecording(nk: nkruntime.Nakama, logger: nkruntime.Logger, state: State, matchId: string): void {
    try {
      var a = state.seats[0] as Seat, b = state.seats[1] as Seat;
      if (!matchId || !a.sim || a.sim !== b.sim) return;
      if (!HubChecks.wanted(nk, logger, GAME_ID, [a.userId, b.userId])) return;
      if (!recordings) recordings = {};
      recordings[matchId] = {
        sim: a.sim,
        level: state.level,
        seed: state.seed,
        players: [a.userId, b.userId],
        pilots: [a.pilot, b.pilot],
        masks: [new Uint16Array(0), new Uint16Array(0)],
        hashes: {},
        drops: [],
        results: [null, null],
        broken: [false, false],
        rejoined: false,
        size: 0,
        tooLong: false,
        title: null,
      };
    } catch (e) {
      logger.warn("arcade coop " + matchId + " is not recorded: " + String(e));
    }
  }

  /** Counts characters. Past the limit it lets go of what it holds; closeRecording says so in the log. */
  function grow(rec: Recording, characters: number): void {
    rec.size += characters;
    if (rec.size <= MAX_RECORD) return;
    rec.tooLong = true;
    rec.masks = [new Uint16Array(0), new Uint16Array(0)];
    rec.hashes = {};
  }

  /**
   * Frames that went on to the other seat. The first copy of a tick counts; a page sends some again after a short
   * break. This runs for every input message of every match, so it does as little as it can.
   */
  function recordFrames(matchId: string, seat: number, from: number, frames: number[]): void {
    var rec = recordingOf(matchId);
    if (!rec || rec.tooLong) return;
    var masks = rec.masks[seat];
    var end = Math.min(from + frames.length, MAX_RUN_TICKS + 1);
    if (end > masks.length) {
      // Twice as long each time, from two minutes on.
      masks = new Uint16Array(Math.min(Math.max(7200, end, masks.length * 2), MAX_RUN_TICKS + 1));
      masks.set(rec.masks[seat]);
      rec.masks[seat] = masks;
    }
    var runs = 0;
    for (var tick = Math.max(1, from); tick < end; tick++) {
      if (masks[tick]) continue;
      var mask = frames[tick - from] + 1;
      masks[tick] = mask;
      if (masks[tick - 1] !== mask) runs++;
    }
    // Each is "0,1," at least.
    grow(rec, runs * 4);
  }

  /** Copied when it arrives: the match forgets a pair once it has compared it. The first one of a seat counts. */
  function recordHash(matchId: string, seat: number, tick: number, hash: string): void {
    var rec = recordingOf(matchId);
    if (!rec || rec.tooLong || tick < 1 || tick > MAX_RUN_TICKS) return;
    var row = rec.hashes[tick] || (rec.hashes[tick] = [null, null]);
    if (row[seat] !== null) return;
    row[seat] = hash;
    if (row[1 - seat] !== hash) grow(rec, hash.length + 4);
  }

  /** The seat's connection is gone, or it joined again. */
  function recordBreak(matchId: string, seat: number): void {
    var rec = recordingOf(matchId);
    if (rec) rec.broken[seat] = true;
  }

  /** The partner of a dropped seat plays on without the frames it did not get. After a break of its own nobody knows which those are. */
  function recordDrop(matchId: string, seat: number, tick: number): void {
    var rec = recordingOf(matchId);
    if (!rec) return;
    rec.drops.push({ seat: seat, tick: tick });
    if (rec.broken[1 - seat]) rec.rejoined = true;
  }

  /** Is a frame of this seat missing, up to the tick its page cleared the level on? */
  function frameMissing(rec: Recording, seat: number): boolean {
    var result = rec.results[seat];
    var masks = rec.masks[seat];
    var end = Math.min(result ? result.tick : 0, MAX_RUN_TICKS);
    for (var tick = INPUT_DELAY + 1; tick <= end; tick++) if (!masks[tick]) return true;
    return false;
  }

  /** [mask, ticks, mask, ticks, …] from tick 1 on, -1 for ticks without a frame. */
  function runsOf(masks: Uint16Array): number[] {
    var last = masks.length - 1;
    while (last > 0 && !masks[last]) last--;
    var runs: number[] = [];
    var from = 1;
    for (var tick = 2; tick <= last + 1; tick++) {
      if (tick <= last && masks[tick] === masks[from]) continue;
      runs.push(masks[from] - 1, tick - from);
      from = tick;
    }
    return runs;
  }

  /**
   * When the match closes, however it ended: hands a clear that counts to the check, and forgets the recording. Its
   * players have their OUTCOME by then. Never throws.
   */
  function closeRecording(nk: nkruntime.Nakama, logger: nkruntime.Logger, matchId: string): void {
    var rec = recordingOf(matchId);
    if (recordings) delete recordings[matchId];
    if (!rec || !rec.title) return;
    if (rec.tooLong) {
      // As HubChecks.add says it of a record that it measures itself.
      var cleared = Math.max(rec.results[0] ? rec.results[0].tick : 0, rec.results[1] ? rec.results[1].tick : 0);
      logger.warn("result check: " + GAME_ID + " " + matchId + " not recorded: record of more than " + String(MAX_RECORD) + " characters, cleared on tick " + String(cleared));
      return;
    }
    try {
      var dropped = [false, false];
      for (var i = 0; i < rec.drops.length; i++) dropped[rec.drops[i].seat] = true;
      var gap = (!dropped[0] && frameMissing(rec, 0)) || (!dropped[1] && frameMissing(rec, 1));
      var ticks = Object.keys(rec.hashes).map(Number).sort(function (x, y) { return x - y; });
      var hashes: (number | string | null)[][] = [];
      for (var k = 0; k < ticks.length; k++) {
        var row = rec.hashes[ticks[k]];
        hashes.push(row[0] === row[1] ? [ticks[k], row[0]] : [ticks[k], row[0], row[1]]);
      }
      HubChecks.add(nk, logger, {
        game: GAME_ID,
        matchId: matchId,
        sim: rec.sim,
        players: rec.players,
        title: rec.title,
        said: { results: rec.results },
        record: {
          format: 1,
          sim: rec.sim,
          level: rec.level,
          seed: rec.seed,
          pilots: rec.pilots,
          inputs: [runsOf(rec.masks[0]), runsOf(rec.masks[1])],
          drops: rec.drops,
          hashes: hashes,
          results: rec.results,
          rejoined: rec.rejoined || gap,
        },
      });
    } catch (e) {
      logger.warn("arcade coop " + matchId + " is not stored for the check: " + String(e));
    }
  }

  // ----- reward settlement -----

  function afkOk(seat: Seat): boolean {
    return seat.received > 0 && seat.nonZero >= 0.5 * seat.received;
  }

  /**
   * Pays one seat. Errors (a cap, a closed session) pay nothing and are logged, never thrown; the
   * seat's OP_OUTCOME then says why in `rewards.refused` (for example `daily_ticket_cap`,
   * `session_ticket_cap`, `session_closed`, or `error` when the call itself failed).
   */
  function paySeat(nk: nkruntime.Nakama, logger: nkruntime.Logger, state: State, matchId: string, seat: Seat): { tickets: number; relics: string[]; refused?: string } {
    var out: { tickets: number; relics: string[]; refused?: string } = { tickets: 0, relics: [] as string[] };
    var who = { userId: seat.userId, sid: seat.sid, game: GAME_ID };
    var scope = "arcade-coop:" + shortHash(nk, matchId) + ":L" + String(state.level);
    try {
      var earned = HubEconomy.earn(nk, who, TICKETS, CLEAR_REASON, scope + ":clear");
      // game.take_ticket_credit refuses a credit that does not fit a cap (no partial credit), so a
      // success always paid TICKETS.
      if (!earned.error) out.tickets = TICKETS;
      else {
        out.refused = String(earned.error);
        logger.info("arcade coop tickets refused " + String(earned.error) + " user " + seat.userId);
      }
    } catch (e) {
      out.refused = "error";
      logger.warn("arcade coop tickets failed " + String(e));
    }
    if (state.level === 1) {
      try {
        // This match relays inputs and runs no sim, so the clear is the players' word.
        var granted = HubRpc.grantEvent(nk, logger, who, RELIC_EVENT, RELIC_DATA, scope + ":coin", "reported");
        if (!granted.error && typeof granted.granted === "string") out.relics.push(String(granted.granted));
      } catch (e) {
        logger.warn("arcade coop relic failed " + String(e));
      }
    }
    return out;
  }

  /** Settle once both present seats have a result (or one seat is left). */
  function maybeSettle(nk: nkruntime.Nakama, logger: nkruntime.Logger, dispatcher: nkruntime.MatchDispatcher, tick: number, state: State, matchId: string): void {
    if (state.settled || state.phase !== "play") return;
    var present: Seat[] = [];
    for (var i = 0; i < state.seats.length; i++) {
      var s = state.seats[i];
      if (s && !s.dropped) present.push(s);
    }
    if (!present.length) return;
    for (var j = 0; j < present.length; j++) if (!present[j].result) return;
    state.settled = true;
    state.phase = "done";
    state.endTick = tick;
    var first = present[0].result as { status: string; level: number; tick: number; god: boolean };
    var agree = true;
    var god = false;
    for (var k = 0; k < present.length; k++) {
      var r = present[k].result as { status: string; level: number; tick: number; god: boolean };
      if (r.status !== first.status || r.level !== first.level) agree = false;
      if (r.god) god = true;
    }
    var status = agree ? first.status : "abort";
    var reason = "";
    if (!agree) reason = "disagree";
    else if (first.status === "clear") {
      if (first.level !== state.level) reason = "level";
      else if (state.lastChecked >= 0 && !state.lastCheckOk) reason = "desync";
      else if (god) reason = "god";
    }
    var payable = agree && first.status === "clear" && !reason && state.level >= 1 && state.level <= LEVELS;
    var title = [false, false];
    for (var p = 0; p < present.length; p++) {
      var seat = present[p];
      var rewards: { tickets: number; relics: string[]; refused?: string } = { tickets: 0, relics: [] as string[] };
      var seatReason = reason;
      if (payable && !afkOk(seat)) seatReason = "afk";
      else if (payable) {
        rewards = paySeat(nk, logger, state, matchId, seat);
        title[seat.seat] = true;
      }
      var body: { [key: string]: unknown } = { status: status, rewards: rewards };
      if (seatReason) body.reason = seatReason;
      if (seat.present && seat.presence) send(dispatcher, OP.OUTCOME, body, [seat.presence]);
    }
    var rec = recordingOf(matchId);
    if (rec && (title[0] || title[1])) rec.title = title;
    logger.info("arcade coop settled " + matchId + " level " + String(state.level) + " status " + status + (reason ? " reason " + reason : ""));
  }

  function cancel(nk: nkruntime.Nakama, dispatcher: nkruntime.MatchDispatcher, tick: number, state: State, reason: string): void {
    send(dispatcher, OP.CANCEL, { reason: reason }, livePresences(state));
    state.phase = "done";
    state.settled = true;
    state.endTick = tick;
    if (state.party) state.party.ended = reason;
    releaseCode(nk, state.code);
  }

  function endUnrewarded(dispatcher: nkruntime.MatchDispatcher, tick: number, state: State, reason: string): void {
    send(dispatcher, OP.OUTCOME, { status: "abort", reason: reason, rewards: { tickets: 0, relics: [] } }, livePresences(state));
    state.phase = "done";
    state.settled = true;
    state.endTick = tick;
  }

  // ----- the room of a party's trip -----

  /** Parameters are strings. A list that cannot be read lets nobody in. */
  function partyOf(params: { [key: string]: unknown }): Party | null {
    if (!params || params.roster === undefined) return null;
    var roster: string[] = [];
    try {
      var list = JSON.parse(String(params.roster)) as unknown;
      if (Object.prototype.toString.call(list) === "[object Array]") roster = (list as unknown[]).map(String);
    } catch (_e) {
      roster = [];
    }
    var joinS = Number(params.joinS);
    return { roster: roster, joinTicks: (joinS > 0 ? joinS : JOIN_S) * TICK_RATE, since: 0, first: "", both: false, ended: "", sids: {} };
  }

  /** The second of the two is there for the first time: from now on both have the whole time to get started. */
  function partyArrived(state: State, userId: string, tick: number): void {
    var party = state.party;
    if (!party || party.both) return;
    if (!party.first) party.first = userId;
    else if (party.first !== userId) {
      party.both = true;
      party.since = tick;
    }
  }

  /**
   * An account that is not on the trip any more. Before the start that ends the room, whether the account is in it or
   * not: a run starts by itself as soon as both are there, and nobody else can take the place. A run goes on as it is.
   */
  function partyDrop(nk: nkruntime.Nakama, dispatcher: nkruntime.MatchDispatcher, tick: number, state: State, userId: string): void {
    var party = state.party as Party;
    var left = party.roster.filter(function (id) { return id !== userId; });
    if (left.length === party.roster.length) return;
    party.roster = left;
    if (state.phase === "lobby") cancel(nk, dispatcher, tick, state, "peer_left");
  }

  // ----- match handlers -----

  export function matchInit(_ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, params: { [key: string]: unknown }): { state: State; tickRate: number; label: string } {
    var level = Math.floor(Number(params && params.level));
    if (!(level >= 1 && level <= LEVELS)) level = 1;
    var state: State = {
      code: params && typeof params.code === "string" ? params.code : "",
      quick: !!(params && params.quick === "1"),
      sim: params && typeof params.sim === "string" ? params.sim : "",
      level: level,
      seed: serverSeed(nk),
      phase: "lobby",
      seats: [null, null],
      createdTick: 0,
      phaseTick: 0,
      hashes: {},
      lastChecked: -1,
      lastCheckOk: true,
      desyncs: 0,
      source: 0,
      snap: null,
      lastInputTick: -1,
      settled: false,
      endTick: -1,
      party: partyOf(params),
    };
    logger.info("arcade coop up level " + String(level) + (state.code ? " code " + state.code : state.party ? " party" : " quick"));
    return { state: state, tickRate: TICK_RATE, label: labelOf(state) };
  }

  export function matchJoinAttempt(ctx: nkruntime.Context, _logger: nkruntime.Logger, _nk: nkruntime.Nakama, _dispatcher: nkruntime.MatchDispatcher, tick: number, state: State, presence: nkruntime.Presence, _metadata: { [key: string]: unknown }): { state: State; accept: boolean; rejectMessage?: string } {
    var vars = ctx.vars || null;
    if (!presence || !presence.userId) return { state: state, accept: false, rejectMessage: "unauthorized" };
    if (!vars || vars["scope"] !== "game" || vars["game"] !== GAME_ID || !vars["sid"]) return { state: state, accept: false, rejectMessage: "wrong_scope" };
    if (state.phase === "done") return { state: state, accept: false, rejectMessage: "ended" };
    var sid = String(vars["sid"]);
    var mine = seatOfUser(state, presence.userId);
    if (mine && mine.dropped) return { state: state, accept: false, rejectMessage: "dropped" };
    if (!mine && state.party && state.party.roster.indexOf(presence.userId) < 0) return { state: state, accept: false, rejectMessage: "not_in_roster" };
    if (state.party) state.party.sids[presence.userId] = sid;
    if (mine) {
      mine.sid = sid;
      return { state: state, accept: true };
    }
    if (state.phase !== "lobby") return { state: state, accept: false, rejectMessage: "started" };
    if (takeSeat(state, presence, sid, tick)) return { state: state, accept: true };
    return { state: state, accept: false, rejectMessage: "full" };
  }

  /** The first free seat, held for an account whose page is on its way. null: none is free. */
  function takeSeat(state: State, presence: nkruntime.Presence, sid: string, tick: number): Seat | null {
    for (var i = 0; i < SEATS; i++) {
      if (state.seats[i]) continue;
      state.seats[i] = {
        seat: i,
        userId: presence.userId,
        sid: sid,
        name: HubMatch.cleanName(presence.username || "", 16),
        pilot: "",
        sim: "",
        presence: null,
        present: false,
        hello: false,
        ready: false,
        awayTick: tick,
        covered: 0,
        received: 0,
        nonZero: 0,
        result: null,
        dropped: false,
      };
      // Read back: Nakama stores a copy (see onHash).
      return state.seats[i];
    }
    return null;
  }

  export function matchJoin(ctx: nkruntime.Context, _logger: nkruntime.Logger, _nk: nkruntime.Nakama, dispatcher: nkruntime.MatchDispatcher, tick: number, state: State, joined: nkruntime.Presence[]): { state: State } {
    for (var i = 0; i < joined.length; i++) {
      var pr = joined[i];
      var seat = pr ? seatOfUser(state, pr.userId) : null;
      // A lobby frees a seat when its connection ends, or when no page comes for it. This one may have been let in just
      // before that. Both seats are for the two travellers, so it gets one again.
      if (!seat && pr && state.party && state.phase === "lobby") seat = takeSeat(state, pr, state.party.sids[pr.userId] || "", tick);
      if (!seat) continue;
      var replaced = seat.present && !!seat.presence && seat.presence.sessionId !== pr.sessionId;
      if (replaced) dispatcher.matchKick([seat.presence as nkruntime.Presence]);
      recordBreak(ctx.matchId || "", seat.seat);
      var back = seat.hello && !seat.present;
      if (state.party) {
        partyArrived(state, pr.userId, tick);
        // The trip leads a reloaded page back here, and sometimes before its old connection is gone. It needs START, and
        // the partner waits until it has loaded. A page that only lost its connection says READY again on LOBBY.
        if (state.phase === "loading" || state.phase === "play") back = back || replaced;
        if (back) seat.ready = false;
        // HELLO starts the run, so it counts for the connection that said it. Whoever comes with a new one says it again.
        if (state.phase === "lobby") {
          seat.hello = false;
          seat.pilot = "";
        }
      }
      seat.presence = pr;
      seat.present = true;
      seat.awayTick = -1;
      if (back) {
        send(dispatcher, OP.PEER, { seat: seat.seat, present: true, graceS: 0 }, livePresences(state, seat.seat));
        // Back mid-run: START again, which a page that kept its run ignores and a reloaded page
        // loads. No GO here: GO restarts a run that is in progress (ARC-ON-002). A reloaded page
        // gets GO when it says READY (onReady). Either way the seat that stayed is the snapshot
        // source, and both seats are asked to resync from it.
        if (state.phase === "loading" || state.phase === "play") send(dispatcher, OP.START, startBody(state, seat.seat), [pr]);
        if (state.phase === "play") {
          seat.ready = false;
          sourceOther(state, seat);
          askResync(dispatcher, state);
        }
      }
    }
    send(dispatcher, OP.LOBBY, lobbyBody(state), livePresences(state));
    // Called off between the answer to these pages and their arrival: they have not heard it yet.
    if (state.party && state.party.ended) send(dispatcher, OP.CANCEL, { reason: state.party.ended }, joined);
    relabel(dispatcher, state);
    return { state: state };
  }

  export function matchLeave(ctx: nkruntime.Context, _logger: nkruntime.Logger, _nk: nkruntime.Nakama, dispatcher: nkruntime.MatchDispatcher, tick: number, state: State, left: nkruntime.Presence[]): { state: State } {
    for (var i = 0; i < left.length; i++) {
      var pr = left[i];
      var seat = pr ? seatOfUser(state, pr.userId) : null;
      if (!seat || !seat.presence || seat.presence.sessionId !== pr.sessionId) continue;
      seat.present = false;
      seat.presence = null;
      seat.awayTick = tick;
      recordBreak(ctx.matchId || "", seat.seat);
      if (state.phase === "lobby") {
        // Before the start a seat is just freed, so the code still finds a partner.
        state.seats[seat.seat] = null;
      } else if (state.phase !== "done") {
        send(dispatcher, OP.PEER, { seat: seat.seat, present: false, graceS: GRACE_S }, livePresences(state));
      }
    }
    if (state.phase === "lobby") send(dispatcher, OP.LOBBY, lobbyBody(state), livePresences(state));
    relabel(dispatcher, state);
    return { state: state };
  }

  function onHello(nk: nkruntime.Nakama, logger: nkruntime.Logger, dispatcher: nkruntime.MatchDispatcher, tick: number, state: State, seat: Seat, body: { [key: string]: unknown }, matchId: string): void {
    if (body.v !== PROTOCOL) {
      if (seat.presence) send(dispatcher, OP.CANCEL, { reason: "version_mismatch" }, [seat.presence]);
      return;
    }
    if (body.level !== undefined && body.level !== state.level) {
      if (seat.presence) send(dispatcher, OP.CANCEL, { reason: "level_mismatch" }, [seat.presence]);
      return;
    }
    if (typeof body.pilot !== "string" || !PILOT.test(body.pilot)) return;
    if (state.phase !== "lobby") return;
    seat.pilot = body.pilot;
    seat.sim = simOf(body);
    seat.hello = true;
    send(dispatcher, OP.LOBBY, lobbyBody(state), livePresences(state));
    var a = state.seats[0], b = state.seats[1];
    if (a && b && a.hello && b.hello && a.present && b.present) {
      state.phase = "loading";
      state.phaseTick = tick;
      for (var i = 0; i < SEATS; i++) {
        var s = state.seats[i] as Seat;
        if (s.presence) send(dispatcher, OP.START, startBody(state, s.seat), [s.presence]);
      }
      startRecording(nk, logger, state, matchId);
    }
  }

  /** Asks both seats to resync from the source seat. Not a failed check, so not counted. */
  function askResync(dispatcher: nkruntime.MatchDispatcher, state: State): void {
    send(dispatcher, OP.DESYNC, { tick: Math.max(0, state.lastInputTick), count: state.desyncs, source: state.source, resync: "rejoin" }, livePresences(state));
  }

  /** After a seat comes back mid-run, its partner (if still here) is the snapshot source. */
  function sourceOther(state: State, seat: Seat): void {
    var other = state.seats[1 - seat.seat];
    if (!other || !other.present || other.dropped || state.source === other.seat) return;
    state.source = other.seat;
    state.snap = null;
  }

  function onReady(dispatcher: nkruntime.MatchDispatcher, tick: number, state: State, seat: Seat): void {
    if (state.phase === "play") {
      // A page reloaded mid-run has loaded the level again (once per rejoin): it starts from the
      // beginning, so it takes its partner's state.
      if (seat.ready || !seat.presence) return;
      seat.ready = true;
      sourceOther(state, seat);
      send(dispatcher, OP.GO, {}, [seat.presence]);
      askResync(dispatcher, state);
      return;
    }
    if (state.phase !== "loading") return;
    seat.ready = true;
    var a = state.seats[0], b = state.seats[1];
    if (a && b && a.ready && b.ready) {
      state.phase = "play";
      state.phaseTick = tick;
      send(dispatcher, OP.GO, {}, livePresences(state));
    }
  }

  function onInput(dispatcher: nkruntime.MatchDispatcher, state: State, seat: Seat, body: { [key: string]: unknown }, matchId: string): void {
    if (state.phase !== "play" || seat.dropped) return;
    var from = body.from;
    var frames = body.frames;
    if (!isInt(from) || (from as number) < 0 || Object.prototype.toString.call(frames) !== "[object Array]") return;
    var list = frames as unknown[];
    if (!list.length || list.length > MAX_FRAMES) return;
    var clean: number[] = [];
    for (var i = 0; i < list.length; i++) {
      var f = list[i];
      if (!isInt(f) || (f as number) < 0 || (f as number) > 1023) return;
      clean.push(f as number);
    }
    var start = from as number;
    // AFK count: each sim tick once, so a resent frame is not counted twice.
    for (var k = 0; k < clean.length; k++) {
      var t = start + k;
      if (t < seat.covered) continue;
      seat.covered = t + 1;
      seat.received++;
      if (clean[k] !== 0) seat.nonZero++;
    }
    var last = start + clean.length - 1;
    if (last > state.lastInputTick) state.lastInputTick = last;
    // The seat comes from the sender's presence, never from the body.
    send(dispatcher, OP.INPUT, { seat: seat.seat, from: start, frames: clean }, livePresences(state, seat.seat));
    recordFrames(matchId, seat.seat, start, clean);
  }

  function onHash(dispatcher: nkruntime.MatchDispatcher, tick: number, state: State, seat: Seat, body: { [key: string]: unknown }, matchId: string): void {
    if (state.phase !== "play") return;
    if (!isInt(body.tick) || (body.tick as number) < 0) return;
    var h = body.hash;
    if (!(typeof h === "string" && h.length > 0 && h.length <= 64) && !isInt(h)) return;
    recordHash(matchId, seat.seat, body.tick as number, String(h));
    var key = String(body.tick);
    var row = state.hashes[key] || [null, null];
    row[seat.seat] = String(h);
    // Written back after the change: Nakama keeps the state in Go and stores a copy of a value
    // assigned into it, so a change made to `row` after assigning it would be lost (ARC-ON-001).
    state.hashes[key] = row;
    var other = state.seats[1 - seat.seat];
    if (row[0] === null || row[1] === null) {
      // The other seat is gone: nothing to compare against.
      if (!other || other.dropped) delete state.hashes[key];
      return;
    }
    var t = body.tick as number;
    delete state.hashes[key];
    if (t >= state.lastChecked) {
      state.lastChecked = t;
      state.lastCheckOk = row[0] === row[1];
    }
    if (row[0] !== row[1]) {
      state.desyncs++;
      send(dispatcher, OP.DESYNC, { tick: t, count: state.desyncs, source: state.source }, livePresences(state));
      if (state.desyncs >= MAX_DESYNCS) endUnrewarded(dispatcher, tick, state, "desync");
    }
    // Old unmatched rows (a lost hash) are dropped after a while.
    var keys = Object.keys(state.hashes);
    for (var i = 0; i < keys.length; i++) if (Number(keys[i]) < t - 600) delete state.hashes[keys[i]];
  }

  /**
   * A snapshot from the source seat, whole `{tick, state}` or in parts `{tick, part, parts, data}`
   * (the `data` strings joined in part order make `state`). The other seat always gets it whole.
   */
  function onSnapshot(dispatcher: nkruntime.MatchDispatcher, state: State, seat: Seat, raw: string, matchId: string): void {
    if (state.phase !== "play" || seat.seat !== state.source || raw.length > MAX_SNAPSHOT) return;
    var body = parse(raw, MAX_SNAPSHOT);
    if (!body || !isInt(body.tick) || (body.tick as number) < 0) return;
    var whole: unknown = body.state;
    if (body.part !== undefined) {
      var part = body.part, parts = body.parts, data = body.data;
      if (!isInt(part) || !isInt(parts) || typeof data !== "string") return;
      if ((parts as number) < 1 || (parts as number) > MAX_SNAPSHOT_PARTS || (part as number) < 0 || (part as number) >= (parts as number)) return;
      var held = state.snap;
      if (!held || held.tick !== body.tick || held.parts !== parts) state.snap = { tick: body.tick as number, parts: parts as number, got: 0, bytes: 0, data: {} };
      // Changed through `state.snap`, never a local object assigned earlier (see onHash).
      var snap = state.snap as SnapshotParts;
      var k = String(part);
      if (snap.data[k] === undefined) {
        if (snap.bytes + data.length > MAX_SNAPSHOT) {
          state.snap = null;
          return;
        }
        snap.data[k] = data;
        snap.got = snap.got + 1;
        snap.bytes = snap.bytes + data.length;
      }
      if (snap.got < snap.parts) return;
      var joined = "";
      for (var i = 0; i < snap.parts; i++) joined += snap.data[String(i)];
      state.snap = null;
      whole = joined;
    }
    if (whole === undefined) return;
    var other = state.seats[1 - seat.seat];
    if (!other || !other.present || !other.presence) return;
    // The snapshot does not clear a failed check: only a later matching hash does, so a run whose
    // last comparison disagreed is not paid until the sims are shown to agree again.
    send(dispatcher, OP.SNAPSHOT, { tick: body.tick, state: whole }, [other.presence]);
    var rec = recordingOf(matchId);
    if (rec) rec.rejoined = true;
  }

  function onResult(nk: nkruntime.Nakama, logger: nkruntime.Logger, dispatcher: nkruntime.MatchDispatcher, tick: number, state: State, seat: Seat, body: { [key: string]: unknown }, matchId: string): void {
    if (state.phase !== "play" || seat.result || seat.dropped) return;
    var status = body.status;
    if (status !== "clear" && status !== "wipe" && status !== "abort") return;
    var level = isInt(body.level) ? (body.level as number) : -1;
    var simTick = isInt(body.tick) ? (body.tick as number) : -1;
    // Anything but an explicit false counts as god mode, so a client that leaves it out is not paid.
    seat.result = { status: status, level: level, tick: simTick, god: body.god !== false };
    var rec = recordingOf(matchId);
    if (rec) rec.results[seat.seat] = { status: status, level: level, tick: simTick, god: body.god !== false };
    maybeSettle(nk, logger, dispatcher, tick, state, matchId);
  }

  export function matchLoop(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, dispatcher: nkruntime.MatchDispatcher, tick: number, state: State, messages: nkruntime.MatchMessage[]): { state: State } | null {
    var matchId = ctx.matchId || "";
    // The page says HELLO once, as soon as its join is answered.
    messages = EarlyMessages.sort(nk, state, messages, tick, OP.HELLO, function (id) {
      var own = seatOfUser(state, id);
      return own && own.present ? own.presence : null;
    });
    for (var i = 0; i < messages.length; i++) {
      var m = messages[i];
      if (!m || !m.sender) continue;
      var seat = seatOfUser(state, m.sender.userId);
      if (!seat || !seat.present || !seat.presence || seat.presence.sessionId !== m.sender.sessionId) continue;
      var raw = text(nk, m.data);
      if (m.opCode === OP.SNAPSHOT) {
        onSnapshot(dispatcher, state, seat, raw, matchId);
        continue;
      }
      var body = parse(raw, 4096);
      if (m.opCode === OP.READY) {
        onReady(dispatcher, tick, state, seat);
        continue;
      }
      if (!body) continue;
      if (m.opCode === OP.HELLO) onHello(nk, logger, dispatcher, tick, state, seat, body, matchId);
      else if (m.opCode === OP.INPUT) onInput(dispatcher, state, seat, body, matchId);
      else if (m.opCode === OP.HASH) onHash(dispatcher, tick, state, seat, body, matchId);
      else if (m.opCode === OP.RESULT) onResult(nk, logger, dispatcher, tick, state, seat, body, matchId);
      else if (m.opCode === OP.PING) {
        var c = body.c;
        if ((typeof c === "number" && isFinite(c)) || (typeof c === "string" && c.length <= 32)) send(dispatcher, OP.PING, { c: c, s: Date.now() }, [seat.presence]);
      }
    }

    // Reconnect grace: a seat away for GRACE_S is dropped at a tick both sims can still reach.
    var seats = seatsOf(state);
    for (var j = 0; j < seats.length; j++) {
      var s = seats[j];
      if (s.present || s.dropped || s.awayTick < 0 || state.phase === "lobby" || state.phase === "done") continue;
      if (tick - s.awayTick < GRACE_S * TICK_RATE) continue;
      s.dropped = true;
      var dropTick = Math.max(0, state.lastInputTick) + DROP_LEAD_TICKS;
      send(dispatcher, OP.SEAT_DROP, { seat: s.seat, tick: dropTick }, livePresences(state));
      recordDrop(matchId, s.seat, dropTick);
      if (state.phase === "loading") {
        cancel(nk, dispatcher, tick, state, "peer_left");
      } else {
        maybeSettle(nk, logger, dispatcher, tick, state, matchId);
      }
    }

    // A lobby seat reserved by a join attempt whose socket never joined is freed after 10 s.
    if (state.phase === "lobby") {
      for (var q = 0; q < SEATS; q++) {
        var held = state.seats[q];
        if (held && !held.present && held.awayTick >= 0 && tick - held.awayTick >= 10 * TICK_RATE) state.seats[q] = null;
      }
    }
    var anyone = livePresences(state).length > 0;
    var waited = tick - (state.party ? state.party.since : state.createdTick);
    if (state.phase === "lobby" && waited >= (state.party ? state.party.joinTicks : LOBBY_TIMEOUT_S * TICK_RATE)) cancel(nk, dispatcher, tick, state, "lobby_timeout");
    if (state.phase === "loading" && tick - state.phaseTick >= LOAD_TIMEOUT_S * TICK_RATE) cancel(nk, dispatcher, tick, state, "load_timeout");
    if (state.phase === "play") {
      var live = 0;
      for (var k = 0; k < seats.length; k++) if (!seats[k].dropped) live++;
      if (!live) {
        state.phase = "done";
        state.endTick = tick;
      }
    }
    // A party's room is there for its whole time: its travellers may come later, or be back after a reload.
    if (state.phase === "lobby" && !state.party && !anyone && tick - state.createdTick > 30 * TICK_RATE) cancel(nk, dispatcher, tick, state, "empty");
    if (state.phase === "done") {
      releaseCode(nk, state.code);
      // A short tail so the last OUTCOME/CANCEL frames leave before the match closes.
      if (state.endTick < 0) state.endTick = tick;
      if (tick - state.endTick >= TICK_RATE * 2 || !anyone) {
        closeRecording(nk, logger, matchId);
        return null;
      }
    }
    return { state: state };
  }

  export function matchTerminate(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, dispatcher: nkruntime.MatchDispatcher, tick: number, state: State, _grace: number): { state: State } {
    if (state.phase !== "done") cancel(nk, dispatcher, tick, state, "server_shutdown");
    closeRecording(nk, logger, ctx.matchId || "");
    return { state: state };
  }

  export function matchSignal(_ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama, dispatcher: nkruntime.MatchDispatcher, tick: number, state: State, data: string): { state: State; data: string } {
    if (data === "status") return { state: state, data: JSON.stringify({ phase: state.phase, level: state.level, seats: seatsOf(state).length, desyncs: state.desyncs }) };
    if (state.party && data.indexOf("drop:") === 0) {
      partyDrop(nk, dispatcher, tick, state, data.substring(5));
      return { state: state, data: "{\"ok\":true}" };
    }
    return { state: state, data: "" };
  }

  // ----- RPCs -----

  function fail(code: string, message: string): string {
    return HubRpc.fail(code, message);
  }

  function gate(ctx: nkruntime.Context): string | null {
    var vars = ctx.vars || null;
    if (!ctx.userId || !vars || vars["scope"] !== "game" || vars["game"] !== GAME_ID) return fail("wrong_scope", "Sproto Arcade game session required");
    return null;
  }

  function rpcBody(payload: string): { [key: string]: unknown } | null {
    if (!payload) return {};
    return parse(payload, 1024);
  }

  function levelOf(body: { [key: string]: unknown }): number {
    var level = body.level;
    return isInt(level) && (level as number) >= 1 && (level as number) <= LEVELS ? (level as number) : 0;
  }

  /** The page's game version, or "" when it did not say one. */
  function simOf(body: { [key: string]: unknown }): string {
    return typeof body.sim === "string" && SIM.test(body.sim) ? body.sim : "";
  }

  function rateOk(nk: nkruntime.Nakama, userId: string, kind: string, max: number, windowS: number): boolean {
    var key = "arcade_coop:" + kind + ":" + userId;
    var now = Date.now();
    var bucket = { t: now, n: 0 };
    var raw = nk.localcacheGet(key);
    if (typeof raw === "string" && raw) {
      try {
        var parsed = JSON.parse(raw) as { t?: number; n?: number };
        if (parsed && typeof parsed.t === "number" && typeof parsed.n === "number") bucket = { t: parsed.t, n: parsed.n };
      } catch (_e) {
        bucket = { t: now, n: 0 };
      }
    }
    if (now - bucket.t >= windowS * 1000) bucket = { t: now, n: 0 };
    bucket.n++;
    nk.localcachePut(key, JSON.stringify(bucket), windowS + 2);
    return bucket.n <= max;
  }

  /** arcade.coop_create {level, pilot} → {match_id, code}. */
  export function rpcCreate(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    var denied = gate(ctx);
    if (denied) return denied;
    var body = rpcBody(payload);
    if (!body) return fail("bad_json", "Body must be a JSON object");
    var level = levelOf(body);
    if (!level) return fail("bad_level", "level must be 1 to 14");
    if (body.pilot !== undefined && (typeof body.pilot !== "string" || !PILOT.test(body.pilot))) return fail("bad_pilot", "Unknown pilot");
    if (!rateOk(nk, ctx.userId as string, "create", 6, 60)) return fail("rate_limited", "Too many rooms. Try again in a minute.");
    var code = newCode(nk);
    if (!code) return fail("busy", "No room code is free. Try again.");
    var matchId = nk.matchCreate(MATCH_NAME, { code: code, level: String(level), quick: "0" });
    bindCode(nk, code, matchId);
    logger.info("arcade coop room " + code + " level " + String(level));
    return JSON.stringify({ match_id: matchId, code: code });
  }

  /** arcade.coop_join {code} → {match_id}, or not_found / full. */
  export function rpcJoin(ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    var denied = gate(ctx);
    if (denied) return denied;
    var body = rpcBody(payload);
    if (!body) return fail("bad_json", "Body must be a JSON object");
    if (!rateOk(nk, ctx.userId as string, "join", 20, 60)) return fail("rate_limited", "Too many tries. Try again in a minute.");
    var code = typeof body.code === "string" ? body.code.toUpperCase().replace(/\s+/g, "") : "";
    if (!CODE.test(code)) return fail("not_found", "No room with that code");
    var row = readCode(nk, code);
    var matchId = row ? String(row.value["matchId"] || "") : "";
    var match = matchId ? nk.matchGet(matchId) : null;
    if (!match) {
      if (row) releaseCode(nk, code);
      return fail("not_found", "No room with that code");
    }
    var label = parse(match.label || "", 512);
    if (match.size >= SEATS || (label && label.open === 0)) return fail("full", "That room is full");
    return JSON.stringify({ match_id: matchId });
  }

  /**
   * arcade.coop_quick {level, pilot, sim?} → {match_id}: an open quick room on that level, or a new one. A page
   * that says its game version only gets a room of the same one. Older pages say none and take any room.
   */
  export function rpcQuick(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    var denied = gate(ctx);
    if (denied) return denied;
    var body = rpcBody(payload);
    if (!body) return fail("bad_json", "Body must be a JSON object");
    var level = levelOf(body);
    if (!level) return fail("bad_level", "level must be 1 to 14");
    if (body.pilot !== undefined && (typeof body.pilot !== "string" || !PILOT.test(body.pilot))) return fail("bad_pilot", "Unknown pilot");
    if (!rateOk(nk, ctx.userId as string, "quick", 20, 60)) return fail("rate_limited", "Too many tries. Try again in a minute.");
    var query = "+label.game:" + GAME_ID + " +label.mode:coop +label.quick:1 +label.open:1 +label.level:" + String(level) + " +label.v:" + String(PROTOCOL);
    var sim = simOf(body);
    if (sim) query += " +label.sim:" + sim;
    var found = nk.matchList(10, true, null, 0, SEATS - 1, query) || [];
    for (var i = 0; i < found.length; i++) {
      if (found[i] && found[i].matchId && found[i].size < SEATS) return JSON.stringify({ match_id: found[i].matchId });
    }
    var params: { [key: string]: string } = { code: "", level: String(level), quick: "1" };
    if (sim) params.sim = sim;
    var matchId = nk.matchCreate(MATCH_NAME, params);
    logger.info("arcade coop quick room level " + String(level));
    return JSON.stringify({ match_id: matchId });
  }

  /**
   * The room of a party's trip, for its two travellers and nobody else. It has no code, and no quick search finds it.
   * What a run in it counts for is the same as in a room with a code.
   */
  export var partyRoom: PartyTravel.RoomAdapter = {
    game: GAME_ID,
    room: "private",
    min: 2,
    seats: SEATS,
    // No migration adds a row for it. A missing row is off, and the owner's INSERT turns it on (docs/social.md).
    flag: "party_arcade",
    // What HELLO has to say. The game's own version (`sim`) is only known to its pages, so nothing here can compare it.
    versions: function () {
      return { v: String(PROTOCOL) };
    },
    member: function () {
      return "";
    },
    check: function (_ctx, _logger, nk, options) {
      for (var key in options) if (key !== "level") return "bad_options";
      if (options && options.level !== undefined && !levelOf(options)) return "bad_options";
      return Maint.on(nk) ? "maintenance" : "";
    },
    open: function (_ctx, logger, nk, req) {
      var level = levelOf(req.options) || 1;
      var matchId = nk.matchCreate(MATCH_NAME, { code: "", level: String(level), quick: "0", roster: JSON.stringify(req.roster), joinS: String(JOIN_S) });
      logger.info("arcade coop party room level " + String(level) + " " + matchId);
      return matchId;
    },
    drop: function (nk, _logger, matchId, userId) {
      try {
        var answer = parse(nk.matchSignal(matchId, "drop:" + userId), 256);
        return !!answer && answer.ok === true;
      } catch (_e) {
        return false;
      }
    },
  };

  export var handler = {
    matchInit: matchInit,
    matchJoinAttempt: matchJoinAttempt,
    matchJoin: matchJoin,
    matchLeave: matchLeave,
    matchLoop: matchLoop,
    matchTerminate: matchTerminate,
    matchSignal: matchSignal,
  };
}

PartyTravel.registerRoom(ArcadeCoop.partyRoom);
HubChecks.setTitle(ArcadeCoop.GAME_ID, { itemId: "arcade_player_two_title", eventId: "srv.arcade.coop_cleared", to: "both", inventory: HubInventory });

// Nakama resolves these names from InitModule. They stay top-level functions.
function arcadeCoopInit(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, params: { [key: string]: unknown }) {
  return ArcadeCoop.handler.matchInit(ctx, logger, nk, params);
}
function arcadeCoopJoinAttempt(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, d: nkruntime.MatchDispatcher, tick: number, state: ArcadeCoop.State, presence: nkruntime.Presence, metadata: { [key: string]: unknown }) {
  return ArcadeCoop.handler.matchJoinAttempt(ctx, logger, nk, d, tick, state, presence, metadata);
}
function arcadeCoopJoin(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, d: nkruntime.MatchDispatcher, tick: number, state: ArcadeCoop.State, presences: nkruntime.Presence[]) {
  return ArcadeCoop.handler.matchJoin(ctx, logger, nk, d, tick, state, presences);
}
function arcadeCoopLeave(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, d: nkruntime.MatchDispatcher, tick: number, state: ArcadeCoop.State, presences: nkruntime.Presence[]) {
  return ArcadeCoop.handler.matchLeave(ctx, logger, nk, d, tick, state, presences);
}
function arcadeCoopLoop(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, d: nkruntime.MatchDispatcher, tick: number, state: ArcadeCoop.State, messages: nkruntime.MatchMessage[]) {
  return ArcadeCoop.handler.matchLoop(ctx, logger, nk, d, tick, state, messages);
}
function arcadeCoopTerminate(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, d: nkruntime.MatchDispatcher, tick: number, state: ArcadeCoop.State, grace: number) {
  return ArcadeCoop.handler.matchTerminate(ctx, logger, nk, d, tick, state, grace);
}
function arcadeCoopSignal(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, d: nkruntime.MatchDispatcher, tick: number, state: ArcadeCoop.State, data: string) {
  return ArcadeCoop.handler.matchSignal(ctx, logger, nk, d, tick, state, data);
}
function rpcArcadeCoopCreate(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return ArcadeCoop.rpcCreate(ctx, logger, nk, payload);
}
function rpcArcadeCoopJoin(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return ArcadeCoop.rpcJoin(ctx, logger, nk, payload);
}
function rpcArcadeCoopQuick(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return ArcadeCoop.rpcQuick(ctx, logger, nk, payload);
}
