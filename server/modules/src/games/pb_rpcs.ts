// pb.worlds (Contract C1): the numbered world list for The People's Bitcoin's
// world select. Worlds 1..PB_WORLDS (env, default 2) always exist; when every
// live world is past 90% full, the next number opens. The registry rows
// `pb_registry/world-<n>` (system user) are the source of truth, because a new
// match shows in matchList only about a second after matchCreate (C7). Racing
// creates are settled by the row's OCC version; the loser's empty match closes
// itself (pb_world.ts). A party's trip gets its world from the same list
// (partyRoom; docs/contracts/social-travel.md §7.6).

namespace PbRpcs {
  var DEFAULT_WORLDS = 2;
  var MAX_PLAYERS = 100;
  var OVERFLOW_AT = 0.9;
  /** Never open more than this many worlds on one node. */
  var HARD_CAP = 50;
  /** A world's row keeps the ids of so many earlier matches, for trips that were on their way to one of them. */
  var WAS_MAX = 5;
  /** `proto` in the page's HELLO: PROTOCOL_VERSION of the bundle, which an RPC does not load for this alone. */
  var PROTOCOL = "1";

  export interface WorldRow {
    world: number;
    matchId: string;
    players: number;
    max: number;
    sim: string;
  }

  function wanted(ctx: nkruntime.Context): number {
    var raw = ctx.env ? Number(ctx.env["PB_WORLDS"]) : NaN;
    return isFinite(raw) && raw >= 1 ? Math.min(HARD_CAP, Math.floor(raw)) : DEFAULT_WORLDS;
  }

  /** A row of the registry. `was`: the matches this world had before, the last one first. */
  interface Registered {
    matchId?: string;
    was?: string[];
  }

  function readRow(nk: nkruntime.Nakama, n: number): nkruntime.StorageObject | null {
    var rows = nk.storageRead([{ collection: PbWorld.REGISTRY.collection, key: "world-" + n, userId: PbWorld.SYSTEM_USER }]);
    return rows.length ? rows[0] : null;
  }

  /** The live match for world n, creating and registering one if needed. */
  export function ensureWorld(nk: nkruntime.Nakama, logger: nkruntime.Logger, n: number): string {
    for (var attempt = 0; attempt < 3; attempt++) {
      var row = readRow(nk, n);
      var old: Registered = row ? (row.value as Registered) : {};
      var id = String(old.matchId || "");
      if (id && nk.matchGet(id)) return id;
      var created = nk.matchCreate(PbWorld.MATCH_NAME, { world: n });
      var value: { [key: string]: unknown } = { matchId: created, world: n };
      if (id) value.was = [id].concat(old.was || []).slice(0, WAS_MAX);
      try {
        nk.storageWrite([
          {
            collection: PbWorld.REGISTRY.collection,
            key: "world-" + n,
            userId: PbWorld.SYSTEM_USER,
            value: value,
            version: row ? row.version : "*",
            permissionRead: 0,
            permissionWrite: 0,
          },
        ]);
        logger.info("[pb.worlds] world " + n + " is " + created);
        return created;
      } catch (e) {
        // Someone else registered it first; use theirs (ours closes once empty).
        logger.warn("[pb.worlds] world " + n + " race: " + String(e));
      }
    }
    var final = readRow(nk, n);
    return final ? String((final.value as { matchId?: string }).matchId || "") : "";
  }

  function highestRegistered(nk: nkruntime.Nakama, from: number): number {
    var n = from;
    while (n < HARD_CAP && readRow(nk, n + 1)) n++;
    return n;
  }

  function playersIn(nk: nkruntime.Nakama, matchId: string): number {
    var match = matchId ? nk.matchGet(matchId) : null;
    return match ? match.size : 0;
  }

  /** Whether `coming` more people leave a world at 90% or below. For one of them: whether it is not busy yet. */
  function fits(players: number, coming: number): boolean {
    return players + coming <= MAX_PLAYERS * OVERFLOW_AT;
  }

  /** Every world, each with a running match. When none has places for `coming` people, the next number opens. */
  function openWorlds(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, coming: number): WorldRow[] {
    var count = highestRegistered(nk, wanted(ctx));
    var out: WorldRow[] = [];
    var allBusy = true;
    for (var n = 1; n <= count; n++) {
      var id = ensureWorld(nk, logger, n);
      var size = playersIn(nk, id);
      if (fits(size, coming)) allBusy = false;
      out.push({ world: n, matchId: id, players: size, max: MAX_PLAYERS, sim: PB_SIM_VERSION });
    }
    if (allBusy && count < HARD_CAP) {
      var next = count + 1;
      out.push({ world: next, matchId: ensureWorld(nk, logger, next), players: 0, max: MAX_PLAYERS, sim: PB_SIM_VERSION });
    }
    return out;
  }

  /**
   * These RPCs are registered without the hub's guard. A thrown JS Error reaches the client as
   * HTTP 500 with its stack; Nakama's { message, code } shape answers with that status and the
   * bare code only.
   */
  export function refuse(message: string, code: number): never {
    throw { message: message, code: code };
  }

