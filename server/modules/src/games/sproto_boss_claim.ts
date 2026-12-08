// Sproto Duel story-boss claims (`sproto.boss_defeated`, game "sproto"), DUEL-ON-004.
//
// The hub does not run the Duel's sim (DUEL-004), so it cannot replay the fight log that rides
// in the event. Until it does, a claim is paid only when it could be a real fight: the claimed
// fight time (`data.elapsed`, seconds) is at least MIN_FIGHT_S, and the game session that sends it
// is at least that old. One claim per boss per day is already the event rule's day_limit 1
// (migration 0031). A forger can still wait and claim a plausible time: this stops only the
// instant claim (`elapsed: 1` from a fresh session paid 20 Tickets and a relic or pet).
//
// Behind the server flag trust_sproto_boss_claim, off until an operator turns it on (a missing
// game.server_flags row is off), like the other trust hardenings in rpcs.ts: it refuses claims
// older clients or test suites send without `elapsed`, and whether boss rewards stay
// client-trusted is the owner's call (QA theme B).

namespace SprotoBossClaim {
  export var GAME_ID = "sproto";
  export var EVENT_ID = "sproto.boss_defeated";
  export var FLAG = "trust_sproto_boss_claim";
  /**
   * Shortest plausible story-boss fight, seconds. Every boss has three health bars (1880 to 5220 HP
   * in total, sproto-duel src/campaign/levels.ts) and the stock bolt does about 24 HP/s; the
   * fastest recorded win, a god-mode bot on Broccoli (tests/golden), took 34 s.
   */
  export var MIN_FIGHT_S = 15;

  export interface Refusal { error: string; message: string; retryAfterS?: number }

  /**
   * Why this event can't be applied yet, or null. `sessionAgeS` is called only for a boss claim
   * and returns -1 when the session row is missing (session_closed is then apply_event's answer).
   */
  export function check(nk: nkruntime.Nakama, logger: nkruntime.Logger, userId: string, game: string, eventId: string, data: { [key: string]: unknown }, sessionAgeS: () => number): Refusal | null {
    if (game !== GAME_ID || eventId !== EVENT_ID) return null;
    if (!Flags.on(nk, FLAG, userId, logger)) return null;
    var elapsed = data["elapsed"];
    if (typeof elapsed !== "number" || !isFinite(elapsed) || elapsed < MIN_FIGHT_S) {
      return { error: "implausible", message: "This boss fight is too short to count" };
    }
    var age = sessionAgeS();
    if (age >= 0 && age < MIN_FIGHT_S) {
      return { error: "too_soon", message: "This session is too new for a boss win", retryAfterS: MIN_FIGHT_S - age };
    }
    return null;
  }
}
