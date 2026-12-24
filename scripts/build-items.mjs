#!/usr/bin/env node
// Writes the item catalog's generated files from server/data/items.json
// (docs/contracts/items-rewards.md section 2.2).
//
//   npm run items         # rewrite the generated files
//   npm run items:check   # fail when one is out of date or the catalog breaks a rule
//
// `npm test` runs the check through server/test/unit/item_catalog.test.ts. New art, a corrected name
// or a new reward is an edit to items.json, this command and a hub release: no migration.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRegistry } from './registry.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const NOTE = 'Generated from server/data/items.json by `npm run items`. Do not edit.';
const SERVER_FILE = 'server/modules/src/item_catalog.gen.ts';
const MOCK_FILE = 'packages/hub-sdk/src/mock/items.gen.ts';

/** What can be worn where (section 6.2). A game without a row has no slots. The plaza pet is chosen with `loadout.set_hub`. */
export const SLOTS = {
  hub: ['title', 'trail', 'outfit', 'held'],
  hpos10i: ['feet', 'pet'],
  nobu: ['raft', 'trail'],
  sproto: ['staff_look', 'bolt'],
  'sproto-fighter': ['nameplate'],
  'sproto-arcade': ['vehicle', 'pet'],
  'sproto-coop-battle': ['weapon', 'outfit', 'pet'],
  'sproto-open-world': ['trail', 'outfit', 'pet'],
  'sproto-racer': ['trail', 'passenger', 'decal'],
};

/** Section 2.5: exactly the items earned in the 18+ game. */
export const MATURE = ['genesis_shard', 'pet_moon_sproto', 'pet_sproto_pup', 'pb_gavel', 'pb_space_goggles', 'hub_v_coin'];

const TYPES = ['relic', 'pet', 'wearable', 'trophy', 'title', 'effect'];
/** Items whose rule has the name of a real person in it. */
const NOT_IN_MOCK = ['pet_presidential_sproto'];
/** What a rule that a browser can trigger may give. */
const REPORTED_TYPES = ['pet', 'wearable', 'trophy', 'effect'];
const STATUS = ['live', 'unreleased', 'retired'];
const TRUST = { none: 0, reported: 1, verified: 2 };
const ITEM_KEYS = ['id', 'name', 'type', 'sourceGame', 'sort', 'starter', 'mature', 'status', 'howTo', 'art', 'uses', 'maxQty', 'accountBound'];
const RULE_KEYS = ['item', 'game', 'event', 'match', 'trust', 'requires', 'qty', 'dayLimit', 'held'];

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isCount = (value) => Number.isInteger(value) && value >= 1;

/** `sold`: items of the store. One is either sold or granted by a rule, never both (section 4.3). `onSale`: those with a price. */
function storeIds() {
  const pets = readFileSync(join(root, 'server/modules/src/pets.ts'), 'utf8');
  const store = [...pets.matchAll(/\{ id: "([a-z0-9_]+)",[^}]*\bstore: true\b/g)].map((m) => m[1]);
  const priced = JSON.parse(readFileSync(join(root, 'server/data/follower-pets.json'), 'utf8')).filter((pet) => pet.ticketsPrice > 0).map((pet) => pet.id);
  if (!store.length || !priced.length) throw new Error('items: no sold pet found in pets.ts or follower-pets.json');
  return { sold: new Set([...store, ...priced]), onSale: new Set(priced.filter((id) => store.includes(id))) };
}

/** Fills in the defaults: every field of a row, in one order. */
function fullItem(row) {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    sourceGame: row.sourceGame,
    howTo: row.howTo ?? '',
    art: row.art ?? {},
    uses: row.uses ?? {},
    maxQty: row.maxQty ?? 1,
    accountBound: row.accountBound ?? true,
    mature: row.mature ?? false,
    status: row.status ?? 'live',
    sort: row.sort,
    starter: row.starter ?? false,
  };
}

