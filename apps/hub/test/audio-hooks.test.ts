// World and social audio (src/audio/hooks.ts) driven by AudioFrames against a recording port.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PAD_SOUND_HINT, RemoteStepPool, createHubAudio, nextThemeVariant, type AudioFrame, type AudioPort, type HubAudioSetup, type RemoteStep } from '../src/audio/hooks';
import type { PlayOptions, Vec3, Voice } from '../src/audio/engine';
import { parseManifest } from '../src/audio/manifest';

interface Played {
  id: string;
  options: PlayOptions;
  /** Position at play time (the engine keeps the reference; the caller may move it later). */
  at: Vec3 | null;
  voice: Voice & { stopped: number | null; gain: number; gains: number };
}

const manifest = parseManifest(JSON.parse(readFileSync(join(import.meta.dirname, '../public/world/audio/sound_manifest.json'), 'utf8')));
const manifestEntry = (id: string) => manifest.sounds.find((s) => s.id === id);

/** A fake facade that records everything. `entry` reads the shipped manifest when `withManifest`. */
function recordingPort(withManifest = false) {
  const rec = {
    played: [] as Played[],
    scopes: [] as string[],
    directorInputs: [] as unknown[],
    calls: [] as string[],
    listener: [] as { position: Vec3; forward: Vec3; up: Vec3 | undefined }[],
    unlocked: false,
    muted: false,
  };
  const port: AudioPort = {
    play(id, options = {}) {
      const voice = {
        id,
        done: false,
        startedAt: 0,
        duration: 1,
        stopped: null as number | null,
        gain: 1,
        gains: 0,
        stop(fade = 0) {
          this.stopped = fade;
          this.done = true;
        },
        setGain(gain: number) {
          this.gain = gain;
          this.gains += 1;
        },
        setPosition() {},
        setLowpass() {},
      };
      rec.played.push({ id, options, at: options.position ? { ...options.position } : null, voice });
      return voice;
    },
    loadScope: (s) => void rec.scopes.push(s),
    setListener: (position, forward, up) => void rec.listener.push({ position, forward, up }),
    startDirector: (config) => void rec.calls.push(`director:${JSON.stringify(config.themeVariant)}`),
    updateDirector: (input) => void rec.directorInputs.push(input),
    stinger: (id) => void rec.calls.push(`stinger:${id}`),
    leave: () => void rec.calls.push('leave'),
    resume: () => void rec.calls.push('resume'),
    afterFirstFrame: () => void rec.calls.push('afterFirstFrame'),
    unlock: () => void rec.calls.push('unlock'),
    get unlocked() {
      return rec.unlocked;
    },
    toggleMute: () => (rec.muted = !rec.muted),
    ...(withManifest ? { entry: manifestEntry } : {}),
  };
  const live = (id: string) => rec.played.filter((p) => p.id === id && !p.voice.done);
  const count = (id: string) => rec.played.filter((p) => p.id === id).length;
  return { port, rec, live, count };
}

const EMPTY: HubAudioSetup = { portals: [], emitters: [], clubDoor: null, barSpeakers: [], arrival: false, themeVariant: 0 };

/** A frame whose listener follows the player (head height) unless given. */
function frameOf(over: Partial<AudioFrame> = {}): AudioFrame {
  const player = over.player ?? { x: 0, y: 1, z: 0 };
  return {
    dt: 1 / 60,
    listener: { x: player.x, y: player.y + 0.6, z: player.z },
    forward: { x: 0, y: 0, z: -1 },
    player,
    grounded: true,
    vy: 0,
    speed: 0,
    traveling: false,
    dwell: null,
    present: 0,
    ...over,
  };
}

