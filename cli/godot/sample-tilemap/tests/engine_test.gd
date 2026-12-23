extends SceneTree
## Headless autotile test. PROTOTYPE — NOT SHIPPED.
## Not run locally (no Godot on this VM); HAL run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_TILEMAP_PASS, exit 0.

var _failures: Array[String] = []
var _signals := 0


func _check(cond: bool, label: String) -> void:
	if not cond:
		_failures.append(label)
		printerr("FAIL: ", label)


func _on_cell_changed(_cell: Vector2i, _filled: bool) -> void:
	_signals += 1


func _init() -> void:
	_run()


func _run() -> void:
	for action in ["clear_tiles", "demo_pattern"]:
		var events: Array[InputEvent] = InputMap.action_get_events(action)
		_check(events.size() == 1
			and events[0] is InputEventKey,
			"%s bound" % action)
	_check(InputMap.action_get_events("clear_tiles")[0]
		.physical_keycode == KEY_C, "clear_tiles = physical C")
	_check(InputMap.action_get_events("demo_pattern")[0]
		.physical_keycode == KEY_R, "demo_pattern = physical R")

	var scene: PackedScene = load("res://main.tscn")
	var main = scene.instantiate()
	root.add_child(main)
	await process_frame
	await process_frame
	var layer = main.get_node("Autotile")

	# Demo pattern loaded by main._ready: 96 filled cells.
	_check(layer.filled_count() == 96, "demo pattern 96 tiles")
	layer.cell_changed.connect(_on_cell_changed)

	layer.clear_all()
	_check(layer.filled_count() == 0, "clear empties grid")
	_check(layer.get_cell_atlas_coords(Vector2i(4, 1))
		== Vector2i(-1, -1), "cleared cell has no tile")

	# Isolated tile: mask 0, rim on all sides, atlas (0, 0).
	_check(layer.paint_at(Vector2i(5, 5)) == OK, "paint OK")
	_check(layer.mask_for(Vector2i(5, 5)) == 0, "isolated mask 0")
	_check(layer.get_cell_atlas_coords(Vector2i(5, 5))
		== Vector2i(0, 0), "isolated atlas (0,0)")

	# Repaint is a silent no-op.
	var signals_before: int = _signals
	_check(layer.paint_at(Vector2i(5, 5)) == OK, "repaint OK")
	_check(_signals == signals_before, "repaint emits nothing")

	# East neighbour joins both tiles.
	layer.paint_at(Vector2i(6, 5))
	_check(layer.mask_for(Vector2i(5, 5)) == 2, "west tile mask E")
	_check(layer.get_cell_atlas_coords(Vector2i(5, 5))
		== Vector2i(2, 0), "west tile atlas (2,0)")
	_check(layer.mask_for(Vector2i(6, 5)) == 8, "east tile mask W")
	_check(layer.get_cell_atlas_coords(Vector2i(6, 5))
		== Vector2i(0, 2), "east tile atlas (0,2)")

	# Completing a 2x2 block resolves corners.
	layer.paint_at(Vector2i(5, 6))
	layer.paint_at(Vector2i(6, 6))
	_check(layer.mask_for(Vector2i(5, 5)) == 6, "corner mask E|S")
	_check(layer.get_cell_atlas_coords(Vector2i(5, 5))
		== Vector2i(2, 1), "corner atlas (2,1)")
	_check(layer.mask_for(Vector2i(6, 6)) == 9, "corner mask N|W")
	_check(layer.get_cell_atlas_coords(Vector2i(6, 6))
		== Vector2i(1, 2), "corner atlas (1,2)")

	# Erasing re-rims the neighbours it exposed.
	_check(layer.erase_at(Vector2i(6, 6)) == OK, "erase OK")
	_check(layer.get_cell_atlas_coords(Vector2i(6, 6))
		== Vector2i(-1, -1), "erased cell has no tile")
	_check(layer.mask_for(Vector2i(6, 5)) == 8,
		"exposed south re-rimmed")
	_check(layer.mask_for(Vector2i(5, 6)) == 1,
		"exposed east re-rimmed")
	_check(layer.erase_at(Vector2i(6, 6)) == OK,
		"erasing empty is OK no-op")

	# Out of bounds refuses and changes nothing.
	var count_before: int = layer.filled_count()
	for cell in [Vector2i(-1, 0), Vector2i(36, 0),
			Vector2i(0, -1), Vector2i(0, 18)]:
		_check(layer.paint_at(cell) == ERR_INVALID_PARAMETER,
			"paint %s refused" % cell)
		_check(layer.erase_at(cell) == ERR_INVALID_PARAMETER,
			"erase %s refused" % cell)
	_check(layer.filled_count() == count_before,
		"refusals changed nothing")

	# Bad patterns refuse whole; good pattern replaces.
	_check(layer.load_pattern(["##", "#"])
		== ERR_INVALID_DATA, "ragged pattern refused")
	_check(layer.load_pattern(["#x#"])
		== ERR_INVALID_DATA, "unknown char refused")
	_check(layer.load_pattern([])
		== ERR_INVALID_DATA, "empty pattern refused")
	_check(layer.filled_count() == count_before,
		"bad patterns changed nothing")
	_check(layer.load_pattern(["#.#", "###"]) == OK,
		"valid pattern loads")
	_check(layer.filled_count() == 5, "pattern tile count")
	_check(layer.mask_for(Vector2i(1, 1)) == 10,
		"pattern centre mask E|W")

	# Screen mapping honours the layer offset (y + 72).
	_check(main.screen_to_cell(Vector2(33, 72 + 33))
		== Vector2i(1, 1), "screen to cell")
	layer.clear_all()
	_check(main.apply_at_screen(Vector2(33, 72 + 33), false)
		== OK, "apply_at_screen paints")
	_check(layer.is_filled(Vector2i(1, 1)), "screen paint landed")
	_check(main.apply_at_screen(Vector2(33, 72 + 33), true)
		== OK, "apply_at_screen erases")
	_check(not layer.is_filled(Vector2i(1, 1)),
		"screen erase landed")

	if _failures.is_empty():
		print("SAMPLE_TILEMAP_PASS")
		quit(0)
	else:
		printerr("SAMPLE_TILEMAP_FAIL ", _failures.size())
		quit(1)
