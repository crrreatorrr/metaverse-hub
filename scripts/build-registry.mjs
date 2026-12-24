#!/usr/bin/env node
// Writes what each consumer needs from registry/games.json (docs/CONTRACTS.md section 4).
//
//   npm run registry         # rewrite the generated files, then the SDK pin
//   npm run registry:check   # fail when one is stale; runs in `npm test`
//
// Generated files carry .gen. in their name. In a file that is otherwise written by hand, the
// generated part sits between "# >>> games" and "# <<< games" (or the HTML comment form).
// Never edit either by hand, and never merge them by hand: rerun the command.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { envName, loadRegistry } from './registry.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const NOTE = 'Generated from registry/games.json by `npm run registry`. Do not edit.';

const ts = (value) => `'${String(value).replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
const js = (value) => JSON.stringify(value);

/** `hpos10i_act_time` → `Hpos10iActTime`, the key in the SDK's BoardId. */
function boardKey(id) {
  return id.split('_').map((part) => part[0].toUpperCase() + part.slice(1)).join('');
}

function serverFile({ games }) {
  const rows = games.map((game) => `    { id: ${js(game.id)}, live: ${game.status === 'live'}, wallet: ${game.wallet}, mature: ${game.mature === true}, seats: ${game.seats ?? 0}, trust: ${js(game.trust ?? 'none')}, relic: ${js(game.relic ?? '')}, prefix: ${js(game.feedbackPrefix ?? '')} },`);
  const boards = games.flatMap((game) => game.boards.map((board) => `    { id: ${js(board.id)}, game: ${js(game.id)}, live: ${board.status !== 'retired'}, mode: ${js(board.mode ?? '')}, server: ${board.writer !== 'client'}, feedsMeta: ${board.feedsMeta === true} },`));
  return `// ${NOTE}
// Data only: the lookups are in game_registry.ts.
namespace GameRegistry {
  export var GAMES: Game[] = [
${rows.join('\n')}
  ];

  /** Every board but \`meta\`, which belongs to no game (leaderboard.ts). */
  export var BOARDS: Board[] = [
${boards.join('\n')}
  ];
}
`;
}

function sdkFile({ games }) {
  const live = games.filter((game) => game.status === 'live');
  const boards = live.flatMap((game) => game.boards).filter((board) => board.sdk);
  return `// ${NOTE}
// Ids only, one per line, and no display names: HPOS10I scans its vendored copy for other games' names.
import type { RelicId } from './types';

/** Game ids stored on the server and used in \`/hub#from=<game>\` and \`play/<game>\`. */
export const GAME_IDS = [
${live.map((game) => `  ${ts(game.id)},`).join('\n')}
] as const;

/** The type is written out: the built types then name no game a second time. */
export const GAME_RELICS: Readonly<Partial<Record<(typeof GAME_IDS)[number], RelicId>>> = {
${live.filter((game) => game.relic).map((game) => `  ${ts(game.id)}: ${ts(game.relic)},`).join('\n')}
};

/**
 * Nakama leaderboard ids. Sort direction matches the architecture:
 * times are ascending best, XP and meta are set, Sproto wins increment.
 */
export const BoardId = {
${boards.map((board) => `  ${boardKey(board.id)}: ${ts(board.id)},`).join('\n')}
  Meta: 'meta',
} as const;

export const BOARD_ORDER = {
${boards.map((board) => `  ${board.id}: ${ts(board.mode)},`).join('\n')}
  meta: 'desc',
} as const;
`;
}

function hubFile({ games }) {
  const live = games.filter((game) => game.status === 'live');
  const rows = live.map((game) => {
    const { menu } = game;
    return `  {
    id: ${ts(game.id)},
    name: ${ts(game.name)},
    shortName: ${ts(game.shortName ?? game.name)},
    slug: ${ts(game.slug)},
    env: ${ts(`VITE_GAME_URL_${envName(game.slug)}`)},
    entry: ${ts(game.entry)},
    mature: ${game.mature},
    order: ${menu.order},
    blurb: ${ts(menu.blurb)},${menu.cabinetBlurb ? `\n    cabinetBlurb: ${ts(menu.cabinetBlurb)},` : ''}
    where: ${ts(menu.where)},
    goal: ${ts(menu.goal)},
    color: ${ts(menu.color)},${menu.boardTab ? `\n    boardTab: ${ts(menu.boardTab)},` : ''}
  },`;
  });
  return `// ${NOTE}
import type { GameId } from '@metaverse/hub-sdk';

