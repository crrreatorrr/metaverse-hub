import { HubSdkError, bodyStatus, errorDetails, timeoutError } from './errors';
import { base64UrlToBytes } from './ticket';

/**
 * Local compose origin. Credentials are not embedded: the app passes `serverKey`
 * (dev builds inject the compose server key).
 */
export const LOCAL_NAKAMA: {
  readonly serverUrl: 'http://127.0.0.1:7350';
  readonly serverKey: '';
  readonly [extra: string]: string;
} = {
  serverUrl: 'http://127.0.0.1:7350',
  serverKey: '',
};

export interface NakamaRpcOptions {
  token?: string;
  keepalive?: boolean;
  /**
   * Abort this request after this many ms with a retryable `HubSdkError('timeout')` (0.12.0).
   * Defaults to the client's `requestTimeoutMs`. 0 means no timeout (feedback uploads).
   */
  timeoutMs?: number;
  /**
   * Treat a 200 with an empty body as a failed request (0.16.1): `rpc_failed`, status 502, retryable.
   * The outbox sets it, so a reward is not dropped as delivered on an answer the hub never gives.
   */
  needsAnswer?: boolean;
}

/** Default per-request timeout for Nakama HTTP calls (0.12.0). */
export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

export interface CustomAuthResult {
  token: string;
  refreshToken: string;
  userId: string;
}

export interface NakamaClient {
  authenticateDevice(deviceId: string, vars?: Record<string, string>): Promise<{ token: string; userId: string }>;
  /**
   * Optional so existing test doubles that only stub `rpc` still typecheck.
   * `createNakamaClient` always implements it.
   */
  authenticateCustom?(id: string, create?: boolean, vars?: Record<string, string>): Promise<CustomAuthResult>;
  rpc<T>(id: string, body: object, opts?: NakamaRpcOptions): Promise<T>;
  /** POST /v2/account/session/refresh with the server key. Optional so older doubles still typecheck. */
  sessionRefresh?(refreshToken: string): Promise<{ token: string; refreshToken: string }>;
  /**
   * For a hub that is not the one this browser plays on (0.17.0): unsent rewards are kept in this map, not in
   * the browser's shared outbox, and rows of that outbox are not sent to this client. `createMockHub()` sets it.
   */
  readonly outbox?: Map<string, unknown>;
}

export interface NakamaClientOptions {
  serverUrl: string;
  serverKey?: string;
  fetchImpl?: typeof fetch;
  /**
   * Per-request timeout in ms for auth, refresh and RPC calls (0.12.0). Default 15000. A request with
   * no answer by then is aborted and rejects with a retryable `HubSdkError` code `timeout`
   * (`details.timeoutMs`). 0 turns the timeout off.
   */
  requestTimeoutMs?: number;
  /** Ignored. The client sends the server key only. */
  [extra: string]: unknown;
}

export interface ProfileResult {
  playerId: string;
  relics: string[];
  gameBeaten: string[];
  scope: string;
  verse?: number;
  verseEarned?: { gameId: string; lifetime: number }[];
  /** Remaining Tickets this game can still earn today. Present on a game session. */
  ticketsCapLeft?: number;
  /** Present on a game session minted by ticket custom-auth. */
  effects?: Record<string, number | boolean | string>;
  ranked?: boolean;
  /** Nakama server clock, epoch milliseconds. */
  serverTime?: number;
  /** Hub pets. Sent once `profile.get` is wired to `HubPets.profilePets` (docs/m6-server-prep.md). */
  pets?: { owned: string[]; active: string | null };
  /** Owned item union. Present once the server ships hub gates. Not a list of missing items. */
  items?: string[];
  /**
   * Enabled hub gates with an unlocked bool. No missing-item list and no required item ids.
   * `target` is an allowlisted realm id or session/zone key, never a URL.
   */
  gates?: {
    gateId: string;
    unlocked: boolean;
    actionType: string;
    target: string | null;
    lockedHintPool: string | null;
  }[];
}

export interface PortalEnterResult {
  ticket: string;
  sessionId: string;
  expiresAt: number;
  /** Nakama server clock, epoch milliseconds. */
  serverTime: number;
}

export interface RedeemResult {
  token: string;
  playerId: string;
  ranked: boolean;
  sid: string;
  relics: string[];
  effects: Record<string, number | boolean | string>;
  ticketsCapLeft: number;
  gameBeaten: string[];
  /** Nakama server clock, epoch milliseconds. */
  serverTime: number;
}

export interface RecoveryCodeResult {
  code: string;
}

export interface RecoveryRedeemResult {
  restored: boolean;
  userId: string;
  token: string;
}

