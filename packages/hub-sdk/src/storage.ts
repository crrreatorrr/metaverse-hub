export interface KeyValue {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const DEVICE_ID_KEY = 'hub:deviceId';

export function memoryKeyValue(): KeyValue {
  const map = new Map<string, string>();
  return {
    getItem: (key) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

/**
 * One in-memory fallback per kind for the page (0.12.0). Blocked storage used to get a fresh empty
 * map on every call, so whatever was written through one handle was gone from the next.
 */
const fallbackStores: Partial<Record<'local' | 'session', KeyValue>> = {};

function fallbackStore(kind: 'local' | 'session'): KeyValue {
  let store = fallbackStores[kind];
  if (!store) {
    store = memoryKeyValue();
    fallbackStores[kind] = store;
  }
  return store;
}

/** True for the in-memory stand-in: what it holds is gone when the page navigates (0.17.0). */
export function isPageOnly(store: KeyValue): boolean {
  return store === fallbackStores.local || store === fallbackStores.session;
}

export function browserKeyValue(kind: 'local' | 'session'): KeyValue {
  if (typeof window === 'undefined') return fallbackStore(kind);
  try {
    const store = kind === 'local' ? window.localStorage : window.sessionStorage;
    const probe = 'hub:storage-probe';
    store.setItem(probe, '1');
    store.removeItem(probe);
    return store;
  } catch {
    return fallbackStore(kind);
  }
}

/** Ids minted for a store whose write failed (quota, blocked), so the page keeps one id per store. */
const unsavedIds = new WeakMap<KeyValue, string>();

/**
 * This browser's device id. With storage blocked or full it still returns the same id for the
 * whole page load (0.12.0); it used to mint a new one on every call.
 */
export function getOrCreateDeviceId(storage: KeyValue = browserKeyValue('local')): string {
  let existing: string | null = null;
  try {
    existing = storage.getItem(DEVICE_ID_KEY);
  } catch {
    existing = null;
  }
  if (existing) return existing;
  const held = unsavedIds.get(storage);
  if (held) return held;
  const id = crypto.randomUUID();
  try {
    storage.setItem(DEVICE_ID_KEY, id);
    if (storage.getItem(DEVICE_ID_KEY) !== id) unsavedIds.set(storage, id);
  } catch {
    unsavedIds.set(storage, id);
  }
  return id;
}

export function readNumber(storage: KeyValue, key: string): number {
  const raw = storage.getItem(key);
  if (!raw) return 0;
  const value = Number(raw);
  return Number.isFinite(value) ? value : 0;
}

export function writeNumber(storage: KeyValue, key: string, value: number): void {
  storage.setItem(key, String(value));
}
