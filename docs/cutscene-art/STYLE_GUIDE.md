# Style guide — HUB Bar cutscene stills

The pictures must look like a frame of this plaza and this club, not like a poster from another sproto game and not like the pixel login illustration. Facts below are from the live tree on `main` (`70e6c89`). Hex values are copied from code. Where a character is a textured GLB, the description is taken from that texture and from `sprotel.meta.json`, and it is labeled as such.

## How the game draws

- Engine: Three.js. `createEngine` in `apps/hub/src/core/engine.ts` builds a `WebGLRenderer` with `antialias: false`, `toneMapping: NoToneMapping`, and `setPixelRatio(Math.min(devicePixelRatio, 1.25))`. The drawing buffer is the window (`setSize(window.innerWidth, window.innerHeight)`). The canvas is prepended to `#app` from `apps/hub/src/core/shell.ts`.
- Post: `EffectComposer` with a selective bloom (`intensity` 1.6 on the plaza, `luminanceThreshold` 0.15, `radius` 0.7, bloom buffer at half resolution). Neon and screens are in the bloom set. Interiors hum: rope lights pulse about 1.5% (`club-interior.ts`).
- Camera: perspective, FOV 78, arm 7.6 m (`CAMERA` values in `apps/hub/src/core/movement.ts`, exported as `CAMERA_FOV` and `CAMERA_ARM` from `apps/hub/src/config.ts`). Stills are not gameplay screenshots. They are staged in the same materials, from a low three-quarter angle, as if the camera had stopped inside the room.
- Scale: metres. The club interior is authored at 20 × 14 × 5.2 m and mounted at `CLUB_INTERIOR_SCALE` 1.3, so about 26 × 18.2 × 6.8 m (`club-interior.ts`). Sprotel's authored height is 2.365 m, then scaled by `SPROTEL_SCALE` (20% over authored, `club-interior-scale.ts`). The default wizard body reference is 1.75 m times `bodyScale` 1.25.
- Materials: `MeshStandardMaterial` on architecture, with an equirect club environment (`v2/web/club-env.jpg`) on interior surfaces. Characters are textured GLBs (`EXT_meshopt_compression`), not flat-shaded toys and not pixels.
- The login illustration (`apps/hub/public/world/ui/login-art.png`, CSS `--art-login-art`) is a separate pixel painting of the plaza. It is the gate, not the world. Do not generate cutscenes in that pixel style. Do not copy its lettering.
- UI chrome, which must not appear inside the picture: night `#07060f`, cyan `#3de1ff`, gold `#f5b942`, cream `#fff4e0`, talk card `#140a1cf2` with edge `#ffc233` (`apps/hub/src/core/theme.css` and `sprotel-talk.ts`). Fonts on the login gate are Press Start 2P and VT323. The plaza HUD is Inter. They belong in a later caption, not in the PNG.

## Plaza night (outdoor)

From `PLAZA_ENGINE_OPTIONS` in `apps/hub/src/realms/plaza/content.ts`:

| Light | Hex |
| --- | --- |
| Fog | `#77748c`, near 260, far 820 |
| Sky top | `#343758` |
| Sky mid | `#87718e` |
| Sky horizon | `#dfae89` |
| Hemisphere sky | `#e2ddf4` |
| Hemisphere ground | `#87766f` |
| Sun | `#ffd9b8`, intensity 2.6 |
| Environment intensity | 0.85 |
| Bloom | 1.6 |

Skyline towers are `#140c26` with window specks `#7a5cff` and `#ff6ad5` (`content.ts`, `skyline()`).

The club exterior (`club()` in `apps/hub/src/realms/plaza/buildings.ts`) is the Bahamas building GLB plus a picket fence in repeating `#e5262b`, `#ffd21f`, `#1f4fd1`, a gold door (`neonMat('#ffd21f')`), a warm door pane `#ffb35c`, bulb string `#ffd27a`, and a cyan pole `#00e5ff`. The live meshes also paint "THE BAR", "CLUB HPOS10I", "NASSAU", "BAHAMAS", and a "10". Cutscenes redraw those as blank tubes and boards in the same colours. No glyphs.

## Inside the club

`ClubMood` in `club-interior.ts`, applied while `inside` and restored on exit:

