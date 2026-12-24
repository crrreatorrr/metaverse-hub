// Blocks of the hub in The People's Bitcoin's worlds (docs/games/pb-world.md, "Blocks of the hub").
//
// The game keeps lists of friends and ignores in its characters, and the pinned bundle works with them. This file keeps
// the ignores equal to the player's blocks in the hub, through host.viewOf, and looks at what goes in and out of the
// host. Only for players who have the switch `social_friends`: for everybody else the world is as it was.

namespace PbSocial {
  /**
   * One row per player, written after their ignores were copied into the hub. `only`: who is ignored in this game and
   * not blocked in the hub.
   */
  export var MARKER = { collection: "pb_social", key: "main" };
  /** 30 s. The host sends every list of friends in these same loops, so each goes out right after a read. */
  var PULL_LOOPS = 150;
  /** What was read counts this long, so one missed round is no gap. */
  var KNOWN_MS = 45000;
  /** After a read that failed. */
  var AGAIN_MS = 1000;
  var SAVE_EVERY_MS = 5000;
  /** The host's own limit for ignores. */
  var HOST_MAX = 100;
  /** In an hour, from the game. The second one as for any game's page: a block ends a friendship. */
  var BLOCKS = 30;
  var FRIENDS_BLOCKED = 5;
  var FULL = "Your ignore list is full.";
  var PLAZA = "Unblock players in the plaza, under Friends.";

  /** What the world knows about one player who has the switch. */
  interface Known {
    /** From their row. Null: it is not there, or was not read. */
    only: PbSimNamed[] | null;
    unsaved: boolean;
    savedAt: number;
    /** Whom they have blocked, as last read. */
    own: PbSimNamed[];
    /** Everybody with a block between them and this player, whoever set it. Null: not read. */
    apart: { [userId: string]: boolean } | null;
    /** The last answer as it came. Most rounds bring the same one, and then nothing is worked out again. */
    raw: string;
    readAt: number;
    /** SocialCall.mark from before the read: every change of a block sets a new one. */
    mark: string;
  }

  /** The part of the match state that a call here needs. */
  export interface Room extends SocialCall.Server {
    host: PbSimWorldHost;
    presences: { [userId: string]: nkruntime.Presence };
  }

  export interface World {
    /** After host.join(). */
    joined(room: Room, userIds: string[]): void;
    left(at: SocialCall.Server, userId: string): void;
    /** The world closes: rows that still wait are written now. */
    closing(at: SocialCall.Server): void;
    /** Before each host.loop(). */
    loop(room: Room): void;
    /** Hands one message to the host with `give`. */
    message(room: Room, d: nkruntime.MatchDispatcher, sender: nkruntime.Presence, op: number, data: string, give: () => void): void;
    /** May this signal go to another world? */
    mayGo(data: string): boolean;
    /** A signal from another world, with the host's answer. */
    came(data: string, answer: string): void;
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
    var ids: { [id: string]: boolean } = {};
    for (var o = 0; o < others.length; o++) ids[others[o].id] = true;
    return list.filter(function (one) { return !ids[one.id]; });
  }

