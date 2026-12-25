// Parties: who is in one, invites, and what a member sees (docs/contracts/social-travel.md §4.4, §5.4).
//
// Every change is one SQL function of migration 0093, which takes the locks. Each answers whom to tell
// (`notify`) and which rooms lost someone (`drops`); settle() does both after the commit.
HubFeatures.add("party.v1", "social_party", "social_friends");

namespace HubParty {
  var PARTY_MAX = 6;
  var SWEEP_EVERY_S = 30;

  interface Change {
    notify?: { partyId: string; rev: number; users: string[] }[];
    drops?: { matchId: string; game: string; userId: string }[];
    /** Whose invite went away because of a block. Nothing tells them: their next beat counts one less. */
    invites?: string[];
  }

  export interface Seat {
    userId: string;
    state: string;
    code: string;
  }

  export interface Trip {
    travelId: string;
    game: string;
    room: string;
    matchId: string | null;
    enterBy: number;
    seats: Seat[];
  }

  export interface Member {
    userId: string;
    username: string;
    away: boolean;
    stale: boolean;
    blockedGame: string;
    blockedCode: string;
  }

  export interface Party {
    partyId: string;
    leaderId: string;
    rev: number;
    open: string;
    members: Member[];
    trip: Trip | null;
    closed: Trip[];
  }

  // ---------------------------------------------------------------- after a change

  /** Tells the members (1101) and the rooms. The change is committed, so nothing here may fail it. */
  export function settle(at: SocialCall.Server, result: SocialCall.Json): void {
    var change = result as Change;
    var notify = change.notify || [];
    for (var i = 0; i < notify.length; i++) {
      SocialPresence.forget(at.nk, notify[i].users);
      for (var u = 0; u < notify[i].users.length; u++) {
        SocialPresence.push(at.nk, at.logger, notify[i].users[u], 1101, "party_changed", { partyId: notify[i].partyId, rev: notify[i].rev });
      }
    }
    SocialPresence.forget(at.nk, change.invites || []);
    var drops = change.drops || [];
    for (var d = 0; d < drops.length; d++) PartyTravel.drop(at, drops[d].game, drops[d].matchId, drops[d].userId);
  }

  /** Runs one of the SQL functions, answers its refusal, and tells everyone it concerns. */
  export function change(call: SocialCall.Call, sql: string, args: unknown[]): SocialCall.Json {
    var result = SocialCall.check(SocialCall.sql(call.nk, "SELECT " + sql + "::text AS result", args) || {});
    settle(call, result);
    return result;
  }

  // ---------------------------------------------------------------- reading a party

  export function read(nk: nkruntime.Nakama, userId: string): Party | null {
    var found = SocialCall.sql(nk, "SELECT game.party_read($1::uuid)::text AS result", [userId]);
    return found ? (found.party as Party | null) : null;
  }

  function partyIdOf(nk: nkruntime.Nakama, userId: string): string {
    var rows = nk.sqlQuery("SELECT party_id::text AS id FROM game.party_member WHERE user_id = $1::uuid", [userId]);
    return rows && rows.length ? String(rows[0].id) : "";
  }

  /** The rules that depend on time: a new leader, members who are gone, trips that are over. */
  export function sweep(at: SocialCall.Server, partyId: string): void {
    var nk = at.nk;
    // A match that ended closes its trip, so that nobody is told to come to it. A trip into a world goes on with the world.
    var trips = nk.sqlQuery("SELECT travel_id::text AS id, leader_id::text AS leader, game_id, match_id FROM game.party_travel WHERE party_id = $1::uuid AND closed_at IS NULL AND match_id IS NOT NULL", [partyId]) || [];
    for (var t = 0; t < trips.length; t++) {
      var trip = { travelId: String(trips[t].id), leaderId: String(trips[t].leader), game: String(trips[t].game_id) };
      if (!nk.matchGet(String(trips[t].match_id))) PartyTravel.gone(at, trip, String(trips[t].match_id));
    }
    // Only for someone who has been silent for half an hour does a socket decide.
    var silent = nk.sqlQuery("SELECT user_id::text AS id FROM game.party_member WHERE party_id = $1::uuid AND seen_at < now() - interval '30 minutes'", [partyId]) || [];
    var here: string[] = [];
    for (var i = 0; i < silent.length; i++) if (nk.streamCount({ mode: 0, subject: String(silent[i].id) }) > 0) here.push(String(silent[i].id));
    PartyTravel.dropAgain(at, partyId);
    settle(at, SocialCall.sql(nk, "SELECT game.party_sweep($1::uuid, $2::uuid[])::text AS result", [partyId, SocialCall.uuids(here)]) || {});
    nk.localcachePut("soc:swept:" + partyId, "1", SWEEP_EVERY_S);
  }