// ---- The plaza walk-through ------------------------------------------------------------------
{
  const { port, rec, live, count } = recordingPort();
  const { played, scopes, directorInputs, calls } = rec;
  const nobu = { x: 0, y: 2, z: -96 };
  const hub = createHubAudio(port, {
    portals: [{ id: 'nobu', position: nobu }, { id: 'sproto-racer', position: { x: 96, y: 2, z: 0 } }],
    emitters: [
      { id: 'amb_waterfall', position: { x: 0, y: 0, z: 40 }, radius: 30 },
      { id: 'amb_neon_buzz', position: { x: 0, y: -298, z: 0 }, radius: 14, bar: true },
    ],
    clubDoor: { x: 60, y: 1, z: 60 },
    barSpeakers: [{ x: -13.4, y: -294.5, z: 18 }],
    arrival: true,
    themeVariant: 1,
  });
  const frame = (over: Partial<AudioFrame> = {}) => hub.frame(frameOf(over));

  // A Relic from the trip lands before the first gesture: it waits for unlock (after the arrival sting).
  hub.relicsGained();
  hub.verseGained();
  assert.ok(!calls.includes('stinger:stg_relic_gain'));
  hub.firstFrame();
  hub.firstFrame();
  assert.deepEqual(calls, ['afterFirstFrame', 'director:1'], 'first frame starts once with the visit take');
  calls.length = 0;

  // Standing at the centre: beds and the waterfall (30 m radius, 40 m away: not yet).
  frame();
  assert.equal(live('amb_plaza_bed').length, 1);
  assert.equal(live('amb_plaza_crowd').length, 1);
  assert.equal(live('amb_waterfall').length, 0);
  assert.equal(live('amb_bar_room').length, 0);
  assert.equal(count('sfx_arrive_whoosh'), 0, 'arrival whoosh waits for unlock');
  rec.unlocked = true;
  frame();
  assert.equal(count('sfx_arrive_whoosh'), 1);
  frame();
  assert.equal(count('sfx_arrive_whoosh'), 1);
  assert.ok(!calls.includes('stinger:stg_relic_gain'), 'not on top of the arrival sting');
  for (let i = 0; i < 150; i++) frame();
  assert.deepEqual(calls.filter((c) => c.startsWith('stinger:')), ['stinger:stg_relic_gain'], 'once, the Relic wins over Verse');
  assert.equal(count('sfx_verse_gain'), 0);

  // Walk 2 s at 7.8 m/s: about one step per 1.55 m, no repeats in the same frame.
  const before = count('sfx_step_stone');
  for (let i = 0; i < 120; i++) frame({ speed: 7.8 });
  const steps = count('sfx_step_stone') - before;
  assert.ok(steps >= 9 && steps <= 11, `steps ${steps}`);

  // Jump and land after a short hop: one jump, one land, no heavy.
  frame({ grounded: false, vy: 8 });
  for (let i = 0; i < 30; i++) frame({ grounded: false, vy: 8 - i * 0.5 });
  frame({ grounded: true });
  assert.equal(count('sfx_jump'), 1);
  assert.equal(count('sfx_land'), 1);
  assert.equal(count('sfx_land_heavy'), 0);

  // A long fall: wind comes in (gain set once at fall speed, not every frame), heavy landing, wind stops.
  for (let i = 0; i < 100; i++) frame({ grounded: false, vy: -25 });
  assert.equal(live('sfx_fly_whoosh').length, 1);
  assert.equal(live('sfx_fly_whoosh')[0]!.voice.gains, 1, 'wind gain changes only when the speed does');
  frame({ grounded: true });
  assert.equal(count('sfx_land_heavy'), 1);
  assert.equal(live('sfx_fly_whoosh').length, 0);

  // Walking toward NOBU: the scope loads first, then the hum, then the music hint, then the approach.
  frame({ player: { x: 0, y: 1, z: -96 + 45 } });
  assert.ok(scopes.includes('portal:nobu'));
  assert.equal(live('amb_portal_hum_nobu').length, 1);
  assert.equal(live('mus_portal_nobu').length, 0);
  frame({ player: { x: 0, y: 1, z: -96 + 20 } });
  assert.equal(live('mus_portal_nobu').length, 1);
  assert.equal(count('sfx_portal_approach'), 0);
  frame({ player: { x: 0, y: 1, z: -96 + 10 } });
  assert.equal(count('sfx_portal_approach'), 1);
  assert.deepEqual(played.find((p) => p.id === 'sfx_portal_approach')!.options.position, nobu);
  const last = directorInputs[directorInputs.length - 1] as { portal: { id: string; distance: number } | null; zone: string };
  assert.equal(last.portal?.id, 'nobu');
  assert.ok(Math.abs(last.portal!.distance - 10) < 1e-9);
  assert.equal(last.zone, 'plaza');
  // The ring id uses underscores in sound ids.
  frame({ player: { x: 96, y: 1, z: 30 } });
  assert.equal(live('amb_portal_hum_sproto_racer').length, 1);
  assert.ok(scopes.includes('portal:sproto-racer'));

  // Dwell charge once per ring entry.
  frame({ player: { x: 0, y: 1, z: -96 }, dwell: { id: 'nobu', elapsed: 0.1 } });
  frame({ player: { x: 0, y: 1, z: -96 }, dwell: { id: 'nobu', elapsed: 0.2 } });
  assert.equal(count('sfx_portal_dwell'), 1);

  // Into the Bar: plaza beds and hums fade, Bar room and neon start, bar scope loads.
  frame({ player: { x: 0, y: -299, z: 0 } });
  assert.equal(live('amb_plaza_bed').length, 0);
  assert.equal(live('amb_portal_hum_nobu').length, 0);
  assert.equal(live('amb_bar_room').length, 1);
  assert.equal(live('amb_neon_buzz').length, 1);
  assert.ok(scopes.includes('bar'));
  assert.equal((directorInputs[directorInputs.length - 1] as { zone: string }).zone, 'bar');
  for (let i = 0; i < 30; i++) frame({ player: { x: 0, y: -299, z: 0 }, speed: 7.8 });
  assert.ok(count('sfx_step_gloss') > 0, 'gloss floor in the Bar');

  // Back out.
  frame();
  assert.equal(live('amb_bar_room').length, 0);
  assert.equal(live('amb_plaza_bed').length, 1);

  // Remote footsteps only near the listener, positional; a teleport is not a step.
  const remoteBefore = count('sfx_step_stone');
  let rx = 2;
  for (let i = 0; i < 60; i++) {
    rx += 7.8 / 60;
    frame({ remotes: [{ key: 7, position: { x: rx, y: 1, z: 0 }, grounded: true }, { key: 8, position: { x: 50 + rx, y: 1, z: 0 }, grounded: true }] });
  }
  const remoteSteps = played.slice(-200).filter((p) => p.id === 'sfx_step_stone' && p.at).length;
  assert.ok(remoteSteps >= 4 && remoteSteps <= 6, `remote steps ${remoteSteps}`);
  assert.ok(played.filter((p) => p.id === 'sfx_step_stone' && p.at).every((p) => p.at!.x < 20), 'far remote silent');
  assert.ok(count('sfx_step_stone') > remoteBefore);
  const jumped = count('sfx_step_stone');
  frame({ remotes: [{ key: 7, position: { x: rx + 40, y: 1, z: 0 }, grounded: true }] });
  frame({ remotes: [{ key: 7, position: { x: rx + 40, y: 1, z: 0 }, grounded: true }] });
  assert.equal(count('sfx_step_stone'), jumped, 'a snapshot jump is not a step');

  // Presence: nothing in the first seconds after going online, then one sound per change, rate-limited.
  hub.connection('online');
  assert.equal(count('ui_connection_back'), 1);
  frame({ present: 3 });
  frame({ present: 5 });
  assert.equal(count('sfx_player_join'), 0, 'grace after connecting');
  for (let i = 0; i < 6 * 60; i++) frame({ present: 5 });
  frame({ present: 6 });
  frame({ present: 5 });
  assert.equal(count('sfx_player_join'), 1);
  assert.equal(count('sfx_player_leave'), 0, 'rate-limited');
  for (let i = 0; i < 2 * 60; i++) frame({ present: 5 });
  frame({ present: 4 });
  assert.equal(count('sfx_player_leave'), 1);

  // Emotes: own is 2D at once, a remote one is positional on the next frame.
  hub.emote('wave');
  hub.emote('cheer', { x: 1, y: 1, z: 1 });
  assert.equal(played.find((p) => p.id === 'sfx_emote_wave')!.options.position, undefined);
  assert.equal(count('sfx_emote_cheer'), 0, 'remote emotes wait for the frame');
  frame();
  assert.deepEqual(played.find((p) => p.id === 'sfx_emote_cheer')!.options.position, { x: 1, y: 1, z: 1 });

  // Relics and mute.
  hub.relicsGained();
  assert.ok(calls.includes('stinger:stg_relic_gain'));
  assert.equal(hub.toggleMute(), true);
  assert.equal(hub.toggleMute(), false);

  // Leaving for a game: whoosh, music leaves, loops stop; a failed launch brings sound back.
  hub.travelStart();
  assert.equal(count('sfx_portal_enter'), 1);
  assert.ok(calls.includes('leave'));
  assert.equal(live('amb_plaza_bed').length, 0);
  const n = played.length;
  hub.emote('dance', { x: 1, y: 1, z: 1 });
  hub.fallRescue();
  frame({ traveling: true });
  assert.equal(played.length, n, 'nothing starts while traveling');
  hub.travelFailed();
  assert.ok(calls.includes('resume'));
  assert.equal(count('sfx_portal_fail'), 1);
  frame();
  assert.equal(live('amb_plaza_bed').length, 1);
  assert.equal(count('sfx_emote_dance'), 0, 'an emote from the trip is not replayed');

  // Back through the page cache: the launch never failed, the next plain frame rebuilds the beds.
  hub.travelStart();
  hub.travelStart();
  assert.equal(count('sfx_portal_enter'), 2, 'once per trip');
  for (let i = 0; i < 5; i++) frame({ traveling: true });
  assert.equal(live('amb_plaza_bed').length, 0);
  frame();
  assert.equal(live('amb_plaza_bed').length, 1);
  assert.equal(live('amb_plaza_crowd').length, 1);
  assert.ok(hub.debug.loops.includes('bed'));
}

