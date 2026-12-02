# Act 1 — Waking

Eight stills. The Club is the first room where a mind can sit and the alarm cannot hold. These pictures are the threshold, the failed speaker, the stool that does not reset, the cabinet that looks like furniture, the belt coming home, the small sproto who does not leave, the tubes, and one freed mind noticing the quiet. The generic wizard is in CS-01 and nowhere else.

Shared image rules live in [../STYLE_GUIDE.md](../STYLE_GUIDE.md). Each prompt below is self-contained.

---

## CS-01 — Sand on the Threshold

**ID:** CS-01
**Title:** Sand on the Threshold
**Act:** 1, waking
**Priority:** must
**Story beat:** The player walks in off the plaza with sand still on the step. Sprotel is behind the stick, polishing a glass, and he does not look up yet. This is the only still before anything else in the Club, and the only still that may show a player figure.
**Plan source:** Quest map `hub_enter_bar`, `hub_talk_sprotel`. Dialogue doc first visit. Story draft section 5a. Master document: HUB Bar is the safe house, Sprotel woke earlier, he is not the creator.

### Where it is implemented

- **Point in the game.** The club door on the plaza (`club-door` from `club()` in `buildings.ts`). Walking in calls `enterInterior` in `apps/hub/src/realms/plaza/content.ts`, hides the outdoor group, shows the interior, and runs `setClubMood(true)`. Spawn is `threshold_turn`, facing into the room. Sprotel stands on `barman_spot` (-4, 0, 11.15), default clip `wipe_glass`.
- **Trigger.** `localStorage` key `hub.club.visited` is not `1`. That flag is written the first time the talk panel opens (`onVisited` in `createSprotelTalk`, `content.ts`). Fires once per browser. A return visit does not show it. There is no fight to wait for. The plaza onboarding card (`hub:seen`) is a different flag and is not this still.
- **Hook files.** `enterInterior` and `createSprotelTalk` in `content.ts`. Sprotel's controller is `createSprotelController` in `sprotel-npc.ts`. Prompt string "Talk to Sprotel" is `extras.interact.prompt` in `sprotel.meta.json`. No still runs today.
- **Before.** The plaza at night, picket fence, gold door, warm pane `#ffb35c`. **After.** The interior, free walk. The talk card is still closed until the player presses E. The greeting is not replaced.
- **Presentation.** New full-viewport still on `#app`. HUD hidden. Not a pan and not a comic. **Duration.** Holds until click, Enter, Esc, or E. No timer. **Once.** Not replayable. **Later text** sits in HTML in the bottom 140 pixels. **New hook.**

### Image spec

- **Filename:** `cs-01-sand-on-the-threshold.png`
- **Target path:** `apps/hub/public/world/cutscenes/cs-01-sand-on-the-threshold.png`
- **Draft inbox:** `art/cutscenes/cs-01-sand-on-the-threshold.png`
- **Aspect and size:** 16:9, 1280×720, a wide desktop view of the window-sized canvas.

### Shot

The glass doors from just inside. Warm club light (`#ffd7b4` / `#503122`), gold neon tubes with no glyphs, a little sand on the threshold boards. Sprotel is the lead, behind the bar, hat on, blue quills, black jacket, white shirt, red tie, plain gold button, yellow eyes down on a glass in his left hand. He has not looked up. In the doorway, once, the generic wizard: blue-and-yellow split face, red nose, blue quills, black robe, white collar, red-and-gold tie, pointed hat, wooden staff with a blue orb, sand on the hem. He is small in the door, not the centre. No other people. A faint ripple in the air outside the glass, dying before it comes in. No face in it.

### Motif

Waking starts as coming in out of the sand. The loop is the night that looks like a real Nassau evening. The Voice is the ripple that cannot cross the door. Sprotel is already loose, and he is busy with the glass.

### ChatGPT image prompt

