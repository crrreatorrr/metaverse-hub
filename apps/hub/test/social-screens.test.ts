// Friends, parties and travelling together in the plaza (apps/hub/src/social), against the SDK's own mock
// hub. Two to four plaza pages run side by side, each with a small page of its own: `document` is
// whichever page the running code belongs to. The clock only moves when a test moves it.
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { registerHooks } from 'node:module';
import { createHubSdk, type GameId, type SocialTimers } from '@metaverse/hub-sdk';
import { createMockHub, type MockHub, type MockHubOptions } from '@metaverse/hub-sdk/mock';
import type { SocialHost } from '../src/social/types';

// Node cannot load the stylesheet that the module imports.
registerHooks({
  load: (url, context, next) => (url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context)),
});

// ---------- A small page

type Listener = (event: Record<string, unknown>) => void;

class Target {
  private readonly heard = new Map<string, Set<Listener>>();
  addEventListener(type: string, run: Listener): void {
    if (!this.heard.has(type)) this.heard.set(type, new Set());
    this.heard.get(type)!.add(run);
  }
  removeEventListener(type: string, run: Listener): void {
    this.heard.get(type)?.delete(run);
  }
  emit(type: string, event: Record<string, unknown> = {}): void {
    for (const run of [...(this.heard.get(type) ?? [])]) run({ type, target: this, preventDefault() {}, ...event });
  }
  get listening(): number {
    return [...this.heard.values()].reduce((sum, all) => sum + all.size, 0);
  }
}

class El extends Target {
  childNodes: El[] = [];
  parentNode: El | null = null;
  className = '';
  id = '';
  hidden = false;
  value = '';
  type = '';
  tabIndex = 0;
  scrollTop = 0;
  readonly dataset: Record<string, string> = {};
  readonly style = { setProperty() {} };
  private words = '';
  private readonly attributes = new Map<string, string>();
  readonly classList = {
    add: (...names: string[]) => void (this.className = [...new Set([...this.classes, ...names])].join(' ')),
    remove: (...names: string[]) => void (this.className = this.classes.filter((name) => !names.includes(name)).join(' ')),
    toggle: (name: string, on: boolean) => (on ? this.classList.add(name) : this.classList.remove(name)),
    contains: (name: string) => this.classes.includes(name),
  };
  constructor(readonly tagName: string, readonly page: Page) {
    super();
  }
  private get classes(): string[] {
    return this.className.split(/\s+/).filter(Boolean);
  }
  get children(): El[] { return this.childNodes; }
  get firstElementChild(): El | null { return this.childNodes[0] ?? null; }
  get parentElement(): El | null { return this.parentNode; }
  get nextSibling(): El | null {
    const all = this.parentNode?.childNodes ?? [];
    return all[all.indexOf(this) + 1] ?? null;
  }
  get isConnected(): boolean {
    return this === this.page.app || (this.parentNode?.isConnected ?? false);
  }
  get textContent(): string {
    return this.words + this.childNodes.map((child) => child.textContent).join('');
  }
  set textContent(text: string) {
    this.replaceChildren();
    this.words = text;
  }
  set innerHTML(_: string) {
    throw new Error('The social screens never write HTML');
  }
  setAttribute(name: string, value: string): void { this.attributes.set(name, value); }
  getAttribute(name: string): string | null { return this.attributes.get(name) ?? null; }
  removeAttribute(name: string): void { this.attributes.delete(name); }
  contains(node: El | null): boolean {
    for (let at = node; at; at = at.parentNode) if (at === this) return true;
    return false;
  }
  insertBefore(node: El, next: El | null): void {
    node.remove();
    node.parentNode = this;
    this.childNodes.splice(next ? this.childNodes.indexOf(next) : this.childNodes.length, 0, node);
  }
  append(...nodes: El[]): void { for (const node of nodes) this.insertBefore(node, null); }
  prepend(...nodes: El[]): void { for (const node of nodes.reverse()) this.insertBefore(node, this.childNodes[0] ?? null); }
  remove(): void {
    if (!this.parentNode) return;
    // As in a browser: what leaves the page loses the focus.
    if (this.contains(this.page.document.activeElement)) this.page.document.activeElement = null;
    this.parentNode.childNodes = this.parentNode.childNodes.filter((child) => child !== this);
    this.parentNode = null;
  }
  replaceChildren(...nodes: El[]): void {
    this.words = '';
    for (const child of [...this.childNodes]) child.remove();
    this.append(...nodes);
  }
  all(match: (node: El) => boolean): El[] {
    return this.childNodes.flatMap((child) => [...(match(child) ? [child] : []), ...child.all(match)]);
  }
  querySelectorAll(selector: string): El[] {
    if (selector === '[data-key]') return this.all((node) => node.dataset.key !== undefined);
    return this.all((node) => (selector.startsWith('#') ? node.id === selector.slice(1) : node.classList.contains(selector.slice(1))));
  }
  querySelector(selector: string): El | null { return this.querySelectorAll(selector)[0] ?? null; }
  focus(): void { if (this.isConnected) this.page.document.activeElement = this; }
  blur(): void { if (this.page.document.activeElement === this) this.page.document.activeElement = null; }
  get shown(): boolean { return this.isConnected && !this.hidden && (this === this.page.app || this.parentNode!.shown); }
}

class PageDocument extends Target {
  activeElement: El | null = null;
  visibilityState = 'visible';
  constructor(private readonly page: () => Page) { super(); }
  createElement(tag: string): El {
    this.page().made += 1;
    return new El(tag, this.page());
  }
  querySelector(selector: string): El | null { return selector === '#hud' ? this.page().hud : null; }
}

class Page {
  made = 0;
  /** What has the focus got it from the mouse. */
  clicked = false;
  readonly window = Object.assign(new Target(), { setTimeout: () => 0, clearTimeout() {} });
  readonly document: PageDocument = new PageDocument(() => this);
  readonly app: El = new El('div', this);
  readonly hud: El = new El('div', this);
  constructor() {
    const actions = new El('div', this);
    const account = new El('button', this);
    const foot = new El('footer', this);
    account.id = 'account-toggle';
    foot.className = 'menu-foot';
    actions.append(account);
    this.hud.append(actions);
    this.app.append(this.hud, foot);
  }
}

const inPage = new AsyncLocalStorage<Page>();
const global = (name: string, get: () => unknown): void => void Object.defineProperty(globalThis, name, { configurable: true, get });
global('document', () => inPage.getStore()!.document);
global('window', () => inPage.getStore()!.window);
global('HTMLElement', () => El);
/** What one browser keeps. Every world starts with a new one. */
const kept = new Map<string, string>();
global('localStorage', () => ({
  getItem: (key: string) => kept.get(key) ?? null,
  setItem: (key: string, value: string) => void kept.set(key, value),
  removeItem: (key: string) => void kept.delete(key),
}));

const { createChat } = await import('../src/chat');
const { createLink } = await import('../src/social/link');
const { createSocialScreens } = await import('../src/social/social');
const { tripFields } = await import('../src/social/types');
const { PAD } = await import('../src/core/gamepad');

// ---------- Time

const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) await new Promise((done) => setImmediate(done));
};

function handClock() {
  interface Timer { at: number; run: () => void }
  let now = 1_800_000_000_000;
  let timers: Timer[] = [];
  const clock = {
    now: () => now,
    pending: () => timers.length,
    timers: {
      now: () => now,
      set(run: () => void, ms: number): Timer {
        const timer = { at: now + ms, run: AsyncLocalStorage.bind(run) };
        timers.push(timer);
        return timer;
      },
      clear: (timer: unknown) => void (timers = timers.filter((one) => one !== timer)),
    } satisfies SocialTimers,
    /** The computer's clock is set, or time went by without the page: no timer ran for it. */
    jump(ms: number): void {
      now += ms;
      for (const timer of timers) timer.at += ms;
    },
    async pass(ms: number): Promise<void> {
      const end = now + ms;
      for (;;) {
        await settle();
        const next = timers.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        clock.timers.clear(next);
        now = Math.max(now, next.at);
        next.run();
      }
      now = end;
      await settle();
    },
  };
  return clock;
}

// ---------- A plaza with players

const COOP: GameId = 'sproto-coop-battle';
const FIGHTER: GameId = 'sproto-fighter';
const SOLO: GameId = 'hpos10i';
const ADULT: GameId = 'peoples-bitcoin';

interface Tab {
  page: Page;
  screens: ReturnType<typeof createSocialScreens>;
  /** What `portal.enter` was asked, by this tab. */
  launches: { game: string; travel?: string; confirm?: boolean }[];
  saidMature: number;
  /** The tab is on its way to this game. */
  left: string | null;
  /** The game this tab has just come from. */
  from: GameId | null;
  said: string[];
  asked: { question: string; detail: string }[];
  /** The answer to the next yes / no question. */
  yes: boolean;
  /** The second press of a double tap says yes to the next question, the moment it opens. */
  hasty: boolean;
  signIns: number;
  busy: boolean;
  /** The menu or the Account panel is open. */
  window: boolean;
  blocked: ReadonlySet<string>;
  press: Parameters<SocialHost['chat']['onSpeaker']>[0];
  /** The plaza's chat box, as shell.ts makes it. */
  chat: ReturnType<typeof createChat>;
  /** A key in the chat's field. */
  chatKey(key: string, more?: { repeat?: boolean }): void;
  /** Runs in this page. */
  do<T>(run: () => T): T;
  buttons(root?: El): string[];
  has(words: string): boolean;
  /** A press half a second after the last one, or `quick`: the second of a double tap. */
  click(words: string, quick?: boolean): Promise<void>;
  key(code: string, target?: El | null, repeat?: boolean): boolean;
  /** A press on the controller. True when the social screens took it. */
  pad(button: number): boolean;
  /** Keeps the hub's answers to this call from the page until the function that comes back is run. */
  hold(rpc: string): () => Promise<void>;
  /** Changes an answer of the hub on its way to the page, for what the mock hub does not do. */
  edit: ((rpc: string, answer: unknown) => unknown) | null;
  look(visible: boolean): Promise<void>;
  /** Lets the answers go that `tab` held back from the start. */
  release: (() => Promise<void>) | null;
  text(name: string): string;
  shown(name: string): boolean;
}

function world(options: MockHubOptions = {}) {
  const clock = handClock();
  kept.clear();
  const hub: MockHub = createMockHub({ player: { id: 'ann', name: 'Ann' }, ...options, now: clock.now });
  for (const id of ['bob', 'cat', 'dan']) hub.player(id).name = id[0]!.toUpperCase() + id.slice(1);

  async function tab(id: string, more: { visible?: boolean; shard?: string; place?: boolean; hold?: string; from?: GameId } = {}): Promise<Tab> {
    const page = new Page();
    if (more.visible === false) page.document.visibilityState = 'hidden';
    const plaza = hub.plaza(id);
    const inside = <T>(run: () => T): T => inPage.run(page, run);
    const held = new Map<string, Promise<void>>();
    const one: Tab = {
      page, launches: [], saidMature: 0, left: null, from: more.from ?? null, said: [], asked: [], yes: true, hasty: false, signIns: 0, busy: false, window: false, blocked: new Set(), press: null, edit: null, release: null,
      screens: null as never,
      chat: inside(() => createChat({ name: () => id, onOpen() {}, onClose() {}, onEscape: () => one.screens.answerTrip() })),
      chatKey: (key, more = {}) => inside(() => page.hud.querySelector('.chat-field')!.emit('keydown', { key, stopPropagation() {}, ...more })),
      do: inside,
      buttons: (root = page.app) => root.all((node) => (node.tagName === 'button') && node.shown).map((node) => node.textContent.replace(/Esc$/, '')),
      has: (words) => one.buttons().includes(words),
      async click(words, quick = false) {
        if (!quick) clock.jump(500);
        const found = page.app.all((node) => node.tagName === 'button' && node.shown && (node.textContent.replace(/Esc$/, '') === words || node.getAttribute('aria-label') === words));
        assert.ok(found.length > 0, `no button "${words}" in: ${one.buttons().join(' | ')}`);
        inside(() => {
          found[0]!.focus();
          if (found[0]!.type === 'submit') found[0]!.parentNode!.emit('submit');
          else found[0]!.emit('click');
        });
        await settle();
        await hub.realtime.flush();
        await settle();
      },
      key: (code, target = page.document.activeElement, repeat = false) => inside(() => one.screens.handleKey({ code, key: code, repeat, target, preventDefault() {} } as unknown as KeyboardEvent)),
      pad: (button) => inside(() => one.screens.pad({ nav: null, pressed: (pressed) => pressed === button })),
      hold(rpc) {
        let open = (): void => {};
        held.set(rpc, new Promise((done) => { open = done; }));
        return async () => {
          held.delete(rpc);
          open();
          await settle();
        };
      },
      async look(visible) {
        page.document.visibilityState = visible ? 'visible' : 'hidden';
        inside(() => page.document.emit('visibilitychange'));
        await settle();
      },
      text: (name) => page.app.querySelectorAll(`.${name}`).filter((node) => node.shown).map((node) => node.textContent).join(' / '),
      shown: (name) => page.app.querySelectorAll(`.${name}`).some((node) => node.shown),
    };
    const answers = more.hold ? one.hold(more.hold) : null;
    // Only what the social screens make counts.
    page.made = 0;
    one.screens = inside(() => createSocialScreens({
      app: page.app as never,
      hud: page.hud as never,
      chat: {
        get open() { return one.chat.open; },
        setBlocked: (ids) => { one.blocked = ids; },
        onSpeaker: (run) => { one.press = run; },
        system: (words) => { one.said.push(words); },
      },
      async confirm(question, detail) {
        one.asked.push({ question, detail });
        if (one.hasty) {
          one.hasty = false;
          return true;
        }
        clock.jump(500);
        return one.yes;
      },
      saidMature() { one.saidMature += 1; },
      // As shell.ts does it, up to the page's address.
      async launch(trip) {
        const body = { game: trip.game, ranked: false, ...tripFields(trip) };
        one.launches.push(body);
        try {
          await plaza.rpc('portal.enter', body);
          one.left = trip.game;
          return null;
        } catch (error) {
          return error;
        }
      },
      justLeft: (game) => one.from === game,
      busy: () => one.busy,
      windowOpen: () => one.window || one.chat.open,
      clicked: () => page.clicked,
      clearScreen() {},
      releasePointer() {},
      padFocus: { move() {}, activate() {}, clear() {} },
      usingPad: () => false,
      timers: clock.timers,
    }));
    const profile = await plaza.rpc<object>('profile.get');
    const player = hub.player(id);
    const socket = hub.realtime.connect({ userId: id });
    await socket.connect();
    const opened = inside(() => one.screens.open({
      userId: id,
      username: player.guest ? null : player.name,
      profile,
      async rpc<T>(rpc: string, body: object) {
        const answer = plaza.rpc<T>(rpc, body);
        const wait = held.get(rpc);
        if (wait) await Promise.allSettled([answer, wait]);
        return one.edit ? (one.edit(rpc, await answer) as T) : answer;
      },
      signIn: () => { one.signIns += 1; },
    }));
    let known = false;
    void opened.then(() => { known = true; });
    // The first list is asked for at once. The plaza waits a second for it and for the party, and no longer.
    await clock.pass(0);
    if (!known) await clock.pass(999);
    if (!known) await clock.pass(1);
    await opened;
    one.release = answers;
    if (more.place !== false) {
      inside(() => {
        one.screens.placed(more.shard ?? `shard-${id}`);
        one.screens.connected({ onNotification: (cb) => socket.onNotification((note) => inside(() => cb(note))) });
      });
    }
    await settle();
    return one;
  }

  async function pass(ms: number): Promise<void> {
    for (let left = ms; left > 0; left -= 1000) {
      await clock.pass(Math.min(1000, left));
      hub.advance(0);
      await hub.realtime.flush();
      await settle();
    }
  }

  return { hub, clock, tab, pass };
}

