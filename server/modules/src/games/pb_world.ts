// The People's Bitcoin online worlds (Contract C1/C7: match `pb_world`).
// Each world is one authoritative match of up to 100 players running PB's
// shared sim from vendor/pb-sim.js (`PbSim`, built by peoples-bitcoin's
// `npm run build:sim`). This file is only the Nakama shell: it maps the
// match callbacks onto the pure host and gives the host its I/O (character
// storage with OCC, the online-status rows, HubEconomy, match signals).
// Opcodes and the protocol live in peoples-bitcoin src/net/protocol.ts.

namespace PbWorld {
  export var GAME_ID = "peoples-bitcoin";
  export var MATCH_NAME = "pb_world";
  export var TICK_RATE = 5;
  export var SYSTEM_USER = "00000000-0000-0000-0000-000000000000";
  export var CHARACTER = { collection: "pb_character", key: "main" };
  export var ONLINE = { collection: "pb_online", key: "status" };
  export var WORLD = { collection: "pb_world" };
  export var REGISTRY = { collection: "pb_registry" };
  /** An empty world that lost its registry row ends after this many loops (about 1 minute). */
  var ORPHAN_LOOPS = 300;
  /** Log loop timing this often (about 1 minute) while anyone is on. */
  var TIMING_LOOPS = 300;
  /** How long the world remembers whether the hub has muted a player: the most a new or lifted mute takes to count. */
  var MUTE_MEMORY_MS = 5000;
  /** A muted player who types on is told so at most this often. */
  var MUTE_ANSWER_MS = 5000;
  /**
   * What the host gets in place of a muted player's line: quick chat with a phrase that does not exist. The host
   * says nothing to it, but still counts the message for its flood kick.
   */
  var MUTED_LINE = '{"ch":"quick","phrase":"-"}';

  export interface State extends EarlyMessages.Waiting {
    worldNo: number;
    matchId: string;
    host: PbSimWorldHost | null;
    /** Live Nakama presences by user id, for targeted sends and kicks. */
    presences: { [userId: string]: nkruntime.Presence };
    /** The hub's chat mute of whoever typed here: its end (0 = none), when it was read, when the player was last told. */
    mutes: { [userId: string]: { until: number; readAt: number; toldAt: number } };
    /** The hub's blocks and friends, for players who have `social_friends`. */
    social: PbSocial.World;
    env: { nk: nkruntime.Nakama; logger: nkruntime.Logger };
    emptyLoops: number;
    /** Loop timing since the last log: count, total and worst ms. */
    timing: { n: number; total: number; worst: number };
  }

  function worldKey(n: number): string {
    return "world-" + n;
  }

  export function isVersionError(e: unknown): boolean {
    return String(e).toLowerCase().indexOf("version") >= 0;
  }

  /** Storage rows belong to a user, so Postgres refuses the whole write when one of its users is not there (23503). */
  export function isNoUserError(e: unknown): boolean {
    return String(e).indexOf("23503") >= 0;
  }

  /**
   * Which of these accounts have been deleted. Throws when the database gives no answer. The query names the missing
   * ones, so that an empty answer can never cost a character. Not usersGetId: a banned account is not a deleted one.
   */
  function deletedOf(nk: nkruntime.Nakama, userIds: string[]): string[] {
    var sql = "SELECT id::text AS id FROM unnest($1::uuid[]) AS asked(id) WHERE NOT EXISTS (SELECT 1 FROM users WHERE users.id = asked.id)";
    var rows = nk.sqlQuery(sql, ["{" + userIds.join(",") + "}"]);
    return rows.map(function (row) { return String(row.id); });
  }

  /** Canonical Relic ids of one player, or null when the read failed. */
  function relicsOf(state: State, w: PbSimWho): string[] | null {
    if (!w || !w.userId) return null;
    try {
      var rows = state.env.nk.sqlQuery(
        "SELECT COALESCE(json_agg(relic_id ORDER BY claimed_at), '[]'::json)::text AS result FROM game.relic_claim WHERE user_id = $1::uuid",
        [w.userId],
      );
      var raw = rows && rows.length ? rows[0].result : "[]";
      var list = (typeof raw === "string" ? JSON.parse(raw) : raw) as unknown[];
      var out: string[] = [];
      for (var i = 0; list && i < list.length; i++) if (typeof list[i] === "string") out.push(list[i] as string);
      return out;
    } catch (e) {
      state.env.logger.warn("[pb_world " + state.worldNo + "] relic read failed " + String(e));
      return null;
    }
  }

