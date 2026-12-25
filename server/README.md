# Server

Nakama, Postgres, and Caddy for the hub. Economy RPCs live in the TypeScript runtime under `modules/`, compiled into the Nakama image.

| Service | Image | Host port | Role |
| --- | --- | --- | --- |
| Postgres | `postgres:16.8-alpine` | 5432 | Nakama plus the `game` schema (relics, ledger, recovery codes). |
| Nakama | built from `Dockerfile` (`heroiclabs/nakama:3.41.0`) | 7349 gRPC, 7350 HTTP, 7351 console | Device and username auth, portal tickets, relic grants. |
| Caddy | `caddy:2.10.2-alpine` | 8080 | `/v2` proxy with CORS for a game on another port. |

The database password is `localdb`. The Nakama server key is `defaultkey`. The HTTP key is `localhttpkey`. Those are local dev values, not production secrets. The HTTP key stays on the Nakama process. Game and hub bundles do not contain it. A portal ticket is redeemed with custom authentication and the server key. Write RPCs reject a call that has no user id.

People's Bitcoin has an owner godmode: accounts in `game.godmode_user` get their `peoples-bitcoin` Ticket wallet raised to a set amount on every balance read (`modules/src/games/pb_godmode.ts`, migration `0044_pb_godmode`). Only `deploy/scripts/godmode.sh` adds accounts; see `deploy/README.md`. Locally: `docker compose exec -T postgres psql -U postgres -d nakama -c "INSERT INTO game.godmode_user (user_id, tickets) SELECT id, 333333333 FROM users WHERE username = '<name>'"`.

## Accounts

The hub opens on a sign-up / log-in page. Accounts use Nakama's email auth with a username:

- **Sign up** authenticates this device's guest, then calls `account.claim` with `{ username, email, password }`. That sets the username, links the email and password, and unlinks the guest's devices, so the Relics and Verse the guest already had stay on the account and the device id no longer opens it. If the guest already has a password, the client creates a fresh account with `authenticate/email?create=true&username=…` instead.
- **Log in** is `authenticate/email?create=false&username=…` with an empty email and the password.
- Usernames are 3–20 of `a-z 0-9 _ -`, lowercased. Passwords are 8–128 characters. The email is a backup address and is **not verified** yet.
- `account.claim` returns `bad_username`, `bad_email`, `bad_password`, `username_taken`, `email_taken`, or `account_claimed`.
- A before-hook on email auth forces `vars.scope = "hub"`, the same rule as device auth, so a client cannot mint itself a game-scoped session.
- Linking or unlinking a device or an email, and deleting the account, need a session whose scope is exactly `hub`. Before-hooks answer `not_hub_session` to a game page's token, which could otherwise link a login of its own and keep hub access. `account.claim` and `recovery.redeem` change logins on the server and are not affected.
- The hub keeps the refresh token in `localStorage` and refreshes on load, so a game round trip does not ask again. Compose sets `session.refresh_token_expiry_sec` to 30 days (production: 7 days, `deploy/nakama/config.yml`). The refresh before-hook writes `vars` at the top level of the refresh request.

## Run it

```bash
docker compose up --build
```

From the repo root, `npm run dev` proxies `/v2` to port 7350. Open http://127.0.0.1:5173/hub/ and walk into the Castle. The mock arena is http://127.0.0.1:5173/play/sproto/.

Duplication tests, against this compose stack:

```bash
docker compose up --build -d
npm run test:dup
```

The suite lives in `server/test/dup/`. `cases.ts` is the only table you add to. M1 covers `session.event` for Tinubu's Crown (`sproto.boss_defeated` → `tinubu_crown`) and `tickets.exchange` (10 Tickets = 1 Verse, 50 Verse per game per UTC day). `FIGHTER_FLOWS` covers Sproto Fighter (migrations 0009 and 0061): `fighter.story_level_complete` with world 1 (first story enemy, Halloween 2008) → live `tidebreaker_belt` (live since `0061_relic_unhold`), and a `fighter_win` exchange. `ARCADE_FLOWS` covers the Breakwater Coin, and `COOP_FLOWS` covers migration 0045: `coop.stage_clear` with stage 1 → `marina_anchor` (live, God Mode included, no Tickets). Append a relic or exchange row to `M2_FLOWS`, or a `{ kind: 'purchase', defId, priceVerse }` row to `M7_FLOWS`, and the same idempotency, race, forged-request, wallet, and fault cases run for it. Purchases call `store.buy` with `{ defId, key }` and need `HubFault.apply` at `purchase.before_rpc` and `purchase.after_commit`.

`server/test/dup/audit.sql` must return no rows. The suite runs it after every case. CI runs it again after the job. `HUB_FAULT_INJECT=1` in this compose file arms nothing by itself; only rows in `game.fault_arm` (inserted by the suite) pause or abort a grant. Leave that flag unset on a production deploy.

