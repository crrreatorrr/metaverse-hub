// The launch checklist's load test: players in the plaza, in The People's Bitcoin worlds, in Coop
// Battle matches and in solo games at the same time. How to run and read it: docs/operations/load-test.md.
//   NAKAMA_SERVER_KEY=... npm run load:mixed -- --url https://<host> --test-server <host>
// Only for a temporary test server or a stack on this computer. Bots leave accounts behind: never the live server.
// Exit code: 0 passed, 1 not passed or ended early, 2 refused to start.
import { NAKAMA_URL } from './require-target';
import { botClient, guestDeviceId, pct } from './bots';
import { errorShare, Meter, PASS, STOP, verdict, type Ran, type Row } from './meter';
import { buildPlan, OptionError, parseOptions, PART_NAME, PARTS, phaseAt, total, USAGE, type LoadOptions, type Part } from './plan';
import { COOP, coopTeam, pbPlayer, plazaPlayer, Player, reasonOf, soloPlayer, Stop, type Field } from './players';
import { compare, rehearse, RewardBook } from './rewards';
import { isThisComputer } from './target';

const REQUEST_TIMEOUT_MS = 10_000;

function refuse(message: string): never {
  console.error(message);
  process.exit(2);
}

function options(): LoadOptions {
  try {
    return parseOptions(process.argv.slice(2));
  } catch (error) {
    if (error instanceof OptionError) refuse(`${error.message}\n\n${USAGE}`);
    throw error;
  }
}

function serverKey(): string {
  const key = process.env.NAKAMA_SERVER_KEY;
  if (key) return key;
  if (isThisComputer(new URL(NAKAMA_URL))) return 'defaultkey';
  refuse("NAKAMA_SERVER_KEY is not set. Take it from the test server's deploy/.env.");
}

const opts = options();
const plan = buildPlan(opts);
const client = botClient(NAKAMA_URL, serverKey(), REQUEST_TIMEOUT_MS);

