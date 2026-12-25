// Migration 0093 on a real Postgres: friend requests, parties, trips, their rooms and the clean-up,
// called as the RPCs call them (docs/contracts/social-travel.md §13, tests 11 to 19). The races use
// connections that stay open: the first holds its transaction, the second must be seen waiting for it.
//
//   PARTY_SEED=<n>   repeats the random mix of test 15 with the same choices
import assert from 'node:assert/strict';
import { addUser, befriend, blockEdge, count, freshPg, seedTickets, uuid, type Pg, type PgSession, type Transform } from './rig';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;
type Call = [name: string, ...args: unknown[]];

const COOP = 'sproto-coop-battle';
const RACER = 'sproto-racer';

// ---------------------------------------------------------------- the upgrade of a database in use

function swap(source: string, from: string, to: string): string {
  assert.equal(source.split(from).length, 2, `the built module has one: ${from}`);
  return source.replace(from, () => to);
}
/** The release before 0093: no later migration, and no parties to look after at boot. */
const release0092: Transform = (source) => swap(
  swap(source, 'MIGRATIONS.concat(REGISTERED)', 'MIGRATIONS.concat(REGISTERED).filter(function (m) { return migrationNumber(m.id) < 93; })'),
  'nk.sqlExec("UPDATE game.party_member SET seen_at = now()", []);', '');
const pg = freshPg('party', undefined, release0092);
{
  const errorsOf = (mod: Pg['mod']) => mod.logger.lines.filter((line) => line.level === 'error').map((line) => line.message);
  // Without seen_at, which every boot sets.
  // Without what every boot writes: seen_at, and the row that says when the hub started.
  const digest = (table: string) => pg.run(`SELECT count(*) || ' ' || md5(string_agg(j, '|' ORDER BY j)) AS d FROM (SELECT (to_jsonb(t) - 'seen_at')::text AS j FROM game.${table} t WHERE to_jsonb(t)->>'name' IS DISTINCT FROM 'social_boot') q`)[0]!.d!;
  const catalog = () => pg.run(`
    SELECT conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid) AS line FROM pg_constraint WHERE connamespace = 'game'::regnamespace
    UNION ALL SELECT pg_get_functiondef(oid) FROM pg_proc WHERE pronamespace = 'game'::regnamespace AND prokind = 'f'
    UNION ALL SELECT indexdef FROM pg_indexes WHERE schemaname = 'game'
    UNION ALL SELECT table_name || ' ' || column_name || ' ' || data_type || ' ' || is_nullable || ' ' || COALESCE(column_default, '')
      FROM information_schema.columns WHERE table_schema = 'game' ORDER BY 1`).map((row) => row.line!);

  assert.equal(pg.run("SELECT to_regclass('game.party') IS NULL AS missing")[0]!.missing, 't');
  const [ann, bob] = [addUser(pg, 'old_ann'), addUser(pg, 'old_bob')];
  for (const user of [ann, bob]) {
    seedTickets(pg, user, 'nobu', 30);
    pg.run('SELECT game.open_portal($1::uuid, $2::uuid, $3, false, $4::jsonb, $5::uuid)', [user, uuid(3), 'nobu', '{}', uuid(3)]);
  }
  const kept = ['game_session', 'tickets_balance', 'tickets_ledger', 'game_ref'];
  const [rows, before] = [kept.map(digest), catalog()];

  assert.deepEqual(errorsOf(pg.reload()), []);
  assert.deepEqual(kept.map(digest), rows, 'players and sessions are as they were');
  const after = catalog();
  // One function has more lines: the one that deletes an account, for a server that is rolled back. One is 0093's, the other 0096's.
  const without = after.map((line) => line.replace('  PERFORM game.social_erase(p_user);\n', '').replace('  DELETE FROM game.fighter_rating WHERE user_id = p_user;\n', ''));
  assert.equal(after.filter((line, i) => line !== without[i]).length, 1);
  assert.deepEqual(before.filter((line) => !without.includes(line)), [], 'no other change to a table, constraint, index or function of before');
  const flags = () => pg.run("SELECT key, state FROM game.server_flags WHERE key ~ '^(social|party)_' ORDER BY key").map((row) => `${row.key} ${row.state}`);
  assert.deepEqual(flags(), ['party_coop_battle off', 'social_friends off', 'social_party off']);
  assert.equal(count(pg, "SELECT 1 FROM game.maint_sweep WHERE name = 'social' AND ran_at > now() - interval '1 hour'"), 1);

  // Again on a database that has it and uses it.
  befriend(pg, ann, bob);
  pg.run("UPDATE game.server_flags SET state = 'on' WHERE key = 'social_party'");
  pg.run("UPDATE game.maint_sweep SET ran_at = now() - interval '3 days' WHERE name = 'social'");
  pg.run("INSERT INTO game.social_prefs (user_id, presence) VALUES ($1::uuid, 'nobody')", [ann]);
  pg.run('SELECT game.party_invite_send($1::uuid, $2::uuid, $3::uuid, $4::uuid, true)', [ann, bob, uuid(4), uuid(5)]);
  const own = [...kept, 'party', 'party_member', 'party_invite', 'party_ask', 'social_prefs', 'server_flags', 'maint_sweep'];
  pg.run("UPDATE game.party_member SET seen_at = now() - interval '1 hour'");
  const [used, whole] = [own.map(digest), catalog()];
  pg.run("DELETE FROM game.schema_migrations WHERE split_part(id, '_', 1)::int >= 93");
  assert.deepEqual(errorsOf(pg.reload()), []);
  assert.deepEqual(own.map(digest), used, 'a second run changes no row, also not a flag somebody switched');
  assert.deepEqual(catalog(), whole);
  assert.equal(count(pg, "SELECT 1 FROM game.party_member WHERE seen_at > now() - interval '1 minute'"), 1, 'a boot counts everybody as here');
  pg.run("UPDATE game.server_flags SET state = 'off' WHERE key = 'social_party'");
  pg.run('SELECT game.social_erase($1::uuid)', [ann]);
}

// ---------------------------------------------------------------- the rig: friend calls and user_edge

{
  const edges = () => pg.run("SELECT right(source_id::text, 2) || '>' || right(destination_id::text, 2) || ' ' || state AS e FROM user_edge WHERE source_id = ANY ($1::uuid[]) ORDER BY 1", [`{${a},${b}}`]).map((row) => row.e);
  const [a, b] = [addUser(pg, 'edge_a'), addUser(pg, 'edge_b')];
  const [x, y] = [a.slice(-2), b.slice(-2)];
  type Friend = (user: string, name: string, ids: string[], names?: null, metadata?: object) => void;
  const calls = (mod: Pg['mod']) => mod.nk as unknown as Record<'friendsAdd' | 'friendsDelete' | 'friendsBlock', Friend>;
  const [first, second] = [calls(pg.mod), calls(pg.reload())];
  first.friendsAdd(a, 'a', [b], null, {});
  assert.deepEqual(edges(), [`${x}>${y} 1`, `${y}>${x} 2`]);
  second.friendsAdd(b, 'b', [a], null, {});
  assert.deepEqual(edges(), [`${x}>${y} 0`, `${y}>${x} 0`], 'a module from reload() knows the request and writes the same table');
  first.friendsBlock(a, 'a', [b]);
  assert.deepEqual(edges(), [`${x}>${y} 3`]);
  first.friendsDelete(a, 'a', [b]);
  assert.deepEqual(edges(), []);
  befriend(pg, a, b);
  blockEdge(pg, b, a);
  assert.deepEqual(edges(), [`${y}>${x} 3`]);
  assert.equal(pg.mod.nk.friends.get(b)!.friends[0]!.state, 3);
}

// ---------------------------------------------------------------- connections

const db = pg.session();
const [holder, waiter] = [pg.session(), pg.session()];
const pool = Array.from({ length: 10 }, () => pg.session());

const literal = (arg: unknown) => (Array.isArray(arg) ? `{${arg.join(',')}}` : arg);
const text = ([name, ...args]: Call): [string, unknown[]] => [`SELECT game.${name}(${args.map((_, i) => `$${i + 1}`).join(', ')})::text`, args.map(literal)];
const json = (lines: string[]): Json => (lines.length ? JSON.parse(lines[0]!) : null);
/** A call may refuse. It may not raise: a deadlock or a broken key is a mistake in the function. */
async function answerTo([name]: Call, lines: Promise<string[]>): Promise<Json> {
  return json(await lines.catch((error: Error) => assert.fail(`${name} raised ${error.message}`)));
}
const send = (at: PgSession, call: Call): Promise<Json> => answerTo(call, at.run(...text(call)));
const sql = (name: string, ...args: unknown[]) => send(db, [name, ...args]);

/** The rows of a SELECT, each cell as text. */
async function read(at: PgSession, query: string, args: unknown[] = []): Promise<Record<string, string | null>[]> {
  const lines = await at.run(`SELECT (SELECT json_object_agg(key, value) FROM json_each_text(row_to_json(q))) FROM (${query}) q`, args.map(literal));
  return lines.map((line) => JSON.parse(line));
}
const rows = (query: string, args: unknown[] = []) => read(db, query, args);
const write = (query: string, args: unknown[] = []) => db.run(query, args.map(literal));
const one = async (query: string, args: unknown[] = []) => Object.values((await rows(query, args))[0] ?? { none: null })[0]!;
const pause = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });
/** True when `running` ends although somebody holds a lock. */
const ends = (running: Promise<unknown>) => Promise.race([running.then(() => true), pause(20_000).then(() => false)]);

const LOCK = 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))';

/** `first` keeps its transaction open, `second` has to wait for it, then both finish. */
async function race(first: Call, second: Call, lock = 'advisory'): Promise<[Json, Json]> {
  await holder.run('BEGIN');
  const a = await send(holder, first);
  await waiter.waits(...text(second));
  assert.deepEqual(await rows("SELECT wait_event FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"), [{ wait_event: lock }]);
  await holder.run('COMMIT');
  const answer: [Json, Json] = [a, await answerTo(second, waiter.done())];
  await sound();
  return answer;
}

/** All calls wait for the same locks and are let go at once. */
async function together(locks: string[], calls: Call[]): Promise<Json[]> {
  await holder.run('BEGIN');
  for (const key of locks) await holder.run(LOCK, [key]);
  const used = pool.slice(0, calls.length);
  await Promise.all(calls.map((call, i) => used[i]!.waits(...text(call))));
  await holder.run('COMMIT');
  return Promise.all(calls.map((call, i) => answerTo(call, used[i]!.done())));
}

/** What must hold at any moment, in one statement and so on one snapshot. */
const UNSOUND = `
  SELECT 'two open sessions ' || user_id AS what FROM game.game_session WHERE state = 'open' GROUP BY user_id HAVING count(*) > 1
  UNION ALL SELECT 'seat with a foreign session ' || s.user_id FROM game.party_seat s JOIN game.party_travel t USING (travel_id)
    WHERE s.state IN ('entered', 'joined') AND NOT EXISTS (SELECT 1 FROM game.game_session g WHERE g.session_id = s.sid AND g.user_id = s.user_id AND g.game_id = t.game_id)
  UNION ALL SELECT 'seat without a place in the party ' || s.user_id FROM game.party_seat s JOIN game.party_travel t USING (travel_id) JOIN game.party p USING (party_id)
    WHERE s.state IN ('held', 'entered') AND NOT EXISTS (SELECT 1 FROM game.party_member m WHERE m.party_id = p.party_id AND m.user_id = s.user_id)
  UNION ALL SELECT 'party without its leader ' || party_id FROM game.party p
    WHERE NOT EXISTS (SELECT 1 FROM game.party_member m WHERE m.party_id = p.party_id AND m.user_id = p.leader_id)
  UNION ALL SELECT 'party over six ' || party_id FROM game.party_member GROUP BY party_id HAVING count(*) > 6
  UNION ALL SELECT 'open trip without a party ' || travel_id FROM game.party_travel t
    WHERE closed_at IS NULL AND NOT EXISTS (SELECT 1 FROM game.party p WHERE p.party_id = t.party_id)
  UNION ALL SELECT 'more than three rooms ' || travel_id FROM game.party_travel WHERE rooms > 3
  UNION ALL SELECT 'invite to a member ' || i.to_user FROM game.party_invite i JOIN game.party_member m ON m.party_id = i.party_id AND m.user_id = i.to_user`;
const sound = async () => assert.deepEqual((await rows(UNSOUND)).map((row) => row.what), []);

// ---------------------------------------------------------------- people, parties, trips

const LOGIN = 1_700_000_000;
const NONE = { notify: [], drops: [] };
const by = (ids: string[]) => [...ids].sort();
const drop = (matchId: string, userId: string, game = COOP) => ({ matchId, game, userId });
let names = 0;

async function people(n: number): Promise<string[]> {
  const ids = Array.from({ length: n }, () => uuid(1));
  await write(`INSERT INTO users (id, username) VALUES ${ids.map((id) => `('${id}', 'p${(names += 1)}')`).join(', ')}`);
  return ids;
}
let positions = 10_000; // above the ones that test 13 makes in bulk
async function edge(from: string, to: string, state: number | null): Promise<void> {
  await write('DELETE FROM user_edge WHERE source_id = $1 AND destination_id = $2', [from, to]);
  if (state !== null) await write('INSERT INTO user_edge (source_id, destination_id, state, position) VALUES ($1, $2, $3, $4)', [from, to, state, (positions += 1)]);
}
async function friends(a: string, ...others: string[]): Promise<void> {
  for (const other of others) { await edge(a, other, 0); await edge(other, a, 0); }
}
async function blocks(from: string, to: string): Promise<void> {
  await edge(from, to, 3);
  await edge(to, from, null);
}

