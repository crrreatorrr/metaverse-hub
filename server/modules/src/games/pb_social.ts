// Blocks of the hub in The People's Bitcoin's worlds (docs/games/pb-world.md, "Blocks of the hub").
//
// The game keeps lists of friends and ignores in its characters, and the pinned bundle works with them. This file keeps
// the ignores equal to the player's blocks in the hub, through host.viewOf, and looks at what goes in and out of the
// host. Only for players who have the switch `social_friends`: for everybody else the world is as it was.

namespace PbSocial {
  /**
   * One row per player: { only: [ids], hub: [ids] }. The list itself is in the character. The row says who decides about
   * the people on it. `only`: this game, they are ignored here and not blocked in the hub. `hub`: the hub, they leave the
   * list with their block. Somebody in neither was ignored by the game alone. They stay, and the next copy takes them.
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
  /** The host's own limit for ignores. It cuts a saved list there when it loads it. */
  var HOST_MAX = 100;
  /** In an hour, from the game. The second one as for any game's page: a block ends a friendship. */
  var BLOCKS = 30;
  var FRIENDS_BLOCKED = 5;
  var FULL = "Your ignore list is full.";
  var PLAZA = "Unblock players in the plaza, under Friends.";

  interface Ids {
    [userId: string]: boolean;
  }

  /** What the world knows about one player who has the switch, for as long as the host has their character. */
  interface Known {
    /** The host's own view. Another one means that the character was loaded again. */
    view: PbSimView;
    only: Ids;
    hub: Ids;
    /** Was their row read? Until then the two above hold only what happened here. */
    read: boolean;
    /** Of their row, "*" when there is none. */
    version: string;
    unsaved: boolean;
    savedAt: number;
    /** Whom they have blocked, as last read. */
    own: PbSimNamed[];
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

  /** The two parts of a row. */
  function rowIn(value: unknown): { only: Ids; hub: Ids } {
    var row = (value || {}) as { only?: unknown; hub?: unknown };
    var part = function (list: unknown): Ids {
      var out: Ids = {};
      for (var i = 0; isList(list) && i < list.length; i++) if (SocialCall.isId(list[i])) out[String(list[i])] = true;
      return out;
    };
    return { only: part(row.only), hub: part(row.hub) };
  }

  /** Answers the new version. Throws when the row is no longer the one of `version`. */
  function writeRow(nk: nkruntime.Nakama, userId: string, only: Ids, hub: Ids, version: string): string {
    var value = { only: Object.keys(only), hub: Object.keys(hub) };
    return nk.storageWrite([{ collection: MARKER.collection, key: MARKER.key, userId: userId, value: value, version: version, permissionRead: 0, permissionWrite: 0 }])[0].version;
  }

  function isList(value: unknown): value is unknown[] {
    return Object.prototype.toString.call(value) === "[object Array]";
  }

  /** The people on a saved list, as many as the host loads. Only what has an id: a list from an old save may hold anything. */
  function named(list: unknown): string[] {
    var out: string[] = [];
    for (var i = 0; isList(list) && i < Math.min(list.length, HOST_MAX); i++) {
      var one = list[i] as { id?: unknown } | null;
      if (one && SocialCall.isId(one.id) && out.indexOf(one.id.toLowerCase()) < 0) out.push(one.id.toLowerCase());
    }
    return out;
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
          var save = (rows[r].value as { save?: { player?: { social?: { ignores?: unknown } } } | null }).save;
          ignores = named(save && save.player && save.player.social && save.player.social.ignores);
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
      writeRow(nk, me, only, hub, version);
    } catch (e) {
      at.logger.warn("[pb_social] ignores of " + me + " not copied " + String(e));
    }
  }

  // ---------------------------------------------------------------- in a world

  /** One row per player: their own blocks, the newest first, and everybody who has blocked them. */
  var BLOCKS_SQL =
    "SELECT p.id::text AS id,"
    + " (SELECT json_agg(json_build_object('id', e.destination_id, 'name', u.username) ORDER BY e.position DESC, e.destination_id)::text"
    + " FROM user_edge e JOIN users u ON u.id = e.destination_id WHERE e.source_id = p.id AND e.state = 3) AS own,"
    + " (SELECT json_agg(e.source_id)::text FROM user_edge e WHERE e.destination_id = p.id AND e.state = 3) AS others"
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

