import { HubSdkError } from './errors';
import { conflictSave, encodeSave } from './save';
import { browserKeyValue, type KeyValue } from './storage';
import type { ImportOffer, ProgressImport } from './progressImport';
import { readTicketParam } from './ticket';
import type { GameId, HubSdk, SaveResult } from './types';

/**
 * A game's progress, described once so the store can keep, merge and sync it.
 *
 * Progress only advances. `merge` must keep everything either copy has earned (union the
 * sets, keep the better record) and must be commutative, associative and idempotent. That
 * is what lets two devices, two tabs and the cloud copy be combined in any order without
 * one overwriting the other.
 */
export interface ProgressModel<T> {
  /** Progress of a player who has done nothing yet. */
  empty(): T;
  /** Reads anything from storage or the cloud into a valid `T`. Never throws. */
  normalize(raw: unknown): T;
  /** Combines two copies without losing progress from either. */
  merge(a: T, b: T): T;
  /** The cloud form, a JSON object of at most `SAVE_MAX_BYTES`. Defaults to `T` itself. */
  toCloud?(value: T): Record<string, unknown>;
  /** Reads the cloud form back, before `normalize`. Defaults to the object itself. */
  fromCloud?(data: Record<string, unknown>): unknown;
}

/**
 * Whose progress the store holds.
 * - `device`: play outside a hub session. Kept in this browser only, under the base key.
 * - `pending`: a hub visit is starting and the account is not known yet. Kept in memory and
 *   given to the account (or back to the device) once the visit resolves.
 * - `account`: a hub player. Kept in this browser under the player's own key and synced
 *   to the player's cloud save, so it follows the account to other devices.
 */
export type ProgressOwner = { kind: 'device' } | { kind: 'pending' } | { kind: 'account'; playerId: string };

/** Cloud state for an account: `local` (device or pending), `syncing`, `synced`, `offline` (will retry), `error` (will not). */
export type ProgressSync = 'local' | 'syncing' | 'synced' | 'offline' | 'error';

/**
 * Pass the SDK itself. `getSession` tells the store when another player has signed in on the page (0.17.0). Without it the
 * store cannot know, and its next save goes to whoever is signed in then.
 */
export type ProgressCloud = Pick<HubSdk, 'loadSave' | 'writeSave' | 'onBeforeExit' | 'importStatus' | 'recordImport' | 'getSession'>;

export interface ProgressStoreOptions<T> {
  /** Storage key of the device copy. An account's copy is `${key}@${playerId}`. */
  key: string;
  model: ProgressModel<T>;
  /** Defaults to localStorage, or memory when it is unavailable. Null keeps progress in memory. */
  storage?: KeyValue | null;
  /** Progress kept under older keys, merged into the device copy only. */
  readLegacy?(storage: KeyValue): unknown;
  /** Wait after an update before pushing to the cloud, so a burst becomes one write. Default 1500 ms. */
  pushDelayMs?: number;
  /** First retry after a failed push. Doubles up to 2 minutes. Default 5000 ms. */
  retryDelayMs?: number;
  /** Called when a cloud read or write fails. */
  onError?(error: unknown): void;
  /**
   * Called after a sync took progress from the cloud copy that this copy did not have: another
   * device or tab played on (0.13.0). `get()` already holds the merged progress; a game that keeps
   * its own copy in memory (a running level, a sim) reloads it from there, or the next save would
   * be based on stale state.
   */
  onRemote?(value: T): void;
  /** How progress made before sign-in is added to an account (0.17.0). Without it, this game never offers to. */
  import?: ProgressImport<T>;
}

