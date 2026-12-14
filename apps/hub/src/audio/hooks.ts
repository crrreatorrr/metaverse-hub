/**
 * The plaza's world and social sound, driven once per frame from shell.ts (AudioFrame) plus a few
 * events. Everything here is plain data in, `audio.*` calls out, so it runs under node tests with a
 * fake port. Nothing here throws into the frame loop: `frame()` and every event are wrapped.
 *
 * - Local player: footsteps (stone / Bar gloss), jump, land, heavy land, long-fall wind. 2D.
 * - Portals: per-game hum and music hint (positional, loaded by scope as the player nears), the
 *   approach swell on entering a ring's 18 m radius, the dwell charge (cut when the player steps
 *   out), the enter whoosh, the fail.
 * - Ambience: plaza bed and crowd (crowd swells with players present), positional emitters
 *   (waterfall, flag, coins, billboard, hologram, the four zones), the Bar room and neon.
 * - Music: the director (plaza theme with portal focus, Bar club, arrival, stingers).
 * - Others: footsteps of the nearest remote players, emotes (closest first, rate-limited),
 *   join/leave (rate-limited).
 * - Gamepad-only players: a pad press tries to unlock; if sound is still off a second later, one
 *   quiet hint per visit (AUDIO_SPEC §9).
 *
 * The per-frame path allocates nothing once warm: sounds, keys and play options are built at setup,
 * the frame and remote slots come from shell.ts and are reused, per-remote state is pooled, and the
 * director input is one object. The engine copies positions, so reused vectors are fine to pass.
 * Option objects are constants or built per sound event (a footfall, an emote), never mutated later.
 */
import type { audio as Audio } from './index';
import type { PlayOptions, Vec3, Voice } from './engine';
import type { SoundEntry } from './manifest';
import { FootstepClock, surfaceAt } from './footsteps';
import { PORTAL_FOCUS_RADIUS, type DirectorInput } from './director';

export type AudioPort = Pick<
  typeof Audio,
  'play' | 'loadScope' | 'setListener' | 'startDirector' | 'updateDirector' | 'stinger' | 'leave' | 'resume' | 'afterFirstFrame' | 'unlock' | 'unlocked' | 'toggleMute'
> & {
  /** A sound's manifest entry once the manifest has loaded. Optional: radii fall back to the setup values. */
  entry?(id: string): Pick<SoundEntry, 'distance'> | undefined;
  /**
   * The context is actually running. `unlocked` only says it exists: a pad press creates it, but the
   * browser may keep it suspended (a pad press is not a user activation). Optional: `unlocked` stands in.
   */
  readonly running?: boolean;
};

export interface PortalSpot {
  /** Game id (`nobu`, `sproto-racer`): its manifest scope is `portal:<id>`. */
  id: string;
  position: Vec3;
}

export interface Emitter {
  id: string;
  position: Vec3;
  /** Start inside this distance (m) until the manifest gives maxDistance + 5; stop 10 m past it. */
  radius: number;
  /** Lives inside the Bar (y ≈ -300) rather than on the plaza. */
  bar?: boolean;
  gainDb?: number;
}

export interface HubAudioSetup {
  portals: readonly PortalSpot[];
  emitters: readonly Emitter[];
  /** The club door on the plaza: Bar music leaks out near it. */
  clubDoor: Vec3 | null;
  barSpeakers: readonly Vec3[];
  /** Back from a game (`#from=`): arrival stinger and whoosh. */
  arrival: boolean;
  /** Which plaza theme take this visit plays. */
  themeVariant: number;
  /** Shows a quiet line to the player (the chat's system line). */
  notice?: (line: string) => void;
}

export interface RemoteStep {
  key: number;
  position: Vec3;
  grounded: boolean;
}

export interface AudioFrame {
  dt: number;
  /** Listener: between the head and the camera (see shell.ts). */
  listener: Vec3;
  /** Camera direction. */
  forward: Vec3;
  /** Camera up (world space); +y when omitted. */
  up?: Vec3;
  /** Player rig position. */
  player: Vec3;
  grounded: boolean;
  vy: number;
  /** Planar speed (m/s). */
  speed: number;
  traveling: boolean;
  /** The ring being stood in and how long (portal dwell), or null. `held`: the dwell is spent. */
  dwell: { id: string; elapsed: number; held?: boolean } | null;
  /** Other players in the shard. */
  present: number;
  /** Near-tier remote players this frame: the first `remoteCount` entries (all when omitted). */
  remotes?: readonly RemoteStep[];
  remoteCount?: number;
}

