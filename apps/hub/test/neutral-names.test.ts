// No text the hub shows about the Archmage's Crown, the last boss or the Boss Gauntlet names a real person
// (docs/contracts/items-rewards.md §16). The playable characters keep their names.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { RELICS, RELIC_INFO } from '../src/core/relics';
import { STAFFS } from '../src/config';
import { gameInfo } from '../src/game-list';

const ROOT = new URL('../../../', import.meta.url);
const BINARY = /\.(png|jpe?g|webp|gif|ico|glb|ktx2|bin|woff2?|ttf|mp3|ogg|wav|wasm)$/;

/** As a player reads it: escapes and entities undone, every kind of apostrophe made plain. */
function readable(source: string): string {
  return source
    .replace(/&(?:amp|#0*38|#x0*26);/gi, '&')
    .replace(/\\u\{?0*(27|2019|2bc|60)\}?|\\x27|&(?:apos|rsquo|lsquo|#0*39|#x0*27|#0*8217|#x0*2019);|[’‘ʼ`]/gi, "'")
    .replace(/&nbsp;|&#0*160;|\u00a0|\s+/gi, ' ')
    .replace(/\\+(?=')/g, '');
}

const OLD = /Tinubu\W{0,3}s\s+Crown/i;
/** What the texts of §16 said, in any spelling. */
const TEXTS = [OLD, /defeat (?:Tinubu|Obama)/i, /Tinubu is waiting/i, /Beat Fat Head Dave at Tidebreak/i];

// The search finds the name however it is written.
for (const written of [
  "name: \"Tinubu's Crown\"", "line: 'Requires Tinubu\\'s Crown.'", '"goal": "Defeat Tinubu for Tinubu\'s Crown"',
  'Tinubu&#39;s Crown', 'Tinubu&#x27;s Crown', 'Tinubu&apos;s Crown', 'Tinubu&rsquo;s Crown', 'Tinubu&amp;#39;s Crown',
  'Tinubu’s Crown', 'Tinubu\\u2019s Crown', 'Tinubu\\u0027s Crown', 'Tinubu\\x27s Crown', 'Tinubu\\\\\'s Crown', "Tinubu's\n  Crown", "TINUBU'S CROWN", 'Tinubu&apos;s&nbsp;Crown',
]) assert.match(readable(written), OLD, written);
assert.doesNotMatch(readable("{ id: 'tinubu', label: 'Tinubu', blurb: 'The final crown.' } tinubu_crown"), OLD, 'the character and the id stay');

let read = 0;
for (const folder of ['apps/hub/src/', 'apps/hub/play/', 'registry/']) {
  for (const file of readdirSync(new URL(folder, ROOT), { recursive: true, withFileTypes: true })) {
    if (!file.isFile() || BINARY.test(file.name)) continue;
    const text = readable(readFileSync(`${file.parentPath}/${file.name}`, 'utf8'));
    for (const old of TEXTS) assert.doesNotMatch(text, old, `${file.parentPath}/${file.name}`);
    read += 1;
  }
}
assert.ok(read > 100, `${read} files read`);
assert.doesNotMatch(readable(readFileSync(new URL('README.md', ROOT), 'utf8')), OLD);

// The same words as the hub's catalog, for everything both of them name.
const { items } = JSON.parse(readFileSync(new URL('server/data/items.json', ROOT), 'utf8')) as { items: { id: string; name: string; howTo: string }[] };
const row = (id: string) => items.find((item) => item.id === id)!;
for (const { id, name } of RELICS) assert.equal(name, row(id).name);
assert.equal(RELIC_INFO.tinubu_crown.how, row('tinubu_crown').howTo);
assert.ok(RELIC_INFO.breakwater_coin.how.startsWith(row('breakwater_coin').howTo));
assert.ok(RELIC_INFO.tinubu_crown.unlock?.startsWith("Archmage's Crown aura"));
assert.equal(STAFFS.find((staff) => staff.id === 'fighter')?.line, "Requires Archmage's Crown.");
assert.equal(gameInfo('sproto')?.goal, "Beat the last boss of the Boss Gauntlet for the Archmage's Crown");

const menu = readFileSync(new URL('../src/menu.ts', import.meta.url), 'utf8');
assert.equal(menu.split('"Relic: Archmage\'s Crown"').length - 1, 2, 'two pets come with it');
assert.match(menu, /id: 'pet_presidential_sproto'.*win the second fight of the Boss Gauntlet/);

console.log(`neutral names ok (${read} files)`);