// ---- Listener: position and orientation as given, up included --------------------------------
{
  const { port, rec } = recordingPort();
  const hub = createHubAudio(port, EMPTY);
  const listener = { x: 1, y: 2, z: 3 };
  const forward = { x: 0, y: -0.6, z: -0.8 };
  const up = { x: 0, y: 0.8, z: -0.6 };
  hub.frame(frameOf({ listener, forward, up }));
  const set = rec.listener[rec.listener.length - 1]!;
  assert.equal(set.position, listener);
  assert.equal(set.forward, forward);
  assert.equal(set.up, up, 'camera up goes to the listener');
  hub.frame(frameOf());
  assert.deepEqual(rec.listener[rec.listener.length - 1]!.up, { x: 0, y: 1, z: 0 }, '+y when omitted');
  hub.frame(frameOf({ traveling: true }));
  assert.equal(rec.listener.length, 3, 'the listener follows while traveling too');
}

// ---- Emitter and portal radii from the manifest, with hysteresis -------------------------------
{
  const { port, live } = recordingPort(true);
  // Setup radii are deliberately wrong: the manifest wins once it is there.
  const hub = createHubAudio(port, {
    ...EMPTY,
    portals: [{ id: 'nobu', position: { x: 0, y: 2, z: 0 } }],
    emitters: [{ id: 'amb_waterfall', position: { x: 0, y: 0, z: 0 }, radius: 10 }],
  });
  const at = (z: number) => hub.frame(frameOf({ player: { x: 0, y: -0.6, z }, listener: { x: 0, y: 0, z } }));
  const waterfall = manifestEntry('amb_waterfall')!.distance!.maxDistance;
  const hum = manifestEntry('amb_portal_hum_nobu')!.distance!.maxDistance;
  assert.equal(waterfall, 60);
  assert.equal(hum, 45);
  // The hum is measured from y 2: keep the listener at the same height for exact radii.
  const walk = (z: number) => hub.frame(frameOf({ player: { x: 0, y: 1.4, z }, listener: { x: 0, y: 2, z } }));

  at(waterfall + 6);
  assert.equal(live('amb_waterfall').length, 0, 'silent past maxDistance + 5');
  at(waterfall + 4);
  assert.equal(live('amb_waterfall').length, 1, 'starts inside maxDistance + 5');
  at(waterfall + 14);
  assert.equal(live('amb_waterfall').length, 1, 'keeps playing inside the stop margin');
  at(waterfall + 16);
  assert.equal(live('amb_waterfall').length, 0, 'stops past maxDistance + 15');
  at(waterfall + 10);
  assert.equal(live('amb_waterfall').length, 0, 'does not restart in the margin');
  at(waterfall + 4.9);
  assert.equal(live('amb_waterfall').length, 1);

  walk(hum + 5.5);
  assert.equal(live('amb_portal_hum_nobu').length, 0);
  walk(hum + 4.5);
  assert.equal(live('amb_portal_hum_nobu').length, 1);
  walk(hum + 14.5);
  assert.equal(live('amb_portal_hum_nobu').length, 1);
  walk(hum + 15.5);
  assert.equal(live('amb_portal_hum_nobu').length, 0);

  // Jitter on the edge does not churn voices.
  const edge = recordingPort(true);
  const edgeHub = createHubAudio(edge.port, { ...EMPTY, emitters: [{ id: 'amb_flag', position: { x: 0, y: 0, z: 0 }, radius: 30 }] });
  const flag = manifestEntry('amb_flag')!.distance!.maxDistance + 5;
  for (let i = 0; i < 120; i++) edgeHub.frame(frameOf({ listener: { x: 0, y: 0, z: flag + (i % 2 ? 0.5 : -0.5) } }));
  assert.equal(edge.count('amb_flag'), 1, 'one start on a jittery edge');

  // Without the manifest (or before it loads) the setup radius applies.
  const plain = recordingPort(false);
  const plainHub = createHubAudio(plain.port, { ...EMPTY, emitters: [{ id: 'amb_waterfall', position: { x: 0, y: 0, z: 0 }, radius: 10 }] });
  plainHub.frame(frameOf({ listener: { x: 0, y: 0, z: 12 } }));
  assert.equal(plain.live('amb_waterfall').length, 0);
  plainHub.frame(frameOf({ listener: { x: 0, y: 0, z: 9 } }));
  assert.equal(plain.live('amb_waterfall').length, 1);
}

