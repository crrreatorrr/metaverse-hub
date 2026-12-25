// The Open World rooms (games/open_world_room.ts, docs/realtime.md "Open World room"): who may join, who sees
// whom, and what each message holds. Every player here keeps what the room sent them and draws it as the game
// does, so a test can ask both "whom do they see" and "what did their computer get".
import assert from 'node:assert/strict';
import { checkRegistrations, loadModule, plain, presence, type LoadedModule, type MatchDriver, type Presence } from '../unit/harness';

const GAME = 'sproto-open-world';
const FLAGS = ['social_friends', 'open_world_presence'];
const OP = { pose: 1, settings: 2, greet: 3, refresh: 4, hello: 11, near: 12, moves: 13, greeted: 14, out: 15 };
/** In the middle of a cell. */
const HERE = [25_600, 1_350, 9_600, 64, 2];
/** A few centimetres from there. */
const step = (cm: number): number[] => [25_600 + cm, 0, 9_600, 0, 1];
const BIGGEST = [589_800, 30_000, 257_000, 255, 5];

let failures = 0;
let ran = 0;
function test(name: string, fn: () => void): void {
  if (!name.includes(process.argv[2] ?? '')) return;
  ran += 1;
  try {
    fn();
  } catch (error) {
    failures += 1;
    console.error(`FAIL ${name}\n${error instanceof Error ? error.stack : String(error)}`);
  }
}

interface Entry { s: number; u: string; c: number; p: number[]; n?: string }
interface Near { t: number; all?: 1; add?: Entry[]; del?: number[] }
interface Moves { t: number; p: number[][] }
interface Mail { op: number; text: string; body: unknown }

const hex = (n: number, width: number) => n.toString(16).padStart(width, '0');
const uuid = (kind: string, n: number) => `${kind.repeat(8)}-0000-4000-8000-${hex(n, 12)}`;

class Player {
  readonly id: string;
  sid: string;
  socket: Presence;
  mail: Mail[] = [];
  /** Slot to entry, as the game would draw it. Null: waits for the next `all`. */
  drawn: Map<number, Entry> | null = null;
  slot = -1;
  pose: number[] = HERE;
  /** Sends a pose every 2 s, as the game does. */
  awake = false;
  posedAt = 0;

  constructor(readonly name: string, readonly n: number) {
    this.id = uuid('a', n);
    this.sid = uuid('b', n);
    this.socket = presence(this.id, name, uuid('c', n));
  }

  get ctx() {
    return { userId: this.id, username: this.name, vars: { scope: 'game', game: GAME, sid: this.sid, ranked: '0' } };
  }

  get(op: number): Mail[] {
    return this.mail.filter((one) => one.op === op);
  }

  sees(): string[] {
    return [...(this.drawn ?? new Map<number, Entry>()).values()].map((one) => one.u).sort();
  }

  take(op: number, text: string): void {
    const body = JSON.parse(text) as unknown;
    this.mail.push({ op, text, body });
    if (op === OP.hello) {
      this.slot = (body as { you: number }).you;
      this.drawn = null;
    } else if (op === OP.near) {
      const near = body as Near;
      if (near.all) this.drawn = new Map();
      if (!this.drawn) throw new Error(`${this.name} got a NEAR before the first "all": ${text}`);
      for (const slot of near.del ?? []) assert.ok(this.drawn.delete(slot), `${this.name}: del of a slot they do not have, ${text}`);
      for (const entry of near.add ?? []) this.drawn.set(entry.s, entry);
    } else if (op === OP.moves) {
      if (!this.drawn) throw new Error(`${this.name} got a MOVES before the first "all"`);
      for (const [slot, ...pose] of (body as Moves).p) {
        const entry = this.drawn.get(slot!);
        if (entry) entry.p = pose;
        else assert.equal(slot, this.slot, `${this.name}: a row of someone they were not shown, ${text}`);
      }
    }
  }
}

/** Accounts, blocks, friends, settings, sessions and flags, as the database has them. */
class World {
  readonly mod: LoadedModule;
  readonly people = new Map<string, Player>();
  readonly edges = new Map<string, number>();
  readonly preference = new Map<string, string>();
  readonly closed = new Set<string>();
  readonly muted = new Set<string>();
  readonly flags = new Map<string, { state: string; allowlist?: string[] }>(FLAGS.map((flag) => [flag, { state: 'on' }]));
  /** Part of a query, to make it fail. */
  readonly broken = new Set<string>();
  room!: MatchDriver;
  private readonly queue: { from: Player; op: number; data: string }[] = [];
  private made = 0;
  /** Nakama starts the plaza and the first world with the hub. */
  get rooms(): number { return [...this.mod.nk.matches.values()].filter((one) => one.module === 'open_world').length; }

  constructor(transform?: (source: string) => string) {
    this.mod = loadModule({ gojaState: true, clock: 1_800_000_000_000, transform });
    const { nk, clock } = this.mod;
    // The fake cache has no end of life, and the checks of the room depend on it.
    const ends = new Map<string, number>();
    const put = nk.localcachePut as (key: string, value: unknown) => void;
    nk.localcachePut = (key: string, value: unknown, ttl?: number) => {
      put(key, value);
      if (ttl) ends.set(key, clock!.now + ttl * 1000);
      else ends.delete(key);
    };
    nk.localcacheGet = (key: string) => {
      if ((ends.get(key) ?? Infinity) <= clock!.now) nk.localcache.delete(key);
      return nk.localcache.has(key) ? nk.localcache.get(key) : null;
    };
    const answer = (pattern: string, rows: (args: unknown[]) => unknown[]) => nk.onSql(pattern, (args, sql) => {
      for (const part of this.broken) if (sql.includes(part)) throw new Error('connection refused');
      return rows(args) as Record<string, unknown>[];
    });
    const list = (value: unknown) => String(value).slice(1, -1).split(',').filter(Boolean);
    const from = (id: unknown, state: number) => [...this.edges].filter(([key, s]) => s === state && key.startsWith(`${String(id)}>`)).map(([key]) => ({ id: key.split('>')[1] }));
    const to = (id: unknown, state: number) => [...this.edges].filter(([key, s]) => s === state && key.endsWith(`>${String(id)}`)).map(([key]) => ({ id: key.split('>')[0] }));
    answer('FROM game.server_flags', ([key]) => {
      const row = this.flags.get(String(key));
      return row ? [{ result: JSON.stringify({ percent: 0, allowlist: [], ...row }) }] : [];
    });
    const open = (sid: unknown, id: unknown) => !this.closed.has(String(sid)) && this.people.get(String(id))?.sid === sid;
    answer('SELECT 1 AS open FROM game.game_session', ([sid, id]) => (open(sid, id) ? [{ open: 1 }] : []));
    answer('source_id = $1::uuid AND state = 0', ([id]) => from(id, 0));
    answer('AND state = 3', ([id]) => [...from(id, 3), ...to(id, 3)]);
    answer('LEFT JOIN game.social_prefs p ON p.user_id = u.id WHERE u.id = ANY', ([ids, sids]) => list(ids)
      .filter((id) => this.people.has(id))
      .map((id) => ({
        id,
        username: this.people.get(id)!.name,
        presence: this.preference.get(id) ?? 'friends',
        open: String(list(sids).some((sid) => open(sid, id))),
        muted: String(this.muted.has(id)),
      })));
  }

  get now(): number {
    return this.mod.clock!.now;
  }

  player(name = `P${this.made + 1}`): Player {
    const one = new Player(name, (this.made += 1));
    this.people.set(one.id, one);
    return one;
  }

  /** As the RPCs of friends.ts do it: what the cache keeps about the two is out of date. */
  relate(a: Player, b: Player, mine: number | null, theirs: number | null = null): void {
    for (const [x, y, state] of [[a, b, mine], [b, a, theirs]] as const) {
      if (state === null) this.edges.delete(`${x.id}>${y.id}`);
      else this.edges.set(`${x.id}>${y.id}`, state);
      (this.mod.global.SocialCall as { remark(nk: unknown, kind: string, id: string): void }).remark(this.mod.nk, 'counts', x.id);
    }
  }
  friends(a: Player, b: Player): void { this.relate(a, b, 0, 0); }
  blocks(a: Player, b: Player): void { this.relate(a, b, 3); }

  start(params: Record<string, string> = { shard: '1' }): this {
    this.room = this.mod.startMatch('open_world', params);
    return this;
  }

  private deliver(): void {
    const { broadcasts } = this.room.dispatcher;
    for (const { opCode, data, presences } of broadcasts) {
      assert.ok(presences, 'the room never sends to everyone');
      for (const to of presences) {
        const one = this.people.get(to.userId);
        if (one?.socket.sessionId === to.sessionId) one.take(opCode, data);
      }
    }
    this.log.push(...broadcasts);
    broadcasts.length = 0;
  }
  readonly log: { opCode: number; data: string; presences: Presence[] | null }[] = [];

  attempt(one: Player, ctx: object = one.ctx, metadata: Record<string, string> = { v: '1' }): string {
    const verdict = this.room.joinAttempt(one.socket, ctx, metadata);
    return verdict.accept ? 'ok' : String(verdict.rejectMessage);
  }

