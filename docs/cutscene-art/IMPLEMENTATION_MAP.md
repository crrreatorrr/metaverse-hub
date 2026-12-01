# Implementation map

No still is wired. There is no cutscene module. Paths in the asset column are where a later change would put the PNG. The inbox for drafts is `art/cutscenes/`, which the realm-size check does not scan and which is not under `apps/hub/public/`.

All hook files below exist on `main` at `70e6c89`. PR #212 is merged, so these are not "branch-only" paths.

## Shared hook

A later client overlay, proposed and not built:

- Module: `apps/hub/src/realms/plaza/cutscene.ts` (new). Full-viewport layer on `#app`, above the canvas, HUD hidden. Caption in HTML in the bottom 140px, using the talk card colours (`#fff4e0` on `#140a1c`, edge `#ffc233`). Dismiss with click, Enter, Esc, or E. No timer.
- Call site: `createPlazaContent` in `apps/hub/src/realms/plaza/content.ts`, beside `enterInterior` (the interior warp) and beside the existing bark and examine rolls. The overlay is client-only. It does not import server gate results beyond the `unlocked` bool the client already holds.
- Once: a localStorage key per id, proposed `hub.cutscene.<id> = 1`, same pattern as `hub.club.visited` and `hub.club.asked-creator` already written in `content.ts`. Do not add the keys in this pull request. Until they exist, nothing plays.
- The world is not paused. Sprotel's card does not pause the plaza either. CS-01 is the exception in timing: it opens on the first `enterInterior` of a browser that has never set `hub.club.visited`, before `createSprotelTalk.show()`.
- Neighbours are the talk topic, the bark, or the examine already in data. Text changes are not part of the hook.

`#from=` is `parseReturnGame` in `apps/hub/src/travel.ts`. Cabinet returns (`sproto-fighter`, `sproto-arcade`, `sproto-coop-battle`) also set the arcade warp (`ARCADE_RETURN` in `arcade-layout.ts`). Ring returns land at the ring. Act is `clubAct` in `apps/hub/src/v2/sprotel-lines.ts`.

## Rows

