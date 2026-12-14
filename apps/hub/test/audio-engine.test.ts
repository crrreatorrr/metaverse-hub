// The hub's audio engine with a fake AudioContext: unlock, loading, variation, voice limits,
// waiting loops, positional panners and the listener, pooling, volumes and mute, ducking, the
// hidden tab, the page lifecycle (bfcache, unload) and a closed context.
import assert from 'node:assert/strict';
import { AudioEngine, BUS_CAP, DEFAULT_MIN_GAP_MS, STINGER_DUCK, VOICE_CAP, type EngineOptions } from '../src/audio/engine';
import { parseManifest, pickFormat, variantFiles } from '../src/audio/manifest';
import { HIDE_FADE, SHOW_FADE } from '../src/audio/mixer';
import { DEFAULT_VOLUMES, loadSoundSettings, parseVolume, saveMuted, saveVolume, sliderGain } from '../src/audio/settings';
import { GAIN_JITTER_DB, dbToGain, jitterGain, jitterRate, nextVariant } from '../src/audio/variation';
import { HRTF_CAP, type NodePool, POOL_CAP, SPATIAL_RAMP, edgeGain } from '../src/audio/voice';
import { AUDIO_LOG_LIMIT, type AudioLogEntry, appendAudioLog, audioLogRequested } from '../src/audio/log';
import { FootstepClock, stepLength, surfaceAt } from '../src/audio/footsteps';
import { FakeContext, FakeGain, FakeNode, FakePanner, FakeSource, LegacyListener, fakeFetch, flush } from './support/fake-audio';

const near = (a: number, b: number, eps = 1e-6): boolean => Math.abs(a - b) < eps;
const edgeGainOf = (d: number): number => edgeGain(d, { refDistance: 2, maxDistance: 60, rolloff: 1 });

const sounds: unknown[] = [
  { id: 'ui_click', bus: 'ui', group: 'ui', files: ['ui/ui_click.ogg', 'ui/ui_click.m4a'], variants: 1, loop: false, priority: 20, maxInstances: 2, gainDb: -3, pitchJitter: 0, scope: 'boot', spatial: false, status: 'new' },
  { id: 'sfx_step_stone', bus: 'sfx', group: 'player', files: ['sfx/sfx_step_stone_01.ogg', 'sfx/sfx_step_stone_01.m4a', 'sfx/sfx_step_stone_02.ogg', 'sfx/sfx_step_stone_02.m4a', 'sfx/sfx_step_stone_03.ogg', 'sfx/sfx_step_stone_03.m4a'], variants: 3, loop: false, priority: 60, maxInstances: 4, gainDb: -8, pitchJitter: 0.06, scope: 'boot', spatial: '3d', distance: { refDistance: 2, maxDistance: 30, rolloff: 1.5 }, status: 'new' },
  { id: 'sfx_emote_wave', bus: 'sfx', group: 'player', files: ['sfx/sfx_emote_wave.ogg'], variants: 1, loop: false, priority: 60, maxInstances: 3, gainDb: 0, pitchJitter: 0.03, scope: 'boot', status: 'new' },
  { id: 'sfx_gap', bus: 'sfx', group: 'world', files: ['sfx/sfx_gap.ogg'], variants: 1, loop: false, priority: 50, maxInstances: 4, gainDb: 0, pitchJitter: 0.03, scope: 'boot', minGapMs: 100, status: 'new' },
  { id: 'amb_plaza_bed', bus: 'ambience', group: 'world', files: ['ambience/amb_plaza_bed.ogg', 'ambience/amb_plaza_bed.m4a'], variants: 1, loop: true, priority: 30, maxInstances: 1, gainDb: 0, pitchJitter: 0, scope: 'plaza', status: 'new' },
  { id: 'amb_portal_hum_nobu', bus: 'ambience', group: 'portal', files: ['ambience/amb_portal_hum_nobu.ogg', 'ambience/amb_portal_hum_nobu.m4a'], variants: 1, loop: true, priority: 80, maxInstances: 1, gainDb: 0, pitchJitter: 0, scope: 'portal:nobu', spatial: '3d', distance: { refDistance: 3, maxDistance: 70, rolloff: 1.2 }, status: 'new' },
  { id: 'mus_plaza_theme', bus: 'music', group: 'music', files: ['music/mus_plaza_theme_a.ogg', 'music/mus_plaza_theme_a.m4a', 'music/mus_plaza_theme_b.ogg', 'music/mus_plaza_theme_b.m4a'], variants: 2, loop: true, priority: 90, maxInstances: 2, gainDb: 0, pitchJitter: 0, scope: 'plaza', music: { bpm: 100, beatsPerBar: 4, bars: 31 }, status: 'new' },
  { id: 'stg_arrival', bus: 'music', group: 'stinger', files: ['music/stg_arrival.ogg'], variants: 1, loop: false, priority: 95, maxInstances: 1, gainDb: 0, pitchJitter: 0.03, scope: 'boot', status: 'new' },
  { id: 'sfx_missing', bus: 'sfx', group: 'world', files: ['sfx/sfx_missing.ogg'], variants: 1, loop: false, priority: 50, maxInstances: 1, gainDb: 0, pitchJitter: 0, scope: 'broken', status: 'new' },
  { id: 'sfx_garbled', bus: 'sfx', group: 'world', files: ['sfx/sfx_garbled.ogg'], variants: 1, loop: false, priority: 50, maxInstances: 1, gainDb: 0, pitchJitter: 0, scope: 'broken', status: 'new' },
  { id: 'sfx_todo', bus: 'sfx', group: 'world', files: ['sfx/sfx_todo.ogg'], variants: 1, loop: false, priority: 50, maxInstances: 1, gainDb: 0, pitchJitter: 0, scope: 'boot', status: 'pending' },
  // Flood fodder: distinct ids so the per-sound gap and cap do not apply.
  ...Array.from({ length: 40 }, (_, i) => ({ id: `sfx_flood_${i}`, bus: 'sfx', group: 'world', files: [`sfx/sfx_flood_${i}.ogg`], variants: 1, loop: false, priority: 20, maxInstances: 4, gainDb: 0, pitchJitter: 0, scope: 'flood', status: 'new' })),
  ...Array.from({ length: 24 }, (_, i) => ({ id: `amb_loop_${i}`, bus: 'ambience', group: 'world', files: [`ambience/amb_loop_${i}.ogg`], variants: 1, loop: true, priority: 30, maxInstances: 1, gainDb: 0, pitchJitter: 0, scope: 'flood', spatial: '3d', status: 'new' })),
  ...Array.from({ length: 12 }, (_, i) => ({ id: `amb_near_${i}`, bus: 'ambience', group: 'portal', files: [`ambience/amb_near_${i}.ogg`], variants: 1, loop: true, priority: 80, maxInstances: 1, gainDb: 0, pitchJitter: 0, scope: 'flood', spatial: '3d', status: 'new' })),
  { id: 'bad', bus: 'nope', files: ['x.ogg'] },
  { id: 'ui_click', bus: 'ui', files: ['dupe.ogg'] },
];
const manifest = parseManifest({ version: 1, base: 'world/audio/', sounds });

