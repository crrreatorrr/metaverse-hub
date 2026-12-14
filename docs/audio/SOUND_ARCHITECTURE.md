# Hub sound architecture

How the plaza's own audio works (`apps/hub/src/audio/`). The games keep their own audio. The bundled
copies under `apps/hub/public/play/` are not touched; `SOUND_QA.md` explains how they are fetched.

- What each sound is and where it fires: `SOUND_MAP.md`.
- Prompts and generation settings: `prompts.json`.
- The generation record of every shipped file: the `source` block of its entry in
  `apps/hub/public/world/audio/sound_manifest.json`.
- The shared spec: `~/games/audio-overhaul/AUDIO_SPEC.md`. §9 holds the values all ten games align to.
  Where the hub differs, the reason is under [Deviations from AUDIO_SPEC §9](#deviations-from-audio_spec-9).

## Rules

1. **Audio is never authoritative and never throws into gameplay.**
   - Gameplay never reads the audio clock or waits on a sound.
   - Every `audio.*` facade call is wrapped in try/catch, and `hooks.frame()` catches too.
   - A missing, 404 or undecodable file is logged once (dev builds only) and skipped.
2. **No AudioContext before a user gesture**, so the browser shows no autoplay warning. The context is
   created inside the first gesture, in try/catch. If that fails, the hub runs silent.
3. **Nothing loads before the first plaza frame.** After it comes the manifest, then the `boot` scope, then
   the `plaza` scope.
4. **Everything goes through the engine.**
   - No module outside `src/audio/` creates an AudioContext, an `<audio>` element or an oscillator.
   - Every sound reaches `ctx.destination` only through its bus, the master gain and the limiter.
   - The `.play()` calls elsewhere in `src/` are Three.js animation actions, not sound.
5. **No per-frame allocations on the audio path.** `shell.ts feedAudio()` → `hooks.frame()` → the facade →
   the director and engine reuse their objects. Option objects are created per sound *event*, such as a
   footfall or an emote, never per frame.

## Modules

| File | What it does |
| --- | --- |
| `index.ts` | The `audio` facade every caller uses: init, afterFirstFrame, unlock, unlocked/running, play, scopes, entry, duck/unduck, listener, director, stinger, leave/resume, volumes, mute, settings listeners. It installs the gesture and page-lifecycle listeners. It is node-safe, because tests import modules that play sounds. Env values are read field by field (`viteEnv()`), so the bundle carries only `DEV` and `BASE_URL`. Dev builds expose `window.__hubAudio`. |
| `engine.ts` | `AudioEngine`: context lifecycle, manifest, per-variant loading, voice admission and stealing, the HRTF budget, the listener, the edge fade and the `?audiolog=1` trace. Exports `loopSeconds(entry)`. |
| `mixer.ts` | The bus graph, master and limiter, keyed ducks, volumes (v² curve), hidden-tab fades and `fadeAll`/`restoreAll`. |
| `voice.ts` | `VoiceImpl`, the public `Voice` handle and `PlayOptions`. Also the node pool (`NodePool`), panner setup, listener and position glides, and the edge-fade curve. |
| `variation.ts` | dB↔gain, pitch jitter and gain jitter (±1.5 dB). |
| `manifest.ts` | Manifest types and parsing (bad and duplicate entries are dropped and defaults filled in), variant files per format, and the Opus-or-AAC choice. |
| `settings.ts` | Volumes and mute in `localStorage` (`hub:audio:<bus>`, `hub:audio:muted`). |
| `log.ts` | The `?audiolog=1` ring: `window.__audioLog` holds `{ t, from, to, reason }`, capped at 500 entries. |
| `director.ts` | `MusicDirector`: the music state machine, the bar grid, zone crossfades, portal focus and dwell, the Bar door leak, stingers and leave/resume. It talks to the engine only through `MusicPort`. |
| `hooks.ts` | `createHubAudio()`: the world and social layer, driven once per frame from `shell.ts` with one reused `AudioFrame`. Also `RemoteStepPool` (32 fixed slots) and `nextThemeVariant()`. |
| `footsteps.ts` | `FootstepClock`: steps come from distance travelled (walk 1.55 m, sprint 2.6 m) and return one reused event. `surfaceAt(y)` gives stone in the plaza and gloss in the Bar (below y −150). |

## Mixer

```
voice: source → [low-pass] → fade gain → level gain → [panner] ─┐
                                                                 ▼
music     ─ input → duck → volume ─┐
ambience  ─ input → duck → volume ─┤
sfx       ─ input → duck → volume ─┼→ master (mute, v² slider) → limiter → destination
ui        ─ input ────────→ volume ─┘
stingers  ─────────────────→ music volume  (after the duck: they are what the music ducks under)
```

- **Limiter:** a DynamicsCompressor with threshold −6 dB, knee 0, ratio 8, attack 3 ms and release 250 ms.
- **The ui bus has no duck stage**, so it cannot be ducked.
- **Volumes:** five sliders (master, music, ambience, sfx, ui) with a v² curve, smoothed over 30 ms and kept
  in `localStorage`. Mute zeroes the master gain and is separate from the master slider. M toggles it, and
  the Sound block on the Items tab also has a Mute switch.
- **Voice gains:** each voice has two gains. *fade* carries fade-ins, fade-outs and steal fades. *level*
  carries `gainDb`, jitter, `setGain` and the edge fade. Without the split, a `setGain` straight after a
  fade-in would cancel the fade-in.

### Ducking

Ducks are **keyed**. The deepest duck in force on a bus wins. Ducks never multiply and never cut each other
short. When a duck's hold ends, the bus releases, using that duck's own release, to the next-deepest duck
still in force. So the bus is fully back only after the last hold. Re-ducking the same key replaces it in
place, and `unduck(key)` ends it early.

| Duck | Bus | Depth | Attack | Hold | Release | Caller |
| --- | --- | --- | --- | --- | --- | --- |
| Default (`duck(bus, db)`) | any but ui | as given | 30 ms | 250 ms | 300 ms | `audio.duck(db, hold)` |
| Stinger | music | −8 dB | 50 ms | the stinger's real length (4 s if unknown) | 500 ms | director, key `stinger:<id>` |

The same stinger is not started again while it is still playing. A skipped stinger does not duck.

### Voice limits

The engine's `admit()` picks a victim first and stops it only once the new sound is accepted. A stolen voice
fades out over 15 ms. Voices that are already fading out do not count toward any cap.

| Limit | Value | When full |
| --- | --- | --- |
| Per sound | manifest `maxInstances` | steal that sound's oldest voice |
| Bus `music` / `ambience` / `sfx` / `ui` | 8 / 20 / 28 / 8 | steal the bus's lowest-priority voice, oldest first among equals |
| All voices | 32 | the same rule across every bus |
| Repeat gap | manifest `minGapMs`, default 25 ms | a second start of the same id inside the gap is dropped, unless it has higher priority |

- A new voice never steals one with higher priority.
- A loop of equal priority never replaces a running loop. Without this rule, loops would endlessly restart
  by stealing each other.
- **Example flood:** 30 remote players emoting in the same 100 ms.
  1. hooks keeps the 8 closest emotes and plays at most 4 per 500 ms.
  2. The 25 ms gap then collapses same-instant starts of one id.
  3. The sfx cap of 28 bounds whatever is left.

  Your own emote plays at priority 70 and remote ones at their manifest priority (60), so remote emotes
  never block or steal yours.

### Variation

- **Variants:** a random variant is chosen, never the same one twice in a row.
- **Pitch jitter:** from the manifest's `pitchJitter` (default ±3%, footsteps and impacts ±6%).
- **Gain jitter:** ±1.5 dB on varied one-shots.
- **Exempt:** music is never jittered, and loops get no gain jitter.

## Spatial model

- **Listener tied to the camera.**
  - Position: the head plus 0.35 × (camera − head). Head height comes from the character's body height,
    recomputed only when the character changes.
  - Forward: the camera's direction. Up: the camera's world up.
  - The engine glides the listener AudioParams over 30 ms, so moving it every frame does not zipper.
  - Frames that don't change it are skipped.
  - Firefox falls back to `setPosition`/`setOrientation`.
- **Panners.**
  - Only entries with `spatial: '3d'` that are played with a position get a PannerNode. They use the
    `inverse` distance model with `distance.refDistance`, `distance.maxDistance` and `distance.rolloff`.
  - The default distance is ref 2 m, max 60 m, rolloff 1.
  - Positions are copied at `play`, so callers may reuse vectors.
- **HRTF budget.** Voices with priority ≥ 60 get HRTF while fewer than 8 HRTF panners are in use: portal hums
  and events, your own footsteps, nearby emotes. Every other voice uses equal-power. A slot frees when its
  voice ends.
- **Edge fade.** With the inverse model alone, a sound still plays at about −17 dB when the listener reaches
  `maxDistance`. So a positional loop also fades linearly to silence over the last 25% of the span from
  `refDistance` to `maxDistance`. This is recomputed in `setListener` and `setPosition` without allocating.
  A loop therefore starts and stops inaudibly at its edge.
- **Emitters** (in `hooks.ts`):
  - A positional loop starts within its manifest `maxDistance` + 5 m and stops beyond `maxDistance` + 15 m.
    Until the manifest loads, the setup radius stands in.
  - Distance is measured from the listener.
  - Emitters: the waterfall, the flag, the gold coins, the billboard, the holo statue, the castle, the White
    House, the green hill, the kennel, and the club neon sign in the Bar.
- **Portals.** Each ring has a hum (`amb_portal_hum_<game>`, out to about 50 m) and a positional music hint
  (`mus_portal_<game>`, about 25 m). Its `portal:<game>` scope loads about 12 m before the hum can start.
- **Other players.**
  - Footsteps play positionally for the 6 nearest remotes within 14 m. A jump faster than 30 m/s is a
    teleport, not a step.
  - Emotes play positionally, are dropped beyond 30 m, keep the 8 closest, and play at most 4 per 500 ms.
  - Join and leave sounds wait 6 s after connecting, are spaced 1.5 s apart, and stop above 40 players
    present.
- **Bar door.** Club music leaks out positionally at the door at −8 dB. It turns on within 26 m and off
  beyond 28 m.

## Music director

### States

| State | Enters when | Plays | Leaves when |
| --- | --- | --- | --- |
| `silent` | boot | nothing | audio is unlocked and the manifest is ready |
| `plaza` | unlock outside the Bar; back from the Bar; resume | `mus_plaza_theme`, one take per visit; the door leak near the club | zone → bar, or leave |
| `bar` | unlock in the Bar; zone → bar | `mus_bar_club` from two speakers, started together | zone → plaza, or leave |
| `leaving` | a launch starts (`leave()`) | everything fades out over 0.35 s inside the 400 ms wipe | a failed launch (`resume()`), or a bfcache return |

`onTransition(from, to, reason)` fires on every change. The reasons are `unlock`, `zone`, `zone-reuse`,
`leave`, `launch-failed` and `resume`. With `?audiolog=1`, each change lands in `window.__audioLog`.

### Bar grid and transitions

- **Grid length.** A loop's period is its decoded length once known. A decoded length within 0.25 s of
  `music.loopSeconds` counts as AAC padding, and the tempo length is used instead, because the engine sets
  `loopEnd` to it. Until the length is decoded, `music.loopSeconds` is used.
- **Bar and beat.** Bar = loop ÷ `music.bars`, and beat = bar ÷ `music.beatsPerBar`. Bar lines count from
  the track's real start (`voice.startedAt` minus any start offset).
- **Zone change** (plaza ↔ bar). The new zone must hold for 0.4 s first. Then the incoming track starts on
  the outgoing track's next bar line at least 0.1 s ahead. If that line is more than 2.5 s away, it starts
  on the next beat instead. Both tracks cross over one bar of the outgoing track, clamped to 0.8–2.5 s.
  That is 2.4 s from plaza to bar and 2.14 s from bar to plaza.
- **No tempo data.** The incoming track starts 0.1 s ahead, with a 1.5 s equal-power crossfade.
- **Equal-power fades** are driven from `update()` as 6 short linear steps per fade.
- **Turning back at the door.** A track still fading out comes back to full level instead of a second copy
  starting. A scheduled track that never started is dropped.
- **The Bar door.** Speakers start in phase with the door leak, and the leak picks up in phase with the
  speakers.
- **One theme take per visit.** Takes alternate through `sessionStorage` (`hub:audio:theme`) and are resolved
  when the theme plays. Only that take is fetched and decoded; a take is about 30 MB of PCM.

### Portal focus and dwell

| | Theme gain | Theme low-pass | Ramp |
| --- | --- | --- | --- |
| Outside 18 m of a ring | 1 | 20 kHz (open) | — |
| Approaching (18 m → 3 m) | 1 − 0.68 × closeness | 20 kHz → 1.2 kHz (exponential) | 0.25 s gain, 0.4 s cutoff |
| Dwell charging in the ring | a further −10 dB | 600 Hz | lands as the 1 s dwell completes |
| Stepping out before launch | back to the focus level | back to the focus cutoff | 0.8 s |
| Launch | → 0 | — | 0.35 s (inside the wipe) |
| Launch failed | restart on the old grid at the point the track would have reached | open | one-bar fade-in |

- hooks reports a dwell (`DirectorInput.dwell`, `entering`) only while it can still launch. A held dwell,
  where a player comes back standing in a ring, is not reported.
- The dwell-charge sfx is cut over 0.12 s when the player steps out.

### Stingers

- **`stg_arrival`:** on a return to `/hub/#from=<id>`, after unlock.
- **`stg_hall_open`:** the first time the Hall of Champions opens.
- **`stg_new_record`:** a new #1 while you are in the Bar.

They play on the music bus after the duck, and they duck the music as listed under Ducking.

## Loading

| Scope | Loaded | Contents |
| --- | --- | --- |
| `boot` | after the first frame | UI, footsteps, jump/land, arrival |
| `plaza` | after `boot` | beds, emitters, portal one-shots, emotes, presence, stingers (the theme loads only the take it plays) |
| `bar` | within 45 m of the club door, or in the Bar | Bar beds, club music, doors, board, Sprotel |
| `arcade` | on entering the Bar interior (unloaded 1.2 s after leaving it) | cabinet attract loop, coin-in, start |
| `portal:<game>` | as that ring's hum comes into range | its hum and music hint |

- **Fetch and decode.** Bytes are fetched per variant (`id#index`) and may arrive before unlock. Decoding
  happens after unlock.
- **Music.** `loadScope` skips music entries with more than one take; the director loads the take it plays.
- **Format.** Opus `.ogg` is used where `canPlayType` reports it (Chrome, Firefox, Safari 18.4+), and AAC
  `.m4a` elsewhere. A variant that lacks one format falls back to the other.
- **Pending entries.** An entry with `status: 'pending'` is listed and wired but has no file yet. It is never
  fetched, and `play` returns null.
- **Waiting sounds.** A loop asked for before its buffer is ready waits and starts once decoded (or with
  `waitForLoad`). A one-shot that isn't ready is dropped.

## Page lifecycle, iOS and pause

| Event | What happens |
| --- | --- |
| First `pointerdown` / `keydown` / `touchend` / `click` (capture phase on `window`; the listeners are never removed) | create the context in try/catch, resume it, and decode what has been fetched. One-shots asked for while locked are dropped; loops wait. |
| Any later gesture while `state !== 'running'` and the tab is visible | `resume()`. iOS reports `interrupted` (a phone call, a Bluetooth switch), not only `suspended`. |
| `statechange` to `suspended` or `interrupted` while visible | try `resume()` at once; if it fails, the next gesture tries again. |
| Gamepad-only player | `shell.ts` sees a new pad button press while sound is locked and calls `unlock()`. If sound is still off 1 s later (a pad press is not a user activation), chat shows once per visit: "Press any key or click to turn on sound." |
| Context asleep (interrupted, hidden, cached) | one-shots are dropped so they don't all play when it wakes; loops keep waiting. |
| Tab hidden | the buses fade out over 50 ms, then the context is suspended. A suspend left over from an earlier hide is ignored. |
| Tab visible | resume, then fade in over 150 ms. |
| Launch into a game (full-page navigation after a 400 ms wipe) | `leave()`: the director goes to `leaving` and every bus but sfx fades over 0.38 s, so the portal whoosh plays through. |
| `pagehide`, persisted (bfcache) | suspend. |
| `pagehide`, not persisted | close the context and tear down. Every later call is a no-op, and a new gesture would build a fresh context (decoded buffers are kept). |
| `pageshow`, persisted (back from a game via bfcache) | resume, restore the buses and `director.resume()`. hooks restarts its beds on the first frame that isn't traveling. This works in any order relative to `visibilitychange`. |
| Launch failed | `travelFailed()` → `audio.resume()`: buses restored, music back on the old grid. |
| iOS silent switch | respected: the hub never sets `navigator.audioSession.type`. |
| Pause | the hub has no pause; menus overlay a running world (see Deviations). |

## Settings

- **Location:** the Sound block on the menu's Items tab.
- **Controls:** five sliders (master, music, ambience, sfx, ui) in steps of 5, and a Mute switch. The note
  under them reads "M mutes. Saved in this browser."
- **Defaults:** master 0.8, music 0.7, ambience 0.8, sfx 0.9, ui 0.8.
- **Live updates:** `audio.onSettingsChange` repaints the menu when M is pressed while it is open.

## Fallbacks

- **No Web Audio, or creating the context fails:** silent. Every call is a no-op.
- **Manifest fails to load:** silent. It is logged once in dev.
- **A file 404s or fails to decode:** that variant is skipped, and other variants still play.
- **`pending` entries** (25 ids whose generation is waiting for approval): silent by design. The hub has no
  synth or legacy fallbacks.
- **Opus unsupported:** AAC.

## Integration points

- **`core/shell.ts`.**
  - Setup and per frame: `audio.init()` and `createHubAudio()` after chat and remotes; `firstFrame()` with
    the first rendered frame; `feedAudio()` after `considerPortal()` every frame (one reused frame object,
    listener and up vectors); the pad unlock poll.
  - Events: `travelStart()` and `travelFailed()` in `travel()`; `fallRescue()`; emotes (own and remote);
    relics from the roster and the trip card; Verse rises; `ui_prompt` for a new interaction prompt;
    `sfx_warp` on content warps; connection lost and back.
  - The M key mutes and posts a chat line.
- **`remotes.ts`:** `forEachNear()` fills the `RemoteStepPool` with no closure per frame.
- **Plaza content:**
  - `realms/plaza/content.ts`: the club doors, the arcade scope and attract loop, saga doors, relic sockets,
    the Hall of Champions, new #1, patron barks and pets.
  - `barLeaderboard.ts`: board flips.
  - `sprotel-npc.ts`: the Sprotel greeting.
- **UI:** `menu.ts` (the Sound block), `chat.ts`, `login.ts`, `guide/hud.ts`, `core/pad-focus.ts`,
  `v2/arcade-picker.ts` (coin-in, start), `v2/sprotel-talk.ts`, `v2/sprotel-store.ts` and
  `realms/plaza/job-list.ts`.

## Manifest fields

These follow AUDIO_SPEC §7 and §9, with camelCase names throughout:

- `id`, `bus`, `group`, `files`, `variants`, `loop`, `priority`, `maxInstances`, `gainDb`, `pitchJitter`,
  `minGapMs?`, `scope`, `triggers`, `status`.
- `spatial`: `false | '2d' | '3d'`, and `distance: { refDistance, maxDistance, rolloff }` for `'3d'` entries.
- `music: { bpm, beatsPerBar, bars, loopSeconds }` for music loops.
- `source`: the generation record, whose fields follow the spec's §7 example (`flow_id` and so on).

`audio-manifest.test.ts` rejects snake_case entry fields.

## Files and budget

- **Files:** each sound ships as Opus `.ogg` and AAC `.m4a` under `public/world/audio/`. Caddy caches
  `/world/*`.
- **Loudness:**
  - music −16 LUFS / −1.5 dBTP
  - ambience −24 LUFS / −3 dBTP
  - sfx peak −1 dBFS
  - ui −3 dBFS
- **Loops:** cut to whole bars with a seam crossfade. `process-audio.mjs --check --loop` uses the seam-click
  check.

The budget is enforced by `apps/hub/test/audio-manifest.test.ts`:

| | Old (plan E2) | New |
| --- | --- | --- |
| Plaza audio | under 1 MB total, after the first frame | `boot` scope ≤ 1 MB Opus, after the first frame |
| `plaza` scope | — | ≤ 6 MB Opus (one theme take is fetched per visit) |
| All hub audio | — | ≤ 12 MB Opus, ≤ 16 MB AAC (a browser fetches one format) |

Current totals: Opus 5.63 MB, boot 0.19 MB, AAC 7.35 MB. The JS bundle budget (800,000 B gzip) is unchanged.

## Debugging

- **`?audiolog=1`:** turns on `window.__audioLog`. It records director transitions and context, tab and
  page lifecycle changes as `{ t, from, to, reason }`. Without the flag nothing is created.
- **Dev builds:**
  - `window.__hubAudio` is the facade, including `musicState` and `activeCount(id?)`.
  - `hubAudio.debug()` in hooks reports loops, remotes and the director input.
  - Director lines go to `console.debug('[audio]', …)`.

## Tests

All four run in `npm test`.

- **`audio-engine`** (fake Web Audio in `test/support/fake-audio.ts`):
  - Buses, ducks and limiter: the bus graph and limiter values; keyed ducks (a short shallow duck inside a
    long deep one, and a short deep duck inside a long shallow one); the ui bus never ducked.
  - Voices: caps and priority stealing under a 40-voice flood; the 32 global cap; admit-before-stop;
    `minGapMs`; pitch and gain jitter ranges.
  - Spatial: panner settings, the HRTF cap at 8, listener glides and the edge fade.
  - Pooling: node reuse and disconnection.
  - Lifecycle: unlock and resume on `interrupted`; hidden fade then suspend; pagehide and pageshow; safety
    with a closed context.
  - Loading: per-variant fetch, `loopEnd` from the tempo, and pending entries.
- **`audio-director`** (fake clock and port, real manifest entries):
  - Timing: the bar-grid `at` values; the beat fallback for long bars; the decoded length off the bpm grid;
    the 1.5 s fallback with no tempo data; equal-power steps.
  - Zones: plaza → bar → plaza crossfades; the 0.4 s door hysteresis with no stacked voices; the door leak.
  - Portals and launch: the dwell dip and restore; leave and resume on the grid.
  - Stingers: duck timing, keyed vs plain ducks, no duplicate stingers.
  - Bookkeeping: the exact `onTransition` sequence; no `play` calls in steady state; one theme take per visit.
- **`audio-hooks`** (a recording port):
  - Local player: beds, footsteps, jump and land, and wind.
  - Portals: scope, hum, hint, approach, the dwell charge and its cut, and `entering`/`dwell`.
  - Emitters: radii checked against the manifest's `maxDistance` and the stop margins.
  - Other players: remote footsteps capped at 6 nearest, and the emote limit under a 40-remote flood;
    presence grace.
  - Rewards: queued until sound runs.
  - Controls and safety: mute; travel and fail; the pad unlock and hint; the listener up vector; 600
    steady-state frames reusing the same objects; a port where every member throws.
- **`audio-manifest`:**
  - Schema, including camelCase fields, `spatial`, `distance` and `music`.
  - Files exist in both formats.
  - Generation records, and no URLs.
  - Id coverage both ways: every id the code plays exists, and every manifest id is played.
  - Budget.

## AUDIO_SPEC items not built

| Spec item | Status in the hub |
| --- | --- |
| §3 `voice` bus | None: the hub has no voice lines. NPC barks are short sfx blips on the sfx bus. Add a bus if spoken lines arrive. |
| §3 music −6 dB under voice, −4 dB under heavy impacts | Not built: there is no voice, and the plaza has no combat impacts. The heavy landing is the player's own sound and deliberately does not duck the music. The keyed duck API is ready for it. |
| §5 states `menu`, `combat`, `boss_*`, `low_health`, `victory`, `defeat` | Not applicable: the plaza has no combat, health or bosses. The hub's states are `silent`, `plaza`, `bar` and `leaving` (see States). |
| §9 pause modifier (music −8 dB + 900 Hz, ambience −10 dB) | Not built: the hub never pauses. The menu and chat overlay a live, multiplayer world. |
| §9 final-blow near-silence, low-health heartbeat, boss p1 → p2 | Not applicable (no combat). The shared generic pack (heartbeat, riser, phase hit, intro impact) is not needed here. |
| §4 2D games pan by screen x | Not applicable: the hub is 3D and uses panners. |
| §4 / §9 `fallback: "synth:…"` | No synth or legacy fallbacks; a missing sound is silent. The `fallback` field is unused. |
| §7 `status: 'synth'` | Supported by the type, but no entries use it. |
| Cross-game pattern: Opus decode probe (`OfflineAudioContext`) | Not built: the hub trusts `canPlayType`. A browser that claims Opus but can't decode it logs once per file in dev and plays nothing for that variant. |
| Cross-game pattern: stream music on low-memory devices (`deviceMemory ≤ 4`) | Not built: one theme take decodes to about 30 MB of PCM. A candidate if low-end phones struggle. |
| 25 `pending` ids (generation waiting for the user's approval) | Wired and silent. See the hand-over note for the 28 waiting nodes. |

## Deviations from AUDIO_SPEC §9

| §9 value | Hub | Why |
| --- | --- | --- |
| "A loop's real decoded length is the bar grid's source of truth" | Decoded length, except within 0.25 s of `music.loopSeconds`, where the tempo length is used | AAC encoder padding lengthens the decoded buffer by tens of milliseconds. The engine loops at `loopEnd` = the tempo length, so the grid has to match what actually loops, or it drifts every bar. |
| `spatial: false \| "2d" \| "3d"` | Same, plus a `distance` object on `'3d'` entries | Per-sound distances (a waterfall carries to 60 m; a footstep stops at 30 m). |
| Voices: a global cap of 32 | 32, plus per-bus caps (music 8, ambience 20, sfx 28, ui 8) and per-sound `maxInstances` | Keeps any one bus from filling the global budget during a social flood. |
| Repeat gap of 25 ms (`minGapMs`) | 25 ms by default, but a start with higher priority bypasses the gap | So your own emote is never blocked by a remote copy of the same sound. |
| HRTF: at most 8 | At most 8, and only for priority ≥ 60 | Low-priority ambience reads fine with equal-power, and HRTF costs more CPU. |
| (not in §9) | Positional loops get an edge fade to silence at `maxDistance` | With the inverse model alone, loops pop in at about −17 dB at their radius. |
| (not in §9) | `pagehide` without bfcache closes the context | The hub is left by full-page navigation, and closing frees the decoder and output device right away. |
| Pause modifier | None | The hub has no pause (see above). |
