// Feedback admin panel (/admin/). Lists the notes players send with N-N from the hub and the
// games, one tab per game, and moves them open → in progress → fixed → resolved. The server
// (feedback.admin.*) checks the login and refuses "resolved" without a verification note.
// Notes that are not worth keeping (tests, spam, duplicates) can be ticked and deleted.
import { HubSdkError, createNakamaClient, getOrCreateDeviceId } from '@metaverse/hub-sdk';
import './admin.css';
import { fetchAllNotes, newestOnly, readSession, writeSession } from './notes';

interface Note {
  id: string;
  game: string;
  userId: string;
  username: string;
  source: string;
  status: Status;
  categories: string[];
  note: string;
  level: string;
  mode: string;
  position: { x: number; y: number; z: number | null } | null;
  version: string;
  clientTime: string;
  gameTime: number | null;
  hasImage: boolean;
  resolution: string;
  verification: string;
  fixedCommit: string;
  /** The GitHub pull request with the fix, and its state as the worker last read it. */
  prUrl: string;
  prState: PrState | '';
  prCheckedAt: string | null;
  createdAt: string;
  updatedAt: string;
  meta?: Record<string, unknown>;
}

type Status = 'open' | 'in_progress' | 'fixed' | 'resolved';
type PrState = 'open' | 'draft' | 'merged' | 'closed';
type Counts = Record<string, Partial<Record<Status, number>>>;

/** A Check run (feedback.admin.check): one pass by the agent over every note not yet resolved. */
interface Run {
  id: number;
  state: 'queued' | 'running' | 'done' | 'failed' | 'canceled';
  requestedBy: string;
  worker: string;
  summary: string;
  noteCount: number;
  /** What the owner typed beside Check for this run, and the model picked there ('' = the worker's default). */
  prompt?: string;
  model?: string;
  /** Does the worker on this run pass the owner's messages on to the agent? */
  steer?: boolean;
  /** The worker's report of what the agents are doing; on the run in flight, or else the latest one. */
  activity?: unknown;
  messages?: RunMessage[];
  requestedAt: string;
  startedAt: string | null;
  heartbeatAt: string | null;
  finishedAt: string | null;
}

/** One subagent of a check run, as the worker reports it (scripts/feedback-activity.mjs). */
interface AgentInfo {
  id: string;
  name: string;
  kind: string;
  state: 'working' | 'done' | 'stopped' | 'failed';
  step: string;
  tools: number;
  tokens: number;
  started: string;
  ended: string;
  notes: string[];
}

interface Activity {
  at: string;
  lead: { step: string; steps: number; status: string };
  agents: AgentInfo[];
  feed: { t: string; who: string; text: string }[];
  prs: string[];
  result: { ok: boolean; cost: number; turns: number; ms: number } | null;
}

/** A message the owner sent to a run in flight, and how far it got. */
interface RunMessage {
  id: number;
  body: string;
  by: string;
  state: 'queued' | 'sent' | 'seen' | 'missed';
  at: string;
}

const STATUS_LABEL: Record<Status, string> = { open: 'Open', in_progress: 'In progress', fixed: 'Fixed, to verify', resolved: 'Resolved' };
const STATUS_COLOR: Record<Status, string> = { open: '#f5b942', in_progress: '#3de1ff', fixed: '#8d7dff', resolved: '#4ade80' };
const PR_LABEL: Record<PrState, string> = { open: 'PR open', draft: 'PR draft', merged: 'PR merged', closed: 'PR closed' };

