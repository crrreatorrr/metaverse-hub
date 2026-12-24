// Sproto Racer `sproto_racer`: what quick races, rooms with a code, races again and the Racing Stripes do,
// message by message.
//
// racer_pin.json holds everything the module did in the scenarios below, in order and with the tick: every
// message and who got it, every kick, label, log line, database call and storage row, every match that was made
// and with which parameters, everything handed to the race host, the join answers and the end. It was recorded
// with the module of commit 97d825b9, before a party could travel into a race. A race that is not a party's
// must keep doing exactly that.
//
// The race host is a stub here, so a new race bundle does not change the file. The vendored one runs in
// racer_match.test.ts. To record again after a change that is meant to be seen:
// RACER_PIN=write npx tsx server/test/games/racer_pin.test.ts
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadModule, plain, presence, type LoadedModule, type MatchDriver, type Presence } from '../unit/harness';

const FILE = fileURLToPath(new URL('./racer_pin.json', import.meta.url));
const WRITE = process.env.RACER_PIN === 'write';
const GAME = 'sproto-racer';
const NOW = 1_700_000_000_000;
const RATE = 60;
const OP = { HELLO: 1, WELCOME: 2, READY: 3, START: 4, INPUT: 5, RESULT: 7, LOBBY: 9, ERROR: 19, REMATCH: 20 };
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [A, B, C] = [id(10), id(11), id(12)];
const NAMES: Record<string, string> = { [A]: 'ada', [B]: 'bea <b>', [C]: 'cleo' };
const session = (userId: string, game = GAME) => ({ userId, vars: { scope: 'game', game, sid: id(99) } });

type Send = { sender: Presence; opCode: number; data: object | string };
interface HostOptions {
  courseId: string; seed: number; laps: number; seatCount: number; maxHumans: number; minPlayers: number; expected: string[]; allowLateJoin: boolean;
  send(to: string, op: number, data: string): void;
  broadcast(op: number, data: string): void;
}
interface Player { id: string; name: string; presences: number; ready: boolean; seat: number }

/** The race host as far as the hub can see it (Sproto-Racer src/net/match-host.js), with a race that ends when the test says so. */
class StubHost {
  phase = 'lobby';
  raceTick = -1;
  results: object | null = null;
  readonly stats = { inputFrames: 0 };
  seats: { id: number; owner: string | null }[] = [];
  private readonly players = new Map<string, Player>();
  private inLobby: Player[] = [];
  /** What the next tick does instead of racing. */
  next: (() => void) | null = null;

  constructor(private readonly o: HostOptions, private readonly note: (text: string) => void) {
    const { send: _send, broadcast: _broadcast, ...rest } = o;
    note(`host made ${JSON.stringify(rest)}`);
  }

  private tellLobby(): void { this.o.broadcast(OP.LOBBY, JSON.stringify({ phase: this.phase, players: this.lobby() })); }
  private maybeStart(): void {
    if (this.phase !== 'lobby' || this.inLobby.length < this.o.minPlayers) return;
    if (Array.from(this.o.expected).some((who) => !this.inLobby.some((p) => p.id === who))) return;
    if (this.inLobby.every((p) => p.ready)) this.begin();
  }
  private begin(): boolean {
    if (this.phase !== 'lobby' || !this.inLobby.length) return false;
    this.seats = Array.from({ length: this.o.seatCount }, (_, i) => ({ id: i, owner: this.inLobby[i]?.id ?? null }));
    this.inLobby.forEach((p, seat) => { p.seat = seat; });
    this.phase = 'starting';
    for (const p of this.players.values()) if (p.seat >= 0) this.o.send(p.id, OP.START, JSON.stringify({ you: p.seat }));
    return true;
  }

