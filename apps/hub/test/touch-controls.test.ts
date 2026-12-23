// Touch controls: the stick and camera maths, then the real createTouchControls on a small fake page
// with several fingers. The page sends what a phone sends: pointer events, then touchend, then (for
// a lone finger, unless touchend was cancelled) mouse events and a click on whatever is there by then.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mock } from 'node:test';
import { MOVEMENT } from '../src/core/movement';

// Node cannot load the stylesheet that the module imports.
registerHooks({
  load: (url, context, next) => (url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context)),
});
const { TOUCH_TUNING, createTouchControls, isPlayKey, lookRate, readStick, stickReach, touchPrompt, trailCentre, zoneFor } = await import('../src/core/touch-controls');

const near = (actual: number, expected: number, message?: string): void =>
  assert.ok(Math.abs(actual - expected) < 1e-6, `${message ?? 'near'}: ${actual} is not ${expected}`);
const still = () => ({ forward: 0, strafe: 0, sprint: false, digitalForward: 0, digitalStrafe: 0 });

// ---------- Stick maths
{
  const out = still();
  const read = (dx: number, dy: number, reach = 100) => {
    readStick(dx, dy, reach, out);
    return { ...out };
  };
  assert.deepEqual(read(0, 0), still());
  assert.deepEqual(read(8, -8), still(), 'a trembling thumb stands still');
  assert.ok(read(0, -13).forward < 0.02, 'motion starts from nothing at the edge of the dead zone');

  // Halfway between the dead zone and the run edge is half the walking speed.
  near(read(0, -51).forward, 0.5, 'analogue');
  near(read(-51, 0).strafe, -0.5, 'left');
  near(read(0, 51).forward, -0.5, 'back');
  const diagonal = read(60, -60);
  near(diagonal.forward, diagonal.strafe, 'diagonal');
  near(Math.hypot(diagonal.forward, diagonal.strafe), (Math.hypot(60, 60) / 100 - 0.12) / 0.78, 'a diagonal is no faster');

  // Full walking speed just before the run, never more than 1, and no flicker around the edge.
  assert.deepEqual([read(0, -89).sprint, read(0, -89).forward > 0.98], [false, true]);
  assert.deepEqual([read(0, -91).sprint, read(0, -91).forward], [true, 1]);
  assert.equal(read(0, -85).sprint, true, 'still running a little inside the edge');
  assert.equal(read(0, -79).sprint, false);
  assert.equal(read(0, -85).sprint, false, 'and back to a walk needs the edge again');
  assert.equal(read(0, -500).forward, 1);
  // The physics scales walking by this length, so half a tilt is half the speed.
  assert.ok(Math.hypot(read(300, -400).forward, read(300, -400).strafe) <= 1 + 1e-9);
}

// ---------- Where a finger lands, how far it must go, and the trailing centre
{
  assert.equal(zoneFor(100, 390, false), 'stick');
  assert.equal(zoneFor(175, 390, false), 'stick');
  assert.equal(zoneFor(176, 390, false), 'look');
  assert.equal(zoneFor(100, 390, true), 'look', 'the stick is taken');

  assert.equal(stickReach(120, 600, 844), 56);
  assert.equal(stickReach(40, 600, 844), 40, 'a finger near the edge can still reach full tilt');
  assert.equal(stickReach(120, 800, 844), 44);
  assert.equal(stickReach(5, 840, 844), 32);

  const centre = { x: 100, y: 100 };
  trailCentre(centre, 160, 100, 70);
  assert.deepEqual(centre, { x: 100, y: 100 }, 'a little past the rim, it stays');
  trailCentre(centre, 300, 100, 70);
  near(centre.x, 230, 'trails');
  // Turning back: 75 px of travel is enough to walk the other way, not 200.
  const out = still();
  readStick(300 - 77 - centre.x, 0, 56, out);
  assert.ok(out.strafe < 0);
}

// ---------- Camera rate
{
  for (const width of [360, 390, 667]) near(lookRate(width).yaw * width, Math.PI, `half a turn across ${width}`);
  assert.ok(lookRate(844).yaw * 844 < Math.PI * 1.25, 'and roughly that on a long phone on its side');
  assert.ok(lookRate(390).yaw > MOVEMENT.mouseYaw * 4, 'a thumb has far less room than a mouse');
  near(lookRate(390).pitch / lookRate(390).yaw, MOVEMENT.mousePitch / MOVEMENT.mouseYaw);
}

