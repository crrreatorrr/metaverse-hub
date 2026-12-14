import { BoxGeometry, Group, Mesh, MeshStandardMaterial, Object3D, SphereGeometry } from 'three';
import { HATCHERY_KEYS } from '../../v2/sprotel-lines';

/**
 * Examine copy for the three saga doors. Locked lines are the gate-hint banks.
 * A line never names an item, never counts missing keys, and never renders `missing[]`.
 * Closer is a vague yes for the Hatchery only. Unlock copy plays when the gate says open,
 * or, before a profile arrives, when the owned set already satisfies the gate.
 */

export type SagaDoorId = 'hub_arcade_vcoin_game' | 'hub_quantum_door' | 'hub_hatchery';

export const LOCKED_HINTS: Record<SagaDoorId, readonly string[]> = {
  hub_arcade_vcoin_game: [
    "The screen's dark. The coin slot isn't the usual shape.",
    'INSERT V. ...Whatever that means.',
    "It hums like it's waiting for someone in particular.",
    'Regular coins just bounce back out.',
    'Someone scratched a tiny letter next to the slot. Just one.',
  ],
  hub_quantum_door: [
    'No handle. No keyhole. Just a slot shaped like a heartbeat.',
    "Something hums on the other side. It wants what you don't have yet.",
    "It's listening for a song. You're not humming it.",
    'Whatever opens this was broken up and scattered a long way from here.',
    'Put your ear to it. Somewhere, very far off, a dog barks.',
  ],
  hub_hatchery: [
    "Something about this door wants proof you've been everywhere.",
    "Warm, like an egg nobody's ready to hatch yet.",
    "You've stood in this place before. In a ring, in a cabinet, in a coin queue. Never like this.",
    'Scratches on the shell-shaped door. Souvenirs from every world, it seems to say. Bring them home.',
    "Not yet. Eggs don't hatch because you knock.",
    "It doesn't want money. It wants the things you only get by finishing.",
  ],
};

export const CLOSER_HINTS: readonly string[] = [
  'The shell feels thinner than last time.',
  'Something inside shifts, like it heard you coming.',
];

export const UNLOCK_LINES: Record<SagaDoorId, string> = {
  hub_arcade_vcoin_game: 'The slot takes it without a sound. The screen blinks awake: PRESS START.',
  hub_quantum_door: 'The cell starts to sing. The door listens.',
  hub_hatchery:
    'The shell cracks down the middle. Behind it, not a room: a whole new horizon, still wet with light. Something bigger has been waiting to hatch.',
};

export const DOOR_SPEAKER: Record<SagaDoorId, string> = {
  hub_arcade_vcoin_game: 'Machine',
  hub_quantum_door: 'Door',
  hub_hatchery: 'Shell',
};

/**
 * Club-local stand points (unscaled metres, same space as the cabinet walk-up).
 * The coin slot sits just outside the cabinet's play circle, on its left side.
 * The heartbeat door is on the back wall, clear of the scenery EXIT.
 * The shell is on the open floor beside the bar, not in a stool.
 */
export const SAGA_SPOTS: Record<SagaDoorId, { x: number; z: number; radius: number }> = {
  hub_arcade_vcoin_game: { x: -7.35, z: 12.33, radius: 0.7 },
  hub_quantum_door: { x: -9.9, z: 12.15, radius: 1.15 },
  hub_hatchery: { x: -8.8, z: 6.8, radius: 1.2 },
};

export interface DoorGateView {
  unlocked: boolean;
  lockedHintPool: string | null;
}

export interface DoorExamine {
  line: string;
  kind: 'locked' | 'closer' | 'unlock';
  open: boolean;
}

export function hintLines(pool: string | null | undefined): string[] {
  if (!pool) return [];
  return pool.split('\n').map((line) => line.trim()).filter((line) => line.length > 0);
}

function pick(lines: readonly string[], value: number, last?: string): string {
  if (lines.length === 0) return '';
  const filtered = last && lines.some((line) => line !== last) ? lines.filter((line) => line !== last) : lines;
  const pool = filtered.length > 0 ? filtered : lines;
  const index = Math.min(pool.length - 1, Math.max(0, Math.floor(value * pool.length)));
  return pool[index] ?? '';
}

function locallyOpen(id: SagaDoorId, owned: ReadonlySet<string>): boolean {
  if (id === 'hub_arcade_vcoin_game') return owned.has('hub_v_coin');
  if (id === 'hub_quantum_door') return owned.has('quantum_cell');
  return HATCHERY_KEYS.every((key) => owned.has(key));
}

