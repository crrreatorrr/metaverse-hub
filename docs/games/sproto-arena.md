# sproto_arena: Sproto Duel online 1v1

Server side of Sproto Duel's online mode (game id `sproto`; repo `sproto-duel`, client in `src/net/`).
Code: `server/modules/src/games/sproto_arena.ts`, and `sproto_arena_record.ts` for [the record](#the-record). Tests:
`server/test/games/sproto_arena.test.ts`; those of the record are named there. `sproto_arena_pin.test.ts` compares 57
matches around their start with what they did before a party had a room here. A change that must not touch the other
matches leaves `sproto_arena_pin.json` as it is.
It follows the realtime contract in `docs/realtime.md` (C1–C14).

## Model

The duel's simulation needs Rapier (WASM) and three.js, which Nakama's goja runtime can't run. So one
client, the **host** (picked at random per match), runs the fight, and this match **relays and referees**:

- guest `INPUT` goes only to the host, host `SNAPSHOT`s only to the guest (relayed unparsed, size-capped);
- the host reports each `ROUND`; both clients report a `RESULT` at the end;
- the match decides an `OUTCOME`. A verified or qualifying forfeit win is recorded on `sproto_wins` and does not mint Tickets (migration `0031_story_boss_tickets`).

## Opcodes

| Op | Name | Direction | Body |
|---|---|---|---|
| 1 | HELLO | c→s | `{v, staff, sim?}`; `v` ≠ `NET_VERSION` → CANCEL `version_mismatch`. `staff` must be a listed staff the player owns (`game.owned_item_ids`, which gives Fighter's Might for the Tidebreaker Belt, plus the Nobu Staff for the Breakwater Coin), read once per match; anything else, or a failed read, is the starter `duel_staff_sproto`. `sim` names the simulation the page runs, for [the record](#the-record). |
| 2 | START | s→each | `{seat, hostSeat, names, staffs, rules:"online1", seed, record?}` once both said HELLO. `staffs` are the accepted (owned) staffs; clients use these, not their own pick. `record: true` only while the match is recorded; the host's page then sends PIECE. |
| 3 | SIGNAL | c→s→peer | opaque (reserved for WebRTC) |
| 10 | INPUT | guest→s→host | `{t, f}` packed intent frames; ≤ 2 KB |
| 11 | SNAPSHOT | host→s→guest | encoded snapshot; ≤ 8 KB |
| 12 | ROUND | host→s | `{round, winnerSeat, reason, wins}` |
| 13 | RESULT | c→s | `{winnerSeat, wins, rounds}` |
| 14 | OUTCOME | s→c | `{status, winnerSeat, reason, paid:{userId:n}, balances, checking?}`. `checking: true` only on a `disputed` match that is stored for the check while a confirmed win would count |
| 15 | CANCEL | s→c | `{reason, seat?}` before START (`version_mismatch`, `join_timeout`, `opponent_left`, `room_expired`) |
| 16 | PEER | s→c | `{seat, present, graceS}` |
| 17 | PING | c→s→c | `{c}` → `{c, s: tick}` |
| 18 | FORFEIT | c→s | `{}` |
| 19 | ACCEPT | c→s | `{v, staff?}`. Quick-match accept window only. `v` is required unless this seat already sent HELLO with the matching version; a bad `v` is CANCEL `version_mismatch`. `staff` is normalised the same way as HELLO. |
| 20 | DECLINE | c→s | `{}`. Accept window only. Ends the match (see below). |
| 21 | FOUND | s→one seat | `{acceptS: 10, seat, accepted: [boolean, boolean], names: [string, string]}`. Sent to a seat when it joins a quick match, and to both seats whenever one of them accepts. |
| 22 | ACCEPT_END | s→each present seat | `{status: "declined" \| "accept_timeout", bySeat: number \| null, next: "queue" \| "lobby"}`. `next` is that seat's own next step. Nothing is paid and nothing is written to `sproto_wins` or `sproto_pvp_result`. |
| 23 | REMATCH | c→s | `{yes: boolean}`. Only while a rematch window is open (see below). |
| 24 | REMATCH_STATE | s→both | One of: `{phase: "open", waitS: 15}`, `{phase: "offered", seat, waitS: 15}`, `{phase: "started", matchId, waitS: 0}`, `{phase: "closed", reason: "declined" \| "rematch_timeout", next: "lobby", waitS: 0}`. |
| 26 | PIECE | host→s | `{n, i, g, h}` once a second in a recorded match: what both seats did in the host's game. Never relayed. (25 is the page's LOG, which the hub does not read.) |

Opcodes are per match (C8). `NET_VERSION` is `"2"`. It must match `sproto-duel/src/net/protocol.ts`.

## Accept window (quick match only)

A matchmaker pair is created in phase `accept`, not `joining`. The 10 second clock (`ACCEPT_S`) starts when the match is created. Both seats must be present and must each send ACCEPT (and a matching version, via ACCEPT or an earlier HELLO) before the clock fires. When both have, the fight starts exactly as before: phase `playing`, and each seat gets START.

Private rooms and rematch matches skip this window. Both players already chose each other, so those matches stay on the old path: phase `joining`, both HELLO, then START. They do not send or expect FOUND / ACCEPT / ACCEPT_END.

| How it ends | `status` | Who gets `next: "queue"` | Who gets `next: "lobby"` |
|---|---|---|---|
| One seat sends DECLINE, or leaves | `declined` | the other seat | the seat that declined or left (`bySeat` is that seat) |
| 10 s elapses | `accept_timeout` | each seat that sent ACCEPT | each seat that did not (`bySeat` is `null`) |

A seat that never joined does not get ACCEPT_END. If it joins after the window, `matchJoinAttempt` rejects with `declined` or `accept_timeout` (not `match_over`). Treat `declined` as "re-queue if you did not send DECLINE". Treat `accept_timeout` as lobby if you never accepted.

CANCEL is unchanged for `version_mismatch`, `join_timeout`, `opponent_left`, and `room_expired`. Those are not accept-window results.

## Rematch

After any finished outcome except `server_shutdown`, if both sockets are still in the match, the server sends REMATCH_STATE `{phase: "open", waitS: 15}`. Either seat may then:

- `{yes: true}` with no offer yet: that seat offers. Both get `{phase: "offered", seat, waitS: 15}` and the 15 s clock restarts.
- `{yes: true}` from the other seat: the server creates **one** new `sproto_arena` match (host rolled again, new seed, same two players, same seat order) and sends `{phase: "started", matchId, waitS: 0}`. A repeat yes sends the same `matchId` and does not create another match. The new match skips the accept window (`rematch: "1"`). Both join it and HELLO, then START, as a private room does. Creating the rematch mints no Tickets.
- `{yes: false}`, or either seat leaving: `{phase: "closed", reason: "declined", next: "lobby", waitS: 0}`.
- Nobody offers, or the offer is not accepted, within 15 s: `{phase: "closed", reason: "rematch_timeout", next: "lobby", waitS: 0}`.

The old match then lingers 2 s and ends. A shutdown does not open a rematch window.

## Queue leave and one match per pair

Quick match is still `addMatchmaker` / `removeMatchmaker` on the socket (2 players, `+properties.game:sproto +properties.v:2`, string properties `{game: "sproto", v: "2"}`). Leaving the queue is Nakama's `MatchmakerRemove` with the ticket the add returned. The server's `MatchmakerRemove` before-hook drops that session's queue row so the same player can search again.

`MatchmakerAdd` for `game: "sproto"` is rejected, after the usual scope check, with:

- `already_queued` — this user already has a sproto queue row for a socket that is still connected. The same session is always rejected. A different session is rejected only while `streamUserGet` still finds it on the notifications stream (mode 0, subject = that user), which is the stream every socket joins and leaves when the socket drops. A row whose session is absent is replaced by this ticket. Two live sockets that add together are serialised by the storage version: one write wins, the other reads that row and is rejected. Nakama 3.41's JavaScript runtime has no session-end hook, so the row is cleared on the next add rather than at the instant of the disconnect. There is no timed hold.
- `already_in_match` — this user is seated in a live `sproto_arena` match (quick match, private room, or a rematch that was just created).

Nakama 3.41 does not pass the matchmaker ticket into the JavaScript matched hook. The pair key is `sha256` of the sorted `t:<ticket>` values when a ticket is present, otherwise `p:<userId>:<sessionId>`. A second matched call for that key, while the match still exists, returns the same match id and does not call `matchCreate` again. If either user is already seated in a different live match, the hook creates nothing.

Joining a match while seated in a different live one is rejected with `already_in_match`.

## Online count

`sproto.online_count` with an empty payload. Caller must be a `sproto` game session (guests included); otherwise `wrong_scope`.

Response: `{online: number, queued: number, ageMs: number}`.

- `online` is the sum of `size` over at most 100 authoritative matches with `+label.kind:sproto_arena` (players already in a match, including the accept window).
- `queued` is this node's count of sproto queue rows.
- The handler recomputes at most once every 3 seconds per node. A call inside that window returns the cached counts and a non-zero `ageMs`. The RPC only reads.

## Joining

- **Quick match:** `addMatchmaker({query: "+properties.game:sproto +properties.v:2", minCount: 2, maxCount: 2,
  stringProperties: {game: "sproto", v: "2"}})`. `HubGames` routes `game: "sproto"` to `SprotoArena.onMatched`, which
  pairs two different users of the same version and starts the accept window above.
- **Private room:** `sproto.room_create {v}` → `{matchId, code}` (6 characters from `23456789ABCDEFGHJKMNPQRSTUVWXYZ`).
  `sproto.room_join {code, v}` → `{matchId}` via `+label.kind:sproto_arena +label.code:<code> +label.open:T`, or
  `room_not_found` / `version_mismatch`. The creator joins its match id directly (listings lag about 1 s).
- Only game-scope sessions of `sproto` may join (`wrong_scope` otherwise); `ctx.vars.sid` is kept per player
  for Ticket grants. Label: `{"game":"sproto","kind":"sproto_arena","v":"2","open":bool,"code":""|"ABC234"}`.
  Private rooms do not use the accept window.

### Friends of a party

A party's leader starts the trip in the plaza with one friend. Each page then asks the hub for the match, and the first
one to ask has it made (`SprotoArena.partyRoom`), with the parameter `joinS`. It is a private room without a code, for
these two and nobody else. Until the duel starts it differs from a room with a code in this:

- A player who leaves keeps their place and can come back. A new socket takes the place of the old one, and then has to
  say HELLO again.
- Both have 120 s to be there. When the second one has arrived, both have 120 s to say HELLO. Then CANCEL `join_timeout`.
- The hub ends it with CANCEL `opponent_left` when a friend is not coming (the signal `drop:<userId>`).

In the duel, a new socket that replaces an open one gets START again too. A trip also leads a page that was loaded again
back into the running duel. The guest's page can then play on, if it takes the number of its next frame and the round
from the snapshots. Everything else is as in a room with a code: the referee, the limits below and the record.

It is off until `party_duel` is on ([social.md](../social.md#running-it)). The rules, and what the page has to do, are in
[social-travel.md §7.4](../contracts/social-travel.md#74-sproto-duel). Tests: `server/test/games/duel_party.test.ts`,
`server/test/pg/duel_party.test.ts` and the Duel cases in `server/test/rt/party.test.ts`.

## Standalone session (no portal ticket)

A visitor who never entered the plaza portal still gets a session this match accepts, and only for 0-Ticket play. The portal `t:` custom-auth path is unchanged.

1. Device or email auth, as today. `beforeAuthenticateDevice` / email auth forces `{scope:"hub"}` and drops client vars.
2. That hub session calls `sproto.standalone_session` with `{"app":"sproto-duel"}`. `app` is a public marker, not a secret. Any other field is ignored. The client does not choose `scope`, `game`, `sid`, or `ranked`.
3. The server mints a token with `nk.authenticateTokenGenerate`. Its vars are exactly `{scope:"game", game:"sproto", sid:<server uuid>, ranked:"0"}`. The reply is `{token, exp, sid}`. There is no refresh token; the access token lasts `token_expiry_sec` (7200). Open the socket with this token. Refreshing the original hub refresh token stays scope `hub`.

Nakama stores those vars in the session JWT (`vrs`). Match join, `sproto.room_create`, `sproto.room_join`, and the matchmaker read `ctx.vars` from it, the same way they read a portal game token.

Rate limits are storage counters (one row per bucket, claimed with the row version so concurrent calls cannot share a slot), counted only after the marker and the hub-scope check:

| Bucket | Limit | Window |
| --- | --- | --- |
| user id | 10 | 10 minutes |
| each linked device id | 10 | 10 minutes |
| client IP (`ctx.clientIp`), when Nakama set one | 40 | 10 minutes |

A full bucket answers `{error:"rate_limited"}` and does not mint. Other errors: `unauthorized`, `wrong_scope`, `bad_json`, `bad_app`, `mint_failed`.

`ranked:"0"` does not wager and does not earn Tickets from this match: a verified or recorded forfeit win writes the cap row and, inside the caps, calls `HubBoards.recordWin` (`sproto_wins`), and never `HubEconomy.earn`. The standalone `sid` is not a `game.game_session` row, so `tickets.earn`, `session.event`, `tickets.spend`, `tickets.sell`, and `tickets.exchange` come back `session_closed` from SQL. `save.put` does not mint Tickets, Relics, or items. Sproto Fighter wagers stay on the hub session. This token's game is `sproto`, so a Fighter matchmaker ticket is `wrong_game` and never reaches `sproto_wager_hold`.

## Referee

| Situation | Outcome | Paid |
|---|---|---|
| Both RESULTs equal and a legal end: the winner has 2 wins, or leads after the last two rounds were drawn (the stale rule, e.g. W-D-D 1-0); consistent with every ROUND that arrived (at least one must), elapsed ≥ 15 s | `verified` | no (recorded on `sproto_wins` inside the caps) |
| RESULTs differ, or implausible (rounds out of order, round n before n × 2 s, wins that don't add up, a match that isn't over) | `disputed` | no |
| Both report no winner | `draw` | no |
| FORFEIT, or a player gone > 10 s (RECONNECT), or a stall (no INPUT / no SNAPSHOT for 10 s while the other streams) | `forfeit` to the other | no; the win is recorded (inside the caps) only after ≥ 1 finished round and ≥ 15 s, otherwise nothing is recorded |
| One RESULT and the other player gone for 5 s | `forfeit` to the reporter | same recording rule, no Ticket mint |
| One RESULT, the other present but silent for 15 s | `disputed` | no |
| Both gone | `both_left` | no |
| Over 10 minutes (the longest legal match, D-W-D-L-D-D, is about 514 s) | `timeout` | no |
| matchTerminate | `server_shutdown` | no |

Host gone ends the match without host migration: the guest wins by forfeit under the same rules. Online wins pay 0 Tickets for every ranked marker, and every marker goes through the same cap row before `sproto_wins`.

A ROUND can go missing across a reconnect (the client queues it since sproto-duel's online-contract fix, but older clients don't). Missing ROUNDs are not held against two agreeing RESULTs; a re-sent copy of the last ROUND is ignored.

## The record

With the flag `check_duel` on ([checked results](../contracts/result-checks.md)), the hub keeps a record of the match that
the check worker can play again with the game's own check file, `check/<sim>.js`. What stands in a record, and what the
check does with it, is `docs/DUEL-CHECK.md` in sproto-duel. The flag is off, and with it off every message is as it was.

- **When.** The host's page named its `sim` in HELLO, and `HubChecks.wanted` is true for the two players at START. Both
  STARTs then say `record: true`, and so does the START after a rejoin. A rematch is a match of its own, with its own record.
- **PIECE** counts apart from the four messages of a tick, up to 8 a tick, and only from the host's seat. Without a record it
  is an unknown message like any other.
- **INPUT** is written down as it is passed on: each frame once, with the hub tick. In a recorded match an INPUT that the
  recorder does not take is not passed on either, so that the host's page plays exactly what stands in the record. The rules
  are "Which INPUT to pass on" in the game's page; it sends none that is refused.
- **Where.** In a map in the module, not in the match state. Every ending frees it. A record of more than 511 KB is given up
  while the match goes on.
- **Stored** are `verified`, `draw` and `disputed` matches with at least one PIECE. Never a forfeit, a time-out, `both_left` or
  a shutdown. A disputed match is stored in the tick of its OUTCOME, before it, because the OUTCOME says `checking`; the
  others after everything is sent. If that fails, the match ends as it would without a record.
- **A confirmed win** gives the title Spellbreaker (`duel_spellbreaker_title`, event `srv.sproto.duel_won`), with `check_pays`
  on. For a `disputed` match it first does what a verified win does: a `sproto_pvp_result` row with the status `checked`, and
  `sproto_wins` when the row is inside the caps of the day. That is repeated until both are done, and counts once.
- **For whom.** An agreed match counts for the winner that both pages named, and the check compares the replay with that. In
  a disputed one only the replay decides: its record goes to the check without the RESULTs (`null`), and the row's `said`
  keeps them. Either seat can win it, with one exception: when the guest's RESULT names itself or a draw, a win of the host
  is only counted (`canEarn`).

It costs 19 µs per INPUT, or 8% of one core for 150 matches at once, and 2 to 4 ms once at the end for a record of 270 KB
(the best runs in Nakama 3.41 on a busy development Mac, with the messages of two bots that aim anew in every frame).

Tests: `server/test/games/sproto_arena_records.test.ts` (every message against `sproto_arena_before.json`, and what is
stored), `server/test/pg/duel_records.test.ts` (what a confirmed match gives) and `server/test/rt/duel_record.test.ts` (two
sockets on a real Nakama).

## Tickets and the board

On a verified win, or a forfeit after at least one finished round and 15 seconds, one SQL block inserts
`game.sproto_pvp_result (match_id PK, winner, loser, day, status, paid)` for every ranked marker. It first takes a
lock for each of the two players, so that a duel that ends while the check settles another one of theirs counts
after it. The `paid` column is the pair/daily cap decision (fewer than 5 paid rows for the pair today and fewer than
10 for the winner, UTC) and now means "counted": `HubBoards.recordWin(winner, "sproto_wins", matchId)` runs only when
it is true. It causes no Ticket mint; `payout` does not call `HubEconomy.earn`. An earlier forfeit, a capped
win, or a failed row write posts nothing. Guest wins use the same path. Accept-window endings and rematch
creation grant nothing.

Migration `0020_sproto_pvp` created `('sproto','srv_pvp_win', max_amount 20)`. Migration `0031_story_boss_tickets`
sets that `max_amount` to 0, so a leftover earn of any positive amount returns `amount_over_rule`. `tickets.earn`
still refuses `srv_*` reasons from clients.

## Honest limits

The guest's game is a replica of the host's snapshots, so "both RESULTs agree" catches a modified guest and
quick-quit farming, **not** a modified host; [the record](#the-record) is for that. The host is random (a cheater hosts about half the time). An online
win no longer mints Tickets, so that path does not add to the 1000/day game cap. The host's OP.LOG upload
(opcode 25) is not read: the hub has no Duel sim to replay it (sproto-duel DUEL-004).

Story-boss claims (`sproto.boss_defeated`, single player, through `session.event`) are not replayed either.
`games/sproto_boss_claim.ts` always refuses a claimed fight shorter than 15 s or with no `elapsed` (`implausible`);
the fastest win the Duel's sim allows is 30 s. With the server flag `trust_sproto_boss_claim` on (off until a
`game.server_flags` row turns it on) it also answers `too_soon` with `retryAt` while the game session is younger than 15 s. The event rule's `day_limit 1` already
allows one paid claim per boss per day. A forger who waits and claims a plausible time is still paid.

## Tuning (server constants)

`TICK_RATE 30`, `ACCEPT_S 10`, `REMATCH_S 15`, `JOIN_TIMEOUT_S 30`, `ROOM_TIMEOUT_S 300`, `RECONNECT_S 10`,
`STALL_S 10`, `MAX_PLAY_S 600`, `MIN_PLAY_S 15`, `LINGER_S 2`, `RESULT_WAIT_S 5`, `MIN_ROUND_S 2`,
`MAX_MSGS_PER_TICK 4`, `PVP_WIN_TICKETS 0`, `PVP_PAIR_DAILY 5`, `PVP_DAILY_PAID_WINS 10`.
The menu count is cached for `COUNT_CACHE_S` 3. A queue row is reusable as soon as its socket is gone from the notifications stream.

## Verified live (2026-11-04, before migration 0031)

This note describes the build that still minted 20 T per verified online win. Migration `0031_story_boss_tickets` stops that mint.

Against Nakama 3.41.0 + Postgres 16.8 (own containers on port 7360) with this module: migration
`0020_sproto_pvp` applied, the RPCs and match registered, and two bot accounts through the real
portal flow (device auth → `portal.enter {game:"sproto"}` → custom auth with the ticket) driving the
sproto-duel client's `OnlineSession` + `HubLobby` over the SDK realtime client: quick match, START,
about 500 snapshots and 1000 input frames relayed, PINGs, two ROUNDs, agreeing RESULTs →
`verified`, exactly one `srv_pvp_win:20` ledger row; the public `tickets.earn` with `srv_pvp_win`
answers `server_reason`; a private room joined by its lowercase code, and a quick FORFEIT paid
nothing. The payout statement was also run directly: repeat → no second row, the 6th paid win of a
pair in a day → `paid = false`, a new pair → paid.
