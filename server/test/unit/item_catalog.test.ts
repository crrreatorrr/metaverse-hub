// The item catalog, server/data/items.json (docs/contracts/items-rewards.md section 2). Runs the generator's check, breaks each of
// its rules once, and compares the frozen rows of migration 0092 with the file.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
// @ts-expect-error -- plain .mjs script without types
import { MATURE, SLOTS, problems, render } from '../../../scripts/build-items.mjs';
import { loadModule, plain } from './harness';

interface Item { id: string; name: string; type: string; sourceGame: string | null; starter?: boolean; mature?: boolean; howTo?: string; status?: string; maxQty?: number; accountBound?: boolean; art?: Record<string, string>; uses?: Record<string, { slot: string; kind: string; text: string }> }
interface Rule { item: string; game: string; event: string; match: Record<string, unknown>; trust: string; requires?: string[]; dayLimit?: number; held?: boolean }
interface Data { items: Item[]; fromRelic: Record<string, string[]>; rules: Rule[] }

const root = fileURLToPath(new URL('../../../', import.meta.url));
const read = (path: string): string => readFileSync(`${root}${path}`, 'utf8');
const data = JSON.parse(read('server/data/items.json')) as Data;

// The generated files are up to date, and the file breaks no rule. This is `npm run items:check`.
execFileSync(process.execPath, [`${root}scripts/build-items.mjs`, '--check'], { stdio: ['ignore', 'ignore', 'inherit'] });
assert.ok(Object.keys(render()).length > 0);

// ---------------------------------------------------------------- each rule of section 2.2, broken once
const { games } = JSON.parse(read('registry/games.json')) as { games: { id: string; status: string; trust?: string }[] };
const env = { games, onSale: new Set(['pet_pepe_bull']), sold: new Set(['pet_pepe_bull', 'pet_hopium_sproto', 'pet_coom_sproto']), hasArt: (path: string) => existsSync(`${root}apps/hub/public${path}`) };
assert.deepEqual(problems(data, env), []);

function broken(change: (copy: Data) => void): string[] {
  const copy = structuredClone(data);
  change(copy);
  return problems(copy, env) as string[];
}
const item = (copy: Data, id: string): Item => copy.items.find((one) => one.id === id)!;
const rule = (copy: Data, id: string): Rule => copy.rules.find((one) => one.item === id)!;
const cases: [what: string, change: (copy: Data) => void, says: RegExp][] = [
  ['an id twice', (c) => c.items.push(structuredClone(c.items[0]!)), /the id is there twice/],
  ['a bad id', (c) => { item(c, 'hpos_speed_trail').id = 'Speed-Trail'; }, /bad id/],
  ['a name that is too long', (c) => { item(c, 'hpos_speed_trail').name = 'x'.repeat(41); }, /1 to 40 characters/],
  ['an unknown type', (c) => { item(c, 'hpos_speed_trail').type = 'weapon'; }, /unknown type/],
  ['a pet without the prefix', (c) => { item(c, 'hpos_speed_trail').type = 'pet'; }, /pet ids/],
  ['an unknown game', (c) => { item(c, 'hpos_speed_trail').sourceGame = 'chess'; }, /unknown game/],
  ['no how-to', (c) => { delete item(c, 'hpos_speed_trail').howTo; }, /howTo empty/],
  ['a use for no game', (c) => { item(c, 'hpos_speed_trail').uses!.chess = { slot: 'trail', kind: 'look', text: 'x' }; }, /which is no game/],
  ['a use for a slot that is not there', (c) => { item(c, 'hpos_speed_trail').uses!.hub = { slot: 'hat', kind: 'look', text: 'x' }; }, /has no slot hat/],
  ['the plaza pet slot for something else', (c) => { item(c, 'hpos_speed_trail').uses!.hub = { slot: 'pet', kind: 'look', text: 'x' }; }, /has no slot pet/],
  ['an 18+ item without the mark', (c) => { delete item(c, 'pb_gavel').mature; }, /mature must be true/],
  ['the 18+ mark on another item', (c) => { item(c, 'hpos_speed_trail').mature = true; }, /mature must be false/],
  ['art with no file', (c) => { item(c, 'hpos_speed_trail').art = { icon: '/world/v2/none.png' }; }, /no file for/],
  ['more trust than the game has', (c) => { rule(c, 'hpos_speed_trail').trust = 'verified'; }, /verified is more than hpos10i has/],
  ['a reported rule for a title', (c) => { rule(c, 'hpos_speed_trail').item = 'fighter_duelist_title'; }, /reported rule cannot give a title/],
  ['a reported rule for a tradable item', (c) => { item(c, 'hpos_speed_trail').accountBound = false; }, /cannot give a tradable item/],
  ['a rule for a Relic', (c) => { rule(c, 'hpos_speed_trail').item = 'cones_tip'; }, /a Relic has its own rules/],
  ['a rule for a starter', (c) => { rule(c, 'hpos_speed_trail').item = 'pet_condor'; }, /everyone has this item/],
  ['a rule for an item that comes with a Relic', (c) => { rule(c, 'hpos_speed_trail').item = 'pet_nobu'; }, /comes with a Relic/],
  ['a rule for an item that is sold', (c) => { rule(c, 'hpos_speed_trail').item = 'pet_pepe_bull'; }, /this item is sold/],
  ['an item that comes only with a retired Relic', (c) => { item(c, 'pet_soldier').status = 'live'; }, /pet_soldier: it comes only with a retired Relic/],
  ['the same, when a second Relic retires', (c) => { for (const id of ['cones_tip', 'breakwater_coin']) item(c, id).status = 'retired'; }, /hpos_skin_nobu: it comes only with a retired Relic/],
  ['an empty match', (c) => { rule(c, 'hpos_speed_trail').match = {}; }, /empty match/],
  ['a stack without a day limit', (c) => { item(c, 'hpos_speed_trail').maxQty = 5; }, /needs a dayLimit/],
  ['an item on offer that nothing gives', (c) => { delete item(c, 'pet_baby_sproto').status; item(c, 'pet_baby_sproto').howTo = 'Make your first Ticket exchange.'; }, /pet_baby_sproto: nothing gives this item/],
  ['the same, when its only rule is held', (c) => { rule(c, 'pet_scrapjaw').held = true; }, /pet_scrapjaw: nothing gives this item/],
  ['the same, when its only rule needs an item that nobody can get', (c) => { delete item(c, 'hub_v_coin').status; item(c, 'hub_v_coin').howTo = 'x'; }, /hub_v_coin: nothing gives this item/],
  ['the same, for a pet of the store without a price', (c) => { delete item(c, 'pet_coom_sproto').status; item(c, 'pet_coom_sproto').howTo = 'x'; }, /pet_coom_sproto: nothing gives this item/],
  ['the same, when its only rule goes', (c) => { c.rules = c.rules.filter((one) => one.item !== 'pet_scrapjaw'); }, /pet_scrapjaw: nothing gives this item/],
  ['a rule for a game that is not live', (c) => { rule(c, 'hpos_speed_trail').game = 'sproto-shooter'; }, /not a live game/],
];
for (const [what, change, says] of cases) assert.ok(broken(change).some((line) => says.test(line)), `${what}: ${JSON.stringify(broken(change))}`);

