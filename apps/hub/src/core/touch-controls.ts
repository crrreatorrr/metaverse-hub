import { holdButton, isTouchFirst, trackPointers, type Finger } from '@metaverse/hub-sdk/touch';
import { EMOTES, type EmoteId } from '../emotes';
import { MOVEMENT } from './movement';
import './touch-controls.css';

/**
 * The plaza's touch controls: a stick wherever a finger lands on the left of the canvas, the camera
 * under any other finger, and buttons for the rest. Movement comes out in the controller's shape
 * (shell.ts `readPad`), so walking, running and the camera behave as they do with a pad.
 */

/** Same shape as the shell's PadMove. */
export interface TouchMove { forward: number; strafe: number; sprint: boolean; digitalForward: number; digitalStrafe: number }

export interface TouchControlsOptions {
  canvas: HTMLCanvasElement;
  hud: HTMLElement;
  /** The plaza takes no movement now (a menu, chat, a dialog, the login gate, a trip). */
  blocked(): boolean;
  /** Turns the camera, in radians. */
  look(yaw: number, pitch: number): void;
  jump(): void;
  /** What can be used right now. The label may be the realm's own "Press E" prompt. */
  use(): { label: string; run(): void } | null;
  chat(): void;
  menu(): void;
  emote(id: EmoteId): void;
  chatOpen(): boolean;
  closeChat(): void;
  /** Touch became, or stopped being, the last device used. Not called for the first guess: read `active`. */
  onActive(on: boolean): void;
}

export interface TouchControls {
  readonly active: boolean;
  /** Once per frame: refreshes the Use button and visibility, returns movement. */
  frame(): TouchMove;
  /** A controller was used: hides the controls until the next touch. */
  padUsed(): void;
  releaseAll(): void;
  dispose(): void;
}

export const TOUCH_TUNING = Object.freeze({
  /** A finger landing left of this share of the canvas walks. */
  stickZone: 0.45,
  /** Finger travel in CSS px that means full tilt, which is also the radius drawn. */
  reach: 56,
  /** Near a screen edge there is less room to drag, so full tilt comes sooner, but never sooner than this. */
  minReach: 32,
  /** Shares of the reach. Inside `dead` nothing moves; from there to `run` the walk goes from still to full speed. */
  dead: 0.12,
  run: 0.9,
  /** Running ends below this, so a thumb resting at the edge does not flicker between the two speeds. */
  runEnd: 0.8,
  /** A finger further out than this many reaches drags the centre along behind it. */
  trail: 1.25,
  /** The base keeps this far inside the safe area (its outline is 4 px). */
  baseMargin: 8,
  /** Another finger may take over the camera once the one turning it has been still this long. */
  lookHandoverMs: 200,
  /** Mouse events this soon after a touch come from the touch. */
  afterTouchMs: 800,
  /** The click of a tap comes this soon after the finger lifts, or not at all. */
  clickWithinMs: 400,
});

/** Turning by a drag across the whole canvas, on canvases between these widths. */
const LOOK_TURN = Math.PI;
const LOOK_WIDTH_MIN = 320;
/** A thumb reaches no further on a wide screen, so past this width each pixel stops losing its effect. */
const LOOK_WIDTH_MAX = 700;

const NO_MOVE: TouchMove = Object.freeze({ forward: 0, strafe: 0, sprint: false, digitalForward: 0, digitalStrafe: 0 });

/** What a finger landing on the canvas does. */
export function zoneFor(x: number, width: number, stickHeld: boolean): 'stick' | 'look' {
  return !stickHeld && x < width * TOUCH_TUNING.stickZone ? 'stick' : 'look';
}

/** Camera radians for each CSS pixel dragged. Up and down keep the mouse's ratio to left and right. */
export function lookRate(width: number): { yaw: number; pitch: number } {
  const yaw = LOOK_TURN / Math.min(LOOK_WIDTH_MAX, Math.max(LOOK_WIDTH_MIN, width));
  return { yaw, pitch: yaw * (MOVEMENT.mousePitch / MOVEMENT.mouseYaw) };
}

/** Travel to full tilt for a finger that landed here: less near an edge the finger cannot cross. */
export function stickReach(x: number, y: number, height: number): number {
  return Math.max(TOUCH_TUNING.minReach, Math.min(TOUCH_TUNING.reach, x, height - y));
}