  lobby = () => this.inLobby.map(({ name, ready }, slot) => ({ slot, name, ready }));
  start = () => { this.note('host start'); return this.begin(); };
  join = (who: string, meta: object) => {
    this.note(`host join ${who} ${JSON.stringify(meta)}`);
    const player = this.players.get(who) ?? { id: who, name: '', presences: 0, ready: false, seat: this.seats.findIndex((s) => s.owner === who) };
    player.presences += 1;
    this.players.set(who, player);
    return true;
  };
  leave = (who: string) => {
    this.note(`host leave ${who}`);
    const player = this.players.get(who);
    if (!player) return false;
    if ((player.presences -= 1) > 0) return true;
    this.players.delete(who);
    if (this.phase === 'lobby' && !this.inLobby.includes(player)) return true;
    this.inLobby = this.inLobby.filter((p) => p !== player);
    this.tellLobby();
    this.maybeStart();
    return true;
  };
  receive = (who: string, op: number, data: Uint8Array | string) => {
    const text = typeof data === 'string' ? data : Buffer.from(data).toString('utf8');
    this.note(`host receive ${who} ${op} ${text}`);
    const player = this.players.get(who);
    if (!player) return false;
    if (op === OP.HELLO) {
      const hello = text ? JSON.parse(text) as { name: string } : null;
      if (!hello) { this.o.send(who, OP.ERROR, '{"error":"bad_hello"}'); return true; }
      player.name = hello.name;
      if (this.phase === 'lobby') {
        if (!this.inLobby.includes(player)) {
          if (this.inLobby.length >= this.o.maxHumans) { this.o.send(who, OP.ERROR, '{"error":"room_full"}'); return true; }
          this.inLobby.push(player);
        }
        this.o.send(who, OP.WELCOME, JSON.stringify({ phase: this.phase, you: this.inLobby.indexOf(player) }));
        this.tellLobby();
        return true;
      }
      if (player.seat < 0) { this.o.send(who, OP.ERROR, `{"error":"${this.phase === 'finished' ? 'race_over' : 'room_full'}"}`); return true; }
      this.o.send(who, OP.WELCOME, JSON.stringify({ phase: this.phase, you: player.seat }));
      if (this.results) this.o.send(who, OP.RESULT, JSON.stringify(this.results));
      this.tellLobby();
      return true;
    }
    if (op === OP.READY && this.phase === 'lobby' && this.inLobby.includes(player)) {
      player.ready = (JSON.parse(text) as { ready: boolean }).ready;
      this.tellLobby();
      this.maybeStart();
      return true;
    }
    return op === OP.INPUT;
  };
  tick = () => {
    const next = this.next;
    this.next = null;
    if (next) { next(); return; }
    if (this.phase === 'starting') { this.phase = 'race'; this.raceTick = 0; } else if (this.phase === 'race') this.raceTick += 1;
  };

  /** The race ends on the next tick. Each kart is [seat, ticks its player drove of 100], in the order of the finish. */
  finish(karts: [number, number][]): void {
    this.next = () => {
      const standings = karts.map(([seat, drivenTicks], i) => ({ place: i + 1, seat, human: drivenTicks > 0, finishUs: 1000 * (i + 1), raceTicks: 100, drivenTicks }));
      this.results = { tick: this.raceTick, hash: 'feedfacefeedface', standings };
      this.phase = 'finished';
      this.o.broadcast(OP.RESULT, JSON.stringify(this.results));
    };
  }
}

class Run {
  readonly events: string[] = [];
  readonly mod: LoadedModule = loadModule({ clock: NOW, gojaState: true });
  readonly hosts: StubHost[] = [];
  private readonly ids: string[] = [];
  /** The match that is being driven, for the tick in front of a line. */
  private at: MatchDriver | null = null;

