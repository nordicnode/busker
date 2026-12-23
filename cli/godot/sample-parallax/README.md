# Busker sample-parallax — PROTOTYPE, NOT SHIPPED

Minimal Godot 4 parallax template: four background/foreground
layers scrolling at different rates over a level three screens
wide, with the offset math spelled out and unit-testable.
Sibling of `sample-camera/` (the view); this one is depth.
Local draft only. No publish, no PR.
Licence/D1/provider/clearance/owners gates unchanged.

## Behaviour

- `parallax_rig.gd`: manual parallax math. Godot's built-in
  `ParallaxBackground`/`ParallaxLayer` (`motion_scale` +
  `motion_mirroring`) does the same job and tiles infinitely;
  this version suits a bounded level and makes the formula
  explicit:
  - Each layer has a **factor**: how fast its content scrolls
    across the screen relative to the camera. `0.0` is fixed
    to the screen (infinitely far), `1.0` is locked to the
    world (no parallax), `> 1` scrolls faster than the world
    (foreground). Demo layers: Sky `0.1`, Mountains `0.3`,
    Hills `0.6`, Foreground fence posts `1.2`.
  - **Offset**: a world-locked node at x appears at
    `x - camera.x`, so a factor-f layer node is offset by
    `(camera - reference) * (1 - f)`, where `reference`
    (default 576,324) is the camera position the art was
    authored against — offset is zero there. Farther layers
    offset more; the foreground offsets backwards.
  - `register_layer` / `set_factor` retune live
    (`factor_changed` signal, same-factor is a silent no-op);
    `set_parallax_enabled(false)` zeroes every offset so the
    effect can be A/B compared with one key.
  - Refusals change nothing: null layer, factor outside
    0.0–2.0 or non-finite, unknown layer, non-finite camera
    position → `ERR_INVALID_PARAMETER`; registering the same
    layer twice → `ERR_ALREADY_IN_USE`.
  - Layer shapes (sky + sun, two deterministic ridges, fence
    posts) are generated in code, oversized to cover the
    whole camera range at each factor; no binary assets.
- `main.gd`/`main.tscn`: player on a flat floor (top y=560)
  between end walls at x=0 and x=3456, plain clamped follow
  camera (x 576–2880; see `sample-camera/` for a real rig),
  world-locked landmark pillars every 576 px as a factor-1
  reference. Arrows move, **Space** (`jump`, physical 32)
  jumps, **P** (`toggle_parallax`, physical 80) toggles
  parallax. Status label on a `CanvasLayer`, so it does not
  scroll. Far layers sit at z −30/−20/−10, foreground at
  z 10 in front of the player.
- Intended repo home if adopted: `cli/godot/sample-parallax/`
  (proposal only; nothing copied into any repo).

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4 project, main scene = main, jump/P |
| `parallax_rig.gd` | Layer registry, offset math, generated art |
| `main.gd` / `main.tscn` | Player, wide floor, walls, landmarks, HUD |
| `tests/test_sample_parallax.py` | Static shape + offset-math mirror tests |
| `tests/engine_test.gd` | Headless offset/refusal test, **not run locally** |

## Run (needs Godot 4)

```sh
godot --path .   # run right; P toggles parallax off/on
python3 -m unittest discover -s tests -p 'test_*.py'   # no engine
cp -r . /tmp/sample-parallax && godot --headless \
  --path /tmp/sample-parallax --script res://tests/engine_test.gd
# expect SAMPLE_PARALLAX_PASS, exit 0
```

## Blockers / honesty

- **GDScript not engine-executed on this VM** (no Godot binary;
  E1/E2 owed). Local proof is static shape + Python mirror only.
  Engine test needs a HAL run with verbatim stdout/stderr.
- Engine draft disables main processing and calls
  `update_layers` with fixed camera positions for determinism;
  the visual depth effect, layer coverage at the camera
  extremes, and generated-art look are unproven until someone
  runs it in-engine.
- Bounded level only: layer art is oversized to cover camera
  x 576–2880, not tiled/wrapped. For an endless level use
  built-in `ParallaxLayer` mirroring or wrap offsets modulo a
  tile width. Vertical parallax uses the same factor, but the
  demo camera y is pinned, so it is not exercised.
- Hand-authored scenes/project, trap-free and UID-free; editor
  import may add `.godot/` and `*.uid` (gitignored / expected).
