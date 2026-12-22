// 2026-12-01 sweep fixes on the server:
// - migration 0083: Fighter wager pair limit skips refunded wagers; apply_event stores a cap refusal
//   under its key, answers tickets: 0 for a paying rule that paid nothing, and takes p_no_pay.
// - session.event passes p_no_pay for God Mode while trust_godmode_tickets is on.
// - Error bodies keep verseCapLeft, tickets and retryAt (too_soon, maintenance).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadModule } from './harness';

const U = '00000000-0000-4000-8000-0000000012a1';
const SID = '00000000-0000-4000-9000-0000000012a1';
const ctx = (game: string) => ({ userId: U, vars: { scope: 'game', game, sid: SID } });

function load(on: string[] = []) {
  const mod = loadModule();
  mod.nk.onSql(/FROM game\.server_flags/, (args) => (on.includes(String((args as unknown[])[0])) ? [{ result: JSON.stringify({ state: 'on', allowlist: [], percent: 0 }) }] : []));
  mod.nk.onSql(/game\.apply_event/, () => [{ result: JSON.stringify({ tickets: 0 }) }]);
  mod.nk.onSql(/game\.earn_tickets/, () => [{ result: JSON.stringify({ balance: 10, capped: false }) }]);
  mod.nk.onSql(/opened_at\)\)::float8/, () => [{ age: '5' }]);
  return mod;
}

function applyCalls(mod: ReturnType<typeof load>) {
  return mod.nk.sqlCalls.filter((call) => call.sql.includes('SELECT game.apply_event('));
}

