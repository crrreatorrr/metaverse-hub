// A player of The People's Bitcoin whose hub account is deleted (pb_world.ts, "Deleted accounts" in
// docs/games/pb-world.md). Nakama refuses every storage write for such a user, together with all other rows of the
// same call. The world must let the character go once, and must never drop one because storage is away.
// The refusals here have the words of Nakama 3.41.0 on Postgres; test/pg/pb_deleted_account.test.ts has the SQL.
import assert from 'node:assert/strict';
import { loadModule, presence, type Presence } from '../unit/harness';

const GAME = 'peoples-bitcoin';
const HELLO = 1;
const NO_USER = 'GoError: failed to write storage objects: ERROR: insert or update on table "storage" violates foreign key constraint "storage_user_id_fkey" (SQLSTATE 23503)';
const AWAY = 'GoError: failed to write storage objects: failed to connect to `host=postgres user=postgres database=nakama`: dial error (connect: connection refused)';
/** Loops: five a second, three to a tick. */
const GRACE = 3 * 18;
const MINUTE = 300;

interface Row { collection: string; key: string; userId: string; version?: string }

function hub() {
  const mod = loadModule({ clock: 1_800_000_000_000 });
  const { nk } = mod;
  const sim = (mod.global.PbSim as { version: string }).version;
  const deleted = new Set<string>();
  /** Every call of storageWrite: whose rows, and whether it went through. */
  const writes: { rows: Row[]; ok: boolean }[] = [];
  let asked = 0;
  const now = { away: false, usersAway: false, unnamed: false };
  nk.onSql("json_build_object('balance'", () => [{ result: JSON.stringify({ balance: 50, sessionCapLeft: 200, dailyCapLeft: 1000 }) }]);
  nk.onSql(/game\.ranked_score/, () => [{ result: JSON.stringify({ reason: null, posted: true, value: 0 }) }]);
  nk.onSql(/^SELECT id::text AS id FROM unnest.* NOT EXISTS .*FROM users/, ([ids]) => {
    asked += 1;
    if (now.away || now.usersAway) throw new Error(AWAY);
    return String(ids).replace(/[{}]/g, '').split(',').filter((id) => deleted.has(id) && !now.unnamed).map((id) => ({ id }));
  });
  const fake = nk as unknown as { storageWrite(rows: Row[]): unknown; storageRead(keys: Row[]): unknown };
  const write = fake.storageWrite.bind(nk);
  const read = fake.storageRead.bind(nk);
  fake.storageWrite = (rows) => {
    const call = { rows: [...rows], ok: false };
    writes.push(call);
    if (now.away) throw new Error(AWAY);
    // An update of a row that is gone fails on its version, before the foreign key is looked at.
    if (rows.some((r) => deleted.has(r.userId) && (!r.version || r.version === '*'))) throw new Error(NO_USER);
    const acks = write(rows);
    call.ok = true;
    return acks;
  };
  fake.storageRead = (keys) => {
    if (now.away) throw new Error(AWAY);
    return read(keys);
  };
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const varsOf = (n: number) => ({ scope: 'game', game: GAME, sid: `00000000-0000-4000-9000-${String(n).padStart(12, '0')}` });
  const listed = mod.call<{ worlds: { matchId: string }[] }>('pb.worlds', { userId: id(1), vars: varsOf(1) });
  const world = mod.driver(listed.worlds[0]!.matchId);
  const host = () => (world.state as { host: { size(): number } }).host;
  const join = (n: number) => {
    const who = presence(id(n), `player${n}`);
    const verdict = world.join([who], { vars: varsOf(n) })[0]!;
    return { who, verdict };
  };
  return {
    mod, world, deleted, writes, now, id, join,
    asked: () => asked,
    enter(n: number): Presence {
      const { who, verdict } = join(n);
      assert.equal(verdict.accept, true, verdict.rejectMessage);
      world.loop([{ sender: who, opCode: HELLO, data: { proto: 1, sim } }]);
      return who;
    },
    /** DELETE /v2/account: Postgres takes the rows of the user along, and Nakama closes the socket. */
    remove(who: Presence, socket = true) {
      deleted.add(who.userId);
      for (const key of [...nk.storage.keys()]) if (key.endsWith(`/${who.userId}`)) nk.storage.delete(key);
      if (socket) world.leave([who]);
    },
    held: () => host().size(),
    stored: (n: number) => nk.storage.has(`pb_character/main/${id(n)}`),
    /** What the world logged about this player, without the usual lines of a visit. */
    lines: (n: number) => mod.logger.lines.filter((l) => l.message.includes(id(n)) && !/\] (join|logout) |^score posted /.test(l.message)),
    bad: () => mod.logger.lines.filter((l) => l.level === 'error' || l.level === 'warn').map((l) => l.message),
  };
}

// Deleted before the first save, as it was found: the character went into a save that could never succeed.
{
  const h = hub();
  const who = h.enter(1);
  h.world.ticks(20);
  assert.equal(h.stored(1), false, 'not saved yet');
  h.remove(who);
  h.world.ticks(GRACE);
  assert.equal(h.held(), 0, 'the world has let the character go');
  const lines = h.lines(1);
  assert.deepEqual(lines.map((l) => [l.level, l.message]), [['info', `[pb_world 1] the account ${h.id(1)} is deleted; its character is not kept`]]);
  assert.deepEqual(h.bad(), []);
  assert.equal(h.asked(), 1);
  const before = h.writes.length;
  h.world.ticks(5 * MINUTE);
  assert.equal(h.writes.slice(before).filter((w) => w.rows.some((r) => r.userId === h.id(1))).length, 0, 'nothing is tried again');
  assert.equal(h.lines(1).length, 1);
  assert.match(h.world.match.label, /"players":0/);
}

