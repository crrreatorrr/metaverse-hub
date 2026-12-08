# In-game feedback

Players press **N twice** in the hub or in any game. The game pauses, a small window opens, and the
note they send is stored on the hub server. The owner works the notes in the admin panel at
`/admin/`.

## What a player sees

- N twice within 400 ms opens the window. One N does nothing, and N is ignored while typing in a
  text field. The games never see the N key.
- The window has seven options (Something broke, Unclear what to do, Too hard, Too easy, Controls
  feel off, Performance issue, Other) and an optional note. Keys 1–7 pick, Enter sends, Esc closes.
- The screenshot is taken before the window appears. The player can draw on it.
- Closing the window resumes the game exactly where it was. Online matches cannot pause; there the
  window says the game keeps running.
- Sending closes the window at once and shows the note's id in a small toast. If the hub cannot be
  reached, the note waits in the browser and is sent later.
- After an uncaught error a toast offers "Send report", with the error attached.
- Only signed-in hub accounts can send. Guests and games opened outside the hub get a one-line
  message instead of the window.

## What is stored

Each note has an id per game (`SHOOTER-0042`, `HUB-0007`), the sender's username and user id, the
options, the note, a status and a history. It also carries:

- the player's clock and time zone, the server's receive time and the in-game time
- level, mode, player position and player state, as the game reports them
- game version, frame rate, recent errors, and the last 24 game events (breadcrumbs)
- browser, screen size, input devices and the page path
- the screenshot, a JPEG no wider than 960 px and under about 140 KB

Everything except the frame-rate counter is gathered only when the window opens.

Tables (migration `0059_feedback`, `server/modules/src/games/hub_feedback.ts`):
`game.feedback`, `game.feedback_image`, `game.feedback_event`, `game.feedback_seq` and
`game.feedback_admin`.

## Statuses

`open` → `in_progress` → `fixed` (changed, waiting to be verified) → `resolved`.

A note becomes `resolved` only with a resolution summary **and** a note saying how the fix was
verified. The server and a table constraint both refuse it otherwise. Resolving deletes the
screenshot. The note, its details, its history and its point on the position map stay.

## Admin panel

`https://<domain>/admin/`. User `333`, password `333`, as the owner asked. This login is easy to
guess, so anyone who finds the page can read the notes and screenshots and change statuses. To
change the password:

```sql
UPDATE game.feedback_admin
   SET pass_sha256 = encode(sha256(convert_to('hub-feedback-admin:' || 'NEW PASSWORD', 'UTF8')), 'hex')
 WHERE username = '333';
```

Logins are limited to 10 tries per session user and 30 per client address per ten minutes. There is no server-wide limit, so other players cannot lock the admin out. A login lasts 12 hours.

### Deleting notes

For notes not worth keeping (tests, spam, duplicates). Tick them in the list, or use **Select all**
for everything the list is showing, then **Delete selected**; an open note also has **Delete
note** beside Save. The panel asks once, then the notes are gone for good with their screenshots
and history: there is no undo. A deleted note's number is not given to a later note. Changing the
tab or the level clears the ticks, so only notes on screen are ever deleted. The check agent's
script (`scripts/feedback-admin.mjs`) has no delete command.

The panel has one tab per game and one for the hub, filters by status and option, a search, a
position map per level, the note's screenshot and details, the status form, and JSON and CSV
export.

## Check

**Check** at the top of the panel starts the agent on every note that is not resolved yet.

Beside it are a **prompt** box and a **model** picker, both for the whole run and both optional:

- The prompt is your own words to the agent, up to 2,000 characters: which notes or games to work,
  what comes first, anything else it should know ("only the Sproto Open World notes", "start with
  the crash reports", "HUB-0012 and HUB-0015 are the same bug"). The worker adds it to the playbook
  for that run. It steers the run; it does not lift the playbook's "Never" list (no merge, deploy
  or push to `main`). Ctrl or Cmd with Enter in the box presses Check.
