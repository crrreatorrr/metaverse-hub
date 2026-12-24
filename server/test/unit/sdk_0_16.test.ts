// Every RPC a game with SDK 0.16.1 calls is still on the server. The nine games change to 0.17.0 one by one, and a
// game that has not changed yet would lose a feature without a word. Never take a name out of these lists while a
// game may still call it. What the RPCs answer is in packages/hub-sdk/contract/core-0.16.json.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { loadModule } from './harness';

/** Called by the SDK itself. */
const SDK = [
  'feedback.can', 'feedback.submit', 'leaderboard.top', 'profile.get', 'save.get', 'save.put', 'score.submit', 'session.close',
  'session.event', 'tickets.balance', 'tickets.earn', 'tickets.exchange', 'tickets.sell', 'tickets.spend',
];
/** Called by a game's own code, through `rpc()` of the SDK's realtime client. Read in each game's main on 2026-12-23. */
const GAMES = [
  'arcade.coop_create', 'arcade.coop_join', 'arcade.coop_quick',
  'coop.metrics', 'coop.queue_cancel', 'coop.resume', 'coop.room_create', 'coop.room_join', 'coop.version',
  'pb.worlds', 'session.claim',
  'racer.online_count', 'racer.room_create', 'racer.room_join', 'racer.version',
  'sproto.online_count', 'sproto.room_create', 'sproto.room_join', 'sproto.standalone_session',
];

// The first list is what the 0.16.1 script has.
const script = gunzipSync(readFileSync(new URL('../../../packages/hub-sdk/test/fixtures/hub-sdk-0.16.1.iife.js.gz', import.meta.url))).toString('utf8');
const named = [
  ...[...script.matchAll(/\brpc\("([a-z]+\.[a-z_]+)"/g)].map((m) => m[1]!),
  ...[...script.matchAll(/"((?:session|tickets)\.[a-z_]+)"/g)].map((m) => m[1]!),
];
assert.deepEqual([...new Set(named)].sort(), SDK);

const { rpcs } = loadModule().registered;
assert.deepEqual([...SDK, ...GAMES].filter((id) => !rpcs.has(id)), [], 'an RPC of the 0.16.1 games is gone');

console.log(`the server has all ${SDK.length + GAMES.length} RPCs of the 0.16.1 games`);