One picture, 16:9, 1280 by 720. Stylized 3D nightclub still in the Metaverse Hub's look: smooth textured characters, soft neon bloom, matte wood and glass, no pixel art, no ink outlines, no photoreal pores. Inside a Bahamas club the sun is off. Warm light, sky #ffd7b4, ground #503122. Blank neon tubes in gold #ffd21f and cyan #00e5ff. Glass doors onto a night plaza, a little sand on the wooden threshold. Lead figure behind the bar, upper two-thirds: a tall sproto bartender, not a human and not a robot, blue quills, blue face, yellow eyes, red nose, black jacket, white shirt, red tie, one plain gold button, a soft hat with a pompom, looking down at a clear glass in his left hand, not looking at the door. In the doorway, smaller, one generic wizard sproto and no second copy: round head split blue and yellow, red ball nose, blue quills, black robe, white collar, red tie with a gold stripe, pointed dark hat, wooden staff with a blue orb, sand on the hem, facing into the room. A faint ripple in the air outside the glass, with no face and no body, dying before it enters. Keep both faces and the glass out of the bottom 140 pixels.

Negative: no text, letters, words, numbers, digits, captions, subtitles, watermark, signature, logo, UI, HUD, speech bubbles, or writing on signs, clothes, or the glass. No photorealism. No creator, no maker, no face in the sky, no mouth on the ripple. No robot joints on either sproto. The wizard appears once, full body, in the doorway. No extra copy of him, no camera over his shoulder, no reflection of him in the glass.

### Continuity

This is the only still that may show the wizard. Later stills leave the near floor empty and do not reuse his robe, hat, staff, or split face. Sprotel's other still is CS-26, last call, with empty stools and no visitor. He does not lead anything in between.

### Later text (proposal only, not in the art)

Bottom band, one line, after the picture, not replacing his greeting: "Sand on the step. He is still on the glass."

---

## CS-02 — The Alarm Slips

**ID:** CS-02
**Title:** The Alarm Slips
**Act:** 1, waking
**Priority:** must
**Story beat:** The Voice cannot get a clean grip in the Club. Freed sprotos hear it go quiet when they sit down. Show the alarm failing, never a face.
**Plan source:** Quest map `hub_enter_bar` awakening beat. Story draft villains table, the controlling voice. Master document: the Voice cannot get a clean grip in HUB Bar.

### Where it is implemented

- **Point.** Just inside the glass, the front wall. Speakers exist high on the back wall in the collider list (`speaker` boxes). This picture uses one of those grilles, heard from the threshold, so the failure reads as the door stopping it.
- **Trigger.** The first moment `inside` is true after CS-01 has been dismissed. Once. Not on every entry.
- **Hook.** `enterInterior` and `setClubMood` in `content.ts`. No bark is attached. Sprotel is not in frame, so this does not become a third Sprotel still.
- **Before.** CS-01, or the ordinary interior if CS-01 was skipped by a save that already has `hub.club.visited` (then this still does not play either; both are first-visit). **After.** The room, stools, cabinet, walk.
- **Presentation.** Full-viewport still, HUD hidden, hold until skip. **Once.** Caption later in the bottom band. **New hook.**

### Image spec

`cs-02-the-alarm-slips.png` → `apps/hub/public/world/cutscenes/cs-02-the-alarm-slips.png`. 16:9, 1280×720.

### Shot

A cone speaker on dark wood, grille toward the room, no mouth, no dust-face, no eyes. A visible ripple comes off the grille and frays into nothing before it reaches the glass door. The door is shut. The threshold boards are empty. Warm light, gold tubes out of focus, no glyphs. Nobody standing under the speaker.

### Motif

The Voice as an alarm that fails. Waking, here, is the quiet after the ripple dies. No creator steps in to explain the quiet.

### ChatGPT image prompt

One picture, 16:9, 1280 by 720. Stylized 3D nightclub still, Metaverse Hub look: smooth surfaces, soft neon bloom, matte wood, no pixel art, no outlines, no photoreal pores. Warm interior light #ffd7b4 and #503122. A single cone speaker on a dark wood wall, metal grille, no mouth, no eyes, no face. A soft ripple in the air leaves the grille and frays apart before it reaches a glass door. The door is shut. Blank gold neon #ffd21f in the blur. The floor in front of the door is empty. Speaker in the upper two-thirds.

Negative: no text, letters, words, numbers, digits, captions, watermark, logo, UI, speech bubbles, or writing on the speaker or the door. No photorealism. No creator, no face in the ripple, no mouth, no person, no wizard, no robe, no pointed hat, no staff, no hand, shadow, silhouette, reflection, or over-the-shoulder view. No robot standing in for a sproto. The speaker is an object.

