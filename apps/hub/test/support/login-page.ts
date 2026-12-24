// The plaza's page up to its login gate, under Node: the real entry script (bundled with esbuild), the
// real markup of hub/index.html on a small DOM, and one browser tab with history and storage. The
// plaza's large chunk is a counter. Nothing here draws: layout is checked in a browser.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, type Plugin } from 'esbuild';
import { createHubBackend, type HubBackend } from './hub-backend';

const src = resolve(dirname(fileURLToPath(import.meta.url)), '../../src');
const sdk = resolve(src, '../../../packages/hub-sdk/src');
const html = readFileSync(resolve(src, '../hub/index.html'), 'utf8');

const pagePlugin = (plaza: string): Plugin => ({
  name: 'hub-page',
  setup(bundle) {
    bundle.onResolve({ filter: /\.css$/ }, () => ({ path: 'css', namespace: 'stub' }));
    bundle.onResolve({ filter: /^\.\.\/\.\.\/main$/ }, () => ({ path: 'plaza', namespace: 'stub' }));
    bundle.onResolve({ filter: /^\.{1,2}\/audio$/ }, () => ({ path: 'audio', namespace: 'stub' }));
    bundle.onResolve({ filter: /^@metaverse\/hub-sdk$/ }, () => ({ path: resolve(sdk, 'index.ts') }));
    bundle.onResolve({ filter: /^@metaverse\/hub-sdk\/touch$/ }, () => ({ path: resolve(sdk, 'entry/touch.ts') }));
    const stubs: Record<string, string> = {
      css: '',
      plaza: `globalThis.plazaDownloads += 1; if (globalThis.plazaFails) throw new Error("offline");\n${plaza}`,
      audio: 'export const audio = { play() {}, onSettingsChange() {}, muted: false, volume: () => 1 };',
    };
    bundle.onLoad({ filter: /.*/, namespace: 'stub' }, ({ path }) => ({ contents: stubs[path], loader: 'ts', resolveDir: src }));
  },
});

/** The page's script. `plaza` is what stands in for the plaza's chunk. */
const bundlePage = (plaza = '') => build({
  entryPoints: [resolve(src, 'realms/plaza/entry.ts')],
  bundle: true,
  write: false,
  metafile: true,
  format: 'esm',
  target: 'es2022',
  plugins: [pagePlugin(plaza)],
  define: { 'import.meta.env': JSON.stringify({ DEV: false }), __NAKAMA_SERVER_KEY__: '"test-key"', __HUB_BUILD__: '"test"' },
});
export const pageScript = async (plaza: string): Promise<string> => (await bundlePage(plaza)).outputFiles[0]!.text;

const bundled = await bundlePage();
const script = bundled.outputFiles[0]!.text;
/** Every file of the entry script. The plaza's chunk is not among them. */
export const entryFiles = Object.keys(bundled.metafile.inputs);

type Handler = (event: PageEvent) => void;
interface PageEvent {
  type: string;
  target: PageElement | null;
  key?: string;
  state?: unknown;
  preventDefault(): void;
}

class Listeners {
  private readonly handlers = new Map<string, Handler[]>();
  addEventListener(type: string, handler: Handler): void {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), handler]);
  }
  removeEventListener(type: string, handler: Handler): void {
    this.handlers.set(type, (this.handlers.get(type) ?? []).filter((known) => known !== handler));
  }
  emit(type: string, extra: Partial<PageEvent> = {}): void {
    const event: PageEvent = { type, target: null, preventDefault() {}, ...extra };
    for (const handler of this.handlers.get(type) ?? []) handler(event);
  }
}

export class PageElement extends Listeners {
  parent: PageElement | null = null;
  nodes: (PageElement | string)[] = [];
  readonly attributes = new Map<string, string>();
  // Kept in the attributes, by the accessors below the class.
  declare id: string;
  declare className: string;
  declare type: string;
  declare hidden: boolean;
  declare disabled: boolean;
  declare maxLength: number;
  readonly dataset: Record<string, string> = {};
  readonly style = { setProperty(): void {}, removeProperty(): void {} };
  scrollTop = 0;
  scrollHeight = 0;
  value = '';
  readOnly = false;
  noValidate = false;
  spellcheck = true;
  readonly classList = {
    add: (name: string) => this.classes((set) => set.add(name)),
    remove: (name: string) => this.classes((set) => set.delete(name)),
    toggle: (name: string, on: boolean) => this.classes((set) => (on ? set.add(name) : set.delete(name))),
  };

  constructor(readonly tagName: string) {
    super();
  }

