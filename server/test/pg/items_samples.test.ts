// packages/hub-sdk/contract/items.json on the real server. The mock runs the same file.
import assert from 'node:assert/strict';
import { freshPg } from './rig';
import { runSamples } from './samples';
import { give, sayMatureOk } from './items_seed';

const pg = freshPg('items_samples');
const ran = runSamples(pg, 'items', (userId, given) => {
  assert.deepEqual(Object.keys(given).filter((key) => key !== 'player'), [], 'only the player is seeded here');
  const player = (given.player ?? {}) as { items?: string[]; matureOk?: boolean };
  assert.deepEqual(Object.keys(player).filter((key) => !['items', 'matureOk'].includes(key)), []);
  give(pg, userId, player.items ?? []);
  if (player.matureOk) sayMatureOk(pg, userId);
});
pg.audit();
console.log(`items.json on the server ok (${ran})`);