    /** Forgets who is no longer on the list, so that a later ignore of them counts as a new one. */
    function tidy(k: Known): void {
      var there = idsOf(k.view.player.social.ignores);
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
        k.version = writeRow(room.nk, userId, k.only, k.hub, k.version);
        k.unsaved = false;
      } catch (e) {
        warn(room, "row of " + userId + " not saved", e);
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

    /** Reads the blocks of these players, in one query for all of them, and brings their lists up to date. */
    function pull(room: Room, userIds: string[], joining?: boolean): void {
      if (!room.host.viewOf) return;
      var on = switched(room, userIds).filter(function (id) {
        var view = viewOf(room, id);
        if (view && !known[id]) {
          known[id] = { view: view, only: {}, hub: {}, read: false, version: "", unsaved: false, savedAt: 0, own: [], apart: null, raw: "", readAt: 0, mark: "", worlds: {}, late: !joining };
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
          var raw = String(rows[r].own || "[]") + String(rows[r].others || "[]");
          if (!k.apart || k.raw !== raw) {
            k.own = (JSON.parse(String(rows[r].own || "[]")) as PbSimNamed[]).map(function (one) {
              return { id: one.id, name: HubMatch.cleanName(one.name) || "player" };
            });
            var others = JSON.parse(String(rows[r].others || "[]")) as string[];
            k.apart = idsOf(k.own);
            for (var o = 0; o < others.length; o++) k.apart[others[o]] = true;
            fill(k);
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
      social.friends = friends.slice();
      try {
        give();
      } finally {
        social.ignores = social.ignores.concat(rest);
      }
      var undo = function (text: string): void {
        social.ignores = ignores;
        social.friends = friends;
        tell(d, sender, text);
      };
      var gone = without(ignores, social.ignores)[0];
      if (gone && k.hub[gone.id]) return undo(PLAZA);
      if (gone && k.only[gone.id]) {
        delete k.only[gone.id];
        k.unsaved = true;
      }
      if (social.ignores.length <= ignores.length) return;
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
      tell(d, sender, added.name + " could not be blocked in the hub. They are ignored in this game only.");
    }

    /** The text of the host's line about a friend who comes or goes. */
    function logged(name: string, how: "in" | "out"): string {
      return name + " has logged " + how + ".";
    }

    /**
     * The list of friends, where everybody with a block between them is offline, and before it the lines about who has
     * come and gone since the last one. They follow from what the page shows, so an end or a start of a block reads as
     * any other. While the blocks cannot be read, everybody is offline without a word, and `worlds` stays for later.
     */
    function friendsOut(room: Room, userId: string, m: PbSimOutbound, lines: PbSimOutbound[]): PbSimOutbound[] {
      var k = fresh(room, userId);
      if (!k) return lines.concat([m]);
      var friends = k.view.player.social.friends;
      var body = JSON.parse(m.data) as { friends: { name: string; world: number | null }[] };
      // Friends stand in the host's order.
      var equal = friends.length === body.friends.length;
      for (var e = 0; equal && e < friends.length; e++) equal = friends[e].name === body.friends[e].name;
      var between = equal ? k.apart : null;
      var texts = lines.map(function (line) { return String((parse(line.data) || {}).text); });
      var out: PbSimOutbound[] = [];
      var changed = false;
      for (var i = 0; i < body.friends.length; i++) {
        var one = body.friends[i];
        var world = between && !between[friends[i].id] ? one.world : null;
        if (between) {
          var was = k.worlds[friends[i].id];
          if (was === undefined && k.late) was = texts.indexOf(logged(one.name, "in")) >= 0 ? null : texts.indexOf(logged(one.name, "out")) >= 0 ? 0 : one.world;
          if (was !== undefined && (was === null) !== (world === null)) {
            out.push({ op: ops().CHAT_OUT, data: JSON.stringify({ ch: "system", text: logged(one.name, was === null ? "in" : "out") }), to: m.to });
          }
          k.worlds[friends[i].id] = world;
        }
        if (one.world !== world) changed = true;
        one.world = world;
      }
      if (between) k.late = false;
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
