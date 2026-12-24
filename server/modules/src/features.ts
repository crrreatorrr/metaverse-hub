// The features this server has, as profile.get tells the SDK (docs/contracts/registry-sdk-touch.md §3).
// Each area adds its own at the top level of its own file:
//
//   HubFeatures.add("identity.v1");
//   HubFeatures.add("friends.v1", "social_friends");  // listed only while that flag is on for the caller
//   HubFeatures.add("party.v1", "social_party", "social_friends");  // listed only while both are on
//
// The list only shows or hides menus. An RPC behind a flag checks the same flag for the same user.

namespace HubFeatures {
  var NAME_RE = /^[a-z][a-z0-9_]*\.v[0-9]+$/;
  var FLAG_RE = /^[a-z][a-z0-9_]*$/;
  var added: { name: string; flags: string[] }[] = [];

  /** At the top level of the area's file. `flags` are game.server_flags keys, and all of them have to be on. */
  export function add(name: string, ...flags: string[]): void {
    if (!NAME_RE.test(name)) throw new Error("bad feature name " + name);
    for (var i = 0; i < added.length; i++) {
      if (added[i].name === name) throw new Error("feature added twice " + name);
    }
    // A flag that is not set yet (its line has not run) must not turn into "listed for everyone".
    for (var f = 0; f < flags.length; f++) if (!FLAG_RE.test(String(flags[f] || ""))) throw new Error("bad flag for feature " + name);
    added.push({ name: name, flags: flags });
  }

  /** In the order they were added, without those whose flag is off for this user. An unreadable flag is off. */
  export function list(nk: nkruntime.Nakama, userId: string, logger: nkruntime.Logger): string[] {
    var names: string[] = [];
    for (var i = 0; i < added.length; i++) {
      var on = true;
      for (var f = 0; on && f < added[i].flags.length; f++) on = Flags.on(nk, added[i].flags[f], userId, logger);
      if (on) names.push(added[i].name);
    }
    return names;
  }
}
