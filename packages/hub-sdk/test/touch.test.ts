// @metaverse/hub-sdk/touch against a small fake browser: event path (window capture, element,
// window bubble), pointer capture as browsers keep it, media queries, gamepads, fullscreen, wake lock.
import assert from 'node:assert/strict';
import {
  fullscreen,
  graphicsHint,
  holdButton,
  isTouchFirst,
  keepAwake,
  onInputKind,
  onSafeAreaChange,
  rotatePrompt,
  safeAreaInsets,
  secondFingerTap,
  trackPointers,
  type Finger,
  type InputKind,
  type PointerEnd,
  type TrackOptions,
  type Tracker,
} from '../src/entry/touch';

// ---------------------------------------------------------------- fakes

type Init = Record<string, unknown>;
type FakeEvent = Init & { type: string; target: unknown };
type Listener = { type: string; fn: (e: FakeEvent) => void; capture: boolean };

class Target {
  listeners: Listener[] = [];
  addEventListener(type: string, fn: Listener['fn'], options?: { capture?: boolean }): void {
    this.listeners.push({ type, fn, capture: options?.capture === true });
  }
  removeEventListener(type: string, fn: Listener['fn'], options?: { capture?: boolean }): void {
    const capture = options?.capture === true;
    this.listeners = this.listeners.filter((l) => !(l.type === type && l.fn === fn && l.capture === capture));
  }
  /** Like a browser: a listener that throws is reported, and one removed meanwhile is skipped. */
  run(e: FakeEvent, capture?: boolean): void {
    for (const l of [...this.listeners]) {
      if (l.type !== e.type || (capture !== undefined && l.capture !== capture) || !this.listeners.includes(l)) continue;
      l.fn(e);
    }
  }
  emit(type: string, init: Init = {}): void {
    this.run({ type, target: this, ...init });
  }
}

class FakeElement extends Target {
  tagName: string;
  box = { left: 0, top: 0, width: 100, height: 50 };
  style = { cssText: '' };
  attributes: Record<string, string> = {};
  textContent = '';
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  constructor(readonly browser: Browser, tag = 'div') {
    super();
    this.tagName = tag.toUpperCase();
  }
  get ownerDocument(): FakeDocument { return this.browser.document; }
  getBoundingClientRect(): FakeElement['box'] { return this.box; }
  setPointerCapture(id: number): void {
    if (this.browser.captureThrows || !this.browser.active.has(id)) throw new Error('NotFoundError');
    this.browser.captured.set(id, this);
  }
  hasPointerCapture(id: number): boolean { return this.browser.captured.get(id) === this; }
  setAttribute(name: string, value: string): void { this.attributes[name] = value; }
  appendChild(child: FakeElement): void { child.parent = this; this.children.push(child); }
  remove(): void {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
}

class FakeDocument extends Target {
  visibilityState = 'visible';
  documentElement: FakeElement;
  body: FakeElement;
  made = 0;
  constructor(readonly defaultView: Browser) {
    super();
    this.documentElement = new FakeElement(defaultView, 'html');
    this.body = new FakeElement(defaultView, 'body');
  }
  createElement(tag: string): FakeElement {
    this.made += 1;
    return new FakeElement(this.defaultView, tag);
  }
}

/** The window, plus what a player's fingers do to it. */
class Browser extends Target {
  active = new Set<number>();
  captured = new Map<number, FakeElement>();
  captureThrows = false;
  screen: { orientation?: Target } = { orientation: new Target() };
  navigator: { maxTouchPoints: number; getGamepads?: () => unknown[] } = { maxTouchPoints: 5 };
  coarse = true;
  innerWidth = 800;
  innerHeight = 400;
  insets: Record<string, string> = {};
  media = new Target();
  frames: Array<() => void> = [];
  document: FakeDocument = new FakeDocument(this);

  matchMedia: ((query: string) => Target & { matches: boolean }) | undefined = (query) => Object.assign(this.media, {
    matches: query.includes('coarse') ? this.coarse : this.innerHeight >= this.innerWidth,
  });
  getComputedStyle(el: FakeElement): { getPropertyValue(name: string): string } {
    // Only an element that asks for env() in its padding gets the insets, and only while it is on the page.
    return {
      getPropertyValue: (name) => {
        const side = name.replace('padding-', '');
        const asked = el.style.cssText.includes(`${name}:env(safe-area-inset-${side}`);
        return asked && el.parent ? this.insets[side] ?? '0px' : '';
      },
    };
  }
  requestAnimationFrame(fn: () => void): number { return this.frames.push(fn); }
  cancelAnimationFrame(id: number): void { if (id) this.frames[id - 1] = () => undefined; }
  frame(): void { for (const fn of this.frames.splice(0)) fn(); }

  element(): FakeElement { return new FakeElement(this); }