/** "PR #184 · merged" for a note with a pull request, else null. */
function prPill(note: Note): HTMLElement | null {
  if (!note.prUrl) return null;
  const n = /\/pull\/(\d+)$/.exec(note.prUrl)?.[1] ?? '';
  const state = note.prState ? PR_LABEL[note.prState] : 'PR, state not checked yet';
  const pill = el('span', `pill pr ${note.prState || 'unknown'}`, `${state.replace('PR', `PR #${n}`)}`);
  pill.title = note.prCheckedAt ? `${note.prUrl} · checked ${when(note.prCheckedAt)}` : note.prUrl;
  return pill;
}

const CATEGORY_LABEL: Record<string, string> = {
  broke: 'Something broke',
  unclear: 'Unclear what to do',
  too_hard: 'Too hard',
  too_easy: 'Too easy',
  controls: 'Controls feel off',
  performance: 'Performance issue',
  other: 'Other',
};
const GAME_LABEL: Record<string, string> = {
  hub: 'Hub',
  hpos10i: 'HPOS10I',
  nobu: 'NOBU',
  'peoples-bitcoin': "People's Bitcoin",
  sproto: 'Sproto Duel',
  'sproto-fighter': 'Sproto Fighter',
  'sproto-arcade': 'Sproto Arcade',
  'sproto-coop-battle': 'Sproto Coop Battle',
  'sproto-open-world': 'Sproto Open World',
  'sproto-racer': 'Sproto Racer',
};
const TOKEN_KEY = 'hub:feedback-admin';

const client = createNakamaClient({ serverUrl: '', serverKey: __NAKAMA_SERVER_KEY__ });
const app = document.querySelector<HTMLElement>('#admin')!;
let sessionToken = '';
let adminToken = '';
let games: string[] = Object.keys(GAME_LABEL);
let counts: Counts = {};
let items: Note[] = [];
let total = 0;
let selectedId = '';
/** Notes ticked in the list for "Delete selected". Only ever holds notes the list is showing. */
const checked = new Set<string>();
const filter = { game: '', status: '', category: '', q: '', level: '' };

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

async function rpc<T>(id: string, body: Record<string, unknown>): Promise<T> {
  if (!sessionToken) sessionToken = (await client.authenticateDevice(getOrCreateDeviceId())).token;
  try {
    return await client.rpc<T>(id, body, { token: sessionToken });
  } catch (error) {
    // An expired device session: sign the device in again once.
    if (error instanceof HubSdkError && error.status === 401) {
      sessionToken = (await client.authenticateDevice(getOrCreateDeviceId())).token;
      return client.rpc<T>(id, body, { token: sessionToken });
    }
    throw error;
  }
}

function adminRpc<T>(id: string, body: Record<string, unknown> = {}): Promise<T> {
  return rpc<T>(id, { ...body, token: adminToken }).catch((error: unknown) => {
    if (error instanceof HubSdkError && error.code === 'unauthorized') {
      adminToken = '';
      writeSession(TOKEN_KEY, '');
      showLogin('Your login expired. Sign in again.');
    }
    throw error;
  });
}

function when(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function clock(seconds: number | null): string {
  if (seconds === null) return '';
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// ------------------------------------------------------------------ login

function showLogin(message = ''): void {
  window.clearTimeout(runTimer);
  window.clearTimeout(workerTimer);
  app.replaceChildren();
  const form = el('form', 'login');
  const user = el('input', 'field');
  user.autocomplete = 'username';
  const pass = el('input', 'field');
  pass.type = 'password';
  pass.autocomplete = 'current-password';
  const error = el('div', 'error', message);
  error.setAttribute('role', 'alert');
  const submit = el('button', 'btn primary', 'Sign in');
  submit.type = 'submit';
  const userLabel = el('label', '', 'User');
  userLabel.append(user);
  const passLabel = el('label', '', 'Password');
  passLabel.append(pass);
  form.append(el('h1', '', 'Feedback admin'), userLabel, passLabel, error, submit);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    submit.disabled = true;
    error.textContent = '';
    rpc<{ token: string }>('feedback.admin.login', { user: user.value.trim(), pass: pass.value })
      .then((result) => {
        adminToken = result.token;
        writeSession(TOKEN_KEY, adminToken);
        return showPanel();
      })
      .catch((e: unknown) => {
        const code = e instanceof HubSdkError ? e.code : '';
        error.textContent = code === 'bad_login' ? 'Wrong user or password.' : code === 'rate_limited' ? 'Too many attempts. Wait ten minutes.' : 'The hub server did not answer.';
      })
      .finally(() => {
        submit.disabled = false;
      });
  });
  app.append(form);
  user.focus();
}

// ------------------------------------------------------------------ panel

let listBox: HTMLElement;
let detailBox: HTMLElement;
let tabsBox: HTMLElement;
let mapBox: HTMLElement;
let totalLabel: HTMLElement;
let bulkBox: HTMLElement;
let bulkMessage = '';
let exportStatus: HTMLElement;

async function showPanel(): Promise<void> {
  app.replaceChildren();
  const wrap = el('div', 'wrap');
  const top = el('div', 'top');
  const who = el('div', 'who');
  const exportJson = el('button', 'btn', 'Export JSON');
  exportJson.addEventListener('click', () => void download('json', exportJson));
  const exportCsv = el('button', 'btn', 'Export CSV');
  exportCsv.addEventListener('click', () => void download('csv', exportCsv));
  exportStatus = el('span', 'msg');
  exportStatus.setAttribute('role', 'status');
  const out = el('button', 'btn', 'Sign out');
  out.addEventListener('click', () => {
    adminToken = '';
    writeSession(TOKEN_KEY, '');
    showLogin();
  });
  workerBox = el('div', 'worker');
  workerBox.hidden = true;
  who.append(workerBox, exportStatus, exportJson, exportCsv, out);
  top.append(el('h1', '', 'Feedback'), who);
  const checkBar = buildCheckBar();
  runBox = el('div', 'runbar');
  runBox.setAttribute('role', 'status');
  runBox.hidden = true;

  tabsBox = el('div', 'tabs');
  tabsBox.setAttribute('role', 'tablist');

  const filters = el('div', 'filters');
  const status = el('select', 'field');
  status.setAttribute('aria-label', 'Status');
  status.append(new Option('Any status', ''), ...(Object.keys(STATUS_LABEL) as Status[]).map((s) => new Option(STATUS_LABEL[s], s)));
  status.addEventListener('change', () => {
    filter.status = status.value;
    void load();
  });
  const category = el('select', 'field');
  category.setAttribute('aria-label', 'Option');
  category.append(new Option('Any option', ''), ...Object.entries(CATEGORY_LABEL).map(([id, label]) => new Option(label, id)));
  category.addEventListener('change', () => {
    filter.category = category.value;
    void load();
  });
  const search = el('input', 'field grow');
  search.type = 'search';
  search.placeholder = 'Search notes, players, IDs, levels';
  let timer = 0;
  search.addEventListener('input', () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      filter.q = search.value.trim();
      void load();
    }, 250);
  });
  const refresh = el('button', 'btn', 'Refresh');
  refresh.addEventListener('click', () => void load());
  totalLabel = el('span', 'who');
  filters.append(status, category, search, refresh, totalLabel);

  const cols = el('div', 'cols');
  const left = el('div');
  mapBox = el('div');
  bulkBox = el('div', 'bulk');
  listBox = el('div', 'list');
  left.append(mapBox, bulkBox, listBox);
  detailBox = el('div');
  cols.append(left, detailBox);
  workerLog = el('pre', 'workerlog');
  workerLog.hidden = true;
  wrap.append(top, workerLog, checkBar, runBox, buildLive(), tabsBox, filters, cols);
  app.append(wrap);
  await load();
  await loadRuns();
  await loadWorker();
}

/** Reloads the notes. `keepDetail` leaves the open note's panel alone (the run bar's refresh). */
let lastListAt = 0;

const startList = newestOnly();

/** The filters the server applies. */
function listFilter(): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (filter.game) body.game = filter.game;
  if (filter.status) body.status = filter.status;
  if (filter.category) body.category = filter.category;
  if (filter.q) body.q = filter.q;
  return body;
}

async function load(keepDetail = false): Promise<void> {
  lastListAt = Date.now();
  const newest = startList();
  let result: { items: Note[]; total: number; counts: Counts; games: string[] };
  try {
    result = await adminRpc('feedback.admin.list', { ...listFilter(), limit: 300 });
  } catch {
    if (adminToken && newest()) listBox.replaceChildren(el('div', 'empty', 'Could not load notes. Check the hub server and press Refresh.'));
    return;
  }
  if (!newest()) return;
  items = result.items;
  total = result.total;
  counts = result.counts;
  games = result.games;
  renderTabs();
  renderMap();
  renderList();
  if (keepDetail && selectedId) return;
  if (selectedId && items.some((n) => n.id === selectedId)) void select(selectedId);
  else detailBox.replaceChildren(el('div', 'empty', items.length ? 'Pick a note to see its screenshot and details.' : ''));
}

function renderTabs(): void {
  const tab = (game: string, label: string) => {
    const node = el('button', 'tab');
    node.type = 'button';
    node.setAttribute('role', 'tab');
    node.setAttribute('aria-selected', String(filter.game === game));
    const scope = game ? [counts[game] ?? {}] : Object.values(counts);
    const open = scope.reduce((sum, c) => sum + (c.open ?? 0) + (c.in_progress ?? 0) + (c.fixed ?? 0), 0);
    const all = scope.reduce((sum, c) => sum + (c.open ?? 0) + (c.in_progress ?? 0) + (c.fixed ?? 0) + (c.resolved ?? 0), 0);
    const n = el('span', open ? 'n hot' : 'n', `${open} open / ${all}`);
    node.append(el('span', '', label), n);
    node.addEventListener('click', () => {
      filter.game = game;
      filter.level = '';
      selectedId = '';
      checked.clear();
      bulkMessage = '';
      void load();
    });
    return node;
  };
  tabsBox.replaceChildren(tab('', 'All'), ...games.map((game) => tab(game, GAME_LABEL[game] ?? game)));
}

