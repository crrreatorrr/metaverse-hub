// The load scripts must reach no server but the one that was named (scripts/load/target.ts). coop-bots.ts
// and coop-acceptance.ts send their requests through server/test/dup/harness.ts, so it follows no redirect.
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const reached: string[] = [];
const listen = async (server: http.Server): Promise<string> => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
const elsewhere = http.createServer((req, res) => {
  reached.push(`${req.method} ${req.url!.split('?')[0]}`);
  res.setHeader('content-type', 'application/json').end('{"token":"e30.e30.x"}');
});
const elsewhereUrl = await listen(elsewhere);
const named = http.createServer((req, res) => {
  req.resume();
  res.writeHead(307, { location: elsewhereUrl + req.url }).end();
});

// The harness reads both when it loads.
process.env.NAKAMA_URL = await listen(named);
process.env.NAKAMA_HTTP_KEY = 'made-up';
const harness = await import('../dup/harness');
const refused = async (what: string, run: () => Promise<unknown>): Promise<void> => {
  await assert.rejects(run, /fetch failed/, what);
  assert.deepEqual(reached, [], `${what} went to another server`);
};
await refused('call', () => harness.call('healthcheck', {}));
await refused('authenticate', () => harness.authenticate('made-up-device'));
await refused('authenticateCustom', () => harness.authenticateCustom('t:made-up', 'nobu'));

// waitReady asks again for two minutes, so its login request is checked in the source: every fetch says it.
const { readFileSync } = await import('node:fs');
const source = readFileSync(new URL('../dup/harness.ts', import.meta.url), 'utf8');
const calls = source.split('await fetch(').slice(1);
assert.ok(calls.length >= 4);
for (const text of calls) assert.match(text.slice(0, text.indexOf('});')), /redirect: 'error'/);

named.close();
elsewhere.close();
console.log('load redirect ok');
