// A bot's stay in the plaza: the page, its connection, its place and its walk.
import type { MatchHandle } from '../../packages/hub-sdk/src/index';
import { PLAZA_OP, PLAZA_POSE_MS, plazaWalk } from './bots';
import { between, Link, type Player } from './player';
import { Pulse } from './pulse';
import { PlazaPage, type PageOptions } from './social';

/** How often a plaza player times one of its own moves. */
const PLAZA_PING_MS = 5000;

/**
 * Joins the least crowded plaza the server names and walks there. Returns how to stop walking.
 *
 * The plaza answers no question of its own, but it shows every player its own moves too. So every 5 s
 * the bot turns a little and waits until the plaza shows it: 100 ms at most when all is well.
 */
async function joinPlaza(player: Player, link: Link): Promise<{ match: MatchHandle; stopWalking: () => void }> {
  const placed = await link.rpc<{ matchId: string }>('hub.join');
  const match = await link.join(placed.matchId);
  const pulse = new Pulse(player.field.meter, 'plaza', false);
  let slot = -1;
  let turn = 0;
  let nextPing = performance.now() + between(0, PLAZA_PING_MS);
  /** The timed move and every later one: the plaza shows only the newest of a turn. Empty: none is waited for. */
  const moves = new Set<string>();
  match.onMessage((msg) => {
    if (msg.opCode === PLAZA_OP.SNAPSHOT) {
      slot = msg.json<{ you: number }>().you;
      player.arrive();
    } else if (msg.opCode === PLAZA_OP.DELTA && moves.size) {
      const mine = msg.json<{ p: number[][] }>().p.find((row) => row[0] === slot);
      if (!mine || !moves.has(String(mine.slice(1)))) return;
      moves.clear();
      pulse.pong(turn);
    }
  });
  const next = plazaWalk(Math.random() < 0.3);
  const timer = setInterval(() => {
    const pose = next();
    if (!pose) return;
    const timed = performance.now() >= nextPing;
    if (timed) turn += 1;
    pose[3] = (pose[3]! + turn) & 255;
    if (!match.send(PLAZA_OP.POSE, pose)) return;
    if (timed) {
      nextPing = performance.now() + PLAZA_PING_MS;
      moves.clear();
      pulse.ping(turn);
    }
    if (timed || moves.size) moves.add(String(pose));
  }, PLAZA_POSE_MS);
  const unwatch = link.watch(pulse);
  return { match, stopWalking: () => { clearInterval(timer); unwatch(); } };
}

export interface PlazaStay {
  page: PlazaPage;
  /** Resolves when the player has lost its place. */
  over: Promise<void>;
  /** Tells the others in the plaza where this player goes. */
  bye(game: string): void;
  close(): Promise<void>;
}

/** Opens the plaza's page and takes a place in it. */
export async function openPlaza(player: Player, options?: PageOptions): Promise<PlazaStay> {
  const link = new Link(player, () => player.hub());
  const page = new PlazaPage(player, link.rt, options);
  let stopWalking = (): void => undefined;
  const close = async (): Promise<void> => {
    stopWalking();
    link.close();
    await page.close();
  };
  try {
    await link.open();
    const joined = await joinPlaza(player, link);
    stopWalking = joined.stopWalking;
    page.placed(joined.match.matchId);
    return { page, over: link.ended(joined.match), bye: (game) => void joined.match.send(PLAZA_OP.TRAVEL, { game }), close };
  } catch (error) {
    await close();
    throw error;
  }
}
