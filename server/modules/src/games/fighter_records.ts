// Sproto Fighter: a player's own online record (docs/sproto-online-duels.md, Records).
//
// One row for every duel that ended with a winner or a draw, written by one SQL function once per
// match id. sproto_duel.ts calls `write` when it closes a duel. A rated duel is written together with the
// two ratings instead (fighter_ranked.ts). A cancelled duel has no row, and neither has one without a
// result: both players gone, or no result in time.
//
// Rows are kept when an account is deleted, as win_record is (docs/contracts/sign-in-import.md §4.10).
// They hold account ids and no names: a name is read from `users` when somebody looks at the list.
namespace FighterRecords {
  /** The reasons that are a result (SprotoDuel's close). */
  export var RESULTS = ["verified", "draw", "time_up", "forfeit"];
  /** Duels in the list behind the totals. */
  export var LAST = 10;
  var READS_PER_MINUTE = 30;
  var NAME_MAX = 32;

  /**
   * The row of a duel that is over: the winner, or null for a draw. Never throws: a record that cannot be
   * written changes neither the result nor a wager.
   */
  export function write(nk: nkruntime.Nakama, logger: nkruntime.Logger, matchId: string, state: SprotoDuel.DuelState, winnerSeat: number | null, reason: string): void {
    if (RESULTS.indexOf(reason) < 0) return;
    try {
      var a = state.players[0], b = state.players[1];
      nk.sqlQuery(
        "SELECT game.fighter_duel_record($1::text, $2::uuid, $3::uuid, $4::uuid, $5::text, $6::text, $7::text, $8::text, $9::integer)::text AS result",
        [matchId, a, b, winnerSeat === null ? null : state.players[winnerSeat], reason, state.ranked ? "ranked" : state.wager ? "wager" : state.room ? "room" : "quick",
          state.hello[a].fighter, state.hello[b].fighter, state.simFrame],
      );
    } catch (e) {
      logger.error("sproto duel " + matchId + " record not written: " + String(e));
    }
  }

  /**
   * A refusal for a session that is not Fighter's, or "". Fighter plays on the hub login and on its own
   * game session, the same two that may use its matchmaker.
   */
  export function refuse(ctx: nkruntime.Context): string {
    if (!ctx.userId) return HubRpc.fail("unauthorized", "Sign in first");
    var game = ctx.vars && ctx.vars.game ? ctx.vars.game : "";
    if (!HubGames.matchmakingAllowed(HubRpc.scopeOf(ctx), game, SprotoDuel.GAME_ID)) return HubRpc.fail("wrong_scope", "Not a Sproto Fighter session");
    return "";
  }

  var READ_SQL =
    "WITH mine AS ("
    + " SELECT match_id, ended_at, winner, reason, mode, frames, player_b AS other, fighter_a AS own_fighter, fighter_b AS other_fighter"
    + " FROM game.fighter_duel WHERE player_a = $1::uuid"
    + " UNION ALL"
    + " SELECT match_id, ended_at, winner, reason, mode, frames, player_a, fighter_b, fighter_a"
    + " FROM game.fighter_duel WHERE player_b = $1::uuid"
    + "), last AS ("
    + " SELECT m.*, u.username FROM (SELECT * FROM mine ORDER BY ended_at DESC, match_id LIMIT $2::integer) m LEFT JOIN users u ON u.id = m.other"
    + ") SELECT json_build_object("
    + "'wins', (SELECT count(*) FROM mine WHERE winner = $1::uuid),"
    + "'losses', (SELECT count(*) FROM mine WHERE winner <> $1::uuid),"
    + "'draws', (SELECT count(*) FROM mine WHERE winner IS NULL),"
    + "'last', (SELECT COALESCE(json_agg(json_build_object("
    + "'result', CASE WHEN winner IS NULL THEN 'draw' WHEN winner = $1::uuid THEN 'win' ELSE 'loss' END,"
    + "'reason', reason, 'mode', mode, 'opponent', username, 'fighter', own_fighter, 'opponentFighter', other_fighter,"
    + "'seconds', round(frames / 60.0), 'at', floor(extract(epoch FROM ended_at) * 1000)"
    + ") ORDER BY ended_at DESC, match_id), '[]'::json) FROM last)"
    + ")::text AS result";

  /**
   * `fighter.record`: the caller's wins, losses, draws and last duels, newest first. The account is the
   * session's. Nothing in the request can name another one.
   */
  export function rpcRecord(ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama, _payload: string): string {
    var refused = refuse(ctx);
    if (refused) return refused;
    if (!HubRealtimeRpc.allow(nk, "fighter:record:" + ctx.userId, READS_PER_MINUTE, 60000, Date.now())) return HubRpc.fail("rate_limited", "Too many reads");
    var record = HubRpc.queryJson(nk, READ_SQL, [ctx.userId, LAST]) as { last: { opponent: string | null }[] };
    // An opponent whose account is gone has no name.
    for (var i = 0; i < record.last.length; i++) record.last[i].opponent = HubMatch.cleanName(record.last[i].opponent || "", NAME_MAX);
    return JSON.stringify(record);
  }
}

function rpcFighterRecord(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return HubRpc.guard(FighterRecords.rpcRecord, ctx, logger, nk, payload);
}

HubSchema.register({
  id: "0095_fighter_duel",
  statements: [
    `CREATE TABLE IF NOT EXISTS game.fighter_duel (
      match_id text PRIMARY KEY,
      player_a uuid NOT NULL,
      player_b uuid NOT NULL,
      winner uuid,
      reason text NOT NULL,
      mode text NOT NULL,
      fighter_a text NOT NULL,
      fighter_b text NOT NULL,
      frames integer NOT NULL,
      ended_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT fighter_duel_players CHECK (player_a <> player_b),
      CONSTRAINT fighter_duel_winner CHECK (winner IS NULL OR winner = player_a OR winner = player_b),
      CONSTRAINT fighter_duel_mode CHECK (mode IN ('quick', 'room', 'wager')),
      CONSTRAINT fighter_duel_frames CHECK (frames >= 0)
    )`,
    "CREATE INDEX IF NOT EXISTS fighter_duel_a ON game.fighter_duel (player_a, ended_at DESC)",
    "CREATE INDEX IF NOT EXISTS fighter_duel_b ON game.fighter_duel (player_b, ended_at DESC)",
    // The only writer of the table. The first call for a match id counts; a repeat changes nothing.
    `CREATE OR REPLACE FUNCTION game.fighter_duel_record(
       p_match_id text, p_a uuid, p_b uuid, p_winner uuid, p_reason text, p_mode text, p_fighter_a text, p_fighter_b text, p_frames integer
     ) RETURNS jsonb LANGUAGE plpgsql AS $fn$
     BEGIN
       INSERT INTO game.fighter_duel (match_id, player_a, player_b, winner, reason, mode, fighter_a, fighter_b, frames)
       VALUES (p_match_id, p_a, p_b, p_winner, p_reason, p_mode, p_fighter_a, p_fighter_b, p_frames)
       ON CONFLICT (match_id) DO NOTHING;
       RETURN jsonb_build_object('recorded', FOUND);
     END;
     $fn$`,
  ],
});
