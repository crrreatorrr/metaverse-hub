# Act 3 — Pieces of the escape

Eight stills. Nobu finds a seam. A door has no handle. A cone stays outside. A core and a pair of goggles come home. The mural remembers a wall. A car outside the glass does not belong to one time of day. Four lights agree, and the hall stays shut in the picture.

Shared image rules live in [../STYLE_GUIDE.md](../STYLE_GUIDE.md). Each prompt below is self-contained.

The live plaza already has rings for Sproutvale and The Paddock (`PORTALS` in `config.ts`). The drafts said those games were rumors only. These stills follow the rings: they can fire on `#from=sproto-open-world` and `#from=sproto-racer`.

---

## CS-15 — Seams in the Floor

**ID:** CS-15
**Title:** Seams in the Floor
**Act:** 3, escape pieces
**Priority:** must
**Story beat:** Nobu is a mechanical dog and he is welcome. He finds seams a person walks past. Sprotel likes the dog and is not in this picture.
**Plan source:** Quest map `portal_nobu`. Pet `pet_nobu` in `pets.json`. Story draft: a dog can find seams. He is genuinely mechanical.

### Where it is implemented

- **Point.** The open floor of the club, not on a stool. The pet contract puts a follower 0.9 m behind and 0.6 m to the side of an avatar. This still has no avatar, so Nobu is alone, nose to a seam in the boards.
- **Trigger.** The first time the player is inside with `#from=nobu` or with `follower === 'pet_nobu'`. Once.
- **Hook.** The profile's equipped pet, already read in `content.ts`. Nobu's spark colour is `#ffd23f`. Body is the NOBU game model: white and silver, blue bandana, blank coin tag, cape, cone charm. Height about 0.72 m.
- **Before.** The floor. **After.** Sprotel's Nobu lines if they talk to him. The lines stay. He does not inspect what the dog brought.
- **Presentation.** Full-viewport still, skip, once. **New hook.**

### Image spec

`cs-15-seams-in-the-floor.png` → `apps/hub/public/world/cutscenes/cs-15-seams-in-the-floor.png`. 16:9, 1280×720.

### Shot

A small metal dog, white and silver panels, visible joints, a blue bandana, a cape, a blank disc on the collar, a tiny cone charm. Nose down on a hairline crack in the wood floor that glows a faint warm gold `#ffd23f`, not a rune. He is a machine. He is not a sproto. The crack does not form a letter. The near floor is empty.

### Motif

A helper who is actually mechanical, set against minds who are not. The seam is the way out, still closed. The Voice is not in this frame.

### ChatGPT image prompt

One picture, 16:9, 1280 by 720. Stylized 3D nightclub floor, Metaverse Hub look, soft bloom, no pixel art, no outlines. Warm light #ffd7b4 and #503122. One small mechanical dog, white and silver metal panels, visible joints, blue bandana, a short cape, a blank round tag, a tiny cone charm, nose down at a thin crack in the wooden floor. The crack glows a faint gold #ffd23f and does not form a mark. No people. The floor closest to the camera is empty. Dog in the upper two-thirds.

Negative: no text, letters, words, numbers, digits, captions, watermark, logo, UI, or writing on the tag. No player, no wizard, no sproto, no quills, no red nose on the dog, no hand, shadow, silhouette, or reflection of a person. No creator. The dog is a machine. Do not give him fur that hides the metal.

### Continuity

The cone he hates is CS-17, outside, and he is not in that picture. The heartbeat door is CS-16. Do not show both the dog and the door in one frame.

### Later text

Proposal, under the art, not a new Sprotel speech: "The floor has a seam. The dog found it."

---

## CS-16 — No Handle

**ID:** CS-16
**Title:** No Handle
**Act:** 3, escape pieces
**Priority:** must
**Story beat:** The Quantum Door has no handle and no keyhole. The slot is a heartbeat. Somewhere far off, a dog barks. This is the before half of the door pair. Nobu is not in the frame. The bark is a ripple, not a mouth.
**Plan source:** Quest map `hub_quantum_door`. `LOCKED_HINTS.hub_quantum_door`. Spot (-9.9, 12.15). Stand-in colour `#241820` / `#6a2040`.

### Where it is implemented

