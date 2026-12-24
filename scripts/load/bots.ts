// Parts the load scripts share: plaza-bots.ts, coop-bots.ts and mixed.ts. Nothing here runs on import.
import { randomUUID } from 'node:crypto';
import { createNakamaClient, HubSdkError, userIdFromToken, type MatchHandle, type NakamaClient } from '../../packages/hub-sdk/src/index';

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The value below which `p` percent of the values lie. 0 for an empty list. */
export function pct(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? 0;
}

/** A device id for a new guest account. The `load-` start marks the accounts bots leave behind. */
export function guestDeviceId(): string {
  return `load-${randomUUID()}`;
}

/** Follows no redirect: a server that points somewhere else must not take the bots there. */
export const directFetch: typeof fetch = (input, init) => fetch(input, { ...init, redirect: 'error' });

export interface Session { token: string; refreshToken: string; userId: string }

/** The SDK's client, and the log-in with a name and password, which only the hub's own page has (apps/hub/src/auth.ts). */
export interface BotClient extends NakamaClient {
  logIn(username: string, password: string): Promise<Session>;
}

export function botClient(serverUrl: string, serverKey: string, requestTimeoutMs = 15_000): BotClient {
  return {
    ...createNakamaClient({ serverUrl, serverKey, fetchImpl: directFetch, requestTimeoutMs }),
    async logIn(username, password) {
      const response = await directFetch(`${serverUrl.replace(/\/$/, '')}/v2/account/authenticate/email?${new URLSearchParams({ create: 'false', username })}`, {
        method: 'POST',
        headers: { Authorization: `Basic ${btoa(`${serverKey}:`)}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: '', password }),
        signal: AbortSignal.timeout(requestTimeoutMs),
      });
      const text = await response.text();
      if (!response.ok) throw new HubSdkError('auth_failed', text || `HTTP ${response.status}`, response.status);
      const { token, refresh_token } = JSON.parse(text) as { token: string; refresh_token: string };
      return { token, refreshToken: refresh_token, userId: userIdFromToken(token) };
    },
  };
}

export interface WireBytes { down: number; up: number }

/** Counts bytes on the wire by wrapping the global WebSocket. */
export function countingSocket(stats: WireBytes): new (url: string) => WebSocket {
  const Base = globalThis.WebSocket;
  return class extends Base {
    constructor(url: string) {
      super(url);
      this.addEventListener('message', (e) => {
        stats.down += typeof e.data === 'string' ? Buffer.byteLength(e.data) : (e.data as ArrayBuffer).byteLength ?? 0;
      });
    }
    send(data: string) {
      stats.up += Buffer.byteLength(data);
      super.send(data);
    }
  } as unknown as new (url: string) => WebSocket;
}

/** Plaza opcodes (apps/hub/src/net/protocol.ts). */
export const PLAZA_OP = { POSE: 1, SNAPSHOT: 2, DELTA: 3, TRAVEL: 7, REPLACED: 8 } as const;
export const PLAZA_POSE_MS = 100;

/**
 * One plaza player's poses, asked for every PLAZA_POSE_MS. A walking bot circles and sends each time;
 * a standing one only sends the 1 Hz keepalive, and gets null in between.
 */
export function plazaWalk(moving: boolean): () => number[] | null {
  let a = Math.random() * Math.PI * 2;
  const r = 5 + Math.random() * 30;
  let t = 0;
  return () => {
    t += 1;
    if (moving) a += 0.02;
    if (!moving && t % 10 !== 0) return null;
    return [Math.round(Math.cos(a) * r * 100), 178, Math.round((30 + Math.sin(a) * r) * 100), Math.round(((a % (Math.PI * 2)) / (Math.PI * 2)) * 256) & 255, moving ? 1 : 0];
  };
}

/** Coop Battle opcodes (server/modules/src/games/coop_protocol.ts). */
export const COOP_OP = {
  HELLO: 1, WELCOME: 2, READY: 3, START: 4, INPUT: 10, SNAPSHOT: 11, REJECT: 13, RESUME: 14, END: 15, RELEASE: 16, PING: 17, PONG: 18, RECEIPT: 20,
} as const;
export const COOP_DEVICE = 'k1';

export interface CoopPin { protocol: number; fingerprint: string }

/** Polls until `opCode` arrived in `mail`; false after `timeoutMs`. */
export async function mailHas(mail: readonly number[], opCode: number, timeoutMs = 4000): Promise<boolean> {
  const from = Date.now();
  while (!mail.includes(opCode) && Date.now() - from < timeoutMs) await sleep(30);
  return mail.includes(opCode);
}

/** Takes one keyboard seat in a coop room: HELLO, then the server's WELCOME. */
export function coopHello(match: MatchHandle, pin: CoopPin): void {
  match.send(COOP_OP.HELLO, { t: 'hello', protocol: pin.protocol, fingerprint: pin.fingerprint, devices: [COOP_DEVICE] });
}

/** The match starts once every seated player has said ready. */
export function coopReady(match: MatchHandle): void {
  match.send(COOP_OP.READY, { t: 'ready' });
}
