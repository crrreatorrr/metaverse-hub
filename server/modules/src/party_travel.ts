// Travelling into a game together (docs/contracts/social-travel.md §5.5, §5.6, §6.4, §6.6, §7).
//
// A trip reserves a seat for each member. A seat is entered through portal.enter, by its owner only.
// The game page then asks party.arrival where to go, and the first page to ask makes the room.
namespace PartyTravel {
  export interface RoomRequest {
    travelId: string;
    leaderId: string;
    /** The live seats. */
    roster: string[];
    /** Cleaned names by user id. */
    names: { [userId: string]: string };
    options: { [key: string]: string | number };
  }

  /** What a game's own match file supplies, so that its players arrive in one room. */
  export interface RoomAdapter {
    game: string;
    room: "private" | "world";
    min: number;
    seats: number;
    /** game.server_flags key, asked for the leader. Off: the game counts as "none". */
    flag: string;
    /** What the client's `versions` must equal. */
    versions(): { [key: string]: string };
    /** "" or why this account cannot come. Only that member sees the code. */
    member(nk: nkruntime.Nakama, logger: nkruntime.Logger, userId: string): string;
    /**
     * "" or an error code: maintenance, no free room, bad_options. Asked when a trip starts and again before `open`.
     * `coming`: for how many people, as soon as that is known.
     */
    check(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, options: RoomRequest["options"], coming?: number): string;
    /** Makes the room and returns its match id. Throws when it cannot. */
    open(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, req: RoomRequest): string;
    /** This account is not coming. True when the room confirmed it. */
    drop(nk: nkruntime.Nakama, logger: nkruntime.Logger, matchId: string, userId: string): boolean;
    /** Only for a world, which outlives its match: the match it goes on in after a restart, or "" when it is none of its worlds. */
    follow?(nk: nkruntime.Nakama, logger: nkruntime.Logger, matchId: string): string;
    /** This account's page is told the match id next, and joins. Never throws. */
    arriving?(at: SocialCall.Server, userId: string): void;
  }

  var OPTIONS_BYTES = 256;
  var SEAT_CODE = /^[a-z0-9_]{1,40}$/;
  /** A game without rooms: everyone plays their own run. */
  var NO_ROOM_SEATS = 6;
  /** How long a page waits before it asks again, while someone else makes the room. */
  var RETRY_MS = 500;
  var RETRY_SLOW_MS = 2000;
  var SLOW_AFTER_MS = 5000;
  /** One party.arrival does one thing per turn, and reads the seat again before the next. */
  var TURNS = 6;

  var adapters: { [game: string]: RoomAdapter } = {};

  /** At the top level of the game's own file, like HubGames.register. */
  export function registerRoom(adapter: RoomAdapter): void {
    adapters[adapter.game] = adapter;
  }

  export function adapterOf(game: string): RoomAdapter | null {
    return Object.prototype.hasOwnProperty.call(adapters, game) ? adapters[game] : null;
  }

  // ---------------------------------------------------------------- the room of a trip

  interface Trip {
    travelId: string;
    leaderId: string;
    game: string;
  }

  /** True when the room knows that someone is not coming, or there is none to tell. Never throws. */
  function told(at: SocialCall.Server, game: string, matchId: string, userId: string): boolean {
    var adapter = adapterOf(game);
    try {
      if (!adapter || adapter.drop(at.nk, at.logger, matchId, userId) || !at.nk.matchGet(matchId)) return true;
    } catch (e) {
      at.logger.warn("party drop " + matchId + " " + String(e));
    }
    at.logger.info("party drop not confirmed " + game + " " + matchId);
    return false;
  }

  function due(at: SocialCall.Server, matchId: string, userId: string, again: boolean): void {
    at.nk.sqlExec(
      "UPDATE game.party_seat s SET drop_due = $3::boolean FROM game.party_travel t WHERE t.travel_id = s.travel_id AND t.match_id = $1::text AND s.user_id = $2::uuid",
      [matchId, userId, again],
    );
  }

  /**
   * Tells a room that someone is not coming. The change is committed, so nothing here may fail it. Until the
   * room has confirmed it, that person could still walk in with the match id, so the party's sweep asks again.
   */
  export function drop(at: SocialCall.Server, game: string, matchId: string, userId: string): void {
    if (told(at, game, matchId, userId)) return;
    try {
      due(at, matchId, userId, true);
    } catch (e) {
      at.logger.warn("party drop not noted " + matchId + " " + String(e));
    }
  }

