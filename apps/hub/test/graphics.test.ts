import assert from 'node:assert/strict';
import { BufferGeometry, CompressedTexture, Group, Mesh, MeshStandardMaterial, RepeatWrapping, RGBA_S3TC_DXT5_Format, Texture } from 'three';
import {
  GRAPHICS_KEY, HIGH, LOST_KEY, LOW, MIN_PIXEL_RATIO, chooseGraphics, createRatioStepper, firstLoaded, graphicsState,
  loadChoice, markContextLost, modelFiles, saveChoice, setChoice, takeContextLost, textureLimit, watchContext,
  type GraphicsInput,
} from '../src/core/graphics';
import { graphicsLine } from '../src/core/graphics-menu';
import { CHARACTERS, STAFFS } from '../src/config';
import { fitSize, limitTextures } from '../src/core/texture-budget';

// ---------- What decides the tier, first match wins
const desktop: GraphicsInput = { search: '', saved: null, lostContext: false, touchFirst: false };
const pick = (change: Partial<GraphicsInput>) => {
  const { tier, reason, auto } = chooseGraphics({ ...desktop, ...change });
  return `${tier.id} ${reason}${auto ? ' auto' : ''}`;
};
assert.equal(pick({}), 'high default auto');
assert.equal(pick({ touchFirst: true }), 'low touch auto');
assert.equal(pick({ deviceMemory: 4 }), 'low memory auto');
assert.equal(pick({ deviceMemory: 8 }), 'high default auto');
assert.equal(pick({ lostContext: true, touchFirst: true }), 'low lost auto');
assert.equal(pick({ saved: 'high', lostContext: true, touchFirst: true, deviceMemory: 2 }), 'high saved');
assert.equal(pick({ saved: 'low' }), 'low saved');
assert.equal(pick({ search: '?shot=1&graphics=high', saved: 'low', touchFirst: true }), 'high link');
assert.equal(pick({ search: '?graphics=low', saved: 'high' }), 'low link');
assert.equal(pick({ search: '?graphics=ultra', saved: 'nonsense' }), 'high default auto', 'unknown values are ignored');

// High is the plaza as it was before there was a setting.
assert.deepEqual(HIGH, {
  id: 'high', maxPixelRatio: 1.25, postprocessing: true, antialias: false, lod0: true,
  characterTexture: Infinity, worldTexture: Infinity, anisotropy: 4, nearPlayers: 6, nearPets: 2,
});

// ---------- Storage
class MemoryStore {
  readonly map = new Map<string, string>();
  getItem(key: string) { return this.map.get(key) ?? null; }
  setItem(key: string, value: string) { this.map.set(key, value); }
  removeItem(key: string) { this.map.delete(key); }
}
const world = globalThis as Record<string, unknown>;
function useStores(): { local: MemoryStore; session: MemoryStore } {
  const local = new MemoryStore();
  const session = new MemoryStore();
  Object.defineProperty(world, 'localStorage', { value: local, configurable: true });
  Object.defineProperty(world, 'sessionStorage', { value: session, configurable: true });
  return { local, session };
}
for (const name of ['localStorage', 'sessionStorage']) {
  Object.defineProperty(world, name, { get() { throw new Error('blocked'); }, configurable: true });
}
assert.equal(loadChoice(), 'auto', 'blocked storage reads as Auto');
assert.doesNotThrow(() => saveChoice('low'));
assert.doesNotThrow(markContextLost);
assert.equal(takeContextLost(), false);

let stores = useStores();
saveChoice('low');
assert.equal(stores.local.getItem(GRAPHICS_KEY), 'low');
assert.equal(loadChoice(), 'low');

// ---------- A lost context counts for the next visit only
stores = useStores();
assert.equal(takeContextLost(), false);
markContextLost();
assert.equal(takeContextLost(), true, 'the visit after the loss');
assert.equal(stores.local.getItem(LOST_KEY), null, 'the mark is used up');
assert.equal(takeContextLost(), true, 'the same tab, back from a game');
Object.defineProperty(world, 'sessionStorage', { value: new MemoryStore(), configurable: true });
assert.equal(takeContextLost(), false, 'the visit after that one');

