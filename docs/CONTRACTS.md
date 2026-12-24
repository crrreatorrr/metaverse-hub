# Cross-repo contracts

This page indexes what the hub and the nine games depend on each other for. It lists:

- the numbered contracts C1–C14 that code comments cite
- what each kind of change forces in other repos
- the migration id ranges
- the game registry, how to add a game, and the games' server bundles
- names that are easy to mix up

The SDK rows in §2 and the SDK globals in §5 were checked against `main` of the hub and every game repo on 2026-12-08; the rest was last checked on 2026-11-08. When code and this page disagree, the code wins: fix this page in the same PR.

The contracts for accounts, items, friends, parties, SDK 0.17.0 and touch are in [contracts/](contracts/README.md), one page per area. They were agreed on 2026-12-23. Until an area's session has merged, its page describes a plan, not the server.

## 1. Contracts C1–C14

The numbers come from the frozen "CONTRACT" section of the hub's realtime plan. That plan is not in this repo. [realtime.md](realtime.md) restates the rules without the numbers. The meanings below are taken from the comments that cite them. Every file path is in metaverse-hub unless a repo is named.

| # | Contract | Owner | Key files (where it is cited) |
|---|---|---|---|
| C1 | **Ids.** Game ids (`ctx.vars.game`, matchmaker `properties.game`, label `game`), match module names and RPC names. RPC ids added since the realtime contract are prefixed by their owner (`hub.`, `chat.`, `friends.`, `social.`, `party.`, `sproto.`, `fighter.`, `pb.`, `coop.`, `racer.`); older ones such as `profile.get`, `portal.enter` and `tickets.*` have no prefix ([realtime.md](realtime.md#ids)). Notification codes above 0 are the hub's: 1001 is `session_superseded` (`play_lease.ts`), 1100–1119 belong to friends and parties ([social-travel.md §4.5](contracts/social-travel.md#45-notifications)). | hub | `server/modules/src/hub_games.ts:6`, `games/pb_rpcs.ts:1`, `packages/hub-sdk/src/types.ts`; sproto-duel `src/net/protocol.ts:9` |
| C2 | **Unknown; cited nowhere.** Guess: file ownership, where game agents do not edit `tsconfig.json`, `append-vendor.mjs`, `package.json`, `nakama.d.ts`, `sproto_nakama.d.ts`, `schema.ts` or `rpcs.ts` ([realtime.md](realtime.md#adding-a-games-server-code)). | hub | none |
| C3 | **Build order and typings.** Game files in `server/modules/src/games/` compile after the hub files. `vendor/*.js` bundles are appended in alphabetical order. Extra Nakama typings go in `games/<game>_nakama.d.ts` by interface merging only. | hub | `server/modules/append-vendor.mjs:3`, `games/pb_nakama.d.ts:1` |
| C4 | **Game registry and migrations.** `HubGames.register({ game, matchmaker })` routes the one matchmaker hook and the RT hooks by game. `HubSchema.register` adds migrations inside the game's id range (§3). | hub | `hub_games.ts:1`, `main.ts:146`, `rt_hooks.ts:3`, `schema.ts:3345`, `games/sproto_arcade.ts:8`, `server/test/dup/migrations.ts:129`, `server/test/unit/scaffold.test.ts:82`, `docs/m6-server-prep.md:7` |
| C5 | **Registrations in `InitModule`.** A game adds `registerMatch` / `registerRpc` calls only between its `// >>> game:` markers in `main.ts`. Every handler is a top-level named function, because Nakama finds handlers by global name. | hub | `main.ts:259`, `games/pb_world.ts:327` |
| C6 | **Server-paid Tickets.** Matches credit Tickets only through `HubEconomy` with `srv_*` reasons and sealed, deterministic idempotency keys. `tickets.earn` rejects `srv_*`. A `peoples-bitcoin` session's `tickets.earn`, `tickets.spend`, `tickets.sell` and `session.event` are always refused (`server_reason`, `server_only`): only `pb_world` does those. `sproto_wins` is written by the server only. | hub | `server_economy.ts:1`, `rpcs.ts:598`, `packages/hub-sdk/test/sdk.test.ts:293` |
| C7 | **Labels and placement.** An authoritative label is JSON with `game` and `kind`. `HubShards.place` picks the least-full open instance. A new match shows in `matchList` about 1 s after `matchCreate`. | hub | `shards.ts:2`, `hub_rpcs.ts:2`, `games/pb_world.ts:1`, `games/pb_rpcs.ts:5`, `server/test/games/sproto_arena.test.ts:153`; sproto-duel `src/net/protocol.ts:245` |
| C8 | **Opcodes are per match.** Each match owns its whole opcode space. | hub | `docs/games/sproto-arena.md:39` |
| C9 | **SDK realtime API.** `realtimeFromSdk(sdk)` and `MatchHandle` (`joinMatch`, `joinViaRpc`, `addMatchmaker`, `rpc`). Game transports are adapters over `MatchHandle`. | hub (`packages/hub-sdk`) | peoples-bitcoin `src/net/hubTransport.ts:1`; sproto-duel `src/net/HubLobby.ts:2`, `src/net/transport.ts:196`; nobu `tests/sdk-vendor.test.js:113` |
| C10 | **Unknown; cited nowhere.** Guess: session scopes (`ctx.vars` `hub` vs `game`, [realtime.md](realtime.md#scopes)), the one rule section no other number covers. | hub | none |
| C11 | **Offline module harness.** `server/test/unit/harness.ts` runs `InitModule` in `node:vm` against a fake `nk`. Game agents add `server/test/games/*.test.ts`. | hub | `server/test/unit/harness.ts:1` |
| C12 | **goja runtime limits.** `localcachePut` takes scalars only. Each match VM evaluates the whole `index.js`, so vendor bundles build content lazily, on first use. | hub | `chat_guard.ts:151`, `games/pb_world.ts:233`; peoples-bitcoin `scripts/build-sim-bundle.mjs:10`, `src/server/host.ts:194` |
| C13 | **Public boards and the NOBU trial rules.** Gear-free trials that are always eligible, per-layout variants, integer ms, floors and ceiling, one submit per variant per 5 s. | hub | `leaderboard.ts:6`, `schema.ts:1828`, `rpcs.ts:581`, `docs/m3-server-prep.md:5`, `docs/realtime.md:168`, `packages/hub-sdk/src/createHubSdk.ts:326`, `packages/hub-sdk/src/types.ts:251`; nobu `src/config/trials.js:6`, `tests/trials-bounds.test.js:37` |
| C14 | **Plaza chat moderation.** `HubChat` RT before-hooks (validation, rate limit, mute, filter), `game.chat_mute` and `game.chat_report`. | hub | `chat_guard.ts:1`, `schema.ts:1857` |

`C3` and `C4` also appear in Sproto-Coop-Battle. docs and in this repo's Coop files (`games/coop_protocol.ts:7`, `games/coop_sim.d.ts:1`). Those are **Coop's own phase labels**, not these contracts (see §5).

## 2. Change matrix

### `packages/hub-sdk` changes → re-sync all 9 games

Every game keeps its own vendored copy in `vendor/hub-sdk`, which `VENDOR.md` describes. SDK changes are additive only: new fields and methods are optional, so old copies keep working. Release order: merge here first, then re-vendor from hub `main`, one game per PR.

In this repo:

- `npm run build:sdk-iife` refreshes `packages/hub-sdk/SOURCE.pin.json`. `npm test` runs `build-sdk-iife.mjs --check`.
- Between releases the version ends in `-dev`, and the vendor script refuses to copy it. How to release is in [registry-sdk-touch.md §7.1](contracts/registry-sdk-touch.md#71-the-command).
- With a release, bump the version in the root `README.md` and `packages/hub-sdk/README.md`.

Then in each game: `npm run vendor:sdk -- <game-repo>` (`scripts/vendor-sdk.mjs`). It copies `dist/`, the IIFE (`dist/hub-sdk.iife.js`, global `HubSDK`), `README.md`, `package.json` and `SOURCE.pin.json`, and rewrites the header of `VENDOR.md`.

The last release is 0.16.1 (`packages/hub-sdk/RELEASED.json`). The source is `0.17.0-dev`. On 2026-12-23 every game's `main` vendors 0.16.1, from hub commit `b67ac08`. To copy a release again, use a checkout of its commit: the source on `main` is newer, and the scripts refuse it.

| Game | Extra steps after the vendor script |
|---|---|
| HPOS10I | `tools/qa/originality_allow.txt` pins the SDK lines that name another game's id (denylist term #425). Re-pin the moved line numbers, then run `tools/qa/originality_scan.sh .`. |
| NOBU | none |
| The People's Bitcoin | `tests/sdk-hash.test.ts` pins the SDK version and a sha256 over the vendored files. Update both. |
| Sproto Duel | none |
| Sproto Fighter | Fighter also keeps the SDK source, which the vendor script does not copy. In a checkout of the released commit, the one `VENDOR.md` names (`b67ac08` for 0.16.1), and never from `main`: copy `packages/hub-sdk/src` into `vendor/hub-sdk/src` and `packages/hub-sdk/scripts/copy-third-party.mjs` into `vendor/hub-sdk/scripts/`, then run `npm run build:hub-sdk` in Fighter: it rebuilds the ESM `dist/` from `src/` with Fighter's own `vendor/hub-sdk/tsconfig.build.json` and should leave `dist/` unchanged. Update the notes below the `VENDOR.md` header. |
| Sproto Arcade | Run Arcade's own `node tools/vendor-hub-sdk.mjs <path-to-metaverse-hub>`, which runs the vendor script, checks the IIFE `vendor/hub-sdk/dist/hub-sdk.iife.js` (global `HubSDK`) against `SOURCE.pin.json`, rewrites the notes below the `VENDOR.md` header and refreshes the `?v=` script keys. The pages load only the IIFE. |
| Sproto Coop Battle | The game loads the IIFE (`vendor/hub-sdk/dist/hub-sdk.iife.js`, global `HubSDK`). `scripts/build.mjs` pins the version (0.16.1 today) and the IIFE sha256 and refuses a copy that differs, so update `scripts/build.mjs` and `docs/coop-hub.md` too. |
| Sproto Open World | Its `vendor/hub-sdk/VENDOR.md`. The game imports only the `/feedback` and `/core` entries. It needs 0.10.0 or later for its own game id. |
| Sproto Racer | Its `vendor/hub-sdk/VENDOR.md`. The game needs 0.11.0 or later for its own game id. It uses the session, the cloud save and feedback. `init` reads the account's existing Relics. It grants none of its own. |

In-game feedback (`docs/feedback.md`) lives in the SDK from 0.7.0. Each game calls `installFeedback` with its own pause, context and theme adapter; the window, the screenshot and the transport come from the vendored copy.

Game ids, Relic ids and events are additive too. An older SDK drops ids it does not know, so it hides newer Relics.

### Answers to a queued write → only codes 0.16.1 knows

The SDK keeps `session.event`, `tickets.earn`, `tickets.exchange`, `tickets.spend` and `tickets.sell` in the browser until the server answers. All games on the hub origin share that queue, and the game a player opens next sends the other games' rows too. Every game has SDK 0.16.1 (checked 2026-12-23), which **deletes the row for good** when it gets an error code it does not know. A newer SDK in another game cannot prevent that.

| The server answers | SDK 0.16.1 | Use it when |
|---|---|---|
| `rate_limited`, `too_soon`, `maintenance`, or an HTTP error status | keeps the row | the same write can pass later, for example while a feature is switched off |
| `session_closed`, `not_game_session` or `unauthorized` | keeps the row | the session is the problem |
| `rpc_failed` | keeps the row | something unexpected failed. `HubRpc.guard` answers this by itself, with `status: 500` |
| any other code | **deletes the row** | this write must never be paid, for example `amount_over_rule` or `bad_event` |

- The caps (`session_ticket_cap`, `daily_ticket_cap`, `verse_cap`) and `insufficient_tickets` are in the last group on purpose: the player is told at once, and the write is not paid later. So are `server_reason` and `server_only`, because only the game's server may make those writes.
- The rule covers any RPC a later SDK puts in the queue. Flag codes such as `online_off` or `exchange_off` are fine on other RPCs, never on a queued one.
- Both outbox databases, `hub-outbox` and `hub-outbox-scoped`, stay at version 1. 0.16.1 opens version 1, and a browser refuses that once a newer SDK has raised it.
- Tests: `packages/hub-sdk/test/outbox-0.16.test.ts`, which runs the real 0.16.1 script, `queuedWriteCodes` in `sdk-0.16.test.ts` for the SDK source, and the last block of `server/test/unit/ticket_rpc_guards.test.ts`.

### Game simulation changes → rebuild, vendor, pin, check

When a hosted game's simulation changes:

1. Rebuild the bundle in the game repo and merge it there first.
2. Copy the bundle (and its pin) into `server/modules/vendor/`.
3. Update the constants the match compares against.
4. Run the hub's check script.

| Bundle (hub file) | Game | What changes the version | Rebuild in the game | Hub pin and check |
|---|---|---|---|---|
| `pb-sim.js` (global `PbSim`, `PB_SIM_VERSION`) | The People's Bitcoin | `scripts/simHash.mjs`: the first 16 hex of sha256 over every `.ts` and `.json` file under `src/sim`, `src/server`, `src/config`, `src/data` and `src/net/protocol.ts`, comments included, except `src/config/assets.manifest.json` (client only) | `npm run build:sim -- --out ../metaverse-hub/server/modules/vendor/pb-sim.js` | `server/modules/vendor/pb-sim.pin.json` (`commit`, `simVersion`, `bundleSha256`, `bundleBytes`, `build`); `node scripts/check-pb-sim-version.mjs` checks it and that the bundle calls no locale API goja lacks, and `server/test/games/pb_world_guard.test.ts` (in `npm test`) runs the same check. No comparison with PB `main` yet. The version is in the bundle header, `pb.worlds` reports it, and the world refuses a HELLO whose `sim` differs (peoples-bitcoin `src/server/host.ts:739`). |
| `sproto-sim.js` (global `SprotoSim`, `SPROTO_SIM_VERSION`) | Sproto Fighter | `scripts/build-sim-bundle.mjs:19-26`: sha256 of the esbuild output of `src/net/serverEntry.ts` and everything it imports (most of `src/sim`, plus `src/net/*`). Renames and file moves count. Comments and whitespace do not (`legalComments: 'none'`). | `node scripts/build-sim-bundle.mjs --out <hub>/server/modules/vendor/sproto-sim.js`. It also rewrites `src/net/simVersion.ts`, and Fighter's `--check` fails while that file is stale. | `server/modules/vendor/sproto-sim.pin.json` (`fighterCommit`, `simVersion`); `node scripts/check-sproto-sim-version.mjs` (workflow `sproto-sim-version.yml`: push, PR, daily) |
| `coop-sim.js` (globals `Sim`, `SproAI`, `CoopProtocol`, `MANIFEST`) | Sproto Coop Battle | Any byte of `public/js/{manifest,sim,ai,net-protocol}.js` changes the per-file and bundle sha256. `contentSha256` changes only when `CoopProtocol.contentManifest` output changes. The 40 goldens in `tests/fixtures/sim-goldens.json` guard behaviour. | `npm run build:server-sim` (`build/coop-sim.js`, `build/coop-sim.pin.json`) | `server/modules/vendor/coop-sim.pin.json`, plus the `CoopProto` constants in `games/coop_protocol.ts`; `node scripts/check-coop-sim-version.mjs` (in `ci.yml` and `coop-sim-version.yml`: push, PR, daily). It compares with Coop `main`. |
| `racer-sim.js` (globals `RacerSim`, `RACER_SIM_VERSION`) | Sproto Racer (online races, `sproto_racer` match) | `scripts/build-server-sim.mjs`: the first 16 hex of sha256 over the bundle body, so anything `src/sim/server-entry.js` imports: `src/sim`, the match host and wire format in `src/net`, `src/roster.js`, `src/items.js`. The wire version (`NET_VERSION`, `"5"`) changes by hand when a message changes shape. | `npm run build:server-sim` (`build/racer-sim.js`, `build/racer-sim.pin.json`, `src/sim/version.js`); the game's `npm test` fails while they are stale | `server/modules/vendor/racer-sim.pin.json`, plus the `RacerProto` constants in `games/racer_protocol.ts`; `node scripts/revendor-racer.mjs <checkout>` writes all three and `server/test/games/racer_match.test.ts` (in `npm test`) checks them. No comparison with Racer `main` yet. |

Bundles the hub does **not** host yet. Each game keeps its own version check:

| Bundle (game repo) | Game | What changes the version | Game-side guard |
|---|---|---|---|
| `dist/duel-sim.server.js` (`DuelSim`, `DUEL_SIM_VERSION`) | Sproto Duel | The first 16 hex of sha256 over the esbuild body of `src/sim-core/server.ts`: `src/sim-core` and the whole `CONFIG` it imports | `npm run check:server-sim`, 23 goldens in `tests/golden/` |
| `dist/arcade-sim.server.js` (`ArcadeSim`, `ARCADE_SIM_VERSION`) | Sproto Arcade | The first 16 hex of sha256 over the bundle body. `tools/build-server-sim.mjs` extracts it from `game.js` and the shared classic scripts in `legacy.html` load order (`density-attacks.js`, `phase-powerups.js`, `sprite-hitboxes.js`, `levels.js`, `arena-effects.js`, `codebreak.js`) plus `runtime/story/*` | `node tools/build-server-sim.mjs --check` (fails when the bundle or `runtime/story/sim-version.js` is stale), `qa/golden/story-*.json` |

Sproto Duel's online 1v1 is hosted, but as a relay and referee (`games/sproto_arena.ts`) that does not run `DuelSim`. Its contract is `NET_VERSION` `"2"`, which must equal `sproto-duel/src/net/protocol.ts`.

## 3. Migration id ranges

`schema.ts` (`MIGRATIONS`) and game files (`HubSchema.register`) share one numbered sequence. The runner refuses an unapplied id below the highest recorded id, so PRs merge and deploy in id order. Migrations are forward-only and additive. The source of truth is the comment at `server/modules/src/schema.ts:3344-3364`.

| Ids | Owner | Registered by | Used |
|---|---|---|---|
| 0001–0010 | hub base | `schema.ts` | 0001–0003, 0005–0010 (0004 reserved, never used) |
| 0011–0012 | hub (C4 range) | `schema.ts` | `0011_ranked_scores`, `0012_chat_moderation` |
| 0013–0019 | peoples-bitcoin | `games/pb_*.ts` | none yet |
| 0020–0024 | sproto (Sproto Duel) | `games/sproto_arena.ts` | `0020_sproto_pvp` |
| 0025–0029 | sproto-arcade | `games/sproto_arcade.ts` | `0025_sproto_arcade` |
| 0030–0035, 0037 | hub, above every reserved range | `schema.ts` | `0030_m6_item_grants` … `0035_hub_v_coin`, `0037_hub_life_medal` |
| 0036 | reserved for NOBU treats | none | unused |
| 0038 | proposed by an unmerged Shooter patch | none | unused, do not take |
| 0039 | sproto-shooter and sproto-coop-battle | `games/shooter_applied_migrations.ts` | `0039_sproto_shooter_coop` |
| 0040 | sproto-shooter | `games/shooter_applied_migrations.ts` | `0040_shooter_boss_receipt` |
| 0041 | sproto-coop-battle | `games/coop_rewards.ts` | `0041_coop_boss_receipt` |
| 0042 | hub | `schema.ts` | `0042_server_flags` (`game.server_flags`, read by `src/flags.ts`) |
| 0043 | hub | `schema.ts` | `0043_hpos10i_core_live` (takes the HPOS10I Core off the 0033 hold) |
| 0044 | peoples-bitcoin (owner godmode) | `games/pb_godmode.ts` | `0044_pb_godmode` (`game.godmode_user`, `game.godmode_topup`, the `godmode` ledger kind) |
| 0045–0058 | see `docs/migration-allocations.md` and the comments above `REGISTERED` in `schema.ts` | | |
| 0059 | hub | `games/hub_feedback.ts` | `0059_feedback` |
| 0060 | hub | `schema.ts` | `0060_hub_exchange` (`game.exchange_tickets_hub`, the Wallet tab's hub-scope exchange) |
| 0061 | hub | `schema.ts` | `0061_relic_unhold` (releases the held Genesis Block Shard, Tidebreaker Belt and four pets; promotes their pending claims) |
| 0062 | hub | `schema.ts` | `0062_hub_exchange_open` (turns the `hub_exchange` flag on: the plaza exchange is open) |
| 0063 | sproto-coop-battle | `games/coop_rewards.ts` | `0063_coop_settle_fingerprint` (`game.settle_coop_clear` labels receipts with the vendored Coop sim fingerprint `fb9f2679…`; no row or amount changes) |
| 0071 | sproto-coop-battle | `games/coop_rewards.ts` | `0071_coop_combat_fingerprint` (updates the live settlement fingerprint to `d1ca2efc…`; no row or amount changes) |
| 0072 | sproto-coop-battle | `games/coop_rewards.ts` | `0072_coop_mecha_fingerprint` updates the live settlement fingerprint to `1bdabcab…` for the new boss behavior. Existing rows and payout amounts stay intact. |
| 0073 | sproto-coop-battle | `games/coop_rewards.ts` | `0073_coop_transform_fingerprint` updates the live settlement fingerprint to `9c1841f6…` for eight-second transformations. Existing rows and payout amounts stay intact. |
| 0075 | sproto-coop-battle | `games/coop_rewards.ts` | `0075_coop_wire_fingerprint` updates the live settlement fingerprint to `3fddedd1…` for Coop main `4f142a78` (input batches, snapshot deltas). Existing rows and payout amounts stay intact. |
| 0064 | hub | `games/hub_feedback.ts` | `0064_feedback_check` |
| 0065 | sproto-shooter | `games/shooter_applied_migrations.ts` | `0065_shooter_campaign_fingerprint` (`game.settle_shooter_clear` labels receipts with the vendored campaign fingerprint `73c6eb0f`; no row or amount changes) |
| 0066 | sproto-shooter | `games/shooter_applied_migrations.ts` | `0066_shooter_campaign_artifact` (live verification allowlist matches the vendored campaign bundle `4968fa64…` / `73c6eb0f`; no row or amount changes) |
| 0067 | sproto-shooter | `games/shooter_applied_migrations.ts` | `0067_shooter_campaign_bundle` (live allowlist matches campaign bundle `ae9ede47…` / `73c6eb0f`; Arena fingerprint `e749d2fd`; no row or amount changes) |
| 0068 | sproto-shooter | `games/shooter_applied_migrations.ts` | `0068_shooter_campaign_allowlist` (live allowlist matches campaign bundle `735b6da5…` / `73c6eb0f` from `2608511e`; Arena fingerprint `e749d2fd`, sha256 `a2cc1707…`; no row or amount changes) |
| 0069 | sproto-shooter | `games/shooter_applied_migrations.ts` | `0069_shooter_campaign_level_bundle` (live allowlist matches campaign bundle `ab175aae…` / `73c6eb0f` from `7db4fc4f`; Arena fingerprint `e749d2fd`, sha256 `493290c9…`; no row or amount changes) |
| 0070 | sproto-shooter | `games/shooter_applied_migrations.ts` | `0070_shooter_campaign_later_levels` (live allowlist matches campaign bundle `7ba57e42…` / `73c6eb0f` from `1fd01820`; Arena fingerprint `e749d2fd`, sha256 `2b799f2c…`; client `0d604fe8` names that commit and sha; no row or amount changes) |
| 0076 | sproto-shooter | `games/shooter_applied_migrations.ts` | `0076_shooter_campaign_boot_split` (live allowlist matches campaign bundle `bcfdba3e…` / `73c6eb0f` from `ccaa836d`, byte-identical to `1fd01820`'s apart from the baked commit; Arena fingerprint `e749d2fd`, sha256 `528ec266…`; client `3cf28f37` names that commit and sha; no row or amount changes) |
| 0077 | sproto-open-world | `games/sproto_open_world.ts` | `0077_sproto_open_world` (widens `game_session`, `auth_ticket`, `play_lease.surface` and `game.claim_play_lease`; no Relic, Ticket or score row) |
| 0078 | sproto-shooter | `games/shooter_applied_migrations.ts` | `0078_shooter_campaign_sidearms` (live allowlist matches campaign bundle `63c65024…` / `dfb46fb6` from `fd97966`; campaign fingerprint moves from `73c6eb0f` in issue, private work, verified settlement and `settle_shooter_clear`; Arena fingerprint `e749d2fd`, sha256 `2959802d…`; no row or amount changes) |
| 0079 | hub | `games/hub_feedback.ts` | `0079_feedback_check_prompt` (a check run keeps the owner's prompt and the model picked beside Check: `feedback_run.prompt`, `feedback_run.model`) |
| 0080 | hub | `games/hub_feedback.ts` | `0080_feedback_run_live` (a check run's live report and the owner's messages to it: `feedback_run.activity`, `feedback_run.steer`, `game.feedback_run_message`) |
| 0081 | sproto-racer | `games/sproto_racer.ts` | `0081_sproto_racer` (widens `game_session`, `auth_ticket`, `play_lease.surface` and `game.claim_play_lease`; no Relic, Ticket or score row; a session reads the account's existing Relics) |
| 0085 | sproto-shooter | `games/shooter_applied_migrations.ts` | `0085_shooter_wager_refund` (refunds every Shooter wager still held, once, after the Shooter left the hub; drops no table or row) |
| 0086 | sproto-coop-battle | `games/coop_rewards.ts` | `0086_coop_roster_fingerprint` (labels new cooperative clears with the expanded roster fingerprint `3699a753…`) |
| 0087 | hub | `games/hub_relic_rule_order.ts` | `0087_relic_rule_order` (`game.relic_for_event` orders its rule pick: most match keys, then rule_key, then relic_id; no rule or stored row changes) |
| 0088 | sproto-coop-battle | `games/coop_rewards.ts` | `0088_coop_full_roster_fingerprint` (labels new cooperative clears with the full-roster fingerprint `215e37df…`; no row or amount changes) |
| 0089 | sproto-coop-battle | `games/coop_rewards.ts` | `0089_coop_same_day_best_time` (a faster clear of a boss already paid today lowers the board time; no Ticket or receipt changes) |
| 0090 | hub | `games/hub_game_ref.ts` | `0090_game_ref` (`game.game_ref` and `game.board_ref`: the SQL lists of games become foreign keys and lookups, §4; no existing row changes) |
| 0093 | hub | `games/hub_social_schema.ts` | `0093_hub_social` (friends, parties and travelling together: nine new tables with functions of their own, three switches, all off; no existing row changes. Never before 0091) |
| 0094 | hub | `checks.ts` | `0094_result_check` (`game.result_check`, the queue of online matches that are played again, with three functions and three switches, all off; no existing row changes. [contracts/result-checks.md](contracts/result-checks.md)) |
| 0095 | sproto-fighter | `games/fighter_records.ts` | `0095_fighter_duel` (`game.fighter_duel` and `game.fighter_duel_record`: one row for every finished online duel; no wager, Ticket or existing row changes) |
| later | see `docs/migration-allocations.md` | | It is the list of record. Check open PRs before taking an id. |

The game ranges (0013–0029) predate the runner's ordering rule. A game that needs a new migration now takes the next id above the highest recorded one, as 0039–0044 did.

## 4. The games

### The registry

`registry/games.json` is the one list of games. The hub client, the SDK, the server module, the scripts and the deploy config all read it, or a file generated from it. Never add a game id to a list by hand.

This is not `HubGames.register` (C4), which only routes matchmaking and realtime hooks to a game's server code.

| File | What it is |
|---|---|
| `registry/games.json` | The data. Edit this. |
| `registry/games.schema.json` | Its shape, with a description of each field. |
| `registry/permanent.txt` | Generated. Every id, slug, wallet, Relic, board and feedback prefix that has ever shipped. Lines are only ever added. |
| `*.gen.ts`, `*.gen.sh`, and blocks between `>>> … (npm run registry)` and `<<<` | Generated. Never edit these. |
| `packages/hub-sdk/SOURCE.pin.json` | Generated: the hashes of the SDK's sources, one of which holds the game ids. |

`npm run registry` rebuilds everything. `npm run registry:check` changes nothing and fails when a generated file is stale, the data is invalid or a permanent fact has changed. It is part of `npm test`, so CI runs it; `npm test` also checks the SDK pin. After a merge conflict in a generated file, take either side and run `npm run registry`.

### Fields

| Field | Meaning | Can it change? |
|---|---|---|
| `id` | Stored in sessions, wallets, saves, scores and Tickets | **Never** |
| `status` | `live`, or `retired` for a game that left | `live` → `retired` only |
| `name`, `shortName` | Shown to players. `shortName` is for tight places and defaults to `name` | Yes |
| `slug` | Path under `/play/` and on the play host. It also names `VITE_GAME_URL_<SLUG>` and `GAME_COOP_<SLUG>`, in capitals with `_` for `-` | **Never** once deployed |
| `category` | Genre, for menus | Yes |
| `entry` | `ring` (a plaza portal) or `cabinet` (a choice in the Bar) | Yes, with the matching placement |
| `mature` | 18+: the plaza asks once before launching | Yes |
| `seats` | Most players in one match or world; 1 is single player | Yes |
| `online` | `null`, or the match name, its `create`, `join` and `resume` RPCs, and the `game.server_flags` key that turns it on | Yes, with the server code |
| `touch` | What touch alone can do today: `none`, `menus`, `most` or `full` | Yes |
| `sdkMin` | Oldest SDK that works for this game, not the version it vendors | Yes |
| `trust` | Highest trust its rewards may use: `none`, `reported` (the client says so) or `verified` (the server saw it). Nothing reads it yet | Yes |
| `wallet` | Has a Ticket wallet | `false` → `true` only |
| `relic` | The Relic this game grants, or `null` | **Never** once granted |
| `boards` | Its leaderboards: `mode` (`asc` keeps the lower value, `desc` the higher, `incr` adds), `writer`, `sdk` (listed in the SDK's `BOARD_IDS`) and `feedsMeta` (counts toward HUB RANKING) | Add boards; retire them, never remove them |
| `feedbackPrefix` | Stored in feedback ids such as `COOP-0042` | **Never** |
| `menu` | `order`, the texts (`cabinetBlurb` is the Bar picker's longer line), the color and `boardTab`, the button on the Bar's Verse board | Yes |
| `source` | Repo, its build artifact, and its GitHub Pages URL | Yes |

The order of `games` is the stored order: wallet and presence answers follow it. Add new games at the end. `menu.order` sets what players see.

On the server, ask `GameRegistry`. Four questions sound alike:

| Call | True for | Use it for |
|---|---|---|
| `isLive(id)` | live games | travel, presence, feedback, posting scores |
| `canOpenSession(id)` | live games and `vcoin` | sessions, tickets, events, leases |
| `walletIds()` | games with a Ticket wallet, `sproto-shooter` included | Tickets and the exchange to Verse |
| `isKnown(id)` | every game, retired ones too | stored rows only, **never** a session, ticket, event or lease |

`sproto-shooter` is refused everywhere a session is involved: its reward rule is still in the database, so a session would grant a Relic that was closed on purpose. `vcoin` still opens sessions, as it always has.

Some lists stay handwritten because they hold more than ids: Relic amounts, art and order, dialogue, ring placement and cabinet art. Types and tests make them fail when a game is missing. Items and the rules that grant them are in one file, `server/data/items.json` ([contracts/items-rewards.md](contracts/items-rewards.md)). One old list is left as it was because nothing uses it: the `score_best_board` CHECK (its table is no longer written).

### In the database

`game.game_ref` (`id`, `wallet`) and `game.board_ref` (`id`) hold the ids the database accepts. Foreign keys, `game.claim_play_lease` and the two wallet functions check against them, so a new game with no Relic or Tickets needs **no migration**. Any other game needs one for its rules (step 4 below).

- `0090_game_ref` fills both tables with every id the old lists accepted.
- At each boot, after the migrations, the server adds ids its registry has and the tables lack, and turns a wallet on. It never deletes a row or turns a wallet off, so an older server that starts later removes nothing.
- When nothing is missing, boot writes nothing. If the step fails, the boot fails, as with a failed migration, and the container starts again.
- That step runs after **all** migrations. A migration that writes a row for a new game or board (an `item_rule`, a score) must first insert the id itself: `INSERT INTO game.game_ref (id, wallet) VALUES ('…', false) ON CONFLICT (id) DO NOTHING`, and the same for `game.board_ref`. Otherwise the foreign key refuses the row and the server does not start.
- A later migration that touches the five foreign keys keeps their names (`game_session_game`, `auth_ticket_game`, `game_beaten_game`, `item_rule_game`, `ranked_score_board`) and can run twice: the test suites replay migrations.

### How to add a game

1. Append it to `registry/games.json`. Use an id and slug you can keep forever.
2. Run `npm run registry`, and commit `registry/permanent.txt` with the other generated files.
3. Add what is handwritten: a ring in `apps/hub/src/realms/plaza/config.ts` or cabinet art in the Bar, and dialogue. `npm run typecheck` and `npm test` name what is missing.
4. If it grants a Relic or pays Tickets, write one migration with its rules in `game.event_rule`. If it grants items, or an item can be used in it, add them to `server/data/items.json` and run `npm run items`: no migration. A new Relic also goes into both CHECKs in that migration (`relic_claim_known`, `relic_claim_pending_known`), into `RELIC_IDS` in the SDK, and into `RELIC_ORDER` and the Relic query in `hub_match.ts`. A unit test names the one that is missing. A game that calls `tickets.earn` also needs its reasons in the SDK mock (`MOCK_EARN_RULES` in `packages/hub-sdk/src/earnRules.ts`).
5. If it plays online, add its server code ([realtime.md](realtime.md#adding-a-games-server-code)).
6. The plaza opens `https://play.<domain>/<slug>/`. Set `VITE_GAME_URL_<SLUG>` in the plaza's build only for a page somewhere else, or empty to show "Coming soon". Set `GAME_COOP_<SLUG>=1` on the server only if the game needs cross-origin isolation.
7. Bump the SDK, because `GameId` gained an id. Re-vendor it into the new game first; the others can wait, since an older SDK ignores ids it does not know.
8. Deploy the server before the plaza, so the first ticket finds the id in the database.

### How to retire a game

Replace its entry with `id`, `"status": "retired"`, `wallet`, `relic` and `boards`, and a `name` if it had a wallet. Leave it where it is in the list. It leaves the menus, pages and redirects, and opens no new session. Its stored sessions, Tickets, Relics and scores stay valid, players can still spend its Tickets, and its slug and feedback prefix stay reserved.

### Bundles and hosting

| Game | Game id | Hub entry (slug) | Repo | Server bundle | Hosted on the hub |
|---|---|---|---|---|---|
| HPOS10I | `hpos10i` | ring, Green Hill Zone (`hpos10i`) | crrreatorrr/HPOS10I | none | no game match; boards and Relics through the SDK |
| NOBU: Saviour Dog | `nobu` | ring, The Kennel (`nobu`) | crrreatorrr/nobu | none | no game match; trial boards (C13) |
| The People's Bitcoin | `peoples-bitcoin` | ring, The White House (`peoples-bitcoin`) | crrreatorrr/peoples-bitcoin | `pb-sim.js` | **yes**: `pb_world` match (100-player worlds), `pb.worlds` |
| Sproto Duel | `sproto` | ring, The Castle (`sproto-duel`) | crrreatorrr/sproto-duel | `duel-sim.server.js` (not vendored) | relay and referee only: `sproto_arena` match, `sproto.room_*` RPCs |
| Sproto Fighter | `sproto-fighter` | Bar cabinet (`sproto-fighter`) | crrreatorrr/Sproto-Fighter | `sproto-sim.js` | **yes**: `sproto_duel` match (online 1v1 with replay verification and wagers); `fighter.room_create` and `fighter.room_join` (private rooms with a code); a room for two friends of a party ([social-travel.md §7.2](contracts/social-travel.md#72-sproto-fighter)); `fighter.record` (a player's own wins and losses) |
| Sproto Arcade | `sproto-arcade` | Bar cabinet (`sproto-arcade`); the page with `#t=` is `legacy.html` | crrreatorrr/Sproto-Arcade | `arcade-sim.server.js` (not vendored: `sproto_arcade_coop` is a lockstep relay and runs no sim; `3f198d98` builds `ARCADE_SIM_VERSION` `947909cee9b92309`, sha256 `3122e67f8b4952851470dca488779e55d91036fb931da7c51adb2fbe5b56c12d`, 1.2 MB, with `ArcadeSim.coop`) | no |
| Sproto Coop Battle | `sproto-coop-battle` | Bar cabinet (`sproto-coop-battle`) | crrreatorrr/Sproto-Coop-Battle. | `coop-sim.js` | **yes**: `sproto_coop` match (banked four-seat play), `coop.*` RPCs |
| Sproto Open World | `sproto-open-world` | ring, Sproutvale in front of the Bar (`sproto-open-world`) | crrreatorrr/Sproto-Open-World | none | no: session, `save.get` / `save.put`, `session.close`, lease, presence and feedback only. No Relic, Tickets or boards |
| Sproto Racer | `sproto-racer` | ring, The Paddock beside Sproutvale (`sproto-racer`) | crrreatorrr/Sproto-Racer | `racer-sim.js` | **yes, behind the `racer_online` flag (off)**: `sproto_racer` match (online races, six karts, no Tickets), `racer.version`, `racer.room_*`, `racer.online_count`, `racer.metrics` ([games/sproto-racer-online.md](games/sproto-racer-online.md)); a room for two to six friends of a party ([social-travel.md §7.3](contracts/social-travel.md#73-sproto-racer)). No Relic of its own: session, `save.get` / `save.put` (time-trial records, under 16384 bytes), `session.close`, lease, presence and feedback. `profile.get` / `init` return the Relics the account already owns. No Tickets or boards. Car and character unlocks are not mapped here |

Portal pages are resolved in `apps/hub/src/games.ts`. Ring placement is in `apps/hub/src/realms/plaza/config.ts`. `npm run fetch:game -- <slug>` pulls a dev build.

## 5. Naming traps

- **`sproto_duel.ts` is Sproto Fighter.** `server/modules/src/sproto_duel.ts` registers the `sproto_duel` match, which is Sproto Fighter's online 1v1.
- **The `SprotoDuel` namespace is Sproto Fighter too.** It is defined in `sproto_duel.ts`.
- **`sproto.dev_replay` is a Fighter RPC.** It is registered at `main.ts:230` and handled by `SprotoDuel.rpcReplay` in `sproto_duel.ts`. Every other `sproto.*` RPC (`sproto.room_create`, `sproto.room_join`, `sproto.online_count`, …) belongs to Sproto Duel.
- **`sproto_arena.ts` is Sproto Duel.** `server/modules/src/games/sproto_arena.ts` (match `sproto_arena`, game id `sproto`) is Sproto Duel's online duel.
- **Sproto Fighter's in-game title is "Sproto Arena".** Its `AGENTS.md` says so; it is not the `sproto_arena` match.
- **Sproto Duel's game id is `sproto`.** Its slug and repo are `sproto-duel`, but `sproto-duel` is never a game id.
- **SDK globals differ by case.** The hub's IIFE, `vendor/hub-sdk/dist/hub-sdk.iife.js` in every game (Arcade and Coop load it), sets `HubSDK`. `installHubSdk()` sets `window.hubSdk` for HPOS10I's JavaScriptBridge.
- **Arcade's hub mode lives in `legacy.html`.** It holds the hub link and story mode. `index.html` is the Machine Trials prototype, and it redirects any `#t=` ticket to `legacy.html`.
- **The Coop repo name ends in a dot; the game id does not.** The repo is `Sproto-Coop-Battle.` and the game id is `sproto-coop-battle`.
- **Labels that look like contract numbers but are not:**
  - Coop's phases C0–C5 (`docs/coop-*.md` there; `coop_protocol.ts:7` "C4 wire contract", `coop_sim.d.ts:1` "C3 server bundle")
  - hub phases H0, H1, H2-C, H3-C
  - HPOS10I QA ids such as `PHY-C2`
  - plaza model names such as `C1-mountain`
- **HPOS10I's copy of `docs/higgsfield-workflow-guide.md` differs on purpose.** One table row leaves out The People's Bitcoin, because HPOS10I's originality scan bans the word "bitcoin" (term #425). The owner chose to keep this difference (2026-11-09). When you sync the guide, skip that line in HPOS10I rather than adding an allowlist exception.

## 6. `effects` in `InitResult` (decision, 0.9.0)

`effects` is kept, not removed. `portal.enter` stores `HubEffects.resolve(game, relics, ranked)`
(`server/modules/src/effects.ts`, compiled and live) on the game session, and `init` returns it.
**Today it is always `{}`.** They would come from the slots of the old M3 loadout (docs/m3-server-prep.md), which was never
switched on and is gone since 0092. What a player wears now comes from `inventory.get` and `worn`
([contracts/items-rewards.md](contracts/items-rewards.md)), and never fills `effects`. (Until 2026-12-23 this section said that `init` returns the effects of all owned
Relics. The code does not do that.) Games should keep reading Relics from
`relics` and owned items from `items`, and treat `effects` as an optional bonus that may be empty;
no game may require a key in it.

