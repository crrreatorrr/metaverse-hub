// Answer times, errors and lost connections, seen from the players' side, and the two rules the
// launch checklist gives for them. Pure apart from Date.now(), which a test can replace.
import { pct } from './bots';
import type { Part } from './plan';

/** Checklist section 5. `passwordMs` is a choice of this script, for the two calls the checklist's limit does not fit. */
export const PASS = { p95Ms: 250, errorShare: 0.001, passwordMs: 2000 } as const;
export const STOP = {
  errorShare: 0.01,
  /** The share is taken over the last minute, so an hour without errors does not hide a bad one. */
  windowMs: 60_000,
  /** Fewer errors than this never stop the test: one error in a quiet minute is not 1%. */
  minErrors: 5,
} as const;

/**
 * Making an account and logging in: the hub hashes a password, which takes about half a second on purpose.
 * Their errors count like all others, but their times have a limit of their own: while the bots join they would
 * be the slowest 5% of every run.
 */
export const PASSWORDS: ReadonlySet<string> = new Set(['account.claim', 'log-in']);

/** Errors that no request had. One is enough not to pass: as a share of all requests nobody would see them. */
export const TRIP = 'party trip';
export const FRIENDS = 'friends';

export interface Row { kind: string; answers: number; errors: number; p50: number; p95: number; p99: number }
/**
 * `inside`: what running matches answered, and how often they stayed silent. Kept apart: there are many
 * more of these than requests, so in one share they would hide failing requests.
 */
export interface PhaseRow extends Row {
  lost: number;
  inside: { answers: number; silent: number };
  /** Making an account and logging in. */
  passwords: Row;
  /** Teams that travelled as a party and did not end up in one room. */
  apart: number;
  /** How often a friend was not there or shown offline. */
  friendless: number;
  /** How late this computer's own timers ran, but for the worst 1%. A busy computer makes every answer look slow. */
  ownLateMs: number;
}

interface Bucket { ms: Map<string, number[]>; errors: Map<string, number>; lost: number; worldMs: Map<string, number[]>; silent: Map<string, number>; ownLate: number[] }

export class Meter {
  /** The phase new results count for. Null: nothing is counted (before the start and after the end). */
  phase: string | null = null;
  readonly reasons = new Map<string, number>();
  readonly lostBy = new Map<string, number>();
  reconnected = 0;
  private readonly phases = new Map<string, Bucket>();
  private readonly notes = new Map<string, number>();
  private recent: { at: number; error: boolean; inside: boolean }[] = [];

  constructor(private readonly now: () => number = Date.now) {}

  private bucket(): Bucket | null {
    if (this.phase === null) return null;
    let bucket = this.phases.get(this.phase);
    if (!bucket) this.phases.set(this.phase, (bucket = { ms: new Map(), errors: new Map(), lost: 0, worldMs: new Map(), silent: new Map(), ownLate: [] }));
    return bucket;
  }

  private seen(error: boolean, inside = false): void {
    this.recent.push({ at: this.now(), error, inside });
  }

  private reason(key: string): void {
    this.reasons.set(key, (this.reasons.get(key) ?? 0) + 1);
  }

  answer(kind: string, ms: number): void {
    const bucket = this.bucket();
    if (!bucket) return;
    const list = bucket.ms.get(kind);
    if (list) list.push(ms);
    else bucket.ms.set(kind, [ms]);
    this.seen(false);
  }

  error(kind: string, reason: string): void {
    const bucket = this.bucket();
    if (!bucket) return;
    bucket.errors.set(kind, (bucket.errors.get(kind) ?? 0) + 1);
    this.reason(`${kind}: ${reason}`);
    this.seen(true);
  }

  /** A connection or a place in a match that ended while the bot wanted to stay. Counts as an error. */
  lost(part: Part, reason: string): void {
    const bucket = this.bucket();
    if (!bucket) return;
    bucket.lost += 1;
    const key = `${part}: ${reason}`;
    this.lostBy.set(key, (this.lostBy.get(key) ?? 0) + 1);
    this.seen(true);
  }

  /** The round trip through a running match. It waits for the match's next turn, so it has no limit here. */
  world(kind: string, ms: number): void {
    const bucket = this.bucket();
    if (!bucket) return;
    const list = bucket.worldMs.get(kind);
    if (list) list.push(ms);
    else bucket.worldMs.set(kind, [ms]);
    this.seen(false, true);
  }

  /** A running match sent nothing where it had to. */
  silent(kind: string, reason: string): void {
    const bucket = this.bucket();
    if (!bucket) return;
    bucket.silent.set(kind, (bucket.silent.get(kind) ?? 0) + 1);
    this.reason(`${kind}: ${reason}`);
    this.seen(true, true);
  }

  /** One look at this computer's own timers. */
  ownDelay(lateMs: number): void {
    this.bucket()?.ownLate.push(lateMs);
  }

  /** Something to report that is not an error. */
  note(what: string): void {
    if (this.bucket()) this.notes.set(what, (this.notes.get(what) ?? 0) + 1);
  }

  /** Requests, errors and lost connections of the last minute, or `inside`: answers and silences of running matches. */
  lastMinute(inside = false): { count: number; errors: number; share: number } {
    const from = this.now() - STOP.windowMs;
    let drop = 0;
    while (drop < this.recent.length && this.recent[drop]!.at < from) drop += 1;
    if (drop) this.recent = this.recent.slice(drop);
    const rows = this.recent.filter((row) => row.inside === inside);
    const errors = rows.reduce((n, row) => n + (row.error ? 1 : 0), 0);
    return { count: rows.length, errors, share: rows.length ? errors / rows.length : 0 };
  }

