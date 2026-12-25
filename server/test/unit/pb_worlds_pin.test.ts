// The People's Bitcoin: what `pb.worlds` and a world do for a player who comes without a party, byte for byte.
//
// pb_worlds_pin.json holds everything the module did in the scenarios below: every answer, every message and who got
// it, every kick, log line, storage and database call in order, and each match that was made. It was recorded with the
// module of commit e376e7a2, before party trips could lead into a world. The one thing left out is `was` in the row of
// a world that got a new match, the ids of its earlier matches, which came after it (docs/games/pb-world.md). The last
// scenario was recorded with the module of commit 70f072ae, before friends in the hub came onto the list of a player who
// has the switch.
//
// The host of the world is a stub here, so a new game bundle does not change the file. To record again after a change
// that is meant to be seen: PB_WORLDS_PIN=write npx tsx server/test/unit/pb_worlds_pin.test.ts
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadModule, plain, presence, type LoadedModule, type MatchDriver } from './harness';

const FILE = fileURLToPath(new URL('./pb_worlds_pin.json', import.meta.url));
const WRITE = process.env.PB_WORLDS_PIN === 'write';
const NOW = 1_700_000_000_000;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [ANN, BEN, CAT] = [id(1), id(2), id(3)];
const OP = { HELLO: 1, CHAT: 3, SOCIAL: 5 };

type Call = (...args: unknown[]) => unknown;
interface Outbound { op: number; data: string; to: string[] | null }
interface Named { id: string; name: string }
type Lists = { friends: Named[]; ignores: Named[] };

class Run {
  readonly events: string[] = [];
  readonly mod: LoadedModule;
  private readonly matches: string[] = [];
  private readonly sim: string;
  /** What the stub of the host sends with its next loop. */
  readonly next: { messages: Outbound[]; kick: string[]; save?: string[] } = { messages: [], kick: [] };
  /** The lists of the players in the world. Without them the stub has no `viewOf`. */
  lists: Record<string, Lists> | null = null;

  constructor(env: Record<string, string> = {}) {
    this.mod = loadModule({ clock: NOW, gojaState: true, env });
    this.sim = String(this.mod.global.PB_SIM_VERSION);
    this.stubHost();
    this.watch();
  }

  /** A host that says what it was asked. Everybody with a session of the game may come in. */
  private stubHost(): void {
    const { global } = this.mod;
    const { next } = this;
    const note = (text: string): void => this.note(text);
    const createWorldHost = ({ worldNo, io }: { worldNo: number; io: { saveCharacters(rows: object[]): unknown } }) => {
      const { lists } = this;
      const here = new Set<string>();
      const say = (what: string, ...args: unknown[]) => note(`host ${worldNo} ${what} ${JSON.stringify(args)}`);
      const flush = () => ({ messages: next.messages.splice(0), kick: next.kick.splice(0) });
      return {
        joinAttempt(p: { userId: string }, vars: { scope?: string } | null) {
          say('joinAttempt', p, vars);
          return vars?.scope === 'game' ? { accept: true } : { accept: false, reason: 'not_game_session' };
        },
        join(list: { userId: string }[]) { say('join', list); for (const p of list) here.add(p.userId); },
        leave(list: { userId: string }[]) { say('leave', list); for (const p of list) here.delete(p.userId); },
        message: (...args: unknown[]) => say('message', ...args),
        loop() {
          const saved = next.save?.splice(0) ?? [];
          if (saved.length) note(`saved ${JSON.stringify(io.saveCharacters(saved.map((userId) => ({ userId, data: { player: { social: lists![userId] } } }))))}`);
          return flush();
        },
        signal(data: string) { say('signal', data); return 'offline'; },
        shutdown() { say('shutdown'); return { messages: [], kick: [...here] }; },
        label: () => `world ${worldNo}`,
        size: () => here.size,
        ...(lists ? { viewOf: (userId: string) => (here.has(userId) ? { player: { displayName: userId, social: lists[userId] } } : undefined) } : {}),
      };
    };
    global.PbSim = Object.create(global.PbSim as object, { createWorldHost: { value: createWorldHost } }) as object;
  }

