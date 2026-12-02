// Ticket and wager fixes from the 2026-12-01 sweeps (migration 0083). The hub's own; it sits in
// games/ only so it registers through HubSchema.register like the other numbered files.
// The id is a string literal: the duplication ledger reads ids from source, and a constant
// is applied by Nakama but left recorded when an earlier migration is replayed.
//
// 1. game.sproto_wager_hold (Sproto Fighter online wagers): the pair's daily limit counted
//    refunded wagers, so two players whose matches kept failing (a dropped socket, a server
//    restart, both refunded in full) were locked out of wagering each other for the day. Held and
//    settled wagers still count. Body otherwise 0032's.
// 2. game.apply_event, 0037's body with three changes:
//    - A Ticket cap refusal (session_ticket_cap / daily_ticket_cap) still claims the Relic, and is
//      now stored under the idempotency key (with tickets: 0 and the seq advanced). A retry with
//      the same key used to claim again and answer relic_granted: false, and the next seq read stale.
//    - A matched Ticket rule that paid nothing this time (the boss already paid today, God Mode)
//      answers tickets: 0 instead of leaving tickets out, so a game can tell "paid 0" from "this
//      event never pays".
//    - p_no_pay (new, DEFAULT false): session.event passes true for a God Mode event while the
//      trust_godmode_tickets flag is on. It pays no Tickets and opens no boss window; Relics and
//      items are granted as before (the documented God Mode rule).
//    The 8-argument function is dropped first, so callers with 8 arguments (rpcs.ts, grantEvent)
//    resolve to the new one through the default.
// No stored row changes.
HubSchema.register({
  id: "0083_ticket_wager_fixes",
  statements: [
    "DROP FUNCTION IF EXISTS game.apply_event(uuid, uuid, text, text, jsonb, text, text, bigint)",
    `CREATE OR REPLACE FUNCTION game.apply_event(
           p_user_id uuid,
           p_session_id uuid,
           p_game_id text,
           p_event_id text,
           p_data jsonb,
           p_idem_key text,
           p_req_hash text,
           p_seq bigint DEFAULT NULL,
           p_no_pay boolean DEFAULT false
         ) RETURNS jsonb LANGUAGE plpgsql AS $fn$
         DECLARE
           v_response jsonb;
           v_hash bytea;
           v_existing_hash bytea;
           v_relic text;
           v_last bigint;
           v_pay bigint;
           v_credit jsonb;
           v_items json;
           v_day_limit integer;
           v_rule_match jsonb;
           v_boss text;
           v_rule_bucket text;
           v_rule_day date;
           v_used bigint;
           v_rule_paying boolean := false;
         BEGIN
           PERFORM pg_advisory_xact_lock(hashtextextended('event:' || p_user_id::text, 0));
           v_hash := decode(p_req_hash, 'hex');
           SELECT response, req_hash INTO v_response, v_existing_hash
           FROM game.idempotency
           WHERE user_id = p_user_id AND key = p_idem_key;
           IF FOUND THEN
             IF v_existing_hash <> v_hash THEN
               RETURN jsonb_build_object('error', 'idempotency_mismatch');
             END IF;
             RETURN v_response;
           END IF;
           SELECT event_seq INTO v_last
           FROM game.game_session
           WHERE session_id = p_session_id
             AND user_id = p_user_id
             AND game_id = p_game_id
             AND state = 'open'
             AND lease_until > now()
             AND ticket_redeemed_at IS NOT NULL
           FOR UPDATE;
           IF NOT FOUND THEN
             RETURN jsonb_build_object('error', 'session_closed');
           END IF;
           IF p_seq IS NOT NULL THEN
             IF v_last > 0 AND p_seq = v_last THEN
               RETURN jsonb_build_object('error', 'seq_duplicate');
             ELSIF p_seq <> v_last + 1 THEN
               RETURN jsonb_build_object('error', 'seq_stale');
             END IF;
           END IF;
           -- Most specific match wins. Boss rows are disjoint; the extra order
           -- keeps a broader row from beating a boss row if one is added later.
           v_rule_bucket := NULL;
           SELECT tickets, day_limit, match
             INTO v_pay, v_day_limit, v_rule_match
           FROM game.event_rule
           WHERE game_id = p_game_id
             AND event_type = p_event_id
             AND tickets IS NOT NULL
             AND tickets > 0
             AND match <@ COALESCE(p_data, '{}'::jsonb)
           ORDER BY cardinality(ARRAY(SELECT jsonb_object_keys(match))) DESC
           LIMIT 1;
           -- 0083: a Ticket rule matched. Its answer names tickets even when this event paid 0.
           IF v_pay IS NOT NULL AND v_pay > 0 THEN
             v_rule_paying := true;
           END IF;
           IF v_pay IS NOT NULL AND v_pay > 0 AND v_day_limit IS NOT NULL THEN
             v_boss := v_rule_match->>'boss';
             IF v_boss IS NULL OR v_boss = '' THEN
               v_pay := NULL;
             ELSE
               v_rule_day := (now() AT TIME ZONE 'utc')::date;
               v_rule_bucket := 'boss:' || p_game_id || ':' || v_boss;
               SELECT amount INTO v_used FROM game.earn_window
               WHERE user_id = p_user_id AND bucket = v_rule_bucket AND day = v_rule_day;
               IF COALESCE(v_used, 0) >= v_day_limit THEN
                 v_pay := NULL;
                 v_rule_bucket := NULL;
               END IF;
             END IF;
           END IF;
           -- 0083: God Mode under trust_godmode_tickets (session.event passes p_no_pay) pays nothing
           -- and leaves the boss's daily bucket alone. The Relic and items below are unchanged.
           IF p_no_pay THEN
             v_pay := NULL;
             v_rule_bucket := NULL;
           END IF;
           IF v_pay IS NOT NULL AND v_pay > 0 THEN
             PERFORM pg_advisory_xact_lock(hashtextextended('economy:' || p_user_id::text, 0));
             v_credit := game.take_ticket_credit(p_user_id, p_session_id, p_game_id, v_pay, p_event_id, 'earn', false);
             IF v_credit ? 'error' THEN
               IF v_credit->>'error' IN ('session_ticket_cap', 'daily_ticket_cap') THEN
                 -- 0083: the event still happened (its Relic is claimed), so it is recorded under the
                 -- key like any other answer: a retry returns this same refusal and relic_granted
                 -- instead of claiming again and answering relic_granted: false. The seq advances.
                 IF p_seq IS NOT NULL THEN
                   UPDATE game.game_session SET event_seq = p_seq WHERE session_id = p_session_id;
                 END IF;
                 v_relic := game.claim_event_relic(p_user_id, p_session_id, p_game_id, p_event_id, p_data);
                 v_response := v_credit || jsonb_build_object('relic_granted', v_relic IS NOT NULL, 'tickets', 0);
                 INSERT INTO game.idempotency (user_id, key, rpc, req_hash, response)
                 VALUES (p_user_id, p_idem_key, 'session.event', v_hash, v_response);
                 RETURN v_response;
               END IF;
               RETURN v_credit;
             END IF;
             IF v_rule_bucket IS NOT NULL AND COALESCE((v_credit->>'applied')::bigint, 0) > 0 THEN
               INSERT INTO game.earn_window (user_id, bucket, day, amount)
               VALUES (p_user_id, v_rule_bucket, v_rule_day, 1)
               ON CONFLICT (user_id, bucket, day) DO UPDATE
                 SET amount = game.earn_window.amount + 1
               WHERE game.earn_window.amount < v_day_limit;
             END IF;
           END IF;
           IF p_seq IS NOT NULL THEN
             UPDATE game.game_session SET event_seq = p_seq WHERE session_id = p_session_id;
           END IF;
           v_relic := game.claim_event_relic(p_user_id, p_session_id, p_game_id, p_event_id, p_data);
           v_response := '{}'::jsonb;
           IF v_relic IS NOT NULL THEN
             v_response := jsonb_build_object('granted', v_relic);
           END IF;
           IF v_credit IS NOT NULL AND COALESCE((v_credit->>'applied')::bigint, 0) > 0 THEN
             v_response := v_response || jsonb_build_object('tickets', (v_credit->>'applied')::bigint);
           ELSIF v_rule_paying THEN
             -- 0083: a paying rule that paid nothing this time (already paid today, God Mode).
             v_response := v_response || jsonb_build_object('tickets', 0);
           END IF;
           -- M6 item grant (docs/m6-server-prep.md). Same transaction as the relic claim, before the
           -- idempotency insert, so a replay of this key returns the stored granted_items.
           -- Keep the pairs, the excluded ids and the item_rule seeds in step with HubItems in item_grant.ts.
           WITH sess AS (
             -- The relic session check above (already locked); item_grant.ts inlines the same predicate.
             SELECT event_seq FROM game.game_session
             WHERE session_id = p_session_id
               AND user_id = p_user_id
               AND game_id = p_game_id
               AND state = 'open'
               AND lease_until > now()
               AND ticket_redeemed_at IS NOT NULL
             FOR UPDATE
           ),
           eligible AS (
             SELECT r.item_id FROM game.item_rule r
             WHERE EXISTS (SELECT 1 FROM sess)
               AND (
                 (p_game_id = 'hpos10i' AND p_event_id = 'hpos10i.level_complete')
                 OR (p_game_id = 'nobu' AND p_event_id = 'nobu.boss_defeated')
                 OR (p_game_id = 'sproto' AND p_event_id = 'sproto.boss_defeated')
                 OR (p_game_id = 'peoples-bitcoin' AND p_event_id = 'pb.quest_complete')
                 -- 0037: Deathbot can match hub_life_medal. grant_hold diverts that insert to pending.
                 OR (p_game_id = 'hpos10i' AND p_event_id = 'hpos10i.boss_defeated')
               )
               AND r.game_id = p_game_id AND r.event_type = p_event_id
               AND r.event_type <> 'game_beaten'
               AND r.match <> '{}'::jsonb
               AND r.match <@ COALESCE(p_data, '{}'::jsonb)
               AND r.item_id NOT IN (
                 'hpos10i_core', 'genesis_shard', 'cones_tip', 'tinubu_crown',
                 'tidebreaker_belt', 'breakwater_coin',
                 'pet_speed_sproto', 'pet_nobu', 'pet_duelist_sproto'
               )
               -- 0035: hub_v_coin also requires pb_space_goggles on the owned union.
               AND (
                 r.item_id <> 'hub_v_coin'
                 OR 'pb_space_goggles' = ANY (game.owned_item_ids(p_user_id))
               )
               AND EXISTS (
                 SELECT 1 FROM game.event_rule e
                 WHERE e.game_id = r.game_id AND e.event_type = r.event_type
                   AND e.event_type <> 'game_beaten'
               )
           ),
           ins AS (
             INSERT INTO game.item_owned (user_id, item_id, source, ref_id)
             SELECT p_user_id, item_id, 'event', gen_random_uuid() FROM eligible
             ON CONFLICT (user_id, item_id) DO NOTHING
             RETURNING item_id, ref_id
           ),
           led AS (
             INSERT INTO game.item_ledger (event_id, user_id, op, item_id, source, ref_id)
             SELECT ref_id, p_user_id, 'grant_item', item_id, 'event', ref_id FROM ins
             RETURNING item_id
           )
           SELECT COALESCE(json_agg(item_id ORDER BY item_id), '[]'::json) INTO v_items FROM led;
           v_response := COALESCE(v_response, '{}'::jsonb)
             || jsonb_build_object('granted_items', COALESCE(v_items, '[]'::json));
           INSERT INTO game.idempotency (user_id, key, rpc, req_hash, response)
           VALUES (p_user_id, p_idem_key, 'session.event', v_hash, v_response);
           RETURN v_response;
         EXCEPTION WHEN unique_violation THEN
           SELECT response, req_hash INTO v_response, v_existing_hash
           FROM game.idempotency
           WHERE user_id = p_user_id AND key = p_idem_key;
           IF NOT FOUND THEN
             RAISE;
           END IF;
           IF v_existing_hash <> v_hash THEN
             RETURN jsonb_build_object('error', 'idempotency_mismatch');
           END IF;
           RETURN v_response;
         END;
         $fn$`,
    `CREATE OR REPLACE FUNCTION game.sproto_wager_hold(
           p_match_id text, p_a uuid, p_b uuid, p_stake bigint,
           p_pair_limit int, p_daily_cap bigint
         ) RETURNS jsonb LANGUAGE plpgsql AS $fn$
         DECLARE
           v_existing game.sproto_wager%ROWTYPE;
           v_wager uuid;
           v_day timestamptz;
           v_user uuid;
           v_count bigint;
           v_net bigint;
           v_a bigint;
           v_b bigint;
         BEGIN
           IF p_a = p_b THEN RETURN jsonb_build_object('error', 'same_player'); END IF;
           IF game.user_is_guest(p_a) OR game.user_is_guest(p_b) THEN
             RETURN jsonb_build_object('error', 'wager_guest');
           END IF;
           PERFORM game.sproto_wager_lock(p_a, p_b);
           SELECT * INTO v_existing FROM game.sproto_wager WHERE match_id = p_match_id;
           IF FOUND THEN
             RETURN jsonb_build_object('wagerId', v_existing.wager_id, 'status', v_existing.status, 'stake', v_existing.stake);
           END IF;
           v_day := date_trunc('day', now() AT TIME ZONE 'utc') AT TIME ZONE 'utc';
           FOREACH v_user IN ARRAY ARRAY[p_a, p_b] LOOP
             SELECT COALESCE(SUM(delta), 0) INTO v_net FROM game.tickets_ledger
             WHERE user_id = v_user AND game_id = 'sproto-fighter' AND created_at >= v_day
               AND kind IN ('duel_stake', 'duel_payout', 'duel_refund');
             IF v_net >= p_daily_cap THEN
               RETURN jsonb_build_object('error', 'daily_wager_cap', 'user', v_user);
             END IF;
           END LOOP;
           -- 0083: a refunded wager (abandoned or failed match, stakes returned) does not use up the
           -- pair's daily limit. Held and settled wagers still count.
           SELECT count(*) INTO v_count FROM game.sproto_wager
           WHERE created_at >= v_day AND status <> 'refunded'
             AND ((player_a = p_a AND player_b = p_b) OR (player_a = p_b AND player_b = p_a));
           IF v_count >= p_pair_limit THEN
             RETURN jsonb_build_object('error', 'pair_limit');
           END IF;
           v_wager := gen_random_uuid();
           v_a := game.sproto_wager_move(p_a, -p_stake, 'duel_stake', v_wager);
           IF v_a IS NULL THEN RETURN jsonb_build_object('error', 'insufficient_tickets', 'user', p_a); END IF;
           v_b := game.sproto_wager_move(p_b, -p_stake, 'duel_stake', v_wager);
           IF v_b IS NULL THEN
             -- Undo player A's debit in this same transaction by raising; caller sees the error.
             RAISE EXCEPTION 'sproto_wager_insufficient_b';
           END IF;
           INSERT INTO game.sproto_wager (wager_id, match_id, stake, player_a, player_b, status)
           VALUES (v_wager, p_match_id, p_stake, p_a, p_b, 'held');
           RETURN jsonb_build_object('wagerId', v_wager, 'status', 'held', 'stake', p_stake,
             'balances', jsonb_build_object(p_a::text, v_a, p_b::text, v_b));
         EXCEPTION WHEN raise_exception THEN
           IF SQLERRM = 'sproto_wager_insufficient_b' THEN
             RETURN jsonb_build_object('error', 'insufficient_tickets', 'user', p_b);
           END IF;
           RAISE;
         END;
         $fn$`,
  ],
});
