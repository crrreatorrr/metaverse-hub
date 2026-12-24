# sproto_racer: Sproto Racer online races

Server side of Sproto Racer's online races (game id `sproto-racer`; repo `Sproto-Racer`, wire format in
its `docs/online-netcode.md`). Code: `server/modules/src/games/racer_match.ts` and `racer_protocol.ts`.
Tests: `server/test/games/racer_match.test.ts` (offline) and the `racer:` cases in
`server/test/rt/realtime.test.ts` (real Nakama). `racer_pin.test.ts` compares 48 recorded races message by
message: a change that must not touch the other rooms leaves `racer_pin.json` as it is. The room of a party has
its own tests ([below](#friends-of-a-party)). A race grants nothing: no Tickets, no Relic, no score.
The only row it writes is a room code in storage collection `sproto_racer`, deleted when the room closes.

**It is off until the owner turns it on.** Making a room, joining one and racing again all need the
`racer_online` server flag, which has no row in `game.server_flags`, and a missing row is off. The game
shows its online menu only to an account `racer.version` answers `enabled: true`, so merging and
deploying this changes nothing a player can reach.

## Model

The race is the vendored match host (`server/modules/vendor/racer-sim.js`): one simulation that every
player's game also runs. Players send their inputs a few ticks ahead. On each loop the host takes the
inputs for that tick, steps once and tells everyone which inputs it used; each game corrects itself
from that. The hub passes presences and messages through and decides who may join.

- **One room, one VM.** The host object lives in the match's own goja VM for the whole match. Nakama
  copies the match state to Go and back on every callback, 60 times a second, so the state is a dozen
  scalars and everything else stays beside the host. If the VM dies the race is gone.
- **Loop.** 60 Hz, one `host.tick()` per loop and never a catch-up loop. Nakama queues the loops a slow
  tick delays and closes the match if 256 are waiting (`match.call_queue_size`).
- **Grid.** Six karts. Up to six players; the AI drives every seat nobody holds. Three laps. The server
  picks the seed, and the circuit when nobody asked for one.
- **Who joins.** Only a `sproto-racer` game session. One account, one socket: a second socket takes
  over and the first is kicked. Messages from a socket that is not the account's current one are dropped.
- **Names.** The name other players see is the hub account's, through `HubMatch.cleanName`. The name a
  client puts in HELLO is replaced. A HELLO the hub cannot rewrite (longer than 2048 bytes, or not a
  JSON object) never reaches the host: the sender gets `bad_hello`. A HELLO over the socket's incoming
  message limit (`socket.max_message_size_bytes`, 8192 bytes in `deploy/nakama/config.yml` and in
  `server/docker-compose.yml`) gets no `bad_hello`: Nakama closes the socket with 1009 before the racer
  code sees the message. The limit counts the whole socket message, a JSON envelope with the data in
  base64, so the HELLO that fits is well under it: with Nakama's 4096-byte default, a HELLO of roughly
  3 KB already closed the socket. This is harmless, because the game's HELLO is about 100 bytes.
- **Cars and drivers.** While the room is in its lobby, each join reads the account's Relics
  (`HubMatch.lookupRelics`, `game.relic_claim`) and hands the list to the host, which refuses a locked
  car or driver at HELLO (`locked_car`, `locked_driver`). Nothing a client sends about Relics is read.
  If the read fails, the last list known in this room counts, or none. The game's unlock table is empty
  today, so nothing is locked yet. No Relic is read once the race has started: the choice was checked.
- **After the start.** Nobody new joins. An account that holds a seat may always come back, also with
  the flag off by then: while it is away the AI drives its kart, and on return it is sent the whole race
  state in chunks of at most 4096 bytes. If it comes back after the finish it is sent the result again.
  A player who is still connected but has sent no input for three seconds (a locked phone, a hidden
  tab) is driven by the AI too, until the next input. The race still waits for that kart at the finish,
  for up to 25 s after the first one is home. It does not wait for a player whose connection is gone.
- **Messages.** Every send names its presences. Binary messages go out as a fresh `ArrayBuffer`:
  Nakama 3.41 rejects a `Uint8Array`, and it keeps the buffer until the socket writes it.

## Rooms

| | Private room | Quick race |
|---|---|---|
| Made by | `racer.room_create` | two to six matched tickets (`properties.game:sproto-racer`) |
| Who gets in | the creator, and accounts that used the code (`racer.room_join`, at most 16) | the matched accounts, whose places are kept for 15 s, and anyone else while it is in the lobby with a place free |
| Label | `open: false`, `private: true`, never the code | `open: true` with the player count while a place is free, so the game's search finds it |
| Starts | when everyone in the lobby is ready | when the whole matched group is in and everyone is ready, or 45 s after the first player is in |

A room closes when its lobby has been empty for 30 s, when its lobby has not started within 15 minutes,
when every player has been gone from the race for 30 s, when a race has run 15 minutes without ending
(nobody is finishing it), 20 s after the race finishes (60 s while somebody is still there, who may want
to race again), on a host error and at shutdown. Players still
connected get an `ERROR` message with the reason (`lobby_timeout`, `race_timeout`, `server_error`,
`server_shutdown`), except after a finished race.

Room codes are six characters from the game's alphabet, made from Nakama's CSPRNG. A code is an
invitation, not a password for the match id: knowing the match id does not get an account in.

Besides `metrics`, which answers `racer.metrics`, a room knows two signals (`nk.matchSignal`). Only server code can send them.

| Signal | Effect |
|---|---|
| `admit:<user>` | Lets an account that used the code into a private room. `{"ok":true}`, or `{"ok":false,"error":"room_closed"}`: always that in the room of a party |
| `drop:<user>` | Only in the room of a party: this friend is not coming, or no longer belongs to it. `{"ok":true}`, or `{"ok":false,"error":"next_room"}` when the race after this one did not confirm it |

### Friends of a party

A party's leader starts the trip in the plaza with one to five friends. Each page then asks the hub for the
room, and the first one to ask has it made (`RacerMatch.partyRoom`). It is a private room without a code: the
friends who travel get in and nobody else, by no way, also when they race again. It takes one of the 12
places. The server picks the circuit.

The race starts when all of them are in the lobby and ready. A friend who stays in the plaza, is removed from
the party or leaves it on the way is no longer waited for, and one who just does not come is waited for 60 s
from the moment the first page asked. One who was in the lobby and left it, as a page does that loads again,
is waited for at least 30 s from then on. Somebody who is removed while in the room keeps the place or the
kart they have, and does not go along to the next race.

It is off until `party_racer` is on ([social.md](../social.md#running-it)), and `racer_online` has to be on
for every friend. The rules are in [social-travel.md §7.3](../contracts/social-travel.md#73-sproto-racer).
Tests: `server/test/games/racer_party.test.ts`, `server/test/pg/racer_party.test.ts` and the Racer cases in
`server/test/rt/party.test.ts`.

## Racing again

The result opens a minute in which anyone who raced can send `REMATCH` (op 20, `{"yes":true}`). The first
yes makes a **new match**; the rest are told where it is. `REMATCH_STATE` (op 21) says how it stands:

| `phase` | Sent | Means |
|---|---|---|
| `open` | to everyone when the race ends, and to a player who says HELLO after that; again to everyone if the next match closed because nobody stayed in it; `waitS` is the time left | A yes is accepted. |
| `started` | to everyone after the first yes, and to a player who says HELLO after that; `matchId`, `name` of who asked, and `waitS`, the time that match still waits for the group | Join that match. |
| `closed` | to everyone when the time is up; to the asker alone with `reason` (`online_off`, `maintenance`, `room_failed`); in a party's room to a friend who was dropped (`not_admitted`) | No race from here. |

- The new match has the same circuit, size and kind of room, and a new seed. Everybody who held a seat
  may join it; the places of those still connected are kept for 15 s.
- It takes over the old match's node slot and, for a private room, its code. A rematch therefore never
  counts as another room, and friends can still come in with the code they have. A row the database did
  not take is written again every second while the old room is open.
- If the next match closes while the old room is still open, the old room takes a slot and the same code
  again at the next yes. If either went to somebody else, the answer is `room_failed` and the offer stands.
- It starts when everyone who was still connected at the first yes is in, and everyone in the lobby is
  ready. Somebody else who comes in with the code does not count for one of them. After 30 s (`waitS`)
  it no longer waits for those who are missing.
- This start and the one after 45 s in a quick race hold back for up to 5 s for somebody who was let in
  and whose HELLO has not arrived. After the start the race takes nobody new.
- An account may send 20 requests in one match. More are dropped, and so is anything but `{"yes":true}`.
- The flag and `maint.begin` are checked at the first yes.
- One race is one match id. Anything paid per match can be paid once per match id and no more: a match
  has one result, and a rematch cannot repeat it. A caller that stores a match id has to follow `started` to
  the next one. A party's trip does not: it stays with the first match, which passes a `drop` on.
- A result row's `human` says who drove at the line, not who drove the race. `raceTicks` counts from GO
  to the kart's finish and `drivenTicks` how many of those its player drove; whoever pays for a race has
  to look at that share. An open page with hands off counts as driving, while its kart stands still.

## RPCs

All take a `sproto-racer` game session, except `racer.metrics`.

| RPC | Body | Answer |
|---|---|---|
| `racer.version` | `{}` | versions, the circuit ids, and `enabled`: whether this account may open a room or queue |
| `racer.room_create` | `{ version?, simVersion?, courseId?, mode?, maxSeats? }` | `{ matchId, code, maxSeats }` |
| `racer.room_join` | `{ code, version?, simVersion? }` | `{ matchId }` |
| `racer.online_count` | `{}` | `{ count, rooms }`: players in rooms, at most 3 s old |
| `racer.metrics` | `{ matchId }`, http key only | loop times and the host's counters for one room |

Errors are `{ error, message }`: `wrong_scope`, `version_mismatch`, `sim_version_mismatch`,
`invalid_course`, `bad_mode`, `online_off`, `maintenance`, `rate_limited`, `busy`, `room_not_found`.

## Limits

| Limit | Value | Why |
|---|---|---|
| Players in a room | 6 | Twelve karts cost three times as much and had single ticks over the 16.7 ms budget in the game's own goja measurement. Raise `MAX_HUMANS` and `SEATS` after measuring twelve on the production host. |
| Rooms on the node | 12 | Each room is a VM stepping 60 times a second. A room holds one of twelve storage slots, claimed before it is created and written only if nobody else has it, so requests at the same moment cannot go over. `busy` beyond that, for a new room and for a new quick-race ticket. A slot whose room died without closing is reused once it is ten seconds old. |
| A quick-race group | 2 to 6 | A ticket asking for more is cut to six when it is added. |
| Rooms one account creates | 5 a minute | A count in the node cache. Requests at the same instant can slip past it; the node limit above is the hard one. |
| Code lookups by one account | 8 in 10 s | So codes cannot be guessed in bulk. The same kind of count. |
| Messages | the host's own budgets | 72 inputs a second with a burst of 240, 5 control messages a second with a burst of 10. Over that, input is dropped and counted. |

`maint.begin` refuses new rooms and tickets, and `maint.live` counts a room with players as a hard
match, so a deploy drain waits for races.

## Turning it on

```sql
INSERT INTO game.server_flags (key, state) VALUES ('racer_online', 'on')
ON CONFLICT (key) DO UPDATE SET state = 'on', updated_at = now();
```

`allowlist` and `percent` work as for every flag (`server/README.md`). Every player needs it, also one who
joins a friend's room or travels there with a party. Turning the flag off stops new rooms, tickets, joins and rematches (`online_off`);
a race that is on runs to its end, and its players may come back to it. A change is seen within five
seconds.

## Measured

On an Apple M5 Pro, Nakama 3.41.0 in Docker (`server/docker-compose.yml`), 27 November 2026.

One full race: Test Track 01, three laps, six karts. Three were players running the game's own
client (`src/net/rollback-client.js` at Sproto-Racer `7855a8c`, steered by the AI's decision code)
over real sockets through the hub SDK; three were the server's AI. One player's socket was dropped
for three seconds, twenty seconds in.

| | |
|---|---|
| Race length | 19,356 ticks (5 min 23 s) |
| Client and server agreement | The clients compared their state with the server's 646, 646 and 640 times. None differed. All three ended on the server's result, and its hash equalled the hash of each client's own final state. |
| The dropped player | Came back with one state message of 5,692 bytes (two chunks) and stayed in agreement to the end. The AI drove the kart meanwhile. |
| Match loop: Nakama's copy of the state, the hub's routing and the host's tick, 19,480 loops | Mean 2.41 ms of the 16.7 ms a loop has. Of the last 600 loops half took 2 ms or less, 95% 3 ms or less, 99% 4 ms or less (`Date.now()` counts whole milliseconds). Ten loops took more than 8 ms. |
| Slowest loop | 58 to 87 ms over three runs: the loop in which everyone is ready and the host builds the circuit. It comes once, two seconds before the race starts, and Nakama runs the few loops it delays straight after. |
| Input from the players | 28,949 messages carrying 57,891 input frames. 26 arrived late (around the drop), one was refused (sent before the returning player had said HELLO), none was malformed or over the rate. |

The game's own measurement of the same host in bare goja on the same machine is 1.33 ms a tick
(its `docs/online-netcode.md`); the rest of the 2.41 ms is Nakama and Docker.

Not measured: the production host, twelve karts, and a real network (the clients ran on the same machine).

## Re-vendoring

A client whose simulation version differs from the bundle's is refused at HELLO
(`sim_version_mismatch`), and the version changes whenever anything under the game's `src/sim` or its
match host changes. The game build players load and this bundle therefore go live together.

```bash
node scripts/revendor-racer.mjs <path to a Sproto-Racer checkout>
npx tsx server/test/games/racer_match.test.ts
```

The script copies `build/racer-sim.js`, writes `vendor/racer-sim.pin.json` and rewrites the pinned
constants in `racer_protocol.ts`. The test fails when the file, the pin and the constants disagree, and
it runs the game's own 240-tick smoke race to the hash in the pin.

## Not built

- A countdown for the forced start of a quick race: the race starts and the clients are told, but
  nothing announces the 45 s beforehand.
- One quick-race room per matched group is not guaranteed if Nakama repeats a match callback: a second
  room would sit empty and close after 30 s.
- A matched group that gets no room (the last slot went between queueing and matching, or a deploy drain
  began) is handed a plain Nakama relay token with no match id. Nothing answers in such a match. The
  game's `quickMatch` should treat a matched message without a match id as "try again", and should ask
  for at most six seats.
- A replay log, and results kept anywhere.