interface Party { id: string; users: string[] }
/** A party as it would be after an hour together: the first leads, and they joined in order. */
async function partyOf(users: string[] | number): Promise<Party> {
  const list = typeof users === 'number' ? await people(users) : users;
  const id = uuid(4);
  await write("INSERT INTO game.party (party_id, leader_id, created_at) VALUES ($1, $2, now() - interval '1 hour')", [id, list[0]]);
  await write(`INSERT INTO game.party_member (user_id, party_id, joined_at) VALUES ${list.map((user, i) => `('${user}', '${id}', now() - interval '1 hour' + interval '${i} minutes')`).join(', ')}`);
  return { id, users: list };
}
const silent = (user: string, age: string) => write('UPDATE game.party_member SET seen_at = now() - $2::interval WHERE user_id = $1', [user, age]);
const members = async (party: string) => (await rows('SELECT user_id FROM game.party_member WHERE party_id = $1 ORDER BY joined_at, user_id', [party])).map((row) => row.user_id!);
const partyOfUser = (user: string) => one('SELECT party_id FROM game.party_member WHERE user_id = $1', [user]);
const leader = (party: string) => one('SELECT leader_id FROM game.party WHERE party_id = $1', [party]);
const rev = async (party: string) => Number(await one('SELECT rev FROM game.party WHERE party_id = $1', [party]));
const told = (party: string, at: number, users: string[]) => [{ partyId: party, rev: at, users: by(users) }];
async function invite(party: string, from: string, to: string, expires = '10 minutes'): Promise<string> {
  const id = uuid(5);
  await write('INSERT INTO game.party_invite (invite_id, party_id, from_user, to_user, expires_at) VALUES ($1, $2, $3, $4, now() + $5::interval)', [id, party, from, to, expires]);
  return id;
}
/** Every row of this area, to show that a refusal changed nothing. */
const OURS = ['party', 'party_member', 'party_invite', 'party_ask', 'party_travel', 'party_seat', 'friend_ask', 'social_prefs'];
const TABLES = [...OURS, 'game_session', 'auth_ticket'];
const state = async () => (await rows(`SELECT ${TABLES.map((table) => `(SELECT md5(string_agg(to_jsonb(t)::text, '|' ORDER BY to_jsonb(t)::text)) FROM game.${table} t) AS ${table}`).join(', ')}`))[0];
async function refused(call: Call, error: string, details: object = {}): Promise<void> {
  const before = await state();
  assert.deepEqual(await sql(...call), { error, ...details }, `${call[0]}: ${error}`);
  assert.deepEqual(await state(), before, `${call[0]}: a refusal changes nothing`);
}

interface TripOptions { game?: string; room?: string; min?: number; users?: string[] }
async function trip(party: Party, o: TripOptions = {}): Promise<string> {
  const id = uuid(6);
  const lead = await leader(party.id);
  const opened = await sql('party_travel_open', lead, party.id, id, o.game ?? COOP, o.room ?? 'private', o.min ?? 1, {}, o.users ?? party.users, {});
  assert.equal(opened.error, undefined, JSON.stringify(opened));
  return id;
}
interface EnterOptions { game?: string; confirm?: boolean | null; beat?: string | null; quiet?: string | null; live?: string | null; login?: number | null; sid?: string }
function entry(user: string, travel: string, o: EnterOptions = {}): Call {
  const hash = `${uuid(7)}${uuid(7)}`.replace(/-/g, '');
  return ['party_travel_enter', user, travel, o.game ?? COOP, o.confirm === undefined ? false : o.confirm, o.beat ?? null, o.quiet ?? null, o.live ?? null,
    o.sid ?? uuid(3), { boost: 1 }, uuid(7), hash, o.login === undefined ? LOGIN : o.login];
}
const sidOf = (call: Call) => call[8] as string;
/** Enters and signs in on the page. Answers the session id. */
async function enter(user: string, travel: string, o: EnterOptions = {}): Promise<string> {
  const call = entry(user, travel, o);
  const answer = await sql(...call);
  assert.equal(answer.error, undefined, JSON.stringify(answer));
  await redeem(sidOf(call));
  return sidOf(call);
}
const redeem = (sid: string, age = '0 seconds') => write('UPDATE game.game_session SET ticket_redeemed_at = now() - $2::interval WHERE session_id = $1', [sid, age]);
const plainEntry = (user: string, game = 'nobu', sid = uuid(3)): Call => ['open_portal', user, sid, game, false, {}, uuid(7)];
/** A player in the middle of another game. */
async function playing(user: string, game = 'nobu', age = '1 minute'): Promise<string> {
  const call = plainEntry(user, game);
  await sql(...call);
  await redeem(call[2] as string, age);
  return call[2] as string;
}
const openSession = (user: string) => one("SELECT session_id FROM game.game_session WHERE user_id = $1 AND state = 'open'", [user]);
const seat = async (travel: string, user: string) => one("SELECT state || ' ' || code FROM game.party_seat WHERE travel_id = $1 AND user_id = $2", [travel, user]);
const closed = async (travel: string) => one("SELECT CASE WHEN closed_at IS NULL THEN 'open' ELSE 'closed ' || closed_code END FROM game.party_travel WHERE travel_id = $1", [travel]);
const past = (travel: string) => write("UPDATE game.party_travel SET enter_by = now() - interval '1 second' WHERE travel_id = $1", [travel]);
async function room(travel: string): Promise<string> {
  const match = `${uuid(8)}.nakama`;
  assert.equal((await sql('party_room_claim', travel)).create, true);
  assert.equal((await sql('party_room_store', travel, match)).stored, true);
  return match;
}

// ---------------------------------------------------------------- friend requests

{
  const [me, ann, bob, cem, dee] = await people(5) as [string, string, string, string, string];
  const hidden = (to: string) => one('SELECT hidden FROM game.friend_ask WHERE from_user = $1 AND to_user = $2', [me, to]);

  assert.deepEqual(await sql('friend_ask_claim', me, ann, false), { state: 'new', hidden: false });
  // On its way to Nakama it waits already, as a request to someone who blocks does. One that never got there does not.
  assert.deepEqual(await sql('friend_ask_claim', me, ann, false), { state: 'waiting' });
  await write("UPDATE game.friend_ask SET asked_at = asked_at - interval '11 seconds' WHERE from_user = $1", [me]);
  await refused(['friend_ask_claim', me, ann, false], 'rate_limited', { retryAt: Number(await one("SELECT floor(extract(epoch FROM asked_at + interval '24 hours') * 1000)::bigint FROM game.friend_ask WHERE from_user = $1", [me])) });
  await edge(me, ann, 1); await edge(ann, me, 2);
  assert.deepEqual(await sql('friend_ask_claim', me, ann, false), { state: 'waiting' });
  assert.deepEqual(await sql('friend_ask_claim', ann, me, false), { state: 'accept' });
  assert.equal(await one('SELECT count(*) FROM game.friend_ask WHERE from_user = $1', [ann]), '0', 'an accept is no request');
  await friends(me, ann);
  assert.deepEqual(await sql('friend_ask_claim', me, ann, false), { state: 'friends' });

  // Someone who blocked the sender: the same answer the next time, and the row stays hidden.
  await blocks(bob, me);
  assert.deepEqual(await sql('friend_ask_claim', me, bob, false), { state: 'new', hidden: true });
  assert.deepEqual(await sql('friend_ask_claim', me, bob, false), { state: 'waiting' });
  // Unblocked, and they ask themselves: accepted, and the hidden row is an ordinary one again.
  await edge(bob, me, 1); await edge(me, bob, 2);
  assert.equal(await hidden(bob), 'true');
  assert.deepEqual(await sql('friend_ask_claim', me, bob, false), { state: 'accept' });
  assert.equal(await hidden(bob), 'false');
  await write('UPDATE game.friend_ask SET hidden = true WHERE from_user = $1 AND to_user = $2', [me, bob]);
  await friends(me, bob);
  assert.deepEqual(await sql('friend_ask_claim', me, bob, null), { state: 'friends' });
  assert.equal(await hidden(bob), 'false');

  await blocks(me, cem);
  await refused(['friend_ask_claim', me, cem, false], 'blocked_by_you');
  // Also with a hidden row of the same moment: it would show that the other person blocks too.
  await write('INSERT INTO game.friend_ask (from_user, to_user, hidden) VALUES ($1, $2, true)', [me, cem]);
  await refused(['friend_ask_claim', me, cem, false], 'blocked_by_you');

  // Taken back after Nakama threw: at once possible again, also on the People's Bitcoin allowance.
  assert.equal((await sql('friend_ask_claim', me, dee, true)).state, 'new');
  assert.equal(await one('SELECT pb_moved FROM game.social_prefs WHERE user_id = $1', [me]), '1');
  for (let i = 0; i < 2; i += 1) assert.equal(await sql('friend_ask_undo', me, dee), null);
  assert.equal(await one('SELECT pb_moved FROM game.social_prefs WHERE user_id = $1', [me]), '0');
  assert.equal((await sql('friend_ask_claim', me, dee, false)).state, 'new');
  // After a day the same person can be asked again.
  await write("UPDATE game.friend_ask SET asked_at = now() - interval '24 hours 1 second' WHERE from_user = $1 AND to_user = $2", [me, dee]);
  assert.deepEqual(await sql('friend_ask_claim', me, dee, false), { state: 'new', hidden: false });
}

// 13. Ten requests at the same moment: every limit holds exactly.
{
  const edges = (me: string, n: number, s: number) => write('INSERT INTO user_edge (source_id, destination_id, state, position) SELECT $1, gen_random_uuid(), $3, g FROM generate_series(1, $2::int) g', [me, n, s]);
  const asked = (me: string, n: number, age: string, extra = 'false, false') => write(`INSERT INTO game.friend_ask (from_user, to_user, asked_at, hidden, moved) SELECT $1, gen_random_uuid(), now() - $3::interval, ${extra} FROM generate_series(1, $2::int)`, [me, n, age]);
  const tally = (answers: Json[]) => answers.reduce((sum: Record<string, number>, a) => ({ ...sum, [a.state ?? a.error]: (sum[a.state ?? a.error] ?? 0) + 1 }), {});
  const ten = async (me: string, moved = false, same = false) => {
    const to = await people(10);
    return tally(await together([`friend-ask:${me}`], to.map((id) => ['friend_ask_claim', me, same ? to[0] : id, moved])));
  };
  const [hour, full, hid, all, pb, twice, yes] = await people(7) as [string, string, string, string, string, string, string];

  await asked(hour, 5, '59 minutes'); await asked(hour, 9, '61 minutes'); await asked(hour, 9, '1 minute', 'false, true');
  assert.deepEqual(await ten(hour), { new: 5, rate_limited: 5 }, 'ten an hour');
  const [next] = await people(1);
  const limited = await sql('friend_ask_claim', hour, next, false);
  assert.equal(limited.retryAt, Number(await one("SELECT floor(extract(epoch FROM min(asked_at) + interval '1 hour') * 1000)::bigint FROM (SELECT asked_at FROM game.friend_ask WHERE from_user = $1 AND NOT moved ORDER BY asked_at DESC LIMIT 10) q", [hour])));

  // The edges are written by Nakama after the claim, so none of the ten can see the others there.
  await edges(full, 45, 1);
  assert.deepEqual(await ten(full), { new: 5, requests_full: 5 }, 'fifty waiting requests');
  await edges(hid, 30, 1); await asked(hid, 15, '3 days', 'true, false');
  assert.deepEqual(await ten(hid), { new: 5, requests_full: 5 }, 'hidden ones count');
  await edges(all, 180, 0); await edges(all, 15, 1);
  assert.deepEqual(await ten(all), { new: 5, friends_full: 5 }, 'two hundred friends and requests');
  await write('INSERT INTO game.social_prefs (user_id, pb_moved) VALUES ($1, 45)', [pb]);
  assert.deepEqual(await ten(pb, true), { new: 5, rate_limited: 5 }, "fifty from People's Bitcoin, outside the hourly count");
  assert.deepEqual(await sql('friend_ask_claim', pb, next, true), { error: 'rate_limited' });
  assert.deepEqual(await ten(twice, false, true), { new: 1, waiting: 9 }, 'one per person');

  // Forty waiting requests can all be accepted, with every limit of the caller's own used up but the two hundred.
  await edges(yes, 50, 1); await edges(yes, 110, 0); await asked(yes, 10, '1 minute');
  const senders = await people(41);
  for (const sender of senders) await edge(yes, sender, 2);
  for (const sender of senders.slice(0, 40)) {
    assert.deepEqual(await sql('friend_ask_claim', yes, sender, false), { state: 'accept' });
    await edge(yes, sender, 0);
  }
  await write('INSERT INTO game.friend_ask (from_user, to_user, hidden) VALUES ($1, $2, true)', [yes, senders[40]]);
  await refused(['friend_ask_claim', yes, senders[40], false], 'friends_full');

  // The answer to a request that a block had hidden is a new friend too. Below two hundred it goes through.
  const [ann, ben] = await people(2) as [string, string];
  await edges(ann, 199, 0);
  await write('INSERT INTO game.friend_ask (from_user, to_user, hidden) VALUES ($1, $2, true)', [ben, ann]);
  assert.deepEqual(await sql('friend_ask_claim', ann, ben, false), { state: 'meet' });
  await edge(ann, next, 0);
  await refused(['friend_ask_claim', ann, ben, false], 'friends_full');
}

