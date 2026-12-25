// Sproto Fighter: private rooms, with a code or for a party (docs/sproto-online-duels.md, Rooms).
//
// `fighter.room_create` makes a duel match with one player and a code. `fighter.room_join` turns the code
// into that match and has the match take the caller as its second player: the code is the invitation, a
// match id alone lets nobody in. Codes, room slots and limits work as in Sproto Racer's rooms
// (racer_match.ts), with rows of their own. A party's trip has a room for its two travellers (`partyRoom`).
//
// The second half of this file is what sproto_duel.ts asks while a room waits for its players. A duel is a
// room when its match parameters have `joinS`. Without it `state.room` is null and nothing here runs.
// Rooms never carry a wager.
namespace FighterRooms {
  export var COLLECTION = "sproto_fighter";
  var SYSTEM_USER = "00000000-0000-0000-0000-000000000000";
  /** Rooms with a code on this node, waiting or in a fight. */
  export var MAX_ROOMS = 12;
  /** A slot counts as taken this long after it was claimed or bound, before its match is looked at. */
  var SLOT_FRESH_MS = 10000;
  /** How long a room waits for the second player. The code is good for as long. */
  export var WAIT_S = 600;
  /** How long two players have to be ready, and before that, how long a party's room waits for both. */
  export var JOIN_S = 120;
  /** How long the second place is kept for a player who used the code and has not arrived. */
  export var HOLD_S = 30;
  /** A room with a code closes when nobody has been in it this long. Long enough to send the code from another app. */
  export var EMPTY_S = 120;
  var CREATE_MAX = 5;
  var CREATE_WINDOW_MS = 60000;
  var LOOKUP_MAX = 8;
  var LOOKUP_WINDOW_MS = 10000;
  var MAX_JSON = 2048;

  // ---- storage: one row for each code and each slot, owned by the server, and one of an account that is making a room

  function read(nk: nkruntime.Nakama, keys: string[]): nkruntime.StorageObject[] {
    var wanted: nkruntime.StorageReadRequest[] = [];
    for (var i = 0; i < keys.length; i++) wanted.push({ collection: COLLECTION, key: keys[i], userId: SYSTEM_USER });
    return nk.storageRead(wanted) || [];
  }

  /** With a version, the write succeeds only while the row still has it ("*": while there is no row). */
  function write(nk: nkruntime.Nakama, key: string, value: { [key: string]: unknown }, version?: string, owner?: string): void {
    var row: nkruntime.StorageWrite = { collection: COLLECTION, key: key, userId: owner || SYSTEM_USER, value: value, permissionRead: 0, permissionWrite: 0 };
    if (version !== undefined) row.version = version;
    nk.storageWrite([row]);
  }

  /** Removes a row. One that cannot be removed runs out: a code after its ten minutes, "making" after ten seconds. */
  function drop(nk: nkruntime.Nakama, key: string, owner?: string): void {
    try {
      nk.storageDelete([{ collection: COLLECTION, key: key, userId: owner || SYSTEM_USER }]);
    } catch (_e) {
      /* it runs out */
    }
  }

  /**
   * An account makes one room at a time. True when it is not making one already, and then nobody else gets
   * true for it until the row is dropped. The row belongs to the account, so it would go with it.
   */
  function startMaking(nk: nkruntime.Nakama, userId: string): boolean {
    var row = nk.storageRead([{ collection: COLLECTION, key: "making", userId: userId }])[0];
    if (row && Date.now() - Number(row.value["at"] || 0) < SLOT_FRESH_MS) return false;
    try {
      write(nk, "making", { at: Date.now() }, row ? row.version : "*", userId);
      return true;
    } catch (_e) {
      return false;
    }
  }

  /** A code nobody else has, now held for the caller, or "". */
  function reserveCode(nk: nkruntime.Nakama): string {
    for (var attempt = 0; attempt < 5; attempt++) {
      var code = RacerProto.roomCode(nk);
      if (!code) continue;
      try {
        write(nk, "code:" + code, { matchId: "", expiresAt: 0 }, "*");
        return code;
      } catch (_e) {
        /* taken: try another */
      }
    }
    return "";
  }

  /** The match a code leads to, or "". A code that ran out or whose match is gone is dropped. */
  function lookupCode(nk: nkruntime.Nakama, code: string): string {
    var row = read(nk, ["code:" + code])[0];
    if (!row) return "";
    var matchId = String(row.value["matchId"] || "");
    if (matchId && Date.now() <= Number(row.value["expiresAt"]) && nk.matchGet(matchId)) return matchId;
    drop(nk, "code:" + code);
    return "";
  }

