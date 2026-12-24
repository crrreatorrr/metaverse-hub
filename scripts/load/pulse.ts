// Whether a running match is alive, seen by one player inside it. A match that has stopped keeps its
// players and says nothing, so silence has to count as an error.
import type { Meter } from './meter';

/** A match answers within its next turn (50 to 200 ms) and sends pictures all the time. This long is broken. */
export const SILENT_MS = 5000;

export class Pulse {
  private open: { id: number; at: number }[] = [];
  private heardAt: number;

  /** `pictures`: the match sends some to everybody all the time, so none for a while is an error too. */
  constructor(
    private readonly meter: Meter, private readonly name: string, private readonly pictures: boolean,
    private readonly now: () => number = () => performance.now(),
  ) {
    this.heardAt = now();
  }

  /** The player asked the match for something it must answer. */
  ping(id: number): void {
    this.open.push({ id, at: this.now() });
  }

  /** The oldest ping without an answer yet, or null. */
  get waiting(): number | null {
    return this.open[0]?.id ?? null;
  }

  /** The answer. One that `check` gave up on already counts as an error and not again. */
  pong(id: number): void {
    const at = this.open.findIndex((ping) => ping.id === id);
    if (at < 0) return;
    this.meter.world(`${this.name} ping`, this.now() - this.open[at]!.at);
    this.open.splice(at, 1);
  }

  picture(): void {
    this.heardAt = this.now();
  }

  /** To be called about once a second. */
  check(): void {
    const now = this.now();
    this.open = this.open.filter(({ at }) => {
      if (now - at < SILENT_MS) return true;
      this.meter.silent(`${this.name} ping`, `no answer within ${SILENT_MS / 1000} s`);
      return false;
    });
    if (!this.pictures || now - this.heardAt < SILENT_MS) return;
    this.meter.silent(`${this.name} pictures`, `none for ${SILENT_MS / 1000} s`);
    this.heardAt = now;
  }

  /** The connection is down. That loss is counted already, and nothing can arrive. */
  restart(): void {
    this.open = [];
    this.heardAt = this.now();
  }
}
