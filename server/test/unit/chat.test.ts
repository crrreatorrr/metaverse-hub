// Plaza chat guard: shared rules with the SDK, room scope, rate limit, mute,
// filter, read-only messages and chat.report.
import assert from 'node:assert/strict';
import { CHAT_RULE_FIXTURES } from '../../../packages/hub-sdk/src/realtime/chatRules';
import { loadModule } from './harness';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const HUB = { userId: A, vars: { scope: 'hub' } };
const mod = loadModule();
const HubChat = mod.global.HubChat as {
  validate(raw: string): { ok: boolean; code?: string; content?: { text: string; color?: string; effect?: string } };
  filter(text: string): { text: string; masked: boolean; hard: boolean };
};

// The ES5 guard and the SDK rules agree on the fixture table.
for (const row of CHAT_RULE_FIXTURES) {
  const r = HubChat.validate(row.raw);
  const got = r.ok ? `ok:${[r.content!.text, r.content!.color, r.content!.effect].filter(Boolean).join('|')}` : r.code;
  assert.equal(got, row.expect, row.raw.slice(0, 40));
}

// Filter: masks profanity (case, leetspeak, suffixes), flags the hard list, leaves clean words.
{
  assert.deepEqual(JSON.parse(JSON.stringify(HubChat.filter('what the FUCK'))), { text: 'what the F***', masked: true, hard: false });
  assert.equal(HubChat.filter('sh1t happens').text, 's*** happens');
  assert.equal(HubChat.filter('fucking hell').masked, true);
  assert.equal(HubChat.filter('scunthorpe dickens class').masked, false);
  assert.equal(HubChat.filter('you f4gg0t').hard, true);
  assert.equal(HubChat.filter('k i k e').hard, true);
  assert.equal(HubChat.filter('hello there friend').hard, false);
}

// Everyday words that are a listed root plus a suffix pass, in chat and as a display name (HUB-11);
// every listed word and its other forms stay caught.
{
  const words = mod.global.HubChatWords as { MASK: string[]; HARD_ROT13: string[]; EVERYDAY: string[] };
  const displayName = (mod.global.HubMatch as { displayName(raw: string): string }).displayName;
  const line = 'those tacos were so spicy, the spices and the spiced rum too';
  assert.deepEqual(JSON.parse(JSON.stringify(HubChat.filter(line))), { text: line, masked: false, hard: false });
  for (const word of [...words.EVERYDAY, 'constructor', 'Spicy', 'spicyyyy', 'sp1cy', 's p i c y']) {
    const got = HubChat.filter(word);
    assert.deepEqual([got.text, got.masked, got.hard], [word, false, false], word);
  }
  for (const word of words.EVERYDAY) assert.equal(displayName(word), word);
  assert.equal(displayName('Spicy Taco'), 'Spicy Taco');
  const everyday = new Set(words.EVERYDAY);
  const rot13 = (w: string) => w.replace(/[a-z]/g, (c) => String.fromCharCode(((c.charCodeAt(0) - 84) % 26) + 97));
  const caught = (list: string[], kind: 'hard' | 'masked') => list.forEach((root, at) => {
    assert.equal(everyday.has(root), false, `${kind} entry ${at} is not an everyday word`);
    for (const suffix of ['', 's', 'es', 'er', 'ers', 'ing', 'ed', 'y', 'z']) {
      // A tripled letter (a root in "ss" plus "s") folds to a single one, which was never listed.
      if (!everyday.has(root + suffix) && !/(.)\1\1/.test(root + suffix)) assert.equal(HubChat.filter(root + suffix)[kind], true, `${kind} entry ${at} + "${suffix}"`);
    }
    // Upper case, a stretched letter, leetspeak and a listed word next to an allowed one.
    assert.equal(HubChat.filter(root.toUpperCase())[kind], true, `${kind} entry ${at} upper case`);
    assert.equal(HubChat.filter(root.replace(/([aeiou])/, '$1$1$1$1'))[kind], !/([aeiou])\1/.test(root), `${kind} entry ${at} stretched`);
    assert.equal(HubChat.filter(root.replace(/i/g, '1').replace(/a/g, '4').replace(/o/g, '0'))[kind], true, `${kind} entry ${at} leetspeak`);
    assert.equal(HubChat.filter(`spicy ${root}`)[kind], true, `${kind} entry ${at} beside an allowed word`);
  });
  caught(words.HARD_ROT13.map(rot13), 'hard');
  caught(words.MASK, 'masked');
}

const join = (ctx: object, target: string, type = 1) => mod.rtBefore('ChannelJoin', ctx, { channelJoin: { target, type, persistence: true, hidden: false } });
const send = (ctx: object, text: unknown) => mod.rtBefore('ChannelMessageSend', ctx, { channelMessageSend: { channelId: '2...hub.1', content: typeof text === 'string' ? text : JSON.stringify(text) } }) as { channelMessageSend: { content: string } };

// Room scope.
{
  assert.ok(join(HUB, 'hub.1'));
  assert.ok(join({ userId: A, vars: null }, 'hub.42'));
  assert.throws(() => join(HUB, 'pb.trade'), /room_not_allowed/);
  assert.throws(() => join({ userId: A, vars: { scope: 'game', game: 'nobu', sid: B } }, 'hub.1'), /room_not_allowed/);
  // Direct chat is closed for everyone, friends included.
  mod.nk.friends.set(A, { friends: [{ user: { userId: B, username: 'b' }, state: 0 }] });
  for (const ctx of [HUB, { userId: A, vars: null }, { userId: A, vars: { scope: 'game', game: 'nobu', sid: B } }]) {
    assert.throws(() => join(ctx, B, 2), /not_allowed/);
    assert.throws(() => join(ctx, 'not an id', 2), /not_allowed/);
  }
  mod.nk.friends.clear();
  assert.ok(join(HUB, 'group-id', 3));
}

