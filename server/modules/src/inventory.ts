// The shared inventory (docs/contracts/items-rewards.md): the item catalog in the database, reward
// rules as rows, what each account wears, and the two RPCs behind the plaza's items panel.
//
// - The catalog is server/data/items.json. `npm run items` writes it to item_catalog.gen.ts, and
//   sync() below writes that to game.item_def, item_from_relic and item_rule at boot. A new name,
//   picture or reward needs no migration.
// - No player's row moves in 0092. Relics stay in relic_claim, other items in item_owned, held ones in
//   item_owned_pending. owned_item_ids() answers what it did before, plus eight items the games already
//   gave with a Relic and the three free pets.
// - Every item grant by rule goes through game.grant_rule_items, under the lock event:<user>.
// - A browser reaches only `reported` rules, and those give nothing but account-bound looks, pets and
//   trophies. Server code calls award(), or HubRpc.grantEvent, and reaches both kinds.

HubFeatures.add("items.v1");
HubFeatures.add("rewards.v1");

// 0092 is additive: the previous server runs on the new database (apply_event keeps its nine arguments),
// so it is not registered with `breaksOlder`. Its statements can run again on a database that has them, and
// are plain strings with a literal id, because server/test/dup/migrations.ts reads both from this source.
// The seeded rows are frozen here. sync() corrects names and texts afterwards.
HubSchema.register({
  id: "0092_hub_inventory",
  statements: [
    "SET LOCAL lock_timeout = '10s'",
    `CREATE TABLE IF NOT EXISTS game.item_def (
  item_id       text PRIMARY KEY CHECK (item_id ~ '^[a-z][a-z0-9_]{1,47}$'),
  display_name  text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 40),
  item_type     text NOT NULL CHECK (item_type IN ('relic','pet','wearable','trophy','title','effect')),
  source_game   text REFERENCES game.game_ref (id),
  how_to        text NOT NULL DEFAULT '',
  art           jsonb NOT NULL DEFAULT '{}'::jsonb,
  uses          jsonb NOT NULL DEFAULT '{}'::jsonb,
  max_qty       integer NOT NULL DEFAULT 1 CHECK (max_qty BETWEEN 1 AND 9999),
  account_bound boolean NOT NULL DEFAULT true,
  starter       boolean NOT NULL DEFAULT false,
  mature        boolean NOT NULL DEFAULT false,
  status        text NOT NULL DEFAULT 'live' CHECK (status IN ('live','unreleased','retired')),
  sort          integer NOT NULL DEFAULT 1000
)`,
    `CREATE TABLE IF NOT EXISTS game.item_from_relic (
  item_id  text NOT NULL REFERENCES game.item_def (item_id),
  relic_id text NOT NULL,
  PRIMARY KEY (item_id, relic_id)
)`,
    // What owned_item_ids and grant_rule_items read must be there before the boot step: the starters, the
    // items that come with a Relic, and the items of the nine rules that exist. NULL source: the hub.
    `INSERT INTO game.item_def (item_id, display_name, item_type, source_game, how_to, art, uses, starter, mature, status, sort) VALUES
  ('pet_starter', 'Spark', 'pet', NULL, 'Everyone has it.', '{"model":"/world/v2/pets/pet_starter.glb"}', '{"hub":{"slot":"pet","kind":"look","text":"Follows you."}}', true, false, 'live', 300),
  ('pet_gorilla', 'Gorilla', 'pet', NULL, 'Everyone has it.', '{"model":"/world/v2/pets/pet_gorilla.glb"}', '{"hub":{"slot":"pet","kind":"look","text":"Follows you."}}', true, false, 'live', 310),
  ('pet_condor', 'Condor', 'pet', NULL, 'Everyone has it.', '{"model":"/world/v2/pets/pet_condor.glb"}', '{"hub":{"slot":"pet","kind":"look","text":"Follows you."}}', true, false, 'live', 320),
  ('pet_honk_sproto', 'Honk Sproto', 'pet', 'hpos10i', 'Clear Retro Rush Hills, act 2.', '{"model":"/world/v2/pets/pet_honk_sproto.glb"}', '{"hub":{"slot":"pet","kind":"look","text":"Follows you."}}', false, false, 'live', 340),
  ('pet_spiral_sproto', 'Spiral Sproto', 'pet', 'hpos10i', 'Clear Wizard Academy, act 2.', '{"model":"/world/v2/pets/pet_spiral_sproto.glb"}', '{"hub":{"slot":"pet","kind":"look","text":"Follows you."}}', false, false, 'live', 350),
  ('pet_mecha_sproto', 'Mecha Sproto', 'pet', 'nobu', 'Defeat the Bird.', '{"model":"/world/v2/pets/pet_mecha_sproto.glb"}', '{"hub":{"slot":"pet","kind":"look","text":"Follows you."}}', false, false, 'live', 360),
  ('pet_conehead_sproto', 'Conehead Sproto', 'pet', 'nobu', 'Defeat the Cat.', '{"model":"/world/v2/pets/pet_conehead_sproto.glb"}', '{"hub":{"slot":"pet","kind":"look","text":"Follows you."}}', false, false, 'live', 370),
  ('pet_presidential_sproto', 'Presidential Sproto', 'pet', 'sproto', 'Win the second fight of the Boss Gauntlet.', '{"model":"/world/v2/pets/pet_presidential_sproto.glb"}', '{"hub":{"slot":"pet","kind":"look","text":"Follows you."}}', false, false, 'live', 380),
  ('pet_moon_sproto', 'Moon Sproto', 'pet', 'peoples-bitcoin', 'Finish the Moonward quest.', '{"model":"/world/v2/pets/pet_moon_sproto.glb"}', '{"hub":{"slot":"pet","kind":"look","text":"Follows you."}}', false, true, 'live', 390),
  ('pet_sproto_pup', 'Sproto Pup', 'pet', 'peoples-bitcoin', 'Finish the Hatchery quest.', '{"model":"/world/v2/pets/pet_sproto_pup.glb"}', '{"hub":{"slot":"pet","kind":"look","text":"Follows you."}}', false, true, 'live', 400),
  ('pet_speed_sproto', 'Speed Sproto', 'pet', 'hpos10i', 'Comes with the HPOS10I Core.', '{"model":"/world/v2/pets/pet_speed_sproto.glb"}', '{"hub":{"slot":"pet","kind":"look","text":"Follows you."}}', false, false, 'live', 450),
  ('pet_runner', 'Runner Pet', 'pet', 'hpos10i', 'Comes with the HPOS10I Core.', '{"model":"/world/v2/pets/pet_runner.glb"}', '{"hub":{"slot":"pet","kind":"look","text":"Follows you."}}', false, false, 'live', 460),
  ('pet_president', 'President Pet', 'pet', 'peoples-bitcoin', 'Comes with the Genesis Block Shard.', '{"model":"/world/v2/pets/pet_president.glb"}', '{"hub":{"slot":"pet","kind":"look","text":"Follows you."}}', false, false, 'live', 470),
  ('pet_nobu', 'Nobu', 'pet', 'nobu', 'Comes with Cone''s Tip.', '{"model":"/world/v2/pets/pet_nobu.glb"}', '{"hub":{"slot":"pet","kind":"look","text":"Follows you."}}', false, false, 'live', 480),
  ('pet_duelist_sproto', 'Duelist Sproto', 'pet', 'sproto', 'Comes with the Archmage''s Crown.', '{"model":"/world/v2/pets/pet_duelist_sproto.glb"}', '{"hub":{"slot":"pet","kind":"look","text":"Follows you."}}', false, false, 'live', 490),
  ('pet_wizard', 'Wizard Pet', 'pet', 'sproto', 'Comes with the Archmage''s Crown.', '{"model":"/world/v2/pets/pet_wizard.glb"}', '{"hub":{"slot":"pet","kind":"look","text":"Follows you."}}', false, false, 'live', 500),
  ('pet_fighter', 'Fighter Pet', 'pet', 'sproto-fighter', 'Comes with the Tidebreaker Belt.', '{"model":"/world/v2/pets/pet_fighter.glb"}', '{"hub":{"slot":"pet","kind":"look","text":"Follows you."}}', false, false, 'live', 510),
  ('pet_mecha', 'Mecha Pet', 'pet', 'sproto-arcade', 'Comes with the Breakwater Coin.', '{"model":"/world/v2/pets/pet_mecha.glb"}', '{"hub":{"slot":"pet","kind":"look","text":"Follows you."}}', false, false, 'live', 520),
  ('pet_soldier', 'Soldier Pet', 'pet', 'sproto-shooter', 'Comes with the Dragon Scale.', '{"model":"/world/v2/pets/pet_soldier.glb"}', '{"hub":{"slot":"pet","kind":"look","text":"Follows you."}}', false, false, 'retired', 530),
  ('duel_staff_sproto', 'Sproto Staff', 'wearable', NULL, 'Everyone has it.', '{}', '{}', true, false, 'live', 600),
  ('duel_staff_momentum', 'Momentum Staff', 'wearable', 'hpos10i', 'Comes with the HPOS10I Core.', '{}', '{}', false, false, 'live', 610),
  ('duel_staff_moonward', 'Moonward Staff', 'wearable', 'peoples-bitcoin', 'Comes with the Genesis Block Shard.', '{}', '{}', false, false, 'live', 620),
  ('duel_staff_nobu', 'Nobu Staff', 'wearable', 'nobu', 'Comes with Cone''s Tip.', '{}', '{}', false, false, 'live', 630),
  ('duel_staff_fighter', 'Fighter Staff', 'wearable', 'sproto', 'Comes with the Archmage''s Crown.', '{}', '{}', false, false, 'live', 640),
  ('duel_staff_fighters_might', 'Fighter''s Might', 'wearable', 'sproto-fighter', 'Comes with the Tidebreaker Belt.', '{}', '{}', false, false, 'live', 650),
  ('duel_staff_alien_ray', 'Alien Ray Staff', 'wearable', 'sproto-arcade', 'Comes with the Breakwater Coin.', '{}', '{}', false, false, 'live', 660),
  ('duel_staff_shooter', 'Shooter Staff', 'wearable', 'sproto-shooter', 'Comes with the Dragon Scale.', '{}', '{}', false, false, 'retired', 670),
  ('hpos_skin_golden_sproto', 'Golden Sproto', 'wearable', 'peoples-bitcoin', 'Comes with the Genesis Block Shard.', '{}', '{}', false, false, 'live', 680),
  ('hpos_skin_nobu', 'Nobu Suit', 'wearable', 'nobu', 'Comes with Cone''s Tip or the Breakwater Coin.', '{}', '{}', false, false, 'live', 690),
  ('hpos_skin_tidebreaker', 'Tidebreaker Suit', 'wearable', 'sproto-fighter', 'Comes with the Tidebreaker Belt.', '{}', '{}', false, false, 'live', 700),
  ('hpos_cape_duelist', 'Duelist Cape', 'wearable', 'sproto', 'Comes with the Archmage''s Crown.', '{}', '{}', false, false, 'live', 710),
  ('nobu_clown_collar', 'Clown-Nose Collar', 'wearable', 'hpos10i', 'Comes with the HPOS10I Core.', '{}', '{}', false, false, 'live', 720),
  ('nobu_golden_collar', 'Golden Collar', 'wearable', 'peoples-bitcoin', 'Comes with the Genesis Block Shard.', '{}', '{}', false, false, 'live', 730),
  ('nobu_wizard_hat', 'Wizard Hat', 'wearable', 'sproto', 'Comes with the Archmage''s Crown.', '{}', '{}', false, false, 'live', 740),
  ('nobu_wizard_hat_2', 'Wizard Hat II', 'wearable', 'sproto-arcade', 'Comes with the Breakwater Coin.', '{}', '{}', false, false, 'live', 750),
  ('nobu_champions_crown', 'Champion''s Crown', 'wearable', 'sproto-fighter', 'Comes with the Tidebreaker Belt.', '{}', '{}', false, false, 'live', 760),
  ('pb_summon_speed_sproto', 'Speed Sproto Summon', 'wearable', 'hpos10i', 'Comes with the HPOS10I Core.', '{}', '{}', false, false, 'live', 770),
  ('pb_summon_nobu', 'Nobu Summon', 'wearable', 'nobu', 'Comes with Cone''s Tip.', '{}', '{}', false, false, 'live', 780),
  ('pb_summon_duelist_sproto', 'Duelist Sproto Summon', 'wearable', 'sproto', 'Comes with the Archmage''s Crown.', '{}', '{}', false, false, 'live', 790),
  ('pb_summon_champion_sproto', 'Champion Sproto Summon', 'wearable', 'sproto-fighter', 'Comes with the Tidebreaker Belt.', '{}', '{}', false, false, 'live', 800),
  ('hub_v_coin', 'V Coin', 'trophy', 'peoples-bitcoin', '', '{}', '{}', false, true, 'unreleased', 920),
  ('hub_life_medal', 'Life Medal', 'trophy', 'hpos10i', '', '{}', '{}', false, false, 'unreleased', 930)
ON CONFLICT (item_id) DO NOTHING`,
    `INSERT INTO game.item_from_relic (item_id, relic_id) VALUES
  ('nobu_clown_collar', 'hpos10i_core'),
  ('pb_summon_speed_sproto', 'hpos10i_core'),
  ('duel_staff_momentum', 'hpos10i_core'),
  ('pet_speed_sproto', 'hpos10i_core'),
  ('pet_runner', 'hpos10i_core'),
  ('hpos_skin_golden_sproto', 'genesis_shard'),
  ('nobu_golden_collar', 'genesis_shard'),
  ('duel_staff_moonward', 'genesis_shard'),
  ('pet_president', 'genesis_shard'),
  ('hpos_skin_nobu', 'cones_tip'),
  ('pb_summon_nobu', 'cones_tip'),
  ('duel_staff_nobu', 'cones_tip'),
  ('pet_nobu', 'cones_tip'),
  ('pb_summon_duelist_sproto', 'tinubu_crown'),
  ('nobu_wizard_hat', 'tinubu_crown'),
  ('hpos_cape_duelist', 'tinubu_crown'),
  ('pet_duelist_sproto', 'tinubu_crown'),
  ('duel_staff_fighter', 'tinubu_crown'),
  ('pet_wizard', 'tinubu_crown'),
  ('duel_staff_fighters_might', 'tidebreaker_belt'),
  ('nobu_champions_crown', 'tidebreaker_belt'),
  ('pb_summon_champion_sproto', 'tidebreaker_belt'),
  ('hpos_skin_tidebreaker', 'tidebreaker_belt'),
  ('pet_fighter', 'tidebreaker_belt'),
  ('duel_staff_alien_ray', 'breakwater_coin'),
  ('pet_mecha', 'breakwater_coin'),
  ('nobu_wizard_hat_2', 'breakwater_coin'),
  ('hpos_skin_nobu', 'breakwater_coin'),
  ('duel_staff_shooter', 'dragon_scale'),
  ('pet_soldier', 'dragon_scale')
ON CONFLICT (item_id, relic_id) DO NOTHING`,
    // No foreign key to item_def: one unexpected id in production would fail the migration. sync() logs such ids.
    "ALTER TABLE game.item_owned ADD COLUMN IF NOT EXISTS qty integer NOT NULL DEFAULT 1 CHECK (qty >= 1)",
    "ALTER TABLE game.item_ledger ADD COLUMN IF NOT EXISTS delta integer NOT NULL DEFAULT 1",
    "ALTER TABLE game.item_ledger ADD COLUMN IF NOT EXISTS event_type text",
    // The default comes in its own statement, so rows from before stay NULL: older, bought, or an operator's.
    "ALTER TABLE game.item_ledger ADD COLUMN IF NOT EXISTS trust text CHECK (trust IN ('reported','verified'))",
    `ALTER TABLE game.item_ledger ALTER COLUMN trust
  SET DEFAULT NULLIF(current_setting('hub.event_trust', true), '')`,
    "CREATE INDEX IF NOT EXISTS item_ledger_user ON game.item_ledger (user_id, seq DESC)",
    `ALTER TABLE game.item_rule
  ADD COLUMN IF NOT EXISTS trust     text    NOT NULL DEFAULT 'reported' CHECK (trust IN ('reported','verified')),
  ADD COLUMN IF NOT EXISTS enabled   boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS qty       integer NOT NULL DEFAULT 1 CHECK (qty >= 1),
  ADD COLUMN IF NOT EXISTS day_limit integer CHECK (day_limit >= 1),
  ADD COLUMN IF NOT EXISTS requires  text[]  NOT NULL DEFAULT '{}'`,
    // Until now this condition was written into apply_event.
    "UPDATE game.item_rule SET requires = ARRAY['pb_space_goggles'] WHERE item_id = 'hub_v_coin' AND requires = '{}'",
    `CREATE TABLE IF NOT EXISTS game.loadout (
  user_id    uuid NOT NULL,
  target     text NOT NULL,
  slots      jsonb NOT NULL DEFAULT '{}'::jsonb,
  seq        bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, target)
)`,
    "COMMENT ON TABLE game.loadout IS 'What an account wears: one row for the plaza (hub) and one per game. The plaza pet is in Nakama storage loadout/hub.'",
    `CREATE OR REPLACE FUNCTION game.owned_item_ids(p_user_id uuid) RETURNS text[]
LANGUAGE sql STABLE AS $fn$
  SELECT COALESCE(array_agg(item_id ORDER BY item_id), ARRAY[]::text[])
  FROM (
    SELECT d.item_id FROM game.item_def d WHERE d.starter
    UNION
    SELECT f.item_id FROM game.item_from_relic f
      JOIN game.relic_claim c ON c.relic_id = f.relic_id AND c.user_id = p_user_id
    UNION
    SELECT o.item_id FROM game.item_owned o WHERE o.user_id = p_user_id
  ) u
  WHERE item_id <> '' AND NOT EXISTS (
    SELECT 1 FROM game.item_owned_pending p WHERE p.user_id = p_user_id AND p.item_id = u.item_id)
$fn$`,
    // The caller holds the event:<user> lock. One account-wide cap covers what browsers report: 12 items a UTC day.
    `CREATE OR REPLACE FUNCTION game.grant_rule_items(
  p_user_id uuid, p_game_id text, p_event_id text, p_data jsonb
) RETURNS json LANGUAGE plpgsql AS $fn$
DECLARE
  v_verified boolean := COALESCE(current_setting('hub.event_trust', true), '') = 'verified';
  v_session  text := NULLIF(current_setting('hub.grant_session', true), '');
  v_day      date := (now() AT TIME ZONE 'utc')::date;
  v_out      text[] := ARRAY[]::text[];
  v_have integer; v_add integer; v_rows integer; v_used bigint; v_ref uuid; r record;
BEGIN
  FOR r IN
    SELECT i.item_id, i.qty, i.day_limit, d.max_qty
    FROM game.item_rule i
    JOIN game.item_def d ON d.item_id = i.item_id
    WHERE i.game_id = p_game_id AND i.event_type = p_event_id AND i.enabled
      AND i.match <> '{}'::jsonb AND i.match <@ COALESCE(p_data, '{}'::jsonb)
      AND d.status <> 'retired' AND NOT d.starter AND d.item_type <> 'relic'
      AND NOT EXISTS (SELECT 1 FROM game.item_from_relic f WHERE f.item_id = i.item_id)
      AND (v_verified OR (i.trust = 'reported' AND d.account_bound
                          AND d.item_type IN ('pet','wearable','trophy','effect')))
      AND i.requires <@ game.owned_item_ids(p_user_id)
      -- The hold trigger raises when there is no game session to note.
      AND (v_session IS NOT NULL OR NOT EXISTS (
            SELECT 1 FROM game.item_rule h WHERE h.item_id = i.item_id AND h.grant_hold))
      AND NOT EXISTS (SELECT 1 FROM game.item_ledger l
                      WHERE l.user_id = p_user_id AND l.item_id = i.item_id AND l.op = 'admin_revoke')
    ORDER BY i.item_id
  LOOP
    SELECT o.qty INTO v_have FROM game.item_owned o WHERE o.user_id = p_user_id AND o.item_id = r.item_id;
    v_add := LEAST(r.qty, r.max_qty - COALESCE(v_have, 0));
    CONTINUE WHEN v_add <= 0;
    IF r.day_limit IS NOT NULL THEN
      SELECT w.amount INTO v_used FROM game.earn_window w
        WHERE w.user_id = p_user_id AND w.bucket = 'item:' || r.item_id AND w.day = v_day;
      CONTINUE WHEN COALESCE(v_used, 0) >= r.day_limit;
    END IF;
    IF NOT v_verified THEN
      SELECT w.amount INTO v_used FROM game.earn_window w
        WHERE w.user_id = p_user_id AND w.bucket = 'items:reported' AND w.day = v_day;
      CONTINUE WHEN COALESCE(v_used, 0) >= 12;
    END IF;
    v_ref := gen_random_uuid();
    INSERT INTO game.item_owned (user_id, item_id, source, ref_id, qty)
      VALUES (p_user_id, r.item_id, 'event', v_ref, v_add)
      ON CONFLICT (user_id, item_id) DO UPDATE SET qty = game.item_owned.qty + EXCLUDED.qty
        WHERE game.item_owned.qty + EXCLUDED.qty <= r.max_qty;
    GET DIAGNOSTICS v_rows = ROW_COUNT;   -- 0 when the hold trigger moved it to pending
    CONTINUE WHEN v_rows = 0;
    INSERT INTO game.item_ledger (event_id, user_id, op, item_id, source, ref_id, delta, event_type, trust)
      VALUES (v_ref, p_user_id, 'grant_item', r.item_id, 'event', v_ref, v_add, p_event_id,
              CASE WHEN v_verified THEN 'verified' ELSE 'reported' END);
    INSERT INTO game.earn_window (user_id, bucket, day, amount)
      SELECT p_user_id, b.bucket, v_day, 1
      FROM unnest(ARRAY[CASE WHEN r.day_limit IS NOT NULL THEN 'item:' || r.item_id END,
                        CASE WHEN NOT v_verified THEN 'items:reported' END]) AS b(bucket)
      WHERE b.bucket IS NOT NULL
      ON CONFLICT (user_id, bucket, day) DO UPDATE SET amount = game.earn_window.amount + 1;
    v_out := v_out || r.item_id;
  END LOOP;
  RETURN to_json(v_out);
END
$fn$`,
    // 0083's body with three changes: the trust of this transaction comes first, a refused Ticket cap still
    // grants the event's items, and both item steps are grant_rule_items.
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
           -- 0092: who says this happened, for this transaction only. apply_server_event sets 'verified'.
           PERFORM set_config('hub.event_trust',
             CASE WHEN current_setting('hub.event_trust', true) = 'verified' THEN 'verified' ELSE 'reported' END, true);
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
                 -- 0092: its item too. Before, this branch returned first and the item was lost for good.
                 v_items := game.grant_rule_items(p_user_id, p_game_id, p_event_id, p_data);
                 v_response := v_credit || jsonb_build_object('relic_granted', v_relic IS NOT NULL, 'tickets', 0, 'granted_items', v_items);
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
           -- 0092: the items of every matching rule. Same transaction as the relic claim, before the
           -- idempotency insert, so a replay of this key returns the stored granted_items.
           v_items := game.grant_rule_items(p_user_id, p_game_id, p_event_id, p_data);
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
    // apply_event for server code that ran or replayed the event. Trust ends with the transaction. A plpgsql
    // function sets it and not a CTE in the caller's query: Postgres skips a CTE that nothing reads.
    `CREATE OR REPLACE FUNCTION game.apply_server_event(
  p_user_id uuid, p_session_id uuid, p_game_id text, p_event_id text,
  p_data jsonb, p_idem_key text, p_req_hash text
) RETURNS jsonb LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM set_config('hub.event_trust', 'verified', true);
  RETURN game.apply_event(p_user_id, p_session_id, p_game_id, p_event_id, p_data, p_idem_key, p_req_hash);
END
$fn$`,
    // A match result: the player may have no open game session. Items only, no Relic and no Tickets. A held
    // item is skipped, because holding notes the session.
    `CREATE OR REPLACE FUNCTION game.award_event(
  p_user_id uuid, p_game_id text, p_event_id text, p_data jsonb, p_idem_key text, p_req_hash text
) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_hash bytea := decode(p_req_hash, 'hex');
  v_response jsonb;
  v_existing_hash bytea;
BEGIN
  PERFORM set_config('hub.event_trust', 'verified', true);
  PERFORM pg_advisory_xact_lock(hashtextextended('event:' || p_user_id::text, 0));
  SELECT response, req_hash INTO v_response, v_existing_hash
  FROM game.idempotency WHERE user_id = p_user_id AND key = p_idem_key;
  IF FOUND THEN
    IF v_existing_hash <> v_hash THEN
      RETURN jsonb_build_object('error', 'idempotency_mismatch');
    END IF;
    RETURN v_response;
  END IF;
  -- A match can end after its player deleted the account. The ledger keeps the first grant of an item, so a second
  -- one would count as one too many for good.
  IF NOT EXISTS (SELECT 1 FROM users WHERE id = p_user_id) THEN
    RETURN jsonb_build_object('granted_items', '[]'::jsonb);
  END IF;
  v_response := jsonb_build_object('granted_items', game.grant_rule_items(p_user_id, p_game_id, p_event_id, p_data));
  INSERT INTO game.idempotency (user_id, key, rpc, req_hash, response)
  VALUES (p_user_id, p_idem_key, 'inventory.award', v_hash, v_response);
  RETURN v_response;
END
$fn$`,
    `CREATE OR REPLACE FUNCTION game.claim_server_relic(
  p_user_id uuid, p_session_id uuid, p_game_id text, p_event_id text, p_data jsonb
) RETURNS text LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM set_config('hub.event_trust', 'verified', true);
  RETURN game.claim_event_relic(p_user_id, p_session_id, p_game_id, p_event_id, p_data);
END
$fn$`,
    // For operators, in SQL. The ledger row is what blocks every later grant by a rule, so it is written also
    // when the account has nothing yet. To undo it: an item_owned row (source 'meta') and a grant_item ledger
    // row with the same ref_id.
    `CREATE OR REPLACE FUNCTION game.revoke_item(p_user_id uuid, p_item_id text, p_note text) RETURNS jsonb
LANGUAGE plpgsql AS $fn$
DECLARE
  v_qty integer;
  v_pending integer;
BEGIN
  IF p_user_id IS NULL OR COALESCE(p_item_id, '') = '' THEN
    RETURN jsonb_build_object('error', 'unknown_item');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('event:' || p_user_id::text, 0));
  IF EXISTS (SELECT 1 FROM game.item_def WHERE item_id = p_item_id AND (starter OR item_type = 'relic'))
     OR EXISTS (SELECT 1 FROM game.item_from_relic WHERE item_id = p_item_id) THEN
    RETURN jsonb_build_object('error', 'not_revocable');
  END IF;
  -- An id that is nowhere is a typing mistake: a note for it would block nothing.
  IF NOT EXISTS (SELECT 1 FROM game.item_def WHERE item_id = p_item_id)
     AND NOT EXISTS (SELECT 1 FROM game.item_owned WHERE user_id = p_user_id AND item_id = p_item_id)
     AND NOT EXISTS (SELECT 1 FROM game.item_owned_pending WHERE user_id = p_user_id AND item_id = p_item_id) THEN
    RETURN jsonb_build_object('error', 'unknown_item');
  END IF;
  DELETE FROM game.item_owned WHERE user_id = p_user_id AND item_id = p_item_id RETURNING qty INTO v_qty;
  DELETE FROM game.item_owned_pending WHERE user_id = p_user_id AND item_id = p_item_id;
  GET DIAGNOSTICS v_pending = ROW_COUNT;
  INSERT INTO game.item_ledger (event_id, user_id, op, item_id, source, delta)
  VALUES (gen_random_uuid(), p_user_id, 'admin_revoke', p_item_id, 'admin: ' || COALESCE(p_note, ''), -COALESCE(v_qty, 0));
  RETURN jsonb_build_object('revoked', COALESCE(v_qty, 0), 'pending', v_pending > 0);
END
$fn$`,
    // The boot step: all of the bundle's catalog or none of it. Only rows that differ are written, so an
    // ordinary boot writes nothing. No row is deleted, and enabled and grant_hold of a rule that exists stay as
    // an operator left them. The lock and the fixed order let two servers start at once.
    `CREATE OR REPLACE FUNCTION game.sync_items(p_items jsonb, p_pairs jsonb, p_rules jsonb) RETURNS jsonb
LANGUAGE plpgsql AS $fn$
DECLARE
  v_items integer; v_pairs integer; v_rules integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('item_catalog', 0));
  INSERT INTO game.item_def AS d (item_id, display_name, item_type, source_game, how_to, art, uses, max_qty, account_bound, starter, mature, status, sort)
  SELECT w.id, w.name, w.type, NULLIF(w."sourceGame", 'hub'), w."howTo", w.art, w.uses, w."maxQty", w."accountBound", w.starter, w.mature, w.status, w.sort
  FROM jsonb_to_recordset(p_items) AS w(id text, name text, type text, "sourceGame" text, "howTo" text, art jsonb, uses jsonb,
    "maxQty" integer, "accountBound" boolean, starter boolean, mature boolean, status text, sort integer)
  WHERE NOT EXISTS (
    SELECT 1 FROM game.item_def h WHERE h.item_id = w.id
      AND (h.display_name, h.item_type, h.source_game, h.how_to, h.art, h.uses, h.max_qty, h.account_bound, h.starter, h.mature, h.status, h.sort)
        IS NOT DISTINCT FROM (w.name, w.type, NULLIF(w."sourceGame", 'hub'), w."howTo", w.art, w.uses, w."maxQty", w."accountBound", w.starter, w.mature, w.status, w.sort))
  ORDER BY w.id
  ON CONFLICT (item_id) DO UPDATE SET display_name = EXCLUDED.display_name, item_type = EXCLUDED.item_type,
    source_game = EXCLUDED.source_game, how_to = EXCLUDED.how_to, art = EXCLUDED.art, uses = EXCLUDED.uses,
    max_qty = EXCLUDED.max_qty, account_bound = EXCLUDED.account_bound, starter = EXCLUDED.starter,
    mature = EXCLUDED.mature, status = EXCLUDED.status, sort = EXCLUDED.sort;
  GET DIAGNOSTICS v_items = ROW_COUNT;
  INSERT INTO game.item_from_relic (item_id, relic_id)
  SELECT w.item, w.relic FROM jsonb_to_recordset(p_pairs) AS w(item text, relic text)
  WHERE NOT EXISTS (SELECT 1 FROM game.item_from_relic h WHERE h.item_id = w.item AND h.relic_id = w.relic)
  ORDER BY w.item, w.relic
  ON CONFLICT (item_id, relic_id) DO NOTHING;
  GET DIAGNOSTICS v_pairs = ROW_COUNT;
  INSERT INTO game.item_rule AS r (game_id, event_type, item_id, match, grant_hold, trust, qty, day_limit, requires)
  SELECT w.game, w.event, w."itemId", w.match, w.held, w.trust, w.qty, w."dayLimit", ARRAY(SELECT jsonb_array_elements_text(w.requires))
  FROM jsonb_to_recordset(p_rules) AS w(game text, event text, "itemId" text, match jsonb, held boolean, trust text, qty integer,
    "dayLimit" integer, requires jsonb)
  WHERE NOT EXISTS (
    SELECT 1 FROM game.item_rule h WHERE h.game_id = w.game AND h.event_type = w.event AND h.item_id = w."itemId"
      AND (h.match, h.trust, h.qty, h.day_limit, h.requires)
        IS NOT DISTINCT FROM (w.match, w.trust, w.qty, w."dayLimit", ARRAY(SELECT jsonb_array_elements_text(w.requires))))
  ORDER BY w.game, w.event, w."itemId"
  ON CONFLICT (game_id, event_type, item_id) DO UPDATE SET match = EXCLUDED.match, trust = EXCLUDED.trust,
    qty = EXCLUDED.qty, day_limit = EXCLUDED.day_limit, requires = EXCLUDED.requires;
  GET DIAGNOSTICS v_rules = ROW_COUNT;
  RETURN jsonb_build_object('items', v_items, 'pairs', v_pairs, 'rules', v_rules);
END
$fn$`,
    // What an account owns, each id once, with where it is from: the Relic itself, a stored row, a Relic it
    // comes with, or a starter. The same ids as owned_item_ids plus relic_claim.
    `CREATE OR REPLACE FUNCTION game.inventory_items(p_user_id uuid) RETURNS jsonb
LANGUAGE sql STABLE AS $fn$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', o.id, 'qty', o.qty,
      'acquiredAt', floor(extract(epoch FROM o.at) * 1000)::bigint, 'from', o.src) ORDER BY o.id), '[]'::jsonb)
  FROM (
    SELECT DISTINCT ON (a.id) a.id, a.qty, a.at, a.src
    FROM (
      SELECT c.relic_id AS id, 1 AS qty, c.claimed_at AS at, 'relic' AS src, 1 AS rank
        FROM game.relic_claim c WHERE c.user_id = p_user_id
      UNION ALL
      SELECT i.item_id, i.qty, i.acquired_at, i.source, 2 FROM game.item_owned i WHERE i.user_id = p_user_id
      UNION ALL
      SELECT f.item_id, 1, min(c.claimed_at), 'derived', 3
        FROM game.item_from_relic f JOIN game.relic_claim c ON c.relic_id = f.relic_id AND c.user_id = p_user_id
        GROUP BY f.item_id
      UNION ALL
      SELECT d.item_id, 1, NULL, 'starter', 4 FROM game.item_def d WHERE d.starter
    ) a
    WHERE a.id <> '' AND NOT EXISTS (
      SELECT 1 FROM game.item_owned_pending p WHERE p.user_id = p_user_id AND p.item_id = a.id)
    ORDER BY a.id, a.rank
  ) o
$fn$`,
    // Which of these accounts said yes to 18+. The table belongs to migration 0091 (hub-identity): without it,
    // or when it cannot be read, the answer is no for everyone. The second case is a warning in the Postgres log.
    `CREATE OR REPLACE FUNCTION game.mature_ok_ids(p_user_ids uuid[]) RETURNS uuid[]
LANGUAGE plpgsql STABLE AS $fn$
DECLARE
  v_ids uuid[];
BEGIN
  IF to_regclass('game.account_identity') IS NULL THEN
    RETURN ARRAY[]::uuid[];
  END IF;
  EXECUTE 'SELECT array_agg(user_id) FROM game.account_identity WHERE user_id = ANY ($1) AND mature_ok_at IS NOT NULL'
    INTO v_ids USING p_user_ids;
  RETURN COALESCE(v_ids, ARRAY[]::uuid[]);
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'mature_ok_ids: 18+ items are hidden for everyone: %', SQLERRM;
  RETURN ARRAY[]::uuid[];
END
$fn$`,
    // loadout.equip from the session check on. The RPC has checked the target, the slot and that the item fits
    // it. A repeated call answers ok and writes nothing. Null empties the slot on purpose.
    `CREATE OR REPLACE FUNCTION game.equip_item(
  p_user_id uuid, p_session_id uuid, p_target text, p_slot text, p_item_id text, p_seq bigint
) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_item jsonb := COALESCE(to_jsonb(p_item_id), 'null'::jsonb);
  v_slots jsonb;
  v_seq bigint;
  v_at timestamptz;
  v_reason text;
  v_written boolean := false;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('loadout:' || p_user_id::text, 0));
  -- Nakama's deletion of the account waits for this row, so the clean-up after it finds what is written here.
  PERFORM 1 FROM users WHERE id = p_user_id FOR KEY SHARE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'session_closed');
  END IF;
  IF p_session_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM game.game_session
    WHERE session_id = p_session_id AND user_id = p_user_id AND game_id = p_target
      AND state = 'open' AND lease_until > now() AND ticket_redeemed_at IS NOT NULL
  ) THEN
    RETURN jsonb_build_object('error', 'session_closed');
  END IF;
  SELECT slots, seq, updated_at INTO v_slots, v_seq, v_at
  FROM game.loadout WHERE user_id = p_user_id AND target = p_target;
  IF NOT FOUND THEN
    v_slots := '{}'::jsonb;
    v_seq := 0;
  END IF;
  IF p_seq < v_seq OR (p_seq = v_seq AND (v_slots -> p_slot) IS DISTINCT FROM v_item) THEN
    v_reason := 'stale_seq';
  ELSIF p_seq > v_seq THEN
    IF p_item_id IS NOT NULL AND NOT (p_item_id = ANY (game.owned_item_ids(p_user_id)))
       AND NOT EXISTS (SELECT 1 FROM game.relic_claim WHERE user_id = p_user_id AND relic_id = p_item_id) THEN
      v_reason := 'not_owned';
    ELSE
      INSERT INTO game.loadout AS l (user_id, target, slots, seq, updated_at)
      VALUES (p_user_id, p_target, jsonb_build_object(p_slot, v_item), p_seq, now())
      ON CONFLICT (user_id, target) DO UPDATE
        SET slots = l.slots || EXCLUDED.slots, seq = EXCLUDED.seq, updated_at = EXCLUDED.updated_at
      RETURNING slots, seq, updated_at INTO v_slots, v_seq, v_at;
      v_written := true;
    END IF;
  END IF;
  RETURN jsonb_build_object('ok', v_reason IS NULL, 'reason', v_reason, 'written', v_written, 'slots', v_slots, 'seq', v_seq,
    'updatedAt', COALESCE(floor(extract(epoch FROM v_at) * 1000)::bigint, 0));
END
$fn$`,
    // 0091's function (hub-identity) with one line more, for the loadout. A server that is rolled back to 0091 deletes
    // an account with this function only. A test compares the two: a change there has to come here too.
    `CREATE OR REPLACE FUNCTION game.account_erase_run(p_user uuid)
RETURNS boolean LANGUAGE plpgsql AS $fn$
BEGIN
  IF EXISTS (SELECT 1 FROM users WHERE id = p_user) THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('portal:' || p_user::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('event:' || p_user::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('economy:' || p_user::text, 0));
  UPDATE game.game_session SET state = 'closed' WHERE user_id = p_user AND state = 'open';
  DELETE FROM game.account_identity WHERE user_id = p_user;
  DELETE FROM game.progress_import WHERE user_id = p_user;
  DELETE FROM game.account_mail WHERE user_id = p_user;
  DELETE FROM game.recovery_code WHERE user_id = p_user;
  DELETE FROM game.auth_ticket WHERE user_id = p_user;
  DELETE FROM game.portal_attempt WHERE user_id = p_user;
  DELETE FROM game.play_lease WHERE user_id = p_user;
  DELETE FROM game.godmode_user WHERE user_id = p_user;
  DELETE FROM game.fault_arm WHERE user_id = p_user;
  DELETE FROM game.chat_mute WHERE user_id = p_user;
  DELETE FROM game.loadout WHERE user_id = p_user;
  DELETE FROM game.item_owned WHERE user_id = p_user;
  DELETE FROM game.item_owned_pending WHERE user_id = p_user;
  DELETE FROM game.relic_claim_pending WHERE user_id = p_user;
  DELETE FROM game.score_best WHERE user_id = p_user;
  DELETE FROM game.ranked_score WHERE user_id = p_user;
  DELETE FROM game.chat_report WHERE target = p_user;
  -- The channel of a direct chat is made of both players' ids, also in a report about the other one.
  UPDATE game.chat_report SET reporter = NULLIF(reporter, p_user),
    channel_id = CASE WHEN strpos(channel_id, p_user::text) > 0 THEN '' ELSE channel_id END
  WHERE reporter = p_user OR strpos(channel_id, p_user::text) > 0;
  DELETE FROM game.feedback_image WHERE feedback_id IN (SELECT id FROM game.feedback WHERE user_id = p_user);
  -- The history of a report has no id, only the name it was sent under. So before that name goes.
  UPDATE game.feedback_event e SET by_name = 'Deleted player' FROM game.feedback f
  WHERE f.id = e.feedback_id AND f.user_id = p_user AND e.by_name = f.username;
  UPDATE game.feedback SET username = 'Deleted player', meta = '{}'::jsonb, has_image = false WHERE user_id = p_user;
  -- Rows of the server, not of the player: Nakama leaves them.
  DELETE FROM storage WHERE user_id = '00000000-0000-0000-0000-000000000000'
    AND ((collection = 'coop_verified_progress' AND key = p_user::text)
      OR (collection = 'sproto_sa_rl' AND key = 'sproto:sa:u:' || p_user::text)
      OR (collection = 'sproto_coop' AND key LIKE 'ckpt:%' AND jsonb_exists(value->'names', p_user::text)));
  -- Once more in a day: a Coop battle that is still running saves the names of its players again.
  DELETE FROM game.account_erase WHERE user_id = p_user AND erased_at < now() - interval '1 day';
  IF NOT FOUND THEN
    INSERT INTO game.account_erase AS e (user_id, erased_at) VALUES (p_user, now())
    ON CONFLICT (user_id) DO UPDATE SET erased_at = COALESCE(e.erased_at, now());
  END IF;
  RETURN true;
END;
$fn$`,
    "SET LOCAL lock_timeout = DEFAULT",
  ],
});