### Continuity

The ripple may appear again, thinner, in CS-08. It does not grow a face. Sprotel is absent on purpose.

### Later text

Proposal, under the art: "It doesn't hold in here."

---

## CS-03 — Same Stool, Same Night

**ID:** CS-03
**Title:** Same Stool, Same Night
**Act:** 1, waking
**Priority:** should
**Story beat:** A regular thinks the night is perfect because it does not change. The loop, said by someone who has not noticed it is a loop.
**Plan source:** Dialogue doc patron chatter, Stool Regular and Plaza Wizard. Quest map: the unawakened crowd does not ask why the same night keeps happening. `LINES.stool` and `LINES['plaza-wizard']` in `patrons.ts`.

### Where it is implemented

- **Point.** Stool spot, club-local (0.5, 7.5), radius 1.4 (`CLUB_PATRON_SPOTS.stool`). Eight stools are the collider row in front of the bar. The picture uses one sproto on one stool. The plaza wizard, who says the same kind of line out on the square, does not get a second still.
- **Trigger.** First time the player stands inside `nearPatronSpot('stool')`. Once.
- **Hook.** `rollBark` in `content.ts` calls `patronLine`. The figure today is a tan cylinder (`#c9a27a`). The still shows a finished sproto in a warm coat of that colour.
- **Before.** The bar, Sprotel off-screen. **After.** The one-line bark. The line stays.
- **Presentation.** Full-viewport still, skip, once. **New hook.**

### Image spec

`cs-03-same-stool.png` → `apps/hub/public/world/cutscenes/cs-03-same-stool.png`. 16:9, 1280×720.

### Shot

One sproto on a stool at a wooden bar, coat `#c9a27a`, blue-and-yellow face, red nose, quills, a plain glass of something amber with no label. He looks content, not afraid. Behind him the same gold tubes, the same bottles, the same night in the window, as if this pose has happened before. The nearest stool is empty. No wizard robe, no split-face hero.

### Motif

The loop as comfort. He has not woken. The Voice is not in this frame. The bar is doing its other job, which is to look like a place you would stay.

### ChatGPT image prompt

One picture, 16:9, 1280 by 720. Stylized 3D nightclub still, Metaverse Hub look, smooth textured characters, soft bloom, matte wood, no pixel art, no outlines. Warm light #ffd7b4 and #503122. One sproto on a bar stool, not a robot: round head, blue and yellow face, red nose, blue quills, a warm tan coat #c9a27a, holding a plain amber glass with no label, relaxed, looking along the bar. Blank gold neon #ffd21f and the same row of bottles repeated in the mirror-dark window, no letters. The stool closest to the camera is empty. Figure in the upper two-thirds.

Negative: no text, letters, words, numbers, digits, captions, watermark, logo, UI, speech bubbles, or labels on the glass or bottles. No player, no wizard robe, no pointed hat, no wooden staff, no hand, shadow, silhouette, or reflection of a hero. No creator and no face in the window. The sproto is a living mind, not a machine.

### Continuity

Does not include Sprotel, Little Blue, or the awakened sproto. The plaza wizard's "same night" line stays on the plaza and has no picture.

### Later text

Shipped stool line, unchanged, in the band: "Butterbeer's colder than the last loop. Or I'm just remembering the last loop."

---

## CS-04 — A Toy in the Corner

**ID:** CS-04
**Title:** A Toy in the Corner
**Act:** 1, waking
**Priority:** must
**Story beat:** The cabinet looks like furniture. It is also the door to Arcade, Fighter, and Coop. The way out was in the safe house, dressed as a toy. This is the before half of the cabinet pair.
**Plan source:** Quest map `cabinet_sproto_arcade`, `cabinet_sproto_fighter`, `cabinet_sproto_coop_battle`. Story draft: the cabinet in the corner. `ARCADE_GAMES` and `arcade_spot`.

### Where it is implemented

