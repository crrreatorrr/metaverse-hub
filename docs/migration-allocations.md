# Migration allocations

Check current main **and open pull requests** before allocating a numeric prefix.
A reserved prefix belongs to its linked work even before merge. Update this list
when merging; do not edit an applied migration's ID or statement body.

**Reserved for Phase 2, not built yet.** They merge in this order. See [contracts/phase-2-files.md](contracts/phase-2-files.md).

| Prefix | Reserved for |
| --- | --- |
| 0090 | `hub-registry`: `0090_game_ref`, branch `claude/hub-registry-43daf4` |
| 0091 | `hub-identity`: accounts, password reset, import ([contract](contracts/sign-in-import.md)) |
| 0092 | `hub-inventory`: `0092_hub_inventory`, branch `claude/hub-inventory` |
| 0093 | `hub-social`: friends, parties, travel ([contract](contracts/social-travel.md)) |

| Prefix | Allocation |
| --- | --- |
| 0050 | Historical independent pair: `0050_pb_campaign_pistol_price` (#147) and `0050_shooter_verification_queue` (#141), both merged |
| 0051 | Verification ingestion, #144 |
| 0052 | Verification jobs and leases, #150 |
| 0053 | Scoped worker gateway, #152 |
| 0054 | Atomic verification commits, #153 |
| 0055 | Deferred settlement, #155 |
| 0056 | Verification issuance/finish lifecycle companion, #156 |
| 0057 | Recovery, retention and operational cleanup, #159 |
| 0058 | Worker observations/own-proof recovery, #160 |
| 0059 | In-game feedback notes, screenshots, history and the admin row (`games/hub_feedback.ts`) |
| 0060 | `0060_hub_exchange`: hub-scope Ticket exchange function `game.exchange_tickets_hub` (gameplay plan B1), branch `claude/trusting-ramanujan-63h582` |
| 0061 | `0061_relic_unhold`: releases the held Genesis Block Shard, Tidebreaker Belt and four held pets and promotes their pending claims (gameplay plan B3), branch `claude/trusting-ramanujan-63h582`. PR #140 (Belt wording and tests) carries no migration: its Belt release is this one |
| 0062 | `0062_hub_exchange_open`: turns the `hub_exchange` server flag on, so the plaza Wallet exchange (`verse.exchange`) is open; an operator can still set it off by hand. Branch `claude/open-plaza-exchange` |
| 0063 | `0063_coop_settle_fingerprint`: rewrites the fingerprint literal inside `game.settle_coop_clear` from 0041's `f8705ec4…` to the vendored Coop sim's `fb9f2679…` (`CoopRewards.FINGERPRINT`); stored receipts and payouts are untouched. Branch `claude/open-plaza-exchange` |
| 0064 | `0064_feedback_check`: `game.feedback_run`, the queue behind the feedback admin panel's Check button (one queued-or-running run at a time), and each note's pull request link and state (`pr_url`, `pr_state`, `pr_checked_at`), #184 |
| 0065 | `0065_shooter_campaign_fingerprint`: rewrites the fingerprint literal inside `game.settle_shooter_clear` from 0048's `cea1f88b` to the vendored campaign sim's `73c6eb0f` (`ShooterRewards.FINGERPRINT`); stored receipts and payouts are untouched. Branch `claude/feedback-check-trigger` |
| 0066 | `0066_shooter_campaign_artifact`: moves the live verification allowlist (`issue_shooter_verification_run`, `shooter_verification_private_work`, `settle_shooter_verified_result`) onto the vendored campaign bundle `2215995f` / `4968fa64…` / `73c6eb0f`. Stored rows and the 20 Ticket amount stay. Branch `claude/feedback-check-trigger` |
| 0067 | `0067_shooter_campaign_bundle`: moves that allowlist from `2215995f` / `4968fa64…` onto the shared-gameplay campaign bundle `7137f558` / `ae9ede47…` (fingerprint stays `73c6eb0f`). A comment in the rewritten functions keeps those previous literals so `0066` still replays. The Arena pin in the same re-vendor is fingerprint `e749d2fd`, commit `7137f558`, sha256 `e8091d14…`. Stored rows, the 20 Ticket amount, and wager settlement stay. Branch `cursor/revendor-shooter-main-81ca` |
| 0068 | `0068_shooter_campaign_allowlist`: moves that allowlist from `7137f558` / `ae9ede47…` onto the client allowlist bundle `2608511e` / `735b6da5…` (fingerprint stays `73c6eb0f`). A comment keeps `0067`'s literals so it still replays. Arena moves to the same commit because sim sources changed; fingerprint stays `e749d2fd`, sha256 `a2cc1707…`. Stored rows, the 20 Ticket amount, and wager settlement stay. Branch `cursor/revendor-shooter-main-81ca` |
| 0069 | `0069_shooter_campaign_level_bundle`: moves that allowlist from `2608511e` / `735b6da5…` onto the campaign bundle rebuilt from Shooter main `7db4fc4f` / `ab175aae…` (#141 changed Level 1 sim source; fingerprint stays `73c6eb0f`). A comment keeps `0068`'s literals so it still replays. Arena moves to the same commit; fingerprint stays `e749d2fd`, sha256 `493290c9…`. Stored rows, the 20 Ticket amount, and wager settlement stay. Branch `claude/coop-sim-repin-a8eba28a`. This takes the number #189 reserved for the same allowlist move at the stale pin `dce559c5`; that pull request is superseded and must not merge |
| 0070 | `0070_shooter_campaign_later_levels`: moves that allowlist from `7db4fc4f` / `ab175aae…` onto the campaign bundle rebuilt from `1fd01820` / `7ba57e42…` (Levels 7-10 changed campaign level data; fingerprint stays `73c6eb0f`). A comment keeps `0069`'s literals so it still replays. Arena moves to the same commit because sim sources changed; fingerprint stays `e749d2fd`, sha256 `2b799f2c…`. The campaign client at `0d604fe8` names this commit and sha. Stored rows, the 20 Ticket amount, and wager settlement stay. Branch `cursor/revendor-shooter-coop-98f0` |
| 0071 | `0071_coop_combat_fingerprint`: re-pins `game.settle_coop_clear` from `fb9f2679…` to `d1ca2efc…` for the shared combat bundle. No stored row or payout changes. Branch `codex/coop-combat-authority` |
| 0072 | `0072_coop_mecha_fingerprint`: re-pins `game.settle_coop_clear` from `d1ca2efc…` to `1bdabcab…` for the boss transformation and Phase 2 moves. No stored row or payout changes. Branch `codex/coop-mecha-sim-pin` |
| 0073 | `0073_coop_transform_fingerprint`: re-pins `game.settle_coop_clear` from `1bdabcab…` to `9c1841f6…` for eight-second boss transformations. Stored settlements and payout rules stay intact. Branch `codex/coop-boss-polish-pin` |
| 0074 | `0074_play_lease`: M11 single active tab. Creates `game.play_lease` and `game.claim_play_lease` / `heartbeat_play_lease` / `require_lease` (`server/modules/migrations/play_lease.sql`, surfaces widened to every game id). Additive: no write RPC requires a lease yet. Branch `claude/happy-pasteur-0dhfzp` |
| 0075 | `0075_coop_wire_fingerprint`: re-pins `game.settle_coop_clear` from `9c1841f6…` to `3fddedd1…` for Coop main `4f142a78` (input batches and snapshot deltas; bundle `c4292eb9…`). Same replay-guard pattern as 0073. No stored row or payout changes. Branch `claude/happy-pasteur-0dhfzp` |
| 0076 | `0076_shooter_campaign_boot_split`: moves the Shooter verification allowlist from `1fd01820` / `7ba57e42…` onto the campaign bundle rebuilt from `ccaa836d` / `bcfdba3e…` (Shooter main `3cf28f37`'s last sim commit; bytes unchanged apart from the baked commit; fingerprint stays `73c6eb0f`). A comment keeps `0070`'s literals so it still replays. Arena moves to the same commit; fingerprint stays `e749d2fd`, sha256 `528ec266…`. Stored rows, the 20 Ticket amount, and wager settlement stay. Branch `claude/happy-pasteur-0dhfzp` |
| 0077 | `0077_sproto_open_world` (`games/sproto_open_world.ts`): adds `sproto-open-world` to the `game_session` and `auth_ticket` game checks, the `play_lease.surface` check and `game.claim_play_lease`'s surface list (0074's body otherwise unchanged). No Relic, Ticket, score or event rule. Branch `claude/laughing-cori-xeyxj3` |
| 0078 | `0078_shooter_campaign_sidearms`: moves the Shooter verification allowlist from `ccaa836d` / `bcfdba3e…` onto the campaign bundle built from `fd97966` / `63c65024…` (Shooter #158: dual-wieldable sidearms and melee), and the campaign fingerprint from `73c6eb0f` to `dfb46fb6` in `issue_shooter_verification_run`, `shooter_verification_private_work`, `settle_shooter_verified_result` and `settle_shooter_clear`. Comments keep the prior commit, sha and fingerprint so earlier migrations still replay. Runs issued against `73c6eb0f` stop verifying. Arena moves to the same commit; fingerprint stays `e749d2fd`, sha256 `2959802d…`. Stored rows, the 20 Ticket amount, and wager settlement stay. Merges after `0077` (Sproto Open World, #197). Branch `claude/shooter-repin-fd97966` |
| 0079 | `0079_feedback_check_prompt`: adds `prompt` and `model` to `game.feedback_run`, for the prompt box and model picker beside the feedback admin panel's Check button. Additive; existing runs read as no prompt and the worker's default model. Branch `claude/feedback-check-prompt` |
| 0080 | `0080_feedback_run_live`: adds `activity` (the worker's report of what the agents are doing) and `steer` (the worker passes the owner's messages on) to `game.feedback_run`, and creates `game.feedback_run_message` for the messages the owner sends to a run in flight. Additive. Branch `claude/feedback-live-runs` |
| 0081 | `0081_sproto_racer` (`games/sproto_racer.ts`): adds `sproto-racer` to the `game_session` and `auth_ticket` game checks, the `play_lease.surface` check and `game.claim_play_lease`'s surface list (0077's body otherwise unchanged). No Relic, Ticket, score or event rule. A session reads the account's existing Relics. Branch `cursor/register-sproto-racer-971f` |
| 0082 | `0082_hub_gate_hints` (`games/hub_gate_hints.ts`): fills `locked_hint_pool` on `hub_arcade_vcoin_game`, `hub_quantum_door` and `hub_hatchery` when the pool is still NULL. Requirements and actions stay. Branch `cursor/hub-bar-dialogue-a3ac` |
| 0083 | `0083_ticket_wager_fixes` (`games/hub_economy_fixes.ts`): `game.sproto_wager_hold` stops counting refunded wagers toward the Fighter pair limit; `game.apply_event` (0037's body) stores a Ticket-cap refusal under its idempotency key (with `tickets: 0`, seq advanced), answers `tickets: 0` when a paying rule paid nothing, and takes `p_no_pay` (God Mode under `trust_godmode_tickets`); the 8-argument function is dropped first. No stored row changes. Takes the number after #212's `0082_hub_gate_hints` reservation, so #212 merges first. Branch `claude/fix-all-1201` |
| 0084 | `0084_pet_ticket_store` (`games/hub_pet_store.ts`): Sprotel's pet shelf. Adds the `pet_store` Ticket ledger kind and `game.buy_pet_tickets` (hub-scope purchase of a catalog pet for Tickets, drawn from the account's game wallets, largest first), and turns the `pet_buying` flag on. Pepe Bull (10 Tickets) stops being a free starter in the same change, which is code only: no stored row changes. Branch `claude/pet-store-pepe-bull` |
| 0085 | `0085_shooter_wager_refund` (`games/shooter_applied_migrations.ts`): Sproto Shooter leaves the hub, and nothing settles or sweeps its wagers any more. Calls `game.shooter_wager_refund(match_id, 'server_shutdown')` once for every `game.shooter_wager` still `held`, which returns both 10-Ticket stakes to the players' `sproto-shooter` wallets and clears the seat locks. Drops no table, row, function or CHECK; the Shooter's applied migrations stay registered as they were. Branch `claude/remove-sproto-shooter` |
| 0086 | `0086_coop_roster_fingerprint` (`games/coop_rewards.ts`) labels new cooperative clears with the expanded roster fingerprint `3699a753…`. |
| 0087 | `0087_relic_rule_order` (`games/hub_relic_rule_order.ts`): replaces `game.relic_for_event` with 0002's body plus an `ORDER BY` (most match keys first, then `rule_key`, then `relic_id`), so the relic pick stays deterministic once an event has more than one matching relic rule. No rule or stored row changes. Takes the number after #224's `0085_shooter_wager_refund` reservation and main's `0086`. Branch `claude/server-hardening` (SRV-019) |
| 0088 | `0088_coop_full_roster_fingerprint` (`games/coop_rewards.ts`): new banked Coop clears carry the content fingerprint `215e37df…` of Coop `8bbf425` (every single and paired Sproto). Rewrites `game.settle_coop_clear`'s label only; existing receipts keep theirs. PR #242, merged with #224 |
| 0089 | `0089_coop_same_day_best_time` (`games/coop_rewards.ts`): `game.settle_coop_clear` also lowers the player's board time when a boss already paid today is cleared faster. No Ticket, receipt or stored answer changes. Branch `claude/qa-fixes-1221` |
| 0090 | `0090_game_ref` (`games/hub_game_ref.ts`): creates `game.game_ref` (every game id, and whether it holds Tickets) and `game.board_ref`, with today's 11 games (8 wallets) and 7 boards. The id lists in `game_session_game`, `auth_ticket_game`, `game_beaten_game`, `item_rule_game` and `ranked_score_board` become foreign keys under the same names (`NOT VALID`, so no table scan), the `play_lease.surface` check moves into `game.claim_play_lease`, and that function (0081's body), `game.exchange_tickets_hub` (0060's) and `game.buy_pet_tickets` (0084's) read the tables. No stored row changes. Sessions, tickets, scores, leases and wallets accept the same ids; `game_beaten` (8 ids before) and `item_rule` (4) now take any known game, and nothing writes the extra ones. `GameRef.sync` adds the id of a new game or board at boot from `registry/games.json`; a game with a Relic, Tickets or items still needs a migration for its rules ([CONTRACTS.md](CONTRACTS.md) §4). Branch `claude/hub-registry-43daf4` |
| 0092 | `0092_hub_inventory` (`inventory.ts`): the item catalog (`game.item_def`, `game.item_from_relic`) and what a player wears (`game.loadout`); new columns on `game.item_owned` (`qty`), `game.item_ledger` (`delta`, `event_type`, `trust`) and `game.item_rule` (`trust`, `enabled`, `qty`, `day_limit`, `requires`). `game.apply_event` (0083's body) grants through `game.grant_rule_items` and also grants items when a Ticket cap refuses the event; `game.apply_server_event` and `game.award_event` are for what the server decided itself. `game.owned_item_ids` reads the pairs from the table. No stored row changes. `HubInventory.sync` writes `server/data/items.json` to the tables at each boot, so a new item or rule needs no migration ([contract](contracts/items-rewards.md)). Branch `claude/hub-inventory` |

The two 0050 migrations merged independently. Their full IDs are ledger keys;
renumbering either could orphan recorded history or replay an already applied
body. The runner permits only those two exact identities to share that prefix,
ordered PB then Shooter. Their SQL concerns independent shop-price and queue
objects. Every other duplicate full ID or numeric prefix remains an error.

The existing checksum, missing-code, advisory-lock and out-of-order checks are
unchanged. Fresh databases apply both. A database with either 0050 recorded and
no later migration can apply its missing sibling while preserving recorded
checksums and `applied_at`. A database with a later recorded migration but a
missing 0050 sibling still fails closed; this patch does not authorize history
rewrites or production recovery operations. Investigate and prepare a separate
reviewed recovery before changing such a database.

All compatibility validation uses disposable GitHub Actions databases. No
production database inspection, migration application or deployment is implied.
