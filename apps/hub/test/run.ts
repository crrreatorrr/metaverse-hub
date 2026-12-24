// npm test entry for the plaza: runs every *.test.ts in this folder, so a new test needs no line in
// package.json. Each file is its own process and none of them share files or ports, so a few run side
// by side. The output of a file is printed in one piece, in the order of the names.
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const tsxCli = join(dirname(createRequire(import.meta.url).resolve('tsx/package.json')), 'dist/cli.mjs');
const SIDE_BY_SIDE = Math.min(4, availableParallelism());

// Names on the command line pick files: `tsx apps/hub/test/run.ts signin reset`.
const only = process.argv.slice(2);
const files = readdirSync(here)
  .filter((name) => name.endsWith('.test.ts') && (!only.length || only.some((part) => name.includes(part))))
  .sort();
if (!files.length) {
  console.error('No plaza tests found');
  process.exit(1);
}

function run(file: string): Promise<{ ok: boolean; output: string }> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [tsxCli, join(here, file)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (text: string) => { output += text; });
    child.on('error', (error) => done({ ok: false, output: `${output}${error}\n` }));
    // `code` is null when a signal ended it.
    child.on('close', (code) => done({ ok: code === 0, output }));
  });
}

const results = files.map(() => null as Promise<{ ok: boolean; output: string }> | null);
let next = 0;
async function lane(): Promise<void> {
  while (next < files.length) {
    const at = next++;
    results[at] = run(files[at]!);
    await results[at];
  }
}
await Promise.all(Array.from({ length: SIDE_BY_SIDE }, lane));

const failed: string[] = [];
for (const [at, file] of files.entries()) {
  const { ok, output } = await results[at]!;
  process.stdout.write(output);
  if (!ok) failed.push(file);
}
for (const file of failed) console.error(`FAILED apps/hub/test/${file}`);
if (failed.length) {
  console.error(`${failed.length} of ${files.length} plaza test files failed`);
  process.exit(1);
}
console.log(`plaza tests ok (${files.length} files)`);
