# Upgrading a game from SDK 0.16.1 to 0.17.0

For the session that upgrades one game. Each game changes over on its own, in its own pull request. Until then 0.16.1 keeps working on the new hub, and games on both versions share their waiting rewards without paying one twice.

**In short:** copy the SDK in, update what the game pins, look at one kind of call. No other game code has to change, and one test in The People's Bitcoin does. Everything new is optional and can come in later pull requests.

The upgrade was tried on a copy of each game's `main` on 2026-12-23, with the checks that need no browser, server or Docker. With the edits in §2 all of them passed, except HPOS10I's word scan (two lines for the owner) and that one test.

## 1. Copy it in

The hub's 0.17.0 must be merged first. In a hub checkout on `main`, and with the game on a branch of its own:

```bash
npm ci
npm run vendor:sdk -- /absolute/path/to/the-game
```

- It stops and changes nothing when something is not clean, and says what. The rules are in [registry-sdk-touch.md §7.1](contracts/registry-sdk-touch.md#71-the-command).
- **The mock hub is not in the copy.** Add `--with-mock` only when the game's tests or local play use `createMockHub()`. A game that imports the SDK, such as HPOS10I, takes `--with-mock-module`: the same without the classic script. Build output never contains the mock: `node scripts/check-prod-bundle.mjs <the folder that is published>`.
- **Read its last lines.** When the game's `.gitignore` would keep some of the files out of a commit, it says so and gives the `git add -f` command. That happens in Sproto Coop Battle, which ignores every folder called `dist`.
- Then, in the game, `npm install` where the SDK is a package, so that the lock file gets the new version. No check needs it.
- The command keeps the game's own notes below the header of `VENDOR.md`. Correct those that name the old version or commit: Sproto Fighter, Sproto Open World and Sproto Racer have some.

## 2. What the game must change

### Pins

| Game | Update |
|---|---|
| HPOS10I | `tools/qa/originality_allow.txt`: of the 14 allowed lines with the id of The People's Bitcoin, six have moved and eight are gone. Two are new: the constant `SERVER_ONLY_GAME` in `dist/earnRules.js` and in `dist/hub-sdk.iife.js`. **Allow them only with the owner's yes** ([registry-sdk-touch.md §7.3](contracts/registry-sdk-touch.md#73-hpos10is-word-scan)) |
| NOBU | `tests/sdk-vendor.test.js`: version, source line of `VENDOR.md`, list of files, hash of the classic script |
| The People's Bitcoin | `tests/sdk-hash.test.ts`: version and three hashes. `tests/shop-prices.test.ts`, "returns unknown_item when spending an item with no price row": rewrite it. The built-in mock refuses this game's Tickets and shop now, as the hub does |
| Sproto Fighter | the version in `README.md` |
| Sproto Arcade | copy the SDK in with its own `node tools/vendor-hub-sdk.mjs <hub checkout>`: it runs the command of §1 and refreshes the `?v=` keys in `index.html` and `legacy.html` |
| Sproto Coop Battle | version and hash in `scripts/build.mjs` and `tests/hub.test.js`; `docs/coop-hub.md`, `docs/coop-online.md` |
| Sproto Racer | the version in `README.md` and in comments in `src/hub/config.js` and `src/hub/link.js` |
| Sproto Duel, Sproto Open World | nothing |

Fighter also builds the SDK from its copy of the source. `npm run build:hub-sdk` still gives the same files. Do not empty `dist/` before it: it does not make the two classic scripts.

### Calls after the session has ended

This is the one change in behaviour that a game's code can notice. A session can end while the player is in the game: they signed out in another tab, or reset the password.

| Call, after that | 0.16.1 | 0.17.0 |
|---|---|---|
| `earnTickets`, `reportEvent` | The call that found out rejected with `session_closed` and was kept. **Every later one resolved** with `{ ok: false, reason: 'no_session' }` or `{}`, and the reward was lost | Every one is kept for the player's next session and **rejects** with `session_closed`, `details.queued: true` |
| `exchange`, `spendTickets`, `sellItem` | The call that found out rejected, and the SDK sent it again by itself in the next session. Every later one resolved with zeros | Every one **rejects** with `session_closed`. `details.queued: false`: nothing was taken, and nothing will be |
| The same three, when an earlier try with that key got no answer | the same | rejects with `details.queued: true`: the first try may have worked. Try again only with the **same key** |

- Every one of these calls needs a `catch`. They could always reject, for example when the network is down, so most games have one.
- **For a reward, ask `rewardWaits(error)`** in the `catch`. When it is true, the SDK keeps the reward and sends it later: say so, with `waitingText('Marina Anchor', error)`, and not that it failed. It is also true for a lost connection, which rejects with a plain `TypeError` without a `code`.
- For an exchange or a purchase read `details.queued`. `SESSION_ENDED_TEXT` has a sentence for the player for each reason a session ended.
- `getTicketBalance` rejects with `session_closed` too. 0.16.1 answered 0 Tickets after the first such call.
- A page that **loads** after the session is gone plays without a hub, as before: the calls resolve as in 0.16.1.

No game had an unhandled rejection in the trial. These are worth a small change, in the upgrade or later:

| Game | Now |
|---|---|
| Sproto Duel | `stillQueued` (`src/hub/link.ts`) takes every `session_closed` for a call that is still waiting. For an exchange it must read `details.queued`, or the player is told "nothing was sent" and "it may still go through" in one message |
| The People's Bitcoin | A failed exchange shows the code: "The exchange failed (session_closed)." 0.16.1 said that it had worked |
| HPOS10I | `canPay()` (`src/hub/hub_client.ts`) stops before it asks the SDK, so Tickets of later clears are lost after a sign-out, as before. The SDK would keep them |
| Sproto Coop Battle | `reportStageClear` (`public/js/hub-link.js`) stops in the same way |
| Sproto Arcade | Its own queue takes `session_ticket_cap` for final (`hub-link.js`), so what is over the cap is lost, as before |
| NOBU, Fighter, Open World, Racer | Nothing to do |

## 3. What a game can use

Each needs a feature of the hub. Ask `sdk.supports?.('<feature>')` after `init`, never the version, and hide the menu when it is false.

| For | Feature | Start with | Contract |
|---|---|---|---|
| Sign in from the game, say why a session ended | `identity.v1` | `signIn`, `beginHubVisit`, `onSessionState`, `SESSION_ENDED_TEXT`; a game with its own address code: see below | [sign-in-import.md §2 and §3](contracts/sign-in-import.md#2-sign-in-from-a-game) |
| Add progress made before sign-in to the account | `import.v1` | the option `import` of `createProgressStore`, `importOffer()`, `IMPORT_TEXT` for the question and its two buttons | [sign-in-import.md §5](contracts/sign-in-import.md#5-importing-progress-made-before-sign-in) |
| Items that work in several games, and what is worn | `items.v1` | `init().worn`, `usableHere`, `getInventory`, `equipItem`. Example: [SDK README, Items](../packages/hub-sdk/README.md#items) | [items-rewards.md §8 and §10](contracts/items-rewards.md#8-rules-for-every-game) |
| Goals that give items | `rewards.v1` | `reportGoal`, `announceEarned` | [items-rewards.md §5.2](contracts/items-rewards.md#52-when-a-game-sends-a-reported-goal) |
| Friends, parties, arriving together | `friends.v1`, `party.v1` | `socialFromSdk`, `runPartyArrival` | [social-travel.md §3](contracts/social-travel.md#3-the-sdk) |
| Touch controls, safe areas, fullscreen, the Low graphics hint | none | `/touch`, or the classic script `dist/hub-touch.iife.js` | [SDK README, Touch](../packages/hub-sdk/README.md#touch-optional) |
| Tests on a whole hub without a server | none | `createMockHub`, copied with `--with-mock` or `--with-mock-module` | [registry-sdk-touch.md §5](contracts/registry-sdk-touch.md#5-the-contract-mock) |

`packages/hub-sdk/examples/sample-game` is a small game that uses most of it.

**Items, two traps.** `equipItem` can reject with `session_closed` a moment before `onSessionState` says so: go by the error code. An empty catalog is a failed read: keep the last good copy.

**A game with its own address code**, if it uses sign-in ([sign-in-import.md §2.4](contracts/sign-in-import.md#24-arrival)):

- Its own `assign` goes to the address it is given. One that always goes to the hub sends `signIn()` to the wrong place.
- After a sign-in the ticket is in the address again: `beginHubVisit` puts back what the player left, with `#t=<ticket>`. A game that hides the ticket takes it out once more.
- A page that takes the ticket out of its address before the SDK has loaded gives the SDK the first address, as `visit`.
- With its own `readHash` and `writeHash` the query (`?room=`) is put back in `init`. A game that reads it earlier calls `beginHubVisit` first.

## 4. What stays the same

- Every export, type, method, answer, error code and event of 0.16.1, except for what §2 and the changelog name. A test compares both versions ([registry-sdk-touch.md §2.2](contracts/registry-sdk-touch.md#22-old-and-new-together)).
- The classic script is `dist/hub-sdk.iife.js` with the global `HubSDK`, and every import path is still there.
- Saves, progress, the session in this tab and rewards that wait in the browser. The storage keys are the same, so a player loses nothing on the day of the change, and a game can go back to 0.16.1 the same way.
- A game opened without the hub plays on its own.

Small differences that need no work are in the [changelog](../packages/hub-sdk/README.md), "Version 0.17.0": a portal ticket is not used when the browser says that another site sent it, a full Ticket cap no longer deletes a waiting reward, and the rest of the page address keeps its exact text. All nine games give the SDK the hub's right address (`hubUrl`), so tickets from the plaza are accepted. With a wrong one the game opens without the account and says nothing.

## 5. Size

The classic script grows from 267,527 to about 303,000 bytes, and from 62 to 73 KB gzipped. `createHubSdk` from `/core` grows from 14 to 17 KB gzipped. The game's `vendor/hub-sdk` folder grows from about 710 to 900 KB, with the mock 1.25 MB. The limits are in [registry-sdk-touch.md §7.4](contracts/registry-sdk-touch.md#74-size-limits).

## 6. Before the pull request

1. The game's own checks pass.
2. `vendor/hub-sdk/VENDOR.md` names a commit on the hub's `main`, and not a trial.
3. `git status --ignored vendor/hub-sdk` lists nothing as ignored, and no mock is in the published folder (§1).
4. One visit by hand from the plaza into the game and back: a reward arrives, the save is there after a reload.
5. A build with the real server key has no practice key of Nakama in it. In HPOS10I, NOBU, The People's Bitcoin, Duel, Fighter and Racer such a build fails by itself when a practice value is left; Open World follows. 0.17.0 adds none.
