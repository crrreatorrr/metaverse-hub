# Checked results

After an online match the hub can play it again from the inputs it recorded, and compare. This page is the hub's side of that: the queue, the two calls of the check worker, and what a confirmed match gives.

| Part | State |
|---|---|
| The queue: `server/modules/src/checks.ts`, migration 0094 | Built. Its three flags are off |
| The check worker, a program next to Nakama: `scripts/check-worker.mjs` | Built. Not started anywhere: that is the owner's decision ([deploy/README.md, "Checking results"](../../deploy/README.md#checking-results)) |
| Sproto Duel's records and its title: `server/modules/src/games/sproto_arena.ts` ([The record](../games/sproto-arena.md#the-record)) | Built. Off with `check_duel` |
| Sproto Arcade: the records of its co-op rooms (§2.1) and its title, Player Two | Built. Off with `check_arcade` |

Checking stands in nobody's way. What a match pays at its end it pays at once, as before. With the flags off, or with the worker stopped, every game is as it was.

## 1. The way of a match

```
HubChecks.add → waiting → claimed → settling → passed
                                  → not_confirmed
                                  → unchecked
```

| State | Meaning | Record |
|---|---|---|
| `waiting` | For the worker, not before `due_at` | there |
| `claimed` | A worker has it until `lease_until` | there |
| `settling` | Confirmed. The hub still has to give what it gives, usually in the same moment | gone |
| `passed` | Confirmed, and done | gone |
| `not_confirmed` | The replay says something else; `reason` says what | 14 days |
| `unchecked` | Three tries failed, no check file for the version came in 14 days, or too many already waited for one (§2) | 14 days, gone in the last case |

`not_confirmed` means only that there is no extra reward. Nothing is taken back and nobody is told: two honest browsers can also drift apart.

Rows go after 30 days, by an hourly clean-up that `portal.enter` starts (`game.maint_sweep`, name `result_check`), so it runs without a worker too. A row that is still `settling` stays until that is done.

## 2. Storing a match: `HubChecks.add`

For the match handlers of the two games. It never throws, and `false` changes nothing for the players.

```ts
HubChecks.add(nk, logger, {
  game: "sproto-arcade",        // registry id. Sproto Duel's is "sproto"
  matchId: ctx.matchId,         // one row per game and match id; the same id again changes nothing
  sim: "1.35.0",                // names the check file. A letter or digit, then letters, digits and . _ -, up to 64
  players: [userA, userB],      // by seat
  title: [true, true],          // by seat: can this seat earn the title with this match?
  said: { … },                  // what the pages reported
  record: { … },                // all that the check file needs
}); // true: stored
```

- **`said` and `record` hold no player ids and no names.** The row alone says who played, so that deleting an account can clear it. A match with one of the two ids in it is not stored.
- Stored only with the game's flag on for one of the two players, and with an account (an email) on one of them.
- Limits: 64 KB a record for Arcade and 512 KB for Duel; 40 matches per account in 24 hours, in either seat; 1,000 matches of both games together that wait. Above that the match is not stored, and the log says so. Matches that end in the same moment do not see each other, so the last two limits can be passed by a few.
- A match whose version has no check file yet takes no place among the 1,000. For those there are limits of their own, counted when the worker answers `no_file`: 10 per account, in either seat, and 200 per game. One more becomes `unchecked` at once, without its record. Matches of a version that has its file are never affected.
- `HubChecks.wanted(nk, logger, game, players)` answers whether a match of these two would be stored, for a match that wants to know before it keeps a record.

### 2.1 Sproto Arcade

`server/modules/src/games/arcade_coop.ts` writes down a co-op room while it runs. The record is format 1 of the game: `docs/COOP-CHECK.md` in its repository says what is in it and what the check file answers.

- **Which rooms:** both pages named the same game version in HELLO (`sim`, 16 hex digits), and `HubChecks.wanted` says yes at START. An older page names none, and its room is not written down.
- **Where:** in the memory of the match's own script engine, not in the match state. It is gone when the match closes, however it ends. No message to the players depends on it: with the flag on they get what they get with it off.
- **What is stored:** a clear that counts, with at least one seat that can earn the title. Once, when the match closes: up to 2 seconds after both players have their OUTCOME. Everything else is forgotten: a wipe, a match that was called off, reports that do not agree, a clear with nobody but idle players.
- **`title`:** in a clear that counts, the seats the hub pays: not one that was dropped, and not one that was idle. The title does not hang on the Tickets themselves. A seat whose Tickets were refused, by a daily limit or because its game session was closed, can still earn it.
- **`rejoined`** is also true when a frame is missing from a seat that stayed, up to its clear.
- **Too long:** a record that must pass 64 KB is given up while the match still runs, and the match goes on. If it ends with a clear that would have been stored, the log says `result check: sproto-arcade <match> not recorded: record of more than 65536 characters, cleared on tick <n>`, so these can be counted. The game's scripted clears need about 3.8 characters a tick, so that is a match of a little under 5 minutes.
- **Cost,** measured with a scripted clear of 227 seconds in Nakama's script engine (goja, the version in 3.41.0) on an Apple computer: about 0.06 s of processor time a match, so 4% of one core for 150 matches at once, and 0.25 MB of memory for each.