  /** The rooms of this party that have not confirmed a drop yet. */
  export function dropAgain(at: SocialCall.Server, partyId: string): void {
    var rows = at.nk.sqlQuery(
      "SELECT t.game_id, t.match_id, s.user_id::text AS user_id FROM game.party_travel t JOIN game.party_seat s USING (travel_id)"
        + " WHERE t.party_id = $1::uuid AND s.drop_due AND t.match_id IS NOT NULL",
      [partyId],
    ) || [];
    for (var i = 0; i < rows.length; i++) {
      if (told(at, String(rows[i].game_id), String(rows[i].match_id), String(rows[i].user_id))) due(at, String(rows[i].match_id), String(rows[i].user_id), false);
    }
  }

  /**
   * A world that was restarted goes on in another match, and the trip leads there from now on, whoever has joined it.
   * "" when the trip has no such world. "wait": nobody can say yet. Never throws.
   */
  function followed(at: SocialCall.Server, trip: Trip, matchId: string): string {
    var adapter = adapterOf(trip.game);
    if (!adapter || !adapter.follow) return "";
    try {
      // As for any room: with the game's switch off no new one opens, and in a maintenance not yet.
      if (!SocialCall.on(at.nk, adapter.flag, trip.leaderId, at.logger)) return "";
      if (Maint.on(at.nk)) return "wait";
      var next = adapter.follow(at.nk, at.logger, matchId);
      if (!next) return "";
      at.nk.sqlExec("UPDATE game.party_travel SET match_id = $3::text WHERE travel_id = $1::uuid AND match_id = $2::text", [trip.travelId, matchId, next]);
      return "retry";
    } catch (e) {
      at.logger.warn("party world " + trip.game + " " + String(e));
      return "wait";
    }
  }

  /** The match of a trip has ended. "retry": look at the trip again. "wait": the same, a little later. "ended": it is over. */
  export function gone(at: SocialCall.Server, trip: Trip, matchId: string): string {
    var next = followed(at, trip, matchId);
    if (next) return next;
    var result = SocialCall.sql(at.nk, "SELECT game.party_room_gone($1::uuid, $2::text)::text AS result", [trip.travelId, matchId]) || {};
    HubParty.settle(at, result);
    return String(result.result);
  }

  // ---------------------------------------------------------------- party.travel

  function optionsIn(body: SocialCall.Json, adapter: RoomAdapter | null): RoomRequest["options"] {
    var raw = body.options === undefined ? {} : body.options;
    if (!raw || typeof raw !== "object" || Object.prototype.toString.call(raw) === "[object Array]") throw SocialCall.refuse("bad_options");
    var options = raw as RoomRequest["options"];
    for (var key in options) {
      if (!adapter || (typeof options[key] !== "string" && typeof options[key] !== "number")) throw SocialCall.refuse("bad_options");
    }
    if (JSON.stringify(options).length > OPTIONS_BYTES) throw SocialCall.refuse("bad_options");
    return options;
  }

  /** "" or why this member cannot come. Only they see it. */
  function whyNot(call: SocialCall.Call, member: HubParty.Member, gates: string[] | null, adapter: RoomAdapter | null): string {
    // The leader is here: they have just asked.
    if (member.away && member.userId !== call.who.userId) return "away";
    for (var i = 0; gates && i < gates.length; i++) if (!HubGate.checkGate(call.nk, member.userId, gates[i]).ok) return "gate_locked";
    if (gates === null) return "gate_locked";
    return adapter ? adapter.member(call.nk, call.logger, member.userId) : "";
  }