const clock = (ms: number): string => {
  const s = Math.round(ms / 1000);
  if (s < 120) return `${s} s`;
  return s < 7200 ? `${Math.round(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
};
const say = (text: string): void => console.log(`${new Date().toISOString().slice(11, 19)} ${text}`);

/** One guest before the crowd: a wrong address or key ends here, not after hundreds of errors. */
async function tryOnce(): Promise<void> {
  try {
    const { token } = await client.authenticateDevice(guestDeviceId());
    await client.rpc('tickets.balances', {}, { token });
  } catch (error) {
    refuse(`${NAKAMA_URL} does not answer as a hub: ${reasonOf(error)}. Check the address and NAKAMA_SERVER_KEY.`);
  }
}

/** How late this computer's own timers run. A busy one makes every answer look slow. */
function watchOwnDelay(): () => number {
  const late: number[] = [];
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    late.push(Math.max(0, now - last - 100));
    last = now;
  }, 100);
  return () => {
    clearInterval(timer);
    return pct(late, 99);
  };
}

const field: Field = {
  url: NAKAMA_URL,
  client,
  meter: new Meter(),
  book: new RewardBook(),
  stop: new Stop(),
  bytes: { down: 0, up: 0 },
  players: [],
  playing: new Set(),
};
const { meter, stop } = field;

const numbers: Record<Part, number> = { plaza: 0, pb: 0, coop: 0, solo: 0 };
function newPlayer(part: Part): Player {
  numbers[part] += 1;
  return new Player(field, part, numbers[part]);
}
const PLAY: Record<Exclude<Part, 'coop'>, (player: Player) => Promise<void>> = { plaza: plazaPlayer, pb: pbPlayer, solo: soloPlayer };

function start(part: Part, size: number): Promise<void> {
  return part === 'coop' ? coopTeam(field, Array.from({ length: size }, () => newPlayer(part))) : PLAY[part](newPlayer(part));
}

// --- the run ---------------------------------------------------------------------------------

const mix = PARTS.filter((part) => opts.players[part]).map((part) => `${opts.players[part]} ${PART_NAME[part]}`).join(', ');
console.log(`Mixed load test against ${NAKAMA_URL}`);
console.log(`${total(opts.players)} players (${mix}): ${clock(opts.rampS * 1000)} to join, ${clock(opts.holdS * 1000)} at that number.`);
if (opts.step && opts.steps) console.log(`Then ${opts.step} more players, ${opts.steps === 1 ? 'once' : `${opts.steps} times`}, for ${clock(opts.stepHoldS * 1000)}${opts.steps === 1 ? '' : ' each'}: up to ${plan.players}.`);
console.log(`At most ${clock(plan.endMs)}; the times below are UTC. Press Ctrl+C once to end early: the bots finish and the wallets are still compared.`);
await tryOnce();

const startedAt = new Date();
const from = performance.now();
const ownDelay = watchOwnDelay();
const running: Promise<void>[] = [];
const starters = plan.starts.map(({ atMs, part, size }) => setTimeout(() => running.push(start(part, size)), atMs));

let pressedAt: number | null = null;
const onSignal = (): void => {
  // The terminal, npm and tsx each pass on one Ctrl+C, so it arrives more than once.
  if (pressedAt !== null && performance.now() - pressedAt < 1000) return;
  if (pressedAt !== null) {
    console.error('Ended at once. The wallets were not compared.');
    process.exit(1);
  }
  pressedAt = performance.now();
  stop.now('you ended it');
  say('Ending early. The bots finish what they are doing; press Ctrl+C again to end at once.');
};
process.on('SIGINT', onSignal);
process.on('SIGTERM', onSignal);

const PLAN_DONE = 'the plan is finished';
const progressMs = Math.min(30_000, Math.max(5000, plan.endMs / 12));
let nextProgress = progressMs;
let shown = '';
while (stop.reason === null) {
  const ms = performance.now() - from;
  const phase = phaseAt(plan, ms);
  meter.phase = phase.name;
  const why = ms >= plan.endMs ? PLAN_DONE : meter.stopReason();
  if (why) {
    stop.now(why);
    break;
  }
  if (phase.name !== shown) say(`${phase.name}: ${phase.joining ? 'going to' : 'at'} ${phase.players} players for ${clock(phase.endMs - phase.startMs)}`);
  shown = phase.name;
  if (ms >= nextProgress) {
    nextProgress += progressMs;
    const now = meter.phaseRow(phase.name);
    say(`${phase.name}: ${field.playing.size} of ${field.players.length} players in place, 95% of answers within ${Math.round(now.p95)} ms, ${now.errors} errors in ${now.answers + now.errors} requests, ${now.lost} lost connections, ${clock(plan.endMs - ms)} left`);
  }
  await stop.sleep(1000);
}
const lastedMs = performance.now() - from;
meter.phase = null;
for (const timer of starters) clearTimeout(timer);
const ownLateMs = ownDelay();
say(`Load stops: ${stop.reason}. The bots finish, then every wallet is read once more.`);

/** Bots that wait for an answer that never comes must not hold up the report. */
const FINISH_MS = 120_000;
await Promise.race([Promise.allSettled(running), new Promise((resolve) => setTimeout(resolve, FINISH_MS))]);

const signedIn = field.players.filter((player) => player.ledger);
const unread: string[] = [];
const queue = [...signedIn];
await Promise.all(Array.from({ length: 10 }, async () => {
  for (let player = queue.shift(); player; player = queue.shift()) {
    for (let i = 1; i <= 3; i += 1) {
      try {
        await player.readWallet();
        break;
      } catch (error) {
        if (i === 3) unread.push(`${player.name}: ${reasonOf(error)}`);
        else await new Promise((resolve) => setTimeout(resolve, 2000 * i));
      }
    }
  }
}));

// --- the report ------------------------------------------------------------------------------

const ledgers = field.book.ledgers;
const findings = compare(ledgers);
const rehearsal = rehearse(ledgers);
const rewards = field.book.rewards;
const ran = plan.phases.filter((phase) => phase.startMs < lastedMs && phase.endMs > phase.startMs);
const whole = (phase: { endMs: number }): boolean => lastedMs >= phase.endMs;

const COLUMNS = ['answers', 'errors', 'p50 ms', 'p95 ms', 'p99 ms'];
function table(title: string, head: string[], rows: string[][]): void {
  if (!rows.length) return;
  const all = [[title, ...head], ...rows];
  const widths = all[0]!.map((_, i) => Math.max(...all.map((cells) => (cells[i] ?? '').length)));
  console.log('');
  for (const cells of all) console.log(cells.map((cell, i) => (i ? cell.padStart(widths[i]!) : cell.padEnd(widths[i]!))).join('  '));
}
const cells = (r: Row): string[] => [String(r.answers), String(r.errors), ...[r.p50, r.p95, r.p99].map((ms) => String(Math.round(ms)))];

table('Request', COLUMNS, meter.kinds().map((r) => [r.kind, ...cells(r)]));
const phases = ran.map((phase) => ({ phase, row: meter.phaseRow(phase.name) }));
table('Part of the test', ['players', ...COLUMNS, 'lost', 'errors %'], phases.map(({ phase, row }) => [
  phase.name + (whole(phase) ? '' : ' (cut short)'), String(phase.players), ...cells(row), String(row.lost), (errorShare(row) * 100).toFixed(2),
]));
table('Inside running matches (waits for the next turn, no limit here)', ['answers', 'p50 ms', 'p95 ms', 'p99 ms'],
  meter.worlds().map((r) => [r.kind, String(r.answers), ...[r.p50, r.p95, r.p99].map((ms) => String(Math.round(ms)))]));

const list = (title: string, lines: string[], most = 40): void => {
  if (!lines.length) return;
  console.log(`\n${title}`);
  for (const line of lines.slice(0, most)) console.log(`  ${line}`);
  if (lines.length > most) console.log(`  and ${lines.length - most} more`);
};
const counts = (rows: Iterable<[string, number]>): string[] => [...rows].sort((a, b) => b[1] - a[1]).map(([what, n]) => `${n} x ${what}`);
list('Errors', counts(meter.reasons));
list(`Lost connections (${meter.reconnected} came back by themselves)`, counts(meter.lostBy));
list('Not errors, for your information', counts(meter.noted()));

console.log(`\nRewards: ${rewards.length} earned by ${ledgers.length} bots, ${rewards.reduce((sum, r) => sum + r.amount, 0)} Tickets. ${ledgers.length - unread.length} wallets read at the end.`);
for (const game of new Set(rewards.map((r) => r.game))) {
  const own = rewards.filter((r) => r.game === game);
  console.log(`  ${game}: ${own.length} ${own.length === 1 ? 'reward' : 'rewards'}, ${own.reduce((sum, r) => sum + r.amount, 0)} Tickets`);
}
if (opts.players.coop && !rewards.some((r) => r.game === COOP)) {
  console.log('  Coop Battle: no boss fell, so this run says nothing about its rewards. The first one takes a team about 7 minutes.');
}
for (const f of findings) {
  const about = f.keys.length ? ` [${f.sure ? '' : 'one or more of: '}${f.keys.join('; ')}]` : '';
  console.log(`  ${f.kind.toUpperCase()}  ${f.bot} (account ${f.userId}), ${f.game}: ${f.text}${about}`);
}
if (!findings.length && rehearsal) console.log('  Every wallet holds exactly what its bot earned.');
list('Wallets that could not be read at the end', unread);
/** Whether anyone in this run can earn a reward. */
const earning = opts.players.solo + opts.players.coop > 0;
const rehearsed = !!rehearsal?.missing && !!rehearsal.double;
if (rehearsal) {
  console.log(rehearsed
    ? '  Tried on a copy of these results: one reward taken away and one paid twice were both named.'
    : '  THE COMPARISON IS BROKEN: it did not name a made-up missing or double reward. Do not trust this result.');
} else {
  console.log(earning ? '  No reward was paid and read back, so this run says nothing about rewards.' : '  Nobody in this run earns rewards: that takes solo games or Coop Battle.');
}

const rewardsOk = (rehearsed || !earning) && !findings.length && !unread.length;
const groups = new Map<number, Ran[]>();
for (const { phase, row } of phases) {
  const one = { name: phase.name, joining: phase.joining, whole: whole(phase), row };
  groups.set(phase.players, [...(groups.get(phase.players) ?? []), one]);
}
const targetSize = total(opts.players);
const passed = verdict(groups.get(targetSize) ?? []).length === 0 && rewardsOk;

console.log(`\nResult from outside, limits: 95% of answers under ${PASS.p95Ms} ms, errors under ${PASS.errorShare * 100}%, no missing or double rewards`);
for (const [players, ran] of groups) {
  const why = verdict(ran);
  // The wallets are read for the whole run, so a wrong reward counts against the target.
  if (players === targetSize && !rewardsOk) why.push('rewards: see above');
  console.log(`  ${players} players: ${why.length ? 'NOT PASSED' : 'passed'}`);
  for (const line of why) console.log(`    ${line}`);
  for (const { name, joining, row } of ran) {
    if (!joining && !row.answers && !row.errors) console.log(`    ${name}: nobody sent a request in this time, only the connections were watched`);
  }
}
console.log(`  Ended after ${clock(lastedMs)}: ${stop.reason}.`);
if (ownLateMs > 50) {
  console.log(`  WARNING: this computer was too busy (its own timers ran ${Math.round(ownLateMs)} ms late). The answer times are not the server's. Use a faster computer, or split the players over two.`);
}

