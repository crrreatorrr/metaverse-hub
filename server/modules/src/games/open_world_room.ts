// The rooms where players of Sproto Open World see each other (docs/realtime.md, "Open World room").
//
// A room passes on where people stand, who came near and a wave. It keeps nothing: no Tickets, no progress, no
// health, no items, and no number of players goes to a client. Both flags have to be on, and there is no row for
// the second one until somebody adds it, so the rooms are off by default.
//
// Who may see whom is decided here and nowhere else (allowed()). A block list or friend list that cannot be read
// means: this player sees nobody and is seen by nobody.
//
// The live room is in this module's memory under its match id. Nakama runs every match in an engine of its own and
// copies the match state after each call, so the state holds plain values only.
HubFeatures.add("openworld.v1", "social_friends", "open_world_presence");

namespace OpenWorldRoom {
  /** Of the message format. Both the RPC and the match refuse any other. */
  export var VERSION = 1;
  /** The match module, and `kind` in the label. */
  export var KIND = "open_world";
  var FLAGS = ["social_friends", "open_world_presence"];

  export var TICK_RATE = 5;
  var TICK_MS = 1000 / TICK_RATE;
  export var MAX = 60;
  /** Placement stops here. The rest is for people who come back. */
  export var SOFT_MAX = 50;
  export var MAX_ROOMS = 8;
  var EMPTY_MS = 120000;
  /** Twice as many as players, so that a slot rests before somebody else gets it. */
  var SLOTS = 120;

  /** Centimetres. */
  var CELL = 6400;
  var MIN = [-1000, -5000, -1000];
  var TOP = [589800, 30000, 257000];
  var CLASSES = 4;
  var ANIMS = 6;
  /** Cells of one x lie next to each other in the key. There are at most 42 of them, so rows never touch. */
  var ROW = 64;

  /** After a "hide me" nobody sees the player again before this. */
  var HIDE_MS = 1000;
  var SILENT_MS = 10000;
  var IDLE_MS = 600000;
  /** From "friends" back to "everyone". */
  var SHOW_ALL_MS = 5000;
  var GREET_MS = 3000;
  var REFRESH_MS = 2000;
  var CHECK_MS = 30000;
  var RETRY_MS = 5000;
  /** People whose lists are read in one tick. */
  var CHECKS_A_TICK = 8;
  /** Entries in one NEAR. */
  var ADD_MAX = 16;
  /** Messages of one connection: this many at once, and this many a second for longer. The game sends about five a
   *  second, and a line that hung for as long as Nakama waits (25 s) delivers all of them together. Sixty people at
   *  this rate still fit into the room's queue on the server (match.input_queue_size, 256 in deploy/nakama/config.yml;
   *  the local stack has Nakama's 128). */
  var BURST = 150;
  var A_SECOND = 20;
  /** So long no room takes an account that sent more. */
  var FLOOD_S = 60;
  /** How long an accepted join holds its place until the player is really there. */
  var SEAT_MS = 10000;
  /** The RPC's note of the room an account stands in. Every check renews it. */
  var STANDS_S = 120;
  var TIMING_TICKS = 300;
  var LOG_MS = 60000;

  export var OP = { POSE: 1, SETTINGS: 2, GREET: 3, REFRESH: 4, HELLO: 11, NEAR: 12, MOVES: 13, GREETED: 14, OUT: 15 };
  var LIMIT: { [op: number]: number } = { 1: 64, 2: 64, 3: 32, 4: 16 };

  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

  // What two people are to each other, whatever they set. BLOCKED also stands for "not known yet".
  var BLOCKED = 0;
  var STRANGER = 1;
  var FRIEND = 2;

  interface Ids {
    [userId: string]: boolean;
  }

  interface Person {
    /** One per connection in this room. A slot is given again, this is not. */
    id: number;
    slot: number;
    userId: string;
    who: nkruntime.Presence;
    sid: string;

    /** -1 until the first SETTINGS. */
    cls: number;
    /** 1: friends only. */
    show: number;
    showNext: number;
    showAt: number;
    slow: number;

    /** Null: none since they joined or hid. */
    pose: number[] | null;
    poseAt: number;
    poseTick: number;
    shownFrom: number;
    /** The tick in which the pose last changed. */
    movedTick: number;
    /** When they joined or last sent a valid pose. */
    aliveAt: number;
    cell: number;
    /** In MOVES. */
    row: string;

    /** Both lists could be read. */
    listsOk: boolean;
    blocked: Ids;
    friends: Ids;
    /** For friends only. "" when there is none to show. */
    name: string;
    checkAt: number;
    refresh: boolean;
    refreshAt: number;
    greetAt: number;
    /** Nobody hears of their waves. True as well while it is not known. */
    muted: boolean;
    /** Messages they sent, less what they may send in the time since. */
    heard: number;

    /** They see and are seen. */
    up: boolean;
    needAll: boolean;
    /** Some entries wait for the next tick. */
    pending: boolean;
    /** The message for the whole cell is not right for them. */
    own: boolean;
    /** The tick of their last MOVES. */
    movesTick: number;
    /** Whom the room has shown them, and by slot: which connection, and with which name. */
    known: Person[];
    seesId: number[];
    seesName: string[];
    /** By slot: BLOCKED, STRANGER or FRIEND. The same on both sides. */
    rel: number[];
    /** Marks whom the receiver at hand may see. */
    stamp: number;
    far: number;
  }

  interface Coming {
    userId: string;
    sid: string;
    until: number;
  }

