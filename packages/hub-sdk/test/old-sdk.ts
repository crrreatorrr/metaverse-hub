// The real SDK 0.16.1, which nine games had when 0.17.0 came out. Used by outbox-0.16.test.ts and compat-0.16.test.ts.
//
// - fixtures/hub-sdk-0.16.1.iife.js.gz: `node scripts/build-sdk-iife.mjs --out` at c5e1ddf, byte for byte the
//   classic script in those games.
// - fixtures/hub-sdk-0.16.1.d.ts.json.gz: the declarations in their vendor/hub-sdk/dist, as path → text.
// Never rebuild either.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { MockHub } from '../src/entry/mock';
import * as today from '../src/index';

const fixture = (name: string): Buffer => gunzipSync(readFileSync(new URL(`./fixtures/${name}.gz`, import.meta.url)));

export const OLD_SCRIPT = fixture('hub-sdk-0.16.1.iife.js').toString('utf8');
assert.equal(createHash('sha256').update(OLD_SCRIPT).digest('hex'), '20816f2b4334afbe63f46001575270cd7f8ce20c89f5bd84369d98b6343fe9d2', 'the fixture is the 0.16.1 classic script');
export const oldDeclarations = (): Record<string, string> => JSON.parse(fixture('hub-sdk-0.16.1.d.ts.json').toString('utf8')) as Record<string, string>;

export type Version = '0.16.1' | 'today';

/** A new page's copy of the SDK: 0.16.1 gets fresh module state, as in a browser. */
export function loadSdk(version: Version): typeof today {
  return version === 'today' ? today : (new Function(`${OLD_SCRIPT}\nreturn HubSDK;`)() as typeof today);
}

/** The mock hub over HTTP. Each SDK copy then uses its own client and its own error class, as in production. */
export async function askOverHttp({ client }: MockHub, path: string, body: Record<string, unknown>, token: string): Promise<Response> {
  try {
    if (path.startsWith('/v2/rpc/')) return Response.json(await client.rpc(decodeURIComponent(path.slice('/v2/rpc/'.length)), body, { token }));
    const auth = path.endsWith('/session/refresh')
      ? await client.sessionRefresh!(String(body.token))
      : await client.authenticateCustom!(String(body.id), false, body.vars as Record<string, string>);
    return Response.json({ token: auth.token, refresh_token: auth.refreshToken });
  } catch (error) {
    if (!(error instanceof today.HubSdkError)) throw error;
    if (error.status !== undefined) return new Response(error.message, { status: error.status });
    return Response.json({ ...error.details, error: error.code, message: error.message });
  }
}
