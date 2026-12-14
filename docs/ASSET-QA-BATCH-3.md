# Asset QA, batch 3: Metaverse Hub plaza

Date: 2026-12-14. Branch `claude/missing-models-3d-assets-5dad51` (not pushed).

This pass covers every row of [`docs/MISSING-MODELS.md`](MISSING-MODELS.md): 58 models in 16 groups.

- **42 rows PASS**, with a model and an in-game screenshot.
- **The Hall of Champions** row is split. Its door passes, and its room is parked.
- **15 rows are parked or need no change**:
  - the 6 Verse-store wearables
  - the 8 duel-cast avatars, whose `jog` and `dash` already come from a runtime retarget
  - the avatar emote clips, which no code asks for
- **35 new models** were made, all from a concept image.
- **16 shipped pet files** gained clips. The Pepe Bull was also decimated.
- **Credits spent: 428** Higgsfield credits (1,938 → 1,510). No Tripo credits were spent.

`packages/hub-sdk` is unchanged, so no game repo needs to re-sync.

## Pipeline

1. **Concept art.**
   - Higgsfield `generate_image`, model `auto` (GPT Image 2.6), 2K, one image per asset.
   - Blank background, front view, subject at 70–90 % of the frame.
   - Patrons are in a T-pose. Pets and props use natural poses.
   - All 35 concepts passed on the first try, with no re-rolls.
   - The concepts are in [`asset-pipeline/metaverse-hub/concepts/`](asset-pipeline/metaverse-hub/concepts/)
     at 1024 px, with contact sheets in [`qa/c1.jpg`](asset-pipeline/metaverse-hub/qa/c1.jpg), `c2` and `c3`.
2. **3D.**
   - The Tripo MCP was tried once for the first pet. It refused: the account balance is 0.
   - Every model then went through Higgsfield `tripo_h3_1_image_to_3d` at **standard** (9 credits).
   - `gem_scale`'s first job failed and was refunded. Its retry passed.
   - Raw meshes: [`qa/raw_pets.jpg`](asset-pipeline/metaverse-hub/qa/raw_pets.jpg), `raw_npc` and `raw_props`.
3. **Blender (5.2, headless)** for every model:
   - **Sproto costume pets** (10): `tools/blender/pet_from_base.py`.
     1. Turns the mesh to +Z.
     2. Matches its nose to `pet_sproto_base`.
     3. Transfers the base's weights and keeps its eight clips.
     4. Adds `idle_trick`.
   - **Spark**: `tools/blender/node_pet.py`. Spark is a floating creature with no bones, animated by node.
   - **Patrons** (8):
     - Rigged with Higgsfield `3d_rigging` (Meshy, 24 joints, rig only).
     - Then `tools/blender/npc_patron.py` adds the markers and a 4 s procedural idle with the feet planted.
     - Meshy's own idle was tried on Little Blue and rejected: it swings the whole body about 55° at the hips ([`qa/lb_idle_s.jpg`](asset-pipeline/metaverse-hub/qa/lb_idle_s.jpg)).
   - **World pieces** (saga doors, belt, bezel, Hall door, buildings): `tools/blender/world_piece.py`.
     - Welds, decimates to budget, scales, and grounds the origin facing +Z.
     - LOD1 has no normal map and smaller maps.
   - **Relic gems**: `tools/blender/relic_gems.py` puts eight 0.28 m nodes in one GLB.
   - **Clips on shipped pets**: `tools/blender/pet_clips.py`, then `tools/merge_clips.mjs`.
     - The new clips are merged into the shipped GLB by node name.
     - The mesh and textures stay byte-for-byte. The one exception is the LOD1 ORM, now 256.
     - `idle__check` proves the node spaces match before anything is written: the worst mismatch is 0.69°.
     - Every new clip starts from the pet's own `idle`. Its lowest point is clamped to the idle's ground line (checked to ±7 mm).