function renderList(): void {
  totalLabel.textContent = total > items.length ? `Showing ${items.length} of ${total}` : `${total} note${total === 1 ? '' : 's'}`;
  const shown = filter.level ? items.filter((n) => n.level === filter.level) : items;
  // A tick never outlives its row: what gets deleted is what is on screen.
  const visible = new Set(shown.map((n) => n.id));
  for (const id of checked) if (!visible.has(id)) checked.delete(id);
  renderBulk(shown);
  if (!shown.length) {
    listBox.replaceChildren(el('div', 'empty', 'No notes match. Players send them by pressing N twice.'));
    return;
  }
  listBox.replaceChildren(
    ...shown.map((note) => {
      const item = el('div', 'item');
      const tick = el('input', 'tick');
      tick.type = 'checkbox';
      tick.checked = checked.has(note.id);
      tick.setAttribute('aria-label', `Select ${note.id}`);
      tick.addEventListener('change', () => {
        if (tick.checked) checked.add(note.id);
        else checked.delete(note.id);
        bulkMessage = '';
        renderBulk(shown);
      });
      const row = el('button', 'row');
      row.type = 'button';
      row.setAttribute('aria-current', String(note.id === selectedId));
      const l1 = el('div', 'l1');
      l1.append(el('span', 'id', note.id), el('span', `pill ${note.status}`, STATUS_LABEL[note.status]));
      const pr = prPill(note);
      if (pr) l1.append(pr);
      const agent = workingOn.get(note.id);
      if (agent) {
        const pill = el('span', 'pill agent', 'Agent working');
        pill.title = `${agent.name}: ${agent.step}`;
        l1.append(pill);
      }
      for (const c of note.categories) l1.append(el('span', 'pill cat', CATEGORY_LABEL[c] ?? c));
      if (note.source === 'crash') l1.append(el('span', 'pill cat', 'After an error'));
      const l3 = el('div', 'l3');
      l3.append(el('span', '', note.username), el('span', '', when(note.createdAt)));
      if (note.level) l3.append(el('span', '', note.level));
      if (!filter.game) l3.append(el('span', '', GAME_LABEL[note.game] ?? note.game));
      row.append(l1, el('div', 'note', note.note || '(no note)'), l3);
      row.addEventListener('click', () => void select(note.id));
      item.append(tick, row);
      return item;
    }),
  );
}

/** The bar over the list: tick every note shown, and delete the ticked ones. */
function renderBulk(shown: Note[]): void {
  bulkBox.hidden = !shown.length && !bulkMessage;
  const all = el('input', 'tick');
  all.type = 'checkbox';
  all.checked = shown.length > 0 && checked.size === shown.length;
  all.indeterminate = checked.size > 0 && checked.size < shown.length;
  all.disabled = !shown.length;
  all.addEventListener('change', () => {
    if (all.checked) for (const n of shown) checked.add(n.id);
    else checked.clear();
    bulkMessage = '';
    renderList();
  });
  const label = el('label', 'all');
  label.append(all, checked.size ? `${checked.size} selected` : 'Select all');
  const remove = el('button', 'btn danger', checked.size > 1 ? `Delete ${checked.size} notes` : 'Delete selected');
  remove.type = 'button';
  remove.disabled = !checked.size;
  remove.addEventListener('click', () => void deleteNotes([...checked], remove));
  const message = el('span', 'msg', bulkMessage);
  message.setAttribute('role', 'status');
  bulkBox.replaceChildren(label, remove, message);
}

/**
 * Deletes notes for good after one confirmation (feedback.admin.delete takes 100 at a time).
 * Returns false when the owner backed out or the server refused.
 */
async function deleteNotes(ids: string[], button: HTMLButtonElement): Promise<boolean> {
  if (!ids.length) return false;
  const what = ids.length === 1 ? `note ${ids[0]}` : `${ids.length} notes`;
  if (!window.confirm(`Delete ${what} for good? The screenshot and history go too. This cannot be undone.`)) return false;
  button.disabled = true;
  let deleted = 0;
  let failed = false;
  try {
    for (let i = 0; i < ids.length; i += 100) {
      const result = await adminRpc<{ deleted: string[] }>('feedback.admin.delete', { ids: ids.slice(i, i + 100) });
      deleted += result.deleted.length;
      for (const id of result.deleted) checked.delete(id);
    }
  } catch {
    failed = true;
  }
  if (!adminToken) return false;
  if (ids.includes(selectedId)) selectedId = '';
  for (const id of ids) checked.delete(id);
  bulkMessage = failed
    ? `Could not delete${deleted ? ` all of them (${deleted} deleted)` : ''}. Try again.`
    : `Deleted ${deleted} note${deleted === 1 ? '' : 's'}.`;
  await load();
  return !failed;
}

// Position map: where on a level the notes were sent. One game and one level at a time.
function renderMap(): void {
  mapBox.replaceChildren();
  if (!filter.game) return;
  const placed = items.filter((n) => n.position);
  if (!placed.length) return;
  const levels = Array.from(new Set(placed.map((n) => n.level))).sort();
  if (!levels.includes(filter.level)) filter.level = levels.length === 1 ? levels[0]! : '';
  const panel = el('div', 'panel');
  panel.style.marginBottom = '12px';
  const head = el('div', 'legend');
  const pick = el('select', 'field');
  pick.setAttribute('aria-label', 'Level');
  pick.append(new Option('All levels (pick one to map)', ''), ...levels.map((l) => new Option(l || '(no level)', l)));
  pick.value = filter.level;
  pick.addEventListener('change', () => {
    filter.level = pick.value;
    renderMap();
    renderList();
  });
  head.append(el('strong', '', 'Where notes were sent'), pick);
  for (const s of Object.keys(STATUS_LABEL) as Status[]) {
    const item = el('span');
    const dot = el('span', 'dot');
    dot.style.background = STATUS_COLOR[s];
    item.append(dot, STATUS_LABEL[s]);
    head.append(item);
  }
  panel.append(head);
  const points = placed.filter((n) => n.level === filter.level);
  if (filter.level !== '' || levels.length === 1) {
    const canvas = el('canvas', 'map');
    panel.append(canvas);
    mapBox.append(panel);
    drawMap(canvas, points);
  } else {
    mapBox.append(panel);
  }
}

function drawMap(canvas: HTMLCanvasElement, points: Note[]): void {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const g = canvas.getContext('2d');
  if (!g || !points.length) return;
  g.scale(dpr, dpr);
  // 3D games walk on the x/z plane; 2D games use x/y with y growing downward.
  const flat = points.some((n) => n.position!.z !== null);
  const px = (n: Note) => n.position!.x;
  const py = (n: Note) => (flat ? (n.position!.z ?? 0) : n.position!.y);
  let minX = Math.min(...points.map(px));
  let maxX = Math.max(...points.map(px));
  let minY = Math.min(...points.map(py));
  let maxY = Math.max(...points.map(py));
  const padX = Math.max(1, (maxX - minX) * 0.08);
  const padY = Math.max(1, (maxY - minY) * 0.08);
  minX -= padX;
  maxX += padX;
  minY -= padY;
  maxY += padY;
  const margin = 26;
  const scale = Math.min((w - margin * 2) / (maxX - minX), (h - margin * 2) / (maxY - minY));
  const ox = (w - (maxX - minX) * scale) / 2;
  const oy = (h - (maxY - minY) * scale) / 2;
  const at = (n: Note): [number, number] => [ox + (px(n) - minX) * scale, oy + (py(n) - minY) * scale];
  g.strokeStyle = 'rgba(255,255,255,0.12)';
  g.strokeRect(ox, oy, (maxX - minX) * scale, (maxY - minY) * scale);
  g.fillStyle = '#a8b4ca';
  g.font = '11px ui-monospace, monospace';
  g.fillText(`x ${minX.toFixed(0)} … ${maxX.toFixed(0)}`, ox, oy + (maxY - minY) * scale + 14);
  g.fillText(`${flat ? 'z' : 'y'} ${minY.toFixed(0)} … ${maxY.toFixed(0)}`, ox, oy - 6);
  for (const n of points) {
    const [x, y] = at(n);
    g.beginPath();
    g.arc(x, y, n.id === selectedId ? 7 : 5, 0, Math.PI * 2);
    g.fillStyle = STATUS_COLOR[n.status];
    g.globalAlpha = n.status === 'resolved' ? 0.5 : 0.9;
    g.fill();
    g.globalAlpha = 1;
    if (n.id === selectedId) {
      g.lineWidth = 2;
      g.strokeStyle = '#fff';
      g.stroke();
    }
  }
  canvas.onclick = (event) => {
    const r = canvas.getBoundingClientRect();
    let best: Note | null = null;
    let bestD = 14 * 14;
    for (const n of points) {
      const [x, y] = at(n);
      const d = (x - (event.clientX - r.left)) ** 2 + (y - (event.clientY - r.top)) ** 2;
      if (d < bestD) {
        bestD = d;
        best = n;
      }
    }
    if (best) void select(best.id);
  };
}