/** These players in one party, the first of them its leader, on their own pages. */
async function party(ids: string[], options: MockHubOptions = {}) {
  const w = world(options);
  const pages: Tab[] = [];
  for (const id of ids) pages.push(await w.tab(id));
  for (const [i, id] of ids.entries()) {
    if (i === 0) continue;
    w.hub.player(ids[0]).befriend(id);
    await w.hub.plaza(ids[0]).social.party.invite(id);
    await w.hub.realtime.flush();
    await settle();
    await pages[i]!.click('Accept');
  }
  await w.hub.realtime.flush();
  await settle();
  const start = async (game: GameId, members?: string[]): Promise<string> => {
    const view = await w.hub.plaza(ids[0]).social.party.travel(game, members ? { members } : undefined);
    await w.hub.realtime.flush();
    await settle();
    return view.travel!.travelId;
  };
  const seat = async (id: string): Promise<string | undefined> => (await w.hub.plaza(ids[0]).social.party.get())?.travel?.seats.find((one) => one.userId === id)?.state;
  return { ...w, pages, start, seat };
}

/** Lets the time go by until this is so. It fails after five minutes. */
async function until(pass: (ms: number) => Promise<void>, so: () => boolean): Promise<void> {
  for (let i = 0; i < 300 && !so(); i += 1) await pass(1000);
  assert.ok(so(), String(so));
}

// ---------- Features off (§4): no element, no call, no timer

// Parties need friends: a hub with their switch alone offers neither.
for (const features of [[], ['identity.v1'], ['party.v1']] as MockHubOptions['features'][]) {
  const w = world({ features });
  const ann = await w.tab('ann');
  await w.pass(120_000);
  assert.deepEqual(w.hub.calls().map((call) => call.rpc), ['profile.get'], 'the hub hears nothing about friends');
  assert.equal(ann.page.made, 0, 'no element is made');
  assert.equal(w.clock.pending(), 0, 'no heartbeat');
  assert.equal(ann.page.document.listening + ann.page.window.listening, 0);
  assert.equal(ann.press, null, 'names in the chat do nothing');
  assert.deepEqual([ann.key('KeyP'), ann.key('Escape'), ann.screens.panelOpen, ann.screens.leaderShard()], [false, false, false, undefined]);
}
{
  // Friends without parties: nothing about parties is shown or asked.
  const w = world({ features: ['friends.v1'] });
  w.hub.player('ann').befriend('bob');
  const ann = await w.tab('ann');
  await ann.click('Friends and party');
  assert.ok(ann.has('Settings') && !ann.has('Party') && !ann.has('Invite'));
  assert.equal(w.hub.calls().filter((call) => call.rpc.startsWith('party.')).length, 0);
}

// ---------- The heartbeat: from the start, again when the shard changes, over at sign-out

{
  const w = world();
  const ann = await w.tab('ann', { place: false });
  const beats = (): unknown[] => w.hub.calls('social.beat').map((call) => call.body.shard);
  assert.deepEqual(beats(), [undefined], 'before the plaza has a place for the player');
  await w.pass(50_000);
  assert.deepEqual(beats(), [undefined, undefined]);
  ann.do(() => ann.screens.placed('m-1'));
  await settle();
  assert.deepEqual(beats().slice(2), ['m-1']);
  await w.pass(45_000);
  assert.deepEqual(beats().slice(2), ['m-1', 'm-1']);
  ann.do(() => ann.screens.placed('m-2'));
  await settle();
  assert.deepEqual(beats().slice(2), ['m-1', 'm-1', 'm-2'], 'the new shard is told at once');
  ann.do(() => ann.screens.close());
  await w.pass(200_000);
  assert.equal(beats().length, 5, 'signed out: silent');
  assert.equal(ann.page.app.querySelectorAll('.social-panel').length + ann.page.app.querySelectorAll('.social-btn').length, 0);
  assert.equal(ann.page.document.listening + ann.page.window.listening, 0);
}

{
  // A member whose socket never connects is still here.
  const { hub, pages: [, bob], tab, pass } = await party(['ann', 'bob']);
  bob!.do(() => bob!.screens.close());
  await tab('bob', { place: false });
  await pass(200_000);
  const view = await hub.plaza('ann').social.party.get();
  assert.equal(view?.members.find((one) => one.userId === 'bob')?.state, 'here', 'no socket, but the page is open');
}

// ---------- Friends: ask, accept, remove, block, report, settings

{
  const w = world();
  const ann = await w.tab('ann');
  const bob = await w.tab('bob');
  await ann.click('Friends and party');
  await w.pass(1000);
  const field = ann.page.app.querySelector('.social-field')!;
  field.value = 'Nobody';
  await ann.click('Add');
  assert.match(ann.text('social-note'), /No player has that name/);
  assert.equal(field.value, 'Nobody', 'a name with a mistake can be corrected');
  field.value = ' Bob ';
  await ann.click('Add');
  assert.equal(ann.text('social-note'), 'Request sent to Bob.');
  assert.equal(field.value, '');

  // A name that is code stays a name.
  w.hub.player('eve').name = '<img src=x onerror=alert(1)>';
  await w.hub.plaza('eve').social.friends.add({ userId: 'bob' });
  await w.pass(35_000);
  assert.equal(bob.text('social-badge'), '2', 'the button counts the requests');
  await bob.click('Friends and party, 2 new');
  await w.pass(6000);
  assert.ok(bob.text('social-body').includes('<img src=x onerror=alert(1)>'));
  await bob.click('Say no: <img src=x onerror=alert(1)>');
  await bob.click('Accept: Ann');
  assert.equal(bob.text('social-note'), 'You and Ann are friends now.');
  await w.pass(6000);
  assert.match(ann.text('social-body'), /Friends \(1\)BobIn the plaza/);
  assert.match(bob.text('social-body'), /AnnIn the plaza/);

  // One read on opening, and then every 30 seconds.
  const reads = (): number => w.hub.calls('friends.list').filter((call) => call.userId === 'ann').length;
  const before = reads();
  await w.pass(90_000);
  assert.equal(reads() - before, 3);

  // A player from the chat: ask, block, report.
  await ann.click('Close');
  ann.do(() => ann.press!('cat', 'Cat', { messageId: 'm7', channelId: 'hub.1' }));
  assert.deepEqual(['Add friend', 'Block', 'Report'].map((words) => ann.has(words)), [true, true, true]);
  await ann.click('Report: Cat');
  await ann.click('Send report');
  assert.equal(ann.text('social-note'), 'Pick a reason first.');
  assert.equal(w.hub.calls('social.report').length, 0);
  await ann.click('Spam');
  ann.page.app.querySelector('.social-story')!.value = ' sells things ';
  await ann.click('Send report');
  assert.equal(ann.text('social-note'), 'Report sent.', 'and nothing more is promised');
  assert.deepEqual(w.hub.calls('social.report')[0]!.body, { userId: 'cat', reason: 'spam', text: 'sells things', messageId: 'm7', channelId: 'hub.1' });
  await ann.click('Block: Cat');
  assert.deepEqual([...ann.blocked], ['cat'], 'the chat hears of the block at once');
  assert.ok(!ann.asked.at(-1)!.detail.includes('party'), 'no party is shared');
  await w.pass(1000);
  await ann.click('Unblock: Cat');
  assert.equal(ann.blocked.size, 0);

  // Esc goes back one step, then closes. The plaza gets no other key meanwhile.
  assert.equal(ann.key('KeyW'), true);
  assert.equal(ann.key('Escape'), true);
  assert.ok(ann.screens.panelOpen);
  ann.key('Escape');
  assert.equal(ann.screens.panelOpen, false);
  assert.deepEqual([ann.key('KeyW'), ann.key('Escape')], [false, false]);
  // The menu has the same button, for a controller, which cannot reach the top bar.
  ann.do(() => ann.page.app.querySelector('.social-menu-btn')!.emit('click'));
  assert.ok(ann.screens.panelOpen);
  ann.key('Escape');
  assert.equal(ann.key('KeyP'), true, 'P opens it');

  // Settings.
  await ann.click('Settings');
  await settle();
  assert.match(ann.text('social-body'), /People in your party always see where you are/);
  assert.equal(ann.buttons().filter((words) => words === 'Nobody').length, 2, 'direct messages do not exist yet, so they are not asked about');
  await ann.click('Nobody');
  assert.deepEqual(w.hub.calls('social.prefs').at(-1)!.body, { set: { presence: 'nobody' } });
  await w.pass(31_000);
  await bob.click('Friends');
  assert.match(bob.text('social-body'), /AnnOffline/);
}
{
  // The blocks of the account hide lines from the first moment on, before the panel was ever open.
  const w = world();
  w.hub.player('ann');
  await w.hub.plaza('ann').social.friends.block('bob');
  const ann = await w.tab('ann');
  await w.pass(1000);
  assert.deepEqual([...ann.blocked], ['bob']);
}
{
  // Opened in the background: the blocks are there as soon as somebody looks.
  const w = world();
  await w.hub.plaza('ann').social.friends.block('bob');
  const reads = (): number => w.hub.calls('friends.list').length;
  const ann = await w.tab('ann', { visible: false });
  await w.pass(10_000);
  assert.equal(reads(), 0, 'nobody looks at a hidden page');
  await ann.look(true);
  await w.pass(100);
  assert.deepEqual([...ann.blocked], ['bob'], 'the blocks are read when the page is shown');
  // Later on, looking again reads nothing without news, and news keep to the 30 seconds.
  await ann.look(false);
  await ann.look(true);
  await w.pass(100);
  assert.equal(reads(), 1);
  await ann.look(false);
  await w.hub.plaza('ann').social.friends.block('cat');
  await w.pass(3000);
  await ann.look(true);
  await w.pass(100);
  assert.equal(reads(), 1, 'at most every 30 seconds with the panel closed');
  await w.pass(27_000);
  assert.equal(reads(), 2);
  assert.deepEqual([...ann.blocked].sort(), ['bob', 'cat']);
}
{
  // The first list fails: again after 2, 4, 8, 16 and then every 30 seconds, news or not.
  const w = world();
  await w.hub.plaza('ann').social.friends.block('bob');
  w.hub.fail('friends.list', { error: 'rpc_failed', status: 500 }, 6);
  const reads = (): number => w.hub.calls('friends.list').length;
  const ann = await w.tab('ann');
  const seen: number[] = [];
  for (const wait of [100, 2000, 4000, 8000, 16_000]) {
    await w.pass(wait);
    seen.push(reads());
  }
  assert.deepEqual(seen, [1, 2, 3, 4, 5], 'the first list is asked for again soon');
  await w.pass(29_000);
  assert.equal(reads(), 5);
  await w.pass(1000);
  assert.equal(reads(), 6);
  assert.equal(ann.blocked.size, 0);
  await w.pass(30_000);
  assert.deepEqual([...ann.blocked], ['bob']);
  await w.pass(120_000);
  assert.equal(reads(), 7, 'with the list here, the closed panel reads no more');
}
{
  // Friends are switched off on the hub at this moment. That is no hub without friends: the list is still asked for.
  const w = world();
  await w.hub.plaza('ann').social.friends.block('bob');
  w.hub.fail('friends.list', { error: 'unsupported' }, 2);
  const ann = await w.tab('ann');
  await w.pass(100);
  assert.equal(w.hub.calls('friends.list').length, 1);
  await w.pass(6000);
  assert.deepEqual([...ann.blocked], ['bob'], 'the lines of blocked players are hidden once it is back');

  // A hub that has no such function is not asked again.
  const v = world();
  v.hub.fail('friends.list', { error: 'unsupported', status: 404 }, 5);
  await v.tab('ann');
  await v.pass(60_000);
  assert.equal(v.hub.calls('friends.list').length, 1);
}
{
  // News while the first list is on its way: that list still says who is blocked.
  const w = world();
  await w.hub.plaza('ann').social.friends.block('bob');
  const reads = (): number => w.hub.calls('friends.list').length;
  const ann = await w.tab('ann', { visible: false });
  const release = ann.hold('friends.list');
  await ann.look(true);
  await w.pass(100);
  await w.hub.plaza('ann').social.friends.block('cat');
  await w.hub.realtime.flush();
  await release();
  assert.deepEqual([...ann.blocked], ['bob'], 'an answer that crossed with news counts until the next one');
  await w.pass(29_000);
  assert.equal(reads(), 1);
  await w.pass(1000);
  assert.deepEqual([...ann.blocked].sort(), ['bob', 'cat'], 'and the news are read');

  // The player's own block is newer than the list on its way.
  ann.do(() => ann.press!('dan', 'Dan', null));
  const second = ann.hold('friends.list');
  await w.pass(5000);
  assert.equal(reads(), 3);
  await ann.click('Block: Dan');
  await second();
  assert.deepEqual([...ann.blocked].sort(), ['bob', 'cat', 'dan'], 'an older list does not take an own block away');
}
{
  // A report that is stored after the player went on: they stay where they are.
  const w = world();
  const ann = await w.tab('ann');
  ann.do(() => ann.press!('cat', 'Cat', null));
  await ann.click('Report: Cat');
  await ann.click('Spam');
  const release = ann.hold('social.report');
  await ann.click('Send report');
  await ann.click('Back');
  await ann.click('Back');
  await ann.click('Settings');
  await release();
  assert.equal(ann.text('social-title'), 'Settings', 'the panel does not jump');
  assert.equal(ann.text('social-note'), 'Report sent.');
}

