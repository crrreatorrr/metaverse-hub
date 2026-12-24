# Phase 2: who owns which file

Four sessions build at the same time: `hub-identity`, `hub-inventory`, `hub-social` and `hub-touch`. Every file they touch has one owner here. When a contract names a different owner for a shared file, this page is right.

**The rule.** The owner may change the file as needed. Anyone else makes only the edits listed for them here, and keeps them small. An edit that is not listed goes to the owner as a request.

**How to ask.** Send the owner's session a message with the file, the exact change and what needs it. The owner either makes the change, or says yes. After a yes, the asker makes it in its own branch and adds it to the row of that file here. No answer is not a yes.

## Order of merging

| Step | What | Migration |
|---|---|---|
| 1 | `claude/p0-pb-server-only` | |
| 2 | `hub-registry` | 0090 `0090_game_ref` |
| 3 | `hub-touch` and these contracts, in either order | |
| 4 | `hub-identity` | 0091 |
| 5 | `hub-inventory` | 0092 |
| 6 | `hub-social` | 0093 |
| 7 | SDK 0.17.0, then one re-vendor pull request per game | |

- Steps 1 and 2 and `hub-touch` have been in `main` since 2026-12-23.
- The migration runner refuses an id below the highest one already applied, so 0091 to 0093 merge and deploy in this order. If a later one is ready first, the two sessions swap numbers in [migration-allocations.md](../migration-allocations.md) before either merges. Which swaps are allowed is below.
- The three server sessions start after step 3: the SDK types, the mock and the samples they edit arrive with these contracts. `hub-identity` first merges a small pull request with `server/modules/src/features.ts`, its line in `tsconfig.json`, the `features` field in `profile`, the typings in `nakama.d.ts` and the fakes in `server/test/unit/harness.ts` that all three need, because `inventory.ts` and social call `HubFeatures.add`. After that they work at the same time and only merge in order.
- `hub-social` calls `game.login_ok` from 0091. Until `hub-identity` has merged, it works on a branch that contains 0091.

**Swapping numbers**

| Swap | Allowed | What it means |
|---|---|---|
| `hub-social` before `hub-identity` | **never** | Its SQL calls `game.login_ok` and `game.portal_ticket_store` from 0091. Postgres does not check that when it creates a plpgsql function: the migration would succeed, and every party trip would fail when a player starts it |
| `hub-social` before `hub-inventory` | yes | Nothing changes. Neither uses the other's SQL |
| `hub-inventory` before `hub-identity` | yes, but better not | No account has a `matureOk` yet, so it counts as no for everyone, and nobody can be asked. Until `hub-identity` is live, the six 18+ items are hidden in the items panel and from other players, even for players who own them. A session of The People's Bitcoin still shows them, and owning them, the pet and the Relics in the plaza stay as today ([items-rewards.md §2.5](items-rewards.md#25-mature-items)). `inventory.ts` must work without `HubIdentity` and without the table `game.account_identity` until then |

## The four shared files

| File | Owner | What others may change |
|---|---|---|
| `packages/hub-sdk/src/types.ts` | `hub-identity` | Nothing. The optional members for all areas are already in it |
| `packages/hub-sdk/src/createHubSdk.ts` | `hub-identity` | Nothing. All areas are already wired |
| `apps/hub/src/core/shell.ts` | `hub-touch` | `hub-identity`: the 18+ question in `launch` and `travel`, sign-out, a login that ended elsewhere (the `catch` of `travel`), and `playDomain()`, which moves to `games.ts`. `hub-inventory`: the items store, its place in the menu and in the plaza, and its reset with the profile. `hub-social`: mount the social screens, pass `travel` and `confirm` through `travel()`, look for a held seat at start |
| `server/modules/src/main.ts` | `hub-identity` | `hub-inventory` and `hub-social`: only inside their own block, below |

**Blocks in `main.ts`.** Three separate places, so that three branches do not change neighbouring lines. Each session adds its own block with these marks, once above `InitModule` for the handlers and once inside it for the registrations:

| Marks | Handlers go after | Registrations go after |
|---|---|---|
| `// >>> area: identity` … `// <<< area: identity` | `rpcAccountClaim` | `account.claim` |
| `// >>> area: inventory` … `// <<< area: inventory` | `rpcSessionHeartbeat` | `session.heartbeat` |
| `// >>> area: social` … `// <<< area: social` | the last handler, just above `InitModule` | the `ChannelMessageRemove` hook |

