# Missing models in the plaza

Date: 2026-12-10. Checked against `main` at `7cfc4ea5abc3c1d28890f8ca62993302a805ada7`
("Server: guarded hub RPCs answer errors as JSON bodies, no stackTrace (SRV-017) (#248)").

**How this was found.** Scope is the plaza client only (`apps/hub/src/`, `apps/hub/public/`); the game
repos and `server/` are out of scope, though `server/data/follower-pets.json` and
`server/modules/src/{pets,store}.ts` were read to confirm which pet and item ids the plaza can be
handed. Every model path in the source (`.glb`, `.gltf`, `.fbx`, `.obj`, `.vrm`, string literals, the
`part()` / `instanced()` names in `v2/core.ts`, and `v2/pets.json`) was checked against the files under
`apps/hub/public/world/`, LOD0 and `-lod1` both. Then every `new *Geometry(` in `apps/hub/src` was read
to separate code-built stand-ins from intended effects, and the source was searched for
`placeholder`, `stand-in`, `primitive`, `fallback`, `TODO` and "Model soon". The clips in every avatar,
pet, staff and NPC GLB were read from each file's glTF JSON chunk with node and compared with the clip
names `avatar.ts`, `rig/locomotion.ts`, `v2/pets.ts` and `realms/plaza/sprotel-npc.ts` ask for, and with
the `m6-pet-v1` contract in `v2/pets.json`. Last, the model claims in `README.md`, `docs/` and
`apps/hub/src/m3/README.md` were checked against the code. Nothing was checked in a running browser.

Commands used for the evidence below, run from the repo root:

```bash
# Clip names in GLBs
node -e 'const fs=require("fs");for(const f of process.argv.slice(1)){const b=fs.readFileSync(f);const j=JSON.parse(b.toString("utf8",20,20+b.readUInt32LE(12)));console.log(f.split("/").pop(),(j.animations||[]).map(a=>a.name).join(","))}' apps/hub/public/world/v2/avatar/*.glb apps/hub/public/world/v2/pets/*.glb
# Triangle count of a GLB
node -e 'const fs=require("fs");for(const f of process.argv.slice(1)){const b=fs.readFileSync(f);const j=JSON.parse(b.toString("utf8",20,20+b.readUInt32LE(12)));let t=0;for(const m of j.meshes)for(const p of m.primitives)t+=j.accessors[p.indices??p.attributes.POSITION].count/3;console.log(f.split("/").pop(),t)}' apps/hub/public/world/v2/pets/pet_pepe_bull*.glb
```

## Summary

No file the code loads is missing: all 26 avatars, 8 staffs, 13 `pets.json` entries (LOD0 and LOD1),
the 22 `part()` / `instanced()` world pieces (LOD0 and LOD1), the Bar interior, the neon sign, Sprotel
and `portal-gate.glb` are on disk. What the plaza lacks is art that has no file and no path yet, art drawn
with code-built stand-ins, and GLBs short of clips.

By model: **16 file missing** (no file and no path), **25 placeholder**, **17 partial**. 58 in all.

