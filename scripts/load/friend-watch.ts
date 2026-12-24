// Whether bots who asked each other become friends, and see each other online while both are there. Pure
// apart from the clock.

/** The hub believes a beat for 150 s (server/modules/src/social_presence.ts). A friend with one this young must be online. */
const SURE_MS = 120_000;
/** So often in a row a friend who is there may be shown offline before it is an error. */
const UNSEEN = 2;
/** With every push lost, the next beat, the page's own pauses and the open panel still make two players friends in this time. */
export const FRIENDS_WITHIN_MS = 150_000;

export interface FriendRow { userId: string; online: boolean; state: number }

export class FriendWatch {
  /** Players with an open page, as far as the hub has answered its beats. */
  private readonly here = new Map<string, { since: number; last: number }>();
  private readonly pairs = new Map<string, { planned: number; made: boolean; shown: boolean; late: boolean }>();
  /** One player's view of another one. */
  private readonly views = new Map<string, { unseen: number; told: boolean }>();
  private readonly mates = new Map<string, Set<string>>();

  constructor(private readonly now: () => number = () => performance.now()) {}

  /** These two are to be friends. */
  plan(a: string, b: string): void {
    const key = [a, b].sort().join(' ');
    if (this.pairs.has(key)) return;
    this.pairs.set(key, { planned: this.now(), made: false, shown: false, late: false });
    for (const [one, other] of [[a, b], [b, a]] as const) {
      this.mates.set(one, (this.mates.get(one) ?? new Set()).add(other));
      this.views.set(`${one} ${other}`, { unseen: 0, told: false });
    }
  }

  /** Whether this player is to have friends. */
  expects(userId: string): boolean {
    return this.mates.has(userId);
  }

  /** The hub has answered a beat of this player's page. */
  beat(userId: string): void {
    const now = this.now();
    const known = this.here.get(userId);
    if (known && now - known.last < SURE_MS) known.last = now;
    else this.here.set(userId, { since: now, last: now });
  }

  /** The page is closed. */
  gone(userId: string): void {
    this.here.delete(userId);
  }

  /** The hub knew at that moment that this player is there, and still does. */
  private sure(userId: string, at: number): boolean {
    const known = this.here.get(userId);
    return !!known && known.since < at && this.now() - known.last < SURE_MS;
  }

  /** The answer to a friends list that `viewer` asked for at `askedAt`. Returns what is wrong with it. */
  listed(viewer: string, rows: readonly FriendRow[], askedAt: number): string[] {
    const wrong: string[] = [];
    for (const mate of this.mates.get(viewer) ?? []) {
      const pair = this.pairs.get([viewer, mate].sort().join(' '))!;
      const view = this.views.get(`${viewer} ${mate}`)!;
      const row = rows.find(({ userId }) => userId === mate);
      const tell = (text: string): void => {
        if (!view.told) wrong.push(text);
        view.told = true;
      };
      if (row?.state !== 0) {
        const from = askedAt - FRIENDS_WITHIN_MS;
        if (pair.planned < from && this.sure(viewer, from) && this.sure(mate, from)) {
          pair.late = true;
          tell(`not friends after ${FRIENDS_WITHIN_MS / 1000} s`);
        }
        continue;
      }
      pair.made = true;
      if (row.online) {
        pair.shown = true;
        view.unseen = 0;
        view.told = false;
      } else if (this.sure(mate, askedAt)) {
        view.unseen += 1;
        if (view.unseen >= UNSEEN) tell('a friend who is there is shown offline');
      }
    }
    return wrong;
  }

  /** `open`: not made, and nobody can say that it should have been. */
  get counts(): { planned: number; made: number; shown: number; open: number } {
    const all = [...this.pairs.values()];
    const count = (is: (pair: (typeof all)[number]) => boolean): number => all.filter(is).length;
    return { planned: all.length, made: count((pair) => pair.made), shown: count((pair) => pair.shown), open: count((pair) => !pair.made && !pair.late) };
  }
}
