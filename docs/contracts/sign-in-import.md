# Contract: one login everywhere, password reset, progress import

Agreed 2026-12-23. The server, the mail worker and the plaza's pages are built (`hub-identity`, migration 0091). Both server flags are off: `password_reset_email` waits for an email provider, `portal_mature_gate` for the games and the plaza to be out (§11). Not built: the part inside each game (§13, Phase 3). When this page and merged code disagree, the code wins: fix the page in the same pull request.

What it replaces:

| Part | Before |
|---|---|
| Entering a game | Only from the plaza: `portal.enter` gives a 60 s, one-use ticket, and the hub opens `<game>#t=<ticket>` |
| Sign-in from inside a game | None. The player goes back to the plaza, and the place they were at is lost |
| End of a session | The SDK notices only when a call fails, and gives no reason |
| Password reset | None. The sign-up form says the email is "Only used to recover your account.", which is not true yet |
| Progress made before sign-in | Stays on the device. The SDK never moves it into an account |
| 18+ answer | One value per browser on the hub's host. Games and the server cannot see it |
| Linking or unlinking an email or device, deleting the account | Only a login with hub scope (`hubLoginOnly` in `rpcs.ts`). A game page gets `not_hub_session` |

The other contracts are [registry-sdk-touch.md](registry-sdk-touch.md), [items-rewards.md](items-rewards.md) and [social-travel.md](social-travel.md).

## 1. Rules at a glance

1. A game sends the hub only its **game id and a random state**, never a URL. There is nothing to redirect to.
2. A player who is already signed in gets **one tap** ("Continue as kenji"), never a silent return.
3. When the 6 hour session limit ends, **cloud saves continue**. Only earning stops, and rewards wait for the next session.
4. After a password reset, no login, socket, ticket, code or device from before it can make a new login (§4.5).
5. Reset by email stays off until the owner picks an email provider. The page says so.
6. The hub stores only "imported", once per game and account. "Not mine" is stored on the device.
7. A game's normal `merge` is not an import function. **Every game writes and tests its own.**
8. The 18+ answer belongs to the account. The field is `mature` / `matureOk` everywhere.

## 2. Sign in from a game

Types: `packages/hub-sdk/src/visit.ts`; `signIn` in `src/types.ts`.

### 2.1 Addresses

| Step | Address |
|---|---|
| Game to hub | `<hubUrl>/#signin=<gameId>&state=<state>` |
| Hub to game, signed in | `<gameUrl>#t=<ticket>&state=<state>` |
| Hub to game, cancelled | `<gameUrl>#signin=cancelled&state=<state>` |
| Plaza to game, as today | `<gameUrl>#t=<ticket>` |

- `state` is 32 random bytes in base64url: 43 characters, `^[A-Za-z0-9_-]{43}$`. The hub echoes it and does nothing else with it.
- `<gameUrl>` is the hub's own `gameUrl(id)` in `apps/hub/src/games.ts`. It is always the game's main page.
- `t` comes first. Arcade's page looks for it at the start or after `&`.
- In Low graphics the hub adds `&g=low` to both ways back ([registry-sdk-touch.md §8.3](registry-sdk-touch.md)).
- Everything is in the fragment, because both hosts log requests and a fragment is never sent to a server.
- Reserved keys, never used by a game for itself: `t`, `state`, `signin`, `from`, `realm`, `reset`, `g`.

### 2.2 Steps

1. The game calls `sdk.signIn(gameId)`. The SDK runs the before-exit callbacks (last save), then writes `hub:<game>:signin` = `{ state, search, hash, at }` to `sessionStorage` and goes to the hub. Reserved keys are removed from the saved fragment, from `opts.hash` too.
2. The hub checks the id and the state. A bad state, an unknown id or a game that is not live opens the normal plaza. In sign-in mode the hub does **not** download the plaza's large chunk. The fragment stays in the address, so a reload keeps the card.
3. The hub shows the card (§2.5), asks the 18+ question if the game is `mature` and the account has not answered (§6), then calls `portal.enter {game, ranked: false}`.
4. The hub returns with `location.replace`, so Back does not open a finished sign-in again.
5. The game calls `beginHubVisit(game, { hubUrl })` **before it reads its own address**. It puts back the query and fragment the player left and leaves the ticket for `init`.

If `sessionStorage` is blocked, `signIn()` goes to `<hubUrl>/#from=<game>` and the player enters through the plaza.

### 2.3 Which host is the hub

`beginHubVisit` gets the same `hubUrl` as `createHubSdk`. It must not guess from "the same site": all nine games share `play.<domain>`, and the hub is on the apex.

| Situation | Hub host |
|---|---|
| `hubUrl` is absolute | its host |
| `hubUrl` is a path such as `/hub/`, page on `play.<domain>` | the page's host without the leading `play.` |
| Neither, for example `localhost` | unknown |

The port is part of the host. A referrer that is not an http(s) address counts as empty.

| Referrer | Verdict on a ticket without a matching sign-in |
|---|---|
| The hub's host | `portal`, `verified: true`, if the ticket came with this page (see below). Else `verified: false` |
| This page's own host, when that is not the hub | `portal`, `verified: false` |
| Empty | `portal`, `verified: false` |
| Another host, hub host unknown | `portal`, `verified: false`. Never refused, or local play would break |
| Another host, hub host known, and both this page and the referrer are on the developer's own machine | `portal`, `verified: false`. The plaza and a game run on two ports there |
| Another host, hub host known | `refused`, reason `origin`. The ticket is removed, and nothing redeems it |

- **"The developer's own machine"** is `localhost`, a name under `.localhost`, `127.0.0.1` or `[::1]`, with any port. A page on `play.<domain>` is never that, so there a referrer on `localhost` is refused like any other host.
- **The referrer is about the page, not about the ticket.** It stays the hub while the page is open and after a reload. A ticket from another place can get into that address, for example a pasted link. So a ticket counts as the hub's only when the browser says that the page was opened anew (`navigate`, not `reload` or `back_forward`) and the ticket was there from the start. Where the browser still knows the fragment it opened the page with, that decides. Entering through the hub again always counts.
- **Names in the fragment are compared decoded**, both to read a key and to remove it: `#%74=` and `#?t=` are a `t` too. All other keys keep their exact text.
- `init` and `redeemTicket` both ask `beginHubVisit` before they use a ticket. After `refused` they take none. A refused ticket that is put into the address again is refused and removed again.

`verified: false` plays normally. The only difference is that no import is offered (§5).

### 2.4 Arrival

`beginHubVisit` is synchronous, never throws, and gives the same answer when it is called again. `init` calls it if the game did not. The rows are checked in this order:

| Address | Result |
|---|---|
| `signin=cancelled`, its state matches the record | `cancelled`; the player's address is put back |
| `t` and `state`, the state matches the record | `signed_in`; the player's address is put back, the ticket stays for `init` |
| `signin=cancelled`, no matching record | Those keys are removed, then as "nothing" |
| `t` and `state`, no matching record | The state is removed, no address is put back, then as "`t` alone" |
| `t` alone, already judged in this tab (a reload) | The first verdict again |
| `t` alone | The table in §2.3 |
| nothing | `resume` if this tab holds a session for this game, else `none` |

- **A page that takes the ticket out of its address before the SDK has loaded** (Sproto Coop Battle) passes three things to `createHubSdk`, and the first to `beginHubVisit` too. This is a supported use.
  - `visit`: `location` with the fragment as it arrived, and `replaceUrl(url)`. After a sign-in, `url` is the address the player left **with `#t=<ticket>` in it again**. Such a page keeps the ticket and shows the rest.
  - `readHash`: the kept fragment, with the ticket, until `writeHash` is called.
  - `writeHash(hash)`: forgets the ticket when `hash` has no `t`. A `hash` with a `t` gives the ticket back, because the hub did not answer (§3.5) or because the SDK has taken only the other keys out so far. The page then keeps it for the next `init`, or puts it into its address, where a reload finds it too. A `writeHash` that only forgets loses the player's visit when one answer is lost.
  - `signIn` takes the way back from `visit`, which is the first address. When the player has moved on since, the page passes `signIn(game, { search, hash })`. A ticket that comes later, through `readHash` or in the address, is judged as one that did not open the page (§2.3). The page's present path and query stay.
- **A game with its own `readHash` and `writeHash` only** handles the fragment. The SDK puts the query back itself, in `init`. A game that reads its query earlier calls `beginHubVisit` first.
- **The browser may refuse to change the address,** for example in a sandboxed page. The answer and the sign-in are the same. The ticket then stays visible, and one from another site is still not used.
- **A game with its own `assign`** goes to the address it is given. `exit` and `signIn` give different ones.
- A record older than 15 minutes still counts as a match. The only difference is that the old address is not put back.
- The record is deleted the first time a `state` arrives, whether it matches or not.
- **A `g` key in the arriving address is kept** when the player's address is put back. Otherwise a phone would lose the Low hint after every sign-in.
- The verdict is kept in `sessionStorage` as `hub:<game>:visit` = `{ t, kind, verified }`, so a reload cannot turn an unverified visit into a verified one. A session without a mark counts as unverified.
- If the fragment gets a new ticket without a page load, that ticket is judged anew, and is never `verified`.
- After `cancelled` or `refused`, `init` goes on with the session this tab already had, if any. `redeemTicket` answers `ticket_invalid`.

**Arcade.** `index.html` sends a visit on to `legacy.html`, so `legacy.html` sees Arcade itself as the referrer. Before it forwards, `index.html` saves `document.referrer` in `sessionStorage` as `hub:sproto-arcade:referrer`, but an empty text when the browser says that `index.html` was reloaded (§2.3): `legacy.html` cannot see that. `legacy.html` reads it once, deletes it and passes it as `env.referrer`. `index.html` forwards `#signin=cancelled&…` as well as `#t=`.

### 2.5 What the player sees on the hub

| Player | Card |
|---|---|
| Signed in | "Continue to NOBU as **kenji**", "Use another account", "Back to NOBU" |
| Remembered, but the login has expired | Log-in form with the name filled in, "Back to NOBU" |
| Guest or new | Create account / Log in, and "Back to NOBU without signing in" |
| Pressed Back | Returns with `signin=cancelled`. No ticket is made. A sign-up that the hub may already have is finished first, for at most 12 s: "Saving your account first." The browser then remembers the new account |
| Answers No to the 18+ question | Returns as Back does |
| `rate_limited`, `GATE_LOCKED`, offline | The message, "Try again", "Back to NOBU" |

- Creating an account keeps the guest's things, because `account.claim` turns the same user into the account. Logging in to another account does not, and the form says so.
- In the plaza, "Sign up or log in" of a guest always opens the form, with "Continue as **kenji**" when this browser remembers an account. A guest who got an account in another tab goes on as that account.
- One tap, because a ticket closes the player's game in another tab, and because the browser may be shared.
- A room code can run out while the player signs in. The game shows its normal "room is gone" message.

### 2.6 Sproto Duel without an account

`sproto.standalone_session` stays as it is. It lets a device guest play Duel online: `ranked: "0"`, no refresh token, no `game_session` row, so no Tickets. It is not a sign-in, and no other game copies it. Its only change is the login check in §4.4.

### 2.7 Known limit

An attacker can send a player a link with the attacker's own fresh ticket, from a page that hides its address. The game cannot tell that from a browser that hides every referrer, so the visitor plays on the attacker's account. The harm is small: the game shows the account name, and nothing on the device is imported. This is accepted for now. Closing it would need a proof on every plaza link.

## 3. Session state

Types: `packages/hub-sdk/src/sessionState.ts`; `sessionState` and `onSessionState` in `src/types.ts`.

### 3.1 States and reasons

| Reason | Cause | Cloud saves | Session in the SDK |
|---|---|---|---|
| `expired` | The 6 hour limit | continue | kept |
| `superseded` | The player opened a game somewhere else | continue | kept |
| `closed` | Closed for another reason, or an older hub gave none | continue | kept |
| `signed_out` | Hub sign-out, a password reset, or the refresh was refused (7 days idle) | **stop**: progress stays on this device, marked unsynced | **dropped** |

