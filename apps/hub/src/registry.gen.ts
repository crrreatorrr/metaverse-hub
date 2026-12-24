// Generated from registry/games.json by `npm run registry`. Do not edit.
import type { GameId } from '@metaverse/hub-sdk';

/** The build variable that overrides a game's page. */
export type GameUrlEnv =
  | 'VITE_GAME_URL_HPOS10I'
  | 'VITE_GAME_URL_NOBU'
  | 'VITE_GAME_URL_PEOPLES_BITCOIN'
  | 'VITE_GAME_URL_SPROTO_DUEL'
  | 'VITE_GAME_URL_SPROTO_FIGHTER'
  | 'VITE_GAME_URL_SPROTO_ARCADE'
  | 'VITE_GAME_URL_SPROTO_COOP_BATTLE'
  | 'VITE_GAME_URL_SPROTO_OPEN_WORLD'
  | 'VITE_GAME_URL_SPROTO_RACER';

export interface LiveGame {
  id: GameId;
  /** Shown to players. */
  name: string;
  /** For tight places: the Bar board title and the feedback admin. */
  shortName: string;
  /** Path segment under `/play/` and on `play.<domain>`. */
  slug: string;
  env: GameUrlEnv;
  /** `ring` is a plaza portal. `cabinet` is a choice in the Bar's arcade machine and has no ring. */
  entry: 'ring' | 'cabinet';
  /** 18+: the plaza asks once before launching. */
  mature: boolean;
  /** Place in the Games tab, among the rings and in the cabinet picker. */
  order: number;
  /** One line under the name. */
  blurb: string;
  /** The Bar picker's line. Absent: `blurb`. */
  cabinetBlurb?: string;
  /** Where the scenic route is. */
  where: string;
  goal: string;
  color: string;
  /** Button text on the Bar's Verse board. Absent: no tab. */
  boardTab?: string;
}

/** Every game a player can enter, in registry order. */
export const LIVE_GAMES: readonly LiveGame[] = [
  {
    id: 'hpos10i',
    name: 'HPOS10I',
    shortName: 'HPOS10I',
    slug: 'hpos10i',
    env: 'VITE_GAME_URL_HPOS10I',
    entry: 'ring',
    mature: false,
    order: 1,
    blurb: 'Momentum platformer · beat your act time',
    where: 'North gate',
    goal: 'Clear Retro Rush Hills, act 1, for the HPOS10I Core',
    color: '#39ff6a',
    boardTab: 'HPOS10I',
  },
  {
    id: 'nobu',
    name: 'NOBU: Saviour Dog',
    shortName: 'NOBU',
    slug: 'nobu',
    env: 'VITE_GAME_URL_NOBU',
    entry: 'ring',
    mature: false,
    order: 2,
    blurb: '3D platformer · time trials on every level',
    where: 'The Kennel gate',
    goal: 'Defeat Cone for Cone\'s Tip',
    color: '#ff8a1f',
    boardTab: 'NOBU',
  },
  {
    id: 'peoples-bitcoin',
    name: 'The People\'s Bitcoin',
    shortName: 'People\'s Bitcoin',
    slug: 'peoples-bitcoin',
    env: 'VITE_GAME_URL_PEOPLES_BITCOIN',
    entry: 'ring',
    mature: true,
    order: 3,
    blurb: '18+ satire · online worlds, quests and a Ticket shop',
    where: 'The White House gate',
    goal: 'Finish the tutorial quest for the Genesis Block Shard',
    color: '#ffc233',
    boardTab: 'Bitcoin',
  },
  {
    id: 'sproto',
    name: 'Sproto Duel',
    shortName: 'Sproto Duel',
    slug: 'sproto-duel',
    env: 'VITE_GAME_URL_SPROTO_DUEL',
    entry: 'ring',
    mature: false,
    order: 4,
    blurb: 'Wizard duels · story bosses and online 1v1',
    where: 'The Castle gate',
    goal: 'Beat the last boss of the Boss Gauntlet for the Archmage\'s Crown',
    color: '#7b5cff',
    boardTab: 'Sproto',
  },
  {
    id: 'sproto-fighter',
    name: 'Sproto Fighter',
    shortName: 'Sproto Fighter',
    slug: 'sproto-fighter',
    env: 'VITE_GAME_URL_SPROTO_FIGHTER',
    entry: 'cabinet',
    mature: false,
    order: 8,
    blurb: 'Story mode and online 1v1 duels',
    where: 'Bar cabinet',
    goal: 'Win the first Story fight (Yannix) for the Tidebreaker Belt',
    color: '#ff3d6e',
  },
  {
    id: 'sproto-arcade',
    name: 'Sproto Arcade',
    shortName: 'Sproto Arcade',
    slug: 'sproto-arcade',
    env: 'VITE_GAME_URL_SPROTO_ARCADE',
    entry: 'cabinet',
    mature: false,
    order: 7,
    blurb: 'The Long Way Home · twelve giant bosses',
    cabinetBlurb: 'The Long Way Home · twelve giant bosses, a rooftop chase and the code shaft',
    where: 'Bar cabinet',
    goal: 'Beat Fat Head Dave for the Breakwater Coin',
    color: '#ffcc59',
  },
  {
    id: 'sproto-coop-battle',
    name: 'Sproto Coop Battle',
    shortName: 'Sproto Coop Battle',
    slug: 'sproto-coop-battle',
    env: 'VITE_GAME_URL_SPROTO_COOP_BATTLE',
    entry: 'cabinet',
    mature: false,
    order: 9,
    blurb: 'Up to four players across thirteen stages',
    where: 'Bar cabinet',
    goal: 'Clear stage 1 for the Marina Anchor',
    color: '#5ee0ff',
  },
  {
    id: 'sproto-open-world',
    name: 'Sproto Open World',
    shortName: 'Sproto Open World',
    slug: 'sproto-open-world',
    env: 'VITE_GAME_URL_SPROTO_OPEN_WORLD',
    entry: 'ring',
    mature: false,
    order: 5,
    blurb: 'Action RPG & shooter · 6 regions, 9 guns, 10 dungeons and 1v1 PvP',
    where: 'Plaza ring in front of the Bar',
    goal: 'Explore all 6 regions, master all 4 classes, clear L01–L10 and duel in 1v1 PvP',
    color: '#a6ff4d',
  },
  {
    id: 'sproto-racer',
    name: 'Sproto Racer',
    shortName: 'Sproto Racer',
    slug: 'sproto-racer',
    env: 'VITE_GAME_URL_SPROTO_RACER',
    entry: 'ring',
    mature: false,
    order: 6,
    blurb: 'Kart racer · nine circuits, Quick Race and Time Trial',
    where: 'Plaza ring by Sproutvale',
    goal: 'Set a Time Trial on all nine circuits',
    color: '#19d3c5',
  },
];

/** Every Ticket wallet, in the server's order. A retired game's wallet stays. */
export const WALLETS = [
  { id: 'hpos10i', label: 'HPOS10I' },
  { id: 'nobu', label: 'NOBU: Saviour Dog' },
  { id: 'peoples-bitcoin', label: 'The People\'s Bitcoin' },
  { id: 'sproto', label: 'Sproto Duel' },
  { id: 'sproto-fighter', label: 'Sproto Fighter' },
  { id: 'sproto-arcade', label: 'Sproto Arcade' },
  { id: 'sproto-shooter', label: 'Sproto Shooter' },
  { id: 'sproto-coop-battle', label: 'Sproto Coop Battle' },
] as const;