  constructor(flag: 'on' | 'off' = 'on') {
    const { mod } = this;
    mod.nk.localcache.clear();
    mod.nk.accounts.clear();
    for (const [who, name] of Object.entries(NAMES)) mod.nk.accounts.set(who, { user: { userId: who, username: name }, email: `${who.slice(-2)}@example.test` });
    this.flag(flag);
    mod.nk.onSql('game.award_event', () => [{ result: JSON.stringify({ granted_items: ['racer_racing_stripes'] }) }]);
    let uuids = 0;
    mod.nk.uuidv4 = () => `00000000-0000-4000-9000-${String((uuids += 1)).padStart(12, '0')}`;
    const real = mod.global.RacerSim as object;
    mod.global.RacerSim = Object.create(real, {
      contentManifest: { value: () => ({ circuits: ['track01', 'track02', 'track03'].map((course) => ({ id: course, name: course })) }) },
      createMatchHost: { value: (options: HostOptions) => { const host = new StubHost(options, (text) => this.note(text)); this.hosts.push(host); return host; } },
    }) as object;
    this.watch();
  }

  /** Everything the module does to the outside, in the order in which it does it. */
  private watch(): void {
    const { nk, logger } = this.mod;
    nk.sqlCalls.length = 0;
    const spy = (list: unknown, text: (item: never) => string) => { (list as { push(item: never): number }).push = (item) => { this.note(text(item)); return 0; }; };
    spy(logger.lines, (line: { level: string; message: string }) => `log ${line.level} ${line.message}`);
    spy(nk.sqlCalls, (call: { sql: string; args: unknown[]; kind: string }) => `sql ${call.kind} ${call.sql} ${JSON.stringify(call.args)}`);
    spy(nk.signals, (signal: { matchId: string; data: string }) => `signal ${this.nameOf(signal.matchId)} ${signal.data}`);
    const wrap = (name: string, text: (...args: never[]) => string) => {
      const inner = nk[name] as (...args: unknown[]) => unknown;
      nk[name] = (...args: unknown[]) => { this.note(text(...(args as never[]))); return inner(...args); };
    };
    wrap('storageWrite', (rows: { key: string; value: object; version?: string }[]) => `write ${rows.map((row) => `${row.key} ${JSON.stringify(row.value)} ${row.version ? 'checked' : 'as it is'}`).join()}`);
    wrap('storageDelete', (rows: { key: string }[]) => `delete ${rows.map((row) => row.key).join()}`);
    wrap('notificationSend', (...args: unknown[]) => `notify ${JSON.stringify(args)}`);
    const create = nk.matchCreate as (module: string, params: object) => string;
    nk.matchCreate = (module: string, params: object) => {
      this.note(`create ${module} ${JSON.stringify(params)}`);
      const made = create(module, params);
      this.adopt(made);
      return made;
    };
  }

  /** A new match gets a short name, and its dispatcher writes into the record. */
  private adopt(matchId: string): void {
    this.ids.push(matchId);
    this.events.splice(0, this.events.length, ...this.events.map((line) => this.tidy(line)));
    const { match, dispatcher: d } = this.mod.driver(matchId);
    this.note(`made <match${this.ids.length}> label ${match.label} rate ${match.tickRate}`);
    const who = (list: Presence[] | null) => (list ? Array.from(list, (p) => p.sessionId).join() : 'EVERYONE');
    const spy = (list: unknown, text: (item: never) => string) => { (list as { push(item: never): number }).push = (item) => { this.note(text(item)); return 0; }; };
    spy(d.broadcasts, (m: { opCode: number; data: string; presences: Presence[] | null; sender: Presence | null; reliable: boolean }) =>
      `send ${m.opCode} to ${who(m.presences)} from ${m.sender ? m.sender.sessionId : 'the match'} ${m.reliable ? 'reliable' : 'unreliable'} ${m.data}`);
    spy(d.kicks, (gone: Presence[]) => `kick ${who(gone)}`);
    spy(d.labels, (label: string) => `relabel ${label}`);
  }

