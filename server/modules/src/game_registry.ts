// Lookups over the generated list of games (game_registry.gen.ts, from registry/games.json).
//
// Ask here instead of writing a list of ids. Every lookup compares ids one by one, so an inherited
// key ("constructor") is never a game, as it was when these lists were object literals. Nothing runs
// at load: every match VM evaluates the whole bundle.
namespace GameRegistry {
  export interface Game {
    /** Stored in rows and tokens. Never changes. */
    id: string;
    /** False once retired: no sessions, travel, feedback or presence. Stored rows keep the id. */
    live: boolean;
    /** Holds Tickets. A retired game's wallet stays. */
    wallet: boolean;
    mature: boolean;
    /** Most players in one room; 0 for a retired game. */
    seats: number;
    trust: "reported" | "verified" | "none";
    /** The Relic this game grants, or "". */
    relic: string;
    /** Feedback note prefix, or "". */
    prefix: string;
  }

  export interface Board {
    id: string;
    game: string;
    live: boolean;
    /** asc keeps the lower value, desc the higher, incr adds wins. "" for a retired board. */
    mode: "asc" | "desc" | "incr" | "";
    /** Only the server writes it. */
    server: boolean;
    /** Counts toward `meta`. */
    feedsMeta: boolean;
  }

  export function get(id: string | undefined): Game | null {
    for (var i = 0; i < GAMES.length; i++) if (GAMES[i].id === id) return GAMES[i];
    return null;
  }

  /** A game players can enter. */
  export function isLive(id: string | undefined): boolean {
    var game = get(id);
    return !!game && game.live;
  }

  /** Any game that ever was, retired ones too. Not a check for letting a session in. */
  export function isKnown(id: string | undefined): boolean {
    return get(id) !== null;
  }

  /**
   * Ids a game session may carry: the live games, and vcoin. vcoin is the coming-soon arcade session
   * behind the hub_arcade_vcoin_game gate, not an alias of sproto-arcade. The other retired id,
   * sproto-shooter, opens nothing, so isKnown would be too wide.
   */
  export function canOpenSession(id: string | undefined): boolean {
    return id === "vcoin" || isLive(id);
  }

  /** In registry order. */
  export function liveIds(): string[] {
    var out: string[] = [];
    for (var i = 0; i < GAMES.length; i++) if (GAMES[i].live) out.push(GAMES[i].id);
    return out;
  }

  /** Every Ticket wallet, in registry order. */
  export function walletIds(): string[] {
    var out: string[] = [];
    for (var i = 0; i < GAMES.length; i++) if (GAMES[i].wallet) out.push(GAMES[i].id);
    return out;
  }

  /** The game that grants a Relic, or "". */
  export function relicGame(relic: string): string {
    for (var i = 0; i < GAMES.length; i++) if (relic && GAMES[i].relic === relic) return GAMES[i].id;
    return "";
  }

  export function board(id: string | undefined): Board | null {
    for (var i = 0; i < BOARDS.length; i++) if (BOARDS[i].id === id) return BOARDS[i];
    return null;
  }
}