/** Reads a finger `dx`, `dy` from the stick's centre into `out`. `out.sprint` also says whether it ran before. */
export function readStick(dx: number, dy: number, reach: number, out: TouchMove): void {
  const distance = Math.hypot(dx, dy);
  const tilt = distance / reach;
  if (tilt <= TOUCH_TUNING.dead) {
    out.forward = out.strafe = 0;
    out.sprint = false;
    return;
  }
  const strength = Math.min(1, (tilt - TOUCH_TUNING.dead) / (TOUCH_TUNING.run - TOUCH_TUNING.dead));
  out.forward = (-dy / distance) * strength;
  out.strafe = (dx / distance) * strength;
  out.sprint = tilt >= (out.sprint ? TOUCH_TUNING.runEnd : TOUCH_TUNING.run);
}

/** Pulls the stick's centre after a finger further away than `slack`, so turning back stays quick. */
export function trailCentre(centre: { x: number; y: number }, x: number, y: number, slack: number): void {
  const dx = x - centre.x;
  const dy = y - centre.y;
  const distance = Math.hypot(dx, dy);
  if (distance <= slack) return;
  const pull = 1 - slack / distance;
  centre.x += dx * pull;
  centre.y += dy * pull;
}

/** Keyboard prompts in realm text, rewritten for the on-screen buttons. */
export function touchPrompt(text: string): string {
  return text
    .replace(/^\s*Click to look\s*·\s*/, '')
    .replace(/^\s*Press E\s*·\s*/, '')
    .replace(/\bPress E\b/g, 'Tap Use')
    .replace(/\bPress Enter to chat\b/g, 'Tap Chat to talk');
}

/** One character (letters, digits, Space) or a named key the plaza uses. Tab, volume and media keys are not play. */
const PLAY_KEY = /^(?:.|Arrow\w+|Enter|Escape|Shift)$/u;
const TEXT_FIELD = /^(?:input|textarea|select)$/i;

function isTextField(target: unknown): target is HTMLElement {
  const element = target as Partial<HTMLElement> | null;
  return element?.isContentEditable === true || TEXT_FIELD.test(element?.tagName ?? '');
}

/**
 * True for a key that means the player moved to a real keyboard. On-screen keyboards send keydown as
 * well, but only into a text field, so typing never counts; 229 is a key an input method took.
 */
export function isPlayKey(event: KeyboardEvent): boolean {
  if (event.isComposing || event.keyCode === 229) return false;
  return PLAY_KEY.test(event.key) && !isTextField(event.composedPath?.()[0] ?? event.target);
}

/** Icons on a 12 by 12 grid, drawn in whole cells like the rest of the HUD. */
const ICONS = {
  jump: 'M5 1h2v1h1v1h1v1h1v1H8v4H4V5H2V4h1V3h1V2h1zM2 10h8v1H2z',
  chat: 'M2 2h8v1h1v5h-1v1H6v1H5v1H4V9H2V8H1V3h1zM3 5v1h1V5zM5.5 5v1h1V5zM8 5v1h1V5z',
  menu: 'M2 2h8v2H2zM2 5h8v2H2zM2 8h8v2H2z',
  emotes: 'M3 1h6v1h1v1h1v6h-1v1H9v1H3v-1H2V9H1V3h1V2h1zM4 4v2h1V4zM7 4v2h1V4zM3 7v1h1V7zM8 7v1h1V7zM4 8v1h4V8z',
} as const;

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}

function makeButton(className: string, text = ''): HTMLButtonElement {
  const button = make('button', `touch-btn ${className}`, text);
  button.type = 'button';
  return button;
}

function iconButton(className: string, label: string, icon: keyof typeof ICONS): HTMLButtonElement {
  const button = makeButton(className);
  button.setAttribute('aria-label', label);
  button.innerHTML = `<svg viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path fill-rule="evenodd" d="${ICONS[icon]}"/></svg>`;
  return button;
}