  interface Room extends EarlyMessages.Waiting {
    matchId: string;
    shard: number;
    /** Milliseconds since the room started. It never goes back. */
    clock: number;
    wall: number;
    emptyAt: number;
    /** When the messages were last counted. */
    heardAt: number;
    label: string;
    people: Person[];
    bySlot: (Person | null)[];
    byUser: { [userId: string]: Person };
    /** By session id. */
    coming: { [sessionId: string]: Coming };
    freedAt: number[];
    nextId: number;
    stamp: number;
    /** Something changed that decides who sees whom. */
    dirty: boolean;
    cells: { [cell: number]: Person[] };
    /** When a failed tick and a failed read were last logged. */
    failedAt: number;
    unreadAt: number;
    timing: { n: number; total: number; worst: number };
  }

  export interface State {
    shard: number;
  }

  var rooms: { [matchId: string]: Room } | null = null;

  /** Made on first use: Nakama loads this file in every engine, and only a match needs it. */
  function all(): { [matchId: string]: Room } {
    if (!rooms) rooms = {};
    return rooms;
  }

  // ---------------------------------------------------------------- reading what a client sent

  function whole(value: unknown): value is number {
    return typeof value === "number" && isFinite(value) && Math.floor(value) === value;
  }

  function within(value: unknown, low: number, high: number): value is number {
    return whole(value) && value >= low && value <= high;
  }

  /** The parsed body, or undefined when it is too long or no JSON. */
  function body(nk: nkruntime.Nakama, message: nkruntime.MatchMessage): unknown {
    var limit = LIMIT[message.opCode];
    var data = message.data;
    if (!limit || !data) return undefined;
    try {
      // The limit is in bytes.
      var text = typeof data === "string" ? data : data.byteLength > limit ? "" : nk.binaryToString(data);
      if (!text || text.length > limit) return undefined;
      return JSON.parse(text) as unknown;
    } catch (_e) {
      return undefined;
    }
  }

  function isList(value: unknown): value is unknown[] {
    return Object.prototype.toString.call(value) === "[object Array]";
  }

  function fields(value: unknown): { [key: string]: unknown } | null {
    return value && typeof value === "object" && !isList(value) ? (value as { [key: string]: unknown }) : null;
  }

  function poseIn(value: unknown): number[] | null {
    if (!isList(value) || value.length !== 5) return null;
    for (var i = 0; i < 3; i++) if (!within(value[i], MIN[i], TOP[i])) return null;
    if (!within(value[3], 0, 255) || !within(value[4], 0, ANIMS - 1)) return null;
    return value as number[];
  }

  // ---------------------------------------------------------------- the room

  function makeRoom(matchId: string, shard: number): Room {
    var room: Room = {
      matchId: matchId,
      shard: shard,
      clock: 0,
      wall: Date.now(),
      emptyAt: 0,
      heardAt: 0,
      label: "",
      people: [],
      bySlot: [],
      byUser: {},
      coming: {},
      freedAt: [],
      nextId: 1,
      stamp: 0,
      dirty: false,
      cells: {},
      failedAt: -Infinity,
      unreadAt: -Infinity,
      timing: { n: 0, total: 0, worst: 0 },
    };
    for (var s = 0; s < SLOTS; s++) {
      room.bySlot.push(null);
      room.freedAt.push(-Infinity);
    }
    room.label = labelOf(room);
    return room;
  }

  function labelOf(room: Room): string {
    return JSON.stringify({ game: SprotoOpenWorld.GAME_ID, kind: KIND, shard: room.shard, max: MAX, open: room.people.length < SOFT_MAX });
  }

  /** The computer's clock may be set back. The room's own clock goes on. */
  function tell(room: Room, loop: boolean): void {
    var wall = Date.now();
    var passed = wall - room.wall;
    room.wall = wall;
    room.clock += passed >= 0 ? passed : loop ? TICK_MS : 0;
  }

  function relabel(room: Room, d: nkruntime.MatchDispatcher): void {
    var label = labelOf(room);
    if (label === room.label) return;
    d.matchLabelUpdate(label);
    room.label = label;
  }

  /** The one that is free longest, so that a slot rests as long as it can. There are always more slots than people. */
  function freeSlot(room: Room): number {
    var best = -1;
    for (var s = 0; s < SLOTS; s++) {
      if (!room.bySlot[s] && (best < 0 || room.freedAt[s] < room.freedAt[best])) best = s;
    }
    return best;
  }

  function filled<T>(value: T): T[] {
    var list: T[] = [];
    for (var s = 0; s < SLOTS; s++) list.push(value);
    return list;
  }

  function add(room: Room, presence: nkruntime.Presence, sid: string, now: number): Person {
    var slot = freeSlot(room);
    var person: Person = {
      id: room.nextId++,
      slot: slot,
      userId: presence.userId,
      who: { userId: presence.userId, sessionId: presence.sessionId, username: presence.username, node: presence.node },
      sid: sid,
      cls: -1,
      show: 0,
      showNext: 0,
      showAt: now,
      slow: 0,
      pose: null,
      poseAt: now,
      poseTick: -1,
      shownFrom: 0,
      movedTick: -1,
      aliveAt: now,
      cell: 0,
      row: "",
      listsOk: false,
      blocked: {},
      friends: {},
      name: "",
      checkAt: now,
      refresh: false,
      refreshAt: -Infinity,
      greetAt: -Infinity,
      muted: true,
      heard: 0,
      up: false,
      needAll: false,
      pending: false,
      own: false,
      movesTick: -1,
      known: [],
      seesId: filled(0),
      seesName: filled(""),
      rel: filled(BLOCKED),
      stamp: 0,
      far: 0,
    };
    // Whoever had the slot before was somebody else to everyone here.
    for (var i = 0; i < room.people.length; i++) room.people[i].rel[slot] = BLOCKED;
    room.people.push(person);
    room.bySlot[slot] = person;
    room.byUser[person.userId] = person;
    return person;
  }