  /**
   * Takes one of the node's room slots, or answers -1 when all are taken. A slot is free again once its
   * match is gone, so a room that ends, a room that failed and a restart need no clean-up. The write only
   * succeeds if nobody else took the slot first. The slot of the match `ended` counts as free.
   */
  function claimSlot(nk: nkruntime.Nakama, ended: string): number {
    var now = Date.now();
    var keys: string[] = [];
    for (var k = 0; k < MAX_ROOMS; k++) keys.push("slot:" + k);
    var rows: { [key: string]: nkruntime.StorageObject } = {};
    var found = read(nk, keys);
    for (var f = 0; f < found.length; f++) rows[found[f].key] = found[f];
    for (var i = 0; i < MAX_ROOMS; i++) {
      var row = rows[keys[i]];
      if (row) {
        var matchId = String(row.value["matchId"] || "");
        var over = !!ended && matchId === ended;
        if (!over && (now - Number(row.value["at"] || 0) < SLOT_FRESH_MS || (matchId && nk.matchGet(matchId)))) continue;
      }
      try {
        write(nk, keys[i], { matchId: "", at: now }, row ? row.version : "*");
        return i;
      } catch (_e) {
        /* somebody else took this one: try the next */
      }
    }
    return -1;
  }

  // ---- RPCs

  /** The caller's request, or the refusal to send: not a player here, another simulation than the server's, maintenance. */
  function check(ctx: nkruntime.Context, nk: nkruntime.Nakama, payload: string): { refused: string; body: { [key: string]: unknown } } {
    var out = { refused: FighterRecords.refuse(ctx), body: {} as { [key: string]: unknown } };
    if (out.refused) return out;
    var body: unknown = null;
    try {
      body = payload && payload.length <= MAX_JSON ? JSON.parse(payload) : null;
    } catch (_e) {
      /* refused below */
    }
    if (!body || typeof body !== "object") out.refused = HubRpc.fail("bad_json", "Bad request");
    else if ((body as { sim?: unknown }).sim !== SPROTO_SIM_VERSION) out.refused = HubRpc.fail("version_mismatch", "This page has another version of the game");
    else out.refused = Maint.deny(nk) || "";
    out.body = body as { [key: string]: unknown };
    return out;
  }

  /** What a room answered to a signal. A match that is gone answers {}. */
  function signal(nk: nkruntime.Nakama, matchId: string, data: string): { ok?: boolean; error?: string } {
    try {
      return (JSON.parse(nk.matchSignal(matchId, data) || "{}") || {}) as { ok?: boolean; error?: string };
    } catch (_e) {
      return {};
    }
  }

  /** `fighter.room_create {sim}`: a room with the caller in it, as { code, matchId }. */
  export function rpcRoomCreate(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    var request = check(ctx, nk, payload);
    if (request.refused) return request.refused;
    var userId = String(ctx.userId);
    if (!HubRealtimeRpc.allow(nk, "fighter:room_create:" + userId, CREATE_MAX, CREATE_WINDOW_MS, Date.now())) return HubRpc.fail("rate_limited", "Too many rooms");
    if (!startMaking(nk, userId)) return HubRpc.fail("rate_limited", "Your room is being made");
    try {
      return makeRoom(logger, nk, userId);
    } finally {
      drop(nk, "making", userId);
    }
  }

  /** One waiting room for each account: the new one ends the one before, so a room somebody walked away from holds no slot. */
  function makeRoom(logger: nkruntime.Logger, nk: nkruntime.Nakama, userId: string): string {
    var last = String(nk.localcacheGet("fighter:room:" + userId) || "");
    var slot = claimSlot(nk, "");
    // Every room is in use: the caller's own, if it still waits, leaves its slot to the new one.
    if (slot < 0 && last && signal(nk, last, "end:" + userId).ok === true) slot = claimSlot(nk, last);
    if (slot < 0) return HubRpc.fail("busy", "Every room is in use");
    var code = reserveCode(nk);
    if (!code) return HubRpc.fail("room_code_busy", "Could not allocate a room code");
    var matchId = "";
    try {
      matchId = nk.matchCreate(SprotoDuel.MATCH_NAME, {
        players: JSON.stringify([userId]), wager: "0", sim: SPROTO_SIM_VERSION, waitS: String(WAIT_S), joinS: String(JOIN_S), code: code,
      });
    } catch (e) {
      drop(nk, "code:" + code);
      logger.error("sproto duel room not created: " + String(e));
      return HubRpc.fail("room_failed", "Could not create the room");
    }
    write(nk, "slot:" + slot, { matchId: matchId, at: Date.now() });
    write(nk, "code:" + code, { matchId: matchId, expiresAt: Date.now() + WAIT_S * 1000 });
    if (last) signal(nk, last, "end:" + userId);
    // Remembered for longer than a room can wait: for the friend, for their arrival, and for both to be ready.
    nk.localcachePut("fighter:room:" + userId, matchId, WAIT_S + HOLD_S + JOIN_S + 60);
    logger.info("sproto duel room created " + matchId);
    return JSON.stringify({ code: code, matchId: matchId });
  }