  private nameOf(matchId: string): string { return `<match${this.ids.indexOf(matchId) + 1}>`; }
  private tidy(text: string): string {
    const proto = this.mod.global.RacerProto as { SIM_VERSION: string; NET_VERSION: string; BUNDLE_SHA256: string; COMMIT: string };
    let out = text;
    this.ids.forEach((matchId, i) => { out = out.split(matchId).join(`<match${i + 1}>`); });
    return out.split(proto.SIM_VERSION).join('<sim>').split(proto.BUNDLE_SHA256).join('<bundle>').split(proto.COMMIT).join('<commit>')
      .split(`"version":"${proto.NET_VERSION}"`).join('"version":"<net>"')
      .replace(/srv:racer_racing_stripes:[0-9a-f]{16}/g, 'srv:racer_racing_stripes:<hash>')
      .replace(/"[0-9a-f]{64}"/g, '"<item catalog>"')
      .replace(/relic_id IN \([^)]*\)/g, 'relic_id IN (<relics>)')
      .replace(/00000000-0000-4000-8000-0{10}(\d\d)/g, '<$1>');
  }
  note(text: string): void { this.events.push(this.tidy(`${this.at ? `${this.nameOf(this.at.match.matchId)}@${this.at.match.tick} ` : ''}${text}`)); }

  // ---- what happens in a scenario

  flag(state: 'on' | 'off'): void {
    this.mod.nk.onSql('FROM game.server_flags', () => [{ result: JSON.stringify({ state, allowlist: [], percent: 0 }) }]);
    this.mod.nk.localcache.clear();
  }
  who(userId: string, socket = 1): Presence { return presence(userId, NAMES[userId] ?? `racer ${userId.slice(-2)}`, `${userId.slice(-2)}-s${socket}`); }
  rpc<T = { matchId: string; code: string }>(name: string, userId: string, body: object = {}): T {
    this.at = null;
    const answer = this.mod.call<T>(name, session(userId), { ...this.versions(), ...body });
    this.note(`${name} ${JSON.stringify(answer)}`);
    return answer;
  }
  versions() {
    const proto = this.mod.global.RacerProto as { SIM_VERSION: string; NET_VERSION: string };
    return { version: proto.NET_VERSION, simVersion: proto.SIM_VERSION };
  }
  /** The matchmaker puts these players together. Null when no match came of it. */
  meet(players: string[], extra: Record<string, string> = {}): Race | null {
    this.at = null;
    const properties = { game: GAME, mode: 'race', ...this.versions(), ...extra };
    const made = this.mod.matchmake(players.map((userId) => ({ presence: this.who(userId), properties })));
    if (!made) { this.note('no match'); return null; }
    return this.race(made);
  }
  /** Ada's room, with everyone else let in by the code. */
  room(others: string[] = [B], extra: object = {}): Race & { code: string } {
    const made = this.rpc('racer.room_create', A, extra);
    for (const other of others) this.rpc('racer.room_join', other, { code: made.code });
    return Object.assign(this.race(made.matchId), { code: made.code });
  }
  race(matchId: string): Race { return new Race(this, matchId, this.hosts[this.ids.indexOf(matchId)]!, (m) => { this.at = m; }); }
  /** The match the newest line of this kind names. */
  last(): Race { return this.race(this.ids.at(-1)!); }
}

class Race {
  readonly m: MatchDriver;
  constructor(readonly run: Run, matchId: string, readonly host: StubHost, private readonly look: (m: MatchDriver) => void) { this.m = run.mod.driver(matchId); }

