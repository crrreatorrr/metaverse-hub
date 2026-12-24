// The SDK's mock hub has its own list of the games' rooms for a party (packages/hub-sdk/src/mock/social.ts). Each row must
// say what the server's adapter for that game says (docs/contracts/social-travel.md §7): a game tests its arrival on the
// mock, and what the mock lets through has to work on the server. The mock also has rows for games whose adapter is not
// built yet. They are compared from the day it is.
import assert from 'node:assert/strict';
import { GAME_IDS, type GameId } from '../../../packages/hub-sdk/src/index';
import { ROOMS } from '../../../packages/hub-sdk/src/mock/social';
import { loadModule, plain } from './harness';

const ANN = '11111111-1111-4111-8111-111111111111';
const BEN = '22222222-2222-4222-8222-222222222222';
const SID = '33333333-3333-4333-8333-333333333333';

interface Adapter {
  room: string;
  min: number;
  seats: number;
  versions(): Record<string, string>;
  check(ctx: unknown, logger: unknown, nk: unknown, options: Record<string, string | number>): string;
  open(ctx: unknown, logger: unknown, nk: unknown, request: object): string;
}

const mod = loadModule();
mod.nk.onSql('FROM game.server_flags', () => [{ result: JSON.stringify({ state: 'on' }) }]);
const adapterOf = (game: GameId): Adapter | null => (mod.global.PartyTravel as { adapterOf(game: string): Adapter | null }).adapterOf(game);

/** The options a plaza could send, one at a time. */
const OPTIONS: Record<string, string | number>[] = [{ courseId: 'reef' }, { level: 3 }, { level: 99 }, { other: 1 }];

const compared: GameId[] = [];
for (const game of GAME_IDS) {
  const adapter = adapterOf(game);
  if (!adapter) continue;
  compared.push(game);
  const row = ROOMS[game];
  assert.ok(row, `${game} has a room on the server, and none on the mock hub`);

  const made: string[] = [];
  const nk = { ...mod.nk, matchCreate: (name: string) => (made.push(name), 'match-1') };
  const ctx = mod.ctx({ userId: ANN, vars: { scope: 'game', game, sid: SID, ranked: '0' } });
  adapter.open(ctx, mod.logger, nk, { travelId: SID, leaderId: ANN, roster: [ANN, BEN], names: { [ANN]: 'ann', [BEN]: 'ben' }, options: {} });

  assert.deepEqual(
    { kind: row.kind, match: row.match, min: row.min, seats: row.seats, versions: [...(row.versions ?? [])].sort() },
    { kind: adapter.room, match: made[0], min: adapter.min, seats: adapter.seats, versions: Object.keys(plain(adapter.versions())).sort() },
    `the mock hub's row for ${game}`,
  );
  for (const options of OPTIONS) {
    const [[name, value]] = Object.entries(options) as [[string, string | number]];
    const taken: boolean = adapter.check(ctx, mod.logger, mod.nk, options) !== 'bad_options';
    assert.equal(row.options?.[name]?.(value) === true, taken, `${game}: ${JSON.stringify(options)}`);
  }
}
assert.ok(compared.includes('sproto-coop-battle') && compared.includes('sproto-fighter'), `compared: ${compared.join(', ')}`);
console.log(`mock hub rooms ok (${compared.join(', ')})`);
