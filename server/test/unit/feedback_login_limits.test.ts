// SRV-016: feedback.admin.login had a server-wide bucket of 60 tries per ten minutes on top of
// the 10 per user. Guests are free, so six of them could keep the admin locked out for good.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadModule } from './harness';

const mod = loadModule();
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
mod.nk.onSql(/FROM game\.feedback_admin/, (args) => (args[0] === '333' ? [{ pass_sha256: sha('hub-feedback-admin:333') }] : []));
const Feedback = mod.global.HubFeedback as { adminLogin(ctx: unknown, logger: unknown, nk: unknown, payload: string): string };
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const login = (user: number, ip: string | undefined, pass: string) => {
  const ctx = { ...mod.ctx({ userId: uid(user), vars: { scope: 'hub' } }), ...(ip === undefined ? {} : { clientIp: ip }) };
  return JSON.parse(Feedback.adminLogin(ctx, mod.logger, mod.nk, JSON.stringify({ user: '333', pass }))) as { ok?: boolean; error?: string };
};

// Six guests on six addresses each spend their ten tries.
for (let g = 1; g <= 6; g += 1) {
  for (let i = 0; i < 10; i += 1) assert.equal(login(g, `198.51.100.${g}`, 'wrong').error, 'bad_login');
  assert.equal(login(g, `198.51.100.${g}`, 'wrong').error, 'rate_limited', 'per-user limit');
}
// The admin, on another address, still gets in.
assert.equal(login(100, '203.0.113.7', '333').ok, true, 'other players cannot lock the admin out');
// So does an admin session that has no reported address.
assert.equal(login(101, undefined, '333').ok, true);

// One address is capped across its sessions: 30 tries, then refused, even with the right password.
for (let i = 0; i < 30; i += 1) assert.notEqual(login(200 + Math.floor(i / 10), '192.0.2.9', 'wrong').error, 'rate_limited', `try ${i}`);
assert.equal(login(203, '192.0.2.9', '333').error, 'rate_limited', 'per-address limit');
assert.equal(login(203, '192.0.2.10', '333').ok, true, 'another address is unaffected');

console.log('feedback admin login limits ok');
