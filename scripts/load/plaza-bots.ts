// Plaza load bots: N guest sockets join the plaza through hub.join and walk at
// 10 Hz; prints per-bot download/upload KB/s (p50/p95/max) and shard spread.
//   npm run load:plaza -- --url http://<host>:<port> --bots 100 --seconds 60 [--server-key <key>]
// --url (or NAKAMA_URL) is required: there is no default target (see target.ts). A host that is not
// this computer also needs --test-server <host>: bots leave accounts behind, never use the live server.
// Plaza, games and coop matches together: mixed.ts (docs/operations/load-test.md).
// Budget (docs/realtime.md): p95 down ≤ 16 KB/s, hard cap 40 KB/s, up ≤ 1 KB/s.
import { NAKAMA_URL } from './require-target.ts';
import { createRealtime, type HubRealtime } from '../../packages/hub-sdk/src/index.ts';
import { botClient, countingSocket, guestDeviceId, pct, PLAZA_OP, PLAZA_POSE_MS, plazaWalk, type WireBytes } from './bots.ts';

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

const URL_BASE = NAKAMA_URL;
const SERVER_KEY = arg('server-key', process.env.NAKAMA_SERVER_KEY ?? 'defaultkey');
const BOTS = Number(arg('bots', '100'));
const SECONDS = Number(arg('seconds', '60'));
const MOVING = Number(arg('moving', '0.3'));

interface Bot { rt: HubRealtime; stats: WireBytes; shard: number; timer?: ReturnType<typeof setInterval> }

const client = botClient(URL_BASE, SERVER_KEY);
const bots: Bot[] = [];
console.log(`starting ${BOTS} bots against ${URL_BASE}`);
for (let i = 0; i < BOTS; i += 1) {
  const stats = { down: 0, up: 0 };
  const { token } = await client.authenticateDevice(guestDeviceId());
  const rt = createRealtime({ serverUrl: URL_BASE, getToken: () => token, WebSocketImpl: countingSocket(stats), reconnect: false });
  await rt.connect();
  const placed = await rt.rpc<{ matchId: string; shard: number }>('hub.join', {});
  const match = await rt.joinMatch({ matchId: placed.matchId });
  const bot: Bot = { rt, stats, shard: placed.shard };
  // Moving bots send every tick; idle bots only the 1 Hz keepalive.
  const next = plazaWalk(Math.random() < MOVING);
  bot.timer = setInterval(() => {
    const pose = next();
    if (pose) match.send(PLAZA_OP.POSE, pose);
  }, PLAZA_POSE_MS);
  bots.push(bot);
}
console.log('all bots in; measuring');
for (const b of bots) {
  b.stats.down = 0;
  b.stats.up = 0;
}
await new Promise((resolve) => setTimeout(resolve, SECONDS * 1000));
const down = bots.map((b) => b.stats.down / 1024 / SECONDS);
const up = bots.map((b) => b.stats.up / 1024 / SECONDS);
const shards = new Map<number, number>();
for (const b of bots) shards.set(b.shard, (shards.get(b.shard) ?? 0) + 1);
console.log(`down KB/s p50 ${pct(down, 50).toFixed(2)} p95 ${pct(down, 95).toFixed(2)} max ${Math.max(...down).toFixed(2)}`);
console.log(`up   KB/s p50 ${pct(up, 50).toFixed(2)} p95 ${pct(up, 95).toFixed(2)} max ${Math.max(...up).toFixed(2)}`);
console.log(`shards ${[...shards.entries()].map(([s, n]) => `${s}:${n}`).join(' ')}`);
for (const b of bots) {
  clearInterval(b.timer);
  b.rt.disconnect();
}
process.exit(0);