  /**
   * The Gavel for a player who finished The Way Out before the item existed (items contract, section 5.4).
   * The world reports a quest once and never again, so the saved character is read here instead. Never throws.
   */
  function gavelCatchUp(state: State, w: PbSimWho): void {
    try {
      var nk = state.env.nk;
      var owned = nk.sqlQuery("SELECT 1 AS owned FROM game.item_owned WHERE user_id = $1::uuid AND item_id = 'pb_gavel'", [w.userId]);
      if (owned && owned.length) return;
      var rows = nk.storageRead([{ collection: CHARACTER.collection, key: CHARACTER.key, userId: w.userId }]);
      if (!rows || !rows.length) return;
      var save = (rows[0].value as { save?: { player?: { quests?: { [id: string]: { complete?: unknown } } } } }).save;
      var quest = save && save.player && save.player.quests ? save.player.quests["quest_way_out"] : null;
      if (!quest || quest.complete !== true) return;
      HubInventory.award(nk, state.env.logger, { userId: w.userId, game: GAME_ID }, "pb.quest_complete", { questId: "quest_way_out" }, "srv:pb_gavel:" + w.sid);
    } catch (e) {
      state.env.logger.warn("[pb_world " + state.worldNo + "] gavel catch-up failed " + String(e));
    }
  }

