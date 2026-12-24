/**
 * Whom the account blocks, as the hub last said it, in this browser. The chat hides them from its first line on,
 * also while the hub's list is slow or keeps failing. As with /ignore (chat.ts), each account has a list of its
 * own, which stays after a sign-out.
 */
const keyOf = (userId: string): string => `hub:social:blocked:${userId}`;

/** Null when this browser has never had the list. */
export function recallBlocked(userId: string): ReadonlySet<string> | null {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(keyOf(userId)) ?? 'null');
    return Array.isArray(parsed) ? new Set(parsed.filter((id): id is string => typeof id === 'string')) : null;
  } catch {
    return null;
  }
}

export function keepBlocked(userId: string, ids: ReadonlySet<string>): void {
  try {
    localStorage.setItem(keyOf(userId), JSON.stringify([...ids]));
  } catch {
    // Private mode: the next visit waits for the hub's list.
  }
}
