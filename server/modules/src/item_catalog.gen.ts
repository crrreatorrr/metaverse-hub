// Generated from server/data/items.json by `npm run items`. Do not edit.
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
  export var VERSION = "25e681400e817a9e";

  /** What can be worn where. */
  export var SLOTS: { [target: string]: string[] } = {"hub":["title","trail","outfit","held"],"hpos10i":["feet","pet"],"nobu":["raft","trail"],"sproto":["staff_look","bolt"],"sproto-fighter":["nameplate"],"sproto-arcade":["vehicle","pet"],"sproto-coop-battle":["weapon","outfit","pet"],"sproto-open-world":["trail","outfit","pet"],"sproto-racer":["trail","passenger","decal"]};

  /** The places items can be used in, as players read them. The 18+ game is left out: every account gets this. */
  export var TARGET_NAMES: { [target: string]: string } = {"hub":"the plaza","hpos10i":"HPOS10I","nobu":"NOBU: Saviour Dog","sproto":"Sproto Duel","sproto-fighter":"Sproto Fighter","sproto-arcade":"Sproto Arcade","sproto-coop-battle":"Sproto Coop Battle","sproto-open-world":"Sproto Open World","sproto-racer":"Sproto Racer"};

  /** In the order of `sort`, as clients get them. */
  export var ITEMS: Item[] = [
    {"id":"hpos10i_core","name":"HPOS10I Core","type":"relic","sourceGame":"hpos10i","howTo":"Clear Retro Rush Hills, act 1.","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":100,"signedInOnly":false},
    {"id":"genesis_shard","name":"Genesis Block Shard","type":"relic","sourceGame":"peoples-bitcoin","howTo":"Finish the tutorial quest.","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":true,"status":"live","sort":110,"signedInOnly":false},
    {"id":"cones_tip","name":"Cone's Tip","type":"relic","sourceGame":"nobu","howTo":"Defeat Cone.","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":120,"signedInOnly":false},
    {"id":"tinubu_crown","name":"Archmage's Crown","type":"relic","sourceGame":"sproto","howTo":"Beat the last boss of the Boss Gauntlet.","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":130,"signedInOnly":false},
    {"id":"tidebreaker_belt","name":"Tidebreaker Belt","type":"relic","sourceGame":"sproto-fighter","howTo":"Win the first Story fight.","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":140,"signedInOnly":false},
    {"id":"breakwater_coin","name":"Breakwater Coin","type":"relic","sourceGame":"sproto-arcade","howTo":"Beat the first story boss at Tidebreak Marina.","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":150,"signedInOnly":false},
    {"id":"marina_anchor","name":"Marina Anchor","type":"relic","sourceGame":"sproto-coop-battle","howTo":"Clear stage 1, Tidebreak Marina, alone or online.","art":{},"uses":{"sproto":{"slot":"staff_look","kind":"look","text":"Your staff looks like the Anchor."},"sproto-racer":{"slot":"decal","kind":"look","text":"An anchor on your kart."},"nobu":{"slot":"raft","kind":"perk","text":"Saves you from one raft fall. Solo only."}},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":160,"signedInOnly":false},
    {"id":"dragon_scale","name":"Dragon Scale","type":"relic","sourceGame":"sproto-shooter","howTo":"No longer earned.","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":false,"status":"retired","sort":170,"signedInOnly":false},
    {"id":"hpos_speed_trail","name":"Speed Trail","type":"effect","sourceGame":"hpos10i","howTo":"Collect all 8 emeralds in HPOS10I.","art":{},"uses":{"hub":{"slot":"trail","kind":"look","text":"A speed trail behind you in the plaza."},"sproto-racer":{"slot":"trail","kind":"look","text":"A speed trail behind your kart."},"sproto-open-world":{"slot":"trail","kind":"look","text":"A speed trail when you run."},"nobu":{"slot":"trail","kind":"look","text":"A speed trail behind Nobu."},"sproto-fighter":{"slot":"nameplate","kind":"look","text":"A speed trail on your nameplate."}},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":200,"signedInOnly":false},
    {"id":"pet_kennel_pup","name":"Kennel Pup","type":"pet","sourceGame":"nobu","howTo":"Free every dog in NOBU: Saviour Dog.","art":{},"uses":{"hub":{"slot":"pet","kind":"look","text":"Follows you."},"sproto-open-world":{"slot":"pet","kind":"look","text":"Follows you."},"hpos10i":{"slot":"pet","kind":"look","text":"Follows you."},"sproto-coop-battle":{"slot":"pet","kind":"look","text":"Follows you. It does not fight."},"sproto-racer":{"slot":"passenger","kind":"look","text":"Rides in your kart."}},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":210,"signedInOnly":false},
    {"id":"pb_gavel","name":"The Gavel","type":"wearable","sourceGame":"peoples-bitcoin","howTo":"Finish the quest The Way Out in The People's Bitcoin.","art":{},"uses":{"sproto":{"slot":"staff_look","kind":"look","text":"Your staff looks like the Gavel."},"sproto-coop-battle":{"slot":"weapon","kind":"look","text":"Your weapon looks like the Gavel."},"sproto-fighter":{"slot":"nameplate","kind":"look","text":"A gavel on your nameplate."}},"maxQty":1,"accountBound":true,"mature":true,"status":"live","sort":220,"signedInOnly":false},
    {"id":"duel_warlock_robe","name":"Warlock Robe","type":"wearable","sourceGame":"sproto","howTo":"Clear the Boss Gauntlet in Sproto Duel.","art":{},"uses":{"hub":{"slot":"outfit","kind":"look","text":"Wear the robe."},"sproto-open-world":{"slot":"outfit","kind":"look","text":"Wear the robe."},"sproto-coop-battle":{"slot":"outfit","kind":"look","text":"Wear the robe."},"sproto-fighter":{"slot":"nameplate","kind":"look","text":"A robe pattern on your nameplate."}},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":230,"signedInOnly":false},
    {"id":"pet_scrapjaw","name":"Scrapjaw","type":"pet","sourceGame":"sproto-open-world","howTo":"Beat Scrapjaw in Sproto Open World.","art":{},"uses":{"hub":{"slot":"pet","kind":"look","text":"Follows you."},"hpos10i":{"slot":"pet","kind":"look","text":"Follows you."},"sproto-arcade":{"slot":"pet","kind":"look","text":"Follows you."},"sproto-racer":{"slot":"passenger","kind":"look","text":"Rides in your kart."}},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":240,"signedInOnly":false},
    {"id":"racer_racing_stripes","name":"Racing Stripes","type":"wearable","sourceGame":"sproto-racer","howTo":"Win an online race in Sproto Racer.","art":{},"uses":{"hpos10i":{"slot":"feet","kind":"look","text":"Striped shoes."},"nobu":{"slot":"raft","kind":"look","text":"A striped raft."},"sproto-arcade":{"slot":"vehicle","kind":"look","text":"Stripes on your vehicle."}},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":250,"signedInOnly":true},
    {"id":"fighter_duelist_title","name":"Duelist","type":"title","sourceGame":"sproto-fighter","howTo":"Win an online duel in Sproto Fighter.","art":{},"uses":{"hub":{"slot":"title","kind":"look","text":"Shown with your name in the plaza, and in games that draw titles."}},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":260,"signedInOnly":true},
    {"id":"duel_spellbreaker_title","name":"Spellbreaker","type":"title","sourceGame":"sproto","howTo":"","art":{},"uses":{"hub":{"slot":"title","kind":"look","text":"Shown with your name in the plaza, and in games that draw titles."}},"maxQty":1,"accountBound":true,"mature":false,"status":"unreleased","sort":265,"signedInOnly":true},
    {"id":"arc_the_remote","name":"The Remote","type":"trophy","sourceGame":"sproto-arcade","howTo":"Finish the campaign in Sproto Arcade.","art":{},"uses":{"hub":{"slot":"held","kind":"look","text":"Hold it in the plaza."},"sproto":{"slot":"bolt","kind":"look","text":"Your bolts look like TV static."}},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":270,"signedInOnly":false},
    {"id":"arcade_player_two_title","name":"Player Two","type":"title","sourceGame":"sproto-arcade","howTo":"","art":{},"uses":{"hub":{"slot":"title","kind":"look","text":"Shown with your name in the plaza, and in games that draw titles."}},"maxQty":1,"accountBound":true,"mature":false,"status":"unreleased","sort":275,"signedInOnly":true},
    {"id":"pet_starter","name":"Spark","type":"pet","sourceGame":"hub","howTo":"Everyone has it.","art":{"model":"/world/v2/pets/pet_starter.glb"},"uses":{"hub":{"slot":"pet","kind":"look","text":"Follows you."}},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":300,"signedInOnly":false},
    {"id":"pet_gorilla","name":"Gorilla","type":"pet","sourceGame":"hub","howTo":"Everyone has it.","art":{"model":"/world/v2/pets/pet_gorilla.glb"},"uses":{"hub":{"slot":"pet","kind":"look","text":"Follows you."}},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":310,"signedInOnly":false},
    {"id":"pet_condor","name":"Condor","type":"pet","sourceGame":"hub","howTo":"Everyone has it.","art":{"model":"/world/v2/pets/pet_condor.glb"},"uses":{"hub":{"slot":"pet","kind":"look","text":"Follows you."}},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":320,"signedInOnly":false},
    {"id":"pet_pepe_bull","name":"Pepe Bull","type":"pet","sourceGame":"hub","howTo":"Sold in the plaza for Tickets.","art":{"model":"/world/v2/pets/pet_pepe_bull.glb"},"uses":{"hub":{"slot":"pet","kind":"look","text":"Follows you."}},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":330,"signedInOnly":false},
    {"id":"pet_honk_sproto","name":"Honk Sproto","type":"pet","sourceGame":"hpos10i","howTo":"Clear Retro Rush Hills, act 2.","art":{"model":"/world/v2/pets/pet_honk_sproto.glb"},"uses":{"hub":{"slot":"pet","kind":"look","text":"Follows you."}},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":340,"signedInOnly":false},
    {"id":"pet_spiral_sproto","name":"Spiral Sproto","type":"pet","sourceGame":"hpos10i","howTo":"Clear Wizard Academy, act 2.","art":{"model":"/world/v2/pets/pet_spiral_sproto.glb"},"uses":{"hub":{"slot":"pet","kind":"look","text":"Follows you."}},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":350,"signedInOnly":false},
    {"id":"pet_mecha_sproto","name":"Mecha Sproto","type":"pet","sourceGame":"nobu","howTo":"Defeat the Bird.","art":{"model":"/world/v2/pets/pet_mecha_sproto.glb"},"uses":{"hub":{"slot":"pet","kind":"look","text":"Follows you."}},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":360,"signedInOnly":false},
    {"id":"pet_conehead_sproto","name":"Conehead Sproto","type":"pet","sourceGame":"nobu","howTo":"Defeat the Cat.","art":{"model":"/world/v2/pets/pet_conehead_sproto.glb"},"uses":{"hub":{"slot":"pet","kind":"look","text":"Follows you."}},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":370,"signedInOnly":false},
    {"id":"pet_presidential_sproto","name":"Presidential Sproto","type":"pet","sourceGame":"sproto","howTo":"Win the second fight of the Boss Gauntlet.","art":{"model":"/world/v2/pets/pet_presidential_sproto.glb"},"uses":{"hub":{"slot":"pet","kind":"look","text":"Follows you."}},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":380,"signedInOnly":false},
    {"id":"pet_moon_sproto","name":"Moon Sproto","type":"pet","sourceGame":"peoples-bitcoin","howTo":"Finish the Moonward quest.","art":{"model":"/world/v2/pets/pet_moon_sproto.glb"},"uses":{"hub":{"slot":"pet","kind":"look","text":"Follows you."}},"maxQty":1,"accountBound":true,"mature":true,"status":"live","sort":390,"signedInOnly":false},
    {"id":"pet_sproto_pup","name":"Sproto Pup","type":"pet","sourceGame":"peoples-bitcoin","howTo":"Finish the Hatchery quest.","art":{"model":"/world/v2/pets/pet_sproto_pup.glb"},"uses":{"hub":{"slot":"pet","kind":"look","text":"Follows you."}},"maxQty":1,"accountBound":true,"mature":true,"status":"live","sort":400,"signedInOnly":false},
    {"id":"pet_four_lights_sproto","name":"Four Lights Sproto","type":"pet","sourceGame":"hub","howTo":"","art":{"model":"/world/v2/pets/pet_four_lights_sproto.glb"},"uses":{"hub":{"slot":"pet","kind":"look","text":"Follows you."}},"maxQty":1,"accountBound":true,"mature":false,"status":"unreleased","sort":410,"signedInOnly":false},
    {"id":"pet_baby_sproto","name":"Baby Sproto","type":"pet","sourceGame":"hub","howTo":"","art":{"model":"/world/v2/pets/pet_baby_sproto.glb"},"uses":{"hub":{"slot":"pet","kind":"look","text":"Follows you."}},"maxQty":1,"accountBound":true,"mature":false,"status":"unreleased","sort":420,"signedInOnly":false},
    {"id":"pet_hopium_sproto","name":"Hopium Sproto","type":"pet","sourceGame":"hub","howTo":"","art":{"model":"/world/v2/pets/pet_hopium_sproto.glb"},"uses":{"hub":{"slot":"pet","kind":"look","text":"Follows you."}},"maxQty":1,"accountBound":true,"mature":false,"status":"unreleased","sort":430,"signedInOnly":false},
    {"id":"pet_coom_sproto","name":"Coom Sproto","type":"pet","sourceGame":"hub","howTo":"","art":{"model":"/world/v2/pets/pet_coom_sproto.glb"},"uses":{"hub":{"slot":"pet","kind":"look","text":"Follows you."}},"maxQty":1,"accountBound":true,"mature":false,"status":"unreleased","sort":440,"signedInOnly":false},
    {"id":"pet_speed_sproto","name":"Speed Sproto","type":"pet","sourceGame":"hpos10i","howTo":"Comes with the HPOS10I Core.","art":{"model":"/world/v2/pets/pet_speed_sproto.glb"},"uses":{"hub":{"slot":"pet","kind":"look","text":"Follows you."}},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":450,"signedInOnly":false},
    {"id":"pet_runner","name":"Runner Pet","type":"pet","sourceGame":"hpos10i","howTo":"Comes with the HPOS10I Core.","art":{"model":"/world/v2/pets/pet_runner.glb"},"uses":{"hub":{"slot":"pet","kind":"look","text":"Follows you."}},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":460,"signedInOnly":false},
    {"id":"pet_president","name":"President Pet","type":"pet","sourceGame":"peoples-bitcoin","howTo":"Comes with the Genesis Block Shard.","art":{"model":"/world/v2/pets/pet_president.glb"},"uses":{"hub":{"slot":"pet","kind":"look","text":"Follows you."}},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":470,"signedInOnly":false},
    {"id":"pet_nobu","name":"Nobu","type":"pet","sourceGame":"nobu","howTo":"Comes with Cone's Tip.","art":{"model":"/world/v2/pets/pet_nobu.glb"},"uses":{"hub":{"slot":"pet","kind":"look","text":"Follows you."}},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":480,"signedInOnly":false},
    {"id":"pet_duelist_sproto","name":"Duelist Sproto","type":"pet","sourceGame":"sproto","howTo":"Comes with the Archmage's Crown.","art":{"model":"/world/v2/pets/pet_duelist_sproto.glb"},"uses":{"hub":{"slot":"pet","kind":"look","text":"Follows you."}},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":490,"signedInOnly":false},
    {"id":"pet_wizard","name":"Wizard Pet","type":"pet","sourceGame":"sproto","howTo":"Comes with the Archmage's Crown.","art":{"model":"/world/v2/pets/pet_wizard.glb"},"uses":{"hub":{"slot":"pet","kind":"look","text":"Follows you."}},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":500,"signedInOnly":false},
    {"id":"pet_fighter","name":"Fighter Pet","type":"pet","sourceGame":"sproto-fighter","howTo":"Comes with the Tidebreaker Belt.","art":{"model":"/world/v2/pets/pet_fighter.glb"},"uses":{"hub":{"slot":"pet","kind":"look","text":"Follows you."}},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":510,"signedInOnly":false},
    {"id":"pet_mecha","name":"Mecha Pet","type":"pet","sourceGame":"sproto-arcade","howTo":"Comes with the Breakwater Coin.","art":{"model":"/world/v2/pets/pet_mecha.glb"},"uses":{"hub":{"slot":"pet","kind":"look","text":"Follows you."}},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":520,"signedInOnly":false},
    {"id":"pet_soldier","name":"Soldier Pet","type":"pet","sourceGame":"sproto-shooter","howTo":"Comes with the Dragon Scale.","art":{"model":"/world/v2/pets/pet_soldier.glb"},"uses":{"hub":{"slot":"pet","kind":"look","text":"Follows you."}},"maxQty":1,"accountBound":true,"mature":false,"status":"retired","sort":530,"signedInOnly":false},
    {"id":"duel_staff_sproto","name":"Sproto Staff","type":"wearable","sourceGame":"hub","howTo":"Everyone has it.","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":600,"signedInOnly":false},
    {"id":"duel_staff_momentum","name":"Momentum Staff","type":"wearable","sourceGame":"hpos10i","howTo":"Comes with the HPOS10I Core.","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":610,"signedInOnly":false},
    {"id":"duel_staff_moonward","name":"Moonward Staff","type":"wearable","sourceGame":"peoples-bitcoin","howTo":"Comes with the Genesis Block Shard.","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":620,"signedInOnly":false},
    {"id":"duel_staff_nobu","name":"Nobu Staff","type":"wearable","sourceGame":"nobu","howTo":"Comes with Cone's Tip.","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":630,"signedInOnly":false},
    {"id":"duel_staff_fighter","name":"Fighter Staff","type":"wearable","sourceGame":"sproto","howTo":"Comes with the Archmage's Crown.","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":640,"signedInOnly":false},
    {"id":"duel_staff_fighters_might","name":"Fighter's Might","type":"wearable","sourceGame":"sproto-fighter","howTo":"Comes with the Tidebreaker Belt.","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":650,"signedInOnly":false},
    {"id":"duel_staff_alien_ray","name":"Alien Ray Staff","type":"wearable","sourceGame":"sproto-arcade","howTo":"Comes with the Breakwater Coin.","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":660,"signedInOnly":false},
    {"id":"duel_staff_shooter","name":"Shooter Staff","type":"wearable","sourceGame":"sproto-shooter","howTo":"Comes with the Dragon Scale.","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":false,"status":"retired","sort":670,"signedInOnly":false},
    {"id":"hpos_skin_golden_sproto","name":"Golden Sproto","type":"wearable","sourceGame":"peoples-bitcoin","howTo":"Comes with the Genesis Block Shard.","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":680,"signedInOnly":false},
    {"id":"hpos_skin_nobu","name":"Nobu Suit","type":"wearable","sourceGame":"nobu","howTo":"Comes with Cone's Tip or the Breakwater Coin.","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":690,"signedInOnly":false},
    {"id":"hpos_skin_tidebreaker","name":"Tidebreaker Suit","type":"wearable","sourceGame":"sproto-fighter","howTo":"Comes with the Tidebreaker Belt.","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":700,"signedInOnly":false},
    {"id":"hpos_cape_duelist","name":"Duelist Cape","type":"wearable","sourceGame":"sproto","howTo":"Comes with the Archmage's Crown.","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":710,"signedInOnly":false},
    {"id":"nobu_clown_collar","name":"Clown-Nose Collar","type":"wearable","sourceGame":"hpos10i","howTo":"Comes with the HPOS10I Core.","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":720,"signedInOnly":false},
    {"id":"nobu_golden_collar","name":"Golden Collar","type":"wearable","sourceGame":"peoples-bitcoin","howTo":"Comes with the Genesis Block Shard.","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":730,"signedInOnly":false},
    {"id":"nobu_wizard_hat","name":"Wizard Hat","type":"wearable","sourceGame":"sproto","howTo":"Comes with the Archmage's Crown.","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":740,"signedInOnly":false},
    {"id":"nobu_wizard_hat_2","name":"Wizard Hat II","type":"wearable","sourceGame":"sproto-arcade","howTo":"Comes with the Breakwater Coin.","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":750,"signedInOnly":false},
    {"id":"nobu_champions_crown","name":"Champion's Crown","type":"wearable","sourceGame":"sproto-fighter","howTo":"Comes with the Tidebreaker Belt.","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":760,"signedInOnly":false},
    {"id":"pb_summon_speed_sproto","name":"Speed Sproto Summon","type":"wearable","sourceGame":"hpos10i","howTo":"Comes with the HPOS10I Core.","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":770,"signedInOnly":false},
    {"id":"pb_summon_nobu","name":"Nobu Summon","type":"wearable","sourceGame":"nobu","howTo":"Comes with Cone's Tip.","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":780,"signedInOnly":false},
    {"id":"pb_summon_duelist_sproto","name":"Duelist Sproto Summon","type":"wearable","sourceGame":"sproto","howTo":"Comes with the Archmage's Crown.","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":790,"signedInOnly":false},
    {"id":"pb_summon_champion_sproto","name":"Champion Sproto Summon","type":"wearable","sourceGame":"sproto-fighter","howTo":"Comes with the Tidebreaker Belt.","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":false,"status":"live","sort":800,"signedInOnly":false},
    {"id":"duel_time_spirit_potion","name":"Time Spirit Potion","type":"trophy","sourceGame":"sproto","howTo":"","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":false,"status":"unreleased","sort":900,"signedInOnly":false},
    {"id":"pb_space_goggles","name":"Space Goggles","type":"trophy","sourceGame":"peoples-bitcoin","howTo":"","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":true,"status":"unreleased","sort":910,"signedInOnly":false},
    {"id":"hub_v_coin","name":"V Coin","type":"trophy","sourceGame":"peoples-bitcoin","howTo":"","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":true,"status":"unreleased","sort":920,"signedInOnly":false},
    {"id":"hub_life_medal","name":"Life Medal","type":"trophy","sourceGame":"hpos10i","howTo":"","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":false,"status":"unreleased","sort":930,"signedInOnly":false},
    {"id":"quantum_cell","name":"Quantum Cell","type":"trophy","sourceGame":"hub","howTo":"","art":{},"uses":{},"maxQty":1,"accountBound":true,"mature":false,"status":"unreleased","sort":940,"signedInOnly":false},
  ];

  /** Every account has these. */
  export var STARTERS: string[] = ["pet_starter","pet_gorilla","pet_condor","duel_staff_sproto"];

  /** An item, and a Relic it comes with. */
  export var PAIRS: Pair[] = [
    {"item":"nobu_clown_collar","relic":"hpos10i_core"},
    {"item":"pb_summon_speed_sproto","relic":"hpos10i_core"},
    {"item":"duel_staff_momentum","relic":"hpos10i_core"},
    {"item":"pet_speed_sproto","relic":"hpos10i_core"},
    {"item":"pet_runner","relic":"hpos10i_core"},
    {"item":"hpos_skin_golden_sproto","relic":"genesis_shard"},
    {"item":"nobu_golden_collar","relic":"genesis_shard"},
    {"item":"duel_staff_moonward","relic":"genesis_shard"},
    {"item":"pet_president","relic":"genesis_shard"},
    {"item":"hpos_skin_nobu","relic":"cones_tip"},
    {"item":"pb_summon_nobu","relic":"cones_tip"},
    {"item":"duel_staff_nobu","relic":"cones_tip"},
    {"item":"pet_nobu","relic":"cones_tip"},
    {"item":"pb_summon_duelist_sproto","relic":"tinubu_crown"},
    {"item":"nobu_wizard_hat","relic":"tinubu_crown"},
    {"item":"hpos_cape_duelist","relic":"tinubu_crown"},
    {"item":"pet_duelist_sproto","relic":"tinubu_crown"},
    {"item":"duel_staff_fighter","relic":"tinubu_crown"},
    {"item":"pet_wizard","relic":"tinubu_crown"},
    {"item":"duel_staff_fighters_might","relic":"tidebreaker_belt"},
    {"item":"nobu_champions_crown","relic":"tidebreaker_belt"},
    {"item":"pb_summon_champion_sproto","relic":"tidebreaker_belt"},
    {"item":"hpos_skin_tidebreaker","relic":"tidebreaker_belt"},
    {"item":"pet_fighter","relic":"tidebreaker_belt"},
    {"item":"duel_staff_alien_ray","relic":"breakwater_coin"},
    {"item":"pet_mecha","relic":"breakwater_coin"},
    {"item":"nobu_wizard_hat_2","relic":"breakwater_coin"},
    {"item":"hpos_skin_nobu","relic":"breakwater_coin"},
    {"item":"duel_staff_shooter","relic":"dragon_scale"},
    {"item":"pet_soldier","relic":"dragon_scale"},
  ];

  export var RULES: Rule[] = [
    {"game":"hpos10i","event":"hpos10i.level_complete","match":{"zone":"z1_retro_rush_hills","act":2},"itemId":"pet_honk_sproto","trust":"reported","requires":[],"qty":1,"dayLimit":null,"held":false},
    {"game":"hpos10i","event":"hpos10i.level_complete","match":{"zone":"z2_wizard_academy","act":2},"itemId":"pet_spiral_sproto","trust":"reported","requires":[],"qty":1,"dayLimit":null,"held":false},
    {"game":"nobu","event":"nobu.boss_defeated","match":{"boss":"bird"},"itemId":"pet_mecha_sproto","trust":"reported","requires":[],"qty":1,"dayLimit":null,"held":false},
    {"game":"nobu","event":"nobu.boss_defeated","match":{"boss":"cat"},"itemId":"pet_conehead_sproto","trust":"reported","requires":[],"qty":1,"dayLimit":null,"held":false},
    {"game":"sproto","event":"sproto.boss_defeated","match":{"boss":"obama"},"itemId":"pet_presidential_sproto","trust":"reported","requires":[],"qty":1,"dayLimit":null,"held":false},
    {"game":"hpos10i","event":"hpos10i.boss_defeated","match":{"boss":"deathbot"},"itemId":"hub_life_medal","trust":"reported","requires":[],"qty":1,"dayLimit":null,"held":true},
    {"game":"peoples-bitcoin","event":"pb.quest_complete","match":{"questId":"quest_moonward"},"itemId":"pet_moon_sproto","trust":"reported","requires":[],"qty":1,"dayLimit":null,"held":false},
    {"game":"peoples-bitcoin","event":"pb.quest_complete","match":{"questId":"quest_hatchery"},"itemId":"pet_sproto_pup","trust":"reported","requires":[],"qty":1,"dayLimit":null,"held":false},
    {"game":"peoples-bitcoin","event":"pb.quest_complete","match":{"questId":"quest_way_out"},"itemId":"hub_v_coin","trust":"reported","requires":["pb_space_goggles"],"qty":1,"dayLimit":null,"held":false},
    {"game":"hpos10i","event":"hpos10i.emeralds_complete","match":{"count":8,"godMode":false},"itemId":"hpos_speed_trail","trust":"reported","requires":[],"qty":1,"dayLimit":null,"held":false},
    {"game":"nobu","event":"nobu.kennel_complete","match":{"all":true},"itemId":"pet_kennel_pup","trust":"reported","requires":[],"qty":1,"dayLimit":null,"held":false},
    {"game":"sproto","event":"sproto.gauntlet_complete","match":{"complete":true,"godMode":false},"itemId":"duel_warlock_robe","trust":"reported","requires":[],"qty":1,"dayLimit":null,"held":false},
    {"game":"sproto-open-world","event":"openworld.boss_defeated","match":{"boss":"scrapjaw","godMode":false},"itemId":"pet_scrapjaw","trust":"reported","requires":[],"qty":1,"dayLimit":null,"held":false},
    {"game":"sproto-arcade","event":"arcade.campaign_complete","match":{"complete":true},"itemId":"arc_the_remote","trust":"reported","requires":[],"qty":1,"dayLimit":null,"held":false},
    {"game":"peoples-bitcoin","event":"pb.quest_complete","match":{"questId":"quest_way_out"},"itemId":"pb_gavel","trust":"verified","requires":[],"qty":1,"dayLimit":null,"held":false},
    {"game":"sproto-racer","event":"srv.racer.race_won","match":{"online":true},"itemId":"racer_racing_stripes","trust":"verified","requires":[],"qty":1,"dayLimit":null,"held":false},
    {"game":"sproto-fighter","event":"srv.fighter.duel_won","match":{"online":true},"itemId":"fighter_duelist_title","trust":"verified","requires":[],"qty":1,"dayLimit":null,"held":false},
    {"game":"sproto","event":"srv.sproto.duel_won","match":{"checked":true},"itemId":"duel_spellbreaker_title","trust":"verified","requires":[],"qty":1,"dayLimit":null,"held":false},
    {"game":"sproto-arcade","event":"srv.arcade.coop_cleared","match":{"checked":true},"itemId":"arcade_player_two_title","trust":"verified","requires":[],"qty":1,"dayLimit":null,"held":false},
  ];
}