  /** The host's I/O over Nakama. Reads `state.env` so each callback's nk/logger is used. */
  function makeIO(state: State): PbSimIO {
    var nk = function () {
      return state.env.nk;
    };
    var who = function (w: PbSimWho): HubEconomy.Who {
      return { userId: w.userId, sid: w.sid, game: GAME_ID };
    };
    /** Accounts found deleted while this world had their character. An id is never given out again. */
    var deleted: { [userId: string]: boolean } = {};
    /**
     * After a refused write: is one of these accounts deleted? Then the world writes nothing for it any more. Without
     * an answer nobody counts as deleted, and the host tries again.
     */
    var foundDeleted = function (userIds: string[]): boolean {
      if (!userIds.length) return false;
      try {
        var gone = deletedOf(nk(), userIds);
        for (var i = 0; i < gone.length; i++) {
          deleted[gone[i]] = true;
          state.env.logger.info("[pb_world " + state.worldNo + "] the account " + gone[i] + " is deleted; its character is not kept");
        }
        return gone.length > 0;
      } catch (e) {
        state.env.logger.warn("[pb_world " + state.worldNo + "] accounts not read " + String(e));
        return false;
      }
    };
    /**
     * The online row of a deleted account. A player still in the world leaves it like any other. For everybody else
     * the row counts as another world's: the host drops a character it has kept, and refuses a join.
     */
    var claimDeleted = function (userId: string, entry: PbSimOnline): { ok: boolean; holder: PbSimOnline } {
      var here = !!(state.host && state.host.viewOf && state.host.viewOf(userId));
      return here ? { ok: true, holder: entry } : { ok: false, holder: { world: 0, matchId: "", at: entry.at } };
    };
    var io: PbSimIO = {
      nowMs: function () {
        return Date.now();
      },
      loadCharacters: function (userIds) {
        var out: { [userId: string]: { data: unknown; version: string } | null } = {};
        for (var i = 0; i < userIds.length; i++) out[userIds[i]] = null;
        var keys = userIds.map(function (u) {
          return { collection: CHARACTER.collection, key: CHARACTER.key, userId: u };
        });
        var rows = keys.length ? nk().storageRead(keys) : [];
        for (var j = 0; j < rows.length; j++) {
          out[rows[j].userId] = { data: (rows[j].value as { save?: unknown }).save, version: rows[j].version };
        }
        return out;
      },
      saveCharacters: function (given) {
        // To the host the character of a deleted account is saved: it lets go of it and does not try again.
        var rows = given.filter(function (r) { return !deleted[r.userId]; });
        if (!rows.length) return { ok: true, versions: {} };
        var writes: nkruntime.StorageWrite[] = rows.map(function (r) {
          return {
            collection: CHARACTER.collection,
            key: CHARACTER.key,
            userId: r.userId,
            value: { save: r.data },
            version: r.version === undefined ? "*" : r.version,
            permissionRead: 0,
            permissionWrite: 0,
          };
        });
        try {
          var acks = nk().storageWrite(writes);
          var versions: { [userId: string]: string } = {};
          for (var i = 0; i < acks.length; i++) versions[acks[i].userId] = acks[i].version;
          state.social.saved(room(state), Object.keys(versions));
          return { ok: true, versions: versions };
        } catch (e) {
          var ids = rows.map(function (r) { return r.userId; });
          if (!isVersionError(e)) {
            // Once more, without the deleted account: it must not hold the others back.
            if (isNoUserError(e) && foundDeleted(ids)) return io.saveCharacters(rows);
            return { ok: false, error: String(e) };
          }
          // One transaction failed on a version: find whose row moved on.
          var current = PbWorld.versions(nk(), ids);
          // A saved character goes with its account, and then its version is what fails.
          var missing = rows.filter(function (r) { return r.version !== undefined && !current[r.userId]; });
          if (foundDeleted(missing.map(function (r) { return r.userId; }))) return io.saveCharacters(rows);
          var conflicts: string[] = [];
          for (var k = 0; k < rows.length; k++) {
            var had = rows[k].version === undefined ? null : rows[k].version;
            if ((current[rows[k].userId] || null) !== had) conflicts.push(rows[k].userId);
          }
          return { ok: false, conflicts: conflicts, error: "version_conflict" };
        }
      },
      loadWorld: function () {
        var rows = nk().storageRead([{ collection: WORLD.collection, key: worldKey(state.worldNo), userId: SYSTEM_USER }]);
        return rows.length ? rows[0].value : null;
      },
      saveWorld: function (data) {
        nk().storageWrite([
          {
            collection: WORLD.collection,
            key: worldKey(state.worldNo),
            userId: SYSTEM_USER,
            value: data as { [k: string]: unknown },
            permissionRead: 0,
            permissionWrite: 0,
          },
        ]);
      },
      earnTickets: function (w, amount, reason, key) {
        return HubEconomy.earn(nk(), who(w), amount, reason, key);
      },
      spendTickets: function (w, shopId, itemId, packs, key) {
        return HubEconomy.spend(nk(), who(w), shopId, itemId, packs, key);
      },
      sellItem: function (w, shopId, itemId, packs, key) {
        return HubEconomy.sell(nk(), who(w), shopId, itemId, packs, key);
      },
      ticketBalance: function (w) {
        return HubEconomy.balance(nk(), who(w));
      },
      readOnline: function (userIds) {
        var out: { [userId: string]: PbSimOnline | null } = {};
        for (var i = 0; i < userIds.length; i++) out[userIds[i]] = null;
        if (!userIds.length) return out;
        var rows = nk().storageRead(
          userIds.map(function (u) {
            return { collection: ONLINE.collection, key: ONLINE.key, userId: u };
          }),
        );
        for (var j = 0; j < rows.length; j++) out[rows[j].userId] = rows[j].value as unknown as PbSimOnline;
        return out;
      },
      writeOnline: function (userId, entry) {
        if (!entry) {
          nk().storageDelete([{ collection: ONLINE.collection, key: ONLINE.key, userId: userId }]);
          return;
        }
        nk().storageWrite([
          {
            collection: ONLINE.collection,
            key: ONLINE.key,
            userId: userId,
            value: entry as unknown as { [k: string]: unknown },
            permissionRead: 0,
            permissionWrite: 0,
          },
        ]);
      },
      claimOnline: function (userId, entry, replace) {
        if (deleted[userId]) return claimDeleted(userId, entry);
        // Compare-and-set on the row's storage version ("*" = create only): two worlds that read
        // the same row at once can't both write it, so only one seats the account (SRV-008).
        var rows = nk().storageRead([{ collection: ONLINE.collection, key: ONLINE.key, userId: userId }]);
        var holder = rows.length ? (rows[0].value as unknown as PbSimOnline) : null;
        if (holder && !replace(holder)) return { ok: false, holder: holder };
        try {
          nk().storageWrite([
            {
              collection: ONLINE.collection,
              key: ONLINE.key,
              userId: userId,
              value: entry as unknown as { [k: string]: unknown },
              version: rows.length ? rows[0].version : "*",
              permissionRead: 0,
              permissionWrite: 0,
            },
          ]);
        } catch (e) {
          if (isNoUserError(e) && foundDeleted([userId])) return claimDeleted(userId, entry);
          if (!isVersionError(e)) throw e;
          return { ok: false, holder: null };
        }
        return { ok: true, holder: holder };
      },
      signalWorld: function (matchId, data) {
        // The other world's own answer for somebody who is not there.
        if (!state.social.mayGo(data)) return "offline";
        try {
          return nk().matchSignal(matchId, data);
        } catch (e) {
          return null;
        }
      },
      resolveUsername: function (name) {
        return resolveUsername(nk(), name);
      },
      // Hub parity (handoff §3.3 item 4): what a client gets from init, event and score calls.
      // The host calls it once per join, with the account and its session.
      loadProfile: function (w) {
        gavelCatchUp(state, w);
        var relics = relicsOf(state, w);
        if (!relics) return null;
        return { relics: relics, effects: HubEffects.resolve(GAME_ID, relics, false) as { [k: string]: number | boolean | string } };
      },
      getRelics: function (w) {
        return relicsOf(state, w);
      },
      reportEvent: function (w, eventId, data, key) {
        try {
          return HubRpc.grantEvent(nk(), state.env.logger, who(w), eventId, data, key);
        } catch (e) {
          return { error: String(e) };
        }
      },
      submitScore: function (w, boardId, value, meta) {
        // Only this game's boards; the board module applies the same checks as score.submit.
        if (HubBoards.gameOf(boardId) !== GAME_ID) return { error: "bad_board" };
        var ctx = { userId: w.userId, vars: { scope: "game", game: GAME_ID, sid: w.sid } } as unknown as nkruntime.Context;
        try {
          return JSON.parse(HubBoards.submit(ctx, state.env.logger, nk(), JSON.stringify({ boardId: boardId, value: value, meta: meta || {} }))) as { [k: string]: unknown };
        } catch (e) {
          return { error: String(e) };
        }
      },
      log: function (level, msg) {
        var line = "[pb_world " + state.worldNo + "] " + msg;
        if (level === "error") state.env.logger.error(line);
        else if (level === "warn") state.env.logger.warn(line);
        else state.env.logger.info(line);
      },
    };
    return io;
  }

