// In-game feedback (server/modules/src/games/hub_feedback.ts): who may submit, what is stored,
// the admin login, and the rule that "resolved" needs a verification note and drops the image.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadModule } from './harness';

const A = '11111111-1111-4111-8111-111111111111';
const G = '22222222-2222-4222-8222-222222222222';
const mod = loadModule();
mod.nk.accounts.set(A, { user: { userId: A, username: 'alice' }, email: 'alice@example.test' });
mod.nk.accounts.set(G, { user: { userId: G, username: 'guest_1' } });

const HUB = { userId: A, vars: { scope: 'hub' } };
const GAME = { userId: A, vars: { scope: 'game', game: 'sproto-coop-battle', sid: '33333333-3333-4333-8333-333333333333' } };
const IMAGE = 'data:image/jpeg;base64,' + 'A'.repeat(400);
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

mod.nk.onSql(/INSERT INTO game\.feedback_seq/, (args) => [{ public_id: `${String(args[1])}-0001` }]);
mod.nk.onSql(/FROM game\.feedback_admin/, (args) => (args[0] === '333' ? [{ pass_sha256: sha('hub-feedback-admin:333') }] : []));

const inserts = () => mod.nk.sqlCalls.filter((c) => c.sql.includes('INSERT INTO game.feedback_seq'));

// Migration 0059 follows 0058 and seeds the admin row.
{
  const all = (mod.global.HubSchema as { all(): { id: string; statements: string[] }[] }).all();
  const ids = all.map((m) => m.id);
  assert.ok(ids.indexOf('0059_feedback') > ids.indexOf('0058_shooter_verification_observations'));
  const sql = all.find((m) => m.id === '0059_feedback')!.statements.join('\n');
  assert.match(sql, /game\.feedback_image/);
  assert.match(sql, /hub-feedback-admin:333/);
}

// Guests and sessions without a user are refused; nothing is written.
{
  assert.equal(mod.call('feedback.can', { userId: G, vars: { scope: 'hub' } }).error, 'sign_in_required');
  assert.equal(mod.call('feedback.submit', { userId: G, vars: { scope: 'hub' } }, { categories: ['broke'] }).error, 'sign_in_required');
  assert.equal(mod.call('feedback.submit', {}, { categories: ['broke'] }).error, 'unauthorized');
  assert.equal(mod.call('feedback.submit', HUB, {}).error, 'empty');
  assert.equal(mod.call('feedback.submit', HUB, { categories: ['nope'] }).error, 'empty');
  assert.equal(mod.call('feedback.submit', HUB, { note: 'x', image: 'data:text/html;base64,AAAA' }).error, 'bad_image');
  assert.equal(inserts().length, 0);
}

// A signed-in player: the game comes from the session, the username from the account.
{
  assert.deepEqual(mod.call('feedback.can', GAME), { ok: true, game: 'sproto-coop-battle', username: 'alice' });
  const r = mod.call('feedback.submit', GAME, {
    categories: ['too_hard', 'too_hard', 'bogus'],
    note: '  boss two is brutal  ',
    image: IMAGE,
    clientTime: '2026-11-11T10:00:00.000Z',
    meta: { level: 'L3', mode: 'campaign', position: { x: 1.5, y: 2, z: -3 }, gameTime: 81.2, version: '1.0.0+abc', game: 'hub' },
  });
  assert.deepEqual(r, { ok: true, id: 'COOP-0001' });
  const call = inserts()[0];
  assert.equal(call.args[0], 'sproto-coop-battle');
  assert.equal(call.args[2], A);
  assert.equal(call.args[3], 'alice');
  assert.equal(call.args[5], '["too_hard"]');
  assert.equal(call.args[6], 'boss two is brutal');
  assert.equal(call.args[8], 'L3');
  assert.deepEqual([...call.args.slice(10, 13)], [1.5, 2, -3]);
  assert.equal(call.args[16], IMAGE);
  assert.equal(mod.call('feedback.submit', HUB, { categories: ['other'] }).id, 'HUB-0001');
}

// Six notes per ten minutes.
{
  let last: Record<string, unknown> = {};
  for (let i = 0; i < 6; i++) last = mod.call('feedback.submit', HUB, { note: `n${i}` });
  assert.equal(last.error, 'rate_limited');
}

