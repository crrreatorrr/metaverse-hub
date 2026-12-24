// What a page does for friends and parties while it is open: the plaza's (apps/hub/src/social) and a
// game's (packages/hub-sdk/src/social.ts). The bots do the same, at the same times.
import type { HubRealtime } from '../../packages/hub-sdk/src/index';
import type { FriendRow } from './friend-watch';
import { FRIENDS } from './meter';
import { between, fault, tell, type BeatAnswer, type Beats, type PartyView, type Player } from './player';

/** An open friends panel reads the list again this often. */
const PANEL_MS = 30_000;
/** After news, the least time between two reads of the list with the panel open, and closed. */
const GAP_OPEN_MS = 5000;
const GAP_CLOSED_MS = 30_000;
/** A first list that did not come is asked for again after 2, 4, 8, 16 and then every 30 s. */
const RETRY_MS = 2000;

/**
 * Before the end of each hold every player with friends looks at the list twice, all of them spread over some
 * seconds. Most have the panel closed, and would not see otherwise that a friend is missing or shown offline.
 */
export const LOOK = { beforeEndMs: 45_000, spreadMs: 20_000, againMs: 6000 } as const;

/** The hub's pushes. Below zero: Nakama's own, for a friend request and an accepted one. */
const FRIENDS_CHANGED = new Set([1104, -2, -3]);
const PARTY_CHANGED = 1101;
const PARTY_INVITE = 1102;
const PARTY_TRAVEL = 1103;

export interface PageOptions {
  /** The friends panel is open the whole time. */
  panel?: boolean;
  /** Players to be friends with. This one asks those it does not find in its list; whoever asks it is accepted. */
  ask?: () => readonly Player[];
}

/** The plaza's page. Without friends or parties on the hub it leaves their part out. */
export class PlazaPage {
  party: PartyView | null = null;
  /** The hub has told once whether this player is in a party. */
  partyKnown = false;
  /** The last list. */
  friends: FriendRow[] = [];
  readonly invites = new Map<string, { from: string }>();
  private open = true;
  private shard: string | undefined;
  private readonly beats: Beats | null = null;
  private requests = 0;
  private listing = false;
  /** There was a first list. */
  private loaded = false;
  /** Lists in a row that did not come. */
  private failures = 0;
  private looking = false;
  private newsAgain = false;
  private readAt = -Infinity;
  private listAt = Infinity;
  private listTimer: ReturnType<typeof setTimeout> | undefined;
  private partying = false;
  private partyAgain = false;

  constructor(private readonly player: Player, rt: HubRealtime, private readonly options: PageOptions = {}) {
    if (!player.features.has('friends')) return;
    player.field.pages.add(this);
    rt.onNotification(({ code, content }) => this.pushed(code, (content ?? {}) as Record<string, unknown>));
    this.beats = player.openPage(() => player.hub(), () => (this.shard ? { shard: this.shard } : {}), (answer) => this.heard(answer));
    this.news();
    if (player.features.has('parties')) void this.readParty();
  }

  /** The player has a place in the plaza. */
  placed(shard: string): void {
    this.shard = shard;
    this.beats?.now();
  }

  /** Resolves when no beat of this page is on its way any more. */
  async close(): Promise<void> {
    this.open = false;
    this.player.field.pages.delete(this);
    clearTimeout(this.listTimer);
    await this.beats?.stop();
  }

  private pushed(code: number, content: Record<string, unknown>): void {
    if (!this.open) return;
    if (FRIENDS_CHANGED.has(code)) this.news();
    else if (!this.player.features.has('parties')) return;
    else if (code === PARTY_INVITE) this.invites.set(String(content.inviteId), { from: String(content.from) });
    else if (code === PARTY_TRAVEL) void this.readParty();
    else if (code === PARTY_CHANGED && (content.partyId !== this.party?.partyId || Number(content.rev) > this.party!.rev)) void this.readParty();
  }

  /** A beat tells what a lost push would have told. */
  private heard(answer: BeatAnswer): void {
    if (this.player.features.has('parties')) {
      this.take(answer.party);
      if (answer.invites !== this.invites.size) void this.readParty();
    }
    if (answer.requests !== this.requests) this.news();
    this.requests = answer.requests;
  }

  // --- friends

  /** Something about the friends has changed: read the list as soon as the page's own pause allows. */
  private news(): void {
    if (this.listing) this.newsAgain = true;
    else this.plan(0);
  }

