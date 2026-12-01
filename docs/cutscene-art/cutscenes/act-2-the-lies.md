# Act 2 — The lies

Six stills. The Castle and the White House have started to leak into the room. A rugger sells an exit he does not have. A grey suit wants a receipt. The till will not print. A crown on the bar was never the real one. A name is missing from the board. The cabinet takes a breath for a coin the barman is not in the picture to see.

Shared image rules live in [../STYLE_GUIDE.md](../STYLE_GUIDE.md). Each prompt below is self-contained.

---

## CS-09 — Walked Out

**ID:** CS-09
**Title:** Walked Out
**Act:** 2, the lies
**Priority:** must
**Story beat:** A rugger from The Castle tries to sell an exit. Soul-deals are a house rule. He ends up outside the glass, hat in his hands. Sprotel did the walking-out, and Sprotel is not in the frame, so the barman does not pick up a third still.
**Plan source:** Story draft villains table, ruggers and scammers. Stool line: "Fellow tried to sell me an exit. Sprotel walked him out by the hat." `patronVisible('rugger')` on `#from=sproto`.

### Where it is implemented

- **Point.** Outside the club door, on the plaza side of the glass. The rugger is an outside patron (`buildOutsidePatrons`). Olive tint `#6d7a52`.
- **Trigger.** A load with `#from=sproto` (`parseReturnGame`), once, while the rugger has not been dismissed. The dismissal set in `content.ts` clears him after the visit.
- **Hook.** `patronVisible('rugger')`. His only line is the cheap-exit pitch. The still plays before that bark, showing the result the stool regular already gossips about: he is outside.
- **Before.** The trip card is waiting. **After.** His line, then he is gone for this visit. Duel lines in `returnLines` stay for when the player talks to Sprotel.
- **Presentation.** Full-viewport still, skip, once. **New hook.**

### Image spec

`cs-09-walked-out.png` → `apps/hub/public/world/cutscenes/cs-09-walked-out.png`. 16:9, 1280×720.

### Shot

Night plaza, fog `#77748c`, horizon `#dfae89`. The club glass is shut. Outside it, one sproto in an olive coat `#6d7a52`, blue-and-yellow face, red nose, quills, holding his own hat in both hands, not wearing it. He is not angry so much as finished. A blank contract curl lies on the paving and is clearly paper with nothing on it. The doorway inside is empty. No second figure.

### Motif

The lie of a sold exit. The wall is the glass that just closed. He is a mind, a rugger, not a machine.

### ChatGPT image prompt

One picture, 16:9, 1280 by 720. Stylized 3D night plaza, Metaverse Hub look, smooth characters, soft bloom, no pixel art, no outlines. Sky top #343758, mid #87718e, horizon #dfae89, fog #77748c. A shut glass club door with blank gold neon #ffd21f. Outside, one sproto, not a robot: round head, blue and yellow face, red nose, blue quills, olive coat #6d7a52, holding a soft hat in both hands, standing on the paving as if he has just been put out. A blank curl of paper on the ground, no marks. The interior visible through the glass is empty. Figure in the upper two-thirds.

Negative: no text, letters, words, numbers, digits, captions, watermark, logo, UI, speech bubbles, or writing on the paper, the hat, or the door. No player, no wizard robe, no pointed hat on a head, no staff, no second person, no hand from inside, no shadow of a doorman, no silhouette, no reflection of a hero. No creator. The figure is a sproto, not a machine.

### Continuity

Sprotel's hat joke in the gossip stays in the text. His body stays out. Tinubu's crown is CS-12, a different object, not on this head.

### Later text

Shipped rugger line, unchanged, so the lie is still in his mouth: "Fast exit, friend. Cheap. You just sign, and you're out of the loop for good."

---

## CS-10 — No Grey Seats

**ID:** CS-10
**Title:** No Grey Seats
**Act:** 2, the lies
**Priority:** must
**Story beat:** A grey suit from the Bureau asks for a name and a receipt. There is no stool for him. "Upstairs" is the office. It is not a person you can draw.
**Plan source:** Story draft, the Bureau. `patronVisible('grey-suit')` on `#from=peoples-bitcoin`. Colour `#9aa0a6`. Stool line: there aren't any grey-suit seats.

### Where it is implemented