// ---- pure helpers ------------------------------------------------------------------------------

// Manifest parsing: bad and duplicate entries are dropped; defaults fill in.
assert.equal(manifest.sounds.length, sounds.length - 2);
assert.equal(manifest.sounds.find((s) => s.id === 'sfx_gap')?.minGapMs, 100);
assert.equal(manifest.sounds.find((s) => s.id === 'ui_click')?.minGapMs, undefined);
assert.deepEqual(variantFiles(manifest.sounds[1]!, 'm4a'), ['sfx/sfx_step_stone_01.m4a', 'sfx/sfx_step_stone_02.m4a', 'sfx/sfx_step_stone_03.m4a']);
assert.deepEqual(variantFiles({ ...manifest.sounds[0]!, files: ['ui/only.ogg'] }, 'm4a'), ['ui/only.ogg']);
assert.equal(pickFormat(() => 'probably'), 'ogg');
assert.equal(pickFormat(() => ''), 'm4a');
assert.throws(() => parseManifest({}));

// Variation: never repeats immediately, stays in range; jitter stays inside its spread.
{
  let last = -1;
  for (let i = 0; i < 200; i++) {
    const next = nextVariant(4, last, Math.random);
    assert.ok(next >= 0 && next < 4);
    assert.notEqual(next, last);
    last = next;
  }
  assert.equal(nextVariant(1, 0), 0);
  assert.equal(nextVariant(2, 0, Math.random), 1, 'two variants alternate');
  assert.equal(jitterRate(0), 1);
  assert.ok(near(jitterRate(0.06, () => 0), 0.94));
  for (let i = 0; i < 500; i++) {
    const r = jitterRate(0.06);
    assert.ok(r >= 0.94 && r <= 1.06);
    const g = jitterGain(-6);
    assert.ok(g >= dbToGain(-6 - GAIN_JITTER_DB) && g <= dbToGain(-6 + GAIN_JITTER_DB));
  }
}

// Settings: parse, clamp, persist, slider curve.
{
  assert.equal(parseVolume('0.5', 1), 0.5);
  assert.equal(parseVolume('7', 1), 1);
  assert.equal(parseVolume('abc', 0.3), 0.3);
  assert.equal(parseVolume(null, 0.3), 0.3);
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  saveVolume('music', 0.333, storage);
  saveMuted(true, storage);
  const loaded = loadSoundSettings(storage);
  assert.equal(loaded.volumes.music, 0.33);
  assert.equal(loaded.volumes.sfx, DEFAULT_VOLUMES.sfx);
  assert.equal(loaded.muted, true);
  assert.equal(loadSoundSettings({ getItem: () => { throw new Error('off'); } }).muted, false);
  assert.equal(sliderGain(0.5), 0.25);
}

// Footsteps: steps by distance, alternate feet, none in the air.
{
  const clock = new FootstepClock();
  const steps: string[] = [];
  for (let i = 0; i < 60; i++) {
    const s = clock.advance(7.8, 1 / 60, true);
    if (s) steps.push(s.foot);
  }
  assert.equal(steps.length, 5);
  assert.deepEqual(steps.slice(0, 3), ['left', 'right', 'left']);
  assert.equal(clock.advance(7.8, 1, false), null);
  assert.ok(stepLength(16) > stepLength(7.8));
  assert.equal(surfaceAt(-300), 'gloss');
  assert.equal(surfaceAt(2), 'stone');
}

// The ?audiolog=1 log.
{
  assert.equal(audioLogRequested('?audiolog=1'), true);
  assert.equal(audioLogRequested('?x=2&audiolog=1'), true);
  assert.equal(audioLogRequested(''), false);
  assert.equal(audioLogRequested('?audiolog=0'), false);
  const log: AudioLogEntry[] = [];
  for (let i = 0; i < AUDIO_LOG_LIMIT + 10; i++) appendAudioLog(log, { t: i, from: 'a', to: 'b', reason: 'test' });
  assert.equal(log.length, AUDIO_LOG_LIMIT);
  assert.equal(log[0]!.t, 10, 'oldest entries dropped');
}

// ---- engine harness ----------------------------------------------------------------------------

interface Harness {
  engine: AudioEngine;
  ctx: FakeContext;
  fetched: string[];
  logs: string[];
  timers: (() => void)[];
  trace: string[];
}

