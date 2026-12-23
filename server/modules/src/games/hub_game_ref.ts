// game.game_ref and game.board_ref (migration 0090): the ids the database accepts. Until 0090 every new
// game rewrote the same id list in five CHECKs and three functions. Now a new game is a row, and
// GameRef.sync adds it at boot from registry/games.json (GameRegistry). The hub's own file; it sits in
// games/ only so it registers through HubSchema.register like the other numbered files.
//
// A game with a Relic, Tickets or items still needs a migration (docs/CONTRACTS.md, section 4): its rules
// are rows, and relic_claim_known and relic_claim_pending_known list every Relic. GameRef.sync runs after
// all migrations, so a migration that writes a row for a new game or board first inserts the id into
// game.game_ref or game.board_ref itself.
//
// 0090 changes no stored row, and players can do exactly what they could before:
// - The rows below are frozen: the registry on the day of 0090, plus the board `meta`, which belongs to
//   no game. Later games and boards come from GameRef.sync, never from an edit here.
// - Five CHECKs become foreign keys under the same names, so an older migration that is replayed still
//   finds its constraint by name. NOT VALID skips the table scan under the lock: the CHECK had already
//   proved every stored row, and new rows are checked either way.
// - Two of the five are wider than their CHECK: game_beaten took 8 games and item_rule 4, and now both
//   take any known game. No code or rule writes the extra ones.
// - play_lease.surface may also be 'hub', which is no game. It loses its CHECK, and
//   game.claim_play_lease, the only code that writes the column, keeps the rule.
// - claim_play_lease (0081), exchange_tickets_hub (0060) and buy_pet_tickets (0084) keep their bodies.
//   Only the id list became a lookup.
//
// The runner applies every migration in one transaction. With lock_timeout, a boot that cannot get a
// table lock within 10 s fails, leaves the database as it was, and is started again; without it every
// player's query would queue behind the waiting ALTER TABLE.
//
// The statements can run again on a database that has them (server/test/dup/migrations.ts), and are
// plain strings with a literal id because that suite reads both from this source.
HubSchema.register({
  id: "0090_game_ref",
  statements: [
    "SET LOCAL lock_timeout = '10s'",
    `CREATE TABLE IF NOT EXISTS game.game_ref (
  id text PRIMARY KEY,
  wallet boolean NOT NULL DEFAULT false,
  CONSTRAINT game_ref_id CHECK (id ~ '^[a-z0-9][a-z0-9-]{1,31}$')
)`,
    "CREATE TABLE IF NOT EXISTS game.board_ref (id text PRIMARY KEY)",
    `INSERT INTO game.game_ref (id, wallet) VALUES
  ('hpos10i', true),
  ('nobu', true),
  ('peoples-bitcoin', true),
  ('sproto', true),
  ('sproto-fighter', true),
  ('sproto-arcade', true),
  ('vcoin', false),
  ('sproto-shooter', true),
  ('sproto-coop-battle', true),
  ('sproto-open-world', false),
  ('sproto-racer', false)
ON CONFLICT (id) DO NOTHING`,
    `INSERT INTO game.board_ref (id) VALUES
  ('hpos10i_act_time'),
  ('nobu_trial_time'),
  ('pb_total_xp'),
  ('sproto_wins'),
  ('shooter_story_clear_ms_v1'),
  ('coop_stage_clear_ms_v1'),
  ('meta')
ON CONFLICT (id) DO NOTHING`,
    "ALTER TABLE game.game_session DROP CONSTRAINT IF EXISTS game_session_game",
    "ALTER TABLE game.game_session ADD CONSTRAINT game_session_game FOREIGN KEY (game_id) REFERENCES game.game_ref (id) NOT VALID",
    "ALTER TABLE game.auth_ticket DROP CONSTRAINT IF EXISTS auth_ticket_game",
    "ALTER TABLE game.auth_ticket ADD CONSTRAINT auth_ticket_game FOREIGN KEY (game_id) REFERENCES game.game_ref (id) NOT VALID",
    "ALTER TABLE game.game_beaten DROP CONSTRAINT IF EXISTS game_beaten_game",
    "ALTER TABLE game.game_beaten ADD CONSTRAINT game_beaten_game FOREIGN KEY (game_id) REFERENCES game.game_ref (id) NOT VALID",
    "ALTER TABLE game.item_rule DROP CONSTRAINT IF EXISTS item_rule_game",
    "ALTER TABLE game.item_rule ADD CONSTRAINT item_rule_game FOREIGN KEY (game_id) REFERENCES game.game_ref (id) NOT VALID",
    "ALTER TABLE game.ranked_score DROP CONSTRAINT IF EXISTS ranked_score_board",
    "ALTER TABLE game.ranked_score ADD CONSTRAINT ranked_score_board FOREIGN KEY (board_id) REFERENCES game.board_ref (id) NOT VALID",
    "ALTER TABLE game.play_lease DROP CONSTRAINT IF EXISTS play_lease_surface",
    // 0081's body. A NULL surface still passes this test and is refused by the column's NOT NULL.
    `CREATE OR REPLACE FUNCTION game.claim_play_lease(p_user_id uuid, p_surface text)
RETURNS jsonb
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_prev uuid;
  v_lease uuid;
  v_at timestamptz;
BEGIN
  IF p_surface <> 'hub' AND NOT EXISTS (SELECT 1 FROM game.game_ref WHERE id = p_surface) THEN
    RETURN jsonb_build_object('error', 'bad_surface');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('play_lease:' || p_user_id::text, 0));
  SELECT lease_id INTO v_prev
  FROM game.play_lease
  WHERE user_id = p_user_id
  FOR UPDATE;
  v_lease := gen_random_uuid();
  v_at := now();
  INSERT INTO game.play_lease (user_id, lease_id, surface, claimed_at, heartbeat_at)
  VALUES (p_user_id, v_lease, p_surface, v_at, v_at)
  ON CONFLICT (user_id) DO UPDATE
    SET lease_id = EXCLUDED.lease_id,
        surface = EXCLUDED.surface,
        claimed_at = EXCLUDED.claimed_at,
        heartbeat_at = EXCLUDED.heartbeat_at;
  RETURN jsonb_build_object(
    'ok', true,
    'leaseId', v_lease,
    'surface', p_surface,
    'claimedAt', v_at,
    'heartbeatAt', v_at,
    'previousLeaseId', v_prev,
    'superseded', v_prev IS NOT NULL,
    'heartbeatSeconds', 15,
    'ttlSeconds', 45
  );
END;
$fn$`,
    // 0060's body.
    `CREATE OR REPLACE FUNCTION game.exchange_tickets_hub(
           p_user_id uuid, p_game_id text,
           p_tickets bigint, p_idem_key text, p_req_hash text
         ) RETURNS jsonb LANGUAGE plpgsql AS $fn$
         DECLARE
           v_response jsonb;
           v_hash bytea;
           v_existing_hash bytea;
           v_day date;
           v_used bigint;
           v_room bigint;
           v_verse bigint;
           v_debit bigint;
           v_tickets bigint;
           v_wallet bigint;
           v_event uuid;
           v_receipt uuid;
         BEGIN
           IF p_game_id IS NULL OR NOT EXISTS (SELECT 1 FROM game.game_ref WHERE id = p_game_id AND wallet) THEN
             RETURN jsonb_build_object('error', 'bad_game');
           END IF;
           PERFORM pg_advisory_xact_lock(hashtextextended('economy:' || p_user_id::text, 0));
           v_hash := decode(p_req_hash, 'hex');
           SELECT response, req_hash INTO v_response, v_existing_hash
           FROM game.idempotency WHERE user_id = p_user_id AND key = p_idem_key;
           IF FOUND THEN
             IF v_existing_hash <> v_hash THEN
               RETURN jsonb_build_object('error', 'idempotency_mismatch');
             END IF;
             RETURN v_response;
           END IF;
           IF p_tickets IS NULL OR p_tickets <= 0 THEN
             RETURN jsonb_build_object('error', 'below_rate');
           END IF;
           v_verse := p_tickets / 10;
           IF v_verse <= 0 THEN
             RETURN jsonb_build_object('error', 'below_rate');
           END IF;
           v_day := (now() AT TIME ZONE 'utc')::date;
           SELECT amount INTO v_used FROM game.earn_window
           WHERE user_id = p_user_id AND bucket = 'verse:' || p_game_id AND day = v_day;
           IF NOT FOUND THEN v_used := 0; END IF;
           v_room := 50 - v_used;
           IF v_room <= 0 OR v_verse > v_room THEN
             RETURN jsonb_build_object('error', 'verse_cap', 'verseCapLeft', GREATEST(v_room, 0));
           END IF;
           v_debit := v_verse * 10;
           SELECT balance INTO v_tickets FROM game.tickets_balance
           WHERE user_id = p_user_id AND game_id = p_game_id FOR UPDATE;
           IF NOT FOUND OR v_tickets < v_debit THEN
             RETURN jsonb_build_object('error', 'insufficient_tickets');
           END IF;
           UPDATE game.tickets_balance SET balance = balance - v_debit
           WHERE user_id = p_user_id AND game_id = p_game_id
           RETURNING balance INTO v_tickets;
           INSERT INTO game.verse_wallet (user_id, balance) VALUES (p_user_id, v_verse)
           ON CONFLICT (user_id) DO UPDATE
             SET balance = game.verse_wallet.balance + EXCLUDED.balance
           RETURNING balance INTO v_wallet;
           v_event := gen_random_uuid();
           v_receipt := gen_random_uuid();
           INSERT INTO game.tickets_ledger (event_id, user_id, game_id, delta, balance_after, reason, ref_id, kind)
           VALUES (v_event, p_user_id, p_game_id, -v_debit, v_tickets, 'exchange', v_receipt, 'exchange');
           INSERT INTO game.verse_ledger (event_id, user_id, delta, balance_after, source, ref_id)
           VALUES (gen_random_uuid(), p_user_id, v_verse, v_wallet, p_game_id, v_receipt);
           INSERT INTO game.exchange_tx (receipt_id, user_id, game_id, tickets, verse, rate, idem_key)
           VALUES (v_receipt, p_user_id, p_game_id, v_debit, v_verse, '10:1', p_idem_key);
           INSERT INTO game.verse_earned (user_id, game_id, lifetime)
           VALUES (p_user_id, p_game_id, v_verse)
           ON CONFLICT (user_id, game_id) DO UPDATE
             SET lifetime = game.verse_earned.lifetime + EXCLUDED.lifetime;
           INSERT INTO game.earn_window (user_id, bucket, day, amount)
           VALUES (p_user_id, 'verse:' || p_game_id, v_day, v_verse)
           ON CONFLICT (user_id, bucket, day) DO UPDATE
             SET amount = game.earn_window.amount + EXCLUDED.amount;
           v_response := jsonb_build_object('game', p_game_id, 'verse', v_wallet, 'gained', v_verse, 'ticketsLeft', v_tickets, 'balance', v_tickets, 'receiptId', v_receipt, 'verseCapLeft', v_room - v_verse);
           INSERT INTO game.idempotency (user_id, key, rpc, req_hash, response)
           VALUES (p_user_id, p_idem_key, 'verse.exchange', v_hash, v_response);
           RETURN v_response;
         EXCEPTION WHEN unique_violation THEN
           SELECT response, req_hash INTO v_response, v_existing_hash
           FROM game.idempotency WHERE user_id = p_user_id AND key = p_idem_key;
           IF NOT FOUND THEN RAISE; END IF;
           IF v_existing_hash <> v_hash THEN
             RETURN jsonb_build_object('error', 'idempotency_mismatch');
           END IF;
           RETURN v_response;
         END;
         $fn$`,
    // 0084's body.
    `CREATE OR REPLACE FUNCTION game.buy_pet_tickets(
           p_user_id uuid, p_item_id text, p_price bigint,
           p_idem_key text, p_req_hash text
         ) RETURNS jsonb LANGUAGE plpgsql AS $fn$
         DECLARE
           v_response jsonb;
           v_hash bytea;
           v_existing_hash bytea;
           v_total bigint;
           v_left bigint;
           v_take bigint;
           v_after bigint;
           v_purchase uuid;
           r record;
         BEGIN
           PERFORM pg_advisory_xact_lock(hashtextextended('economy:' || p_user_id::text, 0));
           v_hash := decode(p_req_hash, 'hex');
           SELECT response, req_hash INTO v_response, v_existing_hash
           FROM game.idempotency WHERE user_id = p_user_id AND key = p_idem_key;
           IF FOUND THEN
             IF v_existing_hash <> v_hash THEN
               RETURN jsonb_build_object('error', 'idempotency_mismatch');
             END IF;
             RETURN v_response;
           END IF;
           IF p_item_id IS NULL OR p_item_id !~ '^pet_[a-z0-9_]{1,60}$' OR p_price IS NULL OR p_price <= 0 THEN
             RETURN jsonb_build_object('error', 'unknown_item');
           END IF;
           IF EXISTS (SELECT 1 FROM game.item_owned WHERE user_id = p_user_id AND item_id = p_item_id) THEN
             RETURN jsonb_build_object('error', 'already_owned');
           END IF;
           PERFORM 1 FROM game.tickets_balance
           WHERE user_id = p_user_id AND game_id IN (SELECT id FROM game.game_ref WHERE wallet)
           FOR UPDATE;
           SELECT COALESCE(sum(balance), 0) INTO v_total FROM game.tickets_balance
           WHERE user_id = p_user_id AND game_id IN (SELECT id FROM game.game_ref WHERE wallet);
           IF v_total < p_price THEN
             RETURN jsonb_build_object('error', 'insufficient_tickets', 'tickets', v_total);
           END IF;
           v_purchase := gen_random_uuid();
           v_left := p_price;
           FOR r IN
             SELECT game_id, balance FROM game.tickets_balance
             WHERE user_id = p_user_id AND balance > 0 AND game_id IN (SELECT id FROM game.game_ref WHERE wallet)
             ORDER BY balance DESC, game_id
           LOOP
             EXIT WHEN v_left <= 0;
             v_take := LEAST(r.balance, v_left);
             UPDATE game.tickets_balance SET balance = balance - v_take
             WHERE user_id = p_user_id AND game_id = r.game_id
             RETURNING balance INTO v_after;
             INSERT INTO game.tickets_ledger (event_id, user_id, game_id, delta, balance_after, reason, ref_id, kind)
             VALUES (gen_random_uuid(), p_user_id, r.game_id, -v_take, v_after, 'pet_store', v_purchase, 'pet_store');
             v_left := v_left - v_take;
           END LOOP;
           IF v_left <> 0 THEN
             RAISE EXCEPTION 'pet_store_debit_short';
           END IF;
           INSERT INTO game.item_owned (user_id, item_id, source, ref_id)
           VALUES (p_user_id, p_item_id, 'store', v_purchase);
           INSERT INTO game.item_ledger (event_id, user_id, op, item_id, source, ref_id)
           VALUES (gen_random_uuid(), p_user_id, 'purchase', p_item_id, 'store', v_purchase);
           v_response := jsonb_build_object('item', p_item_id, 'price', p_price, 'tickets', v_total - p_price, 'purchaseId', v_purchase);
           INSERT INTO game.idempotency (user_id, key, rpc, req_hash, response)
           VALUES (p_user_id, p_idem_key, 'pets.buy', v_hash, v_response);
           RETURN v_response;
         EXCEPTION WHEN unique_violation THEN
           SELECT response, req_hash INTO v_response, v_existing_hash
           FROM game.idempotency WHERE user_id = p_user_id AND key = p_idem_key;
           IF NOT FOUND THEN RAISE; END IF;
           IF v_existing_hash <> v_hash THEN
             RETURN jsonb_build_object('error', 'idempotency_mismatch');
           END IF;
           RETURN v_response;
         END;
         $fn$`,
    "SET LOCAL lock_timeout = DEFAULT",
  ],
});

