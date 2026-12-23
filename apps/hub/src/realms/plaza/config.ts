import type { GameId } from '@metaverse/hub-sdk';
import { RELICS } from '../../core/relics';
import type { PortalConfig } from '../../config';
import { LIVE_GAMES } from '../../registry.gen';

export const PORTAL_DISTANCE = 96;
export const PORTAL_TRIGGER_RADIUS = 2.4;
/** Artist slots are 72° apart, castle at north. Two slots of yaw keep HPOS10I on the north gate. */
export const PLAZA_SLOT = (Math.PI * 2) / 5;
export const PLAZA_YAW = -2 * PLAZA_SLOT;
/** The fifth artist slot's angle, on the avenue in front of the Bar. The Open World and Racer rings stand beside it. */
export const BAR_ANGLE = 3 * PLAZA_SLOT + PLAZA_YAW;
/**
 * Sproto Open World stands this many metres of arc from the Bar's slot, on the Green Hill side
 * (lower angle). The Bar's fence gap is on the other side, so the door path stays clear.
 */
export const OPEN_WORLD_ARC = 10;
/**
 * Sproto Racer stands this many metres of arc past Open World, further toward Green Hill.
 * The Bar's fence gap stays on the far side of the Bar's slot.
 */
export const RACER_ARC = 10;

/** Where each ring stands and what its place is called. The games themselves are in registry/games.json. */
const RING_PLACES: Partial<Record<GameId, { place: string; angle: number }>> = {
  hpos10i: { place: 'Green Hill Zone', angle: 2 * PLAZA_SLOT + PLAZA_YAW },
  nobu: { place: 'The Kennel', angle: 4 * PLAZA_SLOT + PLAZA_YAW },
  'peoples-bitcoin': { place: 'The White House', angle: 1 * PLAZA_SLOT + PLAZA_YAW },
  sproto: { place: 'The Castle', angle: 0 * PLAZA_SLOT + PLAZA_YAW },
  // Fifth ring, beside the Bar's slot on the same 96 m circle. Like every ring it faces the statue.
  'sproto-open-world': { place: 'Sproutvale', angle: BAR_ANGLE - OPEN_WORLD_ARC / PORTAL_DISTANCE },
  // Sixth ring, 10 m of arc past Open World on the same 96 m circle. Like every ring it faces the statue.
  'sproto-racer': { place: 'The Paddock', angle: BAR_ANGLE - (OPEN_WORLD_ARC + RACER_ARC) / PORTAL_DISTANCE },
};

const GAMES = [...LIVE_GAMES].sort((a, b) => a.order - b.order);

/** A ring game with no entry in RING_PLACES gets no ring; test/registry.test.ts names it. */
export const PORTALS: readonly PortalConfig[] = GAMES.flatMap(({ id, entry, name, color, mature }) => {
  const at = RING_PLACES[id];
  if (entry !== 'ring' || !at) return [];
  return [{ distance: PORTAL_DISTANCE, triggerRadius: PORTAL_TRIGGER_RADIUS, id, label: name, ...at, color, ...(mature && { mature }) }];
});

/** The cabinet picker has room for a longer line than the menu. */
const PICKER_BLURB: Partial<Record<GameId, string>> = {
  'sproto-arcade': 'The Long Way Home · twelve giant bosses, a rooftop chase and the code shaft',
};

/**
 * Games that share the arcade cabinet inside the Bar, in picker order. Press E at the cabinet and
 * pick one to launch it with a portal ticket.
 */
export const ARCADE_GAMES = GAMES
  .filter((game) => game.entry === 'cabinet')
  .map(({ id, name, color, blurb }) => ({ id, label: name, place: 'The Bar arcade', color, blurb: PICKER_BLURB[id] ?? blurb }));

export const PORTAL_STANDOFF = 7.5;
export const SPAWN_DISTANCE = 42;
/** Shared by the visible plaza steps and capsule surfaces, in metres (top radius, base radius, height). */
export const PLAZA_PEDESTAL_TIERS = [[24, 25, 1.3], [20.5, 21.5, 1.3], [17, 18, 1.3]] as const;
export const PLAZA_PEDESTAL_SEGMENTS = 64;
export const MONUMENT_RADIUS = 4.2;
export const PEDESTAL_HEIGHT = 1.45;
export const CURB_RADIUS = 28.5;
export const PILLAR_OFFSET = 1.7;
export const PILLAR_HEIGHT = 3.05;
export const PILLAR_WIDTH = 0.44;
export const BOLLARD_RADIUS = 13.5;

/** Monument angles stay in plaza ring order. Eight Relics sit 45° apart. */
const SOCKET_ANGLES = [Math.PI / 4, (3 * Math.PI) / 4, (-3 * Math.PI) / 4, -Math.PI / 4, 0, Math.PI, Math.PI / 2, -Math.PI / 2];
export const SOCKETS = RELICS.map((relic, index) => ({ ...relic, relic: relic.name, angle: SOCKET_ANGLES[index]! }));
export const PEDESTAL_COLORS = RELICS.map(relic => relic.color);
export const ARCADE_RELIC = SOCKETS[4];