namespace HubInventory {
  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  /** The largest whole number JSON keeps exactly. */
  var MAX_SAFE = 9007199254740991;
  var DAY_MS = 86400000;
  var MINUTE_MS = 60000;
  var GET_PER_MINUTE = 30;
  var EQUIP_PER_MINUTE = 60;
  /** Most accounts lookOf reads at once: a full plaza shard. */
  var LOOK_MAX = 100;
  /** Which thing worn in the plaza wins when two fit the same slot of a game. */
  var PLAZA_ORDER = ["trail", "outfit", "held", "pet"];

  type Json = { [key: string]: unknown };
  /** Slot to item id. Null: empty on purpose. */
  type Slots = { [slot: string]: string | null };
  /** Slot to item id: what is shown. */
  export type Look = { [slot: string]: string };

  interface WornRow {
    target: string;
    slots: Slots;
    seq: number;
    updatedAt: number;
  }

  /** What one account's look is made of. */
  interface Wearer {
    hub: Slots;
    game: Slots;
    pet: string | null;
    owned: { [id: string]: boolean };
    matureOk: boolean;
  }

  export interface AwardWho {
    userId: string;
    game: string;
  }

  function has(map: object, key: string): boolean {
    return Object.prototype.hasOwnProperty.call(map, key);
  }

