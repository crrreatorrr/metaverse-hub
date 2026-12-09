// Applied schema migrations from Sproto Shooter, which is no longer part of the hub.
//
// They stay registered with their original statement bytes. HubSchema.apply refuses to boot when a
// migration recorded in game.schema_migrations is missing from code or its checksum differs, and a
// fresh database still builds the same schema in the same order. Their tables, functions and rows
// stay in place: nothing calls them any more, and nothing here drops them.
// 0046_shooter_wager_escrow is in schema.ts and 0045_coop_shooter_relics in stage_relics.ts.
// 0085_shooter_wager_refund, below, returns the escrow of every wager still held when the game left.

HubSchema.register({
  id: "0039_sproto_shooter_coop",
  statements: [
    `ALTER TABLE game.game_session DROP CONSTRAINT IF EXISTS game_session_game`,
    `ALTER TABLE game.game_session ADD CONSTRAINT game_session_game CHECK (game_id IN ('hpos10i', 'nobu', 'peoples-bitcoin', 'sproto', 'sproto-fighter', 'sproto-arcade', 'vcoin', 'sproto-shooter', 'sproto-coop-battle'))`,
    `ALTER TABLE game.auth_ticket DROP CONSTRAINT IF EXISTS auth_ticket_game`,
    `ALTER TABLE game.auth_ticket ADD CONSTRAINT auth_ticket_game CHECK (game_id IN ('hpos10i', 'nobu', 'peoples-bitcoin', 'sproto', 'sproto-fighter', 'sproto-arcade', 'vcoin', 'sproto-shooter', 'sproto-coop-battle'))`,
  ],
});

HubSchema.register({
  id: "0040_shooter_boss_receipt",
  statements: [
    `CREATE TABLE IF NOT EXISTS game.shooter_run (
      run_id text PRIMARY KEY,
      user_id uuid NOT NULL,
      session_id uuid NOT NULL,
      idem_key text NOT NULL,
      day date NOT NULL,
      canonical_boss text NOT NULL,
      seed bigint NOT NULL,
      issuance_json text NOT NULL,
      status text NOT NULL DEFAULT 'open',
      checkpoint_json text,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT shooter_run_boss CHECK (canonical_boss IN ('sahil', 'obama', 'broccoli', 'glowie', 'tinubu')),
      CONSTRAINT shooter_run_status CHECK (status IN ('open', 'settled', 'closed')),
      CONSTRAINT shooter_run_seed CHECK (seed >= 1 AND seed <= 4294967295),
      UNIQUE (user_id, idem_key)
    )`,
    `CREATE TABLE IF NOT EXISTS game.shooter_digest (
      user_id uuid NOT NULL,
      digest text NOT NULL,
      run_id text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (user_id, digest)
    )`,
    `CREATE TABLE IF NOT EXISTS game.shooter_receipt (
      user_id uuid NOT NULL,
      game_id text NOT NULL,
      canonical_boss text NOT NULL,
      day date NOT NULL,
      run_id text NOT NULL,
      session_id uuid NOT NULL,
      log_digest text NOT NULL,
      state_hash text NOT NULL,
      clear_ms bigint NOT NULL CHECK (clear_ms >= 0),
      tickets bigint NOT NULL CHECK (tickets = 20),
      protocol integer NOT NULL,
      fingerprint text NOT NULL,
      response jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (user_id, game_id, canonical_boss, day),
      UNIQUE (run_id),
      CONSTRAINT shooter_receipt_game CHECK (game_id = 'sproto-shooter'),
      CONSTRAINT shooter_receipt_boss CHECK (canonical_boss IN ('sahil', 'obama', 'broccoli', 'glowie', 'tinubu'))
    )`,
    `CREATE INDEX IF NOT EXISTS shooter_run_user_status ON game.shooter_run (user_id, status)`,
    `ALTER TABLE game.ranked_score DROP CONSTRAINT IF EXISTS ranked_score_board`,
    `ALTER TABLE game.ranked_score ADD CONSTRAINT ranked_score_board CHECK (board_id IN ('hpos10i_act_time', 'nobu_trial_time', 'pb_total_xp', 'sproto_wins', 'meta', 'shooter_story_clear_ms_v1'))`,
    `CREATE OR REPLACE FUNCTION game.issue_shooter_run(
      p_user_id uuid, p_session_id uuid, p_idem_key text, p_run_id text,
      p_day date, p_boss text, p_seed bigint, p_issuance text
    ) RETURNS jsonb LANGUAGE plpgsql AS $fn$
    DECLARE
      v_boss text;
      v_session text;
      v_issuance text;
    BEGIN
      PERFORM pg_advisory_xact_lock(hashtextextended('shooter-issue:' || p_user_id::text || ':' || p_idem_key, 0));
      IF p_boss NOT IN ('sahil', 'obama', 'broccoli', 'glowie', 'tinubu') THEN
        RETURN jsonb_build_object('error', 'unknown_boss', 'ok', false, 'paid', false, 'tickets', 0, 'ticketsMinted', 0);
      END IF;
      SELECT canonical_boss, session_id::text, issuance_json
        INTO v_boss, v_session, v_issuance
      FROM game.shooter_run
      WHERE user_id = p_user_id AND idem_key = p_idem_key;
      IF FOUND THEN
        IF v_boss IS DISTINCT FROM p_boss OR v_session IS DISTINCT FROM p_session_id::text THEN
          RETURN jsonb_build_object('error', 'idempotency_mismatch', 'ok', false, 'paid', false, 'tickets', 0, 'ticketsMinted', 0);
        END IF;
        RETURN jsonb_build_object('ok', true, 'replay', true, 'paid', false, 'tickets', 0, 'ticketsMinted', 0, 'issuance', v_issuance::jsonb);
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM game.game_session
        WHERE session_id = p_session_id AND user_id = p_user_id AND game_id = 'sproto-shooter'
          AND state = 'open' AND lease_until > now() AND ticket_redeemed_at IS NOT NULL
      ) THEN
        RETURN jsonb_build_object('error', 'session_closed', 'ok', false, 'paid', false, 'tickets', 0, 'ticketsMinted', 0);
      END IF;
      INSERT INTO game.shooter_run (run_id, user_id, session_id, idem_key, day, canonical_boss, seed, issuance_json, status)
      VALUES (p_run_id, p_user_id, p_session_id, p_idem_key, p_day, p_boss, p_seed, p_issuance, 'open');
      RETURN jsonb_build_object('ok', true, 'replay', false, 'paid', false, 'tickets', 0, 'ticketsMinted', 0, 'issuance', p_issuance::jsonb);
    END;
    $fn$`,
    `CREATE OR REPLACE FUNCTION game.close_shooter_run(
      p_user_id uuid, p_run_id text, p_digest text, p_reason text
    ) RETURNS jsonb LANGUAGE plpgsql AS $fn$
    DECLARE
      v_status text;
    BEGIN
      PERFORM pg_advisory_xact_lock(hashtextextended('economy:' || p_user_id::text, 0));
      SELECT status INTO v_status FROM game.shooter_run
      WHERE run_id = p_run_id AND user_id = p_user_id
      FOR UPDATE;
      IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'paid', false, 'tickets', 0, 'ticketsMinted', 0, 'reason', 'unknown_run');
      END IF;
      IF v_status = 'settled' THEN
        RETURN jsonb_build_object('ok', false, 'paid', false, 'tickets', 0, 'ticketsMinted', 0, 'reason', 'reused_run');
      END IF;
      INSERT INTO game.shooter_digest (user_id, digest, run_id)
      VALUES (p_user_id, p_digest, p_run_id)
      ON CONFLICT (user_id, digest) DO NOTHING;
      UPDATE game.shooter_run SET status = 'closed'
      WHERE run_id = p_run_id AND user_id = p_user_id AND status = 'open';
      RETURN jsonb_build_object('ok', true, 'paid', false, 'tickets', 0, 'ticketsMinted', 0, 'reason', p_reason);
    END;
    $fn$`,
    `CREATE OR REPLACE FUNCTION game.save_shooter_checkpoint(
      p_user_id uuid, p_run_id text, p_digest text, p_checkpoint text, p_hash text, p_tick bigint
    ) RETURNS jsonb LANGUAGE plpgsql AS $fn$
    DECLARE
      v_status text;
    BEGIN
      PERFORM pg_advisory_xact_lock(hashtextextended('economy:' || p_user_id::text, 0));
      SELECT status INTO v_status FROM game.shooter_run
      WHERE run_id = p_run_id AND user_id = p_user_id
      FOR UPDATE;
      IF NOT FOUND OR v_status <> 'open' THEN
        RETURN jsonb_build_object('ok', false, 'paid', false, 'tickets', 0, 'ticketsMinted', 0, 'reason', 'reused_run');
      END IF;
      INSERT INTO game.shooter_digest (user_id, digest, run_id)
      VALUES (p_user_id, p_digest, p_run_id)
      ON CONFLICT (user_id, digest) DO NOTHING;
      UPDATE game.shooter_run SET checkpoint_json = p_checkpoint
      WHERE run_id = p_run_id AND user_id = p_user_id AND status = 'open';
      RETURN jsonb_build_object(
        'ok', true, 'paid', false, 'tickets', 0, 'ticketsMinted', 0,
        'reason', 'boss_alive', 'checkpointHash', p_hash, 'checkpointTick', p_tick
      );
    END;
    $fn$`,
    `CREATE OR REPLACE FUNCTION game.settle_shooter_clear(
      p_user_id uuid, p_session_id uuid, p_run_id text, p_boss text, p_day date,
      p_digest text, p_state_hash text, p_clear_ms bigint, p_protocol integer,
      p_fingerprint text, p_req_hash text
    ) RETURNS jsonb LANGUAGE plpgsql AS $fn$
    DECLARE
      v_response jsonb;
      v_credit jsonb;
      v_balance bigint;
      v_applied bigint;
      v_status text;
      v_run_session uuid;
      v_run_boss text;
      v_run_day date;
      v_used bigint;
      v_bucket text;
      v_idem_key text;
      v_rows integer;
    BEGIN
      PERFORM pg_advisory_xact_lock(hashtextextended('economy:' || p_user_id::text, 0));
      SELECT response INTO v_response FROM game.shooter_receipt WHERE run_id = p_run_id;
      IF FOUND THEN
        RETURN v_response;
      END IF;
      SELECT response INTO v_response FROM game.shooter_receipt
      WHERE user_id = p_user_id AND game_id = 'sproto-shooter' AND canonical_boss = p_boss AND day = p_day;
      IF FOUND THEN
        UPDATE game.shooter_run SET status = 'closed'
        WHERE run_id = p_run_id AND user_id = p_user_id AND status = 'open';
        INSERT INTO game.shooter_digest (user_id, digest, run_id)
        VALUES (p_user_id, p_digest, p_run_id)
        ON CONFLICT (user_id, digest) DO NOTHING;
        RETURN jsonb_build_object(
          'ok', true, 'paid', false, 'tickets', 0, 'ticketsMinted', 0,
          'reason', 'already_paid', 'canonicalBoss', p_boss, 'replay', false
        );
      END IF;
      IF p_protocol IS DISTINCT FROM 1 OR p_fingerprint IS DISTINCT FROM '3c657fb5' THEN
        RETURN jsonb_build_object('ok', false, 'paid', false, 'tickets', 0, 'ticketsMinted', 0, 'reason', 'unsupported_version');
      END IF;
      IF p_boss NOT IN ('sahil', 'obama', 'broccoli', 'glowie', 'tinubu') THEN
        RETURN jsonb_build_object('ok', false, 'paid', false, 'tickets', 0, 'ticketsMinted', 0, 'reason', 'unknown_boss');
      END IF;
      IF p_clear_ms IS NULL OR p_clear_ms < 0 THEN
        RETURN jsonb_build_object('ok', false, 'paid', false, 'tickets', 0, 'ticketsMinted', 0, 'reason', 'malformed');
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM game.game_session
        WHERE session_id = p_session_id AND user_id = p_user_id AND game_id = 'sproto-shooter'
          AND state = 'open' AND lease_until > now() AND ticket_redeemed_at IS NOT NULL
      ) THEN
        RETURN jsonb_build_object('error', 'session_closed', 'ok', false, 'paid', false, 'tickets', 0, 'ticketsMinted', 0);
      END IF;
      SELECT status, session_id, canonical_boss, day
        INTO v_status, v_run_session, v_run_boss, v_run_day
      FROM game.shooter_run
      WHERE run_id = p_run_id AND user_id = p_user_id
      FOR UPDATE;
      IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'paid', false, 'tickets', 0, 'ticketsMinted', 0, 'reason', 'unknown_run');
      END IF;
      IF v_run_session IS DISTINCT FROM p_session_id OR v_run_boss IS DISTINCT FROM p_boss OR v_run_day IS DISTINCT FROM p_day THEN
        RETURN jsonb_build_object('ok', false, 'paid', false, 'tickets', 0, 'ticketsMinted', 0, 'reason', 'rebind');
      END IF;
      IF v_status <> 'open' THEN
        RETURN jsonb_build_object('ok', false, 'paid', false, 'tickets', 0, 'ticketsMinted', 0, 'reason', 'reused_run');
      END IF;
      IF EXISTS (SELECT 1 FROM game.shooter_digest WHERE user_id = p_user_id AND digest = p_digest) THEN
        RETURN jsonb_build_object('ok', false, 'paid', false, 'tickets', 0, 'ticketsMinted', 0, 'reason', 'reused_log');
      END IF;
      v_bucket := 'boss:sproto-shooter:' || p_boss;
      SELECT amount INTO v_used FROM game.earn_window
      WHERE user_id = p_user_id AND bucket = v_bucket AND day = p_day;
      IF COALESCE(v_used, 0) >= 1 THEN
        UPDATE game.shooter_run SET status = 'closed' WHERE run_id = p_run_id AND status = 'open';
        INSERT INTO game.shooter_digest (user_id, digest, run_id)
        VALUES (p_user_id, p_digest, p_run_id)
        ON CONFLICT (user_id, digest) DO NOTHING;
        RETURN jsonb_build_object('ok', true, 'paid', false, 'tickets', 0, 'ticketsMinted', 0, 'reason', 'already_paid', 'canonicalBoss', p_boss);
      END IF;
      v_credit := game.take_ticket_credit(p_user_id, p_session_id, 'sproto-shooter', 20, 'srv_shooter_boss_clear', 'earn', false);
      IF v_credit ? 'error' THEN
        RETURN v_credit || jsonb_build_object('ok', false, 'paid', false, 'tickets', 0, 'ticketsMinted', 0);
      END IF;
      v_applied := COALESCE((v_credit->>'applied')::bigint, 0);
      IF v_applied IS DISTINCT FROM 20 THEN
        RAISE EXCEPTION 'shooter_pay_not_20';
      END IF;
      v_balance := (v_credit->>'balance')::bigint;
      INSERT INTO game.earn_window (user_id, bucket, day, amount)
      VALUES (p_user_id, v_bucket, p_day, 1)
      ON CONFLICT (user_id, bucket, day) DO UPDATE
        SET amount = game.earn_window.amount + 1
        WHERE game.earn_window.amount < 1;
      GET DIAGNOSTICS v_rows = ROW_COUNT;
      IF v_rows <> 1 THEN
        RAISE EXCEPTION 'shooter_boss_bucket';
      END IF;
      v_response := jsonb_build_object(
        'ok', true,
        'paid', true,
        'replay', false,
        'tickets', 20,
        'balance', v_balance,
        'canonicalBoss', p_boss,
        'canonicalCount', 1,
        'day', to_char(p_day, 'YYYY-MM-DD'),
        'runId', p_run_id,
        'logDigest', p_digest,
        'stateHash', p_state_hash,
        'clearMs', p_clear_ms,
        'score', p_clear_ms,
        'boardId', 'shooter_story_clear_ms_v1',
        'protocol', 1,
        'fingerprint', '3c657fb5',
        'ticketsMinted', 0
      );
      INSERT INTO game.ranked_score (user_id, board_id, variant, value, meta, session_id, updated_at)
      VALUES (
        p_user_id, 'shooter_story_clear_ms_v1', p_boss, p_clear_ms,
        jsonb_build_object('protocol', 1, 'fingerprint', '3c657fb5', 'runId', p_run_id, 'stateHash', p_state_hash, 'version', 1),
        p_session_id, now()
      )
      ON CONFLICT (user_id, board_id, variant) DO UPDATE
        SET value = LEAST(game.ranked_score.value, EXCLUDED.value),
            meta = EXCLUDED.meta,
            session_id = EXCLUDED.session_id,
            updated_at = now()
        WHERE game.ranked_score.value > EXCLUDED.value;
      INSERT INTO game.shooter_receipt (
        user_id, game_id, canonical_boss, day, run_id, session_id, log_digest, state_hash,
        clear_ms, tickets, protocol, fingerprint, response
      ) VALUES (
        p_user_id, 'sproto-shooter', p_boss, p_day, p_run_id, p_session_id, p_digest, p_state_hash,
        p_clear_ms, 20, 1, '3c657fb5', v_response
      );
      INSERT INTO game.shooter_digest (user_id, digest, run_id)
      VALUES (p_user_id, p_digest, p_run_id);
      UPDATE game.shooter_run SET status = 'settled' WHERE run_id = p_run_id AND user_id = p_user_id;
      v_idem_key := 'shclr:' || p_run_id;
      INSERT INTO game.idempotency (user_id, key, rpc, req_hash, response)
      VALUES (p_user_id, v_idem_key, 'tickets.earn', decode(p_req_hash, 'hex'), v_response);
      RETURN v_response;
    EXCEPTION WHEN unique_violation THEN
      SELECT response INTO v_response FROM game.shooter_receipt WHERE run_id = p_run_id;
      IF FOUND THEN
        RETURN v_response;
      END IF;
      RETURN jsonb_build_object('error', 'idempotency_mismatch', 'ok', false, 'paid', false, 'tickets', 0, 'ticketsMinted', 0);
    END;
    $fn$`,
  ],
});

HubSchema.register({
  id: "0048_shooter_campaign_fingerprint",
  statements: [
    `DO $fp$
    DECLARE src text;
    BEGIN
      src := pg_get_functiondef('game.settle_shooter_clear(uuid,uuid,text,text,date,text,text,bigint,integer,text,text)'::regprocedure);
      src := replace(src, '3c657fb5', 'cea1f88b');
      EXECUTE src;
    END;
    $fp$`,
  ],
});

