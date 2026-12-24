// packages/hub-sdk/contract/ghosts.json on the real server. The mock runs the same file.
import { freshPg, setFlag } from './rig';
import { runSamples } from './samples';
import { friendCalls, makeFriends, person, socialOn } from './social_kit';

interface Other { name?: string; friend?: boolean; blocksYou?: boolean; blockedByYou?: boolean }
interface Ghost { course: string | number; time: number; format?: number; text?: string; board?: number | null }
interface Given { others?: Record<string, Other>; ghosts?: Record<string, Record<string, Ghost>> }

const pg = freshPg('ghosts_samples');
socialOn(pg);
pg.run("INSERT INTO game.server_flags (key, state) VALUES ('ghost_races', 'on')");
setFlag(pg, 'ghost_races', 'on');
const nk = friendCalls(pg);

const ran = runSamples(pg, 'ghosts', (me, raw) => {
  const given = raw as Given;
  // Every case starts with empty boards. Names are unique, and many cases have an Ann.
  pg.run("DELETE FROM game.ranked_score WHERE board_id IN ('nobu_trial_time', 'hpos10i_act_time')");
  pg.run("UPDATE users SET username = 'gone_' || id::text WHERE id <> $1::uuid AND username NOT LIKE 'gone_%'", [me]);
  const ids: Record<string, string> = { 'player-1': me };
  for (const [short, other] of Object.entries(given.others ?? {})) {
    const id = person(pg, other.name ?? short);
    ids[short] = id;
    if (other.friend) makeFriends(pg, me, id);
    if (other.blocksYou) nk.friendsBlock(id, 'x', [me]);
    if (other.blockedByYou) nk.friendsBlock(me, 'x', [id]);
  }
  for (const [short, tracks] of Object.entries(given.ghosts ?? {})) {
    for (const [track, { course, time, format = 1, text = 'ghost', board }] of Object.entries(tracks)) {
      const act = track === 'z1a1';
      const key = act ? 'z1a1.open' : track;
      const stored = (value: Record<string, unknown>) => ({ value, version: 'v', permissionRead: 0, permissionWrite: 0 });
      pg.mod.nk.storage.set(`ghost_info/${key}/${ids[short]}`, stored({ time, course, format }));
      pg.mod.nk.storage.set(`ghost/${key}/${ids[short]}`, stored({ text }));
      if (board === null) continue;
      pg.run('INSERT INTO game.ranked_score (board_id, variant, user_id, value) VALUES ($1, $2, $3::uuid, $4)',
        [act ? 'hpos10i_act_time' : 'nobu_trial_time', act ? 'open' : track, ids[short], board ?? (act ? Math.round(time / 60) : time)]);
    }
  }
  return ids;
});
console.log(`ghosts.json on the server ok (${ran})`);