`arcade.coop_quick` takes `sim` too. A page that sends it only gets a room of the same version: the room has it in its label. A page without it takes any room, as before.

## 3. The worker's two calls

HTTP `POST /v2/rpc/<name>?unwrap=true` with a JSON body and no user, like the mail worker's. The HTTP key goes in a header, `Authorization: Basic base64(<key>:)`, because addresses are logged. A call with a user is refused, and Caddy answers 404 for `/v2/rpc/check.*` on both hosts: the worker talks to Nakama on the same machine.

**`check.claim`** takes the oldest matches that are due, and is the worker's heartbeat (`game.maint_sweep`, name `check_worker`).

```jsonc
{ "worker": "check-1", "limit": 5 }   // the name of this process; 1 to 5 rows
{ "rows": [{ "id": "…", "lease": "…", "game": "sproto-arcade", "sim": "1.35.0", "record": { … } }] }
```

A lease lasts 2 minutes. Two workers never get the same row. After the 2 minutes the next claim may take it, and then only the new lease counts. Such a row comes alone, before the ones that wait: when it was the row that stopped the worker, it uses up its own three tries and no others.

**`check.done`** gives the answer for one row.

```jsonc
{ "id": "…", "lease": "…", "outcome": "passed", "winnerSeat": 0, "ticks": 5400, "reason": "" }
{ "ok": true }                              // or { "ok": false, "error": "lease_lost" }
```

| `outcome` | Then |
|---|---|
| `passed` | The record is deleted and the hub settles the match (§4). `winnerSeat` is 0, 1 or null |
| `not_confirmed` | Kept for the count |
| `no_file` | There is no check file for `sim` yet. Back in the queue for an hour, up to 14 days, and not one of the tries. Above the limits in §2: `unchecked` |
| `retry` | A crash, the time limit or memory. Back in the queue for a minute; the third time it is `unchecked` |

- The same answer once more is harmless: the first one counts, and the reply is `{ "ok": true }` again. `lease_lost`: another worker has the row, or it is gone.
- `reason` is stored as a short code: small letters, digits and `_`, at most 40.
- A wrong body is `{ "error": "bad_json" }`.
- A game's id is not always the name of its folder on the server: `sproto` is served from `sproto-duel` (`slug` in `registry/games.json`).

## 4. What a confirmed match gives

A game names its title once, at the top level of its own file in `src/games/`:

```ts
HubChecks.setTitle("sproto-arcade", {
  itemId: "…",
  eventId: "srv.…",           // its rule in server/data/items.json matches { "checked": true }
  to: "both",                 // or "winner": only the seat that the replay names
  inventory: HubInventory,
});
```

**A game without a title gives nothing.** Both of today's are `unreleased` in the catalog: they can be given, and the Items page does not promise them ([items-rewards.md, Appendix A](items-rewards.md#appendix-a-the-rest-of-the-catalog)).

- Sproto Arcade's is `arcade_player_two_title`, "Player Two", for both.
- Sproto Duel's is `duel_spellbreaker_title`, "Spellbreaker", for the winner. Its `inventory` is its own: before the title it does what a disputed match is still owed ([The record](../games/sproto-arena.md#the-record)).

- Flag `check_pays` is read for the account that would get the title. Off: the match is only counted, and turning the flag on later gives nothing for it.
- A guest (`mayWin` false) wins no item.
- The title is given first, with the key `srv:<item>:<first 16 hex digits of sha256(match id)>`, and the row is marked after that. If the hub stops in between, it repeats the same key and nobody gets a thing twice.
- When the award fails, or the account or the flag cannot be read, the row stays `settling`. A later `check.claim` tries again, every 5 minutes and without a second replay. After a day the hub gives up: the row is `passed` with the reason `title_not_given`, and the log names the item and the accounts.

## 5. For the owner

All three flags in `game.server_flags` start `off`: `check_arcade` and `check_duel` store and check matches, `check_pays` gives the titles.

```sql
-- How it went, by reason. Weekly.
SELECT game_id, state, COALESCE(reason, '-') AS reason, count(*)
FROM game.result_check WHERE created_at > now() - interval '7 days'
GROUP BY 1, 2, 3 ORDER BY 1, 4 DESC;

-- When the worker was last here, and what waits.
SELECT now() - ran_at AS worker_seen FROM game.maint_sweep WHERE name = 'check_worker';
SELECT count(*), min(created_at) FROM game.result_check WHERE state IN ('waiting', 'claimed');
```

A deleted account: `HubChecks.erase` clears its column in every row, and the row stays for the other player ([sign-in-import.md §4.10](sign-in-import.md#410-deleting-an-account)).

Tests: `server/test/pg/result_checks.test.ts`, `server/test/pg/result_checks_items.test.ts` (with the real inventory), `server/test/pg/duel_records.test.ts` (Sproto Duel), `server/test/pg/identity_erase.test.ts`, `server/test/games/arcade_coop_records.test.ts`, `server/test/rt/arcade_checks.test.ts` (sockets on a real Nakama; with a checkout of the game also its real pages and its check file), `scripts/check-worker.test.mjs` and `scripts/caddy-headers.test.mjs`.