// ---- The plaza's shipped setup radii sit just past each manifest maxDistance -------------------
{
  // Mirrors audioSetup() in core/shell.ts (the fallbacks used until the manifest loads).
  const setupRadii: Record<string, number> = {
    amb_waterfall: 65, amb_flag: 30, amb_coin_shimmer: 40, amb_billboard_buzz: 35, amb_holo_hum: 55,
    amb_zone_castle: 95, amb_zone_white_house: 95, amb_zone_green_hill: 95, amb_zone_kennel: 95, amb_neon_buzz: 14,
  };
  for (const [id, radius] of Object.entries(setupRadii)) {
    const max = manifestEntry(id)?.distance?.maxDistance;
    assert.ok(max !== undefined && radius > max && radius <= max + 5, `${id}: setup ${radius} vs maxDistance ${max}`);
  }
}

// ---- Floods: 40 remote players --------------------------------------------------------------
{
  const { port, rec } = recordingPort(true);
  const hub = createHubAudio(port, EMPTY);
  const pool = new RemoteStepPool();
  const positions = Array.from({ length: 40 }, (_, i) => ({ x: Math.cos(i) * (1 + i * 0.3), y: 1, z: Math.sin(i) * (1 + i * 0.3) }));
  const frame: AudioFrame = { ...frameOf(), remotes: pool.steps, remoteCount: 0 };
  const run = (frames: number, walk: boolean) => {
    for (let f = 0; f < frames; f++) {
      pool.clear();
      positions.forEach((p, key) => {
        if (walk) p.x += 7.8 / 60;
        pool.add(key, p, true);
      });
      frame.remoteCount = pool.count;
      hub.frame(frame);
    }
  };
  assert.equal(pool.steps.length, 32);
  const slots = [...pool.steps];

  // Footsteps: only the 6 nearest within 14 m play, never more than 6 in a frame.
  const fromListener = (p: Vec3) => Math.hypot(p.x, p.y - 1.6, p.z);
  let heard = 0;
  for (let f = 0; f < 120; f++) {
    const n = rec.played.length;
    run(1, true);
    const fresh = rec.played.slice(n).filter((p) => p.id === 'sfx_step_stone');
    assert.ok(fresh.length <= 6, `at most 6 remote steps a frame (${fresh.length})`);
    const sixth = positions.slice(0, 32).map(fromListener).filter((d) => d < 14).sort((a, b) => a - b)[5] ?? 14;
    for (const p of fresh) assert.ok(fromListener(p.at!) <= sixth + 1e-9, 'only the nearest six');
    heard += fresh.length;
  }
  assert.ok(heard > 20, `near remotes are heard (${heard})`);
  assert.equal(pool.count, 32, 'the pool caps at 32 players');
  assert.ok(pool.steps.every((slot, i) => slot === slots[i]), 'pool slots are reused');
  assert.equal(hub.debug.remotes, 32);

  // Emotes: 40 at once → the 4 closest play; more inside the window are dropped; the window reopens.
  const emotesBefore = rec.played.length;
  positions.forEach((p, i) => hub.emote(i % 2 ? 'wave' : 'cheer', p));
  run(1, false);
  const burst = rec.played.slice(emotesBefore).filter((p) => p.id.startsWith('sfx_emote_'));
  assert.equal(burst.length, 4, 'four per burst');
  const closest = positions.map(fromListener).sort((a, b) => a - b).slice(0, 4);
  assert.deepEqual(burst.map((p) => fromListener(p.at!)).sort((a, b) => a - b), closest, 'closest first');
  hub.emote('wave', positions[0]);
  run(10, false);
  assert.equal(rec.played.filter((p) => p.id.startsWith('sfx_emote_')).length, 4, 'window still closed');
  run(30, false);
  hub.emote('wave', positions[0]);
  run(1, false);
  assert.equal(rec.played.filter((p) => p.id.startsWith('sfx_emote_')).length, 5, 'window reopens after 0.5 s');
  hub.emote('wave', { x: 200, y: 1, z: 0 });
  run(40, false);
  assert.equal(rec.played.filter((p) => p.id.startsWith('sfx_emote_')).length, 5, 'out of earshot (manifest maxDistance)');

  // Players who leave are forgotten after a second; their records are reused when others arrive.
  for (let f = 0; f < 70; f++) {
    pool.clear();
    frame.remoteCount = 0;
    hub.frame(frame);
  }
  assert.equal(hub.debug.remotes, 0);
  run(1, false);
  assert.equal(hub.debug.remotes, 32);
}

