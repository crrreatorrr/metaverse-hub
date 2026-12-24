// A made-up Nakama on loopback for load_mixed.test.ts: just enough of the plaza, The People's Bitcoin,
// Coop Battle, solo games, items, friends and parties for scripts/load/mixed.ts, with faults a real server
// only shows when it breaks.
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';

/** The switches of Release 2. All are off unless a test turns them on. `rooms` 'first': only for the leader who sets out first. */
export interface Switches { items?: boolean; friends?: boolean; parties?: boolean; rooms?: boolean | 'first' }
export const ALL_ON: Switches = { items: true, friends: true, parties: true, rooms: true };

export interface Faults {
  on?: Switches;
  /** Each member of a party gets a room of its own. */
  split?: boolean;
  /** Whoever comes second to a party's room is turned away. */
  refused?: boolean;
  /** A party's first question for its room fails, and so does its word that it is there. */
  shaky?: boolean;
  /** The hub answers every beat, and shows everybody offline: to all, or only to the third player who made an account. */
  hidden?: boolean | 'third';
  /** Asking for a friend is answered, and nothing comes of it. */
  unfriendly?: boolean;
  /** So long takes each log-in. */
  slowLogInMs?: number;
  /** So late comes every answer. */
  slowMs?: number;
  /** An item that was won is not in the inventory, or is there twice. */
  items?: 'lost' | 'double';
  /** No push arrives, as on a bad connection. Then only the beats tell. */
  deaf?: boolean;
  /** Every world of The People's Bitcoin turns players away. */
  full?: boolean;
  /** Matches let players in and then never send anything. */
  mute?: boolean;
  /** Coop bosses fall, but paying for them fails: no Tickets and no receipt. */
  unpaid?: boolean;
}

export interface FakeHub {
  url: string;
  /** How often each call came. */
  calls: ReadonlyMap<string, number>;
  hang(): void;
  close(): void;
}

interface Seat { pinged: number; uid: string; slot: number; pose: number[] | null; told: string; ready: boolean; send(op: number, body: unknown): void }
interface Room { id: string; seats: Map<object, Seat>; startedAt: number; paid: boolean; over: boolean; tick: number }

const COOP = 'sproto-coop-battle';
/** A coop match here: the boss falls after 1.5 s, and everybody is down after 8 s. */
const BOSS_MS = 1500;
const OVER_MS = 8000;
/** Calls a minute for one player, as on the real hub, from the first call on. */
const A_MINUTE: Record<string, number> = {
  'social.beat': 6, 'friends.list': 12, 'friends.add': 30, 'party.get': 30, 'party.invite': 12, 'party.respond': 20, 'party.travel': 4,
  'party.arrival': 40, 'party.arrived': 20, 'inventory.get': 30, 'loadout.equip': 60, 'hub.join': 6, 'portal.enter': 10, 'coop.room_create': 5,
};
interface ItemData {
  items: { id: string; uses?: { hub?: { slot: string } } }[];
  rules: { item: string; game: string; event: string; match: Record<string, unknown> }[];
}
const ITEMS = JSON.parse(readFileSync(new URL('../../data/items.json', import.meta.url), 'utf8')) as ItemData;

interface Who { uid: string; game: string }
interface Account { username: string; password: string }
interface Party { id: string; rev: number; members: string[]; trip: { id: string; game: string; seats: Map<string, 'held' | 'entered' | 'joined'>; asked: Set<string> } | null }
/** A refusal, as the hub's calls answer it. */
const no = (error: string): object => ({ error, message: error });