// Admin: 333 / 333 logs in, anything else does not, and admin calls need the token.
let token = '';
{
  assert.equal(mod.call('feedback.admin.login', HUB, { user: '333', pass: '334' }).error, 'bad_login');
  assert.equal(mod.call('feedback.admin.login', HUB, { user: 'root', pass: '333' }).error, 'bad_login');
  const ok = mod.call('feedback.admin.login', { userId: G, vars: { scope: 'hub' } }, { user: '333', pass: '333' });
  assert.equal(ok.ok, true);
  token = String(ok.token);
  assert.equal(mod.call('feedback.admin.list', HUB, {}).error, 'unauthorized');
  assert.equal(mod.call('feedback.admin.list', HUB, { token: token + 'x' }).error, 'unauthorized');
  assert.equal(mod.call('feedback.admin.list', HUB, { token: '333:1.' + 'a'.repeat(64) }).error, 'unauthorized');
  const list = mod.call('feedback.admin.list', HUB, { token, game: 'sproto-coop-battle', status: 'open', category: 'broke', q: '50%' });
  assert.equal(list.ok, true);
  const q = mod.nk.sqlCalls.filter((c) => c.sql.includes('FROM game.feedback WHERE')).pop()!;
  assert.deepEqual([...q.args], ['sproto-coop-battle', 'open', '["broke"]', '%50\\%%']);
  // jsonb reaches the runtime as bytes unless cast: categories and meta come back as text.
  assert.match(q.sql, /categories::text AS categories/);
  assert.equal(mod.call('feedback.admin.list', HUB, { token, game: 'nope' }).error, 'bad_game');
}

// Resolving needs a resolution and a verification note, and deletes the screenshot.
{
  mod.nk.onSql(/SELECT id, status, resolution, verification, fixed_commit, pr_url FROM game\.feedback/, () => [
    { id: 7, status: 'fixed', resolution: '', verification: '', fixed_commit: '', pr_url: '' },
  ]);
  const base = { token, id: 'coop-0001' };
  assert.equal(mod.call('feedback.admin.update', HUB, { ...base, status: 'resolved' }).error, 'resolution_required');
  assert.equal(mod.call('feedback.admin.update', HUB, { ...base, status: 'resolved', resolution: 'Lowered boss HP' }).error, 'verification_required');
  assert.equal(mod.call('feedback.admin.update', HUB, { ...base, status: 'done' }).error, 'bad_status');
  assert.equal(mod.nk.sqlCalls.filter((c) => c.sql.includes('UPDATE game.feedback')).length, 0);
  const r = mod.call('feedback.admin.update', HUB, { ...base, status: 'resolved', resolution: 'Lowered boss HP', verification: 'Replayed L3 on build abc', fixedCommit: 'abc1234' });
  assert.equal(r.ok, true);
  const u = mod.nk.sqlCalls.filter((c) => c.sql.includes('UPDATE game.feedback')).pop()!;
  assert.match(u.sql, /DELETE FROM game\.feedback_image WHERE \$2 = 'resolved'/);
  assert.deepEqual([...u.args], [7, 'resolved', 'Lowered boss HP', 'Replayed L3 on build abc', 'abc1234', '333', 'Lowered boss HP', '']);
  assert.equal(mod.call('feedback.admin.update', HUB, { ...base, status: 'in_progress' }).ok, true);

  // An agent's update names its check run; once that run is not running, nothing changes.
  const n = mod.nk.sqlCalls.filter((c) => c.sql.includes('UPDATE game.feedback')).length;
  mod.nk.onSql(/FROM game\.feedback_run WHERE id = \$1 AND state = 'running'/, []);
  assert.equal(mod.call('feedback.admin.update', HUB, { ...base, status: 'fixed', runId: 4 }).error, 'run_not_running');
  assert.equal(mod.call('feedback.admin.update', HUB, { ...base, status: 'fixed', runId: 'x' }).error, 'bad_run');
  assert.equal(mod.nk.sqlCalls.filter((c) => c.sql.includes('UPDATE game.feedback')).length, n);
  mod.nk.onSql(/FROM game\.feedback_run WHERE id = \$1 AND state = 'running'/, [{ ok: 1 }]);
  assert.equal(mod.call('feedback.admin.update', HUB, { ...base, status: 'fixed', runId: 4 }).ok, true);
}

// Check runs (migration 0064): one queued-or-running run at a time.
{
  const all = (mod.global.HubSchema as { all(): { id: string; statements: string[] }[] }).all();
  const ids = all.map((m) => m.id);
  assert.ok(ids.indexOf('0064_feedback_check') > ids.indexOf('0063_coop_settle_fingerprint'));
  const sql = all.find((m) => m.id === '0064_feedback_check')!.statements.join('\n');
  assert.match(sql, /ADD COLUMN IF NOT EXISTS pr_state text NOT NULL DEFAULT '' CHECK \(pr_state IN \('', 'open', 'draft', 'merged', 'closed'\)\)/);
  assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS feedback_run_one_active ON game\.feedback_run \(\(true\)\) WHERE state IN \('queued', 'running'\)/);
  // 0079: a run keeps the owner's prompt and the model picked beside Check.
  assert.ok(ids.indexOf('0079_feedback_check_prompt') > ids.indexOf('0064_feedback_check'));
  // Spread: the module's arrays come from its own realm.
  assert.deepEqual([...all.find((m) => m.id === '0079_feedback_check_prompt')!.statements], [
    "ALTER TABLE game.feedback_run ADD COLUMN IF NOT EXISTS prompt text NOT NULL DEFAULT ''",
    "ALTER TABLE game.feedback_run ADD COLUMN IF NOT EXISTS model text NOT NULL DEFAULT ''",
  ]);
}

