# Realtime: plaza, chat and game servers

The hub runs one Nakama OSS node. Realtime pieces are authoritative matches (one goroutine and one JS VM each), Nakama chat channels, and RPCs. This page is the guide for the hub and for the game agents that add server code here. The frozen contract (ids, file ownership, registries, labels, SDK types) is the "CONTRACT" section of the hub realtime plan; the rules below restate it.

## Ids

| Thing | Values |
| --- | --- |
| Game ids (`ctx.vars.game`, matchmaker `properties.game`, label `game`) | `nobu`, `sproto` (Sproto Duel), `sproto-fighter`, `sproto-arcade`, `sproto-coop-battle`, `sproto-open-world`, `sproto-racer`, `peoples-bitcoin`, `hpos10i`. The plaza is scope `hub` with no game. `sproto-duel` is never an id. |
| Match modules | `hub` (plaza), `sproto_duel` (Sproto Fighter, existing), `sproto_arena` (Sproto Duel), `sproto_arcade_coop` (Sproto Arcade), `sproto_coop` (Sproto Coop Battle), `sproto_racer` (Sproto Racer), `pb_world` (People's Bitcoin), `open_world` (Sproto Open World) |
| Realtime RPCs | hub: `hub.join`, `hub.presence`, `hub.champions`, `chat.report`. Sproto Duel: `sproto.room_create`, `sproto.room_join`, `sproto.online_count`, `sproto.standalone_session`. Sproto Arcade: `arcade.coop_create`, `arcade.coop_join`, `arcade.coop_quick`. Coop Battle: `coop.version`, `coop.room_create`, `coop.room_join`, `coop.queue_cancel`, `coop.resume`, `coop.metrics`, `coop.golden`. Sproto Fighter: `fighter.record`, `fighter.room_create`, `fighter.room_join`, `fighter.ranked_check`. Racer: `racer.version`, `racer.room_create`, `racer.room_join`, `racer.online_count`, `racer.metrics`. PB: `pb.worlds`, `pb.friends_move`, `pb.bench`. Open World: `openworld.join`. New ids are prefixed by their owner. `InitModule` in `server/modules/src/main.ts` has the full list, with the economy, save, board, pet and feedback RPCs. |
| Migrations | One shared sequence. Take the next free number in [migration-allocations.md](migration-allocations.md). |

## SDK (`@metaverse/hub-sdk` 0.17.0)

Games use `realtimeFromSdk(sdk)` after `init(game)`. It returns `null` standalone, so the game stays offline. See `packages/hub-sdk/README.md` § Realtime for the API (`joinMatch`, `joinViaRpc`, `addMatchmaker`, `joinChat`, `rpc`, reconnect semantics) and `createMockRealtimeServer` for unit tests. Game-specific transports (Sproto's flat `send`, PB's `rt.send(op, data)`) are adapters in the game repo over `MatchHandle`.

`MatchHandle.send` is a synchronous enqueue (no Promise per call). Server hook errors arrive as `HubSdkError` whose code is parsed from `Error: <code> at …`; a rejected match join is `match_rejected:<rejectMessage>`.

Vendor the SDK into a game repo with `npm run vendor:sdk -- /path/to/game-repo [--branch <name>]` (builds, copies `dist/**/*.js` + `.d.ts` without maps, rewrites the VENDOR.md header, prints the manifest).

## Adding a game's server code

A game file in `server/modules/src/games/` is compiled by the tsconfig `include` (after every hub file, alphabetically), so it is not listed anywhere. Vendor bundles in `server/modules/vendor/*.js` are appended in alphabetical order.

```ts
// server/modules/src/games/sproto_arena.ts
namespace SprotoArena {
  export var MATCH_NAME = "sproto_arena";
  export var handler: nkruntime.MatchHandler<State> = { /* matchInit … matchSignal */ };
  export function onMatched(ctx, logger, nk, matches): string | void { return nk.matchCreate(MATCH_NAME, { /* … */ }); }
  export function rpcRoomCreate(ctx, logger, nk, payload): string { /* … */ }
}
// Nakama resolves handlers by global function name: top-level named wrappers.
function sprotoArenaInit(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, params: { [k: string]: unknown }) {
  return SprotoArena.handler.matchInit(ctx, logger, nk, params);
}
// … sprotoArenaJoinAttempt, Join, Leave, Loop, Terminate, Signal, rpcSprotoRoomCreate, rpcSprotoRoomJoin
HubGames.register({ game: "sproto", matchmaker: SprotoArena.onMatched });
HubSchema.register({ id: "0020_sproto_pvp", statements: [ /* … */ ] });
```

Then, only between the game's markers in `InitModule` (`server/modules/src/main.ts`):

```ts
  // >>> game: sproto (Sproto Duel) registrations
  initializer.registerMatch("sproto_arena", { matchInit: sprotoArenaInit, matchJoinAttempt: sprotoArenaJoinAttempt, matchJoin: sprotoArenaJoin, matchLeave: sprotoArenaLeave, matchLoop: sprotoArenaLoop, matchTerminate: sprotoArenaTerminate, matchSignal: sprotoArenaSignal });
  initializer.registerRpc("sproto.room_create", rpcSprotoRoomCreate);
  initializer.registerRpc("sproto.room_join", rpcSprotoRoomJoin);
  initializer.registerRpc("sproto.online_count", rpcSprotoOnlineCount);
  initializer.registerRtBefore("MatchmakerRemove", rtBeforeSprotoMatchmakerRemove);
  // <<< game: sproto
```

Rules:

- Registration calls must sit lexically inside `InitModule`, and each handler argument must be the identifier of a top-level function (Nakama parses `InitModule` to find them). The unit harness checks this.
- Matchmaker routing goes through `HubGames.register({ game, matchmaker })`; `main.ts` owns the single `registerMatchmakerMatched` hook, which routes by `matches[0].properties.game` and creates nothing when entries disagree.
- Game agents do not edit `tsconfig.json`, `append-vendor.mjs`, `package.json`, `nakama.d.ts`, `sproto_nakama.d.ts`, `schema.ts` or `rpcs.ts`. Extra typings go in `games/<game>_nakama.d.ts` by interface merging: `declare namespace nkruntime { interface Nakama { … } }`.
- Migrations: `HubSchema.register({ id, statements })` at top level of the game file, with the next free number in `migration-allocations.md`. The runner refuses an unapplied id below the highest recorded one, so PRs merge and deploy in id order, or a late PR renumbers above the highest recorded id first. An older release still boots on a database with newer migrations, so a rollback works. Pass `breaksOlder: true` when older code cannot run on the changed schema: older releases then refuse to boot on it.

## Shared server helpers

| Namespace | File | Use |
| --- | --- | --- |
| `HubGames` | `hub_games.ts` | `register`, `matchmakerFor`, `roomAllowed`, `matchmakingAllowed`, `list` |
| `HubSchema` | `schema.ts` | `register`, `all` (sorted), `apply` |
| `HubEconomy` | `server_economy.ts` | `earn`, `spend`, `sell`, `balance` with `{ userId, sid, game }` |
| `HubBoards` | `leaderboard.ts` | `recordWin(nk, userId, boardId, matchId)`: server-only +1, idempotent per match |
| `HubShards` | `shards.ts` | `place(nk, logger, { module, kind, max, softMax, params?, preferMatchId? })` |
| `HubChat` | `chat_guard.ts` | channel join/send guard (validation, rate limit, mute, filter) |
| `HubRt` | `rt_hooks.ts` | matchmaker dispatcher, `MatchmakerAdd` / `MatchCreate` before-hooks |
| `EarlyMessages` | `early_messages.ts` | `sort(nk, state, messages, tick, opCode, here)` at the start of `matchLoop`, for a message that the page says only once |

**A page's first message can come before its `matchJoin`.** Nakama answers a join before it calls `matchJoin`, and a loop that was already queued runs in between. Until `matchJoin` Nakama also drops, without a word, what the match sends to that socket. So a room that ignores a sender it does not know, or answers one, loses the `HELLO` of a page that says it only once. `EarlyMessages.sort` keeps such a message, one for each socket, and hands it out in the loop after the `matchJoin`. It forgets it after 256 loops. The rooms of Sproto Arcade, Sproto Fighter, a Sproto Duel party, People's Bitcoin (`HELLO`) and Open World (`SETTINGS`) use it. Coop Battle does the same in its own `onHello`. Sproto Racer's page repeats its `HELLO` until it is answered, and the plaza's page sends its profile after the first `SNAPSHOT`.

Ticket crediting from a match goes through `HubEconomy` only:

- `sid` is the joiner's `ctx.vars.sid`, captured in `matchJoinAttempt`.
- Server-only reasons start with `srv_` (for example `srv_pvp_win`). The public `tickets.earn` RPC rejects them with `server_reason`. Each game adds its own `game.event_rule` rows in its migration range.
- Keys are deterministic per real-world event (`sproto:pvp:<matchId>:<userId>`) and sealed before the call, so a retry reuses the same key and amount; `game.idempotency` makes it exactly-once (`idempotency_mismatch` if the amount changes).
- Earns need the game session to be open (6 h lease from portal entry; entering another portal closes it). On `session_closed`, keep the amount pending and tell the client.

`sproto_wins` is server-only: `score.submit` answers `{ accepted: false, reason: 'server_board' }`, and only `recordWin` writes it.

## Labels and placement

Every authoritative label is JSON with `game`; most also have `kind` (Sproto Arcade's co-op label has `mode` instead). The ones placement and room lookup query:

| Match | Label |
| --- | --- |
| Hub | `{"game":"hub","kind":"hub","shard":N,"players":n,"max":100,"open":bool}` |
| Sproto Duel | `{"game":"sproto","kind":"sproto_arena","v":"2","open":bool,"code":"ABC234"|""}` |
| PB | `{"game":"peoples-bitcoin","kind":"pb_world","world":N,"players":n,"max":100,"open":bool,"sim":"<PB_SIM_VERSION>"}` |
| Open World | `{"game":"sproto-open-world","kind":"open_world","shard":N,"max":60,"open":bool}` |

- Query booleans as `+label.open:T` (`:true` matches nothing). Numeric ranges work (`+label.players:<90`). Query by `+label.kind:<kind>`.
- A new match shows in `matchList` about 1 s after `matchCreate`, so placement returns the id it created. Use the listing's live `size` for fullness; the label count lags.
- `nk.matchCreate` works inside `InitModule` (hub shard 1, PB worlds at boot).
- Placement is least-full open instance (`size < softMax`). A preferred match (a reconnect or a friend's world) is accepted past the soft cap, up to `max`.

Opcodes are per match; each match owns its whole opcode space.

## Scopes

| Session | `ctx.vars` | May |
| --- | --- | --- |
| Hub (device or email auth) | `{ scope: "hub" }` | join `hub` matches, chat in `hub.<shard>`, DMs, groups; matchmake only for games registered with `hubScope` (Sproto Fighter) |
| Game (portal ticket) | `{ scope: "game", game, sid, ranked }` | matchmake with `properties.game === ctx.vars.game`; join its game's matches; chat only in rooms its game registered (none in this round) |

`ctx.vars` is `null` for sessions without vars, so guard it. RT before-hook envelopes are camelCase (`envelope.channelJoin.target`, `envelope.matchmakerAdd.stringProperties`); throwing rejects the request. Clients cannot create relayed matches (`MatchCreate` is rejected).

## Runtime constraints (goja)

No `TextEncoder`/`TextDecoder`, `crypto`, `structuredClone`, `fetch` or `setTimeout`. `globalThis`, `new Function`, regex lookbehind and named groups, class fields and `?.`/`??` work. `localcachePut` accepts only strings, numbers and booleans (store JSON strings). `broadcastMessage` accepts strings and `ArrayBuffer`. Each match VM evaluates the whole `index.js`, so vendor bundles must parse content lazily.

## Tests

`npm test` runs `server/test/unit/run.ts`, which builds the module once and then runs every `server/test/unit/*.test.ts` and `server/test/games/*.test.ts` (game agents add files there; `package.json` is not edited).

```ts
import assert from 'node:assert/strict';
import { checkRegistrations, loadModule, plain, presence } from '../unit/harness';

const mod = loadModule();                                    // runs InitModule against a fake nk
assert.deepEqual(checkRegistrations(mod.source).issues, []);
mod.nk.onSql('game.earn_tickets', () => [{ result: '{"balance":20}' }]);   // scripted SQL
const m = mod.startMatch('sproto_arena', { players: '[]' });  // nk.matchCreate + driver
m.join([presence('u1')], { vars: { scope: 'game', game: 'sproto', sid: '…' } });
m.loop([{ sender: presence('u1'), opCode: 1, data: { v: 3 } }]);
assert.equal(m.dispatcher.sent(2).length, 1);
const out = mod.call('sproto.room_create', { userId: 'u1', vars: { scope: 'game', game: 'sproto', sid: '…' } }, { v: 3 });
const routed = mod.matchmake([{ presence: presence('a'), properties: { game: 'sproto' } }, { presence: presence('b'), properties: { game: 'sproto' } }]);
```

The module runs in `node:vm` with only ES built-ins. Values that come out of the vm realm need `plain()` before `assert.deepEqual`. The fake `nk` covers SQL (scripted), localcache (throws on objects), storage with OCC versions, `matchCreate`/`matchList`/`matchGet`/`matchSignal`, accounts, users, friends and notifications.

Docker (hub agent only; compose ports and project name collide between worktrees): `npm run test:dup` and `npm run test:rt` against `server/docker-compose.yml`. A game agent that wants a live smoke uses plain `docker run` with its own names and port (`pg-<game>`/`nk-<game>` on `net-<game>`, Nakama on host port 7360 for sproto or 7370 for PB) and removes the containers afterwards.

## Plaza (hub match)

Constants (`HubMatch`, mirrored in `apps/hub/src/net/protocol.ts`; a unit test compares them): 10 Hz, 100 slots, soft cap 90 (placement only), 20 s rejoin grace, empty shards close after 2 min (shard 1 never).

| Op | Dir | Body (JSON text) |
| --- | --- | --- |
| 1 `POSE` | c→s | `[xCm, yCm, zCm, yaw8, anim]` ints, ≤ 64 bytes; the client sends at most 10/s when changed plus a 1 Hz keepalive; latest per tick wins |
| 2 `SNAPSHOT` | s→joiner | `{t, you, shard, roster:[Entry], p:[[slot,x,y,z,yaw,anim]]}` (also after a rejoin) |
| 3 `DELTA` | s→zone | `{t, p:[...]}` changed slots only, one broadcast per occupied 50 m grid cell in each zone (plaza y > −50 m, bar y < −250 m): players in the 3×3 cells around the receiver every tick, farther ones at 2 Hz |
| 4 `ROSTER` | s→all | `{add?, del?, upd?}` |
| 5 `PROFILE` | c→s | `{character, staff, pet, name?}`, 1 per 2 s. `pet` is ignored: it comes from the stored loadout |
| 6 `EMOTE` | c→s→zone | `{e: wave|dance|cheer}`, 1 per s |
| 7 `TRAVEL` | c→s | `{game}`: others see where the player is going |
| 8 `REPLACED` | s→c | `{v:1, reason:"replaced"}`, only to a session a newer one replaced, just before its kick |

`Entry = {s, u, n, c, st, pt, r, g, away, lk?}`; `lk` is what the player wears (slot to item id, without the pet) and is left out when that is nothing. After `loadout.equip` a signal `{"op":"look","u":…}` makes the match read it again. Poses are validated (bounds, 4.2 m/tick horizontal and 3 m vertical slack, zone changes allowed as teleports; ten rejected poses in a row accept a snap). A second session of the same user takes over the slot and the old one is kicked (the client then stands down instead of fighting the other tab). `matchSignal("status")` returns `{shard, players, games}`.

Bandwidth at 100 players in one shard: a full delta is ≈ 2.4 KB of JSON (asserted < 3.2 KB in the unit test), so worst case ≈ 32 KB/s per client with base64 overhead when everyone stands within the 3×3 cells, and less when they are spread out. Relics are refreshed in one batched query, a quarter of the slots every 10 s.

## Open World room

Players of Sproto Open World see each other in rooms of the match module `open_world` (`server/modules/src/games/open_world_room.ts`). The rooms are off until both flags, `social_friends` and `open_world_presence`, are on; a flag without a row is off. The feature `openworld.v1` in `profile.get` follows the same two flags. A room only passes on where people stand and who waves. It gives nothing, saves nothing, and nothing is decided from what a player sends about themselves.

**Before `open_world_presence` is switched on for anyone, one decision is still open:** Nakama itself tells everyone in a room the user id and the raw username of everybody else in it ([who sees whom](#who-sees-whom)). Either that is accepted, or the rooms have to be changed first.

This is version 1 of the message format. The hub and the game both follow it: change this section first, then the code.

### Constants

| Thing | Value |
| --- | --- |
| Label | `{"game":"sproto-open-world","kind":"open_world","shard":N,"max":60,"open":bool}`. `open` is true below 50 players. There is no `players` field, because no count is ever sent |
| Ticks | 5 a second, 200 ms |
| Players | 60 at most, new ones until 50, at most 8 rooms. A room that is empty for 2 minutes closes, also the first one |
| Position | whole centimetres of the feet, or of the ground under the bull while riding: x −1000 to 589800, y −5000 to 30000, z −1000 to 257000. The ground itself is x 0–1536 m, z 0–2560 m (overworld), x 4096–4608, z 0–512 (Rootdeep) and x 5120–5888, z 0–768 (Pacha) |
| Cell | 64 m: `floor(x / 6400)`, `floor(z / 6400)`. Height does not count. Near means your cell and the 8 around it |
| Direction `yaw` | 0 to 255 for a full turn. 0 looks to +Z, 64 to +X |
| Class | 0 `wizard`, 1 `soldier`, 2 `pepe_warrior`, 3 `pepe` |
| Animation | the first that fits: 5 fly (riding, in the air), 4 ride, 3 jump (not on the ground), 0 idle (under 0.3 m/s), 1 walk (under 2.6 m/s), 2 run. Attacks, hits, rolls and lying defeated are sent as what the legs do |
| Time `t` | whole milliseconds on the room's own clock since it started. Not a tick number: a slow server skips ticks |

**Slot.** A whole number from 0 to 119 that stands for one connection in one room. Hiding, pausing and changing settings keep it. Every new connection gets a new one, also a second tab and a reconnect. The slot that is free longest is given first, so a slot rests before somebody else gets it. The game never stores or shows a slot, and uses `u` for hide, block and report.

### `openworld.join`

Over the socket: `rt.joinViaRpc('openworld.join', { v: 1 }, { v: '1' })`. Request `{"v":1}`, answer `{"matchId":"<id>","v":1}`, 6 calls a minute. An account that still stands in a room gets the same room again, also a full one, so that a second tab replaces the first. Everyone else goes to the emptiest open room, as in the plaza (`HubShards.place`).

| Code | When | The game tries again |
| --- | --- | --- |
| `unauthorized` | no account | never |
| `unsupported` | one of the two flags is off | after 5 min |
| `wrong_scope`, `session_closed`, `wrong_game` | not an open game session of this game | never |
| `bad_json` | the body is no object, or `v` is no whole number | never |
| `rate_limited` | more than 6 in a minute | after 1 min |
| `version_mismatch` with `want: 1` | the hub does not know this `v` | never |
| `rooms_full` | 8 rooms and none below 50 | after 1 min |
| `rpc_failed`, `status` 500 | a flag or the database cannot be read | after 1 min |

"1 min" is 60 s plus a random 0 to 30 s, "5 min" is 5 min plus 0 to 60 s, "never" is until the page loads again or the player changes the setting "Other players". Errors of the SDK itself: `no_session` never, a timeout or a lost connection after 1 min, any other code after 5 min. The player sees no error message, and the game goes on alone.

The match checks everything again. Join data is `{ v: "1" }` and nothing else. A refusal arrives as `match_rejected:<reason>`: `unauthorized`, `wrong_scope`, `wrong_game`, `session_closed`, `version_mismatch` (never), `unsupported` (5 min), `full` (60 connections, and this account has none of them) and `try_later` (a flag or the session cannot be read, or a room has sent this account away with `flood` in the last 60 s; both 1 min).

### Game to room

Every body is JSON text. The room ignores what it cannot read, without an answer. Unknown extra fields are ignored alone.

At 150 messages at once, or when more than 20 a second go on for longer, the room ends the connection with `OUT` and `flood`, and no room takes the account for 60 s. Messages the room cannot read count too. The game stays far below: it sends about 5 a second, and a line that hung for 25 s, after which Nakama ends it, delivers about 125 together.

| Op | Body | Limit | Rules |
| --- | --- | --- | --- |
| 1 `POSE` | `[x, y, z, yaw, anim]`, five whole numbers | 64 bytes | the newest in a tick counts. A wrong one keeps the old position and is no sign of life |
| 1 `POSE` (hide me) | the text `0` | | hides at once, also when a pose follows in the same tick. Shown again 1 s after the hide at the earliest, with the newest pose since then |
| 2 `SETTINGS` | `{"class":2,"show":0,"slow":0}`: `show` 0 everyone, 1 friends; `slow` 0 or 1. All three, always | 64 bytes | the newest in a tick counts. `class` counts once per connection. `show: 1` works at once, going back to 0 only 5 s after the last change. A wrong one keeps the old settings |
| 3 `GREET` | `{"to":17}`, a slot | 32 bytes | one in 3 s, only to someone the room has shown you. Dropped without a word when you are muted (`game.chat_mute`) or that cannot be read, when you are hidden, or they have gone |
| 4 `REFRESH` | `{}` | 16 bytes | reads your blocks, friends, preference and mute again at once. Once in 2 s; one that comes sooner waits and is never lost |

After `joinViaRpc` and after every `onRejoin` the game sends `SETTINGS`, then `POSE`. Until both have arrived nobody sees you and you see nobody. The game sends a pose at most 5 times a second when one of the five numbers changed, otherwise one every 2 s.

### Room to game

Order within a tick: 15, 12, 13, 14. The game ignores a message with an unknown number or a wrong shape, a single wrong row or entry, an unknown field, and every slot it does not know, also its own.

| Op | Body | When, and what the game does |
| --- | --- | --- |
| 11 `HELLO` | `{"v":1,"you":4}` | once after each join. `you` is your slot. Another `v`: leave, never again on this page |
| 12 `NEAR` | `{"t":81200,"all":1,"add":[Entry],"del":[9]}` | who came near or left. `all`, `add` and `del` may be missing. At most 16 entries, the nearest first, the rest in the next ticks. Apply `all`, then `del`, then `add` |
| 13 `MOVES` | `{"t":81400,"p":[[17,25631,1350,5822,66,2]]}`, rows `[slot, x, y, z, yaw, anim]` | only people whose pose changed since your last `MOVES`. No row means no change, never "gone". Not sent when empty |
| 14 `GREETED` | `{"from":17,"to":4}` or `{"from":17}` | goes to everyone who sees `from`, not to `from`. Only the person greeted gets `to`, their own slot |
| 15 `OUT` | `{"v":1,"reason":"replaced"}` | just before the room ends your connection |

`Entry = {"s":17,"u":"<user id>","c":2,"p":[25600,1350,5800,64,2],"n":"Kenji"}`: slot, user id, class, position as in `POSE`, name. `n` is there only for friends: 1 to 24 characters from A–Z a–z 0–9 space `_` `-` `.`; show it as text, never as HTML. An entry for a known slot replaces the old one.

`all: 1` means "forget everyone first". It is on the first `NEAR` each time you become visible, also when nobody is near. After a join, a rejoin or a hide the game ignores 12, 13 and 14 until it comes.

`OUT` reasons: `replaced` (a newer connection of this account) and `session_closed`: never again on this page. `off` (a flag was turned off): 5 min. `restart` (the server stops), `full`, `flood` (far too many messages) or an unknown reason: 1 min. `idle` (no valid pose for 10 minutes): join again when the player plays on. The game calls `rt.disconnect()` itself: Nakama says nothing to a connection that was sent away, and the SDK's match stays `open`.

`slow: 1` holds 13 back to the ticks where `tick % 5` is 0 or 2, with everything that changed since the last one. 12, 14 and 15 are never slowed.

### Who sees whom

A and B see each other only when all of this holds, and then both do:

1. Both have sent `SETTINGS`, sent a valid pose in the last 10 s, and are not hidden. Somebody who falls silent disappears for the others and is sent nothing until poses come again.
2. They are near each other.
3. Neither has the other in the list of `HubFriends.blockedIds`, and both lists could be read.
4. If one of them has `show: 1`, they are friends: each is in the other's `friendIds`.

None of the room's own messages (11 to 15) ever holds a row, an entry or a wave of someone the receiver may not see. People who see the same share one text per cell; everyone else gets their own. The table is about these messages.

| | Stranger (guests too) | Friend |
| --- | --- | --- |
| Slot, user id, class, position, direction, animation, waves | yes | yes |
| Name `n` | never; shown as the class | `HubMatch.cleanName`, left out when it is empty, when `HubChat.filter` masks or refuses it, or when that friend's preference is `presence: nobody` |
| Level, items, health, progress, number of players, "they blocked you", "you are muted" | never | never |

**Nakama itself tells more, and the room cannot stop it.** The answer to a match join and every `match_presence_event` hold the user id and the raw username of everyone who is, comes into or leaves the room: strangers, hidden players and people with a block too. So the rules above decide what the game shows, and they do not keep a name or somebody's presence in the room secret from whoever reads the connection itself. The game takes people from the room's own messages only. It never reads, shows, counts or logs `match.presences`, `match.onPresence` or `match.label`.

The room checks every player again every 30 s, spread over the ticks: blocks, friends, preference, name, mute, both flags, and that the session is still open. A flag or session that cannot be read changes nothing; while names and mutes cannot be read, friends see the class and waves are dropped. While blocks or friends cannot be read, this player sees nobody and is seen by nobody, and the room tries again every 5 s. A block or a new friend works in the next tick when the game sends `REFRESH`, otherwise within 30 s. In the room's own messages a block looks to the other person like someone who left; what Nakama sends does not change with a block or a hide.

### What the game does

| Event | Game | Room and the others |
| --- | --- | --- |
| Dream, Infinite Blue | sends `0` and empties its list. Afterwards poses again | `del` in the next tick |
| Pause, a menu that stops the game, a hidden tab, loading | sends nothing and keeps its list until the next `all: 1` | after 10 s without a valid pose the same as a hide |
| Dungeon, title, arena, yard, waves, "Other players: off" | `rt.disconnect()` | `del` in the next tick |
| Second tab or device | the old page gets `OUT` with `replaced` and stays out | the old slot goes, a new one comes |
| Block | hides the person at once by `u`, calls `friends.block`, then sends `REFRESH`. If the call fails they stay hidden on this page, and the game says so | both get a plain `del` in the next tick |
| New friend | sends `REFRESH` after a `friends.add` that answered `state: 0` | names in the next tick |
| Connection lost | removes everyone at once. The SDK joins the same room again for up to 60 s, then 1 min | `del` when Nakama notices, at the latest after 10 s without a pose |
| `kicked` or `ended` without `OUT` | 1 min | |

**Drawing.** The game shows the room 0.4 s late, 1 s with `slow: 1`. On a later line it shows it as late as the latest message of the last 10 s was (at most 3 s) and 0.25 s more, or 0.65 s with `slow: 1`, if that is longer. The shown time runs at most a fifth faster or slower to get there, and jumps ahead only when it is more than 4 s behind that (a page that slept). It goes back at once only when a message comes that is later than the shown time allows, and no further than the message before: nobody has moved since.

After a gap of more than 0.6 s (1.2 s with `slow: 1`) between two rows the person stood still until just before the new row: the step is not stretched over the gap. More than 45 m/s is a jump: fade out and in. If one of the two rows says `fly`, more than 90 m/s is. When the last row says `jump` and nothing newer is known for 2 s, the person comes down and stands; a bull in flight stays in the air. Everyone up to 64 m away is always in the list, farther ones only sometimes, so nobody is drawn beyond 64 m.

### Late lines

Lateness is `(arrival − t)` minus the smallest `(arrival − t)` of the last 60 s, measured on 12 and 13. Three messages in a row over 1.5 s: `slow: 1`. Three over 3 s: disconnect, 1 min. Nothing over 0.5 s for 60 s: `slow: 0`. Do not measure in the first 2 s after a hidden tab or a frame longer than 1 s.

### Versions

`v` goes up only when an old reader would get something wrong. A new op to the game, a new field, class, animation or `OUT` reason needs none: the hub learns it first, then the game sends it. An unknown class is drawn as 0, an unknown animation as 0, or as 2 when the person moves.

Samples both sides test: `[25600,1350,5800,64,2]`, `[419200,0,9600,0,0]` (cell 65,1), `[550400,4000,6800,255,5]` (cell 86,1) and `0` are good. `[1,2,3,4]`, `[1.5,0,0,0,0]`, `["1",0,0,0,0]`, `[600000,0,0,0,0]`, `[0,30001,0,0,0]`, `[0,0,0,256,0]`, `[0,0,0,0,6]`, `[0,0,0,0,0,0]`, `1`, `null`, `{}` and an empty body are not. Wrong settings: `{"class":4,"show":0,"slow":0}`, `{"class":1}`, `{"class":1,"show":true,"slow":0}`. Wrong greetings: `{"to":120}`, `{"to":"4"}`, your own slot.

### Size

With 60 people in one spot a `MOVES` is about 1.9 KB of JSON at most. Neither 12 nor 13 may be larger than 2,600 bytes (asserted in the unit test). 60 people who all walk in one spot get about 12 KB/s each, base64 and envelope included; spread over 1.5 km about 1 KB/s. A tick then took 2 to 5 ms of processor time in goja (mean, on a busy Apple M5 Pro); the server has not been measured. `scripts/load/open-world-bots.ts` fills rooms on a test server and checks the budget: 95% of the players get at most 16 KB/s and send at most 1 KB/s.

Tests: `server/test/games/open_world_room.test.ts` (every rule of the room, in `npm test`) and, on a live stack, `server/test/rt/open_world.test.ts` (in `npm run test:rt`).

## Chat

Rooms are `hub.<shard>` from `hub.join`. `HubChat` (RT before-hooks) enforces: rooms per scope (hub: `hub.<n>`, DMs and groups; game scope: only rooms its game registered, none in this round); content `{text, color?, effect?}` ≤ 512 bytes, text NFC-normalised, control/zero-width characters removed, whitespace collapsed, 1–120 characters, colour/effect allowlists (unknown keys dropped); mute (`game.chat_mute`, cached 30 s); profanity masked and hard-list slurs rejected (`chat_rejected`, auto report); token bucket burst 5, 1 per 1.5 s (guests, i.e. accounts without an email, 1 per 3 s); repeats within 30 s rejected (`chat_duplicate`). Edits and removals are rejected (moderators remove through the console). DMs check the target's block list (friend state 3). The client sends `{text, color, effect}` from the `red:wave:` prefixes and shows only the server's copy.

## Scaling

1. **Within a node:** N plaza shards × 100 and N PB worlds × 100, created on demand. Each match is one goroutine and one JS VM, and each VM evaluates the whole `index.js`. Expected capacity on a CCX23 is roughly 600–1000 concurrent plaza/world players, CPU-bound by match loops; confirm with a load test before relying on it (`npm run load:plaza -- --url <nakama> --bots 100`, `scripts/load/plaza-bots.ts`; it needs a named target, and `--test-server <host>` when that is not this computer; the Open World rooms alone: `npx tsx scripts/load/open-world-bots.ts --url <nakama> --bots 60 --spread 40`). All parts together: [load test](operations/load-test.md).
2. **Vertical:** CCX33/CCX43. Postgres stays on the same box until about 2k CCU.
3. **Multi-node:** Nakama OSS does not cluster; the path is Heroic Cloud / Nakama Enterprise. Labels, `matchList` placement, channels and notifications work unchanged across a cluster, so it is a deploy change. Separate regional stacks are not recommended because they split the economy.
4. **Runtime knobs** (`deploy/nakama/config.yml`): `runtime.js_max_count 64`, `socket.max_message_size_bytes 8192`, `socket.outgoing_queue_size 256`, `match.input_queue_size 256`, `match.call_queue_size 256`. `socket.max_message_size_bytes` caps each message Nakama reads from a client socket; a bigger one closes that socket with 1009. The dev compose (`server/docker-compose.yml`, also used by CI) sets only that one, to the same 8192. The other four run at Nakama's defaults there.

## Decisions

- Placement: least-full open shard, soft cap 90 of 100. No `fill` option.
- NOBU (Contract C13): gear-free trials, always eligible (no ranked prompt); one board with per-layout variants. Classic variants `1`/`2`/`3` retain floors 15/15/12 s; current variants `1v2`/`2v2`/`3v2` have floors 25.7/26/20.6 s; levels `4`/`5`/`6` have floors 24/21/30 s. Integer ms, ceiling 30 min; one submit per variant per 5 s. Classic rows remain a separate archive.
- Guests may chat, at 1 per 3 s (accounts 1 per 1.5 s).
- Chat history is kept by Nakama; a 14-day purge job is not built yet.
- The word list is a seed in `chat_words.ts` (hard list ROT13-encoded); extend it there.
- Match handlers credit Tickets only through `HubEconomy` with `srv_*` reasons and deterministic sealed keys.
- `sproto_wins` is server-only.
- Opcodes are per match.
- Sproto Fighter keeps matchmaking on the hub session (`hubScope: true`); every other game matchmakes with its game session.
- The Bar's live board replaces the old wall screen and its HTML tabs (its pages include the per-game and total Verse boards).

## Not built yet (stretch)

The mid avatar tier and a name-label atlas, a shard switcher, `/w` whispers and every other direct chat (closed on the server; friends, blocks and parties are built and switched off, see [social.md](social.md)), `chat.mute` RPC with `HUB_MODERATORS`, the 14-day history purge, binary deltas.
