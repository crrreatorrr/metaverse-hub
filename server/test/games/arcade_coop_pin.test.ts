// Sproto Arcade co-op: what a room with a code and a quick room do, step by step.
//
// arcade_coop_pin.json holds everything the match and its three RPCs did in the scenes below: the parameters a room is
// made with, every message and who got it, every kick, label, log line, storage row and database call in order, and the
// answers to joins, signals and RPCs. It was recorded with the module of commit d0a1bfbd, from before a party could travel
// into a room (docs/contracts/social-travel.md §7.5). A room that is not a party's must keep doing exactly that. What a
// whole match sends, up to its reward, is in arcade_coop_before.json as well.
//
// To record again after a change that is meant to be seen: ARCADE_COOP_PIN=write npx tsx server/test/games/arcade_coop_pin.test.ts
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadModule, plain, type LoadedModule, type MatchDriver, type Presence } from '../unit/harness';
import { GAME, OP, P, clear, say, uid } from './arcade_coop_script';

const FILE = fileURLToPath(new URL('./arcade_coop_pin.json', import.meta.url));
const WRITE = process.env.ARCADE_COOP_PIN === 'write';
const SIM = '0a5eecd1cd944362';
const SECOND = 30;

/** Writes down what the module does to the outside, in the order in which it does it. */
class Run {
  readonly events: string[] = [];
  readonly mod: LoadedModule = loadModule({ gojaState: true, clock: 1_700_000_000_000 });
  private readonly names: string[] = [];

