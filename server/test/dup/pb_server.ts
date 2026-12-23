/**
 * The People's Bitcoin server, for the cases that need PB Tickets, PB shop trades or PB quests.
 *
 * A PB browser may not call tickets.earn, tickets.spend, tickets.sell or session.event
 * (pb_client.ts proves it over HTTP). Only the pb_world match does those, through HubEconomy and
 * HubRpc.grantEvent. This file runs those same functions from the built module, and runs the SQL
 * they issue on the real Postgres, so caps, idempotency, races, fault points and grants are the
 * shipped ones. No test-only RPC exists on the server.
 *
 * `call`, `earn` and `outboxSend` match harness.ts. They take the server path only for those four
 * names with a People's Bitcoin game token; every other call is the ordinary client RPC.
 */
import { createHash } from 'node:crypto';
import { loadModule } from '../unit/harness.ts';
import * as harness from './harness.ts';
import type { RpcBody, RpcResult } from './harness.ts';

export const PB = 'peoples-bitcoin';
const SERVER_PATH = new Set(['tickets.earn', 'tickets.spend', 'tickets.sell', 'session.event']);

interface Who {
  userId: string;
  sid: string;
  game: string;
}

interface Nk {
  sqlQuery(sql: string, args: unknown[]): unknown[];
  sha256Hash(input: string): string;
  storageWrite(writes: unknown[]): unknown[];
}

type Answer = Record<string, unknown>;

interface ServerModule {
  HubEconomy: {
    earn(nk: Nk, who: Who, amount: number, reason: string, key: string): Answer;
    spend(nk: Nk, who: Who, shopId: string, itemId: string, packs: number, key: string): Answer;
    sell(nk: Nk, who: Who, shopId: string, itemId: string, packs: number, key: string): Answer;
  };
  HubRpc: {
    grantEvent(nk: Nk, logger: object, who: Who, eventId: string, data: object, key: string): Answer;
  };
}

let loaded: ServerModule | undefined;
function serverModule(): ServerModule {
  loaded ??= loadModule({ noInit: true }).global as unknown as ServerModule;
  return loaded;
}

const quiet = { debug() {}, info() {}, warn() {}, error() {} };

function pbSession(token: string | undefined): Who | null {
  const part = token?.split('.')[1];
  if (!part) return null;
  const claims = JSON.parse(Buffer.from(part, 'base64url').toString()) as { uid?: string; vrs?: Record<string, string> };
  if (claims.vrs?.game !== PB) return null;
  return { userId: claims.uid ?? '', sid: claims.vrs.sid ?? '', game: PB };
}

function literal(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  return `'${String(value).replaceAll("'", "''")}'`;
}

function bind(sql: string, args: unknown[]): string {
  return sql.replace(/\$(\d+)/g, (_match, index: string) => literal(args[Number(index) - 1]));
}

/** Thrown out of sqlQuery to hand a statement to the async runner below. */
class NeedsSql {
  constructor(readonly sql: string) {}
}

/**
 * Nakama's sqlQuery is synchronous and psql here is not, so `run` is replayed: each statement it
 * has not seen an answer for stops it, runs on Postgres, and the next pass gets the row. The module
 * code between statements is pure, and each statement runs exactly once.
 */
async function onPostgres(run: (nk: Nk) => Answer): Promise<Answer> {
  const rows: string[] = [];
  for (;;) {
    let next = 0;
    try {
      return run({
        sqlQuery(sql, args) {
          const seen = rows[next];
          next += 1;
          if (seen === undefined) throw new NeedsSql(bind(sql, args));
          return [{ result: seen }];
        },
        sha256Hash: (input) => createHash('sha256').update(input).digest('hex'),
        storageWrite: () => [],
      });
    } catch (stop) {
      if (!(stop instanceof NeedsSql)) throw stop;
      rows.push(await harness.psqlAsync(stop.sql));
    }
  }
}

async function serverCall(name: string, body: Record<string, unknown>, who: Who): Promise<RpcResult> {
  const { HubEconomy, HubRpc } = serverModule();
  const key = body.key as string;
  const shop = [body.shop_id as string, body.item_id as string, body.packs as number, key] as const;
  let answer: Answer;
  try {
    answer = await onPostgres((nk) => {
      if (name === 'tickets.earn') return HubEconomy.earn(nk, who, body.amount as number, body.reason as string, key);
      if (name === 'tickets.spend') return HubEconomy.spend(nk, who, ...shop);
      if (name === 'tickets.sell') return HubEconomy.sell(nk, who, ...shop);
      return HubRpc.grantEvent(nk, quiet, who, body.eventId as string, body.data as object, key);
    });
  } catch (error) {
    // A raised statement: what a guarded RPC would answer, so faulted() reads both the same.
    return { status: 200, body: { error: 'rpc_failed', status: 500, message: error instanceof Error ? error.message : String(error) } };
  }
  if (typeof answer.error === 'string' && answer.message === undefined) answer.message = answer.error;
  // Through JSON, as over HTTP: arrays made inside the module's VM are not deepStrictEqual to ours.
  return { status: 200, body: JSON.parse(JSON.stringify(answer)) as RpcBody };
}

export async function call(name: string, body: object, token?: string): Promise<RpcResult> {
  const who = SERVER_PATH.has(name) ? pbSession(token) : null;
  return who ? serverCall(name, body as Record<string, unknown>, who) : harness.call(name, body, token);
}

export function earn(token: string, amount: number, reason: string, key: string): Promise<RpcResult> {
  return harness.earn(token, amount, reason, key, call);
}

export function outboxSend(name: string, body: object, token: string, opts?: { loseFirst?: boolean }): Promise<RpcResult> {
  return harness.outboxSend(name, body, token, opts, call);
}
