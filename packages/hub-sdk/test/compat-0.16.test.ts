// The nine games change from SDK 0.16.1 to 0.17.0 one by one. So two things must hold until the last one has:
// a game gets everything from the new SDK that it got from the old one, and the old SDK keeps working on the new hub.
//
// Compared with the real 0.16.1 (old-sdk.ts): every export and its value, every type both ways, and what each
// member of `HubSdk` gives a game on the same mock hub. What the hub itself answers is held by two more:
// - contract/core-0.16.json: the hub's answers those games read, as samples for the mock and the server.
// - server/test/unit/sdk_0_16.test.ts: every RPC that they call is still there.
//
// Something here fails? Then a change breaks games that are out there. Change it back, or add the new behaviour
// under a new name. Do not edit the fixtures or the samples.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IDBFactory } from 'fake-indexeddb';
import ts from 'typescript';
import { createMockHub, type MockHub, type MockPage } from '../src/entry/mock';
import type { HubSdk } from '../src/index';
import { resetOutboxHandle } from '../src/live';
import { askOverHttp, loadSdk, oldDeclarations, type Version } from './old-sdk';

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Where `now` lacks something that `before` had, or null. More fields are fine; a list must be the same. */
function lost(before: unknown, now: unknown, at: string): string | null {
  if (isObject(before) && isObject(now)) return Object.keys(before).map((key) => lost(before[key], now[key], `${at}.${key}`)).find(Boolean) ?? null;
  if (Array.isArray(before) && Array.isArray(now) && before.length === now.length) return before.map((item, i) => lost(item, now[i], `${at}[${i}]`)).find(Boolean) ?? null;
  return Object.is(before, now) || (Array.isArray(before) && Array.isArray(now) && before.length + now.length === 0) ? null : `${at}: ${JSON.stringify(before)} is now ${JSON.stringify(now)}`;
}
assert.equal(lost({ a: [1], b: null }, { a: [1], b: null, c: 1 }, 'x'), null);
assert.equal(lost({ a: 1 }, {}, 'x'), 'x.a: 1 is now undefined');
assert.equal(lost([1], [1, 2], 'x'), 'x: [1] is now [1,2]');

const old = loadSdk('0.16.1');
const today = loadSdk('today');

// --- Every export of the classic script, and the value of each constant. ---

{
  const [before, now] = [old, today] as unknown as Json[];
  for (const [name, value] of Object.entries(before!)) {
    assert.equal(typeof now![name], typeof value, name);
    if (typeof value === 'function') continue;
    // A list of ids may grow: a new game or Relic is no break.
    if (Array.isArray(value) && /_IDS$/.test(name)) assert.deepEqual(value.filter((id) => !(now![name] as unknown[]).includes(id)), [], name);
    else assert.equal(lost(value, now![name], name), null);
  }
}

// --- Every type, both ways. A game's code compiles as before, and so does a stand-in it wrote for its tests. ---

/** Types that no longer fit one way, and why no game breaks on it. */
const ACCEPTED: Record<string, string> = {};

