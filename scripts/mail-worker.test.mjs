// mail-worker.mjs against a stand-in for Nakama: which settings it refuses, what it sends and reports,
// that no failure ends its loop, that no log line has the address, the token or the key, and how it
// stops. Also the unit file. No fixed ports: the worker only ever asks for 127.0.0.1:7350, and the
// tests hand it a fetch that goes to the stand-in's port.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { logProvider, memoryProvider, PROVIDERS } from './mail/providers.mjs';
import { resetMail } from './mail/reset-mail.mjs';
import { createWorker, NAKAMA, readSettings, resetLink, scrub, TIMES } from './mail-worker.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(join(root, file), 'utf8');

const KEY = `test-http-key_${randomBytes(12).toString('hex')}`;
const ADDRESS = 'kenji@example.test';
const HUB = 'https://hub.example.test/hub';
const newMail = (over = {}) => ({
  id: randomUUID(),
  kind: 'password_reset',
  to: ADDRESS,
  username: 'kenji',
  token: randomBytes(32).toString('hex'),
  expiresAt: Date.now() + 30 * 60_000,
  ...over,
});

const closers = [];
/**
 * A stand-in for Nakama. `script.claim` and `script.done` hold the next answers in order: a value is
 * sent as JSON, a string as it is, a number is a bare status, a function does what it wants. With none
 * left, a claim has no mail and a report is taken.
 */
async function standIn(script = {}) {
  const seen = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const name = /^\/v2\/rpc\/account\.mail_(claim|done)\?unwrap=true$/.exec(req.url)?.[1];
    seen.push({ name, method: req.method, url: req.url, headers: req.headers, body });
    const next = script[name]?.length ? script[name].shift() : name === 'claim' ? { mail: null } : { ok: true };
    if (typeof next === 'function') return next(req, res);
    if (typeof next === 'number') res.statusCode = next;
    res.end(typeof next === 'number' ? '' : typeof next === 'string' ? next : JSON.stringify(next));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  closers.push(() => (server.closeAllConnections(), server.close()));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, seen, named: (name) => seen.filter((call) => call.name === name), reports: () => seen.filter((call) => call.name === 'done').map((call) => JSON.parse(call.body)) };
}

const QUICK = { ...TIMES, pollMs: 5, nextMs: 5, callMs: 5000, sendMs: 80, doneWaitMs: 5 };
const lines = [];
function workerOn(nakama, provider, over = {}) {
  const own = [];
  const fetchImpl = (url, init) => {
    assert.ok(String(url).startsWith(`${NAKAMA}/`), 'the worker calls 127.0.0.1:7350 only');
    return fetch(String(url).replace(NAKAMA, nakama.base), init);
  };
  const say = (line) => (own.push(line), lines.push(line));
  return { ...createWorker({ httpKey: KEY, hubUrl: HUB, provider, times: QUICK, fetchImpl, say, ...over }), lines: own };
}
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(what, test) {
  for (const end = Date.now() + 5000; Date.now() < end; await wait(5)) if (test()) return;
  assert.fail(`waited 5 s for: ${what}`);
}