Postgres-only economy tests, with no Nakama:

```bash
HUB_PG_PORT=5432 npm run test:pg
```

`server/test/pg/` loads the built module in the offline harness and sends every `nk.sqlQuery` / `nk.sqlExec` to a Postgres 16 reached with `psql` (`HUB_PG_HOST`, `HUB_PG_PORT`, `HUB_PG_USER`, `PGPASSWORD`). Each file gets a throwaway database `hub_pg_<name>` with all migrations applied by the real runner, then drives the real RPC handlers and SQL functions, races them on separate connections, and runs `audit.sql`. It covers the hub's own economy rules (caps, idempotency, promotion); it does not replace `test:dup`, which also covers Nakama auth, HTTP and fault injection. It prints `test:pg NOT RUN` and exits 0 when Postgres is not reachable (`HUB_PG_REQUIRED=1` makes that a failure). `PG_PART=2/3` runs the second of three parts; CI runs all three at the same time. Never point it at a database you care about.

Hub-scope wallet (migration `0060_hub_exchange`): `tickets.balances {}` lists the Ticket balance and today's remaining Verse cap for all eight games, and `verse.exchange { game, tickets, key }` exchanges one game's Tickets from a hub session. It shares the `economy:<user>` lock, the `verse:<game>` bucket and the idempotency table with `tickets.exchange`, so the two together never pass 50 Verse per game per UTC day. HPOS10I exchanges only through the hub RPC. The exchange is open: 0042 seeded the `hub_exchange` launch flag off and migration `0062_hub_exchange_open` turns it on for everybody when it is applied. That migration runs once, so a restart never changes the row. To close the exchange, `UPDATE game.server_flags SET state = 'off', updated_at = now() WHERE key = 'hub_exchange'` (or narrow it with an allowlist or percent); it stays that way across restarts. While the flag is off for an account, `verse.exchange` answers `exchange_off` and `tickets.balances` reports `exchangeEnabled: false`, so the Wallet tab shows "Not open yet". Cases: `server/test/dup/hub_exchange.ts` (group `hub-exchange`) and `server/test/pg/hub_exchange.test.ts`.

Shared items (migration `0092_hub_inventory`, [contract](../docs/contracts/items-rewards.md)): `server/data/items.json` holds every item, which Relic brings which items, and the rules that grant items. After a change run `npm run items` and commit the generated files; the server writes them to `game.item_def`, `game.item_from_relic` and `game.item_rule` at its next start. `inventory.get` lists what an account owns and wears, `loadout.equip` changes what it wears, and `session.event` answers with `granted_items`. For operators:

- **Switch one reward off:** `UPDATE game.item_rule SET enabled = false WHERE item_id = '…'`. A restart leaves it off.
- **Take an item back:** `SELECT game.revoke_item('<user id>', '<item id>', '<reason>')`. The account cannot earn it again. To undo that, insert the `item_owned` row (source `meta`) and a `grant_item` ledger row with the same `ref_id`.

Cases are in `server/test/pg/inventory_*.test.ts` and `server/test/dup/inventory.ts` (`DUP_ONLY=inventory npm run test:dup`).

Sprotel's pet shelf (migration `0084_pet_ticket_store`): `pets.store {}` lists the pets sold for Tickets and `pets.buy { pet, price, key }` buys one from a hub session, debiting the catalog price from the account's game wallets (largest first) and writing the `item_owned` row. Pepe Bull costs 10 Tickets and is owned only this way. The migration turns the `pet_buying` flag on; to close the shelf, `UPDATE game.server_flags SET state = 'off', updated_at = now() WHERE key = 'pet_buying'`. Details are in `docs/follower-pets.md`; cases are in `server/test/pg/pet_store.test.ts`.

Checked results (migration `0094_result_check`, `modules/src/checks.ts`): a queue for online matches that a worker plays again from their recorded inputs, with the RPCs `check.claim` and `check.done` for that worker only. The flags `check_arcade`, `check_duel` and `check_pays` are off. The calls, the limits and the counts for the owner are in `docs/contracts/result-checks.md`; cases are in `server/test/pg/result_checks.test.ts`.

Three groups in `server/test/dup/gated.ts` stay pending until the matching code is present, then they run and must pass:

- SDK outbox: export `HUB_OUTBOX_DB` (`hub-outbox`) and use `indexedDB` in `packages/hub-sdk/src/live.ts`.
- Seq rejects: table `game.event_rule`.
- Per-session Ticket cap: SQL function `game.session_ticket_cap()`.
- Mock daily buckets: `serverNow` on `HubSdkEnv`, read by the mock in `createHubSdk.ts`.

## Realtime

