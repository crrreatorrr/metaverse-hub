# Metaverse Hub — Sound QA audit (2026-12-14)

Step A of the audio overhaul (`~/games/audio-overhaul/SESSION_BRIEF.md`). Scope: the hub's **own** audio
(the plaza, the Bar, portals, the arcade cabinet, UI, transitions, multiplayer presence). The bundled
game copies under `apps/hub/public/play/` belong to the games and are only measured here.

Paths are relative to `apps/hub/src/` unless they start with a repo folder.

## 1. Verdict

**The hub is silent.** It has no audio code and no audio files:

- No `AudioContext`, `new Audio(`, `<audio>`, Howler, `autoplay` or volume code in `apps/hub/src`,
  `apps/hub/hub/index.html` or `packages/hub-sdk/src`. The `muted` hits are colour / chat-mute names
  (`chat.ts:27`, `menu.ts:460`, `style.css:1294`, `core/shell.ts:1818`, `hub-sdk/src/feedback.ts`).
- `git ls-files` finds no mp3/ogg/wav/m4a/opus/flac. `apps/hub/public` outside `play/` holds only `world/`.
- No mute toggle, no volume slider, no SDK message about audio between hub and games.
- The plan already names the gap: `docs/plans/2026-11-09-gameplay-improvement-plan.md:151` (F9, "The
  plaza is silent") and `:351–355` (E2 Sound: Web Audio unlocked on first input, outdoor and Bar loops,
  footsteps on gait phase, portal hum by distance, wipe whoosh, UI ticks, Relic chime, volume + mute
  saved per browser; "under 1 MB total, loaded after the first frame"). It was deferred because
  "sound cannot be judged without hearing it".

So everything below the measurements is **missing**; nothing is broken or weak, because nothing exists.

## 2. The 92 existing files (game copies, not the hub)

All 92 audio files under `apps/hub/public/play/` (main checkout; gitignored, fetched 2026-11-09…11) were run
through `process-audio.mjs --check`. Raw results: one JSON line per file (kept outside the repo).

| Folder | Files | Bytes | Duration | LUFS | True peak | Fails |
|---|---|---|---|---|---|---|
| `play/hpos10i/assets/` (Vite-hashed) | 37 ogg | 1,720,263 | 0.04–29.1 s | −70 (too short) … −8.0 | −11.3 … −1.0 dBTP | 9 |
| `play/sproto-duel/assets/audio/placeholder/` | 54 wav | 3,460,282 | 0.05–16.3 s | −70 … −6.7 | −3.1 … **+3.2** dBTP | 13 |
| `play/sproto-fighter/fighters/voices/` | 1 wav | 29,210 | 0.61 s | −16.6 | −1.3 | 0 |

Findings (for the game sessions; the hub does not edit these copies):

- **hpos10i**: all 7 music tracks are 4.5–8 LU too loud (−8.0 to −11.5 LUFS vs −16). `menu_move` (45 ms)
  and `tally_tick` (36 ms) trip the "almost empty" rule (< 50 ms) — a false positive.
- **sproto-duel**: placeholder WAVs. 11 SFX have inter-sample overs up to +3.2 dBTP (`gunshot`, `boltHit`,
  `clash`, …; sample peak −1.0 dBFS, true peak above). `fireLoop` −14.1 LUFS / −0.2 dBTP (target −24 / −3).
  `musicBattle` −23.6 LUFS (too quiet). The two 16 s music beds are 1.4 MB uncompressed.
- **nobu, sproto-arcade, sproto-coop-battle, sproto-shooter**: no files; their JS uses `AudioContext`
  (synthesised sound). **peoples-bitcoin**: no audio at all.
- The copies are stale: `sproto-shooter` is still present though #224 removed it from the hub;
  `sproto-open-world` and `sproto-racer` were never fetched.

## 3. How the game copies are built and synced

- `scripts/fetch-game-web.mjs` (run by `npm run fetch:games`, or `npm run fetch:<slug>`), via `gh`:
  - hpos10i, nobu, peoples-bitcoin, sproto-duel, sproto-fighter, sproto-arcade: the newest successful
    "Web build" workflow run's `web-build` artifact (lines 40–50, 174–203);
  - sproto-coop-battle, sproto-open-world, sproto-racer: shallow clone, then `npm ci` + build with
    `VITE_BASE=/play/<slug>/` when the repo has a build script, else the committed export (56–60, 125–137, 206–215).
  - Each copy is wiped and replaced in `apps/hub/public/play/<slug>/` (139–147). Needs `GAME_REPOS_GITHUB_TOKEN`,
    `GH_TOKEN` or `GITHUB_TOKEN`.
- **Fetched from GitHub, never from the local sibling repos**: the game sessions' audio reaches the hub only after
  their branches are merged and a new web-build artifact exists (or the clone path builds from the default branch).