  join(who: Presence, ctx: object = session(who.userId), metadata?: Record<string, string>): Presence {
    this.look(this.m);
    const answer = this.m.join([who], ctx, metadata)[0]!;
    this.run.note(`join ${who.sessionId} ${JSON.stringify(plain(answer))}`);
    return who;
  }
  knock(who: Presence, ctx: object = session(who.userId), metadata?: Record<string, string>): void {
    this.look(this.m);
    this.run.note(`knock ${who.sessionId} ${JSON.stringify(plain(this.m.joinAttempt(who, ctx, metadata)))}`);
  }
  leave(...who: Presence[]): void { this.look(this.m); this.run.note(`leave ${who.map((p) => p.sessionId).join()}`); this.m.leave(who); }
  loop(...messages: Send[]): boolean { this.look(this.m); return this.m.loop(messages); }
  signal(data: string): void { this.look(this.m); this.run.note(`answers ${JSON.stringify(this.m.signal(data))} to ${JSON.stringify(data)}`); }
  /** Runs until the match is gone, at most `seconds`. */
  rest(seconds: number): void {
    this.look(this.m);
    let n = 0;
    while (n < seconds * RATE && this.m.loop([])) n += 1;
    this.run.note(n < seconds * RATE ? `gone after ${n} ticks` : `still there after ${n} ticks`);
  }
  hello(...who: Presence[]): void { this.loop(...who.map((sender) => ({ sender, opCode: OP.HELLO, data: { v: 'x', car: 'c', driver: 'd', name: 'admin' } }))); }
  ready(...who: Presence[]): void { this.loop(...who.map((sender) => ({ sender, opCode: OP.READY, data: { ready: true } }))); }
  again(...who: Presence[]): void { this.loop(...who.map((sender) => ({ sender, opCode: OP.REMATCH, data: { yes: true } }))); }
  /** They arrive one after the other and say HELLO. */
  fill(...users: string[]): Presence[] {
    const here = users.map((userId) => this.join(this.run.who(userId)));
    this.hello(...here);
    return here;
  }
  /** The same up to the race, two seconds in. */
  start(...users: string[]): Presence[] {
    const here = this.fill(...users);
    this.ready(...here);
    this.rest(2);
    return here;
  }
  /** The race ends: the first seat wins, and each of them drove all the way. */
  finish(karts: [number, number][] = [[0, 100], [1, 100], [2, 0]]): void { this.host.finish(karts); this.loop(); }
}

const scenarios: Record<string, { flag?: 'off'; play(run: Run): void }> = {};
const play = (name: string, body: (run: Run) => void, flag?: 'off') => { scenarios[name] = { play: body, ...(flag ? { flag } : {}) }; };