  export function rpcWorlds(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, _payload: string): string {
    if (!ctx.userId) refuse("unauthenticated", 16);
    PbSocial.copy({ nk: nk, logger: logger }, ctx.userId as string);
    return JSON.stringify({ worlds: openWorlds(ctx, logger, nk, 1), sim: PB_SIM_VERSION });
  }

  // ---------------------------------------------------------------- a party's trip

  /** The number of the world that this is or was the match of, or 0. */
  function numberOf(nk: nkruntime.Nakama, matchId: string): number {
    var keys: nkruntime.StorageReadRequest[] = [];
    for (var n = 1; n <= HARD_CAP; n++) keys.push({ collection: PbWorld.REGISTRY.collection, key: "world-" + n, userId: PbWorld.SYSTEM_USER });
    var rows = nk.storageRead(keys);
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i].value as Registered;
      if (row.matchId === matchId || (row.was || []).indexOf(matchId) >= 0) return Number(rows[i].key.slice("world-".length));
    }
    return 0;
  }

  /** Whether `coming` people find a world together. Unlike openWorlds it makes none. */
  function hasPlaces(ctx: nkruntime.Context, nk: nkruntime.Nakama, coming: number): boolean {
    var count = highestRegistered(nk, wanted(ctx));
    if (count < HARD_CAP) return true;
    for (var n = 1; n <= count; n++) {
      var row = readRow(nk, n);
      if (fits(playersIn(nk, row ? String((row.value as Registered).matchId || "") : ""), coming)) return true;
    }
    return false;
  }

  /**
   * One world for everybody of a trip. It is public like any other: nobody's place is kept, and nobody is kept out.
   * What the trip adds is where to go, so the page skips pb.worlds.
   */
  export var partyRoom: PartyTravel.RoomAdapter = {
    // PbWorld.GAME_ID, which is not there yet when this file runs.
    game: "peoples-bitcoin",
    room: "world",
    min: 1,
    seats: 6,
    // No migration adds a row for it. A missing row is off, and the owner's INSERT turns it on (docs/social.md).
    flag: "party_peoples_bitcoin",
    // What HELLO carries: a world puts a page with another one out.
    versions: function () {
      return { proto: PROTOCOL, sim: PB_SIM_VERSION };
    },
    member: function () {
      return "";
    },
    check: function (ctx, _logger, nk, options, coming) {
      if (Object.keys(options || {}).length) return "bad_options";
      if (Maint.on(nk)) return "maintenance";
      return hasPlaces(ctx, nk, coming || 1) ? "" : "busy";
    },
    open: function (ctx, logger, nk, req) {
      var worlds = openWorlds(ctx, logger, nk, req.roster.length);
      for (var i = 0; i < worlds.length; i++) if (worlds[i].matchId && fits(worlds[i].players, req.roster.length)) return worlds[i].matchId;
      throw new Error("no world has " + req.roster.length + " places");
    },
    drop: function () {
      return true;
    },
    follow: function (nk, logger, matchId) {
      var n = numberOf(nk, matchId);
      return n ? ensureWorld(nk, logger, n) : "";
    },
    // The page skips pb.worlds, which makes the copy for everybody else.
    arriving: function (at, userId) {
      PbSocial.copy(at, userId);
    },
  };
}

PartyTravel.registerRoom(PbRpcs.partyRoom);

namespace PbRpcs {
  /**
   * Development only (answers only when PB_DEV_RPCS=1): runs PB's world bench
   * inside this runtime and returns the phase timings, to size worlds on a node.
   */
  export function rpcBench(ctx: nkruntime.Context, _logger: nkruntime.Logger, _nk: nkruntime.Nakama, payload: string): string {
    // Off, it answers like an RPC that does not exist (NOT_FOUND).
    if (!ctx.env || ctx.env["PB_DEV_RPCS"] !== "1") refuse("not_found", 5);
    if (!ctx.userId) refuse("unauthenticated", 16);
    var body: { players?: number; ticks?: number; walk?: number } = {};
    try {
      if (payload) body = JSON.parse(payload) as { players?: number; ticks?: number; walk?: number };
    } catch (_e) {
      refuse("bad_json", 3);
    }
    if (!body || typeof body !== "object") refuse("bad_json", 3);
    var players = Math.max(1, Math.min(100, Math.floor(Number(body.players) || 100)));
    var ticks = Math.max(1, Math.min(200, Math.floor(Number(body.ticks) || 30)));
    var walk = Math.max(0, Math.min(1, Number(body.walk) || 0));
    var result = PbSim.benchWorld(players, ticks, walk, function () {
      return Date.now();
    });
    return JSON.stringify({ players: players, ticks: ticks, walk: walk, result: result, sim: PB_SIM_VERSION });
  }
}

function rpcPbBench(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return PbRpcs.rpcBench(ctx, logger, nk, payload);
}

function rpcPbWorlds(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return PbRpcs.rpcWorlds(ctx, logger, nk, payload);
}

function rpcPbFriendsMove(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return HubRpc.guard(PbSocial.move, ctx, logger, nk, payload);
}
