# Sproto Fighter online duels

Server side of Sproto Fighter's online 1v1 (game repo: `crrreatorrr/Sproto-Fighter`,
`docs/MULTIPLAYER-PLAN.md`). Every wagered duel stakes **10 Tickets** per player;
the winner takes the 20-Ticket pot. Tickets have no real-money value.

## Pieces

| File | Role |
| --- | --- |
| `server/modules/src/sproto_duel.ts` | `sproto_duel` match handler and the matchmaker hook |
| `server/modules/src/schema.ts` (`0010_sproto_fighter_wagers`) | Escrow table `game.sproto_wager` and its SQL functions |
| `server/modules/src/games/fighter_rooms.ts` | Private rooms: `fighter.room_create`, `fighter.room_join`, the room of a party, and what the match does while a room waits |
| `server/modules/src/games/fighter_records.ts` (`0095_fighter_duel`) | Record table `game.fighter_duel`, its one writer, and `fighter.record` |
| `server/modules/src/games/fighter_ranked.ts` (`0096_fighter_ranked`) | Ranked duels: `fighter.ranked_check`, the ranked queue, the rating `game.fighter_rating` and the board `fighter_rating` |
| `server/modules/vendor/sproto-sim.js` | The game's simulation, generated in the game repo |
| `server/modules/append-vendor.mjs` | Appends vendor files to `build/index.js` after `tsc` |
| `server/modules/src/sproto_sim.d.ts`, `sproto_nakama.d.ts` | Declarations for the above and for Nakama match APIs |

## Flow

1. Each client opens a Nakama socket with its hub session and adds a matchmaker
   ticket with properties `game=sproto-fighter`, `wager=1|0`, `sim=<fingerprint>`
   (2 players, same wager setting, same simulation build).
2. `SprotoDuel.onMatched` creates a `sproto_duel` match for the pair and expires
   any escrow a crashed match left behind.
