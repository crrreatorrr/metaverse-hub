/**
 * Keeps the page informed about the on-screen keyboard. On `<html>`:
 * - `--kb`: CSS px at the bottom of the layout viewport that the keyboard covers. 0 when it is closed,
 *   and when the browser has already moved or shrunk the page to clear it.
 * - `--vvh`: the height left to see, in CSS px. Pinch zoom does not change it.
 * - `--vvt`: how far down the layout viewport that part starts. An iPhone slides the page under the keyboard.
 * - `data-keyboard="open"` while it is up.
 */

/**
 * The least height a keyboard takes. Browser toolbars that slide away and the shortcut bar an iPad
 * shows for a real keyboard take less; a phone's keyboard on its side takes about 160 px or more.
 */
const KEYBOARD_MIN = 120;
/** Space kept between a field and the edge of what can be seen. */
const FIELD_MARGIN = 8;

export interface ViewportReading {
  /** Height the page is laid out in (the root element's clientHeight). */
  layout: number;
  /** The most `layout` has been at this width with no keyboard up. */
  full: number;
  /** `visualViewport` height, offsetTop and scale. */
  height: number;
  offsetTop: number;
  scale: number;
  /** A text field has the focus, on a device with a touchscreen. */
  typing: boolean;
}

/**
 * Two ways a keyboard shows. iPhones, and Chrome on Android by default, keep the layout and shrink the
 * visual viewport over it. Other Android browsers shrink the layout too, so only the height it had
 * before gives the keyboard away; a window that is simply resized looks the same, hence `typing`.
 */
export function readKeyboard(view: ViewportReading): { open: boolean; covered: number; visible: number; top: number } {
  // Zooming in shrinks the visual viewport by the scale, so this undoes it.
  const visible = view.height * view.scale;
  const overlaid = view.layout - visible > KEYBOARD_MIN;
  const resized = view.full - view.layout > KEYBOARD_MIN && view.typing;
  // An iPhone may also slide the page up under the keyboard, which uncovers that much of its bottom.
  // Zoomed in, offsetTop says where the player panned instead.
  const top = view.scale > 1.01 ? 0 : view.offsetTop;
  return {
    open: overlaid || resized,
    covered: overlaid ? Math.max(0, Math.round(view.layout - top - visible)) : 0,
    visible: Math.round(visible),
    top: overlaid ? Math.max(0, Math.round(top)) : 0,
  };
}

const NOT_TYPED = /^(?:button|checkbox|color|file|hidden|image|radio|range|reset|submit)$/;

function textField(doc: Document): HTMLElement | null {
  const element = doc.activeElement as (HTMLElement & { type?: string }) | null;
  if (!element) return null;
  const tag = element.tagName.toLowerCase();
  if (tag === 'textarea' || element.isContentEditable) return element;
  return tag === 'input' && !NOT_TYPED.test(element.type ?? '') ? element : null;
}

/** Starts tracking. Returns the function that stops it and clears what it set. */
export function trackSoftKeyboard(win: Window = window): () => void {
  const doc = win.document;
  const root = doc.documentElement;
  const view = win.visualViewport;
  let width = 0;
  let full = 0;
  let open = false;
  let covered = -1;
  let visible = -1;
  let top = -1;
  let frame = 0;

  function update(): void {
    const layout = root.clientHeight;
    const field = textField(doc);
    if (root.clientWidth !== width || (!field && !open)) {
      width = root.clientWidth;
      full = layout;
    } else {
      full = Math.max(full, layout);
    }
    const next = readKeyboard({
      layout,
      full,
      height: view?.height ?? layout,
      offsetTop: view?.offsetTop ?? 0,
      scale: view?.scale ?? 1,
      typing: field !== null && (win.navigator?.maxTouchPoints ?? 0) > 0,
    });
    if (next.covered !== covered) {
      covered = next.covered;
      root.style.setProperty('--kb', `${covered}px`);
    }
    if (next.visible !== visible) {
      visible = next.visible;
      root.style.setProperty('--vvh', `${visible}px`);
    }
    if (next.top !== top) {
      top = next.top;
      root.style.setProperty('--vvt', `${top}px`);
    }
    if (next.open !== open) {
      open = next.open;
      if (open) root.dataset.keyboard = 'open';
      else {
        delete root.dataset.keyboard;
        // iPhones can leave the page where they slid it. The hub's own page never scrolls.
        win.scrollTo(0, 0);
      }
    }
  }

  /** Brings the field being typed in back into view. Its panel may just have shrunk around it. */
  function reveal(): void {
    const field = open ? textField(doc) : null;
    if (!field) return;
    const box = field.getBoundingClientRect();
    if (box.height === 0) return;
    const top = view?.offsetTop ?? 0;
    const bottom = top + (view?.height ?? root.clientHeight);
    if (box.top < top + FIELD_MARGIN || box.bottom > bottom - FIELD_MARGIN) field.scrollIntoView({ block: 'center' });
  }

  function onResize(): void {
    update();
    reveal();
  }

  // Focus moving between two fields passes through neither, so look once it has settled.
  function onFocus(): void {
    if (frame) return;
    frame = win.requestAnimationFrame(() => {
      frame = 0;
      onResize();
    });
  }

  view?.addEventListener('resize', onResize);
  view?.addEventListener('scroll', update);
  win.addEventListener('resize', onResize);
  doc.addEventListener('focusin', onFocus);
  doc.addEventListener('focusout', onFocus);
  update();

  return () => {
    view?.removeEventListener('resize', onResize);
    view?.removeEventListener('scroll', update);
    win.removeEventListener('resize', onResize);
    doc.removeEventListener('focusin', onFocus);
    doc.removeEventListener('focusout', onFocus);
    win.cancelAnimationFrame(frame);
    root.style.removeProperty('--kb');
    root.style.removeProperty('--vvh');
    root.style.removeProperty('--vvt');
    delete root.dataset.keyboard;
  };
}
