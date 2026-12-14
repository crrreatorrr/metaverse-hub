// The hub's music director with a fake engine and clock (AUDIO_SPEC §8 director test, §9 music timing),
// on the real manifest entries: bar-line scheduling from real loop lengths, the beat fallback for slow
// bars, the 1.5 s equal-power fallback, plaza ↔ bar crossfades, door flip-flop hysteresis, portal focus
// and dwell, stingers, leave / resume and the transition hook.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loopSeconds, type PlayOptions, type Voice } from '../src/audio/engine';
import {
  BAR_THEME, DWELL_CUTOFF, FADE_SEGMENTS, FALLBACK_FADE, LEAVE_FADE, MusicDirector, PLAZA_THEME, SCHEDULE_LEAD, ZONE_HOLD,
  type DirectorInput, type DuckOptions, type MusicState, type TransitionReason,
  barSeconds, crossfadeSeconds, equalPower, focusCutoff, loopPeriod, loopPhase, nextBar, portalCloseness, stingerDuck, transitionTime,
} from '../src/audio/director';
import { parseManifest, type SoundEntry } from '../src/audio/manifest';

const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;
const assertNear = (a: number, b: number, message?: string, eps = 1e-6) => assert.ok(near(a, b, eps), `${message ?? ''} ${a} ≠ ${b}`);
/** `t` lies on the grid of `step` seconds that started at `start`. */
const onGrid = (t: number, start: number, step: number) => {
  const r = (((t - start) / step) % 1 + 1) % 1;
  return near(r, 0, 1e-6) || near(r, 1, 1e-6);
};

// ---- pure helpers --------------------------------------------------------------------------------
assert.equal(nextBar(10, 0, 2.4), 12);
assert.equal(nextBar(12, 0, 2.4), 12);
assert.equal(nextBar(5, 6, 2.4), 6, 'a track scheduled ahead starts on its own downbeat');
assertNear(nextBar(1, -30, 2.4), 1.2, 'a negative origin (started part-way into its loop)');
assert.equal(transitionTime(10, 0, 2.4), 12, 'next bar at least 0.1 s ahead');
assertNear(transitionTime(11.95, 0, 2.4), 14.4, 'a bar line 50 ms ahead is too close: the one after');
assert.equal(transitionTime(0.5, 0, 6, 4), 1.5, 'a bar 5.5 s away: the next beat instead');
assert.equal(portalCloseness(30), 0);
assert.equal(portalCloseness(18), 0);
assert.equal(portalCloseness(3), 1);
assert.equal(portalCloseness(Infinity), 0);
assert.equal(focusCutoff(0), 20000);
assert.equal(focusCutoff(1), 1200);
assert.equal(crossfadeSeconds(null), FALLBACK_FADE);
assert.equal(crossfadeSeconds(2.4), 2.4);
assert.equal(crossfadeSeconds(0.5), 0.8, 'clamped up');
assert.equal(crossfadeSeconds(4), 2.5, 'clamped down');
assertNear(loopPhase(80, 74.4), 5.6);
assertNear(loopPhase(-10, 74.4), 64.4);
assert.equal(loopPhase(80, null), 0);
assert.equal(equalPower(0, 1, 0), 0);
assert.equal(equalPower(1, 0, 1), 0);
for (const p of [0.25, 0.5, 0.75]) assertNear(equalPower(0, 1, p) ** 2 + equalPower(1, 0, p) ** 2, 1, 'constant power');
assert.deepEqual(stingerDuck(4), { db: -8, attack: 0.05, hold: 4, release: 0.5 });
assert.deepEqual(stingerDuck(6), { db: -8, attack: 0.05, hold: 6, release: 0.5 }, 'held for the stinger');
assert.equal(stingerDuck(0).hold, 4, 'unknown length: 4 s');

