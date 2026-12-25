// A small game that uses every part of the hub, written the way the nine games would: only published
// sub-paths of the SDK, and nothing about the mock. It stands in for Sproto Arcade, which has Tickets,
// a goal with an item, and two-player rooms. `game.test.ts` plays it without a server.
//
// The order at the start matters: beginHubVisit, hold, init, attach (or release), then the rest.
import {
  SESSION_ENDED_TEXT,
  beginHubVisit,
  createHubSdk,
  type HubSdk,
  type HubSdkEnv,
  type HubVisitEnv,
  type HubVisitStart,
  type InitResult,
} from '@metaverse/hub-sdk/core';
import { reportGoal, type Look } from '@metaverse/hub-sdk/inventory';
import { createProgressStore, type ImportOffer, type ProgressModel, type ProgressStore } from '@metaverse/hub-sdk/progress';
import { runPartyArrival, socialFromSdk, type HubSocial, type PartyArrivalResult } from '@metaverse/hub-sdk/social';

const GAME = 'sproto-arcade';
const LEVELS = 5;
const TICKETS_PER_CLEAR = 20;
/** What the page's HELLO says, as a string. The hub lets a page into a party's room only with the server's version. */
const PROTOCOL = '1';

/** What a player keeps between visits. */
export interface Story {
  cleared: number[];
}

const levelsOf = (raw: unknown): number[] => {
  const list = (raw as { cleared?: unknown } | null)?.cleared;
  const known = Array.isArray(list) ? list.filter((n): n is number => Number.isInteger(n) && n >= 1 && n <= LEVELS) : [];
  return [...new Set(known)].sort((a, b) => a - b);
};

const story: ProgressModel<Story> = {
  empty: () => ({ cleared: [] }),
  normalize: (raw) => ({ cleared: levelsOf(raw) }),
  merge: (a, b) => ({ cleared: levelsOf({ cleared: [...a.cleared, ...b.cleared] }) }),
};

const missing = (device: Story, account: Story): number[] => device.cleared.filter((n) => !account.cleared.includes(n));

/** The page the game runs on. In a browser every part has a default; a test passes its own. */
export interface GamePage {
  env?: HubSdkEnv;
  visit?: HubVisitEnv;
  /** Joins a room by its match id and shows the lobby. */
  joinRoom?(matchId: string, playerId: string): Promise<void>;
}

export interface Game {
  readonly start: HubVisitStart;
  readonly sdk: HubSdk;
  readonly social: HubSocial | null;
  readonly progress: ProgressStore<Story>;
  /** The signed-in account's name, or null: show "Sign in". */
  readonly account: string | null;
  /** "Add 3 levels from this device to Ann's account?" Null: nothing to ask. */
  readonly question: ImportOffer | null;
  readonly worn: Look;
  readonly party: PartyArrivalResult;
  /** The line to show once the hub session has ended, or null. */
  readonly notice: string | null;
  /** Items the hub gave at the start, for a campaign finished on an earlier visit. */
  readonly granted: string[];
  /** Clears a level and pays its Tickets once. Answers with the items the hub gave: the last level finishes the campaign. */
  clearLevel(level: number): Promise<string[]>;
  signIn(): void;
  leave(): void;
}

export async function startGame(page: GamePage = {}): Promise<Game> {
  const start = beginHubVisit(GAME, page.visit);
  const sdk = createHubSdk(page.env);
  const progress = createProgressStore<Story>({
    key: 'sample-game:story',
    model: story,
    ...(page.env?.local ? { storage: page.env.local } : {}),
    import: {
      from: (device, account) => (missing(device, account).length ? story.merge(account, device) : null),
      summary: (device, account) => [`${missing(device, account).length} levels`],
    },
  });

  let notice: string | null = null;
  sdk.onSessionState?.((state) => {
    // No `release()` here: the progress stays the account's, and goes up after the next sign-in.
    if (state.status === 'ended') notice = SESSION_ENDED_TEXT[state.savesContinue ? 'saved' : state.atLoad ? 'loaded' : 'device'];
  });

  if (start.kind === 'portal' || start.kind === 'signed_in' || start.kind === 'resume') progress.hold();
  let me: InitResult | null = null;
  try {
    const result = await sdk.init(GAME);
    if (sdk.getSession?.()) me = result;
  } catch {
    // The hub did not answer: play on this device. A reload tries again.
  }
  if (me) await progress.attach(sdk, me.playerId);
  else progress.release();

  const question = me ? ((await progress.importOffer?.()) ?? null) : null;
  const social = me ? socialFromSdk(sdk) : null;
  social?.start();
  const party: PartyArrivalResult =
    social && me && page.joinRoom
      ? await runPartyArrival(social, { versions: { v: PROTOCOL }, join: ({ matchId }) => page.joinRoom!(matchId, me.playerId) })
      : { result: 'none' };

  /** One key per clear: sent again after a lost answer, it must not pay twice. */
  const visitId = crypto.randomUUID();

  async function campaignGoal(): Promise<string[]> {
    return me && progress.get().cleared.length === LEVELS ? reportGoal(sdk, me, 'arcade.campaign_complete') : [];
  }
  // A player who finished long ago gets the item now. It does nothing when they own it already.
  const granted = await campaignGoal();

  return {
    start,
    sdk,
    social,
    progress,
    account: me?.account?.name ?? null,
    question,
    worn: me?.worn ?? {},
    party,
    granted,
    get notice() {
      return notice;
    },

    async clearLevel(level) {
      const first = !progress.get().cleared.includes(level);
      progress.update((now) => ({ cleared: [...now.cleared, level] }));
      if (!first || !me) return [];
      try {
        await sdk.earnTickets(TICKETS_PER_CLEAR, 'arcade_clear', `clear:${visitId}:${level}`);
      } catch {
        // The SDK keeps what the hub has not answered and sends it again. The game goes on.
      }
      return campaignGoal();
    },

    signIn: () => sdk.signIn?.(GAME),

    leave() {
      social?.stop();
      sdk.exit('menu');
    },
  };
}