- **Point.** Back wall, clear of the scenery EXIT door, anchor `saga-anchor-hub_quantum_door`.
- **Trigger.** The first `examineDoor('hub_quantum_door')` while locked. Once.
- **Hook.** `examineDoor` in `saga-doors.ts`. Sprotel's aside `noHandle` is the neighbour if they ask him. He is not drawn.
- **Before.** A dark panel. **After.** The locked hint. CS-25 is the same door after `quantum_cell` opens it.
- **Presentation.** Full-viewport still, skip, once. **New hook.**

### Image spec

`cs-16-no-handle.png` → `apps/hub/public/world/cutscenes/cs-16-no-handle.png`. 16:9, 1280×720.

### Shot

A door-sized panel in the wood wall, dark `#241820`, a dull red glow `#6a2040` in a slot shaped like a heartbeat line, not a heart symbol with a cartoon face, just a notch. No handle, no keyhole. From somewhere past the wall a thin ripple in the air, like a bark that never becomes a sound you could spell. The floor in front is empty.

### Motif

A door that listens, and is not listening yet. The far bark is Nobu's world without putting Nobu in the shot. The Voice is not this ripple. This one is a dog, and it also has no mouth in frame.

### ChatGPT image prompt

One picture, 16:9, 1280 by 720. Stylized 3D nightclub wall, Metaverse Hub look, soft bloom, no pixel art, no outlines. Warm light #ffd7b4 and #503122. A tall dark panel set in wood, colour #241820, no handle, no keyhole. In the middle a narrow notch that rises and falls like a pulse, glowing dull red #6a2040, not a symbol and not a face. A faint ripple in the air to one side, no body, no mouth. The floor in front of the panel is empty. Panel in the upper two-thirds.

Negative: no text, letters, words, numbers, digits, captions, watermark, logo, UI, or a heart icon with a face. No player, no dog, no person, no hand, shadow, silhouette, or reflection. No creator and no face in the ripple.

### Continuity

Pair with CS-25. Nobu's still is CS-15. Do not combine them.

### Later text

Shipped line, unchanged: "No handle. No keyhole. Just a slot shaped like a heartbeat."

---

## CS-17 — Left at the Fence

**ID:** CS-17
**Title:** Left at the Fence
**Act:** 3, escape pieces
**Priority:** should
**Story beat:** Sprotel hates the cones and will not explain why. A cone does not get a stool. It stays outside the picket fence.
**Plan source:** Story draft, Evil Cone and the cone line. Kennel ring colour `#ff8a1f`. Relic Cone's Tip is a light, not this still. This still is the thing that was refused at the door.

### Where it is implemented

- **Point.** The picket fence on the club exterior (`picket-fence` in `buildings.ts`), colours `#e5262b`, `#ffd21f`, `#1f4fd1` as paint, not as letters. The Kennel ring is elsewhere on the plaza. This picture is the fence by the club.
- **Trigger.** The first `#from=nobu` after `cones_tip` is owned, before the player goes inside. Once. CS-15 can play on the same return, inside. This one plays outside, first.
- **Hook.** The return hash is already parsed in `content.ts` (`returnGame`). There is no cone mesh today. The still is new.
- **Before.** The plaza at night. **After.** The fence, then the door. The trip card can follow.
- **Presentation.** Full-viewport still, skip, once. **New hook.**

### Image spec

`cs-17-left-at-the-fence.png` → `apps/hub/public/world/cutscenes/cs-17-left-at-the-fence.png`. 16:9, 1280×720.

### Shot

A single orange cone `#ff8a1f`, mean and slightly crumpled, sitting on the plaza side of a picket fence. The pickets are red, gold, and blue paint with no glyphs. The club door beyond the fence is a warm pane `#ffb35c` and it is shut. The cone does not touch the gate. No dog. The near paving is empty.

### Motif

A pressure that reaches the door and does not get in. The cone is not a sproto. The safe house is the shut gate.

### ChatGPT image prompt

One picture, 16:9, 1280 by 720. Stylized 3D night plaza, Metaverse Hub look, soft bloom, no pixel art, no outlines. Sky #343758, #87718e, horizon #dfae89, fog #77748c. A picket fence painted in plain bands of #e5262b, #ffd21f, and #1f4fd1, no letters. Beyond it a shut club door with a warm pane #ffb35c and blank gold neon. On the near side of the fence, one crumpled orange cone #ff8a1f, slightly mean in its dented shape, not a person and not a blue creature. No dog. The paving closest to the camera is empty. Cone and fence in the upper two-thirds.

Negative: no text, letters, words, numbers, digits, captions, watermark, logo, UI, or writing on the fence or the cone. No player, no wizard, no dog, no sproto, no hand, shadow, silhouette, or reflection. No creator. The cone is an object, not a robot hero.