// ---------- Prompts
{
  assert.equal(touchPrompt('Press E · Browse relic jobs'), 'Browse relic jobs');
  assert.equal(touchPrompt('Click to look  ·  Press E · Look closer'), 'Look closer');
  assert.equal(touchPrompt('Click to look  ·  Stand in the entrance to play NOBU'), 'Stand in the entrance to play NOBU');
  assert.equal(touchPrompt('Welcome to the plaza. Press Enter to chat.'), 'Welcome to the plaza. Tap Chat to talk.');
  assert.equal(touchPrompt('Press E to open'), 'Tap Use to open');
  assert.equal(touchPrompt(touchPrompt('Press E · Look closer')), 'Look closer', 'safe to apply twice');
  assert.equal(touchPrompt('Loading the bar…'), 'Loading the bar…');
}

// ---------- Which keys are a keyboard
{
  const key = (init: object) => isPlayKey({ isComposing: false, keyCode: 0, target: { tagName: 'BODY' }, ...init } as unknown as KeyboardEvent);
  for (const name of ['w', 'W', ' ', '1', 'ArrowUp', 'Enter', 'Escape', 'Shift']) assert.equal(key({ key: name }), true, name);
  for (const name of ['Tab', 'Unidentified', 'AudioVolumeUp', 'MediaPlayPause', 'GoBack']) assert.equal(key({ key: name }), false, name);
  assert.equal(key({ key: 'a', target: { tagName: 'INPUT' } }), false, 'typing');
  assert.equal(key({ key: 'Enter', target: { tagName: 'DIV', isContentEditable: true } }), false);
  assert.equal(key({ key: 'a', keyCode: 229 }), false, 'Android sends 229 for most keys');
  assert.equal(key({ key: 'a', isComposing: true }), false);
}

// ---------- A small page
type Handler = (event: FakeEvent) => void;
interface FakeEvent {
  type: string;
  target: unknown;
  timeStamp: number;
  cancelable: boolean;
  defaultPrevented: boolean;
  preventDefault(): void;
  [extra: string]: unknown;
}

class Target {
  private handlers: { type: string; run: Handler; capture: boolean }[] = [];
  addEventListener(type: string, run: Handler, how?: { capture?: boolean }): void {
    this.handlers.push({ type, run, capture: how?.capture === true });
  }
  removeEventListener(type: string, run: Handler, how?: { capture?: boolean }): void {
    this.handlers = this.handlers.filter((h) => !(h.type === type && h.run === run && h.capture === (how?.capture === true)));
  }
  run(event: FakeEvent, capture: boolean): void {
    for (const h of [...this.handlers]) if (h.type === event.type && h.capture === capture) h.run(event);
  }
  get listening(): number {
    return this.handlers.length;
  }
}

let doc!: FakeDocument;
let win!: FakeWindow;
let clock = 10_000;