  join(...players: Player[]): void {
    for (const one of players) {
      const [verdict] = this.room.join([one.socket], one.ctx, { v: '1' });
      assert.ok(verdict!.accept, `${one.name}: ${verdict!.rejectMessage}`);
      this.deliver();
    }
  }

  leave(one: Player): void {
    one.awake = false;
    this.room.leave([one.socket]);
    this.deliver();
  }

  say(from: Player, op: number, data: unknown): this {
    if (op === OP.pose && Array.isArray(data)) Object.assign(from, { pose: data, posedAt: this.now });
    this.queue.push({ from, op, data: typeof data === 'string' ? data : JSON.stringify(data) });
    return this;
  }

  /** Sends settings and a pose, and goes on sending poses. */
  stand(one: Player, pose: number[] = HERE, { cls = 1, show = 0, slow = 0 } = {}): void {
    this.say(one, OP.settings, { class: cls, show, slow });
    this.move(one, pose);
    one.awake = true;
  }

  move(one: Player, pose: number[]): void {
    this.say(one, OP.pose, pose);
  }

  hide(one: Player): void {
    one.awake = false;
    this.say(one, OP.pose, '0');
  }

  tick(count = 1): void {
    for (let i = 0; i < count; i += 1) {
      for (const one of this.people.values()) if (one.awake && this.now - one.posedAt >= 2000) this.move(one, one.pose);
      const messages = this.queue.splice(0).map(({ from, op, data }) => ({ sender: from.socket, opCode: op, data }));
      assert.ok(this.room.loop(messages), 'the room goes on');
      this.deliver();
    }
  }

  /** Everyone joins, stands at the same place (or where `at` says) and has been told about the others. */
  gather(players: Player[], at: (i: number) => number[] = () => HERE): void {
    this.join(...players);
    players.forEach((one, i) => this.stand(one, at(i)));
    this.tick(Math.ceil(players.length / 8) + 5);
    this.clear();
  }

  clear(): void {
    for (const one of this.people.values()) one.mail = [];
    this.log.length = 0;
    this.room.dispatcher.clear();
  }

  names(one: Player): string[] {
    return one.sees().map((id) => this.people.get(id)!.name).sort();
  }

  label(): Record<string, unknown> {
    return JSON.parse(this.room.match.label) as Record<string, unknown>;
  }
}

const world = () => new World().start();
const last = <T>(mail: Mail[]): T => mail.at(-1)!.body as T;
/** Does anything this player got name the other, by id or by slot? */
function heardOf(me: Player, other: Player): boolean {
  return me.mail.some(({ op, text, body }) => {
    if (text.includes(other.id)) return true;
    if (op === OP.moves) return (body as Moves).p.some(([slot]) => slot === other.slot);
    return op === OP.greeted && (body as { from: number }).from === other.slot;
  });
}

// ---------------------------------------------------------------- registration

test('registered, and the feature is there only while both flags are on', () => {
  const w = new World();
  assert.deepEqual(checkRegistrations(w.mod.source).issues, []);
  assert.ok(w.mod.registered.matches.has('open_world'));
  assert.ok(w.mod.registered.rpcs.has('openworld.join'));
  const listed = () => plain((w.mod.global.HubFeatures as { list(nk: unknown, id: string, logger: unknown): string[] }).list(w.mod.nk, uuid('a', 1), w.mod.logger)).includes('openworld.v1');
  assert.equal(listed(), true);
  for (const flag of FLAGS) {
    w.flags.delete(flag);
    w.mod.nk.localcache.clear();
    assert.equal(listed(), false, `without ${flag}`);
    w.flags.set(flag, { state: 'on' });
    w.mod.nk.localcache.clear();
  }
  assert.equal(listed(), true);
});

// ---------------------------------------------------------------- openworld.join

type Answer = { matchId?: string; v?: number; error?: string; want?: number; status?: number };

test('openworld.join: who is refused, and with which code', () => {
  const w = new World();
  const one = w.player();
  const ask = (ctx: object = one.ctx, body: unknown = { v: 1 }) => w.mod.call<Answer>('openworld.join', ctx, body);
  const vars = one.ctx.vars;
  assert.equal(ask({ userId: undefined, vars }).error, 'unauthorized');
  assert.equal(ask({ ...one.ctx, vars: { scope: 'hub' } }).error, 'wrong_scope');
  assert.equal(ask({ ...one.ctx, vars: null }).error, 'wrong_scope');
  assert.equal(ask({ ...one.ctx, vars: { ...vars, sid: uuid('b', 999) } }).error, 'session_closed');
  assert.equal(ask({ ...one.ctx, vars: { ...vars, game: 'sproto-racer' } }).error, 'wrong_game');
  const old = ask(one.ctx, { v: 2 });
  assert.deepEqual([old.error, old.want], ['version_mismatch', 1]);
  w.mod.nk.localcache.clear();
  for (const body of ['[]', '1', 'x', {}, { v: '1' }, { v: 1.5 }]) {
    assert.equal(ask(one.ctx, body).error, 'bad_json', JSON.stringify(body));
  }
  assert.equal(w.rooms, 0, 'nobody who was refused got a room');
  w.mod.nk.localcache.clear();
  for (let i = 0; i < 6; i += 1) assert.equal(ask().v, 1);
  assert.equal(ask().error, 'rate_limited');
});

test('openworld.join: both flags have to be on, and an unreadable one is not "off"', () => {
  for (const flag of FLAGS) {
    for (const row of [undefined, { state: 'off' }, { state: 'allowlist', allowlist: [uuid('a', 77)] }]) {
      const w = new World();
      if (row) w.flags.set(flag, row);
      else w.flags.delete(flag);
      const one = w.player();
      assert.equal(w.mod.call<Answer>('openworld.join', one.ctx, { v: 1 }).error, 'unsupported', `${flag} ${JSON.stringify(row)}`);
      assert.equal(w.rooms, 0);
    }
  }
  const w = new World();
  w.broken.add('FROM game.server_flags');
  const failed = w.mod.call<Answer>('openworld.join', w.player().ctx, { v: 1 });
  assert.deepEqual([failed.error, failed.status], ['rpc_failed', 500]);
});

/** Everyone asks for a room and joins it. */
function enter(w: World, one: Player): string {
  const answer = w.mod.call<Answer>('openworld.join', one.ctx, { v: 1 });
  assert.equal(answer.error, undefined, JSON.stringify(answer));
  assert.deepEqual(Object.keys(answer).sort(), ['matchId', 'v'], 'no room number and no count');
  w.room = w.mod.driver(answer.matchId!);
  w.join(one);
  return answer.matchId!;
}

test('openworld.join: rooms fill to 50, there are eight, and the ninth is refused', () => {
  const w = new World();
  const rooms = new Map<string, number>();
  const people: Player[] = [];
  for (let i = 0; i < 400; i += 1) {
    const one = w.player();
    people.push(one);
    const id = enter(w, one);
    rooms.set(id, (rooms.get(id) ?? 0) + 1);
  }
  assert.deepEqual([...rooms.values()], Array(8).fill(50));
  const late = w.player();
  assert.equal(w.mod.call<Answer>('openworld.join', late.ctx, { v: 1 }).error, 'rooms_full');
  assert.equal(w.rooms, 8);
  // One place gets free, and the next one gets it.
  w.room = w.mod.driver([...rooms.keys()][3]!);
  w.leave(people[150]!);
  assert.equal(enter(w, late), [...rooms.keys()][3]);
});

test('openworld.join: a room that Nakama does not list yet counts', () => {
  const w = new World();
  // Eight that are full, of which the listing does not show the last one.
  for (let i = 0; i < 8; i += 1) {
    const id = (w.mod.nk.matchCreate as (module: string, params: object) => string)('open_world', { shard: String(i + 1) });
    w.room = w.mod.driver(id);
    for (let p = 0; p < 50; p += 1) w.join(w.player());
  }
  const [hidden] = [...w.mod.nk.matches.values()].slice(-1);
  const list = w.mod.nk.matchList as (...args: unknown[]) => { matchId: string }[];
  w.mod.nk.matchList = (...args: unknown[]) => list(...args).filter((one) => one.matchId !== hidden!.matchId);
  const recent = (placed: number, at = w.now) => w.mod.nk.localcache.set('shards:recent:open_world', JSON.stringify([{ id: hidden!.matchId, shard: 8, at, placed }]));
  const ask = () => w.mod.call<Answer>('openworld.join', w.player().ctx, { v: 1 });
  recent(50);
  assert.equal(ask().error, 'rooms_full');
  recent(49);
  assert.equal(ask().matchId, hidden!.matchId);
  assert.equal(w.rooms, 8);
});

