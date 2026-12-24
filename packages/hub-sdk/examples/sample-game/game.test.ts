// Plays the sample game from start to end with no server: the real SDK on the mock hub. Everything
// comes from the package's published sub-paths, as it does in a game's own repo, so this also proves
// that the built package is complete. Run `npm run build -w @metaverse/hub-sdk` first.
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createMockHub, type MockHub, type MockPage } from '@metaverse/hub-sdk/mock';
import { startGame, type Game, type GamePage } from './game';

const GAME = 'sproto-arcade';

/** What a browser gives the game by itself. */
function browser(hub: MockHub, page: MockPage, rooms: Map<string, string[]> = new Map()): GamePage {
  return {
    env: page.env,
    visit: page.visit,
    async joinRoom(matchId, playerId) {
      const socket = hub.realtime.connect({ userId: playerId });
      await socket.connect();
      await socket.joinMatch({ matchId });
      rooms.set(matchId, [...(rooms.get(matchId) ?? []), playerId]);
    },
  };
}

async function stopped<T>(game: Game, result: T): Promise<T> {
  game.social?.stop();
  return result;
}

async function signedOutPlayThenSignIn(): Promise<void> {
  const hub = createMockHub({ player: { name: 'Ann' } });
  const page = hub.page(GAME, { search: '?room=ABCD', hash: '#level=3' });

  const alone = await startGame(browser(hub, page));
  assert.equal(alone.start.kind, 'none');
  assert.equal(alone.account, null);
  for (const level of [1, 2, 3]) await alone.clearLevel(level);
  assert.deepEqual(alone.progress.get().cleared, [1, 2, 3]);
  assert.deepEqual(hub.calls(), [], 'playing without a session sends nothing');

  alone.signIn();
  const back = page.reload(await hub.signIn(page.left()!));
  const game = await startGame(browser(hub, back));
  assert.equal(game.start.kind, 'signed_in');
  assert.equal(game.account, 'Ann');
  assert.equal(back.address(), `/${GAME}/?room=ABCD#level=3`, 'the place the player left is back, and the ticket is gone');

  // Progress made before signing in is offered, never taken.
  assert.deepEqual(game.progress.get().cleared, []);
  assert.deepEqual(game.question?.summary, ['3 levels']);
  assert.equal(game.question?.accountName, 'Ann');
  assert.equal(await game.question!.accept(), 'imported');
  assert.deepEqual(hub.player().save(GAME).data, { cleared: [1, 2, 3] });
  assert.equal(hub.player().tickets[GAME] ?? 0, 0, 'imported progress pays no Tickets');
  await stopped(game, null);

  const later = await startGame(browser(hub, hub.page(GAME, { hash: await hub.enter(GAME) })));
  assert.equal(later.question, null, 'it asks once');
  assert.deepEqual(later.progress.get().cleared, [1, 2, 3]);
  await stopped(later, null);
}

async function rewards(): Promise<void> {
  const hub = createMockHub();
  const page = hub.page(GAME, { hash: await hub.enter(GAME) });
  const game = await startGame(browser(hub, page));
  assert.equal(game.start.kind, 'portal');

  assert.deepEqual(await game.clearLevel(1), []);
  assert.equal(hub.player().tickets[GAME], 20);
  await game.clearLevel(1);
  assert.equal(hub.player().tickets[GAME], 20, 'a replay pays nothing');

  // The hub paid, but the answer was lost. The reward is sent again on the next page load and counts once.
  hub.fail('tickets.earn', 'lost_answer');
  await game.clearLevel(2);
  await game.progress.flush();
  const again = await stopped(game, await startGame(browser(hub, page.reload())));
  assert.equal(again.start.kind, 'resume');
  assert.equal(hub.player().tickets[GAME], 40);

  await again.clearLevel(3);
  await again.clearLevel(4);
  assert.deepEqual(await again.clearLevel(5), ['arc_the_remote'], 'the whole campaign gives the item');
  assert.equal(hub.player().tickets[GAME], 100);
  await again.progress.flush();
  await stopped(again, null);

  const next = await startGame(browser(hub, hub.page(GAME, { hash: await hub.enter(GAME) })));
  assert.deepEqual(next.granted, [], 'and gives it once');
  assert.deepEqual([...hub.player().items].filter((id) => id === 'arc_the_remote'), ['arc_the_remote']);
  await stopped(next, null);
}

