import { HubSdkError } from '../errors';
import type { SocialFriend, SocialFriends } from '../social';

/** One hub RPC, over HTTP or a socket. Rejects with `HubSdkError`. */
export type HubRpc = <T>(id: string, body: object) => Promise<T>;

/** The hub has no such function: it is older than this SDK. */
export function asUnsupported(error: unknown): unknown {
  if (!(error instanceof HubSdkError)) return error;
  const missing = error.status === 404 || /^RPC function not found/.test(error.message);
  return missing ? new HubSdkError('unsupported', 'This hub does not have friends and parties') : error;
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
      await call('friends.add', { ...target });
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
