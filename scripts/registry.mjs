// Loads and checks registry/games.json, the one list of games. Node code that needs the list
// imports this; everything else reads a file written by scripts/build-registry.mjs.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const REGISTRY = new URL('../registry/', import.meta.url);

/** The JSON Schema keywords games.schema.json uses. An unknown keyword throws, so none is ignored. */
const KEYWORDS = new Set(['$schema', 'title', 'description', 'definitions', '$ref', 'type', 'const', 'enum', 'pattern', 'minimum', 'required', 'properties', 'additionalProperties', 'items', 'oneOf']);

function typeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (Number.isInteger(value)) return 'integer';
  return typeof value;
}

/** Problems with `value` against `schema`, as "path: message" lines. */
function problems(value, schema, root, path) {
  for (const key of Object.keys(schema)) if (!KEYWORDS.has(key)) throw new Error(`games.schema.json: unsupported keyword ${key}`);
  if (schema.$ref) return problems(value, root.definitions[schema.$ref.replace('#/definitions/', '')], root, path);
  if (schema.oneOf) {
    // Report the branch that fits best, so a bad colour does not read as "not a retired game".
    const branches = schema.oneOf.map((branch) => problems(value, branch, root, path));
    return branches.reduce((best, next) => (next.length < best.length ? next : best));
  }
  const out = [];
  if (schema.type && typeOf(value) !== schema.type) return [`${path}: expected ${schema.type}, got ${typeOf(value)}`];
  if ('const' in schema && value !== schema.const) out.push(`${path}: must be ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.includes(value)) out.push(`${path}: must be one of ${schema.enum.join(', ')}`);
  if (schema.pattern && !new RegExp(schema.pattern, 'u').test(value)) out.push(`${path}: ${JSON.stringify(value)} does not match ${schema.pattern}`);
  if ('minimum' in schema && value < schema.minimum) out.push(`${path}: must be at least ${schema.minimum}`);
  if (schema.items) value.forEach((item, i) => out.push(...problems(item, schema.items, root, `${path}[${item?.id ?? i}]`)));
  for (const key of schema.required ?? []) if (!Object.hasOwn(value, key)) out.push(`${path}: missing ${key}`);
  if (schema.properties) {
    for (const [key, item] of Object.entries(value)) {
      if (Object.hasOwn(schema.properties, key)) out.push(...problems(item, schema.properties[key], root, `${path}.${key}`));
      else if (schema.additionalProperties === false) out.push(`${path}: unknown field ${key}`);
    }
  }
  return out;
}

/** Names a game may not take: the hub's own session surface, page paths and feedback prefix. */
const RESERVED_IDS = ['hub', 'v2', 'ws', 'shared-assets', 'play', 'realm', 'admin', 'world', 'assets'];

function crossChecks(games) {
  const out = [];
  const live = games.filter((game) => game.status === 'live');
  const unique = (label, values) => {
    const seen = new Set();
    for (const value of values) {
      if (seen.has(value)) out.push(`${label} ${value} is used twice`);
      seen.add(value);
    }
  };
  unique('id', games.map((game) => game.id));
  unique('slug', live.map((game) => game.slug));
  unique('feedbackPrefix', ['HUB', ...live.map((game) => game.feedbackPrefix)]);
  unique('relic', games.flatMap((game) => game.relic ?? []));
  unique('board', ['meta', ...games.flatMap((game) => game.boards.map((board) => board.id))]);
  unique('menu.order', live.map((game) => game.menu.order));
  unique('online.match', live.flatMap((game) => game.online?.match ?? []));
  for (const game of games) {
    if (RESERVED_IDS.includes(game.id) || RESERVED_IDS.includes(game.slug)) out.push(`${game.id}: id or slug is reserved by the hub`);
    if (game.status === 'retired' && game.wallet && !game.name) out.push(`${game.id}: a retired game with a wallet needs a name`);
  }
  for (const game of live) {
    // `#from=` accepts an id or a slug, so one game's slug must never be another game's id.
    if (games.some((other) => other !== game && other.id === game.slug)) out.push(`${game.id}: slug ${game.slug} is another game's id`);
    if ((game.seats > 1) !== (game.online !== null)) out.push(`${game.id}: seats above 1 and "online" go together`);
    if (game.online && Boolean(game.online.create) !== Boolean(game.online.join)) out.push(`${game.id}: online.create and online.join go together`);
  }
  return out;
}

/** Throws with every problem when the registry is not valid. */
export function checkRegistry(data, schema = JSON.parse(readFileSync(new URL('games.schema.json', REGISTRY), 'utf8'))) {
  let found = problems(data, schema, schema, 'registry');
  if (!found.length) found = crossChecks(data.games);
  if (found.length) throw new Error(`registry/games.json is not valid:\n  ${found.join('\n  ')}`);
}

/** `sproto-duel` → `SPROTO_DUEL`, the tail of VITE_GAME_URL_* and GAME_COOP_*. */
export function envName(slug) {
  return slug.toUpperCase().replaceAll('-', '_');
}

/** Every game, retired ones included, in registry order. */
export function loadRegistry() {
  const data = JSON.parse(readFileSync(new URL('games.json', REGISTRY), 'utf8'));
  checkRegistry(data);
  return data;
}

/** The games a player can enter, in registry order. */
export function liveGames() {
  return loadRegistry().games.filter((game) => game.status === 'live');
}

export const registryDir = fileURLToPath(REGISTRY);