{
  // The settings do not come: the page says so, and asks again at a press.
  const w = world();
  const ann = await w.tab('ann');
  w.hub.fail('social.prefs', { error: 'rpc_failed', status: 500 });
  await ann.click('Friends and party');
  await ann.click('Settings');
  assert.match(ann.text('social-body'), /The hub is not answering/);
  assert.ok(!ann.text('social-body').includes('Loading'));
  const release = ann.hold('social.prefs');
  await ann.click('Try again');
  assert.match(ann.text('social-body'), /Loading your settings/);
  await release();
  assert.match(ann.text('social-body'), /Who sees where you are/);
  assert.equal(w.hub.calls('social.prefs').length, 2);
}

{
  // Nobody can say yet that the player has blocked nobody.
  const w = world();
  await w.hub.plaza('ann').social.friends.block('bob');
  const late = await w.tab('ann', { hold: 'friends.list' });
  late.key('KeyP');
  await late.click('Settings');
  assert.match(late.text('social-body'), /Looking for the players you blocked…/);
  assert.ok(!late.text('social-body').includes('You have not blocked anybody'));
  // Somebody blocked meanwhile is there at once, and is not all of them.
  late.do(() => late.press!('cat', 'Cat', null));
  await late.click('Block: Cat');
  await late.click('Back');
  await late.click('Settings');
  assert.match(late.text('social-body'), /CatBlocked.*Looking for the players you blocked…/);
  await late.release!();
  assert.match(late.text('social-body'), /BobBlocked/);
  assert.ok(!late.text('social-body').includes('Looking for'));

  // The read fails: the page says why. When it goes through, and there is nobody, that is what it says.
  const other = world();
  other.hub.fail('friends.list', { error: 'rpc_failed', status: 500 }, 2);
  const dan = await other.tab('dan');
  dan.key('KeyP');
  await dan.click('Settings');
  assert.match(dan.text('social-body'), /The hub is not answering/);
  assert.ok(!dan.text('social-body').includes('You have not blocked anybody'));
  await other.pass(35_000);
  assert.match(dan.text('social-body'), /You have not blocked anybody\./);
}

// ---------- Whom the player blocks, before the hub's list is here

{
  const w = world();
  const ann = w.hub.plaza('ann').social.friends;
  await ann.block('bob');
  // A browser that knows nothing: the plaza, and with it the chat's history, waits for the list.
  const first = await w.tab('ann', { place: false });
  assert.deepEqual([...first.blocked], ['bob']);
  first.do(() => first.screens.close());
  // From then on it remembers, also while the list does not come.
  w.hub.fail('friends.list', { error: 'rpc_failed' }, 12);
  const asked = w.clock.now();
  const second = await w.tab('ann', { place: false, hold: 'friends.list' });
  assert.deepEqual([[...second.blocked], w.clock.now() - asked], [['bob'], 0], 'the chat knows it at once, and the plaza does not wait');
  await second.release!();
  await w.pass(20_000);
  assert.deepEqual([...second.blocked], ['bob']);
  // What the player does meanwhile changes one person and keeps the rest.
  for (const [id, name] of [['cat', 'Cat'], ['dan', 'Dan']] as const) {
    second.do(() => second.press!(id, name, null));
    await second.click(`Block: ${name}`);
  }
  assert.deepEqual([...second.blocked], ['bob', 'cat', 'dan']);
  await second.click('Unblock: Dan');
  assert.deepEqual([...second.blocked], ['bob', 'cat']);
  second.do(() => second.screens.close());
  assert.deepEqual([...second.blocked], [], 'signed out');
  const third = await w.tab('ann');
  assert.deepEqual([...third.blocked], ['bob', 'cat']);
  // Another account in this browser has a list of its own.
  assert.deepEqual([...(await w.tab('dan')).blocked], []);
  // The hub's list takes the place of the old one. Unblocked on another device is unblocked here.
  await ann.unblock('bob');
  assert.ok(w.hub.calls('friends.list').length < 13, 'no list has come since');
  await until(w.pass, () => !third.blocked.has('bob'));
  assert.deepEqual([...third.blocked], ['cat']);
}
{
  // The list is slow: a second, and then the plaza goes on. When it comes, it still counts.
  const w = world();
  await w.hub.plaza('ann').social.friends.block('bob');
  const from = w.clock.now();
  const ann = await w.tab('ann', { place: false, hold: 'friends.list' });
  assert.deepEqual([[...ann.blocked], w.clock.now() - from], [[], 1000]);
  await ann.release!();
  assert.deepEqual([...ann.blocked], ['bob']);
}
{
  // Until this browser has had a whole list, one own block is not taken for one: the next visit waits again.
  const w = world();
  w.hub.fail('friends.list', { error: 'rpc_failed' }, 100);
  const ann = await w.tab('ann');
  ann.do(() => ann.press!('cat', 'Cat', null));
  await ann.click('Block: Cat');
  assert.deepEqual([[...ann.blocked], [...kept.keys()]], [['cat'], []]);
}

// ---------- The hub says what became of a request

{
  // They asked at the same moment, and this page has not heard of it.
  const w = world();
  const ann = await w.tab('ann');
  let state: object = { state: 0 };
  ann.edit = (rpc, answer) => (rpc === 'friends.add' ? state : answer);
  const byName = async (name: string): Promise<string> => {
    ann.page.app.querySelector('.social-field')!.value = name;
    await ann.click('Add');
    return ann.text('social-note');
  };
  await ann.click('Friends and party');
  assert.equal(await byName('Bob'), 'You and Bob are friends now.');
  ann.do(() => ann.press!('cat', 'Cat', null));
  await ann.click('Add friend: Cat');
  assert.deepEqual([ann.text('social-note'), ann.has('Remove friend')], ['You and Cat are friends now.', true]);
  state = { state: 1 };
  ann.do(() => ann.press!('dan', 'Dan', null));
  await ann.click('Add friend: Dan');
  assert.deepEqual([ann.text('social-note'), ann.has('Take back request')], ['Request sent to Dan.', true]);
  // A hub that does not say: the list that is here decides, as before.
  state = {};
  w.hub.player('eve').name = 'Eve';
  await ann.click('Back');
  assert.equal(await byName('Eve'), 'Request sent to Eve.');
}

// ---------- Rows stay where they are while the panel is open

{
  const w = world();
  for (const id of ['eve', 'fay', 'gus']) w.hub.player(id).name = id[0]!.toUpperCase() + id.slice(1);
  const ann = await w.tab('ann');
  const rows = (): string[] => ann.page.app.querySelectorAll('.social-name').filter((node) => node.shown).map((node) => node.textContent);
  w.hub.player('ann').befriend('bob');
  w.hub.player('ann').befriend('cat');
  await w.hub.plaza('dan').social.friends.add({ userId: 'ann' });
  await w.pass(40_000);
  // Cat came to the plaza since the last list: the order is the one of the list that is read for this opening.
  await w.tab('cat');
  await ann.click('Friends and party, 1 new');
  await w.pass(6000);
  assert.deepEqual(rows(), ['Dan', 'Cat', 'Bob']);

  await w.hub.plaza('eve').social.friends.add({ userId: 'ann' });
  await w.tab('bob');
  w.hub.player('ann').befriend('fay');
  await w.pass(31_000);
  assert.deepEqual(rows(), ['Dan', 'Cat', 'Bob', 'Fay', 'Eve'], 'what is new stands below, and nobody moves up for being here');
  assert.match(ann.text('social-body'), /BobIn the plaza/);
  await ann.click('Party');
  await ann.click('Friends, 2 new');
  assert.deepEqual(rows(), ['Dan', 'Cat', 'Bob', 'Fay', 'Eve']);

  await ann.click('Close');
  await ann.click('Friends and party, 2 new');
  await w.pass(6000);
  assert.deepEqual([rows().slice(0, 2).sort(), rows().slice(2)], [['Dan', 'Eve'], ['Bob', 'Cat', 'Fay']], 'opened again: requests on top, then by place');

  // The first reads for this opening fail. The rows on the screen keep their places when one goes through.
  await ann.click('Close');
  await w.pass(31_000);
  w.hub.fail('friends.list', { error: 'rpc_failed', status: 500 }, 2);
  await ann.click('Friends and party, 2 new');
  const stood = rows();
  await w.hub.plaza('gus').social.friends.add({ userId: 'ann' });
  await w.pass(60_000);
  assert.deepEqual(rows(), [...stood, 'Gus']);

  // The same for invites, in the party tab.
  await ann.click('Party');
  const invite = async (id: string): Promise<void> => {
    w.hub.player(id).befriend('ann');
    await w.hub.plaza(id).social.party.invite('ann');
    await w.hub.realtime.flush();
    await settle();
  };
  const before = rows();
  await invite('bob');
  await invite('cat');
  assert.deepEqual(rows(), [...before, 'Bob invites you to a party', 'Cat invites you to a party']);
  await ann.click('Close');
  await ann.click('Friends and party, 5 new');
  assert.deepEqual(rows().slice(0, 2), ['Bob invites you to a party', 'Cat invites you to a party']);
}
{
  // Two invites wait. An answer to the first does not put the keyboard on a button of the second.
  const w = world();
  const ann = await w.tab('ann');
  for (const id of ['bob', 'cat']) {
    w.hub.player(id).befriend('ann');
    await w.hub.plaza(id).social.party.invite('ann');
  }
  await w.hub.realtime.flush();
  await settle();
  assert.match(ann.text('invite-card'), /Bob invites you/);
  await ann.click('Not now');
  assert.match(ann.text('invite-card'), /Cat invites you/);
  const card = ann.page.app.querySelector('.invite-card');
  assert.equal(ann.page.document.activeElement, card, 'the next Tab finds the buttons, and Enter presses none');
  assert.equal(card?.tabIndex, -1, 'or a browser would not focus it');
}

{
  // Two requests. A double tap on "No" for the first does not answer the second, which has moved up.
  const w = world();
  const ann = await w.tab('ann');
  for (const id of ['bob', 'cat']) await w.hub.plaza(id).social.friends.add({ userId: 'ann' });
  await w.pass(31_000);
  await ann.click('Friends and party, 2 new');
  await w.pass(6000);
  const waiting = (): number => ann.page.app.querySelectorAll('.asks').length;
  await ann.click('No');
  assert.equal(waiting(), 1);
  await ann.click('No', true);
  assert.equal(waiting(), 1);
  await w.pass(1000);
  await ann.click('No');
  assert.equal(waiting(), 0);
}

{
  // The same on the screen of one player: "Take back request" comes where "Add friend" was.
  const w = world();
  const ann = await w.tab('ann');
  ann.do(() => ann.press!('bob', 'Bob', null));
  await w.pass(6000);
  await ann.click('Add friend: Bob');
  await ann.click('Take back request: Bob', true);
  assert.deepEqual([w.hub.calls('friends.add').length, w.hub.calls('friends.remove').length], [1, 0]);
  // The clock of the computer is set back: that is no reason to wait for it.
  w.clock.jump(-3_600_000);
  await ann.click('Take back request: Bob');
  assert.equal(w.hub.calls('friends.remove').length, 1);
}
{
  // The row stays where it is, with other buttons: a double tap on "Accept" joins no party. A yes to a friend is no yes to that.
  const w = world();
  const ann = await w.tab('ann');
  const bob = await w.tab('bob');
  w.hub.player('bob').befriend('cat');
  await w.hub.plaza('bob').social.party.invite('cat');
  await w.hub.plaza('bob').social.party.setOpen('friends');
  await w.hub.plaza('bob').social.friends.add({ userId: 'ann' });
  await w.pass(31_000);
  assert.ok(bob.shown('party-bar'));
  await ann.click('Friends and party, 1 new');
  await w.pass(6000);
  const calls = (): number[] => ['party.invite', 'party.join'].map((rpc) => w.hub.calls(rpc).filter((call) => call.userId === 'ann').length);
  await ann.click('Accept: Bob');
  await ann.click('Invite: Bob', true);
  assert.deepEqual(calls(), [0, 0]);
  await w.pass(1000);
  for (let i = 0; i < 100 && !ann.has('Join party'); i += 1) await w.clock.pass(100);
  await ann.click('Join party: Bob', true);
  assert.deepEqual(calls(), [0, 0]);
  await ann.click('Join party: Bob');
  assert.deepEqual(calls(), [0, 1]);
}
{
  // A screen that has just come up: a double tap on a name in the chat asks nobody to be a friend.
  const w = world();
  const ann = await w.tab('ann');
  ann.do(() => ann.press!('bob', 'Bob', null));
  await ann.click('Add friend: Bob', true);
  assert.equal(w.hub.calls('friends.add').length, 0);
  await ann.click('Add friend: Bob');
  assert.equal(w.hub.calls('friends.add').length, 1);
}
{
  // The line under the list goes: a list that is scrolled to its end comes down, under the finger.
  const w = world();
  w.hub.player('ann').befriend('bob');
  const ann = await w.tab('ann');
  await ann.click('Friends and party');
  await w.pass(6000);
  const reads = (): number => w.hub.calls('friends.list').length;
  w.hub.fail('friends.list', { error: 'rpc_failed', status: 500 }, 2);
  await until(w.pass, () => ann.text('social-foot') !== '');
  const answer = ann.hold('friends.list');
  const before = reads();
  await until(w.pass, () => reads() > before);
  await answer();
  assert.equal(ann.text('social-foot'), '');
  await ann.click('Invite: Bob', true);
  assert.equal(w.hub.calls('party.invite').length, 0);
  await w.pass(1000);
  await ann.click('Invite: Bob');
  assert.equal(w.hub.calls('party.invite').length, 1);
}
{
  // The hub tells the newest request first. A row that is there stays where it is, and the new one comes below.
  const w = world();
  for (const id of ['bob', 'cat', 'dan']) await w.hub.plaza('ann').social.friends.add({ userId: id });
  const ann = await w.tab('ann');
  await ann.click('Friends and party');
  await w.pass(6000);
  const names = (): string[] => ann.page.app.querySelectorAll('.social-row').filter((row) => row.shown).map((row) => /Bob|Cat|Dan|Eve/.exec(row.textContent)![0]);
  assert.deepEqual(names(), ['Dan', 'Cat', 'Bob']);
  w.hub.player('eve').name = 'Eve';
  await w.hub.plaza('ann').social.friends.add({ userId: 'eve' });
  await w.pass(31_000);
  assert.deepEqual(names(), ['Dan', 'Cat', 'Bob', 'Eve']);
  // Blocked players too.
  for (const id of ['bob', 'cat']) await w.hub.plaza('ann').social.friends.block(id);
  await w.pass(31_000);
  await ann.click('Settings');
  assert.deepEqual(names(), ['Cat', 'Bob']);
  await w.hub.plaza('ann').social.friends.block('dan');
  await w.pass(31_000);
  assert.deepEqual(names(), ['Cat', 'Bob', 'Dan']);
}

