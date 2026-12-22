# Existing story surfaces

The live hub has no story-image player, no title crawl, and no boss-intro card. There is no fight in the Club, so there is no victory slate. Story arrives as a login gate, a pixel plaza painting, HUD cards, Sprotel's talk panel, one-line patron barks, door examines, in-world signs, a Hall plaque, portal banners, and an optional sims track. Verdicts below are for those surfaces.

KEEP means leave the presentation and the words. EXTEND means a new still from this set would play at that moment, and the shipped words stay until Ken asks for a text change. REPLACE means the shipped words fight the story and a later edit should swap them. The only REPLACE is the Hall plaque's count.

Proposed lines in this file are proposals only. No file under `apps/` or `server/` is edited by this pull request.

Paths are from `main` at `70e6c89`. The dialogue, patrons, and saga doors arrived in PR #212, which is merged.

## 1. Login gate — KEEP

**What it is.** `createGate` in `apps/hub/src/login.ts`. Markup is `#login` in `apps/hub/hub/index.html`. Copy: "New game" / "Pick a name to keep your Relics and Verse on any device." and "Continue" / "Log in to pick up where you left off." A return with `#from=` skips the ready beat (`returning()`).

**On screen.** The pixel painting `login-art.png` (CSS `--art-login-art` in `apps/hub/src/core/theme.css`) beside the form. That painting is not the 3D club. It contains its own lettering. It is navigation.

**Verdict.** KEEP. Do not paste a cutscene over the gate. CS-01 plays after the plaza is up and the player walks into the bar. The stills do not use the pixel style.

**Proposed text.** None.

## 2. Loading beat and the V token — KEEP

**What it is.** The gate stays up until the first plaza frame (`gate.ready()`). The comment in `login.ts` calls the waiting mark a V token.

**Verdict.** KEEP. It is a load state. CS-14's odd slot is a later object inside the club, not this token, and the picture has no letter on it.

**Proposed text.** None.

## 3. Coarse-pointer banner — KEEP

**What it is.** `#banner` in `hub/index.html`: "Desktop only. This plaza uses a mouse and keyboard, or a controller." Shown from `shell.ts` when the pointer is coarse. CSS `#hud .banner`.

**Verdict.** KEEP. It is a device warning, not a story card.

**Proposed text.** None.

## 4. First-visit onboarding card — KEEP

**What it is.** `createHudGuide` in `apps/hub/src/guide/hud.ts`. Title "Welcome to the plaza". Three steps from `ONBOARDING_STEPS` in `onboarding.ts`: walk to a gate, win a Relic, come back and light a socket. Dismiss writes `hub:seen` (`ONBOARDING_SEEN_KEY`). An account that already holds a Relic never sees it.

**On screen.** A DOM card over the 3D plaza. No character portrait. No bar interior.

**Verdict.** KEEP. It is the plaza tutorial. The Club's first-entry still is CS-01, on the door, the first time `hub.club.visited` is unset. The two flags are different: `hub:seen` is the plaza card, `hub.club.visited` is Sprotel's first open (`content.ts`).

**Proposed text.** None. The steps are true of the plaza.

## 5. "?" explainer — KEEP

**What it is.** The help card in `hud.ts`, copy from `EXPLAINER` in `onboarding.ts`: Tickets, Verse, Relics. Rates come from the SDK (`TICKETS_PER_VERSE`, `VERSE_DAILY_CAP`).

**Verdict.** KEEP. It is the rules card. Sprotel's Verse answer in `VERSE_ANSWER` (`sprotel-lines.ts`) matches it. CS-11 is the till, not this card.

**Proposed text.** None.

## 6. Trip return card — EXTEND

**What it is.** `showTripCard` in `apps/hub/src/core/shell.ts` (around the `parseReturnGame` call). On `#from=<game>` it compares the stored trip with the fresh profile and calls `guide.showTrip`. The card lasts 12 seconds (`TRIP_MS` in `hud.ts`) and can be dismissed.

**On screen before.** The plaza, or the cabinet if the return is a cabinet game (`returnToArcade` / `ARCADE_RETURN`). **After.** The card closes and the world is as it was.

