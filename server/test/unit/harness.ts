// Offline harness for the Nakama JS module (Contract C11).
//
//   const mod = loadModule();                    // builds once per process, runs InitModule
//   mod.call('hub.join', { userId, vars: { scope: 'hub' } }, {})   // → parsed RPC answer
//   const m = mod.startMatch('hub', { shard: '1' });                // drive a registered match
//   m.join([presence], { scope: 'hub' }); m.loop([{ sender, opCode, data }]);
//
// The module runs in node:vm with only ES built-ins (like goja: no TextEncoder,
// fetch, setTimeout or console). `nk` is a scripted fake: SQL answers come from
// handlers you add with `mod.nk.onSql(pattern, answer)`; localcache throws on
// object values like the real one; storage keeps OCC versions. Friends, sockets and the
// byte helpers follow Nakama 3.41's source, errors included (nakama_fakes.test.ts).
import { execFileSync } from 'node:child_process';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { vendorChunk } from '../../modules/append-vendor.mjs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
export const MODULE_DIR = resolve(here, '../../modules');

let built: string | null = null;

/** tsc + append-vendor into a temp outFile. Cached per process; HUB_MODULE_JS reuses a prebuilt file. */
export function buildModule(): string {
  if (built) return built;
  if (process.env.HUB_MODULE_JS) {
    built = resolve(process.env.HUB_MODULE_JS);
    return built;
  }
  const out = join(mkdtempSync(join(tmpdir(), 'hub-module-')), 'index.js');
  const tsc = resolve(MODULE_DIR, '../../node_modules/typescript/bin/tsc');
  execFileSync(process.execPath, [join(MODULE_DIR, 'embed-shop.mjs')], { stdio: 'pipe' });
  execFileSync(process.execPath, [tsc, '-p', join(MODULE_DIR, 'tsconfig.json'), '--outFile', out], { stdio: 'inherit' });
  for (const name of readdirSync(join(MODULE_DIR, 'vendor')).filter((n) => n.endsWith('.js')).sort()) {
    appendFileSync(out, vendorChunk(name, readFileSync(join(MODULE_DIR, 'vendor', name), 'utf8')));
  }
  built = out;
  return out;
}

// ---------------------------------------------------------------- lexical check

export interface RegistrationIssue { line: number; text: string; problem: string }

/**
 * Nakama finds hook registrations by parsing InitModule: every `initializer.register*`
 * call must sit lexically inside InitModule and each handler argument must name a
 * top-level function declaration. Offline stand-in for Nakama's own check.
 */