  /**
   * Friend/ignore lookup by name for the PB sim. The username it returns is shown to
   * the player and stored in their friend list, so it is cleaned (HubMatch.cleanName).
   */
  export function resolveUsername(nk: nkruntime.Nakama, name: string): { userId: string; username: string } | null {
    var users = nk.usersGetUsername([name]);
    if (!users || !users.length) return null;
    return { userId: users[0].userId, username: HubMatch.cleanName(users[0].username) || "player" };
  }

  var ONLINE_SWEEP_KEY = "pb:online_sweep";
  /** Periodic sweep of stale pb_online rows, at most once a minute on this node. */
  var ONLINE_SWEEP_EVERY_MS = 60 * 1000;
  var ONLINE_SWEEP_PAGE = 100;
  var ONLINE_SWEEP_PAGES = 50;

  /**
   * Deletes pb_online rows whose world match is no longer live. A world that ended without
   * matchTerminate (a crash, a restart) leaves them behind, and the host then refuses that
   * player's next join as already_online. Each delete carries the listed version, so a row a
   * live world rewrote in the meantime stays. Returns how many rows were removed.
   */
  export function sweepOnline(nk: nkruntime.Nakama, logger: nkruntime.Logger): number {
    var live: { [matchId: string]: boolean } = {};
    var removed = 0;
    var cursor: string | undefined = undefined;
    for (var page = 0; page < ONLINE_SWEEP_PAGES; page++) {
      var listed: { objects?: nkruntime.StorageObject[]; cursor?: string } = nk.storageList(null, ONLINE.collection, ONLINE_SWEEP_PAGE, cursor);
      var objects = listed.objects || [];
      for (var i = 0; i < objects.length; i++) {
        var row = objects[i];
        if (row.key !== ONLINE.key) continue;
        var id = String((row.value as { matchId?: unknown }).matchId || "");
        if (id && live[id] === undefined) live[id] = !!nk.matchGet(id);
        if (id && live[id]) continue;
        try {
          nk.storageDelete([{ collection: ONLINE.collection, key: ONLINE.key, userId: row.userId, version: row.version }]);
          removed++;
        } catch (e) {
          logger.debug("[pb_world] online sweep kept " + row.userId + ": " + String(e));
        }
      }
      cursor = listed.cursor || undefined;
      if (!cursor) break;
    }
    if (removed > 0) logger.info("[pb_world] online sweep removed " + removed + " stale pb_online row(s)");
    return removed;
  }