Rewards wait on the device in every case (§3.4). A network failure is never an ending.

**The game hears of an ending after the SDK has dealt with it.** What it does in its `onSessionState` listener already counts as after the end: a reward waits for the player, or finds no session when the state has `atLoad`. `exit()` goes to the hub.

**One exception, with a hub that cannot say why** (no `identity.v1`). If `init` sends a waiting row on its own session and the hub answers that the session is over, the SDK drops the session, as 0.16.1 does: the reason is `closed`, saves stop, and the game runs standalone until the player enters again. When a call later in the visit finds the ending, or the timer that sends a waiting row once more (§3.4), the session is kept, as in the table.

`getSession()` keeps answering while saves continue, so today's progress stores keep working.

### 3.2 How the server decides

`profile.get` answers `session.state` for a game token. The first row that fits wins:

| State | When |
|---|---|
| `open` | the row is open and the 6 hours are not over |
| `signed_out` | `opened_at <= games_signed_out_at` of the account |
| `expired` | the 6 hours are over |
| `superseded` | the row is closed and the player has another open one |
| `closed` | anything else |

- `games_signed_out_at` is in `game.account_identity`. Hub sign-out and a password reset set it. Without it the server could not tell a sign-out from a session closed by the next game.
- `open` comes first. A sign-out closes every open row, so an open row is always from after it. Its `opened_at` may still be the older time: that is when its transaction began, and it may have waited for the lock behind the sign-out.
- `signed_out` comes before `expired`, because a signed-out session may also be past its 6 hours, and only `signed_out` stops saves.
- `session` is absent when the token has no `game_session` row (Duel without an account).

### 3.3 When the SDK asks

- At `init`.
- When the 6 hours should be over. The delay is `leaseUntil − serverTime`, both from the same answer, because the player's clock may be wrong.
- When the page becomes visible, at most once a minute.
- After any `session_closed`, `session_superseded` or `not_game_session` answer, whichever call got it.

The state changes from the hub's answer. Only when the 6 hours are over and the hub cannot be reached does the SDK say `expired` by itself. An older hub sends no `session`: the ending is noticed when a call fails, with the reason `closed`.

### 3.4 Rewards and spending after the end

| Call | After the session has ended |
|---|---|
| `reportEvent`, `earnTickets` | Stay in the outbox. The call rejects with `session_closed`, `details.queued: true` and `details.waiting`: how many rewards wait on this device for this player and game |
| `exchange`, `spendTickets`, `sellItem`, session known to be over | Rejected at once with `session_closed`, `details.queued: false`. Nothing is stored |
| The same three, when this very call finds out | The hub answers `session_closed` or `session_superseded`, or the refresh is refused before the first send: the SDK **deletes the outbox row** and rejects with `details.queued: false` |
| The same three, when the browser cannot delete that row, or its storage has stopped answering since the row was stored | The next visit may send it again. The refusal, whatever it was, says `details.queued: true` |
| The same three, when the answer decides nothing: no answer, `timeout`, `rate_limited`, `maintenance`, an HTTP error | The row stays, and the next visit sends it again. These errors carry no `details.queued`, as in 0.16.1 |
| The same three, when an earlier send of that key got no answer | The row stays: the first send may have worked, and the same key gives its answer. `details.queued: true` |

The session is known to be over once `sessionState()` says `ended`. From then on the SDK sends only a key that was sent before, and only while it still has the session, because the hub looks the key up before the session and gives the first answer.

`getTicketBalance` rejects with `session_closed` after `signed_out`. 0.16.1 resolved with 0 Tickets once the login was refused, and 0.17.0 often knows before any call, so the player would see 0 at once. While saves continue, it gives the real balance: the hub does not ask for an open session there.

A page that **loads** after the login is gone (`signed_out`, `atLoad`) plays standalone, as in 0.16.1. Nothing is stored, and the answers differ: `earnTickets` gives `{ ok: false, reason: 'no_session' }`, `reportEvent` gives `{}` and `reportGoal` gives `[]`. An empty answer does not say why. What waited before stays for the player's next session.

**"Can earn" is `sessionState()`, not `getSession()`,** because `getSession()` keeps answering while saves continue. `live`: a reward is paid now. `ended` without `atLoad`: it waits for the next session. `ended` with `atLoad`, or `none`: there is no reward.

**When `signed_out` comes while the page is open, a game does not call the progress store's `release()`.** The progress stays with the account, marked unsynced, and goes up after the next sign-in. After `release()`, new progress would go to the device's own save, and an account that has already imported once would never get it.

**With `atLoad`, it does call `release()`,** as for every visit that did not get a session. The store may still hold progress in memory for a login that will not come, and without `release()` that progress is gone when the page closes.

**When a later `init` on the same page finds the sign-out** (`ended` without `atLoad`), the game calls `attach(sdk, <the player before>)` again if it had called `hold()` for that `init`. The store then keeps new progress for that player. Without it, `pending` holds it in memory only.

**A game asks `rewardWaits(error)`** in the `catch` of `reportEvent` and `earnTickets`. It is true exactly when the SDK keeps the reward and sends it later, by the rule the outbox itself uses. Codes are not enough: a lost connection rejects with a plain `TypeError`, without `code` or `details`, and the reward still waits. `waitingText(name, error)` has the line for the player: sign in to receive it, or it will be sent again. It says "The hub did not answer" after a lost connection or a timeout, and also after other failures of the server that did come with an answer: `rpc_failed` with HTTP 429, 401 or 500, and `unauthorized`. After `too_soon`, `rate_limited` and `maintenance` it leaves that sentence out. That the reward is saved and will be sent again is true each time. Where the browser refuses IndexedDB, the SDK can keep the reward only until the page closes, as in 0.16.1.

**A purchase must not happen by itself days later without the player knowing.** So the row of one that finds the session over is deleted. One that got no answer stays, as in 0.16.1: it may have worked, and the next `init` sends it with the same key. `rewardWaits(error)` tells the two apart. False: nothing was taken, and nothing will be. True: not decided. The game says "not confirmed", and tries again only with the same key and amount: while the first try waits, the SDK sends that one again under its key, whatever amount is asked for. When the browser cannot delete a refused row, the error says `details.queued: true`, so the answer is true then too. One limit of "false": after a try that was not confirmed it proves nothing, because another tab may have sent the row meanwhile. So the game shows the balance. Sproto Duel asks `rewardWaits` here since its upgrade to 0.17.0.

**Sending what waits.** `init` sends the rows only when the session is open. A refused row does not drop the session any more, because that would also stop the saves. The exception is an older hub (§3.1).

| Answer to a waiting row that `init` sends | The SDK |
|---|---|
| `session_ticket_cap` on `tickets.earn` | Keeps the row for the player's next session, unless its amount alone is over the cap (200). Then it can never fit and is deleted |
| `session_ticket_cap` or `daily_ticket_cap` on `session.event` | Deletes the row. The server stores that refusal under the key, so asking again cannot change it. The Relic or item is granted; only the Tickets are lost |
| `too_soon` | Keeps it, and sends the waiting rows once more at the error's `retryAt`, counted on the hub's clock. An `init` that opens no other session does not change that time |
| anything else | [registry-sdk-touch.md §4.2](registry-sdk-touch.md) |

**A direct `earnTickets` that meets a full cap is not kept.** It rejects with `session_ticket_cap`, `rewardWaits(error)` is false, and the SDK drops the row, as in 0.16.1. A game that wants those Tickets keeps its own record and sends the **same key and amount** in the next session. That never pays twice, also when the SDK still has a row for that key.

`init` answers `waiting` (absent when 0), so the game can say "2 rewards are waiting".

**No reward is sent again by itself during a visit,** except when a waiting row that `init` sent was `too_soon`: then all waiting rows go out once more (table above). A game that wants a reward to go out without a reload makes the same call again, with the same key, at the next save and at the browser's `online` event, or after `retryAt`. For a goal it calls `reportGoal` again, which keeps its key.

If such an `earnTickets` meets a full cap, it is a direct call: the SDK drops its row too. So the game keeps the key and the amount until a call has succeeded, and sends them again in the next session.

**A game with a Ticket queue of its own gives way to the SDK.** The SDK keeps a waiting `tickets.earn` row under its key. If the game moves the same Tickets to a new key, both keys can be paid. So:

- **Tickets that were sent once keep their key and their amount**, also after a refusal. The game sends the same key again later, for example in the next session. Two sends of one key pay once, and the hub stores no refusal for `tickets.earn`, so the same key can still be paid.
- **A new key is only for** Tickets that were never sent, for the rest when an answer paid only a part (`capped: true`), and for the parts of an amount that is too large (`amount_over_rule`). In the last two cases the old key can never pay them.
- `idempotency_mismatch` means that the key was already used with another amount. A new key would pay twice.
- A game never deletes rows from the SDK's outbox. The delete can fail, or the page can close first.

A refusal is no proof that the SDK has dropped its row. It keeps the row on `too_soon`, `rate_limited` and `maintenance`, and its delete can fail while the browser's storage is slow or blocked.

NOBU follows this rule before it takes 0.17.0, better sooner: on `session_ticket_cap`, `bankCarry()` (`src/hub/hubBridge.js`) returns and leaves the carry under its key. A refused level clear that becomes a carry (`flush`, `_addCarry`) keeps its key too.

### 3.5 Words

Every game shows `SESSION_ENDED_TEXT` and a Sign in button that calls `signIn()`. The text names no Tickets or Relics, because not every game pays them.

| `sessionState()` | Key | Text |
|---|---|---|
| `savesContinue: true` | `saved` | "Your hub session has ended. Your progress is saved. Sign in again to keep earning rewards." |
| `savesContinue: false`, the page was open | `device` | "Your hub session has ended. Your progress is kept on this device until you sign in. Sign in again to keep earning rewards." |
| `savesContinue: false`, `atLoad: true` | `loaded` | "You are signed out of the hub. Sign in to continue with your account's progress. What you do before that stays on this device." |

So the key is `savesContinue ? 'saved' : atLoad ? 'loaded' : 'device'`. Three things only the game knows:

- **Did its own last save arrive?** `saved` follows `savesContinue` alone, which says that the hub still takes saves. After a save that was refused, or that found no connection, "Your progress is saved" is not true. So the game waits for that save (`await store.flush()`), and shows `device` unless it arrived (`store.sync()` is `synced`).
- **Does its own server keep the character?** In the online worlds of The People's Bitcoin `saved` is right also when `savesContinue` is false: nothing of that character is on the device.
- **Who sees the button?** After the end of a session it says Sign in, for a guest too. "Create account" is for a guest whose session is live.

Sign in must work without a pointer. A game that can be played with a controller or keys has it as a row in its menu as well as a button.

`atLoad` says that the session was already gone when the page loaded. Nobody knows who sits there now, so the page shows the device's own save and not the account's. A page that had its session never gets `atLoad`, also when a second `init` finds the sign-out, or when a call found it before that `init`. Its rewards go on waiting for the player. The exception is another player's session, which a second `init` takes from the tab after the browser's Back (below). If that player has signed out, it was before this page had the session: the state has `atLoad`, and nothing earned here is that player's. Until that `init` has answered, the page is still the player's from before, unless it was left with `exit()`: once the page has the other session, rewards wait for the player from before, and saves, exchanges and purchases answer `session_closed`. Since 0.17.1 `submitScore`, `getInventory`, `equipItem`, `setMatureOk` and `recordImport` do so too. These five and the saves say `details.arriving: true`: as soon as that `init` is through, the page is the other player's. A progress store that was attached for them meanwhile waits for it, and says `error` when no session of theirs comes. A page that noticed the sign-out while it was open and is then reloaded has no session to lose: its state is `none`, and the game shows its normal Sign in button.

**Two `init` calls at once,** or an `init` and a `redeemTicket`: when a new ticket has opened a session, or one `init` has found the session gone, a late answer to the other changes nothing. Of two tickets, the newer one that opened a session counts. A new session starts with nothing known about the player before.

