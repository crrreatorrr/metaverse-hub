// 0.15.0: the hub answers an unexpected server failure with a 2xx
// { error: 'rpc_failed', message: 'internal', status: 500 } body instead of an HTTP 500, so no
// stack trace reaches the client (SRV-017). The SDK reads it as the same error the HTTP 500 gave.
import assert from 'node:assert/strict';
import { HubSdkError, createNakamaClient } from '../src/index';

function jsonFetch(body: unknown, status = 200): typeof fetch {
  return (async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
}

async function rejection(body: unknown, status = 200): Promise<HubSdkError> {
  const client = createNakamaClient({ serverUrl: 'https://hub.test', fetchImpl: jsonFetch(body, status) });
  try {
    await client.rpc('tickets.earn', {}, { token: 't' });
  } catch (error) {
    assert.ok(error instanceof HubSdkError);
    return error;
  }
  return assert.fail('did not reject');
}

// The new body and the HTTP 500 it replaces give the same code, status and retryable.
const body = await rejection({ error: 'rpc_failed', message: 'internal', status: 500 });
const http = await rejection({ code: 13, message: 'internal' }, 500);
assert.equal(body.code, 'rpc_failed');
assert.equal(body.status, 500);
assert.equal(body.retryable, true);
assert.equal(body.message, 'internal');
assert.deepEqual([body.code, body.status, body.retryable], [http.code, http.status, http.retryable]);

// Only an rpc_failed body names a status, and only an HTTP error status counts.
for (const [label, wire] of [
  ['a hub code', { error: 'ticket_used', message: 'ticket_used', status: 500 }],
  ['status 200', { error: 'rpc_failed', message: 'internal', status: 200 }],
  ['status as text', { error: 'rpc_failed', message: 'internal', status: '500' }],
  ['status 600', { error: 'rpc_failed', message: 'internal', status: 600 }],
  ['no status', { error: 'rpc_failed', message: 'internal' }],
] as const) {
  const error = await rejection(wire);
  assert.equal(error.code, wire.error, label);
  assert.equal(error.status, undefined, label);
  assert.equal(error.retryable, false, label);
}

console.log('sdk 0.15 ok');
