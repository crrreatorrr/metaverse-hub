import { guard, listen } from './dom';

/**
 * Why a finger ended. Only 'up' is a deliberate lift; everything else is an interruption.
 * - cancel: the browser took the finger, or the device was rotated
 * - lost: the element lost the finger (it was removed, or the browser dropped the pointer)
 * - blur / hidden: the window lost focus, or the page was hidden
 * - stopped: the game called releaseAll or dispose
 */
export type PointerEnd = 'up' | 'cancel' | 'lost' | 'blur' | 'hidden' | 'stopped';

/** One finger. The same object is updated in place until its `end`. */
export interface Finger {
  readonly id: number;
  readonly type: 'touch' | 'pen' | 'mouse';
  /** CSS pixels from the element's top left corner, where the finger landed. */
  readonly startX: number;
  readonly startY: number;
  /** CSS pixels from the element's top left corner, wherever the element is now. */
  readonly x: number;
  readonly y: number;
  /** How far the finger itself moved on screen since the last event. */
  readonly dx: number;
  readonly dy: number;
}

export interface TrackOptions {
  /** Return false to ignore this finger. It joins `fingers` after this returns. */
  down(f: Finger, e: PointerEvent): boolean | void;
  move?(f: Finger, e: PointerEvent): void;
  /** Exactly once per accepted finger. Only 'up' is a deliberate lift. */
  end(f: Finger, why: PointerEnd): void;
  /** Also follow the mouse's main button. Default false. */
  mouse?: boolean;
}

export interface Tracker {
  /** The accepted fingers that are down now. */
  readonly fingers: ReadonlyMap<number, Finger>;
  /** Ends every finger with 'stopped', for a pause. Each is ignored until it lifts and lands again. */
  releaseAll(): void;
  dispose(): void;
}

type Contact = { -readonly [K in keyof Finger]: Finger[K] } & {
  clientX: number;
  clientY: number;
  accepted: boolean;
  ended: PointerEnd | null;
};

/**
 * Follows every finger that lands on `el` until it ends, even when it slides off the element.
 * The element needs `touch-action: none` in CSS, or the browser takes the finger to scroll.
 */
export function trackPointers(el: HTMLElement, opts: TrackOptions): Tracker {
  const doc = el.ownerDocument;
  const win = doc.defaultView ?? window;
  /** Every finger we follow, including one whose `down` is still running. */
  const contacts = new Map<number, Contact>();
  const fingers = new Map<number, Finger>();

  const holdsCapture = (id: number): boolean => {
    try {
      return el.hasPointerCapture(id);
    } catch {
      return false;
    }
  };

  const capture = (id: number): void => {
    try {
      el.setPointerCapture(id);
    } catch {
      // The browser no longer knows this finger. If it does lift later, the window listeners see it.
    }
  };

  const place = (c: Contact, e: PointerEvent): void => {
    const box = el.getBoundingClientRect();
    c.x = e.clientX - box.left;
    c.y = e.clientY - box.top;
    c.dx = e.clientX - c.clientX;
    c.dy = e.clientY - c.clientY;
    c.clientX = e.clientX;
    c.clientY = e.clientY;
  };

  /** The contact has already left both maps, so the callback may call anything here. */
  const deliverEnd = (c: Contact, why: PointerEnd): void => {
    c.ended = why;
    if (!c.accepted) return; // `down` is still running; onDown delivers this when it returns
    if (why !== 'up') c.dx = c.dy = 0;
    guard(() => opts.end(c, why));
  };

  const finish = (c: Contact, why: PointerEnd): void => {
    contacts.delete(c.id);
    fingers.delete(c.id);
    deliverEnd(c, why);
  };

  const finishAll = (why: PointerEnd): void => {
    const all = [...contacts.values()];
    contacts.clear();
    fingers.clear();
    for (const c of all) deliverEnd(c, why);
  };

  /** iOS Safari can drop a finger without any event, and its capture goes with it. We find out when
   *  the next finger lands, anywhere on the page. */
  const finishVanished = (e: PointerEvent): void => {
    for (const c of [...contacts.values()]) {
      if (contacts.get(c.id) !== c) continue; // ended by a callback in this loop
      if (c.id === e.pointerId || !holdsCapture(c.id)) finish(c, 'lost');
    }
  };

  const onDown = (e: PointerEvent): void => {
    if (e.button !== 0 || (e.pointerType === 'mouse' && !opts.mouse)) return;
    const c: Contact = {
      id: e.pointerId,
      type: e.pointerType === 'mouse' || e.pointerType === 'pen' ? e.pointerType : 'touch',
      startX: 0, startY: 0, x: 0, y: 0, dx: 0, dy: 0,
      clientX: e.clientX, clientY: e.clientY,
      accepted: false, ended: null,
    };
    place(c, e);
    c.startX = c.x;
    c.startY = c.y;
    contacts.set(c.id, c);
    const accepted = guard(() => opts.down(c, e) !== false); // a `down` that throws refuses the finger
    if (!accepted) {
      if (contacts.get(c.id) === c) contacts.delete(c.id);
      return;
    }
    c.accepted = true;
    if (c.ended) return deliverEnd(c, c.ended);
    fingers.set(c.id, c);
    // Only now: taking the capture of a refused finger would steal it from a button inside `el`.
    capture(c.id);
  };

  const onMove = (e: PointerEvent): void => {
    const c = contacts.get(e.pointerId);
    if (!c?.accepted) return;
    place(c, e);
    // While another mouse button is held, letting go of the main one arrives as a move.
    if (c.type === 'mouse' && !(e.buttons & 1)) return finish(c, 'up');
    guard(() => opts.move?.(c, e));
  };

  const onUp = (e: PointerEvent): void => {
    const c = contacts.get(e.pointerId);
    if (!c) return;
    place(c, e);
    finish(c, 'up');
  };

  // A cancelled pointer can report 0,0, so the finger keeps its last real position.
  const onCancel = (e: PointerEvent): void => {
    const c = contacts.get(e.pointerId);
    if (c) finish(c, 'cancel');
  };

  const onLost = (e: PointerEvent): void => {
    const c = contacts.get(e.pointerId);
    // A touch starts out captured by the child it landed on. That child losing it to us is not an end.
    if (c && !holdsCapture(c.id)) finish(c, 'lost');
  };

  const onHidden = (): void => {
    if (doc.visibilityState === 'hidden') finishAll('hidden');
  };
  const onRotate = (): void => finishAll('cancel');

  // On the window, because a removed element gets no events: its lostpointercapture goes to the document.
  const early = { capture: true };
  const stops = [
    listen(win, 'pointerdown', finishVanished, early),
    listen(el, 'pointerdown', onDown),
    listen(win, 'pointermove', onMove, early),
    listen(win, 'pointerup', onUp, early),
    listen(win, 'pointercancel', onCancel, early),
    listen(win, 'lostpointercapture', onLost, early),
    listen(win, 'blur', () => finishAll('blur')),
    listen(win, 'pagehide', () => finishAll('hidden')),
    listen(doc, 'visibilitychange', onHidden),
    listen(win, 'orientationchange', onRotate),
    listen(win.screen?.orientation, 'change', onRotate),
  ];

  return {
    fingers,
    // The browser's capture stays until the finger lifts. Without it, the lift could press whatever
    // the game just put under the finger.
    releaseAll: () => finishAll('stopped'),
    dispose() {
      for (const stop of stops.splice(0)) stop();
      finishAll('stopped');
    },
  };
}
