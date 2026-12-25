import { CHAT_TEXT_MAX, HubSdkError, type ChatChannel, type ChatMessage } from '@metaverse/hub-sdk';
import { audio } from './audio';

/**
 * Public chat, RuneScape style: Enter opens the box, Enter sends, and the
 * line floats over the wizard's head for a few seconds. Prefixes such as
 * `red:wave:hello` colour and animate the overhead text.
 *
 * Lines go through the shard's Nakama channel (`hub.<shard>`). The sender sees
 * the server's copy (after filtering), never a local echo. Before the channel
 * is attached (offline), a line is only seen by its sender.
 *
 * Commands: /ignore name, /unignore name (kept per account, in this browser), /report name.
 * Any other line starting with "/" is not sent; the log says the command is unknown.
 */

/** The server's limit (CHAT_TEXT_MAX, 120). The box used to cut lines at 80. */
export const CHAT_MAX_LENGTH = CHAT_TEXT_MAX;
const LOG_LINES = 40;
const IDLE_MS = 12_000;
const HISTORY_LINES = 30;
/** A burst of remote lines makes one receive sound, not one each. */
const RECEIVE_SOUND_GAP_MS = 150;
/** The browser-wide ignore list before HUB-027; per-account lists add `:<userId>`. */
const LEGACY_IGNORE_KEY = 'hub:chat:ignore';

const ERROR_TEXT: Record<string, string> = {
  chat_rate_limited: 'Slow down a little.',
  chat_duplicate: 'You just said that.',
  chat_muted: 'You are muted for now.',
  chat_rejected: 'That message was blocked.',
  chat_too_long: 'That message is too long.',
  chat_empty: '',
  rt_disconnected: 'Not connected. Try again in a moment.',
  rt_closed: 'Not connected. Try again in a moment.',
  // The line is on its way already. Sent again, it could be there twice.
  rt_timeout: 'No answer yet. Your line may still arrive.',
};

export interface ChatConnection {
  selfId: string;
  /** Player name → userId (plaza roster or recent speakers), for /ignore and /report. */
  resolveName(name: string): string | null;
  /** The name the plaza roster shows for a player (their display name), or null when they are not here. */
  nameOf?(userId: string): string | null;
  report(userId: string, messageId: string, text: string): Promise<void>;
}

/** Each account's ignore list in this browser. One list used to be shared by every account (HUB-027). */
function ignoreKey(userId: string): string {
  return `${LEGACY_IGNORE_KEY}:${userId}`;
}

function readIds(key: string): string[] | null {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return null;
  }
}

/**
 * The account's list. The browser-wide list from before goes to the first account that loads one
 * (merged into its own list if it has one) and is then removed, so no later account inherits it.
 */
function loadIgnored(userId: string): Set<string> {
  const own = new Set(readIds(ignoreKey(userId)) ?? []);
  const legacy = readIds(LEGACY_IGNORE_KEY);
  if (!legacy) return own;
  for (const id of legacy) own.add(id);
  try {
    localStorage.setItem(ignoreKey(userId), JSON.stringify([...own]));
    localStorage.removeItem(LEGACY_IGNORE_KEY);
  } catch {
    // Private mode: the old list stays where it is.
  }
  return own;
}

/** The names typed into /ignore, so /unignore works when that player is not here (after a reload). */
function namesKey(userId: string): string {
  return `hub:chat:ignore-names:${userId}`;
}

function loadIgnoredNames(userId: string): Map<string, string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(namesKey(userId)) ?? 'null');
    if (!Array.isArray(parsed)) return new Map();
    return new Map(parsed.filter((row): row is [string, string] => Array.isArray(row) && typeof row[0] === 'string' && typeof row[1] === 'string'));
  } catch {
    return new Map();
  }
}

function saveIgnoredNames(userId: string, names: Map<string, string>): void {
  try {
    localStorage.setItem(namesKey(userId), JSON.stringify([...names]));
  } catch {
    // Private mode: ignore lasts for this visit.
  }
}

