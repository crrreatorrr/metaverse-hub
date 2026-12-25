// A deleted account in a world of The People's Bitcoin: the question whether it still exists, on Postgres. What the
// world does with the answer is in test/games/pb_deleted_account.test.ts.
import assert from 'node:assert/strict';
import { presence } from '../unit/harness';
import { freshPg, gameCtx, openGameSession } from './rig';
import { person } from './social_kit';

const GAME = 'peoples-bitcoin';
const pg = freshPg('pb_deleted_account');
const { nk } = pg.mod;
const sim = (pg.mod.global.PbSim as { version: string }).version;
const [ann, ben, cat] = ['ann', 'ben', 'cat'].map((name) => person(pg, name)) as [string, string, string];
const ctx = new Map([ann, ben, cat].map((id) => [id, gameCtx(id, GAME, openGameSession(pg, id, GAME))]));

// The rig's storage is a map. This is the foreign key of the real table, with its words.
const fake = nk as unknown as { storageWrite(rows: { userId?: string }[]): unknown };
const write = fake.storageWrite.bind(nk);
let refused = 0;
fake.storageWrite = (rows) => {
  const there = new Set(pg.run('SELECT id::text AS id FROM users').map((row) => row.id));
  if (rows.some((row) => row.userId && !there.has(row.userId) && row.userId !== '00000000-0000-0000-0000-000000000000')) {
    refused += 1;
    throw new Error('failed to write storage objects: ERROR: insert or update on table "storage" violates foreign key constraint "storage_user_id_fkey" (SQLSTATE 23503)');
  }
  return write(rows);
};

const { matchId } = pg.mod.call<{ worlds: { matchId: string }[] }>('pb.worlds', ctx.get(ann)!).worlds[0]!;
const world = pg.mod.driver(matchId);
for (const id of [ann, ben, cat]) {
  const who = presence(id, id);
  assert.equal(world.join([who], ctx.get(id)!)[0]!.accept, true);
  world.loop([{ sender: who, opCode: 1, data: { proto: 1, sim } }]);
}
// Ben is banned, and that is no deletion: his character is saved like everybody's.
pg.run('UPDATE users SET disable_time = now() WHERE id = $1::uuid', [ben]);
pg.run('DELETE FROM users WHERE id = $1::uuid', [ann]);
world.terminate();
assert.equal(refused, 1);
assert.deepEqual([ann, ben, cat].map((id) => nk.storage.has(`pb_character/main/${id}`)), [false, true, true]);
const lines = pg.mod.logger.lines.filter((line) => line.message.includes('is deleted'));
assert.deepEqual(lines.map((line) => line.message), [`[pb_world 1] the account ${ann} is deleted; its character is not kept`]);

console.log('pg pb deleted account ok');
