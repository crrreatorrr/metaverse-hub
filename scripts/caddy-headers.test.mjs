// Serves a sample tree with deploy/Caddyfile and checks precompression,
// Cache-Control and the closed RPCs of the workers on both hosts. Needs a caddy binary: CADDY_BIN, or caddy on
// PATH. Without one it prints a skip line and exits 0, so `npm test` still
// runs on machines without Caddy. On GitHub (`CI`) that is a failure.
//
// The deploy file is used as is, except: the Cloudflare import is dropped,
// the origin-cert tls lines are dropped, the two site addresses become plain
// http on a local port, Nakama's address becomes a stand-in's, and /srv is
// pointed at a temp dir.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, request } from 'node:http';

import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const caddy = process.env.CADDY_BIN || 'caddy';

// Content-Security-Policy (checked without caddy too): both hosts import it, and it holds only
// directives the current pages already meet, so it cannot block a script, style or socket.
export const CSP = "frame-ancestors 'self'; base-uri 'self'; object-src 'none'";
{
  const text = readFileSync(join(root, 'deploy/Caddyfile'), 'utf8');
  assert.equal(text.split(`\t\tContent-Security-Policy "${CSP}"\n`).length - 1, 2, 'the apex and play hosts both send the CSP');
  assert.doesNotMatch(CSP, /script-src|default-src|connect-src|style-src/, 'no directive that could block game code');
  // XREPO-002: games exit to /hub/#from=<id> on the play host, which serves no hub. The play block
  // sends every /hub path to the apex, ahead of its final 404 handle.
  const play = text.slice(text.indexOf('play.{$DOMAIN} {'));
  const hubRedir = play.indexOf('\tredir /hub* https://{$DOMAIN}{uri} 308\n');
  assert.ok(hubRedir > 0, 'the play host redirects /hub* to the apex');
  assert.ok(hubRedir < play.indexOf('respond "play host" 404'), 'the /hub redirect comes before the play host 404');
  // account.mail_claim hands out reset links to whoever has the HTTP key, so no host may proxy it. Both
  // get the 404 from the snippet they share, and nothing outside it reaches Nakama. It has to be a path
  // matcher: a regexp, even with (?i), lets account.ma%C4%B0l_claim through, which Nakama takes.
  // The check worker's check.claim and check.done are closed the same way.
  const snippet = /^\(nakama_proxy\) \{\n([\s\S]*?)\n\}/m.exec(text)?.[1] ?? '';
  for (const [whose, path] of [['mail', 'account\\.mail_\\*'], ['check', 'check\\.\\*']]) {
    const closed = snippet.search(new RegExp(`^\\thandle /v2/rpc/${path} \\{\\n(\\t\\theader .*\\n)?\\t\\trespond 404\\n\\t\\}$`, 'm'));
    assert.ok(closed >= 0, `the ${whose} RPCs answer 404`);
    assert.ok(closed < snippet.indexOf('handle /v2* {'), `the 404 of the ${whose} RPCs comes before the /v2 proxy`);
  }
  assert.equal(text.split('\timport nakama_proxy\n').length - 1, 2, 'the apex and play hosts both import it');
  const proxies = (part) => part.match(/^\s*reverse_proxy /gm)?.length;
  assert.equal(proxies(text), proxies(snippet), 'no other block proxies to Nakama');
}

if (spawnSync(caddy, ['version'], { stdio: 'ignore' }).status !== 0) {
  assert.ok(!process.env.CI, 'no caddy binary (set CADDY_BIN): on GitHub this check must run');
  console.log('[caddy-headers] skipped: no caddy binary (set CADDY_BIN)');
  process.exit(0);
}