{
  // The first invite makes a party, and everything on the screen changes places. A second tap does nothing, whatever is there now.
  const w = world();
  for (const id of ['bob', 'cat']) w.hub.player('ann').befriend(id);
  const ann = await w.tab('ann');
  const party = async (): Promise<unknown> => {
    const view = await w.hub.plaza('ann').social.party.get();
    return view && [view.open, view.travel?.game ?? null];
  };
  await ann.click('Friends and party');
  await ann.click('Party');
  await w.pass(6000);
  await ann.click('Invite: Bob');
  assert.deepEqual(await party(), ['invite', null]);
  await ann.click('My friends', true);
  await ann.click('Leave the party', true);
  assert.deepEqual([await party(), ann.asked], [['invite', null], []]);
  await ann.click('My friends');
  assert.deepEqual(await party(), ['friends', null]);
  // The same when a tap brings another screen: the second one picks no game for the party.
  await ann.click('Travel');
  await ann.click('Go to Sproto Coop Battle', true);
  assert.deepEqual(await party(), ['friends', null]);
  await ann.click('Go to Sproto Coop Battle');
  assert.deepEqual(await party(), ['friends', COOP]);
}
{
  // Two invites, answered on the card. The second tap of a double tap does not answer the next one, which came in its place.
  const w = world();
  const ann = await w.tab('ann');
  const invite = async (id: string): Promise<void> => {
    w.hub.player(id).befriend('ann');
    await w.hub.plaza(id).social.party.invite('ann');
    await w.hub.realtime.flush();
    await settle();
  };
  for (const id of ['bob', 'cat']) await invite(id);
  await ann.click('Not now');
  assert.match(ann.text('invite-card'), /Cat invites you/);
  await ann.click('Accept', true);
  await ann.click('Not now', true);
  w.clock.jump(399);
  await ann.click('Accept', true);
  assert.deepEqual([w.hub.calls('party.respond').length, await w.hub.plaza('ann').social.party.get()], [1, null]);
  // Nor one that comes when the last has just gone.
  await ann.click('Not now');
  assert.ok(!ann.shown('invite-card'));
  await invite('dan');
  await ann.click('Accept', true);
  // The panel covers the card. Closed, it uncovers the same invite under the finger.
  w.clock.jump(5000);
  ann.key('KeyP');
  assert.ok(!ann.shown('invite-card'));
  ann.do(() => ann.screens.closePanel());
  await ann.click('Not now', true);
  assert.equal(w.hub.calls('party.respond').length, 2);
  // A clock that is set back does not lock the buttons.
  w.clock.jump(-3_600_000);
  await ann.click('Accept', true);
  assert.equal((await w.hub.plaza('ann').social.party.get())?.leaderId, 'dan');
}

// ---------- Places that nobody can check now

{
  const { hub, pages: [ann, bob], pass } = await party(['ann', 'bob']);
  const old = /No news from the hub\. This may be old\./;
  await ann!.click('Your party: 2 of 6. Open the party screen');
  await pass(6000);
  // One lost answer is asked for again before anybody reads about it.
  const reads = (): number => hub.calls('friends.list').filter((call) => call.userId === 'ann').length;
  const before = reads();
  hub.fail('friends.list', { error: 'rpc_failed', status: 500 });
  await until(pass, () => reads() > before);
  assert.ok(!ann!.shown('social-old'));
  await pass(5000);
  assert.equal(reads(), before + 2, 'not only after 30 seconds');
  await pass(5000);
  assert.ok(!ann!.shown('social-old'));

  for (const rpc of ['friends.list', 'social.beat', 'party.get']) hub.fail(rpc, { error: 'rpc_failed', status: 500 }, 20);
  await pass(60_000);
  assert.match(ann!.text('social-foot'), old);
  assert.match(ann!.text('party-bar'), old, 'the members are shown, and nobody knows where they are now');
  assert.match(ann!.text('party-bar'), /BobIn the plaza/);
  await ann!.click('Friends');
  assert.match(ann!.text('social-foot'), old);
  const body = ann!.page.app.querySelector('.social-body')!;
  assert.deepEqual([body.nextSibling?.className, ann!.text('social-body').includes('old')], ['social-foot', false], 'under the rows, which stay where they are');
  assert.ok(!ann!.has('Log in'), 'a login would not help');
  await ann!.click('More about Bob');
  assert.match(ann!.text('social-body'), /^Your friend {2}· {2}In the plaza/);
  assert.match(ann!.text('social-foot'), old);
  // Without a panel the bar finds out by itself.
  assert.match(bob!.text('party-bar'), old);
}
{
  const { hub, pages: [ann], pass } = await party(['ann', 'bob']);
  await pass(6000);
  hub.fail('social.beat', { error: 'rpc_failed', status: 500 });
  hub.fail('party.get', { error: 'rpc_failed', status: 500 });
  await pass(52_000);
  assert.ok(ann!.shown('social-old'), 'the second look, 5 seconds after the first');
  await pass(45_000);
  assert.ok(!ann!.shown('social-old'), 'the next beat goes through');
}
{
  // The login is good again. The keyboard was on "Log in", and stays in the panel.
  const { hub, pages: [ann], pass } = await party(['ann', 'bob']);
  await ann!.click('Friends and party');
  await pass(6000);
  for (const rpc of ['friends.list', 'social.beat', 'party.get']) hub.fail(rpc, { error: 'unauthorized', status: 401 });
  await until(pass, () => ann!.text('social-foot') !== '');
  ann!.page.app.querySelector('.social-foot')!.all((node) => node.tagName === 'button')[0]!.focus();
  assert.equal(ann!.page.document.activeElement?.textContent, 'Log in');
  await until(pass, () => ann!.text('social-foot') === '');
  assert.deepEqual([ann!.text('social-foot'), ann!.page.document.activeElement?.className], ['', 'social-body']);
}
{
  // Only the friends list fails. What the party says is news, and does not make the places of the friends new.
  const { hub, pages: [ann], pass } = await party(['ann', 'bob']);
  await ann!.click('Friends and party');
  await pass(6000);
  hub.fail('friends.list', { error: 'rpc_failed', status: 500 }, 20);
  await pass(60_000);
  for (let i = 0; i < 90; i += 1) {
    assert.deepEqual([/This may be old/.test(ann!.text('social-foot')), /old/.test(ann!.text('party-bar'))], [true, false]);
    await pass(1000);
  }
  await ann!.click('More about Bob');
  assert.match(ann!.text('social-foot'), /This may be old/, 'it is the friend whose place stands here');
  await ann!.click('Back');
  await ann!.click('Settings');
  assert.equal(ann!.text('social-foot'), '', 'no places here');
}
{
  // Two calls of one moment that both fail are one lost answer.
  const clock = handClock();
  const link = createLink({ rpc: () => Promise.reject(new Error('no answer')), timers: clock.timers, again() {}, loginBack() {}, changed() {} });
  const lose = (...ids: string[]) => Promise.allSettled(ids.map((id) => link.rpc(id, {})));
  await lose('party.get', 'social.beat');
  assert.equal(link.old('party'), null);
  await clock.pass(5000);
  await lose('party.get');
  assert.deepEqual([link.old('party'), link.old('friends')], ['silent', null]);
}
{
  // A new party says where its members are, whatever call brings it. An answer without one does not.
  const clock = handClock();
  let answer: object | null = null;
  const link = createLink({ rpc: <T>() => (answer ? Promise.resolve(answer as T) : Promise.reject(new Error('no answer'))), timers: clock.timers, again() {}, loginBack() {}, changed() {} });
  for (let i = 0; i < 2; i += 1) {
    await Promise.allSettled([link.rpc('party.get', {})]);
    await clock.pass(5000);
  }
  answer = { party: null };
  await link.rpc('party.respond', {});
  assert.equal(link.old('party'), 'silent');
  answer = { party: { partyId: 'p' } };
  await link.rpc('party.respond', {});
  assert.equal(link.old('party'), null);
}
{
  // The friends of a member who does not lead are not on the party screen, so nothing there is old with them.
  const { hub, pages: [ann, bob], pass } = await party(['ann', 'bob']);
  for (const one of [ann!, bob!]) await one.click('Your party: 2 of 6. Open the party screen');
  await pass(6000);
  hub.fail('friends.list', { error: 'rpc_failed', status: 500 }, 40);
  await pass(60_000);
  assert.deepEqual([ann!, bob!].map((one) => one.shown('social-old')), [true, false]);
}
{
  // Without a party, nothing on the party screen comes from the beats that were lost.
  const w = world();
  w.hub.player('ann').befriend('bob');
  const ann = await w.tab('ann');
  await ann.click('Friends and party');
  await w.pass(6000);
  await ann.click('Party');
  w.hub.fail('social.beat', { error: 'rpc_failed', status: 500 }, 9);
  await w.pass(150_000);
  assert.deepEqual([ann.has('Invite'), ann.shown('social-old')], [true, false]);
}
{
  // The heartbeat ends with the login. When the hub takes it again, it goes on.
  const w = world();
  w.hub.player('ann').befriend('bob');
  const ann = await w.tab('ann', { shard: 'where-ann-is' });
  await ann.click('Friends and party');
  await w.pass(6000);
  w.hub.fail('social.beat', { error: 'unauthorized', status: 401 });
  await until(w.pass, () => ann.text('social-foot') !== '');
  await until(w.pass, () => ann.text('social-foot') === '');
  const before = w.hub.calls('social.beat').length;
  await w.pass(100_000);
  const beats = w.hub.calls('social.beat').slice(before);
  assert.ok(beats.length >= 2, `${beats.length} beats`);
  assert.deepEqual(beats.at(-1)!.body, { shard: 'where-ann-is' });
}
{
  // A beat that fails after the player has signed out: nothing is asked with the old login any more.
  const { hub, pages: [ann], pass } = await party(['ann', 'bob']);
  await pass(6000);
  const answer = ann!.hold('social.beat');
  hub.fail('social.beat', { error: 'rpc_failed', status: 500 });
  await pass(46_000);
  ann!.do(() => ann!.screens.close());
  await answer();
  const calls = (): number => hub.calls().filter((call) => call.userId === 'ann').length;
  const before = calls();
  await pass(10_000);
  assert.equal(calls(), before);
}
{
  // The login is over: said at once, with the way to a new one, wherever places are shown.
  const { hub, pages: [ann], pass } = await party(['ann', 'bob']);
  await ann!.click('Your party: 2 of 6. Open the party screen');
  await pass(6000);
  for (const rpc of ['friends.list', 'social.beat', 'party.get']) hub.fail(rpc, { error: 'unauthorized', status: 401 }, 20);
  await pass(30_000);
  for (const name of ['social-foot', 'party-bar']) assert.match(ann!.text(name), /Your login has ended\. This may be old\.Log in/, name);
  for (const tab of ['Friends', 'Settings']) {
    await ann!.click(tab);
    assert.match(ann!.text('social-foot'), /Your login has ended\. This may be old\.Log in/, tab);
  }
  await ann!.click('Log in');
  assert.equal(ann!.signIns, 1);
}

// ---------- A guest: says why, and shows the way

{
  const w = world({ player: { id: 'ann', name: 'Ann', guest: true } });
  const ann = await w.tab('ann');
  await ann.click('Friends and party');
  assert.match(ann.text('social-body'), /Sign up to add friends and play in a party/);
  await ann.click('Sign up or log in');
  assert.equal(ann.signIns, 1);
  await w.pass(100_000);
  assert.equal(w.hub.calls('social.beat').length <= 1, true, 'going to the login stops the heartbeat');
  await ann.click('Party');
  assert.ok(ann.has('Sign up or log in'));
  await ann.click('Settings');
  assert.match(ann.text('social-body'), /You have not blocked anybody\./, 'a guest can block, and has a list');
  ann.do(() => ann.press!('bob', 'Bob', null));
  assert.deepEqual(['Add friend', 'Block', 'Report'].map((words) => ann.has(words)), [false, true, true]);
  assert.equal(w.hub.calls().filter((call) => call.rpc.startsWith('party.')).length, 0);
}

// ---------- Back in the plaza, a player keeps the seat, and the rows say where they are

