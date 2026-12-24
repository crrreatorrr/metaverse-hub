// Reads every bot's wallet once more at the end, without waiting for a server that no longer answers.
import { sleep } from './bots';

export const WALLETS = {
  /** Wallets read at the same time. */
  atOnce: 10,
  tries: 3,
  /** Pause after a failed try, twice as long after the second. */
  pauseMs: 2000,
  /** Time for all wallets together. */
  limitMs: 120_000,
};

export interface WalletReading { read: number; unread: string[] }

/**
 * `read` rejects when a wallet cannot be read; each gets three tries. When none of the first ten can
 * be read, or the time is up, it stops. `unread` names every wallet that was not read, with the reason.
 */
export async function readWallets<T extends { name: string }>(
  players: readonly T[], read: (player: T) => Promise<void>, reasonOf: (error: unknown) => string, limits: typeof WALLETS = WALLETS,
): Promise<WalletReading> {
  const why = new Map(players.map((player) => [player, `not read within ${Math.round(limits.limitMs / 1000)} s`]));
  let over = false;

  const one = async (player: T): Promise<void> => {
    for (let i = 1; i <= limits.tries && !over; i += 1) {
      try {
        await read(player);
        if (!over) why.delete(player);
        return;
      } catch (error) {
        if (over) return;
        why.set(player, reasonOf(error));
        if (i < limits.tries) await sleep(limits.pauseMs * i);
      }
    }
  };
  const all = async (): Promise<void> => {
    const first = players.slice(0, limits.atOnce);
    const queue = players.slice(limits.atOnce);
    await Promise.all(first.map(one));
    if (why.size === players.length) {
      if (!over) for (const player of queue) why.set(player, `not tried: the first ${first.length} wallets could not be read`);
      return;
    }
    await Promise.all(first.map(async () => {
      for (let player = queue.shift(); player && !over; player = queue.shift()) await one(player);
    }));
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([all(), new Promise<void>((resolve) => { timer = setTimeout(resolve, limits.limitMs); })]);
  clearTimeout(timer);
  over = true;
  return { read: players.length - why.size, unread: [...why].map(([player, reason]) => `${player.name}: ${reason}`) };
}
