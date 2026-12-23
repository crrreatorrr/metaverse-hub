// What friends and parties change in the plaza's own parts: the chat hides blocked players, history
// included, and names a line's sender for the player card; connectPlaza asks for the leader's instance first.
import assert from 'node:assert/strict';
import { createMockRealtimeServer, type ChatChannel, type ChatMessage } from '@metaverse/hub-sdk';
import { createChat, type ChatConnection } from '../src/chat';
import { connectPlaza } from '../src/net/plaza';
import { FakeElement, installFakeDom } from './support/fake-dom';

const values = new Map<string, string>();
const storage = {
  getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => void values.set(key, value),
  removeItem: (key: string) => void values.delete(key),
};
for (const name of ['localStorage', 'sessionStorage']) Object.defineProperty(globalThis, name, { configurable: true, value: storage });
// The one thing the chat asks of an element that the shared fake page does not have.
Object.assign(FakeElement.prototype, {
  contains(this: FakeElement, node: FakeElement | null): boolean {
    for (let at = node; at; at = at.parent) if (at === this) return true;
    return false;
  },
});

// ---------- Chat

{
  const doc = installFakeDom();
  const heard: string[] = [];
  const chat = createChat({ name: () => 'me', onOpen() {}, onClose() {}, onOthers: (_sender: unknown, parsed: { text: string }) => heard.push(parsed.text) } as unknown as Parameters<typeof createChat>[0]);
  const line = (senderId: string, name: string, text: string) => ({ senderId, messageId: `${senderId}-${text}`, username: name, content: { text } }) as unknown as ChatMessage;
  let deliver: (message: ChatMessage) => void = () => {};
  const channel = {
    id: 'room-1',
    onMessage(cb: (message: ChatMessage) => void) { deliver = cb; return () => {}; },
    history: async () => ({ messages: [line('bob', 'Bob', 'old words'), line('cat', 'Cat', 'old greeting')] }),
    send: async () => {},
  } as unknown as ChatChannel;
  const connection: ChatConnection = { selfId: 'me-id', resolveName: () => null, report: async () => {} };
  const items = () => doc.hud.findAll('chat-line');
  const seen = () => items().filter((item) => !item.hidden).map((item) => item.textContent).join('\n');

  // Blocked before the chat joins: neither the history nor new lines come in.
  chat.setBlocked(new Set(['bob']));
  await chat.attach(channel, connection);
  assert.ok(!seen().includes('old words') && seen().includes('old greeting'), 'the history leaves blocked players out');
  deliver(line('bob', 'Bob', 'new words'));
  assert.ok(!items().some((item) => item.textContent.includes('new words')), 'a new line of theirs is dropped');
  assert.deepEqual([chat.isIgnored('bob'), chat.isIgnored('cat')], [true, false], 'the shell asks this before it floats an emote');

  // Blocked while their lines are on the screen: the lines go, and come back with an unblock.
  deliver(line('cat', 'Cat', 'hello there'));
  deliver(line('me-id', 'me', 'my own line'));
  chat.setBlocked(new Set(['cat']));
  assert.ok(!seen().includes('hello there') && !seen().includes('old greeting'));
  assert.ok(seen().includes('my own line'));
  chat.setBlocked(new Set());
  assert.ok(seen().includes('hello there'));
  deliver(line('bob', 'Bob', 'back again'));
  assert.ok(seen().includes('back again'));

  // A press on a line names its sender. Own and system lines name nobody.
  const log = items()[0]!.parent!;
  const pressed: unknown[] = [];
  const press = (text: string): void => {
    let kept = true;
    log.dispatch('mousedown', { preventDefault() { kept = false; } });
    assert.equal(kept, false, 'the field keeps the focus, or the box closes before the press is over');
    log.dispatch('click', { target: items().find((item) => item.textContent.includes(text))!.children[0] } as never);
  };
  log.dispatch('click', { target: items().find((item) => item.textContent.includes('hello there')) } as never);
  chat.onSpeaker((...who) => pressed.push(who));
  chat.show();
  chat.system('A system line');
  press('A system line');
  press('my own line');
  assert.deepEqual([pressed, chat.open], [[], true]);
  press('hello there');
  assert.deepEqual(pressed, [['cat', 'Cat', { messageId: 'cat-hello there', channelId: 'room-1' }]]);
  assert.equal(chat.open, false, 'the player card takes over');
  chat.onSpeaker(null);
  log.dispatch('mousedown', { preventDefault() { assert.fail('without friends the log is as it was'); } });
}

// ---------- The leader's instance

{
  async function asked(prefer?: () => string | undefined, gone = false): Promise<unknown[]> {
    values.clear();
    values.set('hub:plaza:match', 'my-last');
    const server = createMockRealtimeServer();
    const asks: unknown[] = [];
    server.registerRpc('hub.join', (_ctx, body) => {
      asks.push(body);
      return { matchId: gone && asks.length === 1 ? 'not-there' : server.createMatch(), shard: 1, room: 'hub.1' };
    });
    const plaza = await connectPlaza({ realm: 'plaza', getToken: () => '', realtime: server.connect({ userId: 'me' }), ...(prefer && { prefer }) });
    plaza.close();
    return asks;
  }
  assert.deepEqual(await asked(), [{ prefer: 'my-last' }]);
  assert.deepEqual(await asked(() => undefined), [{ prefer: 'my-last' }], 'no leader in the plaza: as before');
  assert.deepEqual(await asked(() => 'leader-shard'), [{ prefer: 'leader-shard' }], 'the leader comes before the last instance');
  assert.deepEqual(await asked(() => 'leader-shard', true), [{ prefer: 'leader-shard' }, {}], 'their instance is gone: any other');
}

console.log('social plaza OK');