{
  const { pages: [left], start, pass, tab } = await party(['ann', 'bob']);
  await start(COOP);
  await pass(4000);
  assert.match(left!.text('party-bar'), /AnnLoading.*BobLoading/, 'on the way');
  const ann = await tab('ann');
  assert.match(ann.text('party-bar'), /AnnIn the plaza.*BobLoading.*Rejoin/, 'the reader is back');
  await pass(200_000);
  assert.match(ann.text('party-bar'), /AnnIn the plaza.*BobIn the plaza.*Rejoin/, 'so is Bob: his page in the plaza goes on');
  await ann.click('Your party: 2 of 6. Open the party screen');
  const bob = ann.page.app.querySelectorAll('.social-row').find((row) => row.shown && row.textContent.includes('Bob'))!;
  assert.match(bob.textContent, /In the plaza/);
}

// ---------- Invite → accept → travel → the banner → portal.enter

{
  const w = world();
  w.hub.player('ann').befriend('bob');
  const ann = await w.tab('ann', { shard: 'where-ann-is' });
  const bob = await w.tab('bob');
  await ann.click('Friends and party');
  await ann.click('Party');
  await w.pass(1000);
  await ann.click('Invite: Bob');
  assert.equal(ann.text('social-note'), 'Invite sent to Bob.');
  assert.ok(ann.has('Invited'), 'no second invite within the minute');
  await ann.click('Invited: Bob');
  assert.equal(w.hub.calls('party.invite').length, 1);

  assert.match(bob.text('invite-card'), /Ann invites you to a party/);
  assert.ok(!bob.shown('social-panel'), 'the invite is a card, not a screen');
  assert.deepEqual([bob.key('KeyW'), bob.key('Enter')], [false, false], 'and it takes no key');
  await bob.click('Accept');
  assert.ok(!bob.shown('invite-card'));
  assert.equal(bob.asked.length, 0, 'nobody is asked who has no party to lose');
  assert.match(bob.text('party-bar'), /Party 2\/6★AnnIn the plaza.*BobIn the plaza/);
  assert.equal(bob.screens.leaderShard(), 'where-ann-is');
  assert.equal(ann.screens.leaderShard(), undefined, 'the leader goes where they were');

  await ann.click('Travel');
  await ann.click('Go to Sproto Coop Battle');
  assert.ok(!ann.screens.panelOpen, 'the panel makes room for the banner');
  for (const one of [ann, bob]) {
    assert.match(one.text('trip-card'), /Going to Sproto Coop Battle with your party3Get ready!Stay here/);
    assert.equal(one.page.app.contains(one.page.document.activeElement), true, 'the next Tab reaches the button');
  }
  await w.pass(2000);
  assert.match(bob.text('trip-seconds'), /1/);
  assert.equal(bob.launches.length, 0, 'three seconds, not two');
  await w.pass(1000);
  const travel = w.hub.calls('portal.enter')[0]!.body.travel;
  for (const one of [ann, bob]) {
    assert.deepEqual(one.launches, [{ game: COOP, ranked: false, travel }], 'the automatic launch sends no confirm');
    assert.equal(one.left, COOP);
    assert.ok(!one.shown('trip-card'));
  }
}
{
  // On the leader's page, the seats of the others move on.
  const { hub, pages: [ann], start, pass } = await party(['ann', 'bob', 'cat']);
  await start(COOP, ['bob']);
  await ann!.click('Stay here');
  await ann!.click('Your party: 3 of 6. Open the party screen');
  const of = (name: string): string => ann!.page.app.querySelectorAll('.social-row').find((row) => row.shown && row.textContent.includes(name))!.textContent;
  assert.match(of('Bob'), /Getting ready/);
  assert.match(of('Cat'), /not on this trip/);
  assert.match(of('Ann'), /You {2}· {2}Stays here/);
  await pass(3000);
  await hub.realtime.flush();
  assert.match(of('Bob'), /Loading/);
}

// ---------- Back in the plaza from the very game that the party is going to

{
  // Bob is playing Coop Battle on his own when the party sets out for it. The plaza asks him, and never takes him back by itself.
  const w = await party(['ann', 'bob']);
  w.pages[1]!.do(() => w.pages[1]!.screens.close());
  const travel = await w.start(COOP);
  const bob = await w.tab('bob', { from: COOP });
  assert.equal(bob.text('trip-card'), 'Your party is going to Sproto Coop BattleYou have just left this game. Do you want to go back with your party?GoStay here');
  await w.pass(60_000);
  assert.deepEqual([bob.launches, bob.shown('trip-card'), await w.seat('bob')], [[], true, 'held']);
  await bob.click('Go');
  assert.deepEqual([bob.launches, bob.left], [[{ game: COOP, ranked: false, travel }], COOP], 'as the countdown would have done it');
}
for (const say of ['button', 'Escape']) {
  // "Stay here" gives the seat back.
  const w = await party(['ann', 'bob']);
  w.pages[1]!.do(() => w.pages[1]!.screens.close());
  await w.start(COOP);
  const bob = await w.tab('bob', { from: COOP });
  w.clock.jump(500);
  if (say === 'button') await bob.click('Stay here');
  else bob.key('Escape');
  await w.pass(1000);
  assert.deepEqual([await w.seat('bob'), bob.shown('trip-card'), bob.launches], ['declined', false, []], say);
}
{
  // The trip is called off while the question is up.
  const w = await party(['ann', 'bob']);
  w.pages[1]!.do(() => w.pages[1]!.screens.close());
  await w.start(COOP);
  const bob = await w.tab('bob', { from: COOP });
  await w.hub.plaza('ann').social.party.cancelTravel();
  await w.pass(1000);
  assert.deepEqual([bob.shown('trip-card'), bob.said], [false, ['The trip was called off.']]);
}
{
  // From another game he comes for the trip ("Go" on that game's page), so it starts as ever.
  const w = await party(['ann', 'bob']);
  w.pages[1]!.do(() => w.pages[1]!.screens.close());
  await w.start(COOP);
  const bob = await w.tab('bob', { from: SOLO });
  assert.match(bob.text('trip-card'), /Going to Sproto Coop Battle with your party3/);
  await w.pass(3000);
  assert.equal(bob.left, COOP);
}
{
  // A game for 18+ asks its own question, once.
  const w = await party(['ann', 'bob']);
  w.pages[1]!.do(() => w.pages[1]!.screens.close());
  await w.start(ADULT);
  const bob = await w.tab('bob', { from: ADULT });
  await bob.click('I am 18 or older');
  assert.equal(bob.left, ADULT);
}
for (const inParty of [true, false]) {
  // A trip that starts later finds a player who is in the plaza: it takes them along as anybody, also to the game they came from.
  const w = await party(['ann', 'bob']);
  w.pages[1]!.do(() => w.pages[1]!.screens.close());
  if (!inParty) await w.hub.plaza('bob').social.party.leave();
  const bob = await w.tab('bob', { from: COOP });
  await w.pass(5000);
  if (!inParty) {
    await w.pass(60_000);
    await w.hub.plaza('ann').social.party.invite('bob');
    await w.hub.realtime.flush();
    await settle();
    await bob.click('Accept');
  }
  await w.start(COOP);
  assert.match(bob.text('trip-card'), /Going to Sproto Coop Battle with your party3/);
  await w.pass(3000);
  assert.equal(bob.left, COOP);
}
for (const later of [false, true]) {
  // Back through the browser's cache: the page goes on where it was. What counts is whether the trip was there by then.
  const w = await party(['ann', 'bob']);
  const bob = w.pages[1]!;
  bob.do(() => bob.page.document.visibilityState = 'hidden');
  if (!later) {
    bob.edit = () => { throw new Error('frozen'); };
    await w.start(COOP);
    bob.edit = null;
  }
  bob.from = COOP;
  bob.page.document.visibilityState = 'visible';
  bob.do(() => bob.page.window.emit('pageshow', { persisted: true }));
  await settle();
  if (later) {
    await w.pass(5000);
    await w.start(COOP);
  }
  await w.pass(4000);
  assert.deepEqual([bob.left, bob.has('Go')], later ? [COOP, false] : [null, true]);
}

// ---------- Stay here: a button, Esc, or Y on a controller

for (const how of ['button', 'Escape', 'pad', 'lost mouse'] as const) {
  const { clock, pages: [, bob], start, seat, pass, hub } = await party(['ann', 'bob']);
  await start(COOP);
  clock.jump(500);
  if (how === 'button') await bob!.click('Stay here');
  if (how === 'Escape') assert.equal(bob!.key('Escape'), true);
  if (how === 'pad') {
    assert.equal(bob!.pad(PAD.B), false, 'B is for running');
    assert.equal(bob!.pad(PAD.Y), true);
  }
  if (how === 'lost mouse') assert.equal(bob!.do(() => bob!.screens.back()), true);
  await settle();
  assert.equal(await seat('bob'), 'declined', how);
  await pass(10_000);
  assert.equal(bob!.launches.length, 0);
  assert.equal(hub.calls('party.stay').length, 1);
  assert.ok(bob!.shown('party-bar'), 'staying is not leaving the party');
}

{
  // While the player writes in the chat: the trip waits, and the first Esc is for the card, not for the line.
  const { clock, pages: [, bob], start, seat, pass } = await party(['ann', 'bob']);
  const field = bob!.page.hud.querySelector('.chat-field')!;
  const write = (words: string): void => {
    bob!.do(() => bob!.chat.show());
    field.value = words;
  };
  write('wait for me');
  await start(COOP);
  await pass(20_000);
  assert.equal(bob!.launches.length, 0, 'nobody is taken away in the middle of a sentence');
  assert.deepEqual([bob!.text('trip-line'), bob!.shown('trip-seconds')], ['3This waits until you close the chat.', false]);
  assert.equal(bob!.page.document.activeElement, field);
  bob!.chatKey('Escape');
  await settle();
  assert.deepEqual([await seat('bob'), bob!.shown('trip-card')], ['declined', false]);
  assert.deepEqual([bob!.chat.open, field.value, bob!.page.document.activeElement], [true, 'wait for me', field], 'the line is still there');
  bob!.chatKey('Escape', { repeat: true });
  assert.equal(bob!.chat.open, true, 'the same press, held down');
  clock.jump(500);
  bob!.chatKey('Escape');
  assert.equal(bob!.chat.open, false);

  // Enter sends as ever. Then the three seconds start, and the card has the keyboard.
  write('on my way');
  await start(COOP);
  await pass(5000);
  bob!.chatKey('Enter');
  assert.equal(bob!.chat.open, false);
  assert.match(bob!.text('chat-log'), /on my way/);
  await pass(2900);
  assert.match(bob!.text('trip-line'), /^\dGet ready!$/);
  assert.ok(bob!.shown('trip-seconds'));
  assert.ok(bob!.page.app.querySelector('.trip-card')!.contains(bob!.page.document.activeElement));
  assert.equal(bob!.launches.length, 0, 'three whole seconds');
  await pass(300);
  assert.equal(bob!.launches.length, 1);
}
{
  // The same for a report that is being written. A field that is empty holds nobody back.
  const { pages: [, bob], start, pass } = await party(['ann', 'bob']);
  bob!.do(() => bob!.press!('cat', 'Cat', null));
  await bob!.click('Report: Cat');
  const story = bob!.page.app.querySelector('.social-story')!;
  story.focus();
  story.value = 'They said';
  await start(COOP);
  await pass(10_000);
  assert.deepEqual([bob!.launches.length, bob!.page.document.activeElement], [0, story]);
  assert.match(bob!.text('trip-line'), /This waits until you are done writing\./);
  // On the way to "Send report" the focus is on another button, or on a phone nowhere.
  await bob!.click('Mean to me or others');
  await pass(5000);
  bob!.page.document.activeElement?.blur();
  await pass(5000);
  assert.deepEqual([bob!.launches.length, bob!.shown('social-story')], [0, true]);
  story.value = ' ';
  await pass(3200);
  assert.equal(bob!.launches.length, 1);
}

{
  // B on a controller closes what is open, step by step, and never the seat with it. Y is there for that.
  const { hub, clock, pages: [, bob], start, seat, pass } = await party(['ann', 'bob']);
  const state = async (): Promise<unknown[]> => [await seat('bob'), bob!.shown('social-panel'), bob!.shown('trip-card')];
  bob!.do(() => bob!.press!('cat', 'Cat', null));
  await start(COOP);
  assert.deepEqual([bob!.pad(PAD.B), await state()], [true, ['held', true, true]], 'back to the list of friends');
  assert.deepEqual([bob!.pad(PAD.B), await state()], [true, ['held', false, true]]);
  bob!.window = true;
  assert.deepEqual([bob!.pad(PAD.B), await state()], [false, ['held', false, true]], 'for the menu');
  bob!.window = false;
  clock.jump(500);
  assert.deepEqual([bob!.pad(PAD.Y), (await state())[0]], [true, 'declined']);

  // A card with two buttons answers to B, after everything else.
  hub.player('ann').matureOk = true;
  bob!.do(() => bob!.press!('cat', 'Cat', null));
  await start(ADULT);
  await pass(500);
  assert.match(bob!.text('trip-card'), /18 or older/);
  assert.deepEqual([bob!.pad(PAD.B), await state()], [true, ['held', true, true]]);
  assert.deepEqual([bob!.pad(PAD.B), await state()], [true, ['held', false, true]]);
  bob!.window = true;
  assert.deepEqual([bob!.pad(PAD.B), await state()], [false, ['held', false, true]]);
  bob!.window = false;
  clock.jump(500);
  assert.deepEqual([bob!.pad(PAD.B), await state()], [true, ['declined', false, false]]);
}

// ---------- The card comes up or changes under a finger: the second press of a double tap answers nothing

