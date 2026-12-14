import { CylinderGeometry, Group, Mesh, MeshStandardMaterial, SphereGeometry } from 'three';
import type { GameId } from '@metaverse/hub-sdk';
import type { ClubAct } from '../../v2/sprotel-lines';

/**
 * One-line patron barks. No combat, no blocking panel.
 * The Plaza Wizard goes quiet once the Four Lights are owned.
 * A grey suit or a rugger stands at the street door for one visit, then is walked out.
 * Nobody here names a maker, and nobody calls a sproto a robot.
 */

export type PatronId = 'little-blue' | 'stool' | 'foosball' | 'darts' | 'awakened' | 'plaza-wizard' | 'grey-suit' | 'rugger';

export const CLUB_PATRON_SPOTS: Record<
  'little-blue' | 'stool' | 'foosball' | 'darts' | 'awakened',
  { x: number; z: number; radius: number }
> = {
  'little-blue': { x: 1.7, z: 1.6, radius: 1.3 },
  stool: { x: 0.5, z: 7.5, radius: 1.4 },
  foosball: { x: -12.15, z: 9.6, radius: 1.4 },
  darts: { x: -11.4, z: 3.19, radius: 1.4 },
  awakened: { x: -2.2, z: 7.5, radius: 1.4 },
};

/** South of the statue, off the spawn point at (0, 42), so the first step is clear. */
export const PLAZA_WIZARD_SPOT = { x: 8, z: 36, radius: 3.2 };

export const PATRON_NAMES: Record<PatronId, string> = {
  'little-blue': 'Little Blue',
  stool: 'Stool Regular',
  foosball: 'Foosball Player',
  darts: 'Darts Regular',
  awakened: 'Awakened Sproto',
  'plaza-wizard': 'Plaza Wizard',
  'grey-suit': 'Grey Suit',
  rugger: 'Rugger',
};

const LINES: Record<PatronId, readonly string[]> = {
  'little-blue': [
    '...',
    'The 10 flickered. Did you see it?',
    "I was going to leave. Then I didn't.",
    'You look like someone I fought. Or someone I was.',
    "The quiet doesn't reach here. Not all the way.",
  ],
  stool: [
    "Butterbeer's colder than the last loop. Or I'm just remembering the last loop.",
    "Don't sit in the grey-suit seats. There aren't any. That's how you know.",
    "Trivia Tuesday I knew every answer. Wednesday I didn't know my name. Darts anyway.",
    "Morelight was in here counting the till. Then he was on a machine. Then he said he wasn't the real one. I need a Phoenix Feather.",
    'Fellow tried to sell me an exit. Sprotel walked him out by the hat.',
    'Dog came in like the floor had seams only he could see. Sprotel just nodded.',
  ],
  foosball: [
    "Table's possessed. That's my story and I'm sticking to it.",
    "Played a wizard who swore he'd just been president. Still lost.",
    "If the ball goes under, don't follow it. Last person who did came back talking about a hatchery.",
  ],
  darts: [
    "Wednesday board's honest. The plaza rings are not.",
    "Somebody came back from Green Hill with grass on their boots and wouldn't take the boots off. Fair.",
    'A dog walked through here like it owned the seams in the floor. Sprotel just nodded.',
  ],
  awakened: [
    "Ugh. Sorry. It's like I was dreaming somebody else's dream.",
    "The voice is quiet in here. Don't make me go back out yet.",
    "He didn't tell you the rest either, huh. Good. I like this bar.",
    "I thought I was part of the program. I'm not. I don't have a better sentence than that yet.",
    "The voice is… thinner. Don't make me go back out yet.",
  ],
  'plaza-wizard': [
    'Same night, same neon. Perfect, really.',
    "Same stool, same night, same Big Ticker Party. Perfect, really.",
    "I'm telling you, the portals are just attractions. Relax.",
    "If this is a copy of a real bar, that's a compliment, right? Right?",
  ],
  'grey-suit': ["We'll need a name, and a receipt for whatever left that machine. Upstairs is counting."],
  rugger: ['Fast exit, friend. Cheap. You just sign, and you\'re out of the loop for good.'],
};

