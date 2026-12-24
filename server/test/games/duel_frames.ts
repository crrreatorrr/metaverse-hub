// Reads the guest's frames out of a duel's record, for the tests: docs/DUEL-CHECK.md in the sproto-duel repo,
// "The guest's frames as text".
export interface DuelRecord {
  format: number; sim: string; seed: number; staffs: string[]; hostSeat: number; frames: string;
  pieces: { t: number; n: number; i: string[]; g: number[]; h: string }[]; broken: number[][];
  results: ({ winnerSeat: number | null; wins: number[]; rounds: number } | null)[];
}

const DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
/** Which number of a frame each bit of its mask stands for. */
const FIELDS = [4, 5, 6, 3, 1, 2, 7, 0];

/** Every frame, with the hub tick it was passed on at. */
export function readFrames(text: string): { t: number; f: number[] }[] {
  let at = 0;
  const number = (): number => {
    for (let v = 0, scale = 1; ; scale *= 32) {
      const digit = DIGITS.indexOf(text.charAt(at++) || '!');
      if (digit < 0) throw new Error(`no digit at ${at - 1}`);
      v += (digit % 32) * scale;
      if (digit < 32) return v;
    }
  };
  const out: { t: number; f: number[] }[] = [];
  let last = [-1, 0, 0, 0, 0, 0, 0, 0];
  for (let t = 0; at < text.length; ) {
    const head = number();
    t += Math.floor(head / 8);
    if (head % 8 === 0) throw new Error('a header without frames');
    for (let n = head % 8; n > 0; n -= 1) {
      const f = [last[0]! + 1, ...last.slice(1)];
      const mask = number();
      FIELDS.forEach((field, bit) => {
        if (!(mask & (1 << bit))) return;
        const v = number();
        f[field]! += v % 2 ? -(v + 1) / 2 : v / 2;
      });
      out.push({ t, f });
      last = f;
    }
  }
  return out;
}
