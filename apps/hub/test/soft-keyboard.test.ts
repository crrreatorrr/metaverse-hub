// On-screen keyboard: iPhones and Chrome on Android lay it over the page, other Android browsers
// shrink the page, and pinch zoom, browser toolbars and a resized window are none of those.
import assert from 'node:assert/strict';
import { readKeyboard, trackSoftKeyboard, type ViewportReading } from '../src/core/soft-keyboard';

const phone: ViewportReading = { layout: 844, full: 844, height: 844, offsetTop: 0, scale: 1, typing: false };

// ---------- The maths
{
  assert.deepEqual(readKeyboard(phone), { open: false, covered: 0, visible: 844, top: 0 });

  // iPhone: the layout keeps its size and the visual viewport shrinks.
  const up = { ...phone, height: 508, typing: true };
  assert.deepEqual(readKeyboard(up), { open: true, covered: 336, visible: 508, top: 0 });
  // It also slides the page up to show the field, which uncovers that much of the bottom.
  assert.deepEqual(readKeyboard({ ...up, offsetTop: 100 }), { open: true, covered: 236, visible: 508, top: 100 });
  assert.deepEqual(readKeyboard({ ...up, offsetTop: 336 }), { open: true, covered: 0, visible: 508, top: 336 }, 'still open with nothing covered');
  // The field has let go of the focus, and the keyboard is still sliding away.
  assert.equal(readKeyboard({ ...up, typing: false }).open, true);
  // On its side.
  assert.deepEqual(readKeyboard({ layout: 390, full: 390, height: 181, offsetTop: 0, scale: 1, typing: true }), { open: true, covered: 209, visible: 181, top: 0 });

  // Android browsers that shrink the page: nothing is covered, but it is open.
  const shrunk = { layout: 480, full: 780, height: 480, offsetTop: 0, scale: 1, typing: true };
  assert.deepEqual(readKeyboard(shrunk), { open: true, covered: 0, visible: 480, top: 0 });
  assert.equal(readKeyboard({ ...shrunk, typing: false }).open, false, 'a window made shorter is not a keyboard');

  // Pinch zoom, alone and with the keyboard up.
  assert.deepEqual(readKeyboard({ ...phone, height: 422, offsetTop: 200, scale: 2 }), { open: false, covered: 0, visible: 844, top: 0 });
  assert.deepEqual(readKeyboard({ ...phone, height: 254, offsetTop: 90, scale: 2, typing: true }), { open: true, covered: 336, visible: 508, top: 0 });

  // Toolbars, and the shortcut bar an iPad shows above a real keyboard.
  assert.equal(readKeyboard({ ...phone, height: 750, typing: true }).open, false);
  assert.equal(readKeyboard({ ...shrunk, layout: 700, height: 700 }).open, false);
}

// ---------- On a page
interface FakeField { tagName: string; type?: string; top: number; height: number; revealed: number }

function fakePage(size: { width: number; height: number }, touch = true) {
  const emitter = () => {
    const handlers = new Map<string, Set<() => void>>();
    return {
      handlers,
      addEventListener: (type: string, run: () => void) => void handlers.set(type, (handlers.get(type) ?? new Set()).add(run)),
      removeEventListener: (type: string, run: () => void) => void handlers.get(type)?.delete(run),
      emit: (type: string) => handlers.get(type)?.forEach((run) => run()),
    };
  };
  const vars = new Map<string, string>();
  const root = {
    clientWidth: size.width,
    clientHeight: size.height,
    dataset: {} as Record<string, string>,
    style: { setProperty: (name: string, value: string) => void vars.set(name, value), removeProperty: (name: string) => void vars.delete(name) },
  };
  const view = { ...emitter(), height: size.height, offsetTop: 0, scale: 1 };
  const doc = { ...emitter(), documentElement: root, activeElement: null as unknown };
  let frames: (() => void)[] = [];
  const page = {
    vars, root, view, doc, scrolled: 0,
    win: {
      ...emitter(),
      document: doc,
      visualViewport: view,
      navigator: { maxTouchPoints: touch ? 5 : 0 },
      requestAnimationFrame: (run: () => void) => frames.push(run),
      cancelAnimationFrame: () => { frames = []; },
      scrollTo: () => { page.scrolled += 1; },
    },
    frame() {
      const due = frames;
      frames = [];
      for (const run of due) run();
    },
    focus(field: FakeField | null) {
      doc.activeElement = field && {
        ...field,
        getBoundingClientRect: () => ({ top: field.top, bottom: field.top + field.height, height: field.height }),
        scrollIntoView: () => { field.revealed += 1; },
      };
      doc.emit(field ? 'focusin' : 'focusout');
      page.frame();
    },
    state: () => [root.dataset.keyboard ?? 'closed', vars.get('--kb'), vars.get('--vvh')],
    listening: () => [view, doc, page.win].some((target) => [...target.handlers.values()].some((set) => set.size > 0)),
  };
  return page;
}
const input = (top: number): FakeField => ({ tagName: 'INPUT', type: 'text', top, height: 40, revealed: 0 });

