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

/**
 * Places of 0.16.1's declarations that are compared as if they had already been wider, and why no game breaks on
 * it. For example one more reason in an answer. Everything else in the same type is still compared.
 */
const WIDER: readonly { file: string; was: string; is: string; why: string }[] = [
  { file: 'types.d.ts', was: "'god_mode' | 'server_board' | 'unranked'", is: "'god_mode' | 'server_board' | 'unranked' | 'guest'", why: 'no game compares the reason with a list' },
];

/** One declaration file of 0.16.1, ready to compare. */
function comparable(path: string, text: string): string {
  // The lists of ids may grow (above), so both sides get today's.
  const ids = (now: unknown): string => JSON.stringify(now, null, 1).replace(/^( *)"(\w+)": /gm, '$1readonly $2: ');
  let wider = text;
  for (const { file: at, was, is } of WIDER) {
    if (at !== path) continue;
    assert.equal(wider.split(was).length, 2, `${at} has this once: ${was}`);
    wider = wider.replace(was, () => is);
  }
  const grown = wider
    .replace(/(declare const (GAME_IDS|RELIC_IDS): readonly) \[[^\]]*\]/g, (_, start: string, name: 'GAME_IDS' | 'RELIC_IDS') => `${start} ${ids(today[name])}`)
    .replace(/(declare const (BoardId|HubEvent):) \{[^}]*\}/g, (_, start: string, name: 'BoardId' | 'HubEvent') => `${start} ${ids(today[name])}`);
  // TypeScript compares what a method takes only loosely, and what a property that holds a function takes strictly.
  const file = ts.createSourceFile(path, grown, ts.ScriptTarget.ES2022);
  const { transformed: [strict] } = ts.transform(file, [(context) => {
    const visit = (node: ts.Node): ts.Node => {
      const inner = ts.visitEachChild(node, visit, context);
      if (!ts.isMethodSignature(inner)) return inner;
      return ts.factory.createPropertySignature(inner.modifiers, inner.name, inner.questionToken, ts.factory.createFunctionTypeNode(inner.typeParameters, inner.parameters, inner.type!));
    };
    return (node) => ts.visitNode(node, visit, ts.isSourceFile);
  }]);
  return ts.createPrinter().printFile(strict!);
}

/** Every field and option of `before` that `now` has no more, however deep. A lost optional one still fits both ways. */
function goneFields(checker: ts.TypeChecker, before: ts.Type, now: ts.Type, at: string, seen = new Map<ts.Type, Set<ts.Type>>()): string[] {
  const parts = (type: ts.Type): ts.Type[] => (type.isUnion() ? type.types : [type]).filter((part) => part.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection));
  if (seen.get(before)?.has(now)) return [];
  seen.set(before, (seen.get(before) ?? new Set()).add(now));
  const next = (a: ts.Type, b: ts.Type, step: string): string[] => goneFields(checker, a, b, at + step, seen);
  return parts(before).flatMap((part) => {
    // For one of several shapes, the shape of today that lacks the least.
    const options = parts(now).map((other): string[] => {
      const gone: string[] = [];
      const isOurs = part.symbol?.declarations?.some((d) => !d.getSourceFile().fileName.includes('/node_modules/'));
      if (isOurs) {
        for (const field of checker.getPropertiesOfType(part)) {
          const same = checker.getPropertyOfType(other, field.name);
          if (same) gone.push(...next(checker.getTypeOfSymbol(field), checker.getTypeOfSymbol(same), `.${field.name}`));
          else gone.push(`${at}.${field.name}`);
        }
      }
      const [a, b] = [part, other].map((type) => checker.getTypeArguments(type as ts.TypeReference) ?? []) as [readonly ts.Type[], readonly ts.Type[]];
      a.forEach((arg, i) => b[i] && gone.push(...next(arg, b[i], '<>')));
      for (const kind of [ts.SignatureKind.Call, ts.SignatureKind.Construct]) {
        const others = checker.getSignaturesOfType(other, kind);
        checker.getSignaturesOfType(part, kind).forEach((signature, i) => {
          const same = others[i];
          if (!same) return;
          signature.parameters.forEach((param, k) => same.parameters[k] && gone.push(...next(checker.getTypeOfSymbol(param), checker.getTypeOfSymbol(same.parameters[k]!), `(${param.name})`)));
          gone.push(...next(signature.getReturnType(), same.getReturnType(), '()'));
        });
      }
      return gone;
    });
    return options.sort((a, b) => a.length - b.length)[0] ?? [`${at}: no such shape`];
  });
}

