// These are the values stored rows and live links depend on, copied from the lists each file kept
// by hand before registry/games.json. Never edit a line to make this pass; append when a game is added.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BOARD_IDS, BoardId, GAME_IDS, RELIC_BY_GAME } from '@metaverse/hub-sdk';
import { BOARD_ORDER } from '../../../packages/hub-sdk/src/registry.gen';
import { GAME_LABEL } from '../src/admin/notes';
import { GAME_LIST } from '../src/game-list';
import { GAME_URLS } from '../src/games';
import { BOARD_TABS } from '../src/leaderboards';
import { ARCADE_GAMES, PORTALS } from '../src/realms/plaza/config';
import { LIVE_GAMES } from '../src/registry.gen';
import { parseReturnGame } from '../src/travel';
import { CABINET_ANSWER } from '../src/v2/sprotel-lines';
import { WALLET_GAMES } from '../src/wallet';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

// ---------- SDK (packages/hub-sdk/src/types.ts, createHubSdk.ts)

assert.deepEqual(GAME_IDS, [
  'hpos10i',
  'nobu',
  'peoples-bitcoin',
  'sproto',
  'sproto-fighter',
  'sproto-arcade',
  'sproto-coop-battle',
  'sproto-open-world',
  'sproto-racer',
]);

assert.deepEqual(RELIC_BY_GAME, {
  hpos10i: 'hpos10i_core',
  'peoples-bitcoin': 'genesis_shard',
  nobu: 'cones_tip',
  sproto: 'tinubu_crown',
  'sproto-fighter': 'tidebreaker_belt',
  'sproto-arcade': 'breakwater_coin',
  'sproto-coop-battle': 'marina_anchor',
});

assert.deepEqual(Object.entries(BoardId), [
  ['Hpos10iActTime', 'hpos10i_act_time'],
  ['NobuTrialTime', 'nobu_trial_time'],
  ['PbTotalXp', 'pb_total_xp'],
  ['SprotoWins', 'sproto_wins'],
  ['Meta', 'meta'],
]);

assert.deepEqual(BOARD_IDS, ['hpos10i_act_time', 'nobu_trial_time', 'pb_total_xp', 'sproto_wins', 'meta']);

// Was BOARD_MODE: asc-best, asc-best, desc-set, desc-incr, desc-set.
assert.deepEqual(BOARD_ORDER, {
  hpos10i_act_time: 'asc',
  nobu_trial_time: 'asc',
  pb_total_xp: 'desc',
  sproto_wins: 'incr',
  meta: 'desc',
});

// ---------- Pages and links (games.ts, vite.config.ts, core/shell.ts, travel.ts)

/** The same rows were in vite.config.ts as PLAY_GAMES (slug and env). */
const URLS = [
  { id: 'hpos10i', slug: 'hpos10i', env: 'VITE_GAME_URL_HPOS10I', entry: 'ring' },
  { id: 'nobu', slug: 'nobu', env: 'VITE_GAME_URL_NOBU', entry: 'ring' },
  { id: 'peoples-bitcoin', slug: 'peoples-bitcoin', env: 'VITE_GAME_URL_PEOPLES_BITCOIN', entry: 'ring' },
  { id: 'sproto', slug: 'sproto-duel', env: 'VITE_GAME_URL_SPROTO_DUEL', entry: 'ring' },
  { id: 'sproto-fighter', slug: 'sproto-fighter', env: 'VITE_GAME_URL_SPROTO_FIGHTER', entry: 'cabinet' },
  { id: 'sproto-arcade', slug: 'sproto-arcade', env: 'VITE_GAME_URL_SPROTO_ARCADE', entry: 'cabinet' },
  { id: 'sproto-coop-battle', slug: 'sproto-coop-battle', env: 'VITE_GAME_URL_SPROTO_COOP_BATTLE', entry: 'cabinet' },
  { id: 'sproto-open-world', slug: 'sproto-open-world', env: 'VITE_GAME_URL_SPROTO_OPEN_WORLD', entry: 'ring' },
  { id: 'sproto-racer', slug: 'sproto-racer', env: 'VITE_GAME_URL_SPROTO_RACER', entry: 'ring' },
];
assert.deepEqual(GAME_URLS, URLS);
assert.deepEqual(LIVE_GAMES.map(({ slug, env }) => ({ slug, env })), URLS.map(({ slug, env }) => ({ slug, env })));

