// A made-up Nakama on loopback for load_mixed.test.ts: just enough of the plaza, The People's Bitcoin
// and Coop Battle for scripts/load/mixed.ts, with faults a real server only shows when it breaks.
import { createHash, randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';

export interface Faults {
  /** Every world of The People's Bitcoin turns players away. */
  full?: boolean;
  /** Matches let players in and then never send anything. */
  mute?: boolean;
  /** Coop bosses fall, but paying for them fails: no Tickets and no receipt. */
  unpaid?: boolean;
}

export interface FakeHub { url: string; hang(): void; close(): void }

interface Seat { pinged: number; uid: string; slot: number; pose: number[] | null; told: string; ready: boolean; send(op: number, body: unknown): void }
interface Room { id: string; seats: Map<object, Seat>; startedAt: number; paid: boolean; over: boolean; tick: number }

const COOP = 'sproto-coop-battle';
/** A coop match here: the boss falls after 1.5 s, and everybody is down after 8 s. */
const BOSS_MS = 1500;
const OVER_MS = 8000;

export async function fakeHub(faults: Faults = {}): Promise<FakeHub> {
  let hung = false;
  const devices = new Map<string, string>();
  const tickets = new Map<string, string>();
  const wallets = new Map<string, number>();
  const rooms = new Map<string, Room>();
  const open = new Set<Duplex>();

  const tokenOf = (uid: string): object => ({
    token: ['e30', Buffer.from(JSON.stringify({ uid, usn: 'bot', tid: randomUUID(), exp: Math.floor(Date.now() / 1000) + 7200 })).toString('base64url'), 'x'].join('.'),
    refresh_token: 'r',
  });
  const uidIn = (token: string): string => (JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString() || '{}') as { uid?: string }).uid ?? '';
  const roomOf = (id: string): Room => {
    let room = rooms.get(id);
    if (!room) rooms.set(id, (room = { id, seats: new Map(), startedAt: 0, paid: false, over: false, tick: 0 }));
    return room;
  };

  function rpc(name: string, body: { code?: string }, uid: string): unknown {
    if (name === 'tickets.balances') return { wallets: [{ game: COOP, balance: wallets.get(uid) ?? 0 }] };
    if (name === 'hub.join') return { matchId: 'plaza.1', shard: 1 };
    if (name === 'pb.worlds') return { sim: 's', worlds: [{ world: 1, matchId: 'pb.1', players: 0, max: 100 }] };
    if (name === 'coop.version') return { protocol: 1, fingerprint: 'f' };
    if (name === 'coop.room_create') {
      const code = randomUUID();
      return { matchId: `coop.${code}`, code };
    }
    if (name === 'coop.room_join') return { matchId: `coop.${body.code}` };
    if (name === 'portal.enter') {
      const ticket = randomUUID();
      tickets.set(ticket, uid);
      return { ticket, sessionId: randomUUID() };
    }
    return { ok: true };
  }

  const server = http.createServer((req, res) => {
    let text = '';
    req.on('data', (chunk) => (text += chunk));
    req.on('end', () => {
      if (hung) return;
      const url = new URL(req.url!, 'http://x');
      const body = JSON.parse(text || '{}') as { id?: string; code?: string };
      const answer = (value: unknown): void => void res.setHeader('content-type', 'application/json').end(JSON.stringify(value));
      if (url.pathname.endsWith('/authenticate/device')) {
        if (!devices.has(body.id!)) devices.set(body.id!, randomUUID());
        answer(tokenOf(devices.get(body.id!)!));
      } else if (url.pathname.endsWith('/authenticate/custom')) answer(tokenOf(tickets.get(body.id!.slice(2))!));
      else answer(rpc(decodeURIComponent(url.pathname.split('/v2/rpc/')[1]!), body, uidIn((req.headers.authorization ?? '').slice(7))));
    });
  });

  function heard(room: Room, seat: Seat, op: number, body: unknown): void {
    if (faults.mute) return;
    if (room.id.startsWith('plaza')) {
      if (op === 1) seat.pose = body as number[];
    } else if (room.id.startsWith('pb')) {
      if (op === 1) seat.send(102, { tick: room.tick, ent: [] });
      if (op === 7) seat.send(108, { ...(body as object), serverTick: room.tick });
    } else {
      if (op === 1) seat.send(2, { t: 'welcome', seats: [{ slot: seat.slot, accountId: seat.uid }] });
      if (op === 17) {
        // Like a real match that is a little behind, it drops a message now and then: here the first try of each ping.
        const { c } = body as { c: number };
        if (seat.pinged === c) seat.send(18, { t: 'pong', c });
        seat.pinged = c;
      }
      if (op === 3) seat.ready = true;
      if (!room.startedAt && [...room.seats.values()].every((one) => one.ready)) {
        room.startedAt = Date.now();
        for (const one of room.seats.values()) one.send(4, { t: 'start' });
      }
    }
  }

  const loop = setInterval(() => {
    if (hung || faults.mute) return;
    for (const room of rooms.values()) {
      room.tick += 1;
      const seats = [...room.seats.values()];
      if (room.id.startsWith('plaza')) {
        const rows = seats.filter((seat) => seat.pose && String(seat.pose) !== seat.told).map((seat) => {
          seat.told = String(seat.pose);
          return [seat.slot, ...seat.pose!];
        });
        if (rows.length) for (const seat of seats) seat.send(3, { t: room.tick, p: rows });
      } else if (room.id.startsWith('pb')) {
        if (room.tick % 6 === 0) for (const seat of seats) seat.send(103, { tick: room.tick, ent: [] });
      } else if (room.startedAt && !room.over) {
        const age = Date.now() - room.startedAt;
        if (age > BOSS_MS && !room.paid) {
          room.paid = true;
          for (const seat of faults.unpaid ? [] : seats) {
            wallets.set(seat.uid, (wallets.get(seat.uid) ?? 0) + 20);
            seat.send(20, { t: 'receipt', boss: '01-marina-bront', status: 'paid', tickets: 20, reason: '' });
          }
        }
        const state = { mode: age > BOSS_MS ? 'clear' : 'play', si: 0, camX: 0, players: [], enemies: [], boss: null, items: [] };
        for (const seat of seats) seat.send(11, { kind: 'sproto-coop-battle-snapshot', tick: room.tick * 6, loop: room.tick * 2, state });
        if (age > OVER_MS) {
          room.over = true;
          for (const seat of seats) seat.send(15, { t: 'end', reason: 'gameover' });
        }
      }
    }
  }, 100);

  server.on('upgrade', (req, sock: Duplex) => {
    if (hung) return;
    open.add(sock);
    const uid = uidIn(new URL(req.url!, 'http://x').searchParams.get('token') ?? '');
    const key = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key}\r\n\r\n`);
    const send = (value: unknown): void => {
      if (hung || sock.destroyed) return;
      const data = Buffer.from(JSON.stringify(value));
      sock.write(Buffer.concat([data.length < 126 ? Buffer.from([0x81, data.length]) : Buffer.from([0x81, 126, data.length >> 8, data.length & 255]), data]));
    };
    const gone = (): void => {
      open.delete(sock);
      for (const room of rooms.values()) room.seats.delete(sock);
    };
    sock.on('error', gone);
    sock.on('close', gone);

    function message(env: Record<string, never> & { cid?: string }): void {
      const e = env as unknown as {
        cid?: string; ping?: object; rpc?: { id: string; payload?: string }; match_join?: { match_id: string }; match_leave?: { match_id: string };
        match_data_send?: { match_id: string; op_code: string; data: string };
      };
      if (e.ping) send({ cid: e.cid, pong: {} });
      else if (e.rpc) send({ cid: e.cid, rpc: { id: e.rpc.id, payload: JSON.stringify(rpc(e.rpc.id, JSON.parse(e.rpc.payload || '{}') as object, uid)) } });
      else if (e.match_join) {
        const id = e.match_join.match_id;
        if (faults.full && id.startsWith('pb')) return send({ cid: e.cid, error: { code: 5, message: 'world_full' } });
        const room = roomOf(id);
        const seat: Seat = {
          pinged: 0, uid, slot: room.seats.size, pose: null, told: '', ready: false,
          send: (op, body) => send({ match_data: { match_id: id, op_code: String(op), data: Buffer.from(JSON.stringify(body)).toString('base64') } }),
        };
        room.seats.set(sock, seat);
        send({ cid: e.cid, match: { match_id: id, authoritative: true, self: { user_id: uid, session_id: randomUUID(), username: 'bot' }, presences: [] } });
        if (id.startsWith('plaza') && !faults.mute) seat.send(2, { t: room.tick, you: seat.slot, shard: 1, roster: [], p: [] });
      } else if (e.match_leave) {
        rooms.get(e.match_leave.match_id)?.seats.delete(sock);
        send({ cid: e.cid });
      } else if (e.match_data_send) {
        const room = rooms.get(e.match_data_send.match_id);
        const seat = room?.seats.get(sock);
        if (seat) heard(room!, seat, Number(e.match_data_send.op_code), JSON.parse(Buffer.from(e.match_data_send.data, 'base64').toString() || '{}'));
      }
    }

    let buffer = Buffer.alloc(0);
    sock.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 6) {
        let length = buffer[1]! & 127;
        let at = 2;
        if (length === 126) {
          if (buffer.length < 8) return;
          length = buffer.readUInt16BE(2);
          at = 4;
        }
        if (buffer.length < at + 4 + length) return;
        const op = buffer[0]! & 15;
        const mask = buffer.subarray(at, at + 4);
        const data = Buffer.from(buffer.subarray(at + 4, at + 4 + length)).map((byte, i) => byte ^ mask[i & 3]!);
        buffer = buffer.subarray(at + 4 + length);
        if (op === 8) return void sock.end();
        if (op === 1 && !hung) message(JSON.parse(Buffer.from(data).toString()));
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    hang: () => { hung = true; },
    close: () => {
      clearInterval(loop);
      for (const sock of open) sock.destroy();
      server.closeAllConnections();
      server.close();
    },
  };
}
