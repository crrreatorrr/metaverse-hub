import { guard, listen } from './dom';

export type FullscreenResult = 'entered' | 'left' | 'refused' | 'unsupported';

/** Safari before 16.4 has only the webkit names, and its functions return nothing. */
type FullscreenDocument = Document & {
  webkitFullscreenEnabled?: boolean;
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => void;
};
type FullscreenTarget = Element & { webkitRequestFullscreen?: () => void };

const CHANGE = ['fullscreenchange', 'webkitfullscreenchange'];
const FAILURE = ['fullscreenerror', 'webkitfullscreenerror'];
const ANSWER_MS = 1000;

const page = (): FullscreenDocument | undefined => globalThis.document;

function available(el: FullscreenTarget | undefined = page()?.documentElement): boolean {
  const doc = page();
  const enabled = doc?.fullscreenEnabled ?? doc?.webkitFullscreenEnabled ?? false;
  return enabled && typeof (el?.requestFullscreen ?? el?.webkitRequestFullscreen) === 'function';
}

function active(): boolean {
  const doc = page();
  return Boolean(doc?.fullscreenElement ?? doc?.webkitFullscreenElement);
}

/** Resolves at the next fullscreen event, or after a second without one. */
function nextAnswer(): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      for (const stop of stops) stop();
      resolve();
    };
    const stops = [...CHANGE, ...FAILURE].map((type) => listen(page(), type, done));
    const timer = setTimeout(done, ANSWER_MS);
  });
}

async function toggle(el: FullscreenTarget | undefined = page()?.documentElement): Promise<FullscreenResult> {
  const doc = page();
  const leaving = active();
  if (!doc || !el || (!leaving && !available(el))) return 'unsupported';
  try {
    const answer = leaving
      ? (doc.exitFullscreen ?? doc.webkitExitFullscreen)?.call(doc)
      : (el.requestFullscreen ?? el.webkitRequestFullscreen)?.call(el);
    await (answer ?? nextAnswer());
  } catch {
    return 'refused';
  }
  if (active() === leaving) return 'refused';
  return leaving ? 'left' : 'entered';
}

function onChange(cb: (on: boolean) => void): () => void {
  let last = active();
  const check = (): void => {
    const on = active();
    if (on === last) return; // a browser with both names sends both events
    last = on;
    guard(() => cb(on));
  };
  const stops = CHANGE.map((type) => listen(page(), type, check));
  return () => stops.splice(0).forEach((stop) => stop());
}

/**
 * Fullscreen for a page or an element. Safari on a phone has none for elements, so `available()` is
 * false there: hide the button. `toggle` never throws, and works only inside a tap or a key press.
 */
export const fullscreen: {
  available(): boolean;
  active(): boolean;
  toggle(el?: Element): Promise<FullscreenResult>;
  onChange(cb: (on: boolean) => void): () => void;
} = { available: () => available(), active, toggle, onChange };
