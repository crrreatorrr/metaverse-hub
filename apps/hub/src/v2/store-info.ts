/**
 * What the plaza says about the Verse store and about grants the server parks (plan item A3).
 * Pure data: the menu, Sprotel's talk panel and the tests read the same constants, so the
 * promises on screen cannot drift from the seed in docs/m7-server-prep.md and
 * server/modules/src/store.ts (`RAW_CATALOG`).
 */

/** Store seed prices in Verse, for the two pets the menu and Sprotel name. */
export const STORE_PET_PRICES = {
  pet_hopium_sproto: 300,
  pet_coom_sproto: 500,
} as const;

export type StorePetId = keyof typeof STORE_PET_PRICES;

/**
 * Pets Sprotel sells for Tickets today (pets.buy), mirrored from `ticketsPrice` in
 * server/data/follower-pets.json. The server's price is the one charged; a test keeps these equal.
 */
export const TICKET_PET_PRICES = {
  pet_pepe_bull: 10,
} as const;

export type TicketPetId = keyof typeof TICKET_PET_PRICES;

export function ticketPriceLine(id: TicketPetId): string {
  return `Sprotel's shelf: ${TICKET_PET_PRICES[id]} Tickets`;
}

/** Pets-menu line for a shelf pet the account already owns: where it came from, without the price. */
export const TICKET_PET_OWNED_LINE = "From Sprotel's shelf";

/** The Pets menu's line under a pet's name: where to get it, or `ownedFrom` once it is owned. */
export function petSourceLine(pet: { from: string; ownedFrom?: string }, owned: boolean): string {
  return owned && pet.ownedFrom ? pet.ownedFrom : pet.from;
}

export function storePriceLine(id: StorePetId): string {
  return `Store: ${STORE_PET_PRICES[id]} Verse`;
}

/**
 * Relics and pets whose rule has `grant_hold = true` on the server: the qualifying clear is
 * recorded in a pending table and gives the player nothing yet.
 *
 * Empty since server migration 0061_relic_unhold (plan item B3), which released the Genesis Block
 * Shard, the Tidebreaker Belt and the four held pets and promoted their pending claims. Deploy the
 * server with 0061 before a hub build that carries these empty lists; until then the two Relic
 * cards and four pet cards would read "Locked" instead of "Not awarded yet". If a grant is ever
 * held again, list its id here and the menu shows the pending badge.
 */
export const HELD_RELIC_IDS: readonly string[] = [];
export const HELD_PET_IDS: readonly string[] = [];

export const HELD_BADGE = 'Not awarded yet';
export const HELD_NOTE = 'Clearing this is recorded. The Relic arrives when grants open.';
export const HELD_PET_NOTE = 'Earning this is recorded. The pet arrives when grants open.';

/** Badge for a Relic or pet card: owned wins, then the pending text, then Locked. */
export function grantBadge(id: string, owned: boolean, ownedText = 'Owned'): string {
  if (owned) return ownedText;
  return HELD_RELIC_IDS.includes(id) || HELD_PET_IDS.includes(id) ? HELD_BADGE : 'Locked';
}

export function isHeld(id: string): boolean {
  return HELD_RELIC_IDS.includes(id) || HELD_PET_IDS.includes(id);
}
