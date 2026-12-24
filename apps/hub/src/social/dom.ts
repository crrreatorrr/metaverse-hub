/** Small DOM helpers for the social screens. Text goes in as `textContent`, never as HTML. */

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export interface ButtonOptions {
  /** Names the button across redraws, so the focus finds it again. */
  key?: string;
  /** Read out instead of the text, when the text alone does not say for whom. */
  label?: string;
  look?: 'main' | 'quiet' | 'danger';
  /** The request behind it is on its way, or it cannot be used now. It keeps the focus. */
  off?: boolean;
  /** For a choice: is this one chosen? */
  pressed?: boolean;
}

export function button(text: string, run: () => void, options: ButtonOptions = {}): HTMLButtonElement {
  const node = el('button', `social-do ${options.look ?? 'main'}`, text);
  node.type = 'button';
  if (options.key) node.dataset.key = options.key;
  if (options.label) node.setAttribute('aria-label', options.label);
  if (options.pressed !== undefined) node.setAttribute('aria-pressed', String(options.pressed));
  if (options.off) node.setAttribute('aria-disabled', 'true');
  node.addEventListener('click', () => {
    if (!options.off) run();
  });
  return node;
}

/**
 * Replaces what is in `root`. A node that stays is not touched, so a field keeps its keyboard while the
 * list around it changes. A control that has the focus and is drawn again under the same key keeps the
 * focus; when it is gone, `root` takes it, so the keyboard does not fall back to the plaza.
 */
export function redraw(root: HTMLElement, nodes: readonly Node[]): void {
  const active = document.activeElement as HTMLElement | null;
  const inside = active !== null && active !== root && root.contains(active);
  const key = inside ? active.dataset.key : undefined;
  for (const child of Array.from(root.childNodes)) if (!nodes.includes(child)) child.remove();
  let next: Node | null = null;
  for (const node of [...nodes].reverse()) {
    if (node.parentNode !== root || node.nextSibling !== next) root.insertBefore(node, next);
    next = node;
  }
  if (!inside || root.contains(active)) return;
  byKey(root, key).focus({ preventScroll: true });
}

/** The control that is drawn under this key now, or `root` itself. */
export function byKey(root: HTMLElement, key: string | undefined): HTMLElement {
  return (key !== undefined && Array.from(root.querySelectorAll<HTMLElement>('[data-key]')).find((node) => node.dataset.key === key)) || root;
}