| Model | Kind | Status | Where in the plaza |
| --- | --- | --- | --- |
| [Sproto pets with no model](#1-sproto-pets-with-no-model-10): Four Lights, Baby, Honk, Spiral, Mecha, Conehead, Presidential, Moon, Hopium and Coom Sproto (10) | pet | file missing | Menu → Pets, "Model soon" on an owned card; never follows |
| [Hub Verse-store wearables](#2-hub-verse-store-wearables-6): Hopium hoodie, Presidential suit, 10inu robe, Moonward hat, Sproto plush, clown nose (6) | wearable | file missing | Nowhere: the plaza has no code that draws them |
| [Spark, the starter pet](#3-spark-the-starter-pet) | pet | placeholder | Follows every new account and every guest |
| [Relic orbit gems](#4-relic-orbit-gems-8) `gem_hpos` … `gem_scale` (8) | Relic cosmetic | placeholder | Orbit any avatar that owns Relics |
| [Patron NPCs](#5-patron-npcs-8): Little Blue, Stool Regular, Foosball Player, Darts Regular, Awakened Sproto, Plaza Wizard, Grey Suit, Rugger (8) | NPC | placeholder | Five in the Bar, three on the plaza |
| [Saga doors](#6-saga-doors-3): V-coin slot, quantum door, hatchery shell (3) | prop | placeholder | Bar, back-left corner |
| [Tidebreaker Belt trophy and plinth](#7-tidebreaker-belt-trophy-and-plinth) | prop / Relic | placeholder | Bar, beside the arcade cabinet |
| [Hall of Champions](#8-hall-of-champions) | building | placeholder | Door on the monument's top tier; the room is unreachable |
| [Bar leaderboard bezel](#9-bar-leaderboard-bezel) | prop | placeholder | Bar, frame of the wall scoreboard |
| [Sproutvale building (Sproto Open World)](#10-sproutvale-and-the-paddock-buildings) | building | placeholder | Ring left of the Bar's avenue |
| [The Paddock building (Sproto Racer)](#10-sproutvale-and-the-paddock-buildings) | building | placeholder | Ring 10 m past Sproutvale |
| [Duel-cast avatars without `jog` / `dash`](#11-duel-cast-avatars-without-jog-and-dash-8): Big Obama, Hex Sahil, Mega Tinubu, Midget II, Sahil, Sahil II, Tinubu, Tinubu II (8) | avatar | partial (clips) | Any of them picked in the avatar menu |
| [Avatar emote clips `wave`, `dance`, `cheer`](#12-avatar-emote-clips) (all 26 avatars, counted once) | avatar | partial (clips) | Keys 1, 2, 3 |
| [Relic pets short of contract clips](#13-pets-short-of-contract-clips-8): Fighter, Mecha, President, Wizard, Runner, Soldier Pet (6) | pet | partial (clips) | Following an owner who stands still |
| [Pepe Bull](#13-pets-short-of-contract-clips-8) | pet | partial (clips; over the triangle budget) | Following an owner |
| [Speed Sproto](#13-pets-short-of-contract-clips-8) | pet | partial (clips) | Following an owner who stands still |

"Partial" means the GLB exists but lacks clips the code or the repo's contract expects. No model lacks
an LOD file it is loaded with.

How to see things: `npm run dev`, then open `/hub/` (README: `http://127.0.0.1:5173/hub/`). In a dev build
`?pet=<id>` previews any id in `v2/pets.json` or `pet_starter` (`apps/hub/src/core/shell.ts:183-186`),
and the Hall door opens with stub champions (`apps/hub/src/realms/plaza/content.ts:363-370`). The Bar is
entered through its street door on the plaza.

---

## 1. Sproto pets with no model (10)

**Expected asset.** No path exists in the repo for these ids. The plaza's convention is
`apps/hub/public/world/v2/pets/pet_<name>.glb` (LOD0) plus `pet_<name>-lod1.glb`
(`apps/hub/src/v2/pets.ts:13-20`), each with an entry in `apps/hub/src/v2/pets.json`, and a row in
`server/data/follower-pets.json` so the id becomes deployable (`apps/hub/src/v2/pets.ts:33-34`,
`apps/hub/src/core/shell.ts:482`). Spec from the `m6-pet-v1` contract (`apps/hub/src/v2/pets.json:3-70`):
metres, +Y up, +Z forward, origin on the ground; height 0.6 m for a Sproto (0.45 m for the pup body);
LOD0 at most 6000 triangles with base + ORM + normal at 1024 (costume at most 512); LOD1 1800-2200
triangles, base 512 + ORM 256, no normal map; LOD switch at 12 m; `EXT_meshopt_compression`, no KTX2;
clips `idle`, `follow_walk`, `follow_run`, `idle_trick`, `sit_enter`, `sit`, `emote_happy`,
`emote_dance`, `spawn_poof`, plus an additive `pet_<name>_parts` loop when the pet has moving parts.
`pet_sproto_base.glb` is the shared Sproto rig meant for these costumes (`apps/hub/src/v2/pets.json:122-137`).

| Pet id | Name | How it is earned (menu line) |
| --- | --- | --- |
| `pet_four_lights_sproto` | Four Lights Sproto | Own all four Relics (`apps/hub/src/menu.ts:66`) |
| `pet_baby_sproto` | Baby Sproto | First Ticket exchange (`menu.ts:67`) |
| `pet_honk_sproto` | Honk Sproto | HPOS10I Retro Rush Hills act 2 (`menu.ts:68`) |
| `pet_spiral_sproto` | Spiral Sproto | HPOS10I Wizard Academy act 2 (`menu.ts:69`) |
| `pet_mecha_sproto` | Mecha Sproto | NOBU, defeat the Bird (`menu.ts:70`) |
| `pet_conehead_sproto` | Conehead Sproto | NOBU, defeat the Cat (`menu.ts:71`) |
| `pet_presidential_sproto` | Presidential Sproto | Sproto Duel, defeat Obama (`menu.ts:72`) |
| `pet_moon_sproto` | Moon Sproto | People's Bitcoin Moonward quest (`menu.ts:73`) |
| `pet_hopium_sproto` | Hopium Sproto | Store, 300 Verse (`menu.ts:75`, `apps/hub/src/v2/store-info.ts:9-12`) |
| `pet_coom_sproto` | Coom Sproto | Store, 500 Verse (`menu.ts:76`, `store-info.ts:9-12`) |

All ten are in the server catalog (`server/modules/src/pets.ts:35-56`), so an account can own them.

**Drawn today.** Nothing. An owned card that is not deployable shows the badge "Model soon" instead of a
Deploy button (`apps/hub/src/menu.ts:655-660`, `:684`).

**How to see it.** Sign in with an account that owns one of these ids, open Menu → Pets. In dev,
`?pet=pet_honk_sproto` logs `[pets] unknown pet id` and shows nothing (`apps/hub/src/v2/pets.ts:262`).

**Evidence.** `ls apps/hub/public/world/v2/pets/` has none of these names;
`grep -n "pet_honk_sproto" apps/hub/src/v2/pets.json server/data/follower-pets.json` finds nothing.
The plan's finding F29 (`docs/plans/2026-11-09-gameplay-improvement-plan.md:171`) is still true; see
"Checked and fine" for the two pets it counted that do have a model.

## 2. Hub Verse-store wearables (6)

**Expected asset.** No path, no spec, no loader. The server store catalog lists hub items of kind
`outfit`, `head`, `back` and `face` (`server/modules/src/store.ts:33-53`, seeded per
`docs/m7-server-prep.md:139-160`):

| Item id | Kind | Price (Verse) |
| --- | --- | --- |
| `hub_face_clown_nose` | face | 50 |
| `hub_outfit_hopium_hoodie` | outfit | 150 |
| `hub_head_moonward_hat` | head | 200 |
| `hub_back_sproto_plush` | back | 200 |
| `hub_outfit_presidential_suit` | outfit | 450 |
| `hub_outfit_10inu_robe` | outfit | 1000 |

The same catalog's `hub_trail_*`, `hub_portal_terminal_glitch`, titles, nameplate and emotes are
effects or text, not models, and are not counted.

**Drawn today.** Nothing. The avatar look has only `character`, `staff`, `name` and `aura`
(`apps/hub/src/look.ts:8-18`); the avatars carry only a `socket_staff` mount; and the plaza has no Verse
store panel (`apps/hub/src/realms/plaza/content.ts:78`).

**How to see it.** It cannot be seen in the plaza.

**Evidence.** `grep -rnE "hub_(outfit|head|back|face)_" apps/hub/src` finds nothing.

## 3. Spark, the starter pet

**Expected asset.** None named. The catalog row is `"model": "primitive:orb"`, size 0.45
(`server/data/follower-pets.json:2-11`); `docs/follower-pets.md:18` lists its art as "Primitive orb".
If it gets a model, the `m6-pet-v1` contract in section 1 applies.

**Drawn today.** A pale blue `SphereGeometry` that bobs; no clips (`apps/hub/src/v2/pets.ts:153-156`,
`:257-259`, `:338-341`), shown at twice size (`apps/hub/src/core/pet-motion.ts:4`).

**How to see it.** Any new account or guest: it follows the avatar from spawn
(`apps/hub/src/v2/pets.ts:26-27`, `apps/hub/src/core/shell.ts:186`). In dev, `?pet=pet_starter`.

**Evidence.** The lines above.

## 4. Relic orbit gems (8)

**Expected asset.** One gem mesh per Relic, named in `RELIC_GEMS`: `gem_hpos`, `gem_pb`, `gem_nobu`,
`gem_duel`, `gem_fighter`, `gem_coin`, `gem_anchor`, `gem_scale`, each with a socket name
(`socket_orbit`, `socket_back`, `socket_shoulder_R`, `socket_head`, `socket_waist`), orbit radius, height
and speed (`apps/hub/src/m3/types.ts:11-32`). No path or size budget is in the repo.
`apps/hub/src/m3/README.md:63` says to replace the stand-in with "Four relic gem meshes"; the list has
since grown to eight.

**Drawn today.** One instanced `OctahedronGeometry(0.14)` in a white `MeshBasicMaterial`, tinted per
Relic (`apps/hub/src/m3/orbitGems.ts:21-31`), mounted for up to 32 avatars
(`apps/hub/src/core/engine.ts:130`). No avatar GLB has the `socket_*` nodes other than the wizard's
`socket_staff`, and nothing in `apps/hub/src` reads the `socket` or `gem` fields.

**How to see it.** Own any Relic, or in dev, where stub avatars with gems are added
(`apps/hub/src/realms/plaza/content.ts:363-366`).

**Evidence.** `grep -rn "\.gem\b\|gem\.socket" apps/hub/src` finds nothing.

## 5. Patron NPCs (8)

**Expected asset.** No path or spec. Names and spots are in `apps/hub/src/realms/plaza/patrons.ts:12-37`.
Art direction (not a model spec): "Same family as the wizard and Sprotel"
(`docs/cutscene-art/STYLE_GUIDE.md:63`). The only NPC contract in the repo is Sprotel's `hub-npc-v1`
(`apps/hub/src/v2/sprotel.meta.json`: origin between the feet, +Z forward, capsule collision, interact
sphere, look-at bones), which a patron model would presumably follow.

**Drawn today.** A `CylinderGeometry(0.22, 0.26, 0.85)` body and a `SphereGeometry(0.2)` head in one flat
colour per patron (`patrons.ts:136-158`), about 1.5 m tall, with no rig or clips. `STYLE_GUIDE.md:63`
says the same.

**How to see it.** Inside the Bar: Little Blue, Stool Regular, Foosball Player and Darts Regular always;
Awakened Sproto once the Tidebreaker Belt is owned or after `#from=sproto-fighter`
(`patrons.ts:98-104`, spots `:14-23`). On the plaza: the Plaza Wizard south of the statue until the Four
Lights are owned (`:26`, `:100`); the Grey Suit at the Bar door after `#from=peoples-bitcoin`; the Rugger
after `#from=sproto` (`:101-102`, placed by `content.ts:334-350`).

**Evidence.** `patrons.ts:147-158`, `:165-204`; `content.ts:251-252`, `:416-417`.

## 6. Saga doors (3)

**Expected asset.** No path or spec. The code says: "Primitive stand-ins. Art can replace the meshes; the
anchors stay on these spots." (`apps/hub/src/realms/plaza/saga-doors.ts:123`). Spots, club-local metres:
V-coin slot (-7.35, 12.33), quantum door (-9.9, 12.15), hatchery (-8.8, 6.8) (`saga-doors.ts:62-66`).
`docs/cutscene-art/STYLE_GUIDE.md:49-57` gives their colours for art.

**Drawn today.** `vcoin-slot`, a 0.28 x 0.42 x 0.08 m box; `quantum-door`, a 1.15 x 2.15 x 0.12 m box;
`hatchery-shell`, a 0.72 m sphere scaled (1, 1.25, 0.82). Emissive rises when the gate opens
(`saga-doors.ts:124-170`).

**How to see it.** Enter the Bar and walk to the back-left corner, near the arcade cabinet; E examines
each (`content.ts:284-292`).

**Evidence.** `saga-doors.ts:130`, `:138`, `:146`.

## 7. Tidebreaker Belt trophy and plinth

**Expected asset.** No path or spec in the repo. `docs/tidebreaker-belt-assets.md` covers only the
Belt's unlock items in the other games and the hub staff, not this trophy.

**Drawn today.** "Primitive belt: a flattened gold loop with a centre plate": a `TorusGeometry(0.17)`
scaled flat, a cylinder plate and two box studs (`apps/hub/src/realms/plaza/arcade.ts:84-101`), on a
0.5 x 1.05 x 0.5 m box plinth (`arcade.ts:108-112`, size from
`apps/hub/src/realms/plaza/arcade-layout.ts:21`). Grey until the Belt is owned, then gold, cyan and
swaying (`arcade.ts:122-133`).

**How to see it.** Enter the Bar; it stands beside the arcade cabinet on the back wall.

**Evidence.** The lines above.

## 8. Hall of Champions

**Expected asset.** No path or spec. `apps/hub/src/m3/README.md:69-75` lists the stand-ins to replace:
the room (`m3-hall-shell`), roster, gems, arch, seal, plaque and beam.

**Drawn today.** The door is two box posts, a box lintel, a dark seal plane and a canvas plaque
(`apps/hub/src/realms/plaza/hallOfChampions.ts:100-131`). The room is one merged box shell with
instanced octahedron gems (`:63-98`, `:265-300`) at y = -600 (`:20`).

**How to see it.** The door stands on the monument's top tier, south side (`hallOfChampions.ts:26`). The
room cannot be visited: `HALL_SPAWN` (`:29-34`) is exported but never used, and `m3/README.md:9` says
walking in is not wired.

**Evidence.** `grep -rn HALL_SPAWN apps/hub/src` finds only the definition and its re-export in
`m3/index.ts`.

## 9. Bar leaderboard bezel

**Expected asset.** No path or spec. `apps/hub/src/m3/README.md:76` lists `m3-bar-bezel` as a stand-in
for the "Screen frame on the bar wall".

**Drawn today.** A pink 5.05 x 2.9 x 0.12 m `BoxGeometry` behind the canvas screen
(`apps/hub/src/realms/plaza/barLeaderboard.ts:62-66`), mounted on the Bar's `leaderboard_tv` marker at
0.55 scale (`content.ts:405-408`).

**How to see it.** Enter the Bar while live boards are on (always in dev) (`content.ts:641`).

**Evidence.** The lines above.

## 10. Sproutvale and The Paddock buildings

**Expected asset.** No path or spec. Every portal has a `place`, described as "Placeholder building around
the portal. Final models come later." (`apps/hub/src/config.ts:13`). Sproto Open World's place is
Sproutvale and Sproto Racer's is The Paddock (`apps/hub/src/realms/plaza/config.ts:28-30`). The other
four places have building models (castle, White House, Green Hill, Kennel), and the Bar has its own
(`content.ts:169-175`).

**Drawn today.** Only what every ring gets: two box posts and a sign, "A marked walk-through entrance"
(`apps/hub/src/realms/plaza/buildings.ts:40-59`, `content.ts:178`), plus the canvas label
(`apps/hub/src/m3/livingPortals.ts:380-422`). There is no building slot for either.

**How to see it.** Walk to the ring 10 m of arc left of the Bar's avenue (Sproutvale) and the one 10 m
further on (The Paddock) (`realms/plaza/config.ts:9-20`; `README.md:112`).

**Evidence.** `grep -n "key: '" apps/hub/src/realms/plaza/content.ts` lists five slots and neither place.

## 11. Duel-cast avatars without `jog` and `dash` (8)

**Expected asset.** `apps/hub/public/world/v2/avatar/{bigobama,hexsahil,megatinubu,midget2,sahil,sahil2,tinubu,tinubu2}.glb`.
Clips the code plays for walk and sprint: `jog` and `dash` (`apps/hub/src/config.ts:177-188`,
`apps/hub/src/avatar.ts:604-608`); also `idle`, and `jump` for the air pose (`avatar.ts:677-681`). No
triangle or texture budget for avatars is in the repo.

**Drawn today.** Each has `idle`, `run`, `jump` and its duel clips, but no `jog` or `dash`. Because each
is on the wizard's skeleton, `rig/locomotion.ts` retargets the wizard's `jog` and `dash` onto it at load
(`apps/hub/src/rig/locomotion.ts:10-60`, `:91-113`; called from `avatar.ts:163-168`). This is the
documented design (`config.ts:177-183`), and it works. Five other duel-skeleton avatars ship baked
`jog` / `dash`: `agent`, `broccoli`, `midget`, `obama`, `obama2`.

**How to see it.** Menu → avatar → pick Sahil (or any of the eight) and walk, then sprint.

**Evidence.** The clip one-liner at the top, run on `apps/hub/public/world/v2/avatar/*.glb`.

## 12. Avatar emote clips

**Expected asset.** Clips `wave`, `dance`, `cheer` on the avatar rigs. The wire format carries them
(`apps/hub/src/net/protocol.ts:17-19`), and the plan says "Clips do not exist"
(`docs/plans/2026-11-09-gameplay-improvement-plan.md:152`, `:346`). No spec beyond the names.

**Drawn today.** No clip. Keys 1, 2, 3 float a text line over the head (`apps/hub/src/emotes.ts:4-6`,
`apps/hub/src/core/shell.ts:815-824`): "Avatar clips can replace the line later."

**How to see it.** Press 1, 2 or 3 in the plaza.

**Evidence.** The clip one-liner on `avatar/*.glb`: no file has `wave`, `dance` or `cheer`. The code does
not ask for these clips today, so this is a gap only if emotes get clips.

## 13. Pets short of contract clips (8)

**Expected asset.** The files under `apps/hub/public/world/v2/pets/`. Clips from the `m6-pet-v1`
contract (`apps/hub/src/v2/pets.json:28-70`). `idle`, `follow_walk` and `follow_run` are always played
(`apps/hub/src/v2/pets.ts:357-364`). The code plays these only when present: `idle_trick` / `idle_trick_2`
(`pets.ts:276`), `sit_enter` then `sit` after 10 s idle (`pets.ts:370-372`), and `spawn_poof` on deploy
(`pets.ts:292`). `emote_happy` and `emote_dance` are in the contract, but `PetFollower.emote()`
(`pets.ts:296`) has no caller.

**Drawn today.** A missing clip is skipped: the pet stays in `idle` instead of sitting, and appears
without a poof.

| File | Missing clips the code would play | Missing, contract only | Other spec gaps |
| --- | --- | --- | --- |
| `pet_fighter.glb` / `-lod1` | `sit_enter`, `sit`, `spawn_poof` | `emote_happy`, `emote_dance` | LOD1 ORM 512 (contract 256) |
| `pet_mecha.glb` / `-lod1` | same | same | same |
| `pet_president.glb` / `-lod1` | same | same | same |
| `pet_wizard.glb` / `-lod1` | same | same | same |
| `pet_runner.glb` / `-lod1` | same | same | same |
| `pet_soldier.glb` / `-lod1` | same | same | same |
| `pet_pepe_bull.glb` / `-lod1` | `idle_trick`, `sit_enter`, `sit`, `spawn_poof` | `emote_happy`, `emote_dance` | LOD0 18,358 triangles (budget 6000); LOD1 4,415 (budget 1800-2200) with a 512 normal map (contract: none) |
| `pet_speed_sproto.glb` / `-lod1` | `idle_trick` | none | none |

`idle_trick_2` is an optional alternate (`pets.json:45`) and is not counted.

**How to see it.** Deploy the pet (Menu → Pets) or preview it in dev with `?pet=pet_fighter`, then
stand still for 10 s: it never sits. Pepe Bull is sold on Sprotel's shelf for 10 Tickets
(`apps/hub/src/v2/store-info.ts:20-22`).

**Evidence.** The clip and triangle one-liners at the top. Texture slots: read `materials` in the glTF
JSON of `pet_fighter-lod1.glb` (base `img0`, ORM `img1`, both 512) and `pet_pepe_bull-lod1.glb` (normal
`img0`).

---

## Shooter-era models still loaded

Sproto Shooter left the hub in #224. Its commit keeps "the Shooter Staff, the Shooter Bot avatar" for
players who have them. Both are still loaded and both files exist:

- `apps/hub/public/world/v2/avatar/shooterbot.glb`, the Shooter Bot avatar, in the picker for everyone
  (`apps/hub/src/config.ts:76`).
- `apps/hub/public/world/v2/staffs/staff_shooter.glb`, the Shooter Staff, unlocked by the Dragon Scale
  (`config.ts:103`, `STAFF_RELICS` at `config.ts:110-113`), which is "No longer earned"
  (`apps/hub/src/core/relics.ts:44-49`).

#82 added `laser`, `monster`, `beast`, `cargolem`, `mole`, `dragon` and others as "the Sproto Shooter
cast"; Blue Monster's and Jade Dragon's picker blurbs still say "Wave-two boss" and "Wave-one boss"
(`config.ts:77`, `:81`). None of these is missing anything the code asks for.

## Code-built on purpose (not counted)

These are drawn from primitives, but nothing in the code or docs calls them a stand-in, or they are
effects or impostors by design:

- Far remote players (capsules) and far remote pets (spheres): one-draw impostors beyond the 6 nearest
  players (`apps/hub/src/remotes.ts:96-113`; README "Multiplayer").
- The six ring entrances: two posts and a sign each, which replaced the `portal-gate.glb` gates in #157
  (`apps/hub/src/realms/plaza/buildings.ts:40-59`). `portal-gate.glb` is now used only for the dev
  sandbox gates (`apps/hub/src/core/gates.ts:6-7`).
- Relic aura (ring and column with canvas textures, `apps/hub/src/avatar.ts:507-551`); monument socket
  markers (`apps/hub/src/realms/plaza/plaza.ts:37-46`); pedestal tiers (`plaza.ts:26-36`); skyline
  boxes (`content.ts:994-1020`); White House flag, pole and coin field, Green Hill loops, platforms and
  waterfall, Bar fence, signpost, bulbs, door arch, Kennel ring (`buildings.ts`); signs and boards
  (canvas planes); the Bar job board (textured box planks, `job-board.ts`).
- The sandbox realm: grey floor and walls (`apps/hub/src/realms/sandbox/index.ts:21-27`), a dev-only test
  room behind `VITE_REALM_GATE_SANDBOX=1` (`content.ts:194`). No world art folder exists for it, and
  none is referenced.

## Checked and fine

- Every model path in the code resolves to a file, LOD0 and `-lod1` where loaded. `blockouts.ts`'
  "Placeholder shells around the plaza portals. ... Final models replace these primitives later."
  (`apps/hub/src/realms/plaza/blockouts.ts:18-22`) is legacy: `createBlockoutGeometry()` has no caller,
  and its colliders feed only `buildCollider()` in `collider.ts`, which only `scripts/sim-capsule.ts:3`
  uses. The live plaza uses `plaza-collider.ts`.
- Sprotel: all four clips the controller asks for (`idle`, `greet`, `talk`, `wipe_glass`) are in
  `npc_sprotel_bitcoin.glb`, as `sprotel.meta.json` says; markers match.
- Staffs: each of the 8 has its `<id>_idle` clip, which `avatar.ts:403` plays. The Fighter's Might staff
  was imported (commit 91fc338, job `bf2c1316`), so the hub row of `docs/tidebreaker-belt-assets.md:5-7`
  ("nothing here is in a repo yet") is out of date for the hub.
- Avatars: all 26 have `idle`, a walk or run, and `jump`. Avatars without an authored `socket_staff`
  get one built at the right hand (`avatar.ts:463-496`); that is a mount point, not a model.
- `pet_duelist_sproto` and `pet_sproto_pup` have GLBs and `pets.json` entries, but they are not in
  `server/data/follower-pets.json`, so the Pets menu shows them as "Model soon" too. That is wiring, not a
  missing model. F29 ("models exist for 11") counts these two.
- `pet_nobu` lacks only the optional `idle_trick_2`. `pet_sproto_base` and `pet_nobu_base` are rigs, not
  pets (`item_id: null`).
- Stale doc claims, now false: `m3/README.md:64-68` (portal rings, beams and fireworks) and `:72`, `:75`
  (hall arch, hall beam) describe objects the plaza no longer draws: the living portals are built with
  `effects: false` (`content.ts:358`), and the hall door is a box frame. `docs/test-lab-plan.md:76` says
  pets have `sit_enter` ... `spawn_poof`; 8 do not (section 13).
- `avatar.ts:621-622` says Blue Monster and Sproto Beast have a walk and no idle; both GLBs now have
  `idle`.

Shipped but never loaded (not missing, listed for clean-up): `I1-bar`, `I2-stool`, `I3-shelf`,
`I4-lamp`, `I6-doors`, `I7-arcade`, `I8-foosball`, `P1-lamp` (each with `-lod1`),
`club-interior-collision.glb` and `npc_sprotel_bitcoin-lod1.glb` under `apps/hub/public/world/v2/web/`;
the LOD0 files of the instanced `B4-table`, `B5-palm`, `G3-palm`, `P2-bench` (`instanced()` loads
`-lod1` unless `useLod1: false`, `apps/hub/src/v2/core.ts:176-177`) and `K2-bone-lod1.glb` (the bones
load LOD0, `buildings.ts:451`).

## Not checked

- Nothing was looked at in a running plaza; "how to see it" comes from the code.
- Whether any Verse-store wearable (section 2) can be bought today: that is server behaviour.
- Texture and triangle budgets for avatars, staffs, buildings and props: the repo states none, so only
  the pets (contract) and Sprotel (meta) were measured against a spec.
- The stale branch `claude/character-animation-polish` (2026-11-09) re-authored the clips of
  `pet_speed_sproto`, `pet_nobu`, `pet_duelist_sproto`, `pet_sproto_pup`, the two base rigs, Sprotel and
  eight Mixamo-cast avatars (`git diff --stat main...claude/character-animation-polish -- apps/hub/public`).
  Whether its Speed Sproto adds `idle_trick` (section 13) was not checked. It does not touch the six
  Mixamo relic pets, Pepe Bull, or the eight avatars in section 11.