class FakeElement extends Target {
  parent: FakeElement | null = null;
  children: FakeElement[] = [];
  hidden = false;
  textContent = '';
  innerHTML = '';
  type = '';
  className = '';
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  box = { left: 0, top: 0, width: 0, height: 0 };
  private readonly captured = new Set<number>();
  readonly classList = {
    add: (name: string) => this.classList.toggle(name, true),
    remove: (name: string) => this.classList.toggle(name, false),
    contains: (name: string) => this.className.split(' ').includes(name),
    toggle: (name: string, on: boolean) => {
      this.className = [...this.className.split(' ').filter((c) => c && c !== name), ...(on ? [name] : [])].join(' ');
    },
  };
  constructor(readonly tagName: string) { super(); }
  get ownerDocument(): FakeDocument { return doc; }
  get clientWidth(): number { return this.box.width; }
  get clientHeight(): number { return this.box.height; }
  get offsetLeft(): number { return this.box.left; }
  get offsetTop(): number { return this.box.top; }
  get offsetWidth(): number { return this.box.width; }
  get offsetHeight(): number { return this.box.height; }
  get visible(): boolean { return !this.hidden && (this.parent?.visible ?? true); }
  setAttribute(name: string, value: string): void { this.attributes.set(name, value); }
  getBoundingClientRect() { return { ...this.box, right: this.box.left + this.box.width, bottom: this.box.top + this.box.height }; }
  append(...nodes: FakeElement[]): void { for (const node of nodes) { node.parent = this; this.children.push(node); } }
  prepend(node: FakeElement): void { node.parent = this; this.children.unshift(node); }
  remove(): void { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; }
  contains(node: FakeElement | null): boolean { return node !== null && (node === this || this.contains(node.parent)); }
  find(name: string): FakeElement {
    const found = this.search(name);
    assert.ok(found, `no .${name}`);
    return found;
  }
  search(name: string): FakeElement | null {
    if (this.classList.contains(name)) return this;
    for (const child of this.children) {
      const found = child.search(name);
      if (found) return found;
    }
    return null;
  }
  setPointerCapture(id: number): void { this.captured.add(id); }
  hasPointerCapture(id: number): boolean { return this.captured.has(id); }
  focus(): void { doc.activeElement = this; }
  blur(): void { if (doc.activeElement === this) doc.activeElement = doc.body; }
}

class FakeDocument extends Target {
  visibilityState = 'visible';
  readonly body = new FakeElement('BODY');
  readonly documentElement = new FakeElement('HTML');
  activeElement: FakeElement = this.body;
  get defaultView(): FakeWindow { return win; }
  createElement(tag: string): FakeElement { return new FakeElement(tag.toUpperCase()); }
}

class FakeWindow extends Target {
  readonly screen = { orientation: new Target() };
  readonly navigator: { maxTouchPoints: number };
  constructor(private readonly coarse: boolean) {
    super();
    this.navigator = { maxTouchPoints: coarse ? 5 : 0 };
  }
  matchMedia() { return { matches: this.coarse }; }
}

function send(target: Target, type: string, init: Record<string, unknown> = {}): FakeEvent {
  const event: FakeEvent = {
    type, target, timeStamp: clock, cancelable: true, defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; }, ...init,
  };
  if (target !== win) win.run(event, true);
  for (let at: Target | null = target; at; at = at instanceof FakeElement ? at.parent : null) {
    at.run(event, true);
    at.run(event, false);
  }
  if (target !== win) win.run(event, false);
  return event;
}

let fingersDown = 0;
let lastId = 0;