  export var travel = SocialCall.serve({ rpc: "party.travel", flag: "social_party", scope: "hub", limit: 30 }, function (call) {
    var nk = call.nk;
    var me = call.who.userId;
    var body = call.body;
    if (body.cancel !== undefined && body.cancel !== true) throw SocialCall.refuse("bad_json");
    var closed = body.cancel ? null : Maint.deny(nk);
    if (closed) throw SocialCall.refuse("maintenance", JSON.parse(closed) as SocialCall.Json);
    var party = HubParty.current(call);
    if (!party) throw SocialCall.refuse("not_in_party");
    if (party.leaderId !== me) throw SocialCall.refuse("not_leader");
    if (body.cancel) {
      HubParty.change(call, "game.party_travel_cancel($1::uuid)", [me]);
      return { party: HubParty.mine(call) };
    }

    var game = typeof body.game === "string" ? body.game : "";
    if (!GameRegistry.isLive(game)) throw SocialCall.refuse("bad_game");
    var adapter = adapterOf(game);
    if (adapter && !SocialCall.on(nk, adapter.flag, me, call.logger)) adapter = null;
    var options = optionsIn(body, adapter);
    var refused = adapter ? adapter.check(call.ctx, call.logger, nk, options) : "";
    if (refused === "bad_options") throw SocialCall.refuse("bad_options");

    // Who goes. The leader always does, and nobody is asked for whom the leader did not name.
    var named: { [userId: string]: boolean } | null = null;
    if (body.members !== undefined) {
      if (Object.prototype.toString.call(body.members) !== "[object Array]") throw SocialCall.refuse("bad_json");
      named = {};
      var list = body.members as unknown[];
      for (var n = 0; n < list.length; n++) {
        if (typeof list[n] !== "string") throw SocialCall.refuse("bad_json");
        named[SocialCall.isId(list[n]) ? String(list[n]).toLowerCase() : String(list[n])] = true;
      }
    }
    var gates = HubGate.sessionGateIds(nk, game);
    var going: string[] = [];
    var blocked: { [userId: string]: string } = {};
    var missing: string[] = [];
    for (var m = 0; m < party.members.length; m++) {
      var id = party.members[m].userId;
      if (named && id !== me && !named[id]) continue;
      var why = whyNot(call, party.members[m], gates, adapter);
      if (!why) going.push(id);
      else {
        blocked[id] = why;
        if (named || id === me) missing.push(id);
      }
      if (named) delete named[id];
    }
    for (var stranger in named || {}) missing.push(stranger);
    if (missing.length) {
      // The leader learns who, never why. The reason is in that member's own view.
      if (Object.keys(blocked).length) {
        HubParty.change(call, "game.party_blocked_set($1::uuid, $2::uuid, $3::text, $4::jsonb)", [me, party.partyId, game, JSON.stringify(blocked)]);
      }
      throw SocialCall.refuse("members_unavailable", { userIds: missing });
    }
    var seats = adapter ? adapter.seats : NO_ROOM_SEATS;
    var min = adapter ? adapter.min : 1;
    if (going.length > seats) throw SocialCall.refuse("party_too_large", { seats: seats, size: going.length });
    if (going.length < min) throw SocialCall.refuse("party_too_small", { min: min });
    // A world is chosen by its free places, and only now it is known how many come.
    if (adapter && adapter.room === "world" && !refused) refused = adapter.check(call.ctx, call.logger, nk, options, going.length);
    if (refused) throw SocialCall.refuse("game_unavailable", { code: refused });

    var opened = HubParty.change(
      call,
      "game.party_travel_open($1::uuid, $2::uuid, $3::uuid, $4::text, $5::text, $6::integer, $7::jsonb, $8::uuid[], $9::jsonb)",
      [me, party.partyId, nk.uuidv4(), game, adapter ? adapter.room : "none", min, JSON.stringify(options), SocialCall.uuids(going), JSON.stringify(blocked)],
    );
    var seated = opened.seats as string[];
    for (var s = 0; s < seated.length; s++) {
      SocialPresence.push(nk, call.logger, seated[s], 1103, "party_travel", {
        partyId: opened.partyId,
        travelId: opened.travelId,
        game: game,
        enterBy: opened.enterBy,
      });
    }
    return { party: HubParty.mine(call) };
  });

  export var stay = SocialCall.serve({ rpc: "party.stay", flag: "social_party", scope: "any", limit: 20 }, function (call) {
    var travelId = SocialCall.idIn(call.body, "travelId");
    if (!travelId) throw SocialCall.refuse("not_on_travel");
    HubParty.change(call, "game.party_stay($1::uuid, $2::uuid)", [call.who.userId, travelId]);
    return { ok: true };
  });

  // ---------------------------------------------------------------- portal.enter with `travel`

  /** What portal.enter was asked. `error` refuses it before anything has happened. */
  export interface Ask {
    error: string;
    travelId: string;
    confirm: boolean;
  }

  export function ask(nk: nkruntime.Nakama, logger: nkruntime.Logger, userId: string, game: string, body: SocialCall.Json): Ask {
    var out: Ask = { error: "", travelId: "", confirm: body.confirm === true };
    if (!SocialCall.isId(body.travel) || (body.confirm !== undefined && typeof body.confirm !== "boolean") || body.ranked === true) out.error = "bad_json";
    else if (!SocialCall.on(nk, "social_party", userId, logger)) out.error = "unsupported";
    else {
      var entry = GameRegistry.get(game);
      if (entry && entry.mature && !SocialPresence.matureOk(nk, logger, userId)) out.error = "mature_required";
      out.travelId = body.travel.toLowerCase();
    }
    return out;
  }

