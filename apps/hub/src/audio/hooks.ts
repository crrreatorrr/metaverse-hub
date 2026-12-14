/**
 * The plaza's world and social sound, driven once per frame from shell.ts (AudioFrame) plus a few
 * events. Everything here is plain data in, `audio.*` calls out, so it runs under node tests with a
 * fake port. Nothing here throws into the frame loop: `frame()` is wrapped.
 *
 * - Local player: footsteps (stone / Bar gloss), jump, land, heavy land, long-fall wind. 2D.
 * - Portals: per-game hum and music hint (positional, loaded by scope as the player nears), the
 *   approach swell on entering a ring's 18 m radius, the dwell charge, the enter whoosh, the fail.
 * - Ambience: plaza bed and crowd (crowd swells with players present), positional emitters
 *   (waterfall, flag, coins, billboard, hologram, the four zones), the Bar room and neon.
 * - Music: the director (plaza theme with portal focus, Bar club, arrival, stingers).
 * - Others: near-tier remote footsteps, emotes, join/leave (rate-limited).
 */
import type { audio as Audio } from './index';
import type { Vec3, Voice } from './engine';
import { FootstepClock, surfaceAt } from './footsteps';
import { PORTAL_FOCUS_RADIUS } from './director';

export type AudioPort = Pick<
  typeof Audio,
  'play' | 'loadScope' | 'setListener' | 'startDirector' | 'updateDirector' | 'stinger' | 'leave' | 'resume' | 'afterFirstFrame' | 'unlocked' | 'toggleMute'
>;

export interface PortalSpot {
  /** Game id (`nobu`, `sproto-racer`): its manifest scope is `portal:<id>`. */
  id: string;
  position: Vec3;
}

export interface Emitter {
  id: string;
  position: Vec3;
  /** Start inside this distance (m); stop 10 m past it. */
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
  forward: Vec3;
  /** Player rig position. */
  player: Vec3;
  grounded: boolean;
  vy: number;
  /** Planar speed (m/s). */
  speed: number;
  traveling: boolean;
  /** The ring being stood in and how long (portal dwell), or null. */
  dwell: { id: string; elapsed: number } | null;
  /** Other players in the shard. */
  present: number;
  /** Near-tier remote players this frame. */
  remotes?: Iterable<RemoteStep>;
}

const BAR_Y = -150;
// Just past each sound's manifest maxDistance (hum 45 m, music hint 20 m), so it starts silent.
const HUM_RADIUS = 50;
const HINT_RADIUS = 24;
const SCOPE_RADIUS = 62;
const REMOTE_STEP_RADIUS = 14;
const JOIN_GRACE_S = 6;
const JOIN_GAP_S = 1.5;
const APPROACH_COOLDOWN_S = 4;

