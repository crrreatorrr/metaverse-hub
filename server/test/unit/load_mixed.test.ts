// The mixed load test (scripts/load/mixed.ts) from start to exit code, against a made-up hub on this
// computer (load_fake_hub.ts). It must pass when all is well, and must not pass when a whole part never
// gets in, when matches are dead, when a boss is not paid for, when an item, a friend or a party goes wrong,
// or when the server stops answering.
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import { ALL_ON, fakeHub, type FakeHub, type Faults } from './load_fake_hub';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

/** What mixed.ts has printed so far, for each case. A case that fails shows it. */
const printed = new AsyncLocalStorage<{ out: string }>();

/**
 * The runs that have not started yet. Only one at a time starts and lets its players join; then it needs little of
 * the computer, and the next one starts next to it. When all started at once, they kept a small computer busy for
 * seconds, just while their players joined, and the reports said, rightly, that the answers took too long.
 */
const waiting: { holdS: number; start: () => void }[] = [];
/** The longest run first: so all of them end at about the same time. */
const startNext = (): void => waiting.sort((a, b) => b.holdS - a.holdS).shift()?.start();

interface Run { code: number | null; out: string; calls: FakeHub['calls'] }
/** What a case may do while mixed.ts runs. `pause` keeps the script from running for so long, as a busy computer does. */
interface Acts { hub: FakeHub; shows: (text: string) => Promise<void>; ctrlC: () => void; pause: (ms: number) => Promise<void> }
/** Runs mixed.ts against its own hub when its turn comes, without solo games unless `args` has some. */
async function run(faults: Faults, args: string, during: (acts: Acts) => Promise<void> = async () => undefined): Promise<Run> {
  await new Promise<void>((start) => waiting.push({ holdS: Number(/--hold (\d+)/.exec(args)![1]), start }));
  const hub = await fakeHub(faults);
  const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/load/mixed.ts', '--url', hub.url, ...args.split(' '), ...(args.includes('--solo') ? [] : ['--solo', '0']), '--steps', '0'], {
    cwd: root, env: { PATH: process.env.PATH, HOME: process.env.HOME }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const own = printed.getStore()!;
  child.stdout.on('data', (chunk) => (own.out += chunk));
  child.stderr.on('data', (chunk) => (own.out += chunk));
  const ended = new Promise<number | null>((done) => child.on('exit', done));
  const tooLong = setTimeout(() => {
    own.out += '\n[mixed.ts did not end within 90 s, so this test ended it]\n';
    child.kill('SIGKILL');
  }, 90_000);
  const shows = async (text: string): Promise<void> => {
    while (!own.out.includes(text) && child.exitCode === null && child.signalCode === null) await new Promise((next) => setTimeout(next, 50));
    assert.ok(own.out.includes(text), `it ended without "${text}"`);
  };
  const pause = async (ms: number): Promise<void> => {
    child.kill('SIGSTOP');
    await new Promise((next) => setTimeout(next, ms));
    child.kill('SIGCONT');
  };
  // All have joined, or the run has ended before that.
  void shows('target: at ').catch(() => undefined).then(startNext);
  try {
    await during({ hub, shows, ctrlC: () => child.kill('SIGINT'), pause });
    return { code: await ended, out: own.out, calls: hub.calls };
  } finally {
    child.kill('SIGKILL');
    clearTimeout(tooLong);
    hub.close();
  }
}

/** The numbers of the report for a script. */
interface Report { kinds: Record<string, { answers: number; errors: number }>; items: { won: number }; friends: { planned: number; made: number; shown: number }; parties: { together: number; apart: number } }
const report = (out: string): Report => JSON.parse(/^MIXED_REPORT (.*)$/m.exec(out)?.[1] ?? assert.fail(out)) as Report;

