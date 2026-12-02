# Act 4 — Breakthrough

Six stills. The shell is warm, then it cracks onto a horizon nobody walks into. The heartbeat door listens. Sprotel stays with the light. The cabinet glass holds one hollow copy. An anchor on the bar means a marina was a real place. None of these pictures show who is on the far side of the last portal. That belongs to Coop-Battle.

Shared image rules live in [../STYLE_GUIDE.md](../STYLE_GUIDE.md). Each prompt below is self-contained.

---

## CS-23 — Warm Shell

**ID:** CS-23
**Title:** Warm Shell
**Act:** 4, breakthrough
**Priority:** must
**Story beat:** The Hatchery door wants proof you have been everywhere. It is warm, like an egg that is not ready. It does not want money. This is the before half of the shell pair. No count of keys, no item names, no one knocking.
**Plan source:** Quest map `hub_hatchery`. `LOCKED_HINTS.hub_hatchery` and `CLOSER_HINTS`. Spot (-8.8, 6.8). Shell `#d8c4a0`, emissive `#c47a3a`. `HATCHERY_KEYS` is six ids. The picture does not show six objects.

### Where it is implemented

- **Point.** Open floor beside the bar, anchor `saga-anchor-hub_hatchery`. Not in a stool. The primitive is a scaled sphere (`hatchery-shell`).
- **Trigger.** The first `examineDoor('hub_hatchery')` while `unlocked` is false. Once. If any key is already held, the spoken line may be a closer hint. The picture stays the shut shell either way.
- **Hook.** `examineDoor` in `saga-doors.ts`. Sprotel's asides `notVerse` and `thinner` are neighbours. He is not drawn, so he does not become a third lead.
- **Before.** The floor. **After.** The hint. CS-24 is the open shell.
- **Presentation.** Full-viewport still, skip, once. **New hook.**

### Image spec

`cs-23-warm-shell.png` → `apps/hub/public/world/cutscenes/cs-23-warm-shell.png`. 16:9, 1280×720.

### Shot

A large shell standing on the club floor, cream `#d8c4a0`, a warm orange glow `#c47a3a` in the cracks of the surface, not yet split. Faint scratches cross it like souvenirs, and none of them are letters. The bar is a blur behind it. The floor in front is empty. No coins, no remotes, no row of offerings.

### Motif

The Hatchery as a nest that was next to the bar the whole time. Finishing, not paying. The scratches are knowledge with the words worn off. No Voice. No maker.

### ChatGPT image prompt

One picture, 16:9, 1280 by 720. Stylized 3D nightclub floor, Metaverse Hub look, soft bloom, no pixel art, no outlines. Warm light #ffd7b4 and #503122. One large upright shell, cream #d8c4a0, a soft orange glow #c47a3a in its surface cracks, still closed, faint scratches that are only wear and not writing. A blurred bar behind it. Nothing laid on the floor as an offering. The floor closest to the camera is empty. Shell in the upper two-thirds.

Negative: no text, letters, words, numbers, digits, captions, watermark, logo, UI, or readable scratches. No player, no person, no hand knocking, no shadow, silhouette, or reflection. No creator and no face in the glow. No row of keys and no coins.

### Continuity

Pair with CS-24. The mural's wall (CS-20) is paint. This is an object in the room. Do not show Sprotel wiping a glass in front of it.

### Later text

Shipped line, unchanged: "Warm, like an egg nobody's ready to hatch yet."

---

## CS-24 — Wet Horizon

**ID:** CS-24
**Title:** Wet Horizon
**Act:** 4, breakthrough
**Priority:** must
**Story beat:** The shell cracks. Behind it is not a room. It is a new horizon, still wet with light. Nobody steps through. Sprotel stays with the taps, and he is not in the frame.
**Plan source:** `UNLOCK_LINES.hub_hatchery`. Story draft ending hook: the Hatchery cracks onto Hub 2. He does not follow. The far side is not the Nassau street and not the creator. Those are Coop-Battle.

### Where it is implemented

- **Point.** The same anchor as CS-23, (-8.8, 6.8).
- **Trigger.** The first `examineDoor('hub_hatchery')` when the gate `unlocked` is true, which is when every id in `HATCHERY_KEYS` is owned. Once.
- **Hook.** `examineDoor` returns kind `unlock`. `setOpen` on the saga-door build brightens the material. The still replaces that brightness for one hold, then the unlock sentence plays.
- **Before.** The closed shell, if they have seen CS-23. **After.** The sentence about the horizon. Walking through, when a realm exists, is later and is not drawn. There is no client realm for `hatchery` yet. The picture does not invent the interior.
- **Presentation.** Full-viewport still, skip, once. **New hook.**