/** Every broken rule of the catalog, as readable lines. */
export function problems(data, { games, sold, onSale, hasArt }) {
  const out = [];
  const game = (id) => games.find((entry) => entry.id === id);
  if (!isObject(data) || !Array.isArray(data.items) || !isObject(data.fromRelic) || !Array.isArray(data.rules)) return ['items.json needs items, fromRelic and rules'];
  const items = data.items.map(fullItem);
  const byId = new Map();
  for (const [i, item] of items.entries()) {
    const at = `item ${item.id ?? i}`;
    const say = (text) => out.push(`${at}: ${text}`);
    for (const key of Object.keys(data.items[i])) if (!ITEM_KEYS.includes(key)) say(`unknown field ${key}`);
    if (typeof item.id !== 'string' || !/^[a-z][a-z0-9_]{1,47}$/.test(item.id)) say('bad id');
    if (byId.has(item.id)) say('the id is there twice');
    byId.set(item.id, item);
    if (typeof item.name !== 'string' || item.name.trim() !== item.name || [...item.name].length < 1 || [...item.name].length > 40) say('the name needs 1 to 40 characters');
    if (!TYPES.includes(item.type)) say(`unknown type ${item.type}`);
    if ((item.type === 'pet') !== String(item.id).startsWith('pet_')) say('pet ids, and only those, start with pet_');
    if (item.sourceGame !== null && !game(item.sourceGame)) say(`unknown game ${item.sourceGame}`);
    if (typeof item.howTo !== 'string') say('howTo is not a text');
    if (item.howTo === '' && item.status !== 'unreleased') say('only an unreleased item may leave howTo empty');
    if (!STATUS.includes(item.status)) say(`unknown status ${item.status}`);
    if (!Number.isInteger(item.sort)) say('sort is not a whole number');
    if (!isCount(item.maxQty) || item.maxQty > 9999) say('maxQty is not 1 to 9999');
    for (const key of ['accountBound', 'mature', 'starter']) if (typeof item[key] !== 'boolean') say(`${key} is not true or false`);
    if (item.mature !== MATURE.includes(item.id)) say(`mature must be ${MATURE.includes(item.id)}`);
    for (const [kind, path] of Object.entries(item.art)) {
      if (kind !== 'icon' && kind !== 'model') say(`unknown art ${kind}`);
      else if (typeof path !== 'string' || !/^\/[a-z0-9_./-]+$/i.test(path) || path.includes('..')) say(`bad art path ${path}`);
      else if (!hasArt(path)) say(`no file for ${path} under apps/hub/public`);
    }
    for (const [target, use] of Object.entries(item.uses)) {
      if (target !== 'hub' && !game(target)) { say(`a use for ${target}, which is no game`); continue; }
      const plazaPet = target === 'hub' && item.type === 'pet' && use?.slot === 'pet';
      if (!plazaPet && !(Object.hasOwn(SLOTS, target) && SLOTS[target].includes(use?.slot))) say(`${target} has no slot ${use?.slot}`);
      if (!['look', 'perk'].includes(use?.kind)) say(`${target}: unknown kind ${use?.kind}`);
      if (typeof use?.text !== 'string' || !use.text) say(`${target}: the use has no text`);
      for (const key of Object.keys(use ?? {})) if (!['slot', 'kind', 'text'].includes(key)) say(`${target}: unknown field ${key}`);
    }
  }
  for (const id of MATURE) if (!byId.has(id)) out.push(`item ${id}: missing, but it is on the mature list`);

  const derived = new Set();
  for (const [relic, ids] of Object.entries(data.fromRelic)) {
    if (byId.get(relic)?.type !== 'relic') out.push(`fromRelic ${relic}: not a Relic of the catalog`);
    if (new Set(ids).size !== ids.length) out.push(`fromRelic ${relic}: an item is there twice`);
    for (const id of ids) {
      derived.add(id);
      if (!byId.has(id)) out.push(`fromRelic ${relic}: unknown item ${id}`);
      else if (byId.get(id).type === 'relic' || byId.get(id).starter) out.push(`fromRelic ${relic}: ${id} is a Relic or a starter`);
    }
  }

  for (const id of derived) {
    const relics = Object.keys(data.fromRelic).filter((relic) => data.fromRelic[relic].includes(id));
    if (relics.every((relic) => byId.get(relic)?.status === 'retired') && byId.get(id)?.status !== 'retired') out.push(`item ${id}: it comes only with a retired Relic, so it must be retired too`);
  }

  const ruleIds = new Set();
  for (const rule of data.rules) {
    const say = (text) => out.push(`rule ${rule.item} (${rule.event}): ${text}`);
    for (const key of Object.keys(rule)) if (!RULE_KEYS.includes(key)) say(`unknown field ${key}`);
    const item = byId.get(rule.item);
    if (!item) { say('unknown item'); continue; }
    // The table's key is (game_id, event_type, item_id): a second row would overwrite the first.
    const id = `${rule.game}\n${rule.event}\n${rule.item}`;
    if (ruleIds.has(id)) say('the rule is there twice');
    ruleIds.add(id);
    const source = game(rule.game);
    if (!source || source.status !== 'live') { say(`${rule.game} is not a live game`); continue; }
    if (typeof rule.event !== 'string' || !/^[a-z0-9._]{1,80}$/.test(rule.event)) say('bad event');
    if (rule.trust !== 'reported' && rule.trust !== 'verified') say(`unknown trust ${rule.trust}`);
    else if (TRUST[rule.trust] > TRUST[source.trust ?? 'none']) say(`${rule.trust} is more than ${rule.game} has (${source.trust})`);
    if (!isObject(rule.match) || !Object.keys(rule.match).length) say('an empty match would fit every event');
    if (rule.qty !== undefined && !isCount(rule.qty)) say('qty is not a whole number above 0');
    if (rule.dayLimit !== undefined && !isCount(rule.dayLimit)) say('dayLimit is not a whole number above 0');
    if (item.maxQty > 1 && rule.dayLimit === undefined) say('an item that stacks needs a dayLimit');
    for (const need of rule.requires ?? []) if (!byId.has(need)) say(`requires the unknown item ${need}`);
    if (rule.trust === 'reported' && (!item.accountBound || !REPORTED_TYPES.includes(item.type))) say(`a reported rule cannot give a ${item.accountBound ? item.type : 'tradable item'}`);
    if (item.type === 'relic') say('a Relic has its own rules');
    if (item.starter) say('everyone has this item');
    if (derived.has(item.id)) say('this item comes with a Relic');
    if (sold.has(item.id)) say('this item is sold');
  }

  // "Still to earn" shows every live item with its howTo, so something has to give it. A held rule does not,
  // and neither does one that needs an item nobody can get.
  const live = new Set(items.filter((item) => item.status === 'live').map((item) => item.id));
  const given = new Set(data.rules.filter((rule) => !rule.held && (rule.requires ?? []).every((id) => live.has(id))).map((rule) => rule.item));
  for (const { id, type, starter, status } of items) {
    if (status === 'live' && type !== 'relic' && !starter && !onSale.has(id) && !derived.has(id) && !given.has(id)) out.push(`item ${id}: nothing gives this item, so it must be unreleased`);
  }
  return out;
}