// iPhone: open, hidden field shown, close.
{
  const page = fakePage({ width: 390, height: 844 });
  const stop = trackSoftKeyboard(page.win as unknown as Window);
  assert.deepEqual(page.state(), ['closed', '0px', '844px']);

  const field = input(700);
  page.focus(field);
  assert.equal(field.revealed, 0, 'nothing hides it yet');
  page.view.height = 508;
  page.view.emit('resize');
  assert.deepEqual(page.state(), ['open', '336px', '508px']);
  assert.equal(field.revealed, 1, 'the keyboard covers it: bring it into view');

  // The page slides up to it. Now it is in view, and is left alone.
  page.view.offsetTop = 250;
  page.view.emit('scroll');
  assert.deepEqual(page.state(), ['open', '86px', '508px']);
  assert.equal(page.vars.get('--vvt'), '250px', 'panels start where the player can see');
  page.view.emit('resize');
  assert.equal(field.revealed, 1);

  // The next field starts above what can be seen.
  const above = input(100);
  page.focus(above);
  assert.equal(above.revealed, 1);

  page.focus(null);
  assert.equal(page.state()[0], 'open', 'still sliding away');
  page.view.height = 844;
  page.view.offsetTop = 0;
  page.view.emit('resize');
  assert.deepEqual(page.state(), ['closed', '0px', '844px']);
  assert.equal(page.scrolled, 1, 'an iPhone can leave the page where it slid it');

  stop();
  assert.equal(page.vars.size, 0);
  assert.equal(page.listening(), false);
}

// Android, shrinking the page: open, straight to another field, close, and turned on its side.
{
  const page = fakePage({ width: 360, height: 640 });
  trackSoftKeyboard(page.win as unknown as Window);
  const resize = (width: number, height: number): void => {
    page.root.clientWidth = width;
    page.root.clientHeight = page.view.height = height;
    page.view.emit('resize');
    page.win.emit('resize');
  };
  page.focus(input(10));
  resize(360, 380);
  assert.deepEqual(page.state(), ['open', '0px', '380px']);
  page.focus(input(60));
  assert.equal(page.state()[0], 'open');
  page.focus(null);
  resize(360, 640);
  assert.deepEqual(page.state(), ['closed', '0px', '640px']);
  resize(640, 360);
  assert.deepEqual(page.state(), ['closed', '0px', '360px'], 'a rotation is not a keyboard');
  page.focus(input(10));
  resize(640, 170);
  assert.equal(page.state()[0], 'open', 'and the new height is what it is measured from');
}

// A button with the focus is not typing, and a desktop window can be made shorter while typing.
{
  for (const [field, touch] of [[{ ...input(10), type: 'button' }, true], [input(10), false]] as const) {
    const page = fakePage({ width: 1200, height: 900 }, touch);
    trackSoftKeyboard(page.win as unknown as Window);
    page.focus(field);
    page.root.clientHeight = page.view.height = 500;
    page.win.emit('resize');
    assert.deepEqual(page.state(), ['closed', '0px', '500px']);
  }
}

// No visualViewport at all.
{
  const page = fakePage({ width: 360, height: 640 });
  trackSoftKeyboard({ ...page.win, visualViewport: null } as unknown as Window);
  assert.deepEqual(page.state(), ['closed', '0px', '640px']);
}

console.log('soft-keyboard ok');
