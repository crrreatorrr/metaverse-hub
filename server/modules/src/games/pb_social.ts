// Blocks and friends of the hub in The People's Bitcoin's worlds (docs/games/pb-world.md, "Blocks of the hub" and
// "Friends of the hub").
//
// The game keeps lists of friends and ignores in its characters, and the pinned bundle works with them. This file keeps
// the ignores equal to the player's blocks in the hub and adds their hub friends to the friends, through host.viewOf, and
// looks at what goes in and out of the host. Only for players who have the switch `social_friends`: for everybody else
// the world is as it was.

namespace PbSocial {
  /**
   * One row per player: { only: [ids], hub: [ids], friends?: [ids] }. The lists themselves are in the character. The row
   * says who decides about the people on them. `only`: this game, they are ignored here and not blocked in the hub.
   * `hub`: the hub, they leave the list with their block. Somebody in neither was ignored by the game alone. They stay,
   * and the next copy takes them. `friends`: who is on the list of friends because of the hub, and leaves it with the
   * friendship. Every other friend is an old name of the game.
   */
  export var MARKER = { collection: "pb_social", key: "main" };
  /** 30 s. The host sends every list of friends in these same loops, so each goes out right after a read. */
  var PULL_LOOPS = 150;
  /** What was read counts this long, so one missed round is no gap. */
  var KNOWN_MS = 45000;
  /** After a read that failed. A slow failure waits longer, or the world would do nothing else. */
  var AGAIN_MS = 1000;
  var AGAIN_TIMES = 4;
  var SAVE_EVERY_MS = 5000;
  var SAVES_PER_LOOP = 10;
  /** As in the host: a `pb_online` row this old belongs to a world that has stopped. */
  var HELD_MS = 90000;
  /** The host's own limits for ignores and for friends. It cuts a saved list there when it loads it. */
  var HOST_MAX = 100;
  var FRIENDS_MAX = 200;
  /** In an hour, from the game. The second one as for any game's page: a block ends a friendship. */
  var BLOCKS = 30;
  var FRIENDS_BLOCKED = 5;
  var FULL = "Your ignore list is full.";
  /** In the host's own words. */
  var FRIENDS_FULL = "Your friends list is full.";
  var PLAZA = "Unblock players in the plaza, under Friends.";
  var FRIENDS_PLAZA = "Remove friends in the plaza.";
  /** People in one call of pb.friends_move. */
  var ASKS = 10;

  interface Ids {
    [userId: string]: boolean;
  }

  /** What the world knows about one player who has the switch, for as long as the host has their character. */
  interface Known {
    /** The host's own view. Another one means that the character was loaded again. */
    view: PbSimView;
    only: Ids;
    hub: Ids;
    friends: Ids;
    /** Was their row read? Until then the three above hold only what happened here. */
    read: boolean;
    /** Who stands under `friends` in the stored row. Nobody else of them may enter the list. */
    stored: Ids;
    /** Whom the player has made a friend in the game: old names, whatever the stored row says. */
    mine: Ids;
    /** Of their row, "*" when there is none. */
    version: string;
    unsaved: boolean;
    savedAt: number;
    /** Whom they have blocked, as last read. */
    own: PbSimNamed[];
    /** Their friends in the hub, the newest first, as last read. Null: never read. */
    pals: PbSimNamed[] | null;
    /** The ones among them who show nobody where they are. */
    quiet: Ids;
    /** Everybody with a block between them and this player, whoever set it. Null: not read. */
    apart: Ids | null;
    /** The last answer as it came. Most rounds bring the same one, and then nothing is worked out again. */
    raw: string;
    readAt: number;
    /** SocialCall.mark from before the read: every change of a block sets a new one. */
    mark: string;
    /** The world that their page shows for each friend. Null is "Offline". */
    worlds: { [userId: string]: number | null };
    /** Their page had a list from the host alone, and `worlds` does not know it. */
    late: boolean;
  }

  /** The part of the match state that a call here needs. */
  export interface Room extends SocialCall.Server {
    host: PbSimWorldHost;
    presences: { [userId: string]: nkruntime.Presence };
  }

  export interface World {
    /** After host.join(). */
    joined(room: Room, userIds: string[]): void;
    /** Their socket has closed. */
    left(room: Room, userId: string): void;
    /** The world closes: rows that still wait are written now. */
    closing(room: Room): void;
    /** Before each host.loop(). */
    loop(room: Room): void;
    /** Hands one message to the host with `give`. */
    message(room: Room, d: nkruntime.MatchDispatcher, sender: nkruntime.Presence, op: number, data: string, give: () => void): void;
    /** May this signal go to another world? */
    mayGo(data: string): boolean;
    /** A signal from another world, with the host's answer. */
    came(room: Room, data: string, answer: string): void;
    /** The characters of these players are stored with the lists that they have now. */
    saved(room: Room, userIds: string[]): void;
    /** What the host sends after a loop, as it may go out. */
    out(room: Room, messages: PbSimOutbound[]): PbSimOutbound[];
  }