export async function fakeHub(faults: Faults = {}): Promise<FakeHub> {
  let hung = false;
  const { on = {} } = faults;
  const calls = new Map<string, number>();
  const windows = new Map<string, { from: number; count: number }>();
  const devices = new Map<string, string>();
  const accounts = new Map<string, Account>();
  const tickets = new Map<string, Who>();
  /** Tickets by player and game. */
  const wallets = new Map<string, Map<string, number>>();
  const saves = new Map<string, { data: unknown; version: string }>();
  const answered = new Map<string, unknown>();
  const owned = new Map<string, string[]>();
  const slots = new Map<string, { seq: number; slots: Record<string, string | null> }>();
  /** One player's friends: 0 friend, 1 asked by this player, 2 asked this player. */
  const edges = new Map<string, Map<string, number>>();
  const beats = new Map<string, number>();
  const invites = new Map<string, { to: string; party: Party; from: string }>();
  const parties = new Set<Party>();
  /** The trips so far, and who led the first one. */
  const trips = new Set<string>();
  let firstLeader = '';
  const rooms = new Map<string, Room>();
  const open = new Set<Duplex>();
  const listeners = new Map<string, Set<(value: unknown) => void>>();

  const tokenOf = (uid: string, game = ''): object => ({
    token: ['e30', Buffer.from(JSON.stringify({ uid, game, usn: 'bot', tid: randomUUID(), exp: Math.floor(Date.now() / 1000) + 7200 })).toString('base64url'), 'x'].join('.'),
    refresh_token: `refresh ${uid}`,
  });
  const whoIn = (token: string): Who => {
    const { uid = '', game = '' } = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString() || '{}') as Partial<Who>;
    return { uid, game };
  };
  const roomOf = (id: string): Room => {
    let room = rooms.get(id);
    if (!room) rooms.set(id, (room = { id, seats: new Map(), startedAt: 0, paid: false, over: false, tick: 0 }));
    return room;
  };
  /** The lowest free one, as on the real hub. With one that somebody still has, a bot takes the other's moves for its own. */
  const freeSlot = (room: Room): number => {
    const taken = new Set([...room.seats.values()].map(({ slot }) => slot));
    let slot = 0;
    while (taken.has(slot)) slot += 1;
    return slot;
  };
  const pay = (uid: string, game: string, amount: number): void => {
    const own = wallets.get(uid) ?? new Map<string, number>();
    wallets.set(uid, own.set(game, (own.get(game) ?? 0) + amount));
  };
  const push = (uid: string, code: number, content: object): void => {
    if (faults.deaf) return;
    for (const send of listeners.get(uid) ?? []) send({ notifications: { notifications: [{ id: randomUUID(), subject: 'x', code, content: JSON.stringify(content) }] } });
  };

  // --- items: the hub's own rules

  function won(uid: string, game: string, event: string, data: Record<string, unknown>): string[] {
    const own = owned.get(uid) ?? [];
    owned.set(uid, own);
    const fresh = ITEMS.rules
      .filter((rule) => rule.game === game && rule.event === event && Object.entries(rule.match).every(([key, value]) => data[key] === value))
      .map((rule) => rule.item).filter((item) => !own.includes(item));
    if (on.items && faults.items !== 'lost') own.push(...fresh, ...(faults.items === 'double' ? fresh : []));
    return on.items ? fresh : [];
  }

  // --- friends and parties

  const edgesOf = (uid: string): Map<string, number> => {
    if (!edges.has(uid)) edges.set(uid, new Map());
    return edges.get(uid)!;
  };
  const hiddenFrom = (uid: string): boolean => (faults.hidden === 'third' ? [...accounts.keys()][2] === uid : !!faults.hidden);
  const partyOf = (uid: string): Party | undefined => [...parties].find((party) => party.members.includes(uid));
  const changed = (party: Party): void => {
    party.rev += 1;
    for (const uid of party.members) push(uid, 1101, { partyId: party.id, rev: party.rev });
  };
  const view = (uid: string): object | null => {
    const party = partyOf(uid);
    if (!party) return null;
    const { id, rev, members, trip } = party;
    const travel = trip && { travelId: trip.id, game: trip.game, room: on.rooms === true || (on.rooms === 'first' && members[0] === firstLeader) ? 'private' : 'none', seats: [...trip.seats].map(([userId, state]) => ({ userId, state })) };
    return { partyId: id, rev, leaderId: members[0], members: members.map((userId) => ({ userId })), travel };
  };
  const invitesTo = (uid: string): [string, { party: Party; from: string }][] => [...invites].filter(([, invite]) => invite.to === uid);

  function social(name: string, body: { userId?: string; username?: string; inviteId?: string; game?: string; cancel?: boolean; travelId?: string }, { uid, game }: Who): unknown {
    if (!on.friends || (name.startsWith('party.') && !on.parties)) return no('unsupported');
    if (!accounts.has(uid)) return no('sign_in_required');
    if (name === 'social.beat') {
      beats.set(uid, Date.now());
      const requests = [...edgesOf(uid).values()].filter((state) => state === 2).length;
      return { rev: 0, party: on.parties ? view(uid) : null, invites: invitesTo(uid).length, requests, nextMs: faults.deaf ? 15_000 : 45_000 };
    }
    if (name === 'friends.list') {
      return {
        friends: [...edgesOf(uid)].map(([userId, state]) => ({
          userId, username: accounts.get(userId)!.username, state, online: state === 0 && !hiddenFrom(uid) && Date.now() - (beats.get(userId) ?? 0) < 150_000,
        })),
      };
    }
    if (name === 'friends.add') {
      const to = body.userId ?? [...accounts].find(([, account]) => account.username === body.username)?.[0];
      if (!to) return no('user_not_found');
      if (faults.unfriendly) return { state: 1 };
      const accepts = edgesOf(uid).get(to) === 2;
      edgesOf(uid).set(to, accepts ? 0 : 1);
      edgesOf(to).set(uid, accepts ? 0 : 2);
      push(to, 1104, {});
      return { state: accepts ? 0 : 1 };
    }
    if (name === 'party.get') return { party: view(uid), invites: invitesTo(uid).map(([inviteId, { party, from }]) => ({ inviteId, partyId: party.id, from: { userId: from } })) };
    if (name === 'party.respond') {
      const invite = invites.get(body.inviteId!);
      if (invite?.to !== uid) return no('invite_invalid');
      invites.delete(body.inviteId!);
      invite.party.members.push(uid);
      changed(invite.party);
      return { party: view(uid) };
    }
    let party = partyOf(uid);
    if (name === 'party.invite') {
      if (edgesOf(uid).get(body.userId!) !== 0) return no('not_allowed');
      if (!party) parties.add((party = { id: randomUUID(), rev: 1, members: [uid], trip: null }));
      if (party.members[0] !== uid) return no('not_leader');
      const inviteId = randomUUID();
      invites.set(inviteId, { to: body.userId!, party, from: uid });
      push(body.userId!, 1102, { inviteId, partyId: party.id, from: uid, name: 'bot', size: party.members.length, expiresAt: Date.now() + 600_000 });
      return { sent: true };
    }
    if (name === 'party.travel') {
      if (party?.members[0] !== uid || game) return no('not_leader');
      party.trip = body.cancel ? null : { id: randomUUID(), game: body.game!, seats: new Map(party.members.map((member) => [member, 'held'])), asked: new Set() };
      if (party.trip) {
        trips.add(party.trip.id);
        firstLeader ||= uid;
      }
      changed(party);
      for (const member of party.trip ? party.members : []) push(member, 1103, { partyId: party.id, travelId: party.trip!.id, game: body.game });
      return { party: view(uid) };
    }
    const trip = party?.trip;
    if (!trip?.seats.has(uid) || trip.game !== game) return name === 'party.arrival' ? { arrival: null } : no('not_on_travel');
    if (name === 'party.arrival') {
      // Whoever asks first has to wait once.
      const state = trip.asked.has(uid) ? 'ready' : 'wait';
      trip.asked.add(uid);
      if (faults.shaky && state === 'wait') return no('room_failed');
      return { arrival: { travelId: trip.id, game, room: 'private', state, ...(state === 'wait' ? { retryMs: 300 } : { matchId: `coop.${trip.id}${faults.split ? `.${uid}` : ''}` }) } };
    }
    if (name === 'party.arrived') {
      if (faults.shaky) return no('timeout');
      trip.seats.set(uid, 'joined');
      changed(party!);
      return { ok: true };
    }
    return no('not_found');
  }

  // --- the calls

  interface Body {
    code?: string; username?: string; password?: string; game?: string; travel?: string; amount?: number; key?: string; eventId?: string;
    data?: Record<string, unknown>; catalogVersion?: string; target?: string; slot?: string; itemId?: string; seq?: number;
  }

  function limited(name: string, uid: string): boolean {
    const most = A_MINUTE[name];
    if (!most) return false;
    const key = `${name} ${uid}`;
    let window = windows.get(key);
    if (!window || Date.now() - window.from >= 60_000) windows.set(key, (window = { from: Date.now(), count: 0 }));
    window.count += 1;
    return window.count > most;
  }

  function rpc(name: string, body: Body, who: Who): unknown {
    const { uid, game } = who;
    calls.set(name, (calls.get(name) ?? 0) + 1);
    if (limited(name, uid)) return no('rate_limited');
    if (/^(social|friends|party)\./.test(name)) return social(name, body, who);
    if (name === 'tickets.balances') return { wallets: [...(wallets.get(uid) ?? [])].map(([id, balance]) => ({ game: id, balance })) };
    if (name === 'profile.get') {
      return { features: ['identity.v1', 'import.v1', ...(on.items ? ['items.v1'] : []), ...(on.friends ? ['friends.v1'] : []), ...(on.friends && on.parties ? ['party.v1'] : [])] };
    }
    if (name === 'account.claim') {
      if (accounts.has(uid)) return no('account_claimed');
      accounts.set(uid, { username: body.username!, password: body.password! });
      // From now on only the name and the password lead to this account.
      for (const [device, id] of devices) if (id === uid) devices.delete(device);
      return { claimed: true };
    }
    if (name === 'inventory.get') {
      if (!on.items) return no('unsupported');
      const items = [...new Set(owned.get(uid))].map((id) => ({ id, qty: owned.get(uid)!.filter((one) => one === id).length }));
      return { ok: true, v: 1, catalogVersion: 'c1', items, worn: { hub: { seq: slots.get(uid)?.seq ?? 0 } }, serverTime: Date.now(), ...(body.catalogVersion !== 'c1' && { catalog: ITEMS.items }) };
    }
    if (name === 'loadout.equip') {
      const worn = slots.get(uid) ?? { seq: 0, slots: {} };
      const fits = ITEMS.items.find(({ id }) => id === body.itemId)?.uses?.hub?.slot === body.slot;
      const reason = !fits ? 'bad_slot' : !owned.get(uid)?.includes(body.itemId!) ? 'not_owned' : body.seq! <= worn.seq ? 'stale_seq' : '';
      if (!reason) slots.set(uid, { seq: body.seq!, slots: { ...worn.slots, [body.slot!]: body.itemId! } });
      return { ok: !reason, ...(reason && { reason }), ...(slots.get(uid) ?? worn) };
    }
    if (name === 'tickets.earn' || name === 'session.event') {
      const key = `${uid} ${body.key}`;
      if (!answered.has(key)) {
        const boss = body.eventId === 'sproto.boss_defeated';
        if (name === 'tickets.earn' || boss) pay(uid, game, body.amount ?? 20);
        answered.set(key, name === 'tickets.earn' ? { ok: true } : { granted_items: won(uid, game, body.eventId!, body.data!) });
      }
      return answered.get(key);
    }
    if (name === 'save.get') return saves.get(`${uid} ${game}`) ?? { data: null };
    if (name === 'save.put') {
      const save = { data: body.data, version: randomUUID() };
      saves.set(`${uid} ${game}`, save);
      return { version: save.version };
    }
    if (name === 'hub.join') return { matchId: 'plaza.1', shard: 1 };
    if (name === 'pb.worlds') return { sim: 's', worlds: [{ world: 1, matchId: 'pb.1', players: 0, max: 100 }] };
    if (name === 'coop.version') return { protocol: 1, fingerprint: 'f' };
    if (name === 'coop.room_create') {
      const code = randomUUID();
      return { matchId: `coop.${code}`, code };
    }
    if (name === 'coop.room_join') return { matchId: `coop.${body.code}` };
    if (name === 'portal.enter') {
      const party = partyOf(uid);
      if (body.travel) {
        if (party?.trip?.id !== body.travel || party!.trip!.game !== body.game) return no('not_on_travel');
        party!.trip!.seats.set(uid, 'entered');
        changed(party!);
      }
      const ticket = randomUUID();
      tickets.set(ticket, { uid, game: body.game! });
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
      const body = JSON.parse(text || '{}') as Body & { id?: string; token?: string };
      const send = (value: unknown): void => void res.setHeader('content-type', 'application/json').end(JSON.stringify(value));
      const answer = (value: unknown): void => void (faults.slowMs ? setTimeout(send, faults.slowMs, value) : send(value));
      if (url.pathname.endsWith('/authenticate/device')) {
        if (!devices.has(body.id!)) devices.set(body.id!, randomUUID());
        answer(tokenOf(devices.get(body.id!)!));
      } else if (url.pathname.endsWith('/authenticate/custom')) {
        const { uid, game } = tickets.get(body.id!.slice(2))!;
        answer(tokenOf(uid, game));
      } else if (url.pathname.endsWith('/authenticate/email')) {
        const uid = [...accounts].find(([, { username, password }]) => username === url.searchParams.get('username') && password === body.password)?.[0];
        if (!uid) res.statusCode = 401;
        setTimeout(() => answer(uid ? tokenOf(uid) : { code: 16, message: 'Invalid credentials.' }), faults.slowLogInMs ?? 0);
      } else if (url.pathname.endsWith('/session/refresh')) answer(tokenOf(body.token!.slice('refresh '.length)));
      else answer(rpc(decodeURIComponent(url.pathname.split('/v2/rpc/')[1]!), body, whoIn((req.headers.authorization ?? '').slice(7))));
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
            pay(seat.uid, COOP, 20);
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
    const who = whoIn(new URL(req.url!, 'http://x').searchParams.get('token') ?? '');
    const { uid } = who;
    const key = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key}\r\n\r\n`);
    const send = (value: unknown): void => {
      if (hung || sock.destroyed) return;
      const data = Buffer.from(JSON.stringify(value));
      sock.write(Buffer.concat([data.length < 126 ? Buffer.from([0x81, data.length]) : Buffer.from([0x81, 126, data.length >> 8, data.length & 255]), data]));
    };
    listeners.set(uid, (listeners.get(uid) ?? new Set()).add(send));
    const gone = (): void => {
      open.delete(sock);
      listeners.get(uid)!.delete(send);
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
      else if (e.rpc) send({ cid: e.cid, rpc: { id: e.rpc.id, payload: JSON.stringify(rpc(e.rpc.id, JSON.parse(e.rpc.payload || '{}') as Body, who)) } });
      else if (e.match_join) {
        const id = e.match_join.match_id;
        if (faults.full && id.startsWith('pb')) return send({ cid: e.cid, error: { code: 5, message: 'world_full' } });
        const room = roomOf(id);
        if (faults.refused && trips.has(id.slice('coop.'.length)) && room.seats.size) return send({ cid: e.cid, error: { code: 5, message: 'room_closed' } });
        const seat: Seat = {
          pinged: 0, uid, slot: freeSlot(room), pose: null, told: '', ready: false,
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
    calls,
    hang: () => { hung = true; },
    close: () => {
      clearInterval(loop);
      for (const sock of open) sock.destroy();
      server.closeAllConnections();
      server.close();
    },
  };
}
