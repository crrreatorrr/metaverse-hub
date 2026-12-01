// Act banks, return callbacks, saga-door examines, and patron barks.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ARCADE_RADIUS, ARCADE_WALKUP } from '../src/realms/plaza/arcade-layout';
import {
  CLOSER_HINTS,
  LOCKED_HINTS,
  SAGA_SPOTS,
  UNLOCK_LINES,
  examineDoor,
  hintLines,
} from '../src/realms/plaza/saga-doors';
import { patronLine, patronSpokenLines, patronVisible } from '../src/realms/plaza/patrons';
import { farewellStep, greeting } from '../src/v2/sprotel-talk';
import {
  HATCHERY_KEYS,
  SHIPPED_GREETINGS,
  STORE_REFUSAL,
  answerFor,
  clubAct,
  emptyTalkInput,
  sprotelSpokenLines,
  talkContext,
  topicsFor,
  type TalkInput,
} from '../src/v2/sprotel-lines';

const BANNED = /\b(egregore|maker|creator|robot|robots|android|androids|architect)\b/i;

function input(patch: Partial<TalkInput> & Pick<TalkInput, 'from'>): TalkInput {
  return {
    ...emptyTalkInput(patch.from),
    ...patch,
    relics: patch.relics ?? new Set<string>(),
    items: patch.items ?? new Set<string>(),
  };
}

assert.deepEqual(SHIPPED_GREETINGS.length, 3);
assert.equal(greeting(0), SHIPPED_GREETINGS[0]);
assert.equal(clubAct(input({ from: null })), 1);
assert.equal(clubAct(input({ from: 'sproto-fighter' })), 1);
assert.equal(clubAct(input({ from: 'sproto-arcade', relics: new Set(['tidebreaker_belt']) })), 1);
assert.equal(clubAct(input({ from: null, relics: new Set(['tinubu_crown']) })), 2);
assert.equal(clubAct(input({ from: 'peoples-bitcoin' })), 2);
assert.equal(clubAct(input({ from: 'sproto', relics: new Set(['cones_tip']) })), 3);
assert.equal(clubAct(input({ from: 'hpos10i' })), 3);
assert.equal(clubAct(input({ from: 'sproto-racer' })), 3);
assert.equal(clubAct(input({ from: 'sproto-open-world' })), 3);
assert.equal(clubAct(input({ from: null, items: new Set(['quantum_cell']) })), 4);
assert.equal(clubAct(input({ from: 'sproto-coop-battle' })), 4);
assert.equal(clubAct(input({ from: null, items: new Set(HATCHERY_KEYS) })), 4);

{
  const ctx = talkContext(input({
    from: 'sproto-fighter',
    relics: new Set(['tidebreaker_belt']),
    callbackFresh: true,
  }));
  assert.match(greeting(0, ctx), /new belt/);
  const again = talkContext({ ...input({ from: 'sproto-fighter', relics: new Set(['tidebreaker_belt']) }), callbackFresh: false });
  assert.doesNotMatch(greeting(0, again), /new belt/);
}