// Deleted with a saved character: the write fails on the version of a row that is gone.
{
  const h = hub();
  const who = h.enter(1);
  h.world.ticks(MINUTE + 10);
  assert.equal(h.stored(1), true);
  h.remove(who);
  h.world.ticks(GRACE);
  assert.equal(h.held(), 0);
  assert.deepEqual(h.lines(1).map((l) => l.level), ['info'], JSON.stringify(h.lines(1)));
  assert.deepEqual(h.bad(), []);
  assert.equal(h.stored(1), false);
}

// The online row is refreshed every 30 s, so that write can be the first to fail. Also when the socket stays.
{
  const h = hub();
  const who = h.enter(1);
  h.world.ticks(20);
  h.remove(who, false);
  h.world.ticks(2 * MINUTE);
  assert.equal(h.held(), 1);
  assert.equal(h.lines(1).length, 1, JSON.stringify(h.lines(1)));
  assert.equal(h.asked(), 1);
  assert.equal(h.writes.filter((w) => !w.ok).length, 1, 'one refused write, whatever comes after it');
  h.world.leave([who]);
  h.world.ticks(GRACE);
  assert.equal(h.held(), 0);
  assert.equal(h.lines(1).length, 1);
}

// Storage is away for ten minutes: the character is kept and tried again, nobody is asked for, and nothing is lost.
{
  const h = hub();
  const who = h.enter(1);
  h.world.ticks(20);
  h.now.away = true;
  h.world.leave([who]);
  h.world.ticks(10 * MINUTE);
  assert.equal(h.held(), 1, 'kept');
  assert.equal(h.asked(), 0, 'an error that says nothing about the account asks nothing');
  h.now.away = false;
  h.world.ticks(60);
  assert.equal(h.held(), 0);
  assert.equal(h.stored(1), true, 'saved once storage is back');
}

// The refusal names a missing user, but the users cannot be read: the character is kept until they can.
{
  const h = hub();
  const who = h.enter(1);
  h.world.ticks(20);
  h.now.usersAway = true;
  h.remove(who);
  h.world.ticks(GRACE + MINUTE);
  assert.equal(h.held(), 1, 'kept without an answer');
  assert.ok(h.asked() <= 24, `asked ${h.asked()} times in 70 s, only after a refused write`);
  h.now.usersAway = false;
  h.world.ticks(MINUTE);
  assert.equal(h.held(), 0);
}

// Refused for a missing user, and the answer names nobody: nobody is let go.
{
  const h = hub();
  const who = h.enter(1);
  h.enter(2);
  h.world.ticks(20);
  h.now.unnamed = true;
  h.remove(who);
  h.world.ticks(GRACE + MINUTE);
  assert.equal(h.held(), 2);
  assert.equal(h.stored(2), true);
  assert.equal(h.lines(1).some((l) => l.message.includes('is deleted')), false);
}

// Kept because storage was away, and deleted meanwhile: it goes when storage is back, although its online row is
// long out of date. The world refreshes that row before it saves.
{
  const h = hub();
  const who = h.enter(1);
  h.world.ticks(20);
  h.now.away = true;
  h.world.leave([who]);
  h.world.ticks(3 * MINUTE);
  assert.equal(h.held(), 1);
  h.remove(who, false);
  h.now.away = false;
  h.world.ticks(60);
  assert.equal(h.held(), 0);
  assert.equal(h.asked(), 1);
}

// One write for several players: the deleted one does not hold the others back.
{
  const h = hub();
  const gone = h.enter(1);
  h.enter(2);
  h.enter(3);
  h.world.ticks(20);
  h.remove(gone, false);
  const before = h.writes.length;
  h.world.terminate();
  const characters = h.writes.slice(before).filter((w) => w.rows.some((r) => r.collection === 'pb_character'));
  assert.deepEqual(characters.map((w) => [w.rows.map((r) => r.userId), w.ok]), [
    [[h.id(1), h.id(2), h.id(3)], false],
    [[h.id(2), h.id(3)], true],
  ]);
  assert.equal(h.stored(2) && h.stored(3), true);
  assert.deepEqual(h.bad(), []);
}

// The login of a deleted account can work once more after a restart, which forgets what Nakama has logged out.
{
  const h = hub();
  h.deleted.add(h.id(1));
  assert.deepEqual(h.join(1).verdict, { accept: false, rejectMessage: 'already_online' });
  h.enter(2);
  assert.equal(h.held(), 1);
}

// A hundred of them once filled the world for everybody (NET.maxHeldCharacters).
{
  const h = hub();
  const all = Array.from({ length: 100 }, (_, n) => h.enter(n + 1));
  for (const who of all) h.remove(who);
  h.world.ticks(GRACE);
  assert.equal(h.held(), 0);
  assert.equal(h.join(101).verdict.accept, true, 'a new player comes in');
}

console.log('pb deleted account ok');
