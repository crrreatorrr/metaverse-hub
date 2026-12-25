# Contract: game registry, SDK 0.17.0, touch

Agreed 2026-12-23. The registry, migration 0090 and the touch helpers are in `main`. The state of each part:

| Part | State | Built by |
|---|---|---|
| Game registry, migration 0090 | built | `hub-registry` |
| Touch helpers, the plaza on phones | built, the graphics hint (§8.3) included | `hub-touch` |
| SDK types and functions, contract mock, sample runner | built | the integrating session |
| Server features list | built. Each area adds its features with its own RPCs | `hub-identity` |
| The RPCs behind each feature | `identity.v1`, `import.v1`, `items.v1`, `rewards.v1`: built. `friends.v1`, `party.v1`: built, and switched off until the owner turns them on ([social.md](../social.md)) | `hub-identity`, `hub-inventory`, `hub-social`, Phase 2 |
| Vendor command, size check, the test against 0.16.1, the 0.17.0 release | built (§2.2, §7) | the integrating session, end of Phase 2 |

The last SDK release is 0.17.1. On 2026-12-24 seven games had 0.17.0 on their `main`. HPOS10I and Sproto Open World still had 0.16.1, from hub commit `b67ac08`. They change over one by one ([sdk-0.17.0-upgrade.md](../sdk-0.17.0-upgrade.md)).

The other contracts are [sign-in-import.md](sign-in-import.md), [items-rewards.md](items-rewards.md) and [social-travel.md](social-travel.md).

## 1. Game registry