// The one who asked has blocked back, and their own request was noted in that moment, so it has not ended. It
// is no meeting: Nakama would add nobody, and the answer would show the block. The request waits like any other.
{
  const [ann, ben] = await people(2) as [string, string];
  await write('INSERT INTO game.friend_ask (from_user, to_user, hidden) VALUES ($1, $2, true)', [ann, ben]);
  await edge(ann, ben, 3);
  assert.deepEqual(await sql('friend_ask_claim', ben, ann, false), { state: 'new', hidden: true });
}

// One request is still being hidden when the block goes and the other person asks: that waits, and finds it.
{
  const [ann, ben] = await people(2) as [string, string];
  await edge(ann, ben, 3);
  await holder.run('BEGIN');
  assert.deepEqual(await send(holder, ['friend_ask_claim', ben, ann, false]), { state: 'new', hidden: true });
  await write('DELETE FROM user_edge WHERE source_id = $1 AND destination_id = $2', [ann, ben]);
  const answer: Call = ['friend_ask_claim', ann, ben, false];
  await waiter.waits(...text(answer));
  await holder.run('COMMIT');
  assert.deepEqual(await answerTo(answer, waiter.done()), { state: 'meet' });
}

// ---------------------------------------------------------------- invites

{
  const [me, ann, bob, cem, stranger] = await people(5) as [string, string, string, string, string];
  await friends(me, ann, bob, cem);
  const send1 = (to: string, deliver: boolean, from = me): Call => ['party_invite_send', from, to, uuid(4), uuid(5), deliver];

  await refused(send1(stranger, true), 'not_allowed');
  assert.equal(await partyOfUser(me), null, 'and makes no party');
  const call = send1(ann, true);
  const [party, inviteId] = [call[3] as string, call[4] as string];
  const sent = await sql(...call);
  const expires = Number(await one('SELECT floor(extract(epoch FROM expires_at) * 1000)::bigint FROM game.party_invite WHERE invite_id = $1', [inviteId]));
  assert.deepEqual(sent, { partyId: party, rev: 1, made: true, delivered: true, size: 1, expiresAt: expires, notify: told(party, 1, [me]), drops: [] });
  assert.ok(Math.abs(expires - Date.now() - 600_000) < 60_000);

  // Takes no invites: the same to the sender, but nothing arrives. It counts like any other.
  assert.deepEqual(await sql(...send1(bob, false)), { partyId: party, rev: 1, made: false, delivered: false, size: 1, expiresAt: null, ...NONE });
  assert.equal(await one('SELECT count(*) FROM game.party_invite WHERE to_user = $1', [bob]), '0');
  const minute = Number(await one("SELECT floor(extract(epoch FROM asked_at + interval '60 seconds') * 1000)::bigint FROM game.party_ask WHERE to_user = $1", [bob]));
  await refused(send1(bob, true), 'rate_limited', { retryAt: minute });

  // A newer invite replaces the older one.
  await write("UPDATE game.party_ask SET asked_at = now() - interval '61 seconds' WHERE from_user = $1", [me]);
  const again = send1(ann, true);
  assert.equal((await sql(...again)).delivered, true);
  await refused(['party_join', ann, party, inviteId], 'invite_invalid');
  await refused(['party_respond_no', ann, inviteId], 'invite_invalid');
  await refused(['party_respond_no', bob, again[4]], 'invite_invalid');

  // "No": ten minutes, for this person only.
  assert.deepEqual(await sql('party_respond_no', ann, again[4]), { partyId: party, ...NONE });
  await refused(['party_join', ann, party, again[4]], 'invite_invalid');
  await write("UPDATE game.party_ask SET asked_at = now() - interval '61 seconds', refused_at = refused_at - interval '9 minutes' WHERE from_user = $1", [me]);
  assert.equal((await sql(...send1(ann, true))).error, 'rate_limited');
  assert.equal((await sql(...send1(cem, true))).error, undefined);
  await write("UPDATE game.party_ask SET asked_at = now() - interval '61 seconds', refused_at = refused_at - interval '61 seconds' WHERE from_user = $1", [me]);
  assert.equal((await sql(...send1(ann, true))).error, undefined);

  // A member: nothing to deliver. Not the leader. Full.
  const ours = await partyOf([bob, cem]);
  await friends(bob, cem, ann); await friends(cem, ann);
  assert.equal((await sql(...send1(cem, true, bob))).delivered, false);
  await refused(send1(ann, true, cem), 'not_leader');
  await sql('party_leave', bob);
  const six = await partyOf([bob, ...await people(5)]);
  await refused(send1(ann, true, bob), 'party_full');
  assert.deepEqual((await members(six.id)).length, 6);
  assert.equal(await leader(ours.id), cem);
}

// Ten invites at the same moment.
{
  const [me] = await people(1) as [string];
  const to = await people(10);
  await friends(me, ...to);
  const ask = (n: number, age: string) => write('INSERT INTO game.party_ask (from_user, to_user, asked_at) SELECT $1, gen_random_uuid(), now() - $3::interval FROM generate_series(1, $2::int)', [me, n, age]);
  const ten = async (same = false) => {
    const answers = await together([`party-user:${me}`], to.map((id) => ['party_invite_send', me, same ? to[0] : id, uuid(4), uuid(5), true]));
    assert.equal(answers.filter((a) => a.made).length <= 1, true, 'one party');
    await sound();
    return [answers.filter((a) => a.delivered).length, answers.filter((a) => a.error === 'rate_limited' && a.retryAt > Date.now() - 1000).length];
  };
  await ask(5, '30 seconds');
  assert.deepEqual(await ten(), [7, 3], 'twelve a minute');
  await write("UPDATE game.party_ask SET asked_at = asked_at - interval '2 minutes'");
  await ask(42, '30 minutes');
  assert.deepEqual(await ten(), [6, 4], 'sixty an hour');
  await write('DELETE FROM game.party_ask');
  assert.deepEqual(await ten(true), [1, 9], 'the same person once a minute');
}

// ---------------------------------------------------------------- 11. joining

{
  // The last place.
  const five = await partyOf(5);
  const [ann, bob] = await people(2) as [string, string];
  const [a, b] = [await invite(five.id, five.users[0]!, ann), await invite(five.id, five.users[0]!, bob)];
  const old = await partyOf([bob, ...await people(1)]);
  const travel = await trip(old);
  const [first, second] = await race(['party_join', ann, five.id, a], ['party_join', bob, five.id, b]);
  assert.deepEqual(first, { partyId: five.id, invites: [], notify: told(five.id, 2, [...five.users, ann]), drops: [] });
  assert.deepEqual(second, { error: 'party_full' });
  assert.equal(await partyOfUser(bob), old.id, 'the old party is not lost');
  assert.equal(await seat(travel, bob), 'held ', 'nor the seat');

  // One account into two parties at once: one after the other, one place in the end.
  const [p, q, solo] = [await partyOf(2), await partyOf(2), (await people(1))[0]!];
  const [toP, toQ] = [await invite(p.id, p.users[0]!, solo), await invite(q.id, q.users[0]!, solo)];
  const [inP, inQ] = await race(['party_join', solo, p.id, toP], ['party_join', solo, q.id, toQ]);
  assert.deepEqual(inP, { partyId: p.id, invites: [], notify: told(p.id, 2, [...p.users, solo]), drops: [] });
  assert.deepEqual(inQ.partyId, q.id);
  assert.deepEqual(inQ.notify, [...told(p.id, 3, [...p.users, solo]), ...told(q.id, 2, [...q.users, solo])].sort((x, y) => (x.partyId < y.partyId ? -1 : 1)), 'the old party hears of it too');
  assert.equal(await one('SELECT count(*) FROM game.party_member WHERE user_id = $1', [solo]), '1');
  assert.equal(await one('SELECT count(*) FROM game.party_invite WHERE to_user = $1', [solo]), '0');

  // Two people into each other's party at once. Both parties' locks are held until both wait, so
  // without one order for the two locks each would get one and wait for the other for ever.
  for (const size of [2, 1, 2, 1]) {
    const [x, y] = [await partyOf(size), await partyOf(size)];
    const [u, v] = [x.users[0]!, y.users[0]!];
    const [toY, toX] = [await invite(y.id, v, u), await invite(x.id, u, v)];
    const answers = await together([`party:${x.id}`, `party:${y.id}`], [['party_join', u, y.id, toY], ['party_join', v, x.id, toX]]);
    if (size === 2) {
      assert.deepEqual([answers[0].partyId, answers[1].partyId], [y.id, x.id]);
      assert.deepEqual([await members(x.id), await members(y.id)], [[x.users[1], v], [y.users[1], u]]);
      assert.deepEqual([await leader(x.id), await leader(y.id)], [x.users[1], y.users[1]]);
    } else {
      // Whoever was second finds the other's party gone, and stays where the first has just arrived.
      assert.deepEqual(answers.map((answer) => answer.error ?? 'in').sort(), ['in', 'invite_invalid']);
      assert.equal(await partyOfUser(u), await partyOfUser(v));
    }
    await sound();
  }
}
{
  // What refuses a join. The caller has a party and a seat, and keeps both.
  const party = await partyOf(3);
  const [me, other] = await people(2) as [string, string];
  const mine = await partyOf([me, ...await people(1)]);
  await trip(mine);
  const open = (to: string) => write('UPDATE game.party SET open_to = $2 WHERE party_id = $1', [party.id, to]);
  const join = (inviteId: string | null): Call => ['party_join', me, party.id, inviteId];
  await refused(join(uuid(5)), 'invite_invalid');
  await refused(join(await invite(party.id, party.users[0]!, other)), 'invite_invalid');
  const late = await invite(party.id, party.users[0]!, me, '-1 seconds');
  await refused(join(late), 'invite_invalid');
  await refused(['party_respond_no', me, late], 'invite_invalid');
  await write('DELETE FROM game.party_invite WHERE invite_id = $1', [late]);
  await refused(['party_join', me, uuid(4), null], 'invite_invalid');

  await refused(join(null), 'invite_invalid');
  await open('friends');
  await refused(join(null), 'invite_invalid');
  await friends(me, party.users[1]!);
  await refused(join(null), 'invite_invalid');  // a friend of a member, not of the leader
  await friends(me, party.users[0]!);
  await write('UPDATE game.party SET kicked = $2::uuid[] WHERE party_id = $1', [party.id, [me]]);
  await refused(join(null), 'invite_invalid');
  await write("UPDATE game.party SET kicked = '{}' WHERE party_id = $1", [party.id]);

  // A block with any member, in either direction, also with an invite in hand.
  const good = await invite(party.id, party.users[0]!, me);
  for (const [from, to] of [[me, party.users[2]!], [party.users[2]!, me]] as const) {
    await blocks(from, to);
    await refused(join(good), 'invite_invalid');
    await refused(join(null), 'invite_invalid');
    await edge(from, to, null);
  }
  const more = await people(3);
  await write(`INSERT INTO game.party_member (user_id, party_id) VALUES ${more.map((id) => `('${id}', '${party.id}')`).join(', ')}`);
  await refused(join(good), 'party_full');
  await write('DELETE FROM game.party_member WHERE user_id = ANY ($1::uuid[])', [more]);

  // Through the open door, with the invite still there: it is used up as well.
  assert.equal((await sql(...join(null))).partyId, party.id);
  assert.equal(await one('SELECT count(*) FROM game.party_invite WHERE invite_id = $1', [good]), '0');
  assert.deepEqual(await sql(...join(null)), { partyId: party.id, ...NONE }, 'there already');
  await sound();

  // Kicked while the join waits: nothing left to leave, and the join still works.
  const target = await partyOf(1);
  const [kick, joined] = await race(['party_kick', party.users[0], me], ['party_join', me, target.id, await invite(target.id, target.users[0]!, me)]);
  assert.deepEqual(kick.notify[0].users, by([...party.users, me]));
  assert.deepEqual(joined, { partyId: target.id, invites: [], notify: told(target.id, 2, [...target.users, me]), drops: [] });
  // Kicked out of the very party the join is for, which the caller was still in when it began.
  const both = await partyOf(2);
  const [, back] = await race(['party_kick', both.users[0], both.users[1]], ['party_join', both.users[1], both.id, null]);
  assert.deepEqual(back, { error: 'invite_invalid' });
  assert.equal(await partyOfUser(both.users[1]!), null);
  // The party goes away while the join waits.
  const gone = await partyOf(1);
  const [, late2] = await race(['party_leave', gone.users[0]], ['party_join', me, gone.id, await invite(gone.id, gone.users[0]!, me)]);
  assert.deepEqual(late2, { error: 'invite_invalid' });
  assert.equal(await partyOfUser(me), target.id);
}

