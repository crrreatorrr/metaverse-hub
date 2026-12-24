// Realtime routing and scope checks. Nakama allows one matchmaker hook, so
// main.ts registers hubMatchmakerMatched, which routes here by
// matches[0].properties.game through the HubGames registry (Contract C4).
namespace HubRt {
  function scopeOf(ctx: nkruntime.Context): string {
    return ctx.vars && ctx.vars.scope ? ctx.vars.scope : "";
  }

  /** Every entry must share properties.game; mixed or unknown games create nothing. */
  export function onMatched(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, matches: nkruntime.MatchmakerResult[]): string | void {
    if (!matches || !matches.length) return undefined;
    var game = String(matches[0].properties && matches[0].properties["game"] !== undefined ? matches[0].properties["game"] : "");
    for (var i = 1; i < matches.length; i++) {
      var other = String(matches[i].properties && matches[i].properties["game"] !== undefined ? matches[i].properties["game"] : "");
      if (other !== game) {
        logger.warn("matchmaker mixed games " + game + " / " + other);
        return undefined;
      }
    }
    var fn = HubGames.matchmakerFor(game);
    if (!fn) {
      logger.warn("matchmaker no game " + game);
      return undefined;
    }
    return fn(ctx, logger, nk, matches);
  }

  /**
   * Game scope: properties.game must equal ctx.vars.game. Hub scope: only games
   * registered with hubScope (Sproto Fighter). Anything else is rejected.
   */
  export function beforeMatchmakerAdd(ctx: nkruntime.Context, _logger: nkruntime.Logger, _nk: nkruntime.Nakama, envelope: nkruntime.Envelope): nkruntime.Envelope {
    var add = envelope.matchmakerAdd;
    if (!add || !ctx.userId) throw new Error("wrong_scope");
    var props = add.stringProperties || {};
    var target = typeof props.game === "string" ? props.game : "";
    var scope = scopeOf(ctx);
    var game = ctx.vars && ctx.vars.game ? ctx.vars.game : "";
    if (!target) throw new Error("bad_game");
    if (scope === "game" && game !== target) throw new Error("wrong_game");
    if (!HubGames.matchmakingAllowed(scope, game, target)) {
      _logger.warn("matchmaker denied scope " + scope + " game " + game + " target " + target + " registered " + (HubGames.matchmakerFor(target) ? "yes" : "no"));
      throw new Error("wrong_scope");
    }
    add.query = scopedQuery(add.query, target);
    envelope.matchmakerAdd = add;
    return envelope;
  }

  /**
   * The query picks which other tickets this one pulls in, so it must require the ticket's own
   * game. A query that already has the exact `+properties.game:<target>` term stays as sent (trimmed); '*'
   * or an empty query becomes that term; anything else gets the term in front.
   * The term counts as the first one, or anywhere in a query of plain characters: a quoted or escaped text is one
   * value to Nakama, whatever stands in it, and only a space, a tab or a line end separates terms.
   */
  function scopedQuery(query: unknown, target: string): string {
    if (!/^[a-z0-9-]+$/.test(target)) throw new Error("bad_game");
    var required = "+properties.game:" + target;
    var raw = typeof query === "string" ? query.trim() : "";
    if (raw === "" || raw === "*") return required;
    var terms = raw.split(/[ \t\r\n]+/);
    var plain = /^[A-Za-z0-9_.:+\-*<>= \t\r\n]*$/.test(raw);
    if (terms[0] === required || (plain && terms.indexOf(required) > 0)) return raw;
    return required + " " + raw;
  }

  /** Only authoritative matches exist; clients cannot create relayed ones. */
  export function beforeMatchCreate(_ctx: nkruntime.Context, _logger: nkruntime.Logger, _nk: nkruntime.Nakama, _envelope: nkruntime.Envelope): nkruntime.Envelope {
    throw new Error("match_create_disabled");
  }
}
