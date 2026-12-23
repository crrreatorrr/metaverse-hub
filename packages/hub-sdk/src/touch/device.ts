import { guard, listen, mediaMatches } from './dom';

export type InputKind = 'touch' | 'mouse' | 'keyboard' | 'gamepad';

/** A first guess, for the first screen. Let the player's last input correct it: see onInputKind. */
export function isTouchFirst(win: Window | undefined = globalThis.window): boolean {
  if (!win) return false;
  const hasTouch = (win.navigator?.maxTouchPoints ?? 0) > 0 || 'ontouchstart' in win;
  // A laptop with a touchscreen has touch too, but its main pointer is not a finger.
  return hasTouch && (typeof win.matchMedia !== 'function' || mediaMatches(win, '(pointer: coarse)'));
}

/** Typing, with a real or an on-screen keyboard, says nothing about how the game is played. */
function isTyping(e: Event): boolean {
  const el = (e.composedPath?.()[0] ?? e.target) as Partial<HTMLElement> | null;
  return el?.isContentEditable === true || /^(input|textarea|select)$/i.test(el?.tagName ?? '');
}

function anyPadPressed(pads: Gamepad[]): boolean {
  return pads.some((pad) => pad.buttons.some((b) => b.pressed)
    // Other mappings can rest a trigger at -1 or 1, which would read as a stick held over.
    || (pad.mapping === 'standard' && pad.axes.some((v) => Math.abs(v) > 0.5)));
}

/**
 * Calls back with the kind of input the player pressed last: once at the first press, then each time
 * the kind changes. A pen counts as touch. Moving the mouse is not a press. Returns the stop function.
 */
export function onInputKind(cb: (kind: InputKind) => void, win: Window | undefined = globalThis.window): () => void {
  if (!win) return () => undefined;
  let kind: InputKind | null = null;
  let frame = 0;
  let padWasPressed = false;

  const saw = (next: InputKind): void => {
    if (next === kind) return;
    kind = next;
    guard(() => cb(next));
  };

  const connectedPads = (): Gamepad[] => {
    try {
      return (win.navigator.getGamepads?.() ?? []).filter((pad) => pad !== null);
    } catch {
      return []; // a permissions policy can forbid gamepads
    }
  };

  // Gamepads send no event for a press, so they are read each frame while one is connected.
  const readPads = (): void => {
    const pads = connectedPads();
    frame = pads.length > 0 ? win.requestAnimationFrame(readPads) : 0;
    const pressed = anyPadPressed(pads);
    const isNew = pressed && !padWasPressed;
    padWasPressed = pressed;
    if (isNew) saw('gamepad');
  };
  const startPads = (): void => {
    if (!frame && connectedPads().length > 0) frame = win.requestAnimationFrame(readPads);
  };

  const early = { capture: true, passive: true };
  const stops = [
    listen<PointerEvent>(win, 'pointerdown', (e) => saw(e.pointerType === 'mouse' ? 'mouse' : 'touch'), early),
    listen<KeyboardEvent>(win, 'keydown', (e) => {
      // Some games turn their touch buttons into key events of their own. Those are not trusted.
      if (!e.repeat && e.isTrusted && !isTyping(e)) saw('keyboard');
    }, early),
    listen(win, 'gamepadconnected', startPads),
    () => win.cancelAnimationFrame?.(frame),
  ];
  startPads();
  return () => stops.splice(0).forEach((stop) => stop());
}
