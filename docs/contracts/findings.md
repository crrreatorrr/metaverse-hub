# Findings and where they went

Two reviewers read each draft before the contracts were agreed: one tried to break it (`attack`), one compared it with the code (`fit`). This is every finding and where it was applied. A number with § is a section of that area's page.


## Signing in, reset and import

Page: [sign-in-import.md](sign-in-import.md)

| Finding | What was wrong | Where it went |
|---|---|---|
| sign-in-attack-1 | Old access tokens and sockets could still mint logins after a reset | §4.2 step 4, §4.3, §4.4, §4.5 |
| sign-in-attack-2 | Reset order left a window for old password and devices | §4.2 |
| sign-in-attack-3 | Whole-second cutoff let a same-second login through | §4.3 |
| sign-in-attack-4 | Passwords over 72 bytes lock the account | §4.7, §7; no stored password needed: §4.1 |
| sign-in-attack-5 | An attacker could use up the owner's reset mails | §4.6, §8 `account_reset_request` |
| sign-in-attack-6 | Sign-out did not reliably end an open game tab | §3.2, §3.6 |
| sign-in-attack-7 | A refused purchase stayed queued and could happen later | §3.4 |
| sign-in-attack-8 | A made-up state made the game throw away a good ticket | §2.4, §10 |
| sign-in-attack-9 | A ticket link on another game's page counted as verified | §2.3; Arcade: §2.4 |
| sign-in-attack-10 | Default hub address made every plaza entry look foreign | §2.3 |
| sign-in-attack-11 | Import could be recorded although a merge dropped it | §5.1, §5.3 steps 1 and 5 |
| sign-in-attack-12 | An import too large for the cloud save | §5.1, §5.3 step 2 |
| sign-in-attack-13 | Waiting rewards refused by the session cap were lost | §3.4, only for `tickets.earn`: the server stores a `session.event` refusal under its key |
| sign-in-attack-14 | The mail worker's HTTP key could leak and work from outside | §4.8 |
| sign-in-attack-15 | An old ticket or state was saved with the address | §2.2 step 1 |
| sign-in-attack-16 | A server rollback brings old refresh tokens back | §11.2 |
| sign-in-fit-1 | Hub host was not defined for the default hub address | §2.3, §12 |
| sign-in-fit-2 | Server could not tell sign-out from a session closed otherwise | §3.1, §3.2, §8 `games_signed_out_at` |
| sign-in-fit-3 | Sockets and access tokens from before a reset kept working | §4.2 step 4, §4.4, §4.5 |
| sign-in-fit-4 | Password changed before old logins were cut off | §4.2 |
| sign-in-fit-5 | Refresh tokens could not be decoded without the padding argument | §4.4 rule 4, §7 typings, §12 |
| sign-in-fit-6 | No rule for a ticket or a cancel without a record | §2.4 |
| sign-in-fit-7 | Arcade's own redirect hid the real referrer | §2.4 |
| sign-in-fit-8 | Import could run against an account copy that was never read | §5.1, §5.3 |
| sign-in-fit-9 | The worker's heartbeat row did not exist | §4.9, §8 `account_mail_claim` |
| sign-in-fit-10 | A capital letter or space in the identifier found no account | §7 |
| sign-in-fit-11 | Waiting rewards were lost at the session cap | §3.4, as sign-in-attack-13 |
| sign-in-fit-12 | "Not mine" was stored for the whole account | §5.2, §5.4, §7, §8 `progress_import` |
| sign-in-fit-13 | Where the mail worker runs and how it calls was open | §4.8 |
| sign-in-fit-14 | The session timer trusted the player's clock | §3.3 |

## Items and rewards

Page: [items-rewards.md](items-rewards.md)