4. **Compression.**
   - Every new GLB uses meshopt (`gltf-transform meshopt --level high`).
   - World pieces, patrons and gems have WebP textures, quality 82. **KTX2 was not possible**: there is no encoder on this machine (see the owner list).
   - Pets keep JPEG, as the other pets do.

## QA gates

| Gate | How it was checked | Result |
| --- | --- | --- |
| Concept | Contact sheets checked against each row of MISSING-MODELS.md | 35/35, no re-rolls |
| Model | Silhouette renders ([`npc_all2`](asset-pipeline/metaverse-hub/qa/npc_all2.jpg), [`world_sheet`](asset-pipeline/metaverse-hub/qa/world_sheet.jpg)); triangles and texture sizes read from each GLB | All within budget (table below) |
| Rig | Patrons: 24-joint Meshy rig with the markers. Pets: the existing rigs | 8 patrons and 18 pets pass |
| Animation | Clip names and lengths read from the GLBs. Loops and ground contact checked in Blender contact sheets (`qa/pets_clips`, `spark_clips`, `honk_clips`, `clips_*`) and by the lowest mesh point per key | All pass |
| In game | Dev build (`?e2e=1`, offline guest) in the built-in browser, a screenshot per row ([`ingame/`](asset-pipeline/metaverse-hub/ingame/)) | 42 rows plus the Hall door |
| Repo checks | `npm run lint`, `npm run typecheck`, `npm test`, `npm run build` (runs `check-realm-assets` and `check-prod-bundle`) | All pass. The build needs `VITE_NAKAMA_SERVER_KEY`; it was run with Nakama's public dev key `defaultkey`. `npm run test:dup` was not run (it needs Nakama). |

## Status

The tris and KB columns give LOD0 / LOD1. KB is the file size on disk.

### Pets

| Row | Model | Tris | KB | 3D source | Animations | In game |
| --- | --- | --- | --- | --- | --- | --- |
| Four Lights Sproto | `pets/pet_four_lights_sproto` | 5,800 / 2,000 | 885 / 158 | H3.1 + base rig | idle 4.0, follow_walk 1.0, follow_run 0.6, idle_trick 1.5, sit_enter 0.4, sit 4.0, emote_happy 1.5, emote_dance 2.0, spawn_poof 0.5 | [pets-1](asset-pipeline/metaverse-hub/ingame/pets-1-spark-fourlights-baby-honk.jpg) PASS |
| Baby Sproto | `pet_baby_sproto` | 5,800 / 2,000 | 857 / 157 | same | same nine | pets-1 PASS |
| Honk Sproto | `pet_honk_sproto` | 5,800 / 2,000 | 866 / 159 | same | same nine | pets-1 PASS |
| Spiral Sproto | `pet_spiral_sproto` | 5,800 / 2,000 | 903 / 163 | same | same nine | [pets-2](asset-pipeline/metaverse-hub/ingame/pets-2-spiral-mecha-conehead-presidential.jpg) PASS |
| Mecha Sproto | `pet_mecha_sproto` | 5,800 / 2,000 | 1,151 / 176 | same | same nine | pets-2 PASS |
| Conehead Sproto | `pet_conehead_sproto` | 5,800 / 2,000 | 767 / 157 | same | same nine | pets-2 PASS |
| Presidential Sproto | `pet_presidential_sproto` | 5,800 / 2,000 | 758 / 157 | same | same nine | pets-2 PASS |
| Moon Sproto | `pet_moon_sproto` | 5,800 / 2,000 | 903 / 158 | same | same nine | [pets-3](asset-pipeline/metaverse-hub/ingame/pets-3-moon-hopium-coom.jpg) PASS |
| Hopium Sproto | `pet_hopium_sproto` | 5,800 / 2,000 | 844 / 161 | same | same nine | pets-3 PASS |
| Coom Sproto | `pet_coom_sproto` | 5,800 / 2,000 | 887 / 166 | same | same nine | pets-3 PASS |
| Spark (starter) | `pet_starter` | 5,000 / 2,000 | 587 / 44 | H3.1, node-animated | the same nine, on the body node | pets-1 PASS |
| Fighter Pet | `pet_fighter` | 5,900 / unchanged | 1,123 / 458 | existing + new clips | **+** sit_enter 0.4, sit 4.0, spawn_poof 0.5, emote_happy 1.5, emote_dance 2.0 (idle, follow_*, idle_trick kept) | [clips-sit](asset-pipeline/metaverse-hub/ingame/pets-clips-sit-mixamo.jpg), [clips-dance](asset-pipeline/metaverse-hub/ingame/pets-clips-dance.jpg) PASS |
| Mecha Pet | `pet_mecha` | unchanged | 1,672 / 766 | same | same five added; it sits cross-legged at its hover height | clips-sit, clips-dance PASS |
| President Pet | `pet_president` | unchanged | 1,153 / 478 | same | same five | clips-sit, clips-dance PASS |
| Wizard Pet | `pet_wizard` | unchanged | 1,001 / 463 | same | same five | clips-sit PASS |
| Runner Pet | `pet_runner` | unchanged | 1,369 / 522 | same | same five | clips-sit PASS |
| Soldier Pet | `pet_soldier` | unchanged | 1,265 / 515 | same | same five | clips-sit PASS |
| Pepe Bull | `pet_pepe_bull` | **6,000 / 2,000** (was 18,358 / 4,415) | 669 / 311 | existing, decimated | **+** idle_trick 1.2, sit_enter 0.4, sit 4.0 (a sploot), spawn_poof 0.5, emote_happy 1.5, emote_dance 2.0 | [bull-sploot](asset-pipeline/metaverse-hub/ingame/pets-clips-bull-sploot-speed-sit.jpg) PASS |
| Speed Sproto | `pet_speed_sproto` | unchanged | 650 / 229 | existing + new clip | **+** idle_trick 1.2 (a hop with a full turn) | bull-sploot (seated) PASS |