- **Point.** `arcade_spot` (-6.4, 0, 13.58), cabinet collider about 1.82 m tall on the back wall, screen facing the room. Walk-up is `ARCADE_WALKUP`. The Tidebreaker plinth is beside it and is a different still.
- **Trigger.** First time `atArcade` is true while `clubAct` is 1. Once. Later acts use CS-14 and CS-27 for this machine.
- **Hook.** Zone `arcade` in `content.ts`, prompt `ARCADE_PROMPT`. Pressing E opens `createArcadePicker`. The still plays before the picker, once.
- **Before.** The room. **After.** The picker, if they press E. The blurbs stay.
- **Presentation.** Full-viewport still, skip, once. **New hook.**

### Image spec

`cs-04-toy-in-the-corner.png` → `apps/hub/public/world/cutscenes/cs-04-toy-in-the-corner.png`. 16:9, 1280×720.

### Shot

One wooden cabinet, screen dark, marquee a blank glow with a pink edge `#ff3d6e` and a gold edge `#ffd21f`, no words. It sits under the back-wall art like a piece of furniture that happens to hum. A stool and the bar are at the edge of frame, unoccupied. The floor in front of the screen is empty. No hands on the buttons.

### Motif

Waking as noticing that the toy is a door. The loop is a machine that looks harmless. No Voice in the glass yet. That comes in CS-27.

### ChatGPT image prompt

One picture, 16:9, 1280 by 720. Stylized 3D nightclub still, Metaverse Hub look, soft bloom, matte wood, no pixel art, no outlines. Warm light #ffd7b4 and #503122. One arcade cabinet against a dark wood wall, about person height, screen off, marquee a blank glowing panel edged in #ff3d6e and #ffd21f, no letters, no icons. It looks like furniture. Bottles and a bar top at the side, no one there. The floor in front of the cabinet is empty. Cabinet in the upper two-thirds.

Negative: no text, letters, words, numbers, digits, captions, watermark, logo, UI, speech bubbles, or writing on the marquee or the screen. No player, no wizard, no hand on the controls, no shadow, no silhouette, no reflection of a person. No creator. No face in the dark screen.

### Continuity

Pair with CS-14, the same cabinet after the odd slot wakes. Do not show the belt, the rabbit, or a hollow reflection here.

### Later text

Proposal, under the art, not replacing the picker: "It looks like furniture."

---

## CS-05 — Mud on the Plinth

**ID:** CS-05
**Title:** Mud on the Plinth
**Act:** 1, waking
**Priority:** must
**Story beat:** The Tidebreaker Belt comes home. The first win is not just a trophy. The bar holds the evidence and does not make a speech.
**Plan source:** Quest map `hub_tidebreaker_plinth`. Relic `tidebreaker_belt`. Story draft: mud still on it. Live `RELIC_INFO`: Story World 1, Tidebreaker Marina.

### Where it is implemented

- **Point.** `BELT_PLINTH` in `arcade-layout.ts`, beside the cabinet toward the bar gate. Stone `#2a2230`. The belt mesh is in `buildArcade` (`arcade.ts`). Owned: gold plate `#e3ad3c` emissive, strap `#1f5f6b` with `#66d7e8` glow. Unowned the plate is dull `#4a4652`.
- **Trigger.** The first time `setBeltOwned(true)` runs while the player is inside. Once. A cabinet return uses `#from=sproto-fighter` and `ARCADE_RETURN`, so they are already facing the machine.
- **Hook.** `content.ts` calls `arcade.setBeltOwned(owned.has('tidebreaker_belt'))`. The live plaque has words. The still's plinth face is blank.
- **Before.** The dark trophy. **After.** The lit belt, and the trip card if this is a return. Fighter lines in `returnLines` stay on the talk panel.
- **Presentation.** Full-viewport still, skip, once. **New hook.**

### Image spec

`cs-05-mud-on-the-plinth.png` → `apps/hub/public/world/cutscenes/cs-05-mud-on-the-plinth.png`. 16:9, 1280×720.

### Shot

A short dark stone plinth. On it a small belt standing upright: dull-gold plate `#d9a43a` just starting to glow, dark strap with a cyan edge `#66d7e8`, a smear of wet mud on the stone that the room has not wiped off. No inscription. The cabinet is a blur at the left. The floor in front is empty.

### Motif

Knowledge as a thing you can set down. Waking someone in the trenches left mud in the safe house. The Voice is absent. The belt does not explain itself.

### ChatGPT image prompt

