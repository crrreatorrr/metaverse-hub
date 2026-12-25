// Ghosts of the best runs on the mock hub (docs/contracts/ghosts.md). The checks and their order are those of
// server/modules/src/games/hub_ghosts.ts, and it reads the texts as hub_ghost_texts.ts there does. Left out: calls
// per minute, and blocks that cannot be read. For a refusal that needs one of those, use `hub.fail`.
import type { FriendState } from '../realtime/types';
import type { SocialFriend } from '../social';
import type { GameId } from '../types';
import { refuse, sized } from './refuse';
import { socialArea } from './social';
import type { MockArea, MockCtx, MockHub, MockHubCore, MockPlayer, MockRpc } from './types';

const FORMAT = 1;
const BODY_MAX = 4096;
const HPOS_LONGEST = 18_788;
const NOBU_LONGEST = 44_204;
/** The longest body of `ghosts.put`. Every other body of an area ends at 8,192 characters (`sized`). */
export const GHOST_BODY_MAX = NOBU_LONGEST + 2048;
const PUT_EVERY_MS = 5000;
const BOARD_ROWS = 50;
const BEST_MAX = 5;
const FRIENDS_MAX = 20;
const HPOS_TICKS_MAX = 36_000;
const HPOS_BYTES_MAX = 14_000;
/** No point is farther out than this, and no turn has more steps. */
const HPOS_FAR = 131_072;
const HPOS_LOOKS = 15;
/** The looks of a fall (jump, spring, hurt, dead), and the pull on them. */
const HPOS_FALLS = [3, 10, 11, 12];
const HPOS_PULL = 0.21875;
const HPOS_TEXT = /^HPOSGHOST\|1\|z1_retro_rush_hills:1\|([1-9]\d{0,4})\|([0-9a-f]{1,8})\|((?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?)\|([0-9a-f]{1,8})$/;
const HPOS_COURSE = /^(?:0|[1-9a-f][0-9a-f]{0,7})$/;
const NOBU_TEXT = /^\{[A-Za-z0-9+/=[\]{}",:.-]+\}$/;
const NOBU_STEP = 0.1;
const NOBU_SLACK = 0.05;
const NOBU_SAMPLES_MAX = 3001;
/** Holds, and cuts. */
const NOBU_LIST_MAX = 64;
const NOBU_FAR = 10_000;
const NOBU_TRIALS = ['1v2', '2v2', '3v2', '4', '6', '5'];

interface Track {
  game: GameId;
  /** `board:variant:`, as src/mock/core.ts names a list. */
  board: string;
  isCourse(value: unknown): boolean;
  /** The time in the text's own header, or 0 when the game would read no ghost of this track and course in it. */
  timeOf(text: string, course: unknown): number;
  onBoard(time: number): number;
}

interface Ghost {
  time: number;
  course: unknown;
  format: number;
  text: string;
}

interface Row {
  userId: string;
  name: string;
  time: number;
}

/** FNV-1a, 32 bits. */
function checksum(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16);
}

/**
 * True when these are the points of a run of so many ticks. A point: the ticks since the last one, with three
 * flags; the new look and the turn, where flagged; and how far it is from where the last stretch was heading.
 * Past the end every byte is 0, and `at` says so in the last line.
 */
function hposPoints(raw: string, ticks: number): boolean {
  let at = 0;
  const byte = (): number => raw.charCodeAt(at++) || 0;
  /** Seven bits a byte, low ones first. NaN when it does not end. */
  const count = (): number => {
    let v = 0;
    for (let unit = 1; unit <= 2_097_152; unit *= 128) {
      const b = byte();
      v += (b & 127) * unit;
      if (b < 128) return v;
    }
    return NaN;
  };
  const signed = (): number => {
    const v = count();
    return v % 2 ? -(v + 1) / 2 : v / 2;
  };
  let [t, x, y, turn, look] = [0, 0, 0, 0, -1];
  let [speedX, speedY, span] = [0, 0, 0];
  while (at < raw.length) {
    const head = count();
    const dt = Math.floor(head / 8);
    const pull = HPOS_FALLS.includes(look & 15) ? (HPOS_PULL * (span + dt) * dt) / 2 : 0;
    if (head & 1) look = byte();
    if (head & 2) turn += signed();
    const both = head & 4 ? byte() : -1;
    const dx = Math.round(speedX * dt) + (both < 0 ? signed() : (both >> 4) - 8);
    const dy = Math.round(speedY * dt + pull) + (both < 0 ? signed() : (both & 15) - 8);
    t += dt;
    x += dx;
    y += dy;
    // Asked this way round, a NaN is refused too, and so is the -1 of a first point without a look.
    if (!(dt >= 1 && Math.abs(x) <= HPOS_FAR && Math.abs(y) <= HPOS_FAR && Math.abs(turn) <= HPOS_FAR)) return false;
    if (look > 31 || (look & 15) >= HPOS_LOOKS) return false;
    [speedX, speedY, span] = [dx / dt, dy / dt, dt];
  }
  return at === raw.length && t === ticks;
}

function hposTicks(text: string, course: unknown): number {
  const [, time, layout, points = '', sum = ''] = (text.length <= HPOS_LONGEST && HPOS_TEXT.exec(text)) || [];
  if (layout === undefined || layout !== course || sum !== checksum(text.slice(0, -sum.length - 1))) return 0;
  const raw = atob(points);
  return Number(time) <= HPOS_TICKS_MAX && raw.length <= HPOS_BYTES_MAX && hposPoints(raw, Number(time)) ? Number(time) : 0;
}

const isWhole = (value: unknown, least: number, most: number): value is number =>
  Number.isInteger(value) && Number(value) >= least && Number(value) <= most;

function nobuMs(raw: Record<string, unknown>, variant: string): number {
  const { ms, n, o, q, holds, cuts, d } = raw;
  if (raw.v !== FORMAT || raw.variant !== variant || !isWhole(ms, 1, Infinity) || !isWhole(n, 2, NOBU_SAMPLES_MAX)) return 0;
  if (!Array.isArray(o) || o.length !== 3 || !o.every((value) => typeof value === 'number' && Math.abs(value) <= NOBU_FAR)) return 0;
  if (typeof q !== 'number' || !(q > 0 && q <= 0.1)) return 0;

  // The samples cover the clock and its holds. Added up in the game's order: these are fractions.
  let secs = ms / 1000;
  let last = 0;
  if (!Array.isArray(holds) || holds.length > NOBU_LIST_MAX) return 0;
  for (const hold of holds as unknown[]) {
    if (!Array.isArray(hold) || !isWhole(hold[0], last, ms) || !isWhole(hold[1], 0, Infinity)) return 0;
    last = hold[0];
    secs += hold[1] / 1000;
  }
  const spare = (n - 1) * NOBU_STEP - secs;
  if (spare < -NOBU_SLACK || spare > NOBU_STEP + NOBU_SLACK) return 0;

  last = 0;
  if (!Array.isArray(cuts) || cuts.length > NOBU_LIST_MAX) return 0;
  for (const cut of cuts as unknown[]) {
    if (!Array.isArray(cut) || cut.length !== 7 || !cut.every((value) => isWhole(value, -NOBU_FAR * 100, NOBU_FAR * 100))) return 0;
    if (cut[0] < last || cut[0] / 1000 > (n - 1) * NOBU_STEP + NOBU_SLACK) return 0;
    last = cut[0];
  }
  // Nine bytes a sample are twelve letters, and never a "=".
  return typeof d === 'string' && d.length === n * 12 && /^[A-Za-z0-9+/]+$/.test(d) ? ms : 0;
}

const hpos = (ranked: boolean): Track => ({
  game: 'hpos10i',
  board: `hpos10i_act_time:${ranked ? '' : 'open'}:`,
  isCourse: (value) => typeof value === 'string' && HPOS_COURSE.test(value),
  timeOf: hposTicks,
  onBoard: (ticks) => Math.round(ticks / 60),
});

const nobu = (variant: string): Track => ({
  game: 'nobu',
  board: `nobu_trial_time:${variant}:`,
  isCourse: (value) => Number.isInteger(value) && Number(value) >= 1 && Number(value) <= 9999,
  timeOf(text) {
    if (text.length > NOBU_LONGEST || !NOBU_TEXT.test(text)) return 0;
    try {
      return nobuMs(JSON.parse(text) as Record<string, unknown>, variant);
    } catch {
      return 0;
    }
  },
  onBoard: (ms) => ms,
});

function trackOf(name: unknown, ranked: boolean): Track | null {
  if (name === 'z1a1') return hpos(ranked);
  return typeof name === 'string' && NOBU_TRIALS.includes(name) ? nobu(name) : null;
}

interface State {
  /** By list and player, like the scores. */
  ghosts: Map<string, Ghost>;
  /** By game and player. */
  puts: Map<string, number>;
}
const state = (hub: MockHubCore): State => hub.state('ghosts', () => ({ ghosts: new Map(), puts: new Map() }));

/** The boards of src/mock/core.ts. Whoever comes first makes that area's state, so it is made whole here too. */
const scores = (hub: MockHubCore): Map<string, number> =>
  hub.state('core', () => ({ keys: new Map(), earnedToday: new Map(), verseToday: new Map(), verseEarned: new Map(), scores: new Map<string, number>(), posts: new Map(), notes: 0 })).scores;

/** The ghost that counts: its player has a row on the board, and it is not faster than that. */
function ghostOf(hub: MockHubCore, track: Track, userId: string): Ghost | null {
  const ghost = state(hub).ghosts.get(track.board + userId);
  const row = scores(hub).get(track.board + userId);
  return ghost && row !== undefined && track.onBoard(ghost.time) >= row ? ghost : null;
}

/** Who stands in this state in a player's own list. The friends area answers it as it answers their plaza. */
function listed(ctx: MockCtx, player: MockPlayer, as: FriendState): string[] {
  const list = socialArea.rpcs['friends.v1']!['friends.list']!;
  const { friends } = list({ ...ctx, player, scope: 'hub', game: null, session: null }, { state: as }) as { friends: SocialFriend[] };
  return friends.map((friend) => friend.userId);
}

function blocked(ctx: MockCtx, other: MockPlayer): boolean {
  return listed(ctx, ctx.player, 3).includes(other.id) || listed(ctx, other, 3).includes(ctx.player.id);
}

/** Names as the hub shows them: letters, digits, space, `_`, `-` and `.`, at most 24. */
const shownName = (player: MockPlayer): string => player.name.replace(/[^A-Za-z0-9 _.-]/g, '').slice(0, 24) || player.id.slice(0, 8);

type Run = (ctx: MockCtx, body: Record<string, unknown>, track: Track) => unknown;

const served = (put: boolean, run: Run): MockRpc => (ctx, body) => {
  if (!ctx.session) throw refuse('wrong_scope');
  if (ctx.session.closedAt !== null) throw refuse('session_closed');
  if (put) {
    if (ctx.player.guest) throw refuse('sign_in_required');
    const { puts } = state(ctx.hub);
    const page = `${ctx.game}:${ctx.player.id}`;
    if (ctx.now - (puts.get(page) ?? -Infinity) < PUT_EVERY_MS) throw refuse('rate_limited');
    puts.set(page, ctx.now);
  }
  sized(body, put ? GHOST_BODY_MAX : BODY_MAX);
  const track = trackOf(body.track, ctx.session.ranked);
  if (!track || track.game !== ctx.game) throw refuse('bad_track');
  if (!track.isCourse(body.course)) throw refuse('bad_json');
  if (!put && !(Number.isInteger(body.format) && Number(body.format) >= 1)) throw refuse('bad_json');
  return run(ctx, body, track);
};

const ghostRpcs: Record<string, MockRpc> = {
  'ghosts.put': served(true, (ctx, body, track) => {
    const { text, course } = body;
    if (typeof text !== 'string' || !text) throw refuse('bad_json');
    const time = track.timeOf(text, course);
    if (!time) throw refuse('bad_ghost');
    const key = track.board + ctx.player.id;
    const row = scores(ctx.hub).get(key);
    if (row === undefined || track.onBoard(time) < row) throw refuse('no_score');
    const old = ghostOf(ctx.hub, track, ctx.player.id);
    if (old && old.course === course && old.format === FORMAT && old.time <= time) return { kept: false, time: old.time };
    state(ctx.hub).ghosts.set(key, { time, course, format: FORMAT, text });
    return { kept: true, time };
  }),

  'ghosts.list': served(false, (ctx, body, track) => {
    const friendIds = ctx.hub.has('friends.v1') ? listed(ctx, ctx.player, 0) : [];
    const board = [...scores(ctx.hub)]
      .filter(([key]) => key.startsWith(track.board))
      .map(([key, value]) => ({ userId: key.slice(track.board.length), value }))
      .sort((a, b) => a.value - b.value || (a.userId < b.userId ? -1 : 1));
    const rows = board.flatMap(({ userId }, place): (Row & { place: number })[] => {
      const player = ctx.hub.find(userId);
      const ghost = ghostOf(ctx.hub, track, userId);
      if (!player || !ghost || ghost.course !== body.course || ghost.format !== body.format || blocked(ctx, player)) return [];
      return [{ userId, name: shownName(player), time: ghost.time, place }];
    });
    const others = rows.filter((row) => row.userId !== ctx.player.id).sort((a, b) => a.time - b.time || (a.userId < b.userId ? -1 : 1));
    const shown = (row: Row): Row => ({ userId: row.userId, name: row.name, time: row.time });
    return {
      mine: rows.filter((row) => row.userId === ctx.player.id).map(shown)[0] ?? null,
      friends: others.filter((row) => friendIds.includes(row.userId)).slice(0, FRIENDS_MAX).map(shown),
      best: others.filter((row) => row.place < BOARD_ROWS).slice(0, BEST_MAX).map(shown),
    };
  }),

  'ghosts.get': served(false, (ctx, body, track) => {
    if (typeof body.userId !== 'string' || !body.userId) throw refuse('bad_json');
    const player = ctx.hub.find(body.userId);
    const ghost = player && !blocked(ctx, player) ? ghostOf(ctx.hub, track, player.id) : null;
    return ghost && ghost.course === body.course && ghost.format === body.format ? { time: ghost.time, text: ghost.text } : { time: null };
  }),
};

export const ghostsArea: MockArea = {
  name: 'ghosts',
  rpcs: { 'ghosts.v1': ghostRpcs },
  switched: ['ghosts.v1'],
  onAdvance(hub) {
    cores.set(hub.realtime, hub);
  },
};

// --- For tests ---

/** The server behind a hub. A test only holds the hub, and `advance` is the call that shows it to every area. */
const cores = new WeakMap<MockHubCore['realtime'], MockHubCore>();

/** One ghost that is there before a test: by track. HPOS10I's stand on the open board. */
export interface GhostGiven {
  course: string | number;
  time: number;
  /** Default 1. */
  format?: number;
  /** Default: a text that no game reads. */
  text?: string;
  /** The player's time on the board. Default: the ghost's own. Null: no row there. */
  board?: number | null;
}

/** Puts ghosts, and the board rows they came with, in place: `{ '<player id>': { '<track>': … } }`. */
export function seedGhosts(hub: MockHub, given: Record<string, Record<string, GhostGiven>>): void {
  hub.advance(0);
  const core = cores.get(hub.realtime)!;
  for (const [id, tracks] of Object.entries(given)) {
    const userId = id === hub.player().id ? id : hub.player(id).id;
    for (const [name, { course, time, format = FORMAT, text = 'ghost', board }] of Object.entries(tracks)) {
      const track = trackOf(name, false);
      if (!track) throw new Error(`The hub has no ghosts for "${name}"`);
      state(core).ghosts.set(track.board + userId, { time, course, format, text });
      if (board !== null) scores(core).set(track.board + userId, board ?? track.onBoard(time));
    }
  }
}