// Migration 0083.
{
  const mod = load();
  const HubSchema = mod.global.HubSchema as { all(): { id: string; statements: string[] }[] };
  const all = JSON.parse(JSON.stringify(HubSchema.all())) as { id: string; statements: string[] }[];
  const ids = all.map((row) => row.id);
  const row = all.find((r) => r.id === '0083_ticket_wager_fixes');
  assert.ok(row, '0083 registered');
  assert.equal(ids.filter((id) => id.startsWith('0083_')).length, 1);
  assert.ok(ids.indexOf('0083_ticket_wager_fixes') > ids.indexOf('0081_sproto_racer'));
  // migrationIds() only sees a string-literal id. A constant is applied by Nakama
  // and then left recorded when an earlier migration is replayed, so the boot refuses.
  const economy = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../modules/src/games/hub_economy_fixes.ts'), 'utf8');
  assert.match(economy, /HubSchema\.register\(\s*\{\s*id:\s*"0083_ticket_wager_fixes"/);
  const sql = row.statements.join('\n');
  assert.match(row.statements[0]!, /^DROP FUNCTION IF EXISTS game\.apply_event\(uuid, uuid, text, text, jsonb, text, text, bigint\)$/);
  assert.match(sql, /p_seq bigint DEFAULT NULL,\s*p_no_pay boolean DEFAULT false/);
  // Cap refusal: stored under the key, with tickets 0 and the Relic flag.
  const cap = sql.slice(sql.indexOf("IN ('session_ticket_cap', 'daily_ticket_cap')"));
  const capBlock = cap.slice(0, cap.indexOf('END IF;\n             RETURN v_credit;'));
  assert.match(capBlock, /claim_event_relic/);
  assert.match(capBlock, /'relic_granted', v_relic IS NOT NULL, 'tickets', 0/);
  assert.match(capBlock, /INSERT INTO game\.idempotency \(user_id, key, rpc, req_hash, response\)\s*VALUES \(p_user_id, p_idem_key, 'session\.event', v_hash, v_response\)/);
  assert.match(capBlock, /UPDATE game\.game_session SET event_seq = p_seq/);
  assert.match(sql, /ELSIF v_rule_paying THEN\s*--[^\n]*\n\s*v_response := v_response \|\| jsonb_build_object\('tickets', 0\)/);
  assert.match(sql, /IF p_no_pay THEN\s*v_pay := NULL;\s*v_rule_bucket := NULL;/);
  // The God Mode skip comes before any credit is taken.
  assert.ok(sql.indexOf('IF p_no_pay THEN') < sql.indexOf('game.take_ticket_credit'));
  // Wager pair limit.
  assert.match(sql, /FROM game\.sproto_wager\s*WHERE created_at >= v_day AND status <> 'refunded'/);
  assert.equal(/UPDATE game\.(tickets|sproto_wager|relic)|DELETE FROM/.test(sql), false, 'no stored row is rewritten');
}

// session.event: God Mode pays nothing only while the flag is on.
{
  const off = load();
  off.call('session.event', ctx('sproto'), { eventId: 'sproto.boss_defeated', data: { boss: 'tinubu', elapsed: 60, godMode: true }, key: 'g1' });
  assert.equal(applyCalls(off).at(-1)!.args[8], false, 'flag off: God Mode still pays as before');
  const on = load(['trust_godmode_tickets']);
  on.call('session.event', ctx('sproto'), { eventId: 'sproto.boss_defeated', data: { boss: 'tinubu', elapsed: 60, godMode: true }, key: 'g2' });
  assert.equal(applyCalls(on).at(-1)!.args[8], true, 'data.godMode');
  on.call('session.event', ctx('sproto'), { eventId: 'sproto.boss_defeated', data: { boss: 'tinubu', elapsed: 60 }, key: 'g3', godMode: true });
  assert.equal(applyCalls(on).at(-1)!.args[8], true, 'body.godMode (SDK 0.12.0)');
  on.call('session.event', ctx('sproto'), { eventId: 'sproto.boss_defeated', data: { boss: 'tinubu', elapsed: 60 }, key: 'g4' });
  assert.equal(applyCalls(on).at(-1)!.args[8], false, 'an ordinary win pays');
  // godMode is not hashed: the same key with and without it is the same request.
  const hashes = on.nk.sqlCalls.filter((c) => c.sql.includes('SELECT game.apply_event(')).map((c) => c.args[6]);
  assert.equal(hashes[1], hashes[2]);
}

// Error bodies keep the fields 0.12.0 SDKs read.
{
  const mod = load();
  mod.nk.onSql(/game\.apply_event/, () => [{ result: JSON.stringify({ error: 'daily_ticket_cap', dailyCapLeft: 0, capLeft: 0, relic_granted: true, tickets: 0 }) }]);
  const capped = mod.call<{ error?: string; relic_granted?: boolean; tickets?: number; capLeft?: number }>('session.event', ctx('sproto'), { eventId: 'sproto.boss_defeated', data: { boss: 'tinubu', elapsed: 60 }, key: 'c1' });
  assert.equal(capped.error, 'daily_ticket_cap');
  assert.equal(capped.relic_granted, true);
  assert.equal(capped.tickets, 0);
  assert.equal(capped.capLeft, 0);
  mod.nk.onSql(/game\.exchange_tickets\(/, () => [{ result: JSON.stringify({ error: 'verse_cap', verseCapLeft: 2 }) }]);
  const exchange = mod.call<{ error?: string; verseCapLeft?: number }>('tickets.exchange', ctx('nobu'), { tickets: 100, key: 'x1' });
  assert.equal(exchange.error, 'verse_cap');
  assert.equal(exchange.verseCapLeft, 2, 'tickets.exchange keeps verseCapLeft');
}
{
  const mod = load(['trust_min_session']);
  const before = Date.now();
  const soon = mod.call<{ error?: string; retryAt?: number }>('tickets.earn', ctx('nobu'), { amount: 10, reason: 'win', key: 's1' });
  assert.equal(soon.error, 'too_soon');
  assert.ok(typeof soon.retryAt === 'number' && soon.retryAt >= before + 14_000 && soon.retryAt <= Date.now() + 16_000, `retryAt ${soon.retryAt}`);
}
{
  const mod = load();
  const Maint = mod.global.Maint as { deny(nk: unknown): string | null };
  const server = { userId: '', vars: {} as Record<string, string> };
  const deadline = Math.floor(Date.now() / 1000) + 120;
  assert.equal(mod.call<{ ok?: boolean }>('maint.begin', server, { reason: 'deploy', deadline }).ok, true);
  const denied = JSON.parse(Maint.deny(mod.nk)!) as { error: string; retryAt: number };
  assert.equal(denied.error, 'maintenance');
  assert.equal(denied.retryAt, deadline * 1000);
}
console.log('sweep 1201 server tests ok');