In game, all 19 pets load through `createPetFollower` and play `spawn_poof` then `idle`.
The 8 pets that gained clips were stepped through the full sequence: `spawn_poof → idle_trick → idle → sit_enter → sit`, plus `emote_dance`.
The other clips of the 11 new pets were checked in the Blender contact sheets ([`pets_clips`](asset-pipeline/metaverse-hub/qa/pets_clips.jpg), [`spark_clips`](asset-pipeline/metaverse-hub/qa/spark_clips.jpg), [`honk_clips`](asset-pipeline/metaverse-hub/qa/honk_clips.jpg)).

### Bar and plaza

| Row | Model (`world/v2/web/`) | Tris | KB | 3D source | Animations | In game |
| --- | --- | --- | --- | --- | --- | --- |
| Relic orbit gems (8) | `relic_gems.glb`, nodes `gem_hpos` … `gem_scale` | 8 × 300 | 78 | H3.1 ×8 | Static mesh. The orbit code spins and bobs them. | [relic-gems-orbit](asset-pipeline/metaverse-hub/ingame/relic-gems-orbit.jpg) PASS |
| Patron Little Blue | `npc_patron_little_blue` | 8,999 / 3,000 | 227 / 109 | H3.1 + Meshy rig | idle 4.0 (loop) | [patron-little-blue](asset-pipeline/metaverse-hub/ingame/patron-little-blue.jpg) PASS |
| Patron Stool Regular | `npc_patron_stool_regular` | 9,000 / 3,000 | 243 / 117 | same | idle 4.0 | [patrons-stool-awakened](asset-pipeline/metaverse-hub/ingame/patrons-stool-awakened.jpg) PASS |
| Patron Foosball Player | `npc_patron_foosball_player` | 9,000 / 3,000 | 282 / 134 | same | idle 4.0 | [patron-foosball](asset-pipeline/metaverse-hub/ingame/patron-foosball.jpg) PASS |
| Patron Darts Regular | `npc_patron_darts_regular` | 9,000 / 3,000 | 245 / 126 | same | idle 4.0 | [patron-darts](asset-pipeline/metaverse-hub/ingame/patron-darts.jpg) PASS |
| Patron Awakened Sproto | `npc_patron_awakened_sproto` | 9,000 / 2,999 | 223 / 113 | same | idle 4.0 | patrons-stool-awakened PASS |
| Patron Plaza Wizard | `npc_patron_plaza_wizard` | 8,999 / 2,999 | 237 / 115 | same | idle 4.0 | [patron-plaza-wizard](asset-pipeline/metaverse-hub/ingame/patron-plaza-wizard.jpg) PASS |
| Patron Grey Suit | `npc_patron_grey_suit` | 8,999 / 3,000 | 201 / 101 | same | idle 4.0 | [patron-grey-suit](asset-pipeline/metaverse-hub/ingame/patron-grey-suit.jpg) PASS |
| Patron Rugger | `npc_patron_rugger` | 9,000 / 3,000 | 221 / 119 | same | idle 4.0 | [patron-rugger](asset-pipeline/metaverse-hub/ingame/patron-rugger.jpg) PASS |
| Saga door: V-coin slot | `I10-vcoin-slot` | 3,000 / 800 | 155 / 58 | H3.1 | Static. The code drives its glow (closed 0.12, open 0.85). | [saga-vcoin-slot-and-belt](asset-pipeline/metaverse-hub/ingame/saga-vcoin-slot-and-belt.jpg) PASS |
| Saga door: quantum door | `I11-quantum-door` | 5,162 / 1,500 | 117 / 42 | H3.1 | Static, glow driven as above | [bar-bezel-and-quantum-door](asset-pipeline/metaverse-hub/ingame/bar-bezel-and-quantum-door.jpg) PASS |
| Saga door: hatchery shell | `I12-hatchery-shell` | 4,000 / 1,000 | 108 / 42 | H3.1 | Static, glow driven as above | [saga-hatchery](asset-pipeline/metaverse-hub/ingame/saga-hatchery.jpg) PASS |
| Tidebreaker Belt and plinth | `I13-tidebreaker-belt` (`_belt` 4,365 + `_plinth` 1,401) | 5,766 / 1,498 | 133 / 50 | H3.1 | Static. When owned, the code sways the belt and lights it cyan. | [belt-locked](asset-pipeline/metaverse-hub/ingame/belt-locked.jpg), [belt-owned](asset-pipeline/metaverse-hub/ingame/belt-owned.jpg) PASS |
| Hall of Champions: door | `H1-hall-door` | 7,998 / 2,000 | 201 / 64 | H3.1 | Static architecture. The code paints the plaque and seal. | [hall-door-statue-hidden](asset-pipeline/metaverse-hub/ingame/hall-door-statue-hidden.jpg) PASS, but see the owner list |
| Hall of Champions: room | none | | | | | **Parked**: the room cannot be visited (`HALL_SPAWN` is unused) |
| Bar leaderboard bezel | `I14-leaderboard-bezel` | 2,108 / 800 | 161 / 67 | H3.1 | Static frame round the live board; motion would fight the board | bar-bezel-and-quantum-door PASS |
| Sproutvale building | `V1-sproutvale` | 20,000 / 5,000 | 321 / 88 | H3.1 | Static architecture at plaza distance (like the other `part()` buildings) | [places-paddock-sproutvale](asset-pipeline/metaverse-hub/ingame/places-paddock-sproutvale.jpg) PASS |
| The Paddock building | `R1-paddock` | 20,000 / 5,000 | 279 / 97 | H3.1 | Static architecture, as above | places-paddock-sproutvale PASS |

