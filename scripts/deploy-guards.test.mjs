// check-env.sh rejects an `export PUBLIC_LAUNCH=1` line, and check-dist-secrets.sh
// still refuses dev credential literals and live keys while allowing the login
// field name "password". check-nakama-drain.sh refuses a restart when a hard
// match is open unless --allow-open is passed. No script runs without games.gen.sh.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function hex() {
  return randomBytes(24).toString('hex');
}

function validEnv(extra = '') {
  const keys = {
    DOMAIN: 'example.test',
    POSTGRES_PASSWORD: hex(),
    NAKAMA_SERVER_KEY: hex(),
    NAKAMA_HTTP_KEY: hex(),
    NAKAMA_SESSION_ENCRYPTION_KEY: hex(),
    NAKAMA_REFRESH_ENCRYPTION_KEY: hex(),
    NAKAMA_CONSOLE_PASSWORD: hex(),
    NAKAMA_CONSOLE_SIGNING_KEY: hex(),
    TICKET_HMAC_KEY: hex(),
    RECOVERY_PEPPER: hex(),
  };
  const body = Object.entries(keys).map(([name, value]) => `${name}=${value}`).join('\n');
  return { keys, text: `${body}\n${extra}` };
}

function deployTree(envText) {
  const tmp = mkdtempSync(join(tmpdir(), 'deploy-guards-'));
  const scripts = join(tmp, 'deploy', 'scripts');
  mkdirSync(scripts, { recursive: true });
  cpSync(join(root, 'deploy/scripts/lib.sh'), join(scripts, 'lib.sh'));
  cpSync(join(root, 'deploy/scripts/games.gen.sh'), join(scripts, 'games.gen.sh'));
  cpSync(join(root, 'deploy/scripts/check-env.sh'), join(scripts, 'check-env.sh'));
  cpSync(join(root, 'deploy/scripts/check-dist-secrets.sh'), join(scripts, 'check-dist-secrets.sh'));
  cpSync(join(root, 'deploy/scripts/check-nakama-drain.sh'), join(scripts, 'check-nakama-drain.sh'));
  chmodSync(join(scripts, 'check-env.sh'), 0o755);
  chmodSync(join(scripts, 'check-dist-secrets.sh'), 0o755);
  chmodSync(join(scripts, 'check-nakama-drain.sh'), 0o755);
  writeFileSync(join(tmp, 'deploy', '.env'), envText, { mode: 0o600 });
  return { tmp, scripts };
}

function run(script, args, envText, extraEnv = {}) {
  const box = deployTree(envText);
  const res = spawnSync('bash', [join(box.scripts, script), ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...extraEnv },
  });
  rmSync(box.tmp, { recursive: true, force: true });
  return res;
}

const plain = validEnv();
const ok = run('check-env.sh', [], plain.text);
assert.equal(ok.status, 0, ok.stderr);
assert.match(ok.stdout, /deploy\/\.env ok/);

const exported = run('check-env.sh', [], validEnv('export PUBLIC_LAUNCH=1\n').text);
assert.notEqual(exported.status, 0, exported.stdout);
assert.match(exported.stderr, /PUBLIC_LAUNCH/);

const bare = run('check-env.sh', [], validEnv('PUBLIC_LAUNCH=1\n').text);
assert.notEqual(bare.status, 0);
assert.match(bare.stderr, /PUBLIC_LAUNCH/);

const comment = run('check-env.sh', [], validEnv('# export PUBLIC_LAUNCH=1\n').text);
assert.equal(comment.status, 0, comment.stderr);

// lib.sh without its list of games stops the script. It never goes on with an empty list.
{
  const box = deployTree(plain.text);
  rmSync(join(box.scripts, 'games.gen.sh'));
  const res = spawnSync('bash', [join(box.scripts, 'check-env.sh')], { encoding: 'utf8' });
  rmSync(box.tmp, { recursive: true, force: true });
  assert.notEqual(res.status, 0, res.stdout);
  assert.match(res.stderr, /games\.gen\.sh: No such file/);
  assert.equal(res.stdout, '');
}

// Every game's COOP switch is checked, the last one included.
for (const key of ['GAME_COOP_HPOS10I', 'GAME_COOP_SPROTO_RACER']) {
  const bad = run('check-env.sh', [], validEnv(`${key}=yes\n`).text);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, new RegExp(`^${key} must be 0 or 1$`, 'm'));
}

