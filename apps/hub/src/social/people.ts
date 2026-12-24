/**
 * The friends list as the hub last told it: friends, requests both ways and blocks. One reader for the
 * panel, the badge on the button and the chat, so that together they stay under the hub's 12 reads a minute.
 */
import { isMissing, type HubSocial, type SocialFriend, type SocialTimers } from '@metaverse/hub-sdk';
import { keepBlocked, recallBlocked } from './blocked';
import { codeOf } from './texts';

/** While the panel is open the list is read again this often: a friend's place changes without a push. */
const OPEN_EVERY_MS = 30_000;
/** News comes in bursts. This is the least time between two reads, with the panel open and closed. */
const GAP_OPEN_MS = 5_000;
const GAP_CLOSED_MS = 30_000;
/** The first list says who is blocked, so a read of it that failed comes again after 2, 4, 8, 16 and then every 30 s. */
const RETRY_MS = 2_000;

export interface People {
  readonly rows: readonly SocialFriend[];
  /** The first answer is here. */
  readonly loaded: boolean;
  /** The panel is open, and the read for it has ended: with a new list, or without one. */
  readonly fresh: boolean;
  /** Why the last read failed, or null. */
  readonly failure: unknown;
  /** Until the first answer: whom this browser remembers. */
  readonly blocked: ReadonlySet<string>;
  /** Resolves when it is known whom the player blocks, or when the first read has failed. */
  readonly known: Promise<void>;
  /** Requests that wait for this player's answer. */
  readonly requests: number;
  of(userId: string): SocialFriend | undefined;
  /** Read again as soon as the gap allows. */
  news(): void;
  /** The page is on screen again: read what had to wait for that. */
  shown(): void;
  /** The panel shows the list, or no longer. */
  watch(on: boolean): void;
  /** An own action went through: show it at once. `null` takes the person off the list. */
  put(userId: string, row: SocialFriend | null): void;
  stop(): void;
}

export function createPeople(options: { me: string; social: HubSocial; timers: SocialTimers; visible: () => boolean; changed: () => void }): People {
  const { me, social, timers } = options;
  let rows: SocialFriend[] = [];
  let loaded = false;
  let failure: unknown = null;
  const remembered = recallBlocked(me);
  let blocked: ReadonlySet<string> = remembered ?? new Set();
  let requests = 0;
  let tellKnown = (): void => undefined;
  const known = remembered ? Promise.resolve() : new Promise<void>((done) => { tellKnown = done; });

  let watched = false;
  /** When the panel opened, and when the last read that has ended began. */
  let watchedAt = 0;
  let endedAt = -Infinity;
  let reading = false;
  /** Own actions since the read on its way began. Its answer may not know them yet. */
  const since = new Map<string, SocialFriend | null>();
  /** Failed reads in a row. */
  let failures = 0;
  let stopped = false;
  /** News that no read has answered yet. */
  let wanted = false;
  let readAt = -Infinity;
  let timer: unknown = null;
  let dueAt = Infinity;

  function take(next: SocialFriend[], own: ReadonlyMap<string, SocialFriend | null>): void {
    rows = [...next.filter((row) => !own.has(row.userId)), ...[...own.values()].filter((row) => row !== null)];
    // Before the first list, an own action changes one person and says nothing of the others.
    blocked = new Set([
      ...(loaded ? [] : [...blocked].filter((id) => !own.has(id))),
      ...rows.filter((row) => row.state === 3).map((row) => row.userId),
    ]);
    if (loaded || remembered) keepBlocked(me, blocked);
    requests = rows.filter((row) => row.state === 2).length;
  }

  const retryMs = (): number => Math.min(RETRY_MS * 2 ** Math.max(0, failures - 1), OPEN_EVERY_MS);

  function gap(): number {
    if (!loaded) return Math.min(retryMs(), GAP_OPEN_MS);
    return watched ? GAP_OPEN_MS : GAP_CLOSED_MS;
  }

  function plan(wait: number): void {
    if (stopped) return;
    const now = timers.now();
    const at = Math.max(now + wait, readAt + gap());
    if (timer !== null && dueAt <= at) return;
    if (timer !== null) timers.clear(timer);
    dueAt = at;
    timer = timers.set(() => {
      timer = null;
      void read();
    }, Math.max(0, at - now));
  }

  async function read(): Promise<void> {
    if (reading) return;
    // Nobody looks at a hidden page. The badge and the blocks can wait until somebody does (`shown`).
    if (!options.visible()) return plan(OPEN_EVERY_MS);
    reading = true;
    wanted = false;
    since.clear();
    readAt = timers.now();
    try {
      const next = await social.friends.list();
      if (stopped) return;
      // News that came meanwhile may be missing here. It is still the newest list there is, blocks included.
      loaded = true;
      take(next, since);
      failure = null;
      failures = 0;
    } catch (error) {
      if (stopped) return;
      failure = error;
      failures += 1;
    } finally {
      reading = false;
      endedAt = readAt;
      tellKnown();
    }
    // A hub that has friends switched off at this moment may have them back at the next try.
    const over = isMissing(failure) || codeOf(failure) === 'unauthorized';
    if (wanted) plan(0);
    // One lost answer is asked for again soon: until then the panel shows an old list.
    if (watched) plan(failures === 1 ? GAP_OPEN_MS : OPEN_EVERY_MS);
    else if (!loaded && !over) plan(retryMs());
    options.changed();
  }

  return {
    get rows() { return rows; },
    get loaded() { return loaded; },
    get fresh() { return loaded && watched && endedAt >= watchedAt - GAP_OPEN_MS; },
    get failure() { return failure; },
    get blocked() { return blocked; },
    known,
    get requests() { return requests; },
    of: (userId) => rows.find((row) => row.userId === userId),
    news() {
      wanted = true;
      if (!reading) plan(0);
    },
    shown() {
      if (!reading && (!loaded || wanted || watched)) plan(0);
    },
    watch(on) {
      if (on && !watched) watchedAt = timers.now();
      watched = on;
      if (on) return plan(0);
      // The next read was for the screen. Only news and a list that never came still need one.
      if (timer === null || !loaded) return;
      timers.clear(timer);
      timer = null;
      if (wanted) plan(0);
    },
    put(userId, row) {
      if (reading) since.set(userId, row);
      take(rows, new Map([[userId, row]]));
      options.changed();
    },
    stop() {
      stopped = true;
      if (timer !== null) timers.clear(timer);
      timer = null;
    },
  };
}
