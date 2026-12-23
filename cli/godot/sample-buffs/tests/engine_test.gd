extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on authoring VM;
## E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_BUFFS_PASS, exit 0. Report verbatim output.
## No input injection: demo methods are called directly.

var failures: Array[String] = []
var expired_ids: Array[String] = []
var tick_total := 0


func check(cond: bool, label: String) -> void:
	if not cond:
		failures.append(label)
		print("FAIL: ", label)


func _init() -> void:
	_run()


func _fresh():
	var b = load("res://buffs.gd").new()
	b.expired.connect(func(id: String) -> void:
		expired_ids.append(id))
	b.ticked.connect(func(_id: String, amount: int) -> void:
		tick_total += amount)
	return b


func _run() -> void:
	check(InputMap.has_action("apply_might"), "apply_might action exists")
	var bound := false
	for event in InputMap.action_get_events("apply_might"):
		if event is InputEventKey and event.physical_keycode == KEY_M:
			bound = true
	check(bound, "apply_might bound to physical M")

	var b = _fresh()
	check(b.apply("nope") == ERR_INVALID_PARAMETER, "unknown refused")
	check(b.active_ids().is_empty(), "refusal changes nothing")
	check(b.advance(1.0) == 0 and b.advance(0.0) == 0
		and b.advance(-2.0) == 0, "advance with nothing / non-positive")

	# Stack mode + cap + refresh at cap.
	check(b.apply("might") == OK and b.stacks("might") == 1, "might x1")
	b.apply("might")
	b.apply("might")
	check(b.stacks("might") == 3 and b.modifier("attack") == 15,
		"might x3 is +15 attack")
	b.advance(9.0)
	check(is_equal_approx(b.remaining("might"), 1.0), "might 1s left")
	b.apply("might")
	check(b.stacks("might") == 3
		and is_equal_approx(b.remaining("might"), 10.0),
		"at cap: stacks stay, duration refreshes")
	# Expiry exactly once.
	expired_ids.clear()
	b.advance(10.0)
	check(not b.is_active("might") and b.modifier("attack") == 0,
		"might expired, modifier gone")
	b.advance(10.0)
	check(expired_ids == ["might"], "expired emitted once")

	# Refresh mode preserves the tick accumulator.
	b = _fresh()
	tick_total = 0
	b.apply("regen")
	check(b.advance(0.4) == 0 and b.advance(0.4) == 0, "no tick yet")
	check(b.advance(0.4) == 4, "fractional deltas tick once +4")
	b.apply("regen")
	check(is_equal_approx(b.remaining("regen"), 6.0), "regen refreshed")
	check(b.advance(0.8) == 4, "accumulator preserved across refresh")
	check(tick_total == 8, "tick signal total matches returns")

	# Stacked DoT: 2 stacks, 1s = 2 ticks of -6.
	b = _fresh()
	b.apply("poison")
	b.apply("poison")
	check(b.advance(1.0) == -12, "poison x2 ticks -12 in 1s")
	# Advance far past expiry never over-ticks: 4s alive total,
	# already ticked 1s, so 3s more = 6 ticks of -6.
	expired_ids.clear()
	check(b.advance(100.0) == -36, "no over-tick past expiry")
	check(expired_ids == ["poison"] and not b.is_active("poison"),
		"poison expired once")

	# Ignore mode + modifier aggregation with a buff.
	b = _fresh()
	b.apply("might")
	b.apply("weaken")
	check(b.modifier("attack") == 1, "+5 might -4 weaken = +1")
	b.advance(2.0)
	check(b.apply("weaken") == ERR_UNAVAILABLE, "ignore re-apply refused")
	check(is_equal_approx(b.remaining("weaken"), 4.0),
		"ignore refusal leaves duration")

	# Strongest mode.
	b = _fresh()
	b.apply("shield", 12)
	check(b.modifier("defense") == 12, "shield 12")
	check(b.apply("shield", 8) == ERR_UNAVAILABLE, "weaker refused")
	check(b.modifier("defense") == 12, "weaker refusal unchanged")
	b.advance(3.0)
	check(b.apply("shield", 12) == OK
		and is_equal_approx(b.remaining("shield"), 8.0),
		"equal power refreshes")
	b.apply("shield", 20)
	check(b.modifier("defense") == 20, "stronger replaces")

	# Dispel by tag.
	b = _fresh()
	b.apply("might")
	b.apply("poison")
	b.apply("weaken")
	check(b.dispel_tag("debuff") == 2, "dispel removes 2 debuffs")
	check(b.active_ids() == ["might"], "buff survives dispel")
	check(b.dispel_tag("debuff") == 0, "second dispel removes none")

	# Save/load round-trip, corrupt load unchanged.
	b = _fresh()
	b.apply("might")
	b.apply("might")
	b.apply("poison")
	b.advance(0.25)
	check(b.save("user://buffs_test.cfg") == OK, "save ok")
	var q = _fresh()
	check(q.load_from("user://buffs_test.cfg") == OK, "load ok")
	check(q.stacks("might") == 2 and q.modifier("attack") == 10
		and q.is_active("poison"), "round-trip state")
	check(q.load_from("user://buffs_missing.cfg") == ERR_FILE_NOT_FOUND,
		"missing file")
	var bad := ConfigFile.new()
	bad.set_value("effects", "might", [99, 5.0, 0.0, 5])
	bad.save("user://buffs_test.cfg")
	check(q.load_from("user://buffs_test.cfg") == ERR_INVALID_DATA,
		"over-cap stacks refused")
	check(q.stacks("might") == 2, "refused load unchanged")
	DirAccess.remove_absolute("user://buffs_test.cfg")

	# Demo scene via direct calls (no synthetic input).
	var scene = load("res://main.tscn").instantiate()
	root.add_child(scene)
	await process_frame
	check(scene.apply_demo("might") == OK
		and scene.effects.modifier("attack") == 5, "demo might +5")
	scene.apply_demo("poison")
	check(scene.dispel_demo() == 1
		and not scene.effects.is_active("poison"), "demo dispel")

	if failures.is_empty():
		print("SAMPLE_BUFFS_PASS")
		quit(0)
	else:
		print("SAMPLE_BUFFS_FAIL ", failures)
		quit(1)