| Finding | What was wrong | Where it went |
|---|---|---|
| items-attack-1 | 20 s minimum session refused goals finished before the release | §4.2, §5.3, §13 |
| items-attack-2 | Rollback loses People's Bitcoin pets when old rules are `verified` | §4.1, §11, §13 |
| items-attack-3 | Gate change would open the Hatchery door in this release | §7, §13 |
| items-attack-4 | God Mode exclusion fails on saved progress; wrong Duel trigger | §5.1, §5.2, §12 |
| items-attack-5 | Losing player can deny the winner a verified item | §5.4, §12, §13 |
| items-attack-6 | Allowed new ids one short: `hpos_skin_nobu` for Coin owners | §3.2, §13 |
| items-attack-7 | Mature rows not listed; others could see a mature Gavel | §2.5, §5.1 |
| items-attack-8 | One huge `seq` locks a loadout row for good | §9.2, §12 |
| items-attack-9 | Revoked item returns through pending row or a race | §3.3, §12, §13 |
| items-fit-1 | Minimum session cancels catch-up; refused rows pile up in outbox | §4.2, §5.3, §13 |
| items-fit-2 | Hub rollback after the migration was wrongly called safe | §4.1, §11, §13 |
| items-fit-3 | Hatchery opens too early; three `HATCHERY_KEYS` uses missed | §7, §13 |
| items-fit-4 | No list of mature rows, no rule where it applies | §2.5 |
| items-fit-5 | Duelist title could never show in a game lobby | §6.3, §13 |
| items-fit-6 | Catalog only as migration text: a frozen asset list | §2.2, §2.3, §2.4 |
| items-fit-7 | Uses of existing looks and pets undefined; hub pet stored twice | §6.2, §9.2, Appendix A |
| items-fit-8 | `reportGoal` cannot know about God Mode; Duel trigger wrong | §5.1, §5.2, §10 |
| items-fit-9 | Ticket-cap answer drops `granted_items` before it reaches the game | §4.4, §4.6, §13 |
| items-fit-10 | Contract contradicted itself on which owned ids may be new | §3.2, §13 |
| items-fit-11 | `HubGate.checkGate` was wrongly called dead code | §7 |
| items-fit-12 | Gavel catch-up hook lacked session id, event and data | §5.4, §13 |

## Friends, parties and travel

Page: [social-travel.md](social-travel.md)

| Finding | What was wrong | Where it went |
|---|---|---|
| social-attack-1 | A kick, leave or block kept the travel seat | §5.5, §6.3, §6.5, §7, §13 |
| social-attack-2 | Automatic travel could end a running game and lose its reward | §5.6, §6.4 |
| social-attack-3 | Seat check, session and seat binding were three separate steps | §6.4, §6.5 |
| social-attack-4 | Closing a trip stranded players whose room still ran | §5.5, §5.6, §7 |
| social-attack-5 | One member whose page died ended the trip for everyone | §5.6, §5.7, §6.6 |
| social-attack-6 | A Racer party room started too early or never | §7 |
| social-attack-7 | One member could take every Coop Battle place | §7.1 |
| social-attack-8 | Closed game sessions could still read friends and report presence | §4, §5.3 |
| social-attack-9 | A game page could delete a whole friends list | §4.1, §4.2 |
| social-attack-10 | Received requests could fill a limit and lock a player out | §4.2, §8 |
| social-attack-11 | A blocked person could tell that they were blocked | §5.1, §6.1, §6.3 |
| social-attack-12 | Invite links went against two agreed decisions | §5.2, §13, §15 |
| social-attack-13 | Limits were racy and lost on a restart | §6.3, §8 |
| social-attack-14 | Direct chat rules were checked only when joining | §3.1, §9 |
| social-attack-15 | Free text could reach other pages through an arrival code | §5.6, §6.1, §8 |
| social-attack-16 | Two people swapping parties could deadlock | §6.2, §6.3 |
| social-attack-17 | After an outage everyone looked away and was dropped | §5.4, §14 |
| social-attack-18 | The clean-up could delete parties in use | §6.7 |
| social-attack-19 | The heartbeat load was understated | §5.3, §12 |
| social-attack-20 | Leaving Coop Battle blocked the next join for some seconds | §3.2, §8 |
| social-fit-1 | Seats outlived the place in the party | §5.5, §6.3, §7 |
| social-fit-2 | Closing a trip did not say what happens to its room | §5.5, §5.6 |
| social-fit-3 | Travel could close a game in use on another screen | §5.6, §6.4 |
| social-fit-4 | Portal entry and seat binding were not one transaction | §6.4 |
| social-fit-5 | Rooms of the other games did not match their code | §7 |
| social-fit-6 | A trip that fell below the minimum had no rule | §5.5, §5.7, §6.1, §6.3 |
| social-fit-7 | A trip could not be declined from a game page | §4.1, §5.6 |
| social-fit-8 | Coop Battle checked no roster and gave places per device | §7.1 |
| social-fit-9 | A Fighter reload during the match loses it | §5.7, §7 |
| social-fit-10 | A quick reload in the Duel lobby was refused | §7 |
| social-fit-11 | Nakama ignores requests to a blocker without an error | §5.1, §6.1, §9 |
| social-fit-12 | Nakama's own user lookup stayed open to everyone | §1, §9 |
| social-fit-13 | Removals and declines told the other person, with raw names | §1, §3.1, §9 |
| social-fit-14 | An old game tab kept overwriting where someone is | §4, §5.3 |
| social-fit-15 | Parties fell apart in games still on SDK 0.16.1 | §5.4, §8, §12 |
| social-fit-16 | A second mock was planned that skipped the real SDK | §11 |
| social-fit-17 | `socialFromSdk` had no way to call an RPC | §3 |
| social-fit-18 | Types lacked the leader's instance, the shard and blocked | §3.1, §4.4, §5.4 |
| social-fit-19 | Invites and direct messages offered everyone, against the decision | §4.1, §6.1 |
| social-fit-20 | The request limit also stopped accepting requests | §4.2, §8, §10 |
| social-fit-21 | Moving between two parties took only one lock | §6.2, §6.3 |
| social-fit-22 | A failed room creation blocked the retries | §3.2, §5.6, §6.6 |
| social-fit-23 | One page with an old version closed the trip | §5.5, §5.6, §5.7 |
| social-fit-24 | The clean-up rule named no table and could delete live rows | §6.7 |
| social-fit-25 | A mistaken kick could not be undone | §4.4, §6.3 |
| social-fit-26 | Every heartbeat read the database, also for players without a party | §5.3, §12 |

