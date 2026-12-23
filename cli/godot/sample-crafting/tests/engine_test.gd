extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on the authoring
## VM; E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_CRAFTING_PASS, exit 0. Report verbatim output.
## Writes/deletes user://crafting_test.cfg and
## user://crafting.cfg in the copy.

const TEST_PATH := "user://crafting_test.cfg"
const SAVE_PATH := "user://crafting.cfg"

var failures: Array[String] = []
var crafted_count := 0
var changed_count := 0


func check(cond: bool, label: String) -> void:
	if not cond:
		failures.append(label)
		print("FAIL: ", label)


func _delete(path: String) -> void:
	if FileAccess.file_exists(path):
		DirAccess.remove_absolute(ProjectSettings.globalize_path(path))


func _init() -> void:
	_run()


func _run() -> void:
	_delete(TEST_PATH)
	_delete(SAVE_PATH)

	# InputMap binding: crafting = physical C.
	check(InputMap.has_action("crafting"), "crafting action exists")
	var bound := false
	for event in InputMap.action_get_events("crafting"):
		if event is InputEventKey and event.physical_keycode == KEY_C:
			bound = true
	check(bound, "crafting bound to physical C")

	# Chained crafting from starting counts.
	var crafting = load("res://crafting.gd").new()
	crafting.crafted.connect(
		func(_r, _q, _o, _p): crafted_count += 1)
	crafting.changed.connect(func(): changed_count += 1)
	check(crafting.count("wood") == 6 and crafting.count("stone") == 4
		and crafting.count("iron_ore") == 4
		and crafting.count("herb") == 4
		and crafting.count("water") == 2, "starting counts")
	check(crafting.max_craftable("plank") == 3, "plank max 3 at start")
	check(not crafting.can_craft("sword"), "sword not craftable at start")
	check(crafting.craft("sword") == ERR_UNAVAILABLE,
		"early sword refused")
	check(crafting.count("wood") == 6 and crafting.count("sword") == 0,
		"refused craft changed nothing")
	check(crafting.craft("plank") == OK, "craft planks")
	check(crafting.count("wood") == 4 and crafting.count("plank") == 2,
		"plank yield 2 applied")
	check(crafting.craft("iron_ingot", 2) == OK, "craft 2 ingots")
	check(crafting.count("iron_ore") == 0 and crafting.count("wood") == 2
		and crafting.count("iron_ingot") == 2, "ingot costs applied")
	check(crafting.craft("sword") == OK, "craft sword from intermediates")
	check(crafting.count("iron_ingot") == 0
		and crafting.count("plank") == 1
		and crafting.count("sword") == 1, "sword costs applied")
	var missing: Dictionary = crafting.missing_ingredients("shield")
	check(int(missing.get("plank", 0)) == 2
		and int(missing.get("iron_ingot", 0)) == 1,
		"shield shortfall reported")
	check(crafting.max_craftable("potion") == 2, "potion max 2")
	check(crafting.craft("potion") == OK, "craft potion")
	check(crafting.count("herb") == 2 and crafting.count("water") == 1
		and crafting.count("potion") == 1, "potion costs applied")
	check(not crafting.can_craft("campfire"), "campfire short on wood")
	check(crafting.craft("campfire") == ERR_UNAVAILABLE,
		"campfire refused")
	check(crafting.count("stone") == 4, "refusal kept stone")
	check(crafting.add_item("wood", 2) == OK
		and crafting.count("wood") == 4, "gather wood")
	check(crafting.can_craft("campfire"), "campfire craftable now")
	check(crafting.craft("campfire") == OK, "craft campfire")
	check(crafting.count("wood") == 1 and crafting.count("stone") == 2
		and crafting.count("campfire") == 1, "campfire costs applied")
	check(crafting.consume_item("potion") == OK
		and crafting.count("potion") == 0, "use potion")
	check(crafting.consume_item("potion") == ERR_UNAVAILABLE,
		"use missing potion refused")
	check(crafting.craft("bogus") == ERR_INVALID_PARAMETER,
		"unknown recipe refused")
	check(crafting.craft("plank", 0) == ERR_INVALID_PARAMETER,
		"zero craft refused")
	check(crafting.craft("plank", -1) == ERR_INVALID_PARAMETER,
		"negative craft refused")
	check(crafting.add_item("bogus") == ERR_INVALID_PARAMETER,
		"unknown gather refused")
	check(crafting.consume_item("wood", 99) == ERR_UNAVAILABLE,
		"over-consume refused")
	check(crafting.count("wood") == 1, "all refusals changed nothing")
	check(crafted_count == 5, "crafted signal once per craft call")
	check(changed_count == 7, "changed only on real mutation")

	# Save/load round-trip and corrupt-file refusals.
	check(crafting.save(TEST_PATH) == OK, "save ok")
	var crafting2 = load("res://crafting.gd").new()
	check(crafting2.load(TEST_PATH) == OK, "load ok")
	check(crafting2.count("wood") == 1 and crafting2.count("sword") == 1
		and crafting2.count("campfire") == 1
		and crafting2.count("plank") == 1, "loaded counts match")
	var cfg := ConfigFile.new()
	cfg.set_value("items", "bogus", 1)
	cfg.save(TEST_PATH)
	check(crafting2.load(TEST_PATH) == ERR_INVALID_DATA,
		"unknown item refused")
	check(crafting2.count("wood") == 1, "corrupt load changed nothing")
	cfg = ConfigFile.new()
	cfg.set_value("items", "wood", -3)
	cfg.save(TEST_PATH)
	check(crafting2.load(TEST_PATH) == ERR_INVALID_DATA,
		"negative count refused")
	cfg = ConfigFile.new()
	cfg.set_value("items", "wood", "lots")
	cfg.save(TEST_PATH)
	check(crafting2.load(TEST_PATH) == ERR_INVALID_DATA,
		"wrong type refused")
	cfg = ConfigFile.new()
	cfg.set_value("vault", "wood", 3)
	cfg.save(TEST_PATH)
	check(crafting2.load(TEST_PATH) == ERR_INVALID_DATA,
		"unknown section refused")
	_delete(TEST_PATH)
	check(crafting2.load(TEST_PATH) == ERR_FILE_NOT_FOUND,
		"missing file reported")
	check(crafting2.count("wood") == 1, "missing file changed nothing")

	# Scene + real InputMap toggle, craft key, gather key.
	var scene = load("res://main.tscn").instantiate()
	root.add_child(scene)
	await process_frame
	var panel: PanelContainer = scene.get_node("CraftingPanel")
	var listing: Label = scene.get_node("CraftingPanel/Listing")
	check(panel.visible, "panel starts visible")
	check("wood: 6" in listing.text, "listing shows starting wood")
	check("plank: 2 wood -> 2 plank (max 3)" in listing.text,
		"listing shows plank recipe")
	var press := InputEventKey.new()
	press.physical_keycode = KEY_C
	press.pressed = true
	Input.parse_input_event(press)
	await process_frame
	await process_frame
	check(not panel.visible, "C hides panel via InputMap")
	press = InputEventKey.new()
	press.physical_keycode = KEY_1
	press.pressed = true
	Input.parse_input_event(press)
	await process_frame
	await process_frame
	check(scene.crafting.count("wood") == 4
		and scene.crafting.count("plank") == 2,
		"1 crafts planks in scene")
	check("wood: 4" in listing.text, "listing refreshed after craft")
	press = InputEventKey.new()
	press.physical_keycode = KEY_Q
	press.pressed = true
	Input.parse_input_event(press)
	await process_frame
	await process_frame
	check(scene.crafting.count("wood") == 6, "Q gathers 2 wood in scene")
	_delete(SAVE_PATH)

	if failures.is_empty():
		print("SAMPLE_CRAFTING_PASS")
		quit(0)
	else:
		print("SAMPLE_CRAFTING_FAIL ", failures)
		quit(1)
