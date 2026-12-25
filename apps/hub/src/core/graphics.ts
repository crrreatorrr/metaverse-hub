import { isTouchFirst } from '@metaverse/hub-sdk/touch';

/**
 * Graphics setting: Auto, High or Low. The tier is chosen once, before the engine is built, and
 * holds for the whole visit. A change in the menu applies on the next load.
 */
export type GraphicsChoice = 'auto' | 'high' | 'low';

export interface GraphicsTier {
  id: 'high' | 'low';
  maxPixelRatio: number;
  /** Bloom and tone mapping in the effect composer. Off: the renderer tone maps on its own. */
  postprocessing: boolean;
  /** Smooth edges. */
  antialias: boolean;
  /** Load full models up close. Off: the `-lod1` file everywhere, the full one only when there is no `-lod1`. */
  lod0: boolean;
  /** Longest texture side for players, pets and staffs, for textures loaded from now on. */
  characterTexture: number;
  /** The same for everything else. */
  worldTexture: number;
  anisotropy: number;
  /** Other players drawn as full characters. The rest share one instanced shape. */
  nearPlayers: number;
  /** Other players' pets drawn as animated models. The rest share one instanced shape. */
  nearPets: number;
}

export const HIGH: GraphicsTier = {
  // Every pass is fill-bound, and 1.5 drew 2.25x the pixels of 1.0 on high-DPI screens.
  id: 'high', maxPixelRatio: 1.25, postprocessing: true, antialias: false, lod0: true,
  characterTexture: Infinity, worldTexture: Infinity, anisotropy: 4,
  // Tuned with ?bots=99 (headless): each skinned rig costs ~12 draws; 6 keeps the plaza near the 150-draw budget (~165).
  nearPlayers: 6, nearPets: 2,
};

export const LOW: GraphicsTier = {
  id: 'low', maxPixelRatio: 1, postprocessing: false, antialias: false, lod0: false,
  characterTexture: 512, worldTexture: 1024, anisotropy: 1, nearPlayers: 2, nearPets: 0,
};

export const GRAPHICS_KEY = 'hub:graphics';
/** Set by "Reload in Low" after a lost WebGL context, read once by the next visit. */
export const LOST_KEY = 'hub:graphics:lost';

/** What decided the tier: the address, the saved choice, or one of Auto's reasons. */
export type GraphicsReason = 'link' | 'saved' | 'lost' | 'touch' | 'default';

export interface GraphicsState {
  tier: GraphicsTier;
  reason: GraphicsReason;
  /** Nobody picked this tier. In Low the pixel ratio may then drop while frames stay slow. */
  auto: boolean;
}

export interface GraphicsInput {
  search: string;
  saved: string | null;
  lostContext: boolean;
  touchFirst: boolean;
}

export function parseChoice(stored: string | null): GraphicsChoice {
  return stored === 'high' || stored === 'low' ? stored : 'auto';
}

/** First match wins: the address (never saved), the saved choice, then the device. A computer stays in High. */
export function chooseGraphics(input: GraphicsInput): GraphicsState {
  const link = parseChoice(new URLSearchParams(input.search).get('graphics'));
  if (link !== 'auto') return { tier: link === 'low' ? LOW : HIGH, reason: 'link', auto: false };
  const saved = parseChoice(input.saved);
  if (saved !== 'auto') return { tier: saved === 'low' ? LOW : HIGH, reason: 'saved', auto: false };
  if (input.lostContext) return { tier: LOW, reason: 'lost', auto: true };
  if (input.touchFirst) return { tier: LOW, reason: 'touch', auto: true };
  return { tier: HIGH, reason: 'default', auto: true };
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Private windows and blocked cookies can throw on any access, even on reading the property. */
function stored<T>(where: 'localStorage' | 'sessionStorage', use: (store: Store) => T, fallback: T): T {
  try {
    const store = (globalThis as { localStorage?: Store; sessionStorage?: Store })[where];
    return store ? use(store) : fallback;
  } catch {
    return fallback;
  }
}

export function loadChoice(): GraphicsChoice {
  return stored('localStorage', (store) => parseChoice(store.getItem(GRAPHICS_KEY)), 'auto');
}

export function saveChoice(choice: GraphicsChoice): void {
  stored('localStorage', (store) => store.setItem(GRAPHICS_KEY, choice), undefined);
}

/** The player asked for Low after a lost context: Auto starts the next visit in it. */
export function markContextLost(): void {
  stored('localStorage', (store) => store.setItem(LOST_KEY, '1'), undefined);
}

/**
 * Whether the last visit ended that way. The mark is used up here, and moves to this tab's
 * session: coming back from a game loads the plaza again, and that is still the same visit.
 */
export function takeContextLost(): boolean {
  const last = stored('localStorage', (store) => {
    const marked = store.getItem(LOST_KEY) === '1';
    if (marked) store.removeItem(LOST_KEY);
    return marked;
  }, false);
  if (last) stored('sessionStorage', (store) => store.setItem(LOST_KEY, '1'), undefined);
  return last || stored('sessionStorage', (store) => store.getItem(LOST_KEY) === '1', false);
}

let input: GraphicsInput | null = null;
let state: GraphicsState | null = null;
/** The menu's last choice, and the tier it leads to. */
let picked: { choice: GraphicsChoice; tier: GraphicsTier } | null = null;

/** The tier of this visit and why. Chosen on the first call. */
export function graphicsState(): GraphicsState {
  if (state) return state;
  input = {
    search: typeof location === 'undefined' ? '' : location.search,
    saved: loadChoice(),
    lostContext: takeContextLost(),
    // The same question the touch controls ask, so a phone never gets them together with High.
    touchFirst: isTouchFirst(),
  };
  return state = chooseGraphics(input);
}

export function graphicsTier(): GraphicsTier {
  return graphicsState().tier;
}

/**
 * Save the menu's choice. Returns true when it needs a reload. A choice that ends in the tier
 * already running (Low on a phone that Auto put in Low) takes over at once.
 */
export function setChoice(choice: GraphicsChoice): boolean {
  const running = graphicsState();
  saveChoice(choice);
  const next = chooseGraphics({ ...input!, search: '', saved: choice });
  picked = { choice, tier: next.tier };
  if (next.tier !== running.tier) return true;
  state = next;
  return false;
}

/** The setting in use, for the menu's chips. The address can override what is saved. */
export function currentChoice(): GraphicsChoice {
  const { auto, tier } = graphicsState();
  return auto ? 'auto' : tier.id;
}

/**
 * Load the plaza again with the menu's choice. `?graphics=` in the address would win over the saved
 * one, so it goes, unless the choice could not be saved: then only the address can carry it across.
 */
export function reloadGraphics(): void {
  reload(picked && loadChoice() !== picked.choice ? picked.tier.id : null);
}

/** After a lost context, the same: the address when storage is full or blocked. */
export function reloadInLow(): void {
  if (loadChoice() === 'high') saveChoice('low');
  markContextLost();
  const kept = stored('localStorage', (store) => store.getItem(LOST_KEY) === '1', false);
  reload(kept ? null : 'low');
}

function reload(graphics: GraphicsTier['id'] | null): void {
  const url = new URL(location.href);
  if (graphics) url.searchParams.set('graphics', graphics);
  else url.searchParams.delete('graphics');
  history.replaceState(history.state, '', url);
  location.reload();
}

/**
 * Follow the canvas's WebGL context. `page` is the window: a context that goes away with the page
 * is not reported, unless the browser brings that page back.
 */
export function watchContext(canvas: EventTarget, page: EventTarget, on: { lost(): void; restored(): void }): void {
  let gone = false;
  let leaving = false;
  page.addEventListener('pagehide', () => { leaving = true; });
  page.addEventListener('pageshow', () => {
    // The browser kept the page and brought it back, perhaps without its context.
    leaving = false;
    if (gone) on.lost();
  });
  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault(); // or the browser never gives the context back
    gone = true;
    if (!leaving) on.lost();
  });
  canvas.addEventListener('webglcontextrestored', () => {
    gone = false;
    on.restored();
  });
}

