/**
 * The `duplication` job in ci.yml: adds up the result files of all parts and prints one report.
 *   npx tsx server/test/dup/merge.ts <dir with the DUP_RESULT files>
 * Fails if a test failed, a part has no result or two, or a test ran in two parts.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { PARTS, type PartResult } from './parts.ts';
import { report } from './suite.ts';

const dir = process.argv[2];
if (!dir) throw new Error('usage: merge.ts <dir>');
const results = readdirSync(dir).filter((name) => name.endsWith('.json')).sort()
  .map((name) => JSON.parse(readFileSync(path.join(dir, name), 'utf8')) as PartResult);

const problems: string[] = [];
for (const part of new Set([...Object.keys(PARTS), ...results.map((result) => result.part)])) {
  const found = results.filter((result) => result.part === part);
  if (!PARTS[part]) problems.push(`part ${part} is not in parts.ts`);
  else if (found.length !== 1) problems.push(`part ${part} has ${found.length} results, not 1`);
  for (const { seconds, outcomes } of found) console.log(`part ${part}: ${outcomes.length} tests, ${Math.round(seconds)} s`);
}

const ranIn = new Map<string, string>();
for (const { part, outcomes } of results) {
  for (const { category, name } of outcomes) {
    const test = `${category} ${name}`;
    const other = ranIn.get(test);
    if (other && other !== part) problems.push(`"${test}" ran in part ${other} and in part ${part}`);
    ranIn.set(test, part);
  }
}

const all = results.flatMap(({ part, outcomes }) => outcomes.map((outcome) => ({ ...outcome, detail: `see dup-part (${part})` })));
const failed = report(all);
const count = (status: string): number => all.filter((outcome) => outcome.status === status).length;
console.log(`\nAll parts: ${count('pass')} pass, ${count('fail')} fail, ${count('pending')} pending, ${count('expected-fail')} expected-fail`);
for (const problem of problems) console.error(`PROBLEM ${problem}`);
if (failed || problems.length || !count('pass')) process.exitCode = 1;