  private classes(change: (set: Set<string>) => unknown): void {
    const set = new Set(this.className.split(/\s+/).filter(Boolean));
    change(set);
    this.className = [...set].join(' ');
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
    if (name.startsWith('data-')) this.dataset[name.slice(5)] = value;
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  toggleAttribute(name: string, on: boolean): void {
    if (on) this.setAttribute(name, '');
    else this.removeAttribute(name);
  }

  get textContent(): string {
    return this.nodes.map((node) => (typeof node === 'string' ? node : node.textContent)).join('');
  }
  set textContent(value: string) {
    this.nodes = value ? [value] : [];
  }

  private place(at: number, nodes: (PageElement | string)[]): void {
    for (const node of nodes) if (node instanceof PageElement) node.parent = this;
    this.nodes.splice(at, 0, ...nodes);
  }
  append(...nodes: (PageElement | string)[]): void {
    this.place(this.nodes.length, nodes);
  }
  prepend(...nodes: PageElement[]): void {
    this.place(0, nodes);
  }
  before(...nodes: PageElement[]): void {
    this.parent!.place(this.parent!.nodes.indexOf(this), nodes);
  }
  after(...nodes: PageElement[]): void {
    this.parent!.place(this.parent!.nodes.indexOf(this) + 1, nodes);
  }
  replaceChildren(...nodes: PageElement[]): void {
    this.nodes = [];
    this.append(...nodes);
  }

  insertBefore(node: PageElement, next: PageElement): void {
    next.before(node);
  }
  get children(): PageElement[] {
    return this.nodes.filter((node) => node instanceof PageElement);
  }
  contains(node: unknown): boolean {
    return this.all().includes(node as PageElement);
  }
  get ownerDocument(): Document {
    return globalThis.document;
  }

  /** This element and everything in it, in order. */
  all(): PageElement[] {
    return [this, ...this.nodes.flatMap((node) => (typeof node === 'string' ? [] : node.all()))];
  }
  /** Attributes only, as in `[data-guest-only]`. The rest finds nothing. */
  querySelectorAll(selector: string): PageElement[] {
    return this.all().filter((node) => node !== this && node.hasAttribute(selector.slice(1, -1)));
  }
  querySelector(selector: string): PageElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  get shown(): boolean {
    return !this.hidden && (this.parent?.shown ?? true);
  }
  /** What a player can read here. */
  get visibleText(): string {
    // The words for short screens, which take the place of others (signin.css).
    if (/login-short/.test(this.className)) return '';
    if (this.hidden || this.attributes.get('aria-hidden') === 'true') return '';
    return this.nodes.map((node) => (typeof node === 'string' ? node : ` ${node.visibleText} `)).join('').replace(/\s+/g, ' ').trim();
  }
  focus(): void {
    (globalThis.document as unknown as { activeElement: PageElement }).activeElement = this;
    this.emit('focus');
  }
  setSelectionRange(): void {}
}

// Attributes that scripts read and write as properties.
for (const [name, attribute] of Object.entries({ id: 'id', className: 'class', htmlFor: 'for', type: 'type', autocomplete: 'autocomplete', autocapitalize: 'autocapitalize' })) {
  Object.defineProperty(PageElement.prototype, name, {
    get(this: PageElement) { return this.getAttribute(attribute) ?? ''; },
    set(this: PageElement, value: string) { this.setAttribute(attribute, value); },
  });
}
for (const name of ['hidden', 'disabled', 'required']) {
  Object.defineProperty(PageElement.prototype, name, {
    get(this: PageElement) { return this.hasAttribute(name); },
    set(this: PageElement, on: boolean) { this.toggleAttribute(name, on); },
  });
}
for (const [name, attribute] of [['maxLength', 'maxlength'], ['tabIndex', 'tabindex']] as const) {
  Object.defineProperty(PageElement.prototype, name, {
    get(this: PageElement) { return Number(this.getAttribute(attribute) ?? -1); },
    set(this: PageElement, value: number) { this.setAttribute(attribute, String(value)); },
  });
}

class PageButton extends PageElement {}
class PageInput extends PageElement {}
class PageForm extends PageElement {}

function element(tag: string): PageElement {
  const Kind = { button: PageButton, input: PageInput, form: PageForm }[tag] ?? PageElement;
  return new Kind(tag.toUpperCase());
}

/** Reads the page's own markup. It is well formed, so a small reader is enough. */
function parse(markup: string): PageElement {
  const root = element('body');
  let open = root;
  for (const [, tag, text] of markup.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<([^>]+)>|([^<]+)/g)) {
    if (text !== undefined) {
      if (text.trim()) open.append(text.replace(/\s+/g, ' '));
      continue;
    }
    if (tag!.startsWith('/')) {
      open = open.parent!;
      continue;
    }
    const name = /^[a-z0-9]+/.exec(tag!)![0];
    const node = element(name);
    for (const [, key, value] of tag!.slice(name.length).matchAll(/([a-z-]+)(?:="([^"]*)")?/g)) node.setAttribute(key!, value ?? '');
    open.append(node);
    if (!/^(?:img|input|br)$/.test(name)) open = node;
  }
  return root;
}
const body = /<body>([\s\S]*)<\/body>/.exec(html)![1]!;

export class Store {
  readonly map = new Map<string, string>();
  get length(): number { return this.map.size; }
  key(at: number): string | null { return [...this.map.keys()][at] ?? null; }
  getItem(key: string): string | null { return this.map.get(key) ?? null; }
  setItem(key: string, value: string): void { this.map.set(key, String(value)); }
  removeItem(key: string): void { this.map.delete(key); }
}

/** Waits of the pages run this many times faster. */
const SPEED = 100;
const realTimeout = globalThis.setTimeout;
const pause = (ms: number): Promise<void> => new Promise((done) => void realTimeout(done, ms));

export const HUB = 'https://hub.test/hub/';
export const GAME = 'https://play.hub.test/nobu/';

/** One browser tab. The game it was on is its first history entry. */
export class Tab {
  readonly local = new Store();
  readonly session = new Store();
  readonly history: { url: string; state: unknown }[] = [{ url: `${GAME}?room=ABCD`, state: null }];
  at = 0;
  /** Loads of the plaza's large chunk, over all pages of this tab. */
  plazaDownloads = 0;
  plazaFails = false;
  coarse = false;
  root = parse(body);
  private window = new Listeners();
  private loads = 0;
  private busy = 0;