// Every page override reaches the shell. Read as text: import.meta.env only exists in a Vite build.
{
  const file = read('../src/game-url-env.gen.ts');
  const reads = [...file.matchAll(/'([^']+)': import\.meta\.env\.(\w+),/g)].map((match) => [match[1], match[2]]);
  assert.deepEqual(reads, URLS.map(({ id, env }) => [id, env]));
  assert.deepEqual([...file.matchAll(/readonly (\w+)\?: string;/g)].map((match) => match[1]), URLS.map(({ env }) => env));
  assert.match(read('../src/core/shell.ts'), /overrides: gameUrlEnv\(\),/);
}

for (const { id, slug } of URLS) {
  assert.equal(parseReturnGame(`#from=${id}`), id);
  assert.equal(parseReturnGame(`#from=${slug}`), id);
}
for (const from of ['vcoin', 'sproto-shooter', 'hub', 'constructor']) assert.equal(parseReturnGame(`#from=${from}`), null, from);

// ---------- Menu, wallet and admin (game-list.ts, wallet.ts, admin/main.ts)

assert.deepEqual(GAME_LIST, [
  { id: 'hpos10i', label: 'HPOS10I', blurb: 'Momentum platformer · beat your act time', where: 'North gate', color: '#39ff6a', goal: 'Clear Retro Rush Hills, act 1, for the HPOS10I Core' },
  { id: 'nobu', label: 'NOBU: Saviour Dog', blurb: '3D platformer · time trials on every level', where: 'The Kennel gate', color: '#ff8a1f', goal: "Defeat Cone for Cone's Tip" },
  { id: 'peoples-bitcoin', label: "The People's Bitcoin", blurb: '18+ satire · online worlds, quests and a Ticket shop', where: 'The White House gate', color: '#ffc233', goal: 'Finish the tutorial quest for the Genesis Block Shard', mature: true },
  { id: 'sproto', label: 'Sproto Duel', blurb: 'Wizard duels · story bosses and online 1v1', where: 'The Castle gate', color: '#7b5cff', goal: "Beat the last boss of the Boss Gauntlet for the Archmage's Crown" },
  { id: 'sproto-open-world', label: 'Sproto Open World', blurb: 'Action RPG & shooter · 6 regions, 9 guns, 10 dungeons and 1v1 PvP', where: 'Plaza ring in front of the Bar', color: '#a6ff4d', goal: 'Explore all 6 regions, master all 4 classes, clear L01–L10 and duel in 1v1 PvP' },
  { id: 'sproto-racer', label: 'Sproto Racer', blurb: 'Kart racer · nine circuits, Quick Race and Time Trial', where: 'Plaza ring by Sproutvale', color: '#19d3c5', goal: 'Set a Time Trial on all nine circuits' },
  { id: 'sproto-arcade', label: 'Sproto Arcade', blurb: 'The Long Way Home · twelve giant bosses', where: 'Bar cabinet', color: '#ffcc59', goal: 'Beat Fat Head Dave for the Breakwater Coin' },
  { id: 'sproto-fighter', label: 'Sproto Fighter', blurb: 'Story mode and online 1v1 duels', where: 'Bar cabinet', color: '#ff3d6e', goal: 'Win the first Story fight (Yannix) for the Tidebreaker Belt' },
  { id: 'sproto-coop-battle', label: 'Sproto Coop Battle', blurb: 'Up to four players across thirteen stages', where: 'Bar cabinet', color: '#5ee0ff', goal: 'Clear stage 1 for the Marina Anchor' },
]);

assert.deepEqual(WALLET_GAMES, [
  { id: 'hpos10i', label: 'HPOS10I' },
  { id: 'nobu', label: 'NOBU: Saviour Dog' },
  { id: 'peoples-bitcoin', label: "The People's Bitcoin" },
  { id: 'sproto', label: 'Sproto Duel' },
  { id: 'sproto-fighter', label: 'Sproto Fighter' },
  { id: 'sproto-arcade', label: 'Sproto Arcade' },
  { id: 'sproto-shooter', label: 'Sproto Shooter' },
  { id: 'sproto-coop-battle', label: 'Sproto Coop Battle' },
]);

