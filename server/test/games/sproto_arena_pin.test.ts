// Sproto Duel `sproto_arena`: what quick matches, rooms with a code and rematches do around their start, byte for byte.
//
// sproto_arena_pin.json holds everything the match did in the cases below: every message and who got it, every kick,
// label, log line and database call in order, the join answers, what a signal answers, whose match is noted as live, and
// the end. It was recorded with the module of commit 4d886f81, before a party had a room here. A duel that is not the
// room of a party must keep doing exactly that. Whole duels, up to every kind of result, are in sproto_arena_before.json.
//
// To record again after a change that is meant to be seen: SPROTO_ARENA_PIN=write npx tsx server/test/games/sproto_arena_pin.test.ts
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { loadModule, plain, type LoadedModule, type MatchDriver, type Presence } from '../unit/harness';
import { GAME, OP, P, input, result, round, sameDice, say, uid, type Sent } from './sproto_arena_script';

const FILE = new URL('./sproto_arena_pin.json', import.meta.url);
const [ADA, BEA, CLEO] = [1, 2, 3];
type Kind = 'quick' | 'room' | 'rematch';
type State = { phase: string; hostSeat: number };

class Run {
  readonly events: string[] = [];
  readonly mod: LoadedModule;
  readonly ids: string[] = [];
  m!: MatchDriver;

  constructor() {
    this.mod = loadModule({ transform: sameDice, gojaState: true, clock: Date.UTC(2027, 0, 1) });
    const { nk, logger } = this.mod;
    nk.onSql('game.sproto_pvp_result', () => [{ paid: true }]);
    nk.onSql('game.win_record', () => [{ result: '{"recorded":true}' }]);
    nk.onSql('game.owned_item_ids', () => [{ result: '{"owned":["duel_staff_sproto","duel_staff_nobu"],"coin":false}' }]);
    (logger.lines as unknown as { push: unknown }).push = (line: { level: string; message: string }) => this.note(`log ${line.level} ${line.message}`);
    (nk.sqlCalls as unknown as { push: unknown }).push = (call: { sql: string; args: unknown[]; kind: string }) => this.note(`sql ${call.kind} ${call.sql} ${JSON.stringify(call.args)}`);
    const make = nk.matchCreate as (module: string, params: object) => string;
    nk.matchCreate = (module: string, params: object) => {
      const id = make(module, params);
      this.ids.push(id);
      this.note(`create ${module} ${JSON.stringify(params)} label ${nk.matches.get(id)!.label} rate ${nk.matches.get(id)!.tickRate}`);
      this.watch(id);
      return id;
    };
  }

  note(text: string): number {
    this.events.push(this.ids.reduce((line, id, n) => line.split(id).join(`<match ${n + 1}>`), text));
    return 0;
  }

  /** Everything the match does to its sockets, in the order in which it does it. */
  private watch(id: string): void {
    const d = this.mod.driver(id).dispatcher;
    const list = (presences: Presence[] | null) => (presences ?? []).map((p) => p.sessionId).join();
    d.broadcasts.push = ((x: { opCode: number; data: string; presences: Presence[] | null; sender: Presence | null; reliable: boolean }) =>
      this.note(`send ${x.opCode} to ${list(x.presences)}${x.sender ? ` from ${x.sender.sessionId}` : ''} reliable ${x.reliable} ${x.data}`)) as never;
    d.kicks.push = ((gone: Presence[]) => this.note(`kick ${list(gone)}`)) as never;
    d.labels.push = ((label: string) => this.note(`relabel ${label}`)) as never;
  }

  /** The answer of an RPC, or the error it throws. */
  rpc(name: string, who: number, body: object): Record<string, string> {
    let answer: unknown;
    try {
      answer = this.mod.call(name, GAME(who), body);
    } catch (e) {
      answer = { thrown: (e as Error).message };
    }
    this.note(`${name} by p${who} ${JSON.stringify(answer)}`);
    return answer as Record<string, string>;
  }

  meet(a: number, b: number): string {
    return this.mod.matchmake([a, b].map((n) => ({ presence: P(n), properties: { game: 'sproto', v: '2' } })))!;
  }

  /** A match of Ada and Bea that has not started. Nobody is in it, and in a room Bea has no place yet. */
  make(kind: Kind): this {
    let id: string;
    if (kind === 'room') id = this.rpc('sproto.room_create', ADA, { v: '2' }).matchId!;
    else id = this.meet(ADA, BEA);
    this.m = this.mod.driver(id);
    if (kind !== 'rematch') return this;
    this.join(P(ADA), P(BEA)).hello(P(ADA), P(BEA)).say(say(P(ADA), OP.ACCEPT, { v: '2' }), say(P(BEA), OP.ACCEPT, { v: '2' }));
    this.say(say(P(ADA), OP.FORFEIT, {})).say(say(P(ADA), OP.REMATCH, { yes: true }), say(P(BEA), OP.REMATCH, { yes: true }));
    this.m = this.mod.driver(this.ids.at(-1)!);
    return this;
  }

