// Checked results with the shared inventory itself: a confirmed match puts the title into the item ledger, once
// and as `verified` (docs/contracts/result-checks.md §4). No game names a title yet, so the two here are made up.
// Everything else about the queue is in result_checks.test.ts, with a stand-in for the inventory.
import assert from 'node:assert/strict';
import { addAccount, nakama, one } from './identity_kit';
import { addUser, freshPg, setFlag } from './rig';

const pg = freshPg('result_checks_items');
const { mod } = pg;
nakama(pg);

interface Row { id: string; lease: string }
const checks = mod.global.HubChecks as {
  add(nk: unknown, logger: unknown, match: unknown): boolean;
  setTitle(game: string, title: unknown): void;
};
const inventory = mod.global.HubInventory;
checks.setTitle('sproto-arcade', { itemId: 'made_up_pair', eventId: 'srv.test.pair', to: 'both', inventory });
checks.setTitle('sproto', { itemId: 'made_up_winner', eventId: 'srv.test.win', to: 'winner', inventory });
pg.run(`INSERT INTO game.item_def (item_id, display_name, item_type, status) VALUES ('made_up_pair', 'A', 'title', 'unreleased'), ('made_up_winner', 'B', 'title', 'unreleased');
  INSERT INTO game.item_rule (game_id, event_type, item_id, match, trust) VALUES
    ('sproto-arcade', 'srv.test.pair', 'made_up_pair', '{"checked":true}', 'verified'), ('sproto', 'srv.test.win', 'made_up_winner', '{"checked":true}', 'verified')`);
for (const key of ['check_arcade', 'check_duel', 'check_pays']) setFlag(pg, key, 'on');

const [ann, ben] = [addAccount(pg, 'ann'), addAccount(pg, 'ben')];
const guest = addUser(pg, 'guest');
let played = 0;
/** Plays a match and hands it to the worker. */
function play(game: string, players: string[]): Row {
  const match = { game, matchId: `m${(played += 1)}`, sim: '1', players, title: [true, true], said: {}, record: { played } };
  assert.equal(checks.add(mod.nk, mod.logger, match), true);
  return claim()[0]!;
}
const claim = () => mod.call<{ rows: Row[] }>('check.claim', {}, { worker: 'w', limit: 5 }).rows;
const confirm = ({ id, lease }: Row, winnerSeat: number | null) =>
  assert.equal(mod.call('check.done', {}, { id, lease, outcome: 'passed', winnerSeat, ticks: 1, reason: '' }).ok, true);
const later = () => { pg.run('UPDATE game.result_check SET due_at = now()'); claim(); };
const items = () => one(pg, "SELECT string_agg(u.username || ' ' || l.item_id || ' ' || l.trust || ' ' || l.delta, ', ' ORDER BY u.username, l.item_id) AS v FROM game.item_ledger l JOIN users u ON u.id = l.user_id");
const states = () => one(pg, "SELECT string_agg(state, ' ' ORDER BY created_at) AS v FROM game.result_check");

const PAIR = 'ann made_up_pair verified 1, ben made_up_pair verified 1';
confirm(play('sproto-arcade', [ann, ben]), null);
assert.equal(items(), PAIR);
confirm(play('sproto-arcade', [ben, ann]), null);
assert.equal(items(), PAIR, 'a second match gives nothing more');
confirm(play('sproto', [guest, ben]), 0);
assert.equal(items(), PAIR, 'a guest wins no item');
assert.equal(states(), 'passed passed passed');

// The database refuses the award, then the account cannot be read, and then it works.
const row = play('sproto', [ann, ben]);
const signature = '(uuid, text, text, jsonb, text, text)';
pg.run(`ALTER FUNCTION game.award_event${signature} RENAME TO award_event_away`);
confirm(row, 1);
assert.equal(states(), 'passed passed passed settling');
pg.run(`ALTER FUNCTION game.award_event_away${signature} RENAME TO award_event`);
const read = mod.nk.accountGetId;
mod.nk.accountGetId = () => { throw new Error('away'); };
mod.nk.localcache.clear(); // HubChat.isGuest keeps an answer for ten minutes
later();
assert.equal(states(), 'passed passed passed settling');
assert.equal(items(), PAIR);
mod.nk.accountGetId = read;
later();
confirm(row, 1);
assert.equal(states(), 'passed passed passed passed');
assert.equal(items(), `${PAIR}, ben made_up_winner verified 1`);
pg.audit();
console.log('pg result checks with the inventory ok');