const RUN = (over: Record<string, unknown> = {}) => ({
  id: 3,
  state: 'queued',
  requested_by: '333',
  worker: '',
  summary: '',
  note_count: 4,
  requested_at: '2026-11-12T20:00:00Z',
  started_at: null,
  heartbeat_at: null,
  finished_at: null,
  ...over,
});
// The migration's own CREATE statements ran at init; count only what the RPCs send.
const runBase = mod.nk.sqlCalls.length;
const runSql = () => mod.nk.sqlCalls.slice(runBase).filter((c) => c.sql.includes('game.feedback_run'));

{
  // Admin token required for every run RPC.
  for (const rpc of ['feedback.admin.check', 'feedback.admin.runs', 'feedback.admin.claim', 'feedback.admin.run', 'feedback.admin.say']) {
    assert.equal(mod.call(rpc, HUB, { worker: 'mac', id: 1 }).error, 'unauthorized', rpc);
  }
  assert.equal(runSql().length, 0);

  // Nothing unresolved: no run.
  mod.nk.onSql(/FROM game\.feedback_run WHERE state IN \('queued', 'running'\)/, []);
  mod.nk.onSql(/count\(\*\) AS n FROM game\.feedback WHERE status <> 'resolved'/, [{ n: 0 }]);
  assert.deepEqual(mod.call('feedback.admin.check', HUB, { token }), { ok: true, run: null, created: false, noteCount: 0 });
  assert.equal(runSql().filter((c) => c.sql.includes('INSERT')).length, 0);

  // Unresolved notes: a run is queued over them, after stale runs are failed.
  mod.nk.onSql(/count\(\*\) AS n FROM game\.feedback WHERE status <> 'resolved'/, [{ n: 4 }]);
  mod.nk.onSql(/INSERT INTO game\.feedback_run/, () => [RUN()]);
  const before = mod.nk.sqlCalls.length;
  const queued = mod.call('feedback.admin.check', HUB, { token });
  assert.equal(queued.created, true);
  assert.deepEqual((queued.run as Record<string, unknown>).id, 3);
  assert.equal((queued.run as Record<string, unknown>).noteCount, 4);
  const calls = mod.nk.sqlCalls.slice(before);
  assert.match(calls.find((c) => c.sql.includes('feedback_run'))!.sql, /UPDATE game\.feedback_run SET state = 'failed'.*WHERE state = 'running' AND heartbeat_at < now\(\)/s);
  const insert = calls.find((c) => c.sql.includes('INSERT INTO game.feedback_run'))!;
  assert.match(insert.sql, /ON CONFLICT DO NOTHING/);
  assert.deepEqual([...insert.args], ['333', 4, '', '']);
  assert.equal((queued.run as Record<string, unknown>).prompt, '');
  assert.equal((queued.run as Record<string, unknown>).model, '');

  // The owner's prompt and model ride on the run, trimmed; the worker reads them from it.
  mod.nk.onSql(/INSERT INTO game\.feedback_run/, (args) => [RUN({ id: 4, prompt: args[2], model: args[3] })]);
  const steered = mod.call('feedback.admin.check', HUB, { token, prompt: '  Only the Open World notes.\nSkip art.  ', model: 'opus' });
  assert.equal(steered.created, true);
  assert.equal((steered.run as Record<string, unknown>).prompt, 'Only the Open World notes.\nSkip art.');
  assert.equal((steered.run as Record<string, unknown>).model, 'opus');
  assert.equal(mod.call('feedback.admin.check', HUB, { token, model: 'claude-opus-5-5[1m]' }).created, true);
  // The longest prompt fits even when every character is escaped in the JSON.
  assert.equal(mod.call('feedback.admin.check', HUB, { token, prompt: '\u00e9'.repeat(2000) }).created, true);
  // A prompt that is too long is refused whole, never cut; a model must look like a model name.
  const refused = () => runSql().filter((c) => c.sql.includes('INSERT INTO game.feedback_run')).length;
  const kept = refused();
  assert.equal(mod.call('feedback.admin.check', HUB, { token, prompt: 'x'.repeat(2001) }).error, 'prompt_too_long');
  assert.equal(mod.call('feedback.admin.check', HUB, { token, prompt: 7 }).error, 'bad_prompt');
  for (const model of ['--dangerously-skip-permissions', 'opus; rm -rf', 'a b', 'x'.repeat(65), 7]) {
    assert.equal(mod.call('feedback.admin.check', HUB, { token, model }).error, 'bad_model', String(model));
  }
  assert.equal(refused(), kept);
  mod.nk.onSql(/INSERT INTO game\.feedback_run/, () => [RUN()]);

  // Pressing Check again while a run is queued returns that run and inserts nothing.
  mod.nk.onSql(/FROM game\.feedback_run WHERE state IN \('queued', 'running'\)/, [RUN()]);
  const inserts = () => runSql().filter((c) => c.sql.includes('INSERT INTO game.feedback_run')).length;
  const n = inserts();
  const again = mod.call('feedback.admin.check', HUB, { token });
  assert.equal(again.created, false);
  assert.equal((again.run as Record<string, unknown>).id, 3);
  assert.equal(inserts(), n);

  // Losing a race on the unique index returns the winner's run, not an error.
  let activeReads = 0;
  mod.nk.onSql(/FROM game\.feedback_run WHERE state IN \('queued', 'running'\)/, () => (activeReads++ === 0 ? [] : [RUN({ id: 9 })]));
  mod.nk.onSql(/INSERT INTO game\.feedback_run/, []);
  const raced = mod.call('feedback.admin.check', HUB, { token });
  assert.equal(raced.created, false);
  assert.equal((raced.run as Record<string, unknown>).id, 9);

  // runs lists the latest runs and the active one.
  mod.nk.onSql(/FROM game\.feedback_run ORDER BY id DESC LIMIT/, [RUN({ state: 'done', summary: '2 resolved' }), RUN({ id: 2, state: 'failed' })]);
  mod.nk.onSql(/FROM game\.feedback_run WHERE state IN \('queued', 'running'\)/, []);
  const runs = mod.call('feedback.admin.runs', HUB, { token, limit: 999 });
  assert.equal(runs.active, null);
  assert.equal((runs.runs as unknown[]).length, 2);
  assert.ok(runSql().some((c) => /ORDER BY id DESC LIMIT 20$/.test(c.sql)));

  // claim: a named worker takes the oldest queued run with SKIP LOCKED.
  assert.equal(mod.call('feedback.admin.claim', HUB, { token, worker: 'bad worker!' }).error, 'bad_worker');
  mod.nk.onSql(/UPDATE game\.feedback_run SET state = 'running'/, () => [RUN({ state: 'running', worker: 'ken-mac' })]);
  const claimed = mod.call('feedback.admin.claim', HUB, { token, worker: 'ken-mac' });
  assert.equal((claimed.run as Record<string, unknown>).state, 'running');
  const claim = runSql().filter((c) => c.sql.includes("SET state = 'running'")).pop()!;
  assert.match(claim.sql, /FOR UPDATE SKIP LOCKED/);
  // The claim itself skips a run with a prompt or a model for a worker below version 2.
  assert.match(claim.sql, /WHERE state = 'queued' AND \(\$2::int >= 2 OR \(prompt = '' AND model = ''\)\) ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED/);
  assert.deepEqual([...claim.args], ['ken-mac', 1, false]);
  mod.nk.onSql(/UPDATE game\.feedback_run SET state = 'running'/, []);
  assert.deepEqual(mod.call('feedback.admin.claim', HUB, { token, worker: 'ken-mac' }), { ok: true, run: null });

  // A worker from before prompts and models (no `v`) would drop them without a word: the queued
  // run that carries either is failed with the reason first. A current worker (v: 2) takes it.
  const failsOld = () => runSql().filter((c) => /SET state = 'failed'.*WHERE state = 'queued' AND \(prompt <> '' OR model <> ''\)/s.test(c.sql));
  const old = failsOld().length;
  assert.ok(old >= 2); // the two claims above sent no `v`
  assert.match(String(failsOld()[0].args[0]), /older than this hub.*restart it/s);
  mod.call('feedback.admin.claim', HUB, { token, worker: 'ken-mac', v: 1 });
  assert.equal(failsOld().length, old + 1);
  mod.call('feedback.admin.claim', HUB, { token, worker: 'ken-mac', v: 2 });
  mod.call('feedback.admin.claim', HUB, { token, worker: 'ken-mac', v: 3 });
  assert.equal(failsOld().length, old + 1);
  const claims = runSql().filter((c) => c.sql.includes("SET state = 'running'"));
  assert.deepEqual(claims.slice(-3).map((c) => c.args[1]), [1, 2, 3]);

  // run: heartbeats and finishing only by the worker that holds it; cancel from the panel.
  assert.equal(mod.call('feedback.admin.run', HUB, { token, id: 0, worker: 'ken-mac' }).error, 'bad_id');
  assert.equal(mod.call('feedback.admin.run', HUB, { token, id: 3, worker: 'ken-mac', state: 'running' }).error, 'bad_state');
  assert.equal(mod.call('feedback.admin.run', HUB, { token, id: 3, state: 'done' }).error, 'bad_worker');
  mod.nk.onSql(/UPDATE game\.feedback_run SET heartbeat_at = now\(\)/, []);
  assert.equal(mod.call('feedback.admin.run', HUB, { token, id: 3, worker: 'other-mac' }).error, 'not_running');
  mod.nk.onSql(/UPDATE game\.feedback_run SET heartbeat_at = now\(\)/, () => [RUN({ state: 'done', worker: 'ken-mac', summary: 'ok' })]);
  const done = mod.call('feedback.admin.run', HUB, { token, id: 3, worker: 'ken-mac', state: 'done', summary: '  2 resolved, 1 fixed  ' });
  assert.equal((done.run as Record<string, unknown>).state, 'done');
  const fin = runSql().filter((c) => c.sql.includes('SET heartbeat_at')).pop()!;
  assert.match(fin.sql, /WHERE id = \$1 AND worker = \$2 AND state = 'running'/);
  assert.deepEqual([...fin.args], [3, 'ken-mac', 'done', '2 resolved, 1 fixed']);
  mod.nk.onSql(/SET state = 'canceled'/, () => [RUN({ state: 'canceled' })]);
  assert.equal(((mod.call('feedback.admin.run', HUB, { token, id: 3, state: 'canceled' }).run) as Record<string, unknown>).state, 'canceled');
  const cancel = runSql().filter((c) => c.sql.includes("SET state = 'canceled'")).pop()!;
  assert.match(cancel.sql, /state IN \('queued', 'running'\)/);
  assert.deepEqual([...cancel.args], [3, 'Canceled by 333.']);
}

