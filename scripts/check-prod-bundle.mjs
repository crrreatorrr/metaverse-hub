// Checks a production build: node scripts/check-prod-bundle.mjs [folder]
// Without a folder: the hub's own build. With one: a game's published folder, for the mock hub only.
import { gzipSync } from 'node:zlib';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const game = process.argv[2];
const root = game ? resolve(game) : fileURLToPath(new URL('../apps/hub/dist', import.meta.url));
const files = [];

function walk(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else if (/\.(m?js|cjs|css|html)$/.test(name)) files.push(path);
  }
}

walk(root);
if (!files.length) {
  console.error(`No scripts or pages in ${root}. Is it the folder that is published?`);
  process.exit(1);
}
/** The mock hub's address (`MOCK_HUB_URL`). It stays in the code however the build shortens names. */
const mockHub = 'https://hub.test/';
const banned = game ? [] : [/__hub\b/, /__nobu\b/, /__duel\b/];
let jsBytes = 0;
const chunks = [];
for (const file of files) {
  const text = readFileSync(file, 'utf8');
  if (file.endsWith('.js')) {
    jsBytes += Buffer.byteLength(text);
    chunks.push(text);
  }
  if (text.includes(mockHub)) {
    console.error(`The mock hub is in ${file}. It is for tests and local play only.`);
    process.exit(1);
  }
  for (const pattern of banned) {
    if (pattern.test(text)) {
      console.error(`Debug global ${pattern} found in ${file}`);
      process.exit(1);
    }
  }
}

if (game) {
  console.log(`no mock hub in ${files.length} files`);
  process.exit(0);
}
const gzipBytes = gzipSync(Buffer.from(chunks.join('\n'))).length;
console.log(`hub js ${jsBytes} bytes, gzip ${gzipBytes} bytes, files ${files.length}`);
if (gzipBytes > 800_000) {
  console.error('Hub bundle is larger than the M0 download budget');
  process.exit(1);
}
console.log('production bundle has no debug globals');
