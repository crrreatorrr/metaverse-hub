// Sproto Fighter ranked duels (games/fighter_ranked.ts): who may queue, that a ranked ticket meets only
// ranked tickets and every other ticket stays as it was, what START, OUTCOME, CANCEL and RATING say, what is
// done when the database does not take the rating, and what is only logged. The rules of the rating are SQL
// and run in server/test/pg/fighter_ranked.test.ts. That a duel without the parameter `ranked` does what it
// always did is server/test/unit/sproto_duel_pin.test.ts.
import assert from 'node:assert/strict';
import { loadModule, plain, presence, type CtxInput, type LoadedModule } from '../unit/harness';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [A, B, C, D, GUEST] = [id(1), id(2), id(3), id(4), id(9)];
const OP = { HELLO: 1, START: 2, OUTCOME: 6, CANCEL: 7, INPUTS: 8, DESYNC: 10, RATING: 11 };
const NOW = 1_700_000_000_000;
const SECOND = 20;
/** Addresses for documentation (RFC 5737, RFC 3849): two networks that are not the same. */
const HOME = '203.0.113.7';
const AWAY = '198.51.100.20';

type Message = Record<string, unknown> & { record?: Record<string, unknown> };
interface State { phase: string; simFrame: number; inputBase: number; game: string | null; outcome: Message | null }

/** What the SQL functions answer in these tests, and how often they fail first. */
const db = { flag: 'on', allow: [] as string[], fails: 0, rating: { rating: 1016, duels: 12, opponents: 6, listed: true } };
const WRITTEN = { points: 16, cut: null as string | null, ratings: [1016, 984], duels: [12, 3] };
let written: object = WRITTEN;
let watch = () => {};

function server(): LoadedModule {
  const mod = loadModule({ clock: NOW, gojaState: true });
  for (const [user, name] of [[A, 'ada'], [B, 'bea <b>'], [C, 'cleo'], [D, 'dora']] as const) {
    mod.nk.accounts.set(user, { user: { userId: user, username: name }, email: `${name.slice(0, 3)}@example.test` });
  }
  mod.nk.accounts.set(GUEST, { user: { userId: GUEST, username: 'guest' } });
  mod.nk.onSql('FROM game.server_flags', (args) => [{ result: JSON.stringify(args[0] === 'fighter_ranked'
    ? { state: db.flag, allowlist: db.allow, percent: 0 } : { state: 'on', allowlist: [], percent: 0 }) }]);
  mod.nk.onSql("'listed'", () => [{ result: JSON.stringify(db.rating) }]);
  mod.nk.onSql('game.fighter_ranked_points', () => [{ result: JSON.stringify({
    ratings: [1100, 1000], win: { points: 12, cut: null }, draw: { points: -4, cut: null }, loss: { points: -20, cut: 'opponent' },
  }) }]);
  mod.nk.onSql('game.fighter_ranked_record', () => {
    watch();
    if (db.fails > 0) { db.fails -= 1; throw new Error('canceling statement due to lock timeout'); }
    return [{ result: JSON.stringify(written) }];
  });
  mod.nk.onSql('game.fighter_duel_record', () => { watch(); return [{ result: '{"recorded": true}' }]; });
  mod.nk.onSql('game.award_event', () => [{ result: JSON.stringify({ granted_items: ['fighter_duelist_title'] }) }]);
  mod.nk.sqlCalls.length = 0; // the migrations
  mod.logger.lines.length = 0;
  return mod;
}
let mod = server();
const sim = String(mod.global.SPROTO_SIM_VERSION);
const hub = (userId: string, clientIp?: string): CtxInput => ({ userId, vars: { scope: 'hub' }, clientIp });
interface Check { open?: boolean; reason?: string; error?: string; retryAt?: number; [key: string]: unknown }
const check = (userId: string, clientIp?: string) => mod.call<Check>('fighter.ranked_check', hub(userId, clientIp));
const calls = (name: string) => mod.nk.sqlCalls.filter((call) => call.sql.includes(name));
const lines = (level: string, text: string) => mod.logger.lines.filter((line) => line.level === level && line.message.includes(text)).map((line) => line.message);
const user = (userId: string) => presence(userId, (mod.nk.accounts.get(userId) as { user: { username: string } }).user.username, `s-${userId.slice(-3)}`);

interface Add { minCount: number; maxCount: number; query: string; countMultiple?: number; stringProperties: Record<string, string>; numericProperties?: Record<string, number> }
const ticket = (more: Record<string, string> = {}, rest: Partial<Add> = {}): Add => ({
  minCount: 2, maxCount: 2, query: '+properties.game:sproto-fighter +properties.wager:ranked',
  stringProperties: { game: 'sproto-fighter', wager: 'ranked', sim, rematch: 'none', ...more }, ...rest,
});
const add = (userId: string, wanted: Add, clientIp?: string) =>
  plain(mod.rtBefore('MatchmakerAdd', hub(userId, clientIp), { cid: '7', matchmakerAdd: plain(wanted) })) as { cid: string; matchmakerAdd: Add };
/** The ticket of a player who asked first. */
const queue = (userId: string, clientIp?: string) => { check(userId, clientIp); return add(userId, ticket(), clientIp).matchmakerAdd; };

/** Nakama's rule: every `+` term of the query must be in the other ticket. */
const finds = (searching: Add, other: Add) => searching.query.split(' ').every((term) => {
  const [, key, value] = /^\+properties\.(\w+):(.+)$/.exec(term) ?? assert.fail(`a term that is not required: ${term}`);
  return other.stringProperties[key!] === value;
});

