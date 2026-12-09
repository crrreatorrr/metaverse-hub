// Append vendored runtime libraries to the compiled module. Nakama loads one
// file (build/index.js); each vendor file defines a global the module uses.
// Every vendor/*.js is appended in alphabetical order (Contract C3), e.g.
//   vendor/coop-sim.js    Sproto Coop Battle simulation and banked protocol
//                          (generated in Sproto-Coop-Battle. by
//                          scripts/build-server-sim.mjs)
//   vendor/sproto-sim.js  Sproto Fighter simulation for verifying online matches
//                          (generated in the Sproto-Fighter repo by
//                          scripts/build-sim-bundle.mjs --out <this path>)
//   vendor/pb-sim.js      People's Bitcoin world simulation (PB repo). Its zod
//                          globals are kept off globalThis (see pbZodGlobals).
// Vendor bundles must do no heavy work at load: every match VM evaluates the whole file.
import { appendFileSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * pb-sim.js loads on the first world, after Nakama has frozen the global. Its bundled zod
 * keeps __zod_globalConfig and __zod_globalRegistry on globalThis, so the first pb.worlds
 * call threw "Cannot add property __zod_globalConfig, object is not extensible". Those
 * accesses go to a holder made inside load() instead, which is created after the freeze
 * and stays writable (zod's config() assigns into it).
 */
function pbZodGlobals(source) {
  const load = 'function load() {';
  const access = /globalThis(\)?\.__zod_)/g;
  const count = source.match(access)?.length ?? 0;
  if (source.split(load).length !== 2 || count === 0) {
    throw new Error('pb-sim.js no longer has the lazy load() and zod globals the loader rewrites');
  }
  return `\n${source.replace(load, `${load}\nvar __pbZodGlobals = {};`).replace(access, '__pbZodGlobals$1')}`;
}

export function vendorChunk(name, source) {
  if (name === 'pb-sim.js') return pbZodGlobals(source);
  return `\n${source}`;
}

const dir = dirname(fileURLToPath(import.meta.url));
const invoked = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invoked) {
  const names = readdirSync(join(dir, 'vendor')).filter((name) => name.endsWith('.js')).sort();
  for (const name of names) {
    appendFileSync(join(dir, 'build/index.js'), vendorChunk(name, readFileSync(join(dir, 'vendor', name), 'utf8')));
  }
}