  /** Once from InitModule. Single node: no world survives a restart, so every row is stale. */
  export function sweepOnlineAtBoot(nk: nkruntime.Nakama, logger: nkruntime.Logger): void {
    try {
      sweepOnline(nk, logger);
    } catch (e) {
      logger.error("[pb_world] online boot sweep failed " + String(e));
    }
  }

  /** From the plaza shard loop (shard 1 is always on). The first call after boot only stamps. */
  export function maybeSweepOnline(nk: nkruntime.Nakama, logger: nkruntime.Logger, nowMs: number): boolean {
    var last = Number(nk.localcacheGet(ONLINE_SWEEP_KEY) || 0);
    if (!last) {
      nk.localcachePut(ONLINE_SWEEP_KEY, nowMs, 0);
      return false;
    }
    if (nowMs - last < ONLINE_SWEEP_EVERY_MS) return false;
    nk.localcachePut(ONLINE_SWEEP_KEY, nowMs, 0);
    sweepOnline(nk, logger);
    return true;
  }

  /** Current character versions (null when absent). */
  export function versions(nk: nkruntime.Nakama, userIds: string[]): { [userId: string]: string | null } {
    var out: { [userId: string]: string | null } = {};
    var rows = nk.storageRead(
      userIds.map(function (u) {
        return { collection: CHARACTER.collection, key: CHARACTER.key, userId: u };
      }),
    );
    for (var i = 0; i < rows.length; i++) out[rows[i].userId] = rows[i].version;
    return out;
  }

  function text(data: string | ArrayBuffer, nk: nkruntime.Nakama): string {
    return typeof data === "string" ? data : nk.binaryToString(data);
  }

  function bare(p: nkruntime.Presence): PbSimPresence {
    return { userId: p.userId, sessionId: p.sessionId, username: p.username };
  }

  function room(state: State): PbSocial.Room {
    return { nk: state.env.nk, logger: state.env.logger, host: state.host as PbSimWorldHost, presences: state.presences };
  }

  /** Sends what the host produced, then kicks, then updates the label. */
  function dispatch(state: State, d: nkruntime.MatchDispatcher, result: PbSimLoopResult): void {
    var messages = state.social.out(room(state), result.messages);
    for (var i = 0; i < messages.length; i++) {
      var m = messages[i];
      if (m.to === null) {
        d.broadcastMessage(m.op, m.data, null, null, true);
        continue;
      }
      var targets: nkruntime.Presence[] = [];
      for (var j = 0; j < m.to.length; j++) {
        var p = state.presences[m.to[j]];
        if (p) targets.push(p);
      }
      if (targets.length) d.broadcastMessage(m.op, m.data, targets, null, true);
    }
    if (result.kick.length) {
      var gone: nkruntime.Presence[] = [];
      for (var k = 0; k < result.kick.length; k++) {
        var q = state.presences[result.kick[k]];
        if (q) {
          gone.push(q);
          delete state.presences[result.kick[k]];
        }
      }
      if (gone.length) d.matchKick(gone);
    }
    if (result.label) d.matchLabelUpdate(result.label);
  }

  function hostOf(state: State, nk: nkruntime.Nakama, logger: nkruntime.Logger): PbSimWorldHost {
    state.env = { nk: nk, logger: logger };
    if (!state.host) {
      // Built on first use: each match VM evaluates the whole module (Contract C12).
      var seed = 0;
      for (var i = 0; i < state.matchId.length; i++) seed = (seed * 31 + state.matchId.charCodeAt(i)) >>> 0;
      state.host = PbSim.createWorldHost({ worldNo: state.worldNo, matchId: state.matchId, seed: seed, io: makeIO(state) });
    }
    return state.host;
  }

