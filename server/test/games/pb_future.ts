// A People's Bitcoin character as a newer build of the game would have saved it: with items, a
// quest and a skill that the vendored sim does not know. Shared by pb_unknown_progress.test.ts
// (the fake Nakama) and dup/pb_worlds.ts (a real one).
import assert from 'node:assert/strict';

interface Slot { itemId: string; qty: number }
interface Quest { done: string[]; complete: boolean; choices: string[] }
export interface PbSave {
  player: {
    inventory: (Slot | null)[];
    bank: Slot[];
    equipment: Record<string, Slot | null>;
    unknownItems?: (Slot & { from: string; slot?: number | string })[];
    quests: Record<string, Quest>;
    skills: Record<string, number>;
  };
}

/** In every made-up id, so a message that carries one is easy to find. */
export const FUTURE = 'from_the_future';
/** What the player is told once, on entering, while something waits. */
export const KEPT_NOTICE = /They are kept safe/;

const PACKED = { itemId: `item_${FUTURE}`, qty: 3 };
const WORN = { itemId: `gun_${FUTURE}`, qty: 1 };
const BANKED = { itemId: `ore_${FUTURE}`, qty: 40 };
const QUEST_ID = `quest_${FUTURE}`;
const QUEST: Quest = { done: ['one', 'two'], complete: true, choices: ['left_door'] };
const SKILL_ID = `skill_${FUTURE}`;
const PACK_SLOT = 9;

/** Puts the unknown things into a save where the game itself keeps them. */
export function addFuture(save: PbSave): PbSave {
  const p = save.player;
  assert.equal(p.inventory[PACK_SLOT] ?? null, null, 'the pack slot is free');
  p.inventory[PACK_SLOT] = { ...PACKED };
  p.equipment.weapon = { ...WORN };
  p.bank.push({ ...BANKED });
  p.quests[QUEST_ID] = structuredClone(QUEST);
  p.skills[SKILL_ID] = 54_321;
  return save;
}

/** They are all in the save, once each, wherever the sim keeps them now. */
export function assertFutureKept(save: PbSave, when: string): void {
  const p = save.player;
  const all = [...p.inventory, ...p.bank, ...Object.values(p.equipment), ...(p.unknownItems ?? [])];
  const found = all.filter((s): s is Slot => !!s && s.itemId.includes(FUTURE));
  assert.deepEqual(
    Object.fromEntries(found.map((s) => [s.itemId, s.qty])),
    Object.fromEntries([PACKED, WORN, BANKED].map((s) => [s.itemId, s.qty])),
    `items ${when}`,
  );
  assert.equal(found.length, 3, `each item once ${when}`);
  assert.deepEqual(p.quests[QUEST_ID], QUEST, `quest ${when}`);
  assert.equal(p.skills[SKILL_ID], 54_321, `skill XP ${when}`);
}
