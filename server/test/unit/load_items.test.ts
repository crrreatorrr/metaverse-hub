// The items a solo bot wins (scripts/load/items.ts): the hub's own rules must give exactly these, and an
// inventory that lacks one or has it twice must be named.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Bag, Goals, ITEM_GOALS } from '../../../scripts/load/items';

interface Rule { item: string; game: string; event: string; match: Record<string, unknown>; trust: string }
const { items, fromRelic, rules } = JSON.parse(readFileSync(new URL('../../data/items.json', import.meta.url), 'utf8')) as {
  items: { id: string; mature?: boolean; status?: string }[]; fromRelic: unknown; rules: Rule[];
};
for (const { game, eventId, data, item } of ITEM_GOALS) {
  const fits = rules.filter((rule) => rule.game === game && rule.event === eventId && Object.entries(rule.match).every(([key, value]) => data[key] === value));
  assert.deepEqual(fits.map((rule) => [rule.item, rule.trust]), [[item, 'reported']], eventId);
  assert.ok(!JSON.stringify(fromRelic).includes(`"${item}"`), `${item} comes with a Relic`);
  const def = items.find(({ id }) => id === item);
  // The hub shows a bot no 18+ item, so one would look as if it were missing.
  assert.ok(def && !def.mature && !def.status, item);
}
// The hub takes 12 reported items a day from one player. The story bosses bring some too.
const bosses = rules.filter((rule) => rule.event === 'sproto.boss_defeated');
assert.ok(ITEM_GOALS.length + bosses.length <= 12, `${ITEM_GOALS.length} and ${bosses.length}`);

// Each game's goals in turn, and then again from the first.
const goals = new Goals();
assert.deepEqual([1, 2, 3, 4].map(() => goals.next('nobu')!.item), ['pet_kennel_pup', 'pet_mecha_sproto', 'pet_conehead_sproto', 'pet_kennel_pup']);
assert.equal(goals.next('sproto')!.item, 'duel_warlock_robe');
assert.equal(goals.next('peoples-bitcoin'), null);

const bag = new Bag();
assert.deepEqual(bag.check([{ id: 'pet_starter', qty: 1 }]), []);
assert.equal(bag.add('robe'), true);
assert.equal(bag.add('robe'), false, 'won again');
assert.deepEqual(bag.check([{ id: 'robe', qty: 1 }]), []);
// Missing: named once, not with every read.
assert.deepEqual(bag.check([]), ['robe is missing after a win']);
assert.deepEqual(bag.check([]), []);
// Twice, as two rows or as one row of two.
assert.deepEqual(bag.check([{ id: 'robe', qty: 1 }, { id: 'robe', qty: 1 }]), ['robe is there 2 times']);
assert.deepEqual(new Bag().check([{ id: 'hat', qty: 3 }, { id: 'robe' }]), ['hat is there 3 times']);

// Only what it has, and only what fits a slot of the plaza. A pet is put on in another way.
const defs = [{ id: 'robe', uses: { hub: { slot: 'outfit' } } }, { id: 'dog', uses: { hub: { slot: 'pet' } } }, { id: 'sword', uses: { sproto: { slot: 'weapon' } } }, { id: 'hat', uses: { hub: { slot: 'head' } } }];
assert.deepEqual(bag.toWear([{ id: 'robe' }, { id: 'dog' }, { id: 'sword' }], defs), { slot: 'outfit', itemId: 'robe' });
assert.equal(bag.toWear([{ id: 'dog' }, { id: 'sword' }], defs), null);
console.log('load items ok');