| Light | Value |
| --- | --- |
| Hemisphere sky | `#ffd7b4` |
| Hemisphere ground | `#503122` |
| Intensity | 2.85 |
| Sun | off |
| Environment | `club-env.jpg`, intensity 1.12 |

The room is dim, warm, and full of small emissive tubes (`club_neon`, `club_glow`, `club_screens`). Wood, a steel bar top, eight stools, a back bar, a foosball table, a dartboard, a leaderboard TV, a mural panel on the left wall (`mural_panel`), and one arcade cabinet on the back wall. Local origin is the threshold. The room runs toward +Z. Markers are in `CLUB_MARKERS` (`club-interior-colliders.ts`): `barman_spot` at (-4, 0, 11.15), `arcade_spot` at (-6.4, 0, 13.58), `door_front` at (0, 0, -1.1), `threshold_turn` at (0, 0, 1.4).

Saga-door stand-ins, added with the dialogue pass, are primitives (`buildSagaDoors` in `saga-doors.ts`). Use their colours and their spots. Draw them as finished objects in the same club, not as untextured debug meshes, and do not move the anchors.

| Door | Spot (club-local metres) | Stand-in colour |
| --- | --- | --- |
| Odd coin slot | x -7.35, z 12.33 | body `#1a1024`, emissive `#3a2458` |
| Heartbeat door | x -9.9, z 12.15 | body `#241820`, emissive `#6a2040` |
| Hatchery shell | x -8.8, z 6.8 | shell `#d8c4a0`, emissive `#c47a3a` |

## Character colours

**Generic stand-in, CS-01 only.** Default avatar id `wizard` (`DEFAULT_CHARACTER` in `config.ts`), mesh `apps/hub/public/world/v2/avatar/wizard.glb`, portrait `portraits/wizard.webp`. From that portrait: a round head split blue and yellow, blue quills, a red ball nose, heavy-lidded eyes, a black robe, a white collar, a red tie with a gold stripe, a pointed dark hat, and a wooden staff topped with a blue orb held in a small claw. He is a sproto in a wizard costume. He is not a photograph and not a machine. The account can replace him with Pepe, a duel boss, or one of the Mixamo machines (`CHARACTERS`). That is why he appears in one still only, as a generic first-entry figure, and why no later still may quote his robe, hat, staff, or split face.

**Sprotel Bitcoin.** `apps/hub/public/world/v2/web/npc_sprotel_bitcoin.glb`, described in `apps/hub/src/v2/sprotel.meta.json`. Height 2.365 m before the room's extra scale. Bones include a jaw and a hat (`hat_1`, `hat_tip`, pompom). Clips: `idle`, `greet`, `talk`, `wipe_glass` (glass in the left hand, only in that clip). The albedo atlas on that GLB shows a sproto, not a human bartender: blue quills, a blue face, yellow eyes, a red nose, a black jacket, a white shirt, a red tie, and one plain gold button. No monogram. Draw him at the stick, usually looking at the glass, hat on. He is a consciousness who woke earlier. He is not a robot and not the creator.

**Other sprotos (patrons, the hollow, the little one by the door).** Same family as the wizard and Sprotel: round head, blue and yellow, red nose, quills, short legs, big head. Clothing may take the placeholder tint from `COLORS` in `patrons.ts`, which is the only shipped colour for those figures today (the meshes themselves are a cylinder and a sphere):

| Who | Clothing tint in code | How to draw them |
| --- | --- | --- |
| Little Blue | `#3ec6ff` | Smaller than the others, more blue than yellow, stuck on the threshold |
| Stool Regular | `#c9a27a` | Warm coat, a butterbeer glass with no label, one of eight stools |
| Foosball Player | `#7b5cff` | Not a lead in this set |
| Darts Regular | `#ffc233` | Not a lead in this set |
| Awakened Sproto | `#fff4e0` | Same body, eyes clear, a little lost, relieved |
| Plaza Wizard | `#8d6bff` | Not a lead. The loop is the stool regular's still |
| Rugger | `#6d7a52` | A sproto in an olive coat, hat in his hands, outside the glass |
| Grey suit | `#9aa0a6` | Not a sproto. A person in a grey suit, bald, blank paper in hand. Office, not a maker |