function setUp(size: { width: number; height: number; notch?: number }, coarse = true) {
  doc = new FakeDocument();
  win = new FakeWindow(coarse);
  fingersDown = 0;
  Object.assign(globalThis, { document: doc, window: win });
  const canvas = new FakeElement('CANVAS');
  canvas.box = { left: 0, top: 0, width: size.width, height: size.height };
  const hud = new FakeElement('DIV');
  const card = new FakeElement('DIV');
  hud.append(card);

  const log: string[] = [];
  const state = {
    menuOpen: false, chatOpen: false, typing: false,
    yaw: 0, pitch: 0,
    usable: null as { label: string; run(): void } | null,
  };
  const controls = createTouchControls({
    canvas: canvas as unknown as HTMLCanvasElement,
    hud: hud as unknown as HTMLElement,
    blocked: () => state.menuOpen || state.chatOpen || doc.activeElement.tagName === 'INPUT',
    look: (yaw, pitch) => { state.yaw += yaw; state.pitch += pitch; },
    jump: () => log.push('jump'),
    use: () => state.usable,
    chat: () => { log.push('chat'); state.chatOpen = true; },
    menu: () => { log.push('menu'); state.menuOpen = true; },
    emote: (id) => log.push(`emote ${id}`),
    chatOpen: () => state.chatOpen,
    closeChat: () => { log.push('close chat'); state.chatOpen = false; },
    onActive: (on) => log.push(on ? 'touch on' : 'touch off'),
  });
  const root = hud.find('touch');
  const notch = size.notch ?? 0;
  root.box = { left: notch, top: 0, width: size.width - 2 * notch, height: size.height };
  const place = (name: string, left: number, top: number, width = 48, height = 48): FakeElement => {
    const button = root.find(name);
    button.box = { left, top, width, height };
    return button;
  };
  const buttons = {
    use: place('touch-use', 180, 480, 156, 56),
    jump: place('touch-jump', 264, 544, 72, 72),
    emotes: place('touch-emotes-btn', 160, 80),
    chat: place('touch-chat', 224, 80),
    menu: place('touch-menu', 288, 80),
  };
  const choices = root.find('touch-choices');
  choices.children.forEach((choice, i) => { choice.box = { left: 120 + i * 80, top: 144, width: 64, height: 48 }; });
  /** Anything else a click could land on. Later ones are on top. */
  const panels: FakeElement[] = [];

  function elementAt(x: number, y: number): FakeElement {
    const all = [...panels, ...choices.children, ...Object.values(buttons)];
    return all.find((el) => el.visible && x >= el.box.left && x <= el.box.left + el.box.width && y >= el.box.top && y <= el.box.top + el.box.height) ?? canvas;
  }

  /** A finger lands. `on` skips the search for what is there. */
  function touch(x: number, y: number, on: FakeElement = elementAt(x, y)) {
    const id = ++lastId;
    const alone = fingersDown === 0;
    fingersDown += 1;
    const at = { x, y };
    const pointer = (type: string) => send(on, type, { pointerId: id, pointerType: 'touch', isPrimary: alone, button: 0, buttons: 1, clientX: at.x, clientY: at.y });
    pointer('pointerdown');
    return {
      move(dx: number, dy: number, ms = 16) {
        clock += ms;
        at.x += dx;
        at.y += dy;
        pointer('pointermove');
      },
      up() {
        clock += 40;
        fingersDown -= 1;
        pointer('pointerup');
        const lift = { changedTouches: [{ clientX: at.x, clientY: at.y }], touches: { length: fingersDown } };
        if (send(on, 'touchend', lift).defaultPrevented || !alone) return;
        for (const type of ['mousedown', 'mouseup', 'click']) send(elementAt(at.x, at.y), type, { button: 0 });
      },
      cancel() {
        fingersDown -= 1;
        pointer('pointercancel');
        send(on, 'touchcancel', { changedTouches: [], touches: { length: fingersDown } });
      },
    };
  }
  const tap = (button: FakeElement): void => touch(button.box.left + 10, button.box.top + 10, button).up();
  const press = (key: string, target: Target = doc.body, init: object = {}) => send(target, 'keydown', { key, code: key, keyCode: 65, isComposing: false, ...init });
  const mouse = (target: Target = canvas) => send(target, 'pointerdown', { pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: 300, clientY: 300 });
  const tookOut = (): string[] => log.splice(0);
  return { controls, canvas, hud, card, root, buttons, choices, panels, state, touch, tap, press, mouse, log, tookOut };
}

const portrait = { width: 360, height: 640 };

// Walking, looking, jumping and using at the same time, each with its own finger.
{
  const page = setUp(portrait);
  page.state.usable = { label: 'Press E · Browse relic jobs', run: () => page.log.push('used') };
  assert.equal(page.controls.active, true);
  assert.equal(page.root.visible, false, 'nothing is shown before the first frame');
  page.controls.frame();
  assert.equal(page.root.visible, true);
  assert.equal(page.hud.children[0], page.root, 'cards and dialogs are drawn over it');

  const walk = page.touch(80, 500);
  assert.equal(page.root.find('touch-stick').visible, true);
  assert.deepEqual(page.controls.frame(), still(), 'landing alone does not walk');
  walk.move(0, -56);
  const look = page.touch(250, 300);
  look.move(36, 0);
  assert.deepEqual(page.controls.frame(), { ...still(), forward: 1, sprint: true });
  near(page.state.yaw, Math.PI / 10, 'a tenth of the width is 18 degrees');
  near(page.state.pitch, 0);

  page.tap(page.buttons.jump);
  page.tap(page.buttons.use);
  assert.deepEqual(page.tookOut(), ['jump', 'used']);
  look.move(0, 10);
  assert.ok(page.state.pitch > 0, 'dragging down turns the way the mouse does');
  assert.equal(page.controls.frame().forward, 1, 'still walking');
  assert.equal(page.controls.frame(), page.controls.frame(), 'the same object every frame');

  // The stick lifts. The finger that looks keeps looking, and does not become the stick.
  walk.up();
  assert.equal(page.root.find('touch-stick').visible, false);
  look.move(-200, 0);
  assert.deepEqual(page.controls.frame(), still());
  look.up();
  assert.deepEqual(page.tookOut(), []);
}