function harness(options: { ctx?: FakeContext; missing?: string[]; random?: () => number } = {}): Harness {
  const ctx = options.ctx ?? new FakeContext();
  const fetched: string[] = [];
  const logs: string[] = [];
  const timers: (() => void)[] = [];
  const trace: string[] = [];
  let seq = 0;
  const engineOptions: EngineOptions = {
    createContext: () => ctx as unknown as AudioContext,
    fetchBytes: fakeFetch(fetched, new Set(options.missing ?? [])),
    baseUrl: '/',
    format: 'ogg',
    settings: { volumes: { ...DEFAULT_VOLUMES }, muted: false },
    random: options.random ?? (() => (seq = (seq * 9301 + 49297) % 233280) / 233280),
    debug: true,
    log: (m) => logs.push(m),
    schedule: (fn) => void timers.push(fn),
    trace: (from, to, reason) => void trace.push(`${from}:${to}:${reason}`),
  };
  return { engine: new AudioEngine(engineOptions), ctx, fetched, logs, timers, trace };
}

/** Manifest set, unlocked, and these scopes decoded. */
async function ready(h: Harness, ...scopes: string[]): Promise<void> {
  h.engine.setManifest(manifest);
  h.engine.unlock();
  for (const scope of scopes) await h.engine.loadScope(scope);
  await flush();
}

const last = (ctx: FakeContext): FakeSource => ctx.sources[ctx.sources.length - 1]!;
/** The chain after a source: [fade, gain, (panner)]. */
function chain(source: FakeSource): { fade: FakeGain; gain: FakeGain; out: FakeNode } {
  const fade = source.connections[0] as FakeGain;
  const gain = fade.connections[0] as FakeGain;
  return { fade, gain, out: gain.connections[0]! };
}
/** Follows the first connection from a node to the destination, by kind. */
function path(node: FakeNode): string[] {
  const kinds: string[] = [];
  for (let n: FakeNode | undefined = node; n; n = n.connections[0]) kinds.push(n.kind);
  return kinds;
}
function master(ctx: FakeContext): FakeGain {
  const compressorInput = (n: FakeNode): boolean => n.connections[0]?.kind === 'compressor';
  for (let n: FakeNode | undefined = chain(ctx.sources[0]!).gain; n; n = n.connections[0]) if (compressorInput(n)) return n as FakeGain;
  throw new Error('master not found');
}

async function main(): Promise<void> {
  await basics();
  await ducking();
  await limits();
  await variation();
  await spatial();
  await pooling();
  await lifecycle();
  await failures();
  console.log('audio-engine ok');
}

// ---- unlock, loading, waiting loops, music grid, volumes ---------------------------------------

async function basics(): Promise<void> {
  const h = harness();
  const { engine, ctx, fetched, logs } = h;
  ctx.durations.set('/world/audio/ambience/amb_plaza_bed.ogg', 24);

  // Before the manifest: a loop waits, a one-shot is dropped.
  const early = engine.play('amb_plaza_bed');
  assert.ok(early);
  const earlyClick = engine.play('ui_click');
  engine.setManifest(manifest);
  assert.equal(earlyClick?.done, true, 'a one-shot asked for before the manifest is dropped');
  assert.equal(early.done, false);

  // Before unlock: loading fetches bytes only; no context exists (no autoplay warning).
  await engine.loadScope('boot');
  assert.equal(engine.unlocked, false);
  assert.ok(fetched.includes('/world/audio/ui/ui_click.ogg'));
  assert.ok(fetched.includes('/world/audio/sfx/sfx_step_stone_03.ogg'));
  assert.equal(engine.play('ui_click'), null, 'one-shots before unlock are dropped');
  assert.equal(engine.play('sfx_todo'), null, 'pending entries are silent');
  assert.ok(!fetched.some((u) => u.includes('sfx_todo')), 'pending entries are never fetched');

  // Unlock: context built and resumed; the waiting loop starts once decoded.
  assert.equal(engine.running, false);
  engine.unlock();
  assert.equal(ctx.state, 'running');
  assert.equal(engine.running, true);
  assert.equal(ctx.statechangeListeners, 1);
  await flush(); await flush(); await flush();
  assert.equal(ctx.playing('amb_plaza_bed').length, 1, 'early loop started after unlock');
  assert.equal(ctx.playing('amb_plaza_bed')[0]!.loop, true);
  assert.ok(early.duration > 0);

  // One-shot plays on the ui bus; unknown ids are a logged-once no-op.
  await engine.load('ui_click');
  assert.ok(engine.play('ui_click'));
  assert.equal(engine.play('nope'), null);
  assert.equal(engine.play('nope'), null);
  assert.equal(logs.filter((l) => l.includes('"nope"')).length, 1, 'logged once');

  // Music with two takes: the scope skips it; one take is fetched; the loop runs on the bar grid
  // (31 bars at 100 BPM = 74.4 s), not the padded buffer end.
  await engine.loadScope('plaza');
  assert.equal(fetched.filter((u) => u.includes('mus_plaza_theme')).length, 0);
  ctx.durations.set('/world/audio/music/mus_plaza_theme_b.ogg', 74.43);
  const theme = engine.play('mus_plaza_theme', { variant: 1, fadeIn: 2 });
  await flush(); await flush(); await flush();
  assert.ok(theme && !theme.done);
  assert.deepEqual(fetched.filter((u) => u.includes('mus_plaza_theme')), ['/world/audio/music/mus_plaza_theme_b.ogg']);
  assert.equal(engine.isLoaded('mus_plaza_theme', 0), false);
  const themeSource = ctx.playing('mus_plaza_theme_b')[0]!;
  assert.ok(near(themeSource.loopEnd, 74.4), 'loopEnd on the bar grid');
  assert.equal(themeSource.playbackRate.value, 1, 'music is never pitch-jittered');
  // setGain right after a fade-in does not cancel the fade-in (separate fade and level stages).
  theme.setGain(0.5, 0.01);
  const { fade, gain } = chain(themeSource);
  assert.ok(near(fade.gain.valueAt(1), 0.5), 'fade-in still ramping at 1 s');
  assert.ok(near(fade.gain.valueAt(2), 1));
  assert.ok(near(gain.gain.valueAt(0.5), 0.5));
  theme.stop(0);
  themeSource.end();
  assert.equal(theme.done, true);

  // Volumes and mute land on the master gain; mute survives a volume change.
  engine.setMuted(true);
  engine.setVolume('master', 1);
  const m = master(ctx);
  assert.ok(near(m.gain.valueAt(1), 0, 1e-6));
  engine.setMuted(false);
  assert.ok(near(m.gain.valueAt(1), 1, 1e-6));

  // Limiter per spec.
  const compressor = m.connections[0] as unknown as { threshold: { value: number }; ratio: { value: number }; knee: { value: number }; attack: { value: number } };
  assert.equal(compressor.threshold.value, -6);
  assert.equal(compressor.ratio.value, 8);
  assert.equal(compressor.knee.value, 0);
  assert.equal(compressor.attack.value, 0.003);

  // Unload keeps buffers that are playing, drops the rest.
  for (const s of ctx.sources) if (!s.buffer?.tag.includes('amb_plaza_bed')) s.end();
  engine.unloadScope('boot');
  assert.equal(engine.isLoaded('ui_click'), false);
  assert.equal(engine.isLoaded('amb_plaza_bed'), true);
}