const since = startedAt.toISOString().replace(/\.\d+Z$/, 'Z');
const compose = 'docker compose --env-file deploy/.env -f deploy/compose.yml';
const SERVER = [
  ['Processor and memory, only while the load runs. Pass: processor under 70%. Stop: over 85% for 2 minutes, or memory over 75%. Add the containers up. 100% processor is one core: divide by nproc.', 'nproc; docker stats --no-stream'],
  ["Slow steps. Stop: any 'too slow' line, or a People's Bitcoin 'loop avg' over 180 ms.", `${compose} logs --since ${since} nakama | grep -iE 'loop avg|too slow|error|panic'`],
  ['Database connections, only while the load runs. Stop: over 80.', `${compose} exec -T postgres psql -U postgres -d nakama -Atc "SELECT count(*) FROM pg_stat_activity"`],
] as const;
console.log('\nThis computer cannot see the following. Read it on the test server, as root in /opt/metaverse. The test passes only if these pass too.');
for (const [what, command] of SERVER) console.log(`  ${what}\n    ${command}`);

console.log(`\nMIXED_REPORT ${JSON.stringify({
  target: NAKAMA_URL, startedAt: since, lastedS: Math.round(lastedMs / 1000), ended: stop.reason, players: opts.players, passed,
  phases: phases.map(({ phase, row }) => ({ name: phase.name, players: phase.players, complete: whole(phase), answers: row.answers, errors: row.errors, lost: row.lost, p50: Math.round(row.p50), p95: Math.round(row.p95), p99: Math.round(row.p99) })),
  rewards: { earned: rewards.length, wallets: ledgers.length, unread: unread.length, findings }, ownLateMs: Math.round(ownLateMs), stopRule: STOP,
  megabytes: { down: Math.round(field.bytes.down / 1e6), up: Math.round(field.bytes.up / 1e6) },
})}`);
process.exit(passed ? 0 : 1);
