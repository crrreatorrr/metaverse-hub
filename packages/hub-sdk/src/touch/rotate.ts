import { isTouchFirst } from './device';
import { guard, listen, mediaMatches } from './dom';

export interface RotatePromptOptions {
  want: 'landscape' | 'portrait';
  /** The game's words and language. */
  text: string;
  /** Draw your own message instead of the plain full-screen one. */
  render?: (show: boolean) => void;
  /** The place to pause. Called when `blocked` changes, and at once if it starts out true. */
  onChange?: (blocked: boolean) => void;
  /** Also prompt on devices that aren't touch-first, such as a tall desktop window. Default false. */
  always?: boolean;
}

function isPortrait(win: Window): boolean {
  if (typeof win.matchMedia === 'function') return mediaMatches(win, '(orientation: portrait)');
  return win.innerHeight >= win.innerWidth;
}

function plainMessage(doc: Document, text: string): HTMLElement {
  const box = doc.createElement('div');
  box.setAttribute('role', 'alert');
  box.textContent = text;
  box.style.cssText = 'position:fixed;inset:0;z-index:2147483647;box-sizing:border-box;width:100%;height:100%;'
    + 'max-width:none;max-height:none;margin:0;border:0;padding:32px;display:flex;align-items:center;'
    + 'justify-content:center;text-align:center;background:#000;color:#fff;font:20px/1.4 system-ui,sans-serif';
  return box;
}

/**
 * Asks the player to turn the device while it is held the wrong way. `dispose` removes the message
 * without calling onChange.
 */
export function rotatePrompt(opts: RotatePromptOptions): { readonly blocked: boolean; dispose(): void } {
  const win: Window | undefined = globalThis.window;
  let blocked = false;
  let box: HTMLElement | null = null;

  const show = (on: boolean): void => {
    if (opts.render) {
      guard(() => opts.render?.(on));
      return;
    }
    box?.remove();
    box = null;
    if (!on) return;
    const doc = win.document;
    box = plainMessage(doc, opts.text);
    (doc.body ?? doc.documentElement).appendChild(box);
    try {
      // As a popover it also covers an element that is fullscreen, which hides the rest of the page.
      box.popover = 'manual';
      box.showPopover();
    } catch {
      // Older browser: the fixed box still covers a page that is not fullscreen.
    }
  };

  const update = (): void => {
    const wrongWay = isPortrait(win) !== (opts.want === 'portrait');
    const next = wrongWay && (opts.always === true || isTouchFirst(win));
    if (next === blocked) return;
    blocked = next;
    show(next);
    guard(() => opts.onChange?.(next));
  };

  const stops = win ? [
    listen(win, 'resize', update),
    listen(win, 'orientationchange', update),
    listen(win.matchMedia?.('(orientation: portrait)'), 'change', update),
  ] : [];
  if (win) update();

  return {
    get blocked() { return blocked; },
    dispose() {
      for (const stop of stops.splice(0)) stop();
      if (!blocked) return;
      blocked = false;
      show(false);
    },
  };
}
