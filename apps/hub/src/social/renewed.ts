import { loginRefused } from '../auth';
import type { HubRpc } from './types';

/**
 * A login can end while the plaza is open, for example with a password reset on another device, and another tab of
 * this browser may have a newer one. A call that is refused for its login therefore goes out once more after `renew`
 * has brought a good one. Calls that are refused at the same time share it.
 *
 * Without this the heartbeat would stop for good, and the player would turn "Away" with the plaza open.
 */
export function withRenewal(rpc: HubRpc, renew: (refusal: unknown) => Promise<boolean>): HubRpc {
  let renewing: Promise<boolean> | null = null;
  return async (id, body) => {
    try {
      return await rpc(id, body);
    } catch (error) {
      if (!loginRefused(error)) throw error;
      renewing ??= renew(error).finally(() => { renewing = null; });
      if (!(await renewing)) throw error;
      return rpc(id, body);
    }
  };
}
