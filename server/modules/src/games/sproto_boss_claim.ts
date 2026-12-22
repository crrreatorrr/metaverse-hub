// Sproto Duel story-boss claims (`sproto.boss_defeated`, game "sproto"), DUEL-ON-004.
//
// The hub does not run the Duel's sim (DUEL-004), so it cannot replay the fight. Until it does:
//
// - Always: a claimed fight time (`data.elapsed`, seconds) under MIN_FIGHT_S, or none, is refused
//   (`implausible`, final). Every released client sends `elapsed`, and no fight can be that short.
// - Behind the server flag trust_sproto_boss_claim (off: no game.server_flags row): the game session
//   must be that old too (`too_soon` with retryAt).
//
// One paid claim per boss per day is the event rule's day_limit 1 (migration 0031). A forger can
// still claim a plausible time: this stops only the instant claim (`elapsed: 1` paid 20 Tickets and
// a relic or pet).

namespace SprotoBossClaim {
  export var GAME_ID = "sproto";
  export var EVENT_ID = "sproto.boss_defeated";
  export var FLAG = "trust_sproto_boss_claim";
  /**
   * Shortest fight the hub accepts, seconds. Measured 2026-12-22 in the Duel's own sim (df51d19)
   * with every advantage given: unlimited mana, no damage taken, perfect aim, the boss held still
   * at 5 m, all reward spells, every staff. The fastest wins were Sahil 30.4 s, Obama 30.9 s,
   * Tinubu 35.3 s, Broccoli 38.9 s and Agent 45.9 s. God-mode wins are not reported.
   * Measure again when boss health or staff damage changes.
   */
  export var MIN_FIGHT_S = 15;

  export interface Refusal { error: string; message: string; retryAfterS?: number }

  /**
   * Why this event can't be applied yet, or null. `sessionAgeS` is called only for a boss claim
   * and returns -1 when the session row is missing (session_closed is then apply_event's answer).
   */
  export function check(nk: nkruntime.Nakama, logger: nkruntime.Logger, userId: string, game: string, eventId: string, data: { [key: string]: unknown }, sessionAgeS: () => number): Refusal | null {
    if (game !== GAME_ID || eventId !== EVENT_ID) return null;
    var elapsed = data["elapsed"];
    if (typeof elapsed !== "number" || !isFinite(elapsed) || elapsed < MIN_FIGHT_S) {
      return { error: "implausible", message: "This boss fight is too short to count" };
    }
    if (!Flags.on(nk, FLAG, userId, logger)) return null;
    var age = sessionAgeS();
    if (age >= 0 && age < MIN_FIGHT_S) {
      return { error: "too_soon", message: "This session is too new for a boss win", retryAfterS: MIN_FIGHT_S - age };
    }
    return null;
  }
}
