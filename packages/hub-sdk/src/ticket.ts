import { isGameId, MOCK_TICKET_TTL_SECONDS, type GameId } from './types';

/**
 * Dev-only HMAC key. M0 tickets are shaped like the real fragment (`#t=`)
 * but are not a credential. M1 replaces this with `portal.enter`.
 */
export const MOCK_TICKET_KEY = 'metaverse-hub-m0-mock-ticket-key';

const ISSUER = 'hub-mock';

export interface TicketClaims {
  jti: string;
  game: GameId;
  ranked: boolean;
  /** Unix seconds. */
  exp: number;
  iat: number;
  iss: typeof ISSUER;
  playerId: string;
}

export interface MintTicketOptions {
  game: GameId;
  playerId: string;
  ranked?: boolean;
  ttlSeconds?: number;
  now?: number;
  jti?: string;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i] ?? 0);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlToBytes(value: string): Uint8Array {
  const pad = value.length % 4 === 0 ? '' : '='.repeat(4 - (value.length % 4));
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function hmac(payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(MOCK_TICKET_KEY),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return bytesToBase64Url(new Uint8Array(sig));
}

export async function mintMockTicket(options: MintTicketOptions): Promise<string> {
  const now = options.now ?? Date.now();
  const claims: TicketClaims = {
    jti: options.jti ?? crypto.randomUUID(),
    game: options.game,
    ranked: options.ranked ?? false,
    iat: Math.floor(now / 1000),
    exp: Math.floor(now / 1000) + (options.ttlSeconds ?? MOCK_TICKET_TTL_SECONDS),
    iss: ISSUER,
    playerId: options.playerId,
  };
  const payload = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(claims)));
  const sig = await hmac(payload);
  return `${payload}.${sig}`;
}

export async function verifyMockTicket(token: string): Promise<TicketClaims | null> {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const payload = parts[0];
  const sig = parts[1];
  if (!payload || !sig) return null;
  const expected = await hmac(payload);
  if (expected !== sig) return null;
  try {
    const json = new TextDecoder().decode(base64UrlToBytes(payload));
    const claims = JSON.parse(json) as Partial<TicketClaims>;
    if (claims.iss !== ISSUER) return null;
    if (typeof claims.jti !== 'string' || typeof claims.playerId !== 'string') return null;
    if (typeof claims.game !== 'string' || !isGameId(claims.game)) return null;
    if (typeof claims.exp !== 'number' || typeof claims.iat !== 'number') return null;
    if (typeof claims.ranked !== 'boolean') return null;
    return claims as TicketClaims;
  } catch {
    return null;
  }
}

/** One `key=value` part of a fragment, or null. */
export function readHashParam(hash: string, key: string): string | null {
  return new URLSearchParams(hash.replace(/^#/, '')).get(key);
}

/**
 * The fragment without those keys. Everything else stays as it was written, `#level-3` included.
 * `readHashParam` finds none of them in the result: names are compared as it reads them (`%74` is `t`,
 * and a `?` before the first one does not count), or a ticket could be read and never removed.
 */
export function dropHashParams(hash: string, keys: readonly string[]): string {
  const named = (part: string, before: '#' | '#&'): boolean => keys.some((key) => readHashParam(before + part, key) !== null);
  const rest = hash
    .replace(/^#/, '')
    .split('&')
    .filter((part) => part !== '' && !named(part, '#&'));
  // Only the first part is read without its `?`, and with each one removed the next is first.
  let first = 0;
  while (first < rest.length && named(rest[first]!, '#')) first += 1;
  return first < rest.length ? `#${rest.slice(first).join('&')}` : '';
}

export function readTicketParam(hash: string): string | null {
  return readHashParam(hash, 't');
}

/** Puts `ticket` back into a fragment, next to whatever else it holds. */
export function withTicketParam(hash: string, ticket: string): string {
  const rest = dropHashParams(hash, ['t']).slice(1);
  return `#${rest ? `${rest}&` : ''}t=${encodeURIComponent(ticket)}`;
}

export function stripTicketParam(hash: string): string {
  return dropHashParams(hash, ['t']);
}