  /** The caller's party after the rules of time, or null. Before every change of a party. */
  export function current(call: SocialCall.Call): Party | null {
    var id = partyIdOf(call.nk, call.who.userId);
    if (!id) return null;
    sweep(call, id);
    return read(call.nk, call.who.userId);
  }

  function isAlive(nk: nkruntime.Nakama, trip: Trip): boolean {
    return trip.matchId !== null && !!nk.matchGet(trip.matchId);
  }

  export function view(call: SocialCall.Call, party: Party): SocialCall.Json {
    var nk = call.nk;
    var me = call.who.userId;
    var ids: string[] = [];
    for (var i = 0; i < party.members.length; i++) ids.push(party.members[i].userId);
    // Party members always see each other's place, also of someone who hides it from friends.
    var places = SocialPresence.places(nk, ids, SocialPresence.matureOk(nk, call.logger, me));
    var members: SocialCall.Json[] = [];
    var blocked: SocialCall.Json | null = null;
    for (var m = 0; m < party.members.length; m++) {
      var one = party.members[m];
      var member: SocialCall.Json = {
        userId: one.userId,
        name: SocialPresence.shown(one.username),
        leader: one.userId === party.leaderId,
        state: one.away ? "away" : "here",
        where: places[one.userId].where,
      };
      if (places[one.userId].game) member.game = places[one.userId].game;
      members.push(member);
      if (one.userId === me && one.blockedCode) blocked = { game: one.blockedGame, code: one.blockedCode };
    }
    // Without an open trip: the newest one whose room still runs, to offer "Rejoin". Not one into a world, which runs
    // on until the next restart, also when everybody is back.
    var trip = party.trip;
    for (var c = 0; !trip && c < party.closed.length; c++) if (party.closed[c].room !== "world" && isAlive(nk, party.closed[c])) trip = party.closed[c];
    var out: SocialCall.Json = {
      partyId: party.partyId,
      rev: party.rev,
      leaderId: party.leaderId,
      open: party.open,
      max: PARTY_MAX,
      members: members,
      travel: trip ? tripView(trip) : null,
    };
    var shard = call.who.scope === "hub" ? SocialPresence.shardOf(nk, party.leaderId) : "";
    if (shard) out.leaderShard = shard;
    if (blocked) out.blocked = blocked;
    return out;
  }

  function tripView(trip: Trip): SocialCall.Json {
    var seats: SocialCall.Json[] = [];
    for (var i = 0; i < trip.seats.length; i++) {
      var seat: SocialCall.Json = { userId: trip.seats[i].userId, state: trip.seats[i].state };
      if (trip.seats[i].code) seat.code = trip.seats[i].code;
      seats.push(seat);
    }
    return { travelId: trip.travelId, game: trip.game, room: trip.room, enterBy: trip.enterBy, seats: seats };
  }

  /** The caller's party as they see it, read again. Throws not_in_party. */
  export function mine(call: SocialCall.Call): SocialCall.Json {
    var party = read(call.nk, call.who.userId);
    if (!party) throw SocialCall.refuse("not_in_party");
    return view(call, party);
  }

  function viewOrNull(call: SocialCall.Call, party: Party | null): SocialCall.Json | null {
    return party ? view(call, party) : null;
  }

  /** A beat of someone in a party: they are here, and the rules of time run now and then. */
  export function beat(call: SocialCall.Call): SocialCall.Json | null {
    var rows = call.nk.sqlQuery("UPDATE game.party_member SET seen_at = now() WHERE user_id = $1::uuid RETURNING party_id::text AS id", [call.who.userId]);
    if (rows && rows.length && call.nk.localcacheGet("soc:swept:" + String(rows[0].id)) !== "1") sweep(call, String(rows[0].id));
    var party = rows && rows.length ? read(call.nk, call.who.userId) : null;
    if (!party) SocialPresence.forget(call.nk, [call.who.userId]);
    return viewOrNull(call, party);
  }

  // ---------------------------------------------------------------- friends whose party is open

  interface OpenParty {
    partyId: string;
    size: number;
  }