// ---------------------------------------------------------------- 12. party life

{
  // The leader leaves: the longest-standing member who is here, or else the longest-standing.
  const party = await partyOf(4);
  const [a, b, c, d] = party.users as [string, string, string, string];
  await silent(b, '151 seconds');
  assert.deepEqual(await sql('party_leave', a), { partyId: party.id, notify: told(party.id, 2, party.users), drops: [] });
  assert.equal(await leader(party.id), c);
  await silent(d, '20 minutes');
  await sql('party_leave', c);
  assert.equal(await leader(party.id), b, 'everybody away: the one who joined first');
  await sql('party_leave', d);
  assert.equal(await leader(party.id), b, 'another member leaves: no change');
  const last = await sql('party_leave', b);
  assert.deepEqual(last, { partyId: party.id, notify: told(party.id, 5, [b]), drops: [] }, 'the last one ends it');
  assert.equal(await one('SELECT count(*) FROM game.party WHERE party_id = $1', [party.id]), '0');
  assert.deepEqual(await sql('party_leave', b), { partyId: null, ...NONE });
}
{
  // An away leader is followed by someone who is here. With nobody here the leader stays.
  const party = await partyOf(3);
  const [a, b, c] = party.users as [string, string, string];
  const sweep = (sockets: string[] = []) => sql('party_sweep', party.id, sockets);
  await silent(a, '145 seconds');
  assert.deepEqual(await sweep(), { partyId: party.id, ...NONE });
  for (const user of [a, b, c]) await silent(user, '151 seconds');
  assert.deepEqual(await sweep(), { partyId: party.id, ...NONE });
  assert.equal(await leader(party.id), a);
  await silent(c, '0 seconds');
  assert.deepEqual(await sweep(), { partyId: party.id, notify: told(party.id, 2, party.users), drops: [] });
  assert.equal(await leader(party.id), c);
  await silent(a, '0 seconds');
  await sweep();
  assert.equal(await leader(party.id), c, 'coming back does not take the lead back');

  // Thirty minutes without a beat, a socket or a game in use.
  await silent(a, '29 minutes');
  await sweep();
  assert.equal((await members(party.id)).length, 3);
  await silent(a, '31 minutes');
  await sweep([a]);
  assert.equal((await members(party.id)).length, 3, 'a socket');
  const sid = await playing(a, 'nobu', '1 hour 59 minutes');
  await sweep();
  assert.equal((await members(party.id)).length, 3, 'an old game that sends no beats');
  await redeem(sid, '2 hours 1 minute');
  assert.deepEqual(await sweep(), { partyId: party.id, notify: told(party.id, 3, party.users), drops: [] });
  assert.deepEqual(await members(party.id), [b, c]);
  await sql('party_sweep', party.id, null);
  await silent(b, '31 minutes');
  await sql(...plainEntry(b));
  assert.deepEqual((await sweep()).notify[0].users, by([b, c]), 'a ticket that nobody used is no game');

  // The hub was away for an hour: the boot counts everybody as here, and nobody loses anything.
  const other = await partyOf(3);
  for (const user of other.users) await silent(user, '1 hour');
  await write('UPDATE game.party_member SET seen_at = now()');
  assert.deepEqual(await sql('party_sweep', other.id, []), { partyId: other.id, ...NONE });
  // Without a boot in between they are all gone.
  for (const user of other.users) await silent(user, '1 hour');
  assert.deepEqual(await sql('party_sweep', other.id, []), { partyId: null, notify: told(other.id, 4, other.users), drops: [] });
  assert.deepEqual(await sql('party_sweep', other.id, []), { partyId: null, ...NONE });
}
{
  // A party of one without a live invite closes half an hour after its last change.
  const party = await partyOf(1);
  const changed = (age: string) => write('UPDATE game.party SET changed_at = now() - $2::interval WHERE party_id = $1', [party.id, age]);
  await changed('29 minutes');
  assert.equal((await sql('party_sweep', party.id, [])).partyId, party.id);
  await changed('31 minutes');
  const waiting = await invite(party.id, party.users[0]!, (await people(1))[0]!);
  assert.equal((await sql('party_sweep', party.id, [])).partyId, party.id);
  await write("UPDATE game.party_invite SET expires_at = now() - interval '1 second' WHERE invite_id = $1", [waiting]);
  assert.deepEqual(await sql('party_sweep', party.id, []), { partyId: null, notify: told(party.id, 2, party.users), drops: [] });
  const two = await partyOf(2);
  await write("UPDATE game.party SET changed_at = now() - interval '5 hours' WHERE party_id = $1", [two.id]);
  assert.deepEqual(await sql('party_sweep', two.id, []), { partyId: two.id, ...NONE }, 'two are a party for as long as they like');
}
{
  // Kick, the kicked list, and an invite after it.
  const party = await partyOf(3);
  const [a, b, c] = party.users as [string, string, string];
  const [outsider] = await people(1) as [string];
  await friends(a, b);
  await refused(['party_kick', b, c], 'not_leader');
  await refused(['party_kick', outsider, c], 'not_in_party');
  for (const who of [outsider, a]) assert.deepEqual(await sql('party_kick', a, who), { partyId: party.id, ...NONE });
  assert.deepEqual(await sql('party_kick', a, b), { partyId: party.id, notify: told(party.id, 2, party.users), drops: [] });
  assert.deepEqual(await sql('party_kick', a, b), { partyId: party.id, ...NONE });
  assert.deepEqual(await sql('party_set', a, null, 'friends'), { partyId: party.id, notify: told(party.id, 3, [a, c]), drops: [] });
  assert.deepEqual(await sql('party_set', a, null, 'friends'), { partyId: party.id, ...NONE });
  await refused(['party_join', b, party.id, null], 'invite_invalid');
  assert.deepEqual((await sql('party_read', a)).party.kicked, [b]);
  await sql('party_invite_send', a, b, uuid(4), uuid(5), false);
  assert.deepEqual((await sql('party_read', a)).party.kicked, []);
  assert.equal((await sql('party_join', b, party.id, null)).partyId, party.id, 'a mistaken kick can be undone');

  // The lead is handed over, and the open door stays open.
  await refused(['party_set', b, c, null], 'not_leader');
  await refused(['party_set', outsider, null, 'invite'], 'not_in_party');
  for (const who of [outsider, a]) assert.deepEqual(await sql('party_set', a, who, null), { partyId: party.id, ...NONE });
  assert.deepEqual(await sql('party_set', a, c, null), { partyId: party.id, notify: told(party.id, 5, party.users), drops: [] });
  const view = (await sql('party_read', a)).party;
  assert.deepEqual([view.leaderId, view.open], [c, 'friends']);
}
{
  // A block: the other person goes when the blocker leads, or else the blocker.
  const party = await partyOf(3);
  const [a, b, c] = party.users as [string, string, string];
  const both = await partyOf(1);
  await invite(both.id, a, b); await invite(party.id, a, both.users[0]!);
  const [d] = both.users as [string];
  assert.deepEqual(await sql('party_block', a, b), { invites: [b], notify: told(party.id, 2, party.users), drops: [] });
  assert.deepEqual(await members(party.id), [a, c]);
  assert.deepEqual(await sql('party_block', d, a), { invites: [d], ...NONE }, 'withdrawn from both sides');
  assert.deepEqual((await sql('party_block', c, a)).notify, told(party.id, 3, [a, c]));
  assert.deepEqual(await members(party.id), [a]);
  assert.deepEqual(await sql('party_block', c, a), { invites: [], ...NONE });
  assert.deepEqual(await sql('party_block', a, a), { invites: [], ...NONE });

  // The invite and the block at once, in both orders: no invite is left between the two.
  await friends(a, b);
  const [, after] = await race(['party_invite_send', a, b, uuid(4), uuid(5), true], ['party_block', b, a]);
  assert.deepEqual(after.invites, [b]);
  // The same for a first invite, whose party nobody else can see yet.
  const [g, h] = await people(2) as [string, string];
  await friends(g, h);
  const [first, blocked] = await race(['party_invite_send', g, h, uuid(4), uuid(5), true], ['party_block', h, g]);
  assert.deepEqual([first.made, blocked.invites], [true, [h]]);
  assert.equal(await one('SELECT count(*) FROM game.party_invite WHERE to_user = $1', [h]), '0');
  // Nakama has the block before party_block runs, so an invite that waited for it finds no friend.
  await blocks(b, a);
  await write('DELETE FROM game.party_ask');
  const [, late] = await race(['party_block', b, a], ['party_invite_send', a, b, uuid(4), uuid(5), true]);
  assert.deepEqual(late, { error: 'not_allowed' });
  // A join that ran before the block is undone by it.
  const [e, f] = await people(2) as [string, string];
  const pair = await partyOf([e]);
  const [, undone] = await race(['party_join', f, pair.id, await invite(pair.id, e, f)], ['party_block', e, f]);
  assert.deepEqual(undone.notify, told(pair.id, 3, [e, f]));
  assert.deepEqual(await members(pair.id), [e]);
}
{
  // An invite that a block with any member makes useless would show the block. It is not delivered, and
  // one that waits goes away. Whichever of the two blocked, and in every order of the three changes.
  const invitesTo = (id: string) => one('SELECT count(*) FROM game.party_invite WHERE to_user = $1', [id]);
  for (const byMember of [true, false]) {
    const [lea, bea, ann, joe] = await people(4) as [string, string, string, string];
    for (const friend of [bea, ann, joe]) await friends(lea, friend);
    const block = (): Promise<void> => (byMember ? blocks(bea, ann) : blocks(ann, bea));
    const blockCall: Call = byMember ? ['party_block', bea, ann] : ['party_block', ann, bea];
    const send_ = (to: string): Call => ['party_invite_send', lea, to, uuid(4), uuid(5), true];
    const party = await partyOf([lea, bea]);

    // The invite waits, then the block.
    assert.equal((await sql(...send_(ann))).delivered, true);
    assert.equal((await sql(...send_(joe))).delivered, true);
    await block();
    const blocked = await sql(...blockCall);
    assert.deepEqual([blocked.invites, blocked.notify], [[ann], []]);
    assert.deepEqual([await invitesTo(ann), await invitesTo(joe)], ['0', '1'], 'only the invite of the blocked person');
    // The block, then the invite. The leader is told the same as ever.
    await write('DELETE FROM game.party_ask');
    const silent = await sql(...send_(ann));
    assert.deepEqual([silent.error, silent.delivered, silent.size], [undefined, false, 2]);
    // At the same moment: the block is stored before party_block runs.
    await write('DELETE FROM game.party_ask');
    const [, late] = await race(blockCall, send_(ann));
    assert.equal(late.delivered, false);

    // The invite waits, then the person with the block joins. Joe's invite stays.
    await sql('party_leave', bea);
    await write('DELETE FROM game.party_ask');
    assert.equal((await sql(...send_(ann))).delivered, true, 'without Bea nothing is in the way');
    const joined = await sql('party_join', bea, party.id, await invite(party.id, lea, bea));
    assert.deepEqual(joined.invites, [ann]);
    assert.deepEqual([await invitesTo(ann), await invitesTo(joe)], ['0', '1']);
  }
  await sound();
}
{
  // Leaving while a join of the same account is under way: it leaves the new party, and waits for that
  // party's lock, which someone else has by then.
  const [old, next] = [await partyOf(2), await partyOf(2)];
  const me = old.users[1]!;
  const coming = await invite(next.id, next.users[0]!, me);
  await holder.run('BEGIN');
  await send(holder, ['party_join', me, next.id, coming]);
  await pool[0]!.waits('BEGIN; ' + LOCK, [`party:${next.id}`]);
  await waiter.waits(...text(['party_leave', me]));
  await holder.run('COMMIT');
  await pool[0]!.done();
  let over = false;
  const leaving = waiter.done().finally(() => { over = true; });
  while (!over && await one(`SELECT count(*) FROM pg_locks WHERE NOT granted AND locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`) !== '1') await pause(5);
  assert.equal(over, false, 'no party is changed without its lock');
  await pool[0]!.run('COMMIT');
  assert.deepEqual(json(await leaving), { partyId: next.id, notify: told(next.id, 3, [...next.users, me]), drops: [] });
  await sound();
}
{
  // A beat takes no lock and waits for nobody who holds the party.
  const party = await partyOf(3);
  const [a, b] = party.users as [string, string, string];
  await holder.run('BEGIN');
  await holder.run(LOCK, [`party:${party.id}`]);
  assert.ok(await ends(waiter.run('UPDATE game.party_member SET seen_at = now() WHERE user_id = $1', [a])));
  await holder.run('COMMIT');

  // A beat that is being written when the sweep looks: the sweep waits for it and lets the member stay.
  await silent(b, '31 minutes');
  await holder.run('BEGIN');
  await holder.run('UPDATE game.party_member SET seen_at = now() WHERE user_id = $1', [b]);
  await waiter.waits(...text(['party_sweep', party.id, []]));
  await holder.run('COMMIT');
  assert.deepEqual(json(await waiter.done()), { partyId: party.id, ...NONE });
  assert.equal(await partyOfUser(b), party.id);
}

// ---------------------------------------------------------------- starting a trip