// ---- real manifest entries -----------------------------------------------------------------------
const manifest = parseManifest(JSON.parse(readFileSync(new URL('../public/world/audio/sound_manifest.json', import.meta.url), 'utf8')));
const entries = new Map<string, SoundEntry>(manifest.sounds.map((s) => [s.id, s]));
const plazaEntry = entries.get(PLAZA_THEME)!;
const clubEntry = entries.get(BAR_THEME)!;
assert.equal(plazaEntry.variants, 2);
const PLAZA_BAR = barSeconds(plazaEntry)!;
const CLUB_BAR = barSeconds(clubEntry)!;
const PLAZA_LOOP = loopSeconds(plazaEntry)!;
const CLUB_LOOP = loopSeconds(clubEntry)!;
assertNear(PLAZA_BAR, (60 / plazaEntry.music!.bpm) * plazaEntry.music!.beatsPerBar);
assertNear(PLAZA_LOOP, plazaEntry.music!.bars * PLAZA_BAR, 'plaza loop is whole bars');
assertNear(CLUB_LOOP, clubEntry.music!.bars * CLUB_BAR, 'club loop is whole bars');
assert.ok(PLAZA_BAR !== CLUB_BAR, 'the two tracks have different tempos');
// The decoded length is the grid's source of truth; AAC padding within 0.25 s loops on the bar grid (engine loopEnd).
assert.equal(loopPeriod(plazaEntry), PLAZA_LOOP, 'before decode: loopSeconds');
assert.equal(loopPeriod(plazaEntry, PLAZA_LOOP + 0.05), PLAZA_LOOP, 'padding trimmed to the grid');
assert.equal(loopPeriod(plazaEntry, 76), 76, 'a real length off the grid wins');
assertNear(barSeconds(plazaEntry, 76)!, 76 / plazaEntry.music!.bars);

// ---- fake engine -----------------------------------------------------------------------------------
interface FakeVoice extends Voice {
  options: PlayOptions;
  stoppedAt: number | null;
  fade: number;
  gain: number;
  gainRamp: number;
  cutoff: number;
  cutoffRamp: number;
}

const STINGER_SECONDS: Record<string, number> = { stg_arrival: 4, stg_relic_gain: 4, stg_hall_open: 6, stg_new_record: 4 };

function harness(lookup: Map<string, SoundEntry>, decoded: Record<string, number> = {}, keyed = false) {
  const h = {
    now: 0,
    ready: false,
    played: [] as { id: string; voice: FakeVoice }[],
    ducks: [] as { key?: string; bus: string; db: number; hold?: number; attack?: number; release?: number }[],
    live: (id: string) => h.played.filter((p) => p.id === id && p.voice.stoppedAt === null).map((p) => p.voice),
    port: {
      now: () => h.now,
      // The manifest lands after the director is created (as in the hub): entry() is empty until then.
      entry: (id: string) => (h.ready ? lookup.get(id) : undefined),
      duck: (bus: string, db: number, hold?: number, attack?: number, release?: number) => void h.ducks.push({ bus, db, hold, attack, release }),
      duckKeyed: keyed ? (key: string, o: DuckOptions) => void h.ducks.push({ key, ...o }) : undefined,
      play(id: string, options: PlayOptions = {}): Voice | null {
        const entry = lookup.get(id);
        if (!entry) return null;
        const duration = decoded[id] ?? STINGER_SECONDS[id] ?? loopSeconds(entry) ?? 60;
        const voice: FakeVoice = {
          id, options, done: false, startedAt: Math.max(h.now, options.at ?? h.now), duration,
          stoppedAt: null, fade: 0, gain: 1, gainRamp: 0, cutoff: options.lowpass ?? 20000, cutoffRamp: 0,
          stop(fade = 0, at?: number) { this.stoppedAt = at ?? h.now; this.fade = fade; (this as { done: boolean }).done = true; },
          setGain(g: number, ramp = 0.05) { this.gain = g; this.gainRamp = ramp; },
          setPosition() {},
          setLowpass(hz: number, ramp = 0.4) { this.cutoff = hz; this.cutoffRamp = ramp; },
        };
        h.played.push({ id, voice });
        return voice;
      },
    },
  };
  return h;
}

const speakers = [{ x: -5, y: -298, z: 4 }, { x: 5, y: -298, z: 4 }];
const door = { x: 158, y: 2, z: -51 };
const plaza: DirectorInput = { unlocked: true, zone: 'plaza', portal: null, barDoorDistance: Infinity };
const bar: DirectorInput = { unlocked: true, zone: 'bar', portal: null, barDoorDistance: Infinity };

/** Runs frames at 60 Hz from h.now to `until` with the same input. */
function run(h: ReturnType<typeof harness>, director: MusicDirector, until: number, input: DirectorInput): void {
  while (h.now < until - 1e-9) {
    h.now = Math.min(until, h.now + 1 / 60);
    director.update(input);
  }
}

