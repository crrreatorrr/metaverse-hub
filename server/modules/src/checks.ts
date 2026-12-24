// Checked results (docs/contracts/result-checks.md): a finished online match is stored with the inputs the
// hub saw, the check worker (a program next to Nakama) plays it again, and its answer comes back here.
// Migration 0094.
//
// Nothing here stands in the way of a game: what a match pays at its end it pays without waiting, and with
// the flags off or the worker stopped every game is as it was.
//
// A row's way: waiting → claimed → settling → passed. Or not_confirmed (the replay says something else), or
// unchecked (three tries, or 14 days, without an answer).
HubSchema.register({
  id: "0094_result_check",
  statements: [
    // As in 0091: here the wait would be for game.game_ref, which result_check refers to.
    "SET LOCAL lock_timeout = '10s'",
    `CREATE TABLE IF NOT EXISTS game.result_check (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id text NOT NULL REFERENCES game.game_ref (id),
  match_id text NOT NULL,
  sim text NOT NULL,
  player_a uuid,              -- seat 0. null: a deleted account
  player_b uuid,              -- seat 1
  title_a boolean NOT NULL,   -- this seat can earn the game's title with this match
  title_b boolean NOT NULL,
  said json NOT NULL,         -- what the two pages reported, by seat
  record json,                -- json and not jsonb: it is only handed on, never read here
  state text NOT NULL DEFAULT 'waiting'
    CHECK (state IN ('waiting', 'claimed', 'settling', 'passed', 'not_confirmed', 'unchecked')),
  tries integer NOT NULL DEFAULT 0,
  no_file boolean NOT NULL DEFAULT false,  -- the worker's last answer: there is no check file for sim yet
  due_at timestamptz NOT NULL DEFAULT now(),
  lease text,                 -- stays after the answer, so that the same answer sent twice is recognised
  lease_until timestamptz,
  worker text,
  winner_seat integer CHECK (winner_seat IN (0, 1)),
  ticks integer,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  checked_at timestamptz,
  UNIQUE (game_id, match_id),
  CHECK (record IS NOT NULL OR state NOT IN ('waiting', 'claimed'))
)`,
    `CREATE INDEX IF NOT EXISTS result_check_due ON game.result_check (due_at) WHERE state IN ('waiting', 'claimed', 'settling')`,
    `CREATE INDEX IF NOT EXISTS result_check_player_a ON game.result_check (player_a, created_at)`,
    `CREATE INDEX IF NOT EXISTS result_check_player_b ON game.result_check (player_b, created_at)`,
    `INSERT INTO game.maint_sweep (name, ran_at) VALUES ('result_check', now()) ON CONFLICT (name) DO NOTHING`,
    `INSERT INTO game.server_flags (key, state) VALUES
  ('check_duel', 'off'), ('check_arcade', 'off'), ('check_pays', 'off')
ON CONFLICT (key) DO NOTHING`,
    // The two limits are not exact: matches that end in the same moment do not see each other's row. Matches that
    // wait for a check file take no place among the 1000, or one version without a file would keep out all others.
    // check_done has limits of their own for them.
    `CREATE OR REPLACE FUNCTION game.check_add(
  p_game text, p_match text, p_sim text, p_a uuid, p_b uuid, p_title_a boolean, p_title_b boolean, p_said text, p_record text
) RETURNS text LANGUAGE plpgsql AS $fn$
BEGIN
  IF (SELECT count(*) FROM game.result_check WHERE state IN ('waiting', 'claimed') AND NOT no_file) >= 1000 THEN
    RETURN 'queue_full';
  END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(ARRAY[p_a, p_b]) AS u (id)
    WHERE (SELECT count(*) FROM game.result_check c
      WHERE (c.player_a = u.id OR c.player_b = u.id) AND c.created_at > now() - interval '1 day') >= 40
  ) THEN
    RETURN 'account_limit';
  END IF;
  INSERT INTO game.result_check (game_id, match_id, sim, player_a, player_b, title_a, title_b, said, record)
  VALUES (p_game, p_match, p_sim, p_a, p_b, p_title_a, p_title_b, p_said::json, p_record::json)
  ON CONFLICT (game_id, match_id) DO NOTHING;
  RETURN 'stored';
END;
$fn$`,
    // The whole answer of check.claim, so that the module never takes a record apart. A row whose worker went away
    // without an answer comes alone: if that row was the reason, it uses up its own tries and no others. The
    // heartbeat comes last: two workers wait for each other there, and until then each takes its own rows.
    `CREATE OR REPLACE FUNCTION game.check_claim(p_worker text, p_limit integer)
RETURNS json LANGUAGE plpgsql AS $fn$
DECLARE
  v_rows json;
BEGIN
  -- The third try, and no answer to it.
  UPDATE game.result_check SET state = 'unchecked', lease = NULL, reason = COALESCE(reason, 'no_answer'), checked_at = now()
  WHERE id IN (SELECT id FROM game.result_check
    WHERE state = 'claimed' AND lease_until < now() AND tries >= 3 FOR UPDATE SKIP LOCKED);
  WITH lost AS (
    SELECT id FROM game.result_check
    WHERE state = 'claimed' AND lease_until < now() AND tries < 3 AND created_at > now() - interval '14 days'
    ORDER BY due_at
    LIMIT 1
    FOR UPDATE SKIP LOCKED
  ), waiting AS (
    SELECT id FROM game.result_check
    WHERE state = 'waiting' AND due_at <= now() AND created_at > now() - interval '14 days' AND NOT EXISTS (SELECT 1 FROM lost)
    ORDER BY due_at
    LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  ), due AS (
    SELECT id FROM lost UNION ALL SELECT id FROM waiting
  ), taken AS (
    UPDATE game.result_check c SET state = 'claimed', tries = c.tries + 1, worker = p_worker,
      lease = gen_random_uuid()::text, lease_until = now() + interval '2 minutes'
    FROM due WHERE c.id = due.id
    RETURNING c.*
  )
  SELECT json_agg(json_build_object('id', id, 'lease', lease, 'game', game_id, 'sim', sim, 'record', record) ORDER BY due_at)
  INTO v_rows FROM taken;
  INSERT INTO game.maint_sweep (name, ran_at) VALUES ('check_worker', now())
  ON CONFLICT (name) DO UPDATE SET ran_at = now();
  RETURN json_build_object('rows', COALESCE(v_rows, '[]'::json));
END;
$fn$`,
    // 'lease_lost': somebody else has the row by now, or there is none. Otherwise the state after the answer. The
    // same answer once more finds the row no longer claimed and changes nothing.
    // At most 10 matches of an account and 200 of a game wait for a check file. One more ends here, without its
    // record. Those that wait already keep their place when the worker asks for them again.
    `CREATE OR REPLACE FUNCTION game.check_done(
  p_id uuid, p_lease text, p_outcome text, p_winner integer, p_ticks integer, p_reason text
) RETURNS text LANGUAGE plpgsql AS $fn$
DECLARE
  v_row record;
  v_state text;
  v_full boolean := false;
BEGIN
  SELECT state, tries, game_id, player_a, player_b INTO v_row FROM game.result_check WHERE id = p_id AND lease = p_lease FOR UPDATE;
  IF NOT FOUND THEN RETURN 'lease_lost'; END IF;
  IF v_row.state <> 'claimed' THEN RETURN v_row.state; END IF;
  IF p_outcome = 'no_file' THEN
    SELECT count(*) FILTER (WHERE game_id = v_row.game_id) >= 200
      OR count(*) FILTER (WHERE v_row.player_a IN (player_a, player_b)) >= 10
      OR count(*) FILTER (WHERE v_row.player_b IN (player_a, player_b)) >= 10
    INTO v_full FROM game.result_check WHERE state IN ('waiting', 'claimed') AND no_file AND id <> p_id;
  END IF;
  v_state := CASE p_outcome
    WHEN 'passed' THEN 'settling'
    WHEN 'not_confirmed' THEN 'not_confirmed'
    WHEN 'no_file' THEN CASE WHEN v_full THEN 'unchecked' ELSE 'waiting' END
    ELSE CASE WHEN v_row.tries >= 3 THEN 'unchecked' ELSE 'waiting' END
  END;
  UPDATE game.result_check SET
    state = v_state,
    reason = NULLIF(p_reason, ''),
    winner_seat = CASE WHEN v_state IN ('settling', 'not_confirmed') THEN p_winner END,
    ticks = CASE WHEN v_state IN ('settling', 'not_confirmed') THEN p_ticks END,
    checked_at = CASE WHEN v_state <> 'waiting' THEN now() END,
    record = CASE WHEN v_state <> 'settling' AND NOT v_full THEN record END,
    no_file = p_outcome = 'no_file',
    -- A game version without a file was not a try.
    tries = CASE WHEN p_outcome = 'no_file' THEN tries - 1 ELSE tries END,
    due_at = now() + CASE WHEN p_outcome = 'no_file' THEN interval '1 hour' ELSE interval '1 minute' END
  WHERE id = p_id;
  RETURN v_state;
END;
$fn$`,
    "SET LOCAL lock_timeout = DEFAULT",
  ],
});