// A second finger on the left looks, and does not become the stick when the first one lifts.
{
  const page = setUp(portrait);
  page.controls.frame();
  const first = page.touch(60, 500);
  first.move(0, -30);
  const second = page.touch(130, 400);
  second.move(20, 0);
  assert.ok(page.state.yaw > 0);
  const walking = page.controls.frame().forward;
  assert.ok(walking > 0.4 && walking < 0.6, `about half speed: ${walking}`);
  first.up();
  second.move(0, -60);
  assert.deepEqual(page.controls.frame(), still());
  const third = page.touch(60, 500);
  third.move(0, -30);
  near(page.controls.frame().forward, walking, 'a new finger is a new stick');
}

// Two fingers on the camera: one of them turns it, and the other takes over when that one rests.
{
  const page = setUp(portrait);
  page.controls.frame();
  const one = page.touch(200, 300);
  const two = page.touch(300, 300);
  for (let i = 0; i < 10; i += 1) {
    one.move(3, 0, 8);
    two.move(3, 0, 8);
  }
  near(page.state.yaw, 30 * lookRate(360).yaw, 'not twice as fast');
  for (let i = 0; i < 10; i += 1) {
    one.move(3, 0, 8);
    two.move(-3, 0, 8);
  }
  near(page.state.yaw, 60 * lookRate(360).yaw, 'and not pulled both ways');
  clock += 250;
  two.move(-10, 0);
  near(page.state.yaw, 50 * lookRate(360).yaw, 'the first finger rests: the second turns, without a jump');
  two.up();
  one.move(5, 0);
  near(page.state.yaw, 55 * lookRate(360).yaw, 'and hands back at once when it lifts');
}

// A menu opens mid-drag. The fingers still down stay ignored after it closes, until they land again.
{
  const page = setUp(portrait);
  page.controls.frame();
  const walk = page.touch(80, 500);
  const look = page.touch(250, 300);
  walk.move(0, -56);
  look.move(10, 0);
  assert.equal(page.controls.frame().forward, 1);
  const { yaw } = page.state;
  page.state.menuOpen = true;
  look.move(10, 0);
  assert.equal(page.state.yaw, yaw, 'blocked at once, not at the next frame');
  assert.deepEqual(page.controls.frame(), still());
  assert.equal(page.root.visible, false);
  // Landing on the canvas beside the menu does nothing either.
  const during = page.touch(80, 400);
  page.state.menuOpen = false;
  page.controls.frame();
  walk.move(0, -20);
  look.move(20, 0);
  during.move(0, -56);
  assert.deepEqual(page.controls.frame(), still());
  assert.equal(page.state.yaw, yaw);
  for (const finger of [walk, look, during]) finger.up();
  page.touch(80, 500).move(0, -56);
  assert.equal(page.controls.frame().forward, 1);
}

// Everything that takes a finger away stops the walk.
{
  const interruptions: [string, (page: ReturnType<typeof setUp>, finger: ReturnType<ReturnType<typeof setUp>['touch']>) => void][] = [
    ['pointercancel', (_page, finger) => finger.cancel()],
    ['blur', () => send(win, 'blur')],
    ['page hidden', () => { doc.visibilityState = 'hidden'; doc.run({ type: 'visibilitychange' } as FakeEvent, false); }],
    ['rotation', () => send(win, 'orientationchange')],
    ['releaseAll', (page) => page.controls.releaseAll()],
    ['a controller', (page) => page.controls.padUsed()],
    ['a key', (page) => page.press('w')],
  ];
  for (const [name, interrupt] of interruptions) {
    const page = setUp(portrait);
    page.controls.frame();
    const walk = page.touch(80, 500);
    walk.move(0, -56);
    assert.equal(page.controls.frame().forward, 1);
    interrupt(page, walk);
    assert.deepEqual(page.controls.frame(), still(), name);
    walk.move(0, -10);
    assert.deepEqual(page.controls.frame(), still(), `${name}: the same finger does not start again`);
  }
}

