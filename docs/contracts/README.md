# Contracts for the sproto metaverse

What the plaza, the nine games and the server agree on for accounts, items, friends and phones. Agreed on 2026-12-23, before anything of it was built.

| Page | About | Built by |
|---|---|---|
| [registry-sdk-touch.md](registry-sdk-touch.md) | the game list, SDK 0.17.0, feature names, the shared outbox, the mock, samples, touch and phones | `hub-registry`, `hub-touch` |
| [sign-in-import.md](sign-in-import.md) | signing in from a game, sign-out, password reset, importing device progress, the 18+ answer | `hub-identity` |
| [items-rewards.md](items-rewards.md) | items that work in several games, how they are earned, what is worn | `hub-inventory` |
| [social-travel.md](social-travel.md) | friends, blocking, presence, parties, travelling together | `hub-social` |
| [ghosts.md](ghosts.md) | racing the ghost of a friend or of one of the best, in HPOS10I and NOBU | `ghost-hub` |
| [result-checks.md](result-checks.md) | online matches that the hub plays again: the queue, the worker's two calls, what a confirmed match gives | |
| [phase-2-files.md](phase-2-files.md) | who owns which file, migration numbers, the order of merging | all |
| [findings.md](findings.md) | each finding of the draft review and what became of it | |

## Status

- **Built:** the documents, the SDK's optional members and types, one mock hub, and the features list in `profile.get`. Accounts, sign-out, password reset, import and the 18+ answer on the server and in the plaza ([sign-in-import.md](sign-in-import.md), migration 0091). Items, how they are earned and what is worn ([items-rewards.md](items-rewards.md)). SDK 0.17.0 has all of it; what a game does to take it is in [sdk-0.17.0-upgrade.md](../sdk-0.17.0-upgrade.md).
- **Not built:** a feature that `profile.get` does not name in `features`. The SDK members for it do nothing until its area has merged. With this release that is friends and parties ([social-travel.md](social-travel.md)).
- **When a page and merged server code disagree,** the code wins. Fix the page in the same pull request.

## Rules that hold in every area

1. **Old games keep working.** All nine games are on SDK 0.16.1 or older. New SDK members are optional, new answer fields are extra, and a new feature is found by its name in `features`, never by a version.
2. **The server decides.** A player id, a game or a session in a request body is ignored. They come from the login.
3. **The People's Bitcoin's Tickets come only from the hub's own server.** No browser, SDK or mock can make them.
4. **Refusals are `{ error, message }`.** New reasons to try again later reuse `rate_limited`, `too_soon` or `maintenance`. An older SDK deletes a waiting reward when it sees a code it does not know.
5. **Nothing personal is in an address:** no party, room, name or player id.
6. **Nothing is switched on by a deploy.** Password reset, the 18+ check at the portal, friends and parties each have a server flag that starts off.

## Building a game against the mock

A game needs no server for its hub tests:

```ts
import { createHubSdk } from '@metaverse/hub-sdk/core';
import { createMockHub } from '@metaverse/hub-sdk/mock';

const hub = createMockHub();
// The plaza opens the game: a page with a one-time ticket in its address.
const page = hub.page('sproto-arcade', { hash: await hub.enter('sproto-arcade') });
const sdk = createHubSdk(page.env); // the real SDK, on a fake server
await sdk.init('sproto-arcade');
```

[registry-sdk-touch.md §5](registry-sdk-touch.md#5-the-contract-mock) has the whole interface. [`packages/hub-sdk/examples/sample-game`](../../packages/hub-sdk/examples/sample-game) is a small game that uses every part of it, with its test. Never put the mock into a game's own bundle.