export interface ProgressStore<T> {
  /** The current progress. Treat it as read-only. */
  get(): T;
  owner(): ProgressOwner;
  sync(): ProgressSync;
  /** False when the last local write failed, so progress lasts only for this visit. */
  persistent(): boolean;
  /**
   * Advances progress: `advance` gets the current progress and returns the next. The result
   * is merged with the current copy, so nothing earned can be lost here. Saved at once and,
   * for an account, pushed to the cloud shortly after.
   */
  update(advance: (current: T) => T): T;
  /** Re-reads storage, for progress another tab saved. */
  refresh(): void;
  /** True when a `storage` event with this key concerns the current copy. */
  watches(key: string | null): boolean;
  subscribe(listener: () => void): () => void;
  /** A hub visit is starting: keep new progress in memory until `attach` or `release`. */
  hold(): void;
  /** Switch to `playerId`'s progress and sync it with the cloud save. */
  attach(cloud: ProgressCloud, playerId: string): Promise<void>;
  /** Back to the device copy, for play without a hub session. */
  release(): void;
  /** Pushes any unsynced account progress now. Resolves when done or failed. */
  flush(): Promise<void>;
  /**
   * For page exit (`exitToHub`, `pagehide`): sends the unsynced account copy as one
   * `save.put` with `keepalive`, so the write outlives the page (0.9.0). It skips the cloud
   * read, so it writes this tab's merged copy; the unsynced mark stays set and the next
   * visit's push merges with the cloud as usual. Returns false when there was nothing to send.
   * From 0.13.0 it sends the version of the cloud save this copy last synced with, so the server
   * refuses it (`save_conflict`, reported to `onError`) instead of overwriting a newer save from
   * another device; the next visit then merges both.
   * From 0.16.0 a store attached to the SDK itself also does this at the start of `sdk.exit()`,
   * and a page that lives on (back/forward cache) records the new version, or merges after a refusal.
   */
  flushKeepalive(): boolean;
  /**
   * Is there progress on this device to add to the signed-in account (0.17.0)? Ask it once `attach`
   * has resolved. The game shows the question. Null when there is nothing to ask. Never rejects.
   */
  importOffer?(): Promise<ImportOffer | null>;
}

const MAX_RETRY_MS = 120_000;