function distCase(files, envText) {
  const box = deployTree(envText);
  const dist = join(box.tmp, 'dist');
  mkdirSync(dist, { recursive: true });
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(dist, name), body);
  }
  const res = spawnSync('bash', [join(box.scripts, 'check-dist-secrets.sh'), dist], { encoding: 'utf8' });
  rmSync(box.tmp, { recursive: true, force: true });
  return res;
}

const ui = distCase({
  'index.html': '<input type="password" autocomplete="current-password">Enter a password. changeme is a word.',
  'login.js': 'field:"password"; hint:"Use at least 8 characters."',
}, plain.text);
assert.equal(ui.status, 0, ui.stderr);

const devKey = distCase({ 'app.js': 'serverKey:"defaultkey"' }, plain.text);
assert.notEqual(devKey.status, 0);
assert.match(devKey.stderr, /defaultkey/);

const pem = distCase({ 'oops.txt': '-----BEGIN PRIVATE KEY-----\nabc\n' }, plain.text);
assert.notEqual(pem.status, 0);
assert.match(pem.stderr, /PRIVATE_KEY/);

const leaked = distCase({ 'bundle.js': `key=${plain.keys.NAKAMA_HTTP_KEY}` }, plain.text);
assert.notEqual(leaked.status, 0);
assert.match(leaked.stderr, /NAKAMA_HTTP_KEY/);

// A game built on the SDK's mock hub is not published. deploy-game.sh runs this check before it copies.
const [, mockHub] = /MOCK_HUB_URL = '([^']+)'/.exec(readFileSync(join(root, 'packages/hub-sdk/src/mock/hub.ts'), 'utf8'));
const mocked = distCase({ 'app.js': `const hub="${mockHub}"` }, plain.text);
assert.notEqual(mocked.status, 0);
assert.match(mocked.stderr, /app\.js: MOCK_HUB/);

function drain(hard, args = [], http = 200, curlExit = 0) {
  const { keys, text } = validEnv();
  const box = deployTree(text);
  const bin = join(box.tmp, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'curl'), `#!/usr/bin/env bash
out=""
prev=""
for a in "$@"; do
  case "$prev" in -o) out="$a" ;; esac
  prev="$a"
done
cfg="$(cat)"
printf '%s' "$cfg" | grep -q '${keys.NAKAMA_HTTP_KEY}' || { echo missing key >&2; exit 2; }
printf '%s' '{"hard":${hard}}' > "$out"
printf '%s' '${http}'
exit ${curlExit}
`);
  chmodSync(join(bin, 'curl'), 0o755);
  const res = spawnSync('bash', [join(box.scripts, 'check-nakama-drain.sh'), ...args], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  });
  rmSync(box.tmp, { recursive: true, force: true });
  return res;
}

const clear = drain(0);
assert.equal(clear.status, 0, clear.stderr);
assert.match(clear.stdout, /drain ok/);

const live = drain(3);
assert.notEqual(live.status, 0);
assert.match(live.stderr, /hard matches=3/);

const forced = drain(3, ['--allow-open']);
assert.equal(forced.status, 0, forced.stderr);
assert.match(forced.stderr, /override/);

const unread = drain(0, [], 404);
assert.notEqual(unread.status, 0);
assert.match(unread.stderr, /could not read live matches/);

const unreadOverride = drain(0, ['--allow-open'], 404);
assert.equal(unreadOverride.status, 0, unreadOverride.stderr);
assert.match(unreadOverride.stderr, /override/);

// HUB-03: nothing listens on the port (curl exits 7 and prints 000). Only a rollback may go on.
const down = drain('', [], '000', 7);
assert.notEqual(down.status, 0, 'a normal deploy still refuses');
assert.match(down.stderr, /--allow-open/, 'and names the way out');
const downRollback = drain('', ['--allow-unreachable'], '000', 7);
assert.equal(downRollback.status, 0, downRollback.stderr);
assert.match(downRollback.stderr, /connection refused/);
// Any other failure (28 timeout, 52 empty reply, 56 reset) can be a live server that hangs.
for (const exit of [28, 52, 56]) {
  const hung = drain('', ['--allow-unreachable'], '000', exit);
  assert.notEqual(hung.status, 0, `curl exit ${exit} must refuse`);
  assert.match(hung.stderr, /Nothing was restarted/);
}
// A server that answers still protects its matches during a rollback.
assert.notEqual(drain(3, ['--allow-unreachable']).status, 0);
assert.notEqual(drain(0, ['--allow-unreachable'], 500).status, 0);
assert.equal(drain(0, ['--allow-unreachable']).status, 0);

