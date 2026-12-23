import type { HubRpc } from './types';

/**
 * Stores on the account that the player is 18 or older. This is the only place that does.
 *
 * `account.mature_set { ok: true } → { matureOk }` is built by the session hub-identity
 * (docs/contracts/sign-in-import.md §6, feature `identity.v1`) and is not on this branch. Until it is
 * live the hub answers that it has no such function. Then nobody can say yes, `portal.enter` keeps
 * answering `mature_required`, and the player cannot go: the answer here is false.
 */
export async function sayMatureOk(rpc: HubRpc): Promise<boolean> {
  try {
    return (await rpc<{ matureOk?: boolean }>('account.mature_set', { ok: true })).matureOk === true;
  } catch (error) {
    const { code, status, message } = (error ?? {}) as { code?: unknown; status?: unknown; message?: unknown };
    const missing = code === 'unsupported' || status === 404 || (typeof message === 'string' && message.startsWith('RPC function not found'));
    if (missing) return false;
    throw error;
  }
}
