// Generated from registry/games.json by `npm run registry`. Do not edit.
import type { GameId } from '@metaverse/hub-sdk';

declare global {
  interface ImportMetaEnv {
    readonly VITE_GAME_URL_HPOS10I?: string;
    readonly VITE_GAME_URL_NOBU?: string;
    readonly VITE_GAME_URL_PEOPLES_BITCOIN?: string;
    readonly VITE_GAME_URL_SPROTO_DUEL?: string;
    readonly VITE_GAME_URL_SPROTO_FIGHTER?: string;
    readonly VITE_GAME_URL_SPROTO_ARCADE?: string;
    readonly VITE_GAME_URL_SPROTO_COOP_BATTLE?: string;
    readonly VITE_GAME_URL_SPROTO_OPEN_WORLD?: string;
    readonly VITE_GAME_URL_SPROTO_RACER?: string;
  }
}

/** Page overrides of this build. Each read is written out: Vite replaces them one by one when it builds. */
export function gameUrlEnv(): Record<GameId, string | undefined> {
  return {
    'hpos10i': import.meta.env.VITE_GAME_URL_HPOS10I,
    'nobu': import.meta.env.VITE_GAME_URL_NOBU,
    'peoples-bitcoin': import.meta.env.VITE_GAME_URL_PEOPLES_BITCOIN,
    'sproto': import.meta.env.VITE_GAME_URL_SPROTO_DUEL,
    'sproto-fighter': import.meta.env.VITE_GAME_URL_SPROTO_FIGHTER,
    'sproto-arcade': import.meta.env.VITE_GAME_URL_SPROTO_ARCADE,
    'sproto-coop-battle': import.meta.env.VITE_GAME_URL_SPROTO_COOP_BATTLE,
    'sproto-open-world': import.meta.env.VITE_GAME_URL_SPROTO_OPEN_WORLD,
    'sproto-racer': import.meta.env.VITE_GAME_URL_SPROTO_RACER,
  };
}
