// Scripted Sproto Arcade co-op rooms, and everything their sockets get to see of them. `arcade_coop_before.json` is
// what the match sent before it kept records for the check (docs/contracts/result-checks.md);
// arcade_coop_records.test.ts plays the same rooms with the records off and on and compares every message.
import { presence, type LoadedModule, type MatchDriver, type Presence } from '../unit/harness';

export const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const sid = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`;
/** Player n, on their first socket or a later one. */
export const P = (n: number, socket = 'a'): Presence => presence(uid(n), `p${n}`, `sess-${n}${socket}`);
export const GAME = (n: number) => ({ userId: uid(n), vars: { scope: 'game', game: 'sproto-arcade', sid: sid(n) } });
export const OP = { HELLO: 1, LOBBY: 2, START: 3, READY: 4, GO: 5, INPUT: 10, HASH: 11, DESYNC: 12, SNAPSHOT: 13, RESULT: 14, OUTCOME: 15, PEER: 16, SEAT_DROP: 17, PING: 18, CANCEL: 19 };

type Sent = { sender: Presence; opCode: number; data: object };
export const say = (sender: Presence, opCode: number, data: object): Sent => ({ sender, opCode, data });
export const clear = (level: number, tick: number, over: object = {}) => ({ status: 'clear', level, tick, god: false, ...over });

export interface Script {
  /** What each room's sockets got, by the name of the room. */
  rooms: Record<string, string[]>;
  /** The SQL of all rooms, in order. */
  sql: string[];
}

/** Opens rooms on `mod`. `sims`: what the two pages say in HELLO; leave one out for a page that says nothing. */
export function scripted(mod: LoadedModule, sims: [string?, string?] = []) {
  // The same seeds and codes every time.
  let ids = 0;
  mod.nk.uuidv4 = () => uid((ids += 1));
  mod.nk.onSql(/game\.earn_tickets/, () => [{ result: JSON.stringify({ balance: 20, capped: false }) }]);
  mod.nk.onSql(/game\.apply_event/, () => [{ result: JSON.stringify({ granted: 'breakwater_coin' }) }]);
  const rooms: Script['rooms'] = {};

  function room(name: string, level: number, how: 'code' | 'quick' = 'code') {
    mod.nk.localcache.clear(); // Six rooms a minute are the limit.
    const at = how === 'code'
      ? mod.call<{ match_id: string; code: string }>('arcade.coop_create', GAME(1), { level, pilot: 'sproto' })
      : { ...mod.call<{ match_id: string }>('arcade.coop_quick', GAME(1), { level, pilot: 'sproto' }), code: '' };
    const m: MatchDriver = mod.driver(at.match_id);
    const lines: string[] = [];
    rooms[name] = lines;
    lines.push(`${how} ${at.code} label ${m.match.label}`);
    /** Writes down what the match did since the last call. */
    const note = (what: string) => {
      const d = m.dispatcher;
      lines.push(`# ${what}${m.match.ended ? ' (over)' : ''}`);
      for (const b of d.broadcasts) lines.push(`${b.opCode} > ${(b.presences ?? []).map((p) => p.sessionId).join(',')} ${b.data}`);
      for (const kick of d.kicks) lines.push(`kick ${JSON.stringify(kick)}`);
      for (const label of d.labels) lines.push(`label ${label}`);
      d.clear();
    };
    const api = {
      m,
      id: at.match_id,
      join: (n: number, socket = 'a') => { const [verdict] = m.join([P(n, socket)], GAME(n)); note(`join ${n}${socket} ${JSON.stringify(verdict)}`); },
      leave: (n: number, socket = 'a') => { m.leave([P(n, socket)]); note(`leave ${n}${socket}`); },
      loop: (what: string, ...messages: Sent[]) => { m.loop(messages); note(what); },
      ticks: (count: number) => { m.ticks(count); note(`${count} loops`); },
      terminate: () => { m.terminate(1, 90); note('terminate'); },
      /** The two pages' HELLOs. */
      hello: () => ([1, 2] as const).map((n) => say(P(n), OP.HELLO, { v: 1, pilot: n === 1 ? 'sproto' : 'goldie', level, ...(sims[n - 1] === undefined ? {} : { sim: sims[n - 1] }) })),
      /** Both in, both said hello, both ready. */
      start: () => {
        if (how === 'code') mod.call('arcade.coop_join', GAME(2), { code: at.code });
        else mod.call('arcade.coop_quick', GAME(2), { level, pilot: 'goldie' });
        api.join(1);
        api.join(2);
        api.loop('hello', ...api.hello());
        api.loop('ready', say(P(1), OP.READY, {}), say(P(2), OP.READY, {}));
        return api;
      },
      /** Both seats' frames for ticks 5 to `ticks`, and a hash every 60. `mask2`: what seat 1 holds. */
      play: (ticks: number, mask2 = 6) => {
        for (let from = 5; from <= ticks; from += 28) {
          const frames = (mask: number) => Array.from({ length: Math.min(28, ticks - from + 1) }, (_, i) => (i % 9 ? mask : 0));
          m.loop([say(P(1), OP.INPUT, { seat: 0, from, frames: frames(5) }), say(P(2), OP.INPUT, { seat: 1, from, frames: frames(mask2) })]);
        }
        for (let tick = 60; tick <= ticks; tick += 60) m.loop([say(P(1), OP.HASH, { tick, hash: `h${tick}` }), say(P(2), OP.HASH, { tick, hash: `h${tick}` })]);
        note(`play to ${ticks}`);
        return api;
      },
    };
    return api;
  }
  return { room, rooms };
}