### Image spec

`cs-24-wet-horizon.png` → `apps/hub/public/world/cutscenes/cs-24-wet-horizon.png`. 16:9, 1280×720.

### Shot

The same shell, split, the near half still cream and warm. Through the split, a wet bright horizon, pale gold and blue, no buildings, no figure, no face, no street sign. The club floor in front of the shell is empty. No foot on the threshold of the light.

### Motif

A way out that is not another game you can see yet. Birth of a further room, with nobody claiming it. The maker is not in the light.

### ChatGPT image prompt

One picture, 16:9, 1280 by 720. Stylized 3D nightclub, Metaverse Hub look, soft bloom, no pixel art, no outlines. Warm club light #ffd7b4 and #503122 around the edges. A large cream shell #d8c4a0 split down the middle. Through the split, a wet bright horizon, pale gold and blue, empty of buildings, people, and faces. The club floor in front of the shell is empty. No foot, no shadow crossing into the light. Shell in the upper two-thirds.

Negative: no text, letters, words, numbers, digits, captions, watermark, logo, UI. No player, no person, no silhouette in the light, no hand, no reflection, no over-the-shoulder view. No creator and no face in the horizon. No city street and no sign.

### Continuity

The after of CS-23. Not the real Nassau ending. Not CS-26, which is the barman staying. The horizon has no one in it on purpose.

### Later text

Shipped unlock line, unchanged: "The shell cracks down the middle. Behind it, not a room: a whole new horizon, still wet with light."

---

## CS-25 — The Door Listens

**ID:** CS-25
**Title:** The Door Listens
**Act:** 4, breakthrough
**Priority:** must
**Story beat:** The Quantum Cell sings, and the door listens. The cell was assembled far away, by a mechanical dog who is not in this frame. The far side is quieter. It is not a face.
**Plan source:** `UNLOCK_LINES.hub_quantum_door`. Item `quantum_cell`. Story draft: the cell starts to sing. Pair with CS-16.

### Where it is implemented

- **Point.** The same panel as CS-16, spot (-9.9, 12.15).
- **Trigger.** The first `examineDoor('hub_quantum_door')` when `quantum_cell` is owned and the gate is unlocked. Once.
- **Hook.** `examineDoor` unlock branch. Sprotel's aside `sings` ("Don't show me. I already hear it.") is the neighbour. He is not drawn. Nobu is not drawn.
- **Before.** The dark notch from CS-16. **After.** The unlock sentence. A zone named `quantum_door` exists on the server and has no client room yet. The picture stops at the door.
- **Presentation.** Full-viewport still, skip, once. **New hook.**

### Image spec

`cs-25-the-door-listens.png` → `apps/hub/public/world/cutscenes/cs-25-the-door-listens.png`. 16:9, 1280×720.

### Shot

The same dark panel. In the pulse-shaped notch sits a small glass cell, warm, with a thin ring of gold light `#ffd23f` moving inside it like a sound. The panel's red glow has softened, as if it is listening. No dog, no person, no open vista. A faint ripple leaves the cell and stops at the edge of the panel. No mouth.

### Motif

A song a dog brought home, heard by a door. The Voice is not this song. The quiet on the other side is only suggested by the panel staying shut around the cell. No creator.

### ChatGPT image prompt

One picture, 16:9, 1280 by 720. Stylized 3D nightclub wall, Metaverse Hub look, soft bloom, no pixel art, no outlines. Warm light #ffd7b4 and #503122. The same tall dark panel #241820, no handle. In its narrow pulse-shaped notch, one small glass cell with a thin ring of gold light #ffd23f moving inside, like a sound you can see. The panel's red glow #6a2040 is softer. A faint ripple leaves the cell and fades at the edge of the wood. No animal, no person, no mouth. The floor in front is empty. Panel in the upper two-thirds.

Negative: no text, letters, words, numbers, digits, captions, watermark, logo, UI. No player, no dog, no hand placing the cell, no shadow, silhouette, or reflection. No creator and no face in the glass. The cell is an object.

### Continuity

After CS-16. Nobu's seam was CS-15. Do not bring him back to present the cell. That would make him lead two stills.

### Later text

Shipped line, unchanged: "The cell starts to sing. The door listens."

---

## CS-26 — The Light Stays On