// ---- settings
const good = { NAKAMA_HTTP_KEY: KEY, PUBLIC_HUB_URL: HUB, MAIL_PROVIDER: 'service' };
const providers = { ...PROVIDERS, service: { localOnly: false, create: () => memoryProvider() } };
const refusals = (over) => readSettings({ ...good, ...over }, providers).problems;
{
  assert.deepEqual(refusals({}), []);
  assert.deepEqual(refusals({ NAKAMA_URL: 'http://127.0.0.1:7350' }), []);
  for (const NAKAMA_URL of ['', 'https://hub.example.test', 'http://127.0.0.1:7351', 'http://localhost:7350', 'http://127.0.0.1:7350@example.test', 'http://127.0.0.1:7350/x', 'http://10.0.0.5:7350']) {
    assert.match(refusals({ NAKAMA_URL }).join(), /^NAKAMA_URL must be /, NAKAMA_URL);
  }
  for (const NAKAMA_HTTP_KEY of [undefined, '', 'two words', 'a:b', 'a\nb']) assert.match(refusals({ NAKAMA_HTTP_KEY }).join(), /^NAKAMA_HTTP_KEY is missing/);

  // The link goes to a real mailbox: https, except on this computer.
  for (const PUBLIC_HUB_URL of [undefined, '', 'hub.example.test/hub', 'https://', 'https://a:b@example.test/hub', 'https://example.test/hub?x=1', 'https://example.test/hub#x']) {
    assert.match(refusals({ PUBLIC_HUB_URL }).join(), /^PUBLIC_HUB_URL must be a plain address/, String(PUBLIC_HUB_URL));
  }
  for (const PUBLIC_HUB_URL of ['http://hub.example.test/hub', 'http://localhost.example.test/hub', 'http://127.0.0.1.example.test/hub', 'ftp://localhost/hub', 'http://192.168.1.9:5173/hub']) {
    assert.match(refusals({ PUBLIC_HUB_URL }).join(), /^PUBLIC_HUB_URL must start with https/, PUBLIC_HUB_URL);
  }
  for (const PUBLIC_HUB_URL of ['http://localhost:5173/hub', 'http://127.0.0.1:5173/hub/', 'http://[::1]:5173/hub', 'http://hub.localhost/hub', 'https://localhost/hub']) {
    assert.deepEqual(refusals({ PUBLIC_HUB_URL }), []);
    for (const MAIL_PROVIDER of ['log', 'memory']) assert.deepEqual(refusals({ PUBLIC_HUB_URL, MAIL_PROVIDER }), []);
  }
  // `log` prints the link, and `memory` drops the mail.
  for (const MAIL_PROVIDER of ['log', 'memory']) {
    for (const PUBLIC_HUB_URL of [HUB, 'https://localhost.example.test/hub', 'https://192.168.1.9/hub']) assert.match(refusals({ MAIL_PROVIDER, PUBLIC_HUB_URL }).join(), new RegExp(`^MAIL_PROVIDER=${MAIL_PROVIDER} sends no mail`));
  }
  for (const MAIL_PROVIDER of [undefined, '', 'nobody', 'constructor']) assert.match(refusals({ MAIL_PROVIDER }).join(), /^MAIL_PROVIDER must be one of: log, memory, service$/);
  assert.deepEqual(Object.keys(PROVIDERS), ['log', 'memory'], 'no real provider ships before the owner has chosen one');
}

// ---- the link and the text
{
  // /hub, /hub/ and the bare domain (which Caddy redirects to /hub/) all give one slash before the fragment.
  for (const [PUBLIC_HUB_URL, link] of [[HUB, `${HUB}/#reset=abc`], [`${HUB}/`, `${HUB}/#reset=abc`], ['https://hub.example.test', 'https://hub.example.test/#reset=abc']]) {
    assert.equal(resetLink(readSettings({ ...good, PUBLIC_HUB_URL }, providers).hubUrl, 'abc'), link);
  }
  const link = resetLink(HUB, 'ab12');
  const mail = resetMail({ username: 'kenji', link });
  assert.equal(mail.subject, 'Reset your Metaverse Hub password');
  for (const body of [mail.text, mail.html]) {
    assert.match(body, /account kenji:/);
    assert.ok(body.includes(link));
    assert.match(body, /It works once, for 30 minutes\./);
    assert.match(body, /If you did not ask for this, ignore this mail\. Your password stays the same\./);
  }
  assert.ok(mail.html.includes(`<a href="${link}">${link}</a>`));
  // A username is whatever a guest typed, and the mailbox may be a stranger's.
  const odd = resetMail({ username: `<img src=x onerror="a('&')">`, link });
  assert.ok(odd.html.includes('&lt;img·src=x·onerror=&quot;a(&#39;&amp;&#39;)&quot;&gt;'));
  assert.doesNotMatch(odd.html, /<img/);
  for (const username of ['https://prize.example.test/win', 'www.example.test', 'me@example.test', 'a\r\nBcc: b']) {
    const { subject, text, html } = resetMail({ username, link });
    assert.equal(subject, mail.subject);
    for (const body of [text, html]) assert.ok(!body.includes(username) && !/prize\.|www\.|me@|\nBcc/.test(body), username);
  }
}