function saveIgnored(userId: string, ids: Set<string>): void {
  try {
    localStorage.setItem(ignoreKey(userId), JSON.stringify([...ids]));
  } catch {
    // Private mode: ignore lasts for this visit.
  }
}

function asColor(value: unknown): ChatColor {
  return typeof value === 'string' && (CHAT_COLORS as readonly string[]).includes(value) ? (value as ChatColor) : 'yellow';
}

function asEffect(value: unknown): ChatEffect | null {
  return typeof value === 'string' && (CHAT_EFFECTS as readonly string[]).includes(value) ? (value as ChatEffect) : null;
}

export const CHAT_COLORS = ['yellow', 'red', 'green', 'cyan', 'purple', 'white', 'flash1', 'flash2', 'flash3', 'glow1', 'glow2', 'glow3'] as const;
export const CHAT_EFFECTS = ['wave', 'wave2', 'shake', 'scroll', 'slide'] as const;
export type ChatColor = (typeof CHAT_COLORS)[number];
export type ChatEffect = (typeof CHAT_EFFECTS)[number];

export interface ParsedChat {
  color: ChatColor;
  effect: ChatEffect | null;
  text: string;
}

/** Up to one colour and one effect, in either order, before the text. Unknown prefixes stay in the text. */
export function parseChat(input: string): ParsedChat {
  let rest = input.trim();
  let color: ChatColor = 'yellow';
  let effect: ChatEffect | null = null;
  let colorSet = false;
  for (let i = 0; i < 2; i += 1) {
    const match = /^([a-z0-9]+):/i.exec(rest);
    if (!match) break;
    const word = match[1].toLowerCase();
    if (!colorSet && (CHAT_COLORS as readonly string[]).includes(word)) {
      color = word as ChatColor;
      colorSet = true;
    } else if (!effect && (CHAT_EFFECTS as readonly string[]).includes(word)) {
      effect = word as ChatEffect;
    } else {
      break;
    }
    rest = rest.slice(match[0].length).trimStart();
  }
  return { color, effect, text: rest.slice(0, CHAT_MAX_LENGTH) };
}

interface Speaker {
  userId: string;
  messageId: string;
  text: string;
}

/**
 * Who a name in /ignore or /report means. The name a line is shown under (the roster's display
 * name) wins over an account name, so a player whose display name is another player's account
 * name is the one targeted: that is the name the log shows. Then the plaza roster, then account
 * names of recent speakers.
 */
export function createSpeakerBook(): {
  note(message: { senderId: string; messageId: string; username: string }, shown: string, text: string): void;
  find(name: string, roster?: (name: string) => string | null): Speaker | { userId: string; messageId: ''; text: '' } | null;
} {
  const byShown = new Map<string, Speaker>();
  const byAccount = new Map<string, Speaker>();
  return {
    note(message, shown, text) {
      const spoke = { userId: message.senderId, messageId: message.messageId, text };
      byShown.set(shown.toLowerCase(), spoke);
      byAccount.set(message.username.toLowerCase(), spoke);
    },
    find(name, roster) {
      const lower = name.toLowerCase();
      const shown = byShown.get(lower);
      if (shown) return shown;
      const listed = roster?.(name) ?? null;
      if (listed) {
        // Keep the reported line when the roster player is a recent speaker.
        for (const spoke of byAccount.values()) if (spoke.userId === listed) return spoke;
        return { userId: listed, messageId: '', text: '' };
      }
      return byAccount.get(lower) ?? null;
    },
  };
}

export interface ChatOptions {
  /** Name in front of chat log lines. */
  name: () => string;
  /** Box opened. The caller frees the mouse and stops movement. */
  onOpen: () => void;
  /** Box closed. `sent` is true when a line went out. */
  onClose: (sent: boolean) => void;
  /** Another player's live line, for their overhead bubble. */
  onRemoteLine?: (senderId: string, parsed: ParsedChat) => void;
  /** The account blocks this player now: what they are saying over their head goes as well. */
  onBlocked?: (userId: string) => void;
  /** Esc in the open box. True: the plaza had something more urgent for it, and the box stays open. */
  onEscape?: () => boolean;
}