// ------------------------------------------------------------------ check runs
//
// Check queues one run on the hub server. The worker on the owner's machine
// (scripts/feedback-worker.mjs) claims it and starts the agent, which works the notes and moves
// their statuses. The server allows one queued-or-running run, so a second Check shows the run
// already in flight instead of starting another.

let runBox: HTMLElement;
let checkButton: HTMLButtonElement;
let promptBox: HTMLTextAreaElement;
let modelPick: HTMLSelectElement;
let runTimer = 0;
let lastRun = '';
/** What is typed in the prompt box, kept while the panel is rebuilt (signing in again). */
let promptDraft = '';

/** The server's limit (RUN_PROMPT_MAX in hub_feedback.ts). */
const PROMPT_MAX = 2000;
const MODEL_KEY = 'hub:feedback-check-model';
/**
 * The models the agent can run on. The values are Claude Code's own names for the latest model
 * of each family (`claude --model opus`), so this list needs no change when a family moves on.
 * '' leaves the choice to the worker (FEEDBACK_MODEL, else the agent's own default).
 */
const MODELS: readonly (readonly [id: string, label: string])[] = [
  ['', 'Worker default'],
  ['fable', 'Fable'],
  ['opus', 'Opus'],
  ['sonnet', 'Sonnet'],
  ['haiku', 'Haiku'],
];
const modelLabel = (id: string): string => MODELS.find((m) => m[0] === id)?.[1] ?? id;

function savedModel(): string {
  try {
    const id = localStorage.getItem(MODEL_KEY) ?? '';
    return MODELS.some((m) => m[0] === id) ? id : '';
  } catch {
    return ''; // Storage is blocked: the picker still works, it just starts on the default.
  }
}

/** The row under the title: a prompt for the run, the model it runs on, and Check. */
function buildCheckBar(): HTMLElement {
  const bar = el('form', 'checkbar');
  promptBox = el('textarea', 'field');
  promptBox.rows = 1;
  promptBox.maxLength = PROMPT_MAX;
  promptBox.value = promptDraft;
  promptBox.placeholder = 'Optional. For example: only the Sproto Open World notes, and start with the crash reports.';
  promptBox.addEventListener('input', () => {
    promptDraft = promptBox.value;
  });
  // Enter starts a new line, as in any note; Ctrl or Cmd with Enter presses Check.
  promptBox.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      if (!checkButton.disabled) void startCheck();
    }
  });
  const promptLabel = el('label', 'grow', 'Prompt for this check');
  promptLabel.title = 'Added to the agent\u2019s instructions for the whole run: which notes or games to work, what comes first, anything else it should know';
  promptLabel.append(promptBox);

  modelPick = el('select', 'field');
  modelPick.append(...MODELS.map(([id, label]) => new Option(label, id)));
  modelPick.value = savedModel();
  modelPick.addEventListener('change', () => {
    try {
      localStorage.setItem(MODEL_KEY, modelPick.value);
    } catch {
      // Not remembered, that is all.
    }
  });
  const modelLabelBox = el('label', '', 'Model');
  modelLabelBox.title = 'The model the agent runs on for this check';
  modelLabelBox.append(modelPick);

  checkButton = el('button', 'btn primary', 'Check');
  checkButton.type = 'submit';
  checkButton.title = 'Start the agent on every note that is not resolved yet';
  bar.addEventListener('submit', (event) => {
    event.preventDefault();
    void startCheck();
  });
  bar.append(promptLabel, modelLabelBox, checkButton);
  return bar;
}

const RUN_LABEL: Record<Run['state'], string> = {
  queued: 'Waiting for the worker',
  running: 'Working',
  done: 'Last check finished',
  failed: 'Last check failed',
  canceled: 'Last check canceled',
};

async function startCheck(): Promise<void> {
  const prompt = promptBox.value.trim();
  const model = modelPick.value;
  checkButton.disabled = true;
  try {
    const result = await adminRpc<{ run: Run | null; created: boolean }>('feedback.admin.check', { prompt, model });
    if (!result.run) renderRun(null, null, 'Nothing to check: every note is resolved.');
    else if (!result.created) renderRun(result.run, null, prompt ? 'A check is already in progress. Your prompt was not added to it.' : 'A check is already in progress.');
    else if ((result.run.prompt ?? '') !== prompt || (result.run.model ?? '') !== model) {
      // A hub server from before prompts and models: it queued the run without them.
      renderRun(result.run, null, 'This hub server is older than this panel: the check started without your prompt and model. Cancel it if they matter.');
    } else {
      // The run has the prompt now; the box is free for the next one.
      promptBox.value = promptDraft = '';
      renderRun(result.run, null);
    }
  } catch (error) {
    const code = error instanceof HubSdkError ? error.code : '';
    renderRun(
      null,
      null,
      code === 'prompt_too_long'
        ? `The prompt is too long. Keep it under ${PROMPT_MAX} characters.`
        : code === 'bad_prompt' || code === 'bad_model'
          ? 'The hub server refused the prompt or the model.'
          : 'Could not start a check. Is the hub server up?',
    );
    checkButton.disabled = false;
    return;
  }
  scheduleRuns(3000);
}

async function cancelRun(run: Run): Promise<void> {
  if (!window.confirm(`Cancel check #${run.id}? Notes keep the status the agent gave them so far.`)) return;
  try {
    await adminRpc('feedback.admin.run', { id: run.id, state: 'canceled' });
  } catch {
    // Already finished: the next poll shows how it ended.
  }
  await loadRuns();
}

function scheduleRuns(ms: number): void {
  window.clearTimeout(runTimer);
  runTimer = window.setTimeout(() => void loadRuns(), ms);
}

async function loadRuns(): Promise<void> {
  const token = adminToken;
  if (!token) return;
  let result: { active: Run | null; runs: Run[] };
  try {
    result = await adminRpc('feedback.admin.runs', { limit: 10 });
  } catch {
    if (adminToken === token) scheduleRuns(30000);
    return;
  }
  // Signed out (or in again) while this was in flight: the panel it was for is gone.
  if (adminToken !== token) return;
  const latest = result.active ?? result.runs[0] ?? null;
  renderRun(result.active, result.active ? null : latest);
  renderLive(result.active, latest, result.runs);
  // The agent changes note statuses while it works: refresh the list with each heartbeat, but
  // leave the open note's form alone so nothing typed there is lost.
  const key = latest ? `${latest.id}:${latest.state}:${latest.heartbeatAt ?? ''}` : '';
  if (lastRun && key !== lastRun) void load(true);
  // Pull request states change on GitHub's clock (the worker syncs them every 30 s): refresh
  // the list every 15 s so a merge shows within about 45 s without pressing Refresh.
  else if (Date.now() - lastListAt >= 14000) void load(true);
  lastRun = key;
  scheduleRuns(result.active ? 5000 : 15000);
}