/** Players, pets and staffs live beside the scenery's `v2/web/`, in folders of their own. */
const CHARACTER_FILES = /\/v2\/(?:avatar|pets|staffs)\//;

/** The longest texture side for a model, by where it lives. */
export function textureLimit(url: string, tier: GraphicsTier): number {
  return CHARACTER_FILES.test(url) ? tier.characterTexture : tier.worldTexture;
}

/** World models come as `name.glb` and a small `name-lod1.glb`. Characters and staffs have one file. */
const SMALL_FILES = /\/v2\/(?:web|pets)\/[^/]+\.glb$/;
/** Except these: small as they are, and known to have one file. Asking for a `-lod1` first would be a 404 on every visit. */
const ONE_FILE = /\/v2\/web\/relic_gems\.glb$/;

/**
 * The files to try for a model, best first. Without LOD0 the small file stands in for the full one,
 * and the full one is the fallback, so art that arrives without a `-lod1` still shows.
 */
export function modelFiles(url: string, lod0: boolean): string[] {
  if (lod0 || !SMALL_FILES.test(url) || ONE_FILE.test(url)) return [url];
  const full = url.replace(/-lod1\.glb$/, '.glb');
  return [full.replace(/\.glb$/, '-lod1.glb'), full];
}

/** The first of `files` that loads. Rejects with the last error. */
export async function firstLoaded<T>(files: readonly string[], load: (file: string) => Promise<T>): Promise<T> {
  let failure: unknown;
  for (const file of files) {
    try {
      return await load(file);
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}

export const MIN_PIXEL_RATIO = 0.75;
const RATIO_STEP = 0.25;
/** Below 30, so a phone that caps the page at 30 frames a second (low power mode) is not "slow". */
const SLOW_FPS = 28;
const SLOW_SECONDS = 10;

/**
 * Lowers the pixel ratio one step after ten slow seconds in a row. Frames are counted second by
 * second, so a single long frame spoils one second and the next good one starts the count again.
 */
export function createRatioStepper(start: number) {
  let ratio = start;
  let time = 0;
  let frames = 0;
  let slow = 0;
  function reset(): void {
    time = frames = slow = 0;
  }
  return {
    get ratio() { return ratio; },
    /**
     * Once per frame. `delta` is the real frame time in seconds. `watching` is false while the tab
     * is hidden, models load or a menu covers the plaza. A frame longer than a second is one of
     * those too, or a stall, never a steady pace. Returns the new ratio when it drops.
     */
    step(delta: number, watching: boolean): number | null {
      if (!watching || delta > 1) {
        reset();
        return null;
      }
      if (ratio <= MIN_PIXEL_RATIO) return null;
      time += delta;
      frames += 1;
      if (time < 1) return null;
      slow = frames / time < SLOW_FPS ? slow + 1 : 0;
      time = frames = 0;
      if (slow < SLOW_SECONDS) return null;
      slow = 0;
      ratio = Math.max(MIN_PIXEL_RATIO, ratio - RATIO_STEP);
      return ratio;
    },
  };
}
