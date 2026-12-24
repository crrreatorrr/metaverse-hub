// What the hub writes down of an online duel, for the check that plays it again (docs/contracts/result-checks.md).
// The format and its rules are docs/DUEL-CHECK.md in the sproto-duel repo; src/check/record.ts there is the same
// recorder for the game's own tests.
//
// A record lives in a map here and not in the match state, which Nakama copies after every loop (as the rooms of
// racer_match.ts do). It is gone when the match ends. A mistake in here costs the record and never the match.

namespace SprotoRecord {
  export var FORMAT = 1;
  /** Longest record that is kept, as text: what HubChecks.add takes, less 1 KB for all but the frames, pieces and breaks. */
  export var MAX_CHARS = 511 * 1024;
  /** A longer PIECE is not kept. The longest that a page can send is shorter. */
  export var MAX_PIECE_CHARS = 2560;
  /** Pieces have a limit of their own per loop: they never take the place of another message, and none takes theirs. */
  export var MAX_PIECES_PER_TICK = 8;

  /** HubChecks.add takes no other `sim`. */
  var SIM = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
  var DIGITS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  /** The numbers of a frame in the order of their bits: aim x, y and z (cm), facing, move x and z, buttons. The eighth bit is the tick. */
  var FIELDS = [4, 5, 6, 3, 1, 2, 7], BUTTONS = 6;
  /** What the host's page makes of them: it rounds and clamps. */
  var MOST = [50000, 50000, 50000, 65535, 127, 127, 16383], LEAST = [-50000, -50000, -50000, 0, -127, -127, 0];
  /** How many guest ticks back a frame is known again: the page sends each one twice, and the first copy counts. */
  var SEEN = 256;
  /** Most frames under one header. */
  var HEADER_FRAMES = 7;
  /** The highest guest tick there can be. */
  var MAX_TICK = 1e12;
  /**
   * How fast a guest's frames may come: PACE per hub tick (the page makes 2), and SPARE at once after a stall. Ticks
   * that are missing count too, up to GAP in a row. A hub that is behind makes fewer ticks than TICK_RATE while the page
   * goes on: the ticks it is short of, by the clock, are taken off too, each once (caughtUp).
   */
  var PACE = 2.2, SPARE = 120, GAP = 40;
  /** Frame text is collected in pieces of this length, so that a long match is not one long copy per message. */
  var PART_CHARS = 1024;

  export interface Result { winnerSeat: number | null; wins: number[]; rounds: number }
  interface Piece { t: number; n: number; i: string[]; g: number[]; h: string }
  export interface Head { sim: string; seed: number; staffs: string[]; hostSeat: number }

  export interface Recorder {
    head: Head;
    /** Too long, or something went wrong: nothing is kept any more. The guest's frames are still looked at. */
    lost: boolean;
    size: number;
    parts: string[];
    text: string;
    pieces: Piece[];
    broken: number[][];
    /** The guest ticks of the last SEEN ones that have come, each at its place tick % SEEN. */
    seen: number[];
    newest: number;
    /** What came faster than PACE, as of hub tick loadT. */
    load: number;
    loadT: number;
    /** When the match started, and how many of the ticks that the hub was short of have been taken off already. */
    startMs: number;
    short: number;
    /** Hub tick of the last header. The numbers of the last frame in the order of FIELDS, and the guest tick after it. */
    lastT: number;
    last: number[];
    next: number;
  }

  interface Room {
    /** By account: the simulation its page named in HELLO. */
    sims: { [userId: string]: string };
    recorder: Recorder | null;
  }

  // Not at the top level: Nakama freezes what a module holds there.
  let rooms: { [matchId: string]: Room } | null = null;
  /** Kept ready: `end[v]` is digits(v), and `go[v]` the two digits of v when more follow. Two are enough for any change but a tick's. */
  let texts: { end: string[]; go: string[] } | null = null;

  function roomBag(): { [matchId: string]: Room } {
    if (!rooms) rooms = {};
    return rooms;
  }

  /** Tests only: the matches something is kept of. */
  export function kept(): string[] {
    return Object.keys(roomBag());
  }

  // ---------------------------------------------------------------- the way of a record

  /** HELLO: the simulation that this page runs. An older page names none. */
  export function hello(matchId: string, userId: string, sim: unknown): void {
    var bag = roomBag();
    if (typeof sim !== "string" || !SIM.test(sim)) {
      if (bag[matchId]) delete bag[matchId].sims[userId];
      return;
    }
    if (!bag[matchId]) bag[matchId] = { sims: {}, recorder: null };
    bag[matchId].sims[userId] = sim;
  }

