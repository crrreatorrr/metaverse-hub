const GATE_DWELL_S = 1;

/** The 1 s wait inside a realm gate before the page leaves. */
export function createGateDwell() {
  let elapsed = 0;
  let leaving = false;
  /** Back through the browser's page cache, still standing in the gate: wait until the player steps out. */
  let held = false;
  return {
    get leaving() { return leaving; },
    /** True on the single frame the wait finishes. */
    step(inside: boolean, blocked: boolean, dt: number): boolean {
      if (leaving) return false;
      if (!inside) held = false;
      if (!inside || blocked || held) { elapsed = 0; return false; }
      elapsed += dt;
      if (elapsed < GATE_DWELL_S) return false;
      leaving = true;
      return true;
    },
    /** The page is back after a crossing (`pageshow` from the page cache). */
    resume(): void {
      elapsed = 0;
      leaving = false;
      held = true;
    },
  };
}
