# @metaverse/hub-sdk

Client for a game page that was opened from the hub. The hub puts a one-time ticket in the URL fragment (`#t=`). `redeemTicket` strips that fragment immediately and exchanges it for a Nakama session using the server key only. Later calls use that session. With no ticket and no saved session, every method no-ops, so the game still runs on its own.

Version 0.17.3 loses nobody who enters a room at the same moment. No method, type or option changes.
- **`match.presences` and `onPresence`.** Who came or went while `joinMatch` or a re-join was still on its way is in the list now. Before, that player could be missing for the whole match.
- **A match that ends, or removes the player, before `joinMatch` is done** rejects it with `match_ended`. Before, the page got a match that looked open and never said a word.

Version 0.17.2 brings a player back in time after a lost connection. No method, type or option changes, and a game's code stays as it is.
- **`reconnect.giveUpAfterMs`.** One pause between two tries could be longer than the time that was left, so a player lost a seat that the server still held although the network was back. A pause now takes at most half of the time that is left. After the end of that time the state is `closed` about a hundredth of it later. It could take 15 s more before.
- **Online again.** When the browser reports that it is online again, the client tries at once, with every setting except `reconnect: false`. A try that still hangs is replaced.
- Without `giveUpAfterMs` the pauses are as before.

Version 0.17.1 repairs what 0.17.0 left open. No method, type or option changes, and a game's code stays as it is.
- **More than one `init` on a page.** After an ending, a second `init` that opens no session leaves the state `ended` and `exit()` working. Calls that overlap keep what was known, and name each new item once. A look that the hub has confirmed is in `init().worn`, also when `init` gets no answer.
- **A waiting reward that finds the session over** while the login is renewed on the way: the state is `ended` at once. It stayed `live` before. This one can also happen with one `init` for each page load.
- **Another player's session on its way** (the browser's Back). Until that `init` is through, `submitScore`, `getInventory`, `equipItem`, `setMatureOk` and `recordImport` reject with `session_closed` and `details.arriving: true`, as saves do. A progress store that is attached early waits, and says `error` when no session of its player comes.
- **The import question.** When the device's progress is emptied while it is open, `accept()` answers `failed`, and the question can come again.
- **A device clock that is hours off** no longer delays the one repeat of a waiting reward that was `too_soon`.
- **The mock hub** has ghosts of best runs, and asks a page that arrives with a party for the versions that the server asks for, in every game that has a room. It refuses a `courseId` for a trip to Sproto Racer, as the server does.

Version 0.17.0 adds accounts, items and touch, and the client for friends and parties, which are still switched off on the hub. Everything new is optional, and a game's code compiles and runs as on 0.16.1. Against an older hub every new feature is off. What each game does to upgrade: `docs/sdk-0.17.0-upgrade.md` in the hub's repository.

What changes without a change in the game:
- **After the session has ended.** A session can end during a visit: after 6 hours, when the player opens another game, signs out or resets the password. In 0.16.1 each call then rejected, until the login was refused too (a password reset, 7 days without a visit). From then on every reward, exchange and purchase was answered as if there were no hub, and the reward was lost. Now `reportEvent` and `earnTickets` keep the reward on this device for the player's next session and reject with `session_closed` and `details.queued: true`. `exchange`, `spendTickets` and `sellItem` reject with `session_closed`; with `details.queued: false` nothing was taken, and nothing will be. `queued: true` means that an earlier try with the same key got no answer and may have worked.
- **Waiting rewards.** A waiting earn that finds the session's Ticket cap full goes on waiting, for the player's next session. 0.16.1 deleted it. `init` sends a reward that was `too_soon` once more in the same visit. A waiting reward that finds its session closed no longer ends the cloud saves, on a hub with `identity.v1`.
- **Tickets from another site.** `init` and `redeemTicket` remove a portal ticket and do not redeem it when the browser says that another site sent the player. When it says nothing, the ticket is used as before. A game that passes an absolute `hubUrl` must name the host the plaza really runs on; the hub itself opens games from there.
- **Two tickets on one page.** When a ticket gets no answer, only the newest one goes back into the address, for the next load. An older ticket that is answered late never replaces the session of a newer one.
- **The rest of the address** stays as it was written when the ticket is taken out: `#t=…&level-3` leaves `#level-3`, not `#level-3=`.
- **`getTicketBalance`** rejects with `session_closed` after a sign-out. 0.16.1 answered 0 Tickets once the login was refused. While saves go on, it gives the real balance.
- **Two sessions in one tab.** When the browser's Back shows a page again and a game has been opened in that tab since, the older page no longer replaces or removes the newer session, so a reload of the newer page still finds it. When the older page calls `init` and gets another player's session, what it earns until `init` has answered waits for the player from before. `refreshSession()` no longer answers with another player's session.
- **A full `sessionStorage`** no longer makes `init` reject. The visit goes on in memory, and a reload does not find the session. So a game asks `sdk.getSession()` whether it has one, and does not look into `sessionStorage` itself.
- **Friends on the realtime client** call the hub. On a hub without `friends.v1` they reject with `unsupported`, not `not_implemented`.
- **The built-in mock** (`createHubSdk()` with no server) refuses Tickets, events and the shop for the one game whose own server grants them, as the hub does.