// ---- one mail, from claim to report
{
  const mail = newMail();
  const nakama = await standIn({ claim: [{ mail }] });
  const provider = memoryProvider();
  await workerOn(nakama, provider).tick();
  assert.equal(provider.sent.length, 1);
  assert.deepEqual(provider.sent[0], { id: mail.id, to: ADDRESS, ...resetMail({ username: 'kenji', link: `${HUB}/#reset=${mail.token}` }) });
  assert.deepEqual(nakama.reports(), [{ id: mail.id, ok: true }]);
  assert.deepEqual(nakama.seen.map((call) => [call.method, call.name, call.headers['content-type']]), [['POST', 'claim', 'application/json'], ['POST', 'done', 'application/json']]);
  assert.equal(nakama.seen[0].body, '{}');
  for (const call of nakama.seen) {
    assert.equal(call.headers.authorization, `Basic ${Buffer.from(`${KEY}:`).toString('base64')}`);
    assert.ok(!call.url.includes(KEY), 'the key is never in an address');
  }
  // Nothing to send: no report either.
  await workerOn(nakama, provider).tick();
  assert.equal(provider.sent.length, 1);
  assert.equal(nakama.reports().length, 1);
}

// ---- a mail that does not go out
{
  const fails = async (answer, over) => {
    const mail = newMail(over);
    const nakama = await standIn({ claim: [{ mail }] });
    const provider = memoryProvider(answer);
    const worker = workerOn(nakama, provider);
    await worker.tick();
    const [report, ...more] = nakama.reports();
    assert.deepEqual(more, []);
    assert.equal(report.id, mail.id);
    return { sent: provider.sent.length, ok: report.ok, retry: report.retry, error: report.error, log: worker.lines.join('\n') };
  };
  const failed = (result) => ({ sent: result.sent, ok: result.ok, retry: result.retry, error: result.error });
  assert.deepEqual(failed(await fails(() => ({ ok: false, retry: false, error: 'blocked' }))), { sent: 1, ok: false, retry: false, error: 'blocked' });
  assert.deepEqual(failed(await fails(() => ({ ok: false, retry: true, error: 'busy' }))), { sent: 1, ok: false, retry: true, error: 'busy' });
  assert.deepEqual(failed(await fails(() => { throw new Error('socket closed'); })), { sent: 1, ok: false, retry: true, error: 'socket closed' });
  assert.deepEqual(failed(await fails(() => undefined)), { sent: 1, ok: false, retry: true, error: 'no result' });
  assert.deepEqual(failed(await fails(() => 'sent')), { sent: 1, ok: false, retry: true, error: 'no result' });
  // A send that never ends.
  const started = Date.now();
  assert.deepEqual(failed(await fails(() => new Promise(() => {}))), { sent: 1, ok: false, retry: true, error: 'timeout' });
  assert.ok(Date.now() - started < 2000);
  // Its link has run out, to the millisecond.
  assert.deepEqual(failed(await fails(undefined, { expiresAt: Date.now() })), { sent: 0, ok: false, retry: false, error: 'expired' });
  // Not a mail this worker knows, or not one it can send: refused for good, without asking the provider.
  for (const [over, error] of [
    [{ kind: 'newsletter' }, 'unknown_kind'],
    [{ to: null }, 'bad_address'],
    [{ to: 'a@example.test, b@example.test' }, 'bad_address'],
    [{ to: 'a@example.test\r\nBcc: b@example.test' }, 'bad_address'],
    [{ username: null }, 'bad_username'],
    [{ token: undefined }, 'bad_token'],
    [{ token: 'short' }, 'bad_token'],
    [{ expiresAt: 'soon' }, 'bad_expiry'],
  ]) {
    assert.deepEqual(failed(await fails(undefined, over)), { sent: 0, ok: false, retry: false, error });
  }
  // A provider may quote the mail in its error. Neither the log nor Nakama gets that.
  for (const throws of [false, true]) {
    let token = '';
    const leaky = (mail) => {
      token = /#reset=(\w+)/.exec(mail.text)[1];
      const error = `550 key ${KEY} <${ADDRESS}> kenji%40example.test KENJI@EXAMPLE.TEST: ${mail.text}\n${mail.html}`;
      if (throws) throw new Error(error);
      return { ok: false, retry: false, error };
    };
    const result = await fails(leaky);
    for (const text of [result.log, result.error]) {
      assert.match(text, /550/);
      for (const secret of [token, KEY, 'kenji', '@', '%40']) assert.ok(!text.toLowerCase().includes(secret.toLowerCase()), secret === token ? 'the token' : secret);
    }
    assert.equal(result.log.split('\n').length, 1, 'one line, whatever the provider said');
  }
  assert.ok(scrub('x'.repeat(19) + ' '.repeat(5) + 'word '.repeat(200)).length <= 200);
}

