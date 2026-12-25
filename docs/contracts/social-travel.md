# Contract: friends, blocking, presence, parties, party travel

Agreed and built 2026-12-23 (`hub-social`, migration 0093). All three switches are off: `social_friends`, `social_party` and `party_coop_battle`. Sproto Fighter's room (§7.2), Sproto Racer's (§7.3), Sproto Duel's (§7.4), Sproto Arcade's (§7.5) and the trips into a world of The People's Bitcoin (§7.6) came after it, with the switches `party_fighter`, `party_racer`, `party_duel`, `party_arcade` and `party_peoples_bitcoin`, off as well. How to use it: [social.md](../social.md).

The other contracts are [registry-sdk-touch.md](registry-sdk-touch.md), [sign-in-import.md](sign-in-import.md) and [items-rewards.md](items-rewards.md).

In short:

- A player adds friends, blocks people and forms a party of up to six in the plaza.
- The leader picks a game. Everyone in the party goes there after a 3-second banner with a clear way to stay.
- Their game pages find the same private room by asking the hub. Nothing about a party is in a page address.

## 1. What there was before

Before migration 0093. The rows on friends, on Nakama's own calls and on direct chat are no longer true: §3, §9.

| Fact | Where |
|---|---|
| The SDK's friends API rejects every call with `not_implemented` | `packages/hub-sdk/src/realtime/friends.ts` |
| Nakama's own friend, user lookup, status and party calls have no hook. By reading, any session can use them, guests and game pages too | `InitModule` in `server/modules/src/main.ts` |
| Direct chat needs a hub session. The join checks one side's block only and lets the join through if that check fails. No hub screen opens a direct chat | `HubChat.beforeJoin` |
| `chat.report` works from the hub only, 10 an hour, and writes `game.chat_report` | `HubRealtimeRpc.report` |
| One open game session per account. Opening another closes the first, on every device | index `one_open_session`, `game.open_portal` |
| `portal.enter` needs a hub session, so a game page cannot open another game | `HubRpc.portalEnter` |
| A ticket lives 60 s and works once. A ticket whose session was closed meanwhile still gives a token | `beforeAuthenticateCustom` |
| A reload of a game page keeps its session id (`sid`) | `packages/hub-sdk/src/live.ts` |
| `hub.presence` answers a count per game, not who is where | `HubRealtimeRpc` |
| Any client can list running matches, so a match id is not a secret | `GET /v2/match` |
| Nakama is one node. `nk.localcache` is shared by its runtimes and empty after a restart | `docs/realtime.md` |

Nakama 3.41.0 behaviour this contract relies on, from its source:

| Behaviour | Consequence |
|---|---|
| A block deletes the other person's friend row, but does not send the −9 that a removal sends | `friends.block` removes first and blocks second (§5.1) |
| `GET /v2/account` has `edge_count`, which only goes up when a request arrives | a hook closes the call (§9) |
| It never calls a JavaScript hook for `ListFriendsOfFriends` or `ImportSteamFriends` | the first gets a Lua hook (§9) |
| A request to someone who blocked you does nothing and reports no error | the hub has to remember it, or the sender could tell (§5.1) |
| Deleting a row that is a block unblocks | `friends.remove` must refuse to do that |
| Requests, accepts, removals and direct chats store notifications −2, −3, −9 and −1, with the username they are given | the hub passes a cleaned name, and the SDK never shows them |
| `nk.friendsAdd` throws unless its fifth argument is an object | pass `{}` |
| A party member whose socket drops is removed at once | a Nakama party cannot survive a page load, so the hub keeps its own record |
| The `online` flag needs a socket opened with `status=true`. Only Fighter does that | the hub does not use the flag |

## 2. Design rules

1. Friends and blocks are stored in Nakama's friends (`user_edge`) and reached only through the hub's RPCs.
2. A party is a record in Postgres. It survives page loads and restarts.
3. One heartbeat, `social.beat`, every 45 s from the plaza and every game page. It carries presence, keeps the party place, and finds what a missed push would have told.
4. A push only says "something changed". The page then reads the state.
5. A travel seat is bound to the member's game session. A game page learns its room from `party.arrival`, which reads the caller's own session and nothing from the body.
6. The room is made when the first member arrives. Rooms close within 30 s when empty, and some pages load slowly.
7. Every party room checks its roster on the server.
8. Checking the login and the seat, opening the session, binding the seat and writing the ticket are one database transaction. A refused trip never closes the game a player is in.
9. This area grants nothing. Party rooms pay normal rewards under the existing caps.

## 3. The SDK

Types: `packages/hub-sdk/src/social.ts`, sub-path `@metaverse/hub-sdk/social`.

| Function | Behaviour |
|---|---|
| `socialFromSdk(sdk, { realtime? })` | For game pages. Uses `sdk.rpc`. Null standalone, or when the SDK object has no `rpc` |
| `createSocial({ rpc, realtime?, supports? })` | For the plaza, which has its own client |
| `runPartyArrival(social, adapter)` | Call after `init()`. Never throws (§3.2) |
| `HubRealtime.friends` | The same RPCs over the socket. No longer a stub |

- It works over HTTP alone. With a `HubRealtime`, changes arrive at once instead of at the next beat.
- On a hub that never had `friends.v1` or `party.v1` on this page, `arrival()` answers null, `start()` does nothing, and the other methods reject with `unsupported`.
- `unsupported` has two meanings, and `isMissing(error)` tells them apart. True: this hub does not have friends and parties. The SDK throws that one itself, with status 404. False: the hub answered it, because a switch was off at that moment. The next call may go through, so nothing gives up for good: the heartbeat goes on, `runPartyArrival` asks again, and the plaza reads its list again.
- Once a page has seen a feature, it asks the hub itself and not its own list any more. That list can be read again in a moment in which the hub cannot read a switch, and then it has no friends in it.
- `arrival()` always asks the hub, also when the page's list has no parties: the list may come from such a moment, and the party waits for this player. When both say that there are none, the answer is null. While the hub cannot read its switch, it still answers null at once to a player who came alone, and `room_failed` to one with a seat (§4), so only that player waits. When the hub answers, a heartbeat that `start()` could not begin for want of a feature begins then: a page calls `start()` first.
- When the SDK knows of no feature at all, `socialFromSdk` reads `profile.get` once more before it says so ([registry-sdk-touch.md §3.2](registry-sdk-touch.md)). Otherwise one lost request in `init` would keep a player out of their party's room.

### 3.1 Heartbeat and pushes

- `start({ shard? })` beats at once, then after each answer's `nextMs`. The plaza starts it as soon as the player is signed in, and again with `shard` when the plaza has a place for them: without the first one, a member whose plaza never opens would turn "away" with the page open. When a hidden page becomes visible and the last beat is older than `nextMs`, it beats at once, and a beat that is still unanswered counts no more.
- `session_closed`, `unauthorized`, `no_session`, and a hub that never had the feature on this page, stop the heartbeat. Any other failure waits for the next beat, also a plain HTTP 401: the renewal of a token can fail for a reason that passes. In the plaza a call that is refused for its login first tries to renew it, as a portal does, and goes out once more. Over: the page loads again with the log-in form.
- `onParty` fires when the party changes or goes away. A view of the same party with a lower `rev` is dropped.
- `onInvite` fires once per invite, from a push, or from `party.get` when a beat counts a different number than the page knows, or when `respond` finds that the invite is gone (`invite_invalid`): a newer one may have taken its place. `invites()` answers the page that asks, and fires no `onInvite`.
- `onInviteGone(cb)` fires once, with the invite's id, when an invite this page knew is not open any more: answered here or in another tab, out of time, withdrawn, or the party is over. The page takes the card away.
- `onFriends` fires after the page's own change, on push 1104, on a changed request count, and on Nakama's own −1, −2, −3 and −9. Those four are never shown and never reach the page as text.
- When two answers about different parties cross on the way, the page asks once more. An old answer never brings a party back.

### 3.2 `runPartyArrival`

| Answer | What it does |
|---|---|
| null | result `none`: the game's normal menu |
| `solo` | result `solo`: start normal play |
| `wait` | asks again after `retryMs` |
| `ready` | calls `adapter.join`, reports `arrived(ok)`, result `joined` |
| `ended` | result `failed` with the answer's `code` |
| error `room_failed`, `unsupported` from the hub, a retryable one (`HubSdkError.retryable`), or no answer at all | asks again after 2 s |
| error `version_mismatch` | result `failed`. The page shows "This page is out of date. Reload." |
| any other error | result `failed` with its code |
| on a page without parties in its list: no answer within 6 s, or an error that does not show a seat | see below: result `none` |

- A page whose own list has no `party.v1` gives up sooner, because nearly everybody there came alone. When the hub cannot be reached, it starts no try after 6 s, and stops waiting for an answer then: three tries that fail at once end after 4 s, silence after 6 s, both with `none`. A refusal such as `session_closed` is `none` at once. So a player who never had a party reads nothing about a party's room. All this ends when an answer shows a seat: one that names the trip, or `version_mismatch`, `room_failed` or `game_unavailable`, which the hub only sends after it has found the seat. While nobody can read the list, the rules above stay as they are, and nothing waits for it.
- Asking again stops 30 s after the first call, also when a call gets no answer at all: the result is `failed` with `room_failed`. It reports `arrived(room_failed)` when an answer named the trip.
- `adapter.join` has 60 s, as long as a room waits for its players. Then the seat is given back with `arrived(timeout)`, and the result is `failed` with `timeout`.
- The player waits at most 2 s for `party.arrived` to be answered. If the report is lost, the seat stays `entered`, which harms nothing.
- When `adapter.join` throws `already_in_match`, it tries the same room again every 2 s, for up to 20 s from the first such answer. A game keeps a player's last match for a few seconds after they leave it.
- When the connection was lost on the way (`rt_disconnected`, `rt_timeout`, `rt_connect_failed`, `rt_closed`, `timeout`, or an error without a code), or the hub is busy (`rate_limited`), it tries again every 2 s within the 60 s. The seat is still there, and giving it up for one lost socket could not be undone by a reload. So `adapter.join` connects anew each time.
- When `adapter.join` throws `match_ended` or `match_not_found`, the room ended before this page was in it. Coop Battle's rooms can still be found for about 2 s after they close. Nothing is reported, because that would give the seat up for good. It asks again after 2 s, within the same 30 s, and the hub opens another room or answers `ended`.
- Any other join error is reported with its code, and the result is `failed` with that code. `HubRealtime` puts `match_rejected:` in front of a room's reason; that part is taken off. An error without a code is reported as `failed` when the time is over.
- Every failure ends at the game's normal menu. The session stays open, so the player can still play.
- A page shows its own text for a code. It never shows a raw code or puts one into HTML.

## 4. RPCs

Bodies and answers are JSON. A refusal is `{ error, message, …details }` with HTTP 200, as in every hub RPC. The caller is always `ctx.userId`, never an id in the body.

**Scope.** *hub* is a plaza session. *any* is a plaza or game session. *game* is a game session.

**A game session must still be open.** For a game session, every RPC below first checks that `ctx.vars.sid` is the account's session in state `open`, and otherwise answers `session_closed`. Only the state counts, not the 6-hour lease. A game token without a session row counts as closed. This stops a tab that was left open after signing out, or after another game was opened, from reading friends or reporting a wrong place.

**A hub login must still be good.** For a plaza session, every RPC below first checks `game.login_ok`, as `portal.enter` does, and otherwise answers `unauthorized`. So a login from before a password reset cannot read friends or show the player as online. The login that called `account.sign_out` gets `unauthorized` here too, also after a restart of the hub (`game.social_signed_out`): another tab with the same login would otherwise put the player back in the plaza with its next beat. A login on another device goes on. `portal.enter` is the exception. The login itself stays good after a sign-out ([sign-in-import.md](sign-in-import.md)), so a player who starts a game in that other tab plays it, and friends see it.

**Feature flags.** `friends.v1` covers `friends.*` and `social.*` (flag `social_friends`). `party.v1` covers `party.*` and the `travel` field, and needs both flags, `social_party` and `social_friends`: the heartbeat that keeps a member in their party belongs to the friends. Off answers `unsupported`, before the scope and everything else about the call is checked. `portal.enter` with `travel` answers it too, at the place given in §6.4. A flag that cannot be read answers `rpc_failed`, not `unsupported`: a page must not take a moment without the database for a feature that is gone. One exception: `party.arrival` answers `{ arrival: null }` at once when the caller's session has no seat, so a player who came alone does not wait. With a seat it answers `room_failed`, so a page whose list has no parties at that moment learns that it has to ask again.

**The wrong kind of session has two names**, and a page treats them alike:

| Code | Who answers it |
|---|---|
| `not_hub_session` | Every call that checks with `requireHub` in `rpcs.ts`: `portal.enter`, with `travel` too, `account.*` and `loadout.*`. One exception: `account.mature_set` answers `wrong_scope`, because a `mature` game may call it |
| `wrong_scope` | Every new `friends.*`, `social.*` and `party.*` call, as `hub.join` and the other calls in `hub_rpcs.ts` do today |

A call that exists keeps its code. A new one takes the code of the file it is built in.

**Any RPC can answer** `unauthorized`, `wrong_scope`, `bad_json`, `unsupported`, `session_closed` (game sessions) and `rate_limited`. `rate_limited` carries `retryAt` (epoch ms) when a stored rule decides it.

### 4.1 All of them

| RPC | Scope | Request | Answer | Its own errors | Rate, per account |
|---|---|---|---|---|---|
| `friends.list` | any | `{ state?: 0\|1\|2\|3 }` | `{ friends: SocialFriend[] }` | | 12/min |
| `friends.add` | any; `username` hub only | `{ userId }` or `{ username }` | `{ state: 0\|1 }` | `not_found`, `self`, `sign_in_required`, `muted`, `blocked_by_you`, `friends_full`, `requests_full` | new requests: 10/h, and one per person in 24 h. All calls: 30/min |
| `friends.remove` | any; a friend hub only | `{ userId }` | `{ ok: true }` | `not_found` | declining a request: 120/h. Anything else: 30/h. All calls: 300/h |
| `friends.block` | any | `{ userId }` | `{ ok: true }` | `self`, `not_found`, `blocks_full` | 30/h. From a game session, friends: 5/h |
| `friends.unblock` | hub | `{ userId }` | `{ ok: true }` | `not_found` | 30/h |
| `social.beat` | any | `{ shard?: matchId }` | `{ rev, party: PartyView \| null, invites: number, requests: number, nextMs: 45000 }` | | 6/min |
| `social.prefs` | read any; set hub | `{ set?: Partial<SocialPrefs> }` | `SocialPrefs` | | 30/min |
| `social.report` | any | `{ userId, reason, text?, messageId?, channelId? }` | `{ ok: true }` | `bad_target`, `bad_reason` | 10/h. From the plaza, shared with `chat.report` |
| `party.get` | any | `{}` | `{ party: PartyView \| null, invites: PartyInvite[] }` | | 30/min |
| `party.invite` | hub | `{ userId }` | `{ sent: true }` | `sign_in_required`, `not_leader`, `party_full`, `not_allowed` | 12/min, 60/h, the same person once a minute, and not for 10 min after their "no" |
| `party.respond` | any | `{ inviteId, accept: boolean }` | `{ party: PartyView \| null }` | `sign_in_required`, `invite_invalid`, `party_full` | 20/min |
| `party.join` | hub | `{ friendId }` | `{ party: PartyView }` | `sign_in_required`, `invite_invalid`, `party_full` | 10/min |
| `party.leave` | any | `{}` | `{ ok: true }` | | 20/min |
| `party.set` | hub | one of `{ kick: userId }`, `{ leader: userId }`, `{ open: 'invite'\|'friends' }` | `{ party: PartyView }` | `not_in_party`, `not_leader` | 30/min |
| `party.travel` | hub | `{ game, members?: userId[], options? }` or `{ cancel: true }` | `{ party: PartyView }` | `not_in_party`, `not_leader`, `bad_game`, `bad_options`, `party_too_large { seats, size }`, `party_too_small { min }`, `members_unavailable { userIds }`, `game_unavailable { code }`, `maintenance { retryAt }` | new trips: 4/min, 30/h |
| `party.stay` | any | `{ travelId }` | `{ ok: true }` | `not_on_travel` | 20/min |
| `party.arrival` | game | `{ versions?: { [key]: string } }` | `{ arrival: PartyArrival \| null }` | `version_mismatch { want }`, `game_unavailable { code }`, `room_failed` | 40/min |
| `party.arrived` | game | `{ travelId, ok: boolean, code? }` | `{ ok: true }` | `not_on_travel` | 20/min |
| `pb.friends_move` | game, only `peoples-bitcoin` | `{}` or `{ ask: userId[] }` | §10.1 | `sign_in_required`; for each person §10.1 | 20/min |
| `portal.enter` (exists) | hub | adds `travel?: travelId`, `confirm?: boolean` (missing = false) | unchanged | adds `not_on_travel`, `travel_wrong_game`, `travel_closed`, `already_travelling`, `in_game`, `mature_required` | 10/min, as today |

### 4.2 Friends

- `friends.add` first looks at what is already there:

| Between the two | Answer |
|---|---|
| friends | `{ state: 0 }`, nothing written |
| the caller's request is waiting | `{ state: 1 }`, nothing written |
| the other person's request is waiting, also one that is hidden behind a block that is lifted now (§5.1) | accepts it: `{ state: 0 }` |
| the caller blocked them | `blocked_by_you` |
| nothing, or they blocked the caller | a new request: `{ state: 1 }` |

- Accepting counts toward neither request limit. A player with 40 waiting requests can accept them all.
- `not_found` means no such account, or a guest. `username` is an exact match, and there is no search.
- Only the caller's own numbers can refuse. `requests_full` is 50 requests the caller has sent and that wait. `friends_full` is 200 friends and sent requests together, so nobody passes 200 and nobody learns how full the other person's list is. How many requests someone has received never refuses a new one: otherwise 50 throwaway accounts could shut them off from real friends.
- `friends.remove` removes a friend, cancels a request or declines one. It never unblocks: a person the caller has blocked answers `not_found`. When there is nothing to remove it answers `{ ok: true }`: with two calls at the same moment, any other answer would show whether the request was hidden (§5.1). From a game session an accepted friend answers `wrong_scope`.
- `friends.block` works from a game session for a friend too, because it protects people. It also ends the friendship, so a broken game page could use it to empty a friends list: it gets 5 friends an hour, and `rate_limited` after that.
- `friends.list` returns up to 200 friends, the caller's own waiting requests, the 100 newest received requests and up to 500 blocks. `username` is the cleaned shown name. `online` equals `place.where !== 'offline'`. Only friends (state 0) have a `place`.

### 4.3 Reports

- `social.report` writes `game.chat_report`, the table `chat.report` uses. `chat.report` keeps working. The reported text and the ids from the page go to the database as hex, because Nakama writes the arguments of a failed query into its log.
- `reason` is one of `harassment`, `hate`, `sexual`, `spam`, `cheating`, `name`, `other`. `text` is cut at 512 characters, `messageId` at 64, the stored `channel_id` at 128.
- The server puts the origin in front of `channel_id`: `plaza:` for a hub session, `party:<partyId>` when no channel is given and the two share a party, `game:<game>:` for a game session. The game is the session's.
- Reports are stored. No screen reads them, and no person is assigned to them. Pages say "Report sent" and promise nothing more. Who reads reports, and where, is the owner's decision.

### 4.4 Parties

- An account is in one party at most. Accepting an invite leaves the old party; the page asks first.
- `party.invite` makes a party if the caller has none. `not_allowed` means the caller is muted, or the person is not on the caller's friends list. It is the same answer after being unfriended and after being blocked.
- When the friend takes no invites, is in the party already, or has a block with any member, `party.invite` answers `{ sent: true }` and nothing is delivered. An invite that could never be accepted would tell the friend that someone in there has blocked them.
- `invite_invalid` covers wrong, expired, withdrawn, kicked, blocked by a member, and not open to friends. One answer for all.
- Only the leader invites. An invite from the leader takes that person off the party's kicked list, so a mistaken kick can be undone. A kicked account cannot come back through `open: 'friends'`.
- `party.join` takes a friend who is in a party with `open: 'friends'` whose leader is also the caller's friend. A friend who hides their place (`presence: 'nobody'`) answers `invite_invalid`, or the join would tell what they hide.
- `party.set` with a person who is not in the party, or with the leader's own id, changes nothing and answers the current view.
- `PartyView.travel` is the open trip. Without one, it is the newest closed trip in which the caller's seat is `entered` or `joined`, not `removed`, and whose match still runs, so that "Rejoin" can be offered. Never a closed trip into a public world ([§7.6](#76-the-peoples-bitcoin)). Otherwise null.
- `PartyView.blocked` is only in the caller's own view, and goes away when the next trip starts.

### 4.5 Notifications

Sent with `notificationSend(…, persistent = false)`. Codes 1100–1119 belong to this area. 1001 is taken (`play_lease.ts`).

| Code | Subject | Content | The page |
|---|---|---|---|
| 1101 | `party_changed` | `{ partyId, rev }` | reads `party.get` if `rev` is newer |
| 1102 | `party_invite` | `{ inviteId, partyId, from, name, size, expiresAt }` | shows the invite |
| 1103 | `party_travel` | `{ partyId, travelId, game, enterBy }` | plaza: the banner. Game: the prompt |
| 1104 | `friends_changed` | `{}` | reads `friends.list`. With the panel closed at most every 30 s, for the number of requests and for a block made in another tab |

1104 goes to both people. When a request is hidden (§5.1), and when a block changes nothing that the other person could see, only the caller gets it.

A member who leaves or is removed also gets 1101, with the new `rev`, and finds `party: null`.

## 5. Behaviour

### 5.1 Blocks

| Thing | Effect of a block |
|---|---|
| Friendship and requests | gone. New requests from the blocked person never arrive |
| Presence | each sees the other as offline |
| Invites | waiting invites between the two are deleted, and so is an invite from anybody else into a party that the other one is in. No such invite is delivered later. When someone joins a party, the waiting invites of people they have a block with are deleted. Neither can join a party that the other is in. Nothing says so to anyone: an invite that goes away looks like one that ran out |
| A shared party | if the blocker leads, the other person is removed. Otherwise the blocker leaves. The page says so before it confirms |
| Travel seats | go with the party place (§5.5) |
| Plaza chat, bubbles, emotes | the blocker's page hides them, history included, and a bubble that is up goes at once. The browser keeps the last known list for each account, so it holds from the first line on, also while the hub's list does not come (§5.8). The server cannot filter a shared channel per person. What a blocked player says is not kept: after an unblock those lines come back when the chat joins a room again |
| Plaza avatar | stays visible, without actions on the name |
| Public matchmaking | not affected in version 1 |

**A blocked person cannot tell.** `friends.add` answers as if the request was sent and keeps a hidden row in `game.friend_ask`. `friends.list` shows hidden rows as waiting requests, they count toward the 50, and `friends.remove` sets `hidden` to false and `ended` to true, keeps `asked_at`, and answers ok. To the sender it looks like a request that nobody answers, and asking again waits 24 hours as always. Someone who blocks also loses their own waiting or hidden request to that person, and `friends.unblock` ends it once more, for one that another tab sent in the same moment. `asked_at` stays then too.

**Asking someone whose request a block has hidden.** The caller blocked them once, they asked, and the block is lifted now. The two become friends at once, and the other person hears what they hear whenever somebody accepts. That is what happens without a block when two people ask each other, so anything else would show the block. `friend_ask_claim` answers `meet`, and the server first hands their request to Nakama and then the caller's. If they take theirs back in that moment, the caller's becomes a request like any other.

**Both directions** are one read of Nakama's table, for many people at once. If it fails, the contact is refused with `rate_limited`. It is never let through.

```sql
SELECT DISTINCT CASE WHEN source_id = $1::uuid THEN destination_id ELSE source_id END::text AS other
FROM user_edge
WHERE state = 3
  AND ((source_id = $1::uuid AND destination_id = ANY($2::uuid[]))
    OR (destination_id = $1::uuid AND source_id = ANY($2::uuid[])))
```

`friends.block` first calls `nk.friendsDelete` when the two are friends or a request waits, so that the other person gets the same notification as for a removal. Then `nk.friendsBlock`, then `game.party_block`. A join that ran before the block is undone by the last step. A join after it sees the block. If a step fails, the RPC answers an error, and calling it again is safe.

Nakama's calls are not in one transaction with the hub's, so two of them can cross:

- **`friends.remove` in another tab.** Nakama's delete also lifts a block. `friends.block` therefore leaves `soc:bk` for 60 s before it writes anything, and a removal that finds it afterwards sets the block again.
- **A request that arrives while the other person blocks its sender.** The block deletes it without a word. `friends.block` then marks the row in `game.friend_ask` as hidden, so the request goes on looking like one that waits. It leaves a row alone that has `ended`, or that is more than a minute old: that one never went out, because the hub stopped in between. `friends.remove` and `friends.block` set `ended` and clear `hidden` for both directions before they delete: the request was accepted, declined or taken back, and the sender may have seen it go. `friends.add` looks once more after Nakama's call. When no edge is left and the row has not `ended`, the other person has blocked the caller, and the row becomes hidden.
- **Two calls of the sender about the same person.** Between the claim and Nakama's call a request has a row and no edge. For 10 s such a row counts as waiting everywhere, as a hidden one does: in `friends.add`, `friends.list` and `friends.remove`. Otherwise two calls at the same moment would show whether the other person blocks. A request that is taken back in this gap has `ended`, and the call that hands it to Nakama deletes the edge again.
- **Two people ask each other in the same moment.** Nakama can put one request away in the middle of the other, and then the second one changes nothing. `friends.add` looks at the caller's edge after the call: when it finds a request that waits for the caller, it asks once more, which accepts it. Both asked, so they are friends.
- **Saying yes to a request that is taken back in that moment.** Nakama would turn the yes into a new request. The hub deletes it: a yes counts toward no limit, so it must not become a request.

**One thing can still be told apart.** A friend's place has `joinable: false` while any member of their party has a block with the viewer, as it has for a full party or one that is not open. Someone who knows that a party is open and has room could work out that somebody in it has blocked them, but not who. The other choice is a button that always fails, which tells more.

### 5.2 Guests

A guest is an account without an email (`HubChat.isGuest`). Guests are free to make, so nothing that contacts another player is open to them.

| Guests can | Guests cannot (`sign_in_required`) |
|---|---|
| block, unblock and report | send or accept friend requests |
| set their preferences | be in a party, so they do not travel with one |

A guest who signs up on the same account can do all of it from then on.

### 5.3 Presence

All in `nk.localcache`, as strings:

| Key | Value | Lives | Written by |
|---|---|---|---|
| `soc:h:<uid>` | `{ at, shard }`. A beat without `shard` keeps the last one | 150 s | a plaza beat |
| `soc:g:<uid>` | `{ at, game, sid }` | 150 s | a game beat |
| `soc:b:<uid>` | the last `sid` that sent a beat | 2 h | a game beat |
| `soc:open:<uid>` | the account's open `sid`, with the login mark | 10 s | the session check in §4 |
| `soc:login:<uid>:<auth_at>` | this login is good, with the login mark | 10 s | the login check in §4 |
| `soc:c:<uid>` | party id, invite count and request count, with the counts mark. Used only while both counts are 0 | 1 h | a beat |
| `soc:m:login:<uid>` | the login mark: a new random id each time a session opens or closes, and at a sign-out or reset | 2 h | see below |
| `soc:m:counts:<uid>` | the counts mark: a new one each time their party, invites, requests, friends or blocks change | 2 h | see below |
| `soc:f:<uid>`, `soc:x:<uid>` | their friends, and who has a block with them, with the counts mark. For a game's server code (§10) | 30 s | `HubFriends.friendIds`, `blockedIds` |
| `soc:bk:<uid>:<other>` | they have just blocked this person (§5.1) | 60 s | `friends.block` |

Where someone is; the first match wins:

1. A `soc:g` entry: in that game.
2. A `soc:h` entry: in the plaza.
3. No entry, but a socket (`{ mode: 0, subject: userId }`) and an open, redeemed game session: in that game. This covers games still on SDK 0.16.1.
4. Offline.

- The game is the session's, never the body's. A plaza tab left open does not hide the game.
- `soc:open` may only confirm. When it is missing or differs from the caller's `sid`, the server reads the row before it answers `session_closed`. A stale entry could otherwise stop a new page's heartbeat for good.
- **A kept value counts only under the mark it was read with.** A call reads the mark first, then the database, and stores the two together. Whoever changes something writes a new mark. Deleting the value instead would lose a race: a call that had read just before the change would store its old answer just after it.
- `session.close` does something only when it closes the session. Then it writes a new login mark, and deletes `soc:g` only when its `sid` is the one being closed. `portal.enter`, hub sign-out (`account.sign_out`) and a password reset (`account.reset_confirm`) write a new login mark and delete `soc:g` and `soc:b`; the last two also delete `soc:h`. The reset does so even when it answers `reset_failed`, because the old logins are cut off by then.
- A beat reads the login mark again after it has written its entry. When the mark is another one, the login or the session ended meanwhile, and the beat deletes what it wrote.
- Any RPC that changes a party, an invite or a request writes a new counts mark for everyone affected. While an invite or a request waits, every beat counts again: it can end without anyone who could tell this player, because its time is over, the party is gone, or its sender's account is deleted. Otherwise a beat from a player without a party reads one thing, whether the login or the session is still good.
- For `portal.enter`, an open session whose ticket was redeemed counts as in use for the first 150 s after the hub has started (`game.maint_sweep`, row `social_boot`, written at boot). By then every page that runs has sent a beat. Without this rule, a run of more than 2 hours could be closed without a question right after a restart.
- The preference `presence` decides who sees more than "offline". `nobody` hides it from friends too. `everyone` is the same as `friends` for now: no screen shows a stranger's place. Party members always see each other's place, and the settings screen says so.
- `joinable` is true when `party.join` would work now and change something: the viewer is no guest and not in that party, the party is open to friends, its leader is the viewer's friend, it has room, the viewer is not kicked, no member has a block with them, and the friend does not hide their place.
- For a viewer without `matureOk`, a place in a `mature` game has no `game`. The page shows "In a game".

### 5.4 Party life

| Event | Rule |
|---|---|
| Made | by the first `party.invite` |
| Size | 6, checked under the party's lock |
| Invite | lives 10 minutes, one per person and party |
| Away | after 150 s without a beat. The place stays |
| Leader leaves, or is away for 150 s | the longest-standing member who is here leads. With nobody here, an away leader stays, and a leader who left is followed by the longest-standing member |
| Leader change | `open` stays as it was |
| Dropped | after 30 minutes without a beat, a socket, or an open game session whose ticket was redeemed in the last 2 hours. That last rule keeps a party together in a game that sends no beats |
| Kick | leader only. A match in progress is not interrupted |
| A party of one with no live invite | closes 30 minutes after its last change |
| Restart of the hub | at boot, every member's `seen_at` is set to now, once. Nobody loses the lead or the place because the hub was away |
| Page load | nothing to do: the next page beats |
| The same plaza instance | a hub session's `PartyView` has `leaderShard`. The plaza passes it as `prefer` to `hub.join`, which honours it up to the hard limit of 100 |

There is no timer job. `game.party_sweep` applies these rules when a member beats, at most every 30 s per party, and before any `party.*` change.

### 5.5 Travel seats

| State | Meaning |
|---|---|
| `held` | reserved. Nobody has entered |
| `entered` | bound to a session. The page is loading, or its join failed in a way that a reload can fix (`code` says why) |
| `joined` | its page reported that it is in the room. Only possible when there is a room. Final |
| `declined` | the player chose to stay |
| `failed` | out, with a `code` |

A seat is **live** when it is `joined`, or `held` before `enter_by`, or `entered` without a code, or `entered` with a code before `enter_by`. `enter_by` is 10 minutes after the trip starts. The roster is always the live seats, never everyone who was asked, and without the `held` seats of a trip that has closed.