// The base stays inside the safe area, and the centre is still where the finger landed.
{
  const page = setUp({ width: 844, height: 390, notch: 59 });
  page.controls.frame();
  const walk = page.touch(70, 380);
  assert.deepEqual(page.controls.frame(), still(), 'no walking from being moved inwards');
  assert.equal(page.root.find('touch-stick').style.transform, 'translate(64.0px, 326.0px)');
  walk.move(0, -40);
  assert.equal(page.controls.frame().forward, 1);
}

// Last device wins. Typing and the mouse events that follow a touch are not a new device.
{
  const page = setUp(portrait);
  page.controls.frame();
  const field = new FakeElement('INPUT');
  page.press('a', field);
  page.press('Enter', field);
  page.press('Unidentified', doc.body, { keyCode: 229 });
  page.press('Tab');
  page.press('Enter', page.buttons.jump);
  doc.documentElement.dataset.keyboard = 'open';
  page.press('Enter');
  delete doc.documentElement.dataset.keyboard;
  assert.equal(page.controls.active, true);

  page.press('w');
  assert.equal(page.controls.active, false);
  assert.equal(page.root.visible, false);
  assert.deepEqual(page.tookOut(), ['touch off']);
  // The touch that brings them back already walks.
  const walk = page.touch(80, 500);
  walk.move(0, -56);
  assert.equal(page.controls.frame().forward, 1);
  assert.deepEqual(page.tookOut(), ['touch on']);
  walk.up();

  page.mouse();
  assert.equal(page.controls.active, true, 'a mouse press straight after a touch is the touch');
  send(page.canvas, 'mousedown', { button: 0 });
  clock += 2000;
  send(page.canvas, 'pointermove', { pointerId: 1, pointerType: 'mouse', clientX: 5, clientY: 5 });
  assert.equal(page.controls.active, true, 'moving a mouse is not using it');
  page.mouse(page.buttons.menu);
  assert.equal(page.controls.active, true, 'nor is clicking one of these buttons');
  page.mouse();
  assert.equal(page.controls.active, false);
  page.controls.padUsed();
  assert.deepEqual(page.tookOut(), ['touch off'], 'only changes are reported');

  const desktop = setUp({ width: 1280, height: 800 }, false);
  desktop.controls.frame();
  assert.deepEqual([desktop.controls.active, desktop.root.visible], [false, false]);
}

// A computer with a touch screen. The touch layout moves the buttons of a menu or a card, so it waits
// until the finger on one has lifted and its click has landed.
{
  mock.timers.enable({ apis: ['setTimeout'] });
  const open = (menuOpen: boolean) => {
    const page = setUp({ width: 1280, height: 800 }, false);
    const button = new FakeElement('BUTTON');
    button.box = { left: 600, top: 300, width: 80, height: 40 };
    button.addEventListener('click', () => page.log.push('click'));
    page.panels.push(button);
    page.state.menuOpen = menuOpen;
    page.controls.frame();
    return { ...page, button };
  };
  for (const menuOpen of [true, false]) {
    const page = open(menuOpen);
    const finger = page.touch(610, 310);
    mock.timers.tick(5000);
    assert.deepEqual(page.tookOut(), [], 'not under the finger');
    finger.up();
    assert.deepEqual(page.tookOut(), ['click'], 'nor before the click');
    mock.timers.tick(1);
    assert.deepEqual(page.tookOut(), ['touch on'], menuOpen ? 'a menu' : 'a card');
  }
  // Scrolling a menu ends without a click, and the last of two fingers is the one that counts.
  {
    const page = open(true);
    page.button.addEventListener('touchend', (event) => event.preventDefault());
    const first = page.touch(610, 310);
    const second = page.touch(620, 320);
    first.up();
    mock.timers.tick(5000);
    assert.equal(page.controls.active, false, 'a finger is still down');
    second.up();
    mock.timers.tick(TOUCH_TUNING.clickWithinMs - 1);
    assert.equal(page.controls.active, false, 'the click may still come');
    const third = page.touch(610, 310);
    mock.timers.tick(5000);
    assert.equal(page.controls.active, false, 'and it waits for the next finger too');
    third.cancel();
    mock.timers.tick(TOUCH_TUNING.clickWithinMs);
    assert.deepEqual(page.tookOut(), ['touch on']);
  }
  // Another device in the meantime is the last one used. So is the plaza, which has nothing to move.
  {
    const page = open(true);
    page.touch(610, 310).cancel();
    page.press('w');
    mock.timers.tick(5000);
    assert.equal(page.controls.active, false);
    const finger = page.touch(610, 310);
    page.state.menuOpen = false;
    page.touch(80, 500);
    assert.equal(page.controls.active, true);
    finger.up();
    mock.timers.tick(5000);
    assert.deepEqual(page.tookOut().filter((line) => line !== 'click'), ['touch on'], 'once');
  }
  mock.timers.reset();
}