  /** The player opens the panel for a moment, and once more: the first list can have been on its way when something changed. */
  async look(): Promise<void> {
    const { field, userId } = this.player;
    if (!field.friends.expects(userId)) return;
    for (const ms of [between(0, LOOK.spreadMs), LOOK.againMs]) {
      await field.stop.sleep(ms);
      if (!this.open || field.stop.reason !== null) return;
      this.looking = true;
      this.news();
      this.looking = false;
    }
  }

  private retryMs(): number {
    return Math.min(RETRY_MS * 2 ** Math.max(0, this.failures - 1), PANEL_MS);
  }

  private gap(): number {
    if (!this.loaded) return Math.min(this.retryMs(), GAP_OPEN_MS);
    return this.options.panel || this.looking ? GAP_OPEN_MS : GAP_CLOSED_MS;
  }

  private plan(waitMs: number): void {
    if (!this.open) return;
    const now = performance.now();
    const at = Math.max(now + waitMs, this.readAt + this.gap());
    if (this.listAt <= at) return;
    clearTimeout(this.listTimer);
    this.listAt = at;
    this.listTimer = setTimeout(() => {
      this.listAt = Infinity;
      void this.readList();
    }, at - now);
  }

  private async readList(): Promise<void> {
    const { player } = this;
    const { field } = player;
    this.listing = true;
    this.newsAgain = false;
    this.readAt = performance.now();
    // Until the list is here.
    this.failures += 1;
    try {
      const token = await player.hub();
      await player.turn('friends.list');
      const askedAt = performance.now();
      const { friends } = await player.call<{ friends: FriendRow[] }>('friends.list', {}, token);
      this.loaded = true;
      this.failures = 0;
      this.friends = friends;
      // At the end of the test the pages close, one after the other.
      for (const wrong of field.stop.reason === null ? field.friends.listed(player.userId, friends, askedAt) : []) {
        fault(field, FRIENDS, wrong);
        field.seen.friendsWrong.push(`${player.name} (account ${player.userId}): ${wrong}`);
      }
      if (this.open) await this.answerFriends();
    } catch (error) {
      tell(field, error);
    }
    this.listing = false;
    if (this.newsAgain) this.plan(0);
    if (this.options.panel) this.plan(this.failures === 1 ? GAP_OPEN_MS : PANEL_MS);
    else if (!this.loaded) this.plan(this.retryMs());
  }

  /**
   * Accepts whoever asked, and asks whom this player wants as a friend and does not find in its list. Then the list
   * is read again, also when the request failed: it shows what the hub has.
   */
  private async answerFriends(): Promise<void> {
    const { player } = this;
    const token = await player.hub();
    for (const row of this.friends) {
      if (row.state !== 2) continue;
      this.newsAgain = true;
      await player.rpc('friends.add', { userId: row.userId }, token);
    }
    for (const mate of this.options.ask?.() ?? []) {
      if (player.asked.has(mate.userId) || this.friends.some(({ userId }) => userId === mate.userId)) continue;
      player.asked.add(mate.userId);
      this.newsAgain = true;
      try {
        await player.rpc('friends.add', { username: mate.username }, token);
      } catch (error) {
        player.asked.delete(mate.userId);
        throw error;
      }
    }
  }

  // --- the party

  /** Reads the party and the invites. Several at once are one read, and one more when news came meanwhile. */
  async readParty(): Promise<void> {
    this.partyAgain = true;
    if (this.partying) return;
    this.partying = true;
    while (this.partyAgain && this.open) {
      this.partyAgain = false;
      try {
        const { party, invites } = await this.player.rpc<{ party: PartyView | null; invites: { inviteId: string; from: { userId: string } }[] }>('party.get', {}, await this.player.hub());
        this.take(party);
        this.partyKnown = true;
        this.invites.clear();
        for (const { inviteId, from } of invites) this.invites.set(inviteId, { from: from.userId });
      } catch (error) {
        tell(this.player.field, error);
      }
    }
    this.partying = false;
  }

  /** Answers can cross. An older one of the same party says nothing new. */
  private take(party: PartyView | null): void {
    if (!party || party.partyId !== this.party?.partyId || party.rev >= this.party.rev) this.party = party;
  }

  /** `party.*` that answers with the party as it is now. */
  async change(id: string, body: object): Promise<void> {
    const { party } = await this.player.rpc<{ party: PartyView | null }>(id, body, await this.player.hub());
    this.take(party);
  }

  async invite(userId: string): Promise<void> {
    await this.player.rpc('party.invite', { userId }, await this.player.hub());
    // The first invite makes the party.
    if (!this.party) await this.readParty();
  }

  async accept(inviteId: string): Promise<void> {
    this.invites.delete(inviteId);
    await this.change('party.respond', { inviteId, accept: true });
  }
}
