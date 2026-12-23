/** Listens, and returns the function that stops listening. A missing target, or one without
 *  addEventListener, is skipped, so callers need no feature check. */
export function listen<E extends Event>(
  target: EventTarget | null | undefined,
  type: string,
  fn: (e: E) => void,
  options?: AddEventListenerOptions,
): () => void {
  if (typeof target?.addEventListener !== 'function') return () => undefined;
  target.addEventListener(type, fn as EventListener, options);
  return () => target.removeEventListener(type, fn as EventListener, options);
}

/** Runs a game's callback. An error is reported like any uncaught one, but it never stops our work. */
export function guard<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch (error) {
    if (typeof globalThis.reportError === 'function') globalThis.reportError(error);
    else setTimeout(() => { throw error; });
    return undefined;
  }
}

/** False when the browser has no matchMedia. */
export function mediaMatches(win: Window, query: string): boolean {
  return win.matchMedia?.(query)?.matches ?? false;
}