  function remove(room: Room, person: Person, now: number): void {
    var at = room.people.indexOf(person);
    if (at < 0) return;
    room.people.splice(at, 1);
    room.bySlot[person.slot] = null;
    room.freedAt[person.slot] = now;
    if (room.byUser[person.userId] === person) delete room.byUser[person.userId];
    if (person.up) room.dirty = true;
    person.up = false;
    if (!room.people.length) room.emptyAt = now;
  }

  function send(d: nkruntime.MatchDispatcher, op: number, text: string, to: nkruntime.Presence[]): void {
    // Without a list Nakama sends to everyone.
    if (to.length) d.broadcastMessage(op, text, to, null, true);
  }

  function put(d: nkruntime.MatchDispatcher, who: nkruntime.Presence, reason: string): void {
    send(d, OP.OUT, JSON.stringify({ v: VERSION, reason: reason }), [who]);
    d.matchKick([who]);
  }

  /** The room ends this connection. */
  function out(room: Room, nk: nkruntime.Nakama, d: nkruntime.MatchDispatcher, person: Person, reason: string): void {
    remove(room, person, room.clock);
    forgetPlace(room, nk, person.userId);
    put(d, person.who, reason);
  }

  // ---------------------------------------------------------------- the account's room, for the RPC

  function placeKey(userId: string): string {
    return "owroom:" + userId;
  }

  function floodKey(userId: string): string {
    return "owroom:flood:" + userId;
  }

  function notePlace(room: Room, nk: nkruntime.Nakama, userId: string): void {
    nk.localcachePut(placeKey(userId), room.matchId, STANDS_S);
  }

  /** A newer connection may stand in another room by now. */
  function forgetPlace(room: Room, nk: nkruntime.Nakama, userId: string): void {
    if (!room.byUser[userId] && nk.localcacheGet(placeKey(userId)) === room.matchId) nk.localcacheDelete(placeKey(userId));
  }

  // ---------------------------------------------------------------- blocks, friends, names, mutes, flags, sessions

  function setOf(ids: string[]): Ids {
    var set: Ids = {};
    for (var i = 0; i < ids.length; i++) set[ids[i]] = true;
    return set;
  }

  /** What this person is to everyone else, on both sides. True when anything changed. */
  function relate(room: Room, me: Person): boolean {
    var changed = false;
    for (var i = 0; i < room.people.length; i++) {
      var other = room.people[i];
      if (other === me) continue;
      var rel = BLOCKED;
      if (me.listsOk && other.listsOk && !me.blocked[other.userId] && !other.blocked[me.userId]) {
        rel = me.friends[other.userId] && other.friends[me.userId] ? FRIEND : STRANGER;
      }
      if (me.rel[other.slot] === rel) continue;
      me.rel[other.slot] = rel;
      other.rel[me.slot] = rel;
      changed = true;
    }
    return changed;
  }

  /** While the database is away this happens for everyone, every few seconds. */
  function unread(room: Room, logger: nkruntime.Logger, what: string, e: unknown): void {
    if (room.clock - room.unreadAt < LOG_MS) return;
    room.unreadAt = room.clock;
    logger.warn("open world: " + what + " not read " + String(e).slice(0, 200));
  }

  function readLists(room: Room, nk: nkruntime.Nakama, logger: nkruntime.Logger, person: Person): void {
    try {
      var blocked = setOf(HubFriends.blockedIds(nk, person.userId));
      person.friends = setOf(HubFriends.friendIds(nk, person.userId));
      person.blocked = blocked;
      person.listsOk = true;
    } catch (e) {
      person.listsOk = false;
      unread(room, logger, "blocks or friends", e);
    }
    if (relate(room, person)) room.dirty = true;
  }

  /** The name friends see, or "" when they get the class instead. */
  function shownName(raw: unknown, presence: unknown): string {
    if (presence !== "everyone" && presence !== "friends") return "";
    var name = HubMatch.cleanName(raw);
    if (!/[^ ]/.test(name)) return "";
    var verdict = HubChat.filter(name);
    return verdict.masked || verdict.hard ? "" : name;
  }

  function flagsOn(nk: nkruntime.Nakama, logger: nkruntime.Logger, userId: string): boolean {
    for (var i = 0; i < FLAGS.length; i++) if (!SocialCall.on(nk, FLAGS[i], userId, logger)) return false;
    return true;
  }

  var ABOUT = "SELECT u.id::text AS id, u.username, COALESCE(p.presence, 'friends') AS presence,"
    + " EXISTS (SELECT 1 FROM game.game_session s WHERE s.session_id = ANY($2::uuid[]) AND s.user_id = u.id AND s.state = 'open')::text AS open,"
    + " EXISTS (SELECT 1 FROM game.chat_mute m WHERE m.user_id = u.id AND m.until > now())::text AS muted"
    + " FROM users u LEFT JOIN game.social_prefs p ON p.user_id = u.id WHERE u.id = ANY($1::uuid[])";