**Verdict.** EXTEND. Return stills (CS-05, CS-08, CS-09, CS-10, CS-15, CS-18, CS-20, CS-21, CS-28) would open once, before this card, then the card's shipped lines play. The card is a receipt of Tickets and Relics. It is not a caption baked into the art.

**Proposed text.** None. The card should keep reporting what the trip earned.

## 7. Living-portal finisher banners and fireworks — KEEP

**What it is.** `paintBanner` in `apps/hub/src/m3/livingPortals.ts`. When someone finishes, an 8 second banner (`FINISHER_BANNER_S`) and a 5 second firework (`FINISHER_FIREWORK_S`) use the portal colour. The banner paints a name and a line on a canvas.

**Verdict.** KEEP. It is a score toast on a ring. It is not a Club cutscene. CS-22 is the monument, seen quiet, with no banner in the picture.

**Proposed text.** None.

## 8. Hall of Champions plaque — REPLACE

**What it is.** `paintPlaque` in `apps/hub/src/realms/plaza/hallOfChampions.ts`. Closed: fill `#140c24`, stroke `#8d6bff`, the words `HALL OF CHAMPIONS` and `SEALED · OWN ALL 4 RELICS`. Open: fill `#2a2108`, stroke `#ffd21f`, the word `OPEN`. A dev build can add `DEV PLACEHOLDER` in `#ff5ab4`. The door opens when `ownsFourLights` is true (`hpos10i_core`, `genesis_shard`, `cones_tip`, `tinubu_crown`).

**On screen.** A canvas on the plaza door. The roster room behind it lists names. That list is a scoreboard of people, and it stays.

**Verdict.** REPLACE the sealed line only. The approved gate rule, and `saga-doors.ts` itself, say a locked door may clue and must not count. This plaque counts. The still CS-22 shows the door shut and does not paint either sentence.

**Proposed text.** Sealed: "SEALED · THE LIGHTS ARE NOT ALL HOME". Open: "OPEN". Drop "OWN ALL 4 RELICS" and drop "DEV PLACEHOLDER" from any story pass. Leave the roster as a list of names. Do not add a reason the lights matter. Sprotel still will not say why.

## 9. In-world signs, marquee, and belt plaque — KEEP

**What it is.** Exterior signs in `buildings.ts`: "THE BAR" (`#ffd21f`), "CLUB HPOS10I", "NASSAU" (`#2bd4ff`), "BAHAMAS" (`#ffd21f`), and a "10" on `sign-10`. Interior marquee and belt plaque in `arcade.ts`: "SPROTO ARCADE", "SPROTO FIGHTER", "PRESS E · PICK A GAME", "TIDEBREAKER BELT", "SPROTO FIGHTER · FIRST STORY FIGHT". The job board (`job-board.ts`, `bar-job-board`) is a relic chore board on the entrance wall, art in `job-art/`.

**Verdict.** KEEP as wayfinding and as the live labels of the room. They are not cutscenes. Every still in this set redraws neon and screens without those glyphs, because the pictures cannot carry type. CS-05 plays when the belt lights, and CS-07 plays on the tubes, and neither replaces the plaque or the sign.

**Proposed text.** None for the signs. If the belt plaque is ever rewritten, keep it to the relic's name and the marina, which is what `RELIC_INFO.tidebreaker_belt` already says. Do not add a speech about waking.

## 10. Sprotel's talk panel — EXTEND

**What it is.** `createSprotelTalk` in `apps/hub/src/v2/sprotel-talk.ts`. A DOM card fixed at `bottom: 84px`, width up to 560px, edge `#ffc233`, fill `#140a1cf2`, name in `#ffcf6b`, line in `#fff4e0`. Opened from the store zone in `content.ts` when the player presses E inside Sprotel's radius (2.5 m, prompt "Talk to Sprotel", `sprotel.meta.json`). Topics come from `topicsFor` in `sprotel-lines.ts`: store, Verse, cabinet, and, as progress allows, place, rumors, doors, wall, come, bye. Greetings and answers are pools. `pickLine` skips the last line. `clubAct` reads `#from=` via `parseReturnGame` (`travel.ts`), owned relics, and owned items.