function dist(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function planar(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

function soundKey(id: string): string {
  return id.replace(/-/g, '_');
}

export interface HubAudio {
  firstFrame(): void;
  frame(f: AudioFrame): void;
  travelStart(): void;
  travelFailed(): void;
  fallRescue(): void;
  emote(id: string, position?: Vec3 | null): void;
  /** A Relic arrived. Before the first gesture (a return from a game) it waits until sound unlocks. */
  relicsGained(): void;
  /** Verse arrived with a return from a game (later rises play from shell.ts directly). */
  verseGained(): void;
  connection(state: 'online' | 'lost'): void;
  toggleMute(): boolean;
  /** Dev: what is running. */
  readonly debug: { loops: string[]; time: number };
}

export function createHubAudio(port: AudioPort, setup: HubAudioSetup): HubAudio {
  let time = 0;
  let started = false;
  let inBar: boolean | null = null;
  const steps = new FootstepClock();
  let airTime = 0;
  let minVy = 0;
  let wasGrounded = true;
  let wind: Voice | null = null;
  let arrivalPlayed = !setup.arrival;
  let barLoaded = false;
  const loadedScopes = new Set<string>();
  /** Positional and bed loops by key. */
  const loops = new Map<string, Voice>();
  let crowd: Voice | null = null;
  let lastDwell: string | null = null;
  let nearPortal: string | null = null;
  const approachAt = new Map<string, number>();
  const remoteClocks = new Map<number, { clock: FootstepClock; last: Vec3; seen: number }>();
  let lastPresent = -1;
  let lastJoinAt = -Infinity;
  let onlineAt = 0;
  /** Rewards that landed while sound was locked: played a moment after unlock (after the arrival sting). */
  const waiting = new Set<'relic' | 'verse'>();
  let unlockedAt: number | null = null;

  function loop(key: string, want: boolean, start: () => Voice | null, fade = 1.2): void {
    const voice = loops.get(key);
    if (want) {
      if (voice && !voice.done) return;
      const next = start();
      if (next) loops.set(key, next);
      else loops.delete(key);
    } else if (voice) {
      voice.stop(fade);
      loops.delete(key);
    }
  }

  function scope(name: string): void {
    if (loadedScopes.has(name)) return;
    loadedScopes.add(name);
    port.loadScope(name);
  }

  function updateLocal(f: AudioFrame): void {
    const surface = surfaceAt(f.player.y);
    const step = steps.advance(f.speed, f.dt, f.grounded);
    if (step) {
      port.play(surface === 'gloss' ? 'sfx_step_gloss' : 'sfx_step_stone', { gainDb: -7 + 6 * step.intensity, priority: 60 });
    }
    if (f.grounded) {
      if (!wasGrounded && airTime > 0.22) {
        const heavy = minVy < -18 || airTime > 1.3;
        port.play(heavy ? 'sfx_land_heavy' : 'sfx_land', { gainDb: heavy ? 0 : -3 });
      }
      airTime = 0;
      minVy = 0;
    } else {
      if (wasGrounded && f.vy > 3) port.play('sfx_jump', { gainDb: -4 });
      airTime += f.dt;
      minVy = Math.min(minVy, f.vy);
    }
    wasGrounded = f.grounded;
    // A long fall or flight: wind that grows with speed.
    const windy = !f.grounded && airTime > 0.9;
    if (windy && (!wind || wind.done)) wind = port.play('sfx_fly_whoosh', { loop: true, fadeIn: 0.6, gainDb: -10 });
    if (wind && !wind.done) {
      if (!windy) {
        wind.stop(0.35);
        wind = null;
      } else {
        wind.setGain(Math.min(1, 0.35 + Math.abs(f.vy) / 40), 0.2);
      }
    }
  }

  function updatePortals(f: AudioFrame): { id: string; distance: number } | null {
    let nearest: { id: string; distance: number; position: Vec3 } | null = null;
    for (const portal of setup.portals) {
      const d = planar(f.player, portal.position);
      const key = soundKey(portal.id);
      const outside = !inBar;
      if (d < SCOPE_RADIUS) scope(`portal:${portal.id}`);
      loop(`hum:${key}`, outside && d < HUM_RADIUS, () =>
        port.play(`amb_portal_hum_${key}`, { position: portal.position, loop: true, fadeIn: 1.5 }), 1.5);
      loop(`hint:${key}`, outside && d < HINT_RADIUS, () =>
        port.play(`mus_portal_${key}`, { position: portal.position, loop: true, fadeIn: 2 }), 2);
      if (outside && d < PORTAL_FOCUS_RADIUS && (!nearest || d < nearest.distance)) nearest = { id: portal.id, distance: d, position: portal.position };
    }
    const id = nearest?.id ?? null;
    if (id && id !== nearPortal && time - (approachAt.get(id) ?? -Infinity) > APPROACH_COOLDOWN_S) {
      approachAt.set(id, time);
      port.play('sfx_portal_approach', { position: nearest!.position });
    }
    nearPortal = id;
    const dwell = f.dwell?.id ?? null;
    if (dwell && dwell !== lastDwell) port.play('sfx_portal_dwell');
    lastDwell = dwell;
    return nearest ? { id: nearest.id, distance: nearest.distance } : null;
  }

  function updateAmbience(f: AudioFrame): void {
    const outside = !inBar;
    loop('bed', outside, () => port.play('amb_plaza_bed', { loop: true, fadeIn: 2.5 }), 1.5);
    loop('crowd', outside, () => port.play('amb_plaza_crowd', { loop: true, fadeIn: 3 }), 1.5);
    crowd = loops.get('crowd') ?? null;
    if (crowd && !crowd.done) crowd.setGain(0.45 + 0.55 * Math.min(1, f.present / 20), 1);
    loop('bar-room', !outside, () => port.play('amb_bar_room', { loop: true, fadeIn: 1.5 }), 1);
    for (const e of setup.emitters) {
      const d = dist(f.player, e.position);
      const here = e.bar ? !outside : outside;
      const voice = loops.get(`emit:${e.id}`);
      const want = here && (voice && !voice.done ? d < e.radius + 10 : d < e.radius);
      loop(`emit:${e.id}`, want, () => port.play(e.id, { position: e.position, loop: true, fadeIn: 1.5, gainDb: e.gainDb }), 1.5);
    }
  }

  function updateRemotes(f: AudioFrame): void {
    if (!f.remotes) return;
    for (const r of f.remotes) {
      let state = remoteClocks.get(r.key);
      if (!state) {
        state = { clock: new FootstepClock(), last: { ...r.position }, seen: time };
        remoteClocks.set(r.key, state);
      }
      const speed = f.dt > 0 ? planar(r.position, state.last) / f.dt : 0;
      state.last = { ...r.position };
      state.seen = time;
      // Teleports and snapshot jumps are not steps.
      if (speed > 30) {
        state.clock.reset();
        continue;
      }
      const step = state.clock.advance(speed, f.dt, r.grounded);
      if (step && dist(f.listener, r.position) < REMOTE_STEP_RADIUS) {
        port.play(surfaceAt(r.position.y) === 'gloss' ? 'sfx_step_gloss' : 'sfx_step_stone', {
          position: r.position,
          gainDb: -9 + 5 * step.intensity,
          priority: 25,
        });
      }
    }
    for (const [key, state] of remoteClocks) if (time - state.seen > 1) remoteClocks.delete(key);
  }

  function updatePresence(f: AudioFrame): void {
    if (lastPresent < 0 || time - onlineAt < JOIN_GRACE_S) {
      lastPresent = f.present;
      return;
    }
    if (f.present !== lastPresent && time - lastJoinAt > JOIN_GAP_S && f.present < 40) {
      port.play(f.present > lastPresent ? 'sfx_player_join' : 'sfx_player_leave', { gainDb: -6 });
      lastJoinAt = time;
    }
    lastPresent = f.present;
  }

  function step(f: AudioFrame): void {
    time += f.dt;
    port.setListener(f.listener, f.forward);
    if (f.traveling) return;
    const bar = f.player.y < BAR_Y;
    if (bar !== inBar) inBar = bar;
    const clubDistance = setup.clubDoor ? dist(f.player, setup.clubDoor) : Infinity;
    if ((bar || clubDistance < 45) && !barLoaded) {
      barLoaded = true;
      scope('bar');
    }
    if (port.unlocked && unlockedAt === null) unlockedAt = time;
    if (setup.arrival && !arrivalPlayed && port.unlocked) {
      arrivalPlayed = true;
      port.play('sfx_arrive_whoosh');
    }
    if (waiting.size && unlockedAt !== null && time - unlockedAt > 2.2) {
      if (waiting.has('relic')) port.stinger('stg_relic_gain');
      else port.play('sfx_verse_gain');
      waiting.clear();
    }
    updateLocal(f);
    const portal = updatePortals(f);
    updateAmbience(f);
    updateRemotes(f);
    updatePresence(f);
    port.updateDirector({ zone: bar ? 'bar' : 'plaza', portal, barDoorDistance: clubDistance });
  }

  return {
    firstFrame() {
      if (started) return;
      started = true;
      port.afterFirstFrame();
      port.startDirector({
        barSpeakers: [...setup.barSpeakers],
        barDoor: setup.clubDoor,
        arrival: setup.arrival,
        themeVariant: setup.themeVariant,
      });
    },
    frame(f) {
      try {
        step(f);
      } catch {
        // Audio is never authoritative.
      }
    },
    travelStart() {
      port.play('sfx_portal_enter', { priority: 100 });
      port.leave();
      for (const voice of loops.values()) voice.stop(0.38);
      loops.clear();
      wind?.stop(0.2);
      wind = null;
    },
    travelFailed() {
      port.resume();
      port.play('sfx_portal_fail', { priority: 100 });
    },
    fallRescue() {
      port.play('sfx_fall_rescue');
    },
    emote(id, position) {
      port.play(`sfx_emote_${id}`, position ? { position, priority: 30 } : { priority: 70 });
    },
    relicsGained() {
      if (port.unlocked) port.stinger('stg_relic_gain');
      else waiting.add('relic');
    },
    verseGained() {
      if (port.unlocked) port.play('sfx_verse_gain');
      else waiting.add('verse');
    },
    connection(state) {
      if (state === 'online') {
        onlineAt = time;
        lastPresent = -1;
      }
      port.play(state === 'online' ? 'ui_connection_back' : 'ui_connection_lost');
    },
    toggleMute() {
      return port.toggleMute();
    },
    get debug() {
      return { loops: [...loops.keys()], time };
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
