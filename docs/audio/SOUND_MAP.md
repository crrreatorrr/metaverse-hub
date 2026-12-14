# Metaverse Hub — Sound map

Step C of the audio overhaul. Inputs: [SOUND_QA.md](SOUND_QA.md) (every event and hook), `~/games/audio-overhaul/AUDIO_SPEC.md`
(§6 targets, §7 manifest) and the lead's id plan. Outputs that go with this file:

- `apps/hub/public/world/audio/sound_manifest.json` — one entry per sound id (87 ids), read by the engine at runtime.
- [prompts.json](prompts.json) — one generation entry per file to make (98 SFX/UI/ambience files + 13 music/stinger entries).

The hub has no audio today, so every row is `status: new`. Source paths are relative to `apps/hub/src/`.

## Conventions

- **Files**: `apps/hub/public/world/audio/{music,ambience,sfx,ui}/<file>.ogg` + `.m4a` (manifest `base` is `world/audio/`, so
  `/world/*` caching applies: `max-age=3600, stale-while-revalidate=86400`). Fetch + `decodeAudioData` only (Caddy strips
  `Content-Range`, see SOUND_QA §5).
- **Variants (one scheme for everything)**: the manifest id is the base name; each variant is its own file named
  `<id>_01` … `<id>_0N`, listed in `files` as `.ogg`/`.m4a` pairs in order, and `variants: N`. The engine picks a pair
  index (round-robin, no immediate repeat) and the format it can decode. In `prompts.json` every variant is its own entry
  (`sfx_step_stone_01`, `_02`, …) with slightly different wording so the takes differ.
  **One exception**: the lead already shipped the plaza theme as two alternating loops named
  `music/mus_plaza_theme_a` / `_b` (manifest id `mus_plaza_theme`, `variants: 2`). The engine only reads `files`, so the
  suffix does not matter; the director alternates a → b → a at loop ends instead of picking at random.
- **Triggers**: dot-style event names the code emits (`portal.enter`, `player.footstep.stone`, …). `remote.*` triggers reuse
  the local sound id; the engine plays them on the remote's near-tier Group with **priority 40** (remote) instead of the
  entry's priority. Far-tier remotes are instanced and make no sound.
- **Priority**: portal / relic / music 80–100, player 60–65, remote 40, NPC 35, world 25–30, UI 20 (`ui_*`; HUD money
  sounds 50). `pitchJitter` 0.06 for footsteps and impacts, 0.03 default, 0 for loops, music and stingers.
- **Spatial**: positional entries carry `spatial { refDistance, maxDistance, rolloff }` for a `PannerNode`
  (`distanceModel: 'inverse'`, equalpower; HRTF not needed). Bar interior positions are `CLUB_MARKERS` local coordinates
  → world = `INTERIOR_ORIGIN + local × CLUB_INTERIOR_SCALE` (`realms/plaza/content.ts:569–570`, `realms/plaza/interior.ts`). Local-player sounds marked
  positional (steps, jump, land, emotes) are attached to the player rig, which sits next to the listener.
- **Scopes**: `boot` = UI + core player sounds + the arrival pair, loaded after the first frame and before the first gesture
  can need them. `plaza` = loaded after `boot`, resident for the session (the Bar is the same page, so it stays).
  `bar` = loaded when zone becomes `door` (< 9 m of the club door) and kept until ~60 s after leaving. `arcade` = loaded on
  entering the Bar. `portal:<game id>` = loaded within ~70 m of that ring, dropped beyond ~100 m.
- **kind** in `prompts.json` is the `process-audio.mjs --kind`: `ui` (−3 dBFS peak), `sfx`, `ambience` (−24 LUFS, loop),
  `music`, `stinger` (the four `stg_*` are made with the music model but processed as stingers: stereo, peak-normalised,
  per AUDIO_SPEC §6).

## Changes to the lead's id plan

