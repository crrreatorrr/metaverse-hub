// What a mixed load test does and when: its options, how many players join in each part, and the
// moment each one starts. Pure, so server/test/unit/load_plan.test.ts can check it without a server.

export const PARTS = ['plaza', 'pb', 'coop', 'solo'] as const;
export type Part = (typeof PARTS)[number];
export type Counts = Record<Part, number>;

export const PART_NAME: Record<Part, string> = {
  plaza: 'plaza',
  pb: "The People's Bitcoin",
  coop: 'Coop Battle',
  solo: 'solo games',
};

/** Players in one Coop Battle match. */
export const COOP_SEATS = 4;

export interface LoadOptions {
  /** Players per part before the steps. */
  players: Counts;
  /** Seconds in which the first players join, evenly. */
  rampS: number;
  /** Seconds at the target number. */
  holdS: number;
  /** Extra players per step, split over the parts like `players`. */
  step: number;
  /** How many steps follow the hold. */
  steps: number;
  /** Seconds at each step's number. */
  stepHoldS: number;
  /** Friends and parties, where the server has them. False: the same players without them. */
  social: boolean;
}

/**
 * The launch checklist's numbers: 300 players for 2 hours, then 100 more at a time. The checklist
 * gives no ramp, no time per step and no last step: 5 minutes, 15 minutes, and up to the 1,000
 * players the docs estimate are choices made here.
 */
export const DEFAULTS: LoadOptions = {
  players: { plaza: 150, pb: 100, coop: 24, solo: 26 },
  rampS: 300,
  holdS: 7200,
  step: 100,
  steps: 7,
  stepHoldS: 900,
  social: true,
};

export class OptionError extends Error {}

export const USAGE = `npm run load:mixed -- --url <address> --test-server <host> [options]
  --plaza <n>      players in the plaza (150)
  --pb <n>         players in The People's Bitcoin worlds (100)
  --coop <n>       players in Coop Battle, four per match (24)
  --solo <n>       players going from the plaza to a solo game and back (26)
  --ramp <time>    time in which they join (5m)
  --hold <time>    time at that number (2h)
  --step <n>       more players per step, in the same mix (100)
  --steps <n>      number of steps after the hold (7)
  --step-hold <time>  time at each step's number (15m)
  --without social  the same players without friends and parties, on a server that has them
A part set to 0 is left out. A time is 90, 90s, 5m or 2h.
--url or NAKAMA_URL is required. --test-server is required unless the address is this computer.
The server key is read from NAKAMA_SERVER_KEY.`;

/** `90`, `90s`, `5m` or `2h` in seconds. */
export function seconds(text: string, flag: string): number {
  const m = /^(\d+(?:\.\d+)?)([smh]?)$/.exec(text.trim());
  if (!m) throw new OptionError(`${flag} "${text}" is not a time. Use 90, 90s, 5m or 2h.`);
  return Number(m[1]) * (m[2] === 'h' ? 3600 : m[2] === 'm' ? 60 : 1);
}

function whole(text: string, flag: string): number {
  if (!/^\d+$/.test(text.trim())) throw new OptionError(`${flag} "${text}" is not a whole number.`);
  return Number(text);
}

/** Reads the command line. A misspelled option is refused: it would run with a default instead. */
export function parseOptions(argv: readonly string[]): LoadOptions {
  const out: LoadOptions = { ...DEFAULTS, players: { ...DEFAULTS.players } };
  const seen = new Set<string>();
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i]!;
    const value = argv[i + 1];
    if (flag === '--server-key') throw new OptionError('Pass the server key as NAKAMA_SERVER_KEY, not as an option: npm prints options.');
    if (value === undefined || value.startsWith('--')) throw new OptionError(`${flag} needs a value.`);
    if (seen.has(flag)) throw new OptionError(`${flag} is given twice.`);
    seen.add(flag);
    const part = PARTS.find((p) => flag === `--${p}`);
    if (part) out.players[part] = whole(value, flag);
    else if (flag === '--ramp') out.rampS = seconds(value, flag);
    else if (flag === '--hold') out.holdS = seconds(value, flag);
    else if (flag === '--step') out.step = whole(value, flag);
    else if (flag === '--steps') out.steps = whole(value, flag);
    else if (flag === '--step-hold') out.stepHoldS = seconds(value, flag);
    else if (flag === '--without') {
      if (value !== 'social') throw new OptionError(`--without "${value}" is not known. Only friends and parties can be left out: --without social.`);
      out.social = false;
    }
    else if (flag !== '--url' && flag !== '--test-server') throw new OptionError(`Unknown option ${flag}.`);
  }
  if (total(out.players) === 0) throw new OptionError('Every part is 0: there is nothing to run.');
  return out;
}

