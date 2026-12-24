// Compares what each bot should have earned with its wallet, and names every missing or double
// reward. Pure: the bots write down their rewards and wallet readings in order, `compare` reads them.
//
// A bot reads its wallet after every game, so a difference belongs to the rewards since the reading
// before. Amounts differ from game to game, which points at one of them when there are several.

/** `unanswered`: the server never said whether it paid, not even when the same reward was sent again. */
export type Outcome = 'paid' | 'refused' | 'unanswered';

export interface Reward {
  game: string;
  /** The idempotency key, or for a server-paid reward what it was for. */
  key: string;
  amount: number;
  outcome: Outcome;
  /** The server's refusal, or the last error. */
  detail?: string;
}

type Entry =
  | { type: 'reward'; reward: Reward }
  | { type: 'wallet'; tickets: Record<string, number> }
  /** The bot may have missed the message about a reward the server paid by itself. */
  | { type: 'gap'; game: string; why: string };

export interface Ledger { bot: string; userId: string; entries: Entry[] }

export interface Finding {
  kind: 'missing' | 'double' | 'unexpected' | 'unclear';
  bot: string;
  userId: string;
  game: string;
  /** Tickets in the wallet minus Tickets earned. */
  difference: number;
  /** The rewards it is about: exactly these, or, when `sure` is false, some of these. */
  keys: string[];
  sure: boolean;
  text: string;
}

export class RewardBook {
  readonly ledgers: Ledger[] = [];

  open(bot: string, userId: string): Ledger {
    const ledger: Ledger = { bot, userId, entries: [] };
    this.ledgers.push(ledger);
    return ledger;
  }

  get rewards(): Reward[] {
    return this.ledgers.flatMap((ledger) => ledger.entries.flatMap((entry) => (entry.type === 'reward' ? [entry.reward] : [])));
  }
}

/** Up to two different groups of rewards whose amounts add up to `sum`. Two means: not certain which. */
function groups(rewards: readonly Reward[], sum: number): Reward[][] {
  const found: Reward[][] = [];
  const walk = (from: number, left: number, picked: Reward[]): void => {
    if (found.length > 1) return;
    if (left === 0) {
      found.push(picked);
      return;
    }
    for (let i = from; i < rewards.length; i += 1) if (rewards[i]!.amount <= left) walk(i + 1, left - rewards[i]!.amount, [...picked, rewards[i]!]);
  };
  // More than a handful since the last reading: naming one would be a guess.
  if (rewards.length <= 16) walk(0, sum, []);
  return found;
}

function explain(ledger: Ledger, game: string, difference: number, since: readonly Reward[], gaps: readonly string[]): Finding[] {
  const base = { bot: ledger.bot, userId: ledger.userId, game };
  const size = Math.abs(difference);
  const one = (kind: Finding['kind'], reward: Reward, text: string): Finding => ({
    ...base, kind, difference: Math.sign(difference) * reward.amount, keys: [reward.key], sure: true, text,
  });
  const several = (kind: Finding['kind'], text: string): Finding => ({
    ...base, kind, difference, keys: since.map((reward) => reward.key), sure: false, text,
  });

  if (difference < 0) {
    const open = groups(since.filter((reward) => reward.outcome === 'unanswered'), size);
    if (open.length === 1) {
      return open[0]!.map((r) => one('unclear', r, `${r.amount} Tickets are not in the wallet, and the server never answered (${r.detail ?? 'no answer'})`));
    }
    const all = groups(since, size);
    if (all.length === 1) {
      return all[0]!.map((r) => one('missing', r, r.outcome === 'refused'
        ? `${r.amount} Tickets earned, but the server refused them (${r.detail ?? 'no reason'})`
        : `${r.amount} Tickets earned and confirmed, but not in the wallet`));
    }
    return [several('missing', since.length ? `the wallet is ${size} Tickets short: some of these ${since.length} rewards` : `the wallet lost ${size} Tickets without a reward or a purchase`)];
  }

  if (gaps.length) return [several('unclear', `${size} Tickets more than the bot heard of, but it may have missed the message: ${gaps.join('; ')}`)];
  const twice = groups(since, size);
  if (twice.length === 1) return twice[0]!.map((r) => one('double', r, `${r.amount} Tickets earned once, but paid twice`));
  if (since.length) return [several('double', `the wallet has ${size} Tickets too many: some of these ${since.length} rewards were paid too often`)];
  return [several('unexpected', `${size} Tickets that this bot never earned`)];
}

/** Every difference between what a bot earned and its wallet. An empty list: all rewards are right. */
export function compare(ledgers: readonly Ledger[]): Finding[] {
  const out: Finding[] = [];
  for (const ledger of ledgers) {
    const first = ledger.entries.find((entry) => entry.type === 'wallet');
    const games = new Set<string>();
    for (const entry of ledger.entries) {
      if (entry.type === 'reward') games.add(entry.reward.game);
      else if (entry.type === 'wallet') for (const game of Object.keys(entry.tickets)) games.add(game);
    }
    if (!first) {
      out.push({ kind: 'unclear', bot: ledger.bot, userId: ledger.userId, game: 'all games', difference: 0, keys: [], sure: false, text: 'the wallet could never be read' });
      continue;
    }
    for (const game of games) {
      const start = first.tickets[game] ?? 0;
      let earned = 0;
      let known = 0;
      let since: Reward[] = [];
      let gaps: string[] = [];
      for (const entry of ledger.entries) {
        if (entry.type === 'reward' && entry.reward.game === game) {
          earned += entry.reward.amount;
          since.push(entry.reward);
        } else if (entry.type === 'gap' && entry.game === game) {
          gaps.push(entry.why);
        } else if (entry.type === 'wallet') {
          const difference = (entry.tickets[game] ?? 0) - start - earned;
          if (difference !== known) out.push(...explain(ledger, game, difference - known, since, gaps));
          known = difference;
          since = [];
          gaps = [];
        }
      }
      for (const reward of since) {
        out.push({ kind: 'unclear', bot: ledger.bot, userId: ledger.userId, game, difference: 0, keys: [reward.key], sure: true, text: `${reward.amount} Tickets earned, but the wallet could not be read afterwards` });
      }
    }
  }
  return out;
}

export interface Rehearsal { missing: Finding | null; double: Finding | null; key: string }

/**
 * Tries the comparison on a copy of the real results with one paid reward taken out of the wallet,
 * and on one with it paid twice. Null when no reward was paid and read back, so nothing can be tried.
 */
export function rehearse(ledgers: readonly Ledger[]): Rehearsal | null {
  for (const ledger of ledgers) {
    if (compare([ledger]).length) continue;
    const at = ledger.entries.findIndex((entry, i) => entry.type === 'reward' && entry.reward.outcome === 'paid'
      && ledger.entries.slice(0, i).some((e) => e.type === 'wallet') && ledger.entries.slice(i).some((e) => e.type === 'wallet'));
    const entry = ledger.entries[at];
    if (entry?.type !== 'reward') continue;
    const { key, game, amount } = entry.reward;
    const changed = (by: number): Ledger => ({
      ...ledger,
      entries: ledger.entries.map((e, i) => (e.type === 'wallet' && i > at ? { type: 'wallet', tickets: { ...e.tickets, [game]: (e.tickets[game] ?? 0) + by } } : e)),
    });
    const named = (kind: Finding['kind'], by: number): Finding | null =>
      compare([changed(by)]).find((f) => f.kind === kind && f.game === game && f.keys.includes(key)) ?? null;
    return { missing: named('missing', -amount), double: named('double', amount), key };
  }
  return null;
}