  /** Whose turn it is: first who asked for it, then who waits longest. */
  function due(room: Room, now: number): Person[] {
    var asked: Person[] = [];
    var waiting: Person[] = [];
    for (var i = 0; i < room.people.length; i++) {
      var p = room.people[i];
      if (p.refresh && now - p.refreshAt >= REFRESH_MS) asked.push(p);
      else if (p.checkAt <= now) waiting.push(p);
    }
    if (asked.length + waiting.length > CHECKS_A_TICK) {
      waiting.sort(function (a, b) { return a.checkAt - b.checkAt; });
      asked.sort(function (a, b) { return a.refreshAt - b.refreshAt; });
    }
    return asked.concat(waiting).slice(0, CHECKS_A_TICK);
  }

  function check(room: Room, nk: nkruntime.Nakama, logger: nkruntime.Logger, d: nkruntime.MatchDispatcher, now: number): void {
    var turn = due(room, now);
    if (!turn.length) return;
    var ids: string[] = [];
    var sids: string[] = [];
    for (var i = 0; i < turn.length; i++) {
      var p = turn[i];
      var asked = p.refresh;
      p.refresh = false;
      if (asked) p.refreshAt = now;
      // Spread, so that people who came together are not read together for ever.
      p.checkAt = now + CHECK_MS - Math.floor(Math.random() * RETRY_MS);
      readLists(room, nk, logger, p);
      if (!p.listsOk) p.checkAt = now + RETRY_MS;
      // A friendship has two sides, and the other one may be from before it was made or ended.
      if (asked && p.listsOk) {
        for (var o = 0; o < room.people.length; o++) {
          var other = room.people[o];
          if (!!p.friends[other.userId] !== !!other.friends[p.userId]) other.checkAt = Math.min(other.checkAt, now);
        }
      }
      ids.push(p.userId);
      sids.push(p.sid);
    }

    var about: { [userId: string]: { [column: string]: unknown } } | null = {};
    try {
      var rows = nk.sqlQuery(ABOUT, [SocialCall.uuids(ids), SocialCall.uuids(sids)]) || [];
      for (var r = 0; r < rows.length; r++) about[String(rows[r].id)] = rows[r];
    } catch (e) {
      about = null;
      unread(room, logger, "names, mutes and sessions", e);
    }

    for (var k = 0; k < turn.length; k++) {
      var person = turn[k];
      var row = about ? about[person.userId] : null;
      // Not read: the session goes on, but without a name and without waves. They may just have asked that nobody
      // sees the name, and a mute may just have begun.
      person.muted = !row || HubIdentity.isTrue(row.muted);
      var name = row ? shownName(row.username, row.presence) : "";
      if (name !== person.name) {
        person.name = name;
        room.dirty = true;
      }
      var reason = "";
      var again = !about;
      try {
        // No row: the account is gone.
        if (about && (!row || !HubIdentity.isTrue(row.open))) reason = "session_closed";
        else if (about && !flagsOn(nk, logger, person.userId)) reason = "off";
      } catch (_e) {
        again = true;
      }
      if (again) person.checkAt = Math.min(person.checkAt, now + RETRY_MS);
      if (reason) out(room, nk, d, person, reason);
      else notePlace(room, nk, person.userId);
    }
  }

  // ---------------------------------------------------------------- messages from the players

  function senderOf(room: Room, message: nkruntime.MatchMessage): Person | null {
    var p = room.byUser[message.sender.userId];
    return p && p.who.sessionId === message.sender.sessionId ? p : null;
  }

  /** The room has one queue for the messages of all. Whoever sends far more than the game does has to leave. */
  function sendFloodAway(room: Room, nk: nkruntime.Nakama, logger: nkruntime.Logger, d: nkruntime.MatchDispatcher, messages: nkruntime.MatchMessage[], now: number): void {
    var allowed = ((now - room.heardAt) / 1000) * A_SECOND;
    room.heardAt = now;
    for (var i = 0; i < room.people.length; i++) room.people[i].heard = Math.max(0, room.people[i].heard - allowed);
    for (var m = 0; m < messages.length; m++) {
      var from = senderOf(room, messages[m]);
      if (from) from.heard++;
    }
    for (var k = room.people.length - 1; k >= 0; k--) {
      var p = room.people[k];
      if (p.heard < BURST) continue;
      out(room, nk, d, p, "flood");
      nk.localcachePut(floodKey(p.userId), "1", FLOOD_S);
      logger.warn("open world " + room.shard + ": too many messages from " + p.userId);
    }
  }

  function setPose(room: Room, p: Person, pose: number[], now: number, tick: number): void {
    p.poseTick = tick;
    p.poseAt = now;
    p.aliveAt = now;
    var old = p.pose;
    if (old && old[0] === pose[0] && old[1] === pose[1] && old[2] === pose[2] && old[3] === pose[3] && old[4] === pose[4]) return;
    p.pose = pose;
    p.movedTick = tick;
    p.row = "[" + p.slot + "," + pose.join(",") + "]";
    var cell = (Math.floor(pose[0] / CELL) + 1) * ROW + Math.floor(pose[2] / CELL) + 1;
    if (cell === p.cell) return;
    p.cell = cell;
    if (p.up) room.dirty = true;
  }

  function setSettings(room: Room, p: Person, cls: number, show: number, slow: number, now: number): void {
    if (p.cls < 0) {
      p.cls = cls;
      p.show = show;
      p.showAt = now;
    }
    p.slow = slow;
    p.showNext = show;
    showNow(room, p, now);
  }

  /** Less visible works at once, more visible only after a while. */
  function showNow(room: Room, p: Person, now: number): void {
    if (p.showNext === p.show || (p.showNext === 0 && now - p.showAt < SHOW_ALL_MS)) return;
    p.show = p.showNext;
    p.showAt = now;
    room.dirty = true;
  }

