import type { FrameState, RealmContext } from './realm';
import { REALM_GATE_HEIGHT } from './gate-collider';
import { createGateDwell } from './gate-dwell';
import { buildPortal } from './portal';

/** Full-page crossing frees the departed realm's assets and keeps tab/account storage. */
export async function createRealmGate(ctx: RealmContext, opts: { x: number; z: number; destination: string; label: string; tint?: string; beam?: boolean; core?: boolean }) {
  const root = await buildPortal(opts.tint ?? '#a5a5a5', REALM_GATE_HEIGHT, { beam: opts.beam, core: opts.core });
  root.position.set(opts.x, 0, opts.z);
  ctx.engine.scene.add(root);
  let near = false;
  const dwell = createGateDwell();
  window.addEventListener('pageshow', (event) => { if (event.persisted) dwell.resume(); });
  return {
    root,
    interaction: {
      active: () => near,
      prompt: () => dwell.leaving ? `Entering ${opts.label}…` : `Walk through the gate to ${opts.label}`,
    },
    update(dt: number, state: FrameState) {
      const distance = Math.hypot(state.position.x - opts.x, state.position.z - opts.z);
      near = Math.abs(state.position.y) < 8 && distance < 7;
      if (dwell.step(near && distance <= 2.4, ctx.isBlocked(), dt)) window.location.assign(opts.destination);
    },
  };
}
