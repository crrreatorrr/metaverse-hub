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
  /** Is this visit's origin proven (see `beginHubVisit`)? Import is not offered otherwise. */
  verified(): boolean;
  /** One RPC on the active session, with the token refresh. */
  call<T>(id: string, body: object): Promise<T>;
  /** The hub said this login is over: drop the session, so nothing more is saved to it. */
  signedOut(): void;
}

type LiveMembers = Required<
  Pick<HubSdk, 'supports' | 'rpc' | 'sessionState' | 'onSessionState' | 'setMatureOk' | 'importStatus' | 'recordImport' | 'getInventory' | 'equipItem'>
>;

export interface LiveFeatures {
  readonly members: LiveMembers;
  /** A new `init` starts: forget what the last one learned. */
  begin(): void;
  /** Takes one `profile.get` answer. */
  read(profile: object): void;
  /** Adds the 0.17.0 fields to `init`'s answer. Nothing from an older server. */
  decorate(result: InitResult): InitResult;
  /** `init` has a session, whether or not its profile could be read. */
  opened(): void;
  /** The session is over for `reason`. */
  end(reason: SessionEndReason, savesContinue: boolean): void;
  /** The hub refused an economy call because the session is closed. Finds out why, where the hub can say. */
  closed(): Promise<void>;
  /** Did the hub say this session can no longer earn? Its rows then wait for the next session. */
  isOver(): boolean;
  /** Can this hub say why a session ended? */
  explains(): boolean;
  /** The page is leaving the hub session. */
  stop(): void;
}

const NONE: HubSessionState = { status: 'none' };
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
  let leaseTimer: ReturnType<typeof setTimeout> | null = null;
  let asking: Promise<void> | null = null;
  const listeners = new Set<(state: HubSessionState) => void>();
  const inventory = createInventoryClient({ call: (id, body) => link.call(id, body), now: () => link.resolved.now() });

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
    setState({ status: 'ended', reason, savesContinue });
  }

  /** At the 6 hour limit: ask the hub. Offline, the clock alone is enough to say it. */
  function watchLease(leaseUntil: number): void {
    clearLease();
    if (typeof setTimeout !== 'function') return;
    leaseTimer = setTimeout(() => {
      leaseTimer = null;
      if (link.active()) void ask().catch(() => end('expired', true));
    }, Math.max(0, leaseUntil - link.resolved.now()) + 1000);
    (leaseTimer as { unref?: () => void }).unref?.();
  }

  function readSession(value: unknown, serverTime: unknown): void {
    const row = value && typeof value === 'object' ? (value as { state?: unknown; leaseUntil?: unknown }) : null;
    const reason = typeof row?.state === 'string' ? SERVER_REASONS[row.state] : undefined;
    if (reason === 'signed_out') {
      end(reason, false);
      link.signedOut();
      return;
    }
    if (reason) {
      end(reason, true);
      return;
    }
    if (typeof row?.leaseUntil !== 'number' || typeof serverTime !== 'number') {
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
    features = readFeatures(body.features);
    account = readAccount(body.account);
    worn = body.worn === undefined ? undefined : readLook(body.worn);
    readSession(body.session, body.serverTime);
  }

  /** Reads the profile again. One request at a time. */
  function ask(): Promise<void> {
    asking ??= link
      .call<object>('profile.get', {})
      .then((profile) => {
        if (link.active()) read(profile);
      })
      .finally(() => {
        asking = null;
      });
    return asking;
  }

  /** Rejects unless the hub has `feature`. When `init` could not read the profile, it is read now. */
  async function need(feature: string): Promise<void> {
    if (features === null) await ask();
    if (!features?.includes(feature)) throw new HubSdkError('unsupported', `This hub does not have ${feature}`);
  }

  const members: LiveMembers = {
    supports: (feature) => link.active() && features !== null && features.includes(feature),

    async rpc<T>(id: string, body: object = {}): Promise<T> {
      const answer = await link.call<T>(id, body);
      if (id === 'profile.get' && answer && typeof answer === 'object' && link.active()) read(answer);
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
      await need('identity.v1');
      const answer = await link.call<{ matureOk?: unknown }>('account.mature_set', { ok });
      const matureOk = answer.matureOk === true;
      if (account) account = { ...account, matureOk };
      return { matureOk };
    },

    async importStatus() {
      if (!link.active() || !link.verified()) return null;
      try {
        await need('import.v1');
        if (!account || account.guest) return null;
        const answer = await link.call<{ decision?: unknown; name?: unknown }>('account.import_get', {});
        if (typeof answer.name !== 'string' || !answer.name) return null;
        return { decision: answer.decision === 'imported' ? 'imported' : null, accountName: answer.name };
      } catch {
        // Cannot tell: the game does not ask, and a later visit can.
        return null;
      }
    },

    async recordImport(decision) {
      if (!link.active()) throw new HubSdkError('no_session', 'There is no hub session');
      await need('import.v1');
      await link.call('account.import_decide', { decision });
    },

    async getInventory() {
      if (!link.active()) return noSessionInventory();
      await need('items.v1');
      return inventory.get();
    },

    async equipItem(input) {
      if (!link.active()) return noSessionEquip(input);
      await need('items.v1');
      return inventory.equip(input);
    },
  };

  return {
    members,
    begin() {
      features = null;
      account = undefined;
      worn = undefined;
      inventory.forget();
      clearLease();
      setState(NONE);
    },
    read,
    decorate(result) {
      if (features?.length) result.features = [...features];
      if (account) result.account = { ...account };
      if (worn) result.worn = { ...worn };
      return result;
    },
    opened() {
      if (state.status === 'none') setState({ status: 'live' });
    },
    end,
    async closed() {
      if (features?.includes('identity.v1')) {
        try {
          await ask();
          return;
        } catch {
          // Fall through: the refusal itself says the session is closed.
        }
      }
      if (link.active() && state.status !== 'ended') end('closed', true);
    },
    isOver: () => state.status === 'ended',
    explains: () => features?.includes('identity.v1') === true,
    stop() {
      clearLease();
      setState(NONE);
    },
  };
}
