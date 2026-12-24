// The 0.17.0 members of the live SDK. Everything here hangs on one answer: `profile.get` says what the
// hub can do, who is signed in, what is worn and whether the session is still open.
import type { ResolvedEnv } from './env';
import { HubSdkError } from './errors';
import { readFeatures } from './features';
import { createInventoryClient, noSessionEquip, noSessionInventory, readLook, type Look } from './inventory';
import type { HubSessionState, SessionEndReason } from './sessionState';
import type { HubAccountView, HubSdk, InitResult } from './types';

/** What this layer needs from the live SDK. */
export interface LiveLink {
  resolved: ResolvedEnv;
  /** Is there a hub session? */
  active(): boolean;
  /** Did the login of this visit end? The page then has a player, but no session to ask with. */
  lost(): boolean;
  /** The id of that session. It stays the same when the login is renewed. */
  sid(): string | null;
  /** Is this visit's origin proven (see `beginHubVisit`)? Import is not offered otherwise. */
  verified(): boolean;
  /** One RPC on the active session, with the token refresh. */
  call<T>(id: string, body: object): Promise<T>;
  /** The hub said this login is over: drop the session, so nothing more is saved to it. The game hears of it after that. */
  signedOut(): void;
}

type LiveMembers = Required<
  Pick<HubSdk, 'supports' | 'rpc' | 'sessionState' | 'onSessionState' | 'setMatureOk' | 'importStatus' | 'recordImport' | 'getInventory' | 'equipItem'>
>;

export interface LiveFeatures {
  readonly members: LiveMembers;
  /** A new `init` starts: forget what the last one learned. Call the answer when that `init` is through, in every case. */
  begin(): () => void;
  /** Another session begins, perhaps another player's, with or without a new `init`: nothing that is known about the one before counts, and its inventory calls end with `no_session`. */
  forget(): void;
  /** Takes one `profile.get` answer. */
  read(profile: object): void;
  /** Adds the 0.17.0 fields to `init`'s answer. Nothing from an older server. */
  decorate(result: InitResult): InitResult;
  /** `init` has a session, whether or not its profile could be read. */
  opened(): void;
  /** The session is over for `reason`. */
  end(reason: SessionEndReason, savesContinue: boolean): void;
  /** The session may be over: asks a hub that can say. No answer changes nothing. */
  look(): void;
  /** The hub refused an economy call because the session is over. Finds out why, where the hub can say. */
  closed(): Promise<void>;
  /**
   * The same for a waiting row that `init` sent. False when this hub cannot say why (older than 0.17.0,
   * or not reached yet): then nothing has changed, and the caller decides.
   */
  explain(): Promise<boolean>;
  /** Did the hub say this session can no longer earn? Its rows then wait for the next session. */
  isOver(): boolean;
  /** Would an ending that comes now be `atLoad`: `init` is on its way, and this page has not had that session? */
  atLoad(): boolean;
  /** The session that this `init` has found is not one that the page had: until it is through, an ending is `atLoad`. */
  neverHad(): void;
  /** The page is leaving the hub session. */
  stop(): void;
}

const NONE: HubSessionState = { status: 'none' };
/** A page that becomes visible asks the hub at most this often. */
const LOOK_AGAIN_MS = 60_000;
const SERVER_REASONS: Record<string, SessionEndReason> = { expired: 'expired', superseded: 'superseded', signed_out: 'signed_out', closed: 'closed' };

function readAccount(value: unknown): HubAccountView | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { name, guest, matureOk } = value as Record<string, unknown>;
  return { name: typeof name === 'string' && name ? name : null, guest: guest === true, matureOk: matureOk === true };
}

