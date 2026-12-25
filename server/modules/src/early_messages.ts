/**
 * The message a page says once, right after it came into a match.
 *
 * Nakama answers a join before it calls matchJoin, and a loop that was already queued runs in between. So a page's
 * first message can reach matchLoop before the matchJoin of its own socket. A room that knows nobody there yet
 * would ignore it, or answer a socket that gets nothing until its matchJoin, and the page would wait for ever.
 */
namespace EarlyMessages {
  export interface Early {
    tick: number;
    opCode: number;
    text: string;
    sender: nkruntime.Presence;
  }
  /** Part of a room's state. Only there while something waits. */
  export interface Waiting {
    early?: { [sessionId: string]: Early };
  }

  /**
   * matchJoin is queued before the page has its answer, and Nakama queues at most this many calls for a match
   * (match.call_queue_size, deploy/nakama/config.yml). After as many loops the socket is not coming any more.
   */
  export var KEEP_TICKS = 256;

  /**
   * The messages this loop has to look at. One with `opCode` from a socket that is not here yet waits, the newest of
   * each socket, and comes first in the loop after its matchJoin. `here` tells an account's current socket.
   */
  export function sort(
    nk: nkruntime.Nakama, room: Waiting, messages: nkruntime.MatchMessage[], tick: number, opCode: number,
    here: (userId: string) => nkruntime.Presence | null | undefined,
  ): nkruntime.MatchMessage[] {
    function isHere(sender: nkruntime.Presence): boolean {
      var current = here(sender.userId);
      return !!current && current.sessionId === sender.sessionId;
    }
    var out: nkruntime.MatchMessage[] = [];
    // Always a new map: Nakama copies the state, so what is added to an old one can be lost.
    var early: { [sessionId: string]: Early } = {};
    for (var id in room.early || {}) {
      var one = room.early![id];
      if (isHere(one.sender)) out.push({ sender: one.sender, opCode: one.opCode, data: one.text });
      else if (tick - one.tick < KEEP_TICKS) early[id] = one;
    }
    for (var i = 0; i < messages.length; i++) {
      var m = messages[i];
      if (!m || !m.sender || m.opCode !== opCode || isHere(m.sender)) {
        out.push(m);
        continue;
      }
      try {
        early[m.sender.sessionId] = {
          tick: tick,
          opCode: opCode,
          text: typeof m.data === "string" ? m.data : nk.binaryToString(m.data),
          sender: { userId: m.sender.userId, sessionId: m.sender.sessionId, username: m.sender.username, node: m.sender.node },
        };
      } catch (_e) {
        // Not text, so nothing a room could read later.
      }
    }
    if (Object.keys(early).length) room.early = early;
    else if (room.early) delete room.early;
    return out;
  }
}