for (const [press, first] of [['I am 18 or older', null], ['Try again', 'rate_limited'], ['Stay here', null]] as const) {
  // The refusal says that a run ends. Its button is where the last one was, and nobody has read it.
  const { hub, clock, pages: [, bob], start, pass } = await party(['ann', 'bob']);
  await start(press === 'I am 18 or older' ? ADULT : COOP);
  if (first) {
    // Ann's page is on its way too.
    hub.fail('portal.enter', { error: first }, 2);
    await pass(3000);
  }
  hub.fail('portal.enter', { error: 'in_game' }, 2);
  if (press === 'Stay here') await pass(3000);
  else await bob!.click(press);
  const before = bob!.launches.length;
  await bob!.click('Leave your game and join', true);
  clock.jump(399);
  await bob!.click('Leave your game and join', true);
  assert.deepEqual([bob!.launches.length, bob!.launches.some((one) => one.confirm), bob!.left], [before, false, null], press);
  // Half a second later it is meant. A clock that is set back does not lock it.
  clock.jump(press === 'Try again' ? -3_600_000 : 1);
  await bob!.click('Leave your game and join', true);
  assert.deepEqual([bob!.launches.at(-1)!.confirm, bob!.launches.length], [true, before + 1], press);
}
for (const how of ['tap', 'Escape', 'pad'] as const) {
  // "Go" twice: the banner has come up where the panel was. The leader's seat stays theirs, or the trip could end for everyone.
  const { hub, clock, pages: [ann], seat } = await party(['ann', 'bob']);
  await ann!.click('Travel');
  await ann!.click('Go to Sproto Coop Battle');
  assert.ok(ann!.shown('trip-card'));
  const answer = async (): Promise<void> => {
    if (how === 'tap') await ann!.click('Stay here', true);
    else assert.equal(how === 'pad' ? ann!.pad(PAD.Y) : ann!.key('Escape'), true);
    await settle();
  };
  await answer();
  clock.jump(399);
  await answer();
  assert.deepEqual([await seat('ann'), ann!.shown('trip-card'), hub.calls('party.stay').length], ['held', true, 0], how);
  clock.jump(1);
  await answer();
  assert.deepEqual([await seat('ann'), ann!.shown('trip-card')], ['declined', false], how);
}
{
  // A window lay over the card, and the press that closed it was the first of two.
  const { hub, pages: [, bob], start, seat, pass } = await party(['ann', 'bob']);
  bob!.busy = true;
  await start(COOP);
  await pass(1000);
  bob!.busy = false;
  await bob!.click('Stay here', true);
  await pass(100);
  await bob!.click('Stay here', true);
  assert.equal(await seat('bob'), 'held');
  // The same for a window that came over a refusal.
  hub.fail('portal.enter', { error: 'in_game' }, 2);
  await pass(3000);
  bob!.busy = true;
  await pass(1000);
  bob!.busy = false;
  await bob!.click('Leave your game and join', true);
  await pass(300);
  await bob!.click('Leave your game and join', true);
  assert.equal(bob!.launches.length, 1);
  await bob!.click('Leave your game and join');
  assert.equal(bob!.launches.at(-1)!.confirm, true);
}
{
  // The card goes, and the panel is under the finger.
  const { pages: [, bob], start, seat } = await party(['ann', 'bob']);
  bob!.do(() => bob!.press!('cat', 'Cat', null));
  await start(COOP);
  await bob!.click('Stay here');
  await bob!.click('Block: Cat', true);
  assert.deepEqual([await seat('bob'), bob!.asked.length], ['declined', 0]);
  await bob!.click('Block: Cat');
  assert.equal(bob!.asked.length, 1);
}
{
  // "Stay here" twice. On a phone the card lies over the list, and "Accept" for a request is under it.
  const { hub, pages: [, bob], start, seat, pass } = await party(['ann', 'bob']);
  await hub.plaza('cat').social.friends.add({ userId: 'bob' });
  await bob!.click('Friends and party');
  await until(pass, () => bob!.text('social-body').includes('Cat'));
  await start(COOP);
  await bob!.click('Stay here');
  await bob!.click('Accept: Cat', true);
  assert.deepEqual([await seat('bob'), hub.calls('friends.add').filter((call) => call.userId === 'bob').length], ['declined', 0]);
  await bob!.click('Accept: Cat');
  assert.equal(hub.calls('friends.add').filter((call) => call.userId === 'bob').length, 1);
}
{
  // "Go" twice for an 18+ game: the first button of the card is a yes that the account keeps.
  const { hub, clock, pages: [ann] } = await party(['ann', 'bob']);
  await ann!.click('Travel');
  await ann!.click('Go to The People\'s Bitcoin');
  await ann!.click('I am 18 or older', true);
  clock.jump(399);
  await ann!.click('I am 18 or older', true);
  assert.deepEqual([ann!.saidMature, hub.calls('account.mature_set').length, ann!.shown('trip-card')], [0, 0, true]);
  await ann!.click('I am 18 or older');
  assert.deepEqual([ann!.saidMature, hub.calls('account.mature_set').length], [1, 1]);
}
{
  // A question goes, and the panel or an invite is under the finger.
  const { hub, clock, pages: [ann], pass } = await party(['ann', 'bob']);
  hub.player('ann').befriend('cat');
  ann!.yes = false;
  await ann!.click('Friends and party');
  await until(pass, () => ann!.text('social-body').includes('Cat'));
  await ann!.click('More about Cat');
  await ann!.click('Block: Cat');
  assert.equal(ann!.asked.length, 1);
  await ann!.click('Invite: Cat', true);
  clock.jump(399);
  await ann!.click('Invite: Cat', true);
  assert.equal(hub.calls('party.invite').filter((call) => call.body.userId === 'cat').length, 0);
  await ann!.click('Invite: Cat');
  assert.equal(hub.calls('party.invite').filter((call) => call.body.userId === 'cat').length, 1);
}
{
  const { hub, pages: [, bob], pass } = await party(['ann', 'bob']);
  hub.player('cat').befriend('bob');
  await hub.plaza('cat').social.party.invite('bob');
  await hub.plaza('cat').social.party.setOpen('friends');
  await hub.realtime.flush();
  await settle();
  // "Accept" twice by keyboard, in a party: the question comes up with the focus on yes, and nobody has read it.
  const mine = (): number => hub.calls('party.respond').filter((call) => call.userId === 'bob').length;
  const before = mine();
  bob!.hasty = true;
  bob!.yes = false;
  await bob!.click('Accept');
  assert.deepEqual([bob!.asked.map((one) => one.question), mine()], [['Leave your party?', 'Leave your party?'], before], 'asked again, and no is no');
  // "Stay" twice: the invite is under it, and it is not answered.
  await bob!.click('Not now', true);
  assert.deepEqual([mine(), bob!.has('Not now')], [before, true]);
  // The same for "Join party" in the list.
  await bob!.click('Friends and party, 1 new');
  await until(pass, () => bob!.has('Join party'));
  bob!.hasty = true;
  await bob!.click('Join party: Cat');
  assert.deepEqual([bob!.asked.length, hub.calls('party.join').length], [4, 0]);
  bob!.yes = true;
  await bob!.click('Join party: Cat');
  assert.deepEqual([bob!.asked.length, hub.calls('party.join').length], [5, 1]);
}
{
  // B twice on a controller closes what is open. The second press does not go on to the trip.
  const { hub, clock, pages: [, bob], start, seat, pass } = await party(['ann', 'bob']);
  hub.player('ann').matureOk = true;
  await bob!.click('Friends and party');
  await start(ADULT);
  await pass(500);
  assert.deepEqual([bob!.pad(PAD.B), bob!.shown('social-panel')], [true, false]);
  assert.deepEqual([bob!.pad(PAD.B), await seat('bob')], [true, 'held']);
  clock.jump(500);
  bob!.window = true;
  assert.equal(bob!.pad(PAD.B), false);
  bob!.window = false;
  assert.deepEqual([bob!.pad(PAD.B), await seat('bob')], [true, 'held']);
  clock.jump(400);
  assert.deepEqual([bob!.pad(PAD.B), await seat('bob')], [true, 'declined']);
}

// ---------- After "Stay here" the keyboard is where it was

{
  // Esc held down answers the card. It does not go on to close the panel and throw the report away.
  const { clock, pages: [, bob], start, pass } = await party(['ann', 'bob']);
  bob!.do(() => bob!.press!('cat', 'Cat', null));
  await bob!.click('Report: Cat');
  await start(COOP);
  await pass(1000);
  assert.ok(bob!.key('Escape'));
  for (let i = 0; i < 5; i += 1) assert.ok(bob!.key('Escape', null, true));
  assert.deepEqual([bob!.shown('trip-card'), bob!.shown('social-story')], [false, true]);
  clock.jump(500);
  assert.ok(bob!.key('Escape'));
  assert.ok(!bob!.shown('social-story'));
}
{
  // Esc twice answers the card once. The second press does not throw the report away, nor the line in the chat.
  const { hub, clock, pages: [ann, bob], start, pass } = await party(['ann', 'bob']);
  bob!.do(() => bob!.press!('cat', 'Cat', null));
  await bob!.click('Report: Cat');
  ann!.do(() => ann!.chat.show());
  const field = ann!.page.hud.querySelector('.chat-field')!;
  field.value = 'wait for me';
  await start(COOP);
  await pass(1000);
  for (const wait of [0, 150, 249]) {
    clock.jump(wait);
    assert.ok(bob!.key('Escape'));
    ann!.chatKey('Escape');
    await settle();
    assert.deepEqual([bob!.shown('trip-card'), bob!.shown('social-story'), ann!.chat.open, field.value], [false, true, true, 'wait for me'], String(wait));
  }
  assert.equal(hub.calls('party.stay').length, 2, 'one answer each');
  clock.jump(1);
  assert.ok(bob!.key('Escape'));
  ann!.chatKey('Escape');
  assert.deepEqual([bob!.shown('social-story'), ann!.chat.open], [false, false]);
}
{
  // The party bar is under the card too, and it has the keyboard's focus back.
  const { pages: [, bob], start, seat } = await party(['ann', 'bob']);
  const head = (): string => bob!.page.app.querySelector('.party-head')!.getAttribute('aria-label')!;
  await start(COOP);
  await bob!.click('Stay here');
  await bob!.click(head(), true);
  assert.deepEqual([await seat('bob'), bob!.shown('social-panel')], ['declined', false]);
  await bob!.click(head());
  assert.equal(bob!.shown('social-panel'), true);
}
{
  const { pages: [ann], pass } = await party(['ann', 'bob', 'cat']);
  const travel = 'Travel: pick a game for your party';
  await ann!.click('Friends and party');
  await ann!.click('Party');
  await until(pass, () => ann!.has('Leave the party'));
  ann!.yes = false;
  await ann!.click('Leave the party');
  await ann!.click(travel, true);
  assert.deepEqual([ann!.asked.length, ann!.text('social-title')], [1, 'Party']);
  await ann!.click(travel);
  assert.equal(ann!.text('social-title'), 'Travel');
}
{
  // A window lies over the card. The Esc that closes it, held down, does not answer the card nobody has seen.
  const { pages: [, bob], start, seat, pass } = await party(['ann', 'bob']);
  bob!.busy = true;
  await start(COOP);
  assert.equal(bob!.key('Escape'), false, 'it is for the window');
  bob!.busy = false;
  for (let i = 0; i < 5; i += 1) assert.equal(bob!.key('Escape', null, true), true);
  await pass(500);
  assert.deepEqual([await seat('bob'), bob!.shown('trip-card')], ['held', true]);
  assert.equal(bob!.key('Escape'), true);
  await settle();
  assert.equal(await seat('bob'), 'declined');
}
{
  const { hub, clock, pages: [, bob], start, pass } = await party(['ann', 'bob']);
  const { document } = bob!.page;
  const escape = (): void => {
    clock.jump(500);
    bob!.key('Escape');
  };
  const toggle = bob!.page.app.querySelector('.social-btn')!;
  const card = bob!.page.app.querySelector('.trip-card')!;
  const focused = (): El | null => document.activeElement;
  toggle.focus();
  await start(COOP);
  assert.equal(document.activeElement, card);
  escape();
  await settle();
  assert.equal(document.activeElement, toggle);

  // Space jumps when a button was clicked. After a way back by script it would press the button instead.
  bob!.page.clicked = true;
  await start(COOP);
  escape();
  await settle();
  assert.equal(focused(), null);
  // The same for the panel it opened, when Esc closes that. By keyboard the way back is the button.
  for (const back of [null, toggle]) {
    toggle.focus();
    bob!.do(() => toggle.emit('click'));
    assert.ok(bob!.shown('social-panel'));
    bob!.page.clicked = false;
    escape();
    assert.deepEqual([bob!.shown('social-panel'), focused()], [false, back]);
  }

  // In the panel the button is drawn again meanwhile. The one in its place counts.
  bob!.do(() => bob!.screens.handleKey({ code: 'KeyP', key: 'p', target: null, preventDefault() {} } as unknown as KeyboardEvent));
  await bob!.click('Party');
  await pass(6000);
  bob!.page.app.querySelector('.social-panel')!.all((node) => node.dataset.key === 'leave')[0]!.focus();
  await start(COOP);
  assert.equal(document.activeElement, card);
  escape();
  await settle();
  assert.equal(focused()?.dataset.key, 'leave');
  assert.ok(focused()?.shown);

  // An element that has gone, and nothing in its place: the plaza has the keys, as before.
  await bob!.click('Close');
  const gone = bob!.do(() => (globalThis.document as unknown as PageDocument).createElement('button'));
  bob!.page.app.append(gone);
  gone.focus();
  await start(COOP);
  gone.remove();
  escape();
  assert.equal(document.activeElement, null);

  // A launch gives nothing back: the page goes. When it is refused, the card remembers.
  toggle.focus();
  hub.fail('portal.enter', { error: 'rate_limited' });
  await start(COOP);
  await pass(3000);
  assert.match(bob!.text('trip-card'), /Not so fast/);
  assert.equal(document.activeElement, card);
  await bob!.click('Stay here');
  assert.equal(document.activeElement, toggle);
  await start(COOP);
  await pass(3000);
  assert.deepEqual([bob!.left, document.activeElement], [COOP, null]);
}
for (const panel of [false, true]) {
  // The bar is drawn again with the trip. The focus goes back to the bar, not to a button of the panel with the same work.
  const { clock, pages: [ann], start } = await party(['ann', 'bob']);
  const { document, app } = ann!.page;
  const bar = app.querySelector('.party-bar')!;
  if (panel) await ann!.click('Your party: 2 of 6. Open the party screen');
  for (const [key, back] of [['travel', undefined], ['head', 'head']] as const) {
    bar.all((node) => node.dataset.key === key)[0]!.focus();
    await start(COOP);
    assert.equal(document.activeElement, app.querySelector('.trip-card'));
    clock.jump(500);
    ann!.key('Escape');
    await settle();
    assert.deepEqual([bar.contains(document.activeElement), document.activeElement?.dataset.key], [true, back]);
  }
  assert.equal(bar.tabIndex, -1, 'or a browser would not focus it');
}

