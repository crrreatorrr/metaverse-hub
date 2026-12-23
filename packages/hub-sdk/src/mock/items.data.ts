// The mock's copy of the item catalog and its rules. `items.gen.ts`, made from the server's file, replaces it.
import { SERVER_ONLY_GAME } from '../earnRules';
import type { ItemDef, ItemUse } from '../inventory';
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

export const CATALOG_VERSION = 'mock-1';

/** What every account has. */
export const STARTERS: readonly string[] = ['duel_staff_sproto', 'pet_starter', 'pet_gorilla', 'pet_condor'];

/** A Relic and the items that come with it. */
export const FROM_RELIC: Readonly<Partial<Record<RelicId, readonly string[]>>> = {
  hpos10i_core: ['nobu_clown_collar', 'pb_summon_speed_sproto', 'duel_staff_momentum', 'pet_speed_sproto', 'pet_runner'],
  genesis_shard: ['hpos_skin_golden_sproto', 'nobu_golden_collar', 'duel_staff_moonward', 'pet_president'],
  cones_tip: ['hpos_skin_nobu', 'pb_summon_nobu', 'duel_staff_nobu', 'pet_nobu'],
  tinubu_crown: ['pb_summon_duelist_sproto', 'nobu_wizard_hat', 'hpos_cape_duelist', 'pet_duelist_sproto', 'duel_staff_fighter', 'pet_wizard'],
  tidebreaker_belt: ['duel_staff_fighters_might', 'nobu_champions_crown', 'pb_summon_champion_sproto', 'hpos_skin_tidebreaker', 'pet_fighter'],
  breakwater_coin: ['duel_staff_alien_ray', 'pet_mecha', 'nobu_wizard_hat_2', 'hpos_skin_nobu'],
  dragon_scale: ['duel_staff_shooter', 'pet_soldier'],
};

/** The game's name as players see it, made from its id. */
const SERVER_ONLY_NAME = `The ${SERVER_ONLY_GAME.replace(/^p(\w+)s-b/, "P$1's B")}`;

const look = (slot: string, text: string): ItemUse => ({ slot, kind: 'look', text });
const follows = look('pet', 'Follows you.');
const rides = look('passenger', 'Rides in your kart.');

type Row = Pick<ItemDef, 'id' | 'name' | 'type' | 'sourceGame' | 'howTo' | 'sort'> & Partial<ItemDef>;
const item = (row: Row): ItemDef => ({ art: {}, uses: {}, maxQty: 1, accountBound: true, mature: false, status: 'live', ...row });

const GOAL_ITEMS: ItemDef[] = [
  item({
    id: 'hpos_speed_trail',
    name: 'Speed Trail',
    type: 'effect',
    sourceGame: 'hpos10i',
    howTo: 'Collect all 8 emeralds in HPOS10I.',
    sort: 200,
    uses: {
      hub: look('trail', 'A speed trail behind you in the plaza.'),
      'sproto-racer': look('trail', 'A speed trail behind your kart.'),
      'sproto-open-world': look('trail', 'A speed trail when you run.'),
      nobu: look('trail', 'A speed trail behind Nobu.'),
    },
  }),
  item({
    id: 'pet_kennel_pup',
    name: 'Kennel Pup',
    type: 'pet',
    sourceGame: 'nobu',
    howTo: 'Free every dog in NOBU: Saviour Dog.',
    sort: 210,
    uses: {
      hub: follows,
      'sproto-open-world': follows,
      'sproto-coop-battle': look('pet', 'Follows you. It does not fight.'),
      'sproto-racer': rides,
    },
  }),
  item({
    id: 'pb_gavel',
    name: 'The Gavel',
    type: 'wearable',
    sourceGame: SERVER_ONLY_GAME,
    howTo: `Finish the quest The Way Out in ${SERVER_ONLY_NAME}.`,
    sort: 220,
    mature: true,
    uses: {
      sproto: look('staff_look', 'Your staff looks like the Gavel.'),
      'sproto-coop-battle': look('weapon', 'Your weapon looks like the Gavel.'),
      'sproto-fighter': look('nameplate', 'A gavel on your nameplate.'),
    },
  }),
  item({
    id: 'duel_warlock_robe',
    name: 'Warlock Robe',
    type: 'wearable',
    sourceGame: 'sproto',
    howTo: 'Clear the Boss Gauntlet in Sproto Duel.',
    sort: 230,
    uses: {
      hub: look('outfit', 'Wear the robe.'),
      'sproto-open-world': look('outfit', 'Wear the robe.'),
      'sproto-coop-battle': look('outfit', 'Wear the robe.'),
    },
  }),
  item({
    id: 'pet_scrapjaw',
    name: 'Scrapjaw',
    type: 'pet',
    sourceGame: 'sproto-open-world',
    howTo: 'Beat Scrapjaw in Sproto Open World.',
    sort: 240,
    uses: { hub: follows, hpos10i: follows, 'sproto-arcade': follows, 'sproto-racer': rides },
  }),
  item({
    id: 'racer_racing_stripes',
    name: 'Racing Stripes',
    type: 'wearable',
    sourceGame: 'sproto-racer',
    howTo: 'Win an online race in Sproto Racer.',
    sort: 250,
    uses: {
      hpos10i: look('feet', 'Striped shoes.'),
      nobu: look('raft', 'A striped raft.'),
      'sproto-arcade': look('vehicle', 'Stripes on your vehicle.'),
    },
  }),
  item({
    id: 'fighter_duelist_title',
    name: 'Duelist',
    type: 'title',
    sourceGame: 'sproto-fighter',
    howTo: 'Win an online duel in Sproto Fighter.',
    sort: 260,
    uses: { hub: look('title', 'Shown with your name in the plaza, and in games that draw titles.') },
  }),
  item({
    id: 'arc_the_remote',
    name: 'The Remote',
    type: 'trophy',
    sourceGame: 'sproto-arcade',
    howTo: 'Finish the campaign in Sproto Arcade.',
    sort: 270,
    uses: { hub: look('held', 'Hold it in the plaza.'), sproto: look('bolt', 'Your bolts look like TV static.') },
  }),
];