function stable(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

/** Errors that a retry cannot fix. `session_closed`: the hub session ended mid-visit (0.13.0). */
function isFinal(error: unknown): boolean {
  return error instanceof HubSdkError && (error.code === 'bad_save' || error.code === 'save_too_large' || error.code === 'session_closed');
}

/**
 * The SDK's refusal while the `init` that brings a player is still on its way (0.17.1): until it is through, the page is
 * the player's before. A store that a game has attached for the new player already waits for that moment.
 */
function stillArriving(error: unknown): boolean {
  return error instanceof HubSdkError && error.details?.arriving === true;
}

/** How long a store waits before it asks such an `init` again. */
const ARRIVING_MS = 100;

/** Compare-and-set refusals a push merges and retries at once before it backs off. */
const CONFLICT_RETRIES = 3;

/**
 * One game's progress, owned by the device or by a hub account.
 *
 * Every copy (this tab, other tabs, the cloud) is combined with `model.merge`, so the
 * order of reads and writes never loses progress. Each write names the cloud version it was
 * merged with (0.13.0): when another device wrote in between, the server refuses it with the
 * newer copy, which is merged in and written again. On a server without compare-and-set two
 * devices writing at once can each miss the other's latest win, but the device that lost
 * still holds it locally and puts it back on its next push.
 */
export function createProgressStore<T>(options: ProgressStoreOptions<T>): ProgressStore<T> {
  const { key, model } = options;
  const storage: KeyValue | null = options.storage === undefined ? browserKeyValue('local') : options.storage;
  const pushDelay = options.pushDelayMs ?? 1500;
  const retryBase = options.retryDelayMs ?? 5000;
  const toCloud = (value: T): Record<string, unknown> =>
    model.toCloud ? model.toCloud(value) : (value as unknown as Record<string, unknown>);
  const fromCloud = (data: Record<string, unknown>): T => model.normalize(model.fromCloud ? model.fromCloud(data) : data);

  let owner: ProgressOwner = { kind: 'device' };
  let status: ProgressSync = 'local';
  let persistent = !!storage;
  let cloud: ProgressCloud | null = null;
  let pushTimer: ReturnType<typeof setTimeout> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryMs = retryBase;
  let pushing: Promise<void> | null = null;
  /** Bumped on every owner change, so a push that outlives its account changes nothing. */
  let epoch = 0;
  /**
   * The SDK has refused something of this store because a player is on the way (`stillArriving`). From then on it needs their
   * session: without one the SDK would answer an empty save, and without `getSession` it could be somebody else's.
   */
  let awaited = false;
  /** Bumped on every local change, so a push clears the unsynced mark only if nothing changed meanwhile. */
  let revision = 0;
  /**
   * Version of the cloud save this copy last synced with: `''` for "there was none", undefined
   * when unknown (never synced, or a server without versions). Sent as `ifVersion`.
   */
  let cloudVersion: string | undefined;
  /** Body of the keepalive save still in flight, so exit() and `pagehide` do not send it twice. */
  let keepaliveBody: string | null = null;
  let offBeforeExit: (() => void) | null = null;
  /** Unsynced marks storage refused (full, blocked) or cannot hold (0.16.1): kept for the page. */
  const heldDirty = new Set<string>();
  const listeners = new Set<() => void>();

  const slotKey = (o: ProgressOwner): string | null =>
    o.kind === 'device' ? key : o.kind === 'account' ? `${key}@${o.playerId}` : null;
  const dirtyKey = (o: ProgressOwner): string | null => (o.kind === 'account' ? `${key}@${o.playerId}:unsynced` : null);

  function readRaw(k: string): unknown {
    if (!storage) return null;
    let raw: string | null;
    try {
      raw = storage.getItem(k);
    } catch {
      // Blocked storage: progress lasts for this visit only.
      persistent = false;
      return null;
    }
    try {
      return raw ? (JSON.parse(raw) as unknown) : null;
    } catch {
      return null;
    }
  }

  function readSlot(o: ProgressOwner): T {
    const k = slotKey(o);
    let value = model.normalize(k ? readRaw(k) : null);
    if (o.kind === 'device' && storage && options.readLegacy) {
      try {
        value = model.merge(value, model.normalize(options.readLegacy(storage)));
      } catch {
        /* Unreadable legacy progress is skipped. */
      }
    }
    return value;
  }

  function writeSlot(o: ProgressOwner, value: T): void {
    const k = slotKey(o);
    if (!k) return;
    try {
      if (!storage) throw new Error('no storage');
      storage.setItem(k, JSON.stringify(value));
      persistent = true;
    } catch {
      persistent = false;
    }
  }

  function setDirty(o: ProgressOwner, dirty: boolean): void {
    const k = dirtyKey(o);
    if (!k) return;
    heldDirty.delete(k);
    try {
      if (!storage) throw new Error('no storage');
      if (dirty) storage.setItem(k, '1');
      else storage.removeItem(k);
    } catch {
      // Without the mark, the last save on exit was skipped. After a reload the next attach syncs anyway.
      if (dirty) heldDirty.add(k);
    }
  }

  function isDirty(o: ProgressOwner): boolean {
    const k = dirtyKey(o);
    if (!k) return false;
    if (heldDirty.has(k)) return true;
    try {
      return storage?.getItem(k) === '1';
    } catch {
      return false;
    }
  }

  let value: T = readSlot(owner);

  const emit = (): void => {
    for (const listener of listeners) listener();
  };

  function clearTimers(): void {
    if (pushTimer) clearTimeout(pushTimer);
    if (retryTimer) clearTimeout(retryTimer);
    pushTimer = null;
    retryTimer = null;
  }

  /**
   * `cloud` acts for whoever is signed in. After an `init` with another player's ticket that is not this store's
   * player any more, and until the game moves the store on, nothing of it may go to the new player's account.
   */
  function otherPlayer(): boolean {
    const now = cloud?.getSession?.()?.playerId;
    return owner.kind === 'account' && now !== owner.playerId && (now !== undefined || awaited);
  }

  function checkPlayer(): void {
    if (otherPlayer()) throw new HubSdkError('session_closed', 'This page is not signed in as the player of this progress; it waits on the device for them');
  }

  /** The cloud copy of this store's player, as soon as the SDK acts for them. */
  async function readCloud(api: ProgressCloud, at: number): Promise<SaveResult> {
    for (;;) {
      checkPlayer();
      try {
        return await api.loadSave!();
      } catch (error) {
        if (at !== epoch || !stillArriving(error)) throw error;
        awaited = true;
        await new Promise((resolve) => setTimeout(resolve, ARRIVING_MS));
        if (at !== epoch) throw error;
      }
    }
  }

  function schedulePush(delay: number): void {
    if (owner.kind !== 'account' || !cloud) return;
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(() => {
      pushTimer = null;
      void push();
    }, delay);
  }

  /**
   * Read the cloud copy, merge it with ours, store the result here and there. `force` pushes
   * even with nothing unsynced (attach: the cloud copy must be read once).
   */
  function push(force = false): Promise<void> {
    if (pushing) {
      // One push at a time; a later update (or a later attach) gets a fresh push after this one.
      return pushing.then(() => (owner.kind === 'account' && (force || isDirty(owner)) ? push(force) : undefined));
    }
    const o = owner;
    const api = cloud;
    const at = epoch;
    if (o.kind !== 'account' || !api?.loadSave || !api.writeSave) return Promise.resolve();
    status = 'syncing';
    emit();
    const startRevision = revision;
    pushing = (async () => {
      // First `pushing` is set, then anything may fail: otherwise this push would clear it too early, and everything
      // after it would wait for it for ever.
      await null;
      try {
        let remote = await readCloud(api, at);
        if (at !== epoch) return;
        let fromRemote = false;
        for (let attempt = 0; ; attempt += 1) {
          const theirs = remote.data ? fromCloud(remote.data) : null;
          const ours = model.merge(readSlot(o), value);
          value = theirs ? model.merge(ours, theirs) : ours;
          if (theirs && stable(value) !== stable(ours)) fromRemote = true;
          writeSlot(o, value);
          const body = toCloud(value);
          encodeSave(body);
          // The version this copy is based on: '' when there was no cloud save, undefined from a server without versions.
          const base = remote.data ? remote.version : '';
          cloudVersion = base;
          // No cloud save and nothing earned, or the cloud already has it all: nothing to write.
          if (stable(body) === stable(toCloud(theirs ?? model.empty()))) break;
          try {
            checkPlayer();
            const saved = await api.writeSave!(body, base === undefined ? undefined : { ifVersion: base });
            if (at !== epoch) return;
            cloudVersion = saved?.data ? saved.version : undefined;
            break;
          } catch (error) {
            if (at !== epoch) return;
            // Another device wrote since the read: merge the copy that won and write again.
            const current = conflictSave(error);
            if (!current || attempt + 1 >= CONFLICT_RETRIES) throw error;
            remote = current;
          }
        }
        if (fromRemote) options.onRemote?.(value);
        if (revision === startRevision) {
          setDirty(o, false);
          status = 'synced';
        } else {
          // Updated while this push was in flight: that update is not in the cloud yet (HUB-009).
          // It stays unsynced; the push its update scheduled (or the next flush) sends it.
          status = 'syncing';
        }
        retryMs = retryBase;
      } catch (error) {
        if (at !== epoch) return;
        failed(error);
      } finally {
        pushing = null;
        if (at === epoch) emit();
      }
    })();
    return pushing;
  }

  /** A cloud write failed: report it, and retry later unless a retry cannot fix it. */
  function failed(error: unknown): void {
    options.onError?.(error);
    const arriving = stillArriving(error);
    awaited ||= arriving;
    if (isFinal(error) && (!arriving || otherPlayer())) {
      status = 'error';
      return;
    }
    status = 'offline';
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void push();
    }, retryMs);
    retryMs = Math.min(MAX_RETRY_MS, retryMs * 2);
  }

  function moveTo(next: ProgressOwner): void {
    epoch += 1;
    awaited = false;
    cloudVersion = undefined;
    keepaliveBody = null;
    offBeforeExit?.();
    offBeforeExit = null;
    clearTimers();
    retryMs = retryBase;
    owner = next;
  }

  function flushKeepalive(): boolean {
    if (owner.kind !== 'account' || !cloud?.writeSave || !isDirty(owner) || otherPlayer()) return false;
    if (pushTimer) {
      clearTimeout(pushTimer);
      pushTimer = null;
    }
    value = model.merge(value, readSlot(owner));
    const body = toCloud(value);
    let text: string;
    try {
      text = encodeSave(body);
    } catch (error) {
      options.onError?.(error);
      return false;
    }
    if (keepaliveBody === text) return true;
    keepaliveBody = text;
    const at = epoch;
    const base = cloudVersion;
    // The version this copy last synced with ('' when it saw no cloud save, also when it never
    // synced): a newer save from another device is refused, not overwritten (HUB-010).
    void cloud.writeSave(body, { keepalive: true, ifVersion: base ?? '' }).then(
      (saved) => {
        if (at !== epoch) return;
        if (keepaliveBody === text) keepaliveBody = null;
        // The page lives on (back/forward cache): the next save is based on this one. A push that
        // finished meanwhile knows a newer version.
        if (saved?.version && cloudVersion === base) cloudVersion = saved.version;
      },
      (error: unknown) => {
        if (at !== epoch) {
          options.onError?.(error);
          return;
        }
        if (keepaliveBody === text) keepaliveBody = null;
        failed(error);
        emit();
      },
    );
    return true;
  }

  /** The account this device's progress was added to. It is never offered to another one. */
  const importedByKey = `${key}:imported-by`;
  /** Accounts that said this device's progress is not theirs. Known on this device only. */
  const notMineKey = `${key}:not-mine`;
  const heldNotMine = new Set<string>();
  let warned = false;

  function readNotMine(): string[] {
    const list = readRaw(notMineKey);
    // The newest last: the stored list keeps the last 50.
    return [...(Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string') : []), ...heldNotMine];
  }

  function writeMark(k: string, mark: unknown): void {
    try {
      if (mark === null) storage?.removeItem(k);
      else storage?.setItem(k, JSON.stringify(mark));
    } catch {
      // Storage is full: the question comes back next visit.
    }
  }

  function importedBy(): string | null {
    const mark = readRaw(importedByKey);
    return typeof mark === 'string' ? mark : null;
  }

  /** `account` with `added` merged in, or null when the result is too big for a cloud save. */
  function mergeToFit(account: T, added: T): T | null {
    const merged = model.merge(account, model.normalize(added));
    try {
      encodeSave(toCloud(merged));
      return merged;
    } catch (error) {
      options.onError?.(error);
      return null;
    }
  }

  /**
   * "Add it": the account with this device's progress goes to the cloud first, and into the copy kept here only
   * when the hub took it or may have taken it. After a refusal nothing is left that later saves would carry along.
   * `shown`: the device's copy that the question was about.
   */
  async function addDevice(rules: ProgressImport<T>, o: ProgressOwner & { kind: 'account' }, api: ProgressCloud, at: number, shown: T): Promise<'added' | 'pending' | 'failed'> {
    let remote: SaveResult = await api.loadSave!();
    const takenBefore = importedBy();
    const hasAll = (account: T): boolean => !rules.from(readSlot({ kind: 'device' }), account);
    /**
     * Nothing was added, so the mark goes back, unless the account has it all by now: another tab has added it.
     * `gone`: there is no device copy to compare with.
     */
    const refused = (gone = false): 'failed' => {
      let keep = takenBefore !== null || importedBy() !== o.playerId;
      try {
        keep ||= !gone && hasAll(readSlot(o));
      } catch {
        // The game's own error, which it has heard about already.
      }
      if (!keep) writeMark(importedByKey, null);
      return 'failed';
    };
    try {
      for (let attempt = 0; ; attempt += 1) {
        if (at !== epoch) return refused();
        // Everything as it is now, not as it was when the question opened. Another account may have been quicker.
        const takenBy = importedBy();
        if (takenBy !== null && takenBy !== o.playerId) return 'failed';
        const theirs = remote.data ? fromCloud(remote.data) : null;
        const ours = model.merge(value, readSlot(o));
        const account = theirs ? model.merge(ours, theirs) : ours;
        const device = readSlot({ kind: 'device' });
        const added = rules.from(device, account);
        // The device's copy is gone, or the browser does not hand it out: the one import is not used up for that.
        if (!added && takenBefore !== o.playerId && [model.empty(), model.normalize(null)].some((none) => stable(device) === stable(none))) return refused(true);
        const next = added ? mergeToFit(account, added) : account;
        if (!next) return refused();
        // The question was about more than the device has now, and the account would not get it: another tab has emptied
        // the copy. Nothing is added, and the next question is about what is there then.
        const shrunk = stable(device) !== stable(shown) && stable(model.merge(device, shown)) !== stable(device);
        if (shrunk && rules.from(shown, next)) return refused(true);
        const body = toCloud(next);
        const base = remote.data ? remote.version : '';
        const sent = revision;
        // Before the write: when the page closes now, no other account is offered what may already be in this one.
        writeMark(importedByKey, o.playerId);
        if (importedBy() !== o.playerId) throw new Error('This browser cannot store whose progress this is');
        let version = base;
        let lost: unknown = null;
        try {
          checkPlayer();
          if (stable(body) !== stable(toCloud(theirs ?? model.empty()))) {
            const saved = await api.writeSave!(body, base === undefined ? undefined : { ifVersion: base });
            version = saved?.data ? saved.version : undefined;
          }
        } catch (error) {
          const current = conflictSave(error);
          if (current && attempt + 1 < CONFLICT_RETRIES) {
            remote = current;
            continue;
          }
          if (current || isFinal(error)) throw error;
          lost = error;
        }
        // Again: another tab of this player that was refused may have taken it back.
        if (importedBy() === null) writeMark(importedByKey, o.playerId);
        if (at !== epoch) return 'pending';
        // The hub has it, or may have it: from here on an error in the game's own code is no refusal.
        try {
          value = model.merge(model.merge(value, readSlot(o)), next);
          writeSlot(o, value);
          if (lost !== null) {
            setDirty(o, true);
            failed(lost);
          } else {
            cloudVersion = version;
            if (revision === sent) {
              setDirty(o, false);
              status = 'synced';
            } else {
              status = 'syncing';
            }
          }
          if (theirs && stable(account) !== stable(ours)) options.onRemote?.(value);
          emit();
          return status === 'synced' && hasAll(value) ? 'added' : 'pending';
        } catch (error) {
          options.onError?.(error);
          return 'pending';
        }
      }
    } catch (error) {
      options.onError?.(error);
      return refused();
    }
  }

  async function findImport(): Promise<ImportOffer | null> {
    const rules = options.import;
    if (!rules || !cloud?.importStatus || !cloud.recordImport) return null;
    // A listener of the game that throws at the end of a save is no reason not to ask.
    await pushing?.catch(() => undefined);
    const o = owner;
    const api = cloud;
    const at = epoch;
    // Only on top of what the cloud holds: otherwise the player would be asked about progress the account already has.
    if (o.kind !== 'account' || status !== 'synced') return null;
    const takenBy = importedBy();
    if ((takenBy !== null && takenBy !== o.playerId) || readNotMine().includes(o.playerId)) return null;
    const device = readSlot({ kind: 'device' });
    const next = rules.from(device, value);
    if (next ? !mergeToFit(value, next) : takenBy !== o.playerId) return null;
    const hub = await api.importStatus!();
    if (at !== epoch || otherPlayer() || !hub || hub.decision !== null) return null;
    if (!next) {
      // Added on an earlier visit that ended before the hub heard of it.
      await api.recordImport!('imported');
      return null;
    }

    return {
      accountName: hub.accountName,
      summary: rules.summary?.(device, value) ?? [],
      async accept() {
        // Between two saves, never during one.
        while (pushing) await pushing.catch(() => undefined);
        if (at !== epoch) return 'failed';
        const adding = addDevice(rules, o, api, at, device)
          .catch((error: unknown) => {
            options.onError?.(error);
            return 'failed' as const;
          })
          .finally(() => {
            pushing = null;
          });
        pushing = adding.then(() => undefined);
        const result = await adding;
        if (result !== 'added') return result;
        try {
          // Told to the hub only once the cloud holds all of it. Until then the next visit finishes the job.
          if (at !== epoch || otherPlayer()) return 'pending';
          await api.recordImport!('imported');
          return 'imported';
        } catch (error) {
          options.onError?.(error);
          return 'pending';
        }
      },
      async decline() {
        heldNotMine.add(o.playerId);
        writeMark(notMineKey, [...new Set(readNotMine())].slice(-50));
      },
    };
  }

  const store: ProgressStore<T> = {
    get: () => value,
    owner: () => owner,
    sync: () => status,
    persistent: () => persistent,

    update(advance) {
      if (owner.kind !== 'pending') value = model.merge(value, readSlot(owner));
      value = model.merge(value, model.normalize(advance(value)));
      revision += 1;
      writeSlot(owner, value);
      if (owner.kind === 'account') {
        setDirty(owner, true);
        schedulePush(pushDelay);
      }
      emit();
      return value;
    },

    refresh() {
      if (owner.kind === 'pending') return;
      value = model.merge(value, readSlot(owner));
      emit();
    },

    watches(changed) {
      return changed === null || changed === slotKey(owner);
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    hold() {
      if (owner.kind === 'pending') return;
      moveTo({ kind: 'pending' });
      cloud = null;
      value = model.empty();
      status = 'local';
      emit();
    },

    async attach(api, playerId) {
      if (!playerId) throw new HubSdkError('bad_player', 'attach needs a player id');
      const earned = owner.kind === 'pending' ? value : null;
      const next: ProgressOwner = { kind: 'account', playerId };
      moveTo(next);
      cloud = api;
      if (options.import && !warned && (!api.importStatus || !api.recordImport)) {
        warned = true;
        console.warn('hub-sdk: the import question never appears: attach() got an object without importStatus and recordImport. Pass the SDK itself, or add both to the wrapper.');
      }
      offBeforeExit = api.onBeforeExit?.(() => void flushKeepalive()) ?? null;
      value = readSlot(next);
      if (earned) {
        value = model.merge(value, earned);
        writeSlot(next, value);
        setDirty(next, true);
      }
      status = 'local';
      emit();
      // Forced: even behind a push still in flight for an earlier attach, this one reads the cloud (HUB-015).
      await push(true);
    },

    release() {
      if (owner.kind === 'device') return;
      const earned = owner.kind === 'pending' ? value : null;
      moveTo({ kind: 'device' });
      cloud = null;
      value = readSlot(owner);
      if (earned) {
        value = model.merge(value, earned);
        writeSlot(owner, value);
      }
      status = 'local';
      emit();
    },

    flushKeepalive,

    flush() {
      if (owner.kind !== 'account' || !cloud) return Promise.resolve();
      if (pushTimer) {
        clearTimeout(pushTimer);
        pushTimer = null;
      }
      return push();
    },

    async importOffer() {
      try {
        return await findImport();
      } catch (error) {
        options.onError?.(error);
        return null;
      }
    },
  };
  return store;
}

/**
 * True when this page load is starting or resuming a hub visit for `game`: a portal ticket
 * in the URL fragment, or a live session from earlier in this tab. Games call
 * `store.hold()` when it is true, before `init` resolves, so a moment of play before the
 * account is known never lands in the device copy.
 *
 * Call `beginHubVisit` first, always (0.17.0). This function says yes to any ticket in the address, also to one that
 * `beginHubVisit` refuses and removes: the store would then hold for a visit that never starts.
 */
export function hubVisitStarting(game: GameId, hash?: string, session?: KeyValue): boolean {
  const fragment = hash ?? (typeof location !== 'undefined' ? location.hash : '');
  if (readTicketParam(fragment)) return true;
  try {
    const store = session ?? browserKeyValue('session');
    return store.getItem(`hub:${game}:session`) !== null;
  } catch {
    return false;
  }
}