{
  const dir = mkdtempSync(join(tmpdir(), 'sdk-compat-'));
  try {
    for (const [path, text] of Object.entries(oldDeclarations())) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), comparable(path, text));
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
    const inBoth = program.getTypeChecker();
    const exported = (path: string): Map<string, ts.Symbol> => {
      const symbols = inBoth.getExportsOfModule(inBoth.getSymbolAtLocation(program.getSourceFile(path)!)!);
      return new Map(symbols.map((symbol) => [symbol.name, symbol.flags & ts.SymbolFlags.Alias ? inBoth.getAliasedSymbol(symbol) : symbol]));
    };
    const gone = entries.flatMap((entry) => {
      const now = exported(join(src, `${entry}.ts`));
      return [...exported(oldFile(entry))].flatMap(([name, symbol]) => {
        const same = now.get(name);
        if (!same) return [];
        return [
          ...(symbol.flags & ts.SymbolFlags.Value ? goneFields(inBoth, inBoth.getTypeOfSymbol(symbol), inBoth.getTypeOfSymbol(same), name) : []),
          ...(symbol.flags & ts.SymbolFlags.Type ? goneFields(inBoth, inBoth.getDeclaredTypeOfSymbol(symbol), inBoth.getDeclaredTypeOfSymbol(same), name) : []),
        ];
      });
    });
    assert.deepEqual([...new Set(gone)], [], 'a field or an option of 0.16.1 is gone');

    const broken = [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)].map((d) => ({
      what: lines[file.getLineAndCharacterOfPosition(d.start!).line]!.what,
      why: ts.flattenDiagnosticMessageText(d.messageText, '\n'),
    }));
    assert.ok(lines.length > 200, `${lines.length} checks`);
    assert.equal(broken.length, 0, broken.map(({ what, why }) => `${what}\n  ${why.split('\n').slice(0, 6).join('\n  ')}`).join('\n\n'));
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
  for (const amount of [0, -5, 2.5, Number.NaN]) {
    await see(`earn ${amount}`, (sdk) => sdk.earnTickets(amount, 'level_end', `earn-odd-${amount}`));
    await see(`exchange ${amount}`, (sdk) => sdk.exchange(amount, `exchange-odd-${amount}`));
    await see(`spend ${amount}`, (sdk) => sdk.spendTickets('no_such_shop', 'potion', amount, `spend-odd-${amount}`));
    await see(`sell ${amount}`, (sdk) => sdk.sellItem('no_such_shop', 'potion', amount, `sell-odd-${amount}`));
  }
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
  seen.left = page.left();
  return seen;
}

interface Run { levels: string[] }

/**
 * A page of a tab that was open with one version, loaded again with another: a player on the day of the upgrade, or
 * of a step back. Returns what the page finds: the session, the progress on this device and on the account.
 */
async function reloaded(first: Version, second: Version): Promise<Seen> {
  const hub = createMockHub({ now: () => NOW });
  let page = hub.page('nobu', { hash: await hub.enter('nobu') });
  const load = async (version: Version): Promise<{ sdk: HubSdk; own: Run; account: Run; add(level: string): Promise<void> }> => {
    const copy = loadSdk(version);
    delete page.env.hubUrl; // The SDK's own default.
    const sdk = published(copy, hub, page);
    const progress = copy.createProgressStore<Run>({
      key: 'nobu-progress',
      storage: page.env.local!,
      pushDelayMs: 0,
      model: {
        empty: () => ({ levels: [] }),
        normalize: (raw) => ({ levels: [...((raw as Run | null)?.levels ?? [])] }),
        merge: (a, b) => ({ levels: [...new Set([...a.levels, ...b.levels])].sort() }),
      },
    });
    const own = progress.get();
    const { playerId } = await sdk.init('nobu');
    await progress.attach(sdk, playerId);
    return {
      sdk, own, account: progress.get(),
      async add(level) {
        progress.update((run) => ({ levels: [...run.levels, level] }));
        await progress.flush();
      },
    };
  };
  page.env.local!.setItem('nobu-progress', JSON.stringify({ levels: ['before sign-in'] }));
  const before = await load(first);
  await before.add('one');
  const session = before.sdk.getSession!();
  // The cloud save fails, so the last level is only on this device.
  hub.fail('save.put', 'offline', 5);
  await before.add('two');
  hub.fail('save.put', 'offline', 0);
  page = page.reload();
  const after = await load(second);
  assert.deepEqual(after.sdk.getSession!(), session, `${first}, then ${second}: the session of this tab goes on`);
  const { data: cloud } = await after.sdk.loadSave!();
  after.sdk.exit();
  return { own: after.own, account: after.account, cloud, left: page.left() };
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

// --- The upgrade itself: nothing in a player's browser is lost, and a step back loses nothing either. ---

{
  const kept = await inBrowser(() => reloaded('0.16.1', '0.16.1'));
  assert.deepEqual(kept.own, { levels: ['before sign-in'] });
  assert.deepEqual(kept.account, { levels: ['one', 'two'] });
  assert.equal(kept.left, '/hub/#from=nobu');
  assert.deepEqual(await inBrowser(() => reloaded('0.16.1', 'today')), kept);
  assert.deepEqual(await inBrowser(() => reloaded('today', '0.16.1')), kept);
}

// --- HPOS10I and plain script tags read the SDK from the page. ---

for (const version of ['0.16.1', 'today'] as const) {
  const scope = globalThis as { window?: { hubSdk?: unknown } };
  scope.window = {};
  const copy = loadSdk(version);
  const sdk = copy.createHubSdk({ useMock: true });
  assert.equal(copy.installHubSdk(sdk), sdk);
  assert.equal(scope.window.hubSdk, sdk, version);
  delete scope.window;
}

console.log('hub-sdk compatible with 0.16.1 ok');
