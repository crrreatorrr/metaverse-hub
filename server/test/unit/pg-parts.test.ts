// CI runs the Postgres suite in parts (server/test/pg/parts.ts). Nothing may fall between them.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { filesOfPart } from '../pg/parts';

const pg = resolve(dirname(fileURLToPath(import.meta.url)), '../pg');
const files = readdirSync(pg).filter((name) => name.endsWith('.test.ts')).sort();
assert.ok(files.length > 30, `read ${files.length} files`);
assert.deepEqual(filesOfPart(files, undefined), files, 'without PG_PART everything runs');
assert.deepEqual(filesOfPart(files, ''), files);

// The job in ci.yml starts parts 1 to n and tells each of them n, so that every file runs once.
const ci = readFileSync(resolve(pg, '../../../.github/workflows/ci.yml'), 'utf8');
const job = ci.slice(ci.indexOf('\n  economy-pg:'), ci.indexOf('\n  dup-part:'));
const parts = /^ +part: \[(.+)\]$/m.exec(job)?.[1]?.split(', ') ?? [];
assert.ok(parts.length > 1, 'the economy-pg matrix in ci.yml');
assert.deepEqual(parts, parts.map((_, i) => String(i + 1)));
assert.match(job, /^ +PG_PART: \$\{\{ matrix\.part \}\}\/\$\{\{ strategy\.job-total \}\}$/m);
assert.match(job, /^ +HUB_PG_REQUIRED: '1'$/m);
assert.deepEqual(parts.flatMap((part) => filesOfPart(files, `${part}/${parts.length}`)).sort(), files);

// A part that is no part stops the run, as does one that would run nothing.
for (const wrong of ['4/3', '0/3', '2', '1/0', 'a/b', '1/3 ', '-1/3']) assert.throws(() => filesOfPart(files, wrong), /is not a part/, wrong);
assert.throws(() => filesOfPart(['a.test.ts'], '2/2'), /has no file/);
console.log('pg parts ok');