// ==== main walk-through ===============================================================================
{
  const h = harness(entries);
  const transitions: [MusicState, MusicState, TransitionReason][] = [];
  const director = new MusicDirector(h.port, { barSpeakers: speakers, barDoor: door, arrival: true, themeVariant: 1 }, undefined, (from, to, reason) => {
    transitions.push([from, to, reason]);
  });
  h.ready = true;

  // Locked: nothing plays.
  director.update({ ...plaza, unlocked: false });
  assert.equal(director.state, 'silent');
  assert.equal(h.played.length, 0);

  // Unlock in the plaza after returning from a game: arrival stinger, then the theme after it.
  director.update(plaza);
  assert.equal(director.state, 'plaza');
  assert.equal(h.played[0]!.id, 'stg_arrival');
  assert.deepEqual(h.ducks, [{ bus: 'music', db: -8, hold: 4, attack: 0.05, release: 0.5 }], 'the stinger ducks the music for its length');
  const theme1 = h.live(PLAZA_THEME)[0]!;
  assert.equal(theme1.options.at, 3, 'theme waits for 75% of the 4 s stinger');
  assert.equal(theme1.options.variant, 1, 'the take chosen for this visit');
  assert.equal(theme1.gain, 0, 'silent until its fade-in');

  // Portal focus during the fade-in: the low-pass moves at once, the gain once the fade-in is done.
  h.now = 1;
  const atRing = { ...plaza, portal: { id: 'nobu', distance: 3 } };
  director.update(atRing);
  assert.equal(theme1.cutoff, 1200, 'theme voice low-passed, not the bus');
  run(h, director, 3 + 1.01, atRing);
  assertNear(theme1.gain, equalPower(0, 1, 4 / FADE_SEGMENTS), 'equal-power fade-in, half way');
  run(h, director, 5.2, atRing);
  assertNear(theme1.gain, 0.32, 'then ducked to −10 dB at the ring');
  assert.equal(theme1.gainRamp, 0.25);

  // Stepping into the ring: the dwell dips the theme 10 dB more and closes the low-pass, over the dwell.
  h.now = 6;
  director.update({ ...plaza, portal: { id: 'nobu', distance: 1 }, dwell: { id: 'nobu', elapsed: 0.1 } });
  assertNear(theme1.gain, 0.32 * Math.pow(10, -10 / 20), 'dwell dip', 1e-4);
  assertNear(theme1.gainRamp, 0.9, 'lands as the 1 s dwell completes');
  assert.equal(theme1.cutoff, DWELL_CUTOFF);
  // Out of the ring before launch: restored smoothly.
  h.now = 6.5;
  director.update({ ...plaza, portal: { id: 'nobu', distance: 4 } });
  assert.ok(theme1.gain > 0.3 && theme1.gain < 0.4, `restored to the focus level, ${theme1.gain}`);
  assert.equal(theme1.gainRamp, 0.8);
  assert.equal(theme1.cutoffRamp, 0.8);
  assert.ok(theme1.cutoff > 1200 && theme1.cutoff < 1500);
  director.update({ ...plaza, portal: { id: 'nobu', distance: 10 } });
  assert.ok(theme1.gain > 0.4 && theme1.gain < 1);
  director.update(plaza);
  assert.equal(theme1.gain, 1);
  assert.equal(theme1.cutoff, 20000);
  assert.deepEqual(director.log.filter((l) => l.startsWith('dwell:')), ['dwell:nobu', 'dwell:off']);

  // Steady state: frames make no play calls and log nothing.
  {
    const plays = h.played.length;
    const logs = director.log.length;
    run(h, director, 10, plaza);
    assert.equal(h.played.length, plays, 'no play calls in steady state');
    assert.equal(director.log.length, logs, 'no log lines in steady state');
  }

  // Near the Bar door: the club music leaks out, positional at the door, −8 dB.
  const nearDoor = { ...plaza, barDoorDistance: 12 };
  director.update(nearDoor);
  const leak1 = h.live(BAR_THEME)[0]!;
  assert.equal(h.live(BAR_THEME).length, 1);
  assert.deepEqual(leak1.options.position, door);
  assert.equal(leak1.options.gainDb, -8);
  run(h, director, 11.7, nearDoor);
  assert.equal(leak1.gain, 1, 'faded in');
  // Hysteresis: 27 m keeps it, 29 m fades it (an envelope, so it can come back).
  run(h, director, 11.8, { ...plaza, barDoorDistance: 27 });
  assert.equal(leak1.gain, 1);
  run(h, director, 12.3, { ...plaza, barDoorDistance: 29 });
  assert.ok(leak1.gain < 1 && leak1.gain > 0, 'fading');
  assert.equal(leak1.stoppedAt, null, 'still fading');
  // Back near within the fade: the same voice returns; no second copy.
  director.update({ ...plaza, barDoorDistance: 20 });
  assert.equal(leak1.gain, 1);
  assert.equal(h.played.filter((p) => p.id === BAR_THEME).length, 1);
  // Away for good: stopped once silent.
  run(h, director, 14, { ...plaza, barDoorDistance: 40 });
  assert.notEqual(leak1.stoppedAt, null);
  assert.equal(h.live(BAR_THEME).length, 0);

  // ---- plaza → bar on the plaza theme's bar grid ----
  run(h, director, 20, plaza);
  const plays = h.played.length;
  director.update(bar);
  assert.equal(director.state, 'plaza', 'the zone must hold first');
  run(h, director, 20 + ZONE_HOLD - 0.05, bar);
  assert.equal(director.state, 'plaza');
  assert.equal(h.played.length, plays);
  run(h, director, 20 + ZONE_HOLD + 0.02, bar);
  assert.equal(director.state, 'bar');
  const club1 = h.live(BAR_THEME);
  assert.equal(club1.length, 2, 'both speakers');
  assert.deepEqual(club1.map((v) => v.options.position), speakers);
  const clubAt = club1[0]!.options.at!;
  assert.equal(club1[1]!.options.at, clubAt, 'speakers start together');
  assert.ok(onGrid(clubAt, theme1.startedAt, PLAZA_BAR), `club starts on a plaza bar line (${clubAt})`);
  assert.ok(clubAt >= h.now + SCHEDULE_LEAD - 1e-9 && clubAt < h.now + SCHEDULE_LEAD + PLAZA_BAR, 'the next bar line');
  assert.equal(club1[0]!.gain, 0);
  assert.equal(theme1.gain, 1, 'the theme plays on until the bar line');
  run(h, director, clubAt + 0.01, bar);
  assert.ok(theme1.gain < 1, 'theme fades from the bar line');
  assert.ok(club1[0]!.gain > 0, 'club fades in from the bar line');
  // Equal power through the crossfade (one outgoing bar long).
  const xfade = crossfadeSeconds(PLAZA_BAR);
  run(h, director, clubAt + xfade / 2 + 0.01, bar);
  assertNear(theme1.gain ** 2 + club1[0]!.gain ** 2, 1, 'constant power mid-crossfade');
  assert.equal(theme1.stoppedAt, null);
  run(h, director, clubAt + xfade + 0.1, bar);
  assert.notEqual(theme1.stoppedAt, null, 'stopped once silent');
  assert.equal(club1[0]!.gain, 1);
  assert.equal(h.live(PLAZA_THEME).length, 0);

  // Steady state in the Bar.
  {
    const n = h.played.length;
    run(h, director, 40, bar);
    assert.equal(h.played.length, n);
  }

  // ---- bar → plaza at the door: the theme starts on the club's bar grid, the leak continues the club in phase ----
  const out = { ...plaza, barDoorDistance: 4 };
  director.update(out);
  run(h, director, 40 + ZONE_HOLD + 0.02, out);
  assert.equal(director.state, 'plaza');
  const theme2 = h.live(PLAZA_THEME)[0]!;
  const clubStart = club1[0]!.startedAt;
  const themeAt = theme2.options.at!;
  assert.ok(onGrid(themeAt, clubStart, CLUB_BAR), `theme starts on a club bar line (${themeAt})`);
  assert.equal(theme2.options.variant, 1, 'same take');
  assert.equal(theme2.options.offset, undefined, 'the theme starts from its top');
  const leak2 = h.played.filter((p) => p.id === BAR_THEME && p.voice.options.position === door).at(-1)!.voice;
  assert.notEqual(leak2, leak1);
  assert.equal(leak2.options.at, themeAt, 'leak picks up on the same bar line');
  assertNear(leak2.options.offset!, loopPhase(themeAt - clubStart, CLUB_LOOP), 'in phase with the speakers');
  assert.equal(h.played.filter((p) => p.id === 'stg_arrival').length, 1, 'no second arrival stinger');
  run(h, director, themeAt + crossfadeSeconds(CLUB_BAR) + 0.1, out);
  assert.ok(club1.every((v) => v.stoppedAt !== null), 'speakers stopped once silent');
  assert.equal(h.live(PLAZA_THEME).length, 1);
  assert.equal(h.live(BAR_THEME).length, 1, 'just the leak');

  // ---- into the Bar while the leak plays: the speakers continue it, on its grid, in phase ----
  run(h, director, 50, out);
  run(h, director, 50 + ZONE_HOLD + 0.02, bar);
  assert.equal(director.state, 'bar');
  const club2 = h.live(BAR_THEME).filter((v) => v !== leak2);
  assert.equal(club2.length, 2);
  const at2 = club2[0]!.options.at!;
  assert.ok(onGrid(at2, leak2.startedAt, CLUB_BAR), 'on the leak (club) grid');
  assertNear(club2[0]!.options.offset!, loopPhase(at2 - leak2.startedAt + leak2.options.offset!, CLUB_LOOP), 'in phase with the leak');
  assert.ok(h.live(BAR_THEME).length <= 3, 'within mus_bar_club maxInstances');

  // ---- door flip-flop: the zone changes every few frames; nothing starts or restarts ----
  run(h, director, 60, bar);
  {
    const n = h.played.length;
    const states = director.log.length;
    for (let i = 0; i < 40; i++) {
      h.now += 0.1;
      director.update(i % 3 === 0 ? out : bar);
    }
    assert.equal(director.state, 'bar');
    assert.equal(h.played.length, n, 'flip-flop under the hold starts nothing');
    assert.equal(director.log.length, states);
  }

  // Out and straight back in before the bar line: the club never stopped audibly, the theme never sounded.
  {
    const n = h.played.length;
    run(h, director, h.now + ZONE_HOLD + 0.02, out);
    assert.equal(director.state, 'plaza');
    const pendingTheme = h.live(PLAZA_THEME)[0]!;
    assert.ok(pendingTheme.options.at! - h.now > ZONE_HOLD + 0.05, 'room to come back before it (fixed timings)');
    run(h, director, h.now + ZONE_HOLD + 0.02, bar);
    assert.ok(pendingTheme.options.at! > h.now);
    assert.notEqual(pendingTheme.stoppedAt, null, 'a theme that never started is dropped');
    assert.equal(pendingTheme.fade, 0);
    assert.equal(director.state, 'bar');
    assert.equal(h.live(PLAZA_THEME).length, 0);
    assert.equal(h.played.filter((p, i) => i >= n && p.id === BAR_THEME && p.voice.options.position !== door).length, 0, 'the speakers were reused, not restarted');
    assert.ok(club2.every((v) => v.stoppedAt === null && v.gain === 1), 'speakers at full level');
  }

  // Out, past the bar line (theme fading in, speakers fading out), then back in: the same voices return.
  {
    run(h, director, 80, bar);
    run(h, director, 80 + ZONE_HOLD + 0.02, out);
    const theme3 = h.live(PLAZA_THEME)[0]!;
    run(h, director, theme3.options.at! + 0.5, out);
    assert.ok(club2[0]!.gain < 1, 'speakers fading');
    const n = h.played.length;
    run(h, director, h.now + ZONE_HOLD + 0.02, bar);
    assert.equal(director.state, 'bar');
    assert.equal(h.played.length, n, 'no new voices');
    assert.ok(club2.every((v) => v.stoppedAt === null && v.gain === 1), 'speakers brought back');
    assert.ok(theme3.gain < 1, 'theme fading out');
    // And out again within that fade: the fading theme is brought back instead of a second copy.
    run(h, director, h.now + 0.3, bar);
    run(h, director, h.now + ZONE_HOLD + 0.02, out);
    assert.equal(h.played.length, n, 'still no new voices');
    assert.equal(theme3.stoppedAt, null);
    assert.equal(theme3.gain, 1);
    assert.equal(h.live(PLAZA_THEME).length, 1, 'one theme voice');
    assert.ok(director.log.includes(`reuse:${PLAZA_THEME}`) && director.log.includes(`reuse:${BAR_THEME}`));
  }

  // The take loops on (only one take is decoded per visit).
  const theme = h.live(PLAZA_THEME)[0]!;
  run(h, director, h.now + PLAZA_LOOP * 2, plaza);
  assert.equal(theme.stoppedAt, null);
  assert.equal(h.live(PLAZA_THEME).length, 1);

  // ---- stingers: duck for their length, never two of the same at once ----
  {
    const t = h.now;
    const ducks = h.ducks.length;
    assert.ok(director.stinger('stg_relic_gain'));
    assert.deepEqual(h.ducks.at(-1), { bus: 'music', db: -8, hold: 4, attack: 0.05, release: 0.5 });
    h.now = t + 1;
    assert.equal(director.stinger('stg_relic_gain'), null, 'no overlap with itself');
    assert.equal(h.played.filter((p) => p.id === 'stg_relic_gain').length, 1);
    assert.equal(h.ducks.length, ducks + 1, 'a skipped stinger does not duck');
    assert.ok(director.stinger('stg_hall_open'), 'a different stinger may overlap');
    assert.equal(h.ducks.at(-1)!.hold, 6, 'held for the 6 s fanfare');
    h.now = t + 4.01;
    assert.ok(director.stinger('stg_relic_gain'), 'again once the first has ended');
  }

  // ---- leaving for a game: everything fades inside the wipe; updates no longer start music ----
  const gridOrigin = theme.startedAt - (theme.options.offset ?? 0);
  director.leave();
  assert.equal(director.state, 'leaving');
  assert.equal(h.live(PLAZA_THEME).length, 0);
  assert.equal(h.live(BAR_THEME).length, 0);
  assert.equal(theme.fade, LEAVE_FADE);
  const count = h.played.length;
  director.update(plaza);
  assert.equal(h.played.length, count);
  assert.equal(director.stinger('stg_new_record'), null);

  // ---- a failed launch resumes the music on its old bar grid, where it would have been ----
  h.now += 1.3;
  director.resume();
  director.update(plaza);
  assert.equal(director.state, 'plaza');
  const resumed = h.live(PLAZA_THEME);
  assert.equal(resumed.length, 1);
  const rAt = resumed[0]!.options.at!;
  assert.ok(onGrid(rAt, gridOrigin, PLAZA_BAR), 'on the old grid');
  assert.ok(rAt >= h.now + SCHEDULE_LEAD - 1e-9 && rAt <= h.now + SCHEDULE_LEAD + PLAZA_BAR);
  assertNear(resumed[0]!.options.offset!, loopPhase(rAt - gridOrigin, PLAZA_LOOP), 'picks up where it would have been');
  assert.equal(resumed[0]!.gain, 0, 'fades back in');
  assert.equal(h.played.filter((p) => p.id === 'stg_arrival').length, 1);

  assert.deepEqual(director.log.filter((l) => l.startsWith('state:')), [
    'state:plaza', 'state:bar', 'state:plaza', 'state:bar', 'state:plaza', 'state:bar', 'state:plaza', 'state:bar', 'state:plaza',
    'state:leaving', 'state:resume', 'state:plaza',
  ]);
  assert.deepEqual(transitions, [
    ['silent', 'plaza', 'unlock'],
    ['plaza', 'bar', 'zone'], ['bar', 'plaza', 'zone'], ['plaza', 'bar', 'zone'],
    ['bar', 'plaza', 'zone'], ['plaza', 'bar', 'zone-reuse'],
    ['bar', 'plaza', 'zone'], ['plaza', 'bar', 'zone-reuse'], ['bar', 'plaza', 'zone-reuse'],
    ['plaza', 'leaving', 'leave'], ['leaving', 'silent', 'launch-failed'], ['silent', 'plaza', 'resume'],
  ]);
}