// The run, live (migration 0080): the worker's activity report, and the owner's messages to a
// run in flight, each queued → sent → seen, or missed.
{
  const all = (mod.global.HubSchema as { all(): { id: string; statements: string[] }[] }).all();
  const sql = all.find((m) => m.id === '0080_feedback_run_live')!.statements.join('\n');
  assert.ok(all.map((m) => m.id).indexOf('0080_feedback_run_live') > all.map((m) => m.id).indexOf('0079_feedback_check_prompt'));
  assert.match(sql, /ADD COLUMN IF NOT EXISTS activity text NOT NULL DEFAULT ''/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS steer boolean NOT NULL DEFAULT false/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS game\.feedback_run_message[\s\S]*REFERENCES game\.feedback_run\(id\) ON DELETE CASCADE[\s\S]*CHECK \(state IN \('queued', 'sent', 'seen', 'missed'\)\)/);

  const messageSql = () => mod.nk.sqlCalls.slice(runBase).filter((c) => c.sql.includes('game.feedback_run_message'));
  const MESSAGE = (over: Record<string, unknown> = {}) => ({ id: 5, body: 'Skip HUB-0002', by_name: '333', state: 'queued', created_at: '2026-11-21T17:00:00Z', ...over });

  // A worker that passes messages on says so when it claims (run.steer); one that does not gets
  // the messages that waited with the queued run marked missed.
  mod.nk.onSql(/UPDATE game\.feedback_run SET state = 'running'/, () => [RUN({ state: 'running', worker: 'ken-mac', steer: true })]);
  let before = messageSql().length;
  const claimed = mod.call('feedback.admin.claim', HUB, { token, worker: 'ken-mac', v: 3, prompts: true });
  assert.equal((claimed.run as Record<string, unknown>).steer, true);
  const claim = runSql().filter((c) => c.sql.includes("SET state = 'running'")).pop()!;
  assert.match(claim.sql, /steer = \$3::boolean/);
  assert.deepEqual([...claim.args], ['ken-mac', 3, true]);
  assert.equal(messageSql().length, before);
  mod.call('feedback.admin.claim', HUB, { token, worker: 'ken-mac', v: 3, prompts: 'yes' });
  assert.deepEqual([...runSql().filter((c) => c.sql.includes("SET state = 'running'")).pop()!.args], ['ken-mac', 3, false]);
  assert.match(messageSql().pop()!.sql, /SET state = 'missed' WHERE run_id = \$1 AND state = 'queued'/);

  // say: only into a run in flight whose worker passes messages on; a queued run takes it too.
  assert.equal(mod.call('feedback.admin.say', HUB, { token, id: 0, text: 'x' }).error, 'bad_id');
  assert.equal(mod.call('feedback.admin.say', HUB, { token, id: 3 }).error, 'bad_text');
  assert.equal(mod.call('feedback.admin.say', HUB, { token, id: 3, text: '   ' }).error, 'bad_text');
  assert.equal(mod.call('feedback.admin.say', HUB, { token, id: 3, text: 'x'.repeat(2001) }).error, 'text_too_long');
  mod.nk.onSql(/SELECT state, steer FROM game\.feedback_run WHERE id = \$1/, []);
  assert.equal(mod.call('feedback.admin.say', HUB, { token, id: 3, text: 'hi' }).error, 'not_running');
  mod.nk.onSql(/SELECT state, steer FROM game\.feedback_run WHERE id = \$1/, [{ state: 'done', steer: true }]);
  assert.equal(mod.call('feedback.admin.say', HUB, { token, id: 3, text: 'hi' }).error, 'not_running');
  mod.nk.onSql(/SELECT state, steer FROM game\.feedback_run WHERE id = \$1/, [{ state: 'running', steer: false }]);
  assert.equal(mod.call('feedback.admin.say', HUB, { token, id: 3, text: 'hi' }).error, 'prompts_off');
  mod.nk.onSql(/SELECT state, steer FROM game\.feedback_run WHERE id = \$1/, [{ state: 'running', steer: true }]);
  mod.nk.onSql(/count\(\*\) AS n FROM game\.feedback_run_message/, [{ n: 60 }]);
  assert.equal(mod.call('feedback.admin.say', HUB, { token, id: 3, text: 'hi' }).error, 'too_many');
  before = messageSql().filter((c) => c.sql.includes('INSERT')).length;
  assert.equal(before, 0);
  mod.nk.onSql(/count\(\*\) AS n FROM game\.feedback_run_message/, [{ n: 2 }]);
  mod.nk.onSql(/INSERT INTO game\.feedback_run_message/, (args) => [MESSAGE({ body: args[1] })]);
  const said = mod.call('feedback.admin.say', HUB, { token, id: 3, text: '  Skip HUB-0002.\nStart with the crash.  ' });
  assert.deepEqual(said.message, { id: 5, body: 'Skip HUB-0002.\nStart with the crash.', by: '333', state: 'queued', at: '2026-11-21T17:00:00Z' });
  const insert = messageSql().filter((c) => c.sql.includes('INSERT')).pop()!;
  assert.match(insert.sql, /FROM game\.feedback_run WHERE id = \$1 AND state IN \('queued', 'running'\)/);
  assert.deepEqual([...insert.args], [3, 'Skip HUB-0002.\nStart with the crash.', '333']);
  mod.nk.onSql(/SELECT state, steer FROM game\.feedback_run WHERE id = \$1/, [{ state: 'queued', steer: false }]);
  assert.equal(mod.call('feedback.admin.say', HUB, { token, id: 3, text: 'waits with the check' }).ok, true);
  // The run ended between the two statements: nothing is stored.
  mod.nk.onSql(/INSERT INTO game\.feedback_run_message/, []);
  assert.equal(mod.call('feedback.admin.say', HUB, { token, id: 3, text: 'hi' }).error, 'not_running');

  // A heartbeat stores the activity report, marks messages read or missed, turns the queued
  // ones "sent" and hands out every sent one, oldest first: again with each heartbeat until the
  // worker reports it read or missed, so an answer lost on the way is made up by the next.
  mod.nk.onSql(/UPDATE game\.feedback_run SET heartbeat_at = now\(\)/, () => [RUN({ state: 'running', worker: 'ken-mac', steer: true })]);
  mod.nk.onSql(/FROM game\.feedback_run_message WHERE run_id = \$1 AND state = 'sent' ORDER BY id/, () => [MESSAGE({ id: 8, body: 'first' }), MESSAGE({ id: 9, body: 'second' })]);
  before = mod.nk.sqlCalls.length;
  const activity = JSON.stringify({ v: 1, lead: { step: 'Bash: list', steps: 1, status: '' }, agents: [], feed: [], prs: [], result: null });
  const beat = mod.call('feedback.admin.run', HUB, { token, id: 3, worker: 'ken-mac', activity, seen: [5, 'x', -1, 6.9], missed: [7] });
  assert.deepEqual(beat.messages, [{ id: 8, body: 'first', by: '333' }, { id: 9, body: 'second', by: '333' }]);
  let calls = mod.nk.sqlCalls.slice(before);
  assert.deepEqual([...calls.find((c) => c.sql.includes('SET activity = $2'))!.args], [3, activity]);
  // Read and missed are recorded before the hand-out, so a message just reported is not sent again.
  const order = ["SET state = 'seen'", "SET state = 'missed'", "SET state = 'sent' WHERE run_id = $1 AND state = 'queued'", "state = 'sent' ORDER BY id"].map((part) => calls.findIndex((c) => c.sql.includes(part)));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.ok(order.every((at) => at >= 0));
  assert.deepEqual(mod.call('feedback.admin.run', HUB, { token, id: 3, worker: 'ken-mac' }).messages, beat.messages);
  assert.match(calls.find((c) => c.sql.includes("SET state = 'seen'"))!.sql, /WHERE run_id = \$1 AND state = 'sent' AND id IN \(5, 6\)$/);
  assert.match(calls.find((c) => c.sql.includes("SET state = 'missed'"))!.sql, /WHERE run_id = \$1 AND state = 'sent' AND id IN \(7\)$/);
  // A report that is not a JSON object, or is too long, is not stored; the heartbeat still counts.
  for (const bad of ['[1]', 'nope', '"text"', JSON.stringify({ x: 'y'.repeat(24000) }), 7]) {
    before = mod.nk.sqlCalls.length;
    assert.equal(mod.call('feedback.admin.run', HUB, { token, id: 3, worker: 'ken-mac', activity: bad }).ok, true, String(bad).slice(0, 20));
    assert.ok(!mod.nk.sqlCalls.slice(before).some((c) => c.sql.includes('SET activity')));
  }
  // A worker that passes no messages on is handed none.
  mod.nk.onSql(/UPDATE game\.feedback_run SET heartbeat_at = now\(\)/, () => [RUN({ state: 'running', worker: 'ken-mac', steer: false })]);
  before = mod.nk.sqlCalls.length;
  assert.deepEqual(mod.call('feedback.admin.run', HUB, { token, id: 3, worker: 'ken-mac' }).messages, []);
  assert.ok(!mod.nk.sqlCalls.slice(before).some((c) => c.sql.includes("SET state = 'sent'") || c.sql.includes("state = 'sent' ORDER BY id")));

  // Finishing or canceling a run: what the agent had not read by then is missed, and the last
  // report (what each agent did, the cost) is kept.
  mod.nk.onSql(/UPDATE game\.feedback_run SET heartbeat_at = now\(\)/, () => [RUN({ state: 'done', worker: 'ken-mac', steer: true })]);
  before = mod.nk.sqlCalls.length;
  assert.deepEqual(mod.call('feedback.admin.run', HUB, { token, id: 3, worker: 'ken-mac', state: 'done', summary: 'ok', activity, seen: [9] }).messages, []);
  calls = mod.nk.sqlCalls.slice(before);
  assert.ok(calls.some((c) => c.sql.includes('SET activity = $2')));
  assert.ok(!calls.some((c) => c.sql.includes("SET state = 'sent'")));
  assert.match(calls.at(-1)!.sql, /SET state = 'missed' WHERE run_id = \$1 AND state IN \('queued', 'sent'\)/);
  before = mod.nk.sqlCalls.length;
  mod.call('feedback.admin.run', HUB, { token, id: 3, state: 'canceled', activity, seen: [1] });
  calls = mod.nk.sqlCalls.slice(before);
  assert.ok(!calls.some((c) => c.sql.includes('SET activity') || c.sql.includes("SET state = 'seen'")));
  assert.match(calls.at(-1)!.sql, /SET state = 'missed' WHERE run_id = \$1 AND state IN \('queued', 'sent'\)/);

  // runs: the run in flight carries the report and the messages; with none in flight, the latest does.
  mod.nk.onSql(/SELECT activity FROM game\.feedback_run WHERE id = \$1/, [{ activity }]);
  mod.nk.onSql(/FROM game\.feedback_run_message WHERE run_id = \$1 ORDER BY id/, [MESSAGE({ state: 'seen' })]);
  mod.nk.onSql(/FROM game\.feedback_run ORDER BY id DESC LIMIT/, [RUN({ id: 4, state: 'running', steer: true }), RUN({ id: 3, state: 'done' })]);
  mod.nk.onSql(/FROM game\.feedback_run WHERE state IN \('queued', 'running'\)/, [RUN({ id: 4, state: 'running', steer: true })]);
  let live = mod.call('feedback.admin.runs', HUB, { token, limit: 10 });
  const active = live.active as Record<string, unknown>;
  assert.deepEqual((active.activity as Record<string, unknown>).lead, { step: 'Bash: list', steps: 1, status: '' });
  assert.deepEqual(active.messages, [{ id: 5, body: 'Skip HUB-0002', by: '333', state: 'seen', at: '2026-11-21T17:00:00Z' }]);
  assert.equal(active.steer, true);
  assert.equal((live.runs as Record<string, unknown>[])[0].activity, undefined);
  mod.nk.onSql(/FROM game\.feedback_run WHERE state IN \('queued', 'running'\)/, []);
  mod.nk.onSql(/SELECT activity FROM game\.feedback_run WHERE id = \$1/, [{ activity: 'not json' }]);
  live = mod.call('feedback.admin.runs', HUB, { token, limit: 10 });
  assert.equal(live.active, null);
  assert.equal((live.runs as Record<string, unknown>[])[0].activity, null);
  assert.equal(((live.runs as Record<string, unknown>[])[0].messages as unknown[]).length, 1);
  assert.equal((live.runs as Record<string, unknown>[])[1].messages, undefined);
}