function contextWatch() {
  stores = useStores();
  const canvas = new EventTarget();
  const page = new EventTarget();
  const seen: string[] = [];
  const tab = { hidden: false };
  watchContext(canvas, page, () => tab.hidden, { lost: () => seen.push('lost'), restored: () => seen.push('restored') });
  const lose = () => {
    const event = new Event('webglcontextlost', { cancelable: true });
    canvas.dispatchEvent(event);
    return event;
  };
  return { canvas, page, seen, tab, lose, marked: () => stores.local.getItem(LOST_KEY) === '1' };
}
{
  const watch = contextWatch();
  assert.equal(watch.lose().defaultPrevented, true, 'the browser may give the context back');
  assert.deepEqual(watch.seen, ['lost']);
  assert.equal(watch.marked(), true);
  watch.canvas.dispatchEvent(new Event('webglcontextrestored'));
  assert.deepEqual(watch.seen, ['lost', 'restored']);
  assert.equal(watch.marked(), true, 'a restored context still failed once');
}
{
  const watch = contextWatch();
  watch.page.dispatchEvent(new Event('pagehide'));
  watch.lose();
  assert.equal(watch.marked(), false, 'closing the page is not a failure');
  assert.deepEqual(watch.seen, []);
  watch.page.dispatchEvent(new Event('pageshow'));
  assert.deepEqual(watch.seen, ['lost'], 'a page brought back without its context says so');
  assert.equal(watch.marked(), false);
}
{
  const watch = contextWatch();
  watch.tab.hidden = true;
  watch.lose();
  assert.equal(watch.marked(), false, 'phones take the context from a tab in the background');
  assert.deepEqual(watch.seen, ['lost']);
}

// ---------- The menu's choice
stores = useStores();
assert.equal(graphicsState().tier, HIGH, 'no window: High');
assert.equal(graphicsLine(graphicsState()), 'Auto: High on this device.');
assert.equal(setChoice('low'), true, 'Low needs a reload');
assert.equal(graphicsState().tier, HIGH, 'the running tier never changes');
assert.equal(setChoice('high'), false, 'the tier already running');
assert.equal(graphicsLine(graphicsState()), 'High: your choice.');
assert.equal(graphicsState().auto, false, 'a picked tier keeps its pixel ratio');
assert.equal(setChoice('auto'), false);
assert.equal(graphicsState().auto, true);
assert.equal(graphicsLine(chooseGraphics({ ...desktop, touchFirst: true })), 'Auto: Low on this device.');
assert.equal(graphicsLine(chooseGraphics({ ...desktop, lostContext: true })), 'Auto: Low, because graphics stopped last time.');

// ---------- Pixel ratio while frames stay slow
/** Runs `seconds` of frames and returns every new ratio. */
function run(stepper: ReturnType<typeof createRatioStepper>, seconds: number, fps: number, watching = true): number[] {
  const drops: number[] = [];
  for (let i = 0; i < Math.round(seconds * fps); i += 1) {
    const ratio = stepper.step(1 / fps, watching);
    if (ratio !== null) drops.push(ratio);
  }
  return drops;
}
assert.deepEqual(run(createRatioStepper(1.25), 60, 60), [], 'fast');
assert.deepEqual(run(createRatioStepper(1.25), 60, 30), [], 'a page capped at 30 frames a second is not slow');
assert.deepEqual(run(createRatioStepper(1.25), 9, 20), [], 'slow for less than ten seconds');
assert.deepEqual(run(createRatioStepper(1.25), 12, 20), [1], 'slow for ten seconds');
assert.deepEqual(run(createRatioStepper(1.25), 120, 20), [1, 0.75], 'one step at a time, down to the floor');
assert.deepEqual(run(createRatioStepper(0.75), 60, 10), [], 'never below the floor');
assert.equal(MIN_PIXEL_RATIO, 0.75);
{
  const stepper = createRatioStepper(1);
  for (let i = 0; i < 20; i += 1) {
    assert.equal(stepper.step(0.9, true), null, 'one long frame');
    assert.deepEqual(run(stepper, 3, 60), [], 'then smooth again');
  }
}
{
  const stepper = createRatioStepper(1);
  assert.deepEqual(run(stepper, 8, 20), []);
  assert.equal(stepper.step(45, true), null, 'back from another tab: one frame of 45 seconds');
  assert.deepEqual(run(stepper, 8, 20), [], 'and the count starts again');
}
{
  const stepper = createRatioStepper(1);
  assert.deepEqual(run(stepper, 60, 10, false), [], 'hidden, loading or under a menu');
  assert.deepEqual(run(stepper, 8, 20), []);
  assert.deepEqual(run(stepper, 1, 20, false), []);
  assert.deepEqual(run(stepper, 8, 20), [], 'a menu in between starts the count again');
}

// ---------- Which file a model comes from
const web = '/hub/world/v2/web/B1-club.glb';
const small = '/hub/world/v2/web/B1-club-lod1.glb';
assert.deepEqual(modelFiles(web, true), [web]);
assert.deepEqual(modelFiles(small, true), [small]);
assert.deepEqual(modelFiles(web, false), [small, web]);
assert.deepEqual(modelFiles(small, false), [small, web], 'art without a small file falls back to the full one');
assert.deepEqual(modelFiles('/hub/world/v2/pets/pet_new.glb', false), ['/hub/world/v2/pets/pet_new-lod1.glb', '/hub/world/v2/pets/pet_new.glb']);
const player = `/hub/${CHARACTERS[0]!.asset}`;
const staff = `/hub/${STAFFS.find((entry) => entry.asset)!.asset}`;
assert.deepEqual(modelFiles(player, false), [player], 'characters have one file');
{
  const asked: string[] = [];
  const got = await firstLoaded(modelFiles(web, false), async (file) => {
    asked.push(file);
    if (file === small) throw new Error('404');
    return file;
  });
  assert.equal(got, web);
  assert.deepEqual(asked, [small, web]);
  await assert.rejects(firstLoaded([small, web], async (file) => { throw new Error(file); }), { message: web });
}

