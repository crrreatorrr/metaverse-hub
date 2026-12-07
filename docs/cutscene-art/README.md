# Cutscene artwork briefs — HUB Bar

Artwork planning only. No gameplay code, no dialogue wired into the game, no captions inside pictures. Ken generates the stills in ChatGPT from these prompts. A later change can show the files. This pull request does not merge art into the build and does not change a line of in-game text.

The room is Club HPOS10I, the bar inside the Metaverse Hub plaza: a digital copy of the Nassau club, and the safe house between the other games. This set covers that room and the doors that belong to it. It does not cover the campaigns inside Fighter, Arcade, Duel, Peoples Bitcoin, Racer, Open World, HPOS10I, Nobu, or Coop-Battle.

## What this folder is

| File | Job |
| --- | --- |
| [STYLE_GUIDE.md](STYLE_GUIDE.md) | Measured look, palette, who is a mind and who is a machine, the style anchor |
| [EXISTING_CUTSCENES.md](EXISTING_CUTSCENES.md) | Every story surface the hub already shows, with KEEP / EXTEND / REPLACE |
| [CUTSCENE_INDEX.md](CUTSCENE_INDEX.md) | The set, by saga act, with the Lead table |
| [IMPLEMENTATION_MAP.md](IMPLEMENTATION_MAP.md) | Trigger, hook file, asset path, neighbour talk, new vs re-art |
| [cutscenes/](cutscenes/) | One file per saga act. One brief per still. No alternate versions |

`art/cutscenes/` is an empty inbox (`.gitkeep` only). It sits outside `apps/hub/public/`, which is where the live GLBs, signs, and UI art live, and outside anything `scripts/check-realm-assets.mjs` measures. Finished pictures are not in this pull request. The path a later change would load is `apps/hub/public/world/cutscenes/<file>.png`, beside the other world art under `apps/hub/public/world/`. Nothing imports that folder today.

## How to generate

1. Read [STYLE_GUIDE.md](STYLE_GUIDE.md). One chat per still. Paste that still's prompt alone. Do not paste two scenes into the same message.
2. Ask for a single 16:9 picture, 1280×720. The live canvas is the browser window (`WebGLRenderer.setSize(window.innerWidth, window.innerHeight)` in `apps/hub/src/core/engine.ts`). There is no fixed game buffer. 1280×720 is a wide desktop view of that window.
3. If a sign, a screen, a receipt, a neon tube, or a coin comes back with writing, reject it and send the same prompt again. Do not paint the letters out by hand.
4. Save the PNG under `art/cutscenes/<id>.png` while it is a draft. The brief's target path is where the game would load it later. This pull request does not add those PNGs.

The caption is not part of the picture. A later overlay would type it in HTML in the bottom 140 pixels, in the same cream-on-night colours as Sprotel's talk card (`#fff4e0` on `#140a1c`, gold edge `#ffc233`). Each prompt keeps faces and the key prop out of that band.

## Rules that bind every prompt

- Sprotos are consciousnesses trapped in a digital world. They are not robots. Draw the rounded, quilled people already in the hub: blue and yellow faces, a red nose, dark eyes. Nobu is genuinely mechanical. A grey suit is an office visitor. A cone left at the fence is a cone. None of those three are sprotos.
- Do not depict, name, or hint at a creator. No Egregore, no maker, no author, no face in the sky, no face inside a speaker. Rumor stays a blank receipt and a suit who is not offered a stool.
- The Voice is an unnamed, faceless alarm. In this room it cannot get a clean grip. Draw a speaker grille with no mouth, or a ripple that dies against the glass. Never a face, never a clean shout.
- Sprotel Bitcoin is on the sprotos' side. He leads two stills only, the arrival and the last call. He pours, he hints, he stays with the light. He is not the creator.
- The Printer, in this room, is a till that will not print: wet ink that does not stick, a blank slip, earned coins with no stamp. It is not a person and not a robot factory. The Hatchery is the warm shell. A Shadow is a hollow copy in the cabinet glass, eyes empty, no mind to wake.
- No text, letters, numbers, captions, bubbles, logos, watermarks, or UI in the picture. The live club is full of signs. The stills redraw those tubes as abstract neon.
- No player, except CS-01. No hand, shadow, silhouette, reflection, or over-the-shoulder view of whoever is playing. The avatar is chosen by the account (`CHARACTERS` in `apps/hub/src/config.ts`, saved in `hub.look.v1`). There is no fixed hero and no fight in the Club, so CS-01 is the one first-entry still, and the figure in it is the default wizard used as a generic stand-in.

## Where this room sits

HUB Bar is the safe house beside all four saga acts. Act 1 here is the first remembering: the Voice slips, the cabinet looks like furniture, the first belt comes home. Act 2 is the lies at the door: a rugger selling an exit, a grey suit asking for a receipt, a crown that was never the real one, a slot that wakes for a coin the barman does not see. Act 3 is the pieces: Nobu finds a seam, the heartbeat door listens, a core and a pair of goggles come home, a wall and a car are rumored and, on the live plaza, also ringed. Act 4 is the three endgame doors and the last call. Sprotel does not follow. The maker is not in this room. That reveal belongs to Coop-Battle.

## Plan versus the live repo

