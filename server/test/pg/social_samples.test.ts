// packages/hub-sdk/contract/social.json on the real server. The mock runs the same file.
import { freshPg } from './rig';
import { runSamples } from './samples';
import { friendCalls, makeFriends, makeParty, person, socialOn } from './social_kit';

interface Other { name?: string; guest?: boolean; friend?: boolean; asked?: boolean; blocksYou?: boolean; blockedByYou?: boolean }
interface Given { others?: Record<string, Other>; party?: { leader: string; members: string[]; open?: 'friends' | 'invite' } }

const pg = freshPg('social_samples');
socialOn(pg);
const nk = friendCalls(pg);

const ran = runSamples(pg, 'social', (me, raw) => {
  const given = raw as Given;
  // Names are unique, and many cases have an Ann.
  pg.run("UPDATE users SET username = 'gone_' || id::text WHERE id <> $1::uuid AND username NOT LIKE 'gone_%'", [me]);
  const ids: Record<string, string> = { 'player-1': me };
  for (const [short, other] of Object.entries(given.others ?? {})) {
    const id = person(pg, other.name ?? short, { guest: other.guest });
    ids[short] = id;
    if (other.friend) makeFriends(pg, me, id);
    if (other.asked) nk.friendsAdd(id, 'x', [me], null, {});
    if (other.blocksYou) nk.friendsBlock(id, 'x', [me]);
    if (other.blockedByYou) nk.friendsBlock(me, 'x', [id]);
  }
  if (given.party) {
    const { leader, members, open } = given.party;
    makeParty(pg, [leader, ...members.filter((id) => id !== leader)].map((id) => ids[id]!), open);
  }
  return ids;
}, (ids, rpc, answer) => {
  const trip = (answer.party as { travel?: { travelId: string } } | undefined)?.travel;
  if (rpc === 'party.travel' && trip) ids['travel-1'] = trip.travelId;
});
console.log(`social.json on the server ok (${ran})`);