  constructor() {
    const { nk, logger } = this.mod;
    let ids = 0;
    nk.uuidv4 = () => uid((ids += 1));
    nk.onSql(/game\.earn_tickets/, () => [{ result: JSON.stringify({ balance: 20, capped: false }) }]);
    nk.onSql(/game\.apply_event/, () => [{ result: JSON.stringify({ granted: 'breakwater_coin' }) }]);
    const listen = (list: unknown, note: (entry: never) => void) => { (list as { push: unknown }).push = (entry: never) => { note(entry); return 0; }; };
    listen(logger.lines, (line: { level: string; message: string }) => this.note(`log ${line.level} ${line.message}`));
    listen(nk.sqlCalls, (call: { sql: string; args: unknown[]; kind: string }) => this.note(`sql ${call.kind} ${call.sql.slice(0, 90)} ${JSON.stringify(call.args)}`));
    for (const name of ['storageWrite', 'storageDelete', 'matchList'] as const) {
      const real = nk[name] as (...args: unknown[]) => unknown;
      (nk as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => { this.note(`${name} ${JSON.stringify(args)}`); return real.apply(nk, args); };
    }
    const make = nk.matchCreate as (module: string, params: object) => string;
    nk.matchCreate = (module: string, params: object) => {
      const id = make(module, params);
      this.names.push(id);
      this.note(`matchCreate ${module} ${JSON.stringify(params)} = ${id}`);
      const { dispatcher: d, match } = this.mod.driver(id);
      this.note(`label ${match.label} rate ${match.tickRate}`);
      listen(d.broadcasts, (m: { opCode: number; data: string; presences: Presence[] | null; reliable: boolean }) => this.note(`send ${m.opCode} to ${(m.presences ?? []).map((p) => p.sessionId).join()} ${m.data}`));
      listen(d.kicks, (gone: Presence[]) => this.note(`kick ${gone.map((p) => p.sessionId).join()}`));
      const relabel = d.matchLabelUpdate;
      d.matchLabelUpdate = (label: string) => { this.note(`relabel ${label}`); relabel(label); };
      return id;
    };
  }

  /** Room ids are random, and so is what is made of them. */
  note(text: string): void {
    this.events.push(this.names.reduce((line, id, n) => line.split(id).join(`<room ${n + 1}>`), text).replace(/arcade-coop:[0-9a-f]{16}/g, 'arcade-coop:<room>'));
  }

  rpc<T>(name: string, ctx: Parameters<LoadedModule['call']>[1], body: object): T {
    const answer = this.mod.call<T>(name, ctx, body as Record<string, unknown>);
    this.note(`${name} ${JSON.stringify(body)} = ${JSON.stringify(plain(answer))}`);
    return answer;
  }

  /** A room, and the steps of a scene in it. */
  at(matchId: string) {
    const m: MatchDriver = this.mod.driver(matchId);
    const join = (n: number, socket = 'a', ctx: Parameters<MatchDriver['join']>[1] = GAME(n)) => this.note(`join ${n}${socket} = ${JSON.stringify(plain(m.join([P(n, socket)], ctx)))}`);
    return {
      m,
      join,
      knock: (n: number, ctx: Parameters<MatchDriver['joinAttempt']>[1] = GAME(n)) => this.note(`knock ${n} = ${JSON.stringify(plain(m.joinAttempt(P(n), ctx)))}`),
      leave: (n: number, socket = 'a') => { this.note(`leave ${n}${socket}`); m.leave([P(n, socket)]); },
      loop: (...messages: ReturnType<typeof say>[]) => { this.note('loop'); m.loop(messages); },
      ticks: (count: number) => this.ticks(m, count),
      /** Whatever a server could send. None of these means anything to a room that is not a party's. */
      signals: () => { for (const data of ['status', '', `drop:${uid(1)}`, `drop:${uid(2)}`, `drop:${uid(9)}`, `admit:${uid(3)}`, `end:${uid(1)}`]) this.note(`signal ${data} = ${JSON.stringify(m.signal(data))}`); },
    };
  }

  /** Loops without a message. Notes in which of them something happened; the same again and again is one line. */
  private ticks(m: MatchDriver, count: number): void {
    this.note(`${count} loops`);
    let last = { from: 0, to: 0, what: '' };
    for (let n = 1; n <= count; n += 1) {
      const before = this.events.length;
      const goesOn = m.ticks(1);
      const what = this.events.splice(before);
      if (what.length && what.join() === last.what && last.to === n - 1) this.events[this.events.length - 1] = `  in loop ${last.from} to ${n}`;
      else if (what.length) this.events.push(...what, `  in loop ${n}`);
      last = { from: what.join() === last.what && last.to === n - 1 ? last.from : n, to: n, what: what.join() };
      if (!goesOn) { this.note(`over in loop ${n}`); return; }
    }
  }

  code(level = 3) { return this.rpc<{ match_id: string; code: string }>('arcade.coop_create', GAME(1), { level, pilot: 'sproto' }); }

  hello(level: number, socket = 'a') { return ([1, 2] as const).map((n) => say(P(n, n === 2 ? socket : 'a'), OP.HELLO, { v: 1, pilot: n === 1 ? 'sproto' : 'goldie', level, sim: SIM })); }

  /** Two in a room with a code, up to GO. */
  started(level = 3) {
    const room = this.code(level);
    const r = this.at(room.match_id);
    r.join(1);
    r.join(2);
    r.loop(...this.hello(level));
    r.loop(say(P(1), OP.READY, {}), say(P(2), OP.READY, {}));
    return { ...r, ...room };
  }
}

const scenes: Record<string, (run: Run) => void> = {
  'a room with a code, from the code to the end': (run) => {
    const room = run.code(1);
    const r = run.at(room.match_id);
    r.signals();
    r.join(1);
    r.signals();
    run.rpc('arcade.coop_join', GAME(2), { code: room.code.toLowerCase() });
    r.join(2);
    run.rpc('arcade.coop_join', GAME(3), { code: room.code });
    r.knock(3);
    r.signals();
    r.loop(...run.hello(1));
    r.signals();
    r.knock(3);
    r.loop(say(P(1), OP.READY, {}), say(P(2), OP.READY, {}));
    r.signals();
    r.knock(3);
    for (let from = 5; from <= 60; from += 28) r.loop(...[1, 2].map((n) => say(P(n), OP.INPUT, { from, frames: Array.from({ length: 28 }, () => n) })));
    r.loop(...[1, 2].map((n) => say(P(n), OP.HASH, { tick: 60, hash: 'h60' })));
    r.loop(...[1, 2].map((n) => say(P(n), OP.RESULT, clear(1, 60))));
    r.signals();
    r.knock(3);
    r.knock(2);
    run.rpc('arcade.coop_join', GAME(3), { code: room.code });
    r.ticks(61);
  },
  'whoever comes first has the free place': (run) => {
    const room = run.code();
    const r = run.at(room.match_id);
    r.join(1);
    r.join(2);
    r.leave(2);
    run.rpc('arcade.coop_join', GAME(3), { code: room.code });
    r.join(3);
    r.knock(2);
    r.leave(1);
    r.leave(3);
    // Nobody is in it, and the first 30 s are not over.
    r.ticks(20 * SECOND);
    r.join(2);
    r.loop(say(P(2), OP.HELLO, { v: 2, pilot: 'goldie' }), say(P(2), OP.HELLO, { v: 1, pilot: 'goldie', level: 4 }), say(P(2), OP.HELLO, { v: 1, pilot: 'no pilot' }));
    r.ticks(12 * SECOND);
    r.leave(2);
    r.ticks(1);
    run.rpc('arcade.coop_join', GAME(3), { code: room.code });
  },
  'nobody comes, or only one': (run) => {
    run.at(run.code().match_id).ticks(31 * SECOND);
    const r = run.at(run.code().match_id);
    r.join(1);
    r.knock(2); // Somebody whose page never gets there.
    r.knock(3);
    r.ticks(11 * SECOND);
    r.knock(3);
    r.ticks(595 * SECOND);
    r.knock(2);
  },
  'a second page of the same player, before the start, while loading and in the run': (run) => {
    const { match_id: id } = run.code();
    const r = run.at(id);
    r.join(1);
    r.join(1, 'b');
    r.leave(1);
    r.join(1);
    r.leave(1, 'b');
    r.join(2);
    r.loop(...run.hello(3));
    r.join(2, 'b');
    r.leave(2);
    r.loop(say(P(1), OP.READY, {}), say(P(2, 'b'), OP.READY, {}));
    r.join(2, 'c');
    r.leave(2, 'b');
    r.loop(say(P(2, 'c'), OP.HELLO, { v: 1, pilot: 'goldie' }), say(P(2, 'c'), OP.READY, {}));
  },
  'lost and back in time, then lost for good': (run) => {
    const r = run.started();
    r.leave(2);
    r.signals();
    r.ticks(14 * SECOND);
    r.join(2, 'b');
    r.loop(say(P(2, 'b'), OP.READY, {}));
    r.leave(2, 'b');
    r.ticks(15 * SECOND);
    r.knock(2);
    r.signals();
    r.leave(1);
    r.ticks(15 * SECOND);
  },
  'one leaves while the level loads': (run) => {
    const r = run.at(run.code().match_id);
    r.join(1);
    r.join(2);
    r.loop(...run.hello(3));
    r.leave(2);
    r.ticks(18 * SECOND);
    r.knock(2);
  },
  'quick rooms': (run) => {
    const quick = (n: number, body: object) => run.rpc<{ match_id: string }>('arcade.coop_quick', GAME(n), body).match_id;
    const first = quick(1, { level: 5, pilot: 'sproto', sim: SIM });
    const r = run.at(first);
    r.join(1);
    r.signals();
    assert.equal(quick(2, { level: 5, sim: SIM }), first);
    assert.notEqual(quick(3, { level: 5, sim: 'f'.repeat(16) }), first);
    r.join(2);
    r.loop(...run.hello(5));
    r.knock(3);
    assert.notEqual(quick(4, { level: 5, sim: SIM }), first);
    quick(5, { level: 6 });
  },
  'who and what is refused': (run) => {
    const { match_id: id, code } = run.code();
    const r = run.at(id);
    const plaza = { userId: uid(4), vars: { scope: 'hub' } };
    const other = { userId: uid(4), vars: { scope: 'game', game: 'nobu', sid: uid(40) } };
    for (const ctx of [plaza, other, { userId: uid(4), vars: { scope: 'game', game: 'sproto-arcade' } }]) r.knock(4, ctx);
    for (const ctx of [plaza, other]) for (const name of ['create', 'join', 'quick']) run.rpc(`arcade.coop_${name}`, ctx, { level: 1, code });
    for (const level of [0, 15, 1.5, '3', null]) for (const name of ['create', 'quick']) run.rpc(`arcade.coop_${name}`, GAME(4), { level });
    run.rpc('arcade.coop_create', GAME(4), { level: 1, pilot: 'no pilot' });
    for (const text of ['', 'ZZZZZ', 'abc', 5]) run.rpc('arcade.coop_join', GAME(4), { code: text });
    // Eleven and twelve are levels like any other here.
    for (const level of [11, 12, 14, 1, 2, 3, 4]) run.rpc('arcade.coop_create', GAME(5), { level });
  },
};

const seen: Record<string, string[]> = {};
for (const [name, scene] of Object.entries(scenes)) {
  const run = new Run();
  scene(run);
  seen[name] = run.events;
}
if (WRITE) {
  writeFileSync(FILE, `${JSON.stringify(seen, null, 1)}\n`);
  console.log(`recorded ${Object.keys(seen).length} scenes, ${Object.values(seen).flat().length} lines`);
} else {
  const kept = JSON.parse(readFileSync(FILE, 'utf8')) as Record<string, string[]>;
  assert.deepEqual(Object.keys(seen), Object.keys(kept));
  for (const name of Object.keys(kept)) assert.deepEqual(seen[name], kept[name], name);
  console.log('arcade co-op pin ok');
}
