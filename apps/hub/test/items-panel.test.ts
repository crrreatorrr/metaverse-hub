// The shared inventory in the menu's Items tab (apps/hub/src/items-panel.ts), against the SDK's mock hub.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mock } from 'node:test';
import type { EquipInput, EquipResponse, HubFeature, Inventory, ItemDef, ItemTarget } from '@metaverse/hub-sdk';
import { createInventoryClient } from '@metaverse/hub-sdk/inventory';
import { createMockHub, type MockHub } from '@metaverse/hub-sdk/mock';
import { GAME_LIST } from '../src/game-list';
import { createItemsCall, createItemsPanel, createItemsStore, paintNameTag, readItemsAccess } from '../src/items-panel';
import { WALLET_GAMES } from '../src/wallet';
import { installFakeDom, type FakeElement } from './support/fake-dom';

const doc = installFakeDom();
const settle = async (): Promise<void> => {
  for (let i = 0; i < 30; i += 1) await new Promise((done) => setImmediate(done));
};

/** Every test hub's clock stands still until `wait` moves it. */
const START = 1_800_000_000_000;

interface World {
  hub: MockHub;
  store: ReturnType<typeof createItemsStore>;
  panel: ReturnType<typeof createItemsPanel>;
  root: FakeElement;
  /** The plaza's own pet choice: what it shows, and every call to change it. */
  pet: { active: string | null; calls: (string | null)[] };
  wait(ms: number): void;
  /** Answers are held back until `release` while this is on. */
  hold: { on: boolean; queue: (() => void)[] };
  /** The hub does a change and answers with nothing in it, while this is on. */
  empty: { on: boolean };
  /** The account whose session the plaza has. */
  as(player: string): Promise<void>;
  open(): Promise<void>;
  close(): void;
  gets(): number;
  /** The button with this text, in the slot with this label. */
  chip(slot: string, name: string): FakeElement;
  slotText(slot: string): string;
  target(label: string): Promise<void>;
}

interface Setup {
  features?: HubFeature[];
  matureOk?: boolean;
  guest?: boolean;
  give?: string[];
  /** Changes an `inventory.get` answer on its way in. */
  answer?: (answer: Inventory & { catalog?: ItemDef[] }) => void;
}

async function world({ features, matureOk, guest, give = [], answer }: Setup = {}): Promise<World> {
  let clock = START;
  const hub = createMockHub({ ...(features && { features }), now: () => clock, player: { id: 'ann', name: 'Ann', matureOk, guest } });
  for (const id of give) hub.player().give(id);
  const hold: World['hold'] = { on: false, queue: [] };
  const empty: World['empty'] = { on: false };
  let who = 'ann';
  const client = createInventoryClient({
    async call<T>(id: string, body: object): Promise<T> {
      const plaza = hub.plaza(who);
      // The hub does its work at once. Only the answer can be late.
      const work = plaza.rpc<T>(id, body);
      work.catch(() => undefined);
      if (hold.on) await new Promise<void>((go) => { hold.queue.push(go); });
      const got = await work;
      if (id === 'inventory.get') answer?.(got as unknown as Inventory);
      return id === 'loadout.equip' && empty.on ? ({} as T) : got;
    },
    now: () => clock,
  });
  const store = createItemsStore(client, () => clock);
  const pet: World['pet'] = { active: 'pet_starter', calls: [] };
  const panel = createItemsPanel({
    store,
    pet: { active: () => pet.active, set: (id) => { pet.calls.push(id); }, deployable: ['pet_starter', 'pet_gorilla', 'pet_moon_sproto', 'pet_kennel_pup', 'pet_scrapjaw'] },
    games: { list: GAME_LIST, nameOf: (id) => [...GAME_LIST, ...WALLET_GAMES].find((game) => game.id === id)?.label },
    icon: (name) => Object.assign(document.createElement('img'), { src: `icon-${name}` }),
    asset: (path) => `/base/${path}`,
  });
  const root = panel.element as unknown as FakeElement;
  const slotRow = (label: string): FakeElement => {
    const row = root.findAll('items-slot').find((node) => node.getAttribute('aria-label') === label);
    assert.ok(row, `the slot "${label}" is there`);
    return row;
  };
  const made: World = {
    hub, store, panel, root, pet, hold, empty,
    wait: (ms) => { clock += ms; },
    async as(player) {
      who = player;
      store.reset(readItemsAccess(await hub.plaza(player).rpc<object>('profile.get')));
      await settle();
    },
    async open() {
      panel.setVisible(true);
      await settle();
    },
    close: () => panel.setVisible(false),
    gets: () => hub.calls('inventory.get').length,
    chip(slot, name) {
      const node = slotRow(slot).querySelectorAll('button').find((button) => button.textContent === name);
      assert.ok(node, `"${name}" can be chosen for ${slot}`);
      return node;
    },
    slotText: (slot) => slotRow(slot).findAll('menu-note').filter((line) => !line.hidden).map((line) => line.textContent).join(' | '),
    async target(label) {
      const node = root.findAll('items-targets')[0]?.querySelectorAll('button').find((button) => button.textContent === label);
      assert.ok(node, `${label} is a place to wear something`);
      node.dispatch('click');
      await settle();
    },
  };
  await made.as('ann');
  return made;
}

