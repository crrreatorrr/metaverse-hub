// Sign in from a game, and how a page load began (§2 of docs/contracts/sign-in-import.md): which host is
// the hub, what a ticket from elsewhere is worth, and the way back to the place the player left.
import assert from 'node:assert/strict';
import { createMockHub } from '../src/entry/mock';
import {
  HubSdkError,
  beginHubVisit,
  createHubSdk,
  memoryKeyValue,
  readTicketParam,
  stripTicketParam,
  type GameId,
  type HubVisitEnv,
  type HubVisitStart,
  type KeyValue,
} from '../src/index';
import { signInKey } from '../src/visit';

const MINUTE = 60_000;
const GAME: GameId = 'nobu';
const STATE = 'S'.repeat(43);
const NOW = Date.parse('2026-12-23T12:00:00Z');

interface Load {
  hash?: string;
  search?: string;
  host?: string;
  /** Default: what a game on `play.hub.test` gives. Null: the game gives none. */
  hubUrl?: string | null;
  referrer?: string;
  navigation?: HubVisitEnv['navigation'];
  tab?: KeyValue;
  now?: number;
}

/** One page load of a game in `tab`, without a browser. */
function load(at: Load): { env: HubVisitEnv; begin(game?: GameId): HubVisitStart; address(): string } {
  const location = { host: at.host ?? 'play.hub.test', pathname: '/nobu/', search: at.search ?? '', hash: at.hash ?? '' };
  const env: HubVisitEnv = {
    ...(at.hubUrl === null ? {} : { hubUrl: at.hubUrl ?? 'https://hub.test/' }),
    session: at.tab ?? memoryKeyValue(),
    now: () => at.now ?? NOW,
    referrer: at.referrer ?? '',
    ...(at.navigation === undefined ? {} : { navigation: at.navigation }),
    location,
    replaceUrl(url) {
      const next = new URL(url, `https://${location.host}`);
      Object.assign(location, { pathname: next.pathname, search: next.search, hash: next.hash });
    },
  };
  return { env, begin: (game = GAME) => beginHubVisit(game, env), address: () => `${location.pathname}${location.search}${location.hash}` };
}

/** A tab that went to the hub to sign in, `agoMs` ago, from `search` and `hash`. */
function signingIn(search: string, hash: string, agoMs = MINUTE): KeyValue {
  const tab = memoryKeyValue();
  tab.setItem(signInKey(GAME), JSON.stringify({ state: STATE, search, hash, at: NOW - agoMs }));
  return tab;
}

const VERIFIED = { kind: 'portal', verified: true };
const UNVERIFIED = { kind: 'portal', verified: false };
const REFUSED = { kind: 'refused', reason: 'origin' };

// --- §2.3: which host is the hub, and what a ticket without a sign-in is worth. ---
{
  const local = 'localhost:5173';
  const rows: [string, Load, object][] = [
    ['an absolute hub address', { referrer: 'https://hub.test/' }, VERIFIED],
    ['its path does not matter', { hubUrl: 'https://hub.test/plaza/', referrer: 'https://hub.test/other' }, VERIFIED],
    ['a path, on play.<domain>: the apex is the hub', { hubUrl: '/hub/', referrer: 'https://hub.test/' }, VERIFIED],
    ['no hub address, on play.<domain>', { hubUrl: null, referrer: 'https://hub.test/' }, VERIFIED],
    ['play.<domain> is not the hub', { hubUrl: '/hub/', referrer: 'https://play.hub.test/sproto/' }, UNVERIFIED],
    ['this page itself', { referrer: 'https://play.hub.test/nobu/' }, UNVERIFIED],
    ['no referrer', { referrer: '' }, UNVERIFIED],
    ['a referrer that is no web address', { referrer: 'android-app://com.example.mail' }, UNVERIFIED],
    ['a referrer that cannot be read', { referrer: 'https://' }, UNVERIFIED],
    ['another site', { referrer: 'https://evil.example/' }, REFUSED],
    ['another site, with only a path for the hub', { hubUrl: '/hub/', referrer: 'https://evil.example/' }, REFUSED],
    ['a host that ends like the hub', { referrer: 'https://evil-hub.test/' }, REFUSED],
    ['a host below the hub', { referrer: 'https://blog.hub.test/' }, REFUSED],
    ['the port is part of the host', { referrer: 'https://hub.test:8443/' }, REFUSED],
    ['a hub with a port', { hubUrl: 'http://hub.test:8080/', host: 'play.hub.test:8080', referrer: 'http://hub.test:8080/' }, VERIFIED],
    ['a hub with a port, from the page alone', { hubUrl: '/hub/', host: 'play.hub.test:8080', referrer: 'http://hub.test:8080/' }, VERIFIED],
    ['localhost: the hub is unknown, nothing is refused', { hubUrl: '/hub/', host: local, referrer: 'http://localhost:5174/' }, UNVERIFIED],
    ['localhost, its own page', { hubUrl: '/hub/', host: local, referrer: `http://${local}/hub/` }, UNVERIFIED],
    ['localhost, with the hub named', { hubUrl: 'http://localhost:5174/', host: local, referrer: 'http://localhost:5174/' }, VERIFIED],
    ['localhost, and the plaza is on another port than the game says', { hubUrl: 'http://localhost:5173/', host: 'localhost:4000', referrer: 'http://localhost:5174/' }, UNVERIFIED],
    ['localhost, and the plaza was opened by its number', { hubUrl: 'http://localhost:5174/', host: local, referrer: 'http://127.0.0.1:5174/' }, UNVERIFIED],
    ['localhost under a name, and by its IPv6 number', { hubUrl: 'https://hub.test/', host: 'nobu.localhost:8080', referrer: 'http://[::1]:5173/' }, UNVERIFIED],
    ['another site, from localhost', { hubUrl: 'http://localhost:5174/', host: local, referrer: 'https://evil.example/' }, REFUSED],
    ['a site that only begins like localhost', { hubUrl: 'http://localhost:5174/', host: local, referrer: 'https://localhost.evil.example/' }, REFUSED],
    ['a local page is no hub for a real one', { referrer: 'http://localhost:5174/' }, REFUSED],
    ['nor by its number', { referrer: 'http://127.0.0.1/' }, REFUSED],
    ['the hub on the same host as the game', { hubUrl: `http://${local}/hub/`, host: local, referrer: `http://${local}/hub/` }, VERIFIED],
  ];
  for (const [name, at, start] of rows) {
    const page = load({ ...at, search: '?room=ABCD', hash: '#t=one&level=3' });
    assert.deepEqual(page.begin(), start, name);
    // A refused ticket is gone unread. The rest of the address is the player's own.
    assert.equal(page.address(), start === REFUSED ? '/nobu/?room=ABCD#level=3' : '/nobu/?room=ABCD#t=one&level=3', name);
  }
}

