// Sproto Fighter `sproto_duel`: what a quick, a rematch and a wagered duel do, byte for byte.
//
// sproto_duel_pin.json holds everything the match did in the scenarios below: every message and who
// got it, every kick, log line and database call in order, the label, the join answers and the end.
// It was recorded with the module of commit 688d2262, before duel records and private rooms. A duel
// that is not a room must keep doing exactly that. The one thing left out is the call that writes the
// duel's record (game.fighter_duel_record), which came after it.
//
// The simulation is a stub here, so a new game bundle does not change the file. To record again after
// a change that is meant to be seen: SPROTO_DUEL_PIN=write npx tsx server/test/unit/sproto_duel_pin.test.ts
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadModule, plain, presence, type LoadedModule, type MatchDriver, type Presence } from './harness';

const FILE = fileURLToPath(new URL('./sproto_duel_pin.json', import.meta.url));
const WRITE = process.env.SPROTO_DUEL_PIN === 'write';
const A = '00000000-0000-4000-8000-0000000000a1';
const B = '00000000-0000-4000-8000-0000000000b2';
const C = '00000000-0000-4000-8000-0000000000c3';
const OP = { HELLO: 1, SIGNAL: 3, RELAY: 4, INPUTS: 8, DESYNC: 10 };

type Send = { sender: Presence; opCode: number; data: object | string };
type DuelState = { phase: string; game: string | null; simFrame: number; inputBase: number };

interface Setup {
  /** Seats whose account has no email. */
  guests?: string[];
  /** The wager flag. */
  flag?: 'on' | 'off';
  /** Answers of the wager functions. */
  hold?: object | null;
  settle?: object | null;
  refund?: object | null;
}

class Run {
  readonly events: string[] = [];
  readonly a = presence(A, 'ada', 'socket-a');
  readonly b = presence(B, 'bea <b>', 'socket-b');
  readonly sim: string;
  m!: MatchDriver;

  constructor(readonly mod: LoadedModule, setup: Setup) {
    this.sim = String(mod.global.SPROTO_SIM_VERSION);
    mod.clock!.now = 1_700_000_000_000;
    mod.nk.localcache.clear();
    mod.nk.accounts.clear();
    for (const [id, name] of [[A, 'ada'], [B, 'bea']] as const) {
      mod.nk.accounts.set(id, { user: { userId: id, username: name }, ...(setup.guests?.includes(id) ? {} : { email: `${name}@example.test` }) });
    }
    mod.nk.onSql('FROM game.server_flags', () => [{ result: JSON.stringify({ state: setup.flag ?? 'on', allowlist: [], percent: 0 }) }]);
    const answer = (name: string, value: object | null | undefined, usual: object) =>
      mod.nk.onSql(name, () => (value === null ? [] : [{ r: JSON.stringify(value ?? usual) }]));
    answer('game.sproto_wager_hold', setup.hold, { wagerId: 'w1', status: 'held', stake: 10 });
    answer('game.sproto_wager_settle', setup.settle, { status: 'settled' });
    answer('game.sproto_wager_refund', setup.refund, { status: 'refunded' });
    mod.nk.onSql('game.award_event', () => [{ result: JSON.stringify({ granted_items: ['fighter_duelist_title'] }) }]);
    this.watch();
  }

  /** Everything the module does to the outside, in the order in which it does it. */
  private watch(): void {
    const { nk, logger } = this.mod;
    const lines = logger.lines as unknown as { push: (line: { level: string; message: string }) => number };
    lines.push = (line) => { this.note(`log ${line.level} ${line.message}`); return 0; };
    const calls = nk.sqlCalls as unknown as { push: (call: { sql: string; args: unknown[]; kind: string }) => number };
    calls.push = (call) => {
      if (!call.sql.includes('game.fighter_duel_record')) this.note(`sql ${call.kind} ${call.sql} ${JSON.stringify(call.args)}`);
      return 0;
    };
  }