  constructor(readonly backend: HubBackend = createHubBackend(), private readonly page = script) {}

  get url(): string {
    return this.history[this.at]!.url;
  }

  /** The page went to a game: its address. Null while the hub is open. */
  get left(): string | null {
    return this.url.startsWith(HUB) ? null : this.url;
  }

  /** Follows a link to the hub: `open('#signin=…')`. */
  async open(hash = ''): Promise<void> {
    this.history.splice(this.at + 1, Infinity, { url: `${HUB}${hash}`, state: null });
    this.at += 1;
    await this.load();
  }

  async load(): Promise<void> {
    this.root = parse(body);
    this.window = new Listeners();
    const { window: events } = this;
    const document = Object.assign(new Listeners(), {
      documentElement: Object.assign(element('html'), { clientHeight: 800, clientWidth: 400 }),
      body: this.root,
      activeElement: null as PageElement | null,
      createElement: element,
      getElementById: (id: string) => this.root.all().find((node) => node.id === id) ?? null,
      /** Ids only, which is all that the shell's session code asks for. */
      querySelector: (selector: string) => document.getElementById(selector.slice(1)),
    });
    const entry = () => this.history[this.at]!;
    const address = () => new URL(this.url);
    const location = {
      get href() { return address().href; },
      get hash() { return address().hash; },
      get pathname() { return address().pathname; },
      get search() { return address().search; },
      get hostname() { return address().hostname; },
      reload: () => { void this.load(); },
      assign: (url: string) => {
        const next = new URL(url, this.url).href;
        // With a hash, the address that is open already is a jump within the page. Without one it is a page load.
        if (next === this.url && next.includes('#')) return;
        if (next !== this.url) {
          this.history.splice(this.at + 1, Infinity, { url: next, state: null });
          this.at += 1;
        }
        if (next.startsWith(HUB)) void this.load();
      },
      replace: (url: string) => { this.history[this.at] = { url: new URL(url, this.url).href, state: null }; },
    };
    const history = {
      get state() { return entry().state; },
      replaceState: (state: unknown, _: string, url?: string) => { this.history[this.at] = { url: url ? new URL(url, this.url).href : this.url, state }; },
      pushState: (state: unknown, _: string, url?: string) => {
        this.history.splice(this.at + 1, Infinity, { url: url ? new URL(url, this.url).href : this.url, state });
        this.at += 1;
      },
      back: () => void this.back(),
    };
    const setTimeout = (run: () => void, ms = 0) => realTimeout(run, ms / SPEED);
    const window = Object.assign(events, {
      document, location, history, setTimeout, clearTimeout, sessionStorage: this.session, localStorage: this.local,
      navigator: { maxTouchPoints: this.coarse ? 5 : 0 },
      matchMedia: () => ({ matches: this.coarse }),
      requestAnimationFrame: () => 0,
      cancelAnimationFrame() {},
      scrollTo() {},
    });
    const globals: Record<string, unknown> = {
      window, document, location, history, setTimeout, sessionStorage: this.session, localStorage: this.local, navigator: window.navigator,
      HTMLElement: PageElement, HTMLButtonElement: PageButton, HTMLInputElement: PageInput, HTMLFormElement: PageForm,
      fetch: (input: string, init: RequestInit) => this.fetch(input, init),
      plazaFails: this.plazaFails,
    };
    for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    Object.defineProperty(globalThis, 'plazaDownloads', { configurable: true, get: () => this.plazaDownloads, set: (n: number) => { this.plazaDownloads = n; } });
    // A new address, so that Node runs the script again: a page load.
    this.loads += 1;
    await import(`data:text/javascript;base64,${Buffer.from(`${this.page}\n// ${this.loads} ${Math.random()}`).toString('base64')}`);
    await this.settle();
  }

  private async fetch(path: string, init: RequestInit): Promise<Response> {
    this.busy += 1;
    const headers = init.headers as Record<string, string>;
    try {
      const answer = await this.backend.handle({ path, body: JSON.parse(String(init.body)) as Record<string, unknown>, authorization: headers.Authorization ?? '' });
      if (!answer) {
        await new Promise<void>((done) => {
          if (init.signal?.aborted) done();
          else init.signal?.addEventListener('abort', () => done());
        });
        throw new Error('aborted');
      }
      return new Response(JSON.stringify(answer.body), { status: answer.status });
    } finally {
      this.busy -= 1;
    }
  }

  /** Until the page has nothing left to do but wait for `hold`. A request without an answer runs into its time limit first. */
  async settle(): Promise<void> {
    const end = Date.now() + 10_000;
    for (let quiet = 0; quiet < 3; quiet = this.busy > this.backend.holding ? 0 : quiet + 1) {
      if (Date.now() > end) throw new Error(`Still waiting for the hub (${this.backend.log.at(-1)?.call}): ${this.text}`);
      await pause(4);
    }
  }

  async back(): Promise<void> {
    this.at -= 1;
    // Within the page the browser only tells it. Between pages it would load one.
    if (this.url.startsWith(HUB)) this.window.emit('popstate', { state: this.history[this.at]!.state });
    await this.settle();
  }

  async hash(hash: string): Promise<void> {
    this.history.splice(this.at + 1, Infinity, { url: `${HUB}${hash}`, state: null });
    this.at += 1;
    this.window.emit('hashchange');
    await this.settle();
  }

  // ---------- What the player sees and does

  private get login(): PageElement {
    return this.root.all().find((node) => node.id === 'login')!;
  }
  get text(): string {
    return this.login.visibleText;
  }
  private shown(kind: typeof PageElement): PageElement[] {
    return this.login.all().filter((node) => node instanceof kind && node.shown);
  }
  /** Buttons of the card or the form, top to bottom, without the tabs and "Show". */
  get buttons(): string[] {
    return this.shown(PageButton).filter((node) => !/login-(?:tab|reveal)/.test(node.className)).map((node) => node.visibleText);
  }
  /** What is read out at once, because it is an alert. */
  get alerts(): string[] {
    return this.login.all().filter((node) => node.shown && node.getAttribute('role') === 'alert' && node.textContent).map((node) => node.visibleText);
  }
  /** The heading or the label of the field that has the focus. */
  get focused(): string {
    const node = (globalThis.document as unknown as { activeElement: PageElement | null }).activeElement;
    if (!node) return '';
    return node instanceof PageInput ? this.labelOf(node) : node.visibleText;
  }
  private labelOf(input: PageElement): string {
    return this.login.all().find((node) => node.getAttribute('for') === input.id)?.visibleText ?? '';
  }
  field(label: string): PageElement {
    const found = this.shown(PageInput).find((node) => this.labelOf(node).startsWith(label));
    if (!found) throw new Error(`No field "${label}" in: ${this.text}`);
    return found;
  }
  /** Types or pastes. A browser cuts it at `maxlength` and says nothing. */
  async type(label: string, value: string): Promise<void> {
    const input = this.field(label);
    input.value = input.maxLength < 0 ? value : value.slice(0, input.maxLength);
    input.emit('input');
    await this.settle();
  }
  /** Presses without waiting for what follows. */
  tap(label: string): void {
    const button = this.shown(PageButton).find((node) => node.visibleText === label && !node.className.includes('login-tab'));
    if (!button) throw new Error(`No button "${label}" in: ${this.text}`);
    if (button.disabled) throw new Error(`"${label}" is switched off`);
    button.emit('click');
    if (button.type !== 'submit') return;
    let form: PageElement | null = button;
    while (form && !(form instanceof PageForm)) form = form.parent;
    form!.emit('submit');
  }
  async press(label: string): Promise<void> {
    this.tap(label);
    await this.settle();
  }
  /** The tabs above the form. */
  async choose(mode: 'signup' | 'login'): Promise<void> {
    this.root.all().find((node) => node.id === `login-tab-${mode}`)!.emit('click');
    await this.settle();
  }
}