namespace HubChecks {
  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  /** The worker makes a file name of it: check/<sim>.js. */
  var SIM = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
  var OUTCOMES = ["passed", "not_confirmed", "no_file", "retry"];
  var MAX_ROWS = 5;
  var MAX_INT = 2147483647;

  /** Whether a confirmed match gives anything. Off: it is only counted. */
  export var PAYS_FLAG = "check_pays";

  /** By registry id. Sproto Duel's is `sproto`. `max`: the longest record, as text. */
  var GAMES: { [game: string]: { flag: string; max: number } } = {
    "sproto": { flag: "check_duel", max: 512 * 1024 },
    "sproto-arcade": { flag: "check_arcade", max: 64 * 1024 },
  };

  type Json = { [key: string]: unknown };

  /** What this area needs of HubInventory. */
  export interface Inventory {
    mayWin(nk: nkruntime.Nakama, logger: nkruntime.Logger, userId: string): boolean;
    award(nk: nkruntime.Nakama, logger: nkruntime.Logger, who: { userId: string; game: string }, eventId: string, data: Json, key: string): { error?: string };
  }

  export interface Title {
    itemId: string;
    /** `srv.…`, with a rule in server/data/items.json that matches `{ "checked": true }`. */
    eventId: string;
    to: "winner" | "both";
    inventory: Inventory;
  }

