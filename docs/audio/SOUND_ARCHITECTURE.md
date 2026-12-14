# Hub sound architecture

How the plaza's own audio works (`apps/hub/src/audio/`). The games keep their own audio; the bundled copies under
`apps/hub/public/play/` are not touched (see `SOUND_QA.md` for how they are fetched). What each sound is and
where it fires is in `SOUND_MAP.md`; prompts and settings are in `prompts.json`; the generation record of every
shipped file is the `source` block of its entry in `apps/hub/public/world/audio/sound_manifest.json`.

## Rules

- Audio is never authoritative and never throws into gameplay. Every `audio.*` call is wrapped; `hooks.frame()`
  catches; a missing or broken file is logged once (dev only) and skipped.
- No `AudioContext` before the first gesture (no autoplay warning). The first `pointerdown`, `keydown` or
  `touchend` anywhere (capture phase) unlocks. One-shots asked for while locked are dropped; loops wait.
- Nothing loads before the first plaza frame. Then the manifest, the `boot` scope and the `plaza` scope.
- Leaving for a game: everything but the sfx bus fades inside the 400 ms wipe (0.38 s), the portal whoosh plays
  through. A failed launch, or a bfcache return (`pageshow` persisted), restores the buses.

## Modules

| File | What it does |
| --- | --- |
| `index.ts` | The `audio` facade used everywhere: init, afterFirstFrame, unlock, play, scopes, director, stinger, leave/resume, volumes, mute, settings listeners. Node-safe (tests import modules that play sounds). Dev exposes `window.__hubAudio`. |
| `engine.ts` | Web Audio engine: one context; buses music / ambience / sfx / ui, each input → duck → volume → master → limiter (compressor −6 dB, 8:1, 3 ms) → output. Per-variant fetch and decode (bytes may prefetch before unlock, decode after). Voice caps per sound (steal oldest) and per bus (music 8, ambience 20, sfx 28, ui 8; steal lowest priority). Panner per positional voice (inverse distance, HRTF at priority ≥ 60). Optional per-voice low-pass. Music loops run on the bar grid (`loopEnd` from bpm × bars, guards AAC padding). Stingers bypass the music duck. `pending` entries are silent. |
| `manifest.ts` | Manifest parsing (bad and duplicate entries dropped, defaults filled), variant files per format, Opus-or-AAC choice. |
| `settings.ts` | Volumes and mute in `localStorage` (`hub:audio:<bus>`, `hub:audio:muted`); slider → gain is v². |
| `variation.ts` | Round-robin variants without immediate repeats, pitch and gain jitter. |
| `footsteps.ts` | Step timing from distance travelled (walk 1.55 m, sprint 2.6 m), surface by height (Bar gloss below y −150). |
| `director.ts` | Music state machine: silent → plaza ↔ bar → leaving. Plaza theme (two takes, one per visit, alternated in `sessionStorage`; only that take is decoded, a take is ~30 MB of PCM). Portal focus: within 18 m of a ring the theme drops to 1 − 0.68·closeness and its own low-pass sweeps 20 kHz → 1.2 kHz while the ring's music hint plays positionally. Bar club music from two speakers, starting together on the bar grid, leaking out at −8 dB within 26 m of the club door. Arrival stinger on `#from=` returns. Stingers duck the music. |
| `hooks.ts` | The world and social layer driven once per frame from `shell.ts` (`AudioFrame`): listener, local footsteps / jump / land / heavy land / long-fall wind (2D), portal scopes, hums, hints, approach and dwell, plaza beds and crowd (crowd follows players present), positional emitters, Bar room, remote footsteps (near tier, within 14 m), join/leave (6 s grace after connecting, 1.5 s apart), emotes, trip rewards queued until unlock. |

## Integration points

- `core/shell.ts`: `audio.init()` and `createHubAudio()` after chat and remotes; `firstFrame()` with the first
  rendered frame; `feedAudio()` after `considerPortal()` each frame (listener = head + 0.35 × (camera − head));
  `travelStart()` / `travelFailed()` in `travel()`; `fallRescue()`; emotes (own and remote); relics from the roster
  and the trip card; Verse rises; `ui_prompt` for a new interaction prompt; `sfx_warp` on content warps;
  connection lost/back; the M key (mute, with a chat line).
- `remotes.ts`: `forEachNear()` hands near-tier players to the frame.
- `realms/plaza/content.ts`, `barLeaderboard.ts`, `sprotel-npc.ts`: club door, arcade scope and attract loop,
  saga doors, relic sockets, Hall of Champions, new #1, patron barks, pets, board flips, Sprotel greet.
- UI: `menu.ts` (Sound block on the Items tab: five sliders, Mute, "M mutes. Saved in this browser."), `chat.ts`,
  `login.ts`, `guide/hud.ts`, `core/pad-focus.ts`, `v2/arcade-picker.ts` (coin-in, start), `v2/sprotel-talk.ts`,
  `v2/sprotel-store.ts`, `realms/plaza/job-list.ts`.

## Scopes

| Scope | Loaded | Contents |
| --- | --- | --- |
| `boot` | after the first frame | UI, footsteps, jump/land, arrival |
| `plaza` | after `boot` | beds, emitters, portal one-shots, emotes, presence, stingers (the theme loads only the take it plays) |
| `bar` | inside 45 m of the club door, or in the Bar | Bar beds, club music, doors, board, Sprotel |
| `arcade` | entering the Bar interior (unloaded on leaving) | cabinet attract loop, coin-in, start |
| `portal:<game>` | inside 62 m of that ring | its hum and music hint |

## Files and budget

Each sound ships as Opus `.ogg` (preferred) and AAC `.m4a` (Safari) under `public/world/audio/` (Caddy caches
`/world/*`). Loudness: music −16 LUFS / −1.5 dBTP, ambience −24 LUFS / −3 dBTP, sfx peak −1 dBFS, ui −3 dBFS;
music loops are cut to whole bars with a one-bar seam crossfade.

Budget, enforced by `apps/hub/test/audio-manifest.test.ts`:

| | Old (plan E2) | New |
| --- | --- | --- |
| Plaza audio | under 1 MB total, after the first frame | `boot` scope ≤ 1 MB Opus, after the first frame |
| `plaza` scope | — | ≤ 6 MB Opus (one theme take is fetched per visit) |
| All hub audio | — | ≤ 12 MB Opus, ≤ 16 MB AAC (a browser fetches one format) |

The JS bundle budget (800,000 B gzip) is unchanged.

## Tests

`audio-engine`, `audio-director`, `audio-hooks` (fake Web Audio / fake ports) and `audio-manifest` (schema, files,
every id the code plays exists and every manifest id is played, generation records, no URLs, budget) run in
`npm test`.
