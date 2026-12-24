/** What the player can do to somebody, or with their party. Every button of every screen ends here. */
import type { GameId, PartyInvite, SocialFriend } from '@metaverse/hub-sdk';
import { leads, memberOf, type Screens, type Someone } from './screens';
import { blockedText, codeOf } from './texts';

const NOT_THERE = { not_found: 'That is not on your list any more.' };

const row = (who: Someone, state: SocialFriend['state']): SocialFriend => ({ userId: who.userId, username: who.name, online: false, state });

/** What the hub made of it: they may have asked as well. An older hub does not say, and then the list that is here counts. */
const areFriends = (answer: { state?: SocialFriend['state'] } | undefined, asked: boolean): boolean => (answer?.state === undefined ? asked : answer.state === 0);
const askedText = (friends: boolean, name: string): string => (friends ? `You and ${name} are friends now.` : `Request sent to ${name}.`);

export function addByName(c: Screens, name: string, sent: () => void): void {
  const username = name.trim();
  if (!username) return;
  const asked = c.people?.rows.some((one) => one.state === 2 && one.username === username) ?? false;
  c.act('add', async () => {
    const answer = await c.social.friends.add({ username });
    sent();
    return askedText(areFriends(answer, asked), username);
  }, { not_found: 'No player has that name. Check the spelling.' });
}

/** Asks somebody, or accepts what they asked. */
export function befriend(c: Screens, who: Someone): void {
  const asked = c.people?.of(who.userId)?.state === 2;
  c.act(`add:${who.userId}`, async () => {
    const friends = areFriends(await c.social.friends.add({ userId: who.userId }), asked);
    c.people?.put(who.userId, row(who, friends ? 0 : 1));
    return askedText(friends, who.name);
  }, { not_found: 'This player is a guest. Guests cannot have friends yet.' });
}

/** Ends a friendship, takes back a request, or says no to one. */
export function unfriend(c: Screens, who: Someone): void {
  const state = c.people?.of(who.userId)?.state;
  const remove = (): void => c.act(`remove:${who.userId}`, async () => {
    await c.social.friends.remove(who.userId);
    c.people?.put(who.userId, null);
    if (state === 0) return `${who.name} is not on your friends list any more.`;
    return state === 1 ? 'Request taken back.' : 'Request removed.';
  }, NOT_THERE);
  if (state !== 0) return remove();
  void c.confirm(`Remove ${who.name}?`, 'You will not be friends any more.', 'Remove', 'Keep').then((yes) => yes && remove());
}

export function block(c: Screens, who: Someone): void {
  const { userId, name } = who;
  // The hub ends a shared party (§5.1). The player hears it before they say yes.
  const shared = memberOf(c.party, userId) ? (leads(c) ? ` ${name} will leave your party.` : ' You will leave your party.') : '';
  void c.confirm(`Block ${name}?`, `You will not see what they say, and they cannot ask or invite you. They are not told.${shared}`, 'Block', 'Cancel').then((yes) => {
    if (!yes) return;
    c.act(`block:${userId}`, async () => {
      const left = memberOf(c.party, userId) && !leads(c) ? c.party!.partyId : null;
      await c.social.friends.block(userId);
      if (left) c.noteLeft(left);
      c.people?.put(userId, row(who, 3));
      c.invites?.drop((invite) => invite.from.userId === userId);
      return `${name} is blocked.`;
    });
  });
}

export function unblock(c: Screens, who: Someone): void {
  c.act(`unblock:${who.userId}`, async () => {
    await c.social.friends.unblock(who.userId);
    c.people?.put(who.userId, null);
    return `${who.name} is not blocked any more.`;
  }, NOT_THERE);
}

export function invite(c: Screens, who: Someone): void {
  if (c.justInvited(who.userId)) return;
  c.act(`invite:${who.userId}`, async () => {
    await c.social.party.invite(who.userId);
    c.noteInvited(who.userId);
    return `Invite sent to ${who.name}.`;
  });
}

/** Accepting or joining leaves the party the player is in, so the page asks first (§4.4). */
async function mayLeave(c: Screens): Promise<boolean> {
  if (!c.party) return true;
  return c.confirm('Leave your party?', 'You can only be in one party. You leave yours to join this one.', 'Join', 'Stay');
}