const cases: Record<string, () => Promise<void>> = {
  // Release 2 is switched off on this hub: the bots leave it out, and the report says so.
  'all is well': async () => {
    const { code, out, calls } = await run({}, '--plaza 3 --pb 3 --coop 2 --ramp 1 --hold 14');
    const line = /Features: progress import on, items OFF on this server, friends OFF on this server, parties OFF on this server$/gm;
    assert.equal(out.match(line)?.length, 2, `at the start and in the result\n${out}`);
    assert.doesNotMatch(out, /^(Items|Friends|Parties):/m, out);
    assert.deepEqual([...calls.keys()].filter((name) => /^(social|friends|party|inventory|loadout)\./.test(name)), []);
    assert.match(out, /8 players: passed/, out);
    assert.equal(code, 0, out);
    assert.match(out, /Every wallet holds exactly what its bot earned/);
    assert.doesNotMatch(out, /no boss fell/);
    // Everyone was there, and times inside the matches are shown for each part of the test.
    assert.match(out, /^target {2,}8 {2,}8 /m, out);
    for (const kind of ['plaza ping', "The People's Bitcoin ping", 'Coop Battle ping']) assert.match(out, new RegExp(`^target: ${kind} +[1-9]\\d* +0 `, 'm'), out);
  },
  // The fake hub refuses whoever asks more often than the real one allows, so this shows that the bots do not.
  'all is well with everything on': async () => {
    const { code, out } = await run({ on: ALL_ON }, '--plaza 2 --pb 1 --coop 2 --solo 3 --ramp 1 --hold 40');
    assert.match(out, /8 players: passed/, out);
    assert.equal(code, 0, out);
    assert.equal(out.match(/Features: progress import on, items on, friends on, parties on, Coop Battle rooms for parties on$/gm)?.length, 1, out);
    const { kinds, items, friends, parties } = report(out);
    // Two plaza players, and the two of the party.
    assert.deepEqual([friends.planned, friends.made, friends.shown], [2, 2, 2], out);
    assert.ok(parties.together >= 1 && !parties.apart, out);
    assert.ok(items.won >= 1, out);
    // Each kind of request has its own line.
    for (const kind of ['social.beat', 'friends.list', 'friends.add', 'inventory.get', 'party.get', 'party.arrival', 'log-in']) {
      assert.ok(kinds[kind]!.answers > 0 && !kinds[kind]!.errors, kind);
      assert.match(out, new RegExp(`^${kind.replace('.', '\\.')} +[1-9]\\d* +0 `, 'm'), out);
    }
    assert.match(out, /Every inventory held each item exactly once/);
  },
  'without friends and parties on a hub that has them': async () => {
    const { code, out, calls } = await run({ on: ALL_ON }, '--without social --plaza 3 --pb 0 --coop 2 --ramp 1 --hold 14');
    assert.match(out, /5 players: passed/, out);
    assert.equal(code, 0, out);
    assert.equal(out.match(/items on, friends LEFT OUT \(--without social\), parties LEFT OUT \(--without social\)$/gm)?.length, 2, out);
    assert.deepEqual([...calls.keys()].filter((name) => /^(social|friends|party)\./.test(name)), []);
    assert.equal(calls.get('account.claim'), 5, 'the same accounts as in a run with friends');
  },
  'this hub opens no rooms for parties': async () => {
    const { code, out } = await run({ on: { ...ALL_ON, rooms: false } }, '--plaza 0 --pb 0 --coop 2 --ramp 1 --hold 30');
    assert.match(out, /parties on, Coop Battle rooms for parties OFF on this server$/m, out);
    assert.match(out, /Parties: no team travelled as one/, out);
    assert.match(out, /2 players: passed/, `the team plays with a room code\n${out}`);
    assert.equal(code, 0, out);
  },
  // The beats, here every 15 s, bring a party together too. Whether its trip ends before the test does, does not matter.
  'no push arrives': async () => {
    const { out, calls } = await run({ on: ALL_ON, deaf: true }, '--plaza 0 --pb 0 --coop 2 --ramp 1 --hold 60');
    assert.ok(calls.get('party.travel')! >= 1, out);
    assert.doesNotMatch(out, /^Errors/m, out);
  },
  'a party ends up in different rooms': async () => {
    const { code, out } = await run({ on: ALL_ON, split: true }, '--plaza 0 --pb 0 --coop 2 --ramp 1 --hold 30');
    assert.match(out, /\d x party trip: the team did not end up in one room \(2 different rooms\)/, out);
    assert.match(out, /2 players: NOT PASSED/, out);
    assert.match(out, /target: parties: \d trips? did not bring the whole team to one room/, out);
    assert.equal(code, 1);
  },
  // The first player has the panel open and must be there first. Asked by the other one with a closed panel, it takes
  // 30 s longer until they are friends, and then the hold ends before both have looked twice.
  'a friend is never shown online': async () => {
    const { code, out } = await run({ on: ALL_ON, hidden: true }, '--plaza 2 --pb 0 --coop 0 --ramp 3 --hold 50');
    assert.match(out, /2 x friends: a friend who is there is shown offline/, 'each of the two');
    assert.match(out, /1 of 1 planned friendships made, 0 of them seen online/, out);
    assert.match(out, /2 players: NOT PASSED/, out);
    assert.match(out, /target: friends: 2 times a friend was not there or shown offline/, out);
    assert.equal(code, 1);
  },
  // The third of three friends has the panel closed. Only the look before the end of the hold shows what it sees.
  'one player sees all its friends offline': async () => {
    const { code, out } = await run({ on: ALL_ON, hidden: 'third' }, '--plaza 3 --pb 0 --coop 0 --ramp 3 --hold 55');
    assert.match(out, /Wrong friends lists\n {2}plaza-3 \(account [\w-]+\): a friend who is there is shown offline\n/, out);
    assert.match(out, /3 players: NOT PASSED/, out);
    assert.match(out, /target: friends: \d times? a friend was not there or shown offline/, out);
    assert.equal(code, 1);
  },
  'too short to say whether anybody becomes friends': async () => {
    const { code, out } = await run({ on: ALL_ON, unfriendly: true }, '--plaza 3 --pb 0 --coop 0 --ramp 1 --hold 12');
    assert.match(out, /Friends: 0 of 3 planned friendships made, 0 of them seen online\.\n {2}For 3 of them no list was read after 150 s with both players there, so this run says nothing about friends\./, out);
    assert.match(out, /3 players: passed/, out);
    assert.equal(code, 0, out);
  },
  'logging in takes long': async () => {
    const { code, out } = await run({ slowLogInMs: 2500 }, '--plaza 2 --pb 0 --coop 0 --ramp 1 --hold 10');
    assert.match(out, /2 players: NOT PASSED\n {4}target: 95% of the answers to account\.claim and log-in took up to 2\d{3} ms, their limit is 2000 ms\n {2}With/, out);
    assert.equal(code, 1);
  },
  // The report names the part of the test in which this computer was busy, and that does not excuse the server.
  'the server is slow, and this computer is busy for a moment too': async () => {
    const { code, out } = await run({ slowMs: 600 }, '--plaza 2 --pb 0 --coop 0 --ramp 3 --hold 14', async ({ shows, pause }) => {
      await shows('target, joining: going to');
      await pause(400);
    });
    assert.match(out, /2 players: NOT PASSED\n {4}target, joining: 95% of answers took up to \d{3,} ms/, out);
    assert.match(out, /WARNING: this computer was too busy\..*\n {4}target, joining: it stood still for up to \d{3,} ms at once\. Also without that time 95% of answers took up to \d{3,} ms, the limit is 250 ms: this computer is not the reason\.$/m, out);
    assert.equal(code, 1);
  },
  'an item is missing after a win': async () => {
    const { code, out } = await run({ on: ALL_ON, items: 'lost' }, '--plaza 0 --pb 0 --coop 0 --solo 1 --ramp 1 --hold 58');
    assert.match(out, /1 x items: \w+ is missing after a win/, out);
    assert.match(out, /1 players: NOT PASSED/, out);
    assert.match(out, /items: \d were missing or there twice/, out);
    assert.equal(code, 1);
  },
  'an item is there twice': async () => {
    const { code, out } = await run({ on: ALL_ON, items: 'double' }, '--plaza 0 --pb 0 --coop 0 --solo 1 --ramp 1 --hold 58');
    assert.match(out, /1 x items: \w+ is there 2 times/, out);
    assert.match(out, /1 players: NOT PASSED/, out);
    assert.match(out, /items: \d were missing or there twice/, out);
    assert.equal(code, 1);
  },
  'a whole part never gets in': async () => {
    const { code, out } = await run({ full: true }, '--plaza 2 --pb 4 --coop 0 --ramp 1 --hold 8');
    assert.match(out, /6 players: NOT PASSED/, out);
    assert.match(out, /target: only 2 of 6 players were in place \(missing: 4 of 4 in The People's Bitcoin\)/, out);
    assert.equal(code, 1);
  },
  // One kind of match in each run: the load stops at the fifth silence, whoever was silent first.
  'the plaza lets players in and then sends nothing': async () => {
    const { code, out } = await run({ mute: true }, '--plaza 3 --pb 0 --coop 0 --ramp 1 --hold 30');
    assert.match(out, /3 players: NOT PASSED/, out);
    assert.match(out, /only 0 of 3 players were in place/, out);
    assert.match(out, /\d x plaza ping: no answer within 5 s/, out);
    assert.match(out, /Load stops: matches stopped answering/, `it does not wait for the end of the plan\n${out}`);
    assert.equal(code, 1);
  },
  "The People's Bitcoin lets players in and then sends nothing": async () => {
    const { code, out } = await run({ mute: true }, '--plaza 0 --pb 3 --coop 0 --ramp 1 --hold 30');
    assert.match(out, /3 players: NOT PASSED/, out);
    assert.match(out, /only 0 of 3 players were in place/, out);
    assert.match(out, /\d x The People's Bitcoin pictures: none for 5 s/, out);
    assert.match(out, /Load stops: matches stopped answering/, `it does not wait for the end of the plan\n${out}`);
    assert.equal(code, 1);
  },
  'a boss falls and the payment fails': async () => {
    const { code, out } = await run({ unpaid: true }, '--plaza 0 --pb 0 --coop 2 --ramp 1 --hold 10');
    assert.match(out, /2 players: NOT PASSED/, out);
    for (const bot of ['coop-1', 'coop-2']) {
      assert.match(out, new RegExp(`UNCLEAR {2}${bot} .*20 Tickets are not in the wallet.*the boss fell, but no receipt came.*boss 01-marina-bront in match coop\\.`), out);
    }
    assert.doesNotMatch(out, /no boss fell|Every wallet holds exactly/);
    assert.equal(code, 1);
  },
  'the server stops answering, and Ctrl+C twice': async () => {
    const { code, out } = await run({}, '--plaza 3 --pb 3 --coop 0 --ramp 1 --hold 60', async ({ hub, shows, ctrlC }) => {
      await shows('target: at 6 players');
      hub.hang();
      await shows('Load stops');
      // The measurements are there at once, before anybody waits for a dead server.
      await shows('Part of the test');
      await shows('Errors');
      ctrlC();
      await shows('Ending early');
      await new Promise((next) => setTimeout(next, 1200));
      ctrlC();
    });
    assert.match(out, /6 players: NOT PASSED/, out);
    assert.match(out, /rewards: the wallets were not compared/, out);
    assert.equal(code, 1);
  },
};

const self = fileURLToPath(import.meta.url);
/** The result of a run is at the end of its report, and what led to it at the start. */
const SHOWN = { start: 6000, end: 14_000 } as const;

/** What the log needs to tell why a case failed: the line that said no, what it wanted, and what mixed.ts printed. */
function failure(name: string, error: unknown, out: string): string {
  const { message, stack = '', generatedMessage, expected, actual } = error as Partial<assert.AssertionError> & Error;
  const source = readFileSync(self, 'utf8').split('\n');
  const after = source.findIndex((line) => line.startsWith('const only = '));
  // Only the calls inside the cases: the message before them can hold the whole report.
  const calls = stack.split('\n').filter((line) => /^ {4}at /.test(line)).map((line) => Number(/load_mixed\.test\.ts:(\d+)/.exec(line)?.[1])).filter((line) => line <= after);
  const said = generatedMessage ? '' : message.replace(out, '').trim();
  const cut = out.length - SHOWN.start - SHOWN.end;
  return [
    `FAILED ${name}`,
    ...calls.map((line) => `  server/test/unit/load_mixed.test.ts:${line}  ${source[line - 1]!.trim()}`),
    ...(said ? [`  ${said}`] : []),
    ...(error instanceof assert.AssertionError ? [`  expected: ${inspect(expected)}`, `  actual: ${actual === out ? 'the output of mixed.ts' : inspect(actual)}`] : []),
    '--- the output of mixed.ts',
    cut > 0 ? `${out.slice(0, SHOWN.start)}\n[... ${cut} characters left out ...]\n${out.slice(-SHOWN.end)}` : out,
    `--- the end of the output for: ${name}`,
  ].join('\n');
}

const only = process.argv[2];
const names = Object.keys(cases).filter((name) => !only || name.includes(only));
// Side by side, each with its own hub.
const ended = names.map((name) => {
  const own = { out: '' };
  return printed.run(own, cases[name]!).then(() => '', (error: unknown) => failure(name, error, own.out));
});
startNext();
const failures = (await Promise.all(ended)).filter(Boolean);
for (const text of failures) console.error(`${text}\n`);
assert.equal(failures.length, 0, `${failures.length} of ${names.length} cases failed, see above`);
console.log('load mixed ok');