- Gitignored (`.gitignore:17–18`), stripped from builds (`apps/hub/vite.config.ts:67–76` `dropFetchedBuilds`),
  404 on the hub host in production (`deploy/Caddyfile:138–140`): production games live on `play.<domain>`.
  The copies are a dev convenience only.

## 4. How games launch (matters for transitions)

Full-page navigation in the same tab, no iframe: `launch` (`core/shell.ts:1209`, optional 18+ confirm at
`:1219`) → `travel` (`:1232`): wipe shown (`:1236–1238`, CSS 380 ms), `portal.enter` RPC, `plaza.travel`,
`ENTER_FADE_MS = 400` (`:1229`), then `location.assign` (`:1268`); failure at `:1269–1276`. Return lands on
`/hub/#from=<id>` (`travel.ts:52`); bfcache resume via `pageshow` (`shell.ts:1765–1770`). The sandbox gate also
navigates (`core/gates.ts:27`). **Hub audio dies on every launch**, so the exit sound must fit the 400 ms wipe,
and the arrival sound plays on the next page after the first gesture.

## 5. Budgets

| Budget | Value | Measures | Where | Affected by hub audio? |
|---|---|---|---|---|
| Prod bundle | 800,000 B gzip | `.js` in `apps/hub/dist` only | `scripts/check-prod-bundle.mjs:13` | only the audio engine code (~10–15 KB) |
| Realm assets | 50 MB per realm | `public/world/realms/<realm>/` only | `scripts/check-realm-assets.mjs:5` | no (folder unused) |
| Vite chunk warning | 900 kB | per JS chunk | `apps/hub/vite.config.ts:160` | no |
| First load (doc) | < 8 MB; realm ≤ 9.2 MB at default spawn | docs only | `m3/README.md:55`; second-world spec `:127,:253` | yes if audio loads at boot → it must not |
| Plaza audio (doc) | **< 1 MB total, after the first frame** | docs only | gameplay plan `:352` | yes — see the architecture doc for the change |

- Nothing enforced counts `public/` files; there is no asset allowlist to register audio in.
- Caching: `/world/*` gets `max-age=3600, stale-while-revalidate=86400` (`deploy/Caddyfile:159–172`); any other path
  gets `max-age=300`. → put audio under `public/world/audio/`.
- `deploy/scripts/lib.sh:62–68` precompresses only text/glb (correct: audio is served as-is).
- Caddy forces `status 200` and strips `Content-Range` (`Caddyfile:101–107,150–156`) → **fetch + `decodeAudioData`
  only**; do not stream through `<audio>` (Safari needs range requests).
- CSP (`Caddyfile:126`) has no `media-src`/`default-src`, so audio is not blocked.

## 6. Engine hooks (where audio attaches)

- **Loop**: `renderer.setAnimationLoop` (`core/shell.ts:712–813`), `dt = min(delta, 0.05)`. Order: `player.step`
  :722 → `engine.update` :754 → `content.update` :755 → `remotes.update` :756 → `placeCamera` :783 →
  `considerPortal` :788 → render :789.
- **Listener**: `world.camera` (`core/engine.ts:27`), placed at `shell.ts:1067–1072`. Player rig `world.rig`
  (`engine.ts:78–86`, position copied at `shell.ts:746`).
- **First gesture**: gate form handlers (`login.ts:273–314`), canvas `pointerdown` (`shell.ts:690`), window
  `keydown` (`:621`), the capture listeners `dropPadPrompts` (`:680–681`, catch every key/click). Remembered
  accounts and guests in the same tab enter with **no gesture** (`login.ts:319,329–334`), so audio must start on
  the first plaza input. Gamepad has no DOM gesture (polled at `:717`) — browsers do not count it as activation.
- **Playable**: first frame → `gate.ready()` (`shell.ts:790–794`); gate leaves after 350 ms (`login.ts:384`).
- **Tab hidden**: no audio handling; `Timer.connect(document)` (`shell.ts:304`). Window blur clears keys (`:682–687`).
- **No event bus** in `apps/hub/src`. Choke points to wrap: `launch`/`travel` (`shell.ts:1209,1232`), `showRelics`
  (`:1353`), `considerPortal` (`:1165`), interaction dispatch (`:666`, `:979`), `content.update` zone changes
  (`content.ts:550–617`), `overheads.show` (`overheads.ts:62`), `enterInterior`/exit (`content.ts:514,599–608`).
  Subscriptions that exist: `RemoteWorld.onRoster` (`net/remoteWorld.ts:137`, no join/leave diff),
  `Plaza.onEmote` (`net/plaza.ts:262`), `animated[]` registry (`v2/core.ts:31`), `RealmContent` hooks.

## 7. Every event that should make a sound