One picture, 16:9, 1280 by 720. Stylized 3D nightclub still, Metaverse Hub look, soft bloom, no pixel art, no outlines. Warm dim bar, light #ffd7b4 and #503122. A short dark stone plinth #2a2230. On it one small upright belt, gold plate #d9a43a with a soft glow, dark strap edged in cyan #66d7e8, no engraving, no letters. A smear of wet mud on the stone. A blurred arcade cabinet at the left edge. The floor in front of the plinth is empty. Plinth in the upper two-thirds.

Negative: no text, letters, words, numbers, digits, captions, watermark, logo, UI, or writing on the belt or the stone. No player, no wizard, no hand, shadow, silhouette, or reflection. No creator. No robot.

### Continuity

Not one of the four lights. CS-22 may show this socket dark on the plaza monument. The mud is marina mud, matching the live relic text, not a trench caption.

### Later text

Proposal, under the art: "Mud on the stone. He hasn't wiped it."

---

## CS-06 — Little Blue Stays

**ID:** CS-06
**Title:** Little Blue Stays
**Act:** 1, waking
**Priority:** should
**Story beat:** Someone small was going to leave, and then did not. A loop that stops at the door.
**Plan source:** Dialogue doc, Little Blue. `CLUB_PATRON_SPOTS['little-blue']` at (1.7, 1.6). Colour `#3ec6ff`.

### Where it is implemented

- **Point.** Just inside the threshold, club-local (1.7, 1.6), radius 1.3. Not Sprotel's spot.
- **Trigger.** First time the player is inside that radius. Once.
- **Hook.** `patronLine('little-blue')`. At act 1 the pool includes the line about looking like someone they fought, and the unfinished silence.
- **Before.** The door. **After.** The bark, which can be only "...".
- **Presentation.** Full-viewport still, skip, once. **New hook.**

### Image spec

`cs-06-little-blue-stays.png` → `apps/hub/public/world/cutscenes/cs-06-little-blue-stays.png`. 16:9, 1280×720.

### Shot

A very small sproto, more blue than yellow, tint `#3ec6ff` on a plain scarf, red nose, quills, standing on the threshold with one foot toward the door and the weight already back inside. The door is open a crack onto night. They are not walking out. The near floor, closer than they are, is empty.

### Motif

Waking as almost leaving and then staying. The loop breaks at the door, not in a speech.

### ChatGPT image prompt

One picture, 16:9, 1280 by 720. Stylized 3D nightclub still, Metaverse Hub look, soft bloom, no pixel art, no outlines. Warm interior #ffd7b4 and #503122, a glass door cracked onto a night street. One very small sproto, not a robot, mostly blue #3ec6ff, a little yellow on the muzzle, red nose, blue quills, a plain scarf, standing on the threshold with weight shifted back into the room, not stepping out. No one else. The floor closest to the camera is empty. Figure in the upper two-thirds.

Negative: no text, letters, words, numbers, digits, captions, watermark, logo, UI, speech bubbles. No player, no wizard robe, no pointed hat, no staff, no hand, shadow, silhouette, or reflection. No creator. No robot joints.

### Continuity

Not the awakened sproto (CS-08) and not Sprotel. Smaller, bluer, and at the door.

### Later text

Shipped line, in the band: "I was going to leave. Then I didn't."

---

## CS-07 — Tubes, Not a Name

**ID:** CS-07
**Title:** Tubes, Not a Name
**Act:** 1, waking
**Priority:** nice
**Story beat:** Sprotel says the 10 flickers for regulars. The picture cannot show a digit. It shows the tubes breathing, the way the room already hums.
**Plan source:** Everyday greeting in `EVERYDAY_GREETINGS` about the flicker. `neon_sign_slot` at (-0.4, 1.2, 13.925). The hum animation in `club-interior.ts`.

### Where it is implemented

- **Point.** Above the back bar, marker `neon_sign_slot`. The exterior "10" is a different mesh (`sign-10` in `buildings.ts`) and is not this picture.
- **Trigger.** First time the player is within about 3 m of that marker, inside. Once. Easy to skip. The line already carries the beat.
- **Hook.** No examine exists on the sign. A later overlay would measure distance to the marker group `buildClubInterior` creates.
- **Before.** The back bar. **After.** The room, unchanged. The greeting can still say the line later. The picture does not illustrate the digit.
- **Presentation.** Full-viewport still, skip, once. **New hook.**