  note(text: string): void {
    const id = this.m ? this.m.match.matchId : '';
    this.events.push((id ? text.split(id).join('<match>') : text)
      .split(this.sim).join('<sim>')
      .replace(/srv:fighter_duelist_title:[0-9a-f]{16}/, 'srv:fighter_duelist_title:<hash>')
      .replace(/"[0-9a-f]{64}"/, '"<item catalog>"'));
  }

  /** Two tickets meet in the matchmaker. False when no match came of it. */
  meet(wager: string, extra: Record<string, string> = {}): boolean {
    const props = { game: 'sproto-fighter', wager, sim: this.sim, ...extra };
    const make = this.mod.nk.matchCreate as (module: string, params: object) => string;
    let params = '';
    this.mod.nk.matchCreate = (module: string, given: object) => { params = `create ${module} ${JSON.stringify(given)}`; return make(module, given); };
    const id = this.mod.matchmake([{ presence: this.a, properties: props }, { presence: this.b, properties: props }]);
    this.mod.nk.matchCreate = make;
    if (!id) { this.note(`no match ${params}`); return false; }
    this.m = this.mod.driver(id);
    // The log line of the matchmaker came before the id was known here.
    this.events.splice(0, this.events.length, ...this.events.map((line) => line.split(id).join('<match>')));
    this.note(params);
    this.note(`label ${this.m.match.label} rate ${this.m.match.tickRate}`);
    const d = this.m.dispatcher;
    d.broadcasts.push = ((message: { opCode: number; data: string; presences: Presence[] | null; sender: Presence | null; reliable: boolean }) => {
      this.note(`send ${message.opCode} to ${(message.presences ?? []).map((p) => p.sessionId).join()} reliable ${message.reliable} ${message.data}`);
      return 0;
    }) as never;
    d.kicks.push = ((gone: Presence[]) => { this.note(`kick ${gone.map((p) => p.sessionId).join()}`); return 0; }) as never;
    d.labels.push = ((label: string) => { this.note(`relabel ${label}`); return 0; }) as never;
    return true;
  }

  get state(): DuelState { return this.m.state as DuelState; }

  join(...who: Presence[]): void {
    for (const p of who) this.note(`join ${p.sessionId} ${JSON.stringify(plain(this.m.join([p], { vars: { scope: 'hub' } })))}`);
  }

  hello(who: Presence, extra: object = {}): Send {
    return { sender: who, opCode: OP.HELLO, data: { fighter: who.userId === A ? 'rivet' : 'vela', stage: who.userId === A ? 'ranch' : 'docks', sim: this.sim, ...extra } };
  }

  inputs(who: Presence, start: number, masks: number[]): Send { return { sender: who, opCode: OP.INPUTS, data: { start, masks } }; }

  /** Both players arrive and are ready. */
  start(): void {
    this.join(this.a, this.b);
    this.m.loop([this.hello(this.a), this.hello(this.b)]);
  }

  /** Both players send the same number of frames. */
  frames(count: number): void {
    for (let f = 0; f < count && this.state.phase === 'playing'; f += 3) {
      const at = this.state.inputBase;
      this.m.loop([this.inputs(this.a, at, [0, 0, 0]), this.inputs(this.b, at, [0, 0, 0])]);
    }
  }

  health(hp: [number, number]): void {
    const game = JSON.parse(this.state.game!) as { fighters: { hp: number }[] };
    game.fighters.forEach((fighter, seat) => { fighter.hp = hp[seat]!; });
    this.state.game = JSON.stringify(game);
  }

  /** Runs until the match is gone, at most `count` ticks. */
  rest(count: number): void {
    let n = 0;
    while (n < count && this.m.loop([])) n += 1;
    this.note(n < count ? `ended after ${n} ticks` : `still there after ${n} ticks`);
  }

  over(): void {
    this.note(`late join ${JSON.stringify(plain(this.m.joinAttempt(this.a)))}`);
    this.rest(60);
  }
}

type Game = { pinFrame?: number; winner: number | null };

/** The rest of the simulation stays the game's own. Its functions are read-only, so this one goes in front. */
function stepWith(run: Run, step: (game: Game) => void): void {
  run.mod.global.SprotoSim = Object.create(run.mod.global.SprotoSim as object, { step: { value: step } }) as object;
}