// ---- ducking ---------------------------------------------------------------------------------

async function ducking(): Promise<void> {
  const h = harness();
  const { engine, ctx } = h;
  await ready(h, 'plaza', 'boot');
  const theme = engine.play('mus_plaza_theme', { variant: 0 });
  await flush(); await flush();
  assert.ok(theme && !theme.done);
  const duckNode = chain(ctx.playing('mus_plaza_theme_a')[0]!).out as FakeGain; // the bus duck
  assert.equal(duckNode.kind, 'gain');
  const g = (t: number): number => duckNode.gain.valueAt(t);
  const db6 = dbToGain(-6);
  const db12 = dbToGain(-12);
  const db3 = dbToGain(-3);

  // Defaults: 30 ms attack, hold, 300 ms release.
  engine.duck('music', 6, 1);
  assert.ok(near(g(0.015), (1 + db6) / 2, 1e-3), 'linear attack');
  assert.ok(near(g(0.03), db6));
  assert.ok(near(g(1.03), db6), 'held');
  assert.ok(near(g(1.18), (1 + db6) / 2, 1e-3), 'releasing');
  assert.ok(near(g(1.33), 1), 'back after 300 ms');

  // A short shallow duck inside a long deep one does not end it.
  ctx.currentTime = 10;
  engine.duck('deep', { bus: 'music', db: -12, hold: 2 });
  ctx.currentTime = 10.5;
  engine.duck('music', 3, 0.2);
  assert.ok(near(g(10.8), db12), 'deepest wins during the short one');
  assert.ok(near(g(11.5), db12), 'still deep after the short one ended');
  assert.ok(near(g(12.03), db12));
  assert.ok(near(g(12.4), 1), 'released after the long hold');

  // A short deep duck inside a long shallow one: deep, then back to the shallow level, then up.
  ctx.currentTime = 20;
  engine.duck('shallow', { bus: 'music', db: -3, hold: 2 });
  ctx.currentTime = 20.5;
  engine.duck('hit', { bus: 'music', db: -12, attack: 0.01, hold: 0.3, release: 0.2 });
  assert.ok(near(g(20.51), db12));
  assert.ok(near(g(20.81), db12));
  assert.ok(near(g(21.2), db3), 'released to the shallow duck, not to 1');
  assert.ok(near(g(22.03), db3));
  assert.ok(near(g(22.4), 1));

  // Same key re-ducks in place (never multiplies); a held duck lasts until unduck.
  ctx.currentTime = 30;
  engine.duck('pause', { bus: 'music', db: -8 });
  engine.duck('pause', { bus: 'music', db: -8 });
  assert.ok(near(g(30.1), dbToGain(-8)), 'not -16 dB');
  assert.ok(near(g(100), dbToGain(-8)), 'held until unducked');
  ctx.currentTime = 31;
  engine.unduck('pause', 0.2);
  assert.ok(near(g(31.2), 1));

  // Stinger duck: −8 dB, 50 ms attack, held for its length, 500 ms release (via the director's duckKeyed).
  ctx.currentTime = 40;
  engine.duckKeyed('stinger:stg_arrival', { bus: 'music', ...STINGER_DUCK, hold: 2 });
  assert.ok(near(g(40.025), (1 + dbToGain(-8)) / 2, 1e-3));
  assert.ok(near(g(42.05), dbToGain(-8)));
  assert.ok(near(g(42.55), 1));

  // The ui bus is never ducked: no duck stage on its path at all.
  engine.duck('ui', 12);
  engine.duck('k', { bus: 'ui', db: 12 });
  engine.play('ui_click');
  assert.deepEqual(path(chain(last(ctx)).gain), ['gain', 'gain', 'gain', 'compressor', 'destination'], 'ui: level → volume → master → limiter');
  assert.deepEqual(path(chain(ctx.playing('mus_plaza_theme_a')[0]!).gain), ['gain', 'gain', 'gain', 'gain', 'compressor', 'destination'], 'music: level → duck → volume → master → limiter');

  // Stingers bypass the music duck (they are what the music ducks under).
  await engine.load('stg_arrival');
  engine.play('stg_arrival');
  assert.deepEqual(path(chain(last(ctx)).gain), ['gain', 'gain', 'gain', 'compressor', 'destination']);

  // fadeAll / restoreAll on the bus volumes, keeping sfx.
  ctx.currentTime = 50;
  engine.fadeAll(0.38, ['sfx']);
  const musicVolume = duckNode.connections[0] as FakeGain;
  assert.ok(near(musicVolume.gain.valueAt(50.38), 0));
  engine.restoreAll(0.3);
  assert.ok(near(musicVolume.gain.valueAt(52), sliderGain(DEFAULT_VOLUMES.music), 1e-4));
}