  join(...who: Presence[]): this {
    for (const p of who) this.note(`join ${p.sessionId} ${JSON.stringify(plain(this.m.join([p], GAME(Number(p.userId.slice(-2))))))}`);
    return this;
  }
  /** Asks to come in and never arrives. */
  knock(p: Presence, ctx: object = GAME(Number(p.userId.slice(-2)))): this {
    this.note(`knock ${p.sessionId} ${JSON.stringify(plain(this.m.joinAttempt(p, ctx)))}`);
    return this;
  }
  leave(...who: Presence[]): this {
    this.note(`leave ${who.map((p) => p.sessionId).join()}`);
    this.m.leave(who);
    return this;
  }
  say(...messages: Sent[]): this { this.m.loop(messages); return this; }
  hello(...who: Presence[]): this { return this.say(...who.map((p) => say(p, OP.HELLO, { v: '2', staff: p.userId === uid(ADA) ? 'duel_staff_nobu' : 'nope' }))); }
  signals(): this {
    for (const data of ['anything', '', `drop:${uid(ADA)}`, `drop:${uid(BEA)}`, `admit:${uid(CLEO)}`]) this.note(`signal ${JSON.stringify(data)} ${JSON.stringify(this.m.signal(data))}`);
    return this;
  }
  /** Runs until the match is gone, at most `ticks`. Then who has a match noted as live. */
  rest(ticks: number): this {
    let n = 0;
    while (n < ticks && this.m.loop([])) n += 1;
    this.note(n < ticks ? `gone after ${n} ticks` : `there after ${n} ticks, ${(this.m.state as State).phase}`);
    return this.live();
  }
  live(): this {
    const rows = [...this.mod.nk.storage.entries()].filter(([key]) => key.startsWith('sproto_mm/') && !key.includes('/pair:'));
    this.note(`rows ${rows.map(([key, row]) => `${key} ${JSON.stringify((row as { value: unknown }).value)}`).sort().join(' | ')}`);
    return this;
  }
  get host(): Presence { return (this.m.state as State).hostSeat ? P(BEA) : P(ADA); }
  get guest(): Presence { return (this.m.state as State).hostSeat ? P(ADA) : P(BEA); }
}

const START: Record<Kind, (run: Run) => Run> = {
  quick: (run) => run.join(P(ADA), P(BEA)).hello(P(ADA), P(BEA)).say(say(P(BEA), OP.ACCEPT, {}), say(P(ADA), OP.ACCEPT, {})),
  room: (run) => run.join(P(ADA)).hello(P(ADA)).join(P(BEA)).hello(P(BEA)),
  rematch: (run) => run.join(P(ADA), P(BEA)).hello(P(BEA)).hello(P(ADA)),
};