test('openworld.join: who stands in a room gets it again, also when it is full', () => {
  const w = new World();
  const first = w.player();
  const id = enter(w, first);
  for (let i = 0; i < 59; i += 1) w.join(w.player());
  assert.equal(w.room.match.presences.size, 60);
  assert.equal(w.mod.call<Answer>('openworld.join', first.ctx, { v: 1 }).matchId, id);
  const other = w.mod.call<Answer>('openworld.join', w.player().ctx, { v: 1 }).matchId;
  assert.notEqual(other, id);
  // Later than any note is kept, if the room did not renew it.
  first.awake = true;
  w.stand(first);
  w.tick(5 * 180);
  assert.equal(w.mod.call<Answer>('openworld.join', first.ctx, { v: 1 }).matchId, id);
  w.leave(first);
  assert.equal(w.mod.call<Answer>('openworld.join', first.ctx, { v: 1 }).matchId, other);
  // The room is gone, the note is not.
  w.mod.nk.localcache.set(`owroom:${first.id}`, id);
  w.room.match.ended = true;
  assert.equal(w.mod.call<Answer>('openworld.join', first.ctx, { v: 1 }).matchId, other);
});

// ---------------------------------------------------------------- joining the match

test('the match checks everything itself', () => {
  const w = world();
  const one = w.player();
  const vars = one.ctx.vars;
  assert.equal(w.attempt(one, { ...one.ctx, vars: { scope: 'hub' } }), 'wrong_scope');
  assert.equal(w.attempt(one, { ...one.ctx, vars: null }), 'wrong_scope');
  assert.equal(w.attempt(one, { ...one.ctx, vars: { ...vars, game: 'sproto-racer' } }), 'wrong_game');
  assert.equal(w.attempt(one, { ...one.ctx, vars: { ...vars, sid: uuid('b', 999) } }), 'session_closed');
  assert.equal(w.attempt(one, { ...one.ctx, vars: { ...vars, sid: 'x' } }), 'session_closed');
  assert.equal(w.attempt(one, one.ctx, {}), 'version_mismatch');
  assert.equal(w.attempt(one, one.ctx, { v: '2' }), 'version_mismatch');
  const nobody = w.player();
  nobody.socket = { ...nobody.socket, userId: '' };
  assert.equal(w.attempt(nobody), 'unauthorized');
  for (const flag of FLAGS) {
    w.flags.set(flag, { state: 'off' });
    w.mod.nk.localcache.clear();
    assert.equal(w.attempt(one), 'unsupported', flag);
    w.flags.set(flag, { state: 'on' });
  }
  for (const query of ['FROM game.server_flags', 'FROM game.game_session']) {
    w.broken.add(query);
    w.mod.nk.localcache.clear();
    assert.equal(w.attempt(one), 'try_later', query);
    w.broken.clear();
  }
  assert.equal(w.attempt(one), 'ok');
});

test('sixty connections at most, also while some are still on their way in', () => {
  const w = world();
  const people = Array.from({ length: 61 }, () => w.player());
  for (const one of people.slice(0, 60)) assert.equal(w.attempt(one), 'ok');
  assert.equal(w.attempt(people[60]!), 'full');
  assert.equal(w.attempt(people[0]!), 'ok', 'an account that has its place');
  // None of them ever came, so their places are free again.
  w.room.ticks(51);
  assert.equal(w.attempt(people[60]!), 'ok');
  w.room.ticks(51);
  w.join(people[0]!);
  for (const one of people.slice(1, 60)) assert.equal(w.attempt(one), 'ok');
  assert.equal(w.attempt(people[60]!), 'full');
  w.tick(51);
  assert.equal(w.attempt(people[60]!), 'ok', 'with somebody in the room');
  w.tick(51);
  w.join(...people.slice(1, 60));
  assert.equal(w.attempt(people[60]!), 'full');
  const second = people[7]!;
  second.socket = { ...second.socket, sessionId: uuid('d', 7) };
  assert.equal(w.attempt(second), 'ok', 'a second tab of someone here');
});

test('who takes longer than their place is held is sent away when it has gone to somebody else', () => {
  for (const others of [59, 1]) {
    const w = world();
    const [a, b, ...more] = Array.from({ length: 2 + others }, () => w.player());
    w.join(a!);
    assert.equal(w.attempt(b!), 'ok');
    w.tick(51);
    if (others === 59) w.join(...more);
    else assert.equal(w.attempt(more[0]!), 'ok');
    w.clear();
    const { matchId, state, dispatcher } = w.room.match;
    w.mod.registered.matches.get('open_world')!.matchJoin!(w.mod.ctx({ matchId }), w.mod.logger, w.mod.nk, dispatcher, 60, state, [b!.socket]);
    assert.deepEqual(dispatcher.broadcasts.map((one) => [one.opCode, one.data, one.presences![0]!.userId]), [[OP.out, '{"v":1,"reason":"full"}', b!.id]]);
    assert.deepEqual(plain(dispatcher.kicks), [[b!.socket]]);
  }
});

test('the label says open below fifty, and never how many', () => {
  const w = world();
  assert.deepEqual(w.label(), { game: GAME, kind: 'open_world', shard: 1, max: 60, open: true });
  const people = Array.from({ length: 50 }, () => w.player());
  w.join(...people.slice(0, 49));
  assert.equal(w.label().open, true);
  w.join(people[49]!);
  assert.deepEqual(w.label(), { game: GAME, kind: 'open_world', shard: 1, max: 60, open: false });
  w.leave(people[3]!);
  assert.equal(w.label().open, true);
  assert.equal(w.room.match.tickRate, 5);
  assert.equal(new World().start({ shard: '7' }).label().shard, 7);
});

test('an empty room closes after two minutes, the first one too', () => {
  const w = world();
  assert.equal(w.room.ticks(599), true);
  assert.equal(w.room.ticks(1), false);
  const again = world();
  const one = again.player();
  again.room.ticks(500);
  again.join(one);
  again.stand(one);
  again.tick(900);
  again.leave(one);
  assert.equal(again.room.ticks(599), true);
  assert.equal(again.room.ticks(1), false);
});

test('HELLO comes once, and nobody is seen before settings and a pose have arrived', () => {
  const w = world();
  const [a, b] = [w.player(), w.player()];
  w.join(a);
  assert.deepEqual(a.mail.map(({ op, body }) => [op, body]), [[OP.hello, { v: 1, you: 0 }]]);
  w.stand(a);
  w.tick(2);
  assert.deepEqual(a.get(OP.near).map(({ body }) => Object.keys(body as object)), [['t', 'all']], 'also when nobody is near');
  w.join(b);
  w.tick(3);
  w.move(b, HERE);
  w.tick(3);
  assert.deepEqual([w.names(a), b.mail.map(({ op }) => op)], [[], [OP.hello]], 'a pose alone');
  w.say(b, OP.settings, { class: 2, show: 0, slow: 0 });
  w.tick();
  assert.deepEqual([w.names(a), w.names(b)], [[b.name], [a.name]]);
  assert.equal(b.get(OP.hello).length, 1);
  assert.equal((last<Near>(b.get(OP.near))).all, 1);
  assert.deepEqual(last<Near>(a.get(OP.near)).add, [{ s: b.slot, u: b.id, c: 2, p: HERE }]);
});

test('settings alone show nobody either', () => {
  const w = world();
  const [a, b] = [w.player(), w.player()];
  w.gather([a]);
  w.join(b);
  w.say(b, OP.settings, { class: 1, show: 0, slow: 0 });
  w.tick(5);
  assert.deepEqual([w.names(a), b.get(OP.near)], [[], []]);
});

// ---------------------------------------------------------------- what a client sends

test('good and wrong poses', () => {
  const w = world();
  const [a, b] = [w.player(), w.player()];
  for (const pose of [[25_600, 1_350, 5_800, 64, 2], [419_200, 0, 9_600, 0, 0], [550_400, 4_000, 6_800, 255, 5], [-1000, -5000, -1000, 0, 0], BIGGEST]) {
    if (w.room.match.presences.size === 0) w.gather([a, b], () => pose);
    w.move(a, pose);
    w.move(b, pose);
    w.tick();
    assert.deepEqual(b.drawn!.get(a.slot)?.p, pose);
  }
  w.move(a, HERE);
  w.move(b, HERE);
  w.tick();
  w.clear();
  const wrong = ['[1,2,3,4]', '[1.5,0,0,0,0]', '["1",0,0,0,0]', '[600000,0,0,0,0]', '[0,30001,0,0,0]', '[0,0,0,256,0]', '[0,0,0,0,6]', '[0,0,0,0,0,0]', '1', 'null', '{}', '',
    '[589801,0,0,0,0]', '[-1001,0,0,0,0]', '[0,-5001,0,0,0]', '[0,0,257001,0,0]', '[0,0,-1001,0,0]', '[0,0,0,-1,0]', '[0,0,0,0,-1]', 'x', 'true', '"0"', `[0,0,0,0,0]${' '.repeat(60)}`];
  for (const text of wrong) {
    w.say(a, OP.pose, text);
    w.tick();
    assert.deepEqual([b.get(OP.moves), b.drawn!.get(a.slot)?.p], [[], HERE], text);
  }
  w.say(a, 99, HERE);
  w.tick();
  assert.deepEqual([w.names(b), b.mail], [[a.name], []], 'an unknown number');
});