export function playScript(mod: LoadedModule, sims: [string?, string?] = []): Script {
  const { room, rooms } = scripted(mod, sims);
  const before = mod.nk.sqlCalls.length;

  for (const [name, level, how] of [['level 1 cleared', 1, 'code'], ['quick room cleared', 5, 'quick']] as const) {
    const r = room(name, level, how).start().play(130);
    r.loop('frames twice, and what is refused', say(P(1), OP.INPUT, { from: 100, frames: [9, 9] }), say(P(1), OP.INPUT, { from: -1, frames: [1] }), say(P(1), OP.INPUT, { from: 3, frames: [1024] }), say(P(2), OP.INPUT, { from: 1.5, frames: [1] }), say(P(2), OP.HASH, { tick: -60, hash: 'x' }));
    r.loop('ping', say(P(2), OP.PING, { c: 42 }));
    r.loop('one result', say(P(1), OP.RESULT, clear(level, 130)));
    r.loop('the other', say(P(2), OP.RESULT, clear(level, 130)), say(P(2), OP.PING, { c: 'after' }));
    r.loop('too late', say(P(1), OP.RESULT, clear(level, 130)), say(P(1), OP.HASH, { tick: 130, hash: 'end' }));
    r.leave(1);
    r.ticks(60);
  }
  for (const [name, a, b, mask2] of [
    ['a wipe', { status: 'wipe' }, { status: 'wipe' }, 6], ['no agreement', {}, { status: 'wipe' }, 6], ['god mode', {}, { god: true }, 6],
    ['another level', { level: 3 }, { level: 3 }, 6], ['one of them idle', {}, {}, 0],
  ] as const) {
    const r = room(name, 2).start().play(70, mask2);
    r.loop('results', say(P(1), OP.RESULT, clear(2, 70, a)), say(P(2), OP.RESULT, clear(2, 70, b)));
    r.leave(1);
    r.leave(2);
    r.loop('empty');
  }
  {
    const r = room('snapshots and three failed checks', 3).start().play(70);
    r.loop('first', say(P(1), OP.HASH, { tick: 120, hash: 'a' }), say(P(2), OP.HASH, { tick: 120, hash: 'b' }));
    r.loop('from the wrong seat', say(P(2), OP.SNAPSHOT, { tick: 120, state: 'x' }));
    r.loop('whole', say(P(1), OP.SNAPSHOT, { tick: 120, state: { x: 1 } }));
    r.loop('in parts', say(P(1), OP.SNAPSHOT, { tick: 121, part: 1, parts: 2, data: 'end' }), say(P(1), OP.SNAPSHOT, { tick: 121, part: 0, parts: 2, data: 'start ' }));
    for (const tick of [180, 240]) r.loop('next', say(P(1), OP.HASH, { tick, hash: 1 }), say(P(2), OP.HASH, { tick, hash: 2 }));
    r.ticks(61);
  }
  {
    const r = room('back in time', 4).start().play(70);
    r.leave(2);
    r.ticks(30);
    r.join(2, 'b');
    r.loop('ready again', say(P(2, 'b'), OP.READY, {}), say(P(1), OP.SNAPSHOT, { tick: 70, state: 's' }));
    // A new socket before the hub noticed that the old one is gone.
    r.join(1, 'b');
    r.loop('results', say(P(1, 'b'), OP.RESULT, clear(4, 70)), say(P(2, 'b'), OP.RESULT, clear(4, 70)));
    r.ticks(61);
  }
  {
    const r = room('one stays', 6).start().play(70);
    r.leave(2);
    r.ticks(450);
    r.join(2, 'b');
    r.leave(1);
    r.join(1, 'b');
    r.loop('alone', say(P(1, 'b'), OP.INPUT, { from: 71, frames: [5, 5, 5, 5] }), say(P(1, 'b'), OP.HASH, { tick: 120, hash: 'z' }));
    r.loop('result', say(P(1, 'b'), OP.RESULT, clear(6, 74)));
    r.ticks(61);
  }
  {
    const r = room('both gone', 7).start().play(70);
    r.leave(1);
    r.leave(2);
    r.ticks(451);
  }
  {
    const r = room('left while loading', 8);
    r.join(1);
    r.join(2);
    r.loop('another protocol, another level', say(P(1), OP.HELLO, { v: 2, pilot: 'sproto', level: 8 }), say(P(2), OP.HELLO, { v: 1, pilot: 'goldie', level: 9 }));
    r.loop('hello', ...r.hello());
    r.leave(2);
    r.ticks(512);
  }
  {
    const r = room('never loaded', 9);
    r.join(1);
    r.join(2);
    r.loop('hello', ...r.hello());
    r.ticks(3700);
  }
  room('server stopped in the middle', 10).start().play(70).terminate();
  {
    const r = room('nobody came', 14);
    r.join(1);
    r.ticks(18100);
  }
  return { rooms, sql: mod.nk.sqlCalls.slice(before).map((call) => call.sql.slice(0, 80)) };
}