// ---------- Texture sizes
assert.equal(textureLimit(web, LOW), LOW.worldTexture);
assert.equal(textureLimit('/hub/world/v2/pets/pet_new.glb', LOW), LOW.characterTexture);
assert.equal(textureLimit(player, LOW), LOW.characterTexture, 'the folder characters really live in');
assert.equal(textureLimit(staff, LOW), LOW.characterTexture);
assert.equal(textureLimit(web, HIGH), Infinity);
assert.deepEqual(fitSize(2048, 2048, 512), { width: 512, height: 512 });
assert.deepEqual(fitSize(2048, 1152, 1024), { width: 1024, height: 576 });
assert.deepEqual(fitSize(256, 2048, 512), { width: 64, height: 512 });
assert.deepEqual(fitSize(4096, 2, 512), { width: 512, height: 1 }, 'never zero');
assert.equal(fitSize(512, 512, 512), null, 'already fits');
assert.equal(fitSize(300, 200, 512), null, 'never enlarged');
assert.equal(fitSize(4096, 4096, Infinity), null);

{
  // One image behind two textures, as GLTFLoader makes for a second UV transform.
  class Bitmap {
    closed = 0;
    constructor(readonly width: number, readonly height: number) {}
    close() { this.closed += 1; }
  }
  const calls: Record<string, unknown>[] = [];
  world.ImageBitmap = Bitmap;
  world.createImageBitmap = async (_: Bitmap, options: { resizeWidth: number; resizeHeight: number }) => {
    calls.push(options);
    return new Bitmap(options.resizeWidth, options.resizeHeight);
  };
  const image = new Bitmap(2048, 1024);
  const map = new Texture(image as unknown as ImageBitmap);
  map.flipY = false;
  map.wrapS = RepeatWrapping;
  map.repeat.set(3, 2);
  const second = map.clone();
  second.offset.set(0.5, 0);
  const tiny = new Texture(new Bitmap(64, 64) as unknown as ImageBitmap);
  const levels = [2048, 1024, 512, 256].map((size) => ({ data: new Uint8Array(1), width: size, height: size }));
  const packed = new CompressedTexture(levels, 2048, 2048, RGBA_S3TC_DXT5_Format);
  const root = new Group();
  root.add(
    new Mesh(new BufferGeometry(), new MeshStandardMaterial({ map, normalMap: tiny })),
    new Mesh(new BufferGeometry(), [new MeshStandardMaterial({ map: second }), new MeshStandardMaterial({ map: packed })]),
  );

  await limitTextures(root, Infinity);
  assert.equal(calls.length, 0, 'High leaves every texture alone');
  assert.equal(packed.mipmaps?.length, 4);

  await limitTextures(root, 512);
  assert.equal(calls.length, 1, 'a shared image is resized once');
  assert.deepEqual([calls[0]!.resizeWidth, calls[0]!.resizeHeight], [512, 256]);
  assert.equal(calls[0]!.colorSpaceConversion, 'none', 'normal maps keep their numbers');
  assert.equal(calls[0]!.premultiplyAlpha, 'none');
  assert.equal(image.closed, 1, 'the full image is freed');
  assert.equal((map.image as Bitmap).width, 512);
  assert.equal(second.image, map.image);
  assert.deepEqual([map.repeat.x, second.offset.x, map.wrapS, map.flipY], [3, 0.5, RepeatWrapping, false]);
  assert.equal((tiny.image as Bitmap).width, 64);
  assert.deepEqual(packed.mipmaps?.map((level) => level.width), [512, 256], 'a compressed texture drops its largest levels');
  assert.equal((packed.image as { width: number }).width, 512);
  const odd = new CompressedTexture([1000, 500, 250].map((size) => ({ data: new Uint8Array(1), width: size, height: size })), 1000, 1000, RGBA_S3TC_DXT5_Format);
  await limitTextures(new Mesh(new BufferGeometry(), new MeshStandardMaterial({ map: odd })), 256);
  assert.equal(odd.mipmaps?.length, 3, '250 cannot be the top level');

  world.createImageBitmap = async () => { throw new Error('no memory'); };
  const warn = console.warn;
  console.warn = () => undefined;
  const big = new Bitmap(2048, 2048);
  const kept = new Texture(big as unknown as ImageBitmap);
  await limitTextures(new Mesh(new BufferGeometry(), new MeshStandardMaterial({ map: kept })), 512);
  console.warn = warn;
  assert.equal(kept.image, big, 'a failed resize keeps the full texture');
  assert.equal(big.closed, 0);
}

console.log('graphics: ok');