{
  const party = await partyOf(4);
  const [a, b, c, d] = party.users as [string, string, string, string];
  const open = (o: Partial<{ id: string; users: string[]; min: number; blocked: object; lead: string }> = {}): Call =>
    ['party_travel_open', o.lead ?? a, party.id, o.id ?? uuid(6), COOP, 'private', o.min ?? 1, { level: 2 }, o.users ?? party.users, o.blocked ?? {}];
  await refused(open({ lead: b }), 'not_leader');
  await refused(open({ lead: (await partyOf(1)).users[0]! }), 'not_in_party');
  await refused(open({ lead: uuid(1) }), 'not_in_party');

  // Too few because someone has just left.
  const [, few] = await race(['party_leave', d], open({ users: [a, d], min: 2 }));
  assert.deepEqual(few, { error: 'party_too_small', min: 2 });

  const id = uuid(6);
  const opened = await sql(...open({ id, users: [d, b, a], blocked: { [c]: 'gate_locked' } }));
  const at = await rev(party.id);
  assert.deepEqual(opened, {
    partyId: party.id, travelId: id, seats: by([a, b]), notify: told(party.id, at, [a, b, c]), drops: [],
    enterBy: Number(await one('SELECT floor(extract(epoch FROM enter_by) * 1000)::bigint FROM game.party_travel WHERE travel_id = $1', [id])),
  });
  assert.ok(Math.abs(opened.enterBy - Date.now() - 600_000) < 60_000);
  const left = async () => Object.fromEntries((await sql('party_read', a)).party.members.map((m: Json) => [m.userId, `${m.blockedGame} ${m.blockedCode}`]));
  assert.deepEqual(await left(), { [a]: ' ', [b]: ' ', [c]: `${COOP} gate_locked` });

  // The next trip empties what the last one said, and closes it.
  const next = uuid(6);
  await sql(...open({ id: next }));
  assert.deepEqual(await left(), { [a]: ' ', [b]: ' ', [c]: ' ' });
  assert.deepEqual([await closed(id), await closed(next)], ['closed ', 'open']);

  // A trip that did not start tells the members why, and leaves the others alone.
  await refused(['party_blocked_set', b, party.id, RACER, { [c]: 'not_open' }], 'not_leader');
  await refused(['party_blocked_set', d, party.id, RACER, { [c]: 'not_open' }], 'not_in_party');
  const before = await rev(party.id);
  assert.deepEqual(await sql('party_blocked_set', a, party.id, RACER, { [c]: 'not_open', [d]: 'away' }), { partyId: party.id, notify: told(party.id, before + 1, [a, b, c]), drops: [] });
  await sql('party_blocked_set', a, party.id, COOP, { [b]: 'gate_locked' });
  assert.deepEqual(await left(), { [a]: ' ', [b]: `${COOP} gate_locked`, [c]: `${RACER} not_open` });
  for (const none of [{ [c]: 'not_open' }, { [d]: 'away' }, {}, null]) {
    assert.deepEqual(await sql('party_blocked_set', a, party.id, RACER, none), { partyId: party.id, ...NONE });
  }

  // Four a minute, thirty an hour. One open trip, also when two start at once.
  await sql(...open());
  const [won, also] = await race(open(), open());
  assert.equal(won.error, undefined);
  assert.equal(also.error, 'rate_limited');
  assert.equal(also.retryAt, Number(await one("SELECT floor(extract(epoch FROM min(created_at) + interval '1 minute') * 1000)::bigint FROM game.party_travel WHERE leader_id = $1", [a])));
  await write("UPDATE game.party_travel SET created_at = created_at - interval '2 minutes' WHERE leader_id = $1", [a]);
  const [x, y] = await race(open(), open());
  assert.deepEqual([x.error, y.error, await closed(x.travelId), await closed(y.travelId)], [undefined, undefined, 'closed ', 'open']);
  await write(`INSERT INTO game.party_travel (travel_id, party_id, leader_id, game_id, room, enter_by, closed_at, created_at)
    SELECT gen_random_uuid(), $1, $2, 'nobu', 'none', now(), now(), now() - interval '50 minutes' FROM generate_series(1, 24)`, [party.id, a]);
  await refused(open(), 'rate_limited', { retryAt: Number(await one("SELECT floor(extract(epoch FROM created_at + interval '1 hour') * 1000)::bigint FROM game.party_travel WHERE leader_id = $1 ORDER BY created_at DESC OFFSET 29 LIMIT 1", [a])) });

  await refused(['party_travel_cancel', b], 'not_leader');
  await refused(['party_travel_cancel', d], 'not_in_party');
  const now = await rev(party.id);
  assert.deepEqual(await sql('party_travel_cancel', a), { partyId: party.id, notify: told(party.id, now + 1, [a, b, c]), drops: [] });
  assert.deepEqual(await sql('party_travel_cancel', a), { partyId: party.id, ...NONE });
}
{
  // The leader ends a trip whose room runs. Who has not entered cannot do so any more, so the room is told
  // not to wait for them. The seats that entered or joined stay, and so does a room of another trip.
  const party = await partyOf(4);
  const [a, b, c, d] = party.users as [string, string, string, string];
  for (const end of ['cancel', 'another'] as const) {
    const travel = await trip(party);
    const match = await room(travel);
    await enter(a, travel, { confirm: true });
    await sql('party_arrived', b, await enter(b, travel, { confirm: true }), travel, true, null);
    const { drops } = end === 'cancel' ? await sql('party_travel_cancel', a) : await sql('party_travel_open', a, party.id, uuid(9), COOP, 'private', 1, {}, [a, b, c, d], {});
    assert.deepEqual(drops.map((drop: Json) => [drop.matchId, drop.game, drop.userId]).sort(), by([c, d]).map((user) => [match, COOP, user]), end);
  }
  // Without a room nobody has to hear of it.
  assert.deepEqual((await sql('party_travel_cancel', a)).drops, []);
}

// ---------------------------------------------------------------- what a page and a member read

{
  const party = await partyOf(3);
  const [a, b, c] = party.users as [string, string, string];
  const [outsider] = await people(1) as [string];
  assert.deepEqual(await sql('party_read', outsider), { invites: 0, nextInvite: null, party: null });
  await invite(party.id, a, outsider, '5 minutes');
  await invite((await partyOf(1)).id, uuid(1), outsider, '-1 minutes');
  const seen = await sql('party_read', outsider);
  assert.equal(seen.invites, 1);
  assert.equal(seen.nextInvite, Number(await one('SELECT floor(extract(epoch FROM max(expires_at)) * 1000)::bigint FROM game.party_invite WHERE to_user = $1', [outsider])));

  await silent(b, '151 seconds'); await silent(c, '31 minutes');
  await write('DELETE FROM users WHERE id = $1', [c]);
  const name = async (id: string) => await one('SELECT username FROM users WHERE id = $1', [id]) ?? '';
  const first = await trip(party, { users: [a, b] });
  const match = await room(first);
  const sid = await enter(a, first);
  await sql('party_arrived', a, sid, first, true, null);
  const ms = async (column: string, id: string) => Number(await one(`SELECT floor(extract(epoch FROM ${column}) * 1000)::bigint FROM game.party_travel WHERE travel_id = $1`, [id]));
  const view = (id: string, seats: object[], extra: object) => ({ travelId: id, game: COOP, room: 'private', matchId: null, rooms: 0, closedAt: null, seats: seats.sort((x: Json, y: Json) => (x.userId < y.userId ? -1 : 1)), ...extra });
  const seatsOf = (joined: string) => [{ userId: a, state: joined, code: '' }, { userId: b, state: 'held', code: '' }];
  const open = view(first, seatsOf('joined'), { matchId: match, rooms: 1, enterBy: await ms('enter_by', first) });
  assert.deepEqual(await sql('party_read', a), {
    invites: 0, nextInvite: null,
    party: {
      partyId: party.id, leaderId: a, rev: await rev(party.id), open: 'invite', kicked: [], trip: open, closed: [],
      members: [
        { userId: a, username: await name(a), away: false, stale: false, blockedGame: '', blockedCode: '' },
        { userId: b, username: await name(b), away: true, stale: false, blockedGame: '', blockedCode: '' },
        { userId: c, username: '', away: true, stale: true, blockedGame: '', blockedCode: '' },
      ],
    },
  });

  // Closed trips: only for someone with an entered or joined seat, only with a room, newest first.
  const noRoom = await trip(party, { users: [a] });
  await enter(a, noRoom, { confirm: true });
  const second = await trip(party, { users: [a, b] });
  const match2 = await room(second);
  await enter(a, second, { confirm: true });
  await sql('party_travel_cancel', a);
  await write("UPDATE game.party_travel SET created_at = created_at - interval '1 minute' WHERE travel_id = $1", [first]);
  const read = async (user: string) => (await sql('party_read', user)).party;
  assert.deepEqual((await read(a)).closed, [
    view(second, seatsOf('entered'), { matchId: match2, rooms: 1, enterBy: await ms('enter_by', second), closedAt: await ms('closed_at', second) }),
    { ...open, closedAt: await ms('closed_at', first) },
  ]);
  assert.equal((await read(a)).trip, null);
  assert.deepEqual((await read(b)).closed, []);

  // party.arrival: by the caller's own session.
  const page = await openSession(a) as string;
  assert.deepEqual(await sql('party_arrival_read', a, page), {
    travelId: second, partyId: party.id, leaderId: a, game: COOP, room: 'private', matchId: match2, options: {}, enterBy: await ms('enter_by', second),
    closed: true, closedCode: '', rooms: 1, state: 'entered', code: '', roster: [a],
  });
  assert.equal(await sql('party_arrival_read', b, page), null);
  assert.equal(await sql('party_arrival_read', a, uuid(3)), null);
  await sql('party_kick', a, b);
  assert.deepEqual((await sql('party_arrival_read', a, page)).roster, [a], 'the live seats, never everyone who was asked');
  await sql('party_stay', a, second);
  assert.equal(await sql('party_arrival_read', a, page), null, 'a declined seat has nothing to say');
}

// ---------------------------------------------------------------- entering

{
  const party = await partyOf(2);
  const [a, b] = party.users as [string, string];
  const [outsider] = await people(1) as [string];
  const travel = await trip(party);
  await refused(entry(outsider, travel), 'not_on_travel');
  await refused(entry(a, uuid(6)), 'not_on_travel');
  await refused(entry(a, travel, { game: RACER }), 'travel_wrong_game');
  await refused(entry(uuid(1), travel), 'unauthorized');

  // One transaction: session, seat, ticket.
  const call = entry(a, travel);
  const answer = await sql(...call);
  const session = (await rows('SELECT * FROM game.game_session WHERE session_id = $1', [sidOf(call)]))[0]!;
  assert.deepEqual([session.user_id, session.game_id, session.state, session.ranked, session.effects, session.ticket_jti], [a, COOP, 'open', 'false', '{"boost": 1}', call[10]]);
  assert.deepEqual(answer, {
    ok: true, sessionId: sidOf(call), ticketJti: call[10], exp: answer.iat + 60, iat: Number(await one('SELECT floor(extract(epoch FROM opened_at)) FROM game.game_session WHERE session_id = $1', [sidOf(call)])),
    partyId: party.id, rev: 3, notify: told(party.id, 3, party.users), drops: [],
  });
  assert.equal(await one("SELECT encode(ticket_hash, 'hex') || ' ' || user_id || ' ' || game_id || ' ' || (used_at IS NULL) FROM game.auth_ticket WHERE session_id = $1", [sidOf(call)]), `${call[11]} ${a} ${COOP} true`);
  assert.equal(await one('SELECT sid FROM game.party_seat WHERE travel_id = $1 AND user_id = $2', [travel, a]), sidOf(call));

  // `confirm` missing is "no", for a seat in use and for a game in use.
  const taken = async (inUse: boolean, ...call: Call) => {
    assert.deepEqual(await sql(...call), { error: 'already_travelling', inUse });
    await sound();
  };
  for (const confirm of [null, false]) await taken(false, ...entry(a, travel, { confirm }));
  // The page that has the seat still runs: the player is asked before it ends.
  await redeem(sidOf(call), '1 minute');
  await taken(true, ...entry(a, travel));
  await taken(true, ...entry(a, travel, { beat: sidOf(call) }));
  await taken(false, ...entry(a, travel, { quiet: sidOf(call) }));
  // Another game runs by now. That one would end, not the trip's.
  const other = await playing(a, 'nobu', '1 minute');
  await refused(entry(a, travel), 'in_game');
  await taken(false, ...entry(a, travel, { quiet: other }));

  // In use: a beat in the last 150 s, or without any beat a ticket redeemed in the last two hours.
  const old = await playing(b, 'nobu', '1 hour 59 minutes');
  for (const confirm of [null, false]) await refused(entry(b, travel, { confirm }), 'in_game');
  await redeem(old, '5 hours');
  await refused(entry(b, travel, { beat: old }), 'in_game');
  await redeem(old, '1 minute');
  await refused(entry(b, travel, { quiet: uuid(3) }), 'in_game');
  assert.equal(await openSession(b), old);
  assert.equal((await sql(...entry(b, travel, { quiet: old }))).error, undefined, 'a page that sent beats and stopped');
  const tries: [EnterOptions, string | null][] = [[{}, '2 hours 1 minute'], [{}, null], [{ confirm: true }, '1 minute'], [{ confirm: true, beat: 'own' }, '1 minute']];
  for (const [o, age] of tries) {
    const again = await trip(party);
    await write("UPDATE game.party_travel SET created_at = created_at - interval '2 hours'");
    const sid = await playing(b);
    if (age === null) await write('UPDATE game.game_session SET ticket_redeemed_at = NULL WHERE session_id = $1', [sid]);
    else await redeem(sid, age);
    const next = await enter(b, again, o.beat ? { ...o, beat: sid } : o);
    assert.equal(await openSession(b), next);
  }
  await sound();

  // Failed and declined seats are over, whatever the trip does.
  const over = await trip(party);
  await sql('party_stay', b, over);
  for (const confirm of [false, true]) await refused(entry(b, over, { confirm }), 'travel_closed');
  const page = await enter(a, over, { confirm: true });
  await sql('party_arrived', a, page, over, false, 'match_full');
  await refused(entry(a, over, { confirm: true }), 'travel_closed');
}
{
  // A closed trip whose room runs: held is refused, entered and joined come back while it runs. The
  // same once enter_by has passed.
  for (const end of ['cancel', 'late'] as const) {
    const party = await partyOf(3);
    const [a, b, c] = party.users as [string, string, string];
    const travel = await trip(party);
    const match = await room(travel);
    await enter(a, travel);
    await sql('party_arrived', b, await enter(b, travel), travel, true, null);
    if (end === 'cancel') await sql('party_travel_cancel', a);
    else await past(travel);
    for (const live of [match, null]) for (const confirm of [false, true]) await refused(entry(c, travel, { live, confirm }), 'travel_closed');
    for (const [user, was] of [[a, 'entered '], [b, 'joined ']] as const) {
      assert.deepEqual(await sql(...entry(user, travel, { live: match })), { error: 'already_travelling', inUse: true });
      const back = await enter(user, travel, { live: match, confirm: true });
      assert.equal(await seat(travel, user), was);
      assert.equal((await sql('party_arrival_read', user, back)).matchId, match);
      // Nobody is asked about a seat that leads nowhere.
      for (const live of [null, `${uuid(8)}.nakama`]) for (const confirm of [false, true]) await refused(entry(user, travel, { live, confirm }), 'travel_closed');
    }
  }
  // A closed trip that never had a room takes nobody back.
  const party = await partyOf(2);
  const travel = await trip(party);
  await enter(party.users[0]!, travel);
  await sql('party_travel_cancel', party.users[0]);
  await refused(entry(party.users[0]!, travel, { confirm: true }), 'travel_closed');
  // While the trip is open, a seat can be bound again also before there is a room.
  const open = await trip(party);
  await enter(party.users[0]!, open, { confirm: true });
  await enter(party.users[0]!, open, { confirm: true });
  await sound();
}