function freePort() {
  return new Promise((resolve) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

const tmp = mkdtempSync(join(tmpdir(), 'caddy-headers-'));
const srv = join(tmp, 'srv');

function put(rel, body, precompress = true) {
  const file = join(srv, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
  if (precompress) {
    writeFileSync(`${file}.br`, brotliCompressSync(Buffer.from(body)));
    writeFileSync(`${file}.gz`, gzipSync(Buffer.from(body)));
  }
}

const filler = 'x'.repeat(4096);
put('hub/current/hub/index.html', `<!doctype html>${filler}`);
put('hub/current/asset-manifest.json', `{"a":"${filler}"}`);
put('hub/current/assets/index-AbC123xy.js', `console.log(1);${filler}`);
put('hub/current/world/v2/pet.glb', `glTF${filler}`);
put('hub/current/world/basis/basis_transcoder.wasm', `\0asm${filler}`);
put('play/sproto-arcade/current/index.html', `<!doctype html>${filler}`);
put('play/sproto-arcade/current/asset-manifest.json', `{"a":"${filler}"}`);
put('play/sproto-arcade/current/assets/main-Df9_kQ2a.js', `console.log(2);${filler}`);
put('play/sproto-arcade/current/assets/boss-defeated.mp3', 'ID3', false);
put('play/sproto-arcade/current/assets/hero-sheet.png', 'PNG', false);
put('play/sproto-arcade/current/assets/sfx/boss-intro_01.mp3', 'ID3', false);
put('play/sproto-coop-battle/current/sprites/hero.png', 'PNG', false);
put('play/sproto-coop-battle/current/index.html', `<!doctype html>${filler}`);
put('play/hpos10i/current/index.Ab12cd.wasm', `\0asm${filler}`);
put('play/shared-assets/sproto/current/rigs/wizard.glb', `glTF${filler}`);
put('play/shared-assets/sproto/current/rigs/wizard-Ab3dE9xQ.glb', `glTF${filler}`);

// Stands in for Nakama and notes what reaches it.
const reached = [];
const nakama = createHttpServer((req, res) => {
  reached.push(req.url);
  req.resume();
  res.end('nakama');
});
await new Promise((resolve) => nakama.listen(0, '127.0.0.1', resolve));

const port = await freePort();
let cf = readFileSync(join(root, 'deploy/Caddyfile'), 'utf8');
cf = cf
  .replace(/^\s*import \/etc\/caddy\/cloudflare-proxies\.caddy\s*$/m, '')
  .replace(/^\s*tls \/etc\/caddy\/certs\/origin\.pem.*$/gm, '')
  .replace(/^\{\$DOMAIN\} \{/m, `http://hub.test:${port} {`)
  .replace(/^www\.\{\$DOMAIN\} \{/m, `http://www.hub.test:${port} {`)
  .replace(/^play\.\{\$DOMAIN\} \{/m, `http://play.hub.test:${port} {`)
  .replaceAll('127.0.0.1:7350', `127.0.0.1:${nakama.address().port}`)
  .replaceAll('/srv/', `${srv}/`);
cf = `{\n\tadmin off\n\tauto_https off\n}\n${cf.replace(/^\{\n[\s\S]*?\n\}\n/m, '')}`;
const cfPath = join(tmp, 'Caddyfile');
writeFileSync(cfPath, cf);

// {$DOMAIN} is still read in the redirects (www and the play host's /hub*), so give it the test apex.
const env = { ...process.env, DOMAIN: `hub.test:${port}` };
const validate = spawnSync(caddy, ['validate', '--config', cfPath, '--adapter', 'caddyfile'], { encoding: 'utf8', env });
assert.equal(validate.status, 0, validate.stderr);

const child = spawn(caddy, ['run', '--config', cfPath, '--adapter', 'caddyfile'], { stdio: ['ignore', 'ignore', 'pipe'], env });
let log = '';
child.stderr.on('data', (d) => { log += d; });

// fetch() drops a Host header, so use node:http.
function once(host, path, enc, method = 'GET', more = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers: { Host: `${host}:${port}`, 'Accept-Encoding': enc, ...more } }, (res) => {
      const parts = [];
      res.on('data', (part) => parts.push(part));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function get(host, path, enc = 'br, gzip') {
  for (let i = 0; i < 50; i++) {
    try {
      return await once(host, path, enc);
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw new Error(`caddy did not start\n${log}`);
}

// Every way to write the claim's address that Nakama 3.41 runs, or redirects to one it runs (tried
// against a real one). %C4%B0 is a capital I with a dot: Go lowercases it to a plain i.
const MAIL_RPCS = [
  '/v2/rpc/account.mail_claim',
  '/v2/rpc/account.mail_done?unwrap=true',
  '/v2/rpc/ACCOUNT.Mail_Claim',
  '/v2/rpc/account.ma%C4%B0l_claim',
  '/v2/rpc/account%2email_claim',
  '/v2/rpc/account%2Email%5Fclaim',
  '/v2/rpc/%61ccount.mail%5fclaim',
  '/v2/%72pc/account.mail_claim',
  '/%76%32/rpc/account.mail_claim',
  '/v2%2frpc%2Faccount.mail_claim',
  '//v2/rpc/account.mail_claim',
  '/v2//rpc///account.mail_claim',
  '/v2/rpc/%2faccount.mail_claim',
  '/v2/rpc/account.mail_claim/',
  '/v2/rpc/account.mail_claim/x/..',
  '/v2/./rpc/x/../account.mail_claim',
  '/v2/rpc/x/%2e%2e/account.mail_claim',
  '/ws/../v2/rpc/account.mail_claim',
  '/ws%2f..%2fv2/rpc/account.mail_claim',
];
// The same ways to write the check worker's two, for a rule of its own. %E2%84%AA is the Kelvin sign, which Go
// lowercases to a plain k.
const CHECK_RPCS = [
  '/v2/rpc/check.claim',
  '/v2/rpc/check.done?unwrap=true',
  '/v2/rpc/CHECK.Claim',
  '/v2/rpc/chec%E2%84%AA.done',
  '/v2/rpc/check.cla%C4%B0m',
  '/v2/rpc/check%2edone',
  '/v2/rpc/%63heck%2Eclaim',
  '/v2/%72pc/check.claim',
  '/%76%32/rpc/check.done',
  '/v2%2frpc%2Fcheck.claim',
  '//v2/rpc/check.claim',
  '/v2//rpc///check.done',
  '/v2/rpc/%2fcheck.claim',
  '/v2/rpc/check.claim/',
  '/v2/rpc/check.done/x/..',
  '/v2/./rpc/x/../check.claim',
  '/v2/rpc/x/%2e%2e/check.done',
  '/ws/../v2/rpc/check.claim',
  '/ws%2f..%2fv2/rpc/check.done',
];

const IMMUTABLE = 'public, max-age=31536000, immutable';
const cases = [
  // host, path, Content-Encoding, Cache-Control
  ['hub.test', '/hub/', 'br', 'no-cache'],
  ['hub.test', '/asset-manifest.json', 'br', 'no-cache'],
  ['hub.test', '/assets/index-AbC123xy.js', 'br', IMMUTABLE],
  ['hub.test', '/world/v2/pet.glb', 'br', 'public, max-age=3600, stale-while-revalidate=86400'],
  ['hub.test', '/world/basis/basis_transcoder.wasm', 'br', 'public, max-age=3600, stale-while-revalidate=86400'],
  ['play.hub.test', '/sproto-arcade/', 'br', 'no-cache'],
  ['play.hub.test', '/sproto-arcade/asset-manifest.json', 'br', 'no-cache'],
  ['play.hub.test', '/sproto-arcade/assets/main-Df9_kQ2a.js', 'br', IMMUTABLE],
  ['play.hub.test', '/sproto-arcade/assets/boss-defeated.mp3', null, 'public, max-age=300'],
  ['play.hub.test', '/sproto-arcade/assets/hero-sheet.png', null, 'public, max-age=300'],
  ['play.hub.test', '/sproto-coop-battle/sprites/hero.png?v=0123456789abcdef01234567', null, IMMUTABLE],
  ['play.hub.test', '/sproto-coop-battle/sprites/hero.png?v=nothex', null, 'public, max-age=300'],
  ['play.hub.test', '/sproto-coop-battle/index.html?v=0123456789abcdef01234567', 'br', 'no-cache'],
  ['play.hub.test', '/hpos10i/index.Ab12cd.wasm', 'br', IMMUTABLE],
  ['play.hub.test', '/shared-assets/sproto/rigs/wizard.glb', 'br', 'public, max-age=3600, stale-while-revalidate=86400'],
  ['play.hub.test', '/shared-assets/sproto/rigs/wizard-Ab3dE9xQ.glb', 'br', 'public, max-age=3600, stale-while-revalidate=86400'],
  ['play.hub.test', '/sproto-arcade/assets/sfx/boss-intro_01.mp3', null, 'public, max-age=3600, stale-while-revalidate=86400'],
];

let failed = 0;
try {
  for (const [host, path, enc, cc] of cases) {
    const res = await get(host, path);
    const got = { status: res.status, enc: res.headers['content-encoding'] ?? null, cc: res.headers['cache-control'] ?? null };
    const ok = got.status === 200 && got.enc === enc && got.cc === cc;
    if (!ok) failed++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${host}${path} -> ${JSON.stringify(got)}${ok ? '' : ` want enc=${enc} cc=${cc}`}`);
  }
  for (const [host, path] of [['hub.test', '/hub/'], ['play.hub.test', '/sproto-arcade/'], ['play.hub.test', '/hpos10i/index.Ab12cd.wasm']]) {
    const res = await get(host, path);
    const ok = res.headers['content-security-policy'] === CSP;
    if (!ok) failed++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${host}${path} csp -> ${res.headers['content-security-policy'] ?? null}`);
  }
  // XREPO-002: Return to Hub from a game page on the play host lands on the apex plaza.
  for (const [path, location] of [
    ['/hub/', `https://hub.test:${port}/hub/`],
    ['/hub', `https://hub.test:${port}/hub`],
    ['/hub/?realm=x', `https://hub.test:${port}/hub/?realm=x`],
  ]) {
    const res = await get('play.hub.test', path);
    const ok = res.status === 308 && res.headers.location === location;
    if (!ok) failed++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} play.hub.test${path} -> ${res.status} ${res.headers.location ?? null}${ok ? '' : ` want 308 ${location}`}`);
  }
  // The workers' RPCs stop at Caddy on both hosts, however they are written.
  for (const host of ['hub.test', 'play.hub.test']) {
    for (const path of [...MAIL_RPCS, ...CHECK_RPCS, ...['account.mail_claim', 'check.claim'].map((rpc) => `http://${host}:${port}/v2/rpc/${rpc}`)]) {
      for (const method of ['POST', 'GET']) {
        reached.length = 0;
        const res = await once(host, path, 'gzip', method);
        const ok = res.status === 404 && reached.length === 0;
        if (!ok) failed++;
        if (!ok || method === 'POST') console.log(`${ok ? 'ok  ' : 'FAIL'} ${method} ${host} ${path} -> ${res.status}${reached.length ? ', reached Nakama' : ''}`);
      }
    }
    // The page's own RPCs still get through.
    reached.length = 0;
    const res = await once(host, '/v2/rpc/account.reset_request?unwrap=true', 'gzip', 'POST');
    const ok = res.status === 200 && reached.length === 1;
    if (!ok) failed++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} POST ${host} /v2/rpc/account.reset_request -> ${res.status}${ok ? '' : ' want 200 from Nakama'}`);
  }
  // The second visit: a browser asks whether its copy is still good. 304 keeps the copy, while a 200 without
  // a body would replace the page with an empty one. One path for each file_server of the deploy file.
  for (const [host, path, file] of [
    ['hub.test', '/hub/', 'hub/current/hub/index.html'],
    ['hub.test', '/assets/index-AbC123xy.js', 'hub/current/assets/index-AbC123xy.js'],
    ['hub.test', '/world/v2/pet.glb', 'hub/current/world/v2/pet.glb'],
    ['play.hub.test', '/sproto-arcade/', 'play/sproto-arcade/current/index.html'],
    ['play.hub.test', '/shared-assets/sproto/rigs/wizard.glb', 'play/shared-assets/sproto/current/rigs/wizard.glb'],
  ]) {
    const whole = readFileSync(join(srv, file));
    for (const [enc, unpack] of [['br, gzip', brotliDecompressSync], ['gzip', gunzipSync], ['identity', (body) => body]]) {
      const check = (what, ok, res) => {
        if (!ok) failed++;
        console.log(`${ok ? 'ok  ' : 'FAIL'} ${host}${path} (${enc}) ${what} -> ${res.status}, ${res.body.length} bytes`);
      };
      const full = (res) => res.status === 200 && !res.headers['content-range'] && res.body.length > 0 && whole.equals(unpack(res.body));
      const first = await once(host, path, enc);
      check('first visit', full(first) && Boolean(first.headers.etag) && Boolean(first.headers['last-modified']), first);
      const same = await once(host, path, enc, 'GET', { 'If-None-Match': first.headers.etag });
      check('same copy by ETag', same.status === 304 && same.body.length === 0 && same.headers['cache-control'] === first.headers['cache-control'], same);
      const since = await once(host, path, enc, 'GET', { 'If-Modified-Since': first.headers['last-modified'] });
      check('same copy by date', since.status === 304 && since.body.length === 0, since);
      const old = await once(host, path, enc, 'GET', { 'If-None-Match': '"old"' });
      check('older copy', full(old), old);
    }
    // A media player asks for a piece and needs to hear which piece it got.
    const piece = await once(host, path, 'identity', 'GET', { Range: 'bytes=2-5' });
    const ok = piece.status === 206 && piece.headers['content-range'] === `bytes 2-5/${whole.length}` && whole.subarray(2, 6).equals(piece.body);
    if (!ok) failed++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${host}${path} piece -> ${piece.status} ${piece.headers['content-range'] ?? null}`);
  }
  const gz = await get('hub.test', '/world/v2/pet.glb', 'gzip');
  assert.equal(gz.headers['content-encoding'], 'gzip');
  assert.match(gz.headers.vary ?? '', /Accept-Encoding/i);
} finally {
  child.kill();
  nakama.close();
  rmSync(tmp, { recursive: true, force: true });
}
assert.equal(failed, 0, `${failed} header case(s) failed`);
console.log('[caddy-headers] ok');