  export interface Match {
    /** Registry id. */
    game: string;
    /** One row per match and game: a second call with the same id changes nothing. */
    matchId: string;
    sim: string;
    /** By seat. */
    players: string[];
    /** By seat: may this seat earn the title with this match? */
    title: boolean[];
    /** What the pages reported, by seat. No ids and no names. */
    said: Json;
    /** All that the game's check file needs. No ids and no names: the row alone says who played. */
    record: Json;
  }

  var titles: { [game: string]: Title } = {};

  /** The title a confirmed match of this game gives. At the top level of the game's own file. */
  export function setTitle(game: string, title: Title): void {
    if (!has(GAMES, game) || has(titles, game)) throw new Error("no checks, or a second title, for " + game);
    titles[game] = title;
  }

  function has(map: object, key: string): boolean {
    return Object.prototype.hasOwnProperty.call(map, key);
  }

  // ---------------------------------------------------------------- a finished match

  /**
   * Is a match of these two to be recorded? The flag is on for one of them, and one of them has an account:
   * guests win no items, and the limit per account means little for them.
   */
  export function wanted(nk: nkruntime.Nakama, logger: nkruntime.Logger, game: string, players: string[]): boolean {
    if (!has(GAMES, game) || players.length !== 2 || !UUID.test(players[0]) || !UUID.test(players[1])) return false;
    var flag = GAMES[game].flag;
    if (!Flags.on(nk, flag, players[0], logger) && !Flags.on(nk, flag, players[1], logger)) return false;
    return !HubChat.isGuest(nk, logger, players[0]) || !HubChat.isGuest(nk, logger, players[1]);
  }

  /** Stores a finished match for the worker. True: it is stored. Never throws, and false changes nothing for the players. */
  export function add(nk: nkruntime.Nakama, logger: nkruntime.Logger, match: Match): boolean {
    var why = "";
    try {
      if (!wanted(nk, logger, match.game, match.players)) return false;
      var said = JSON.stringify(match.said);
      var record = JSON.stringify(match.record);
      if (!match.matchId || !SIM.test(match.sim) || match.title.length !== 2) why = "not a whole match";
      else if (record.length > GAMES[match.game].max) why = "record of " + record.length + " characters";
      else if (names(said, match.players) || names(record, match.players)) why = "a player's id in the record";
      else {
        var rows = nk.sqlQuery(
          "SELECT game.check_add($1::text, $2::text, $3::text, $4::uuid, $5::uuid, $6::boolean, $7::boolean, $8::text, $9::text) AS result",
          [match.game, match.matchId, match.sim, match.players[0], match.players[1], match.title[0], match.title[1], said, record],
        );
        why = rows && rows.length ? String(rows[0].result) : "no answer";
        if (why === "stored") return true;
      }
    } catch (e) {
      why = String(e);
    }
    logger.warn("result check: " + match.game + " " + match.matchId + " not recorded: " + why.substring(0, 300));
    return false;
  }