// ---------------------------------------------------------------- 14. two things at once (§6.5)

{
  // Two devices enter: the second closes nothing.
  const party = await partyOf(3);
  const [a, b, c] = party.users as [string, string, string];
  const travel = await trip(party);
  const before = await playing(a);
  await redeem(before, '3 hours');
  const phone = entry(a, travel);
  const [first, second] = await race(phone, entry(a, travel));
  assert.equal(first.sessionId, sidOf(phone));
  assert.deepEqual(second, { error: 'already_travelling', inUse: false });
  assert.equal(await openSession(a), sidOf(phone));

  // Two devices enter with `confirm`: the last one has the session and the seat.
  const [d1, d2] = [entry(b, travel, { confirm: true }), entry(b, travel, { confirm: true })];
  const [one1, two2] = await race(d1, d2);
  assert.deepEqual([one1.error, two2.error], [undefined, undefined]);
  assert.equal(await openSession(b), sidOf(d2));
  assert.equal(await one('SELECT sid FROM game.party_seat WHERE travel_id = $1 AND user_id = $2', [travel, b]), sidOf(d2));
  assert.equal(await sql('party_arrival_read', b, sidOf(d1)), null, 'the first page finds no seat');

  // portal.enter without travel, in both orders: whichever comes last has the open session.
  const [plain, own] = [plainEntry(c), entry(c, travel)];
  await race(own, plain);
  assert.equal(await openSession(c), plain[2]);
  assert.equal(await seat(travel, c), 'entered ', 'the seat can be bound again');
  const rejoin = entry(c, travel, { confirm: true });
  await race(plainEntry(c), rejoin);
  assert.equal(await openSession(c), sidOf(rejoin));
}
for (const way of ['kick', 'leave', 'block'] as const) {
  const out = (lead: string, user: string): Call => (way === 'kick' ? ['party_kick', lead, user] : way === 'leave' ? ['party_leave', user] : ['party_block', lead, user]);
  const party = await partyOf(3);
  const [a, b, c] = party.users as [string, string, string];
  const travel = await trip(party);

  // Out before the entry: the player's current game goes on.
  const game = await playing(b);
  const [, late] = await race(out(a, b), entry(b, travel, { confirm: true }));
  assert.deepEqual(late, { error: 'not_on_travel' });
  assert.equal(await openSession(b), game);
  assert.equal(await seat(travel, b), 'failed removed');

  // Out after the entry, without a room and with one.
  const enters = entry(c, travel);
  const [, kicked] = await race(enters, out(a, c));
  assert.deepEqual([kicked.drops, await seat(travel, c)], [[], 'failed removed']);
  const page = await sql('party_arrival_read', c, sidOf(enters));
  assert.deepEqual([page.state, page.code, page.roster], ['failed', 'removed', [a]]);

  const two = await partyOf(3);
  const [d, e, f] = two.users as [string, string, string];
  const again = await trip(two);
  const match = await room(again);
  const [, removed] = await race(entry(e, again), out(d, e));
  assert.deepEqual(removed.drops, [drop(match, e)], 'the room is told');

  // party.arrived before that, with a room: the seat stays joined for the room, and leads nowhere any more. The room hears of it all the same.
  const sid = await enter(f, again);
  const [arrived, gone] = await race(['party_arrived', f, sid, again, true, null], out(d, f));
  assert.equal(arrived.error, undefined);
  assert.deepEqual([gone.drops, await seat(again, f)], [[drop(match, f)], 'joined removed']);
  // After it: the report finds no seat.
  const three = await partyOf(3);
  const [g, h, i] = three.users as [string, string, string];
  const third = await trip(three);
  const hSid = await enter(h, third);
  // Without a room the report is refused, so it cannot keep the seat.
  const [early, lost] = await race(['party_arrived', h, hSid, third, true, null], out(g, h));
  assert.deepEqual([early, lost.drops, await seat(third, h)], [{ error: 'not_on_travel' }, [], 'failed removed']);
  const iSid = await enter(i, third);
  await room(third);
  const [, tooLate] = await race(out(g, i), ['party_arrived', i, iSid, third, true, null]);
  assert.deepEqual([tooLate, await seat(third, i)], [{ error: 'not_on_travel' }, 'failed removed']);

  // While a room is being made: whoever made it learns who is missing, and tells it.
  const four = await partyOf(3);
  const [j, k, l] = four.users as [string, string, string];
  const fourth = await trip(four);
  assert.deepEqual((await sql('party_room_claim', fourth)).roster, by([j, k, l]));
  const making = `${uuid(8)}.nakama`;
  const [while1, stored] = await race(out(j, k), ['party_room_store', fourth, making]);
  assert.deepEqual([while1.drops, stored], [[], { stored: true, roster: by([j, l]) }]);
  // After party.arrival answered `ready`: a drop, and the next answer is the end.
  const lSid = await enter(l, fourth);
  assert.equal((await sql('party_arrival_read', l, lSid)).matchId, making);
  assert.deepEqual((await sql(...out(j, l))).drops, [drop(making, l)]);
  assert.deepEqual((await sql('party_arrival_read', l, lSid)).code, 'removed');
  await sound();
}
{
  // The leader cancels before the entry, after it, and while a room is being made.
  const party = await partyOf(2);
  const [a, b] = party.users as [string, string];
  const travel = await trip(party);
  const game = await playing(b);
  const [, late] = await race(['party_travel_cancel', a], entry(b, travel, { confirm: true }));
  assert.deepEqual([late, await openSession(b)], [{ error: 'travel_closed' }, game]);

  const second = await trip(party);
  const enters = entry(b, second, { confirm: true });
  const [, cancel] = await race(enters, ['party_travel_cancel', a]);
  assert.equal(cancel.notify.length, 1);
  assert.deepEqual(await sql('party_room_claim', second), { closed: true, code: '', rooms: 0, ...NONE });
  assert.equal(await openSession(b), sidOf(enters), 'a normal session in the chosen game');

  const third = await trip(party);
  assert.equal((await sql('party_room_claim', third)).create, true);
  const [, stored] = await race(['party_travel_cancel', a], ['party_room_store', third, 'made-too-late']);
  assert.equal(stored.stored, false);
  assert.equal(await one('SELECT match_id FROM game.party_travel WHERE travel_id = $1', [third]), null);
  assert.equal((await sql('party_room_claim', third)).closed, true);
}
{
  // A password reset and an entry, in both orders. Afterwards: no unused ticket, no open session, and
  // the old login gets nowhere.
  const party = await partyOf(2);
  const [a, b] = party.users as [string, string];
  const travel = await trip(party);
  const after = async (user: string) => {
    assert.equal(await one('SELECT count(*) FROM game.auth_ticket WHERE user_id = $1 AND used_at IS NULL', [user]), '0');
    assert.equal(await openSession(user), null);
    for (const login of [LOGIN, null]) await refused(entry(user, travel, { login, confirm: true }), 'unauthorized');
  };
  const game = await playing(a);
  const [, refusedEntry] = await race(['account_revoke', a], entry(a, travel, { confirm: true }));
  assert.deepEqual(refusedEntry, { error: 'unauthorized' });
  assert.equal(await one('SELECT state FROM game.game_session WHERE session_id = $1', [game]), 'closed', 'by the reset itself');
  assert.equal(await seat(travel, a), 'held ');
  await after(a);

  const enters = entry(b, travel);
  const [entered] = await race(enters, ['account_revoke', b]);
  assert.equal(entered.sessionId, sidOf(enters));
  assert.equal(await seat(travel, b), 'entered ', 'the seat waits for the new login');
  await after(b);
  const login = Math.floor(Date.now() / 1000) + 5;
  assert.equal((await sql(...entry(b, travel, { login }))).error, 'already_travelling');
  await enter(b, travel, { login, confirm: true });
  await enter(a, travel, { login });
}
{
  // A reward for the old game is being written: the entry waits for the session row, and the reward stays.
  const party = await partyOf(2);
  const [a] = party.users as [string];
  const travel = await trip(party);
  const game = await playing(a, 'sproto-fighter');
  const reward: Call = ['apply_event', a, game, 'sproto-fighter', 'fighter.story_level_complete', { world: 1 }, 'reward-1', 'ab'.repeat(32), 1, false];
  const enters = entry(a, travel, { confirm: true });
  const [paid, entered] = await race(reward, enters, 'transactionid');
  assert.equal(paid.error, undefined, JSON.stringify(paid));
  assert.equal(entered.error, undefined);
  assert.equal(await one('SELECT relic_id FROM game.relic_claim WHERE user_id = $1', [a]), 'tidebreaker_belt');
  assert.equal(await openSession(a), sidOf(enters));

  // An entry that waits for `portal:` holds nothing the party needs: a kick gets through at once.
  await holder.run('BEGIN');
  await holder.run(LOCK, [`portal:${party.users[1]}`]);
  await waiter.waits(...text(entry(party.users[1]!, travel)));
  assert.ok(await ends(send(pool[0]!, ['party_kick', a, party.users[1]])));
  await holder.run('COMMIT');
  assert.deepEqual(json(await waiter.done()), { error: 'not_on_travel' });
}

// ---------------------------------------------------------------- 16. one room