### Continuity

Nobu is not here. Cone's Tip as a gem is only in CS-22, as light, not as this cone.

### Later text

Proposal: "It doesn't get a stool."

---

## CS-18 — Heavy Little Light

**ID:** CS-18
**Title:** Heavy Little Light
**Act:** 3, escape pieces
**Priority:** must
**Story beat:** The HPOS10I Core comes home. Green Hill has a heart. The bar will keep the light close and will not call it a prize.
**Plan source:** Quest map `portal_hpos10i`. Relic `hpos10i_core`, colour `#ff2ea6`. Story draft: a heavy little light.

### Where it is implemented

- **Point.** The bar top, not the monument. The monument lights too, and CS-22 owns that view.
- **Trigger.** The first time `hpos10i_core` is owned and the player is inside. Once. A `#from=hpos10i` return is the usual path.
- **Hook.** The relic set in `content.ts`. No examine on the core today.
- **Before.** The steel top. **After.** Sprotel's Green Hill lines if they talk. The Life Medal is a different item (`hub_life_medal`) and is not in this picture, so the still does not invent a second trophy.
- **Presentation.** Full-viewport still, skip, once. **New hook.**

### Image spec

`cs-18-heavy-little-light.png` → `apps/hub/public/world/cutscenes/cs-18-heavy-little-light.png`. 16:9, 1280×720.

### Shot

A small dense gem on the steel, hot pink `#ff2ea6`, heavy enough that the bar top shows a slight dent. A few blades of green grass, with no boot attached, lie beside it, as if they fell off something that is not in the frame. No ribbon, no plaque.

### Motif

A piece of the escape: proof of a heart inside a green hill. The grass without a boot keeps the player out of the picture. No Voice.

### ChatGPT image prompt

One picture, 16:9, 1280 by 720. Stylized 3D bar top, Metaverse Hub look, soft bloom, no pixel art, no outlines. Warm light #ffd7b4 and #503122. One small heavy gem, hot pink #ff2ea6, sitting on steel and denting it slightly. Two loose blades of green grass beside it, no shoe, no foot, no shadow of a person. No ribbon and no plaque. Gem in the upper two-thirds. The near edge of the bar is empty.

Negative: no text, letters, words, numbers, digits, captions, watermark, logo, UI. No player, no boot, no hand, no shadow, no silhouette, no reflection. No creator. No robot.

### Continuity

The medal is not shown. The same pink is one socket in CS-22. Grass here is a trace, not a landscape.

### Later text

Proposal: "A heavy little light. Not a prize."

---

## CS-19 — Don't Wear Them

**ID:** CS-19
**Title:** Don't Wear Them
**Act:** 3, escape pieces
**Priority:** must
**Story beat:** The Space Goggles let someone see a path an office called dead. In the bar they sit on a stool, unworn. Nobody's eyes are behind them.
**Plan source:** Quest map, `pb_space_goggles`, one of `HATCHERY_KEYS`. Story draft: Sprotel does not narrate what only the player saw.

### Where it is implemented

- **Point.** An empty stool. Not on a face.
- **Trigger.** The first time `pb_space_goggles` is in the owned item set and the player is inside. Once.
- **Hook.** The item set `content.ts` already keeps as `ownedItems` on the merged dialogue pass. There is no goggles mesh. The still is the object.
- **Before.** The stool. **After.** Peoples Bitcoin lines if they talk. He must not describe a rabbit. The rabbit was CS-14.
- **Presentation.** Full-viewport still, skip, once. **New hook.**

### Image spec

`cs-19-dont-wear-them.png` → `apps/hub/public/world/cutscenes/cs-19-dont-wear-them.png`. 16:9, 1280×720.

### Shot

A pair of bulky goggles on a stool cushion, lenses a dim teal, strap plain, no logo. Through one lens the wood of the stool looks a half-step to the left of where it is, a seam in the ordinary, not a face and not a landscape of a creator. The other stools are empty.

### Motif

Knowledge you can hold and must not put on for the room. A seam, not a revelation. The Bureau is not drawn.

### ChatGPT image prompt

One picture, 16:9, 1280 by 720. Stylized 3D nightclub stool, Metaverse Hub look, soft bloom, no pixel art, no outlines. Warm light #ffd7b4 and #503122. One pair of bulky goggles resting on a stool cushion, dim teal lenses, plain strap, no logo. Through one lens the wood grain is shifted a little sideways, a seam, not a picture of a person or a place. No one is wearing them. Nearby stools are empty. Goggles in the upper two-thirds. The near floor is empty.