  /** Everything the module does to the outside, in the order in which it does it. */
  private watch(): void {
    const { nk, logger } = this.mod;
    (logger.lines as unknown as { push: Call }).push = (line) => { const { level, message } = line as { level: string; message: string }; this.note(`log ${level} ${message}`); return 0; };
    (nk.sqlCalls as unknown as { push: Call }).push = (call) => { const { kind, sql, args } = call as { kind: string; sql: string; args: unknown[] }; this.note(`sql ${kind} ${sql} ${JSON.stringify(args)}`); return 0; };
    for (const name of ['storageRead', 'storageWrite', 'storageDelete', 'matchSignal']) {
      const real = nk[name] as Call;
      nk[name] = (...args: unknown[]) => {
        this.note(`${name} ${JSON.stringify(args, (key, value: unknown) => (key === 'was' ? undefined : value))}`);
        return real(...args);
      };
    }
    const create = nk.matchCreate as Call;
    nk.matchCreate = (...args: unknown[]) => {
      const matchId = String(create(...args));
      this.matches.push(matchId);
      this.note(`matchCreate ${JSON.stringify(args)} is ${matchId}`);
      return matchId;
    };
  }

  note(text: string): void {
    let line = text.split(this.sim).join('<sim>');
    this.matches.forEach((match, n) => { line = line.split(match).join(`<match ${n + 1}>`); });
    this.events.push(line.replace(/"version":"v\d+"/g, '"version":"<version>"'));
  }

  /** One call of pb.worlds, with its answer as it goes to the page. */
  worlds(env?: Record<string, string>, userId: string | undefined = ANN): { world: number; matchId: string }[] {
    try {
      const answer = this.mod.call<{ worlds: { world: number; matchId: string }[] }>('pb.worlds', { userId, vars: {}, ...(env ? { env } : {}) });
      this.note(`answer ${JSON.stringify(answer)}`);
      return answer.worlds;
    } catch (error) {
      this.note(`refused ${JSON.stringify(error)}`);
      return [];
    }
  }

  /** Makes a world count this many players. */
  fill(matchId: string, players: number): void {
    const { presences } = this.mod.driver(matchId).match;
    presences.clear();
    for (let n = 0; n < players; n += 1) presences.set(`filler ${n}`, presence(`filler ${n}`));
  }

  /** The world with everything it sends in the record. */
  world(matchId: string): MatchDriver {
    const m = this.mod.driver(matchId);
    const d = m.dispatcher as unknown as Record<'broadcasts' | 'kicks' | 'labels', { push: Call }>;
    d.broadcasts.push = (message) => {
      const { opCode, data, presences, reliable } = message as MatchDriver['dispatcher']['broadcasts'][number];
      this.note(`send ${opCode} to ${(presences ?? []).map((p) => p.sessionId).join()} reliable ${reliable} ${data}`);
      return 0;
    };
    d.kicks.push = (gone) => { this.note(`kick ${(gone as { sessionId: string }[]).map((p) => p.sessionId).join()}`); return 0; };
    d.labels.push = (label) => { this.note(`relabel ${String(label)}`); return 0; };
    return m;
  }
}