// ---- quick races
play('quick: from the queue to the prize, and once more', (run) => {
  const first = run.meet([A, B])!;
  const here = first.start(A, B);
  first.finish();
  first.rest(5);
  first.again(here[1]!);
  first.again(here[0]!);
  const second = run.last();
  first.leave(...here);
  second.start(A, B);
  second.finish([[1, 60], [0, 60]]);
  second.rest(70);
  first.rest(70);
});
play('quick: one circuit for all', (run) => { run.meet([A, B], { courseId: 'track02' })!.rest(1); });
play('quick: nobody comes', (run) => { run.meet([A, B])!.rest(40); });
play('quick: one comes and is ready', (run) => { run.meet([A, B])!.start(A); run.last().rest(60); });
play('quick: nobody is ready', (run) => { run.meet([A, B])!.fill(A, B); run.last().rest(50); });
play('quick: a slow line at the start', (run) => {
  const race = run.meet([A, B])!;
  race.fill(A);
  race.rest(43);
  const late = race.join(run.who(B));
  race.rest(4);
  race.hello(late);
  race.rest(5);
});
play('quick: strangers fill the room up', (run) => {
  const race = run.meet([A, B])!;
  for (let n = 20; n < 25; n += 1) race.join(run.who(id(n)));
  race.rest(16);
  for (let n = 24; n < 27; n += 1) race.join(run.who(id(n)));
  race.join(run.who(A));
});
play('quick: who is turned away', (run) => {
  const race = run.meet([A, B])!;
  race.knock(run.who(C), { userId: C, vars: { scope: 'hub' } });
  race.knock(run.who(C), session(C, 'sproto-fighter'));
  race.knock(run.who(C), session(C), { version: 'old' });
  race.knock(run.who(C), session(C), { simVersion: 'old' });
  run.flag('off');
  race.knock(run.who(C));
  race.knock(run.who(A));
  run.flag('on');
  const [a] = race.start(A, B);
  race.knock(run.who(C));
  race.leave(a!);
  run.flag('off');
  race.knock(run.who(A, 2));
});
play('quick: lost and back, a second page, everybody gone', (run) => {
  const race = run.meet([A, B])!;
  const [a, b] = race.start(A, B);
  race.leave(b!);
  race.rest(3);
  const again = race.join(run.who(B, 2));
  race.hello(again);
  const tab = race.join(run.who(A, 2));
  race.loop({ sender: a!, opCode: OP.READY, data: { ready: true } });
  race.leave(a!);
  race.hello(tab);
  race.leave(tab, again);
  race.rest(20);
  race.hello(race.join(run.who(A, 3)));
  race.leave(run.who(A, 3));
  race.rest(40);
});
play('quick: a second page and a reload in the lobby', (run) => {
  const race = run.meet([A, B])!;
  const [a, b] = race.fill(A, B);
  race.ready(b!);
  const tab = race.join(run.who(A, 2));
  race.leave(a!);
  race.hello(tab);
  race.leave(tab);
  race.rest(1);
  const back = race.join(run.who(A, 3));
  race.hello(back);
  race.ready(back);
  race.rest(1);
});
play('quick: messages the hub reads', (run) => {
  const race = run.meet([A, B])!;
  const [a] = race.fill(A, B);
  for (const data of ['', '[1]', 'x'.repeat(3000), '{"name":"admin"}']) race.loop({ sender: a!, opCode: OP.HELLO, data });
  race.loop({ sender: run.who(C), opCode: OP.HELLO, data: '{}' }, { sender: a!, opCode: 99, data: '{}' });
  race.again(a!);
});
for (const [when, until] of [['in the lobby', 'fill'], ['in the race', 'start'], ['after it', 'finish']] as const) {
  for (const kind of ['quick', 'code'] as const) {
    play(`${kind}: signals ${when}`, (run) => {
      const race = kind === 'quick' ? run.meet([A, B])! : run.room();
      if (until === 'fill') race.fill(A, B); else race.start(A, B);
      if (until === 'finish') race.finish();
      for (const signal of [`admit:${C}`, `admit:${B}`, 'admit:nobody', `drop:${B}`, `drop:${C}`, 'metrics', 'anything', '']) race.signal(signal);
      race.knock(run.who(C));
      race.rest(2);
    });
    play(`${kind}: a server stop ${when}`, (run) => {
      const race = kind === 'quick' ? run.meet([A, B])! : run.room();
      if (until === 'fill') race.fill(A, B); else race.start(A, B);
      if (until === 'finish') race.finish();
      race.m.terminate(10, 5);
      race.knock(run.who(A, 2));
    });
  }
}
play('quick: no kart ever finishes', (run) => {
  const race = run.meet([A, B])!;
  race.start(A, B);
  race.host.raceTick = 900 * RATE - 10;
  race.rest(2);
});
play('quick: the race breaks', (run) => {
  const race = run.meet([A, B])!;
  race.start(A, B);
  race.host.next = () => { throw new Error('the race broke'); };
  race.rest(2);
});
play('quick: no race to be had', (run) => {
  run.meet([A]);
  run.meet([A, B], { version: 'old' });
  run.meet([A, B], { simVersion: 'old' });
  run.meet([A, B], { mode: 'trial' });
  run.meet([A, B], { courseId: 'track99' });
  run.mod.call('maint.begin', {}, { deadline: Math.floor(NOW / 1000) + 60 });
  run.meet([A, B]);
  run.mod.call('maint.end', {}, {});
  for (let n = 0; n < 13; n += 1) run.meet([A, B]);
});
play('quick: the switch is off', (run) => {
  run.meet([A, B]);
  run.rpc('racer.version', A);
  run.rpc('racer.room_create', A);
  run.rpc('racer.room_join', A, { code: 'ABCDEF' });
}, 'off');
play('quick: the match cannot be made', (run) => {
  const make = run.mod.nk.matchCreate;
  run.mod.nk.matchCreate = () => { throw new Error('no match'); };
  run.meet([A, B]);
  run.rpc('racer.room_create', A);
  run.mod.nk.matchCreate = make;
  run.meet([A, B]);
});