**When a new ticket is refused or gets no answer,** `init` rejects and the page keeps the session it had, as in 0.16.1. A ticket without an answer goes back into the address, so that a reload tries it again (through `writeHash`, for a page that has its own: §2.4), but only when no newer ticket has arrived since. `sessionState()` and `supports()` then say what they said before, and the timers for the 6 hours and for a waiting row go on. The same is true when a page that is open calls `init` without a ticket and the hub does not answer. If the sign-out from that session had been noticed before, the state says `ended` again, and rewards go on waiting for that player. An `init` without a ticket leaves the state as it was. So until a ticket has been accepted, what is earned here is the player's from before, also when the ticket was somebody else's: a game offers to try again, and does not play on as the new player.

**The browser's Back** can show a page again as it was, with the account of that moment: after `signIn()`, or after another player has opened a game in the same tab. The game then loads the page again:

```js
addEventListener('pageshow', (event) => { if (event.persisted) location.reload(); });
```

Until then the SDK keeps the two apart: no call of the older page uses the other player's session, writes over it or removes it. A newer session of the same player is not written over or removed either. A new `init`, as after the reload, takes the session that the tab holds for this game, or none.

`signIn()` brings the player back to the same place. `exit()` still goes to the plaza.

### 3.6 Hub sign-out

Signing out in the plaza clears only the hub's own storage. A game opened next in that browser would go on as the old player. So sign-out also ends the game session.

1. The plaza calls `account.sign_out` and waits up to 3 s.
2. The server closes the player's open game session **on every device**, burns unused tickets and sets `games_signed_out_at`.
3. The plaza clears its own storage and reloads, whether or not step 1 worked.
4. If step 1 failed, the page then says: "You are signed out here. Close any open game tabs on this computer."

A game that was open elsewhere shows `signed_out`. Progress after that stays on its device until the player signs in again. A guest who presses "Sign up or log in" is not signing out, so step 1 is skipped.

### 3.7 A login that ends in the open plaza

A reset or a deletion on another device closes the plaza's socket, but the stored token still looks good for hours. The plaza finds out in one of two ways:

- **At a portal.** When the hub refuses a launch because of the login, and only then, the plaza asks for a new one with the stored refresh token. It asks once for each refusal, also when another tab has stored a newer login since: that one may be over too. It waits 4 s for the answer.
- **By itself**, in the last 5 minutes of the token, when it renews the login as it always does.

The wallet and Sprotel's pet store ask in the same way as a portal: `tickets.balances`, `verse.exchange`, `pets.store` and `pets.buy`.

| Answer | What the player sees |
|---|---|
| The login is renewed | At a portal: "Could not open <game>. Try again." The next try uses the new login. An exchange or a purchase says that nothing was taken and to try again; it is never sent again by itself. Balances and the shelf load once more. By itself: nothing |
| The login is over | One page load, then the log-in form with the name filled in: "Your session ended. Log in again." |
| Another tab has switched to another account | One page load, then the plaza as that account |
| The player has signed out in another tab | One page load, then the form for somebody new, without a name and without a sentence |
| No answer in time, or too many requests | The usual error. The login stays, and the next try asks again. If the answer comes later and the login is over, the page stays, and the next page load ends like "The login is over" |

"Entering ..." stays until the answer is there, and until a page that loads again has gone, so nobody starts a second launch. After "Sign out", in this tab or another one, no page fills in the name. If the login was already over by then, the page says what §3.6 says. If the browser blocks storage, the next page is the form to sign up, without the sentence.

A guest has no login to renew, so nothing is asked. Until the plaza finds out, the page can still save its look, pet and last game on this device.

## 4. Password reset by email

### 4.1 Flow

| # | Step |
|---|---|
| 1 | "Forgot password?" asks for a username or email. The page calls with this device's guest login, as sign-up does |
| 2 | `account.reset_request` writes one row in `game.account_mail`, whether or not the account exists, and always gives the same answer. The page says: "If that account has an email, a link is on its way. It works once, for 30 minutes." |
| 3 | The mail worker claims the row. Only now does the server make the token: 32 random bytes as 64 hex characters. It stores `sha256(pepper + ":reset:" + token)` and gives the token to the worker once |
| 4 | The mail has the username and the link `<PUBLIC_HUB_URL>/#reset=<token>`. The worker builds it from its own setting, never from a request header. The provider's click tracking must be off, or the provider sees the token |
| 5 | The page removes the fragment at once and asks for a new password. Opening the link does not use it up, so a mail scanner cannot spoil it |
| 6 | `account.reset_confirm` (§4.2) |
| 7 | The page fills in the username and asks the player to log in. That works at once (§4.3) |

A reset needs only an email on the account. Unverified emails may get one, or almost no account of today could recover. Finishing a reset proves the mailbox, so it marks the email verified.

### 4.2 `account.reset_confirm`, in this order

First the caller's rate, then `bad_password`. Neither uses up the link.

| # | Does | Why here |
|---|---|---|
| 1 | One SQL transaction, `game.account_reset_consume`: use up the token and run `game.account_revoke` | Two confirms at once: exactly one goes on. From here every old login is refused, even if the server stops |
| 2 | Unlink every device | A linked device would log in without a password |
| 3 | `nk.linkEmail(userId, email, newPassword)`. For the account's own email this replaces the password | |
| 4 | `game.account_revoke` again. Unlink any device linked since step 2; if there was one, revoke once more. **Wait until `sessions_valid_after` has passed** (`pg_sleep` in SQL, 1 s at most). `nk.sessionLogout(userId)`. Then `nk.streamUserList({ mode: 0, subject: userId })` and `nk.sessionDisconnect` for each session | Cuts off a login with the old password made between 1 and 3. Nakama's logout does not stop a token made in the same second, hence the wait. Logout comes before the disconnects, so a dropped socket cannot come back with its old token |

- `reset_invalid`: unknown, used, expired or replaced token, a changed email, or a banned account. One message for all.
- If anything after step 1 fails, the answer is `reset_failed`: "Your password may have changed. Ask for a new link to finish." A new link repeats everything.
- No answer at all: the page shows the text of `reset_failed` and does not send the same link again. The password may have changed, and the used link would answer `reset_invalid`.
- The answer never contains a login.

`game.account_revoke` does all of this in one transaction, under the lock `portal:<user>`:

- set `sessions_valid_after` (§4.3) and `games_signed_out_at`
- delete the recovery code
- close the open game session and burn unused tickets
- make the account's other reset links invalid
- mark the email verified

### 4.3 The cutoff

`sessions_valid_after` is the next whole second: `date_trunc('second', clock_timestamp()) + interval '1 second'`, read after the lock is held. Login times are whole seconds, so a login made earlier in the same second must not pass. Step 4 waits until the cutoff has passed, so the player can log in as soon as the page has its answer.

**`auth_at`.** Every login gets one more session variable, `auth_at`: the epoch second at which the login **started**, as a string. A refresh keeps it.

| Set by | Value |
|---|---|
| `beforeAuthenticateEmail`, `beforeAuthenticateDevice`, `beforeAuthenticateCustom` | when the hook starts: its first line reads the clock |
| `recovery.redeem`, on the login it makes | when the RPC started |

**First the time, then the ticket.** `beforeAuthenticateCustom` reads the clock before it burns the ticket. In the other order, a reset between the two finds the ticket already used and has nothing to burn, and the login then gets a time after the cutoff. That login could be renewed for ever.

A client cannot set it: the hooks replace every variable a request brings, and a refresh drops them.

A refresh token from before this release has no `auth_at`. The refresh hook then adds one to the token's own variables, equal to its `iat`, which Nakama keeps through every refresh. Without it, the new access token would count from the refresh and not from the login.

It is needed because Nakama writes its own time (`iat`) into a login only **after** it has checked the password, and a refreshed access token gets a new expiry. Without `auth_at`, a log-in with the old password, a refresh or a ticket that is halfway through while the reset runs would get a time after the cutoff, and could be renewed for ever.

A login is refused when its time is before the cutoff. An account without a cutoff refuses nothing.

| Where | Login time |
|---|---|
| Access token, `HubIdentity.loginAt(ctx)` | the smaller of `auth_at` and `ctx.userSessionExp − 7200` |
| Refresh token, in `beforeSessionRefresh` | the smaller of `auth_at` and `iat` |

- 7200 is `token_expiry_sec`. It is one constant in `identity.ts`, and a unit test compares it with `deploy/nakama/config.yml` and `server/docker-compose.yml`.
- A token without `auth_at` is from before this release: the other value alone decides. If neither can be read, the login is refused when the account has a cutoff.
- Postgres and Nakama run on one host, so there is one clock.

### 4.4 Where it is checked

`game.login_ok(user, login time)` decides.

| Place | When refused |
|---|---|
| `portal.enter`, `recovery.create`, `sproto.standalone_session`, `account.sign_out`, `account.mature_set`, `account.import_decide` | `unauthorized` |
| `hubLoginOnly`. `beforeHubLoginChange` (link email, unlink email, delete account) and `beforeLinkDevice` (link device, unlink device) already call it for the hub scope. The check goes into it, so all five get it | code 16 |
| `beforeSessionRefresh` | code 16 |

Rules for the code:

1. **Check and write together.** `portal.enter` stores its ticket with `game.portal_ticket_store`, and `recovery.create` its code with `game.recovery_create_checked`. Both take the lock that `account_revoke` holds and check again inside it. So a ticket or code is either refused, or already there when the reset removes it. The early check at the start of the RPC only saves work. It must run before `game.open_portal`, so that a refused call closes nothing.
2. **`recovery.redeem`** moves the device with `game.recovery_move_device` in place of `nk.unlinkDevice` and `nk.linkDevice`. It takes the `portal:` lock of the original account, checks `login_ok(original, RPC start)` and moves the row in the same transaction. So nobody can log in with the device before the check is done. `nk.linkCustom(guest, "hold…")` stays before it, so that the guest is never without a login.
   - True: the RPC makes the login, as today.
   - False: `restore_failed`, and the device never left the guest. There is nothing to link back. If a reset was the reason, it has deleted the recovery code too: the new password is the way in. If `login_ok` still holds, the device had left the guest meanwhile: `game.recovery_release` makes the code usable again, as today.
3. **A client cannot add a login to an account with an email, or take the email away.** Link email and link device refuse it with `account_claimed`, after `hubLoginOnly`. Otherwise someone with an open session could replace the password without knowing it, and a link that is halfway through could land after the reset. No page of ours uses either call. A guest may still link, as today. **Unlink email is refused in the same way.** Otherwise a stolen session could remove the email and then claim the account as if it were a guest's, and an unlink that is halfway through could remove the new password. The check is **not** for unlinking a device or deleting the account. So `main.ts` registers link email **and unlink email** with a function of their own, which calls `beforeHubLoginChange` and then checks, and unlink device with `beforeHubLoginChange`. The hub scope is always checked first: a game page gets `not_hub_session`.
   No player here logs in through an outside account (Apple, Facebook, Game Center, Google, Steam), so linking and unlinking one is closed for every session, like the log-ins themselves (`beforeClosed` in `main.ts`).
4. **`beforeSessionRefresh`** reads `uid`, `iat` and `vrs.auth_at` from the middle part of the refresh token with `nk.base64UrlDecode(part, false)`. The `false` matters: with padding expected, two of three token lengths fail. A token that cannot be read is code 16. Nakama checks the signature right after, so a changed token gains nothing. A database error is a server error, never a refusal, or one hiccup would sign players out.

### 4.5 Every way back in, and what refuses it

