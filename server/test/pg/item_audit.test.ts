// The item checks of server/test/dup/audit.sql must see what is wrong, and only that. This suite and the
// duplication suite call the audit at their end, so a check that sees nothing would hide a doubled item.
import assert from 'node:assert/strict';
import { addUser, count, freshPg, uuid, type Pg } from './rig';
import { before0092 } from './items_seed';

/** Every row the audit reports, as "kind user". */
function reported(pg: Pg): string[] {
  try {
    pg.audit();
    return [];
  } catch (error) {
    const rows = [...String((error as { stderr?: unknown }).stderr ?? error).matchAll(/^(?:.*row\(s\): )?([a-z_]+)\|([0-9a-f-]{36})\|/gm)];
    assert.ok(rows.length > 0, `the audit failed in another way: ${String(error).slice(0, 400)}`);
    return rows.map((row) => `${row[1]} ${row[2]}`).sort();
  }
}

/** One ledger row, as `op delta event_type`. The first grant is what the owned row points at. */
type Entry = readonly [op: 'grant_item' | 'admin_revoke', delta: number, eventType: string | null];

function seed(pg: Pg, name: string, item: string, qty: number, entries: readonly Entry[], amounts = true): string {
  const user = addUser(pg, name);
  const insert = (table: string, row: Record<string, string | number | null>): void => {
    pg.run(`INSERT INTO game.${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
  };
  let first: string | null = null;
  for (const [op, delta, event_type] of entries) {
    const ref_id = uuid(6);
    if (op === 'grant_item') first ??= ref_id;
    insert('item_ledger', { event_id: ref_id, user_id: user, op, item_id: item, source: 'event', ref_id, ...(amounts ? { delta, event_type } : {}) });
  }
  if (qty) insert('item_owned', { user_id: user, item_id: item, source: 'event', ref_id: first ?? uuid(6), ...(amounts ? { qty } : {}) });
  return user;
}

const GOAL = 'hpos10i.emeralds_complete';
const ITEM = 'hpos_speed_trail';

{
  const pg = freshPg('item_audit');
  pg.run(`INSERT INTO game.item_def (item_id, display_name, item_type, max_qty) VALUES ('test_stack', 'Stack', 'effect', 3)`);
  const cases: [name: string, item: string, qty: number, entries: Entry[], finds: string | null][] = [
    ['one', ITEM, 1, [['grant_item', 1, GOAL]], null],
    ['three_of_three', 'test_stack', 3, [['grant_item', 2, GOAL], ['grant_item', 1, GOAL]], null],
    ['taken', ITEM, 0, [['grant_item', 1, GOAL], ['admin_revoke', -1, null]], null],
    ['returned_by_operator', ITEM, 1, [['grant_item', 1, GOAL], ['admin_revoke', -1, null], ['grant_item', 1, null]], null],
    // The ledger agrees with the amount, and still nobody may have two.
    ['two_grants', ITEM, 2, [['grant_item', 1, GOAL], ['grant_item', 1, GOAL]], 'item_over_max'],
    ['four_of_three', 'test_stack', 4, [['grant_item', 4, GOAL]], 'item_over_max'],
    ['unknown_id', 'an_id_nobody_knows', 1, [['grant_item', 1, GOAL]], null],
    ['two_of_an_unknown_id', 'an_id_nobody_knows', 2, [['grant_item', 1, GOAL], ['grant_item', 1, GOAL]], 'item_over_max'],
    // The amounts add up, and still a rule may not undo what an operator did.
    ['regranted', ITEM, 1, [['grant_item', 1, GOAL], ['admin_revoke', -1, null], ['grant_item', 1, GOAL]], 'item_regranted'],
    ['blocked_then_granted', ITEM, 1, [['admin_revoke', 0, null], ['grant_item', 1, GOAL]], 'item_regranted'],
    ['more_than_granted', 'test_stack', 2, [['grant_item', 1, GOAL]], 'duplicate_item_grant'],
    ['no_ledger_row', ITEM, 1, [], 'duplicate_item_grant'],
    ['lost', ITEM, 0, [['grant_item', 1, GOAL]], 'item_lost'],
    ['stored_pet_of_a_relic', 'pet_nobu', 1, [['grant_item', 1, GOAL]], 'derived_item_owned'],
    ['stored_relic', 'cones_tip', 1, [['grant_item', 1, GOAL]], 'derived_item_owned'],
  ];
  const expected: string[] = [];
  for (const [name, item, qty, entries, finds] of cases) {
    const user = seed(pg, name, item, qty, entries);
    if (finds) expected.push(`${finds} ${user}`);
    if (name === 'no_ledger_row') expected.push(`item_owned_without_ledger ${user}`);
    assert.deepEqual(reported(pg), [...expected].sort(), name);
  }
  // Deleting an account removes its items and keeps the ledger, which still shows a second grant.
  for (const [name, entries, finds] of [
    ['deleted', [['grant_item', 1, GOAL]], null],
    ['deleted_with_two', [['grant_item', 1, GOAL], ['grant_item', 1, GOAL]], 'item_over_max'],
  ] as [string, Entry[], string | null][]) {
    const user = seed(pg, name, ITEM, 0, entries);
    pg.run('DELETE FROM users WHERE id = $1::uuid', [user]);
    if (finds) expected.push(`${finds} ${user}`);
    assert.deepEqual(reported(pg), [...expected].sort(), name);
  }
}

// A database from before 0092 has no catalog and no amounts. What the audit saw there it still sees.
{
  const pg = freshPg('item_audit_before', undefined, before0092);
  assert.equal(count(pg, "SELECT 1 FROM pg_class WHERE oid = to_regclass('game.item_def')"), 0);
  const expected: string[] = [];
  for (const [name, item, qty, grants, finds] of [
    ['one', ITEM, 1, 1, []],
    ['granted_twice', ITEM, 1, 2, ['duplicate_item_grant']],
    ['no_ledger_row', ITEM, 1, 0, ['item_owned_without_ledger']],
    ['stored_pet_of_a_relic', 'pet_nobu', 1, 1, ['derived_item_owned']],
  ] as const) {
    const user = seed(pg, name, item, qty, Array.from({ length: grants }, () => ['grant_item', 1, GOAL] as const), false);
    expected.push(...finds.map((kind) => `${kind} ${user}`));
    assert.deepEqual(reported(pg), [...expected].sort(), name);
  }
}
console.log('item audit ok');