assert.deepEqual(Object.entries(GAME_LABEL), [
  ['hub', 'Hub'],
  ['hpos10i', 'HPOS10I'],
  ['nobu', 'NOBU'],
  ['peoples-bitcoin', "People's Bitcoin"],
  ['sproto', 'Sproto Duel'],
  ['sproto-fighter', 'Sproto Fighter'],
  ['sproto-arcade', 'Sproto Arcade'],
  ['sproto-coop-battle', 'Sproto Coop Battle'],
  ['sproto-open-world', 'Sproto Open World'],
  ['sproto-racer', 'Sproto Racer'],
]);

// ---------- Plaza (realms/plaza/config.ts, content.ts, hub/index.html)

assert.deepEqual(PORTALS, [
  { distance: 96, triggerRadius: 2.4, id: 'hpos10i', label: 'HPOS10I', place: 'Green Hill Zone', angle: 0, color: '#39ff6a' },
  { distance: 96, triggerRadius: 2.4, id: 'nobu', label: 'NOBU: Saviour Dog', place: 'The Kennel', angle: 2.5132741228718345, color: '#ff8a1f' },
  { distance: 96, triggerRadius: 2.4, id: 'peoples-bitcoin', label: "The People's Bitcoin", place: 'The White House', angle: -1.2566370614359172, color: '#ffc233', mature: true },
  { distance: 96, triggerRadius: 2.4, id: 'sproto', label: 'Sproto Duel', place: 'The Castle', angle: -2.5132741228718345, color: '#7b5cff' },
  { distance: 96, triggerRadius: 2.4, id: 'sproto-open-world', label: 'Sproto Open World', place: 'Sproutvale', angle: 1.1524703947692505, color: '#a6ff4d' },
  { distance: 96, triggerRadius: 2.4, id: 'sproto-racer', label: 'Sproto Racer', place: 'The Paddock', angle: 1.048303728102584, color: '#19d3c5' },
]);

assert.deepEqual(ARCADE_GAMES, [
  { id: 'sproto-arcade', label: 'Sproto Arcade', place: 'The Bar arcade', color: '#ffcc59', blurb: 'The Long Way Home · twelve giant bosses, a rooftop chase and the code shaft' },
  { id: 'sproto-fighter', label: 'Sproto Fighter', place: 'The Bar arcade', color: '#ff3d6e', blurb: 'Story mode and online 1v1 duels' },
  { id: 'sproto-coop-battle', label: 'Sproto Coop Battle', place: 'The Bar arcade', color: '#5ee0ff', blurb: 'Up to four players across thirteen stages' },
]);

assert.deepEqual(BOARD_TABS, [
  { id: 'hpos10i', text: 'HPOS10I', title: 'HPOS10I' },
  { id: 'nobu', text: 'NOBU', title: 'NOBU' },
  { id: 'peoples-bitcoin', text: 'Bitcoin', title: "PEOPLE'S BITCOIN" },
  { id: 'sproto', text: 'Sproto', title: 'SPROTO DUEL' },
  { id: 'total', text: 'Total', title: 'TOTAL' },
]);

// ---------- What a new game still needs by hand

const noRing = LIVE_GAMES.filter((game) => game.entry === 'ring' && !PORTALS.some((portal) => portal.id === game.id));
assert.deepEqual(noRing.map((game) => game.id), [], 'ring games with no place in RING_PLACES (realms/plaza/config.ts), so no ring');
for (const game of ARCADE_GAMES) assert.ok(CABINET_ANSWER.includes(game.label), `${game.label} is missing from what Sprotel says about the cabinet (CABINET_ANSWER)`);
const readmeIds = /^Game ids: (.*)\.$/m.exec(read('../../../packages/hub-sdk/README.md'));
assert.deepEqual([...(readmeIds?.[1] ?? '').matchAll(/`([^`]+)`/g)].map((match) => match[1]), [...GAME_IDS], "the SDK README's game ids");

console.log(`registry ok (${LIVE_GAMES.length} games)`);
