extends SceneTree
## Headless: godot --headless --path . --script tests/test_save_system.gd
## Exit 0 = save/load round-trip passed.

const SaveSystem := preload("res://save_system.gd")

func _init() -> void:
	var path := "user://busker_save_test.json"
	var state := {"player": "Ada", "level": 3, "gold": 42}
	var err := SaveSystem.save_game(state, path)
	if err != OK:
		push_error("save failed: %s" % err)
		quit(1)
		return
	var loaded := SaveSystem.load_game(path)
	if loaded.get("player") != "Ada" or int(loaded.get("level", 0)) != 3 or int(loaded.get("gold", 0)) != 42:
		push_error("round-trip mismatch: %s" % str(loaded))
		quit(1)
		return
	if not SaveSystem.load_game("user://does_not_exist.json").is_empty():
		push_error("missing save must load as empty")
		quit(1)
		return
	print("PASS save system round-trip")
	quit(0)
