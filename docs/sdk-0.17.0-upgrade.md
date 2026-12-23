# Upgrading a game from SDK 0.16.1 to 0.17.0

For the session that upgrades one game. Each game changes over on its own, in its own pull request. Until then 0.16.1 keeps working on the new hub, and games on both versions share their waiting rewards without paying one twice.

**In short:** copy the SDK in, update what the game pins, look at one kind of call. No other game code has to change. Everything new is optional and can come in later pull requests.

## 1. Copy it in

The hub's 0.17.0 must be merged first. In a hub checkout on `main`, and with the game on a branch of its own:

```bash
npm ci
npm run vendor:sdk -- /absolute/path/to/the-game
```

- It stops and changes nothing when something is not clean, and says what. The rules are in [registry-sdk-touch.md §7.1](contracts/registry-sdk-touch.md#71-the-command).
- **The mock hub is not in the copy.** Add `--with-mock` only when the game's tests or local play use `createMockHub()`. HPOS10I does not: the mock's item list has a real person's name in it, and its word scan stops on that. Build output never contains the mock: `node scripts/check-prod-bundle.mjs <the folder that is published>`.
- Then, in the game, `npm install` where the SDK is a package, so that the lock file gets the new version.

## 2. What the game must change

### Pins

@@PINS@@

### Calls after the session has ended

This is the one change in behaviour that a game's code can notice. A session can end while the player is in the game: they signed out in another tab, or reset the password.

| Call, after that | 0.16.1 | 0.17.0 |
|---|---|---|
| `earnTickets` | resolved with `{ ok: false, reason: 'no_session' }`, the reward was lost | keeps the reward for the player's next session and **rejects** with `session_closed`, `details.queued: true` |
| `reportEvent` | resolved with `{}`, the reward was lost | the same |
| `exchange`, `spendTickets`, `sellItem` | resolved with zeros | **rejects** with `session_closed`. `details.queued: false`: nothing was sent and nothing was taken |

- Every one of these calls needs a `catch`. They could always reject, for example when the network is down, so most games have one.
- When `details.queued` is true, say that the reward is kept, not that it failed.
- A page that **loads** after the session is gone plays without a hub, as before: the calls resolve as in 0.16.1.

@@CALLS@@

## 3. What a game can use

Each needs a feature of the hub. Ask `sdk.supports?.('<feature>')` after `init`, never the version, and hide the menu when it is false.

| For | Feature | Start with | Contract |
|---|---|---|---|
| Sign in from the game, say why a session ended | `identity.v1` | `signIn`, `beginHubVisit`, `onSessionState`, `SESSION_ENDED_TEXT` | [sign-in-import.md §2 and §3](contracts/sign-in-import.md#2-sign-in-from-a-game) |
| Add progress made before sign-in to the account | `import.v1` | the option `import` of `createProgressStore`, `importOffer()` | [sign-in-import.md §5](contracts/sign-in-import.md#5-importing-progress-made-before-sign-in) |
| Items that work in several games, and what is worn | `items.v1` | `getInventory`, `equipItem`, `init().worn`, `usableHere` | [items-rewards.md §8 and §10](contracts/items-rewards.md#8-rules-for-every-game) |
| Goals that give items | `rewards.v1` | `reportGoal` | [items-rewards.md §5.2](contracts/items-rewards.md#52-when-a-game-sends-a-reported-goal) |
| Friends, parties, arriving together | `friends.v1`, `party.v1` | `socialFromSdk`, `runPartyArrival` | [social-travel.md §3](contracts/social-travel.md#3-the-sdk) |
| Touch controls, safe areas, fullscreen, the Low graphics hint | none | `/touch`, or the classic script `dist/hub-touch.iife.js` | [SDK README, Touch](../packages/hub-sdk/README.md#touch-optional) |
| Tests on a whole hub without a server | none | `createMockHub`, copied with `--with-mock` | [registry-sdk-touch.md §5](contracts/registry-sdk-touch.md#5-the-contract-mock) |

`packages/hub-sdk/examples/sample-game` is a small game that uses all of it.

## 4. What stays the same

- Every export, type, method, answer, error code and event of 0.16.1. A test compares both versions ([registry-sdk-touch.md §2.2](contracts/registry-sdk-touch.md#22-old-and-new-together)).
- The classic script is `dist/hub-sdk.iife.js` with the global `HubSDK`, and every import path is still there.
- Saves, progress, the session in this tab and rewards that wait in the browser. The storage keys are the same, so a player loses nothing on the day of the change, and a game can go back to 0.16.1 the same way.
- A game opened without the hub plays on its own.

Small differences that need no work are in the [changelog](../packages/hub-sdk/README.md), "Version 0.17.0": a portal ticket sent by another site is not used, a full Ticket cap no longer deletes a waiting reward, and the rest of the page address keeps its exact text.

## 5. Size

The classic script grows from 267,527 to about 295,000 bytes, and from 62 to 71 KB gzipped. `createHubSdk` from `/core` grows from 14 to 17 KB gzipped. The game's `vendor/hub-sdk` folder grows from about 710 to 880 KB, with the mock 1.2 MB. The limits are in [registry-sdk-touch.md §7.4](contracts/registry-sdk-touch.md#74-size-limits).

## 6. Before the pull request

1. The game's own checks pass.
2. `vendor/hub-sdk/VENDOR.md` names a commit on the hub's `main`, and not a trial.
3. No mock in the published folder (§1).
4. One visit by hand from the plaza into the game and back: a reward arrives, the save is there after a reload.
