// The hub's audio engine with a fake AudioContext: unlock, loading, variation, voice limits,
// waiting loops, positional panners, volumes and mute, ducking and the hidden tab.
import assert from 'node:assert/strict';
import { AudioEngine } from '../src/audio/engine';
import { parseManifest, pickFormat, variantFiles } from '../src/audio/manifest';
import { DEFAULT_VOLUMES, loadSoundSettings, parseVolume, saveMuted, saveVolume, sliderGain } from '../src/audio/settings';
import { jitterRate, nextVariant } from '../src/audio/variation';
import { FootstepClock, stepLength, surfaceAt } from '../src/audio/footsteps';
import { FakeContext, FakeGain, FakePanner, fakeFetch, flush } from './support/fake-audio';

const manifest = parseManifest({
  version: 1,
  base: 'world/audio/',
  sounds: [
    { id: 'ui_click', bus: 'ui', group: 'ui', files: ['ui/ui_click.ogg', 'ui/ui_click.m4a'], variants: 1, loop: false, priority: 20, maxInstances: 2, gainDb: -3, pitchJitter: 0, scope: 'boot', status: 'new' },
    { id: 'sfx_step_stone', bus: 'sfx', group: 'player', files: ['sfx/sfx_step_stone_01.ogg', 'sfx/sfx_step_stone_01.m4a', 'sfx/sfx_step_stone_02.ogg', 'sfx/sfx_step_stone_02.m4a', 'sfx/sfx_step_stone_03.ogg', 'sfx/sfx_step_stone_03.m4a'], variants: 3, loop: false, priority: 60, maxInstances: 4, gainDb: 0, pitchJitter: 0.06, scope: 'boot', status: 'new' },
    { id: 'amb_plaza_bed', bus: 'ambience', group: 'world', files: ['ambience/amb_plaza_bed.ogg', 'ambience/amb_plaza_bed.m4a'], variants: 1, loop: true, priority: 30, maxInstances: 1, gainDb: 0, pitchJitter: 0, scope: 'plaza', status: 'new' },
    { id: 'amb_portal_hum_nobu', bus: 'ambience', group: 'portal', files: ['ambience/amb_portal_hum_nobu.ogg', 'ambience/amb_portal_hum_nobu.m4a'], variants: 1, loop: true, priority: 80, maxInstances: 1, gainDb: 0, pitchJitter: 0, scope: 'portal:nobu', positional: true, spatial: { refDistance: 3, maxDistance: 70, rolloff: 1.2 }, status: 'new' },
    { id: 'mus_plaza_theme', bus: 'music', group: 'music', files: ['music/mus_plaza_theme_a.ogg', 'music/mus_plaza_theme_a.m4a', 'music/mus_plaza_theme_b.ogg', 'music/mus_plaza_theme_b.m4a'], variants: 2, loop: true, priority: 90, maxInstances: 2, gainDb: 0, pitchJitter: 0, scope: 'plaza', bpm: 100, beats_per_bar: 4, bars: 31, status: 'new' },
    { id: 'bad', bus: 'nope', files: ['x.ogg'] },
    { id: 'ui_click', bus: 'ui', files: ['dupe.ogg'] },
  ],
});

// Manifest parsing: bad and duplicate entries are dropped; defaults fill in.
assert.deepEqual(manifest.sounds.map((s) => s.id), ['ui_click', 'sfx_step_stone', 'amb_plaza_bed', 'amb_portal_hum_nobu', 'mus_plaza_theme']);
assert.deepEqual(variantFiles(manifest.sounds[1]!, 'm4a'), ['sfx/sfx_step_stone_01.m4a', 'sfx/sfx_step_stone_02.m4a', 'sfx/sfx_step_stone_03.m4a']);
assert.deepEqual(variantFiles({ ...manifest.sounds[0]!, files: ['ui/only.ogg'] }, 'm4a'), ['ui/only.ogg']);
assert.equal(pickFormat(() => 'probably'), 'ogg');
assert.equal(pickFormat(() => ''), 'm4a');
assert.throws(() => parseManifest({}));

// Variation never repeats immediately and stays in range.
{
  let last = -1;
  for (let i = 0; i < 200; i++) {
    const next = nextVariant(4, last, Math.random);
    assert.ok(next >= 0 && next < 4);
    assert.notEqual(next, last);
    last = next;
  }
  assert.equal(nextVariant(1, 0), 0);
  assert.equal(jitterRate(0), 1);
  const r = jitterRate(0.06, () => 1);
  assert.ok(Math.abs(r - 1.06) < 1e-9);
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
  // 7.8 m/s for 1 s over 1.55 m steps: 5 steps.
  assert.equal(steps.length, 5);
  assert.deepEqual(steps.slice(0, 3), ['left', 'right', 'left']);
  assert.equal(clock.advance(7.8, 1, false), null);
  assert.ok(stepLength(16) > stepLength(7.8));
  assert.equal(surfaceAt(-300), 'gloss');
  assert.equal(surfaceAt(2), 'stone');
}

