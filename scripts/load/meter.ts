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

/** How this computer watches itself: a busy one sees every answer late, and that must not look like a slow server. */
export const OWN = {
  /** It looks at the clock this often. Up to as much late is nothing: timers are like that. */
  lookMs: 20,
  /** So late for 1% of a part of the test is too busy. */
  lateMs: 50,
  /** So long at once can break connections: the server closes a quiet one, and nobody here sees it in time. */
  longMs: 1000,
  /** For so long after that its errors can still come: a request waits as long for its answer. */
  errorsMs: 10_000,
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
}

/** What this computer itself did to the numbers of one part of the test. */
export interface Own {
  /** How late its timers ran, but for the worst 1% of the time. Up to `OWN.lookMs` counts as 0. */
  lateMs: number;
  /** The longest time in which nothing ran here. */
  mostMs: number;
  /**
   * 95% of the answers within this, not counting the time in which nothing ran here. The server was not quicker than
   * this. It can have been slower: it can have worked in that time.
   */
  p95: number;
  passwordsP95: number;
  /** Errors, lost connections and silent matches right after it stood still for `OWN.longMs` or more. */
  errorsAfter: number;
}

interface Bucket {
  ms: Map<string, number[]>; errors: Map<string, number>; lost: number; worldMs: Map<string, number[]>; silent: Map<string, number>;
  /** The times in `ms` without the time in which nothing ran on this computer. */
  ownMs: Map<string, number[]>;
  /** How often this computer looked at the clock, or should have, and how late it was each time that it was late. */
  looks: number; late: number[]; mostMs: number; errorsAfter: number;
}

export class Meter {
  /** The phase new results count for. Null: nothing is counted (before the start and after the end). */
  phase: string | null = null;
  readonly reasons = new Map<string, number>();
  readonly lostBy = new Map<string, number>();
  reconnected = 0;
  private readonly phases = new Map<string, Bucket>();
  private readonly notes = new Map<string, number>();
  private recent: { at: number; error: boolean; inside: boolean }[] = [];
  /** This computer's last look at the clock, and the late ones of the last seconds. */
  private lookedAt: number | null = null;
  private late: { at: number; ms: number }[] = [];

  constructor(private readonly now: () => number = Date.now) {}

  private bucket(): Bucket | null {
    if (this.phase === null) return null;
    let bucket = this.phases.get(this.phase);
    if (!bucket) this.phases.set(this.phase, (bucket = { ms: new Map(), errors: new Map(), lost: 0, worldMs: new Map(), silent: new Map(), ownMs: new Map(), looks: 0, late: [], mostMs: 0, errorsAfter: 0 }));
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
    add(bucket.ms, kind, ms);
    add(bucket.ownMs, kind, ms - this.stoodStill(ms));
    this.seen(false);
  }

  error(kind: string, reason: string): void {
    const bucket = this.bucket();
    if (!bucket) return;
    bucket.errors.set(kind, (bucket.errors.get(kind) ?? 0) + 1);
    this.afterLong(bucket);
    this.reason(`${kind}: ${reason}`);
    this.seen(true);
  }

  /** A connection or a place in a match that ended while the bot wanted to stay. Counts as an error. */
  lost(part: Part, reason: string): void {
    const bucket = this.bucket();
    if (!bucket) return;
    bucket.lost += 1;
    this.afterLong(bucket);
    const key = `${part}: ${reason}`;
    this.lostBy.set(key, (this.lostBy.get(key) ?? 0) + 1);
    this.seen(true);
  }

  /** The round trip through a running match. It waits for the match's next turn, so it has no limit here. */
  world(kind: string, ms: number): void {
    const bucket = this.bucket();
    if (!bucket) return;
    add(bucket.worldMs, kind, ms);
    this.seen(false, true);
  }

  /** A running match sent nothing where it had to. */
  silent(kind: string, reason: string): void {
    const bucket = this.bucket();
    if (!bucket) return;
    bucket.silent.set(kind, (bucket.silent.get(kind) ?? 0) + 1);
    this.afterLong(bucket);
    this.reason(`${kind}: ${reason}`);
    this.seen(true, true);
  }

  /** To be called every `OWN.lookMs`. It comes late when this computer is busy. */
  look(): void {
    const ms = this.lateBy();
    const at = (this.lookedAt = this.now());
    if (ms) this.late = [...this.late.filter((look) => look.at > at - OWN.errorsMs), { at, ms }];
    const bucket = this.bucket();
    if (!bucket) return;
    bucket.mostMs = Math.max(bucket.mostMs, ms);
    bucket.looks += 1 + Math.floor(ms / OWN.lookMs);
    // The looks that were due in the meantime were late too. So one long time counts for as long as it was.
    for (let late = ms; late > OWN.lookMs; late -= OWN.lookMs) bucket.late.push(late);
  }

  /** How late the next look is by now. The answers that had to wait can be here before it. */
  private lateBy(): number {
    const ms = this.lookedAt === null ? 0 : this.now() - this.lookedAt - OWN.lookMs;
    return ms > OWN.lookMs ? ms : 0;
  }

