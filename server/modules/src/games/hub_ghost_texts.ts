// The ghost texts of HPOS10I and NOBU, format 1 of both (docs/contracts/ghosts.md). Nothing gets through here that
// the game's own decodeGhost would not read, so a ghost that the hub keeps can be raced. The formats are the games':
// HPOS10I src/ghost/ghost_codec.ts, NOBU src/game/ghostStore.js. A new format there needs a reader here.
// Not asked here: NOBU's shortest time for each trial. The board has it, and no ghost is faster than its row.

namespace HubGhostTexts {
  /** The only format either game has. */
  export var FORMAT = 1;
  /** The longest text each game's own reader takes. */
  export var HPOS_LONGEST = 18788;
  export var NOBU_LONGEST = 44204;

  var HPOS_TEXT = /^HPOSGHOST\|1\|z1_retro_rush_hills:1\|([1-9][0-9]{0,4})\|([0-9a-f]{1,8})\|([A-Za-z0-9+\/]+={0,2})\|([0-9a-f]{1,8})$/;
  var HPOS_TICKS_MAX = 36000;
  var HPOS_BYTES_MAX = 14000;
  /** No point is farther out than this, and no turn has more steps. */
  var HPOS_FAR = 131072;
  var HPOS_LOOKS = 15;
  /** The looks of a fall (jump, spring, hurt, dead), and the pull on them. */
  var HPOS_FALLS = [3, 10, 11, 12];
  var HPOS_PULL = 0.21875;