// ==== the bar grid follows the decoded length, not bpm alone ==========================================
{
  const decoded = PLAZA_LOOP + 1.55; // off the grid by more than AAC padding: a real length
  const h = harness(entries, { [PLAZA_THEME]: decoded });
  h.ready = true;
  const director = new MusicDirector(h.port, { barSpeakers: speakers, barDoor: null });
  director.update(plaza);
  const theme = h.live(PLAZA_THEME)[0]!;
  run(h, director, 200, plaza);
  run(h, director, 200 + ZONE_HOLD + 0.02, bar);
  const at = h.live(BAR_THEME)[0]!.options.at!;
  const realBar = decoded / plazaEntry.music!.bars;
  assert.ok(onGrid(at, theme.startedAt, realBar), `on the decoded grid (${at})`);
  assert.ok(!onGrid(at, theme.startedAt, PLAZA_BAR), 'not the bpm grid');
}

// ==== a slow bar: the next beat instead ==================================================================
{
  const slow = new Map(entries);
  slow.set(PLAZA_THEME, { ...plazaEntry, music: { bpm: 40, beatsPerBar: 4, bars: 8 } }); // 6 s bars
  const h = harness(slow);
  h.ready = true;
  const director = new MusicDirector(h.port, { barSpeakers: speakers, barDoor: null });
  director.update(plaza);
  const theme = h.live(PLAZA_THEME)[0]!;
  run(h, director, theme.startedAt + 6.5, plaza);
  run(h, director, h.now + ZONE_HOLD + 0.02, bar);
  const at = h.live(BAR_THEME)[0]!.options.at!;
  assert.ok(at - h.now <= 2.5 && at - h.now >= SCHEDULE_LEAD - 1e-9, `within 2.5 s (${at - h.now})`);
  assert.ok(onGrid(at, theme.startedAt, 1.5), 'on a beat');
  assert.ok(!onGrid(at, theme.startedAt, 6), 'not a bar line');
}

