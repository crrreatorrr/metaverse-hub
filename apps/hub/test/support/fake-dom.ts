// Just enough DOM for createChat (chat.ts) and the items panel (items-panel.ts) under tsx: elements with
// children, text, classes, attributes and listeners, a #hud, and window timers that never fire.

type Listener = (event: FakeEvent) => void;

export interface FakeEvent {
  key?: string;
  isComposing?: boolean;
  keyCode?: number;
  preventDefault(): void;
  stopPropagation(): void;
}

export class FakeElement {
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  className = '';
  hidden = false;
  value = '';
  type = '';
  placeholder = '';
  maxLength = 0;
  autocomplete = '';
  spellcheck = true;
  scrollTop = 0;
  scrollHeight = 0;
  id = '';
  title = '';
  src = '';
  alt = '';
  readonly dataset: Record<string, string> = {};
  private text = '';
  private readonly attributes = new Map<string, string>();
  private readonly listeners = new Map<string, Listener[]>();
  readonly style: Record<string, string> & { setProperty(name: string, value: string): void } = Object.assign(
    Object.create(null) as Record<string, string>,
    { setProperty(): void {} },
  );
  readonly classList = {
    add: (...names: string[]) => this.setClasses((set) => names.forEach((n) => set.add(n))),
    remove: (...names: string[]) => this.setClasses((set) => names.forEach((n) => set.delete(n))),
    toggle: (name: string, on?: boolean) => this.setClasses((set) => ((on ?? !set.has(name)) ? set.add(name) : set.delete(name))),
    contains: (name: string) => this.className.split(/\s+/).includes(name),
  };

  constructor(readonly tagName: string, private readonly doc: FakeDocument) {}

  private setClasses(change: (set: Set<string>) => void): void {
    const set = new Set(this.className.split(/\s+/).filter(Boolean));
    change(set);
    this.className = [...set].join(' ');
  }

  get textContent(): string {
    return this.children.length ? this.children.map((c) => c.textContent).join('') : this.text;
  }

  set textContent(value: string) {
    this.children = [];
    this.text = value;
  }

  get firstElementChild(): FakeElement | null {
    return this.children[0] ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.parent = this;
      this.children.push(node);
    }
  }

  replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) child.parent = null;
    this.children = [];
    this.text = '';
    this.append(...nodes);
  }

  remove(): void {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  dispatch(type: string, init: Partial<FakeEvent> = {}): void {
    const event: FakeEvent = { preventDefault() {}, stopPropagation() {}, ...init };
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }

  focus(): void {
    this.doc.activeElement = this;
  }

  blur(): void {
    if (this.doc.activeElement === this) this.doc.activeElement = null;
    this.dispatch('blur');
  }

  contains(node: FakeElement | null): boolean {
    for (let at = node; at; at = at.parent) if (at === this) return true;
    return false;
  }

  scrollIntoView(): void {}

  /** `tag` or `.class`. */
  querySelectorAll(selector: string): FakeElement[] {
    if (selector.startsWith('.')) return this.findAll(selector.slice(1));
    return this.children.flatMap((child) => [...(child.tagName === selector ? [child] : []), ...child.querySelectorAll(selector)]);
  }

  /** The text and every attribute a person or a screen reader could meet, hidden parts included. */
  dump(): string {
    const own = [this.className, this.id, this.title, this.alt, this.src, this.text, ...this.attributes.values(), ...Object.values(this.dataset)];
    return [...own, ...this.children.map((child) => child.dump())].join('\n');
  }

  /** Every descendant (depth first) whose class list has `name`. */
  findAll(name: string): FakeElement[] {
    const found: FakeElement[] = [];
    for (const child of this.children) {
      if (child.classList.contains(name)) found.push(child);
      found.push(...child.findAll(name));
    }
    return found;
  }
}

export class FakeDocument {
  activeElement: FakeElement | null = null;
  readonly hud = new FakeElement('div', this);

  createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }

  querySelector(selector: string): FakeElement | null {
    return selector === '#hud' ? this.hud : null;
  }
}

/** Installs document, window timers and HTMLElement on globalThis; returns the document. */
export function installFakeDom(): FakeDocument {
  const doc = new FakeDocument();
  const g = globalThis as Record<string, unknown>;
  g.document = doc;
  g.HTMLElement = FakeElement;
  g.window = { setTimeout: () => 0, clearTimeout: () => undefined };
  return doc;
}