/** Id, name, game, how to, and how the text of an item that comes with it names it. */
const RELICS: readonly (readonly [RelicId, string, string, string, string])[] = [
  ['hpos10i_core', 'HPOS10I Core', 'hpos10i', 'Clear Retro Rush Hills, act 1.', 'the HPOS10I Core'],
  ['genesis_shard', 'Genesis Block Shard', SERVER_ONLY_GAME, 'Finish the tutorial quest.', 'the Genesis Block Shard'],
  ['cones_tip', "Cone's Tip", 'nobu', 'Defeat Cone.', "Cone's Tip"],
  ['tinubu_crown', "Archmage's Crown", 'sproto', 'Beat the last boss of the Boss Gauntlet.', "the Archmage's Crown"],
  ['tidebreaker_belt', 'Tidebreaker Belt', 'sproto-fighter', 'Win the first Story fight.', 'the Tidebreaker Belt'],
  ['breakwater_coin', 'Breakwater Coin', 'sproto-arcade', 'Beat the first story boss at Tidebreak Marina.', 'the Breakwater Coin'],
  ['marina_anchor', 'Marina Anchor', 'sproto-coop-battle', 'Clear stage 1, Tidebreak Marina, alone or online.', 'the Marina Anchor'],
  ['dragon_scale', 'Dragon Scale', 'sproto-shooter', 'No longer earned.', 'the Dragon Scale'],
];

const ANCHOR_USES: ItemDef['uses'] = {
  sproto: look('staff_look', 'Your staff looks like the Anchor.'),
  'sproto-racer': look('decal', 'An anchor on your kart.'),
  nobu: { slot: 'raft', kind: 'perk', text: 'Saves you from one raft fall. Solo only.' },
};

const RELIC_ITEMS: ItemDef[] = RELICS.map(([id, name, sourceGame, howTo], i) =>
  item({
    id,
    name,
    type: 'relic',
    sourceGame,
    howTo,
    sort: 100 + i * 10,
    mature: id === 'genesis_shard',
    status: id === 'dragon_scale' ? 'retired' : 'live',
    uses: id === 'marina_anchor' ? ANCHOR_USES : {},
  }),
);

/** The game and the how-to of an item that comes with a Relic, or with either of two. */
function comesWith(id: string): { sourceGame: string; howTo: string } {
  const relics = RELICS.filter(([relic]) => FROM_RELIC[relic]?.includes(id));
  return { sourceGame: relics[0]![2], howTo: `Comes with ${relics.map((relic) => relic[4]).join(' or ')}.` };
}