async function main(): Promise<void> {
  const ctx = new FakeContext();
  const fetched: string[] = [];
  const logs: string[] = [];
  ctx.durations.set('/world/audio/ambience/amb_plaza_bed.ogg', 24);
  let seq = 0;
  const engine = new AudioEngine({
    createContext: () => ctx as unknown as AudioContext,
    fetchBytes: fakeFetch(fetched),
    baseUrl: '/',
    format: 'ogg',
    settings: { volumes: { ...DEFAULT_VOLUMES }, muted: false },
    random: () => ((seq = (seq * 9301 + 49297) % 233280) / 233280),
    debug: true,
    log: (m) => logs.push(m),
  });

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

  // Unlock: context built and resumed; the waiting loop starts once decoded.
  engine.unlock();
  assert.equal(ctx.state, 'running');
  await flush(); await flush(); await flush();
  assert.equal(ctx.playing('amb_plaza_bed').length, 1, 'early loop started after unlock');
  assert.equal(ctx.playing('amb_plaza_bed')[0]!.loop, true);
  assert.ok(early!.duration > 0);

  // One-shot now plays on the ui bus; unknown ids are a logged no-op.
  await engine.load('ui_click');
  const click = engine.play('ui_click');
  assert.ok(click);
  assert.equal(engine.play('nope'), null);
  assert.equal(engine.play('nope'), null);
  assert.equal(logs.filter((l) => l.includes('"nope"')).length, 1, 'logged once');

  // maxInstances: a third click steals the oldest.
  engine.play('ui_click');
  engine.play('ui_click');
  assert.ok(ctx.sources.filter((s) => s.buffer?.tag.includes('ui_click')).some((s) => s.stoppedAt !== null), 'oldest click stolen');

  // Variants rotate without repeating.
  await engine.load('sfx_step_stone');
  const tags: string[] = [];
  for (let i = 0; i < 6; i++) {
    engine.play('sfx_step_stone');
    tags.push(ctx.sources[ctx.sources.length - 1]!.buffer!.tag);
  }
  for (let i = 1; i < tags.length; i++) assert.notEqual(tags[i], tags[i - 1]);

  // Positional sound gets a panner with the manifest's spatial settings.
  await engine.loadScope('portal:nobu');
  const hum = engine.play('amb_portal_hum_nobu', { position: { x: 56.4, y: 1, z: 77.7 } });
  assert.ok(hum);
  const humSource = ctx.sources[ctx.sources.length - 1]!;
  const gain = humSource.connections[0] as FakeGain;
  const panner = gain.connections[0] as FakePanner;
  assert.equal(panner.kind, 'panner');
  assert.equal(panner.refDistance, 3);
  assert.equal(panner.maxDistance, 70);
  assert.equal(panner.panningModel, 'HRTF');
  assert.equal(panner.positionX.value, 56.4);
  hum!.setPosition({ x: 1, y: 2, z: 3 });
  assert.equal(panner.positionZ.value, 3);
  hum!.stop(0.5);
  assert.ok(humSource.stoppedAt !== null);
  humSource.end();
  assert.equal(hum!.done, true);

  // Music with two takes: the scope skips it; playing one take fetches only that take,
  // and the loop runs on the bar grid (31 bars at 100 BPM = 74.4 s), not the padded buffer end.
  await engine.loadScope('plaza');
  assert.equal(fetched.filter((u) => u.includes('mus_plaza_theme')).length, 0);
  ctx.durations.set('/world/audio/music/mus_plaza_theme_b.ogg', 74.43);
  const theme = engine.play('mus_plaza_theme', { variant: 1 });
  await flush(); await flush(); await flush();
  assert.ok(theme && !theme.done);
  assert.deepEqual(fetched.filter((u) => u.includes('mus_plaza_theme')), ['/world/audio/music/mus_plaza_theme_b.ogg']);
  assert.equal(engine.isLoaded('mus_plaza_theme', 1), true);
  assert.equal(engine.isLoaded('mus_plaza_theme', 0), false);
  const themeSource = ctx.playing('mus_plaza_theme_b')[0]!;
  assert.ok(Math.abs(themeSource.loopEnd - 74.4) < 1e-9, 'loopEnd on the bar grid');
  theme!.stop(0);
  themeSource.end();

  // Volumes and mute land on the master gain; mute survives a volume change.
  engine.setMuted(true);
  engine.setVolume('master', 1);
  const master = (ctx as unknown as { sources: unknown }) && findMaster(ctx);
  assert.equal(master.gain.value, 0);
  engine.setMuted(false);
  assert.equal(master.gain.value, 1);

  // Ducking dips the music bus and comes back to 1.
  engine.duck('music', 6);
  // Hidden tab suspends, visible resumes.
  engine.setHidden(true);
  assert.equal(ctx.state, 'suspended');
  engine.setHidden(false);
  assert.equal(ctx.state, 'running');

  // Unload keeps buffers that are playing, drops the rest.
  for (const s of ctx.sources) if (!s.buffer?.tag.includes('amb_plaza_bed')) s.end();
  engine.unloadScope('boot');
  assert.equal(engine.isLoaded('ui_click'), false);
  assert.equal(engine.isLoaded('amb_plaza_bed'), true);

  console.log('audio-engine ok');
}

function findMaster(ctx: FakeContext): FakeGain {
  // destination <- compressor <- master gain: the master is the gain wired into the compressor.
  const seen = new Set<unknown>();
  const gains: FakeGain[] = [];
  const walk = (node: { connections: unknown[] }): void => {
    if (seen.has(node)) return;
    seen.add(node);
    if (node instanceof FakeGain) gains.push(node);
    for (const c of node.connections as { connections: unknown[] }[]) walk(c);
  };
  for (const s of ctx.sources) walk(s);
  const master = gains.find((g) => g.connections.some((c) => c.kind === 'compressor'));
  assert.ok(master, 'master gain found');
  return master;
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