The boot steps are one line each, in two places: inventory's `sync` goes right after `SprotoDuel.expireAllHeldAtBoot`, so held wagers are refunded even if it fails, and social's reset of `seen_at` right after `PbWorld.sweepOnlineAtBoot`.

## Hub SDK

| File | Owner | Others |
|---|---|---|
| `src/live.ts`, `liveFeatures.ts`, `visit.ts`, `sessionState.ts`, `progress.ts`, `progressImport.ts`, `ticket.ts`, `storage.ts`, `env.ts`, `features.ts` | `hub-identity` | `hub-inventory`: what `getInventory` and `equipItem` do in `liveFeatures.ts` once a login has ended or another one has started, and `lost` and `live.forget()` in `live.ts` for them |
| `src/index.ts`, `src/entry/core.ts`, `src/entry/progress.ts` | `hub-identity` | `hub-inventory`: `announceEarned`, `earnedText`, `EarnedItem` and `Worn` in `src/index.ts`, for the games that load the classic script |
| `src/mock/hub.ts`, `core.ts`, `refuse.ts`, `types.ts`, `src/entry/mock.ts`, `contract/core.json`, `test/contract.test.ts`, `examples/sample-game/` | `hub-identity` | `hub-inventory`, `hub-social`: their own seeding call in `contract.test.ts`, their own steps in the sample game. The releasing session: the part of 0.16.1 in `src/entry/mock.ts` is now `src/entry/mock-realtime.ts` |
| `src/mock/identity.ts`, `contract/identity.json`, `test/{visit,session-state,progress-import}.test.ts` | `hub-identity` | |
| `src/inventory.ts`, `src/entry/inventory.ts`, `src/mock/items*.ts`, `contract/items.json`, `test/inventory.test.ts`, `src/earnRules.ts` | `hub-inventory` | |
| `src/social.ts`, `src/entry/social.ts`, `src/realtime/friends.ts`, `src/mock/social.ts`, `contract/social.json`, `test/social.test.ts` | `hub-social` | |
| the rest of `src/realtime/` | `hub-social` | |
| `src/touch/`, `src/entry/touch.ts`, `test/touch.test.ts`, `scripts/build-touch-iife.mjs` | `hub-touch` | |
| `package.json` (`version`), `RELEASED.json`, `README.md`, `scripts/{vendor-sdk,vendor-sdk.test,build-sdk-iife,check-sdk-size,check-prod-bundle,sdk-release.test}.mjs`, `src/entry/mock-realtime.ts`, `contract/core-0.16.json`, `test/{compat-0.16,outbox-0.16}.test.ts`, `test/old-sdk.ts`, `docs/sdk-0.17.0-upgrade.md` | the session that releases 0.17.0 (step 7) | `hub-touch`: its section of the README |
| `package.json` (`exports`) | `hub-identity` | `hub-touch`: the `./touch` entry, which merges first. `./inventory` and `./social` are already there |
| `test/entries.test.ts` | `hub-identity` | `hub-touch`: its touch checks, which merge first |
| `src/registry.gen.ts` | generated from `registry/games.json` | |
| `SOURCE.pin.json` | generated | On a merge conflict, take either side and run `npm run build:sdk-iife`. Never merge it by hand |

## Server