export function createTouchControls(options: TouchControlsOptions): TouchControls {
  const { canvas, hud } = options;
  const stops: (() => void)[] = [];
  function listen<E extends Event>(target: EventTarget, type: string, run: (event: E) => void, how?: AddEventListenerOptions): void {
    target.addEventListener(type, run as EventListener, how);
    stops.push(() => target.removeEventListener(type, run as EventListener, how));
  }

  // ---------- Elements
  const root = make('div', 'touch');
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', 'Touch controls');
  root.hidden = true;

  const base = make('div', 'touch-stick');
  base.setAttribute('aria-hidden', 'true');
  base.hidden = true;
  const knob = make('div', 'touch-knob');
  base.append(knob);

  const bar = make('div', 'touch-bar');
  const emotes = make('div', 'touch-emotes');
  const emotesButton = iconButton('touch-emotes-btn', 'Emotes', 'emotes');
  emotesButton.setAttribute('aria-expanded', 'false');
  const choices = make('div', 'touch-choices');
  choices.setAttribute('role', 'group');
  choices.setAttribute('aria-label', 'Choose an emote');
  choices.hidden = true;
  emotes.append(emotesButton, choices);
  const chatButton = iconButton('touch-chat', 'Chat', 'chat');
  const menuButton = iconButton('touch-menu', 'Menu', 'menu');
  bar.append(emotes, chatButton, menuButton);

  const actions = make('div', 'touch-actions');
  const useButton = makeButton('touch-use');
  const useText = make('span', 'touch-use-text');
  useButton.append(useText);
  useButton.hidden = true;
  const jumpButton = iconButton('touch-jump', 'Jump', 'jump');
  actions.append(useButton, jumpButton);

  root.append(base, bar, actions);
  // First in the HUD, so cards, dialogs and panels are drawn over the controls.
  hud.prepend(root);

  // ---------- Which device
  let active = isTouchFirst();
  let shown = false;
  let touchedAt = -Infinity;

  /** Shows or hides everything for the current state. True while the controls can be used. */
  function sync(): boolean {
    const visible = active && !options.blocked();
    if (visible !== shown) {
      shown = visible;
      root.hidden = !visible;
      if (!visible) releaseAll();
    }
    return visible;
  }

  /** A touch asked for the layout, which waits until no finger can lose the button under it. */
  let waiting = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function holdSwitch(): void {
    clearTimeout(timer);
    timer = undefined;
  }

  function switchIn(ms: number): void {
    holdSwitch();
    timer = setTimeout(() => setActive(true), ms);
  }

  function setActive(on: boolean): void {
    waiting = false;
    holdSwitch();
    if (on === active) return;
    active = on;
    sync();
    options.onActive(on);
  }

  const within = (parent: HTMLElement, event: Event): boolean => parent.contains(event.target as Node | null);

  listen<PointerEvent>(window, 'pointerdown', (event) => {
    if (event.pointerType !== 'mouse') {
      touchedAt = event.timeStamp;
      if (!choices.hidden && !within(emotes, event)) showEmotes(false);
      holdSwitch();
      // The touch layout moves the buttons of menus and cards. The plaza itself has nothing to move.
      if (!active && (event.target !== canvas || options.blocked())) waiting = true;
      else setActive(true);
    } else if (event.timeStamp - touchedAt > TOUCH_TUNING.afterTouchMs && !within(root, event)) {
      setActive(false);
    }
  }, { capture: true });
  listen<PointerEvent>(window, 'pointerup', (event) => {
    if (event.pointerType !== 'mouse') touchedAt = event.timeStamp;
    // On a computer a pen sends no touch events.
    if (waiting && event.pointerType === 'pen') switchIn(TOUCH_TUNING.clickWithinMs);
  }, { capture: true });
  // Not pointercancel: that comes when a menu starts to scroll, with the finger still down.
  for (const type of ['touchend', 'touchcancel']) {
    listen<TouchEvent>(window, type, (event) => {
      if (waiting && event.touches.length === 0) switchIn(TOUCH_TUNING.clickWithinMs);
    }, { capture: true });
  }
  listen(window, 'click', () => {
    // After everything the click does.
    if (timer !== undefined) switchIn(0);
  }, { capture: true });
  listen<KeyboardEvent>(window, 'keydown', (event) => {
    // A key pressed on one of these buttons is using the button. While the on-screen keyboard is still
    // sliding away (soft-keyboard.ts), its keys no longer have a field to go to.
    if (isPlayKey(event) && !within(root, event) && !document.documentElement.dataset.keyboard) setActive(false);
  }, { capture: true });

  // ---------- Fingers on the canvas
  const move: TouchMove = { ...NO_MOVE };
  const centre = { x: 0, y: 0 };
  const safe = { left: 0, top: 0, width: 0, height: 0 };
  let stickId: number | null = null;
  let reach: number = TOUCH_TUNING.reach;
  let rate = lookRate(0);
  let lookId: number | null = null;
  let lookedAt = 0;

  /** Keeps the whole base inside the safe area, wherever the finger is. Relative to `root`, which fills it. */
  function inside(at: number, start: number, size: number): number {
    const half = TOUCH_TUNING.reach + TOUCH_TUNING.baseMargin;
    return Math.max(half, Math.min(size - half, at - start));
  }

  function moveStick(finger: Finger): void {
    trailCentre(centre, finger.x, finger.y, reach * TOUCH_TUNING.trail);
    const dx = finger.x - centre.x;
    const dy = finger.y - centre.y;
    readStick(dx, dy, reach, move);
    base.classList.toggle('run', move.sprint);
    base.style.transform = `translate(${inside(centre.x, safe.left, safe.width).toFixed(1)}px, ${inside(centre.y, safe.top, safe.height).toFixed(1)}px)`;
    const scale = TOUCH_TUNING.reach / Math.max(reach, Math.hypot(dx, dy));
    knob.style.transform = `translate(${(dx * scale).toFixed(1)}px, ${(dy * scale).toFixed(1)}px)`;
  }

  function endStick(): void {
    stickId = null;
    move.forward = move.strafe = 0;
    move.sprint = false;
    base.hidden = true;
  }

  /**
   * One finger turns the camera at a time, so two never add up or pull against each other. A second
   * one takes over when the first lifts or rests, which a palm or a parked thumb does.
   */
  function turn(finger: Finger, now: number): void {
    if (lookId !== finger.id) {
      if (lookId !== null && now - lookedAt < TOUCH_TUNING.lookHandoverMs) return;
      lookId = finger.id;
      lookedAt = now;
    }
    // A resting finger still trembles by less than a pixel.
    if (Math.abs(finger.dx) + Math.abs(finger.dy) >= 1) lookedAt = now;
    options.look(finger.dx * rate.yaw, finger.dy * rate.pitch);
  }

  const tracker = trackPointers(canvas, {
    down(finger) {
      // This finger only closes the box: walking starts with the next one.
      if (options.chatOpen()) {
        options.closeChat();
        return false;
      }
      if (!sync()) {
        // The touch's own mouse events are cancelled below, so nothing else takes the focus off a field.
        if (isTextField(document.activeElement)) document.activeElement.blur();
        return false;
      }
      const width = canvas.clientWidth;
      if (zoneFor(finger.startX, width, stickId !== null) === 'look') {
        rate = lookRate(width);
        return true;
      }
      stickId = finger.id;
      reach = stickReach(finger.startX, finger.startY, canvas.clientHeight);
      centre.x = finger.startX;
      centre.y = finger.startY;
      safe.left = root.offsetLeft;
      safe.top = root.offsetTop;
      safe.width = root.offsetWidth;
      safe.height = root.offsetHeight;
      base.hidden = false;
      moveStick(finger);
      return true;
    },
    move(finger, event) {
      if (!sync()) return;
      if (finger.id === stickId) moveStick(finger);
      else turn(finger, event.timeStamp);
    },
    end(finger) {
      if (finger.id === stickId) endStick();
      else if (finger.id === lookId) lookId = null;
    },
  });
  // No mouse events or click after a touch: they would land on a button that has just appeared there.
  const cancelMouse = (event: TouchEvent): void => {
    if (event.cancelable) event.preventDefault();
  };
  listen(canvas, 'touchend', cancelMouse, { passive: false });
  // A long press asks for a menu, which would take the finger away.
  const cancelMenu = (event: Event): void => {
    if (active) event.preventDefault();
  };
  listen(canvas, 'contextmenu', cancelMenu);
  listen(root, 'contextmenu', cancelMenu);

  // ---------- Buttons
  const holds: { cancel(): void; dispose(): void }[] = [];

  function onButton(button: HTMLElement, touch: Touch | undefined): boolean {
    if (!touch) return false;
    const box = button.getBoundingClientRect();
    return touch.clientX >= box.left && touch.clientX <= box.right && touch.clientY >= box.top && touch.clientY <= box.bottom;
  }

  /**
   * Runs `act` once per press, in `touchend`: the first moment that is safe for something opening
   * under the finger. The finger is already up, and cancelling the event stops the mouse events and
   * the click that would otherwise land on the new panel or take the focus from the chat field.
   * iPhones still count it as the player's own gesture, so a field focused here gets the keyboard.
   * Unlike `click`, it also comes for a second finger and after a long press. `click` is left for a
   * mouse, a keyboard and screen readers. `arm` runs when the press starts.
   */
  function onTap(button: HTMLButtonElement, act: () => void, arm?: () => void): void {
    let armed = false;
    let actedAt = -Infinity;
    holds.push(holdButton(button, {
      press() {
        if (!sync()) return false;
        armed = true;
        button.classList.add('down');
        arm?.();
        return true;
      },
      release: () => button.classList.remove('down'),
      abort() {
        armed = false;
        button.classList.remove('down');
      },
    }));
    listen<TouchEvent>(button, 'touchend', (event) => {
      cancelMouse(event);
      const ready = armed && onButton(button, event.changedTouches[0]) && sync();
      armed = false;
      if (!ready) return;
      actedAt = event.timeStamp;
      act();
    }, { passive: false });
    listen(button, 'click', (event) => {
      if (event.timeStamp - actedAt < TOUCH_TUNING.afterTouchMs || !sync()) return;
      if (!armed) arm?.();
      armed = false;
      act();
    });
  }

  function showEmotes(open: boolean): void {
    choices.hidden = !open;
    emotesButton.setAttribute('aria-expanded', String(open));
  }
  onTap(emotesButton, () => showEmotes(choices.hidden));
  for (const { id } of EMOTES) {
    const choice = makeButton('touch-choice', id[0].toUpperCase() + id.slice(1));
    choices.append(choice);
    onTap(choice, () => {
      showEmotes(false);
      options.emote(id);
    });
  }
  onTap(chatButton, () => options.chat());
  onTap(menuButton, () => options.menu());

  /** The label on the button now, as `use` gave it, and the one it had when the press started. */
  let useLabel: string | null = null;
  let pressedLabel: string | null = null;
  onTap(useButton, () => {
    // Ask again: the player may have walked on to something else with the finger down.
    const item = options.use();
    if (item && item.label === pressedLabel) item.run();
  }, () => { pressedLabel = useLabel; });

  function refreshUse(): void {
    const label = options.use()?.label ?? null;
    if (label === useLabel) return;
    useLabel = label;
    useButton.hidden = label === null;
    if (label !== null) useText.textContent = touchPrompt(label);
  }

  // Pinching zooms the menu and the cards, and the page stays zoomed when they close. Until it is back
  // to its normal size, two fingers on the canvas zoom it too, or there would be no way out.
  const zoomed = window.visualViewport;
  if (zoomed) listen(zoomed, 'resize', () => { canvas.style.touchAction = zoomed.scale > 1.01 ? 'pinch-zoom' : ''; });

  // Jump answers the press itself. A mouse press is followed by a click, which must not jump again.
  let clickOwed = false;
  const lift = (): void => jumpButton.classList.remove('down');
  holds.push(holdButton(jumpButton, {
    press(event) {
      if (!sync()) return false;
      clickOwed = event.pointerType !== 'touch';
      jumpButton.classList.add('down');
      options.jump();
      return true;
    },
    release: lift,
    abort: lift,
  }));
  listen(jumpButton, 'touchend', cancelMouse, { passive: false });
  listen(jumpButton, 'click', () => {
    if (!clickOwed && sync()) options.jump();
    clickOwed = false;
  });

  /** Every finger that is down now is ignored until it lifts and lands again. */
  function releaseAll(): void {
    tracker.releaseAll();
    for (const hold of holds) hold.cancel();
    showEmotes(false);
  }

  return {
    get active() { return active; },
    frame() {
      if (!sync()) return NO_MOVE;
      refreshUse();
      return move;
    },
    padUsed: () => setActive(false),
    releaseAll,
    dispose() {
      for (const stop of stops.splice(0)) stop();
      holdSwitch();
      tracker.dispose();
      for (const hold of holds) hold.dispose();
      root.remove();
    },
  };
}