// ---- Steady state: the same objects every frame, nothing new played or changed ----------------
{
  const { port, rec } = recordingPort(true);
  const hub = createHubAudio(port, {
    ...EMPTY,
    portals: [{ id: 'nobu', position: { x: 0, y: 2, z: -10 } }],
    emitters: [{ id: 'amb_flag', position: { x: 5, y: 0, z: 0 }, radius: 30 }],
  });
  const pool = new RemoteStepPool(8);
  const frame: AudioFrame = { ...frameOf({ present: 12 }), remotes: pool.steps, remoteCount: 0 };
  const still = Array.from({ length: 8 }, (_, i) => ({ x: i, y: 1, z: 3 }));
  const tick = () => {
    pool.clear();
    still.forEach((p, key) => pool.add(key, p, true));
    frame.remoteCount = pool.count;
    hub.frame(frame);
  };
  for (let i = 0; i < 10; i++) tick();
  const played = rec.played.length;
  const gains = rec.played.reduce((sum, p) => sum + p.voice.gains, 0);
  const firstInput = rec.directorInputs[rec.directorInputs.length - 1] as { portal: unknown };
  assert.ok(firstInput.portal, 'near the ring');
  for (let i = 0; i < 600; i++) tick();
  assert.equal(rec.played.length, played, 'no sound starts in a steady frame');
  assert.equal(rec.played.reduce((sum, p) => sum + p.voice.gains, 0), gains, 'no gain changes in a steady frame');
  assert.ok(rec.played.every((p) => p.voice.stopped === null), 'nothing stops');
  const inputs = rec.directorInputs.slice(-600) as { portal: unknown }[];
  assert.ok(inputs.every((input) => input === firstInput), 'one director input object');
  assert.ok(inputs.every((input) => input.portal === firstInput.portal), 'one portal focus object');
  assert.equal(hub.debug.remotes, 8);
  // Loop options are built once: a restarted bed reuses them.
  const bedOptions = rec.played.find((p) => p.id === 'amb_plaza_bed')!.options;
  hub.travelStart();
  hub.frame({ ...frame, traveling: false });
  const beds = rec.played.filter((p) => p.id === 'amb_plaza_bed');
  assert.equal(beds.length, 2);
  assert.equal(beds[1]!.options, bedOptions);
}