// ---- fighter.ranked_check
{
  assert.equal(mod.call<Check>('fighter.ranked_check', {}).error, 'unauthorized');
  assert.equal(mod.call<Check>('fighter.ranked_check', { userId: A, vars: { scope: 'game', game: 'sproto-racer' } }).error, 'wrong_scope');
  const open = { ...db.rating, listFrom: { duels: 10, opponents: 5 }, open: true };
  assert.deepEqual(check(A, HOME), open);
  assert.deepEqual(mod.call('fighter.ranked_check', { userId: A, vars: { scope: 'game', game: 'sproto-fighter', sid: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' }, clientIp: HOME }), open, "Fighter's own session");
  assert.deepEqual(check(GUEST, HOME), { open: false, reason: 'sign_in_required' });
  db.flag = 'off';
  mod = server();
  assert.deepEqual(check(A, HOME), { open: false, reason: 'ranked_off' });
  assert.deepEqual(check(GUEST, HOME), { open: false, reason: 'ranked_off' }, 'a guest is not told to sign in for something that is off');
  assert.equal(calls('fighter_rating').length, 0);
  db.flag = 'allowlist';
  db.allow = [A];
  mod = server();
  assert.deepEqual([check(A).open, check(B).reason], [true, 'ranked_off'], 'the flag is asked for this player');
  db.flag = 'on';
  // Before a restart the rating still shows, but nobody can queue.
  mod = server();
  const deadline = NOW / 1000 + 600;
  assert.equal(mod.call<Check>('maint.begin', {}, { reason: 'test', deadline }).error, undefined);
  assert.deepEqual(check(A), { ...open, open: false, reason: 'maintenance', retryAt: deadline * 1000 });
  assert.throws(() => add(A, ticket()), /maintenance/);
  mod = server();
  for (let i = 0; i < 30; i += 1) assert.equal(check(A).error, undefined, `check ${i + 1}`);
  assert.equal(check(A).error, 'rate_limited');
  assert.equal(check(B).error, undefined);
}
// The hourly run over the list never stands in a player's way.
{
  mod = server();
  mod.nk.onSql("name = 'fighter_ranked'", () => { throw new Error('database is busy'); });
  assert.equal(check(A).open, true);
  assert.equal(lines('error', 'list sweep failed').length, 1);
}

// ---- the address: compared by network, kept as a hash in memory for a quarter of an hour, and nowhere else
{
  const { network } = mod.global.FighterRanked as { network: (address: unknown) => string };
  const networks: [string | undefined, string][] = [
    [HOME, HOME], [` ${HOME} `, HOME], ['203.0.113.8', '203.0.113.8'], [`::ffff:${HOME}`, HOME], ['::ffff:cb00:7107', HOME],
    ['2001:db8:1:2:aaaa::1', '2001:db8:1:2::/64'], ['2001:0DB8:0001:0002:bbbb:0:0:9', '2001:db8:1:2::/64'], ['2001:db8:1:3::1', '2001:db8:1:3::/64'], ['2001:db8::1', '2001:db8:0:0::/64'],
    // Not a player's, or no address.
    ['10.1.2.3', ''], ['172.18.0.1', ''], ['172.32.0.1', '172.32.0.1'], ['192.168.1.4', ''], ['127.0.0.1', ''], ['100.64.0.9', ''], ['100.128.0.9', '100.128.0.9'], ['169.254.1.1', ''], ['0.0.0.0', ''],
    ['::1', ''], ['::', ''], ['fe80::1%en0', ''], ['fd12:3456::1', ''], ['::ffff:10.0.0.1', ''],
    [undefined, ''], ['', ''], ['unknown', ''], ['300.1.1.1', ''], ['1.2.3', ''], ['2001:db8:::1', ''], ['1:2:3', ''], ['1:2:3:4:5:6:7:8:9', ''], [':1:2:3:4:5:6:7', ''],
  ];
  for (const [address, expected] of networks) assert.equal(network(address), expected, String(address));

  mod = server();
  const kept: [string, unknown, number][] = [];
  const put = mod.nk.localcachePut as (key: string, value: unknown, ttl: number) => void;
  mod.nk.localcachePut = (key: string, value: unknown, ttl: number) => { if (key.includes('fighter:ranked:') && !key.startsWith('rl')) kept.push([key, value, ttl]); put(key, value, ttl); };
  const answer = check(A, HOME);
  const sent = add(A, ticket(), HOME);
  const byName = Object.fromEntries(kept.map(([key, value, ttl]) => [key, { value: JSON.parse(String(value)) as unknown, ttl }]));
  const own = byName[`fighter:ranked:check:${A}`]!;
  assert.equal(own.ttl, 900);
  assert.match(JSON.stringify(own.value), /^\["[0-9a-f]{64}"\]$/);
  const hash = (own.value as string[])[0]!;
  assert.notEqual(hash, (mod.nk.sha256Hash as (text: string) => string)(HOME), 'the hash has a key');
  const everywhere = JSON.stringify([answer, sent, mod.nk.sqlCalls, mod.logger.lines, [...mod.nk.storage]]);
  for (const secret of [HOME, hash]) assert.ok(!everywhere.includes(secret), 'neither the address nor its hash goes anywhere');
  assert.ok(!JSON.stringify([...mod.nk.localcache].filter(([key]) => key.includes('ranked'))).includes(HOME));

  // A server that sees no address says so once and goes on.
  mod = server();
  for (const who of [A, B, A]) assert.equal(check(who, '172.18.0.1').open, true);
  assert.equal(lines('warn', 'sees no address').length, 1);
}

// ---- the hook: a ranked ticket is written by the server, whatever the page sent
{
  mod = server();
  assert.throws(() => add(A, ticket()), /check_first/);
  const clean = queue(A, HOME);
  assert.deepEqual(clean, {
    minCount: 2, maxCount: 2,
    query: `+properties.game:sproto-fighter-ranked +properties.wager:ranked +properties.sim:${sim}`,
    stringProperties: { game: 'sproto-fighter-ranked', wager: 'ranked', sim, rematch: 'none' },
    numericProperties: {},
  });
  // Nothing a page adds or leaves out gets through.
  const odd = ticket({ rematch: 'their-tag', network: 'x', friend: B, elo: '9000' }, {
    minCount: 3, maxCount: 8, countMultiple: 2, query: '+properties.game:sproto-fighter +properties.rematch:their-tag', numericProperties: { rating: 5000 },
  });
  assert.deepEqual(add(A, odd, HOME), { cid: '7', matchmakerAdd: clean });
  for (const query of ['', '*', '+properties.wager:0', '+properties.game:sproto-fighter +properties.wager:1']) assert.deepEqual(add(A, ticket({}, { query }), HOME).matchmakerAdd, clean, query);

  assert.throws(() => add(A, ticket({ sim: 'older' })), /version_mismatch/);
  assert.throws(() => add(GUEST, ticket()), /sign_in_required/, 'also a guest who never asked');
  assert.throws(() => add(B, ticket()), /check_first/, 'the check of someone else does not count');
  mod.nk.localcache.delete(`fighter:ranked:check:${A}`); // 15 minutes later
  assert.throws(() => add(A, ticket()), /check_first/);
  db.flag = 'off';
  mod = server();
  assert.throws(() => add(A, ticket()), /ranked_off/);
  db.flag = 'on';
  mod = server();
  // The queue behind the hook has no door of its own.
  for (const vars of [{ scope: 'hub' }, null, { scope: 'game', game: 'sproto-fighter' }] as CtxInput['vars'][]) {
    check(A);
    assert.throws(() => mod.rtBefore('MatchmakerAdd', { userId: A, vars }, { matchmakerAdd: ticket({ game: 'sproto-fighter-ranked' }) }), /wrong_scope|wrong_game/);
  }
}

// ---- every other ticket passes as it was, and meets no ranked one
{
  const others: Add[] = [];
  for (const wager of ['0', '1', '', 'Ranked', 'ranked ', '2']) {
    for (const rematch of ['none', 'a tag', undefined]) {
      const props = ticket({ wager }).stringProperties;
      if (rematch === undefined) delete props.rematch; else props.rematch = rematch;
      others.push({ minCount: 2, maxCount: 2, query: `+properties.game:sproto-fighter +properties.wager:${wager || '0'} +properties.sim:${sim}`, stringProperties: props, numericProperties: { any: 3 } });
    }
  }
  const { wager: _wager, ...plainProps } = ticket().stringProperties;
  others.push({ minCount: 2, maxCount: 4, countMultiple: 2, query: '+properties.game:sproto-fighter', stringProperties: plainProps });
  // A quick ticket that looks for ranked ones is a quick ticket.
  others.push({ minCount: 2, maxCount: 2, query: '+properties.game:sproto-fighter +properties.wager:ranked', stringProperties: { game: 'sproto-fighter', wager: '0', sim } });
  for (const flag of ['on', 'off']) {
    db.flag = flag;
    mod = server();
    for (const other of others) assert.deepEqual(add(A, other, HOME), { cid: '7', matchmakerAdd: other }, `${flag} ${JSON.stringify(other)}`);
    for (const other of others) assert.deepEqual(add(GUEST, other), { cid: '7', matchmakerAdd: other }, 'a guest too');
    assert.equal(mod.nk.sqlCalls.length, 0, 'and asks the database nothing');
    assert.ok(![...mod.nk.localcache.keys()].some((key) => key.startsWith('fighter:ranked:')));
    const racer: Add = { minCount: 2, maxCount: 8, query: '+properties.game:sproto-coop-battle', stringProperties: { game: 'sproto-coop-battle', wager: 'ranked' } };
    const game: CtxInput = { userId: A, vars: { scope: 'game', game: 'sproto-coop-battle' } };
    assert.deepEqual(plain((mod.rtBefore('MatchmakerAdd', game, { matchmakerAdd: plain(racer) }).matchmakerAdd as Add).stringProperties.wager), 'ranked', 'the word means nothing in another game');
  }
  db.flag = 'on';
  mod = server();
  const ranked = queue(A);
  assert.ok(finds(ranked, queue(B)) && finds(queue(B), ranked), 'two ranked tickets meet');
  for (const other of others) {
    const passed = add(C, other).matchmakerAdd;
    if (/^\+/.test(passed.query)) assert.ok(!finds(passed, ranked) && !finds(ranked, passed), JSON.stringify(passed));
  }
  // An older page's query, and one that asks for everything.
  for (const query of ['*', '', '+properties.wager:ranked', `+properties.sim:${sim}`]) {
    const passed = add(C, { ...others[0]!, query }).matchmakerAdd;
    assert.ok(!finds(passed, ranked), query);
  }
}

// ---- two tickets become a duel
const meet = (tickets: [string, Add][], more: object = {}) => {
  let params: Record<string, string> | null = null;
  const make = mod.nk.matchCreate as (module: string, given: object) => string;
  mod.nk.matchCreate = (module: string, given: Record<string, string>) => { params = plain(given); return make(module, given); };
  const matchId = mod.matchmake(tickets.map(([userId, t]) => ({ presence: user(userId), properties: t.stringProperties, ...more })));
  mod.nk.matchCreate = make;
  return { matchId, params: params as Record<string, string> | null };
};
{
  mod = server();
  const tickets: [string, Add][] = [[A, queue(A, HOME)], [B, queue(B, AWAY)]];
  mod.clock!.now += 7_400;
  const { matchId, params } = meet(tickets);
  assert.ok(matchId);
  assert.deepEqual(params, { players: JSON.stringify([A, B]), names: JSON.stringify({ [A]: 'ada', [B]: 'bea b' }), wager: '0', sim, ranked: 'rated' });
  assert.deepEqual(lines('info', 'sproto duel created'), [`sproto duel created ${matchId} ranked rated waited_s=7,7`]);
  assert.equal(mod.driver(matchId!).match.label, '{"game":"sproto-fighter","wager":false}');

  // One network for both, by the check or by the socket.
  for (const [checkA, addA, checkB, addB, expected] of [
    [HOME, HOME, HOME, HOME, 'same_network'], [HOME, AWAY, HOME, '192.0.2.1', 'same_network'], [HOME, AWAY, '192.0.2.1', AWAY, 'same_network'],
    ['2001:db8:1:2::1', undefined, undefined, '2001:db8:1:2:ffff::2', 'same_network'], ['2001:db8:1:2::1', HOME, '2001:db8:1:3::1', AWAY, 'rated'],
    [undefined, undefined, undefined, undefined, 'rated'], ['10.0.0.1', '10.0.0.1', '10.0.0.1', '10.0.0.1', 'rated'],
  ] as [string?, string?, string?, string?, string?][]) {
    mod = server();
    check(A, checkA);
    check(B, checkB);
    const pair: [string, Add][] = [[A, add(A, ticket(), addA).matchmakerAdd], [B, add(B, ticket(), addB).matchmakerAdd]];
    const made = meet(pair);
    assert.equal(made.params?.ranked, expected, JSON.stringify([checkA, addA, checkB, addB]));
    assert.equal(lines('info', `ranked ${expected} waited_s=`).length, 1, 'how often it happens is in the log');
    assert.ok(!/203\.0|198\.51|[0-9a-f]{64}/.test(JSON.stringify([made.params, mod.logger.lines])));
  }

  // No duel for anything else.
  mod = server();
  const [a, b] = [queue(A), queue(B)];
  const quick = ticket({ wager: '0' });
  assert.equal(meet([[A, a], [A, a]]).matchId, undefined, 'the same player twice');
  assert.equal(meet([[A, a], [B, b], [C, queue(C)]]).matchId, undefined, 'three');
  assert.equal(meet([[A, a], [B, quick]]).matchId, undefined);
  assert.equal(meet([[A, quick], [B, b]]).matchId, undefined);
  assert.equal(meet([[A, a], [D, a]]).matchId, undefined, 'a ticket that no hook wrote');
  assert.equal(meet([[A, a], [B, b]], { partyId: 'party' }).matchId, undefined, 'a party');
  assert.equal(meet([[A, a], [B, { ...b, stringProperties: { ...b.stringProperties, sim: 'older' } }]]).matchId, undefined);
  assert.ok(meet([[A, a], [B, b]]).matchId, 'and the two themselves still do');
  mod.nk.localcache.set(`guest:${B}`, '1');
  assert.equal(meet([[A, a], [B, b]]).matchId, undefined, 'a guest');
  mod.nk.localcache.delete(`guest:${B}`);
  mod.call('maint.begin', {}, { reason: 'test', deadline: NOW / 1000 + 600 });
  assert.equal(meet([[A, a], [B, b]]).matchId, undefined, 'maintenance');
  // A ranked word in the game's own queue makes no ranked duel.
  mod = server();
  assert.equal(meet([[A, ticket({ wager: '0' })], [B, ticket({ wager: '0' })]]).params?.ranked, undefined);
}

// ---- the duel
const realSim = mod.global.SprotoSim as object;
function fight(winner: 0 | 1 | 2 | null, broken = false): void {
  mod.global.SprotoSim = Object.create(realSim, { step: { value: (game: { winner: number | null }) => {
    if (broken) throw new Error('simulation broke');
    if (winner !== null) game.winner = winner;
  } } }) as object;
}
function start(ranked: string | null = 'rated', players: [string, string] = [A, B], hello = true) {
  const m = mod.startMatch('sproto_duel', { players: JSON.stringify(players), names: '{}', wager: '0', sim, ...(ranked ? { ranked } : {}) });
  const [a, b] = players.map(user) as [ReturnType<typeof user>, ReturnType<typeof user>];
  m.join([a, b], hub(A));
  mod.nk.sqlCalls.length = 0;
  mod.logger.lines.length = 0;
  if (hello) m.loop([a, b].map((sender, seat) => ({ sender, opCode: OP.HELLO, data: { fighter: seat ? 'vela' : 'rivet', stage: 'ranch', sim } })));
  const state = () => m.state as State;
  const frames = (count: number, checks?: { seat: number; list: number[][] }) => {
    const from = state().inputBase;
    const masks = new Array<number>(count).fill(0);
    m.loop([a, b].map((sender, seat) => ({ sender, opCode: OP.INPUTS, data: { start: from, masks, ...(checks?.seat === seat ? { checks: checks.list } : {}) } })));
  };
  const health = (first: number, second: number) => {
    const game = JSON.parse(state().game!) as { fighters: { hp: number }[] };
    game.fighters[0]!.hp = first;
    game.fighters[1]!.hp = second;
    Object.assign(m.state as State, { game: JSON.stringify(game) });
  };
  /** Each player's messages with this number, in seat order. */
  const told = (op: number) => players.map((userId) => m.dispatcher.broadcasts
    .filter((message) => message.opCode === op && (message.presences ?? []).some((p) => p.userId === userId))
    .map((message) => JSON.parse(String(message.data)) as Message));
  return { m, a, b, id: m.match.matchId, state, frames, health, told };
}
type Duel = ReturnType<typeof start>;
const report = (duel: Duel, seat: 0 | 1) => duel.m.loop([{ sender: seat ? duel.b : duel.a, opCode: OP.DESYNC, data: { frame: 1, local: 1, remote: 2 } }]);
const records = (duel: Duel, op: number) => duel.told(op).map((messages) => messages.map((message) => message.record));

// START: each player's own rating and what each end changes for them.
{
  mod = server();
  const duel = start();
  const [first, second] = duel.told(OP.START).map((messages) => messages[0]!);
  assert.deepEqual(first!.ranked, { rated: true, rating: 1100, win: 12, draw: -4, lose: -20 });
  assert.deepEqual(second!.ranked, { rated: true, rating: 1000, win: 20, draw: 4, lose: -12, limit: 'opponent' });
  assert.deepEqual([first!.wager, second!.wager], [null, null]);
  assert.deepEqual(start('same_network').told(OP.START).map((messages) => messages[0]!.ranked), [{ rated: false, reason: 'same_network' }, { rated: false, reason: 'same_network' }]);
  assert.equal(mod.nk.sqlCalls.filter((call) => call.sql.includes('fighter_ranked')).length, 0);
  for (const message of start(null).told(OP.START)) assert.deepEqual(Object.keys(message[0]!), ['seat', 'fighters', 'stage', 'names', 'wager'], 'a quick duel as always');
}

// OUTCOME: the rating is written first, and each player gets their own numbers.
const ENDS: [reason: string, winner: string | null, frames: number, end: (duel: Duel) => void][] = [
  ['verified', A, 1, (duel) => { fight(0); duel.frames(6); }],
  ['verified', B, 1, (duel) => { fight(1); duel.frames(6); }],
  ['draw', null, 1, (duel) => { fight(2); duel.frames(6); }],
  ['forfeit', A, 30, (duel) => { duel.frames(30); duel.m.leave([duel.b]); duel.m.ticks(202); }],
  ['forfeit', B, 0, (duel) => { duel.m.loop(Array.from({ length: 100 }, () => ({ sender: duel.a, opCode: 99, data: {} }))); }],
];
for (const [reason, winner, frames, end] of ENDS) {
  mod = server();
  fight(null);
  const duel = start();
  let before = -1;
  watch = () => { before = duel.told(OP.OUTCOME).flat().length; };
  end(duel);
  watch = () => {};
  assert.equal(duel.state().outcome?.reason, reason);
  assert.equal(before, 0, `${reason}: written before OUTCOME`);
  assert.deepEqual(calls('game.fighter_ranked_record').map((call) => plain(call.args)), [[duel.id, A, B, winner, reason, 'rivet', 'vela', frames, 10, 5]]);
  const own = [{ state: 'changed', change: 16, rating: 1016, duels: 12 }, { state: 'changed', change: -16, rating: 984, duels: 3 }];
  // Who has left gets no message. The rest is what it is in a quick duel.
  const seats = reason !== 'forfeit' ? [0, 1] : [winner === A ? 0 : 1];
  for (const seat of [0, 1]) assert.deepEqual(records(duel, OP.OUTCOME)[seat]!.slice(0, 1), seats.includes(seat) || winner === B ? [own[seat]] : [], `${reason} seat ${seat}`);
  const { record: _record, ...rest } = duel.told(OP.OUTCOME)[seats[0]!]![0]!;
  assert.deepEqual(rest, { status: winner ? 'settled' : 'refunded', winnerSeat: winner ? [A, B].indexOf(winner) : null, reason, wager: false, stake: 10, deltas: {} });
  assert.equal(calls('award_event').length, 0, 'no title');
  assert.equal(calls('fighter_duel_record').length, 0, 'the row is written with the rating');
  assert.equal(duel.m.ticks(60), false, 'the match ends as always');
  assert.equal(calls('game.fighter_ranked_record').length, 1);
  assert.equal(duel.told(OP.RATING).flat().length, 0);
}
{
  mod = server();
  written = { points: 4, cut: 'zero', ratings: [1700, 0], duels: [40, 8] };
  fight(0);
  const duel = start();
  duel.frames(6);
  assert.deepEqual(records(duel, OP.OUTCOME).flat(), [{ state: 'changed', change: 4, rating: 1700, duels: 40, limit: 'zero' }, { state: 'changed', change: -4, rating: 0, duels: 8, limit: 'zero' }]);
  written = WRITTEN;
}

// The database does not take it: the result is there at once and says that the rating follows, and it does.
{
  mod = server();
  db.fails = 3;
  fight(0);
  const duel = start();
  duel.frames(6);
  assert.deepEqual(records(duel, OP.OUTCOME).flat(), [{ state: 'later' }, { state: 'later' }]);
  assert.equal(calls('game.fighter_ranked_record').length, 1);
  assert.ok(duel.m.ticks(3 * SECOND - 1));
  assert.deepEqual([calls('game.fighter_ranked_record').length, duel.told(OP.RATING).flat().length], [3, 0], 'once a second');
  assert.ok(duel.m.ticks(1), 'the match waits for it');
  assert.deepEqual(records(duel, OP.RATING), [[{ state: 'changed', change: 16, rating: 1016, duels: 12 }], [{ state: 'changed', change: -16, rating: 984, duels: 3 }]]);
  const [first, ...repeats] = calls('game.fighter_ranked_record').map((call) => plain(call.args));
  for (const repeat of repeats) assert.deepEqual(repeat, first, 'the same match id and result each time');
  assert.equal(duel.m.ticks(2 * SECOND), true);
  assert.equal(duel.m.ticks(1), false);
  assert.equal(calls('game.fighter_ranked_record').length, 4);
}
// It never does: after half a minute the players are told that nothing changed.
{
  mod = server();
  db.fails = 1000;
  fight(1);
  const duel = start();
  duel.frames(6);
  assert.ok(duel.m.ticks(30 * SECOND - 1));
  assert.equal(duel.told(OP.RATING).flat().length, 0);
  assert.ok(duel.m.ticks(1));
  assert.deepEqual(records(duel, OP.RATING).flat(), [{ state: 'unchanged', reason: 'not_saved' }, { state: 'unchanged', reason: 'not_saved' }]);
  assert.equal(lines('error', 'rating given up').length, 1);
  assert.equal(duel.m.ticks(2 * SECOND + 1), false);
  assert.equal(calls('game.fighter_ranked_record').length, 31);
}
// The server stops while it is owed: a try at once, and then one each second while the match may still go on.
const stop = (grace: number, fails: number, seconds: number, owedFor = 3) => {
  mod = server();
  db.fails = fails;
  fight(0);
  const duel = start();
  duel.frames(6);
  duel.m.ticks(owedFor);
  duel.m.terminate(grace, seconds * SECOND);
  db.fails = 0;
  assert.equal(new Set(records(duel, OP.RATING).map((own) => own.length)).size, 1);
  return { told: records(duel, OP.RATING)[0]!.map((record) => record?.reason ?? record?.state), tries: calls('game.fighter_ranked_record').length, given: lines('error', 'rating given up').length };
};
for (const grace of [60, 10, 0]) assert.deepEqual(stop(grace, 1, 0), { told: ['changed'], tries: 2, given: 0 }, `${grace} s: one before OUTCOME, one at the stop`);
assert.deepEqual(stop(60, 6, 6), { told: ['changed'], tries: 7, given: 0 }, 'the database is back after a few seconds');
// Never: said before the server is gone. A try can take a second itself, so half of the time counts, less some to spare.
assert.deepEqual(stop(60, 1000, 26.5), { told: [], tries: 28, given: 0 });
assert.deepEqual(stop(60, 1000, 60), { told: ['not_saved'], tries: 29, given: 1 });
assert.deepEqual(stop(10, 1000, 10).told, ['not_saved']);
for (const grace of [4, 0]) assert.deepEqual(stop(grace, 1000, 0), { told: ['not_saved'], tries: 2, given: 1 }, `${grace} s: no time left`);
// The half minute does not start again.
assert.deepEqual(stop(60, 1000, 4.5, 25 * SECOND).told, []);
assert.deepEqual(stop(60, 1000, 5, 25 * SECOND), { told: ['not_saved'], tries: 32, given: 1 });

// One network for both: a duel with a row and without a rating.
{
  mod = server();
  fight(0);
  const duel = start('same_network');
  let before = -1;
  watch = () => { before = duel.told(OP.OUTCOME).flat().length; };
  duel.frames(6);
  watch = () => {};
  assert.equal(before, 2, 'nobody waits for this row');
  assert.deepEqual(records(duel, OP.OUTCOME).flat(), [{ state: 'unchanged', reason: 'same_network' }, { state: 'unchanged', reason: 'same_network' }]);
  assert.deepEqual(calls('game.fighter_duel_record').map((call) => plain(call.args)), [[duel.id, A, B, A, 'verified', 'ranked', 'rivet', 'vela', 1]]);
  assert.deepEqual([calls('fighter_ranked_record').length, calls('award_event').length], [0, 0]);
  assert.equal(duel.m.ticks(60), false);
}

// No result, no change: every way a duel ends without one.
const NONE: [reason: string, op: number, end: (duel: Duel) => void][] = [
  ['both_left', OP.OUTCOME, (duel) => { duel.m.leave([duel.a, duel.b]); duel.m.ticks(202); }],
  ['timeout', OP.OUTCOME, (duel) => { duel.m.match.tick += 18_010; duel.frames(3); }],
  ['desync', OP.CANCEL, (duel) => { report(duel, 0); }],
  ['input_mismatch', OP.CANCEL, (duel) => { duel.frames(60, { seat: 0, list: [[59, 1]] }); }],
  ['server_shutdown', OP.CANCEL, (duel) => { duel.m.terminate(10); }],
  ['server_error', OP.CANCEL, (duel) => { fight(null, true); duel.frames(3); }],
];
for (const [reason, op, end] of NONE) {
  for (const kind of ['rated', 'same_network']) {
    mod = server();
    fight(null);
    const duel = start(kind);
    end(duel);
    assert.equal(duel.state().outcome?.reason, reason);
    const own = { state: 'unchanged', reason: kind === 'rated' ? 'no_result' : 'same_network' };
    assert.deepEqual(records(duel, op).flat(), reason === 'both_left' ? [] : [own, own], `${reason} ${kind}`);
    if (!duel.m.match.ended) duel.m.ticks(60);
    assert.deepEqual([calls('fighter_ranked_record').length, calls('fighter_duel_record').length], [0, 0], reason);
    assert.equal(lines('info', 'ranked noted').length, 0, `${reason}: nobody was behind`);
  }
}
// A quick duel has no `record` at the same ends.
for (const [reason, op, end] of [...NONE, ['verified', OP.OUTCOME, (duel: Duel) => { fight(0); duel.frames(6); }] as const]) {
  mod = server();
  fight(null);
  const duel = start(null);
  end(duel);
  for (const message of duel.told(op).flat()) assert.ok(!('record' in message), reason);
  assert.equal(calls('fighter_ranked').length, 0);
}

// Both players are there and the fight stands still: the hub cannot see on which side, so no rating changes. Only a player
// who is away for 10 s loses.
{
  type Still = { duel: Duel; send: (seat: 0 | 1, count?: number) => object; wait: (ticks: number, seats?: (0 | 1)[]) => number };
  const still = (kind: string | null = 'rated', played = 30): Still => {
    mod = server();
    fight(null);
    const duel = start(kind);
    const sent = [0, 0];
    const send = (seat: 0 | 1, count = 3) => {
      sent[seat]! += count;
      return { sender: seat ? duel.b : duel.a, opCode: OP.INPUTS, data: { start: sent[seat]! - count, masks: new Array<number>(count).fill(0) } };
    };
    if (played) duel.m.loop([send(0, played), send(1, played)]);
    /** Runs until the duel is over, at most `ticks`, while these seats go on sending. Answers how long that was. */
    const wait = (ticks: number, seats: (0 | 1)[] = []) => {
      for (let t = 1; t <= ticks; t += 1) {
        duel.m.loop(seats.map((seat) => send(seat)));
        if (duel.state().phase === 'done') return t;
      }
      return 0;
    };
    return { duel, send, wait };
  };
  const ended = (duel: Duel, seat: number | null, frames: [number, number], label: string) => {
    assert.deepEqual([duel.state().outcome?.reason, duel.state().outcome?.seat], ['stalled', seat], label);
    const own = { state: 'unchanged', reason: 'no_result' };
    assert.deepEqual(records(duel, OP.CANCEL), [[own], [own]], label);
    assert.deepEqual([duel.told(OP.OUTCOME).flat().length, calls('fighter_ranked_record').length, calls('fighter_duel_record').length], [0, 0, 0], label);
    assert.deepEqual(lines('info', 'ranked stalled'), [`sproto duel ${duel.id} ranked stalled frames=${frames.join(',')}`], label);
    assert.equal(duel.m.ticks(60), false, `${label}: the match ends`);
  };
  for (const seat of [0, 1] as const) {
    const other = seat ? 0 : 1;
    // One stream goes on alone, and the other player waits.
    {
      const { duel, wait } = still();
      assert.equal(wait(300, [seat]), 201, 'after 10 s');
      ended(duel, other, seat ? [30, 633] : [633, 30], `seat ${seat} goes on alone`);
    }
    // One player drops out for 3 s and sends what is missing. The other one never left.
    {
      const { duel, wait } = still();
      const own = seat ? duel.b : duel.a;
      duel.m.leave([own]);
      assert.equal(wait(60), 0);
      duel.m.join([own], hub(own.userId));
      assert.equal(wait(1, [seat]), 0);
      assert.equal(wait(300), 140, '10 s after the last frame of the one who never left');
      ended(duel, other, seat ? [30, 33] : [33, 30], `seat ${seat} drops out and comes back`);
    }
    // Away for 10 s is a defeat, also when the stream of the one who is there stopped earlier or never came.
    for (const early of [0, 20, 199]) {
      const { duel, wait } = still();
      assert.equal(wait(early, [seat]), 0);
      duel.m.leave([seat ? duel.b : duel.a]);
      assert.equal(wait(300), 201, `away ${early} ticks later`);
      assert.deepEqual([duel.state().outcome?.reason, duel.state().outcome?.winnerSeat], ['forfeit', other]);
      assert.deepEqual(calls('game.fighter_ranked_record').map((call) => plain(call.args.slice(3, 5))), [[other ? B : A, 'forfeit']]);
    }
    // Every other duel stays as it was, a ranked one without a rating included.
    for (const kind of [null, 'same_network']) {
      const { duel, wait } = still(kind);
      assert.equal(wait(300, [seat]), 201);
      assert.deepEqual([duel.state().outcome?.reason, duel.state().outcome?.winnerSeat], ['forfeit', seat], String(kind));
      assert.equal(calls('fighter_duel_record').length, 1);
      const slow = still(kind, 0);
      assert.equal(slow.wait(3, [seat]), 0);
      assert.equal(slow.wait(150), 0);
      assert.equal(slow.wait(300, [other]), 51, '201 ticks after the last frame, whenever the other one began');
      assert.deepEqual([slow.duel.state().outcome?.reason, slow.duel.state().outcome?.winnerSeat], ['forfeit', other], String(kind));
    }
    // Who was behind is noted as for a report, when it was their stream that stopped.
    for (const [hp, expected] of [[[700, 300], other], [[300, 700], seat]] as [[number, number], number][]) {
      const { duel, wait } = still();
      const [first, second] = seat ? [hp[1], hp[0]] : hp;
      duel.health(first!, second!);
      assert.equal(wait(300, [seat]), 201);
      assert.equal(lines('info', 'ranked noted').length, expected === other ? 1 : 0);
    }
  }
  // Both stop at once.
  {
    const { duel, wait } = still();
    assert.equal(wait(300), 201);
    ended(duel, null, [30, 30], 'both');
  }
  // Pages that need long to load: the first frame may come up to 30 s after START, and the fight goes on from there.
  for (const seat of [0, 1] as const) {
    const { duel, wait } = still('rated', 0);
    assert.equal(wait(300), 0);
    assert.equal(wait(40, [seat]), 0, 'the other one is still loading');
    assert.equal(wait(300, [0, 1]), 0);
    assert.equal(duel.state().simFrame, 900);
    const late = still('rated', 0);
    assert.equal(late.wait(700, [seat]), 601, 'nothing at all in 30 s');
    assert.deepEqual([late.duel.state().outcome?.reason, late.duel.state().outcome?.seat], ['stalled', seat ? 0 : 1]);
    // Who has loaded waits after a few frames. That is no standstill, and the 10 s count from the other one's first frame.
    for (const goesOn of [true, false]) {
      const waits = still('rated', 0);
      assert.equal(waits.wait(3, [seat]), 0);
      assert.equal(waits.wait(500), 0, 'one waits, the other one is still loading');
      assert.equal(waits.wait(1, [seat ? 0 : 1]), 0, 'the first frame of the other one');
      assert.equal(waits.wait(100, [seat ? 0 : 1]), 0);
      if (goesOn) assert.equal(waits.wait(300, [0, 1]), 0);
      else assert.equal(waits.wait(300, [seat ? 0 : 1]), 101, '201 ticks after it');
      if (!goesOn) assert.deepEqual([waits.duel.state().outcome?.reason, waits.duel.state().outcome?.seat], ['stalled', seat]);
    }
  }
}

// Not started: who was there is in the log, and no rating is touched.
{
  mod = server();
  const duel = start('rated', [A, B], false);
  duel.m.loop([{ sender: duel.a, opCode: OP.HELLO, data: { fighter: 'rivet', stage: 'ranch', sim } }]);
  duel.m.ticks(601);
  assert.equal(duel.state().outcome?.reason, 'join_timeout');
  assert.deepEqual(lines('info', 'ranked not started'), [`sproto duel ${duel.id} ranked not started reason=join_timeout ${A}:ready ${B}:here`]);
  assert.deepEqual(records(duel, OP.CANCEL).flat(), [{ state: 'unchanged', reason: 'no_result' }, { state: 'unchanged', reason: 'no_result' }]);
  assert.equal(calls('fighter_ranked').length, 0);
}
// One player, three tickets, three opponents at once: only the newest duel is played. Who waits in another one is told at once.
for (const seat of [0, 1] as const) {
  mod = server();
  fight(null);
  const others = [B, C, D];
  const mine = queue(A);
  const duels = others.map((other) => {
    const pair: [string, Add][] = [[A, mine], [other, queue(other)]];
    return { other, id: meet(seat ? pair.reverse() as [string, Add][] : pair).matchId! };
  });
  assert.equal(new Set(duels.map((duel) => duel.id)).size, 3);
  const heard = (m: ReturnType<LoadedModule['driver']>, op: number) => m.dispatcher.broadcasts.filter((message) => message.opCode === op).map((message) => JSON.parse(String(message.data)) as Message);
  const hello = (userId: string) => ({ sender: user(userId), opCode: OP.HELLO, data: { fighter: 'rivet', stage: 'ranch', sim } });
  mod.logger.lines.length = 0;
  for (const { other, id } of duels.slice(0, 2)) {
    const m = mod.driver(id);
    assert.ok(m.ticks(5));
    assert.equal((m.state as State).phase, 'joining', 'nobody is there yet who could be told');
    if (other === C) {
      m.join([user(A)], hub(A));
      m.loop([hello(A)]);
      assert.ok(m.ticks(20));
      assert.equal((m.state as State).phase, 'joining', 'the opponent is to hear it');
    }
    m.join([user(other)], hub(other));
    m.loop([hello(other)]);
    assert.deepEqual(heard(m, OP.CANCEL), [{ status: 'cancelled', reason: 'other_duel', seat, record: { state: 'unchanged', reason: 'no_result' } }]);
    assert.equal(heard(m, OP.START).length, 0);
    assert.equal(m.ticks(60), false);
  }
  assert.equal(lines('info', 'ranked not started reason=other_duel').length, 2);
  const newest = mod.driver(duels[2]!.id);
  newest.join([user(A), user(D)], hub(A));
  newest.loop([hello(A), hello(D)]);
  assert.equal(heard(newest, OP.START).length, 2, 'the newest one is played');
  // A duel that has started stays, whatever comes after it.
  assert.ok(meet([[A, mine], [B, queue(B)]]).matchId);
  assert.ok(newest.ticks(20));
  assert.equal((newest.state as State).phase, 'playing');
  assert.equal(calls('fighter_ranked_record').length, 0);
}
// The rating cannot be read before the fight: no duel, rather than one whose stakes nobody was told.
{
  mod = server();
  mod.nk.onSql('game.fighter_ranked_points', () => { throw new Error('database is down'); });
  const duel = start();
  assert.equal(duel.state().outcome?.reason, 'server_error');
  assert.equal(duel.told(OP.START).flat().length, 0);
}

// ---- a cancel that names a player who was behind is logged, and only logged
const noted = () => lines('info', 'ranked noted').map((line) => line.replace(/^.*noted /, ''));
{
  mod = server();
  fight(null);
  const broken = (players: [string, string], seat: 0 | 1, hp: [number, number], how: 'desync' | 'input_mismatch' = 'desync') => {
    const duel = start('rated', players);
    duel.health(...hp);
    if (how === 'desync') report(duel, seat); else duel.frames(60, { seat, list: [[59, 1]] });
    assert.equal(duel.state().outcome?.reason, how);
    assert.equal(calls('fighter_ranked_record').length, 0, 'no rating changes');
    return noted();
  };
  assert.deepEqual(broken([A, B], 0, [700, 300]), [], 'the one who reports was ahead, and the other one is not noted');
  assert.deepEqual(broken([A, B], 0, [500, 500]), [], 'even');
  assert.deepEqual(broken([A, B], 0, [300, 700]), [`${A} reason=desync opponents_today=1 points=0 (only logged)`]);
  assert.deepEqual(broken([A, B], 0, [300, 700]), [`${A} reason=desync opponents_today=1 points=0 (only logged)`], 'the same opponent again');
  assert.deepEqual(broken([C, A], 1, [700, 300], 'input_mismatch'), [`${A} reason=input_mismatch opponents_today=2 points=-12 (only logged)`], 'a second opponent on one day');
  assert.deepEqual(broken([A, C], 1, [700, 300]), [`${C} reason=desync opponents_today=1 points=0 (only logged)`], 'each player for themselves');
  mod.clock!.now += 24 * 3600 * 1000;
  assert.deepEqual(broken([A, D], 0, [300, 700]), [`${A} reason=desync opponents_today=1 points=0 (only logged)`], 'the next day starts anew');
  mod = server();
  fight(null);
  assert.deepEqual(broken([A, C], 0, [300, 700]), [`${A} reason=desync opponents_today=1 points=0 (only logged)`], 'so does a restart');

  // In the seconds after the KO the loser counts as behind, whatever the health.
  for (const [seat, expected] of [[1, 1], [0, 0]] as const) {
    mod = server();
    fight(0);
    const duel = start();
    duel.health(300, 700);
    duel.frames(6, { seat, list: [] });
    assert.equal(duel.state().phase, 'playing', 'the KO waits for the check of this seat');
    report(duel, seat);
    assert.equal(noted().length, expected);
  }
  // A duel without a rating notes nobody.
  mod = server();
  fight(null);
  const unrated = start('same_network');
  unrated.health(300, 700);
  report(unrated, 0);
  assert.deepEqual(noted(), []);
}

console.log('fighter ranked tests ok');