| From before the reset | Refused by |
|---|---|
| Old password | Replaced in step 3 |
| Log-in with the old password while the reset runs | `auth_at` is before the cutoff: `login_ok` and the refresh hook |
| Access token over HTTP | Nakama's session cache (`sessionLogout`). It stops only tokens made in an earlier second than the logout, so step 4 waits for the cutoff first. After a server restart the cache is empty, and `login_ok` refuses everything that makes a login |
| Refresh token, hub or game | `beforeSessionRefresh`, also after a restart |
| Refresh halfway through | The new token keeps the old `auth_at`. One without gets the `iat` of its login (§4.3) |
| Open socket | Disconnected in step 4. A socket checks its token only when it opens, so a missed one is still refused by `login_ok` |
| New socket with an old token | Nakama's session cache; after a restart as for HTTP |
| `portal.enter`, for a party trip too | `login_ok`, twice |
| `recovery.create` | `login_ok`, twice |
| Recovery code made earlier | Deleted. `recovery.redeem` answers `recovery_invalid` |
| `recovery.redeem` halfway through | Rule 2 above: the device does not move. One that moved before step 1 is unlinked in step 2, and the login that came with it has an old `auth_at` |
| `sproto.standalone_session` | `login_ok` |
| Linked device | Unlinked in steps 2 and 4 |
| Linking a device or an email, unlinking an email | `login_ok`, in `hubLoginOnly`, and rule 3 above |
| Unlinking a device, deleting the account | `login_ok`, in `hubLoginOnly` |
| `account.claim` | `account_claimed`: the account has an email |
| Ticket not used yet | Burned |
| Ticket halfway through | Its game login has an old `auth_at`, so it cannot be renewed, and its session is closed |
| Open game session | Closed, and `signed_out` in `profile.get` |
| Custom id `hub:<user>` | `beforeAuthenticateCustom` accepts only a ticket |
| Other reset links | Void |
| Server rolled back to an image without this module | Nothing in the code: change both keys (§11.2) |

**What is left**

| After a reset | How long |
|---|---|
| An old access token can still make calls that create no login (plaza, chat, pet shop, and `save.put` with a game token) in two cases: the server restarts, or Nakama was still handling a log-in with the old password, or a ticket, at the logout | until it expires, 2 h at most |
| A Duel session without an account | the same |

Before a reset, someone with an open hub session can still delete the account, as today (§4.10).

### 4.6 Limits

| Limit | Value | The player sees |
|---|---|---|
| `reset_request`, per calling user | 5 per hour | `rate_limited` |
| `reset_request`, per IP | 20 per hour | `rate_limited` |
| Mails per account | 3 per 30 min, counting mails that were sent and rows that can still be sent, without those whose link was used | Nothing. The answer stays the same |
| `reset_confirm`, per calling user / IP | 10 / 30 per 10 min | `rate_limited` |

- The first two and the last use `HubRealtimeRpc.allow` with `ctx.clientIp`. The mail limit is in SQL.
- 30 minutes is how long a link works. A row that ran out of tries or time without being sent does not count, so an outage of the mail service does not use up the limit. The owner's request is dropped only while links that work are in their mailbox or on their way. An hour would let an attacker lock the owner out of resets.

### 4.7 Passwords

`bad_password`: under 8 characters, **or over 72 bytes in UTF-8**. "Passwords are 8 to 72 characters. Accents and emoji count as more than one."

Nakama hashes at most 72 bytes. With more, `nk.linkEmail` reports success and stores no password, so nobody can log in again. One function in `identity.ts` holds the rule for `account.reset_confirm`, `account.claim`, `beforeAuthenticateEmail` (sign-up) and link email (§4.4, rule 3). The sign-up and reset pages check the same, and set no `maxlength`: with one, the browser cuts a pasted password without a word, and the next log-in fails. The log-in form has no upper limit. An account that is already stuck this way can use a reset, because a reset does not ask for an old password.

### 4.8 The mail worker

`scripts/mail-worker.mjs`, run by `deploy/systemd/metaverse-mail.service` **on the server**.

| | |
|---|---|
| Talks to | `http://127.0.0.1:7350` only. It refuses to start with any other address |
| Key | The HTTP key as Basic auth, never in the address, because addresses are logged |
| Loop | `account.mail_claim` every 10 s, and 1 s after a mail that went out. Send, `account.mail_done` |
| Settings | `PUBLIC_HUB_URL`, the HTTP key, the provider's key, in its own environment file. The provider's key never reaches Nakama |

Caddy answers 404 for the worker's RPCs on both hosts, so a leaked key is no use from outside:

```
(nakama_proxy) {
	handle /v2/rpc/account.mail_* {
		respond 404
	}
	# … the two handles of today
}
```

The RPCs also refuse any call that has a user, as `maint.*` does.

The provider is one file behind an interface:

```ts
// scripts/mail/provider.ts
export interface OutgoingMail {
  /** Mail row id. As an idempotency key only together with a hash of `text`: every try has a new link. */
  id: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
}
export type MailResult = { ok: true; providerId?: string } | { ok: false; retry: boolean; error: string };
export interface EmailProvider {
  readonly name: string;
  send(mail: OutgoingMail): Promise<MailResult>;
}
```

`hub-identity` ships two: `log` prints the mail for development, `memory` is for tests. The worker refuses `log` when `PUBLIC_HUB_URL` is not a local address. The owner's provider is a third file later.

### 4.9 While reset is off

Reset is available when flag `password_reset_email` is on for the caller **and** the worker asked for mail in the last 5 minutes. The flag is off until the owner has chosen a provider.

| Place | Available | Not available, or the status call failed |
|---|---|---|
| "Forgot password?" | Opens the form | "Password reset by email is not available yet." |
| Hint under the email field | "Used only to reset your password." | "Saved for password reset, which is not available yet. Keep your password safe." |

The new hint ships in Phase 2 even without a provider. While it is not available, `reset_request` answers `reset_unavailable`. `reset_confirm` does not look at the flag: the link may be opened on another device than the one that asked. After the flag is turned off, links already mailed work until they run out, 30 minutes at most.

### 4.10 Deleting an account

`hub-identity` owns this. Today a hub login can delete its account with `DELETE /v2/account`. Nakama then removes its own rows, and every `game.*` row stays. No page of ours has a button for it, and this release adds none.

| Step | Who | What |
|---|---|---|
| 1 | `beforeDeleteAccount` | `hubLoginOnly` with `login_ok`, as today and §4.4. Then it writes a row in `game.account_erase`. Nothing is deleted yet, because Nakama can still fail |
| 2 | Nakama | Deletes the account with its own rows, and ends every login and socket |
| 3 | `afterDeleteAccount`, new | `HubChecks.erase(nk, userId)`, `HubParty.erase(nk, userId)`, `HubInventory.erase(nk, userId)`, `FighterRanked.erase(nk, userId)`, then `game.account_erase_run` (§8). The last one also sets `erased_at` in the row of step 1 |
| 4 | The hourly run, a day later | Step 3 once more, and then the row goes. A Coop battle that is still running while the account is deleted saves its players' names again |

- After a rollback to an older release only the function is left. A release from before 0091 does not call it: there the rows stay until a newer one runs and the missing notes are written (`deploy/README.md`, Backups). For later ones, 0092, 0093 and 0096 each replace `game.account_erase_run` with the body before and one line more: `DELETE FROM game.loadout …`, `PERFORM game.social_erase(p_user);` right after the `portal:` lock, and `DELETE FROM game.fighter_rating …` before `ranked_score`. `inventory_migration.test.ts` compares the bodies, and `identity_erase.test.ts` runs the function alone. A later area with a player's id in a table does the same.
- Every part of step 3 can run twice. Nakama drops an error of an after-hook, so the hook logs it and the row of step 1 stays as it was. Once an hour `portal.enter` runs step 3 for rows older than a minute that have no `erased_at`, and step 4 for those with one older than a day. It is claimed through `game.maint_sweep` (name `account_erase`), the way `sweepExpiredTickets` does it. A row whose account still exists after a day is dropped: that deletion never happened.
- `game.login_ok` is false for an account that is gone. So an old access token that outlives a server restart opens no session, ticket or code for it.

**What goes and what stays: the default. For the owner to confirm.**

| | Tables |
|---|---|
| **Deleted by Nakama** | `users` (name, email, password), `user_device`, `user_edge` (friends, requests and blocks, both ways), `notification`, `message` (their chat lines), and `storage` rows the player owns: cloud saves, pets, the plaza look, The People's Bitcoin character |
| **Deleted: who the person is** | `account_identity`, `progress_import`, `account_mail`, `recovery_code` |
| **Deleted: logins and limits** | `auth_ticket`, `portal_attempt`, `play_lease`, `godmode_user`, `chat_mute` where they are muted, `fault_arm` (only tests fill it) |
| **Deleted: items and look** | `item_owned`, `item_owned_pending`, `relic_claim_pending`; `loadout` (from 0092) |
| **Deleted: friends and parties** (from 0093) | `social_prefs`, `social_signed_out`, `friend_ask`, `party_member`, `party_invite`, `party_ask`, `party_seat` |
| **Deleted: boards** | `score_best`, `ranked_score`; `fighter_rating` (from 0096) |
| **Deleted: reports about the player** | `chat_report` where they are the `target` |
| **Deleted: rows of the server that name the player** | `storage`: `coop_verified_progress/<user>`, `sproto_sa_rl/sproto:sa:u:<user>`, and every `sproto_coop/ckpt:…` whose `names` has the player |
| **Kept, without the person** | `feedback`: the text of a bug report stays, `username` becomes "Deleted player", also where they stand in its history (`feedback_event.by_name`), `meta` is emptied, and the picture (`feedback_image`) is deleted. `chat_report` they wrote: `reporter` becomes null. `channel_id` is emptied in every report from a direct chat of theirs, because its id is made of both players' ids. `party` and `party_travel` stay for the other members: the next member leads, and no column names the player any more ([social-travel.md §6.7](social-travel.md#67-clean-up)). `result_check` (from 0094) stays for the other player, with `player_a` or `player_b` null ([result-checks.md](result-checks.md)) |
| **Kept: money** | `tickets_balance`, `tickets_ledger`, `verse_wallet`, `verse_ledger`, `verse_earned`, `exchange_tx`, `earn_window`, `idempotency`, `sproto_wager`, `shooter_wager`, `shooter_wager_active` |
| **Kept: history** | `game_session` (closed), `item_ledger`, `relic_claim`, `game_beaten`, `win_record`, `fighter_duel` (from 0095), `sproto_pvp_result`, `coop_eligibility`, `coop_receipt`, `chat_mute.by` (they muted someone), `server_flags.allowlist` (an operator puts ids there by hand, and the server never writes that table), and the other `shooter_*` tables of the closed game |

