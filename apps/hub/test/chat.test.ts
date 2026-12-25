// Plaza chat: the box allows the server's 120 characters, and /ignore and /report pick the player
// shown under a name even when that name is another player's account name. Through the real
// createChat on a fake DOM: an unknown slash command says so (HUB-013), and the ignore list belongs
// to the account that set it, not to the browser (HUB-027).
import assert from 'node:assert/strict';
import { CHAT_TEXT_MAX, HubSdkError, type ChatChannel, type ChatMessage } from '@metaverse/hub-sdk';
import { CHAT_MAX_LENGTH, createChat, createSpeakerBook, parseChat, type ChatConnection } from '../src/chat';
import { installFakeDom } from './support/fake-dom';

assert.equal(CHAT_TEXT_MAX, 120);
assert.equal(CHAT_MAX_LENGTH, CHAT_TEXT_MAX, 'the client cut lines at 80 while the server allows 120');
const long = 'a'.repeat(130);
assert.equal(parseChat(long).text.length, 120);
assert.equal(parseChat(`red:wave:${'b'.repeat(110)}`).text.length, 110);

{
  // A's display name is "bob"; B's account name is "bob" (display "Robert").
  const book = createSpeakerBook();
  book.note({ senderId: 'A', messageId: 'a1', username: 'alice_acct' }, 'bob', 'hi from A');
  book.note({ senderId: 'B', messageId: 'b1', username: 'bob' }, 'Robert', 'hi from B');
  assert.equal(book.find('bob')?.userId, 'A', 'the name the log shows wins over an account name');
  assert.equal(book.find('BOB')?.messageId, 'a1');
  assert.equal(book.find('robert')?.userId, 'B');
  assert.equal(book.find('alice_acct')?.userId, 'A', 'an account name still finds its speaker');
  // The other speaking order gives the same answer (it used to be whoever spoke last).
  const other = createSpeakerBook();
  other.note({ senderId: 'B', messageId: 'b1', username: 'bob' }, 'Robert', 'hi from B');
  other.note({ senderId: 'A', messageId: 'a1', username: 'alice_acct' }, 'bob', 'hi from A');
  assert.equal(other.find('bob')?.userId, 'A');
  const reversed = createSpeakerBook();
  reversed.note({ senderId: 'A', messageId: 'a1', username: 'alice_acct' }, 'bob', 'x');
  reversed.note({ senderId: 'B', messageId: 'b1', username: 'bob' }, 'Robert', 'y');
  assert.equal(reversed.find('bob')?.userId, 'A');
}
{
  // A roster player who has not spoken is found by display name before any account name.
  const book = createSpeakerBook();
  book.note({ senderId: 'B', messageId: 'b1', username: 'carol' }, 'Robert', 'y');
  const roster = (name: string) => (name.toLowerCase() === 'carol' ? 'C' : null);
  assert.equal(book.find('carol', roster)?.userId, 'C', 'the roster display name "carol" beats B\'s account name');
  assert.equal(book.find('nobody', roster), null);
}

const storage = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
  },
});

/** A chat on its own fake page, with a channel that records what it sends. */
function chatPage() {
  const doc = installFakeDom();
  const chat = createChat({ name: () => 'me', onOpen() {}, onClose() {} });
  const field = doc.hud.findAll('chat-field')[0]!;
  const sent: unknown[] = [];
  let refusal: Error | null = null;
  let deliver: (m: ChatMessage) => void = () => {};
  const channel = {
    id: 'ch',
    onMessage(cb: (m: ChatMessage) => void) {
      deliver = cb;
      return () => {};
    },
    history: async () => ({ messages: [] }),
    send: async (content: unknown) => {
      sent.push(content);
      if (refusal) throw refusal;
    },
  } as unknown as ChatChannel;
  return {
    chat,
    sent,
    channel,
    deliver: (m: ChatMessage) => deliver(m),
    refuse(error: Error) {
      refusal = error;
    },
    say(text: string, event: { isComposing?: boolean; keyCode?: number } = {}) {
      chat.show();
      field.value = text;
      field.dispatch('keydown', { key: 'Enter', ...event });
    },
    lines: () => doc.hud.findAll('chat-line').map((li) => li.textContent),
    last: () => doc.hud.findAll('chat-line').at(-1)?.textContent ?? '',
  };
}

function connection(selfId: string, roster: Record<string, string> = {}): ChatConnection {
  return {
    selfId,
    resolveName: (name) => roster[name.toLowerCase()] ?? null,
    report: async () => {},
  };
}