export interface Chat {
  readonly open: boolean;
  show(): void;
  hide(): void;
  /** System line in the log only. */
  system(text: string): void;
  /** A line from someone only on this screen (a sim): log only, never sent. */
  local(name: string, text: string): void;
  /**
   * Places the overhead text. `x`/`y` are CSS pixels; `scale` shrinks it with
   * distance. Pass null when the head is off screen.
   */
  place(point: { x: number; y: number; scale: number } | null): void;
  /** Ticks the overhead timer. */
  update(dt: number): void;
  /** Send and receive through a channel; loads the last 30 lines first. */
  attach(channel: ChatChannel, connection: ChatConnection): Promise<void>;
  detach(): void;
  /** Controller prompts (View opens chat) or keyboard prompts (Enter). */
  setPad(on: boolean): void;
  /** Float a line over your own head without sending or logging it (an emote). */
  floatOwn(parsed: ParsedChat): void;
  /** True when the attached account ignores (/ignore) or blocks that player: hide their emote bubbles too. */
  isIgnored(userId: string): boolean;
  /** The players the account blocks: their lines go, history included. */
  setBlocked(ids: ReadonlySet<string>): void;
  /** A press on another player's line while the box is open, or Enter or Space on their name. Null: lines do nothing. */
  onSpeaker(run: SpeakerPress | null): void;
}

export type SpeakerPress = (userId: string, name: string, line: { messageId: string; channelId: string } | null) => void;

