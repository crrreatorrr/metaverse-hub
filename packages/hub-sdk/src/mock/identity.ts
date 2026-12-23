import { SERVER_ONLY_GAME } from '../earnRules';
import { requireGame, requireHub, sessionIsOpen } from './core';
import { refuse } from './refuse';
import type { MockArea, MockCtx, MockRpc, MockSession } from './types';

interface IdentityState {
  /** Sessions opened before the player signed out: the hub's `games_signed_out_at`, exact within one millisecond. */
  signedOut: Set<string>;
  /** `player\ngame` of every import. "Not mine" is never stored on the hub. */
  imported: Set<string>;
}

function state(ctx: MockCtx): IdentityState {
  return ctx.hub.state('identity', () => ({ signedOut: new Set(), imported: new Set() }));
}

/** Why the session cannot earn any more. The first row that fits, as the hub decides it. */
function sessionState(ctx: MockCtx, session: MockSession): 'open' | 'expired' | 'superseded' | 'signed_out' | 'closed' {
  if (sessionIsOpen(session, ctx.now)) return 'open';
  if (state(ctx).signedOut.has(session.sid)) return 'signed_out';
  if (ctx.now >= session.leaseUntil) return 'expired';
  return ctx.hub.openSession(ctx.player.id) ? 'superseded' : 'closed';
}

/** The import RPCs: a game session of a player with an account. The game comes from the token. */
function importKey(ctx: MockCtx): string {
  const { game } = requireGame(ctx);
  if (ctx.player.guest) throw refuse('sign_in_required', 'Sign in to a hub account first');
  return `${ctx.player.id}\n${game}`;
}

/** Password reset by email is off, as on a hub whose owner has not chosen a mail provider. */
const reset: Record<string, MockRpc> = {
  'account.reset_status': () => ({ available: false }),
  'account.reset_request': (ctx) => {
    requireHub(ctx);
    throw refuse('reset_unavailable', 'Password reset by email is not available yet');
  },
  'account.reset_confirm': (ctx) => {
    requireHub(ctx);
    throw refuse('reset_invalid', 'This link does not work any more');
  },
};

/** Accounts, 18+, sign-out, password reset and progress import. */
export const identityArea: MockArea = {
  name: 'identity',

  profile(ctx) {
    if (!ctx.hub.has('identity.v1')) return {};
    const { player, session } = ctx;
    return {
      account: { name: player.guest ? null : player.name, guest: player.guest, matureOk: player.matureOk },
      ...(session ? { session: { state: sessionState(ctx, session), leaseUntil: session.leaseUntil } } : {}),
    };
  },

  rpcs: {
    'identity.v1': {
      ...reset,

      'account.sign_out': (ctx) => {
        requireHub(ctx);
        const { signedOut } = state(ctx);
        for (const session of ctx.hub.sessions(ctx.player.id)) {
          signedOut.add(session.sid);
          // Burns its ticket too, when nobody has used it yet.
          ctx.hub.closeSession(session);
        }
        return { ok: true };
      },

      'account.mature_set': (ctx, body) => {
        // Of all games only this one is 18+, so only it may ask.
        if (ctx.scope === 'game' && ctx.game !== SERVER_ONLY_GAME) throw refuse('wrong_scope', 'This game cannot store the 18+ answer');
        if (typeof body.ok !== 'boolean') throw refuse('bad_json', 'ok must be boolean');
        ctx.player.matureOk = body.ok;
        return { matureOk: body.ok };
      },
    },

    'import.v1': {
      'account.import_get': (ctx) => ({ decision: state(ctx).imported.has(importKey(ctx)) ? 'imported' : null, name: ctx.player.name }),

      'account.import_decide': (ctx, body) => {
        const key = importKey(ctx);
        if (body.decision !== 'imported') throw refuse('bad_decision', 'Only "imported" is stored');
        const { imported } = state(ctx);
        const first = !imported.has(key);
        imported.add(key);
        return { decision: 'imported', first };
      },
    },
  },
};