/** The build variable that overrides a game's page. */
export type GameUrlEnv =
${live.map((game) => `  | 'VITE_GAME_URL_${envName(game.slug)}'`).join('\n')};

export interface LiveGame {
  id: GameId;
  /** Shown to players. */
  name: string;
  /** For tight places: the Bar board title and the feedback admin. */
  shortName: string;
  /** Path segment under \`/play/\` and on \`play.<domain>\`. */
  slug: string;
  env: GameUrlEnv;
  /** \`ring\` is a plaza portal. \`cabinet\` is a choice in the Bar's arcade machine and has no ring. */
  entry: 'ring' | 'cabinet';
  /** 18+: the plaza asks once before launching. */
  mature: boolean;
  /** Place in the Games tab, among the rings and in the cabinet picker. */
  order: number;
  /** One line under the name. */
  blurb: string;
  /** The Bar picker's line. Absent: \`blurb\`. */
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
${rows.join('\n')}
];

/** Every Ticket wallet, in the server's order. A retired game's wallet stays. */
export const WALLETS = [
${games.filter((game) => game.wallet).map((game) => `  { id: ${ts(game.id)}, label: ${ts(game.name)} },`).join('\n')}
] as const;
`;
}

function hubEnvFile({ games }) {
  const live = games.filter((game) => game.status === 'live');
  return `// ${NOTE}
import type { GameId } from '@metaverse/hub-sdk';

declare global {
  interface ImportMetaEnv {
${live.map((game) => `    readonly VITE_GAME_URL_${envName(game.slug)}?: string;`).join('\n')}
  }
}

/** Page overrides of this build. Each read is written out: Vite replaces them one by one when it builds. */
export function gameUrlEnv(): Record<GameId, string | undefined> {
  return {
${live.map((game) => `    ${ts(game.id)}: import.meta.env.VITE_GAME_URL_${envName(game.slug)},`).join('\n')}
  };
}
`;
}

function deployFile({ games }) {
  const live = games.filter((game) => game.status === 'live');
  return `# shellcheck shell=bash
# ${NOTE}
# Sourced by lib.sh.

# Page paths on play.<domain>, and folders under /srv/play.
GAME_SLUGS=(
${live.map((game) => `  ${game.slug}`).join('\n')}
)