// ==== no tempo data: 1.5 s equal-power crossfade; keyed ducks ====================================
{
  const bare = new Map<string, SoundEntry>();
  for (const [id, e] of entries) bare.set(id, { ...e, music: undefined });
  const h = harness(bare, {}, true);
  h.ready = true;
  const director = new MusicDirector(h.port, { barSpeakers: speakers, barDoor: door });
  director.update(plaza);
  const theme = h.live(PLAZA_THEME)[0]!;
  assertNear(theme.options.at!, SCHEDULE_LEAD, 'no arrival: the theme starts 0.1 s ahead');
  assert.equal(h.ducks.length, 0, 'no stinger');
  run(h, director, 10, plaza);
  run(h, director, 10 + ZONE_HOLD + 0.02, bar);
  const club = h.live(BAR_THEME);
  assert.equal(club.length, 2);
  const at = club[0]!.options.at!;
  assertNear(at, h.now + SCHEDULE_LEAD, 'starts 0.1 s ahead', 0.02);
  run(h, director, at + FALLBACK_FADE / 2 + 0.01, bar);
  assertNear(theme.gain, equalPower(1, 0, 4 / FADE_SEGMENTS), 'theme on the cosine');
  assertNear(club[0]!.gain, equalPower(0, 1, 4 / FADE_SEGMENTS), 'club on the sine');
  run(h, director, at + FALLBACK_FADE + 0.1, bar);
  assert.notEqual(theme.stoppedAt, null, 'theme gone after 1.5 s');
  assert.equal(club[0]!.gain, 1);
  // A keyed duck when the port has one.
  director.stinger('stg_new_record');
  assert.deepEqual(h.ducks.at(-1), { key: 'stinger:stg_new_record', bus: 'music', db: -8, attack: 0.05, hold: 4, release: 0.5 });
  // Resume without a grid: starts at once.
  director.leave();
  director.resume();
  director.update(bar);
  assert.equal(h.live(BAR_THEME).length, 2);
  assert.equal(h.live(BAR_THEME)[0]!.options.offset, undefined);
}

