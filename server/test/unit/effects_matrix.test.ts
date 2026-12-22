// HUB-07: the effects table lists only items a game has built. People's Bitcoin built one Relic
// summon, the Belt's; a stored loadout that names a removed one resolves to nothing.
import assert from 'node:assert/strict';
import { loadModule } from './harness';

type Resolve = (owned: string[], loadout: Record<string, string>, ranked: boolean, game: string) => Record<string, unknown>;
const { resolve } = loadModule().global.HubEffects as { resolve: Resolve };
const owned = ['hpos10i_core', 'genesis_shard', 'cones_tip', 'tinubu_crown', 'tidebreaker_belt'];
const pb = (summon: string) => Object.keys(resolve(owned, { summon }, false, 'peoples-bitcoin'));

for (const id of ['pb_summon_speed_sproto', 'pb_summon_nobu', 'pb_summon_duelist_sproto']) assert.deepEqual(pb(id), [], id);
assert.deepEqual(pb('pb_summon_champion_sproto'), ['summon', 'summon_rock_throw']);
assert.equal(resolve(owned, { staff: 'duel_staff_nobu' }, false, 'sproto').staff, 'duel_staff_nobu');
console.log('effects matrix ok');
