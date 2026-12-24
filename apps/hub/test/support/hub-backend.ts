// Nakama's HTTP paths as the plaza's login pages call them, answered by the SDK's mock hub
// (createMockHub). The mock has no usernames, passwords or reset mail, so those are here.
import { HubSdkError } from '../../../../packages/hub-sdk/src/errors';
import { createMockHub } from '../../../../packages/hub-sdk/src/mock/hub';
import type { MockHub } from '../../../../packages/hub-sdk/src/mock/types';

export interface HubRequest {
  path: string;
  body: Record<string, unknown>;
  authorization: string;
}

/** `null`: no answer, ever. */
export type HubAnswer = { status: number; body: unknown } | null;

interface Account {
  password: string;
  /** The mock makes the login of `guest-<device>`. An account keeps the id of the guest it was. */
  device: string;
}

export interface HubBackend {
  readonly hub: MockHub;
  /** Every request, as `account.reset_confirm` or `authenticate/email?create=false`. */
  readonly log: { call: string; body: Record<string, unknown> }[];
  /** The login each request in `log` came with. */
  readonly tokens: string[];
  /** Calls of one kind so far. */
  count(call: string): number;
  /** An account that exists, and what this browser would remember of it. */
  account(username: string, password?: string): { userId: string; stored(leftS?: number): Promise<string> };
  /** Reset by email works on this hub: `t` is a good token for that account. */
  links: Map<string, string>;
  /** After a reset, every login made so far is refused, by RPCs and by the refresh. */
  endLogins(username: string): void;
  /** The next calls of this RPC get this instead: an answer, a refusal, or `offline`, `silent`, `lost`. */
  next(call: string, ...how: (HubAnswer | 'offline' | 'silent' | 'lost' | { error: string; message?: string })[]): void;
  /** The next call of this kind is answered only when the returned function runs. */
  hold(call: string): () => void;
  /** Requests that are held back right now. */
  readonly holding: number;
  /** Rejects as `fetch` does when the hub cannot be reached. */
  handle(request: HubRequest): Promise<HubAnswer>;
}

const b64 = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
const claims = (token: string): Record<string, unknown> => JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString() || '{}') as Record<string, unknown>;