/** Session vars Nakama stores under `vrs` (scope, game, sid, ranked). */
export function sessionVarsFromToken(token: string): Record<string, string> {
  const part = token.split('.')[1];
  if (!part) return {};
  try {
    const json = JSON.parse(new TextDecoder().decode(base64UrlToBytes(part))) as { vrs?: unknown };
    if (!json.vrs || typeof json.vrs !== 'object' || Array.isArray(json.vrs)) return {};
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(json.vrs)) {
      if (typeof value === 'string') out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

/** JWT `exp` in epoch ms, or 0 when the token has none. */
export function tokenExpiryMs(token: string): number {
  const part = token.split('.')[1];
  if (!part) return 0;
  try {
    const json = JSON.parse(new TextDecoder().decode(base64UrlToBytes(part))) as { exp?: unknown };
    return typeof json.exp === 'number' && Number.isFinite(json.exp) ? json.exp * 1000 : 0;
  } catch {
    return 0;
  }
}

export function userIdFromToken(token: string): string {
  const part = token.split('.')[1];
  if (!part) throw new HubSdkError('bad_token', 'Session token is missing a payload');
  try {
    const json = JSON.parse(new TextDecoder().decode(base64UrlToBytes(part))) as { uid?: string };
    if (!json.uid) throw new HubSdkError('bad_token', 'Session token has no user id');
    return json.uid;
  } catch (error) {
    if (error instanceof HubSdkError) throw error;
    throw new HubSdkError('bad_token', 'Session token payload is not valid');
  }
}

function timeoutOf(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export function createNakamaClient(options: NakamaClientOptions): NakamaClient {
  const serverUrl = options.serverUrl.replace(/\/$/, '');
  const serverKey = options.serverKey ?? LOCAL_NAKAMA.serverKey;
  const fetchImpl = options.fetchImpl ?? fetch;
  const defaultTimeout = timeoutOf(options.requestTimeoutMs, DEFAULT_REQUEST_TIMEOUT_MS);

  /** fetch + read the body under one timeout. A hung server rejects with `timeout`. */
  async function send(url: string, init: RequestInit, ms: number): Promise<{ response: Response; text: string }> {
    if (!ms) {
      const response = await fetchImpl(url, init);
      return { response, text: await response.text() };
    }
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller?.abort();
        reject(timeoutError('Hub request', ms));
      }, ms);
    });
    try {
      return await Promise.race([
        (async () => {
          const response = await fetchImpl(url, controller ? { ...init, signal: controller.signal } : init);
          return { response, text: await response.text() };
        })(),
        expired,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function postAuth(path: string, body: object): Promise<CustomAuthResult> {
    const { response, text } = await send(`${serverUrl}${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${btoa(`${serverKey}:`)}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    }, defaultTimeout);
    if (!response.ok) throw new HubSdkError('auth_failed', text || `HTTP ${response.status}`, response.status);
    const parsed = JSON.parse(text) as { token?: string; refresh_token?: string; refreshToken?: string };
    if (!parsed.token) throw new HubSdkError('auth_failed', 'Auth did not return a token');
    return {
      token: parsed.token,
      refreshToken: parsed.refreshToken || parsed.refresh_token || '',
      userId: userIdFromToken(parsed.token),
    };
  }

  return {
    async authenticateDevice(deviceId, vars) {
      const auth = await postAuth(
        '/v2/account/authenticate/device?create=true',
        vars ? { id: deviceId, vars } : { id: deviceId },
      );
      return { token: auth.token, userId: auth.userId };
    },

    async authenticateCustom(id, create = false, vars) {
      const params = new URLSearchParams({ create: create ? 'true' : 'false' });
      // Nakama maps this route with body: "account", so the JSON body is the account itself.
      const body: { id: string; vars?: Record<string, string> } = vars ? { id, vars } : { id };
      const auth = await postAuth(`/v2/account/authenticate/custom?${params}`, body);
      if (!auth.refreshToken) throw new HubSdkError('auth_failed', 'Auth did not return a refresh token');
      return auth;
    },

    async sessionRefresh(refreshToken) {
      const auth = await postAuth('/v2/account/session/refresh', { token: refreshToken });
      return { token: auth.token, refreshToken: auth.refreshToken || refreshToken };
    },

    async rpc<T>(id: string, body: object, opts?: NakamaRpcOptions): Promise<T> {
      const params = new URLSearchParams({ unwrap: 'true' });
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (!opts?.token) throw new HubSdkError('unauthorized', 'Missing session');
      headers.Authorization = `Bearer ${opts.token}`;
      const { response, text } = await send(`${serverUrl}/v2/rpc/${encodeURIComponent(id)}?${params}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        keepalive: opts?.keepalive,
      }, timeoutOf(opts?.timeoutMs, defaultTimeout));
      if (!response.ok) {
        let details: Record<string, unknown> | undefined;
        try {
          details = errorDetails(JSON.parse(text));
        } catch {
          details = undefined;
        }
        throw new HubSdkError('rpc_failed', text || `HTTP ${response.status}`, response.status, undefined, undefined, undefined, details);
      }
      // A proxy or a dying server can answer 200 with nothing: that is no proof the write was applied.
      if (!text && opts.needsAnswer) throw new HubSdkError('rpc_failed', 'The hub sent an empty answer', 502);
      const parsed = (text ? JSON.parse(text) : {}) as T & {
        error?: string;
        message?: string;
        capLeft?: unknown;
        sessionCapLeft?: unknown;
        dailyCapLeft?: unknown;
      };
      if (parsed.error) {
        const num = (value: unknown) => (typeof value === 'number' ? value : undefined);
        const sessionCapLeft = num(parsed.sessionCapLeft);
        const dailyCapLeft = num(parsed.dailyCapLeft);
        const capLeft = num(parsed.capLeft) ?? sessionCapLeft ?? dailyCapLeft;
        throw new HubSdkError(parsed.error, parsed.message || parsed.error, bodyStatus(parsed), capLeft, sessionCapLeft, dailyCapLeft, errorDetails(parsed));
      }
      return parsed;
    },
  };
}