const targets = (w: World): string[] => (w.root.findAll('items-targets')[0]?.querySelectorAll('button') ?? []).map((node) => node.textContent);
const names = (w: World, part: 'items-owned' | 'items-earn'): string[] => w.root.findAll(part)[0]!.querySelectorAll('strong').map((node) => node.textContent);
const heading = (w: World, part: 'items-owned' | 'items-earn'): string => w.root.findAll(part)[0]!.querySelectorAll('h3')[0]!.textContent;
const cardText = (w: World, id: string): string => {
  const card = w.root.findAll('pet-card').find((node) => node.dataset.item === id);
  assert.ok(card, `${id} has a card`);
  return card.findAll('pet-from').map((node) => node.textContent).join(' | ');
};
const on = (node: FakeElement): boolean => node.getAttribute('aria-pressed') === 'true' && node.classList.contains('on');
const status = (w: World): string => { const [line] = w.root.findAll('items-status'); return line!.hidden ? '' : line!.textContent; };
const retry = (w: World): FakeElement => w.root.findAll('items-retry')[0]!;
/** Presses "Show more" until every card is on screen. */
function showAll(w: World): void {
  for (const part of ['items-owned', 'items-earn']) {
    for (let i = 0; i < 20; i += 1) {
      const more = w.root.findAll(part)[0]!.findAll('items-more')[0];
      if (!more || more.textContent === 'Show fewer') break;
      more.dispatch('click');
    }
  }
}
/** Everything the panel says anywhere: each target, and every card. */
async function everything(w: World): Promise<string> {
  let text = '';
  showAll(w);
  for (const label of targets(w)) {
    await w.target(label);
    text += w.root.dump();
  }
  return text;
}

const MATURE = ['genesis_shard', 'pet_moon_sproto', 'pet_sproto_pup', 'pb_gavel', 'pb_space_goggles', 'hub_v_coin'];
const MATURE_NAMES = ['Genesis Block Shard', 'Moon Sproto', 'Sproto Pup', 'The Gavel', 'Gavel', 'Space Goggles', 'V Coin'];