  function errorText(e: unknown): string {
    var stack = e && typeof e === "object" ? (e as { stack?: unknown }).stack : null;
    return typeof stack === "string" && stack ? stack.slice(0, 1000) : String(e);
  }

  /**
   * The hub's chat mute (game.chat_mute) counts here as in the plaza. Returns the chat message to give the host: the
   * player's own, or MUTED_LINE for a typed line of a muted account. Quick chat passes and never costs a read.
   *
   * HubChat.mutedUntil would answer up to 30 s late and hides a failed read, so the world reads the table itself, at
   * most once per player and MUTE_MEMORY_MS. When that fails, the last known answer stays, so a mute given before the
   * fault lasts until its end; a player the world knows nothing about may talk, as in the plaza: a database fault must
   * not silence everyone.
   */
  function muteChecked(state: State, d: nkruntime.MatchDispatcher, sender: nkruntime.Presence, data: string): string {
    var p = state.presences[sender.userId];
    if (!p || p.sessionId !== sender.sessionId) return data; // Not in this world any more: the host ignores it.
    var now = Date.now();
    var mute = state.mutes[sender.userId];
    var known = !!mute && now - mute.readAt < MUTE_MEMORY_MS;
    if (known && mute.until <= now) return data;
    try {
      var body = JSON.parse(data) as { ch?: unknown } | null;
      if (!body || body.ch === "quick") return data;
    } catch (_e) {
      return data; // Not JSON: the host refuses it.
    }
    if (!known) {
      if (!mute) {
        // Nakama keeps the state in Go and stores a copy of what is assigned, so the entry is read back to be changed.
        state.mutes[sender.userId] = { until: 0, readAt: 0, toldAt: 0 };
        mute = state.mutes[sender.userId];
      }
      mute.readAt = now;
      try {
        mute.until = HubChat.readMutedUntil(state.env.nk, sender.userId);
      } catch (e) {
        state.env.logger.warn("[pb_world " + state.worldNo + "] chat mute read failed " + String(e));
      }
      if (mute.until <= now) return data;
    }
    if (now - mute.toldAt >= MUTE_ANSWER_MS) {
      mute.toldAt = now;
      // The host's own words and form for its one-minute mute, so every page shows them.
      d.broadcastMessage(PbSim.constants().OP.CHAT_OUT, JSON.stringify({ ch: "system", text: "You're muted. Quick-chat still works." }), [p], null, true);
    }
    return MUTED_LINE;
  }

  /** Hands this message to the host when it is called. */
  function giving(host: PbSimWorldHost, m: nkruntime.MatchMessage, data: string): () => void {
    return function () {
      host.message(bare(m.sender), m.opCode, data);
    };
  }

  /** A message the host threw on: the sender leaves (logout grace, then a save) and is kicked. */
  function kickAfterError(state: State, d: nkruntime.MatchDispatcher, host: PbSimWorldHost, sender: nkruntime.Presence, logger: nkruntime.Logger): void {
    try {
      host.leave([bare(sender)]);
    } catch (e) {
      logger.error("[pb_world " + state.worldNo + "] leave after error failed: " + errorText(e));
    }
    var p = state.presences[sender.userId];
    if (p && p.sessionId === sender.sessionId) delete state.presences[sender.userId];
    try {
      d.matchKick([sender]);
    } catch (e) {
      logger.warn("[pb_world " + state.worldNo + "] kick after error failed: " + errorText(e));
    }
  }

  /**
   * The sim tick threw: end this world the way matchTerminate would (host.shutdown saves every
   * character and clears their pb_online rows). If even that throws, at least release the
   * pb_online rows that point at this match, so the next join is not refused as already_online.
   */
  function closeAfterError(state: State, d: nkruntime.MatchDispatcher, nk: nkruntime.Nakama, host: PbSimWorldHost, logger: nkruntime.Logger): void {
    try {
      state.social.closing(room(state));
      dispatch(state, d, host.shutdown());
      return;
    } catch (e) {
      logger.error("[pb_world " + state.worldNo + "] shutdown after error failed: " + errorText(e));
    }
    for (var uid in state.presences) {
      try {
        var rows = nk.storageRead([{ collection: ONLINE.collection, key: ONLINE.key, userId: uid }]);
        if (rows.length && (rows[0].value as { matchId?: string }).matchId === state.matchId) {
          nk.storageDelete([{ collection: ONLINE.collection, key: ONLINE.key, userId: uid, version: rows[0].version }]);
        }
      } catch (e) {
        logger.warn("[pb_world " + state.worldNo + "] online release failed for " + uid + ": " + errorText(e));
      }
    }
  }