**ID:** CS-26
**Title:** The Light Stays On
**Act:** 4, breakthrough
**Priority:** must
**Story beat:** They ask him to come. He stays. Somebody has to keep the light on. He will not say what is on the other side. This is the after half of Sprotel's pair. The doorway is empty.
**Plan source:** Story draft section 5h, late last call. `COME_ALONG` in `sprotel-lines.ts`. Topic `come` is added only when `clubAct` is 4. Quest map ending hook.

### Where it is implemented

- **Point.** `barman_spot`. Clip would be `wipe_glass` or `talk`. The stools in front of him are empty in the picture, even if patrons exist in the sim, so the last call reads as a room that has done its job.
- **Trigger.** The first time the player opens the talk panel while `topicsFor` includes `come` (Act 4: `quantum_cell`, or every hatchery key, or `#from=sproto-coop-battle`). Once, before `answerFor('come')`.
- **Hook.** `createSprotelTalk` in `sprotel-talk.ts`, options wired in `content.ts`. The answer is `COME_ALONG`. It stays. The still does not replace it.
- **Before.** The ordinary bar. **After.** The card, and his refusal. He does not walk to a door.
- **Presentation.** Full-viewport still, skip, once. **New hook.** The arrival was CS-01. This is the only other time he leads.

### Image spec

`cs-26-the-light-stays-on.png` → `apps/hub/public/world/cutscenes/cs-26-the-light-stays-on.png`. 16:9, 1280×720.

### Shot

Sprotel behind the stick, hat on, blue quills, black jacket, white shirt, red tie, plain gold button, glass in the left hand, eyes up this time but not at a person. The row of stools is empty. The gold tubes over the back bar are steady, not flickering, and they form no digit and no word. The doorway at the far end of the room is an empty rectangle of night. No visitor, no wizard, no staff, no robe.

### Motif

An ally who woke earlier and will not become a prophet. He sends them out standing. The light is the job. The empty door is the way, and he is not in it.

### ChatGPT image prompt

One picture, 16:9, 1280 by 720. Stylized 3D nightclub, Metaverse Hub look, smooth textured character, soft bloom, no pixel art, no outlines. Warm light #ffd7b4 and #503122. One sproto bartender behind the bar, not a human and not a robot: blue quills, blue face, yellow eyes, red nose, black jacket, white shirt, red tie, one plain gold button, soft hat with a pompom, a clear glass in his left hand, looking across empty stools, not at a camera. The stools are empty. Blank gold neon tubes #ffd21f over the back bar, steady, abstract loops only. At the far end an open doorway onto night, with nobody in it. Bartender in the upper two-thirds. The nearest floor is empty.

Negative: no text, letters, words, numbers, digits, captions, watermark, logo, UI, speech bubbles, or glyphs in the neon. No player, no wizard, no robe, no pointed hat other than the bartender's soft hat, no staff, no second person, no hand, shadow, silhouette, or reflection of a visitor. No creator and no face in the doorway. He is a sproto, not a machine.

### Continuity

Pair with CS-01. In that picture he looked down and a wizard stood in the door. Here he looks up and the door is empty. Do not put the shell or the heartbeat door in this frame. Those have their own leads.

### Later text

Shipped answer, unchanged, under the picture: the `COME_ALONG` line. He refuses. The caption does not add a name for the other side.

---

## CS-27 — Shadows in the Glass

**ID:** CS-27
**Title:** Shadows in the Glass
**Act:** 4, breakthrough
**Priority:** must
**Story beat:** The cabinet's third game is shadows of us. They are hollow copies. There is no mind there to wake. Sprotel says not to go alone. The picture shows one hollow reflection and empty floor, not a party and not the player.
**Plan source:** Quest map `cabinet_sproto_coop_battle`. Story draft: "shadows of us." `ARCADE_COOP_GAME`. The live blurb stays "Up to four players across thirteen stages" and is not drawn.

### Where it is implemented

- **Point.** The cabinet screen, `arcade_spot`. Same machine as CS-04 and CS-14. The lead this time is the reflection, not the furniture, so the cabinet object is not taking a third turn as the subject.
- **Trigger.** The first time `playArcade` runs while `clubAct` is 4, before a row is chosen. Once.
- **Hook.** `playArcade` and `createArcadePicker` in `content.ts`. The picker opens after the still. The Coop row is not renamed.
- **Before.** The dark screen. **After.** The picker. If they go, the return can be CS-28 when the anchor is owned.
- **Presentation.** Full-viewport still, skip, once. **New hook.**

### Image spec