test('the newest pose of a tick counts, and an unchanged one is not sent again', () => {
  const w = world();
  const [a, b] = [w.player(), w.player()];
  w.gather([a, b]);
  const [first, second] = [step(100), step(200)];
  w.say(a, OP.pose, first).say(a, OP.pose, second).say(a, OP.pose, '[1,2]');
  w.tick();
  assert.deepEqual(b.get(OP.moves).map(({ body }) => (body as Moves).p), [[[a.slot, ...second]]]);
  assert.deepEqual(a.get(OP.moves), [], 'nobody needs their own row alone');
  w.clear();
  w.say(a, OP.pose, second);
  w.tick(20);
  assert.deepEqual([a.mail, b.mail], [[], []]);
});

test('good and wrong settings, and the class counts once', () => {
  const w = world();
  const [a, b] = [w.player(), w.player()];
  w.gather([a]);
  w.join(b);
  w.move(b, HERE);
  b.awake = true;
  for (const text of ['{"class":4,"show":0,"slow":0}', '{"class":1}', '{"class":1,"show":true,"slow":0}', '{"class":-1,"show":0,"slow":0}', '{"class":1,"show":2,"slow":0}', '{"class":1,"show":0,"slow":2}', '[1,0,0]', 'null', '0', `{"class":1,"show":0,"slow":0,"x":"${'é'.repeat(20)}"}`,
    `{"class":1,"show":0,"slow":0,"x":"${'x'.repeat(40)}"}`]) {
    w.say(b, OP.settings, text);
    w.tick();
    assert.deepEqual(w.names(a), [], text);
  }
  w.say(b, OP.settings, { class: 3, show: 0, slow: 0, more: 1 });
  w.tick();
  assert.equal(a.drawn!.get(b.slot)?.c, 3);
  w.say(b, OP.settings, { class: 0, show: 0, slow: 0 });
  w.hide(b);
  w.tick(10);
  w.stand(b, HERE, { cls: 0 });
  w.tick();
  assert.equal(a.drawn!.get(b.slot)?.c, 3);
});

// ---------------------------------------------------------------- hide, silence, idle

test('a hidden player is sent to nobody, and nothing is sent to them', () => {
  const w = world();
  const [a, b] = [w.player(), w.player()];
  w.gather([a, b]);
  // The pose after it in the same tick does not lift it.
  w.hide(a);
  w.say(a, OP.pose, step(1));
  w.tick();
  assert.deepEqual(b.mail.map(({ op, body }) => [op, body]), [[OP.near, { t: (last<Near>(b.mail)).t, del: [a.slot] }]]);
  w.clear();
  w.say(a, OP.pose, step(2)).say(b, OP.pose, step(3));
  w.tick(4);
  assert.deepEqual([a.mail, b.mail], [[], []], 'less than a second later');
  // Shown again after a second, with the newest pose since then, and starting from nothing.
  w.tick();
  assert.deepEqual([w.names(a), w.names(b)], [[b.name], [a.name]]);
  assert.deepEqual(b.drawn!.get(a.slot)?.p, step(2));
  assert.deepEqual([(last<Near>(a.get(OP.near))).all, (last<Near>(b.get(OP.near))).all], [1, undefined]);
  // Without a new pose they stay hidden.
  w.say(a, OP.pose, step(5));
  w.hide(a);
  w.tick(30);
  assert.deepEqual(w.names(b), []);
});

test('ten seconds without a valid pose are the same as a hide', () => {
  const w = world();
  const [a, b] = [w.player(), w.player()];
  w.gather([a, b]);
  a.awake = false;
  w.move(a, HERE);
  w.tick();
  for (let i = 0; i < 49; i += 1) {
    w.say(a, OP.pose, '[1,2,3]');
    w.tick();
  }
  assert.deepEqual(w.names(b), [a.name]);
  w.clear();
  w.tick();
  assert.deepEqual([w.names(b), a.mail], [[], []]);
  w.say(b, OP.pose, step(9));
  w.tick(3);
  assert.deepEqual(a.mail, []);
  w.move(a, HERE);
  w.tick();
  assert.deepEqual([w.names(b), w.names(a), (last<Near>(a.get(OP.near))).all], [[a.name], [b.name], 1]);
});

test('ten minutes without a valid pose end the connection', () => {
  const w = world();
  const [a, b] = [w.player(), w.player()];
  w.gather([a, b]);
  a.awake = false;
  w.move(a, HERE);
  w.tick();
  w.tick(2999);
  assert.deepEqual(a.get(OP.out), []);
  w.tick();
  assert.deepEqual(last(a.mail), { v: 1, reason: 'idle' });
  assert.deepEqual(plain(w.room.dispatcher.kicks), [[a.socket]]);
  assert.deepEqual(b.get(OP.out), []);
  // A connection that never sends anything ends too.
  const c = w.player();
  w.join(c);
  w.tick(3000);
  assert.deepEqual(last(c.mail), { v: 1, reason: 'idle' });
});

/** Sends this many messages at once. The room counts them all, also those it cannot read. */
const many = (w: World, one: Player, count: number) => {
  for (let i = 0; i < count; i += 1) w.say(one, i % 2 ? 99 : OP.refresh, i % 2 ? 'x' : {});
};

test('150 messages at once end that connection only, and its account waits a minute', () => {
  const w = world();
  const [a, b, c] = [w.player(), w.player(), w.player()];
  w.gather([a, b, c]);
  many(w, a, 149);
  w.tick();
  assert.deepEqual([a.get(OP.out), w.room.dispatcher.kicks], [[], []]);
  w.tick(50);
  many(w, a, 150);
  w.move(b, step(3));
  w.tick();
  assert.deepEqual([a.get(OP.out).map(({ body }) => body), plain(w.room.dispatcher.kicks)], [[{ v: 1, reason: 'flood' }], [[a.socket]]]);
  assert.deepEqual([w.names(b), w.names(c)], [[c.name], [b.name]], 'gone for the others in the same tick');
  assert.deepEqual(c.drawn!.get(b.slot)!.p, step(3), 'nobody else lost anything');
  a.awake = false;

  // No other room takes the account either, and nobody asks the database about it.
  const again = { ...a.socket, sessionId: uuid('d', 1) };
  const asked = w.mod.nk.sqlCalls.length;
  const other = w.mod.startMatch('open_world', { shard: '2' });
  for (const room of [w.room, other]) assert.equal(room.joinAttempt(again, a.ctx, { v: '1' }).rejectMessage, 'try_later');
  assert.equal(w.mod.nk.sqlCalls.length, asked);
  assert.equal(other.joinAttempt(b.socket, b.ctx, { v: '1' }).accept, true, 'it is about one account');
  w.tick(299);
  assert.equal(w.attempt(a), 'try_later');
  w.tick();
  assert.equal(w.attempt(a), 'ok');
});

test('who keeps sending far more than the game does is sent away too, a line that hung is not', () => {
  const w = world();
  const [a, b, c] = [w.player(), w.player(), w.player()];
  w.gather([a, b, c]);
  // Three messages a tick are three times what the game sends.
  for (let i = 0; i < 1500; i += 1) {
    many(w, a, 3);
    w.tick();
  }
  // Nakama gives a line up after 25 seconds. What waited until then comes at once, again and again.
  for (let round = 0; round < 4; round += 1) {
    b.awake = false;
    w.tick(124);
    b.awake = true;
    w.say(b, OP.settings, { class: 1, show: 0, slow: 1 }).say(b, OP.refresh, {}).say(b, OP.greet, { to: a.slot });
    for (let i = 0; i < 125; i += 1) w.move(b, step(i));
    w.tick();
    for (let i = 0; i < 25; i += 1) {
      w.move(b, step(i));
      w.tick();
    }
  }
  assert.deepEqual(w.room.dispatcher.kicks, []);
  assert.deepEqual([w.names(a), w.names(b)], [[b.name, c.name], [a.name, c.name]]);
  let ticks = 0;
  while (!c.get(OP.out).length && ticks < 100) {
    many(w, c, 30);
    w.tick();
    ticks += 1;
  }
  assert.deepEqual([ticks, last(c.mail)], [6, { v: 1, reason: 'flood' }]);
  assert.equal(w.room.dispatcher.kicks.length, 1);
});

// ---------------------------------------------------------------- blocks and friends

test('a blocked pair is never in each other\'s messages, whoever blocked', () => {
  for (const turned of [false, true]) {
    const w = world();
    const [a, b, c] = [w.player(), w.player(), w.player()];
    if (turned) w.blocks(b, a);
    else w.blocks(a, b);
    w.join(a, b, c);
    for (const one of [a, b, c]) w.stand(one);
    for (let i = 0; i < 40; i += 1) {
      [a, b, c].forEach((one, n) => w.move(one, step(i * 10 + n)));
      if (i % 16 === 0) for (const one of [a, b]) w.say(one, OP.greet, { to: c.slot });
      w.tick();
    }
    assert.deepEqual([heardOf(a, b), heardOf(b, a)], [false, false], `turned ${turned}`);
    assert.deepEqual([w.names(a), w.names(b), w.names(c)], [[c.name], [c.name], [a.name, b.name]]);
    assert.ok(heardOf(a, c) && heardOf(c, a) && heardOf(c, b));
    assert.ok(c.get(OP.greeted).length >= 2);
    // Everyone still gets where the others go.
    assert.deepEqual(a.drawn!.get(c.slot)?.p, c.pose);
  }
});