function renderRun(active: Run | null, last: Run | null, message = ''): void {
  // The prompt and the model belong to a run from its start: nothing to set while one is in flight.
  checkButton.disabled = promptBox.disabled = modelPick.disabled = !!active;
  checkButton.textContent = active ? 'Checking…' : 'Check';
  const run = active ?? last;
  if (!run && !message) {
    runBox.hidden = true;
    return;
  }
  runBox.hidden = false;
  runBox.className = `runbar ${run ? run.state : ''}`;
  const parts: (Node | string)[] = [];
  if (run) {
    parts.push(el('b', '', `${RUN_LABEL[run.state]} · check #${run.id}`));
    const detail: string[] = [`${run.noteCount} note${run.noteCount === 1 ? '' : 's'}`];
    if (run.model) detail.push(`model ${modelLabel(run.model)}`);
    if (run.state === 'queued')
      detail.push(
        workerAvailable
          ? `asked ${when(run.requestedAt)}; waiting for the worker (Start worker above if it is stopped)`
          : `asked ${when(run.requestedAt)}; waiting for the worker. Start it on your computer: npm run feedback:worker`,
      );
    if (run.state === 'running') detail.push(`on ${run.worker} since ${when(run.startedAt ?? run.requestedAt)}`);
    if (run.finishedAt && !active) detail.push(when(run.finishedAt));
    parts.push(el('span', '', detail.join(' · ')));
    if (run.prompt) parts.push(el('span', 'ask', `Prompt: ${run.prompt}`));
    if (run.summary) parts.push(el('span', 'sum', run.summary));
  }
  if (message) parts.push(el('span', 'msg', message));
  runBox.replaceChildren(...parts);
  if (active) {
    const cancel = el('button', 'btn', 'Cancel');
    cancel.addEventListener('click', () => void cancelRun(active));
    runBox.append(cancel);
  }
}

// ------------------------------------------------------------------ the run, live
//
// Under the run bar: what the lead agent and each subagent is doing (the worker's report, see
// scripts/feedback-activity.mjs), the latest steps, and a box to send the agent a message while
// it works. The worker passes the message on at its next heartbeat and the agent reads it at its
// next step. After the run the same view stays, folded, with what each agent did and the cost.

let liveBox: HTMLDetailsElement;
let liveTitle: HTMLElement;
let agentsBox: HTMLElement;
let stepsBox: HTMLElement;
let sayForm: HTMLFormElement;
let sayBox: HTMLTextAreaElement;
let sayButton: HTMLButtonElement;
let sayHint: HTMLElement;
let saidBox: HTMLElement;
let historyBox: HTMLDetailsElement;
let historyList: HTMLElement;
/** The run the live view shows, and whether the owner folded or opened it by hand. */
let liveRun: Run | null = null;
let liveShownFor = 0;
let sayDraft = '';
let sayError = '';
/**
 * What each part of the view last drew. A part is redrawn only when this changes, so a button or
 * link in it keeps the keyboard focus between two refreshes that bring nothing new.
 */
const drawn = { agents: '', said: '', history: '' };
/** Note id → the subagent working on it now, for the "Agent working" mark in the list. */
const workingOn = new Map<string, AgentInfo>();

/** The server's limit (RUN_MESSAGE_MAX in hub_feedback.ts). */
const MESSAGE_MAX = 2000;
const AGENT_STATE: Record<AgentInfo['state'], string> = { working: 'Working', done: 'Done', stopped: 'Stopped', failed: 'Failed' };
const MESSAGE_STATE: Record<RunMessage['state'], string> = {
  queued: 'waiting for the worker',
  sent: 'passed to the agent',
  seen: 'read by the agent',
  missed: 'not delivered',
};

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/** The worker's report, with every field checked: the hub stores it as the worker sent it. */
function readActivity(raw: unknown): Activity | null {
  if (!raw || typeof raw !== 'object') return null;
  const a = raw as Record<string, unknown>;
  const lead = (a.lead && typeof a.lead === 'object' ? a.lead : {}) as Record<string, unknown>;
  const agents = (Array.isArray(a.agents) ? a.agents : []).slice(0, 60).flatMap((item): AgentInfo[] => {
    if (!item || typeof item !== 'object') return [];
    const g = item as Record<string, unknown>;
    const state = str(g.state, 16);
    return [
      {
        id: str(g.id, 80),
        name: str(g.name, 120) || 'subagent',
        kind: str(g.kind, 40),
        state: state === 'done' || state === 'stopped' || state === 'failed' ? state : 'working',
        step: str(g.step, 200),
        tools: count(g.tools),
        tokens: count(g.tokens),
        started: str(g.started, 40),
        ended: str(g.ended, 40),
        notes: (Array.isArray(g.notes) ? g.notes : []).slice(0, 8).flatMap((n) => (typeof n === 'string' && /^[A-Z][A-Z0-9]{1,15}-\d{3,6}$/.test(n) ? [n] : [])),
      },
    ];
  });
  const feed = (Array.isArray(a.feed) ? a.feed : []).slice(-60).flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const f = item as Record<string, unknown>;
    return [{ t: str(f.t, 40), who: str(f.who, 120), text: str(f.text, 300) }];
  });
  const result = a.result && typeof a.result === 'object' ? (a.result as Record<string, unknown>) : null;
  return {
    at: str(a.at, 40),
    lead: { step: str(lead.step, 200), steps: count(lead.steps), status: str(lead.status, 200) },
    agents,
    feed,
    prs: (Array.isArray(a.prs) ? a.prs : []).slice(0, 30).flatMap((u) => (typeof u === 'string' && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(u) ? [u] : [])),
    result: result ? { ok: result.ok === true, cost: count(result.cost), turns: count(result.turns), ms: count(result.ms) } : null,
  };
}

