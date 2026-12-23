import { trackPointers } from './pointers';
import type { PointerEnd, Tracker } from './pointers';

export interface HoldHandlers {
  /** Return false to refuse the press. */
  press(e: PointerEvent): boolean | void;
  /** The finger was lifted on purpose. */
  release(): void;
  /** The press was taken away, so nothing should fire. Without it, `release` runs instead. */
  abort?(why: PointerEnd): void;
}

/**
 * A button that is held down by one finger, or by the mouse. Other fingers on it are ignored until
 * that one ends. After each accepted press, exactly one of `release` and `abort` runs.
 */
export function holdButton(el: HTMLElement, h: HoldHandlers): { cancel(): void; dispose(): void } {
  const tracker: Tracker = trackPointers(el, {
    mouse: true,
    down: (_f, e) => (tracker.fingers.size > 0 ? false : h.press(e)),
    end: (_f, why) => (why === 'up' || !h.abort ? h.release() : h.abort(why)),
  });
  return { cancel: tracker.releaseAll, dispose: tracker.dispose };
}

/**
 * Browsers send `click` for the first finger on the screen only. This runs `action` for the others,
 * when they lift while still on the button. Keep the button's own `click` listener for the first
 * finger, the mouse and the keyboard.
 */
export function secondFingerTap(el: HTMLElement, action: () => void): { cancel(): void; dispose(): void } {
  const tracker = trackPointers(el, {
    down: (_f, e) => e.pointerType === 'touch' && !e.isPrimary,
    end(f, why) {
      const box = el.getBoundingClientRect();
      if (why === 'up' && f.x >= 0 && f.x <= box.width && f.y >= 0 && f.y <= box.height) action();
    },
  });
  return { cancel: tracker.releaseAll, dispose: tracker.dispose };
}