test('a block that comes later takes both away in the next tick after REFRESH, and looks like leaving', () => {
  for (const turned of [false, true]) {
    const w = world();
    const [a, b, c] = [w.player(), w.player(), w.player()];
    w.gather([a, b, c]);
    const [blocker, other] = turned ? [b, a] : [a, b];
    w.blocks(blocker, other);
    w.say(blocker, OP.refresh, {});
    w.tick();
    assert.deepEqual([w.names(a), w.names(b), w.names(c)], [[c.name], [c.name], [a.name, b.name]]);
    assert.deepEqual(other.mail.map(({ op, body }) => [op, Object.keys(body as object), (body as Near).del]), [[OP.near, ['t', 'del'], [blocker.slot]]]);
    w.clear();
    for (let i = 0; i < 20; i += 1) {
      for (const one of [a, b, c]) w.move(one, step(i * 7));
      w.say(blocker, OP.greet, { to: c.slot });
      w.tick();
    }
    assert.deepEqual([heardOf(a, b), heardOf(b, a)], [false, false]);
    // And lifted again, by the plaza this time: nobody tells the room.
    w.relate(blocker, other, null);
    w.tick(151);
    assert.deepEqual([w.names(a), w.names(b)], [[b.name, c.name].sort(), [a.name, c.name].sort()]);
  }
});

test('without REFRESH a block counts within 30 seconds', () => {
  const w = world();
  const [a, b] = [w.player(), w.player()];
  w.gather([a, b]);
  w.blocks(a, b);
  w.tick(151);
  assert.deepEqual([w.names(a), w.names(b)], [[], []]);
});

test('REFRESH works once in two seconds, and one that comes sooner is not lost', () => {
  const w = world();
  const [a, b] = [w.player(), w.player()];
  w.gather([a, b]);
  w.say(a, OP.refresh, {});
  w.tick();
  w.blocks(a, b);
  w.say(a, OP.refresh, {});
  w.tick(9);
  assert.deepEqual(w.names(a), [b.name]);
  w.tick();
  assert.deepEqual([w.names(a), w.names(b)], [[], []]);
  w.relate(a, b, null);
  for (const wrong of ['1', '[]', 'null', `{"a":"${'x'.repeat(20)}"}`]) w.say(a, OP.refresh, wrong);
  w.tick(20);
  assert.deepEqual(w.names(a), [], 'a wrong body asks for nothing');
});

test('blocks or friends that cannot be read: sees nobody and is seen by nobody', () => {
  for (const query of ['AND state = 3', 'AND state = 0']) {
    const w = world();
    const [a, b, c] = [w.player(), w.player(), w.player()];
    w.gather([a, b]);
    w.broken.add(query);
    w.join(c);
    w.stand(c);
    w.tick(5);
    assert.deepEqual([w.names(a), c.get(OP.near)], [[b.name], []], `${query}: from the start`);
    // Somebody who was seen until now.
    w.clear();
    w.relate(a, c, null);
    w.say(a, OP.refresh, {});
    w.tick();
    assert.deepEqual([w.names(a), w.names(b)], [[], []], `${query}: later`);
    assert.deepEqual(a.mail.map(({ body }) => (body as Near).del), [[b.slot]]);
    w.clear();
    for (let i = 0; i < 10; i += 1) {
      for (const one of [a, b, c]) w.move(one, step(i * 7));
      w.tick();
    }
    assert.deepEqual([a.mail, b.mail, c.mail], [[], [], []]);
    // It is tried again every five seconds.
    w.broken.clear();
    w.tick(26);
    assert.deepEqual([w.names(a), w.names(b), w.names(c)], [[b.name, c.name], [a.name, c.name], [a.name, b.name]]);
    assert.equal((a.get(OP.near)[0]!.body as Near).all, 1);
  }
});

test('"friends only" works both ways, for friends on both sides', () => {
  const w = world();
  const [a, friend, stranger, half] = [w.player('Ann'), w.player('Fred'), w.player('Sam'), w.player('Hal')];
  w.friends(a, friend);
  w.relate(a, half, 0, null);
  w.join(a, friend, stranger, half);
  for (const one of [friend, stranger, half]) w.stand(one);
  w.stand(a, HERE, { show: 1 });
  for (let i = 0; i < 30; i += 1) {
    for (const one of [a, friend, stranger, half]) w.move(one, step(i * 11 + one.n));
    w.say(a, OP.greet, { to: friend.slot }).say(stranger, OP.greet, { to: friend.slot });
    w.tick();
  }
  assert.deepEqual([w.names(a), w.names(friend), w.names(stranger), w.names(half)], [['Fred'], ['Ann', 'Hal', 'Sam'], ['Fred', 'Hal'], ['Fred', 'Sam']]);
  for (const one of [stranger, half]) assert.deepEqual([heardOf(one, a), heardOf(a, one)], [false, false], one.name);
  assert.deepEqual([a.drawn!.get(friend.slot)?.p, friend.drawn!.get(a.slot)?.p], [friend.pose, a.pose]);
});

test('"friends only" works at once, "everyone" five seconds after the last change', () => {
  const w = world();
  const [a, b] = [w.player(), w.player()];
  w.gather([a, b]);
  const show = (value: number) => w.say(a, OP.settings, { class: 1, show: value, slow: 0 });
  show(1);
  w.tick();
  assert.deepEqual([w.names(a), w.names(b)], [[], []]);
  show(0);
  w.tick(24);
  assert.deepEqual([w.names(a), w.names(b)], [[], []]);
  w.tick();
  assert.deepEqual([w.names(a), w.names(b)], [[b.name], [a.name]]);
  show(1);
  w.tick();
  assert.deepEqual(w.names(b), []);
});

// ---------------------------------------------------------------- names

test('a stranger\'s message never holds a name, a friend\'s does', () => {
  const w = world();
  const [ann, bob, sam] = [w.player('Ann'), w.player('Bob_B'), w.player('SamTheStranger')];
  w.friends(ann, bob);
  w.gather([ann, bob, sam]);
  for (const one of [ann, bob, sam]) one.mail = [];
  // Everything again, so that the entries are in the mail.
  for (const one of [ann, bob, sam]) w.hide(one);
  w.tick(6);
  for (const one of [ann, bob, sam]) w.stand(one);
  w.tick(2);
  assert.equal(ann.drawn!.get(bob.slot)?.n, 'Bob_B');
  assert.equal(bob.drawn!.get(ann.slot)?.n, 'Ann');
  assert.deepEqual([...sam.drawn!.values()].map((one) => Object.keys(one)), [['s', 'u', 'c', 'p'], ['s', 'u', 'c', 'p']]);
  assert.equal(sam.mail.length > 0, true);
  for (const { text } of sam.mail) assert.doesNotMatch(text, /Ann|Bob_B|SamTheStranger|"n"/);
  for (const { text } of [...ann.mail, ...bob.mail]) assert.doesNotMatch(text, /SamTheStranger/);
});

test('a name is left out when it is empty, not allowed, or its owner is not to be found', () => {
  const shown = (name: string, preference?: string) => {
    const w = world();
    const [a, b] = [w.player('Ann'), w.player(name)];
    w.friends(a, b);
    if (preference) w.preference.set(b.id, preference);
    w.gather([a, b]);
    assert.deepEqual(a.sees(), [b.id], 'they are still seen');
    return a.drawn!.get(b.slot)?.n;
  };
  assert.equal(shown('Kenji'), 'Kenji');
  assert.equal(shown('Kenji', 'everyone'), 'Kenji');
  assert.equal(shown('Kenji', 'nobody'), undefined);
  assert.equal(shown('<b>K"i</b>'), 'bKib');
  assert.equal(shown('A'.repeat(40)), 'A'.repeat(24));
  assert.equal(shown('日本'), undefined);
  assert.equal(shown('   '), undefined);
  assert.equal(shown('fuck'), undefined);
});

test('a name comes and goes with the friendship and the preference', () => {
  const w = world();
  const [a, b] = [w.player('Ann'), w.player('Bob')];
  w.gather([a, b]);
  const name = () => a.drawn!.get(b.slot)?.n;
  w.friends(a, b);
  w.say(a, OP.refresh, {});
  w.tick(2);
  assert.equal(name(), 'Bob');
  assert.deepEqual(last<Near>(a.get(OP.near)).del, undefined, 'the same person goes on');
  w.preference.set(b.id, 'nobody');
  w.say(b, OP.refresh, {});
  w.tick();
  assert.deepEqual([name(), w.names(a)], [undefined, ['Bob']]);
  w.preference.delete(b.id);
  w.tick(151);
  assert.equal(name(), 'Bob');
  w.relate(a, b, null);
  w.say(b, OP.refresh, {});
  w.tick();
  assert.deepEqual([name(), b.drawn!.get(a.slot)?.n], [undefined, undefined]);
  // Not read: not shown.
  w.friends(a, b);
  w.say(a, OP.refresh, {});
  w.tick(11);
  assert.equal(name(), 'Bob');
  w.broken.add('LEFT JOIN game.social_prefs');
  w.tick(151);
  assert.deepEqual([name(), w.names(a)], [undefined, ['Bob']]);
});