- The model is the one the agent runs on: Fable, Opus, Sonnet or Haiku (Claude Code's names for
  the latest of each), or **Worker default**, which leaves it to the worker (`FEEDBACK_MODEL`,
  else the agent's own default). The panel remembers the last pick in this browser.

Both are fixed when the run starts and are locked while one is in flight. The run bar shows the
run's model and prompt. Pressing Check while a run is in flight shows that run; the new prompt is
not added to it.

**A prompt is an instruction to an agent on your computer.** The worker takes one only from a hub
on the same computer (the local dev server). From any other hub, production included, it refuses:
the run fails at once, untouched, and its summary says why. To allow prompts there, start the
worker with `FEEDBACK_ALLOW_PROMPT=1`, and change the panel password first (see above): with the
default login, anyone who finds the page could then tell the agent on your computer what to do.
`FEEDBACK_ALLOW_PROMPT=0` refuses prompts everywhere. The model picker is not limited this way.

A worker started before this was added does not know prompts or models. Restart it after
updating its checkout. Until then a check with a prompt or a model fails at once and says so;
a plain Check still runs. Such a worker also reports no live view and takes no messages: the
panel says so in place of the agents.

### While a check runs

Under the run bar the panel shows the run live, refreshed every five seconds:

- **Agents**: the lead agent and every subagent it started (one fixer and one verifier per issue),
  each with its state (working, done, stopped, failed), its latest step, how many steps and tokens
  it has used and for how long it has run. A subagent names the notes it works on; they are links
  to the notes, and those notes carry an **Agent working** mark in the list.
- **Latest steps**: the last 40 steps of all agents, newest at the bottom, and the pull requests
  opened so far.
- **Message the agent**: write to the run while it works, for example "stop working on HUB-0004",
  "look at the crash first" or "why is the verifier taking so long?". **Message** on a subagent's
  row starts one about that subagent. The worker passes the message on within about five seconds
  and the agent reads it at its next step, without being restarted and without losing its
  subagents. Each message shows how far it got: waiting for the worker, passed to the agent, read
  by the agent, or not delivered (the run ended first). The lead agent answers in a line or two,
  which shows in the latest steps. Up to 2,000 characters a message and 60 messages a run. A
  message sent while the run still waits for a worker is delivered once one starts it.

After the run the same view stays, folded, with what each agent did, the cost and the number of
turns. **Earlier checks** lists the ten runs before it with their prompt, model and summary.

Messages are prompts, so the rule above holds for them too: the worker passes them on only from a
hub on the same computer, or with `FEEDBACK_ALLOW_PROMPT=1`. Where it does not, the message box is
off and says why. The live view itself needs nothing: it only reads.

How it works: the worker starts the agent with streaming input and output
(`--input-format stream-json --output-format stream-json`). It builds the report from the agent's
event stream (`scripts/feedback-activity.mjs`) and sends it with its heartbeat, which also brings
back the owner's new messages; it writes those to the agent's input. When the agent has finished,
no subagent is still working and no message is waiting, the worker closes the input and the agent
exits. `FEEDBACK_TICK_SECONDS` (5) sets how often the worker reports and asks for messages.

1. The panel calls `feedback.admin.check` with the prompt and the model. The server queues one run
   in `game.feedback_run` (migrations `0064_feedback_check` and `0079_feedback_check_prompt`). A
   unique index allows one queued-or-running run, so a second press, or a press in another tab,
   shows the run already in flight instead of starting another.
2. The worker on the owner's computer claims the queued run and starts Claude Code headless with
   `docs/feedback-check.md`, the playbook. Start it once and leave it running:

   ```bash
   HUB_URL=https://<domain> NAKAMA_SERVER_KEY=<client key> node scripts/feedback-worker.mjs
   ```

   Until a worker runs, the panel says the run is waiting for the worker. On the local dev server
   (`npm run dev`, `http://127.0.0.1:5173/admin/`) the panel has a **Start worker** / **Stop
   worker** control with the worker's log instead: the dev server starts the worker in the
   background (`apps/hub/feedback-worker-dev.ts`), writing to `~/.feedback-worker/worker.log`.
   Production serves the panel without that control.
3. The agent marks each note `in_progress` and starts one fixer subagent per issue (a note, or
   several notes about the very same problem), each in its own worktree, on its own branch and pull
   request, and marks them `fixed`. A separate verifier subagent per issue then checks each fix
   against the note. A note becomes `resolved` only when the fix is verified and merged to
   `main`, with the evidence as its verification note. A verified fix whose PR is still open stays
   `fixed` with the evidence in its history, and the next Check after the merge resolves it. Notes
   it cannot fix go back to `open` with a comment saying what the owner needs to decide.
4. The worker sends a heartbeat every minute. The panel shows the run's state and, at the end,
   the agent's summary. A run whose heartbeat stops for 30 minutes is marked failed, so a crashed
   worker does not block the next Check. **Cancel** in the panel stops the agent at its next
   heartbeat. Notes keep the status they had reached. Every note change the agent makes names its
   run, and the server refuses it once the run is canceled or over, so a stopped agent changes
   nothing more. If the worker itself is killed, its next start stops the agent it left behind.

### Pull request state

Each note can carry the pull request with its fix (the agent sets it; the panel's form edits it).
The list and the note show its status next to the PR's state: open, draft, merged or closed. The
worker keeps those current: every 30 seconds it asks GitHub (`gh pr view`, with the `gh` login
on that computer) about the PR of every unresolved note and reports the answers with
`feedback.admin.prstate`. A change of state goes into the note's history. The panel refreshes the
list every 15 seconds, so a merge shows on its own within about 45 seconds. `FEEDBACK_PR_SYNC_SECONDS` changes the
interval; `0` turns the sync off. Without a running worker the states stop updating.

The worker never merges, deploys or pushes to `main`. Its log for each run is in
`~/.feedback-worker/run-<id>.log`. `--dry-run` claims and closes runs without starting the
agent, to test the wiring; `--once` works one run and exits. While the agent works, the worker
prints each step (and each subagent's steps, labelled with the subagent) to its terminal and the
run log, and the panel's run bar shows the latest one. The raw stream is kept in
`~/.feedback-worker/run-<id>.jsonl`.

## RPCs

| RPC | Caller | Purpose |
|---|---|---|
| `feedback.can` | any session | May this player send feedback? |
| `feedback.submit` | signed-in account | Store one note. The game comes from the session. 6 per ten minutes, 40 per day. |
| `feedback.admin.login` | any session | `{user, pass}` → admin token |
| `feedback.admin.list` | admin token | Notes, counts per game and status |
| `feedback.admin.get` | admin token | One note with its screenshot and history |
| `feedback.admin.update` | admin token | Status, resolution, verification, fixing commit, pull request link |
| `feedback.admin.delete` | admin token | `{ids}` (up to 100) → `{deleted}`. Removes those notes for good, with their screenshots and history |
| `feedback.admin.prstate` | admin token | The worker reports each linked PR's state from GitHub |
| `feedback.admin.check` | admin token | `{prompt?, model?}` → queue a check run over every unresolved note, or return the one in flight. The prompt (up to 2,000 characters; longer is refused, not cut) and the model name are kept on the run for the worker |
| `feedback.admin.runs` | admin token | The run in flight and the latest runs. The run in flight, or else the latest one, carries `activity` and `messages` |
| `feedback.admin.claim` | admin token | `{worker, v, prompts}` → the worker takes the queued run. `prompts: true` says it passes the owner's messages on. A worker that sends no `v: 2` (one from before prompts and models) never gets a run that carries either: that run fails with "restart the worker" as its summary |
| `feedback.admin.run` | admin token | The worker's heartbeat and result; the panel's cancel. A heartbeat can carry `activity` (the live report, JSON text up to 24,000 characters) and `seen` / `missed` (ids of the owner's messages the agent read, or never will); it answers with the messages to pass on |
| `feedback.admin.say` | admin token | `{id, text}` → one message from the owner to the run in flight. Refused when the run is over (`not_running`) or its worker passes none on (`prompts_off`) |

## Adding it to a game

The window lives in the SDK (`packages/hub-sdk/src/feedback.ts`), so each game only supplies an
adapter:

```ts
import { feedbackTransportFromSdk, installFeedback } from '@metaverse/hub-sdk';

const feedback = installFeedback({
  title: 'My Game',
  version: BUILD_ID,
  transport: feedbackTransportFromSdk(sdk),
  pause: () => game.pause(),          // return false when the game cannot pause
  resume: () => game.resume(),
  context: () => ({ level, mode, position: { x, y }, gameTime, player: { hp } }),
  theme: { font: '"Press Start 2P", monospace', accent: '#ffd23f' },
});
feedback.breadcrumb('level_start', { level });   // optional
pauseMenuButton.onclick = () => feedback.open(); // optional
```

A WebGL game whose loop stops while paused should render one frame in `beforeCapture`, or the
screenshot taken from the pause menu is blank.

The screenshot shows the whole page as the player sees it: the canvases, with the page's HTML
(menus, HUD, panels) drawn over them. Since SDK 0.7.2 the SDK draws the HTML itself, with
modern-screenshot (MIT, vendored in `packages/hub-sdk/src/third_party`, loaded a few seconds after
start), so a game needs no code for it. Before that only canvases were copied, and an HTML main
menu came out as the background behind it. Notes for games:

- `canvases` names the canvases copied directly; every other canvas is drawn as part of the HTML.
- Game frames are held while the HTML is copied (well under a second) and the window waits for it
  at most 3 s.
- Web fonts from another origin (Google Fonts) are drawn only if their `<link>` has
  `crossorigin="anonymous"`; otherwise text falls back to a system font in the screenshot.
- `overlay: false` turns the HTML off; a function in `overlay` draws it instead of the SDK.
- Pass only the game's main canvas (or canvases) in `canvases`. A small canvas with CSS rounding or
  a border (a round minimap) loses both when copied directly; drawn with the HTML it keeps them.
- Known limits: the HTML is always drawn over the copied canvases, even an element the page hides
  behind one. `<progress>` and `<meter>` bars and input placeholders keep the browser's default
  look. A page opened from `file://` sends no screenshot, because the browser will not export a
  canvas there.

## From a terminal

`scripts/feedback-admin.mjs` lists, reads and updates notes through the same RPCs as the panel.
Agents use it to pick up open notes and to record a fix:

```bash
HUB_URL=https://<domain> NAKAMA_SERVER_KEY=<client key> node scripts/feedback-admin.mjs list --status open
```

Mark a note `fixed` when the change is made, and `resolved` only after the fix has been checked in
a build, with `--verification` saying how.
