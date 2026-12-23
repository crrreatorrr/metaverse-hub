# Friends, parties and travelling together

How to use it. The exact rules, answers and limits are in [contracts/social-travel.md](contracts/social-travel.md).

Everything here is switched off until the owner turns on three rows in `game.server_flags`. With a switch
off, its RPCs answer `unsupported`, a game's page finds no party, and the plaza shows no button for it.

| Switch | Opens |
| --- | --- |
| `social_friends` | friends, blocks, settings and who is online |
| `social_party` | parties and trips |
| `party_coop_battle` | one shared Coop Battle room for a party. Off: everyone plays their own run |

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
| `none` | its normal menu: nobody travelled here |
| `solo` | its normal play: this game has no shared room |
| `joined` | the lobby that `join` opened |
| `failed` | its normal menu, with its own words for `code`. Never the code itself |

- The page learns its room from the hub. A page address never says anything about a party.
- A game without a shared room needs only `social.start()`. Its players still travel together.
- `social.onParty` tells an open game page that the party goes somewhere else. "Go" calls `hub.exit()`,
  "Stay here" calls `social.party.stay(travelId)`.
- `runPartyArrival` always ends: after 30 s without a room, and after 60 s in `join`. In a room that starts
  its match, `join` should return when the player is in the lobby, not when the match begins.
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

Give the adapter its own switch, and leave it off until the game's page calls `runPartyArrival`.

## The plaza

The screens are in `apps/hub/src/social/`, and `core/shell.ts` mounts them. Text and rules are kept apart from
the page, so `apps/hub/test/social-*.test.ts` runs without a browser.

## Running it

**Order of a release:** the server with migration 0093, then the plaza, then Coop Battle with an SDK that has
`runPartyArrival`. Then `party_coop_battle`, `social_friends` and `social_party`, in this order. To go back,
turn a switch off. Friends and parties stay in the database, running rooms go on, and a page that is still
on its way to a room shows its normal menu.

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