/** The simulation of the scenarios: a fight that ends at `frame` with this winner. */
function endsAt(run: Run, frame: number, winner: 0 | 1 | 2): void {
  stepWith(run, (game) => {
    game.pinFrame = (game.pinFrame ?? 0) + 1;
    if (game.pinFrame === frame) game.winner = winner;
  });
}

const scenarios: Record<string, { setup?: Setup; play(run: Run): void }> = {};

for (const [kind, wager] of [['quick', '0'], ['wager', '1']] as const) {
  scenarios[`${kind}: knockout`] = { play(run) { endsAt(run, 90, 0); run.meet(wager); run.start(); run.frames(120); run.over(); } };
  scenarios[`${kind}: double knockout`] = { play(run) { endsAt(run, 45, 2); run.meet(wager); run.start(); run.frames(60); run.over(); } };
  scenarios[`${kind}: time up`] = {
    play(run) {
      endsAt(run, 1e9, 0);
      run.meet(wager);
      run.start();
      const limit = (run.mod.global.SprotoDuel as { FRAME_LIMIT: number }).FRAME_LIMIT;
      run.health([400, 700]);
      run.state.simFrame = limit - 6;
      run.state.inputBase = limit - 6;
      run.frames(12);
      run.over();
    },
  };
  scenarios[`${kind}: the other player leaves`] = {
    play(run) { endsAt(run, 1e9, 0); run.meet(wager); run.start(); run.frames(30); run.m.leave([run.b]); run.rest(300); },
  };
  scenarios[`${kind}: both leave`] = {
    play(run) { endsAt(run, 1e9, 0); run.meet(wager); run.start(); run.frames(30); run.m.leave([run.a, run.b]); run.rest(300); },
  };
  scenarios[`${kind}: the longest fight`] = {
    play(run) { endsAt(run, 1e9, 0); run.meet(wager); run.start(); run.frames(6); run.m.match.tick += 18_000; run.rest(100); },
  };
  scenarios[`${kind}: a flood`] = {
    play(run) {
      endsAt(run, 1e9, 0);
      run.meet(wager);
      run.start();
      run.m.loop(Array.from({ length: 100 }, () => ({ sender: run.b, opCode: 99, data: {} })));
      run.over();
    },
  };
  scenarios[`${kind}: the screens differ`] = {
    play(run) { endsAt(run, 1e9, 0); run.meet(wager); run.start(); run.frames(6); run.m.loop([{ sender: run.a, opCode: OP.DESYNC, data: { frame: 5, local: 1, remote: 2 } }]); run.over(); },
  };
  scenarios[`${kind}: a server stop in the fight`] = {
    play(run) { endsAt(run, 1e9, 0); run.meet(wager); run.start(); run.frames(6); run.m.terminate(10); },
  };
  scenarios[`${kind}: the loop breaks`] = {
    play(run) {
      run.meet(wager);
      run.start();
      stepWith(run, () => { throw new Error('simulation broke'); });
      run.frames(3);
      run.over();
    },
  };
  scenarios[`${kind}: nobody comes`] = { play(run) { run.meet(wager); run.rest(700); } };
  scenarios[`${kind}: only one comes`] = { play(run) { run.meet(wager); run.join(run.a); run.m.loop([run.hello(run.a)]); run.rest(700); } };
  scenarios[`${kind}: one is not ready in time`] = {
    play(run) { run.meet(wager); run.join(run.a, run.b); run.m.loop([run.hello(run.a)]); run.m.ticks(590); run.m.leave([run.b]); run.rest(100); },
  };
}