// --- §2.4, row by row. ---
{
  const left = ['?room=ABCD', '#level=3'] as const;
  const from = 'https://hub.test/';
  const rows: [string, Load, object, string][] = [
    ['cancelled', { hash: `#signin=cancelled&state=${STATE}`, tab: signingIn(...left) }, { kind: 'cancelled' }, '/nobu/?room=ABCD#level=3'],
    ['signed in', { hash: `#t=one&state=${STATE}`, tab: signingIn(...left), referrer: from }, { kind: 'signed_in' }, '/nobu/?room=ABCD#t=one&level=3'],
    ['signed in, and the browser hides the referrer', { hash: `#t=one&state=${STATE}`, tab: signingIn(...left) }, { kind: 'signed_in' }, '/nobu/?room=ABCD#t=one&level=3'],
    ['cancelled, with no record', { hash: `#signin=cancelled&state=${STATE}&level=1` }, { kind: 'none' }, '/nobu/#level=1'],
    ['cancelled, with another state', { hash: `#signin=cancelled&state=${'x'.repeat(43)}`, tab: signingIn(...left) }, { kind: 'none' }, '/nobu/'],
    ['cancelled, with no state', { hash: '#signin=cancelled', tab: signingIn(...left) }, { kind: 'none' }, '/nobu/'],
    ['a made-up state from the hub', { hash: `#t=one&state=${STATE}&level=1`, referrer: from }, VERIFIED, '/nobu/#t=one&level=1'],
    ['a made-up state from another site', { hash: `#t=one&state=${STATE}`, referrer: 'https://evil.example/' }, REFUSED, '/nobu/'],
    ['another state than the record', { hash: `#t=one&state=${'x'.repeat(43)}`, tab: signingIn(...left), referrer: from }, VERIFIED, '/nobu/#t=one'],
    ['an empty state', { hash: '#t=one&state=', tab: signingIn(...left), referrer: from }, VERIFIED, '/nobu/#t=one'],
    ['a ticket alone', { hash: '#t=one', referrer: from }, VERIFIED, '/nobu/#t=one'],
    ['nothing', { search: '?room=ABCD', hash: '#level-3' }, { kind: 'none' }, '/nobu/?room=ABCD#level-3'],
  ];
  for (const [name, at, start, address] of rows) {
    const page = load(at);
    assert.deepEqual(page.begin(), start, name);
    assert.equal(page.address(), address, name);
    assert.equal(page.env.session!.getItem(signInKey(GAME)) === null || !at.hash!.includes('state='), true, `${name}: the record is used up`);
  }

  // `resume` is about this game's session, not another one's.
  const tab = memoryKeyValue();
  tab.setItem('hub:sproto:session', '{}');
  assert.deepEqual(load({ tab }).begin(), { kind: 'none' });
  tab.setItem('hub:nobu:session', '{}');
  assert.deepEqual(load({ tab }).begin(), { kind: 'resume' });
}

// The record is good for one arrival, whether its state matches or not.
{
  const tab = signingIn('?room=ABCD', '');
  assert.equal(load({ tab, hash: `#t=one&state=${'x'.repeat(43)}` }).begin().kind, 'portal');
  assert.equal(load({ tab, hash: `#t=two&state=${STATE}` }).begin().kind, 'portal', 'the right state comes too late');
}

