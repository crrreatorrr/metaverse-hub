// The contract samples on the real server code and a real Postgres: one contract, played by the mock hub in
// packages/hub-sdk/test/contract.test.ts and by the server here.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { freshPg, keepOpen } from './rig';
import { difference, missingSeeds, play, type Sample } from './samples_kit';

/** The areas the server has: packages/hub-sdk/contract/<area>.json. An area adds itself when its server is there. */
const AREAS = ['core', 'identity'];
/** Samples of a listed area that show the hub as it is once another area's server is there. They are played, and must fail until then. */
const WAITING: Record<string, { area: string; why: string }> = {
  'a Relic is not in the list of items, and what comes with it is': { area: 'items', why: 'migration 0092 adds the three starter pets to game.owned_item_ids (items-rewards.md §3.2)' },
};

const folder = fileURLToPath(new URL('../../../packages/hub-sdk/contract/', import.meta.url));
const files = readdirSync(folder).filter((file) => file.endsWith('.json')).map((file) => file.slice(0, -5)).sort();
assert.deepEqual(AREAS.filter((area) => !files.includes(area)), [], 'an area without a file of samples');

// The check finds what it is for.
assert.equal(difference({ a: '*', b: [1], d: null }, { a: 0, b: [1], c: 2 }), null);
assert.equal(difference({ a: null }, { a: 1 }), 'answer.a is there');
assert.equal(difference({ b: [1] }, { b: [1, 2] }), 'answer.b is not a list of 1');

const fresh = freshPg('samples');
const kept = keepOpen(fresh);
const pg = { ...fresh, run: kept.run };
const failures: string[] = [];
const played: string[] = [];
const notRun: string[] = [];
for (const area of files) {
  const samples = JSON.parse(readFileSync(`${folder}${area}.json`, 'utf8')) as Sample[];
  if (!AREAS.includes(area)) {
    console.log(`  ${area}.json: ${samples.length} samples not played, the server has no "${area}" yet`);
    continue;
  }
  const names = new Set<string>();
  for (const sample of samples) {
    assert.ok(!names.has(sample.name), `${area}.json has two samples "${sample.name}"`);
    names.add(sample.name);
    const name = `${area}.json "${sample.name}"`;
    const [unknown] = missingSeeds(sample.given);
    if (unknown) {
      notRun.push(`${name}: samples_kit.ts has no line for ${unknown}`);
      continue;
    }
    let wrong: string | null;
    try {
      wrong = play(pg, sample);
    } catch (e) {
      wrong = String(e);
    }
    const waiting = WAITING[sample.name];
    if (waiting && !AREAS.includes(waiting.area)) {
      if (wrong) notRun.push(`${name}: ${waiting.why}`);
      else failures.push(`${name}: it works now, take it out of WAITING`);
    } else if (wrong) failures.push(`${name}: ${wrong}`);
  }
  played.push(`${area} ${samples.length}`);
}
await kept.close();
if (notRun.length) console.log(`  ${notRun.length} samples do not count here yet:\n    ${notRun.join('\n    ')}`);
assert.equal(failures.length, 0, `${failures.length} samples and the server disagree:\n  ${failures.join('\n  ')}`);
console.log(`pg contract samples ok (${played.join(', ')}; ${notRun.length} not counted)`);
