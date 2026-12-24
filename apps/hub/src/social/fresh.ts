/** Nobody means a button who presses it sooner than this after it came under the finger. */
const FRESH_MS = 400;

export interface Fresh {
  /** Something else is under the finger now. */
  start(): void;
  /** A press now was meant for what was there before: the second one of a double tap. */
  readonly on: boolean;
}

export function createFresh(now: () => number): Fresh {
  let at = -Infinity;
  return {
    start() { at = now(); },
    get on() {
      const passed = now() - at;
      // A clock that was set back says nothing.
      return passed >= 0 && passed < FRESH_MS;
    },
  };
}
