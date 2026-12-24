// Friends' requests, parties and party travel (migration 0093, docs/contracts/social-travel.md §6). The
// hub's own file; it sits in games/ only so it registers through HubSchema.register like the other
// numbered files. New tables and functions, three flags that start off, and the clean-up's row in
// maint_sweep. No existing table changes. One older function does: game.account_erase_run, which 0092
// replaced before. The next migration that replaces it has to start from the text in this file, or its
// call of game.social_erase is lost.
//
// The JavaScript runtime has no transaction across statements, so every change with more than one step
// is one function here, and the RPCs only call these. Locks are transaction-level advisory locks, always
// taken in this order:
//   1. portal:<user>       2. party-user:<user>, ascending       3. party:<party>, ascending       4. rows
// - Whoever adds a party_member row holds party-user: of that user. Whoever changes a party's members,
//   invites, trips or seats holds party: of that party, also when the party itself is gone.
// - What was read before a party: lock is read again after it.
// - A function that holds a party: lock never waits for portal: or party-user:.
// - friend-ask:<user> stands alone.
// - A beat sets seen_at of its own party_member row in a statement of its own, without a lock. Who
//   removes members for being silent locks their rows first, and so sees a beat that came just before.
//
// Every change answers { notify, drops }: who has to read the party again, and which seats a running
// room has to forget. A refusal is { error } and has changed nothing.
//
// game.login_ok and game.portal_ticket_store come from 0091. party_travel_enter looks them up when it
// runs, so this migration does not need them to be there.
//
// The statements can run again on a database that has them (server/test/dup/migrations.ts), and are
// plain strings with a literal id because that suite reads both from this source. lock_timeout is 0090's:
// a boot that cannot get a lock on game_ref fails instead of making every player wait behind it.
HubSchema.register({
  id: "0093_hub_social",
  statements: [
    "SET LOCAL lock_timeout = '10s'",

    // ---------------------------------------------------------------- tables

    // No row means the defaults, so a row is never cleaned up. pb_moved: requests made from the
    // People's Bitcoin list, 50 per account, once.
    `CREATE TABLE IF NOT EXISTS game.social_prefs (
  user_id    uuid PRIMARY KEY,
  presence   text NOT NULL DEFAULT 'friends' CHECK (presence IN ('everyone','friends','nobody')),
  invites    text NOT NULL DEFAULT 'friends' CHECK (invites  IN ('friends','nobody')),
  dms        text NOT NULL DEFAULT 'friends' CHECK (dms      IN ('friends','nobody')),
  pb_moved   integer NOT NULL DEFAULT 0 CHECK (pb_moved BETWEEN 0 AND 50),
  updated_at timestamptz NOT NULL DEFAULT now()
)`,
    // Logins that have signed out: another tab with the same login must not put the player back in the plaza.
    `CREATE TABLE IF NOT EXISTS game.social_signed_out (
  user_id       uuid NOT NULL,
  login_at      bigint NOT NULL,
  signed_out_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, login_at)
)`,
    // One row per person asked: the 24-hour rule, the hourly count, and (hidden) a request to someone
    // who blocked the sender, which looks to the sender like one that nobody answers. ended: it was
    // answered, taken back, or cut off by the sender's own block.
    `CREATE TABLE IF NOT EXISTS game.friend_ask (
  from_user uuid NOT NULL,
  to_user   uuid NOT NULL,
  asked_at  timestamptz NOT NULL DEFAULT now(),
  hidden    boolean NOT NULL DEFAULT false,
  ended     boolean NOT NULL DEFAULT false,
  moved     boolean NOT NULL DEFAULT false,
  PRIMARY KEY (from_user, to_user)
)`,
    `CREATE TABLE IF NOT EXISTS game.party (
  party_id   uuid PRIMARY KEY,
  leader_id  uuid NOT NULL,
  rev        integer NOT NULL DEFAULT 1,
  open_to    text NOT NULL DEFAULT 'invite' CHECK (open_to IN ('invite','friends')),
  kicked     uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  changed_at timestamptz NOT NULL DEFAULT now()
)`,
    // The key is the user: one party per account. blocked_*: why this member was left out of the last trip.
    `CREATE TABLE IF NOT EXISTS game.party_member (
  user_id      uuid PRIMARY KEY,
  party_id     uuid NOT NULL REFERENCES game.party ON DELETE CASCADE,
  joined_at    timestamptz NOT NULL DEFAULT now(),
  seen_at      timestamptz NOT NULL DEFAULT now(),
  blocked_game text NOT NULL DEFAULT '',
  blocked_code text NOT NULL DEFAULT ''
)`,
    "CREATE INDEX IF NOT EXISTS party_member_party ON game.party_member (party_id)",
    `CREATE TABLE IF NOT EXISTS game.party_invite (
  invite_id  uuid PRIMARY KEY,
  party_id   uuid NOT NULL REFERENCES game.party ON DELETE CASCADE,
  from_user  uuid NOT NULL,
  to_user    uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  UNIQUE (party_id, to_user)
)`,
    "CREATE INDEX IF NOT EXISTS party_invite_to ON game.party_invite (to_user, expires_at)",
    // Every invite sent, delivered or not. Only for the limits.
    `CREATE TABLE IF NOT EXISTS game.party_ask (
  id         bigserial PRIMARY KEY,
  from_user  uuid NOT NULL,
  to_user    uuid NOT NULL,
  asked_at   timestamptz NOT NULL DEFAULT now(),
  refused_at timestamptz
)`,
    "CREATE INDEX IF NOT EXISTS party_ask_from ON game.party_ask (from_user, asked_at)",
    // party_id has no foreign key: a trip outlives its party. rooms counts the rooms made so far.
    // leader_id is all zeros when that account has been deleted.
    `CREATE TABLE IF NOT EXISTS game.party_travel (
  travel_id   uuid PRIMARY KEY,
  party_id    uuid NOT NULL,
  leader_id   uuid NOT NULL,
  game_id     text NOT NULL REFERENCES game.game_ref (id),
  room        text NOT NULL CHECK (room IN ('private','world','none')),
  options     jsonb NOT NULL DEFAULT '{}',
  min_seats   integer NOT NULL DEFAULT 1,
  match_id    text,
  rooms       integer NOT NULL DEFAULT 0,
  creating_at timestamptz,
  enter_by    timestamptz NOT NULL,
  closed_at   timestamptz,
  closed_code text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now()
)`,
    "CREATE UNIQUE INDEX IF NOT EXISTS party_travel_open ON game.party_travel (party_id) WHERE closed_at IS NULL",
    "CREATE INDEX IF NOT EXISTS party_travel_party ON game.party_travel (party_id, created_at)",
    "CREATE INDEX IF NOT EXISTS party_travel_leader ON game.party_travel (leader_id, created_at)",
    // sid: the game session the seat is bound to. drop_due: the room has not confirmed yet that they are not coming.
    `CREATE TABLE IF NOT EXISTS game.party_seat (
  travel_id uuid NOT NULL REFERENCES game.party_travel ON DELETE CASCADE,
  user_id   uuid NOT NULL,
  sid       uuid,
  state     text NOT NULL DEFAULT 'held' CHECK (state IN ('held','entered','joined','failed','declined')),
  code      text NOT NULL DEFAULT '' CHECK (code ~ '^[a-z0-9_]{0,40}$'),
  drop_due  boolean NOT NULL DEFAULT false,
  PRIMARY KEY (travel_id, user_id)
)`,
    "CREATE UNIQUE INDEX IF NOT EXISTS party_seat_sid ON game.party_seat (sid) WHERE sid IS NOT NULL",

    `INSERT INTO game.server_flags (key, state) VALUES
  ('social_friends', 'off'),
  ('social_party', 'off'),
  ('party_coop_battle', 'off')
ON CONFLICT (key) DO NOTHING`,
    "INSERT INTO game.maint_sweep (name, ran_at) VALUES ('social', now()) ON CONFLICT (name) DO NOTHING",

    // ---------------------------------------------------------------- small helpers

    `CREATE OR REPLACE FUNCTION game.social_ms(p_at timestamptz) RETURNS bigint LANGUAGE sql STABLE AS $fn$
  SELECT floor(extract(epoch FROM p_at) * 1000)::bigint
$fn$`,
    // One kind of lock for several ids, in ascending order. A NULL id locks nothing.
    `CREATE OR REPLACE FUNCTION game.social_lock(p_kind text, VARIADIC p_ids uuid[]) RETURNS void LANGUAGE plpgsql AS $fn$
DECLARE
  v_id uuid;
BEGIN
  FOR v_id IN SELECT DISTINCT i.id FROM unnest(p_ids) AS i(id) WHERE i.id IS NOT NULL ORDER BY i.id LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended(p_kind || ':' || v_id::text, 0));
  END LOOP;
END;
$fn$`,
    // Not away: a beat in the last 150 seconds.
    `CREATE OR REPLACE FUNCTION game.party_here(p_seen timestamptz) RETURNS boolean LANGUAGE sql STABLE AS $fn$
  SELECT p_seen >= now() - interval '150 seconds'
$fn$`,
    `CREATE OR REPLACE FUNCTION game.party_seat_live(p_state text, p_code text, p_enter_by timestamptz)
RETURNS boolean LANGUAGE sql STABLE AS $fn$
  SELECT p_state = 'joined'
      OR (p_state = 'entered' AND (p_code = '' OR now() < p_enter_by))
      OR (p_state = 'held' AND now() < p_enter_by)
$fn$`,
    // The answer of a change: one entry per party with its last rev, and no drop twice.
    `CREATE OR REPLACE FUNCTION game.party_result(p_notify jsonb, p_drops jsonb) RETURNS jsonb LANGUAGE sql STABLE AS $fn$
  SELECT jsonb_build_object(
    'notify', (SELECT COALESCE(jsonb_agg(jsonb_build_object('partyId', n.party, 'rev', n.rev, 'users', n.users) ORDER BY n.party), '[]'::jsonb)
               FROM (SELECT e->>'partyId' AS party, max((e->>'rev')::integer) AS rev, jsonb_agg(DISTINCT u.id) AS users
                     FROM jsonb_array_elements(p_notify) AS e, jsonb_array_elements_text(e->'users') AS u(id)
                     GROUP BY 1) n),
    'drops', (SELECT COALESCE(jsonb_agg(DISTINCT d), '[]'::jsonb) FROM jsonb_array_elements(p_drops) AS d))
$fn$`,

    // ---------------------------------------------------------------- friend requests

    // The rows of the last 10 seconds without an edge are requests that another call is handing to
    // Nakama right now. Counted in the same statement as the edges, or one could slip between the two.
    `CREATE OR REPLACE FUNCTION game.friend_ask_claim(p_from uuid, p_to uuid, p_moved boolean) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_mine    smallint;
  v_blocked boolean;
  v_row     game.friend_ask%ROWTYPE;
  v_moved   boolean := COALESCE(p_moved, false);
  v_friends integer;
  v_waiting integer;
  v_until   timestamptz;
BEGIN
  PERFORM game.social_lock('friend-ask', p_from, p_to);
  SELECT state INTO v_mine FROM user_edge WHERE source_id = p_from AND destination_id = p_to;
  v_blocked := EXISTS (SELECT 1 FROM user_edge WHERE source_id = p_to AND destination_id = p_from AND state = 3);
  SELECT * INTO v_row FROM game.friend_ask WHERE from_user = p_from AND to_user = p_to;
  SELECT count(*) FILTER (WHERE w.state = 0), count(*) FILTER (WHERE w.state = 1) INTO v_friends, v_waiting
  FROM (
    SELECT e.state FROM user_edge e WHERE e.source_id = p_from AND e.state IN (0, 1)
    UNION ALL
    SELECT 1 FROM game.friend_ask a
    WHERE a.from_user = p_from AND a.to_user <> p_to AND (a.hidden OR a.asked_at > now() - interval '10 seconds')
      AND NOT EXISTS (SELECT 1 FROM user_edge e WHERE e.source_id = p_from AND e.destination_id = a.to_user)
  ) w;

  IF v_mine IN (0, 2) THEN
    IF v_mine = 2 AND v_friends + v_waiting >= 200 THEN RETURN jsonb_build_object('error', 'friends_full'); END IF;
    UPDATE game.friend_ask SET hidden = false WHERE from_user = p_from AND to_user = p_to AND hidden;
    RETURN jsonb_build_object('state', CASE WHEN v_mine = 0 THEN 'friends' ELSE 'accept' END);
  END IF;
  IF v_mine = 3 THEN RETURN jsonb_build_object('error', 'blocked_by_you'); END IF;
  -- The other one asked while p_from blocked them. The block is gone and their request still waits, so this
  -- is the answer to it. As a new request it would show them that there was a block.
  IF NOT v_blocked AND EXISTS (SELECT 1 FROM game.friend_ask WHERE from_user = p_to AND to_user = p_from AND hidden AND NOT ended) THEN
    IF v_friends + v_waiting >= 200 THEN RETURN jsonb_build_object('error', 'friends_full'); END IF;
    RETURN jsonb_build_object('state', 'meet');
  END IF;
  -- One that is on its way to Nakama waits as well, or a second call at the same moment would show who blocks.
  IF v_mine = 1 OR v_row.hidden OR (NOT v_row.ended AND v_row.asked_at > now() - interval '10 seconds') THEN
    RETURN jsonb_build_object('state', 'waiting');
  END IF;

  v_until := v_row.asked_at + interval '24 hours';
  IF v_until > now() THEN RETURN jsonb_build_object('error', 'rate_limited', 'retryAt', game.social_ms(v_until)); END IF;
  IF v_moved THEN
    -- Once per account: there is no time at which to try again.
    IF EXISTS (SELECT 1 FROM game.social_prefs WHERE user_id = p_from AND pb_moved >= 50) THEN
      RETURN jsonb_build_object('error', 'rate_limited');
    END IF;
  ELSE
    SELECT asked_at + interval '1 hour' INTO v_until FROM game.friend_ask
    WHERE from_user = p_from AND NOT moved ORDER BY asked_at DESC OFFSET 9 LIMIT 1;
    IF v_until > now() THEN RETURN jsonb_build_object('error', 'rate_limited', 'retryAt', game.social_ms(v_until)); END IF;
  END IF;
  IF v_waiting >= 50 THEN RETURN jsonb_build_object('error', 'requests_full'); END IF;
  IF v_friends + v_waiting >= 200 THEN RETURN jsonb_build_object('error', 'friends_full'); END IF;

  INSERT INTO game.friend_ask (from_user, to_user, hidden, moved) VALUES (p_from, p_to, v_blocked, v_moved)
  ON CONFLICT (from_user, to_user) DO UPDATE SET asked_at = now(), hidden = EXCLUDED.hidden, ended = false, moved = EXCLUDED.moved;
  IF v_moved THEN
    INSERT INTO game.social_prefs AS p (user_id, pb_moved) VALUES (p_from, 1)
    ON CONFLICT (user_id) DO UPDATE SET pb_moved = p.pb_moved + 1;
  END IF;
  RETURN jsonb_build_object('state', 'new', 'hidden', v_blocked);
END;
$fn$`,
    `CREATE OR REPLACE FUNCTION game.friend_ask_undo(p_from uuid, p_to uuid) RETURNS void LANGUAGE plpgsql AS $fn$
DECLARE
  v_moved boolean;
BEGIN
  PERFORM game.social_lock('friend-ask', p_from);
  DELETE FROM game.friend_ask WHERE from_user = p_from AND to_user = p_to RETURNING moved INTO v_moved;
  IF v_moved THEN UPDATE game.social_prefs SET pb_moved = GREATEST(pb_moved - 1, 0) WHERE user_id = p_from; END IF;
END;
$fn$`,

    // ---------------------------------------------------------------- inside a party's lock

    // For all of these the caller holds party:<p_party>.

    // Somebody in the party has blocked this person, or the other way round.
    `CREATE OR REPLACE FUNCTION game.party_blocks(p_party uuid, p_user uuid) RETURNS boolean LANGUAGE sql STABLE AS $fn$
  SELECT EXISTS (SELECT 1 FROM game.party_member m JOIN user_edge e ON e.state = 3
                   AND ((e.source_id = p_user AND e.destination_id = m.user_id) OR (e.source_id = m.user_id AND e.destination_id = p_user))
                 WHERE m.party_id = p_party)
$fn$`,
    // The view changed: a new rev for the members, and for p_left, who are no members any more.
    `CREATE OR REPLACE FUNCTION game.party_tell(p_party uuid, p_left uuid[]) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_rev integer;
BEGIN
  UPDATE game.party SET rev = rev + 1, changed_at = now() WHERE party_id = p_party RETURNING rev INTO v_rev;
  IF NOT FOUND THEN RETURN '[]'::jsonb; END IF;
  RETURN jsonb_build_array(jsonb_build_object('partyId', p_party, 'rev', v_rev, 'users', (
    SELECT COALESCE(jsonb_agg(u.id), '[]'::jsonb)
    FROM (SELECT user_id AS id FROM game.party_member WHERE party_id = p_party UNION SELECT unnest(p_left)) u)));
END;
$fn$`,
    // Deletes the party. Seats stay as they are: a room that runs goes on without its party.
    `CREATE OR REPLACE FUNCTION game.party_end(p_party uuid, p_users uuid[]) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_rev integer;
BEGIN
  UPDATE game.party_travel SET closed_at = now() WHERE party_id = p_party AND closed_at IS NULL;
  DELETE FROM game.party WHERE party_id = p_party RETURNING rev + 1 INTO v_rev;
  IF NOT FOUND THEN RETURN '[]'::jsonb; END IF;
  RETURN jsonb_build_array(jsonb_build_object('partyId', p_party, 'rev', v_rev, 'users', to_jsonb(COALESCE(p_users, '{}'))));
END;
$fn$`,
    // Closes the open trip when it is over. An entered seat with a code gets no drop at enter_by: its
    // page may still come back while the room runs.
    `CREATE OR REPLACE FUNCTION game.party_trip_check(p_party uuid) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  t       game.party_travel%ROWTYPE;
  v_late  uuid[];
  v_live  integer;
  v_close boolean := true;
  v_code  text := '';
BEGIN
  SELECT * INTO t FROM game.party_travel WHERE party_id = p_party AND closed_at IS NULL;
  IF NOT FOUND THEN RETURN jsonb_build_object('changed', false, 'drops', '[]'::jsonb); END IF;
  IF now() >= t.enter_by THEN
    WITH late AS (
      UPDATE game.party_seat SET state = 'failed', code = 'too_late'
      WHERE travel_id = t.travel_id AND state = 'held' RETURNING user_id
    ) SELECT array_agg(user_id) INTO v_late FROM late;
  END IF;
  SELECT count(*) INTO v_live FROM game.party_seat s
  WHERE s.travel_id = t.travel_id AND game.party_seat_live(s.state, s.code, t.enter_by);
  IF t.match_id IS NULL AND v_live < t.min_seats THEN
    v_code := 'party_too_small';
  ELSIF NOT (v_live = 0 OR (now() >= t.enter_by AND (t.match_id IS NULL OR t.room <> 'private'))) THEN
    v_close := false;
  END IF;
  IF v_close THEN
    UPDATE game.party_travel SET closed_at = now(), closed_code = v_code WHERE travel_id = t.travel_id;
  END IF;
  RETURN jsonb_build_object('changed', v_close OR v_late IS NOT NULL, 'drops', (
    SELECT COALESCE(jsonb_agg(jsonb_build_object('matchId', t.match_id, 'game', t.game_id, 'userId', l.id)), '[]'::jsonb)
    FROM unnest(v_late) AS l(id) WHERE t.match_id IS NOT NULL));
END;
$fn$`,
    // The leader ends the open trip. A held seat can enter no more, so a room that waits for it is told.
    `CREATE OR REPLACE FUNCTION game.party_trip_close(p_party uuid) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  t game.party_travel%ROWTYPE;
BEGIN
  UPDATE game.party_travel SET closed_at = now() WHERE party_id = p_party AND closed_at IS NULL RETURNING * INTO t;
  RETURN jsonb_build_object('changed', FOUND, 'drops', (
    SELECT COALESCE(jsonb_agg(jsonb_build_object('matchId', t.match_id, 'game', t.game_id, 'userId', s.user_id)), '[]'::jsonb)
    FROM game.party_seat s WHERE s.travel_id = t.travel_id AND s.state = 'held' AND t.match_id IS NOT NULL));
END;
$fn$`,
    // The last step of a change.
    `CREATE OR REPLACE FUNCTION game.party_settle(p_party uuid, p_changed boolean, p_drops jsonb, p_left uuid[]) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_check jsonb;
BEGIN
  v_check := game.party_trip_check(p_party);
  RETURN game.party_result(
    CASE WHEN p_changed OR (v_check->>'changed')::boolean THEN game.party_tell(p_party, p_left) ELSE '[]'::jsonb END,
    p_drops || (v_check->'drops'));
END;
$fn$`,
    // In every trip of the party, closed ones too: a closed trip's room can still be running. Someone who
    // has joined may be playing there, so the seat stays joined. Its code says that nobody enters with it
    // again, and the room is told.
    `CREATE OR REPLACE FUNCTION game.party_seats_drop(p_party uuid, p_user uuid) RETURNS jsonb LANGUAGE sql AS $fn$
  WITH gone AS (
    UPDATE game.party_seat s SET state = CASE WHEN s.state = 'joined' THEN 'joined' ELSE 'failed' END, code = 'removed'
    FROM game.party_travel t
    WHERE t.travel_id = s.travel_id AND t.party_id = p_party AND s.user_id = p_user
      AND s.state IN ('held', 'entered', 'joined') AND s.code <> 'removed'
    RETURNING t.match_id, t.game_id
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('matchId', match_id, 'game', game_id, 'userId', p_user)), '[]'::jsonb)
  FROM gone WHERE match_id IS NOT NULL
$fn$`,
    // Takes one member out, for whatever reason. A leader is followed by the longest-standing member who
    // is here, or without one by the longest-standing member.
    `CREATE OR REPLACE FUNCTION game.party_out(p_party uuid, p_user uuid) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_drops jsonb;
  v_heir  uuid;
BEGIN
  DELETE FROM game.party_member WHERE party_id = p_party AND user_id = p_user;
  IF NOT FOUND THEN RETURN game.party_result('[]'::jsonb, '[]'::jsonb); END IF;
  v_drops := game.party_seats_drop(p_party, p_user);
  SELECT user_id INTO v_heir FROM game.party_member WHERE party_id = p_party
  ORDER BY game.party_here(seen_at) DESC, joined_at, user_id LIMIT 1;
  IF NOT FOUND THEN RETURN game.party_result(game.party_end(p_party, ARRAY[p_user]), v_drops); END IF;
  UPDATE game.party SET leader_id = v_heir WHERE party_id = p_party AND leader_id = p_user;
  RETURN game.party_settle(p_party, true, v_drops, ARRAY[p_user]);
END;
$fn$`,

    // ---------------------------------------------------------------- party life

    // Takes the party's lock itself, and answers { partyId } or why p_leader may not change this party.
    // p_party NULL: the party p_leader is in.
    `CREATE OR REPLACE FUNCTION game.party_led(p_leader uuid, p_party uuid) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_party  uuid := p_party;
  v_leader uuid;
BEGIN
  IF v_party IS NULL THEN SELECT party_id INTO v_party FROM game.party_member WHERE user_id = p_leader; END IF;
  PERFORM game.social_lock('party', v_party);
  SELECT p.leader_id INTO v_leader FROM game.party p JOIN game.party_member m USING (party_id)
  WHERE p.party_id = v_party AND m.user_id = p_leader;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'not_in_party'); END IF;
  IF v_leader <> p_leader THEN RETURN jsonb_build_object('error', 'not_leader'); END IF;
  RETURN jsonb_build_object('partyId', v_party);
END;
$fn$`,
    `CREATE OR REPLACE FUNCTION game.party_invite_send(p_from uuid, p_to uuid, p_new_party uuid, p_invite uuid, p_deliver boolean)
RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  p         game.party%ROWTYPE;
  v_party   uuid;
  v_size    integer := 1;
  v_until   timestamptz;
  v_expires timestamptz;
  v_made    boolean := false;
BEGIN
  PERFORM game.social_lock('party-user', p_from);
  SELECT GREATEST(
    (SELECT max(asked_at) + interval '60 seconds' FROM game.party_ask WHERE from_user = p_from AND to_user = p_to),
    (SELECT max(refused_at) + interval '10 minutes' FROM game.party_ask WHERE from_user = p_from AND to_user = p_to),
    (SELECT asked_at + interval '1 minute' FROM game.party_ask WHERE from_user = p_from ORDER BY asked_at DESC OFFSET 11 LIMIT 1),
    (SELECT asked_at + interval '1 hour' FROM game.party_ask WHERE from_user = p_from ORDER BY asked_at DESC OFFSET 59 LIMIT 1)
  ) INTO v_until;
  IF v_until > now() THEN RETURN jsonb_build_object('error', 'rate_limited', 'retryAt', game.social_ms(v_until)); END IF;

  SELECT party_id INTO v_party FROM game.party_member WHERE user_id = p_from;
  PERFORM game.social_lock('party', v_party);
  -- Kicked while waiting: no party any more, and the lock on party-user: keeps them out of another.
  SELECT q.* INTO p FROM game.party q JOIN game.party_member m USING (party_id) WHERE m.user_id = p_from;
  v_made := NOT FOUND;
  IF NOT v_made THEN
    IF p.leader_id <> p_from THEN RETURN jsonb_build_object('error', 'not_leader'); END IF;
    SELECT count(*) INTO v_size FROM game.party_member WHERE party_id = p.party_id;
    IF v_size >= 6 THEN RETURN jsonb_build_object('error', 'party_full'); END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM user_edge WHERE source_id = p_from AND destination_id = p_to AND state = 0) THEN
    RETURN jsonb_build_object('error', 'not_allowed');
  END IF;

  IF v_made THEN
    -- A new id: nobody else can hold this lock or wait for it.
    PERFORM game.social_lock('party', p_new_party);
    INSERT INTO game.party (party_id, leader_id) VALUES (p_new_party, p_from) RETURNING * INTO p;
    INSERT INTO game.party_member (user_id, party_id) VALUES (p_from, p_new_party);
  END IF;
  INSERT INTO game.party_ask (from_user, to_user) VALUES (p_from, p_to);
  UPDATE game.party SET kicked = array_remove(kicked, p_to) WHERE party_id = p.party_id AND p_to = ANY (kicked);
  -- Nobody is told of a block. An invite that could never be accepted would tell the person it is for.
  IF p_deliver IS TRUE AND NOT EXISTS (SELECT 1 FROM game.party_member WHERE user_id = p_to AND party_id = p.party_id)
     AND NOT game.party_blocks(p.party_id, p_to) THEN
    INSERT INTO game.party_invite (invite_id, party_id, from_user, to_user, expires_at)
    VALUES (p_invite, p.party_id, p_from, p_to, now() + interval '10 minutes')
    ON CONFLICT (party_id, to_user) DO UPDATE
      SET invite_id = EXCLUDED.invite_id, from_user = EXCLUDED.from_user, expires_at = EXCLUDED.expires_at
    RETURNING expires_at INTO v_expires;
  END IF;
  RETURN jsonb_build_object('partyId', p.party_id, 'rev', p.rev, 'made', v_made, 'delivered', v_expires IS NOT NULL,
      'size', v_size, 'expiresAt', game.social_ms(v_expires))
    || game.party_result(CASE WHEN v_made
         THEN jsonb_build_array(jsonb_build_object('partyId', p.party_id, 'rev', p.rev, 'users', jsonb_build_array(p_from)))
         ELSE '[]'::jsonb END, '[]'::jsonb);
END;
$fn$`,
    `CREATE OR REPLACE FUNCTION game.party_respond_no(p_user uuid, p_invite uuid) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_party uuid;
  v_from  uuid;
BEGIN
  SELECT party_id INTO v_party FROM game.party_invite WHERE invite_id = p_invite;
  PERFORM game.social_lock('party', v_party);
  DELETE FROM game.party_invite WHERE invite_id = p_invite AND to_user = p_user AND expires_at > now()
  RETURNING from_user INTO v_from;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'invite_invalid'); END IF;
  UPDATE game.party_ask SET refused_at = now() WHERE id = (
    SELECT id FROM game.party_ask WHERE from_user = v_from AND to_user = p_user ORDER BY asked_at DESC, id DESC LIMIT 1);
  RETURN jsonb_build_object('partyId', v_party) || game.party_result('[]'::jsonb, '[]'::jsonb);
END;
$fn$`,
    // Every refusal comes before party_out, so a failed join never costs the old party. While this holds
    // party-user:, the caller's own place can only be taken away, by someone with the old party's lock.
    `CREATE OR REPLACE FUNCTION game.party_join(p_user uuid, p_party uuid, p_invite uuid) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  p         game.party%ROWTYPE;
  v_old     uuid;
  v_out     jsonb := game.party_result('[]'::jsonb, '[]'::jsonb);
  v_invites jsonb;
BEGIN
  PERFORM game.social_lock('party-user', p_user);
  SELECT party_id INTO v_old FROM game.party_member WHERE user_id = p_user;
  PERFORM game.social_lock('party', v_old, p_party);
  SELECT party_id INTO v_old FROM game.party_member WHERE user_id = p_user;
  IF v_old = p_party THEN RETURN jsonb_build_object('partyId', p_party) || v_out; END IF;

  SELECT * INTO p FROM game.party WHERE party_id = p_party;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'invite_invalid'); END IF;
  IF p_invite IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM game.party_invite
                   WHERE invite_id = p_invite AND party_id = p_party AND to_user = p_user AND expires_at > now()) THEN
      RETURN jsonb_build_object('error', 'invite_invalid');
    END IF;
  ELSIF p.open_to <> 'friends' OR p_user = ANY (p.kicked)
     OR NOT EXISTS (SELECT 1 FROM user_edge WHERE source_id = p_user AND destination_id = p.leader_id AND state = 0) THEN
    RETURN jsonb_build_object('error', 'invite_invalid');
  END IF;
  IF game.party_blocks(p_party, p_user) THEN
    RETURN jsonb_build_object('error', 'invite_invalid');
  END IF;
  IF (SELECT count(*) FROM game.party_member WHERE party_id = p_party) >= 6 THEN
    RETURN jsonb_build_object('error', 'party_full');
  END IF;

  IF v_old IS NOT NULL THEN v_out := game.party_out(v_old, p_user); END IF;
  INSERT INTO game.party_member (user_id, party_id) VALUES (p_user, p_party);
  DELETE FROM game.party_invite WHERE party_id = p_party AND to_user = p_user;
  -- Whoever waits here with an invite and has a block with the new member can no longer come.
  WITH gone AS (
    DELETE FROM game.party_invite WHERE party_id = p_party AND game.party_blocks(p_party, to_user) RETURNING to_user
  ) SELECT COALESCE(jsonb_agg(to_user), '[]'::jsonb) INTO v_invites FROM gone;
  RETURN jsonb_build_object('partyId', p_party, 'invites', v_invites)
    || game.party_result((v_out->'notify') || game.party_tell(p_party, '{}'), v_out->'drops');
END;
$fn$`,
    `CREATE OR REPLACE FUNCTION game.party_leave(p_user uuid) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_party uuid;
BEGIN
  PERFORM game.social_lock('party-user', p_user);
  SELECT party_id INTO v_party FROM game.party_member WHERE user_id = p_user;
  PERFORM game.social_lock('party', v_party);
  SELECT party_id INTO v_party FROM game.party_member WHERE user_id = p_user;
  RETURN jsonb_build_object('partyId', v_party) || game.party_out(v_party, p_user);
END;
$fn$`,
    `CREATE OR REPLACE FUNCTION game.party_kick(p_leader uuid, p_user uuid) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_led   jsonb := game.party_led(p_leader, NULL);
  v_party uuid := (v_led->>'partyId')::uuid;
BEGIN
  IF v_led ? 'error' THEN RETURN v_led; END IF;
  IF p_user = p_leader OR NOT EXISTS (SELECT 1 FROM game.party_member WHERE user_id = p_user AND party_id = v_party) THEN
    RETURN v_led || game.party_result('[]'::jsonb, '[]'::jsonb);
  END IF;
  UPDATE game.party SET kicked = array_append(array_remove(kicked, p_user), p_user) WHERE party_id = v_party;
  RETURN v_led || game.party_out(v_party, p_user);
END;
$fn$`,
    // Both party-user: locks keep the two from entering a party or sending an invite meanwhile, so the
    // parties read before the last locks can only become fewer.
    `CREATE OR REPLACE FUNCTION game.party_block(p_blocker uuid, p_other uuid) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_parties uuid[];
  v_invites jsonb;
  v_party   uuid;
  v_leader  uuid;
  v_out     jsonb := game.party_result('[]'::jsonb, '[]'::jsonb);
BEGIN
  PERFORM game.social_lock('party-user', p_blocker, p_other);
  SELECT COALESCE(array_agg(x.party_id), '{}') INTO v_parties FROM (
    SELECT party_id FROM game.party_member WHERE user_id IN (p_blocker, p_other)
    UNION
    SELECT party_id FROM game.party_invite WHERE (from_user, to_user) IN ((p_blocker, p_other), (p_other, p_blocker))
  ) x;
  PERFORM game.social_lock('party', VARIADIC v_parties);
  -- Between the two, and from anybody into a party that the other one is in.
  WITH gone AS (
    DELETE FROM game.party_invite i WHERE (i.from_user, i.to_user) IN ((p_blocker, p_other), (p_other, p_blocker))
      OR EXISTS (SELECT 1 FROM game.party_member m
                 WHERE m.party_id = i.party_id AND (m.user_id, i.to_user) IN ((p_blocker, p_other), (p_other, p_blocker)))
    RETURNING i.to_user
  ) SELECT COALESCE(jsonb_agg(DISTINCT to_user), '[]'::jsonb) INTO v_invites FROM gone;
  SELECT p.party_id, p.leader_id INTO v_party, v_leader
  FROM game.party p JOIN game.party_member a USING (party_id) JOIN game.party_member b USING (party_id)
  WHERE a.user_id = p_blocker AND b.user_id = p_other AND p_blocker <> p_other;
  IF FOUND THEN v_out := game.party_out(v_party, CASE WHEN v_leader = p_blocker THEN p_other ELSE p_blocker END); END IF;
  RETURN jsonb_build_object('invites', v_invites) || v_out;
END;
$fn$`,
    `CREATE OR REPLACE FUNCTION game.party_set(p_leader uuid, p_new_leader uuid, p_open text) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_led   jsonb := game.party_led(p_leader, NULL);
  v_party uuid := (v_led->>'partyId')::uuid;
BEGIN
  IF v_led ? 'error' THEN RETURN v_led; END IF;
  UPDATE game.party SET leader_id = COALESCE(p_new_leader, leader_id), open_to = COALESCE(p_open, open_to)
  WHERE party_id = v_party AND (leader_id <> p_new_leader OR open_to <> p_open)
    AND (p_new_leader IS NULL OR EXISTS (SELECT 1 FROM game.party_member WHERE user_id = p_new_leader AND party_id = v_party));
  RETURN v_led || game.party_result(CASE WHEN FOUND THEN game.party_tell(v_party, '{}') ELSE '[]'::jsonb END, '[]'::jsonb);
END;
$fn$`,
    // The rules that depend on time. p_with_socket: silent members who still have a socket.
    `CREATE OR REPLACE FUNCTION game.party_sweep(p_party uuid, p_with_socket uuid[]) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_user   uuid;
  v_step   jsonb;
  v_notify jsonb := '[]';
  v_drops  jsonb := '[]';
  v_lead   boolean;
BEGIN
  PERFORM game.social_lock('party', p_party);
  -- FOR UPDATE waits for a beat that is being written and then looks at seen_at again.
  FOR v_user IN
    SELECT m.user_id FROM game.party_member m
    WHERE m.party_id = p_party AND m.seen_at < now() - interval '30 minutes'
      AND NOT (m.user_id = ANY (COALESCE(p_with_socket, '{}')))
      AND NOT EXISTS (SELECT 1 FROM game.game_session s WHERE s.user_id = m.user_id AND s.state = 'open'
                        AND s.ticket_redeemed_at > now() - interval '2 hours')
    ORDER BY m.joined_at, m.user_id FOR UPDATE OF m
  LOOP
    v_step := game.party_out(p_party, v_user);
    v_notify := v_notify || (v_step->'notify');
    v_drops := v_drops || (v_step->'drops');
  END LOOP;

  UPDATE game.party p SET leader_id = h.user_id
  FROM (SELECT user_id FROM game.party_member WHERE party_id = p_party AND game.party_here(seen_at)
        ORDER BY joined_at, user_id LIMIT 1) h
  WHERE p.party_id = p_party AND NOT EXISTS (
    SELECT 1 FROM game.party_member m WHERE m.party_id = p_party AND m.user_id = p.leader_id AND game.party_here(m.seen_at));
  v_lead := FOUND;

  IF EXISTS (SELECT 1 FROM game.party p WHERE p.party_id = p_party AND p.changed_at < now() - interval '30 minutes'
               AND (SELECT count(*) FROM game.party_member m WHERE m.party_id = p_party) <= 1
               AND NOT EXISTS (SELECT 1 FROM game.party_invite i WHERE i.party_id = p_party AND i.expires_at > now())) THEN
    v_notify := v_notify || game.party_end(p_party, ARRAY(SELECT user_id FROM game.party_member WHERE party_id = p_party));
  ELSE
    v_step := game.party_settle(p_party, v_lead, '[]'::jsonb, '{}');
    v_notify := v_notify || (v_step->'notify');
    v_drops := v_drops || (v_step->'drops');
  END IF;
  RETURN jsonb_build_object('partyId', (SELECT party_id FROM game.party WHERE party_id = p_party))
    || game.party_result(v_notify, v_drops);
END;
$fn$`,

    // ---------------------------------------------------------------- trips

    `CREATE OR REPLACE FUNCTION game.party_travel_open(
  p_leader uuid, p_party uuid, p_travel uuid, p_game text, p_room text, p_min integer, p_options jsonb, p_users uuid[], p_blocked jsonb
) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_led   jsonb := game.party_led(p_leader, p_party);
  v_until timestamptz;
  v_old   jsonb;
  v_seats uuid[];
  v_enter timestamptz;
BEGIN
  IF v_led ? 'error' THEN RETURN v_led; END IF;
  SELECT GREATEST(
    (SELECT created_at + interval '1 minute' FROM game.party_travel WHERE leader_id = p_leader ORDER BY created_at DESC OFFSET 3 LIMIT 1),
    (SELECT created_at + interval '1 hour' FROM game.party_travel WHERE leader_id = p_leader ORDER BY created_at DESC OFFSET 29 LIMIT 1)
  ) INTO v_until;
  IF v_until > now() THEN RETURN jsonb_build_object('error', 'rate_limited', 'retryAt', game.social_ms(v_until)); END IF;
  -- Without those who left since the caller looked.
  v_seats := ARRAY(SELECT user_id FROM game.party_member WHERE party_id = p_party AND user_id = ANY (p_users) ORDER BY user_id);
  IF cardinality(v_seats) < GREATEST(p_min, 1) THEN RETURN jsonb_build_object('error', 'party_too_small', 'min', p_min); END IF;

  v_old := game.party_trip_close(p_party);
  INSERT INTO game.party_travel (travel_id, party_id, leader_id, game_id, room, options, min_seats, enter_by)
  VALUES (p_travel, p_party, p_leader, p_game, p_room, COALESCE(p_options, '{}'), GREATEST(p_min, 1), now() + interval '10 minutes')
  RETURNING enter_by INTO v_enter;
  INSERT INTO game.party_seat (travel_id, user_id) SELECT p_travel, unnest(v_seats);
  UPDATE game.party_member SET blocked_code = COALESCE(p_blocked->>(user_id::text), ''),
    blocked_game = CASE WHEN p_blocked ? user_id::text THEN p_game ELSE '' END
  WHERE party_id = p_party;
  RETURN v_led || jsonb_build_object('travelId', p_travel, 'enterBy', game.social_ms(v_enter), 'seats', to_jsonb(v_seats))
    || game.party_result(game.party_tell(p_party, '{}'), v_old->'drops');
END;
$fn$`,
    // For a trip that did not start: the leader named someone who cannot come.
    `CREATE OR REPLACE FUNCTION game.party_blocked_set(p_leader uuid, p_party uuid, p_game text, p_blocked jsonb) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_led jsonb := game.party_led(p_leader, p_party);
BEGIN
  IF v_led ? 'error' THEN RETURN v_led; END IF;
  UPDATE game.party_member SET blocked_game = p_game, blocked_code = p_blocked->>(user_id::text)
  WHERE party_id = p_party AND p_blocked ? user_id::text
    AND (blocked_game, blocked_code) IS DISTINCT FROM (p_game, p_blocked->>(user_id::text));
  RETURN v_led || game.party_result(CASE WHEN FOUND THEN game.party_tell(p_party, '{}') ELSE '[]'::jsonb END, '[]'::jsonb);
END;
$fn$`,
    `CREATE OR REPLACE FUNCTION game.party_travel_cancel(p_leader uuid) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_led   jsonb := game.party_led(p_leader, NULL);
  v_party uuid := (v_led->>'partyId')::uuid;
  v_trip  jsonb;
BEGIN
  IF v_led ? 'error' THEN RETURN v_led; END IF;
  v_trip := game.party_trip_close(v_party);
  RETURN v_led || game.party_result(
    CASE WHEN (v_trip->>'changed')::boolean THEN game.party_tell(v_party, '{}') ELSE '[]'::jsonb END, v_trip->'drops');
END;
$fn$`,
    `CREATE OR REPLACE FUNCTION game.party_stay(p_user uuid, p_travel uuid) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  t       game.party_travel%ROWTYPE;
  s       game.party_seat%ROWTYPE;
  v_drops jsonb := '[]';
BEGIN
  SELECT * INTO t FROM game.party_travel WHERE travel_id = p_travel;
  PERFORM game.social_lock('party', t.party_id);
  SELECT * INTO t FROM game.party_travel WHERE travel_id = p_travel;
  SELECT * INTO s FROM game.party_seat WHERE travel_id = p_travel AND user_id = p_user;
  IF NOT FOUND OR s.code = 'removed' THEN RETURN jsonb_build_object('error', 'not_on_travel'); END IF;
  IF s.state NOT IN ('held', 'entered') THEN RETURN game.party_settle(t.party_id, false, v_drops, '{}'); END IF;
  UPDATE game.party_seat SET state = 'declined', code = '' WHERE travel_id = p_travel AND user_id = p_user;
  IF t.match_id IS NOT NULL THEN
    v_drops := jsonb_build_array(jsonb_build_object('matchId', t.match_id, 'game', t.game_id, 'userId', p_user));
  END IF;
  RETURN game.party_settle(t.party_id, true, v_drops, '{}');
END;
$fn$`,
    // Login check, seat check, session, seat binding and ticket in one transaction (§6.4).
    // p_beat_sid sent a beat in the last 150 s; p_quiet_sid sent beats and stopped. p_live_match is the
    // trip's match if Nakama still has it.
    `CREATE OR REPLACE FUNCTION game.party_travel_enter(
  p_user uuid, p_travel uuid, p_game text, p_confirm boolean, p_beat_sid uuid, p_quiet_sid uuid, p_live_match text,
  p_session uuid, p_effects jsonb, p_jti uuid, p_ticket_hash text, p_login_at bigint
) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_party  uuid;
  v_trip   game.party_travel%ROWTYPE;
  v_seat   game.party_seat%ROWTYPE;
  v_open   boolean;
  v_used   uuid;
  v_result jsonb;
  v_notify jsonb;
BEGIN
  -- party_id never changes, so it can be read before the lock.
  SELECT party_id INTO v_party FROM game.party_travel WHERE travel_id = p_travel;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'not_on_travel'); END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('portal:' || p_user::text, 0));
  -- A reset holds this lock too: from here on it has either happened, or it comes after this entry.
  IF NOT game.login_ok(p_user, p_login_at) THEN RETURN jsonb_build_object('error', 'unauthorized'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('party:' || v_party::text, 0));

  SELECT * INTO v_trip FROM game.party_travel WHERE travel_id = p_travel;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'not_on_travel'); END IF;
  SELECT * INTO v_seat FROM game.party_seat WHERE travel_id = p_travel AND user_id = p_user;
  IF NOT FOUND OR v_seat.code = 'removed' THEN
    RETURN jsonb_build_object('error', 'not_on_travel');
  END IF;
  IF v_trip.game_id <> p_game THEN RETURN jsonb_build_object('error', 'travel_wrong_game'); END IF;
  IF v_seat.state IN ('failed', 'declined') THEN RETURN jsonb_build_object('error', 'travel_closed'); END IF;

  -- After the trip has closed, a held seat is over. A seat that was entered leads back to a room that runs.
  v_open := v_trip.closed_at IS NULL AND now() < v_trip.enter_by;
  IF NOT v_open AND (v_seat.state = 'held' OR v_trip.match_id IS NULL OR v_trip.match_id IS DISTINCT FROM p_live_match) THEN
    RETURN jsonb_build_object('error', 'travel_closed');
  END IF;

  IF p_confirm IS NOT TRUE THEN
    -- The game that would end. A session that sent beats and stopped has no page any more.
    SELECT s.session_id INTO v_used FROM game.game_session s
    WHERE s.user_id = p_user AND s.state = 'open' AND s.ticket_redeemed_at IS NOT NULL
      AND (s.session_id IS NOT DISTINCT FROM p_beat_sid
           OR (s.session_id IS DISTINCT FROM p_quiet_sid
               AND s.ticket_redeemed_at > now() - interval '2 hours'));
    IF v_used IS NOT NULL AND v_used IS DISTINCT FROM v_seat.sid THEN RETURN jsonb_build_object('error', 'in_game'); END IF;
    -- Entered or joined: some page has had this seat.
    IF v_seat.state <> 'held' THEN
      RETURN jsonb_build_object('error', 'already_travelling', 'inUse', v_used IS NOT NULL);
    END IF;
  END IF;

  -- Every refusal is above this line. From here the player's old session closes.
  v_result := game.open_portal(p_user, p_session, p_game, false, p_effects, p_jti);

  -- The one function that writes a ticket. It cannot refuse here: login_ok passed under the same lock.
  IF NOT game.portal_ticket_store(p_ticket_hash, p_user, p_game, p_session, false,
                                  (v_result->>'exp')::double precision, p_login_at) THEN
    RAISE EXCEPTION 'party_travel_enter: login changed under the lock';
  END IF;

  UPDATE game.party_seat
  SET sid = p_session, code = '', state = CASE WHEN state = 'joined' THEN 'joined' ELSE 'entered' END
  WHERE travel_id = p_travel AND user_id = p_user;

  v_notify := game.party_tell(v_party, '{}');
  RETURN v_result || jsonb_build_object('partyId', v_party, 'rev', v_notify->0->'rev') || game.party_result(v_notify, '[]'::jsonb);
END;
$fn$`,
    // Other members' pages receive the code, so anything that is not one is stored as 'failed'.
    `CREATE OR REPLACE FUNCTION game.party_arrived(p_user uuid, p_sid uuid, p_travel uuid, p_ok boolean, p_code text) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  t       game.party_travel%ROWTYPE;
  s       game.party_seat%ROWTYPE;
  v_state text := 'joined';
  v_code  text := '';
  v_drops jsonb := '[]';
BEGIN
  SELECT * INTO t FROM game.party_travel WHERE travel_id = p_travel;
  PERFORM game.social_lock('party', t.party_id);
  SELECT * INTO t FROM game.party_travel WHERE travel_id = p_travel;
  SELECT * INTO s FROM game.party_seat
  WHERE travel_id = p_travel AND user_id = p_user AND sid = p_sid AND state IN ('entered', 'joined');
  IF NOT FOUND OR (p_ok IS TRUE AND t.match_id IS NULL) THEN RETURN jsonb_build_object('error', 'not_on_travel'); END IF;
  IF s.state = 'joined' THEN RETURN game.party_settle(t.party_id, false, v_drops, '{}'); END IF;
  IF p_ok IS NOT TRUE THEN
    v_code := CASE WHEN p_code ~ '^[a-z0-9_]{1,40}$' THEN p_code ELSE 'failed' END;
    v_state := CASE WHEN v_code IN ('version_mismatch', 'room_failed') THEN 'entered' ELSE 'failed' END;
  END IF;
  UPDATE game.party_seat SET state = v_state, code = v_code WHERE travel_id = p_travel AND user_id = p_user;
  IF v_state = 'failed' AND t.match_id IS NOT NULL THEN
    v_drops := jsonb_build_array(jsonb_build_object('matchId', t.match_id, 'game', t.game_id, 'userId', p_user));
  END IF;
  RETURN game.party_settle(t.party_id, (s.state, s.code) IS DISTINCT FROM (v_state, v_code), v_drops, '{}');
END;
$fn$`,
    // Sets the code of the caller's entered seat, or clears it with ''.
    `CREATE OR REPLACE FUNCTION game.party_seat_code(p_user uuid, p_sid uuid, p_travel uuid, p_code text) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_party uuid;
  v_old   text;
  v_code  text := CASE WHEN COALESCE(p_code, '') ~ '^[a-z0-9_]{0,40}$' THEN COALESCE(p_code, '') ELSE 'failed' END;
BEGIN
  SELECT party_id INTO v_party FROM game.party_travel WHERE travel_id = p_travel;
  PERFORM game.social_lock('party', v_party);
  SELECT code INTO v_old FROM game.party_seat
  WHERE travel_id = p_travel AND user_id = p_user AND sid = p_sid AND state = 'entered';
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'not_on_travel'); END IF;
  UPDATE game.party_seat SET code = v_code WHERE travel_id = p_travel AND user_id = p_user;
  RETURN game.party_settle(v_party, v_old <> v_code, '[]'::jsonb, '{}');
END;
$fn$`,

    // ---------------------------------------------------------------- the room of a trip

    `CREATE OR REPLACE FUNCTION game.party_room_claim(p_travel uuid) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_party uuid;
  v_told  jsonb;
  t       game.party_travel%ROWTYPE;
BEGIN
  SELECT party_id INTO v_party FROM game.party_travel WHERE travel_id = p_travel;
  PERFORM game.social_lock('party', v_party);
  v_told := game.party_settle(v_party, false, '[]'::jsonb, '{}');
  SELECT * INTO t FROM game.party_travel WHERE travel_id = p_travel;
  IF NOT FOUND THEN RETURN v_told || jsonb_build_object('closed', true, 'code', '', 'rooms', 0); END IF;
  IF t.match_id IS NOT NULL THEN RETURN v_told || jsonb_build_object('matchId', t.match_id); END IF;
  IF t.closed_at IS NOT NULL THEN
    RETURN v_told || jsonb_build_object('closed', true, 'code', t.closed_code, 'rooms', t.rooms);
  END IF;
  IF t.creating_at > now() - interval '10 seconds' THEN
    RETURN v_told || jsonb_build_object('wait', true,
      'ageMs', GREATEST(0, floor(extract(epoch FROM now() - t.creating_at) * 1000)));
  END IF;
  UPDATE game.party_travel SET creating_at = now() WHERE travel_id = p_travel;
  RETURN v_told || jsonb_build_object('create', true, 'leaderId', t.leader_id, 'options', t.options,
    'roster', (SELECT jsonb_agg(s.user_id ORDER BY s.user_id) FROM game.party_seat s
               WHERE s.travel_id = p_travel AND game.party_seat_live(s.state, s.code, t.enter_by)));
END;
$fn$`,
    `CREATE OR REPLACE FUNCTION game.party_room_store(p_travel uuid, p_match text) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_party  uuid;
  v_stored boolean;
BEGIN
  SELECT party_id INTO v_party FROM game.party_travel WHERE travel_id = p_travel;
  IF NOT FOUND THEN RETURN jsonb_build_object('stored', false, 'roster', '[]'::jsonb); END IF;
  PERFORM game.social_lock('party', v_party);
  UPDATE game.party_travel SET match_id = p_match, rooms = rooms + 1, creating_at = NULL
  WHERE travel_id = p_travel AND match_id IS NULL AND closed_at IS NULL;
  v_stored := FOUND;
  RETURN jsonb_build_object('stored', v_stored,
    'roster', (SELECT COALESCE(jsonb_agg(s.user_id ORDER BY s.user_id), '[]'::jsonb)
               FROM game.party_seat s JOIN game.party_travel t USING (travel_id)
               WHERE s.travel_id = p_travel AND game.party_seat_live(s.state, s.code, t.enter_by)));
END;
$fn$`,
    `CREATE OR REPLACE FUNCTION game.party_room_free(p_travel uuid) RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM game.social_lock('party', (SELECT party_id FROM game.party_travel WHERE travel_id = p_travel));
  UPDATE game.party_travel SET creating_at = NULL WHERE travel_id = p_travel AND match_id IS NULL;
END;
$fn$`,
    // The match of a trip is gone. 'retry': another room may be made. 'ended': it is over.
    `CREATE OR REPLACE FUNCTION game.party_room_gone(p_travel uuid, p_match text) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  t        game.party_travel%ROWTYPE;
  v_notify jsonb := '[]';
  v_result text := 'ended';
BEGIN
  PERFORM game.social_lock('party', (SELECT party_id FROM game.party_travel WHERE travel_id = p_travel));
  SELECT * INTO t FROM game.party_travel WHERE travel_id = p_travel;
  IF FOUND AND (p_match IS NULL OR t.match_id IS DISTINCT FROM p_match) THEN
    v_result := 'retry';  -- someone was here first
  ELSIF FOUND AND t.closed_at IS NULL THEN
    IF t.rooms >= 3 OR now() >= t.enter_by
       OR EXISTS (SELECT 1 FROM game.party_seat WHERE travel_id = p_travel AND state = 'joined') THEN
      UPDATE game.party_travel SET closed_at = now() WHERE travel_id = p_travel;
      v_notify := game.party_tell(t.party_id, '{}');
    ELSE
      UPDATE game.party_travel SET match_id = NULL, creating_at = NULL WHERE travel_id = p_travel;
      -- Nobody can walk into the old room any more, and the next one opens without them.
      UPDATE game.party_seat SET drop_due = false WHERE travel_id = p_travel AND drop_due;
      v_result := 'retry';
    END IF;
  END IF;
  RETURN jsonb_build_object('result', v_result) || game.party_result(v_notify, '[]'::jsonb);
END;
$fn$`,

    // ---------------------------------------------------------------- reading

    `CREATE OR REPLACE FUNCTION game.party_arrival_read(p_user uuid, p_sid uuid) RETURNS jsonb LANGUAGE sql STABLE AS $fn$
  SELECT jsonb_build_object('travelId', t.travel_id, 'partyId', t.party_id, 'leaderId', t.leader_id, 'game', t.game_id,
    'room', t.room, 'matchId', t.match_id, 'options', t.options, 'enterBy', game.social_ms(t.enter_by),
    'closed', t.closed_at IS NOT NULL, 'closedCode', t.closed_code, 'rooms', t.rooms, 'state', s.state, 'code', s.code,
    'roster', (SELECT COALESCE(jsonb_agg(r.user_id ORDER BY r.user_id), '[]'::jsonb) FROM game.party_seat r
               WHERE r.travel_id = t.travel_id AND game.party_seat_live(r.state, r.code, t.enter_by)
                 AND NOT (r.state = 'held' AND t.closed_at IS NOT NULL)))
  FROM game.party_seat s JOIN game.party_travel t USING (travel_id)
  WHERE s.sid = p_sid AND s.user_id = p_user AND s.state <> 'declined'
$fn$`,
    `CREATE OR REPLACE FUNCTION game.party_trip_json(t game.party_travel) RETURNS jsonb LANGUAGE sql STABLE AS $fn$
  SELECT jsonb_build_object('travelId', t.travel_id, 'game', t.game_id, 'room', t.room, 'matchId', t.match_id,
    'enterBy', game.social_ms(t.enter_by), 'rooms', t.rooms, 'closedAt', game.social_ms(t.closed_at),
    'seats', (SELECT COALESCE(jsonb_agg(jsonb_build_object('userId', s.user_id,
                'state', CASE WHEN s.code = 'removed' THEN 'failed' ELSE s.state END, 'code', s.code) ORDER BY s.user_id), '[]'::jsonb)
              FROM game.party_seat s WHERE s.travel_id = t.travel_id))
$fn$`,
    // One statement, so one moment: members, trips and seats belong together.
    `CREATE OR REPLACE FUNCTION game.party_read(p_user uuid) RETURNS jsonb LANGUAGE sql STABLE AS $fn$
  SELECT jsonb_build_object(
    'invites', (SELECT count(*) FROM game.party_invite WHERE to_user = p_user AND expires_at > now()),
    'nextInvite', (SELECT game.social_ms(min(expires_at)) FROM game.party_invite WHERE to_user = p_user AND expires_at > now()),
    'party', (
      SELECT jsonb_build_object('partyId', p.party_id, 'leaderId', p.leader_id, 'rev', p.rev, 'open', p.open_to, 'kicked', to_jsonb(p.kicked),
        'members', (SELECT jsonb_agg(jsonb_build_object('userId', m.user_id, 'username', COALESCE(u.username, ''),
                      'away', NOT game.party_here(m.seen_at), 'stale', m.seen_at < now() - interval '30 minutes',
                      'blockedGame', m.blocked_game, 'blockedCode', m.blocked_code) ORDER BY m.joined_at, m.user_id)
                    FROM game.party_member m LEFT JOIN users u ON u.id = m.user_id WHERE m.party_id = p.party_id),
        'trip', (SELECT game.party_trip_json(t) FROM game.party_travel t WHERE t.party_id = p.party_id AND t.closed_at IS NULL),
        'closed', (SELECT COALESCE(jsonb_agg(game.party_trip_json(c.t) ORDER BY (c.t).created_at DESC), '[]'::jsonb)
                   FROM (SELECT t FROM game.party_travel t JOIN game.party_seat s USING (travel_id)
                         WHERE t.party_id = p.party_id AND t.closed_at IS NOT NULL AND t.match_id IS NOT NULL
                           AND s.user_id = p_user AND s.state IN ('entered', 'joined') AND s.code <> 'removed'
                         ORDER BY t.created_at DESC LIMIT 5) c))
      FROM game.party p JOIN game.party_member me USING (party_id) WHERE me.user_id = p_user))
$fn$`,

    // ---------------------------------------------------------------- clean-up

    // One party, in its own transaction. False: someone is changing it, so it waits for the next hour.
    `CREATE OR REPLACE FUNCTION game.party_clean(p_party uuid) RETURNS boolean LANGUAGE plpgsql AS $fn$
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('party:' || p_party::text, 0)) THEN RETURN false; END IF;
  DELETE FROM game.party_travel
  WHERE party_id = p_party AND (closed_at < now() - interval '1 day' OR created_at < now() - interval '2 days');
  DELETE FROM game.party_invite WHERE party_id = p_party AND expires_at <= now();
  PERFORM 1 FROM game.party_member WHERE party_id = p_party FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM game.party_member WHERE party_id = p_party AND seen_at >= now() - interval '1 day') THEN
    PERFORM game.party_end(p_party, '{}');
  END IF;
  RETURN true;
END;
$fn$`,
    `CREATE OR REPLACE FUNCTION game.social_clean_list(p_limit integer) RETURNS jsonb LANGUAGE sql STABLE AS $fn$
  SELECT COALESCE(jsonb_agg(d.party_id), '[]'::jsonb) FROM (
    SELECT party_id FROM game.party_travel WHERE closed_at < now() - interval '1 day' OR created_at < now() - interval '2 days'
    UNION
    SELECT party_id FROM game.party_invite WHERE expires_at <= now()
    UNION
    SELECT p.party_id FROM game.party p
    WHERE NOT EXISTS (SELECT 1 FROM game.party_member m WHERE m.party_id = p.party_id AND m.seen_at >= now() - interval '1 day')
    LIMIT p_limit
  ) d
$fn$`,
    // For a deleted account: afterwards none of these tables has its id. New invites to it can still be
    // written until its friends are gone; nobody but the account itself could use one, and the clean-up
    // runs once more a day later. The trips it led get no other leader: the 4 a minute and 30 an hour are
    // counted by leader_id, and whoever leads the party now has not started them.
    `CREATE OR REPLACE FUNCTION game.social_erase(p_user uuid) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_parties uuid[];
  v_party   uuid;
  v_step    jsonb;
  v_changed boolean;
  v_notify  jsonb := '[]';
  v_drops   jsonb := '[]';
BEGIN
  PERFORM game.social_lock('party-user', p_user);
  SELECT COALESCE(array_agg(x.party_id), '{}') INTO v_parties FROM (
    SELECT party_id FROM game.party_member WHERE user_id = p_user
    UNION
    SELECT party_id FROM game.party_invite WHERE p_user IN (from_user, to_user)
    UNION
    SELECT t.party_id FROM game.party_travel t JOIN game.party_seat s USING (travel_id) WHERE s.user_id = p_user
    UNION
    SELECT party_id FROM game.party_travel WHERE leader_id = p_user
    UNION
    SELECT party_id FROM game.party WHERE p_user = ANY (kicked)
  ) x;
  PERFORM game.social_lock('party', VARIADIC v_parties);
  FOREACH v_party IN ARRAY v_parties LOOP
    -- party_out first: it reads the seats to know which rooms have to hear of it.
    v_step := game.party_out(v_party, p_user);
    v_notify := v_notify || (v_step->'notify');
    v_drops := v_drops || (v_step->'drops');
    DELETE FROM game.party_seat s USING game.party_travel t
    WHERE t.travel_id = s.travel_id AND t.party_id = v_party AND s.user_id = p_user;
    v_changed := FOUND;
    UPDATE game.party_travel SET leader_id = '00000000-0000-0000-0000-000000000000' WHERE party_id = v_party AND leader_id = p_user;
    UPDATE game.party SET kicked = array_remove(kicked, p_user) WHERE party_id = v_party AND p_user = ANY (kicked);
    v_step := game.party_settle(v_party, v_changed OR FOUND, '[]'::jsonb, '{}');
    v_notify := v_notify || (v_step->'notify');
    v_drops := v_drops || (v_step->'drops');
  END LOOP;
  DELETE FROM game.party_invite WHERE p_user IN (from_user, to_user);
  DELETE FROM game.party_ask WHERE p_user IN (from_user, to_user);
  DELETE FROM game.friend_ask WHERE p_user IN (from_user, to_user);
  DELETE FROM game.social_prefs WHERE user_id = p_user;
  DELETE FROM game.social_signed_out WHERE user_id = p_user;
  RETURN game.party_result(v_notify, v_drops);
END;
$fn$`,
    // 0092's function (0091's, and the loadout) with one line more. A server that is rolled back to an older release
    // deletes an account with this function only. A test compares them: a change in 0091 or 0092 has to come here too.
    // Second in the order of the locks, after portal:. HubParty.erase has run before it on this release, so the line
    // finds nothing then, and no message of its answer is lost.
    `CREATE OR REPLACE FUNCTION game.account_erase_run(p_user uuid)
RETURNS boolean LANGUAGE plpgsql AS $fn$
BEGIN
  IF EXISTS (SELECT 1 FROM users WHERE id = p_user) THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('portal:' || p_user::text, 0));
  PERFORM game.social_erase(p_user);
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