// Send: normalise + mask, rewrite the envelope, bucket, duplicate, guest refill.
{
  mod.nk.accounts.set(A, { user: { userId: A, username: 'alice' }, email: 'a@example.com' });
  const out = send(HUB, { text: '  hello   shit world ', color: 'red', effect: 'spin', x: 1 });
  assert.deepEqual(JSON.parse(out.channelMessageSend.content), { text: 'hello s*** world', color: 'red' });
  assert.throws(() => send(HUB, { text: 'hello shit world' }), /chat_duplicate/);
  for (let i = 0; i < 4; i += 1) send(HUB, { text: `line ${i}` });
  assert.throws(() => send(HUB, { text: 'one too many' }), /chat_rate_limited/);
  for (const value of mod.nk.localcache.values()) assert.notEqual(typeof value, 'object');
  assert.throws(() => send(HUB, { text: '' }), /chat_empty/);
  assert.throws(() => send(HUB, 'not json'), /chat_bad_json/);
  assert.throws(() => send(HUB, { text: 'x'.repeat(130) }), /chat_too_long/);
  // A bucket emptied 2 s ago has refilled one token for an account (1.5 s), none for a guest (3 s).
  const twoSecondsAgo = Date.now() - 2000;
  mod.nk.localcache.set(`chat:${A}`, `0:${twoSecondsAgo}`);
  assert.ok(send(HUB, { text: 'account refilled' }));
  mod.nk.localcache.set(`chat:${B}`, `0:${twoSecondsAgo}`);
  assert.throws(() => send({ userId: B, vars: { scope: 'hub' } }, { text: 'guest waits' }), /chat_rate_limited/);
  assert.equal(mod.nk.localcache.get(`guest:${B}`), '1');
  // localcache is per node, so "guest" is kept briefly: a sign-up on another node must not wait 10 minutes.
  const puts: [string, number | undefined][] = [];
  const nk = mod.nk as unknown as { localcachePut(key: string, value: string, ttl?: number): void };
  const realPut = nk.localcachePut;
  nk.localcachePut = (key, value, ttl) => { puts.push([`${key}=${value}`, ttl]); realPut.call(nk, key, value, ttl); };
  mod.nk.localcache.delete(`guest:${A}`);
  mod.nk.localcache.delete(`guest:${B}`);
  const isGuest = (mod.global.HubChat as unknown as { isGuest(nk: unknown, logger: unknown, id: string): boolean }).isGuest;
  assert.deepEqual([isGuest(mod.nk, mod.logger, A), isGuest(mod.nk, mod.logger, B)], [false, true]);
  nk.localcachePut = realPut;
  assert.deepEqual(puts, [[`guest:${A}=0`, 600], [`guest:${B}=1`, 30]]);
}

// Mute (cached 30 s) and the hard list (rejected + auto report).
{
  const C = '33333333-3333-4333-8333-333333333333';
  mod.nk.onSql('game.chat_mute', () => [{ until: String(Date.now() + 60_000) }]);
  assert.throws(() => send({ userId: C, vars: { scope: 'hub' } }, { text: 'hi' }), /chat_muted/);
  const D = '44444444-4444-4444-8444-444444444444';
  mod.nk.onSql('game.chat_mute', () => [{ until: '0' }]);
  mod.nk.sqlCalls.length = 0;
  assert.throws(() => send({ userId: D, vars: { scope: 'hub' } }, { text: 'you n1gg3r' }), /chat_rejected/);
  const report = mod.nk.sqlCalls.find((c) => c.sql.includes('INSERT INTO game.chat_report'));
  assert.ok(report, 'auto report filed');
  assert.deepEqual([...report!.args].slice(0, 2), [null, D]);
}

// Edits and removals are rejected.
assert.throws(() => mod.rtBefore('ChannelMessageUpdate', HUB, { channelMessageUpdate: { channelId: 'x', messageId: 'm', content: '{}' } }), /chat_readonly/);
assert.throws(() => mod.rtBefore('ChannelMessageRemove', HUB, { channelMessageRemove: { channelId: 'x', messageId: 'm' } }), /chat_readonly/);

// chat.report: hub scope, valid target, 10 per hour.
{
  mod.nk.sqlCalls.length = 0;
  const ok = mod.call<{ ok?: boolean; error?: string }>('chat.report', HUB, { channelId: '2...hub.1', messageId: 'm1', userId: B, text: 'rude', reason: 'abuse' });
  assert.equal(ok.ok, true);
  assert.ok(mod.nk.sqlCalls.some((c) => c.sql.includes('INSERT INTO game.chat_report') && c.args[1] === B));
  assert.equal(mod.call<{ error: string }>('chat.report', HUB, { userId: A }).error, 'bad_target');
  assert.equal(mod.call<{ error: string }>('chat.report', { userId: A, vars: { scope: 'game', game: 'nobu', sid: B } }, { userId: B }).error, 'wrong_scope');
  for (let i = 0; i < 9; i += 1) mod.call('chat.report', HUB, { userId: B });
  assert.equal(mod.call<{ error: string }>('chat.report', HUB, { userId: B }).error, 'rate_limited');
}

console.log('chat guard tests ok');

// Only rooms belonging to declared realms are allowed.
assert.ok(join(HUB, 'hub.sandbox.1'), 'chat_accepts_realm_rooms');
assert.throws(() => join(HUB, 'hub.other.1'), /room_not_allowed/);
assert.throws(() => join(HUB, 'hub.sandbox.x'), /room_not_allowed/);