// ---- voice limits ------------------------------------------------------------------------------

async function limits(): Promise<void> {
  const h = harness();
  const { engine, ctx } = h;
  await ready(h, 'boot', 'flood');
  const live = (prefix: string): number => ctx.playing(prefix).length;

  // minGapMs: same-id starts inside the gap at no higher priority collapse; higher priority passes.
  assert.equal(DEFAULT_MIN_GAP_MS, 25);
  for (let i = 0; i < 30; i++) engine.play('sfx_emote_wave', { position: { x: i, y: 0, z: 0 }, priority: 30 });
  assert.equal(live('sfx_emote_wave'), 1, '30 remote emotes at the same instant collapse to one');
  assert.ok(engine.play('sfx_emote_wave', { priority: 70 }), 'the local emote is not blocked by the gap');
  ctx.currentTime += 0.02;
  assert.equal(engine.play('sfx_emote_wave', { priority: 30 }), null);
  ctx.currentTime += 0.01;
  assert.ok(engine.play('sfx_emote_wave', { priority: 30 }), 'past 25 ms');
  // The manifest's minGapMs (100 ms) and the per-play override.
  assert.ok(engine.play('sfx_gap'));
  ctx.currentTime += 0.05;
  assert.equal(engine.play('sfx_gap'), null);
  assert.ok(engine.play('sfx_gap', { minGapMs: 0 }));
  ctx.currentTime += 0.11;
  assert.ok(engine.play('sfx_gap'));

  // Per sound: maxInstances 3 steals the weakest (lowest priority, then oldest); a flood of
  // lower-priority copies never steals the higher-priority ones.
  for (const s of ctx.sources) s.end();
  ctx.currentTime = 10;
  const own = [];
  for (let i = 0; i < 3; i++) {
    own.push(engine.play('sfx_emote_wave', { priority: 70 }));
    ctx.currentTime += 0.05;
  }
  for (let i = 0; i < 20; i++) {
    assert.equal(engine.play('sfx_emote_wave', { priority: 30 }), null, 'refused');
    ctx.currentTime += 0.05;
  }
  assert.ok(own.every((v) => v && !v.done && ctx.playing('sfx_emote_wave').length === 3), 'nothing stolen by refused plays');
  const before = ctx.playing('sfx_emote_wave');
  engine.play('sfx_emote_wave', { priority: 70 });
  assert.equal(before[0]!.stoppedAt !== null, true, 'equal priority: the oldest is stolen');
  assert.ok(near(before[0]!.stoppedAt!, ctx.currentTime + 0.015), 'steal fade 15 ms');
  assert.equal(live('sfx_emote_wave'), 3);

  // Per bus: sfx cap 28; a flood of low-priority one-shots stays bounded; higher priority still plays.
  for (const s of ctx.sources) s.end();
  for (let i = 0; i < 40; i++) engine.play(`sfx_flood_${i}`);
  assert.equal(live('sfx_flood'), BUS_CAP.sfx, 'flood bounded by the sfx cap');
  assert.equal(ctx.sources.filter((s) => s.stoppedAt !== null && s.buffer?.tag.includes('flood')).length, 40 - BUS_CAP.sfx, 'equal priority: oldest stolen');
  ctx.currentTime += 1;
  assert.ok(engine.play('sfx_step_stone'), 'a priority-60 sound still plays');
  assert.equal(live(''), BUS_CAP.sfx);

  // Global cap 32: fill with ambience loops and sfx; a new one-shot steals the weakest anywhere.
  for (const s of ctx.sources) s.end();
  for (let i = 0; i < 20; i++) engine.play(`amb_loop_${i}`, { position: { x: i, y: 0, z: 0 } });
  for (let i = 0; i < 12; i++) engine.play(`sfx_flood_${i}`, { priority: 40 });
  assert.equal(live(''), VOICE_CAP);
  const oldestLoop = ctx.playing('amb_loop_0')[0]!;
  engine.play('sfx_flood_20', { priority: 40 });
  assert.notEqual(oldestLoop.stoppedAt, null, 'the weakest (an ambience loop at 30) is stolen');
  assert.equal(live(''), VOICE_CAP);
  assert.equal(engine.activeCount(), VOICE_CAP + 1, 'the stolen voice counts until it ends');
  oldestLoop.end();
  assert.equal(engine.activeCount(), VOICE_CAP);
  // An equal-priority loop does not displace a running loop; admit refuses before stopping anything.
  const stoppedBefore = ctx.sources.filter((s) => s.stoppedAt !== null).length;
  assert.equal(engine.play('amb_loop_22', { position: { x: 0, y: 0, z: 0 }, waitForLoad: false }), null);
  assert.equal(ctx.sources.filter((s) => s.stoppedAt !== null).length, stoppedBefore, 'admit picks, then stops only when accepted');
  assert.equal(engine.play('sfx_flood_30', { priority: 10 }), null, 'lower than everything: refused');
  assert.equal(ctx.sources.filter((s) => s.stoppedAt !== null).length, stoppedBefore);
}

