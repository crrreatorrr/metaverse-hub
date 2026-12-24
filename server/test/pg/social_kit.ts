// People, friends and parties for the social tests on Postgres. rig.ts copies the friend fakes to user_edge.
import { addUser, gameCtx, hubCtx, setFlag, withEmail, type Pg } from './rig';
import type { LoadedModule } from '../unit/harness';

type Json = Record<string, unknown>;
type FriendCall = (userId: string, username: string, ids: string[], ...rest: unknown[]) => void;

export const friendCalls = (pg: Pg) => pg.mod.nk as unknown as Record<'friendsAdd' | 'friendsDelete' | 'friendsBlock', FriendCall>;

/** Switches friends, parties and Coop Battle's rooms on. */
export function socialOn(pg: Pg, mod: LoadedModule = pg.mod): void {
  for (const flag of ['social_friends', 'social_party', 'party_coop_battle']) setFlag(pg, flag, 'on', mod);
}

/** An account with an email, or a guest. */
export function person(pg: Pg, name: string, { guest = false }: { guest?: boolean } = {}): string {
  const id = addUser(pg, name);
  if (!guest) withEmail(pg, id);
  return id;
}

export function makeFriends(pg: Pg, a: string, b: string): void {
  friendCalls(pg).friendsAdd(a, 'a', [b], null, {});
  friendCalls(pg).friendsAdd(b, 'b', [a], null, {});
}

/** One RPC from the plaza. */
export function plaza<T = Json>(pg: Pg, userId: string, rpc: string, body: Json = {}): T {
  return pg.mod.call<T>(rpc, hubCtx(userId), body);
}

/** One RPC from a game's page. */
export function page<T = Json>(pg: Pg, userId: string, game: string, sid: string, rpc: string, body: Json = {}): T {
  return pg.mod.call<T>(rpc, gameCtx(userId, game, sid), body);
}

export interface PartyView {
  partyId: string;
  rev: number;
  leaderId: string;
  open: string;
  members: { userId: string; name: string; leader: boolean; state: string; where: string; game?: string }[];
  travel: { travelId: string; game: string; room: string; enterBy: number; seats: { userId: string; state: string; code?: string }[] } | null;
  blocked?: { game: string; code: string };
}

/** Everyone in one party, by invite and accept. The first one leads. */
export function makeParty(pg: Pg, ids: string[], open?: 'friends' | 'invite'): PartyView {
  const [leader, ...others] = ids as [string, ...string[]];
  for (const id of others) {
    const already = pg.run('SELECT 1 AS x FROM user_edge WHERE source_id = $1::uuid AND destination_id = $2::uuid AND state = 0', [leader, id]).length > 0;
    if (!already) makeFriends(pg, leader, id);
    ok(plaza(pg, leader, 'party.invite', { userId: id }));
    const [invite] = ok<{ invites: { inviteId: string }[] }>(plaza(pg, id, 'party.get')).invites;
    ok(plaza(pg, id, 'party.respond', { inviteId: invite!.inviteId, accept: true }));
    // People who are friends only to get in here are none in the case.
    if (!already) friendCalls(pg).friendsDelete(leader, 'x', [id]);
  }
  // A party starts with its first invite, so someone who leads alone has one that was refused.
  if (!others.length) {
    const passer = person(pg, `passer_${leader.slice(0, 8)}`);
    makeFriends(pg, leader, passer);
    ok(plaza(pg, leader, 'party.invite', { userId: passer }));
    ok(plaza(pg, passer, 'party.respond', { inviteId: ok<{ invites: { inviteId: string }[] }>(plaza(pg, passer, 'party.get')).invites[0]!.inviteId, accept: false }));
    friendCalls(pg).friendsDelete(leader, 'x', [passer]);
  }
  // The case starts here: these invites do not count towards its limits.
  pg.run('DELETE FROM game.party_ask WHERE from_user = $1::uuid', [leader]);
  if (open) ok(plaza(pg, leader, 'party.set', { open }));
  return ok<{ party: PartyView }>(plaza(pg, leader, 'party.get')).party;
}

/** The answer, or a throw when it is a refusal. */
export function ok<T = Json>(answer: unknown): T {
  if ((answer as Json).error) throw new Error(`refused: ${JSON.stringify(answer)}`);
  return answer as T;
}

/** A new minute for the RPCs' own counters, which these tests would otherwise run into. */
export function newMinute(pg: Pg): void {
  for (const key of [...pg.mod.nk.localcache.keys()]) if (key.startsWith('soc:r:')) pg.mod.nk.localcache.delete(key);
}

/** What was sent to one person since the last look, as [code, subject]. */
export function sentTo(pg: Pg, userId: string): [number, string][] {
  const all = pg.mod.nk.notifications as { userId: string; subject: string; code: number }[];
  const mine = all.filter((one) => one.userId === userId).map((one): [number, string] => [one.code, one.subject]);
  pg.mod.nk.notifications = all.filter((one) => one.userId !== userId) as typeof pg.mod.nk.notifications;
  return mine;
}
