/**
 * Whether the places on the screen are still current. Friends and party members are where the last read of
 * the hub said, so after a lost connection, or with a login that is over, they all stand still.
 */
import type { SocialTimers } from '@metaverse/hub-sdk';
import { codeOf } from './texts';
import type { HubRpc } from './types';

/** Whose places: the friends, or the members of the party. One can fail while the other goes on. */
export type Places = 'friends' | 'party';
/** The calls that say where people are. */
const READS: Readonly<Record<string, Places>> = { 'friends.list': 'friends', 'party.get': 'party', 'social.beat': 'party' };
/** One lost answer is no lost connection. The party is asked for again after this time. The friends list does so itself (people.ts). */
const AGAIN_MS = 5_000;
/** Reads that fail this close together went out together, and say no more than one of them. */
const SAME_MS = 2_000;

/** `silent`: two reads in a row were lost. `login`: the hub does not take this login any more. */
export type Old = 'silent' | 'login';

export interface Link {
  /** Why these places may be old, or null when they are current. */
  old(places: Places): Old | null;
  readonly rpc: HubRpc;
  stop(): void;
}

/** `again`: reads the party once more. `loginBack`: the hub has taken a login again, after it said that it was over. */
export function createLink(options: { rpc: HubRpc; timers: SocialTimers; again(): void; loginBack(): void; changed(): void }): Link {
  const { timers } = options;
  /** When a read was lost, and none has come through since. */
  const lostAt: Record<Places, number | null> = { friends: null, party: null };
  const silent: Record<Places, boolean> = { friends: false, party: false };
  let loginOver = false;
  let timer: unknown = null;
  let stopped = false;

  function halt(): void {
    if (timer !== null) timers.clear(timer);
    timer = null;
  }

  function heard(places: Places): void {
    const back = loginOver;
    const news = back || silent[places];
    loginOver = false;
    silent[places] = false;
    lostAt[places] = null;
    if (places === 'party') halt();
    if (news) options.changed();
    if (back) options.loginBack();
  }

  function lost(places: Places, error: unknown): void {
    if (codeOf(error) === 'unauthorized') {
      halt();
      if (loginOver) return;
      loginOver = true;
      return options.changed();
    }
    if (silent[places]) return;
    const now = timers.now();
    const first = lostAt[places];
    if (first === null) {
      lostAt[places] = now;
      if (places !== 'party') return;
      timer = timers.set(() => {
        timer = null;
        options.again();
      }, AGAIN_MS);
      (timer as { unref?: () => void } | null)?.unref?.();
    } else if (now - first >= SAME_MS) {
      silent[places] = true;
      options.changed();
    }
  }

  return {
    old: (places) => (loginOver ? 'login' : silent[places] ? 'silent' : null),
    async rpc<T>(id: string, body: object): Promise<T> {
      const places = READS[id];
      try {
        const answer = await options.rpc<T>(id, body);
        // An invite that is taken, a trip that starts: they bring the whole party too.
        const told = places ?? ((answer as { party?: unknown } | null)?.party ? 'party' : null);
        if (told && !stopped) heard(told);
        return answer;
      } catch (error) {
        if (places && !stopped) lost(places, error);
        throw error;
      }
    },
    stop() {
      stopped = true;
      halt();
    },
  };
}