// An open chat box closes on a tap, and that finger does not walk. Any other field lets go of the focus.
{
  const page = setUp(portrait);
  page.state.chatOpen = true;
  page.controls.frame();
  const finger = page.touch(80, 500);
  finger.move(0, -56);
  assert.deepEqual(page.tookOut(), ['close chat']);
  assert.deepEqual(page.controls.frame(), still());
  // The Chat button is now where this finger lifts. It must not open the box again.
  page.buttons.chat.box = { left: 60, top: 420, width: 48, height: 48 };
  finger.up();
  assert.deepEqual(page.tookOut(), []);

  const field = new FakeElement('INPUT');
  field.focus();
  page.controls.frame();
  assert.equal(page.root.visible, false);
  page.touch(80, 500).up();
  assert.equal(doc.activeElement, doc.body);
  page.controls.frame();
  assert.equal(page.root.visible, true);
}

// Jump: on the press, once, for a finger, a mouse and a screen reader.
{
  const page = setUp(portrait);
  page.controls.frame();
  const { jump } = page.buttons;
  const finger = page.touch(280, 560);
  assert.deepEqual(page.tookOut(), ['jump']);
  assert.equal(jump.classList.contains('down'), true);
  finger.up();
  assert.deepEqual(page.tookOut(), [], 'not again on the lift');
  assert.equal(jump.classList.contains('down'), false);

  send(jump, 'click');
  assert.deepEqual(page.tookOut(), ['jump'], 'a click with no pointer');
  clock += 2000;
  page.mouse(jump);
  send(jump, 'pointerup', { pointerId: 1, pointerType: 'mouse', button: 0, buttons: 0, clientX: 280, clientY: 560 });
  send(jump, 'click');
  assert.deepEqual(page.tookOut(), ['jump']);

  page.state.menuOpen = true;
  page.touch(280, 560, jump).up();
  assert.deepEqual(page.tookOut(), [], 'nothing while blocked');
}