// ---- rooms with a code
play('code: from the code to the prize, and once more', (run) => {
  const first = run.room([B, C], { courseId: 'track03', maxSeats: 3 });
  first.knock(run.who(id(30)));
  const [a, b, c] = first.start(A, B, C);
  run.rpc('racer.room_join', id(30), { code: first.code });
  first.finish([[2, 100], [0, 40], [1, 80]]);
  first.leave(c!);
  first.again(a!);
  const second = run.last();
  first.hello(b!);
  run.rpc('racer.room_join', id(30), { code: first.code });
  first.leave(a!, b!);
  const [a2, b2] = second.fill(A, B);
  second.join(run.who(C));
  second.knock(run.who(id(31)));
  second.ready(a2!, b2!);
  second.rest(2);
  first.rest(70);
  second.finish([[0, 100], [1, 100], [2, 0]]);
  second.rest(70);
  run.rpc('racer.room_join', id(32), { code: first.code });
});
play('code: alone against the computer', (run) => { const race = run.room([]); race.start(A); race.finish([[0, 100], [1, 0]]); race.rest(65); });
play('code: the first two who are ready', (run) => {
  const race = run.room([B, C]);
  race.join(run.who(C));
  const [a, b] = race.fill(A, B);
  race.ready(a!);
  race.leave(b!);
  race.rest(2);
});
play('code: a room for two is full', (run) => { const race = run.room([B, C], { maxSeats: 2 }); race.fill(A, B); race.knock(run.who(C)); });
play('code: never let in, wrong codes, too many rooms', (run) => {
  const race = run.room([]);
  race.knock(run.who(B));
  for (const code of ['', 'nope', 'ZZZZZZ', race.code.toLowerCase()]) run.rpc('racer.room_join', B, { code });
  for (let n = 0; n < 6; n += 1) run.rpc('racer.room_create', A);
  for (let n = 0; n < 9; n += 1) run.rpc('racer.room_join', C, { code: race.code });
  for (const body of [{ version: 'old' }, { simVersion: 'old' }, { mode: 'trial' }, { courseId: 'track99' }]) run.rpc('racer.room_create', B, body);
  run.mod.call('maint.begin', {}, { deadline: Math.floor(NOW / 1000) + 60 });
  run.rpc('racer.room_create', B);
});
play('code: a lobby that never starts', (run) => { run.room().fill(A, B); run.last().rest(910); });
play('code: the lobby gets empty', (run) => { const race = run.room(); race.leave(...race.fill(A, B)); race.rest(40); });