### World and zones
| Event | Source (file:line) | Notes |
|---|---|---|
| Plaza outdoor (default zone) | `content.ts:165`, zone `content.ts:73,944` | open-air bed: crowd, holo hum, wind |
| Monument / relic pedestal at origin | `plaza.ts:26–49`; sockets light `content.ts:909–915` | positional hum; socket light-up sound |
| Five artist buildings (72° slots, r≈144–174 m) | `content.ts:169–175`, `building-colliders.ts:25–54` | castle, White House, Green Hill, Bar, Kennel |
| White House flag / gold coin field | `buildings.ts:107–124`, `:157–191` | positional flag flap, coin shimmer |
| Green Hill waterfall | `buildings.ts:290–305` | positional water loop |
| Billboard, 18 palms | `billboard-layout.ts:14`, `prop-layout.ts:15` | billboard electric buzz; palm rustle optional |
| Bar door zone (< 9 m `door`, < 2.6 m enter) | `content.ts:573–589`, `enterInterior` `:514–521` | music bleeds from the door; door sound on enter |
| Bar loading | `content.ts:400–424` (`zone='loading'`) | — |
| Bar interior (y = −300) | `interior.ts:10`; `inInterior()` `content.ts:943` | room tone, club music from 2 `speaker` markers (`club-interior-colliders.ts:70–71`) |
| Bar exit (< 1.8 m of `entry`) | `content.ts:599–612` | door sound, back to plaza bed |
| Bar props | dartboard `:75`, foosball `:110`, rope light `club-interior.ts:259–268`, neon flicker `neon-sign.ts:72–88` | neon buzz positional; occasional dart/foosball one-shots |
| Hall of Champions opens (all Four Lights) | `content.ts:906–907`, `hallOfChampions.ts:218–224` | big stone/energy reveal |
| Sandbox gate (dev only) | `core/gates.ts:17–28`, `content.ts:713–715` | reuse portal hum/whoosh |

### Portals (6 rings, r = 96, trigger r 2.4, approach 18 m)
| id | Game / genre | World (x, z) | Colour |
|---|---|---|---|
| `hpos10i` | HPOS10I, Green Hill Zone — momentum platformer | (0, −96) | #39ff6a |
| `nobu` | NOBU: Saviour Dog, Kennel — 3D platformer | (56.4, 77.7) | #ff8a1f |
| `peoples-bitcoin` | The People's Bitcoin, White House — 18+ satire, online | (−91.3, −29.7) | #ffc233 |
| `sproto` | Sproto Duel, Castle — wizard duels | (−56.4, 77.7) | #7b5cff |
| `sproto-open-world` | Sproutvale — action RPG / shooter | (87.7, −39.0) | #a6ff4d |
| `sproto-racer` | The Paddock — kart racer | (83.2, −47.9) | #19d3c5 |

Events: idle (always, positional), approach < 18 m (`nearestPortal` `shell.ts:1151–1163`), inside ring + 1 s dwell
(`stepPortalDwell` `travel.ts:34–40`, "Entering X…" `shell.ts:1135–1143`), launch (`considerPortal` → `launch`
`shell.ts:1181`), wipe/exit (`shell.ts:1236–1268`), launch failure (`:1269–1276`), 18+ confirm dialog (`guide/hud.ts:196`).
Rings are disabled inside the Bar (`content.ts:958`). Presence glow tiers update every 30 s (`m3/livingPortals.ts:312`,
`content.ts:768–785`). Visually the rings are posts + sign with no idle animation (`buildings.ts:41–59`) — sound has to
carry the "alive" feeling.

### Arcade cabinet (Bar, three games)
`ARCADE_GAMES` (`config.ts:37–46`): sproto-arcade, sproto-fighter, sproto-coop-battle. Walk-up ≈ (−8.0, −300, 16.0)
(`arcade-layout.ts:15–17`). E / pad A → `playArcade` (`content.ts:707–712`) → picker (`v2/arcade-picker.ts`): show
:152, move :177–179, choose :137–141 → `ctx.travel(game)` → same launch path. Close :143–146/:175. Coin slot
"saga door" beside it (`saga-doors.ts:62–65`, `hub_arcade_vcoin_game`).
**No coin-in cost and no attract mode exist** — sound adds both as flavour (attract loop at the cabinet,
coin-in on choose); no gameplay change.

