# Busker Godot pack (B-035 launch wedge, stub)

The reason to switch from plain OpenCode: Godot/GDScript tooling at
launch (plan 3.5). This stub is the pack's seed; the full pack lands
with the OpenCode fork import (cli/README.md).

- Detect `project.godot`; read `config/name`, main scene, autoloads.
- GDScript guidance: typed GDScript, signals over polling, `@onready`,
  scene-tree ownership, no logic in `_process` that belongs in signals.
- Headless test awareness: `godot --headless --path . --script <test>`
  and `--quit` smoke check; report pass/fail, never upload the project.
- Templates: player controller, state machine, save/load — to land
  with the fork slice, eval-gated at >= 70% on the 20-task set (B-035).