// After 15 minutes the player is still signed in. Only the old place is not put back.
{
  const hash = `#t=one&state=${STATE}`;
  const onTime = load({ tab: signingIn('?room=ABCD', '#level=3', 15 * MINUTE), hash });
  assert.deepEqual([onTime.begin(), onTime.address()], [{ kind: 'signed_in' }, '/nobu/?room=ABCD#t=one&level=3']);
  const late = load({ tab: signingIn('?room=ABCD', '#level=3', 15 * MINUTE + 1), hash });
  assert.deepEqual([late.begin(), late.address()], [{ kind: 'signed_in' }, '/nobu/#t=one']);
  const cancelled = load({ tab: signingIn('?room=ABCD', '', 16 * MINUTE), hash: `#signin=cancelled&state=${STATE}` });
  assert.deepEqual([cancelled.begin(), cancelled.address()], [{ kind: 'cancelled' }, '/nobu/']);
}

// The plaza's graphics hint comes with every way in, and replaces an older one.
{
  const signedIn = load({ tab: signingIn('?room=ABCD', '#g=high&level=3'), hash: `#t=one&state=${STATE}&g=low` });
  signedIn.begin();
  assert.equal(signedIn.address(), '/nobu/?room=ABCD#t=one&g=low&level=3');
  const cancelled = load({ tab: signingIn('', '#level=3'), hash: `#signin=cancelled&state=${STATE}&g=low` });
  cancelled.begin();
  assert.equal(cancelled.address(), '/nobu/#g=low&level=3');
}

// Keys the hub owns never come back from the player's old address: not even an old ticket.
{
  const page = load({ tab: signingIn('', '#t=old&from=hub&realm=x&reset=y&signin=nobu&level=3'), hash: `#t=one&state=${STATE}` });
  page.begin();
  assert.equal(page.address(), '/nobu/#t=one&level=3');
}

// A reload cannot turn an unverified visit into a verified one, or the other way round.
{
  const tab = memoryKeyValue();
  assert.deepEqual(load({ tab, hash: '#t=one' }).begin(), UNVERIFIED);
  assert.deepEqual(load({ tab, hash: '#t=one', referrer: 'https://hub.test/' }).begin(), UNVERIFIED);
  assert.deepEqual(load({ tab, hash: '#t=two', referrer: 'https://hub.test/' }).begin(), VERIFIED, 'another ticket is judged by itself');
  assert.deepEqual(load({ tab, hash: '#t=two' }).begin(), VERIFIED);
  const back = signingIn('', '');
  assert.deepEqual(load({ tab: back, hash: `#t=one&state=${STATE}` }).begin(), { kind: 'signed_in' });
  assert.deepEqual(load({ tab: back, hash: '#t=one' }).begin(), { kind: 'signed_in' });
}

// A second call gives the first answer. A new ticket without a page load is judged anew.
{
  const page = load({ tab: signingIn('?room=ABCD', ''), hash: `#t=one&state=${STATE}` });
  const first = page.begin();
  assert.deepEqual(first, { kind: 'signed_in' });
  assert.deepEqual(page.begin(), first);
  page.env.location!.hash = '';
  assert.deepEqual(page.begin(), first, 'also after init has taken the ticket');
  page.env.location!.hash = '#t=two';
  assert.deepEqual(page.begin(), UNVERIFIED);
}