HubSchema.register({
  id: "0050_shooter_verification_queue",
  statements: [
    `CREATE UNIQUE INDEX IF NOT EXISTS shooter_run_identity ON game.shooter_run (run_id, user_id, session_id)`,
    `CREATE TABLE IF NOT EXISTS game.shooter_verification_run (
      run_id text PRIMARY KEY,
      user_id uuid NOT NULL,
      session_id uuid NOT NULL,
      upload_protocol integer NOT NULL DEFAULT 2 CHECK (upload_protocol = 2),
      simulator_protocol integer NOT NULL CHECK (simulator_protocol > 0),
      checkpoint_schema integer NOT NULL CHECK (checkpoint_schema > 0),
      economy_policy integer NOT NULL CHECK (economy_policy > 0),
      artifact_sha256 text NOT NULL CHECK (artifact_sha256 ~ '^[0-9a-f]{64}$'),
      source_commit text NOT NULL CHECK (source_commit ~ '^[0-9a-f]{40}$'),
      content_fingerprint text NOT NULL CHECK (content_fingerprint ~ '^[0-9a-f]{8}$'),
      revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
      accepted_sequence integer NOT NULL DEFAULT -1 CHECK (accepted_sequence BETWEEN -1 AND 4095),
      verified_sequence integer NOT NULL DEFAULT -1 CHECK (verified_sequence BETWEEN -1 AND accepted_sequence),
      accepted_tick integer NOT NULL DEFAULT 0 CHECK (accepted_tick BETWEEN 0 AND 162000),
      verified_tick integer NOT NULL DEFAULT 0 CHECK (verified_tick BETWEEN 0 AND accepted_tick),
      simulation_tick integer NOT NULL DEFAULT 0 CHECK (simulation_tick BETWEEN 0 AND verified_tick),
      accepted_bytes bigint NOT NULL DEFAULT 0 CHECK (accepted_bytes BETWEEN 0 AND 67108864),
      verified_bytes bigint NOT NULL DEFAULT 0 CHECK (verified_bytes BETWEEN 0 AND accepted_bytes),
      accepted_actions integer NOT NULL DEFAULT 0 CHECK (accepted_actions BETWEEN 0 AND 131072),
      verified_actions integer NOT NULL DEFAULT 0 CHECK (verified_actions BETWEEN 0 AND accepted_actions),
      accepted_batches integer NOT NULL DEFAULT 0 CHECK (accepted_batches = accepted_sequence + 1),
      verified_batches integer NOT NULL DEFAULT 0 CHECK (verified_batches = verified_sequence + 1),
      lifecycle text NOT NULL DEFAULT 'open' CHECK (lifecycle IN ('open', 'sealed', 'terminal', 'expired', 'invalid', 'quarantined')),
      payment_state text NOT NULL DEFAULT 'none' CHECK (payment_state IN ('none', 'pending', 'paid', 'ineligible', 'authorization_denied')),
      payment_reason text CHECK (payment_reason IS NULL OR octet_length(payment_reason) <= 80),
      sealed_sequence integer CHECK (sealed_sequence BETWEEN -1 AND 4095),
      sealed_tick integer CHECK (sealed_tick BETWEEN 0 AND 162000),
      terminal_tick integer CHECK (terminal_tick BETWEEN 0 AND simulation_tick),
      terminal_outcome text CHECK (terminal_outcome IN ('clear', 'assisted', 'fail', 'fled', 'incomplete')),
      terminal_result jsonb CHECK (terminal_result IS NULL OR (jsonb_typeof(terminal_result) = 'object' AND octet_length(terminal_result::text) <= 65536)),
      checkpoint_json jsonb CHECK (checkpoint_json IS NULL OR (jsonb_typeof(checkpoint_json) = 'object' AND octet_length(checkpoint_json::text) <= 16777216)),
      checkpoint_sha256 text CHECK (checkpoint_sha256 ~ '^[0-9a-f]{64}$'),
      issued_at timestamptz NOT NULL DEFAULT now(),
      upload_deadline timestamptz NOT NULL,
      last_accepted_at timestamptz,
      resolved_at timestamptz,
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT shooter_verification_run_identity FOREIGN KEY (run_id, user_id, session_id)
        REFERENCES game.shooter_run (run_id, user_id, session_id),
      CONSTRAINT shooter_verification_run_deadline CHECK (upload_deadline > issued_at AND upload_deadline <= issued_at + interval '45 minutes'),
      CONSTRAINT shooter_verification_run_empty CHECK ((accepted_sequence = -1) = (accepted_tick = 0)),
      CONSTRAINT shooter_verification_run_verified_empty CHECK (verified_tick > 0 OR verified_sequence = -1),
      CONSTRAINT shooter_verification_run_seal CHECK ((sealed_sequence IS NULL) = (sealed_tick IS NULL)),
      CONSTRAINT shooter_verification_run_sealed_range CHECK (sealed_sequence IS NULL OR (sealed_sequence = accepted_sequence AND sealed_tick = accepted_tick)),
      CONSTRAINT shooter_verification_run_terminal CHECK ((terminal_tick IS NULL) = (terminal_outcome IS NULL) AND (terminal_tick IS NULL) = (terminal_result IS NULL)),
      CONSTRAINT shooter_verification_run_terminal_tick CHECK (terminal_tick IS NULL OR terminal_tick = simulation_tick),
      CONSTRAINT shooter_verification_run_checkpoint CHECK ((checkpoint_json IS NULL) = (checkpoint_sha256 IS NULL)),
      CONSTRAINT shooter_verification_run_resolved CHECK (resolved_at IS NULL OR (resolved_at >= issued_at AND lifecycle NOT IN ('open', 'sealed', 'quarantined')))
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS shooter_verification_active_account ON game.shooter_verification_run (user_id) WHERE lifecycle IN ('open', 'sealed', 'quarantined')`,
    `CREATE INDEX IF NOT EXISTS shooter_verification_status_owner ON game.shooter_verification_run (user_id, issued_at DESC, run_id)`,
    `CREATE INDEX IF NOT EXISTS shooter_verification_expiry ON game.shooter_verification_run (upload_deadline, run_id) WHERE lifecycle IN ('open', 'sealed')`,
    `CREATE INDEX IF NOT EXISTS shooter_verification_unresolved ON game.shooter_verification_run (updated_at, run_id) WHERE resolved_at IS NULL`,
    `CREATE TABLE IF NOT EXISTS game.shooter_verification_batch (
      run_id text NOT NULL REFERENCES game.shooter_verification_run (run_id),
      sequence integer NOT NULL CHECK (sequence BETWEEN 0 AND 4095),
      tick0 integer NOT NULL CHECK (tick0 BETWEEN 0 AND 161999),
      frame_count integer NOT NULL CHECK (frame_count BETWEEN 1 AND 28800),
      frames text NOT NULL CHECK (octet_length(frames) BETWEEN 1 AND 2097152),
      encoded_bytes integer NOT NULL CHECK (encoded_bytes = octet_length(frames)),
      actions jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(actions) = 'array' AND jsonb_array_length(actions) <= 32 AND octet_length(actions::text) <= 65536),
      action_count integer NOT NULL CHECK (action_count = jsonb_array_length(actions)),
      request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
      received_ack jsonb NOT NULL CHECK (jsonb_typeof(received_ack) = 'object' AND octet_length(received_ack::text) <= 65536),
      accepted_at timestamptz NOT NULL DEFAULT now(),
      authorized_lease_until timestamptz NOT NULL,
      PRIMARY KEY (run_id, sequence),
      CONSTRAINT shooter_verification_batch_end CHECK (tick0 + frame_count <= 162000),
      CONSTRAINT shooter_verification_batch_live_acceptance CHECK (authorized_lease_until > accepted_at)
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS shooter_verification_batch_start ON game.shooter_verification_batch (run_id, tick0)`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_batch_immutable()
    RETURNS trigger LANGUAGE plpgsql AS $fn$
    BEGIN
      RAISE EXCEPTION 'shooter_verification_batch_immutable';
    END;
    $fn$`,
    `DO $trigger$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'game.shooter_verification_batch'::regclass AND tgname = 'shooter_verification_batch_immutable') THEN
        CREATE TRIGGER shooter_verification_batch_immutable BEFORE UPDATE OR DELETE
        ON game.shooter_verification_batch FOR EACH ROW EXECUTE FUNCTION game.shooter_verification_batch_immutable();
      END IF;
    END;
    $trigger$`,
    `CREATE TABLE IF NOT EXISTS game.shooter_verification_job (
      job_id uuid PRIMARY KEY,
      run_id text NOT NULL REFERENCES game.shooter_verification_run (run_id),
      sequence_from integer NOT NULL CHECK (sequence_from BETWEEN 0 AND 4095),
      sequence_to integer NOT NULL CHECK (sequence_to BETWEEN sequence_from AND 4095),
      tick0 integer NOT NULL CHECK (tick0 BETWEEN 0 AND 161999),
      tick_end integer NOT NULL CHECK (tick_end > tick0 AND tick_end <= 162000),
      expected_revision bigint NOT NULL CHECK (expected_revision >= 0),
      input_sha256 text NOT NULL CHECK (input_sha256 ~ '^[0-9a-f]{64}$'),
      state text NOT NULL DEFAULT 'blocked' CHECK (state IN ('blocked', 'ready', 'leased', 'retry_wait', 'completed', 'quarantined', 'cancelled')),
      fencing_token bigint NOT NULL DEFAULT 0 CHECK (fencing_token >= 0),
      lease_owner text CHECK (lease_owner IS NULL OR lease_owner ~ '^[A-Za-z0-9_.:@|-]{1,80}$'),
      lease_until timestamptz,
      attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      max_attempts integer NOT NULL CHECK (max_attempts BETWEEN 1 AND 100),
      next_attempt_at timestamptz NOT NULL DEFAULT now(),
      last_error text CHECK (last_error IS NULL OR octet_length(last_error) <= 80),
      verified_ack jsonb CHECK (verified_ack IS NULL OR (jsonb_typeof(verified_ack) = 'object' AND octet_length(verified_ack::text) <= 65536)),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (run_id, sequence_from) REFERENCES game.shooter_verification_batch (run_id, sequence),
      FOREIGN KEY (run_id, sequence_to) REFERENCES game.shooter_verification_batch (run_id, sequence),
      CONSTRAINT shooter_verification_job_lease CHECK ((state = 'leased') = (lease_owner IS NOT NULL) AND (state = 'leased') = (lease_until IS NOT NULL)),
      CONSTRAINT shooter_verification_job_attempts CHECK (attempts <= max_attempts AND (state <> 'leased' OR (attempts > 0 AND fencing_token > 0))),
      CONSTRAINT shooter_verification_job_ack CHECK ((state = 'completed') = (verified_ack IS NOT NULL))
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS shooter_verification_job_range ON game.shooter_verification_job (run_id, sequence_from, sequence_to, tick0, tick_end)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS shooter_verification_job_active_chain ON game.shooter_verification_job (run_id) WHERE state IN ('ready', 'leased', 'retry_wait')`,
    `CREATE INDEX IF NOT EXISTS shooter_verification_job_claim ON game.shooter_verification_job (next_attempt_at, created_at, run_id) WHERE state IN ('ready', 'retry_wait')`,
    `CREATE INDEX IF NOT EXISTS shooter_verification_job_reclaim ON game.shooter_verification_job (lease_until, run_id) WHERE state = 'leased'`,
    `CREATE INDEX IF NOT EXISTS shooter_verification_job_history ON game.shooter_verification_job (run_id, created_at, job_id)`,
  ],
});

HubSchema.register({
  id: "0051_shooter_verification_ingest",
  statements: [
    `CREATE INDEX IF NOT EXISTS shooter_digest_run ON game.shooter_digest (run_id, user_id)`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_bind_run()
    RETURNS trigger LANGUAGE plpgsql AS $fn$
    DECLARE st text; cp text;
    BEGIN
      -- Match append's quota prefix before taking the legacy version-choice lock.
      PERFORM 1 FROM game.shooter_verification_admission WHERE singleton FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'shooter_verification_disabled'; END IF;
      INSERT INTO game.shooter_verification_admission_account (user_id) VALUES (NEW.user_id) ON CONFLICT DO NOTHING;
      PERFORM 1 FROM game.shooter_verification_admission_account WHERE user_id=NEW.user_id FOR UPDATE;
      -- Serialize choosing v2 with legacy close/checkpoint/payment, before FK row locks.
      PERFORM pg_advisory_xact_lock(hashtextextended('economy:' || NEW.user_id::text,0));
      SELECT status,checkpoint_json INTO st,cp FROM game.shooter_run WHERE run_id=NEW.run_id AND user_id=NEW.user_id AND session_id=NEW.session_id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='23503',MESSAGE='shooter_verification_identity'; END IF;
      IF st<>'open' OR cp IS NOT NULL OR EXISTS (SELECT 1 FROM game.shooter_digest WHERE run_id=NEW.run_id)
        OR EXISTS (SELECT 1 FROM game.shooter_receipt WHERE run_id=NEW.run_id) THEN
        RAISE EXCEPTION 'shooter_verification_legacy_processed';
      END IF;
      RETURN NEW;
    END; $fn$`,
    `DO $trigger$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='game.shooter_verification_run'::regclass AND tgname='shooter_verification_bind_run') THEN
        CREATE TRIGGER shooter_verification_bind_run BEFORE INSERT ON game.shooter_verification_run
          FOR EACH ROW EXECUTE FUNCTION game.shooter_verification_bind_run();
      END IF;
    END; $trigger$`,
    `DO $guard$
    DECLARE name text; src text;
      anchor text := 'PERFORM pg_advisory_xact_lock(hashtextextended(''economy:'' || p_user_id::text, 0));';
    BEGIN
      FOREACH name IN ARRAY ARRAY[
        'game.close_shooter_run(uuid,text,text,text)',
        'game.save_shooter_checkpoint(uuid,text,text,text,text,bigint)',
        'game.settle_shooter_clear(uuid,uuid,text,text,date,text,text,bigint,integer,text,text)'
      ] LOOP
        src:=pg_get_functiondef(name::regprocedure);
        IF position('shooter_v2_legacy_guard' IN src)=0 THEN
          IF length(src)-length(replace(src,anchor,''))<>length(anchor) THEN
            RAISE EXCEPTION 'shooter legacy version guard anchor missing or ambiguous';
          END IF;
          src:=replace(src,anchor,anchor || E'
-- shooter_v2_legacy_guard
'
            || 'IF EXISTS (SELECT 1 FROM game.shooter_verification_run WHERE run_id=p_run_id AND user_id=p_user_id) THEN '
            || 'RETURN jsonb_build_object(''ok'',false,''paid'',false,''tickets'',0,''ticketsMinted'',0,''reason'',''wrong_protocol''); END IF;');
          EXECUTE src;
        END IF;
      END LOOP;
    END; $guard$`,
    `CREATE TABLE IF NOT EXISTS game.shooter_verification_admission (
      singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
      new_runs_enabled boolean NOT NULL DEFAULT false,
      max_global_runs bigint CHECK (max_global_runs BETWEEN 1 AND 1000000),
      max_account_runs bigint CHECK (max_account_runs BETWEEN 1 AND 4096),
      max_global_bytes bigint CHECK (max_global_bytes BETWEEN 67108864 AND 1099511627776),
      max_account_bytes bigint CHECK (max_account_bytes BETWEEN 67108864 AND 1099511627776),
      max_global_batches bigint CHECK (max_global_batches BETWEEN 4096 AND 10000000),
      max_account_batches bigint CHECK (max_account_batches BETWEEN 4096 AND 1000000),
      global_appends_per_minute integer CHECK (global_appends_per_minute BETWEEN 1 AND 100000),
      account_appends_per_minute integer CHECK (account_appends_per_minute BETWEEN 1 AND 10000),
      retained_runs bigint NOT NULL DEFAULT 0 CHECK (retained_runs >= 0),
      retained_batches bigint NOT NULL DEFAULT 0 CHECK (retained_batches >= 0),
      retained_bytes bigint NOT NULL DEFAULT 0 CHECK (retained_bytes >= 0),
      reserved_batches bigint NOT NULL DEFAULT 0 CHECK (reserved_batches >= retained_batches),
      reserved_bytes bigint NOT NULL DEFAULT 0 CHECK (reserved_bytes >= retained_bytes),
      rate_minute timestamptz NOT NULL DEFAULT date_trunc('minute',clock_timestamp()),
      rate_count integer NOT NULL DEFAULT 0 CHECK (rate_count >= 0),
      CHECK (NOT new_runs_enabled OR (max_global_runs IS NOT NULL AND max_account_runs IS NOT NULL
        AND max_global_bytes IS NOT NULL AND max_account_bytes IS NOT NULL
        AND max_global_batches IS NOT NULL AND max_account_batches IS NOT NULL
        AND global_appends_per_minute IS NOT NULL AND account_appends_per_minute IS NOT NULL))
    )`,
    `CREATE TABLE IF NOT EXISTS game.shooter_verification_admission_account (
      user_id uuid PRIMARY KEY,
      retained_runs bigint NOT NULL DEFAULT 0 CHECK (retained_runs >= 0),
      retained_batches bigint NOT NULL DEFAULT 0 CHECK (retained_batches >= 0),
      retained_bytes bigint NOT NULL DEFAULT 0 CHECK (retained_bytes >= 0),
      reserved_batches bigint NOT NULL DEFAULT 0 CHECK (reserved_batches >= retained_batches),
      reserved_bytes bigint NOT NULL DEFAULT 0 CHECK (reserved_bytes >= retained_bytes),
      rate_minute timestamptz NOT NULL DEFAULT date_trunc('minute',clock_timestamp()),
      rate_count integer NOT NULL DEFAULT 0 CHECK (rate_count >= 0)
    )`,
    `INSERT INTO game.shooter_verification_admission
      (singleton,retained_runs,retained_batches,retained_bytes,reserved_batches,reserved_bytes)
      SELECT true,(SELECT count(*) FROM game.shooter_verification_run),count(*),COALESCE(sum(encoded_bytes),0),
        (SELECT count(*)*4096 FROM game.shooter_verification_run),(SELECT count(*)*67108864 FROM game.shooter_verification_run)
      FROM game.shooter_verification_batch ON CONFLICT (singleton) DO NOTHING`,
    `INSERT INTO game.shooter_verification_admission_account
      (user_id,retained_runs,retained_batches,retained_bytes,reserved_batches,reserved_bytes)
      SELECT r.user_id,count(DISTINCT r.run_id),count(b.sequence),COALESCE(sum(b.encoded_bytes),0),
        count(DISTINCT r.run_id)*4096,count(DISTINCT r.run_id)*67108864
      FROM game.shooter_verification_run r LEFT JOIN game.shooter_verification_batch b USING (run_id)
      GROUP BY r.user_id ON CONFLICT (user_id) DO NOTHING`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_reserve_run()
    RETURNS trigger LANGUAGE plpgsql AS $fn$
    DECLARE c game.shooter_verification_admission%ROWTYPE; a game.shooter_verification_admission_account%ROWTYPE;
    BEGIN
      SELECT * INTO c FROM game.shooter_verification_admission WHERE singleton FOR UPDATE;
      IF NOT FOUND OR NOT c.new_runs_enabled THEN RAISE EXCEPTION 'shooter_verification_disabled'; END IF;
      INSERT INTO game.shooter_verification_admission_account (user_id) VALUES (NEW.user_id) ON CONFLICT DO NOTHING;
      SELECT * INTO a FROM game.shooter_verification_admission_account WHERE user_id=NEW.user_id FOR UPDATE;
      IF c.retained_runs+1>c.max_global_runs OR a.retained_runs+1>c.max_account_runs
        OR c.reserved_bytes+67108864>c.max_global_bytes OR a.reserved_bytes+67108864>c.max_account_bytes
        OR c.reserved_batches+4096>c.max_global_batches OR a.reserved_batches+4096>c.max_account_batches THEN
        RAISE EXCEPTION 'shooter_verification_capacity';
      END IF;
      UPDATE game.shooter_verification_admission SET retained_runs=retained_runs+1,
        reserved_bytes=reserved_bytes+67108864,reserved_batches=reserved_batches+4096 WHERE singleton;
      UPDATE game.shooter_verification_admission_account SET retained_runs=retained_runs+1,
        reserved_bytes=reserved_bytes+67108864,reserved_batches=reserved_batches+4096 WHERE user_id=NEW.user_id;
      RETURN NEW;
    END; $fn$`,
    `DO $trigger$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='game.shooter_verification_run'::regclass AND tgname='shooter_verification_reserve_run') THEN
        CREATE TRIGGER shooter_verification_reserve_run AFTER INSERT ON game.shooter_verification_run
          FOR EACH ROW EXECUTE FUNCTION game.shooter_verification_reserve_run();
      END IF;
    END; $trigger$`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_preflight(p_user uuid,p_session uuid,p_run text)
    RETURNS jsonb LANGUAGE plpgsql AS $fn$
    DECLARE c game.shooter_verification_admission%ROWTYPE; a game.shooter_verification_admission_account%ROWTYPE;
      s game.game_session%ROWTYPE; t timestamptz; m timestamptz;
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM game.shooter_verification_run WHERE run_id=p_run AND user_id=p_user AND session_id=p_session) THEN
        RETURN jsonb_build_object('state','invalid','reason','unknown_run');
      END IF;
      SELECT * INTO c FROM game.shooter_verification_admission WHERE singleton FOR UPDATE;
      IF NOT FOUND OR c.global_appends_per_minute IS NULL OR c.account_appends_per_minute IS NULL THEN
        RETURN jsonb_build_object('state','pending_retryable','reason','capacity_unconfigured');
      END IF;
      SELECT * INTO a FROM game.shooter_verification_admission_account WHERE user_id=p_user FOR UPDATE;
      IF NOT FOUND THEN RETURN jsonb_build_object('state','pending_retryable','reason','capacity_unconfigured'); END IF;
      t:=clock_timestamp(); m:=date_trunc('minute',t);
      IF c.rate_minute<>m THEN c.rate_count:=0; END IF;
      IF a.rate_minute<>m THEN a.rate_count:=0; END IF;
      IF c.rate_count>=c.global_appends_per_minute OR a.rate_count>=c.account_appends_per_minute THEN
        RETURN jsonb_build_object('state','pending_retryable','reason','rate_limited','retryAfterMs',1000);
      END IF;
      UPDATE game.shooter_verification_admission SET rate_minute=m,rate_count=c.rate_count+1 WHERE singleton;
      UPDATE game.shooter_verification_admission_account SET rate_minute=m,rate_count=a.rate_count+1 WHERE user_id=p_user;
      SELECT * INTO s FROM game.game_session WHERE session_id=p_session AND user_id=p_user;
      IF NOT FOUND OR s.game_id<>'sproto-shooter' OR s.state<>'open' OR s.ticket_redeemed_at IS NULL THEN
        RETURN jsonb_build_object('state','authorization_denied','reason','session_closed');
      END IF;
      IF s.lease_until<=t THEN RETURN jsonb_build_object('state','authorization_denied','reason','session_expired'); END IF;
      RETURN jsonb_build_object('state','ready');
    END; $fn$`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_append(
      p_user uuid,p_session uuid,p_run text,p_sequence integer,p_tick0 integer,p_n integer,p_frames text,p_actions jsonb,p_digest text)
    RETURNS jsonb LANGUAGE plpgsql AS $fn$
    DECLARE c game.shooter_verification_admission%ROWTYPE; a game.shooter_verification_admission_account%ROWTYPE;
      s game.game_session%ROWTYPE; r game.shooter_verification_run%ROWTYPE; b game.shooter_verification_batch%ROWTYPE;
      t timestamptz; ack jsonb; bytes integer; actions integer;
    BEGIN
      -- Common lock order: global admission, account admission, original session, run.
      SELECT * INTO c FROM game.shooter_verification_admission WHERE singleton FOR UPDATE;
      SELECT * INTO a FROM game.shooter_verification_admission_account WHERE user_id=p_user FOR UPDATE;
      SELECT * INTO s FROM game.game_session WHERE session_id=p_session AND user_id=p_user FOR UPDATE;
      SELECT * INTO r FROM game.shooter_verification_run WHERE run_id=p_run AND user_id=p_user AND session_id=p_session FOR UPDATE;
      IF NOT FOUND THEN RETURN jsonb_build_object('state','invalid','reason','unknown_run'); END IF;
      t:=clock_timestamp();
      IF s.session_id IS NULL OR s.game_id<>'sproto-shooter' OR s.state<>'open' OR s.ticket_redeemed_at IS NULL THEN
        RETURN jsonb_build_object('state','authorization_denied','reason','session_closed');
      END IF;
      IF s.lease_until<=t THEN RETURN jsonb_build_object('state','authorization_denied','reason','session_expired'); END IF;
      IF r.upload_deadline<=t THEN RETURN jsonb_build_object('state','authorization_denied','reason','upload_expired'); END IF;
      IF p_actions IS NULL OR jsonb_typeof(p_actions)<>'array' THEN
        RETURN jsonb_build_object('state','invalid','reason','malformed');
      END IF;
      bytes:=octet_length(p_frames); actions:=jsonb_array_length(p_actions);
      IF p_sequence IS NULL OR p_sequence<0 OR p_sequence>4095 OR p_tick0 IS NULL OR p_tick0<0
        OR p_n IS NULL OR p_n<1 OR p_n>28800 OR p_tick0>161999 OR p_tick0::bigint+p_n::bigint>162000 OR bytes IS NULL OR bytes<1 OR bytes>2097152
        OR actions>32 OR p_digest IS NULL OR p_digest!~'^[0-9a-f]{64}$' THEN
        RETURN jsonb_build_object('state','invalid','reason','malformed');
      END IF;
      SELECT * INTO b FROM game.shooter_verification_batch WHERE run_id=p_run AND sequence=p_sequence;
      IF FOUND THEN
        IF b.request_sha256=p_digest AND b.tick0=p_tick0 AND b.frame_count=p_n AND b.frames=p_frames AND b.actions=p_actions THEN
          RETURN b.received_ack;
        END IF;
        RETURN jsonb_build_object('state','invalid','reason','sequence_conflict');
      END IF;
      IF r.lifecycle<>'open' OR r.sealed_sequence IS NOT NULL OR r.terminal_tick IS NOT NULL THEN
        RETURN jsonb_build_object('state','invalid','reason','run_closed');
      END IF;
      IF p_sequence<>r.accepted_sequence+1 OR p_tick0<>r.accepted_tick THEN
        RETURN jsonb_build_object('state','invalid','reason','noncontiguous');
      END IF;
      IF r.accepted_tick+p_n>162000 OR r.accepted_batches+1>4096 OR r.accepted_bytes+bytes>67108864 OR r.accepted_actions+actions>131072 THEN
        RETURN jsonb_build_object('state','invalid','reason','run_limit');
      END IF;
      IF p_tick0+p_n>floor(GREATEST(0,extract(epoch FROM (t-r.issued_at)))*60)+120 THEN
        RETURN jsonb_build_object('state','pending_retryable','reason','too_fast','retryAfterMs',1000);
      END IF;
      IF c.singleton IS NULL OR a.user_id IS NULL OR c.global_appends_per_minute IS NULL OR c.account_appends_per_minute IS NULL
        OR c.retained_bytes+bytes>c.reserved_bytes OR c.retained_batches+1>c.reserved_batches
        OR a.retained_bytes+bytes>a.reserved_bytes OR a.retained_batches+1>a.reserved_batches THEN
        RETURN jsonb_build_object('state','pending_retryable','reason','capacity_unconfigured');
      END IF;
      ack:=jsonb_build_object('protocol',2,'state','received','runId',p_run,'sequence',p_sequence,'tick0',p_tick0,'n',p_n,
        'acceptedSequence',p_sequence,'acceptedTick',p_tick0+p_n,'digest',p_digest,'receivedAt',t);
      INSERT INTO game.shooter_verification_batch
        (run_id,sequence,tick0,frame_count,frames,encoded_bytes,actions,action_count,request_sha256,received_ack,accepted_at,authorized_lease_until)
        VALUES (p_run,p_sequence,p_tick0,p_n,p_frames,bytes,p_actions,actions,p_digest,ack,t,s.lease_until);
      UPDATE game.shooter_verification_run SET accepted_sequence=p_sequence,accepted_tick=p_tick0+p_n,
        accepted_bytes=accepted_bytes+bytes,accepted_actions=accepted_actions+actions,accepted_batches=accepted_batches+1,
        last_accepted_at=t,updated_at=t WHERE run_id=p_run;
      UPDATE game.shooter_verification_admission SET retained_bytes=retained_bytes+bytes,retained_batches=retained_batches+1 WHERE singleton;
      UPDATE game.shooter_verification_admission_account SET retained_bytes=retained_bytes+bytes,retained_batches=retained_batches+1 WHERE user_id=p_user;
      RETURN ack;
    END; $fn$`,
  ],
});

HubSchema.register({
  id: "0052_shooter_verification_jobs",
  statements: [
    `CREATE TABLE IF NOT EXISTS game.shooter_verification_scheduler (
      singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
      claims_enabled boolean NOT NULL DEFAULT false,
      max_leased integer CHECK (max_leased BETWEEN 1 AND 10000),
      max_account_leased integer CHECK (max_account_leased BETWEEN 1 AND 100),
      max_jobs bigint CHECK (max_jobs BETWEEN 1 AND 10000000),
      max_account_jobs bigint CHECK (max_account_jobs BETWEEN 1 AND 1000000),
      max_attempts_retained bigint CHECK (max_attempts_retained BETWEEN 1 AND 100000000),
      max_account_attempts_retained bigint CHECK (max_account_attempts_retained BETWEEN 1 AND 10000000),
      max_checkpoint_bytes bigint CHECK (max_checkpoint_bytes BETWEEN 16777216 AND 1099511627776),
      max_account_checkpoint_bytes bigint CHECK (max_account_checkpoint_bytes BETWEEN 16777216 AND 1099511627776),
      lease_seconds integer CHECK (lease_seconds BETWEEN 1 AND 300),
      attempt_seconds integer CHECK (attempt_seconds BETWEEN 1 AND 900),
      attempt_limit integer CHECK (attempt_limit BETWEEN 1 AND 100),
      retry_base_seconds integer CHECK (retry_base_seconds BETWEEN 1 AND 300),
      retry_max_seconds integer CHECK (retry_max_seconds BETWEEN 1 AND 3600),
      slice_ticks integer CHECK (slice_ticks BETWEEN 1 AND 4096),
      retained_jobs bigint NOT NULL DEFAULT 0 CHECK (retained_jobs>=0),
      retained_attempts bigint NOT NULL DEFAULT 0 CHECK (retained_attempts>=0),
      reserved_checkpoint_bytes bigint NOT NULL DEFAULT 0 CHECK (reserved_checkpoint_bytes>=0),
      CHECK (NOT claims_enabled OR (max_leased IS NOT NULL AND max_account_leased IS NOT NULL
        AND max_jobs IS NOT NULL AND max_account_jobs IS NOT NULL AND max_attempts_retained IS NOT NULL
        AND max_account_attempts_retained IS NOT NULL AND max_checkpoint_bytes IS NOT NULL
        AND max_account_checkpoint_bytes IS NOT NULL AND lease_seconds IS NOT NULL AND attempt_seconds IS NOT NULL
        AND attempt_limit IS NOT NULL AND retry_base_seconds IS NOT NULL AND retry_max_seconds IS NOT NULL AND slice_ticks IS NOT NULL
        AND lease_seconds<=attempt_seconds AND retry_base_seconds<=retry_max_seconds))
    )`,
    `CREATE TABLE IF NOT EXISTS game.shooter_verification_scheduler_account (
      user_id uuid PRIMARY KEY,
      last_claim_at timestamptz,
      last_considered_at timestamptz,
      retained_jobs bigint NOT NULL DEFAULT 0 CHECK (retained_jobs>=0),
      retained_attempts bigint NOT NULL DEFAULT 0 CHECK (retained_attempts>=0),
      reserved_checkpoint_bytes bigint NOT NULL DEFAULT 0 CHECK (reserved_checkpoint_bytes>=0)
    )`,
    `ALTER TABLE game.shooter_verification_run ADD COLUMN IF NOT EXISTS checkpoint_slot_reserved boolean NOT NULL DEFAULT false`,
    `ALTER TABLE game.shooter_verification_run ADD COLUMN IF NOT EXISTS operational_reason text CHECK (operational_reason IN ('attempts_exhausted','predecessor_mismatch'))`,
    `ALTER TABLE game.shooter_verification_job ADD COLUMN IF NOT EXISTS initial_revision bigint`,
    `ALTER TABLE game.shooter_verification_job ADD COLUMN IF NOT EXISTS continuation_tick integer`,
    `ALTER TABLE game.shooter_verification_job ADD COLUMN IF NOT EXISTS attempt_deadline timestamptz`,
    `UPDATE game.shooter_verification_job SET initial_revision=expected_revision,continuation_tick=tick0 WHERE initial_revision IS NULL OR continuation_tick IS NULL`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_job_binding()
    RETURNS trigger LANGUAGE plpgsql AS $fn$
    BEGIN
      IF TG_OP='INSERT' THEN
        NEW.initial_revision:=NEW.expected_revision;
        NEW.continuation_tick:=NEW.tick0;
      ELSE
        IF ROW(NEW.job_id,NEW.run_id,NEW.sequence_from,NEW.sequence_to,NEW.tick0,NEW.tick_end,NEW.initial_revision,NEW.input_sha256,NEW.max_attempts)
          IS DISTINCT FROM ROW(OLD.job_id,OLD.run_id,OLD.sequence_from,OLD.sequence_to,OLD.tick0,OLD.tick_end,OLD.initial_revision,OLD.input_sha256,OLD.max_attempts)
          OR NEW.continuation_tick<OLD.continuation_tick OR NEW.expected_revision<OLD.expected_revision
          OR NEW.fencing_token<OLD.fencing_token OR NEW.attempts<OLD.attempts
          OR (OLD.state='leased' AND NEW.state='leased' AND NEW.fencing_token=OLD.fencing_token AND NEW.attempt_deadline IS DISTINCT FROM OLD.attempt_deadline)
          OR (OLD.verified_ack IS NOT NULL AND NEW IS DISTINCT FROM OLD) THEN
          RAISE EXCEPTION 'shooter_verification_job_binding_immutable';
        END IF;
      END IF;
      IF NEW.initial_revision IS NULL OR NEW.continuation_tick IS NULL OR NEW.initial_revision<0 OR NEW.continuation_tick<NEW.tick0 OR NEW.continuation_tick>NEW.tick_end
        OR NEW.expected_revision<NEW.initial_revision THEN RAISE EXCEPTION 'shooter_verification_job_continuation'; END IF;
      IF NEW.state='leased' AND (NEW.attempt_deadline IS NULL OR NEW.lease_until>NEW.attempt_deadline) THEN
        RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='shooter_verification_attempt_deadline';
      END IF;
      RETURN NEW;
    END; $fn$`,
    `DO $trigger$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='game.shooter_verification_job'::regclass AND tgname='shooter_verification_job_binding') THEN
        CREATE TRIGGER shooter_verification_job_binding BEFORE INSERT OR UPDATE ON game.shooter_verification_job
          FOR EACH ROW EXECUTE FUNCTION game.shooter_verification_job_binding();
      END IF;
    END; $trigger$`,
    `CREATE TABLE IF NOT EXISTS game.shooter_verification_attempt (
      job_id uuid NOT NULL REFERENCES game.shooter_verification_job(job_id),
      fencing_token bigint NOT NULL CHECK (fencing_token>0),
      lease_owner text NOT NULL CHECK (lease_owner ~ '^[A-Za-z0-9_.:@|-]{1,80}$'),
      predecessor_revision bigint NOT NULL CHECK (predecessor_revision>=0),
      continuation_tick integer NOT NULL CHECK (continuation_tick BETWEEN 0 AND 162000),
      claimed_at timestamptz NOT NULL,
      attempt_deadline timestamptz NOT NULL CHECK (attempt_deadline>claimed_at),
      PRIMARY KEY (job_id,fencing_token)
    )`,
    `CREATE TABLE IF NOT EXISTS game.shooter_verification_attempt_result (
      job_id uuid NOT NULL,
      fencing_token bigint NOT NULL,
      state text NOT NULL CHECK (state IN ('lease_expired','retryable','partial','completed','invalid')),
      reason text NOT NULL CHECK (reason ~ '^[a-z0-9_]{1,80}$'),
      result_revision bigint CHECK (result_revision>=0),
      resolved_tick integer CHECK (resolved_tick BETWEEN 0 AND 162000),
      checkpoint_sha256 text CHECK (checkpoint_sha256 ~ '^[0-9a-f]{64}$'),
      recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (job_id,fencing_token),
      FOREIGN KEY (job_id,fencing_token) REFERENCES game.shooter_verification_attempt(job_id,fencing_token)
    )`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_attempt_immutable()
    RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN RAISE EXCEPTION 'shooter_verification_attempt_immutable'; END; $fn$`,
    `DO $trigger$ DECLARE name text; BEGIN
      FOREACH name IN ARRAY ARRAY['shooter_verification_attempt','shooter_verification_attempt_result'] LOOP
        IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid=('game.'||name)::regclass AND tgname='shooter_verification_attempt_immutable') THEN
          EXECUTE format('CREATE TRIGGER shooter_verification_attempt_immutable BEFORE UPDATE OR DELETE ON game.%I FOR EACH ROW EXECUTE FUNCTION game.shooter_verification_attempt_immutable()',name);
        END IF;
      END LOOP;
    END; $trigger$`,
    `CREATE INDEX IF NOT EXISTS shooter_verification_jobs_owner ON game.shooter_verification_run(user_id,verified_tick,issued_at,run_id) WHERE lifecycle IN ('open','sealed','expired','terminal')`,
    `UPDATE game.shooter_verification_run SET checkpoint_slot_reserved=true WHERE checkpoint_json IS NOT NULL`,
    `INSERT INTO game.shooter_verification_scheduler(singleton,retained_jobs,reserved_checkpoint_bytes)
      SELECT true,(SELECT count(*) FROM game.shooter_verification_job),count(*)*16777216 FROM game.shooter_verification_run WHERE checkpoint_slot_reserved ON CONFLICT(singleton) DO NOTHING`,
    `INSERT INTO game.shooter_verification_scheduler_account(user_id,retained_jobs,reserved_checkpoint_bytes)
      SELECT r.user_id,count(j.job_id),count(DISTINCT r.run_id) FILTER(WHERE r.checkpoint_slot_reserved)*16777216 FROM game.shooter_verification_run r LEFT JOIN game.shooter_verification_job j USING(run_id)
      GROUP BY r.user_id ON CONFLICT(user_id) DO NOTHING`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_claim(p_owner text)
    RETURNS jsonb LANGUAGE plpgsql AS $fn$
    DECLARE c game.shooter_verification_scheduler%ROWTYPE; a game.shooter_verification_scheduler_account%ROWTYPE;
      r game.shooter_verification_run%ROWTYPE; j game.shooter_verification_job%ROWTYPE; b game.shooter_verification_batch%ROWTYPE;
      candidate record; t timestamptz; jid uuid; delay_seconds integer;
    BEGIN
      IF p_owner IS NULL OR p_owner!~'^[A-Za-z0-9_.:@|-]{1,80}$' THEN RETURN jsonb_build_object('state','refused','reason','bad_worker'); END IF;
      -- All decisions use this short lock; it is never held during replay.
      SELECT * INTO c FROM game.shooter_verification_scheduler WHERE singleton FOR UPDATE;
      IF NOT FOUND OR NOT c.claims_enabled THEN RETURN jsonb_build_object('state','pending_retryable','reason','workers_disabled'); END IF;
      t:=clock_timestamp();
      -- One lazy candidate per account is ordered by least recently served user.
      -- Expired leases participate even at capacity, so crashes cannot strand slots.
      FOR candidate IN
        SELECT eligible.run_id FROM (SELECT DISTINCT ON (rr.user_id) rr.run_id,rr.user_id,rr.issued_at,aa.last_considered_at FROM game.shooter_verification_run rr
        LEFT JOIN game.shooter_verification_scheduler_account aa ON aa.user_id=rr.user_id
        WHERE rr.lifecycle IN ('open','sealed','expired','terminal') AND rr.verified_tick<rr.accepted_tick
          AND NOT EXISTS (SELECT 1 FROM game.shooter_verification_job bad WHERE bad.run_id=rr.run_id AND bad.state='quarantined')
          AND NOT EXISTS (SELECT 1 FROM game.shooter_verification_job busy WHERE busy.run_id=rr.run_id
            AND (busy.state='leased' AND busy.lease_until>t OR busy.state='retry_wait' AND busy.next_attempt_at>t))
        ORDER BY rr.user_id,rr.issued_at,rr.run_id) eligible
        ORDER BY eligible.last_considered_at NULLS FIRST,eligible.issued_at,eligible.run_id LIMIT 256
      LOOP
        INSERT INTO game.shooter_verification_scheduler_account(user_id) SELECT user_id FROM game.shooter_verification_run WHERE run_id=candidate.run_id ON CONFLICT DO NOTHING;
        SELECT * INTO a FROM game.shooter_verification_scheduler_account WHERE user_id=(SELECT user_id FROM game.shooter_verification_run WHERE run_id=candidate.run_id) FOR UPDATE;
        SELECT * INTO r FROM game.shooter_verification_run WHERE run_id=candidate.run_id FOR UPDATE;
        t:=clock_timestamp();
        UPDATE game.shooter_verification_scheduler_account SET last_considered_at=t WHERE user_id=r.user_id;
        SELECT * INTO j FROM game.shooter_verification_job WHERE run_id=r.run_id AND state IN ('ready','leased','retry_wait') FOR UPDATE;
        IF FOUND AND j.state='leased' THEN
          IF j.lease_until>t THEN CONTINUE; END IF;
          INSERT INTO game.shooter_verification_attempt_result(job_id,fencing_token,state,reason)
            VALUES(j.job_id,j.fencing_token,'lease_expired','lease_expired') ON CONFLICT DO NOTHING;
          IF j.attempts>=j.max_attempts THEN
            UPDATE game.shooter_verification_job SET state='quarantined',lease_owner=NULL,lease_until=NULL,attempt_deadline=NULL,last_error='attempts_exhausted',updated_at=t WHERE job_id=j.job_id;
            UPDATE game.shooter_verification_run SET lifecycle=CASE WHEN lifecycle IN ('open','sealed','quarantined') THEN 'quarantined' ELSE lifecycle END,operational_reason='attempts_exhausted',updated_at=t WHERE run_id=r.run_id;
          ELSE
            delay_seconds:=LEAST(c.retry_max_seconds,c.retry_base_seconds*power(2,LEAST(j.attempts-1,16)))::integer;
            UPDATE game.shooter_verification_job SET state='retry_wait',lease_owner=NULL,lease_until=NULL,attempt_deadline=NULL,last_error='lease_expired',next_attempt_at=t+make_interval(secs=>delay_seconds),updated_at=t WHERE job_id=j.job_id;
          END IF;
          CONTINUE;
        END IF;
        IF j.job_id IS NOT NULL AND (j.continuation_tick<>r.verified_tick OR j.expected_revision<>r.revision) THEN
          UPDATE game.shooter_verification_job SET state='quarantined',lease_owner=NULL,lease_until=NULL,attempt_deadline=NULL,last_error='predecessor_mismatch',updated_at=t WHERE job_id=j.job_id;
          UPDATE game.shooter_verification_run SET lifecycle=CASE WHEN lifecycle IN ('open','sealed','quarantined') THEN 'quarantined' ELSE lifecycle END,operational_reason='predecessor_mismatch',updated_at=t WHERE run_id=r.run_id;
          CONTINUE;
        END IF;
        IF (SELECT count(*) FROM game.shooter_verification_job WHERE state='leased' AND lease_until>t)>=c.max_leased
          OR (SELECT count(*) FROM game.shooter_verification_job x JOIN game.shooter_verification_run y USING(run_id) WHERE y.user_id=r.user_id AND x.state='leased' AND x.lease_until>t)>=c.max_account_leased THEN CONTINUE; END IF;
        IF c.retained_attempts>=c.max_attempts_retained OR a.retained_attempts>=c.max_account_attempts_retained THEN CONTINUE; END IF;
        IF NOT r.checkpoint_slot_reserved THEN
          IF c.reserved_checkpoint_bytes+16777216>c.max_checkpoint_bytes OR a.reserved_checkpoint_bytes+16777216>c.max_account_checkpoint_bytes THEN CONTINUE; END IF;
        END IF;
        SELECT * INTO b FROM game.shooter_verification_batch WHERE run_id=r.run_id AND tick0<=r.verified_tick AND tick0+frame_count>r.verified_tick;
        IF NOT FOUND THEN CONTINUE; END IF;
        IF j.job_id IS NULL THEN
          IF c.retained_jobs>=c.max_jobs OR a.retained_jobs>=c.max_account_jobs THEN CONTINUE; END IF;
          jid:=gen_random_uuid();
          INSERT INTO game.shooter_verification_job(job_id,run_id,sequence_from,sequence_to,tick0,tick_end,expected_revision,input_sha256,max_attempts,state)
            VALUES(jid,r.run_id,b.sequence,b.sequence,r.verified_tick,LEAST(b.tick0+b.frame_count,r.verified_tick+c.slice_ticks),r.revision,b.request_sha256,c.attempt_limit,'ready') RETURNING * INTO j;
          UPDATE game.shooter_verification_scheduler SET retained_jobs=retained_jobs+1 WHERE singleton;
          UPDATE game.shooter_verification_scheduler_account SET retained_jobs=retained_jobs+1 WHERE user_id=r.user_id;
        END IF;
        IF j.attempts>=j.max_attempts THEN
          UPDATE game.shooter_verification_job SET state='quarantined',last_error='attempts_exhausted',updated_at=t WHERE job_id=j.job_id;
          UPDATE game.shooter_verification_run SET lifecycle=CASE WHEN lifecycle IN ('open','sealed','quarantined') THEN 'quarantined' ELSE lifecycle END,operational_reason='attempts_exhausted',updated_at=t WHERE run_id=r.run_id; CONTINUE;
        END IF;
        IF NOT r.checkpoint_slot_reserved THEN
          UPDATE game.shooter_verification_run SET checkpoint_slot_reserved=true WHERE run_id=r.run_id;
          UPDATE game.shooter_verification_scheduler SET reserved_checkpoint_bytes=reserved_checkpoint_bytes+16777216 WHERE singleton;
          UPDATE game.shooter_verification_scheduler_account SET reserved_checkpoint_bytes=reserved_checkpoint_bytes+16777216 WHERE user_id=r.user_id;
        END IF;
        UPDATE game.shooter_verification_job SET state='leased',fencing_token=fencing_token+1,attempts=attempts+1,lease_owner=p_owner,
          lease_until=t+make_interval(secs=>c.lease_seconds),attempt_deadline=t+make_interval(secs=>c.attempt_seconds),updated_at=t
          WHERE job_id=j.job_id RETURNING * INTO j;
        INSERT INTO game.shooter_verification_attempt(job_id,fencing_token,lease_owner,predecessor_revision,continuation_tick,claimed_at,attempt_deadline)
          VALUES(j.job_id,j.fencing_token,p_owner,j.expected_revision,j.continuation_tick,t,j.attempt_deadline);
        UPDATE game.shooter_verification_scheduler SET retained_attempts=retained_attempts+1 WHERE singleton;
        UPDATE game.shooter_verification_scheduler_account SET retained_attempts=retained_attempts+1,last_claim_at=t WHERE user_id=r.user_id;
        RETURN jsonb_build_object('state','leased','claim',jsonb_build_object(
          'jobId',j.job_id,'runId',r.run_id,'accountId',r.user_id,'sessionId',r.session_id,'fence',j.fencing_token,
          'initialRevision',j.initial_revision,'expectedRevision',j.expected_revision,'inputSha256',j.input_sha256,
          'tick0',j.tick0,'tickEnd',j.tick_end,'continuationTick',j.continuation_tick),
          'leaseUntil',j.lease_until,'attemptDeadline',j.attempt_deadline);
      END LOOP;
      RETURN jsonb_build_object('state','pending_retryable','reason','no_capacity_or_ready_work');
    END; $fn$`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_fence_live(p_job uuid,p_owner text,p_fence bigint,p_revision bigint)
    RETURNS boolean LANGUAGE sql VOLATILE AS $fn$
      SELECT EXISTS(SELECT 1 FROM game.shooter_verification_job j JOIN game.shooter_verification_run r USING(run_id)
        WHERE j.job_id=p_job AND j.state='leased' AND j.lease_owner=p_owner AND j.fencing_token=p_fence
          AND r.lifecycle IN ('open','sealed','expired','terminal') AND j.expected_revision=p_revision AND r.revision=p_revision AND r.verified_tick=j.continuation_tick
          AND j.lease_until>clock_timestamp() AND j.attempt_deadline>clock_timestamp())
    $fn$`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_renew(p_job uuid,p_owner text,p_fence bigint,p_revision bigint)
    RETURNS jsonb LANGUAGE plpgsql AS $fn$
    DECLARE c game.shooter_verification_scheduler%ROWTYPE; j game.shooter_verification_job%ROWTYPE; t timestamptz;
    BEGIN
      SELECT * INTO c FROM game.shooter_verification_scheduler WHERE singleton FOR UPDATE;
      PERFORM 1 FROM game.shooter_verification_scheduler_account WHERE user_id=(SELECT r.user_id FROM game.shooter_verification_job x JOIN game.shooter_verification_run r USING(run_id) WHERE x.job_id=p_job) FOR UPDATE;
      PERFORM 1 FROM game.shooter_verification_run WHERE run_id=(SELECT run_id FROM game.shooter_verification_job WHERE job_id=p_job) FOR UPDATE;
      SELECT * INTO j FROM game.shooter_verification_job WHERE job_id=p_job FOR UPDATE;
      IF NOT game.shooter_verification_fence_live(p_job,p_owner,p_fence,p_revision) THEN RETURN jsonb_build_object('state','stale','reason','stale_lease'); END IF;
      t:=clock_timestamp();
      UPDATE game.shooter_verification_job SET lease_until=LEAST(j.attempt_deadline,t+make_interval(secs=>c.lease_seconds)),updated_at=t WHERE job_id=p_job RETURNING * INTO j;
      RETURN jsonb_build_object('state','leased','leaseUntil',j.lease_until,'attemptDeadline',j.attempt_deadline);
    END; $fn$`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_retry(p_job uuid,p_owner text,p_fence bigint,p_revision bigint,p_reason text)
    RETURNS jsonb LANGUAGE plpgsql AS $fn$
    DECLARE c game.shooter_verification_scheduler%ROWTYPE; j game.shooter_verification_job%ROWTYPE; t timestamptz; delay_seconds integer;
    BEGIN
      IF p_reason IS NULL OR p_reason NOT IN ('execution_timeout','worker_crash','artifact_unavailable','checkpoint_export_failure','database_issue') THEN RETURN jsonb_build_object('state','refused','reason','bad_retry_reason'); END IF;
      SELECT * INTO c FROM game.shooter_verification_scheduler WHERE singleton FOR UPDATE;
      PERFORM 1 FROM game.shooter_verification_scheduler_account WHERE user_id=(SELECT r.user_id FROM game.shooter_verification_job x JOIN game.shooter_verification_run r USING(run_id) WHERE x.job_id=p_job) FOR UPDATE;
      PERFORM 1 FROM game.shooter_verification_run WHERE run_id=(SELECT run_id FROM game.shooter_verification_job WHERE job_id=p_job) FOR UPDATE;
      SELECT * INTO j FROM game.shooter_verification_job WHERE job_id=p_job FOR UPDATE;
      IF NOT game.shooter_verification_fence_live(p_job,p_owner,p_fence,p_revision) THEN RETURN jsonb_build_object('state','stale','reason','stale_lease'); END IF;
      t:=clock_timestamp();
      INSERT INTO game.shooter_verification_attempt_result(job_id,fencing_token,state,reason) VALUES(p_job,p_fence,'retryable',p_reason);
      delay_seconds:=LEAST(c.retry_max_seconds,c.retry_base_seconds*power(2,LEAST(j.attempts-1,16)))::integer;
      UPDATE game.shooter_verification_job SET state=CASE WHEN attempts>=max_attempts THEN 'quarantined' ELSE 'retry_wait' END,
        lease_owner=NULL,lease_until=NULL,attempt_deadline=NULL,last_error=p_reason,next_attempt_at=t+make_interval(secs=>delay_seconds),updated_at=t
        WHERE job_id=p_job RETURNING * INTO j;
      IF j.state='quarantined' THEN UPDATE game.shooter_verification_run SET lifecycle=CASE WHEN lifecycle IN ('open','sealed','quarantined') THEN 'quarantined' ELSE lifecycle END,operational_reason='attempts_exhausted',updated_at=t WHERE run_id=j.run_id; END IF;
      RETURN jsonb_build_object('state','pending_retryable','reason',CASE WHEN j.state='quarantined' THEN 'attempts_exhausted' ELSE p_reason END,'quarantined',j.state='quarantined','nextAttemptAt',j.next_attempt_at);
    END; $fn$`,
  ],
});

HubSchema.register({
  id: "0053_shooter_verification_internal",
  statements: [
    `CREATE OR REPLACE FUNCTION game.shooter_verification_gateway_receipt_budget()
      RETURNS bigint LANGUAGE sql IMMUTABLE AS $fn$ SELECT 65536::bigint $fn$`,
    `CREATE TABLE IF NOT EXISTS game.shooter_verification_gateway (
      singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), enabled boolean NOT NULL DEFAULT false,
      global_attempts_per_minute integer CHECK(global_attempts_per_minute BETWEEN 1 AND 1000000),
      account_attempts_per_minute integer CHECK(account_attempts_per_minute BETWEEN 1 AND 100000),
      rate_window timestamptz, rate_attempts integer NOT NULL DEFAULT 0 CHECK(rate_attempts>=0),
      max_requests bigint CHECK(max_requests BETWEEN 1 AND 10000000),
      max_principal_requests bigint CHECK(max_principal_requests BETWEEN 1 AND 1000000),
      max_receipt_bytes bigint CHECK(max_receipt_bytes BETWEEN game.shooter_verification_gateway_receipt_budget() AND 1099511627776),
      max_principal_receipt_bytes bigint CHECK(max_principal_receipt_bytes BETWEEN game.shooter_verification_gateway_receipt_budget() AND 1099511627776),
      retained_requests bigint NOT NULL DEFAULT 0 CHECK(retained_requests>=0),
      reserved_receipt_bytes bigint NOT NULL DEFAULT 0 CHECK(reserved_receipt_bytes>=0),
      CHECK(NOT enabled OR (global_attempts_per_minute IS NOT NULL AND account_attempts_per_minute IS NOT NULL AND max_requests IS NOT NULL AND max_principal_requests IS NOT NULL AND max_receipt_bytes IS NOT NULL AND max_principal_receipt_bytes IS NOT NULL))
    )`,
    `INSERT INTO game.shooter_verification_gateway(singleton) VALUES(true) ON CONFLICT DO NOTHING`,
    `CREATE TABLE IF NOT EXISTS game.shooter_verification_gateway_rate (
      account_id uuid PRIMARY KEY, rate_window timestamptz NOT NULL,
      attempts integer NOT NULL CHECK(attempts>=0)
    )`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_gateway_preflight(a uuid)
      RETURNS jsonb LANGUAGE plpgsql AS $fn$
      DECLARE cfg game.shooter_verification_gateway%ROWTYPE; rate game.shooter_verification_gateway_rate%ROWTYPE; win timestamptz;
      BEGIN
        -- No row is created for arbitrary account IDs. Body/token are not parsed.
        IF NOT EXISTS(SELECT 1 FROM game.shooter_verification_principal WHERE account_id=a) THEN
          RETURN jsonb_build_object('state','authorization_denied','reason','unauthorized'); END IF;
        SELECT * INTO cfg FROM game.shooter_verification_gateway WHERE singleton FOR UPDATE;
        IF NOT FOUND OR NOT cfg.enabled OR cfg.global_attempts_per_minute IS NULL OR cfg.account_attempts_per_minute IS NULL THEN
          RETURN jsonb_build_object('state','pending_retryable','reason','gateway_disabled'); END IF;
        win:=clock_timestamp();
        IF cfg.rate_window IS NULL OR cfg.rate_window+interval '1 minute'<=win THEN
          UPDATE game.shooter_verification_gateway SET rate_window=win,rate_attempts=0 WHERE singleton;
          cfg.rate_attempts:=0; cfg.rate_window:=win;
        END IF;
        INSERT INTO game.shooter_verification_gateway_rate(account_id,rate_window,attempts) VALUES(a,win,0) ON CONFLICT DO NOTHING;
        SELECT * INTO rate FROM game.shooter_verification_gateway_rate WHERE account_id=a FOR UPDATE;
        IF rate.rate_window+interval '1 minute'<=win THEN
          UPDATE game.shooter_verification_gateway_rate SET rate_window=win,attempts=0 WHERE account_id=a;
          rate.attempts:=0; rate.rate_window:=win;
        END IF;
        IF cfg.rate_attempts>=cfg.global_attempts_per_minute OR rate.attempts>=cfg.account_attempts_per_minute THEN
          RETURN jsonb_build_object('state','pending_retryable','reason','rate_limited','retryAt',CASE WHEN cfg.rate_attempts>=cfg.global_attempts_per_minute THEN cfg.rate_window+interval '1 minute' ELSE rate.rate_window+interval '1 minute' END); END IF;
        UPDATE game.shooter_verification_gateway SET rate_attempts=rate_attempts+1 WHERE singleton;
        UPDATE game.shooter_verification_gateway_rate SET attempts=attempts+1 WHERE account_id=a;
        RETURN jsonb_build_object('state','ready');
      END; $fn$`,
    `CREATE TABLE IF NOT EXISTS game.shooter_verification_worker (
      worker_id text PRIMARY KEY CHECK(worker_id ~ '^[A-Za-z0-9_.:@|-]{1,80}$'),
      account_id uuid NOT NULL, UNIQUE(worker_id,account_id)
    )`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_worker_immutable()
      RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN RAISE EXCEPTION 'shooter_worker_identity_immutable'; END; $fn$`,
    `DO $trigger$ BEGIN
      IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='game.shooter_verification_worker'::regclass AND tgname='shooter_worker_identity_immutable') THEN
        CREATE TRIGGER shooter_worker_identity_immutable BEFORE UPDATE OR DELETE ON game.shooter_verification_worker
          FOR EACH ROW EXECUTE FUNCTION game.shooter_verification_worker_immutable();
      END IF;
    END; $trigger$`,
    `CREATE TABLE IF NOT EXISTS game.shooter_verification_principal (
      account_id uuid NOT NULL, worker_id text NOT NULL CHECK(worker_id ~ '^[A-Za-z0-9_.:@|-]{1,80}$'),
      key_id text NOT NULL CHECK(key_id ~ '^[A-Za-z0-9_.:@|-]{1,80}$'), token_sha256 text NOT NULL CHECK(token_sha256 ~ '^[0-9a-f]{64}$'),
      scopes text[] NOT NULL CHECK(cardinality(scopes) BETWEEN 1 AND 4 AND scopes <@ ARRAY['claim','renew','retry','result']::text[]),
      not_before timestamptz NOT NULL, expires_at timestamptz NOT NULL CHECK(expires_at>not_before), revoked_at timestamptz,
      retained_requests bigint NOT NULL DEFAULT 0 CHECK(retained_requests>=0),
      reserved_receipt_bytes bigint NOT NULL DEFAULT 0 CHECK(reserved_receipt_bytes>=0),
      PRIMARY KEY(account_id,worker_id,key_id), UNIQUE(worker_id,key_id),
      FOREIGN KEY(worker_id,account_id) REFERENCES game.shooter_verification_worker(worker_id,account_id)
    )`,
    `CREATE TABLE IF NOT EXISTS game.shooter_verification_gateway_receipt (
      account_id uuid NOT NULL, worker_id text NOT NULL, key_id text NOT NULL,
      request_id text NOT NULL CHECK(request_id ~ '^[A-Za-z0-9_.:@|-]{1,80}$'),
      operation text NOT NULL CHECK(operation IN ('claim','renew','retry','result')),
      request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[0-9a-f]{64}$'),
      acknowledgment jsonb NOT NULL CHECK(jsonb_typeof(acknowledgment)='object' AND octet_length(acknowledgment::text)<=game.shooter_verification_gateway_receipt_budget() AND NOT (acknowledgment ? 'work')),
      created_at timestamptz NOT NULL,
      PRIMARY KEY(worker_id,request_id),
      FOREIGN KEY(account_id,worker_id,key_id) REFERENCES game.shooter_verification_principal(account_id,worker_id,key_id)
    )`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_gateway_receipt_immutable()
      RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN RAISE EXCEPTION 'shooter_gateway_receipt_immutable'; END; $fn$`,
    `DO $trigger$ BEGIN
      IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='game.shooter_verification_gateway_receipt'::regclass AND tgname='shooter_gateway_receipt_immutable') THEN
        CREATE TRIGGER shooter_gateway_receipt_immutable BEFORE UPDATE OR DELETE ON game.shooter_verification_gateway_receipt
          FOR EACH ROW EXECUTE FUNCTION game.shooter_verification_gateway_receipt_immutable();
      END IF;
    END; $trigger$`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_hash_equal(a text,b text)
      RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $fn$ DECLARE d integer:=0; i integer;
      BEGIN IF a IS NULL OR b IS NULL OR length(a)<>64 OR length(b)<>64 THEN RETURN false; END IF;
        FOR i IN 1..64 LOOP d:=d | (ascii(substr(a,i,1)) # ascii(substr(b,i,1))); END LOOP;
        RETURN d=0;
      END; $fn$`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_private_work(c jsonb,owner_id text)
      RETURNS jsonb LANGUAGE plpgsql AS $fn$
      DECLARE r game.shooter_verification_run%ROWTYPE; j game.shooter_verification_job%ROWTYPE;
        b game.shooter_verification_batch%ROWTYPE; issuance jsonb; accepted_before boolean;
      BEGIN
        SELECT * INTO j FROM game.shooter_verification_job WHERE job_id=(c->>'jobId')::uuid;
        SELECT * INTO r FROM game.shooter_verification_run WHERE run_id=j.run_id;
        SELECT * INTO b FROM game.shooter_verification_batch WHERE run_id=j.run_id AND sequence=j.sequence_from;
        SELECT issuance_json::jsonb INTO issuance FROM game.shooter_run WHERE run_id=r.run_id AND user_id=r.user_id AND session_id=r.session_id;
        IF j.job_id IS NULL OR r.run_id IS NULL OR b.run_id IS NULL OR j.state<>'leased' OR j.lease_owner<>owner_id OR j.fencing_token<>(c->>'fence')::bigint
          OR j.expected_revision<>r.revision OR j.continuation_tick<>r.verified_tick OR j.sequence_from<>j.sequence_to
          OR b.request_sha256<>j.input_sha256 OR j.tick0<b.tick0 OR j.tick_end>b.tick0+b.frame_count
          OR jsonb_typeof(issuance)<>'object' OR issuance->>'runId' IS DISTINCT FROM r.run_id
          OR issuance->>'accountId' IS DISTINCT FROM r.user_id::text OR issuance->>'sessionId' IS DISTINCT FROM r.session_id::text
          OR issuance->>'contentFingerprint' IS DISTINCT FROM r.content_fingerprint
          OR (r.checkpoint_json IS NULL AND r.verified_tick<>0) THEN
          RAISE EXCEPTION 'private_work_unavailable';
        END IF;
        IF r.upload_protocol<>2 OR r.simulator_protocol<>1 OR r.checkpoint_schema<>2 OR r.economy_policy<>1
          OR r.artifact_sha256<>'797029721efe6124b718d84349cd255cd52529d3105b2da1d33e97da8d734aa9'
          OR r.source_commit<>'05f7a0a245af921fc65a99588564175c19658e38' OR r.content_fingerprint<>'cea1f88b' THEN
          RAISE EXCEPTION 'private_work_unavailable';
        END IF;
        IF r.checkpoint_json IS NOT NULL AND r.checkpoint_sha256 IS DISTINCT FROM encode(sha256(convert_to(r.checkpoint_json::text,'UTF8')),'hex') THEN RAISE EXCEPTION 'private_work_unavailable'; END IF;
        -- Accepted batch exists durably; no client boolean supplies this fact.
        -- PR11 must stop distinct append atomically when terminal is committed.
        IF r.terminal_tick IS NOT NULL AND (to_jsonb(r)->>'terminal_accepted_sequence') IS NULL THEN RAISE EXCEPTION 'private_work_unavailable'; END IF;
        accepted_before:=r.terminal_tick IS NULL OR b.sequence<=(to_jsonb(r)->>'terminal_accepted_sequence')::int;
        RETURN jsonb_build_object('claim',c,
          'manifest',jsonb_build_object('artifact','shooter-sim','sourceCommit',r.source_commit,'sha256',r.artifact_sha256,
            'protocol',r.simulator_protocol,'contentFingerprint',r.content_fingerprint,'uploadProtocol',r.upload_protocol,
            'replayApiVersion',2,'checkpointSchema',r.checkpoint_schema,'economyPolicy',r.economy_policy),
          'issuance',issuance,'checkpoint',r.checkpoint_json,
          'batch',jsonb_build_object('protocol',2,'runId',b.run_id,'sequence',b.sequence,'tick0',b.tick0,'n',b.frame_count,'frames',b.frames,'actions',b.actions),
          'accepted',jsonb_build_object('runId',b.run_id,'sequence',b.sequence,'tick0',b.tick0,'n',b.frame_count,'sha256',b.request_sha256,
            'binding',jsonb_build_object('runId',r.run_id,'accountId',r.user_id,'sessionId',r.session_id,'day',issuance->>'day'),
            'acceptedBeforeTerminal',accepted_before),'maxWorkFrames',least(4096,j.tick_end-j.continuation_tick));
      END; $fn$`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_commit_worker_result(a uuid,w text,k text,rid text,digest text,body jsonb)
      RETURNS jsonb LANGUAGE plpgsql AS $fn$
      DECLARE c jsonb; ack jsonb; job game.shooter_verification_job%ROWTYPE; run game.shooter_verification_run%ROWTYPE;
      BEGIN
            c:=body->'result'->'binding';
            -- Match the scheduler lock order before evaluating the live fence.
            PERFORM 1 FROM game.shooter_verification_scheduler WHERE singleton FOR UPDATE;
            SELECT * INTO job FROM game.shooter_verification_job WHERE job_id=(c->>'jobId')::uuid;
            PERFORM 1 FROM game.shooter_verification_scheduler_account WHERE user_id=(SELECT user_id FROM game.shooter_verification_run WHERE run_id=job.run_id) FOR UPDATE;
            SELECT * INTO run FROM game.shooter_verification_run WHERE run_id=job.run_id FOR UPDATE;
            SELECT * INTO job FROM game.shooter_verification_job WHERE job_id=(c->>'jobId')::uuid FOR UPDATE;
            IF NOT game.shooter_verification_fence_live(job.job_id,w,(c->>'fence')::bigint,(c->>'expectedRevision')::bigint)
              OR c->>'runId' IS DISTINCT FROM job.run_id OR c->>'accountId' IS DISTINCT FROM run.user_id::text
              OR c->>'sessionId' IS DISTINCT FROM run.session_id::text OR c->>'inputSha256' IS DISTINCT FROM job.input_sha256
              OR (c->>'initialRevision')::bigint IS DISTINCT FROM job.initial_revision OR (c->>'tick0')::int IS DISTINCT FROM job.tick0
              OR (c->>'tickEnd')::int IS DISTINCT FROM job.tick_end OR (c->>'continuationTick')::int IS DISTINCT FROM job.continuation_tick
              OR body->'manifest'->>'sha256' IS DISTINCT FROM run.artifact_sha256
              OR body->'manifest'->>'sourceCommit' IS DISTINCT FROM run.source_commit
              OR (body->'manifest'->>'economyPolicy')::int IS DISTINCT FROM run.economy_policy THEN
              ack:=jsonb_build_object('state','authorization_denied','reason','stale_or_unbound_result');
            ELSE
              -- PR11 must supply authoritative CP/revision/counter commit. PR10
              -- deliberately neither stores supplied CP nor completes a job.
              ack:=jsonb_build_object('state','pending_retryable','reason','result_commit_unavailable','pendingDependency','PR11');
            END IF;
        RETURN ack;
      END; $fn$`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_internal(a uuid,w text,k text,h text,op text,rid text,digest text,body jsonb)
      RETURNS jsonb LANGUAGE plpgsql AS $fn$
      DECLARE p game.shooter_verification_principal%ROWTYPE; cfg game.shooter_verification_gateway%ROWTYPE;
        old game.shooter_verification_gateway_receipt%ROWTYPE; ack jsonb; t timestamptz;
      BEGIN
        -- Lock order principal -> gateway config -> scheduler -> account -> run -> job.
        -- Preflight is only an optimization; authorization is rechecked here.
        SELECT * INTO p FROM game.shooter_verification_principal WHERE account_id=a AND worker_id=w AND key_id=k FOR UPDATE;
        IF NOT FOUND THEN RETURN jsonb_build_object('state','authorization_denied','reason','unauthorized'); END IF;
        SELECT * INTO cfg FROM game.shooter_verification_gateway WHERE singleton FOR UPDATE;
        t:=clock_timestamp();
        IF cfg.singleton IS NULL OR NOT cfg.enabled THEN RETURN jsonb_build_object('state','pending_retryable','reason','gateway_disabled'); END IF;
        IF p.revoked_at IS NOT NULL OR p.not_before>t OR p.expires_at<=t OR NOT op=ANY(p.scopes)
          OR NOT game.shooter_verification_hash_equal(p.token_sha256,h) THEN
          RETURN jsonb_build_object('state','authorization_denied','reason','unauthorized');
        END IF;
        IF op IS NULL OR rid IS NULL OR digest IS NULL OR rid !~ '^[A-Za-z0-9_.:@|-]{1,80}$' OR digest !~ '^[0-9a-f]{64}$' OR op NOT IN ('claim','renew','retry','result') THEN
          RETURN jsonb_build_object('state','invalid','reason','malformed'); END IF;
        SELECT * INTO old FROM game.shooter_verification_gateway_receipt WHERE worker_id=w AND request_id=rid;
        IF FOUND THEN
          IF old.operation<>op OR old.request_sha256<>digest THEN RETURN jsonb_build_object('state','invalid','reason','request_conflict'); END IF;
          RETURN old.acknowledgment;
        END IF;
        -- Reserve only the immutable small acknowledgment; private work is transient.
        IF cfg.retained_requests>=cfg.max_requests OR p.retained_requests>=cfg.max_principal_requests
          OR cfg.reserved_receipt_bytes+game.shooter_verification_gateway_receipt_budget()>cfg.max_receipt_bytes OR p.reserved_receipt_bytes+game.shooter_verification_gateway_receipt_budget()>cfg.max_principal_receipt_bytes THEN
          RETURN jsonb_build_object('state','pending_retryable','reason','gateway_capacity'); END IF;
        BEGIN
          IF op='claim' THEN
            ack:=game.shooter_verification_claim(w);
          ELSIF op='renew' THEN
            ack:=game.shooter_verification_renew((body->>'jobId')::uuid,w,(body->>'fence')::bigint,(body->>'expectedRevision')::bigint);
          ELSIF op='retry' THEN
            ack:=game.shooter_verification_retry((body->>'jobId')::uuid,w,(body->>'fence')::bigint,(body->>'expectedRevision')::bigint,body->>'reason');
          ELSE
            ack:=game.shooter_verification_commit_worker_result(a,w,k,rid,digest,body);
          END IF;
          -- A claim/renew can have waited on downstream locks across key expiry.
          -- Raising inside this subtransaction rolls back ALL queue mutations.
          IF p.expires_at<=clock_timestamp() OR p.not_before>clock_timestamp() THEN RAISE EXCEPTION 'gateway_auth_expired'; END IF;
          IF octet_length(ack::text)>game.shooter_verification_gateway_receipt_budget() THEN RAISE EXCEPTION 'private_work_unavailable'; END IF;
          INSERT INTO game.shooter_verification_gateway_receipt(account_id,worker_id,key_id,request_id,operation,request_sha256,acknowledgment,created_at)
            VALUES(a,w,k,rid,op,digest,ack,clock_timestamp());
          UPDATE game.shooter_verification_gateway SET retained_requests=retained_requests+1,reserved_receipt_bytes=reserved_receipt_bytes+game.shooter_verification_gateway_receipt_budget() WHERE singleton;
          UPDATE game.shooter_verification_principal SET retained_requests=retained_requests+1,reserved_receipt_bytes=reserved_receipt_bytes+game.shooter_verification_gateway_receipt_budget()
            WHERE account_id=a AND worker_id=w AND key_id=k;
          RETURN ack;
        EXCEPTION WHEN raise_exception THEN
          IF SQLERRM='gateway_auth_expired' THEN RETURN jsonb_build_object('state','authorization_denied','reason','unauthorized');
          ELSIF SQLERRM='private_work_unavailable' THEN RETURN jsonb_build_object('state','pending_retryable','reason','private_work_unavailable');
          ELSE RAISE; END IF;
        END;
      EXCEPTION WHEN OTHERS THEN
        -- Roll back all server-side mutations and return no SQL error/parameters
        -- to Nakama's SQL adapter (which otherwise logs its argument array).
        -- Connection/driver cancellation errors need deployment log filtering.
        RETURN jsonb_build_object('state','pending_retryable','reason','gateway_unavailable');
      END; $fn$`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_private_response(a uuid,w text,k text,h text,rid text,digest text)
      RETURNS jsonb LANGUAGE plpgsql AS $fn$
      DECLARE p game.shooter_verification_principal%ROWTYPE; cfg game.shooter_verification_gateway%ROWTYPE;
        saved game.shooter_verification_gateway_receipt%ROWTYPE; j game.shooter_verification_job%ROWTYPE;
        r game.shooter_verification_run%ROWTYPE; c jsonb; response jsonb; work jsonb; t timestamptz;
      BEGIN
        -- Separate from immutable receipt commit. Identity/reference arguments
        -- contain no checkpoint; authorize again before reading private state.
        SELECT * INTO p FROM game.shooter_verification_principal WHERE account_id=a AND worker_id=w AND key_id=k FOR UPDATE;
        IF NOT FOUND THEN RETURN jsonb_build_object('work',NULL,'workState','authorization_denied','workReason','unauthorized'); END IF;
        SELECT * INTO cfg FROM game.shooter_verification_gateway WHERE singleton FOR UPDATE;
        t:=clock_timestamp();
        IF cfg.singleton IS NULL OR NOT cfg.enabled THEN RETURN jsonb_build_object('work',NULL,'workState','pending_retryable','workReason','gateway_disabled'); END IF;
        IF p.revoked_at IS NOT NULL OR p.not_before>t OR p.expires_at<=t OR NOT 'claim'=ANY(p.scopes)
          OR NOT game.shooter_verification_hash_equal(p.token_sha256,h) THEN
          RETURN jsonb_build_object('work',NULL,'workState','authorization_denied','workReason','unauthorized'); END IF;
        SELECT * INTO saved FROM game.shooter_verification_gateway_receipt WHERE worker_id=w AND request_id=rid;
        IF NOT FOUND OR saved.operation<>'claim' OR saved.request_sha256<>digest OR saved.acknowledgment->>'state'<>'leased' THEN
          RETURN jsonb_build_object('work',NULL,'workState','stale','workReason','stale_claim'); END IF;
        c:=saved.acknowledgment->'claim';
        PERFORM 1 FROM game.shooter_verification_scheduler WHERE singleton FOR UPDATE;
        SELECT * INTO j FROM game.shooter_verification_job WHERE job_id=(c->>'jobId')::uuid;
        PERFORM 1 FROM game.shooter_verification_scheduler_account WHERE user_id=(SELECT user_id FROM game.shooter_verification_run WHERE run_id=j.run_id) FOR UPDATE;
        SELECT * INTO r FROM game.shooter_verification_run WHERE run_id=j.run_id FOR UPDATE;
        SELECT * INTO j FROM game.shooter_verification_job WHERE job_id=(c->>'jobId')::uuid FOR UPDATE;
        IF p.expires_at<=clock_timestamp() OR p.not_before>clock_timestamp() THEN RAISE EXCEPTION 'gateway_auth_expired'; END IF;
        IF NOT game.shooter_verification_fence_live(j.job_id,w,(c->>'fence')::bigint,(c->>'expectedRevision')::bigint)
          OR c->>'runId' IS DISTINCT FROM j.run_id OR c->>'accountId' IS DISTINCT FROM r.user_id::text OR c->>'sessionId' IS DISTINCT FROM r.session_id::text
          OR c->>'inputSha256' IS DISTINCT FROM j.input_sha256 OR (c->>'initialRevision')::bigint IS DISTINCT FROM j.initial_revision
          OR (c->>'tick0')::int IS DISTINCT FROM j.tick0 OR (c->>'tickEnd')::int IS DISTINCT FROM j.tick_end
          OR (c->>'continuationTick')::int IS DISTINCT FROM j.continuation_tick THEN
          RETURN jsonb_build_object('work',NULL,'workState','stale','workReason','stale_claim'); END IF;
        BEGIN
          work:=game.shooter_verification_private_work(c,w);
          IF octet_length(work::text)>20971520 THEN RAISE EXCEPTION 'private_work_unavailable'; END IF;
          response:=jsonb_build_object('work',work,'workState','ready','workReason',NULL);
        EXCEPTION WHEN raise_exception THEN
          IF SQLERRM<>'private_work_unavailable' THEN RAISE; END IF;
          -- Keep the already-committed reference immutable; release its exact
          -- failed attempt through bounded backoff without retaining CP copies.
          PERFORM game.shooter_verification_retry(j.job_id,w,(c->>'fence')::bigint,(c->>'expectedRevision')::bigint,'database_issue');
          response:=jsonb_build_object('work',NULL,'workState','pending_retryable','workReason','private_work_unavailable');
        END;
        IF p.expires_at<=clock_timestamp() OR p.not_before>clock_timestamp() THEN RAISE EXCEPTION 'gateway_auth_expired'; END IF;
        IF response->>'workState'='ready' AND NOT game.shooter_verification_fence_live(j.job_id,w,(c->>'fence')::bigint,(c->>'expectedRevision')::bigint) THEN
          RETURN jsonb_build_object('work',NULL,'workState','stale','workReason','stale_claim'); END IF;
        RETURN response;
      EXCEPTION WHEN raise_exception THEN
        IF SQLERRM='gateway_auth_expired' THEN RETURN jsonb_build_object('work',NULL,'workState','authorization_denied','workReason','unauthorized'); END IF;
        RETURN jsonb_build_object('work',NULL,'workState','pending_retryable','workReason','gateway_unavailable');
      WHEN OTHERS THEN RETURN jsonb_build_object('work',NULL,'workState','pending_retryable','workReason','gateway_unavailable');
      END; $fn$`,
  ],
});

HubSchema.register({
  id: "0054_shooter_verification_commit",
  statements: [
    `ALTER TABLE game.shooter_verification_run ADD COLUMN IF NOT EXISTS terminal_revision bigint CHECK (terminal_revision>=0)`,
    `ALTER TABLE game.shooter_verification_run ADD COLUMN IF NOT EXISTS terminal_accepted_sequence integer CHECK (terminal_accepted_sequence BETWEEN 0 AND 4095)`,
    `ALTER TABLE game.shooter_verification_run ADD COLUMN IF NOT EXISTS terminal_accepted_tick integer CHECK (terminal_accepted_tick BETWEEN 1 AND 162000)`,
    `ALTER TABLE game.shooter_verification_run ADD COLUMN IF NOT EXISTS checkpoint_bytes integer NOT NULL DEFAULT 0 CHECK (checkpoint_bytes BETWEEN 0 AND 16777216)`,
    `ALTER TABLE game.shooter_verification_attempt_result ADD COLUMN IF NOT EXISTS result_sha256 text CHECK (result_sha256 ~ '^[0-9a-f]{64}$')`,
    `ALTER TABLE game.shooter_verification_attempt_result ADD COLUMN IF NOT EXISTS acknowledgment jsonb CHECK (jsonb_typeof(acknowledgment)='object' AND octet_length(acknowledgment::text)<=65536)`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_retry(p_job uuid,p_owner text,p_fence bigint,p_revision bigint,p_reason text,p_result_sha text)
    RETURNS jsonb LANGUAGE plpgsql AS $fn$
    DECLARE cfg game.shooter_verification_scheduler%ROWTYPE; j game.shooter_verification_job%ROWTYPE;
      t timestamptz; delay_seconds integer; ack jsonb; exhausted boolean;
    BEGIN
      SELECT * INTO cfg FROM game.shooter_verification_scheduler WHERE singleton FOR UPDATE;
      PERFORM 1 FROM game.shooter_verification_scheduler_account WHERE user_id=(SELECT r.user_id FROM game.shooter_verification_job x JOIN game.shooter_verification_run r USING(run_id) WHERE x.job_id=p_job) FOR UPDATE;
      PERFORM 1 FROM game.shooter_verification_run WHERE run_id=(SELECT run_id FROM game.shooter_verification_job WHERE job_id=p_job) FOR UPDATE;
      SELECT * INTO j FROM game.shooter_verification_job WHERE job_id=p_job FOR UPDATE;
      IF NOT game.shooter_verification_fence_live(p_job,p_owner,p_fence,p_revision) THEN RETURN jsonb_build_object('state','stale','reason','stale_lease'); END IF;
      IF p_reason NOT IN ('execution_timeout','worker_crash','artifact_unavailable','checkpoint_export_failure','database_issue')
        OR p_result_sha IS NULL OR p_result_sha!~'^[0-9a-f]{64}$' THEN RETURN jsonb_build_object('state','refused','reason','bad_retry_reason'); END IF;
      t:=clock_timestamp(); exhausted:=j.attempts>=j.max_attempts;
      delay_seconds:=LEAST(cfg.retry_max_seconds,cfg.retry_base_seconds*power(2,LEAST(j.attempts-1,16)))::integer;
      ack:=jsonb_build_object('state','pending_retryable','reason',CASE WHEN exhausted THEN 'attempts_exhausted' ELSE p_reason END,
        'quarantined',exhausted,'nextAttemptAt',t+make_interval(secs=>delay_seconds));
      INSERT INTO game.shooter_verification_attempt_result(job_id,fencing_token,state,reason,result_sha256,acknowledgment)
        VALUES(p_job,p_fence,'retryable',p_reason,p_result_sha,ack);
      UPDATE game.shooter_verification_job SET state=CASE WHEN exhausted THEN 'quarantined' ELSE 'retry_wait' END,
        lease_owner=NULL,lease_until=NULL,attempt_deadline=NULL,last_error=p_reason,next_attempt_at=t+make_interval(secs=>delay_seconds),updated_at=t WHERE job_id=p_job;
      IF exhausted THEN
        UPDATE game.shooter_verification_run SET lifecycle=CASE WHEN lifecycle IN ('open','sealed','quarantined') THEN 'quarantined' ELSE lifecycle END,
          operational_reason='attempts_exhausted',updated_at=t WHERE run_id=j.run_id;
      END IF;
      RETURN ack;
    END; $fn$`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_commit_worker_result(a uuid,w text,k text,rid text,digest text,body jsonb)
    RETURNS jsonb LANGUAGE plpgsql AS $fn$
    DECLARE cfg game.shooter_verification_scheduler%ROWTYPE; job game.shooter_verification_job%ROWTYPE;
      run game.shooter_verification_run%ROWTYPE; batch game.shooter_verification_batch%ROWTYPE;
      prior game.shooter_verification_attempt_result%ROWTYPE; account game.shooter_verification_scheduler_account%ROWTYPE;
      c jsonb; cp jsonb; accounting jsonb; pub jsonb; terminal jsonb; issuance jsonb; manifest jsonb; expected_pending jsonb;
      t timestamptz; vf integer; sf integer; vb integer; va integer; aa integer; ab integer; af integer; cpbytes integer;
      cp_sha text; result_sha text; ack jsonb; delay_seconds integer; partial boolean; verdict text; reason text;
    BEGIN
      -- Invoked only by PR10's principal-locked, current-key authenticated outer
      -- transaction. That wrapper rechecks actual expiry after downstream waits,
      -- rolling back this entire hook before writing its immutable request ack.
      c:=body->'result'->'binding'; cp:=body->'result'->'privateCheckpoint'; pub:=body->'result'->'publicResult';
      SELECT * INTO cfg FROM game.shooter_verification_scheduler WHERE singleton FOR UPDATE;
      SELECT * INTO job FROM game.shooter_verification_job WHERE job_id=(c->>'jobId')::uuid;
      IF NOT FOUND THEN RETURN jsonb_build_object('state','authorization_denied','reason','stale_or_unbound_result'); END IF;
      SELECT * INTO account FROM game.shooter_verification_scheduler_account WHERE user_id=(SELECT user_id FROM game.shooter_verification_run WHERE run_id=job.run_id) FOR UPDATE;
      SELECT * INTO run FROM game.shooter_verification_run WHERE run_id=job.run_id FOR UPDATE;
      SELECT * INTO job FROM game.shooter_verification_job WHERE job_id=(c->>'jobId')::uuid FOR UPDATE;
      result_sha:=encode(sha256(convert_to(body::text,'UTF8')),'hex');
      SELECT * INTO prior FROM game.shooter_verification_attempt_result WHERE job_id=job.job_id AND fencing_token=(c->>'fence')::bigint;
      IF FOUND AND prior.result_sha256=result_sha AND prior.acknowledgment IS NOT NULL
        AND EXISTS (SELECT 1 FROM game.shooter_verification_attempt WHERE job_id=job.job_id AND fencing_token=(c->>'fence')::bigint AND lease_owner=w) THEN
        RETURN prior.acknowledgment;
      END IF;
      IF c->>'runId' IS DISTINCT FROM job.run_id OR c->>'accountId' IS DISTINCT FROM run.user_id::text
        OR c->>'sessionId' IS DISTINCT FROM run.session_id::text OR c->>'inputSha256' IS DISTINCT FROM job.input_sha256
        OR (c->>'initialRevision')::bigint IS DISTINCT FROM job.initial_revision OR (c->>'tick0')::int IS DISTINCT FROM job.tick0
        OR (c->>'tickEnd')::int IS DISTINCT FROM job.tick_end OR (c->>'continuationTick')::int IS DISTINCT FROM job.continuation_tick
        OR NOT game.shooter_verification_fence_live(job.job_id,w,(c->>'fence')::bigint,(c->>'expectedRevision')::bigint) THEN
        RETURN jsonb_build_object('state','authorization_denied','reason','stale_or_unbound_result');
      END IF;
      SELECT * INTO batch FROM game.shooter_verification_batch WHERE run_id=run.run_id AND sequence=job.sequence_from;
      SELECT issuance_json::jsonb INTO issuance FROM game.shooter_run WHERE run_id=run.run_id AND user_id=run.user_id AND session_id=run.session_id;
      manifest:=jsonb_build_object('artifact','shooter-sim','sourceCommit',run.source_commit,'sha256',run.artifact_sha256,
        'protocol',run.simulator_protocol,'contentFingerprint',run.content_fingerprint,'uploadProtocol',run.upload_protocol,
        'replayApiVersion',2,'checkpointSchema',run.checkpoint_schema,'economyPolicy',run.economy_policy);
      IF body->'manifest' IS DISTINCT FROM manifest OR job.sequence_from<>job.sequence_to
        OR batch.request_sha256 IS DISTINCT FROM job.input_sha256 OR job.tick0<batch.tick0 OR job.tick_end>batch.tick0+batch.frame_count
        OR issuance->>'runId' IS DISTINCT FROM run.run_id OR issuance->>'accountId' IS DISTINCT FROM run.user_id::text
        OR issuance->>'sessionId' IS DISTINCT FROM run.session_id::text THEN
        RETURN jsonb_build_object('state','authorization_denied','reason','stale_or_unbound_result');
      END IF;
      t:=clock_timestamp(); verdict:=pub->>'status'; reason:=pub->>'reason';
      IF verdict='invalid' AND run.terminal_tick IS NOT NULL THEN
        RETURN game.shooter_verification_retry(job.job_id,w,job.fencing_token,job.expected_revision,'worker_crash',result_sha);
      END IF;
      IF verdict='invalid' AND reason NOT IN ('teleport','god_mode','debug','injected_inventory') THEN
        RETURN game.shooter_verification_retry(job.job_id,w,job.fencing_token,job.expected_revision,'worker_crash',result_sha);
      END IF;
      IF verdict='invalid' THEN
        -- A deterministic invalid worker verdict is distinct from infrastructure
        -- failure and can close only this live predecessor/fence. No payout.
        IF cp IS DISTINCT FROM 'null'::jsonb OR reason IS NULL OR reason!~'^[a-z0-9_]{1,80}$' THEN
          RETURN jsonb_build_object('state','pending_retryable','reason','bad_worker_result'); END IF;
        ack:=jsonb_build_object('state','invalid_gameplay','reason',reason,'runId',run.run_id,'revision',run.revision+1,'ticketsMinted',0);
        INSERT INTO game.shooter_verification_attempt_result(job_id,fencing_token,state,reason,result_revision,resolved_tick,result_sha256,acknowledgment)
          VALUES(job.job_id,job.fencing_token,'invalid',reason,run.revision+1,run.verified_tick,result_sha,ack);
        UPDATE game.shooter_verification_job SET state='cancelled',lease_owner=NULL,lease_until=NULL,attempt_deadline=NULL,last_error=reason,updated_at=t WHERE job_id=job.job_id;
        UPDATE game.shooter_verification_run SET lifecycle='invalid',revision=revision+1,operational_reason=NULL,updated_at=t WHERE run_id=run.run_id;
        RETURN ack;
      END IF;
      IF cp IS NULL OR cp='null'::jsonb THEN
        RETURN game.shooter_verification_retry(job.job_id,w,job.fencing_token,job.expected_revision,
          CASE WHEN reason IN ('execution_timeout','worker_crash','artifact_unavailable','checkpoint_export_failure','database_issue') THEN reason ELSE 'worker_crash' END,result_sha);
      END IF;
      accounting:=cp->'accounting'; terminal:=cp->'firstTerminal';
      -- SQL independently checks critical server binding and cumulative history.
      -- Full bounded JSON/schema/corruption validation occurs in trusted runtime
      -- before this hook; source/private hashes are corruption checks, not auth.
      IF cp->>'v'<>'2' OR cp->'issuance' IS DISTINCT FROM issuance
        OR cp->'snapshot'->>'v'<>'1'
        OR cp->'snapshot'->'manifest' IS DISTINCT FROM manifest-ARRAY['uploadProtocol','replayApiVersion','checkpointSchema','economyPolicy']
        OR cp->'snapshot'->'binding' IS DISTINCT FROM jsonb_build_object('runId',run.run_id,'accountId',run.user_id,'sessionId',run.session_id,'day',issuance->>'day')
        OR pub->>'version'<>'2' OR pub->>'ticketsMinted'<>'0' THEN
        RETURN jsonb_build_object('state','pending_retryable','reason','bad_worker_checkpoint'); END IF;
      vf:=(accounting->>'verifiedFrames')::int; sf:=(accounting->>'simFrames')::int;
      vb:=(accounting->>'verifiedBatches')::int; va:=(accounting->>'verifiedActions')::int;
      af:=(accounting->>'acceptedFrames')::int; ab:=(accounting->>'batches')::int; aa:=(accounting->>'actions')::int;
      IF vf=run.verified_tick THEN
        RETURN game.shooter_verification_retry(job.job_id,w,job.fencing_token,job.expected_revision,
          CASE WHEN reason IN ('execution_timeout','checkpoint_export_failure') THEN reason ELSE 'worker_crash' END,result_sha);
      END IF;
      IF vf IS NULL OR sf IS NULL OR vb IS NULL OR va IS NULL OR af IS NULL OR ab IS NULL OR aa IS NULL
        OR vf<=run.verified_tick OR vf>job.tick_end OR vf>run.accepted_tick OR sf<run.simulation_tick OR sf>vf
        OR af<>batch.tick0+batch.frame_count OR af>run.accepted_tick OR ab<>batch.sequence+1
        OR vb<>(CASE WHEN vf=batch.tick0+batch.frame_count THEN batch.sequence+1 ELSE batch.sequence END)
        OR (accounting->>'framesTextBytes')::bigint<>af::bigint*16 OR (accounting->>'verifiedFramesTextBytes')::bigint<>vf::bigint*16
        OR aa<>(CASE WHEN run.checkpoint_json IS NULL THEN batch.action_count
          WHEN (run.checkpoint_json->'accounting'->>'batches')::int=batch.sequence+1 THEN (run.checkpoint_json->'accounting'->>'actions')::int
          ELSE (run.checkpoint_json->'accounting'->>'actions')::int+batch.action_count END)
        OR va<>run.verified_actions+(SELECT count(*) FROM jsonb_array_elements(batch.actions) x WHERE batch.tick0+(x->>0)::int>=run.verified_tick AND batch.tick0+(x->>0)::int<vf)
        OR (cp->'snapshot'->'counters'->>'frames')::int<>vf OR (cp->'snapshot'->'counters'->>'segments')::int<>vb
        OR (cp->'snapshot'->'state'->>'tick')::int<>sf
        OR (pub->>'verifiedInputTick')::int<>vf OR (pub->>'simulationTick')::int<>sf
        OR (pub->>'acceptedInputTick')::int<>af OR (pub->>'acceptedBatches')::int<>ab
        OR (pub->>'verifiedBatches')::int<>vb OR (pub->>'actions')::int<>aa OR (pub->>'verifiedActions')::int<>va THEN
        RETURN jsonb_build_object('state','pending_retryable','reason','bad_worker_checkpoint'); END IF;
      IF vf=batch.tick0+batch.frame_count THEN
        IF cp->'pending' IS DISTINCT FROM 'null'::jsonb THEN RETURN jsonb_build_object('state','pending_retryable','reason','bad_worker_checkpoint'); END IF;
      ELSE
        expected_pending:=jsonb_build_object('batch',jsonb_build_object('protocol',2,'runId',batch.run_id,'sequence',batch.sequence,'tick0',batch.tick0,'n',batch.frame_count,'frames',batch.frames,'actions',batch.actions),
          'cursor',vf-batch.tick0,'sha256',batch.request_sha256);
        IF cp->'pending' IS DISTINCT FROM expected_pending THEN RETURN jsonb_build_object('state','pending_retryable','reason','bad_worker_checkpoint'); END IF;
      END IF;
      IF run.terminal_tick IS NOT NULL THEN
        IF terminal IS DISTINCT FROM run.terminal_result OR sf<>run.terminal_tick OR batch.sequence>run.terminal_accepted_sequence
          OR cp->'snapshot'->'state' IS DISTINCT FROM run.checkpoint_json->'snapshot'->'state'
          OR cp->'snapshot'->'campaignCheckpoints' IS DISTINCT FROM run.checkpoint_json->'snapshot'->'campaignCheckpoints'
          OR cp->'snapshot'->'parts' IS DISTINCT FROM run.checkpoint_json->'snapshot'->'parts' THEN
          RETURN jsonb_build_object('state','pending_retryable','reason','terminal_regression'); END IF;
      ELSIF terminal='null'::jsonb THEN
        IF sf<>vf OR pub->'terminal' IS DISTINCT FROM 'null'::jsonb THEN RETURN jsonb_build_object('state','pending_retryable','reason','bad_worker_checkpoint'); END IF;
      ELSE
        IF terminal IS NULL OR terminal->>'outcome' NOT IN ('clear','assisted','fail')
          OR (terminal->>'simTick')::int<>sf OR (terminal->>'inputFrame')::int<>sf OR sf<=run.simulation_tick
          OR pub->'terminal' IS DISTINCT FROM terminal-'parts' THEN RETURN jsonb_build_object('state','pending_retryable','reason','bad_worker_checkpoint'); END IF;
      END IF;
      cpbytes:=octet_length(cp::text);
      IF NOT run.checkpoint_slot_reserved OR cpbytes>16777216 THEN
        RETURN game.shooter_verification_retry(job.job_id,w,job.fencing_token,job.expected_revision,'checkpoint_export_failure',result_sha); END IF;
      cp_sha:=encode(sha256(convert_to(cp::text,'UTF8')),'hex');
      partial:=vf<job.tick_end;
      ack:=jsonb_build_object('state',CASE WHEN terminal<>'null'::jsonb THEN 'terminal_verified' ELSE 'verified' END,
        'runId',run.run_id,'revision',run.revision+1,'verifiedTick',vf,'simulationTick',sf,'verifiedSequence',vb-1,
        'jobComplete',NOT partial,'terminalRevision',CASE WHEN terminal<>'null'::jsonb THEN COALESCE(run.terminal_revision,run.revision+1) ELSE NULL END,'ticketsMinted',0);
      INSERT INTO game.shooter_verification_attempt_result(job_id,fencing_token,state,reason,result_revision,resolved_tick,checkpoint_sha256,result_sha256,acknowledgment)
        VALUES(job.job_id,job.fencing_token,CASE WHEN partial THEN 'partial' ELSE 'completed' END,
          CASE WHEN partial THEN 'partial_progress' ELSE 'range_verified' END,run.revision+1,vf,cp_sha,result_sha,ack);
      UPDATE game.shooter_verification_run SET revision=revision+1,verified_tick=vf,simulation_tick=sf,verified_sequence=vb-1,
        verified_batches=vb,verified_bytes=vf::bigint*16,verified_actions=va,checkpoint_json=cp,checkpoint_sha256=cp_sha,checkpoint_bytes=cpbytes,
        payment_state=CASE WHEN run.terminal_tick IS NULL AND terminal<>'null'::jsonb THEN CASE WHEN terminal->>'outcome'='clear' AND terminal->>'eligible'='true' THEN 'pending' ELSE 'ineligible' END ELSE payment_state END,
        payment_reason=CASE WHEN run.terminal_tick IS NULL AND terminal<>'null'::jsonb THEN CASE WHEN terminal->>'outcome'='clear' AND terminal->>'eligible'='true' THEN NULL ELSE 'ineligible' END ELSE payment_reason END,
        terminal_revision=CASE WHEN terminal<>'null'::jsonb THEN COALESCE(terminal_revision,revision+1) ELSE terminal_revision END,
        terminal_tick=CASE WHEN terminal<>'null'::jsonb THEN sf ELSE terminal_tick END,
        terminal_outcome=CASE WHEN terminal<>'null'::jsonb THEN terminal->>'outcome' ELSE terminal_outcome END,
        terminal_result=CASE WHEN terminal<>'null'::jsonb THEN terminal ELSE terminal_result END,
        terminal_accepted_sequence=CASE WHEN terminal<>'null'::jsonb THEN COALESCE(terminal_accepted_sequence,accepted_sequence) ELSE terminal_accepted_sequence END,
        terminal_accepted_tick=CASE WHEN terminal<>'null'::jsonb THEN COALESCE(terminal_accepted_tick,accepted_tick) ELSE terminal_accepted_tick END,
        lifecycle=CASE WHEN terminal<>'null'::jsonb THEN 'terminal' ELSE lifecycle END,operational_reason=NULL,updated_at=t
        WHERE run_id=run.run_id;
      IF partial THEN
        delay_seconds:=LEAST(cfg.retry_max_seconds,cfg.retry_base_seconds*power(2,LEAST(job.attempts-1,16)))::integer;
        UPDATE game.shooter_verification_job SET state=CASE WHEN attempts>=max_attempts THEN 'quarantined' ELSE 'retry_wait' END,
          expected_revision=run.revision+1,continuation_tick=vf,lease_owner=NULL,lease_until=NULL,attempt_deadline=NULL,
          next_attempt_at=t+make_interval(secs=>delay_seconds),last_error='partial_progress',updated_at=t WHERE job_id=job.job_id;
        IF job.attempts>=job.max_attempts THEN
          UPDATE game.shooter_verification_run SET lifecycle=CASE WHEN lifecycle IN ('open','sealed','quarantined') THEN 'quarantined' ELSE lifecycle END,
            operational_reason='attempts_exhausted' WHERE run_id=run.run_id;
        END IF;
      ELSE
        UPDATE game.shooter_verification_job SET state='completed',expected_revision=run.revision+1,continuation_tick=vf,
          verified_ack=ack,lease_owner=NULL,lease_until=NULL,attempt_deadline=NULL,last_error=NULL,updated_at=t WHERE job_id=job.job_id;
      END IF;
      RETURN ack;
    END; $fn$`,
  ],
});

HubSchema.register({
  id: "0055_shooter_verification_settlement",
  statements: [
    `CREATE TABLE IF NOT EXISTS game.shooter_verification_payment_config (
      singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
      payments_enabled boolean NOT NULL DEFAULT false
    )`,
    `INSERT INTO game.shooter_verification_payment_config(singleton) VALUES(true) ON CONFLICT DO NOTHING`,
    `ALTER TABLE game.shooter_verification_run ADD COLUMN IF NOT EXISTS payment_ack jsonb
      CHECK(payment_ack IS NULL OR (jsonb_typeof(payment_ack)='object' AND octet_length(payment_ack::text)<=65536))`,
    `ALTER TABLE game.shooter_verification_run ADD COLUMN IF NOT EXISTS payment_first_denial jsonb
      CHECK(payment_first_denial IS NULL OR (jsonb_typeof(payment_first_denial)='object' AND octet_length(payment_first_denial::text)<=2048))`,
    `ALTER TABLE game.shooter_verification_run ADD COLUMN IF NOT EXISTS payment_attempted_at timestamptz`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_payment_now()
      RETURNS timestamptz LANGUAGE sql VOLATILE AS $clock$SELECT clock_timestamp()$clock$`,
    `CREATE OR REPLACE FUNCTION game.settle_shooter_verified_result(a uuid,w text,k text,h text,rid text)
    RETURNS jsonb LANGUAGE plpgsql AS $fn$
    <<settlement>>
    DECLARE
      principal game.shooter_verification_principal%ROWTYPE;
      gateway game.shooter_verification_gateway%ROWTYPE;
      proof game.shooter_verification_gateway_receipt%ROWTYPE;
      cfg game.shooter_verification_payment_config%ROWTYPE;
      run game.shooter_verification_run%ROWTYPE;
      legacy game.shooter_run%ROWTYPE;
      game_session_row game.game_session%ROWTYPE;
      target text; owner uuid; original_session uuid; expected bigint;
      t timestamptz; v_day date; final_day date; tries integer; clock_ready boolean:=false;
      v_response jsonb; existing_hash bytea; existing_rpc text;
      session_earned bigint; boss_used bigint; day_used bigint;
      v_balance bigint; clear_ms bigint; evidence text; idem text; why text;
    BEGIN
      -- Authorization is current, scoped and transactionally locked. A prior
      -- checkpoint receipt is authority for its own target, never an amount.
      SELECT * INTO principal FROM game.shooter_verification_principal
        WHERE account_id=a AND worker_id=w AND key_id=k FOR UPDATE;
      IF NOT FOUND THEN RETURN jsonb_build_object('state','pending_retryable','reason','worker_authorization'); END IF;
      -- This transaction never changes gateway counters. Do not hold its global
      -- scheduling lock across a single account's financial row waits.
      SELECT * INTO gateway FROM game.shooter_verification_gateway WHERE singleton;
      t:=game.shooter_verification_payment_now();
      IF principal.revoked_at IS NOT NULL OR principal.not_before>t OR principal.expires_at<=t
        OR NOT 'result'=ANY(principal.scopes) OR NOT game.shooter_verification_hash_equal(principal.token_sha256,h) THEN
        RETURN jsonb_build_object('state','pending_retryable','reason','worker_authorization'); END IF;
      SELECT * INTO proof FROM game.shooter_verification_gateway_receipt
        WHERE worker_id=w AND request_id=rid AND account_id=a AND operation='result';
      IF NOT FOUND OR proof.acknowledgment->>'state' IS DISTINCT FROM 'terminal_verified'
        OR proof.acknowledgment->>'runId' IS NULL
        OR COALESCE(proof.acknowledgment->>'terminalRevision','')!~'^[1-9][0-9]{0,15}$' THEN
        RETURN jsonb_build_object('state','pending_retryable','reason','uncommitted_terminal'); END IF;
      target:=proof.acknowledgment->>'runId'; expected:=(proof.acknowledgment->>'terminalRevision')::bigint;
      SELECT user_id,session_id INTO owner,original_session FROM game.shooter_verification_run WHERE run_id=target;
      IF NOT FOUND THEN RETURN jsonb_build_object('state','pending_retryable','reason','unknown_run'); END IF;
      SELECT * INTO cfg FROM game.shooter_verification_payment_config WHERE singleton FOR SHARE;
      PERFORM pg_advisory_xact_lock(hashtextextended('economy:' || owner::text,0));
      SELECT * INTO game_session_row FROM game.game_session WHERE session_id=original_session FOR UPDATE;
      SELECT * INTO legacy FROM game.shooter_run WHERE run_id=target FOR UPDATE;
      SELECT * INTO run FROM game.shooter_verification_run WHERE run_id=target FOR UPDATE;
      t:=game.shooter_verification_payment_now();
      IF principal.expires_at<=t OR principal.not_before>t THEN RETURN jsonb_build_object('state','pending_retryable','reason','worker_authorization'); END IF;
      IF run.user_id IS DISTINCT FROM owner OR run.session_id IS DISTINCT FROM original_session
        OR legacy.user_id IS DISTINCT FROM owner OR legacy.session_id IS DISTINCT FROM original_session
        OR run.terminal_revision IS DISTINCT FROM expected THEN
        RETURN jsonb_build_object('state','pending_retryable','reason','terminal_binding'); END IF;
      SELECT sr.response INTO v_response FROM game.shooter_receipt sr WHERE run_id=target AND user_id=owner;
      IF FOUND THEN RETURN v_response; END IF;
      IF run.payment_state IN ('authorization_denied','ineligible') AND run.payment_ack IS NOT NULL THEN RETURN run.payment_ack; END IF;
      IF run.lifecycle<>'terminal' OR run.terminal_tick IS NULL OR run.terminal_result IS NULL
        OR run.terminal_accepted_tick IS NULL OR run.verified_tick<>run.terminal_accepted_tick THEN
        RETURN jsonb_build_object('state','pending_retryable','reason','verification_pending'); END IF;
      IF run.checkpoint_sha256 IS DISTINCT FROM encode(sha256(convert_to(run.checkpoint_json::text,'UTF8')),'hex')
        OR NOT EXISTS(SELECT 1 FROM game.shooter_verification_attempt_result done
        JOIN game.shooter_verification_job job ON job.job_id=done.job_id
        WHERE job.run_id=target AND job.state='completed' AND done.state='completed'
          AND done.fencing_token=job.fencing_token AND done.result_revision=run.revision
          AND done.resolved_tick=run.verified_tick AND done.checkpoint_sha256=run.checkpoint_sha256
          AND done.acknowledgment=job.verified_ack AND done.acknowledgment->>'runId'=target
          AND done.acknowledgment->>'terminalRevision'=expected::text
          AND done.acknowledgment->>'verifiedTick'=run.verified_tick::text) THEN
        RETURN jsonb_build_object('state','pending_retryable','reason','verification_receipt_unavailable'); END IF;
      IF run.checkpoint_json->'issuance' IS DISTINCT FROM legacy.issuance_json::jsonb
        OR run.checkpoint_json->'issuance'->>'runId' IS DISTINCT FROM target
        OR run.checkpoint_json->'issuance'->>'accountId' IS DISTINCT FROM owner::text
        OR run.checkpoint_json->'issuance'->>'sessionId' IS DISTINCT FROM original_session::text
        OR run.checkpoint_json->'issuance'->>'canonicalBoss' IS DISTINCT FROM legacy.canonical_boss
        OR run.checkpoint_json->'issuance'->>'day' IS DISTINCT FROM to_char(legacy.day,'YYYY-MM-DD')
        OR run.checkpoint_json->'issuance'->'seed' IS DISTINCT FROM to_jsonb(legacy.seed) THEN
        RETURN jsonb_build_object('state','pending_retryable','reason','terminal_binding'); END IF;
      IF run.simulator_protocol<>1 OR run.upload_protocol<>2 OR run.checkpoint_schema<>2 OR run.economy_policy<>1
        OR run.content_fingerprint<>'cea1f88b'
        OR run.checkpoint_json->'snapshot'->'manifest'->>'sha256' IS DISTINCT FROM run.artifact_sha256
        OR run.checkpoint_json->'snapshot'->'manifest'->>'sourceCommit' IS DISTINCT FROM run.source_commit
        OR run.checkpoint_json->'firstTerminal' IS DISTINCT FROM run.terminal_result
        OR COALESCE(run.terminal_result->>'stateHash','') !~ '^[0-9a-f]{8}$'
        OR (run.terminal_result->>'simTick')::bigint IS DISTINCT FROM run.terminal_tick THEN
        RETURN jsonb_build_object('state','pending_retryable','reason','unsupported_payment_policy'); END IF;
      IF run.terminal_outcome<>'clear' OR run.terminal_result->>'outcome' IS DISTINCT FROM 'clear'
        OR run.terminal_result->>'reason' IS DISTINCT FROM 'boss_clear' OR run.terminal_result->>'eligible' IS DISTINCT FROM 'true'
        OR run.terminal_result->>'ranked' IS DISTINCT FROM 'true' OR run.terminal_result->>'canonicalCount' IS DISTINCT FROM '1' THEN
        v_response:=jsonb_build_object('state','ineligible','reason','ineligible','paid',false,'tickets',0,'ticketsMinted',0);
        UPDATE game.shooter_verification_run SET payment_state='ineligible',payment_reason='ineligible',payment_ack=v_response,
          payment_first_denial=COALESCE(payment_first_denial,jsonb_build_object('reason','ineligible','at',game.shooter_verification_payment_now())),
          payment_attempted_at=game.shooter_verification_payment_now(),updated_at=game.shooter_verification_payment_now() WHERE run_id=target;
        UPDATE game.shooter_run SET status='closed' WHERE run_id=target AND status='open';
        RETURN v_response;
      END IF;
      IF gateway.singleton IS NULL OR NOT gateway.enabled OR cfg.singleton IS NULL OR NOT cfg.payments_enabled THEN
        RETURN jsonb_build_object('state','pending_retryable','reason','payments_disabled'); END IF;
      evidence:=encode(sha256(convert_to(jsonb_build_object('domain','shooter-verified-clear-v2','runId',target,
        'terminalRevision',run.terminal_revision,'artifact',run.artifact_sha256,'terminal',run.terminal_result,
        'acceptedTick',run.terminal_accepted_tick,'inputs',(SELECT string_agg(request_sha256,':' ORDER BY sequence)
          FROM game.shooter_verification_batch WHERE run_id=target AND sequence<=run.terminal_accepted_sequence))::text,'UTF8')),'hex');
      clear_ms:=round(run.terminal_tick::numeric*1000/60)::bigint; idem:='shclr:' || target;
      BEGIN
        -- Rollbackable preparation acquires all financial unique/row locks BEFORE
        -- the final clock. Wagers can hold the wallet without the economy lock.
        INSERT INTO game.tickets_balance(user_id,game_id,balance) VALUES(owner,'sproto-shooter',0) ON CONFLICT DO NOTHING;
        SELECT b.balance INTO v_balance FROM game.tickets_balance b WHERE user_id=owner AND game_id='sproto-shooter' FOR UPDATE;
        INSERT INTO game.earn_window(user_id,bucket,day,amount) VALUES(owner,'boss:sproto-shooter:' || legacy.canonical_boss,legacy.day,0) ON CONFLICT DO NOTHING;
        SELECT e.amount INTO boss_used FROM game.earn_window e WHERE user_id=owner AND bucket='boss:sproto-shooter:' || legacy.canonical_boss AND e.day=legacy.day FOR UPDATE;
        INSERT INTO game.ranked_score(user_id,board_id,variant,value,meta,session_id)
          VALUES(owner,'shooter_story_clear_ms_v1',legacy.canonical_boss,9223372036854775807,'{}',original_session) ON CONFLICT DO NOTHING;
        PERFORM 1 FROM game.ranked_score WHERE user_id=owner AND board_id='shooter_story_clear_ms_v1' AND variant=legacy.canonical_boss FOR UPDATE;
        INSERT INTO game.idempotency(user_id,key,rpc,req_hash,response)
          VALUES(owner,idem,'tickets.earn',decode(evidence,'hex'),'{}') ON CONFLICT DO NOTHING;
        SELECT req_hash,rpc INTO existing_hash,existing_rpc FROM game.idempotency WHERE user_id=owner AND key=idem FOR UPDATE;
        IF existing_hash IS DISTINCT FROM decode(evidence,'hex') OR existing_rpc IS DISTINCT FROM 'tickets.earn' THEN
          RAISE EXCEPTION USING ERRCODE='P5DEN',MESSAGE='history_conflict'; END IF;
        v_day:=(game.shooter_verification_payment_now() AT TIME ZONE 'UTC')::date;
        FOR tries IN 1..3 LOOP
          INSERT INTO game.earn_window(user_id,bucket,day,amount) VALUES(owner,'tickets:sproto-shooter',v_day,0) ON CONFLICT DO NOTHING;
          SELECT e.amount INTO day_used FROM game.earn_window e WHERE user_id=owner AND bucket='tickets:sproto-shooter' AND e.day=v_day FOR UPDATE;
          t:=game.shooter_verification_payment_now(); final_day:=(t AT TIME ZONE 'UTC')::date;
          IF final_day=v_day THEN clock_ready:=true; EXIT; END IF;
          v_day:=final_day;
        END LOOP;
        IF NOT clock_ready THEN RAISE EXCEPTION USING ERRCODE='P5DEN',MESSAGE='clock_unstable'; END IF;
        IF principal.expires_at<=t OR principal.not_before>t THEN RAISE EXCEPTION USING ERRCODE='P5DEN',MESSAGE='worker_authorization'; END IF;
        IF NOT EXISTS(SELECT 1 FROM game.shooter_verification_gateway WHERE singleton AND enabled) THEN
          RAISE EXCEPTION USING ERRCODE='P5DEN',MESSAGE='payments_disabled'; END IF;
        -- 0056 can retain an observed original-session invalidation. JSON row
        -- projection compiles before that additive lifecycle migration exists.
        -- Its independent upload_deadline marker MUST NOT deny settlement.
        IF to_jsonb(run)->>'session_invalidated_reason' IN ('session_expired','session_closed') THEN
          RAISE EXCEPTION USING ERRCODE='P5DEN',MESSAGE=(to_jsonb(run)->>'session_invalidated_reason'); END IF;
        IF to_jsonb(run)->>'admission_closed_reason' IN ('session_expired','session_closed') THEN
          RAISE EXCEPTION USING ERRCODE='P5DEN',MESSAGE=(to_jsonb(run)->>'admission_closed_reason'); END IF;
        IF game_session_row.session_id IS NULL OR game_session_row.user_id IS DISTINCT FROM owner OR game_session_row.game_id IS DISTINCT FROM 'sproto-shooter'
          OR game_session_row.ticket_redeemed_at IS NULL OR game_session_row.state='closed' THEN
          RAISE EXCEPTION USING ERRCODE='P5DEN',MESSAGE='session_closed'; END IF;
        IF game_session_row.state='expired' OR game_session_row.lease_until<=t THEN RAISE EXCEPTION USING ERRCODE='P5DEN',MESSAGE='session_expired'; END IF;
        IF game_session_row.state<>'open' THEN RAISE EXCEPTION USING ERRCODE='P5DEN',MESSAGE='session_closed'; END IF;
        IF legacy.status<>'open' OR legacy.canonical_boss NOT IN ('sahil','obama','broccoli','glowie','tinubu') THEN
          RAISE EXCEPTION USING ERRCODE='P5DEN',MESSAGE='history_conflict'; END IF;
        IF EXISTS(SELECT 1 FROM game.shooter_receipt WHERE user_id=owner AND game_id='sproto-shooter'
          AND canonical_boss=legacy.canonical_boss AND game.shooter_receipt.day=legacy.day) OR boss_used>=1 THEN
          RAISE EXCEPTION USING ERRCODE='P5DEN',MESSAGE='already_paid'; END IF;
        IF game.session_ticket_cap()<>200 THEN RAISE EXCEPTION USING ERRCODE='P5DEN',MESSAGE='unsupported_payment_policy'; END IF;
        SELECT COALESCE(sum(delta),0) INTO session_earned FROM game.tickets_ledger
          WHERE user_id=owner AND game_id='sproto-shooter' AND ref_id=original_session AND delta>0
          AND COALESCE(kind,'')<>'refund' AND reason<>'refund';
        IF session_earned+20>200 THEN RAISE EXCEPTION USING ERRCODE='P5DEN',MESSAGE='session_ticket_cap'; END IF;
        IF day_used+20>1000 THEN RAISE EXCEPTION USING ERRCODE='P5DEN',MESSAGE='daily_ticket_cap'; END IF;
        UPDATE game.tickets_balance SET balance=game.tickets_balance.balance+20 WHERE user_id=owner AND game_id='sproto-shooter' RETURNING game.tickets_balance.balance INTO v_balance;
        INSERT INTO game.tickets_ledger(event_id,user_id,game_id,delta,balance_after,reason,ref_id,kind,created_at)
          VALUES(gen_random_uuid(),owner,'sproto-shooter',20,v_balance,'srv_shooter_boss_clear',original_session,'earn',t);
        UPDATE game.earn_window SET amount=game.earn_window.amount+20 WHERE user_id=owner AND bucket='tickets:sproto-shooter' AND game.earn_window.day=v_day;
        UPDATE game.earn_window SET amount=game.earn_window.amount+1 WHERE user_id=owner AND bucket='boss:sproto-shooter:' || legacy.canonical_boss AND game.earn_window.day=legacy.day;
        v_response:=jsonb_build_object('ok',true,'paid',true,'replay',false,'tickets',20,'balance',v_balance,
          'canonicalBoss',legacy.canonical_boss,'canonicalCount',1,'day',to_char(legacy.day,'YYYY-MM-DD'),
          'runId',target,'logDigest',evidence,'stateHash',run.terminal_result->>'stateHash','clearMs',clear_ms,
          'score',clear_ms,'boardId','shooter_story_clear_ms_v1','protocol',1,'uploadProtocol',2,'fingerprint','cea1f88b','ticketsMinted',0);
        UPDATE game.ranked_score SET value=clear_ms,
          meta=jsonb_build_object('protocol',1,'fingerprint','cea1f88b','runId',target,'stateHash',run.terminal_result->>'stateHash','version',1),
          session_id=original_session,updated_at=t
          WHERE user_id=owner AND board_id='shooter_story_clear_ms_v1' AND variant=legacy.canonical_boss AND value>clear_ms;
        INSERT INTO game.shooter_receipt(user_id,game_id,canonical_boss,day,run_id,session_id,log_digest,state_hash,clear_ms,tickets,protocol,fingerprint,response,created_at)
          VALUES(owner,'sproto-shooter',legacy.canonical_boss,legacy.day,target,original_session,evidence,run.terminal_result->>'stateHash',clear_ms,20,1,'cea1f88b',v_response,t);
        INSERT INTO game.shooter_digest(user_id,digest,run_id,created_at) VALUES(owner,evidence,target,t);
        UPDATE game.idempotency SET response=v_response,created_at=t WHERE user_id=owner AND key=idem;
        UPDATE game.shooter_run SET status='settled' WHERE run_id=target;
        UPDATE game.shooter_verification_run SET payment_state='paid',payment_reason=NULL,payment_ack=v_response,payment_attempted_at=t,updated_at=t WHERE run_id=target;
        RETURN v_response;
      EXCEPTION WHEN SQLSTATE 'P5DEN' THEN
        why:=SQLERRM;
      END;
      -- The subtransaction rolled back ALL preparation and money writes. Only
      -- bounded separate payment facts change; verification revision never does.
      IF why IN ('session_expired','session_closed') THEN
        v_response:=jsonb_build_object('state','authorization_denied','reason',why,'paid',false,'tickets',0,'ticketsMinted',0);
        UPDATE game.shooter_verification_run SET payment_state='authorization_denied',payment_reason=why,payment_ack=v_response,
          payment_first_denial=COALESCE(payment_first_denial,jsonb_build_object('reason',why,'at',t)),payment_attempted_at=t,updated_at=t WHERE run_id=target;
        UPDATE game.shooter_run SET status='closed' WHERE run_id=target AND status='open';
      ELSIF why='already_paid' THEN
        v_response:=jsonb_build_object('state','ineligible','reason','already_paid','paid',false,'tickets',0,'ticketsMinted',0);
        UPDATE game.shooter_verification_run SET payment_state='ineligible',payment_reason='already_paid',payment_ack=v_response,
          payment_first_denial=COALESCE(payment_first_denial,jsonb_build_object('reason',why,'at',t)),payment_attempted_at=t,updated_at=t WHERE run_id=target;
        UPDATE game.shooter_run SET status='closed' WHERE run_id=target AND status='open';
      ELSIF why IN ('session_ticket_cap','daily_ticket_cap') THEN
        v_response:=jsonb_build_object('state','payment_pending','reason','cap_exhausted','capReason',why,'paid',false,'tickets',0,'ticketsMinted',0);
        UPDATE game.shooter_verification_run SET payment_state='pending',payment_reason='cap_exhausted',payment_ack=v_response,
          payment_first_denial=COALESCE(payment_first_denial,jsonb_build_object('reason',why,'at',t)),payment_attempted_at=t,updated_at=t WHERE run_id=target;
      ELSE
        v_response:=jsonb_build_object('state','pending_retryable','reason',COALESCE(why,'payment_unavailable'),'paid',false,'tickets',0,'ticketsMinted',0);
      END IF;
      RETURN v_response;
    END; $fn$`,
  ],
});