  function isObject(value: unknown): value is Json {
    return !!value && typeof value === "object" && Object.prototype.toString.call(value) !== "[object Array]";
  }

  function fail(code: string): string {
    return JSON.stringify({ error: code, message: code });
  }

  function def(id: string): ItemCatalog.Item | null {
    for (var i = 0; i < ItemCatalog.ITEMS.length; i++) if (ItemCatalog.ITEMS[i].id === id) return ItemCatalog.ITEMS[i];
    return null;
  }

  /** The slot an item fills at a target, or "". */
  function slotOf(item: ItemCatalog.Item | null, target: string): string {
    return item && has(item.uses, target) ? item.uses[target].slot : "";
  }

  function slotsOf(target: string): string[] {
    return has(ItemCatalog.SLOTS, target) ? ItemCatalog.SLOTS[target] : [];
  }

  /** Sorted keys, as the other request hashes. */
  function stable(value: unknown): string {
    if (value === null || typeof value !== "object") return JSON.stringify(value) || "null";
    var parts: string[] = [];
    if (Object.prototype.toString.call(value) === "[object Array]") {
      var list = value as unknown[];
      for (var i = 0; i < list.length; i++) parts.push(stable(list[i]));
      return "[" + parts.join(",") + "]";
    }
    var obj = value as Json;
    var keys = Object.keys(obj).sort();
    for (var j = 0; j < keys.length; j++) parts.push(JSON.stringify(keys[j]) + ":" + stable(obj[keys[j]]));
    return "{" + parts.join(",") + "}";
  }

