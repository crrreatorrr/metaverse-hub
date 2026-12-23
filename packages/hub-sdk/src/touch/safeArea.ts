import { guard, listen } from './dom';

/** CSS pixels that a notch, rounded corners or the home bar cover on each side. */
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

const SIDES = ['top', 'right', 'bottom', 'left'] as const;

/** iOS can still report the old values when it announces a rotation, so they are read again. */
const SETTLE_MS = 300;

/** All zeros unless the page's viewport meta tag has `viewport-fit=cover`. */
export function safeAreaInsets(doc: Document | undefined = globalThis.document): Insets {
  const insets: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
  const parent = doc?.body ?? doc?.documentElement;
  if (!doc || !parent) return insets;
  // Scripts can't read env() directly, so an element wears the values as padding.
  const probe = doc.createElement('div');
  probe.style.cssText = `position:fixed;visibility:hidden;pointer-events:none;${
    SIDES.map((side) => `padding-${side}:env(safe-area-inset-${side},0px)!important`).join(';')}`;
  parent.appendChild(probe);
  try {
    const style = doc.defaultView?.getComputedStyle(probe);
    for (const side of SIDES) insets[side] = Number.parseFloat(style?.getPropertyValue(`padding-${side}`) ?? '') || 0;
  } finally {
    probe.remove();
  }
  return insets;
}

/** Calls back when the insets change, as on rotation. Read the first values with safeAreaInsets. */
export function onSafeAreaChange(cb: (i: Insets) => void, win: Window | undefined = globalThis.window): () => void {
  if (!win) return () => undefined;
  let last = safeAreaInsets(win.document);
  let timer: ReturnType<typeof setTimeout> | undefined;

  const check = (): void => {
    const now = safeAreaInsets(win.document);
    if (SIDES.every((side) => now[side] === last[side])) return;
    last = now;
    guard(() => cb({ ...now }));
  };
  const onChange = (): void => {
    clearTimeout(timer);
    timer = setTimeout(check, SETTLE_MS);
    check();
  };

  const stops = [
    listen(win, 'resize', onChange),
    // Turning a phone from one landscape to the other swaps left and right without a resize.
    listen(win, 'orientationchange', onChange),
    listen(win.screen?.orientation, 'change', onChange),
    () => clearTimeout(timer),
  ];
  return () => stops.splice(0).forEach((stop) => stop());
}