scenarios['quick: a rematch'] = { play(run) { endsAt(run, 30, 1); run.meet('0', { rematch: '0123456789abcdef' }); run.start(); run.frames(60); run.over(); } };
scenarios['quick: sockets, setup messages and signals'] = {
  play(run) {
    endsAt(run, 1e9, 0);
    run.meet('0');
    run.note(`stranger ${JSON.stringify(plain(run.m.joinAttempt(presence(C, 'cleo', 'socket-c'))))}`);
    run.join(run.a, run.b);
    run.m.loop([{ sender: run.a, opCode: OP.SIGNAL, data: { kind: 'offer' } }]);
    run.m.loop([run.hello(run.a)]);
    run.m.loop([run.hello(run.a, { fighter: 'vela', stage: 'x'.repeat(80) })]);
    for (const signal of ['anything', `admit:${C}`, `drop:${B}`, '']) run.note(`signal ${JSON.stringify(run.m.signal(signal))}`);
    run.m.loop([run.hello(run.b)]);
    run.m.loop([{ sender: run.a, opCode: OP.SIGNAL, data: { kind: 'offer' } }, { sender: run.b, opCode: OP.RELAY, data: 'AQAAAAA=' }]);
    run.frames(9);
    for (const signal of ['anything', `admit:${C}`, `drop:${B}`]) run.note(`signal ${JSON.stringify(run.m.signal(signal))}`);
    // A new socket takes the seat and is told where to go on. A gap in the inputs is answered.
    const again = presence(A, 'ada', 'socket-a2');
    run.join(again);
    run.m.leave([run.a]);
    run.m.loop([run.inputs(again, 60, [0])]);
    run.m.ticks(15);
    run.note(`stranger ${JSON.stringify(plain(run.m.joinAttempt(presence(C, 'cleo', 'socket-c'))))}`);
  },
};
scenarios['quick: another version of the game'] = { play(run) { run.meet('0'); run.join(run.a, run.b); run.m.loop([run.hello(run.a), run.hello(run.b, { sim: 'other' })]); run.over(); } };
scenarios['quick: an unknown fighter'] = { play(run) { run.meet('0'); run.join(run.a, run.b); run.m.loop([run.hello(run.a, { fighter: 'nobody' })]); run.over(); } };
scenarios['quick: a fighter that needs a Relic'] = { play(run) { run.meet('0'); run.join(run.a, run.b); run.m.loop([run.hello(run.a), run.hello(run.b, { fighter: 'captain' })]); run.over(); } };
scenarios['quick: a flood before the start'] = {
  play(run) { run.meet('0'); run.join(run.a); run.m.loop(Array.from({ length: 100 }, () => ({ sender: run.a, opCode: OP.SIGNAL, data: {} }))); run.over(); },
};
scenarios['wager: a guest'] = { setup: { guests: [B] }, play(run) { run.meet('1'); run.start(); run.over(); } };
scenarios['wager: too few Tickets'] = { setup: { hold: { error: 'insufficient_tickets', user: B } }, play(run) { run.meet('1'); run.start(); run.over(); } };
scenarios['wager: no answer to the hold'] = { setup: { hold: null }, play(run) { run.meet('1'); run.start(); run.over(); } };
scenarios['wager: the pot is not paid'] = { setup: { settle: { error: 'no_wager' } }, play(run) { endsAt(run, 30, 1); run.meet('1'); run.start(); run.frames(60); run.over(); } };
scenarios['wager: no answer to the settle'] = { setup: { settle: null }, play(run) { endsAt(run, 30, 1); run.meet('1'); run.start(); run.frames(60); run.over(); } };
scenarios['wager: switched off'] = { setup: { flag: 'off' }, play(run) { run.meet('1'); } };

const seen: Record<string, string[]> = {};
for (const [name, { setup, play }] of Object.entries(scenarios)) {
  const run = new Run(loadModule({ clock: 1_700_000_000_000, jsonState: true }), setup ?? {});
  play(run);
  seen[name] = run.events;
}

if (WRITE) {
  writeFileSync(FILE, `${JSON.stringify(seen, null, 1)}\n`);
  console.log(`sproto_duel pin written, ${Object.keys(seen).length} duels`);
} else {
  const pinned = JSON.parse(readFileSync(FILE, 'utf8')) as Record<string, string[]>;
  assert.deepEqual(Object.keys(seen), Object.keys(pinned));
  for (const name of Object.keys(pinned)) assert.deepEqual(seen[name], pinned[name], name);
  console.log(`sproto_duel pin tests ok, ${Object.keys(pinned).length} duels`);
}