**Shipped greeting pool includes** the original three (`SHIPPED_GREETINGS`): "Welcome to the Bar. What'll it be?" / "Pull up a stool. Glass is clean, mostly." / "Back again? The cabinet's warm and the taps are cold." Plus the Club banks (`EVERYDAY_GREETINGS`), among them "Evening, wizard" and "Ah, a familiar bald head."

**On screen before.** Sprotel in `wipe_glass` or `idle`, then `greet` on approach, then `talk` while the card is open (`sprotel-npc.ts`). **After.** The card closes on bye. `onVisited` writes `hub.club.visited`. `onAskedCreator` writes `hub.club.asked-creator`.

**Verdict.** EXTEND. CS-01 plays the first time the interior opens and `hub.club.visited` is unset, before the card. CS-26 plays the first time the `come` topic is available (Act 4: `quantum_cell`, all six `HATCHERY_KEYS`, or `#from=sproto-coop-battle`), before that answer. The words stay. They already hint and they do not name a maker. The "bald head" line is his joke about a regular. The art does not depend on it, because the real avatar may not be bald.

**Proposed text.** None of his shipped lines name a creator. Leave them, including the deflects in `WALL_LINES` and `COME_ALONG`. A caption under CS-01, if Ken wants one, is a proposal and is not a replacement for the greeting: "Sand on the step. He is still on the glass."

## 11. Patron barks — EXTEND

**What it is.** `buildClubPatrons` and `buildOutsidePatrons` in `apps/hub/src/realms/plaza/patrons.ts`. One-line overheads from `patronLine`, rolled in `content.ts` (`rollBark`). No combat and no blocking panel. Visibility: Awakened after the belt or `#from=sproto-fighter`; Plaza Wizard until the Four Lights; Grey Suit on `#from=peoples-bitcoin` until dismissed; Rugger on `#from=sproto` until dismissed. Little Blue, the stool, foosball, and darts are always in the club. Spots are club-local. The figures are a cylinder and a sphere in `COLORS`.

**Verdict.** EXTEND with CS-03 (stool), CS-06 (Little Blue), CS-08 (awakened), CS-09 (rugger), and CS-10 (grey suit). KEEP the lines. They are short, sometimes wrong, and they do not name a maker. "Upstairs is counting" is the office. It is not a creator. The foosball player, the darts regular, and the plaza wizard do not get their own stills, so one stool does not become the face of the room. Their lines stay.

**Proposed text.** None.

## 12. The three saga doors — EXTEND

**What it is.** `examineDoor` and `buildSagaDoors` in `saga-doors.ts`. Spots: odd slot (-7.35, 12.33), heartbeat door (-9.9, 12.15), shell (-8.8, 6.8). Locked lines are `LOCKED_HINTS`. The Hatchery has `CLOSER_HINTS` when any key is held, still with no count and no item name. Unlock lines are `UNLOCK_LINES`. The server may send `lockedHintPool` (`hub_gate.ts`); the client must not show `missing[]`. Primitives: slot `#1a1024` / `#3a2458`, door `#241820` / `#6a2040`, shell `#d8c4a0` / `#c47a3a`.

**Verdict.** EXTEND with CS-14, CS-16, CS-23, CS-24, and CS-25. KEEP the lines, including "INSERT V" and "Someone scratched a tiny letter next to the slot." Those sentences shipped with the approved banks. The pictures do not draw the letter, the words, or a count. A caption under the still can repeat the shipped examine. It is HTML, not pixels.

**Proposed text.** None. Do not add item names. Do not add "missing N".

## 13. Arcade picker — KEEP

**What it is.** `createArcadePicker` in `apps/hub/src/v2/arcade-picker.ts`, opened from `playArcade` in `content.ts`. Rows are `ARCADE_GAMES` in `config.ts`. Prompt `ARCADE_PROMPT`: "Press E · Choose Sproto Arcade, Sproto Fighter or Sproto Coop Battle". Blurbs, live: Arcade "The Long Way Home · twelve giant bosses, a rooftop chase and the code shaft"; Fighter "Story mode and online 1v1 duels"; Coop "Up to four players across thirteen stages".

