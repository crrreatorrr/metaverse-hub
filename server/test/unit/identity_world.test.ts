// A People's Bitcoin world that shuts down writes all its characters at once. One of them belongs to a
// deleted account, which Postgres refuses together with the rest of that write. The others must still be
// saved. docs/contracts/sign-in-import.md §4.10, §12.
import assert from 'node:assert/strict';
import { loadModule, presence } from './harness';

const GONE = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const HELLO = 1;

for (const order of [[GONE, OTHER], [OTHER, GONE]]) {
  const mod = loadModule();
  const { PB_SIM_VERSION: sim } = mod.global as { PB_SIM_VERSION: string };
  const vars = (sid: string) => ({ vars: { scope: 'game', game: 'peoples-bitcoin', sid } });
  const listed = mod.call<{ worlds: { matchId: string }[] }>('pb.worlds', { userId: OTHER, ...vars(OTHER) });
  const world = mod.driver(listed.worlds[0]!.matchId);
  for (const user of order) {
    const player = presence(user, user === GONE ? 'Gone' : 'Other');
    world.join([player], vars(user));
    world.loop([{ sender: player, opCode: HELLO, data: { proto: 1, sim } }]);
  }

  // Nakama writes all rows of one call in one transaction, and a storage row refers to its user.
  const writes: string[][] = [];
  type Rows = { collection: string; userId: string }[];
  const write = (mod.nk.storageWrite as (rows: Rows) => unknown).bind(mod.nk);
  mod.nk.storageWrite = (rows: Rows) => {
    const characters = rows.filter((row) => row.collection === 'pb_character').map((row) => row.userId);
    if (characters.length) writes.push(characters);
    if (rows.some((row) => row.userId === GONE)) throw new Error('violates foreign key constraint "storage_user_id_fkey" (SQLSTATE 23503)');
    return write(rows);
  };
  world.terminate(5);
  assert.ok(writes.some((users) => users.length === 2), 'the case is real: both characters were in one write');
  assert.ok(mod.nk.storage.has(`pb_character/main/${OTHER}`), 'the other player is saved');
  assert.ok(!mod.nk.storage.has(`pb_character/main/${GONE}`));
}

console.log('identity world ok');
