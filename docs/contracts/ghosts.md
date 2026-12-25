# Ghosts of the best runs

Built 2026-12-24 (`games/hub_ghosts.ts` and `games/hub_ghost_texts.ts`, no migration). Switched off: `game.server_flags` has no row `ghost_races`, and a missing row counts as off.

A player races the ghost of a friend, or of one of the best on the board, in HPOS10I's Zone 1 Act 1 and in NOBU's six time trials. The hub keeps one ghost per player and track. A game draws it, and nothing else: ghosts give no Tickets, items, titles or ranks, and never change a time. The ghost of the own best run on one device needs no hub. Both games have that already.

## 1. RPCs

Feature `ghosts.v1`, flag `ghost_races`. All three are for a game's page with an open session, over HTTP (`sdk.rpc()`). A socket takes 8,192 characters, and a ghost can be longer.

| RPC | Body | Answer |
|---|---|---|
| `ghosts.put` | `{ track, course, text }` | `{ kept, time }`. `time` is the one of the ghost that the hub has now |
| `ghosts.list` | `{ track, course, format }` | `{ mine, friends, best }`. `mine` is a row or null, the others are lists of rows, the fastest first |
| `ghosts.get` | `{ track, course, format, userId }` | `{ time, text }`, or `{ time: null }` when there is none |

A row is `{ userId, name, time }`. `friends` has at most 20, `best` at most 5. A friend can be in both. The caller is only in `mine`.

| Track | Game | `course` | `time` | Longest text |
|---|---|---|---|---|
| `z1a1` | `hpos10i` | the layout as it stands in the text, for example `"bb4a0984"` | ticks, 60 a second | 18,788 |
| `1v2`, `2v2`, `3v2`, `4`, `6`, `5` | `nobu` | `courseNumber(variant)`, for example `1` | ms | 44,204 |

- **The texts are the games' own.** HPOS10I: `src/ghost/ghost_codec.ts`. NOBU: `src/game/ghostStore.js`. The hub keeps a text only if the game's own `decodeGhost` would read it (`games/hub_ghost_texts.ts`): the header, HPOS10I's checksum, and points or samples that belong to the time in the header. It hands the text out as it came. A game still reads it as carefully as one from its own storage.
- **`format`** is the version in that header: 1 in both games. A new version, or a reader in a game that takes more or less than before, needs a change here first.
- **HPOS10I has two boards,** ranked and open. The session's row decides which one a call is about. The body has no say in it.

## 2. Which ghosts there are

1. **The board decides.** A ghost needs its player's row on the track's board (`hpos10i_act_time`, `nobu_trial_time`) and may not be faster than that row. HPOS10I's ticks are compared in whole seconds, rounded as `score.submit` rounds them. Slower is fine: after a level has changed, the old time stays on the board.
2. So a game sends the score first and the ghost after its answer. And when a row is deleted, the ghost is gone from the list and from `ghosts.get`. The next run of that player takes its place.
3. **`ghosts.put` keeps** the ghost if there is none, if the one there has another course or format, or if the new one is faster. Otherwise it answers `kept: false` with the time of the one that stays. The same holds for two runs that arrive at the same moment.
4. **A page gets only ghosts of its own course and format.** Any other ghost is not there for it.
5. `best` is looked for among the first 50 rows of the board, `friends` among all friends who have a row. Friends are an empty list while `social_friends` is off for the caller.
6. **Never across a block,** whoever made it. The list leaves the player out. `ghosts.get` answers byte for byte what it answers for a player without a ghost, after the same questions to the database. If the blocks cannot be read, both answer `rate_limited`.

Names are cleaned like those of the board (`HubMatch.cleanName`). One that has nothing left shows the first 8 characters of the id.

## 3. Checks, in this order

| Answer | When |
|---|---|
| `unauthorized` | no login |
| `unsupported` | the flag is off. A flag that cannot be read answers `rpc_failed`, as everywhere |
| `wrong_scope` | not a game's page |
| `session_closed` | not the caller's own open session |
| `sign_in_required` | `ghosts.put` from a guest. A guest may list and get |
| `rate_limited` | more than one `ghosts.put` in 5 s, or more than 30 `ghosts.list` or 30 `ghosts.get` a minute, for each player and game. Every call that gets this far counts |
| `bad_json` | the body is no object, or longer than 4,096 characters (46,252 for `ghosts.put`) |
| `bad_track` | not in the table above, or of another game than the session's |
| `bad_json` | `course`, `format`, `userId` or `text` is missing or of the wrong kind |
| `bad_ghost` | the text is too long, has a character that the game never writes, is not of this track, course and format, or is one that the game would not read |
| `no_score` | no row on the board that this ghost fits |

None of these is worth a second try by itself, `rate_limited` included: a ghost that was not stored is lost, and the next run sends a new one. It never goes into the outbox.

## 4. Storage

Two of Nakama's storage objects per ghost, in one write: `ghost_info` (time, course, format), which the lists read, and `ghost` (text). The write asks for the version of `ghost_info` that was read before; if that one is gone, the hub looks and decides again, three times at most, and then answers `rate_limited`. The key is the track; `z1a1.ranked` and `z1a1.open` for HPOS10I. No client can read or write them (0/0). Nakama deletes them with the account.

## 5. Tests

| Test | What |
|---|---|
| `server/test/unit/hub_ghosts.test.ts` | every refusal and rule above, and every part of a text that the hub looks at |
| `server/test/pg/ghosts.test.ts` | the board's rows, sessions, friends and blocks on Postgres, with times from `score.submit` |
| `packages/hub-sdk/contract/ghosts.json` | contract samples, played on the mock hub (`npm run test:contracts`) and on the server (`server/test/pg/ghosts_samples.test.ts`) |
| `server/test/rt/ghosts.test.ts` | Nakama's own storage: the longest text of each game, stored, listed, fetched, blocked in both directions, and gone with the account; two ghosts of one player at the same moment |

The samples add one key to `given`: `ghosts`, by player and track, `{ "<player id>": { "<track>": { course, time, format?, text?, board? } } }`. `board` is the player's time on the board: the ghost's own when it is left out, no row when it is null. HPOS10I's stand on the open board. On the mock hub, `seedGhosts(hub, given.ghosts)` puts them in place.

The mock hub knows `ghosts.v1` (`packages/hub-sdk/src/mock/ghosts.ts`). It counts no calls a minute.

Measured on 2026-12-24 in Nakama 3.41, on a busy development Mac: the script reads the longest HPOS10I text in 22.4 ms and that of a real run in 1.8 ms, the longest NOBU text in 2.4 ms and that of a real run in 0.1 ms (medians of 200 groups; the slowest group took 64.6 ms for each of the longest HPOS10I texts).

## 6. Turning it on

The owner does this, once a game that uses it is live:

```sql
INSERT INTO game.server_flags (key, state) VALUES ('ghost_races', 'on')
  ON CONFLICT (key) DO UPDATE SET state = EXCLUDED.state, updated_at = now();
```

`'off'` in the same line is the way back. The stored ghosts stay and are not reachable.