// ---------- Kick, leave, block

{
  const { pages: [ann, bob], start, pass } = await party(['ann', 'bob']);
  await start(COOP);
  await ann!.click('Stay here');
  await ann!.click('Your party: 2 of 6. Open the party screen');
  await ann!.click('More about Bob');
  bob!.said.length = 0;
  await ann!.click('Remove from party: Bob');
  assert.equal(ann!.asked.at(-1)!.question, 'Remove Bob?');
  assert.ok(!bob!.shown('trip-card') && !bob!.shown('party-bar'));
  assert.deepEqual(bob!.said, ['You are not in the party any more.'], 'one event, one message');
  await pass(5000);
  assert.equal(bob!.launches.length, 0, 'a kicked member is not taken along');
}
{
  // Whoever blocks a member hears first who leaves (§5.1).
  const { pages: [ann, bob] } = await party(['ann', 'bob', 'cat']);
  bob!.do(() => bob!.press!('ann', 'Ann', null));
  bob!.yes = false;
  await bob!.click('Block: Ann');
  assert.match(bob!.asked.at(-1)!.detail, /You will leave your party/);
  assert.ok(bob!.shown('party-bar'), 'no: nothing happens');
  ann!.do(() => ann!.press!('bob', 'Bob', null));
  await ann!.click('Block: Bob');
  assert.match(ann!.asked.at(-1)!.detail, /Bob will leave your party/);
  assert.ok(!bob!.shown('party-bar'));
  assert.match(ann!.text('party-head'), /2\/6/);
}
{
  // Blocking the leader leaves the party. The page may read that after the block has been answered.
  const { hub, tab, pages: [, bob] } = await party(['ann', 'bob']);
  bob!.said.length = 0;
  bob!.do(() => bob!.press!('ann', 'Ann', null));
  const answer = bob!.hold('friends.block');
  const read = bob!.hold('party.get');
  await bob!.click('Block: Ann');
  await answer();
  assert.equal(bob!.text('social-note'), 'Ann is blocked.');
  await read();
  assert.ok(!bob!.shown('party-bar'));
  assert.deepEqual([bob!.text('social-note'), bob!.said], ['Ann is blocked.', []], 'they know: they did it');

  // In the next party they are told again.
  await bob!.click('Close');
  hub.player('dan').befriend('bob');
  await tab('dan');
  await hub.plaza('dan').social.party.invite('bob');
  await hub.realtime.flush();
  await settle();
  await bob!.click('Accept');
  await hub.plaza('dan').social.party.kick('bob');
  await hub.realtime.flush();
  await settle();
  assert.deepEqual(bob!.said.filter((words) => words.startsWith('You are not')), ['You are not in the party any more.']);
}
{
  // Whoever calls the trip off is told once.
  const { pages: [ann], start } = await party(['ann', 'bob']);
  await start(COOP);
  await ann!.click('Your party: 2 of 6. Open the party screen');
  await ann!.click('Call it off');
  assert.ok(!ann!.shown('trip-card'));
  assert.deepEqual([ann!.text('social-note'), ann!.said], ['The trip is called off.', []]);
}
{
  // Hand over the lead, open the party, join it as a friend.
  const { hub, tab, pass, pages: [ann, bob] } = await party(['ann', 'bob']);
  await ann!.click('Your party: 2 of 6. Open the party screen');
  await ann!.click('My friends');
  hub.player('dan').befriend('ann');
  const dan = await tab('dan');
  await dan.click('Friends and party');
  await pass(1000);
  await dan.click('Join party: Ann');
  assert.match(dan.text('party-head'), /3\/6/);
  await ann!.click('More about Bob');
  await ann!.click('Make leader: Bob');
  assert.ok(bob!.has('Travel') && !ann!.has('Travel'), 'only the leader picks the game');
  await dan.click('Party');
  await dan.click('Leave the party');
  assert.ok(!dan.shown('party-bar'));
  assert.ok(!dan.said.includes('You are not in the party any more.'), 'they know: they did it');
}
{
  // Accepting while in a party asks first. "Not now" is told to the hub.
  const { hub, pages: [, bob] } = await party(['ann', 'bob']);
  hub.player('dan').befriend('bob');
  await hub.plaza('dan').social.party.invite('bob');
  await hub.realtime.flush();
  await settle();
  bob!.yes = false;
  await bob!.click('Accept');
  assert.equal(bob!.asked.at(-1)!.question, 'Leave your party?');
  assert.ok(bob!.shown('invite-card'), 'the invite is still there');
  assert.equal(hub.calls('party.respond').length, 1);
  await bob!.click('Not now');
  assert.ok(!bob!.shown('invite-card'));
  assert.deepEqual(hub.calls('party.respond').at(-1)!.body, { inviteId: 'invite-2', accept: false });
}
{
  // An invite that ran out goes away by itself, and one the hub no longer knows says so.
  const w = world();
  w.hub.player('ann').befriend('bob');
  const bob = await w.tab('bob');
  await w.hub.plaza('ann').social.party.invite('bob');
  await w.hub.realtime.flush();
  await settle();
  w.hub.fail('party.respond', { error: 'invite_invalid' });
  await bob.click('Accept');
  assert.ok(!bob.shown('invite-card'));
  assert.ok(bob.said.includes('This invite is not open any more.'));
  await w.pass(61_000);
  await w.hub.plaza('ann').social.party.invite('bob');
  await w.hub.realtime.flush();
  await settle();
  assert.ok(bob.shown('invite-card'));
  await w.pass(10 * 60_000);
  assert.ok(!bob.shown('invite-card'));
}

{
  // Answered in another tab: the card goes there too.
  const w = world();
  w.hub.player('ann').befriend('bob');
  const bob = await w.tab('bob');
  const second = await w.tab('bob');
  await w.hub.plaza('ann').social.party.invite('bob');
  await w.hub.realtime.flush();
  await settle();
  assert.ok(bob.shown('invite-card') && second.shown('invite-card'));
  await second.click('Not now');
  await w.pass(46_000);
  assert.ok(!bob.shown('invite-card'), 'an invite that is over leaves no card behind');
  assert.equal(bob.text('social-badge'), '');
}

// ---------- Two tabs, a hidden tab, a tab that is busy

{
  const { pages: [, bob], start, tab, pass } = await party(['ann', 'bob']);
  await bob!.look(false);
  const second = await tab('bob');
  const travel = await start(COOP);
  await pass(3000);
  assert.equal(bob!.launches.length, 0, 'the hidden tab waits');
  assert.deepEqual(second.launches, [{ game: COOP, ranked: false, travel }], 'the visible one goes');
  assert.ok(!bob!.shown('trip-card'), 'the seat is taken: no banner is left behind');
  await bob!.look(true);
  await pass(5000);
  assert.equal(bob!.launches.length, 0, 'looking at the first tab later does not end the run in the second');
  assert.ok(bob!.has('Rejoin'));
}
{
  // Hidden for a while: three whole seconds from the moment the player is back.
  const { pages: [, bob], start, pass } = await party(['ann', 'bob']);
  await start(COOP);
  await pass(2000);
  await bob!.look(false);
  await pass(60_000);
  assert.equal(bob!.launches.length, 0);
  await bob!.look(true);
  await pass(2000);
  assert.equal(bob!.launches.length, 0);
  assert.ok(bob!.shown('trip-card'));
  await pass(1000);
  assert.equal(bob!.left, COOP);
}
{
  // Hidden while the leader called it off: nothing starts, and the page says why.
  const { hub, pages: [ann, bob], start, pass } = await party(['ann', 'bob']);
  await start(COOP);
  await ann!.click('Stay here');
  await bob!.look(false);
  await ann!.click('Your party: 2 of 6. Open the party screen');
  await ann!.click('Call it off');
  await bob!.look(true);
  await pass(5000);
  assert.equal(bob!.launches.length, 0);
  assert.ok(bob!.said.includes('The trip was called off.'));
  assert.equal(hub.calls('portal.enter').length, 0);
}
{
  // The login screen, a launch or a question is up: the countdown waits for it.
  const { pages: [, bob], start, pass } = await party(['ann', 'bob']);
  bob!.busy = true;
  await start(COOP);
  await pass(20_000);
  assert.equal(bob!.launches.length, 0);
  bob!.busy = false;
  await pass(3100);
  assert.equal(bob!.launches.length, 1);
}
{
  // The job list, the arcade picker or the feedback window lies over the card, before it comes or after.
  const { pages: [, bob], start, seat, pass } = await party(['ann', 'bob']);
  const other = bob!.do(() => (document as unknown as PageDocument).createElement('button'));
  bob!.page.app.append(other);
  other.focus();
  bob!.busy = true;
  await start(COOP);
  await pass(1000);
  assert.equal(bob!.page.document.activeElement, other, 'the card takes no focus out of the window over it');
  assert.deepEqual([bob!.key('Escape'), bob!.pad(PAD.Y), bob!.do(() => bob!.screens.back())], [false, false, false], 'the keys are for that window');
  assert.equal(await seat('bob'), 'held', 'nobody says no to a trip they cannot see');

  bob!.busy = false;
  await pass(2000);
  assert.ok(bob!.page.app.querySelector('.trip-card')!.contains(bob!.page.document.activeElement), 'now the next Tab reaches the button');
  assert.ok(bob!.shown('trip-key'));
  bob!.busy = true;
  await pass(1000);
  assert.match(bob!.text('trip-line'), /This waits until you close the window\./, 'and it says so');
  assert.deepEqual([bob!.shown('trip-seconds'), bob!.shown('trip-key'), bob!.has('Stay here')], [false, false, true], 'Esc is for that window');
  bob!.busy = false;
  await pass(100);
  assert.deepEqual([bob!.text('trip-seconds'), bob!.shown('trip-key')], ['3', true]);
  await pass(2800);
  assert.equal(bob!.launches.length, 0, 'three whole seconds start again');
  await pass(200);
  assert.equal(bob!.launches.length, 1);
}
{
  // The same for the 18+ question. A press on its button counts wherever the button can be reached.
  const { hub, pages: [, bob], start, seat, pass } = await party(['ann', 'bob']);
  hub.player('ann').matureOk = true;
  bob!.busy = true;
  await start(ADULT);
  assert.equal(bob!.page.document.activeElement, null);
  assert.deepEqual([bob!.key('Escape'), bob!.pad(PAD.B)], [false, false]);
  assert.equal(await seat('bob'), 'held');
  bob!.busy = false;
  await pass(1000);
  assert.ok(bob!.page.app.querySelector('.trip-card')!.contains(bob!.page.document.activeElement));
  bob!.busy = true;
  await pass(1000);
  await bob!.click('Stay here');
  assert.equal(await seat('bob'), 'declined');
}
{
  // A refusal has had the focus. When a window over it closes, the focus stays where the player has it by now.
  const { hub, pages: [, bob], start, pass } = await party(['ann', 'bob']);
  await start(COOP);
  hub.fail('portal.enter', { error: 'in_game' }, 2);
  await pass(3000);
  assert.equal(bob!.page.document.activeElement, bob!.page.app.querySelector('.trip-card'));
  bob!.busy = true;
  await pass(1000);
  const toggle = bob!.page.app.querySelector('.social-btn')!;
  toggle.focus();
  bob!.busy = false;
  await pass(1000);
  assert.equal(bob!.page.document.activeElement, toggle);
}
for (const jump of [120_000, -120_000]) {
  // The computer slept, the page hung, or the clock was set: nobody has seen those seconds.
  const { clock, pages: [, bob], start, pass } = await party(['ann', 'bob']);
  await start(COOP);
  await pass(500);
  clock.jump(jump);
  await pass(1600);
  assert.equal(bob!.launches.length, 0, 'time that nobody saw does not count');
  assert.equal(bob!.text('trip-seconds'), '1');
  await pass(1500);
  assert.equal(bob!.launches.length, 1, 'and it adds none');
}

// ---------- A seat that waits when the plaza opens

{
  const { pages: [, bob], start, tab, pass } = await party(['ann', 'bob']);
  bob!.do(() => bob!.screens.close());
  await start(COOP);
  const again = await tab('bob');
  assert.match(again.text('trip-card'), /Going to Sproto Coop Battle/);
  await pass(3000);
  assert.equal(again.left, COOP);
}

{
  // Before the plaza is joined there is no socket, and a beat only every 45 seconds: the page has to ask by
  // itself, at the start (the seat, and the leader's instance for the join) and when the player comes back to it.
  const { hub, pages: [ann, bob], start, tab, pass } = await party(['ann', 'bob']);
  bob!.do(() => bob!.screens.close());
  await start(COOP);
  await ann!.click('Stay here');
  const early = await tab('bob', { place: false });
  assert.ok(early.shown('trip-card'), 'the seat is found without any news');
  assert.equal(early.screens.leaderShard(), 'shard-ann');
  await early.look(false);
  await hub.plaza('ann').social.party.cancelTravel();
  await early.look(true);
  await pass(5000);
  assert.equal(early.launches.length, 0, 'called off while the page was hidden and heard nothing');
}

// ---------- 18+

{
  const { hub, pages: [, bob], start, seat, pass } = await party(['ann', 'bob', 'cat']);
  hub.player('ann').matureOk = true;
  await start(ADULT);
  assert.match(bob!.text('trip-card'), /18 or older/);
  await pass(30_000);
  assert.equal(bob!.launches.length, 0, 'nobody is moved to an 18+ game without a yes');
  await bob!.click('Stay here');
  assert.equal(await seat('bob'), 'declined');
}
{
  // Yes: stored on the account first, then the trip.
  const { hub, pages: [, bob], start, pass } = await party(['ann', 'bob']);
  await start(ADULT);
  await bob!.click('I am 18 or older');
  assert.deepEqual(hub.calls('account.mature_set').map((call) => [call.userId, call.body]), [['bob', { ok: true }]]);
  assert.equal(bob!.saidMature, 1, 'the portals know it too');
  assert.equal(bob!.left, ADULT);
  assert.equal(bob!.launches[0]!.confirm, undefined);
  await pass(1000);
}
{
  // The hub cannot store the answer: the player cannot go, and is told so.
  const { hub, pages: [, bob], start, seat } = await party(['ann', 'bob']);
  for (const how of [{ error: 'unsupported' }, { error: 'rpc_failed', status: 404 }]) {
    hub.fail('account.mature_set', how);
    await start(ADULT);
    await bob!.click('I am 18 or older');
    assert.equal(bob!.saidMature, 0);
    assert.match(bob!.text('trip-card'), /You cannot go to this game yet/);
    assert.equal(bob!.launches.length, 0);
    await bob!.click('Stay here');
    assert.equal(await seat('bob'), 'declined');
  }
}