  interface Greet {
    from: Person;
    to: number;
  }

  /** The newest of a kind counts, so they are read from the end. Returns the waves in the order they came. */
  function read(room: Room, nk: nkruntime.Nakama, messages: nkruntime.MatchMessage[], now: number, tick: number): Greet[] {
    var greets: Greet[] = [];
    var set: { [slot: number]: boolean } = {};
    for (var i = messages.length - 1; i >= 0; i--) {
      var message = messages[i];
      var p = senderOf(room, message);
      if (!p) continue;
      var op = message.opCode;
      if (op === OP.SETTINGS && set[p.slot]) continue;
      var data = body(nk, message);
      if (data === undefined) continue;
      if (op === OP.POSE) {
        if (data === 0) {
          // A pose from before it does not count any more, one from after it waits.
          if (p.poseTick !== tick) p.pose = null;
          p.poseTick = tick;
          p.shownFrom = now + HIDE_MS;
          continue;
        }
        var pose = p.poseTick === tick ? null : poseIn(data);
        if (pose) setPose(room, p, pose, now, tick);
        continue;
      }
      var got = fields(data);
      if (!got) continue;
      if (op === OP.REFRESH) p.refresh = true;
      else if (op === OP.GREET) {
        if (within(got.to, 0, SLOTS - 1)) greets.push({ from: p, to: got.to });
      } else if (op === OP.SETTINGS && within(got["class"], 0, CLASSES - 1) && within(got.show, 0, 1) && within(got.slow, 0, 1)) {
        set[p.slot] = true;
        setSettings(room, p, got["class"], got.show, got.slow, now);
      }
    }
    return greets.reverse();
  }

  // ---------------------------------------------------------------- who sees whom

  /** Both are up and near. The answer is the same from both sides. */
  function allowed(a: Person, b: Person): boolean {
    var rel = a.rel[b.slot];
    return rel === FRIEND || (rel === STRANGER && !a.show && !b.show);
  }

  function blind(p: Person): void {
    p.known = [];
    p.pending = false;
    for (var s = 0; s < SLOTS; s++) p.seesId[s] = 0;
  }

  /** Who sees and is seen in this tick. */
  function rise(room: Room, d: nkruntime.MatchDispatcher, now: number, tick: number): void {
    for (var i = 0; i < room.people.length; i++) {
      var p = room.people[i];
      showNow(room, p, now);
      var here = p.cls >= 0 && p.pose !== null && now >= p.shownFrom && now - p.poseAt < SILENT_MS;
      var up = here && p.listsOk;
      if (up === p.up) continue;
      p.up = up;
      room.dirty = true;
      // Who hides or falls silent gets nothing more. Who still plays has to see the others go.
      if (here && p.known.length) {
        var gone: number[] = [];
        for (var k = 0; k < p.known.length; k++) gone.push(p.known[k].slot);
        send(d, OP.NEAR, '{"t":' + room.clock + ',"del":[' + gone.join(",") + "]}", [p.who]);
      }
      blind(p);
      p.needAll = up;
      p.movesTick = tick - 1;
    }
  }

  function sortIntoCells(room: Room): void {
    room.cells = {};
    for (var i = 0; i < room.people.length; i++) {
      var p = room.people[i];
      if (!p.up) continue;
      var cell = room.cells[p.cell];
      if (cell) cell.push(p);
      else room.cells[p.cell] = [p];
    }
  }

  function byDistance(a: Person, b: Person): number {
    return a.far - b.far;
  }

  /** Who came near or left, as this person is told. "" when there is nothing to tell. */
  function near(room: Room, me: Person): string {
    var stamp = ++room.stamp;
    var stay: Person[] = [];
    var fresh: Person[] = [];
    var own = false;
    for (var x = -ROW; x <= ROW; x += ROW) {
      for (var z = -1; z <= 1; z++) {
        var cell = room.cells[me.cell + x + z];
        if (!cell) continue;
        for (var i = 0; i < cell.length; i++) {
          var p = cell[i];
          if (p === me) continue;
          var sees = allowed(me, p);
          // The cell's message holds everyone who shows themselves to all, and nobody else.
          if (sees !== (p.show === 0)) own = true;
          if (!sees) continue;
          p.stamp = stamp;
          if (me.seesId[p.slot] === p.id && me.seesName[p.slot] === (me.rel[p.slot] === FRIEND ? p.name : "")) stay.push(p);
          else fresh.push(p);
        }
      }
    }
    var gone: number[] = [];
    for (var k = 0; k < me.known.length; k++) {
      if (me.known[k].stamp === stamp) continue;
      gone.push(me.known[k].slot);
      me.seesId[me.known[k].slot] = 0;
    }
    if (fresh.length > 1) {
      var from = me.pose as number[];
      for (var f = 0; f < fresh.length; f++) {
        var at = fresh[f].pose as number[];
        fresh[f].far = (at[0] - from[0]) * (at[0] - from[0]) + (at[1] - from[1]) * (at[1] - from[1]) + (at[2] - from[2]) * (at[2] - from[2]);
      }
      fresh.sort(byDistance);
    }
    var entries: string[] = [];
    for (var n = 0; n < fresh.length; n++) {
      var one = fresh[n];
      if (n < ADD_MAX) {
        var name = me.rel[one.slot] === FRIEND ? one.name : "";
        me.seesId[one.slot] = one.id;
        me.seesName[one.slot] = name;
        entries.push(
          '{"s":' + one.slot + ',"u":"' + one.userId + '","c":' + one.cls + ',"p":[' + (one.pose as number[]).join(",") + "]"
            + (name ? ',"n":' + JSON.stringify(name) : "") + "}",
        );
        stay.push(one);
      } else if (me.seesId[one.slot] === one.id) stay.push(one); // Known already. Only the name waits.
    }
    me.known = stay;
    me.pending = fresh.length > ADD_MAX;
    me.own = own || me.pending;
    if (!me.needAll && !gone.length && !entries.length) return "";
    var text = '{"t":' + room.clock;
    if (me.needAll) text += ',"all":1';
    if (entries.length) text += ',"add":[' + entries.join(",") + "]";
    if (gone.length) text += ',"del":[' + gone.join(",") + "]";
    me.needAll = false;
    return text + "}";
  }

