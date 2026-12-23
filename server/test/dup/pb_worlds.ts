/**
 * The People's Bitcoin world on a real Nakama: the vendored sim in Nakama's own JavaScript engine,
 * real sockets, and the character in the real storage table.
 */
import assert from 'node:assert/strict';
import { createRealtime, type HubRealtime, type MatchData, type MatchHandle } from '../../../packages/hub-sdk/src/index.ts';
import { addFuture, assertFutureKept, FUTURE, KEPT_NOTICE, type PbSave } from '../games/pb_future.ts';
import { BASE, login, psql, psqlAsync, sleep, sqlId, type GameLogin } from './harness.ts';
import { PB } from './pb_server.ts';

const OP = { HELLO: 1, SNAPSHOT: 102, DELTA: 103, CHAT_OUT: 104 };
const PROTOCOL = 1;
/** The world saves a player who left after 17 ticks of 600 ms. */
const LEAVE_MS = 20_000;

type Test = (category: string, name: string, fn: () => Promise<void>) => Promise<void>;

async function until<T>(what: string, ms: number, look: () => T | undefined | false | Promise<T | undefined | false>): Promise<T> {
  for (const end = Date.now() + ms; ; await sleep(250)) {
    const found = await look();
    if (found) return found;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
  }
}

interface Visit { inbox: MatchData[]; match: MatchHandle }
/** Joins world 1 and answers its WELCOME, as the game does; resolves once the snapshot is here. */
async function enter(rt: HubRealtime): Promise<Visit> {
  const { worlds } = await rt.rpc<{ worlds: { world: number; matchId: string; sim: string }[] }>('pb.worlds', {});
  const world = worlds.find((w) => w.world === 1)!;
  const match = await rt.joinMatch({ matchId: world.matchId });
  const inbox: MatchData[] = [];
  match.onMessage((message) => inbox.push(message));
  match.send(OP.HELLO, { proto: PROTOCOL, sim: world.sim });
  await until('the snapshot', 10_000, () => inbox.some((m) => m.opCode === OP.SNAPSHOT));
  return { inbox, match };
}

async function stored(userId: string): Promise<{ version: string; save: PbSave } | undefined> {
  const text = await psqlAsync(`SELECT json_build_object('version', version, 'save', value->'save') FROM storage WHERE collection = 'pb_character' AND key = 'main' AND user_id = '${sqlId(userId)}'`);
  return text ? (JSON.parse(text) as { version: string; save: PbSave }) : undefined;
}

export async function runPbWorlds(test: Test): Promise<void> {
  await test('pb-world', 'a world keeps items, quests and skills its sim does not know, and shows them to nobody', async () => {
    const players: GameLogin[] = [await login(PB), await login(PB)];
    const [alice, bob] = players.map((p) => createRealtime({ serverUrl: BASE, getToken: () => p.gameToken, reconnect: false })) as [HubRealtime, HubRealtime];
    const userId = players[0]!.hub.userId;
    try {
      await Promise.all([alice.connect(), bob.connect()]);
      const first = await enter(alice);
      await first.match.leave();
      const before = await until('the first save', LEAVE_MS, () => stored(userId));

      // As a newer build of the game would have left it.
      const save = JSON.stringify(addFuture(before.save)).replaceAll("'", "''");
      psql(`UPDATE storage SET value = jsonb_set(value, '{save}', '${save}'::jsonb) WHERE collection = 'pb_character' AND key = 'main' AND user_id = '${sqlId(userId)}'`);

      const beside = await enter(bob);
      const again = await enter(alice);
      await until('Bob to see Alice', 10_000, () => beside.inbox.some((m) => (m.opCode === OP.DELTA || m.opCode === OP.SNAPSHOT) && m.text().includes(userId)));
      await again.match.leave();
      const after = await until('the save after the leave', LEAVE_MS, async () => {
        const row = await stored(userId);
        return row && row.version !== before.version && row;
      });
      assertFutureKept(after.save, 'after a join and a leave');
      for (const message of [...again.inbox, ...beside.inbox]) {
        assert.ok(!message.text().includes(FUTURE), `op ${message.opCode} carries an unknown id`);
      }
      const told = (visit: Visit) => visit.inbox.filter((m) => m.opCode === OP.CHAT_OUT && KEPT_NOTICE.test(m.text())).length;
      assert.deepEqual([told(again), told(beside)], [1, 0], 'Alice is told once, Bob is not');
    } finally {
      alice.disconnect();
      bob.disconnect();
    }
  });
}