  export interface Entry {
    userId: string;
    game: string;
    sessionId: string;
    effects: unknown;
    jti: string;
    /** Hex. */
    ticketHash: string;
    loginAt: number | null;
  }

  /**
   * Login check, seat check, session, seat and ticket in one transaction. Answers what game.open_portal
   * does, or `error`: then nothing has changed, and the player's open game goes on.
   */
  export function enter(at: SocialCall.Server, asked: Ask, entry: Entry): SocialCall.Json {
    var nk = at.nk;
    var rows = nk.sqlQuery("SELECT match_id FROM game.party_travel WHERE travel_id = $1::uuid AND match_id IS NOT NULL", [asked.travelId]);
    var matchId = rows && rows.length ? String(rows[0].match_id) : "";
    var playing = SocialPresence.playing(nk, entry.userId);
    var result = SocialCall.sql(
      nk,
      "SELECT game.party_travel_enter($1::uuid, $2::uuid, $3::text, $4::boolean, $5::uuid, $6::uuid, $7::text, $8::uuid, $9::jsonb, $10::uuid, $11::text, $12::bigint)::text AS result",
      [
        entry.userId, asked.travelId, entry.game, asked.confirm, playing.beatSid, playing.quietSid, matchId && nk.matchGet(matchId) ? matchId : null,
        entry.sessionId, JSON.stringify(entry.effects), entry.jti, entry.ticketHash, entry.loginAt,
      ],
    ) || {};
    if (result.error) return result;
    SocialPresence.sessionOpened(nk, entry.userId);
    HubParty.settle(at, result);
    return result;
  }

  // ---------------------------------------------------------------- the game page

  interface Arrival extends Trip {
    room: string;
    matchId: string | null;
    options: RoomRequest["options"];
    state: string;
    code: string;
    roster: string[];
  }

  function answer(call: SocialCall.Call, seat: Arrival, state: string, more: SocialCall.Json): SocialCall.Json {
    var names = SocialPresence.names(call.nk, seat.roster);
    var seats: SocialCall.Json[] = [];
    for (var i = 0; i < seat.roster.length; i++) seats.push({ userId: seat.roster[i], name: names[seat.roster[i]] });
    var out: SocialCall.Json = { travelId: seat.travelId, game: seat.game, room: seat.room, state: state };
    for (var key in more) out[key] = more[key];
    out.leaderId = seat.leaderId;
    out.seats = seats;
    out.options = seat.options;
    return { arrival: out };
  }

  function sameVersions(want: { [key: string]: string }, have: SocialCall.Json): boolean {
    for (var key in want) if (have[key] !== want[key]) return false;
    return true;
  }

  /** False when the seat was taken away in between. */
  function setCode(call: SocialCall.Call, seat: Arrival, code: string): boolean {
    // Joined is final, and carries no code.
    if (seat.state !== "entered" || seat.code === code) return true;
    var result = SocialCall.sql(call.nk, "SELECT game.party_seat_code($1::uuid, $2::uuid, $3::uuid, $4::text)::text AS result", [call.who.userId, call.who.sid, seat.travelId, code]) || {};
    HubParty.settle(call, result);
    return !result.error;
  }

  /** The claim said "create": this call makes the room, for everyone who still has a seat. */
  function makeRoom(call: SocialCall.Call, adapter: RoomAdapter, seat: Arrival, claim: SocialCall.Json): void {
    var nk = call.nk;
    var roster = claim.roster as string[];
    var options = claim.options as RoomRequest["options"];
    var refused = "";
    var matchId = "";
    try {
      refused = adapter.check(call.ctx, call.logger, nk, options, roster.length);
      if (!refused) {
        matchId = adapter.open(call.ctx, call.logger, nk, {
          travelId: seat.travelId,
          leaderId: String(claim.leaderId),
          roster: roster,
          names: SocialPresence.names(nk, roster),
          options: options,
        });
      }
    } catch (e) {
      call.logger.error("party room " + seat.game + " " + String(e));
    }
    if (!matchId) {
      nk.sqlExec("SELECT game.party_room_free($1::uuid)", [seat.travelId]);
      if (refused) throw SocialCall.refuse("game_unavailable", { code: refused });
      setCode(call, seat, "room_failed");
      throw SocialCall.refuse("room_failed");
    }
    var stored = SocialCall.sql(nk, "SELECT game.party_room_store($1::uuid, $2::text)::text AS result", [seat.travelId, matchId]) || {};
    // Not stored: the trip has closed, or it has a room. Nobody comes to this one, and it ends by itself.
    if (stored.stored !== true) return;
    call.logger.info("party room " + seat.game + " " + matchId);
    var live = stored.roster as string[];
    for (var i = 0; i < roster.length; i++) if (live.indexOf(roster[i]) < 0) drop(call, seat.game, matchId, roster[i]);
  }