What a game can use:
- **`supports(feature)`** says whether the hub has a feature. Ask it before you show a menu, never the version.
- **Sign-in:** `signIn(gameId)`, `beginHubVisit(gameId)`, `init().account`, `sessionState()`, `onSessionState(listener)`, `SESSION_ENDED_TEXT`, `setMatureOk(ok)`.
- **Progress made before sign-in:** the option `import` of `createProgressStore`, and `store.importOffer()`. `IMPORT_TEXT` has the question, its three buttons and the line for each result.
- **Items:** `getInventory()`, `equipItem(input)`, `init().worn`, `usableHere`, `reportGoal`, `announceEarned`, `readLook`, and the words `equipText(result)` and `ITEM_TEXT` (also in `/inventory`). See [Items](#items).
- **A reward that was refused:** `rewardWaits(error)` says whether the SDK keeps it and sends it later, and `waitingText(name, error)` has the words for the player. For an exchange or a purchase, false on the first try means that nothing was taken and nothing will be; true means that it is not decided, so try again only with the same key and amount.
- **Event data that is not JSON** (a loop, a `BigInt`) is refused with `bad_event`. It was a plain `TypeError`.
- **Friends, parties and travel,** once the hub has `friends.v1` and `party.v1`: `socialFromSdk(sdk)`, `createSocial`, `runPartyArrival` (also in `/social`).
- **`rpc(id, body)`** calls the hub on this session. Never use it for rewards: it does not queue.
- **`init().waiting`:** how many rewards of this player and game wait on this device.
- **`init().newItems`:** the items that a waiting reward has just brought. Show them with `announceEarned(sdk, init, show, init.newItems ?? [])`. After a lost answer the line can come a second time on the next visit, unless the game has called `reportGoal` again. A Relic is in `relics` only.
- **Touch helpers** in `/touch`, and as the classic script `dist/hub-touch.iife.js`. See [Touch](#touch-optional).
- **A whole hub for tests:** `createMockHub()` in `/mock`. A game's copy has it only when the vendor command was run with `--with-mock` or `--with-mock-module`. See [Testing with a mock hub](#testing-with-a-mock-hub).

Version 0.16.1 closes three gaps in 0.16.0 and corrects the feedback window. It is backward compatible and needs no server change and no game code change. No game vendored 0.16.0, so every game goes straight to 0.16.1; read both lists.
- **A silent IndexedDB.** Some browsers neither open nor refuse the database when site data is blocked. `init` and every reward then waited forever. After 2 s without an answer the SDK keeps the rows in memory, as it does for a refusal, and goes back to IndexedDB when the late answer arrives.
- **An empty 200.** An earn, event, exchange, spend or sell answered with an empty body no longer counts as delivered. It rejects as `rpc_failed` (status 502, `retryable`), stays queued, and is sent again under the same key.
- **Progress store.** With storage full or absent, the unsynced mark is kept in memory, so the last save on exit is still sent.
- **Feedback window.** The reason Send is off stays when an option is picked, and sits above the options, in view in a small window. While typing a note the hint names the keys that send it (Ctrl+Enter, or ⌘ Enter on a Mac); plain Enter starts a new line.

Version 0.16.0 stops lost rewards, saves and visits. It is backward compatible and needs no server change and no game code change; game tests that use the mock may need edits (last item). Re-vendor every game.
- **Rewards without IndexedDB.** When IndexedDB cannot open or refuses a write (blocked site data, a full disk), an earn, event, exchange, spend or sell used to reject without being sent. It is now kept in memory and sent, under the same idempotency key. A row held only in memory is retried by a later `init` in the same page and is lost when the page closes. A storage failure after the server answered no longer rejects the call.
- **Tickets.** When the answer to a redeem never arrives or is temporary (network, timeout, 5xx, 408, 429), `init` and `redeemTicket` still reject, and put `#t=` back in the address, so a retry or a reload can redeem it. A page closed while the request is in flight still loses its ticket. A used ticket no longer ends a visit that is still open: `init` resumes the session this tab holds, on `ticket_used`, or when the refused ticket is the one that opened that session (Nakama answers every refused ticket with the same 401).
- **`exit()`** also goes back to the hub when the session ended mid-visit. The new optional `onBeforeExit(callback)` runs callbacks while the session is still open; a progress store attached to the SDK itself uses it to send its last save, so a game no longer has to call `flushKeepalive()` before `exit()`. Calling both sends one save.
- **Progress store.** After a `flushKeepalive()` on a page that lives on (back/forward cache) the next save is based on the new version, so it is not refused as a conflict with this page's own save. A refused or failed keepalive save makes `sync()` `'offline'` (or `'error'`) and is merged and sent again.
- **Realtime heartbeat.** A connection that died without closing is now noticed. After 10 s without a message the client sends Nakama's `ping`; with nothing back it drops the socket and reconnects as after any other loss. `createRealtime({ heartbeat: { intervalMs } })` changes the interval and `heartbeat: false` turns it off.
- **Relics.** `otherRelics` is filled on a ticket launch too, not only after a reload. An event another player left queued in this browser, delivered on their own token, no longer shows its Relic in this player's profile.
- **Feedback.** An unsent note is kept with its author and goes out only while that player is signed in. Unsent notes of 0.15.0 and older name nobody and are left in place: not sent, not deleted. A custom `FeedbackTransport` can add `author()`; without it the `username` from `access` is used.
- **The mock refuses what the hub refuses.** Earns need a reason the hub knows (`unknown_reason`), fit its maximum (`amount_over_rule`) and are paid whole or not at all (`session_ticket_cap`, `daily_ticket_cap`); `srv_` reasons answer `server_reason`. Saves carry a `version`, and `ifVersion` is checked (`save_conflict`). A refused ticket leaves the address. A game test that earned with an invented reason or a large amount on the mock must use a real one.

Version 0.15.0 reads the hub's new answer for an unexpected server failure. The hub no longer answers it with an HTTP 500, which carried the stack trace of the server code to the client (SRV-017). It answers 2xx `{ "error": "rpc_failed", "message": "internal", "status": 500 }` instead. 0.15.0 turns that body into the same `HubSdkError` an HTTP 500 gave: code `rpc_failed`, `status` 500, `retryable`. Older SDKs read it as code `rpc_failed` with no `status`; their outbox still keeps the write queued, and the feedback window still retries, but `retryable` is false there. Re-vendoring is optional, and a game needs no code change.

Version 0.14.0 drops the `sproto-shooter` game id and `HubEvent.ShooterWaveClear` (`shooter.wave_clear`). Sproto Shooter has left the hub: the server no longer opens a session for it, so no game can grant the Dragon Scale. `dragon_scale` stays in `RELIC_IDS`, so accounts that own it still read it in `relics`. A game that names neither the id nor the event re-vendors with no code change.

Version 0.13.0 stops silent save and award loss. It is backward compatible: new fields and options are optional, and a game that re-vendors without changing code keeps working. It needs this hub release's server for compare-and-set; against an older server every save behaves as in 0.12.0. Re-vendor every game.
- **Session refresh for game RPCs.** Every game RPC (`writeSave`, `loadSave`, `submitScore`, `getLeaderboard`, `earnTickets`, `reportEvent`, `exchange`, `spendTickets`, `sellItem`, `getTicketBalance`, `feedbackAccess`, `submitFeedback`, and the outbox drain) refreshes the access token first when it expires within 5 minutes, and on a 401 refreshes once and retries once. A timer also refreshes it 10 minutes before expiry, so a page-exit keepalive save never carries a dead token. All paths share the one in-flight refresh. When the refresh is refused after the token has expired, the session has ended: the call rejects with `session_closed`, `getSession()` turns null, and later `loadSave` / `writeSave` reject with `session_closed` instead of resolving as a standalone no-op. Games show "This visit ended; re-enter from the hub to keep saving". Before, a session silently stopped saving and paying after its 2 h token.
- **Save compare-and-set.** `loadSave()` and `writeSave()` answers carry `version` (the stored save's version; absent when there is no save or on an older server). `writeSave(data, { ifVersion })` asks the server to refuse the write with `save_conflict` when the save changed since that version was read (`''`: when there was no save). The error's `details` hold the server's current `data`, `updatedAt` and `version`; `conflictSave(error)` reads them as a `SaveResult`. Without `ifVersion` the body and behaviour are as in 0.12.0.
- **Progress store.** `createProgressStore` uses it: each push sends the version it merged with, and on `save_conflict` merges the copy that won and writes again (up to 3 times, then the usual backoff). A new `onRemote(value)` option fires after a sync took progress from the cloud that this copy did not have; a game that keeps progress in memory (a running sim) should reload from `get()` there. `flushKeepalive()` sends the version this copy last synced with, so a stale tab or device on page exit is refused instead of overwriting newer progress (reported to `onError` as `save_conflict`; the unsynced mark stays, so the next visit merges). An update made while a push is in flight is no longer marked synced by that push. A second `attach` while the first one's sync is in flight now still reads the cloud save. `session_closed` is a final error: `sync()` turns `'error'`.
- **Outbox.** Queued earns, events, exchanges, spends and sells are kept per player and game (IndexedDB `hub-outbox-scoped`, `HUB_OUTBOX_DB_SCOPED`), so two players or two games on one origin that use the same idempotency key no longer share a row or get each other's answer. `init` moves rows a 0.12.0 game left in `hub-outbox` into it, keeping their key; games still on 0.12.0 keep using `hub-outbox`. A `maintenance` refusal (and anything `HubSdkError.retryable`) now stays queued instead of being dropped.
- **Realtime.** `listMatches` and chat `history` call `getToken()` for each request instead of reusing the connect-time token, which lapsed after 2 h on a socket that never reconnected.

Version 0.12.0 is backward compatible: every new field and option is optional, and a game that re-vendors without changing code keeps working (two answers change shape, noted below). Re-vendor every game.
- **Request timeouts.** Every Nakama HTTP call the SDK makes (`init`, `redeemTicket`, `rpc`, session refresh, realtime `listMatches` and chat `history`) now gives up after `requestTimeoutMs` (default 15000 ms; realtime REST uses the realtime `requestTimeoutMs`, default 10000). Set it on `createHubSdk({ requestTimeoutMs })` or `createNakamaClient({ requestTimeoutMs })`, per call with `rpc(id, body, { timeoutMs })`; 0 turns it off. A timed-out request is aborted and rejects with `HubSdkError` code `timeout`, no `status`, `retryable === true` and `details.timeoutMs`. `feedback.submit` uploads never time out. A queued write that times out stays queued (the same key replays the stored answer), and `init`'s drain stops at the first timeout so a hung server holds `init` for one timeout, not one per queued row. `init` on a hung server now rejects with `timeout` (with a ticket) or resolves on the cached session after one timeout (without one), so a game can release its progress hold.
- **Realtime connect timeout.** `createRealtime({ openTimeoutMs })` (default 15000; 0 = none) bounds `getToken()` plus the socket open. A first `connect()` that runs out rejects with `timeout`; a reconnect attempt that runs out counts as a failed attempt.
- **`MatchHandle.send` returns a boolean** (it returned nothing): true when the message went out, false when it was dropped (the match is closed, or the socket is down and reconnecting). Pass `{ queue: true }` to keep a send made while reconnecting (up to 256 per match, oldest dropped first); it then returns true and goes out in order right after the re-join, before `onRejoin`. Callers that ignore the result keep working. `MatchHandle.state` (optional on the type) reads `'open'`, `'reconnecting'` or `'closed'`.
- **`'open'` comes after the re-join.** After a reconnect the realtime state stays `'reconnecting'` until every match, channel and matchmaker ticket has been re-joined, then turns `'open'` (after each match's `onRejoin`). The re-join requests still go out meanwhile.
- **Capping reconnects.** `reconnect.maxAttempts` was already there (default unlimited); `reconnect.giveUpAfterMs` (0.12.0) ends an outage after that much time. Either way the state goes `'closed'` and every match closes with `'rejoin_failed'`. With the default (no cap) a game never sees a close, so a game that shows a reconnect countdown should set one.
- **No-session earn.** `earnTickets` with no live session resolves `{ balance: 0, capped: false, ok: false, reason: 'no_session' }` and sends nothing (it answered `{ balance: 0, capped: false }`). A server answer has no `ok` field. `deepEqual` checks on the old shape need the two new fields.
- **God Mode.** `earnTickets(amount, reason, key, { godMode: true })` and `reportEvent(eventId, data, key, { godMode: true })` send `godMode: true` in the body. With the server flag `trust_godmode_tickets` on, `tickets.earn` refuses it with `god_mode` and `session.event` (also when `data.godMode === true`) still grants Relics but pays `tickets: 0`. Without the option the body is the same as before.
- **`HubSdkError.details`.** Every field of a server error body other than `error` and `message` is kept on `details`, for example `verseCapLeft`, `relic_granted`, `tickets`, `retryAt`, and the cap fields (which also stay on `capLeft`, `sessionCapLeft`, `dailyCapLeft`). Realtime `rpc` errors carry `details` too. `error.retryable` says whether the same request may pass later (`timeout`, `rate_limited`, `too_soon`, `maintenance`, HTTP 408, 429 or 5xx), and `error.retryAt` reads `details.retryAt` as epoch ms (a value in seconds is converted).
- **`too_soon` stays queued.** The outbox used to drop a `too_soon` refusal (the session is younger than the server minimum, flag `trust_min_session`) as final. It now keeps the row: the call still rejects with `too_soon` (`retryable`, `retryAt` when the server sends it); call again with the same key after `retryAt`, or the next `init` sends it.
- `getOrCreateDeviceId()` returns the same id for the whole page when storage is blocked or full (it minted a new id per call).
- `tickets` on a `reportEvent` answer: from this hub release the server also sends `tickets: 0` when the event has a Ticket rule that paid nothing this time.

Version 0.11.0 adds one game id, `sproto-racer` (Sproto Racer, the plaza ring beside Sproto Open World's). It has no Relic and reports no earn event. A session still reads the Relics the account already owns: `init` puts ids this SDK knows in `relics` and newer ids in `otherRelics`, from `profile.get`. It also uses the cloud save (`save.get` / `save.put`, through `createProgressStore`; time-trial records stay under `SAVE_MAX_BYTES`) and feedback. Nothing else changes. Sproto Racer, which vendors 0.10.0, re-vendors to 0.11.0 so its own id is known.

Version 0.10.0 adds one game id, `sproto-open-world` (Sproto Open World, the plaza ring beside Sproto Shooter's). It has no Relic and reports no events: it uses the session, the cloud save (`save.get` / `save.put`, through `createProgressStore`) and feedback. Nothing else changes; games that do not list the new id need only a re-vendor if they want the SDK in step.

Version 0.9.0 fixes and adds, all backward compatible: the live `reportEvent` now returns `granted_items` (pets and other items `game.item_rule` granted; it used to drop them). A Relic id the server sends that this SDK does not know is no longer dropped silently: `init` lists it in `otherRelics`, `reportEvent` in `grantedOther`, and the SDK logs one warning, while `relics` and `granted` stay the typed canonical list. `writeSave(data, { keepalive: true })` and the new `ProgressStore.flushKeepalive()` let a save outlive the page, so call `store.flushKeepalive()` right before `exitToHub()` or on `pagehide`. The `hub-outbox` IndexedDB is opened once per page instead of on every read and write. Lean sub-paths sit beside the root entry, which is unchanged: `@metaverse/hub-sdk/core` (session, events, saves, Tickets, boards; about 45 KB minified against 127 KB for the root), `/realtime` (sockets and chat, without the mock server), `/mock` (the mock realtime server for tests), `/feedback` (the feedback window; modern-screenshot still loads on the first capture), `/progress` (`createProgressStore`) and `/pb-shop`. The classic-script build is unchanged and still defines the global `HubSDK`.

Version 0.8.0 adds `createProgressStore`, which keeps each hub account's progress apart and syncs it through the cloud save, and raises the cloud save limit (`SAVE_MAX_BYTES`, `save.put`) from 4096 to 16384 bytes. Every game should keep its progress in one store. See "Progress per account" below. Nothing else changes.

Version 0.7.2 makes the feedback screenshot show the whole page. It used to copy only canvases, so a menu or HUD built in HTML was missing and only the game behind it showed. The SDK now draws the page's HTML over the canvases itself, with modern-screenshot (MIT) vendored in `src/third_party` and loaded on demand. Games need no code change, only a re-vendor. A new optional `installFeedback` option, `overlay`, turns this off (`false`) or replaces the drawing with the game's own. A Google Fonts `<link>` needs `crossorigin="anonymous"` for its fonts to appear in the screenshot.

Version 0.7.1 adds one optional field: the live `reportEvent` now returns `tickets`, the Tickets the server credited for that event (20 for a story boss reported with `sproto.boss_defeated` or `fighter.boss_defeated`), so a game can tell the player what a boss paid. It is absent when the event paid nothing, and existing callers that read only `granted` need no change. Sproto Duel and Sproto Fighter re-vendor to use it; the other games' events pay no Tickets.

Version 0.7.0 adds in-game feedback: `installFeedback` (the N-N feedback window), `feedbackTransportFromSdk`, and two optional `HubSdk` methods, `feedbackAccess` and `submitFeedback` (`feedback.can`, `feedback.submit`). See `docs/feedback.md` in metaverse-hub. Nothing else changes; games re-vendor and add a small adapter.

Version 0.6.4 adds two Relics: `marina_anchor` (Sproto Coop Battle) and `dragon_scale` (Sproto Shooter), with `RELIC_BY_GAME` entries for both games and two events, `HubEvent.CoopStageClear` (`coop.stage_clear`, grant with `{ stage: 1 }` when stage 1, Tidebreak Marina, is cleared) and `HubEvent.ShooterWaveClear` (`shooter.wave_clear`, grant with `{ wave: 1 }` when wave 1 of Wave Mode is cleared). God Mode counts: extra fields such as `godMode: true` do not block either grant. Neither pays Tickets or counts toward the Four Lights. The banked online Coop match also grants the Marina Anchor on the server. Games must re-vendor to see the new Relics, because the SDK drops relic ids it does not know. Nothing else changes.

Version 0.6.3 is a fix release. No method, type, or option changes.
- **Realtime.**
  - `disconnect()` while `connect()` (or a reconnect) is still waiting for `getToken()` or for the socket to open no longer leaves a zombie socket. The pending attempt closes whatever it made and never reports `'open'`.
  - The pending `connect()` rejects with `rt_closed` at once, even if `getToken()` never answers.
  - A `connect()` right after `disconnect()` starts a new attempt instead of returning the cancelled one.
  - A state listener that calls `connect()` on `'connecting'` joins the attempt already in flight.
- **Cached session.** When `init()` without a ticket finds the cached access token expired (HTTP 401; tokens last 2 h, refresh tokens 7 days), it refreshes the token, caches the new one and retries `profile.get` once. It drops the cached session and runs standalone only when:
  - the refresh is refused (a 4xx other than 408 or 429) and no newer token for the game is already active or cached, or there is no refresh token;
  - or `profile.get` answers that the session is dead (`session_closed`, `not_game_session`, `unauthorized`, or 401).

  A network failure, a 5xx, a 408 or a 429 keeps the session. `init()`, `refreshSession()` and the realtime token path share one in-flight refresh, so a refresh token is never sent twice at once. Today's server `profile.get` checks only the user, so it does not report a closed game session; the outbox catches that case (next point).
- **Outbox.** Every game on the hub origin shares the `hub-outbox` IndexedDB.
  - `init()` may move only its own game's rows onto its session.
  - It sends other games' rows on their own stored token, so a game the player never relaunches still gets its writes delivered. Such a row is never re-pointed, is dropped only on its own final refusal, and its failure never affects this game. A row whose stored token has already expired is kept queued and not sent; only its own game can deliver it.
  - If a row sent on this session's own token comes back `session_closed` (or another dead-session answer), the session ends: standalone, cache cleared, items and gates no longer shown, and no more rows are sent on that token.
- **Outbox errors.**
  - A row that fails for a non-final reason (offline, HTTP error) stays queued for the next `init()`. It no longer makes `init()` reject or stops the rows after it.
  - An outbox that cannot be read no longer fails `init()`.
  - Errors that are not hub answers are logged with `console.warn`.
- `auth_failed` from the Nakama client now carries the HTTP status.

Version 0.6.2 adds `sproto-shooter` and `sproto-coop-battle` to `GAME_IDS`. Neither has a Relic, an earn event, or a leaderboard. `RELIC_BY_GAME` is partial: a game id with no entry cannot grant a Relic. Coop Battle is a Bar cabinet game (same kind as Sproto Fighter and Sproto Arcade) and has no plaza portal. Shooter is a ring id; this version does not place the ring. A classic-script build is `dist/hub-sdk.iife.js` (`global HubSDK`), produced by `node scripts/build-sdk-iife.mjs` and pinned in `SOURCE.pin.json`. Load that file from the game's own origin. Do not import the SDK from a CDN.

Version 0.6.1 fixes the outbox so one refused write cannot lock a game out of the hub. When the server answers a queued earn, event, exchange, spend, or sell with a final error in its reply body (for example `amount_over_rule`, `session_ticket_cap`, `daily_ticket_cap`, `idempotency_mismatch`, `unknown_reason`, or `bad_amount`), the SDK drops that row: the call that queued it still rejects with the error, and the next `init()` no longer rethrows it. Network failures and HTTP errors (5xx, or 401 for an expired token) stay queued and are retried, and a row on a closed session still waits for its own player's next session. `EventResult` gains an optional `granted_items` (pets the live server granted for that event). Nothing else changes.

Version 0.6.0 added the `sproto-arcade` game id, the `breakwater_coin` Relic and its `arcade.boss_defeated` event, and optional cloud saves: `loadSave()` / `writeSave(data)` (RPCs `save.get` / `save.put`, one JSON object of at most 4096 bytes per player per game, no-op standalone). Games must re-vendor to see the new Relic, because the SDK drops relic ids it does not know.

Version 0.5.0 added the realtime client (`createRealtime`, `realtimeFromSdk`), an in-memory realtime mock for game tests, `getSession` / `refreshSession` / `getLeaderboard`, and a `ScoreResult` answer from `submitScore`. Everything is additive: 0.4 callers and test doubles still typecheck. `redeemTicket` is the handoff. Shop calls (`spendTickets`, `sellItem`, and `getTicketBalance`) sit on the same surface. Method names, argument order, game ids, relic ids, and event ids stay stable.

## Progress per account

Progress belongs to the hub account that earned it, and follows that account to any device. Play outside a hub session keeps its own progress in the browser. Progress from one account never appears in another. Progress from play outside the hub moves into an account only when the game supplies `import` and the player says yes, once for each game and account (0.17.0, below).

```ts
import { beginHubVisit, createProgressStore, hubVisitStarting, type ProgressModel } from '@metaverse/hub-sdk';

const model: ProgressModel<Save> = {
  empty: () => ({ cleared: [] }),
  normalize: (raw) => /* any input to a valid Save, never throws */,
  merge: (a, b) => ({ cleared: [...new Set([...a.cleared, ...b.cleared])] }),
};
export const progress = createProgressStore({ key: 'my-game-progress-v1', model });

// At startup, before init resolves. `beginHubVisit` comes first: it removes a ticket that it refuses.
beginHubVisit('my-game', { hubUrl });
if (hubVisitStarting('my-game')) progress.hold();
// When init resolves with a live session (sdk.getSession() is not null):
await progress.attach(sdk, profile.playerId);
// When the visit turns out to be standalone or init fails. Not when `signed_out` comes while the page is open:
// then the progress stays with the account until the next sign-in. If a second `init` on an open page finds that
// sign-out (`ended` without `atLoad`), call `attach` again with the player before instead.
progress.release();

// Advance progress only through the store:
progress.update((save) => ({ ...save, cleared: [...save.cleared, 'level-2'] }));
// Another tab saved:
addEventListener('storage', (e) => { if (progress.watches(e.key)) progress.refresh(); });
```

- **Progress only advances.** `merge` keeps everything either copy earned: unions for unlocks and clears, the better value for records. It must give the same result in any order. Every copy (other tabs, other devices, the cloud) is combined with it, so nothing earned is overwritten. Settings, the current run and anything else that can go back do not belong in the store.
- **Owners.** `device` is play without a hub session, under `key`. An account's copy is `key@<playerId>` in the browser plus its cloud save. `pending` holds a visit's progress in memory until `attach` (it goes to the account) or `release` (it goes to the device).
- **Cloud sync.** `attach` reads the cloud save, merges and writes back when they differ. Each `update` pushes the same way after `pushDelayMs`. Every write names the cloud version it merged with (0.13.0), so when another device wrote in between the server refuses it and the store merges that copy and writes again; `onRemote` tells the game when progress came from the cloud. A failed push is retried with backoff and, after a reload, on the next `attach`. `toCloud`/`fromCloud` give a compact cloud form when the plain one is near `SAVE_MAX_BYTES`. A save that is too large stops syncing (`sync() === 'error'`); test the largest possible save in the game's own tests.
- **Progress made before sign-in (0.17.0).** Give the store `import: { from(device, account), summary? }`, and after `attach` ask `await progress.importOffer?.()`. It gives null when there is nothing to ask, else an offer: show `IMPORT_TEXT.question(offer)` as plain text with the buttons `IMPORT_TEXT.accept` and `IMPORT_TEXT.decline`, and call `offer.accept()` or `offer.decline()`. `accept` answers `imported`, `pending` (added, and the next visit finishes it) or `failed` (nothing was added; the player may try again). `from` must keep all of the account and leave out what is worth something to others, such as Tickets, items and board times; `merge` is not a safe replacement for it. Full rules: `docs/contracts/sign-in-import.md` §5.
- **Another player on the same page.** Call `hold()` before every `init` that may bring another player. If a game forgets it, a store that got the SDK itself notices (0.17.0): it saves nothing more, `sync()` is `error`, `onError` gets `session_closed`, and the progress waits on the device for its own player.
- **Old keys.** `readLegacy` merges progress from older keys into the device copy only. An account starts from its own cloud save. `importOffer` also offers what `readLegacy` finds.
- Saves never grant Relics, Tickets or items.

## Install

The hub's games keep a copy in `vendor/hub-sdk`. In a checkout of the hub at the commit of the release:

```bash
npm ci
npm run vendor:sdk -- /absolute/path/to/game-repo
```

Add `--with-mock` when the game's tests or local play use the mock hub (0.17.0), or `--with-mock-module` when the game imports the SDK and needs no classic script. Never publish those files with the game. The command stops, and copies nothing, when the hub or the game's copy has uncommitted changes, when the hub commit is not on `main`, or when the game is on its default branch.

For any other project, pack a tarball there and install it in the game:

```bash
npm run pack:sdk
npm install /absolute/path/to/metaverse-hub-sdk-<version>.tgz
```

Between releases the hub's `main` holds newer, unreleased source, and both commands refuse it. To try that source on your own machine only, use `npm run pack:sdk -- --unreleased`.

## Wire it into a Three.js + Vite game

Load the SDK from the game's own page. There is no iframe and no `postMessage`. Point Vite at Nakama so the page can call `/v2` on its own origin:

```ts
// vite.config.ts
export default defineConfig({
  base: './',
  server: {
    proxy: {
      '/v2': { target: 'http://127.0.0.1:7350', changeOrigin: true },
      '/ws': { target: 'http://127.0.0.1:7350', ws: true, changeOrigin: true },
    },
  },
});
```

A game on another port can instead set `serverUrl` to `http://127.0.0.1:8080`, where the hub's Caddy adds CORS. Same-origin proxy is the one this repo uses.

```ts
import { HubEvent, createHubSdk, installHubSdk } from '@metaverse/hub-sdk';

const hub = installHubSdk(createHubSdk({
  serverUrl: '', // same origin; the Vite proxy forwards /v2
  serverKey: import.meta.env.VITE_NAKAMA_SERVER_KEY, // server key only; never the HTTP key
  hubUrl: 'http://127.0.0.1:5173/hub/',
}));

const profile = await hub.init('sproto');
// profile.playerId, profile.ranked, profile.relics, profile.effects, profile.ticketsCapLeft, profile.serverTime
```

`init` redeems `#t=` when it is still there. To take the session and refresh token yourself, call `redeemTicket` instead of that first `init` (it removes the fragment, so do not call both on the same load):

```ts
const session = await hub.redeemTicket({ game: 'sproto' });
// session.token, session.refreshToken
```

`redeemTicket({ game })` is the handoff Sproto Duel and HPOS10I should call when they want the Nakama session and refresh token. It reads `#t=` from `location.hash`, removes it with `history.replaceState` before any network call, then:

```ts
client.authenticateCustom('t:' + ticket, false, { game: 'sproto' })
```

That request uses the Nakama server key (`Authorization: Basic`). It does not send the HTTP key. The server burns the ticket and signs in the hub account. The function returns:

```ts
redeemTicket({ game }: { game: GameId }): Promise<{ token: string; refreshToken: string }>
```

`init(gameId)` still performs that exchange when `#t=` is present and `authenticateCustom` is available, then loads the profile. Call either `redeemTicket` or `init`, not both on the same fragment: the first call removes `#t=`. A reload keeps the session in `sessionStorage` under `hub:<game>:session`, so a ticket is not required twice.

`installHubSdk` also sets `window.hubSdk` for HPOS10I's JavaScriptBridge. Call `redeemTicket` or `init` once at boot, before play starts. Pass `serverKey` from the game's build (`VITE_NAKAMA_SERVER_KEY` in production). Do not ship Nakama's HTTP key.

When Tinubu falls, including a god-mode win, report it and do not send a score in god mode:

```ts
const outcome = await hub.reportEvent(
  HubEvent.SprotoBossDefeated,
  { boss: 'tinubu', elapsed, godMode },
  `sproto:tinubu:${profile.playerId}`,
);
// outcome.granted === 'tinubu_crown' the first time only
// outcome.tickets === 20 when the boss paid (once per boss per UTC day); absent when it paid nothing

// sproto_wins is written by the server (the Sproto Duel match), never by the client.

hub.exit('match_end'); // releases pointer lock and goes to /hub/#from=sproto
```

Against Nakama, earn, relic events, exchange, shop purchases, and shop sales are written to IndexedDB (`hub-outbox-scoped`, store `writes`) before they are sent, or kept in memory when IndexedDB cannot be used (0.16.0). The record keeps the `key` you passed, plus the body, RPC name, session token, and game id. That key is not replaced on a retry. The call rejects if the response is lost, and the record stays queued. It is deleted only after the RPC resolves. `init` drains every queued record, including in a tab with no saved session, using the stored token and key. Nakama returns the stored result when that same key and body are repeated. `getTicketBalance` is a read and is not queued.

A different operation id is a new request. The relic itself is still earn-once: the server's primary key is `(player, relic)`, so a second boss event cannot grant Tinubu's Crown again.

`earnTickets` records Tickets on the server. `exchange` turns Tickets into Verse at 10 to 1, at most 50 Verse per game per day, and returns a `receiptId` plus the Ticket `balance`. The `receiptId` `noop` means that there is no hub session and nothing was exchanged. `spendTickets(shopId, itemId, packs, key)` buys `packs` at that shop's price per pack (`price * packs`). `sellItem(shopId, itemId, packs, key)` credits `sell_price * packs` through the same session cap (200) and daily earn window as `earnTickets`. A sale worth 0 Tickets returns `zero_value` and leaves the item, the wallet, and the cap untouched. A sale that does not fit the session cap is rejected entirely with `session_ticket_cap` and `sessionCapLeft`. A credit that does not fit today's earn window is rejected entirely with `daily_ticket_cap` and `dailyCapLeft`. The server does not partial-credit. A successful shop call returns `units` (`packs * pack_size`) and `balance`. An unknown shop item returns `unknown_item`. `getTicketBalance()` returns `{ balance, sessionCapLeft, dailyCapLeft, serverTime }` so the game can bank only what still fits. `serverTime` is epoch milliseconds from PostgreSQL `now()` on the Nakama server. `init` returns that clock after the portal ticket is swapped for a session, and again from `profile.get` when a saved session is reused. The in-memory mock fills it from `serverNow`, or from `now` when `serverNow` is omitted.

## API

```ts
redeemTicket({ game }: { game: GameId }): Promise<{ token: string; refreshToken: string }>

init(gameId): Promise<{
  playerId: string;
  ranked: boolean;
  relics: RelicId[];
  effects: Record<string, number | boolean | string>;
  ticketsCapLeft: number;
  serverTime: number;
  // 0.17.0: newItems?, features?, account?, worn?, waiting?
}>

reportEvent(eventId: string, data: object, key: string, opts?: { godMode?: boolean }): Promise<{ granted?: RelicId; tickets?: number }>
submitScore(boardId: string, value: number, meta?: object): Promise<ScoreResult | void>
getSession?(): { token; playerId; game; ranked; expiresAt } | null
refreshSession?(): Promise<HubSessionInfo | null>
getLeaderboard?(boardId, { variant?, limit? }): Promise<{ boardId; variant; order; rows: { userId; name; value; rank }[]; me }>
loadSave?(): Promise<{ data: object | null; updatedAt: number; version?: string }>
writeSave?(data: object, opts?: { keepalive?: boolean; ifVersion?: string }): Promise<{ data: object | null; updatedAt: number; version?: string }>
earnTickets(amount: number, reason: string, key: string, opts?: { godMode?: boolean }): Promise<{ balance: number; capped: boolean; ok?: false; reason?: 'no_session' }>
exchange(tickets: number, key: string): Promise<{ verse: number; ticketsLeft: number; balance: number; receiptId: string; verseCapLeft?: number }>
spendTickets(shopId: string, itemId: string, packs: number, key: string): Promise<{ shop_id: string; item_id: string; packs: number; units: number; spent: number; balance: number }>
sellItem(shopId: string, itemId: string, packs: number, key: string): Promise<{ shop_id: string; item_id: string; packs: number; units: number; credited: number; balance: number }>
getTicketBalance(): Promise<{ balance: number; sessionCapLeft: number; dailyCapLeft: number; serverTime: number }>
exit(reason?: string): void
onBeforeExit?(callback: () => void): () => void

// 0.17.0, all optional
supports?(feature: HubFeature): boolean
rpc?<T>(id: string, body?: object): Promise<T>
signIn?(gameId: GameId, opts?: { search?: string; hash?: string }): void
sessionState?(): { status: 'none' } | { status: 'live'; leaseUntil? } | { status: 'ended'; reason; savesContinue; atLoad? }
onSessionState?(listener): () => void
setMatureOk?(ok: boolean): Promise<{ matureOk: boolean }>
importStatus?(): Promise<{ decision; accountName } | null>
recordImport?(decision: 'imported'): Promise<void>
getInventory?(): Promise<Inventory>
equipItem?(input: EquipInput): Promise<EquipResponse>
```

Game ids: `hpos10i`, `nobu`, `peoples-bitcoin`, `sproto`, `sproto-fighter`, `sproto-arcade`, `sproto-coop-battle`, `sproto-open-world`, `sproto-racer`.

`sproto-coop-battle` grants only the Marina Anchor from `reportEvent` (table below). `coop.boss_clear` is server-only: the server refuses it from a client with `server_reason`. Coop Battle's id has no trailing dot; that dot belongs only to the GitHub repo name. Vendoring copies `dist/hub-sdk.iife.js` and writes each source sha256 into `VENDOR.md`. The pin file `SOURCE.pin.json` is the checksum to compare after a re-sync. Games that already vendor an older SDK keep working until they re-sync; they do not have to change to accept this version.

| Event | Grants |
| --- | --- |
| `ready` | nothing |
| `game_beaten` | nothing. A client cannot claim a Relic by saying it won |
| `hpos10i.level_complete` with zone `z1_retro_rush_hills` and act `1` | `hpos10i_core` |
| `pb.quest_complete` with quest `quest_tutorial` | `genesis_shard` |
| `nobu.boss_defeated` with boss `cone` | `cones_tip` |
| `sproto.boss_defeated` with boss `tinubu` | `tinubu_crown` |
| `fighter.story_level_complete` with world `1` (first story fight, Yannix) | `tidebreaker_belt` |
| `arcade.boss_defeated` with boss `bront` | `breakwater_coin` |
| `coop.stage_clear` with stage `1` (Sproto Coop Battle) | `marina_anchor` |

God-mode flags inside `data` do not block a grant. The hub lights Tinubu's Crown from the server profile when the player returns.

Guest accounts and recovery codes live in the hub, not in the game. The device id is `localStorage['hub:deviceId']`.

## Scores

`submitScore(boardId, value, meta)` always reaches the server when there is a game session; the server decides. It answers `{ accepted, posted?, value?, order?, reason? }`, where `reason` is `god_mode`, `server_board`, `unranked` or `guest` (0.17.0: HPOS10I's open board needs an account). Errors throw `HubSdkError` with `session_closed`, `not_game_session`, `bad_board`, `bad_score`, `bad_variant`, `implausible_score` or `rate_limited`.

- `nobu_trial_time` is per layout: pass `meta.level` (`'1'`..`'3'` for Classic, `'1v2'`..`'3v2'` for the extended levels, `'4'`/`'6'`/`'5'` for Chapter 2) and an **integer number of milliseconds**. Floors are `NOBU_TRIAL_FLOOR_MS`: Classic 15000/15000/12000; layout 2 25700/26000/20600; Chapter 2 levels 4/6/5 24000/30000/21000. The ceiling is `NOBU_TRIAL_CEIL_MS` (30 min). NOBU trials count from unranked sessions. One submit per variant per 5 s. Existing numeric Classic levels remain valid.
- `sproto_wins` and `meta` are server boards (`reason: 'server_board'`).
- `meta.godMode === true` posts nothing (`reason: 'god_mode'`).

`getLeaderboard(boardId, { variant, limit })` reads `leaderboard.top`: `{ boardId, variant, order, rows: [{ userId, name, value, rank }], me }`. Values come back in the unit they were posted (ms for NOBU).

## Realtime

Dependency-free WebSocket client for Nakama's realtime API (matches, matchmaker, chat channels, socket RPCs). It uses the global `WebSocket` and `fetch`, so it also runs in Node 22 bots.

```ts
import { realtimeFromSdk } from '@metaverse/hub-sdk';

await hub.init('sproto');
const rt = realtimeFromSdk(hub); // null standalone: keep the game offline
if (rt) {
  await rt.connect();
  rt.onMatchmakerMatched(async (m) => {
    const match = await rt.joinMatch(m.matchId ? { matchId: m.matchId } : { token: m.token! });
    match.onMessage((msg) => handle(msg.opCode, msg.json()));
    match.onRejoin(() => match.send(OP_RESYNC));       // after a reconnect
    match.onClose((reason) => backToMenu(reason));      // 'left' | 'kicked' | 'ended' | 'rejoin_failed'
    match.send(OP_HELLO, { v: NET_VERSION });           // synchronous, returns false if dropped; object → JSON, string → UTF-8, Uint8Array as is
  });
  await rt.addMatchmaker({ query: '+properties.game:sproto +properties.v:3', minCount: 2, maxCount: 2, stringProperties: { game: 'sproto', v: '3' } });
}
```

- `createRealtime({ serverUrl, getToken })` is the low-level constructor; `realtimeFromSdk(sdk)` wires `getToken` to the SDK's game session and refreshes it within 5 minutes of expiry.
- Sharded worlds place players on the server: `rt.joinViaRpc('hub.join', {})` calls the RPC, reads `{ matchId }` and joins it. `rt.listMatches({ query: '+label.kind:pb_world +label.open:T' })` and `joinMatchByQuery` are there for listings.
- Chat: `const ch = await rt.joinChat({ room: 'hub.1' })`, `ch.send({ text, color, effect })`, `ch.history({ limit: 30 })` (newest first), `ch.onMessage`. Rooms a session may join are decided by the server.
- Reconnect: an unexpected close goes `reconnecting` with jittered exponential backoff (cap it with `reconnect.maxAttempts` or `reconnect.giveUpAfterMs`; then `closed`), calls `getToken()` again, re-joins every open match (success fires `onRejoin`, failure closes it with `rejoin_failed`), re-joins chat channels and re-adds matchmaker tickets (the original ticket string keeps working for `removeMatchmaker`). Pending requests reject with `rt_disconnected`. The state turns `open` again only after the re-joins (0.12.0). While reconnecting `match.send` returns false unless sent with `{ queue: true }`.
- With `giveUpAfterMs`, a pause between two tries takes at most half of the time that is left (0.17.2), so a network that comes back in time is tried in time. The state never goes `closed` before `giveUpAfterMs` is over, unless `maxAttempts` ends it. The pauses stay random, because a restart of the server cuts all players at once. `maxDelayMs` shortens them further. When the browser reports that it is online again, the client tries at once, with or without `giveUpAfterMs` (0.17.2).
- Heartbeat (0.16.0): after `heartbeat.intervalMs` (default 10000) without a message the client sends `ping`. No answer within `requestTimeoutMs` counts as a lost connection (close code 4000) and reconnects. A socket that receives messages sends no pings.
- Errors are `HubSdkError` with codes such as `timeout` (connect or REST read, 0.12.0), `rt_closed`, `rt_timeout`, `rt_disconnected`, `no_session`, `match_not_found`, `match_rejected:<reason>`, `room_not_allowed`, `wrong_scope`, `chat_rate_limited`, `chat_muted`, `chat_duplicate`, `chat_rejected`. A server hook's `Error: <code> at …` message becomes `<code>`.
- `friends` calls the hub's friends list (0.17.0) and rejects with `unsupported` on a hub that has none. For presence, parties and travel use `socialFromSdk(sdk)`.

The Vite dev server must proxy `/ws` with `ws: true` (see the config above). Production Caddy already does.

### Testing with the mock

```ts
import { createMockRealtimeServer } from '@metaverse/hub-sdk';

const server = createMockRealtimeServer();
server.registerMatch('arena', { init: () => ({ state: {} }), loop: (state, msgs, d) => { for (const m of msgs) d.broadcast(2, m.data); } });
server.onMatchmakerMatched(() => server.createMatch('arena'));
const a = server.connect({ userId: 'a' });
await a.connect();
// …drive the game's net layer with `a`, then:
server.tick();          // run authoritative loops
await server.flush();   // deliver queued messages
server.drop('a');       // simulate a dropped socket; the client reconnects and re-joins
```

The mock speaks the same envelopes as Nakama through the real client, applies the server's chat rules (`validateChatContent`, burst 5, 1 per 1.5 s, 30 s duplicate window) and accepts every room unless `allowRooms(pattern)` is called.

### Testing with a mock hub

`createMockHub()` (0.17.0) is a hub without a server: portal tickets, sessions, Tickets, Relics, Verse, saves, scores, items, friends, parties and ghosts of best runs, with the hub's own refusals. The game uses the real SDK on it.

```ts
import { createHubSdk } from '@metaverse/hub-sdk/core';
import { createMockHub } from '@metaverse/hub-sdk/mock';

const hub = createMockHub();
const page = hub.page('nobu', { hash: await hub.enter('nobu') }); // the plaza opens the game
const sdk = createHubSdk(page.env);
await sdk.init('nobu');
```

- `createMockHub({ features: [] })` is an older hub. `hub.fail(rpc, …)` makes the next call fail, also with a lost answer.
- `hub.enter(game, { graphics: 'low' })` and `hub.signIn(url, { graphics: 'low' })` are a plaza in Low graphics: `g=low` comes along, for `graphicsHint`.
- `hub.fail(rpc, how, 0)` cancels what was planned for that call. A name the hub does not have throws.
- `hub.network('offline')` cuts the connection of every game page, `'lost_answer'` loses every answer, `'up'` brings it back.
- `createMockHub({ items: [{ id, uses }] })` adds catalog rows for a test, such as an 18+ item or a perk.
- The mock does not know one story boss of Sproto Duel. `createMockHub({ storyBosses })` adds it.
- With classic scripts, load `dist/hub-mock.iife.js` after `dist/hub-sdk.iife.js`; the global is `HubSDKMock`.
- It is for tests and local play. In the hub's repository, `node scripts/check-prod-bundle.mjs <folder>` finds it in a built game.

## Items

An account's items work in several games (0.17.0). The hub knows which item can be used where; a game draws them. One whole example, for Sproto Open World:

```ts
import { HubSdkError, ITEM_TEXT, announceEarned, createHubSdk, equipText, reportGoal, usableHere, type Inventory } from '@metaverse/hub-sdk';

const GAME = 'sproto-open-world';
const sdk = createHubSdk({ hubUrl, serverUrl: '', serverKey });
const init = await sdk.init(GAME);
let inventory: Inventory | null = null;

// What is worn here, slot to item id. It comes with `init`, so the first frame can have it.
for (const [slot, itemId] of Object.entries(init.worn ?? {})) draw(slot, itemId);

// A look always counts. A perk does not in competitive play: ranked, PvP, a time trial, any run that posts a score.
function perkIn(slot: string, competitive: boolean): string | null {
  const itemId = inventory?.shown[slot];
  const use = itemId ? usableHere(inventory?.defs.get(itemId), GAME, competitive) : null;
  return itemId && use?.kind === 'perk' ? itemId : null;
}

// A goal gives an item once. `reportGoal` never throws, and says what it gave.
async function bossDefeated(godMode: boolean): Promise<void> {
  const granted = await reportGoal(sdk, init, 'openworld.boss_defeated', { godMode });
  await announceEarned(sdk, init, ({ text }) => toast(text), granted);
}
// The answer to a goal can get lost. `init` sends it again, and this says what it gave.
void announceEarned(sdk, init, ({ text }) => toast(text), init.newItems ?? []);

// The panel keeps its last good copy when a read fails. An empty catalog is a failed read too.
async function refreshPanel(): Promise<void> {
  if (!sdk.supports?.('items.v1')) return hidePanel();
  const read = await sdk.getInventory!().catch(() => null);
  if (read?.defs.size) inventory = read;
  if (inventory) drawPanel(inventory);
  else showRetry(ITEM_TEXT.failed);
}
// Once at the start: `perkIn` needs it too.
void refreshPanel();

async function wear(slot: string, itemId: string | null): Promise<void> {
  try {
    const answer = await sdk.equipItem!({ target: GAME, slot, itemId });
    if (!answer.ok) toast(equipText(answer));
    await refreshPanel();
  } catch (error) {
    // The code can be there a moment before `onSessionState` says that the session is over.
    if (error instanceof HubSdkError && error.code === 'session_closed') showSignIn();
    else toast(equipText(error));
  }
}
```

- `inventory.defs` has the 18+ items too. Outside the 18+ game, draw those only when `inventory.matureOk` is true.
- After a match that the hub's server judges, call `announceEarned(sdk, init, show)` without the last argument: it asks the hub a little later what was won.
- For a reward sent with `reportEvent` or `earnTickets`, `rewardWaits(error)` says in the `catch` whether the SDK keeps it and sends it later, and `waitingText('Marina Anchor', error)` has the line for the player.
- All rules: `docs/contracts/items-rewards.md` in the hub's repository.

## Touch (optional)

`@metaverse/hub-sdk/touch` has helpers for playing with fingers. It has no joystick, layout or button art: each game draws and places its own. It is not in the root entry, imports nothing from the rest of the SDK and does nothing on import, so a game that skips it pays nothing. Every helper works alone. A feature the browser lacks gives `false`, zeros or `'unsupported'`, never an exception.

The page has two jobs of its own. Anything the player holds or drags needs this CSS, or the browser takes the finger to scroll, select or zoom: `touch-action: none; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none`. Safe-area values need `viewport-fit=cover` in the viewport meta tag.

**`trackPointers`** follows every finger that lands on an element until it ends, also off the element. Each accepted finger gets exactly one `end`. Only `'up'` is a deliberate lift; `'cancel'` (the browser took it, or the device was rotated), `'lost'`, `'blur'`, `'hidden'` and `'stopped'` are interruptions.

```ts
import { trackPointers, type Tracker } from '@metaverse/hub-sdk/touch';

const stick: Tracker = trackPointers(stickEl, {
  down: () => stick.fingers.size === 0,          // return false to ignore a finger
  move: (f) => steer(f.x - f.startX, f.y - f.startY),
  end: () => steer(0, 0),
});
stick.releaseAll();                              // when the game pauses
stick.dispose();
```

`x` and `y` are CSS pixels from the element's top left corner, `dx` and `dy` the finger's movement since its last event. The `Finger` object is updated in place, so a game loop can read `stick.fingers` each frame. The mouse is ignored unless you pass `mouse: true`. A finger belongs to the last element that accepted it, so with a button inside a tracked area, call `e.stopPropagation()` in the button's `press`.

**`holdButton`** is held down by one finger or the mouse. `release` means let go; `abort` means taken away, so nothing should fire. Without `abort`, both call `release`.

```ts
const throwItem = holdButton(itemEl, { press: aim, release: fire, abort: stopAiming });
throwItem.cancel();                              // when the game pauses
```

**`secondFingerTap`** makes a click button work while another finger is down, because browsers send `click` for the first finger only. Keep the `click` listener.

```ts
jumpEl.addEventListener('click', jump);
secondFingerTap(jumpEl, jump);
```

**`isTouchFirst`** is a guess for the first screen, and **`onInputKind`** corrects it: it reports `'touch'`, `'mouse'`, `'keyboard'` or `'gamepad'` at the first press and whenever that changes. Typing in a text field does not count.

```ts
showTouchButtons(isTouchFirst());
onInputKind((kind) => showTouchButtons(kind === 'touch'));
```

**`safeAreaInsets`** and **`onSafeAreaChange`** give the pixels a notch or home bar covers, for a HUD drawn in a canvas. In CSS, use `env(safe-area-inset-left)` directly.

```ts
layoutHud(safeAreaInsets());
onSafeAreaChange(layoutHud);
```

**`rotatePrompt`** covers the page with your text while a touch device is held the wrong way. Pass `render(show)` to draw your own, or `always: true` to prompt on other devices too.

```ts
rotatePrompt({ want: 'landscape', text: 'Turn your phone sideways', onChange: (blocked) => { if (blocked) pause(); } });
```

**`fullscreen`** must be toggled inside a tap or a key press. Safari on a phone has no fullscreen for pages, so hide the button there. The result is `'entered'`, `'left'`, `'refused'` or `'unsupported'`.

```ts
fullscreenEl.hidden = !fullscreen.available();
fullscreenEl.addEventListener('click', () => void fullscreen.toggle());
fullscreen.onChange((on) => fullscreenEl.classList.toggle('on', on));
```

**`keepAwake`** keeps the screen on, and asks again when the page comes back from the background. Start it inside a tap, because Safari refuses the first request anywhere else.

```ts
playEl.addEventListener('click', () => { awake = keepAwake(); });
awake.release();                                 // when the match ends
```

**`graphicsHint`** is `'low'` when the plaza that opened the game ran in Low graphics, as it does on phones unless the player picks High. It is `null` when the plaza said nothing, and `'high'` is reserved. Use it only while the player has saved no choice in your game; what "low" means is up to you. It reads `g` from the address and leaves it there, so a page the phone loads again starts the same way.

```ts
setQuality(savedQuality() ?? (graphicsHint() === 'low' ? 'low' : 'auto'));
```

The plaza sends `g` to every game, also to one that never reads it. A page that loads itself again must therefore call `location.reload()`: assigning or replacing its own address only jumps within the page while a fragment is left in it.

A game with no bundler loads the classic script `dist/hub-touch.iife.js`, with the global `HubTouch`. It is in every vendored copy.
