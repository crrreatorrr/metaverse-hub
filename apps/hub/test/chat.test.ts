// Plaza chat: the box allows the server's 120 characters, and /ignore and /report pick the player
// shown under a name even when that name is another player's account name. Through the real
// createChat on a fake DOM: an unknown slash command says so (HUB-013).
import assert from 'node:assert/strict';
import { CHAT_TEXT_MAX, type ChatChannel, type ChatMessage } from '@metaverse/hub-sdk';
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
    },
  } as unknown as ChatChannel;
  return {
    chat,
    sent,
    channel,
    deliver: (m: ChatMessage) => deliver(m),
    say(text: string) {
      chat.show();
      field.value = text;
      field.dispatch('keydown', { key: 'Enter' });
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
console.log('chat ok');