Negative: no text, letters, words, numbers, digits, captions, watermark, logo, UI. No player, no eyes behind the lenses, no face in the lens, no hand, shadow, silhouette, or reflection of a person. No creator. No robot.

### Continuity

The rabbit is not here. The seam is in the lens, not a chart of stars, and not eight of anything.

### Later text

Proposal: "They stay on the stool."

---

## CS-20 — A Wall in the Mural

**ID:** CS-20
**Title:** A Wall in the Mural
**Act:** 3, escape pieces
**Priority:** should
**Story beat:** Open World is a country that still talks like a fairy tale, and it has a wall. On the live plaza it also has a ring, Sproutvale, `#a6ff4d`. The bar's picture is the mural, not a new building.
**Plan source:** Story draft, Sproto Open World rumors. Quest map gap that said there was no ring. Live `PORTALS` id `sproto-open-world`. Collider `mural_panel` on the left wall.

### Where it is implemented

- **Point.** `mural_panel`, left wall, about z 7.1 to 13.85. A painted panel, not a portal.
- **Trigger.** `#from=sproto-open-world`, once, the first time the player is inside near that panel. If they never take the ring, the still does not play. Rumors in Sprotel's pool still cover the players who have not been.
- **Hook.** `returnGame` in `content.ts`. `returnLines` already has Open World copy on the merged talk banks.
- **Before.** The panel as club art. **After.** The same panel. His lines stay. They do not say the wall is a mountain and nothing more, and they do not name a builder.
- **Presentation.** Full-viewport still, skip, once. **New hook.**

### Image spec

`cs-20-a-wall-in-the-mural.png` → `apps/hub/public/world/cutscenes/cs-20-a-wall-in-the-mural.png`. 16:9, 1280×720.

### Shot

A painted panel on dark wood: a green valley `#a6ff4d` in the club's soft 3D paint, not pixels, and a pale wall across the far end of the valley with one crack of daylight past it. No figures in the paint. No letters. The club's real floor in front of the panel is empty.

### Motif

The wall, inside a picture, inside the safe house. Escaping it is someone else's quest. Here it is a rumor you can look at.

### ChatGPT image prompt

One picture, 16:9, 1280 by 720. Stylized 3D nightclub wall, Metaverse Hub look, soft bloom, no pixel art, no outlines. Warm light #ffd7b4 and #503122. A large painted panel on dark wood. The painting shows a green valley #a6ff4d and a pale wall across the far end, with one thin crack of daylight past the wall. No people in the painting, no animals, no letters. The club floor in front of the panel is empty. Panel in the upper two-thirds.

Negative: no text, letters, words, numbers, digits, captions, watermark, logo, UI, or writing in the painting. No player, no figure, no hand, shadow, silhouette, or reflection. No creator and no face in the crack of light.

### Continuity

Not the Hatchery horizon (CS-24). This wall is paint. That horizon is a door.

### Later text

A shipped Open World return line can sit under it. Do not add a name for whatever is past the wall.

---

## CS-21 — Not From One Lap

**ID:** CS-21
**Title:** Not From One Lap
**Act:** 3, escape pieces
**Priority:** should
**Story beat:** The space-time car is earned by winning races, and it does not belong to one time of day. The live ring is The Paddock, `#19d3c5`. The car in the picture has no driver.
**Plan source:** Story draft, Sproto Racer rumors. Live `PORTALS` id `sproto-racer`. Sprotel: don't leave it running in the plaza. The still leaves it outside the glass, empty.

### Where it is implemented

- **Point.** Seen through the club's front glass, on the plaza side, not parked inside. The paddock ring is on the 96 m circle. The picture is the car as it would look if someone had left it by the fence, which Sprotel does not want, so it is outside and unoccupied.
- **Trigger.** `#from=sproto-racer`, once, the first time the player is inside and the front glass is in view. Once.
- **Hook.** `returnGame`. Racer lines in `returnLines`.
- **Before.** The ordinary night outside. **After.** His lines. He does not explain the car.
- **Presentation.** Full-viewport still, skip, once. **New hook.**

### Image spec

`cs-21-not-from-one-lap.png` → `apps/hub/public/world/cutscenes/cs-21-not-from-one-lap.png`. 16:9, 1280×720.