  /** One JSON cell named `result`. A missing one throws: no answer is not an empty answer. */
  function queryJson(nk: nkruntime.Nakama, sql: string, args: unknown[]): unknown {
    var rows = nk.sqlQuery(sql, args);
    var raw = rows && rows.length ? rows[0].result : undefined;
    if (raw === undefined || raw === null) throw new Error("empty_result");
    return typeof raw === "string" ? (JSON.parse(raw) as unknown) : raw;
  }

  function request(payload: string): Json | null {
    if (!payload || payload.length > 8192) return null;
    try {
      var body = JSON.parse(payload) as unknown;
      return isObject(body) && body.v === 1 ? body : null;
    } catch (_e) {
      return null;
    }
  }

  /** The game of a game session, or "" in the plaza. */
  function sessionGame(ctx: nkruntime.Context): string {
    var vars = ctx.vars || {};
    if (vars.scope !== "game") return "";
    if (!vars.game || !vars.sid || !GameRegistry.canOpenSession(vars.game) || !UUID.test(vars.sid)) throw new Error("not_game_session");
    return vars.game;
  }

  /**
   * May this answer name the item? 18+ items wait for the account's yes, except in the 18+ game itself.
   * An id without a catalog row cannot be checked or drawn, so it stays out too.
   */
  function mayShow(id: string, target: string, matureOk: boolean): boolean {
    var item = def(id);
    if (!item) return false;
    if (!item.mature || matureOk) return true;
    var game = GameRegistry.get(target);
    return !!game && game.mature;
  }