  /** Deleting an account clears the two columns of the row, so an id may stand nowhere else in it. */
  function names(text: string, players: string[]): boolean {
    return text.indexOf(players[0]) >= 0 || text.indexOf(players[1]) >= 0;
  }

  // ---------------------------------------------------------------- the worker's two calls

  /** They carry the HTTP key and no user, as maint.* does. Caddy also answers 404 for them. */
  function fromWorker(ctx: nkruntime.Context): boolean {
    return !ctx.userId;
  }

  /** check.claim { worker, limit } → { rows: [{ id, lease, game, sim, record }] }. Each call is also the worker's heartbeat. */
  export function claim(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    if (!fromWorker(ctx)) return HubRpc.fail("unauthorized", "Server only");
    var body = HubRpc.parse(payload);
    var worker = HubRpc.text(body, "worker").replace(/[^\x20-\x7e]/g, "?").substring(0, 64);
    var limit = body.limit;
    if (!worker || typeof limit !== "number" || Math.floor(limit) !== limit || limit < 1 || limit > MAX_ROWS) throw new Error("bad_json");
    settle(nk, logger, null);
    var rows = nk.sqlQuery("SELECT game.check_claim($1::text, $2::integer)::text AS result", [worker, limit]);
    if (!rows || !rows.length || typeof rows[0].result !== "string") throw new Error("empty_result");
    return rows[0].result;
  }

  /** check.done { id, lease, outcome, winnerSeat, ticks, reason } → { ok: true } or { ok: false, error: "lease_lost" }. */
  export function done(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    if (!fromWorker(ctx)) return HubRpc.fail("unauthorized", "Server only");
    var body = HubRpc.parse(payload);
    var id = HubRpc.text(body, "id");
    var lease = HubRpc.text(body, "lease");
    var outcome = HubRpc.text(body, "outcome");
    var winner = body.winnerSeat === undefined ? null : body.winnerSeat;
    var ticks = body.ticks === undefined ? 0 : body.ticks;
    if (!UUID.test(id) || !lease || OUTCOMES.indexOf(outcome) < 0) throw new Error("bad_json");
    if (winner !== null && winner !== 0 && winner !== 1) throw new Error("bad_json");
    if (typeof ticks !== "number" || !(ticks >= 0 && ticks <= MAX_INT)) throw new Error("bad_json");
    var reason = HubRpc.text(body, "reason").toLowerCase().replace(/[^a-z0-9_]+/g, "_").substring(0, 40);
    var rows = UUID.test(lease)
      ? nk.sqlQuery("SELECT game.check_done($1::uuid, $2::text, $3::text, $4::integer, $5::integer, $6::text) AS result", [id, lease, outcome, winner, Math.floor(ticks), reason])
      : [{ result: "lease_lost" }];
    if (!rows || !rows.length) throw new Error("empty_result");
    if (rows[0].result === "lease_lost") return JSON.stringify({ ok: false, error: "lease_lost" });
    if (rows[0].result === "settling") settle(nk, logger, id);
    return JSON.stringify({ ok: true });
  }

  // ---------------------------------------------------------------- what a confirmed match gives

  interface Confirmed {
    id: string;
    game: string;
    matchId: string;
    players: (string | null)[];
    title: boolean[];
    winnerSeat: number | null;
    /** Confirmed more than a day ago. */
    late: boolean;
  }

  var DUE_SQL = [
    "UPDATE game.result_check c SET due_at = now() + interval '5 minutes'",
    "WHERE c.id IN (SELECT id FROM game.result_check WHERE state = 'settling'",
    "    AND CASE WHEN $1::uuid IS NULL THEN due_at <= now() ELSE id = $1::uuid END",
    "  ORDER BY due_at LIMIT 5 FOR UPDATE SKIP LOCKED)",
    "RETURNING json_build_object('id', c.id, 'game', c.game_id, 'matchId', c.match_id, 'players', json_build_array(c.player_a, c.player_b),",
    "  'title', json_build_array(c.title_a, c.title_b), 'winnerSeat', c.winner_seat, 'late', c.checked_at < now() - interval '1 day')::text AS result",
  ].join("\n");