async function finishedLongAgo(): Promise<void> {
  const hub = createMockHub();
  hub.player().save(GAME, { cleared: [1, 2, 3, 4, 5] });
  const game = await startGame(browser(hub, hub.page(GAME, { hash: await hub.enter(GAME) })));
  assert.deepEqual(game.granted, ['arc_the_remote'], 'no minimum time: a finished save counts at once');
  await stopped(game, null);
}

async function wearing(): Promise<void> {
  const hub = createMockHub();
  hub.player().give('pet_scrapjaw');
  const page = hub.page(GAME, { hash: await hub.enter(GAME) });
  const game = await startGame(browser(hub, page));
  const inventory = await game.sdk.getInventory!();
  assert.ok(inventory.items.some((item) => item.id === 'pet_scrapjaw'));
  assert.equal(inventory.defs.get('pet_scrapjaw')?.uses[GAME]?.slot, 'pet');

  const worn = await game.sdk.equipItem!({ target: GAME, slot: 'pet', itemId: 'pet_scrapjaw' });
  assert.equal(worn.ok, true);
  const refused = await game.sdk.equipItem!({ target: GAME, slot: 'vehicle', itemId: 'racer_racing_stripes' });
  assert.deepEqual([refused.ok, refused.reason], [false, 'not_owned']);

  const next = await stopped(game, await startGame(browser(hub, page.reload())));
  assert.equal(next.worn.pet, 'pet_scrapjaw', 'the next page load can draw it at once');
  await stopped(next, null);
}

async function friendsTravelTogether(): Promise<void> {
  const hub = createMockHub({ player: { id: 'ann', name: 'Ann' } });
  const bob = hub.player('bob');
  bob.name = 'Bob';
  hub.player('ann').befriend(bob);
  const annInPlaza = hub.plaza('ann').social;
  const bobInPlaza = hub.plaza('bob').social;

  await annInPlaza.party.invite('bob');
  const [invite] = await bobInPlaza.party.invites();
  assert.equal(invite?.from.name, 'Ann');
  await bobInPlaza.party.respond(invite!.inviteId, true);
  const party = await annInPlaza.party.travel(GAME);
  const travel = party.travel!.travelId;

  const rooms = new Map<string, string[]>();
  const annPage = hub.page(GAME, { hash: await hub.enter(GAME, { player: 'ann', travel }) });
  const bobPage = hub.page(GAME, { hash: await hub.enter(GAME, { player: 'bob', travel }), device: 'bobs-phone' });
  const [ann, bobs] = await Promise.all([startGame(browser(hub, annPage, rooms)), startGame(browser(hub, bobPage, rooms))]);
  assert.deepEqual([ann.party.result, bobs.party.result], ['joined', 'joined']);
  assert.equal(rooms.size, 1, 'one room for the party');
  assert.deepEqual([...rooms.values()][0]!.sort(), ['ann', 'bob']);
  assert.equal(`${annPage.address()}${bobPage.address()}`.includes(travel), false, 'nothing about the party is in an address');
  await stopped(ann, null);
  await stopped(bobs, null);
}

async function theSessionEnds(): Promise<void> {
  const hub = createMockHub();
  const page = hub.page(GAME, { hash: await hub.enter(GAME) });
  const game = await startGame(browser(hub, page));
  await hub.enter('nobu');
  await game.clearLevel(1);
  await game.progress.flush();
  // The reason comes with a second question to the hub.
  await new Promise((done) => setTimeout(done, 0));
  assert.match(game.notice ?? '', /Your progress is saved/);
  assert.deepEqual(hub.player().save(GAME).data, { cleared: [1] }, 'cloud saves go on');
  assert.equal(hub.player().tickets[GAME] ?? 0, 0);
  await stopped(game, null);

  const next = await startGame(browser(hub, hub.page(GAME, { hash: await hub.enter(GAME) })));
  assert.equal(hub.player().tickets[GAME], 20, 'the reward waited for the next visit');
  next.leave();
}