namespace GameRef {
  // Adds what is missing and turns `wallet` on. It never deletes a row or turns a wallet off, so a
  // rolled-back server with an older registry cannot drop a newer game or strand its Tickets. The
  // WHERE clauses leave nothing to insert when the tables are complete, so an ordinary boot writes
  // nothing. Two servers may run it at once: ON CONFLICT settles the row both want to add, and the
  // fixed order keeps them from deadlocking.
  var SYNC_SQL = "WITH want AS ("
    + " SELECT id, id = ANY (string_to_array($2::text, ',')) AS wallet FROM unnest(string_to_array($1::text, ',')) AS r(id)"
    + " ), games AS ("
    + " INSERT INTO game.game_ref AS g (id, wallet)"
    + " SELECT w.id, w.wallet FROM want w"
    + " WHERE NOT EXISTS (SELECT 1 FROM game.game_ref h WHERE h.id = w.id AND (h.wallet OR NOT w.wallet))"
    + " ORDER BY w.id"
    + " ON CONFLICT (id) DO UPDATE SET wallet = true WHERE EXCLUDED.wallet AND NOT g.wallet"
    + " RETURNING g.id"
    + " ), boards AS ("
    + " INSERT INTO game.board_ref AS b (id)"
    + " SELECT r.id FROM unnest(string_to_array($3::text, ',')) AS r(id)"
    + " WHERE NOT EXISTS (SELECT 1 FROM game.board_ref h WHERE h.id = r.id)"
    + " ORDER BY r.id"
    + " ON CONFLICT (id) DO NOTHING"
    + " RETURNING b.id)"
    + " SELECT COALESCE(string_agg(id, ', ' ORDER BY id), '') AS changed FROM (SELECT id FROM games UNION ALL SELECT id FROM boards) c";

  /**
   * Boot step after HubSchema.apply: the registry's ids into game_ref and board_ref. A failure is
   * logged and thrown, like a failed migration: the container starts again, or the deploy's health
   * check stops. Going on would look healthy while every session of a game added since 0090 failed.
   */
  export function sync(nk: nkruntime.Nakama, logger: nkruntime.Logger): void {
    try {
      var games: string[] = [];
      var boards: string[] = [];
      for (var i = 0; i < GameRegistry.GAMES.length; i++) games.push(GameRegistry.GAMES[i].id);
      for (var j = 0; j < GameRegistry.BOARDS.length; j++) boards.push(GameRegistry.BOARDS[j].id);
      var rows = nk.sqlQuery(SYNC_SQL, [games.join(","), GameRegistry.walletIds().join(","), boards.join(",")]);
      var changed = rows && rows.length ? String(rows[0].changed || "") : "";
      if (changed) logger.info("game ref: added or opened " + changed);
    } catch (e) {
      logger.error("game ref sync failed: " + String(e));
      throw e;
    }
  }
}