// Use: once per press, on the lift, for any finger. What it opens gets no click from the same touch.
{
  const page = setUp(portrait);
  const { use } = page.buttons;
  page.controls.frame();
  assert.equal(use.visible, false);

  const panel = new FakeElement('DIV');
  panel.box = { left: 0, top: 0, width: 360, height: 640 };
  panel.hidden = true;
  panel.addEventListener('click', () => page.log.push('clicked the panel'));
  panel.addEventListener('mousedown', () => page.log.push('pressed the panel'));
  page.panels.push(panel);
  page.state.usable = { label: 'Press E · Browse relic jobs', run: () => { page.log.push('used'); panel.hidden = false; page.state.menuOpen = true; } };
  const close = (): void => { panel.hidden = true; page.state.menuOpen = false; page.controls.frame(); };
  page.controls.frame();
  assert.equal(use.visible, true);
  assert.equal(use.find('touch-use-text').textContent, 'Browse relic jobs');

  const finger = page.touch(200, 500);
  page.controls.frame();
  assert.deepEqual(page.tookOut(), [], 'not on the press');
  finger.up();
  assert.deepEqual(page.tookOut(), ['used']);
  close();

  // A screen reader or a keyboard sends only a click, and the touch above must not swallow it.
  clock += 2000;
  send(use, 'click');
  assert.deepEqual(page.tookOut(), ['used']);
  close();

  // Two fingers on the button are one press, and so is a press while walking.
  clock += 2000;
  const a = page.touch(200, 500);
  const b = page.touch(210, 500);
  a.up();
  b.up();
  assert.deepEqual(page.tookOut(), ['used']);
  close();

  // Sliding off, being cancelled, and being interrupted all let go without using it.
  const off = page.touch(200, 500);
  off.move(-150, 0);
  off.up();
  page.touch(200, 500).cancel();
  const interrupted = page.touch(200, 500);
  page.state.menuOpen = true;
  page.controls.frame();
  close();
  interrupted.up();
  assert.deepEqual(page.tookOut(), []);

  // The player walked on: what is in front of them now is not what they pressed.
  const late = page.touch(200, 500);
  page.state.usable = { label: 'Press E · Look closer', run: () => page.log.push('looked') };
  page.controls.frame();
  assert.equal(use.find('touch-use-text').textContent, 'Look closer');
  late.up();
  const gone = page.touch(200, 500);
  page.state.usable = null;
  page.controls.frame();
  assert.equal(use.visible, false);
  gone.up();
  assert.deepEqual(page.tookOut(), []);
}

// Chat opens inside touchend with the mouse events cancelled, so its field keeps the focus it is given.
{
  const page = setUp(portrait);
  page.controls.frame();
  page.tap(page.buttons.chat);
  assert.deepEqual(page.tookOut(), ['chat']);
  page.controls.frame();
  assert.equal(page.root.visible, false);
  page.state.chatOpen = false;
  page.controls.frame();
  const walk = page.touch(80, 500);
  page.tap(page.buttons.menu);
  assert.deepEqual(page.tookOut(), ['menu'], 'also for a second finger, which gets no click');
  walk.up();
}

// Emotes: three choices, closed by choosing, by a tap anywhere else, and by a menu.
{
  const page = setUp(portrait);
  page.controls.frame();
  const { emotes } = page.buttons;
  assert.equal(page.choices.visible, false);
  assert.deepEqual(page.choices.children.map((choice) => choice.textContent), ['Wave', 'Dance', 'Cheer']);
  page.tap(emotes);
  assert.equal(page.choices.visible, true);
  assert.equal(emotes.attributes.get('aria-expanded'), 'true');
  page.tap(page.choices.children[1]);
  assert.deepEqual(page.tookOut(), ['emote dance']);
  assert.equal(page.choices.visible, false);

  page.tap(emotes);
  const walk = page.touch(80, 500);
  assert.equal(page.choices.visible, false);
  walk.move(0, -56);
  assert.equal(page.controls.frame().forward, 1, 'the tap that closes them can walk');
  walk.up();

  page.tap(emotes);
  page.tap(emotes);
  assert.equal(page.choices.visible, false);
  page.tap(emotes);
  page.state.menuOpen = true;
  page.controls.frame();
  page.state.menuOpen = false;
  page.controls.frame();
  assert.equal(page.choices.visible, false);
  assert.equal(emotes.attributes.get('aria-expanded'), 'false');
}

// Every button has a name and starts no form. The stick is left out for screen readers.
{
  const page = setUp(portrait);
  const names = Object.entries(page.buttons).filter(([name]) => name !== 'use').map(([, button]) => button.attributes.get('aria-label'));
  assert.deepEqual(names, ['Jump', 'Emotes', 'Chat', 'Menu']);
  assert.ok([...Object.values(page.buttons), ...page.choices.children].every((button) => button.type === 'button'));
  assert.equal(page.root.find('touch-stick').attributes.get('aria-hidden'), 'true');
}

// Disposing leaves nothing behind.
{
  const page = setUp(portrait);
  page.controls.frame();
  page.touch(80, 500).move(0, -56);
  page.controls.dispose();
  assert.equal(win.listening + doc.listening + page.canvas.listening, 0);
  assert.deepEqual(page.hud.children, [page.card]);
}

assert.ok(TOUCH_TUNING.stickZone > 0.4 && TOUCH_TUNING.stickZone < 0.5);
console.log('touch-controls ok');