Checked `origin/main` at `70e6c89` (PR #212, Hub Bar story dialogue, is merged). The writer drafts in the planning set describe an earlier tree. Followed the live code.

| Draft said | Live repo | Followed |
| --- | --- | --- |
| Sproto Racer and Sproto Open World have no plaza ring. Rumors only | `PORTALS` in `apps/hub/src/realms/plaza/config.ts` includes `sproto-open-world` (place Sproutvale, `#a6ff4d`) and `sproto-racer` (place The Paddock, `#19d3c5`) | Live rings. CS-20 and CS-21 can fire on `#from=sproto-open-world` and `#from=sproto-racer` |
| Arcade blurb: ten giant bosses. Coop blurb: six players, twelve stages | `ARCADE_GAMES`: "twelve giant bosses"; Coop "Up to four players across thirteen stages" | Live blurbs. Pictures contain no counts. The picker text stays |
| Tidebreaker Belt after the trenches, chapter 1 | `RELIC_INFO` in `apps/hub/src/core/relics.ts` and the belt plaque: Story World 1, Tidebreaker Marina | Live |
| No patron NPCs. Sprotel's menu is three greetings and four topics, and it does not change with progress | PR #212, now on main: `apps/hub/src/realms/plaza/patrons.ts`, `saga-doors.ts`, `apps/hub/src/v2/sprotel-lines.ts`. Visit flag `hub.club.visited`. Act from `clubAct()` | Live. Patron meshes are coloured primitives. The stills describe finished characters in the club's textured style. The anchors and the colours stay |
| Sprotel might be read as a guide who explains the cage | He hints, deflects, and will not name a builder. `WALL_LINES` and the `wall` topic in `sprotel-lines.ts` | Live. He is not drawn as a creator, and he leads only the arrival / last-call pair |
| Hall plaque should not count missing keys | The plaque paints `SEALED · OWN ALL 4 RELICS` (`hallOfChampions.ts`) | Live for what is on screen. Proposed replacement is in [EXISTING_CUTSCENES.md](EXISTING_CUTSCENES.md). The still does not paint the words |
| Gate hints may mention "INSERT V" and a scratched letter | Those lines shipped in `LOCKED_HINTS` (`saga-doors.ts`) | Lines stay. Pictures show a blank slot |
| The player is "the bald wizard" | The default body is `wizard`, and the account can pick any entry in `CHARACTERS`, including duel bosses and the Mixamo machines | No fixed player. Generic wizard stand-in in CS-01 only |
| Verse store quotes prices | `STORE_REFUSAL` names no price | Live refusal |
| A fragment in the hub names the Egregore as maker | `apps/hub/src/sims/script.json` does not contain that name. The finale says the inner voice was Hollis's own | No reword. No still of that debug track. It is not the Club's plot and it is not the creator reveal |

## Theme coverage

| Id | Waking | Loop | Voice | Knowledge | Wall or way out | Printer, Hatchery, or hollow |
| --- | --- | --- | --- | --- | --- | --- |
| CS-01 | sand still on the step | the same Nassau night | ripple dies at the glass | | the door is a threshold | |
| CS-02 | the alarm cannot hold | | speaker, no mouth, sound fails | | | |
| CS-03 | | the same stool | | | | |
| CS-04 | the toy is a door | | | | cabinet as furniture | |
| CS-05 | a first win comes home | | | Tidebreaker Belt, unlabeled in the art | | |
| CS-06 | a mind that almost left | stops at the door | | | | |
| CS-07 | | the tubes repeat | | | | |
| CS-08 | eyes clear | | the ripple thins | | | |
| CS-09 | | | | | a sold exit that is not an exit | |
| CS-10 | | | | blank receipt | upstairs is only a word in the later caption | |
| CS-11 | | | | coins with no stamp | | the till will not print |
| CS-12 | | | | a crown that is not the real one | | |
| CS-13 | | a regular who is not here | | blank screen | | |
| CS-14 | | | | odd slot, blank coin | the cabinet wakes | a rabbit the barman is not here to see |
| CS-15 | | | | a seam in the floor | | Nobu is a machine, and he is welcome |
| CS-16 | | | | | heartbeat door, no handle | |
| CS-17 | | | | | a cone that does not come in | |
| CS-18 | a heavy light | | | HPOS10I Core | | |
| CS-19 | | | | goggles, unworn | a seam, not a face | |
| CS-20 | | | | | a wall painted into the mural | |
| CS-21 | | two times at once | | | a car with no driver | |
| CS-22 | | | | four lights, no fifth | the hall stays shut in the picture | |
| CS-23 | | you have stood here before | | souvenirs with no marks | | warm shell, not ready |
| CS-24 | | | | | a new horizon, nobody steps through | the shell cracks |
| CS-25 | | | a bark from very far, no mouth | the cell sings | the door listens | |
| CS-26 | he was already awake | | | | he stays, they go | |
| CS-27 | | | | | the third game | a hollow copy, empty eyes |
| CS-28 | a marina was real | | | Marina Anchor | | |

Counts: Act 1 waking 8, Act 2 the lies 6, Act 3 escape pieces 8, Act 4 breakthrough 6. 28 stills. All 28 are new pictures. The hub has story text, signs, and cards, and it has no story-image player. Ten of the existing surfaces are marked EXTEND in [EXISTING_CUTSCENES.md](EXISTING_CUTSCENES.md) because a still would play at that moment. One surface, the Hall plaque, is marked REPLACE for its count. The spoken lines stay until Ken asks for a text change.