export function createHubBackend(options: { resetMail?: boolean; matureGate?: boolean } = {}): HubBackend {
  const hub = createMockHub();
  const log: HubBackend['log'] = [];
  const tokens: string[] = [];
  const held = new Map<string, Promise<void>>();
  let holding = 0;
  const accounts = new Map<string, Account>();
  const links = new Map<string, string>();
  const planned = new Map<string, unknown[]>();
  /** Access tokens and refresh tokens handed out, by user, and the ones a reset has ended. */
  const given = new Map<string, string[]>();
  const dead = new Set<string>();

  const ok = (body: unknown): HubAnswer => ({ status: 200, body });
  const no = (status: number, message: string): HubAnswer => ({ status, body: { code: status === 401 ? 16 : 5, message } });

  async function login(device: string): Promise<{ token: string; refresh_token: string }> {
    const made = (await hub.client.authenticateDevice(device)) as { token: string; userId: string; refreshToken: string };
    return wrap(made);
  }

  /** The page reads the end of a refresh token from the token, as from Nakama's. The mock's are plain names. */
  function wrap(made: { token: string; refreshToken: string }): { token: string; refresh_token: string } {
    const uid = String(claims(made.token).uid);
    const refresh = `e30.${b64({ uid, exp: Math.floor(hub.now() / 1000) + 7 * 86_400, r: made.refreshToken })}.r`;
    given.set(uid, [...(given.get(uid) ?? []), made.token, refresh]);
    return { token: made.token, refresh_token: refresh };
  }

  const rpcs: Record<string, (body: Record<string, unknown>, token: string) => Promise<HubAnswer> | HubAnswer> = {
    'account.claim'(body, token) {
      const username = String(body.username);
      if (accounts.has(username)) return ok({ error: 'username_taken', message: 'That username is taken' });
      const userId = String(claims(token).uid);
      const player = hub.player(userId);
      player.guest = false;
      player.name = username;
      accounts.set(username, { password: String(body.password), device: userId.replace(/^guest-/, '') });
      return ok({ claimed: true });
    },
    ...(options.resetMail
      ? {
          'account.reset_status': () => ok({ available: true }),
          'account.reset_request': () => ok({ accepted: true }),
          'account.reset_confirm'(body: Record<string, unknown>) {
            const username = links.get(String(body.token));
            const account = username ? accounts.get(username) : undefined;
            if (!username || !account) return ok({ error: 'reset_invalid', message: 'This link does not work any more' });
            links.delete(String(body.token));
            account.password = String(body.password);
            backend.endLogins(username);
            return ok({ reset: true, username });
          },
        }
      : {}),
  };

  async function run({ path, body, authorization }: HubRequest, call: string): Promise<HubAnswer> {
    const url = new URL(path, 'https://hub.test');
    if (call === 'authenticate/device') return ok(await login(String(body.id)));
    if (call.startsWith('authenticate/email')) {
      const username = url.searchParams.get('username') ?? '';
      const account = accounts.get(username);
      if (url.searchParams.get('create') === 'true') {
        if (account) return no(409, 'Username is already in use.');
        backend.account(username, String(body.password));
        return ok(await login(accounts.get(username)!.device));
      }
      if (!account) return no(404, 'User account not found.');
      return account.password === body.password ? ok(await login(account.device)) : no(401, 'Invalid credentials.');
    }
    if (call === 'session/refresh') {
      const token = String(body.token);
      if (dead.has(token)) return no(401, 'Refresh token invalid or expired.');
      return ok(wrap(await hub.client.sessionRefresh!(String(claims(token).r))));
    }
    const token = authorization.replace(/^Bearer /, '');
    if (dead.has(token)) return no(401, 'Auth token invalid');
    if (options.matureGate && call === 'portal.enter' && body.game === 'peoples-bitcoin' && !hub.player(String(claims(token).uid)).matureOk) {
      return ok({ error: 'mature_required', message: 'mature_required' });
    }
    return rpcs[call] ? rpcs[call](body, token) : ok(await hub.client.rpc(call, body, { token }));
  }

  const backend: HubBackend = {
    hub,
    log,
    tokens,
    links,
    count: (call) => log.filter((entry) => entry.call === call).length,
    account(username, password = 'password1') {
      const device = `browser-of-${username}`;
      accounts.set(username, { password, device });
      const userId = `guest-${device}`;
      return {
        userId,
        async stored(leftS) {
          const made = await login(device);
          Object.assign(hub.player(userId), { guest: false, name: username });
          if (leftS === undefined) return JSON.stringify({ token: made.token, refreshToken: made.refresh_token, username });
          // The same login, seen when only `leftS` seconds of its access token are left.
          const [head, body, sign] = made.token.split('.');
          const old = `${head}.${b64({ ...claims(`.${body}.`), exp: Math.floor(Date.now() / 1000) + leftS })}.${sign}`;
          return JSON.stringify({ token: old, refreshToken: made.refresh_token, username });
        },
      };
    },
    endLogins(username) {
      for (const token of given.get(`guest-${accounts.get(username)?.device}`) ?? []) dead.add(token);
    },
    next(call, ...how) {
      planned.set(call, [...(planned.get(call) ?? []), ...how]);
    },
    get holding() { return holding; },
    hold(call) {
      let release = (): void => undefined;
      held.set(call, new Promise((done) => { release = done; }));
      return release;
    },
    async handle(request) {
      const url = new URL(request.path, 'https://hub.test');
      const create = url.searchParams.get('create');
      const call = url.pathname.replace(/^\/v2\/(?:rpc|account)\//, '') + (url.pathname.endsWith('/email') ? `?create=${create}` : '');
      log.push({ call, body: request.body });
      tokens.push(request.authorization.replace(/^Bearer /, ''));
      const wait = held.get(call);
      if (wait) {
        held.delete(call);
        holding += 1;
        await wait;
        holding -= 1;
      }
      const how = planned.get(call)?.shift();
      if (how === 'offline') throw new TypeError('Failed to fetch');
      if (how === 'silent') return null;
      if (how && typeof how === 'object') return 'error' in how ? ok({ message: how.error, ...how }) : (how as HubAnswer);
      try {
        const answer = await run(request, call);
        if (how === 'lost') throw new TypeError('Failed to fetch');
        return answer;
      } catch (error) {
        if (!(error instanceof HubSdkError)) throw error;
        if (error.status !== undefined) return no(error.status, error.message);
        return ok({ error: error.code, message: error.message, ...error.details });
      }
    },
  };
  return backend;
}