  /** Is this match still the registered one for its world number? */
  function registered(nk: nkruntime.Nakama, state: State): boolean {
    var rows = nk.storageRead([{ collection: REGISTRY.collection, key: worldKey(state.worldNo), userId: SYSTEM_USER }]);
    return rows.length > 0 && (rows[0].value as { matchId?: string }).matchId === state.matchId;
  }

  export var handler: nkruntime.MatchHandler<State> = {
    matchInit: function (ctx, logger, nk, params) {
      var n = Number(params.world);
      var worldNo = isFinite(n) && n >= 1 ? Math.floor(n) : 1;
      var state: State = {
        worldNo: worldNo,
        matchId: ctx.matchId || "",
        host: null,
        presences: {},
        mutes: {},
        social: PbSocial.open(worldNo),
        env: { nk: nk, logger: logger },
        emptyLoops: 0,
        timing: { n: 0, total: 0, worst: 0 },
      };
      var host = hostOf(state, nk, logger);
      return { state: state, tickRate: TICK_RATE, label: host.label() };
    },
    matchJoinAttempt: function (ctx, logger, nk, _d, _tick, state, presence) {
      var host = hostOf(state, nk, logger);
      var verdict = host.joinAttempt(bare(presence), ctx.vars || null);
      return verdict.accept ? { state: state, accept: true } : { state: state, accept: false, rejectMessage: verdict.reason || "rejected" };
    },
    matchJoin: function (_ctx, logger, nk, d, _tick, state, presences) {
      var host = hostOf(state, nk, logger);
      // A second socket of the same user takes over. The host addresses its "superseded" KICK
      // by user id, which dispatch() would route to the NEW presence once it is mapped below,
      // and the old socket would stay in the match. So the shell retires the old socket here:
      // host.leave() first (the host then sees no live socket and queues no KICK), then the
      // KICK and the match kick go to the old presence itself.
      var superseded: nkruntime.Presence[] = [];
      for (var i = 0; i < presences.length; i++) {
        var old = state.presences[presences[i].userId];
        if (old && old.sessionId !== presences[i].sessionId) superseded.push(old);
        state.presences[presences[i].userId] = presences[i];
      }
      if (superseded.length) {
        host.leave(superseded.map(bare));
        d.broadcastMessage(PbSim.constants().OP.KICK, JSON.stringify({ reason: "superseded" }), superseded, null, true);
        d.matchKick(superseded);
      }
      // WELCOME and the first snapshot go out with the next loop (at most 200 ms).
      host.join(presences.map(bare));
      state.social.joined(room(state), presences.map(function (p) { return p.userId; }));
      return { state: state };
    },
    matchLeave: function (_ctx, logger, nk, _d, _tick, state, presences) {
      var host = hostOf(state, nk, logger);
      for (var i = 0; i < presences.length; i++) {
        var p = state.presences[presences[i].userId];
        if (p && p.sessionId === presences[i].sessionId) delete state.presences[presences[i].userId];
        if (state.presences[presences[i].userId]) continue;
        delete state.mutes[presences[i].userId];
        state.social.left(room(state), presences[i].userId);
      }
      host.leave(presences.map(bare));
      return { state: state };
    },
    matchLoop: function (_ctx, logger, nk, d, tick, state, messages) {
      var host = hostOf(state, nk, logger);
      var started = Date.now();
      // An exception must never leave matchLoop: Nakama then stops the match without
      // matchTerminate, so nobody is saved and every pb_online row is left behind (SRV-001).
      var failed: { [sessionId: string]: boolean } = {};
      // The page says HELLO once, as soon as its join is answered, and the host asks for it within 20 s.
      messages = EarlyMessages.sort(nk, state, messages, tick, PbSim.constants().OP.HELLO, function (id) { return state.presences[id]; });
      for (var i = 0; i < messages.length; i++) {
        var m = messages[i];
        if (failed[m.sender.sessionId]) continue;
        try {
          var data = text(m.data, nk);
          if (m.opCode === PbSim.constants().OP.CHAT) data = muteChecked(state, d, m.sender, data);
          state.social.message(room(state), d, m.sender, m.opCode, data, giving(host, m, data));
        } catch (e) {
          // Drop the message and remove only its sender; the host saves them after the logout grace.
          failed[m.sender.sessionId] = true;
          logger.error("[pb_world " + state.worldNo + "] message op " + m.opCode + " from " + m.sender.userId + " failed: " + errorText(e));
          kickAfterError(state, d, host, m.sender, logger);
        }
      }
      var result: PbSimLoopResult;
      try {
        state.social.loop(room(state));
        result = host.loop();
      } catch (e) {
        logger.error("[pb_world " + state.worldNo + "] loop failed, saving everyone and closing " + state.matchId + ": " + errorText(e));
        closeAfterError(state, d, nk, host, logger);
        return null;
      }
      dispatch(state, d, result);
      var ms = Date.now() - started;
      var t = state.timing;
      t.n += 1;
      t.total += ms;
      if (ms > t.worst) t.worst = ms;
      if (t.n >= TIMING_LOOPS) {
        // Every third loop runs the 600 ms sim tick; the worst loop is a sim tick.
        if (host.size() > 0) {
          logger.info("[pb_world " + state.worldNo + "] " + host.size() + " players, loop avg " + (t.total / t.n).toFixed(1) + " ms, worst " + t.worst + " ms");
        }
        state.timing = { n: 0, total: 0, worst: 0 };
      }
      if (host.size() === 0) {
        state.emptyLoops += 1;
        // An extra world created by a placement race closes once empty and unregistered.
        if (state.emptyLoops % ORPHAN_LOOPS === 0 && !registered(nk, state)) {
          logger.info("[pb_world " + state.worldNo + "] orphan " + state.matchId + " closing");
          return null;
        }
      } else state.emptyLoops = 0;
      return { state: state };
    },
    matchTerminate: function (_ctx, logger, nk, d, _tick, state) {
      var host = hostOf(state, nk, logger);
      state.social.closing(room(state));
      dispatch(state, d, host.shutdown());
      return { state: state };
    },
    matchSignal: function (_ctx, logger, nk, _d, _tick, state, data) {
      var host = hostOf(state, nk, logger);
      // A delivered PM or a kick goes out with the next loop.
      var answer = host.signal(data);
      state.social.came(room(state), data, answer);
      return { state: state, data: answer };
    },
  };
}