{
  const dir = mkdtempSync(join(tmpdir(), 'sdk-compat-'));
  try {
    for (const [path, text] of Object.entries(oldDeclarations())) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    const src = fileURLToPath(new URL('../src', import.meta.url));
    const options: ts.CompilerOptions = {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
      lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'], types: [], strict: true, skipLibCheck: true, noEmit: true, allowImportingTsExtensions: true,
    };
    const entries = ['index', ...['core', 'realtime', 'mock', 'feedback', 'progress', 'pb-shop'].map((name) => `entry/${name}`)];
    const oldFile = (entry: string): string => join(dir, `${entry}.d.ts`);

    // What 0.16.1 exported, from its own declarations.
    const first = ts.createProgram(entries.map(oldFile), options);
    const checker = first.getTypeChecker();
    const lines: { text: string; what: string }[] = [];
    entries.forEach((entry, i) => {
      lines.push({ text: `import type * as Old${i} from ${JSON.stringify(oldFile(entry))};`, what: entry });
      lines.push({ text: `import type * as New${i} from ${JSON.stringify(join(src, `${entry}.ts`))};`, what: entry });
      const names = checker.getExportsOfModule(checker.getSymbolAtLocation(first.getSourceFile(oldFile(entry))!)!);
      assert.ok(names.length > 0, entry);
      for (const symbol of names) {
        const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
        const both = (type: (side: string) => string, kind: string): void => {
          lines.push({ text: `export const a${lines.length}: ${type(`Old${i}`)} = null! as ${type(`New${i}`)};`, what: `${entry} ${symbol.name} (${kind}, what the SDK gives)` });
          lines.push({ text: `export const a${lines.length}: ${type(`New${i}`)} = null! as ${type(`Old${i}`)};`, what: `${entry} ${symbol.name} (${kind}, what a game passes in)` });
        };
        if (target.flags & ts.SymbolFlags.Value) {
          lines.push({ text: `export const a${lines.length}: typeof Old${i}.${symbol.name} = null! as typeof New${i}.${symbol.name};`, what: `${entry} ${symbol.name} (value)` });
        }
        if (target.flags & ts.SymbolFlags.Type) {
          const declared = target.declarations?.find((d) => ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d) || ts.isClassDeclaration(d)) as ts.InterfaceDeclaration | undefined;
          const args = declared?.typeParameters?.length ? `<${declared.typeParameters.map(() => 'any').join(', ')}>` : '';
          both((side) => `${side}.${symbol.name}${args}`, 'type');
        }
      }
    });
    const check = join(dir, 'check.ts');
    writeFileSync(check, lines.map((line) => line.text).join('\n'));
    const program = ts.createProgram([check], options);
    const file = program.getSourceFile(check)!;
    const broken = [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)].map((d) => ({
      what: lines[file.getLineAndCharacterOfPosition(d.start!).line]!.what,
      why: ts.flattenDiagnosticMessageText(d.messageText, '\n'),
    }));
    assert.ok(lines.length > 200, `${lines.length} checks`);
    const unexpected = broken.filter(({ what }) => !(what in ACCEPTED));
    assert.equal(unexpected.length, 0, unexpected.map(({ what, why }) => `${what}\n  ${why.split('\n').slice(0, 6).join('\n  ')}`).join('\n\n'));
    assert.deepEqual(Object.keys(ACCEPTED).filter((what) => !broken.some((b) => b.what === what)), [], 'fits now, take it out of ACCEPTED');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// --- What a game sees. The same visit with each SDK on each hub. ---

/** The members of `HubSdk` in 0.16.1. `visit` and `alone` call every one. */
const MEMBERS = [
  'redeemTicket', 'init', 'reportEvent', 'submitScore', 'earnTickets', 'exchange', 'spendTickets', 'sellItem', 'getTicketBalance', 'exit',
  'onBeforeExit', 'getSession', 'refreshSession', 'getLeaderboard', 'loadSave', 'writeSave', 'feedbackAccess', 'submitFeedback',
] as const;
{
  const at = /interface HubSdk \{([\s\S]*?)\n\}/.exec(oldDeclarations()['types.d.ts']!)![1]!;
  const declared = [...at.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/^ {4}(\w+)\??\(/gm)].map((m) => m[1]);
  assert.deepEqual([...declared].sort(), [...MEMBERS].sort(), 'the list is what 0.16.1 declares');
}

type Seen = Record<string, unknown>;
const NOW = Date.UTC(2026, 11, 23, 12);

/** Keeps what each call gave: its answer, or what a game reads of the error. */
function recorder(sdk: HubSdk, copy: ReturnType<typeof loadSdk>) {
  const seen: Seen = {};
  const called = new Set<string>();
  const watched = new Proxy(sdk, {
    get(target, name) {
      called.add(String(name));
      const member = Reflect.get(target, name) as unknown;
      return typeof member === 'function' ? member.bind(target) : member;
    },
  });
  async function see(name: string, call: (sdk: HubSdk) => unknown): Promise<void> {
    try {
      seen[name] = (await call(watched)) ?? null;
    } catch (error) {
      assert.ok(error instanceof copy.HubSdkError, `${name}: ${String(error)}`);
      const { code, status, message, retryable, capLeft, sessionCapLeft, dailyCapLeft, details } = error;
      seen[name] = { code, status, message, retryable, capLeft, sessionCapLeft, dailyCapLeft, details };
    }
  }
  return { seen, called, see };
}

/** Every login has tokens of its own, so of those only the kind is compared. */
function withoutToken(session: unknown): unknown {
  if (!isObject(session)) return session;
  return Object.fromEntries(Object.entries(session).map(([key, value]) => [key, /token$/i.test(key) ? typeof value : value]));
}