| File | Owner | Others |
|---|---|---|
| `src/rpcs.ts` | `hub-identity`: `profile`, `portalEnter`, `recoveryCreate`, `recoveryRedeem`, `accountClaim`, `verseBoard`, the log-in, refresh and link hooks. Its new `profile` fields go right after `profileBody.serverTime` | `hub-inventory`: `sessionEvent`, `grantEvent`, `failBody`, `mapError`, and the worn look in `profile`, right after `profileBody.gates`. `hub-social`: the `travel` branch in `portalEnter`, one line after a plain `open_portal`, one line in `sessionClose` |
| `src/hub_rpcs.ts` | `hub-identity`: the join in `champions` ([sign-in-import.md §4.10](sign-in-import.md#410-deleting-an-account)) | `hub-registry`: its changes merge first |
| `src/features.ts` | `hub-identity` creates it | Each `HubFeatures.add` line is in the area's own file, not here |
| `src/nakama.d.ts` | `hub-identity` | `hub-social`: the friends calls, `streamCount` and its hooks |
| `tsconfig.json` | `hub-identity` | The others: their own file names. `inventory.ts` goes after `pets.ts`; social's four files go just before `main.ts` |
| `src/identity.ts` and migration 0091, `src/games/sproto_standalone_auth.ts` | `hub-identity` | `hub-social`: one call each in `account.sign_out` and `account.reset_confirm`, or presence would outlive a password reset, and one in the deletion of an account. `hub-inventory`: one call in that deletion |
| `src/inventory.ts` and migration 0092, `src/item_catalog.gen.ts`, `server/data/items.json`, `scripts/build-items.mjs`, `src/pets.ts`, `src/pet_catalog.ts`, `server/data/follower-pets.json`, `src/item_grant.ts` and `src/loadout.ts` (both removed) | `hub-inventory` | |
| `src/sproto_duel.ts`, `src/games/{racer_match,pb_world,arcade_coop,stage_relics}.ts` | `hub-inventory`, for its one hook in each | Party rooms for these games come in Phase 4 |
| `src/friends.ts`, `party.ts`, `party_travel.ts`, `social_presence.ts`, `src/games/hub_social_schema.ts`, `src/chat_guard.ts`, `src/games/coop_match.ts` | `hub-social` | |
| `src/hub_match.ts` | `hub-inventory`: the worn look in the roster, and its signal | |
| `server/modules/lua/social_hooks.lua` (new) and its line in `server/Dockerfile` | `hub-social`. Nakama never calls the JavaScript hook for `ListFriendsOfFriends`, so this one is Lua | |
| `server/modules/vendor/{pb,coop,racer,sproto}-sim.js` and their `.pin.json` | none of the four | Generated from a game's commit. The session that releases that game's change refreshes them, and the hub and the game go out together. The People's Bitcoin's fix that keeps unknown items in a character works online only after its bundle is refreshed |
| `src/schema.ts` | nobody | New migrations are registered from the area's own file with `HubSchema.register` |
| `src/game_registry.ts`, `src/game_registry.gen.ts`, `src/games/hub_game_ref.ts` | `hub-registry` | |

## Plaza

| File | Owner | Others |
|---|---|---|
| `apps/hub/src/core/` (engine, graphics, touch, keyboard), `src/v2/`, `src/guide/`, `src/style.css`, `src/login.css`, `src/realms/` | `hub-touch` | `hub-inventory`: the two new pets in `src/v2/pets.json` and `src/v2/pet-gestures.ts`, their line in the comment of `src/v2/pets.ts`, and the skeleton of Kennel Pup in `apps/hub/test/pet-motion.test.ts` |
| `apps/hub/src/core/relics.ts` | `hub-inventory` | |
| `apps/hub/src/{auth,login,travel,signin,reset}.ts`, `apps/hub/src/signin.css`, the log-in part of `apps/hub/hub/index.html` | `hub-identity` | `hub-touch`: the graphics hint in `portalUrl` (`travel.ts`), built in pull request #263. `hub-identity` adds it to the way back from sign-in, `hub-social` to the party trip ([registry-sdk-touch.md §8.3](registry-sdk-touch.md#83-graphics-hint)) |
| `apps/hub/src/boot.ts` | `hub-identity` | `hub-touch`: its start-up lines, which merge first |
| `apps/hub/src/menu.ts` | `hub-inventory` | `hub-touch`: its changes merge first. The items panel is a file of its own, `apps/hub/src/items-panel.ts`, and `menu.ts` only mounts it |
| `apps/hub/src/net/{plaza,protocol,remoteWorld}.ts` | `hub-inventory`: other players' worn look | `hub-social`: in `plaza.ts` only, the option `prefer` that brings a party to its leader's plaza ([social-travel.md §14](social-travel.md#14-files)). It touches the options and `placeOnce`, not the look |
| `apps/hub/src/config.ts`, `apps/hub/play/sproto/`, the Crown in the root `README.md` | `hub-inventory`: the neutral names ([items-rewards.md §16](items-rewards.md#16-for-the-owner-to-confirm)) | |
| `apps/hub/src/social/` | `hub-social` | |
| `apps/hub/src/remotes.ts` | `hub-touch` | `hub-inventory`: the title under the name, after `hub-touch` has merged |
| `apps/hub/vite.config.ts` | `hub-touch` | `hub-inventory`: the alias for `@metaverse/hub-sdk/inventory` |
| `apps/hub/src/chat.ts` | `hub-social`: hiding blocked players | `hub-touch`: its change merges first |

## Tests, scripts and docs

| File | Owner | Others |
|---|---|---|
| `package.json` in the root, the `test` line | `hub-identity`, once: it replaces the list of `apps/hub/test` files with a runner that reads the folder, as `server/test/unit/run.ts` does | Nobody edits this line. It is one line, so two additions always conflict. Tests in `server/test/unit`, `games` and `pg` are found by folder too |
| `package.json` in the root, `test:contracts` | the session that releases 0.17.0 | The SDK tests of all areas are already in it |
| `package.json` in the root, `test:rt` | `hub-social`: also runs `server/test/rt/party.test.ts`. Today it runs one file by name | |
| `server/test/dup/suite.ts` (it calls each file by hand) | `hub-identity`: the call of `dup/identity.ts` | `hub-inventory`: the call of `dup/inventory.ts`, right after `runPets` |
| `server/test/dup/migrations.ts` | `hub-identity`: splits `POST_PB_TABLES` into one name per line and adds `progress_import` | `hub-inventory`: its own changes. `hub-social`: adds `party_travel`. Both new tables have a `game_id` column, and `test:dup` fails in CI until they are in this list |
| `server/test/dup/{pets,hub_gate,hold}.ts`, the item checks in `server/test/dup/audit.sql`, `server/test/unit/follower-pets.test.ts` | `hub-inventory` | |
| `server/test/pg/game_ref.test.ts` | `hub-inventory` | An area whose boot step needs its own migration adds that call to `LATER_STEPS`. On a merge conflict, keep every entry |
| `server/test/pg/samples.ts` (runs `contract/<area>.json` on the server's SQL) | `hub-inventory` | `hub-social`: short ids of other people in a sample |
| `server/test/pg/rig.ts` | `hub-social`: a stand-in for Nakama's `user_edge` table | `hub-identity`: connections that can wait for each other's locks (`Pg.session()`), and Nakama's real column types for `users` |
| `server/test/dup/identity.ts`, `server/test/pg/identity*.ts` | `hub-identity` | `hub-social` and `hub-inventory`: their own tables in the list of `pg/identity_erase.test.ts`, and their own boot steps in `LATER_STEPS` of `pg/identity_upgrade.test.ts`. `hub-social`: the friend and direct chat in `dup/identity.ts`, which its hooks close to a session |
| `server/test/pg/samples.test.ts`, `apps/hub/test/support/open-plaza.ts` | `hub-identity` | `hub-social` and `hub-inventory`: their own area in `AREAS`, and a stand-in for each of their names that the shell uses |
| `server/test/unit/harness.ts` | `hub-identity`: fakes for `sessionLogout`, `sessionDisconnect`, `streamUserList`, `base64UrlDecode`, `secureRandomBytes`, `base16Encode`, and for social's `friendsAdd`, `friendsDelete`, `friendsBlock`, `streamCount`, all in its first small pull request | `hub-social` tells the owner, before that pull request, what its four must answer. Later changes go to the owner as a request |
| `server/test/unit/game_registry.test.ts` | `hub-registry` | `hub-social`: `party` in the list of prefixes that are no game's, because `party.join` is no game's room |
| `server/test/dup/{accounts,standalone}.ts` | `hub-identity`: `auth_at` in the four exact comparisons, and unlinking an email is now `account_claimed` | `hub-social`: the one `GET /v2/account` in each reads the database instead, because its new hook refuses that call |
| `deploy/Caddyfile`, `deploy/systemd/metaverse-mail.service`, `scripts/mail-worker.mjs`, `scripts/mail/` | `hub-identity` | |
| `deploy/scripts/list-deleted-accounts.sh`, `deploy/scripts/restore-postgres.sh`, `docs/operations/live-state-and-restore.md` | `hub-identity`, with the test in `scripts/restore-postgres.test.mjs`. The last three had no owner; the orchestrator said yes | |
| `docs/CONTRACTS.md` | the session that releases 0.17.0 | Each area: its own rows |
| `docs/migration-allocations.md` | | Each area: its own row |
| `docs/contracts/<area>.md` | the area's session | A change that another area relies on needs that session's yes |
| `registry/games.json` | `hub-registry` | `hub-inventory`: the neutral name in Sproto Duel's `goal` |

## When an RPC changes

The contract, the sample in `contract/<area>.json`, the mock and the server change in one pull request. The samples run against both the mock and the server, so a change to only one of them fails.