// Pull requests: a note keeps the PR with its fix; the worker reports GitHub's state for it.
{
  const PR = 'https://github.com/crrreatorrr/Sproto-Coop-Battle/pull/42';
  const lastUpdate = () => mod.nk.sqlCalls.filter((c) => c.sql.includes('UPDATE game.feedback\n') || /UPDATE game\.feedback\s+SET status/.test(c.sql)).pop()!;
  mod.nk.onSql(/SELECT id, status, resolution, verification, fixed_commit, pr_url FROM game\.feedback/, () => [
    { id: 7, status: 'in_progress', resolution: '', verification: '', fixed_commit: '', pr_url: '' },
  ]);
  const base = { token, id: 'COOP-0001' };
  assert.equal(mod.call('feedback.admin.update', HUB, { ...base, prUrl: 'https://evil.example/pull/1' }).error, 'bad_pr_url');
  assert.equal(mod.call('feedback.admin.update', HUB, { ...base, prUrl: PR + '/files' }).error, 'bad_pr_url');
  assert.equal(mod.call('feedback.admin.update', HUB, { ...base, status: 'fixed', prUrl: PR }).ok, true);
  let u = lastUpdate();
  assert.equal(u.args[7], PR);
  // A new link resets the state; the same link keeps it.
  assert.match(u.sql, /pr_state = CASE WHEN pr_url = \$8 THEN pr_state ELSE '' END/);
  // A PR link given as the fixing commit becomes the PR when the note has none.
  assert.equal(mod.call('feedback.admin.update', HUB, { ...base, status: 'fixed', fixedCommit: PR }).ok, true);
  u = lastUpdate();
  assert.deepEqual([u.args[4], u.args[7]], [PR, PR]);
  // "" clears it.
  assert.equal(mod.call('feedback.admin.update', HUB, { ...base, prUrl: '' }).ok, true);
  assert.equal(lastUpdate().args[7], '');

  // prstate: admin only, checked input, one statement per PR, history on a change of state.
  assert.equal(mod.call('feedback.admin.prstate', HUB, { prs: [] }).error, 'unauthorized');
  assert.equal(mod.call('feedback.admin.prstate', HUB, { token }).error, 'bad_prs');
  assert.equal(mod.call('feedback.admin.prstate', HUB, { token, prs: [{ url: PR, state: 'approved' }] }).error, 'bad_pr_state');
  assert.equal(mod.call('feedback.admin.prstate', HUB, { token, prs: [{ url: 'nope', state: 'open' }] }).error, 'bad_pr_url');
  mod.nk.onSql(/UPDATE game\.feedback f SET pr_state/, () => [{ n: 2 }]);
  const r = mod.call('feedback.admin.prstate', HUB, { token, prs: [{ url: PR, state: 'merged' }, { url: PR.replace('42', '43'), state: 'open' }] });
  assert.deepEqual(r, { ok: true, updated: 4 });
  const ps = mod.nk.sqlCalls.filter((c) => c.sql.includes('UPDATE game.feedback f SET pr_state'));
  assert.deepEqual([...ps[ps.length - 2]!.args], [PR, 'merged', '333']);
  assert.match(ps[0]!.sql, /'PR ' \|\| \$2 FROM u WHERE was <> \$2/);
}

