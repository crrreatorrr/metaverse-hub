import type { Object3D } from 'three';
import { MOVEMENT } from '../core/movement';

/** The four exhaust plumes share a single animated group on both Condor models. */
export function bindCondorTrails(root: Object3D) {
  const jets = root.getObjectByName('Flight____Leg_and_wingtip_jets');
  if (!jets) return;
  jets.visible = false;
  return (sprint: boolean, speed: number) => {
    // Holding sprint while stopped, or catching up on an ordinary walk, should never ignite them.
    jets.visible = sprint && speed >= MOVEMENT.sprint * 0.8;
  };
}