`cs-27-shadows-in-the-glass.png` → `apps/hub/public/world/cutscenes/cs-27-shadows-in-the-glass.png`. 16:9, 1280×720.

### Shot

The cabinet screen, still blank of words, holding one reflection: a sproto shape, blue and yellow, red nose, quills, and the eyes are empty glass with no catchlight. The body is a little transparent, a hollow, not a robot and not a costume. It does not look like Sprotel (no jacket, no hat, no tie). The floor in front of the cabinet is empty. No second reflection of a hero.

### Motif

A hollow echo. The Printer's failed cast, seen as a reflection the safe house cannot wake. The Voice is not wearing this shape. There is simply no one inside it.

### ChatGPT image prompt

One picture, 16:9, 1280 by 720. Stylized 3D nightclub, Metaverse Hub look, soft bloom, no pixel art, no outlines. Warm light #ffd7b4 and #503122. An arcade cabinet screen, dark, no letters. In the glass, one hollow figure shaped like a sproto: round head, blue and yellow, red nose, blue quills, slightly transparent, eyes that are empty glass with no highlight. No jacket, no hat, no tie. Not a robot, no antenna, no screen on the chest. The floor in front of the cabinet is empty. No second figure. Reflection in the upper two-thirds.

Negative: no text, letters, words, numbers, digits, captions, watermark, logo, UI, or writing on the screen. No player, no wizard robe, no staff, no bartender, no hand, shadow, silhouette, or reflection of a hero. No creator and no face behind the hollow one. The hollow figure is an echo of a mind, not a machine.

### Continuity

Not Sprotel, not Little Blue, not the awakened sproto. Empty eyes are the difference. The cabinet's earlier stills showed a dark screen and a slot. This one shows the echo.

### Later text

Proposal, under the art, not replacing the picker blurb: "Shadows of us. Don't go alone."

---

## CS-28 — An Anchor on the Bar

**ID:** CS-28
**Title:** An Anchor on the Bar
**Act:** 4, breakthrough
**Priority:** should
**Story beat:** The Marina Anchor means the first shadow stage was a real place, Tidebreak Marina, and a team can hold. Sprotel will still pour. He is not in the picture. The anchor is.
**Plan source:** Quest map, relic `marina_anchor`. Colour `#2ee6c8`. `RELIC_INFO`: clear stage 1 of Coop, alone or online. Story draft: an anchor is a good thing to put down.

### Where it is implemented

- **Point.** The bar top, after a cabinet return. `#from=sproto-coop-battle` warps to `ARCADE_RETURN`, facing the room, so the bar is ahead of them. The still is the bar, not the machine, so it does not collide with CS-27.
- **Trigger.** `#from=sproto-coop-battle` and `marina_anchor` owned, the first time they are inside. Once. If they return from Coop without the anchor, this still does not play.
- **Hook.** `returnGame` and the relic set in `content.ts`. Coop lines in `returnLines`.
- **Before.** The trip card is pending. **After.** The card, and the bar. The anchor has no plaque in the live room. Do not add one.
- **Presentation.** Full-viewport still, skip, once. **New hook.**

### Image spec

`cs-28-an-anchor-on-the-bar.png` → `apps/hub/public/world/cutscenes/cs-28-an-anchor-on-the-bar.png`. 16:9, 1280×720.

### Shot

A small anchor on the steel, sea-glass green `#2ee6c8`, a little salt crust, no nameplate. It sits where a glass would sit. The stools are empty. The light is the ordinary warm club light. Nothing ceremonial.

### Motif

A place you can remember: the marina was not a backdrop. Knowledge you can set on a bar. The hollow copies are not in this frame. The maker is not in this frame.

### ChatGPT image prompt

One picture, 16:9, 1280 by 720. Stylized 3D bar top, Metaverse Hub look, soft bloom, no pixel art, no outlines. Warm light #ffd7b4 and #503122. One small anchor, sea-glass green #2ee6c8, a little salt on the metal, no plate and no engraving, sitting on steel where a glass might sit. Empty stools behind. No ceremony, no banner. Anchor in the upper two-thirds. The near edge of the bar is empty.

Negative: no text, letters, words, numbers, digits, captions, watermark, logo, UI, or writing on the anchor. No player, no person, no hand, shadow, silhouette, or reflection. No creator. No crowd and no hollow copies.

### Continuity

Last object still. It does not reopen Sprotel's pair, the shell's pair, or the door's pair. Salt on the metal is the marina, the same coast the belt's mud came from, without a caption that counts stages.

### Later text

Proposal: "An anchor. The marina was a place."