- **Why money and history stay.** The three ledgers refuse DELETE, and `audit.sql` compares them with the other rows: `relic_claim` must match `item_ledger`, for example. These rows hold the account id and nothing else about the person. After step 2 no table leads from that id to a name or an email.
- **Two lists read kept rows**: the plaza's champions (`hub_rpcs.ts`) and the Verse board (`verseBoard` in `rpcs.ts`). Both use `JOIN users` in place of `LEFT JOIN users`, so a deleted account is not shown.
- **What this does not reach:** the player's name in someone else's data (The People's Bitcoin friend and ignore lists; and for up to a day Nakama's notices about friends, which the hourly clean-up of [social-travel.md §6.7](social-travel.md#67-clean-up) deletes); their id, without a name, on the direct messages that others sent them (Nakama's `message`); what players typed themselves (`feedback.note`); progress in the browser of their device; database dumps, which are kept for `BACKUP_RETAIN_DAYS` (14), and copies on another host. After a dump is restored, the deletions made since then must be repeated: `deploy/README.md`, Backups. An account deleted in the Nakama console, or under an image from before this release, leaves no row for step 3; the same place has the query that finds them.
- **A new table with a player's id** goes into one row of this list, and its area deletes it. The `pg` test of §12 reads the columns from the database and fails for a table that is in no row.

## 5. Importing progress made before sign-in

Types: `packages/hub-sdk/src/progressImport.ts`; `import` and `importOffer()` in `src/progress.ts`; `importStatus` and `recordImport` in `src/types.ts`.

### 5.1 When the game may ask

`importOffer()` gives null, and stores nothing, unless **all** of these hold:

- the game supplies `import`
- the hub has `import.v1`, and this visit is `verified` (§2.3)
- the account is not a guest
- this visit's cloud save was read: `sync()` is `synced`. Otherwise the account looks empty, and a device could write over it
- the account has no `imported` for this game
- this device's progress was not added to another account, and this player did not say "Not mine" here
- `from()` gives something, and the result fits into a cloud save (`encodeSave`)

**Pass the SDK itself to `attach()`.** A wrapper around it must also pass on `importStatus` and `recordImport`; without them the question never appears. With `getSession` the store also notices that another player than `playerId` is signed in on the page, and saves nothing more until the game moves it on. Without it the store cannot tell, and the game has to keep the two apart itself. Since 0.17.1 such a store also stops when the SDK has refused it something because another player is on the way (§3.5), and stays stopped until the next `attach`. When the game supplies `import` and one of the two is missing, the store writes one warning to the console.

### 5.2 The question

> Add progress from this device to **kenji**? 3 levels, 12 dogs. You can do this once for each game. If you choose Not mine, we will not ask again on this device.

| Button | `IMPORT_TEXT` | Does |
|---|---|---|
| "Add it" | `accept` | `offer.accept()` |
| "Not mine" | `decline` | `offer.decline()` |
| "Ask me later" | `later` | Only closes the question. Nothing is stored, and it comes back next visit |

**The question ignores input for its first half second.** It opens without being asked for, and its answer cannot be undone, so a key or a tap that was meant for the game must not answer it.

After "Add it" the game shows `IMPORT_TEXT[await offer.accept()]`:

| Answer | Text |
|---|---|
| `imported` | "Added to your account." |
| `pending` | "Added on this device. The hub does not have all of it yet. The game tries again by itself." |
| `failed` | "Nothing was added. Try again later." |

The words are the same in every game. The game draws the question, and puts it on the page as text, never as HTML: a player chose the account name. The SDK owns the rules. The account name is there because the computer may be shared.

### 5.3 "Add it"

| # | `accept()` | If it stops here |
|---|---|---|
| 1 | Reads the cloud save, the device copy and the `imported-by` mark as they are **now**, not as they were when the question opened, and runs `from()` on them. No cloud save to read, the device copy went to another account meanwhile, or it is gone or cannot be read: `'failed'` | nothing changed |
| 2 | Checks the size. Too large: `'failed'` | nothing changed |
| 3 | Marks the device copy as added to this account, so that no other account is offered it. The browser cannot store that: `'failed'` | next visit asks again |
| 4 | Writes the result to the cloud. Another device was quicker: again from step 1, with its save. Refused: takes the mark back, unless the account's copy here has it all by now (another tab added it), `'failed'`. No answer: keeps the result in the account's copy on this device, `'pending'`. If the game has moved the store on during this step, it is `'pending'` too, but nothing is kept here: the question comes back if the hub has not got it | next visit asks again, or records it without asking if the hub has it. After "no answer": sends it and records it, without asking |
| 5 | Writes the result into the account's copy on this device, and runs `from()` once more with both copies as they are now. Not null, or the player played on meanwhile: `'pending'` | next visit asks again if something is missing, else records it |
| 6 | `account.import_decide {decision: 'imported'}`, then `'imported'` | `'pending'`; next visit sees there is nothing to add and records it, without asking |

`accept()` asks the hub first and can take a few seconds, so the game shows that something is happening. After `'failed'` nothing was added, and the player may press again. Doing it twice changes nothing. **The device copy is never changed or deleted.**

The size is checked before anything is sent, so a refused import never gets into the account's copy on the device: every later save would carry it and fail. One case is left. When the write gets no answer, the result stays in that copy, and the next save merges it with what the cloud has by then. If another device has added much meanwhile, both together can be too large: `save_too_large`, and `sync()` is `error`. Two devices of one account that were both offline can still have more together than fits; that is a matter of `toCloud`, with or without an import.

### 5.4 What is stored where

| Where | Key | Holds |
|---|---|---|
| Hub, `game.progress_import` | user, game | `imported`. No other value exists in the types, the RPCs, the table or the mock |
| Device, `localStorage` | `<key>:imported-by` | the player id that took this device's progress |
| Device, `localStorage` | `<key>:not-mine` | the last 50 player ids that said "Not mine" |

`<key>` is the progress store's key. "Not mine" stays on the device, so the player's real progress on another device can still be offered.

### 5.5 What a game must not import

Anyone can edit what is on their device. Leave out everything that is worth something to others, or that a game or the hub pays for later:

- Tickets, Verse, Relics, items, pets, equipment
- currency, bank, XP and characters
- board times and wins, and anything that would be posted as one
- "already paid" and "claimed" marks, in both directions. A saved field that is progress and also means "already paid" is such a mark: leave it out
- unlocks that help in PvP or a wager

Story progress, cosmetic medals and personal bests that are never posted are fine. A forged one fools only its owner, and a game session can already write any save it likes.

Import calls no reward method: no `reportEvent`, `earnTickets` or `submitScore`. After an import a game may send its Reported goal, as for any finished goal. That can only give an account-bound look or pet ([items-rewards.md](items-rewards.md)).

### 5.6 What each game does

**`merge` is not safe here.** NOBU's `mergeProgress` lets the copy with the higher `playthrough` replace the other one's story. A device where New Game was pressed twice would wipe the levels beaten on the account.

| Game | Import |
|---|---|
| NOBU | Story, levels, dogs, bones, medals, personal best times. `playthrough` and `gauntlets[*].firstPaid` come from the account. Every trial's `pid` becomes null, so no old time is posted. Left out: wallet, lives, gear, score queue |
| The People's Bitcoin | **Nothing.** The offline save is a whole world with bank and Tickets, and the online character is written by the server. It says: "Your offline game stays on this device. Your online character has its own progress." |
| Each other game | Sorts its own fields by §5.5 in Phase 3, and supplies `import` or states that there is none |

NOBU's function, to start from:

```js
from(device, account) {
  const d = normalizeProgress(structuredClone(device));
  d.playthrough = account.playthrough;
  for (const set of [d.trials, d.trialsClassic]) for (const row of Object.values(set)) row.pid = null;
  for (const [id, row] of Object.entries(d.gauntlets)) row.firstPaid = account.gauntlets[id]?.firstPaid === true;
  const next = mergeProgress(account, d);
  return canonical(next) === canonical(account) ? null : next; // canonical: JSON with sorted keys
}
```

It leaves two choices to each game:

- **Two equal times:** keep the account's row. Otherwise the player named in that row changes, although nothing got better.
- **What is worth a question:** marks for an intro or a tutorial alone are not. Give null when nothing else would come over.

Each game tests over many generated saves, unequal playthroughs included:

1. everything the account had is still there
2. nothing from §5.5 came across
3. a second run on the result gives null

The SDK cannot check the first two.

## 6. The 18+ answer

`account.mature_set` stores when the player said yes, for guests too. It is the player's word, not an age check. Answers stored in browsers are not copied, because browsers are shared: each account is asked once more. `mature` per game comes from the registry.

| Who reads it | Does |
|---|---|
| Plaza and sign-in card | Ask when `matureOk` is false and the game is `mature`, then store the answer |
| `portal.enter` | Refuses a `mature` game with `mature_required` while flag `portal_mature_gate` is on. For a party trip it always refuses ([social-travel.md](social-travel.md)) |
| The People's Bitcoin, opened directly | Asks itself. Signed in: stored on the account. Otherwise: per browser |
| Inventory | Hides `mature` items while `matureOk` is false ([items-rewards.md](items-rewards.md)) |

In the plaza, a yes counts as soon as it is stored, also when the ticket then fails. A recovery code brings another player to the page, so the answer is unknown again until their profile is read.

`portal_mature_gate` stays off until the new plaza is live. An old plaza page does not know the answer `mature_required`, so its players could not open the game.

## 7. RPCs

New file `server/modules/src/identity.ts`, namespace `HubIdentity`. Bodies are JSON. A refusal is `{ "error": "<code>", "message": "…" }`. Every RPC can also answer `unauthorized` and `bad_json`. None of them is ever queued.

| RPC | Caller | Request | Answer | Errors |
|---|---|---|---|---|
| `account.reset_status` | any login | `{}` | `{ available: boolean }` | |
| `account.reset_request` | hub | `{ identifier: string }` | `{ accepted: true }` | `not_hub_session`, `bad_identifier`, `rate_limited`, `reset_unavailable` |
| `account.reset_confirm` | hub | `{ token: string, password: string }` | `{ reset: true, username: string }` | `not_hub_session`, `rate_limited`, `bad_password`, `reset_invalid`, `reset_failed` |
| `account.sign_out` | hub | `{}` | `{ ok: true }` | `not_hub_session` |
| `account.mature_set` | hub, or a game that is `mature` | `{ ok: boolean }` | `{ matureOk: boolean }` | `wrong_scope` |
| `account.import_get` | game | `{}` | `{ decision: "imported" \| null, name: string }` | `not_game_session`, `sign_in_required` |
| `account.import_decide` | game | `{ decision: "imported" }` | `{ decision: "imported", first: boolean }` | `not_game_session`, `sign_in_required`, `bad_decision` |
| `account.mail_claim` | the worker | `{}` | `{ mail: null \| { id, kind: "password_reset", to, username, token, expiresAt } }` | |
| `account.mail_done` | the worker | `{ id, ok: boolean, retry?: boolean, error?: string }` | `{ ok: true }` | `not_found` |

- `identifier` is trimmed and lowercased before anything else. Phones like to start with a capital. `bad_identifier` is about its shape only: an email up to 254 characters, or a username of 3 to 20 letters, digits, `_` or `-`.
- `reset_unavailable` depends on the service, never on the account.
- `sign_in_required`: the player is a guest.
- `import_*` takes the game from the token, never from the body. The first answer stays. A repeat gets it again with `first: false`.
- `expiresAt` is epoch ms.
- `mail_done` with `ok: false, retry: true` leaves the row claimed, so the next try is 2 minutes later. Without `retry` the row is `failed`. After 3 tries, or 15 minutes, or once its link has been used, a row is not tried again. Each try makes a new token, and the link of an earlier try stops working.

**Additions to what exists**

| Where | Addition |
|---|---|
| `profile.get`, every login | `account: { name: string \| null, guest: boolean, matureOk: boolean }`. `name` is null for a guest |
| `profile.get`, game login | `session: { state: "open" \| "expired" \| "superseded" \| "signed_out" \| "closed", leaseUntil: number }`, epoch ms (§3.2) |
| `profile.get` | `features` ([registry-sdk-touch.md §3.1](registry-sdk-touch.md)). This area adds `identity.v1` and `import.v1`, without a flag |
| `portal.enter` | `mature_required`; `unauthorized` for a login from before a reset |
| `account.claim`, sign-up | the password rule (§4.7) |
| Link email, unlink email, link device | `account_claimed` for an account with an email |

If the read behind `account` and `session` fails, `profile.get` leaves both out and logs it. The rest of the profile still works.

**Typings to add to `nakama.d.ts`.** All exist in Nakama 3.41:

| | |
|---|---|
| On the context | `userSessionExp?: number`, epoch seconds |
| On `nk` | `sessionLogout(userId, token?, refreshToken?)`, `sessionDisconnect(sessionId, reason?)`, `streamUserList(stream, includeHidden?, includeNotHidden?)`, `base64UrlDecode(text, padding?)`, `binaryToString(data)`, `secureRandomBytes(count)`, `base16Encode(data)` |
| On the initializer | `registerAfterDeleteAccount(fn)` |

## 8. SQL: migration 0091 `hub-identity`

Additive. It runs after 0090, which creates `game.game_ref`. This SQL was run on Postgres 16.8, twice in a row, on top of every migration up to 0090.

```sql
-- As in 0090: a start that cannot get a lock within 10 s fails and changes nothing.
SET LOCAL lock_timeout = '10s';

CREATE TABLE IF NOT EXISTS game.account_identity (
  user_id uuid PRIMARY KEY,
  mature_ok_at timestamptz,
  verified_email text,
  email_verified_at timestamptz,
  sessions_valid_after timestamptz,
  games_signed_out_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS game.progress_import (
  user_id uuid NOT NULL,
  game_id text NOT NULL REFERENCES game.game_ref (id),
  decision text NOT NULL CHECK (decision = 'imported'),
  decided_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, game_id)
);

-- One row is one request, one mail and at most one working link.
CREATE TABLE IF NOT EXISTS game.account_mail (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind = 'password_reset'),
  user_id uuid,              -- null: no such account, or over the limit. Written anyway, so both cases do the same work
  email text,
  state text NOT NULL CHECK (state IN ('queued', 'claimed', 'sent', 'failed', 'void')),
  attempts integer NOT NULL DEFAULT 0,
  claimed_until timestamptz,
  token_hash bytea UNIQUE,
  token_expires_at timestamptz,
  token_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((user_id IS NULL) = (email IS NULL))
);
CREATE INDEX IF NOT EXISTS account_mail_due ON game.account_mail (created_at) WHERE state IN ('queued', 'claimed');
CREATE INDEX IF NOT EXISTS account_mail_user ON game.account_mail (user_id, created_at);

-- §4.10: deletions that were asked for, until the second clean-up.
CREATE TABLE IF NOT EXISTS game.account_erase (
  user_id uuid PRIMARY KEY,
  asked_at timestamptz NOT NULL DEFAULT now(),
  erased_at timestamptz       -- the first clean-up. A second one follows a day later and removes this row
);
INSERT INTO game.maint_sweep (name, ran_at) VALUES ('account_erase', now()) ON CONFLICT (name) DO NOTHING;

INSERT INTO game.server_flags (key, state) VALUES
  ('password_reset_email', 'off'), ('portal_mature_gate', 'off')
ON CONFLICT (key) DO NOTHING;

-- p_login_at: epoch second at which the login started. NULL is refused once there is a cutoff.
-- False too for an account that no longer exists.
CREATE OR REPLACE FUNCTION game.login_ok(p_user uuid, p_login_at bigint)
RETURNS boolean LANGUAGE sql STABLE AS $fn$
  SELECT EXISTS (SELECT 1 FROM users WHERE id = p_user) AND NOT EXISTS (
    SELECT 1 FROM game.account_identity
    WHERE user_id = p_user AND sessions_valid_after IS NOT NULL
      AND (p_login_at IS NULL OR p_login_at < extract(epoch FROM sessions_valid_after))
  )
$fn$;

CREATE OR REPLACE FUNCTION game.account_revoke(p_user uuid)
RETURNS void LANGUAGE plpgsql AS $fn$
DECLARE
  v_now timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('portal:' || p_user::text, 0));
  v_now := clock_timestamp();  -- after the lock: now() is when the transaction began
  INSERT INTO game.account_identity AS i
    (user_id, verified_email, email_verified_at, sessions_valid_after, games_signed_out_at)
  VALUES (p_user, (SELECT email FROM users WHERE id = p_user), v_now, date_trunc('second', v_now) + interval '1 second', v_now)
  ON CONFLICT (user_id) DO UPDATE SET
    verified_email = EXCLUDED.verified_email,
    email_verified_at = EXCLUDED.email_verified_at,
    sessions_valid_after = EXCLUDED.sessions_valid_after,
    games_signed_out_at = EXCLUDED.games_signed_out_at,
    updated_at = v_now;
  DELETE FROM game.recovery_code WHERE user_id = p_user;
  UPDATE game.game_session SET state = 'closed' WHERE user_id = p_user AND state = 'open';
  UPDATE game.auth_ticket SET used_at = v_now WHERE user_id = p_user AND used_at IS NULL;
  UPDATE game.account_mail SET state = 'void'
  WHERE user_id = p_user AND token_used_at IS NULL AND created_at > now() - interval '1 day';
END;
$fn$;

CREATE OR REPLACE FUNCTION game.account_sign_out(p_user uuid)
RETURNS void LANGUAGE plpgsql AS $fn$
DECLARE
  v_now timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('portal:' || p_user::text, 0));
  v_now := clock_timestamp();
  INSERT INTO game.account_identity (user_id, games_signed_out_at) VALUES (p_user, v_now)
  ON CONFLICT (user_id) DO UPDATE SET games_signed_out_at = v_now, updated_at = v_now;
  UPDATE game.game_session SET state = 'closed' WHERE user_id = p_user AND state = 'open';
  UPDATE game.auth_ticket SET used_at = v_now WHERE user_id = p_user AND used_at IS NULL;
END;
$fn$;

-- Replaces the INSERT in portal.enter. False: the login is from before a reset, and the session just opened is closed.
CREATE OR REPLACE FUNCTION game.portal_ticket_store(
  p_ticket_hash text, p_user uuid, p_game text, p_session uuid,
  p_ranked boolean, p_exp double precision, p_login_at bigint
) RETURNS boolean LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('portal:' || p_user::text, 0));
  IF NOT game.login_ok(p_user, p_login_at) THEN
    UPDATE game.game_session SET state = 'closed' WHERE session_id = p_session AND state = 'open';
    RETURN false;
  END IF;
  INSERT INTO game.auth_ticket (ticket_hash, user_id, game_id, session_id, ranked, expires_at)
  VALUES (decode(p_ticket_hash, 'hex'), p_user, p_game, p_session, p_ranked, to_timestamp(p_exp));
  RETURN true;
END;
$fn$;

CREATE OR REPLACE FUNCTION game.recovery_create_checked(p_user uuid, p_hash text, p_login_at bigint)
RETURNS jsonb LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('portal:' || p_user::text, 0));
  IF NOT game.login_ok(p_user, p_login_at) THEN
    RETURN jsonb_build_object('error', 'unauthorized');
  END IF;
  RETURN game.recovery_create(p_user, p_hash);
END;
$fn$;

-- Moves the guest's device to the recovered account. The device comes as its SHA-256: a device id is a login,
-- and Nakama writes all arguments into its log when a query fails. False: a reset came after p_started_at, or the device is not the guest's any more.
CREATE OR REPLACE FUNCTION game.recovery_move_device(p_original uuid, p_guest uuid, p_device_hash text, p_started_at bigint)
RETURNS boolean LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('portal:' || p_original::text, 0));
  IF NOT game.login_ok(p_original, p_started_at) THEN RETURN false; END IF;
  UPDATE user_device SET user_id = p_original
  WHERE user_id = p_guest AND encode(sha256(convert_to(id, 'UTF8')), 'hex') = p_device_hash;
  RETURN FOUND;
END;
$fn$;

-- p_identifier is already trimmed, lowercased and checked for shape. With '@' it is an email, else a username:
-- a device guest can give itself any username, somebody's email included.
CREATE OR REPLACE FUNCTION game.account_reset_request(p_id uuid, p_identifier text)
RETURNS void LANGUAGE plpgsql AS $fn$
DECLARE
  v_user uuid;
  v_email text;
  v_recent integer;
BEGIN
  -- Two queries, not one with a CASE: that one reads the whole table, and its time tells how old an account is.
  IF position('@' IN p_identifier) > 0 THEN
    SELECT id, email INTO v_user, v_email FROM users
    WHERE email = p_identifier AND disable_time = '1970-01-01 00:00:00+00';
  ELSE
    SELECT id, email INTO v_user, v_email FROM users
    WHERE username = p_identifier AND COALESCE(email, '') <> '' AND disable_time = '1970-01-01 00:00:00+00';
  END IF;
  -- The lock and the count also without an account, so that quick requests wait for each other in both cases.
  PERFORM pg_advisory_xact_lock(hashtextextended('account-mail:' || COALESCE(v_user::text, p_identifier), 0));
  -- Sent, or account_mail_claim may still send it. A link that was used is no help any more, so it does not count.
  SELECT count(*) INTO v_recent FROM game.account_mail
  WHERE user_id = v_user AND token_used_at IS NULL AND created_at > now() - interval '30 minutes'
    AND (state = 'sent' OR (state IN ('queued', 'claimed')
      AND created_at > now() - interval '15 minutes' AND (attempts < 3 OR claimed_until > now())));
  IF v_recent >= 3 THEN
    v_user := NULL;
    v_email := NULL;
  END IF;
  INSERT INTO game.account_mail (id, kind, user_id, email, state)
  VALUES (p_id, 'password_reset', v_user, v_email, CASE WHEN v_user IS NULL THEN 'void' ELSE 'queued' END);
END;
$fn$;

-- Also the worker's heartbeat, whether or not there is mail.
CREATE OR REPLACE FUNCTION game.account_mail_claim(p_token_hash text)
RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_row game.account_mail%ROWTYPE;
  v_username text;
BEGIN
  INSERT INTO game.maint_sweep (name, ran_at) VALUES ('account_mail', now())
  ON CONFLICT (name) DO UPDATE SET ran_at = now();
  DELETE FROM game.account_mail WHERE created_at < now() - interval '1 day';
  SELECT * INTO v_row FROM game.account_mail
  WHERE (state = 'queued' OR (state = 'claimed' AND claimed_until < now()))
    AND attempts < 3 AND token_used_at IS NULL AND created_at > now() - interval '15 minutes'
  ORDER BY created_at
  LIMIT 1
  FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('mail', NULL);
  END IF;
  UPDATE game.account_mail SET
    state = 'claimed', attempts = attempts + 1, claimed_until = now() + interval '2 minutes',
    token_hash = decode(p_token_hash, 'hex'), token_expires_at = now() + interval '30 minutes'
  WHERE id = v_row.id;
  SELECT username INTO v_username FROM users WHERE id = v_row.user_id;
  RETURN jsonb_build_object('mail', jsonb_build_object(
    'id', v_row.id, 'kind', v_row.kind, 'to', v_row.email, 'username', v_username,
    'expiresAt', floor(extract(epoch FROM now() + interval '30 minutes') * 1000)::bigint));
END;
$fn$;

-- Step 1 of account.reset_confirm. The lock comes before the row, or two links of one account could deadlock.
CREATE OR REPLACE FUNCTION game.account_reset_consume(p_token_hash text)
RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_user uuid;
  v_email text;
  v_username text;
BEGIN
  SELECT user_id INTO v_user FROM game.account_mail WHERE token_hash = decode(p_token_hash, 'hex');
  IF v_user IS NULL THEN
    RETURN jsonb_build_object('error', 'reset_invalid');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('portal:' || v_user::text, 0));
  UPDATE game.account_mail m SET token_used_at = now()
  FROM users u
  WHERE m.token_hash = decode(p_token_hash, 'hex')
    AND m.state <> 'void' AND m.token_used_at IS NULL AND m.token_expires_at > now()
    AND u.id = m.user_id AND u.email = m.email AND u.disable_time = '1970-01-01 00:00:00+00'
  RETURNING m.email, u.username INTO v_email, v_username;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'reset_invalid');
  END IF;
  PERFORM game.account_revoke(v_user);
  RETURN jsonb_build_object('userId', v_user, 'email', v_email, 'username', v_username);
END;
$fn$;

-- What profile.get adds. 'session' is null when there is no such row; the RPC then leaves it out.
CREATE OR REPLACE FUNCTION game.account_view(p_user uuid, p_session uuid)
RETURNS jsonb LANGUAGE sql STABLE AS $fn$
  SELECT jsonb_build_object(
    'account', jsonb_build_object(
      'name', CASE WHEN COALESCE(u.email, '') = '' THEN NULL ELSE u.username END,
      'guest', COALESCE(u.email, '') = '',
      'matureOk', i.mature_ok_at IS NOT NULL),
    'session', (
      SELECT jsonb_build_object(
        'state', CASE
          WHEN s.state = 'open' AND s.lease_until > now() THEN 'open'
          WHEN i.games_signed_out_at IS NOT NULL AND s.opened_at <= i.games_signed_out_at THEN 'signed_out'
          WHEN s.lease_until <= now() THEN 'expired'
          WHEN EXISTS (SELECT 1 FROM game.game_session o WHERE o.user_id = u.id AND o.state = 'open') THEN 'superseded'
          ELSE 'closed' END,
        'leaseUntil', floor(extract(epoch FROM s.lease_until) * 1000)::bigint)
      FROM game.game_session s WHERE s.session_id = p_session AND s.user_id = u.id))
  FROM users u LEFT JOIN game.account_identity i ON i.user_id = u.id
  WHERE u.id = p_user
$fn$;

-- §4.10. Only once Nakama has deleted the account. A second run changes nothing. False: the account still exists.
CREATE OR REPLACE FUNCTION game.account_erase_run(p_user uuid)
RETURNS boolean LANGUAGE plpgsql AS $fn$
BEGIN
  IF EXISTS (SELECT 1 FROM users WHERE id = p_user) THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('portal:' || p_user::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('event:' || p_user::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('economy:' || p_user::text, 0));
  UPDATE game.game_session SET state = 'closed' WHERE user_id = p_user AND state = 'open';
  DELETE FROM game.account_identity WHERE user_id = p_user;
  DELETE FROM game.progress_import WHERE user_id = p_user;
  DELETE FROM game.account_mail WHERE user_id = p_user;
  DELETE FROM game.recovery_code WHERE user_id = p_user;
  DELETE FROM game.auth_ticket WHERE user_id = p_user;
  DELETE FROM game.portal_attempt WHERE user_id = p_user;
  DELETE FROM game.play_lease WHERE user_id = p_user;
  DELETE FROM game.godmode_user WHERE user_id = p_user;
  DELETE FROM game.fault_arm WHERE user_id = p_user;
  DELETE FROM game.chat_mute WHERE user_id = p_user;
  DELETE FROM game.item_owned WHERE user_id = p_user;
  DELETE FROM game.item_owned_pending WHERE user_id = p_user;
  DELETE FROM game.relic_claim_pending WHERE user_id = p_user;
  DELETE FROM game.score_best WHERE user_id = p_user;
  DELETE FROM game.ranked_score WHERE user_id = p_user;
  DELETE FROM game.chat_report WHERE target = p_user;
  -- The channel of a direct chat is made of both players' ids, also in a report about the other one.
  UPDATE game.chat_report SET reporter = NULLIF(reporter, p_user),
    channel_id = CASE WHEN strpos(channel_id, p_user::text) > 0 THEN '' ELSE channel_id END
  WHERE reporter = p_user OR strpos(channel_id, p_user::text) > 0;
  DELETE FROM game.feedback_image WHERE feedback_id IN (SELECT id FROM game.feedback WHERE user_id = p_user);
  -- The history of a report has no id, only the name it was sent under. So before that name goes.
  UPDATE game.feedback_event e SET by_name = 'Deleted player' FROM game.feedback f
  WHERE f.id = e.feedback_id AND f.user_id = p_user AND e.by_name = f.username;
  UPDATE game.feedback SET username = 'Deleted player', meta = '{}'::jsonb, has_image = false WHERE user_id = p_user;
  -- Rows of the server, not of the player: Nakama leaves them.
  DELETE FROM storage WHERE user_id = '00000000-0000-0000-0000-000000000000'
    AND ((collection = 'coop_verified_progress' AND key = p_user::text)
      OR (collection = 'sproto_sa_rl' AND key = 'sproto:sa:u:' || p_user::text)
      OR (collection = 'sproto_coop' AND key LIKE 'ckpt:%' AND jsonb_exists(value->'names', p_user::text)));
  -- Once more in a day: a Coop battle that is still running saves the names of its players again.
  DELETE FROM game.account_erase WHERE user_id = p_user AND erased_at < now() - interval '1 day';
  IF NOT FOUND THEN
    INSERT INTO game.account_erase AS e (user_id, erased_at) VALUES (p_user, now())
    ON CONFLICT (user_id) DO UPDATE SET erased_at = COALESCE(e.erased_at, now());
  END IF;
  RETURN true;
END;
$fn$;

SET LOCAL lock_timeout = DEFAULT;
```

- `account.mail_done` is one `UPDATE` of a `claimed` row: `sent`, `failed`, or unchanged for a retry.
- `account.mature_set` is one upsert of `mature_ok_at`. A repeated yes keeps the first time. A no clears it.
- `account.import_decide` is `INSERT … ON CONFLICT DO NOTHING`. `first` is true when a row was written.
- **Lock order:** `portal:<user>` first, then `event:`, then `economy:`, then rows. Nothing that already holds a row or the `event:` or `economy:` lock may ask for `portal:`. Party travel takes `portal:` first as well.
- The heartbeat row needs no seed. Until the worker has run once, reset is not available.

## 9. The mock

`src/mock/identity.ts`, an area of `createMockHub()` ([registry-sdk-touch.md §5](registry-sdk-touch.md)).

| Topic | The mock |
|---|---|
| `profile.get` | adds `account` and `session` with the states of §3.2, on the mock's clock |
| `identity.v1` | `account.sign_out`, `account.mature_set`, and the three `account.reset_*` |
| `import.v1` | `account.import_get`, `account.import_decide`. Only `imported` exists |
| Sign-in | `hub.signIn(url, { player?, cancel?, graphics? })` plays the hub's card and gives the fragment to come back with. With `graphics: 'low'` it has `g=low` (§2.1), as `hub.enter(game, { graphics: 'low' })` |
| Reset | As a hub with the flag off: `reset_status` answers `{ available: false }`, `reset_request` answers `reset_unavailable`, `reset_confirm` answers `reset_invalid`. The reset page is tested with the `memory` provider |
| Sign-out | closes the session, sets the stamp, burns tickets. `atLoad`: `await hub.plaza().rpc('account.sign_out')`, then `createHubSdk(page.reload().env)` |
| `portal_mature_gate` | off, as at release |

Samples in `packages/hub-sdk/contract/identity.json`, at least:

- `profile.get`: a named account, a guest, a fresh game session
- `profile.get` after `account.sign_out` from the hub: `signed_out`
- `profile.get` after the player opened another game: `superseded`
- `account.mature_set`: yes, no, and from a game that is not `mature`: `wrong_scope`
- `account.import_get`: before and after `import_decide`, and as a guest: `sign_in_required`
- `account.import_decide`: first, repeated, `declined`: `bad_decision`
- a game that calls `account.sign_out` or `account.reset_request`: `not_hub_session`
- `account.reset_status` with the flag off

## 10. Abuse cases

| Attempt | What must happen |
|---|---|
| `#signin=https://evil.example`, or an unknown id | The normal plaza. No ticket |
| A link `#signin=nobu&state=<43 made-up characters>` | The player must tap. The game finds no record, removes the state and judges the ticket by §2.3 |
| Someone else's ticket in a link on another site | `refused`, `origin`. The ticket is not used |
| The same with a hidden referrer | Plays, the name is shown, no import (§2.7) |
| A ticket link posted on a page of another game | `verified: false`, no import |
| A ticket link pasted into a game's open page, then a reload | `verified: false`, no import |
| Used or expired ticket | Refused, as today |
| Reset for an account that does not exist | Same answer, one row written, no mail |
| Flooding a mailbox | 3 mails per 30 min |
| Blocking the owner's reset by asking first | Links that work are already in the owner's mailbox |
| Guessed or used token; two confirms at once | `reset_invalid`; exactly one works |
| The database leaks | Only peppered hashes of tokens |
| A login, socket or ticket from before a reset | §4.5 |
| Changing the password with a stolen session | `account_claimed` |
| Unlinking the email with a stolen session, then claiming the account as a guest's | `account_claimed`, both times |
| A guest that takes somebody's email as its username, to get their reset mail | The mail goes to the owner: an identifier with `@` is only ever an email |
| Refreshing all the time while the owner resets | Every token made before the logout is refused (§4.2, step 4) |
| Forged `Host` header | No effect: the link comes from the worker's setting |
| Leaked HTTP key, used from outside | 404 from Caddy |
| Edited device progress is imported | Changes only that player's own story. No Ticket, Relic, item or board row |
| "Add it" twice, or on two devices | Same result, one record |
| Second person on a shared device | Not offered what another account took |
| A game page calls a reset or sign-out RPC | `not_hub_session` |
| A game page says 18+ for the player | Only a `mature` game can, and only for its own player |

## 11. Old and new together

### 11.1 Versions

| Combination | Result |
|---|---|
| Games on 0.16.1, new hub | Works as today. They do not know `signed_out`: a game open during a hub sign-out goes on saving until its login ends |
| New game, older hub | No `account`, `session` or `features`. Endings are noticed when a call fails, as `closed`. If that call is a waiting row that `init` sends, the session is dropped (§3.1). No import question |
| New game, older plaza | `#signin=` is ignored. The player lands in the plaza and enters through the portal. The place they left is lost |
| Older plaza still open during the release | Works while `portal_mature_gate` is off |
| Game without `import` | Never asks |
| Logins from before the release, without `auth_at` | Work. A reset still ends them |

Order: server, SDK, games, plaza. Then the owner turns on `portal_mature_gate`. `password_reset_email` waits for a provider and does not hold up anything else.

### 11.2 Rolling the server back

The tables stay, and older images ignore them.

**If anyone has reset a password, change `NAKAMA_REFRESH_ENCRYPTION_KEY` and `NAKAMA_SESSION_ENCRYPTION_KEY` in the same rollback.** An older image has no check for old logins, so refresh tokens from before a reset would work again. Changing the keys signs everyone out. This goes into the rollback runbook.

## 12. Tests that prove it

| Where | Shows |
|---|---|
| `packages/hub-sdk/test/visit.test.ts` | Every row of §2.3 and §2.4. The default `hubUrl` on `play.<domain>` with the apex as referrer is `verified`. `?room=ABCD` and a fragment survive the trip, and so does `g=low`. 15 minutes. Blocked storage. A second call. Reload. Arcade's forward. A refused ticket written as `#t=`, `#%74=` and `#?t=`, and put back a second time, through `init` and `redeemTicket` |
| `packages/hub-sdk/test/session-state.test.ts` | Each reason. A network error is no ending. Saves go on after `expired`, `superseded` and `closed`, and stop after `signed_out`. A wrong device clock. A reward after the end arrives exactly once. The purchase that finds the ending leaves no row; one whose first answer was lost does. Caps and `too_soon` while sending. A game that sends a waiting key itself is paid once. An older hub, where `init`, a call or the timer finds the ending |
| `packages/hub-sdk/test/repeated-init.test.ts` | More than one `init` on a page: everything in §15.1 but the last row, which is in the next file. A progress store whose player leaves while they arrive, and one that got an object without `getSession`. Then walks of random logins, sign-outs, lost answers, rewards and equips for three players in one tab, half of them with logins that overlap. No reward is lost or paid twice, no item is named twice, the state fits the session, and nobody sees another player's look. `HUB_WALKS=2000` runs more of them |
| `packages/hub-sdk/test/progress-import.test.ts` | Each condition of §5.1. A stop after every step of §5.3. The device's copy emptied, or a part of it, while the question is open. Cloud read failed. Another device writes before or during the push, also when both together are too large. A second tab plays on. Two accounts with the question open. A page from the hub, another ticket in its address, then a reload. Another player's `init` on the same page. Shared device. "Not mine" on one device, asked on another. The words. The warning about a wrapper |
| `server/test/unit/identity_reset.test.ts` | Same answer for known, unknown and over the limit. Every error. The order of §4.2. A failure at each step. Passwords of 72 and 73 bytes, with emoji. Token parts of every length modulo 4. The 7200 constant against both config files |
| `server/test/unit/identity_import.test.ts`, `identity_mature.test.ts` | Game from the token. Guests. Both flag states |
| `server/test/pg/identity.test.ts` | Two confirms at once, with one link and with two. Expiry. Changed email. Claim and retry. A steady attacker and one request from the owner. Each state of §3.2. `portal_ticket_store` and `recovery_create_checked` against `account_revoke` in both orders. 0091 runs twice. **Deletion (§4.10):** an account with a row in every table is erased twice; the test finds every `uuid` column in schema `game` by itself, and only the tables of the "kept" rows may still have the id; no text or JSON has the name or the email; the other player's rows are untouched; `audit.sql` passes |
| `server/test/dup/identity.ts`, real Nakama | After a reset each row of §4.5 fails, **and again after a server restart**. A socket opened before. A log-in with the old password started before step 1 and answered after step 4. The new password works as soon as the answer is there. A normal `recovery.redeem` still works. Sign-out, then a game in the same browser. **Deletion:** `DELETE /v2/account` with an item, a Ticket and a friend, then the same email signs up again and starts at zero; the hook throws once, and the hourly run finishes the job; an account deleted while it stands in a world of The People's Bitcoin does not stop the others there from being saved |
| `server/test/unit/identity_world.test.ts` | The same when that world shuts down: it saves all characters in one write, which Postgres refuses as a whole |
| `server/test/dup/accounts.ts` | An import leaves Tickets, Relics, items and boards as they were |
| `apps/hub/test/signin.test.ts`, `reset.test.ts` | Each card. No plaza chunk in sign-in mode. Both texts of §4.9. Sign-out when the call fails or hangs. No answer to `reset_confirm`: the text of `reset_failed`, and the link is not sent again |
| `apps/hub/test/open-plaza.test.ts` | Each row of §3.7, a guest, a second login that ended, a plaza that opened offline. Other errors ask nothing. One page load, never two |
| `scripts/caddy-headers.test.mjs`, with a real Caddy in the `verify` job | 404 for `/v2/rpc/account.mail_claim` on both hosts |
| Each game | §5.6 |
| By hand | Safari and Chrome on a phone: there and back, the referrer, a tab the phone closed and restored |

**Attacks with a test of their own.** `pg` is `server/test/pg/identity.test.ts`, `dup` is `server/test/dup/identity.ts`.

| Attack | Test | What must happen |
|---|---|---|
| Unlink the email with a stolen hub session, then `account.claim` | `dup` | `account_claimed` twice. The owner's password still works. A guest can still link an email, and the owner can still delete the account |
| Unlink email held across a reset | `dup` | Sent before, during and after the reset, it is refused every time. The email and the new password are there afterwards |
| Device log-in between link and check in `recovery.redeem` | `pg`, `dup` | `recovery_move_device` against `account_revoke`, in both orders. Then log-ins with the device without a pause while a redeem and a reset run: none of them can enter a game, refresh or make a recovery code afterwards |
| Guest named like an email | `pg` | The mail goes to the owner's address, whichever of the two rows was written last |
| Token refreshed in the same second as the reset | `dup` | 12 resets against a client that refreshes all the time. Its last token is refused every time, without a restart |
| Request after a mail outage | `pg` | Three rows that used up their tries do not count, and neither do three whose link was used: the next request is `queued`. The fourth of four quick requests is still dropped |
| Used link claimed again | `pg` | The link was used and `mail_done` was lost: `account_mail_claim` does not give the row out again |
| Sign-out and entry waiting for one lock | `pg` | A third transaction holds `portal:`, then sign-out and `portal.enter` wait for it. The new session is `open` |

Tests that exist and must change:

- `auth_at` is added where session variables are compared exactly: three times in `server/test/dup/accounts.ts`, once in `server/test/dup/standalone.ts`.
- `server/test/dup/accounts.ts`, "a hub session still links and unlinks devices and email": unlinking the email is now `account_claimed`.

## 13. Files and owners

[phase-2-files.md](phase-2-files.md) names the one owner of every shared file. This session is `hub-identity`, with migration 0091.

| `hub-identity` | Files |
|---|---|
| New | `server/modules/src/identity.ts` with its migration, `scripts/mail-worker.mjs`, `scripts/mail/`, `deploy/systemd/metaverse-mail.service`, `apps/hub/src/signin.ts`, `apps/hub/src/signin.css`, `apps/hub/src/reset.ts`, `packages/hub-sdk/src/mock/identity.ts`, `packages/hub-sdk/contract/identity.json`, the tests of §12 |
| Changes | `packages/hub-sdk/src/types.ts`, `createHubSdk.ts` and `server/modules/src/main.ts`, which this session owns. `server/modules/src/features.ts`. `apps/hub/src/{auth,login,boot,travel}.ts`, the login part of `apps/hub/hub/index.html`, `packages/hub-sdk/src/{visit,sessionState,progressImport,progress,live,liveFeatures}.ts`, `nakama.d.ts`, `deploy/Caddyfile`, the rollback runbook |
| Small changes | `rpcs.ts`: `profile`, `portalEnter`, `recoveryCreate`, `recoveryRedeem`, `accountClaim`, the log-in and refresh hooks, and the existing `hubLoginOnly`, `beforeHubLoginChange` and `beforeLinkDevice` (§4.4), with their tests in `server/test/unit/login_link_scope.test.ts`; `verseBoard` (§4.10). `hub_rpcs.ts`: `champions` (§4.10). `games/sproto_standalone_auth.ts`: the login check |
| In a file of `hub-touch`, after it has merged | `apps/hub/src/core/shell.ts`: the 18+ question in `launch` and `travel` (§6), sign-out (§3.6), and a login that ended elsewhere (§3.7) |

**Phase 3, per game:**

1. Call `beginHubVisit(game, { hubUrl })` first, before anything reads the address, `hubVisitStarting()` included.
2. Show Sign in without a session or after its end, and Create account for a guest (`account.guest`) whose session is live. Both call `signIn()`.
3. Show the ended message (§3.5).
4. Supply `import` with its tests, or state that there is none.
5. Arcade also sends what is left in its own queue, then removes that queue, and changes `index.html` (§2.4). Duel reads `details.queued`.

## 14. What other areas may rely on

| Area | Relies on |
|---|---|
| Items | `matureOk` on the account; `game.account_identity.mature_ok_at` in SQL. Nothing reads a cloud save to grant anything |
| Friends and parties | `account.guest`. Hub sign-out and a reset close the session, so its `sid` is no longer open. Party travel goes through `portal.enter`, so it gets the login check, `mature_required` and `game.portal_ticket_store` |
| Any new table with a player's id | It is in one row of §4.10, and its area's `erase` deletes it, or the list says why it stays |
| Any new RPC that makes a login, ticket or code | It calls `HubIdentity.loginAt` and `game.login_ok`, and stores what it made under the `portal:` lock. It also gets a row in §4.5 |

## 15. Open points

Small things that were left for after the merge. None of them loses a purchase, a reward or an account.

| Where | What |
|---|---|
| `game.portal_ticket_store` | It checks the login, not yet that the game session is still open. A refusal for that needs an answer of its own, one the player can try again |
| `recovery.redeem` | Using up the code and moving the device are two steps, with `recovery_release` for the case between them. One SQL function would do both |
| Deleting an account | A Coop checkpoint that also names living players should stay for them. The worker should take first clean-ups before second ones. The README's query should also find accounts that only left Coop checkpoints or limits |
| A plaza page that the browser restores | When `event.persisted` is true and the remembered account is another one, the page should load again |
| Controller | "Back to <game>" does not react while a log-in is running. After a wrong password the focus should go back into the form |
| A sign-up whose answer is lost | The browser stores nothing. The player logs in with the new name and password |
| A sign-up that works while the log-in after it fails | The form, and a card before going back to a game, say that the account is there. The browser stores nothing of it, so after a reload no page says it again. The player logs in with the new name and password |
| A purchase pressed again while the browser's storage does not answer | When the row is from an earlier visit and the storage was silent from the start of this one, the page does not know of it, so a refusal carries no `details.queued`. When a deletion takes longer than 2 s, `details.queued: true` is said although the row is gone in the end |
| Two tabs of one game | A save that ends in one tab clears the "unsynced" mark for what the other tab has just played, so the other tab sends nothing when it closes. The next visit on this device sends it |
| Back twice during a sign-up from a game | The second press leaves the page at once, and the log-in after the sign-up may not be stored. The player logs in with the new name and password |

### 15.1 Known in SDK 0.17.0, repaired in 0.17.1

None of these lost a reward, a save or a session. A game that calls `init` once for each page load could meet only the last row and the ending below the table, and has nothing to change.

| When | SDK 0.17.0 | Since 0.17.1 |
|---|---|---|
| The page loaded after the sign-out (`atLoad`), and the game calls `init` again without a ticket, or with one that is refused or gets no answer | The state is `none`, and `exit()` does nothing any more | The state is `ended` as before, with its reason and `atLoad`, and `exit()` goes to the hub |
| The session has ended, and a later `init` opens no new one. A listener of `onSessionState` calls `exit()` when it hears of the ending again | The page goes to the hub, but `sessionState()` says `live` | What a listener does counts. The state stays `none`, and no timer goes on for the old session |
| Two `init` calls run at the same time and neither opens a session | When the session had ended, the state says `live`, and `supports()` says false, until the hub's next answer | Both put back what was known before the first of them |
| Two `init` calls run at the same time, and a waiting reward has brought an item | `newItems` can name it in both, in one or in neither | The newest of them names it, once. An item that only the older one has found is in the newer one's `items` too. Below the table is what happens when the newer one is refused or brings another player |
| `equipItem` is answered while a later `init` is on its way | `init().worn` can be absent, although the hub has sent the new look | `worn` is the newest look that the hub has confirmed, also when `init` gets no answer. When `init` gets no answer, it is absent in two cases, because nobody knows then: after a change that got no answer itself, or an error, and when the hub's answer to a change does not name an item of the look that is 18+, or that the SDK does not know |
| An `init` with another player's session is on its way (the browser's Back, §3.5) | `getInventory` and `equipItem` already ask for the other player's account. `submitScore` sends nothing and gives no error | They reject with `session_closed` and `details.arriving: true`, and so do `setMatureOk` and `recordImport`. Nothing is sent. `importStatus` answers null |
| A progress store is attached when the state becomes `live`, and that `init` is still on its way | The other player's progress shows as empty, with sync `error`, until the next save | The store waits for that `init`, with sync `syncing`, and then reads the cloud. When the player leaves or signs out before that, sync is `error`, and the progress stays on the device, marked as not saved, for their next visit |
| A hub without `identity.v1`: the session was closed, and then a ticket is refused | The reason changes from `closed` to `signed_out` | It stays `closed` |
| The device's copy of the progress is emptied between the question and "Add it" (§5.3) | `accept()` can answer `'imported'` with nothing added, and the question does not come again | `accept()` compares the copy with the one that the question was about. When something is gone that the account would have got, it answers `'failed'`, stores no answer, and the next question is about what is there then |

**A device clock that is hours off** no longer changes when a waiting reward that was `too_soon` goes out once more (§3.4). When the first look at the profile failed, the SDK asks the hub for its time.

**A waiting reward finds the session over, and the login is renewed on the way.** The state is now `ended` at once, as it always was without the renewal. In 0.17.0 it stayed `live` until another call was refused or the SDK asked the hub again, and the next waiting reward was sent for nothing. The login is renewed on the way when less than five minutes of it are left, and for every call when the device's clock is hours ahead. A game that calls `init` once for each page load can meet this on every hub. On one with `identity.v1` the session must have ended while the page was loading. On an older one `init` then answers without a session.

**Overlapping `init` calls, when the newer one is refused or brings another player.** An item that the older one has found is then in no `newItems`, until the same player calls `init` again on this page. In 0.17.0 the older one named it. The item is on the account and in `items` all the same. The older one cannot know whom the newer one brings, and it is not held up for that answer. When the other player's session opens before the older one is through, no call names the item, as in 0.17.0.

**What stays:**

| When | What happens | Why it stays |
|---|---|---|
| An `init` with another player's session is on its way | `rpc()`, `getLeaderboard` and the feedback window already ask with the new session | None of them changes what an account owns, and `rpc()` is also how a page asks for the new player. A game that saves something of its own through `rpc()` waits for `init` |