{
  const party = await partyOf(6);
  const travel = await trip(party);
  const six = await together([`party:${party.id}`], party.users.map(() => ['party_room_claim', travel]));
  const create = six.filter((answer) => answer.create);
  assert.deepEqual(create, [{ create: true, leaderId: party.users[0], options: {}, roster: by(party.users), ...NONE }], 'six arrivals, one creator');
  for (const answer of six.filter((a) => !a.create)) {
    assert.equal(answer.wait, true);
    assert.ok(Number.isInteger(answer.ageMs) && answer.ageMs >= 0 && answer.ageMs < 60_000);
    assert.deepEqual([answer.notify, answer.drops], [[], []]);
  }

  // A dead creator frees the claim after ten seconds, one that failed does so at once.
  const claimedAgo = (age: string) => write('UPDATE game.party_travel SET creating_at = now() - $2::interval WHERE travel_id = $1', [travel, age]);
  await claimedAgo('9 seconds');
  assert.ok((await sql('party_room_claim', travel)).ageMs >= 9000);
  await claimedAgo('10.5 seconds');
  assert.equal((await sql('party_room_claim', travel)).create, true);
  assert.equal((await sql('party_room_claim', travel)).wait, true);
  assert.equal(await sql('party_room_free', travel), null);
  assert.equal((await sql('party_room_claim', travel)).create, true);

  // Two creators overlap: the second uses the room that is there.
  const [first, second] = await race(['party_room_store', travel, 'room-1'], ['party_room_store', travel, 'room-1b']);
  assert.deepEqual([first, second], [{ stored: true, roster: by(party.users) }, { stored: false, roster: by(party.users) }]);
  await sql('party_room_free', travel);
  assert.deepEqual(await sql('party_room_claim', travel), { matchId: 'room-1', ...NONE });

  // An empty room that died is replaced, three rooms at most. Six pages may all notice it.
  await sql('party_arrived', party.users[1], await enter(party.users[1]!, travel), travel, false, 'room_failed');
  const noticed = await together([`party:${party.id}`], party.users.map(() => ['party_room_gone', travel, 'room-1']));
  assert.deepEqual(noticed, party.users.map(() => ({ result: 'retry', ...NONE })));
  assert.deepEqual((await sql('party_room_claim', travel)).create, true);
  await sql('party_room_store', travel, 'room-2');
  assert.equal((await sql('party_room_gone', travel, 'room-1')).result, 'retry', 'about the old one');
  assert.equal((await sql('party_room_claim', travel)).matchId, 'room-2');
  await sql('party_room_gone', travel, 'room-2');
  await sql('party_room_claim', travel);
  await sql('party_room_store', travel, 'room-3');
  const at = await rev(party.id);
  assert.deepEqual(await sql('party_room_gone', travel, 'room-3'), { result: 'ended', notify: told(party.id, at + 1, party.users), drops: [] });
  assert.deepEqual(await sql('party_room_gone', travel, 'room-3'), { result: 'ended', ...NONE });
  assert.equal(await closed(travel), 'closed ');

  // One that someone joined is not replaced, nor one that dies after enter_by.
  for (const why of ['joined', 'late'] as const) {
    const pair = await partyOf(2);
    const next = await trip(pair);
    const match = await room(next);
    const sid = await enter(pair.users[1]!, next);
    if (why === 'joined') await sql('party_arrived', pair.users[1], sid, next, true, null);
    else await past(next);
    assert.equal((await sql('party_room_gone', next, match)).result, 'ended', why);
    assert.equal(await closed(next), 'closed ');
  }
  assert.deepEqual(await sql('party_room_claim', uuid(6)), { closed: true, code: '', rooms: 0, ...NONE });
  assert.deepEqual(await sql('party_room_store', uuid(6), 'x'), { stored: false, roster: [] });
  assert.deepEqual(await sql('party_room_gone', uuid(6), 'x'), { result: 'ended', ...NONE });
  assert.equal(await sql('party_room_free', uuid(6)), null);
}

// ---------------------------------------------------------------- 17, 18. how a trip ends

{
  // A closed trip with a room answers with it. (Coming back into it is tested above.)
  const party = await partyOf(2);
  const [a, b] = party.users as [string, string];
  const running = await trip(party);
  const match = await room(running);
  await sql('party_travel_cancel', a);
  assert.deepEqual(await sql('party_room_claim', running), { matchId: match, ...NONE });
  const never = await trip(party);
  await sql('party_travel_cancel', a);
  assert.deepEqual(await sql('party_room_claim', never), { closed: true, code: '', rooms: 0, ...NONE });

  // Fewer than the game needs before there is a room: by "no", by a kick, by a page that cannot.
  for (const why of ['stay', 'kick', 'fail'] as const) {
    const pair = await partyOf(2);
    const [lead, other] = pair.users as [string, string];
    const travel = await trip(pair, { min: 2 });
    const at = await rev(pair.id);
    const users = why === 'fail' ? at + 1 : at;
    const call: Call = why === 'stay' ? ['party_stay', other, travel]
      : why === 'kick' ? ['party_kick', lead, other]
        : ['party_arrived', other, await enter(other, travel), travel, false, 'world_full'];
    const answer = await sql(...call);
    assert.deepEqual([answer.notify, answer.drops], [told(pair.id, users + 1, pair.users), []], why);
    assert.equal(await closed(travel), 'closed party_too_small');
    assert.equal(await seat(travel, other), { stay: 'declined ', kick: 'failed removed', fail: 'failed world_full' }[why]);
    assert.deepEqual(await sql('party_room_claim', travel), { closed: true, code: 'party_too_small', rooms: 0, ...NONE });
  }
  // With a room it goes on, and the room hears of it.
  const pair = await partyOf(2);
  const [lead, other] = pair.users as [string, string];
  const travel = await trip(pair, { min: 2 });
  const live = await room(travel);
  assert.deepEqual((await sql('party_stay', other, travel)).drops, [drop(live, other)]);
  assert.equal(await closed(travel), 'open');
  assert.deepEqual(await sql('party_stay', other, travel), NONE, 'twice is once');
  await refused(['party_stay', b, travel], 'not_on_travel');
  assert.deepEqual((await sql('party_stay', lead, travel)).drops, [drop(live, lead)]);
  assert.equal(await closed(travel), 'closed ', 'no live seat left');

  // A page out of date keeps its seat and the trip open, for everyone, until a reload fits.
  const three = await partyOf(3);
  const late = await trip(three, { min: 2 });
  const sids = new Map<string, string>();
  for (const user of three.users) {
    const sid = await enter(user, late);
    sids.set(user, sid);
    assert.equal((await sql('party_seat_code', user, sid, late, 'version_mismatch')).notify.length, 1);
    assert.equal(await seat(late, user), 'entered version_mismatch');
  }
  assert.equal(await closed(late), 'open');
  const [c, d, e] = three.users as [string, string, string];
  assert.deepEqual(await sql('party_seat_code', c, sids.get(c), late, 'version_mismatch'), NONE);
  assert.equal((await sql('party_seat_code', c, sids.get(c), late, '')).notify.length, 1);
  assert.equal(await seat(late, c), 'entered ');
  await sql('party_seat_code', c, sids.get(c), late, 'Not a <code>');
  assert.equal(await seat(late, c), 'entered failed');
  await sql('party_seat_code', c, sids.get(c), late, null);
  await refused(['party_seat_code', c, sids.get(d), late, ''], 'not_on_travel');
  await refused(['party_seat_code', c, null, late, ''], 'not_on_travel');

  // party.arrived: the caller's own bound seat, and joined only when there is a room to be in.
  await refused(['party_arrived', c, sids.get(c), late, true, null], 'not_on_travel');
  await refused(['party_arrived', c, sids.get(d), late, true, null], 'not_on_travel');
  await refused(['party_arrived', c, null, late, true, null], 'not_on_travel');
  await refused(['party_arrived', c, sids.get(c), uuid(6), true, null], 'not_on_travel');
  const place = await room(late);
  assert.equal((await sql('party_arrived', c, sids.get(c), late, false, 'room_failed')).drops.length, 0);
  assert.equal(await seat(late, c), 'entered room_failed');
  assert.equal((await sql('party_arrived', c, sids.get(c), late, true, 'ignored')).notify.length, 1);
  assert.equal(await seat(late, c), 'joined ');
  assert.deepEqual(await sql('party_arrived', c, sids.get(c), late, false, 'match_over'), NONE);
  assert.equal(await seat(late, c), 'joined ', 'joined is final');
  await refused(['party_seat_code', c, sids.get(c), late, 'room_failed'], 'not_on_travel');
  assert.deepEqual(await sql('party_stay', c, late), NONE);
  assert.deepEqual((await sql('party_arrived', d, sids.get(d), late, null, '<b>Bad</b>')).drops, [drop(place, d)], 'NULL is not ok');
  assert.equal(await seat(late, d), 'failed failed');
  await sql('party_arrived', e, sids.get(e), late, false, `x${'y'.repeat(40)}`);
  assert.equal(await seat(late, e), 'failed failed', 'too long');
}
{
  // enter_by passes. Without a room the trip is over; with one, held seats are too late and the room
  // hears of it, while a page with a code may still come back.
  const party = await partyOf(3);
  const [a, b, c] = party.users as [string, string, string];
  const none = await trip(party);
  await enter(a, none);
  await past(none);
  assert.equal((await sql('party_sweep', party.id, [])).notify.length, 1);
  assert.deepEqual([await closed(none), await seat(none, a), await seat(none, b)], ['closed ', 'entered ', 'failed too_late']);

  const travel = await trip(party);
  const match = await room(travel);
  const sid = await enter(a, travel, { confirm: true });
  await sql('party_seat_code', a, sid, travel, 'version_mismatch');
  const bSid = await enter(b, travel);
  await past(travel);
  const at = await rev(party.id);
  assert.deepEqual(await sql('party_sweep', party.id, []), { partyId: party.id, notify: told(party.id, at + 1, party.users), drops: [drop(match, c)] });
  assert.equal(await seat(travel, c), 'failed too_late');
  assert.equal(await closed(travel), 'open', 'a live seat in a private room keeps it open');
  assert.deepEqual((await sql('party_arrival_read', b, bSid)).roster, [b], 'a code is not live after enter_by');
  await sql('party_seat_code', a, sid, travel, '');
  assert.deepEqual((await sql('party_arrival_read', b, bSid)).roster, by([a, b]));

  // Games without a private room: everyone has gone their own way.
  for (const kind of ['none', 'world']) {
    const solo = await trip(party, { room: kind });
    if (kind === 'world') await room(solo);
    await enter(a, solo, { confirm: true });
    await past(solo);
    await sql('party_room_claim', solo);
    assert.equal(await closed(solo), 'closed ', kind);
  }

  // The claim itself finds out, and tells the party.
  const last = await partyOf(2);
  const over = await trip(last);
  await past(over);
  assert.deepEqual(await sql('party_room_claim', over), { closed: true, code: 'party_too_small', rooms: 0, notify: told(last.id, 3, last.users), drops: [] });

  // Leaving takes the seats of closed trips as well, and the room of each is told.
  const pair = await partyOf(2);
  const [d, e] = pair.users as [string, string];
  const [one1, two2] = [await trip(pair), await trip(pair)];
  const old = [one1, await trip(pair)];
  const rooms = [];
  for (const id of [one1, old[1]!]) {
    await write('UPDATE game.party_travel SET match_id = $2 WHERE travel_id = $1', [id, `match-${id}`]);
    rooms.push(`match-${id}`);
  }
  await enter(e, old[1]!);
  const left = await sql('party_leave', e);
  assert.deepEqual(left.drops.map((x: Json) => x.matchId).sort(), rooms.sort());
  for (const id of [one1, two2, old[1]!]) assert.equal(await seat(id, e), 'failed removed');
  assert.equal(await seat(old[1]!, d), 'held ');

  // The party ends while a room runs: whoever is in it stays, with everything that belongs to it.
  const end = await sql('party_leave', d);
  assert.equal(end.notify[0].users[0], d);
  assert.equal(await closed(old[1]!), 'closed ');
  await sound();
}

// ---------------------------------------------------------------- 19. clean-up and erasing