// The player came from the hub, so the page's referrer is the hub for as long as it is open, also after a reload.
// A link pasted into its address is not from the hub.
{
  const referrer = 'https://hub.test/';
  const page = load({ hash: '#t=one', referrer });
  assert.deepEqual(page.begin(), VERIFIED);
  page.env.location!.hash = '#t=two';
  assert.deepEqual(page.begin(), UNVERIFIED, 'put into the open page');
  assert.deepEqual(page.begin('sproto'), UNVERIFIED, 'whichever game asks');
  const two = load({ hash: '#t=one', referrer });
  assert.deepEqual([two.begin(), two.begin('sproto')], [VERIFIED, VERIFIED]);
  const empty = load({ referrer });
  assert.deepEqual(empty.begin(), { kind: 'none' });
  empty.env.location!.hash = '#t=one';
  assert.deepEqual(empty.begin(), UNVERIFIED, 'the page came without a ticket');

  for (const type of ['reload', 'back_forward']) {
    const navigation = { type, name: 'https://play.hub.test/nobu/' };
    const tab = memoryKeyValue();
    assert.deepEqual(load({ tab, hash: '#t=one', referrer }).begin(), VERIFIED);
    assert.deepEqual(load({ tab, hash: '#t=one', referrer, navigation }).begin(), VERIFIED, `${type}: the first verdict`);
    assert.deepEqual(load({ tab, hash: '#t=two', referrer, navigation }).begin(), UNVERIFIED, type);
    assert.deepEqual(load({ tab, hash: '#t=two', referrer }).begin(), UNVERIFIED, 'and it stays so');
    assert.deepEqual(load({ tab, hash: '#t=three', referrer }).begin(), VERIFIED, 'through the hub again');
    assert.deepEqual(load({ hash: '#t=one', referrer: 'https://evil.example/', navigation }).begin(), REFUSED);
  }

  // The ticket was exchanged while the page was still loading.
  const navigation = { type: 'navigate', name: 'https://play.hub.test/nobu/#t=one' };
  assert.deepEqual(load({ hash: '#t=one', referrer, navigation }).begin(), VERIFIED);
  assert.deepEqual(load({ hash: '#t=two', referrer, navigation }).begin(), UNVERIFIED);
  assert.deepEqual(load({ hash: '#t=one', referrer, navigation: { ...navigation, name: 'https://play.hub.test/nobu/' } }).begin(), VERIFIED, 'a browser that keeps no fragment');

  // The browser says it itself. An old one that does not, and one that has nothing to say, count as a fresh page.
  const real = performance.getEntriesByType;
  const says = (answer: () => unknown[]) => Object.defineProperty(performance, 'getEntriesByType', { configurable: true, writable: true, value: answer });
  try {
    says(() => [{ type: 'reload', name: 'https://play.hub.test/nobu/' }]);
    assert.deepEqual(load({ hash: '#t=one', referrer }).begin(), UNVERIFIED);
    says(() => [{ type: 'reload', name: 'document' }]);
    assert.deepEqual(load({ hash: '#t=one', referrer }).begin(), UNVERIFIED, 'an entry without an address');
    says(() => [{ type: 'navigate', name: 'document' }]);
    assert.deepEqual(load({ hash: '#t=one', referrer }).begin(), VERIFIED);
    says(() => []);
    assert.deepEqual(load({ hash: '#t=one', referrer }).begin(), VERIFIED);
    says(() => { throw new TypeError('not a function'); });
    assert.deepEqual(load({ hash: '#t=one', referrer }).begin(), VERIFIED);
  } finally {
    says(real as () => unknown[]);
  }
}

// Arcade's front page sends the visit on, so its second page passes the first one's referrer.
{
  const referrer = 'https://play.hub.test/sproto-arcade/index.html';
  assert.deepEqual(load({ hash: '#t=one', referrer }).begin('sproto-arcade'), UNVERIFIED, 'its own referrer proves nothing');
  assert.deepEqual(load({ hash: '#t=one', referrer: 'https://hub.test/' }).begin('sproto-arcade'), VERIFIED);
}

// No page, a broken record, storage that refuses every call: it never throws.
{
  assert.deepEqual(beginHubVisit(GAME), { kind: 'none' });
  assert.deepEqual(load({ hash: '#t=one' }).begin('no-such-game' as GameId), { kind: 'none' });
  const tab = memoryKeyValue();
  for (const broken of ['{', 'null', '[]', '{"state":7}', `{"state":"${STATE}","search":1,"hash":null}`]) {
    tab.setItem(signInKey(GAME), broken);
    assert.equal(typeof load({ tab, hash: `#t=one&state=${STATE}` }).begin().kind, 'string', broken);
  }
  const fail = (): never => {
    throw new Error('blocked');
  };
  const blocked: KeyValue = { getItem: fail, setItem: fail, removeItem: fail };
  assert.deepEqual(load({ tab: blocked, hash: '#t=one', referrer: 'https://hub.test/' }).begin(), VERIFIED);
  assert.deepEqual(load({ tab: blocked }).begin(), { kind: 'none' });
}

// --- There and back, with the real SDK on the mock hub. ---

/** A page of the game, started as a game starts: the visit first, then the SDK. */
async function start(hub: ReturnType<typeof createMockHub>, page: ReturnType<typeof hub.page>) {
  const visit = beginHubVisit(GAME, page.visit);
  const sdk = createHubSdk(page.env);
  const init = await sdk.init(GAME);
  return { visit, sdk, init, page };
}