// ---- variation ---------------------------------------------------------------------------------

async function variation(): Promise<void> {
  const h = harness({ random: Math.random });
  const { engine, ctx } = h;
  await ready(h, 'boot');
  const tags: string[] = [];
  for (let i = 0; i < 200; i++) {
    ctx.currentTime += 0.1;
    engine.play('sfx_step_stone');
    const source = last(ctx);
    tags.push(source.buffer!.tag);
    const rate = source.playbackRate.value;
    assert.ok(rate >= 0.94 && rate <= 1.06, `pitch ±6%: ${rate}`);
    const gain = chain(source).gain.gain.value;
    assert.ok(gain >= dbToGain(-8 - 1.5) - 1e-9 && gain <= dbToGain(-8 + 1.5) + 1e-9, `gain ±1.5 dB: ${gain}`);
    source.end();
  }
  for (let i = 1; i < tags.length; i++) assert.notEqual(tags[i], tags[i - 1], 'no immediate repeat');
  assert.equal(new Set(tags).size, 3, 'every variant used');
  // An explicit rate wins; ui with pitchJitter 0 gets no variation at all.
  ctx.currentTime += 0.1;
  engine.play('sfx_step_stone', { rate: 1.25 });
  assert.equal(last(ctx).playbackRate.value, 1.25);
  engine.play('ui_click');
  assert.equal(last(ctx).playbackRate.value, 1);
  assert.ok(near(chain(last(ctx)).gain.gain.value, dbToGain(-3)));
}

// ---- spatial -----------------------------------------------------------------------------------

async function spatial(): Promise<void> {
  const h = harness();
  const { engine, ctx } = h;
  await ready(h, 'portal:nobu', 'boot', 'flood');

  // Panner from the manifest; the caller's vector is copied, never kept.
  const at = { x: 56.4, y: 1, z: 77.7 };
  const hum = engine.play('amb_portal_hum_nobu', { position: at });
  assert.ok(hum);
  at.x = 999;
  const panner = chain(last(ctx)).out as FakePanner;
  assert.equal(panner.kind, 'panner');
  assert.equal(panner.distanceModel, 'inverse');
  assert.equal(panner.refDistance, 3);
  assert.equal(panner.maxDistance, 70);
  assert.equal(panner.rolloffFactor, 1.2);
  assert.equal(panner.panningModel, 'HRTF');
  assert.equal(panner.positionX.value, 56.4, 'position copied at play');
  // setPosition glides (no zipper) and skips unchanged positions.
  ctx.currentTime = 1;
  hum.setPosition({ x: 1, y: 2, z: 3 });
  assert.ok(near(panner.positionZ.valueAt(1 + SPATIAL_RAMP), 3));
  const events = panner.positionZ.events.length;
  hum.setPosition({ x: 1, y: 2, z: 3 });
  assert.equal(panner.positionZ.events.length, events, 'unchanged: no new events');
  // Moves while the clock stands still replace each other instead of stacking events.
  for (let i = 0; i < 50; i++) hum.setPosition({ x: i, y: 2, z: 3 });
  assert.ok(panner.positionX.events.length <= events + 1, `bounded events: ${panner.positionX.events.length}`);
  hum.stop(0);
  last(ctx).end();

  // Equal-power below priority 60; non-positional entries ignore the position.
  engine.play('sfx_step_stone', { position: { x: 0, y: 0, z: 0 }, priority: 25 });
  assert.equal((chain(last(ctx)).out as FakePanner).panningModel, 'equalpower');
  engine.play('ui_click', { position: { x: 0, y: 0, z: 0 } });
  assert.notEqual(chain(last(ctx)).out.kind, 'panner');

  // HRTF cap: at most 8 at once; a freed slot goes to the next one.
  assert.equal(HRTF_CAP, 8);
  for (const s of ctx.sources) s.end();
  const loops = Array.from({ length: 10 }, (_, i) => engine.play(`amb_near_${i}`, { position: { x: i, y: 0, z: 0 } }));
  const models = (): string[] => ctx.playing('amb_near_').map((s) => (chain(s).out as FakePanner).panningModel);
  assert.equal(models().filter((m) => m === 'HRTF').length, 8);
  assert.equal(models().filter((m) => m === 'equalpower').length, 2);
  loops[0]!.stop(0);
  ctx.sources.find((s) => s.buffer!.tag.endsWith('amb_near_0.ogg'))!.end();
  engine.play('amb_near_10', { position: { x: 0, y: 0, z: 0 } });
  assert.equal((chain(last(ctx)).out as FakePanner).panningModel, 'HRTF', 'slot freed by an ended voice');

  // Listener: AudioParams glide; unchanged frames add nothing; a stopped clock does not stack events.
  const l = ctx.listener as Record<string, { events: unknown[]; valueAt(t: number): number }>;
  ctx.currentTime = 5;
  engine.setListener({ x: 1, y: 2, z: 3 }, { x: 0, y: 0, z: -1 });
  assert.ok(near(l.positionX!.valueAt(5 + SPATIAL_RAMP), 1));
  assert.ok(near(l.upY!.valueAt(6), 1));
  const n = l.positionX!.events.length;
  engine.setListener({ x: 1, y: 2, z: 3 }, { x: 0, y: 0, z: -1 });
  assert.equal(l.positionX!.events.length, n);
  for (let i = 0; i < 100; i++) engine.setListener({ x: i, y: 2, z: 3 }, { x: 0, y: 0, z: -1 });
  assert.ok(l.positionX!.events.length <= n + 1, 'frozen clock: events replaced, not stacked');
  ctx.currentTime = 5.016;
  engine.setListener({ x: 7, y: 2, z: 3 }, { x: 1, y: 0, z: 0 });
  assert.ok(near(l.forwardX!.valueAt(5.016 + SPATIAL_RAMP), 1));
  engine.setListener({ x: 7, y: 2, z: 3 }, { x: 0, y: 0, z: 0 });
  assert.ok(near(l.forwardX!.valueAt(9), 1), 'a zero forward vector is ignored');

  // Edge fade: a positional loop reaches silence at maxDistance (inverse alone holds ~−17 dB there).
  // amb_loop_* use the default spatial (ref 2, max 60): the fade runs from 45.5 m to 60 m.
  for (const s of ctx.sources) s.end();
  ctx.currentTime = 7;
  engine.setListener({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 });
  const edgeLoop = engine.play('amb_loop_23', { position: { x: 50, y: 0, z: 0 } });
  assert.ok(edgeLoop);
  const edgeGainNode = chain(last(ctx)).gain;
  assert.ok(near(edgeGainNode.gain.value, (60 - 50) / (60 - 45.5)), 'starts at its edge level');
  assert.equal(edgeGainOf(50), edgeGainNode.gain.value);
  ctx.currentTime = 7.1;
  engine.setListener({ x: -15, y: 0, z: 0 }, { x: 0, y: 0, z: -1 });
  assert.ok(near(edgeGainNode.gain.valueAt(7.1 + SPATIAL_RAMP), 0), 'silent at maxDistance and beyond');
  edgeLoop.setGain(0.5);
  assert.ok(near(edgeGainNode.gain.valueAt(8), 0), 'setGain keeps the edge');
  ctx.currentTime = 8;
  edgeLoop.setPosition({ x: 10, y: 0, z: 0 });
  assert.ok(near(edgeGainNode.gain.valueAt(8 + SPATIAL_RAMP), 0.5), 'moving the source in brings it back');
  // One-shots keep the plain inverse curve.
  ctx.currentTime = 9;
  engine.play('sfx_step_stone', { position: { x: 58, y: 0, z: 0 }, priority: 70 });
  assert.ok(chain(last(ctx)).gain.gain.value > 0);

  // Legacy listener (no AudioParams): setPosition / setOrientation.
  const legacy = harness({ ctx: new FakeContext({ legacyListener: true }) });
  legacy.engine.setManifest(manifest);
  legacy.engine.unlock();
  legacy.engine.setListener({ x: 1, y: 2, z: 3 }, { x: 0, y: 0, z: -1 });
  assert.deepEqual((legacy.ctx.listener as LegacyListener).calls, ['pos 1,2,3', 'ori 0,0,-1,0,1,0']);
}