const EVERYONE = { sourceGame: 'hub', howTo: 'Everyone has it.' };
const from = (sourceGame: string, howTo: string): { sourceGame: string; howTo: string } => ({ sourceGame, howTo });

const PETS: ItemDef[] = (
  [
    ['pet_starter', 'Spark', EVERYONE],
    ['pet_gorilla', 'Gorilla', EVERYONE],
    ['pet_condor', 'Condor', EVERYONE],
    ['pet_pepe_bull', 'Pepe Bull', from('hub', 'Sold in the plaza for Tickets.')],
    ['pet_honk_sproto', 'Honk Sproto', from('hpos10i', 'Clear Retro Rush Hills, act 2.')],
    ['pet_spiral_sproto', 'Spiral Sproto', from('hpos10i', 'Clear Wizard Academy, act 2.')],
    ['pet_mecha_sproto', 'Mecha Sproto', from('nobu', 'Defeat the Bird.')],
    ['pet_conehead_sproto', 'Conehead Sproto', from('nobu', 'Defeat the Cat.')],
    ['pet_presidential_sproto', 'Presidential Sproto', from('sproto', 'Win the second fight of the Boss Gauntlet.')],
    ['pet_moon_sproto', 'Moon Sproto', from(SERVER_ONLY_GAME, 'Finish the Moonward quest.')],
    ['pet_sproto_pup', 'Sproto Pup', from(SERVER_ONLY_GAME, 'Finish the Hatchery quest.')],
    ['pet_four_lights_sproto', 'Four Lights Sproto', from('hub', 'Own all four Relics of the Four Lights.')],
    ['pet_baby_sproto', 'Baby Sproto', from('hub', 'Make your first Ticket exchange.')],
    ['pet_hopium_sproto', 'Hopium Sproto', from('hub', 'Not on sale yet.')],
    ['pet_coom_sproto', 'Coom Sproto', from('hub', 'Not on sale yet.')],
    ['pet_speed_sproto', 'Speed Sproto'],
    ['pet_runner', 'Runner Pet'],
    ['pet_president', 'President Pet'],
    ['pet_nobu', 'Nobu'],
    ['pet_duelist_sproto', 'Duelist Sproto'],
    ['pet_wizard', 'Wizard Pet'],
    ['pet_fighter', 'Fighter Pet'],
    ['pet_mecha', 'Mecha Pet'],
    ['pet_soldier', 'Soldier Pet'],
  ] as [string, string, { sourceGame: string; howTo: string }?][]
).map(([id, name, origin], i) =>
  item({
    id,
    name,
    type: 'pet',
    ...(origin ?? comesWith(id)),
    sort: 300 + i * 10,
    mature: id === 'pet_moon_sproto' || id === 'pet_sproto_pup',
    art: { model: `/world/v2/pets/${id}.glb` },
    uses: { hub: follows },
  }),
);

/** Each game draws these from the Relic, as before: they have no use the hub knows. */
const LOOKS: ItemDef[] = (
  [
    ['duel_staff_sproto', 'Sproto Staff'],
    ['duel_staff_momentum', 'Momentum Staff'],
    ['duel_staff_moonward', 'Moonward Staff'],
    ['duel_staff_nobu', 'Nobu Staff'],
    ['duel_staff_fighter', 'Fighter Staff'],
    ['duel_staff_fighters_might', "Fighter's Might"],
    ['duel_staff_alien_ray', 'Alien Ray Staff'],
    ['duel_staff_shooter', 'Shooter Staff'],
    ['hpos_skin_golden_sproto', 'Golden Sproto'],
    ['hpos_skin_nobu', 'Nobu Suit'],
    ['hpos_skin_tidebreaker', 'Tidebreaker Suit'],
    ['hpos_cape_duelist', 'Duelist Cape'],
    ['nobu_clown_collar', 'Clown-Nose Collar'],
    ['nobu_golden_collar', 'Golden Collar'],
    ['nobu_wizard_hat', 'Wizard Hat'],
    ['nobu_wizard_hat_2', 'Wizard Hat II'],
    ['nobu_champions_crown', "Champion's Crown"],
    ['pb_summon_speed_sproto', 'Speed Sproto Summon'],
    ['pb_summon_nobu', 'Nobu Summon'],
    ['pb_summon_duelist_sproto', 'Duelist Sproto Summon'],
    ['pb_summon_champion_sproto', 'Champion Sproto Summon'],
  ] as const
).map(([id, name], i) => item({ id, name, type: 'wearable', ...(STARTERS.includes(id) ? EVERYONE : comesWith(id)), sort: 600 + i * 10 }));