### Progression, boards, purchases
| Event | Source | Notes |
|---|---|---|
| Relic gained live | `shell.ts:1688–1689` → `showRelics` `:1353–1370` | hub never grants; the roster delivers |
| Relics shown at session open / restore | `shell.ts:1396`, `:1542` | silent (not a gain) |
| Trip / return card (relics, Verse since leaving) | `showTripCard` `shell.ts:1428–1453`, `guide/hud.ts:170` | arrival summary |
| Verse changed (HUD) | `showVerse` `shell.ts:1345–1350` | |
| Ticket → Verse exchange | `exchangeTickets` `shell.ts:512–537`; ok `menu.ts:555–560`, fail `:561–564` | |
| Pet purchase (Sprotel store) | arm `v2/sprotel-store.ts:353`, buy `:399`, success `:451–458`, refused `:461`, late `:431–433` | |
| Pet deploy / recall, spawn poof | `shell.ts:229`; `v2/pets.ts:292` | |
| Relic job board / dialog | `job-board.ts:27`; `job-list.ts:55–65`, Play `:31–35` | |
| Bar leaderboard pages (every 8 s) / new #1 | `barLeaderboard.ts:203–215`, `:152–163` | |
| Saga doors examine (unlock / closer / locked) | `content.ts:739–752`, `saga-doors.ts:98–111` | |
| "Ticket fragments" / pickups | — | **do not exist in the hub**; nothing to hook |

### Player movement
Walk 7.8, sprint 16 m/s, jump 6.4 (`core/movement.ts:3`). Jump `physics.ts:194–197`; landing = `player.grounded`
false→true (`:180,:209`); airborne `shell.ts:736–741`; fall rescue `:724–730`; warp (door / teleport) `:765–782`.
Footfalls: `gaitPhase` 0..1 (`avatar.ts:113,306–307`, left foot at t = 0, private), otherwise integrate distance from
`planarSpeed` (`shell.ts:734`). Surfaces: outdoor granite paving (`plaza.ts:9–24`), Bar gloss floor
(`club-interior.ts:90`, inside ⇔ `groundHeight` −300); no grass or water. Flying Midget avatar flies while moving
(`config.ts:136`) — no footsteps then. No swim. Emotes have no animations.

### UI
- Login gate (`login.ts`): tabs :273–285, submit :302 (errors :262–266), guest :311, success `enter()` :203, leave :214.
- Esc menu (`menu.ts`): open `show` :732, close `hide` :753, tab `setTab` :713, all buttons via local `el()` (:144);
  a delegated listener on `#menu` (:155–166) catches every click; pad focus `.click()`s (`core/pad-focus.ts:141–155`),
  focus move `:111`. Disabled (locked) chips :457, :637.
- HUD/guide (`guide/hud.ts`): help :90, confirm :196/:135, dismiss :181; account panel `shell.ts:1465–1563`.
- Chat (`chat.ts`): open :270, send :336, error :349–353, receive :357, system :461.
- Overlays without click routing: arcade picker, Sprotel talk (`v2/sprotel-talk.ts` show :259, apply :222, farewell
  :224–231, hide :243), Sprotel store, job list (arrow nav :72–76).
- Interaction prompt appears/changes: `updateHint` `shell.ts:1126–1149`.

### NPCs and multiplayer
- Sprotel greet one-shot (`realms/plaza/sprotel-npc.ts:88`), talk lines; patrons' barks (`content.ts:325–332,624–628`).
- Sims lines (`sims/sims.ts:240–247`).
- Emotes 1/2/3 wave/dance/cheer: local `sendEmote` `shell.ts:817–824`, remote `plaza.onEmote` `:1676–1681`.
- Remote players: join/leave by diffing `onRoster` (`net/remoteWorld.ts:69–82,114–118`); near tier ≤ 6 within 30 m
  have per-player Groups (`remotes.ts:131–145`, anim `:306`, landing detection `:310–338`) — the parents for
  positional footsteps/emotes. Far tier is instanced (no per-player audio).
- Plaza connection status (`net/plaza.ts:126–133` → `shell.ts:1601–1614`).

## 8. Gaps to close (feeds the sound map and architecture)

1. Audio engine (context unlock on first plaza input, buses, limiter, cache, voices, spatial, fallback, hidden-tab).
2. Music director for the hub's states (gate, plaza, Bar, portal focus, leaving, arriving) with stingers.
3. Plaza ambience bed + positional emitters (monument, waterfall, flag, coin field, billboard); Bar room tone + club
   music from the speakers + neon buzz.
4. Portal identity: per-game idle hum + musical hint on approach, dwell charge, enter whoosh fitted to the 400 ms wipe.
5. Arcade cabinet attract loop + coin-in; picker sounds.
6. Footsteps (stone / gloss), jump, land, warp, fall rescue.
7. Relic gain, socket light, Hall of Champions, trip card, Verse/ticket exchange, pet purchase, saga doors, boards.
8. UI ticks for menu, chat, HUD, overlays, errors; Sound settings (master/music/sfx/ambience + mute) on the Items tab.
9. Multiplayer: join/leave, remote emotes and footsteps (near tier only), chat receive, connection lost/back.
10. Tests: coverage, asset QA, director; doc budget update.