  /**
   * Gives what a confirmed match gives, and only then marks the row. When the hub stops in between, or an
   * account cannot be read, the row stays `settling` and the next check.claim tries again: the key is the
   * same, so nobody gets a thing twice. After a day it gives up and says in the log who is missing what.
   * `id`: only this row. Never throws: the worker's own call has nothing to do with it.
   */
  function settle(nk: nkruntime.Nakama, logger: nkruntime.Logger, id: string | null): void {
    try {
      var rows = nk.sqlQuery(DUE_SQL, [id]) || [];
      for (var i = 0; i < rows.length; i++) {
        var row = JSON.parse(String(rows[i].result)) as Confirmed;
        var missing = giveTitle(nk, logger, row);
        if (missing.length && !row.late) continue;
        if (missing.length) logger.error("result check " + row.id + ": " + titles[row.game].itemId + " not given after a day to " + missing.join(", "));
        nk.sqlExec(
          "UPDATE game.result_check SET state = 'passed', reason = CASE WHEN $2::boolean THEN 'title_not_given' ELSE reason END WHERE id = $1::uuid AND state = 'settling'",
          [row.id, missing.length > 0],
        );
      }
    } catch (e) {
      logger.error("result check: settling failed, the next claim repeats it: " + String(e));
    }
  }

  /** Returns the accounts that should have got the title and did not. */
  function giveTitle(nk: nkruntime.Nakama, logger: nkruntime.Logger, row: Confirmed): string[] {
    var missing: string[] = [];
    if (!has(titles, row.game)) return missing;
    var title = titles[row.game];
    var key = "srv:" + title.itemId + ":" + nk.sha256Hash(row.matchId).substring(0, 16);
    for (var seat = 0; seat < row.players.length; seat++) {
      var userId = row.players[seat];
      if (!userId || !row.title[seat] || (title.to === "winner" && seat !== row.winnerSeat)) continue;
      try {
        if (!pays(nk, logger, userId) || !title.inventory.mayWin(nk, logger, userId)) continue;
        if (title.inventory.award(nk, logger, { userId: userId, game: row.game }, title.eventId, { checked: true }, key).error) missing.push(userId);
      } catch (e) {
        logger.warn("result check " + row.id + ": " + title.itemId + " for " + userId + " has to wait: " + String(e));
        missing.push(userId);
      }
    }
    return missing;
  }

  /** Throws when the flag cannot be read: taken as off, the title would be lost for good. */
  function pays(nk: nkruntime.Nakama, logger: nkruntime.Logger, userId: string): boolean {
    if (Flags.on(nk, PAYS_FLAG, userId, logger)) return true;
    if (Flags.on(nk, PAYS_FLAG, userId, logger, { onReadError: true })) throw new Error(PAYS_FLAG + " could not be read");
    return false;
  }

  // ---------------------------------------------------------------- the clean-up

  /**
   * Once an hour, from portal.enter, so also when no worker runs: records go after 14 days (a confirmed one is
   * gone at once), rows after 30. Never in the way of the player who triggers it.
   */
  export function sweep(nk: nkruntime.Nakama, logger: nkruntime.Logger): void {
    try {
      var claimed = nk.sqlQuery(
        "UPDATE game.maint_sweep SET ran_at = now() WHERE name = 'result_check' AND ran_at < now() - interval '1 hour' RETURNING name",
        [],
      );
      if (!claimed || !claimed.length) return;
      nk.sqlExec([
        "UPDATE game.result_check SET record = NULL, checked_at = COALESCE(checked_at, now()),",
        "  reason = CASE WHEN state IN ('waiting', 'claimed') THEN COALESCE(reason, 'too_old') ELSE reason END,",
        "  state = CASE WHEN state IN ('waiting', 'claimed') THEN 'unchecked' ELSE state END",
        "WHERE record IS NOT NULL AND created_at < now() - interval '14 days'",
      ].join("\n"), []);
      // A row that still owes a title stays until settle() is done with it.
      nk.sqlExec("DELETE FROM game.result_check WHERE created_at < now() - interval '30 days' AND state <> 'settling'", []);
    } catch (e) {
      logger.error("result check clean-up failed " + String(e));
    }
  }

  /** A deleted account: the row stays for the other player, without this one. Safe to run again. */
  export function erase(nk: nkruntime.Nakama, userId: string): void {
    nk.sqlExec(
      "UPDATE game.result_check SET player_a = NULLIF(player_a, $1::uuid), player_b = NULLIF(player_b, $1::uuid) WHERE player_a = $1::uuid OR player_b = $1::uuid",
      [userId],
    );
  }
}