### Avatars and wearables

| Row | Status | Why |
| --- | --- | --- |
| Duel-cast avatars without `jog` / `dash` (8): Big Obama, Hex Sahil, Mega Tinubu, Midget II, Sahil, Sahil II, Tinubu, Tinubu II | **No change needed** | They share the wizard's skeleton, and `rig/locomotion.ts` retargets the wizard's `jog` and `dash` onto them at load. That is the documented design (`config.ts:177-183`), and the clips the code asks for do play. Baking them into 8 files would duplicate the wizard's clips. |
| Avatar emote clips `wave`, `dance`, `cheer` | **Parked** | No code plays them. Keys 1–3 float a text line instead (`emotes.ts`). The clips only matter once emotes get animations. |
| Verse-store wearables (6): clown nose, Hopium hoodie, Moonward hat, Sproto plush, Presidential suit, 10inu robe | **Parked** | Nothing could show them. The avatar look has no outfit, head, back or face slot (`look.ts`), the avatars have no sockets beyond `socket_staff`, and no loader exists. |

## Code changes

- **Patrons.**
  - `realms/plaza/patrons.ts`: `PATRON_MODEL`, `PATRON_HEIGHT`, `CLUB_PATRON_YAW`, `PLAZA_WIZARD_YAW`, and `PatronBuild.node / addTicker / fallback / update`.
  - The code-drawn figure stays as the fallback.
  - `realms/plaza/art.ts` `dressPatrons` loads each patron with `SkeletonUtils.clone` and plays `idle` from a random phase.
  - Height is read from the `nameplate` marker. `Box3` on a skinned mesh reads wrong before the first skeleton update.
  - The outside greeters now face the plaza.