// ---------------------------------------------------------------- waves

test('a wave goes to everyone who sees it, and only the person greeted gets "to"', () => {
  const w = world();
  const [a, b, c, far] = [w.player(), w.player(), w.player(), w.player()];
  w.gather([a, b, c, far], (i) => (i === 3 ? [400_000, 0, 9_600, 0, 0] : HERE));
  w.say(a, OP.greet, { to: b.slot });
  w.tick();
  const heard = (one: Player) => one.get(OP.greeted).map(({ body }) => body);
  assert.deepEqual([heard(a), heard(b), heard(c), heard(far)], [[], [{ from: a.slot, to: b.slot }], [{ from: a.slot }], []]);
  // One in three seconds.
  w.say(a, OP.greet, { to: c.slot });
  w.tick(14);
  w.say(a, OP.greet, { to: c.slot });
  w.tick();
  assert.equal(heard(b).length, 2, 'the third second is over');
  assert.deepEqual(heard(c).at(-1), { from: a.slot, to: c.slot });
  w.tick(20);
  w.clear();
  for (const wrong of ['{"to":120}', '{"to":-1}', '{"to":"4"}', `{"to":${a.slot}}`, `{"to":${far.slot}}`, '{"to":77}', '{}', '1', `{"to":${b.slot}${' '.repeat(30)}}`]) {
    w.say(a, OP.greet, wrong);
    w.tick();
    assert.deepEqual([...heard(a), ...heard(b), ...heard(c), ...heard(far)], [], wrong);
  }
  // None of them used up the turn.
  w.say(a, OP.greet, { to: b.slot });
  w.tick();
  assert.equal(heard(b).length, 1);
});

test('a wave from someone muted or hidden is dropped', () => {
  const w = world();
  const [a, b] = [w.player(), w.player()];
  w.muted.add(a.id);
  w.gather([a, b]);
  w.say(a, OP.greet, { to: b.slot });
  w.tick(20);
  assert.deepEqual([b.get(OP.greeted), a.get(OP.greeted)], [[], []]);
  w.muted.clear();
  w.tick(150);
  w.say(a, OP.greet, { to: b.slot });
  w.hide(a);
  w.tick();
  assert.deepEqual(b.get(OP.greeted), []);
  w.tick(5);
  w.stand(a);
  w.tick();
  w.say(a, OP.greet, { to: b.slot });
  w.tick();
  assert.equal(b.get(OP.greeted).length, 1);
});

test('a wave is dropped while it cannot be read whether its sender is muted', () => {
  const w = world();
  const [a, b] = [w.player(), w.player()];
  w.broken.add('FROM game.chat_mute');
  w.gather([a, b]);
  const wave = () => {
    w.say(a, OP.greet, { to: b.slot });
    w.tick(16);
  };
  wave();
  assert.deepEqual([w.names(b), b.get(OP.greeted)], [[a.name], []], 'seen, but not heard of');
  w.broken.clear();
  w.tick(26);
  wave();
  assert.equal(b.get(OP.greeted).length, 1, 'read again after five seconds');
  // It was readable once, and is not any more.
  w.muted.add(a.id);
  w.broken.add('FROM game.chat_mute');
  w.tick(151);
  w.clear();
  wave();
  assert.deepEqual(b.get(OP.greeted), []);
});

// ---------------------------------------------------------------- near and far, and the size of it all

test('near is the own cell and the eight around it', () => {
  const w = world();
  const [a, b] = [w.player(), w.player()];
  // Cell 4 goes from 25600 to 31999, so cells 3 to 5 are near.
  w.gather([a, b], () => [25_600, 0, 25_600, 0, 0]);
  const near = (x: number, z: number, y = 0) => {
    w.move(b, [x, y, z, 0, 0]);
    w.tick();
    assert.deepEqual(w.names(a).length, w.names(b).length);
    return w.names(a).length === 1;
  };
  assert.deepEqual([near(19_200, 25_600), near(19_199, 25_600), near(38_399, 25_600), near(38_400, 25_600)], [true, false, true, false]);
  assert.deepEqual([near(25_600, 19_200), near(25_600, 19_199), near(25_600, 38_399), near(25_600, 38_400)], [true, false, true, false]);
  assert.deepEqual([near(19_200, 38_399), near(19_199, 38_400), near(25_600, 25_600, 30_000)], [true, false, true]);
  // At the edges of the world, where a cell has the number -1, and between the last cell of a row and the next one.
  const corners = [[-1000, -1000], [-1000, 257_000], [589_800, -1000], [589_800, 257_000]];
  for (const [i, from] of corners.entries()) {
    for (const [j, to] of corners.entries()) {
      w.move(a, [from[0]!, 0, from[1]!, 0, 0]);
      assert.equal(near(to[0]!, to[1]!), i === j, `${String(from)} to ${String(to)}`);
    }
  }
});

test('who is near keeps getting rows, who is far gets none', () => {
  const w = world();
  const [a, b, c] = [w.player(), w.player(), w.player()];
  w.gather([a, b, c], (i) => [i * 6_400, 0, 9_600, 0, 0]);
  assert.deepEqual([w.names(a), w.names(b), w.names(c)], [[b.name], [a.name, c.name], [b.name]]);
  for (let i = 0; i < 10; i += 1) {
    [a, b, c].forEach((one, n) => w.move(one, [n * 6_400 + i, 0, 9_600, 0, 1]));
    w.tick();
    assert.deepEqual([a.drawn!.get(b.slot)?.p, b.drawn!.get(c.slot)?.p, c.drawn!.get(b.slot)?.p], [b.pose, c.pose, b.pose]);
  }
  assert.deepEqual([heardOf(a, c), heardOf(c, a)], [false, false]);
});

test('sixty people in one spot: every message stays under 2,600 bytes, and everyone sees all others', () => {
  const w = world();
  const people = Array.from({ length: 60 }, (_, i) => w.player(`W${'w'.repeat(21)}${hex(i, 2)}`));
  // Friends with the longest names, the largest numbers and the highest slots.
  for (let i = 0; i < 60; i += 1) w.join(w.player());
  for (const one of [...w.people.values()].slice(60)) w.leave(one);
  people.forEach((a, i) => people.slice(i + 1).forEach((b) => w.friends(a, b)));
  w.join(...people);
  assert.equal(Math.min(...people.map((one) => one.slot)), 60);
  for (const one of people) w.stand(one, BIGGEST, { cls: 3 });
  let ticks = 0;
  while (people.some((one) => one.sees().length < 59)) {
    people.forEach((one, i) => w.move(one, [BIGGEST[0]! - i, 30_000, 257_000, 255, 5]));
    w.tick();
    ticks += 1;
    assert.ok(ticks <= 16, 'eight lists a tick and sixteen entries a message');
  }
  for (let i = 0; i < 10; i += 1) {
    people.forEach((one, n) => w.move(one, [BIGGEST[0]! - 100 - i - n, 30_000, 257_000, 255, 5]));
    w.tick();
  }
  const longest = (op: number) => Math.max(...people.flatMap((one) => one.get(op)).map(({ text }) => Buffer.byteLength(text)));
  assert.ok(longest(OP.near) > 1_900 && longest(OP.near) <= 2_600, `NEAR ${longest(OP.near)}`);
  assert.ok(longest(OP.moves) > 1_850 && longest(OP.moves) <= 2_600, `MOVES ${longest(OP.moves)}`);
  assert.equal(last<Moves>(people[0]!.get(OP.moves)).p.length, 60);
  // One text for all, not sixty.
  w.clear();
  people.forEach((one, n) => w.move(one, [BIGGEST[0]! - 300 - n, 30_000, 257_000, 255, 5]));
  w.tick();
  assert.equal(w.log.length, 1);
});

test('NEAR brings sixteen at a time, the nearest first', () => {
  const w = world();
  const me = w.player();
  const others = Array.from({ length: 40 }, () => w.player());
  // The later they joined, the nearer they are.
  w.gather(others, (i) => [25_600 + (40 - i) * 100, 0, 9_600, 0, 0]);
  w.join(me);
  w.stand(me, [25_600, 0, 9_600, 0, 0]);
  // The farthest one sees me at once and waves. I have not been told of them yet.
  w.say(others[0]!, OP.greet, { to: me.slot });
  w.tick(3);
  assert.deepEqual([me.get(OP.greeted), others[1]!.get(OP.greeted).length], [[], 1]);
  const adds = me.get(OP.near).map(({ body }) => (body as Near).add!.map((one) => (one.p[0]! - 25_600) / 100));
  assert.deepEqual(adds.map((one) => one.length), [16, 16, 8]);
  assert.deepEqual(adds.flat(), Array.from({ length: 40 }, (_, i) => i + 1));
  assert.deepEqual(me.get(OP.near).map(({ body }) => (body as Near).all), [1, undefined, undefined]);
});

