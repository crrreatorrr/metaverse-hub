// SRV-019: game.relic_for_event picked a relic rule with `LIMIT 1` and no ORDER BY. Every event
// has one rule per boss today, so the pick is unambiguous, but a second matching rule (a catch-all
// beside a boss rule, or two rules on different payload keys) would grant an arbitrary relic.
// 0087_relic_rule_order keeps 0002's body and orders the pick: the rule with the most match keys
// first, then rule_key, then relic_id.
import assert from 'node:assert/strict';
import { loadModule, plain } from './harness';

const mod = loadModule();
const all = plain((mod.global.HubSchema as { all(): { id: string; statements: string[] }[] }).all());
const ids = all.map((m) => m.id);
const relicFunction = (id: string) => {
  const found = all.find((m) => m.id === id);
  assert.ok(found, `${id} is registered`);
  const statement = found.statements.find((s) => /FUNCTION game\.relic_for_event\(/.test(s));
  assert.ok(statement, `${id} defines game.relic_for_event`);
  return statement;
};

const ordered = relicFunction('0087_relic_rule_order');
assert.ok(ids.indexOf('0087_relic_rule_order') > ids.indexOf('0086_coop_roster_fingerprint'));

// The pick is ordered, most specific rule first, and still takes one row.
assert.match(ordered, /ORDER BY CASE jsonb_typeof\(match\) WHEN 'object' THEN \(SELECT count\(\*\) FROM jsonb_object_keys\(match\)\) ELSE 0 END DESC,\s+rule_key,\s+relic_id\s+LIMIT 1;/);

// Everything else is 0002's body: same signature, same ready / game_beaten guards, same subset match.
const original = relicFunction('0002_baseline');
const normalize = (sql: string) => sql
  .replace('CREATE OR REPLACE FUNCTION', 'CREATE FUNCTION')
  .replace(/\s*-- Most match keys first[^\n]*\n/, '\n')
  .replace(/\s*ORDER BY [^;]*LIMIT 1;/, '\n       LIMIT 1;')
  .replace(/\s+/g, ' ')
  .trim();
assert.equal(normalize(ordered), normalize(original));
assert.match(ordered, /^CREATE OR REPLACE FUNCTION game\.relic_for_event\(p_game text, p_event text, p_data jsonb\)/);

console.log('relic rule order ok');
