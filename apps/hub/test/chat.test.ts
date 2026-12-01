// Plaza chat: the box allows the server's 120 characters, and /ignore and /report pick the player
// shown under a name even when that name is another player's account name.
import assert from 'node:assert/strict';
import { CHAT_TEXT_MAX } from '@metaverse/hub-sdk';
import { CHAT_MAX_LENGTH, createSpeakerBook, parseChat } from '../src/chat';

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
console.log('chat ok');