  function sendNear(room: Room, d: nkruntime.MatchDispatcher): void {
    var all = room.dirty;
    if (all) sortIntoCells(room);
    room.dirty = false;
    for (var i = 0; i < room.people.length; i++) {
      var p = room.people[i];
      if (!p.up || (!all && !p.pending)) continue;
      var text = near(room, p);
      if (text) send(d, OP.NEAR, text, [p.who]);
    }
  }

  // ---------------------------------------------------------------- where they go

  function sendMoves(room: Room, d: nkruntime.MatchDispatcher, tick: number): void {
    var start = '{"t":' + room.clock + ',"p":[';
    var slowTick = tick % 5 === 0 || tick % 5 === 2;
    var shared: { [cell: number]: Person[] } = {};
    for (var i = 0; i < room.people.length; i++) {
      var me = room.people[i];
      if (!me.up || (me.slow && !slowTick)) continue;
      var since = me.movesTick;
      me.movesTick = tick;
      if (!me.known.length) continue;
      if (!me.own && !me.slow && since === tick - 1) {
        if (shared[me.cell]) shared[me.cell].push(me);
        else shared[me.cell] = [me];
        continue;
      }
      var rows: string[] = [];
      for (var k = 0; k < me.known.length; k++) if (me.known[k].movedTick > since) rows.push(me.known[k].row);
      if (rows.length) send(d, OP.MOVES, start + rows.join(",") + "]}", [me.who]);
    }
    for (var key in shared) sendCell(room, d, tick, start, Number(key), shared[key]);
  }

  /** One message for everybody in a cell who sees all of the open people around it, and only them. */
  function sendCell(room: Room, d: nkruntime.MatchDispatcher, tick: number, start: string, cell: number, readers: Person[]): void {
    var rows: string[] = [];
    var last: Person | null = null;
    for (var x = -ROW; x <= ROW; x += ROW) {
      for (var z = -1; z <= 1; z++) {
        var people = room.cells[cell + x + z];
        if (!people) continue;
        for (var i = 0; i < people.length; i++) {
          if (people[i].movedTick !== tick || people[i].show !== 0) continue;
          last = people[i];
          rows.push(last.row);
        }
      }
    }
    if (!last) return;
    var to: nkruntime.Presence[] = [];
    // Nobody needs a message with only their own row.
    for (var r = 0; r < readers.length; r++) if (rows.length > 1 || readers[r] !== last) to.push(readers[r].who);
    send(d, OP.MOVES, start + rows.join(",") + "]}", to);
  }

  function sendGreets(room: Room, d: nkruntime.MatchDispatcher, greets: Greet[], now: number): void {
    for (var i = 0; i < greets.length; i++) {
      // Who hides or has just left was shown nobody.
      var from = greets[i].from;
      var to = room.bySlot[greets[i].to];
      if (!to || from.seesId[to.slot] !== to.id || now - from.greetAt < GREET_MS) continue;
      from.greetAt = now;
      if (from.muted) continue;
      var others: nkruntime.Presence[] = [];
      for (var p = 0; p < room.people.length; p++) {
        var one = room.people[p];
        if (one !== to && one.seesId[from.slot] === from.id) others.push(one.who);
      }
      if (to.seesId[from.slot] === from.id) send(d, OP.GREETED, '{"from":' + from.slot + ',"to":' + to.slot + "}", [to.who]);
      send(d, OP.GREETED, '{"from":' + from.slot + "}", others);
    }
  }

  function sendIdleAway(room: Room, nk: nkruntime.Nakama, d: nkruntime.MatchDispatcher, now: number): void {
    for (var i = room.people.length - 1; i >= 0; i--) if (now - room.people[i].aliveAt >= IDLE_MS) out(room, nk, d, room.people[i], "idle");
  }

  function tickRoom(room: Room, nk: nkruntime.Nakama, logger: nkruntime.Logger, d: nkruntime.MatchDispatcher, tick: number, messages: nkruntime.MatchMessage[]): void {
    var now = room.clock;
    sendFloodAway(room, nk, logger, d, messages, now);
    var greets = read(room, nk, messages, now, tick);
    sendIdleAway(room, nk, d, now);
    check(room, nk, logger, d, now);
    rise(room, d, now, tick);
    sendNear(room, d);
    sendMoves(room, d, tick);
    sendGreets(room, d, greets, now);
    relabel(room, d);
  }

  // ---------------------------------------------------------------- the match
  // No handler may throw: Nakama would stop the room and close the socket of everyone in it.

  function problem(logger: nkruntime.Logger, where: string, e: unknown): void {
    logger.error("open world: " + where + " failed " + String((e as Error | null) && (e as Error).stack ? (e as Error).stack : e).slice(0, 500));
  }