const js = (value) => JSON.stringify(value);
/** One line per entry, so a changed row is one changed line. */
const lines = (values, indent) => values.map((value) => `${indent}${js(value)},`).join('\n');

/** The rows as `inventory.get` sends them: the hub's own items say `hub`, and `starter` stays on the server. */
const wire = ({ starter: _starter, ...item }) => ({ ...item, sourceGame: item.sourceGame ?? 'hub' });

const fullRule = (rule) => ({
  game: rule.game,
  event: rule.event,
  match: rule.match,
  itemId: rule.item,
  trust: rule.trust,
  requires: rule.requires ?? [],
  qty: rule.qty ?? 1,
  dayLimit: rule.dayLimit ?? null,
  held: rule.held ?? false,
});

/**
 * The places items can be used in, as players read them, in the order `earnedText` names them.
 * The 18+ game is left out: this goes to every account.
 */
const targetNames = (items, games) => Object.fromEntries([
  ['hub', 'the plaza'],
  ...games.filter((game) => game.status === 'live' && !game.mature && items.some((item) => item.uses[game.id])).map((game) => [game.id, game.name]),
]);

function serverFile(items, version, data, names) {
  const starters = items.filter((item) => item.starter).map((item) => item.id);
  const pairs = Object.entries(data.fromRelic).flatMap(([relic, ids]) => ids.map((item) => ({ item, relic })));
  return `// ${NOTE}
// Data only: inventory.ts reads it, and HubInventory.sync writes it to the database at boot.
namespace ItemCatalog {
  export interface Use { slot: string; kind: string; text: string }
  export interface Item {
    id: string;
    name: string;
    type: string;
    /** A game id, or "hub". */
    sourceGame: string;
    howTo: string;
    art: { [kind: string]: string };
    uses: { [target: string]: Use };
    maxQty: number;
    accountBound: boolean;
    mature: boolean;
    status: string;
    sort: number;
    /** Guests cannot win it. */
    signedInOnly: boolean;
  }
  export interface Pair { item: string; relic: string }
  export interface Rule {
    game: string;
    event: string;
    match: { [field: string]: unknown };
    itemId: string;
    trust: string;
    requires: string[];
    qty: number;
    dayLimit: number | null;
    /** The hold trigger keeps the item back. Read only when the rule is new to the database. */
    held: boolean;
  }

  /** The first 16 hex digits of the sha256 of ITEMS and TARGET_NAMES. */
  export var VERSION = ${js(version)};

  /** What can be worn where. */
  export var SLOTS: { [target: string]: string[] } = ${js(SLOTS)};

  /** The places items can be used in, as players read them. The 18+ game is left out: every account gets this. */
  export var TARGET_NAMES: { [target: string]: string } = ${js(names)};

  /** In the order of \`sort\`, as clients get them. */
  export var ITEMS: Item[] = [
${lines(items.map(wire), '    ')}
  ];

  /** Every account has these. */
  export var STARTERS: string[] = ${js(starters)};

  /** An item, and a Relic it comes with. */
  export var PAIRS: Pair[] = [
${lines(pairs, '    ')}
  ];

  export var RULES: Rule[] = [
${lines(data.rules.map(fullRule), '    ')}
  ];
}
`;
}