  function same(a: PbSimNamed[], b: PbSimNamed[]): boolean {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i].id !== b[i].id || a[i].name !== b[i].name) return false;
    return true;
  }

  function markerOf(userId: string): { collection: string; key: string; userId: string } {
    return { collection: MARKER.collection, key: MARKER.key, userId: userId };
  }

  function writeMarker(nk: nkruntime.Nakama, userId: string, only: PbSimNamed[], version?: string): void {
    var row: nkruntime.StorageWrite = {
      collection: MARKER.collection, key: MARKER.key, userId: userId, value: { only: only }, permissionRead: 0, permissionWrite: 0,
    };
    if (version) row.version = version;
    nk.storageWrite([row]);
  }

  /** Entries of a saved list. Only what has an id: a list from an old save may hold anything. */
  function named(list: unknown): PbSimNamed[] {
    var out: PbSimNamed[] = [];
    if (Object.prototype.toString.call(list) !== "[object Array]") return out;
    for (var i = 0; i < (list as unknown[]).length; i++) {
      var one = (list as { id?: unknown; name?: unknown }[])[i];
      if (!one || !SocialCall.isId(one.id) || find(out, one.id.toLowerCase())) continue;
      out.push({ id: one.id.toLowerCase(), name: String(one.name || "") });
    }
    return out;
  }

  // ---------------------------------------------------------------- the copy

  /**
   * Once per player: the ignores of their saved character become blocks in the hub. pb.worlds calls it, which every page
   * asks before it joins, so it runs outside the worlds. Hub friends and members of the same party stay ignored in the
   * game only, because a block would end that. The marker comes last: a copy that stops earlier is made again, and one
   * that is done never undoes an unblock. Never throws.
   */
  export function copy(at: SocialCall.Server, userId: string): void {
    var nk = at.nk;
    var me = userId.toLowerCase();
    try {
      if (!SocialCall.isId(me) || !SocialCall.on(nk, "social_friends", me, at.logger)) return;
      if (nk.storageRead([markerOf(me)]).length) return;
      var rows = nk.storageRead([{ collection: PbWorld.CHARACTER.collection, key: PbWorld.CHARACTER.key, userId: me }]);
      var save = rows.length ? (rows[0].value as { save?: { player?: { social?: { ignores?: unknown } } } | null }).save : null;
      var ignores = named(save && save.player && save.player.social && save.player.social.ignores);
      var only: PbSimNamed[] = [];
      if (ignores.length) {
        var found = nk.sqlQuery(
          "SELECT u.id::text AS id, (EXISTS (SELECT 1 FROM user_edge e WHERE e.source_id = $1::uuid AND e.destination_id = u.id AND e.state = 0)"
            + " OR EXISTS (SELECT 1 FROM game.party_member a JOIN game.party_member b USING (party_id) WHERE a.user_id = $1::uuid AND b.user_id = u.id))::text AS stays"
            + " FROM users u WHERE u.id = ANY ($2::uuid[]) AND u.id <> $1::uuid",
          [me, SocialCall.uuids(ignores.map(function (one) { return one.id; }))],
        ) || [];
        var stays: { [id: string]: boolean } = {};
        for (var f = 0; f < found.length; f++) stays[String(found[f].id)] = HubIdentity.isTrue(found[f].stays);
        var block = ignores.filter(function (one) { return stays[one.id] === false; }).map(function (one) { return one.id; });
        var full = block.length ? HubFriends.blockFor(at, me, block) : [];
        only = ignores.filter(function (one) { return stays[one.id] === true || full.indexOf(one.id) >= 0; });
      }
      writeMarker(nk, me, only, "*");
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
    /** Senders of the messages from other worlds that wait in the host, by receiver, in their order. */
    var far: { [userId: string]: string[] } = {};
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
        else delete known[userIds[i]];
      }
      return on;
    }

    function readMarkers(room: Room, userIds: string[]): void {
      var missing = userIds.filter(function (id) { return !known[id].only; });
      if (!missing.length) return;
      try {
        var rows = room.nk.storageRead(missing.map(markerOf));
        for (var i = 0; i < rows.length; i++) known[rows[i].userId].only = named((rows[i].value as { only?: unknown }).only);
      } catch (e) {
        warn(room, "rows not read", e);
      }
    }

    function saveOnly(at: SocialCall.Server, userId: string): void {
      var k = known[userId];
      if (!k.only) return;
      k.unsaved = true;
      if (Date.now() - k.savedAt < SAVE_EVERY_MS) return;
      k.savedAt = Date.now();
      try {
        // Without a version: the world that holds the player is the only one that writes it after the copy.
        writeMarker(at.nk, userId, k.only);
        k.unsaved = false;
      } catch (e) {
        warn(at, "row of " + userId + " not saved", e);
      }
    }

    function saveNow(at: SocialCall.Server, userId: string): void {
      known[userId].savedAt = 0;
      if (known[userId].unsaved) saveOnly(at, userId);
    }

    /** Reads the blocks of these players, in one query for all of them, and brings their lists up to date. */
    function pull(room: Room, userIds: string[]): void {
      if (!room.host.viewOf) return;
      var on = switched(room, userIds);
      if (!on.length) return;
      for (var i = 0; i < on.length; i++) {
        if (!known[on[i]]) known[on[i]] = { only: null, unsaved: false, savedAt: 0, own: [], apart: null, raw: "", readAt: 0, mark: "" };
      }
      var had: { [userId: string]: PbSimNamed[] | null } = {};
      for (var h = 0; h < on.length; h++) had[on[h]] = known[on[h]].only;
      readMarkers(room, on);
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
          if (!k.apart || k.raw !== raw || k.only !== had[id]) {
            k.own = (JSON.parse(String(rows[r].own || "[]")) as PbSimNamed[]).map(function (one) {
              return { id: one.id, name: HubMatch.cleanName(one.name) || "player" };
            });
            var others = JSON.parse(String(rows[r].others || "[]")) as string[];
            k.apart = {};
            for (var o = 0; o < others.length; o++) k.apart[others[o]] = true;
            for (var b = 0; b < k.own.length; b++) k.apart[k.own[b].id] = true;
            fill(room, id);
            k.raw = raw;
          }
          k.readAt = now;
          k.mark = marks[id];
        }
      } catch (e) {
        // The lists stay as they are. Until a read succeeds, no private message and no trade gets through.
        warn(room, "blocks not read", e);
        for (var f = 0; f < on.length; f++) {
          known[on[f]].apart = null;
          known[on[f]].readAt = now;
        }
      }
    }

    /** Writes the player's list of ignores: with the marker it is the hub's blocks and who is ignored here only. */
    function fill(room: Room, userId: string): void {
      var view = viewOf(room, userId);
      if (!view) return;
      var k = known[userId];
      var social = view.player.social;
      var list: PbSimNamed[];
      if (k.only) {
        // Blocked in the hub since: from now on that counts, and so does the unblock there.
        var left = without(k.only, k.own);
        if (left.length !== k.only.length) {
          k.only = left;
          saveOnly(room, userId);
        }
        // First who is only here: the host cuts a saved list at a hundred when it loads it.
        list = left.concat(k.own);
      } else list = social.ignores.concat(without(k.own, social.ignores));
      if (!same(list, social.ignores)) social.ignores = list;
    }

    /** What is known about the player now. Reads again after any change of their blocks. */
    function fresh(room: Room, userId: string): Known {
      var k = known[userId];
      var age = Date.now() - k.readAt;
      var good = k.apart ? age < KNOWN_MS && SocialCall.mark(room.nk, "counts", userId) === k.mark : age < AGAIN_MS;
      if (!good) pull(room, [userId]);
      return known[userId] || k;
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
      var between = fresh(room, sender).apart;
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

    /** Blocks one person in the hub for an ignore in the game. False: the hub did not take it. */
    function blockInHub(at: SocialCall.Server, me: string, other: string): boolean {
      var allow = function (what: string, limit: number): boolean {
        return HubRealtimeRpc.allow(at.nk, "soc:r:" + what + ":" + me, limit, SocialCall.HOUR_MS, Date.now());
      };
      try {
        if (HubFriends.friendIds(at.nk, me).indexOf(other) >= 0 && !allow("pb.ignore.friend", FRIENDS_BLOCKED)) return false;
        return allow("pb.ignore", BLOCKS) && !HubFriends.blockFor(at, me, [other]).length;
      } catch (e) {
        warn(at, "block by " + me + " failed", e);
        return false;
      }
    }

    /** The host changes its lists, and what it did is compared with the hub. */
    function lists(room: Room, d: nkruntime.MatchDispatcher, sender: nkruntime.Presence, data: string, give: () => void): void {
      var me = sender.userId;
      var view = viewOf(room, me);
      var body = parse(data);
      if (!view || !body || body.op === "filters") return give();
      var social = view.player.social;
      var k = fresh(room, me);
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
      var gone = without(ignores, social.ignores)[0];
      if (gone && find(k.own, gone.id)) {
        social.ignores = ignores;
        social.friends = friends;
        return tell(d, sender, PLAZA);
      }
      if (gone && k.only) {
        k.only = without(k.only, [gone]);
        saveOnly(room, me);
      }
      if (social.ignores.length <= ignores.length) return;
      var added = social.ignores[Math.min(shown, ignores.length)];
      if (find(ignores, added.id)) {
        social.ignores = ignores;
        return tell(d, sender, added.name + " is already on your list.");
      }
      if (blockInHub(room, me, added.id)) return pull(room, [me]);
      var here = without(ignores, k.own);
      if (here.length >= HOST_MAX) {
        social.ignores = ignores;
        social.friends = friends;
        return tell(d, sender, FULL);
      }
      social.ignores = here.concat([added], without(ignores, here));
      if (k.only) {
        k.only = k.only.concat([added]);
        saveOnly(room, me);
      }
      tell(d, sender, added.name + " could not be blocked in the hub. They are ignored in this game only.");
    }

    /** The list of friends without the world of anybody with a block between them. Friends stand in the host's order. */
    function friendsOut(room: Room, userId: string, m: PbSimOutbound): PbSimOutbound {
      var between = fresh(room, userId).apart;
      var any = !between;
      for (var _id in between || {}) { any = true; break; }
      if (!any) return m;
      var view = viewOf(room, userId);
      var friends = view ? view.player.social.friends : [];
      var body = JSON.parse(m.data) as { friends: { name: string; world: number | null }[] };
      var equal = friends.length === body.friends.length;
      for (var e = 0; equal && e < friends.length; e++) equal = friends[e].name === body.friends[e].name;
      for (var i = 0; i < body.friends.length; i++) if (!between || !equal || between[friends[i].id]) body.friends[i].world = null;
      return { op: m.op, data: JSON.stringify(body), to: m.to };
    }

    /** "<name> has logged in." about somebody with a block between them, or about anybody while blocks cannot be read. */
    function hides(room: Room, userId: string, text: string): boolean {
      var said = /^(.*) has logged (?:in|out)\.$/.exec(text);
      if (!said) return false;
      var between = fresh(room, userId).apart;
      var view = viewOf(room, userId);
      if (!between || !view) return true;
      return view.player.social.friends.some(function (one) { return one.name === said![1] && !!between![one.id]; });
    }

    /** The account behind a nameplate. Nameplates are unique in a world. */
    function idOf(room: Room, name: string): string | undefined {
      for (var id in room.presences) {
        var view = viewOf(room, id);
        if (view && view.player.displayName === name) return id;
      }
      return undefined;
    }

    function one(room: Room, m: PbSimOutbound): PbSimOutbound | null {
      var chat = m.op === ops().CHAT_OUT;
      if ((!chat && m.op !== ops().SOCIAL_OUT) || !m.to || m.to.length !== 1) return m;
      var to = m.to[0];
      // Taken from the queue for everybody, so that it stays in step.
      var body = chat && m.data.indexOf('"pm_in"') >= 0 ? parse(m.data) : null;
      var pm = !!body && body.ch === "pm_in";
      var from = pm && body!.world !== undefined ? (far[to] || []).shift() : undefined;
      if (!known[to]) return m;
      if (!chat) return friendsOut(room, to, m);
      if (pm) {
        var id = body!.world === undefined ? idOf(room, String(body!.from)) : from;
        if (id) body!.id = id;
        return { op: m.op, data: JSON.stringify(body), to: m.to };
      }
      if (m.data.indexOf(" has logged ") < 0) return m;
      body = parse(m.data);
      return body && body.ch === "system" && hides(room, to, String(body.text)) ? null : m;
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
          // Their list may have been loaded again, so what is known about it does not count.
          for (var i = 0; i < userIds.length; i++) if (known[userIds[i]]) known[userIds[i]].raw = "";
          pull(room, userIds);
        });
      },
      left: function (at, userId) {
        if (!known[userId]) return;
        saveNow(at, userId);
        delete known[userId];
      },
      closing: function (at) {
        for (var id in known) saveNow(at, id);
      },
      loop: function (room) {
        loops += 1;
        safely(room, function () {
          if (loops % PULL_LOOPS === 0) pull(room, Object.keys(room.presences));
          for (var id in known) if (known[id].unsaved) saveOnly(room, id);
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
      came: function (data, answer) {
        var body = answer === "ok" ? parse(data) : null;
        if (!body || body.t !== "pm") return;
        var to = String(body.to);
        (far[to] = far[to] || []).push(String(body.from));
      },
      out: function (room, messages) {
        var list: PbSimOutbound[] = Object.keys(known).length ? [] : messages;
        for (var i = 0; list !== messages && i < messages.length; i++) {
          try {
            var m = one(room, messages[i]);
            if (m) list.push(m);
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
