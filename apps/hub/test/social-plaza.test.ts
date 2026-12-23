// What friends and parties change in the plaza's own parts: the chat hides blocked players, history
// included, and names a line's sender for the player card; connectPlaza asks for the leader's instance
// first; and every window that can lie over the trip card holds its countdown.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMockRealtimeServer, type ChatChannel, type ChatMessage } from '@metaverse/hub-sdk';
import { createChat, type ChatConnection } from '../src/chat';
import { connectPlaza } from '../src/net/plaza';
import { covered } from '../src/social/cover';
import { FakeElement, installFakeDom } from './support/fake-dom';

const values = new Map<string, string>();
const storage = {
  getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => void values.set(key, value),
  removeItem: (key: string) => void values.delete(key),
};
for (const name of ['localStorage', 'sessionStorage']) Object.defineProperty(globalThis, name, { configurable: true, value: storage });
// What the chat, or this test, asks of an element that the shared fake page does not have.
const attributesOf = (node: FakeElement): string[] => [...(node as unknown as { attributes: Map<string, string> }).attributes].map(([name, value]) => `${name}=${value}`).sort();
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

  // With the keyboard: the names are buttons while the box is open.
  const nameIn = (text: string) => items().find((item) => item.textContent.includes(text))!.children[0]!;
  const field = doc.hud.findAll('chat-field')[0]!;
  const BUTTON = ['aria-label=About Cat', 'role=button', 'tabindex=0'];
  const keyOn = (key: string, target: FakeElement): { kept: boolean; reached: boolean } => {
    const seen = { kept: true, reached: true };
    log.dispatch('keydown', { key, target, preventDefault() { seen.kept = false; }, stopPropagation() { seen.reached = false; } } as never);
    return seen;
  };
  /** Shift+Tab from the field: the browser moves the focus, and says where it went. */
  const walkTo = (name: FakeElement): void => {
    field.dispatch('blur', { relatedTarget: name } as never);
    name.focus();
  };
  chat.show();
  assert.deepEqual(attributesOf(nameIn('hello there')), [], 'without friends a name is text');
  chat.hide();
  const named: unknown[] = [];
  chat.onSpeaker((...who) => named.push(who));
  assert.deepEqual(attributesOf(nameIn('hello there')), [], 'Tab does not stop at every line of the closed log');
  chat.show();
  assert.equal(doc.activeElement, field, 'typing goes first');
  assert.deepEqual(attributesOf(nameIn('hello there')), BUTTON);
  deliver(line('cat', 'Cat', 'one more'));
  assert.deepEqual(attributesOf(nameIn('one more')), BUTTON, 'a line that comes in meanwhile too');
  for (const own of ['my own line', 'A system line']) assert.deepEqual(attributesOf(nameIn(own)), []);
  walkTo(nameIn('hello there'));
  assert.equal(chat.open, true, 'the box stays open while the keyboard is on a name');
  assert.deepEqual(keyOn('w', nameIn('hello there')), { kept: true, reached: false }, 'the plaza hears none of it');
  log.dispatch('focusout', { relatedTarget: field } as never);
  assert.equal(chat.open, true);
  assert.equal(named.length, 0);
  for (const key of ['Enter', ' ']) {
    chat.show();
    walkTo(nameIn('hello there'));
    assert.deepEqual(keyOn(key, nameIn('hello there')), { kept: false, reached: false });
    assert.deepEqual([named.length, chat.open, doc.activeElement], [1, false, null], 'the player card takes over, and no key stays with the log');
    assert.deepEqual(named.pop(), ['cat', 'Cat', { messageId: 'cat-hello there', channelId: 'room-1' }]);
    assert.deepEqual(attributesOf(nameIn('hello there')), []);
  }
  // Esc, and going on to something else, close the box and name nobody.
  chat.show();
  walkTo(nameIn('hello there'));
  keyOn('Escape', nameIn('hello there'));
  assert.deepEqual([chat.open, doc.activeElement], [false, null]);
  chat.show();
  walkTo(nameIn('hello there'));
  log.dispatch('focusout', { relatedTarget: null } as never);
  assert.equal(chat.open, false);
  // The line under the keyboard goes, by a block or because the log is full: the field has it then.
  chat.show();
  walkTo(nameIn('hello there'));
  chat.setBlocked(new Set(['cat']));
  assert.equal(doc.activeElement, field);
  chat.setBlocked(new Set());
  walkTo(items().find((item) => attributesOf(item.children[0]!).length > 0)!.children[0]!);
  for (let i = 0; i < 40; i += 1) chat.system(`${i}`);
  assert.deepEqual([chat.open, doc.activeElement], [true, field]);
  assert.equal(named.length, 0);
}

// ---------- What lies over the trip card

{
  const free = { gate: { isOpen: () => false }, guide: { confirmOpen: false }, content: { overlayOpen: () => false }, feedback: { isOpen: () => false }, traveling: false };
  assert.equal(covered(free), false);
  assert.equal(covered({ ...free, content: {} }), false, 'a realm without windows of its own');
  for (const over of [{ gate: { isOpen: () => true } }, { guide: { confirmOpen: true } }, { content: { overlayOpen: () => true } }, { feedback: { isOpen: () => true } }, { traveling: true }]) {
    assert.equal(covered({ ...free, ...over }), true, `${Object.keys(over)[0]} covers the card`);
  }
  // Node cannot run the shell: read that it asks about all of them.
  const shell = readFileSync(new URL('../src/core/shell.ts', import.meta.url), 'utf8');
  assert.match(shell, /createSocialScreens\(\{[\s\S]*?busy: \(\) => covered\(\{ gate, guide, content, feedback, traveling \}\),/);
  assert.match(shell, /createSocialScreens\(\{[\s\S]*?saidMature\(\) \{ matureOk = true; \},/);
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