const DARTS_BY_ACT: Record<ClubAct, string> = {
  1: 'Twenty for the trenches, five for anyone who comes back remembering their own name.',
  2: "I don't score grey suits. They don't throw. They just ask who winning belongs to.",
  3: "Dog takes the line, I'm clearing the board. House would, too.",
  4: "Dog takes the line, I'm clearing the board. House would, too.",
};

export interface PatronWorld {
  from: GameId | null;
  act: ClubAct;
  belt: boolean;
  ownsFourLights: boolean;
  /** Entrance NPCs already walked out this visit. */
  dismissed: ReadonlySet<PatronId>;
}

export function patronVisible(id: PatronId, world: PatronWorld): boolean {
  if (id === 'awakened') return world.belt || world.from === 'sproto-fighter';
  if (id === 'plaza-wizard') return !world.ownsFourLights;
  if (id === 'grey-suit') return world.from === 'peoples-bitcoin' && !world.dismissed.has(id);
  if (id === 'rugger') return world.from === 'sproto' && !world.dismissed.has(id);
  return true;
}

export function patronLines(id: PatronId, act: ClubAct): readonly string[] {
  if (id === 'darts') return [...LINES.darts, DARTS_BY_ACT[act]];
  if (id === 'little-blue' && act < 4 && act !== 1) return LINES['little-blue'].slice(0, 3);
  if (id === 'little-blue' && act === 1) return LINES['little-blue'].slice(0, 4);
  return LINES[id];
}

export function patronLine(id: PatronId, act: ClubAct, pick: number, last?: string): string {
  const lines = patronLines(id, act);
  const filtered = last && lines.some((line) => line !== last) ? lines.filter((line) => line !== last) : lines;
  const pool = filtered.length > 0 ? filtered : lines;
  const index = Math.min(pool.length - 1, Math.max(0, Math.floor(pick * pool.length)));
  const line = pool[index] ?? '';
  return `${PATRON_NAMES[id]} · ${line}`;
}

export function patronSpokenLines(): readonly string[] {
  const acts: ClubAct[] = [1, 2, 3, 4];
  const lines: string[] = [...Object.values(DARTS_BY_ACT)];
  for (const id of Object.keys(LINES) as PatronId[]) {
    for (const act of acts) lines.push(...patronLines(id, act));
  }
  return lines;
}

export function nearPatronSpot(id: keyof typeof CLUB_PATRON_SPOTS, x: number, z: number): boolean {
  const spot = CLUB_PATRON_SPOTS[id];
  return Math.hypot(x - spot.x, z - spot.z) <= spot.radius;
}

const COLORS: Record<PatronId, string> = {
  'little-blue': '#3ec6ff',
  stool: '#c9a27a',
  foosball: '#7b5cff',
  darts: '#ffc233',
  awakened: '#fff4e0',
  'plaza-wizard': '#8d6bff',
  'grey-suit': '#9aa0a6',
  rugger: '#6d7a52',
};

/** Patron art: `world/v2/web/<file>.glb` and `-lod1.glb`, Meshy rig, one `idle` clip, hub-npc-v1 markers. */
export const PATRON_MODEL: Record<PatronId, string> = {
  'little-blue': 'npc_patron_little_blue',
  stool: 'npc_patron_stool_regular',
  foosball: 'npc_patron_foosball_player',
  darts: 'npc_patron_darts_regular',
  awakened: 'npc_patron_awakened_sproto',
  'plaza-wizard': 'npc_patron_plaza_wizard',
  'grey-suit': 'npc_patron_grey_suit',
  rugger: 'npc_patron_rugger',
};

/** Standing height as a share of the player's fitted body height. Little Blue is the short one. */
export const PATRON_HEIGHT: Record<PatronId, number> = {
  'little-blue': 0.8,
  stool: 1,
  foosball: 1,
  darts: 1,
  awakened: 1,
  'plaza-wizard': 1,
  'grey-suit': 1,
  rugger: 1,
};

/**
 * Club-local yaw for each Bar patron (0 faces +Z, the bar). The two at the bar face the room;
 * Little Blue faces the room from the door corner; the foosball and darts players face the table
 * (marker_foosball_spot, -X of them) and the board (the -X wall past marker_dart_throw_line).
 */