// Deleting: admin only, checked ids, one statement for the lot; only notes that existed are reported.
{
  const deletes = () => mod.nk.sqlCalls.filter((c) => c.sql.includes('DELETE FROM game.feedback WHERE public_id'));
  assert.equal(mod.call('feedback.admin.delete', HUB, { ids: ['HUB-0001'] }).error, 'unauthorized');
  assert.equal(mod.call('feedback.admin.delete', HUB, { token }).error, 'bad_ids');
  assert.equal(mod.call('feedback.admin.delete', HUB, { token, ids: [] }).error, 'bad_ids');
  assert.equal(mod.call('feedback.admin.delete', HUB, { token, ids: ['HUB-0001', "x'; DROP"] }).error, 'bad_id');
  assert.equal(mod.call('feedback.admin.delete', HUB, { token, ids: Array.from({ length: 101 }, (_, i) => `HUB-${1000 + i}`) }).error, 'too_many');
  assert.equal(deletes().length, 0);
  mod.nk.onSql(/DELETE FROM game\.feedback WHERE public_id/, () => [{ public_id: 'COOP-0001' }, { public_id: 'HUB-0002' }]);
  const r = mod.call('feedback.admin.delete', HUB, { token, ids: ['coop-0001', 'HUB-0002', 'HUB-0002', 'HUB-9999'] });
  assert.deepEqual(r, { ok: true, deleted: ['COOP-0001', 'HUB-0002'] });
  assert.equal(deletes().length, 1);
  assert.deepEqual([...deletes()[0]!.args], ['["COOP-0001","HUB-0002","HUB-9999"]']);
}

console.log('feedback ok');