  function time(room: Room, logger: nkruntime.Logger, ms: number): void {
    var t = room.timing;
    t.n++;
    t.total += ms;
    t.worst = Math.max(t.worst, ms);
    if (t.n < TIMING_TICKS) return;
    logger.info("open world " + room.shard + ": " + room.people.length + " players, loop avg " + (t.total / t.n).toFixed(1) + " ms, worst " + t.worst + " ms");
    room.timing = { n: 0, total: 0, worst: 0 };
  }

  /** Is this game session still open? Throws when that cannot be read. */
  function sessionOpen(nk: nkruntime.Nakama, userId: string, sid: string): boolean {
    if (!UUID.test(sid)) return false;
    var rows = nk.sqlQuery("SELECT 1 AS open FROM game.game_session WHERE session_id = $1::uuid AND user_id = $2::uuid AND state = 'open'", [sid, userId]);
    return !!(rows && rows.length);
  }

  /** "" when they may join, or the reason why not. */
  function verdict(room: Room, ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, presence: nkruntime.Presence, metadata: { [key: string]: unknown }): string {
    var userId = presence.userId;
    var vars = ctx.vars || {};
    var sid = String(vars.sid || "").toLowerCase();
    if (!UUID.test(userId)) return "unauthorized";
    if (vars.scope !== "game") return "wrong_scope";
    if (vars.game !== SprotoOpenWorld.GAME_ID) return "wrong_game";
    try {
      if (nk.localcacheGet(floodKey(userId))) return "try_later";
      if (!sessionOpen(nk, userId, sid)) return "session_closed";
      if (!metadata || metadata.v !== String(VERSION)) return "version_mismatch";
      if (!flagsOn(nk, logger, userId)) return "unsupported";
    } catch (e) {
      logger.warn("open world: join not decided " + String(e).slice(0, 200));
      return "try_later";
    }
    var taken = room.people.length;
    var expected: Ids = {};
    for (var key in room.coming) {
      var one = room.coming[key];
      if (one.until <= room.clock) delete room.coming[key];
      else if (!room.byUser[one.userId] && !expected[one.userId]) {
        expected[one.userId] = true;
        taken++;
      }
    }
    if (!room.byUser[userId] && !expected[userId] && taken >= MAX) return "full";
    room.coming[presence.sessionId] = { userId: userId, sid: sid, until: room.clock + SEAT_MS };
    return "";
  }

  function join(room: Room, nk: nkruntime.Nakama, d: nkruntime.MatchDispatcher, presence: nkruntime.Presence): void {
    var coming = room.coming[presence.sessionId];
    delete room.coming[presence.sessionId];
    var old = room.byUser[presence.userId];
    // They took longer than their place was held for, and somebody else has asked since.
    if (!coming) {
      put(d, presence, "full");
      return;
    }
    if (old) {
      remove(room, old, room.clock);
      put(d, old.who, "replaced");
    }
    var person = add(room, presence, coming.sid, room.clock);
    notePlace(room, nk, person.userId);
    send(d, OP.HELLO, JSON.stringify({ v: VERSION, you: person.slot }), [person.who]);
  }

  export var handler: nkruntime.MatchHandler<State> = {
    matchInit: function (ctx, _logger, _nk, params) {
      var n = Number(params && params.shard);
      var shard = isFinite(n) && n >= 1 ? Math.floor(n) : 1;
      var room = makeRoom(ctx.matchId || "", shard);
      all()[room.matchId] = room;
      return { state: { shard: shard }, tickRate: TICK_RATE, label: room.label };
    },

    matchJoinAttempt: function (ctx, logger, nk, _d, _tick, state, presence, metadata) {
      var reason = "try_later";
      try {
        var room = all()[ctx.matchId || ""];
        if (room) {
          tell(room, false);
          reason = verdict(room, ctx, logger, nk, presence, metadata);
        }
      } catch (e) {
        problem(logger, "join attempt", e);
      }
      return reason ? { state: state, accept: false, rejectMessage: reason } : { state: state, accept: true };
    },

    matchJoin: function (ctx, logger, nk, d, _tick, state, presences) {
      try {
        var room = all()[ctx.matchId || ""];
        if (room) {
          tell(room, false);
          for (var i = 0; i < presences.length; i++) join(room, nk, d, presences[i]);
          relabel(room, d);
        }
      } catch (e) {
        problem(logger, "join", e);
      }
      return { state: state };
    },

    matchLeave: function (ctx, logger, nk, d, _tick, state, presences) {
      try {
        var room = all()[ctx.matchId || ""];
        if (room) {
          tell(room, false);
          for (var i = 0; i < presences.length; i++) {
            var person = room.byUser[presences[i].userId];
            // A connection that was replaced leaves too. The new one stays.
            if (!person || person.who.sessionId !== presences[i].sessionId) continue;
            remove(room, person, room.clock);
            forgetPlace(room, nk, person.userId);
          }
          relabel(room, d);
        }
      } catch (e) {
        problem(logger, "leave", e);
      }
      return { state: state };
    },

    matchLoop: function (ctx, logger, nk, d, tick, state, messages) {
      var room = all()[ctx.matchId || ""];
      if (!room) return null;
      var started = Date.now();
      tell(room, true);
      // The page tells its settings once, as soon as its join is answered. Nobody is seen without them.
      var people = room.byUser;
      messages = EarlyMessages.sort(nk, room, messages, tick, OP.SETTINGS, function (id) { return people[id] ? people[id].who : null; });
      if (!room.people.length) {
        for (var key in room.coming) if (room.coming[key].until <= room.clock) delete room.coming[key];
        if (room.clock - room.emptyAt >= EMPTY_MS && !Object.keys(room.coming).length) {
          delete all()[room.matchId];
          return null;
        }
        return { state: state };
      }
      try {
        tickRoom(room, nk, logger, d, tick, messages);
      } catch (e) {
        if (room.clock - room.failedAt >= LOG_MS) {
          room.failedAt = room.clock;
          problem(logger, "tick", e);
        }
        // Some have this tick's messages and some do not, so everyone starts again from nothing.
        for (var i = 0; i < room.people.length; i++) {
          room.people[i].up = false;
          blind(room.people[i]);
        }
        room.dirty = true;
      }
      time(room, logger, Date.now() - started);
      return { state: state };
    },

    matchTerminate: function (ctx, logger, _nk, d, _tick, _state) {
      try {
        var room = all()[ctx.matchId || ""];
        delete all()[ctx.matchId || ""];
        var everyone: nkruntime.Presence[] = [];
        for (var i = 0; room && i < room.people.length; i++) everyone.push(room.people[i].who);
        // Nakama closes the match without a word to the players.
        send(d, OP.OUT, JSON.stringify({ v: VERSION, reason: "restart" }), everyone);
      } catch (e) {
        problem(logger, "terminate", e);
      }
      return null;
    },

    matchSignal: function (_ctx, _logger, _nk, _d, _tick, state, _data) {
      return { state: state, data: "" };
    },
  };