export function checkRegistrations(source: string): { issues: RegistrationIssue[]; calls: number } {
  const file = ts.createSourceFile('index.js', source, ts.ScriptTarget.ES5, true, ts.ScriptKind.JS);
  const topFunctions = new Set<string>();
  let init: ts.FunctionDeclaration | null = null;
  for (const stmt of file.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      topFunctions.add(stmt.name.text);
      if (stmt.name.text === 'InitModule') init = stmt;
    }
  }
  const issues: RegistrationIssue[] = [];
  let calls = 0;
  const lineOf = (node: ts.Node) => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
  const insideInit = (node: ts.Node) => {
    for (let p: ts.Node | undefined = node.parent; p; p = p.parent) if (p === init) return true;
    return false;
  };
  const checkHandler = (call: ts.CallExpression, arg: ts.Expression, label: string) => {
    if (ts.isIdentifier(arg)) {
      if (!topFunctions.has(arg.text)) issues.push({ line: lineOf(call), text: call.getText(file).slice(0, 120), problem: `${label} ${arg.text} is not a top-level function` });
    } else {
      issues.push({ line: lineOf(call), text: call.getText(file).slice(0, 120), problem: `${label} is not an identifier` });
    }
  };
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      /^register/.test(node.expression.name.text) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === 'initializer'
    ) {
      calls += 1;
      const name = node.expression.name.text;
      if (!init || !insideInit(node)) {
        issues.push({ line: lineOf(node), text: node.getText(file).slice(0, 120), problem: 'registration outside InitModule' });
      }
      const args = node.arguments;
      if (name === 'registerMatch') {
        const obj = args[1];
        if (!obj || !ts.isObjectLiteralExpression(obj)) {
          issues.push({ line: lineOf(node), text: node.getText(file).slice(0, 120), problem: 'registerMatch handler is not an object literal' });
        } else {
          for (const prop of obj.properties) {
            if (ts.isPropertyAssignment(prop)) checkHandler(node, prop.initializer, `match handler ${prop.name.getText(file)}`);
            else issues.push({ line: lineOf(node), text: node.getText(file).slice(0, 120), problem: 'match handler property is not key: identifier' });
          }
        }
      } else if (name === 'registerRpc' || name === 'registerRtBefore' || name === 'registerRtAfter') {
        if (args[1]) checkHandler(node, args[1], name);
      } else if (args[0]) {
        checkHandler(node, args[0], name);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  if (!init) issues.push({ line: 0, text: '', problem: 'no top-level InitModule' });
  return { issues, calls };
}

// ---------------------------------------------------------------- fake runtime

export interface LoggedLine { level: 'info' | 'warn' | 'error' | 'debug'; message: string }
export interface Presence { userId: string; sessionId: string; username: string; node: string }
export interface Broadcast { opCode: number; data: string; presences: Presence[] | null; sender: Presence | null; reliable: boolean }
export type SqlAnswer = Record<string, unknown>[] | ((args: unknown[], sql: string) => Record<string, unknown>[]);
export type SqlPattern = RegExp | string | ((sql: string) => boolean);

export interface FakeDispatcher {
  broadcasts: Broadcast[];
  kicks: Presence[][];
  labels: string[];
  broadcastMessage(opCode: number, data: unknown, presences?: Presence[] | null, sender?: Presence | null, reliable?: boolean): void;
  broadcastMessageDeferred(opCode: number, data: unknown, presences?: Presence[] | null, sender?: Presence | null, reliable?: boolean): void;
  matchKick(presences: Presence[]): void;
  matchLabelUpdate(label: string): void;
  /** Broadcasts with this opcode, JSON-parsed. */
  sent<T = unknown>(opCode: number): { body: T; to: Presence[] | null }[];
  clear(): void;
}

export function makeDispatcher(onLabel?: (label: string) => void): FakeDispatcher {
  const d: FakeDispatcher = {
    broadcasts: [],
    kicks: [],
    labels: [],
    broadcastMessage(opCode, data, presences, sender, reliable) {
      // Like Nakama: an empty list would reach the whole match, so treat it as a bug here;
      // a routed presence needs its user, session and node.
      if (Array.isArray(presences)) {
        if (presences.length === 0) throw new Error('broadcastMessage with an empty presence list reaches everyone');
        for (const p of presences) {
          if (!p || !p.userId || !p.sessionId || !p.node) throw new Error(`broadcastMessage presence without userId/sessionId/node: ${JSON.stringify(p)}`);
        }
      }
      let text: string;
      if (typeof data === 'string') text = data;
      else if (data instanceof ArrayBuffer || (data && typeof (data as ArrayBuffer).byteLength === 'number')) text = Buffer.from(data as ArrayBuffer).toString('utf8');
      else if (data === null || data === undefined) text = '';
      else throw new Error('broadcastMessage data must be a string or ArrayBuffer');
      d.broadcasts.push({ opCode, data: text, presences: presences ?? null, sender: sender ?? null, reliable: reliable !== false });
    },
    broadcastMessageDeferred(opCode, data, presences, sender, reliable) {
      d.broadcastMessage(opCode, data, presences, sender, reliable);
    },
    matchKick(presences) {
      d.kicks.push(presences);
    },
    matchLabelUpdate(label) {
      d.labels.push(label);
      onLabel?.(label);
    },
    sent<T>(opCode: number) {
      return d.broadcasts.filter((b) => b.opCode === opCode).map((b) => ({ body: (b.data ? JSON.parse(b.data) : null) as T, to: b.presences }));
    },
    clear() {
      d.broadcasts.length = 0;
      d.kicks.length = 0;
      d.labels.length = 0;
    },
  };
  return d;
}

/**
 * A match as nk.matchList / nk.matchGet return it. Nakama 3.41's JavaScript runtime gives these
 * four fields and nothing else: no handlerName and no tickRate. Code that reads either works here
 * only if this fake invents them, and then fails on a real server.
 */
function listed(m: FakeMatch): { matchId: string; authoritative: boolean; label: string; size: number } {
  return { matchId: m.matchId, authoritative: true, label: m.label, size: m.presences.size };
}

/** `+label.kind:hub +label.open:T +label.players:<90` against a JSON label (subset of Bleve). */
export function labelMatches(label: string, query: string | null | undefined): boolean {
  if (!query || !query.trim() || query.trim() === '*') return true;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(label) as Record<string, unknown>;
  } catch {
    return false;
  }
  for (const term of query.trim().split(/\s+/)) {
    const m = /^([+-]?)label\.([A-Za-z0-9_]+):(.*)$/.exec(term);
    if (!m) continue;
    const [, sign, key, value] = m as unknown as [string, string, string, string];
    const actual = parsed[key];
    let ok: boolean;
    if (/^[<>]=?/.test(value)) {
      const n = Number(value.replace(/^[<>]=?/, ''));
      const a = Number(actual);
      ok = value.startsWith('<=') ? a <= n : value.startsWith('>=') ? a >= n : value.startsWith('<') ? a < n : a > n;
    } else if (value === 'T' || value === 'F') {
      ok = actual === (value === 'T');
    } else {
      ok = String(actual) === value;
    }
    if (sign === '+' && !ok) return false;
    if (sign === '-' && ok) return false;
  }
  return true;
}

interface Registered {
  rpcs: Map<string, (ctx: unknown, logger: unknown, nk: unknown, payload: string) => string>;
  matches: Map<string, Record<string, (...args: unknown[]) => unknown>>;
  rtBefore: Map<string, (ctx: unknown, logger: unknown, nk: unknown, env: unknown) => unknown>;
  matchmakerMatched: ((ctx: unknown, logger: unknown, nk: unknown, matches: unknown[]) => unknown) | null;
  other: Map<string, unknown>;
}

export interface FakeMatch {
  matchId: string;
  module: string;
  state: unknown;
  label: string;
  tickRate: number;
  tick: number;
  presences: Map<string, Presence>;
  dispatcher: FakeDispatcher;
  ended: boolean;
  createdAt: number;
}

export interface CtxInput {
  userId?: string;
  username?: string;
  sessionId?: string;
  vars?: Record<string, string> | null;
  env?: Record<string, string>;
  matchId?: string;
  clientIp?: string;
  /** Epoch seconds at which the caller's access token runs out. */
  userSessionExp?: number;
}

export interface FakeStreamPresence {
  userId: string;
  sessionId: string;
  nodeId: string;
  hidden: boolean;
  persistence: boolean;
  username: string;
  status: string;
  reason: number;
}

export interface FriendCall {
  call: 'add' | 'delete' | 'block';
  userId: string;
  username: string;
  ids: string[];
  usernames: string[];
  metadata?: unknown;
}

export interface MatchDriver {
  readonly match: FakeMatch;
  readonly dispatcher: FakeDispatcher;
  readonly state: unknown;
  joinAttempt(presence: Presence, ctx?: CtxInput, metadata?: Record<string, string>): { accept: boolean; rejectMessage?: string };
  /** joinAttempt + join; returns the joinAttempt verdict. */
  join(presences: Presence[], ctx?: CtxInput, metadata?: Record<string, string>): { accept: boolean; rejectMessage?: string }[];
  leave(presences: Presence[]): void;
  loop(messages?: { sender: Presence; opCode: number; data: string | object | Uint8Array }[]): boolean;
  /** Run `count` empty loop ticks. */
  ticks(count: number): boolean;
  signal(data: string): string | undefined;
  /**
   * matchTerminate, then (like Nakama during shutdown_grace_sec) keep calling matchLoop up to
   * `graceLoops` times until it returns null.
   */
  terminate(graceSeconds?: number, graceLoops?: number): void;
}