/** Keys of hub doors that nobody can earn yet. */
const KEYS: ItemDef[] = (
  [
    ['duel_time_spirit_potion', 'Time Spirit Potion', 'sproto'],
    ['pb_space_goggles', 'Space Goggles', SERVER_ONLY_GAME],
    ['hub_v_coin', 'V Coin', SERVER_ONLY_GAME],
    ['hub_life_medal', 'Life Medal', 'hpos10i'],
    ['quantum_cell', 'Quantum Cell', 'hub'],
  ] as const
).map(([id, name, sourceGame], i) =>
  item({ id, name, type: 'trophy', sourceGame, howTo: '', sort: 900 + i * 10, status: 'unreleased', mature: sourceGame === SERVER_ONLY_GAME }),
);

export const CATALOG: readonly ItemDef[] = [...RELIC_ITEMS, ...GOAL_ITEMS, ...PETS, ...LOOKS, ...KEYS].sort((a, b) => a.sort - b.sort);

export const ITEM_RULES: ItemRule[] = [
  // Since before 0.17.0.
  { game: 'hpos10i', event: 'hpos10i.level_complete', match: { zone: 'z1_retro_rush_hills', act: 2 }, itemId: 'pet_honk_sproto', trust: 'reported' },
  { game: 'hpos10i', event: 'hpos10i.level_complete', match: { zone: 'z2_wizard_academy', act: 2 }, itemId: 'pet_spiral_sproto', trust: 'reported' },
  { game: 'nobu', event: 'nobu.boss_defeated', match: { boss: 'bird' }, itemId: 'pet_mecha_sproto', trust: 'reported' },
  { game: 'nobu', event: 'nobu.boss_defeated', match: { boss: 'cat' }, itemId: 'pet_conehead_sproto', trust: 'reported' },
  { game: 'sproto', event: 'sproto.boss_defeated', match: { boss: 'obama' }, itemId: 'pet_presidential_sproto', trust: 'reported' },
  { game: 'hpos10i', event: 'hpos10i.boss_defeated', match: { boss: 'deathbot' }, itemId: 'hub_life_medal', trust: 'reported', held: true },
  // A browser cannot send this event: only the hub's server matches these.
  { game: SERVER_ONLY_GAME, event: 'pb.quest_complete', match: { questId: 'quest_moonward' }, itemId: 'pet_moon_sproto', trust: 'reported' },
  { game: SERVER_ONLY_GAME, event: 'pb.quest_complete', match: { questId: 'quest_hatchery' }, itemId: 'pet_sproto_pup', trust: 'reported' },
  { game: SERVER_ONLY_GAME, event: 'pb.quest_complete', match: { questId: 'quest_way_out' }, itemId: 'hub_v_coin', trust: 'reported', requires: ['pb_space_goggles'] },
  // The goals of 0.17.0.
  { game: 'hpos10i', event: 'hpos10i.emeralds_complete', match: { count: 8, godMode: false }, itemId: 'hpos_speed_trail', trust: 'reported' },
  { game: 'nobu', event: 'nobu.kennel_complete', match: { all: true }, itemId: 'pet_kennel_pup', trust: 'reported' },
  { game: 'sproto', event: 'sproto.gauntlet_complete', match: { complete: true, godMode: false }, itemId: 'duel_warlock_robe', trust: 'reported' },
  { game: 'sproto-open-world', event: 'openworld.boss_defeated', match: { boss: 'scrapjaw', godMode: false }, itemId: 'pet_scrapjaw', trust: 'reported' },
  { game: 'sproto-arcade', event: 'arcade.campaign_complete', match: { complete: true }, itemId: 'arc_the_remote', trust: 'reported' },
  // Only a server that saw it happen.
  { game: SERVER_ONLY_GAME, event: 'pb.quest_complete', match: { questId: 'quest_way_out' }, itemId: 'pb_gavel', trust: 'verified' },
  { game: 'sproto-racer', event: 'srv.racer.race_won', match: { online: true }, itemId: 'racer_racing_stripes', trust: 'verified' },
  { game: 'sproto-fighter', event: 'srv.fighter.duel_won', match: { online: true }, itemId: 'fighter_duelist_title', trust: 'verified' },
];
