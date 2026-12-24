// The part of core/shell.ts that opens a session and enters a portal, on the login page of login-page.ts.
// The shell itself needs WebGL, so its own functions are cut out of the file and run with an empty world.
import { readFileSync } from 'node:fs';
import type { PartyLaunch } from '../../src/social/types';
import type { HubBackend } from './hub-backend';
import { Store, Tab, pageScript } from './login-page';

const shell = readFileSync(new URL('../../src/core/shell.ts', import.meta.url), 'utf8');

/** A function of the shell as it stands there. `indent`: 0 for the file's own, 2 for one of `startRealm`. */
function cut(name: string, indent: 0 | 2): string {
  const pad = ' '.repeat(indent);
  const found = new RegExp(`\\n${pad}(?:async )?function ${name}\\([\\s\\S]*?\\n${pad}\\}\\n`).exec(shell)?.[0];
  if (!found) throw new Error(`core/shell.ts has no ${name}()`);
  return found;
}

/** Every name the shell imports from its own folders, the same ones here. */
const OWN = /import (?:type )?\{[^}]*\} from '(?:\.\.\/(?:auth|login|travel|game-list|guide\/trip|social\/types|social\/renewed)|\.\/(?:launch-errors|graphics))';/g;
const imports = (shell.match(OWN) ?? []).map((line) => line.replace("'../", "'./").replace(/'\.\/(launch-errors|graphics)'/, "'./core/$1'"));

const script = await pageScript(`
import { HubSdkError, createNakamaClient, getOrCreateDeviceId } from '@metaverse/hub-sdk';
${imports.join('\n')}
const nothing = () => undefined;
// A failed launch is logged with its stack, which here is the whole page as a data: address.
const console = { error: nothing };
const hubAudio = { travelStart: nothing, travelFailed: nothing }, chat = { open: false }, plaza = null, content = {};
const releasePointer = nothing, showRelics = nothing, showVerse = nothing, showOwnedPets = nothing, adoptServerPet = nothing;
const showTripCard = nothing, bindAccount = nothing, launch = nothing, shownRelics = [], shownVerse = 0;
const wipe = document.createElement('div'), hint = document.createElement('div');
const ENTER_FADE_MS = 0, REFRESH_MARGIN_MS = 300_000;
let traveling = false, matureOk = false, portalError = '', portalErrorAt = 0;
let sessionPromise = null, renewal = null, leaving = false, earlySession = prefetchSession();
earlySession.catch(nothing);
// The screens for friends and parties, which get the player and their way to the hub.
let screens = null, partyKnown = null, accountButton = null;
const social = { open: async (session) => { screens = session; } };
${['prefetchSession'].map((name) => cut(name, 0)).join('')}
${['writeStored', 'travel', 'boot', 'openSession', 'tokenExpiry', 'plazaToken', 'loadAgain', 'renewToken', 'openSocial'].map((name) => cut(name, 2)).join('')}
globalThis.openPlaza = {
  /** The world is up: the shell opens its session. */
  ready: () => boot().then(nothing, nothing),
  enter: () => travel({ id: 'nobu', label: 'NOBU', color: '#000' }, 'https://play.hub.test/nobu/'),
  enterWithParty: (trip) => travel({ id: 'nobu', label: 'NOBU', color: '#000' }, 'https://play.hub.test/nobu/', false, trip),
  /** Everything else in the plaza that asks the hub, for example the wallet. */
  token: async () => plazaToken(await boot()),
  /** A call of the friends and party screens. */
  social: (id, body) => screens.rpc(id, body),
  signOut: (userId) => signOut(false, userId),
  get hint() { return hint.textContent; },
  get busy() { return traveling || /\\bon\\b/.test(wipe.className); },
};
`);

interface OpenPlaza {
  ready(): Promise<void>;
  enter(): Promise<void>;
  /** The same on a seat of the party's trip. Resolves with the refusal, or with nothing when the page leaves. */
  enterWithParty(trip: PartyLaunch): Promise<unknown>;
  token(): Promise<string>;
  social(id: string, body: object): Promise<unknown>;
  /** What "Sign out" does to this browser. */
  signOut(userId: string): void;
  /** The line at the bottom of the plaza. */
  readonly hint: string;
  /** "Entering NOBU…" covers the plaza. */
  readonly busy: boolean;
}

/** A tab with a plaza that can enter NOBU. */
export class PlazaTab extends Tab {
  constructor(backend?: HubBackend) {
    super(backend, script);
  }
  get plaza(): OpenPlaza {
    return (globalThis as unknown as { openPlaza: OpenPlaza }).openPlaza;
  }
  /** Loads of this page, by the player or by itself. */
  get pages(): number {
    return this.plazaDownloads;
  }
  /** The player presses "Sign out" in another tab of this browser. That tab has its own session storage. */
  signOutInAnotherTab(userId: string): void {
    const other = (sessionStorage: unknown) => Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, writable: true, value: sessionStorage });
    other(new Store());
    this.plaza.signOut(userId);
    other(this.session);
  }
  /** Into the portal, up to the moment the hub has the request that `hold` keeps. The page's time limits run on, so nothing waits here. */
  async enterUntilHeld(): Promise<{ done: Promise<void> }> {
    const entering = this.plaza.enter();
    while (!this.backend.holding) await new Promise((next) => { setImmediate(next); });
    return { done: entering };
  }
  /** The player walks into the portal, and whatever that starts comes to rest. */
  async enter(): Promise<void> {
    await this.plaza.enter();
    await this.settle();
  }
}
