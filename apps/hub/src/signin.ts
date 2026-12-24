import { type GameId, type PortalEnterResult, type ProfileResult } from '@metaverse/hub-sdk';
import { AUTH_TIMEOUT_MS, AuthError, RETRY_LATER, SESSION_ENDED, claimUnderWay, continueAs, forgetAccount, hubClient, loginRefused, rememberedUsername, resume, saidMature, storeMatureYes, unopenedAccount, type SignedIn } from './auth';
import { graphicsTier } from './core/graphics';
import { SERVER_SILENT_TEXT, launchErrorText, withTimeout } from './core/launch-errors';
import { MATURE_QUESTION } from './game-list';
import { gameUrlEnv } from './game-url-env.gen';
import { gameUrl, playDomain } from './games';
import type { Gate, GateButton, Mode } from './login';
import { LIVE_GAMES } from './registry.gen';
import { signInReturnUrl, type SignInRequest } from './travel';

/**
 * Signing in for a game that was opened on its own (docs/contracts/sign-in-import.md §2). The game
 * sends its id and a random state, never an address: the way back is the hub's own page for that id.
 * The player always taps before a ticket is made, because the browser may be shared and a ticket
 * closes their game in another tab.
 */

const NOTE = "Creating an account keeps a guest's Relics and Verse. Logging in to another account does not.";
const GUEST_NOTE = {
  signup: { long: NOTE, short: "This keeps a guest's Relics and Verse." },
  login: { long: NOTE, short: "This does not keep a guest's Relics." },
};

/** The game's own page, or null: the same answer the plaza's portals get (`pageFor` in core/shell.ts). */
export function gamePage(id: GameId): string | null {
  return gameUrl(id, { dev: import.meta.env.DEV, playDomain: playDomain(), overrides: gameUrlEnv() });
}

const GUARD_KEY = 'hub:signin:guard';