/** What the director gets each frame (one object, reused; `dwell` and `portal` are reused too). */
export interface DirectorFeed extends Omit<DirectorInput, 'unlocked'> {
  /** The ring whose dwell is charging, or null (stepped out, or the dwell is spent). Same ring as `dwell`. */
  entering: string | null;
}

/** Slots shell.ts fills from `remotes.forEachNear` every frame, reused so a frame allocates nothing. */
export class RemoteStepPool {
  readonly steps: RemoteStep[];
  count = 0;

  constructor(size = 32) {
    this.steps = Array.from({ length: size }, () => ({ key: 0, position: { x: 0, y: 0, z: 0 }, grounded: false }));
  }

  /** Bound once, so it can go straight to `forEachNear`. Players past the pool size are skipped. */
  readonly add = (key: number, position: Vec3, grounded: boolean): void => {
    if (this.count >= this.steps.length) return;
    const slot = this.steps[this.count++]!;
    slot.key = key;
    copyVec(slot.position, position);
    slot.grounded = grounded;
  };

  clear(): void {
    this.count = 0;
  }
}

const BAR_Y = -150;
/** A positional loop starts this far past its manifest maxDistance, so it fades in from far off... */
const START_MARGIN = 5;
/** ...and stops this much further out, so standing on the edge does not restart it. */
const STOP_MARGIN = 10;
// Start radii until the manifest loads: hum 45 m and music hint 20 m, plus the margin.
const HUM_RADIUS = 50;
const HINT_RADIUS = 25;
/** A ring's scope loads this far before its hum can start. */
const SCOPE_LEAD = 12;
const BAR_SCOPE_RADIUS = 45;
const APPROACH_COOLDOWN_S = 4;
const DWELL_CUT_FADE = 0.12;
const REMOTE_STEP_RADIUS = 14;
/** Only the nearest few remote players' footsteps play. */
const REMOTE_STEP_VOICES = 6;
/** Faster than this between two frames is a teleport or snapshot jump, not walking. */
const REMOTE_TELEPORT_SPEED = 30;
const REMOTE_FORGET_S = 1;
/** Remote emotes: at most this many per window, closest first; the rest are dropped. */
const EMOTE_BURST = 4;
const EMOTE_WINDOW_S = 0.5;
const EMOTE_QUEUE = 8;
/** Emote maxDistance until the manifest loads. */
const EMOTE_RADIUS = 30;
const JOIN_GRACE_S = 6;
const JOIN_GAP_S = 1.5;
const JOIN_MAX_PRESENT = 40;
const REWARD_DELAY_S = 2.2;
const PAD_HINT_DELAY_S = 1;
export const PAD_SOUND_HINT = 'Press any key or click to turn on sound.';

const UP: Vec3 = { x: 0, y: 1, z: 0 };
// One-shots whose options never change.
const JUMP: PlayOptions = { gainDb: -4 };
const LAND: PlayOptions = { gainDb: -3 };
const LAND_HEAVY: PlayOptions = { gainDb: 0 };
const WIND: PlayOptions = { loop: true, fadeIn: 0.6, gainDb: -10 };
const PRESENCE: PlayOptions = { gainDb: -6 };
const OWN_EMOTE: PlayOptions = { priority: 70 };
const PORTAL_EVENT: PlayOptions = { priority: 100 };