  /** `fighter.room_join {code, sim}`: the match behind the code, as { matchId }, with a place in it for the caller. */
  export function rpcRoomJoin(ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    var request = check(ctx, nk, payload);
    if (request.refused) return request.refused;
    if (!HubRealtimeRpc.allow(nk, "fighter:room_join:" + ctx.userId, LOOKUP_MAX, LOOKUP_WINDOW_MS, Date.now())) return HubRpc.fail("rate_limited", "Too many tries");
    var code = RacerProto.normalizeCode(request.body["code"]);
    var matchId = code ? lookupCode(nk, code) : "";
    var answer = matchId ? signal(nk, matchId, "admit:" + ctx.userId) : {};
    if (answer.ok === true) return JSON.stringify({ matchId: matchId });
    if (answer.error === "room_full") return HubRpc.fail("room_full", "The room is full");
    return HubRpc.fail("room_not_found", "Room not found");
  }

  // ---- two friends of a party

  /**
   * The room of a party's trip (docs/contracts/social-travel.md §7), for its two travellers and nobody else.
   * It has no code and takes none of the MAX_ROOMS slots, as a matchmade duel takes none.
   */
  export var partyRoom: PartyTravel.RoomAdapter = {
    game: SprotoDuel.GAME_ID,
    room: "private",
    min: 2,
    seats: 2,
    // No migration adds a row for it. A missing row is off, and the owner's INSERT turns it on (docs/social.md).
    flag: "party_fighter",
    // The pin that HELLO carries: a page with another one would cancel the duel for both.
    versions: function () {
      return { sim: SPROTO_SIM_VERSION };
    },
    member: function () {
      return "";
    },
    check: function (_ctx, _logger, nk, options) {
      if (Object.keys(options || {}).length) return "bad_options";
      return Maint.on(nk) ? "maintenance" : "";
    },
    // The first seat, and with it the choice of the stage, is for the player who started the trip.
    open: function (_ctx, logger, nk, req) {
      var players = req.roster[1] === req.leaderId ? [req.roster[1], req.roster[0]] : req.roster;
      var matchId = nk.matchCreate(SprotoDuel.MATCH_NAME, {
        players: JSON.stringify(players), names: JSON.stringify(req.names), wager: "0", sim: SPROTO_SIM_VERSION, joinS: String(JOIN_S),
      });
      logger.info("sproto duel party room created " + matchId);
      return matchId;
    },
    drop: function (nk, _logger, matchId, userId) {
      return signal(nk, matchId, "drop:" + userId).ok === true;
    },
  };

  // ---- in the match, for a duel that is a room

  export interface Room {
    /** Ticks the room waits for the second player. 0 when the match was made with both. */
    waitTicks: number;
    /** Ticks two players have to be ready. A room that was made for both waits as long for them to arrive. */
    joinTicks: number;
    /** The code while it still leads here, or "". */
    code: string;
    /** Tick the current wait began: the room's first tick, then the second player's arrival. */
    since: number;
    /** Who has been here, in a room that was made for both. */
    came: { [userId: string]: boolean };
    /** Tick the second player last knocked, while they are on the way. Otherwise -1. */
    admitted: number;
    /** Tick from which nobody was here, or -1. */
    emptySince: number;
    /** Players who were dropped while in the room: it ends when one of them leaves. */
    dropped: { [userId: string]: boolean };
  }

  /** The room a match's parameters ask for, or null for a duel without `joinS`. */
  export function fromParams(params: { [key: string]: unknown }, tickRate: number): Room | null {
    if (!params["joinS"]) return null;
    return {
      waitTicks: (Number(params["waitS"]) || 0) * tickRate, joinTicks: (Number(params["joinS"]) || JOIN_S) * tickRate,
      code: String(params["code"] || ""), since: 0, came: {}, admitted: -1, emptySince: -1, dropped: {},
    };
  }

  /** The code leads nowhere from now on. Never throws. */
  export function releaseCode(nk: nkruntime.Nakama, state: SprotoDuel.DuelState): void {
    if (!state.room || !state.room.code) return;
    drop(nk, "code:" + state.room.code);
    state.room.code = "";
  }