  /** Nobody waits for a player who came alone, so they need not wait for the switch either. A page learns of its seat. */
  function cameAlone(nk: nkruntime.Nakama, userId: string, sid: string): SocialCall.Json | null {
    if (!SocialCall.isId(sid)) return null;
    var seats = nk.sqlQuery("SELECT 1 AS seat FROM game.party_seat WHERE user_id = $1::uuid AND sid = $2::uuid", [userId, sid]);
    if (seats && seats.length) throw SocialCall.refuse("room_failed");
    return seats ? { arrival: null } : null;
  }

  export var arrival = SocialCall.serve({ rpc: "party.arrival", flag: "social_party", scope: "game", limit: 40, unread: cameAlone }, function (call) {
    var versions = call.body.versions === undefined ? {} : call.body.versions;
    if (!versions || typeof versions !== "object" || Object.prototype.toString.call(versions) === "[object Array]") throw SocialCall.refuse("bad_json");
    var seat: Arrival | null = null;
    for (var turn = 0; turn < TURNS; turn++) {
      seat = SocialCall.sql(call.nk, "SELECT game.party_arrival_read($1::uuid, $2::uuid)::text AS result", [call.who.userId, call.who.sid]) as unknown as Arrival | null;
      if (!seat) return { arrival: null };
      // A private room is told who is out of the party, and decides itself about somebody who was in it. A world knows
      // nothing of parties, so here the trip ends for a joined seat too. It does not follow the world for them either.
      if (seat.state === "failed" || (seat.room === "world" && seat.code === "removed")) return answer(call, seat, "ended", { code: seat.code });
      var adapter = seat.room === "none" ? null : adapterOf(seat.game);
      // With the game's switch off no new room opens. A room that runs goes on.
      if (!adapter || (!seat.matchId && !SocialCall.on(call.nk, adapter.flag, seat.leaderId, call.logger))) return answer(call, seat, "solo", {});

      var want = adapter.versions();
      if (!sameVersions(want, versions as SocialCall.Json)) {
        if (!setCode(call, seat, "version_mismatch")) continue;
        throw SocialCall.refuse("version_mismatch", { want: want });
      }
      if (!setCode(call, seat, "")) continue;

      if (seat.matchId) {
        if (call.nk.matchGet(seat.matchId)) {
          if (adapter.arriving) adapter.arriving(call, call.who.userId);
          return answer(call, seat, "ready", { matchId: seat.matchId });
        }
        var now = gone(call, seat, seat.matchId);
        if (now === "ended") return answer(call, seat, "ended", { code: "room_ended" });
        if (now === "wait") break;
        continue;
      }
      var claim = SocialCall.sql(call.nk, "SELECT game.party_room_claim($1::uuid)::text AS result", [seat.travelId]) || {};
      HubParty.settle(call, claim);
      if (claim.closed === true) {
        if (claim.code) return answer(call, seat, "ended", { code: claim.code });
        return Number(claim.rooms) > 0 ? answer(call, seat, "ended", { code: "room_ended" }) : { arrival: null };
      }
      if (claim.wait === true) return answer(call, seat, "wait", { retryMs: Number(claim.ageMs) < SLOW_AFTER_MS ? RETRY_MS : RETRY_SLOW_MS });
      if (claim.create === true) makeRoom(call, adapter, seat, claim);
    }
    return answer(call, seat as Arrival, "wait", { retryMs: RETRY_SLOW_MS });
  });

  export var arrived = SocialCall.serve({ rpc: "party.arrived", flag: "social_party", scope: "game", limit: 20 }, function (call) {
    if (typeof call.body.ok !== "boolean") throw SocialCall.refuse("bad_json");
    var travelId = SocialCall.idIn(call.body, "travelId");
    if (!travelId) throw SocialCall.refuse("not_on_travel");
    var code = call.body.code;
    HubParty.change(call, "game.party_arrived($1::uuid, $2::uuid, $3::uuid, $4::boolean, $5::text)", [
      call.who.userId, call.who.sid, travelId, call.body.ok, typeof code === "string" && SEAT_CODE.test(code) ? code : "failed",
    ]);
    return { ok: true };
  });
}
