import { pickerKey, type PickerState } from './arcade-picker';
import { audio } from '../audio';
import {
  CABINET_ANSWER,
  SHIPPED_GREETINGS,
  STORE_REFUSAL,
  VERSE_ANSWER,
  answerFor,
  goodbyeFor,
  greetingLines,
  pickLine,
  topicsFor,
  type TalkContext,
  type TalkTopicId,
} from './sprotel-lines';

/**
 * Sprotel Bitcoin's talk panel in the Bar. Pressing E in his trigger opens it.
 * The four FAQ topics stay. Rumors, the door question, and a goodbye are added when
 * the visit has context. "What are you selling?" hands over to his shelf (sprotel-store.ts) when the
 * plaza provides one; without it he gives the closed-store refusal, which names no price.
 */
export type { TalkTopicId } from './sprotel-lines';

export interface TalkTopic {
  id: TalkTopicId;
  /** What the player asks. */
  ask: string;
  /** What Sprotel answers. Empty for `bye`, which closes the panel, and for lines chosen at ask time. */
  answer: string;
}

export const SPROTEL_NAME = 'Sprotel Bitcoin';

export const SPROTEL_GREETINGS: readonly string[] = SHIPPED_GREETINGS;

/** Shipped FAQ. Still the menu when no visit context is passed in. */
export const SPROTEL_TOPICS: readonly TalkTopic[] = [
  { id: 'store', ask: 'What are you selling?', answer: STORE_REFUSAL },
  { id: 'verse', ask: 'How do I earn Verse?', answer: VERSE_ANSWER },
  { id: 'cabinet', ask: "What's on the cabinet?", answer: CABINET_ANSWER },
  { id: 'bye', ask: 'See you.', answer: '' },
];

/** `pad`: a controller was the last device used, so the line names its buttons instead. */
export function talkHelp(count: number, pad = false): string {
  const shown = Math.max(0, Math.min(9, Math.floor(count)));
  if (pad) return shown ? '↑ ↓ choose · A to ask · B to leave' : 'B to leave';
  const digits = Array.from({ length: shown }, (_, index) => String(index + 1)).join(' / ');
  return shown ? `${digits} or ↑ ↓ · Enter to ask · Esc to leave` : 'Esc to leave';
}

/**
 * Greeting for this visit. `pick` is in [0, 1).
 * With no context, one of the three shipped lines. With context, the return callback,
 * then the act pool, and the shipped lines stay in the Act 1 fallback.
 */
export function greeting(pick: number, ctx?: TalkContext | null, last?: string): string {
  if (!ctx) {
    const index = Math.min(SPROTEL_GREETINGS.length - 1, Math.max(0, Math.floor(pick * SPROTEL_GREETINGS.length)));
    return SPROTEL_GREETINGS[index]!;
  }
  const lines = greetingLines(ctx, last);
  const pool = lines.length > 0 ? lines : SPROTEL_GREETINGS;
  return pickLine(pool, pick, last);
}

export interface TalkStep {
  state: PickerState;
  /** Sprotel's new line, or null when the panel should close. Undefined when nothing changed. */
  line?: string | null;
  /** `bye` is See you. `dismiss` is Esc or Q, which leaves without a goodbye. */
  close?: 'bye' | 'dismiss';
}

/**
 * Keyboard for the talk panel, built on the cabinet picker's keys: 1–9 asks directly, arrows and
 * W/S move, Enter/Space/E asks, Esc/Q leaves. Asking a topic keeps the panel open; `bye` closes it.
 * `resolve` replaces a topic's stored answer (rumors and doors are chosen at ask time).
 */
export function talkKey(
  state: PickerState,
  code: string,
  topics: readonly TalkTopic[] = SPROTEL_TOPICS,
  resolve?: (topic: TalkTopic) => string,
): TalkStep {
  const next = pickerKey(state, code, topics.length);
  if (next.action.type === 'close') return { state: next.state, line: null, close: 'dismiss' };
  if (next.action.type === 'choose') return ask(next.action.index, topics, resolve);
  return { state: next.state };
}