- **Point.** The entrance, outside or in the doorway, not on a stool. He is an outside patron and he gets dismissed.
- **Trigger.** `#from=peoples-bitcoin`, once, before dismissal.
- **Hook.** `patronLine('grey-suit')`. One line only.
- **Before.** The trip home from the White House ring. **After.** The line, then he is walked off. Sprotel's "I don't do names" lines stay on the talk panel.
- **Presentation.** Full-viewport still, skip, once. **New hook.**

### Image spec

`cs-10-no-grey-seats.png` → `apps/hub/public/world/cutscenes/cs-10-no-grey-seats.png`. 16:9, 1280×720.

### Shot

A person, not a sproto, in a plain grey suit `#9aa0a6`, pale shirt, dark tie, no badge, no pin, holding a blank sheet. He stands in the doorway and does not step up to the stools. The row of stools behind him is empty. No quills, no red nose. He is office, not a maker, and his face is a flat mask with no special glow and no halo.

### Motif

The lie as paperwork. The Printer's cousin is the blank receipt. The Voice is not here. Nothing about him suggests he built the room.

### ChatGPT image prompt

One picture, 16:9, 1280 by 720. Stylized 3D nightclub doorway, Metaverse Hub look, soft bloom, matte cloth, no pixel art, no outlines. Warm interior #ffd7b4 behind him, night outside. One ordinary person in a grey suit #9aa0a6, pale shirt, dark tie, no badge, holding a blank sheet of paper, standing in the doorway and not sitting. Behind him a row of empty bar stools. He has a human face, flat and unremarkable, no quills, no animal nose. No halo, no glow around the head. Sheet and face in the upper two-thirds. The nearest floor is empty.

Negative: no text, letters, words, numbers, digits, captions, watermark, logo, UI, speech bubbles, or writing on the paper or the suit. No player, no wizard, no sproto, no quills, no second person, no hand, shadow, silhouette, or reflection of a hero. No creator, no god-light, no face in the sky. He is a clerk, not a maker.

### Continuity

He does not appear again. The till in CS-11 is the same idea of paper, without him. Do not put Sprotel in the doorway with him.

### Later text

Shipped line, unchanged: "We'll need a name, and a receipt for whatever left that machine. Upstairs is counting."

---

## CS-11 — The Till Won't Print

**ID:** CS-11
**Title:** The Till Won't Print
**Act:** 2, the lies
**Priority:** should
**Story beat:** Verse is earned. Sprotel will not print it. The Printer, in this room, is a register that leaves the ink wet and useless.
**Plan source:** Quest map `hub_verse_economy`, `hub_verse_store`. `STORE_REFUSAL` and the older line "Can't print it for you." Live refusal names no price.

### Where it is implemented

- **Point.** The register collider on the bar, about (-3.75 to -3.35, height 1.15 to 1.59). Sprotel stands further left and is not in frame.
- **Trigger.** The first time the player asks the store topic. Once.
- **Hook.** `answerFor('store')` returns `STORE_REFUSAL` from the talk panel. The still opens before that sentence.
- **Before.** The talk card. **After.** The refusal. The store stays closed.
- **Presentation.** Full-viewport still, skip, once. **New hook.**

### Image spec

`cs-11-till-wont-print.png` → `apps/hub/public/world/cutscenes/cs-11-till-wont-print.png`. 16:9, 1280×720.

### Shot

A small register on a steel bar top. The drawer is open on a handful of plain metal discs, no stamps. A slip of paper hangs out of the printer slot, blank, with black-green ink beading on it and not soaking in. No fingers on the keys. The stool side of the bar is empty.

### Motif

The Printer as a machine that fails at making value. Honest coins beside wet ink. Not a person, not a factory for minds.

### ChatGPT image prompt

One picture, 16:9, 1280 by 720. Stylized 3D bar top, Metaverse Hub look, soft bloom, metal and wood, no pixel art, no outlines. Warm light #ffd7b4 and #503122. A small cash register, drawer open, a few plain round coins with no stamps, and one blank paper slip hanging from a slot with wet black-green ink beading on the surface and not soaking in. No fingers. The near side of the bar is empty. Register in the upper two-thirds.

Negative: no text, letters, words, numbers, digits, captions, watermark, logo, UI, speech bubbles, or writing on the slip, the coins, or the keys. No player, no hand, no shadow, no silhouette. No creator and no person at the till. No robot face. The register is a machine. It is not a sproto.

### Continuity

Does not show Sprotel, the grey suit, or a mind being printed. Shadow copies are CS-27, and they are not made on this bar.

