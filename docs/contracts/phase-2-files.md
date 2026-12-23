# Phase 2: who owns which file

Four sessions build at the same time: `hub-identity`, `hub-inventory`, `hub-social` and `hub-touch`. Every file they touch has one owner here. When a contract names a different owner for a shared file, this page is right.

**The rule.** The owner may change the file as needed. Anyone else makes only the edits listed for them here, and keeps them small. An edit that is not listed goes to the owner as a request.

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

- The migration runner refuses an id below the highest one already applied, so 0091 to 0093 merge and deploy in this order. If a later one is ready first, the two sessions swap numbers in [migration-allocations.md](../migration-allocations.md) before either merges.
- The three server sessions can all start after step 2. They work at the same time and only merge in order.
- `hub-social` calls `game.login_ok` from 0091. Until `hub-identity` has merged, it works on a branch that contains 0091.

## The four shared files

| File | Owner | What others may change |
|---|---|---|
| `packages/hub-sdk/src/types.ts` | `hub-identity` | Nothing. The optional members for all areas are already in it |
| `packages/hub-sdk/src/createHubSdk.ts` | `hub-identity` | Nothing. All areas are already wired |
| `apps/hub/src/core/shell.ts` | `hub-touch` | `hub-identity`: the 18+ question in `launch` and `travel`, and sign-out. `hub-social`: mount the social screens, pass `travel` and `confirm` through `travel()`, look for a held seat at start |
| `server/modules/src/main.ts` | `hub-identity` | `hub-inventory` and `hub-social`: only inside their own block, below |

**Blocks in `main.ts`.** Three separate places, so that three branches do not change neighbouring lines. Each session adds its own block with these marks, once above `InitModule` for the handlers and once inside it for the registrations:

| Marks | Handlers go after | Registrations go after |
|---|---|---|
| `// >>> area: identity` … `// <<< area: identity` | `rpcAccountClaim` | `account.claim` |
| `// >>> area: inventory` … `// <<< area: inventory` | `rpcSessionHeartbeat` | `session.heartbeat` |
| `// >>> area: social` … `// <<< area: social` | the last handler, just above `InitModule` | the `ChannelMessageRemove` hook |

The boot steps go after `SprotoDuel.expireAllHeldAtBoot`, one line each: first inventory's `sync`, then social's reset of `seen_at`.

## Hub SDK

| File | Owner | Others |
|---|---|---|
| `src/live.ts`, `liveFeatures.ts`, `visit.ts`, `sessionState.ts`, `progress.ts`, `progressImport.ts`, `ticket.ts`, `storage.ts`, `env.ts`, `features.ts` | `hub-identity` | |
| `src/index.ts`, `src/entry/core.ts`, `src/entry/progress.ts` | `hub-identity` | |
| `src/mock/hub.ts`, `core.ts`, `refuse.ts`, `types.ts`, `src/entry/mock.ts`, `contract/core.json`, `test/contract.test.ts`, `examples/sample-game/` | `hub-identity` | `hub-inventory`, `hub-social`: their own seeding call in `contract.test.ts`, their own steps in the sample game |
| `src/mock/identity.ts`, `contract/identity.json`, `test/{visit,session-state,progress-import}.test.ts` | `hub-identity` | |
| `src/inventory.ts`, `src/entry/inventory.ts`, `src/mock/items*.ts`, `contract/items.json`, `test/inventory.test.ts`, `src/earnRules.ts` | `hub-inventory` | |
| `src/social.ts`, `src/entry/social.ts`, `src/realtime/friends.ts`, `src/mock/social.ts`, `contract/social.json`, `test/social.test.ts` | `hub-social` | |
| the rest of `src/realtime/` | `hub-social` | |
| `src/touch/`, `src/entry/touch.ts`, `test/touch.test.ts`, `scripts/build-touch-iife.mjs` | `hub-touch` | |
| `package.json` (`version`), `README.md`, `scripts/{vendor-sdk,build-sdk-iife}.mjs` | the session that releases 0.17.0 (step 7) | `hub-touch`: its section of the README |
| `src/registry.gen.ts` | generated from `registry/games.json` | |
| `SOURCE.pin.json` | generated | On a merge conflict, take either side and run `npm run build:sdk-iife`. Never merge it by hand |

## Server