test('with "slow" the rows come in two of five ticks and hold everything since the last ones', () => {
  const w = world();
  const [a, b, c] = [w.player(), w.player(), w.player()];
  w.gather([a, b, c]);
  w.say(a, OP.settings, { class: 1, show: 0, slow: 1 });
  while (w.room.match.tick % 5 !== 2) w.tick();
  w.clear();
  const got: number[] = [];
  for (let i = 0; i < 10; i += 1) {
    // B moves once, right after a tick with rows, and then only C.
    if (i === 0) w.move(b, step(1));
    w.move(c, step(i));
    const before = a.get(OP.moves).length;
    w.tick();
    if (a.get(OP.moves).length > before) got.push(w.room.match.tick % 5);
  }
  assert.deepEqual(got, [0, 2, 0, 2]);
  assert.deepEqual((a.get(OP.moves)[0]!.body as Moves).p.map(([slot]) => slot).sort(), [b.slot, c.slot]);
  assert.deepEqual((a.get(OP.moves)[1]!.body as Moves).p.map(([slot]) => slot), [c.slot]);
  assert.equal(b.get(OP.moves).length, 10);
  // Who comes, goes or waves is never held back.
  while (w.room.match.tick % 5 !== 2) w.tick();
  w.clear();
  w.say(b, OP.greet, { to: a.slot });
  w.hide(c);
  w.tick();
  assert.deepEqual(a.mail.map(({ op }) => op), [OP.near, OP.greeted]);
});

test('within a tick: OUT, then NEAR, then MOVES, then GREETED', () => {
  const w = world();
  const [a, b, c, d] = [w.player(), w.player(), w.player(), w.player()];
  w.gather([a, b, c, d]);
  w.closed.add(c.sid);
  w.say(c, OP.refresh, {});
  w.move(b, step(7));
  w.say(b, OP.greet, { to: a.slot });
  w.tick();
  const ops = w.log.map(({ opCode }) => opCode);
  assert.deepEqual(ops, [OP.out, OP.near, OP.near, OP.near, OP.moves, OP.greeted, OP.greeted]);
  assert.deepEqual(a.mail.map(({ op }) => op), [OP.near, OP.moves, OP.greeted]);
});

test('"t" is the room\'s own clock: it never goes back, whatever the computer\'s clock does', () => {
  const w = world();
  const [a, b] = [w.player(), w.player()];
  w.gather([a, b]);
  const times: number[] = [];
  for (let i = 0; i < 10; i += 1) {
    if (i === 4) w.mod.clock!.now -= 3_600_000;
    if (i === 7) w.mod.clock!.now += 1_000;
    w.move(a, step(i));
    b.posedAt = a.posedAt = w.now;
    w.tick();
    times.push(last<Moves>(b.get(OP.moves)).t);
  }
  assert.deepEqual(times.slice(1).map((t, i) => t - times[i]!), [200, 200, 200, 200, 200, 200, 1200, 200, 200]);
  assert.ok(times[0]! < 10_000, 'it starts with the room');
  assert.deepEqual(w.names(b), [a.name], 'nobody disappeared');
});

// ---------------------------------------------------------------- connections and slots

test('a second connection of an account replaces the first', () => {
  const w = world();
  const [a, b] = [w.player(), w.player()];
  w.gather([a, b]);
  const [oldSocket, oldSlot] = [a.socket, a.slot];
  const [verdict] = w.room.join([{ ...oldSocket, sessionId: uuid('d', 1) }], a.ctx, { v: '1' });
  assert.ok(verdict!.accept);
  assert.deepEqual(w.room.dispatcher.broadcasts.map((one) => [one.opCode, JSON.parse(one.data), one.presences![0]!.sessionId]), [
    [OP.out, { v: 1, reason: 'replaced' }, oldSocket.sessionId],
    [OP.hello, { v: 1, you: 2 }, uuid('d', 1)],
  ]);
  assert.deepEqual(plain(w.room.dispatcher.kicks), [[oldSocket]]);
  // Nakama says that the old one has left. That is not the new one.
  a.socket = { ...oldSocket, sessionId: uuid('d', 1) };
  w.room.leave([oldSocket]);
  assert.equal(w.mod.nk.localcache.get(`owroom:${a.id}`), w.room.match.matchId);
  a.take(OP.hello, '{"v":1,"you":2}');
  w.room.dispatcher.clear();
  w.stand(a);
  // The old connection has no say any more.
  w.room.loop([{ sender: oldSocket, opCode: OP.pose, data: '0' }]);
  w.room.dispatcher.clear();
  b.drawn!.delete(oldSlot);
  w.tick();
  assert.deepEqual([w.names(a), w.names(b), a.slot === oldSlot], [[b.name], [a.name], false]);
});

test('whoever leaves is gone for the others in the next tick', () => {
  const w = world();
  const [a, b] = [w.player(), w.player()];
  w.gather([a, b]);
  w.leave(a);
  assert.equal(w.mod.nk.localcache.has(`owroom:${a.id}`), false);
  w.tick();
  assert.deepEqual(b.mail.map(({ op, body }) => [op, (body as Near).del]), [[OP.near, [a.slot]]]);
});

test('a slot rests as long as it can, and a join never fails for want of one', () => {
  const w = world();
  const keep = w.player();
  w.join(keep);
  const used: number[] = [];
  for (let i = 0; i < 300; i += 1) {
    const one = w.player();
    w.join(one);
    used.push(one.slot);
    w.leave(one);
    w.room.ticks(1);
  }
  assert.ok(used.every((slot) => slot >= 0 && slot < 120 && slot !== keep.slot));
  for (let i = 119; i < used.length; i += 1) assert.ok(!used.slice(i - 118, i).includes(used[i]!), 'all others came before it');
});

test('somebody new in a slot is somebody new to everyone', () => {
  const w = world();
  const [a, friend] = [w.player('Ann'), w.player('Fred')];
  w.friends(a, friend);
  w.gather([a, friend]);
  // All other slots have been used since, so the next one gets Fred's.
  for (let i = 0; i < 118; i += 1) {
    const one = w.player();
    w.join(one);
    w.leave(one);
  }
  const slot = friend.slot;
  w.leave(friend);
  for (let i = 0; i < 118; i += 1) {
    const one = w.player();
    w.join(one);
    w.leave(one);
  }
  const next = w.player('Newcomer');
  w.join(next);
  assert.equal(next.slot, slot);
  w.stand(next);
  w.tick(2);
  assert.deepEqual(a.sees(), [next.id]);
  assert.equal(a.drawn!.get(slot)?.n, undefined);
});

// ---------------------------------------------------------------- the checks every 30 seconds

test('a closed session, a deleted account and a flag that goes off end the connection within 30 seconds', () => {
  for (const [reason, change] of [
    ['session_closed', (w: World, one: Player) => w.closed.add(one.sid)],
    ['session_closed', (w: World, one: Player) => { w.people.delete(one.id); }],
    ['off', (w: World) => w.flags.set('social_friends', { state: 'off' })],
    ['off', (w: World) => w.flags.delete('open_world_presence')],
  ] as const) {
    const w = world();
    const [a, b] = [w.player(), w.player()];
    w.gather([a, b]);
    change(w, a);
    // People who are gone get no mail here, so look at what the room sent.
    for (let i = 0; i < 151; i += 1) {
      if (b.get(OP.out).length === 0) w.tick();
      else w.room.loop([]);
    }
    const out = w.log.concat(w.room.dispatcher.broadcasts).filter((one) => one.opCode === OP.out);
    const mine = out.filter((one) => one.presences![0]!.userId === a.id);
    assert.deepEqual(mine.map((one) => JSON.parse(one.data)), [{ v: 1, reason }], String(change));
    assert.equal(out.length, reason === 'off' ? 2 : 1);
    assert.ok(plain(w.room.dispatcher.kicks).some(([one]) => one!.sessionId === a.socket.sessionId));
    assert.equal(w.mod.nk.localcache.has(`owroom:${a.id}`), false);
  }
});

test('a flag, a session or a name that cannot be read ends nothing', () => {
  for (const query of ['FROM game.server_flags', 'LEFT JOIN game.social_prefs']) {
    const w = world();
    const [a, b] = [w.player(), w.player()];
    w.gather([a, b]);
    w.broken.add(query);
    const asked = () => w.mod.nk.sqlCalls.filter((call) => call.sql.includes('LEFT JOIN game.social_prefs')).length;
    const before = asked();
    w.tick(500);
    // Every 5 seconds from the first failed check on, which comes within 30. Every 30 would be 10 times at most.
    assert.ok(asked() - before >= 12, `asked ${asked() - before} times in 100 seconds`);
    assert.deepEqual([w.names(a), w.names(b), w.room.dispatcher.kicks], [[b.name], [a.name], []], query);
    assert.ok(w.mod.logger.lines.filter((line) => line.message.startsWith('open world')).length <= 3, 'the log is not flooded');
    // Read again soon after it works.
    w.broken.clear();
    w.closed.add(a.sid);
    w.tick(51);
    assert.deepEqual(last(a.mail), { v: 1, reason: 'session_closed' });
  }
});

