# Busker Godot pack (B-035 launch wedge)

The reason to switch from plain OpenCode: Godot/GDScript tooling at
launch (plan 3.5).

Proven end to end (2026-12-23, Godot 4.7.2 headless): one real task,
"add a save system" — `sample-save/save_system.gd` (JSON save/load)
+ `sample-save/tests/test_save_system.gd` round-trip passes:
`godot --headless --path cli/godot/sample-save --script tests/test_save_system.gd`
prints `PASS save system round-trip`, exit 0.

- Detect `project.godot`; read `config/name`, main scene, autoloads.
- GDScript guidance: typed GDScript, signals over polling, `@onready`,
  scene-tree ownership, no logic in `_process` that belongs in signals.
- Headless test awareness: `godot --headless --path . --script <test>`
  and `--quit` smoke check; report pass/fail, never upload the project.
- Templates: player controller, state machine, save/load — to land
  with the fork slice, eval-gated at >= 70% on the 20-task set (B-035).

Busker is an independent tool for Godot projects. It is not affiliated with, endorsed by, or sponsored by the Godot project or the Godot Foundation. Godot is a trademark of its respective owner.
