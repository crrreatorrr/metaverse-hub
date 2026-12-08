// Runs scripts/check-vendored-sims.test.mjs, so `npm test` collects it through this
// directory's glob. Once the root package.json lists
// `node scripts/check-vendored-sims.test.mjs`, delete this file.
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
execFileSync(process.execPath, [resolve(root, 'scripts/check-vendored-sims.test.mjs')], { stdio: 'inherit' });