| File | Owner | Others |
|---|---|---|
| `src/rpcs.ts` | `hub-identity`: `profile`, `portalEnter`, `recoveryCreate`, `recoveryRedeem`, `accountClaim`, the log-in, refresh and link hooks | `hub-inventory`: `sessionEvent`, `grantEvent`, `failBody`, `mapError`, and the worn look in `profile`. `hub-social`: the `travel` branch in `portalEnter`, one line after a plain `open_portal`, one line in `sessionClose` |
| `src/features.ts` | `hub-identity` creates it | Each `HubFeatures.add` line is in the area's own file, not here |
| `src/nakama.d.ts` | `hub-identity` | `hub-social`: the friends calls, `streamCount` and its hooks |
| `tsconfig.json` | `hub-identity` | The others: their own file names. `inventory.ts` goes after `pets.ts`; social's four files go just before `main.ts` |
| `src/identity.ts` and migration 0091, `src/games/sproto_standalone_auth.ts` | `hub-identity` | `hub-social`: one call in `account.sign_out` |
| `src/inventory.ts` and migration 0092, `src/item_catalog.gen.ts`, `server/data/items.json`, `scripts/build-items.mjs`, `src/pets.ts`, `src/pet_catalog.ts`, `server/data/follower-pets.json`, `src/item_grant.ts` and `src/loadout.ts` (both removed) | `hub-inventory` | |
| `src/sproto_duel.ts`, `src/games/{racer_match,pb_world,arcade_coop,stage_relics}.ts` | `hub-inventory`, for its one hook in each | Party rooms for these games come in Phase 4 |
| `src/friends.ts`, `party.ts`, `party_travel.ts`, `social_presence.ts`, `src/games/hub_social_schema.ts`, `src/chat_guard.ts`, `src/games/coop_match.ts` | `hub-social` | |
| `src/schema.ts` | nobody | New migrations are registered from the area's own file with `HubSchema.register` |
| `src/game_registry.ts`, `src/game_registry.gen.ts`, `src/games/hub_game_ref.ts` | `hub-registry` | |

## Plaza

| File | Owner | Others |
|---|---|---|
| `apps/hub/src/core/` (engine, graphics, touch, keyboard), `src/v2/`, `src/guide/`, `src/style.css`, `src/login.css`, `src/realms/` | `hub-touch` | |
| `apps/hub/src/core/relics.ts` | `hub-inventory` | |
| `apps/hub/src/{auth,login,travel,signin,reset}.ts`, the log-in part of `apps/hub/hub/index.html` | `hub-identity` | `hub-touch`: the graphics hint in `portalUrl` (`travel.ts`), which merges first |
| `apps/hub/src/boot.ts` | `hub-identity` | `hub-touch`: its start-up lines, which merge first |
| `apps/hub/src/menu.ts` | `hub-inventory` | `hub-touch`: its changes merge first. The items panel is a file of its own, `apps/hub/src/items-panel.ts`, and `menu.ts` only mounts it |
| `apps/hub/src/social/` | `hub-social` | |
| `apps/hub/src/chat.ts` | `hub-social`: hiding blocked players | `hub-touch`: its change merges first |

## Tests, scripts and docs

| File | Owner | Others |
|---|---|---|
| `package.json` in the root (the `test` lines) | the last session to merge | Each adds its own test files to the end of the line |
| `server/test/pg/rig.ts` | `hub-social`: a stand-in for Nakama's `user_edge` table | |
| `server/test/dup/{accounts,standalone}.ts` | `hub-identity`: `auth_at` in the four exact comparisons | |
| `deploy/Caddyfile`, `deploy/systemd/metaverse-mail.service`, `scripts/mail-worker.mjs`, `scripts/mail/` | `hub-identity` | |
| `docs/CONTRACTS.md` | the session that releases 0.17.0 | Each area: its own rows |
| `docs/migration-allocations.md` | | Each area: its own row |
| `docs/contracts/<area>.md` | the area's session | A change that another area relies on needs that session's yes |
| `registry/games.json` | `hub-registry` | `hub-inventory`: the neutral name in Sproto Duel's `goal` |

## When an RPC changes

The contract, the sample in `contract/<area>.json`, the mock and the server change in one pull request. The samples run against both the mock and the server, so a change to only one of them fails.