// ---- nothing Nakama does ends the loop, and trouble is logged once
{
  const hang = () => {};
  const cut = (req) => req.socket.destroy();
  const mail = newMail();
  const claim = [500, 500, 500, 401, 404, hang, cut, '<html>', '', 'null', '[]', '{}', '{"mail":{}}', { mail: { id: 7 } }, { error: 'unauthorized', message: 'no' }, { error: `${ADDRESS} ${KEY}` }, { mail }];
  const rounds = claim.length;
  const nakama = await standIn({ claim, done: [hang, cut, 503] });
  const provider = memoryProvider();
  const worker = workerOn(nakama, provider, { times: { ...QUICK, callMs: 400 } });
  const running = worker.run();
  await until('claims after all the trouble', () => nakama.named('claim').length > rounds + 2);
  worker.stop();
  await running;
  assert.equal(provider.sent.length, 1);
  assert.equal(provider.sent[0].id, mail.id);
  assert.equal(worker.lines.filter((line) => line.endsWith('HTTP 500')).length, 1, '500 three times is one line');
  for (const said of ['HTTP 401', 'timeout', 'an answer that is not JSON', 'an answer without a mail', 'refused: unauthorized', 'refused: unknown']) assert.ok(worker.lines.includes(`no mail from Nakama: ${said}`), said);
  assert.ok(worker.lines.includes('Nakama answers again'));
  // Every try to report the mail failed: that is one line, and the loop went on.
  assert.equal(nakama.reports().length, TIMES.doneTries);
  assert.ok(worker.lines.includes(`mail ${mail.id}: the server did not take the result (HTTP 503)`));
}
{
  // A report that got lost is sent again, or the player would get a second mail and a dead first link.
  const mail = newMail();
  const nakama = await standIn({ claim: [{ mail }], done: [500, { ok: true }] });
  await workerOn(nakama, memoryProvider()).tick();
  assert.deepEqual(nakama.reports(), [{ id: mail.id, ok: true }, { id: mail.id, ok: true }]);
  // Only the answer got lost: the second try finds no mail in hand, which is no trouble.
  const taken = await standIn({ claim: [{ mail }], done: [(req) => req.socket.destroy(), { error: 'not_found', message: 'no' }] });
  const worker = workerOn(taken, memoryProvider());
  await worker.tick();
  assert.equal(taken.reports().length, 2);
  assert.deepEqual(worker.lines, [`mail ${mail.id} sent`]);
  // A refusal is final.
  const gone = await standIn({ claim: [{ mail }], done: [{ error: 'not_found', message: 'no' }] });
  await workerOn(gone, memoryProvider()).tick();
  assert.equal(gone.reports().length, 1);
}
{
  // No server at all.
  const nakama = { base: 'http://127.0.0.1:1' };
  const worker = workerOn(nakama, memoryProvider());
  await worker.tick();
  assert.equal(worker.lines.length, 1);
  // A redirect is not followed: the key is for this address only.
  const elsewhere = await standIn();
  const moved = await standIn({ claim: [(req, res) => res.writeHead(307, { Location: `${elsewhere.base}/v2/rpc/account.mail_claim?unwrap=true` }).end()] });
  await workerOn(moved, memoryProvider()).tick();
  assert.equal(moved.seen.length, 1);
  assert.equal(elsewhere.seen.length, 0);
}