3. Both join and send `HELLO {fighter, stage, sim}`. When both have, the match first
   checks that each account owns the Relic its fighter needs (`fighter_locked` if not, free
   or wagered; see [Relic fighters](#relic-fighters)). Then a wagered
   match calls `game.sproto_wager_hold`; a guest on either seat is `wager_guest` and the hold is not called. On any error both get `CANCEL {reason, seat}`
   and nothing is held. Otherwise each gets `START {seat, fighters, stage, names, wager}`.
4. Peers connect over WebRTC; `SIGNAL` messages are relayed between them. If no
   direct connection forms, input packets travel as `RELAY` through the match.
5. **Each client streams its own inputs** (`INPUTS {start, masks}`). The match runs
   the game's simulation frame by frame as both streams arrive, so the server sees
   the KO itself and calls `sproto_wager_settle` for the winner (or refunds a
   double KO). No client reports a result: a loser cannot withhold one, and a
   player can only speak for their own inputs.
   - Twice a second, at once on a gap, and when a seat rejoins, the server sends that seat
     `ACK {have}`: how many of its frames it holds. The client resends from `have`, so a
     lost batch or a short socket drop (rejoin within 10 s) is recovered.
   - Only a batch that adds a frame counts as the stream advancing; re-sending an old
     batch does not keep a frozen seat alive. A seat that has sent all `INPUT_CAP` frames is
     not stalled.
   - Newer clients add `checks: [[frame, hash], ...]` to `INPUTS`: an FNV-1a hash of the
     input pairs they confirmed through `frame`, at every 60th frame and at the KO. The
     server keeps the same hash of the log it simulated. A report that differs cancels the
     match (`input_mismatch`, refund): that player watched a different fight from the one
     the server decided (for example, an opponent who sent other inputs peer to peer).
     After a KO the server waits up to 3 s for the KO-frame check of every seat that
     reports checks; a client that never sends `checks` is settled at once, as before.
6. Everyone gets `OUTCOME {status, winnerSeat, reason, deltas}`. Every result and cancel is
   logged once (`sproto duel <match> <status> reason=… frame=… players=…`).

| Opcode | Direction | Body |
| --- | --- | --- |
| 1 `HELLO` | client → server | `{fighter, stage, sim}` |
| 2 `START` | server → each client | `{seat, fighters, stage, names, wager}`; a ranked duel adds [`ranked`](#ranked) |
| 3 `SIGNAL` | client → server → peer | WebRTC offer/answer/ICE, opaque |
| 4 `RELAY` | client → server → peer | base64 input packet (fallback transport) |
| 6 `OUTCOME` | server → clients | `{status, winnerSeat, reason, wager, stake, deltas}`; a ranked duel adds [`record`](#ranked), each player's own |
| 7 `CANCEL` | server → clients | `{status: "cancelled", reason, seat}`; `sim_mismatch` adds `expected`, the server's fingerprint; a ranked duel adds [`record`](#ranked) |
| 8 `INPUTS` | client → server | `{start, masks, checks?}`, this player's own inputs and its input-log checks |
| 9 `ACK` | server → client | `{have}`, frames of this seat's stream the server holds |
| 10 `DESYNC` | client → server | `{frame, local, remote}`, the peers' state checksums differ |
| 11 `RATING` | server → each client | `{record}`, only in a ranked duel whose `OUTCOME` said `later` |

## Outcomes

| Situation | Result |
| --- | --- |
| Server simulation reaches a KO | Winner paid the pot (`verified`) |
| Double KO | Both refunded (`draw`) |
| A player leaves and doesn't return within 10 s | Opponent paid (`forfeit`) |
| A player's input stream stalls 10 s while the other's continues | Opponent paid (`forfeit`). In a rated duel nobody loses: `CANCEL` `stalled` ([Ranked](#when-the-fight-stands-still)) |
| A player sends more than 240 messages in a second, or more than 64 in one tick (a flood that would push the opponent's inputs out of Nakama's match queue) | Kicked; opponent paid (`forfeit`), or `CANCEL` `flood` before START |
| A player's reported input log differs from the server's | `CANCEL` `input_mismatch`, refund |
| A client reports a desync | `CANCEL` `desync`, refund |
| No KO by frame 50,400 (14 minutes; online rounds have no clock) | More health wins (`time_up`); even health is a refund |
| Both leave | Refund (`both_left`) |
| No result after 15 minutes of play (streams behind real time) | Refund (`timeout`) |
| A player's fighter needs a Relic the account does not own | `CANCEL` `fighter_locked` with that player's `seat`, free or wagered, nothing held |
| Either player is a guest | `CANCEL` `wager_guest`, nothing held |
| A player can't cover the stake, or hits a limit | `CANCEL`, nothing held |
| Server shutdown mid-match | Refund (`server_shutdown`) |
| The match loop throws | `CANCEL` `server_error`, refund (the loop catches it; Nakama would otherwise stop the match without `matchTerminate`) |
| Escrow still held after 20 minutes (the 15-minute play limit plus a 5-minute margin) | Refunded by `sproto_wager_expire` (`expired`): when the next pair is matched, and by a sweep from the plaza shard loops at most every 5 minutes |
| Nakama killed or restarted (escrow left `held`) | Every held wager is refunded at module start, right after migrations (`expired`). This relies on a single Nakama node: no match survives a restart |

## Escrow

`game.sproto_wager` rows are `held`, then `settled` or `refunded`, all keyed by
match id. `sproto_wager_hold`, `_settle` and `_refund` are idempotent and lock both
players' `economy:` advisory locks in a fixed order. Moves write `tickets_ledger`
rows with kinds `duel_stake`, `duel_payout` and `duel_refund`, referenced to the
wager id. They move existing Tickets and never touch `earn_window` or the session
earn cap.

Abuse limits, passed by the match (`SprotoDuel` constants):

Wagers are open to any signed-in non-guest. A guest on either seat is refused with `wager_guest` before the escrow lock. Wins are not required. The first rule (`0010`) asked for CPU wins, counted as `fighter_win` ledger rows; `0032_wager_online_qualify` removed that count, and since `0031` nobody can earn a `fighter_win` row (the game reports `fighter.boss_defeated`), so Tickets from story bosses fund a stake like any others. `server/test/pg/wager_eligibility.test.ts` pins this.

| Limit | Value |
| --- | --- |
| Wagered matches per pair of players per UTC day | 5 |
| Net Tickets won from wagers per player per UTC day | 200 |

## Rooms

Two friends can play without the matchmaker: one makes a room and passes on its code of six characters.
A room is a `sproto_duel` match like any other, with the same messages. It never carries a wager.

| RPC | Answer |
| --- | --- |
| `fighter.room_create {sim}` | `{code, matchId}`. The caller has the first seat |
| `fighter.room_join {code, sim}` | `{matchId}`. The caller has the second seat. Small letters, spaces and dashes in the code are fine |

Both need the hub login or a Sproto Fighter game session. Guests may use them. Refusals:

| Error | When |
| --- | --- |
| `room_not_found` | No room has this code: it is wrong, used or older than 10 minutes, or the room is gone |
| `room_full` | Somebody else used the code and is on the way in |
| `version_mismatch` | `sim` is not the server's simulation |
| `maintenance` | A deploy is under way. `retryAt` says when to try again |
| `rate_limited` | More than 5 rooms in a minute, or 8 codes in 10 seconds, or this account's room is just being made |
| `busy`, `room_code_busy`, `room_failed` | All 12 rooms of the server are in use, or the room could not be made. A room the caller already has stays, except after `room_code_busy` or `room_failed` while all 12 were in use |
| `unauthorized`, `wrong_scope`, `bad_json` | Not signed in, a session of another game, not a request |

An account has one waiting room. A new one ends the one before, and takes its place when all 12 are in use.

1. The creator joins the match by its id and shows the code. The page sends `HELLO` only when its player
   is ready. Until the start, a later `HELLO` replaces the one before. The fight can start at any moment
   after it: there is no message that takes it back.
2. The friend calls `fighter.room_join` and joins the match. The match id alone lets nobody in
   (`not_a_player`). The place is kept for 30 s, counted anew each time the friend calls
   `fighter.room_join`, and no time limit ends the room meanwhile. If the friend does not arrive, the
   place is free again and the code still works. The code ends when the friend is in, or when the room ends.
3. Each page sees the other player come and go in the match's presences.
4. The fight starts with `START` when both are there and have sent `HELLO` since they last joined. From
   then on it is a duel like any other. Its record says `room`; a rematch from the matchmaker is a `quick`
   duel.

A room that has not started ends with `CANCEL {reason}`:

| Reason | When |
| --- | --- |
| `join_timeout` | No friend after 10 minutes, or not both ready 120 s after the friend arrived. In a party's room also: not both there after 120 s |
| `room_closed` | The creator made another room, or nobody was in the room for 120 s |
| `player_left` | A player was taken off the list and is not in the room (`drop`, below) |
| `maintenance` | A deploy began while the room had no second player. The code is refused then, and the deploy would wait for the room. A room with both players goes on |
| `sim_mismatch`, `bad_fighter`, `fighter_locked`, `flood`, `server_error`, `server_shutdown` | As in every duel |

**Two pages of one player.** The newest page has the place. When it takes the place from another page in a
waiting room with a code, that page gets `CANCEL` `open_elsewhere`, with `seat` null, and is then removed from
the match. The message is for that page alone: the room goes on, and nobody else hears it. The page must not join
again by itself, or the two would take the place from each other. In a party's room, in a fight and in every
other duel the old page is removed without a message.

Somebody who leaves before the start may come back, also after a reload. The page needs the match id for
that, because the code has ended. **A join before the start takes the player's `HELLO` back**, after a lost
connection too: the page sends it again if its player was ready, or when they press Ready again.

**For the server.** A match is a room when its parameters have `joinS`. Without it, a duel waits 30 s for
its players, as ever, and `matchSignal` returns what it was sent.

| Parameter | Meaning |
| --- | --- |
| `players` | One player for a room with a code, or both |
| `joinS` | Seconds two players have to be ready. They count from the friend's arrival. A match that was made with both waits as long for them to arrive, and then the seconds count from the first time the second one is there |
| `waitS`, `code` | Only for a room with a code: how long it waits for the friend, and the code to release |

| Signal | Effect in a room |
| --- | --- |
| `admit:<user>` | Gives the second seat to this account. `{"ok":true}`, or `{"ok":false,"error":"room_full"}` or `"room_closed"` |
| `drop:<user>` | Takes a player off the list. Before the start the room ends: at once, or when they leave if they are in it. After the start it changes nothing. Always `{"ok":true}` ([social-travel.md §7.2](contracts/social-travel.md#72-sproto-fighter) says why) |
| `end:<user>` | Ends the waiting room that this player made. `{"ok":false,"error":"not_waiting"}` in a fight, and for anybody else |

Codes and slots are rows in Nakama storage, collection `sproto_fighter`, which no client can read. They
work as Sproto Racer's do. A slot is free again when its match is gone, so a restart needs no clean-up.
While an account's room is being made, a row `making` of that account keeps a second one from being made.

### Two friends of a party

A party's leader starts the trip in the plaza and takes one friend along. Both pages then ask the hub for
their room, and the first one to ask has it made (`FighterRooms.partyRoom`). It has both players from the
beginning and no code, takes none of the 12 places, and lets nobody else in. There is no wager in it, and
the matchmaker never leads to it. Its record says `room`. Whoever started the trip has the first seat, so
theirs is the stage.

Both have 120 s to be there, from the moment the first page asked, and from the second one's arrival
another 120 s to be ready. When the friend stays in the plaza, is removed from the party or leaves it on
the way, the other one gets `CANCEL` `player_left` at once.

It is off until `party_fighter` is on ([social.md](social.md#running-it)). The rules are in
[social-travel.md §7.2](contracts/social-travel.md#72-sproto-fighter).

## Records

`game.fighter_duel` has one row for every duel that ended with a winner or a draw: the match id, both
players, the winner (null for a draw), the reason, the mode, both fighters, the frames played and the
time. The reasons are `verified`, `draw`, `time_up` and `forfeit`. A cancelled duel, `both_left` and
`timeout` have no result and no row. Rematches count like any other duel.

The match writes the row with `game.fighter_duel_record` when it closes a duel. That is the last thing it
does, after the wager, `OUTCOME` and the Duelist title: a slow database delays the row and nothing else.
A rated duel is the one exception: its row is written together with the rating, before `OUTCOME`.
So a page that asks for the record in the moment `OUTCOME` arrives may get the list without that duel.
The function is the only writer of the table, and the first call for a match id is the one that counts.
If the write fails, one line `record not written` is logged as an error, and nothing else changes.

`fighter.record` answers with the caller's own record. It takes no account id, so nobody can read
somebody else's. It works on the hub login and on a Sproto Fighter game session, for guests too.

```json
{ "wins": 12, "losses": 9, "draws": 1, "last": [
  { "result": "win", "reason": "verified", "mode": "quick", "opponent": "bea", "fighter": "rivet",
    "opponentFighter": "vela", "seconds": 42, "at": 1700000000000 } ] }
```

- `last` holds at most 10 duels, newest first. `result` is `win`, `loss` or `draw`. `mode` is `quick`,
  `room`, `wager` or `ranked`. `at` is in milliseconds. `seconds` is fight time at 60 frames a second.
- `opponent` is their account name now, or an empty string when that account was deleted.
- Refusals: `unauthorized`, `wrong_scope`, and `rate_limited` after 30 reads in a minute.

Rows stay when an account is deleted, like `win_record`
([sign-in-import.md §4.10](contracts/sign-in-import.md)). They hold account ids and no names.

## Ranked

A ranked duel changes the rating of both players. It is a `sproto_duel` match like any other, found through
a queue of its own. It moves no Tickets and gives no items, the Duelist title included. The flag
`fighter_ranked` is off (`0096`).

### Queue

1. The page calls `fighter.ranked_check`. It works on the hub login and on a Sproto Fighter game session.

   | Answer | Meaning |
   | --- | --- |
   | `{open: true, rating, duels, opponents, listed, listFrom: {duels, opponents}}` | The player may queue for the next 15 minutes. `duels` and `opponents` count rated duels and different opponents in them. `listed` says whether they are on the list now, `listFrom` what it takes |
   | `{open: false, reason: "maintenance", retryAt, …}` | A deploy is under way. The numbers are there too |
   | `{open: false, reason: "ranked_off"}` | The flag is off for this player |
   | `{open: false, reason: "sign_in_required"}` | A guest. Guests have no rating |
   | `{error}` | `unauthorized`, `wrong_scope`, or `rate_limited` after 30 checks in a minute |

2. It adds a matchmaker ticket for 2 players with `game=sproto-fighter`, `wager=ranked` and
   `sim=<fingerprint>`. The server writes the rest of the ticket itself, whatever the page sent, so ranked
   tickets are all alike and meet only each other. There is no window for the rating: the next player who
   waits is the opponent. How long both waited is in the log line `sproto duel created … ranked`.
   Refusals: `check_first` (no check in the last 15 minutes), `ranked_off`, `sign_in_required`,
   `maintenance`, `version_mismatch`.

Every other ticket passes as it did before. The hub makes sure that its query asks for its own game, so it finds
no ranked ticket.

A player has one ranked duel to start at a time, the newest one. If several tickets of one player are matched, each
older duel that has not started ends with `CANCEL` `other_duel` as soon as the opponent joins it. `seat` is the
player with the newer duel. The opponent asks and queues again.

### Rating

- Everybody starts at 1000. Elo with K 32, in whole points: the winner gets what the loser gives. A draw
  counts as half a win. There are no seasons, and nobody falls below 0.
- One player never holds more than 60 points of another, counted over all their duels. The points flow back
  when the other one wins. A duel at this limit is a rated duel all the same.
- Two players in one network play a duel without a rating. `START` says so before the fight. Addresses are
  compared in memory only, as a hash, and are not stored, logged or sent to anybody.
- `verified`, `draw`, `time_up` and `forfeit` count. A cancelled duel, `both_left` and `timeout` change nothing.
  Some cancelled duels leave a note in the log; the note changes no rating.
- A `forfeit` is a player who was away for more than 10 s, or who was removed for too many messages.
- Quick, room, wager and rematch duels never change a rating.

`game.fighter_ranked_record` is the only writer. In one transaction it writes the duel's row with its points
(`game.fighter_duel.points`: what the first player gained and the second one lost, null without a rating), both
rows of `game.fighter_rating`, and the list. It locks both players in the order of their ids. The first call for
a match id counts; a repeat answers what that one did.

### When the fight stands still

Each page waits when it hears nothing from the other one, and then it has no new frames for the hub either. So the
hub sees that a stream stopped, but not on which side the trouble is. In a rated duel a stopped stream is therefore
no defeat:

- Both players are in the match, and a stream has added no frame for 10 s: `CANCEL` `stalled`, and no rating changes.
  `seat` is the player whose stream stopped, or null when both did. The log line `ranked stalled` has the number of
  frames of both.
- While one player is away, only that counts: back within 10 s the duel goes on, after that it is a `forfeit`.
- The fight begins with the first frame of both players. A page that is still loading has 30 s from `START` for it,
  and the other one may wait that long.

All other duels, also a ranked one between two players in one network, keep the rule in [Outcomes](#outcomes).

### Messages

`START` has `ranked`, for each player from their own side:

| `ranked` | Meaning |
| --- | --- |
| `{rated: true, rating, win, draw, lose, limit?}` | Their rating, and what each end changes it by. `win` is 0 or more and `lose` is 0 or less. `limit` says why a win is worth less than usual: `opponent` (the 60 points) or `zero` (the opponent has no more) |
| `{rated: false, reason: "same_network"}` | This duel is not rated |

`OUTCOME` and `CANCEL` have `record`:

| `record` | Meaning |
| --- | --- |
| `{state: "changed", change, rating, duels, limit?}` | The change, the new rating and the number of rated duels. `limit` as above, for the change in this duel |
| `{state: "unchanged", reason}` | `no_result`, `same_network`, or `not_saved` (only in `RATING`) |
| `{state: "later"}` | Only in `OUTCOME`: the database did not take the rating at once. `RATING` follows |

The result of the fight does not wait for a lock: each one is given up after a second, and `OUTCOME` then says
`later`. Only a database that does not answer at all holds `OUTCOME` up. The match tries again every second for
half a minute. When the server stops, it tries at once, and then for about half of the time it has left. After
that each player gets `RATING {record}` with `changed`, or with `not_saved` when nothing was written. A player who
has left finds the rating in `fighter.ranked_check`.

### List

The board `fighter_rating` holds the players with 10 rated duels against 5 different opponents. Anybody can read it
with `leaderboard.top {boardId: "fighter_rating"}`; only the server writes it. After 30 days without a rated
duel a player leaves the list. The rating stays, and the next rated duel puts them back. `fighter.ranked_check`
removes them, at most once an hour (`game.maint_sweep`, name `fighter_ranked`).

When an account is deleted, its rating and its place in the list are deleted (not while a release from before 0091
runs, see `deploy/README.md`, Upgrading Nakama). The duels stay, as above. A rated duel that is still running then
writes the rating once more; the second clean-up, a day later, removes it.

## Relic fighters

Five fighters are unlocked by other games' Relics. `server/modules/src/games/fighter_relics.ts` is the
server's copy of the rule in Sproto-Fighter's `src/hub/roster.ts`; change both together.

| Fighter | Relics the account must own |
| --- | --- |
| `sproto2616` Sun God | `hpos10i_core` |
| `sproto3215` Captain Green | `genesis_shard` |
| `sproto3152` Pissing Sproto | `cones_tip` or `breakwater_coin` |
| `captain` Yelnacio Globulous | `tinubu_crown` |
| `sproto1870` Error 333 | `hpos10i_core`, `genesis_shard`, `cones_tip` and `tinubu_crown` |

The Relics are read from the account when both players have said HELLO, before any stake. If they
cannot be read, the duel is cancelled (`server_error`). Every other fighter is unlocked by the
campaign, which only the browser records, so the hub does not check those.

## Updating the simulation

The game repo regenerates the bundle and its fingerprint:

```sh
node scripts/build-sim-bundle.mjs --out ../metaverse-hub/server/modules/vendor/sproto-sim.js
```

Clients with a different fingerprint never match each other, and a `HELLO` with
a fingerprint other than the server's is cancelled (`sim_mismatch`).

## Standalone Sproto Duel (0 Ticket, no portal ticket)

This page's wager path is Sproto Fighter on a **hub** session. It is unchanged, including the `t:` portal custom-auth path (that path is not used for Fighter matchmaking).

Sproto Duel (game id `sproto`, match `sproto_arena`) can also be played with no portal ticket. A hub session from device or email auth calls `sproto.standalone_session` with `{"app":"sproto-duel"}`. That `app` value is a public marker, not a secret, and it grants nothing beyond the session below. The client does not choose vars. Any other payload field is ignored.

The server mints a token whose vars are exactly:

```json
{"scope":"game","game":"sproto","sid":"<server uuid>","ranked":"0"}
```

The reply is `{token, exp, sid}`. Use that token for the socket. It is an access token only (`token_expiry_sec`, 7200). Refreshing the hub refresh token stays `{scope:"hub"}`.

`ranked:"0"` cannot wager, earn Tickets, or take a Fighter stake. The arena skips `HubEconomy.earn` for that var and still posts `sproto_wins`. The minted `sid` is not a `game.game_session` row, so `tickets.earn`, `session.event` / `apply_event`, `tickets.spend`, `tickets.sell`, and `tickets.exchange` return `session_closed`. `save.put` stores progress only and does not mint Tickets, Relics, or items. This token's game is `sproto`, so a Fighter matchmaker ticket is `wrong_game` and `sproto_wager_hold` does not run. Fighter stays hub-scope only.

Rate limits on `sproto.standalone_session` (storage counters, 10-minute window, claimed with the row version): 10 per user id, 10 per linked device id, 40 per client IP when Nakama supplies `ctx.clientIp`. A count over the limit is rolled back and the call is `rate_limited`. A full bucket mints nothing.

Details and the arena referee live in `docs/games/sproto-arena.md`.

## Local testing

`sproto.dev_replay` replays a match log and answers only when Nakama runs with
`--runtime.env SPROTO_DEV_RPCS=1`. Leave it unset in production. With a local
stack running, from the game repo:

```sh
NAKAMA_URL=http://127.0.0.1:7350 node scripts/hub-replay-smoke.mjs
NAKAMA_URL=http://127.0.0.1:7350 HUB_DATABASE_URL=postgres://postgres:...@127.0.0.1:5432/nakama node scripts/hub-duel-smoke.mjs
```

The first checks the server replays logs to exactly the browser's states. The
second plays wagered duels end to end (payout, forfeit by leaving, forfeit by a
stalled stream, insufficient balance).

## TURN (optional)

Peers connect directly over WebRTC with the ICE servers from the Fighter build's
`VITE_ICE_SERVERS` (a JSON array of `RTCIceServer`; without it the client uses a
public STUN server, `src/net/peer.ts` `defaultIceServers`). When no direct path
is found (symmetric NAT, strict corporate networks), the duel still runs: inputs
fall back to `RELAY` through this match, so TURN is not required for play. TURN
only moves that fallback traffic off Nakama and lowers its latency.

To add one later (nothing in `deploy/` runs it today):

1. Run coturn on a host the players can reach on UDP 3478 (and TLS 5349 if
   wanted), for example a small VPS next to the hub, with `use-auth-secret`,
   a `static-auth-secret`, a `realm`, and `no-tcp-relay`/`denied-peer-ip` for
   private ranges so it cannot be used to reach internal addresses.
2. Build Sproto Fighter with, for example,
   `VITE_ICE_SERVERS='[{"urls":"stun:turn.<domain>:3478"},{"urls":"turn:turn.<domain>:3478","username":"…","credential":"…"}]'`.
   Credentials in `VITE_ICE_SERVERS` ship in the client bundle, so they must be
   short-lived ones derived from the coturn secret, never the secret itself. A
   static username and password in the bundle is an open relay for anyone who
   reads it; minting time-limited credentials needs a small hub RPC that does
   not exist yet.
3. Open the coturn ports in the host firewall only; Caddy and Nakama need no change.

The server side of online duels (`sproto_duel`, its simulation, escrow and
outcomes) is already on `main`; the `claude/sproto-online-duels` branch named in
older notes no longer exists.