export interface FakeNakama {
  sqlCalls: { sql: string; args: unknown[]; kind: 'query' | 'exec' }[];
  onSql(pattern: SqlPattern, answer: SqlAnswer): void;
  localcache: Map<string, string | number | boolean>;
  storage: Map<string, { value: Record<string, unknown>; version: string; permissionRead: number; permissionWrite: number }>;
  accounts: Map<string, Record<string, unknown>>;
  /** Also holds the ones Nakama sends itself: -2 friend request, -3 accepted, -9 removed. */
  notifications: { userId: string; subject: string; content: unknown; code: number }[];
  /** Each user's own rows. State: 0 friend, 1 asked by this user, 2 asked by the other, 3 blocked by this user. */
  friends: Map<string, { friends: { user: { userId: string; username: string }; state: number }[] }>;
  friendCalls: FriendCall[];
  /** Presences by stream, for streamUserList and streamCount. */
  streams: Map<string, FakeStreamPresence[]>;
  /** Opens a socket for the user: a presence on their stream of mode 0, hidden unless told otherwise, as Nakama tracks it. */
  connect(userId: string, sessionId: string, opts?: { hidden?: boolean }): void;
  logouts: { userId: string; token: string; refreshToken: string }[];
  disconnects: { sessionId: string; reason: number | null }[];
  matches: Map<string, FakeMatch>;
  signals: { matchId: string; data: string }[];
  /** Real Nakama lists a new match only ~1 s after matchCreate; set > 0 to emulate it. */
  listLagMs: number;
  [method: string]: unknown;
}

export interface LoadedModule {
  global: Record<string, unknown>;
  /** Present when loadModule({ clock }) was used: the module's Date.now(). Each loop adds 1000/tickRate ms. */
  clock: { now: number } | null;
  nk: FakeNakama;
  logger: { lines: LoggedLine[]; info(m: string): void; warn(m: string): void; error(m: string): void; debug(m: string): void };
  initializer: Record<string, (...args: unknown[]) => void>;
  registered: Registered;
  ctx(input?: CtxInput): Record<string, unknown>;
  makeDispatcher: typeof makeDispatcher;
  /** Calls a registered RPC: returns the parsed JSON answer (or the raw string when it is not JSON). */
  call<T = Record<string, unknown>>(rpcId: string, ctx: CtxInput, body?: unknown): T;
  /** Nakama gives these two hooks null and ignores their answer, so there is none here either. */
  before(id: 'registerBeforeGetAccount' | 'registerBeforeDeleteAccount', ctx: CtxInput): void;
  before(id: string, ctx: CtxInput, body: Record<string, unknown>): Record<string, unknown>;
  /** Runs a registered RT before-hook; returns the (possibly rewritten) envelope or throws. */
  rtBefore(id: string, ctx: CtxInput, envelope: Record<string, unknown>): Record<string, unknown>;
  /** Runs the registered matchmaker hook. */
  matchmake(matches: { presence: Presence; properties: Record<string, string | number> }[]): string | undefined;
  /** Creates a match of a registered module (through nk.matchCreate) and returns a driver. */
  startMatch(module: string, params?: Record<string, string>): MatchDriver;
  driver(matchId: string): MatchDriver;
  source: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** In lower case, as Nakama writes an id however it was given. */
function needUuid(value: unknown, message: string, wrongType = 'expects string'): string {
  if (typeof value !== 'string') throw new TypeError(wrongType);
  if (!UUID_RE.test(value)) throw new TypeError(message);
  return value.toLowerCase();
}

function needInt(value: unknown): number {
  if (!Number.isInteger(value)) throw new TypeError('expects number');
  return value as number;
}

function needStream(stream: unknown): object {
  if (stream === undefined) throw new TypeError('expects stream object');
  if (stream === null || typeof stream !== 'object' || Array.isArray(stream)) throw new TypeError('expects a stream object');
  return stream;
}

/** A key that is there needs a value of its type: `subject: undefined` is an error, not a stream without a subject. */
function streamKey(stream: unknown): string {
  const s = needStream(stream) as { mode?: unknown; subject?: unknown; subcontext?: unknown; label?: unknown };
  const has = (key: string) => Object.prototype.hasOwnProperty.call(s, key);
  const id = (key: 'subject' | 'subcontext') => (has(key) ? needUuid(s[key], `stream ${key} must be a valid identifier`, `stream ${key} must be a string`) : '');
  if (has('mode') && !Number.isInteger(s.mode)) throw new TypeError('stream mode must be a number');
  const ids = [id('subject'), id('subcontext')];
  if (has('label') && typeof s.label !== 'string') throw new TypeError('stream label must be a string');
  return JSON.stringify([s.mode ?? 0, ...ids, s.label ?? '']);
}

type TokenKind = 'session' | 'refresh';
/** The claims of both kinds look alike. Nakama tells them apart by the key they are signed with. */
const tokenSignature = (kind: TokenKind, text: string) => createHmac('sha256', `test-${kind}-key`).update(text).digest('base64url');

/** An access token or a refresh token that the fake nk.sessionLogout takes for real. `exp` is in seconds. */
export function signToken(kind: TokenKind, claims: { uid?: string; exp?: number; vrs?: Record<string, string>; [claim: string]: unknown }): string {
  const text = [{ alg: 'HS256', typ: 'JWT' }, claims].map((part) => Buffer.from(JSON.stringify(part), 'utf8').toString('base64url')).join('.');
  return `${text}.${tokenSignature(kind, text)}`;
}

/** Before-hooks that Nakama calls with null, and whose answer it ignores. Only a throw refuses the call. */
const NO_DATA = ['registerBeforeGetAccount', 'registerBeforeDeleteAccount'];

const isBuffer = (value: unknown): value is ArrayBuffer => Object.prototype.toString.call(value) === '[object ArrayBuffer]';

function toArrayBuffer(bytes: Buffer): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export function presence(userId: string, username = userId, sessionId = `s-${userId}`): Presence {
  return { userId, sessionId, username, node: 'nakama' };
}

export interface LoadOptions {
  /** Skip calling InitModule. */
  noInit?: boolean;
  env?: Record<string, string>;
  /** SQL handlers installed before InitModule runs. */
  sql?: [SqlPattern, SqlAnswer][];
  /** Fake wall clock (ms) for the module's Date.now(); every match loop advances it by one tick. */
  clock?: number;
  /** Copy match state through JSON between callbacks, as Nakama hands plain state back. */
  jsonState?: boolean;
  /**
   * Hand each callback the state as Nakama's JS runtime does (see gojaView): a copy that came back
   * from Go, where assigning a value into it stores a copy of that value. Functions in it stay usable.
   */
  gojaState?: boolean;
  /** Rewrites the built index.js before it runs, e.g. to load a reference build with a change undone. */
  transform?: (source: string) => string;
}

/**
 * A value as goja exports it to Go and gives it back: plain objects and arrays are copied, functions stay what they
 * are, undefined becomes null.
 */
function exported<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value ?? (null as T);
  if (Array.isArray(value)) return Array.from(value, (v: unknown) => exported(v)) as unknown as T;
  // The module has its own Object.prototype. Anything but a plain object (the fake nk's Maps) stays as it is.
  const proto = Object.getPrototypeOf(value) as object | null;
  if (proto && Object.getPrototypeOf(proto) !== null) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, exported(v)])) as unknown as T;
}