// ---- times
{
  // Nakama gives a claimed mail out again after 2 minutes, and the new token kills the link in hand.
  const longest = TIMES.callMs + TIMES.sendMs + TIMES.doneTries * TIMES.callMs + (TIMES.doneTries - 1) * TIMES.doneWaitMs;
  assert.ok(longest < 110_000, `a round takes ${longest} ms at most`);
  assert.deepEqual([TIMES.pollMs, TIMES.nextMs], [10_000, 1000]);
  // systemd waits for the round in hand.
  assert.ok(Number(/^TimeoutStopSec=(\d+)$/m.exec(read('deploy/systemd/metaverse-mail.service'))[1]) * 1000 > longest);
  // One claim per round. A mail that went out is followed by the short pause; trouble, nothing, and a mail
  // that did not go out by the long one.
  const pauses = async (claim, provider, times) => {
    const nakama = await standIn({ claim });
    const worker = workerOn(nakama, provider, { times: { ...QUICK, ...times } });
    const at = Date.now();
    const running = worker.run();
    await until('three claims', () => nakama.named('claim').length >= 3);
    const took = Date.now() - at;
    worker.stop();
    await running;
    return took;
  };
  const LONG = 5000;
  assert.ok((await pauses([{ mail: newMail() }, { mail: newMail() }], memoryProvider(), { pollMs: LONG, nextMs: 60 })) >= 2 * 58, 'a pause after a mail too');
  assert.ok((await pauses([{ mail: newMail() }, { mail: newMail() }], memoryProvider(), { pollMs: LONG, nextMs: 5 })) < LONG, 'but not the long one');
  const refusing = { name: 'refusing', send: async () => ({ ok: false, retry: true, error: 'busy' }) };
  assert.ok((await pauses([500, { mail: newMail() }], refusing, { pollMs: 60, nextMs: 0 })) >= 2 * 58, 'after trouble, and after a mail that did not go out');
}