// ---- Portal dwell: `entering` for the director, the charge cut on stepping out ----------------
{
  const { port, rec, count } = recordingPort();
  const hub = createHubAudio(port, { ...EMPTY, portals: [{ id: 'nobu', position: { x: 0, y: 2, z: 0 } }] });
  type Feed = { entering: string | null; dwell: { id: string; elapsed: number } | null };
  const feed = () => rec.directorInputs[rec.directorInputs.length - 1] as Feed;
  const entering = () => feed().entering;
  hub.frame(frameOf({ player: { x: 0, y: 1, z: 6 } }));
  assert.equal(entering(), null);
  hub.frame(frameOf({ dwell: { id: 'nobu', elapsed: 0.1 } }));
  assert.equal(entering(), 'nobu');
  assert.equal(count('sfx_portal_dwell'), 1);
  const charge = rec.played.find((p) => p.id === 'sfx_portal_dwell')!;
  const charging = feed().dwell;
  hub.frame(frameOf({ dwell: { id: 'nobu', elapsed: 0.5 } }));
  assert.equal(entering(), 'nobu');
  assert.deepEqual(feed().dwell, { id: 'nobu', elapsed: 0.5 }, 'the director gets the charging dwell');
  assert.equal(feed().dwell, charging, 'one dwell object');
  assert.equal(charge.voice.stopped, null);
  hub.frame(frameOf({ player: { x: 0, y: 1, z: 3 } }));
  assert.equal(entering(), null, 'stepped out without launching');
  assert.equal(feed().dwell, null);
  assert.equal(charge.voice.stopped, 0.12, 'the charge is cut');
  // A spent (held) dwell: standing in the ring after a declined launch or a page-cache return.
  hub.frame(frameOf({ dwell: { id: 'nobu', elapsed: 1, held: true } }));
  assert.equal(entering(), null);
  assert.equal(feed().dwell, null, 'a held dwell does not dip the theme');
  assert.equal(count('sfx_portal_dwell'), 1, 'no charge for a held dwell');
}