- **Leaving the party takes the seat.** A kick, a block, `party.leave`, joining another party, and being dropped set the account's `held` and `entered` seats to `failed` with code `removed`, in the same transaction. This covers every trip of that party, closed ones too, because a closed trip's room can still be running. A `joined` seat stays `joined` and gets the code `removed` as well: whoever is in the room plays on, also after a reload, and nothing leads back to it. In a public world the reload does not lead back either ([§7.6](#76-the-peoples-bitcoin)). There is no "Rejoin", `portal.enter` answers `not_on_travel`, and the other members see the seat as `failed`. The room gets a `drop` for it too.
- **A room that already exists is told.** When a seat stops being live, or someone with a `joined` seat leaves the party, the server sends the room `drop:<userId>` (§7). Someone who is already in the room stays, but cannot come back after leaving. If the room does not confirm, the seat is marked with `drop_due`, and the party's next `game.party_sweep` tells it again, until it confirms or is over. A party that is gone has no sweep.
- **A trip closes** when:

| Reason | `closed_code` |
|---|---|
| the leader cancels it or starts another, or the party ends | |
| no room exists and fewer live seats are left than the game needs | `party_too_small` |
| no live seat is left | |
| `enter_by` passes and no room exists, or the game has no private room | |
| its match is gone after someone had joined, or after its third room. A public world goes on in its next match instead (§7.6) | |

- **Closing stops three things only:** new entries from `held` seats, making a room, and re-entry when no room is running. It never touches a running room. Seats that entered or joined keep getting `ready` while their match exists.

### 5.6 Travel, step by step

**The leader starts** (`party.travel`):

1. Check the flags, the scope, `Maint.deny`, and that the caller leads.
2. `bad_game` unless `GameRegistry.isLive(game)`. Take the game's room adapter if it has one and its flag is on. Otherwise the room kind is `none`, with places for 6 and a minimum of 1.
3. Check `options`: at most 256 bytes, only keys the adapter knows. `none` takes no options.
4. Who goes: the leader, plus `members`, or without `members` everyone who is not away.
5. Test each person: not away (`away`), the game's session gates (`gate_locked`), the adapter's own check (`not_open`). People the leader did not name are left out. If the leader named someone who cannot come, or who is not in the party, the answer is `members_unavailable`. It lists ids and never says why. The reason goes into that member's own `PartyView.blocked`.
6. `party_too_large`, `party_too_small`, then the adapter's game-wide check (`game_unavailable`).
7. `game.party_travel_open` closes the old trip and writes the new one and its seats.
8. Send 1103 to everyone with a seat and 1101 to the others.

**A member in the plaza** sees "Going to X with your party" for 3 seconds, with "Stay here". Then the page calls `portal.enter { game, travel }` and opens the address it always opened.
- The three seconds count only while the player can look at the card. They start again after a hidden page, after a window over the card, after the chat box was open, and after a text that is not sent stood in the friends panel. An open chat box is enough, also an empty one. In the panel only a field with text in it holds the trip, wherever the focus is. While it waits, the card says so instead of the seconds.
- Esc answers the card first, also in the chat. A second Esc closes the chat or the panel. An Esc that is held down counts once: when it closed a window over the card, it does not answer the card.
- After "Stay here" the keyboard focus goes back to where it was, when it was there by keyboard. When that button is not there any more, the focus goes to the part of the page it stood in (the party bar or the panel). After a click or a tap it goes to the plaza, or Space would press that button instead of jumping. The same holds when the panel closes. With a controller the focus goes back as with the keyboard.
- Only the visible plaza tab launches, and the automatic launch never sends `confirm`.
- "Stay here" calls `party.stay`.
- When the plaza starts and finds a `held` seat in `party.get`, it shows the same banner.
- **Back from the very game that the trip goes to**, nothing starts by itself. The player was in it when the party set out, for example alone, and has just left it. Their seat is still `held`, because only the plaza can take it. The card says "Your party is going to X. You have just left this game. Do you want to go back with your party?" and waits for "Go" or "Stay here". "Go" is the same launch, without `confirm`. The plaza knows the game from its own address (`#from=<game>`), and after a Back in the browser from the game it last sent this tab to. This is only for a trip that is open when the player arrives. One that starts later takes them along after 3 seconds as anybody in the plaza.
- For a `mature` game, a member without `matureOk` is asked first and never moved automatically. "No" declines the seat, and the others see only `declined`.

**A member in another game** sees "Your party is going to X" with "Go" and "Stay here". "Go" calls `sdk.exit()`, and the plaza finds the held seat. "Stay here" calls `party.stay`, which works from a game page.

**`portal.enter` with `travel`** opens nothing unless everything fits:

| Refusal | When | The page |
|---|---|---|
| `unauthorized` | the login is from before a password reset ([sign-in-import.md §4.3](sign-in-import.md#43-the-cutoff)) | tries to renew the login first, as every portal does. Renewed: "Try again". Over: loads again with the log-in form. Not known: asks the player to log in |
| `mature_required` | the game is `mature` and the account has no `matureOk`. With `travel` this holds even while the flag `portal_mature_gate` is off | asks, then tries again |
| `not_on_travel` | no seat, or removed from the party | goes back to the party view |
| `travel_wrong_game` | `game` is not the trip's game | the same |
| `travel_closed`, seat `declined` or `failed` | always | says that the trip is over |
| `travel_closed`, seat `held` | the trip is closed, or `enter_by` has passed. A running room does not help: nobody enters late | the same |
| `travel_closed`, seat `entered` or `joined` | the trip is closed or `enter_by` has passed, **and** no room of it is running. While the room runs, a player may come back | the same |
| `in_game` | a game session of this account is in use that is not the seat's own, and there is no `confirm`. It holds for every seat, an entered one too | says that another game is open and would end. "Leave your game and join" sends `confirm: true` |
| `already_travelling { inUse }` | the seat has entered on some page already, and there is no `confirm`. `inUse` is true while that page still runs | `inUse: false`: sends `confirm: true` at once. `true`: asks first, because the other page would stop |

The refusals come in this order. "Rejoin" sends no `confirm` the first time, so the page always hears what would end before it ends. A yes counts for one try. "Try again" after it sends no `confirm`, because another run may be open by then.

- **In use** means: its last game beat is under 150 s old. For a session that never sent a beat (an older SDK), it means its ticket was redeemed in the last 2 hours. Without this check, a plaza tab on a second screen would end a run in another window, and the reward for that run would be lost for good.
- `ranked: true` with `travel` is `bad_json`. Session gates and the 10-a-minute limit apply as always.

**The game page** calls `runPartyArrival` after `init()`. `party.arrival` then:

1. Finds the seat by `ctx.userId` and `ctx.vars.sid`. No seat, or a declined one: null.
2. A failed seat: `ended` with its code. In a public world also a `joined` seat with the code `removed` (§7.6).
3. Room kind `none`: `solo`, whatever the trip's state.
4. Compares the adapter's versions with `versions`. A difference or a missing key: the seat keeps `entered` and gets the code `version_mismatch`; the answer is the error with `want`. A reload keeps the session, so the next try works, and versions that fit clear the code.
5. The trip has a match and `nk.matchGet` finds it: `ready`, with the match id and the names of the live seats.
6. The match is gone. A public world goes on in its next match, and step 5 runs again with that one (§7.6). Otherwise `game.party_room_gone`. If it says `ended`, the answer is `ended` with `room_ended`. Otherwise continue.
7. `game.party_room_claim` decides:

| The claim says | Answer |
|---|---|
| `closed`, code `party_too_small` | `ended` with `party_too_small` |
| `closed`, and a room existed before | `ended` with `room_ended` |
| `closed`, and there never was a room | null |
| `matchId` | step 5 |
| `wait` | `wait`: `retryMs` 500 while the claim is under 5 s old, then 2000 |
| `create` | make the room |

8. Making the room: the adapter's `check`, then `open` with the claim's roster, then `game.party_room_store`. A refused check frees the claim and answers `game_unavailable`. When `open` throws, the claim is freed, the seat gets the code `room_failed`, and the answer is that error. After storing, anyone who lost their seat meanwhile gets a `drop`. If the trip closed meanwhile, nothing is stored, the empty room times out by itself, and step 7 runs again.

**`party.arrived`** needs the caller's own bound seat with that `travelId`, `entered` or `joined`. Any other answers `not_on_travel`, so a late report cannot bring back a seat that was taken away. `ok: true` makes it `joined` when the trip has a `match_id`. Without one the answer is `not_on_travel`. With `ok: false`, `version_mismatch` and `room_failed` keep it `entered` with the code; any other code makes it `failed`. A `joined` seat never changes. A code that does not match `^[a-z0-9_]{1,40}$` is stored as `failed`, because other members' pages receive it.

### 5.7 The awkward cases

| Case | What happens |
|---|---|
| Too many for the game | `party_too_large { seats, size }`. The leader picks who goes. The others stay in the party and in the plaza |
| Too few | `party_too_small { min }` |
| Too few after someone declined or left | no room yet: the trip closes and arrivals get `ended`, `party_too_small`. Room exists: the match gets a `drop`, and a two-player room is cancelled at once |
| A solo game | room kind `none`. The banner says "Everyone plays their own run". The plaza does not know it before the trip starts |
| An online game whose adapter is off for the leader | also `none`. No room is made that its page would ignore |
| The adapter's flag goes off during a trip | no new room opens: `solo`. A room that runs goes on, and whoever is still on the way to it gets in. A flag that cannot be read answers `rpc_failed`, and the page asks again |
| A member is late | a held seat can enter for 10 minutes. If the match no longer takes players, the seat fails with the game's code, and the party place stays |
| Reload | the same `sid` and the same answer. The match takes the account back within its own time. Fighter does not after the start (§7) |
| Tab closed | the plaza shows "Rejoin" while the seat is `entered` or `joined`. It binds the seat to a new session. For a public world only while the trip is open (§7.6) |
| The first to arrive makes a room and disappears | the empty room closes. The next arrival makes another, up to 3 rooms per trip |
| The leader leaves during a trip | the trip goes on. The new leader can cancel it or start another |
| The leader cancels while members load | no room yet: null, and the page shows its normal menu. Room running: they still get in |
| Everyone's page is out of date | all seats keep `entered`, the trip stays open, and a reload works |
| Room over, or the server restarted | `ended`. Coop Battle's own `coop.resume` still works. It makes a new match that the trip does not know, so a kick after a restart no longer reaches that room. A public world: the trip goes on in its next match (§7.6) |

### 5.8 The plaza's screens

- **Rows stay where they are** while the panel is open. Requests both ways, friends, blocked players and invites are put in order once, when the first read for this opening has ended, also when it failed. What comes later stands below. When a screen of the panel has just come up, or another button takes the place of the last one (the next row, "Take back request" after "Add friend", "Join party" after "Accept"), presses on the panel's buttons count again after 0.4 s. So a double tap never answers the next person and never does more than the first tap said. It does not undo itself either: on "Who goes?" a second press on the same name counts after 0.4 s, and one on another name at once. The same 0.4 s hold on the invite card, when another invite comes up on it; on the trip card, whenever it opens, asks something else, or comes out from under a window, also for Esc and Y; in the panel, on the invite card and in the party bar, when the trip card or a question over them has gone; for a second Esc after the one that answered the trip card, so that a report or a chat line stays; and for a yes to a question that these screens open. Such a yes brings the question up again.
- **Whom the player blocks** is known before the first line of the chat. The plaza gives the chat the list that this browser kept from the last visit (`apps/hub/src/social/blocked.ts`, one per account, kept after a sign-out like the list of `/ignore`), until the hub's list takes its place. A browser without one waits for the hub's first list before it joins the plaza and its chat, for a second at most.
- **After "Add friend"** the page says what the hub made of it: friends when the other one had asked as well (`state: 0`), or a request that waits.
- **Places that may be old.** Two lost reads in a row, at least 2 s apart, bring the line "No news from the hub. This may be old." under the rows and under the party bar, so nothing moves. The friends (`friends.list`) and the party (`party.get`, `social.beat`) are counted apart, and a screen shows the line only for places that are on it. After the first lost read the page asks once more, 5 s later. An answer takes the line away, and for the party so does every call that brings a new one, such as an accepted invite. On a touch screen or in a low window the party bar leaves the line out; the panel has it.
- **Where the members of a trip are.** A row of the party says how far its player is: "Getting ready", "Loading", "In the game". A seat outlives the visit to the game, so a member with a seat who walks in the plaza again reads "In the plaza", and "Rejoin" stays. The hub counts somebody on the way as in the plaza until the game's first beat, or for 150 s without one. So the place takes over at once for the player who reads the row and for a seat that has been `joined`, and for an `entered` one 150 s after the trip began.
- **A login that is over.** A call that is refused for its login goes out once more after the page has renewed it (`apps/hub/src/social/renewed.ts`). When the hub says that the login has ended, the page loads again and shows the login. When the hub cannot say so, the call counts as a lost one. Only a call that is refused again after a renewal reaches these screens as `unauthorized`: then the line is there at once, with "Log in", on every screen of the panel. The heartbeat ends with it, and starts again when a later read goes through.
- **A portal waits** while the panel is open. Whoever stands in its ring is not taken away.
- **When a trip or a portal starts**, the panel, the menu and the Account panel close first.
- **The trip card and other windows.** The plaza's yes / no question comes first, and the card is away until it is answered. While another window has the keys, such as Sprotel's, the card says "This waits until you close the window." and shows no key. B on a controller closes what is open, one after the other, and answers the card only when nothing else is open. The cards of the guide count: the "?" card, "Back from …" and the one for a first visit. The second of two quick presses does not go on to the trip card. Y is the button of the card that counts down.
- **On a phone on its side** the next step ("Join trip", "Rejoin") stands beside the party's head, clear of Jump, and the panel's title makes room while the keyboard is open.
- **Settings that could not be read** say why, with "Try again".
- An invite card keeps its buttons to its own invite. The answer to one does not put the keyboard on a button of the next.

## 6. Database

Migration `0093_hub_social` in `server/modules/src/games/hub_social_schema.ts`. Forward only. It changes no existing table. The runner refuses an id below the highest applied one, so it merges after 0092.

### 6.1 Tables

```sql
CREATE TABLE IF NOT EXISTS game.social_prefs (
  user_id    uuid PRIMARY KEY,
  presence   text NOT NULL DEFAULT 'friends' CHECK (presence IN ('everyone','friends','nobody')),
  invites    text NOT NULL DEFAULT 'friends' CHECK (invites  IN ('friends','nobody')),
  dms        text NOT NULL DEFAULT 'friends' CHECK (dms      IN ('friends','nobody')),
  pb_moved   integer NOT NULL DEFAULT 0 CHECK (pb_moved BETWEEN 0 AND 50),  -- §10
  updated_at timestamptz NOT NULL DEFAULT now()
);  -- no row = the defaults

-- Logins that have signed out: another tab with the same login must not put the player back in the plaza.
CREATE TABLE IF NOT EXISTS game.social_signed_out (
  user_id       uuid NOT NULL,
  login_at      bigint NOT NULL,
  signed_out_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, login_at)
);

-- One row per person asked. Holds the 24-hour rule, the hourly count, and requests to someone who blocked the sender.
CREATE TABLE IF NOT EXISTS game.friend_ask (
  from_user uuid NOT NULL,
  to_user   uuid NOT NULL,
  asked_at  timestamptz NOT NULL DEFAULT now(),
  hidden    boolean NOT NULL DEFAULT false,
  ended     boolean NOT NULL DEFAULT false,      -- answered, taken back, or cut off by the sender's own block: never hidden again
  moved     boolean NOT NULL DEFAULT false,      -- from the People's Bitcoin list: not in the hourly count
  PRIMARY KEY (from_user, to_user)
);

CREATE TABLE IF NOT EXISTS game.party (
  party_id   uuid PRIMARY KEY,
  leader_id  uuid NOT NULL,
  rev        integer NOT NULL DEFAULT 1,
  open_to    text NOT NULL DEFAULT 'invite' CHECK (open_to IN ('invite','friends')),
  kicked     uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  changed_at timestamptz NOT NULL DEFAULT now()  -- set with every rev
);

CREATE TABLE IF NOT EXISTS game.party_member (
  user_id      uuid PRIMARY KEY,                 -- one party per account
  party_id     uuid NOT NULL REFERENCES game.party ON DELETE CASCADE,
  joined_at    timestamptz NOT NULL DEFAULT now(),
  seen_at      timestamptz NOT NULL DEFAULT now(),
  blocked_game text NOT NULL DEFAULT '',         -- why this member was left out of the last trip
  blocked_code text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS party_member_party ON game.party_member (party_id);

CREATE TABLE IF NOT EXISTS game.party_invite (
  invite_id  uuid PRIMARY KEY,
  party_id   uuid NOT NULL REFERENCES game.party ON DELETE CASCADE,
  from_user  uuid NOT NULL,
  to_user    uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  UNIQUE (party_id, to_user)
);
CREATE INDEX IF NOT EXISTS party_invite_to ON game.party_invite (to_user, expires_at);

-- Every invite sent, delivered or not. Only for the limits.
CREATE TABLE IF NOT EXISTS game.party_ask (
  id         bigserial PRIMARY KEY,
  from_user  uuid NOT NULL,
  to_user    uuid NOT NULL,
  asked_at   timestamptz NOT NULL DEFAULT now(),
  refused_at timestamptz
);
CREATE INDEX IF NOT EXISTS party_ask_from ON game.party_ask (from_user, asked_at);

CREATE TABLE IF NOT EXISTS game.party_travel (
  travel_id   uuid PRIMARY KEY,
  party_id    uuid NOT NULL,                     -- no foreign key: a trip outlives its party
  leader_id   uuid NOT NULL,
  game_id     text NOT NULL REFERENCES game.game_ref (id),
  room        text NOT NULL CHECK (room IN ('private','world','none')),
  options     jsonb NOT NULL DEFAULT '{}',
  min_seats   integer NOT NULL DEFAULT 1,
  match_id    text,
  rooms       integer NOT NULL DEFAULT 0,        -- rooms made so far, at most 3
  creating_at timestamptz,
  enter_by    timestamptz NOT NULL,
  closed_at   timestamptz,
  closed_code text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS party_travel_open ON game.party_travel (party_id) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS party_travel_party ON game.party_travel (party_id, created_at);
CREATE INDEX IF NOT EXISTS party_travel_leader ON game.party_travel (leader_id, created_at);

CREATE TABLE IF NOT EXISTS game.party_seat (
  travel_id uuid NOT NULL REFERENCES game.party_travel ON DELETE CASCADE,
  user_id   uuid NOT NULL,
  sid       uuid,                                -- the game session it is bound to
  state     text NOT NULL DEFAULT 'held' CHECK (state IN ('held','entered','joined','failed','declined')),
  code      text NOT NULL DEFAULT '' CHECK (code ~ '^[a-z0-9_]{0,40}$'),
  drop_due  boolean NOT NULL DEFAULT false,      -- the room has not confirmed yet that they are not coming
  PRIMARY KEY (travel_id, user_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS party_seat_sid ON game.party_seat (sid) WHERE sid IS NOT NULL;

INSERT INTO game.maint_sweep (name, ran_at) VALUES ('social', now()) ON CONFLICT (name) DO NOTHING;
```

The flags `social_friends` and `social_party` start `off`. The clean-up only runs once its `maint_sweep` row exists.

### 6.2 Locks

The JavaScript runtime has no transaction across statements, so every change with more than one step is one SQL function. Locks are `pg_advisory_xact_lock(hashtextextended('<key>', 0))`, as in `game.open_portal`.

**Always in this order:**

1. `portal:<user>`
2. `party-user:<user>`; two of them in ascending order of id
3. `party:<party>`; several of them in ascending order of id
4. rows

- Whoever adds a `party_member` row holds `party-user:` of that user. Whoever changes a party's members, invites, trips or seats holds `party:` of that party. The one exception is a beat, which sets `seen_at` of its own row. For a trip, the key is `party_travel.party_id`, even when the party is gone.
- After taking a `party:` lock, a function reads again what it read before. Functions are `VOLATILE`, so each statement sees what the last holder committed.
- `friend-ask:<user>` stands alone: no other kind of lock is held with it. `friend_ask_claim` takes it for both people, in ascending order of id. The other functions take one.
- A function that waits for `portal:` never holds a `party-user:` or `party:` lock.

### 6.3 Functions

The code is `server/modules/src/games/hub_social_schema.ts`. The SQL in this chapter shows the rules. The built functions keep them, and also:

- A function that a player's own action calls answers with a refusal as `{ error, retryAt? }`, or with its result. `retryAt` is missing where waiting does not help.
- Every function that can change a party adds `notify` and `drops` to its answer: `notify` is one entry per party, `{ partyId, rev, users }`, for the 1101 messages, and `drops` is `{ matchId, game, userId }` for each room that must be told. The RPC sends both after the commit.
- `party_join` and `party_block` also answer `invites`: whose invite went away because of a block. Nothing is pushed to them; their next beat counts one less.
- `party_trip_check` answers `{ changed, drops }`, and `party_room_gone` answers `{ result: 'retry' | 'ended' }`, `ended` too for a trip that has been deleted meanwhile. `party_room_store` answers an empty roster for one. A new room starts with nobody left to tell, so `retry` also clears `drop_due`. A held seat that runs out at `enter_by` gets a `drop`. An entered seat with a code gets none, because its page may still come back while the room runs.

| Function | Locks | Does |
|---|---|---|
| `game.friend_ask_claim(from, to, moved)` | `friend-ask:` of both, ascending | Reads both edges and answers per §4.2, the caller's own block first. Then `meet`, when a hidden request of the other person waits and neither blocks the other (§5.1). For a new request it checks, in this order: 24 h since `asked_at` for this person; 10 rows with `asked_at` in the last hour and not `moved`; 50 waiting (own state-1 edges plus hidden rows); 200 friends and waiting together. Then it writes the row, not `ended`, and with `hidden` when the other person blocked the sender. `moved` counts `social_prefs.pb_moved` up to 50 instead of the hourly 10. Rows under 10 s old without an edge count as waiting too, and the same person gets `waiting` for one that has not `ended`: `nk.friendsAdd` for them is still on its way. The limit of 50 moved friends answers `rate_limited` without `retryAt` |
| `game.friend_ask_undo(from, to)` | `friend-ask:<from>` | Deletes the row, when `nk.friendsAdd` threw after the claim, and gives a moved friend's count back. If the hub stops between the claim and Nakama's call, the row stays, and this one person can be asked again after 24 hours |
| `game.party_invite_send(from, to, new_party, invite, deliver)` | `party-user:<from>`, `party:` | Counts `party_ask` (once a minute per person, 10 min after `refused_at`, 12/min, 60/h). Checks leader, size, that the two are friends (a state-0 edge; a block removes it). Makes the party if there is none. Writes `party_ask`, takes `to` off `kicked`, and with `deliver` writes the invite, replacing an older one. With a block between `to` and any member it writes none and answers `delivered: false`; the leader is told the same as always |
| `game.party_respond_no(user, invite)` | `party:` | Deletes the invite and sets `refused_at` on the newest `party_ask` row of that pair |
| `game.party_join(user, party, invite)` | `party-user:<user>`, both `party:` | Below |
| `game.party_leave(user)` | `party-user:<user>`, `party:` | `party_out` |
| `game.party_kick(leader, user)` | `party:` | Checks the leader, then `party_out`, and adds the user to `kicked` |
| `game.party_block(blocker, other)` | both `party-user:`, then `party:` of their parties and of every party with an invite between them | Deletes the invites between them, and those of either into a party the other is in. In a shared party: the blocker leads → `party_out(other)`, otherwise `party_out(blocker)` |
| `game.party_set(leader, new_leader, open)` | `party:` | Hands over the lead or changes `open_to` |
| `game.party_sweep(party, with_socket uuid[])` | `party:` | The rules of §5.4, then `party_trip_check`. `with_socket` names the members the server found a socket for; it looks only for those over 30 min |
| `game.party_travel_open(leader, party, travel, game, room, min, options, users)` | `party:` | Checks the leader again, counts their trips (4/min, 30/h), skips people who left meanwhile, checks the minimum again. Closes the open trip with `party_trip_close`, inserts the trip and its seats, sets `blocked_*` |
| `game.party_blocked_set(leader, party, game, blocked)` | `party:` | For a trip that did not start, because the leader named someone who cannot come: sets `blocked_*` of those members |
| `game.party_travel_cancel(leader)` | `party:` | Closes the open trip with `party_trip_close` |
| `game.party_stay(user, travel)` | `party:` | `held` or `entered` → `declined`. `joined` stays. Then `party_trip_check` |
| `game.party_travel_enter(…)` | `portal:<user>`, `party:` | §6.4 |
| `game.party_arrived(user, sid, travel, ok, code)` | `party:` | §5.6. Then `party_trip_check` |
| `game.party_seat_code(user, sid, travel, code)` | `party:` | Sets the code of the caller's `entered` seat, or clears it with an empty one. Then `party_trip_check` |
| `game.party_room_claim`, `_store`, `_free`, `_gone` | `party:` | §6.6 |
| `game.party_read(user)`, `game.party_arrival_read(user, sid)` | | The party as its members see it, and the seat bound to a session. One statement each, so members, trips and seats are from the same moment |
| `game.social_clean_list(limit)` | | The parties with something to clean up |
| `game.party_clean(party)` | `party:`, only if it is free | §6.7 |
| `game.social_erase(user)` | `party-user:<user>`, `party:`; from `game.account_erase_run`, after its `portal:` | For a deleted account ([sign-in-import.md §4.10](sign-in-import.md#410-deleting-an-account)): `party_out`, then deletes the user's rows in `social_prefs`, `social_signed_out`, `friend_ask`, `party_invite` and `party_ask` (both directions) and `party_seat`, takes them off every `kicked` list, and writes zeros as the leader of the trips they led. Afterwards none of these tables has their id. A second run changes nothing |

`party_join`, in order: lock `party-user:`; read the caller's current party; lock both parties in ascending order; read the membership again; already in the target party → its view; with an invite: it exists, is for the caller, and has not expired; without: `open_to` is `friends`, the leader is the caller's friend, and the caller is not in `kicked`; no block in either direction with any member; fewer than 6 members; then `party_out` for the old party, insert the member, delete the invite, and delete the invites of anyone who has a block with the new member. Any refusal comes before `party_out`, so a failed join never costs the old party.

Internal helpers. The caller holds the `party:` lock:

| Helper | Does |
|---|---|
| `game.party_out(party, user)` | Deletes the member, runs `party_seats_drop`, hands over the lead by §5.4, runs `party_trip_check`. Without members left, closes the open trip and deletes the party |
| `game.party_seats_drop(party, user)` | The user's `held` and `entered` seats in every trip of the party → `failed`, `removed`. A `joined` seat stays `joined` and gets the code `removed`. Returns every such seat of a trip with a room, so that the RPC sends the `drop` |
| `game.party_trip_check(party)` | Closes the open trip by §5.5 |
| `game.party_trip_close(party)` | The leader ends the open trip. Answers `changed`, and a `drop` for each `held` seat of a trip with a room: nobody can enter with one any more, and the room must not wait for them |
| `game.party_blocks(party, user)` | Whether any member has a block with this person, in either direction |
| `game.party_settle(party, …)` | The last step of a change: `party_trip_check`, a new `rev` if anything changed, and the answer with `notify` and `drops` |
| `game.party_end(party, users)` | Closes the open trip and deletes the party. Seats stay as they are: a room that runs goes on without its party |
| `game.party_led(leader, party)` | Takes the `party:` lock itself. Answers `not_in_party` or `not_leader`, or which party it is |

- Every function that changes what `PartyView` shows adds 1 to `rev` and sets `changed_at`.
- Every function that ends a live seat, or takes someone with a `joined` seat out of the party, also returns `{ matchId, game, userId }` for each trip with a room. The RPC sends the `drop` signals after the commit.

```sql
CREATE OR REPLACE FUNCTION game.party_seat_live(p_state text, p_code text, p_enter_by timestamptz)
RETURNS boolean LANGUAGE sql STABLE AS $fn$
  SELECT p_state = 'joined'
      OR (p_state = 'entered' AND (p_code = '' OR now() < p_enter_by))
      OR (p_state = 'held' AND now() < p_enter_by)
$fn$;

CREATE OR REPLACE FUNCTION game.party_trip_check(p_party uuid) RETURNS void LANGUAGE plpgsql AS $fn$
DECLARE
  t      game.party_travel%ROWTYPE;
  v_live integer;
BEGIN
  SELECT * INTO t FROM game.party_travel WHERE party_id = p_party AND closed_at IS NULL;
  IF NOT FOUND THEN RETURN; END IF;
  IF now() >= t.enter_by THEN
    UPDATE game.party_seat SET state = 'failed', code = 'too_late'
    WHERE travel_id = t.travel_id AND state = 'held';
  END IF;
  SELECT count(*) INTO v_live FROM game.party_seat s
  WHERE s.travel_id = t.travel_id AND game.party_seat_live(s.state, s.code, t.enter_by);
  IF t.match_id IS NULL AND v_live < t.min_seats THEN
    UPDATE game.party_travel SET closed_at = now(), closed_code = 'party_too_small' WHERE travel_id = t.travel_id;
  ELSIF v_live = 0 OR (now() >= t.enter_by AND (t.match_id IS NULL OR t.room <> 'private')) THEN
    UPDATE game.party_travel SET closed_at = now() WHERE travel_id = t.travel_id;
  END IF;
END;
$fn$;
```

### 6.4 Entering a trip

One function: login check, seat check, session, seat binding and ticket. `portal.enter` without `travel` keeps `game.open_portal` and then `game.portal_ticket_store`, as the sign-in contract has them.

`game.login_ok` and `game.portal_ticket_store` come from migration 0091. A ticket is only ever stored under the `portal:` lock, after `login_ok` ([sign-in-import.md §4.4](sign-in-import.md#44-where-it-is-checked), rule 1). Without that check here, a login from before a password reset could still get a ticket through a trip.

```sql
CREATE OR REPLACE FUNCTION game.party_travel_enter(
  p_user        uuid,
  p_travel      uuid,
  p_game        text,
  p_confirm     boolean, -- NULL counts as false
  p_beat_sid    uuid,    -- soc:g: the session that sent a beat in the last 150 s, or NULL
  p_quiet_sid   uuid,    -- soc:b, when soc:g is gone: a session that sent beats and stopped, or NULL
  p_live_match  text,    -- the trip's match id if nk.matchGet found it, or NULL
  p_session     uuid,    -- the new session id
  p_effects     jsonb,
  p_jti         uuid,
  p_ticket_hash text,    -- hex
  p_login_at    bigint   -- HubIdentity.loginAt(ctx), or NULL when it cannot be read
) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_party  uuid;
  v_trip   game.party_travel%ROWTYPE;
  v_seat   game.party_seat%ROWTYPE;
  v_open   boolean;
  v_used   uuid;
  v_result jsonb;
  v_rev    integer;
BEGIN
  -- party_id never changes, so it can be read before the lock.
  SELECT party_id INTO v_party FROM game.party_travel WHERE travel_id = p_travel;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'not_on_travel'); END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('portal:' || p_user::text, 0));
  -- A reset holds this lock too: from here on it has either happened, or it comes after this entry.
  IF NOT game.login_ok(p_user, p_login_at) THEN RETURN jsonb_build_object('error', 'unauthorized'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('party:' || v_party::text, 0));

  SELECT * INTO v_trip FROM game.party_travel WHERE travel_id = p_travel;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'not_on_travel'); END IF;
  SELECT * INTO v_seat FROM game.party_seat WHERE travel_id = p_travel AND user_id = p_user;
  IF NOT FOUND OR v_seat.code = 'removed' THEN
    RETURN jsonb_build_object('error', 'not_on_travel');
  END IF;
  IF v_trip.game_id <> p_game THEN RETURN jsonb_build_object('error', 'travel_wrong_game'); END IF;
  IF v_seat.state IN ('failed', 'declined') THEN RETURN jsonb_build_object('error', 'travel_closed'); END IF;

  -- After the trip has closed, a held seat is over. A seat that was entered leads back to a room that runs.
  v_open := v_trip.closed_at IS NULL AND now() < v_trip.enter_by;
  IF NOT v_open AND (v_seat.state = 'held' OR v_trip.match_id IS NULL OR v_trip.match_id IS DISTINCT FROM p_live_match) THEN
    RETURN jsonb_build_object('error', 'travel_closed');
  END IF;

  IF p_confirm IS NOT TRUE THEN
    -- The game that would end. A session that sent beats and stopped has no page any more.
    SELECT s.session_id INTO v_used FROM game.game_session s
    WHERE s.user_id = p_user AND s.state = 'open' AND s.ticket_redeemed_at IS NOT NULL
      AND (s.session_id IS NOT DISTINCT FROM p_beat_sid
           OR (s.session_id IS DISTINCT FROM p_quiet_sid
               AND s.ticket_redeemed_at > now() - interval '2 hours'));
    IF v_used IS NOT NULL AND v_used IS DISTINCT FROM v_seat.sid THEN RETURN jsonb_build_object('error', 'in_game'); END IF;
    -- Entered or joined: some page has had this seat.
    IF v_seat.state <> 'held' THEN
      RETURN jsonb_build_object('error', 'already_travelling', 'inUse', v_used IS NOT NULL);
    END IF;
  END IF;

  -- Every refusal is above this line. From here the player's old session closes.
  v_result := game.open_portal(p_user, p_session, p_game, false, p_effects, p_jti);

  -- The one function that writes a ticket. It cannot refuse here: login_ok passed under the same lock.
  IF NOT game.portal_ticket_store(p_ticket_hash, p_user, p_game, p_session, false,
                                  (v_result->>'exp')::double precision, p_login_at) THEN
    RAISE EXCEPTION 'party_travel_enter: login changed under the lock';
  END IF;

  UPDATE game.party_seat
  SET sid = p_session, code = '', state = CASE WHEN state = 'joined' THEN 'joined' ELSE 'entered' END
  WHERE travel_id = p_travel AND user_id = p_user;

  UPDATE game.party SET rev = rev + 1, changed_at = now() WHERE party_id = v_party RETURNING rev INTO v_rev;
  RETURN v_result || jsonb_build_object('partyId', v_party, 'rev', v_rev);
END;
$fn$;
```

`game.open_portal` and `game.portal_ticket_store` take `portal:<user>` again. The same transaction already holds it, so they do not wait. The exception would undo the whole entry.

**`HubRpc.portalEnter` with `travel`**, in order:

1. Everything it does without `travel` up to the `ranked` check, the early `game.login_ok` (`unauthorized`) included. Then: `travel` is a uuid, and `confirm` is a boolean or missing (missing = false), or `bad_json`; no `ranked: true`; the flags `social_party` and `social_friends`; `mature_required`.
2. `game.claim_portal_rate`, in its own transaction, as today.
3. `ensureHubCustomId`. It runs before the function here, because after the commit nothing may fail.
4. Make the session id, the ticket and its hash, and read `HubIdentity.loginAt(ctx)`. Read `soc:g` and `soc:b`. Read the trip's `match_id` and ask `nk.matchGet`.
5. Call the function, and answer its error if it has one.
6. Delete `soc:g` and `soc:b`, and write new marks (§5.3). Send 1101 to the party. Answer `{ ticket, sessionId, expiresAt, serverTime }`, the same fields as today.

If the answer is lost on the way, the seat is `entered`. The next try gets `already_travelling` with `inUse: false`, and "Rejoin" works.

Nothing else in this area makes a login, a ticket or a code that lets someone in. An invite id and a travel id work only for the account they were written for, and a match id only for the accounts on the roster.

### 6.5 Two things at once

| At the same time | Result |
|---|---|
| **Two devices enter** | The second waits for `portal:`. Then it finds the seat `entered`, and without `confirm` it gets `already_travelling` with `inUse`. It closed nothing. The seat stays on the first device's session, which is the open one |
| **Two devices enter with `confirm`** | One after the other. The last one has the open session and the seat, always the same `sid`. The first page gets `session_closed` |
| **Kick, leave or block before the entry** | The seat is `removed`: `not_on_travel`, and the player's current game goes on |
| **Kick, leave or block after the entry** | It waited for `party:`. It finds the seat `entered` and removes it. `party.arrival` answers `ended`, `removed`. A room that exists gets a `drop` and refuses the account |
| **`party.arrived` before the kick** | With a room: the seat stays `joined`, with the code `removed`, and the room gets a `drop`. Whoever is in the room stays, and whoever is not is refused. Without a room: `party.arrived` was refused, and the kick removes the seat |
| **Kick while a room is being made** | The room's roster still has the person. `party_room_store` returns the live seats of that moment, and the RPC sends a `drop` for anyone missing |
| **Kick after `party.arrival` answered `ready`** | Either the join comes first and the person stays in the room, or the `drop` comes first and the room refuses them |
| **Cancel before the entry** | `travel_closed`. The current game goes on |
| **Cancel after the entry, no room yet** | The claim finds the trip closed: null. The player is in the chosen game with a normal session |
| **Cancel while a room is being made** | `party_room_store` stores nothing. The empty room times out |
| **`portal.enter` without `travel`** | It waits for `portal:` like any second entry. Whichever comes last has the open session. If that is the plain one, the travel page gets `session_closed`, and the seat can be rebound with "Rejoin" |
| **Password reset before the entry** | The entry waited for `portal:`. `login_ok` refuses it: `unauthorized`. It opened no session, wrote no ticket and changed no seat. The reset itself has closed the player's game |
| **Password reset after the entry** | The reset waited for `portal:`. It closes the new session and burns the new ticket, so the page cannot sign in, and a page that already did gets `session_closed`. The seat stays `entered`. After a new login, "Rejoin" works |
| **A reward for the old game is being written** | `game.apply_event` and the Ticket functions hold the session row. The entry waits for the row, then closes it. The reward is kept |

**Why it cannot deadlock.** A plain `portal.enter` holds only `portal:<user>` and then waits for a session row. An entry holds `portal:<user>`, waits for `party:<id>`, then for a session row. Whoever holds `party:<id>` never waits for a `portal:` lock (§6.2), so it always finishes. Whoever holds a session row (`event:`, `economy:`, Coop's settlement, `session.close`) waits for neither. A beat updates one `party_member` row in a statement of its own and holds nothing else. Sign-out and the password reset hold `portal:<user>`, then rows, and never ask for one of our locks. The clean-up only tries a `party:` lock and never waits for one. A later function that needs both takes `portal:` first.

### 6.6 The room of a trip

```sql
CREATE OR REPLACE FUNCTION game.party_room_claim(p_travel uuid) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_party uuid;
  t       game.party_travel%ROWTYPE;
BEGIN
  SELECT party_id INTO v_party FROM game.party_travel WHERE travel_id = p_travel;
  IF NOT FOUND THEN RETURN jsonb_build_object('closed', true, 'code', '', 'rooms', 0); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('party:' || v_party::text, 0));
  PERFORM game.party_trip_check(v_party);
  SELECT * INTO t FROM game.party_travel WHERE travel_id = p_travel;
  IF NOT FOUND THEN RETURN jsonb_build_object('closed', true, 'code', '', 'rooms', 0); END IF;
  IF t.match_id IS NOT NULL THEN RETURN jsonb_build_object('matchId', t.match_id); END IF;
  IF t.closed_at IS NOT NULL THEN
    RETURN jsonb_build_object('closed', true, 'code', t.closed_code, 'rooms', t.rooms);
  END IF;
  IF t.creating_at > now() - interval '10 seconds' THEN
    RETURN jsonb_build_object('wait', true,
      'ageMs', GREATEST(0, floor(extract(epoch FROM now() - t.creating_at) * 1000)));
  END IF;
  UPDATE game.party_travel SET creating_at = now() WHERE travel_id = p_travel;
  RETURN jsonb_build_object('create', true, 'leaderId', t.leader_id, 'options', t.options,
    'roster', (SELECT jsonb_agg(s.user_id ORDER BY s.user_id) FROM game.party_seat s
               WHERE s.travel_id = p_travel AND game.party_seat_live(s.state, s.code, t.enter_by)));
END;
$fn$;

CREATE OR REPLACE FUNCTION game.party_room_store(p_travel uuid, p_match text) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_party  uuid;
  v_stored boolean;
BEGIN
  SELECT party_id INTO v_party FROM game.party_travel WHERE travel_id = p_travel;
  IF NOT FOUND THEN RETURN jsonb_build_object('stored', false); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('party:' || v_party::text, 0));
  UPDATE game.party_travel SET match_id = p_match, rooms = rooms + 1, creating_at = NULL
  WHERE travel_id = p_travel AND match_id IS NULL AND closed_at IS NULL;
  v_stored := FOUND;
  RETURN jsonb_build_object('stored', v_stored,
    'roster', (SELECT COALESCE(jsonb_agg(s.user_id), '[]'::jsonb)
               FROM game.party_seat s JOIN game.party_travel t USING (travel_id)
               WHERE s.travel_id = p_travel AND game.party_seat_live(s.state, s.code, t.enter_by)));
END;
$fn$;

-- The match of a trip is gone. 'retry': another room may be made. 'ended': it is over.
CREATE OR REPLACE FUNCTION game.party_room_gone(p_travel uuid, p_match text) RETURNS text LANGUAGE plpgsql AS $fn$
DECLARE
  v_party uuid;
  t       game.party_travel%ROWTYPE;
BEGIN
  SELECT party_id INTO v_party FROM game.party_travel WHERE travel_id = p_travel;
  IF NOT FOUND THEN RETURN 'ended'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('party:' || v_party::text, 0));
  SELECT * INTO t FROM game.party_travel WHERE travel_id = p_travel;
  IF t.match_id IS DISTINCT FROM p_match THEN RETURN 'retry'; END IF;  -- someone was here first
  IF t.closed_at IS NOT NULL THEN RETURN 'ended'; END IF;
  IF t.rooms >= 3 OR now() >= t.enter_by
     OR EXISTS (SELECT 1 FROM game.party_seat WHERE travel_id = p_travel AND state = 'joined') THEN
    UPDATE game.party_travel SET closed_at = now() WHERE travel_id = p_travel;
    RETURN 'ended';
  END IF;
  UPDATE game.party_travel SET match_id = NULL, creating_at = NULL WHERE travel_id = p_travel;
  RETURN 'retry';
END;
$fn$;
```

- When someone was faster, or the match is not known, `party_room_gone` answers `retry`.
- `game.party_room_free(travel)` sets `creating_at` to null where `match_id` is null.
- Six arrivals at the same moment get one `create`. A creator whose request dies frees the claim after 10 s. If two creators ever overlap, the second stores nothing and uses the stored room.
- A beat or `party.get` from a member also checks a trip's match with `nk.matchGet` and calls `party_room_gone`, so the party bar does not show a trip that is over.

### 6.7 Clean-up

Once an hour, claimed through `game.maint_sweep` (name `social`) the way `sweepExpiredTickets` does it. It runs from `social.beat`, and from `account.sign_out`, which stores a row in `social_signed_out` with the switches off too.

| Deleted | When |
|---|---|
| `party_travel`, and its seats with it | closed more than a day ago, or started more than 2 days ago |
| `party_invite` | past `expires_at` |
| `party_ask` | older than a day |
| `friend_ask` | not `hidden`, and `asked_at` older than a day |
| `social_signed_out` | older than 90 days |
| `party`, with members and invites | no members, or every member's `seen_at` is older than a day |
| Nakama's `notification` with code −2, −3 or −9 | older than a day |

Trips, invites and parties are deleted one party at a time, each in its own transaction (`game.party_clean`), after `pg_try_advisory_xact_lock(hashtextextended('party:' || party_id::text, 0))`. A party whose lock is taken waits for the next hour. The conditions are read again under the lock.

Nakama stores its own friend notices for good, with the sender's id and name. No page of ours reads them: a page hears the live ones and reads the list when it opens. So the clean-up deletes them all, and the name of a deleted account is gone from other people's inboxes after about a day. The table has no index for this. It is one statement, the last of the run; deleting an account waits for it, a party does not.

`social_prefs` is never cleaned up. A missing row means the defaults, so deleting one would quietly reopen a closed setting. Nothing is deleted by `created_at` of a party: a party can be in use for days.

## 7. Room adapters

`server/modules/src/party_travel.ts`:

```ts
namespace PartyTravel {
  export interface RoomRequest {
    travelId: string;
    leaderId: string;
    /** The live seats. */
    roster: string[];
    /** Cleaned names by user id. */
    names: { [userId: string]: string };
    options: { [key: string]: string | number };
  }
  export interface RoomAdapter {
    game: string;
    room: "private" | "world";
    min: number;
    seats: number;
    /** game.server_flags key, asked for the leader. Off: the game counts as "none". */
    flag: string;
    /** What the client's `versions` must equal. */
    versions(): { [key: string]: string };
    /** "" or why this account cannot come. Only that member sees the code. */
    member(nk: nkruntime.Nakama, logger: nkruntime.Logger, userId: string): string;
    /**
     * "" or an error code: maintenance, no free room, bad_options. Asked when a trip starts and again before `open`.
     * `coming`: for how many people, as soon as that is known.
     */
    check(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, options: RoomRequest["options"], coming?: number): string;
    /** Makes the room and returns its match id. Throws when it cannot. */
    open(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, req: RoomRequest): string;
    /** This account is not coming. True when the room confirmed it. */
    drop(nk: nkruntime.Nakama, logger: nkruntime.Logger, matchId: string, userId: string): boolean;
    /** Only for a world, which outlives its match: the match it goes on in after a restart, or "" when it is none of its worlds. */
    follow?(nk: nkruntime.Nakama, logger: nkruntime.Logger, matchId: string): string;
    /** This account's page is told the match id next, and joins. Never throws. */
    arriving?(at: SocialCall.Server, userId: string): void;
  }
  /** At the top level of the game's own file, like HubGames.register. */
  export function registerRoom(adapter: RoomAdapter): void;
}
```

Rules for every private room:

- **The match refuses anyone who is not on its roster**, in the join check and wherever a player claims a place.
- **A party room stays one when its roster gets empty.** After a `drop`, an empty roster means "nobody", never "anyone". The match remembers `party: "1"` from its parameters, and keeps it in a checkpoint.
- Shared match parameters, as strings: `party: "1"`, `roster` (JSON list of ids), `waitS` (how long the lobby waits for people who are missing) or `joinS` (how long a two-player room waits for both). The code is `""`: no code is reserved, listed or shown.
- `drop:<userId>` is a match signal. It takes the account off the roster at once, and the match stops waiting for it. Someone who is in the room is not put out: they keep the seat they hold and still count for "everyone there is ready". Without a seat they get none. Once they have left they cannot come back, except to a seat the match still holds for them after a lost connection. Arcade's room is the exception: before the start it ends (§7.5). The match answers `{"ok":true}`. A match without a room for parties echoes unknown signals back (every other match of Duel, and Fighter's duels from the matchmaker) or answers nothing (every other room of Arcade), so only a parsed `ok: true` counts.
- A dropped person who is wanted back needs a new trip.
- `seats` is never more than `GameRegistry.get(game).seats`. A test checks it.
- A join by match id never needs the game's own room code.

| Game | Seats | `open` | Change in the match | Late member | Change in the client |
|---|---|---|---|---|---|
| **Coop Battle** (Phase 2) | 1–4 | §7.1 | §7.1 | joins a running match if a place is free | expose the existing `join(matchId)` on the controller |
| **Racer** | 2–6 | `RacerRooms.claimSlot`; `matchCreate("sproto_racer", { private: "1", party: "1", host: "", code: "", courseId: "", maxSeats: "6", slot, roster, waitS: "60" })`; `bindSlot(nk, slot, matchId)`. If anything throws after the claim: `releaseSlot`. `host` stays empty, because the match lets that account in without a seat | built, §7.3 | `race_started`; an account with a kart may come back | join by match id, as the page already does after a reload; then the lobby as in every room. `member` answers `not_open` when `racer_online` is off for that account |
| **Fighter** | 2 | `matchCreate("sproto_duel", { players, names, wager: "0", sim, joinS: "120" })` | built, §7.2 | cancelled after `joinS` | `joinRoom(matchId)`, and HELLO only when the player presses Ready. A reload before the start works. **A reload during the match loses it**: START is sent once. When the page gets OP_ACK before any START, it leaves and reports `match_over` |
| **Duel** | 2 | `matchCreate("sproto_arena", { players, names, v, private: "1", code: "", joinS: "120" })` | built, §7.4 | cancelled after `joinS` | `lobby.joinMatch(matchId)` exists, and HELLO only when the player is ready, again after every join. A reload before the start works. **A reload in the duel** loses it for the host. The guest can go on, but only when its page does what §7.4 says. A rematch is a new match and cannot be resumed through the party |
| **Arcade** | 2 | `matchCreate("sproto_arcade_coop", { code: "", level, quick: "0", roster, joinS: "120" })` | built, §7.5 | cancelled after `joinS` | join by match id beside the code path, with a HELLO that names no level. A reload works before the start and in the run |
| **People's Bitcoin** | 1–6 | `room: "world"`. The lowest world with players + party ≤ 90, else the next number (§7.6) | none. The world is public, so it checks no roster, and `drop` does nothing | always, while the world has room: up to 100 | skip the world list and call `join(matchId)` (§7.6) |

- `options`: Arcade `level` 1–14, default 1. Racer takes none, because the plaza has no way to choose a circuit yet (§7.3). Unknown keys answer `bad_options`.
- HPOS10I, NOBU and Open World have no rooms: `none`.
- **No wagers in party rooms.** Fighter's adapter always sends `wager: "0"`.
- Places in a People's Bitcoin world are not reserved. `world_full` or `already_online` shows as a failed seat.
- In Fighter and Duel, a hello with a wrong version cancels the room for both players. The version check in `party.arrival` runs before anyone joins, so `versions` must have the same pins the hello carries.
- `hub-social` builds only Coop Battle's adapter. Each other game's session builds its own, in its own match file, and turns its flag on after its own test. Fighter's is in `games/fighter_rooms.ts` (§7.2), Racer's in `games/racer_match.ts` (§7.3), Duel's in `games/sproto_arena.ts` (§7.4), Arcade's in `games/arcade_coop.ts` (§7.5), The People's Bitcoin's in `games/pb_rpcs.ts` (§7.6).
- A page may say HELLO as soon as its join is answered, and needs to say it only once. The rooms keep one that comes before their own `matchJoin` ([realtime.md](../realtime.md#shared-server-helpers)). Racer's page repeats it until it is answered.
- An adapter's flag needs no migration. A flag without a row in `game.server_flags` is off, and the owner's `INSERT` turns it on ([social.md](../social.md#running-it)).

### 7.1 Coop Battle

`open` calls `matchCreate(CoopProto.MATCH_NAME, { private: "1", party: "1", code: "", roster, names, waitS: "60", seed, seedSource: "server" })` with `CoopProto.serverSeed()`, as `coop.room_create` does. `versions()` answers `protocol` and `fingerprint`. `check` covers maintenance, `open(ctx)` and the simulation pin. Unlike `coop.room_create`, `open` does not mark the caller as being in a match: when the trip keeps another room, they must be free to join that one.

| Where | Change |
|---|---|
| `rosterAllows` | a party room checks the roster in the join check, in `matchJoin` and in every HELLO. A known account passes without it only while it holds a seat |
| `tryStart` | a party room waits up to `waitS` after its creation until every roster account has joined and claimed a place. Then it starts when everyone there is ready. All there and ready: at once. After `waitS`, someone without a seat does not hold the others up, and a seat whose owner is away is free again |
| `onHello` | places belong to local devices, and one account can claim several. In a party room, in the lobby, before `waitS` is over: refuse an account's extra devices when fewer places would stay free than there are live roster accounts without one. Otherwise one member with four controllers locks the friends out. The extra device alone gets `match_full` |
| `onHello`, `matchJoin` | in every Coop room: Nakama answers a join before it calls `matchJoin`, and sends the socket nothing until then. A HELLO that comes in between is kept, and `matchJoin` answers it. The page needs to say it only once |
| `matchSignal` | `drop:<userId>` takes the account off the roster, and a running match writes a checkpoint on its next loop. When the account is not present, its seats are freed and `state.accounts[userId]` is deleted. Mid-run, seats in the 15 s grace stay until it ends |
| `saveCheckpoint`, `matchInit` | save and restore `party`. Otherwise a resumed party room lets anyone in |

Rooms made with a code, and matchmade rooms, behave as before.

### 7.2 Sproto Fighter

The adapter is `FighterRooms.partyRoom`. The match was already a room by its `joinS`, because rooms with a code came first ([sproto-online-duels.md](../sproto-online-duels.md#rooms)), and the trip adds only the rule for the time below. `versions()` answers `sim`, the pin that HELLO carries. `check` covers maintenance, and any option is `bad_options`.

| Point | Rule |
|---|---|
| Who | the two travellers and nobody else, for as long as the match lives. A third member of the party has no seat, and no code leads to the room |
| Seats | whoever started the trip has the first seat, so the fight is on their stage |
| Parameters | those of the table above and no others. A duel with `joinS` never holds a wager. `party: "1"` is not needed: both places are given when the match is made, and nothing gives them again |
| Time | both have 120 s to be there, from the moment the first page asked for the room. When the second of the two is there for the first time, both have 120 s to be ready, as in a room with a code. The time begins anew only this once, not after a reload. When it is over: `CANCEL` `join_timeout` |
| Room slots | none. The 12 places are for rooms with a code |
| Rematch | a match of its own through the matchmaker, outside the trip |

**`drop:<userId>` for a player who is in the room.** They keep their seat, and the fight starts when both are ready. In the fight a drop changes nothing: a lost connection has its 10 seconds as always. When they leave before the start, the room ends with `CANCEL` `player_left`, and they cannot come back.

- They stay because a kick or a block says who is in the party. It must not decide or undo a fight, and the player at the other end has the same button as ever: leave.
- The room ends with them because it is for these two. Nobody else can take the seat, so whoever is left would wait for the 120 s to pass.
- Before the start a reload or a lost connection counts as leaving, for a player who was dropped. Anybody else may come back until the time is up.

For a player who is **not** in the room, the room ends at once with `player_left`, and the other one hears it.

**The page.** Besides the table above:

- `versions` is `{ sim }`, taken from the same constant as the `sim` in HELLO. The mock refuses a page without it since SDK 0.17.1 (§11). On the mock of 0.17.0 the game's own test has to look at it.
- A join that the room refuses with `match_over` goes on to `runPartyArrival` as `match_ended`. The room ended before this page was in it, and it can still be found for 2 s. The page then asks again, and the hub makes another room or says `room_ended`. With `match_over` the seat would be given up for good. An `ACK` before any `START` stays `match_over`.
- The 120 s to be ready can be shown from the moment both players are in the match's presences for the first time. Before that, or after a reload, the page does not know how much is left, and shows no number.

### 7.3 Sproto Racer

The adapter is `RacerMatch.partyRoom`. The match gets its roster and `waitS` as it does for a rematch ([sproto-racer-online.md](../games/sproto-racer-online.md#rooms)), and `party: "1"` tells it that the roster is also the list of who may come in at all. `versions()` answers `version` and `simVersion`, the pins of `racer.room_join`. HELLO carries the same two. `check` covers maintenance, the simulation pin and a free place among the 12 rooms (`busy`). `member` asks for `racer_online`.

| Point | Rule |
|---|---|
| Who | the travellers and nobody else, for as long as the match lives. The join check asks, `matchJoin` asks, and in the lobby every HELLO asks, because that is where a player claims a place. `admit:<userId>`, which brings somebody into a room with a code, answers `room_closed` |
| Circuit | the server picks it, as in a quick race that nobody asked a circuit for. Any option is `bad_options` |
| Start | when everybody in the lobby is ready and everybody on the roster has a place in it. After `waitS` (60 s from the moment the first page asked) without those who are missing. Whoever is in the lobby and not ready is waited for, up to the 15 minutes a lobby may last |
| Reload in the lobby | whoever leaves the lobby loses the place in it and gets one again with the next HELLO. The start waits for them for at least 30 s from the moment they left, also when `waitS` is over, and in the next race too. When both times are over it goes on as for a friend who never came: the start no longer waits, and whoever comes after it hears `race_started`. A `drop` ends the wait at once |
| Alone | with everybody else dropped or missing, the one who is there races against the computer |
| Late | `race_started`. Whoever has a kart may come back to it until the race is over |
| Room slots | one of the 12, as every race |

**`drop:<userId>`.** The account is off the roster at once, and the lobby stops waiting for it. If everybody else is ready, the race starts.

- Who has a place in the lobby keeps it, and the start waits until they are ready too. In the race they keep their kart, also through a lost connection.
- Who is connected without a place gets none: their HELLO is answered with `ERROR` `not_admitted`.
- Once they have left the lobby they cannot come back.
- They do not go along to the next race. `REMATCH_STATE` tells them `closed` with `not_admitted`, and never where the others are.

**Racing again.** The next race is a match of its own, again with `party: "1"`. Its list is everybody of the party who had a kart and was not dropped, and it waits 30 s for those who were still there, as every rematch does. The trip keeps the id of the first match:

- A `drop` goes to the first room, and that room passes it on to the next one. It answers `{"ok":true}` only when the next one has confirmed, so the hub asks again until then (§6.6).
- That works while the first room is open, about a minute after its race at most. When it has closed, the trip is over: `party.arrival` answers `ended`, the plaza shows no "Rejoin", and a kick no longer reaches the race that is on.
- After a reload in a later race, the page goes back by the match id it has kept itself, not by the trip.

**The page.** Besides the table above:

- `versions` is `{ version, simVersion }`, taken from the same constants as `v` and `sim` in HELLO. The mock of SDK 0.17.0 lets a page without them in (§11), so the game's own test has to look at them.
- A join that the room refuses with `ended` goes on to `runPartyArrival` as `match_ended`. The room closed before this page was in it, because nobody was there for 30 s. The page then asks again, and the hub makes another room or says `room_ended`. With `ended` itself the seat would be given up for good.

### 7.4 Sproto Duel

The adapter is `SprotoArena.partyRoom`. A match with `joinS` is the room of a party, and only that has the rules here: a quick match, a room with a code and a rematch are as before. `versions()` answers `v`, the pin that HELLO carries. The `sim` in HELLO is no pin: the server only writes it into the match's record. `check` covers maintenance, and any option is `bad_options`.

| Point | Rule |
|---|---|
| Who | the two travellers and nobody else, for as long as the match lives. Both places are given when the match is made. It has no code, and its label is never `open`, so no code, list or search leads to it |
| Seats | whoever started the trip has the first seat. Which page runs the fight is a throw of the dice, as in every duel |
| Before the start | whoever leaves may come back until the time is up, and is free for another match meanwhile. A new socket takes the place of the old one, which is kicked. HELLO means "ready" and counts for the socket that sent it |
| Time | as in Fighter (§7.2): 120 s to be there. When the second of the two is there for the first time, both have 120 s to be ready, this once. When it is over: `CANCEL` `join_timeout` |
| Room slots | none, so there is no `busy` |
| What it counts for | what a duel from a room with a code counts for: the same limits of a day, `sproto_wins`, the record for the check and its title ([sproto-arena.md](../games/sproto-arena.md#referee)). No wager and no Tickets, as in every duel |
| Rematch | a match of its own when both say yes, outside the trip |

**`drop:<userId>`** as in Fighter. For a player who is **not** in the room, it ends at once with `CANCEL` `opponent_left`. For one who is in it: they keep their seat, and the duel starts when both are ready. When they leave before that, the room ends with `opponent_left`. In the duel a drop changes nothing. Every other signal answers `{"ok":false,"error":"unknown_signal"}`.

**In the duel** a lost connection has its 10 seconds as always. Whoever joins again hears `START` again, also when the old socket was still open. A connection that comes back without a reload needs nothing more. After a reload:

- **The host's page** had the fight in its memory and cannot go on.
- **The guest's page** can, when it goes on from where the page before it stopped. A page that does nothing about it begins anew, and that does not work. So it has to do three things:

| After a reload the guest's page | Otherwise |
|---|---|
| numbers its input frames on from above the `ack` of the first snapshot that it gets | a new page's own count is low again. The host's page takes no frame older than the last one it played, so the guest stands still. In a duel that is recorded for the check, the hub does not pass on frames that are far behind, and the duel ends as `guest_stalled` |
| puts into its RESULT the rounds of the whole duel: the `round` of the last snapshot, not the rounds that it has seen itself | the two RESULTs differ, and the duel is `disputed` |
| sends its first INPUT less than 10 s after the last one from before the reload | the duel ends as `guest_stalled` |

**The page.** Besides the table above:

- `versions` is `{ v }`, from the same constant as the `v` in HELLO. The mock of SDK 0.17.0 lets a page without it in (§11), so the game's own test has to look at it.
- A join that is refused with `match_over` goes on to `runPartyArrival` as `match_ended`, for the reason given in §7.2.
- Before the start HELLO is due again after every join, also after the one that the SDK makes by itself when a lost connection is back (`onRejoin`).
- A page whose place a newer one has taken is not told: a kicked socket hears nothing. Its own time limit ends the wait.
- A `START` before the page's own HELLO is a duel that already runs. The host leaves and reports `match_over`. So does a guest whose page does not do the three things above.
- From the arrival to the start up to 240 s can pass, more than the page waits for a match with a code.

### 7.5 Sproto Arcade

The adapter is `ArcadeCoop.partyRoom`. A match with a `roster` among its parameters is the room of a party, and only that has the rules here: a room with a code and a quick room are as before. `versions()` answers `v`, the protocol that HELLO carries. The `sim` in HELLO is no pin: the server only knows it from the pages. `check` covers maintenance, and the only option is `level`, a whole number from 1 to 14.

| Point | Rule |
|---|---|
| Who | the two travellers and nobody else, for as long as the match lives. It has no code, and its label is never `open`, so no code and no quick search leads to it |
| Seats | whoever comes first has the first seat, as in every co-op room |
| Level | the trip's `level`, else 1. The plaza sends none today. Whoever has not unlocked it plays it all the same, as with a friend's code |
| Time | as in Fighter (§7.2): 120 s to be there. When the second of the two is there for the first time, both have 120 s from then on, this once. When it is over: `CANCEL` `lobby_timeout`. The room stays for all that time, also while nobody is in it |
| Start | by itself, as soon as both pages have said HELLO, as in every co-op room. A HELLO counts only for the connection that sent it. Then both have 120 s to load the level |
| What it counts for | what a run in a room with a code counts for: 20 Tickets for a clear and the Breakwater Coin for level 1, inside the same limits, and the record for the check with its title ([result-checks.md §2.1](result-checks.md#21-sproto-arcade)) |
| Another run | a room of the game's own, or another trip |

**`drop:<userId>`** before the start ends the room at once with `CANCEL` `peer_left`, whether that player is in it or not. Fighter's rule, to keep the seat of somebody who is in the room, does not fit here: there is no Ready to wait for, so the run could start by itself in the next moment. From `START` on a drop changes nothing: the run goes on, a clear pays both, and a lost connection has its 15 seconds as always.

**A reload** works until the run is over. The hub leads the page back to the room. Before `START` the page says HELLO as if it came for the first time, and nothing starts without it. After that it hears `START` again and loads the level anew, and the partner waits for it. A new connection takes the place of one that is still open, which is kicked.

**The page.** Besides the table above:

- `versions` is `{ v }`, as a string, from the same constant as the `v` in HELLO. The mock of SDK 0.17.0 lets a page without it in (§11), so the game's own test has to look at it.
- Joining by match id is what the code path does after `arcade.coop_join`. HELLO names no level, because the room's comes with `START`. It starts the run, so a page that lets its player pick a pilot first sends it after that.
- **After a lost connection a page says HELLO again.** The SDK joins the match again by itself, and the hub takes that for a new connection. So a page that has said HELLO and has not heard `START` says it once more in `match.onRejoin`. Otherwise both wait until the time is over. The code path says it only once, so the game's own test has to look at this too.
- `LOBBY` has an empty `code`. The page shows none.
- A join that is refused with `ended` goes on to `runPartyArrival` as `match_ended`, for the reason given in §7.2. With `ended` the seat would be given up for good.
- From the first arrival to `START` up to 240 s can pass. The page does not know how much is left, and shows no number.

### 7.6 The People's Bitcoin

The adapter is `PbRpcs.partyRoom`, with the switch `party_peoples_bitcoin`. The trip adds one thing to a public world: everybody of the party is told the same one. The world itself knows nothing of the trip, and players without a party notice no difference. `versions()` answers `proto` and `sim`, what HELLO carries. Online play has no switch of its own, so `member` has no refusal. Any option is `bad_options`.

| Point | Rule |
|---|---|
| Which world | the lowest number in which the players there and everybody with a live seat are at most 90. When there is none, the next number opens, as `pb.worlds` does it, up to 50 worlds. After that `check` answers `busy`: with the number of those who go when the trip starts, and with the live seats before the world is chosen |
| When | the first page to arrive chooses for all. No place is kept. A world lets up to 100 in, so there is some room for whoever comes later |
| Late | the same world, for as long as the trip leads there. If it is full by then, the seat fails with `world_full` |
| `drop:<userId>` | not sent. The adapter confirms at once, and nobody is put out |
| Out of the party | kicked, blocked or gone: they play on, and the trip leads them there no more. `portal.enter` answers `not_on_travel`. A page that loads again gets `ended`, `removed`, also when its seat was `joined`, and before the trip follows a restart for it. In a private room the room decides about a reload; a world does not know that there is something to decide. The list of the worlds stays open to them, as to everybody |
| "Rejoin" | only while the trip is open: until `enter_by`, or until the leader calls it off. A room ends when it is empty, but a world runs until the next restart. So a closed trip is not in `PartyView.travel`, and the plaza shows where everybody is and lets the leader travel again. Whoever wants back later takes the portal of the game |
| Restart | the world goes on in another match with the same number, and the trip follows it there, whoever has joined before. This does not count towards the three rooms. An open trip follows from the plaza and from a page. A closed one follows only from a page that has its seat: `portal.enter` answers `travel_closed` when the match is gone. During a maintenance, or while no match can be made, the answer is `wait`. With the switch off the trip ends as any other: `room_ended` |
| The ignore list | `party.arrival` makes the copy of [§10](#10-peoples-bitcoin-and-18) before each `ready`, because the page of a trip does not call `pb.worlds`. The rules of the copy are the same ones, so it waits while a world has the character |

For the restart, a world's row in `pb_registry` keeps the ids of its last five matches (`was`). `follow` finds the number by them, and `PbRpcs.ensureWorld` answers with the match that this number has now, or makes it. `pb.worlds` uses the same function, so the list and the trips cannot lead into two matches of one number.

18 and over: nothing here is special for this game. The plaza asks before it launches, `portal.enter` refuses a trip without the account's `matureOk`, and as the place of somebody else a member without it reads "in a game" and not which one (§5.6, §10).

**The page.** Besides the table above:

- `versions` is `{ proto: "1", sim }`, from the same constants as HELLO, as strings. The mock of SDK 0.17.0 lets a page without them in, so the game's own test has to look at it.
- `already_online` is the last world, which still has the character for some seconds. The page's own join tries again for that long, inside the 60 s of `runPartyArrival`. Only the last refusal goes on, with its code: an error without a code would be taken for a lost connection.
- The number of the world is in WELCOME. The answer of the hub does not have it.
- A reload keeps the session, so it leads into the world of the trip again. "Main menu" also reloads, and means the list of the worlds. So with `takeMainMenuRequest` set the page does not call `runPartyArrival`, and shows the list. Once the player has asked for that, or has picked a world or offline play by hand, the page does not call it again in this session. "Rejoin" in the plaza opens a new session, and the trip counts again.
- The panel for a lost connection has a "Main menu" that only reloads. It has to set the request as well, and needs a second button that leads back into the world.
- `failed` with `removed` is somebody who is not in the party any more: the list of the worlds, without a word about an error.

## 8. Limits

One list for the server and the mock. The server keeps it as constants in `friends.ts`, `party.ts` and `social_presence.ts`. The mock copies sizes, times and per-person rules. Calls per minute or hour are checked on the server only.

| Key | Value | Refusal |
|---|---|---|
| `FRIENDS_MAX` (friends + own waiting requests) | 200 | `friends_full` |
| `REQUESTS_MAX` (own waiting requests, hidden ones included) | 50 | `requests_full` |
| `BLOCKS_MAX` | 500 | `blocks_full` |
| `RECEIVED_SHOWN` | 100 newest | |
| `ASK_AGAIN_H` (same person) | 24 | `rate_limited` |
| `ASKS_PER_HOUR` (new requests) | 10 | `rate_limited` |
| `PB_MOVE_MAX` (once per account) | 50 | `rate_limited` |
| `PB_MOVE_ASKS` (people in one `pb.friends_move`) | 10 | `bad_json` |
| `PARTY_MAX` | 6 | `party_full` |
| `INVITE_TTL_MIN` | 10 | `invite_invalid` |
| `INVITE_AGAIN_S` (same person) | 60 | `rate_limited` |
| `INVITE_AFTER_NO_MIN` (same person) | 10 | `rate_limited` |
| `INVITES` | 12/min, 60/h | `rate_limited` |
| `TRIPS` | 4/min, 30/h | `rate_limited` |
| `ENTER_BY_MIN` | 10 | `travel_closed` |
| `OPTIONS_BYTES` | 256 | `bad_options` |
| `ROOMS_PER_TRIP` | 3 | `ended`, `room_ended` |
| `CLAIM_S` | 10 | `wait` |
| `WAIT_RETRY_MS` | 500 for the first 5 s of a claim, then 2000 | |
| `ARRIVAL_GIVE_UP_S` | 30 | `room_failed` |
| `JOIN_RETRY` | every 2 s: 20 s for `already_in_match`, 60 s after a lost connection | the last code |
| `WAIT_S` / `JOIN_S` (room parameters) | 60 / 120 | |
| `BEAT_MS` | 45000 | |
| `AWAY_S` (presence, away, leader change) | 150 | |
| `DROP_MIN` | 30 | |
| `DROP_IN_GAME_H` (open session, no beats) | 2 | |
| `IN_USE_MIN` (session that never sent a beat) | 120 | `in_game` |
| `PARTY_OF_ONE_MIN` | 30 | |
| `SESSION_CHECK_S` | 10 | `session_closed` |
| `SEAT_CODE` | `^[a-z0-9_]{1,40}$` | stored as `failed` |
| `REPORT_TEXT` / `REPORT_CHANNEL` / `REPORT_MESSAGE` | 512 / 128 / 64 characters | cut |
| `REPORTS_PER_HOUR` | 10. From the plaza, shared with `chat.report` | `rate_limited` |
| Calls per RPC | §4.1 | `rate_limited` |

**Game pages count for themselves.** The limits per minute and per hour count the calls of a game session and those of the plaza apart, for each RPC of §4 and for reports. A broken or hostile page can use up what its own calls may do, and the player still blocks, declines and reports in the plaza. The limits in the database are one per account.

**Two kinds of counter.** `HubRealtimeRpc.allow` reads and then writes, so calls at the same moment can slip through, and a restart forgets it. That is enough for reads, beats and small actions. The limits that protect other people (`ASK_*`, `INVITE*`, `TRIPS`) are counted in Postgres under a lock, as `game.claim_portal_rate` does.

## 9. Abuse

| Attempt | What stops it |
|---|---|
| Ask, cancel and ask again to flood someone | 24 hours per person, in the database |
| Find out who blocked you | the same answers and notifications as an unanswered request or a removed friend (§5.1). `GET /v2/account` is closed |
| Shut someone off from friends with throwaway accounts | received requests never refuse a new one. Guests cannot ask |
| Join a party room with a listed match id | the roster check |
| Walk into the room after a kick or a block | the seat is removed in the same transaction, and the room gets a `drop`, also for a seat that says `joined`. A room that does not confirm is told again |
| Report `joined` before there is a room, to keep the seat | `not_on_travel` |
| Use someone else's travel id | the seat is found by the caller's account |
| Send a false session or travel id to `party.arrival` | it reads only `ctx` |
| Start trips to end someone's run | `in_game` without their own click. "Stay here" on every trip. The trip limits. Leaving the party |
| Start many matches | a room needs a member who arrived. One open trip per party, 3 rooms per trip |
| Fill a Coop room with extra controllers | §7.1 |
| Put text in front of the party with `arrived` | codes only, by pattern, and pages show their own text |
| A tab left open after signing out | `session_closed` on every RPC of this area |
| A broken or hostile game page | cannot invite, kick, lead, travel, unblock, change settings or remove friends. It can block, 5 friends an hour at most. Its calls do not count towards the limits of the plaza (§8) |
| A muted account | cannot send friend requests or invites (`HubChat.mutedUntil`) |
| Offensive names | `HubMatch.cleanName` on every name sent. An empty result becomes "Player" |
| Farm rewards with a friend | not solved here. Normal caps apply. Party matches carry `party`, so the rewards area can tell them apart |

**Hooks.** They ship in the same release as the RPCs and are on before either flag is. Each refuses with `social_rpc_only` (code 7), for hub, guest and game sessions alike:

- JavaScript, before `AddFriends`, `BlockFriends`, `DeleteFriends`, `ListFriends`, `ImportFacebookFriends`, `ImportSteamFriends`, `GetUsers`, `GetAccount`: throw `{ message: "social_rpc_only", code: 7 }`
- JavaScript, realtime, before `StatusFollow`, `StatusUpdate`, `PartyCreate`, `PartyJoin`: the same
- Lua, before `ListFriendsOfFriends`

Nakama 3.41 accepts a JavaScript hook for `ListFriendsOfFriends` and never calls it. The call would show every login the friends of their friends, also someone who blocked them. A Lua hook next to `index.js` does run. `server/modules/lua/social_hooks.lua`:

```lua
local nk = require("nakama")
nk.register_req_before(function(context, payload)
  error({ "social_rpc_only", 7 })
end, "ListFriendsOfFriends")
```

In the last stage of `server/Dockerfile`:

```dockerfile
COPY modules/lua/social_hooks.lua /nakama/data/modules/social_hooks.lua
```

- **`ImportSteamFriends`** is not called either, in JavaScript or in Lua. Without Steam keys Nakama answers 400. Whoever adds Steam keys has to close it first.
- **`GetUsers`** finds any account by name or id.
- **`GetAccount`** (`GET /v2/account`) shows the caller's own `edge_count`. It goes up when a request arrives and stays the same when the other person has blocked the caller. The plaza, the SDK, the server and the local game folders do not use it, apart from two tests (§14). Sproto Racer's repo could not be checked: `hub-social` searches it for `GET /v2/account` (`getAccount`) before this ships. `PUT /v2/account` is another call and stays as it is.
- The server's own `nk.*` calls do not pass through hooks. Fighter's `status=true` is part of opening the socket, not a `StatusUpdate`, and keeps working.

**Direct chat** is closed in version 1: `HubChat.beforeJoin` answers `not_allowed` for every channel of type 2. The setting `dms` is stored for later. A screen that opens direct chat must check blocks, friendship and `dms` at every message in `beforeSend`, not only at the join, because an open channel outlives an unfriending.

**Names given to Nakama.** `nk.friendsAdd` and `nk.friendsDelete` get the cleaned shown name, or "Player", as the username. The notifications Nakama stores then never hold a raw name.

## 10. People's Bitcoin and 18+

- Its chat and private messages stay in its own match. They are never copied into hub chat, party messages or notifications. It registers no hub chat room.
- Other games learn one thing about it: the game's name as a friend's place, and only viewers with `matureOk` see that. No world, boss, item or chat line.
- Party travel there needs the account's own `matureOk` (§5.6).
- Nothing in this contract makes, moves or spends Tickets there. The refusals of its browser RPCs stay as they are.

**Phase 4 (`pb-social`) moves over:**

| Today, in the game | Then |
|---|---|
| One-sided friends list | **done in the worlds:** the old names first, then the hub friends who are not among them. **Done on the server** (§10.1), the page follows: the player picks people to send hub requests to. Never automatic, because hub friends need consent. This has its own allowance of 50 per account, once, outside the hourly limit. The limit of 50 waiting requests still holds |
| Ignore list | **done:** copied to hub blocks, each person once, silently. After that the list is the hub's blocks, and who is ignored in this game only |
| Private filter on / friends / off | stays in the game. The hub setting `dms` cannot take its place: it has no value for "everyone", it starts at `friends`, and only the plaza may set it |
| Private messages | stay in the game. **Done:** they check hub blocks, both ways, and so do trade requests |
| No reports | `social.report` |

For that, `friends.ts` has server functions that `pb_world.ts` can call: `HubFriends.friendIds(nk, userId)` and `HubFriends.blockedIds(nk, userId)`, each kept for up to 30 s, and only until the player's friends or blocks change (the counts mark of §5.3), `HubFriends.askMoved(…)` (the allowance) and `HubFriends.report(…)`. `askMoved` makes the checks of `friends.add` for the other person and for a muted caller. Only `pb.friends_move` calls it, and no RPC takes the `moved` argument.

`HubFriends.blockFor(server, me, others)` blocks many people with one call of Nakama and answers who did not fit into the 500. `friends.block` uses it too. It has no hourly limit of its own: the RPC and the game count before they call it, and the copy does not count. What the worlds do with it is in [pb-world.md](../games/pb-world.md#blocks-of-the-hub), and what they do with the hub friends [right after it](../games/pb-world.md#friends-of-the-hub).

### 10.1 Old names become hub friends: `pb.friends_move`

An *old name* is somebody whom the player has made a friend in the game. The other person was never asked. With this RPC the player asks those they choose. Nothing is sent by itself.

It needs `social_friends` and an open game session of `peoples-bitcoin`. The whole call can be refused with `unauthorized`, `unsupported`, `wrong_scope` (the plaza, or another game), `session_closed`, `bad_json`, `rate_limited` (20 calls a minute) and `sign_in_required` (a guest). The answer is then `{ error, message }`, and nobody was asked.

**`{}` lists the old names:**

```ts
{
  names: {
    userId: string;
    name: string;                               // as the game has it on the list
    state: 'ask' | 'waits' | 'friends' | 'no';
    retryAt?: number;                           // epoch ms, only with 'no'
  }[];                                          // in the order of the game's list, up to 200
  left: number;                                 // of the 50 requests, how many the player still has
}
```

| `state` | Means |
|---|---|
| `ask` | can be asked. Also somebody who has asked the player: then asking makes them friends at once and costs none of the 50 |
| `waits` | the player has asked, and there is no answer yet |
| `friends` | already friends in the hub |
| `no` | cannot be asked: a guest, an account that is gone, or somebody whom the player has blocked. With `retryAt`: a request to them has ended less than 24 hours ago, and they can be asked again then |

The list is the character as it was last saved, so a name that the player adds or removes in a world shows here after about a minute. Friends who are on the game's list only because of the hub are not in it: a page that wants to tell the two apart takes everybody on its list who is not in `names`.

**`{ ask: [userId, …] }` asks 1 to 10 of them:**

```ts
{
  asked: (
    | { userId: string; state: 'waits' }        // the request is sent, or was already waiting
    | { userId: string; state: 'friends' }      // they are friends now, or were already
    | { userId: string; error: string; retryAt?: number }
  )[];                                          // in the order of the request, each person once
  left: number;
}
```

Anything but a list of 1 to 10 account ids is `bad_json`. Each person is a request of their own, so one who is refused stops none of the others:

| `error` | When |
|---|---|
| `self` | the player's own id |
| `not_found` | not an old name of this player, no such account, or a guest |
| `muted` | the player is muted in the hub. Somebody who has asked them can still be accepted |
| `blocked_by_you` | the player has blocked them |
| `friends_full` | the player has 200 friends and waiting requests |
| `requests_full` | 50 requests of the player wait, also counted with those from the plaza |
| `rate_limited` | with `retryAt`: asked in the last 24 hours. Without it: the 50 are used up, for good. The player adds everybody else in the plaza |

- The hourly limit of `friends.add` does not count here. Each account has the 50 once. A request counts when it is sent, whatever becomes of it. Accepting, a request that already waits and every refusal cost nothing.
- **Nobody can tell a block.** Somebody who has blocked the player is `ask` before and `waits` after, costs one of the 50, and is on `friends.list` like any request without an answer (§5.1). The server does the same work for both, so the answer takes about as long.
- `rpc_failed` means that the call stopped on the way. Whoever was asked before that stays asked, and the one it stopped at costs nothing. The page can send the same call again.
- Requests that wait for the player are not here. A game page has them from `friends.list` and answers with `friends.add` and `friends.remove`, as any game's page.
- A page from before this RPC does not call it, and nothing in the messages of the worlds has changed for it.

## 11. The mock

One `MockArea` in `packages/hub-sdk/src/mock/social.ts`, part of `createMockHub()` ([registry-sdk-touch.md §5](registry-sdk-touch.md#5-the-contract-mock)). It adds the RPCs of §4 under `friends.v1` and `party.v1`, on the hub's players, clock and `realtime`.

- `hub.enter(game, { travel, confirm })` makes the same checks as §6.4 and binds the seat to the new session. The real SDK then redeems the ticket and calls `party.arrival`.
- `hub.plaza(id).social` is a `HubSocial` of the plaza page. `player.befriend(other)` skips the request.
- `party.v1` without `friends.v1` is no hub: as on the server, parties are then off as well.
- Every adapter of §7 is on. A room is a match on `hub.realtime`: the one the game's test registered there under the server's match name, with the parameters of §7, or else a relay match.
- The server's own versions are not known to the mock. The first page that asks sets them for the trip, and another page must have the same. What each page must send is in the table of its game: `protocol` and `fingerprint` for Coop Battle (§7.1), `sim` for Sproto Fighter (§7.2), `version` and `simVersion` for Sproto Racer (§7.3), `v` for Sproto Duel (§7.4) and for Sproto Arcade (§7.5), `proto` and `sim` for The People's Bitcoin (§7.6). The mock of SDK 0.17.0 asks only for Coop Battle's. It also takes a `courseId` for a trip to Sproto Racer, which the server refuses.
- The mock has its own list of rooms. `server/test/unit/mock_rooms.test.ts` compares each row with the server's adapter for that game: the kind of room, the match, the players, the names of the versions and the options. Whoever changes an adapter also changes the row.
- Pushes go through `hub.realtime`, with the codes and the exact contents of §4.5. A mock that sent a friendlier shape once hid that the SDK dropped every real invite push.
- `advance(ms)` applies §5.4 and §5.5: away, new leader, dropped, invites and trips that end.
- `await mockArrival({ game, size, state? })` seeds a party that has just travelled to `game` and answers `{ hub, page, others, travelId }`. The game's test runs the real SDK on `page.env`, then `runPartyArrival`. `others` are the pages of the other members. `state` is what the first page is told: `ready` (default), `wait` for the first 10 s, `solo`, or `ended`.

It does not copy: calls per minute, a game's gates, `maintenance`, `drop` messages (the mock's matches take no signal), Nakama's own notifications, a place known only from a socket (row 3 of §5.3), what is special about a trip into a public world (§7.6: it follows the world into its next match, ends for a `joined` seat with `removed`, and offers no "Rejoin" once it has closed), and that a login is refused here after its `account.sign_out`. `hub.fail` gives a test any of those refusals.

**Samples:** `packages/hub-sdk/contract/social.json`, run against the mock and the server. This area adds these keys to `given`:

| Key | Value |
|---|---|
| `player.guest` | true for a guest |
| `others.<id>.asked` | their friend request to the caller is waiting |
| `others.<id>.blocksYou`, `others.<id>.blockedByYou` | a block, one way |
| `party` | `{ leader, members, open? }`. `members` are ids and include the leader. Everyone in it is here |

- The caller's id is `player-1`. The people in `others` have short ids such as `ann`. On the server, the function that seeds `given` makes the accounts and swaps these ids for the real ones in requests and answers.
- `travel-1` in a sample is the trip that its own `party.travel` step has started. The mock counts its ids that way. The server's runner puts the real id there.
- On the mock, `seedSocial(hub, given)` puts these keys in place, after `player` and `friend`.
- The samples cover every refusal in §4.1 that needs no id made by the server, except those that need a full list, an adapter other than Coop Battle's (`party_too_small`), or a switch on the server (`muted`, `game_unavailable`, `maintenance`). Flows with an invite id or a page that entered with a trip, and `already_in_match`, are in the area's own tests.

## 12. Old and new together

| Situation | Result |
|---|---|
| Game on SDK 0.16.1, new hub | works as now. No beats: friends see the game while it holds a socket |
| Solo game on 0.16.1 | friends see "offline". The party place lasts through 2 hours of play. The lead moves after 150 s |
| Party travel to such a game | its adapter flag is off, so the kind is `none`: everyone opens the game, and nobody was promised a shared room |
| New game, old hub | one `party.arrival`, which the old hub does not know, so `arrival()` is null. No other friends or party call is made. `start()`, or any other method, reads `profile.get` once more and finds no friends |
| `portal.enter` without `travel` | unchanged |
| A plaza page from before the release | sends no `travel` and shows no party. The member's seat lapses at `enter_by` |

**Order:** the server with hooks on and flags off; the plaza; Coop Battle with SDK 0.17.0; its adapter flag; then `social_friends`, then `social_party`. The owner turns the flags on. Turning them off, in the opposite order, is the way back. The SDK change is optional members only.

**Load, estimated, not measured,** at 1,000 players online:

| Work | Amount |
|---|---|
| Beats | about 22 a second. One player's first beat reads the party, invite and request counts. After that, a player without a party costs one small read per beat, or two while an invite or a request waits. A party member costs one update and one read more |
| Login and session check | one indexed read per beat, because the 10 s entry is gone by the next one |
| Friends panel | one read of friends, preferences and open parties, then memory. Again on 1104, every 30 s while it is open, and once 5 s after a read that failed |
| Party change | up to 6 notifications |
| Trip | one match, made on arrival; at most 3. Racer stays within its 12 rooms |

The load test adds beats at this rate before launch. With a second Nakama node, presence, the count entries and `allow` must leave `localcache`; parties and stored limits already work.

## 13. Tests that prove it

**Server.** Who may call what, and in which order the checks come: `server/test/unit/social.test.ts`. The behaviour, through the RPCs on Postgres: `server/test/pg/social.test.ts` and `party_rpc.test.ts`. 1, and the live part of 3: `server/test/rt/party.test.ts`

1. On the live stack, because a unit test does not see that Nakama skips a hook: 12 of the 13 stock calls of §9 answer `social_rpc_only` from hub, guest and game sessions. `ImportSteamFriends` answers 400, because no Steam keys are set. First show on the old code that they were open. `server/test/dup/accounts.ts` and `standalone.ts` read the database where they used `GET /v2/account`.
2. `friends.add`: every row of §4.2; `{}` is passed as metadata; a throw from Nakama undoes the row; the name handed over is clean.
2a. What a game page uses up is its own: after 31 blocks, 301 removals and 11 reports from a game session, one of each still works in the plaza.
2b. Two requests in the same moment that leave Nakama's edges at 1 and 2 end as a friendship.
3. A blocked sender and an ignored sender get the same answers from `add`, `list` and `remove`, and from `add` after `remove`. The same when the sender makes two of these calls, or blocks and asks, at the same moment. On the live stack: a friend who is blocked and a friend who is removed get the same notifications. A sender whose waiting request ends with a block gets the same one as after a declined request.
4. `friends.remove` never unblocks, and from a game session never removes a friend.
5. A game session cannot use any hub-only RPC. A closed session gets `session_closed` from every `any` and `game` RPC and writes no presence. A stale `soc:open` entry does not stop a new session.
6. Place order, `nobody`, the hidden `mature` place, lifetimes. Closing an old session does not clear the new game's entry.
7. `portal.enter` with `travel`: every refusal of §5.6 leaves the open session open. A missing `confirm` is refused like `false`. A login from before a password reset gets `unauthorized`, from the early check and, with that check skipped, from the function.
8. `party.arrival` ignores ids in the body and answers the same after a reload.
9. Every direct channel answers `not_allowed`. An unreadable block check refuses.
10. A login that has signed out, or is from before a reset, gets `unauthorized` from every hub call here and shows nobody as online, also from a second tab and when the reset answered `reset_failed`. A login on another device goes on. A beat that crosses the sign-out leaves nothing behind.
10a. Calls that cross: a removal in one tab does not lift a block from another; a request during a block looks like one that waits; a count read just before a change is not kept.
10b. An invite never shows a block: with any member, in either direction, and whichever comes first of the invite, the block and the join.
10c. `drop` counts only `{"ok":true}`: an echo and an empty answer count as "not confirmed". A room that did not confirm is told again with the party's next sweep, and no more once it has confirmed or ended.
10d. Two people who ask each other become friends in the same way with an earlier block and without: the same answers, lists and pushes. Also when one takes the request back meanwhile, blocks, asks twice, or Nakama is away.
10e. Someone who left the party or was kicked while in the room: no "Rejoin" after they come back to the party, `portal.enter` refuses and leaves the game they play open, and they have a seat on the next trip.
10f. The note about a sign-out, or the clean-up it sets off, fails: the sign-out goes through. The party part of an account deletion fails: the note stays, and the hourly run finishes it.
10g. Without `social_friends`, `party.v1` is not listed and its RPCs answer `unsupported`. A flag that cannot be read answers `rpc_failed`. With `party_coop_battle` off during a trip, no room opens and a running one goes on.
10g2. While `social_party` cannot be read, `party.arrival` answers a session without a seat `null` at once and one with a seat `room_failed`. When the seat cannot be read either, it answers `rpc_failed`.
10h. 120 requests can be declined in an hour, 5 friends blocked from a game page. `friendIds` and `blockedIds` never keep a list that was read before a change.
10i. Blocks and friends of the hub in The People's Bitcoin's worlds: `server/test/games/pb_social.test.ts`, and on Postgres `server/test/pg/pb_social.test.ts` and `social_block_for.test.ts`. With the switch off, `server/test/unit/pb_worlds_pin.test.ts`.
10j. `pb.friends_move`: `server/test/pg/pb_friends.test.ts`, and on the live stack `server/test/rt/party.test.ts`. Each state and each refusal, the 50 and what does not count towards them, both sides ask, a call that stops on the way. Somebody who blocks the player and somebody who never answers give the same answers, the same calls to Nakama and the same log lines.

**Database** (`server/test/pg/party.test.ts`; the rig needs a stand-in for Nakama's `user_edge`)

11. Two joins for the last place: one wins. Two parties at once: one membership. Two people moving into each other's parties at once: both finish.
12. Leader handover, also when the leader leaves while everyone else is away, the 30-minute drop with and without an open session, a boot after an hour away, the kicked list, an invite after a kick, one open trip.
13. Ten parallel `friend_ask_claim` and invite calls: the limits hold exactly. Accepting 40 requests works.
14. Each row of §6.5, with two connections. `p_confirm` NULL answers like `false`. A session without beats is in use for 2 hours after its ticket was redeemed. After every one: at most one open session, and an `entered` seat's `sid` is a session of that account and game. For the password reset, in both orders: no unused ticket is left, no session is open, and the old login time gets `unauthorized` from then on.
15. Travel entries, plain entries, kicks, joins, cancels and the clean-up mixed at random by several connections: no deadlock and no foreign-key error.
16. Six arrivals at once: one `create`. A dead creator frees the claim after 10 s. A dead empty room is replaced, three times at most. A dead room that someone joined closes the trip.
17. A closed trip with a running room: `ready`, and "Rejoin" works. A closed trip that never had a room: null.
18. Decline, kick and failure below the minimum close the trip with `party_too_small`. `version_mismatch` for everyone keeps it open. `arrived` with `ok` before any room exists answers `not_on_travel`, and a kick after it takes the seat.
19. The clean-up keeps a party in use for 3 days, and every `social_prefs` row.

**Coop Battle** (`server/test/games/coop_match.test.ts`)

20. An outsider with the match id is refused, also in a room that `coop.resume` brought back. So is anyone after the last roster account was dropped.
21. A party of four whose first arrival asks for four devices: all four get in.
22. A missing friend: the match starts after 60 s. A dropped friend: at once. A late friend joins a running match.
23. Kicked with a held seat, then `portal.enter`, `party.arrival` and a direct join: all refused. Kicked with a `joined` seat after leaving the lobby: the direct join is refused.
24. Rooms with a code, and matchmaking, pass their existing tests unchanged.

Each later adapter brings its own version of 20 to 24. Fighter is exempt from "reload after the start", and Duel for the page that runs the fight.

**Sproto Fighter** (`server/test/games/fighter_party.test.ts`, `server/test/pg/fighter_party.test.ts`)

20f. Nobody but the two gets in: before the start, in the fight, after it, with one of them away or dropped. A quick duel never leads into the room.
21f. The switch without a row is off. Three members: the leader picks one friend. One alone: `party_too_small`.
22f. A friend who never comes: over after 120 s. One who comes late: both have 120 s from then on, once. One whose join meets a room that has just ended: with `match_ended` the SDK leads them into a new one. One who stays in the plaza, is kicked or leaves the party on the way: over at once.
23f. Kicked, blocked or gone from the party while in the room: they stay, the fight starts and goes on. When they leave before the start: over, and no way back.
24f. No wager, also with the switch for wagers on. Quick, rematch and wagered duels pass `sproto_duel_pin.test.ts` unchanged.

**Sproto Racer** (`server/test/games/racer_party.test.ts`, `server/test/pg/racer_party.test.ts`)

20r. Nobody but the roster gets in: in the lobby, in the race, after it, and in the next race. Not with the match id, not by the signal that rooms with a code use, not by quick play, and not when the roster is empty.
21r. Six friends: all get in, and the race starts when the last one is there and ready. `racer_online` off for one of them: `members_unavailable`, and only they see `not_open`. The switch without a row is off.
22r. A missing friend: the first who is ready does not start alone, and the race starts after 60 s. A dropped friend: at once. A late friend hears `race_started`. One whose HELLO is on its way at that moment still gets in. One who leaves the lobby after the 60 s has 30 s to come back, in the next race too.
23r. Dropped with a place or a kart: they keep it, and cannot come back to the lobby once they have left. Dropped without one: every way in is refused. Dropped after the race: the next room refuses them too, and a next room that did not confirm is told again.
24r. Quick races, rooms with a code, rematches and what they pay pass `racer_pin.test.ts`, which was recorded before the change, message by message.

**Sproto Duel** (`server/test/games/duel_party.test.ts`, `server/test/pg/duel_party.test.ts`)

20d. Nobody but the two gets in: before the start, in the duel, after it and in the rematch, with one of them away or dropped. No code, list or search leads into the room.
21d. The switch without a row is off. Three members: the leader picks one friend. One alone: `party_too_small`.
22d. A friend who never comes, comes late, meets a room that has just ended, stays in the plaza, is kicked or leaves the party on the way: as in 22f. A reload before the start: the new page has the seat, and says again that its player is ready. In the duel it hears `START` again. The guest's page goes on from the snapshots and wins. One that counts from its own start loses the duel or leaves it `disputed`.
23d. As 23f.
24d. A duel of two friends sends, writes and stores what one from a room with a code does, inside the same limits of a day. No wager and no Tickets. Quick matches, rooms with a code and rematches pass `sproto_arena_pin.test.ts` and `sproto_arena_records.test.ts`, both recorded before the change, message by message.

**Sproto Arcade** (`server/test/games/arcade_party.test.ts`, `server/test/pg/arcade_party.test.ts`)

20a. Nobody but the two gets in: before the start, while the level loads, in the run and after it, with one of them away or dropped. No code and no quick search leads into the room.
21a. The switch without a row is off. Three members: the leader picks one friend. One alone: `party_too_small`. A level outside 1 to 14: `bad_options`.
22a. A friend who never comes, comes late, meets a room that has just ended, stays in the plaza, is kicked or leaves the party on the way: as in 22f. A reload before the start, while the level loads and in the run, with the old connection gone or still open. Before the start the run waits for the new page's HELLO, and a page that was let in has a seat, also when the old connection ends in that moment.
23a. Kicked, blocked or gone from the party: before the start the room ends at once, also with them in it. In the run they play on and are paid.
24a. A run of two friends sends, pays and stores what one in a room with a code does. Rooms with a code and quick rooms pass `arcade_coop_pin.test.ts`, recorded before the change, message by message.

**The People's Bitcoin** (`server/test/games/pb_party.test.ts`, `server/test/pg/pb_party.test.ts`)

20p. The world is public: also somebody who is not of the party gets in. Everybody of the trip is told the same one, the lowest number with places for all of them, up to the last of 50 worlds and `busy`.
21p. The switch without a row is off. Six friends, and one alone. A member who has not said that they are 18 or older: `mature_required`, no session, and they read of the others only "in a game".
22p. Nobody waits for a friend who stays. One who comes late goes to the same world, also when it has more than 90. `world_full` and `already_online` show as a failed seat.
23p. Kicked, blocked, gone from the party, or out of it by a block of their own: nobody is put out, and nothing is left to tell the world. The trip leads them there no more: not by `portal.enter`, not when their page loads again, and not after a restart, in which they make no match either. The others go on.
23p2. A trip that has closed, by time or by the leader, while its world runs: `travel` is null for everybody in the plaza at once, and the leader can travel again. A page with a seat still arrives.
24p. `pb.worlds` and a visit without a party pass `server/test/unit/pb_worlds_pin.test.ts`, which was recorded before the change: every answer, message, kick, log line, storage and database call in order. The one difference is `was` in the row of a world that got a new match, and the test leaves it out.
24p2. A restart, with people in the world, on the way and in the plaza, also after `enter_by`: the same number again. For a closed trip only from a page that has its seat. In a maintenance: `wait`. With the switch off: `room_ended`.
24p3. The ignore list is copied before `ready`, once, never while a world has the character, and a copy that fails keeps nobody from arriving.

**Live stack** (`server/test/rt/party.test.ts`)

25. Two accounts: request, accept, invite, travel to Coop Battle, same match id. One reloads and is back in the match.
25f. The same with Sproto Fighter, up to the result: a reload before the start, a stranger with the match id, two others in the queue, and `drop` for a friend who is in the room and for one who never comes.
25r. The same with Sproto Racer, into the race: a reload before the start and one in the race, a stranger with the match id, two others in the search and in the queue, and both kinds of `drop`.
25d. The same with Sproto Duel, up to the result and its row: a reload before the start and one of the guest in the duel, who goes on from the snapshots, a stranger with the match id, two others in the queue, and both kinds of `drop`. `check_duel` is on meanwhile.
25a. The same with Sproto Arcade, up to the cleared level and its reward: two reloads before the start, one while the level loads and one in the run, a stranger with the match id, the quick search, and both kinds of `drop`. A page that comes in while the old one of its player leaves has a seat, forty times over.
25p. The same with The People's Bitcoin: three friends in one world, with a character each, a reload, a stranger in the same world, a kick that puts nobody out and whose player a reload does not lead back, and no "Rejoin" after a cancel.
26. Stop and start the server: the party is still there with the same leader.
26p. The same with a trip into a world: it goes on in the next match of that number.

**SDK and browser**

27. Every sample passes on the mock (`packages/hub-sdk/test/contract.test.ts`) and on the server (`server/test/pg/social_samples.test.ts`).
28. `packages/hub-sdk/test/social.test.ts`: `runPartyArrival`, each row of §3.2, the limits of 30 s, 60 s and 2 s with calls that nobody answers, `already_in_match` for 6 s and then ok, a lost connection in the join, and a room that ended before the join. The heartbeat and the arrival go on after one `unsupported` from the hub and after a feature list that was read in a bad moment, and stop on a hub that never had the feature.
29. A 0.16.1 build runs against the new hub.
30. On a phone-sized page, two signed-in friends: invite, accept, travel, and both stand in the same Coop Battle room. Phase 2 is not done without this one.
31. The plaza's screens against the mock hub, two to four pages side by side: `apps/hub/test/social-screens.test.ts`, `social-plaza.test.ts` and `social-texts.test.ts`.

## 14. Files

| `hub-social` owns | |
|---|---|
| Server | `server/modules/src/friends.ts` (`HubFriends`), `party.ts` (`HubParty`), `party_travel.ts` (`PartyTravel`), `social_presence.ts` (`SocialPresence`), `games/hub_social_schema.ts`; `server/modules/lua/social_hooks.lua` and its line in `server/Dockerfile` |
| Server, edits | `chat_guard.ts` (`beforeJoin`, the direct branch), `games/coop_match.ts` (§7.1) |
| Plaza | `apps/hub/src/social/`: friends panel, party bar, invites, travel banner |
| SDK | `src/social.ts`, `src/entry/social.ts`, `src/realtime/`, `src/mock/social.ts`, `contract/social.json`, `test/social.test.ts`, and the server's function that seeds `given` |
| Docs and tests | `docs/social.md`, the tests of §13, `user_edge` in `server/test/pg/rig.ts` |

Shared files. [phase-2-files.md](phase-2-files.md) names the owner of each. The owner makes or reviews the change:

| File | Owner | Change |
|---|---|---|
| `server/modules/src/main.ts` | `hub-identity` | 18 RPC lines, the 12 JavaScript hooks of §9, and `SocialPresence.booted(nk)` at boot, right after `PbWorld.sweepOnlineAtBoot` |
| `server/modules/src/rpcs.ts` | `hub-identity` | `portalEnter`: the `travel` branch of §6.4. `sessionClose`: `SocialPresence.sessionClosed(nk, userId, sid)`. After a plain `open_portal`: `SocialPresence.sessionOpened(nk, userId)` |
| `server/modules/src/identity.ts` | `hub-identity` | `account.sign_out` runs inside `SocialPresence.signOut(ctx, logger, nk, userId, end)`, which stores the login as signed out before `end` closes the sessions. If that note cannot be written, the server logs an error and the sign-out goes on. If `end` fails, the presence is cleared all the same and the error is passed on. `account.reset_confirm` calls `SocialPresence.clear(nk, userId)` in a `finally`. Deleting an account calls `HubParty.erase(nk, userId)`: `game.social_erase`, the `drop` signals, `SocialPresence.clear`, and 1101 to the party |
| `server/modules/tsconfig.json` | `hub-identity` | the four server files in `files`, just before `main.ts` |
| `server/modules/src/nakama.d.ts` | `hub-identity` | `friendsAdd`, `friendsDelete`, `friendsBlock`, `streamCount`, the hook registrations |
| `server/test/dup/accounts.ts`, `standalone.ts` | `hub-identity` | the one `GET /v2/account` in each reads the database instead, because the new hook refuses that call. `hub-social` makes this change |
| `server/test/unit/harness.ts` | `hub-identity` | fakes for `friendsAdd`, `friendsDelete`, `friendsBlock`, `streamCount`. They come with the owner's first small pull request |
| `apps/hub/src/net/plaza.ts` | `hub-inventory` | `PlazaOptions.prefer?: () => string \| undefined`. `placeOnce` asks it before `readLast`, and `shell.ts` gives it the party's `leaderShard`. It counts when the page joins a plaza; a player who already stands in one is not moved |
| `apps/hub/src/core/shell.ts` | `hub-touch` | mount the social screens; let `travel()` pass `travel` and `confirm`; look for a held seat at start |
| `docs/CONTRACTS.md`, `docs/migration-allocations.md` | each area its own rows | the 0093 row, notification codes 1100–1119, feature names |

`packages/hub-sdk/src/types.ts` and `createHubSdk.ts` (`hub-identity`) need no change for this area.

`packages/hub-sdk/src/entry/mock.ts` (`hub-identity`) exports `mockArrival` and `seedSocial`.

Each `HubFeatures.add` line is at the top level of `friends.ts` and `party.ts`, with its flag.

## 15. Not in version 1

- Invite links and party codes. Nothing about a party goes into an address, and the reserved address keys have none for it.
- Guests in parties.
- Party chat, direct chat and voice.
- Keeping blocked players apart in public matchmaking.
- "Friend came online" messages.
- Splitting one party over several rooms.
- Joining a trip that has already left, for someone without a seat.
- A screen for reports. Its owner is not decided.

**Known limits**

- A game on 0.16.1 sends no beats. A player who closed its tab without leaving gets the "Leave your game and join" question for up to 2 hours after they entered it. A run on 0.16.1 that is longer than that can be closed by a trip.
- When a phone freezes a hidden game page for more than 150 s, its session no longer counts as in use, and a trip can close it.
- A name filter cleans characters, not meaning. Reports are the way to flag a name.
- `friends_full` can be passed by one or two when several accepts run at the same moment.
- A request sent while blocked never arrives, even if the other person unblocks later. The sender can cancel it and ask again after the 24 hours. If the other person asks them, the two are friends.
- `friends.add` does more work on the server when the other person does not block the sender. Someone who measures the time of an answer very exactly could guess from that. There is one try per person in 24 hours.
- A page that loads in a moment in which the server cannot read a flag gets a list of features without it, and shows no friends or no parties until it is loaded again. A game page still finds its party's room, because `arrival()` asks the hub itself. `HubFeatures.list` counts such a flag as off, for every feature. Calls of a page that is open answer `rpc_failed` instead, and are tried again.
- Three calls about the same person that cross within a few milliseconds can still show a difference between blocked and ignored. The third has to arrive inside the first.