/** "4 min", "1 h 12 min", "40 s" between two times (the second defaults to now). */
function span(from: string, to = ''): string {
  const start = Date.parse(from);
  const end = to ? Date.parse(to) : Date.now();
  if (Number.isNaN(start) || Number.isNaN(end)) return '';
  const s = Math.max(0, Math.round((end - start) / 1000));
  if (s < 90) return `${s} s`;
  const m = Math.round(s / 60);
  return m < 90 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

const clockTime = (iso: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
};

function buildLive(): HTMLElement {
  drawn.agents = drawn.said = drawn.history = '';
  const box = el('div', 'livewrap');
  liveBox = el('details', 'live');
  liveBox.hidden = true;
  const summary = el('summary');
  liveTitle = el('span', 'livetitle');
  summary.append(liveTitle);
  // Folded or opened by hand: leave it that way for this run.
  summary.addEventListener('click', () => {
    liveShownFor = liveRun?.id ?? 0;
  });
  agentsBox = el('div', 'agents');
  const stepsWrap = el('details', 'steps');
  stepsWrap.open = true;
  stepsWrap.append(el('summary', '', 'Latest steps'));
  stepsBox = el('pre', 'feed');
  stepsBox.tabIndex = 0;
  stepsBox.setAttribute('aria-label', 'Latest steps of the agents');
  stepsWrap.append(stepsBox);

  sayForm = el('form', 'say');
  sayBox = el('textarea', 'field');
  sayBox.rows = 1;
  sayBox.maxLength = MESSAGE_MAX;
  sayBox.value = sayDraft;
  sayBox.placeholder = 'Redirect the run: stop working on HUB-0004, look at the crash first, why is the verifier taking so long?';
  sayBox.addEventListener('input', () => {
    sayDraft = sayBox.value;
    sayError = '';
  });
  sayBox.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      if (!sayButton.disabled) void sendSay();
    }
  });
  const sayLabel = el('label', 'grow', 'Message the agent');
  sayLabel.append(sayBox);
  sayButton = el('button', 'btn primary', 'Send');
  sayButton.type = 'submit';
  sayForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void sendSay();
  });
  sayForm.append(sayLabel, sayButton);
  sayHint = el('div', 'sayhint');
  sayHint.setAttribute('role', 'status');
  saidBox = el('div', 'said');
  liveBox.append(summary, agentsBox, stepsWrap, sayForm, sayHint, saidBox);

  historyBox = el('details', 'runhistory');
  historyBox.hidden = true;
  historyBox.append(el('summary', '', 'Earlier checks'));
  historyList = el('div', 'historylist');
  historyBox.append(historyList);
  box.append(liveBox, historyBox);
  return box;
}

async function sendSay(): Promise<void> {
  const run = liveRun;
  const text = sayBox.value.trim();
  if (!run || !text) return;
  // Nothing can be typed while it is on its way, so what the box holds is what was sent.
  const focused = document.activeElement === sayBox;
  sayButton.disabled = sayBox.disabled = true;
  try {
    await adminRpc('feedback.admin.say', { id: run.id, text });
    sayBox.value = sayDraft = '';
    sayError = '';
  } catch (error) {
    const code = error instanceof HubSdkError ? error.code : '';
    sayError =
      code === 'not_running'
        ? 'This check is over: the message was not sent.'
        : code === 'prompts_off'
          ? 'The worker on this check does not pass messages on.'
          : code === 'text_too_long'
            ? `The message is too long. Keep it under ${MESSAGE_MAX} characters.`
            : code === 'too_many'
              ? 'This check has had as many messages as it takes.'
              : 'Could not send the message. Is the hub server up to date and running?';
  }
  // Open again, then the refresh sets the box and the button by the run's state (if the hub
  // cannot be reached they stay open, and a second try says so).
  sayButton.disabled = sayBox.disabled = false;
  await loadRuns();
  if (focused && !sayBox.disabled) sayBox.focus();
}

function agentRow(state: string, stateLabel: string, name: string, step: string, meta: string, notes: string[], onMessage: (() => void) | null): HTMLElement {
  const row = el('div', `arow ${state}`);
  const dot = el('span', `adot ${state}`);
  dot.title = stateLabel;
  const head = el('div', 'ahead');
  head.append(dot, el('b', '', name), el('span', 'astate', stateLabel));
  for (const id of notes) {
    const note = el('button', 'pill notelink', id);
    note.type = 'button';
    note.title = `Open ${id}`;
    note.addEventListener('click', () => void select(id));
    head.append(note);
  }
  if (meta) head.append(el('span', 'ameta', meta));
  if (onMessage) {
    const say = el('button', 'btn small', 'Message');
    say.type = 'button';
    say.title = `Write a message to the agent about "${name}"`;
    say.addEventListener('click', onMessage);
    head.append(say);
  }
  row.append(head);
  if (step) row.append(el('div', 'astep', step));
  return row;
}

function renderLive(active: Run | null, latest: Run | null, runs: Run[]): void {
  const run = active ?? latest;
  liveRun = active;
  const activity = run ? readActivity(run.activity) : null;
  const messages = run?.messages ?? [];

  // Which notes have a subagent on them right now, for the list.
  const before = [...workingOn.keys()].join(' ');
  workingOn.clear();
  if (active && activity) for (const agent of activity.agents) if (agent.state === 'working') for (const id of agent.notes) workingOn.set(id, agent);
  if ([...workingOn.keys()].join(' ') !== before) renderList();

  const earlier = runs.filter((r) => r.id !== run?.id);
  historyBox.hidden = !earlier.length;
  const historyKey = JSON.stringify(earlier.map((r) => [r.id, r.state, r.summary, r.finishedAt]));
  if (historyKey !== drawn.history) {
    drawn.history = historyKey;
    historyList.replaceChildren(
      ...earlier.map((r) => {
        const row = el('div', `hrow ${r.state}`);
        const bits = [`${r.noteCount} note${r.noteCount === 1 ? '' : 's'}`, when(r.finishedAt ?? r.requestedAt)];
        if (r.startedAt && r.finishedAt) bits.push(span(r.startedAt, r.finishedAt));
        if (r.model) bits.push(`model ${modelLabel(r.model)}`);
        row.append(el('b', '', `Check #${r.id} · ${r.state}`), el('span', '', bits.join(' · ')));
        if (r.prompt) row.append(el('span', 'ask', `Prompt: ${r.prompt}`));
        if (r.summary) row.append(el('span', 'sum', r.summary));
        return row;
      }),
    );
  }

  if (!run || (!activity && !messages.length && !active)) {
    liveBox.hidden = true;
    return;
  }
  liveBox.hidden = false;
  // Open while a run is in flight and folded once it is over, until the owner chooses otherwise.
  if (liveShownFor !== run.id) liveBox.open = !!active;

  const agents = activity?.agents ?? [];
  const working = agents.filter((a) => a.state === 'working').length;
  const title: string[] = [active ? `Agents on check #${run.id}` : `What check #${run.id} did`];
  if (agents.length) title.push(active ? `${working} of ${agents.length} subagent${agents.length === 1 ? '' : 's'} working` : `${agents.length} subagent${agents.length === 1 ? '' : 's'}`);
  if (activity?.result) {
    if (activity.result.cost) title.push(`$${activity.result.cost.toFixed(2)}`);
    if (activity.result.turns) title.push(`${activity.result.turns} turns`);
  }
  if (active && activity?.at) title.push(`reported ${clockTime(activity.at)}`);
  liveTitle.textContent = title.join(' · ');

  const rows: HTMLElement[] = [];
  const about = (name: string) => () => {
    liveBox.open = true;
    if (!sayBox.value.includes(`"${name}"`)) sayBox.value = sayDraft = `${sayBox.value ? `${sayBox.value.trimEnd()}\n` : ''}About "${name}": `;
    sayBox.focus();
  };
  const canSay = !!active && (active.state === 'queued' || active.steer === true);
  if (activity) {
    const leadState = active ? (active.state === 'running' ? 'working' : 'queued') : 'done';
    rows.push(
      agentRow(
        leadState,
        active ? (active.state === 'running' ? 'Working' : 'Waiting for the worker') : 'Finished',
        'Lead agent',
        [activity.lead.status, activity.lead.step].filter(Boolean).join(' · '),
        activity.lead.steps ? `${activity.lead.steps} step${activity.lead.steps === 1 ? '' : 's'}` : '',
        [],
        null,
      ),
    );
    for (const agent of agents) {
      const meta: string[] = [];
      if (agent.tools) meta.push(`${agent.tools} step${agent.tools === 1 ? '' : 's'}`);
      if (agent.tokens) meta.push(`${Math.round(agent.tokens / 1000)}k tokens`);
      const time = span(agent.started, agent.state === 'working' && active ? '' : agent.ended);
      if (time && (agent.ended || active)) meta.push(time);
      // A run that is over has nobody working, whatever the last report said.
      const state = !active && agent.state === 'working' ? 'stopped' : agent.state;
      rows.push(agentRow(state, AGENT_STATE[state], agent.name, agent.step, meta.join(' · '), agent.notes, canSay && state === 'working' ? about(agent.name) : null));
    }
    for (const url of activity.prs) {
      const link = el('a', 'prlink', url.replace('https://github.com/', ''));
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      rows.push(link);
    }
  } else if (active) {
    rows.push(el('div', 'empty', active.state === 'queued' ? 'Waiting for the worker to take this check.' : 'The worker has not reported what the agents are doing yet. A worker from before this view reports nothing: restart it from an updated checkout.'));
  }
  // The times in the rows move on by themselves; they are part of what is drawn.
  const agentsKey = JSON.stringify([run.id, active?.state, canSay, rows.map((row) => row.textContent)]);
  if (agentsKey !== drawn.agents) {
    drawn.agents = agentsKey;
    agentsBox.replaceChildren(...rows);
  }

  // The steps scroll with the news unless the owner scrolled up to read.
  const pinned = stepsBox.scrollHeight - stepsBox.scrollTop - stepsBox.clientHeight < 24;
  stepsBox.textContent = (activity?.feed ?? []).map((f) => `${clockTime(f.t)}  ${f.who ? `[${f.who}] ` : ''}${f.text}`).join('\n');
  (stepsBox.parentElement as HTMLElement).hidden = !activity?.feed.length;
  if (pinned) stepsBox.scrollTop = stepsBox.scrollHeight;

  sayForm.hidden = !active;
  sayBox.disabled = !canSay;
  sayButton.disabled = !canSay;
  sayHint.className = `sayhint${sayError ? ' bad' : ''}`;
  sayHint.textContent = !active
    ? ''
    : sayError ||
      (canSay
        ? active.state === 'queued'
          ? 'The message waits with the check: the agent gets it once a worker has started it.'
          : 'The agent reads it at its next step, without stopping its subagents. Ctrl or Cmd with Enter sends.'
        : 'The worker on this check does not pass messages on. Restart it from an updated checkout; for a hub on another computer it also needs FEEDBACK_ALLOW_PROMPT=1.');
  sayHint.hidden = !sayHint.textContent;

  const saidKey = JSON.stringify([!!active, messages.map((m) => [m.id, m.state])]);
  if (saidKey !== drawn.said) {
    drawn.said = saidKey;
    saidBox.replaceChildren(
      ...messages.map((m) => {
        // Nothing more is delivered once the run is over.
        const state = !active && (m.state === 'queued' || m.state === 'sent') ? 'missed' : m.state;
        const row = el('div', `omsg ${state}`);
        row.append(el('span', 'mstate', `${MESSAGE_STATE[state]} · ${clockTime(m.at)}`), el('span', 'mbody', m.body));
        return row;
      }),
    );
  }
  saidBox.hidden = !messages.length;
}