  /** The second player used the code again, or was just let in: their place is kept for another HOLD_S. */
  export function expect(state: SprotoDuel.DuelState, userId: string, tick: number): void {
    if (state.room!.admitted >= 0 && userId === state.players[1]) state.room!.admitted = tick;
  }

  /**
   * A player's socket is in. The time to be ready starts when the second of the two is here for the first
   * time, with a code or for a party: whoever comes late has to pick a fighter as well. HELLO means "ready"
   * here and can be minutes old, so a page that joins before the start has to say it itself.
   */
  export function joined(nk: nkruntime.Nakama, state: SprotoDuel.DuelState, presence: nkruntime.Presence, tick: number): void {
    state.names[presence.userId] = HubMatch.cleanName(presence.username, 32);
    if (state.phase === "joining") delete state.hello[presence.userId];
    var room = state.room!;
    if (!room.waitTicks && !room.came[presence.userId]) {
      room.came[presence.userId] = true;
      if (room.came[state.players[1 - state.players.indexOf(presence.userId)]]) room.since = tick;
    }
    if (room.admitted < 0 || presence.userId !== state.players[1]) return;
    room.admitted = -1;
    room.since = tick;
    releaseCode(nk, state);
  }

  /** A page that another one of the same player replaces is told so: in a room with a code, before the start. */
  export function tellsReplaced(state: SprotoDuel.DuelState): boolean {
    return state.phase === "joining" && !!state.room && state.room.waitTicks > 0;
  }

  /**
   * Signals from the server. `admit:<user>` gives the second place to somebody who has the code.
   * `drop:<user>` takes a player off the list before the start, which ends the room: at once, or when they
   * leave if they are in it (docs/contracts/social-travel.md §7). `end:<user>` ends the waiting room this
   * player made. It is refused in a fight. Answers why the signal was refused, or why the room ends now, if
   * either is so.
   */
  export function hear(state: SprotoDuel.DuelState, data: string, tick: number): { error?: string; ends?: string } {
    var at = data.indexOf(":");
    var userId = data.slice(at + 1);
    var seat = state.players.indexOf(userId);
    switch (data.slice(0, at)) {
      case "admit":
        if (state.phase === "done") return { error: "room_closed" };
        expect(state, userId, tick);
        if (seat >= 0) return {};
        if (state.players.length > 1) return { error: "room_full" };
        state.players = [state.players[0], userId];
        state.room!.admitted = tick;
        return {};
      case "drop":
        if (state.phase !== "joining" || seat < 0) return {};
        if (!state.present[userId]) return { ends: "player_left" };
        state.room!.dropped[userId] = true;
        return {};
      case "end":
        if (seat !== 0 || state.phase === "playing") return { error: "not_waiting" };
        return state.phase === "joining" ? { ends: "room_closed" } : {};
      default:
        return { error: "unknown_signal" };
    }
  }

  /** Why a room that has not started ends now, or "". */
  export function over(nk: nkruntime.Nakama, state: SprotoDuel.DuelState, tick: number, tickRate: number): string {
    var room = state.room!;
    if (room.admitted >= 0 && tick - room.admitted > HOLD_S * tickRate) {
      // They used the code and never came. The place is free again, and the code still works.
      state.players = [state.players[0]];
      room.admitted = -1;
    }
    var here = 0;
    for (var i = 0; i < state.players.length; i++) {
      if (state.present[state.players[i]]) here++;
      else if (room.dropped[state.players[i]]) return "player_left";
    }
    if (here) room.emptySince = -1;
    else if (room.emptySince < 0) room.emptySince = tick;
    // Somebody is on the way: whatever ends the room waits until they are here or their place is free.
    if (room.admitted >= 0) return "";
    var alone = state.players.length < 2;
    if (tick - room.since > (alone ? room.waitTicks : room.joinTicks)) return "join_timeout";
    if (!here && room.waitTicks && tick - room.emptySince > EMPTY_S * tickRate) return "room_closed";
    // Nobody can use the code during a deploy, and the deploy waits for this match.
    if (alone && tick % tickRate === 0 && Maint.on(nk)) return "maintenance";
    return "";
  }
}

PartyTravel.registerRoom(FighterRooms.partyRoom);

function rpcFighterRoomCreate(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return HubRpc.guard(FighterRooms.rpcRoomCreate, ctx, logger, nk, payload);
}

function rpcFighterRoomJoin(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return HubRpc.guard(FighterRooms.rpcRoomJoin, ctx, logger, nk, payload);
}
