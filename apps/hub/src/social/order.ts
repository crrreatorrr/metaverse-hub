/**
 * Keeps rows where they are while the panel is open: a list that is read again must not put another
 * person under a finger that is about to tap. What is new comes at the end, until the panel opens again.
 */
export interface Order {
  /**
   * `rows`: the ones that were there when the order was kept, in that order. `late`: what came since.
   * Until `settled`, the rows come as they are given and nothing is kept.
   */
  arrange<T>(list: string, rows: readonly T[], idOf: (row: T) => string, settled?: boolean): { rows: T[]; late: T[] };
  forget(): void;
}

export function createOrder(): Order {
  const lists = new Map<string, { ids: string[]; first: number }>();
  return {
    arrange(list, rows, idOf, settled = true) {
      const kept = lists.get(list);
      if (!kept) {
        if (settled) lists.set(list, { ids: rows.map(idOf), first: rows.length });
        return { rows: [...rows], late: [] };
      }
      const { ids, first } = kept;
      for (const id of rows.map(idOf)) if (!ids.includes(id)) ids.push(id);
      const at = (row: (typeof rows)[number]): number => ids.indexOf(idOf(row));
      const all = [...rows].sort((a, b) => at(a) - at(b));
      return { rows: all.filter((row) => at(row) < first), late: all.filter((row) => at(row) >= first) };
    },
    forget: () => lists.clear(),
  };
}