## Registry, SDK and touch

Page: [registry-sdk-touch.md](registry-sdk-touch.md)

| Finding | What was wrong | Where it went |
|---|---|---|
| platform-attack-1 | Using isKnown for sessions would reopen Sproto Shooter and its Dragon Scale | In `hub-registry`: `hasSessions` in server/modules/src/game_registry.ts, refusal tests kept; contract §1.1 |
| platform-attack-2 | Later migrations with rows for a new game run before GameRef.sync | In `hub-registry`: docs/CONTRACTS.md §4 "In the database"; contract §1.3 |
| platform-attack-3 | "New games need no migration" is false for one with a Relic | In `hub-registry`: docs/CONTRACTS.md §4 step 4, server/test/unit/game_registry.test.ts; contract §1.3 |
| platform-attack-4 | New temporary refusal codes make a 0.16.1 copy delete queued rewards | §4.2, §4.3, §10 |
| platform-attack-5 | HubFeatures.list has no user, so allowlist and percent flags fail | §3.1 |
| platform-attack-6 | A finger that vanishes silently leaves a button or stick stuck | In `hub-touch`: packages/hub-sdk/src/touch/pointers.ts, test/touch.test.ts; contract §8.2 |
| platform-attack-7 | One failed profile.get hides every feature for the whole visit | §3.2 |
| platform-attack-8 | Migration 0090 cannot run twice and does not name its foreign keys | In `hub-registry`: server/modules/src/games/hub_game_ref.ts, server/test/pg/game_ref.test.ts; contract §1.3 |
| platform-fit-1 | Same as attack-1; also "retired" wrongly said to open no session | In `hub-registry`: game_registry.ts, registry/games.schema.json; contract §1.1 |
| platform-fit-2 | Touch promises do not cover silent capture loss or a removed element | In `hub-touch`: packages/hub-sdk/src/touch/pointers.ts (window listeners); contract §8.2 |
| platform-fit-3 | First registry PR carried too much and waited on the owner | §11, in another form: features, mock and vendor command are out of the registry PR. Migration 0090 stays in it, because its foreign keys are NOT VALID and need no timing check |
| platform-fit-4 | Foreign key names, replay safety, board table in the seed check | In `hub-registry`: server/modules/src/games/hub_game_ref.ts. POST_PB_TABLES not changed: `board_ref` has no game_id column; contract §1.3 |
| platform-fit-5 | Same as attack-4: rewards can be lost in the shared outbox | §4.2, §4.3, §10 |
| platform-fit-6 | Same as attack-5: the feature list must be per user | §3.1 |
| platform-fit-7 | Samples ran on typed-in SQL answers; mock types and `given` undefined | §5, §6 (Postgres rig, `given` keys); types in packages/hub-sdk/src/mock/types.ts |
| platform-fit-8 | The test "online game has a HubGames handler" fails on today's games | In `hub-registry`: server/test/unit/game_registry.test.ts compares match and RPC ids with InitModule; contract §1.2 |
| platform-fit-9 | Coop resume RPC was wrong: it is `coop.resume` | In `hub-registry`: registry/games.json |
| platform-fit-10 | Same as attack-3, plus RELIC_IDS, RELIC_ORDER and the hub_match query | In `hub-registry`: docs/CONTRACTS.md §4 step 4, server/test/unit/game_registry.test.ts; contract §1.3 |
| platform-fit-11 | Generated modules too loosely typed; wallet label and server trust missing | In `hub-registry`: apps/hub/src/registry.gen.ts, server/modules/src/game_registry.gen.ts |
| platform-fit-12 | Not said what happens when GameRef.sync fails | In `hub-registry`: server/modules/src/games/hub_game_ref.ts logs and throws; contract §1.3 |
| platform-fit-13 | One order and one blurb cannot reproduce today's menu and picker | In `hub-registry`: `menu.order` and `menu.cabinetBlurb` in registry/games.json, apps/hub/test/registry.test.ts |
| platform-fit-15 | graphicsHint removes `g`, so a reload loses the Low setting | §8.3. Not applied there: `hub-touch` has no `graphicsHint`, and the plaza never sends `g=low` |
| platform-fit-16 | holdButton had no way to accept the mouse | In `hub-touch`: packages/hub-sdk/src/touch/buttons.ts; contract §8.2 |
| platform-fit-17 | Re-vendoring Fighter leaves the old SDK source, which later downgrades it | §7.1 step 4 |
| platform-fit-18 | Wrong facts: `t` first, Bar tabs as score boards, missed lists | `t` anywhere: 8.4. Tabs and lists applied by `hub-registry`: `menu.boardTab`, server/modules/src/leaderboard.ts, docs/CONTRACTS.md §4 |

