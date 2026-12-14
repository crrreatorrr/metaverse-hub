// The hub's music director with a fake engine and clock (AUDIO_SPEC §8 director test):
// silent → plaza (arrival stinger first) → portal focus → bar → plaza → one take per visit → leaving.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { PlayOptions, Voice } from '../src/audio/engine';
import { BAR_THEME, MusicDirector, PLAZA_THEME, type DirectorInput, focusCutoff, nextBar, portalCloseness } from '../src/audio/director';
import { parseManifest, type SoundEntry } from '../src/audio/manifest';

// Pure helpers.
assert.equal(nextBar(10, 0, 2.4), 12);
assert.equal(nextBar(12, 0, 2.4), 12);
assert.equal(nextBar(5, 6, 2.4), 6, 'a track scheduled ahead starts on its own downbeat');
assert.equal(portalCloseness(30), 0);
assert.equal(portalCloseness(18), 0);
assert.equal(portalCloseness(3), 1);
assert.equal(portalCloseness(Infinity), 0);
assert.equal(focusCutoff(0), 20000);
assert.equal(focusCutoff(1), 1200);

const manifest = parseManifest(JSON.parse(readFileSync(new URL('../public/world/audio/sound_manifest.json', import.meta.url), 'utf8')));
const entries = new Map<string, SoundEntry>(manifest.sounds.map((s) => [s.id, s]));
assert.equal(entries.get(PLAZA_THEME)?.variants, 2);
assert.equal(entries.get(PLAZA_THEME)?.bpm, 100);

interface FakeVoice extends Voice {
  options: PlayOptions;
  stoppedAt: number | null;
  fade: number;
  gain: number;
  cutoff: number;
}

let now = 0;
const played: { id: string; voice: FakeVoice }[] = [];
const ducks: number[] = [];
// The manifest lands after the director is created (as in the hub): entry() is empty until then.
let ready = false;
const port = {
  now: () => now,
  entry: (id: string) => (ready ? entries.get(id) : undefined),
  duck: (_bus: string, db: number) => void ducks.push(db),
  play(id: string, options: PlayOptions = {}): Voice | null {
    const entry = entries.get(id);
    if (!entry) return null;
    const duration = id === PLAZA_THEME ? 74.4 : id.startsWith('stg_') ? 3.5 : 60;
    const voice: FakeVoice = {
      id, options, done: false, startedAt: options.at ?? now, duration, stoppedAt: null, fade: 0, gain: 1, cutoff: options.lowpass ?? 20000,
      stop(fade = 0, at?: number) { this.stoppedAt = at ?? now; this.fade = fade; (this as { done: boolean }).done = true; },
      setGain(g: number) { this.gain = g; },
      setPosition() {},
      setLowpass(hz: number) { this.cutoff = hz; },
    };
    played.push({ id, voice });
    return voice;
  },
};

const speakers = [{ x: -5, y: -298, z: 4 }, { x: 5, y: -298, z: 4 }];
const director = new MusicDirector(port, { barSpeakers: speakers, barDoor: { x: 158, y: 2, z: -51 }, arrival: true, themeVariant: 1 });
ready = true;
const plaza: DirectorInput = { unlocked: true, zone: 'plaza', portal: null, barDoorDistance: Infinity };
const live = (id: string) => played.filter((p) => p.id === id && p.voice.stoppedAt === null);

// Locked: nothing plays.
director.update({ ...plaza, unlocked: false });
assert.equal(director.state, 'silent');
assert.equal(played.length, 0);

// Unlock in the plaza after returning from a game: arrival stinger, then the theme after it.
director.update(plaza);
assert.equal(director.state, 'plaza');
assert.equal(played[0]!.id, 'stg_arrival');
assert.equal(ducks.length, 1, 'stinger ducks the music');
const theme1 = live(PLAZA_THEME)[0]!.voice;
assert.ok(theme1.options.at! > now, 'theme waits for the stinger');
assert.equal(theme1.options.variant, 1, 'the take chosen for this visit');

// Portal focus: theme ducks and low-passes as the player nears the ring; back out restores it.
director.update({ ...plaza, portal: { id: 'nobu', distance: 3 } });
assert.ok(theme1.gain < 0.4, `theme ducked to ${theme1.gain}`);
assert.equal(theme1.cutoff, 1200, 'theme voice low-passed, not the bus');
director.update({ ...plaza, portal: { id: 'nobu', distance: 10 } });
assert.ok(theme1.gain > 0.4 && theme1.gain < 1);
director.update(plaza);
assert.equal(theme1.gain, 1);
assert.equal(theme1.cutoff, 20000);

// Near the Bar door: the club music leaks out, positional at the door; leaving the door stops it.
director.update({ ...plaza, barDoorDistance: 12 });
assert.equal(live(BAR_THEME).length, 1);
assert.deepEqual(live(BAR_THEME)[0]!.voice.options.position, { x: 158, y: 2, z: -51 });
director.update({ ...plaza, barDoorDistance: 40 });
assert.equal(live(BAR_THEME).length, 0);

// Into the Bar: plaza theme fades, the club track starts on both speakers in sync.
now = 30;
director.update({ ...plaza, zone: 'bar' });
assert.equal(director.state, 'bar');
assert.equal(live(PLAZA_THEME).length, 0);
const club = live(BAR_THEME);
assert.equal(club.length, 2);
assert.equal(club[0]!.voice.options.at, club[1]!.voice.options.at, 'speakers start together');
assert.deepEqual(club.map((c) => c.voice.options.position), speakers);

// Back out: club stops, plaza theme returns on the same take; no second arrival stinger.
now = 60;
director.update(plaza);
assert.equal(director.state, 'plaza');
assert.equal(live(BAR_THEME).length, 0);
const theme2 = live(PLAZA_THEME)[0]!.voice;
assert.equal(theme2.options.variant, 1);
assert.equal(played.filter((p) => p.id === 'stg_arrival').length, 1);

// The take loops on (only one take is decoded per visit).
now = theme2.startedAt + 74.4 * 3 + 1;
director.update(plaza);
assert.equal(theme2.stoppedAt, null);
assert.equal(live(PLAZA_THEME).length, 1);

// A relic stinger ducks the theme.
director.stinger('stg_relic_gain');
assert.equal(ducks.length, 2);

// Leaving for a game: everything fades inside the wipe; updates no longer start music.
director.leave();
assert.equal(director.state, 'leaving');
assert.equal(live(PLAZA_THEME).length, 0);
const count = played.length;
director.update(plaza);
assert.equal(played.length, count);
assert.equal(director.stinger('stg_new_record'), null);

// A failed launch resumes the music.
director.resume();
director.update(plaza);
assert.equal(director.state, 'plaza');
assert.equal(live(PLAZA_THEME).length, 1);

assert.deepEqual(director.log.filter((l) => l.startsWith('state:')), ['state:plaza', 'state:bar', 'state:plaza', 'state:leaving', 'state:resume', 'state:plaza']);

console.log('audio-director ok');