function dist(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function planar(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

function copyVec(out: Vec3, from: Vec3): Vec3 {
  out.x = from.x;
  out.y = from.y;
  out.z = from.z;
  return out;
}

/** One looping sound and the voice playing it, if any. */
interface LoopSlot {
  /** Debug label. */
  readonly name: string;
  readonly sound: string;
  /** Built once, reused by every restart. */
  readonly options: PlayOptions;
  /** Stop fade (s). */
  readonly fade: number;
  voice: Voice | null;
}

/** A positional loop that runs while the listener is within reach. */
interface SpatialLoop extends LoopSlot {
  readonly position: Vec3;
  readonly bar: boolean;
  /** Start inside this distance: the manifest's maxDistance + START_MARGIN once known. */
  radius: number;
  sized: boolean;
}

interface PortalAudio {
  readonly id: string;
  readonly position: Vec3;
  readonly scope: string;
  scopeLoaded: boolean;
  approachAt: number;
  readonly approach: PlayOptions;
  readonly hum: SpatialLoop;
  readonly hint: SpatialLoop;
}

/** Per remote player, pooled and reused. */
interface RemoteState {
  key: number;
  readonly clock: FootstepClock;
  /** Last position (own copy). */
  readonly position: Vec3;
  seen: number;
  distance: number;
  /** Intensity of a footfall that landed this frame, or -1. */
  step: number;
}

interface QueuedEmote {
  sound: string;
  readonly position: Vec3;
  distance: number;
}

function loopSlot(name: string, sound: string, options: PlayOptions, fade: number): LoopSlot {
  return { name, sound, options, fade, voice: null };
}

function spatialLoop(name: string, sound: string, at: Vec3, radius: number, bar: boolean, fade: number, gainDb?: number): SpatialLoop {
  const position = copyVec({ x: 0, y: 0, z: 0 }, at);
  return { name, sound, options: { position, loop: true, fadeIn: fade, gainDb }, fade, voice: null, position, bar, radius, sized: false };
}

function portalAudio(spot: PortalSpot): PortalAudio {
  const key = spot.id.replace(/-/g, '_');
  const position = copyVec({ x: 0, y: 0, z: 0 }, spot.position);
  return {
    id: spot.id,
    position,
    scope: `portal:${spot.id}`,
    scopeLoaded: false,
    approachAt: -Infinity,
    approach: { position },
    hum: spatialLoop(`hum:${key}`, `amb_portal_hum_${key}`, position, HUM_RADIUS, false, 1.5),
    hint: spatialLoop(`hint:${key}`, `mus_portal_${key}`, position, HINT_RADIUS, false, 2),
  };
}

function live(voice: Voice | null): voice is Voice {
  return voice !== null && !voice.done;
}

export interface HubAudio {
  firstFrame(): void;
  frame(f: AudioFrame): void;
  travelStart(): void;
  travelFailed(): void;
  fallRescue(): void;
  /** Sound is not playing yet: no gesture, or the browser refused the context. */
  readonly locked: boolean;
  /** A gamepad button went down: try to unlock; hint once per visit if sound stays off. */
  padPressed(): void;
  /** Own emote (2D) or another player's at `position` (queued, closest first, rate-limited). */
  emote(id: string, position?: Vec3 | null): void;
  /** A Relic arrived. Before sound runs (a return from a game, no gesture yet) it waits for it. */
  relicsGained(): void;
  /** Verse arrived with a return from a game (later rises play from shell.ts directly). */
  verseGained(): void;
  connection(state: 'online' | 'lost'): void;
  toggleMute(): boolean;
  /** Dev: running loops and tracked remote players. */
  readonly debug: { loops: string[]; remotes: number; time: number };
}

export function createHubAudio(port: AudioPort, setup: HubAudioSetup): HubAudio {
  let time = 0;
  let started = false;
  /** Between travelStart and a failed launch or a frame that is no longer traveling (bfcache return). */
  let leaving = false;
  let inBar = false;
  let barLoaded = false;
  let arrivalPlayed = !setup.arrival;
  const waiting = new Set<'relic' | 'verse'>();
  let unlockedAt: number | null = null;
  /** First pad press while sound was off, waiting to see whether it unlocked. */
  let padPressAt: number | null = null;
  let padHinted = false;

  // Local player.
  const steps = new FootstepClock();
  let airTime = 0;
  let minVy = 0;
  let wasGrounded = true;
  let wind: Voice | null = null;
  let windLevel = 1;

  // Loops.
  const bed = loopSlot('bed', 'amb_plaza_bed', { loop: true, fadeIn: 2.5 }, 1.5);
  const crowd = loopSlot('crowd', 'amb_plaza_crowd', { loop: true, fadeIn: 3 }, 1.5);
  const barRoom = loopSlot('bar-room', 'amb_bar_room', { loop: true, fadeIn: 1.5 }, 1);
  const portals = setup.portals.map(portalAudio);
  const emitters = setup.emitters.map((e) => spatialLoop(`emit:${e.id}`, e.id, e.position, e.radius, !!e.bar, 1.5, e.gainDb));
  const loops: readonly LoopSlot[] = [bed, crowd, barRoom, ...portals.flatMap((p) => [p.hum, p.hint]), ...emitters];
  let crowdVoice: Voice | null = null;
  let crowdLevel = 1;

  // Portals and the director.
  let nearPortal: PortalAudio | null = null;
  const focus = { id: '', distance: 0 };
  const charge = { id: '', elapsed: 0 };
  const director: DirectorFeed = { zone: 'plaza', portal: null, barDoorDistance: Infinity, dwell: null, entering: null };
  let dwellRing: string | null = null;
  let dwellVoice: Voice | null = null;

  // Remote players.
  const remoteByKey = new Map<number, RemoteState>();
  const remoteActive: RemoteState[] = [];
  const remoteSpare: RemoteState[] = [];
  /** The nearest remotes within step range this frame, sorted by distance. */
  const nearest: RemoteState[] = [];
  let nearestCount = 0;
  const emoteQueue: QueuedEmote[] = Array.from({ length: EMOTE_QUEUE }, () => ({ sound: '', position: { x: 0, y: 0, z: 0 }, distance: 0 }));
  let emoteQueued = 0;
  /** When the last EMOTE_BURST remote emotes played (ring buffer; `emoteNext` is the oldest). */
  const emotePlayedAt: number[] = new Array<number>(EMOTE_BURST).fill(-Infinity);
  let emoteNext = 0;
  const emoteSounds = new Map<string, string>();
  const lastListener: Vec3 = { x: 0, y: 0, z: 0 };
  let lastPresent = -1;
  let lastJoinAt = -Infinity;
  let onlineAt = 0;

  function safely(run: () => void): void {
    try {
      run();
    } catch {
      // Audio is never authoritative.
    }
  }

  // ---- loops -------------------------------------------------------------------------------

  function setLoop(slot: LoopSlot, want: boolean): void {
    if (want) {
      if (!live(slot.voice)) slot.voice = port.play(slot.sound, slot.options);
    } else if (slot.voice) {
      slot.voice.stop(slot.fade);
      slot.voice = null;
    }
  }

  function stopLoops(fade: number): void {
    for (const slot of loops) {
      slot.voice?.stop(fade);
      slot.voice = null;
    }
  }

  /** maxDistance + START_MARGIN from the manifest once it has loaded; the setup radius until then. */
  function startRadius(slot: SpatialLoop): number {
    if (slot.sized) return slot.radius;
    const entry = port.entry?.(slot.sound);
    if (entry) {
      slot.sized = true;
      if (entry.distance) slot.radius = entry.distance.maxDistance + START_MARGIN;
    }
    return slot.radius;
  }

  /** Starts inside the radius, stops STOP_MARGIN past it. */
  function updateSpatial(slot: SpatialLoop, listener: Vec3, here: boolean): void {
    const radius = startRadius(slot);
    const reach = live(slot.voice) ? radius + STOP_MARGIN : radius;
    setLoop(slot, here && dist(listener, slot.position) < reach);
  }

  // ---- local player ------------------------------------------------------------------------

  function updateLocal(f: AudioFrame): void {
    const step = steps.advance(f.speed, f.dt, f.grounded);
    if (step) {
      port.play(surfaceAt(f.player.y) === 'gloss' ? 'sfx_step_gloss' : 'sfx_step_stone', { gainDb: -7 + 6 * step.intensity, priority: 60 });
    }
    if (f.grounded) {
      if (!wasGrounded && airTime > 0.22) {
        const heavy = minVy < -18 || airTime > 1.3;
        port.play(heavy ? 'sfx_land_heavy' : 'sfx_land', heavy ? LAND_HEAVY : LAND);
      }
      airTime = 0;
      minVy = 0;
    } else {
      if (wasGrounded && f.vy > 3) port.play('sfx_jump', JUMP);
      airTime += f.dt;
      minVy = Math.min(minVy, f.vy);
    }
    wasGrounded = f.grounded;
    updateWind(!f.grounded && airTime > 0.9, f.vy);
  }

  /** A long fall or flight: wind that grows with speed. */
  function updateWind(windy: boolean, vy: number): void {
    if (!windy) {
      wind?.stop(0.35);
      wind = null;
      return;
    }
    if (!live(wind)) {
      wind = port.play('sfx_fly_whoosh', WIND);
      windLevel = 1;
    }
    const level = Math.min(1, 0.35 + Math.abs(vy) / 40);
    if (wind && Math.abs(level - windLevel) > 0.01) {
      wind.setGain(level, 0.2);
      windLevel = level;
    }
  }

  // ---- portals -----------------------------------------------------------------------------

  function updatePortals(f: AudioFrame): void {
    let closest: PortalAudio | null = null;
    let closestDistance = PORTAL_FOCUS_RADIUS;
    for (let i = 0; i < portals.length; i++) {
      const portal = portals[i]!;
      const d = planar(f.player, portal.position);
      if (!portal.scopeLoaded && d < startRadius(portal.hum) + SCOPE_LEAD) {
        portal.scopeLoaded = true;
        port.loadScope(portal.scope);
      }
      updateSpatial(portal.hum, f.listener, !inBar);
      updateSpatial(portal.hint, f.listener, !inBar);
      if (!inBar && d < closestDistance) {
        closest = portal;
        closestDistance = d;
      }
    }
    if (closest && closest !== nearPortal && time - closest.approachAt > APPROACH_COOLDOWN_S) {
      closest.approachAt = time;
      port.play('sfx_portal_approach', closest.approach);
    }
    nearPortal = closest;
    if (closest) {
      focus.id = closest.id;
      focus.distance = closestDistance;
    }
    director.portal = closest ? focus : null;
  }

  /**
   * The dwell charge plays on entering a ring and is cut on stepping out before it launches. The
   * director hears about a charging dwell only (not a held one: the dwell is spent).
   */
  function updateDwell(f: AudioFrame): void {
    const ring = f.dwell?.id ?? null;
    const charging = f.dwell !== null && !f.dwell.held;
    if (ring !== dwellRing) {
      dwellVoice?.stop(DWELL_CUT_FADE);
      dwellVoice = charging ? port.play('sfx_portal_dwell') : null;
      dwellRing = ring;
    }
    if (f.dwell !== null && charging) {
      charge.id = f.dwell.id;
      charge.elapsed = f.dwell.elapsed;
    }
    director.dwell = charging ? charge : null;
    director.entering = charging ? charge.id : null;
  }

  // ---- ambience ----------------------------------------------------------------------------

  function updateAmbience(f: AudioFrame): void {
    setLoop(bed, !inBar);
    setLoop(crowd, !inBar);
    setLoop(barRoom, inBar);
    followCrowd(f.present);
    for (let i = 0; i < emitters.length; i++) {
      const emitter = emitters[i]!;
      updateSpatial(emitter, f.listener, emitter.bar === inBar);
    }
  }

  /** The crowd swells with the players present (a new gain only when it changes). */
  function followCrowd(present: number): void {
    const voice = crowd.voice;
    if (!live(voice)) return;
    const level = 0.45 + 0.55 * Math.min(1, present / 20);
    if (voice === crowdVoice && level === crowdLevel) return;
    voice.setGain(level, 1);
    crowdVoice = voice;
    crowdLevel = level;
  }

  // ---- remote players ----------------------------------------------------------------------

  function updateRemotes(f: AudioFrame): void {
    const list = f.remotes;
    const count = list ? Math.min(f.remoteCount ?? list.length, list.length) : 0;
    nearestCount = 0;
    for (let i = 0; i < count; i++) trackRemote(list![i]!, f);
    for (let i = 0; i < nearestCount; i++) {
      const remote = nearest[i]!;
      if (remote.step < 0) continue;
      port.play(surfaceAt(remote.position.y) === 'gloss' ? 'sfx_step_gloss' : 'sfx_step_stone', {
        position: remote.position,
        gainDb: -9 + 5 * remote.step,
        priority: 25,
      });
    }
    forgetRemotes();
  }

  function trackRemote(r: RemoteStep, f: AudioFrame): void {
    let state = remoteByKey.get(r.key);
    let speed = 0;
    if (state) {
      if (f.dt > 0) speed = planar(r.position, state.position) / f.dt;
    } else {
      state = remoteSpare.pop() ?? { key: 0, clock: new FootstepClock(), position: { x: 0, y: 0, z: 0 }, seen: 0, distance: 0, step: -1 };
      state.key = r.key;
      state.clock.reset();
      remoteByKey.set(r.key, state);
      remoteActive.push(state);
    }
    copyVec(state.position, r.position);
    state.seen = time;
    state.step = -1;
    if (speed > REMOTE_TELEPORT_SPEED) {
      state.clock.reset();
      return;
    }
    const step = state.clock.advance(speed, f.dt, r.grounded);
    if (step) state.step = step.intensity;
    state.distance = dist(f.listener, state.position);
    if (state.distance < REMOTE_STEP_RADIUS) keepNearest(state);
  }

  /** Insertion into the sorted list of the REMOTE_STEP_VOICES nearest. */
  function keepNearest(state: RemoteState): void {
    let i: number;
    if (nearestCount < REMOTE_STEP_VOICES) i = nearestCount++;
    else if (state.distance < nearest[REMOTE_STEP_VOICES - 1]!.distance) i = REMOTE_STEP_VOICES - 1;
    else return;
    while (i > 0 && nearest[i - 1]!.distance > state.distance) {
      nearest[i] = nearest[i - 1]!;
      i--;
    }
    nearest[i] = state;
  }

  function forgetRemotes(): void {
    for (let i = remoteActive.length - 1; i >= 0; i--) {
      const state = remoteActive[i]!;
      if (time - state.seen <= REMOTE_FORGET_S) continue;
      remoteActive[i] = remoteActive[remoteActive.length - 1]!;
      remoteActive.pop();
      remoteByKey.delete(state.key);
      remoteSpare.push(state);
    }
  }

  function emoteSound(id: string): string {
    let sound = emoteSounds.get(id);
    if (sound === undefined) {
      sound = `sfx_emote_${id}`;
      emoteSounds.set(id, sound);
    }
    return sound;
  }

  /** Keeps the closest EMOTE_QUEUE emotes within earshot until the next frame. */
  function queueEmote(sound: string, position: Vec3): void {
    const distance = dist(lastListener, position);
    if (distance > (port.entry?.(sound)?.distance?.maxDistance ?? EMOTE_RADIUS)) return;
    let slot: QueuedEmote | undefined;
    if (emoteQueued < EMOTE_QUEUE) slot = emoteQueue[emoteQueued++];
    else {
      const farthest = emoteQueue.reduce((a, b) => (b.distance > a.distance ? b : a));
      if (farthest.distance > distance) slot = farthest;
    }
    if (!slot) return;
    slot.sound = sound;
    copyVec(slot.position, position);
    slot.distance = distance;
  }

  /** Plays queued emotes closest first while the window allows; the rest are dropped (stale). */
  function flushEmotes(): void {
    while (emoteQueued > 0 && time - emotePlayedAt[emoteNext]! >= EMOTE_WINDOW_S) {
      let pick = 0;
      for (let i = 1; i < emoteQueued; i++) if (emoteQueue[i]!.distance < emoteQueue[pick]!.distance) pick = i;
      const emote = emoteQueue[pick]!;
      port.play(emote.sound, { position: emote.position, priority: 30 });
      emotePlayedAt[emoteNext] = time;
      emoteNext = (emoteNext + 1) % EMOTE_BURST;
      emoteQueue[pick] = emoteQueue[emoteQueued - 1]!;
      emoteQueue[emoteQueued - 1] = emote;
      emoteQueued--;
    }
    emoteQueued = 0;
  }

  function updatePresence(f: AudioFrame): void {
    if (lastPresent < 0 || time - onlineAt < JOIN_GRACE_S) {
      lastPresent = f.present;
      return;
    }
    if (f.present !== lastPresent && time - lastJoinAt > JOIN_GAP_S && f.present < JOIN_MAX_PRESENT) {
      port.play(f.present > lastPresent ? 'sfx_player_join' : 'sfx_player_leave', PRESENCE);
      lastJoinAt = time;
    }
    lastPresent = f.present;
  }

  // ---- frame -------------------------------------------------------------------------------

  function audible(): boolean {
    return port.running ?? port.unlocked;
  }

  /** A second after a pad press, still silent: one hint per visit. */
  function updatePadHint(): void {
    if (padPressAt === null) return;
    if (audible()) padPressAt = null;
    else if (time - padPressAt >= PAD_HINT_DELAY_S) {
      padPressAt = null;
      padHinted = true;
      setup.notice?.(PAD_SOUND_HINT);
    }
  }

  /** The arrival whoosh and rewards that landed before the first gesture. */
  function updateUnlock(): void {
    if (!audible()) return;
    if (unlockedAt === null) unlockedAt = time;
    if (!arrivalPlayed) {
      arrivalPlayed = true;
      port.play('sfx_arrive_whoosh');
    }
    if (waiting.size && time - unlockedAt > REWARD_DELAY_S) {
      if (waiting.has('relic')) port.stinger('stg_relic_gain');
      else port.play('sfx_verse_gain');
      waiting.clear();
    }
  }

  function step(f: AudioFrame): void {
    time += f.dt;
    port.setListener(f.listener, f.forward, f.up ?? UP);
    copyVec(lastListener, f.listener);
    updatePadHint();
    if (f.traveling) {
      emoteQueued = 0;
      return;
    }
    leaving = false;
    inBar = f.player.y < BAR_Y;
    const clubDistance = setup.clubDoor ? dist(f.player, setup.clubDoor) : Infinity;
    if ((inBar || clubDistance < BAR_SCOPE_RADIUS) && !barLoaded) {
      barLoaded = true;
      port.loadScope('bar');
    }
    updateUnlock();
    updateLocal(f);
    updatePortals(f);
    updateDwell(f);
    updateAmbience(f);
    updateRemotes(f);
    flushEmotes();
    updatePresence(f);
    director.zone = inBar ? 'bar' : 'plaza';
    director.barDoorDistance = clubDistance;
    port.updateDirector(director);
  }

  return {
    firstFrame() {
      safely(() => {
        if (started) return;
        started = true;
        port.afterFirstFrame();
        port.startDirector({
          barSpeakers: [...setup.barSpeakers],
          barDoor: setup.clubDoor,
          arrival: setup.arrival,
          themeVariant: setup.themeVariant,
        });
      });
    },
    frame(f) {
      try {
        step(f);
      } catch {
        // Audio is never authoritative.
      }
    },
    get locked() {
      try {
        return !audible();
      } catch {
        return false;
      }
    },
    padPressed() {
      safely(() => {
        if (audible()) return;
        port.unlock();
        if (!padHinted && padPressAt === null) padPressAt = time;
      });
    },
    travelStart() {
      safely(() => {
        if (leaving) return;
        leaving = true;
        port.play('sfx_portal_enter', PORTAL_EVENT);
        port.leave();
        stopLoops(0.38);
        wind?.stop(0.2);
        wind = null;
        emoteQueued = 0;
      });
    },
    travelFailed() {
      safely(() => {
        leaving = false;
        port.resume();
        port.play('sfx_portal_fail', PORTAL_EVENT);
      });
    },
    fallRescue() {
      safely(() => {
        if (!leaving) port.play('sfx_fall_rescue');
      });
    },
    emote(id, position) {
      safely(() => {
        if (leaving) return;
        if (position) queueEmote(emoteSound(id), position);
        else port.play(emoteSound(id), OWN_EMOTE);
      });
    },
    relicsGained() {
      safely(() => {
        if (audible()) port.stinger('stg_relic_gain');
        else waiting.add('relic');
      });
    },
    verseGained() {
      safely(() => {
        if (audible()) port.play('sfx_verse_gain');
        else waiting.add('verse');
      });
    },
    connection(state) {
      safely(() => {
        if (state === 'online') {
          onlineAt = time;
          lastPresent = -1;
        }
        port.play(state === 'online' ? 'ui_connection_back' : 'ui_connection_lost');
      });
    },
    toggleMute() {
      try {
        return port.toggleMute();
      } catch {
        return false;
      }
    },
    get debug() {
      return { loops: loops.filter((slot) => live(slot.voice)).map((slot) => slot.name), remotes: remoteActive.length, time };
    },
  };
}

/** Alternates the plaza theme take per visit (session storage; 0 when storage is off). */
export function nextThemeVariant(storage: Pick<Storage, 'getItem' | 'setItem'> | null, takes = 2): number {
  try {
    const last = Number(storage?.getItem('hub:audio:theme') ?? '-1');
    const next = Number.isFinite(last) ? (last + 1) % takes : 0;
    storage?.setItem('hub:audio:theme', String(next));
    return next;
  } catch {
    return 0;
  }
}
