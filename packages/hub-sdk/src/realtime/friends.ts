import { HubSdkError } from '../errors';
import type { SocialFriend, SocialFriends } from '../social';

/** One hub RPC, over HTTP or a socket. Rejects with `HubSdkError`. */
export type HubRpc = <T>(id: string, body: object) => Promise<T>;

/** What a page throws itself when the hub does not have friends and parties. */
export function missing(what: string): HubSdkError {
  return new HubSdkError('unsupported', `This hub does not have ${what}`, 404);
}

/**
 * As far as this page knows, this hub does not have friends and parties: it is older, or does not list them.
 * `arrival()` may still find parties later on the same page, and then the other calls go out too.
 * Any other `unsupported` comes from a hub whose switch is off at this moment. The next call may go through.
 */
export function isMissing(error: unknown): boolean {
  const { code, status } = (error ?? {}) as { code?: unknown; status?: unknown };
  return code === 'unsupported' && status === 404;
}

/** The hub has no such function: it is older than this SDK. */
export function asUnsupported(error: unknown): unknown {
  if (!(error instanceof HubSdkError)) return error;
  return error.status === 404 || /^RPC function not found/.test(error.message) ? missing('friends and parties') : error;
}

/** The friends RPCs of `friends.v1` (docs/contracts/social-travel.md §4.2). */
export function createFriends(rpc: HubRpc): SocialFriends {
  async function call<T>(id: string, body: object): Promise<T> {
    try {
      return await rpc<T>(id, body);
    } catch (error) {
      throw asUnsupported(error);
    }
  }
  return {
    async list(state) {
      const answer = await call<{ friends?: SocialFriend[] }>('friends.list', state === undefined ? {} : { state });
      return answer.friends ?? [];
    },
    async add(target) {
      return call('friends.add', { ...target });
    },
    async remove(userId) {
      await call('friends.remove', { userId });
    },
    async block(userId) {
      await call('friends.block', { userId });
    },
    async unblock(userId) {
      await call('friends.unblock', { userId });
    },
  };
}