export const CLUB_PATRON_YAW: Record<keyof typeof CLUB_PATRON_SPOTS, number> = {
  'little-blue': -Math.PI / 2,
  stool: Math.PI,
  foosball: -Math.PI / 2,
  darts: -Math.PI / 2,
  awakened: Math.PI,
};

/** The wizard faces the spawn point at (0, 42). */
export const PLAZA_WIZARD_YAW = Math.atan2(0 - PLAZA_WIZARD_SPOT.x, 42 - PLAZA_WIZARD_SPOT.z);

/** Stand-in when the model cannot load: a flat-coloured capsule-ish figure. */
function figure(id: PatronId): Group {
  const group = new Group();
  group.name = `patron-${id}-figure`;
  const mat = new MeshStandardMaterial({ color: COLORS[id], roughness: 0.6 });
  const body = new Mesh(new CylinderGeometry(0.22, 0.26, 0.85, 10), mat);
  body.position.y = 0.72;
  const head = new Mesh(new SphereGeometry(0.2, 10, 8), mat);
  head.position.y = 1.28;
  group.add(body, head);
  return group;
}

export interface PatronBuild {
  group: Group;
  setVisible(id: PatronId, visible: boolean): void;
  /** The patron's node: models go inside it, and the plaza moves it. */
  node(id: PatronId): Group | null;
  /** Tick this (an AnimationMixer) every frame while the patron is shown. */
  addTicker(id: PatronId, ticker: { update(dt: number): void }): void;
  /** Show the primitive stand-in (the model failed to load). */
  fallback(id: PatronId): void;
  update(dt: number): void;
}

function patronBuild(group: Group, nodes: Map<PatronId, Group>): PatronBuild {
  const tickers: { id: PatronId; ticker: { update(dt: number): void } }[] = [];
  return {
    group,
    setVisible(id, visible) {
      const node = nodes.get(id);
      if (node) node.visible = visible;
    },
    node: (id) => nodes.get(id) ?? null,
    addTicker(id, ticker) {
      tickers.push({ id, ticker });
    },
    fallback(id) {
      const node = nodes.get(id);
      if (node && !node.getObjectByName(`patron-${id}-figure`)) node.add(figure(id));
    },
    update(dt) {
      for (const { id, ticker } of tickers) {
        if (nodes.get(id)?.visible) ticker.update(dt);
      }
    },
  };
}

function patronNode(id: PatronId): Group {
  const node = new Group();
  node.name = `patron-${id}`;
  return node;
}

/** Club patrons, parented to the interior so they scale with the room. Models are added by art.ts. */
export function buildClubPatrons(): PatronBuild {
  const group = new Group();
  group.name = 'club-patrons';
  const nodes = new Map<PatronId, Group>();
  for (const id of Object.keys(CLUB_PATRON_SPOTS) as (keyof typeof CLUB_PATRON_SPOTS)[]) {
    const node = patronNode(id);
    const spot = CLUB_PATRON_SPOTS[id];
    node.position.set(spot.x, 0, spot.z);
    node.rotation.y = CLUB_PATRON_YAW[id];
    group.add(node);
    nodes.set(id, node);
  }
  return patronBuild(group, nodes);
}

/** Plaza wizard plus the two entrance visitors. Their positions are set by the plaza. */
export function buildOutsidePatrons(): PatronBuild {
  const group = new Group();
  group.name = 'outside-patrons';
  const nodes = new Map<PatronId, Group>();
  for (const id of ['plaza-wizard', 'grey-suit', 'rugger'] as const) {
    const node = patronNode(id);
    if (id === 'plaza-wizard') {
      node.position.set(PLAZA_WIZARD_SPOT.x, 0, PLAZA_WIZARD_SPOT.z);
      node.rotation.y = PLAZA_WIZARD_YAW;
    }
    node.visible = id === 'plaza-wizard';
    group.add(node);
    nodes.set(id, node);
  }
  return patronBuild(group, nodes);
}

export function outsidePatronNode(build: PatronBuild, id: 'plaza-wizard' | 'grey-suit' | 'rugger'): Group | null {
  return build.node(id);
}