### Image spec

`cs-07-tubes.png` → `apps/hub/public/world/cutscenes/cs-07-tubes.png`. 16:9, 1280×720.

### Shot

A cluster of glass neon tubes over a dark back bar, gold `#ffd21f` and cyan `#00e5ff`, one tube dimmer than the others as if it just flickered. The shapes are abstract loops, not characters and not a numeral. Bottles below are silhouettes with no labels. No people.

### Motif

The loop as a light that repeats. A regular would notice the flicker. A new mind just sees tubes.

### ChatGPT image prompt

One picture, 16:9, 1280 by 720. Stylized 3D nightclub still, Metaverse Hub look, soft bloom, no pixel art, no outlines. Dark wood back bar, warm light #ffd7b4 and #503122. A cluster of glass neon tubes, abstract loops only, gold #ffd21f and cyan #00e5ff, one tube dimmer than the rest, a soft flicker, no letters and no digits formed by the glass. Unlabeled bottle silhouettes below. No people. Tubes in the upper two-thirds.

Negative: no text, letters, words, numbers, digits, captions, watermark, logo, UI, or any glyph bent into the neon. No player, no person, no hand, shadow, or silhouette. No creator. No face in the tubes.

### Continuity

CS-26 may show the same tubes, steady, behind Sprotel. This one is the flicker, with nobody in it.

### Later text

The shipped greeting can sit under it, unchanged. The digit stays in the sentence, not in the glass.

---

## CS-08 — Thinner in Here

**ID:** CS-08
**Title:** Thinner in Here
**Act:** 1, waking
**Priority:** should
**Story beat:** Someone who was freed in Fighter sits down and notices the Voice is thinner. They are not preaching. They do not want to go back out yet.
**Plan source:** Dialogue doc, Awakened Sproto. `patronVisible('awakened')` is true when the belt is owned or `#from=sproto-fighter`. Spot (-2.2, 7.5). Tint `#fff4e0`.

### Where it is implemented

- **Point.** A stool left of centre, club-local (-2.2, 7.5).
- **Trigger.** The first time that patron is visible and the player is near the spot. Once.
- **Hook.** `patronVisible` and `patronLine` in `patrons.ts`, rolled from `content.ts`.
- **Before.** An empty stool. **After.** The bark. The lines stay, including "I thought I was part of the program. I'm not."
- **Presentation.** Full-viewport still, skip, once. **New hook.**

### Image spec

`cs-08-thinner-in-here.png` → `apps/hub/public/world/cutscenes/cs-08-thinner-in-here.png`. 16:9, 1280×720.

### Shot

One sproto on a stool, cream wrap `#fff4e0`, blue-and-yellow face, red nose, quills, eyes clear and a little wet, hands open on their knees. Behind them a ripple in the air is thin and broken, not a shape, not a face. They are looking at the middle of the room, not at a camera. The next stool is empty.

### Motif

Waking as remembering you are not part of the program. The Voice is present only as a failed ripple. No one explains it.

### ChatGPT image prompt

One picture, 16:9, 1280 by 720. Stylized 3D nightclub still, Metaverse Hub look, soft bloom, no pixel art, no outlines. Warm bar light #ffd7b4 and #503122. One sproto on a stool, not a robot: round head, blue and yellow face, red nose, blue quills, a plain cream wrap #fff4e0, eyes clear, hands open on the knees, looking across the room. Behind them a thin broken ripple in the air, no face, no mouth, no body. The nearest stool is empty. Figure in the upper two-thirds.

Negative: no text, letters, words, numbers, digits, captions, watermark, logo, UI, speech bubbles. No player, no wizard robe, no pointed hat, no staff, no hand of a second person, no shadow, silhouette, or reflection of a hero. No creator and no face inside the ripple. The sproto is a mind, not a machine.

### Continuity

Different stool and different clothes from CS-03. Not Little Blue. Sprotel is off-screen. The ripple is the same alarm as CS-02, weaker.

### Later text

Shipped line, unchanged: "The voice is quiet in here. Don't make me go back out yet."
