# Upgrading a game from SDK 0.16.1 to 0.17.0, 0.17.1, 0.17.2 or 0.17.3

For the session that upgrades one game. Each game changes over on its own, in its own pull request. Until then 0.16.1 keeps working on the new hub, and games on both versions share their waiting rewards without paying one twice.

**In short:** copy the SDK in, update what the game pins, look at one kind of call. Two places in game code change **before** the upgrade: NOBU's Ticket carry and the exchange in The People's Bitcoin (§2). Both were on the games' `main` on 2026-12-24. One test of The People's Bitcoin changes with the upgrade. Everything new is optional and can come in later pull requests.

**Is the game's code for 0.17.0 already on its `main`,** and only the SDK missing? (Every game but Sproto Open World has such code, on `main` or on a branch; the table names a file to look for.) Then the upgrade is one small pull request: §1, the pins in §2, [the table for these games](#the-code-is-already-there) and §6. Only Sproto Racer has to change a line of game code in it.

The upgrade was tried on a copy of each game's `main` on 2026-12-23, with the checks that need no browser, server or Docker. With the edits in §2 all of them passed, except HPOS10I's word scan (two lines for the owner) and that one test.

## 1. Copy it in

**Copy from the release commit, not from the newest `main`:** after the first change to the SDK that follows the release, the command refuses there. The second line finds the newest release, 0.17.3, as the last commit that changed the release record. The rest of this page is about 0.17.0 and holds for 0.17.1, 0.17.2 and 0.17.3 as well; §7, §8 and §9 have the differences. 0.17.0 itself came with [pull request 275](https://github.com/crrreatorrr/metaverse-hub/pull/275), commit `3ef8171`. In a hub checkout, and with the game on a branch of its own:

```bash
git fetch origin main
git worktree add --detach /absolute/path/to/a-new-folder "$(git log -1 --first-parent --format=%H origin/main -- packages/hub-sdk/RELEASED.json)"
cd /absolute/path/to/a-new-folder
npm ci
npm run vendor:sdk -- /absolute/path/to/the-game
```

- It says `vendored @metaverse/hub-sdk 0.17.3 (main <commit>)`, and `VENDOR.md` gets `branch: main`: the commit is on `main`, although this checkout is on no branch.
- It stops and changes nothing when something is not clean, and says what. The rules are in [registry-sdk-touch.md §7.1](contracts/registry-sdk-touch.md#71-the-command).
- **The mock hub is not in the copy.** Add `--with-mock` only when the game's tests or local play use `createMockHub()`. A game that imports the SDK, such as HPOS10I, takes `--with-mock-module`: the same without the classic script. Build output never contains the mock: `node scripts/check-prod-bundle.mjs <the folder that is published>`.
- **Read its last lines.** When the game's `.gitignore` would keep some of the files out of a commit, it says so and gives the `git add -f` command. That happens in Sproto Coop Battle, which ignores every folder called `dist`.
- Then, in the game, `npm install` where the SDK is a package, so that the lock file gets the new version. No check needs it.
- The command keeps the game's own notes below the header of `VENDOR.md`. Correct those that name the old version or commit, or add a line for 0.17.0: NOBU, The People's Bitcoin, Sproto Duel, Sproto Fighter, Sproto Open World and Sproto Racer have some. Do it before you set a hash: one of NOBU's and two of The People's Bitcoin's cover this file too.

## 2. What the game must change

### Pins

| Game | Update |
|---|---|
| HPOS10I | `tools/qa/originality_allow.txt`: of the 14 allowed lines with the id of The People's Bitcoin, six have moved and eight are gone. The allowed line of the SDK's `README.md` about version 0.7.2 has moved too. Two are new: the constant `SERVER_ONLY_GAME` in `dist/earnRules.js` and in `dist/hub-sdk.iife.js`. **Allow them only with the owner's yes** ([registry-sdk-touch.md §7.3](contracts/registry-sdk-touch.md#73-hpos10is-word-scan)) |
| NOBU | First its notes in `VENDOR.md`. Then `tests/sdk-vendor.test.js`: version and source line of `VENDOR.md`, and `IIFE_SHA256` (the classic script). **Last `CONTENT_MANIFEST_SHA256`:** it is over the whole copy, with `VENDOR.md` |
| The People's Bitcoin | First its notes in `VENDOR.md`. Then `tests/sdk-hash.test.ts`: version and three hashes. `tests/shop-prices.test.ts`, "returns unknown_item when spending an item with no price row": rewrite it. The built-in mock refuses this game's Tickets and shop now with the code `server_only`, as the hub does |
| Sproto Fighter | the version in `README.md` |
| Sproto Arcade | copy the SDK in with its own `node tools/vendor-hub-sdk.mjs <the new folder of §1> --branch main`: it runs the command of §1 and refreshes the `?v=` keys in `index.html` and `legacy.html`. Without `--branch main` it writes into `VENDOR.md` that the copy is not from the hub's `main`. At `6fb639b` it always copies the mock too, which that commit's tests need. The older tool does not pass `--with-mock` on, and says nothing about it: for the mock, run the command of §1 and then `node tools/refresh-script-keys.mjs` |
| Sproto Coop Battle | version and hash in `scripts/build.mjs` and `tests/hub.test.js`; `docs/coop-hub.md`, `docs/coop-online.md` |
| Sproto Racer | the version in `README.md` and in comments in `src/hub/config.js` and `src/hub/link.js` |
| Sproto Duel, Sproto Open World | only the notes in `VENDOR.md` (§1). No test reads them |

Fighter also builds the SDK from its copy of the source. `npm run build:hub-sdk` still gives the same files. Do not empty `dist/` before it: it does not make the two classic scripts.

### Calls after the session has ended

This is the one change in behaviour that a game's code can notice. A session can end while the player is in the game:

- **After 6 hours, or when the same player opens another game from the hub.** Saves go on: `sessionState().savesContinue` is true, and `getSession()` still answers.
- **When the player signs out in another tab, or resets the password.** Saves stop too.

"The login was refused" below means that 0.16.1 could not renew the login either: after a password reset, or 7 days without a visit.

| Call, after that | 0.16.1 | 0.17.0 |
|---|---|---|
| `earnTickets`, `reportEvent` | Each call rejected with `session_closed` and was kept. But once the login was refused, **every later one resolved** with `{ ok: false, reason: 'no_session' }` or `{}`, and the reward was lost | Every one is kept for the player's next session and **rejects** with `session_closed`, `details.queued: true` |
| `exchange`, `spendTickets`, `sellItem` | Each call rejected, and the SDK sent it again by itself in the next session. Once the login was refused, every later one resolved with zeros | Every one **rejects** with `session_closed`. `details.queued: false`: nothing was taken, and nothing will be |
| The same three, when an earlier try with that key got no answer | the same | Resolves with the first answer if that try worked and the session is still there. Otherwise rejects with `details.queued: true`: not decided |

- Every one of these calls needs a `catch`. They could always reject, for example when the network is down, so most games have one.
- **For a reward, ask `rewardWaits(error)`** in the `catch`. When it is true, the SDK keeps the reward and sends it later: say so, with `waitingText('Marina Anchor', error)`, and not that it failed. It is also true for a lost connection, which rejects with a plain `TypeError` without a `code`.
- **For an exchange or a purchase, `rewardWaits(error)` tells the same.** False: nothing was taken, and nothing will be. True: it is not decided. The first try may have worked, and if not, the SDK sends it by itself: at the next `init`, or earlier when it sends waiting rewards again. That is also so for a lost connection, on both versions. Say "not confirmed", and try again only with the **same key and amount**. Once a try was not confirmed, a later false for that key proves nothing, because another tab may have sent it: show the balance.
- **Ask it before you read the error's code.** Any refusal of these three can carry `details.queued: true`, `insufficient_tickets` too: the browser could not delete the waiting call, and the SDK may send it once more.
- **Without a session `exchange` resolves,** with zeros and `receiptId: 'noop'`: nothing was exchanged. 0.16.1 does the same.
- `SESSION_ENDED_TEXT` has the sentence for the end of the session; §3 says which key.
- **A call that is sent again under its key gets the hub's first answer,** with the balance of that moment. The SDK does not correct it, so a game that shows that balance can show an old number. After sending waiting rewards again, read `getTicketBalance()`. What `init` sends by itself gives the game no answer.
- **Event data that is not JSON** (a loop, a `BigInt`) is refused with the code `bad_event`, and nothing is kept. In 0.16.1 that was a plain `TypeError`, the same as a lost connection.
- `getTicketBalance` rejects with `session_closed` after a sign-out. 0.16.1 answered 0 Tickets once the login was refused. While saves go on, it still gives the real balance.
- A page that **loads** after the login is gone plays without a hub, as before: `earnTickets` resolves with `no_session`, `reportEvent` with `{}`. An exchange or a purchase resolves too, with nothing taken and nothing bought, although `spendTickets` gives back the `units` that were asked for. Such an answer does not say why, so ask `sessionState()`, not `getSession()`, whether the player can earn or buy ([sign-in-import.md §3.4](contracts/sign-in-import.md#34-rewards-and-spending-after-the-end)).
- **Do not call the progress store's `release()` when `signed_out` comes while the page is open.** The progress stays with the account and goes up after the next sign-in. After `release()` it goes to the device, and an account that has already imported once never gets it. A page that loads after the sign-out (`atLoad`, §3) does call `release()`, as for every visit without a session: held progress is lost without it.
- A direct `earnTickets` over the session's cap is still refused and not kept, also when the SDK had a waiting row with that key. A game with its own record keeps the key and the amount until a call has succeeded, and sends them again in the next session. That never pays twice.

No game had an unhandled rejection in the trial. NOBU and The People's Bitcoin change one thing first. The others are worth a small change, in the upgrade or later:

| Game | Now |
|---|---|
| Sproto Duel | Nothing before the upgrade: `stillQueued` (`src/hub/link.ts`) reads `details.queued` first. The game's own upgrade to 0.17.0 replaces it with `rewardWaits(error)` |
| The People's Bitcoin | **Before the upgrade:** `src/game/onlineExchange.ts` keeps the key and the amount of an exchange after every refusal that does not decide it: `session_closed`, `too_soon`, `rate_limited` and `maintenance`, as it does for `offline`, `rpc_failed` and `timeout`. With 0.17.0 the rule is shorter: while `rewardWaits(error)` is true. The player also reads "The exchange failed (session_closed)." |
| HPOS10I | `canPay()` (`src/hub/hub_client.ts`) stops before it asks the SDK, so clears after a sign-out pay no Tickets, as before. **Leave it:** clears without a live session pay none by the owner's decision (the game's `docs/CONTRACTS.md`) |
| Sproto Coop Battle | `reportStageClear` (`public/js/hub-link.js`) stops in the same way |
| Sproto Arcade | Until its account work is merged, its own queue (`hub-link.js`) takes `session_ticket_cap` for final, and what is over the cap is lost, as before. With that work, a clear over the cap waits for the next visit under the same key |
| NOBU | **Before the upgrade:** on `session_ticket_cap`, `bankCarry()` (`src/hub/hubBridge.js`) returns and leaves the carry under its key, with its amount. A level clear that was refused and becomes a carry (`flush`, `_addCarry`) keeps its key and amount too ([sign-in-import.md §3.4](contracts/sign-in-import.md#34-rewards-and-spending-after-the-end)) |
| Fighter, Open World, Racer | Nothing to do |

### The code is already there

Eight games have code that was written for 0.17.0 while 0.16.1 was still in `vendor/`. On 2026-12-24 that of Sproto Arcade was still on a branch, and the rest on `main`. The new screens stay hidden until the copy is there, and appear with it: nothing has to be switched on. What §2 asks of NOBU, Sproto Coop Battle, Sproto Duel, The People's Bitcoin and Sproto Arcade after the end of a session is done in this code. HPOS10I's `canPay()` is as it was, and stays so (§2).

The code is on the game's `main` when the file in the first column is there. Tried on 2026-12-24 at the commits in the table, with the copy alone. Besides the pins above, this is what the small pull request needs. With both, every test that had failed passed, except HPOS10I's word scan:

| Game, commit, file | Copy with | Changes |
|---|---|---|
| HPOS10I, `71124c8`, `src/hub/sdk_next.ts` | `--with-mock-module` | No code. **The word scan stays red until the owner allows the two new lines** (the pins above). Without the mock, the type check and `tests/hub/one_login_mock.test.ts` fail |
| NOBU, `98ce155`, `src/hub/nextSdk.js` | `--with-mock-module` | None besides the pins above |
| Sproto Racer, `c99ca7ec`, `src/hub/sdk-next.js` | `--with-mock-module` | **`accept()` in `src/hub/records.js`:** the store writes the account's copy after the hub's answer now, when `adding` is empty again. So a ghost that is too big for the browser would keep the whole copy out. Put the imported ghosts into a list of their own, which `setItem` reads together with `adding`, and empty it and reset `quiet` in `.finally()` of the promise. Not `adding` itself: a run that ends meanwhile empties it. `tests/hub-session-end.test.js`, the session that was over at load: the text says `signed out of the hub` now. **`paintSignIn` in `src/hub/account.js`:** begin with `if (!el) return;`. On a busy computer `qa/hub-notices-page.test.js` ends with an error there although every test passes, and `npm test` then stops before its Node tests |
| Sproto Coop Battle, `2df3f8d`, `tests/hub-mock.cjs` | `--with-mock` | `tests/hub-visit.test.js`, the visit that is refused: the message is empty, because the game shows the SDK's words, and `unlocked` is 5, because the page stays on the player's own copy. Then the exact sizes: `UPDATE_BASELINE=1 COOP_ALLOW_DEV_KEY=1 node scripts/check-budgets.mjs` |
| Sproto Duel, `7f7c508`, `src/hub/sdkNext.ts` | `--with-mock-module` | None |
| The People's Bitcoin, `d67aa71`, `src/hub/sdkNext.ts` | `--with-mock-module` | None besides the pins above. The test about an item with no price row is one of them |
| Sproto Fighter, `1ade29bb`, `src/hub/nextSdk.ts` | `--with-mock-module` | None that it must make. The end of its [pull request 110](https://github.com/crrreatorrr/Sproto-Fighter/pull/110) lists what can go then: `src/hub/nextSdk.ts` with `ONE_LOGIN`, `tests/without-one-login.test.ts`, every `skipIf` for the new parts, and the SKIP line in `scripts/account-browser.mjs`. The Relic that unlocks Yelnacio gets the hub's name there, Archmage's Crown |
| Sproto Arcade, `6fb639b`, `runtime/fixtures/hub-page.js` | nothing: its own tool (the pins above) copies the mock | None. The tool changes the `?v=` keys |

**Without the mock, the tests of the new parts skip in NOBU, Sproto Duel (34 tests), The People's Bitcoin (24) and Sproto Fighter, and nothing turns red.** So check that they ran. In The People's Bitcoin they still skip after a copy with the mock when they have run on one without it before, because Vitest 5 keeps modules between runs: run `npx vitest --clearCache` once. In HPOS10I, Sproto Racer, Sproto Coop Battle and Sproto Arcade they fail then. If the code has changed since, run the tests first and change only what fails. Comments that say "0.16.1 has none of it" are out of date then: HPOS10I's `src/hub/sdk_next.ts`, `src/items/sdk_items.ts` and `docs/CONTRACTS.md`, NOBU's `src/hub/nextSdk.js` and `src/hub/sharedItems.js`, Sproto Duel's `README.md`, `src/hub/sdkNext.ts`, `src/hub/sdkItems.ts` and `src/hub/testing/mockHub.ts`, The People's Bitcoin's `README.md`, `TODO.md` and `src/hub/sdkNext.ts`.

## 3. What a game can use

Most need a feature of the hub. After `init`, ask `sdk.supports?.('<feature>')`, never the version, and hide the menu when it is false. Two exceptions: rows with "none", and SIGN IN. Without a session `supports` is always false, and that is when the player needs SIGN IN (below).

| For | Feature | Start with | Contract |
|---|---|---|---|
| Sign in from the game, say why a session ended | `identity.v1` | `signIn`, `beginHubVisit`, `onSessionState`, `SESSION_ENDED_TEXT`; see below | [sign-in-import.md §2 and §3](contracts/sign-in-import.md#2-sign-in-from-a-game) |
| Add progress made before sign-in to the account | `import.v1` | the option `import` of `createProgressStore`, `importOffer()`, `IMPORT_TEXT` for the question, its three buttons and the result; see below | [sign-in-import.md §5](contracts/sign-in-import.md#5-importing-progress-made-before-sign-in) |
| Items that work in several games, and what is worn | `items.v1` | `init().worn`, `usableHere`, `getInventory`, `equipItem`, `equipText`, `ITEM_TEXT`. Example: [SDK README, Items](../packages/hub-sdk/README.md#items) | [items-rewards.md §8 and §10](contracts/items-rewards.md#8-rules-for-every-game) |
| Goals that give items | `rewards.v1` | `reportGoal`, `announceEarned` | [items-rewards.md §5.2](contracts/items-rewards.md#52-when-a-game-sends-a-reported-goal) |
| Friends, parties, arriving together. **Switched off on the hub:** `supports` is false until the owner turns them on | `friends.v1`, `party.v1` | `socialFromSdk`, `runPartyArrival` | [social-travel.md §3](contracts/social-travel.md#3-the-sdk) |
| Touch controls, safe areas, fullscreen, the Low graphics hint | none | `/touch`, or the classic script `dist/hub-touch.iife.js` | [SDK README, Touch](../packages/hub-sdk/README.md#touch-optional) |
| Tests on a whole hub without a server | none | `createMockHub`, copied with `--with-mock` or `--with-mock-module` | [registry-sdk-touch.md §5](contracts/registry-sdk-touch.md#5-the-contract-mock) |

`packages/hub-sdk/examples/sample-game` is a small game that uses most of it. On the mock, `hub.network('offline')` cuts the connection, `'lost_answer'` loses every answer and `'up'` brings it back; `createMockHub({ items })` adds catalog rows for a test; `graphics: 'low'` in `hub.enter` and `hub.signIn` is a plaza in Low graphics. The mock has friends and parties already. For the hub as it is with this release, use `createMockHub({ features: ['identity.v1', 'import.v1', 'items.v1', 'rewards.v1'] })`. `hub.fail()` throws on a name the mock does not know, such as `inventory.gte`. It cannot check a game's own functions (`racer.room_create`), and takes a misspelt first part for one.

**In every game:**

- **Read each SDK member by its name.** `{ ...hubSdk }`, or another use of the whole namespace to look for new members, puts all of the SDK into the bundle: about 36 KB more in NOBU. In Vitest, a `vi.mock` of the SDK must list the names that a test leaves out as `undefined`, or reading them throws.
- **Try it on a phone over https,** or through a tunnel. Plain http over the home network does not work, on 0.16.1 neither: the SDK needs `crypto.randomUUID`, which browsers have only on https and on localhost.

**Sign-in:**

- **Call `beginHubVisit` before `hubVisitStarting`, always.** The second says yes to any ticket in the address, also to one that the first refuses and removes. A game that asks first holds its save for a visit that never starts.
- **The browser's Back** can show the page as it was before the sign-in, with the old account. On `pageshow` with `event.persisted`, load the page again ([sign-in-import.md §3.5](contracts/sign-in-import.md#35-words)).
- A game with controller support has Sign in as a row in its menu, not only as a button. After the end of a session it says Sign in for a guest too, not Create account.
- Show SIGN IN only when the SDK exports `beginHubVisit`: `HubSDK.beginHubVisit` in the classic script. It is not a method of `sdk`. Older copies do not have it, and `supports` says nothing before a visit.
- Only when `state.status === 'ended'`, the text is `SESSION_ENDED_TEXT[state.savesContinue ? 'saved' : state.atLoad ? 'loaded' : 'device']`. The listener also hears `none` and `live`. Add it before `init`: it hears only changes, and would miss `loaded`. `atLoad` means that the session was already gone when the page loaded: this page shows the device's own progress, not the account's.
- `saved` says that the hub still takes saves, not that the game's last one arrived. After a refused or offline save show `device`. Where the game's own server keeps the character, `saved` is always right ([§3.5](contracts/sign-in-import.md#35-words)).
- Test it on the mock: end the session, play on, sign in again, and everything is there. `examples/sample-game/game.test.ts`, `signedOutWhilePlaying`, does this.

**The import question:**

- The game draws it, as text and never as HTML: a player chose the account name in it. **Let it ignore input for its first half second.** It opens without being asked for, and its answer cannot be undone.
- The order at the start: `beginHubVisit`, `progress.hold()`, `init`, then `attach`, or `release` without a session. One exception, for a game that calls `init` again on an open page: when that finds the player signed out (`ended` without `atLoad`), call `attach` again with the player before. Give `attach` the SDK itself. A wrapper must pass on `importStatus` and `recordImport`, or there is no question, and `getSession`, or the store does not notice another player on the page.
- **When `store.sync()` is `syncing`, call `await store.flush()` before `importOffer()`.** Something saved while the store was reading the cloud, such as a setting or a story scene, waits for the next push, and until then there is no question.
- "Ask me later" only closes it. After "Add it", show `IMPORT_TEXT[await offer.accept()]`. `accept()` asks the hub first and can take a few seconds, so show that something is happening.
- When another player is on the page, the store's `onError` gets `session_closed`. A game that calls `hold()` before each `init` never has to show that.
- `from()` leaves two choices to the game: at equal times keep the account's row, and marks for an intro or a tutorial alone are no reason to ask ([§5.6](contracts/sign-in-import.md#56-what-each-game-does)).
- A saved field that also means "already paid" is not imported.

**Goals and items:**

- **Right after `init`, call `announceEarned(sdk, init, show, init.newItems ?? [])`.** When the answer to a goal got lost, `init` sends the goal again, and the item is in `init().items` before the game can ask. `newItems` names it, for this one page load. A game that passes its item's own id gets the line without this. A Relic that waited is only in `init().relics`, without a line. An item whose goal was `too_soon`, and that comes later in the visit, is not named as new.
- An item that the hub gives after the page was closed is not in `newItems`, and is never announced by itself. [items-rewards.md §10.1](contracts/items-rewards.md#101-you-earned-x) has the way around it.
- `announceEarned` looks twice, the second time up to 6 seconds after the call. A test that nothing is announced must wait for that.
- `init().worn` has ids only. Draw the looks at once, and leave a perk off in competitive play until `getInventory()` has answered.
- An empty answer of `reportGoal` proves nothing. To find out whether the goal has just given the item, call `reportGoal` again. Without that, the line can come a second time on the next visit after a lost answer. Then call `announceEarned(sdk, init, show, ['pet_scrapjaw'])` with the item's own id, but only when `init().items` is not empty. An item from before is in `init().items`, and not in `newItems`.
- No reward or goal goes out again by itself during a visit, with one exception: when `init` sent one too soon, everything that waits goes out once more. Make the same call again, with the same key, at the next save and at the browser's `online` event.
- `equipItem` can reject with `session_closed` a moment before `onSessionState` says so: go by the error code. `equipText(result)` has the line for each refusal.
- What `getInventory()` says is worn (`worn`, `shown`) is never older than the last `equipItem` that the hub has confirmed. So a panel may read at any time and draw what it gets. While the hub does not answer a change, the read waits up to five seconds longer.
- An empty catalog is a failed read: keep the last good copy.
- The game's Items page lists the items this game gives, also those without a use there. A title is shown as text.
- Looks and pets are drawn behind the player, enemies, shots and dangers.

**A game with its own address code**, if it uses sign-in ([sign-in-import.md §2.4](contracts/sign-in-import.md#24-arrival)):

- Its own `assign` goes to the address it is given. One that always goes to the hub sends `signIn()` to the wrong place.
- After a sign-in the ticket is in the address again: `beginHubVisit` puts back what the player left, with `#t=<ticket>`. A game that hides the ticket takes it out once more.
- A ticket that got no answer comes back through the page's `writeHash`, but only the newest one. An older ticket never replaces the session of a newer one.
- A page that takes the ticket out of its address before the SDK has loaded gives the SDK the first address, as `visit`. To come back from a sign-in to where the player is now, it passes that too: `sdk.signIn(game, { search: location.search, hash: location.hash })`.
- With its own `readHash` and `writeHash` the query (`?room=`) is put back in `init`. A game that reads it earlier calls `beginHubVisit` first.

## 4. What stays the same

- Every export, type, method, answer, error code and event of 0.16.1, except for what §2 and the changelog name. A test compares both versions ([registry-sdk-touch.md §2.2](contracts/registry-sdk-touch.md#22-old-and-new-together)).
- The classic script is `dist/hub-sdk.iife.js` with the global `HubSDK`, and every import path is still there.
- Saves, progress, the session in this tab and rewards that wait in the browser. The storage keys are the same, so a player loses nothing on the day of the change, and a game can go back to 0.16.1 the same way.
- A game opened without the hub plays on its own.

Small differences that need no work are in the [changelog](../packages/hub-sdk/README.md), "Version 0.17.0": a portal ticket is not used when the browser says that another site sent it, a full Ticket cap no longer deletes a reward that `init` sends again, `submitScore` can answer the reason `guest` on HPOS10I's open board, and the rest of the page address keeps its exact text. All nine games give the SDK the hub's right address (`hubUrl`), so tickets from the plaza are accepted. With a wrong one the game opens without the account and says nothing.

0.17.0 has some small faults, most of them only in a game that calls `init` more than once on a page. They are repaired in 0.17.1 (§7).

## 5. Size

The classic script grows from 267,527 to about 318,000 bytes, and from 62 to 76 KB gzipped. `createHubSdk` from `/core` grows from 14 to 19 KB gzipped. The game's `vendor/hub-sdk` folder grows from about 710 to 960 KB, with the mock to 1.3 MB. The limits are in [registry-sdk-touch.md §7.4](contracts/registry-sdk-touch.md#74-size-limits).

## 6. Before the pull request

1. The game's own checks pass.
2. `vendor/hub-sdk/VENDOR.md` names a commit on the hub's `main`, and not a trial.
3. `git status --ignored vendor/hub-sdk` lists no file of the SDK as ignored, and no mock is in the published folder (§1).
4. One visit by hand from the plaza into the game and back: a reward arrives, the save is there after a reload.
5. A build with the real server key has no practice key of Nakama in it. In HPOS10I, NOBU, The People's Bitcoin, Duel, Fighter, Racer and Open World such a build fails by itself when a practice value is left. 0.17.0 adds none.

## 7. From 0.17.0 to 0.17.1

**A game changes nothing in its code.** No method, type, option, export or storage key is gone or different, and a game can go straight from 0.16.1 to 0.17.1 with this page.

1. Copy it in as in §1. The command there finds the newest release by itself.
2. Update the same pins as in §2: version, hashes, notes. In HPOS10I the allowed lines may move again.
3. Run the game's checks.

All nine games copy it, each when it suits. None has to hurry: a game that calls `init` once for each page load could meet only two of the faults. One is the device's progress emptied while the import question is open. The other is the next paragraph.

**What a game can notice** with one `init` for each page load: when a waiting reward finds the session over, and the login is renewed on the way, `sessionState()` is `ended` right after `init`. 0.17.0 still said `live`. The login is renewed when less than five minutes of it are left, or when the device's clock is hours ahead. On a hub without `identity.v1`, `init` then answers without a session, as it always did without the renewal. A test of the game that expects `live` there has to expect `ended`.

**What a game can notice** when it calls `init` again on an open page ([sign-in-import.md §15.1](contracts/sign-in-import.md#151-known-in-sdk-0170-repaired-in-0171) has every case):

- After an ending, a second `init` that opens no session leaves the state `ended`, and `exit()` still goes to the hub. A plain link as a way around it can go.
- While another player's session is on its way, `submitScore`, `getInventory`, `equipItem`, `setMatureOk` and `recordImport` reject with `session_closed` and `details.arriving: true`. Before, the first sent nothing without a word, and the others already used the new account. Call them again after that `init`.
- A progress store may be attached before `init` is through. It waits. When no session comes of it, `sync()` is `error`, and the progress stays on the device for the player's next visit.
- A store that got an object of the game's own needs `getSession` in it, to notice another player. Sproto Open World has such an object, without `getSession`. It calls `init` once for each page load, so nothing is wrong today.
- `init().worn` is right when calls overlap, or absent.
- Of calls that overlap, the newest names each new item, once. When that one is refused or brings another player, the item is in `newItems` only when the same player calls `init` again on this page. In 0.17.0 the older call named it.
- `offer.accept()` can answer `failed` when another tab has emptied the device's progress meanwhile. `IMPORT_TEXT.failed` fits, and the player can be asked again.

**On the mock hub,** a page that arrives with a party must send the same `versions` as on the server. A test without them gets `version_mismatch`. 0.17.0 asked only for Coop Battle's. A trip to Sproto Racer with a `courseId` is now `bad_options`, as on the server.

| Game | `versions` |
|---|---|
| Coop Battle | `protocol`, `fingerprint` |
| Sproto Fighter | `sim` |
| Sproto Racer | `version`, `simVersion` |
| Sproto Duel, Sproto Arcade | `v` |
| The People's Bitcoin | `proto`, `sim` |

The mock also knows ghosts of best runs now ([ghosts.md](contracts/ghosts.md)).

## 8. From 0.17.1 to 0.17.2

**A game changes nothing in its code.** No method, type, option, export or storage key is gone or different. A game can go straight from 0.16.1 or 0.17.0 to 0.17.2: copy it in as in §1, update the pins as in §2, read §7 too, and run the game's checks.

0.17.2 is about the realtime client after a lost connection:

- **With `reconnect.giveUpAfterMs`,** a pause between two tries takes at most half of the time that is left. Before, one pause could be longer than that, and the player lost a seat that the server still held although the network was back.
- **When the browser reports that it is online again,** the client tries at once. This needs no option.

| Game | Sets | What it gets |
|---|---|---|
| Coop Battle, Sproto Arcade | 15 s | The seat comes back when the network does so inside the 15 s. **These two should copy it in first** |
| Sproto Racer | 25 s, pauses of 4 s at most | The end of the 25 s is used too |
| Sproto Open World | 60 s | The same, inside its 60 s |
| The other games that use the realtime client | nothing | Only the try when the browser is online again |
| Games without it | | Nothing changes |

**What a game can notice:**

- `closed` and `rejoin_failed` come about a hundredth of `giveUpAfterMs` after its end, and never before it, unless `maxAttempts` ends it. A try that hangs can still delay them, by `openTimeoutMs` at most. Before, the last pause delayed them too.
- There are more tries near the end. A test that counts tries or names pauses with `giveUpAfterMs` can need new numbers. A game that also sets `maxAttempts` reaches it sooner; no game does today.
- While it reconnects, the client listens to `online` on the page. It stops when it is connected, closed, or has given up.

`maxDelayMs` still works beside it. With 2000, for example, a player whose browser reports nothing waits less for the next try. All players try again within that time after a restart of the server, so do not make it very small.

## 9. From 0.17.2 to 0.17.3

**A game changes nothing in its code.** No method, type, option, export or storage key is gone or different. A game that has not copied 0.17.2 yet goes straight to 0.17.3 and reads §8 too.

0.17.3 is about the moment in which a page enters a match, or comes back into it:

- **Who came or went in that moment is in `match.presences`.** The server names such a player once, in a message of its own. The client dropped that message when it came ahead of the server's answer, or right behind it. The player was then missing from the list for the whole match.
- **`joinMatch` rejects with `match_ended`** when the match has ended, or the server has removed the page from it, before the join was done. Before, the page got a match that looked open and stayed silent.

**What the server can still leave out:** when several players join at the same moment, Nakama itself can fail to name one of them to another. A page that shows who is in the room takes that from the room's own messages, not from `presences` alone.