- **Added** `ui_prompt` (interaction prompt appears, `core/shell.ts:1126–1149` — the hint is the hub's main "you can do
  something here" cue and had no sound).
- **Added** four zone beds, per the lead's update: `amb_zone_castle`, `amb_zone_white_house`, `amb_zone_green_hill`,
  `amb_zone_kennel` (wide positional loops at the building slots; the flag, coin field and waterfall emitters layer on top;
  the Bar keeps `amb_bar_room`).
- **More variants** (lead's update): footsteps 6 per surface, `ui_click` 3, `ui_move` 2, `ui_chat_receive` 2,
  `sfx_npc_blip` 4, `sfx_jump` 3, `sfx_land` 3, plus (dropped before generation, see below) `sfx_dart_thunk` 2 and `sfx_foosball_hit` 3 (both repeat every few
  seconds as ambient one-shots).
- **Kept** the optional `sfx_fly_whoosh` (as a 10 s loop whose gain/pitch follow planar speed): the Flying Midget makes no
  footsteps, so without it that avatar moves in silence.
- **Dropped** `amb_heartbeat` (lead already marked it not needed: no combat, no health). Palm rustle (SOUND_QA §7, optional)
  not added: 18 small emitters for a sound the plaza bed's breeze already carries.
- Portal hum ids use underscores (`amb_portal_hum_peoples_bitcoin`); their scopes use the game id (`portal:peoples-bitcoin`).
- Reused rather than new: job board / 18+ confirm / trip card → `ui_open` + `ui_confirm`; sandbox gate (dev) → portal
  sounds; pet store buy press → `ui_confirm`; launch / exchange / store failures → `ui_error`.

## Event → sound tables

### Ambience & zones

| Event | Source | Sound id | Bus | Group | Var | Loop | Positional (emitter) | Pri | Scope | Status |
|---|---|---|---|---|---|---|---|---|---|---|
| Plaza outdoor bed (default zone); fades out in the Bar | `realms/plaza/content.ts:165`, zone `:73,944` | `amb_plaza_bed` | ambience | world | 1 | yes | no | 30 | plaza | new |
| Crowd walla layer; gain follows near-tier player count (0 → −inf, 6 → 0 dB) | `net/remoteWorld.ts:137` (`onRoster`), `remotes.ts:131–145` | `amb_plaza_crowd` | ambience | world | 1 | yes | no | 30 | plaza | new |
| Monument energy hum (positional) | `realms/plaza/plaza.ts:26–49` | `amb_holo_hum` | ambience | world | 1 | yes | yes — monument / relic pedestal at origin (0, ~2, 0) · ref 6 / max 50 / roll 1 | 30 | plaza | new |
| Green Hill waterfall | `realms/plaza/buildings.ts:290–305` | `amb_waterfall` | ambience | world | 1 | yes | yes — Green Hill waterfall mesh world position (`realms/plaza/buildings.ts:290–305`) · ref 8 / max 60 / roll 1 | 30 | plaza | new |
| White House flag flapping | `realms/plaza/buildings.ts:107–124` | `amb_flag` | ambience | world | 1 | yes | yes — White House flag (`realms/plaza/buildings.ts:107–124`) · ref 3 / max 25 / roll 1.2 | 30 | plaza | new |
| White House gold coin field | `realms/plaza/buildings.ts:157–191` | `amb_coin_shimmer` | ambience | world | 1 | yes | yes — White House gold coin field centre (`realms/plaza/buildings.ts:157–191`) · ref 5 / max 35 / roll 1 | 30 | plaza | new |
| Billboard electric buzz | `realms/plaza/billboard-layout.ts:14` | `amb_billboard_buzz` | ambience | world | 1 | yes | yes — billboard (`realms/plaza/billboard-layout.ts:14`) · ref 4 / max 30 / roll 1.2 | 30 | plaza | new |
| Castle (Sproto Duel) area bed (wide positional zone loop; detail emitters layer on top) — **added** | `realms/plaza/content.ts:169–175`, `realms/plaza/building-colliders.ts:25–54` | `amb_zone_castle` | ambience | world | 1 | yes | yes — Castle (Sproto Duel) building slot centre (72° slots, r ≈ 144–174 m; `realms/plaza/content.ts:169–175`, `realms/plaza/building-colliders.ts:25–54`) · ref 20 / max 90 / roll 1 | 30 | plaza | new |
| White House (The People's Bitcoin) area bed (wide positional zone loop; detail emitters layer on top) — **added** | `realms/plaza/content.ts:169–175`, `realms/plaza/building-colliders.ts:25–54` | `amb_zone_white_house` | ambience | world | 1 | yes | yes — White House (The People's Bitcoin) building slot centre (72° slots, r ≈ 144–174 m; `realms/plaza/content.ts:169–175`, `realms/plaza/building-colliders.ts:25–54`) · ref 20 / max 90 / roll 1 | 30 | plaza | new |
| Green Hill (HPOS10I) area bed (wide positional zone loop; detail emitters layer on top) — **added** | `realms/plaza/content.ts:169–175`, `realms/plaza/building-colliders.ts:25–54` | `amb_zone_green_hill` | ambience | world | 1 | yes | yes — Green Hill (HPOS10I) building slot centre (72° slots, r ≈ 144–174 m; `realms/plaza/content.ts:169–175`, `realms/plaza/building-colliders.ts:25–54`) · ref 20 / max 90 / roll 1 | 30 | plaza | new |
| Kennel (NOBU) area bed (wide positional zone loop; detail emitters layer on top) — **added** | `realms/plaza/content.ts:169–175`, `realms/plaza/building-colliders.ts:25–54` | `amb_zone_kennel` | ambience | world | 1 | yes | yes — Kennel (NOBU) building slot centre (72° slots, r ≈ 144–174 m; `realms/plaza/content.ts:169–175`, `realms/plaza/building-colliders.ts:25–54`) · ref 20 / max 90 / roll 1 | 30 | plaza | new |
| Bar interior room tone (y = −300) | `realms/plaza/interior.ts:10`, `realms/plaza/content.ts:943` | `amb_bar_room` | ambience | world | 1 | yes | no | 30 | bar | new |
| Bar neon sign buzz; brief crackle on flicker | `realms/plaza/neon-sign.ts:72–88` | `amb_neon_buzz` | ambience | world | 1 | yes | yes — `CLUB_MARKERS.neon_sign_slot` (`realms/plaza/club-interior-colliders.ts:114`) · ref 1.5 / max 10 / roll 1.5 | 30 | bar | new |

### Portals

| Event | Source | Sound id | Bus | Group | Var | Loop | Positional (emitter) | Pri | Scope | Status |
|---|---|---|---|---|---|---|---|---|---|---|
| Enter the 18 m approach radius of a ring (once per approach) | `core/shell.ts:1151–1163` (`nearestPortal`) | `sfx_portal_approach` | sfx | portal | 1 | — | yes — ring centre of the nearest portal (r = 96, see table) · ref 4 / max 30 / roll 1 | 80 | plaza | new |
| Inside ring, 1 s dwell charge ("Entering X…"); stop on leaving the ring | `travel.ts:34–40` (`stepPortalDwell`), `core/shell.ts:1135–1143` | `sfx_portal_dwell` | sfx | portal | 1 | — | no | 85 | plaza | new |
| Launch → wipe → `location.assign`; must land inside the 400 ms wipe (also arcade launch and dev sandbox gate) | `core/shell.ts:1181`, `:1229` (`ENTER_FADE_MS`), `:1236–1268`, `core/gates.ts:27` | `sfx_portal_enter` | sfx | portal | 1 | — | no | 90 | plaza | new |
| Launch failure (wipe pulled back) | `core/shell.ts:1269–1276` | `sfx_portal_fail` | sfx | portal | 1 | — | no | 85 | plaza | new |
| Return from a game (`/hub/#from=<id>`), played on the first plaza gesture; also bfcache `pageshow` | `travel.ts:52`, `core/shell.ts:1765–1770` | `sfx_arrive_whoosh` | sfx | portal | 1 | — | no | 85 | boot | new |
| Portal `hpos10i` idle hum (always while loaded; muted inside the Bar). Presence glow tier may add 0…+3 dB | `realms/plaza/buildings.ts:41–59`, rings off in Bar `realms/plaza/content.ts:958`, tiers `:768–785` | `amb_portal_hum_hpos10i` | ambience | portal | 1 | yes | yes — ring `hpos10i` at (0, −96), y ≈ 1.5 · ref 3 / max 45 / roll 1.2 | 80 | portal:hpos10i | new |
| Portal `nobu` idle hum (always while loaded; muted inside the Bar). Presence glow tier may add 0…+3 dB | `realms/plaza/buildings.ts:41–59`, rings off in Bar `realms/plaza/content.ts:958`, tiers `:768–785` | `amb_portal_hum_nobu` | ambience | portal | 1 | yes | yes — ring `nobu` at (56.4, 77.7), y ≈ 1.5 · ref 3 / max 45 / roll 1.2 | 80 | portal:nobu | new |
| Portal `peoples-bitcoin` idle hum (always while loaded; muted inside the Bar). Presence glow tier may add 0…+3 dB | `realms/plaza/buildings.ts:41–59`, rings off in Bar `realms/plaza/content.ts:958`, tiers `:768–785` | `amb_portal_hum_peoples_bitcoin` | ambience | portal | 1 | yes | yes — ring `peoples-bitcoin` at (−91.3, −29.7), y ≈ 1.5 · ref 3 / max 45 / roll 1.2 | 80 | portal:peoples-bitcoin | new |
| Portal `sproto` idle hum (always while loaded; muted inside the Bar). Presence glow tier may add 0…+3 dB | `realms/plaza/buildings.ts:41–59`, rings off in Bar `realms/plaza/content.ts:958`, tiers `:768–785` | `amb_portal_hum_sproto` | ambience | portal | 1 | yes | yes — ring `sproto` at (−56.4, 77.7), y ≈ 1.5 · ref 3 / max 45 / roll 1.2 | 80 | portal:sproto | new |
| Portal `sproto-open-world` idle hum (always while loaded; muted inside the Bar). Presence glow tier may add 0…+3 dB | `realms/plaza/buildings.ts:41–59`, rings off in Bar `realms/plaza/content.ts:958`, tiers `:768–785` | `amb_portal_hum_sproto_open_world` | ambience | portal | 1 | yes | yes — ring `sproto-open-world` at (87.7, −39.0), y ≈ 1.5 · ref 3 / max 45 / roll 1.2 | 80 | portal:sproto-open-world | new |
| Portal `sproto-racer` idle hum (always while loaded; muted inside the Bar). Presence glow tier may add 0…+3 dB | `realms/plaza/buildings.ts:41–59`, rings off in Bar `realms/plaza/content.ts:958`, tiers `:768–785` | `amb_portal_hum_sproto_racer` | ambience | portal | 1 | yes | yes — ring `sproto-racer` at (83.2, −47.9), y ≈ 1.5 · ref 3 / max 45 / roll 1.2 | 80 | portal:sproto-racer | new |

### Arcade

| Event | Source | Sound id | Bus | Group | Var | Loop | Positional (emitter) | Pri | Scope | Status |
|---|---|---|---|---|---|---|---|---|---|---|
| Picker choose (flavour coin-in; no cost exists) | `v2/arcade-picker.ts:137–141` | `sfx_cab_coin_in` | sfx | world | 1 | — | yes — cabinet, `CLUB_MARKERS.arcade_spot` (`realms/plaza/club-interior-colliders.ts:114`) · ref 2 / max 15 / roll 1.2 | 70 | arcade | new |
| Game chosen, ~150 ms after coin-in, then `portal.enter` | `v2/arcade-picker.ts:137–141` → `ctx.travel(game)` | `sfx_cab_start` | sfx | world | 1 | — | yes — cabinet (as above) · ref 2 / max 15 / roll 1.2 | 75 | arcade | new |

### Player movement

| Event | Source | Sound id | Bus | Group | Var | Loop | Positional (emitter) | Pri | Scope | Status |
|---|---|---|---|---|---|---|---|---|---|---|
| Footfall on outdoor granite paving: local gaitPhase / distance from planarSpeed; remote near tier (≤ 6 within 30 m) | `avatar.ts:113,306–307`, `core/shell.ts:734`, surface `realms/plaza/plaza.ts:9–24`, remote `remotes.ts:306` | `sfx_step_stone` | sfx | player | 6 | — | yes — local: player rig `world.rig` (`core/engine.ts:78–86`); remote: near-tier Group (`remotes.ts:131–145`) · ref 2 / max 30 / roll 1.5 | 60 | boot | new |
| Footfall on the Bar's glossy floor (inside ⇔ groundHeight −300) | `realms/plaza/club-interior.ts:90`, `realms/plaza/interior.ts:10`, `realms/plaza/content.ts:943` | `sfx_step_gloss` | sfx | player | 6 | — | yes — local: player rig; remote: near-tier Group · ref 2 / max 25 / roll 1.5 | 60 | bar | new |
| Jump takeoff | `physics.ts:194–197` | `sfx_jump` | sfx | player | 3 | — | yes — player rig; remote Group · ref 2 / max 30 / roll 1.5 | 60 | boot | new |
| Landing (`player.grounded` false→true); remote landing detection | `physics.ts:180,209`, `remotes.ts:310–338` | `sfx_land` | sfx | player | 3 | — | yes — player rig; remote Group · ref 2 / max 30 / roll 1.5 | 60 | boot | new |
| Landing after a long airborne time (> 0.8 s, local only) | `core/shell.ts:736–741`, `physics.ts:180,209` | `sfx_land_heavy` | sfx | player | 1 | — | no | 60 | boot | new |
| Warp (door / teleport) | `core/shell.ts:765–782` | `sfx_warp` | sfx | player | 1 | — | no | 65 | plaza | new |
| Fall rescue (fell off the world, put back) | `core/shell.ts:724–730` | `sfx_fall_rescue` | sfx | player | 1 | — | no | 65 | plaza | new |
| Flying Midget flies while moving (no footsteps then); loop gain/pitch follow planar speed — **kept** (else this avatar is silent) | `config.ts:135–136` (`fliesWhenMoving`), `core/shell.ts:734` | `sfx_fly_whoosh` | sfx | player | 1 | yes | no | 60 | plaza | new |

### Progression & boards

| Event | Source | Sound id | Bus | Group | Var | Loop | Positional (emitter) | Pri | Scope | Status |
|---|---|---|---|---|---|---|---|---|---|---|
| A pedestal socket lights (one per new Light) | `realms/plaza/content.ts:909–915` | `sfx_relic_socket` | sfx | relic | 1 | — | yes — monument pedestal at origin (`realms/plaza/plaza.ts:26–49`) · ref 6 / max 60 / roll 1 | 85 | plaza | new |
| Hall of Champions opens (all Four Lights); rumble first, `stg_hall_open` on the next bar | `realms/plaza/content.ts:906–907`, `realms/plaza/hallOfChampions.ts:218–224` | `sfx_hall_rumble` | sfx | relic | 1 | — | no | 90 | plaza | new |
| Verse balance goes up (HUD); also the trip card's "Verse since leaving" line | `core/shell.ts:1345–1350` (`showVerse`), `core/shell.ts:1428–1453` | `sfx_verse_gain` | sfx | ui | 1 | — | no | 50 | plaza | new |
| Tickets → Verse exchange succeeded (failure: `ui_error`) | `core/shell.ts:512–537`, ok `menu.ts:555–560` | `sfx_ticket_exchange` | sfx | ui | 1 | — | no | 50 | plaza | new |
| Pet bought at the Sprotel store (layered with `ui_purchase`) | `v2/sprotel-store.ts:451–458` | `sfx_pet_buy` | sfx | world | 1 | — | no | 55 | bar | new |
| Pet deployed / recalled (spawn poof) | `core/shell.ts:229`, `v2/pets.ts:292` | `sfx_pet_poof` | sfx | world | 1 | — | yes — pet root (`v2/pets.ts:292`) · ref 2 / max 20 / roll 1.2 | 45 | plaza | new |
| Saga door examined: locked | `realms/plaza/content.ts:739–752`, `realms/plaza/saga-doors.ts:98–111` | `sfx_door_locked` | sfx | world | 1 | — | yes — the examined saga door (`realms/plaza/saga-doors.ts:62–65`) · ref 2 / max 15 / roll 1.2 | 50 | bar | new |
| Saga door examined: closer (partly unlocked) | `realms/plaza/content.ts:739–752`, `realms/plaza/saga-doors.ts:98–111` | `sfx_door_closer` | sfx | world | 1 | — | yes — the examined saga door (`realms/plaza/saga-doors.ts:62–65`) · ref 2 / max 15 / roll 1.2 | 50 | bar | new |
| Saga door examined: opens | `realms/plaza/content.ts:739–752`, `realms/plaza/saga-doors.ts:98–111` | `sfx_door_unlock` | sfx | world | 1 | — | yes — the examined saga door (`realms/plaza/saga-doors.ts:62–65`) · ref 2 / max 15 / roll 1.2 | 60 | bar | new |
| Bar leaderboard page flips (every 8 s) | `realms/plaza/barLeaderboard.ts:203–215` | `sfx_board_flip` | sfx | world | 1 | — | yes — `CLUB_MARKERS.leaderboard_tv` (`realms/plaza/club-interior-colliders.ts:114`) · ref 2 / max 12 / roll 1.5 | 25 | bar | new |

### Bar

| Event | Source | Sound id | Bus | Group | Var | Loop | Positional (emitter) | Pri | Scope | Status |
|---|---|---|---|---|---|---|---|---|---|---|
| Walk into the Bar (< 2.6 m of the door → `enterInterior`) | `realms/plaza/content.ts:573–589`, `:514–521` | `sfx_bar_door_open` | sfx | world | 1 | — | yes — club slot `door` (`realms/plaza/content.ts:573`) · ref 2 / max 15 / roll 1.2 | 55 | plaza | new |
| Leave the Bar (< 1.8 m of `entry`, warp outside) | `realms/plaza/content.ts:599–612` | `sfx_bar_door_close` | sfx | world | 1 | — | no | 55 | plaza | new |

### NPC & social (incl. multiplayer presence)

| Event | Source | Sound id | Bus | Group | Var | Loop | Positional (emitter) | Pri | Scope | Status |
|---|---|---|---|---|---|---|---|---|---|---|
| Gibberish talk blips, 1 per ~90 ms of text while a line types out: Sprotel talk, patron barks, overhead lines, sims lines | `v2/sprotel-talk.ts:259`, `realms/plaza/content.ts:325–332,624–628`, `overheads.ts:62`, `sims/sims.ts:240–247` | `sfx_npc_blip` | sfx | npc | 4 | — | yes — speaking NPC head (Sprotel `CLUB_MARKERS.store_npc`, patrons, sims) · ref 2 / max 20 / roll 1.2 | 35 | plaza | new |
| Sprotel greet clip on approach | `realms/plaza/sprotel-npc.ts:88` | `sfx_sprotel_greet` | sfx | npc | 1 | — | yes — Sprotel, `CLUB_MARKERS.store_npc` (−4, 0, 11.15) local · ref 2 / max 15 / roll 1.2 | 40 | bar | new |
| Emote wave (keys 1/2/3), local and remote | local `core/shell.ts:817–824`, remote `core/shell.ts:1676–1681` (`net/plaza.ts:262`) | `sfx_emote_wave` | sfx | player | 1 | — | yes — local: player rig; remote: near-tier Group (far tier silent) · ref 2 / max 30 / roll 1.2 | 60 | plaza | new |
| Emote dance (keys 1/2/3), local and remote | local `core/shell.ts:817–824`, remote `core/shell.ts:1676–1681` (`net/plaza.ts:262`) | `sfx_emote_dance` | sfx | player | 1 | — | yes — local: player rig; remote: near-tier Group (far tier silent) · ref 2 / max 30 / roll 1.2 | 60 | plaza | new |
| Emote cheer (keys 1/2/3), local and remote | local `core/shell.ts:817–824`, remote `core/shell.ts:1676–1681` (`net/plaza.ts:262`) | `sfx_emote_cheer` | sfx | player | 1 | — | yes — local: player rig; remote: near-tier Group (far tier silent) · ref 2 / max 30 / roll 1.2 | 60 | plaza | new |
| Another player joins the plaza (diff of `onRoster`; rate-limited 1 per 2 s, skip the initial roster) | `net/remoteWorld.ts:69–82,114–118,137` | `sfx_player_join` | sfx | remote | 1 | — | no | 40 | plaza | new |
| A player leaves the plaza (roster diff; rate-limited) | `net/remoteWorld.ts:69–82,114–118,137` | `sfx_player_leave` | sfx | remote | 1 | — | no | 40 | plaza | new |

### UI

| Event | Source | Sound id | Bus | Group | Var | Loop | Positional (emitter) | Pri | Scope | Status |
|---|---|---|---|---|---|---|---|---|---|---|
| Any button click: Esc menu delegated listener, HUD buttons, account panel, job list Play | `menu.ts:155–166`, `guide/hud.ts:90`, `core/shell.ts:1465–1563`, `realms/plaza/job-list.ts:31–35` | `ui_click` | ui | ui | 3 | — | no | 20 | boot | new |
| Focus move: pad focus, arcade picker, job list arrows | `core/pad-focus.ts:111`, `v2/arcade-picker.ts:177–179`, `realms/plaza/job-list.ts:72–76` | `ui_move` | ui | ui | 2 | — | no | 20 | boot | new |
| Menu tab change; login gate tabs | `menu.ts:713`, `login.ts:273–285` | `ui_tab` | ui | ui | 1 | — | no | 20 | boot | new |
| Panel opens: Esc menu, arcade picker, Sprotel talk/store, job list, trip card, 18+ confirm | `menu.ts:732`, `v2/arcade-picker.ts:152`, `v2/sprotel-talk.ts:259`, `realms/plaza/job-list.ts:55–65`, `core/shell.ts:1428–1453`, `guide/hud.ts:196` | `ui_open` | ui | ui | 1 | — | no | 20 | boot | new |
| Panel closes: menu hide, picker close, talk hide, HUD dismiss | `menu.ts:753`, `v2/arcade-picker.ts:143–146,175`, `v2/sprotel-talk.ts:243`, `guide/hud.ts:181` | `ui_close` | ui | ui | 1 | — | no | 20 | boot | new |
| Confirm: HUD confirm, Sprotel talk apply, login submit, store buy press | `guide/hud.ts:135`, `v2/sprotel-talk.ts:222`, `login.ts:302`, `v2/sprotel-store.ts:399` | `ui_confirm` | ui | ui | 1 | — | no | 20 | boot | new |
| Cancel / back: confirm dialog "no", Esc out of an overlay | `guide/hud.ts:196`, `v2/arcade-picker.ts:175` | `ui_cancel` | ui | ui | 1 | — | no | 20 | boot | new |
| Errors: login error, ticket exchange failed, store refused / too late, chat error | `login.ts:262–266`, `menu.ts:561–564`, `v2/sprotel-store.ts:461`, `:431–433`, `chat.ts:349–353` | `ui_error` | ui | ui | 1 | — | no | 20 | boot | new |
| Toggle chips / switches in the menu (incl. new Sound settings, chat mute) | `menu.ts:144` (`el()`), `menu.ts:460` | `ui_toggle` | ui | ui | 1 | — | no | 20 | boot | new |
| Press on a disabled (locked) chip | `menu.ts:457`, `menu.ts:637` | `ui_locked` | ui | ui | 1 | — | no | 20 | boot | new |
| Chat input opens | `chat.ts:270` | `ui_chat_open` | ui | ui | 1 | — | no | 20 | boot | new |
| Chat message sent | `chat.ts:336` | `ui_chat_send` | ui | ui | 1 | — | no | 20 | boot | new |
| Chat message received (others only; rate-limited 1 per 400 ms) | `chat.ts:357` | `ui_chat_receive` | ui | ui | 2 | — | no | 20 | boot | new |
| System notice: chat system line, pet deployed/recalled notice | `chat.ts:461`, `core/shell.ts:229` | `ui_notify` | ui | ui | 1 | — | no | 20 | boot | new |
| Store purchase succeeded (layered with `sfx_pet_buy`) | `v2/sprotel-store.ts:451–458` | `ui_purchase` | ui | ui | 1 | — | no | 20 | boot | new |
| Login gate success → enter plaza (only if the context is already unlocked; remembered accounts enter with no gesture) | `login.ts:203`, `login.ts:214`, `login.ts:384` | `ui_login_enter` | ui | ui | 1 | — | no | 20 | boot | new |
| Plaza connection lost | `net/plaza.ts:126–133` → `core/shell.ts:1601–1614` | `ui_connection_lost` | ui | ui | 1 | — | no | 20 | boot | new |
| Plaza connection restored | `net/plaza.ts:126–133` → `core/shell.ts:1601–1614` | `ui_connection_back` | ui | ui | 1 | — | no | 20 | boot | new |
| Interaction prompt appears or changes (E · …) — **added** | `core/shell.ts:1126–1149` (`updateHint`) | `ui_prompt` | ui | ui | 1 | — | no | 20 | boot | new |

### Music & stingers

| Event | Source | Sound id | Bus | Group | Var | Loop | Positional (emitter) | Pri | Scope | Status |
|---|---|---|---|---|---|---|---|---|---|---|
| Director `plaza` state | first plaza input `core/shell.ts:621,690,680–681`; zone `realms/plaza/content.ts:944` | `mus_plaza_theme` | music | music | 2 | yes | no | 100 | plaza | new |
| Director `bar` state; door leak while zone = `door` (< 9 m) | `realms/plaza/content.ts:573–589`, `:514–521`, speakers `club-interior-colliders.ts:70–71` | `mus_bar_club` | music | music | 1 | yes | yes — two `speaker` colliders (`realms/plaza/club-interior-colliders.ts:70–71`), started in sync; door leak = 3rd instance low-passed at the club slot door · ref 3 / max 30 / roll 0.8 | 100 | bar | new |
| `portal_focus` modifier: within 18 m of `hpos10i` | `core/shell.ts:1151–1163` | `mus_portal_hpos10i` | music | portal | 1 | yes | yes — ring `hpos10i` at (0, −96) · ref 3 / max 20 / roll 1 | 100 | portal:hpos10i | new |
| `portal_focus` modifier: within 18 m of `nobu` | `core/shell.ts:1151–1163` | `mus_portal_nobu` | music | portal | 1 | yes | yes — ring `nobu` at (56.4, 77.7) · ref 3 / max 20 / roll 1 | 100 | portal:nobu | new |
| `portal_focus` modifier: within 18 m of `peoples-bitcoin` | `core/shell.ts:1151–1163` | `mus_portal_peoples_bitcoin` | music | portal | 1 | yes | yes — ring `peoples-bitcoin` at (−91.3, −29.7) · ref 3 / max 20 / roll 1 | 100 | portal:peoples-bitcoin | new |
| `portal_focus` modifier: within 18 m of `sproto` | `core/shell.ts:1151–1163` | `mus_portal_sproto` | music | portal | 1 | yes | yes — ring `sproto` at (−56.4, 77.7) · ref 3 / max 20 / roll 1 | 100 | portal:sproto | new |
| `portal_focus` modifier: within 18 m of `sproto-open-world` | `core/shell.ts:1151–1163` | `mus_portal_sproto_open_world` | music | portal | 1 | yes | yes — ring `sproto-open-world` at (87.7, −39.0) · ref 3 / max 20 / roll 1 | 100 | portal:sproto-open-world | new |
| `portal_focus` modifier: within 18 m of `sproto-racer` | `core/shell.ts:1151–1163` | `mus_portal_sproto_racer` | music | portal | 1 | yes | yes — ring `sproto-racer` at (83.2, −47.9) · ref 3 / max 20 / roll 1 | 100 | portal:sproto-racer | new |
| Cabinet attract mode (flavour; nothing like it exists) | `realms/plaza/arcade-layout.ts:15–17`, `realms/plaza/content.ts:707–712` | `mus_arcade_attract` | music | world | 1 | yes | yes — cabinet, `CLUB_MARKERS.arcade_spot` · ref 2 / max 14 / roll 1.2 | 100 | arcade | new |
| Back from a game (`#from=`), with the trip card | `travel.ts:52`, `core/shell.ts:1428–1453` | `stg_arrival` | music | stinger | 1 | — | no | 95 | boot | new |
| Relic gained live | `core/shell.ts:1688–1689` → `showRelics` `:1353–1370` | `stg_relic_gain` | music | stinger | 1 | — | no | 95 | plaza | new |
| Hall of Champions opens (after `sfx_hall_rumble`) | `realms/plaza/content.ts:906–907`, `realms/plaza/hallOfChampions.ts:218–224` | `stg_hall_open` | music | stinger | 1 | — | no | 95 | plaza | new |
| Bar leaderboard: new number one | `realms/plaza/barLeaderboard.ts:152–163` | `stg_new_record` | music | stinger | 1 | — | no | 95 | bar | new |

## Director states → tracks

Transitions are quantised to the next bar when the playing track has tempo data (plaza 100 BPM → 2.4 s bar; Bar 112 BPM →
2.14 s; portal / arcade loops are 7 bars), else a 1.5 s crossfade. Stingers play on the music bus and duck the current
track by −8 dB (30 ms attack, 300 ms release).

| State | Enter when (source) | Music | Ambience / SFX |
|---|---|---|---|
| `silent` | Login gate shown, AudioContext not yet unlocked (first plaza key / click / pointerdown: `core/shell.ts:621,690,680–681`), or tab hidden | none | none; UI sounds only once unlocked. Tab hidden → master to −inf over 200 ms |
| `plaza` | Gate leaves (`login.ts:384`) and context unlocked; back from the Bar (`realms/plaza/content.ts:599–612`) | `mus_plaza_theme` a/b alternating, −3 dB | `amb_plaza_bed`, `amb_plaza_crowd`, `amb_holo_hum`, `amb_zone_*`, detail emitters, `amb_portal_hum_*` |
| `plaza` + door leak | zone `door` (< 9 m of the club door, `realms/plaza/content.ts:587`) | plaza theme −6 dB; 3rd `mus_bar_club` instance at the door, low-pass ~600 Hz, −12 dB → −3 dB at 2.6 m | as `plaza` |
| `bar` | `enterInterior` (`realms/plaza/content.ts:514–521`) | plaza theme out over 1 bar; `mus_bar_club` from both speakers on its downbeat | `sfx_bar_door_open`; plaza beds and portal hums out over 1.5 s; `amb_bar_room`, `amb_neon_buzz` in |
| `bar` + arcade | within 6 m of the cabinet | `mus_arcade_attract` (−6 dB) at the cabinet; Bar club −4 dB | — |
| `portal_focus` (modifier, plaza only) | `nearestPortal` < 18 m (`core/shell.ts:1151–1163`) | `mus_portal_<id>` fades in at the ring (positional); plaza theme ducks 0 → −12 dB from 18 m to 3 m; during dwell −18 dB | `sfx_portal_approach` once; dwell → `sfx_portal_dwell`. Leaving the radius: portal loop out over 1.5 s |
| `leaving` | `travel()` starts (`core/shell.ts:1232–1268`) | music bus → −inf over 350 ms (fits the 400 ms wipe) | `sfx_portal_enter` at t = 0; ambience → −inf over 350 ms. Failure (`:1269–1276`): `sfx_portal_fail`, restore over 500 ms |
| `arrival` | Page loaded with `#from=<id>` (`travel.ts:52`) or bfcache `pageshow` (`core/shell.ts:1765–1770`) | on the first gesture: `stg_arrival`, then the plaza theme on the next bar after it | `sfx_arrive_whoosh` with the stinger; trip card → `ui_open` (+ `sfx_verse_gain` if Verse rose) |

| Stinger | Trigger | Notes |
|---|---|---|
| `stg_arrival` (3.5 s) | `stinger.arrival` | boot scope, so it is ready on the first gesture after a return |
| `stg_relic_gain` (3.0 s) | `relic.gain` (`core/shell.ts:1688–1689`) | then `sfx_relic_socket` at the pedestal if the socket lights |
| `stg_hall_open` (5.3 s) | `hall.open.stinger` | ~2.4 s (one bar) after `sfx_hall_rumble` |
| `stg_new_record` (5.8 s) | `board.record` (`realms/plaza/barLeaderboard.ts:152–163`) | Bar only |

## Size estimate per scope

Opus only (the client downloads one of the two formats): sfx/ui 64 kbps mono, ambience 80 kbps stereo, music and
stingers 96 kbps stereo; bytes = seconds × kbps / 8 × 1000. Music uses the processed lengths the lead reported
(plaza theme 2 × 74.4 s, Bar 32 bars at 112 BPM, portal and arcade loops 7 bars, stingers 3.0–5.8 s).

| Scope | Ids | Seconds | UI | SFX | Ambience | Music | Stingers | Total |
|---|---|---|---|---|---|---|---|---|
| `boot` | 25 | 25.8 | 114 KB | 64 KB | — | — | 42 KB | **220 KB** (≤ 1 MB ✓) |
| `plaza` | 34 | 441.1 | — | 272 KB | 2,500 KB | 1,786 KB | 100 KB | **4,657 KB** |
| `bar` | 13 | 135.7 | — | 90 KB | 500 KB | 823 KB | 70 KB | **1,483 KB** |
| `arcade` | 3 | 14.7 | — | 14 KB | — | 155 KB | — | **169 KB** |
| `portal:hpos10i` | 2 | 31.2 | — | — | 200 KB | 134 KB | — | **334 KB** |
| `portal:nobu` | 2 | 33.1 | — | — | 200 KB | 158 KB | — | **358 KB** |
| `portal:peoples-bitcoin` | 2 | 35.0 | — | — | 200 KB | 180 KB | — | **380 KB** |
| `portal:sproto` | 2 | 34.0 | — | — | 200 KB | 168 KB | — | **368 KB** |
| `portal:sproto-open-world` | 2 | 35.3 | — | — | 200 KB | 183 KB | — | **383 KB** |
| `portal:sproto-racer` | 2 | 32.0 | — | — | 200 KB | 144 KB | — | **344 KB** |
| **All** | 87 | | | | | | | **≈ 8.7 MB** |

The `plaza` scope (4.7 MB) is far over the gameplay plan's "< 1 MB plaza audio" note (SOUND_QA §5); nothing enforces that
number, but the architecture should load `plaza` in tiers after the first frame, never blocking it:

1. core (~1.07 MB): `amb_plaza_bed`, `amb_plaza_crowd`, `amb_holo_hum`, all plaza SFX, `stg_relic_gain`, `stg_hall_open`;
2. `mus_plaza_theme_a` (0.89 MB);
3. zone beds and detail emitters, each fetched when the player is within its `maxDistance` + 20 m (~1.8 MB total);
4. `mus_plaza_theme_b` last (play `a` twice until it arrives).

Optional saving: the 16 positional loops (detail emitters, zone beds, portal hums, neon) are panned to a point anyway, so
encoding them mono at 48 kbps (needs a `--mono` option in `process-audio.mjs`; the `ambience` kind is stereo) would cut
`plaza` by ~0.8 MB and each portal scope by ~80 KB.

## Credits

Estimates: SFX model 1.7 credits/s (min 1, rounded up per file); music 7.5 credits/s × takes (pilot ledger rates).

| Group | Manifest ids | prompts.json entries | Seconds | Est. credits |
|---|---|---|---|---|
| ui | 19 | 23 | 14.3 | 32 |
| player | 8 | 22 | 22.5 | 43 |
| portal (5 one-shots + 6 hums) | 11 | 11 | 125.2 | 216 |
| arcade | 2 | 2 | 1.8 | 4 |
| progression & boards | 10 | 10 | 12.4 | 27 |
| bar | 4 | 7 | 5.1 | 13 |
| npc / social | 7 | 10 | 8.1 | 18 |
| ambience (beds, zones, emitters, Bar) | 13 | 13 | 300.0 | 512 |
| **SFX / UI / ambience subtotal** | **74** | **98** | **489.4** | **865** |
| music + stingers (already generated by the lead) | 13 | 13 | 362 (incl. 2 plaza takes) | 2,717 |
| **Total** | **87** | **111** | | **3,582** (cap 8,000; ledger cap for the hub 9,028) |

The SFX subtotal is within the raised SFX budget (~1,800); about 935 credits of it remain for retries with changed prompts.


## Changes during implementation

- `sfx_dart_thunk` and `sfx_foosball_hit` were dropped before generation: the Bar patrons are static figures, so there is no throw or hit to sync to. Add them back with a timer if the patrons are animated.
- `sfx_door_closer` plays on the saga door's "closer" hint (`examineDoor`), not when a door shuts.
- The plaza theme does not rotate takes mid-visit: one take per visit, alternating (only one ~30 MB decoded take in memory).