  /** Of these people: whose party the viewer may join without an invite. Every rule but the size (§5.3). */
  function openTo(nk: nkruntime.Nakama, viewer: string, ids: string[]): { [friendId: string]: OpenParty } {
    var rows = nk.sqlQuery(
      "SELECT m.user_id::text AS friend, p.party_id::text AS party, (SELECT count(*) FROM game.party_member n WHERE n.party_id = p.party_id)::integer AS size"
        + " FROM game.party_member m JOIN game.party p ON p.party_id = m.party_id"
        + " WHERE m.user_id = ANY($2::uuid[]) AND p.open_to = 'friends' AND NOT ($1::uuid = ANY(p.kicked))"
        + " AND EXISTS (SELECT 1 FROM user_edge e WHERE e.source_id = $1::uuid AND e.destination_id = m.user_id AND e.state = 0)"
        + " AND EXISTS (SELECT 1 FROM user_edge e WHERE e.source_id = $1::uuid AND e.destination_id = p.leader_id AND e.state = 0)"
        // Joining through someone who hides their place would tell what they hide.
        + " AND NOT EXISTS (SELECT 1 FROM game.social_prefs s WHERE s.user_id = m.user_id AND s.presence = 'nobody')"
        + " AND NOT EXISTS (SELECT 1 FROM game.party_member x WHERE x.party_id = p.party_id AND x.user_id = $1::uuid)"
        + " AND NOT game.party_blocks(p.party_id, $1::uuid)",
      [viewer, SocialCall.uuids(ids)],
    ) || [];
    var out: { [friendId: string]: OpenParty } = {};
    for (var i = 0; i < rows.length; i++) out[String(rows[i].friend)] = { partyId: String(rows[i].party), size: Number(rows[i].size) };
    return out;
  }

  /** For friends.list: party.join would work with these friends right now. */
  export function joinable(call: SocialCall.Call, friends: string[]): { [friendId: string]: boolean } {
    var out: { [friendId: string]: boolean } = {};
    if (!Flags.on(call.nk, "social_party", call.who.userId, call.logger)) return out;
    if (HubChat.isGuest(call.nk, call.logger, call.who.userId)) return out;
    var open = openTo(call.nk, call.who.userId, friends);
    for (var id in open) out[id] = open[id].size < PARTY_MAX;
    return out;
  }

  // ---------------------------------------------------------------- the RPCs

  export var get = SocialCall.serve({ rpc: "party.get", flag: "social_party", scope: "any", limit: 30 }, function (call) {
    var party = current(call);
    var rows = call.nk.sqlQuery(
      "SELECT i.invite_id::text AS id, i.party_id::text AS party, i.from_user::text AS from_id, u.username,"
        + " (SELECT count(*) FROM game.party_member m WHERE m.party_id = i.party_id)::integer AS size,"
        + " floor(extract(epoch FROM i.expires_at) * 1000)::bigint::text AS expires"
        + " FROM game.party_invite i LEFT JOIN users u ON u.id = i.from_user"
        + " WHERE i.to_user = $1::uuid AND i.expires_at > now() ORDER BY i.expires_at, i.invite_id",
      [call.who.userId],
    ) || [];
    var invites: SocialCall.Json[] = [];
    for (var i = 0; i < rows.length; i++) {
      invites.push({
        inviteId: String(rows[i].id),
        partyId: String(rows[i].party),
        from: { userId: String(rows[i].from_id), name: SocialPresence.shown(rows[i].username) },
        size: Number(rows[i].size),
        expiresAt: Number(rows[i].expires),
      });
    }
    return { party: viewOrNull(call, party), invites: invites };
  });

  export var invite = SocialCall.serve({ rpc: "party.invite", flag: "social_party", scope: "hub", limit: 30 }, function (call) {
    var nk = call.nk;
    var me = call.who.userId;
    SocialCall.signedIn(call);
    var other = SocialCall.idIn(call.body, "userId");
    if (HubChat.mutedUntil(nk, call.logger, me) > Date.now() || !other || other === me) throw SocialCall.refuse("not_allowed");
    current(call);
    var closed = nk.sqlQuery("SELECT 1 AS closed FROM game.social_prefs WHERE user_id = $1::uuid AND invites = 'nobody'", [other]);
    // Nobody learns that a friend takes no invites: the answer is the same, and nothing is delivered.
    var deliver = !(closed && closed.length) && !HubChat.isGuest(nk, call.logger, other);
    var inviteId = nk.uuidv4();
    var sent = change(call, "game.party_invite_send($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::boolean)", [me, other, nk.uuidv4(), inviteId, deliver]);
    SocialPresence.forget(nk, [me]);
    if (sent.delivered === true) {
      SocialPresence.forget(nk, [other]);
      SocialPresence.push(nk, call.logger, other, 1102, "party_invite", {
        inviteId: inviteId,
        partyId: sent.partyId,
        from: me,
        name: SocialPresence.names(nk, [me])[me],
        size: sent.size,
        expiresAt: sent.expiresAt,
      });
    }
    return { sent: true };
  });

