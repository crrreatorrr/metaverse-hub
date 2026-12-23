/**
 * The friends list as the hub last told it: friends, requests both ways and blocks. One reader for the
 * panel, the badge on the button and the chat, so that together they stay under the hub's 12 reads a minute.
 */
import type { HubSocial, SocialFriend, SocialTimers } from '@metaverse/hub-sdk';
import { codeOf } from './texts';

/** While the panel is open the list is read again this often: a friend's place changes without a push. */
const OPEN_EVERY_MS = 30_000;
/** News comes in bursts. This is the least time between two reads, with the panel open and closed. */
const GAP_OPEN_MS = 5_000;
const GAP_CLOSED_MS = 30_000;

export interface People {
  readonly rows: readonly SocialFriend[];
  /** The first answer is here. */
  readonly loaded: boolean;
  /** Why the last read failed, or null. */
  readonly failure: unknown;
  readonly blocked: ReadonlySet<string>;
  /** Requests that wait for this player's answer. */
  readonly requests: number;
  of(userId: string): SocialFriend | undefined;
  /** Read again as soon as the gap allows. */
  news(): void;
  /** The panel shows the list, or no longer. */
  watch(on: boolean): void;
  /** An own action went through: show it at once. `null` takes the person off the list. */
  put(userId: string, row: SocialFriend | null): void;
  stop(): void;
}

export function createPeople(options: { social: HubSocial; timers: SocialTimers; visible: () => boolean; changed: () => void }): People {
  const { social, timers } = options;
  let rows: SocialFriend[] = [];
  let loaded = false;
  let failure: unknown = null;
  let blocked: ReadonlySet<string> = new Set();
  let requests = 0;

  let watched = false;
  let reading = false;
  /** Something changed while an answer was on its way, so that answer may be old. */
  let stale = false;
  let stopped = false;
  /** News that no read has answered yet. */
  let wanted = false;
  let readAt = -Infinity;
  let timer: unknown = null;
  let dueAt = Infinity;

  function take(next: SocialFriend[]): void {
    rows = next;
    blocked = new Set(rows.filter((row) => row.state === 3).map((row) => row.userId));
    requests = rows.filter((row) => row.state === 2).length;
  }

  function plan(wait: number): void {
    if (stopped) return;
    const now = timers.now();
    const at = Math.max(now + wait, readAt + (watched ? GAP_OPEN_MS : GAP_CLOSED_MS));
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
    // Nobody looks at a hidden page. The badge and the blocks can wait until somebody does.
    if (!options.visible()) return plan(OPEN_EVERY_MS);
    reading = true;
    stale = wanted = false;
    readAt = timers.now();
    try {
      const next = await social.friends.list();
      if (stopped) return;
      if (stale) plan(0);
      else {
        take(next);
        loaded = true;
        failure = null;
      }
    } catch (error) {
      if (stopped) return;
      failure = error;
    } finally {
      reading = false;
    }
    const over = ['unsupported', 'unauthorized'].includes(codeOf(failure));
    if (watched || (!loaded && !over)) plan(OPEN_EVERY_MS);
    options.changed();
  }

  return {
    get rows() { return rows; },
    get loaded() { return loaded; },
    get failure() { return failure; },
    get blocked() { return blocked; },
    get requests() { return requests; },
    of: (userId) => rows.find((row) => row.userId === userId),
    news() {
      wanted = true;
      if (reading) stale = true;
      else plan(0);
    },
    watch(on) {
      watched = on;
      if (on) return plan(0);
      // The next read was for the screen. Only news and a list that never came still need one.
      if (timer === null || !loaded) return;
      timers.clear(timer);
      timer = null;
      if (wanted) plan(0);
    },
    put(userId, row) {
      if (reading) stale = true;
      take([...rows.filter((one) => one.userId !== userId), ...(row ? [row] : [])]);
      options.changed();
    },
    stop() {
      stopped = true;
      if (timer !== null) timers.clear(timer);
      timer = null;
    },
  };
}
