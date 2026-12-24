// The ghosts of players' best runs in HPOS10I and NOBU (docs/contracts/ghosts.md): one per player and track.
// A game stores its own, lists the friends' and the best ones, and gets one to race. All of it is behind the
// switch `ghost_races`. A ghost gives nothing: no Tickets, no items, no rank.
//
// The board decides whose ghost there is: one without a row on game.ranked_score, or faster than it, is not
// there. So deleting a row hides the ghost as well.
//
// The texts are the games' own (HPOS10I src/ghost/ghost_codec.ts, NOBU src/game/ghostStore.js). The hub reads
// their header and keeps them as they are. They are too long for a socket: these RPCs are called over HTTP.

namespace HubGhosts {
  var FLAG = "ghost_races";
  /** Small, for the lists: time, course and format. And the text by itself. Always written together. */
  var INFO = "ghost_info";
  var TEXT = "ghost";
  /** The only format either game has. */
  var FORMAT = 1;
  var BODY_MAX = 4096;
  var PUT_EVERY_MS = 5000;
  var READS_PER_MINUTE = 30;
  /** How many rows of the board are searched for the best ghosts. */
  var BOARD_ROWS = 50;
  var BEST_MAX = 5;
  var FRIENDS_MAX = 20;
  /** The longest text each game's own reader takes. */
  var HPOS_LONGEST = 18788;
  var NOBU_LONGEST = 44204;
  /** The rest of a put's body, and the quotes in a NOBU text that are escaped there. */
  var PUT_ROOM = 2048;
  var HPOS_TICKS_MAX = 36000;
  var HPOS_TEXT = /^HPOSGHOST\|1\|z1_retro_rush_hills:1\|([1-9][0-9]{0,4})\|([0-9a-f]{1,8})\|[A-Za-z0-9+\/=]+\|[0-9a-f]{1,8}$/;
  var HPOS_COURSE = /^(?:0|[1-9a-f][0-9a-f]{0,7})$/;
  /** All that JSON.stringify writes for a NOBU ghost. */
  var NOBU_TEXT = /^\{[A-Za-z0-9+\/=\[\]{}",:.\-]+\}$/;

  interface Track {
    game: string;
    board: string;
    /** The board's variant, and the ghost's name in the storage. For HPOS10I each session has one of two. */
    variant: string;
    key: string;
    longest: number;
    /** The level's number or fingerprint as the game names it, or false. */
    isCourse(value: unknown): boolean;
    /** The time in the text's own header, or 0 when it is no ghost of this track, course and format. */
    timeOf(text: string, course: unknown): number;
    /** That time as the board has it. */
    onBoard(time: number): number;
  }

  interface Info {
    time: number;
    course: unknown;
    format: unknown;
  }

  interface Asked {
    nk: nkruntime.Nakama;
    logger: nkruntime.Logger;
    userId: string;
    body: SocialCall.Json;
    track: Track;
    course: unknown;
  }

  interface BoardRow {
    userId: string;
    name: string;
    value: number;
  }

  interface Session {
    game: string;
    ranked: boolean;
  }

  function hpos(ranked: boolean): Track {
    return {
      game: "hpos10i",
      board: "hpos10i_act_time",
      variant: ranked ? "" : HubBoards.HPOS_OPEN_VARIANT,
      key: ranked ? "z1a1.ranked" : "z1a1.open",
      longest: HPOS_LONGEST,
      isCourse: function (value) { return typeof value === "string" && HPOS_COURSE.test(value); },
      timeOf: function (text, course) {
        var found = HPOS_TEXT.exec(text);
        var ticks = found && found[2] === course ? Number(found[1]) : 0;
        return ticks <= HPOS_TICKS_MAX ? ticks : 0;
      },
      // Whole seconds, rounded as HubBoards.submit rounds them.
      onBoard: function (ticks) { return Math.round(ticks / 60); },
    };
  }

  function nobu(variant: string): Track {
    return {
      game: "nobu",
      board: "nobu_trial_time",
      variant: variant,
      key: variant,
      longest: NOBU_LONGEST,
      isCourse: function (value) { return typeof value === "number" && value >= 1 && value <= 9999 && Math.floor(value) === value; },
      // The text does not name its course. JSON.parse, because the game reads it with that too.
      timeOf: function (text) {
        var run: { v?: unknown; variant?: unknown; ms?: unknown } | null = null;
        try {
          if (NOBU_TEXT.test(text)) run = JSON.parse(text);
        } catch (_e) {
          return 0;
        }
        if (!run || run.v !== FORMAT || run.variant !== variant || typeof run.ms !== "number") return 0;
        return run.ms >= 1 && run.ms <= HubBoards.NOBU_CEIL_MS && Math.floor(run.ms) === run.ms ? run.ms : 0;
      },
      onBoard: function (ms) { return ms; },
    };
  }

  /** The tracks that have a board. Only its own game's session names one. */
  function trackIn(body: SocialCall.Json, session: Session): Track {
    var name = body.track;
    var track: Track | null = null;
    if (name === "z1a1") track = hpos(session.ranked);
    else if (typeof name === "string" && ["1v2", "2v2", "3v2", "4", "6", "5"].indexOf(name) >= 0) track = nobu(name);
    if (!track || track.game !== session.game) throw SocialCall.refuse("bad_track");
    return track;
  }

  /** The caller's own open session. Its row says whether it is a ranked one, never the page. */
  function sessionOf(nk: nkruntime.Nakama, userId: string, sid: unknown): Session {
    var rows = SocialCall.isId(sid)
      ? nk.sqlQuery(
        "SELECT game_id AS game, COALESCE(ranked, false)::text AS ranked FROM game.game_session"
          + " WHERE session_id = $1::uuid AND user_id = $2::uuid AND state = 'open'",
        [sid, userId],
      )
      : [];
    if (!rows || !rows.length) throw SocialCall.refuse("session_closed");
    return { game: String(rows[0].game), ranked: HubIdentity.isTrue(rows[0].ranked) };
  }

  function parse(payload: string, most: number): SocialCall.Json {
    if (payload && payload.length > most) throw SocialCall.refuse("bad_json");
    var body = HubRpc.parseJson(payload || "null");
    if (!body || typeof body !== "object" || Object.prototype.toString.call(body) === "[object Array]") throw SocialCall.refuse("bad_json");
    return body as SocialCall.Json;
  }

  /**
   * The checks in the order of the contract. As SocialCall.serve, but for a game's page only, with room for a
   * ghost in the body, and with the counter before the body: a long text is not read more often than allowed.
   */
  function serve(rpc: string, limit: number, windowMs: number, run: (asked: Asked) => SocialCall.Json): nkruntime.RpcFunction {
    var put = rpc === "put";
    return function (ctx, logger, nk, payload) {
      try {
        var userId = String(ctx.userId || "").toLowerCase();
        if (!SocialCall.isId(userId)) throw SocialCall.refuse("unauthorized");
        if (!SocialCall.on(nk, FLAG, userId, logger)) throw SocialCall.refuse("unsupported");
        var vars = ctx.vars || {};
        if (vars.scope !== "game") throw SocialCall.refuse("wrong_scope");
        var session = sessionOf(nk, userId, vars.sid);
        if (put && HubChat.isGuest(nk, logger, userId)) throw SocialCall.refuse("sign_in_required");
        if (!HubRealtimeRpc.allow(nk, "ghost:" + rpc + ":" + userId, limit, windowMs, Date.now())) throw SocialCall.refuse("rate_limited");
        var body = parse(payload, put ? NOBU_LONGEST + PUT_ROOM : BODY_MAX);
        var track = trackIn(body, session);
        if (!track.isCourse(body.course)) throw SocialCall.refuse("bad_json");
        return JSON.stringify(run({ nk: nk, logger: logger, userId: userId, body: body, track: track, course: body.course }));
      } catch (e) {
        var mine = e as { refusal?: SocialCall.Json } | null;
        if (mine && typeof mine === "object" && mine.refusal) return JSON.stringify(mine.refusal);
        throw e;
      }
    };
  }

  /** The board's rows of these players, and its first `best` rows, all in the board's order. */
  function boardRows(asked: Asked, ids: string[], best: number): BoardRow[] {
    var rows = asked.nk.sqlQuery(
      "SELECT s.user_id::text AS user_id, u.username AS name, s.value::text AS value FROM ("
        + "(SELECT user_id, value FROM game.ranked_score WHERE board_id = $1 AND variant = $2 ORDER BY value, user_id LIMIT $4::integer)"
        + " UNION (SELECT user_id, value FROM game.ranked_score WHERE board_id = $1 AND variant = $2 AND user_id = ANY($3::uuid[]))"
        + ") s JOIN users u ON u.id = s.user_id ORDER BY s.value, s.user_id",
      [asked.track.board, asked.track.variant, SocialCall.uuids(ids), best],
    ) || [];
    var out: BoardRow[] = [];
    for (var i = 0; i < rows.length; i++) {
      out.push({ userId: String(rows[i].user_id), name: String(rows[i].name || ""), value: Number(rows[i].value) });
    }
    return out;
  }

  function key(collection: string, asked: Asked, userId: string): nkruntime.StorageReadRequest {
    return { collection: collection, key: asked.track.key, userId: userId };
  }

  /** A ghost faster than its player's row does not count: the row it came with is gone. */
  function counts(asked: Asked, info: Info, row: BoardRow): boolean {
    return asked.track.onBoard(info.time) >= row.value;
  }

  /** The caller may race this ghost: it is one of the level and the format that their page has. */
  function fits(asked: Asked, info: Info, format: unknown): boolean {
    return info.course === asked.course && info.format === format;
  }

  /** Both directions. Without them nobody gets through. */
  function blocked(asked: Asked): string[] {
    try {
      return HubFriends.blockedIds(asked.nk, asked.userId);
    } catch (e) {
      asked.logger.error("ghosts: blocks not read " + String(e));
      throw SocialCall.refuse("rate_limited");
    }
  }

  function formatIn(asked: Asked): number {
    var format = asked.body.format;
    if (typeof format !== "number" || format < 1 || Math.floor(format) !== format) throw SocialCall.refuse("bad_json");
    return format;
  }

  /** { track, course, text } → { kept, time }: the time of the ghost that the hub has now. */
  export var put = serve("put", 1, PUT_EVERY_MS, function (asked) {
    var text = asked.body.text;
    if (typeof text !== "string" || !text) throw SocialCall.refuse("bad_json");
    var time = text.length <= asked.track.longest ? asked.track.timeOf(text, asked.course) : 0;
    if (!time) throw SocialCall.refuse("bad_ghost");
    var row = boardRows(asked, [asked.userId], 0)[0];
    var info: Info = { time: time, course: asked.course, format: FORMAT };
    // Not "equal": after a change of the level the old time stays on the board, and the new ghosts are slower.
    if (!row || !counts(asked, info, row)) throw SocialCall.refuse("no_score");
    var stored = asked.nk.storageRead([key(INFO, asked, asked.userId)])[0];
    var old = stored ? (stored.value as unknown as Info) : null;
    if (old && fits(asked, old, FORMAT) && counts(asked, old, row) && old.time <= time) return { kept: false, time: old.time };
    // One write: a list never offers a ghost without its text, or with another one's.
    asked.nk.storageWrite([
      { collection: INFO, key: asked.track.key, userId: asked.userId, value: { time: time, course: asked.course, format: FORMAT }, permissionRead: 0, permissionWrite: 0 },
      { collection: TEXT, key: asked.track.key, userId: asked.userId, value: { text: text }, permissionRead: 0, permissionWrite: 0 },
    ]);
    return { kept: true, time: time };
  });

  /** { track, course, format } → { mine, friends, best }: whom this player can race, the fastest first. */
  export var list = serve("list", READS_PER_MINUTE, SocialCall.MINUTE_MS, function (asked) {
    var format = formatIn(asked);
    var hidden = blocked(asked);
    var friendIds = SocialCall.on(asked.nk, "social_friends", asked.userId, asked.logger) ? HubFriends.friendIds(asked.nk, asked.userId) : [];
    var rows = boardRows(asked, [asked.userId].concat(friendIds), BOARD_ROWS);
    var keys: nkruntime.StorageReadRequest[] = [];
    for (var i = 0; i < rows.length; i++) keys.push(key(INFO, asked, rows[i].userId));
    var stored = keys.length ? asked.nk.storageRead(keys) : [];
    var infos: { [userId: string]: Info } = {};
    for (var s = 0; s < stored.length; s++) infos[stored[s].userId] = stored[s].value as unknown as Info;

    var mine: SocialCall.Json | null = null;
    var friends: SocialCall.Json[] = [];
    var best: SocialCall.Json[] = [];
    for (var r = 0; r < rows.length; r++) {
      var row = rows[r];
      var info = infos[row.userId];
      if (!info || !fits(asked, info, format) || !counts(asked, info, row) || hidden.indexOf(row.userId) >= 0) continue;
      var shown = { userId: row.userId, name: HubMatch.cleanName(row.name) || row.userId.slice(0, 8), time: info.time };
      if (row.userId === asked.userId) mine = shown;
      else {
        if (friendIds.indexOf(row.userId) >= 0) friends.push(shown);
        // The rows are in the board's order, so the ones beyond this are only here as friends.
        if (r < BOARD_ROWS) best.push(shown);
      }
    }
    return { mine: mine, friends: fastest(friends, FRIENDS_MAX), best: fastest(best, BEST_MAX) };
  });

  function fastest(rows: SocialCall.Json[], most: number): SocialCall.Json[] {
    rows.sort(function (a, b) {
      return Number(a.time) - Number(b.time) || (String(a.userId) < String(b.userId) ? -1 : 1);
    });
    return rows.slice(0, most);
  }

  /** { track, course, format, userId } → { time, text }, or { time: null } for whatever reason there is none. */
  export var get = serve("get", READS_PER_MINUTE, SocialCall.MINUTE_MS, function (asked) {
    var format = formatIn(asked);
    var userId = SocialCall.idIn(asked.body, "userId");
    var hidden = blocked(asked);
    var none = { time: null };
    var row = userId ? boardRows(asked, [userId], 0)[0] : null;
    if (!row || hidden.indexOf(userId) >= 0) return none;
    var stored = asked.nk.storageRead([key(INFO, asked, userId), key(TEXT, asked, userId)]);
    var info: Info | null = null;
    var text: unknown = null;
    for (var i = 0; i < stored.length; i++) {
      if (stored[i].collection === INFO) info = stored[i].value as unknown as Info;
      else text = stored[i].value.text;
    }
    if (!info || typeof text !== "string" || !fits(asked, info, format) || !counts(asked, info, row)) return none;
    return { time: info.time, text: text };
  });
}

HubFeatures.add("ghosts.v1", "ghost_races");

function rpcGhostsPut(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return HubRpc.guard(HubGhosts.put, ctx, logger, nk, payload);
}
function rpcGhostsList(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return HubRpc.guard(HubGhosts.list, ctx, logger, nk, payload);
}
function rpcGhostsGet(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return HubRpc.guard(HubGhosts.get, ctx, logger, nk, payload);
}
