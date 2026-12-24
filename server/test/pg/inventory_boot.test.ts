// The boot step that writes the bundle's catalog to the database (docs/contracts/items-rewards.md section 2.4).
import assert from 'node:assert/strict';
import { freshPg } from './rig';
import type { Transform } from './rig';

const pg = freshPg('inventory_boot');
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
/** Every row with the transaction that wrote it: a row that is written again, even with the same text, differs. */
const written = () => plain(pg.run(`SELECT md5(string_agg(x, '|' ORDER BY x)) AS h FROM (
  SELECT 'd' || xmin || d::text AS x FROM game.item_def d UNION ALL SELECT 'f' || xmin || f::text FROM game.item_from_relic f UNION ALL SELECT 'r' || xmin || r::text FROM game.item_rule r) q`));
const catalog = pg.mod.global.ItemCatalog as { ITEMS: { id: string }[]; PAIRS: unknown[]; RULES: unknown[] };
const counts = () => plain(pg.run('SELECT (SELECT count(*) FROM game.item_def) AS d, (SELECT count(*) FROM game.item_from_relic) AS f, (SELECT count(*) FROM game.item_rule) AS r')[0]!);
const full = { d: String(catalog.ITEMS.length), f: String(catalog.PAIRS.length), r: String(catalog.RULES.length) };
assert.deepEqual(counts(), full);

// A second start writes nothing at all.
{
  const before = written();
  const again = pg.reload();
  assert.deepEqual(written(), before);
  assert.equal(again.logger.lines.some((line) => line.message.includes('item catalog')), false, 'and says nothing');
}

// What an operator set stays: a rule that is switched off, and one that is held. Everything else follows the bundle.
{
  pg.run("UPDATE game.item_rule SET enabled = false WHERE item_id IN ('arc_the_remote', 'pb_gavel')");
  pg.run("UPDATE game.item_rule SET grant_hold = true WHERE item_id IN ('pet_scrapjaw', 'pb_gavel')");
  pg.run("UPDATE game.item_rule SET trust = 'reported', match = '{\"x\":1}' WHERE item_id = 'pb_gavel'");
  pg.run("UPDATE game.item_def SET display_name = 'Old name' WHERE item_id = 'pb_gavel'");
  pg.run("INSERT INTO game.item_def (item_id, display_name, item_type) VALUES ('from_later', 'Later', 'trophy')");
  const boot = pg.reload();
  assert.ok(boot.logger.lines.some((line) => /item catalog \w+: wrote 1 items, 0 pairs, 1 rules/.test(line.message)), JSON.stringify(boot.logger.lines.filter((line) => /item/.test(line.message))));
  assert.deepEqual(plain(pg.run("SELECT item_id, enabled, grant_hold, trust, match::text AS m FROM game.item_rule WHERE item_id IN ('arc_the_remote', 'pet_scrapjaw', 'pb_gavel') ORDER BY 1")), [
    { item_id: 'arc_the_remote', enabled: 'f', grant_hold: 'f', trust: 'reported', m: '{"complete": true}' },
    { item_id: 'pb_gavel', enabled: 'f', grant_hold: 't', trust: 'verified', m: '{"questId": "quest_way_out"}' }, // corrected, and still off
    { item_id: 'pet_scrapjaw', enabled: 't', grant_hold: 't', trust: 'reported', m: '{"boss": "scrapjaw", "godMode": false}' },
  ]);
  assert.notEqual(pg.run("SELECT display_name AS n FROM game.item_def WHERE item_id = 'pb_gavel'")[0]!.n, 'Old name');
  assert.equal(pg.run("SELECT count(*) AS n FROM game.item_def WHERE item_id = 'from_later'")[0]!.n, '1', 'no row is deleted');
}

// A rule that is no longer in the bundle goes on granting, so each start says so until an operator switches it off.
{
  const warned = (): string[] => pg.reload().logger.lines.filter((line) => line.level === 'warn' && line.message.includes('not in items.json')).map((line) => line.message);
  assert.deepEqual(warned(), []);
  pg.run(`INSERT INTO game.item_rule (game_id, event_type, item_id, match) VALUES ('nobu', 'nobu.old_goal', 'pet_kennel_pup', '{"all":true}')`);
  assert.deepEqual(warned(), ['rules that are not in items.json still grant items: nobu nobu.old_goal pet_kennel_pup']);
  pg.run("UPDATE game.item_rule SET enabled = false WHERE event_type = 'nobu.old_goal'");
  assert.deepEqual(warned(), []);
}

// A bundle with a broken row: the server does not start, and none of that bundle is written.
{
  const before = written();
  const broken: Transform = (source) => {
    const from = '"id":"pb_gavel","name":';
    assert.ok(source.includes(from) || source.includes('"id": "pb_gavel"'), 'the bundle has the Gavel');
    return source.replace(/("id": ?"pb_gavel", ?"name": ?")[^"]*"/, '$1"').replace(/("id": ?"arc_the_remote", ?"name": ?")[^"]*"/, '$1Changed"');
  };
  assert.throws(() => pg.reload(broken), /item_def_display_name_check|display_name/);
  assert.deepEqual(written(), before, 'all or nothing');
}

// Two servers start at once on an empty catalog: both finish, with one row each.
{
  const { ItemCatalog } = pg.mod.global as { ItemCatalog: { ITEMS: { id: string }[]; STARTERS: string[]; PAIRS: unknown[]; RULES: unknown[] } };
  const items = plain(ItemCatalog.ITEMS).map((item) => ({ ...item, starter: plain(ItemCatalog.STARTERS).includes(item.id) }));
  pg.run('TRUNCATE game.item_from_relic, game.item_def; DELETE FROM game.item_rule');
  const sync = () => pg.runAsync('SELECT game.sync_items($1::jsonb, $2::jsonb, $3::jsonb)::text AS r', [JSON.stringify(items), JSON.stringify(ItemCatalog.PAIRS), JSON.stringify(ItemCatalog.RULES)]);
  const said = (await Promise.all([sync(), sync(), sync()])).map((rows) => JSON.parse(rows[0]!.r!) as { items: number; pairs: number; rules: number });
  assert.deepEqual(counts(), full);
  assert.deepEqual(said.map((one) => one.items).sort((a, b) => a - b), [0, 0, Number(full.d)], 'one of them wrote it');
}
pg.audit();
console.log('inventory boot ok');
