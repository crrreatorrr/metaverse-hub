import {
  currentChoice, graphicsState, reloadGraphics, reloadInLow, setChoice,
  type GraphicsChoice, type GraphicsReason, type GraphicsState,
} from './graphics';

const LABEL = { high: 'High', low: 'Low' } as const;
const WHY: Record<GraphicsReason, string> = {
  link: 'set in the address',
  saved: 'your choice',
  lost: 'graphics stopped last time',
  touch: 'on this device',
  memory: 'on this device',
  default: 'on this device',
};

/** One line on what is in use now and why. */
export function graphicsLine({ tier, reason, auto }: GraphicsState): string {
  if (reason === 'lost') return `Auto: ${LABEL[tier.id]}, because ${WHY.lost}.`;
  return auto ? `Auto: ${LABEL[tier.id]} ${WHY[reason]}.` : `${LABEL[tier.id]}: ${WHY[reason]}.`;
}

/** Graphics on the menu's Items page: three chips, what is in use, and a reload when that has to change. */
export function createGraphicsSection(helpers: { reload?: () => void } = {}): HTMLElement {
  const root = document.createElement('div');
  root.className = 'menu-graphics';
  const title = document.createElement('h3');
  title.className = 'menu-h';
  title.textContent = 'Graphics';
  const row = document.createElement('div');
  row.className = 'chip-row';
  const note = document.createElement('p');
  note.className = 'menu-note small';
  note.setAttribute('role', 'status');
  const reload = document.createElement('button');
  reload.type = 'button';
  reload.className = 'menu-reset';
  reload.textContent = 'Reload now';
  reload.hidden = true;
  reload.addEventListener('click', helpers.reload ?? reloadGraphics);

  const chips = new Map<GraphicsChoice, HTMLButtonElement>();
  function paint(choice: GraphicsChoice): void {
    for (const [id, chip] of chips) {
      chip.classList.toggle('on', id === choice);
      chip.setAttribute('aria-pressed', String(id === choice));
    }
    note.textContent = `${graphicsLine(graphicsState())}${reload.hidden ? '' : ' Your new choice starts after a reload.'}`;
  }
  for (const [choice, label] of [['auto', 'Auto'], ['high', 'High'], ['low', 'Low']] as const) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.dataset.graphics = choice;
    chip.textContent = label;
    chip.addEventListener('click', () => {
      reload.hidden = !setChoice(choice);
      paint(choice);
    });
    chips.set(choice, chip);
    row.append(chip);
  }
  paint(currentChoice());
  root.append(title, row, note, reload);
  return root;
}

/** The message over the plaza when its WebGL context is gone. */
export function createStoppedNotice(): { show(): void; hide(): void } {
  let box: HTMLElement | null = null;
  return {
    show() {
      if (box) return;
      document.exitPointerLock?.();
      box = document.createElement('div');
      box.id = 'graphics-stopped';
      box.setAttribute('role', 'alert');
      box.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);z-index:2147483000;box-sizing:border-box;'
        + 'width:max-content;max-width:calc(100vw - 32px);padding:20px 24px;text-align:center;pointer-events:auto;'
        + 'background:#0a0b1a;color:#eef3ff;border:4px solid #ffd21f;font:400 20px/1.3 system-ui,sans-serif;';
      const text = document.createElement('p');
      text.style.cssText = 'margin:0 0 16px;';
      text.textContent = 'Graphics stopped.';
      const button = document.createElement('button');
      button.type = 'button';
      button.style.cssText = 'min-height:48px;min-width:160px;padding:0 20px;border:0;background:#ffd21f;color:#0a0b1a;'
        + 'font:700 18px/1 system-ui,sans-serif;cursor:pointer;touch-action:manipulation;pointer-events:auto;';
      button.textContent = graphicsState().tier.id === 'low' ? 'Reload' : 'Reload in Low';
      button.addEventListener('click', reloadInLow);
      // The plaza steers from presses anywhere on the page, so these stay here.
      for (const type of ['pointerdown', 'mousedown', 'touchstart']) box.addEventListener(type, (event) => event.stopPropagation());
      box.append(text, button);
      document.body.append(box);
    },
    hide() {
      box?.remove();
      box = null;
    },
  };
}