export function createLiveFeatures(link: LiveLink): LiveFeatures {
  /** Null: not known, because the profile has not been read. */
  let features: string[] | null = null;
  let account: HubAccountView | undefined;
  let worn: Look | undefined;
  let state: HubSessionState = NONE;
  /** `init` is on its way, so a session that turns out to be gone was gone when the page loaded. */
  let loading = false;
  /** This page has had a session, so one that a later `init` finds gone was not gone when the page loaded. */
  let had = false;
  let leaseTimer: ReturnType<typeof setTimeout> | null = null;
  let asking: { of: string; answer: Promise<void> } | null = null;
  /** Counts `init` calls. */
  let visit = 0;
  /**
   * The visit and its session. Whoever waits compares it afterwards: another player may have signed in on this
   * page, and until their `init` is through, the session before is still the active one.
   */
  const here = (): string => `${visit} ${link.sid()}`;
  /** When the hub was last asked, on this page's clock. */
  let askedAt = 0;
  /** Did the last answer say anything about the session? The hub leaves it out when it could not read it. */
  let told = false;
  let watching = false;
  /** What was known when the last `init` began. */
  let kept: { sid: string | null; state: HubSessionState; features: string[] | null; account?: HubAccountView; worn?: Look } | null = null;
  const listeners = new Set<(state: HubSessionState) => void>();
  const inventory = createInventoryClient({ call: (id, body) => link.call(id, body), now: () => link.resolved.now(), session: () => link.sid() });

  function setState(next: HubSessionState): void {
    if (JSON.stringify(next) === JSON.stringify(state)) return;
    state = next;
    for (const listener of [...listeners]) {
      try {
        listener({ ...state });
      } catch (error) {
        console.warn('hub-sdk: a session-state listener failed', error);
      }
    }
  }

  function clearLease(): void {
    if (leaseTimer !== null) clearTimeout(leaseTimer);
    leaseTimer = null;
  }

  function end(reason: SessionEndReason, savesContinue: boolean): void {
    clearLease();
    setState({ status: 'ended', reason, savesContinue, ...(loading && !savesContinue ? { atLoad: true as const } : {}) });
  }

  /** At the 6 hour limit: ask the hub. Offline, the clock alone is enough to say it. */
  function watchLease(leaseUntil: number): void {
    clearLease();
    if (typeof setTimeout !== 'function') return;
    leaseTimer = setTimeout(() => {
      leaseTimer = null;
      if (!link.active()) return;
      const asked = here();
      void ask().catch(() => {
        // Unless the refresh was refused meanwhile: that is a sign-out, and it is already said.
        if (asked === here() && link.active() && state.status !== 'ended') end('expired', true);
      });
    }, Math.max(0, leaseUntil - link.resolved.now()) + 1000);
    (leaseTimer as { unref?: () => void }).unref?.();
  }

  function readSession(value: unknown, serverTime: unknown): void {
    const row = value && typeof value === 'object' ? (value as { state?: unknown; leaseUntil?: unknown }) : null;
    told = typeof row?.state === 'string';
    if (!row) {
      // Nothing new: an ending stays an ending.
      if (state.status === 'none') setState({ status: 'live' });
      return;
    }
    const reason = typeof row.state === 'string' ? SERVER_REASONS[row.state] : undefined;
    if (reason === 'signed_out') {
      link.signedOut();
      end(reason, false);
      return;
    }
    if (reason) {
      end(reason, true);
      return;
    }
    if (typeof row.leaseUntil !== 'number' || typeof serverTime !== 'number') {
      setState({ status: 'live' });
      return;
    }
    // The two clocks may differ by minutes: only the time left is taken from the hub.
    const left = row.leaseUntil - serverTime;
    // A new estimate within a second of the old one is the same limit, not a change to report.
    const until = link.resolved.now() + left;
    const known = state.status === 'live' ? state.leaseUntil : undefined;
    const leaseUntil = known !== undefined && Math.abs(known - until) < 1000 ? known : until;
    setState({ status: 'live', leaseUntil });
    watchLease(leaseUntil);
  }

  function read(profile: object): void {
    const body = profile as Record<string, unknown>;
    askedAt = link.resolved.now();
    features = readFeatures(body.features);
    if (body.account !== undefined) account = readAccount(body.account);
    // Left out when the hub could not read it: what it said before still counts.
    if (body.worn !== undefined) worn = readLook(body.worn);
    readSession(body.session, body.serverTime);
  }

  /** Reads the profile again. One request at a time for each session: another player's answer is of no use. */
  function ask(): Promise<void> {
    const asked = here();
    if (asking?.of === asked) return asking.answer;
    askedAt = link.resolved.now();
    const request = link
      .call<object>('profile.get', {})
      .then((profile) => {
        if (asked === here() && link.active()) read(profile);
      })
      .finally(() => {
        if (asking?.answer === request) asking = null;
      });
    asking = { of: asked, answer: request };
    return request;
  }

  const explains = (): boolean => features?.includes('identity.v1') === true;

  function look(): void {
    if (!link.active() || (features !== null && !explains())) return;
    void ask().catch(() => undefined);
  }

  /** Back from another tab, or the phone woke up: the session may have ended meanwhile. */
  function onVisible(): void {
    if (document.visibilityState === 'visible' && Math.abs(link.resolved.now() - askedAt) >= LOOK_AGAIN_MS) look();
  }

  function watchPage(on: boolean): void {
    if (on === watching || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
    watching = on;
    if (on) document.addEventListener('visibilitychange', onVisible);
    else document.removeEventListener('visibilitychange', onVisible);
  }

  function endClosed(): void {
    if (link.active() && state.status !== 'ended') end('closed', true);
  }

  async function explain(): Promise<boolean> {
    if (features !== null && !explains()) return false;
    const asked = here();
    told = false;
    await ask().catch(() => undefined);
    // Without an answer about the session, the refusal itself says that it is over.
    if (!told && explains() && asked === here()) endClosed();
    return explains();
  }

  /**
   * Sends a call that needs `feature`. When `init` could not read the profile, it is read first. Another player
   * may sign in meanwhile, and the call is not theirs: so it goes out in the same step as the last check.
   */
  async function need<T>(feature: string, send: () => T | Promise<T>): Promise<T> {
    const asked = here();
    const mine = visit;
    if (features === null) await ask();
    // The answer said that the player signed out. That is not another player's visit.
    if (mine === visit && !link.active()) return link.call<never>('profile.get', {});
    if (asked !== here()) throw new HubSdkError('no_session', 'The session of this call is over');
    if (!features?.includes(feature)) throw new HubSdkError('unsupported', `This hub does not have ${feature}`);
    return send();
  }

  const members: LiveMembers = {
    supports: (feature) => link.active() && features !== null && features.includes(feature),

    async rpc<T>(id: string, body: object = {}): Promise<T> {
      const asked = here();
      const answer = await link.call<T>(id, body);
      if (id === 'profile.get' && answer && typeof answer === 'object' && asked === here() && link.active()) read(answer);
      return answer;
    },

    sessionState: () => ({ ...state }),

    onSessionState(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    async setMatureOk(ok) {
      if (!link.active()) throw new HubSdkError('no_session', 'There is no hub session');
      const asked = here();
      const answer = await need('identity.v1', () => link.call<{ matureOk?: unknown }>('account.mature_set', { ok }));
      const matureOk = answer.matureOk === true;
      if (account && asked === here()) account = { ...account, matureOk };
      return { matureOk };
    },

    async importStatus() {
      if (!link.active() || !link.verified()) return null;
      try {
        const answer = await need('import.v1', () => (!account || account.guest ? null : link.call<{ decision?: unknown; name?: unknown }>('account.import_get', {})));
        if (typeof answer?.name !== 'string' || !answer.name) return null;
        return { decision: answer.decision === 'imported' ? 'imported' : null, accountName: answer.name };
      } catch {
        // Cannot tell: the game does not ask, and a later visit can.
        return null;
      }
    },

    async recordImport(decision) {
      if (!link.active()) throw new HubSdkError('no_session', 'There is no hub session');
      await need('import.v1', () => link.call('account.import_decide', { decision }));
    },

    async getInventory() {
      // Empty is the answer without a session. When the login ends in the middle of a visit it would read as "you
      // own nothing", so the call goes on and rejects with `session_closed`, as a save does.
      if (!link.active() && !link.lost()) return noSessionInventory();
      return need('items.v1', () => inventory.get());
    },

    async equipItem(input) {
      if (!link.active() && !link.lost()) return noSessionEquip(input);
      const asked = here();
      try {
        return await need('items.v1', () => inventory.equip(input));
      } finally {
        // An `init` that gets no answer must not show the look from before this.
        if (asked === here()) worn = undefined;
        if (kept) kept.worn = undefined;
      }
    },
  };

  /** The page has a session. When `init` got no answer about it, and it is the one from before, all that was known stays. */
  function opened(): void {
    if (state.status === 'none' && kept?.sid === link.sid()) {
      features ??= kept.features;
      account ??= kept.account;
      worn ??= kept.worn;
      const { state: was } = kept;
      setState(was);
      if (was.status === 'live' && was.leaseUntil) watchLease(was.leaseUntil);
    }
    if (state.status === 'none') setState({ status: 'live' });
    watchPage(true);
  }

  function forget(): void {
    asking = null;
    askedAt = 0;
    features = null;
    account = undefined;
    worn = undefined;
    inventory.forget();
    clearLease();
    setState(NONE);
  }

  return {
    members,
    begin() {
      visit += 1;
      if (!loading && (link.active() || link.lost())) had = true;
      loading = !had;
      kept = { sid: link.sid(), state, features, account, worn };
      forget();
      const mine = visit;
      return () => {
        // From here on an ending comes in the middle of a visit. A newer `init` is still on its way.
        if (mine !== visit) return;
        loading = false;
        // The new ticket was refused or got no answer. The page keeps the session it had.
        if (link.active()) opened();
      };
    },
    forget,
    read,
    decorate(result) {
      if (features?.length) result.features = [...features];
      if (account) result.account = { ...account };
      if (worn) result.worn = { ...worn };
      return result;
    },
    opened,
    atLoad: () => loading,
    neverHad() {
      loading = true;
    },
    end,
    look,
    async closed() {
      // An older hub is not asked, so the state is right as soon as the call has failed.
      if (features !== null && !explains()) return endClosed();
      const asked = here();
      if (!(await explain()) && asked === here()) endClosed();
    },
    explain,
    isOver: () => state.status === 'ended',
    stop() {
      visit += 1;
      loading = false;
      clearLease();
      watchPage(false);
      setState(NONE);
    },
  };
}