  function asSlots(value: unknown): Slots {
    var out: Slots = {};
    if (!isObject(value)) return out;
    for (var slot in value) {
      if (!has(value, slot)) continue;
      var id = value[slot];
      if (id === null || (typeof id === "string" && id)) out[slot] = id as string | null;
    }
    return out;
  }

  function visibleSlots(slots: Slots, target: string, matureOk: boolean): Slots {
    var out: Slots = {};
    for (var slot in slots) {
      if (!has(slots, slot)) continue;
      var id = slots[slot];
      if (id === null || mayShow(id, target, matureOk)) out[slot] = id;
    }
    return out;
  }

  /**
   * What an account shows at a target (contract section 6.3): the target's own choice, else what is worn in
   * the plaza and fits. Only what the account still owns.
   */
  function look(target: string, who: Wearer): Look {
    var out: Look = {};
    var show = function (slot: string, id: string | null | undefined): void {
      if (id && who.owned[id] && mayShow(id, target, who.matureOk)) out[slot] = id;
    };
    var own = target === "hub" ? who.hub : who.game;
    var slots = slotsOf(target);
    for (var i = 0; i < slots.length; i++) {
      var slot = slots[i];
      if (has(own, slot)) {
        show(slot, own[slot]);
        continue;
      }
      for (var p = 0; p < PLAZA_ORDER.length; p++) {
        var from = PLAZA_ORDER[p] === "pet" ? who.pet : who.hub[PLAZA_ORDER[p]];
        if (!from || slotOf(def(from), target) !== slot) continue;
        show(slot, from);
        break;
      }
    }
    // The title is the account's, whatever the game does with it.
    show("title", who.hub.title);
    if (target === "hub") show("pet", who.pet);
    return out;
  }