// ---- Safety: events before the first frame, a throwing port, after leaving --------------------
{
  const { port, rec, count } = recordingPort();
  const hub = createHubAudio(port, EMPTY);
  hub.travelFailed();
  hub.fallRescue();
  hub.emote('wave', { x: 0, y: 1, z: 0 });
  hub.connection('lost');
  hub.travelStart();
  assert.equal(count('sfx_portal_enter'), 1);
  hub.emote('wave');
  hub.fallRescue();
  assert.equal(count('sfx_emote_wave'), 0, 'nothing after leaving');
  assert.equal(count('sfx_fall_rescue'), 1, 'only the one before leaving');
  hub.frame(frameOf({ traveling: true }));
  assert.equal(rec.directorInputs.length, 0, 'no director updates while traveling');

  const thrower = new Proxy({} as AudioPort, {
    get: () => {
      throw new Error('boom');
    },
  });
  const broken = createHubAudio(thrower, EMPTY);
  broken.firstFrame();
  broken.frame(frameOf({ speed: 8 }));
  broken.travelStart();
  broken.travelFailed();
  broken.fallRescue();
  broken.emote('wave');
  broken.emote('wave', { x: 0, y: 0, z: 0 });
  broken.relicsGained();
  broken.verseGained();
  broken.connection('online');
  broken.padPressed();
  assert.equal(broken.locked, false);
  assert.equal(broken.toggleMute(), false);

  const playThrows = createHubAudio({ ...port, play: () => { throw new Error('boom'); } }, EMPTY);
  playThrows.frame(frameOf({ speed: 8 }));
}