- **Saga doors.** `saga-doors.ts` adds `primitive(id)` and `addGlow`, and `setOpen` drives the glow.
- **Belt.** `arcade.ts` loads `I13`, fits the plinth and belt with `v2/fit.ts`, and hides the primitives.
- **Bezel and Hall door.** `art.ts` handles both. `hallOfChampions.ts` names the old frame `m3-hall-frame` so it can be hidden.
- **Place buildings.**
  - `building-colliders.ts` adds `PLACE_BUILDINGS`, `placeBuildingPose` and `placeBuildingBoxes`.
  - `plaza-collider.ts` adds one solid box per building.
  - `content.ts` loads them at LOD1 and upgrades them to LOD0 when the player comes within half of `NEAR`.
- **Relic gems.**
  - `m3/orbitGems.ts` `setGemModels` builds one InstancedMesh per gem; `m3/gemModels.ts` loads them; `core/engine.ts` calls it.
  - `M3_DRAW_CALLS.orbitGems` goes from 1 to 8.
- Every loader catches its own failure and keeps the code-drawn stand-in.

## Credits

| Tool | Jobs | Credits |
| --- | --- | --- |
| Higgsfield `generate_image` auto (GPT Image 2.6), 2K | 35 | 70 |
| Higgsfield `tripo_h3_1_image_to_3d` standard | 36 (1 failed and refunded) | 315 |
| Higgsfield `3d_rigging` (Meshy), rig only | 7 | 35 |
| Higgsfield `3d_rigging` (Meshy), with idle (Little Blue; the idle was rejected) | 1 | 8 |
| Tripo MCP `image_to_model` | 1 (refused: balance 0) | 0 |
| **Total** | | **428** (1,938 → 1,510) |

Every job is in `~/games/.asset-ledger.csv`. The balance never went below 1,500.

## Not checked

- `npm run test:dup` was not run: it needs Nakama.
- Real multiplayer was not tested. Remote players' pets use LOD1, which was not looked at in game. Its clips are the same as LOD0's.
- The patrons' and places' LOD1 files were checked in Blender only. The patrons load LOD0 (see the owner list).
- Mobile frame rate was not measured. The gems add 7 draw calls; the patrons add 8 skinned meshes of 9,000 tris when the Bar is open.

## For the owner to decide