  // ---------------------------------------------------------------- openworld.join

  /** Is there a place, or room for one more room? */
  function hasRoom(nk: nkruntime.Nakama): boolean {
    var listed: Ids = {};
    var count = 0;
    var rows = nk.matchList(1000, true, null, null, null, "+label.kind:" + KIND) || [];
    for (var i = 0; i < rows.length; i++) {
      listed[rows[i].matchId] = true;
      count++;
      if (rows[i].size < SOFT_MAX && (rows[i].label || "").indexOf('"open":true') >= 0) return true;
    }
    // Rooms from the last seconds, which Nakama does not list yet (HubShards.place).
    var kept = nk.localcacheGet("shards:recent:" + KIND);
    var recent = (typeof kept === "string" && kept ? JSON.parse(kept) : []) as { id: string; at: number; placed: number }[];
    for (var r = 0; r < recent.length; r++) {
      if (listed[recent[r].id] || Date.now() - recent[r].at >= HubShards.RECENT_MS) continue;
      count++;
      if (recent[r].placed < SOFT_MAX) return true;
    }
    return count < MAX_ROOMS;
  }

  export var rpcJoin = SocialCall.serve({ rpc: "openworld.join", flag: "social_friends", scope: "game", limit: 6 }, function (call) {
    if (!whole(call.body.v)) throw SocialCall.refuse("bad_json");
    if (!flagsOn(call.nk, call.logger, call.who.userId)) throw SocialCall.refuse("unsupported");
    if (call.who.game !== SprotoOpenWorld.GAME_ID) throw SocialCall.refuse("wrong_game");
    if (call.body.v !== VERSION) throw SocialCall.refuse("version_mismatch", { want: VERSION });
    // Who still stands in a room goes there, also when it is full, so that a second tab replaces the first.
    var stands = call.nk.localcacheGet(placeKey(call.who.userId));
    if (typeof stands === "string" && stands && call.nk.matchGet(stands)) return { matchId: stands, v: VERSION };
    if (!hasRoom(call.nk)) throw SocialCall.refuse("rooms_full");
    var placed = HubShards.place(call.nk, call.logger, { module: KIND, kind: KIND, max: MAX, softMax: SOFT_MAX });
    return { matchId: placed.matchId, v: VERSION };
  });
}

// Nakama finds handlers by the name of a top-level function.
function openWorldInit(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, params: { [key: string]: unknown }) {
  return OpenWorldRoom.handler.matchInit(ctx, logger, nk, params);
}
function openWorldJoinAttempt(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, d: nkruntime.MatchDispatcher, tick: number, state: OpenWorldRoom.State, presence: nkruntime.Presence, metadata: { [key: string]: unknown }) {
  return OpenWorldRoom.handler.matchJoinAttempt(ctx, logger, nk, d, tick, state, presence, metadata);
}
function openWorldJoin(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, d: nkruntime.MatchDispatcher, tick: number, state: OpenWorldRoom.State, presences: nkruntime.Presence[]) {
  return OpenWorldRoom.handler.matchJoin(ctx, logger, nk, d, tick, state, presences);
}
function openWorldLeave(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, d: nkruntime.MatchDispatcher, tick: number, state: OpenWorldRoom.State, presences: nkruntime.Presence[]) {
  return OpenWorldRoom.handler.matchLeave(ctx, logger, nk, d, tick, state, presences);
}
function openWorldLoop(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, d: nkruntime.MatchDispatcher, tick: number, state: OpenWorldRoom.State, messages: nkruntime.MatchMessage[]) {
  return OpenWorldRoom.handler.matchLoop(ctx, logger, nk, d, tick, state, messages);
}
function openWorldTerminate(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, d: nkruntime.MatchDispatcher, tick: number, state: OpenWorldRoom.State, grace: number) {
  return OpenWorldRoom.handler.matchTerminate(ctx, logger, nk, d, tick, state, grace);
}
function openWorldSignal(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, d: nkruntime.MatchDispatcher, tick: number, state: OpenWorldRoom.State, data: string) {
  return OpenWorldRoom.handler.matchSignal(ctx, logger, nk, d, tick, state, data);
}
function rpcOpenworldJoin(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return HubRpc.guard(OpenWorldRoom.rpcJoin as nkruntime.RpcFunction, ctx, logger, nk, payload) as string;
}