HubSchema.register({
  id: "0056_shooter_verification_lifecycle",
  statements: [
    `CREATE TABLE IF NOT EXISTS game.shooter_verification_cohort (
      user_id uuid PRIMARY KEY, enrolled_at timestamptz NOT NULL DEFAULT clock_timestamp()
    )`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_cohort_guard()
      RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN
      IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'shooter_cohort_sticky'; END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended('economy:' || NEW.user_id::text,0));
      RETURN NEW; END; $fn$`,
    `CREATE TRIGGER shooter_verification_cohort_guard BEFORE INSERT OR UPDATE OR DELETE
      ON game.shooter_verification_cohort FOR EACH ROW EXECUTE FUNCTION game.shooter_verification_cohort_guard()`,
    `ALTER TABLE game.shooter_verification_run ADD COLUMN issue_ack jsonb CHECK(issue_ack IS NULL OR (jsonb_typeof(issue_ack)='object' AND octet_length(issue_ack::text)<=65536))`,
    `ALTER TABLE game.shooter_verification_run ADD COLUMN seal_ack jsonb CHECK(seal_ack IS NULL OR (jsonb_typeof(seal_ack)='object' AND octet_length(seal_ack::text)<=2048))`,
    `ALTER TABLE game.shooter_verification_run ADD COLUMN admission_closed_reason text CHECK(admission_closed_reason IN ('session_closed','session_expired','upload_deadline'))`,
    `ALTER TABLE game.shooter_verification_run ADD COLUMN admission_closed_at timestamptz`,
    `ALTER TABLE game.shooter_verification_run ADD COLUMN session_invalidated_reason text CHECK(session_invalidated_reason IN ('session_closed','session_expired'))`,
    `ALTER TABLE game.shooter_verification_run ADD COLUMN session_invalidated_at timestamptz`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_lifecycle_immutable()
      RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN
      IF (OLD.issue_ack IS NOT NULL AND NEW.issue_ack IS DISTINCT FROM OLD.issue_ack)
        OR (OLD.seal_ack IS NOT NULL AND NEW.seal_ack IS DISTINCT FROM OLD.seal_ack)
        OR (OLD.admission_closed_reason IS NOT NULL AND ROW(NEW.admission_closed_reason,NEW.admission_closed_at)
          IS DISTINCT FROM ROW(OLD.admission_closed_reason,OLD.admission_closed_at))
        OR (OLD.session_invalidated_reason IS NOT NULL AND ROW(NEW.session_invalidated_reason,NEW.session_invalidated_at)
          IS DISTINCT FROM ROW(OLD.session_invalidated_reason,OLD.session_invalidated_at)) THEN
        RAISE EXCEPTION 'shooter_lifecycle_binding_immutable'; END IF;
      RETURN NEW; END; $fn$`,
    `CREATE TRIGGER shooter_verification_lifecycle_immutable BEFORE UPDATE ON game.shooter_verification_run
      FOR EACH ROW EXECUTE FUNCTION game.shooter_verification_lifecycle_immutable()`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_touch(p_user uuid,p_run text,p_nowait boolean DEFAULT false)
      RETURNS void LANGUAGE plpgsql AS $fn$
      DECLARE r game.shooter_verification_run%ROWTYPE; s game.game_session%ROWTYPE; sid uuid; t timestamptz; why text;
      BEGIN
        SELECT session_id INTO sid FROM game.shooter_verification_run WHERE run_id=p_run AND user_id=p_user;
        IF NOT FOUND THEN RETURN; END IF;
        IF p_nowait THEN
          SELECT * INTO s FROM game.game_session WHERE session_id=sid AND user_id=p_user FOR UPDATE NOWAIT;
          SELECT * INTO r FROM game.shooter_verification_run WHERE run_id=p_run AND user_id=p_user FOR UPDATE NOWAIT;
        ELSE
          SELECT * INTO s FROM game.game_session WHERE session_id=sid AND user_id=p_user FOR UPDATE;
          SELECT * INTO r FROM game.shooter_verification_run WHERE run_id=p_run AND user_id=p_user FOR UPDATE;
        END IF;
        IF NOT FOUND THEN RETURN; END IF;
        t:=clock_timestamp();
        IF s.session_id IS NULL OR s.game_id<>'sproto-shooter' OR s.state='closed' OR s.ticket_redeemed_at IS NULL THEN why:='session_closed';
        ELSIF s.state='expired' OR s.lease_until<=t THEN why:='session_expired';
        ELSIF s.state<>'open' THEN why:='session_closed';
        ELSIF r.upload_deadline<=t THEN why:='upload_deadline'; END IF;
        IF why IN ('session_closed','session_expired') AND r.session_invalidated_reason IS NULL THEN
          UPDATE game.shooter_verification_run SET session_invalidated_reason=why,session_invalidated_at=t WHERE run_id=p_run;
        END IF;
        IF why IS NOT NULL AND r.admission_closed_reason IS NULL THEN
          UPDATE game.shooter_verification_run SET admission_closed_reason=why,admission_closed_at=t,
            lifecycle=CASE WHEN lifecycle IN ('open','sealed','quarantined') THEN 'expired' ELSE lifecycle END,
            sealed_sequence=COALESCE(sealed_sequence,accepted_sequence),sealed_tick=COALESCE(sealed_tick,accepted_tick),updated_at=t
            WHERE run_id=p_run;
          r.admission_closed_reason:=why;
          IF r.lifecycle IN ('open','sealed','quarantined') THEN r.lifecycle:='expired'; END IF;
        END IF;
        IF r.lifecycle IN ('sealed','expired') AND r.verified_tick=r.accepted_tick AND r.terminal_tick IS NULL
          AND r.operational_reason IS NULL AND NOT EXISTS(SELECT 1 FROM game.shooter_verification_job
            WHERE run_id=p_run AND state IN ('ready','leased','retry_wait','quarantined')) THEN
          -- A server closure fact, never a synthetic simulator firstTerminal.
          UPDATE game.shooter_verification_run SET lifecycle='terminal',terminal_tick=simulation_tick,
            terminal_outcome='incomplete',terminal_result=jsonb_build_object('outcome','incomplete','reason','incomplete','eligible',false),
            terminal_revision=revision,terminal_accepted_sequence=CASE WHEN accepted_sequence>=0 THEN accepted_sequence END,
            terminal_accepted_tick=CASE WHEN accepted_tick>0 THEN accepted_tick END,
            resolved_at=t,payment_state='ineligible',payment_reason='ineligible',updated_at=t WHERE run_id=p_run;
        END IF;
      END; $fn$`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_reap(p_user uuid DEFAULT NULL)
      RETURNS integer LANGUAGE plpgsql AS $fn$ DECLARE item record; n integer:=0;
      BEGIN
        -- A separate short transaction from claiming/committing worker work.
        -- Stable session order prevents two reapers holding inverse session rows.
        FOR item IN SELECT r.user_id,r.run_id FROM game.shooter_verification_run r
          JOIN game.game_session s ON s.session_id=r.session_id AND s.user_id=r.user_id
          WHERE (p_user IS NULL OR r.user_id=p_user) AND (
            (r.session_invalidated_reason IS NULL AND r.lifecycle<>'invalid' AND r.payment_state IN ('none','pending')
              AND (s.state<>'open' OR s.lease_until<=clock_timestamp() OR s.ticket_redeemed_at IS NULL))
            OR (r.admission_closed_reason IS NULL AND r.lifecycle IN ('open','sealed','quarantined') AND r.upload_deadline<=clock_timestamp())
            OR (r.lifecycle IN ('sealed','expired') AND r.verified_tick=r.accepted_tick AND r.terminal_tick IS NULL
              AND r.operational_reason IS NULL AND NOT EXISTS(SELECT 1 FROM game.shooter_verification_job j WHERE j.run_id=r.run_id AND j.state IN ('ready','leased','retry_wait','quarantined'))))
          ORDER BY r.session_id,r.run_id LIMIT 16 LOOP
          BEGIN
            PERFORM game.shooter_verification_touch(item.user_id,item.run_id,true); n:=n+1;
          EXCEPTION WHEN lock_not_available THEN NULL;
          END;
        END LOOP; RETURN n;
      END; $fn$`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_finish(p_user uuid,p_session uuid,p_run text,p_sequence integer,p_tick integer)
      RETURNS jsonb LANGUAGE plpgsql AS $fn$
      DECLARE s game.game_session%ROWTYPE; r game.shooter_verification_run%ROWTYPE; t timestamptz; ack jsonb;
      BEGIN
        SELECT * INTO s FROM game.game_session WHERE session_id=p_session AND user_id=p_user FOR UPDATE;
        SELECT * INTO r FROM game.shooter_verification_run WHERE run_id=p_run AND user_id=p_user AND session_id=p_session FOR UPDATE;
        IF NOT FOUND THEN RETURN jsonb_build_object('state','invalid','reason','unknown_run'); END IF;
        t:=clock_timestamp();
        IF s.session_id IS NULL OR s.game_id<>'sproto-shooter' OR s.state NOT IN ('open','expired') OR s.ticket_redeemed_at IS NULL THEN
          PERFORM game.shooter_verification_touch(p_user,p_run);
          RETURN jsonb_build_object('state','authorization_denied','reason','session_closed'); END IF;
        IF s.state='expired' OR s.lease_until<=t OR r.session_invalidated_reason IS NOT NULL THEN
          PERFORM game.shooter_verification_touch(p_user,p_run);
          RETURN jsonb_build_object('state','authorization_denied','reason',COALESCE(r.session_invalidated_reason,'session_expired')); END IF;
        IF r.upload_deadline<=t OR r.admission_closed_reason IS NOT NULL THEN
          PERFORM game.shooter_verification_touch(p_user,p_run);
          RETURN jsonb_build_object('state','authorization_denied','reason','upload_expired'); END IF;
        IF p_sequence IS NULL OR p_tick IS NULL OR p_sequence<>r.accepted_sequence OR p_tick<>r.accepted_tick THEN
          RETURN jsonb_build_object('state','invalid','reason','seal_conflict'); END IF;
        IF r.seal_ack IS NOT NULL THEN RETURN r.seal_ack; END IF;
        IF r.lifecycle NOT IN ('open','terminal') OR r.operational_reason IS NOT NULL THEN
          RETURN jsonb_build_object('state','invalid','reason','run_closed'); END IF;
        ack:=jsonb_build_object('protocol',2,'state','sealed','runId',p_run,'lastSequence',p_sequence,'lastTick',p_tick,'sealedAt',t);
        UPDATE game.shooter_verification_run SET lifecycle=CASE WHEN lifecycle='open' THEN 'sealed' ELSE lifecycle END,
          sealed_sequence=p_sequence,sealed_tick=p_tick,seal_ack=ack,updated_at=t WHERE run_id=p_run;
        PERFORM game.shooter_verification_touch(p_user,p_run);
        RETURN ack;
      END; $fn$`,
    `CREATE OR REPLACE FUNCTION game.issue_shooter_verification_run(
      u uuid,sid uuid,k text,rid text,d date,boss text,seed bigint,issuance text)
      RETURNS jsonb LANGUAGE plpgsql AS $fn$
      DECLARE old game.shooter_run%ROWTYPE; r game.shooter_verification_run%ROWTYPE;
        s game.game_session%ROWTYPE; c game.shooter_verification_admission%ROWTYPE; t timestamptz; ack jsonb; canonical jsonb;
      BEGIN
        SELECT * INTO c FROM game.shooter_verification_admission WHERE singleton FOR UPDATE;
        INSERT INTO game.shooter_verification_admission_account(user_id) VALUES(u) ON CONFLICT DO NOTHING;
        PERFORM 1 FROM game.shooter_verification_admission_account WHERE user_id=u FOR UPDATE;
        PERFORM pg_advisory_xact_lock(hashtextextended('economy:' || u::text,0));
        PERFORM pg_advisory_xact_lock(hashtextextended('shooter-issue:' || u::text || ':' || k,0));
        SELECT * INTO s FROM game.game_session WHERE session_id=sid AND user_id=u FOR UPDATE;
        SELECT * INTO old FROM game.shooter_run WHERE user_id=u AND idem_key=k FOR UPDATE;
        IF FOUND THEN
          IF old.session_id IS DISTINCT FROM sid OR old.canonical_boss IS DISTINCT FROM boss THEN
            RETURN jsonb_build_object('state','invalid','reason','idempotency_mismatch'); END IF;
          SELECT * INTO r FROM game.shooter_verification_run WHERE run_id=old.run_id FOR UPDATE;
          IF FOUND THEN
            IF r.issue_ack IS NULL THEN RETURN jsonb_build_object('state','pending_retryable','reason','issuance_unavailable'); END IF;
            RETURN r.issue_ack;
          END IF;
          RETURN jsonb_build_object('ok',true,'replay',true,'paid',false,'tickets',0,'ticketsMinted',0,'issuance',old.issuance_json::jsonb);
        END IF;
        IF NOT EXISTS(SELECT 1 FROM game.shooter_verification_cohort WHERE user_id=u) THEN
          RETURN jsonb_build_object('state','invalid','reason','wrong_protocol'); END IF;
        IF NOT COALESCE(c.new_runs_enabled,false)
          OR NOT EXISTS(SELECT 1 FROM game.shooter_verification_scheduler WHERE singleton AND claims_enabled)
          OR NOT EXISTS(SELECT 1 FROM game.shooter_verification_gateway WHERE singleton AND enabled)
          OR NOT EXISTS(SELECT 1 FROM game.shooter_verification_payment_config WHERE singleton AND payments_enabled) THEN
          RETURN jsonb_build_object('state','pending_retryable','reason','verification_unavailable'); END IF;
        -- Readiness is a non-reserving snapshot, not a promise that concurrent
        -- consumers cannot use capacity first. Owning helpers enforce atomic
        -- budgets. Do not take scheduler -> gateway locks (gateway uses inverse).
        IF NOT EXISTS(SELECT 1 FROM game.shooter_verification_scheduler q
          LEFT JOIN game.shooter_verification_scheduler_account a ON a.user_id=u
          WHERE q.singleton AND q.retained_jobs<q.max_jobs AND COALESCE(a.retained_jobs,0)<q.max_account_jobs
            AND q.retained_attempts<q.max_attempts_retained AND COALESCE(a.retained_attempts,0)<q.max_account_attempts_retained
            AND q.reserved_checkpoint_bytes+16777216<=q.max_checkpoint_bytes
            AND COALESCE(a.reserved_checkpoint_bytes,0)+16777216<=q.max_account_checkpoint_bytes)
          OR NOT EXISTS(SELECT 1 FROM game.shooter_verification_gateway g WHERE g.singleton
            AND g.retained_requests+3<=g.max_requests
            AND g.reserved_receipt_bytes+3*game.shooter_verification_gateway_receipt_budget()<=g.max_receipt_bytes
            AND EXISTS(SELECT 1 FROM game.shooter_verification_principal p JOIN game.shooter_verification_worker w
              ON w.worker_id=p.worker_id AND w.account_id=p.account_id
              WHERE p.revoked_at IS NULL AND p.not_before<=clock_timestamp() AND p.expires_at>clock_timestamp()
                AND ARRAY['claim','renew','retry','result']::text[]<@p.scopes
                AND p.retained_requests+3<=g.max_principal_requests
                AND p.reserved_receipt_bytes+3*game.shooter_verification_gateway_receipt_budget()<=g.max_principal_receipt_bytes)) THEN
          RETURN jsonb_build_object('state','pending_retryable','reason','verification_capacity'); END IF;
        t:=clock_timestamp();
        IF s.session_id IS NULL OR s.game_id<>'sproto-shooter' OR s.state<>'open' OR s.ticket_redeemed_at IS NULL THEN
          RETURN jsonb_build_object('state','authorization_denied','reason','session_closed'); END IF;
        IF s.lease_until<=t THEN RETURN jsonb_build_object('state','authorization_denied','reason','session_expired'); END IF;
        IF d IS DISTINCT FROM (t AT TIME ZONE 'UTC')::date THEN
          RETURN jsonb_build_object('state','pending_retryable','reason','issuance_day_changed'); END IF;
        IF k IS NULL OR k!~'^[A-Za-z0-9_.:@|-]{1,80}$' OR rid IS NULL OR rid!~'^[0-9a-f-]{36}$'
          OR boss IS NULL OR boss NOT IN ('sahil','obama','broccoli','glowie','tinubu') OR seed IS NULL OR seed NOT BETWEEN 1 AND 4294967295
          OR issuance IS NULL OR octet_length(issuance)>32768 THEN
          RETURN jsonb_build_object('state','invalid','reason','malformed'); END IF;
        canonical:=issuance::jsonb;
        IF jsonb_typeof(canonical) IS DISTINCT FROM 'object' THEN
          RETURN jsonb_build_object('state','invalid','reason','issuance_mismatch'); END IF;
        IF (SELECT count(*) FROM jsonb_object_keys(canonical))<>19
          OR EXISTS(SELECT 1 FROM jsonb_object_keys(canonical) AS fields(name)
            WHERE name<>ALL(ARRAY['v','protocol','runId','accountId','sessionId','day','seed','levelId','sectionId','encounterId',
              'canonicalBoss','parts','countAs','loadout','contentFingerprint','maxFrames','duelId','distinctFrom','initialStateHash']))
          OR canonical->'v' IS DISTINCT FROM '1'::jsonb OR canonical->'protocol' IS DISTINCT FROM '1'::jsonb
          OR canonical->'countAs' IS DISTINCT FROM '1'::jsonb OR canonical->'maxFrames' IS DISTINCT FROM '162000'::jsonb
          OR canonical->'seed' IS DISTINCT FROM to_jsonb(seed)
          OR canonical->'runId' IS DISTINCT FROM to_jsonb(rid) OR canonical->'accountId' IS DISTINCT FROM to_jsonb(u::text)
          OR canonical->'sessionId' IS DISTINCT FROM to_jsonb(sid::text) OR canonical->'day' IS DISTINCT FROM to_jsonb(to_char(d,'YYYY-MM-DD'))
          OR canonical->'canonicalBoss' IS DISTINCT FROM to_jsonb(boss) OR canonical->'loadout' IS DISTINCT FROM '"canonical-start"'::jsonb
          OR canonical->'contentFingerprint' IS DISTINCT FROM '"cea1f88b"'::jsonb
          OR jsonb_typeof(canonical->'initialStateHash') IS DISTINCT FROM 'string'
          OR canonical->>'initialStateHash'!~'^[0-9a-f]{8}$' THEN
          RETURN jsonb_build_object('state','invalid','reason','issuance_mismatch'); END IF;
        IF EXISTS(SELECT 1 FROM game.shooter_verification_run WHERE user_id=u AND lifecycle IN ('open','sealed','quarantined')) THEN
          RETURN jsonb_build_object('state','pending_retryable','reason','active_run'); END IF;
        ack:=jsonb_build_object('protocol',2,'state','issued','runId',rid,'issuance',issuance::jsonb,
          'manifest',jsonb_build_object('artifact','shooter-sim','sourceCommit','05f7a0a245af921fc65a99588564175c19658e38',
            'sha256','797029721efe6124b718d84349cd255cd52529d3105b2da1d33e97da8d734aa9','protocol',1,'contentFingerprint','cea1f88b',
            'uploadProtocol',2,'replayApiVersion',2,'checkpointSchema',2,'economyPolicy',1),
          'issuedAt',t,'uploadDeadline',t+interval '45 minutes','sessionLeaseUntil',s.lease_until,
          'limits',jsonb_build_object('batchFramesTextBytes',2097152,'runFramesTextBytes',67108864,'bodyBytes',2162688,
            'batchFrames',28800,'runFrames',162000,'batches',4096,'batchActions',32,'runActions',131072,'depth',12,'idLength',80));
        BEGIN
          INSERT INTO game.shooter_run(run_id,user_id,session_id,idem_key,day,canonical_boss,seed,issuance_json,status)
            VALUES(rid,u,sid,k,d,boss,seed,issuance,'open');
          INSERT INTO game.shooter_verification_run(run_id,user_id,session_id,simulator_protocol,checkpoint_schema,economy_policy,
            artifact_sha256,source_commit,content_fingerprint,issued_at,upload_deadline,issue_ack)
            VALUES(rid,u,sid,1,2,1,'797029721efe6124b718d84349cd255cd52529d3105b2da1d33e97da8d734aa9',
              '05f7a0a245af921fc65a99588564175c19658e38','cea1f88b',t,t+interval '45 minutes',ack);
        EXCEPTION WHEN raise_exception OR unique_violation THEN
          RETURN jsonb_build_object('state','pending_retryable','reason','capacity_unavailable');
        END;
        RETURN ack;
      END; $fn$`,
    `DO $guard$ DECLARE src text;
      lock_anchor text := 'PERFORM pg_advisory_xact_lock(hashtextextended(''shooter-issue:'' || p_user_id::text || '':'' || p_idem_key, 0));';
      session_anchor text := 'IF NOT EXISTS (';
      retry_anchor text := 'RETURN jsonb_build_object(''ok'', true, ''replay'', true, ''paid'', false, ''tickets'', 0, ''ticketsMinted'', 0, ''issuance'', v_issuance::jsonb);';
      BEGIN
        src:=pg_get_functiondef('game.issue_shooter_run(uuid,uuid,text,text,date,text,bigint,text)'::regprocedure);
        IF position('shooter_v2_issue_cohort_guard' IN src)=0 THEN
          IF length(src)-length(replace(src,lock_anchor,''))<>length(lock_anchor)
            OR length(src)-length(replace(src,session_anchor,''))<>length(session_anchor)
            OR length(src)-length(replace(src,retry_anchor,''))<>length(retry_anchor) THEN
            RAISE EXCEPTION 'shooter issue guard anchor missing or ambiguous'; END IF;
          src:=replace(src,lock_anchor,'-- shooter_v2_issue_cohort_guard' || E'
'
            || 'PERFORM pg_advisory_xact_lock(hashtextextended(''economy:'' || p_user_id::text,0));' || E'
' || lock_anchor);
          src:=replace(src,retry_anchor,'IF EXISTS(SELECT 1 FROM game.shooter_verification_run r JOIN game.shooter_run old USING(run_id) WHERE old.user_id=p_user_id AND old.idem_key=p_idem_key) THEN '
            || 'RETURN COALESCE((SELECT r.issue_ack FROM game.shooter_verification_run r JOIN game.shooter_run old USING(run_id) WHERE old.user_id=p_user_id AND old.idem_key=p_idem_key),'
            || 'jsonb_build_object(''state'',''pending_retryable'',''reason'',''issuance_unavailable'')); END IF; ' || retry_anchor);
          src:=replace(src,session_anchor,'IF EXISTS(SELECT 1 FROM game.shooter_verification_cohort WHERE user_id=p_user_id) THEN '
            || 'RETURN jsonb_build_object(''state'',''pending_retryable'',''reason'',''verification_required''); END IF; ' || session_anchor);
          EXECUTE src;
        END IF;
      END; $guard$`,
    `DO $guard$ DECLARE src text; anchor text := 't:=clock_timestamp();'; BEGIN
      src:=pg_get_functiondef('game.shooter_verification_append(uuid,uuid,text,integer,integer,integer,text,jsonb,text)'::regprocedure);
      IF position('shooter_lifecycle_no_revival' IN src)=0 THEN
        IF length(src)-length(replace(src,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'shooter append lifecycle anchor missing or ambiguous'; END IF;
        src:=replace(src,anchor,anchor || E'
-- shooter_lifecycle_no_revival
'
          || 'IF s.session_id IS NULL OR s.state<>''open'' OR s.lease_until<=t OR s.ticket_redeemed_at IS NULL OR r.upload_deadline<=t THEN PERFORM game.shooter_verification_touch(p_user,p_run); END IF; '
          || 'IF r.session_invalidated_reason IS NOT NULL THEN RETURN jsonb_build_object(''state'',''authorization_denied'',''reason'',r.session_invalidated_reason); END IF;');
        EXECUTE src;
      END IF;
    END; $guard$`,
  ],
});

HubSchema.register({
  id: "0057_shooter_verification_retention",
  statements: [
    `CREATE TABLE IF NOT EXISTS game.shooter_verification_retention_config(
      singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),enabled boolean NOT NULL DEFAULT false,
      max_operations bigint CHECK(max_operations BETWEEN 1 AND 1000000),max_operator_operations bigint CHECK(max_operator_operations BETWEEN 1 AND 100000),
      max_audit_bytes bigint CHECK(max_audit_bytes BETWEEN 65536 AND 1099511627776),max_operator_audit_bytes bigint CHECK(max_operator_audit_bytes BETWEEN 65536 AND 1099511627776),
      operations_per_minute integer CHECK(operations_per_minute BETWEEN 1 AND 100000),operator_operations_per_minute integer CHECK(operator_operations_per_minute BETWEEN 1 AND 10000),
      minimum_retention_seconds integer CHECK(minimum_retention_seconds BETWEEN 0 AND 31536000),
      retained_operations bigint NOT NULL DEFAULT 0 CHECK(retained_operations>=0),reserved_audit_bytes bigint NOT NULL DEFAULT 0 CHECK(reserved_audit_bytes>=0),
      rate_window timestamptz NOT NULL DEFAULT clock_timestamp(),rate_count integer NOT NULL DEFAULT 0 CHECK(rate_count>=0),
      CHECK(NOT enabled OR(max_operations IS NOT NULL AND max_operator_operations IS NOT NULL AND max_audit_bytes IS NOT NULL
        AND max_operator_audit_bytes IS NOT NULL AND operations_per_minute IS NOT NULL AND operator_operations_per_minute IS NOT NULL AND minimum_retention_seconds IS NOT NULL))
    )`,
    `INSERT INTO game.shooter_verification_retention_config(singleton) VALUES(true) ON CONFLICT DO NOTHING`,
    `CREATE TABLE IF NOT EXISTS game.shooter_verification_operator(
      operator_id text PRIMARY KEY CHECK(operator_id~'^[A-Za-z0-9_.:@|-]{1,80}$'),account_id uuid NOT NULL,UNIQUE(operator_id,account_id)
    )`,
    `CREATE TABLE IF NOT EXISTS game.shooter_verification_operator_key(
      operator_id text NOT NULL,account_id uuid NOT NULL,key_id text NOT NULL CHECK(key_id~'^[A-Za-z0-9_.:@|-]{1,80}$'),
      token_sha256 text NOT NULL CHECK(token_sha256~'^[0-9a-f]{64}$'),scopes text[] NOT NULL CHECK(cardinality(scopes) BETWEEN 1 AND 5 AND scopes<@ARRAY['inspect','reap','requeue','certify','retire']::text[]),
      not_before timestamptz NOT NULL,expires_at timestamptz NOT NULL CHECK(expires_at>not_before),revoked_at timestamptz,
      PRIMARY KEY(operator_id,key_id),FOREIGN KEY(operator_id,account_id) REFERENCES game.shooter_verification_operator(operator_id,account_id)
    )`,
    `CREATE TABLE IF NOT EXISTS game.shooter_verification_operator_usage(
      operator_id text PRIMARY KEY REFERENCES game.shooter_verification_operator(operator_id),
      retained_operations bigint NOT NULL DEFAULT 0 CHECK(retained_operations>=0),reserved_audit_bytes bigint NOT NULL DEFAULT 0 CHECK(reserved_audit_bytes>=0),
      rate_window timestamptz NOT NULL DEFAULT clock_timestamp(),rate_count integer NOT NULL DEFAULT 0 CHECK(rate_count>=0)
    )`,
    `CREATE TABLE IF NOT EXISTS game.shooter_verification_operator_audit(
      audit_id uuid NOT NULL UNIQUE,operator_id text NOT NULL,account_id uuid NOT NULL,key_id text NOT NULL,request_id text NOT NULL CHECK(request_id~'^[A-Za-z0-9_.:@|-]{1,80}$'),
      operation text NOT NULL CHECK(operation IN('inspect','reap','requeue','certify','retire')),request_sha256 text NOT NULL CHECK(request_sha256~'^[0-9a-f]{64}$'),
      acknowledgment jsonb NOT NULL CHECK(jsonb_typeof(acknowledgment)='object' AND octet_length(acknowledgment::text)<=65536),recorded_at timestamptz NOT NULL,
      PRIMARY KEY(operator_id,request_id),FOREIGN KEY(operator_id,key_id) REFERENCES game.shooter_verification_operator_key(operator_id,key_id),
      FOREIGN KEY(operator_id,account_id) REFERENCES game.shooter_verification_operator(operator_id,account_id)
    )`,
    `CREATE TABLE IF NOT EXISTS game.shooter_verification_restore_proof(
      proof_id uuid PRIMARY KEY,audit_id uuid NOT NULL REFERENCES game.shooter_verification_operator_audit(audit_id) DEFERRABLE INITIALLY DEFERRED,
      run_id text NOT NULL REFERENCES game.shooter_verification_run(run_id),revision bigint NOT NULL CHECK(revision>0),verified_tick integer NOT NULL CHECK(verified_tick BETWEEN 1 AND 162000),
      checkpoint_sha256 text NOT NULL CHECK(checkpoint_sha256~'^[0-9a-f]{64}$'),artifact_sha256 text NOT NULL CHECK(artifact_sha256~'^[0-9a-f]{64}$'),source_commit text NOT NULL CHECK(source_commit~'^[0-9a-f]{40}$'),
      backup_id text NOT NULL CHECK(backup_id~'^[A-Za-z0-9_.:@|-]{1,80}$'),backup_sha256 text NOT NULL CHECK(backup_sha256~'^[0-9a-f]{64}$'),restore_receipt_sha256 text NOT NULL CHECK(restore_receipt_sha256~'^[0-9a-f]{64}$'),
      certified_at timestamptz NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS shooter_verification_restore_run ON game.shooter_verification_restore_proof(run_id,revision,verified_tick)`,
    `CREATE TABLE IF NOT EXISTS game.shooter_verification_recovery_grant(
      job_id uuid NOT NULL REFERENCES game.shooter_verification_job(job_id),grant_number integer NOT NULL CHECK(grant_number BETWEEN 1 AND 4),
      extra_attempts integer NOT NULL CHECK(extra_attempts BETWEEN 1 AND 8),budget_after integer NOT NULL CHECK(budget_after BETWEEN 1 AND 32),
      attempts_at_grant integer NOT NULL CHECK(attempts_at_grant>=0),fence_at_grant bigint NOT NULL CHECK(fence_at_grant>=0),revision_at_grant bigint NOT NULL CHECK(revision_at_grant>=0),
      audit_id uuid NOT NULL UNIQUE REFERENCES game.shooter_verification_operator_audit(audit_id) DEFERRABLE INITIALLY DEFERRED,granted_at timestamptz NOT NULL,
      PRIMARY KEY(job_id,grant_number)
    )`,
    `ALTER TABLE game.shooter_verification_job ADD COLUMN recovery_budget integer NOT NULL DEFAULT 0 CHECK(recovery_budget BETWEEN 0 AND 32)`,
    `ALTER TABLE game.shooter_verification_job ADD COLUMN recovery_grants integer NOT NULL DEFAULT 0 CHECK(recovery_grants BETWEEN 0 AND 4)`,
    `ALTER TABLE game.shooter_verification_job DROP CONSTRAINT shooter_verification_job_attempts`,
    `ALTER TABLE game.shooter_verification_job ADD CONSTRAINT shooter_verification_job_attempts CHECK(attempts<=max_attempts+recovery_budget AND(state<>'leased' OR(attempts>0 AND fencing_token>0)))`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_recovery_budget_guard()
      RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN
        IF ROW(NEW.recovery_budget,NEW.recovery_grants) IS DISTINCT FROM ROW(OLD.recovery_budget,OLD.recovery_grants) THEN
          IF NEW.recovery_budget<=OLD.recovery_budget OR NEW.recovery_grants<>OLD.recovery_grants+1 OR NOT EXISTS(
            SELECT 1 FROM game.shooter_verification_recovery_grant g WHERE g.job_id=OLD.job_id AND g.grant_number=NEW.recovery_grants
              AND g.budget_after=NEW.recovery_budget AND g.extra_attempts=NEW.recovery_budget-OLD.recovery_budget
              AND g.attempts_at_grant=OLD.attempts AND g.fence_at_grant=OLD.fencing_token AND g.revision_at_grant=OLD.expected_revision) THEN
            RAISE EXCEPTION 'shooter_recovery_budget_unaudited'; END IF;
        END IF;
        RETURN NEW;
      END; $fn$`,
    `CREATE TRIGGER shooter_verification_recovery_budget_guard BEFORE UPDATE ON game.shooter_verification_job
      FOR EACH ROW EXECUTE FUNCTION game.shooter_verification_recovery_budget_guard()`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_retention_immutable()
      RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN RAISE EXCEPTION 'shooter_retention_evidence_immutable'; END; $fn$`,
    `DO $triggers$ DECLARE n text; BEGIN
      FOREACH n IN ARRAY ARRAY['operator','operator_audit','restore_proof','recovery_grant'] LOOP
        EXECUTE format('CREATE TRIGGER shooter_retention_evidence_immutable BEFORE UPDATE OR DELETE ON game.%I FOR EACH ROW EXECUTE FUNCTION game.shooter_verification_retention_immutable()','shooter_verification_'||n);
      END LOOP;
    END; $triggers$`,
    `DO $budget$ DECLARE x record; src text; i integer; p integer; BEGIN
      FOR x IN SELECT * FROM(VALUES
        ('game.shooter_verification_claim(text)',ARRAY['j.attempts>=j.max_attempts'],ARRAY['j.attempts>=(j.max_attempts+j.recovery_budget)'],ARRAY[2]),
        ('game.shooter_verification_retry(uuid,text,bigint,bigint,text)',ARRAY['attempts>=max_attempts'],ARRAY['attempts>=(max_attempts+recovery_budget)'],ARRAY[1]),
        ('game.shooter_verification_retry(uuid,text,bigint,bigint,text,text)',ARRAY['j.attempts>=j.max_attempts'],ARRAY['j.attempts>=(j.max_attempts+j.recovery_budget)'],ARRAY[1]),
        ('game.shooter_verification_commit_worker_result(uuid,text,text,text,text,jsonb)',ARRAY['attempts>=max_attempts','job.attempts>=job.max_attempts'],ARRAY['attempts>=(max_attempts+recovery_budget)','job.attempts>=(job.max_attempts+job.recovery_budget)'],ARRAY[1,1])
      )v(signature,anchors,replacements,counts) LOOP
        src:=pg_get_functiondef(x.signature::regprocedure);
        FOR i IN 1..array_length(x.anchors,1) LOOP
          IF length(src)-length(replace(src,x.anchors[i],''))<>length(x.anchors[i])*x.counts[i] THEN
            RAISE EXCEPTION 'shooter recovery budget anchor missing or ambiguous: %',x.signature; END IF;
          src:=replace(src,x.anchors[i],x.replacements[i]);
        END LOOP;
        p:=position('BEGIN' IN src); IF p=0 THEN RAISE EXCEPTION 'shooter recovery body missing'; END IF;
        src:=substr(src,1,p+4)||E'
-- shooter_recovery_budget_v1
'||substr(src,p+5); EXECUTE src;
      END LOOP;
    END; $budget$`,
    `ALTER TABLE game.shooter_verification_batch ADD COLUMN payload_retired_at timestamptz`,
    `ALTER TABLE game.shooter_verification_batch ALTER COLUMN frames DROP NOT NULL`,
    `ALTER TABLE game.shooter_verification_batch ALTER COLUMN actions DROP NOT NULL`,
    `ALTER TABLE game.shooter_verification_batch ADD CONSTRAINT shooter_verification_payload_retirement CHECK((frames IS NULL)=(actions IS NULL) AND(frames IS NULL)=(payload_retired_at IS NOT NULL))`,
    `CREATE TABLE IF NOT EXISTS game.shooter_verification_payload_retirement(
      run_id text NOT NULL,sequence integer NOT NULL,proof_id uuid NOT NULL REFERENCES game.shooter_verification_restore_proof(proof_id),
      audit_id uuid NOT NULL REFERENCES game.shooter_verification_operator_audit(audit_id) DEFERRABLE INITIALLY DEFERRED,
      request_sha256 text NOT NULL CHECK(request_sha256~'^[0-9a-f]{64}$'),frame_bytes integer NOT NULL CHECK(frame_bytes BETWEEN 1 AND 2097152),action_bytes integer NOT NULL CHECK(action_bytes BETWEEN 2 AND 65536),
      retired_at timestamptz NOT NULL,acknowledgment jsonb NOT NULL CHECK(octet_length(acknowledgment::text)<=2048),PRIMARY KEY(run_id,sequence),
      FOREIGN KEY(run_id,sequence) REFERENCES game.shooter_verification_batch(run_id,sequence)
    )`,
    `CREATE TRIGGER shooter_retention_evidence_immutable BEFORE UPDATE OR DELETE ON game.shooter_verification_payload_retirement
      FOR EACH ROW EXECUTE FUNCTION game.shooter_verification_retention_immutable()`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_batch_immutable()
      RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN
        IF TG_OP='UPDATE' THEN
        IF OLD.frames IS NOT NULL AND NEW.frames IS NULL AND NEW.actions IS NULL AND NEW.payload_retired_at IS NOT NULL
          AND to_jsonb(NEW)-ARRAY['frames','actions','payload_retired_at'] IS NOT DISTINCT FROM to_jsonb(OLD)-ARRAY['frames','actions','payload_retired_at']
          AND EXISTS(SELECT 1 FROM game.shooter_verification_payload_retirement e JOIN game.shooter_verification_restore_proof p USING(proof_id)
            WHERE e.run_id=OLD.run_id AND e.sequence=OLD.sequence AND e.request_sha256=OLD.request_sha256 AND e.retired_at=NEW.payload_retired_at
              AND e.frame_bytes=OLD.encoded_bytes AND e.action_bytes=octet_length(OLD.actions::text) AND p.run_id=OLD.run_id AND p.verified_tick>=OLD.tick0+OLD.frame_count) THEN
          RETURN NEW;
        END IF; END IF;
        RAISE EXCEPTION 'shooter_verification_batch_immutable';
      END; $fn$`,
    `ALTER TABLE game.shooter_verification_admission ADD COLUMN retained_action_payload_bytes bigint NOT NULL DEFAULT 0 CHECK(retained_action_payload_bytes>=0 AND retained_action_payload_bytes<=retained_batches*65536)`,
    `ALTER TABLE game.shooter_verification_admission_account ADD COLUMN retained_action_payload_bytes bigint NOT NULL DEFAULT 0 CHECK(retained_action_payload_bytes>=0 AND retained_action_payload_bytes<=retained_batches*65536)`,
    `ALTER TABLE game.shooter_verification_admission ADD COLUMN retired_frame_bytes bigint NOT NULL DEFAULT 0 CHECK(retired_frame_bytes>=0)`,
    `ALTER TABLE game.shooter_verification_admission_account ADD COLUMN retired_frame_bytes bigint NOT NULL DEFAULT 0 CHECK(retired_frame_bytes>=0)`,
    `UPDATE game.shooter_verification_admission SET retained_action_payload_bytes=(SELECT COALESCE(sum(octet_length(actions::text)),0) FROM game.shooter_verification_batch) WHERE singleton`,
    `UPDATE game.shooter_verification_admission_account a SET retained_action_payload_bytes=(SELECT COALESCE(sum(octet_length(b.actions::text)),0)
      FROM game.shooter_verification_batch b JOIN game.shooter_verification_run r USING(run_id) WHERE r.user_id=a.user_id)`,
    `ALTER FUNCTION game.shooter_verification_append(uuid,uuid,text,integer,integer,integer,text,jsonb,text) RENAME TO shooter_verification_append_payload_v1`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_append(p_user uuid,p_session uuid,p_run text,p_sequence integer,p_tick0 integer,p_n integer,p_frames text,p_actions jsonb,p_digest text)
      RETURNS jsonb LANGUAGE plpgsql AS $fn$
      DECLARE b game.shooter_verification_batch%ROWTYPE;r game.shooter_verification_run%ROWTYPE;s game.game_session%ROWTYPE;
        result jsonb;t timestamptz;had boolean;action_bytes integer;
      BEGIN
        PERFORM 1 FROM game.shooter_verification_admission WHERE singleton FOR UPDATE;
        PERFORM 1 FROM game.shooter_verification_admission_account WHERE user_id=p_user FOR UPDATE;
        SELECT * INTO s FROM game.game_session WHERE session_id=p_session AND user_id=p_user FOR UPDATE;
        SELECT * INTO r FROM game.shooter_verification_run WHERE run_id=p_run AND user_id=p_user AND session_id=p_session FOR UPDATE;
        IF NOT FOUND THEN RETURN jsonb_build_object('state','invalid','reason','unknown_run'); END IF;
        SELECT * INTO b FROM game.shooter_verification_batch WHERE run_id=p_run AND sequence=p_sequence;had:=FOUND;
        IF had AND b.payload_retired_at IS NOT NULL THEN
          t:=clock_timestamp();
          IF s.session_id IS NULL OR s.state<>'open' OR s.lease_until<=t OR s.ticket_redeemed_at IS NULL OR r.upload_deadline<=t THEN
            PERFORM game.shooter_verification_touch(p_user,p_run);
            SELECT * INTO r FROM game.shooter_verification_run WHERE run_id=p_run;
          END IF;
          IF r.session_invalidated_reason IS NOT NULL THEN RETURN jsonb_build_object('state','authorization_denied','reason',r.session_invalidated_reason); END IF;
          IF s.session_id IS NULL OR s.game_id<>'sproto-shooter' OR s.state<>'open' OR s.ticket_redeemed_at IS NULL THEN RETURN jsonb_build_object('state','authorization_denied','reason','session_closed'); END IF;
          IF s.lease_until<=t THEN RETURN jsonb_build_object('state','authorization_denied','reason','session_expired'); END IF;
          IF r.upload_deadline<=t THEN RETURN jsonb_build_object('state','authorization_denied','reason','upload_expired'); END IF;
          IF p_digest=b.request_sha256 AND p_tick0=b.tick0 AND p_n=b.frame_count AND octet_length(p_frames)=b.encoded_bytes
            AND jsonb_typeof(p_actions)='array' AND jsonb_array_length(p_actions)=b.action_count THEN RETURN b.received_ack; END IF;
          RETURN jsonb_build_object('state','invalid','reason','sequence_conflict');
        END IF;
        result:=game.shooter_verification_append_payload_v1(p_user,p_session,p_run,p_sequence,p_tick0,p_n,p_frames,p_actions,p_digest);
        IF NOT had AND result->>'state'='received' THEN
          action_bytes:=octet_length(p_actions::text);
          UPDATE game.shooter_verification_admission SET retained_action_payload_bytes=retained_action_payload_bytes+action_bytes WHERE singleton;
          UPDATE game.shooter_verification_admission_account SET retained_action_payload_bytes=retained_action_payload_bytes+action_bytes WHERE user_id=p_user;
        END IF;
        RETURN result;
      EXCEPTION WHEN OTHERS THEN RETURN jsonb_build_object('state','pending_retryable','reason','database_issue');
      END; $fn$`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_maintain(actor uuid,op_id text,key text,token_hash text,operation text,rid text,digest text,body jsonb)
      RETURNS jsonb LANGUAGE plpgsql AS $fn$
      DECLARE principal game.shooter_verification_operator_key%ROWTYPE;cfg game.shooter_verification_retention_config%ROWTYPE;
        usage game.shooter_verification_operator_usage%ROWTYPE;old game.shooter_verification_operator_audit%ROWTYPE;
        r game.shooter_verification_run%ROWTYPE;j game.shooter_verification_job%ROWTYPE;b game.shooter_verification_batch%ROWTYPE;
        proof game.shooter_verification_restore_proof%ROWTYPE;evidence game.shooter_verification_payload_retirement%ROWTYPE;
        aid uuid:=gen_random_uuid();pid uuid;item record;t timestamptz;ack jsonb;target text;did integer:=0;extra integer;delay_seconds integer;
      BEGIN
        SELECT * INTO principal FROM game.shooter_verification_operator_key WHERE operator_id=op_id AND key_id=key AND account_id=actor FOR UPDATE;
        IF NOT FOUND THEN RETURN jsonb_build_object('state','authorization_denied','reason','operator_authorization'); END IF;
        t:=clock_timestamp();
        IF principal.revoked_at IS NOT NULL OR principal.not_before>t OR principal.expires_at<=t OR NOT operation=ANY(principal.scopes)
          OR NOT game.shooter_verification_hash_equal(principal.token_sha256,token_hash) THEN RETURN jsonb_build_object('state','authorization_denied','reason','operator_authorization'); END IF;
        SELECT * INTO cfg FROM game.shooter_verification_retention_config WHERE singleton FOR UPDATE;
        t:=clock_timestamp();
        IF principal.expires_at<=t OR principal.not_before>t THEN RETURN jsonb_build_object('state','authorization_denied','reason','operator_authorization'); END IF;
        IF NOT cfg.enabled THEN RETURN jsonb_build_object('state','pending_retryable','reason','retention_disabled'); END IF;
        IF operation NOT IN('inspect','reap','requeue','certify','retire') OR rid IS NULL OR rid!~'^[A-Za-z0-9_.:@|-]{1,80}$'
          OR digest IS NULL OR digest!~'^[0-9a-f]{64}$' OR body IS NULL OR jsonb_typeof(body)<>'object' OR octet_length(body::text)>4096 THEN
          RETURN jsonb_build_object('state','invalid','reason','malformed'); END IF;
        INSERT INTO game.shooter_verification_operator_usage(operator_id) VALUES(op_id) ON CONFLICT DO NOTHING;
        SELECT * INTO usage FROM game.shooter_verification_operator_usage WHERE operator_id=op_id FOR UPDATE;
        t:=clock_timestamp();
        IF cfg.rate_window+interval '1 minute'<=t THEN cfg.rate_window:=t;cfg.rate_count:=0; END IF;
        IF usage.rate_window+interval '1 minute'<=t THEN usage.rate_window:=t;usage.rate_count:=0; END IF;
        IF cfg.rate_count>=cfg.operations_per_minute OR usage.rate_count>=cfg.operator_operations_per_minute THEN RETURN jsonb_build_object('state','pending_retryable','reason','operator_rate_limited'); END IF;
        UPDATE game.shooter_verification_retention_config SET rate_window=cfg.rate_window,rate_count=cfg.rate_count+1 WHERE singleton;
        UPDATE game.shooter_verification_operator_usage SET rate_window=usage.rate_window,rate_count=usage.rate_count+1 WHERE operator_id=op_id;
        SELECT * INTO old FROM game.shooter_verification_operator_audit WHERE operator_id=op_id AND request_id=rid;
        IF FOUND THEN
          IF old.operation<>operation OR old.request_sha256<>digest THEN RETURN jsonb_build_object('state','invalid','reason','request_conflict'); END IF;
          RETURN old.acknowledgment;
        END IF;
        IF cfg.retained_operations>=cfg.max_operations OR usage.retained_operations>=cfg.max_operator_operations
          OR cfg.reserved_audit_bytes+65536>cfg.max_audit_bytes OR usage.reserved_audit_bytes+65536>cfg.max_operator_audit_bytes THEN
          RETURN jsonb_build_object('state','pending_retryable','reason','operator_capacity'); END IF;
        BEGIN
          IF operation='inspect' THEN
            IF body-ARRAY['runId']<>'{}'::jsonb OR NOT body?'runId' THEN RETURN jsonb_build_object('state','invalid','reason','malformed'); END IF;
            SELECT * INTO r FROM game.shooter_verification_run WHERE run_id=body->>'runId';
            IF NOT FOUND THEN ack:=jsonb_build_object('state','invalid','reason','unknown_run');
            ELSE
              ack:=jsonb_build_object('state','inspected','runId',r.run_id,'revision',r.revision,'lifecycle',r.lifecycle,
                'acceptedTick',r.accepted_tick,'verifiedTick',r.verified_tick,'simulationTick',r.simulation_tick,'paymentState',r.payment_state,'operationalReason',r.operational_reason,
                'jobs',(SELECT COALESCE(jsonb_agg(to_jsonb(q)),'[]') FROM(SELECT job_id,state,tick0,tick_end,continuation_tick,expected_revision,attempts,max_attempts,recovery_budget,recovery_grants,fencing_token,last_error
                  FROM game.shooter_verification_job WHERE run_id=r.run_id ORDER BY created_at DESC,job_id LIMIT 32)q));
            END IF;
          ELSIF operation='reap' THEN
            IF body-ARRAY['limit']<>'{}'::jsonb OR COALESCE(body->>'limit','')!~'^[0-9]{1,2}$' OR (body->>'limit')::int NOT BETWEEN 1 AND 32 THEN RETURN jsonb_build_object('state','invalid','reason','malformed'); END IF;
            PERFORM 1 FROM game.shooter_verification_scheduler WHERE singleton FOR UPDATE;
            FOR item IN SELECT job_id,run_id FROM game.shooter_verification_job WHERE state='leased' AND lease_until<=clock_timestamp() ORDER BY lease_until,job_id LIMIT (body->>'limit')::int LOOP
              PERFORM 1 FROM game.shooter_verification_scheduler_account WHERE user_id=(SELECT user_id FROM game.shooter_verification_run WHERE run_id=item.run_id) FOR UPDATE;
              SELECT * INTO r FROM game.shooter_verification_run WHERE run_id=item.run_id FOR UPDATE;
              SELECT * INTO j FROM game.shooter_verification_job WHERE job_id=item.job_id FOR UPDATE;t:=clock_timestamp();
              IF j.state<>'leased' OR j.lease_until>t THEN CONTINUE; END IF;
              INSERT INTO game.shooter_verification_attempt_result(job_id,fencing_token,state,reason) VALUES(j.job_id,j.fencing_token,'lease_expired','lease_expired') ON CONFLICT DO NOTHING;
              SELECT LEAST(retry_max_seconds,retry_base_seconds*power(2,LEAST(j.attempts-1,16)))::int INTO delay_seconds FROM game.shooter_verification_scheduler WHERE singleton;
              UPDATE game.shooter_verification_job SET state=CASE WHEN attempts>=max_attempts+recovery_budget THEN 'quarantined' ELSE 'retry_wait' END,
                lease_owner=NULL,lease_until=NULL,attempt_deadline=NULL,next_attempt_at=t+make_interval(secs=>delay_seconds),last_error='lease_expired',updated_at=t WHERE job_id=j.job_id;
              IF j.attempts>=j.max_attempts+j.recovery_budget THEN UPDATE game.shooter_verification_run SET lifecycle=CASE WHEN lifecycle IN('open','sealed','quarantined') THEN 'quarantined' ELSE lifecycle END,
                operational_reason='attempts_exhausted',updated_at=t WHERE run_id=r.run_id; END IF;
              did:=did+1;
            END LOOP;
            ack:=jsonb_build_object('state','reaped','count',did);
          ELSE
            IF operation='requeue' THEN
              IF body-ARRAY['jobId','expectedRevision','expectedTick','extraAttempts']<>'{}'::jsonb OR NOT(body?&ARRAY['jobId','expectedRevision','expectedTick','extraAttempts']) THEN RETURN jsonb_build_object('state','invalid','reason','malformed'); END IF;
              SELECT run_id INTO target FROM game.shooter_verification_job WHERE job_id=(body->>'jobId')::uuid;
            ELSE target:=body->>'runId'; END IF;
            IF operation='retire' THEN
              PERFORM 1 FROM game.shooter_verification_admission WHERE singleton FOR UPDATE;
              PERFORM 1 FROM game.shooter_verification_admission_account WHERE user_id=(SELECT user_id FROM game.shooter_verification_run WHERE run_id=target) FOR UPDATE;
            END IF;
            PERFORM 1 FROM game.shooter_verification_scheduler WHERE singleton FOR UPDATE;
            PERFORM 1 FROM game.shooter_verification_scheduler_account WHERE user_id=(SELECT user_id FROM game.shooter_verification_run WHERE run_id=target) FOR UPDATE;
            SELECT * INTO r FROM game.shooter_verification_run WHERE run_id=target FOR UPDATE;t:=clock_timestamp();
            IF NOT FOUND THEN RETURN jsonb_build_object('state','invalid','reason','unknown_run'); END IF;
            IF (body->>'expectedRevision')::bigint IS DISTINCT FROM r.revision THEN RETURN jsonb_build_object('state','pending_retryable','reason','revision_conflict'); END IF;
            IF operation='requeue' THEN
              SELECT * INTO j FROM game.shooter_verification_job WHERE job_id=(body->>'jobId')::uuid FOR UPDATE;extra:=(body->>'extraAttempts')::int;
              IF j.state<>'quarantined' OR r.lifecycle='invalid' OR j.expected_revision<>r.revision OR j.continuation_tick<>r.verified_tick
                OR (body->>'expectedTick')::int IS DISTINCT FROM r.verified_tick OR r.verified_tick>=j.tick_end THEN
                RETURN jsonb_build_object('state','pending_retryable','reason','predecessor_conflict'); END IF;
              IF extra NOT BETWEEN 1 AND 8 OR j.recovery_grants>=4 OR j.recovery_budget+extra>32 THEN RETURN jsonb_build_object('state','pending_retryable','reason','recovery_budget_exhausted'); END IF;
              IF r.checkpoint_json IS NOT NULL AND (r.checkpoint_sha256 IS DISTINCT FROM encode(sha256(convert_to(r.checkpoint_json::text,'UTF8')),'hex')
                OR NOT EXISTS(SELECT 1 FROM game.shooter_verification_attempt_result a JOIN game.shooter_verification_job x USING(job_id) WHERE x.run_id=r.run_id AND a.result_revision=r.revision AND a.checkpoint_sha256=r.checkpoint_sha256 AND a.acknowledgment IS NOT NULL)) THEN RETURN jsonb_build_object('state','pending_retryable','reason','checkpoint_unavailable'); END IF;
              INSERT INTO game.shooter_verification_recovery_grant(job_id,grant_number,extra_attempts,budget_after,attempts_at_grant,fence_at_grant,revision_at_grant,audit_id,granted_at)
                VALUES(j.job_id,j.recovery_grants+1,extra,j.recovery_budget+extra,j.attempts,j.fencing_token,r.revision,aid,t);
              UPDATE game.shooter_verification_job SET recovery_budget=recovery_budget+extra,recovery_grants=recovery_grants+1,state='ready',next_attempt_at=t,last_error=NULL,updated_at=t WHERE job_id=j.job_id;
              UPDATE game.shooter_verification_run SET lifecycle=CASE WHEN lifecycle IN('open','sealed','quarantined') THEN CASE WHEN upload_deadline<=t OR admission_closed_reason IS NOT NULL OR session_invalidated_reason IS NOT NULL THEN 'expired' ELSE 'sealed' END ELSE lifecycle END,
                sealed_sequence=COALESCE(sealed_sequence,accepted_sequence),sealed_tick=COALESCE(sealed_tick,accepted_tick),operational_reason=NULL,updated_at=t WHERE run_id=r.run_id;
              ack:=jsonb_build_object('state','requeued','jobId',j.job_id,'runId',r.run_id,'attempts',j.attempts,'fence',j.fencing_token,'originalMaxAttempts',j.max_attempts,'recoveryBudget',j.recovery_budget+extra,'grantNumber',j.recovery_grants+1);
            ELSIF operation='certify' THEN
              IF body-ARRAY['runId','expectedRevision','checkpointSha256','backupId','backupSha256','restoreReceiptSha256']<>'{}'::jsonb OR NOT(body?&ARRAY['runId','expectedRevision','checkpointSha256','backupId','backupSha256','restoreReceiptSha256']) THEN RETURN jsonb_build_object('state','invalid','reason','malformed'); END IF;
              IF r.checkpoint_json IS NULL OR r.verified_tick<1 OR body->>'checkpointSha256' IS DISTINCT FROM r.checkpoint_sha256
                OR r.checkpoint_sha256 IS DISTINCT FROM encode(sha256(convert_to(r.checkpoint_json::text,'UTF8')),'hex')
                OR NOT EXISTS(SELECT 1 FROM game.shooter_verification_attempt_result a JOIN game.shooter_verification_job x USING(job_id)
                  WHERE x.run_id=r.run_id AND a.result_revision=r.revision AND a.checkpoint_sha256=r.checkpoint_sha256 AND a.state IN('partial','completed') AND a.acknowledgment IS NOT NULL) THEN
                RETURN jsonb_build_object('state','pending_retryable','reason','unproven_checkpoint'); END IF;
              pid:=gen_random_uuid();
              INSERT INTO game.shooter_verification_restore_proof(proof_id,audit_id,run_id,revision,verified_tick,checkpoint_sha256,artifact_sha256,source_commit,backup_id,backup_sha256,restore_receipt_sha256,certified_at)
                VALUES(pid,aid,r.run_id,r.revision,r.verified_tick,r.checkpoint_sha256,r.artifact_sha256,r.source_commit,body->>'backupId',body->>'backupSha256',body->>'restoreReceiptSha256',t);
              ack:=jsonb_build_object('state','certified','proofId',pid,'runId',r.run_id,'revision',r.revision,'verifiedTick',r.verified_tick,'checkpointSha256',r.checkpoint_sha256);
            ELSE
              IF body-ARRAY['runId','sequence','expectedRevision','proofId']<>'{}'::jsonb OR NOT(body?&ARRAY['runId','sequence','expectedRevision','proofId']) THEN RETURN jsonb_build_object('state','invalid','reason','malformed'); END IF;
              SELECT * INTO b FROM game.shooter_verification_batch WHERE run_id=r.run_id AND sequence=(body->>'sequence')::int FOR UPDATE;
              IF NOT FOUND THEN RETURN jsonb_build_object('state','invalid','reason','unknown_batch'); END IF;
              SELECT * INTO evidence FROM game.shooter_verification_payload_retirement WHERE run_id=r.run_id AND sequence=b.sequence;
              IF FOUND THEN ack:=evidence.acknowledgment;
              ELSE
                SELECT * INTO proof FROM game.shooter_verification_restore_proof WHERE proof_id=(body->>'proofId')::uuid;
                IF NOT FOUND OR proof.run_id<>r.run_id OR proof.artifact_sha256<>r.artifact_sha256 OR proof.source_commit<>r.source_commit
                  OR proof.revision>r.revision OR proof.verified_tick<b.tick0+b.frame_count OR r.verified_tick<b.tick0+b.frame_count
                  OR b.accepted_at+make_interval(secs=>cfg.minimum_retention_seconds)>t OR r.checkpoint_json IS NULL
                  OR r.checkpoint_sha256 IS DISTINCT FROM encode(sha256(convert_to(r.checkpoint_json::text,'UTF8')),'hex')
                  OR NOT EXISTS(SELECT 1 FROM game.shooter_verification_attempt_result current_proof JOIN game.shooter_verification_job current_job USING(job_id)
                    WHERE current_job.run_id=r.run_id AND current_proof.result_revision=r.revision AND current_proof.checkpoint_sha256=r.checkpoint_sha256 AND current_proof.acknowledgment IS NOT NULL)
                  OR NOT EXISTS(SELECT 1 FROM game.shooter_verification_attempt_result a JOIN game.shooter_verification_job x USING(job_id)
                    WHERE x.run_id=r.run_id AND x.sequence_from=b.sequence AND x.sequence_to=b.sequence AND x.tick_end=b.tick0+b.frame_count
                      AND a.state='completed' AND a.resolved_tick=b.tick0+b.frame_count AND a.checkpoint_sha256 IS NOT NULL AND a.acknowledgment IS NOT NULL) THEN
                  RETURN jsonb_build_object('state','pending_retryable','reason','retention_proof_required'); END IF;
                ack:=jsonb_build_object('state','payload_retired','runId',r.run_id,'sequence',b.sequence,'frameBytes',b.encoded_bytes,'actionBytes',octet_length(b.actions::text),'proofId',proof.proof_id);
                INSERT INTO game.shooter_verification_payload_retirement(run_id,sequence,proof_id,audit_id,request_sha256,frame_bytes,action_bytes,retired_at,acknowledgment)
                  VALUES(r.run_id,b.sequence,proof.proof_id,aid,b.request_sha256,b.encoded_bytes,octet_length(b.actions::text),t,ack);
                UPDATE game.shooter_verification_batch SET frames=NULL,actions=NULL,payload_retired_at=t WHERE run_id=r.run_id AND sequence=b.sequence;
                UPDATE game.shooter_verification_admission SET retained_bytes=retained_bytes-b.encoded_bytes,retired_frame_bytes=retired_frame_bytes+b.encoded_bytes,
                  retained_action_payload_bytes=retained_action_payload_bytes-octet_length(b.actions::text) WHERE singleton;
                UPDATE game.shooter_verification_admission_account SET retained_bytes=retained_bytes-b.encoded_bytes,retired_frame_bytes=retired_frame_bytes+b.encoded_bytes,
                  retained_action_payload_bytes=retained_action_payload_bytes-octet_length(b.actions::text) WHERE user_id=r.user_id;
              END IF;
            END IF;
          END IF;
          IF principal.expires_at<=clock_timestamp() OR principal.not_before>clock_timestamp() THEN RAISE EXCEPTION 'operator_auth_expired'; END IF;
          INSERT INTO game.shooter_verification_operator_audit(audit_id,operator_id,account_id,key_id,request_id,operation,request_sha256,acknowledgment,recorded_at)
            VALUES(aid,op_id,actor,key,rid,operation,digest,ack,clock_timestamp());
          UPDATE game.shooter_verification_retention_config SET retained_operations=retained_operations+1,reserved_audit_bytes=reserved_audit_bytes+65536 WHERE singleton;
          UPDATE game.shooter_verification_operator_usage SET retained_operations=retained_operations+1,reserved_audit_bytes=reserved_audit_bytes+65536 WHERE operator_id=op_id;
          RETURN ack;
        EXCEPTION WHEN OTHERS THEN
          IF SQLERRM='operator_auth_expired' THEN RETURN jsonb_build_object('state','authorization_denied','reason','operator_authorization'); END IF;
          RETURN jsonb_build_object('state','pending_retryable','reason','operator_unavailable');
        END;
      END; $fn$`,
  ],
});

HubSchema.register({
  id: "0058_shooter_verification_observations",
  statements: [
    `CREATE UNIQUE INDEX IF NOT EXISTS shooter_verification_receipt_proof_reference ON game.shooter_verification_gateway_receipt(worker_id,request_id,operation,request_sha256)`,
    `CREATE TABLE IF NOT EXISTS game.shooter_verification_payment_work (
    worker_id text NOT NULL,run_id text NOT NULL REFERENCES game.shooter_verification_run(run_id),terminal_revision bigint NOT NULL CHECK(terminal_revision>0),
    request_id text NOT NULL,operation text NOT NULL DEFAULT 'result' CHECK(operation='result'),request_sha256 text NOT NULL,created_at timestamptz NOT NULL,ready boolean NOT NULL,
    PRIMARY KEY(worker_id,run_id,terminal_revision),
    FOREIGN KEY(worker_id,request_id,operation,request_sha256) REFERENCES game.shooter_verification_gateway_receipt(worker_id,request_id,operation,request_sha256)
  )`,
    `CREATE INDEX IF NOT EXISTS shooter_verification_payment_work_ready ON game.shooter_verification_payment_work(worker_id,created_at,request_id) WHERE ready`,
    `CREATE INDEX IF NOT EXISTS shooter_verification_payment_work_run ON game.shooter_verification_payment_work(run_id)`,
    `CREATE INDEX IF NOT EXISTS shooter_verification_payment_work_pending_run ON game.shooter_verification_payment_work(run_id) WHERE ready`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_index_payment_proof() RETURNS trigger LANGUAGE plpgsql AS $fn$
   DECLARE r game.shooter_verification_run%ROWTYPE;
   BEGIN
     IF NEW.operation<>'result' OR NEW.acknowledgment->>'state' IS DISTINCT FROM 'terminal_verified'
       OR COALESCE(NEW.acknowledgment->>'terminalRevision','')!~'^[1-9][0-9]{0,15}$' THEN RETURN NEW;END IF;
     SELECT * INTO r FROM game.shooter_verification_run WHERE run_id=NEW.acknowledgment->>'runId';
     IF NOT FOUND OR r.terminal_revision IS DISTINCT FROM (NEW.acknowledgment->>'terminalRevision')::bigint THEN RETURN NEW;END IF;
     INSERT INTO game.shooter_verification_payment_work(worker_id,run_id,terminal_revision,request_id,operation,request_sha256,created_at,ready)
       VALUES(NEW.worker_id,r.run_id,r.terminal_revision,NEW.request_id,'result',NEW.request_sha256,NEW.created_at,
         COALESCE(r.payment_state='pending' AND r.lifecycle='terminal' AND r.verified_tick=r.terminal_accepted_tick,false))
       ON CONFLICT(worker_id,run_id,terminal_revision) DO NOTHING;
     RETURN NEW;
   END;$fn$`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_refresh_payment_work() RETURNS trigger LANGUAGE plpgsql AS $fn$
   BEGIN
     -- Caller already holds run before touching its derived pointer rows. Reads
     -- never lock a pointer before invoking0055 settlement.
     UPDATE game.shooter_verification_payment_work SET ready=COALESCE(NEW.payment_state='pending' AND NEW.lifecycle='terminal'
       AND NEW.verified_tick=NEW.terminal_accepted_tick AND terminal_revision=NEW.terminal_revision,false) WHERE run_id=NEW.run_id;
     RETURN NEW;
   END;$fn$`,
    `DO $triggers$ BEGIN
    IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='game.shooter_verification_gateway_receipt'::regclass AND tgname='shooter_verification_index_payment_proof') THEN
      CREATE TRIGGER shooter_verification_index_payment_proof AFTER INSERT ON game.shooter_verification_gateway_receipt FOR EACH ROW EXECUTE FUNCTION game.shooter_verification_index_payment_proof();END IF;
    IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='game.shooter_verification_run'::regclass AND tgname='shooter_verification_refresh_payment_work') THEN
      CREATE TRIGGER shooter_verification_refresh_payment_work AFTER UPDATE OF payment_state,verified_tick,terminal_accepted_tick,terminal_revision,lifecycle ON game.shooter_verification_run FOR EACH ROW EXECUTE FUNCTION game.shooter_verification_refresh_payment_work();END IF;
   END;$triggers$`,
    `INSERT INTO game.shooter_verification_payment_work(worker_id,run_id,terminal_revision,request_id,operation,request_sha256,created_at,ready)
   SELECT DISTINCT ON(p.worker_id,r.run_id,r.terminal_revision) p.worker_id,r.run_id,r.terminal_revision,p.request_id,'result',p.request_sha256,p.created_at,
     COALESCE(r.lifecycle='terminal' AND r.verified_tick=r.terminal_accepted_tick,false)
   FROM game.shooter_verification_gateway_receipt p JOIN game.shooter_verification_run r ON r.run_id=p.acknowledgment->>'runId'
   WHERE p.operation='result' AND p.acknowledgment->>'state'='terminal_verified' AND r.payment_state='pending'
     AND p.acknowledgment->>'terminalRevision'=r.terminal_revision::text
   ORDER BY p.worker_id,r.run_id,r.terminal_revision,p.created_at,p.request_id ON CONFLICT DO NOTHING`,
    `CREATE INDEX IF NOT EXISTS shooter_verification_ops_pending ON game.shooter_verification_run(issued_at,run_id) WHERE lifecycle IN ('open','sealed','expired','terminal') AND verified_tick<accepted_tick`,
    `CREATE INDEX IF NOT EXISTS shooter_verification_ops_payment ON game.shooter_verification_run(issued_at,run_id) WHERE payment_state='pending'`,
    `CREATE INDEX IF NOT EXISTS shooter_verification_ops_quarantined ON game.shooter_verification_job(run_id) WHERE state='quarantined'`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_read_authorize(a uuid,w text,k text,h text,permission text)
   RETURNS jsonb LANGUAGE plpgsql AS $fn$ DECLARE p game.shooter_verification_principal%ROWTYPE; cfg game.shooter_verification_gateway%ROWTYPE;t timestamptz;
   BEGIN
     SELECT * INTO p FROM game.shooter_verification_principal WHERE account_id=a AND worker_id=w AND key_id=k FOR SHARE;
     IF NOT FOUND THEN RETURN jsonb_build_object('authorized',false);END IF;
     SELECT * INTO cfg FROM game.shooter_verification_gateway WHERE singleton FOR SHARE;t:=clock_timestamp();
     IF cfg.singleton IS NULL OR NOT cfg.enabled OR p.revoked_at IS NOT NULL OR p.not_before>t OR p.expires_at<=t
       OR NOT permission=ANY(p.scopes) OR NOT game.shooter_verification_hash_equal(p.token_sha256,h) THEN RETURN jsonb_build_object('authorized',false);END IF;
     RETURN jsonb_build_object('authorized',true,'authExpiresAt',p.expires_at,'authNotBefore',p.not_before,
       'canExecute',ARRAY['claim','renew','retry','result']::text[]<@p.scopes);
   END;$fn$`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_worker_maintenance(a uuid,w text,k text,h text)
   RETURNS jsonb LANGUAGE plpgsql AS $fn$ DECLARE auth jsonb;touched integer;
   BEGIN
     auth:=game.shooter_verification_read_authorize(a,w,k,h,'claim');
     IF NOT (auth->>'authorized')::boolean THEN RETURN jsonb_build_object('state','authorization_denied','reason','unauthorized');END IF;
     BEGIN
       touched:=game.shooter_verification_reap(NULL);
       IF (auth->>'authExpiresAt')::timestamptz<=clock_timestamp() OR (auth->>'authNotBefore')::timestamptz>clock_timestamp() THEN RAISE EXCEPTION 'worker_maintenance_expired';END IF;
       RETURN jsonb_build_object('state','maintained','touched',touched);
     EXCEPTION WHEN OTHERS THEN
       IF (auth->>'authExpiresAt')::timestamptz<=clock_timestamp() OR (auth->>'authNotBefore')::timestamptz>clock_timestamp() THEN RETURN jsonb_build_object('state','authorization_denied','reason','unauthorized');END IF;
       RETURN jsonb_build_object('state','pending_retryable','reason','maintenance_unavailable');
     END;
   EXCEPTION WHEN OTHERS THEN RETURN jsonb_build_object('state','pending_retryable','reason','maintenance_unavailable');END;$fn$`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_pending_proofs(a uuid,w text,k text,h text,after_at timestamptz DEFAULT NULL,after_rid text DEFAULT NULL)
   RETURNS jsonb LANGUAGE plpgsql AS $fn$ DECLARE auth jsonb;answer jsonb;
   BEGIN
     auth:=game.shooter_verification_read_authorize(a,w,k,h,'result');
     IF NOT (auth->>'authorized')::boolean THEN RETURN jsonb_build_object('state','authorization_denied','reason','unauthorized');END IF;
     IF (after_at IS NULL)<>(after_rid IS NULL) OR after_rid IS NOT NULL AND after_rid!~'^[A-Za-z0-9_.:@|-]{1,80}$' THEN RETURN jsonb_build_object('state','authorization_denied','reason','unauthorized');END IF;
     WITH refs AS MATERIALIZED(SELECT request_id,request_sha256,created_at FROM game.shooter_verification_payment_work WHERE worker_id=w AND ready AND (after_at IS NULL OR (created_at,request_id)>(after_at,after_rid)) ORDER BY created_at,request_id LIMIT 5),
       page AS(SELECT * FROM refs ORDER BY created_at,request_id LIMIT 4)
     SELECT jsonb_build_object('state','pending_proofs','asOf',clock_timestamp(),'truncated',(SELECT count(*)>4 FROM refs),
       'nextCursor',(SELECT jsonb_build_object('afterCreatedAt',to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'afterRequestId',request_id) FROM page ORDER BY created_at DESC,request_id DESC LIMIT 1),
       'references',COALESCE((SELECT jsonb_agg(jsonb_build_object('resultRequestId',request_id,'requestSha256',request_sha256,'createdAt',to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) ORDER BY created_at,request_id) FROM page),'[]'::jsonb)) INTO answer;
     IF (auth->>'authExpiresAt')::timestamptz<=clock_timestamp() OR (auth->>'authNotBefore')::timestamptz>clock_timestamp() THEN RETURN jsonb_build_object('state','authorization_denied','reason','unauthorized');END IF;
     RETURN answer;
   EXCEPTION WHEN OTHERS THEN RETURN jsonb_build_object('state','pending_retryable','reason','observations_unavailable');END;$fn$`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_worker_receipt(a uuid,w text,k text,h text,operation text,rid text,digest text)
   RETURNS jsonb LANGUAGE plpgsql AS $fn$ DECLARE auth jsonb;r game.shooter_verification_gateway_receipt%ROWTYPE;
   BEGIN
     IF operation IS NULL OR operation NOT IN ('claim','renew','retry','result') OR rid IS NULL OR rid!~'^[A-Za-z0-9_.:@|-]{1,80}$' OR digest IS NULL OR digest!~'^[0-9a-f]{64}$' THEN RETURN jsonb_build_object('state','authorization_denied','reason','unauthorized');END IF;
     auth:=game.shooter_verification_read_authorize(a,w,k,h,operation);
     IF NOT (auth->>'authorized')::boolean THEN RETURN jsonb_build_object('state','authorization_denied','reason','unauthorized');END IF;
     SELECT * INTO r FROM game.shooter_verification_gateway_receipt WHERE worker_id=w AND request_id=rid;
     IF (auth->>'authExpiresAt')::timestamptz<=clock_timestamp() OR (auth->>'authNotBefore')::timestamptz>clock_timestamp() THEN RETURN jsonb_build_object('state','authorization_denied','reason','unauthorized');END IF;
     IF r.request_id IS NULL THEN RETURN jsonb_build_object('state','receipt_missing');END IF;
     IF r.operation<>operation OR r.request_sha256<>digest THEN RETURN jsonb_build_object('state','receipt_conflict');END IF;
     RETURN jsonb_build_object('state','receipt_found','acknowledgment',r.acknowledgment);
   EXCEPTION WHEN OTHERS THEN RETURN jsonb_build_object('state','pending_retryable','reason','observations_unavailable');END;$fn$`,
    `CREATE OR REPLACE FUNCTION game.shooter_verification_worker_metrics(a uuid,w text,k text,h text)
   RETURNS jsonb LANGUAGE plpgsql AS $fn$ DECLARE auth jsonb;c game.shooter_verification_scheduler%ROWTYPE;t timestamptz;started timestamptz;answer jsonb;
   BEGIN
     started:=clock_timestamp();auth:=game.shooter_verification_read_authorize(a,w,k,h,'claim');
     IF NOT (auth->>'authorized')::boolean THEN RETURN jsonb_build_object('state','authorization_denied','reason','unauthorized');END IF;
     SELECT * INTO c FROM game.shooter_verification_scheduler WHERE singleton;t:=clock_timestamp();
     WITH leases AS MATERIALIZED(SELECT j.run_id,r.user_id FROM game.shooter_verification_job j JOIN game.shooter_verification_run r USING(run_id)
       WHERE j.state='leased' AND j.lease_until>t ORDER BY j.lease_until,j.run_id LIMIT 10001),
     per_account AS(SELECT user_id,count(*) n FROM leases GROUP BY user_id),
     candidates AS MATERIALIZED(SELECT r.* FROM game.shooter_verification_run r WHERE r.lifecycle IN ('open','sealed','expired','terminal') AND r.verified_tick<r.accepted_tick ORDER BY r.issued_at,r.run_id LIMIT 1001),
     sample AS MATERIALIZED(SELECT * FROM candidates ORDER BY issued_at,run_id LIMIT 1000),
     orphans AS MATERIALIZED(SELECT DISTINCT run_id FROM game.shooter_verification_payment_work WHERE ready ORDER BY run_id LIMIT 1001),
     pending AS MATERIALIZED(SELECT run_id FROM game.shooter_verification_run WHERE payment_state='pending' ORDER BY issued_at,run_id LIMIT 1001)
     SELECT jsonb_build_object('state','observed','asOf',t,'authExpiresAt',auth->'authExpiresAt','canExecute',auth->'canExecute',
       'writerReady',EXISTS(SELECT 1 FROM game.schema_migrations WHERE id='0054_shooter_verification_commit'),
       'settlementReady',EXISTS(SELECT 1 FROM game.schema_migrations WHERE id='0055_shooter_verification_settlement'),
       'eligible',COALESCE(c.claims_enabled,false) AND (SELECT count(*) FROM leases)<COALESCE(c.max_leased,0) AND EXISTS(
         SELECT 1 FROM sample r LEFT JOIN per_account aa USING(user_id) WHERE COALESCE(aa.n,0)<COALESCE(c.max_account_leased,0)
         AND NOT EXISTS(SELECT 1 FROM game.shooter_verification_job j WHERE j.run_id=r.run_id AND j.state='quarantined')
         AND NOT EXISTS(SELECT 1 FROM game.shooter_verification_job j WHERE j.run_id=r.run_id AND j.state IN ('ready','leased','retry_wait')
           AND (j.state='leased' AND j.lease_until>t OR j.state='retry_wait' AND j.next_attempt_at>t))),
       'eligibilityUnknown',COALESCE(c.claims_enabled,false) AND (SELECT count(*) FROM leases)<COALESCE(c.max_leased,0) AND (SELECT count(*)>1000 FROM candidates),
       'queueDepth',(SELECT count(*) FROM sample),'queueTruncated',(SELECT count(*)>1000 FROM candidates),
       'oldestQueueAgeMs',COALESCE((SELECT GREATEST(0,floor(extract(epoch FROM(t-min(b.accepted_at)))*1000)) FROM sample r
         JOIN LATERAL(SELECT accepted_at FROM game.shooter_verification_batch WHERE run_id=r.run_id AND tick0<=r.verified_tick AND tick0+frame_count>r.verified_tick ORDER BY tick0 DESC LIMIT 1)b ON true),0),
       'acceptedVerifiedLagTicks',COALESCE((SELECT sum(accepted_tick-verified_tick) FROM sample),0),'lagTruncated',(SELECT count(*)>1000 FROM candidates),
       'paymentPending',(SELECT LEAST(count(*),1000) FROM pending),'paymentTruncated',(SELECT count(*)>1000 FROM pending),'approximate',true,
       'orphanPending',(SELECT count(*) FROM(SELECT * FROM orphans LIMIT 1000) o WHERE NOT EXISTS(SELECT 1 FROM game.shooter_verification_payment_work x JOIN game.shooter_verification_principal p USING(worker_id) WHERE x.run_id=o.run_id AND x.ready AND p.revoked_at IS NULL AND p.not_before<=t AND p.expires_at>t AND 'result'=ANY(p.scopes))),
       'orphanTruncated',(SELECT count(*)>1000 FROM orphans),'onlineMatchLatencyMs',NULL,'onlineMatchLatencyObserved',false)
     INTO answer;
     IF (auth->>'authExpiresAt')::timestamptz<=clock_timestamp() OR (auth->>'authNotBefore')::timestamptz>clock_timestamp() THEN RETURN jsonb_build_object('state','authorization_denied','reason','unauthorized');END IF;
     RETURN answer||jsonb_build_object('opsDbWallMs',GREATEST(0,extract(epoch FROM(clock_timestamp()-started))*1000));
   EXCEPTION WHEN OTHERS THEN RETURN jsonb_build_object('state','pending_retryable','reason','observations_unavailable');END;$fn$`,
  ],
});

HubSchema.register({
  id: "0065_shooter_campaign_fingerprint",
  statements: [
    `DO $fp$
    DECLARE src text;
    BEGIN
      src := pg_get_functiondef('game.settle_shooter_clear(uuid,uuid,text,text,date,text,text,bigint,integer,text,text)'::regprocedure);
      src := replace(src, 'cea1f88b', '73c6eb0f');
      IF position('cea1f88b' in src) > 0 OR position('73c6eb0f' in src) = 0 THEN
        RAISE EXCEPTION 'shooter_campaign_fingerprint_not_replaced';
      END IF;
      EXECUTE src;
    END;
    $fp$`,
  ],
});

HubSchema.register({
  id: "0066_shooter_campaign_artifact",
  statements: [
    `DO $art$
    DECLARE src text;
    BEGIN
      src := pg_get_functiondef('game.issue_shooter_verification_run(uuid,uuid,text,text,date,text,bigint,text)'::regprocedure);
      src := replace(src, 'cea1f88b', '73c6eb0f');
      src := replace(src, '05f7a0a245af921fc65a99588564175c19658e38', '2215995f40d999f31336815296e1e7b7726f932a');
      src := replace(src, '797029721efe6124b718d84349cd255cd52529d3105b2da1d33e97da8d734aa9', '4968fa64a1be5b74afbf6a788a8438234615996e7d3d82cf657edd8251ab6905');
      IF position('cea1f88b' in src) > 0 OR position('73c6eb0f' in src) = 0
        OR position('05f7a0a245af921fc65a99588564175c19658e38' in src) > 0
        OR position('2215995f40d999f31336815296e1e7b7726f932a' in src) = 0
        OR position('797029721efe6124b718d84349cd255cd52529d3105b2da1d33e97da8d734aa9' in src) > 0
        OR position('4968fa64a1be5b74afbf6a788a8438234615996e7d3d82cf657edd8251ab6905' in src) = 0 THEN
        RAISE EXCEPTION 'shooter_campaign_artifact_issue_not_replaced';
      END IF;
      EXECUTE src;

      src := pg_get_functiondef('game.shooter_verification_private_work(jsonb,text)'::regprocedure);
      src := replace(src, 'cea1f88b', '73c6eb0f');
      src := replace(src, '05f7a0a245af921fc65a99588564175c19658e38', '2215995f40d999f31336815296e1e7b7726f932a');
      src := replace(src, '797029721efe6124b718d84349cd255cd52529d3105b2da1d33e97da8d734aa9', '4968fa64a1be5b74afbf6a788a8438234615996e7d3d82cf657edd8251ab6905');
      IF position('cea1f88b' in src) > 0 OR position('73c6eb0f' in src) = 0
        OR position('05f7a0a245af921fc65a99588564175c19658e38' in src) > 0
        OR position('2215995f40d999f31336815296e1e7b7726f932a' in src) = 0
        OR position('797029721efe6124b718d84349cd255cd52529d3105b2da1d33e97da8d734aa9' in src) > 0
        OR position('4968fa64a1be5b74afbf6a788a8438234615996e7d3d82cf657edd8251ab6905' in src) = 0 THEN
        RAISE EXCEPTION 'shooter_campaign_artifact_work_not_replaced';
      END IF;
      EXECUTE src;

      src := pg_get_functiondef('game.settle_shooter_verified_result(uuid,text,text,text,text)'::regprocedure);
      src := replace(src, 'cea1f88b', '73c6eb0f');
      IF position('cea1f88b' in src) > 0 OR position('73c6eb0f' in src) = 0 THEN
        RAISE EXCEPTION 'shooter_campaign_artifact_settlement_not_replaced';
      END IF;
      EXECUTE src;
    END;
    $art$`,
  ],
});

HubSchema.register({
  id: "0067_shooter_campaign_bundle",
  statements: [
    `DO $art$
    DECLARE src text;
      note text := E'\\n        -- prior-campaign-bundle 2215995f40d999f31336815296e1e7b7726f932a 4968fa64a1be5b74afbf6a788a8438234615996e7d3d82cf657edd8251ab6905';
      issue_anchor text := 'PERFORM pg_advisory_xact_lock(hashtextextended(''shooter-issue:'' || u::text || '':'' || k,0));';
      work_anchor text := 'SELECT issuance_json::jsonb INTO issuance FROM game.shooter_run WHERE run_id=r.run_id AND user_id=r.user_id AND session_id=r.session_id;';
    BEGIN
      src := pg_get_functiondef('game.issue_shooter_verification_run(uuid,uuid,text,text,date,text,bigint,text)'::regprocedure);
      src := replace(src, note, '');
      src := replace(src, '2215995f40d999f31336815296e1e7b7726f932a', '7137f558846da4c552f6c21ef74756eb527c657d');
      src := replace(src, '4968fa64a1be5b74afbf6a788a8438234615996e7d3d82cf657edd8251ab6905', 'ae9ede47f2bdb4896820810888e62cca9eb3c9f6675052645dae0fb31518145b');
      IF position('2215995f40d999f31336815296e1e7b7726f932a' in src) > 0
        OR position('7137f558846da4c552f6c21ef74756eb527c657d' in src) = 0
        OR position('4968fa64a1be5b74afbf6a788a8438234615996e7d3d82cf657edd8251ab6905' in src) > 0
        OR position('ae9ede47f2bdb4896820810888e62cca9eb3c9f6675052645dae0fb31518145b' in src) = 0
        OR position(issue_anchor in src) = 0 THEN
        RAISE EXCEPTION 'shooter_campaign_bundle_issue_not_replaced';
      END IF;
      src := replace(src, issue_anchor, issue_anchor || note);
      IF position(note in src) = 0 OR position('2215995f40d999f31336815296e1e7b7726f932a' in replace(src, note, '')) > 0
        OR position('7137f558846da4c552f6c21ef74756eb527c657d' in src) = 0 THEN
        RAISE EXCEPTION 'shooter_campaign_bundle_issue_replay_note_missing';
      END IF;
      EXECUTE src;

      src := pg_get_functiondef('game.shooter_verification_private_work(jsonb,text)'::regprocedure);
      src := replace(src, note, '');
      src := replace(src, '2215995f40d999f31336815296e1e7b7726f932a', '7137f558846da4c552f6c21ef74756eb527c657d');
      src := replace(src, '4968fa64a1be5b74afbf6a788a8438234615996e7d3d82cf657edd8251ab6905', 'ae9ede47f2bdb4896820810888e62cca9eb3c9f6675052645dae0fb31518145b');
      IF position('2215995f40d999f31336815296e1e7b7726f932a' in src) > 0
        OR position('7137f558846da4c552f6c21ef74756eb527c657d' in src) = 0
        OR position('4968fa64a1be5b74afbf6a788a8438234615996e7d3d82cf657edd8251ab6905' in src) > 0
        OR position('ae9ede47f2bdb4896820810888e62cca9eb3c9f6675052645dae0fb31518145b' in src) = 0
        OR position(work_anchor in src) = 0 THEN
        RAISE EXCEPTION 'shooter_campaign_bundle_work_not_replaced';
      END IF;
      src := replace(src, work_anchor, work_anchor || note);
      IF position(note in src) = 0 OR position('2215995f40d999f31336815296e1e7b7726f932a' in replace(src, note, '')) > 0
        OR position('7137f558846da4c552f6c21ef74756eb527c657d' in src) = 0 THEN
        RAISE EXCEPTION 'shooter_campaign_bundle_work_replay_note_missing';
      END IF;
      EXECUTE src;
    END;
    $art$`,
  ],
});

HubSchema.register({
  id: "0068_shooter_campaign_allowlist",
  statements: [
    `DO $art$
    DECLARE src text;
      note text := E'\\n        -- prior-campaign-bundle 7137f558846da4c552f6c21ef74756eb527c657d ae9ede47f2bdb4896820810888e62cca9eb3c9f6675052645dae0fb31518145b';
      issue_anchor text := 'PERFORM pg_advisory_xact_lock(hashtextextended(''shooter-issue:'' || u::text || '':'' || k,0));';
      work_anchor text := 'SELECT issuance_json::jsonb INTO issuance FROM game.shooter_run WHERE run_id=r.run_id AND user_id=r.user_id AND session_id=r.session_id;';
    BEGIN
      src := pg_get_functiondef('game.issue_shooter_verification_run(uuid,uuid,text,text,date,text,bigint,text)'::regprocedure);
      src := replace(src, note, '');
      src := replace(src, '7137f558846da4c552f6c21ef74756eb527c657d', '2608511e93b765aedfb8e9311266bb9e989170e8');
      src := replace(src, 'ae9ede47f2bdb4896820810888e62cca9eb3c9f6675052645dae0fb31518145b', '735b6da58d5fbd61c69862596a3a45c9062c5a15fc11575549803b8076c01e2b');
      IF position('7137f558846da4c552f6c21ef74756eb527c657d' in src) > 0
        OR position('2608511e93b765aedfb8e9311266bb9e989170e8' in src) = 0
        OR position('ae9ede47f2bdb4896820810888e62cca9eb3c9f6675052645dae0fb31518145b' in src) > 0
        OR position('735b6da58d5fbd61c69862596a3a45c9062c5a15fc11575549803b8076c01e2b' in src) = 0
        OR position(issue_anchor in src) = 0 THEN
        RAISE EXCEPTION 'shooter_campaign_allowlist_issue_not_replaced';
      END IF;
      src := replace(src, issue_anchor, issue_anchor || note);
      IF position(note in src) = 0 OR position('7137f558846da4c552f6c21ef74756eb527c657d' in replace(src, note, '')) > 0
        OR position('2608511e93b765aedfb8e9311266bb9e989170e8' in src) = 0 THEN
        RAISE EXCEPTION 'shooter_campaign_allowlist_issue_replay_note_missing';
      END IF;
      EXECUTE src;

      src := pg_get_functiondef('game.shooter_verification_private_work(jsonb,text)'::regprocedure);
      src := replace(src, note, '');
      src := replace(src, '7137f558846da4c552f6c21ef74756eb527c657d', '2608511e93b765aedfb8e9311266bb9e989170e8');
      src := replace(src, 'ae9ede47f2bdb4896820810888e62cca9eb3c9f6675052645dae0fb31518145b', '735b6da58d5fbd61c69862596a3a45c9062c5a15fc11575549803b8076c01e2b');
      IF position('7137f558846da4c552f6c21ef74756eb527c657d' in src) > 0
        OR position('2608511e93b765aedfb8e9311266bb9e989170e8' in src) = 0
        OR position('ae9ede47f2bdb4896820810888e62cca9eb3c9f6675052645dae0fb31518145b' in src) > 0
        OR position('735b6da58d5fbd61c69862596a3a45c9062c5a15fc11575549803b8076c01e2b' in src) = 0
        OR position(work_anchor in src) = 0 THEN
        RAISE EXCEPTION 'shooter_campaign_allowlist_work_not_replaced';
      END IF;
      src := replace(src, work_anchor, work_anchor || note);
      IF position(note in src) = 0 OR position('7137f558846da4c552f6c21ef74756eb527c657d' in replace(src, note, '')) > 0
        OR position('2608511e93b765aedfb8e9311266bb9e989170e8' in src) = 0 THEN
        RAISE EXCEPTION 'shooter_campaign_allowlist_work_replay_note_missing';
      END IF;
      EXECUTE src;
    END;
    $art$`,
  ],
});

HubSchema.register({
  id: "0069_shooter_campaign_level_bundle",
  statements: [
    `DO $art$
    DECLARE src text;
      note text := E'\\n        -- prior-campaign-bundle 2608511e93b765aedfb8e9311266bb9e989170e8 735b6da58d5fbd61c69862596a3a45c9062c5a15fc11575549803b8076c01e2b';
      issue_anchor text := 'PERFORM pg_advisory_xact_lock(hashtextextended(''shooter-issue:'' || u::text || '':'' || k,0));';
      work_anchor text := 'SELECT issuance_json::jsonb INTO issuance FROM game.shooter_run WHERE run_id=r.run_id AND user_id=r.user_id AND session_id=r.session_id;';
    BEGIN
      src := pg_get_functiondef('game.issue_shooter_verification_run(uuid,uuid,text,text,date,text,bigint,text)'::regprocedure);
      src := replace(src, note, '');
      src := replace(src, '2608511e93b765aedfb8e9311266bb9e989170e8', '7db4fc4f93333f3977da2159771a060f344b6ea0');
      src := replace(src, '735b6da58d5fbd61c69862596a3a45c9062c5a15fc11575549803b8076c01e2b', 'ab175aae2000991fae582e7c2ee0c1fea952488e89a6888b96eda9c7e0ee2e1e');
      IF position('2608511e93b765aedfb8e9311266bb9e989170e8' in src) > 0
        OR position('7db4fc4f93333f3977da2159771a060f344b6ea0' in src) = 0
        OR position('735b6da58d5fbd61c69862596a3a45c9062c5a15fc11575549803b8076c01e2b' in src) > 0
        OR position('ab175aae2000991fae582e7c2ee0c1fea952488e89a6888b96eda9c7e0ee2e1e' in src) = 0
        OR position(issue_anchor in src) = 0 THEN
        RAISE EXCEPTION 'shooter_campaign_level_bundle_issue_not_replaced';
      END IF;
      src := replace(src, issue_anchor, issue_anchor || note);
      IF position(note in src) = 0 OR position('2608511e93b765aedfb8e9311266bb9e989170e8' in replace(src, note, '')) > 0
        OR position('7db4fc4f93333f3977da2159771a060f344b6ea0' in src) = 0 THEN
        RAISE EXCEPTION 'shooter_campaign_level_bundle_issue_replay_note_missing';
      END IF;
      EXECUTE src;

      src := pg_get_functiondef('game.shooter_verification_private_work(jsonb,text)'::regprocedure);
      src := replace(src, note, '');
      src := replace(src, '2608511e93b765aedfb8e9311266bb9e989170e8', '7db4fc4f93333f3977da2159771a060f344b6ea0');
      src := replace(src, '735b6da58d5fbd61c69862596a3a45c9062c5a15fc11575549803b8076c01e2b', 'ab175aae2000991fae582e7c2ee0c1fea952488e89a6888b96eda9c7e0ee2e1e');
      IF position('2608511e93b765aedfb8e9311266bb9e989170e8' in src) > 0
        OR position('7db4fc4f93333f3977da2159771a060f344b6ea0' in src) = 0
        OR position('735b6da58d5fbd61c69862596a3a45c9062c5a15fc11575549803b8076c01e2b' in src) > 0
        OR position('ab175aae2000991fae582e7c2ee0c1fea952488e89a6888b96eda9c7e0ee2e1e' in src) = 0
        OR position(work_anchor in src) = 0 THEN
        RAISE EXCEPTION 'shooter_campaign_level_bundle_work_not_replaced';
      END IF;
      src := replace(src, work_anchor, work_anchor || note);
      IF position(note in src) = 0 OR position('2608511e93b765aedfb8e9311266bb9e989170e8' in replace(src, note, '')) > 0
        OR position('7db4fc4f93333f3977da2159771a060f344b6ea0' in src) = 0 THEN
        RAISE EXCEPTION 'shooter_campaign_level_bundle_work_replay_note_missing';
      END IF;
      EXECUTE src;
    END;
    $art$`,
  ],
});

HubSchema.register({
  id: "0070_shooter_campaign_later_levels",
  statements: [
    `DO $art$
    DECLARE src text;
      note text := E'\\n        -- prior-campaign-bundle 7db4fc4f93333f3977da2159771a060f344b6ea0 ab175aae2000991fae582e7c2ee0c1fea952488e89a6888b96eda9c7e0ee2e1e';
      issue_anchor text := 'PERFORM pg_advisory_xact_lock(hashtextextended(''shooter-issue:'' || u::text || '':'' || k,0));';
      work_anchor text := 'SELECT issuance_json::jsonb INTO issuance FROM game.shooter_run WHERE run_id=r.run_id AND user_id=r.user_id AND session_id=r.session_id;';
    BEGIN
      src := pg_get_functiondef('game.issue_shooter_verification_run(uuid,uuid,text,text,date,text,bigint,text)'::regprocedure);
      src := replace(src, note, '');
      src := replace(src, '7db4fc4f93333f3977da2159771a060f344b6ea0', '1fd01820e5f9f62fd549db09408261b7b6674c79');
      src := replace(src, 'ab175aae2000991fae582e7c2ee0c1fea952488e89a6888b96eda9c7e0ee2e1e', '7ba57e4214ce5b9b69dd00b78fd9cd36c6d08049bb0495cb9cf94faee0077f2e');
      IF position('7db4fc4f93333f3977da2159771a060f344b6ea0' in src) > 0
        OR position('1fd01820e5f9f62fd549db09408261b7b6674c79' in src) = 0
        OR position('ab175aae2000991fae582e7c2ee0c1fea952488e89a6888b96eda9c7e0ee2e1e' in src) > 0
        OR position('7ba57e4214ce5b9b69dd00b78fd9cd36c6d08049bb0495cb9cf94faee0077f2e' in src) = 0
        OR position(issue_anchor in src) = 0 THEN
        RAISE EXCEPTION 'shooter_campaign_later_levels_issue_not_replaced';
      END IF;
      src := replace(src, issue_anchor, issue_anchor || note);
      IF position(note in src) = 0 OR position('7db4fc4f93333f3977da2159771a060f344b6ea0' in replace(src, note, '')) > 0
        OR position('1fd01820e5f9f62fd549db09408261b7b6674c79' in src) = 0 THEN
        RAISE EXCEPTION 'shooter_campaign_later_levels_issue_replay_note_missing';
      END IF;
      EXECUTE src;

      src := pg_get_functiondef('game.shooter_verification_private_work(jsonb,text)'::regprocedure);
      src := replace(src, note, '');
      src := replace(src, '7db4fc4f93333f3977da2159771a060f344b6ea0', '1fd01820e5f9f62fd549db09408261b7b6674c79');
      src := replace(src, 'ab175aae2000991fae582e7c2ee0c1fea952488e89a6888b96eda9c7e0ee2e1e', '7ba57e4214ce5b9b69dd00b78fd9cd36c6d08049bb0495cb9cf94faee0077f2e');
      IF position('7db4fc4f93333f3977da2159771a060f344b6ea0' in src) > 0
        OR position('1fd01820e5f9f62fd549db09408261b7b6674c79' in src) = 0
        OR position('ab175aae2000991fae582e7c2ee0c1fea952488e89a6888b96eda9c7e0ee2e1e' in src) > 0
        OR position('7ba57e4214ce5b9b69dd00b78fd9cd36c6d08049bb0495cb9cf94faee0077f2e' in src) = 0
        OR position(work_anchor in src) = 0 THEN
        RAISE EXCEPTION 'shooter_campaign_later_levels_work_not_replaced';
      END IF;
      src := replace(src, work_anchor, work_anchor || note);
      IF position(note in src) = 0 OR position('7db4fc4f93333f3977da2159771a060f344b6ea0' in replace(src, note, '')) > 0
        OR position('1fd01820e5f9f62fd549db09408261b7b6674c79' in src) = 0 THEN
        RAISE EXCEPTION 'shooter_campaign_later_levels_work_replay_note_missing';
      END IF;
      EXECUTE src;
    END;
    $art$`,
  ],
});

HubSchema.register({
  id: "0076_shooter_campaign_boot_split",
  statements: [
    `DO $art$
    DECLARE src text;
      note text := E'\\n        -- prior-campaign-bundle 1fd01820e5f9f62fd549db09408261b7b6674c79 7ba57e4214ce5b9b69dd00b78fd9cd36c6d08049bb0495cb9cf94faee0077f2e';
      issue_anchor text := 'PERFORM pg_advisory_xact_lock(hashtextextended(''shooter-issue:'' || u::text || '':'' || k,0));';
      work_anchor text := 'SELECT issuance_json::jsonb INTO issuance FROM game.shooter_run WHERE run_id=r.run_id AND user_id=r.user_id AND session_id=r.session_id;';
    BEGIN
      src := pg_get_functiondef('game.issue_shooter_verification_run(uuid,uuid,text,text,date,text,bigint,text)'::regprocedure);
      src := replace(src, note, '');
      src := replace(src, '1fd01820e5f9f62fd549db09408261b7b6674c79', 'ccaa836dcfa1f93fc3bb2ee3c55e4209e9cf219d');
      src := replace(src, '7ba57e4214ce5b9b69dd00b78fd9cd36c6d08049bb0495cb9cf94faee0077f2e', 'bcfdba3eefe012accc6675faf233186d6588d55bf55a8600b5423ca2b0e46807');
      IF position('1fd01820e5f9f62fd549db09408261b7b6674c79' in src) > 0
        OR position('ccaa836dcfa1f93fc3bb2ee3c55e4209e9cf219d' in src) = 0
        OR position('7ba57e4214ce5b9b69dd00b78fd9cd36c6d08049bb0495cb9cf94faee0077f2e' in src) > 0
        OR position('bcfdba3eefe012accc6675faf233186d6588d55bf55a8600b5423ca2b0e46807' in src) = 0
        OR position(issue_anchor in src) = 0 THEN
        RAISE EXCEPTION 'shooter_campaign_boot_split_issue_not_replaced';
      END IF;
      src := replace(src, issue_anchor, issue_anchor || note);
      IF position(note in src) = 0 OR position('1fd01820e5f9f62fd549db09408261b7b6674c79' in replace(src, note, '')) > 0
        OR position('ccaa836dcfa1f93fc3bb2ee3c55e4209e9cf219d' in src) = 0 THEN
        RAISE EXCEPTION 'shooter_campaign_boot_split_issue_replay_note_missing';
      END IF;
      EXECUTE src;

      src := pg_get_functiondef('game.shooter_verification_private_work(jsonb,text)'::regprocedure);
      src := replace(src, note, '');
      src := replace(src, '1fd01820e5f9f62fd549db09408261b7b6674c79', 'ccaa836dcfa1f93fc3bb2ee3c55e4209e9cf219d');
      src := replace(src, '7ba57e4214ce5b9b69dd00b78fd9cd36c6d08049bb0495cb9cf94faee0077f2e', 'bcfdba3eefe012accc6675faf233186d6588d55bf55a8600b5423ca2b0e46807');
      IF position('1fd01820e5f9f62fd549db09408261b7b6674c79' in src) > 0
        OR position('ccaa836dcfa1f93fc3bb2ee3c55e4209e9cf219d' in src) = 0
        OR position('7ba57e4214ce5b9b69dd00b78fd9cd36c6d08049bb0495cb9cf94faee0077f2e' in src) > 0
        OR position('bcfdba3eefe012accc6675faf233186d6588d55bf55a8600b5423ca2b0e46807' in src) = 0
        OR position(work_anchor in src) = 0 THEN
        RAISE EXCEPTION 'shooter_campaign_boot_split_work_not_replaced';
      END IF;
      src := replace(src, work_anchor, work_anchor || note);
      IF position(note in src) = 0 OR position('1fd01820e5f9f62fd549db09408261b7b6674c79' in replace(src, note, '')) > 0
        OR position('ccaa836dcfa1f93fc3bb2ee3c55e4209e9cf219d' in src) = 0 THEN
        RAISE EXCEPTION 'shooter_campaign_boot_split_work_replay_note_missing';
      END IF;
      EXECUTE src;
    END;
    $art$`,
  ],
});

HubSchema.register({
  id: "0078_shooter_campaign_sidearms",
  statements: [
    `DO $art$
    DECLARE src text;
      note text := E'\\n        -- prior-campaign-bundle ccaa836dcfa1f93fc3bb2ee3c55e4209e9cf219d bcfdba3eefe012accc6675faf233186d6588d55bf55a8600b5423ca2b0e46807 fingerprint 73c6eb0f';
      fp_note text := E'\\n        -- prior-campaign-fingerprint 73c6eb0f';
      clear_note text := E'-- prior-campaign-fingerprint 73c6eb0f\\n      ';
      issue_anchor text := 'PERFORM pg_advisory_xact_lock(hashtextextended(''shooter-issue:'' || u::text || '':'' || k,0));';
      work_anchor text := 'SELECT issuance_json::jsonb INTO issuance FROM game.shooter_run WHERE run_id=r.run_id AND user_id=r.user_id AND session_id=r.session_id;';
      settle_anchor text := 'IF run.simulator_protocol<>1 OR run.upload_protocol<>2 OR run.checkpoint_schema<>2 OR run.economy_policy<>1';
      clear_anchor text := 'IF p_protocol IS DISTINCT FROM 1 OR p_fingerprint IS DISTINCT FROM ';
    BEGIN
      src := pg_get_functiondef('game.issue_shooter_verification_run(uuid,uuid,text,text,date,text,bigint,text)'::regprocedure);
      src := replace(src, note, '');
      src := replace(src, 'ccaa836dcfa1f93fc3bb2ee3c55e4209e9cf219d', 'fd97966869387a40c22c97a87075dc3431cd4b05');
      src := replace(src, 'bcfdba3eefe012accc6675faf233186d6588d55bf55a8600b5423ca2b0e46807', '63c650240469000451a4156de04c551ace92fc838e1d8497907a22d64a2281b3');
      src := replace(src, '73c6eb0f', 'dfb46fb6');
      IF position('ccaa836dcfa1f93fc3bb2ee3c55e4209e9cf219d' in src) > 0
        OR position('fd97966869387a40c22c97a87075dc3431cd4b05' in src) = 0
        OR position('bcfdba3eefe012accc6675faf233186d6588d55bf55a8600b5423ca2b0e46807' in src) > 0
        OR position('63c650240469000451a4156de04c551ace92fc838e1d8497907a22d64a2281b3' in src) = 0
        OR position('73c6eb0f' in src) > 0 OR position('dfb46fb6' in src) = 0
        OR position(issue_anchor in src) = 0 THEN
        RAISE EXCEPTION 'shooter_campaign_sidearms_issue_not_replaced';
      END IF;
      src := replace(src, issue_anchor, issue_anchor || note);
      IF position(note in src) = 0 OR position('ccaa836dcfa1f93fc3bb2ee3c55e4209e9cf219d' in replace(src, note, '')) > 0
        OR position('73c6eb0f' in replace(src, note, '')) > 0
        OR position('fd97966869387a40c22c97a87075dc3431cd4b05' in src) = 0 THEN
        RAISE EXCEPTION 'shooter_campaign_sidearms_issue_replay_note_missing';
      END IF;
      EXECUTE src;

      src := pg_get_functiondef('game.shooter_verification_private_work(jsonb,text)'::regprocedure);
      src := replace(src, note, '');
      src := replace(src, 'ccaa836dcfa1f93fc3bb2ee3c55e4209e9cf219d', 'fd97966869387a40c22c97a87075dc3431cd4b05');
      src := replace(src, 'bcfdba3eefe012accc6675faf233186d6588d55bf55a8600b5423ca2b0e46807', '63c650240469000451a4156de04c551ace92fc838e1d8497907a22d64a2281b3');
      src := replace(src, '73c6eb0f', 'dfb46fb6');
      IF position('ccaa836dcfa1f93fc3bb2ee3c55e4209e9cf219d' in src) > 0
        OR position('fd97966869387a40c22c97a87075dc3431cd4b05' in src) = 0
        OR position('bcfdba3eefe012accc6675faf233186d6588d55bf55a8600b5423ca2b0e46807' in src) > 0
        OR position('63c650240469000451a4156de04c551ace92fc838e1d8497907a22d64a2281b3' in src) = 0
        OR position('73c6eb0f' in src) > 0 OR position('dfb46fb6' in src) = 0
        OR position(work_anchor in src) = 0 THEN
        RAISE EXCEPTION 'shooter_campaign_sidearms_work_not_replaced';
      END IF;
      src := replace(src, work_anchor, work_anchor || note);
      IF position(note in src) = 0 OR position('ccaa836dcfa1f93fc3bb2ee3c55e4209e9cf219d' in replace(src, note, '')) > 0
        OR position('73c6eb0f' in replace(src, note, '')) > 0
        OR position('fd97966869387a40c22c97a87075dc3431cd4b05' in src) = 0 THEN
        RAISE EXCEPTION 'shooter_campaign_sidearms_work_replay_note_missing';
      END IF;
      EXECUTE src;

      src := pg_get_functiondef('game.settle_shooter_verified_result(uuid,text,text,text,text)'::regprocedure);
      src := replace(src, fp_note, '');
      src := replace(src, '73c6eb0f', 'dfb46fb6');
      IF position('73c6eb0f' in src) > 0 OR position('dfb46fb6' in src) = 0
        OR position(settle_anchor in src) = 0 THEN
        RAISE EXCEPTION 'shooter_campaign_sidearms_settlement_not_replaced';
      END IF;
      src := replace(src, settle_anchor, settle_anchor || fp_note);
      IF position(fp_note in src) = 0 OR position('73c6eb0f' in replace(src, fp_note, '')) > 0 THEN
        RAISE EXCEPTION 'shooter_campaign_sidearms_settlement_replay_note_missing';
      END IF;
      EXECUTE src;

      src := pg_get_functiondef('game.settle_shooter_clear(uuid,uuid,text,text,date,text,text,bigint,integer,text,text)'::regprocedure);
      src := replace(src, clear_note, '');
      src := replace(src, '73c6eb0f', 'dfb46fb6');
      IF position('73c6eb0f' in src) > 0 OR position('dfb46fb6' in src) = 0
        OR position(clear_anchor in src) = 0 THEN
        RAISE EXCEPTION 'shooter_campaign_sidearms_clear_not_replaced';
      END IF;
      src := replace(src, clear_anchor, clear_note || clear_anchor);
      IF position(clear_note in src) = 0 OR position('73c6eb0f' in replace(src, clear_note, '')) > 0 THEN
        RAISE EXCEPTION 'shooter_campaign_sidearms_clear_replay_note_missing';
      END IF;
      EXECUTE src;
    END;
    $art$`,
  ],
});

// Nothing can settle a Shooter wager any more, and no boot sweep refunds one. Every wager still held
// returns its 10-Ticket stakes to both players once, through the same refund function the boot sweep
// used. Applying it again changes nothing: a refunded wager is no longer held.
HubSchema.register({
  id: "0085_shooter_wager_refund",
  statements: [
    "SELECT game.shooter_wager_refund(match_id, 'server_shutdown') FROM game.shooter_wager WHERE status = 'held' ORDER BY match_id",
  ],
});
