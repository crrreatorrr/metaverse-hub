// Items a solo player wins, and whether its inventory shows each of them exactly once. Pure.

/** Something a game page may report that brings an item and nothing else: no Tickets, no Relic (server/data/items.json). */
export interface ItemGoal { game: string; eventId: string; data: Record<string, unknown>; item: string }

/** Fewer than the hub's limit of 12 reported items a day. What can be worn in the plaza comes first in each game. */
export const ITEM_GOALS: readonly ItemGoal[] = [
  { game: 'hpos10i', eventId: 'hpos10i.emeralds_complete', data: { count: 8, godMode: false }, item: 'hpos_speed_trail' },
  { game: 'hpos10i', eventId: 'hpos10i.level_complete', data: { zone: 'z1_retro_rush_hills', act: 2 }, item: 'pet_honk_sproto' },
  { game: 'hpos10i', eventId: 'hpos10i.level_complete', data: { zone: 'z2_wizard_academy', act: 2 }, item: 'pet_spiral_sproto' },
  { game: 'nobu', eventId: 'nobu.kennel_complete', data: { all: true }, item: 'pet_kennel_pup' },
  { game: 'nobu', eventId: 'nobu.boss_defeated', data: { boss: 'bird' }, item: 'pet_mecha_sproto' },
  { game: 'nobu', eventId: 'nobu.boss_defeated', data: { boss: 'cat' }, item: 'pet_conehead_sproto' },
  { game: 'sproto', eventId: 'sproto.gauntlet_complete', data: { complete: true, godMode: false }, item: 'duel_warlock_robe' },
  { game: 'sproto-arcade', eventId: 'arcade.campaign_complete', data: { complete: true }, item: 'arc_the_remote' },
];

/** The goals in turn, for each game. After the last one the first comes again: an old item, won once more. */
export class Goals {
  private readonly turns = new Map<string, number>();

  next(game: string): ItemGoal | null {
    const own = ITEM_GOALS.filter((goal) => goal.game === game);
    if (!own.length) return null;
    const turn = this.turns.get(game) ?? 0;
    this.turns.set(game, turn + 1);
    return own[turn % own.length]!;
  }
}

export interface ItemRow { id: string; qty?: number }
export interface ItemDef { id: string; uses?: Record<string, { slot?: string } | undefined> }

/** What one bot has won. */
export class Bag {
  private readonly won = new Set<string>();
  private readonly told = new Set<string>();

  /** The hub has confirmed the win. Answers whether the item is a new one. */
  add(item: string): boolean {
    const had = this.won.size;
    return this.won.add(item).size > had;
  }

  /** What is wrong with an inventory that was read after the wins, each fault once. An item is there once, however often it is won. */
  check(items: readonly ItemRow[]): string[] {
    const wrong: string[] = [];
    const tell = (text: string): void => {
      if (this.told.has(text)) return;
      this.told.add(text);
      wrong.push(text);
    };
    const count = new Map<string, number>();
    for (const { id, qty = 1 } of items) count.set(id, (count.get(id) ?? 0) + qty);
    for (const [id, n] of count) if (n > 1) tell(`${id} is there ${n} times`);
    for (const id of this.won) if (!count.get(id)) tell(`${id} is missing after a win`);
    return wrong;
  }

  /** Something of its own to wear in the plaza, or null. The pet has a call of its own there. */
  toWear(items: readonly ItemRow[], defs: readonly ItemDef[]): { slot: string; itemId: string } | null {
    const fits = defs.flatMap(({ id, uses }) => {
      const slot = uses?.hub?.slot;
      return slot && slot !== 'pet' && items.some((item) => item.id === id) ? [{ slot, itemId: id }] : [];
    });
    return fits[Math.floor(Math.random() * fits.length)] ?? null;
  }
}
