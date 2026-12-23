extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on the authoring
## VM; E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_INVENTORY_PASS, exit 0. Report verbatim output.

var failures: Array[String] = []


func check(cond: bool, label: String) -> void:
	if not cond:
		failures.append(label)
		print("FAIL: ", label)


func _init() -> void:
	_run()


func _run() -> void:
	# InputMap binding: inventory = physical I.
	check(InputMap.has_action("inventory"), "inventory action exists")
	var bound := false
	for event in InputMap.action_get_events("inventory"):
		if event is InputEventKey and event.physical_keycode == KEY_I:
			bound = true
	check(bound, "inventory bound to physical I")

	# Core logic.
	var inv = load("res://inventory.gd").new()
	check(inv.add_item("potion", 3) == 3, "add 3 potions")
	check(inv.count("potion") == 3, "count potions")
	check(inv.add_item("key", 3) == 3, "keys do not stack")
	check(inv.slots().size() == 4, "one potion slot + three key slots")
	check(inv.add_item("bogus") == 0, "unknown item refused")
	check(inv.add_item("potion", 0) == 0, "zero amount refused")
	check(not inv.remove_item("potion", 99), "over-remove refused")
	check(inv.count("potion") == 3, "over-remove changed nothing")
	check(inv.remove_item("potion", 2), "remove 2 potions")
	check(inv.count("potion") == 1, "one potion left")
	# Capacity: fill remaining slots with keys (limit 1 each).
	var added: int = inv.add_item("key", 99)
	check(inv.slots().size() == 8, "slots capped at MAX_SLOTS")
	check(added == 4, "only free slots filled")

	# Scene + real InputMap toggle.
	var scene = load("res://main.tscn").instantiate()
	root.add_child(scene)
	await process_frame
	var panel: PanelContainer = scene.get_node("InventoryPanel")
	check(panel.visible, "panel starts visible")
	var press := InputEventKey.new()
	press.physical_keycode = KEY_I
	press.pressed = true
	Input.parse_input_event(press)
	await process_frame
	await process_frame
	check(not panel.visible, "I hides panel via InputMap")

	if failures.is_empty():
		print("SAMPLE_INVENTORY_PASS")
		quit(0)
	else:
		print("SAMPLE_INVENTORY_FAIL ", failures)
		quit(1)