## Second round: the agreed contracts against the server code

Four reviewers who had not written the contracts then checked them against the server, with the SQL on a real Postgres and the log-in, friends and travel rules on a real Nakama 3.41. They found 2 blockers, 17 important and 21 minor points. All are applied.

| Finding | What was wrong | Where it went |
|---|---|---|
| review-identity-1 | **Blocker.** A stolen session could unlink the email, then claim the account as a guest's | sign-in §4.4, §4.5 |
| review-identity-2 | **Blocker.** A login made while `recovery.redeem` was halfway survived a reset | sign-in §4.4, §8 |
| review-identity-3 | A guest named like the victim's email could receive the reset mail | sign-in §8 |
| review-identity-4 | Nakama's logout misses a token made in the same second | sign-in §4.2 |
| review-identity-5 to 8 | Mail limit after an outage; a second mail with a dead link; a new session called `signed_out`; a lost answer that looked like a failed reset | sign-in §3.2, §4.2, §4.6, §8 |
| review-items-1 | A revoke that ran before the goal blocked nothing | items §3.3 |
| review-items-2 | Nothing showed worn items to other players | items §6.4 |
| review-items-3 | `loadout.equip` named 18+ items to an account that had not said yes | items §2.5, §9.2 |
| review-items-4 | The plaza shows 18+ pets and Relics to everyone. Kept as today, and now said plainly | items §2.5, §16: the owner decides |
| review-items-5 to 10 | Generator rule for pets; boot order; two tabs equipping; the Gavel catch-up; the default pet; the server key | items §2.2, §2.4, §4.7, §5.4, §6.3, §12 |
| review-social-1 | A missing `confirm` closed a running game | social §6.4 |
| review-social-2 | A `joined` seat survived a kick and a block | social §5.5, §5.6, §6.3, §7.1 |
| review-social-3 | A run of over 30 minutes on SDK 0.16.1 could be closed without a click | social §5.6, §6.4, §8 |
| review-social-4 | Nakama never calls the JavaScript hook for friends of friends | social §9, §14 |
| review-social-5 | A blocked person could tell | social §5.1, §9 |
| review-social-6 to 9 | Resumed Coop rooms without a roster; the clean-up without a lock; the leader past the Racer roster; who leads when a leader leaves | social §5.4, §6.7, §7, §7.1 |
| review-platform-1 | Another site's ticket still logged the player in when its link was written unusually | `ticket.ts`, `live.ts`; sign-in §2.3 |
| review-platform-2 to 4 | Two new tables would fail `test:dup`; two sessions sent to the same line; `hub-inventory` could not start when the map said | [phase-2-files.md](phase-2-files.md) |
| review-platform-5, 6 | The mock's exchange and score answers differed from the hub's | `mock/core.ts`, `contract/core.json` |
| review-platform-7 to 13 | Tickets in the mock; missing files and tests in the map; a new required member on a mock type | `mock/hub.ts`, `realtime/mock.ts`, [phase-2-files.md](phase-2-files.md) |