/**
 * The mock's copy. HPOS10I scans its vendored SDK for the 18+ game's id and name and for names of real
 * people. So this file refers to that game by SERVER_ONLY_GAME, says "the 18+ game" in texts, and leaves
 * out the rules of NOT_IN_MOCK. A test that needs one gives it to `createMockHub({ storyBosses })`.
 */
function mockFile(items, version, data, names, mature) {
  const own = (text) => text
    .replaceAll(js(mature.id), 'SERVER_ONLY_GAME')
    .replaceAll(mature.name, 'the 18+ game');
  const starters = items.filter((item) => item.starter).map((item) => item.id);
  const rule = ({ held, requires, qty: _qty, dayLimit: _dayLimit, ...rest }) => ({ ...rest, ...(requires.length ? { requires } : {}), ...(held ? { held } : {}) });
  const text = `// ${NOTE}
// The mock hub's copy of the catalog and its rules.
import { SERVER_ONLY_GAME } from '../earnRules';
import type { ItemDef, ItemTarget } from '../inventory';
import type { GameId, RelicId } from '../types';

export interface ItemRule {
  game: GameId;
  event: string;
  /** Every field here must be in the event's data, with this value. */
  match: Readonly<Record<string, unknown>>;
  itemId: string;
  /** The least trust the rule needs. */
  trust: 'reported' | 'verified';
  /** Items the account must own already. */
  requires?: readonly string[];
  /** The hub keeps the item back until a person has looked at it, so nobody owns it yet. */
  held?: true;
}

export const CATALOG_VERSION = ${js(version)};

/** What can be worn where. A game without a row has no slots. The plaza pet has its own RPC, \`loadout.set_hub\`. */
export const SLOTS: Readonly<Partial<Record<ItemTarget, readonly string[]>>> = ${js(SLOTS)};

/** The places items can be used in, as players read them. */
export const TARGET_NAMES: Readonly<Record<string, string>> = ${js(names)};

/** What every account has. */
export const STARTERS: readonly string[] = ${js(starters)};

/** A Relic and the items that come with it. */
export const FROM_RELIC: Readonly<Partial<Record<RelicId, readonly string[]>>> = {
${Object.entries(data.fromRelic).map(([relic, ids]) => `  ${relic}: ${js(ids)},`).join('\n')}
};

export const CATALOG: readonly ItemDef[] = [
${own(lines(items.map(wire), '  '))}
];

export const ITEM_RULES: ItemRule[] = [
${own(lines(data.rules.filter((row) => !NOT_IN_MOCK.includes(row.item)).map(fullRule).map(rule), '  '))}
];
`;
  if (text.includes(mature.id) || text.includes(mature.name.replace(/^The /, ''))) throw new Error(`items: ${MOCK_FILE} must not spell out ${mature.id} or its name`);
  return text;
}

/** Checks the catalog and returns the generated files by path. */
export function render(data = JSON.parse(readFileSync(join(root, 'server/data/items.json'), 'utf8'))) {
  const { games } = loadRegistry();
  const found = problems(data, { games, ...storeIds(), hasArt: (path) => existsSync(join(root, 'apps/hub/public', path)) });
  if (found.length) throw new Error(`server/data/items.json:\n  ${found.join('\n  ')}`);
  /** Won in a match on the hub's server, where `HubInventory.mayWin` keeps guests out. */
  const signedInOnly = (id) => {
    const rules = data.rules.filter((rule) => rule.item === id);
    return rules.length > 0 && rules.every((rule) => rule.event.startsWith('srv.'));
  };
  const items = data.items.map((row) => ({ ...fullItem(row), signedInOnly: signedInOnly(row.id) })).sort((a, b) => a.sort - b.sort || (a.id < b.id ? -1 : 1));
  const names = targetNames(items, games);
  const version = createHash('sha256').update(JSON.stringify([items.map(wire), names])).digest('hex').slice(0, 16);
  const mature = games.filter((game) => game.mature);
  if (mature.length !== 1) throw new Error('items: the mock file expects exactly one 18+ game');
  return { [SERVER_FILE]: serverFile(items, version, data, names), [MOCK_FILE]: mockFile(items, version, data, names, mature[0]) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2];
  if (mode !== '--write' && mode !== '--check') {
    console.error('usage: node scripts/build-items.mjs --write | --check');
    process.exit(2);
  }
  try {
    const stale = Object.entries(render()).filter(([file, text]) => !existsSync(join(root, file)) || readFileSync(join(root, file), 'utf8') !== text);
    if (mode === '--write') for (const [file, text] of stale) writeFileSync(join(root, file), text);
    for (const [file] of stale) console.log(`${mode === '--write' ? 'wrote' : 'out of date'}: ${file}`);
    if (mode === '--check' && stale.length) {
      console.error('Run `npm run items` and commit the result.');
      process.exit(1);
    }
    if (!stale.length) console.log('items: up to date');
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