  export var respond = SocialCall.serve({ rpc: "party.respond", flag: "social_party", scope: "any", limit: 20 }, function (call) {
    var nk = call.nk;
    var me = call.who.userId;
    SocialCall.signedIn(call);
    if (typeof call.body.accept !== "boolean") throw SocialCall.refuse("bad_json");
    var inviteId = SocialCall.idIn(call.body, "inviteId");
    var rows = inviteId ? nk.sqlQuery("SELECT party_id::text AS id FROM game.party_invite WHERE invite_id = $1::uuid AND to_user = $2::uuid", [inviteId, me]) : [];
    if (!rows || !rows.length) throw SocialCall.refuse("invite_invalid");
    if (call.body.accept) {
      sweep(call, String(rows[0].id));
      change(call, "game.party_join($1::uuid, $2::uuid, $3::uuid)", [me, String(rows[0].id), inviteId]);
    } else change(call, "game.party_respond_no($1::uuid, $2::uuid)", [me, inviteId]);
    SocialPresence.forget(nk, [me]);
    return { party: viewOrNull(call, read(nk, me)) };
  });

  export var join = SocialCall.serve({ rpc: "party.join", flag: "social_party", scope: "hub", limit: 10 }, function (call) {
    SocialCall.signedIn(call);
    var friend = SocialCall.idIn(call.body, "friendId");
    var theirs = friend ? partyIdOf(call.nk, friend) : "";
    if (!theirs) throw SocialCall.refuse("invite_invalid");
    // The leader may change here, and the leader has to be the caller's friend.
    sweep(call, theirs);
    if (partyIdOf(call.nk, call.who.userId) !== theirs) {
      var open = openTo(call.nk, call.who.userId, [friend])[friend];
      if (!open) throw SocialCall.refuse("invite_invalid");
      change(call, "game.party_join($1::uuid, $2::uuid, NULL::uuid)", [call.who.userId, open.partyId]);
    }
    return { party: mine(call) };
  });

  export var leave = SocialCall.serve({ rpc: "party.leave", flag: "social_party", scope: "any", limit: 20 }, function (call) {
    change(call, "game.party_leave($1::uuid)", [call.who.userId]);
    return { ok: true };
  });

  export var set = SocialCall.serve({ rpc: "party.set", flag: "social_party", scope: "hub", limit: 30 }, function (call) {
    var keys = Object.keys(call.body);
    var value = call.body[keys[0]];
    if (keys.length !== 1 || typeof value !== "string") throw SocialCall.refuse("bad_json");
    if (keys[0] !== "kick" && keys[0] !== "leader" && !(keys[0] === "open" && (value === "invite" || value === "friends"))) throw SocialCall.refuse("bad_json");
    var me = call.who.userId;
    current(call);
    if (keys[0] === "open") change(call, "game.party_set($1::uuid, NULL::uuid, $2::text)", [me, value]);
    else {
      // Text that is no id is nobody's: the caller still has to lead the party, and nothing changes.
      var other = SocialCall.isId(value) ? value.toLowerCase() : me;
      if (keys[0] === "kick") change(call, "game.party_kick($1::uuid, $2::uuid)", [me, other]);
      else change(call, "game.party_set($1::uuid, $2::uuid, NULL::text)", [me, other]);
    }
    return { party: mine(call) };
  });

  // ---------------------------------------------------------------- a deleted account

  /** Everything this area keeps about an account. Safe to run again. */
  export function erase(nk: nkruntime.Nakama, logger: nkruntime.Logger, userId: string): void {
    settle({ nk: nk, logger: logger }, SocialCall.sql(nk, "SELECT game.social_erase($1::uuid)::text AS result", [userId]) || {});
    SocialPresence.clear(nk, userId);
    SocialPresence.forget(nk, [userId]);
  }
}
