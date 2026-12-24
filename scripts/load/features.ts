// Which of the hub's switchable features a run had. A run without one must not look like a run with it, so
// one line says so before the bots start, and again in the result. Pure.

export const FEATURES = ['import', 'items', 'friends', 'parties'] as const;
export type Feature = (typeof FEATURES)[number];

/** Their names in the `features` list of `profile.get`. */
const LISTED: Record<Feature, string> = { import: 'import.v1', items: 'items.v1', friends: 'friends.v1', parties: 'party.v1' };
/** `--without social` leaves these out. */
const SOCIAL: readonly Feature[] = ['friends', 'parties'];

/** The hub does not list this one. A trip tells it: with a room for the whole party, or without. The hub asks its switch for each leader. */
export type PartyRooms = 'on' | 'off' | 'some' | null;

export class Offered {
  /** How many bots have read their profile, and how many of them the hub offers each feature. */
  players = 0;
  readonly to: Record<Feature, number> = { import: 0, items: 0, friends: 0, parties: 0 };
  /** Whether the hub opened a room for a team's party, by team. */
  private readonly rooms = new Map<string, boolean>();

  /** `social` false: this run leaves friends and parties out. */
  constructor(readonly social: boolean) {}

  /** Takes one bot's `profile.get`. Answers what this bot takes part in. The switches can differ from player to player. */
  read(profile: { features?: unknown }): Set<Feature> {
    const listed = Array.isArray(profile.features) ? profile.features : [];
    this.players += 1;
    const has = FEATURES.filter((feature) => listed.includes(LISTED[feature]));
    for (const feature of has) this.to[feature] += 1;
    return new Set(has.filter((feature) => this.social || !SOCIAL.includes(feature)));
  }

  /** Whether bots of this run took part in it. */
  used(feature: Feature): boolean {
    return this.to[feature] > 0 && (this.social || !SOCIAL.includes(feature));
  }

  /** What this team's trip told. */
  room(team: string, opened: boolean): void {
    this.rooms.set(team, opened);
  }

  private get opened(): number {
    return [...this.rooms.values()].filter(Boolean).length;
  }

  get partyRooms(): PartyRooms {
    if (!this.rooms.size) return null;
    return this.opened === this.rooms.size ? 'on' : this.opened ? 'some' : 'off';
  }

  /** One line for the report. Whatever a run did not have stands in capitals. */
  line(): string {
    if (!this.players) return 'Features: UNKNOWN, no bot could read its profile';
    const say = (feature: Feature): string => {
      const n = this.to[feature];
      const name = feature === 'import' ? 'progress import' : feature;
      if (!n) return `${name} OFF on this server`;
      if (!this.used(feature)) return `${name} LEFT OUT (--without social)`;
      return n === this.players ? `${name} on` : `${name} ON FOR ONLY ${n} of ${this.players} players`;
    };
    const rooms = { on: 'on', off: 'OFF on this server', some: `ON FOR ONLY ${this.opened} of ${this.rooms.size} teams` };
    const partyRooms = this.partyRooms ? rooms[this.partyRooms] : 'NOT TRIED';
    return `Features: ${FEATURES.map(say).join(', ')}${this.used('parties') ? `, Coop Battle rooms for parties ${partyRooms}` : ''}`;
  }
}
