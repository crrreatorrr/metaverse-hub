// Sproto Fighter characters that other games' Relics unlock. This is the server's one copy of the
// rule in Sproto-Fighter's src/hub/roster.ts (RELIC_FIGHTERS, RELIC_ALTERNATIVES, ALL_FOUR_RELICS):
// change both together. Every other fighter is recruited in the campaign, which only the browser
// records, so the hub does not check those.
namespace FighterRelics {
  /** Fighter -> what its player must own: one Relic from every inner list. */
  export var NEEDS: { [fighter: string]: string[][] } = {
    sproto2616: [["hpos10i_core"]], // Sun God
    sproto3215: [["genesis_shard"]], // Captain Green
    sproto3152: [["cones_tip", "breakwater_coin"]], // Pissing Sproto: the Coin gives what Cone's Tip gives
    captain: [["tinubu_crown"]], // Yelnacio Globulous
    sproto1870: [["hpos10i_core"], ["genesis_shard"], ["cones_tip"], ["tinubu_crown"]], // Error 333: all four, no stand-ins
  };

  /** May this account play `fighter`? Reads Relics only for a fighter that needs one; a failed read throws. */
  export function allowed(nk: nkruntime.Nakama, userId: string, fighter: string): boolean {
    if (!Object.prototype.hasOwnProperty.call(NEEDS, fighter)) return true;
    var owned = HubRpc.relicIds(nk, userId);
    return NEEDS[fighter].every(function (anyOf) {
      return anyOf.some(function (relic) { return owned.indexOf(relic) >= 0; });
    });
  }
}