  /** All that JSON.stringify writes for a NOBU ghost. */
  var NOBU_TEXT = /^\{[A-Za-z0-9+\/=\[\]{}",:.\-]+\}$/;
  var NOBU_STEP = 0.1;
  var NOBU_SLACK = 0.05;
  var NOBU_SAMPLES_MAX = 3001;
  /** Holds, and cuts. */
  var NOBU_LIST_MAX = 64;
  var NOBU_FAR = 10000;

  /** FNV-1a, 32 bits, of the first `length` characters. */
  function checksum(text: string, length: number): string {
    var h = 0x811c9dc5;
    for (var i = 0; i < length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
    return (h >>> 0).toString(16);
  }

  /**
   * True when these are the points of a run of so many ticks. A point: the ticks since the last one, with three
   * flags; the new look and the turn, where flagged; and how far it is from where the last stretch was heading.
   * Past the end every byte is 0, and `at` says so in the last line.
   */
  function hposPoints(bytes: Uint8Array, ticks: number): boolean {
    var at = 0;
    function byte(): number { return bytes[at++] || 0; }
    /** Seven bits a byte, low ones first. NaN when it does not end. */
    function count(): number {
      var v = 0;
      for (var unit = 1; unit <= 2097152; unit *= 128) {
        var b = byte();
        v += (b & 127) * unit;
        if (b < 128) return v;
      }
      return NaN;
    }
    function signed(): number {
      var v = count();
      return v % 2 ? -(v + 1) / 2 : v / 2;
    }
    var t = 0, x = 0, y = 0, turn = 0, look = -1;
    var speedX = 0, speedY = 0, span = 0;
    while (at < bytes.length) {
      var head = count();
      var dt = Math.floor(head / 8);
      var pull = HPOS_FALLS.indexOf(look & 15) >= 0 ? HPOS_PULL * (span + dt) * dt / 2 : 0;
      if (head & 1) look = byte();
      if (head & 2) turn += signed();
      var both = head & 4 ? byte() : -1;
      var dx = Math.round(speedX * dt) + (both < 0 ? signed() : (both >> 4) - 8);
      var dy = Math.round(speedY * dt + pull) + (both < 0 ? signed() : (both & 15) - 8);
      t += dt;
      x += dx;
      y += dy;
      // Asked this way round, a NaN is refused too.
      if (!(dt >= 1 && Math.abs(x) <= HPOS_FAR && Math.abs(y) <= HPOS_FAR && Math.abs(turn) <= HPOS_FAR)) return false;
      // The first point has to say its look: the -1 from before it is refused here.
      if (look > 31 || (look & 15) >= HPOS_LOOKS) return false;
      speedX = dx / dt;
      speedY = dy / dt;
      span = dt;
    }
    return at === bytes.length && t === ticks;
  }

  /** The ticks of a run of Zone 1 Act 1 on this layout, or 0 when the game would not read the text. */
  export function hpos(nk: nkruntime.Nakama, text: string, layout: unknown): number {
    var found = text.length <= HPOS_LONGEST ? HPOS_TEXT.exec(text) : null;
    if (!found || found[2] !== layout || found[4] !== checksum(text, text.length - found[4].length - 1)) return 0;
    var ticks = Number(found[1]);
    if (ticks > HPOS_TICKS_MAX) return 0;
    var bytes: Uint8Array;
    try {
      bytes = new Uint8Array(nk.base64UrlDecode(found[3].replace(/\+/g, "-").replace(/\//g, "_")));
    } catch (_e) {
      return 0;
    }
    return bytes.length <= HPOS_BYTES_MAX && hposPoints(bytes, ticks) ? ticks : 0;
  }

  function isWhole(value: unknown): value is number {
    return typeof value === "number" && isFinite(value) && Math.floor(value) === value;
  }

  function nobuRun(raw: { [key: string]: unknown }, variant: string): number {
    var ms = raw.ms, n = raw.n, o = raw.o, q = raw.q, holds = raw.holds, cuts = raw.cuts, d = raw.d;
    if (raw.v !== FORMAT || raw.variant !== variant || !isWhole(ms) || ms < 1) return 0;
    if (!isWhole(n) || n < 2 || n > NOBU_SAMPLES_MAX) return 0;
    if (!Array.isArray(o) || o.length !== 3) return 0;
    for (var a = 0; a < 3; a++) if (typeof o[a] !== "number" || !(Math.abs(o[a]) <= NOBU_FAR)) return 0;
    if (typeof q !== "number" || !(q > 0 && q <= 0.1)) return 0;

    // The samples cover the clock and its holds. Added up in the game's order: these are fractions.
    var secs = ms / 1000;
    var last = 0;
    if (!Array.isArray(holds) || holds.length > NOBU_LIST_MAX) return 0;
    for (var h = 0; h < holds.length; h++) {
      var hold = holds[h];
      if (!Array.isArray(hold) || !isWhole(hold[0]) || !isWhole(hold[1])) return 0;
      if (hold[0] < last || hold[0] > ms || hold[1] < 0) return 0;
      last = hold[0];
      secs += hold[1] / 1000;
    }
    var spare = (n - 1) * NOBU_STEP - secs;
    if (spare < -NOBU_SLACK || spare > NOBU_STEP + NOBU_SLACK) return 0;

    last = 0;
    if (!Array.isArray(cuts) || cuts.length > NOBU_LIST_MAX) return 0;
    for (var c = 0; c < cuts.length; c++) {
      var cut = cuts[c];
      if (!Array.isArray(cut) || cut.length !== 7) return 0;
      for (var p = 0; p < 7; p++) if (!isWhole(cut[p]) || Math.abs(cut[p]) > NOBU_FAR * 100) return 0;
      if (cut[0] < last || cut[0] / 1000 > (n - 1) * NOBU_STEP + NOBU_SLACK) return 0;
      last = cut[0];
    }
    // Nine bytes a sample are twelve letters, and never a "=".
    return typeof d === "string" && d.length === n * 12 && /^[A-Za-z0-9+\/]+$/.test(d) ? ms : 0;
  }

  /**
   * The ms of a run of this trial, or 0 when the game would not read the text. The text does not name its course.
   * JSON.parse, because the game reads it with that too.
   */
  export function nobu(text: string, variant: string): number {
    if (text.length > NOBU_LONGEST || !NOBU_TEXT.test(text)) return 0;
    try {
      return nobuRun(JSON.parse(text), variant);
    } catch (_e) {
      return 0;
    }
  }
}