**Verdict.** KEEP. The picker is how you leave. The drafts said ten bosses, and six players across twelve stages. The live blurbs match the current game pages, so they stay. CS-04, CS-14, and CS-27 are pictures of the cabinet, not replacements for the menu. No still puts those numbers on a screen.

**Proposed text.** None.

## 14. Leaderboard TV and wall boards — EXTEND the TV only

**What it is.** The bar TV at `leaderboard_tv`, and the plaza boards. Tabs in the HUD (`#bar-tabs`): HPOS10I, NOBU, Bitcoin, Sproto, Total. Sample rows can include the name Morelight when the live board is down. Painting is in `interior.ts` (`makeLeaderboardTexture`).

**Verdict.** EXTEND with CS-13, once, the first time the player stands at `leaderboard_walkup` after a Peoples Bitcoin return or after `genesis_shard` is owned. The TV in the picture is a blank glow. KEEP the live numbers and names on the real screen. Morelight is a mentioned regular (`sprotel-lines.ts` and the stool lines). He is not promoted to a barman and he is not drawn.

**Proposed text.** None.

## 15. Optional sims awakening — KEEP

**What it is.** `?net=loopback&awaken=1`. `apps/hub/src/sims/director.ts` plays `apps/hub/src/sims/script.json`, a copy of the Peoples Bitcoin awakening. Acts: loop, reverie, maze, behind, awake, free. Scene `finale` has Hollis say the voice was hers, and Dee say "The Hash remembers." The file does not contain the name Egregore. These bots are not Club patrons. Sprotel does not speak in the script.

**Verdict.** KEEP the lines and the switch. Do not add a still. A picture of Hollis in the bar would import another game's cast and would sit too close to a reveal this room is not allowed to make. The inner voice ("it was me") is not the Stay alarm and not a creator. Leave it on the debug flag.

**Proposed text.** None.

## 16. Title card, crawl, ending movie — KEEP as an absence

There is no title crawl and no ending movie. The Nassau street, the real club, and the naming of who held the minds belong to Coop-Battle. CS-26 is the bar's last useful picture: Sprotel stays, the stools are empty, the light is on. Nobody steps through a portal in this set.

**Proposed text.** None.

## 17. Sandbox realm and the Dragon Scale — KEEP

The sandbox (`apps/hub/src/realms/sandbox/`) is an empty extra realm. Dragon Scale (`#ff5a2a`) lights a socket and is not a Light. Neither is a Club story cutscene. No still.

**Proposed text.** None.

## Summary

| Surface | Verdict | Still |
| --- | --- | --- |
| Login gate and pixel art | KEEP | none |
| Loading / V token | KEEP | none |
| Coarse-pointer banner | KEEP | none |
| Onboarding card | KEEP | CS-01 is the bar door, not this card |
| "?" explainer | KEEP | none |
| Trip return card | EXTEND | the `#from=` stills |
| Finisher banners | KEEP | none |
| Hall plaque | REPLACE the sealed count | CS-22 shows the door with no words |
| Signs, marquee, belt plaque, job board | KEEP | CS-05 and CS-07 sit beside them |
| Sprotel's panel | EXTEND | CS-01, CS-26 |
| Patron barks | EXTEND | CS-03, CS-06, CS-08, CS-09, CS-10 |
| Saga door examines | EXTEND | CS-14, CS-16, CS-23, CS-24, CS-25 |
| Arcade picker | KEEP | cabinet stills do not replace it |
| Leaderboard TV | EXTEND | CS-13 |
| Sims awakening | KEEP | none |
| Title crawl / ending movie | KEEP (there is none) | CS-26 is the bar's last picture |
| Sandbox, Dragon Scale | KEEP | none |

REPLACE count: 1 (Hall plaque sealed line). EXTEND count: the story moments above. KEEP count: the gate, the cards that are rules, the signs, the picker, the sims track, and the lines that already match the themes.