{
  const list = async () => by(await sql('social_clean_list', 500));
  const cleaned = async () => { for (const id of await list()) assert.equal(await sql('party_clean', id), true); };
  await cleaned();
  assert.deepEqual(await list(), [], 'nothing is left for a second run');

  // In use for three days: made long ago, one member seen today.
  const used = await partyOf(3);
  await write("UPDATE game.party SET created_at = now() - interval '3 days', changed_at = now() - interval '3 days' WHERE party_id = $1", [used.id]);
  await silent(used.users[0]!, '3 days'); await silent(used.users[1]!, '25 hours'); await silent(used.users[2]!, '23 hours');
  const travel = await trip(used);
  const stale = await partyOf(2);
  const [p, q] = [await trip(stale), await trip(stale)];
  await enter(stale.users[0]!, q);
  await write("INSERT INTO game.social_prefs (user_id, invites, updated_at) VALUES ($1, 'nobody', now() - interval '2 years')", [stale.users[0]]);
  const prefs = await one('SELECT count(*) FROM game.social_prefs');
  const [guest, guest2] = await people(2) as [string, string];
  const [dead, alive] = [await invite(used.id, used.users[0]!, guest, '-1 seconds'), await invite(used.id, used.users[0]!, guest2)];
  assert.deepEqual(await list(), [used.id]);
  for (const user of stale.users) await silent(user, '25 hours');
  await write("UPDATE game.party_travel SET closed_at = now() - interval '25 hours' WHERE travel_id = $1", [p]);
  assert.deepEqual(await list(), by([used.id, stale.id]));
  assert.equal((await sql('social_clean_list', 1)).length, 1);

  // A party that someone is changing waits for the next hour. The clean-up does not.
  await holder.run('BEGIN');
  await holder.run(LOCK, [`party:${stale.id}`]);
  const tried = send(waiter, ['party_clean', stale.id]);
  assert.ok(await ends(tried));
  assert.equal(await tried, false);
  await holder.run('COMMIT');
  assert.equal(await partyOfUser(stale.users[0]!), stale.id);

  // Back after a day, at the very moment of the clean-up.
  await holder.run('BEGIN');
  await holder.run('UPDATE game.party_member SET seen_at = now() WHERE user_id = $1', [stale.users[1]]);
  await waiter.waits(...text(['party_clean', stale.id]));
  await holder.run('COMMIT');
  assert.equal(json(await waiter.done()), true);
  assert.equal(await partyOfUser(stale.users[0]!), stale.id, 'the party is kept');
  assert.equal(await closed(p), null, 'the old trip is gone');
  assert.equal(await seat(p, stale.users[0]!), null, 'with its seats');

  await silent(stale.users[1]!, '25 hours');
  await cleaned();
  assert.equal(await partyOfUser(stale.users[0]!), null);
  assert.equal(await closed(q), 'closed ', 'a trip outlives its party');
  assert.deepEqual([await members(used.id), await closed(travel)], [used.users, 'open']);
  assert.equal(await one('SELECT string_agg(invite_id::text, $1) FROM game.party_invite WHERE party_id = $2', [',', used.id]), alive);
  assert.notEqual(dead, alive);
  await write("UPDATE game.party_travel SET created_at = now() - interval '49 hours' WHERE travel_id = ANY ($1::uuid[])", [[q, travel]]);
  await cleaned();
  assert.deepEqual([await closed(q), await closed(travel)], [null, null], 'two days after its start, open or not');
  assert.equal(await one('SELECT count(*) FROM game.social_prefs'), prefs, 'a missing row would open a closed setting');
}
/** Every uuid and uuid[] column of this area that holds the id. */
async function holding(id: string): Promise<string[]> {
  const columns = await rows(`SELECT table_name AS t, column_name AS c, data_type AS d FROM information_schema.columns
    WHERE table_schema = 'game' AND udt_name IN ('uuid', '_uuid') AND table_name = ANY ($1::text[]) ORDER BY 1, 2`, [OURS]);
  assert.deepEqual([...new Set(columns.map((column) => column.t))], [...OURS].sort(), 'every table has such a column');
  return (await rows(columns.map(({ t, c, d }) => `SELECT '${t}.${c}' AS place FROM game.${t} WHERE '${id}' = ${d === 'ARRAY' ? `ANY (${c})` : c} GROUP BY 1`).join(' UNION ALL '))).map((row) => row.place!);
}
{
  // A deleted account leaves its party and nothing of its own.
  const party = await partyOf(3);
  const [a, b, c] = party.users as [string, string, string];
  const [d, e] = await people(2) as [string, string];
  await friends(a, d); await friends(d, e);
  const travel = await trip(party, { min: 2, users: [a, b] });
  const match = await room(travel);
  await sql('party_arrived', a, await enter(a, travel), travel, true, null);
  const other = await partyOf(1);
  await invite(other.id, other.users[0]!, a); await invite(other.id, a, d);
  // An earlier party, with a trip that still has the account's seat.
  const earlier = await partyOf([e, ...await people(1)]);
  const old = await trip(earlier);
  await write("INSERT INTO game.party_seat (travel_id, user_id, state, sid) VALUES ($1, $2, 'joined', $3)", [old, a, uuid(3)]);
  await sql('friend_ask_claim', a, e, true); await sql('friend_ask_claim', d, a, false);
  await write('INSERT INTO game.party_ask (from_user, to_user) VALUES ($1, $2), ($2, $1), ($2, $3)', [a, d, e]);
  await sql('friend_ask_claim', d, e, false);
  // Another party it was kicked from. And a party it once led: only its trip is left.
  const kicker = await partyOf([...await people(1), ...await people(1)]);
  await write('UPDATE game.party SET kicked = $2::uuid[] WHERE party_id = $1', [kicker.id, [d, a]]);
  const ended = uuid(6);
  await write("INSERT INTO game.party_travel (travel_id, party_id, leader_id, game_id, room, enter_by, closed_at) VALUES ($1, gen_random_uuid(), $2, $3, 'none', now(), now())", [ended, a, COOP]);
  const at = await rev(party.id);
  assert.ok((await holding(a)).length >= 10, 'the id is in nearly every column before');
  const answer = await sql('social_erase', a);
  assert.deepEqual(await holding(a), []);
  assert.deepEqual(answer.notify.filter((n: Json) => n.partyId === kicker.id), told(kicker.id, 2, kicker.users));
  assert.equal(await one('SELECT kicked FROM game.party WHERE party_id = $1', [kicker.id]), JSON.stringify([d]), 'only this one is taken off');
  assert.equal(await one('SELECT count(*) FROM game.party_travel WHERE leader_id = $1', [b]), '0', 'the new leader has started no trip');
  assert.deepEqual(answer.drops, [drop(match, a)]);
  assert.deepEqual(answer.notify.find((n: Json) => n.partyId === party.id).users.includes(c), true);
  assert.ok(answer.notify.find((n: Json) => n.partyId === party.id).rev > at);
  assert.equal(await leader(party.id), b);
  assert.equal(count(pg, `SELECT 1 FROM game.party_ask WHERE from_user = '${d}'`), 1, "other people's rows stay");
  const before = await state();
  assert.deepEqual(await sql('social_erase', a), NONE);
  assert.deepEqual(await state(), before, 'a second run changes nothing');
  await sound();

  // The last member, with an open trip and a closed one that somebody else still has a seat in.
  const alone = await partyOf(2);
  const [z, gone] = alone.users as [string, string];
  const shared = await trip(alone);
  const place = await room(shared);
  const page = await enter(gone, shared);
  await sql('party_arrived', gone, page, shared, true, null);
  const open = await trip(alone, { users: [z] });
  await sql('party_leave', gone);
  const next = await rev(alone.id) + 1;
  assert.deepEqual(await sql('social_erase', z), { notify: told(alone.id, next, [z]), drops: [drop(place, z)] });
  assert.deepEqual(await holding(z), []);
  assert.deepEqual([await leader(alone.id), await closed(open), await seat(shared, gone)], [null, 'closed ', 'joined removed']);
  assert.equal((await sql('party_arrival_read', gone, page)).matchId, place, 'who is in the room still finds it');
  const end = await state();
  assert.deepEqual(await sql('social_erase', z), NONE);
  assert.deepEqual(await state(), end);
}

// ---------------------------------------------------------------- 15. everything at once

{
  const seed = Number(process.env.PARTY_SEED ?? Date.now() % 1_000_000);
  console.log(`party mix: PARTY_SEED=${seed}`);
  const crowd = await people(10);
  await write(`INSERT INTO user_edge (source_id, destination_id, state, position) SELECT a, b, 0, 1000000 + row_number() OVER ()
    FROM unnest($1::uuid[]) a, unnest($1::uuid[]) b WHERE a <> b`, [crowd]);
  const ran: Record<string, number> = {};

  const work = async (at: PgSession, random: () => number) => {
    const pick = <T>(list: T[]): T => list[Math.floor(random() * list.length)]!;
    const some = async (query: string, args: unknown[] = []) => (await read(at, `SELECT * FROM (${query}) o ORDER BY random() LIMIT 1`, args))[0] ?? {};
    // Most steps look for someone who has something to do. By the time of the call it may be gone.
    const seatOf = (where: string) => some(`SELECT s.user_id, s.travel_id, s.sid, t.game_id, t.match_id, t.party_id
      FROM game.party_seat s JOIN game.party_travel t USING (travel_id) WHERE s.user_id = ANY ($1::uuid[]) AND ${where}`, [crowd]);
    const call = async (...c: Call) => {
      const answer = await send(at, c);
      if (!answer?.error) ran[c[0]] = (ran[c[0]] ?? 0) + 1;
      return answer;
    };
    const lead = async () => (await some('SELECT leader_id FROM game.party WHERE leader_id = ANY ($1::uuid[])', [crowd])).leader_id ?? pick(crowd);
    const steps: [weight: number, step: () => Promise<unknown>][] = [
      [2, () => call(...plainEntry(pick(crowd)))],
      [7, async () => {
        const seat = await seatOf("s.state IN ('held', 'entered', 'joined') AND (t.closed_at IS NULL OR random() < 0.2)");
        await call(...entry(seat.user_id ?? pick(crowd), seat.travel_id ?? uuid(6), { game: seat.game_id ?? COOP, confirm: random() < 0.8, live: seat.match_id }));
      }],
      [3, async () => {
        const user = random() < 0.6 ? await lead() : pick(crowd);
        await call('party_invite_send', user, pick(crowd), uuid(4), uuid(5), true);
        // The limits must not stop the mix. One row, without a lock, like a beat.
        await at.run("UPDATE game.party_ask SET asked_at = asked_at - interval '2 hours' WHERE id = (SELECT max(id) FROM game.party_ask WHERE from_user = $1)", [user]);
      }],
      [4, async () => {
        const invited = await some('SELECT invite_id, party_id, to_user FROM game.party_invite WHERE to_user = ANY ($1::uuid[])', [crowd]);
        await call('party_join', invited.to_user ?? pick(crowd), invited.party_id ?? uuid(4), invited.invite_id ?? null);
      }],
      [1, async () => {
        const door = await some("SELECT party_id FROM game.party WHERE open_to = 'friends' AND leader_id = ANY ($1::uuid[])", [crowd]);
        await call('party_join', pick(crowd), door.party_id ?? uuid(4), null);
      }],
      [1, async () => {
        const invited = await some('SELECT invite_id, to_user FROM game.party_invite WHERE to_user = ANY ($1::uuid[])', [crowd]);
        await call('party_respond_no', invited.to_user ?? pick(crowd), invited.invite_id ?? uuid(5));
      }],
      [1, () => call('party_leave', pick(crowd))],
      [1, async () => call('party_kick', await lead(), pick(crowd))],
      [1, () => call('party_block', pick(crowd), pick(crowd))],
      [1, async () => call('party_set', await lead(), random() < 0.5 ? pick(crowd) : null, pick(['friends', 'invite', null]))],
      [4, async () => {
        const [user, id] = [await lead(), uuid(6)];
        const party = (await some('SELECT party_id FROM game.party_member WHERE user_id = $1', [user])).party_id;
        const answer = await call('party_travel_open', user, party, id, pick([COOP, RACER]), pick(['private', 'private', 'none']), pick([1, 1, 2]), {}, crowd, {});
        if (!answer.error) await at.run("UPDATE game.party_travel SET created_at = created_at - interval '2 hours' WHERE travel_id = $1", [id]);
      }],
      [1, async () => call('party_travel_cancel', await lead())],
      [1, async () => {
        const seat = await seatOf("s.state IN ('held', 'entered')");
        await call('party_stay', seat.user_id, seat.travel_id);
      }],
      [4, async () => {
        const seat = await seatOf("s.state = 'entered'");
        await call('party_arrived', seat.user_id, seat.sid, seat.travel_id, random() < 0.7, pick(['room_failed', 'version_mismatch', 'match_full', 'x y']));
      }],
      [5, async () => {
        const { travel_id: travel } = await seatOf('t.closed_at IS NULL');
        const claim = await call('party_room_claim', travel);
        if (claim.create) await call('party_room_store', travel, `${uuid(8)}.nakama`);
        else if (claim.matchId && random() < 0.4) await call('party_room_gone', travel, claim.matchId);
      }],
      [2, async () => {
        const user = pick(crowd);
        await at.run('UPDATE game.party_member SET seen_at = now() - $2::interval WHERE user_id = $1', [user, pick(['0 seconds', '0 seconds', '3 minutes', '3 hours', '2 days'])]);
        await call('party_sweep', (await some('SELECT party_id FROM game.party_member WHERE user_id = $1', [user])).party_id, []);
      }],
      [1, async () => {
        const seat = await seatOf('t.closed_at IS NOT NULL');
        await at.run("UPDATE game.party_travel SET closed_at = closed_at - interval '2 days' WHERE travel_id = $1", [seat.travel_id]);
        await call('party_clean', seat.party_id ?? uuid(4));
        await call('social_clean_list', 20);
      }],
      [2, () => call('party_read', pick(crowd))],
      [0.3, () => call('social_erase', pick(crowd))],
    ];
    const total = steps.reduce((sum, [weight]) => sum + weight, 0);
    await at.run('SELECT setseed($1)', [random()]);
    for (let i = 0; i < 160; i += 1) {
      let at1 = random() * total;
      await steps.find(([weight]) => (at1 -= weight) < 0)![1]();
    }
  };
  // mulberry32: the same seed makes the same choices on each connection. What they meet still differs.
  const generator = (start: number) => { let s = start; return () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };

  let over = false;
  let looks = 0;
  const watch = (async () => { while (!over) { await sound(); looks += 1; await pause(3); } })();
  await Promise.all([...pool, holder, waiter].map((at, i) => work(at, generator(seed + i * 7919)))).finally(() => { over = true; });
  await watch;
  assert.ok(looks > 20);
  const wanted = ['open_portal', 'party_travel_enter', 'party_invite_send', 'party_join', 'party_respond_no', 'party_leave', 'party_kick', 'party_block', 'party_travel_open',
    'party_travel_cancel', 'party_stay', 'party_arrived', 'party_room_claim', 'party_room_store', 'party_room_gone', 'party_sweep', 'party_set', 'party_clean', 'social_erase'];
  assert.deepEqual(wanted.filter((name) => !ran[name]), [], `each of them succeeded at least once: ${JSON.stringify(ran)}`);
  assert.ok(ran.party_travel_enter! >= 20, `entries: ${ran.party_travel_enter}`);
}

await Promise.all([db, holder, waiter, ...pool].map((at) => at.close()));
pg.audit();
console.log('pg party ok');
