// game.relic_for_event (0002_baseline) picks the relic rule for an event with `LIMIT 1` and no
// ORDER BY. Each event has one rule per boss today, so only one row can match, but a second
// matching rule (a catch-all beside a boss rule, or rules on different payload keys) would make
// the grant arbitrary. This keeps 0002's body and orders the pick: the rule with the most match
// keys first, then rule_key, then relic_id. No rule or stored row changes.
// Statements are plain template literals: the migration checksum reader rejects concatenation.
HubSchema.register({
  id: "0087_relic_rule_order",
  statements: [
    `CREATE OR REPLACE FUNCTION game.relic_for_event(p_game text, p_event text, p_data jsonb)
     RETURNS text LANGUAGE plpgsql STABLE AS $fn$
     DECLARE
       v_relic text;
     BEGIN
       IF p_event = 'ready' THEN
         RETURN NULL;
       END IF;
       SELECT relic_id INTO v_relic
       FROM game.event_rule
       WHERE game_id = p_game
         AND event_type = p_event
         AND relic_id IS NOT NULL
         -- Subset match: extra payload fields, such as time, do not block a grant.
         AND match <@ COALESCE(p_data, '{}'::jsonb)
       -- Most match keys first (a boss rule beats a catch-all); ties by rule_key, then relic_id.
       ORDER BY CASE jsonb_typeof(match) WHEN 'object' THEN (SELECT count(*) FROM jsonb_object_keys(match)) ELSE 0 END DESC,
         rule_key,
         relic_id
       LIMIT 1;
       IF v_relic IS NULL THEN
         RETURN NULL;
       END IF;
       IF p_event = 'game_beaten' AND p_data ? 'relicId' AND p_data->>'relicId' <> v_relic THEN
         RETURN NULL;
       END IF;
       RETURN v_relic;
     END;
     $fn$`,
  ],
});
