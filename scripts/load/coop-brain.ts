// How a Coop Battle bot plays. It has to win boss fights, or the server never pays and the load test
// says nothing about coop rewards. It sees what the real client draws: the server's pictures.
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

/** The parts of a picture (Sim.snapshot in the vendored coop sim) the bot looks at. */
export interface CoopPicture {
  /** `clear` from the moment a boss has fallen until the next stage starts. */
  mode: string;
  /** The stage's number, from 0. */
  si: number;
  camX: number;
  players: { s: number; x: number; y: number; fc: number; hp: number; st: string; c: string }[];
  enemies: { x: number; y: number; d: number; st: string }[];
  boss: { x: number; y: number; hp: number; st: string; w: number } | null;
  items: { k: string; x: number; y: number }[];
}

export interface CoopEnvelope { kind: string; tick: number; loop: number; state: CoopPicture }

interface CoopWire {
  SNAPSHOT_KIND: string;
  applySnapshotDelta(base: CoopEnvelope, delta: unknown): { ok: true; envelope: CoopEnvelope } | { ok: false };
  contentManifest(manifest: unknown): { stages: { canonicalBossId: string }[] };
}

let wire: CoopWire | null = null;
let bosses: string[] = [];
/** The vendored protocol's own delta code, read once. The file is only read, never changed. */
function coopWire(): CoopWire {
  if (!wire) {
    const context: { CoopProtocol?: CoopWire; MANIFEST?: unknown } = {};
    runInNewContext(readFileSync(new URL('../../server/modules/vendor/coop-sim.js', import.meta.url), 'utf8'), context);
    wire = context.CoopProtocol!;
    bosses = wire.contentManifest(context.MANIFEST).stages.map((stage) => stage.canonicalBossId);
  }
  return wire;
}

/** The boss of a stage, by the name the server's receipts use. */
export function coopBoss(stage: number): string {
  coopWire();
  return bosses[stage] ?? `of stage ${stage + 1}`;
}

/** The stage whose boss has just fallen, or null. */
export function coopFallen(picture: CoopPicture): number | null {
  return picture.mode === 'clear' || picture.mode === 'victory' ? picture.si : null;
}

/** Keeps the latest picture from full ones and differences, as the real client does. */
export class CoopView {
  private last: CoopEnvelope | null = null;

  /** Null until the first full picture, and after a difference that did not fit, until the next full one. */
  see(message: CoopEnvelope): CoopPicture | null {
    if (message.kind === coopWire().SNAPSHOT_KIND) this.last = message;
    else {
      const made = this.last ? coopWire().applySnapshotDelta(this.last, message) : null;
      this.last = made?.ok ? made.envelope : null;
    }
    return this.last?.state ?? null;
  }
}

export const KEY = { LEFT: 1, RIGHT: 2, UP: 4, DOWN: 8, ATTACK: 16, JUMP: 32 } as const;

/**
 * The buttons for one step, as the wire's bit mask. `beat` counts the bot's messages, 20 a second.
 * Walks to the nearest enemy, keeps an arm's length and punches; helps a fallen teammate; else walks right.
 */
export function coopKeys(picture: CoopPicture, slot: number, beat: number): number {
  const me = picture.players.find((p) => p.s === slot);
  if (!me || me.st === 'dead' || me.st === 'down') return 0;
  const go = (x: number, y: number, near: number): number =>
    (x - me.x > near ? KEY.RIGHT : me.x - x > near ? KEY.LEFT : 0) | (y - me.y > 3 ? KEY.DOWN : me.y - y > 3 ? KEY.UP : 0);

  const fallen = picture.players.find((p) => p !== me && p.st === 'down' && Math.abs(p.x - me.x) < 260);
  if (fallen && slot !== fallen.s) return go(fallen.x, fallen.y, 8);

  const snack = me.hp < 50 ? picture.items.find((i) => i.k === 'snack' && Math.abs(i.x - me.x) < 160 && i.x > picture.camX + 16) : undefined;
  if (snack) return go(snack.x, snack.y, 6);

  const far = (o: { x: number; y: number }): number => Math.abs(o.x - me.x) + Math.abs(o.y - me.y) * 2;
  const enemy = picture.enemies.filter((e) => !e.d && e.st !== 'lying').sort((a, b) => far(a) - far(b))[0];
  const boss = picture.boss && picture.boss.hp > 0 && picture.boss.st !== 'enter' && picture.boss.st !== 'dead' ? picture.boss : null;
  if (boss && (!enemy || slot % 2 === 0 || far(boss) < far(enemy))) {
    // Out of the lane while it charges or fires.
    if ((boss.st === 'charge' || boss.st === 'fire') && Math.abs(boss.y - me.y) < 26) return me.y > boss.y || boss.y < 28 ? KEY.DOWN : KEY.UP;
    return strike(boss, boss.w * 0.42 + 14, 14);
  }
  if (enemy) return strike(enemy, 26, 8);
  return go(picture.camX + 420, 12 + slot * 19, 12);

  function strike(foe: { x: number; y: number }, reach: number, depth: number): number {
    const side = me!.x < foe.x ? -1 : 1;
    const dx = Math.abs(foe.x - me!.x);
    if (dx > reach + 8 || Math.abs(foe.y - me!.y) > depth) return go(foe.x + side * reach, foe.y, 5);
    const turn = me!.fc === -side ? 0 : side < 0 ? KEY.RIGHT : KEY.LEFT;
    return turn | (beat % 6 < 3 ? KEY.ATTACK : 0);
  }
}