  /** Dispatches along window capture, then the element, then window bubble. */
  pointer(type: string, id: number, on: FakeElement | FakeDocument, init: Init = {}): void {
    const e: FakeEvent = {
      type, target: on, pointerId: id, pointerType: 'touch', isPrimary: id === 1, button: 0,
      buttons: type === 'pointerup' ? 0 : 1, clientX: 10, clientY: 10, movementX: 999, movementY: 999, ...init,
    };
    this.run(e, true);
    on.run(e);
    this.run(e, false);
  }
  down(id: number, el: FakeElement, init: Init = {}): void {
    this.active.add(id);
    if ((init.pointerType ?? 'touch') === 'touch') this.captured.set(id, el); // implicit capture
    this.pointer('pointerdown', id, el, init);
  }
  move(id: number, el: FakeElement, clientX: number, clientY: number, init: Init = {}): void {
    this.pointer('pointermove', id, this.captured.get(id) ?? el, { clientX, clientY, ...init });
  }
  /** pointerup or pointercancel, then the lostpointercapture that follows it. */
  private leave(type: string, id: number, under: FakeElement, init: Init): void {
    const on = this.captured.get(id) ?? under;
    this.pointer(type, id, on, init);
    this.active.delete(id);
    if (this.captured.delete(id)) this.pointer('lostpointercapture', id, on, { clientX: 0, clientY: 0 });
  }
  lift(id: number, under: FakeElement, init: Init = {}): void { this.leave('pointerup', id, under, init); }
  cancel(id: number, under: FakeElement): void { this.leave('pointercancel', id, under, { clientX: 0, clientY: 0 }); }
  /** iOS Safari at its worst: the finger is gone and no event says so. */
  vanish(id: number): void {
    this.active.delete(id);
    this.captured.delete(id);
  }
  /** The element leaves the page: its fingers lose their capture, and only the document hears it. */
  removed(el: FakeElement): void {
    for (const [id, holder] of [...this.captured]) {
      if (holder !== el) continue;
      this.captured.delete(id);
      this.pointer('lostpointercapture', id, this.document);
    }
  }
}

const asElement = (el: FakeElement): HTMLElement => el as unknown as HTMLElement;
const asWindow = (b: Browser): Window => b as unknown as Window;
const asDocument = (d: FakeDocument): Document => d as unknown as Document;

const reported: string[] = [];
globalThis.reportError = (error: unknown) => { reported.push((error as Error).message); };
const takeReported = (): string[] => reported.splice(0);

/** Puts fake browser globals in place while `fn` runs. */
async function withGlobals(globals: Record<string, unknown>, fn: () => void | Promise<void>): Promise<void> {
  const before = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  try {
    await fn();
  } finally {
    for (const [key, old] of before) {
      if (old) Object.defineProperty(globalThis, key, old);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

const unhandled: unknown[] = [];
process.on('unhandledRejection', (error) => unhandled.push(error));

// ---------------------------------------------------------------- trackPointers

function tracked(over: Partial<TrackOptions> = {}) {
  const browser = new Browser();
  const el = browser.element();
  const log: string[] = [];
  const tracker = trackPointers(asElement(el), {
    down: (f) => { log.push(`down ${f.id}`); },
    end: (f, why) => { log.push(`${why} ${f.id}`); },
    ...over,
  });
  return { browser, el, log, tracker, take: () => log.splice(0) };
}

type Rig = { browser: Browser; el: FakeElement; tracker: Tracker };
/** Every way a finger can end, and what the game must be told when it comes first. */
const ENDINGS: Record<string, [PointerEnd, (r: Rig, id: number) => void]> = {
  up: ['up', (r, id) => r.browser.pointer('pointerup', id, r.el)],
  'up as browsers send it': ['up', (r, id) => r.browser.lift(id, r.el)],
  cancel: ['cancel', (r, id) => r.browser.pointer('pointercancel', id, r.el)],
  'cancel as browsers send it': ['cancel', (r, id) => r.browser.cancel(id, r.el)],
  'lost capture': ['lost', (r, id) => {
    r.browser.captured.delete(id);
    r.browser.pointer('lostpointercapture', id, r.el);
  }],
  'removed element': ['lost', (r) => r.browser.removed(r.el)],
  blur: ['blur', (r) => r.browser.emit('blur')],
  hidden: ['hidden', (r) => {
    r.browser.document.visibilityState = 'hidden';
    r.browser.document.emit('visibilitychange');
    r.browser.document.visibilityState = 'visible';
    r.browser.document.emit('visibilitychange');
  }],
  pagehide: ['hidden', (r) => r.browser.emit('pagehide')],
  orientationchange: ['cancel', (r) => r.browser.emit('orientationchange')],
  'screen.orientation change': ['cancel', (r) => r.browser.screen.orientation?.emit('change')],
  releaseAll: ['stopped', (r) => r.tracker.releaseAll()],
  dispose: ['stopped', (r) => r.tracker.dispose()],
};

// Every ordered pair, the same one twice included: one end, with the first reason.
for (const [firstName, [why, first]] of Object.entries(ENDINGS)) {
  for (const [secondName, [, second]] of Object.entries(ENDINGS)) {
    const name = `${firstName}, then ${secondName}`;
    const r = tracked();
    r.browser.down(1, r.el);
    first(r, 1);
    second(r, 1);
    assert.deepEqual(r.take(), ['down 1', `${why} 1`], name);
    assert.equal(r.tracker.fingers.size, 0, name);

    // The late finger stays ignored, and the next one works unless the tracker is gone.
    r.browser.pointer('pointermove', 1, r.el);
    r.browser.pointer('pointerup', 1, r.el);
    assert.deepEqual(r.take(), [], name);
    r.browser.down(2, r.el);
    r.browser.lift(2, r.el);
    const gone = firstName === 'dispose' || secondName === 'dispose';
    assert.deepEqual(r.take(), gone ? [] : ['down 2', 'up 2'], name);
  }
}

// Two fingers: one ends alone, then both are ended together. One end each, in every order.
for (const [oneName, [oneWhy, one]] of Object.entries(ENDINGS)) {
  if (['up', 'cancel', 'lost capture'].every((k) => !oneName.startsWith(k))) continue;
  for (const [allName, [allWhy, all]] of Object.entries(ENDINGS)) {
    const r = tracked();
    r.browser.down(1, r.el);
    r.browser.down(2, r.el);
    assert.deepEqual([...r.tracker.fingers.keys()], [1, 2]);
    one(r, 1);
    assert.deepEqual([...r.tracker.fingers.keys()], [2]);
    all(r, 2);
    assert.deepEqual(r.take(), ['down 1', 'down 2', `${oneWhy} 1`, `${allWhy} 2`], `${oneName}, then ${allName}`);
  }
}

// Two fingers on two elements do not touch each other.
{
  const browser = new Browser();
  const log: string[] = [];
  const make = (name: string) => {
    const el = browser.element();
    const tracker = trackPointers(asElement(el), {
      down: (f) => { log.push(`${name} down ${f.id}`); },
      move: (f) => { log.push(`${name} move ${f.id}`); },
      end: (f, why) => { log.push(`${name} ${why} ${f.id}`); },
    });
    return { el, tracker };
  };
  const left = make('left');
  const right = make('right');
  browser.down(1, left.el);
  browser.down(2, right.el);
  browser.move(1, left.el, 20, 20);
  left.tracker.releaseAll();
  browser.move(1, left.el, 30, 30);
  browser.move(2, right.el, 20, 20);
  browser.lift(1, left.el);
  browser.lift(2, right.el);
  assert.deepEqual(log, ['left down 1', 'right down 2', 'left move 1', 'left stopped 1', 'right move 2', 'right up 2']);
}

// Calling back into the tracker from `end`, for every way to end.
for (const [name, [why, end]] of Object.entries(ENDINGS)) {
  for (const reaction of ['releaseAll', 'dispose', 'new finger', 'throw'] as const) {
    const sizes: number[] = [];
    let reacted = false;
    const r = tracked({
      end: (f, reason) => {
        r.log.push(`${reason} ${f.id}`);
        sizes.push(r.tracker.fingers.size);
        if (reacted) return;
        reacted = true;
        if (reaction === 'releaseAll') r.tracker.releaseAll();
        if (reaction === 'dispose') r.tracker.dispose();
        if (reaction === 'new finger') r.browser.down(9, r.el);
        if (reaction === 'throw') throw new Error('game bug');
      },
    });
    r.browser.down(1, r.el);
    end(r, 1);
    const label = `${name} with ${reaction} in end`;
    assert.equal(sizes[0], 0, `${label}: state is cleared first`);
    if (reaction === 'new finger') {
      assert.deepEqual(takeReported(), []);
      if (name === 'dispose') {
        assert.deepEqual(r.take(), ['down 1', 'stopped 1'], label);
      } else {
        assert.deepEqual(r.take(), ['down 1', `${why} 1`, 'down 9'], label);
        assert.deepEqual([...r.tracker.fingers.keys()], [9], label);
        r.browser.lift(9, r.el);
        assert.deepEqual(r.take(), ['up 9'], label);
      }
      continue;
    }
    assert.deepEqual(r.take(), ['down 1', `${why} 1`], label);
    assert.deepEqual(takeReported(), reaction === 'throw' ? ['game bug'] : [], label);
  }
}

// Several fingers ended at once: a callback that throws, releases or disposes leaves none behind.
for (const name of ['blur', 'hidden', 'pagehide', 'orientationchange', 'releaseAll', 'dispose', 'removed element']) {
  const [why, end] = ENDINGS[name]!;
  for (const reaction of ['throw', 'releaseAll', 'dispose'] as const) {
    const r = tracked({
      end: (f, reason) => {
        r.log.push(`${reason} ${f.id}`);
        if (reaction === 'throw') throw new Error(`bug ${f.id}`);
        r.tracker[reaction]();
      },
    });
    for (const id of [1, 2, 3]) r.browser.down(id, r.el);
    r.take();
    end(r, 1);
    const ends = r.take();
    assert.deepEqual(ends.map((l) => l.split(' ')[1]).sort(), ['1', '2', '3'], `${name} with ${reaction}`);
    if (reaction === 'throw') assert.deepEqual(ends, [`${why} 1`, `${why} 2`, `${why} 3`]);
    assert.deepEqual(takeReported(), reaction === 'throw' ? ['bug 1', 'bug 2', 'bug 3'] : []);
  }
}

// Ending the finger from inside its own `down`: an accepted one still gets its end, a refused one none.
for (const act of ['releaseAll', 'dispose'] as const) {
  for (const accept of [true, false]) {
    const r = tracked({
      down: (f) => {
        r.log.push(`down ${f.id}`);
        r.tracker[act]();
        r.log.push('down returns');
        return accept;
      },
    });
    r.browser.down(1, r.el);
    r.browser.lift(1, r.el);
    assert.deepEqual(r.take(), ['down 1', 'down returns', ...(accept ? ['stopped 1'] : [])], `${act}, accept ${accept}`);
    assert.equal(r.tracker.fingers.size, 0);
  }
}

// A `down` that throws refuses its finger and leaves the others alone.
{
  const r = tracked({
    down: (f) => {
      assert.equal(r.tracker.fingers.has(f.id), false, 'a finger joins after down returns');
      if (f.id === 2) throw new Error('down bug');
    },
  });
  r.browser.down(1, r.el);
  r.browser.down(2, r.el);
  assert.deepEqual(takeReported(), ['down bug']);
  assert.deepEqual([...r.tracker.fingers.keys()], [1]);
  r.browser.lift(2, r.el);
  r.browser.lift(1, r.el);
  assert.deepEqual(r.take(), ['up 1']);
}
// A `move` that throws does not lose the finger.
{
  const r = tracked({ move: () => { throw new Error('move bug'); } });
  r.browser.down(1, r.el);
  r.browser.move(1, r.el, 20, 20);
  r.browser.lift(1, r.el);
  assert.deepEqual(takeReported(), ['move bug']);
  assert.deepEqual(r.take(), ['down 1', 'up 1']);
}

// A finger already down when tracking starts, or after releaseAll, is ignored until it lifts.
{
  const browser = new Browser();
  const el = browser.element();
  browser.down(1, el);
  const log: string[] = [];
  const tracker = trackPointers(asElement(el), {
    down: (f) => { log.push(`down ${f.id}`); },
    move: (f) => { log.push(`move ${f.id}`); },
    end: (f, why) => { log.push(`${why} ${f.id}`); },
  });
  browser.move(1, el, 20, 20);
  browser.lift(1, el);
  assert.deepEqual(log, []);
  browser.down(1, el);
  tracker.releaseAll();
  browser.move(1, el, 20, 20);
  browser.lift(1, el);
  browser.down(1, el);
  browser.move(1, el, 20, 20);
  assert.deepEqual(log, ['down 1', 'stopped 1', 'down 1', 'move 1']);
}
// The lift after releaseAll never reaches us, and a mouse keeps its id: the next press still counts.
for (const pointerType of ['mouse', 'touch']) {
  const r = tracked({ mouse: true });
  r.browser.down(1, r.el, { pointerType });
  r.tracker.releaseAll();
  r.browser.vanish(1);
  r.browser.down(1, r.el, { pointerType });
  r.browser.lift(1, r.el, { pointerType });
  assert.deepEqual(r.take(), ['down 1', 'stopped 1', 'down 1', 'up 1'], pointerType);
}

// Position is measured from the element where it is now; dx and dy are the finger's own movement.
{
  const seen: Array<Pick<Finger, 'startX' | 'startY' | 'x' | 'y' | 'dx' | 'dy'>> = [];
  const keep = ({ startX, startY, x, y, dx, dy }: Finger): void => { seen.push({ startX, startY, x, y, dx, dy }); };
  const r = tracked({ down: keep, move: keep, end: keep });
  r.el.box = { left: 100, top: 200, width: 100, height: 50 };
  r.browser.down(1, r.el, { clientX: 130, clientY: 220 });
  const finger = r.tracker.fingers.get(1);
  r.browser.move(1, r.el, 135, 218);
  r.el.box = { left: 90, top: 190, width: 100, height: 50 };
  r.browser.move(1, r.el, 136, 218);
  assert.equal(r.tracker.fingers.get(1), finger, 'one object per finger');
  r.browser.lift(1, r.el, { clientX: 138, clientY: 221 });
  assert.deepEqual(seen, [
    { startX: 30, startY: 20, x: 30, y: 20, dx: 0, dy: 0 },
    { startX: 30, startY: 20, x: 35, y: 18, dx: 5, dy: -2 },
    { startX: 30, startY: 20, x: 46, y: 28, dx: 1, dy: 0 },
    { startX: 30, startY: 20, x: 48, y: 31, dx: 2, dy: 3 },
  ]);
  // A cancel reports 0,0. The finger keeps its last real place.
  seen.length = 0;
  r.browser.down(2, r.el, { clientX: 100, clientY: 200 });
  r.browser.move(2, r.el, 110, 210);
  r.browser.cancel(2, r.el);
  assert.deepEqual(seen.at(-1), { startX: 10, startY: 10, x: 20, y: 20, dx: 0, dy: 0 });
}

// Which pointers count.
{
  const r = tracked();
  r.browser.down(1, r.el, { pointerType: 'mouse' });
  r.browser.down(2, r.el, { button: 2 });
  r.browser.down(3, r.el, { pointerType: 'pen', button: 5 });
  assert.deepEqual(r.take(), []);
  r.browser.down(4, r.el, { pointerType: 'pen' });
  assert.equal(r.tracker.fingers.get(4)?.type, 'pen');
  assert.deepEqual(r.take(), ['down 4']);

  const m = tracked({ mouse: true });
  m.browser.down(1, m.el, { pointerType: 'mouse', button: 2 });
  assert.deepEqual(m.take(), []);
  m.browser.down(1, m.el, { pointerType: 'mouse' });
  assert.equal(m.tracker.fingers.get(1)?.type, 'mouse');
  // The right button is still held, so letting go of the left one is only a move with other buttons.
  m.browser.move(1, m.el, 12, 12, { pointerType: 'mouse', buttons: 2 });
  assert.deepEqual(m.take(), ['down 1', 'up 1']);
  m.browser.lift(1, m.el, { pointerType: 'mouse' });
  assert.deepEqual(m.take(), []);
}

// Capture: taken for accepted fingers only, and the child a touch landed on may lose its own.
{
  const r = tracked({ down: (f) => f.id !== 2 });
  const child = r.browser.element();
  const land = (id: number): void => {
    r.browser.active.add(id);
    r.browser.captured.set(id, child);
    r.browser.pointer('pointerdown', id, r.el);
  };
  land(1);
  assert.equal(r.el.hasPointerCapture(1), true);
  r.browser.pointer('lostpointercapture', 1, child);
  assert.deepEqual(r.take(), [], 'the child lost it to us');
  land(2);
  assert.equal(child.hasPointerCapture(2), true, 'a refused finger keeps its capture');
  r.browser.lift(1, r.el);
  assert.deepEqual(r.take(), ['up 1']);
}
// setPointerCapture throws: the finger is still followed, also off the element.
{
  const r = tracked();
  r.browser.captureThrows = true;
  r.browser.down(1, r.el, { pointerType: 'pen' });
  const outside = r.browser.element();
  r.browser.move(1, outside, 300, 300);
  assert.equal(r.tracker.fingers.get(1)?.x, 300);
  r.browser.lift(1, outside);
  assert.deepEqual(r.take(), ['down 1', 'up 1']);
}
// A finger the browser dropped without an event ends when another lands, here or anywhere else.
for (const elsewhere of [false, true]) {
  const r = tracked();
  r.browser.down(1, r.el);
  r.browser.down(2, r.el);
  r.browser.vanish(1);
  r.browser.down(3, elsewhere ? r.browser.element() : r.el);
  assert.deepEqual(r.take(), ['down 1', 'down 2', 'lost 1', ...(elsewhere ? [] : ['down 3'])]);
  assert.equal(r.tracker.fingers.has(2), true, 'a finger that is still there stays');
}
// The same id lands again without having ended.
{
  const r = tracked();
  r.browser.down(1, r.el);
  r.browser.down(1, r.el);
  r.browser.lift(1, r.el);
  assert.deepEqual(r.take(), ['down 1', 'lost 1', 'down 1', 'up 1']);
}
// dispose leaves no listener anywhere, twice is harmless, and an old browser without screen.orientation works.
{
  const r = tracked();
  const { orientation } = r.browser.screen;
  r.tracker.dispose();
  r.tracker.dispose();
  for (const t of [r.browser, r.browser.document, r.el, orientation!]) assert.equal(t.listeners.length, 0);
  const old = new Browser();
  old.screen = {};
  trackPointers(asElement(old.element()), { down: () => undefined, end: () => undefined }).dispose();
}

// ---------------------------------------------------------------- holdButton

function held(withAbort = true, press: () => boolean | void = () => undefined) {
  const browser = new Browser();
  const el = browser.element();
  const log: string[] = [];
  const button = holdButton(asElement(el), {
    press: () => { log.push('press'); return press(); },
    release: () => { log.push('release'); },
    ...(withAbort ? { abort: (why: PointerEnd) => { log.push(`abort ${why}`); } } : {}),
  });
  const tracker = { fingers: new Map(), releaseAll: button.cancel, dispose: button.dispose };
  return { browser, el, log, button, tracker, take: () => log.splice(0) };
}

for (const [name, [why, end]] of Object.entries(ENDINGS)) {
  const r = held();
  r.browser.down(1, r.el);
  end(r, 1);
  end(r, 1);
  assert.deepEqual(r.take(), ['press', why === 'up' ? 'release' : `abort ${why}`], name);
  const plain = held(false);
  plain.browser.down(1, plain.el);
  end(plain, 1);
  assert.deepEqual(plain.take(), ['press', 'release'], `${name} without abort`);
}
// Two fingers on one button: the second is ignored, also after the first lifts.
{
  const r = held();
  r.browser.down(1, r.el);
  r.browser.down(2, r.el);
  r.browser.lift(2, r.el);
  assert.deepEqual(r.take(), ['press']);
  r.browser.down(3, r.el);
  r.browser.lift(1, r.el);
  r.browser.lift(3, r.el);
  assert.deepEqual(r.take(), ['release']);
}
// A new finger takes over a button whose old finger vanished.
{
  const r = held();
  r.browser.down(1, r.el);
  r.browser.vanish(1);
  r.browser.down(2, r.el);
  r.browser.lift(2, r.el);
  assert.deepEqual(r.take(), ['press', 'abort lost', 'press', 'release']);
}
// Refusal, the mouse, and cancel from inside press.
{
  const refused = held(true, () => false);
  refused.browser.down(1, refused.el);
  refused.button.cancel();
  refused.browser.lift(1, refused.el);
  assert.deepEqual(refused.take(), ['press']);

  const mouse = held();
  mouse.browser.down(1, mouse.el, { pointerType: 'mouse' });
  mouse.browser.lift(1, mouse.el, { pointerType: 'mouse' });
  assert.deepEqual(mouse.take(), ['press', 'release']);

  const paused = held(true, () => { paused.button.cancel(); });
  paused.browser.down(1, paused.el);
  paused.browser.lift(1, paused.el);
  assert.deepEqual(paused.take(), ['press', 'abort stopped']);
}

// ---------------------------------------------------------------- secondFingerTap

{
  const browser = new Browser();
  const el = browser.element();
  let taps = 0;
  const tap = secondFingerTap(asElement(el), () => { taps += 1; });
  const count = (): number => { const n = taps; taps = 0; return n; };

  browser.down(1, el);
  browser.lift(1, el);
  browser.down(5, el, { pointerType: 'mouse' });
  browser.lift(5, el, { pointerType: 'mouse' });
  assert.equal(count(), 0, 'the browser sends click for these');

  browser.down(1, browser.element());
  browser.down(2, el);
  assert.equal(count(), 0, 'not before it lifts');
  browser.lift(2, el);
  assert.equal(count(), 1);
  browser.down(2, el);
  browser.lift(2, el, { clientX: 140 });
  assert.equal(count(), 0, 'slid off the button');
  for (const stop of [() => browser.cancel(2, el), () => browser.emit('blur'), () => tap.cancel()]) {
    browser.down(2, el);
    stop();
    browser.lift(2, el);
  }
  assert.equal(count(), 0, 'taken away');
  tap.dispose();
  browser.down(2, el);
  browser.lift(2, el);
  assert.equal(count(), 0, 'disposed');
}

// ---------------------------------------------------------------- isTouchFirst, onInputKind

{
  const b = new Browser();
  assert.equal(isTouchFirst(asWindow(b)), true);
  b.coarse = false;
  assert.equal(isTouchFirst(asWindow(b)), false, 'a laptop with a touchscreen');
  b.coarse = true;
  b.navigator.maxTouchPoints = 0;
  assert.equal(isTouchFirst(asWindow(b)), false, 'a TV remote is coarse but not touch');
  b.matchMedia = undefined;
  assert.equal(isTouchFirst(asWindow(b)), false);
  b.navigator.maxTouchPoints = 5;
  assert.equal(isTouchFirst(asWindow(b)), true, 'no matchMedia');
}
{
  const b = new Browser();
  const pad = { mapping: 'standard', axes: [0, 0], buttons: [{ pressed: false }] };
  let pads: unknown[] = [];
  b.navigator.getGamepads = () => pads;
  const kinds: InputKind[] = [];
  const stop = onInputKind((kind) => { kinds.push(kind); }, asWindow(b));
  const take = (): InputKind[] => kinds.splice(0);
  const canvas = b.element();
  const key = (over: Init = {}): void => b.emit('keydown', { isTrusted: true, repeat: false, target: canvas, ...over });

  assert.deepEqual(take(), [], 'silent until the first press');
  b.pointer('pointerdown', 1, canvas);
  b.pointer('pointerdown', 1, canvas);
  b.pointer('pointerdown', 1, canvas, { pointerType: 'pen' });
  assert.deepEqual(take(), ['touch'], 'only when the kind changes');
  b.pointer('pointermove', 1, canvas, { pointerType: 'mouse' });
  assert.deepEqual(take(), []);
  b.pointer('pointerdown', 1, canvas, { pointerType: 'mouse' });
  key();
  assert.deepEqual(take(), ['mouse', 'keyboard']);
  b.pointer('pointerdown', 1, canvas);
  key({ isTrusted: false });
  key({ repeat: true });
  key({ target: new FakeElement(b, 'input') });
  key({ target: canvas, composedPath: () => [new FakeElement(b, 'textarea')] });
  key({ target: Object.assign(b.element(), { isContentEditable: true }) });
  assert.deepEqual(take(), ['touch'], 'made-up keys, repeats and typing do not count');

  assert.equal(b.frames.length, 0, 'no frame loop without a gamepad');
  pads = [null, pad];
  b.emit('gamepadconnected');
  b.frame();
  assert.deepEqual(take(), [], 'connecting is not a press');
  pad.buttons[0]!.pressed = true;
  b.frame();
  b.pointer('pointerdown', 1, canvas);
  b.frame();
  assert.deepEqual(take(), ['gamepad', 'touch'], 'a button that stays down is not pressed again');
  pad.buttons[0]!.pressed = false;
  b.frame();
  pad.axes[0] = 0.2;
  b.frame();
  assert.deepEqual(take(), [], 'stick drift');
  pad.axes[0] = -0.9;
  b.frame();
  assert.deepEqual(take(), ['gamepad']);
  pad.axes[0] = 0;
  pads = [null];
  b.frame();
  assert.equal(b.frames.length, 0, 'the loop ends with the last gamepad');
  pads = [pad];
  b.emit('gamepadconnected');
  b.pointer('pointerdown', 1, canvas);
  take();
  stop();
  stop();
  pad.buttons[0]!.pressed = true;
  b.frame();
  b.frame();
  b.pointer('pointerdown', 1, canvas, { pointerType: 'mouse' });
  key();
  assert.deepEqual(take(), []);
  assert.equal(b.listeners.length, 0);

  b.navigator.getGamepads = () => { throw new Error('SecurityError'); };
  onInputKind(() => undefined, asWindow(b))();
}

// ---------------------------------------------------------------- graphicsHint

{
  const at = (hash: string) => {
    const win = { location: { hash } };
    const hint = graphicsHint(win as Window);
    assert.equal(win.location.hash, hash, 'a reload must find the hint again');
    assert.equal(graphicsHint(win as Window), hint);
    return hint;
  };
  assert.equal(at('#t=abc.def&g=low'), 'low');
  assert.equal(at('#g=low'), 'low', 'after the SDK took the ticket');
  assert.equal(at('#g=high&t=abc.def'), 'high');
  for (const hash of ['', '#', '#t=abc.def', '#g=', '#g=LOW', '#g=medium', '#from=g=low']) assert.equal(at(hash), null, hash);
  assert.equal(graphicsHint(undefined), null, 'no window');
}

// ---------------------------------------------------------------- safe area

{
  const b = new Browser();
  const doc = asDocument(b.document);
  assert.deepEqual(safeAreaInsets(doc), { top: 0, right: 0, bottom: 0, left: 0 });
  b.insets = { top: '0px', right: '47px', bottom: '21px', left: '47.5px' };
  assert.deepEqual(safeAreaInsets(doc), { top: 0, right: 47, bottom: 21, left: 47.5 });
  assert.equal(b.document.made, 2);
  assert.equal(b.document.body.children.length, 0, 'cleaned up');
  b.getComputedStyle = () => { throw new Error('style'); };
  assert.throws(() => safeAreaInsets(doc));
  assert.equal(b.document.body.children.length, 0, 'cleaned up after a failure too');
}
{
  const b = new Browser();
  b.insets = { left: '47px' };
  const seen: number[][] = [];
  const stop = onSafeAreaChange((i) => { seen.push([i.left, i.right]); }, asWindow(b));
  b.emit('resize');
  assert.deepEqual(seen, [], 'nothing changed');
  b.insets = { right: '47px' };
  b.emit('orientationchange');
  b.emit('resize');
  assert.deepEqual(seen.splice(0), [[0, 47]]);
  // iOS announces the turn first and updates the values a moment later, with no other event.
  b.screen.orientation?.emit('change');
  b.insets = { left: '47px' };
  assert.deepEqual(seen, []);
  await sleep(400);
  assert.deepEqual(seen.splice(0), [[47, 0]]);
  b.emit('orientationchange');
  b.insets = {};
  stop();
  await sleep(400);
  assert.deepEqual(seen, [], 'no late call after stopping');
  assert.equal(b.listeners.length + b.screen.orientation!.listeners.length, 0);
}

// ---------------------------------------------------------------- rotatePrompt

{
  const b = new Browser();
  const turn = (width: number, height: number): void => {
    b.innerWidth = width;
    b.innerHeight = height;
    b.emit('resize');
    b.emit('orientationchange');
    b.media.emit('change');
  };
  const shown = (): FakeElement[] => b.document.body.children;
  await withGlobals({ window: b }, () => {
    const calls: boolean[] = [];
    const prompt = rotatePrompt({ want: 'landscape', text: '<b>Turn</b>', onChange: (blocked) => { calls.push(blocked); } });
    assert.equal(prompt.blocked, false);
    assert.deepEqual(calls, []);
    turn(400, 800);
    assert.equal(prompt.blocked, true);
    assert.deepEqual(calls, [true], 'once per change, whatever the number of events');
    assert.equal(shown().length, 1);
    assert.equal(shown()[0]!.textContent, '<b>Turn</b>', 'set as text, not HTML');
    assert.equal(shown()[0]!.attributes.role, 'alert');
    turn(800, 400);
    assert.deepEqual(calls, [true, false]);
    assert.equal(shown().length, 0);
    turn(400, 800);
    prompt.dispose();
    prompt.dispose();
    assert.equal(prompt.blocked, false);
    assert.equal(shown().length, 0);
    assert.deepEqual(calls, [true, false, true], 'dispose does not report');
    turn(800, 400);
    turn(400, 800);
    assert.equal(shown().length, 0);
    assert.equal(b.listeners.length + b.media.listeners.length, 0);

    // The game draws, starts blocked, and one of its callbacks throws.
    const drawn: boolean[] = [];
    const own = rotatePrompt({
      want: 'landscape', text: 'Turn',
      render: (show) => { drawn.push(show); throw new Error('render bug'); },
      onChange: (blocked) => { drawn.push(blocked); },
    });
    assert.deepEqual(drawn, [true, true]);
    assert.equal(shown().length, 0);
    own.dispose();
    assert.deepEqual(drawn, [true, true, false]);
    assert.deepEqual(takeReported(), ['render bug', 'render bug']);

    // A desktop is left alone unless the game asks. Portrait works too, and so does no matchMedia.
    b.coarse = false;
    const desktop = rotatePrompt({ want: 'landscape', text: 'Turn' });
    const always = rotatePrompt({ want: 'landscape', text: 'Turn', always: true });
    assert.deepEqual([desktop.blocked, always.blocked], [false, true]);
    desktop.dispose();
    always.dispose();
    b.matchMedia = undefined;
    const portrait = rotatePrompt({ want: 'portrait', text: 'Turn' });
    assert.equal(portrait.blocked, false);
    turn(800, 400);
    assert.equal(portrait.blocked, true);
    portrait.dispose();
  });
}

// ---------------------------------------------------------------- fullscreen

/** A document with fullscreen under the standard names, the webkit names, or neither. */
function screenDocument(kind: 'standard' | 'webkit' | 'none', answer: 'yes' | 'no' | 'throws' | 'silent' = 'yes') {
  const doc = new Target() as Target & Record<string, unknown>;
  const root = {} as Record<string, unknown>;
  doc.documentElement = root;
  if (kind === 'none') return { doc, root };
  const prefix = kind === 'webkit' ? 'webkit' : '';
  const name = (s: string): string => (prefix ? prefix + s[0]!.toUpperCase() + s.slice(1) : s);
  doc[name('fullscreenEnabled')] = true;
  doc[name('fullscreenElement')] = null;
  const go = (to: () => unknown) => () => {
    if (answer === 'throws') throw new TypeError('no');
    const settle = (): void => {
      if (answer === 'yes') doc[name('fullscreenElement')] = to();
      if (answer !== 'silent') doc.emit(`${prefix}fullscreen${answer === 'yes' ? 'change' : 'error'}`);
    };
    if (kind === 'webkit') {
      setTimeout(settle);
      return undefined;
    }
    settle();
    return answer === 'yes' ? Promise.resolve() : Promise.reject(new TypeError('no'));
  };
  root[name('requestFullscreen')] = function request(this: unknown) { return go(() => this)(); };
  doc[name('exitFullscreen')] = go(() => null);
  return { doc, root };
}

for (const kind of ['standard', 'webkit'] as const) {
  const { doc } = screenDocument(kind);
  await withGlobals({ document: doc }, async () => {
    const seen: boolean[] = [];
    const stop = fullscreen.onChange((on) => { seen.push(on); });
    assert.equal(fullscreen.available(), true, kind);
    assert.equal(fullscreen.active(), false);
    assert.equal(await fullscreen.toggle(), 'entered');
    assert.equal(fullscreen.active(), true);
    doc.emit('webkitfullscreenchange'); // a browser with both names sends both
    assert.equal(await fullscreen.toggle(), 'left');
    assert.deepEqual(seen, [true, false]);
    stop();
    assert.equal(doc.listeners.length, 0, `${kind} leaves no listener`);
  });
}
for (const [kind, answer] of [['standard', 'no'], ['standard', 'throws'], ['webkit', 'no'], ['webkit', 'throws'], ['webkit', 'silent']] as const) {
  const { doc } = screenDocument(kind, answer);
  await withGlobals({ document: doc }, async () => {
    assert.equal(await fullscreen.toggle(), 'refused', `${kind} ${answer}`);
    assert.equal(doc.listeners.length, 0);
  });
}
// iPhone Safari has no element fullscreen; an iframe without permission has it but may not use it.
{
  const { doc } = screenDocument('none');
  await withGlobals({ document: doc }, async () => {
    assert.equal(fullscreen.available(), false);
    assert.equal(fullscreen.active(), false);
    assert.equal(await fullscreen.toggle(), 'unsupported');
  });
  const framed = screenDocument('standard').doc;
  framed.fullscreenEnabled = false;
  await withGlobals({ document: framed }, async () => {
    assert.equal(fullscreen.available(), false);
    assert.equal(await fullscreen.toggle(), 'unsupported');
  });
}

// ---------------------------------------------------------------- keepAwake

class FakeLock {
  released = false;
  releases = 0;
  async release(): Promise<void> {
    this.releases += 1;
    this.released = true;
  }
}

function wakeNavigator() {
  const locks: FakeLock[] = [];
  const waiting: Array<{ yes(): void; no(): void }> = [];
  const wakeLock = {
    request: () => new Promise((resolve, reject) => {
      waiting.push({
        yes: () => { const lock = new FakeLock(); locks.push(lock); resolve(lock); },
        no: () => reject(new Error('NotAllowedError')),
      });
    }),
  };
  return { navigator: { wakeLock }, locks, waiting, held: () => locks.filter((l) => !l.released).length };
}
const settle = (): Promise<void> => sleep(0);

{
  const doc = Object.assign(new Target(), { visibilityState: 'visible' });
  const show = (state: string): void => { doc.visibilityState = state; doc.emit('visibilitychange'); };

  // Held, taken back while hidden, asked for again on return, released.
  let w = wakeNavigator();
  await withGlobals({ document: doc, navigator: w.navigator }, async () => {
    const awake = keepAwake();
    assert.equal(w.waiting.length, 1, 'asked at once, inside the tap');
    w.waiting[0]!.yes();
    assert.equal(await awake.active(), true);
    show('visible');
    await settle();
    assert.equal(w.waiting.length, 1, 'no second request while held');
    w.locks[0]!.released = true;
    show('hidden');
    assert.equal(await awake.active(), false);
    assert.equal(w.waiting.length, 1, 'not while hidden');
    show('visible');
    await settle();
    w.waiting[1]!.yes();
    assert.equal(await awake.active(), true);
    awake.release();
    awake.release();
    assert.equal(w.held(), 0);
    assert.equal(await awake.active(), false);
    show('visible');
    await settle();
    assert.equal(w.waiting.length, 2, 'not after release');
    assert.equal(doc.listeners.length, 0);
  });

  // release during a pending request leaves no lock held.
  w = wakeNavigator();
  await withGlobals({ document: doc, navigator: w.navigator }, async () => {
    const awake = keepAwake();
    awake.release();
    w.waiting[0]!.yes();
    assert.equal(await awake.active(), false);
    assert.equal(w.locks.length, 1);
    assert.equal(w.held(), 0);
  });

  // The page returns while the old request is still pending, and that one is then refused.
  w = wakeNavigator();
  await withGlobals({ document: doc, navigator: w.navigator }, async () => {
    const awake = keepAwake();
    show('visible');
    w.waiting[0]!.no();
    await settle();
    assert.equal(w.waiting.length, 2);
    w.waiting[1]!.yes();
    assert.equal(await awake.active(), true);
    awake.release();
    assert.equal(w.held(), 0);
  });

  // Unsupported, or the lock refuses to be released.
  await withGlobals({ document: doc, navigator: {} }, async () => {
    const awake = keepAwake();
    assert.equal(await awake.active(), false);
    awake.release();
  });
  w = wakeNavigator();
  await withGlobals({ document: doc, navigator: w.navigator }, async () => {
    const awake = keepAwake();
    w.waiting[0]!.yes();
    await awake.active();
    w.locks[0]!.release = () => Promise.reject(new Error('gone'));
    awake.release();
    await settle();
  });
}

await settle();
assert.deepEqual(unhandled, []);
assert.deepEqual(reported, []);
console.log('hub-sdk touch ok');