export function total(counts: Counts): number {
  return PARTS.reduce((sum, part) => sum + counts[part], 0);
}

/** `n` players split like `mix`, by largest remainder: the parts always add up to `n`. */
export function split(n: number, mix: Counts): Counts {
  const all = total(mix);
  const out: Counts = { plaza: 0, pb: 0, coop: 0, solo: 0 };
  if (all === 0) return out;
  const rows = PARTS.map((part) => ({ part, exact: (n * mix[part]) / all }));
  for (const row of rows) out[row.part] = Math.floor(row.exact);
  let left = n - total(out);
  for (const row of rows.sort((a, b) => (b.exact % 1) - (a.exact % 1))) {
    if (left <= 0) break;
    out[row.part] += 1;
    left -= 1;
  }
  return out;
}

export interface Phase {
  name: string;
  /** Players once everyone of this phase has joined. */
  players: number;
  startMs: number;
  endMs: number;
  /** True while players are still joining. */
  joining: boolean;
}

/** One bot, or the players of one Coop Battle match, starting together. */
export interface Start { atMs: number; part: Part; size: number }

export interface Plan { phases: Phase[]; starts: Start[]; endMs: number; players: number }

/** Spreads the players over the time, every part evenly, and keeps a coop match's players together. */
function spread(counts: Counts, fromMs: number, lengthMs: number): Start[] {
  const units: { part: Part; size: number; place: number }[] = [];
  for (const part of PARTS) {
    const size = part === 'coop' ? COOP_SEATS : 1;
    const n = Math.ceil(counts[part] / size);
    for (let i = 0; i < n; i += 1) units.push({ part, size: Math.min(size, counts[part] - i * size), place: (i + 0.5) / n });
  }
  units.sort((a, b) => a.place - b.place);
  const all = total(counts);
  let before = 0;
  return units.map(({ part, size }) => {
    const atMs = fromMs + (before / all) * lengthMs;
    before += size;
    return { atMs, part, size };
  });
}

/**
 * Ramp up, hold, then for each step a ramp at the same pace and a hold. A step has the same mix as
 * the first players.
 */
export function buildPlan(options: LoadOptions): Plan {
  const phases: Phase[] = [];
  const starts: Start[] = [];
  const first = total(options.players);
  let at = 0;
  let players = 0;
  const add = (counts: Counts, rampS: number, holdS: number, name: string): void => {
    const n = total(counts);
    starts.push(...spread(counts, at, rampS * 1000));
    players += n;
    phases.push({ name: `${name}, joining`, players, startMs: at, endMs: at + rampS * 1000, joining: true });
    at += rampS * 1000;
    phases.push({ name, players, startMs: at, endMs: at + holdS * 1000, joining: false });
    at += holdS * 1000;
  };
  add(options.players, options.rampS, options.holdS, 'target');
  const more = split(options.step, options.players);
  if (options.step > 0) {
    for (let i = 1; i <= options.steps; i += 1) add(more, (options.rampS * options.step) / first, options.stepHoldS, `step ${i}`);
  }
  return { phases, starts, endMs: at, players };
}

/** The phase a moment belongs to; after the end, the last one. */
export function phaseAt(plan: Plan, ms: number): Phase {
  return plan.phases.find((phase) => ms < phase.endMs) ?? plan.phases[plan.phases.length - 1]!;
}