  /** For how much of the last `ms` nothing ran on this computer. */
  private stoodStill(ms: number): number {
    const from = this.now() - ms;
    let still = Math.min(ms, this.lateBy());
    for (let i = this.late.length - 1; i >= 0 && this.late[i]!.at > from; i -= 1) still += Math.min(this.late[i]!.ms, this.late[i]!.at - from);
    return Math.min(ms, still);
  }

  /** An error. Counts it if this computer has just stood still for long, which can have been in the part before. */
  private afterLong(bucket: Bucket): void {
    const longest = Math.max(this.lateBy(), ...this.late.filter(({ at }) => at > this.now() - OWN.errorsMs).map(({ ms }) => ms));
    if (longest < OWN.longMs) return;
    bucket.errorsAfter += 1;
    bucket.mostMs = Math.max(bucket.mostMs, longest);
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
    if (!bucket) return { ...row(name, [], 0), lost: 0, inside: { answers: 0, silent: 0 }, passwords, apart: 0, friendless: 0 };
    const sum = (counts: Iterable<number>): number => [...counts].reduce((a, b) => a + b, 0);
    const size = (lists: Map<string, number[]>): number => sum([...lists.values()].map((ms) => ms.length));
    return {
      ...row(name, requests(bucket.ms), sum(bucket.errors.values())),
      answers: size(bucket.ms), lost: bucket.lost,
      inside: { answers: size(bucket.worldMs), silent: sum(bucket.silent.values()) },
      passwords, apart: bucket.errors.get(TRIP) ?? 0, friendless: bucket.errors.get(FRIENDS) ?? 0,
    };
  }

  /** What this computer itself did in one phase. */
  own(name: string): Own {
    const bucket = this.phases.get(name);
    if (!bucket) return { lateMs: 0, mostMs: 0, p95: 0, passwordsP95: 0, errorsAfter: 0 };
    const late = [...bucket.late].sort((a, b) => b - a);
    return {
      lateMs: late[Math.floor(bucket.looks / 100)] ?? 0, mostMs: bucket.mostMs,
      p95: pct(requests(bucket.ownMs), 95), passwordsP95: pct([...PASSWORDS].flatMap((kind) => bucket.ownMs.get(kind) ?? []), 95),
      errorsAfter: bucket.errorsAfter,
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

function add(lists: Map<string, number[]>, kind: string, ms: number): void {
  const list = lists.get(kind);
  if (list) list.push(ms);
  else lists.set(kind, [ms]);
}

/** All times but those of the passwords. */
function requests(lists: Map<string, number[]>): number[] {
  return [...lists].flatMap(([kind, ms]) => (PASSWORDS.has(kind) ? [] : ms));
}

function row(kind: string, ms: number[], errors: number): Row {
  return { kind, answers: ms.length, errors, p50: pct(ms, 50), p95: pct(ms, 95), p99: pct(ms, 99) };
}

/** Errors and lost connections as a part of everything that was asked. */
export function errorShare(r: PhaseRow): number {
  const all = r.answers + r.errors + r.lost;
  return all ? (r.errors + r.lost) / all : 0;
}

function tooSlow(p95: number, passwordsP95: number): string[] {
  const out: string[] = [];
  if (p95 >= PASS.p95Ms) out.push(`95% of answers took up to ${Math.round(p95)} ms, the limit is ${PASS.p95Ms} ms`);
  if (passwordsP95 >= PASS.passwordMs) {
    out.push(`95% of the answers to ${[...PASSWORDS].join(' and ')} took up to ${Math.round(passwordsP95)} ms, their limit is ${PASS.passwordMs} ms`);
  }
  return out;
}

/** Why these numbers do not pass, or an empty list. */
export function misses(r: PhaseRow): string[] {
  const out = tooSlow(r.p95, r.passwords.p95);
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

/** What it means for a part of the test that this computer was too busy in it, or null if it was not. It makes no part pass. */
export function ownFault(r: PhaseRow, own: Own): string | null {
  const slow = tooSlow(r.p95, r.passwords.p95);
  const still = tooSlow(own.p95, own.passwordsP95);
  if (own.lateMs <= OWN.lateMs && own.mostMs < OWN.longMs && slow.length === still.length) return null;
  const out = [`it stood still for up to ${Math.round(own.mostMs)} ms at once.`];
  if (still.length) out.push(`Also without that time ${still.join(', and ')}: this computer is not the reason.`);
  else if (slow.length) out.push('Its slow answers can come from that: they do not show whether the server is too slow.');
  const errors = r.errors + r.lost + r.inside.silent;
  if (own.errorsAfter) out.push(`${own.errorsAfter} of ${errors} errors, lost connections and silences came within ${OWN.errorsMs / 1000} s after it stood still for ${OWN.longMs / 1000} s or more, which can be their reason.`);
  return out.join(' ');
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
