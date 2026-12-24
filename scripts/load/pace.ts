// The hub's own limits for one player, for the calls a bot could make too often. A page stays under them, so
// a bot that is refused for asking too often would be a fault of the bot. Pure apart from the clock.

const MINUTE_MS = 60_000;
const HOUR_MS = 3600_000;
/** The hub counts when a call arrives, and one can be a few seconds longer on its way than the next. */
const SPARE_MS = 5000;

/** Calls a minute, as in server/modules/src. An invite and a trip have a smaller limit of their own than their call. */
const A_MINUTE: Readonly<Record<string, number>> = {
  'social.beat': 6, 'friends.list': 12, 'friends.add': 30,
  'party.get': 30, 'party.invite': 12, 'party.respond': 20, 'party.travel': 4, 'party.arrival': 40, 'party.arrived': 20,
  'inventory.get': 30, 'loadout.equip': 60, 'hub.join': 6, 'portal.enter': 10, 'coop.room_create': 5,
};
const AN_HOUR: Readonly<Record<string, number>> = { 'friends.add': 10, 'party.invite': 60, 'party.travel': 30 };

export class Pace {
  private readonly times = new Map<string, number[]>();

  constructor(private readonly now: () => number = () => performance.now()) {}

  /** How long this call has to wait. */
  wait(id: string): number {
    const times = this.times.get(id) ?? [];
    const left = (most: number | undefined, windowMs: number): number =>
      (!most || times.length < most ? 0 : times[times.length - most]! + windowMs + SPARE_MS - this.now());
    return Math.max(0, left(A_MINUTE[id], MINUTE_MS), left(AN_HOUR[id], HOUR_MS));
  }

  sent(id: string): void {
    const most = Math.max(A_MINUTE[id] ?? 0, AN_HOUR[id] ?? 0);
    if (most) this.times.set(id, [...(this.times.get(id) ?? []), this.now()].slice(-most));
  }
}