  /** Why the test must stop now, or null. */
  stopReason(): string | null {
    for (const [inside, what] of [[false, 'errors'], [true, 'matches stopped answering, silences']] as const) {
      const last = this.lastMinute(inside);
      if (last.errors < STOP.minErrors || last.share <= STOP.errorShare) continue;
      return `${what} over ${STOP.errorShare * 100}%: ${last.errors} of ${last.count} in the last minute (${(last.share * 100).toFixed(1)}%)`;
    }
    return null;
  }

  /** One line per kind of request over the whole test, busiest first. */
  kinds(): Row[] {
    const names = new Set<string>();
    for (const bucket of this.phases.values()) for (const name of [...bucket.ms.keys(), ...bucket.errors.keys()]) names.add(name);
    const rows = [...names].map((kind) => {
      const buckets = [...this.phases.values()];
      const ms = buckets.flatMap((bucket) => bucket.ms.get(kind) ?? []);
      const errors = buckets.reduce((n, bucket) => n + (bucket.errors.get(kind) ?? 0), 0);
      return row(kind, ms, errors);
    });
    return rows.sort((a, b) => b.answers + b.errors - (a.answers + a.errors));
  }

  /** All requests of one phase together. The times are without the passwords. */
  phaseRow(name: string): PhaseRow {
    const bucket = this.phases.get(name);
    const passwords = row('passwords', [...PASSWORDS].flatMap((kind) => bucket?.ms.get(kind) ?? []), 0);
    if (!bucket) return { ...row(name, [], 0), lost: 0, inside: { answers: 0, silent: 0 }, passwords, apart: 0, friendless: 0, ownLateMs: 0 };
    const sum = (counts: Iterable<number>): number => [...counts].reduce((a, b) => a + b, 0);
    const size = (lists: Map<string, number[]>): number => sum([...lists.values()].map((ms) => ms.length));
    return {
      ...row(name, [...bucket.ms].flatMap(([kind, ms]) => (PASSWORDS.has(kind) ? [] : ms)), sum(bucket.errors.values())),
      answers: size(bucket.ms), lost: bucket.lost,
      inside: { answers: size(bucket.worldMs), silent: sum(bucket.silent.values()) },
      passwords, apart: bucket.errors.get(TRIP) ?? 0, friendless: bucket.errors.get(FRIENDS) ?? 0, ownLateMs: pct(bucket.ownLate, 99),
    };
  }

  /** One line per kind of answer from running matches in one phase. `errors` are the silences. */
  worlds(name: string): Row[] {
    const bucket = this.phases.get(name);
    if (!bucket) return [];
    return [...new Set([...bucket.worldMs.keys(), ...bucket.silent.keys()])].sort()
      .map((kind) => row(kind, bucket.worldMs.get(kind) ?? [], bucket.silent.get(kind) ?? 0));
  }

  noted(): [string, number][] {
    return [...this.notes].sort((a, b) => b[1] - a[1]);
  }
}

function row(kind: string, ms: number[], errors: number): Row {
  return { kind, answers: ms.length, errors, p50: pct(ms, 50), p95: pct(ms, 95), p99: pct(ms, 99) };
}

/** Errors and lost connections as a part of everything that was asked. */
export function errorShare(r: PhaseRow): number {
  const all = r.answers + r.errors + r.lost;
  return all ? (r.errors + r.lost) / all : 0;
}

/** Why these numbers do not pass, or an empty list. */
export function misses(r: PhaseRow): string[] {
  const out: string[] = [];
  if (r.p95 >= PASS.p95Ms) out.push(`95% of answers took up to ${Math.round(r.p95)} ms, the limit is ${PASS.p95Ms} ms`);
  if (r.passwords.p95 >= PASS.passwordMs) {
    out.push(`95% of the answers to ${[...PASSWORDS].join(' and ')} took up to ${Math.round(r.passwords.p95)} ms, their limit is ${PASS.passwordMs} ms`);
  }
  const share = errorShare(r);
  if (share >= PASS.errorShare) out.push(`${(share * 100).toFixed(2)}% errors, the limit is ${PASS.errorShare * 100}%`);
  const { answers, silent } = r.inside;
  if (silent && silent / (answers + silent) >= PASS.errorShare) {
    out.push(`running matches were silent, ${silent} of ${answers + silent} times (${((silent / (answers + silent)) * 100).toFixed(2)}%), the limit is ${PASS.errorShare * 100}%`);
  }
  if (r.apart) out.push(`parties: ${r.apart} ${r.apart === 1 ? 'trip' : 'trips'} did not bring the whole team to one room`);
  if (r.friendless) out.push(`friends: ${r.friendless} ${r.friendless === 1 ? 'time' : 'times'} a friend was not there or shown offline`);
  return out;
}

/** One phase of the test as the verdict needs it: its numbers, whether it ran to its end, and who was there. */
export interface Ran { name: string; joining: boolean; whole: boolean; row: PhaseRow; players: number; inPlace: { count: number; missing: string } }

/**
 * Why a number of players does not pass, or an empty list. Joining and holding count together: the
 * sign-ins come while they join, and plaza players alone send no requests after that.
 */
export function verdict(ran: readonly Ran[]): string[] {
  const out = ran.flatMap(({ name, joining, whole, row, players, inPlace }) => [
    ...(whole ? [] : ['it was cut short']),
    // While they join, some are not in yet. Whoever never gets in is missing in the hold.
    ...(joining || inPlace.count >= players ? [] : [`only ${inPlace.count} of ${players} players were in place${inPlace.missing ? ` (missing: ${inPlace.missing})` : ''}`]),
    ...misses(row),
  ].map((why) => `${name}: ${why}`));
  if (ran.every(({ joining }) => joining)) out.push('this number of players was not held');
  if (ran.every(({ row }) => !row.answers)) out.push('no answers were measured');
  return out;
}
