// Sprotel's pet shelf (migration 0084). The hub's own; it sits in games/ only so it registers
// through HubSchema.register like the other numbered files. The id is a string literal: the
// duplication ledger reads ids from source.
//
// Pets with a ticketsPrice in server/data/follower-pets.json are sold for Tickets by pets.buy
// (rpcs.ts `petBuy`). The first is Pepe Bull at 10 Tickets, which stops being a free starter in
// the same change (pets.ts): from here on the only way to own it is this purchase.
//
// 1. tickets_ledger_kind gains 'pet_store', so these debits stay apart from 'spend' (the in-game
//    shops, whose audit compares spends with sells).
// 2. game.buy_pet_tickets: one transaction under the economy:<user> lock. The price is passed by
//    the RPC from the server's own catalog, never from the client. Tickets live in one wallet per
//    game, so the debit walks the account's wallets, largest balance first, until the price is
//    covered: one tickets_ledger row per wallet touched, all sharing the purchase id as ref_id.
//    Then the item_owned row (source 'store') and its item_ledger 'purchase' row. No Verse moves
//    and nothing is minted. A refusal writes nothing, so its key can be used again.
// 3. Turns the pet_buying flag on, the way 0062 opened the exchange. An operator closes the shelf
//    by setting the row's state to 'off'; it runs once, so a restart does not reopen it.
HubSchema.register({
  id: "0084_pet_ticket_store",
  statements: [
    "ALTER TABLE game.tickets_ledger DROP CONSTRAINT IF EXISTS tickets_ledger_kind",
    "ALTER TABLE game.tickets_ledger ADD CONSTRAINT tickets_ledger_kind CHECK (kind IS NULL OR kind IN ('earn', 'exchange', 'spend', 'shop_sell', 'duel_stake', 'duel_payout', 'duel_refund', 'godmode', 'shooter_stake', 'shooter_payout', 'shooter_refund', 'pet_store'))",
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
           WHERE user_id = p_user_id AND game_id IN (
             'hpos10i', 'nobu', 'peoples-bitcoin', 'sproto',
             'sproto-fighter', 'sproto-arcade', 'sproto-shooter', 'sproto-coop-battle'
           )
           FOR UPDATE;
           SELECT COALESCE(sum(balance), 0) INTO v_total FROM game.tickets_balance
           WHERE user_id = p_user_id AND game_id IN (
             'hpos10i', 'nobu', 'peoples-bitcoin', 'sproto',
             'sproto-fighter', 'sproto-arcade', 'sproto-shooter', 'sproto-coop-battle'
           );
           IF v_total < p_price THEN
             RETURN jsonb_build_object('error', 'insufficient_tickets', 'tickets', v_total);
           END IF;
           v_purchase := gen_random_uuid();
           v_left := p_price;
           FOR r IN
             SELECT game_id, balance FROM game.tickets_balance
             WHERE user_id = p_user_id AND balance > 0 AND game_id IN (
               'hpos10i', 'nobu', 'peoples-bitcoin', 'sproto',
               'sproto-fighter', 'sproto-arcade', 'sproto-shooter', 'sproto-coop-battle'
             )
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
    `INSERT INTO game.server_flags (key, state) VALUES ('pet_buying', 'on')
         ON CONFLICT (key) DO UPDATE SET state = 'on', updated_at = now()`,
  ],
});