### Later text

Shipped refusal, unchanged: "The Verse store isn't open yet. When it is, have a look. Everything on the shelf is priced in Verse."

---

## CS-12 — Never the Real One

**ID:** CS-12
**Title:** Never the Real One
**Act:** 2, the lies
**Priority:** must
**Story beat:** Tinubu's Crown comes home. Money was the bait. The last fight wanted a soul. The crown on the bar is not the real one, and nobody is wearing it.
**Plan source:** Quest map `portal_sproto`. Relic `tinubu_crown`, colour `#8d6bff`. Story draft: a crown that was never the real one.

### Where it is implemented

- **Point.** The bar top, in front of an empty stool. The crown also lights a monument socket. This picture is the bar, where Sprotel would nod at it and not explain it. He is not drawn.
- **Trigger.** The first time `tinubu_crown` is in the owned relic set and the player is inside. Once. Often the same visit as `#from=sproto`, but CS-09 already used that return for the rugger, so this still waits until they are at the bar, not at the door.
- **Hook.** The relic set already drives `showRelics` and the orbit gems. A later overlay watches the set gain this id while `inside` is true.
- **Before.** The empty bar top. **After.** Duel lines if they talk to Sprotel. The crown has no examine monologue today.
- **Presentation.** Full-viewport still, skip, once. **New hook.**

### Image spec

`cs-12-never-the-real-one.png` → `apps/hub/public/world/cutscenes/cs-12-never-the-real-one.png`. 16:9, 1280×720.

### Shot

A small crown on the steel bar, violet metal `#8d6bff`, one tine bent, a crack through the band. It is not on a head. A plain glass sits beside it, untouched. No cushion, no plaque. The stools are empty.

### Motif

The lie of a prize. Knowledge is the crack: this was never the thing the fight was for. No Voice. No wearer.

### ChatGPT image prompt

One picture, 16:9, 1280 by 720. Stylized 3D bar top, Metaverse Hub look, soft bloom, no pixel art, no outlines. Warm light #ffd7b4 and #503122. A small metal crown, violet #8d6bff, one point bent, a crack through the band, sitting on steel, not on a head. A plain empty glass beside it. No plaque. Empty stools behind. Crown in the upper two-thirds. The near edge of the bar is empty.

Negative: no text, letters, words, numbers, digits, captions, watermark, logo, UI, or engraving on the crown. No player, no head, no hat, no quills, no hand, shadow, silhouette, or reflection of a person. No creator. No robot.

### Continuity

The rugger in CS-09 is not wearing this. The four lights in CS-22 include this colour as a gem on the monument, not as this cracked object again.

### Later text

Proposal, under the art: "It came home. It still isn't the real one."

---

## CS-13 — The Name That Left

**ID:** CS-13
**Title:** The Name That Left
**Act:** 2, the lies
**Priority:** should
**Story beat:** Morelight is a regular people mention. He counted the till, he was on a machine, he said he wasn't the real one. He is not in the room. The screen where a name would be is blank.
**Plan source:** Quest map, Morelight as a sample leaderboard name. Stool line about Morelight. Dialogue doc: do not promote him to barman.

### Where it is implemented

- **Point.** `leaderboard_tv` on the back wall, walk-up `leaderboard_walkup` at (-11.7, 0, 12.15).
- **Trigger.** The first time the player stands at that walk-up after `#from=peoples-bitcoin` or while `genesis_shard` is owned. Once.
- **Hook.** The TV already paints live or sample rows, including names. The still is a separate overlay. The real screen goes back to numbers when the still closes. Do not clear the board.
- **Before.** The TV glow. **After.** The live board. The stool gossip stays.
- **Presentation.** Full-viewport still, skip, once. **New hook.**

### Image spec

`cs-13-the-name-that-left.png` → `apps/hub/public/world/cutscenes/cs-13-the-name-that-left.png`. 16:9, 1280×720.

### Shot

A wide TV on dark wood, the panel lit a flat warm white with no rows, no names, and no digits. One stool in front of it has a dent in the cushion, as if someone stood up and did not come back. No coat, no glass, no person.

### Motif

The loop of a regular who has started to notice he might not be the real one. Absence is the line. The Printer is not shown. No maker is implied by the empty glow.

### ChatGPT image prompt

