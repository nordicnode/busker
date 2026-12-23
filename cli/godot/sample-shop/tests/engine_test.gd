extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on the authoring
## VM; E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_SHOP_PASS, exit 0. Report verbatim output.
## Writes/deletes user://shop_test.cfg and user://shop.cfg in the copy.

const TEST_PATH := "user://shop_test.cfg"
const SAVE_PATH := "user://shop.cfg"

var failures: Array[String] = []
var bought_count := 0
var sold_count := 0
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

	# InputMap binding: shop = physical B.
	check(InputMap.has_action("shop"), "shop action exists")
	var bound := false
	for event in InputMap.action_get_events("shop"):
		if event is InputEventKey and event.physical_keycode == KEY_B:
			bound = true
	check(bound, "shop bound to physical B")

	# Core transactions: gold 200 -> 140 -> 240 -> 90 -> 102.
	var shop = load("res://shop.gd").new()
	shop.bought.connect(func(_id, _qty, _total): bought_count += 1)
	shop.sold.connect(func(_id, _qty, _total): sold_count += 1)
	shop.changed.connect(func(): changed_count += 1)
	check(shop.gold() == 200, "starting gold 200")
	check(shop.buy("potion", 2) == OK, "buy 2 potions")
	check(shop.gold() == 140 and shop.stock("potion") == 3
			and shop.owned("potion") == 2, "potion buy applied")
	check(not shop.can_afford("sword"), "sword unaffordable at 140")
	check(shop.buy("sword") == ERR_UNAVAILABLE, "unaffordable buy refused")
	check(shop.gold() == 140 and shop.stock("sword") == 1
			and shop.owned("sword") == 0, "refused buy changed nothing")
	check(shop.grant_gold(0) == ERR_INVALID_PARAMETER, "zero grant refused")
	check(shop.grant_gold(100) == OK and shop.gold() == 240, "grant 100")
	check(shop.can_buy("sword"), "sword buyable at 240")
	check(shop.buy("sword") == OK and shop.gold() == 90
			and shop.stock("sword") == 0, "sword bought, stock empty")
	check(shop.buy("sword") == ERR_UNAVAILABLE, "out-of-stock buy refused")
	check(shop.gold() == 90, "out-of-stock refusal kept gold")
	check(shop.sell("potion") == OK and shop.gold() == 102
			and shop.owned("potion") == 1 and shop.stock("potion") == 4,
			"sell potion back into stock")
	check(shop.sell("potion", 2) == ERR_UNAVAILABLE, "over-sell refused")
	check(shop.sell("shield") == ERR_UNAVAILABLE, "sell unowned refused")
	check(shop.buy("bogus") == ERR_INVALID_PARAMETER, "unknown buy refused")
	check(shop.buy("potion", 0) == ERR_INVALID_PARAMETER, "zero buy refused")
	check(shop.sell("potion", -1) == ERR_INVALID_PARAMETER, "negative sell refused")
	check(shop.gold() == 102 and shop.owned("potion") == 1,
			"all refusals changed nothing")
	check(shop.restock("sword", 2) == OK and shop.stock("sword") == 2,
			"restock sword")
	check(shop.restock("bogus") == ERR_INVALID_PARAMETER, "unknown restock refused")
	check(bought_count == 2 and sold_count == 1, "bought/sold signals once each")
	check(changed_count == 5, "changed only on real mutation")

	# Save/load round-trip and corrupt-file refusals.
	check(shop.save(TEST_PATH) == OK, "save ok")
	var shop2 = load("res://shop.gd").new(0)
	check(shop2.load(TEST_PATH) == OK, "load ok")
	check(shop2.gold() == 102 and shop2.owned("potion") == 1
			and shop2.owned("sword") == 1 and shop2.stock("sword") == 2
			and shop2.stock("shield") == 2 and shop2.stock("gem") == 1,
			"loaded state matches saved state")
	var cfg := ConfigFile.new()
	cfg.set_value("wallet", "gold", -5)
	cfg.save(TEST_PATH)
	check(shop2.load(TEST_PATH) == ERR_INVALID_DATA, "negative gold refused")
	check(shop2.gold() == 102, "corrupt load changed nothing")
	cfg = ConfigFile.new()
	cfg.set_value("wallet", "gold", 10)
	cfg.set_value("stock", "bogus", 1)
	cfg.save(TEST_PATH)
	check(shop2.load(TEST_PATH) == ERR_INVALID_DATA, "unknown item refused")
	cfg = ConfigFile.new()
	cfg.set_value("stock", "potion", 1)
	cfg.save(TEST_PATH)
	check(shop2.load(TEST_PATH) == ERR_INVALID_DATA, "missing gold refused")
	_delete(TEST_PATH)
	check(shop2.load(TEST_PATH) == ERR_FILE_NOT_FOUND, "missing file reported")
	check(shop2.gold() == 102, "missing file changed nothing")

	# Scene + real InputMap toggle and buy/sell keys.
	var scene = load("res://main.tscn").instantiate()
	root.add_child(scene)
	await process_frame
	var panel: PanelContainer = scene.get_node("ShopPanel")
	var listing: Label = scene.get_node("ShopPanel/Listing")
	check(panel.visible, "panel starts visible")
	check("Gold: 200" in listing.text, "listing shows starting gold")
	var press := InputEventKey.new()
	press.physical_keycode = KEY_B
	press.pressed = true
	Input.parse_input_event(press)
	await process_frame
	await process_frame
	check(not panel.visible, "B hides panel via InputMap")
	press = InputEventKey.new()
	press.physical_keycode = KEY_1
	press.pressed = true
	Input.parse_input_event(press)
	await process_frame
	await process_frame
	check(scene.shop.gold() == 170 and scene.shop.owned("potion") == 1,
			"1 buys a potion in scene")
	check("potion buy 30 sell 12 stock 4 owned 1" in listing.text,
			"listing refreshed after buy")
	press = InputEventKey.new()
	press.physical_keycode = KEY_4
	press.pressed = true
	Input.parse_input_event(press)
	await process_frame
	await process_frame
	check(scene.shop.gold() == 182 and scene.shop.owned("potion") == 0,
			"4 sells the potion back")
	_delete(SAVE_PATH)

	if failures.is_empty():
		print("SAMPLE_SHOP_PASS")
		quit(0)
	else:
		print("SAMPLE_SHOP_FAIL ", failures)
		quit(1)