{
  const hub = createMockHub({ player: { name: 'kenji' } });
  const alone = await start(hub, hub.page(GAME, { search: '?room=ABCD', hash: '#level=3' }));
  assert.deepEqual([alone.visit, alone.sdk.getSession!()], [{ kind: 'none' }, null]);
  alone.sdk.signIn!(GAME);
  const url = alone.page.left()!;
  assert.match(url, /^https:\/\/hub\.test\/#signin=nobu&state=[A-Za-z0-9_-]{43}$/, 'the hub gets the game and the state, nothing else');

  const back = await start(hub, alone.page.reload(await hub.signIn(url)));
  assert.deepEqual(back.visit, { kind: 'signed_in' });
  assert.deepEqual([back.init.playerId, back.init.account?.name], ['player-1', 'kenji']);
  assert.equal(back.page.address(), '/nobu/?room=ABCD#level=3', 'the same place, and the ticket is gone');

  // The session is there again after a reload, and after a second sign-in that the player cancels.
  const again = await start(hub, back.page.reload());
  assert.deepEqual([again.visit, again.init.playerId], [{ kind: 'resume' }, 'player-1']);
  again.sdk.signIn!(GAME);
  const cancelled = await start(hub, again.page.reload(await hub.signIn(again.page.left()!, { cancel: true })));
  assert.deepEqual([cancelled.visit, cancelled.init.playerId], [{ kind: 'cancelled' }, 'player-1']);
  assert.equal(cancelled.page.address(), '/nobu/?room=ABCD#level=3');

  // Every sign-in has a state of its own.
  assert.notEqual(again.page.left(), url);
}

// The game can choose the place to come back to. Reserved keys are left out of it too.
{
  const hub = createMockHub();
  const alone = await start(hub, hub.page(GAME, { search: '?old=1', hash: '#old' }));
  alone.sdk.signIn!(GAME, { search: '?room=WXYZ', hash: '#t=stolen&round=2' });
  const back = await start(hub, alone.page.reload(await hub.signIn(alone.page.left()!)));
  assert.equal(back.page.address(), '/nobu/?room=WXYZ#round=2');
}

// Leaving for the sign-in sends the last save first. The session stays for a player who comes Back.
{
  const hub = createMockHub();
  const live = await start(hub, hub.page(GAME, { hash: await hub.enter(GAME) }));
  live.sdk.onBeforeExit!(() => void live.sdk.writeSave!({ level: 7 }, { keepalive: true }));
  live.sdk.signIn!(GAME);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(hub.player().save(GAME).data, { level: 7 });
  assert.equal(hub.calls('session.close').length, 0);
  assert.equal((await start(hub, live.page.reload(''))).init.playerId, 'player-1');
}

// The names in a fragment are read decoded, so they are removed decoded. The rest keeps its exact text.
{
  const rows: [hash: string, left: string][] = [
    ['#t=one', ''],
    ['#%74=one', ''],
    ['#?t=one', ''],
    ['#?%74=one', ''],
    ['#t', ''],
    ['#t=one&%74=two&t=three', ''],
    ['#level-3', '#level-3'],
    ['#?room=A%20B&t=one&%6Cevel=3+4&x', '#?room=A%20B&%6Cevel=3+4&x'],
    ['#T=1&tt=2&t%20=3&?t=4', '#T=1&tt=2&t%20=3&?t=4'],
    ['##t=1', '##t=1'],
    // The second part becomes the first, where its `?` no longer counts.
    ['#t=one&?t=two&?t=three&level=3', '#level=3'],
    ['#', ''],
    ['', ''],
  ];
  for (const [hash, left] of rows) {
    assert.equal(stripTicketParam(hash), left, hash);
    assert.equal(readTicketParam(left), null, `${hash}: no ticket is left`);
  }
  const page = load({ hash: '#%73tate=x&?t=one&%67=low', referrer: 'https://evil.example/' });
  assert.deepEqual([page.begin(), page.address()], [{ kind: 'none' }, '/nobu/#%67=low'], 'removing the state does not uncover a ticket');
}

// Someone else's ticket on another site is never redeemed, however it is written and whoever asks first.
for (const [name, write] of [
  ['#t=', (ticket: string) => `#t=${ticket}&level=3`],
  ['#%74=', (ticket: string) => `#%74=${ticket}&level=3`],
  ['#?t=', (ticket: string) => `#?t=${ticket}&level=3`],
  ['#state=&?t=', (ticket: string) => `#state=x&?t=${ticket}&level=3`],
] as const) {
  for (const visitFirst of [true, false]) {
    for (const again of [false, true]) {
      for (const how of ['init', 'redeemTicket'] as const) {
        const what = `${name}, ${how}${visitFirst ? ', the game asked first' : ''}${again ? ', set twice' : ''}`;
        const hub = createMockHub();
        const hash = write((await hub.enter(GAME, { player: 'mallory' })).slice('#t='.length));
        const page = hub.page(GAME, { hash, referrer: 'https://evil.example/' });
        const sdk = createHubSdk(page.env);
        if (visitFirst) beginHubVisit(GAME, page.visit);
        if (again) page.env.writeHash!(hash);
        if (how === 'init') assert.notEqual((await sdk.init(GAME)).playerId, 'mallory', what);
        else await assert.rejects(sdk.redeemTicket({ game: GAME }), (error) => error instanceof HubSdkError && error.code === 'ticket_invalid', what);
        assert.equal(sdk.getSession!(), null, what);
        assert.equal(hub.calls('authenticateCustom').length, 0, what);
        assert.equal(readTicketParam(page.env.readHash!()), null, what);
        if (!name.startsWith('#state')) assert.equal(page.address(), '/nobu/#level=3', what);
        // Nor by a second try on the same page.
        await sdk.init(GAME);
        assert.deepEqual([sdk.getSession!(), hub.calls('authenticateCustom').length], [null, 0], what);
      }
    }
  }
}

// Both ways in still work, through both calls: from the plaza, and back from a sign-in.
for (const how of ['init', 'redeemTicket'] as const) {
  const hub = createMockHub();
  const arrive = async (page: ReturnType<typeof hub.page>): Promise<string | undefined> => {
    const sdk = createHubSdk(page.env);
    if (how === 'init') await sdk.init(GAME);
    else assert.ok((await sdk.redeemTicket({ game: GAME })).token);
    return sdk.getSession!()?.playerId;
  };
  const portal = hub.page(GAME, { search: '?room=ABCD', hash: `${await hub.enter(GAME)}&level=3` });
  assert.deepEqual([await arrive(portal), portal.address()], ['player-1', '/nobu/?room=ABCD#level=3'], how);

  const alone = hub.page(GAME, { search: '?room=ABCD', hash: '#level=%33' });
  createHubSdk(alone.env).signIn!(GAME);
  const back = alone.reload(await hub.signIn(alone.left()!, { player: 'mika' }));
  assert.deepEqual([await arrive(back), back.address()], ['mika', '/nobu/?room=ABCD#level=%33'], how);
}

// Sproto Coop Battle takes the ticket out of the address itself and gives it to the SDK from memory, until the
// SDK's first write. A sign-in brings more to take out than the ticket, so the SDK writes twice.
for (const extra of ['', '&state=unknown', '&signin=cancelled']) {
  const hub = createMockHub();
  let kept = `${await hub.enter(GAME)}${extra}`;
  const { visit: _visit, ...env } = hub.page(GAME).env;
  const sdk = createHubSdk({ ...env, readHash: () => kept, writeHash: () => { kept = ''; } });
  await sdk.init(GAME);
  assert.equal(sdk.getSession!()?.playerId, 'player-1', extra);
}

// When the hub does not answer, `writeHash` gets the ticket back. A page that keeps it has it for the next `init`.
{
  const hub = createMockHub();
  let kept = await hub.enter(GAME);
  const { visit: _visit, ...env } = hub.page(GAME).env;
  const sdk = createHubSdk({ ...env, readHash: () => kept, writeHash: (hash) => { kept = new URLSearchParams(hash.replace(/^#/, '')).has('t') ? hash : ''; } });
  hub.fail('authenticateCustom', 'timeout');
  await assert.rejects(sdk.init(GAME));
  assert.equal(sdk.getSession!(), null);
  await sdk.init(GAME);
  assert.deepEqual([sdk.getSession!()?.playerId, kept], ['player-1', '']);
}

// A game with its own `readHash` asks twice on one page. The second ticket did not come from the hub.
{
  const hub = createMockHub();
  let kept = await hub.enter(GAME);
  const { visit: _visit, ...env } = hub.page(GAME).env;
  const browser = { document: { referrer: 'https://hub.test/' }, window: { location: { host: 'play.hub.test', pathname: '/nobu/', search: '' } } };
  for (const [name, value] of Object.entries(browser)) Object.defineProperty(globalThis, name, { configurable: true, value });
  try {
    const sdk = createHubSdk({ ...env, hubUrl: 'https://hub.test/', readHash: () => kept, writeHash: (hash) => { kept = hash; } });
    const mark = () => (JSON.parse(env.session!.getItem(`hub:${GAME}:visit`)!) as { verified: boolean }).verified;
    await sdk.init(GAME);
    assert.equal(mark(), true);
    hub.player('mallory');
    kept = await hub.enter(GAME, { player: 'mallory' });
    await sdk.init(GAME);
    assert.deepEqual([sdk.getSession!()?.playerId, mark()], ['mallory', false]);
    assert.equal(await sdk.importStatus!(), null, 'and nobody is asked to add their progress there');
  } finally {
    for (const name of Object.keys(browser)) Reflect.deleteProperty(globalThis, name);
  }
}

// However a game hands the ticket over, one from another site opens no session. The second kind forgets it when it has been read.
for (const once of [false, true]) for (const [referrer, player] of [['https://hub.test/', 'player-1'], ['https://evil.example/', undefined]] as const) {
  const hub = createMockHub();
  let kept = await hub.enter(GAME);
  const { visit: _visit, ...env } = hub.page(GAME).env;
  const browser = { document: { referrer }, window: { location: { host: 'play.hub.test', pathname: '/nobu/', search: '' } } };
  for (const [name, value] of Object.entries(browser)) Object.defineProperty(globalThis, name, { configurable: true, value });
  try {
    const sdk = createHubSdk({
      ...env,
      hubUrl: 'https://hub.test/',
      readHash: () => { const hash = kept; if (once) kept = ''; return hash; },
      writeHash: () => { kept = ''; },
    });
    await sdk.init(GAME);
    assert.equal(sdk.getSession!()?.playerId, player, `${referrer}, ${once ? 'read once' : 'until the first write'}`);
  } finally {
    for (const name of Object.keys(browser)) Reflect.deleteProperty(globalThis, name);
  }
}

// The player's own session goes on, in another tab and in the tab the link opened in.
{
  const hub = createMockHub();
  const mine = await start(hub, hub.page(GAME, { hash: await hub.enter(GAME) }));
  const theirs = await hub.enter(GAME, { player: 'mallory' });
  const page = hub.page(GAME, { hash: theirs, referrer: 'https://evil.example/' });
  const lured = await start(hub, page);
  assert.deepEqual([lured.visit, lured.sdk.getSession!()], [REFUSED, null]);
  assert.equal(hub.calls('authenticateCustom').length, 1, 'only the first page used a ticket');
  assert.equal((await start(hub, mine.page.reload())).init.playerId, 'player-1');
  const same = mine.page.reload(theirs);
  const sdk = createHubSdk({ ...same.env, visit: { ...same.visit, referrer: 'https://evil.example/' } });
  assert.deepEqual([(await sdk.init(GAME)).playerId, same.address()], ['player-1', '/nobu/']);
}

// A page that gives its first address as `visit`: a ticket that arrives later is judged by where the page came from.
for (const referrer of ['https://evil.example/', '']) {
  const hub = createMockHub();
  const page = hub.page(GAME);
  const sdk = createHubSdk({ ...page.env, visit: { ...page.visit, referrer, location: { ...page.visit.location! } } });
  await sdk.init(GAME);
  assert.equal(sdk.getSession!(), null);
  page.env.writeHash!(await hub.enter(GAME));
  await sdk.init(GAME);
  assert.equal(sdk.getSession!() === null, referrer !== '', `from "${referrer}"`);
  assert.equal(page.env.readHash!(), '', 'the ticket is out of the address');
}
// The page came from the hub, and the ticket did not come with it: whoever put it there, it is not verified.
{
  const hub = createMockHub();
  const page = hub.page(GAME);
  const shown: string[] = [];
  // A `URL`, as `window.location`, has no fields of its own that a spread would copy.
  const location = new URL('https://play.hub.test/nobu/?room=A');
  const sdk = createHubSdk({ ...page.env, hubUrl: '/hub/', visit: { ...page.visit, location, referrer: 'https://hub.test/', navigation: undefined, replaceUrl: (url) => shown.push(url) } });
  await sdk.init(GAME);
  page.env.writeHash!(`${await hub.enter(GAME)}&signin=cancelled`);
  await sdk.init(GAME);
  assert.ok(sdk.getSession!());
  assert.deepEqual(JSON.parse(page.env.session!.getItem(`hub:${GAME}:visit`)!).verified, false);
  assert.equal(await sdk.importStatus!(), null);
  assert.ok(shown.every((url) => url.startsWith('/nobu/?room=A#t=')) && shown.length === 1, String(shown));
}

/** A browser page for the parts of the SDK that use `window` by themselves. */
async function onPage<T>(address: string, referrer: string, fixed: boolean | 'all', test: (page: { address(): string }) => Promise<T>): Promise<T> {
  const scope = globalThis as unknown as { window?: unknown; document?: unknown };
  const at = { ...new URL(address, 'https://play.hub.test'), state: { game: 'own' } as unknown };
  const go = (url: string): void => {
    const next = new URL(url, `https://play.hub.test${at.pathname}${at.search}${at.hash}`);
    Object.assign(at, { host: next.host, pathname: next.pathname, search: next.search, hash: next.hash });
  };
  go(address);
  const store = memoryKeyValue();
  scope.window = {
    location: at, localStorage: store, sessionStorage: store,
    history: {
      get state() { return at.state; },
      replaceState(state: unknown, _title: string, url: string) {
        if (fixed === 'all' || (fixed && !url.startsWith('#'))) throw new Error('SecurityError');
        at.state = state;
        go(url);
      },
    },
  };
  scope.document = { referrer };
  try {
    const result = await test({ address: () => `${at.pathname}${at.search}${at.hash}` });
    assert.deepEqual(at.state, { game: 'own' }, "the game's own history state stays");
    return result;
  } finally {
    delete scope.window;
    delete scope.document;
  }
}

// A game that reads and writes only the fragment itself. After a sign-in, `init` puts its query back too. Where the
// browser lets nobody change the query, the player is still signed in.
for (const fixed of [false, true]) {
  const hub = createMockHub();
  const device = hub.page(GAME, { search: '?room=ABCD', hash: '#level=3' });
  createHubSdk(device.env).signIn!(GAME);
  const back = await hub.signIn(device.left()!, { player: 'mika' });
  await onPage(`/nobu/${back}`, 'https://hub.test/', fixed, async (page) => {
    const { visit: _visit, ...env } = device.env;
    const sdk = createHubSdk({
      ...env,
      readHash: () => window.location.hash,
      writeHash: (hash) => window.history.replaceState(window.history.state, '', hash || '#'),
    });
    await sdk.init(GAME);
    assert.equal(sdk.getSession!()?.playerId, 'mika');
    assert.equal(page.address(), fixed ? '/nobu/#level=3' : '/nobu/?room=ABCD#level=3');
  });
}

// The browser refuses every change of the address: a sandboxed page, or Safari after a hundred in half a minute. The
// visit and the ticket count all the same, and a ticket from another site stays unused although it is still there.
for (const more of ['', '&signin=cancelled', '&state=unknown']) for (const own of [false, true]) {
  for (const [referrer, player] of [['https://hub.test/', 'player-1'], ['https://evil.example/', undefined]] as const) {
    const what = `${referrer}${more}${own ? ', own writeHash' : ''}`;
    const hub = createMockHub();
    const { visit: _visit, readHash: _read, writeHash: _write, ...env } = hub.page(GAME).env;
    await onPage(`/nobu/${await hub.enter(GAME)}${more}`, referrer, 'all', async () => {
      const kind = player ? 'portal' : 'refused';
      assert.equal(beginHubVisit(GAME, { hubUrl: 'https://hub.test/', session: env.session }).kind, kind, what);
      const sdk = createHubSdk({ ...env, ...(own && { writeHash: (hash: string) => window.history.replaceState(null, '', hash || '#') }) });
      for (let i = 0; i < 2; i += 1) {
        await sdk.init(GAME);
        assert.equal(sdk.getSession!()?.playerId, player, `${what}, ${i}`);
      }
    });
  }
}

// A page gives its first address as `visit` and leaves reading the address to the SDK, or the other way round. A ticket
// that arrives later is judged all the same: the page came from another site.
for (const own of ['visit.location', 'visit.location and replaceUrl', 'readHash'] as const) {
  const hub = createMockHub();
  const theirs = await hub.enter(GAME, { player: 'mallory' });
  const { visit: _visit, readHash: _read, writeHash: _write, ...env } = hub.page(GAME).env;
  await onPage('/nobu/#level=3', 'https://evil.example/', false, async (page) => {
    let kept = '';
    const sdk = createHubSdk({
      ...env,
      hubUrl: 'https://hub.test/',
      ...(own === 'readHash'
        ? { visit: { referrer: 'https://evil.example/' }, readHash: () => kept, writeHash: (hash: string) => { kept = hash; } }
        : {
            visit: {
              location: { host: 'play.hub.test', pathname: '/nobu/', search: '', hash: '#level=3' },
              ...(own !== 'visit.location' && { replaceUrl: (url: string) => window.history.replaceState(window.history.state, '', url) }),
            },
            writeHash: (hash: string) => window.history.replaceState(window.history.state, '', hash || '#'),
          }),
    });
    await sdk.init(GAME);
    // The game has shown another place since.
    window.history.replaceState(window.history.state, '', '/nobu/endless?room=B#level=4');
    if (own === 'readHash') kept = theirs;
    else window.location.hash = `${theirs}&level=4`;
    await sdk.init(GAME);
    assert.equal(sdk.getSession!(), null, own);
    assert.deepEqual([hub.calls('authenticateCustom').length, readTicketParam(kept), page.address()], [0, null, '/nobu/endless?room=B#level=4'], own);
  });
}

// A page that takes the ticket out of its address before the SDK has loaded, as Sproto Coop Battle does. It gives the
// SDK the address as it arrived in `visit`, and the ticket through `readHash`. The ticket is never in the address again.
for (const way of ['portal', 'signed_in'] as const) {
  const hub = createMockHub();
  const device = hub.page(GAME, { search: '?room=ABCD', hash: '#level=3' });
  if (way === 'signed_in') createHubSdk(device.env).signIn!(GAME);
  const arrived: string = way === 'signed_in' ? await hub.signIn(device.left()!) : await hub.enter(GAME);
  let kept = arrived;
  const shown: string[] = [];
  const visit = {
    ...device.visit,
    referrer: 'https://hub.test/',
    location: { host: 'play.hub.test', pathname: '/nobu/', search: '', hash: arrived },
    replaceUrl(url: string) {
      const at = new URL(url, 'https://play.hub.test');
      kept = at.hash;
      shown.push(`${at.pathname}${at.search}${at.hash.replace(/([#&])t=[^&]*&?/, '$1').replace(/^#$/, '')}`);
    },
  };
  assert.equal(beginHubVisit(GAME, visit).kind, way);
  const sdk = createHubSdk({ ...device.env, visit, readHash: () => kept, writeHash: (hash) => { kept = hash; } });
  assert.ok((await sdk.init(GAME)).playerId);
  assert.ok(sdk.getSession!(), way);
  assert.equal(readTicketParam(kept), null, way);
  assert.deepEqual(shown, way === 'signed_in' ? ['/nobu/?room=ABCD#level=3'] : [], way);
}

// sessionStorage is blocked: the state could not be checked, so the player enters through the plaza.
{
  const hub = createMockHub();
  const page = hub.page(GAME);
  const full: KeyValue = {
    getItem: () => null,
    setItem: () => {
      throw new Error('blocked');
    },
    removeItem: () => undefined,
  };
  const sdk = createHubSdk({ ...page.env, session: full, visit: { ...page.visit, session: full } });
  sdk.signIn!(GAME);
  assert.equal(page.left(), 'https://hub.test/#from=nobu');
}

console.log('hub-sdk visit tests ok');