/** Arrays that a callback read out of its match state. Nakama's SQL functions refuse them as the list of parameters. */
const stateArrays = new WeakSet<object>();
function checkParams(args: unknown): void {
  if (args !== null && typeof args === 'object' && stateArrays.has(args)) throw new TypeError('expects array of query params');
}

/** What a callback assigned into the top level of its state, and what lies in it. That stays JavaScript until the callback ends. */
const madeHere = new WeakSet<object>();
/** Arrays that a callback assigned further down, into what came back from Go. See gojaView. */
const slices = new WeakSet<object>();
function mark(value: unknown, as: WeakSet<object>): void {
  if (value === null || typeof value !== 'object' || as.has(value)) return;
  if (Array.isArray(value) || as === madeHere) as.add(value);
  for (const part of Object.values(value)) mark(part, as);
}

/**
 * Match state as a goja callback sees it. Nakama exports the returned state to Go maps and slices
 * after every callback and wraps those again for the next one. Reads and nested writes reach the Go
 * value, but assigning a value stores an exported copy, so a fresh object or array assigned into the
 * state and then changed through a local reference (`var row = state.rows[k] = []; row[0] = x`)
 * loses the later change. Plain JS state hides that bug.
 *
 * An array that was assigned below the top level (`state.accounts[id].devices = left`) is a bare Go slice until the
 * next callback begins, when Nakama puts a pointer to every slice in the state (`pointerizeSlices`). Until then each read
 * wraps the slice anew: replacing an element reaches the state, and what is pushed is lost.
 */
export function gojaView<T>(value: T, top = true): T {
  if (value === null || typeof value !== 'object') return value;
  const source = value as unknown as object;
  const slice = slices.has(source) ? (source as unknown[]) : null;
  const view = new Proxy(slice ? [...slice] : source, {
    get(target, key, receiver) {
      const v = Reflect.get(target, key, receiver) as unknown;
      return typeof key === 'string' && v !== null && typeof v === 'object' ? gojaView(v, false) : v;
    },
    set(target, key, v) {
      const copy = exported(v as unknown);
      mark(copy, top || madeHere.has(source) ? madeHere : slices);
      if (slice && Number(key) < slice.length) slice[Number(key)] = copy;
      return Reflect.set(target, key, copy);
    },
  });
  if (Array.isArray(value)) stateArrays.add(view);
  return view as unknown as T;
}