| ID | Trigger | Hook today | Asset path (later) | Neighbour | New or re-art |
| --- | --- | --- | --- | --- | --- |
| CS-01 | First `enterInterior`, `localStorage` `hub.club.visited` is not `1` | `enterInterior` in `content.ts`. Visited is written in `createSprotelTalk` `onVisited` | `apps/hub/public/world/cutscenes/cs-01-sand-on-the-threshold.png` | First greeting from `greetingLines`, then the place topic | new |
| CS-02 | First time `inside` becomes true after CS-01 has been dismissed, same visit or the next | `enterInterior` / `setClubMood(true)` in `content.ts` | `apps/hub/public/world/cutscenes/cs-02-the-alarm-slips.png` | No bark. The quiet is the point. Sprotel does not name it | new |
| CS-03 | First time the player is inside `nearPatronSpot('stool')` | `patronLine('stool', act)` via `rollBark` in `content.ts` | `apps/hub/public/world/cutscenes/cs-03-same-stool.png` | Stool Regular lines in `patrons.ts` | new |
| CS-04 | First time `atArcade` is true and `clubAct` is 1 | `atArcade` in `arcade-layout.ts`, zone `arcade` in `content.ts` | `apps/hub/public/world/cutscenes/cs-04-toy-in-the-corner.png` | `ARCADE_PROMPT`, cabinet topic `CABINET_ANSWER` | new |
| CS-05 | `setBeltOwned(true)` the first time `tidebreaker_belt` is in the owned set while inside | `arcade.setBeltOwned` in `content.ts`, mesh in `arcade.ts` | `apps/hub/public/world/cutscenes/cs-05-mud-on-the-plinth.png` | Fighter return lines in `returnLines` | new |
| CS-06 | First time inside `nearPatronSpot('little-blue')` | `patronLine('little-blue')` | `apps/hub/public/world/cutscenes/cs-06-little-blue-stays.png` | Little Blue lines, including the quiet line at act 4 | new |
| CS-07 | First time the player is inside and looks at `neon_sign_slot` (within 3 m) | Marker `neon_sign_slot` in `CLUB_MARKERS`. No examine today | `apps/hub/public/world/cutscenes/cs-07-tubes.png` | Everyday line about the 10 flickering. The picture has no digit | new |
| CS-08 | `patronVisible('awakened')` becomes true and the player is near that spot | `patronVisible`: belt owned or `#from=sproto-fighter` | `apps/hub/public/world/cutscenes/cs-08-thinner-in-here.png` | Awakened lines in `patrons.ts` | new |
| CS-09 | `#from=sproto` and the rugger is visible, once | `patronVisible('rugger')`, outside the door | `apps/hub/public/world/cutscenes/cs-09-walked-out.png` | Rugger's one line, then dismissal | new |
| CS-10 | `#from=peoples-bitcoin` and the grey suit is visible, once | `patronVisible('grey-suit')` | `apps/hub/public/world/cutscenes/cs-10-no-grey-seats.png` | Grey suit's one line | new |
| CS-11 | First time the store topic is asked | `answerFor('store')` returns `STORE_REFUSAL` | `apps/hub/public/world/cutscenes/cs-11-till-wont-print.png` | Store refusal. No price | new |
| CS-12 | First time `tinubu_crown` is owned and the player is inside | Relic set on the profile, same path as `showRelics` | `apps/hub/public/world/cutscenes/cs-12-never-the-real-one.png` | Duel return lines in `returnLines` | new |
| CS-13 | First time at `leaderboard_walkup` after `#from=peoples-bitcoin` or with `genesis_shard` | TV marker. The live board keeps its numbers | `apps/hub/public/world/cutscenes/cs-13-the-name-that-left.png` | Stool line about Morelight. He is not drawn | new |
| CS-14 | First `examineDoor('hub_arcade_vcoin_game')` while locked, or the first frame `hub_v_coin` is owned | `examineDoor` in `saga-doors.ts`, called from `content.ts` | `apps/hub/public/world/cutscenes/cs-14-the-slot-takes-a-breath.png` | Locked hints, then Sprotel's `picky` aside | new |
| CS-15 | `#from=nobu`, or `follower === 'pet_nobu'`, first time inside | Pet follower from the profile. Nobu pet contract in `pets.json` | `apps/hub/public/world/cutscenes/cs-15-seams-in-the-floor.png` | Nobu lines in `returnLines` / pet greeting | new |
| CS-16 | First `examineDoor('hub_quantum_door')` while locked | `examineDoor`, spot (-9.9, 12.15) | `apps/hub/public/world/cutscenes/cs-16-no-handle.png` | Locked hints. Sprotel's `noHandle` aside | new |
| CS-17 | First `#from=nobu` while `cones_tip` is owned, before entering | Outside, picket fence on the club shell | `apps/hub/public/world/cutscenes/cs-17-left-at-the-fence.png` | Kennel ring, portal colour `#ff8a1f` | new |
| CS-18 | First time `hpos10i_core` is owned and the player is inside | Relic set | `apps/hub/public/world/cutscenes/cs-18-heavy-little-light.png` | HPOS10I return lines | new |
| CS-19 | First time `pb_space_goggles` is in the owned items and the player is inside | Item set. One of `HATCHERY_KEYS` | `apps/hub/public/world/cutscenes/cs-19-dont-wear-them.png` | Peoples Bitcoin return lines. Sprotel does not name the goggles | new |
| CS-20 | `#from=sproto-open-world`, once, inside, near `mural_panel` | Ring exists in `PORTALS`. The draft said it did not | `apps/hub/public/world/cutscenes/cs-20-a-wall-in-the-mural.png` | Open World lines in `returnLines` | new |
| CS-21 | `#from=sproto-racer`, once, inside | Ring exists in `PORTALS`, place The Paddock | `apps/hub/public/world/cutscenes/cs-21-not-from-one-lap.png` | Racer lines in `returnLines` | new |
| CS-22 | First time `ownsFourLights` is true and the player is in the plaza near the hall door | `ownsFourLights` in `relics.ts`, plaque in `hallOfChampions.ts` | `apps/hub/public/world/cutscenes/cs-22-the-lights-agree.png` | `FOUR_LIGHTS_LINES`. Plaque text is a separate proposal | new |
| CS-23 | First `examineDoor('hub_hatchery')` while not open | `examineDoor`. Closer hints if any key is held | `apps/hub/public/world/cutscenes/cs-23-warm-shell.png` | Locked or closer hint. No count | new |
| CS-24 | First `examineDoor('hub_hatchery')` when `unlocked` is true | `UNLOCK_LINES.hub_hatchery` | `apps/hub/public/world/cutscenes/cs-24-wet-horizon.png` | Unlock line. Sprotel's `nest` aside | new |
| CS-25 | First `examineDoor('hub_quantum_door')` when `unlocked` is true (`quantum_cell` owned) | `UNLOCK_LINES.hub_quantum_door` | `apps/hub/public/world/cutscenes/cs-25-the-door-listens.png` | Unlock line. Sprotel's `sings` aside. Nobu is not in the frame | new |
| CS-26 | First time `topicsFor` includes `come` and the player opens the talk panel | `clubAct` returns 4. Topic `come` | `apps/hub/public/world/cutscenes/cs-26-the-light-stays-on.png` | `COME_ALONG`. He refuses to go | new |
| CS-27 | First time the player opens the arcade picker while `clubAct` is 4, before the row is chosen | `playArcade` / `createArcadePicker` | `apps/hub/public/world/cutscenes/cs-27-shadows-in-the-glass.png` | Coop row. The blurb stays the live one | new |
| CS-28 | `#from=sproto-coop-battle` and `marina_anchor` owned, first time inside | Cabinet return warp, then the relic | `apps/hub/public/world/cutscenes/cs-28-an-anchor-on-the-bar.png` | Coop return lines in `returnLines` | new |

## Not hooked

A white rabbit has no mesh. CS-14 draws one small rabbit beside the slot because the plan says the player alone can see it, and Sprotel is not in that frame. There is no `npc_rabbit` to attach the still to. The Printer is the register in CS-11, not a character. The six Hatchery keys are not laid out as a labeled shelf. The shell stills carry that door without a count. Dragon Scale, the sandbox, and the sims finale have no rows. The Egregore has no row.