// Nakama resolves handlers by top-level function name (Contract C5).
function pbWorldInit(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, params: { [key: string]: unknown }) {
  return PbWorld.handler.matchInit(ctx, logger, nk, params);
}
function pbWorldJoinAttempt(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, dispatcher: nkruntime.MatchDispatcher, tick: number, state: PbWorld.State, presence: nkruntime.Presence, metadata: { [key: string]: unknown }) {
  return PbWorld.handler.matchJoinAttempt(ctx, logger, nk, dispatcher, tick, state, presence, metadata);
}
function pbWorldJoin(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, dispatcher: nkruntime.MatchDispatcher, tick: number, state: PbWorld.State, presences: nkruntime.Presence[]) {
  return PbWorld.handler.matchJoin(ctx, logger, nk, dispatcher, tick, state, presences);
}
function pbWorldLeave(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, dispatcher: nkruntime.MatchDispatcher, tick: number, state: PbWorld.State, presences: nkruntime.Presence[]) {
  return PbWorld.handler.matchLeave(ctx, logger, nk, dispatcher, tick, state, presences);
}
function pbWorldLoop(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, dispatcher: nkruntime.MatchDispatcher, tick: number, state: PbWorld.State, messages: nkruntime.MatchMessage[]) {
  return PbWorld.handler.matchLoop(ctx, logger, nk, dispatcher, tick, state, messages);
}
function pbWorldTerminate(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, dispatcher: nkruntime.MatchDispatcher, tick: number, state: PbWorld.State, graceSeconds: number) {
  return PbWorld.handler.matchTerminate(ctx, logger, nk, dispatcher, tick, state, graceSeconds);
}
function pbWorldSignal(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, dispatcher: nkruntime.MatchDispatcher, tick: number, state: PbWorld.State, data: string) {
  return PbWorld.handler.matchSignal(ctx, logger, nk, dispatcher, tick, state, data);
}
