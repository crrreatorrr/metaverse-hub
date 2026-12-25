# Friends, parties and travelling together

How to use it. The exact rules, answers and limits are in [contracts/social-travel.md](contracts/social-travel.md).

Everything here is switched off until the owner turns it on in `game.server_flags`. With a switch
off, its RPCs answer `unsupported`, a game's page finds no party, and a plaza page that is loaded then shows no
button for it.

| Switch | Opens |
| --- | --- |
| `social_friends` | friends, blocks, settings and who is online |
| `social_party` | parties and trips. Only works while `social_friends` is on too |
| `party_coop_battle` | one shared Coop Battle room for a party. Off: everyone plays their own run |
| `party_fighter` | one Sproto Fighter duel for two friends of a party. Off: the game opens for everyone, each on their own. Has no row yet, which is off: see [Running it](#running-it) |
| `party_racer` | one Sproto Racer room for two to six friends of a party. Everybody who comes along also needs `racer_online`. Off: the game opens for everyone, each on their own. Has no row yet either |
| `party_duel` | one Sproto Duel match for two friends of a party. Off: the game opens for everyone, each on their own. Has no row yet either |
| `party_arcade` | one Sproto Arcade co-op run for two friends of a party. Off: the game opens for everyone, each on their own. Has no row yet either |
| `party_peoples_bitcoin` | one world of The People's Bitcoin for up to six friends of a party. Off: the game opens for everyone, and each picks a world. Has no row yet either |

A player needs an account with an email. A guest can block and report, nothing else.

## A game page

Two things, both after `init()`:

```ts
import { runPartyArrival, socialFromSdk } from '@metaverse/hub-sdk/social';

const social = socialFromSdk(hub, { realtime });   // null when the game was not opened from the hub
if (social) {
  social.start();                                  // the heartbeat: friends see this game
  const arrived = await runPartyArrival(social, {
    versions: { protocol: '1', fingerprint: PIN }, // what the game's server room compares
    join: ({ matchId }) => lobby.join(matchId),    // throw a HubSdkError when it fails
  });
  if (arrived.result === 'failed') showNotice(textFor(arrived.code));
}
```

| `result` | The page shows |
| --- | --- |
| `none` | its normal menu: nobody travelled here, or parties are off and the hub cannot be reached |
| `solo` | its normal play: this game has no shared room |
| `joined` | the lobby that `join` opened |
| `failed` | its normal menu, with its own words for `code`. Never the code itself |

- The page learns its room from the hub. A page address never says anything about a party.
- A game without a shared room needs only `social.start()`. Its players still travel together.
- `social.onParty` tells an open game page that the party goes somewhere else. "Go" calls `hub.exit()`,
  "Stay here" calls `social.party.stay(travelId)`.
- When `join` finds that the room is over (`match_ended` or `match_not_found`), `runPartyArrival` asks the hub
  again. When it finds that you are still in your last match (`already_in_match`), or the connection is lost on
  the way, it calls `join` again: open a new connection there each time.
- `runPartyArrival` always ends: after 30 s without a room, after about 6 s when the hub lists no parties and
  cannot be reached, and after 60 s in `join`. In a room that starts its match, `join` should return when the
  player is in the lobby, not when the match begins.
- A game page cannot invite, kick, lead or start a trip. That is for the plaza.
- A page on SDK 0.16.1 keeps working. Friends see its player as long as the game holds a hub socket.

Test it without a server: `mockArrival({ game, size })` in `@metaverse/hub-sdk/mock` seeds a party that has
just travelled to the game. `npm run test:contracts` has a whole small game that does it.

## A game's server room

A game with its own rooms registers one adapter in its match file. Coop Battle's is the example, at the end
of [`coop_match.ts`](../server/modules/src/games/coop_match.ts):

```ts
PartyTravel.registerRoom({ game, room: 'private', min: 1, seats: 4, flag: 'party_…', versions, member, check, open, drop });
```

The match itself has four duties:

1. Refuse everyone who is not on the roster, at the join and wherever a player takes a place.
2. Stay a party room when the roster gets empty. Empty means nobody, never anyone.
3. Answer the signal `drop:<userId>` with `{"ok":true}`, and wait for that person no longer.
4. Start without a friend who never comes, after `waitS` seconds.

Give the adapter its own switch, and leave it off until the game's page calls `runPartyArrival`. The switch needs no
migration: a key without a row in `game.server_flags` is off.

## The People's Bitcoin

Its worlds have their own list of friends and their own ignore list. With `social_friends` on for a player, both work
together with the hub:

- Hub friends are on the list of friends in the worlds, after the player's own old names there. An ended friendship
  shows within 30 s, a new one within a minute. Only the plaza removes a hub friend.
- An ignore in a world is a block in the hub, and the other way round.
- An old name is nobody's hub friend by itself. The game's page can offer to send each of them a request:
  `rt.rpc('pb.friends_move', {})` lists them, and `rt.rpc('pb.friends_move', { ask: ids })` asks up to ten. An account can
  send 50 this way, once. Shapes and errors: [contracts/social-travel.md §10.1](contracts/social-travel.md#101-old-names-become-hub-friends-pbfriends_move).

How the worlds do it: [games/pb-world.md](games/pb-world.md#blocks-of-the-hub).

## The plaza

The screens are in `apps/hub/src/social/`, and `core/shell.ts` mounts them. Text and rules are kept apart from
the page, so `apps/hub/test/social-*.test.ts` runs without a browser.

## Running it

**Order of a release:** the server with migration 0093, then the plaza, then Coop Battle with an SDK that has
`runPartyArrival`. Then the switches.

**Turning it on**, in this order. Each step can wait for days. How to send a line of SQL to the server is in
[deploy/README.md](../deploy/README.md#turning-reset-on-and-off).

```sql
UPDATE game.server_flags SET state = 'on', updated_at = now() WHERE key = 'party_coop_battle';
UPDATE game.server_flags SET state = 'on', updated_at = now() WHERE key = 'social_friends';
UPDATE game.server_flags SET state = 'on', updated_at = now() WHERE key = 'social_party';
```

Sproto Fighter's room comes last, once its page calls `runPartyArrival` and two real accounts have made the trip.
No migration has added a row for it, and an `UPDATE` of a missing row does nothing, without an error. So add it:

```sql
INSERT INTO game.server_flags (key, state) VALUES ('party_fighter', 'on')
ON CONFLICT (key) DO UPDATE SET state = 'on', updated_at = now();
```

With `'off'` in both places the same line turns it off. For those two accounts first, only the leader counts here too:

```sql
INSERT INTO game.server_flags (key, state, allowlist)
SELECT 'party_fighter', 'allowlist', array_agg(id) FROM users WHERE username IN ('first-tester', 'second_tester')
HAVING count(*) > 0
ON CONFLICT (key) DO UPDATE SET state = 'allowlist', allowlist = EXCLUDED.allowlist, updated_at = now();
```

Sproto Racer's room is switched on in the same way, with `party_racer` in place of `party_fighter`, once its page calls
`runPartyArrival`. There the leader is not enough: `racer_online` has to be on for everybody who comes along
([games/sproto-racer-online.md](games/sproto-racer-online.md#turning-it-on)). A friend it is off for cannot be taken on
the trip, and sees in the party that the game is not open to them.

Sproto Duel's room is switched on in the same way, with `party_duel` in place of `party_fighter`, once its page calls
`runPartyArrival`.

Sproto Arcade's room is switched on in the same way, with `party_arcade` in place of `party_fighter`, once its page
calls `runPartyArrival`.

The People's Bitcoin's world is switched on in the same way, with `party_peoples_bitcoin` in place of `party_fighter`, once
its page calls `runPartyArrival`.

**For a few testers first.** Everyone who should meet has to be in the list, for both `social_` switches.
For `party_coop_battle` only the leader of a party counts. Write each login name in small letters, as it is
stored. A name that does not exist is left out without an error, so look at the list afterwards:

```sql
UPDATE game.server_flags SET state = 'allowlist', updated_at = now(),
  allowlist = ARRAY(SELECT id FROM users WHERE username IN ('first-tester', 'second_tester'))
WHERE key IN ('party_coop_battle', 'social_friends', 'social_party');

SELECT f.key, f.state, u.username FROM game.server_flags f LEFT JOIN users u ON u.id = ANY (f.allowlist)
WHERE f.key IN ('party_coop_battle', 'social_friends', 'social_party') ORDER BY 1, 3;
```

**Turning it off**, parties first and friends last:

```sql
UPDATE game.server_flags SET state = 'off', updated_at = now() WHERE key = 'social_party';
UPDATE game.server_flags SET state = 'off', updated_at = now() WHERE key = 'social_friends';
```

- The server follows a switch within 10 seconds. A page that is open learns it when it is loaded again:
  until then the friends screen of an old plaza page stays, and its buttons answer that it does not work now.
  A party goes from the screen with the next beat, and the chat says "You are not in the party any more."
- An open page goes on asking. When the switch is on again, its heartbeat and its lists come back by
  themselves. A page that was loaded while the switch was off has to be loaded again.
- Friends, blocks and parties stay in the database. When it was off for more than 30 minutes, a party falls
  apart with the first member who is back: the others count as gone.
- Rooms that run go on. A page that is still on its way to one tries for 30 seconds and shows its normal menu.
- `party_coop_battle`, `party_fighter`, `party_racer`, `party_duel`, `party_arcade` and `party_peoples_bitcoin` can each go
  off alone, at any time. No new room opens and everyone plays their own run. A room that runs goes on, and whoever is on
  the way to it still gets in.

**Reports.** `social.report` writes to `game.chat_report`, where chat reports go too. Nobody is told about a
new one. Somebody has to look:

```sql
SELECT r.created_at, r.reason, r.text, a.username AS reporter, b.username AS target
FROM game.chat_report r LEFT JOIN users a ON a.id = r.reporter LEFT JOIN users b ON b.id = r.target
ORDER BY r.created_at DESC LIMIT 50;
```

**Who is online** is kept in the server's memory. After a restart everyone is offline until their next beat,
within 45 s. Parties and trips are in the database and survive.

**Nakama's own friend, status and party calls are closed** for every session, and stay closed with the
switches off: they would go around blocks and limits. `ImportSteamFriends` can not be closed that way. It
answers an error because the server has no Steam key. Whoever adds one has to close that call first.

**Tests**

| | |
| --- | --- |
| `npm test`, `npm run test:pg` | the RPCs, the rules, the locks and the races |
| `npm run test:rt` | four real accounts, real sockets and rooms, and a server that is killed during two trips |
| `npm run test:contracts` | the SDK, the mock and the samples in `contract/social.json` |