// ---- pooling -----------------------------------------------------------------------------------

async function pooling(): Promise<void> {
  const h = harness();
  const { engine, ctx } = h;
  await ready(h, 'boot');
  const v = engine.play('sfx_step_stone', { position: { x: 1, y: 0, z: 0 }, priority: 70 });
  assert.ok(v);
  const source = last(ctx);
  const { fade, gain, out } = chain(source);
  const created = { ...ctx.created };
  v.stop(0.1);
  source.end();
  assert.equal(v.done, true);
  for (const node of [source, fade, gain, out]) assert.equal(node.connections.length, 0, `${node.kind} disconnected on end`);
  ctx.currentTime += 1;
  engine.play('sfx_step_stone', { position: { x: 5, y: 0, z: 0 }, priority: 20 });
  const next = chain(last(ctx));
  assert.equal(ctx.created.gain, created.gain, 'gains reused');
  assert.equal(ctx.created.panner, created.panner, 'panner reused');
  assert.equal(ctx.created.source, created.source + 1, 'sources are always new');
  assert.ok([fade, gain].includes(next.fade) && [fade, gain].includes(next.gain));
  assert.equal(next.out, out);
  assert.equal(next.fade.gain.valueAt(ctx.currentTime + 1), 1, 'stop fade reset on reuse');
  assert.equal((next.out as FakePanner).panningModel, 'equalpower', 'panner re-set up for the new voice');
  assert.equal((next.out as FakePanner).positionX.valueAt(ctx.currentTime + 1), 5);
  // Pool size is capped.
  for (const s of ctx.sources) s.end();
  const voices = [];
  for (let i = 0; i < 40; i++) voices.push(engine.play(`sfx_flood_${i % 28}`, { position: { x: i, y: 0, z: 0 } }));
  for (const s of [...ctx.sources]) s.end();
  const pool = (engine as unknown as { pool: NodePool }).pool;
  assert.ok(pool.size.gain <= POOL_CAP.gain && pool.size.panner <= POOL_CAP.panner, JSON.stringify(pool.size));
  assert.equal(engine.activeCount(), 0, 'every ended voice released');
}

// ---- lifecycle: interruptions, hidden tab, bfcache, unload, closed context ---------------------