{
  // HUB-013: "/w someone hi" used to vanish without a word.
  const page = chatPage();
  await page.chat.attach(page.channel, connection('me-id'));
  const before = page.lines().length;
  page.say('/w someone hi');
  assert.equal(page.lines().length, before + 1, 'an unknown command adds one line');
  assert.equal(page.last(), 'Unknown command. Try /ignore, /unignore, /report.');
  page.say('/IGNORE');
  assert.equal(page.last(), 'Add a name: /ignore name.', 'a known command without a name says what is missing');
  page.say('/report   ');
  assert.equal(page.last(), 'Add a name: /report name.');
  assert.deepEqual(page.sent, [], 'no command line goes to the channel');
  page.say('/ignore nobody');
  assert.equal(page.last(), 'No player called nobody here.', 'known commands behave as before');
  page.say('hello');
  assert.deepEqual(page.sent, [{ text: 'hello' }], 'plain lines still send');
}
{
  // A line without an answer is on its way already, and may arrive when the network is back.
  const page = chatPage();
  await page.chat.attach(page.channel, connection('me-id'));
  page.refuse(new HubSdkError('rt_timeout', 'Realtime request timed out'));
  page.say('said while away');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(page.last(), 'No answer yet. Your line may still arrive.');
  assert.doesNotMatch(page.last(), /again/i, 'nobody is asked to send it twice');
}
{
  // HUB-027: one ignore list per browser was shared by every account that signed in there.
  storage.clear();
  const ids = (key: string) => JSON.parse(storage.get(key) ?? 'null') as string[] | null;
  const line = (senderId: string, text: string) =>
    ({ senderId, messageId: `${senderId}-${text}`, username: senderId.toLowerCase(), content: { text } }) as unknown as ChatMessage;
  // The list from before this change goes to the first account that signs in, then is gone.
  storage.set('hub:chat:ignore', JSON.stringify(['X']));
  const first = chatPage();
  await first.chat.attach(first.channel, connection('U1', { bob: 'B' }));
  assert.equal(first.chat.isIgnored('X'), true, 'the first account keeps the old list');
  assert.deepEqual(ids('hub:chat:ignore:U1'), ['X']);
  assert.equal(storage.has('hub:chat:ignore'), false, 'the old shared key is removed');
  first.say('/ignore bob');
  assert.equal(first.chat.isIgnored('B'), true);
  assert.deepEqual(ids('hub:chat:ignore:U1'), ['X', 'B']);
  first.deliver(line('B', 'hidden'));
  assert.equal(first.lines().some((l) => l.includes('hidden')), false, 'an ignored player\'s line is dropped');

  // Another account in the same browser starts with its own (empty) list.
  const second = chatPage();
  await second.chat.attach(second.channel, connection('U2', { bob: 'B', carol: 'C' }));
  assert.equal(second.chat.isIgnored('B'), false, 'U1\'s ignore does not follow U2');
  assert.equal(second.chat.isIgnored('X'), false, 'the old list went to U1 only');
  second.deliver(line('B', 'visible'));
  assert.equal(second.lines().some((l) => l.includes('visible')), true);
  second.say('/ignore carol');
  assert.deepEqual(ids('hub:chat:ignore:U2'), ['C']);
  assert.deepEqual(ids('hub:chat:ignore:U1'), ['X', 'B'], 'U2\'s ignore leaves U1\'s list alone');
  second.say('/unignore carol');
  assert.deepEqual(ids('hub:chat:ignore:U2'), []);

  // The same chat re-attached as another user (a guest restore) switches lists.
  first.chat.detach();
  await first.chat.attach(first.channel, connection('U2'));
  assert.equal(first.chat.isIgnored('B'), false);
  first.chat.detach();
  await first.chat.attach(first.channel, connection('U1'));
  assert.equal(first.chat.isIgnored('B'), true);

  // An old tab that wrote the shared key again: merged into the next account's list, then removed.
  storage.set('hub:chat:ignore', JSON.stringify(['Y']));
  const third = chatPage();
  await third.chat.attach(third.channel, connection('U1'));
  assert.deepEqual(ids('hub:chat:ignore:U1'), ['X', 'B', 'Y']);
  assert.equal(storage.has('hub:chat:ignore'), false);
}
{
  // HUB-23: Enter that accepts an input-method suggestion must not send the half-written line.
  const page = chatPage();
  await page.chat.attach(page.channel, connection('ime'));
  page.say('にほ', { isComposing: true });
  page.say('にほ', { keyCode: 229 });
  assert.deepEqual(page.sent, []);
  assert.equal(page.chat.open, true, 'the box stays open');
  page.say('日本');
  assert.deepEqual(page.sent, [{ text: '日本' }]);
}
{
  // HUB-64: after a reload, /unignore works for a player who is not here; and attaching to the same
  // room again (a guest restore, a world change and back) does not print the history twice.
  storage.clear();
  const line = (senderId: string, username: string, text: string) =>
    ({ senderId, messageId: `${senderId}-${text}`, username, content: { text } }) as unknown as ChatMessage;
  const before = chatPage();
  await before.chat.attach(before.channel, connection('U1', { bob: 'B' }));
  before.say('/ignore Bob');
  const after = chatPage();
  await after.chat.attach(after.channel, connection('U1'));
  assert.equal(after.chat.isIgnored('B'), true);
  after.say('/unignore bob');
  assert.equal(after.last(), 'No longer ignoring bob.');
  assert.equal(after.chat.isIgnored('B'), false);
  // An ignore from before names were kept: the player's hidden lines say who they are.
  storage.set('hub:chat:ignore:U3', JSON.stringify(['C']));
  const old = chatPage();
  const history = [line('D', 'dan', 'second'), line('C', 'carol', 'hidden'), line('D', 'dan', 'first')];
  const room = { ...old.channel, history: async () => ({ messages: history }) } as unknown as ChatChannel;
  await old.chat.attach(room, connection('U3'));
  await old.chat.attach(room, connection('U3'));
  assert.deepEqual(old.lines(), ['dan: first', 'dan: second'], 'each line once');
  old.say('/unignore carol');
  assert.equal(old.chat.isIgnored('C'), false);
}
console.log('chat ok');
