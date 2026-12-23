import type { HubGateView } from '../types';
import type { MockArea, MockOwned } from './types';

/** The catalog, what an account owns, goals and what is worn. */
export const itemsArea: MockArea = { name: 'items', rpcs: {} };

export function knownItem(_id: string): boolean {
  return false;
}

/** Everything this account owns, each id once: Relics, what they stand for, starters and granted items. */
export function ownedItems(_owned: MockOwned): { id: string }[] {
  return [];
}

export function gates(_owned: MockOwned): HubGateView[] {
  return [];
}