function ask(index: number, topics: readonly TalkTopic[], resolve?: (topic: TalkTopic) => string): TalkStep {
  const topic = topics[index];
  if (!topic || topic.id === 'bye') return { state: { open: false, index: 0 }, line: null, close: 'bye' };
  const line = resolve ? resolve(topic) : topic.answer;
  return { state: { open: true, index }, line };
}

/** First See you speaks. The next See you, or Esc, leaves. */
export function farewellStep(close: 'bye' | 'dismiss' | undefined, alreadySpeaking: boolean): 'speak' | 'close' | 'stay' {
  if (!close) return 'stay';
  if (close === 'bye' && !alreadySpeaking) return 'speak';
  return 'close';
}

export interface SprotelTalkOptions {
  context?: () => TalkContext;
  /** The return-callback greeting has been shown for this `#from=`. */
  onCallbackPlayed?: () => void;
  /** They asked who built this. */
  onAskedCreator?: () => void;
  /** The first visit's panel has closed. */
  onVisited?: () => void;
  /**
   * They asked what he sells. Return the line he says while the shelf opens over this panel, or
   * null to keep the refusal. The panel stays open underneath until `resume` or `hide`.
   */
  onStore?: () => string | null;
}

export interface SprotelTalk {
  readonly open: boolean;
  show(): void;
  hide(): void;
  /** The shelf closed: show the panel again, with `line` as what he says. */
  resume(line?: string): void;
  /** Returns true when the panel consumed the key. */
  handleKey(event: KeyboardEvent): boolean;
  /** Show controller prompts (true) or keyboard prompts (false). */
  setPad(on: boolean): void;
}

function menuFor(ctx: TalkContext | null): TalkTopic[] {
  if (!ctx) return SPROTEL_TOPICS.map((topic) => ({ ...topic }));
  return topicsFor(ctx).map((topic) => ({
    id: topic.id,
    ask: topic.ask,
    answer: topic.id === 'store' ? STORE_REFUSAL : topic.id === 'verse' ? VERSE_ANSWER : topic.id === 'cabinet' ? CABINET_ANSWER : '',
  }));
}