/** Signed out in the plaza while the game is open. What the player does then is still the account's. */
async function signedOutWhilePlaying(): Promise<void> {
  const hub = createMockHub({ player: { name: 'Ann' } });
  const page = hub.page(GAME, { hash: await hub.enter(GAME) });
  const game = await startGame(browser(hub, page));
  await game.clearLevel(1);
  await game.progress.flush();
  await hub.plaza().rpc('account.sign_out');
  await game.clearLevel(2);
  await game.clearLevel(3);
  await game.progress.flush();
  assert.match(game.notice ?? '', /kept on this device until you sign in/);
  assert.deepEqual(game.progress.owner(), { kind: 'account', playerId: hub.player().id });
  assert.deepEqual(hub.player().save(GAME).data, { cleared: [1] }, 'the hub hears nothing more');
  assert.equal(hub.player().tickets[GAME], 20);

  game.signIn();
  const back = await stopped(game, await startGame(browser(hub, page.reload(await hub.signIn(page.left()!)))));
  assert.deepEqual(back.progress.get().cleared, [1, 2, 3], 'everything is there');
  assert.equal(back.question, null, 'and nothing had to be asked');
  assert.deepEqual(hub.player().save(GAME).data, { cleared: [1, 2, 3] });
  assert.equal(hub.player().tickets[GAME], 60, 'the rewards waited too');
  await stopped(back, null);
}

/** Signed out in the plaza, and then the game's page loads: nobody knows who sits there, so it plays on the device. */
async function signedOutBeforeThePageLoads(): Promise<void> {
  const hub = createMockHub({ player: { name: 'Ann' } });
  const page = hub.page(GAME, { hash: await hub.enter(GAME) });
  const first = await startGame(browser(hub, page));
  await first.clearLevel(1);
  await first.progress.flush();
  await hub.plaza().rpc('account.sign_out');

  const next = await stopped(first, await startGame(browser(hub, page.reload())));
  assert.match(next.notice ?? '', /^You are signed out of the hub\. .*What you do before that stays on this device\.$/);
  assert.equal(next.account, null);
  assert.deepEqual(next.progress.get().cleared, [], "the last player's progress is not shown");
  await next.clearLevel(2);
  assert.deepEqual(next.progress.owner(), { kind: 'device' });
  assert.deepEqual(hub.player().save(GAME).data, { cleared: [1] });
}

async function anOlderHub(): Promise<void> {
  const hub = createMockHub({ features: [] });
  hub.page(GAME).env.local?.setItem('sample-game:story', JSON.stringify({ cleared: [1] }));
  const page = hub.page(GAME, { hash: await hub.enter(GAME) });
  const game = await startGame(browser(hub, page));
  assert.deepEqual([game.account, game.question, game.worn, game.party.result], [null, null, {}, 'none']);
  await game.clearLevel(2);
  assert.equal(hub.player().tickets[GAME], 20, 'what worked before still works');
  game.leave();
  assert.match(page.left() ?? '', /#from=sproto-arcade$/);
}

/** The bundle a game would publish: complete, and without any of the mock. */
async function publishedBundle(): Promise<void> {
  const here = dirname(fileURLToPath(import.meta.url));
  const { outputFiles, metafile } = await build({
    entryPoints: [join(here, 'game.ts')],
    bundle: true,
    format: 'esm',
    minify: true,
    write: false,
    metafile: true,
    platform: 'browser',
  });
  const inputs = Object.keys(metafile.inputs);
  assert.ok(inputs.some((file) => file.endsWith('dist/entry/core.js')), 'built from the published files');
  const used = Object.values(metafile.outputs)[0]!.inputs;
  const mock = Object.entries(used).filter(([file, { bytesInOutput }]) => /\/mock(\/|\.js)/.test(file) && bytesInOutput > 0);
  assert.deepEqual(mock, [], 'no mock code in a published game');
  console.log(`sample game: ${Math.round(outputFiles[0]!.contents.length / 1024)} KB with the SDK`);
}

await signedOutPlayThenSignIn();
await rewards();
await finishedLongAgo();
await wearing();
await friendsTravelTogether();
await theSessionEnds();
await signedOutWhilePlaying();
await signedOutBeforeThePageLoads();
await anOlderHub();
await publishedBundle();
console.log('hub-sdk sample game ok');