`registry/games.json` is the one list of games. [CONTRACTS.md §4](../CONTRACTS.md#the-registry) describes the files, the fields, the commands, and how to add or retire a game. This section is what the other areas may rely on.

### 1.1 Server calls

`GameRegistry` in `server/modules/src/game_registry.ts`:

| Call | Answer | Use it for |
|---|---|---|
| `isLive(id)` | live games | party travel, presence, feedback, posting scores |
| `canOpenSession(id)` | live games and `vcoin` | sessions, tickets, events, leases |
| `walletIds()` | games with a Ticket wallet, retired `sproto-shooter` included | Tickets, the exchange to Verse |
| `isKnown(id)` | every id, retired ones too | stored rows only |
| `get(id)` | `{ id, live, wallet, mature, seats, trust, relic, prefix }` or null | the rest |
| `relicGame(relic)` | the game that grants a Relic, or `""` | |
| `board(id)` | `{ id, game, live, mode, server, feedsMeta }` or null | |

- Never use `isKnown` to let in a session, ticket, event or lease. It would reopen `sproto-shooter`, whose reward rule is still in the database: one forged event would grant a Relic that was closed on purpose.
- The literal tests that `sproto-shooter` is refused and that `vcoin` still opens a ticket stay, whatever else reads the registry.
- `trust` is a ceiling for a game's reward rules, not the trust of each rule. A rule may be lower, never higher. The items contract checks it.
- `seats` is the most players in one match or world.

### 1.2 `online` is only in the JSON

`online` (`match`, `create`, `join`, `resume`, `flag`) is in `registry/games.json`. Neither `GameRegistry` nor the plaza's `LIVE_GAMES` carries it, and `LIVE_GAMES` has no `seats` either.

A party adapter names its match and RPCs in its own code. A unit test compares them, and its seat count, with the JSON, as `server/test/unit/game_registry.test.ts` compares the JSON with what `InitModule` registers. A game is not required to call `HubGames.register` because it is online: The People's Bitcoin is online without it, and Open World calls it while `online` is null, also with its [rooms](../realtime.md#open-world-room): they show other players, but nobody has a seat in them.

### 1.3 Database

`game.game_ref (id, wallet)` and `game.board_ref (id)` hold the ids the database accepts (migration `0090_game_ref`).

- A column that names a game references `game.game_ref (id)`. Do not write a new `CHECK` with a list of games.
- `GameRef.sync` adds missing ids at boot, after **all** migrations. A migration that writes a row for a new game or board inserts the id first, with `ON CONFLICT DO NOTHING`.
- If the sync fails, it logs and the server does not start, as with a failed migration.
- A migration that touches the five foreign keys keeps their names, uses `DROP CONSTRAINT IF EXISTS`, and can run twice. Test suites replay migrations.
- A new game needs no migration only when it grants no Relic, pays no Tickets and grants no items. Otherwise it needs its rules, and a new Relic also goes into `relic_claim_known` and `relic_claim_pending_known`. If it is missing there, the player's event fails with a server error on every visit and the Relic never arrives.

### 1.4 Names and age ratings, for the owner to confirm

These are today's values. `name` and `mature` can change later without a migration; ids and slugs cannot.

| Id | Name in the hub | What the game calls itself | 18+ in the hub | The game's own notice |
|---|---|---|---|---|
| `hpos10i` | HPOS10I | HPOS10I | no | none found |
| `nobu` | NOBU: Saviour Dog | NOBU: Saviour Dog | no | none found |
| `peoples-bitcoin` | The People's Bitcoin | The People's Bitcoin | **yes** | "a parody for adults (18+)" |
| `sproto` | Sproto Duel | Sproto Duel | no | none found |
| `sproto-fighter` | Sproto Fighter | **Sproto Arena** | no | none found |
| `sproto-arcade` | Sproto Arcade | Sproto Arcade; its story is "The Long Way Home" | no | none found |
| `sproto-coop-battle` | Sproto Coop Battle | Sproto Coop Battle | no | none found |
| `sproto-open-world` | Sproto Open World | Sproto Open World | no | none found |
| `sproto-racer` | Sproto Racer | **Sproto Racing** | no | none found |

The age field is `mature` everywhere: registry, server, SDK and plaza.

## 2. SDK 0.17.0

One release, after the three Phase 2 branches have merged. Between releases the version ends in `-dev`, and no game re-vendors: `scripts/vendor-sdk.mjs` refuses (§7.1).

The hub itself does not wait. `apps/hub/vite.config.ts` builds the plaza from this source, so every hub deploy carries what `main` holds that day.

### 2.1 Rules

1. Never remove or rename an export, field, RPC, error code, storage key or IndexedDB store.
2. A new `HubSdk` member is optional. A game may have a test double that implements the interface (HPOS10I's `FakeSdk` does), and a required member would break its typecheck.
3. A new input field is optional. A new answer field is optional and documented as absent from an older server.
4. An RPC that exists keeps its request and answer. A real change in behaviour gets a new RPC id.
5. A refusal is a normal answer, `{ "error": "<code>", "message": "…" }`, not an HTTP error.
6. Each area has its own source file and its own sub-path in `package.json`. The root exports only what Arcade or Coop Battle call, because they load the classic script `dist/hub-sdk.iife.js` (global `HubSDK`), which is built from the root. An area says in its contract what goes there. Coop Battle takes part in party travel, so it needs the party arrival functions.
7. Nothing from `/touch` or the contract mock is in the root, `/core` or `/realtime`.
8. A request body is at most 8,192 characters of JSON. `session.event` may have 65,536, `feedback.submit` 240,000, and the `meta` of a score 512. A longer one answers `bad_json`, and the SDK then deletes the reward, because sending it again cannot help.

Games call new members with `?.`: `if (hub.supports?.('party.v1')) showPartyMenu();`

### 2.2 Old and new together

| | Server before Phase 2 | Server after Phase 2 |
|---|---|---|
| **SDK 0.16.1** | as today | Works. It ignores fields it does not know, and puts Relics it does not know in `otherRelics` |
| **SDK 0.17.0** | Works as 0.16.1. `supports()` is false, so new menus stay hidden | everything that `supports()` names. Friends and parties only while their switches are on |

**While games are on both versions,** four tests hold what 0.16.1 uses. A failure means that a change breaks games that are out there. Change it back, or add the new behaviour under a new name.

| Test | Holds |
|---|---|
| `packages/hub-sdk/test/compat-0.16.test.ts` | every export and constant of the real 0.16.1, every type in both directions with every option, and what each member of `HubSdk` gives a game: a visit from the plaza, a game opened without a ticket, a page without a server. Also a tab that changes from one version to the other and back: session, saves and progress. Lists of ids may grow; any other answer that may grow goes into `WIDER` there, with the reason |
| `packages/hub-sdk/test/outbox-0.16.test.ts` | the shared outbox, in both directions |
| `packages/hub-sdk/contract/core-0.16.json` | the hub's answers that those games read, as samples for the mock. The server plays them on Postgres from the release on (`server/test/pg/samples.test.ts`, which comes with `hub-identity`). Never edit a case to make it pass |
| `server/test/unit/sdk_0_16.test.ts` | the 14 RPCs the 0.16.1 SDK calls and the 19 the games call themselves are on the server |

Remove them only when no game has 0.16.1 any more and its rows are gone from players' browsers.

**Release order:** server, then SDK, then one game per PR, then the plaza features that need the games.

## 3. Feature detection

Types: `packages/hub-sdk/src/features.ts`; `supports` and `InitResult.features` in `src/types.ts`.

| Feature | Added by |
|---|---|
| `identity.v1`, `import.v1` | `hub-identity` |
| `items.v1`, `rewards.v1` | `hub-inventory` |
| `friends.v1`, `party.v1` | `hub-social` |
| `openworld.v1` | `open-world-room` ([realtime.md](../realtime.md#open-world-room)) |

### 3.1 Server

`server/modules/src/features.ts`, before the area files in `tsconfig.json`:

```ts
namespace HubFeatures {
  /** At the top level of the area's file. `flags` are game.server_flags keys. All of them have to be on. */
  export function add(name: string, ...flags: string[]): void;
  /** In the order they were added, without those that have a flag which is off for this user. */
  export function list(nk: nkruntime.Nakama, userId: string, logger: nkruntime.Logger): string[];
}
```

- `profile()` in `rpcs.ts` adds `features: HubFeatures.list(nk, userId, logger)` to the `profile.get` answer, for hub and game sessions alike:

  ```json
  { "playerId": "…", "relics": [], "features": ["identity.v1", "import.v1"] }
  ```

- `list` asks `Flags.on(nk, flag, userId, logger)` for each feature that has a flag. A flag in state `allowlist` or `percent` is decided per user, so without the user id a chosen tester would never see the feature.
- Every RPC behind a flagged feature checks the same flag for the same user. The list only hides menus. It is not a permission.
- A flag that cannot be read counts as off, in the list and in the RPC. Friends and parties answer `rpc_failed` instead ([social-travel.md §4](social-travel.md#4-rpcs)).
- With the flag off, an RPC answers `unsupported`, before it checks anything else about the call. An RPC that can be in the outbox answers `maintenance` instead (§4).
- A feature is about the server, not the account. A guest gets the same list, and the RPC refuses guests itself.

### 3.2 SDK

| Situation | `supports()` | A method that needs the feature |
|---|---|---|
| Before `init`, or standalone | false | what its type says for standalone; most reject with `no_session` |
| The list was read and has the feature | true | calls the hub |
| The list was read without the feature, or the server sent no list | false | rejects with `HubSdkError('unsupported')`, without a call |
| `profile.get` failed during `init` | false | calls `profile.get` once more, then acts as one of the two rows above. If that fails too, it rejects with that error |

- `unsupported` is not retryable, and an unsupported call is never queued.
- A method whose type says it answers null on an older hub answers null instead of rejecting.
- The last row matters because the SDK keeps a session when `profile.get` fails. Without the second read, one dropped request would hide a feature for the whole visit, and a player who came with a party would never join its room.
- After a second read that works, `supports()` answers from it too.
- The list is read at every `init` and never stored.
- Never detect a feature by calling it and looking for a 404. A game error can also be a 404.

## 4. The shared outbox

All games are served from `play.<domain>`, so all nine share one browser database. Whichever game opens next sends the rows of the others, with **its** SDK version. A 0.16.1 copy cannot be fixed later by 0.17.0: if it deletes a reward, the reward is gone.

### 4.1 Storage

| | |
|---|---|
| Databases | `hub-outbox` (rows from 0.12.0 and older, key `key`) and `hub-outbox-scoped` (key `id`) |
| Version | **1**, both, for good. A higher one stops 0.16.1 from opening them |
| Store | `writes` |
| Row | `{ id?, rpc, body, key, token, gameId }` |
| `id` | `JSON.stringify([user id from the token, gameId, key])` |
| Sent as | the RPC `rpc` with the body `{ ...body, key }` on `token` |
| RPCs in it today | `session.event`, `tickets.earn`, `tickets.exchange`, `tickets.spend`, `tickets.sell` |

0.17.0 queues no other RPC. `HubSdk.rpc()` is never queued. Rewards go through `reportEvent` and `earnTickets`.

### 4.2 What a server answer does to a row

This is `transmit`, `finalRefusal`, `deadSession` and `drain` in `packages/hub-sdk/src/live.ts`. The table is what 0.16.1 does, and what 0.17.0 does with every answer that [sign-in-import.md §3.4](sign-in-import.md#34-rewards-and-spending-after-the-end) does not list. There, 0.17.0 differs: it keeps a `tickets.earn` row that only found the session's cap full, it sends a `too_soon` row again in the same visit, and it deletes a purchase that found the session over.

| Answer | The row |
|---|---|
| success | deleted |
| `rate_limited`, `too_soon`, `maintenance` | kept |
| an HTTP error status (404 included), an empty answer, or the hub's `{ "error": "rpc_failed", "status": 500 }` | kept |
| no answer in time | kept, and the rest wait for the next `init` |
| `session_closed`, `not_game_session`, `unauthorized` | kept for the player's next session. If `init` sent the row on this page's own session, 0.16.1 **ends that session in this tab**, cloud saves included. 0.17.0 asks the hub why first and goes on saving |
| **any other code** | **deleted: a final refusal** |

### 4.3 Rules for an RPC that can be queued

They hold for the five above when they get a new refusal, and for any RPC queued later.

1. A refusal that can pass later uses only `rate_limited`, `too_soon` or `maintenance`, or an HTTP error status. A switched-off flag is `maintenance`. A new code such as `busy` or `feature_off` would erase the reward.
2. A session problem uses only `session_closed`, `not_game_session` or `unauthorized`, and only when the session really is over. Never `session_superseded`: `game.require_lease` raises that code, no queued RPC answers it today, and a 0.16.1 copy would delete the row. If one of them ever checks the play lease, it answers `session_closed`.
3. A final refusal is a 200 answer with any other code. Never an HTTP error status: that row would be sent again on every visit.
4. Everything the RPC needs is in `body`. A 0.16.1 copy sends nothing else, and drops other fields when it moves old rows.
5. The same key with the same body gives the first answer again. The same key with another body is `idempotency_mismatch`.
6. The answer may reach a page of another game, which shows nothing. Whatever was granted must show in a later read (`profile.get`, the inventory).

## 5. The contract mock

`createMockHub()` from `@metaverse/hub-sdk/mock`. Types: `packages/hub-sdk/src/mock/types.ts`.

It is a fake **server** in memory. The real SDK runs on top of it, so a game's tests get the outbox, token refresh and error handling that players get.

```ts
const hub = createMockHub();
const page = hub.page('nobu', { hash: await hub.enter('nobu') });
const sdk = createHubSdk(page.env);
await sdk.init('nobu');
```

### 5.1 Behaviour

| Topic | Rule |
|---|---|
| Network | never used |
| Time | One clock for the hub and the SDK. `page().env` carries it. With `createHubSdk({ client: hub.client })`, pass `now: hub.now` too. `advance(ms)` moves it: sessions end, invites expire |
| Ids | counted (`sid-1`, `ticket-2`), so the same calls give the same ids |
| Tokens | shaped like Nakama's, because the SDK reads the player, the expiry and the session from them. No real server accepts one |
| Lifetimes | ticket 60 s, once; session 6 h; access token 2 h; login 7 days |
| Same key, same body | the first answer again |
| Same key, other body | `idempotency_mismatch` |
| Unknown RPC, or one of a feature that is not in `features` and has no flag | HTTP 404 `rpc_failed`, as on a hub that does not have it |
| An RPC of `friends.v1`, `party.v1` or `ghosts.v1`, when `features` lists others but not that one | `unsupported`, as on a hub whose flag is off (§3.1) |
| `features: []` | a hub from before 0.17.0: no `features` field, and 404 for all the new RPCs. An event over a Ticket cap grants its Relic but not its items |
| Who is calling | the token's player and game, never the body's |
| A body over the limits of §2.1 rule 8 | `bad_json`, as on the server |
| Outbox | The mock's own, one per device. It never reads, sends or deletes a row of the browser's shared outbox. A game's older SDK copy does not know this and still uses the shared one |
| Two mocks, or one after `reset()` | They share nothing: no player, no login, no waiting reward. A login from before is refused with 401 |
| A Ticket cap that is hit | The refusal names that cap only, as on the server: `sessionCapLeft` or `dailyCapLeft` |

`fail(rpc, how, times = 1)` makes the next calls fail. `*` means any RPC. `times` 0 cancels what was planned for that RPC, and with `*` everything. A name the mock does not have, such as `equipItem` for `loadout.equip` or `inventory.gte`, throws. A game's own functions, such as `racer.room_create`, are not in the mock, but a failure can be planned for them. So a misspelt first part (`inventroy.get`) is not noticed.

| `how` | What happens |
|---|---|
| `timeout` | no answer in time; nothing was applied |
| `offline` | the request never left; nothing was applied |
| `lost_answer` | the hub applies the change, then the answer is lost. This is the case that pays a reward twice when a key is wrong |
| `session_closed` | the hub says the session is over |
| `{ error, status?, … }` | that refusal, or that HTTP error when `status` is given |

`session_closed` and a refusal without `status` come from the hub's own code, so the login is checked first. A call with a bad login gets 401 and does not use up the planned failure.

`network(state)` is one switch for the connection of all game pages, until the next change or `reset()`:

| `state` | What happens |
|---|---|
| `up` | the normal state |
| `offline` | no request leaves a game page |
| `lost_answer` | the hub does the work, and every answer is lost |

The plaza, its logins and `enter()` still reach the hub, so a test can change something meanwhile. A failure planned with `fail` waits until the network is up. Sockets stay open: `realtime.drop(userId)` cuts one. The switch does not send the browser's `online` event; a test does that itself.

### 5.2 Areas

An area is one `MockArea` in `src/mock/<area>.ts`: `identity.ts`, `items.ts`, `social.ts` and `ghosts.ts`. `core.ts` holds the RPCs of today's hub that the SDK calls. An area adds its RPCs under the feature they belong to, its fields to `profile.get`, and its own state through `ctx.hub.state(area, make)`.

`player.give(itemId)` hands over a Relic or an item as the hub's server would. It is the only way to get an item that only the server may grant.

`createMockHub({ items: [{ id, uses, … }] })` adds catalog rows for a test, for example an 18+ item with a use in the game, or a perk where the real catalog has none. `id` and `uses` are required; the rest is filled in as a plain, live wearable of the hub. An id that is taken or not valid, and a game, slot or status that does not exist, throw. A test hands the item over with `give`.

`createMockHub({ storyBosses: [{ game, boss, itemId }] })` adds story bosses that the mock does not know. One is missing in Sproto Duel, because its id is a real person's name (§7.3). On the hub it pays 20 Tickets and gives `pet_presidential_sproto`. Without the option, a win over it gives nothing in the mock: no Tickets and `granted_items: []`. A story boss added without `itemId` gives its Tickets only. A game that has no story bosses, or an item that is not in the catalog, throws.

### 5.3 People's Bitcoin Tickets

A browser can never make them, here or on the live hub. The live hub enforces it without a flag from the merge of `claude/p0-pb-server-only` (§11).

- For a `peoples-bitcoin` session, `tickets.earn` and `session.event` answer `server_reason`, and `tickets.spend` and `tickets.sell` answer `server_only`. `tickets.exchange` still works.
- `MOCK_EARN_RULES` (`src/earnRules.ts`) has no row for that game, for the contract mock and for the standalone mock alike. Nobody adds one.

### 5.4 Where it may be

- Only in the `/mock` sub-path. For Arcade and Coop Battle there is a classic script, global `HubSDKMock`. A game's copy has neither unless the vendor command ran with `--with-mock`, or with `--with-mock-module` for the sub-path alone (§7.1). Without the option, `/mock` still has what it had in 0.16.1: `createMockRealtimeServer` and `mockLabelMatches`.
- Load that script after `hub-sdk.iife.js`. The SDK checks the class of an error, so the mock refuses with `HubSDK.HubSdkError`. For any other SDK copy, pass that copy's class: `createMockHub({ HubSdkError })`. One hub has one class.
- For tests and local play. A game's published build never contains it. `npm run build` checks the hub's own build, and `node scripts/check-prod-bundle.mjs <folder>` checks a game's, however it loads the SDK. `scripts/fetch-game-web.mjs` checks each game build it installs, and `deploy/scripts/check-dist-secrets.sh` each build before it is published, `deploy-game.sh` included. So a published folder must not have a copy of the vendored `dist/` in it either: only the SDK files the pages load.
- There is one mock server. An area does not write a second one.
- `createMockRealtimeServer` stays exported, and the contract mock uses it. The standalone mode of `createHubSdk()`, for a game opened outside the hub, stays too.
- The standalone mode still exchanges as it did in 0.16.1: when the request is larger than the Verse left today, it exchanges the part that fits. The hub and `createMockHub()` refuse all of it with `verse_cap` and take nothing. Test an "exchange all" button on `createMockHub()`.

It leaves these out:

- **Rate limits.** The server answers `rate_limited` after 10 `portal.enter` in a minute, for a second `score.submit` to the same list within 5 seconds, after 6 `feedback.submit` in 10 minutes or 40 in a day, and for one account after 30 `inventory.get` or 60 `loadout.equip` in a minute.
- **Flags of the server,** such as `trust_min_session`, which refuses a Ticket earn in the first 20 seconds with `too_soon`.
- **The checks on a feedback note:** `empty`, `meta_too_large` and `bad_image`.
- Chat moderation, a game's own match code and real sockets.

`fail()` can give any of these refusals to a test. `effects` is always `{}`, and that is today's server too ([CONTRACTS.md §6](../CONTRACTS.md#6-effects-in-initresult-decision-090)).

A test that passes here shows that the game is right about the contract, not that the server is. That is what the samples are for.

## 6. Contract samples

`packages/hub-sdk/contract/<area>.json`: `core.json` for today's RPCs, then `identity.json`, `items.json`, `social.json` and `ghosts.json`. Each is an array of cases.

| Field | Meaning |
|---|---|
| `name` | what the case shows, in one line |
| `rpc` | the RPC id |
| `as` | who calls: `hub` (a plaza login), `game` (a game session), `guest`, or `none` (no token) |
| `game` | with `as: "game"`: which game's session |
| `given` | what is true before, below |
| `steps` | calls made first, in order, by the same player: `{ rpc, as?, game?, request, answer? }` |
| `request` | the body |
| `answer` | Listed fields must match. Extra fields are allowed. `"*"` is any value. A refusal is `{ "error": "<code>" }` |

`given` has these keys. An area that needs another one adds it to its own contract.

| Key | Value |
|---|---|
| `player` | the caller: any of `name`, `matureOk`, `verse`, `tickets` (`{ "<game>": n }`), `items` (ids, Relics included), `saves` (`{ "<game>": {…} }`) |
| `others` | more accounts by id: `{ "<id>": { …the same fields, "friend": true } }` |

```json
{
  "name": "a browser cannot make People's Bitcoin Tickets",
  "rpc": "tickets.earn",
  "as": "game",
  "game": "peoples-bitcoin",
  "request": { "reason": "pb_bank", "amount": 5, "key": "k1" },
  "answer": { "error": "server_reason" }
}
```

A file cannot name an id the server makes up. A flow that needs one goes in the area's own tests.

**How a case runs,** the same in both places:

- The player has one game session at a time. A call in the same game goes on in it, closed or not. A call in another game enters that game through the portal first, which closes the session before it.
- With `"as": "guest"` in the case or in one of its steps, the player is a guest in the whole case.
- `null` in an answer also matches a field that is not there: an SDK reads both the same way.
- A list must match item by item.
- `{ "$text": n }` in a request stands for a text of `n` characters, to test a size limit.

**Every case has to pass twice:** on the mock (`packages/hub-sdk/test/contract.test.ts`) and on the server with Postgres (`server/test/pg/samples.test.ts`). `social.json` has run against the mock only.

1. Against the mock, in `npm test`, now.
2. Against the real server module, when its session builds the area. Caps, replays, `idempotency_mismatch` and grants are decided in SQL, so these run on the Postgres rig (`server/test/pg/rig.ts`, `npm run test:pg`, CI job `economy-pg`). The harness in `server/test/unit` answers SQL with what the test typed in, so it only suits a case that no SQL decides. What needs Nakama itself (sign-in, sockets) is tested in `npm run test:dup` and `npm run test:rt`.

Each area supplies one function that puts `given` into Postgres. If the mock or the server changes alone, a case fails.

`core.json` must have the refusals of §5.3. The server has them since pull request 261.

## 7. Re-vendoring

### 7.1 The command

```
npm run vendor:sdk -- <game-repo> [--with-mock | --with-mock-module] [--branch <name>] [--allow-unmerged]
```

It copies the released SDK from the hub checkout into the game. It refuses, and changes nothing, when:

- the version in `packages/hub-sdk/package.json` has a pre-release part such as `-dev`, or the version and the hash over `src/` are not those in `packages/hub-sdk/RELEASED.json`;
- the hub has uncommitted changes in `packages/hub-sdk` or `scripts`, or its commit is not on `origin/main`. `--allow-unmerged` is for trials: it allows a commit that is not on `origin/main`, never uncommitted changes, and `VENDOR.md` then says so;
- the classic script it builds does not match `SOURCE.pin.json`;
- the game is on `main`, `master` or no branch, the path is a folder inside the game's repository, or the game has uncommitted changes in `vendor/hub-sdk`;
- the game's `.gitignore` hides a file there that no commit has and that the new copy would delete or replace. The command names it. It passes over a `.DS_Store`, and over ignored files that no copy touches;
- git cannot read the game's repository: it gives any error other than "not a git repository", or that one although there is a `.git`. Then nobody knows what a copy would destroy.

**Copy from the release commit.** After the first change to `src/` that follows a release, the newest `main` is unreleased and the command refuses there. `git log -1 --first-parent --format=%H origin/main -- packages/hub-sdk/RELEASED.json` names the commit that brought the last release into `main`. A checkout of it without a branch is fine: `VENDOR.md` says `branch: main` for every commit on `origin/main`, unless `--branch` names another.

Then it:

1. empties the hub's `dist/` and builds it, so no file of an older build is copied. The working directory of the build is fixed, so the hash is the same from any folder;
2. replaces `dist/`, `README.md`, `package.json`, `SOURCE.pin.json` and the header of `VENDOR.md`;
3. writes both classic scripts, `dist/hub-sdk.iife.js` and `dist/hub-touch.iife.js`, for every game;
4. if `vendor/hub-sdk/src` exists (Fighter), replaces `src/` and `scripts/copy-third-party.mjs` too. Otherwise the next `npm run build:hub-sdk` there would rebuild an older `dist` from the old source.

The new copy is made beside the old one and swapped in at the end. When a step fails, the old copy is left as it was.

A run that is stopped from outside leaves its folder, `vendor/.hub-sdk-XXXXXX`. The next run removes it and says so. The file `.owner` in that folder holds the process id of its run. While that process is running, a second run refuses, and a folder without the file is somebody else's and is left alone. **Only runs of the same user on the same computer are seen.** So two people, or a person and a container, that share one folder do not run the command at the same time. If a run was stopped while it swapped the files in, the next run refuses, because the copy has uncommitted changes, and prints the git commands that bring the old copy back. They throw away every other uncommitted change in that folder, notes in `VENDOR.md` too. A leftover with a file of the old copy that is not in the last commit is never removed: the command names it and stops.

It never commits or pushes. At the end it says when the game's `.gitignore` would keep some of the copied files out of a commit, and how to add them. Other ignored files, such as a `.DS_Store`, it leaves out of both. `scripts/vendor-sdk.test.mjs` tests the copy, the refusals about the two checkouts and the options, and `scripts/sdk-release.test.mjs` the refusals about the release.

**Imports in the SDK.** A file with a dot in its name is imported with `.js`: `'./registry.gen.js'`. Sproto Racer's Node tests add `.js` only to a name without a dot.

**The mock stays out.** No file of the mock hub is copied without `--with-mock` or `--with-mock-module`: not `mock/`, not `entry/mock.*`, not `dist/hub-mock.iife.js`. The copied `package.json` points `/mock` to `entry/mock-realtime`. A game that wants the mock hub in its tests or local play asks for it, and its published build must not contain it (§5.4). `--with-mock-module` leaves out `dist/hub-mock.iife.js`, which only a page with classic scripts needs.

The other scripts that write a copy also refuse unreleased source: `npm run pack:sdk`, `build-sdk-iife.mjs --out` and `build-touch-iife.mjs --out`. For tests and local play, `--unreleased` turns that off there. `vendor-sdk.mjs` has no such switch.

**To release:** set the version in `packages/hub-sdk/package.json`, `apps/hub/package.json` and `package-lock.json`, then run `node scripts/build-sdk-iife.mjs --release` and `npm run build:sdk-iife`. Run both again after every merge that changes `src/` before the release is on `main`. The first change to `src/` after a release sets the next version, with `-dev`. `npm test` fails without it.

### 7.2 What each game pins

Tried on a copy of each game's `main` on 2026-12-23. The steps for a game's own session are in [sdk-0.17.0-upgrade.md](../sdk-0.17.0-upgrade.md).

| Game | Loads | Update by hand |
|---|---|---|
| HPOS10I | alias `@hub-sdk` | line numbers in `tools/qa/originality_allow.txt` (§7.3) |
| NOBU | package | `tests/sdk-vendor.test.js`: version and source line of `VENDOR.md`, and the two hashes `IIFE_SHA256` and `CONTENT_MANIFEST_SHA256`. The second covers `VENDOR.md`, so its notes come first and this hash last. Also the Relic and game ids, when a release adds one |
| The People's Bitcoin | package | its notes in `VENDOR.md`, then `tests/sdk-hash.test.ts`: version and three hashes, two of them with `VENDOR.md` |
| Sproto Duel | package | its notes in `VENDOR.md` |
| Sproto Fighter | package, plus `src/` | the version in `README.md` (`tests/readme-counts.test.ts` checks it), its notes in `VENDOR.md` |
| Sproto Arcade | classic script | run its own `tools/vendor-hub-sdk.mjs <hub> --branch main`, which refreshes the `?v=` keys. It does not pass `--with-mock` on |
| Sproto Coop Battle | classic script | version and hash in `scripts/build.mjs` and `tests/hub.test.js`; `docs/coop-hub.md`, `docs/coop-online.md`. New files need `git add -f`: it ignores `dist/` |
| Sproto Open World | package | its notes in `VENDOR.md` |
| Sproto Racer | package | version in `src/hub/` comments (`tests/sdk-version-notes.test.js` checks them) and `README.md`; its notes in `VENDOR.md` |

"Package" means `file:vendor/hub-sdk`. Run `npm install` there so that `package-lock.json` gets the new version.

### 7.3 HPOS10I's word scan

HPOS10I's scan bans the id and name of The People's Bitcoin and allows them only on listed lines. Every release moves those lines.

- **The scan is never relaxed without the owner.** That includes allowing the whole vendored folder.
- Re-pin moved lines, and review each new one before listing it.
- 0.17.0 has the id on eight lines, 0.16.1 on 14. Six are the old uses on moved lines. Two are new: the constant `SERVER_ONLY_GAME` in `dist/earnRules.js` and in `dist/hub-sdk.iife.js`, which stands for the comparisons that are gone. The owner has not allowed them yet. Scan again with the released copy, because the lines move until then.
- With `--with-mock-module` the scan finds the same lines and no more. The classic mock script repeats three of them, and a game that imports the SDK does not need it.
- **A name is left out, not hidden.** SDK code never puts a word together at run time so that the scan does not see it. The mock therefore does not know one story boss of Sproto Duel, whose id is a real person's name: `MockHubOptions.storyBosses` adds it in a test.
- The scan also has names of device brands. SDK source, comments and `README.md` do without them.
- To keep new ones few, `registry.gen.ts` holds ids only, one per line, and no names. Other SDK source refers to that game as `SERVER_ONLY_GAME` (`src/earnRules.ts`), in comments too.

### 7.4 Size limits

`scripts/check-sdk-size.mjs`, in `npm test`. These are starting values with room to grow, not measured needs. A PR may raise one and says why. Five were raised once, before 0.17.0 was released, because the first values are older than login, import, items and friends: the classic script (320,000), the same with gzip (75,000), and the three copies (950,000, 1,300,000 and 1,500,000).

esbuild leaves out a comment above a statement, and keeps one inside an object literal, an array or a class. So a note about a method of the SDK object stands in the method's body, or every player downloads it.

| What | 0.16.1, bytes | 2026-12-24 | Limit |
|---|---|---|---|
| `hub-sdk.iife.js` | 267,527 | 318,648 | 340,000 |
| the same, gzip level 9 | 62,131 | 76,312 | 85,000 |
| the whole module from the root, minified, gzip level 9 | 46,732 | 57,004 | 60,000 |
| `createHubSdk` alone from `/core`, minified, gzip level 9 | 14,206 | 18,886 | 20,000 |
| `/touch` with its imports, bundled | | 13,576 | 24,000 |
| `hub-touch.iife.js`, minified | | 7,891 | 14,000 |
| `registry.gen.js` | | 1,149 | 4,000 |
| a game's copy | 707,089 | 962,451 | 1,000,000 |
| the same with the mock hub | | 1,317,170 | 1,400,000 |
| the same with `src/` (Fighter) | 1,068,417 | 1,473,616 | 1,550,000 |

## 8. Touch and phones

Every game designs its own touch controls. The SDK offers helpers, never a layout. How the plaza works on a phone, and its graphics tiers, are in [touch.md](../touch.md).

### 8.1 Helpers

`@metaverse/hub-sdk/touch`: `trackPointers`, `holdButton`, `secondFingerTap`, `isTouchFirst`, `onInputKind`, `safeAreaInsets`, `onSafeAreaChange`, `rotatePrompt`, `fullscreen`, `keepAwake`. Use is in the SDK README, "Touch (optional)". Types: `packages/hub-sdk/src/touch/`.

It imports nothing from the rest of the SDK and does nothing on import. A game without a bundler loads the classic build, global `HubTouch`.

### 8.2 What the helpers promise

1. Each accepted finger ends exactly once, whatever the order of lift, cancel, lost capture, blur, hidden page, `releaseAll` and `dispose`.
2. Only `'up'` is a deliberate lift. After any other ending `holdButton` calls `abort`, so an interrupted press fires nothing. Without `abort` it calls `release`.
3. State is cleared before a callback runs, so a callback may call `releaseAll`.
4. A press is always a new contact. If the browser dropped an earlier finger without saying so, that finger ends as lost at the next press anywhere on the page. A stuck button works again at once, and a stuck walking stick stops.
5. Lifts are heard on the window, so they count over a menu and when the element is gone.
6. A second finger on a held button is ignored only while the first still holds it.
7. `trackPointers` ignores the mouse unless `mouse: true`. `holdButton` always accepts the mouse's main button.
8. A feature the browser lacks gives `false`, zeros or `'unsupported'`, never an exception.

The page itself sets `touch-action: none` on what the player holds or drags, and `viewport-fit=cover` for safe areas.

### 8.3 Graphics hint

Games run on another host, so they cannot read the plaza's graphics setting. The plaza passes it in the address.

- When the plaza runs in Low, it adds `g=low` to the fragment of every game page it opens: a portal, a cabinet, a party trip and the way back from sign-in. In High it adds nothing.
- `portalUrl(page, ticket, graphics)` in `apps/hub/src/travel.ts` writes `#t=<ticket>&g=low`. Portals and cabinets use it (`hub-touch`, pull request #263). The way back from sign-in (`hub-identity`) and the party trip (`hub-social`) must add it too.
- `graphicsHint(): 'low' | 'high' | null`, in `/touch`, reads `g` and **leaves it in the address**. A phone that drops the page to free memory and loads it again must still get Low. Any other value is null.
- **A page that loads itself again calls `location.reload()`,** because a fragment may be left in its address. With a fragment in it, `location.assign` or `location.replace` to the same address does not load the page again.
- It is only a hint. The player's saved choice in the game wins, and each game decides what Low means.
- A 0.16.1 game never reads it, and the plaza sends it to every game. In two games one button then did nothing after a launch from a Low plaza, when nothing else in the address changed. Both call `location.reload()` for that case on their `main` since 2026-12-23, and must be live before or together with the plaza's release:
  - Sproto Racer, "Reload to apply" in the graphics menu (`src/main.js`)
  - The People's Bitcoin, "Restart test world" with the same choices (`src/ui/testworld.ts`)

### 8.4 Reserved fragment keys

`t`, `state`, `signin`, `from`, `realm`, `reset`, `g` (`RESERVED_HASH_KEYS` in `src/visit.ts`). A game never uses them for itself. `t` may be anywhere in the fragment. Taking the ticket out leaves the other keys. Nothing about a party is in the address.

## 9. When things go wrong

| Case | What must happen |
|---|---|
| New SDK, old server | `supports()` is false, new menus are hidden, everything from 0.16.1 works |
| The server is rolled back during a visit | New calls fail with 404. Queued rewards stay queued |
| `profile.get` fails once at the start | The session works, and a feature method asks again (§3.2) |
| A flag is on for a few accounts | Only they get the feature in the list, and only their calls work |
| A flag is turned off during a visit | The RPC answers `unsupported`, or `maintenance` if it can be queued |
| A page calls an RPC whose feature is not in its list | The server checks the flag again and refuses |
| A 0.16.1 game sends a row that a 0.17.0 game queued | It works, and the same key never pays twice |
| A page sends a reward for The People's Bitcoin | Refused, on the server and in both mocks |
| Someone adds a list of game ids by hand | Review sends it back to the registry. A new `CHECK` list fails as soon as a game is added |
| Two branches change the SDK | `SOURCE.pin.json` conflicts. Run `npm run build:sdk-iife`, never merge it by hand. For a registry file, run `npm run registry` |
| A re-vendor of unreleased source | The command refuses, today already (§7.1) |
| A re-vendor from an unmerged hub | The command refuses |
| A call or app switch while a finger is down | The finger ends once, not as a lift. Movement stops |
| Another site opens a game with `g=low` | The game may start in Low. Nothing else changes |

## 10. Tests that prove it

| Test | Shows |
|---|---|
| Registry: `scripts/build-registry.test.mjs`, `server/test/unit/game_registry.test.ts`, `game_registration.test.ts`, `server/test/pg/game_ref.test.ts`, `apps/hub/test/registry.test.ts` | same bytes twice, today's lists unchanged, `sproto-shooter` refused, 0090 can run twice |
| SDK, new and old | the pairs of §2.2, with the real 0.16.1 classic build kept as a test file (sha256 `20816f2b…e9d2`), not an imitation |
| Outbox, both ways | a row written by 0.17.0 is sent by the 0.16.1 copy, and the reverse |
| Outbox, each answer | after each "kept" answer of §4.2 the 0.16.1 copy still has the row |
| Types | everything typed against 0.16.1 fits 0.17.0 and the reverse, so a class with only the 0.16.1 members still satisfies `HubSdk` |
| Features | list with a flag off, on, `allowlist` and `percent`; the RPC agrees with the list; one failed `profile.get`, then a feature method that works |
| Mock | replay, mismatch, `lost_answer` then a retry pays once, unknown RPC, a feature that is switched off, `features: []`, no People's Bitcoin Tickets, body limits, one cap per refusal, nothing left over in the next mock, no row of a real outbox touched |
| Samples | every case on the mock; each area's file on the server when it is built |
| `scripts/sdk-release.test.mjs` | unreleased source cannot be vendored; the mock is found in a game's build, minified or not, loaded late or as a classic script |
| `entries.test.ts` | the root, `/core` and `/realtime` contain nothing from `/touch` or `src/mock/` |
| Vendor command: `scripts/vendor-sdk.test.mjs` | no mock file and no mock code without `--with-mock`, and all of it with the option; the same hash from any folder, each refusal, `src/` replaced for Fighter, a second run changes nothing |
| `scripts/check-sdk-size.mjs` | the limits of §7.4 |
| Touch: `packages/hub-sdk/test/touch.test.ts` | every way a finger can end, in every order; a press after a silently lost finger |
| Graphics hint | `g` before and after `t`; read twice; still there after a reload and after the ticket is taken out |
| Real phones | not done by anyone yet: an iPhone and a mid-range Android phone, ten minutes in the plaza with the Bar, one trip to a game and back |

## 11. Who changes what, and in which order

1. `claude/p0-pb-server-only` merges.
2. `hub-registry`, on its own, before the Phase 2 sessions branch. It includes migration 0090. Its foreign keys do not scan existing rows, so it does not wait for a timing test on production data.
3. `hub-touch`, and the SDK types, mock and samples of this contract, in either order.
4. `hub-identity` (0091), `hub-inventory` (0092), `hub-social` (0093), in that order. The migration runner refuses an id below the highest one already applied. If a later one is ready first, two sessions may swap numbers before merging, but 0093 never goes before 0091 ([phase-2-files.md](phase-2-files.md#order-of-merging)).
5. The SDK 0.17.0 release, then one re-vendor PR per game, then the plaza features that need the games.

[phase-2-files.md](phase-2-files.md) names the owner of every shared file. For this area:

| Files | Owner |
|---|---|
| `registry/`, its generator, all generated files, `game_registry.ts`, `games/hub_game_ref.ts` | `hub-registry` |
| `packages/hub-sdk/src/touch/`, `src/entry/touch.ts`, the plaza's touch and graphics files, `portalUrl` | `hub-touch`. `hub-identity` adds `g=low` to the way back from sign-in |
| `server/modules/src/features.ts` and the `features` field in `profile()` | `hub-identity`, because it merges first |
| The SDK's `src/` outside `touch/`, the mock and the samples, as first written; the sample runner, the SDK version, SDK README, vendor command, size check | the integrating session |
| From then on: `src/mock/<area>.ts`, `contract/<area>.json`, the function that seeds `given`, one `HubFeatures.add` line per feature | the area's session |

When an RPC of a contract has to change, the sample, the mock and the server change in the same PR.