async function visit(version: Version, hub: MockHub): Promise<{ seen: Seen; called: Set<string> }> {
  const copy = loadSdk(version);
  const page = hub.page('nobu', { hash: await hub.enter('nobu', { ranked: true }) });
  const { seen, called, see } = recorder(published(copy, hub, page), copy);
  await see('init', (sdk) => sdk.init('nobu'));
  await see('getSession', (sdk) => withoutToken(sdk.getSession!()));
  await see('refreshSession', async (sdk) => withoutToken(await sdk.refreshSession!()));
  await see('event', (sdk) => sdk.reportEvent('nobu.boss_defeated', { boss: 'cone' }, 'event'));
  await see('event again', (sdk) => sdk.reportEvent('nobu.boss_defeated', { boss: 'cone' }, 'event'));
  await see('event of nobody', (sdk) => sdk.reportEvent('nobu.no_such_event', {}, 'event-2'));
  await see('event, wrong data', (sdk) => sdk.reportEvent('nobu.boss_defeated', { boss: 'no such boss' }, 'event-3'));
  await see('earn', (sdk) => sdk.earnTickets(20, 'level_end', 'earn'));
  await see('earn again', (sdk) => sdk.earnTickets(20, 'level_end', 'earn'));
  await see('earn, other amount', (sdk) => sdk.earnTickets(19, 'level_end', 'earn'));
  await see('earn, unknown reason', (sdk) => sdk.earnTickets(20, 'no_such_reason', 'earn-2'));
  await see('earn, too much', (sdk) => sdk.earnTickets(100_000, 'level_end', 'earn-3'));
  await see('earn, god mode', (sdk) => sdk.earnTickets(5, 'level_end', 'earn-4', { godMode: true }));
  for (let i = 0; i < 9; i += 1) await see(`earn ${i}`, (sdk) => sdk.earnTickets(20, 'level_end', `earn-to-cap-${i}`));
  await see('earn, cap', (sdk) => sdk.earnTickets(20, 'level_end', 'earn-over'));
  await see('exchange', (sdk) => sdk.exchange(10, 'exchange'));
  await see('exchange, not a multiple', (sdk) => sdk.exchange(7, 'exchange-2'));
  await see('exchange, too much', (sdk) => sdk.exchange(5000, 'exchange-3'));
  await see('spend', (sdk) => sdk.spendTickets('no_such_shop', 'potion', 1, 'spend'));
  await see('sell', (sdk) => sdk.sellItem('no_such_shop', 'potion', 1, 'sell'));
  await see('balance', (sdk) => sdk.getTicketBalance());
  await see('load, no save', (sdk) => sdk.loadSave!());
  await see('save', (sdk) => sdk.writeSave!({ level: 2 }, { ifVersion: '' }));
  await see('save, conflict', (sdk) => sdk.writeSave!({ level: 3 }, { ifVersion: '' }));
  await see('save, too large', (sdk) => sdk.writeSave!({ text: 'x'.repeat(20_000) }));
  await see('load', (sdk) => sdk.loadSave!());
  await see('score', (sdk) => sdk.submitScore('nobu_trial_time', 20000, { level: '1' }));
  await see('score, impossible', (sdk) => sdk.submitScore('nobu_trial_time', 1, { level: '1' }));
  await see('score, no board', (sdk) => sdk.submitScore('no_such_board', 1));
  await see('leaderboard', (sdk) => sdk.getLeaderboard!('nobu_trial_time', { variant: '1', limit: 5 }));
  await see('feedback access', (sdk) => sdk.feedbackAccess!());
  await see('feedback', (sdk) => sdk.submitFeedback!({ category: 'bug', text: 'The raft floats away.' } as never));
  await see('exit', (sdk) => {
    const order: string[] = [];
    sdk.onBeforeExit!(() => order.push(`open: ${sdk.getSession!() !== null}`));
    sdk.onBeforeExit!(() => order.push('never'))();
    sdk.exit('menu');
    return order;
  });
  seen.left = page.left();
  await see('after exit', (sdk) => sdk.earnTickets(5, 'level_end', 'late'));

  // The same tab again: the hub gave it a new ticket, and the game redeems it by hand.
  const next = recorder(published(copy, hub, hub.page('nobu', { hash: await hub.enter('nobu') })), copy);
  await next.see('redeem', async (sdk) => withoutToken(await sdk.redeemTicket({ game: 'nobu' })));
  await next.see('redeem again', async (sdk) => withoutToken(await sdk.redeemTicket({ game: 'nobu' })));
  return { seen: { ...seen, next: next.seen }, called: new Set([...called, ...next.called]) };
}