  /** START: records the match when the host's page named its simulation and the hub checks matches of these two. */
  export function begin(nk: nkruntime.Nakama, logger: nkruntime.Logger, game: string, matchId: string, players: string[], seed: number, staffs: string[], hostSeat: number): void {
    var room = roomBag()[matchId];
    if (!room) return;
    try {
      var sim = room.sims[players[hostSeat]];
      if (sim && HubChecks.wanted(nk, logger, game, players)) {
        room.recorder = recorder({ sim: sim, seed: seed, staffs: staffs, hostSeat: hostSeat });
        return;
      }
    } catch (e) {
      logger.warn("sproto_arena " + matchId + " is not recorded: " + String(e));
    }
    delete roomBag()[matchId];
  }

  /** The recorder of a match that is being recorded, else null. */
  export function of(matchId: string): Recorder | null {
    var room = roomBag()[matchId];
    return room ? room.recorder : null;
  }

  /** The end of the match, whichever: its place in the map is free again. Returns the recorder for `finish`. */
  export function end(matchId: string): Recorder | null {
    var found = of(matchId);
    delete roomBag()[matchId];
    return found;
  }

  export function recorder(head: Head): Recorder {
    var seen: number[] = [];
    for (var i = 0; i < SEEN; i++) seen.push(-1);
    if (!texts) {
      texts = { end: [], go: [] };
      for (var v = 0; v < 1024; v++) {
        texts.end.push(digits(v));
        texts.go.push(digits(v + 1024).substring(0, 2));
      }
    }
    return {
      head: head, lost: false, size: 0, parts: [], text: "", pieces: [], broken: [], seen: seen, newest: -1, load: 0, loadT: 0, startMs: Date.now(), short: 0,
      lastT: 0, last: [0, 0, 0, 0, 0, 0, 0], next: 0,
    };
  }

  // ---------------------------------------------------------------- what passes through the match

  /**
   * An INPUT of the guest at hub tick t after START. True: its new frames are written down, pass it on. False: none is,
   * so leave it out. The host's page then plays from exactly the frames that are in the record. The guest's page never
   * sends one that is refused, or sends its frames again.
   */
  export function input(r: Recorder, t: number, raw: string): boolean {
    var f: number[] | undefined;
    try {
      var body = JSON.parse(raw) as { t?: unknown; f?: number[] } | null;
      if (body && typeof body.t === "number" && body.t % 1 === 0) f = body.f;
    } catch (_e) {
      return false;
    }
    if (!f || !Array.isArray(f) || !f.length || f.length % 8) return false;
    try {
      return write(r, t, f);
    } catch (_e) {
      lose(r);
      return true;
    }
  }

  // This runs 30 times a second in every recorded match, in an engine that takes every step one by one. So the usual
  // case is written out: few calls, and only what has changed since the frame before is looked at closely.
  function write(r: Recorder, t: number, f: number[]): boolean {
    var seen = r.seen, newest = r.newest, last = r.last.slice(), next = r.next, words = texts!;
    var load = r.load - PACE * (t - r.loadT);
    if (load < 0) load = 0;
    var ticks: number[] = [], out = "", frames = "", under = 0, wait = t - r.lastT;
    for (var i = 0; i < f.length; i += 8) {
      var tick = f[i];
      if (typeof tick !== "number" || tick <= newest - SEEN || tick < 0 || tick > MAX_TICK || tick % 1 !== 0) return false;
      if (tick > newest) {
        load += tick - newest > GAP ? GAP : tick - newest;
        newest = tick;
      } else {
        if (seen[tick % SEEN] === tick) continue;
        load++;
        if (ticks.indexOf(tick) >= 0) continue; // Twice in one message.
      }
      ticks.push(tick);
      // Which numbers are not as in the frame before, and by how much.
      var mask = 0, changes = "", d = 0;
      for (var bit = 0; bit < 7; bit++) {
        var v = f[i + FIELDS[bit]], was = last[bit];
        if (v === was) continue;
        if (typeof v !== "number") return false;
        if (v > MOST[bit] || v < LEAST[bit] || v % 1 !== 0) {
          if (v - v !== 0) return false; // 1e999 is Infinity.
          v = asThePage(bit, v);
          if (v === was) continue;
        }
        last[bit] = v;
        mask += 1 << bit;
        d = v > was ? 2 * (v - was) : 2 * (was - v) - 1;
        changes += d < 1024 ? words.end[d] : words.go[d % 1024] + words.end[d >> 10];
      }
      if (tick !== next) {
        mask += 128;
        changes += digits(tick > next ? 2 * (tick - next) : 2 * (next - tick) - 1);
      }
      next = tick + 1;
      frames += words.end[mask] + changes;
      if (++under === HEADER_FRAMES) {
        out += digits(wait * 8 + under) + frames;
        frames = "";
        under = wait = 0;
      }
    }
    if (load > SPARE) {
      load = caughtUp(r, t, load);
      if (load > SPARE) return false;
    }

    r.newest = newest;
    r.load = load;
    r.loadT = t;
    if (!ticks.length) return true;
    for (var k = 0; k < ticks.length; k++) seen[ticks[k] % SEEN] = ticks[k];
    r.last = last;
    r.next = next;
    r.lastT = t;
    if (under) out += digits(wait * 8 + under) + frames;
    if (r.lost || !grow(r, out.length)) return true;
    r.text += out;
    if (r.text.length >= PART_CHARS) {
      r.parts.push(r.text);
      r.text = "";
    }
    return true;
  }