The module also runs the plaza and the games' online pieces. The full guide, including how a game adds its match, RPCs and migrations, is [docs/realtime.md](../docs/realtime.md).

| Piece | Where |
| --- | --- |
| Plaza match `hub` (100 per shard, 10 Hz, zone deltas, 20 s rejoin grace); shard 1 starts at boot | `modules/src/hub_match.ts` |
| `hub.join` (least-full placement, 6/min), `chat.report` (10/h) | `modules/src/hub_rpcs.ts`, `shards.ts` |
| Chat guard on `ChannelJoin` / `ChannelMessageSend` (rooms `hub.<shard>`, validation, mute, filter, rate limit); edits and removals rejected | `modules/src/chat_guard.ts`, `chat_words.ts` |
| Single matchmaker hook routing by `properties.game`; `MatchmakerAdd` scope check; client `MatchCreate` rejected | `modules/src/rt_hooks.ts`, `hub_games.ts` |
| Public boards: `score.submit` → `HubBoards.submit`, `leaderboard.top` (NOBU per level in ms, from unranked sessions) | `modules/src/leaderboard.ts` |
| Ticket calls for match handlers (`srv_*` reasons; `tickets.earn` rejects them from clients). People's Bitcoin Tickets, shop trades and quest grants come only from here and `HubRpc.grantEvent`: its client's `tickets.earn`, `.spend`, `.sell` and `session.event` are always refused | `modules/src/server_economy.ts` |
| Game files (Sproto Duel `sproto_arena`, PB `pb_world`), compiled through tsconfig `include` | `modules/src/games/*.ts` |

Migrations `0011_ranked_scores` (`game.ranked_score`, `game.win_record`) and `0012_chat_moderation` (`game.chat_mute`, `game.chat_report`) are the hub's, and so is `0030_m6_item_grants` (`game.item_owned`, `game.item_rule`, the `grant_item` ledger op, and the `session.event` pet grant in `game.apply_event`; see `docs/m6-server-prep.md`). Game files register theirs with `HubSchema.register` in their reserved ranges (PB 0013–0019, Sproto 0020–0024, Sproto Arcade 0025–0029). The runner refuses an unapplied id below the highest recorded one, so deploy in id order.

Moderation is SQL for now:

```sql
-- mute a user for a day
INSERT INTO game.chat_mute (user_id, until, reason) VALUES ('<uuid>', now() + interval '1 day', 'spam');
-- newest reports
SELECT created_at, reporter, target, channel_id, text, reason FROM game.chat_report ORDER BY created_at DESC LIMIT 50;
```

Feature flags are rows in `game.server_flags` (migration `0042_server_flags`), read through `Flags.on(nk, key, userId, logger?, { onReadError? })` in `modules/src/flags.ts`. A flag's `state` is `off`, `allowlist` (the `allowlist` uuids), `percent` (a stable per-key bucket of the user below `percent`, plus the allowlist) or `on`. A missing row is off. A failed read returns `onReadError`, which defaults to false: readers of `maint` must pass `{ onReadError: true }` so a database outage keeps maintenance on. Buckets are independent per key, so a nested rollout (one flag inside another) must check both flags. Each node caches a row for 5 s. The launch flags (`hub_exchange`, `verse_store`, `diagnostics_prompt`, `maint`) are seeded `off`, with `relic_unhold` and the three retired Sproto Shooter PvP rows, which nothing reads; `0062_hub_exchange_open` then turns `hub_exchange` on. `racer_online` (Sproto Racer's online races, `docs/games/sproto-racer-online.md`) has no seeded row, which reads as off; insert the row to turn it on. Turning a flag off is the first rollback:

```sql
UPDATE game.server_flags SET state = 'allowlist', allowlist = '{<uuid>}', updated_at = now() WHERE key = 'verse_store';
UPDATE game.server_flags SET state = 'percent', percent = 10, updated_at = now() WHERE key = 'verse_store';
UPDATE game.server_flags SET state = 'off', updated_at = now() WHERE key = 'verse_store';
```

Tests: `npm test` builds the module and runs `server/test/unit/*.test.ts` and `server/test/games/*.test.ts` in `node:vm` against a fake `nk` (no Docker). Against this compose stack, `npm run test:rt` drives real sockets (plaza, chat, matchmaker scope, NOBU boards, Sproto Arcade co-op) next to `npm run test:dup`.

Runtime knobs in `deploy/nakama/config.yml`: `runtime.js_max_count 64`, `socket.max_message_size_bytes 8192`, `socket.outgoing_queue_size 256`, `match.input_queue_size 256`, `match.call_queue_size 256`. Of these, the dev compose (`docker-compose.yml`, which CI also starts) sets only `--socket.max_message_size_bytes 8192`, so a client message gets the same limit as in production instead of Nakama's 4096 default. The other four run at Nakama's defaults in dev and CI.