const scenarios: Record<string, (run: Run) => void> = {
  'the first call makes the worlds, the second one finds them': (run) => { run.worlds(); run.worlds(); },
  'without a login': (run) => { run.mod.nk.sqlCalls.length = 0; run.worlds(undefined, ''); },
  'the ignore list is copied first': (run) => {
    const { nk } = run.mod;
    nk.onSql('FROM game.server_flags', () => [{ result: JSON.stringify({ state: 'on', allowlist: [], percent: 0 }) }]);
    nk.onSql(/AS stays FROM users/, () => [{ id: BEN, stays: 'true' }]);
    nk.storage.set(`pb_character/main/${ANN}`, { value: { save: { player: { social: { ignores: [{ id: BEN, name: 'ben' }] } } } }, version: 'saved', permissionRead: 0, permissionWrite: 0 });
    run.worlds();
    run.worlds();
  },
  'a world is busy from 90 players, and the next number opens when all are': (run) => {
    const [one, two] = run.worlds().map((world) => ({ matchId: world.matchId })) as [{ matchId: string }, { matchId: string }];
    for (const [a, b] of [[89, 0], [90, 0], [100, 89], [90, 90]] as const) { run.fill(one.matchId, a); run.fill(two.matchId, b); run.worlds(); }
    // The third is there now, and stays when the others have places again.
    run.fill(one.matchId, 3);
    const three = run.worlds()[2]!;
    for (const world of [one, two, three]) run.fill(world.matchId, 95);
    run.worlds();
  },
  'PB_WORLDS says how many there are at least': (run) => { for (const count of ['1', '3.7', '0', 'many', '']) run.worlds({ PB_WORLDS: count }); },
  'no more than 50, however busy they are': (run) => {
    const all = run.worlds({ PB_WORLDS: '60' });
    for (const world of all) run.fill(world.matchId, 90);
    run.worlds({ PB_WORLDS: '60' });
  },
  'a world whose match has ended gets another one': (run) => {
    const [one] = run.worlds();
    run.mod.driver(one!.matchId).match.ended = true;
    run.worlds();
    run.worlds();
  },
  'two calls register the same world': (run) => {
    const { nk } = run.mod;
    const write = nk.storageWrite as Call;
    for (const times of [1, 3]) {
      let left = times;
      nk.storageWrite = (rows: unknown) => {
        if (left > 0) {
          left -= 1;
          // Somebody else was first.
          if (times === 1) write((rows as { value: object }[]).map((row) => ({ ...row, value: { matchId: 'theirs', world: 1 } })));
          throw new Error('Storage write rejected - version check failed.');
        }
        return write(rows);
      };
      nk.storage.clear();
      run.worlds();
      nk.storageWrite = write;
    }
  },
  'a visit': (run) => {
    const [one] = run.worlds();
    const m = run.world(one!.matchId);
    const session = (who: string) => ({ userId: who, vars: { scope: 'game', game: 'peoples-bitcoin', sid: id(90) } });
    const [ann, ben, cat] = [presence(ANN, 'ann', 'socket-a'), presence(BEN, 'ben', 'socket-b'), presence(CAT, 'cat', 'socket-c')];
    run.note(`from the plaza ${JSON.stringify(plain(m.joinAttempt(cat, { userId: CAT, vars: { scope: 'hub' } })))}`);
    for (const who of [ann, ben]) run.note(`join ${JSON.stringify(plain(m.join([who], session(who.userId))))}`);
    run.next.messages.push({ op: 101, data: '{"welcome":true}', to: [ANN] }, { op: 102, data: '{"all":true}', to: null });
    m.loop([{ sender: ann, opCode: OP.HELLO, data: { proto: 1, sim: 'any' } }]);
    m.loop([{ sender: ben, opCode: OP.CHAT, data: { ch: 'public', text: 'hello' } }]);
    // A second tab takes over from the first.
    const again = presence(ANN, 'ann', 'socket-a2');
    m.join([again], session(ANN));
    m.leave([ann]);
    // Nothing a party would say to a room means anything here.
    for (const signal of [`drop:${BEN}`, `admit:${CAT}`, '{"t":"kick"}']) run.note(`signal ${JSON.stringify(m.signal(signal))}`);
    run.next.kick.push(BEN);
    m.loop([]);
    m.leave([ben]);
    m.ticks(2);
    m.terminate(5);
  },
  'lists of friends while the switch is off': (run) => {
    const cat = { id: CAT, name: 'cat' };
    run.lists = { [ANN]: { friends: [cat], ignores: [] }, [BEN]: { friends: [], ignores: [cat] } };
    const [one] = run.worlds();
    const m = run.world(one!.matchId);
    const [ann, ben] = [presence(ANN, 'ann', 'socket-a'), presence(BEN, 'ben', 'socket-b')];
    for (const who of [ann, ben]) m.join([who], { userId: who.userId, vars: { scope: 'game', game: 'peoples-bitcoin', sid: id(90) } });
    const social = (friends: object[]) => ({ op: 106, data: JSON.stringify({ friends, ignores: [], filters: {} }), to: [ANN] });
    for (const data of [{ op: 'addFriend', name: 'ben' }, { op: 'delFriend', name: 'cat' }, { op: 'addIgnore', name: 'cat' }, { op: 'delIgnore', name: 'cat' }]) {
      run.next.messages.push({ op: 104, data: '{"ch":"system","text":"cat has logged in."}', to: [ANN] }, social([{ name: 'cat', world: 2 }]));
      m.loop([{ sender: ann, opCode: OP.SOCIAL, data }]);
    }
    run.next.save = [ANN, BEN];
    // Two of the rounds in which a world looks at the hub.
    m.ticks(310);
    run.next.messages.push(social([{ name: 'cat', world: null }]));
    m.leave([ann]);
    run.next.save = [ANN];
    m.ticks(30);
    run.note(`lists ${JSON.stringify(run.lists)}`);
    m.terminate(5);
  },
};

const seen: Record<string, string[]> = {};
for (const [name, play] of Object.entries(scenarios)) {
  const run = new Run();
  run.events.length = 0;
  play(run);
  seen[name] = run.events;
}

if (WRITE) {
  writeFileSync(FILE, `${JSON.stringify(seen, null, 1)}\n`);
  console.log(`pb worlds pin written, ${Object.keys(seen).length} scenarios`);
} else {
  const pinned = JSON.parse(readFileSync(FILE, 'utf8')) as Record<string, string[]>;
  assert.deepEqual(Object.keys(seen), Object.keys(pinned));
  for (const name of Object.keys(pinned)) assert.deepEqual(seen[name], pinned[name], name);
  console.log(`pb worlds pin tests ok, ${Object.keys(pinned).length} scenarios`);
}
