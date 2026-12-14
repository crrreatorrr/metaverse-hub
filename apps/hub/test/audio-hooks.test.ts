// World and social audio (src/audio/hooks.ts) driven by AudioFrames against a recording port.
import assert from 'node:assert/strict';
import { createHubAudio, nextThemeVariant, type AudioFrame, type AudioPort } from '../src/audio/hooks';
import type { PlayOptions, Voice } from '../src/audio/engine';

interface Played {
  id: string;
  options: PlayOptions;
  voice: Voice & { stopped: number | null; gain: number };
}

const played: Played[] = [];
const scopes: string[] = [];
const directorInputs: unknown[] = [];
let unlocked = false;
let muted = false;
const calls: string[] = [];

const port: AudioPort = {
  play(id, options = {}) {
    const voice = {
      id,
      done: false,
      startedAt: 0,
      duration: 1,
      stopped: null as number | null,
      gain: 1,
      stop(fade = 0) {
        this.stopped = fade;
        this.done = true;
      },
      setGain(gain: number) {
        this.gain = gain;
      },
      setPosition() {},
      setLowpass() {},
    };
    played.push({ id, options, voice });
    return voice;
  },
  loadScope: (s) => void scopes.push(s),
  setListener: () => undefined,
  startDirector: (config) => void calls.push(`director:${JSON.stringify(config.themeVariant)}`),
  updateDirector: (input) => void directorInputs.push(input),
  stinger: (id) => void calls.push(`stinger:${id}`),
  leave: () => void calls.push('leave'),
  resume: () => void calls.push('resume'),
  afterFirstFrame: () => void calls.push('afterFirstFrame'),
  get unlocked() {
    return unlocked;
  },
  toggleMute: () => (muted = !muted),
};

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

const live = (id: string) => played.filter((p) => p.id === id && !p.voice.done);
const count = (id: string) => played.filter((p) => p.id === id).length;

function frame(over: Partial<AudioFrame> = {}): void {
  hub.frame({
    dt: 1 / 60,
    listener: { x: 0, y: 1.6, z: 0 },
    forward: { x: 0, y: 0, z: -1 },
    player: { x: 0, y: 1, z: 0 },
    grounded: true,
    vy: 0,
    speed: 0,
    traveling: false,
    dwell: null,
    present: 0,
    ...over,
  });
}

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
unlocked = true;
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

// A long fall: wind comes in, heavy landing, wind stops.
for (let i = 0; i < 100; i++) frame({ grounded: false, vy: -25 });
assert.equal(live('sfx_fly_whoosh').length, 1);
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

// Remote footsteps only near the listener; a teleport is not a step.
const remoteBefore = count('sfx_step_stone');
let rx = 2;
for (let i = 0; i < 60; i++) {
  rx += 7.8 / 60;
  frame({ remotes: [{ key: 7, position: { x: rx, y: 1, z: 0 }, grounded: true }, { key: 8, position: { x: 50 + rx, y: 1, z: 0 }, grounded: true }] });
}
const remoteSteps = played.slice(-200).filter((p) => p.id === 'sfx_step_stone' && p.options.position).length;
assert.ok(remoteSteps >= 4 && remoteSteps <= 6, `remote steps ${remoteSteps}`);
assert.ok(played.filter((p) => p.id === 'sfx_step_stone' && p.options.position).every((p) => p.options.position!.x < 20), 'far remote silent');
assert.ok(count('sfx_step_stone') > remoteBefore);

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

// Emotes: own is 2D, a remote one is positional.
hub.emote('wave');
hub.emote('cheer', { x: 1, y: 1, z: 1 });
assert.equal(played.find((p) => p.id === 'sfx_emote_wave')!.options.position, undefined);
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
frame({ traveling: true });
assert.equal(played.length, n, 'nothing starts while traveling');
hub.travelFailed();
assert.ok(calls.includes('resume'));
assert.equal(count('sfx_portal_fail'), 1);
frame();
assert.equal(live('amb_plaza_bed').length, 1);

// A port that throws never reaches the frame loop.
const broken = createHubAudio({ ...port, play: () => { throw new Error('boom'); } }, {
  portals: [], emitters: [], clubDoor: null, barSpeakers: [], arrival: false, themeVariant: 0,
});
broken.frame({ dt: 0.016, listener: { x: 0, y: 0, z: 0 }, forward: { x: 0, y: 0, z: -1 }, player: { x: 0, y: 1, z: 0 }, grounded: true, vy: 0, speed: 8, traveling: false, dwell: null, present: 0 });

// Theme take alternates per visit; storage failures fall back to take 0.
const store = new Map<string, string>();
const fake = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
assert.equal(nextThemeVariant(fake), 0);
assert.equal(nextThemeVariant(fake), 1);
assert.equal(nextThemeVariant(fake), 0);
assert.equal(nextThemeVariant({ getItem: () => { throw new Error('off'); }, setItem: () => undefined }), 0);
assert.equal(nextThemeVariant(null), 0);

console.log('audio-hooks ok');