export function examineDoor(
  id: SagaDoorId,
  opts: { owned: ReadonlySet<string>; gate?: DoorGateView | null; pick: number; last?: string },
): DoorExamine {
  const open = opts.gate ? opts.gate.unlocked : locallyOpen(id, opts.owned);
  if (open) return { line: UNLOCK_LINES[id], kind: 'unlock', open: true };
  if (id === 'hub_hatchery') {
    const held = HATCHERY_KEYS.filter((key) => opts.owned.has(key)).length;
    if (held > 0) return { line: pick(CLOSER_HINTS, opts.pick, opts.last), kind: 'closer', open: false };
  }
  const serverLines = hintLines(opts.gate?.lockedHintPool);
  const locked = serverLines.length > 0 ? serverLines : LOCKED_HINTS[id];
  return { line: pick(locked, opts.pick, opts.last), kind: 'locked', open: false };
}

export function nearSagaSpot(id: SagaDoorId, x: number, z: number): boolean {
  const spot = SAGA_SPOTS[id];
  return Math.hypot(x - spot.x, z - spot.z) <= spot.radius;
}

export interface SagaDoorBuild {
  group: Group;
  setOpen(id: SagaDoorId, open: boolean): void;
  /** The primitive stand-in for a door, for art to replace (art.ts hides it and fits the model to it). */
  primitive(id: SagaDoorId): Mesh | null;
  /** Have setOpen drive this material's emissive intensity too: `closed` while locked, `open` once open. */
  addGlow(id: SagaDoorId, material: MeshStandardMaterial, closed: number, open: number): void;
}

/** Primitive stand-ins, replaced by GLB art in art.ts. The anchors stay on these spots. */
export function buildSagaDoors(): SagaDoorBuild {
  const group = new Group();
  group.name = 'saga-doors';
  const materials = new Map<SagaDoorId, MeshStandardMaterial>();
  const meshes = new Map<SagaDoorId, Mesh>();
  const glows: { id: SagaDoorId; material: MeshStandardMaterial; closed: number; open: number }[] = [];
  const opened = new Set<SagaDoorId>();

  const slotMat = new MeshStandardMaterial({ color: '#1a1024', emissive: '#3a2458', emissiveIntensity: 0.25, metalness: 0.4, roughness: 0.45 });
  const slot = new Mesh(new BoxGeometry(0.28, 0.42, 0.08), slotMat);
  slot.name = 'vcoin-slot';
  const coin = SAGA_SPOTS.hub_arcade_vcoin_game;
  slot.position.set(coin.x, 1.15, coin.z + 0.35);
  group.add(slot);
  materials.set('hub_arcade_vcoin_game', slotMat);
  meshes.set('hub_arcade_vcoin_game', slot);

  const doorMat = new MeshStandardMaterial({ color: '#241820', emissive: '#6a2040', emissiveIntensity: 0.35, metalness: 0.2, roughness: 0.6 });
  const frame = new Mesh(new BoxGeometry(1.15, 2.15, 0.12), doorMat);
  frame.name = 'quantum-door';
  const heart = SAGA_SPOTS.hub_quantum_door;
  frame.position.set(heart.x, 1.08, heart.z + 0.45);
  group.add(frame);
  materials.set('hub_quantum_door', doorMat);
  meshes.set('hub_quantum_door', frame);

  const shellMat = new MeshStandardMaterial({ color: '#d8c4a0', emissive: '#c47a3a', emissiveIntensity: 0.2, roughness: 0.72 });
  const shell = new Mesh(new SphereGeometry(0.72, 18, 14), shellMat);
  shell.name = 'hatchery-shell';
  shell.scale.set(1, 1.25, 0.82);
  const nest = SAGA_SPOTS.hub_hatchery;
  shell.position.set(nest.x, 0.85, nest.z);
  group.add(shell);
  materials.set('hub_hatchery', shellMat);
  meshes.set('hub_hatchery', shell);

  // Anchors sit on the stand points so a later art pass can reparent the prompt.
  for (const id of Object.keys(SAGA_SPOTS) as SagaDoorId[]) {
    const anchor = new Object3D();
    anchor.name = `saga-anchor-${id}`;
    const spot = SAGA_SPOTS[id];
    anchor.position.set(spot.x, 0, spot.z);
    group.add(anchor);
  }

  return {
    group,
    setOpen(id, open) {
      if (open) opened.add(id);
      else opened.delete(id);
      const material = materials.get(id);
      if (material) material.emissiveIntensity = open ? 1.4 : id === 'hub_hatchery' ? 0.2 : 0.3;
      for (const glow of glows) {
        if (glow.id === id) glow.material.emissiveIntensity = open ? glow.open : glow.closed;
      }
    },
    primitive: (id) => meshes.get(id) ?? null,
    addGlow(id, material, closed, open) {
      glows.push({ id, material, closed, open });
      material.emissiveIntensity = opened.has(id) ? open : closed;
    },
  };
}
