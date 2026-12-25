# Touch and phones

How the plaza works under fingers, and how it picks lighter graphics on a phone. Controllers and the
keyboard are in [controllers.md](controllers.md); the optional helpers for games are in the
[SDK README](../packages/hub-sdk/README.md).

Touch controls may differ in every game. The SDK offers helpers (`@metaverse/hub-sdk/touch`), never a
shared layout, and a game that does not import them pays nothing.

## The plaza

| Action | Touch |
| --- | --- |
| Move | Put a finger on the left of the screen and drag. The stick appears where the finger lands; further is faster, and the edge runs |
| Camera | Drag anywhere else |
| Jump | Jump button |
| Cabinet, Sprotel, job board | A button with the prompt's words appears when one is in reach |
| Enter a game | Walk into its portal, as with any device |
| Emotes, chat, menu | Buttons at the top |

- `core/touch-controls.ts` turns fingers into the same movement shape the controller makes, so walking,
  running and the camera behave as they do with a pad. A finger that is cancelled, a page that loses
  focus and a screen that turns all let go of everything.
- The last device used decides what shows. `<html data-touch>` is set while that is touch; the phone
  layout in `core/touch.css` hangs from it. A mouse, a key or a controller button takes it away. A touch
  on a menu or a card switches only after its click, so nothing moves under the finger.
- Text that names a key goes in a `.key-help` element, which touch hides. A new "Press E" prompt needs
  nothing: the shell shows it as a button.
- `core/soft-keyboard.ts` sets `--kb`, `--vvh`, `--vvt` and `<html data-keyboard="open">` while an
  on-screen keyboard is up. Anything with a text field should fit in `--vvh`.
- Keep targets at least 44 px, and keep them inside `env(safe-area-inset-*)`.
- The Account panel lies over the buttons at the top, so a touch beside it closes it.
- The login form (`login.css`) keeps its main button in sight: in two columns on a phone on its side, and
  upright at the lower edge while the fields go on under it.

## Graphics

Menu → Items → Graphics has Auto, High and Low, saved in the browser. The tier is picked once, before
the engine is built, so a change to the other tier needs a reload.

Auto picks Low on a device whose main input is touch and High on any other, so nothing changes on a
computer until somebody picks Low. While Auto is in Low, ten slow seconds in a row also lower the pixel
ratio a step. If the browser takes the graphics away, a notice offers to reload in Low. `?graphics=low`
or `?graphics=high` in the address wins for that visit and is not saved.

A plaza in Low opens every game with `#t=<ticket>&g=low`. It is only a hint: a game may read it with
`graphicsHint()` from the SDK, decides what "low" means there, and lets the player's own setting win.
High adds nothing.

The tiers are the two objects at the top of `core/graphics.ts`. Low draws without bloom at pixel ratio 1,
loads only the small models, caps texture sizes, and draws fewer other players in full. Anything passed to
`glow()` is dimmed there, because without bloom a bright neon turns white.

Measured at 390x844, after a walk round the plaza and into the Bar: 603 MB of textures in High and 154 MB
in Low, 44.9 MB and 17.4 MB downloaded, 267,000 and 126,000 triangles a frame. Low does not save processor
time in a crowded plaza.

Nothing in it lists assets. New art works in Low with no extra step:

- A world model or pet `name.glb` uses `name-lod1.glb` when that file exists, and itself when it does not.
  `relic_gems.glb` is known to have one file (`ONE_FILE` in `core/graphics.ts`), so only that one is asked for.
- Textures are shrunk to the cap as they load, by folder: `v2/avatar`, `v2/pets` and `v2/staffs` count as
  characters, everything else as scenery. This saves graphics memory, not download, so a small `-lod1`
  still helps on a phone's connection.