  var LOOK_SQL = [
    "SELECT COALESCE(json_agg(json_build_object(",
    "  'u', u.id::text,",
    "  'hub', (SELECT l.slots FROM game.loadout l WHERE l.user_id = u.id AND l.target = 'hub'),",
    "  'game', (SELECT l.slots FROM game.loadout l WHERE l.user_id = u.id AND l.target = $2),",
    "  'owned', to_json(game.owned_item_ids(u.id) || ARRAY(SELECT c.relic_id FROM game.relic_claim c WHERE c.user_id = u.id)),",
    "  'mature', u.id = ANY (m.ids)",
    ")), '[]'::json)::text AS result",
    "FROM (SELECT t.id::uuid AS id FROM jsonb_array_elements_text($1::jsonb) AS t(id)) u,",
    // OFFSET 0: asked once for all of them, not once for each.
    "  (SELECT game.mature_ok_ids(ARRAY(SELECT t.id::uuid FROM jsonb_array_elements_text($1::jsonb) AS t(id))) AS ids OFFSET 0) m",
  ].join("\n");

  /** What each account shows at one target, for rosters and lobbies. At most 100 accounts a call. */
  export function lookOf(nk: nkruntime.Nakama, userIds: string[], target: string): { [userId: string]: Look } {
    var ids: string[] = [];
    for (var i = 0; i < userIds.length; i++) if (UUID.test(userIds[i]) && ids.indexOf(userIds[i]) < 0) ids.push(userIds[i]);
    var out: { [userId: string]: Look } = {};
    if (!ids.length) return out;
    if (ids.length > LOOK_MAX) throw new Error("look_too_many");
    var rows = queryJson(nk, LOOK_SQL, [JSON.stringify(ids), target]) as Json[];
    var pets = HubPets.chosenPets(nk, ids);
    for (var r = 0; r < rows.length; r++) {
      var userId = String(rows[r].u);
      out[userId] = look(target, {
        hub: asSlots(rows[r].hub),
        game: asSlots(rows[r].game),
        pet: has(pets, userId) ? pets[userId] : null,
        owned: ownedMap(rows[r].owned),
        matureOk: rows[r].mature === true,
      });
    }
    return out;
  }