# Cross-Origin-Opener-Policy switches in deploy/.env (not Sproto Coop Battle).
GAME_COOP_KEYS=(
${live.map((game) => `  GAME_COOP_${envName(game.slug)}`).join('\n')}
)
`;
}

const link = (game) => `[${game.source.repo}](https://github.com/${game.source.repo})`;

/** Generated files, whole. */
const FILES = {
  'server/modules/src/game_registry.gen.ts': serverFile,
  'packages/hub-sdk/src/registry.gen.ts': sdkFile,
  'apps/hub/src/registry.gen.ts': hubFile,
  'apps/hub/src/game-url-env.gen.ts': hubEnvFile,
  'deploy/scripts/games.gen.sh': deployFile,
};

/** Generated parts of files written by hand: marker name → lines. */
const BLOCKS = {
  'deploy/Caddyfile': {
    'game redirects': (live) => live.map((game) => `\tredir /${game.slug} /${game.slug}/ 308`),
    'game pages': (live) => live.map((game) => `\timport game ${game.slug} {$GAME_COOP_${envName(game.slug)}:0} ${game.slug.replaceAll('-', '_')}`),
  },
  'deploy/.env.example': {
    games: (live) => live.map((game) => `GAME_COOP_${envName(game.slug)}=0`),
  },
  'README.md': {
    games: (live) => [
      '| Game | Id | Slug | Entered from | Repo |',
      '| --- | --- | --- | --- | --- |',
      ...live.map((game) => `| ${game.name}${game.mature ? ' (18+)' : ''} | \`${game.id}\` | \`${game.slug}\` | ${game.entry === 'ring' ? 'plaza ring' : 'Bar arcade cabinet'} | ${link(game)} |`),
    ],
  },
  // The feedback checker finds each game's local folder here: the repo's name, without a trailing dot.
  // Indented, because the table is inside a list item.
  'docs/feedback-check.md': {
    games: (live) => [
      '  | game | repo |',
      '  |---|---|',
      '  | `hub` | `metaverse-hub` |',
      ...live.map((game) => `  | \`${game.id}\` | \`${game.source.repo.split('/')[1].replace(/\.$/, '')}\` |`),
    ],
  },
  'deploy/README.md': {
    games: (live) => [
      '| Public URL | Directory | Nakama game id in this repo |',
      '| --- | --- | --- |',
      ...live.map((game) => `| \`https://play.<domain>/${game.slug}/\` | \`/srv/play/${game.slug}/current\` | \`${game.id}\` |`),
    ],
  },
};

/** Replaces the lines between a marker pair, keeping the markers and their indentation. */
export function fillBlock(text, name, lines, file) {
  const html = file.endsWith('.md');
  const open = html ? `<!-- >>> ${name} (npm run registry) -->` : `# >>> ${name} (npm run registry)`;
  const close = html ? `<!-- <<< ${name} -->` : `# <<< ${name}`;
  const at = text.indexOf(open);
  const from = text.indexOf('\n', at) + 1;
  const end = text.indexOf(close, from);
  if (at < 0 || end < 0) throw new Error(`${file}: no "${open}" … "${close}" block`);
  const to = text.lastIndexOf('\n', end) + 1;
  return `${text.slice(0, from)}${lines.join('\n')}\n${text.slice(to)}`;
}

/** Facts that stored rows and live links depend on. Recorded once in permanent.txt, then never dropped. */
export function permanentFacts({ games }) {
  return games.flatMap((game) => [
    `id ${game.id}`,
    ...(game.slug ? [`slug ${game.id} ${game.slug}`] : []),
    ...(game.wallet ? [`wallet ${game.id}`] : []),
    ...(game.relic ? [`relic ${game.id} ${game.relic}`] : []),
    ...(game.feedbackPrefix ? [`feedback ${game.id} ${game.feedbackPrefix}`] : []),
    ...game.boards.map((board) => `board ${game.id} ${board.id}`),
  ]);
}

/** Every output as path → text. `read` returns a file's current text, or '' when it does not exist. */
export function render(registry, read) {
  const out = {};
  for (const [file, make] of Object.entries(FILES)) out[file] = make(registry);
  const live = registry.games.filter((game) => game.status === 'live');
  for (const [file, blocks] of Object.entries(BLOCKS)) {
    let text = read(file);
    for (const [name, lines] of Object.entries(blocks)) text = fillBlock(text, name, lines(live), file);
    out[file] = text;
  }

  const recorded = read('registry/permanent.txt').split('\n').filter((line) => line && !line.startsWith('#'));
  const facts = permanentFacts(registry);
  const retired = registry.games.filter((game) => game.status === 'retired').map((game) => game.id);
  // A retired game has no page and takes no feedback, but its old links and notes keep the name.
  const kept = (line) => /^(slug|feedback) /.test(line) && retired.includes(line.split(' ')[1]);
  const lost = recorded.filter((line) => !facts.includes(line) && !kept(line));
  if (lost.length) {
    throw new Error(`registry/games.json dropped or changed something permanent:\n  ${lost.join('\n  ')}\nStored rows and live links use these. Retire a game with "status": "retired" instead.`);
  }
  const lines = [...recorded, ...facts.filter((line) => !recorded.includes(line))];
  // `#from=` accepts an id or a slug, so a retired game's slug is no other game's id either.
  const owner = new Map();
  for (const line of lines) {
    const [kind, id, value = id] = line.split(' ');
    const key = `${kind === 'slug' ? 'id' : kind} ${value}`;
    if (owner.has(key) && owner.get(key) !== id) throw new Error(`registry/games.json: ${id}: ${kind} ${value} already belongs to ${owner.get(key)} (registry/permanent.txt)`);
    owner.set(key, id);
  }
  out['registry/permanent.txt'] = `# Ids and names that stored rows and live links depend on. \`npm run registry\` adds lines; nothing removes them.\n${lines.join('\n')}\n`;
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const mode = process.argv[2];
  if (mode !== '--write' && mode !== '--check') {
    console.error('usage: node scripts/build-registry.mjs --write | --check');
    process.exit(2);
  }
  const read = (file) => (existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : '');
  let files;
  try {
    files = render(loadRegistry(), read);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
  const stale = Object.keys(files).filter((file) => read(file) !== files[file]);
  if (mode === '--write') {
    for (const file of stale) writeFileSync(join(root, file), files[file]);
    console.log(stale.length ? `registry: wrote ${stale.join(', ')}` : 'registry: nothing to write');
  } else if (stale.length) {
    console.error(`registry: stale: ${stale.join(', ')}\nRun \`npm run registry\` and commit the result.`);
    process.exit(1);
  } else {
    console.log(`registry ok (${files['registry/permanent.txt'].split('\n').filter((line) => line.startsWith('id ')).length} games, ${Object.keys(files).length} files)`);
  }
}