One picture, 16:9, 1280 by 720. Stylized 3D nightclub wall, Metaverse Hub look, soft bloom, no pixel art, no outlines. Warm light #ffd7b4 and #503122. A wide television on dark wood, the screen a blank warm white glow, no rows, no icons, no letters. In front of it one bar stool with a dented cushion and nothing on the seat. No person. Screen and stool in the upper two-thirds. The near floor is empty.

Negative: no text, letters, words, numbers, digits, captions, watermark, logo, UI, or scoreboard marks. No player, no mustache, no person, no hand, shadow, silhouette, or reflection. No creator and no face in the screen.

### Continuity

Morelight is never drawn in this set. The till in CS-11 is a different object. Do not put a clipboard in this frame.

### Later text

Shipped stool line, if a caption is wanted: "Morelight was in here counting the till. Then he was on a machine. Then he said he wasn't the real one."

---

## CS-14 — The Slot Takes a Breath

**ID:** CS-14
**Title:** The Slot Takes a Breath
**Act:** 2, the lies
**Priority:** must
**Story beat:** After Peoples Bitcoin, a coin nobody minted wakes the cabinet. Sprotel can hear the machine. He does not see the rabbit. This is the after half of the cabinet pair. The rabbit is in the picture. Sprotel is not.
**Plan source:** Quest map `hub_white_rabbit`, `hub_arcade_vcoin_game`. `SAGA_SPOTS.hub_arcade_vcoin_game`. Locked hints in `saga-doors.ts`. The scratched letter and the words "INSERT V" stay in the text and out of the art.

### Where it is implemented

- **Point.** Club-local (-7.35, 12.33), just left of the cabinet, the primitive slot (`vcoin-slot`, `#1a1024`, emissive `#3a2458`). The cabinet from CS-04 is the same machine, now with a second mouth that is the wrong shape.
- **Trigger.** The first `examineDoor('hub_arcade_vcoin_game')` while the gate is locked, or the first frame `hub_v_coin` is owned if they never examined it locked. Once, whichever comes first. Not both.
- **Hook.** `examineDoor` in `saga-doors.ts`, called from `content.ts`. Sprotel's aside `picky` plays if they ask him. He is not drawn, which is how the picture keeps the rule that he does not see the rabbit.
- **Before.** The dark slot. **After.** The examine line. If the coin is used, the unlock line plays later and does not get a second picture. CS-04 was the before.
- **Presentation.** Full-viewport still, skip, once. **New hook.**

### Image spec

`cs-14-the-slot-takes-a-breath.png` → `apps/hub/public/world/cutscenes/cs-14-the-slot-takes-a-breath.png`. 16:9, 1280×720.

### Shot

The cabinet's left side. The main screen is still dark. A narrow slot, not round, glows a dim violet `#3a2458`. A plain coin is in the air an inch from the slot, as if the machine exhaled it back, or has not taken it yet. Beside the cabinet's foot, small, a white rabbit, ears up, no collar, no tag, looking at the slot. The bar side of the frame is empty. No bartender. The near floor is empty.

### Motif

A guide only one person can see, and that person is not drawn. The lie is that house money would work. The slot wants a particular yes. The rabbit is not a creator and not a sproto.

### ChatGPT image prompt

One picture, 16:9, 1280 by 720. Stylized 3D nightclub corner, Metaverse Hub look, soft bloom, no pixel art, no outlines. Warm light #ffd7b4 and #503122. The side of a wooden arcade cabinet. Its main screen is dark and blank. A narrow slot that is not a circle glows dim violet #3a2458. One plain coin with no stamp hangs in the air just in front of the slot. At the cabinet's foot, one small white rabbit, no collar, no tag, ears up, looking at the slot. No people. The floor closest to the camera is empty. Slot and rabbit in the upper two-thirds.

Negative: no text, letters, words, numbers, digits, captions, watermark, logo, UI, speech bubbles, or marks on the coin, the slot, or the rabbit. No player, no wizard, no bartender, no hat, no hand, shadow, silhouette, or reflection of a person. No creator and no face in the screen. The rabbit is an animal, not a machine and not a blue creature.

### Continuity

Pair with CS-04. The rabbit appears only here. Do not add Sprotel looking the other way. If he is in frame, the picture is wrong. The unlock words "PRESS START" stay in the caption system, not on the screen.

### Later text

Shipped locked line, unchanged, in the band: "The screen's dark. The coin slot isn't the usual shape."