// ------------------------------------------------------------------ worker
//
// On the local dev server (`npm run dev`) the panel can see, start and stop the worker on this
// computer (apps/hub/feedback-worker-dev.ts). Production has no such endpoint: the control stays
// hidden and the run bar says how to start the worker by hand.

interface WorkerState {
  available: true;
  running: boolean;
  pid: number | null;
  log: string;
}

let workerBox: HTMLElement;
let workerLog: HTMLElement;
let workerTimer = 0;
let workerAvailable = false;

async function workerCall(path: string, method: 'GET' | 'POST'): Promise<WorkerState | null> {
  try {
    const response = await fetch(path, { method, headers: { Accept: 'application/json', 'X-Feedback-Worker': '1' } });
    if (!response.ok || !(response.headers.get('content-type') ?? '').includes('application/json')) return null;
    const state = (await response.json()) as WorkerState;
    return state.available ? state : null;
  } catch {
    return null;
  }
}

async function loadWorker(): Promise<void> {
  window.clearTimeout(workerTimer);
  if (!adminToken) return;
  renderWorker(await workerCall('/__feedback/worker', 'GET'));
  if (workerAvailable) workerTimer = window.setTimeout(() => void loadWorker(), 5000);
}

async function workerAction(action: 'start' | 'stop', button: HTMLButtonElement): Promise<void> {
  button.disabled = true;
  button.textContent = action === 'start' ? 'Starting…' : 'Stopping…';
  renderWorker(await workerCall(`/__feedback/worker/${action}`, 'POST'));
  void loadRuns();
}

function renderWorker(state: WorkerState | null): void {
  workerAvailable = !!state;
  workerBox.hidden = !state;
  if (!state) {
    workerLog.hidden = true;
    return;
  }
  const dot = el('span', `wdot ${state.running ? 'on' : 'off'}`);
  const label = el('span', '', state.running ? `Worker running (pid ${state.pid})` : 'Worker stopped');
  const toggle = el('button', 'btn', state.running ? 'Stop worker' : 'Start worker');
  toggle.addEventListener('click', () => void workerAction(state.running ? 'stop' : 'start', toggle));
  const logButton = el('button', 'btn', workerLog.hidden ? 'Log' : 'Hide log');
  logButton.addEventListener('click', () => {
    workerLog.hidden = !workerLog.hidden;
    renderWorker(state);
  });
  workerBox.replaceChildren(dot, label, toggle, logButton);
  workerLog.textContent = state.log || 'The worker has not written anything yet. A worker started in a terminal writes there instead.';
  if (!workerLog.hidden) workerLog.scrollTop = workerLog.scrollHeight;
}

// ------------------------------------------------------------------ detail

