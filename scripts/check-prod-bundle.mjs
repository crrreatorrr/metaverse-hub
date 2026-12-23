// Checks a production build: node scripts/check-prod-bundle.mjs [folder]
// Without a folder: the hub's own build. With one: a game's published folder, for the mock hub only.
// fetch-game-web.mjs checks each game it fetches. On the server, deploy/scripts/check-dist-secrets.sh does it.
import { gzipSync } from 'node:zlib';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** The mock hub's address (`MOCK_HUB_URL`). It stays in the code however the build shortens names. */
const MOCK_HUB = 'https://hub.test/';

/** The scripts, styles and pages in a build. Throws when there are none: that is the wrong folder. */
function pageFiles(root) {
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(m?js|cjs|css|html)$/.test(name)) files.push(path);
    }
  };
  walk(root);
  if (!files.length) throw new Error(`No scripts or pages in ${root}. Is it the folder that is published?`);
  return files;
}

/** Throws when the mock hub is in the build in `root`. Returns the files it read. */
export function checkNoMockHub(root) {
  const files = pageFiles(root);
  const found = files.find((file) => readFileSync(file, 'utf8').includes(MOCK_HUB));
  if (found) throw new Error(`The mock hub is in ${found}. It is for tests and local play only.`);
  return files;
}

function checkHub(root) {
  const files = checkNoMockHub(root);
  const banned = [/__hub\b/, /__nobu\b/, /__duel\b/];
  let jsBytes = 0;
  const chunks = [];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    if (file.endsWith('.js')) {
      jsBytes += Buffer.byteLength(text);
      chunks.push(text);
    }
    for (const pattern of banned) {
      if (pattern.test(text)) throw new Error(`Debug global ${pattern} found in ${file}`);
    }
  }
  const gzipBytes = gzipSync(Buffer.from(chunks.join('\n'))).length;
  console.log(`hub js ${jsBytes} bytes, gzip ${gzipBytes} bytes, files ${files.length}`);
  if (gzipBytes > 800_000) throw new Error('Hub bundle is larger than the M0 download budget');
  console.log('production bundle has no debug globals');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const game = process.argv[2];
  try {
    if (game) console.log(`no mock hub in ${checkNoMockHub(resolve(game)).length} files`);
    else checkHub(fileURLToPath(new URL('../apps/hub/dist', import.meta.url)));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