/** The SDK for this page, talking to `hub` over HTTP as a published game does. */
function published(copy: ReturnType<typeof loadSdk>, hub: MockHub, page: MockPage): HubSdk {
  const fetchImpl: typeof fetch = (input, init) =>
    askOverHttp(hub, new URL(String(input)).pathname, JSON.parse(String(init?.body)) as Json, new Headers(init?.headers).get('Authorization')!.replace('Bearer ', ''));
  return copy.createHubSdk({ ...page.env, client: copy.createNakamaClient({ serverUrl: 'https://hub.test', serverKey: '', fetchImpl }) });
}

/** The game opened by itself: a published one (`server`), or one on a developer's machine with no server at all. */
async function alone(version: Version, server: boolean): Promise<Seen> {
  const copy = loadSdk(version);
  const hub = createMockHub({ now: () => NOW });
  const local = copy.memoryKeyValue();
  local.setItem(copy.DEVICE_ID_KEY, 'device-1');
  const page = hub.page('nobu');
  page.env.local = local;
  const sdk = server ? published(copy, hub, page) : copy.createHubSdk({ ...page.env, client: undefined, serverUrl: undefined });
  const { seen, see } = recorder(sdk, copy);
  await see('init', (sdk) => sdk.init('nobu'));
  await see('getSession', (sdk) => sdk.getSession!());
  await see('refreshSession', (sdk) => sdk.refreshSession!());
  await see('event', (sdk) => sdk.reportEvent('nobu.boss_defeated', { boss: 'cone' }, 'event'));
  await see('earn', (sdk) => sdk.earnTickets(20, 'level_end', 'earn'));
  await see('exchange', (sdk) => sdk.exchange(10, 'exchange'));
  await see('spend', (sdk) => sdk.spendTickets('shop', 'potion', 1, 'spend'));
  await see('sell', (sdk) => sdk.sellItem('shop', 'potion', 1, 'sell'));
  await see('balance', (sdk) => sdk.getTicketBalance());
  await see('save', (sdk) => sdk.writeSave!({ level: 2 }));
  await see('load', (sdk) => sdk.loadSave!());
  await see('score', (sdk) => sdk.submitScore('nobu_trial_time', 20000, { level: '1' }));
  await see('leaderboard', (sdk) => sdk.getLeaderboard!('nobu_trial_time', { variant: '1' }));
  await see('feedback access', (sdk) => sdk.feedbackAccess!());
  await see('feedback', (sdk) => sdk.submitFeedback!({ category: 'bug', text: 'Hello' } as never));
  await see('redeem', (sdk) => sdk.redeemTicket({ game: 'nobu' }));
  await see('exit', (sdk) => sdk.exit());
  return seen;
}

/** A new browser. Refused rewards are expected here, so the SDK's warnings are muted. */
async function inBrowser<T>(test: () => Promise<T>): Promise<T> {
  const page = globalThis as { indexedDB?: IDBFactory };
  const { warn } = console;
  page.indexedDB = new IDBFactory();
  resetOutboxHandle();
  console.warn = () => undefined;
  try {
    return await test();
  } finally {
    console.warn = warn;
    resetOutboxHandle();
    delete page.indexedDB;
  }
}

{
  const newHub = (): MockHub => createMockHub({ now: () => NOW });
  const oldHub = (): MockHub => createMockHub({ now: () => NOW, features: [] });
  const before = await inBrowser(() => visit('0.16.1', oldHub()));
  assert.deepEqual(MEMBERS.filter((name) => !before.called.has(name)), [], 'the visit uses every member');
  for (const [title, version, hub] of [
    ['0.16.1 on the new hub', '0.16.1', newHub], ['the new SDK on an older hub', 'today', oldHub], ['the new SDK on the new hub', 'today', newHub],
  ] as const) {
    const now = await inBrowser(() => visit(version, hub()));
    assert.equal(lost(before.seen, now.seen, title), null);
  }
  for (const server of [true, false]) {
    assert.equal(lost(await inBrowser(() => alone('0.16.1', server)), await inBrowser(() => alone('today', server)), server ? 'with no ticket' : 'with no server'), null);
  }
}

console.log('hub-sdk compatible with 0.16.1 ok');
