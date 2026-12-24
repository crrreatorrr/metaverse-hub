// Generated from registry/games.json by `npm run registry`. Do not edit.
// Data only: the lookups are in game_registry.ts.
namespace GameRegistry {
  export var GAMES: Game[] = [
    { id: "hpos10i", live: true, wallet: true, mature: false, seats: 1, trust: "reported", relic: "hpos10i_core", prefix: "HPOS" },
    { id: "nobu", live: true, wallet: true, mature: false, seats: 1, trust: "reported", relic: "cones_tip", prefix: "NOBU" },
    { id: "peoples-bitcoin", live: true, wallet: true, mature: true, seats: 100, trust: "verified", relic: "genesis_shard", prefix: "PB" },
    { id: "sproto", live: true, wallet: true, mature: false, seats: 2, trust: "verified", relic: "tinubu_crown", prefix: "DUEL" },
    { id: "sproto-fighter", live: true, wallet: true, mature: false, seats: 2, trust: "verified", relic: "tidebreaker_belt", prefix: "FIGHTER" },
    { id: "sproto-arcade", live: true, wallet: true, mature: false, seats: 2, trust: "verified", relic: "breakwater_coin", prefix: "ARCADE" },
    { id: "vcoin", live: false, wallet: false, mature: false, seats: 0, trust: "none", relic: "", prefix: "" },
    { id: "sproto-shooter", live: false, wallet: true, mature: false, seats: 0, trust: "none", relic: "dragon_scale", prefix: "" },
    { id: "sproto-coop-battle", live: true, wallet: true, mature: false, seats: 4, trust: "verified", relic: "marina_anchor", prefix: "COOP" },
    { id: "sproto-open-world", live: true, wallet: false, mature: false, seats: 1, trust: "reported", relic: "", prefix: "WORLD" },
    { id: "sproto-racer", live: true, wallet: false, mature: false, seats: 6, trust: "verified", relic: "", prefix: "RACER" },
  ];

  /** Every board but `meta`, which belongs to no game (leaderboard.ts). */
  export var BOARDS: Board[] = [
    { id: "hpos10i_act_time", game: "hpos10i", live: true, mode: "asc", server: false, feedsMeta: true },
    { id: "nobu_trial_time", game: "nobu", live: true, mode: "asc", server: false, feedsMeta: true },
    { id: "pb_total_xp", game: "peoples-bitcoin", live: true, mode: "desc", server: false, feedsMeta: true },
    { id: "sproto_wins", game: "sproto", live: true, mode: "incr", server: true, feedsMeta: true },
    { id: "fighter_rating", game: "sproto-fighter", live: true, mode: "desc", server: true, feedsMeta: false },
    { id: "shooter_story_clear_ms_v1", game: "sproto-shooter", live: false, mode: "", server: true, feedsMeta: false },
    { id: "coop_stage_clear_ms_v1", game: "sproto-coop-battle", live: true, mode: "asc", server: true, feedsMeta: false },
  ];
}
