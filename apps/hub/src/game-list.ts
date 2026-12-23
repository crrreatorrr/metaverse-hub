import { RELIC_BY_GAME, type GameId, type RelicId } from '@metaverse/hub-sdk';
import { LIVE_GAMES } from './registry.gen';

/**
 * Every game, for the menu's Games tab, the return card and the 18+ confirm (plan items D3, D4,
 * D5). The texts, colours and order are in registry/games.json, like the plaza's rings and cabinet.
 */
export interface GameInfo {
  id: GameId;
  label: string;
  /** One line under the name. */
  blurb: string;
  /** Where the scenic route is. */
  where: string;
  color: string;
  /** What earns this game's Relic, as a goal: "Defeat Cone for Cone's Tip". A game with no Relic names its own aim. */
  goal: string;
  /** 18+ satire: the plaza asks once before launching. */
  mature?: boolean;
}

export const GAME_LIST: readonly GameInfo[] = [...LIVE_GAMES]
  .sort((a, b) => a.order - b.order)
  .map(({ id, name, blurb, where, color, goal, mature }) => ({ id, label: name, blurb, where, color, goal, ...(mature && { mature }) }));

export function gameInfo(id: GameId): GameInfo | undefined {
  return GAME_LIST.find((game) => game.id === id);
}

export function relicOfGame(id: GameId): RelicId | undefined {
  return RELIC_BY_GAME[id];
}

const COUNT_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];

function countWord(n: number): string {
  return COUNT_WORDS[n] ?? String(n);
}

/** The first-visit card's opening line, counted from the list so a new game cannot leave it stale. */
export function guideLede(): string {
  const withRelic = GAME_LIST.filter((game) => relicOfGame(game.id)).length;
  return `${countWord(GAME_LIST.length)} games live here. ${countWord(withRelic)} of them give a Relic.`;
}

// ---------- Last game played (per browser), so Esc then Enter launches it again.

export const LAST_GAME_KEY = 'hub:last-game';

export function parseLastGame(stored: string | null): GameId | null {
  return GAME_LIST.find((game) => game.id === stored)?.id ?? null;
}

// ---------- 18+ confirm (D5)

export const MATURE_OK_KEY = 'hub:mature-ok';
export const MATURE_QUESTION = '18+ satire. Enter?';

/** True when this launch must ask first: the game is marked mature and this browser has not said yes. */
export function needsMatureConfirm(game: { mature?: boolean } | undefined, stored: string | null): boolean {
  return Boolean(game?.mature) && stored !== '1';
}
