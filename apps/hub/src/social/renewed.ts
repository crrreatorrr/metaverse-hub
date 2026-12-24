import { HubSdkError } from '@metaverse/hub-sdk';
import { loginRefused } from '../auth';
import type { HubRpc } from './types';

/**
 * A login can end while the plaza is open, for example with a password reset on another device, and another tab of
 * this browser may have a newer one. A call that is refused for its login therefore goes out once more after `renew`
 * has brought a good one. Calls that are refused at the same time share it. When it brings none, the page is loading
 * again or nobody knows: then the call fails as one without an answer, because the heartbeat takes a refused login for
 * the end.
 *
 * Without this the heartbeat would stop, and the player would turn "Away" with the plaza open.
 */
export function withRenewal(rpc: HubRpc, renew: (refusal: unknown) => Promise<boolean>): HubRpc {
  let renewing: Promise<boolean> | null = null;
  return async (id, body) => {
    try {
      return await rpc(id, body);
    } catch (error) {
      if (!loginRefused(error)) throw error;
      renewing ??= renew(error).finally(() => { renewing = null; });
      if (!(await renewing)) throw new HubSdkError('network', 'Nobody knows yet whether the login is still good');
      return rpc(id, body);
    }
  };
}
