// SRV-012: the storage hooks refused only the protected collections, so a client could write any
// other collection (A12 wrote srv_junk), and POST /v2/group made groups the hub never uses (A11).
import assert from 'node:assert/strict';
import { loadModule } from './harness';

const USER = '11111111-1111-4111-8111-111111111111';
const mod = loadModule();
const hub = { userId: USER, vars: { scope: 'hub' } };
const refusal = (fn: () => unknown): { message?: string; code?: number } | null => {
  try {
    fn();
  } catch (e) {
    return e as { message?: string; code?: number };
  }
  return null;
};

for (const [hook, field] of [['registerBeforeWriteStorageObjects', 'objects'], ['registerBeforeDeleteStorageObjects', 'objectIds']] as const) {
  for (const collection of ['srv_junk', 'metaverse', 'pb_online', 'pb_character', 'save']) {
    const e = refusal(() => mod.before(hook, hub, { [field]: [{ collection, key: 'k', value: '{}' }] }));
    assert.equal(e?.message, 'storage_rpc_only', `${hook} ${collection}`);
    assert.equal(e?.code, 7, 'PERMISSION_DENIED');
  }
  assert.equal(refusal(() => mod.before(hook, hub, { [field]: [{ key: 'k' }] }))?.message, 'storage_rpc_only', 'no collection');
  // The protected collections keep their own codes.
  assert.equal(refusal(() => mod.before(hook, hub, { [field]: [{ collection: 'pets', key: 'owned' }] }))?.message, 'pet_storage_rpc_only');
  assert.equal(refusal(() => mod.before(hook, hub, { [field]: [{ collection: 'coop_verified_progress', key: USER }] }))?.message, 'coop_progress_server_only');
  // An empty request is a no-op and passes.
  assert.deepEqual(mod.before(hook, hub, { [field]: [] }), { [field]: [] });
}

for (const hook of ['registerBeforeCreateGroup', 'registerBeforeUpdateGroup', 'registerBeforeJoinGroup', 'registerBeforeAddGroupUsers', 'registerBeforePromoteGroupUsers', 'registerBeforeDemoteGroupUsers']) {
  const e = refusal(() => mod.before(hook, hub, { name: 'srv group', open: true }));
  assert.equal(e?.message, 'groups_closed', hook);
  assert.equal(e?.code, 7);
}

console.log('client storage and group hooks ok');