export function loadModule(opts: LoadOptions = {}): LoadedModule {
  const file = buildModule();
  const raw = readFileSync(file, 'utf8');
  const source = opts.transform ? opts.transform(raw) : raw;
  const context = vm.createContext({});
  const clock = typeof opts.clock === 'number' ? { now: opts.clock } : null;
  if (clock) {
    (context as Record<string, unknown>).__hubFakeNow = () => clock.now;
    vm.runInContext('Date.now = function () { return __hubFakeNow(); };', context);
  }
  vm.runInContext(source, context, { filename: 'index.js' });
  const global = context as Record<string, unknown>;

  const logger = {
    lines: [] as LoggedLine[],
    info(m: string) { logger.lines.push({ level: 'info', message: m }); },
    warn(m: string) { logger.lines.push({ level: 'warn', message: m }); },
    error(m: string) { logger.lines.push({ level: 'error', message: m }); },
    debug(m: string) { logger.lines.push({ level: 'debug', message: m }); },
  };

  const registered: Registered = { rpcs: new Map(), matches: new Map(), rtBefore: new Map(), matchmakerMatched: null, other: new Map() };
  const initializer: Record<string, (...args: unknown[]) => void> = new Proxy({}, {
    get(_t, prop: string) {
      return (...args: unknown[]) => {
        if (prop === 'registerRpc') {
          if (registered.rpcs.has(args[0] as string)) throw new Error(`duplicate rpc ${String(args[0])}`);
          registered.rpcs.set(args[0] as string, args[1] as never);
        } else if (prop === 'registerMatch') {
          if (registered.matches.has(args[0] as string)) throw new Error(`duplicate match ${String(args[0])}`);
          registered.matches.set(args[0] as string, args[1] as never);
        } else if (prop === 'registerRtBefore') {
          registered.rtBefore.set(args[0] as string, args[1] as never);
        } else if (prop === 'registerMatchmakerMatched') {
          if (registered.matchmakerMatched) throw new Error('only one matchmaker hook');
          registered.matchmakerMatched = args[0] as never;
        } else {
          registered.other.set(prop, args[0]);
        }
      };
    },
  }) as Record<string, (...args: unknown[]) => void>;

  const handlers: { pattern: SqlPattern; answer: SqlAnswer }[] = [];
  const matchesTest = (pattern: SqlPattern, sql: string) =>
    typeof pattern === 'string' ? sql.includes(pattern) : pattern instanceof RegExp ? pattern.test(sql) : pattern(sql);
  const answer = (sql: string, args: unknown[]) => {
    for (let i = handlers.length - 1; i >= 0; i -= 1) {
      const h = handlers[i]!;
      if (matchesTest(h.pattern, sql)) return typeof h.answer === 'function' ? h.answer(args, sql) : h.answer;
    }
    // Unless a test says otherwise, no password was reset: every login is still good.
    if (/^SELECT game\.(login_ok|portal_ticket_store)\(/.test(sql)) return [{ result: 'true' }];
    return [];
  };

  const env = { TICKET_HMAC_KEY: 'test-ticket-key', RECOVERY_PEPPER: 'test-pepper', AUDIT_KEY: 'test-audit', ...(opts.env ?? {}) };
  const makeCtx = (input: CtxInput = {}): Record<string, unknown> => ({
    userId: input.userId,
    username: input.username ?? input.userId,
    sessionId: input.sessionId,
    vars: input.vars === undefined ? null : input.vars,
    env: input.env ?? env,
    matchId: input.matchId,
    clientIp: input.clientIp,
    userSessionExp: input.userSessionExp,
    node: 'nakama',
    executionMode: 'rpc',
  });

  // ---- friends, as in Nakama's core_friend.go. An account exists when it is in nk.accounts; asking or
  // blocking any other id does nothing and is no error.
  const nameOf = (userId: string) => (nk.accounts.get(userId) as { user?: { username?: string } } | undefined)?.user?.username ?? `user_${userId.slice(0, 6)}`;
  const edge = (from: string, to: string) => nk.friends.get(from)?.friends.find((f) => f.user.userId === to)?.state;
  const setEdge = (from: string, to: string, state: number | null) => {
    const rows = nk.friends.get(from)?.friends ?? [];
    const row = rows.find((f) => f.user.userId === to);
    if (row && state !== null) row.state = state; // Accepting and blocking keep the row's position.
    else nk.friends.set(from, { friends: [...rows.filter((f) => f !== row), ...(state === null ? [] : [{ user: { userId: to, username: nameOf(to) }, state }])] });
  };
  /** Nakama's `position`: the time a row was made. Here the order in which the rows were first seen. */
  const positions = new WeakMap<object, number>();
  let lastPosition = 0;
  const position = (row: object): number => {
    if (!positions.has(row)) positions.set(row, (lastPosition += 1));
    return positions.get(row)!;
  };
  /** Names the first row of the next page. */
  const readCursor = (cursor: string): [state: number, position: number] | null => {
    const found = /^friends:(\d):(\d+)$/.exec(Buffer.from(cursor, 'base64url').toString('utf8'));
    return found && [Number(found[1]), Number(found[2])];
  };
  const friendCall = (call: FriendCall['call'], userId: unknown, username: unknown, ids: unknown, usernames: unknown, metadata?: unknown): string[] => {
    const from = needUuid(userId, 'expects user ID to be a valid identifier');
    if (typeof username !== 'string' || !username) throw new TypeError('expects a username string');
    const list = (value: unknown): string[] => {
      if (value === undefined || value === null) return [];
      if (!Array.isArray(value) && Object.prototype.toString.call(value) !== '[object Array]') throw new TypeError('expects an array of strings');
      return [...(value as string[])];
    };
    const wanted = list(ids);
    for (const id of wanted) {
      if (needUuid(id, `invalid user id: ${id}`) === '00000000-0000-0000-0000-000000000000') throw new TypeError(`invalid user id: ${id}`);
      if (id === from) throw new TypeError(`cannot ${call} self`);
    }
    const names = list(usernames);
    for (const name of names) {
      if (!name) throw new TypeError(`username to ${call} must not be empty`);
      if (name === username) throw new TypeError(`cannot ${call} self`);
    }
    // Without either list, removing and blocking return at once. Asking does not.
    if (call !== 'add' && (ids ?? null) === null && (usernames ?? null) === null) return [];
    const byName = new Map([...nk.accounts].map(([id, account]) => [(account as { user?: { username?: string } }).user?.username, id]));
    const known = names.map((name) => byName.get(name)).filter((id): id is string => id !== undefined);
    if (wanted.length + known.length === 0) throw new TypeError('no valid ID or username was provided');
    if (call === 'add' && Object.prototype.toString.call(metadata) !== '[object Object]') throw new TypeError('invalid metadata: must be an object');
    nk.friendCalls.push({ call, userId: from, username, ids: wanted, usernames: names, ...(call === 'add' ? { metadata } : {}) });
    return [...new Set([...wanted, ...known])];
  };
  /** Whose token it is, or null when Nakama refuses it: another kind or key, run out, or without `exp`. */
  const tokenUser = (kind: TokenKind, token: string): string | null => {
    const parts = token.split('.');
    if (parts.length !== 3 || parts[2] !== tokenSignature(kind, `${parts[0]}.${parts[1]}`)) return null;
    const [head, claims] = parts.slice(0, 2).map((part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>);
    const alive = Number.isInteger(claims!.exp) && (claims!.exp as number) * 1000 > (clock ? clock.now : Date.now());
    return head!.alg === 'HS256' && alive && typeof claims!.uid === 'string' ? claims!.uid.toLowerCase() : null;
  };
  /** A notification Nakama stores by itself, without nk.notificationSend. */
  const ownNotice = (to: string, code: number, subject: string, username: string) => {
    nk.notifications.push({ userId: to, subject, content: { username }, code });
  };

  const fakeMatches = new Map<string, FakeMatch>();
  let storageVersion = 0;
  const nk: FakeNakama = {
    sqlCalls: [],
    onSql(pattern, ans) {
      handlers.push({ pattern, answer: ans });
    },
    localcache: new Map(),
    storage: new Map(),
    accounts: new Map(),
    notifications: [],
    friends: new Map(),
    friendCalls: [],
    streams: new Map(),
    connect(userId, sessionId, o) {
      const key = streamKey({ mode: 0, subject: userId });
      const row = { userId, sessionId: needUuid(sessionId, 'expects a valid session id'), nodeId: 'nakama', hidden: o?.hidden ?? true, persistence: false, username: nameOf(userId), status: '', reason: 0 };
      nk.streams.set(key, [...(nk.streams.get(key) ?? []), row]);
    },
    logouts: [],
    disconnects: [],
    matches: fakeMatches,
    signals: [],
    listLagMs: 0,
    sqlQuery(sql: string, args: unknown[]) {
      checkParams(args);
      nk.sqlCalls.push({ sql, args, kind: 'query' });
      return answer(sql, args);
    },
    sqlExec(sql: string, args: unknown[]) {
      checkParams(args);
      nk.sqlCalls.push({ sql, args, kind: 'exec' });
      const rows = answer(sql, args);
      return { rowsAffected: rows.length };
    },
    uuidv4: () => randomUUID(),
    sha256Hash: (input: string) => createHash('sha256').update(input, 'utf8').digest('hex'),
    accountGetId(userId: string) {
      return nk.accounts.get(userId) ?? { user: { userId, username: `user_${userId.slice(0, 6)}` } };
    },
    usersGetId(ids: string[]) {
      return ids.map((id) => {
        const a = nk.accounts.get(id) as { user?: { username?: string } } | undefined;
        return { userId: id, username: a?.user?.username ?? `user_${id.slice(0, 6)}` };
      });
    },
    usersGetUsername(names: string[]) {
      return names.map((n) => ({ userId: `id-${n}`, username: n }));
    },
    accountUpdateId() {},
    linkEmail() {},
    linkCustom() {},
    linkDevice() {},
    unlinkDevice() {},
    authenticateTokenGenerate(userId: string) {
      return { token: `token-${userId}`, exp: 0 };
    },
    localcacheGet(key: string) {
      return nk.localcache.has(key) ? nk.localcache.get(key) : null;
    },
    localcachePut(key: string, value: unknown) {
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
        throw new Error('TypeError: expects value to be string, numeric or boolean');
      }
      nk.localcache.set(key, value);
    },
    localcacheDelete(key: string) {
      nk.localcache.delete(key);
    },
    binaryToString(data: ArrayBuffer) {
      if (!isBuffer(data)) throw new TypeError('expects a ArrayBuffer object');
      try {
        return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
      } catch {
        throw new TypeError('expects data to be UTF-8 encoded');
      }
    },
    stringToBinary(text: string) {
      return toArrayBuffer(Buffer.from(text, 'utf8'));
    },
    base64UrlDecode(text: string, padding = true) {
      if (typeof text !== 'string') throw new TypeError('expects string');
      const full = padding ? text : text.padEnd(Math.ceil(text.length / 4) * 4, '=');
      // Go's URLEncoding: its own alphabet only, and always a multiple of four with at most two "=".
      if (full.length % 4 || !/^[A-Za-z0-9_-]*={0,2}$/.test(full)) throw new Error(`Failed to decode string: ${full}`);
      return toArrayBuffer(Buffer.from(full, 'base64url'));
    },
    secureRandomBytes(count: number) {
      if (!Number.isInteger(count) || count < 1 || count > 1000) throw new TypeError('count must be 1-1000');
      return toArrayBuffer(randomBytes(count));
    },
    base16Encode(data: ArrayBuffer | string) {
      if (typeof data !== 'string' && !isBuffer(data)) throw new TypeError('expects a string or ArrayBuffer object');
      return (typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data)).toString('hex');
    },
    sessionLogout(userId: string, token?: string, refreshToken?: string) {
      if (userId === '') throw new TypeError('expects a user id');
      const id = needUuid(userId, 'expects a valid user id');
      if (token !== undefined && typeof token !== 'string') throw new TypeError('expects token to be a string');
      if (refreshToken !== undefined && typeof refreshToken !== 'string') throw new TypeError('expects refresh token to be a string');
      // An empty text counts as no token. Any other must be this user's, of its own kind, and not run out.
      for (const [kind, text] of [['session', token], ['refresh', refreshToken]] as const) {
        if (text && tokenUser(kind, text) !== id) throw new Error(`failed to logout: ${kind} token invalid`);
      }
      nk.logouts.push({ userId: id, token: token ?? '', refreshToken: refreshToken ?? '' });
    },
    sessionDisconnect(sessionId: string, reason?: number | null) {
      const id = needUuid(sessionId, 'expects a valid session id');
      if (reason !== undefined && reason !== null && (!Number.isInteger(reason) || reason < 0 || reason > 4)) throw new TypeError('invalid disconnect reason, must be a value 0-4');
      nk.disconnects.push({ sessionId: id, reason: reason ?? null });
      for (const [key, rows] of nk.streams) nk.streams.set(key, rows.filter((p) => p.sessionId !== id));
    },
    streamUserList(stream: unknown, includeHidden = true, includeNotHidden = true) {
      needStream(stream);
      if (typeof includeHidden !== 'boolean' || typeof includeNotHidden !== 'boolean') throw new TypeError('expects boolean');
      return (nk.streams.get(streamKey(stream)) ?? []).filter((p) => (p.hidden ? includeHidden : includeNotHidden)).map((p) => ({ ...p }));
    },
    streamCount(stream: unknown) {
      return (nk.streams.get(streamKey(stream)) ?? []).length;
    },
    notificationSend(userId: string, subject: string, content: unknown, code: number) {
      nk.notifications.push({ userId, subject, content, code });
    },
    // The rows carry less than on the server: only who it is and the state.
    friendsList(userId: string, limit?: number | null, state?: number | null, cursor?: string | null) {
      if (userId === '') throw new TypeError('expects a user ID string');
      const id = needUuid(userId, 'expects user ID to be a valid identifier');
      const most = needInt(limit ?? 100);
      if (most < 1 || most > 1000) throw new TypeError('expects limit to be 1-1000');
      const only = needInt(state ?? -1); // -1 is every state
      if (only < -1 || only > 3) throw new TypeError('expects state to be 0-3');
      if (typeof (cursor ?? '') !== 'string') throw new TypeError('expects string');
      const from = cursor ? readCursor(cursor) : null;
      // A cursor from a list of every state may go on in one state, if its next row has that state.
      if (cursor && (!from || (only !== -1 && only !== from[0]))) throw new Error('error while trying to list friends for a user: friend cursor invalid');
      const rows = (nk.friends.get(id)?.friends ?? [])
        .map((row) => ({ row, at: [row.state, position(row)] as [number, number] }))
        .filter(({ at }) => (only === -1 || at[0] === only) && (!from || at[0] > from[0] || (at[0] === from[0] && at[1] >= from[1])))
        .sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1]);
      const next = rows[most];
      return {
        friends: rows.slice(0, most).map(({ row }) => ({ user: { ...row.user }, state: row.state })),
        ...(next ? { cursor: Buffer.from(`friends:${next.at.join(':')}`, 'utf8').toString('base64url') } : {}),
      };
    },
    friendsAdd(userId: string, username: string, ids?: unknown, usernames?: unknown, metadata?: unknown) {
      for (const to of friendCall('add', userId, username, ids, usernames, metadata)) {
        const mine = edge(userId, to);
        const theirs = edge(to, userId);
        if (mine === 2 && theirs === 1) {
          setEdge(userId, to, 0);
          setEdge(to, userId, 0);
          ownNotice(to, -3, `${username} accepted your friend request`, username);
        } else if (mine === undefined && theirs === undefined && nk.accounts.has(to)) {
          setEdge(userId, to, 1);
          setEdge(to, userId, 2);
          ownNotice(to, -2, `${username} wants to add you as a friend`, username);
        }
      }
    },
    friendsDelete(userId: string, username: string, ids?: unknown, usernames?: unknown) {
      for (const to of friendCall('delete', userId, username, ids, usernames)) {
        const both = edge(userId, to) !== undefined && edge(to, userId) !== undefined && edge(to, userId) !== 3;
        setEdge(userId, to, null);
        if (edge(to, userId) !== 3) setEdge(to, userId, null);
        if (both) ownNotice(to, -9, `${username} removed you as a friend`, username);
      }
    },
    friendsBlock(userId: string, username: string, ids?: unknown, usernames?: unknown) {
      for (const to of friendCall('block', userId, username, ids, usernames)) {
        if (edge(userId, to) === undefined && !nk.accounts.has(to)) continue;
        setEdge(userId, to, 3);
        if (edge(to, userId) !== 3) setEdge(to, userId, null);
      }
    },
    storageRead(keys: { collection: string; key: string; userId: string }[]) {
      const out: unknown[] = [];
      for (const k of keys) {
        const row = nk.storage.get(`${k.collection}/${k.key}/${k.userId}`);
        if (row) out.push({ collection: k.collection, key: k.key, userId: k.userId, value: JSON.parse(JSON.stringify(row.value)), version: row.version, permissionRead: row.permissionRead, permissionWrite: row.permissionWrite, createTime: 0, updateTime: 0 });
      }
      return out;
    },
    storageWrite(objects: { collection: string; key: string; userId: string; value: Record<string, unknown>; version?: string; permissionRead?: number; permissionWrite?: number }[]) {
      // All-or-nothing, like Nakama's multi-object write.
      for (const o of objects) {
        const id = `${o.collection}/${o.key}/${o.userId}`;
        const row = nk.storage.get(id);
        if (o.version === '*' && row) throw new Error('Storage write rejected - version check failed.');
        if (o.version && o.version !== '*' && (!row || row.version !== o.version)) throw new Error('Storage write rejected - version check failed.');
      }
      return objects.map((o) => {
        storageVersion += 1;
        const version = `v${storageVersion}`;
        nk.storage.set(`${o.collection}/${o.key}/${o.userId}`, {
          value: JSON.parse(JSON.stringify(o.value)),
          version,
          permissionRead: o.permissionRead ?? 1,
          permissionWrite: o.permissionWrite ?? 1,
        });
        return { collection: o.collection, key: o.key, userId: o.userId, version };
      });
    },
    storageList(userId: string | null, collection: string, limit?: number, _cursor?: string) {
      const objects: unknown[] = [];
      for (const [id, row] of nk.storage) {
        const [c, k, u] = id.split('/') as [string, string, string];
        if (c !== collection || (userId && u !== userId)) continue;
        objects.push({ collection: c, key: k, userId: u, value: JSON.parse(JSON.stringify(row.value)), version: row.version, permissionRead: row.permissionRead, permissionWrite: row.permissionWrite, createTime: 0, updateTime: 0 });
        if (limit && objects.length >= limit) break;
      }
      return { objects, cursor: '' };
    },
    storageDelete(objects: { collection: string; key: string; userId: string }[]) {
      for (const o of objects) nk.storage.delete(`${o.collection}/${o.key}/${o.userId}`);
    },
    matchCreate(module: string, params: Record<string, unknown>) {
      const h = registered.matches.get(module);
      if (!h) throw new Error(`no match module ${module}`);
      const matchId = `${randomUUID()}.nakama`;
      const init = h.matchInit!(makeCtx({ matchId }), logger, nk, params ?? {}) as { state: unknown; tickRate: number; label: string };
      const match: FakeMatch = {
        matchId,
        module,
        state: opts.gojaState ? exported(init.state) : init.state,
        label: init.label ?? '',
        tickRate: init.tickRate,
        tick: 0,
        presences: new Map(),
        dispatcher: makeDispatcher((label) => {
          match.label = label;
        }),
        ended: false,
        createdAt: Date.now(),
      };
      fakeMatches.set(matchId, match);
      return matchId;
    },
    matchGet(id: string) {
      const m = fakeMatches.get(id);
      if (!m || m.ended) return null;
      return listed(m);
    },
    matchList(limit: number, _authoritative?: boolean | null, label?: string | null, minSize?: number | null, maxSize?: number | null, query?: string | null) {
      const out: unknown[] = [];
      for (const m of fakeMatches.values()) {
        if (m.ended) continue;
        if (nk.listLagMs > 0 && Date.now() - m.createdAt < nk.listLagMs) continue;
        if (label !== null && label !== undefined && label !== '' && m.label !== label) continue;
        if (minSize !== null && minSize !== undefined && m.presences.size < minSize) continue;
        if (maxSize !== null && maxSize !== undefined && m.presences.size > maxSize) continue;
        if (!labelMatches(m.label, query)) continue;
        out.push(listed(m));
        if (out.length >= limit) break;
      }
      return out;
    },
    matchSignal(id: string, data: string) {
      nk.signals.push({ matchId: id, data });
      const m = fakeMatches.get(id);
      if (!m || m.ended) throw new Error('match not found');
      return driverFor(m).signal(data) ?? '';
    },
  } as FakeNakama;

  for (const [pattern, ans] of opts.sql ?? []) nk.onSql(pattern, ans);

  function driverFor(match: FakeMatch): MatchDriver {
    const h = registered.matches.get(match.module)!;
    const d = match.dispatcher;
    const view = () => (opts.gojaState ? gojaView(match.state) : match.state);
    const keep = (state: unknown) => (opts.gojaState ? exported(state) : opts.jsonState ? plain(state) : state);
    const step = (name: string, ...rest: unknown[]) => {
      const res = h[name]!(makeCtx({ matchId: match.matchId }), logger, nk, d, match.tick, view(), ...rest) as { state: unknown } | null;
      if (res === null || res === undefined) {
        match.ended = true;
        return null;
      }
      match.state = keep(res.state);
      return res;
    };
    return {
      match,
      dispatcher: d,
      get state() { return match.state; },
      joinAttempt(p, ctx, metadata) {
        const res = h.matchJoinAttempt!(makeCtx({ userId: p.userId, sessionId: p.sessionId, username: p.username, matchId: match.matchId, ...(ctx ?? {}) }), logger, nk, d, match.tick, view(), p, metadata ?? {}) as { state: unknown; accept: boolean; rejectMessage?: string } | null;
        if (!res) return { accept: false, rejectMessage: 'match_ended' };
        match.state = keep(res.state);
        return { accept: res.accept, rejectMessage: res.rejectMessage };
      },
      join(presences, ctx, metadata) {
        const verdicts = presences.map((p) => this.joinAttempt(p, ctx, metadata));
        const accepted = presences.filter((_p, i) => verdicts[i]!.accept);
        if (accepted.length) {
          for (const p of accepted) match.presences.set(p.sessionId, p);
          step('matchJoin', accepted);
        }
        return verdicts;
      },
      leave(presences) {
        for (const p of presences) match.presences.delete(p.sessionId);
        step('matchLeave', presences);
      },
      loop(messages = []) {
        match.tick += 1;
        if (clock) clock.now += 1000 / (match.tickRate || 1);
        const wire = messages.map((m) => ({
          sender: m.sender,
          opCode: m.opCode,
          // Raw bytes stay raw (binary INPUT); a string or object goes through utf8 like a JSON frame.
          data: m.data instanceof Uint8Array
            ? m.data.buffer.slice(m.data.byteOffset, m.data.byteOffset + m.data.byteLength)
            : (nk.stringToBinary as (t: string) => ArrayBuffer)(typeof m.data === 'string' ? m.data : JSON.stringify(m.data)),
          reliable: true,
          receiveTimeMs: 0,
        }));
        return step('matchLoop', wire) !== null;
      },
      ticks(count) {
        for (let i = 0; i < count; i += 1) if (!this.loop([])) return false;
        return true;
      },
      signal(data) {
        const res = h.matchSignal!(makeCtx({ matchId: match.matchId }), logger, nk, d, match.tick, view(), data) as { state: unknown; data?: string } | null;
        if (!res) {
          match.ended = true;
          return undefined;
        }
        match.state = keep(res.state);
        return res.data;
      },
      terminate(grace = 0, graceLoops = 0) {
        step('matchTerminate', grace);
        for (let i = 0; i < graceLoops && !match.ended; i += 1) this.loop([]);
        match.ended = true;
      },
    };
  }

  const loaded: LoadedModule = {
    global,
    clock,
    nk,
    logger,
    initializer,
    registered,
    ctx: makeCtx,
    makeDispatcher,
    source,
    call<T>(rpcId: string, ctx: CtxInput, body?: unknown): T {
      const fn = registered.rpcs.get(rpcId);
      if (!fn) throw new Error(`no rpc ${rpcId}`);
      const raw = fn(makeCtx(ctx), logger, nk, body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body));
      try {
        return JSON.parse(raw) as T;
      } catch {
        return raw as unknown as T;
      }
    },
    before(id: string, ctx: CtxInput, body?: Record<string, unknown>) {
      const fn = registered.other.get(id) as (ctx: unknown, logger: unknown, nk: unknown, body: unknown) => Record<string, unknown>;
      if (!fn) throw new Error(`no before hook ${id}`);
      const answer = fn(makeCtx(ctx), logger, nk, NO_DATA.includes(id) ? null : body);
      return (NO_DATA.includes(id) ? undefined : answer) as Record<string, unknown>;
    },
    rtBefore(id, ctx, envelope) {
      const fn = registered.rtBefore.get(id);
      if (!fn) throw new Error(`no rt before hook ${id}`);
      return fn(makeCtx(ctx), logger, nk, envelope) as Record<string, unknown>;
    },
    matchmake(matches) {
      if (!registered.matchmakerMatched) throw new Error('no matchmaker hook');
      return registered.matchmakerMatched(makeCtx({}), logger, nk, matches) as string | undefined;
    },
    startMatch(module, params) {
      const id = (nk.matchCreate as (m: string, p: Record<string, string>) => string)(module, params ?? {});
      return driverFor(fakeMatches.get(id)!);
    },
    driver(matchId) {
      const m = fakeMatches.get(matchId);
      if (!m) throw new Error(`no match ${matchId}`);
      return driverFor(m);
    },
  };

  if (!opts.noInit) {
    const init = global.InitModule as (ctx: unknown, logger: unknown, nk: unknown, initializer: unknown) => void;
    if (typeof init !== 'function') throw new Error('InitModule is not a top-level function');
    init(makeCtx({}), logger, nk, initializer);
  }
  return loaded;
}

/** Copy a value out of the vm realm (arrays/objects from the module fail deepStrictEqual's prototype check). */
export function plain<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}