async function main(): Promise<void> {
  // ---------- 18+ items: nowhere without the account's own yes
  {
    /** A hub that sends the 18+ rows it should have kept back. */
    const leak = (answer: Inventory): void => {
      for (const id of MATURE) if (!answer.items.some((item) => item.id === id)) answer.items.push({ id, qty: 2, acquiredAt: 1, from: 'event' });
      answer.worn.hub.slots.title = 'pb_gavel';
      answer.worn.games = [{ target: 'sproto', slots: { staff_look: 'pb_gavel' }, seq: 5, updatedAt: 5 }];
    };
    for (const [how, setup] of [['kept back by the hub', {}], ['sent by mistake', { answer: leak }]] as const) {
      const w = await world({ give: ['genesis_shard', 'pb_gavel', 'pet_moon_sproto', 'pet_sproto_pup', 'marina_anchor'], ...setup });
      w.pet.active = 'pet_moon_sproto';
      await w.open();
      const text = await everything(w);
      for (const word of [...MATURE, ...MATURE_NAMES]) assert.equal(text.includes(word), false, `${how}: "${word}" is not in the panel`);
      assert.equal(targets(w).includes('Sproto Fighter'), false, `${how}: a place that only the 18+ item has is not offered`);
      // The counts say nothing either: they count the cards.
      assert.equal(heading(w, 'items-owned'), `Your items (${names(w, 'items-owned').length})`);
      assert.equal(heading(w, 'items-earn'), `Still to earn (${names(w, 'items-earn').length})`);
      // What an 18+ Relic gave is owned and not 18+ itself. Its card does not name the Relic.
      assert.equal(cardText(w, 'pet_president'), 'Comes with a Relic you own. | Use it in: Plaza');
      await w.target('Plaza');
      assert.equal(w.slotText('Pet'), 'Your pet is chosen on the Pets page.');
    }
    // An unowned item whose text names an 18+ one stays out as well.
    const fresh = await world();
    await fresh.open();
    showAll(fresh);
    assert.equal(names(fresh, 'items-earn').includes('President Pet'), false);
    assert.ok(names(fresh, 'items-earn').includes('Wizard Pet'));

    // With the yes, all of it is there.
    const yes = await world({ matureOk: true, give: ['genesis_shard', 'pb_gavel'] });
    await yes.open();
    showAll(yes);
    assert.ok(names(yes, 'items-owned').includes('The Gavel'));
    assert.ok(names(yes, 'items-owned').includes('Genesis Block Shard'));
    assert.ok(names(yes, 'items-earn').includes('Moon Sproto'));
    assert.equal(cardText(yes, 'pet_president'), 'Comes with the Genesis Block Shard. | Use it in: Plaza');
    await yes.target('Sproto Fighter');
    assert.equal(yes.slotText('Nameplate'), 'Nothing.');

    // The answer can change in another tab. The hub's word at each read counts.
    const taken = names(yes, 'items-owned').length;
    yes.hub.player('ann').matureOk = false;
    yes.close();
    yes.wait(10_000);
    await yes.open();
    showAll(yes);
    assert.equal(/Gavel|Genesis|Moon Sproto/.test(await everything(yes)), false, 'a yes that was taken back');
    yes.hub.player('ann').matureOk = true;
    yes.close();
    yes.wait(10_000);
    await yes.open();
    showAll(yes);
    assert.equal(names(yes, 'items-owned').length, taken);

    // Only a plain yes counts.
    for (const said of [undefined, null, 'true', 1]) {
      const odd = await world({ matureOk: true, give: ['pb_gavel'], answer: (answer) => { Object.assign(answer, { matureOk: said }); } });
      await odd.open();
      showAll(odd);
      assert.equal(/Gavel/.test(await everything(odd)), false, String(said));
    }
  }

  // ---------- Only with items.v1
  {
    for (const account of [undefined, null, {}, { guest: 'yes' }, { guest: false }]) assert.equal(readItemsAccess({ account }).guest, false);
    for (const profile of [{}, { features: null }, { features: 'items.v1' }, { features: ['rewards.v1'] }]) assert.equal(readItemsAccess(profile).supported, false);
    for (const features of [[], ['rewards.v1']] as HubFeature[][]) {
      const w = await world({ features });
      await w.open();
      assert.equal(w.root.hidden, true);
      assert.equal(w.root.findAll('pet-card').length + w.root.findAll('chip').length, 0);
      assert.equal(status(w), '');
      w.store.titleName('fighter_duelist_title');
      w.store.retry();
      assert.equal(w.gets(), 0, 'an older hub is not asked');
    }
  }

  // ---------- Loads when the tab opens, and only then
  {
    const w = await world();
    w.wait(3_600_000);
    await settle();
    assert.equal(w.gets(), 0, 'nothing is read at the start');
    await w.open();
    assert.equal(w.root.hidden, false);
    assert.equal(w.gets(), 1);
    w.wait(3_600_000);
    w.panel.petChanged();
    await settle();
    assert.equal(w.gets(), 1, 'no polling while it is open');
    for (let i = 0; i < 60; i += 1) {
      w.close();
      w.wait(1_000);
      await w.open();
    }
    assert.ok(w.gets() <= 14, `${w.gets()} reads in a minute of opening and closing`);
  }

  // ---------- What is owned and what can be earned
  {
    const w = await world({
      guest: true,
      give: ['tinubu_crown', 'dragon_scale', 'pet_pepe_bull', 'fighter_duelist_title', 'hub_life_medal', 'racer_racing_stripes'],
      answer(answer) {
        const potion = answer.catalog?.find((def) => def.id === 'fighter_duelist_title');
        if (potion) potion.name = '<b>Renamed</b> on the hub';
        const stripes = answer.catalog?.find((def) => def.id === 'racer_racing_stripes');
        if (stripes) stripes.art = { icon: '/world/items/stripes.png' };
        answer.items.find((item) => item.id === 'racer_racing_stripes')!.qty = 3;
        answer.items.push({ id: 'item_without_a_row', qty: 1, acquiredAt: 1, from: 'event' });
      },
    });
    await w.open();
    showAll(w);
    const owned = names(w, 'items-owned');
    const earn = names(w, 'items-earn');
    assert.deepEqual(owned.slice(0, 4), ["Archmage's Crown", 'Dragon Scale', 'Racing Stripes ×3', '<b>Renamed</b> on the hub'], 'catalog order and names; a guest has a panel too');
    assert.equal(w.root.dump().includes('item_without_a_row'), false, 'no row, no card');
    assert.equal(cardText(w, 'tinubu_crown'), 'Relic from Sproto Duel');
    assert.equal(cardText(w, 'dragon_scale'), 'Relic from Sproto Shooter', 'a retired game still has a name');
    assert.equal(cardText(w, 'pet_wizard'), "Comes with the Archmage's Crown. | Use it in: Plaza");
    assert.equal(cardText(w, 'pet_starter'), 'Everyone has it. | Use it in: Plaza');
    assert.match(cardText(w, 'racer_racing_stripes'), /^Earned in Sproto Racer \| Use it in: HPOS10I, NOBU: Saviour Dog, Sproto Arcade$/);
    assert.equal(cardText(w, 'hpos_speed_trail'), 'Collect all 8 emeralds in HPOS10I.');
    // Not out yet: only for who has it. Retired: only for who has it.
    assert.ok(owned.includes('Life Medal'));
    for (const name of ['Time Spirit Potion', 'Quantum Cell', 'Life Medal', 'Dragon Scale']) assert.equal(earn.includes(name), false, name);
    assert.equal(earn.some((name) => owned.includes(name)), false, 'nothing is in both lists');
    const plain = await world();
    await plain.open();
    const text = await everything(plain);
    for (const name of ['Life Medal', 'Quantum Cell', 'Time Spirit Potion', 'Dragon Scale']) assert.equal(text.includes(`\n${name}`), false, `${name} is not announced`);
    // Nobody can get these today. The text of the first two names a Relic that no game gives any more.
    showAll(plain);
    for (const name of ['Soldier Pet', 'Shooter Staff', 'Hopium Sproto', 'Coom Sproto', 'Baby Sproto', 'Four Lights Sproto']) assert.equal(names(plain, 'items-earn').includes(name), false, name);
    assert.ok(owned.includes('Soldier Pet') && owned.includes('Shooter Staff'), 'who has the Relic still has them');
    // Guests are not sent after what only a signed-in player can win. What they can win stays.
    for (const [guest, offered] of [[true, false], [false, true]] as const) {
      const visitor = await world({ guest });
      await visitor.open();
      showAll(visitor);
      for (const name of ['Racing Stripes', 'Duelist']) assert.equal(names(visitor, 'items-earn').includes(name), offered, `${name}, guest: ${guest}`);
      assert.ok(names(visitor, 'items-earn').includes('Speed Trail'));
    }
    // The Gavel is checked by the hub's server too, but it comes from a quest that a guest can finish.
    const adult = await world({ guest: true, matureOk: true });
    await adult.open();
    showAll(adult);
    assert.ok(names(adult, 'items-earn').includes('The Gavel'));
    assert.ok(owned.includes('Racing Stripes ×3'), 'a guest who has one still sees it');
    // Its own icon, or one for its kind.
    const pictures = Object.fromEntries(w.root.findAll('pet-card').map((card) => [card.dataset.item, card.findAll('pet-icon')[0]!.children[0]!]));
    assert.equal(pictures.racer_racing_stripes!.src, '/base/world/items/stripes.png');
    pictures.racer_racing_stripes!.dispatch('error');
    assert.equal(w.root.findAll('pet-card').find((card) => card.dataset.item === 'racer_racing_stripes')!.findAll('pet-icon')[0]!.children[0]!.src, 'icon-helmet', 'a missing file falls back');
    for (const icon of ['//evil.example/x.png', '/\\evil.example/x.png', '/\t/evil.example/x.png', 'https://evil.example/x.png', '/x.png?y']) {
      const bad = await world({ give: ['racer_racing_stripes'], answer: (answer) => { answer.catalog?.forEach((def) => { def.art = { icon }; }); } });
      await bad.open();
      assert.ok(bad.root.findAll('pet-icon').every((box) => !box.children[0]!.src?.startsWith('/base/')), `${JSON.stringify(icon)} is not loaded`);
    }
    assert.equal(pictures.tinubu_crown!.src, 'icon-gem');
    assert.equal(pictures.fighter_duelist_title!.textContent, 'Aa');
    const source = readFileSync(new URL('../src/items-panel.ts', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|\.title = /);
  }

  // ---------- Paging: six at a time, and the button keeps the focus
  {
    const w = await world();
    await w.open();
    assert.equal(names(w, 'items-earn').length, 6);
    const more = () => w.root.findAll('items-earn')[0]!.findAll('items-more')[0]!;
    more().focus();
    more().dispatch('click');
    assert.equal(names(w, 'items-earn').length, 12);
    assert.equal(doc.activeElement, more());
    showAll(w);
    assert.equal(doc.activeElement, more());
    assert.equal(heading(w, 'items-earn'), `Still to earn (${names(w, 'items-earn').length})`);
    more().dispatch('click');
    assert.equal(names(w, 'items-earn').length, 6, 'Show fewer');
  }

  // ---------- Wearing
  {
    const w = await world({ give: ['hpos_speed_trail', 'fighter_duelist_title', 'pet_scrapjaw', 'marina_anchor', 'racer_racing_stripes'] });
    await w.open();
    assert.deepEqual(targets(w), ['Plaza', 'HPOS10I', 'NOBU: Saviour Dog', 'Sproto Duel', 'Sproto Open World', 'Sproto Racer', 'Sproto Arcade', 'Sproto Fighter'], 'the plaza, then each game with a use for something owned');
    assert.equal(w.slotText('Title'), 'Nothing.');
    assert.equal(on(w.chip('Title', 'Nothing')), true);

    w.chip('Title', 'Duelist').dispatch('click');
    assert.equal(w.slotText('Title'), 'Saving…');
    await settle();
    assert.equal(on(w.chip('Title', 'Duelist')), true);
    assert.match(w.slotText('Title'), /^Duelist\. /);
    w.chip('Trail', 'Speed Trail').dispatch('click');
    await settle();
    assert.equal(w.slotText('Trail'), 'Speed Trail. Saved, but the plaza cannot draw it yet.');
    const sent = w.hub.calls('loadout.equip').length;
    w.chip('Trail', 'Speed Trail').dispatch('click');
    await settle();
    assert.equal(w.hub.calls('loadout.equip').length, sent, 'what is already worn is not sent again');

    // The plaza's look in a game (contract §6.3): trail, pet as a passenger, and the title.
    w.pet.active = 'pet_scrapjaw';
    w.panel.petChanged();
    await w.target('Sproto Racer');
    assert.equal(w.slotText('Trail'), 'From your plaza look: Speed Trail. A speed trail behind your kart.');
    assert.equal(w.slotText('Passenger'), 'From your plaza look: Scrapjaw. Rides in your kart.');
    assert.equal(w.slotText('Decal'), 'Nothing.', 'a Relic is worn only where it is chosen');
    assert.equal(w.slotText('Title'), 'From your plaza look: Duelist.');
    assert.equal(on(w.chip('Trail', 'Speed Trail')), true);

    // Take it off here only.
    w.chip('Trail', 'Nothing').dispatch('click');
    await settle();
    assert.equal(w.slotText('Trail'), 'Nothing, as you chose.');
    assert.deepEqual(w.hub.calls('loadout.equip').at(-1)!.body.itemId, null);
    w.chip('Decal', 'Marina Anchor').dispatch('click');
    await settle();
    assert.equal(w.slotText('Decal'), 'Chosen here: Marina Anchor. An anchor on your kart.');
    await w.target('NOBU: Saviour Dog');
    assert.match(w.slotText('Trail'), /^From your plaza look: Speed Trail/, 'the other games keep the plaza look');
    assert.equal(w.slotText('Raft'), 'Nothing.');
    assert.deepEqual([on(w.chip('Raft', 'Marina Anchor')), on(w.chip('Raft', 'Racing Stripes')), on(w.chip('Raft', 'Nothing'))], [false, false, true]);

    // After a reload of the page the stored rows are back.
    const again = createItemsStore(createInventoryClient({ call: (id, body) => w.hub.plaza('ann').rpc(id, body), now: () => START }), () => START);
    again.reset({ supported: true, guest: false });
    again.open();
    await settle();
    assert.equal(again.row('sproto-racer')?.slots.trail, null);
    assert.equal(again.row('nobu'), null, 'nothing was changed there');
  }

  // ---------- The plaza pet goes through the Pets page's own choice
  {
    const w = await world({ give: ['pet_scrapjaw'] });
    await w.open();
    assert.equal(w.slotText('Pet'), 'Spark. Follows you.');
    assert.throws(() => w.chip('Pet', 'Condor'), 'a pet without a model here is not offered');
    w.chip('Pet', 'Scrapjaw').dispatch('click');
    w.chip('Pet', 'Nothing').dispatch('click');
    await settle();
    assert.deepEqual(w.pet.calls, ['pet_scrapjaw', null]);
    assert.equal(w.hub.calls('loadout.equip').length, 0);
    w.pet.active = 'pet_scrapjaw';
    w.panel.petChanged();
    assert.equal(on(w.chip('Pet', 'Scrapjaw')), true);
    w.pet.active = null;
    w.panel.petChanged();
    assert.equal(w.slotText('Pet'), 'No pet follows you.');
  }

  // ---------- A read that fails
  {
    const w = await world({ give: ['tinubu_crown'] });
    w.hub.fail('inventory.get', { error: 'inventory_unavailable' });
    await w.open();
    assert.equal(status(w), 'The hub cannot read your items right now. Your items could not be loaded.');
    assert.equal(retry(w).hidden, false);
    assert.equal(w.root.findAll('pet-card').length + w.root.querySelectorAll('h3').length, 0, 'never an empty inventory');
    retry(w).focus();
    retry(w).dispatch('click');
    await settle();
    assert.equal(status(w), '');
    assert.equal(retry(w).hidden, true);
    assert.ok(names(w, 'items-owned').includes("Archmage's Crown"));
    assert.equal(doc.activeElement?.textContent, 'Plaza', 'the focus stays in the panel');

    const before = names(w, 'items-owned');
    for (const [how, line] of [
      ['offline', 'The hub did not answer. This is the last copy.'],
      [{ error: 'inventory_unavailable' }, 'The hub cannot read your items right now. This is the last copy.'],
      [{ error: 'rate_limited' }, 'That was too many tries. Wait a minute. This is the last copy.'],
    ] as const) {
      w.close();
      w.wait(10_000);
      w.hub.fail('inventory.get', how);
      await w.open();
      assert.equal(status(w), line);
      assert.deepEqual(names(w, 'items-owned'), before, 'the last copy stays');
      assert.equal(retry(w).hidden, false);
      assert.equal(retry(w).textContent, 'Try again');
    }
    // Opening and closing the tab on a hub that fails does not ask each time.
    const asked = w.gets();
    for (let i = 0; i < 20; i += 1) {
      w.close();
      await w.open();
    }
    assert.equal(w.gets(), asked);
    // A login that is over: Nakama's own answer has only a status.
    w.close();
    w.wait(10_000);
    w.hub.fail('inventory.get', { error: 'unauthorized' });
    await w.open();
    assert.match(status(w), /^The hub no longer knows this visit\. Load the page again\./);
    retry(w).dispatch('click');
    assert.equal(status(w), 'Trying again…');
    retry(w).dispatch('click');
    await settle();
    assert.equal(status(w), '');
  }

  // ---------- A change that is refused
  {
    const w = await world({ give: ['fighter_duelist_title', 'hpos_speed_trail', 'arc_the_remote'] });
    await w.open();
    w.chip('Title', 'Duelist').dispatch('click');
    await settle();
    const row = { target: 'hub' as ItemTarget, slots: { title: 'fighter_duelist_title', trail: null }, seq: START + 50, updatedAt: START };
    for (const [reason, line] of [
      ['not_owned', 'That item is not on this account, so nothing changed.'],
      ['bad_slot', 'That item cannot be worn there, so nothing changed.'],
      ['stale_seq', 'This was changed on another screen. Here is what is saved now.'],
      ['no_session', 'You are not connected to the hub, so nothing changed.'],
    ] as const) {
      const refusing = createItemsStore({
        get: async () => w.store.inventory!,
        equip: async (_: EquipInput): Promise<EquipResponse> => ({ ok: false, v: 1, ...row, reason }),
        forget: () => undefined,
      }, () => START);
      const panel = createItemsPanel({ store: refusing, pet: { active: () => null, set: () => undefined, deployable: [] }, games: { list: [], nameOf: () => undefined }, icon: () => document.createElement('img'), asset: (path) => path });
      const r = { ...w, root: panel.element as unknown as FakeElement };
      refusing.reset({ supported: true, guest: false });
      panel.setVisible(true);
      await settle();
      const trail = () => r.root.findAll('items-slot').find((node) => node.getAttribute('aria-label') === 'Trail')!;
      const chip = (name: string) => trail().querySelectorAll('button').find((node) => node.textContent === name)!;
      chip('Speed Trail').dispatch('click');
      assert.equal(on(chip('Speed Trail')), true);
      await settle();
      assert.equal(on(chip('Speed Trail')), false, `${reason}: the stored row shows`);
      assert.equal(on(chip('Nothing')), true);
      const lines = trail().findAll('items-notice').filter((node) => !node.hidden).map((node) => node.textContent);
      assert.deepEqual(lines, [line], 'said once, at the slot that was tapped');
    }

    // The hub's own refusals: another device was later, too many at once, and no answer at all.
    await w.hub.plaza('ann').rpc('loadout.equip', { v: 1, target: 'hub', slot: 'held', itemId: 'arc_the_remote', seq: START + 9_000 });
    w.chip('Trail', 'Speed Trail').dispatch('click');
    await settle();
    assert.match(w.slotText('Trail'), /^Nothing\. \| This was changed on another screen/);
    assert.equal(on(w.chip('In your hand', 'The Remote')), true, 'the whole stored row shows');
    w.chip('Trail', 'Speed Trail').dispatch('click');
    await settle();
    assert.equal(on(w.chip('Trail', 'Speed Trail')), true, 'and the next try is newer');
    assert.equal(w.slotText('Trail').includes('another screen'), false);

    w.hub.fail('loadout.equip', { error: 'rate_limited' });
    w.chip('Trail', 'Nothing').dispatch('click');
    await settle();
    assert.match(w.slotText('Trail'), /too many changes at once, so this one was not saved/);
    assert.equal(on(w.chip('Trail', 'Speed Trail')), true);

    // Several slots tapped quickly: each one that was not saved says so.
    w.hold.on = true;
    w.hub.fail('loadout.equip', { error: 'rate_limited' });
    w.chip('Trail', 'Nothing').dispatch('click');
    w.chip('Title', 'Nothing').dispatch('click');
    w.hold.on = false;
    for (const go of w.hold.queue.splice(0)) go();
    await settle();
    for (const slot of ['Trail', 'Title']) assert.match(w.slotText(slot), /so this one was not saved/, slot);
    assert.deepEqual([on(w.chip('Trail', 'Speed Trail')), on(w.chip('Title', 'Duelist'))], [true, true]);
    w.chip('Trail', 'Nothing').dispatch('click');
    await settle();
    assert.equal(w.slotText('Trail').includes('not saved'), false);
    assert.equal(w.slotText('Title').includes('not saved'), true, 'a tap on one slot leaves what is said about another');
    w.chip('Trail', 'Speed Trail').dispatch('click');
    await settle();

    // The answer was lost, or came with nothing in it: the hub did it. The panel asks what is stored.
    for (const how of ['lost', 'empty']) {
      if (how === 'empty') {
        w.chip('Trail', 'Speed Trail').dispatch('click');
        await settle();
      }
      const reads = w.gets();
      if (how === 'lost') w.hub.fail('loadout.equip', 'lost_answer');
      else w.empty.on = true;
      w.chip('Trail', 'Nothing').dispatch('click');
      await settle();
      w.empty.on = false;
      assert.equal(w.gets(), reads + 1, how);
      assert.equal(on(w.chip('Trail', 'Nothing')), true, how);
      assert.match(w.slotText('Trail'), /^Nothing, as you chose\. \| The hub did not answer, so this change may not be saved\.$/, how);
    }
  }

  // ---------- What is said belongs to one slot, and to its last change
  {
    const w = await world({ give: ['racer_racing_stripes', 'hpos_speed_trail'] });
    await w.open();
    const said = (): string[] => w.root.findAll('items-notice').filter((node) => !node.hidden).map((node) => node.textContent);
    /** Taps while the answers are held back, then lets them all in. */
    const quickly = async (...taps: [slot: string, name: string][]): Promise<void> => {
      w.hold.on = true;
      for (const [slot, name] of taps) w.chip(slot, name).dispatch('click');
      w.hold.on = false;
      for (const go of w.hold.queue.splice(0)) go();
      await settle();
    };

    w.hub.fail('loadout.equip', { error: 'rate_limited' });
    w.chip('Trail', 'Speed Trail').dispatch('click');
    await settle();
    assert.equal(said().length, 1);
    await w.target('HPOS10I');
    w.chip('Feet', 'Racing Stripes').dispatch('click');
    await settle();
    assert.equal(on(w.chip('Feet', 'Racing Stripes')), true);
    assert.deepEqual(said(), [], "the plaza's refusal is not over the shoes that were saved");
    await w.target('Plaza');
    assert.equal(said().length, 1, 'it waits where it belongs');

    // The first tap is refused, the second is saved: nothing is left to say.
    /** Another device changes the same row, so the next tap here is refused. */
    const later = async (): Promise<void> => {
      const answer = await w.hub.plaza('ann').rpc<EquipResponse>('loadout.equip', { v: 1, target: 'hub', slot: 'held', itemId: null, seq: Math.max(START, w.store.row('hub')?.seq ?? 0) + 9_000 });
      assert.equal(answer.ok, true);
    };
    await later();
    await quickly(['Trail', 'Speed Trail'], ['Trail', 'Nothing']);
    assert.equal(on(w.chip('Trail', 'Nothing')), true);
    assert.deepEqual(said(), []);
    // Both are refused, for two reasons: the last one counts.
    await later();
    w.hold.on = true;
    w.chip('Trail', 'Speed Trail').dispatch('click');
    await settle();
    w.hub.fail('loadout.equip', { error: 'rate_limited' });
    w.chip('Trail', 'Nothing').dispatch('click');
    w.hold.on = false;
    for (const go of w.hold.queue.splice(0)) go();
    await settle();
    assert.deepEqual([said().length, /too many changes at once/.test(said()[0] ?? '')], [1, true]);

    // Leaving the tab ends what was read. A refusal that comes after that is there on the way back.
    w.close();
    await w.open();
    assert.deepEqual(said(), []);
    w.hold.on = true;
    w.hub.fail('loadout.equip', { error: 'rate_limited' });
    w.chip('Trail', 'Speed Trail').dispatch('click');
    await settle();
    w.close();
    w.hold.on = false;
    for (const go of w.hold.queue.splice(0)) go();
    await settle();
    await w.open();
    assert.equal(said().length, 1);
    // The same for one that came while another place was on screen.
    w.close();
    await w.open();
    assert.deepEqual(said(), []);
    w.hold.on = true;
    w.hub.fail('loadout.equip', { error: 'rate_limited' });
    w.chip('Trail', 'Speed Trail').dispatch('click');
    await settle();
    await w.target('HPOS10I');
    w.hold.on = false;
    for (const go of w.hold.queue.splice(0)) go();
    await settle();
    assert.deepEqual(said(), []);
    w.close();
    await w.open();
    await w.target('Plaza');
    assert.equal(said().length, 1);
  }
  // The item is gone, and with it the only slot it fits: the message stands at the top.
  {
    let gone = false;
    const w = await world({ give: ['racer_racing_stripes'], answer: (answer) => { if (gone) answer.items = answer.items.filter((item) => item.id !== 'racer_racing_stripes'); } });
    await w.open();
    await w.target('HPOS10I');
    gone = true;
    w.hub.fail('loadout.equip', 'timeout');
    w.chip('Feet', 'Racing Stripes').dispatch('click');
    await settle();
    assert.equal(targets(w).includes('HPOS10I'), false);
    const top = w.root.children.find((node) => node.classList.contains('items-notice'))!;
    assert.deepEqual([top.hidden, top.textContent], [false, 'The hub did not answer, so this change may not be saved.']);
    w.close();
    await w.open();
    assert.equal(top.hidden, true, 'read once');
  }
  // Two such messages: only the first is on screen, so only that one goes when the tab is left.
  {
    let gone = false;
    const w = await world({ give: ['racer_racing_stripes'], answer: (answer) => { if (gone) answer.items = answer.items.filter((item) => item.id !== 'racer_racing_stripes'); } });
    await w.open();
    await w.hub.plaza('ann').rpc('loadout.equip', { v: 1, target: 'hpos10i', slot: 'feet', itemId: null, seq: START + 3_600_000 });
    await w.target('HPOS10I');
    w.hold.on = true;
    w.chip('Feet', 'Racing Stripes').dispatch('click');
    await settle();
    await w.target('NOBU: Saviour Dog');
    w.hub.fail('loadout.equip', 'timeout');
    w.chip('Raft', 'Racing Stripes').dispatch('click');
    gone = true;
    w.hold.on = false;
    for (const go of w.hold.queue.splice(0)) go();
    await settle();
    const top = w.root.children.find((node) => node.classList.contains('items-notice'))!;
    assert.match(top.textContent, /^This was changed on another screen/);
    w.close();
    await w.open();
    assert.deepEqual([top.hidden, top.textContent], [false, 'The hub did not answer, so this change may not be saved.']);
    w.close();
    await w.open();
    assert.equal(top.hidden, true);
  }

  // ---------- Quick taps, and answers in the wrong order
  {
    const w = await world({ give: ['marina_anchor', 'racer_racing_stripes', 'hpos_speed_trail', 'fighter_duelist_title'] });
    await w.open();
    await w.target('NOBU: Saviour Dog');
    const anchor = w.chip('Raft', 'Marina Anchor');
    const stripes = w.chip('Raft', 'Racing Stripes');
    w.hold.on = true;
    anchor.dispatch('click');
    stripes.dispatch('click');
    w.chip('Trail', 'Speed Trail').dispatch('click');
    await settle();
    assert.equal(w.hub.calls('loadout.equip').length, 1, 'one at a time');
    assert.equal(on(w.chip('Raft', 'Racing Stripes')), true, 'the last tap shows while it is saved');
    w.hold.queue.shift()!();
    await settle();
    assert.equal(on(stripes), true, 'the first answer does not bring the first tap back');
    assert.equal(w.chip('Raft', 'Racing Stripes'), stripes, 'the button under the finger stays the same one');
    while (w.hold.queue.length) { w.hold.queue.shift()!(); await settle(); }
    w.hold.on = false;
    const stored = await w.hub.plaza('ann').rpc<Inventory>('inventory.get', { v: 1 });
    assert.deepEqual(stored.worn.games!.find((row) => row.target === 'nobu')!.slots, { raft: 'racer_racing_stripes', trail: 'hpos_speed_trail' });
    assert.deepEqual(w.store.row('nobu')!.slots, stored.worn.games!.find((row) => row.target === 'nobu')!.slots);
    assert.equal(on(w.chip('Raft', 'Racing Stripes')), true);
    assert.equal(on(w.chip('Trail', 'Speed Trail')), true);

    // A read that started before a change does not undo it.
    w.hold.on = true;
    w.close();
    w.wait(10_000);
    await w.open();
    const [oldRead] = w.hold.queue.splice(0);
    w.chip('Raft', 'Nothing').dispatch('click');
    await settle();
    w.hold.queue.shift()!();
    await settle();
    assert.equal(on(w.chip('Raft', 'Nothing')), true);
    oldRead!();
    await settle();
    assert.equal(on(w.chip('Raft', 'Nothing')), true, 'the older read has no say over the newer row');

    // Two reads: the first one comes in last, with less in it.
    w.close();
    w.wait(10_000);
    await w.open();
    w.hub.player().give('pet_scrapjaw');
    w.close();
    w.wait(10_000);
    await w.open();
    const [first, second] = w.hold.queue.splice(0);
    second!();
    await settle();
    showAll(w);
    assert.ok(names(w, 'items-owned').includes('Scrapjaw'));
    first!();
    await settle();
    assert.ok(names(w, 'items-owned').includes('Scrapjaw'), 'the late, older answer is dropped');

    // A change whose answer is slow, while another screen stores something newer and a read brings that. The read
    // waits for the change, but not for ever: then the answers come in the other order.
    for (const verySlow of [false, true]) {
      w.chip('Raft', 'Marina Anchor').dispatch('click');
      await settle();
      const [slow, ...more] = w.hold.queue.splice(0);
      assert.equal(more.length, 0);
      await w.hub.plaza('ann').rpc('loadout.equip', { v: 1, target: 'nobu', slot: 'raft', itemId: 'racer_racing_stripes', seq: START + (verySlow ? 7_200_000 : 3_600_000) });
      w.close();
      w.wait(10_000);
      if (verySlow) mock.timers.enable({ apis: ['setTimeout'] });
      try {
        await w.open();
        assert.equal(w.hold.queue.length, 0, 'the read waits for the change');
        if (verySlow) mock.timers.tick(5_000);
        else slow!();
        await settle();
        assert.equal(w.hold.queue.length, 1, 'now it asks');
        w.hold.queue.shift()!();
        await settle();
        slow!();
        await settle();
        assert.equal(on(w.chip('Raft', 'Racing Stripes')), true, 'the newer row stays');
        assert.equal(w.store.loading, false);
      } finally {
        mock.timers.reset();
      }
    }
  }

  // ---------- Another account
  {
    const w = await world({ give: ['tinubu_crown', 'fighter_duelist_title', 'hpos_speed_trail'] });
    await w.open();
    showAll(w);
    w.chip('Title', 'Duelist').dispatch('click');
    await settle();
    // A read is on its way, and then a change.
    w.hold.on = true;
    w.close();
    w.wait(10_000);
    await w.open();
    w.chip('Trail', 'Speed Trail').dispatch('click');
    await settle();
    const late = w.hold.queue.splice(0);
    assert.equal(late.length, 2);
    w.hold.on = false;
    // The tab is open while the account changes.
    await w.as('bob');
    showAll(w);
    assert.equal(names(w, 'items-owned').includes("Archmage's Crown"), false);
    assert.equal(w.root.findAll('items-slot').some((row) => row.getAttribute('aria-label') === 'Title'), false);
    const text = w.root.dump();
    for (const answer of late) answer();
    await settle();
    assert.equal(w.root.dump(), text, 'late answers of the last account change nothing');
    assert.equal(w.hub.calls('loadout.equip').some((call) => call.userId === 'bob'), false);
    // The old answers come in while the new account's own read is still on its way.
    w.hub.player('dan').give('hpos_speed_trail');
    await w.as('ann');
    w.hold.on = true;
    w.close();
    w.wait(10_000);
    await w.open();
    w.chip('Trail', 'Nothing').dispatch('click');
    await settle();
    const [oldRead, change] = w.hold.queue.splice(0);
    await w.as('dan');
    assert.equal(w.root.findAll('pet-card').length, 0, 'the old cards are gone before the new ones are known');
    assert.equal(status(w), 'Loading your items…');
    change!();
    await settle();
    assert.equal(w.store.row('hub'), undefined, 'a change of the last account is not a row of this one');
    oldRead!();
    await settle();
    assert.equal(w.store.inventory, null, 'nor is what it owned');
    assert.equal(w.root.findAll('pet-card').length, 0);
    w.hold.on = false;
    for (const answer of w.hold.queue.splice(0)) answer();
    await settle();
    assert.equal(names(w, 'items-owned').includes("Archmage's Crown"), false);
    assert.equal(w.slotText('Trail'), 'Nothing.');
    // Closed while it changes: nothing of the old account waits in the page.
    w.close();
    w.hub.player('cat').give('fighter_duelist_title');
    await w.as('cat');
    assert.equal(w.root.findAll('pet-card').length, 0);
    // Signed out, or a hub that went away: the tab is as it was before.
    await w.open();
    assert.ok(w.root.findAll('pet-card').length > 0);
    w.store.reset({ supported: false, guest: false });
    assert.equal(w.root.hidden, true);
    assert.equal(w.root.findAll('pet-card').length, 0);
  }

  // ---------- A hub that does not list the games' rows
  {
    const w = await world({ give: ['hpos_speed_trail', 'racer_racing_stripes'], answer: (answer) => { delete answer.worn.games; } });
    await w.open();
    await w.target('NOBU: Saviour Dog');
    assert.equal(w.slotText('Trail'), 'This hub does not say what you chose here before.');
    assert.equal(on(w.chip('Trail', 'Nothing')) || on(w.chip('Trail', 'Speed Trail')), false, 'it does not guess');
    w.chip('Trail', 'Speed Trail').dispatch('click');
    await settle();
    assert.equal(on(w.chip('Trail', 'Speed Trail')), true);
    w.close();
    w.wait(10_000);
    await w.open();
    assert.match(w.slotText('Trail'), /^Chosen here: Speed Trail/, 'what this page has seen is kept');
  }

  // ---------- Titles of other players: one read for all of them
  {
    const w = await world({ give: ['genesis_shard'], answer: (answer) => {
      answer.catalog?.push({ ...answer.catalog.find((def) => def.id === 'fighter_duelist_title')!, id: 'late_night_title', name: 'Night Owl', mature: true });
    } });
    let repaints = 0;
    w.store.onChange(() => { repaints += 1; });
    assert.equal(w.store.titleName('fighter_duelist_title'), null, 'not known yet, and never the id');
    for (let i = 0; i < 50; i += 1) w.store.titleName('fighter_duelist_title');
    await settle();
    assert.equal(w.gets(), 1);
    assert.ok(repaints > 0, 'the name tags are told');
    assert.equal(w.store.titleName('fighter_duelist_title'), 'Duelist');
    assert.equal(w.store.titleName('late_night_title'), null, 'an 18+ title needs the yes of the one who looks');
    for (let i = 0; i < 50; i += 1) {
      assert.equal(w.store.titleName('title_nobody_knows'), null);
      w.wait(10_000);
      await settle();
    }
    assert.equal(w.gets(), 2, 'a title the catalog does not have is asked for once');
    await w.open();
    const down = await world();
    down.hub.fail('inventory.get', 'offline', 100);
    for (let i = 0; i < 60; i += 1) {
      assert.equal(down.store.titleName('fighter_duelist_title'), null);
      down.wait(1_000);
      await settle();
    }
    assert.ok(down.gets() <= 1, 'a hub that is down is asked at most once a minute');

    const label = doc.createElement('div');
    const tag = label as unknown as HTMLElement;
    paintNameTag(tag, 'Bob', '<i>Duelist</i>');
    assert.deepEqual(label.findAll('remote-title').map((node) => node.textContent), ['<i>Duelist</i>']);
    paintNameTag(tag, 'Bob', null);
    assert.equal(label.textContent, 'Bob');
    assert.equal(label.children.length, 0);
  }

  // ---------- A recovery code moves the page to another guest while a change waits for the token
  {
    const sent: string[] = [];
    const session = {
      userId: 'guest-1',
      client: { rpc: async <T>(id: string, _body: object, { token }: { token: string }): Promise<T> => { sent.push(`${id} ${token}`); return {} as T; } },
    };
    let hand: (token: string) => void = () => undefined;
    const call = createItemsCall(() => Promise.resolve(session), () => new Promise<string>((done) => { hand = done; }));
    const kept = call('loadout.equip', {});
    await settle();
    hand('token-1');
    await kept;
    const late = call('loadout.equip', {});
    await settle();
    session.userId = 'guest-2';
    hand('token-2');
    await assert.rejects(late, (error: { code?: string }) => error.code === 'no_session');
    assert.deepEqual(sent, ['loadout.equip token-1']);
    await assert.rejects(createItemsCall(() => null, async () => '')('inventory.get', {}), /no hub session/);
  }

  // ---------- Fingers
  assert.match(readFileSync(new URL('../src/items-panel.css', import.meta.url), 'utf8'), /\.items-panel button \{\s*min-width: 44px;\s*min-height: 44px;/);

  console.log('items panel ok');
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