// ==== unlocking inside the Bar; manifest not loaded yet =============================================
{
  const h = harness(entries);
  const director = new MusicDirector(h.port, { barSpeakers: [], barDoor: null, arrival: true });
  h.now = 5;
  director.update(bar);
  const club = h.live(BAR_THEME);
  assert.equal(club.length, 1, 'no speakers configured: one 2D copy');
  assertNear(club[0]!.options.at!, 5 + SCHEDULE_LEAD);
  assert.equal(h.played.filter((p) => p.id === 'stg_arrival').length, 0, 'arrival is a plaza opening');
  run(h, director, 5 + FALLBACK_FADE + 0.2, bar);
  assert.equal(club[0]!.gain, 1, 'no entry yet: the fallback fade-in');
  h.ready = true;
  run(h, director, 7, bar);
  run(h, director, 7 + ZONE_HOLD + 0.02, { ...plaza, barDoorDistance: 3 });
  assert.equal(director.state, 'plaza');
  assert.equal(h.live(PLAZA_THEME).length, 1);
  assert.ok(onGrid(h.live(PLAZA_THEME)[0]!.options.at!, club[0]!.startedAt, CLUB_BAR));
  assert.equal(h.played.filter((p) => p.id === 'stg_arrival').length, 0, 'no arrival after the Bar');
  assert.equal(h.live(BAR_THEME).length, 1, 'no door leak without a door');
}

console.log('audio-director ok');
