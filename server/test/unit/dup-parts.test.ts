// CI runs the duplication suite in parts (server/test/dup/parts.ts). Nothing may fall between them.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FLOWS } from '../dup/cases';
import { PARTS, inPart, type PartResult } from '../dup/parts';

const dup = resolve(dirname(fileURLToPath(import.meta.url)), '../dup');
const suite = readFileSync(join(dup, 'suite.ts'), 'utf8');
const main = suite.slice(suite.indexOf('export async function main('));
const names = Object.keys(PARTS);

// Every group in main, with the fault group as its flows, is in exactly one part, and the parts have nothing else.
const groups = [...main.matchAll(/selected\('([^']+)'\)/g)].map((match) => match[1]!);
assert.ok(groups.length > 20 && groups.includes('fault'), `read ${groups.length} groups from main in suite.ts`);
const flows = FLOWS.filter((flow) => flow.kind !== 'earn').map((flow) => `fault:${flow.id}`);
const expected = [...groups.filter((group) => group !== 'fault'), ...flows].sort();
const listed = Object.values(PARTS).flat().sort();
const twice = listed.filter((entry, i) => entry === listed[i - 1]);
assert.deepEqual(expected.filter((group) => !listed.includes(group)), [], 'suites in no part: add them to server/test/dup/parts.ts');
assert.deepEqual(listed.filter((entry) => !expected.includes(entry)), [], 'parts.ts names suites that suite.ts does not have');
assert.deepEqual(twice, [], 'suites in two parts');

// A suite file that main never calls is in no part either.
for (const file of readdirSync(dup).filter((name) => name.endsWith('.ts'))) {
  for (const [, run] of readFileSync(join(dup, file), 'utf8').matchAll(/^export async function (run[A-Z]\w*)\(/gm)) {
    assert.ok(main.includes(`await ${run}(`), `${file} exports ${run}, and main in suite.ts does not call it`);
  }
}

// While the suite runs, a group in no part stops it.
assert.equal(inPart('anything', ''), true, 'without DUP_PART everything runs');
assert.equal(names.filter((part) => inPart('migration', part)).length, 1);
assert.ok(names.filter((part) => inPart('fault', part)).length > 1);
assert.throws(() => inPart('new-suite', names[0]), /new-suite is in no part/);
assert.throws(() => inPart('migration', 'typo'), /DUP_PART=typo is not a part/);

// ci.yml starts every part.
const ci = readFileSync(resolve(dup, '../../../.github/workflows/ci.yml'), 'utf8');
assert.deepEqual(/^ +part: \[(.+)\]$/m.exec(ci.slice(ci.indexOf('\n  dup-part:')))?.[1]?.split(', '), names, 'the dup-part matrix in ci.yml');

// The merged report passes only with one good result from every part.
const require = createRequire(import.meta.url);
const tsx = join(dirname(require.resolve('tsx/package.json')), 'dist/cli.mjs');
const tmp = mkdtempSync(join(tmpdir(), 'dup-parts-'));
let runs = 0;
function merge(results: PartResult[]): { status: number | null; text: string } {
  const dir = join(tmp, String(runs += 1));
  mkdirSync(dir);
  results.forEach((result, i) => writeFileSync(join(dir, `${i}.json`), JSON.stringify(result)));
  const { DUP_ONLY: _only, DUP_PART: _part, ...env } = process.env;
  const done = spawnSync(process.execPath, [tsx, join(dup, 'merge.ts'), dir], {
    encoding: 'utf8', timeout: 30_000, env: { ...env, NAKAMA_HTTP_KEY: 'unit-placeholder-not-a-server-key' },
  });
  assert.ifError(done.error);
  return { status: done.status, text: done.stdout + done.stderr };
}
const good = names.map((part): PartResult => ({ part, seconds: 1, outcomes: [{ category: 'race', name: `test of ${part}`, status: 'pass' }] }));
try {
  const passed = merge(good);
  assert.equal(passed.status, 0, passed.text);
  assert.ok(passed.text.includes(`race: ${names.length} pass, 0 fail`), passed.text);
  assert.ok(passed.text.includes(`All parts: ${names.length} pass, 0 fail, 0 pending`), passed.text);
  const bad: [string, PartResult[], RegExp][] = [
    ['no result from a part', good.slice(1), /part 1 has 0 results/],
    ['two results from a part', [...good, good[0]!], /part 1 has 2 results/],
    ['an unknown part', [...good, { ...good[0]!, part: 'all' }], /part all is not in parts\.ts/],
    ['a test in two parts', [{ ...good[0]!, outcomes: good[1]!.outcomes }, ...good.slice(1)], /"race test of 2" ran in part 1 and in part 2/],
    ['a failed test', [{ ...good[0]!, outcomes: [{ category: 'race', name: 'broken', status: 'fail' }] }, ...good.slice(1)], /race broken: see dup-part \(1\)/],
    ['no tests', names.map((part) => ({ part, seconds: 1, outcomes: [] })), /All parts: 0 pass/],
  ];
  for (const [what, results, says] of bad) {
    const refused = merge(results);
    assert.equal(refused.status, 1, `${what}: ${refused.text}`);
    assert.match(refused.text, says, what);
  }
} finally {
  rmSync(tmp, { recursive: true });
}
console.log(`duplication parts ok (${expected.length} suites in ${names.length} parts)`);
