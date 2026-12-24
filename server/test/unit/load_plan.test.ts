// The mixed load test's plan (scripts/load/plan.ts): options, ramp, steps.
import assert from 'node:assert/strict';
import { buildPlan, COOP_SEATS, DEFAULTS, OptionError, parseOptions, PARTS, phaseAt, seconds, split, total, type Counts, type LoadOptions, type Plan } from '../../../scripts/load/plan';

const joinedAt = (plan: Plan, ms: number): Counts => {
  const out: Counts = { plaza: 0, pb: 0, coop: 0, solo: 0 };
  for (const start of plan.starts) if (start.atMs <= ms) out[start.part] += start.size;
  return out;
};

// The defaults are the launch checklist's numbers: 300 players for 2 hours, then 100 more at a time.
assert.deepEqual(DEFAULTS.players, { plaza: 150, pb: 100, coop: 24, solo: 26 });
assert.equal(total(DEFAULTS.players), 300);
assert.equal(DEFAULTS.holdS, 2 * 3600);
assert.equal(DEFAULTS.step, 100);
assert.deepEqual(parseOptions([]), DEFAULTS);

// Options.
assert.deepEqual(
  parseOptions(['--url', 'http://127.0.0.1:1', '--test-server', 'x', '--plaza', '5', '--pb', '0', '--coop', '4', '--solo', '3', '--ramp', '20s', '--hold', '1m', '--step', '10', '--steps', '2', '--step-hold', '30']),
  { players: { plaza: 5, pb: 0, coop: 4, solo: 3 }, rampS: 20, holdS: 60, step: 10, steps: 2, stepHoldS: 30, social: true },
);
assert.equal(parseOptions(['--without', 'social']).social, false);
assert.deepEqual(['90', '90s', '1.5m', '2h', '0'].map((text) => seconds(text, '--hold')), [90, 90, 90, 7200, 0]);
const refused = (argv: string[], pattern: RegExp): void => assert.throws(() => parseOptions(argv), (e: unknown) => e instanceof OptionError && pattern.test(e.message));
refused(['--plazza', '5'], /Unknown option --plazza/);
refused(['--plaza'], /needs a value/);
refused(['--plaza', '--pb', '5'], /needs a value/);
refused(['--plaza', '-5'], /whole number/);
refused(['--plaza', '2.5'], /whole number/);
refused(['--hold', '2 days'], /not a time/);
refused(['--pb', '5', '--pb', '6'], /given twice/);
refused(['--plaza', '0', '--pb', '0', '--coop', '0', '--solo', '0'], /nothing to run/);
refused(['--server-key', 'x'], /NAKAMA_SERVER_KEY/);
refused(['--without'], /needs a value/);
refused(['--without', 'items'], /Only friends and parties can be left out/);
// Parsing never changes the defaults.
assert.equal(DEFAULTS.players.plaza, 150);

// A step keeps the mix, and its parts add up.
assert.deepEqual(split(100, DEFAULTS.players), { plaza: 50, pb: 33, coop: 8, solo: 9 });
assert.deepEqual(split(10, { plaza: 0, pb: 5, coop: 0, solo: 0 }), { plaza: 0, pb: 10, coop: 0, solo: 0 });
for (const n of [0, 1, 7, 99, 100, 101]) assert.equal(total(split(n, DEFAULTS.players)), n);

// The default plan: 300 after the ramp, all of them for 2 hours, then 100 more seven times.
const plan = buildPlan(DEFAULTS);
assert.equal(plan.players, 1000);
assert.deepEqual(plan.phases.map((p) => p.players), [300, 300, ...[400, 500, 600, 700, 800, 900, 1000].flatMap((n) => [n, n])]);
const hold = plan.phases[1]!;
assert.deepEqual([hold.name, hold.joining, hold.startMs, hold.endMs], ['target', false, 300_000, 300_000 + 7_200_000]);
assert.deepEqual(joinedAt(plan, hold.startMs), DEFAULTS.players);
assert.equal(total(joinedAt(plan, hold.endMs - 1)), 300, 'nobody joins during the hold');
for (const phase of plan.phases) assert.equal(total(joinedAt(plan, phase.joining ? phase.endMs : phase.startMs)), phase.players, phase.name);
// Phases follow each other without a gap, and the plan ends with the last one.
plan.phases.forEach((phase, i) => assert.equal(phase.startMs, i ? plan.phases[i - 1]!.endMs : 0));
assert.equal(plan.endMs, plan.phases.at(-1)!.endMs);
// A step joins at the first ramp's pace: 100 players in a third of the time of 300.
const step = plan.phases[2]!;
assert.equal(Math.round(step.endMs - step.startMs), 100_000);

// Even ramp: halfway, half of everyone and about half of each part.
const half = joinedAt(plan, 150_000);
assert.ok(Math.abs(total(half) - 150) <= COOP_SEATS + 1, `half in: ${total(half)}`);
for (const part of PARTS) assert.ok(Math.abs(half[part] - DEFAULTS.players[part] / 2) <= COOP_SEATS + 1, `${part}: ${half[part]}`);
assert.ok(plan.starts.every((start, i) => i === 0 || start.atMs >= plan.starts[i - 1]!.atMs), 'starts are in order');

// Coop players start as teams of four; the last team takes the rest.
const small: LoadOptions = { players: { plaza: 0, pb: 0, coop: 6, solo: 0 }, rampS: 10, holdS: 60, step: 0, steps: 3, stepHoldS: 60, social: true };
assert.deepEqual(buildPlan(small).starts.map((s) => [s.part, s.size]), [['coop', 4], ['coop', 2]]);
assert.equal(buildPlan(small).phases.length, 2, 'a step of 0 players is no step');
assert.equal(buildPlan({ ...small, step: 10, steps: 0 }).players, 6);

// A ramp of 0: everyone at once.
const atOnce = buildPlan({ ...small, rampS: 0 });
assert.ok(atOnce.starts.every((s) => s.atMs === 0));
assert.equal(phaseAt(atOnce, 0).joining, false);

assert.equal(phaseAt(plan, 0).name, 'target, joining');
assert.equal(phaseAt(plan, 299_999).name, 'target, joining');
assert.equal(phaseAt(plan, 300_000).name, 'target');
assert.equal(phaseAt(plan, plan.endMs + 1).name, 'step 7');
console.log('load plan ok');