async function select(id: string): Promise<void> {
  selectedId = id;
  renderList();
  renderMap();
  let result: { item: Note; image: string | null; events: { status: string; by: string; summary: string; at: string }[] };
  try {
    result = await adminRpc('feedback.admin.get', { id });
  } catch {
    return;
  }
  if (selectedId !== id) return;
  const note = result.item;
  const meta = note.meta ?? {};
  const panel = el('div', 'panel');
  const title = el('h2');
  title.append(el('span', '', note.id), el('span', `pill ${note.status}`, STATUS_LABEL[note.status]));
  const titlePr = prPill(note);
  if (titlePr) title.append(titlePr);
  for (const c of note.categories) title.append(el('span', 'pill cat', CATEGORY_LABEL[c] ?? c));
  panel.append(title, el('div', 'note', note.note || '(no note)'));

  if (result.image && /^data:image\/(jpeg|webp|png);base64,/.test(result.image)) {
    const img = el('img', 'shot');
    img.src = result.image;
    img.alt = `Screenshot sent with ${note.id}`;
    panel.append(img);
  } else {
    panel.append(el('div', 'gone', note.status === 'resolved' ? 'Screenshot deleted when this note was resolved.' : 'No screenshot was sent with this note.'));
  }

  const kv = el('dl', 'kv');
  const row = (label: string, value: unknown) => {
    if (value === null || value === undefined || value === '') return;
    kv.append(el('dt', '', label), el('dd', '', typeof value === 'string' ? value : JSON.stringify(value)));
  };
  if (note.prUrl) {
    const link = el('a', '', note.prUrl.replace('https://github.com/', ''));
    link.href = note.prUrl;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    const dd = el('dd');
    dd.append(link, ` · ${note.prState ? PR_LABEL[note.prState].replace('PR ', '') : 'not checked yet'}`);
    if (note.prCheckedAt) dd.append(` · checked ${when(note.prCheckedAt)}`);
    kv.append(el('dt', '', 'Pull request'), dd);
  }
  row('Player', `${note.username} (${note.userId})`);
  row('Game', GAME_LABEL[note.game] ?? note.game);
  row('Sent', `${when(note.createdAt)} (server)`);
  row('Player clock', note.clientTime ? `${note.clientTime} · ${String(meta.timezone ?? '')}` : '');
  row('In-game time', clock(note.gameTime));
  row('Level', note.level);
  row('Mode', note.mode);
  row('Position', note.position ? `x ${note.position.x}, y ${note.position.y}${note.position.z === null ? '' : `, z ${note.position.z}`}` : '');
  row('Version', note.version);
  row('Paused', meta.paused === undefined ? '' : meta.paused ? 'Yes' : 'No, game kept running');
  row('Frame rate', meta.perf);
  row('Player state', meta.player);
  row('Extra', meta.extra);
  row('Screen', meta.viewport);
  row('Input', meta.input);
  row('Browser', meta.userAgent);
  row('Page', meta.page);
  row('Session length', typeof meta.sessionSeconds === 'number' ? clock(meta.sessionSeconds) : '');
  const details = el('div');
  details.append(el('h3', '', 'Details'), kv);
  panel.append(details);

  const list = (label: string, value: unknown) => {
    if (!Array.isArray(value) || !value.length) return;
    const box = el('div');
    box.append(el('h3', '', label), el('pre', '', value.map((v) => JSON.stringify(v)).join('\n')));
    panel.append(box);
  };
  list('Recent errors', meta.errors);
  list('What happened just before', meta.breadcrumbs);

  // Status form.
  const form = el('form', 'form');
  const status = el('select', 'field');
  status.append(...(Object.keys(STATUS_LABEL) as Status[]).map((s) => new Option(STATUS_LABEL[s], s)));
  status.value = note.status;
  const resolution = el('textarea', 'field');
  resolution.value = note.resolution;
  resolution.maxLength = 600;
  const verification = el('textarea', 'field');
  verification.value = note.verification;
  verification.maxLength = 600;
  const commit = el('input', 'field');
  commit.value = note.fixedCommit;
  commit.maxLength = 120;
  const pr = el('input', 'field');
  pr.value = note.prUrl;
  pr.maxLength = 300;
  pr.placeholder = 'https://github.com/<owner>/<repo>/pull/<number>';
  const comment = el('input', 'field');
  comment.maxLength = 600;
  const error = el('div', 'error');
  error.setAttribute('role', 'alert');
  const save = el('button', 'btn primary', 'Save');
  save.type = 'submit';
  const labelled = (text: string, field: HTMLElement) => {
    const label = el('label', '', text);
    label.append(field);
    return label;
  };
  const remove = el('button', 'btn danger', 'Delete note');
  remove.type = 'button';
  remove.addEventListener('click', () => {
    void deleteNotes([note.id], remove).then((done) => {
      if (!done) remove.disabled = false;
    });
  });
  const line = el('div', 'line');
  line.append(save, error, remove);
  form.append(
    el('h3', '', 'Status'),
    labelled('Status', status),
    labelled('Resolution summary (what changed)', resolution),
    labelled('How the fix was verified (needed to resolve)', verification),
    labelled('Fixing commit', commit),
    labelled('Pull request (its state updates on its own)', pr),
    labelled('Comment for the history (optional)', comment),
    line,
  );
  if (note.hasImage) form.append(el('div', 'who', 'Resolving deletes the screenshot. The note, its details and its place on the map stay.'));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    save.disabled = true;
    error.textContent = '';
    // Only what was changed here: the agent may have moved this note since the form opened,
    // and resending the old values would undo its work.
    const body: Record<string, unknown> = { id: note.id, comment: comment.value };
    if (status.value !== note.status) body.status = status.value;
    if (resolution.value !== note.resolution) body.resolution = resolution.value;
    if (verification.value !== note.verification) body.verification = verification.value;
    if (commit.value !== note.fixedCommit) body.fixedCommit = commit.value;
    if (pr.value.trim() !== note.prUrl) body.prUrl = pr.value.trim();
    adminRpc('feedback.admin.update', body)
      .then(() => load())
      .catch((e: unknown) => {
        const code = e instanceof HubSdkError ? e.code : '';
        error.textContent =
          code === 'verification_required'
            ? 'Say how the fix was verified before resolving.'
            : code === 'resolution_required'
              ? 'Add a short resolution summary before resolving.'
              : code === 'bad_pr_url'
                ? 'The pull request link should look like https://github.com/<owner>/<repo>/pull/<number>.'
              : 'Could not save. Try again.';
        save.disabled = false;
      });
  });
  panel.append(form);

  if (result.events.length) {
    const history = el('div', 'history');
    for (const e of result.events) {
      const item = el('div');
      item.append(el('b', '', STATUS_LABEL[e.status as Status] ?? e.status), ` · ${when(e.at)} · ${e.by} · ${e.summary}`);
      history.append(item);
    }
    const box = el('div');
    box.append(el('h3', '', 'History'), history);
    panel.append(box);
  }
  detailBox.replaceChildren(panel);
}

// ------------------------------------------------------------------ export

/** Saves every note behind the current filters, not only the ones the list has loaded. */
async function download(kind: 'json' | 'csv', button: HTMLButtonElement): Promise<void> {
  const name = `feedback-${filter.game || 'all'}-${new Date().toISOString().slice(0, 10)}.${kind}`;
  const filters = listFilter();
  button.disabled = true;
  exportStatus.textContent = 'Exporting…';
  let notes: Note[];
  try {
    notes = await fetchAllNotes<Note>((limit, offset) => adminRpc('feedback.admin.list', { ...filters, limit, offset }));
  } catch {
    exportStatus.textContent = 'Could not export. Try again.';
    return;
  } finally {
    button.disabled = false;
  }
  exportStatus.textContent = `Exported ${notes.length} note${notes.length === 1 ? '' : 's'}.`;
  let text: string;
  if (kind === 'json') {
    text = JSON.stringify(notes, null, 2);
  } else {
    const columns: (keyof Note)[] = ['id', 'game', 'status', 'username', 'createdAt', 'categories', 'note', 'level', 'mode', 'version', 'resolution', 'verification', 'fixedCommit'];
    const cell = (value: unknown) => {
      let s = Array.isArray(value) ? value.join('; ') : String(value ?? '');
      // Keep spreadsheet apps from running a note as a formula.
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
      return `"${s.replaceAll('"', '""')}"`;
    };
    text = [columns.join(','), ...notes.map((n) => columns.map((c) => cell(n[c])).join(','))].join('\r\n');
  }
  const url = URL.createObjectURL(new Blob([text], { type: kind === 'json' ? 'application/json' : 'text/csv' }));
  const link = el('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

adminToken = readSession(TOKEN_KEY);
if (adminToken) void showPanel();
else showLogin();