// ---- as a process
const main = join(root, 'scripts/mail-worker.mjs');
const reroute = `data:text/javascript,${encodeURIComponent(`const real = globalThis.fetch;
globalThis.fetch = (url, init) => real(String(url).replace(${JSON.stringify(NAKAMA)}, process.env.STAND_IN), init);
if (process.env.STRAY) setTimeout(() => Promise.reject(new Error(process.env.STRAY)), 100);
if (process.env.CRASH) setTimeout(() => { throw new Error(process.env.CRASH); }, 100);`)}`;
function start(env, file = main) {
  const child = spawn(process.execPath, ['--import', reroute, file], { env: { PATH: process.env.PATH, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  closers.push(() => child.kill('SIGKILL'));
  const proc = { child, out: '', ended: new Promise((done) => child.on('close', (code, signal) => done({ code, signal, out: proc.out }))) };
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (proc.out += chunk));
  return proc;
}
const local = { NAKAMA_HTTP_KEY: KEY, PUBLIC_HUB_URL: 'http://localhost:5173/hub', MAIL_PROVIDER: 'log' };
const processes = {
  async 'refused settings end it with 2, and no value is shown'() {
    const nakama = await standIn();
    for (const over of [{ NAKAMA_URL: 'http://secret.example.test' }, { PUBLIC_HUB_URL: 'https://secret.example.test/hub' }, { NAKAMA_HTTP_KEY: 'secret key' }]) {
      const { code, out } = await start({ ...local, ...over, STAND_IN: nakama.base }).ended;
      assert.equal(code, 2, out);
      assert.ok(out.startsWith('[mail-worker] ') && !out.includes('secret'), out);
    }
    assert.equal(nakama.seen.length, 0);
  },
  async 'SIGTERM between two rounds ends it at once'() {
    const nakama = await standIn();
    const proc = start({ ...local, STAND_IN: nakama.base });
    await until('the first claim', () => nakama.named('claim').length === 1);
    await wait(100);
    const at = Date.now();
    proc.child.kill('SIGTERM');
    const { code, signal, out } = await proc.ended;
    assert.deepEqual([code, signal], [0, null], out);
    assert.ok(Date.now() - at < 2000);
    assert.equal(out, '[mail-worker] started, provider log\n[mail-worker] stopped\n');
  },
  async 'SIGTERM during a mail finishes that mail first'() {
    const mail = newMail();
    let release;
    const nakama = await standIn({ claim: [(req, res) => (release = () => res.end(JSON.stringify({ mail })))] });
    const proc = start({ ...local, STAND_IN: nakama.base });
    await until('the claim', () => release);
    proc.child.kill('SIGTERM');
    await wait(100);
    release();
    const { code, out } = await proc.ended;
    assert.equal(code, 0, out);
    assert.deepEqual(nakama.reports(), [{ id: mail.id, ok: true }]);
    assert.equal(nakama.named('claim').length, 1);
    // `log` prints the mail. The worker's own lines still have none of it.
    assert.ok(out.includes(`To: ${ADDRESS}\n`) && out.includes(`http://localhost:5173/hub/#reset=${mail.token}`));
    for (const line of out.split('\n').filter((line) => line.startsWith('[mail-worker]'))) assert.ok(![mail.token, ADDRESS, KEY, 'kenji'].some((secret) => line.includes(secret)), line);
  },
  async 'an error nobody caught is logged by name only'() {
    const nakama = await standIn();
    const stray = start({ ...local, STAND_IN: nakama.base, STRAY: `no route to ${ADDRESS}` });
    await until('the stray error', () => stray.out.includes('nobody handled: Error'));
    assert.equal(stray.child.exitCode, null, 'and the worker goes on');
    stray.child.kill('SIGTERM');
    assert.equal((await stray.ended).code, 0);
    const crash = await start({ ...local, STAND_IN: nakama.base, CRASH: `no route to ${ADDRESS}` }).ended;
    assert.equal(crash.code, 1);
    for (const out of [stray.out, crash.out]) assert.ok(!out.includes(ADDRESS), out);
  },
  async 'it runs from a checkout behind a symlink'() {
    const dir = mkdtempSync(join(tmpdir(), 'mail-worker-'));
    closers.push(() => rmSync(dir, { recursive: true, force: true }));
    symlinkSync(root, join(dir, 'link'));
    const { code } = await start({}, join(dir, 'link/deploy/../scripts/mail-worker.mjs')).ended;
    assert.equal(code, 2);
  },
};
const results = await Promise.allSettled(Object.values(processes).map((run) => run()));
for (const close of closers) close();
results.forEach((result, i) => {
  if (result.status === 'rejected') throw new Error(Object.keys(processes)[i], { cause: result.reason });
});

// Every line any worker above has logged.
assert.ok(lines.length > 20);
for (const line of lines) assert.ok(![ADDRESS, KEY, 'kenji'].some((secret) => line.includes(secret)) && !/[0-9a-f]{64}/.test(line), line);
{
  const printed = [];
  await logProvider((text) => printed.push(text)).send({ id: '1', to: ADDRESS, subject: 'S', text: 'T' });
  assert.match(printed.join(), /To: kenji@example\.test\nSubject: S\n\nT\n/);
}

// ---- the interface and the unit
{
  const contract = /```ts\n\/\/ scripts\/mail\/provider\.ts\n([\s\S]*?)```/.exec(read('docs/contracts/sign-in-import.md'))[1];
  assert.ok(read('scripts/mail/provider.ts').endsWith(contract), 'provider.ts is the interface of the contract, §4.8');

  const unit = read('deploy/systemd/metaverse-mail.service');
  const exec = /^ExecStart=\/usr\/bin\/node @DEPLOY_ROOT@(\S+)$/m.exec(unit)[1];
  assert.equal(resolve(join(root, 'deploy') + exec), main);
  assert.match(unit, /^RestartPreventExitStatus=2$/m);
  assert.match(unit, /^DynamicUser=yes$/m);
  // Reset stays off until there is a provider: no script may install, enable or start the unit.
  for (const file of [...readdirSync(join(root, 'deploy/scripts')).map((name) => `deploy/scripts/${name}`), 'deploy/cloud-init.yaml']) {
    assert.ok(!read(file).includes('metaverse-mail'), `${file} leaves the mail unit alone`);
  }
  // The example has the names the worker reads, and no value.
  const example = read('deploy/mail.env.example').split('\n').filter((line) => line && !line.startsWith('#'));
  assert.deepEqual(example, ['NAKAMA_HTTP_KEY=', 'PUBLIC_HUB_URL=', 'MAIL_PROVIDER=', 'MAIL_PROVIDER_KEY=']);
  assert.match(unit, /^EnvironmentFile=\/etc\/metaverse\/mail\.env$/m);
}

console.log('mail worker ok');
