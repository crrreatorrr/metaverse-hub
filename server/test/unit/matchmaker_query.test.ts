// SRV-020: the MatchmakerAdd hook checks stringProperties.game, but the ticket's query decides
// which other tickets it pulls in. An unscoped query ('*', or one that never names the game)
// could match another game's tickets, so the hook pins the query to the ticket's own game.
import assert from 'node:assert/strict';
import { loadModule } from './harness';

const USER_A = '11111111-1111-4111-8111-111111111111';
const HUB = { userId: USER_A, sessionId: 's-a', vars: { scope: 'hub' } };

const mod = loadModule();

function added(query: unknown, game = 'sproto-fighter'): string {
  const add: Record<string, unknown> = { minCount: 2, maxCount: 2, stringProperties: { game, wager: '0', sim: 'abc' } };
  if (query !== undefined) add.query = query;
  const out = mod.rtBefore('MatchmakerAdd', HUB, { matchmakerAdd: add });
  return String((out.matchmakerAdd as { query?: unknown }).query);
}

// A match-everything or missing query is replaced by the game's own term.
assert.equal(added('*'), '+properties.game:sproto-fighter');
assert.equal(added(' * '), '+properties.game:sproto-fighter');
assert.equal(added(''), '+properties.game:sproto-fighter');
assert.equal(added(undefined), '+properties.game:sproto-fighter');
assert.equal(added(42), '+properties.game:sproto-fighter');

// A query that already requires the game is left exactly as the client sent it.
assert.equal(added('+properties.game:sproto-fighter'), '+properties.game:sproto-fighter');
assert.equal(added('+properties.game:sproto-fighter +properties.wager:0'), '+properties.game:sproto-fighter +properties.wager:0');
assert.equal(added('+properties.wager:0 +properties.game:sproto-fighter'), '+properties.wager:0 +properties.game:sproto-fighter');

// Anything else gets the required term in front, so it can only match this game's tickets.
assert.equal(added('+properties.wager:0'), '+properties.game:sproto-fighter +properties.wager:0');
assert.equal(added('properties.game:sproto-fighter'), '+properties.game:sproto-fighter properties.game:sproto-fighter', 'an optional term does not scope');
assert.equal(added('+properties.game:sproto'), '+properties.game:sproto-fighter +properties.game:sproto');
assert.equal(added('+properties.game:sproto-fighter-x'), '+properties.game:sproto-fighter +properties.game:sproto-fighter-x');
assert.equal(added('"+properties.game:sproto-fighter"'), '+properties.game:sproto-fighter "+properties.game:sproto-fighter"');

// A text between quotes or slashes, or with an escaped space, is one value, whatever it looks like: the term counts
// when it comes first, or when nothing else in the query can hold it. To Nakama only a plain space ends a term: a tab and
// a line end belong to the value (live in server/test/rt/realtime.test.ts).
for (const query of [
  '+properties.wager:0 "a +properties.game:sproto-fighter b"',
  '+properties.wager:0 properties.x:"a +properties.game:sproto-fighter b"',
  '+properties.wager:/0| +properties.game:sproto-fighter |1/',
  '+properties.wager:0 properties.x:a\\ +properties.game:sproto-fighter',
  '+properties.wager:0\u00a0 +properties.game:sproto-fighter',
  '+properties.wager:0\u2003+properties.game:sproto-fighter',
  '+properties.wager:0\v+properties.game:sproto-fighter',
  '+properties.game:sproto-fighter\u00a0+properties.wager:0',
  '+properties.game:sproto-fighter\t+properties.wager:0',
  '+properties.wager:0 x\t+properties.game:sproto-fighter',
  '+properties.wager:0 x\n+properties.game:sproto-fighter',
  '+properties.wager:0 x\r+properties.game:sproto-fighter',
  '+properties.wager:0\r\n+properties.game:sproto-fighter',
  '+properties.wager:0\t1 +properties.game:sproto-fighter',
]) assert.equal(added(query), `+properties.game:sproto-fighter ${query}`, query);
for (const query of [
  '+properties.game:sproto-fighter +properties.rematch:"a tag" properties.x:/a|b/ properties.y:c\\ d',
  '+properties.game:sproto-fighter   +properties.wager:0',
  '+properties.wager:0  +properties.game:sproto-fighter',
  '+properties.wager:0 +properties.rating:>=900 -properties.region:eu_1 +properties.game:sproto-fighter',
]) assert.equal(added(query), query, query);

// The scope checks still run first.
assert.throws(() => added('*', 'sproto'), /wrong_scope/);
assert.throws(() => added('*', ''), /bad_game/);

console.log('matchmaker query scope ok');