export function createChat(options: ChatOptions): Chat {
  const hud = document.querySelector('#hud');
  if (!(hud instanceof HTMLElement)) throw new Error('Hub HUD is missing');

  const box = document.createElement('section');
  box.id = 'chat';
  box.className = 'chat';
  box.setAttribute('aria-label', 'Chat');
  const log = document.createElement('ol');
  log.className = 'chat-log';
  log.setAttribute('aria-live', 'polite');
  const row = document.createElement('label');
  row.className = 'chat-row';
  const who = document.createElement('span');
  who.className = 'chat-who';
  const field = document.createElement('input');
  field.className = 'chat-field';
  field.type = 'text';
  field.maxLength = CHAT_MAX_LENGTH + 24;
  field.autocomplete = 'off';
  field.spellcheck = false;
  field.enterKeyHint = 'send';
  field.placeholder = 'Say something…  try red:wave:hello';
  field.setAttribute('aria-label', 'Chat message');
  const prompt = document.createElement('span');
  prompt.className = 'chat-prompt';
  prompt.textContent = 'Press Enter to chat';
  row.append(who, field);
  box.append(log, row, prompt);
  hud.append(box);

  const overhead = document.createElement('div');
  overhead.className = 'overhead';
  overhead.hidden = true;
  overhead.setAttribute('aria-hidden', 'true');
  hud.append(overhead);

  let open = false;
  let left = 0;
  let idleTimer = 0;
  markActive();

  field.addEventListener('keydown', (event) => {
    // The window handler skips typing targets; keep keys out of the plaza.
    event.stopPropagation();
    // Enter that accepts a Japanese or Chinese suggestion belongs to the input method. Safari ends the
    // composition first and marks that key only with code 229.
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      const sent = send(field.value);
      close(sent);
    } else if (event.key === 'Escape') escape(event);
  });
  field.addEventListener('blur', (event) => {
    if (open && !(pressed && log.contains(event.relatedTarget as Node | null))) close(false);
  });

  function markActive(): void {
    box.classList.remove('idle');
    window.clearTimeout(idleTimer);
    idleTimer = window.setTimeout(() => {
      if (!open) box.classList.add('idle');
    }, IDLE_MS);
  }

  function show(): void {
    if (open) return;
    open = true;
    audio.play('ui_chat_open');
    who.textContent = `${options.name()}:`;
    box.classList.add('open');
    markNames();
    markActive();
    options.onOpen();
    field.value = '';
    field.focus({ preventScroll: true });
  }

  function close(sent: boolean): void {
    if (!open) return;
    open = false;
    box.classList.remove('open');
    field.value = '';
    if (document.activeElement === field) field.blur();
    else if (onName()) (document.activeElement as HTMLElement).blur();
    markNames();
    markActive();
    options.onClose(sent);
  }

  function escape(event: KeyboardEvent): void {
    event.preventDefault();
    // Held down it repeats. The key that was for something else must not go on to throw the line away.
    if (!event.repeat && !options.onEscape?.()) close(false);
  }

  let channel: ChatChannel | null = null;
  let connection: ChatConnection | null = null;
  let unsubscribe: (() => void) | null = null;
  /** The attached account's ignore list. Empty until the first attach says whose it is. */
  let ignored = new Set<string>();
  let ignoreOwner = '';
  /** Lower-case name → userId for the players in `ignored`. */
  let ignoredNames = new Map<string, string>();
  const speakers = createSpeakerBook();
  /** Ignored players who spoke: only /unignore looks here. */
  const hushed = createSpeakerBook();
  /** Message ids already in the log. Attaching to the same room again loads the same history. */
  const logged = new Set<string>();
  let lastReceiveSound = 0;
  let blocked: ReadonlySet<string> = new Set();
  /** Who said the lines in the log. System lines, the player's own and the sims' are not here. */
  const said = new WeakMap<Element, { userId: string; name: string; messageId: string; channelId: string }>();
  let pressed: SpeakerPress | null = null;
  // The field keeps the focus: without it the box closes before the press is over.
  log.addEventListener('mousedown', (event) => { if (pressed) event.preventDefault(); });
  log.addEventListener('click', (event) => press(event.target as Node));
  log.addEventListener('keydown', (event) => {
    if (!open) return;
    // As in the field: the keys stay out of the plaza.
    event.stopPropagation();
    if (event.key === 'Escape') escape(event);
    else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!event.repeat) press(event.target as Node);
    }
  });
  log.addEventListener('focusout', (event) => {
    if (open && !box.contains(event.relatedTarget as Node | null)) close(false);
  });

  function press(target: Node): void {
    const line = Array.from(log.children).find((item) => item.contains(target));
    const from = line && said.get(line);
    if (!from || !pressed) return;
    close(false);
    pressed(from.userId, from.name, from.messageId ? { messageId: from.messageId, channelId: from.channelId } : null);
  }

  /** The keyboard is on a name in the log. */
  const onName = (): boolean => pressed !== null && log.contains(document.activeElement);

  /** A name is a button while the box is open. With the box closed, Tab would stop at every line of the log. */
  function markName(item: Element): void {
    const from = said.get(item);
    const name = item.firstElementChild;
    if (!from || !name) return;
    if (open && pressed) {
      name.setAttribute('role', 'button');
      name.setAttribute('tabindex', '0');
      name.setAttribute('aria-label', `About ${from.name}`);
    } else for (const attribute of ['role', 'tabindex', 'aria-label']) name.removeAttribute(attribute);
  }

  function markNames(): void {
    for (const item of Array.from(log.children)) markName(item);
  }

  /** A line goes. If the keyboard was on it, the field takes over, or the open box would hear no key. */
  function leaveLine(item: Element): void {
    if (open && onName() && item.contains(document.activeElement)) field.focus({ preventScroll: true });
  }

  function storeIgnored(): void {
    if (!ignoreOwner) return;
    saveIgnored(ignoreOwner, ignored);
    saveIgnoredNames(ignoreOwner, ignoredNames);
  }

  /** A line starting with "/". Never sent: an unknown command or a missing name gets a system line. */
  function command(raw: string): boolean {
    const match = /^\/(ignore|unignore|report)(?:\s+(.*))?$/i.exec(raw.trim());
    if (!match) {
      // "/w name hi" and other commands used to vanish without a word (HUB-013).
      addLine(null, 'Unknown command. Try /ignore, /unignore, /report.', 'system');
      return true;
    }
    const verb = match[1]!.toLowerCase();
    const name = (match[2] ?? '').trim();
    if (!name) {
      addLine(null, `Add a name: /${verb} name.`, 'system');
      return true;
    }
    const spoke = speakers.find(name, (n) => connection?.resolveName(n) ?? null);
    let userId = spoke?.userId ?? null;
    if (verb === 'unignore' && !(userId && ignored.has(userId))) {
      const known = ignoredNames.get(name.toLowerCase()) ?? hushed.find(name)?.userId;
      if (known && ignored.has(known)) userId = known;
    }
    if (!userId) {
      addLine(null, `No player called ${name} here.`, 'system');
      return true;
    }
    if (verb === 'ignore') {
      ignored.add(userId);
      ignoredNames.set(name.toLowerCase(), userId);
      storeIgnored();
      addLine(null, `Ignoring ${name}. /unignore ${name} to undo.`, 'system');
    } else if (verb === 'unignore') {
      ignored.delete(userId);
      for (const [known, id] of ignoredNames) if (id === userId) ignoredNames.delete(known);
      storeIgnored();
      addLine(null, `No longer ignoring ${name}.`, 'system');
    } else if (connection) {
      void connection.report(userId, spoke?.messageId ?? '', spoke?.text ?? '').then(
        () => addLine(null, `Reported ${name}. Thanks.`, 'system'),
        () => addLine(null, 'Could not send the report.', 'system'),
      );
    }
    return true;
  }

  function send(raw: string): boolean {
    const line = raw.replace(/\s+/g, ' ');
    if (line.trim().startsWith('/')) return command(line);
    const parsed = parseChat(line);
    if (!parsed.text) return false;
    audio.play('ui_chat_send');
    if (!channel) {
      addLine(options.name(), parsed.text, 'public');
      float(parsed);
      return true;
    }
    const content: { text: string; color?: string; effect?: string } = { text: parsed.text };
    if (parsed.color !== 'yellow') content.color = parsed.color;
    if (parsed.effect) content.effect = parsed.effect;
    void channel.send(content).catch((error: unknown) => {
      const code = error instanceof HubSdkError ? error.code : '';
      const text = ERROR_TEXT[code] ?? 'Message not sent.';
      if (text) {
        addLine(null, text, 'system');
        audio.play('ui_error');
      }
    });
    return true;
  }

  function receive(message: ChatMessage, live: boolean): void {
    if (ignored.has(message.senderId) || blocked.has(message.senderId)) {
      hushed.note(message, connection?.nameOf?.(message.senderId) || message.username, '');
      return;
    }
    if (logged.has(message.messageId)) return;
    const parsed: ParsedChat = {
      color: asColor(message.content.color),
      effect: asEffect(message.content.effect),
      text: String(message.content.text ?? '').slice(0, CHAT_TEXT_MAX),
    };
    if (!parsed.text) return;
    const mine = message.senderId === connection?.selfId;
    // A channel line carries the account name. Show the name the roster shows (the display name the
    // player chose), and let /ignore and /report find the speaker by either.
    const shown = mine ? options.name() : connection?.nameOf?.(message.senderId) || message.username;
    if (!mine) speakers.note(message, shown, parsed.text);
    if (message.messageId) {
      logged.add(message.messageId);
      // Only as many as a history page and the log can hold matter.
      if (logged.size > LOG_LINES + HISTORY_LINES) logged.delete(logged.values().next().value!);
    }
    const item = addLine(shown, parsed.text, live ? 'public' : 'history');
    if (!mine) {
      item.classList.add('from');
      said.set(item, { userId: message.senderId, name: shown, messageId: message.messageId, channelId: channel?.id ?? '' });
      markName(item);
    }
    if (!live) return;
    if (mine) float(parsed);
    else {
      options.onRemoteLine?.(message.senderId, parsed);
      const now = Date.now();
      if (now - lastReceiveSound >= RECEIVE_SOUND_GAP_MS) {
        lastReceiveSound = now;
        audio.play('ui_chat_receive');
      }
    }
  }

  async function attach(next: ChatChannel, conn: ChatConnection): Promise<void> {
    detach();
    channel = next;
    connection = conn;
    if (conn.selfId !== ignoreOwner) {
      ignoreOwner = conn.selfId;
      ignored = loadIgnored(conn.selfId);
      ignoredNames = loadIgnoredNames(conn.selfId);
    }
    unsubscribe = next.onMessage((m) => receive(m, true));
    try {
      const page = await next.history({ limit: HISTORY_LINES });
      if (channel !== next) return;
      for (const m of [...page.messages].reverse()) receive(m, false);
    } catch {
      // History is a nicety; live lines still flow.
    }
  }

  function detach(): void {
    unsubscribe?.();
    unsubscribe = null;
    channel = null;
  }

  function addLine(name: string | null, text: string, kind: 'public' | 'system' | 'history'): HTMLElement {
    const item = document.createElement('li');
    item.className = `chat-line ${kind}`;
    if (name) {
      const tag = document.createElement('span');
      tag.className = 'chat-name';
      tag.textContent = `${name}: `;
      item.append(tag);
    }
    const body = document.createElement('span');
    body.className = 'chat-text';
    body.textContent = text;
    item.append(body);
    log.append(item);
    while (log.children.length > LOG_LINES) {
      leaveLine(log.firstElementChild!);
      log.firstElementChild!.remove();
    }
    // Not away from the name that the keyboard is on.
    if (!onName()) log.scrollTop = log.scrollHeight;
    markActive();
    return item;
  }

  function float(parsed: ParsedChat): void {
    overhead.replaceChildren();
    overhead.className = `overhead c-${parsed.color}${parsed.effect ? ` fx-${parsed.effect}` : ''}`;
    const line = document.createElement('span');
    line.className = 'overhead-line';
    if (parsed.effect === 'wave' || parsed.effect === 'wave2' || parsed.effect === 'shake') {
      [...parsed.text].forEach((char, index) => {
        const glyph = document.createElement('span');
        glyph.className = 'glyph';
        glyph.style.setProperty('--i', String(index));
        glyph.textContent = char === ' ' ? ' ' : char;
        line.append(glyph);
      });
    } else {
      line.textContent = parsed.text;
    }
    overhead.append(line);
    // Hidden until the next frame places it over the head.
    overhead.style.visibility = 'hidden';
    overhead.hidden = false;
    // RuneScape holds overhead text about five seconds; long lines get a little more.
    left = 4.5 + parsed.text.length * 0.04;
    overhead.style.opacity = '1';
  }

  return {
    get open() { return open; },
    show,
    hide: () => close(false),
    floatOwn(parsed: ParsedChat) {
      float(parsed);
    },
    isIgnored(userId: string) {
      return ignored.has(userId) || blocked.has(userId);
    },
    setBlocked(ids: ReadonlySet<string>) {
      const before = blocked;
      blocked = ids;
      for (const id of ids) if (!before.has(id)) options.onBlocked?.(id);
      for (const item of Array.from(log.children) as HTMLElement[]) {
        const from = said.get(item);
        if (!from) continue;
        if (ids.has(from.userId)) leaveLine(item);
        item.hidden = ids.has(from.userId);
      }
    },
    onSpeaker(run: SpeakerPress | null) {
      pressed = run;
      box.classList.toggle('names', run !== null);
      markNames();
    },
    setPad(on: boolean) {
      prompt.textContent = on ? 'Press View to chat' : 'Press Enter to chat';
      prompt.classList.toggle('pad', on);
    },
    local(name: string, text: string) {
      addLine(name, text.slice(0, CHAT_MAX_LENGTH), 'public');
    },
    system(text: string) {
      addLine(null, text, 'system');
    },
    place(point) {
      if (overhead.hidden) return;
      if (!point) {
        overhead.style.visibility = 'hidden';
        return;
      }
      overhead.style.visibility = 'visible';
      overhead.style.transform = `translate(${point.x.toFixed(1)}px, ${point.y.toFixed(1)}px) translate(-50%, -100%) scale(${point.scale.toFixed(3)})`;
    },
    attach,
    detach,
    update(dt) {
      if (overhead.hidden) return;
      left -= dt;
      if (left <= 0) {
        overhead.hidden = true;
        overhead.replaceChildren();
        return;
      }
      if (left < 0.4) overhead.style.opacity = String(left / 0.4);
    },
  };
}