test('the checks are spread, and one query answers for many', () => {
  const w = world();
  const people = Array.from({ length: 60 }, () => w.player());
  w.gather(people);
  const about = () => w.mod.nk.sqlCalls.filter((call) => call.sql.includes('LEFT JOIN game.social_prefs'));
  const size = (call: { args: unknown[] }) => String(call.args[0]).split(',').length;
  assert.deepEqual(about().map(size), [8, 8, 8, 8, 8, 8, 8, 4], 'they all came at once');
  const before = about().length;
  w.tick(150);
  const calls = about().slice(before).map(size);
  assert.ok(Math.max(...calls) <= 8 && calls.length < 60, `${calls.length} queries for up to ${Math.max(...calls)}`);
  const checked = new Set(about().slice(before).flatMap((call) => String(call.args[0]).slice(1, -1).split(',')));
  assert.equal(checked.size, 60);
});

// ---------------------------------------------------------------- the end, and trouble

test('a server stop tells everyone and ends at once', () => {
  const w = world();
  const [a, b] = [w.player(), w.player()];
  w.gather([a, b]);
  w.room.terminate(10);
  assert.deepEqual(w.room.dispatcher.broadcasts.map((one) => [one.opCode, one.data, one.presences!.length]), [[OP.out, '{"v":1,"reason":"restart"}', 2]]);
  assert.equal(w.room.match.ended, true);
  const empty = world();
  const { matchId, state, dispatcher } = empty.room.match;
  const answer = empty.mod.registered.matches.get('open_world')!.matchTerminate!(empty.mod.ctx({ matchId }), empty.mod.logger, empty.mod.nk, dispatcher, 1, state, 10);
  assert.equal(answer, null, 'there is nothing to save, so nothing to wait for');
  assert.deepEqual([dispatcher.broadcasts, empty.mod.logger.lines.filter((line) => line.level === 'error')], [[], []]);
});

test('nothing makes a handler throw', () => {
  const w = world();
  const [a, b, c] = [w.player(), w.player(), w.player()];
  w.gather([a, b]);
  const { nk } = w.mod;
  const real = { sqlQuery: nk.sqlQuery, localcacheGet: nk.localcacheGet, localcachePut: nk.localcachePut };
  const fails = () => { throw new Error('broken'); };
  nk.sqlQuery = nk.localcacheGet = nk.localcachePut = fails as never;
  assert.equal(w.attempt(c), 'try_later');
  for (const one of [a, b]) w.say(one, OP.refresh, {}).say(one, OP.greet, { to: 0 }).say(one, OP.greet, { to: 1 });
  w.tick(200);
  w.room.leave([c.socket]);
  w.room.join([{ ...a.socket, sessionId: uuid('d', 1) }], a.ctx, { v: '1' });
  w.leave(b);
  w.tick(5);
  Object.assign(nk, real);
  assert.ok(w.mod.logger.lines.filter((line) => line.level === 'error').length <= 5, 'the log is not flooded');
  // Bytes that are no text.
  w.room.loop([{ sender: a.socket, opCode: OP.pose, data: new Uint8Array([0xff, 0xfe]) }]);
});

test('after a tick that failed everyone starts again from nothing', () => {
  const w = world();
  const [a, b, c] = [w.player(), w.player(), w.player()];
  w.gather([a, b, c]);
  const { dispatcher } = w.room;
  const send = dispatcher.broadcastMessage;
  let calls = 0;
  // The second message of the tick fails, so one has it and the others do not.
  dispatcher.broadcastMessage = (...args) => {
    calls += 1;
    if (calls === 2) throw new Error('broken');
    send(...args);
  };
  w.leave(c);
  w.tick();
  dispatcher.broadcastMessage = send;
  w.tick();
  assert.deepEqual([w.names(a), w.names(b)], [[b.name], [a.name]]);
  assert.deepEqual([last<Near>(a.get(OP.near)).all, last<Near>(b.get(OP.near)).all], [1, 1]);
});

// ---------------------------------------------------------------- everything at once, against the rule itself

test('random play: nobody ever gets anything about someone they may not see, and sees everyone they may', () => {
  for (const seed of [1, 2, 3, 4]) {
    let state = seed * 7919;
    const random = (n: number) => {
      state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
      return Math.floor((state / 2 ** 32) * n);
    };
    const w = world();
    const people = Array.from({ length: 14 }, (_, i) => w.player(`Player ${i}`));
    const show = new Map<Player, number>();
    const hidden = new Set<Player>();
    const here = new Set<Player>();
    const refreshed = new Map<Player, number>();
    const near = (a: Player, b: Player) => [0, 2].every((axis) => Math.abs(Math.floor(a.pose[axis]! / 6400) - Math.floor(b.pose[axis]! / 6400)) <= 1);
    const edge = (a: Player, b: Player) => w.edges.get(`${a.id}>${b.id}`);
    const friends = (a: Player, b: Player) => edge(a, b) === 0 && edge(b, a) === 0;
    const may = (a: Player, b: Player) => a !== b && here.has(a) && here.has(b) && !hidden.has(a) && !hidden.has(b) && near(a, b)
      && edge(a, b) !== 3 && edge(b, a) !== 3 && (friends(a, b) || (!show.get(a) && !show.get(b)));
    const place = () => [random(4) * 6400 + random(6400), random(3000), random(3) * 6400 + random(6400), random(256), random(6)];

    for (let round = 0; round < 150; round += 1) {
      const one = people[random(people.length)]!;
      const other = people[random(people.length)]!;
      const action = random(9);
      if (!here.has(one)) {
        one.socket = { ...one.socket, sessionId: uuid('e', round) };
        w.join(one);
        here.add(one);
        hidden.delete(one);
        show.set(one, random(4) === 0 ? 1 : 0);
        w.stand(one, place(), { show: show.get(one)!, slow: random(4) === 0 ? 1 : 0 });
      } else if (action === 0) {
        w.leave(one);
        here.delete(one);
      } else if (action === 1) {
        w.hide(one);
        hidden.add(one);
      } else if (action === 2 && hidden.has(one)) {
        hidden.delete(one);
        one.awake = true;
        w.move(one, place());
      } else if (action === 3 && !show.get(one)) {
        show.set(one, 1);
        w.say(one, OP.settings, { class: 0, show: 1, slow: 0 });
      } else if (action === 4 && one !== other && here.has(other) && w.now - (refreshed.get(one) ?? 0) >= 2000) {
        [() => w.friends(one, other), () => w.blocks(one, other), () => w.relate(one, other, null), () => w.relate(one, other, 0)][random(4)]!();
        w.say(one, OP.refresh, {});
        refreshed.set(one, w.now);
      } else if (action === 5 && here.has(other)) {
        w.say(one, OP.greet, { to: other.slot });
      }
      for (const mover of people) if (here.has(mover) && !hidden.has(mover) && random(2)) w.move(mover, random(8) ? [mover.pose[0]!, random(3000), mover.pose[2]!, random(256), 1] : place());

      // The room is told of everything in this tick, so from here on the rule holds for every message.
      for (let step = 0; step < 6; step += 1) {
        for (const reader of people) reader.mail = [];
        w.tick();
        for (const reader of people) {
          if (!here.has(reader) || hidden.has(reader)) assert.deepEqual(reader.mail.filter(({ op }) => op !== OP.hello), [], `seed ${seed} round ${round}`);
          for (const subject of people) {
            if (subject === reader || may(reader, subject)) continue;
            assert.equal(here.has(subject) && heardOf(reader, subject), false, `seed ${seed} round ${round}: ${reader.name} heard of ${subject.name}`);
          }
        }
      }
      for (const reader of people) {
        if (!here.has(reader) || hidden.has(reader)) continue;
        assert.deepEqual(reader.sees(), people.filter((subject) => may(reader, subject)).map((subject) => subject.id).sort(), `seed ${seed} round ${round}: ${reader.name}`);
        for (const subject of people) {
          if (!may(reader, subject)) continue;
          const drawn = reader.drawn!.get(subject.slot)!;
          assert.deepEqual([drawn.p, drawn.n], [subject.pose, friends(reader, subject) ? subject.name : undefined], `seed ${seed} round ${round}`);
        }
      }
    }
  }
});

test('settings that come before the matchJoin of their connection count (early_messages.ts)', () => {
  const w = world();
  const [ann, ben] = [w.player('ann'), w.player('ben')];
  // The first one finds an empty room, the second one does not.
  for (const one of [ann, ben]) {
    assert.equal(w.attempt(one), 'ok');
    w.stand(one, HERE, { cls: 3 });
    w.tick();
    w.join(one);
  }
  // The page tells its position again every two seconds, and its settings only once.
  w.tick(30);
  assert.deepEqual([w.names(ann), w.names(ben)], [['ben'], ['ann']]);
  assert.equal(ann.drawn!.get(ben.slot)!.c, 3);
});

if (failures) {
  console.error(`${failures} of ${ran} open world room tests failed`);
  process.exit(1);
}
console.log(`open world room: ${ran} tests ok`);
