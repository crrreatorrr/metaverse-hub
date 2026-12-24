// The mixed load test's reward comparison (scripts/load/rewards.ts): what a bot earned against its wallet.
import assert from 'node:assert/strict';
import { compare, rehearse, RewardBook, type Finding, type Ledger, type Outcome } from '../../../scripts/load/rewards';

type Step = [game: string, key: string, amount: number, outcome?: Outcome, detail?: string] | Record<string, number> | string;

/** An array is a reward, an object a wallet reading, a text a message the bot may have missed. */
function bot(name: string, steps: Step[]): Ledger {
  const ledger = new RewardBook().open(name, `user-of-${name}`);
  for (const step of steps) {
    if (Array.isArray(step)) ledger.entries.push({ type: 'reward', reward: { game: step[0], key: step[1], amount: step[2], outcome: step[3] ?? 'paid', detail: step[4] } });
    else if (typeof step === 'string') ledger.entries.push({ type: 'gap', game: 'coop', why: step });
    else ledger.entries.push({ type: 'wallet', tickets: step });
  }
  return ledger;
}
const short = (found: Finding[]): unknown[] => found.map((f) => [f.kind, f.bot, f.game, f.difference, f.keys, f.sure]);

// Right: nothing to say. A wallet that was not empty at the start is no reward, and a second look changes nothing.
const right = bot('solo-1', [{ nobu: 0, hpos10i: 7 }, ['nobu', 'a', 5], { nobu: 5, hpos10i: 7 }, ['hpos10i', 'b', 9], { nobu: 5, hpos10i: 16 }, { nobu: 5, hpos10i: 16 }]);
assert.deepEqual(compare([right]), []);
assert.deepEqual(compare([]), []);

// Missing and double, named by bot, game and key, next to bots whose wallets are right.
assert.deepEqual(
  short(compare([
    right,
    bot('solo-2', [{ nobu: 0 }, ['nobu', 'a', 5], { nobu: 5 }, ['nobu', 'b', 8], { nobu: 5 }, ['nobu', 'c', 3], { nobu: 8 }]),
    bot('solo-3', [{ nobu: 0 }, ['nobu', 'a', 5], { nobu: 10 }, ['nobu', 'b', 8], { nobu: 18 }]),
  ])),
  [['missing', 'solo-2', 'nobu', -8, ['b'], true], ['double', 'solo-3', 'nobu', 5, ['a'], true]],
);
// Both at once in one game do not cancel out: each has its own reading.
assert.deepEqual(short(compare([bot('solo-4', [{ nobu: 0 }, ['nobu', 'a', 5], { nobu: 0 }, ['nobu', 'b', 5], { nobu: 10 }])])), [
  ['missing', 'solo-4', 'nobu', -5, ['a'], true],
  ['double', 'solo-4', 'nobu', 5, ['b'], true],
]);

// Several rewards since the last reading: the amounts tell which, when only one answer is possible.
assert.deepEqual(short(compare([bot('s', [{ nobu: 0 }, ['nobu', 'a', 5], ['nobu', 'b', 8], ['nobu', 'c', 1], { nobu: 6 }])])), [['missing', 's', 'nobu', -8, ['b'], true]]);
assert.deepEqual(short(compare([bot('s', [{ nobu: 0 }, ['nobu', 'a', 5], ['nobu', 'b', 8], { nobu: 0 }])])), [
  ['missing', 's', 'nobu', -5, ['a'], true],
  ['missing', 's', 'nobu', -8, ['b'], true],
]);
// Coop bosses all pay 20, so it names the candidates and does not guess.
assert.deepEqual(short(compare([bot('c', [{ coop: 0 }, ['coop', 'bront', 20], ['coop', 'vela', 20], { coop: 20 }])])), [['missing', 'c', 'coop', -20, ['bront', 'vela'], false]]);
assert.deepEqual(short(compare([bot('c', [{ coop: 0 }, ['coop', 'bront', 20], ['coop', 'vela', 20], { coop: 60 }])])), [['double', 'c', 'coop', 20, ['bront', 'vela'], false]]);
// Paid three times: too much, though not by one reward.
assert.deepEqual(short(compare([bot('s', [{ nobu: 0 }, ['nobu', 'a', 5], { nobu: 15 }])])), [['double', 's', 'nobu', 10, ['a'], false]]);

// A bot that earns nothing must get nothing. A game missing from the first reading starts at 0.
assert.deepEqual(short(compare([bot('pb-1', [{ pb: 0 }, { pb: 3 }])])), [['unexpected', 'pb-1', 'pb', 3, [], false]]);
assert.deepEqual(short(compare([bot('pb-2', [{}, { pb: 3 }])])), [['unexpected', 'pb-2', 'pb', 3, [], false]]);
assert.deepEqual(short(compare([bot('pb-3', [{ pb: 3 }, { pb: 0 }])])), [['missing', 'pb-3', 'pb', -3, [], false]]);

// A refused reward is missing for the player, and the refusal is part of the line.
const refused = compare([bot('s', [{ nobu: 0 }, ['nobu', 'a', 5, 'refused', 'session_closed'], { nobu: 0 }])]);
assert.deepEqual(short(refused), [['missing', 's', 'nobu', -5, ['a'], true]]);
assert.match(refused[0]!.text, /session_closed/);
// No answer: fine when the Tickets are there, unclear when they are not.
assert.deepEqual(compare([bot('s', [{ nobu: 0 }, ['nobu', 'a', 5, 'unanswered', 'timeout'], { nobu: 5 }])]), []);
assert.deepEqual(short(compare([bot('s', [{ nobu: 0 }, ['nobu', 'a', 5, 'unanswered', 'timeout'], { nobu: 0 }])])), [['unclear', 's', 'nobu', -5, ['a'], true]]);
// Of two rewards with the same amount, the unanswered one is the one that is not there.
assert.deepEqual(short(compare([bot('s', [{ nobu: 0 }, ['nobu', 'a', 5], ['nobu', 'b', 5, 'unanswered'], { nobu: 5 }])])), [['unclear', 's', 'nobu', -5, ['b'], true]]);

// More Tickets after a lost connection: a coop receipt may have gone missing with it.
assert.deepEqual(short(compare([bot('c', [{ coop: 0 }, 'its connection dropped', { coop: 20 }, { coop: 20 }])])), [['unclear', 'c', 'coop', 20, [], false]]);
assert.deepEqual(compare([bot('c', [{ coop: 0 }, 'its connection dropped', { coop: 0 }])]), []);

// Never silent about what was not checked.
assert.deepEqual(short(compare([bot('s', [{ nobu: 0 }, ['nobu', 'a', 5]])])), [['unclear', 's', 'nobu', 0, ['a'], true]]);
assert.deepEqual(short(compare([bot('s', [['nobu', 'a', 5]])])), [['unclear', 's', 'all games', 0, [], false]]);

// The rehearsal at the end of every run: a made-up missing and a made-up double reward are both named,
// and the real results are left as they were.
const before = JSON.stringify(right);
const tried = rehearse([bot('pb-1', [{ pb: 0 }, { pb: 0 }]), right])!;
assert.equal(tried.key, 'a');
assert.deepEqual(short([tried.missing!, tried.double!]), [
  ['missing', 'solo-1', 'nobu', -5, ['a'], true],
  ['double', 'solo-1', 'nobu', 5, ['a'], true],
]);
assert.equal(JSON.stringify(right), before);
assert.equal(rehearse([bot('pb-1', [{ pb: 0 }, { pb: 0 }])]), null, 'nothing was earned, so nothing can be tried');
console.log('load rewards ok');