### Shot

Through the club glass, a low car on the paving, teal `#19d3c5`, double-exposed so a second fainter copy of the same car sits a half-length behind it. Both seats are empty. No wheel turned by a hand. The interior foreground, the club side of the glass, is empty floor.

### Motif

A piece of the escape that spends time. The loop is the second exposure. No driver means no player.

### ChatGPT image prompt

One picture, 16:9, 1280 by 720. Stylized 3D nightclub window, Metaverse Hub look, soft bloom, no pixel art, no outlines. Interior warm light #ffd7b4. Outside, night sky #343758 and horizon #dfae89. Through the glass, one low car, teal #19d3c5, and a fainter second copy of the same car half a length behind it, both empty, no driver, no hands on a wheel. The club floor in the foreground is empty. Cars in the upper two-thirds.

Negative: no text, letters, words, numbers, digits, captions, watermark, logo, UI, or badges on the car. No player, no driver, no helmet, no hand, shadow, silhouette, or reflection of a person in the glass. No creator. No robot pilot.

### Continuity

Not the space goggles. Not a kart with a character. The double image is the whole idea.

### Later text

Proposal: "It doesn't belong to one time of day."

---

## CS-22 — The Lights Agree

**ID:** CS-22
**Title:** The Lights Agree
**Act:** 3, escape pieces
**Priority:** must
**Story beat:** Four relics together change the hall and change Sprotel's greeting. He still will not say why. The picture shows the four sockets lit and the door shut, with no words on the plaque.
**Plan source:** Quest map `hub_four_lights`, `hub_hall_of_champions`. `FOUR_LIGHTS_RELIC_IDS`. Plaque in `hallOfChampions.ts`. The sealed sentence that counts is a text proposal in EXISTING_CUTSCENES, not pixels here.

### Where it is implemented

- **Point.** The plaza monument, eight sockets (`SOCKETS` in `config.ts`). The hall door stands near it. This is an outdoor still. The player is not on the steps.
- **Trigger.** The first time `ownsFourLights` becomes true and the player is in the plaza near the hall door. Once.
- **Hook.** `ownsFourLights` in `relics.ts`. The door mesh already swaps open and shut. The still plays the first time it would open, and shows it still shut for one breath, before the player walks in. The roster is not the picture.
- **Before.** Dark sockets, sealed plaque. **After.** The door can open. `FOUR_LIGHTS_LINES` if they go to the bar. The Breakwater Coin is not a fifth light and is not drawn as one.
- **Presentation.** Full-viewport still, skip, once. **New hook.**

### Image spec

`cs-22-the-lights-agree.png` → `apps/hub/public/world/cutscenes/cs-22-the-lights-agree.png`. 16:9, 1280×720.

### Shot

The monument at night. Four gems lit: hot pink `#ff2ea6`, gold `#f5b942`, cyan `#3ec6ff`, violet `#8d6bff`. Other sockets on the same ring stay dark, including a dim belt-shaped glow that is not lit. The hall door behind is shut. Its plaque is a blank dark panel `#140c24` with a violet edge `#8d6bff` and no words. No avatar, no orbiting gems around a body, no fireworks.

### Motif

Proof from four worlds, together, and still not an explanation. The hall is a rehearsal for a harder door. No count is painted. No applause.

### ChatGPT image prompt

One picture, 16:9, 1280 by 720. Stylized 3D night plaza, Metaverse Hub look, soft bloom, no pixel art, no outlines. Sky #343758, mid #87718e, horizon #dfae89, fog #77748c. A low stone monument. Lit gems only in these colours: one hot pink #ff2ea6, one gold #f5b942, one cyan #3ec6ff, one violet #8d6bff. Other sockets on the ring stay dark. Behind it a shut door with a blank dark plaque #140c24 and a violet edge #8d6bff, no words. No people, no fireworks, no gems orbiting a body. Monument in the upper two-thirds. The near paving is empty.

Negative: no text, letters, words, numbers, digits, captions, watermark, logo, UI, or writing on the plaque. No player, no body, no hand, shadow, silhouette, or reflection. No creator and no face in the sky. Do not paint a numeral anywhere.

### Continuity

The cracked crown (CS-12) and the core (CS-18) are the objects. Here they are only light. Sprotel's reaction is CS-26's neighbourhood, not this frame.

### Later text

Proposal for the caption, matching the plaque proposal and not the live count: "The lights are home. The door has not said why."