/** DOM overlay at the bottom of the screen, styled like the cabinet picker. `onClose` runs once per close. */
export function createSprotelTalk(
  onClose: () => void,
  parent: HTMLElement = document.body,
  random: () => number = Math.random,
  options: SprotelTalkOptions = {},
): SprotelTalk {
  let state: PickerState = { open: false, index: 0 };
  let pad = false;
  let farewell = false;
  /** The shelf is open over this panel: it is hidden and takes no keys, but the talk is not over. */
  let suspended = false;
  let visitedThisOpen = false;
  let lastGreeting = '';
  let lastGoodbye = '';
  let lastAnswer = '';
  let menu: TalkTopic[] = menuFor(null);
  const root = document.createElement('div');
  root.className = 'sprotel-talk';
  root.hidden = true;
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-label', `Talk to ${SPROTEL_NAME}`);
  root.style.cssText =
    'position:fixed;left:0;right:0;bottom:84px;display:flex;justify-content:center;z-index:40;pointer-events:none;font:600 15px system-ui,sans-serif;color:#fff4e0';
  const card = document.createElement('div');
  card.style.cssText =
    'pointer-events:auto;box-sizing:border-box;width:min(560px,calc(100vw - 32px));padding:18px 20px;border:2px solid #ffc233;border-radius:10px;background:#140a1cf2;box-shadow:0 0 40px #ffc23355';
  const name = document.createElement('div');
  name.textContent = SPROTEL_NAME.toUpperCase();
  name.style.cssText = 'letter-spacing:.18em;font-size:12px;color:#ffcf6b;margin-bottom:8px';
  const line = document.createElement('p');
  line.setAttribute('aria-live', 'polite');
  line.style.cssText = 'margin:0 0 12px;font-size:16px;line-height:1.4;color:#fff4e0';
  const list = document.createElement('div');
  list.style.cssText = 'display:grid;gap:6px';
  const help = document.createElement('div');
  help.className = 'key-help';
  help.textContent = talkHelp(menu.length);
  help.style.cssText = 'margin-top:10px;font-size:12px;color:#b9a9c9';
  card.className = 'overlay-card';
  card.append(name, line, list, help);
  root.append(card);
  parent.append(root);

  function readCtx(): TalkContext | null {
    return options.context?.() ?? null;
  }

  function paint(): void {
    list.replaceChildren();
    help.textContent = talkHelp(menu.length, pad);
    menu.forEach((topic, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      const selected = index === state.index;
      button.setAttribute('aria-pressed', String(selected));
      button.textContent = `${index + 1}  ${topic.ask}`;
      button.style.cssText = `text-align:left;padding:7px 10px;border-radius:6px;cursor:pointer;font:inherit;font-size:14px;color:inherit;background:${
        selected ? '#2a1636' : '#1b1024'
      };border:2px solid ${selected ? '#ffc233' : '#3b2a48'}`;
      button.addEventListener('click', () => apply(ask(index, menu, resolve)));
      list.append(button);
    });
  }

  function resolve(topic: TalkTopic): string {
    if (topic.id === 'store') {
      const handover = options.onStore?.() ?? null;
      if (handover !== null) {
        suspended = true;
        root.hidden = true;
        return handover;
      }
    }
    const ctx = readCtx();
    if (!ctx) return topic.answer;
    const spoken = answerFor(topic.id, ctx, random(), lastAnswer);
    if (topic.id === 'wall') options.onAskedCreator?.();
    lastAnswer = spoken;
    return spoken;
  }

  function apply(step: TalkStep): void {
    const farewellAction = farewellStep(step.close, farewell);
    if (farewellAction === 'speak') {
      audio.play('ui_confirm');
      farewell = true;
      const spoken = goodbyeFor(readCtx(), random(), lastGoodbye);
      lastGoodbye = spoken;
      line.textContent = spoken;
      state = { open: true, index: Math.max(0, menu.length - 1) };
      paint();
      return;
    }
    if (farewellAction === 'close' || step.line === null) {
      hide();
      return;
    }
    farewell = false;
    // Asking a topic confirms (the shelf sounds its own opening); arrows only move the highlight.
    if (step.line !== undefined && !suspended) audio.play('ui_confirm');
    else if (step.line === undefined && step.state.index !== state.index) audio.play('ui_move');
    state = step.state;
    if (step.line !== undefined) line.textContent = step.line;
    paint();
  }

  function hide(): void {
    if (!state.open && !farewell) return;
    const markVisited = visitedThisOpen;
    audio.play('ui_close');
    state = { open: false, index: 0 };
    farewell = false;
    suspended = false;
    visitedThisOpen = false;
    root.hidden = true;
    onClose();
    if (markVisited) options.onVisited?.();
  }

  return {
    get open() {
      return state.open;
    },
    show() {
      if (state.open) return;
      const ctx = readCtx();
      menu = menuFor(ctx);
      state = { open: true, index: 0 };
      farewell = false;
      suspended = false;
      visitedThisOpen = Boolean(ctx?.firstVisit);
      const spoken = greeting(random(), ctx, lastGreeting);
      lastGreeting = spoken;
      line.textContent = spoken;
      paint();
      audio.play('ui_open');
      root.hidden = false;
      if (ctx?.callbackFresh) options.onCallbackPlayed?.();
    },
    hide,
    resume(spoken) {
      if (!state.open || !suspended) return;
      suspended = false;
      if (spoken !== undefined) line.textContent = spoken;
      paint();
      root.hidden = false;
    },
    setPad(on) {
      if (on === pad) return;
      pad = on;
      help.textContent = talkHelp(menu.length, pad);
    },
    handleKey(event) {
      if (!state.open || suspended) return false;
      // Browser shortcuts (reload, dev tools, F-keys) pass through untouched.
      if (event.ctrlKey || event.metaKey || event.altKey || /^F\d{1,2}$/.test(event.code)) return false;
      if (event.repeat) return true;
      event.preventDefault();
      apply(talkKey(state, event.code, menu, resolve));
      return true;
    },
  };
}