async function lifecycle(): Promise<void> {
  const h = harness();
  const { engine, ctx, timers, trace } = h;
  await ready(h, 'boot', 'plaza');
  engine.play('amb_plaza_bed');
  await flush(); await flush();
  const m = master(ctx);
  const level = sliderGain(DEFAULT_VOLUMES.master);

  // iOS interruption: the engine tries to resume at once; while it cannot, one-shots are dropped
  // (no burst later); the next gesture resumes.
  ctx.blockResume = true;
  const resumes = ctx.resumes;
  ctx.setState('interrupted');
  assert.equal(ctx.resumes, resumes + 1, 'resume tried on statechange');
  assert.equal(engine.unlocked, true);
  assert.equal(engine.running, false, 'unlocked but not running while interrupted');
  assert.equal(engine.play('ui_click'), null, 'one-shots dropped while interrupted');
  ctx.blockResume = false;
  engine.unlock();
  assert.equal(ctx.state, 'running', 'gesture resumes an interrupted context');
  ctx.currentTime += 1;
  assert.ok(engine.play('ui_click'));
  // A browser suspend while visible also resumes.
  ctx.setState('suspended');
  assert.equal(ctx.state, 'running');
  assert.ok(trace.includes('context:interrupted:statechange'));

  // Hidden tab: master fades over 50 ms, then the context suspends.
  ctx.currentTime = 10;
  const suspends = ctx.suspends;
  engine.setHidden(true);
  assert.ok(near(m.gain.valueAt(10 + HIDE_FADE), 0));
  assert.equal(ctx.suspends, suspends, 'not suspended before the fade');
  assert.equal(timers.length, 1);
  timers.shift()!();
  assert.equal(ctx.state, 'suspended');
  ctx.setState('suspended');
  assert.equal(ctx.state, 'suspended', 'our own suspend is not undone');
  engine.unlock();
  assert.equal(ctx.state, 'suspended', 'no resume while hidden');
  assert.equal(engine.play('ui_click'), null, 'one-shots dropped while hidden');
  // Visible: resume, master back over 150 ms.
  ctx.currentTime = 11;
  engine.setHidden(false);
  assert.equal(ctx.state, 'running');
  assert.ok(near(m.gain.valueAt(11 + SHOW_FADE / 2), level / 2, 1e-3));
  assert.ok(near(m.gain.valueAt(11 + SHOW_FADE), level));
  // A quick hide/show: the late suspend from the first hide does nothing.
  engine.setHidden(true);
  engine.setHidden(false);
  timers.shift()!();
  assert.equal(ctx.state, 'running');

  // Back/forward cache, events in the order browsers send them on leaving and coming back.
  ctx.currentTime = 20;
  engine.setHidden(true);
  engine.pageHide(true);
  assert.equal(ctx.state, 'suspended', 'cached page suspends');
  engine.fadeAll(0.38, ['sfx']);
  engine.setHidden(false);
  assert.equal(ctx.state, 'suspended', 'visible while still cached: wait for pageshow');
  engine.pageShow(true);
  assert.equal(ctx.state, 'running', 'pageshow resumes');
  assert.ok(near(m.gain.valueAt(20 + SHOW_FADE), level));
  for (const t of timers.splice(0)) t();
  assert.equal(ctx.state, 'running', 'stale hidden-tab timer ignored');
  // pageshow first, visibilitychange after: still resumes once both are true.
  engine.setHidden(true);
  engine.pageHide(true);
  engine.pageShow(true);
  assert.equal(ctx.state, 'suspended');
  engine.setHidden(false);
  assert.equal(ctx.state, 'running');
  engine.pageShow(false);

  // Unload (pagehide, not persisted): every voice ends and is disconnected, the context closes.
  const bed = ctx.playing('amb_plaza_bed')[0]!;
  engine.pageHide(false);
  assert.equal(ctx.state, 'closed');
  assert.equal(engine.unlocked, false);
  assert.equal(engine.activeCount(), 0);
  assert.equal(bed.connections.length, 0);
  assert.equal(ctx.statechangeListeners, 0);
  // Nothing throws on a closed context, and nothing reaches it.
  const created = { ...ctx.created };
  assert.equal(engine.play('ui_click'), null);
  engine.duck('music', 6);
  engine.unduck('x');
  engine.fadeAll(0.3);
  engine.restoreAll();
  engine.setListener({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 });
  engine.setVolume('music', 0.2);
  engine.setHidden(true);
  engine.setHidden(false);
  assert.deepEqual(ctx.created, created);
  // A later gesture (the page was kept after all) builds a fresh context.
  const fresh = new FakeContext();
  (engine as unknown as { options: { createContext: () => unknown } }).options.createContext = () => fresh;
  engine.pageShow(true);
  engine.unlock();
  assert.equal(fresh.state, 'running');
  assert.ok(engine.play('ui_click'), 'decoded buffers survive the context');

  // The browser closes the context by itself: torn down, never thrown.
  fresh.setState('closed');
  assert.equal(engine.unlocked, false);
  assert.equal(engine.play('ui_click'), null);

  // Context creation failing in the gesture: silent, logged once.
  const broken = harness();
  (broken.engine as unknown as { options: { createContext: () => unknown } }).options.createContext = () => {
    throw new Error('no audio device');
  };
  broken.engine.unlock();
  broken.engine.unlock();
  assert.equal(broken.engine.unlocked, false);
  assert.equal(broken.logs.filter((l) => l.includes('could not start')).length, 1);
}

// ---- fetch and decode failures ----------------------------------------------------------------

async function failures(): Promise<void> {
  const h = harness({ missing: ['/world/audio/sfx/sfx_missing.ogg'] });
  h.ctx.undecodable.add('/world/audio/sfx/sfx_garbled.ogg');
  await ready(h, 'broken');
  for (let i = 0; i < 3; i++) {
    assert.equal(h.engine.play('sfx_missing'), null);
    assert.equal(h.engine.play('sfx_garbled'), null);
  }
  assert.equal(h.logs.filter((l) => l.includes('sfx_missing failed to load')).length, 1, '404 logged once');
  assert.equal(h.logs.filter((l) => l.includes('sfx_garbled failed to decode')).length, 1, 'decode error logged once');
  assert.equal(h.fetched.filter((u) => u.includes('sfx_missing')).length, 1, 'not refetched');
  const loop = h.engine.play('sfx_missing', { loop: true });
  await flush(); await flush();
  assert.equal(loop?.done, true, 'a waiting loop of a failed sound gives up');
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