  /** `load` less what the hub is behind the clock at its tick t. Asked only when there seems to be too much. */
  function caughtUp(r: Recorder, t: number, load: number): number {
    var short = (Date.now() - r.startMs) * SprotoArena.TICK_RATE / 1000 - t;
    if (short <= r.short) return load;
    load -= PACE * (short - r.short);
    if (load <= SPARE) r.short = short;
    return load < 0 ? 0 : load;
  }

  /** A finite number that is not whole or out of range, as the host's page reads it. */
  function asThePage(bit: number, v: number): number {
    if (bit === BUTTONS) return v & 16383;
    if (bit > 2) v = Math.round(v);
    else v = v < 0 ? Math.ceil(v) : Math.floor(v);
    return v > MOST[bit] ? MOST[bit] : v < LEAST[bit] ? LEAST[bit] : v + 0;
  }

  /** A whole number from 0 up, 5 bits per digit, lowest first; 32 is added to every digit but the last. */
  function digits(v: number): string {
    var out = "";
    while (v >= 32) {
      out += DIGITS.charAt(32 + (v % 32));
      v = Math.floor(v / 32);
    }
    return out + DIGITS.charAt(v);
  }

  /** A PIECE from the host's seat. The first copy counts, and one with a lower number than the last is left out. */
  export function piece(r: Recorder, t: number, nk: nkruntime.Nakama, data: string | ArrayBuffer): void {
    if (r.lost) return;
    try {
      var raw = typeof data === "string" ? data : nk.binaryToString(data);
      if (raw.length > MAX_PIECE_CHARS) return;
      var p = JSON.parse(raw) as Piece | null;
      if (!p || typeof p.n !== "number" || !(p.n >= 0) || Math.floor(p.n) !== p.n || typeof p.h !== "string") return;
      if (r.pieces.length && p.n <= r.pieces[r.pieces.length - 1].n) return;
      if (!isList(p.i) || p.i.length !== 2 || typeof p.i[0] !== "string" || typeof p.i[1] !== "string" || !isList(p.g)) return;
      for (var i = 0; i < p.g.length; i++) if (typeof p.g[i] !== "number") return;
      if (grow(r, raw.length + 12)) r.pieces.push({ t: t, n: p.n, i: p.i, g: p.g, h: p.h });
    } catch (_e) {
      // Not the JSON of a piece.
    }
  }

  /** After START: a seat left, or joined again. */
  export function broke(r: Recorder, t: number, seat: number): void {
    if (!r.lost && grow(r, 10)) r.broken.push([seat, t]);
  }

  /** The record of a match that is decided. Null when it grew too long, or when the host's page sent no piece. */
  export function finish(r: Recorder, results: (Result | null)[]): { [key: string]: unknown } | null {
    if (r.lost || !r.pieces.length) return null;
    return {
      format: FORMAT, sim: r.head.sim, seed: r.head.seed, staffs: r.head.staffs, hostSeat: r.head.hostSeat,
      frames: r.parts.join("") + r.text, pieces: r.pieces, broken: r.broken, results: results,
    };
  }

  function isList(x: unknown): x is unknown[] {
    return Object.prototype.toString.call(x) === "[object Array]";
  }

  /** Counts `more` characters. False once the record is too long: then it is given up, and its memory with it. */
  function grow(r: Recorder, more: number): boolean {
    r.size += more;
    if (r.size > MAX_CHARS) lose(r);
    return !r.lost;
  }

  function lose(r: Recorder): void {
    r.lost = true;
    r.parts = [];
    r.text = "";
    r.pieces = [];
    r.broken = [];
  }
}