// ---- once more
play('again: nobody asks', (run) => { const race = run.room(); race.start(A, B); race.finish(); race.rest(70); });
play('again: everybody is gone', (run) => { const race = run.room(); const here = race.start(A, B); race.finish(); race.leave(...here); race.rest(30); });
play('again: odd requests', (run) => {
  const race = run.room([B, C]);
  const [a, b] = race.start(A, B);
  race.again(a!);
  race.finish();
  for (const data of ['', '[]', '{"yes":1}', '{}']) race.loop({ sender: a!, opCode: OP.REMATCH, data });
  race.loop({ sender: run.who(C), opCode: OP.REMATCH, data: { yes: true } });
  race.again(b!);
  for (let n = 0; n < 25; n += 1) race.again(a!);
});
play('again: switched off, a stop ahead, no match to be had', (run) => {
  const race = run.room();
  const [a, b] = race.start(A, B);
  race.finish();
  run.flag('off');
  race.again(a!);
  run.flag('on');
  run.mod.call('maint.begin', {}, { deadline: Math.floor(NOW / 1000) + 60 });
  race.again(a!);
  run.mod.call('maint.end', {}, {});
  const make = run.mod.nk.matchCreate;
  run.mod.nk.matchCreate = () => { throw new Error('no match'); };
  race.again(a!);
  run.mod.nk.matchCreate = make;
  race.again(b!);
  race.rest(1);
});
play('again: one of the group does not come', (run) => {
  const race = run.room();
  const [a] = race.start(A, B);
  race.finish();
  race.again(a!);
  const next = run.last();
  next.start(A);
  next.rest(40);
});
play('again: the next room closes first', (run) => {
  const race = run.room();
  const [a, b] = race.start(A, B);
  race.finish();
  race.again(a!);
  const next = run.last();
  next.rest(31);
  race.rest(2);
  race.again(b!);
  race.leave(a!, b!);
  run.last().start(A, B);
  race.rest(65);
});
play('again: the database is away', (run) => {
  const race = run.room();
  const [a] = race.start(A, B);
  race.finish();
  const write = run.mod.nk.storageWrite;
  run.mod.nk.storageWrite = () => { throw new Error('db down'); };
  race.again(a!);
  race.rest(2);
  run.mod.nk.storageWrite = write;
  race.rest(3);
});
play('again: a quick race lets others in', (run) => {
  const race = run.meet([A, B])!;
  const [a] = race.start(A, B);
  race.finish();
  race.again(a!);
  const next = run.last();
  const [, c] = next.fill(A, C);
  next.ready(run.who(A), c!);
  next.rest(20);
  next.start(B);
});

// ---- the Racing Stripes and the Relics
play('prize: the winner is a guest', (run) => { run.mod.nk.accounts.set(A, { user: { userId: A, username: 'ada' } }); const race = run.room(); race.start(A, B); race.finish(); });
play('prize: the only rival is a guest', (run) => { run.mod.nk.accounts.set(B, { user: { userId: B, username: 'bea' } }); const race = run.room(); race.start(A, B); race.finish(); });
play('prize: the computer drove', (run) => { const race = run.room(); race.start(A, B); race.finish([[0, 49], [1, 100]]); });
play('prize: the database is away', (run) => {
  run.mod.nk.onSql('game.award_event', () => { throw new Error('db down'); });
  const race = run.room();
  race.start(A, B);
  race.finish();
  race.rest(1);
});
play('relics: what the account owns, and a read that fails', (run) => {
  let away = false;
  run.mod.nk.onSql('FROM game.relic_claim', (args) => {
    if (away) throw new Error('db down');
    return Array.from(args[0] as string[]).map((userId) => ({ user_id: userId, relics: JSON.stringify(userId === A ? ['cones_tip'] : []) }));
  });
  const race = run.room([B, C]);
  const [a] = race.fill(A, B);
  away = true;
  race.join(run.who(A, 2));
  race.leave(a!);
  race.join(run.who(C));
});

const seen: Record<string, string[]> = {};
for (const [name, scenario] of Object.entries(scenarios)) {
  const run = new Run(scenario.flag);
  scenario.play(run);
  seen[name] = run.events;
}

if (WRITE) {
  writeFileSync(FILE, `${JSON.stringify(seen, null, 1)}\n`);
  console.log(`racer pin written, ${Object.keys(seen).length} races`);
} else {
  const pinned = JSON.parse(readFileSync(FILE, 'utf8')) as Record<string, string[]>;
  assert.deepEqual(Object.keys(seen), Object.keys(pinned));
  for (const name of Object.keys(pinned)) assert.deepEqual(seen[name], pinned[name], name);
  console.log(`racer pin tests ok, ${Object.keys(pinned).length} races`);
}