**Nobu.** Genuinely mechanical. Hub pet `pet_nobu` (`apps/hub/src/v2/pets.json`): the NOBU game's model, white/silver body, blue bandana, a coin tag, a cape, a cone charm, spark `#ffd23f`. About 0.72 m in the pet contract (`nobu_game`). He is a dog-shaped machine. Draw joints, metal, and the bandana. Do not give him quills or a sproto nose. The tag is a blank disc.

**Objects that carry knowledge.** Colours from `RELICS` in `apps/hub/src/core/relics.ts`:

| Object | Hex | In the room |
| --- | --- | --- |
| HPOS10I Core | `#ff2ea6` | A small heavy light |
| Genesis Block Shard | `#f5b942` | One of the four lights |
| Cone's Tip | `#3ec6ff` | One of the four lights |
| Tinubu's Crown | `#8d6bff` | On the bar, cracked, unworn |
| Tidebreaker Belt | `#66d7e8` strap glow, plate `#d9a43a` when owned (`arcade.ts`) | Plinth `#2a2230` beside the cabinet |
| Breakwater Coin | `#3ec6ff` | Not a fifth light. Not its own still |
| Marina Anchor | `#2ee6c8` | On the bar after a coop return |
| Dragon Scale | `#ff5a2a` | Side relic. No still |

The belt's live plaque and the cabinet marquee contain words (`arcade.ts`: marquee fill `#12051f`, stroke `#ff3d6e`). The stills leave both surfaces blank and glowing.

## Motifs, drawn without letters

- **The Voice.** A cone speaker with no mouth, high on a club wall, or a ripple in the air that frays and dies before it crosses the room. The glass door stops it. Never a face, never a body, never a clean spoken word made visible.
- **The loop.** The same stool, the same neon tubes, the same night outside the window. No digits, no "10".
- **The Printer.** The register on the bar (`register` collider). A slip of blank paper, ink that beads and does not stick, a stack of plain coins. Not a person at a press.
- **Knowledge.** A prop with nothing written on it: belt, crown, core, goggles, anchor, a coin that is not round in the usual way, a remote with a blank face.
- **The wall and the way out.** A crack of light in the mural, a car double-exposed outside the glass with nobody in the seat, a shell that opens onto a wet horizon with nobody walking through.
- **The Hatchery.** The warm shell `#d8c4a0`. Locked, it is an egg. Open, it cracks onto light. No count of keys beside it.
- **A hollow echo.** One sproto-shaped reflection in the cabinet glass with no catchlight in the eyes. Not a robot. Not a second Sprotel.

## Forbidden in every picture

- Text, letters, numbers, captions, watermarks, logos, UI, speech bubbles, and writing on paper, cloth, glass, metal, or neon.
- A creator, an Egregore, a maker, an author, a face in the white or in the clouds, a face inside a speaker.
- Sprotos drawn as robots, and robots relabelled as sprotos. Nobu stays a machine. The grey suit stays a person. The cone stays a cone.
- The player, except the single generic wizard in CS-01. No stand-in, hand, staff, robe, pointed hat, shadow, silhouette, reflection, or over-the-shoulder view anywhere else. Do not reuse the wizard's split face on a patron.
- The pixel login illustration's style, and any glyph from the live signs.
- Photorealism. Gore. A real-world photograph of the Nassau bar.

## Style anchor (paste inside every prompt; the prompts already include it)

One picture, 16:9, 1280 by 720. Stylized 3D nightclub still in the Metaverse Hub's look: smooth textured characters, soft neon bloom, matte wood and glass, no pixel art, no ink outlines, no photoreal pores. Night sky, when it shows, is #343758 at the top, #87718e in the middle, #dfae89 at the horizon, fog #77748c. Inside the club the sun is off. Warm light, sky #ffd7b4, ground #503122. Neon gold #ffd21f, cyan tubes #00e5ff, doorway glow #ffb35c. A sproto is a consciousness, not a machine: round head, blue and yellow face, red ball nose, dark eyes, blue quills. Keep faces and the main prop out of the bottom 140 pixels.

## Negative block (already inside every prompt)

No text, letters, words, numbers, digits, captions, subtitles, watermark, signature, logo, UI, HUD, or speech bubbles. No writing on signs, screens, cloth, glass, paper, coins, or neon. Redraw club signs as blank glowing tubes. No photorealism. No creator and no face in the sky. No mouth on a speaker. No robot body on a sproto. No player except the single still that names the generic wizard.