  function ownedMap(ids: unknown): { [id: string]: boolean } {
    var out: { [id: string]: boolean } = {};
    var list = Object.prototype.toString.call(ids) === "[object Array]" ? (ids as unknown[]) : [];
    for (var i = 0; i < list.length; i++) if (typeof list[i] === "string") out[list[i] as string] = true;
    return out;
  }

  /** What this session's target shows, for profile.get. Throws when it cannot be read. */
  export function shownFor(nk: nkruntime.Nakama, ctx: nkruntime.Context): Look {
    var userId = ctx.userId || "";
    return lookOf(nk, [userId], sessionGame(ctx) || "hub")[userId] || {};
  }

  var GET_SQL = [
    "SELECT json_build_object(",
    "  'items', game.inventory_items($1::uuid),",
    "  'rows', COALESCE((SELECT json_agg(json_build_object('target', l.target, 'slots', l.slots, 'seq', l.seq,",
    "      'updatedAt', floor(extract(epoch FROM l.updated_at) * 1000)::bigint))",
    "    FROM game.loadout l WHERE l.user_id = $1::uuid AND ($2 = 'hub' OR l.target IN ('hub', $2))), '[]'::json),",
    "  'mature', $1::uuid = ANY (game.mature_ok_ids(ARRAY[$1::uuid])),",
    "  'now', floor(extract(epoch FROM now()) * 1000)::bigint",
    ")::text AS result",
  ].join("\n");

  function wornRow(rows: Json[], target: string, session: string, matureOk: boolean): WornRow {
    for (var i = 0; i < rows.length; i++) if (rows[i].target === target) return asRow(rows[i], session, matureOk);
    return { target: target, slots: {}, seq: 0, updatedAt: 0 };
  }

  function asRow(row: Json, session: string, matureOk: boolean): WornRow {
    return {
      target: String(row.target),
      slots: visibleSlots(asSlots(row.slots), session, matureOk),
      seq: Number(row.seq) || 0,
      updatedAt: Number(row.updatedAt) || 0,
    };
  }