// The same with the real curl, sent to a local socket instead of Nakama's port: a server that accepts
// and never replies stops the rollback, a closed port does not.
async function drainPort(port, args) {
  const box = deployTree(validEnv().text);
  const bin = join(box.tmp, 'bin');
  mkdirSync(bin);
  const curl = spawnSync('bash', ['-c', 'command -v curl'], { encoding: 'utf8' }).stdout.trim();
  writeFileSync(join(bin, 'curl'), `#!/usr/bin/env bash
sed 's/127\\.0\\.0\\.1:7350/127.0.0.1:${port}/' | '${curl}' "$@" --max-time 1
`);
  chmodSync(join(bin, 'curl'), 0o755);
  const child = spawn('bash', [join(box.scripts, 'check-nakama-drain.sh'), ...args], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk));
  const [status] = await once(child, 'close');
  rmSync(box.tmp, { recursive: true, force: true });
  return { status, stderr };
}
{
  let accepted = 0;
  const sockets = [];
  const server = createServer((socket) => {
    accepted += 1;
    sockets.push(socket);
    socket.on('error', () => {});
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  const hung = await drainPort(port, ['--allow-unreachable']);
  assert.equal(accepted, 1, 'the check reached the silent server');
  assert.notEqual(hung.status, 0, 'a hung server is not a dead one');
  assert.match(hung.stderr, /Nothing was restarted/);
  for (const socket of sockets) socket.destroy();
  server.close();
  await once(server, 'close');
  const closed = await drainPort(port, ['--allow-unreachable']);
  assert.equal(closed.status, 0, closed.stderr);
  assert.notEqual((await drainPort(port, [])).status, 0, 'a normal deploy still refuses');
}

// HUB-05: Cloudflare's lists have no newline after the last range. ufw, curl, install and id are
// stubs in a temp tree; nothing here touches a firewall.
{
  const box = deployTree(plain.text);
  cpSync(join(root, 'deploy/scripts/cloudflare-ufw.sh'), join(box.scripts, 'cloudflare-ufw.sh'));
  const bin = join(box.tmp, 'bin');
  const log = join(box.tmp, 'calls.log');
  mkdirSync(bin);
  writeFileSync(log, '');
  const stub = (name, body) => {
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  stub('id', 'echo 0');
  stub('ufw', `case "$1" in status) echo 'Status: active' ;; *) printf 'ufw %s\\n' "$*" >> "$STUB_LOG" ;; esac`);
  stub('curl', `for a in "$@"; do out="$a"; done
case "$*" in *ips-v4*) printf '173.245.48.0/20\\n131.0.72.0/22' > "$out" ;; *) printf '2400:cb00::/32\\n2c0f:f248::/32' > "$out" ;; esac`);
  stub('install', `case "$1" in -m) cat "$3" >> "$STUB_LOG" ;; esac`);
  stub('systemctl', 'exit 1');
  const res = spawnSync('bash', [join(box.scripts, 'cloudflare-ufw.sh')], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, STUB_LOG: log },
  });
  const calls = readFileSync(log, 'utf8');
  rmSync(box.tmp, { recursive: true, force: true });
  assert.equal(res.status, 0, res.stderr);
  for (const range of ['173.245.48.0/20', '131.0.72.0/22', '2400:cb00::/32', '2c0f:f248::/32']) {
    for (const port of [80, 443]) assert.ok(calls.includes(`ufw allow from ${range} to any port ${port} `), `${range} port ${port}\n${calls}`);
  }
  assert.match(calls, /trusted_proxies static 173\.245\.48\.0\/20 131\.0\.72\.0\/22 2400:cb00::\/32 2c0f:f248::\/32\n/);
}

console.log('deploy-guards ok');
