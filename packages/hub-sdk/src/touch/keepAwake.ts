import { listen } from './dom';

async function drop(lock: WakeLockSentinel): Promise<void> {
  try {
    await lock.release();
  } catch {
    // The browser already took it back.
  }
}

/**
 * Keeps the screen on until `release`. Browsers take the lock back when the page is hidden, so it is
 * asked for again when the page returns. Call this inside a tap or a key press: Safari refuses the
 * first request anywhere else.
 */
export function keepAwake(): {
  /** Whether the screen is being kept on, once any request in progress is answered. */
  active(): Promise<boolean>;
  release(): void;
} {
  const doc: Document | undefined = globalThis.document;
  let lock: WakeLockSentinel | null = null;
  let released = false;

  const isHeld = (): boolean => lock !== null && !lock.released;

  const ask = async (): Promise<void> => {
    if (released || isHeld()) return;
    try {
      const next = await navigator.wakeLock.request('screen');
      if (released) await drop(next);
      else lock = next;
    } catch {
      // Unsupported, a hidden page, a low battery, or no tap yet.
    }
  };

  // One request at a time. A return to the page waits for the old answer, which may be a refusal.
  let asking = ask();
  const stop = listen(doc, 'visibilitychange', () => {
    if (doc.visibilityState === 'visible') asking = asking.then(ask);
  });

  return {
    active: () => asking.then(isHeld),
    release() {
      released = true;
      stop();
      if (lock) void drop(lock);
      lock = null;
    },
  };
}