// ---- Gamepad-only players: unlock on a press, one quiet hint if the browser refuses ------------
{
  const refused = recordingPort();
  const notices: string[] = [];
  // The press creates the context (unlocked) but the browser keeps it suspended (not running).
  let running = false;
  const port = Object.defineProperties({ ...refused.port }, {
    running: { get: () => running },
    unlocked: { get: () => refused.rec.unlocked },
  }) as AudioPort;
  const hub = createHubAudio(port, { ...EMPTY, notice: (line) => notices.push(line) });
  const unlocks = () => refused.rec.calls.filter((c) => c === 'unlock').length;
  const wait = (seconds: number) => {
    for (let i = 0; i < Math.round(seconds * 60); i++) hub.frame(frameOf());
  };
  assert.equal(hub.locked, true);
  hub.padPressed();
  assert.equal(unlocks(), 1, 'a press tries to unlock');
  refused.rec.unlocked = true;
  assert.equal(hub.locked, true, 'a context that exists but is not running is still locked');
  wait(0.5);
  hub.padPressed();
  assert.equal(unlocks(), 2, 'once per press');
  assert.deepEqual(notices, []);
  wait(0.55);
  assert.deepEqual(notices, [PAD_SOUND_HINT], 'a second after the first press');
  hub.padPressed();
  hub.relicsGained();
  wait(2);
  assert.deepEqual(notices, [PAD_SOUND_HINT], 'once per visit');
  assert.ok(!refused.rec.calls.includes('stinger:stg_relic_gain'), 'a reward waits while the context is suspended');
  running = true;
  assert.equal(hub.locked, false);
  wait(2.5);
  assert.ok(refused.rec.calls.includes('stinger:stg_relic_gain'), 'and plays once sound runs');
  hub.padPressed();
  assert.equal(unlocks(), 3, 'no unlock call once sound runs');

  // The browser accepts the press: no hint.
  const accepted = recordingPort();
  const quiet: string[] = [];
  // A spread copies getters as values: keep `unlocked` live.
  const acceptedPort = Object.defineProperty({ ...accepted.port, unlock: () => void (accepted.rec.unlocked = true) }, 'unlocked', {
    get: () => accepted.rec.unlocked,
  }) as AudioPort;
  const ok = createHubAudio(acceptedPort, { ...EMPTY, notice: (line) => quiet.push(line) });
  ok.padPressed();
  assert.equal(ok.locked, false, 'without `running`, `unlocked` stands in');
  for (let i = 0; i < 120; i++) ok.frame(frameOf());
  assert.deepEqual(quiet, []);
}

// ---- The remote step pool -------------------------------------------------------------------
{
  const pool = new RemoteStepPool(2);
  const add = pool.add;
  const source = { x: 1, y: 2, z: 3 };
  add(5, source, true);
  add(6, source, false);
  add(7, source, true);
  assert.equal(pool.count, 2, 'past the pool size is skipped');
  const first: RemoteStep = pool.steps[0]!;
  assert.notEqual(first.position, source, 'positions are copied');
  assert.deepEqual(first, { key: 5, position: { x: 1, y: 2, z: 3 }, grounded: true });
  pool.clear();
  add(9, { x: 4, y: 5, z: 6 }, false);
  assert.equal(pool.steps[0], first, 'the same slot');
  assert.deepEqual(first, { key: 9, position: { x: 4, y: 5, z: 6 }, grounded: false });
}

// ---- Theme take alternates per visit; storage failures fall back to take 0 --------------------
{
  const store = new Map<string, string>();
  const fake = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  assert.equal(nextThemeVariant(fake), 0);
  assert.equal(nextThemeVariant(fake), 1);
  assert.equal(nextThemeVariant(fake), 0);
  assert.equal(nextThemeVariant({ getItem: () => { throw new Error('off'); }, setItem: () => undefined }), 0);
  assert.equal(nextThemeVariant(null), 0);
}

console.log('audio-hooks ok');