{
  const fresh = talkContext(input({ from: null, firstVisit: true, items: new Set(['duel_staff_sproto']) }));
  assert.equal(fresh.act, 1);
  assert.equal(topicsFor(fresh).some((topic) => topic.id === 'place'), true);
  assert.equal(topicsFor(fresh).some((topic) => topic.id === 'rumors'), true);
  assert.equal(topicsFor(fresh).some((topic) => topic.id === 'doors'), false);
  assert.equal(topicsFor(fresh).at(-1)?.id, 'bye');
  const late = talkContext(input({ from: 'sproto-coop-battle', items: new Set(['hub_v_coin']), examinedDoor: true }));
  const ids = topicsFor(late).map((topic) => topic.id);
  assert.ok(ids.includes('doors'));
  assert.ok(ids.includes('come'));
  assert.equal(ids.includes('place'), false);
  assert.doesNotMatch(STORE_REFUSAL, /\d/);
  assert.match(answerFor('verse', late, 0), /Ten Tickets/);
  assert.match(answerFor('cabinet', late, 0), /Sproto Coop Battle/);
  assert.match(answerFor('come', late, 0), /keep the light on/);
  assert.doesNotMatch(answerFor('wall', late, 0), BANNED);
  const pushed = talkContext({ ...input({ from: 'sproto-coop-battle' }), askedCreator: true });
  assert.match(answerFor('wall', pushed, 0), /isn't one I say/);
}

{
  const racer = talkContext(input({ from: 'sproto-racer', callbackFresh: true }));
  assert.match(greeting(0, racer), /paddock|car|time/i);
  const vale = talkContext(input({ from: 'sproto-open-world', callbackFresh: true }));
  assert.match(greeting(0, vale), /fairy tale|wall|seed/i);
  assert.doesNotMatch(greeting(0, vale), /bitcoin|verse price|token/i);
}

{
  const spoken = [...sprotelSpokenLines(), ...patronSpokenLines(), ...Object.values(LOCKED_HINTS).flat(), ...CLOSER_HINTS, ...Object.values(UNLOCK_LINES)];
  for (const line of spoken) {
    assert.doesNotMatch(line, BANNED, line);
    assert.doesNotMatch(line, /\brabbit\b/i, line);
    assert.doesNotMatch(line, /six at a time|six players/i, line);
    assert.equal(line.includes('I built'), false, line);
  }
  assert.equal(spoken.some((line) => line.includes('priced in Verse')), true);
}

{
  const locked = examineDoor('hub_arcade_vcoin_game', { owned: new Set(), pick: 0 });
  assert.equal(locked.open, false);
  assert.equal(locked.kind, 'locked');
  assert.equal(locked.line, LOCKED_HINTS.hub_arcade_vcoin_game[0]);
  const open = examineDoor('hub_quantum_door', { owned: new Set(), gate: { unlocked: true, lockedHintPool: 'ignored' }, pick: 0 });
  assert.equal(open.kind, 'unlock');
  assert.match(open.line, /door listens/);
  const closer = examineDoor('hub_hatchery', { owned: new Set(['arc_the_remote']), pick: 0 });
  assert.equal(closer.kind, 'closer');
  assert.doesNotMatch(closer.line, /\d|arc_the_remote|missing/);
  const shut = examineDoor('hub_hatchery', {
    owned: new Set(HATCHERY_KEYS),
    gate: { unlocked: false, lockedHintPool: null },
    pick: 0.99,
  });
  assert.equal(shut.open, false);
  assert.equal(shut.kind, 'closer');
  const localOpen = examineDoor('hub_hatchery', { owned: new Set(HATCHERY_KEYS), pick: 0 });
  assert.equal(localOpen.open, true);
  const serverLines = hintLines(LOCKED_HINTS.hub_quantum_door.join('\n'));
  const fromServer = examineDoor('hub_quantum_door', {
    owned: new Set(),
    gate: { unlocked: false, lockedHintPool: serverLines.join('\n') },
    pick: 0,
  });
  assert.equal(fromServer.line, LOCKED_HINTS.hub_quantum_door[0]);
  assert.equal(JSON.stringify(fromServer).includes('missing'), false);
}

{
  const slot = SAGA_SPOTS.hub_arcade_vcoin_game;
  const fromCabinet = Math.hypot(slot.x - ARCADE_WALKUP.x, slot.z - ARCADE_WALKUP.z);
  assert.ok(fromCabinet > ARCADE_RADIUS, `slot overlaps the cabinet walk-up (${fromCabinet})`);
  assert.ok(fromCabinet > slot.radius);
  for (const id of ['hub_quantum_door', 'hub_hatchery'] as const) {
    const spot = SAGA_SPOTS[id];
    assert.ok(Math.hypot(spot.x - ARCADE_WALKUP.x, spot.z - ARCADE_WALKUP.z) > ARCADE_RADIUS + spot.radius);
  }
}

{
  const early = { from: null, act: 1 as const, belt: false, ownsFourLights: false, dismissed: new Set<never>() };
  assert.equal(patronVisible('plaza-wizard', early), true);
  assert.equal(patronVisible('awakened', early), false);
  assert.equal(patronVisible('plaza-wizard', { ...early, ownsFourLights: true }), false);
  assert.equal(patronVisible('awakened', { ...early, belt: true }), true);
  assert.equal(patronVisible('rugger', { ...early, from: 'sproto' }), true);
  assert.equal(patronVisible('rugger', { ...early, from: 'sproto', dismissed: new Set(['rugger']) }), false);
  assert.equal(patronVisible('grey-suit', { ...early, from: 'peoples-bitcoin' }), true);
  assert.match(patronLine('little-blue', 1, 0), /^Little Blue · /);
  assert.match(patronLine('darts', 2, 0.99), /grey suits|honest|Green Hill|seams/);
}

assert.equal(farewellStep('bye', false), 'speak');
assert.equal(farewellStep('bye', true), 'close');
assert.equal(farewellStep('dismiss', false), 'close');
assert.equal(farewellStep(undefined, false), 'stay');

{
  const sql = readFileSync(new URL('../../../server/modules/src/games/hub_gate_hints.ts', import.meta.url), 'utf8');
  assert.match(sql, /0082_hub_gate_hints/);
  for (const [id, lines] of Object.entries(LOCKED_HINTS)) {
    for (const line of lines) assert.ok(sql.includes(line), `${id}: ${line}`);
  }
  assert.equal(sql.includes('The cell starts to sing'), false);
  assert.equal(sql.includes('PRESS START'), false);
  assert.equal(sql.includes('The shell cracks'), false);
  for (const item of HATCHERY_KEYS) assert.equal(sql.includes(item), false, item);
  assert.match(sql, /locked_hint_pool IS NULL/);
}

console.log('hub-bar dialogue ok');
