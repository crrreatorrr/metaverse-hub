// The mixed load test (scripts/load/mixed.ts) from start to exit code, against a made-up hub on this
// computer (load_fake_hub.ts). It must pass when all is well, and must not pass when a whole part never
// gets in, when matches are dead, when a boss is not paid for, or when the server stops answering.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeHub, type FakeHub, type Faults } from './load_fake_hub';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

interface Run { code: number | null; out: string }
/** Runs mixed.ts against its own hub. `during` may act on the hub and the script while it runs. */
async function run(
  faults: Faults, args: string, during: (hub: FakeHub, shows: (text: string) => Promise<void>, ctrlC: () => void) => Promise<void> = async () => undefined,
): Promise<Run> {
  const hub = await fakeHub(faults);
  const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/load/mixed.ts', '--url', hub.url, ...args.split(' '), '--solo', '0', '--steps', '0'], {
    cwd: root, env: { PATH: process.env.PATH, HOME: process.env.HOME }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (chunk) => (out += chunk));
  child.stderr.on('data', (chunk) => (out += chunk));
  const ended = new Promise<number | null>((done) => child.on('exit', done));
  const tooLong = setTimeout(() => child.kill('SIGKILL'), 90_000);
  const shows = async (text: string): Promise<void> => {
    while (!out.includes(text) && child.exitCode === null && child.signalCode === null) await new Promise((next) => setTimeout(next, 50));
    assert.ok(out.includes(text), `no "${text}" in:\n${out}`);
  };
  try {
    await during(hub, shows, () => child.kill('SIGINT'));
    return { code: await ended, out };
  } finally {
    child.kill('SIGKILL');
    clearTimeout(tooLong);
    hub.close();
  }
}

const cases: Record<string, () => Promise<void>> = {
  'all is well': async () => {
    const { code, out } = await run({}, '--plaza 3 --pb 3 --coop 2 --ramp 1 --hold 14');
    assert.match(out, /8 players: passed/, out);
    assert.equal(code, 0, out);
    assert.match(out, /Every wallet holds exactly what its bot earned/);
    assert.doesNotMatch(out, /no boss fell/);
    // Everyone was there, and times inside the matches are shown for each part of the test.
    assert.match(out, /^target {2,}8 {2,}8 /m, out);
    for (const kind of ['plaza ping', "The People's Bitcoin ping", 'Coop Battle ping']) assert.match(out, new RegExp(`^target: ${kind} +[1-9]\\d* +0 `, 'm'), out);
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
    const { code, out } = await run({ unpaid: true }, '--plaza 0 --pb 0 --coop 2 --ramp 1 --hold 6');
    assert.match(out, /2 players: NOT PASSED/, out);
    for (const bot of ['coop-1', 'coop-2']) {
      assert.match(out, new RegExp(`UNCLEAR {2}${bot} .*20 Tickets are not in the wallet.*the boss fell, but no receipt came.*boss 01-marina-bront in match coop\\.`), out);
    }
    assert.doesNotMatch(out, /no boss fell|Every wallet holds exactly/);
    assert.equal(code, 1);
  },
  'the server stops answering, and Ctrl+C twice': async () => {
    const { code, out } = await run({}, '--plaza 3 --pb 3 --coop 0 --ramp 1 --hold 60', async (hub, shows, ctrlC) => {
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

const only = process.argv[2];
const names = Object.keys(cases).filter((name) => !only || name.includes(only));
// Side by side, each with its own hub. The first one has to be quick to pass, so the others leave it three seconds to start.
const results = await Promise.allSettled(names.map(async (name, i) => {
  if (i) await new Promise((next) => setTimeout(next, 3000));
  await cases[name]!();
}));
results.forEach((result, i) => {
  if (result.status === 'rejected') console.error(`FAILED ${names[i]}\n${String((result.reason as Error).message).slice(0, 4000)}\n`);
});
assert.ok(results.every((result) => result.status === 'fulfilled'), 'mixed.ts did not say what happened');
console.log('load mixed ok');
