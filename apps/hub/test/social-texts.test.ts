// Every code the hub can answer the plaza with has a sentence of its own (docs/contracts/social-travel.md
// §4, §4.1, §5.6). The codes are read from the contract, so a new one there fails here.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { HubSdkError } from '@metaverse/hub-sdk';
import { FALLBACK_TEXT, SILENT_TEXT, blockedText, codeOf, errorText, hasText, placeText, refusalOf, seatText } from '../src/social/texts';

const contract = readFileSync(new URL('../../../docs/contracts/social-travel.md', import.meta.url), 'utf8');
const part = (from: string, to: string): string => {
  const start = contract.indexOf(from);
  const end = contract.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `the contract has "${from}" and "${to}"`);
  return contract.slice(start, end);
};
/** Cells of a table row. `\|` inside a cell is not a border. */
const cells = (row: string): string[] => row.split(/(?<!\\)\|/).slice(1, -1).map((cell) => cell.trim());
/** Codes in a cell: `party_too_large { seats, size }` is one code with its details. */
const codesIn = (cell: string): string[] => [...cell.matchAll(/`([a-z_]+)(?: \{[^`]*\})?`/g)].map((found) => found[1]!);

const rows = part('### 4.1 All of them', '### 4.2').split('\n').filter((line) => /^\| `/.test(line)).map(cells);
const shared = codesIn(part('**Any RPC can answer**', '### 4.1').split('carries')[0]!);
const plaza = new Set<string>(['not_hub_session', ...shared]);
for (const [name, scope, , , errors] of rows) {
  if (scope === 'game') continue;
  const field = name!.startsWith('`portal.enter`') ? errors!.replace(/^adds /, '') : errors!;
  for (const code of codesIn(field)) plaza.add(code);
}
const refusals = part('**`portal.enter` with `travel`**', '- **In use**').split('\n').filter((line) => /^\| `/.test(line)).map((line) => codesIn(cells(line)[0]!)[0]!);
for (const code of refusals) plaza.add(code);

assert.ok(rows.length >= 19 && refusals.length === 9 && plaza.size >= 35, `the tables were read: ${rows.length}, ${refusals.length}, ${plaza.size}`);
for (const code of ['muted', 'blocks_full', 'party_too_large', 'members_unavailable', 'in_game', 'session_closed']) assert.ok(plaza.has(code), code);

for (const code of plaza) {
  assert.ok(hasText(code), `no text for "${code}"`);
  const text = errorText(new HubSdkError(code, code, 400), 0);
  assert.notEqual(text, FALLBACK_TEXT, code);
  assert.ok(!text.includes(code) && !/[_{}]|undefined|NaN|null/.test(text), `"${text}" is for people`);
  assert.match(text, /^[A-Z].*[.!]$/);
}
// Each refusal of a trip leads somewhere.
for (const code of new Set(refusals)) assert.notEqual(refusalOf(code).act, undefined, code);
assert.deepEqual(['already_travelling', 'in_game'].map((code) => [refusalOf(code).act, refusalOf(code).yes]), [['confirm', 'Rejoin'], ['confirm', 'Leave your game and join']]);
for (const code of plaza) if (!['already_travelling', 'in_game'].includes(code)) assert.notEqual(refusalOf(code).act, 'confirm', `${code} never offers to end a run`);
// A seat that was used before is never given back by a button: another page may still play there.
for (const code of [...plaza, 'something_new']) {
  const { act, no } = refusalOf(code, true);
  assert.ok(act !== 'stay' && no?.act !== 'stay', code);
}
assert.equal(refusalOf('mature_required').act, 'mature');
assert.equal(refusalOf('unauthorized').act, 'signIn');

// Codes nobody knows, lost connections, and details that are not what they should be.
for (const odd of [new HubSdkError('brand_new', 'brand_new', 400), new HubSdkError('constructor', '', 400), null, undefined, 'x', 7]) {
  assert.equal(errorText(odd, 0), FALLBACK_TEXT);
}
for (const lost of [new TypeError('Failed to fetch'), new HubSdkError('rpc_failed', '<html>', 502), new HubSdkError('timeout', 'x')]) assert.equal(errorText(lost, 0), SILENT_TEXT);
assert.equal(codeOf(new HubSdkError('rpc_failed', 'x', 401)), 'unauthorized');
assert.equal(codeOf(new HubSdkError('rpc_failed', 'GATE_LOCKED', 400)), 'GATE_LOCKED');
const T = 1_800_000_000_000;
const withDetails = (code: string, details: Record<string, unknown>, retryAt?: number) => new HubSdkError(code, code, 400, undefined, undefined, undefined, { ...details, ...(retryAt && { retryAt }) });
assert.match(errorText(withDetails('party_too_large', { seats: 2, size: 3 }), 0), /Only 2 can play/);
assert.match(errorText(withDetails('party_too_large', { seats: '<b>' }), 0), /too big/);
assert.match(errorText(withDetails('rate_limited', {}, T + 60_000), T), /in 60 seconds/);
assert.match(errorText(withDetails('rate_limited', {}, T + 7_200_000), T), /in 2 hours/);
assert.equal(errorText(new HubSdkError('not_found', ''), 0, { not_found: 'Here.' }), 'Here.');

// Places and seats: an id or a code from the hub is never shown as it is.
const names = (id: string): string | undefined => (id === 'sproto' ? 'Sproto Duel' : undefined);
assert.deepEqual(
  [undefined, { where: 'offline' }, { where: 'plaza' }, { where: 'game', game: 'sproto' }, { where: 'game' }, { where: 'game', game: 'new-game' }].map((place) => placeText(place as never, names)),
  ['Offline', 'Offline', 'In the plaza', 'In Sproto Duel', 'In a game', 'In a game'],
);
assert.equal(seatText('failed', 'some_code', false), 'Did not get in');
assert.equal(seatText('entered', undefined, true), 'In the game');
assert.equal(seatText('entered', undefined, false), 'Loading');
for (const code of ['away', 'gate_locked', 'not_open', 'some_code']) assert.ok(!blockedText(code, 'Sproto Duel').includes('_'));

console.log('social texts OK');
