/** The Friends panel: one window under the top-right buttons, with tabs, a way back and one line of news. */
import { audio } from '../audio';
import { button, el, redraw } from './dom';
import type { Screens, Tab, View } from './screens';
import { addForm, friendsView, partyView, personView, pickView, reportDraft, reportView, settingsView, travelView, type ReportDraft } from './views';

const TAB_NAMES: Record<Tab, string> = { friends: 'Friends', party: 'Party', settings: 'Settings' };

export interface Panel {
  readonly open: boolean;
  readonly tab: Tab;
  readonly view: View;
  readonly root: HTMLElement;
  show(tab?: Tab, view?: View): void;
  close(): void;
  /** One step back, or closed when there is none. */
  back(): void;
  go(view: View): void;
  note(words: string, bad?: boolean): void;
  paint(): void;
  stop(): void;
}

export interface PanelOptions {
  hud: HTMLElement;
  tabs: readonly Tab[];
  screens: () => Screens;
  /** What a tab shows as a number: requests and invites that wait. */
  waiting(tab: Tab): number;
  /** Just before it opens, and just after it opened, closed or changed its tab. */
  opening(): void;
  moved(): void;
}

export function createPanel(options: PanelOptions): Panel {
  const root = el('section', 'social-panel');
  root.id = 'social';
  root.hidden = true;
  root.tabIndex = -1;
  root.setAttribute('aria-label', 'Friends and party');
  const head = el('header', 'social-head');
  const title = el('h2', 'social-title');
  const backButton = button('Back', () => back(), { key: 'back', look: 'quiet' });
  const closeButton = button('✕', () => close(), { key: 'close', look: 'quiet', label: 'Close' });
  backButton.classList.add('social-back');
  closeButton.classList.add('social-close');
  head.append(backButton, title, closeButton);
  const tabBar = el('div', 'social-tabs');
  tabBar.setAttribute('role', 'group');
  tabBar.setAttribute('aria-label', 'Sections');
  const body = el('div', 'social-body');
  body.tabIndex = -1;
  const news = el('p', 'social-note');
  news.setAttribute('role', 'status');
  root.append(head, tabBar, body, news);
  options.hud.append(root);

  let tab: Tab = options.tabs[0]!;
  let view: View = { at: 'main' };
  let draft: ReportDraft | null = null;
  let openedFrom: HTMLElement | null = null;
  const form = addForm(options.screens);

  function draw(): Node[] {
    const c = options.screens();
    switch (view.at) {
      case 'person': return personView(c, view);
      case 'report': return reportView(c, view, (draft ??= reportDraft()), paint);
      case 'travel': return travelView(c);
      case 'pick': return pickView(c, view);
      default: return tab === 'friends' ? friendsView(c, form) : tab === 'party' ? partyView(c) : settingsView(c);
    }
  }

  function heading(): string {
    switch (view.at) {
      case 'person': return view.who.name;
      case 'report': return `Report ${view.who.name}`;
      case 'travel': return 'Travel';
      case 'pick': return 'Who goes?';
      default: return TAB_NAMES[tab];
    }
  }

  function paint(): void {
    if (root.hidden) return;
    const main = view.at === 'main';
    title.textContent = heading();
    backButton.hidden = main;
    tabBar.hidden = !main || options.tabs.length < 2;
    if (!tabBar.hidden) {
      redraw(tabBar, options.tabs.map((id) => {
        const waiting = options.waiting(id);
        const node = button(TAB_NAMES[id], () => show(id), { key: `tab:${id}`, look: 'quiet', pressed: id === tab, ...(waiting ? { label: `${TAB_NAMES[id]}, ${waiting} new` } : {}) });
        if (waiting) node.append(el('span', 'social-badge', String(waiting)));
        return node;
      }));
    }
    redraw(body, draw());
  }

  function go(next: View): void {
    const moves = next.at !== view.at;
    if (next.at !== 'report') draft = null;
    view = next;
    if (moves) {
      note('');
      body.scrollTop = 0;
    }
    paint();
    if (moves && !root.hidden) body.focus({ preventScroll: true });
  }

  function show(next: Tab = tab, nextView: View = { at: 'main' }): void {
    const opens = root.hidden;
    if (opens) {
      options.opening();
      openedFrom = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      audio.play('ui_open');
    } else if (next !== tab) audio.play('ui_tab');
    if (options.tabs.includes(next)) tab = next;
    root.hidden = false;
    if (opens) note('');
    go(nextView);
    if (opens) root.focus({ preventScroll: true });
    options.moved();
  }

  function close(): void {
    if (root.hidden) return;
    audio.play('ui_close');
    const hadFocus = root.contains(document.activeElement);
    root.hidden = true;
    body.replaceChildren();
    view = { at: 'main' };
    draft = null;
    if (hadFocus) {
      if (openedFrom?.isConnected) openedFrom.focus({ preventScroll: true });
      else (document.activeElement as HTMLElement | null)?.blur();
    }
    openedFrom = null;
    options.moved();
  }

  function back(): void {
    if (view.at === 'main') return close();
    audio.play('ui_cancel');
    if (view.at === 'report') go({ at: 'person', who: view.who });
    else if (view.at === 'pick') go({ at: 'travel' });
    else go({ at: 'main' });
  }

  function note(words: string, bad = false): void {
    news.textContent = words;
    news.classList.toggle('bad', bad);
  }

  return {
    get open() { return !root.hidden; },
    get tab() { return tab; },
    get view() { return view; },
    root,
    show,
    close,
    back,
    go,
    note,
    paint,
    stop() {
      root.remove();
    },
  };
}
