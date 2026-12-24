-- Economy audit. Must raise when any invariant is broken.
-- Run after every duplication test and as a CI step.
-- Purchase checks are included automatically once those tables exist.

DO $$
DECLARE
  r record;
  n integer := 0;
  msg text := '';
BEGIN
  FOR r IN
    SELECT kind, subject, detail FROM (
      SELECT 'duplicate_relic_grant'::text AS kind,
             user_id::text AS subject,
             item_id || ' x' || count(*)::text AS detail
      FROM game.item_ledger
      WHERE op = 'grant_relic'
      GROUP BY user_id, item_id
      HAVING count(*) > 1

      UNION ALL
      SELECT 'duplicate_relic_claim',
             user_id::text,
             relic_id || ' x' || count(*)::text
      FROM game.relic_claim
      GROUP BY user_id, relic_id
      HAVING count(*) > 1

      UNION ALL
      SELECT 'relic_claim_not_one_mint',
             c.user_id::text,
             c.relic_id || ' ledger=' || count(l.seq)::text
      FROM game.relic_claim c
      LEFT JOIN game.item_ledger l
        ON l.event_id = c.event_id AND l.op = 'grant_relic'
      GROUP BY c.user_id, c.relic_id
      HAVING count(l.seq) <> 1

      UNION ALL
      SELECT 'mint_without_claim',
             l.user_id::text,
             l.item_id || ' event=' || l.event_id::text
      FROM game.item_ledger l
      WHERE l.op = 'grant_relic'
        AND NOT EXISTS (
          SELECT 1 FROM game.relic_claim c WHERE c.event_id = l.event_id
        )

      UNION ALL
      SELECT 'grant_ledger_ne_claims',
             '',
             'ledger=' || (SELECT count(*) FROM game.item_ledger WHERE op = 'grant_relic')::text
               || ' claims=' || (SELECT count(*) FROM game.relic_claim)::text
      WHERE (SELECT count(*) FROM game.item_ledger WHERE op = 'grant_relic')
         <> (SELECT count(*) FROM game.relic_claim)

      UNION ALL
      SELECT 'tickets_balance_ne_ledger',
             b.user_id::text,
             b.game_id || ' balance=' || b.balance::text || ' ledger=' || COALESCE((
               SELECT sum(delta) FROM game.tickets_ledger l
               WHERE l.user_id = b.user_id AND l.game_id = b.game_id
             ), 0)::text
      FROM game.tickets_balance b
      WHERE b.balance <> COALESCE((
        SELECT sum(delta) FROM game.tickets_ledger l
        WHERE l.user_id = b.user_id AND l.game_id = b.game_id
      ), 0)

      UNION ALL
      SELECT 'verse_balance_ne_ledger',
             w.user_id::text,
             'balance=' || w.balance::text || ' ledger=' || COALESCE((
               SELECT sum(delta) FROM game.verse_ledger l WHERE l.user_id = w.user_id
             ), 0)::text
      FROM game.verse_wallet w
      WHERE w.balance <> COALESCE((
        SELECT sum(delta) FROM game.verse_ledger l WHERE l.user_id = w.user_id
      ), 0)

      UNION ALL
      SELECT 'negative_tickets',
             user_id::text,
             game_id || '=' || balance::text
      FROM game.tickets_balance
      WHERE balance < 0

      UNION ALL
      SELECT 'negative_verse',
             user_id::text,
             balance::text
      FROM game.verse_wallet
      WHERE balance < 0

      UNION ALL
      SELECT 'exchange_key_multi_effect',
             user_id::text,
             idem_key || ' x' || count(*)::text
      FROM game.exchange_tx
      GROUP BY user_id, idem_key
      HAVING count(*) > 1

      UNION ALL
      SELECT 'idempotency_key_multi_row',
             user_id::text,
             key || ' x' || count(*)::text
      FROM game.idempotency
      GROUP BY user_id, key
      HAVING count(*) > 1

      UNION ALL
      SELECT 'exchange_not_one_ledger_pair',
             x.user_id::text,
             x.receipt_id::text || ' key=' || x.idem_key
      FROM game.exchange_tx x
      WHERE (
        SELECT count(*) FROM game.tickets_ledger t
        WHERE t.ref_id = x.receipt_id AND t.delta = -x.tickets
      ) <> 1
      OR (
        SELECT count(*) FROM game.verse_ledger v
        WHERE v.ref_id = x.receipt_id AND v.delta = x.verse
      ) <> 1

      UNION ALL
      SELECT 'verse_earned_ne_exchanges',
             e.user_id::text,
             e.game_id || ' earned=' || e.lifetime::text
      FROM game.verse_earned e
      WHERE e.lifetime <> COALESCE((
        SELECT sum(verse) FROM game.exchange_tx x
        WHERE x.user_id = e.user_id AND x.game_id = e.game_id
      ), 0)

      UNION ALL
      SELECT 'verse_credits_ne_exchanges',
             s.user_id::text,
             'credits=' || s.credits::text || ' exchanges=' || s.exchanges::text
      FROM (
        SELECT u.user_id,
          (SELECT count(*) FROM game.verse_ledger l WHERE l.user_id = u.user_id AND l.delta > 0) AS credits,
          (SELECT count(*) FROM game.exchange_tx x WHERE x.user_id = u.user_id) AS exchanges
        FROM (
          SELECT user_id FROM game.verse_ledger
          UNION
          SELECT user_id FROM game.exchange_tx
        ) u
      ) s
      WHERE s.credits <> s.exchanges

      UNION ALL
      -- A story-boss credit is a tickets_ledger earn whose idempotency row is
      -- session.event (response.tickets > 0), not tickets.earn. Count that row
      -- as keyed. Any other positive earn still needs a tickets.earn key.
      SELECT 'earn_ledger_exceeds_keys',
             s.user_id::text,
             'ledger=' || s.ledgers::text || ' keys=' || s.keys::text
      FROM (
        SELECT u.user_id,
          (SELECT count(*) FROM game.tickets_ledger l
            WHERE l.user_id = u.user_id AND l.delta > 0
              AND l.reason <> 'exchange' AND l.reason <> 'shop_sell'
              AND l.reason NOT IN ('duel_payout', 'duel_refund', 'godmode', 'shooter_payout', 'shooter_refund')) AS ledgers,
          (SELECT count(*) FROM game.idempotency i
            WHERE i.user_id = u.user_id AND i.rpc = 'tickets.earn')
          + (SELECT count(*) FROM game.idempotency i
            WHERE i.user_id = u.user_id AND i.rpc = 'session.event'
              AND COALESCE((i.response->>'tickets')::bigint, 0) > 0) AS keys
        FROM (SELECT DISTINCT user_id FROM game.tickets_ledger) u
      ) s
      WHERE s.ledgers > s.keys

      UNION ALL
      SELECT 'spend_not_a_debit',
             user_id::text,
             'delta=' || delta::text || ' seq=' || seq::text
      FROM game.tickets_ledger
      WHERE reason = 'spend' AND delta >= 0

      UNION ALL
      SELECT 'shop_sell_not_a_credit',
             user_id::text,
             'delta=' || delta::text || ' seq=' || seq::text
      FROM game.tickets_ledger
      WHERE reason = 'shop_sell' AND delta <= 0

      UNION ALL
      SELECT 'shop_sell_nets_tickets',
             s.user_id::text,
             'sold=' || s.sold::text || ' spent=' || s.spent::text
      FROM (
        SELECT user_id,
          COALESCE(sum(delta) FILTER (WHERE reason = 'shop_sell'), 0) AS sold,
          COALESCE(sum(-delta) FILTER (WHERE reason = 'spend'), 0) AS spent
        FROM game.tickets_ledger
        WHERE reason IN ('spend', 'shop_sell')
        GROUP BY user_id
      ) s
      WHERE s.sold > 0 AND s.sold >= s.spent

      UNION ALL
      SELECT 'spend_ledger_exceeds_keys',
             s.user_id::text,
             'ledger=' || s.ledgers::text || ' keys=' || s.keys::text
      FROM (
        SELECT u.user_id,
          (SELECT count(*) FROM game.tickets_ledger l
            WHERE l.user_id = u.user_id AND l.reason = 'spend') AS ledgers,
          (SELECT count(*) FROM game.idempotency i
            WHERE i.user_id = u.user_id AND i.rpc = 'tickets.spend') AS keys
        FROM (
          SELECT DISTINCT user_id FROM game.tickets_ledger WHERE reason = 'spend'
        ) u
      ) s
      WHERE s.ledgers > s.keys
    ) audit
  LOOP
    n := n + 1;
    msg := msg || r.kind || '|' || r.subject || '|' || r.detail || E'\n';
  END LOOP;

  IF to_regclass('game.purchase_tx') IS NOT NULL THEN
    FOR r IN EXECUTE $q$
      SELECT 'purchase_key_multi_effect'::text AS kind,
             user_id::text AS subject,
             idem_key || ' x' || count(*)::text AS detail
      FROM game.purchase_tx
      GROUP BY user_id, idem_key
      HAVING count(*) > 1
    $q$
    LOOP
      n := n + 1;
      msg := msg || r.kind || '|' || r.subject || '|' || r.detail || E'\n';
    END LOOP;
  END IF;

  -- Item grants (0030_m6_item_grants, docs/m6-server-prep.md "Audit").
  IF to_regclass('game.item_owned') IS NOT NULL THEN
    FOR r IN EXECUTE $q$
      SELECT 'item_owned_without_ledger'::text AS kind,
             o.user_id::text AS subject,
             o.item_id || ' ref=' || COALESCE(o.ref_id::text, 'null') AS detail
      FROM game.item_owned o
      WHERE o.ref_id IS NULL
         OR NOT EXISTS (
           SELECT 1 FROM game.item_ledger l
           WHERE l.user_id = o.user_id
             AND l.item_id = o.item_id
             AND l.ref_id = o.ref_id
             AND l.op IN ('grant_item', 'purchase')
         )
    $q$
    LOOP
      n := n + 1;
      msg := msg || r.kind || '|' || r.subject || '|' || r.detail || E'\n';
    END LOOP;
  END IF;

  -- The same, before 0092_hub_inventory: no catalog, no amounts.
  IF to_regclass('game.item_owned') IS NOT NULL AND to_regclass('game.item_def') IS NULL THEN
    RAISE NOTICE 'audit: no game.item_def, so not checked: item_over_max, item_regranted, item_lost';
    FOR r IN EXECUTE $q$
      SELECT kind, subject, detail FROM (
        SELECT 'duplicate_item_grant'::text AS kind,
               user_id::text AS subject,
               item_id || ' x' || count(*)::text AS detail
        FROM game.item_ledger
        WHERE op = 'grant_item'
        GROUP BY user_id, item_id
        HAVING count(*) > 1

        UNION ALL
        SELECT 'derived_item_owned',
               user_id::text,
               item_id
        FROM game.item_owned
        WHERE item_id IN ('pet_speed_sproto', 'pet_nobu', 'pet_duelist_sproto',
                          'pet_fighter', 'pet_mecha', 'pet_president',
                          'pet_wizard', 'pet_runner', 'pet_soldier',
                          'hpos10i_core', 'genesis_shard', 'cones_tip', 'tinubu_crown',
                          'tidebreaker_belt', 'breakwater_coin',
                          'marina_anchor', 'dragon_scale')
      ) items
    $q$
    LOOP
      n := n + 1;
      msg := msg || r.kind || '|' || r.subject || '|' || r.detail || E'\n';
    END LOOP;
  END IF;

  -- Since 0092_hub_inventory an item has an amount, and an operator can take it back.
  IF to_regclass('game.item_def') IS NOT NULL THEN
    FOR r IN EXECUTE $q$
      SELECT kind, subject, detail FROM (
        -- What was granted, bought and taken back adds up to what is owned. A second grant of an item that
        -- an operator took back and returned is fine; one too many is not.
        SELECT 'duplicate_item_grant'::text AS kind,
               o.user_id::text AS subject,
               o.item_id || ' qty=' || o.qty || ' ledger=' || COALESCE(sum(l.delta), 0)::text AS detail
        FROM game.item_owned o
        LEFT JOIN game.item_ledger l ON l.user_id = o.user_id AND l.item_id = o.item_id
          AND l.op IN ('grant_item', 'purchase', 'admin_revoke')
        GROUP BY o.user_id, o.item_id, o.qty
        HAVING o.qty <> COALESCE(sum(l.delta), 0)

        -- And it is never more than one account may have. The ledger tells, so an account that is deleted counts too.
        -- An id that is not in the catalog was never given more than once.
        UNION ALL
        SELECT 'item_over_max',
               l.user_id::text,
               l.item_id || ' ledger=' || sum(l.delta)::text || ' max=' || COALESCE(d.max_qty, 1)
        FROM game.item_ledger l
        LEFT JOIN game.item_def d ON d.item_id = l.item_id
        WHERE l.op IN ('grant_item', 'purchase', 'admin_revoke')
        GROUP BY l.user_id, l.item_id, d.max_qty
        HAVING sum(l.delta) > COALESCE(d.max_qty, 1)

        -- No rule gives an item again after an operator took it. The operator who returns it writes no event_type.
        UNION ALL
        SELECT 'item_regranted',
               g.user_id::text,
               g.item_id || ' event=' || g.event_type || ' seq=' || g.seq
        FROM game.item_ledger g
        WHERE g.op = 'grant_item' AND g.event_type IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM game.item_ledger v
            WHERE v.user_id = g.user_id AND v.item_id = g.item_id AND v.op = 'admin_revoke' AND v.seq < g.seq
          )

        -- And what was granted is still owned. Deleting an account removes its items and keeps the ledger.
        UNION ALL
        SELECT 'item_lost',
               l.user_id::text,
               l.item_id || ' ledger=' || sum(l.delta)::text
        FROM game.item_ledger l
        WHERE l.op IN ('grant_item', 'purchase', 'admin_revoke')
          AND EXISTS (SELECT 1 FROM users u WHERE u.id = l.user_id)
          AND NOT EXISTS (SELECT 1 FROM game.item_owned o WHERE o.user_id = l.user_id AND o.item_id = l.item_id)
        GROUP BY l.user_id, l.item_id
        HAVING sum(l.delta) > 0

        -- A Relic, and what comes with one, is never stored as an item of its own.
        UNION ALL
        SELECT 'derived_item_owned',
               o.user_id::text,
               o.item_id
        FROM game.item_owned o
        WHERE EXISTS (SELECT 1 FROM game.item_from_relic f WHERE f.item_id = o.item_id)
           OR EXISTS (SELECT 1 FROM game.item_def d WHERE d.item_id = o.item_id AND d.item_type = 'relic')
      ) items
    $q$
    LOOP
      n := n + 1;
      msg := msg || r.kind || '|' || r.subject || '|' || r.detail || E'\n';
    END LOOP;
  END IF;

  IF to_regclass('game.cosmetic_owned') IS NOT NULL THEN
    FOR r IN EXECUTE $q$
      SELECT 'duplicate_cosmetic'::text AS kind,
             user_id::text AS subject,
             def_id || ' x' || count(*)::text AS detail
      FROM game.cosmetic_owned
      GROUP BY user_id, def_id
      HAVING count(*) > 1
    $q$
    LOOP
      n := n + 1;
      msg := msg || r.kind || '|' || r.subject || '|' || r.detail || E'\n';
    END LOOP;
  END IF;

  -- `kind` is optional. Tech's spec names the ledger label `spend` / `shop_sell`.
  -- When the column exists, the same sign and round-trip rules apply to it.
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'game' AND table_name = 'tickets_ledger' AND column_name = 'kind'
  ) THEN
    FOR r IN EXECUTE $q$
      SELECT kind, subject, detail FROM (
        SELECT 'spend_not_a_debit'::text AS kind,
               user_id::text AS subject,
               'delta=' || delta::text || ' seq=' || seq::text AS detail
        FROM game.tickets_ledger
        WHERE kind = 'spend' AND delta >= 0
        UNION ALL
        SELECT 'shop_sell_not_a_credit',
               user_id::text,
               'delta=' || delta::text || ' seq=' || seq::text
        FROM game.tickets_ledger
        WHERE kind = 'shop_sell' AND delta <= 0
        UNION ALL
        SELECT 'shop_sell_nets_tickets',
               s.user_id::text,
               'sold=' || s.sold::text || ' spent=' || s.spent::text
        FROM (
          SELECT user_id,
            COALESCE(sum(delta) FILTER (WHERE kind = 'shop_sell'), 0) AS sold,
            COALESCE(sum(-delta) FILTER (WHERE kind = 'spend'), 0) AS spent
          FROM game.tickets_ledger
          WHERE kind IN ('spend', 'shop_sell')
          GROUP BY user_id
        ) s
        WHERE s.sold > 0 AND s.sold >= s.spent
      ) extra
    $q$
    LOOP
      n := n + 1;
      msg := msg || r.kind || '|' || r.subject || '|' || r.detail || E'\n';
    END LOOP;
  END IF;

  IF to_regclass('game.shop_tx') IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'game' AND table_name = 'shop_tx' AND column_name = 'idem_key'
     )
     AND EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'game' AND table_name = 'shop_tx' AND column_name = 'user_id'
     ) THEN
    FOR r IN EXECUTE $q$
      SELECT 'shop_tx_key_multi'::text AS kind,
             user_id::text AS subject,
             idem_key || ' x' || count(*)::text AS detail
      FROM game.shop_tx
      GROUP BY user_id, idem_key
      HAVING count(*) > 1
    $q$
    LOOP
      n := n + 1;
      msg := msg || r.kind || '|' || r.subject || '|' || r.detail || E'\n';
    END LOOP;
  END IF;

  -- H5 escrow. Shooter: wallets plus held pots match the non-wager ledger,
  -- and a hold is never left without both locks (or a lock without a hold).
  -- Coop: each boss receipt is one +20 credit and the sums match. Fighter
  -- escrow stays on its own audit.
  IF to_regprocedure('game.shooter_wager_drift()') IS NOT NULL
     AND to_regclass('game.shooter_wager') IS NOT NULL THEN
    FOR r IN EXECUTE $q$
      SELECT kind, subject, detail FROM (
        SELECT 'shooter_escrow_drift'::text AS kind,
               ''::text AS subject,
               game.shooter_wager_drift()::text AS detail
        WHERE game.shooter_wager_drift() <> 0

        UNION ALL
        SELECT 'shooter_held_without_locks',
               w.match_id,
               'locks=' || (SELECT count(*) FROM game.shooter_wager_active a WHERE a.match_id = w.match_id)::text
        FROM game.shooter_wager w
        WHERE w.status = 'held'
          AND (SELECT count(*) FROM game.shooter_wager_active a WHERE a.match_id = w.match_id) <> 2

        UNION ALL
        SELECT 'shooter_lock_without_hold',
               a.match_id,
               a.user_id::text
        FROM game.shooter_wager_active a
        WHERE NOT EXISTS (
          SELECT 1 FROM game.shooter_wager w
          WHERE w.match_id = a.match_id AND w.status = 'held'
        )
      ) escrow
    $q$
    LOOP
      n := n + 1;
      msg := msg || r.kind || '|' || r.subject || '|' || r.detail || E'\n';
    END LOOP;
  END IF;

  IF to_regclass('game.coop_receipt') IS NOT NULL THEN
    FOR r IN EXECUTE $q$
      SELECT kind, subject, detail FROM (
        SELECT 'coop_receipt_ledger_count'::text AS kind,
               ''::text AS subject,
               'receipts=' || (SELECT count(*) FROM game.coop_receipt)::text
                 || ' credits=' || (
                   SELECT count(*) FROM game.tickets_ledger
                   WHERE game_id = 'sproto-coop-battle' AND reason = 'srv_coop_boss_clear' AND delta = 20
                 )::text AS detail
        WHERE (SELECT count(*) FROM game.coop_receipt)
           <> (
             SELECT count(*) FROM game.tickets_ledger
             WHERE game_id = 'sproto-coop-battle' AND reason = 'srv_coop_boss_clear' AND delta = 20
           )

        UNION ALL
        SELECT 'coop_receipt_ledger_sum',
               '',
               'receipts=' || (SELECT COALESCE(sum(tickets), 0) FROM game.coop_receipt)::text
                 || ' ledger=' || (
                   SELECT COALESCE(sum(delta), 0) FROM game.tickets_ledger
                   WHERE game_id = 'sproto-coop-battle' AND reason = 'srv_coop_boss_clear'
                 )::text
        WHERE (SELECT COALESCE(sum(tickets), 0) FROM game.coop_receipt)
           <> (
             SELECT COALESCE(sum(delta), 0) FROM game.tickets_ledger
             WHERE game_id = 'sproto-coop-battle' AND reason = 'srv_coop_boss_clear'
           )

        UNION ALL
        SELECT 'coop_credit_not_20',
               user_id::text,
               'delta=' || delta::text || ' seq=' || seq::text
        FROM game.tickets_ledger
        WHERE game_id = 'sproto-coop-battle' AND reason = 'srv_coop_boss_clear' AND delta <> 20
      ) coop
    $q$
    LOOP
      n := n + 1;
      msg := msg || r.kind || '|' || r.subject || '|' || r.detail || E'\n';
    END LOOP;
  END IF;

  IF n <> 0 THEN
    RAISE EXCEPTION 'economy audit returned % row(s): %', n, msg;
  END IF;
END $$;
