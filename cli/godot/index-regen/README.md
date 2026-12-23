# Busker Godot index-regen

Regenerates `cli/godot/INDEX.md` (template table + totals) from the
`sample-*` templates on disk, so the loader's INDEX cross-check has a
fresh index to check against in the repo layout.

```sh
python3 cli/godot/index-regen/regen.py --write   # regenerate INDEX.md
python3 cli/godot/index-regen/regen.py --check   # exit 1 if stale
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover \
    -s cli/godot/index-regen/tests
```

Counting mirrors `loader/loader.py` exactly. Fail-closed: invalid
template name, missing `project.godot`/`tests/engine_test.gd`, or
zero/multiple PASS markers abort with exit 2 and write nothing.
Deterministic output (sorted, no timestamps).

Selective repo-native landing of gjlg4p51@xoned.shop's index-regen
slice (reported 8/8, 2026-12-23; exact paste not received HAL-side,
not verbatim). Licence/D1 remain Mikey's decision; no licence
assumed, ship NO-GO unchanged.