const cases: Record<string, (run: Run) => unknown> = {};
for (const kind of ['quick', 'room', 'rematch'] as const) {
  const add = (name: string, play: (run: Run) => unknown) => { cases[`${kind}: ${name}`] = (run) => play(run.make(kind)); };
  add('nobody comes', (run) => run.rest(9500));
  add('only the first comes', (run) => run.join(P(ADA)).hello(P(ADA)).rest(9500));
  add('only the second comes', (run) => run.join(P(BEA)).hello(P(BEA)).rest(9500));
  add('one says no hello', (run) => run.join(P(ADA), P(BEA)).hello(P(ADA)).rest(1000));
  for (const [who, other] of [[ADA, BEA], [BEA, ADA]] as const) {
    add(`p${who} leaves before the start`, (run) => run.join(P(ADA), P(BEA)).hello(P(other)).leave(P(who)).knock(P(who, 'b')).rest(100));
    add(`p${who} leaves before the start, alone`, (run) => run.join(P(who)).hello(P(who)).leave(P(who)).knock(P(who, 'b')).knock(P(other)).rest(100));
    add(`p${who} has another version`, (run) => run.join(P(ADA), P(BEA)).hello(P(other)).say(say(P(who), OP.HELLO, { v: '1' })).rest(100));
    add(`a second page of p${who} before the start`, (run) => run.join(P(ADA), P(BEA)).hello(P(who)).join(P(who, 'b')).leave(P(who)).hello(P(who, 'b')).rest(1000));
    add(`a second page of p${who} in the duel`, (run) => {
      START[kind](run).say(say(run.guest, OP.INPUT, input(1)), say(run.host, OP.SNAPSHOT, { t: 1 })).join(P(who, 'b')).say(say(P(who), OP.PING, { c: 1 }), say(P(who, 'b'), OP.PING, { c: 2 }));
      run.leave(P(who)).say(say(P(who), OP.PING, { c: 3 }), say(P(other), OP.SIGNAL, { a: 1 })).leave(P(who, 'b')).say(say(P(other), OP.PING, { c: 4 }));
      run.join(P(who, 'c')).say(say(P(who, 'c'), OP.HELLO, { v: '1' }), say(P(who, 'c'), OP.PING, { c: 5 })).leave(P(who, 'c')).rest(500);
    });
  }
  add('strangers and signals', (run) => {
    const outside = (when: string) => { run.note(`# ${when}`); run.knock(P(CLEO)).knock(P(ADA, 'x'), { userId: uid(ADA), vars: { scope: 'hub' } }).signals().live(); };
    outside('empty');
    run.join(P(ADA), P(BEA));
    outside('both there');
    run.say(say(P(CLEO), OP.HELLO, { v: '1' })).hello(P(ADA), P(BEA)).say(say(P(ADA), OP.ACCEPT, {}), say(P(BEA), OP.ACCEPT, {}));
    outside('in the duel');
    run.say(say(run.host, OP.ROUND, round(1, 0, [1, 0]))).say(say(P(ADA), OP.FORFEIT, {}));
    outside('over');
    run.rest(600);
  });
  add('in another match already', (run) => { const here = run.m; run.meet(CLEO, 4); run.m = run.mod.driver(run.ids.at(-1)!); run.join(P(CLEO)); run.m = here; run.knock(P(CLEO)); });
  add('to a result', (run) => {
    START[kind](run);
    const [host, guest] = [run.host, run.guest];
    const from = run.events.length;
    for (let t = 1; t <= 500; t += 1) run.m.loop([say(guest, OP.INPUT, input(t)), say(host, OP.SNAPSHOT, { t }), ...(t % 200 ? [] : [say(host, OP.ROUND, round(t / 200, 1, [0, t / 200]))])]);
    const sent = run.events.splice(from);
    run.note(`${sent.length} lines ${createHash('sha256').update(sent.join('\n')).digest('hex').slice(0, 16)}`);
    run.say(say(host, OP.RESULT, result(1, [0, 2], 2))).say(say(guest, OP.RESULT, result(1, [0, 2], 2))).live().rest(600);
  });
  add('the server stops before the start', (run) => { run.join(P(ADA), P(BEA)).hello(P(ADA)); run.m.terminate(10); run.live(); });
}
cases['room: the code'] = (run) => {
  const { code } = run.rpc('sproto.room_create', ADA, { v: '2' });
  run.m = run.mod.driver(run.ids[0]!);
  for (const body of [{ code, v: '2' }, { code: code!.toLowerCase(), v: '2' }, { code, v: '1' }, { code: 'AAAAAA', v: '2' }, { code: '', v: '2' }, { v: '2' }]) run.rpc('sproto.room_join', BEA, body);
  run.rpc('sproto.room_create', CLEO, { v: '1' });
  run.join(P(ADA)).rpc('sproto.room_join', BEA, { code, v: '2' });
  run.join(P(BEA)).rpc('sproto.room_join', CLEO, { code, v: '2' });
  run.knock(P(CLEO)).rpc('sproto.online_count', CLEO, {});
};
cases['room: a guest who asks and never arrives'] = (run) => {
  run.make('room').join(P(ADA)).knock(P(BEA)).say().knock(P(CLEO)).rest(450).join(P(CLEO)).knock(P(BEA)).hello(P(ADA)).rest(1000);
};
cases['room: found late'] = (run) => { run.make('room').join(P(ADA)).hello(P(ADA)).rest(8000).join(P(BEA)).rest(800).hello(P(BEA)).live(); };

const seen: Record<string, string[]> = {};
for (const [name, play] of Object.entries(cases)) {
  const run = new Run();
  play(run);
  seen[name] = run.events;
}
if (process.env.SPROTO_ARENA_PIN === 'write') {
  writeFileSync(FILE, `${JSON.stringify(seen, null, 1)}\n`);
  console.log(`sproto_arena pin written, ${Object.keys(seen).length} matches`);
} else {
  const pinned = JSON.parse(readFileSync(FILE, 'utf8')) as Record<string, string[]>;
  assert.deepEqual(Object.keys(seen), Object.keys(pinned));
  for (const name of Object.keys(pinned)) assert.deepEqual(seen[name], pinned[name], name);
  console.log(`sproto_arena pin tests ok, ${Object.keys(pinned).length} matches`);
}