  function parse(data: string): { [key: string]: unknown } | null {
    try {
      var body = JSON.parse(data) as { [key: string]: unknown } | null;
      return body && typeof body === "object" ? body : null;
    } catch (_e) {
      return null;
    }
  }

  function find(list: PbSimNamed[], id: string): PbSimNamed | null {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  function without(list: PbSimNamed[], others: PbSimNamed[]): PbSimNamed[] {
    var ids = idsOf(others);
    return list.filter(function (one) { return !ids[one.id]; });
  }

  function idsOf(list: PbSimNamed[]): Ids {
    var out: Ids = {};
    for (var i = 0; i < list.length; i++) out[list[i].id] = true;
    return out;
  }

  function same(a: PbSimNamed[], b: PbSimNamed[]): boolean {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i].id !== b[i].id || a[i].name !== b[i].name) return false;
    return true;
  }

  function keyOf(of: { collection: string; key: string }, userId: string): { collection: string; key: string; userId: string } {
    return { collection: of.collection, key: of.key, userId: userId };
  }

  /** The three parts of a row. */
  function rowIn(value: unknown): { only: Ids; hub: Ids; friends: Ids } {
    var row = (value || {}) as { only?: unknown; hub?: unknown; friends?: unknown };
    var part = function (list: unknown): Ids {
      var out: Ids = {};
      for (var i = 0; isList(list) && i < list.length; i++) if (SocialCall.isId(list[i])) out[String(list[i])] = true;
      return out;
    };
    return { only: part(row.only), hub: part(row.hub), friends: part(row.friends) };
  }

  /** Answers the new version. Throws when the row is no longer the one of `version`. */
  function writeRow(nk: nkruntime.Nakama, userId: string, row: { only: Ids; hub: Ids; friends: Ids }, version: string): string {
    var value: { [part: string]: string[] } = { only: Object.keys(row.only), hub: Object.keys(row.hub) };
    var friends = Object.keys(row.friends);
    if (friends.length) value.friends = friends;
    return nk.storageWrite([{ collection: MARKER.collection, key: MARKER.key, userId: userId, value: value, version: version, permissionRead: 0, permissionWrite: 0 }])[0].version;
  }

  function isList(value: unknown): value is unknown[] {
    return Object.prototype.toString.call(value) === "[object Array]";
  }

  /**
   * The people on a list of a saved character, as many as the host loads. Only what has an id: a list from an old save may
   * hold anything.
   */
  function savedList(character: unknown, which: "friends" | "ignores", max: number): PbSimNamed[] {
    var save = (character as { save?: { player?: { social?: { [list: string]: unknown } } } | null }).save;
    var list = save && save.player && save.player.social && save.player.social[which];
    var out: PbSimNamed[] = [];
    for (var i = 0; isList(list) && i < Math.min(list.length, max); i++) {
      var one = list[i] as { id?: unknown; name?: unknown } | null;
      if (one && SocialCall.isId(one.id) && !find(out, one.id.toLowerCase())) out.push({ id: one.id.toLowerCase(), name: shownName(one.name) });
    }
    return out;
  }

  function shownName(name: unknown): string {
    return HubMatch.cleanName(typeof name === "string" ? name : "") || "player";
  }

  // ---------------------------------------------------------------- the copy

  /**
   * The ignores of a saved character become blocks in the hub, each of them once. pb.worlds calls it, which every page
   * asks before it joins, so it runs outside the worlds. Hub friends, people whom the player has asked, and members of
   * the same party stay ignored in the game only, because a block would end that. The row comes last: a copy that stops
   * earlier is made again, and one that is done never undoes an unblock. Never throws.
   */
  export function copy(at: SocialCall.Server, userId: string): void {
    var nk = at.nk;
    var me = userId.toLowerCase();
    try {
      if (!SocialCall.isId(me) || !SocialCall.on(nk, "social_friends", me, at.logger)) return;
      var rows = nk.storageRead([keyOf(MARKER, me), keyOf(PbWorld.CHARACTER, me), keyOf(PbWorld.ONLINE, me)]);
      var row = rowIn(null);
      var version = "*";
      var ignores: string[] = [];
      for (var r = 0; r < rows.length; r++) {
        if (rows[r].collection === PbWorld.ONLINE.collection) {
          // A world has the character, and its list is newer than the saved one. The next visit copies.
          if (Date.now() - Number((rows[r].value as { at?: unknown }).at) <= HELD_MS) return;
        } else if (rows[r].collection === MARKER.collection) {
          row = rowIn(rows[r].value);
          version = rows[r].version;
        } else {
          ignores = savedList(rows[r].value, "ignores", HOST_MAX).map(function (one) { return one.id; });
        }
      }
      var fresh = ignores.filter(function (id) { return !row.only[id] && !row.hub[id]; });
      if (!fresh.length) return;
      var found = nk.sqlQuery(
        "SELECT u.id::text AS id, (EXISTS (SELECT 1 FROM user_edge e WHERE e.source_id = $1::uuid AND e.destination_id = u.id AND e.state IN (0, 1))"
          + " OR EXISTS (SELECT 1 FROM game.party_member a JOIN game.party_member b USING (party_id) WHERE a.user_id = $1::uuid AND b.user_id = u.id))::text AS stays"
          + " FROM users u WHERE u.id = ANY ($2::uuid[]) AND u.id <> $1::uuid",
        [me, SocialCall.uuids(fresh)],
      ) || [];
      var stays: Ids = {};
      for (var f = 0; f < found.length; f++) stays[String(found[f].id)] = HubIdentity.isTrue(found[f].stays);
      var block = fresh.filter(function (id) { return stays[id] === false; });
      var full = block.length ? HubFriends.blockFor(at, me, block) : [];
      var only: Ids = {};
      var hub: Ids = {};
      for (var i = 0; i < ignores.length; i++) {
        // Accounts that are gone, and the player: there is no block, so they leave the list.
        var here = row.only[ignores[i]] || (!row.hub[ignores[i]] && (stays[ignores[i]] || full.indexOf(ignores[i]) >= 0));
        (here ? only : hub)[ignores[i]] = true;
      }
      writeRow(nk, me, { only: only, hub: hub, friends: row.friends }, version);
    } catch (e) {
      at.logger.warn("[pb_social] ignores of " + me + " not copied " + String(e));
    }
  }

  // ---------------------------------------------------------------- the old names

  /** The player's friends in the game without the hub's, as their character was last saved. */
  function oldNames(nk: nkruntime.Nakama, me: string): PbSimNamed[] {
    // In one read: whoever came from the hub is in the row before they are in the character.
    var rows = nk.storageRead([keyOf(MARKER, me), keyOf(PbWorld.CHARACTER, me)]);
    var hubs: Ids = {};
    var list: PbSimNamed[] = [];
    for (var r = 0; r < rows.length; r++) {
      if (rows[r].collection === MARKER.collection) hubs = rowIn(rows[r].value).friends;
      else list = savedList(rows[r].value, "friends", FRIENDS_MAX);
    }
    return list.filter(function (one) { return !hubs[one.id]; });
  }

  /**
   * pb.friends_move, for the pages of this game (docs/contracts/social-travel.md §10.1). {} answers the player's old names
   * and what a request to each of them would do. { ask: [ids] } sends a request to those of them whom the player has chosen.
   */
  export var move = SocialCall.serve({ rpc: "pb.friends_move", flag: "social_friends", scope: "game", limit: 20 }, function (call) {
    var nk = call.nk;
    var me = call.who.userId;
    var ask = call.body.ask;
    if (call.who.game !== PbWorld.GAME_ID) throw SocialCall.refuse("wrong_scope");
    if (ask !== undefined && !(isList(ask) && ask.length > 0 && ask.length <= ASKS && ask.every(SocialCall.isId))) throw SocialCall.refuse("bad_json");
    SocialCall.signedIn(call);
    var old = oldNames(nk, me);
    if (ask === undefined) {
      var states = HubFriends.movable(nk, me, old.map(function (one) { return one.id; }));
      var names = old.map(function (one) {
        var row: SocialCall.Json = { userId: one.id, name: one.name, state: states[one.id].state };
        if (states[one.id].retryAt) row.retryAt = states[one.id].retryAt;
        return row;
      });
      return { names: names, left: HubFriends.movesLeft(nk, me) };
    }
    var ids = (ask as string[]).map(function (id) { return id.toLowerCase(); });
    var asked: SocialCall.Json[] = [];
    for (var i = 0; i < ids.length; i++) {
      if (ids.indexOf(ids[i]) < i) continue;
      var answer: SocialCall.Json = { userId: ids[i] };
      try {
        if (ids[i] !== me && !find(old, ids[i])) throw SocialCall.refuse("not_found");
        answer.state = HubFriends.askMoved(nk, call.logger, me, ids[i]) === 0 ? "friends" : "waits";
      } catch (e) {
        var no = SocialCall.refused(e);
        if (!no) throw e;
        answer.error = no.error;
        if (no.retryAt) answer.retryAt = no.retryAt;
      }
      asked.push(answer);
    }
    return { asked: asked, left: HubFriends.movesLeft(nk, me) };
  });

  // ---------------------------------------------------------------- in a world

  /**
   * One row per player: their own blocks, the newest first, everybody who has blocked them, and their friends, in the
   * order of friends.list.
   */
  var BLOCKS_SQL =
    "SELECT p.id::text AS id,"
    + " (SELECT json_agg(json_build_object('id', e.destination_id, 'name', u.username) ORDER BY e.position DESC, e.destination_id)::text"
    + " FROM user_edge e JOIN users u ON u.id = e.destination_id WHERE e.source_id = p.id AND e.state = 3) AS own,"
    + " (SELECT json_agg(e.source_id)::text FROM user_edge e WHERE e.destination_id = p.id AND e.state = 3) AS others,"
    + " (SELECT json_agg(json_build_object('id', e.destination_id, 'name', u.username, 'quiet', COALESCE(s.presence = 'nobody', false))"
    + " ORDER BY e.update_time DESC, e.destination_id)::text FROM user_edge e JOIN users u ON u.id = e.destination_id"
    + " LEFT JOIN game.social_prefs s ON s.user_id = e.destination_id WHERE e.source_id = p.id AND e.state = 0) AS friends"
    + " FROM unnest($1::uuid[]) AS p(id)";

  /**
   * What one world keeps. It lives in this closure and not in the match state: Nakama copies the state into Go after
   * every callback, and functions stay what they are.
   */
  export function open(worldNo: number): World {
    var known: { [userId: string]: Known } = {};
    var loops = 0;
    /** After a read that failed, no single player makes the world try again before this. */
    var quietUntil = 0;
    /** The same after a block that failed. */
    var blocksFrom = 0;
    /** After a row that was not written, none is before this. */
    var savesFrom = 0;
    /** Senders of the messages from other worlds that wait in the host, by receiver, in their order. */
    var far: { [userId: string]: { id: string; name: string; world: number }[] } = {};
    var OP: { [k: string]: number } | null = null;

    function ops(): { [k: string]: number } {
      return OP || (OP = PbSim.constants().OP);
    }

    function warn(at: SocialCall.Server, what: string, e: unknown): void {
      at.logger.warn("[pb_social " + String(worldNo) + "] " + what + " " + String(e));
    }

    function viewOf(room: Room, userId: string): PbSimView | null {
      return (room.host.viewOf && room.host.viewOf(userId)) || null;
    }

    /** When the next try may come, after one that started at `from` and failed. */
    function pause(from: number, least: number): number {
      var now = Date.now();
      return now + Math.min(KNOWN_MS, Math.max(least, AGAIN_TIMES * (now - from)));
    }

    /** Who of these has the switch. While it cannot be read, everybody keeps what they had. */
    function switched(room: Room, userIds: string[]): string[] {
      var on: string[] = [];
      var unread = false;
      for (var i = 0; i < userIds.length; i++) {
        var yes = !!known[userIds[i]];
        try {
          if (!unread) yes = SocialCall.on(room.nk, "social_friends", userIds[i], room.logger);
        } catch (_e) {
          unread = true;
        }
        if (yes) on.push(userIds[i]);
        else if (known[userIds[i]]) {
          saveNow(room, userIds[i]);
          delete known[userIds[i]];
        }
      }
      return on;
    }

    /** The lists in the character. Null: it has left the world, and a view shows no player then. */
    function listsOf(k: Known): PbSimView["player"]["social"] | null {
      var player = k.view.player as PbSimView["player"] | undefined;
      return player ? player.social : null;
    }

    /** Forgets who is no longer on the list, so that a later ignore of them counts as a new one. */
    function tidy(k: Known): void {
      var lists = listsOf(k);
      if (!lists) return;
      var there = idsOf(lists.ignores);
      [k.only, k.hub].forEach(function (part) {
        for (var id in part) {
          if (there[id]) continue;
          delete part[id];
          k.unsaved = true;
        }
      });
    }

    /** What happened here since comes before what the row says. */
    function readRows(room: Room, userIds: string[]): void {
      var missing = userIds.filter(function (id) { return !known[id].read; });
      if (!missing.length) return;
      try {
        var rows = room.nk.storageRead(missing.map(function (id) { return keyOf(MARKER, id); }));
        var found: { [userId: string]: nkruntime.StorageObject } = {};
        for (var r = 0; r < rows.length; r++) found[rows[r].userId] = rows[r];
        for (var i = 0; i < missing.length; i++) {
          var k = known[missing[i]];
          var was = found[missing[i]];
          var row = rowIn(was && was.value);
          for (var o in row.only) if (!k.hub[o]) k.only[o] = true;
          for (var h in row.hub) if (!k.only[h]) k.hub[h] = true;
          for (var f in row.friends) {
            if (k.mine[f]) k.unsaved = true;
            else k.friends[f] = true;
          }
          k.stored = row.friends;
          k.version = was ? was.version : "*";
          k.read = true;
          k.raw = "";
          tidy(k);
        }
      } catch (e) {
        warn(room, "rows not read", e);
      }
    }

    function save(room: Room, userId: string): void {
      var k = known[userId];
      var from = Date.now();
      var here = viewOf(room, userId) === k.view;
      if (!k.read && here) readRows(room, [userId]);
      k.savedAt = from;
      if (!k.read) {
        if (!here) k.unsaved = false;
        return;
      }
      try {
        k.version = writeRow(room.nk, userId, k, k.version);
        k.unsaved = false;
        k.stored = {};
        for (var id in k.friends) k.stored[id] = true;
        if (here) fillFriends(k);
      } catch (e) {
        if (PbWorld.isNoUserError(e)) {
          // The account is deleted, and its row with it. This write has no other player's row, so nobody else waits.
          k.unsaved = false;
          return;
        }
        warn(room, "row of " + userId + " not saved", e);
        // It may have been. So nobody else enters the list before a write that is known.
        var lists = listsOf(k);
        k.stored = lists ? idsOf(lists.friends) : {};
        if (!PbWorld.isVersionError(e)) savesFrom = pause(from, SAVE_EVERY_MS);
        // Somebody else has written it. If that is the world where the player is now, its row is the newer one.
        else if (here) k.read = false;
        else k.unsaved = false;
      }
    }

    function saveNow(room: Room, userId: string): void {
      tidy(known[userId]);
      if (known[userId].unsaved) save(room, userId);
    }

    /** Reads the blocks and friends of these players, in one query for all of them, and brings their lists up to date. */
    function pull(room: Room, userIds: string[], joining?: boolean): void {
      if (!room.host.viewOf) return;
      var on = switched(room, userIds).filter(function (id) {
        var view = viewOf(room, id);
        if (view && !known[id]) {
          known[id] = {
            view: view, only: {}, hub: {}, friends: {}, read: false, stored: {}, mine: {}, version: "", unsaved: false, savedAt: 0,
            own: [], pals: null, quiet: {}, apart: null, raw: "", readAt: 0, mark: "", worlds: {}, late: !joining,
          };
        }
        return !!view;
      });
      if (!on.length) return;
      readRows(room, on);
      var marks: { [userId: string]: string } = {};
      var now = Date.now();
      try {
        for (var m = 0; m < on.length; m++) marks[on[m]] = SocialCall.mark(room.nk, "counts", on[m]);
        var rows = room.nk.sqlQuery(BLOCKS_SQL, [SocialCall.uuids(on)]) || [];
        if (rows.length !== on.length) throw new Error("empty_result");
        for (var r = 0; r < rows.length; r++) {
          var id = String(rows[r].id);
          var k = known[id];
          var raw = String(rows[r].own || "[]") + String(rows[r].others || "[]") + String(rows[r].friends || "[]");
          if (!k.apart || k.raw !== raw) {
            var shown = function (one: PbSimNamed): PbSimNamed { return { id: one.id, name: shownName(one.name) }; };
            k.own = (JSON.parse(String(rows[r].own || "[]")) as PbSimNamed[]).map(shown);
            var pals = JSON.parse(String(rows[r].friends || "[]")) as (PbSimNamed & { quiet: boolean })[];
            var others = JSON.parse(String(rows[r].others || "[]")) as string[];
            k.pals = pals.map(shown);
            k.quiet = idsOf(pals.filter(function (one) { return one.quiet; }));
            k.apart = idsOf(k.own);
            for (var o = 0; o < others.length; o++) k.apart[others[o]] = true;
            fill(k);
            fillFriends(k);
            k.raw = raw;
          }
          k.readAt = now;
          k.mark = marks[id];
        }
        quietUntil = 0;
      } catch (e) {
        // The lists stay as they are. Until a read succeeds, no private message and no trade gets through.
        warn(room, "blocks not read", e);
        for (var f = 0; f < on.length; f++) known[on[f]].apart = null;
        quietUntil = pause(now, AGAIN_MS);
      }
    }

    /** Writes the player's list of ignores: who is on it without the hub, and the hub's blocks. */
    function fill(k: Known): void {
      var social = k.view.player.social;
      var own = idsOf(k.own);
      // First who is not the hub's, because of HOST_MAX.
      var list = social.ignores.filter(function (one) { return !own[one.id] && !k.hub[one.id]; }).concat(k.own);
      for (var id in own) decide(k, id, k.hub);
      if (!same(list, social.ignores)) social.ignores = list;
    }

    /**
     * Writes the player's list of friends: the old names, and the hub's friends who are not among them, as many as the host
     * keeps. Whoever is ignored here stays off it. A new one waits until the stored row names them: an end of the world in
     * between would leave an old name that never goes.
     */
    function fillFriends(k: Known): void {
      if (!k.read || !k.pals) return;
      var social = k.view.player.social;
      var list = social.friends.filter(function (one) { return !k.friends[one.id]; });
      var there = idsOf(list);
      var ignored = idsOf(social.ignores);
      var room = FRIENDS_MAX - list.length;
      for (var i = 0; i < k.pals.length && room > 0; i++) {
        var pal = k.pals[i];
        if (there[pal.id] || ignored[pal.id]) continue;
        room -= 1;
        if (!k.friends[pal.id]) {
          k.friends[pal.id] = true;
          k.unsaved = true;
        }
        if (k.stored[pal.id]) list.push(pal);
      }
      if (!same(list, social.friends)) social.friends = list;
    }

    /** Puts somebody into one of the two parts of the row, and out of the other. */
    function decide(k: Known, id: string, part: Ids): void {
      if (part[id]) return;
      delete k.only[id];
      delete k.hub[id];
      part[id] = true;
      k.unsaved = true;
    }

    /**
     * What is known about the player now. Reads again after any change of their blocks. Null: the world has nothing to do
     * with their blocks, or no longer. Their switch may have gone off.
     */
    function fresh(room: Room, userId: string, withRow?: boolean): Known | null {
      var k = known[userId];
      if (!k) return null;
      var now = Date.now();
      var good = !!k.apart && now - k.readAt < KNOWN_MS && SocialCall.mark(room.nk, "counts", userId) === k.mark;
      if (good && (k.read || !withRow)) return k;
      if (now >= quietUntil) pull(room, [userId]);
      else if (!good) k.apart = null;
      return known[userId] || null;
    }

    function tell(d: nkruntime.MatchDispatcher, to: nkruntime.Presence, text: string): void {
      d.broadcastMessage(ops().CHAT_OUT, JSON.stringify({ ch: "system", text: text }), [to], null, true);
    }

    /** Is this message for one person? Public chat stays one way, as in the plaza: the host sees to it with the list. */
    function forOne(op: number, data: string): boolean {
      if (op !== ops().CHAT && op !== ops().TRADE) return false;
      var body = parse(data);
      if (!body) return false;
      if (op === ops().TRADE) return body.op === "request";
      return body.ch === "pm" || body.ch === "reply" || (body.ch === "quick" && !!body.pm);
    }

    /**
     * For this one message, everybody with a block between them and the sender ignores the sender. So the host answers in
     * its own words for somebody who is busy or offline, whoever of the two set the block. While the blocks cannot be
     * read, that is everybody.
     */
    function asIgnored(room: Room, sender: string, give: () => void): void {
      var k = fresh(room, sender);
      if (!k) return give();
      var between = k.apart;
      var put: { social: PbSimView["player"]["social"]; ignores: PbSimNamed[] }[] = [];
      try {
        for (var id in between || room.presences) {
          var view = id === sender ? null : viewOf(room, id);
          if (!view || find(view.player.social.ignores, sender)) continue;
          put.push({ social: view.player.social, ignores: view.player.social.ignores });
          view.player.social.ignores = view.player.social.ignores.concat([{ id: sender, name: "" }]);
        }
        give();
      } finally {
        for (var i = 0; i < put.length; i++) put[i].social.ignores = put[i].ignores;
      }
    }

    /** Blocks one person in the hub for an ignore in the game. Null: there is no block. */
    function blockInHub(room: Room, me: string, other: string): { friend: boolean } | null {
      var from = Date.now();
      if (from < quietUntil || from < blocksFrom) return null;
      var allow = function (what: string, limit: number): boolean {
        return HubRealtimeRpc.allow(room.nk, "soc:r:" + what + ":" + me, limit, SocialCall.HOUR_MS, from);
      };
      var friend = false;
      try {
        friend = HubFriends.friendIds(room.nk, me).indexOf(other) >= 0;
        if (friend && !allow("pb.ignore.friend", FRIENDS_BLOCKED)) return null;
        return allow("pb.ignore", BLOCKS) && !HubFriends.blockFor(room, me, [other]).length ? { friend: friend } : null;
      } catch (e) {
        warn(room, "block by " + me + " failed", e);
        blocksFrom = pause(from, AGAIN_MS);
        // It may have failed after the block was there.
        pull(room, [me]);
        return known[me] && known[me].apart && find(known[me].own, other) ? { friend: friend } : null;
      }
    }

    /** The host changes its lists, and what it did is compared with the hub. */
    function lists(room: Room, d: nkruntime.MatchDispatcher, sender: nkruntime.Presence, data: string, give: () => void): void {
      var me = sender.userId;
      var body = parse(data);
      // The switch first: what follows can end a friendship.
      var k = body && body.op !== "filters" && switched(room, [me]).length ? fresh(room, me, true) : null;
      if (!body || !k) return give();
      var social = k.view.player.social;
      var ignores = social.ignores;
      var friends = social.friends;
      // The host changes a list in place, so it gets copies. It takes nobody new when it counts a hundred, and blocks of
      // the hub can be more.
      var shown = body.op === "addIgnore" ? HOST_MAX - 1 : ignores.length;
      var rest = ignores.slice(shown);
      social.ignores = ignores.slice(0, shown);
      // Only the old names count towards its two hundred friends. And it takes away the first of a name, so those whom only
      // the plaza can remove come last: also an old name who is a friend in the hub now.
      var adding = body.op === "addFriend";
      var removing = body.op === "delFriend";
      var fromHub = k.friends;
      var pals = idsOf(removing && k.pals || []);
      var hubs = friends.filter(function (one) { return fromHub[one.id] || pals[one.id]; });
      var old = without(friends, hubs);
      social.friends = adding ? old.slice() : removing ? old.concat(hubs) : friends.slice();
      var met: PbSimNamed | undefined;
      try {
        give();
        if (adding) met = social.friends[old.length];
      } finally {
        social.ignores = social.ignores.concat(rest);
        if (adding) social.friends = social.friends.concat(without(hubs, social.friends)).slice(0, FRIENDS_MAX);
      }
      var undo = function (text: string): void {
        social.ignores = ignores;
        social.friends = friends;
        tell(d, sender, text);
      };
      // A friend in the hub is no old name, whether they are on the list, wait for the next row or have no place on it.
      if (met && (find(hubs, met.id) || find(k.pals || [], met.id))) {
        if (!find(ignores, met.id)) return undo(k.read && !fromHub[met.id] ? FRIENDS_FULL : met.name + " is already on your list.");
        // They were ignored in this game only. That ends, and fillFriends() brings them back as the hub's: at once, when
        // the row is written before the host sends the list.
        social.friends = friends;
        met = undefined;
        k.savedAt = 0;
      }
      if (removing) {
        var left = without(friends, social.friends)[0];
        if (left && find(hubs, left.id)) return undo(FRIENDS_PLAZA);
        social.friends = left ? without(friends, [left]) : friends;
        if (left) delete k.mine[left.id];
      }
      var gone = without(ignores, social.ignores)[0];
      if (gone && k.hub[gone.id]) return undo(PLAZA);
      if (gone && k.only[gone.id]) {
        delete k.only[gone.id];
        k.unsaved = true;
      }
      if (met) {
        k.mine[met.id] = true;
        if (k.friends[met.id]) {
          // The hub's until a moment ago. The row has to say so before the character is saved with them.
          delete k.friends[met.id];
          k.unsaved = true;
          k.savedAt = 0;
        }
      }
      if (social.ignores.length <= ignores.length) return fillFriends(k);
      var added = social.ignores[Math.min(shown, ignores.length)];
      if (find(ignores, added.id)) return undo(added.name + " is already on your list.");
      var block = blockInHub(room, me, added.id);
      if (block) {
        decide(k, added.id, k.hub);
        if (!find(k.own, added.id)) pull(room, [me]);
        if (block.friend) tell(d, sender, added.name + " is now blocked in every game, and no longer your friend.");
        return;
      }
      ignores = without(social.ignores, [added]);
      var here = without(ignores, k.own);
      if (here.length >= HOST_MAX) return undo(FULL);
      social.ignores = here.concat([added], without(ignores, here));
      decide(k, added.id, k.only);
      fillFriends(k);
      tell(d, sender, added.name + " could not be blocked in the hub. They are ignored in this game only.");
    }

    /** The text of the host's line about a friend who comes or goes. */
    function logged(name: string, how: "in" | "out"): string {
      return name + " has logged " + how + ".";
    }

    /**
     * The list of friends, where everybody with a block between them is offline, and a friend in the hub who hides where
     * they are, and before it the lines about who has come and gone since the last one. They follow from what the page
     * shows, so an end or a start of a block reads as any other. While the blocks cannot be read, everybody is offline
     * without a word, and `worlds` stays for later. Whoever has left the list since the host made it is not sent.
     */
    function friendsOut(room: Room, userId: string, m: PbSimOutbound, lines: PbSimOutbound[]): PbSimOutbound[] {
      // The list as the host has just sent it. fresh() can write a new one, without a friend from a moment ago.
      var friends = known[userId].view.player.social.friends;
      var k = fresh(room, userId);
      if (!k) return lines.concat([m]);
      var there = idsOf(k.view.player.social.friends);
      var body = JSON.parse(m.data) as { friends: { name: string; world: number | null }[] };
      // Friends stand in the host's order.
      var equal = friends.length === body.friends.length;
      for (var e = 0; equal && e < friends.length; e++) equal = friends[e].name === body.friends[e].name;
      var between = equal ? k.apart : null;
      var texts = lines.map(function (line) { return String((parse(line.data) || {}).text); });
      var out: PbSimOutbound[] = [];
      var worlds: { [userId: string]: number | null } = {};
      var changed = false;
      var stay: { name: string; world: number | null }[] = [];
      for (var i = 0; i < body.friends.length; i++) {
        var one = body.friends[i];
        if (equal && !there[friends[i].id]) {
          changed = true;
          continue;
        }
        stay.push(one);
        var world = between && !between[friends[i].id] && !k.quiet[friends[i].id] ? one.world : null;
        if (between) {
          var was = k.worlds[friends[i].id];
          if (was === undefined && k.late) was = texts.indexOf(logged(one.name, "in")) >= 0 ? null : texts.indexOf(logged(one.name, "out")) >= 0 ? 0 : one.world;
          if (was !== undefined && (was === null) !== (world === null)) {
            out.push({ op: ops().CHAT_OUT, data: JSON.stringify({ ch: "system", text: logged(one.name, was === null ? "in" : "out") }), to: m.to });
          }
          worlds[friends[i].id] = world;
        }
        if (one.world !== world) changed = true;
        one.world = world;
      }
      if (between) {
        k.worlds = worlds;
        k.late = false;
      }
      body.friends = stay;
      return out.concat([changed ? { op: m.op, data: JSON.stringify(body), to: m.to } : m]);
    }

    /** The account behind a nameplate. Nameplates are unique in a world. */
    function idOf(room: Room, name: string): string | undefined {
      for (var id in room.presences) {
        var view = viewOf(room, id);
        if (view && view.player.displayName === name) return id;
      }
      return undefined;
    }

    /**
     * Who sent this line from the host. A line from another world names its world, unless that has the same number as this
     * one. While such a message waits, nobody can tell a sender without a world, and the line goes out without an id.
     */
    function senderOf(room: Room, to: string, body: { [key: string]: unknown }): string | undefined {
      var list = far[to] || [];
      if (body.world === undefined) {
        return list.some(function (one) { return one.world === worldNo && one.name === body.from; }) ? undefined : idOf(room, String(body.from));
      }
      for (var i = 0; i < list.length; i++) if (list[i].world === body.world && list[i].name === body.from) return list.splice(i, 1)[0].id;
      return undefined;
    }

    /** One message of the host as it goes out. `lines` keeps the host's lines about friends until their list comes. */
    function one(room: Room, m: PbSimOutbound, lines: { [userId: string]: PbSimOutbound[] }): PbSimOutbound[] {
      var chat = m.op === ops().CHAT_OUT;
      if ((!chat && m.op !== ops().SOCIAL_OUT) || !m.to || m.to.length !== 1 || !known[m.to[0]]) return [m];
      var to = m.to[0];
      if (!chat) {
        var before = lines[to] || [];
        delete lines[to];
        return friendsOut(room, to, m, before);
      }
      var pm = m.data.indexOf('"pm_in"') >= 0;
      if (!pm && m.data.indexOf(" has logged ") < 0) return [m];
      var body = parse(m.data);
      if (body && body.ch === "pm_in") {
        var id = senderOf(room, to, body);
        if (id) body.id = id;
        return [{ op: m.op, data: JSON.stringify(body), to: m.to }];
      }
      if (!body || body.ch !== "system" || !/ has logged (in|out)\.$/.test(String(body.text))) return [m];
      (lines[to] = lines[to] || []).push(m);
      return [];
    }

    /** An exception that leaves a match callback ends the match, and nobody in it is saved. */
    function safely(at: SocialCall.Server, run: () => void): void {
      try {
        run();
      } catch (e) {
        warn(at, "failed", e);
      }
    }

    return {
      joined: function (room, userIds) {
        safely(room, function () {
          for (var i = 0; i < userIds.length; i++) {
            if (!known[userIds[i]] || known[userIds[i]].view === viewOf(room, userIds[i])) continue;
            saveNow(room, userIds[i]);
            delete known[userIds[i]];
          }
          pull(room, userIds, true);
        });
      },
      left: function (room, userId) {
        // The host keeps the character a little longer, and so does this file.
        safely(room, function () { if (known[userId]) saveNow(room, userId); });
      },
      closing: function (room) {
        safely(room, function () { for (var id in known) saveNow(room, id); });
      },
      loop: function (room) {
        loops += 1;
        safely(room, function () {
          if (loops % PULL_LOOPS === 0) {
            for (var gone in known) if (!known[gone].unsaved && viewOf(room, gone) !== known[gone].view) delete known[gone];
            pull(room, Object.keys(room.presences));
          }
          var saves = 0;
          for (var id in known) {
            var now = Date.now();
            if (now < savesFrom || saves >= SAVES_PER_LOOP) return;
            if (!known[id].unsaved || now - known[id].savedAt < SAVE_EVERY_MS) continue;
            saves += 1;
            save(room, id);
          }
        });
      },
      message: function (room, d, sender, op, data, give) {
        var p = room.presences[sender.userId];
        if (!known[sender.userId] || !p || p.sessionId !== sender.sessionId) return give();
        if (op === ops().SOCIAL) return lists(room, d, sender, data, give);
        if (forOne(op, data)) return asIgnored(room, sender.userId, give);
        give();
      },
      mayGo: function (data) {
        var body = parse(data);
        if (!body || body.t !== "pm" || !known[String(body.from)]) return true;
        var between = known[String(body.from)].apart;
        return !!between && !between[String(body.to)];
      },
      came: function (room, data, answer) {
        var body = answer === "ok" ? parse(data) : null;
        if (!body) return;
        // The player goes to another world, which reads the row next.
        if (body.t === "kick" && known[String(body.uid)]) safely(room, function () { saveNow(room, String(body!.uid)); });
        if (body.t !== "pm") return;
        var to = String(body.to);
        (far[to] = far[to] || []).push({ id: String(body.from), name: String(body.fromName), world: Number(body.fromWorld) });
      },
      saved: function (room, userIds) {
        safely(room, function () {
          for (var i = 0; i < userIds.length; i++) {
            var k = known[userIds[i]];
            var lists = k && listsOf(k);
            if (!lists) continue;
            var there = idsOf(lists.friends);
            for (var id in k.friends) {
              if (there[id] || !k.stored[id]) continue;
              // No saved list has them any more, so nobody can take them for an old name. The game may make them one again.
              delete k.friends[id];
              k.unsaved = true;
            }
          }
        });
      },
      out: function (room, messages) {
        var list: PbSimOutbound[] = Object.keys(known).length ? [] : messages;
        var lines: { [userId: string]: PbSimOutbound[] } = {};
        for (var i = 0; list !== messages && i < messages.length; i++) {
          try {
            var go = one(room, messages[i], lines);
            for (var g = 0; g < go.length; g++) list.push(go[g]);
          } catch (e) {
            // Not sent: it may name somebody it should not.
            warn(room, "message op " + String(messages[i].op) + " held back", e);
          }
        }
        far = {};
        return list;
      },
    };
  }
}