// ---------- Every refusal of portal.enter (§5.6)

const refusals: [code: string, text: RegExp, yes: string, then: (tab: Tab, calls: number) => void | Promise<void>][] = [
  ['unauthorized', /log in again/, 'Log in', (tab) => assert.equal(tab.signIns, 1)],
  ['not_on_travel', /not on this trip any more/, 'Show my party', (tab) => assert.ok(tab.shown('social-panel') && tab.has('Leave the party'))],
  ['travel_wrong_game', /somewhere else now/, 'Show my party', (tab) => assert.ok(tab.shown('social-panel'))],
  ['travel_closed', /trip is over/, 'OK', (tab) => assert.ok(!tab.shown('trip-card'))],
  ['already_travelling', /already on this trip/, 'Rejoin', (tab) => assert.equal(tab.launches.at(-1)!.confirm, true)],
  ['in_game', /game open in another window/, 'Leave your game and join', (tab) => assert.equal(tab.launches.at(-1)!.confirm, true)],
  ['GATE_LOCKED', /still locked for you/, 'Stay here', (tab) => assert.ok(!tab.shown('trip-card'))],
  ['rate_limited', /Not so fast/, 'Try again', (tab) => assert.equal(tab.launches.at(-1)!.confirm, undefined)],
  ['unsupported', /switched off/, 'OK', (tab) => assert.ok(!tab.shown('trip-card'))],
  ['something_new', /did not work/, 'Try again', (tab) => assert.equal(tab.launches.length, 2)],
];
for (const [code, text, yes, then] of refusals) {
  const { hub, pages: [, bob], start, pass } = await party(['ann', 'bob']);
  await start(COOP);
  hub.fail('portal.enter', { error: code });
  // Ann's page is not part of this.
  hub.fail('portal.enter', { error: code });
  await pass(3000);
  assert.match(bob!.text('trip-card'), text, code);
  assert.ok(!bob!.text('trip-card').includes(code), 'a code never reaches the player');
  assert.deepEqual(bob!.launches.map((one) => one.confirm), [undefined]);
  await pass(20_000);
  assert.equal(bob!.launches.length, 1, `${code}: nothing tries again by itself`);
  await bob!.click(yes);
  await then(bob!, bob!.launches.length);
}
{
  // The server's own 18+ refusal, for a page that thought the account had said yes.
  const { hub, pages: [, bob], start, pass } = await party(['ann', 'bob']);
  await start(COOP);
  hub.fail('portal.enter', { error: 'mature_required' }, 2);
  await pass(3000);
  assert.match(bob!.text('trip-card'), /18 or older. Do you want to go/);
  await bob!.click('I am 18 or older');
  assert.equal(bob!.left, COOP, 'asks, then tries again');
}
// A yes to "that run ends" is for one try. When that one fails, another run may be open by the next, so the hub asks again.
for (const [then, button] of [['rate_limited', 'Try again'], ['mature_required', 'I am 18 or older']] as const) {
  const { hub, pages: [, bob], start, pass } = await party(['ann', 'bob']);
  await start(COOP);
  hub.fail('portal.enter', { error: 'in_game' }, 2);
  await pass(3000);
  hub.fail('portal.enter', { error: then });
  await bob!.click('Leave your game and join');
  assert.equal(bob!.launches.at(-1)!.confirm, true);
  hub.fail('portal.enter', { error: 'in_game' });
  await bob!.click(button);
  assert.deepEqual(bob!.launches.map((one) => one.confirm), [undefined, true, undefined], then);
  assert.match(bob!.text('trip-card'), /That run ends if you go/, then);
  assert.equal(bob!.left, null, then);
}
{
  // "Not now" to a seat that another page uses must not take it away there.
  const { hub, pages: [, bob], start, pass, seat } = await party(['ann', 'bob']);
  const travel = await start(COOP);
  const page = hub.page(COOP, { hash: await hub.enter(COOP, { player: 'bob', travel }), device: 'bob' });
  await inPage.run(new Page(), () => createHubSdk(page.env).init(COOP));
  await hub.realtime.flush();
  await settle();
  assert.ok(bob!.has('Rejoin'), 'the seat was taken on another page');
  await pass(4000);
  assert.equal(bob!.launches.length, 0);
  assert.equal(await seat('bob'), 'entered');
  await bob!.click('Rejoin');
  assert.deepEqual(bob!.asked.map((one) => one.question), ['Rejoin here?'], 'the other page still plays');
  assert.deepEqual(bob!.launches, [{ game: COOP, ranked: false, travel }, { game: COOP, ranked: false, travel, confirm: true }]);
}

// ---------- Rejoin: asks the hub first, and the player only when a run may end

{
  /** Bob's seat was used by another page, and the hub refuses his first try to come back like this. */
  const back = async (refusal: { error: string; inUse?: boolean }) => {
    const w = await party(['ann', 'bob']);
    const bob = w.pages[1]!;
    const travel = await w.start(COOP);
    await w.hub.enter(COOP, { player: 'bob', travel });
    await w.hub.realtime.flush();
    await settle();
    w.hub.fail('portal.enter', refusal);
    return { ...w, bob, confirms: () => bob.launches.map((one) => one.confirm) };
  };
  {
    const { bob, confirms } = await back({ error: 'already_travelling', inUse: false });
    await bob.click('Rejoin');
    assert.deepEqual([confirms(), bob.asked.length, bob.left], [[undefined, true], 0, COOP], 'no page plays there any more: nothing to ask');
  }
  {
    const { bob, hub, confirms } = await back({ error: 'already_travelling', inUse: false });
    hub.fail('portal.enter', { error: 'rate_limited' });
    hub.fail('portal.enter', { error: 'already_travelling', inUse: true });
    bob.yes = false;
    await bob.click('Rejoin');
    await bob.click('Try again');
    assert.deepEqual([confirms(), bob.asked.length], [[undefined, true, undefined], 1], 'the seat is in use by now: the player is asked');
  }
  // An older hub does not say whether the seat is in use.
  for (const inUse of [{ inUse: true }, {}]) {
    const { bob, confirms, seat } = await back({ error: 'already_travelling', ...inUse });
    bob.yes = false;
    await bob.click('Rejoin');
    assert.deepEqual(bob.asked, [{ question: 'Rejoin here?', detail: 'Your game may still be open in another window. It closes there.' }]);
    assert.deepEqual(confirms(), [undefined], 'no: the run in the other window goes on');
    assert.equal(await seat('bob'), 'entered');
    assert.ok(bob.has('Rejoin') && !bob.shown('trip-card'));
    await bob.click('Rejoin', true);
    assert.deepEqual([bob.asked.length, confirms()], [1, [undefined]], 'the second press on the answer does not go on to the bar under it');
  }
  for (const yes of [false, true]) {
    // Enter twice on "Rejoin": the question has come up meanwhile, with the focus on yes. It is asked again, and that answer counts.
    const { bob, confirms, seat } = await back({ error: 'already_travelling', inUse: true });
    bob.hasty = true;
    bob.yes = yes;
    await bob.click('Rejoin');
    assert.deepEqual([bob.asked.length, confirms()], [2, yes ? [undefined, true] : [undefined]]);
    if (!yes) assert.equal(await seat('bob'), 'entered', 'the run in the other window goes on');
  }
  {
    // Another game of theirs is running: its run would end.
    const { bob, hub, confirms, seat } = await back({ error: 'in_game' });
    await bob.click('Rejoin');
    assert.match(bob.text('trip-card'), /game open in another window. That run ends if you go/);
    assert.deepEqual([confirms(), bob.asked.length], [[undefined], 0]);
    await bob.click('Not now');
    assert.equal(await seat('bob'), 'entered', 'the seat is not given back');
    hub.fail('portal.enter', { error: 'in_game' });
    await bob.click('Rejoin');
    await bob.click('Leave your game and join');
    assert.deepEqual([confirms(), bob.left], [[undefined, undefined, true], COOP]);
  }
  {
    // Anything else that goes wrong leaves the seat alone too.
    const { bob, hub, seat } = await back({ error: 'rate_limited' });
    await bob.click('Rejoin');
    assert.ok(bob.has('Try again') && !bob.has('Stay here'));
    assert.equal(bob.key('Escape'), true);
    assert.equal(await seat('bob'), 'entered');
    assert.equal(hub.calls('party.stay').length, 0);
  }
}
{
  // What starts by itself never ends a run, whatever the hub says about the seat.
  const { hub, pages: [, bob], start, pass } = await party(['ann', 'bob']);
  await start(COOP);
  hub.fail('portal.enter', { error: 'already_travelling', inUse: false }, 2);
  await pass(20_000);
  assert.deepEqual([bob!.launches.map((one) => one.confirm), bob!.asked.length], [[undefined], 0]);
}

// ---------- Who goes, and what is said about it

{
  const { hub, clock, pages: [ann, bob, cat], pass } = await party(['ann', 'bob', 'cat']);
  await ann!.click('Travel');
  await ann!.click('Go to Sproto Fighter');
  assert.equal(ann!.text('social-title'), 'Who goes?');
  assert.match(ann!.text('social-body'), /room for 2. Pick one friend/);
  assert.ok(ann!.has('Go with 1 friend'), 'as many as fit are picked already');
  await ann!.click('Cat comes along');
  // The second press of a double tap does not take the pick back. The next one that is meant does.
  for (const wait of [0, 399]) {
    clock.jump(wait);
    await ann!.click('Cat comes along', true);
    assert.ok(ann!.has('Go with 1 friend'), String(wait));
  }
  await ann!.click('Cat comes along');
  assert.ok(ann!.has('Go alone'));
  // Another name at once is another pick.
  await ann!.click('Bob comes along', true);
  await ann!.click('Cat comes along', true);
  await ann!.click('Go with 1 friend');
  assert.deepEqual(hub.calls('party.travel').at(-1)!.body, { game: FIGHTER, members: ['cat'] });
  assert.ok(cat!.shown('trip-card') && !bob!.shown('trip-card'));
  await pass(1000);
}
{
  // Somebody cannot come, a game is closed, the party is too small: each in words, and codes stay away.
  const { hub, pages: [ann] } = await party(['ann', 'bob', 'cat']);
  await ann!.click('Travel');
  for (const [failure, text] of [
    [{ error: 'game_unavailable', code: 'closed_for_now' }, /closed right now/],
    [{ error: 'party_too_small', min: 4 }, /at least 4 players/],
    [{ error: 'maintenance' }, /being updated/],
    [{ error: 'brand_new_code' }, /did not work/],
    [{ error: 'members_unavailable', userIds: ['bob'] }, /cannot come/],
  ] as const) {
    hub.fail('party.travel', failure);
    await ann!.click('Go to Sproto Coop Battle');
    assert.match(ann!.text('social-note'), text);
  }
  assert.match(ann!.text('social-body'), /BobCannot come right now.*CatComes with you/);
}
for (const others of [[], ['bob']]) {
  // It is the leader who cannot go. The refusal names them, and their own view of the party says why.
  const { hub, pages: [ann] } = await party(['ann', 'bob', 'cat']);
  await ann!.click('Travel');
  hub.fail('party.travel', { error: 'members_unavailable', userIds: ['ann', ...others] });
  ann!.edit = (rpc, answer) => {
    const { party: view } = answer as { party?: object };
    return rpc === 'party.get' && view ? { ...(answer as object), party: { ...view, blocked: { game: COOP, code: 'gate_locked' } } } : answer;
  };
  await ann!.click('Go to Sproto Coop Battle');
  assert.equal(ann!.text('social-note'), 'Sproto Coop Battle is still locked for you, so you cannot come along.');
  assert.equal(ann!.text('social-title'), others.length ? 'Who goes?' : 'Travel', 'another pick only helps when somebody else cannot come');
  if (others.length) assert.match(ann!.text('social-body'), /BobCannot come right now.*CatComes with you/);
}
{
  // Left out of the trip: only that player sees why.
  const { hub, pages: [ann, bob], pass, start } = await party(['ann', 'bob', 'cat']);
  bob!.do(() => bob!.screens.close());
  await pass(160_000);
  await start(COOP);
  await ann!.click('Stay here');
  const back = await hub.plaza('bob').social.party.get();
  assert.equal(back?.blocked?.code, 'away');
}
{
  // The leader names somebody who is away: nothing starts, the leader learns who, and only that
  // player reads why.
  const { hub, tab, pages: [, bob, cat], pass } = await party(['ann', 'bob', 'cat']);
  bob!.do(() => bob!.screens.close());
  await pass(160_000);
  const refused = await hub.plaza('ann').social.party.travel(COOP, { members: ['bob', 'cat'] }).then(() => null, (error: { code: string }) => error.code);
  assert.equal(refused, 'members_unavailable');
  const own = async (id: string) => (await hub.plaza(id).rpc<{ party: { blocked?: { code: string } } }>('party.get')).party.blocked?.code;
  assert.deepEqual([await own('bob'), await own('cat'), await own('ann')], ['away', undefined, undefined]);
  assert.ok(!cat!.text('social-body').includes('You were away'));
  const again = await tab('bob');
  await again.click('Your party: 3 of 6. Open the party screen');
  assert.match(again.text('social-body'), /You were away when your party picked Sproto Coop Battle\./);
  assert.ok(!cat!.shown('trip-card'), 'no trip was started');
}
{
  // A game without a room for parties.
  const { pages: [, bob], start } = await party(['ann', 'bob']);
  await start(SOLO);
  assert.match(bob!.text('trip-card'), /Everyone plays their own run/);
}

console.log('social screens OK');