export function joinFriend(c: Screens, who: Someone): void {
  void mayLeave(c).then((yes) => {
    if (!yes) return;
    c.act(`join:${who.userId}`, async () => {
      await c.social.party.join(who.userId);
      return `You joined ${who.name}'s party.`;
    }, { invite_invalid: 'You cannot join this party any more.' });
  });
}

export function answerInvite(c: Screens, invite: PartyInvite, accept: boolean): void {
  const send = (): void => c.act(`answer:${invite.inviteId}`, async () => {
    const mine = (one: PartyInvite): boolean => one.inviteId === invite.inviteId;
    try {
      await c.social.party.respond(invite.inviteId, accept);
    } catch (error) {
      const over = codeOf(error) === 'invite_invalid';
      if (over) c.invites?.drop(mine);
      // Saying no to an invite that is gone already is no mistake.
      if (over && !accept) return;
      throw error;
    }
    c.invites?.drop(mine);
    return accept ? `You joined ${invite.from.name || 'the'}${invite.from.name ? "'s" : ''} party.` : undefined;
  });
  if (!accept) return send();
  void mayLeave(c).then((yes) => yes && send());
}

export function leaveParty(c: Screens): void {
  void c.confirm('Leave the party?', 'You need a new invite to come back.', 'Leave', 'Stay').then((yes) => {
    if (yes) c.act('leave', async () => {
      await c.social.party.leave();
      return 'You left the party.';
    });
  });
}

export function kick(c: Screens, who: Someone): void {
  void c.confirm(`Remove ${who.name}?`, 'They leave the party. You can invite them again.', 'Remove', 'Cancel').then((yes) => {
    if (yes) c.act(`kick:${who.userId}`, async () => {
      await c.social.party.kick(who.userId);
      return `${who.name} is out of the party.`;
    });
  });
}

export function handOver(c: Screens, who: Someone): void {
  void c.confirm(`Make ${who.name} the leader?`, 'The leader invites friends and picks the game.', 'Yes', 'Cancel').then((yes) => {
    if (yes) c.act(`lead:${who.userId}`, async () => {
      await c.social.party.lead(who.userId);
      return `${who.name} leads the party now.`;
    });
  });
}

export function setOpen(c: Screens, open: 'invite' | 'friends'): void {
  c.act('open', () => c.social.party.setOpen(open));
}

export function cancelTravel(c: Screens): void {
  c.act('cancel', async () => {
    await c.social.party.cancelTravel();
    return 'The trip is called off.';
  });
}

/** Why the leader cannot go. The refusal only says who, and the reason is in everybody's own view of the party (§5.6). */
async function ownReason(c: Screens, game: GameId): Promise<string> {
  await c.social.party.get().catch(() => undefined);
  const why = c.party?.blocked;
  return blockedText(why?.game === game ? why.code : '', c.gameName(game));
}

/** Starts a trip. Without `members` everyone who is not away comes along. `seats`: what the game holds, once known. */
export function travel(c: Screens, game: GameId, members?: readonly string[], seats?: number): void {
  const here: Record<string, string> = {};
  c.act('travel', async () => {
    try {
      await c.social.party.travel(game, members ? { members: [...members] } : undefined);
    } catch (error) {
      const { details = {} } = error as { details?: { seats?: unknown; userIds?: unknown } };
      const others = (c.party?.members ?? []).filter((one) => one.userId !== c.me && one.state === 'here').map((one) => one.userId);
      const code = codeOf(error);
      if (code === 'party_too_large' && typeof details.seats === 'number') {
        c.show({ at: 'pick', game, seats: details.seats, chosen: new Set((members ?? others).slice(0, Math.max(0, details.seats - 1))), cannot: new Set() });
        // The screen itself says how many can go.
        return;
      }
      if (code === 'members_unavailable' && Array.isArray(details.userIds)) {
        const cannot = new Set(details.userIds.filter((id): id is string => typeof id === 'string'));
        if (cannot.delete(c.me)) here.members_unavailable = await ownReason(c, game);
        // With only the leader on the list, another pick would not help.
        if (cannot.size) c.show({ at: 'pick', game, seats: seats ?? c.party?.max ?? 6, chosen: new Set((members ?? others).filter((id) => !cannot.has(id))), cannot });
      }
      throw error;
    }
    // The banner takes over from here.
    c.close();
  }, here);
}