/** This tab still has the entry that `watchBack` put under the card. */
function guard(set?: boolean): boolean {
  try {
    if (set === true) sessionStorage.setItem(GUARD_KEY, '1');
    if (set === false) sessionStorage.removeItem(GUARD_KEY);
    return sessionStorage.getItem(GUARD_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * The browser's Back returns to the game as the button does. The card gets a second history entry, so
 * Back stays in this page and can be answered. A browser may skip that entry until the player has
 * touched the page; Back then lands on the game's own old address, also without a ticket.
 *
 * Returns the way out. It steps back first, so that neither entry stays behind the game.
 */
function watchBack(onBack: () => void): (url: string) => void {
  let out: string | null = null;
  let below = false;
  const go = (url: string): void => {
    guard(false);
    window.location.replace(url);
  };
  // A reload keeps both entries. Forward, after the game has replaced the lower one, does not.
  if (window.history.state?.hubSignIn !== 'top' || !guard()) {
    window.history.replaceState({ hubSignIn: 'below' }, '');
    window.history.pushState({ hubSignIn: 'top' }, '');
    guard(true);
  }
  window.addEventListener('popstate', (event) => {
    if ((event.state as { hubSignIn?: string } | null)?.hubSignIn !== 'below') return;
    below = true;
    if (out) go(out);
    else onBack();
  });
  return (url) => {
    if (below) return go(url);
    out = url;
    window.history.back();
    window.setTimeout(() => {
      if (!below) go(url);
    }, 1_000);
  };
}

export function startSignIn(gate: Gate, { game, state }: SignInRequest, page: string): void {
  const info = LIVE_GAMES.find((live) => live.id === game);
  const label = info?.shortName ?? game;
  /** The account that said yes to the 18+ question on this page. */
  let matureYes = '';
  /** Going back to the game. What still arrives after that changes nothing. */
  let left = false;
  /** This browser keeps no log-in (private mode), so there is nothing to look up at a tap. */
  let unkept = false;
  /** The way out of the card about the new account, while it is open. */
  let leave: (() => void) | null = null;
  const goTo = watchBack(() => (leave ? leave() : returnToGame(null)));

  function returnToGame(ticket: string | null): void {
    if (left) return;
    left = true;
    const title = ticket === null ? `Back to ${label}…` : `Opening ${label}…`;
    const go = (): void => {
      leave = null;
      gate.card({ ribbon: 'Sign in', title, buttons: [] });
      goTo(signInReturnUrl(page, state, ticket, graphicsTier().id));
    };
    /** Said once, when the log-in after a sign-up has failed: the next visit starts with a new, empty guest. */
    const tellThenGo = (): void => {
      const username = unopenedAccount();
      if (!username) return go();
      leave = go;
      gate.card({
        ribbon: 'Sign in',
        title: 'Your account was created',
        text: `You are not logged in yet. Next time, log in as ${username} with the password you signed up with.`,
        buttons: [{ label: back.label, main: true, run: go }],
      });
      // The log-in may still come. Once this browser has it, there is nothing to tell.
      void claim?.then(() => {
        if (leave && rememberedUsername() === username) go();
      });
    };
    // A sign-up that the hub may have in hand is finished first. Without its login this browser would come back as a new, empty guest.
    const claim = claimUnderWay();
    if (!claim) return tellThenGo();
    gate.card({ ribbon: 'Sign in', title, text: 'Saving your account first.', buttons: [] });
    void withTimeout(claim, AUTH_TIMEOUT_MS).then(tellThenGo, tellThenGo);
  }

  const back: GateButton = { label: `Back to ${label}`, run: () => returnToGame(null) };

  function wait(title: string): void {
    gate.card({ ribbon: 'Sign in', title, buttons: [back] });
  }

  function failed(message: string, again: () => void): void {
    gate.card({ ribbon: 'Sign in', title: `Sign in to ${label}`, error: message, buttons: [{ label: 'Try again', main: true, run: again }, back] });
  }

  function askLogin(mode: Mode, options: { username?: string; notice?: string; leave?: GateButton } = {}): void {
    gate.form({
      mode,
      title: 'Sign in',
      lede: `Sign in to ${label}.`,
      note: GUEST_NOTE,
      leave: back,
      ...options,
      done: (account) => {
        unkept = !rememberedUsername();
        void enter(account);
      },
    });
  }

  const askExpired = (username: string): void => askLogin('login', { username, notice: SESSION_ENDED });

  function askPlayer(account: SignedIn): void {
    gate.card({
      ribbon: 'Sign in',
      title: `Sign in to ${label}`,
      buttons: [
        { label: `Continue to ${label} as`, name: account.username, main: true, run: () => void goOn(account) },
        { label: 'Use another account', run: () => askLogin('login') },
        back,
      ],
    });
  }

  function askMature(account: SignedIn): void {
    gate.card({
      ribbon: '18+',
      title: MATURE_QUESTION,
      text: `${info?.name ?? label} is adult satire (18+).`,
      buttons: [
        {
          label: 'Enter',
          main: true,
          run: () => {
            matureYes = account.userId;
            void goOn(account);
          },
        },
        { label: 'Go back', run: () => returnToGame(null) },
      ],
    });
  }

  /** Who is playing here? Runs again after "Try again". */
  async function begin(): Promise<void> {
    const username = rememberedUsername();
    if (!username) {
      askLogin('signup', { leave: { ...back, label: `Back to ${label} without signing in` } });
      return;
    }
    wait('One moment…');
    try {
      const account = await resume();
      if (left) return;
      if (account) askPlayer(account);
      else askExpired(username);
    } catch (error) {
      if (left) return;
      failed(error instanceof AuthError && error.message === RETRY_LATER ? RETRY_LATER : SERVER_SILENT_TEXT, () => void begin());
    }
  }

  /**
   * The player has tapped on a card that may be old: another tab may have renewed the login since, signed
   * out, or switched the account.
   */
  async function goOn(account: SignedIn): Promise<void> {
    if (unkept) return enter(account);
    wait(`Opening ${label}…`);
    try {
      const now = await resume();
      if (left) return;
      if (!now) askExpired(account.username);
      else if (now.userId === account.userId) await enter(now);
      else askPlayer(now);
    } catch {
      if (left) return;
      failed(SERVER_SILENT_TEXT, () => void goOn(account));
    }
  }

  /** The 18+ question if it is open, then the ticket. */
  async function enter(account: SignedIn, renewed = false): Promise<void> {
    if (left) return;
    wait(`Opening ${label}…`);
    const { token } = account;
    const saidYes = matureYes === account.userId;
    try {
      const client = hubClient();
      if (info?.mature && !saidYes) {
        const profile = await client.rpc<ProfileResult>('profile.get', {}, { token });
        if (left) return;
        if (!saidMature(profile)) return askMature(account);
      }
      if (saidYes) await storeMatureYes(client, token);
      if (left) return;
      const { ticket } = await client.rpc<PortalEnterResult>('portal.enter', { game, ranked: false }, { token });
      if (left) return;
      continueAs(account);
      returnToGame(ticket);
    } catch (error) {
      if (left) return;
      if (loginRefused(error)) return renew(account, renewed);
      if ((error as { code?: unknown }).code === 'mature_required' && !saidYes) return askMature(account);
      failed(launchErrorText(error, label), () => void goOn(account));
    }
  }

  /** The hub refused the login, for example after a password reset on another device. */
  async function renew(account: SignedIn, renewed: boolean): Promise<void> {
    try {
      const fresh = renewed ? null : await resume(undefined, account.token);
      if (left) return;
      if (fresh?.userId === account.userId) return await enter(fresh, true);
      if (fresh) return askPlayer(fresh);
      if (renewed) forgetAccount(account.userId);
      askExpired(account.username);
    } catch {
      if (left) return;
      failed(SERVER_SILENT_TEXT, () => void goOn(account));
    }
  }

  void begin();
}