  /** For the plaza's items panel: the row of each live game this account changed something in, by game id. */
  function gameRows(rows: Json[], matureOk: boolean): WornRow[] {
    var out: WornRow[] = [];
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].target !== "hub" && GameRegistry.isLive(String(rows[i].target))) out.push(asRow(rows[i], "hub", matureOk));
    }
    out.sort(function (a, b) {
      return a.target < b.target ? -1 : 1;
    });
    return out;
  }

  /** inventory.get, any signed-in session: the catalog when the client's copy is old, what the account owns, and what it wears. */
  export function get(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    if (!ctx.userId || !UUID.test(ctx.userId)) return fail("unauthorized");
    var userId = ctx.userId;
    var game = sessionGame(ctx);
    var session = game || "hub";
    var body = request(payload);
    if (!body || (body.catalogVersion !== undefined && typeof body.catalogVersion !== "string")) return fail("bad_json");
    if (!HubRealtimeRpc.allow(nk, "inventory:" + userId, GET_PER_MINUTE, MINUTE_MS, Date.now())) return fail("rate_limited");
    var answer: Json;
    try {
      var read = queryJson(nk, GET_SQL, [userId, session]) as Json;
      var pets = HubPets.chosenPets(nk, [userId]);
      var matureOk = read.mature === true;
      var rows = read.rows as Json[];
      var all = read.items as { id: string }[];
      var items: { id: string }[] = [];
      var owned: { [id: string]: boolean } = {};
      for (var i = 0; i < all.length; i++) {
        owned[all[i].id] = true;
        if (mayShow(all[i].id, session, matureOk)) items.push(all[i]);
      }
      var hubSlots: Slots = {};
      var gameSlots: Slots = {};
      for (var r = 0; r < rows.length; r++) {
        if (rows[r].target === "hub") hubSlots = asSlots(rows[r].slots);
        else if (rows[r].target === game) gameSlots = asSlots(rows[r].slots);
      }
      var worn: Json = {
        hub: wornRow(rows, "hub", session, matureOk),
        game: game ? wornRow(rows, game, session, matureOk) : null,
      };
      if (!game) worn.games = gameRows(rows, matureOk);
      answer = {
        ok: true,
        v: 1,
        catalogVersion: ItemCatalog.VERSION,
        matureOk: matureOk,
        items: items,
        worn: worn,
        shown: look(session, { hub: hubSlots, game: gameSlots, pet: has(pets, userId) ? pets[userId] : null, owned: owned, matureOk: matureOk }),
        serverTime: Number(read.now),
      };
    } catch (e) {
      // Never an empty inventory instead: the player would think the items are gone.
      logger.error("inventory read failed user " + userId + ": " + String(e));
      return fail("inventory_unavailable");
    }
    if (body.catalogVersion !== ItemCatalog.VERSION) {
      answer.catalog = ItemCatalog.ITEMS;
      answer.targetNames = ItemCatalog.TARGET_NAMES;
    }
    return JSON.stringify(answer);
  }

  var EQUIP_SQL = "SELECT game.equip_item($1::uuid, $2::uuid, $3::text, $4::text, $5::text, $6::bigint)::text AS result";
  var ROW_SQL = [
    "SELECT json_build_object('slots', l.slots, 'seq', l.seq, 'updatedAt', floor(extract(epoch FROM l.updated_at) * 1000)::bigint)::text AS result",
    "FROM game.loadout l WHERE l.user_id = $1::uuid AND l.target = $2",
  ].join("\n");
  var MATURE_SQL = "SELECT ($1::uuid = ANY (game.mature_ok_ids(ARRAY[$1::uuid])))::text AS result";

  /** loadout.equip: one slot of one target. The checks run in the order of the contract's table (section 9.2). */
  export function equip(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    if (!ctx.userId || !UUID.test(ctx.userId)) return fail("unauthorized");
    var userId = ctx.userId;
    var game = sessionGame(ctx);
    var body = request(payload);
    if (!body) return fail("bad_json");
    var target = body.target;
    var slot = body.slot;
    var itemId = body.itemId;
    var seq = body.seq;
    if (typeof target !== "string" || typeof slot !== "string" || !slot) return fail("bad_json");
    if (itemId !== null && (typeof itemId !== "string" || !itemId)) return fail("bad_json");
    // More than a day ahead of the hub's clock is refused: one huge seq would lock the row for good.
    if (typeof seq !== "number" || !isFinite(seq) || Math.floor(seq) !== seq || seq <= 0 || seq > MAX_SAFE || seq > Date.now() + DAY_MS) return fail("bad_json");
    if (!HubRealtimeRpc.allow(nk, "equip:" + userId, EQUIP_PER_MINUTE, MINUTE_MS, Date.now())) return fail("rate_limited");
    if (target !== "hub" && !GameRegistry.isLive(target)) return fail("bad_target");
    if (game && target === "hub") return fail("not_hub_session");
    if (game && target !== game) return fail("wrong_game");

    var fits = slotsOf(target).indexOf(slot) >= 0 && (itemId === null || slotOf(def(itemId), target) === slot);
    if (!fits) {
      var stored = cell(nk, ROW_SQL, [userId, target]);
      var row: Json = stored ? (typeof stored === "string" ? (JSON.parse(stored) as Json) : (stored as Json)) : {};
      return equipAnswer(nk, userId, target, game || "hub", row, "bad_slot");
    }
    var sid = game && ctx.vars ? ctx.vars.sid : null;
    var result = queryJson(nk, EQUIP_SQL, [userId, sid, target, slot, itemId, seq]) as Json;
    if (result.error) return fail(String(result.error));
    if (result.written === true && target === "hub") notifyLook(nk, logger, userId);
    return equipAnswer(nk, userId, target, game || "hub", result, typeof result.reason === "string" ? result.reason : "");
  }

  function cell(nk: nkruntime.Nakama, sql: string, args: unknown[]): unknown {
    var rows = nk.sqlQuery(sql, args);
    return rows && rows.length ? rows[0].result : null;
  }

  /** The 18+ answer is read here, after the write: a "no" from before the change then always counts in this answer. */
  function equipAnswer(nk: nkruntime.Nakama, userId: string, target: string, session: string, row: Json, reason: string): string {
    var matureOk = String(cell(nk, MATURE_SQL, [userId])) === "true";
    var answer: Json = {
      ok: !reason,
      v: 1,
      target: target,
      slots: visibleSlots(asSlots(row.slots), session, matureOk),
      seq: Number(row.seq) || 0,
      updatedAt: Number(row.updatedAt) || 0,
    };
    if (reason) answer.reason = reason;
    return JSON.stringify(answer);
  }

  /**
   * Tells every plaza shard that this account changed its look. The signal carries no look: the shard that
   * has the player reads it. Best effort, as for the pet (pets.ts): a shard that misses it shows the new look
   * on the player's next join.
   */
  function notifyLook(nk: nkruntime.Nakama, logger: nkruntime.Logger, userId: string): void {
    try {
      var matches = nk.matchList(100, true, null, null, null, "+label.game:hub") || [];
      var data = JSON.stringify({ op: "look", u: userId });
      for (var i = 0; i < matches.length; i++) {
        try {
          nk.matchSignal(matches[i].matchId, data);
        } catch (_e) {
          // The shard closed between list and signal.
        }
      }
    } catch (e) {
      logger.warn("hub look signal failed " + String(e));
    }
  }

  /**
   * Items for a match result that this server decided: Racing Stripes, Duelist, the Gavel catch-up. Items
   * only, no Relic and no Tickets, and no open game session is needed. Server code only. Never throws: a
   * failed award must not stop a match from ending.
   */
  export function award(nk: nkruntime.Nakama, logger: nkruntime.Logger, who: AwardWho, eventId: string, data: Json, key: string): { granted_items?: string[]; error?: string } {
    try {
      if (!who || !UUID.test(who.userId || "") || !GameRegistry.isLive(who.game)) return refused(logger, "bad_game", who, eventId, key);
      if (!eventId || eventId.length > 80 || !key || key.length > 80 || !isObject(data)) return refused(logger, "bad_event", who, eventId, key);
      var hash = nk.sha256Hash("inventory.award\n" + stable({ eventId: eventId, data: data }));
      var result = queryJson(
        nk,
        "SELECT game.award_event($1::uuid, $2::text, $3::text, $4::jsonb, $5::text, $6::text)::text AS result",
        [who.userId, who.game, eventId, JSON.stringify(data), key, hash],
      ) as { granted_items?: string[]; error?: string };
      if (result.error) return refused(logger, result.error, who, eventId, key);
      if (result.granted_items && result.granted_items.length) logger.info("item award " + result.granted_items.join(",") + " user " + who.userId);
      return result;
    } catch (e) {
      return refused(logger, "award_failed", who, eventId, key, e);
    }
  }

  /** The callers go on without the item, so this line has to say who missed it: the key is only a hash. */
  function refused(logger: nkruntime.Logger, code: string, who: AwardWho, eventId: string, key: string, cause?: unknown): { error: string } {
    logger.error("item award " + code + " user " + (who ? who.userId : "") + " event " + eventId + " key " + key + (cause ? ": " + String(cause) : ""));
    return { error: code };
  }

  /**
   * May this account win an item? Guests may not. HubChat.isGuest also says "guest" when it could not read the
   * account. This asks again then and throws, so that the caller can log which item a player missed.
   */
  export function mayWin(nk: nkruntime.Nakama, logger: nkruntime.Logger, userId: string): boolean {
    if (!HubChat.isGuest(nk, logger, userId)) return true;
    var account = nk.accountGetId(userId);
    return !!(account && account.email);
  }

  /** Deletes what the account wears, for the deletion of an account. Its items are deleted by hub-identity's function. */
  export function erase(nk: nkruntime.Nakama, userId: string): void {
    if (!UUID.test(userId)) return;
    nk.sqlExec("DELETE FROM game.loadout WHERE user_id = $1::uuid", [userId]);
  }

  /**
   * Boot step, after the held wagers are refunded: the bundle's catalog into the database. A failure is logged
   * and thrown, and the server does not start: without the catalog, grants would silently give nothing.
   */
  export function sync(nk: nkruntime.Nakama, logger: nkruntime.Logger): void {
    try {
      var items: Json[] = [];
      for (var i = 0; i < ItemCatalog.ITEMS.length; i++) {
        var row = JSON.parse(JSON.stringify(ItemCatalog.ITEMS[i])) as Json;
        row.starter = ItemCatalog.STARTERS.indexOf(ItemCatalog.ITEMS[i].id) >= 0;
        items.push(row);
      }
      // A broken row is a SQL error, which nk.sqlQuery throws. What comes back is only for the log line.
      var said = cell(nk, "SELECT game.sync_items($1::jsonb, $2::jsonb, $3::jsonb)::text AS result",
        [JSON.stringify(items), JSON.stringify(ItemCatalog.PAIRS), JSON.stringify(ItemCatalog.RULES)]);
      var wrote = (typeof said === "string" ? JSON.parse(said) : said || {}) as Json;
      if (Number(wrote.items) || Number(wrote.pairs) || Number(wrote.rules)) {
        logger.info("item catalog " + ItemCatalog.VERSION + ": wrote " + wrote.items + " items, " + wrote.pairs + " pairs, " + wrote.rules + " rules");
      }
    } catch (e) {
      logger.error("item catalog sync failed: " + String(e));
      throw e;
    }
    try {
      var unknown = cell(nk, "SELECT COALESCE(string_agg(DISTINCT o.item_id, ', '), '') AS result FROM game.item_owned o WHERE NOT EXISTS (SELECT 1 FROM game.item_def d WHERE d.item_id = o.item_id)", []);
      if (unknown) logger.warn("items without a catalog row stay owned and are not shown: " + String(unknown));
      // The step above removes no rule, so one that was corrected in items.json still grants under its old key.
      var left = cell(nk, [
        "SELECT COALESCE(string_agg(r.game_id || ' ' || r.event_type || ' ' || r.item_id, ', ' ORDER BY r.game_id, r.event_type, r.item_id), '') AS result FROM game.item_rule r",
        "WHERE r.enabled AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements($1::jsonb) AS j(rule)",
        "  WHERE j.rule->>'game' = r.game_id AND j.rule->>'event' = r.event_type AND j.rule->>'itemId' = r.item_id)",
      ].join("\n"), [JSON.stringify(ItemCatalog.RULES)]);
      if (left) logger.warn("rules that are not in items.json still grant items: " + String(left));
    } catch (e) {
      logger.warn("item catalog check failed: " + String(e));
    }
  }
}
