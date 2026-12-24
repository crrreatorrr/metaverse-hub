// The line that says what a run had (scripts/load/features.ts). A run without a feature must not look like one with it.
import assert from 'node:assert/strict';
import { Offered } from '../../../scripts/load/features';

const ALL = ['identity.v1', 'import.v1', 'items.v1', 'rewards.v1', 'friends.v1', 'party.v1'];

const all = new Offered(true);
assert.deepEqual([...all.read({ features: ALL })], ['import', 'items', 'friends', 'parties']);
assert.equal(all.line(), 'Features: progress import on, items on, friends on, parties on, Coop Battle rooms for parties NOT TRIED');
all.room('coop-1', true);
all.room('coop-1', true);
assert.equal(all.partyRooms, 'on');
assert.match(all.line(), /, Coop Battle rooms for parties on$/);
// The hub asks this switch for each leader. One team without a room says nothing about the others.
all.room('coop-9', false);
assert.equal(all.partyRooms, 'some');
assert.match(all.line(), /, Coop Battle rooms for parties ON FOR ONLY 1 of 2 teams$/);
const none = new Offered(true);
none.read({ features: ALL });
none.room('coop-1', false);
assert.match(none.line(), /, Coop Battle rooms for parties OFF on this server$/);

// A switch can be on for some players only.
assert.deepEqual([...all.read({ features: ['import.v1', 'items.v1', 'friends.v1'] })], ['import', 'items', 'friends']);
assert.match(all.line(), /friends on, parties ON FOR ONLY 1 of 2 players, Coop/);
assert.ok(all.used('parties'));

const without = new Offered(false);
assert.deepEqual([...without.read({ features: ALL })], ['import', 'items']);
assert.equal(without.line(), 'Features: progress import on, items on, friends LEFT OUT (--without social), parties LEFT OUT (--without social)');
assert.ok(!without.used('friends') && without.used('items'));

// Off on the server is not the same as left out, also with the option.
const old = new Offered(false);
assert.deepEqual([...old.read({})], []);
assert.equal(old.line(), 'Features: progress import OFF on this server, items OFF on this server, friends OFF on this server, parties OFF on this server');
assert.match(new Offered(true).line(), /UNKNOWN/);
console.log('load features ok');
