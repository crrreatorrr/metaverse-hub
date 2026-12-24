// Scripted online duels of Sproto Duel, and everything their sockets get to see of them. `sproto_arena_before.json`
// is what the match sent before it kept records for the check (docs/contracts/result-checks.md);
// sproto_arena_records.test.ts plays the same duels with the records off and on and compares every message.
import { createHash } from 'node:crypto';
import { presence, type LoadedModule, type MatchDriver, type Presence } from '../unit/harness';

export const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const sid = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`;
/** Player n, on their first socket or a later one. */
export const P = (n: number, socket = 'a'): Presence => presence(uid(n), `p${n}`, `sess-${n}${socket}`);
export const GAME = (n: number) => ({ userId: uid(n), vars: { scope: 'game', game: 'sproto', sid: sid(n), ranked: '1' } });
export const OP = { HELLO: 1, START: 2, SIGNAL: 3, INPUT: 10, SNAPSHOT: 11, ROUND: 12, RESULT: 13, OUTCOME: 14, CANCEL: 15, PEER: 16, PING: 17, FORFEIT: 18, ACCEPT: 19, DECLINE: 20, FOUND: 21, ACCEPT_END: 22, REMATCH: 23, REMATCH_STATE: 24, PIECE: 26 };

/** The same seeds, host seats and room codes every time. Pass it as `transform`. */
export const sameDice = (source: string) => `(function () { var s = 7; Math.random = function () { s = (s * 16807) % 2147483647; return s / 2147483647; }; })();\n${source}`;

export type Sent = { sender: Presence; opCode: number; data: string | object };
export const say = (sender: Presence, opCode: number, data: string | object): Sent => ({ sender, opCode, data });

// ---------------------------------------------------------------- what the two pages send

/** The guest's page counts its ticks from its own start. */
export const FIRST_TICK = 5000;
/** One made-up frame of the guest: tick, move x and z, facing, aim x, y and z, buttons. */
export function frame(tick: number): number[] {
  const k = tick - FIRST_TICK;
  return [tick, [0, 90, 127, -64][(k >> 5) & 3]!, k & 64 ? -90 : 127, (33000 + 37 * k) & 0xffff, Math.round(900 * Math.sin(k / 40)), 120 + (k & 7), -970 + (k >> 3), (k % 50 === 0 ? 1 << (2 + ((k / 50) % 12)) : 0) | ((k >> 4) & 3)];
}
/** The guest's INPUT for hub tick t: its two new frames after the two of the message before. */
export const input = (t: number): string => inputAt(FIRST_TICK + 2 * t, FIRST_TICK);
/** An INPUT with the new frames `from` and `from + 1`, of a page whose first frame was number `first`. */
export function inputAt(from: number, first: number): string {
  return JSON.stringify({ t: from, f: [from - 2, from - 1, from, from + 1].filter((tick) => tick >= first).flatMap(frame) });
}
/** The host's piece number n. Only its shape is right. */
export const piece = (n: number) => ({ n, i: [`AwAAAXQBQ3po2rGWm${n % 10}AA`, 'AA=='], g: [FIRST_TICK + 60 * n, 60], h: `733d18b20af6${(4096 + n).toString(16)}` });
export const round = (n: number, winnerSeat: number | null, wins: number[]) => ({ round: n, winnerSeat, reason: 'ko', wins });
export const result = (winnerSeat: number | null, wins: number[], rounds: number) => ({ winnerSeat, wins, rounds });

// ---------------------------------------------------------------- one match

export interface Room {
  m: MatchDriver;
  /** By seat, on the socket they use now. */
  seats: [Presence, Presence];
  hostSeat: number;
  /** The START of seat 0. */
  start: Record<string, unknown>;
  /** Hub ticks since START. */
  t: number;
  host(): Presence;
  guest(): Presence;
  loop(...messages: Sent[]): void;
  /** Hub ticks in which both pages send all they do; pieces only when START asked for them. */
  play(ticks: number): void;
  leave(seat: number): void;
  join(seat: number, socket: string): void;
}

/** What the pages say in HELLO, by seat: `sim` is left out for a page that does not know it. */
export type Sims = [string?, string?];
const hello = (seat: number, sims: Sims) => ({ v: '2', staff: ['duel_staff_nobu', 'nope'][seat], ...(sims[seat] === undefined ? {} : { sim: sims[seat] }) });

/** Player a in seat 0 and b in seat 1, by the matchmaker or by a room code, up to START. */
export function open(mod: LoadedModule, a: number, b: number, sims: Sims = [], how: 'quick' | 'code' = 'quick'): Room {
  let id: string;
  if (how === 'quick') {
    id = mod.matchmake([a, b].map((n) => ({ presence: P(n), properties: { game: 'sproto', v: '2' } })))!;
  } else {
    const made = mod.call<{ matchId: string; code: string }>('sproto.room_create', GAME(a), { v: '2' });
    id = made.matchId;
  }
  return begin(mod, id, a, b, sims, how === 'quick');
}

/** Both players join match `id` and say hello. */
export function begin(mod: LoadedModule, id: string, a: number, b: number, sims: Sims, accepts: boolean, socket = 'a'): Room {
  const m = mod.driver(id);
  const seats: [Presence, Presence] = [P(a, socket), P(b, socket)];
  m.join([seats[0]], GAME(a));
  m.join([seats[1]], GAME(b));
  m.loop([say(seats[0], OP.HELLO, hello(0, sims)), say(seats[1], OP.HELLO, hello(1, sims)), ...(accepts ? seats.map((p) => say(p, OP.ACCEPT, { v: '2' })) : [])]);
  const start = m.dispatcher.sent<Record<string, unknown>>(OP.START)[0]?.body ?? {};
  const room: Room = {
    m, seats, start, t: 0,
    hostSeat: Number(start.hostSeat ?? -1),
    host: () => room.seats[room.hostSeat]!,
    guest: () => room.seats[1 - room.hostSeat]!,
    loop(...messages) { room.t += 1; m.loop(messages); },
    play(ticks) {
      for (let i = 0; i < ticks; i += 1) {
        const t = room.t + 1;
        const sent = [say(room.guest(), OP.INPUT, input(t)), say(room.host(), OP.SNAPSHOT, { t, ack: 2 * t })];
        if (start.record === true && t % 30 === 1 && t > 1) sent.push(say(room.host(), OP.PIECE, piece((t - 1) / 30 - 1)));
        room.loop(...sent);
      }
    },
    leave(seat) { m.leave([room.seats[seat]!]); },
    join(seat, other) {
      const n = seat ? b : a;
      room.seats[seat] = P(n, other);
      m.join([room.seats[seat]!], GAME(n));
    },
  };
  return room;
}

// ---------------------------------------------------------------- the script

export interface Script {
  /** What each match's sockets got, by the name of the match. */
  matches: Record<string, string[]>;
  /** The SQL of all matches, in order. */
  sql: string[];
}

/**
 * `sims`: what the two pages say in HELLO. The module must be loaded with `sameDice`. `clean` may take out of a
 * message's text what is not to be compared.
 */
export function playScript(mod: LoadedModule, sims: Sims = [], clean: (data: string) => string = (data) => data): Script {
  mod.nk.onSql('game.sproto_pvp_result', () => [{ paid: true }]);
  mod.nk.onSql('game.win_record', () => [{ result: JSON.stringify({ recorded: true }) }]);
  mod.nk.onSql('game.owned_item_ids', () => [{ result: JSON.stringify({ owned: ['duel_staff_sproto', 'duel_staff_nobu'], coin: false }) }]);
  const before = mod.nk.sqlCalls.length;
  const matches: Script['matches'] = {};
  let players = 0;

  function match(name: string, how: 'quick' | 'code' = 'quick') {
    const [a, b] = [(players += 1), (players += 1)];
    return watch(name, open(mod, a, b, sims, how), a, b);
  }
  function watch(name: string, room: Room, a: number, b: number) {
    const lines: string[] = [];
    matches[name] = lines;
    /** Writes down what the match sent since the last call; of many messages only how many, and a hash. */
    const note = (what: string) => {
      const d = room.m.dispatcher;
      const sent = d.broadcasts.map((x) => `${x.opCode} > ${(x.presences ?? []).map((p) => p.sessionId).join(',')} ${clean(x.data)}${x.sender ? ` from ${x.sender.sessionId}` : ''}`);
      const rows = [...sent, ...d.labels.map((label) => `label ${label}`), ...d.kicks.map((kick) => `kick ${JSON.stringify(kick)}`)];
      lines.push(`# ${what}${room.m.match.ended ? ' (over)' : ''}`);
      if (rows.length > 10) lines.push(`${rows.length} messages ${createHash('sha256').update(rows.join('\n')).digest('hex').slice(0, 16)}`);
      else lines.push(...rows);
      d.clear();
    };
    note('start');
    const api = {
      room, a, b,
      loop(what: string, ...messages: Sent[]) { room.loop(...messages); note(what); return api; },
      play(ticks: number) { room.play(ticks); note(`play ${ticks}`); return api; },
      idle(ticks: number) { for (let i = 0; i < ticks; i += 1) room.loop(); note(`${ticks} loops`); return api; },
      /** One page sends, the other is silent. */
      half(ticks: number, seat: number) {
        for (let i = 0; i < ticks; i += 1) room.loop(seat === room.hostSeat ? say(room.host(), OP.SNAPSHOT, { t: room.t }) : say(room.guest(), OP.INPUT, input(room.t)));
        note(`only seat ${seat} for ${ticks}`);
        return api;
      },
      leave(seat: number) { room.leave(seat); note(`leave ${seat}`); return api; },
      join(seat: number, socket: string) { room.join(seat, socket); note(`join ${seat}${socket}`); return api; },
      /** Two rounds for `seat`, and both results unless `results` says otherwise. */
      win(seat: number, results: [object | null, object | null] = [null, null]) {
        const wins = (n: number) => (seat ? [0, n] : [n, 0]);
        api.play(300).loop('round 1', say(room.host(), OP.ROUND, round(1, seat, wins(1))));
        api.play(300).loop('round 2', say(room.host(), OP.ROUND, round(2, seat, wins(2))));
        const says = results.map((r) => r ?? result(seat, wins(2), 2));
        api.loop('first result', say(room.seats[0], OP.RESULT, says[0]!));
        api.loop('second result', say(room.seats[1], OP.RESULT, says[1]!), say(room.seats[1], OP.PING, { c: 'after' }));
        return api;
      },
    };
    return api;
  }

  for (const winner of [0, 1]) {
    const r = match(`seat ${winner} wins`).win(winner);
    r.loop('ping and no', say(r.room.seats[1], OP.PING, { c: 5 }), say(r.room.seats[0], OP.REMATCH, { yes: false })).idle(70);
  }
  {
    const r = match('a room, then a rematch', 'code').win(0);
    r.loop('offer', say(r.room.seats[0], OP.REMATCH, { yes: true })).loop('and yes', say(r.room.seats[1], OP.REMATCH, { yes: true }));
    const next = [...mod.nk.matches.keys()].at(-1)!;
    watch('the rematch', begin(mod, next, r.a, r.b, sims, false, 'b'), r.a, r.b).win(1).idle(500);
    r.idle(70);
  }
  {
    const r = match('what is passed on, and to whom');
    const [host, guest] = [r.room.host(), r.room.guest()];
    r.loop('from the wrong seat', say(host, OP.INPUT, input(1)), say(guest, OP.SNAPSHOT, { t: 1 }), say(guest, OP.ROUND, round(1, 0, [1, 0])));
    r.loop('too long', say(guest, OP.INPUT, `{"t":1,"f":[],"x":"${'x'.repeat(2048)}"}`), say(host, OP.SNAPSHOT, 'y'.repeat(8193)), say(guest, OP.INPUT, input(1)));
    r.loop('six at once', ...[2, 3, 4, 5, 6, 7].map((t) => say(guest, OP.INPUT, input(t))));
    r.loop('signals', say(guest, OP.SIGNAL, { a: 1 }), say(host, OP.SIGNAL, 'x'.repeat(2049)), say(host, OP.SIGNAL, { b: 2 }));
    r.loop('after the start', say(guest, OP.HELLO, { v: '1' }), say(host, OP.HELLO, { v: '2', staff: 'duel_staff_moonward' }), say(guest, OP.ACCEPT, {}), say(host, OP.DECLINE, {}));
    r.loop('unknown', say(guest, 25, { log: 1 }), say(host, 99, {}), say(host, OP.PING, { c: 1 }), say(host, OP.PING, 'not json'));
    // Broken ROUNDs and RESULTs, then an end that the ROUNDs do not allow.
    r.loop('no rounds', say(host, OP.ROUND, 'x'), say(host, OP.ROUND, { round: 1 }), say(host, OP.ROUND, round(1, 2, [1, 0])), say(host, OP.RESULT, { winnerSeat: 0 }));
    r.loop('too early', say(host, OP.ROUND, round(1, 0, [1, 0]))).play(500);
    r.loop('results', say(host, OP.RESULT, result(0, [2, 0], 2)), say(guest, OP.RESULT, result(0, [2, 0], 2)));
    r.loop('yes, but left', say(guest, OP.REMATCH, { yes: true })).leave(r.room.hostSeat).idle(70);
  }
  {
    // Without a record this message is one that the hub does not know, and one of the four of its tick.
    const r = match('message 26').play(30);
    const pieces = (p: Presence) => [0, 1, 2, 3].map((n) => say(p, OP.PIECE, piece(n)));
    r.loop('from the host', ...pieces(r.room.host()), say(r.room.host(), OP.SNAPSHOT, { t: 31 })).loop('from the guest', ...pieces(r.room.guest()), say(r.room.guest(), OP.INPUT, input(32)));
  }
  match('results differ').win(0, [null, result(1, [0, 2], 2)]).idle(500);
  {
    const r = match('a draw').play(300).loop('round 1', say(P(0), OP.PING, { c: 0 }));
    r.loop('round 1', say(r.room.host(), OP.ROUND, round(1, null, [0, 0]))).play(200).loop('round 2', say(r.room.host(), OP.ROUND, round(2, null, [0, 0])));
    r.loop('results', ...r.room.seats.map((p) => say(p, OP.RESULT, result(null, [0, 0], 2)))).idle(500);
  }
  for (const silent of [0, 1]) {
    const r = match(`seat ${silent} sends no result`).play(500);
    r.loop('round 1', say(r.room.host(), OP.ROUND, round(1, 0, [1, 0]))).play(100).loop('round 2', say(r.room.host(), OP.ROUND, round(2, 0, [2, 0])));
    r.loop('one result', say(r.room.seats[1 - silent]!, OP.RESULT, result(0, [2, 0], 2))).play(460).idle(500);
  }
  {
    const r = match('left before the result').play(500);
    r.loop('one result', say(r.room.seats[0], OP.RESULT, result(1, [0, 2], 2))).leave(1).idle(160).idle(70);
  }
  {
    const r = match('gives up').play(500);
    r.loop('round 1', say(r.room.host(), OP.ROUND, round(1, 0, [1, 0]))).loop('forfeit', say(r.room.seats[0], OP.FORFEIT, {})).idle(500);
  }
  match('gives up at once').play(30).loop('forfeit', say(P(players), OP.FORFEIT, {})).idle(500);
  for (const seat of [0, 1]) match(`seat ${seat} leaves for good`).play(60).leave(seat).idle(301).idle(70);
  match('both leave').play(60).leave(0).leave(1).idle(301).idle(70);
  match('back in time').play(60).leave(0).idle(30).join(0, 'b').play(300).leave(1).join(1, 'b').win(0).idle(500);
  for (const seat of [0, 1]) match(`only seat ${seat} sends`).play(10).half(301, seat).idle(500);
  match('no end').play(18001).idle(70);
  match('the server stops').play(100).room.m.terminate(1, 90);
  {
    // Before START.
    const pair = (): [MatchDriver, Presence, Presence] => {
      const [a, b] = [(players += 1), (players += 1)];
      const id = mod.matchmake([a, b].map((n) => ({ presence: P(n), properties: { game: 'sproto', v: '2' } })))!;
      const m = mod.driver(id);
      m.join([P(a)], GAME(a));
      m.join([P(b)], GAME(b));
      return [m, P(a), P(b)];
    };
    const ends = (name: string, m: MatchDriver) => {
      m.ticks(400);
      matches[name] = [...m.dispatcher.broadcasts.map((x) => `${x.opCode} > ${x.presences?.map((p) => p.sessionId).join(',')} ${clean(x.data)}`), ...m.dispatcher.labels, m.match.ended ? 'over' : 'open'];
    };
    let [m, a, b] = pair();
    m.loop([say(a, OP.HELLO, hello(0, sims)), say(b, OP.HELLO, { ...hello(1, sims), v: '1' })]);
    ends('another protocol', m);
    [m, a, b] = pair();
    m.loop([say(a, OP.HELLO, hello(0, sims)), say(b, OP.HELLO, hello(1, sims)), say(b, OP.DECLINE, {})]);
    ends('declined', m);
    [m, a, b] = pair();
    m.loop([say(a, OP.HELLO, hello(0, sims)), say(b, OP.HELLO, hello(1, sims)), say(a, OP.ACCEPT, {})]);
    ends('one accepts', m);
    [m, a, b] = pair();
    m.loop([say(a, OP.HELLO, hello(0, sims)), say(b, OP.HELLO, hello(1, sims))]);
    m.leave([a]);
    ends('left while asked', m);
  }
  // Match ids are new every time: written as the order in which the matches were made.
  const ids = [...mod.nk.matches.keys()];
  for (const lines of Object.values(matches)) lines.forEach((line, i) => { lines[i] = line.replace(/[0-9a-f-]{36}\.nakama/g, (id) => `match-${ids.indexOf(id) + 1}`); });
  return { matches, sql: mod.nk.sqlCalls.slice(before).map((call) => call.sql.slice(0, 80)) };
}