1. **Re-encode the world pieces to KTX2.**
   - They ship WebP (`EXT_texture_webp`, quality 82, the same as `I9-neon-sign`) with meshopt. There is no KTX2 encoder on this machine: no `toktx`, `basisu` or `gltfpack`, and downloading one needs your approval.
   - Files, all in `apps/hub/public/world/v2/web/`, each with its `-lod1.glb` except `relic_gems.glb`:
     - World pieces: `H1-hall-door.glb`, `I10-vcoin-slot.glb`, `I11-quantum-door.glb`, `I12-hatchery-shell.glb`, `I13-tidebreaker-belt.glb`, `I14-leaderboard-bezel.glb`, `R1-paddock.glb`, `V1-sproutvale.glb`.
     - Also on WebP: `relic_gems.glb` and the eight `npc_patron_*.glb`.
   - Once an encoder is approved, re-encode them as a follow-up with `gltfpack -tc`, or `gltf-transform etc1s` / `uastc`.
2. **The Hall door is hidden by the statue.**
   - The door stands at (0, 3.9, 4.2), inside the Sproto statue's base. It shows only with the statue hidden (the in-game shot hides the statue).
   - The old box frame was in the same place, so this predates the batch. Move the door or the statue.
   - The Hall room stays parked until walking in is wired.
3. **Wearables.** They need an equip system (look slots, sockets, a loader) before models make sense.
4. **Duel-cast `jog` / `dash`.** The runtime retarget works. Should they be baked into the 8 avatar files anyway, for example to drop the retarget at load?
5. **Pet file sizes.**
   - The merged clips are stored as float data: each Mixamo pet's LOD0 grew 165–190 KB and its LOD1 120–165 KB, even with the LOD1 ORM at 256.
   - A meshopt FILTER pass would save about 50 KB more, but it would also re-quantize the normals (f32 to i8). It was left lossless.
6. **Pose choices.**
   - The Mecha Pet sits cross-legged in the air at its hover height.
   - The Pepe Bull "sits" in a sploot (forelegs forward, hind legs back).
   - The Mixamo pets sit with their legs forward.
   - Clip lengths follow the contract.
7. **Patron facing.** `CLUB_PATRON_YAW` was set by eye from the in-game shots, so that each club patron faces its game or the bar. The Plaza Wizard faces the spawn point, and the greeters face the plaza.
8. **Patron LOD1 files are shipped but not loaded.** The Bar is small, so `dressPatrons` loads LOD0, as Sprotel does. Keep them for later, or delete them.
9. **Meshy idle.** It turned the whole body, so every patron uses a procedural Blender idle instead. A hand-made or mocap idle would read better close up.
10. **Place buildings.**
    - Sproutvale and The Paddock stand 12 m behind their rings, 11 m wide, facing the statue. The size was picked so they don't touch each other or the Bar's fence.
    - The models' own proportions were kept.
11. **Pet heights.**
    - Costume pets keep the 0.6 m base body, matched by the nose. Hats and props add to that height.
    - Baby Sproto is at size 0.48.
    - Decide whether the contract's 0.6 m means body or overall height.
12. **Not deployable yet.** `pet_duelist_sproto` and `pet_sproto_pup` have models but are not in `server/data/follower-pets.json`, so the Pets menu still says "Model soon". That is wiring, not art.
13. **Unowned belt colour.** The belt is grey-violet `#8f8a96` until owned. It was `#6a6670`, which read as a black blob.

## Commits

On `claude/missing-models-3d-assets-5dad51`, after `6fe3fb5` (the audit):

1. `02877fc` Pets: model the ten Sproto costume pets on the shared sproto16 rig
2. `8f8b15e` Spark: model the starter pet and drop the code-drawn orb
3. `c65b5a2` Tools: Blender scripts for world pieces, patrons, Relic gems and pet clips
4. `e7d16a1` Relics: model the eight orbit gems
5. `d7ab482` Plaza: model the Bar patrons, saga doors, belt, bezel, Hall door and two place buildings
6. `cc1ab7d` Pets: add the missing contract clips to eight shipped pets
7. This report, its concepts, QA sheets and in-game shots