// ---------------------------------------------------------------- what players read
// No name and no how-to text has a real person in it. The ids and what a game reports are not shown.
const PEOPLE = ['tinubu', 'obama', 'trump', 'biden', 'musk', 'elon', 'putin', 'buhari', 'satoshi', 'saylor', 'bukele', 'vitalik', 'gensler', 'kanye', 'dave'];
for (const one of data.items) {
  const shown = [one.name, one.howTo ?? '', ...Object.values(one.uses ?? {}).map((use) => use.text)].join(' ').toLowerCase();
  for (const name of PEOPLE) assert.equal(new RegExp(`\\b${name}`).test(shown), false, `${one.id} shows "${name}": ${shown}`);
}

// ---------------------------------------------------------------- 18+
assert.deepEqual([...MATURE].sort(), data.items.filter((one) => one.mature).map((one) => one.id).sort());
for (const one of data.items) assert.equal(one.sourceGame === 'peoples-bitcoin' && !Object.values(data.fromRelic).flat().includes(one.id), one.mature === true, `${one.id}: 18+ exactly when it is earned in the 18+ game`);
// The People's Bitcoin's rules from before stay as they are: what its browser and its world report is `reported`.
assert.deepEqual(data.rules.filter((one) => one.game === 'peoples-bitcoin').map((one) => [one.item, one.trust]).sort(),
  [['hub_v_coin', 'reported'], ['pb_gavel', 'verified'], ['pet_moon_sproto', 'reported'], ['pet_sproto_pup', 'reported']]);
// Shared items are looks. The one perk is for NOBU's solo raft, and the SDK's usableHere drops it in anything that counts.
assert.deepEqual(data.items.flatMap((one) => Object.entries(one.uses ?? {}).filter(([, use]) => use.kind !== 'look').map(([target, use]) => `${one.id} ${target} ${use.slot} ${use.kind}`)), ['marina_anchor nobu raft perk']);

// ---------------------------------------------------------------- the module has what the file says, and so does 0092
{
  const mod = loadModule();
  const Catalog = plain(mod.global.ItemCatalog) as { VERSION: string; SLOTS: unknown; ITEMS: Item[]; STARTERS: string[]; PAIRS: { item: string; relic: string }[]; RULES: { itemId: string }[] };
  assert.deepEqual(Catalog.ITEMS.map((one) => one.id).sort(), data.items.map((one) => one.id).sort());
  assert.deepEqual(Catalog.SLOTS, SLOTS);
  assert.equal(Catalog.RULES.length, data.rules.length);
  const { statements } = (plain((mod.global.HubSchema as { all(): unknown }).all()) as { id: string; statements: string[] }[]).find((row) => row.id === '0092_hub_inventory')!;
  const rows = (table: string): string[][] => statements.find((sql) => sql.startsWith(`INSERT INTO game.${table} `))!.split('\n').filter((line) => /^ {2}\('/.test(line)).map((line) => [...line.matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1]!));
  const seeded = rows('item_def').map((row) => row[0]!);
  const pairs = rows('item_from_relic').map(([one, relic]) => `${relic} ${one}`);
  assert.equal(seeded.length, 42);
  assert.deepEqual(pairs.sort(), Catalog.PAIRS.map((one) => `${one.relic} ${one.item}`).sort(), 'the pairs of the migration are those of the file');
  // Without the boot step the starters, what comes with a Relic and the items of the first nine rules must be there.
  const needed = [...Catalog.STARTERS, ...Catalog.PAIRS.map((one) => one.item), 'hub_v_coin', 'hub_life_medal', 'pet_honk_sproto', 'pet_spiral_sproto', 'pet_mecha_sproto', 'pet_conehead_sproto', 'pet_presidential_sproto', 'pet_moon_sproto', 'pet_sproto_pup'];
  assert.deepEqual([...seeded].sort(), [...new Set(needed)].sort());
}
console.log(`item catalog ok (${data.items.length} items, ${data.rules.length} rules, ${cases.length} broken copies refused)`);
