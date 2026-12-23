extends SceneTree
## Headless engine test — run against a copy:
##   godot --headless --path <copy> \
##       --script res://tests/engine_test.gd
## Expect SAMPLE_COOLDOWN_PASS, exit 0.

var failures: Array[String] = []
var log: Array = []


func check(cond: bool, label: String) -> void:
	if not cond:
		failures.append(label)
		print("FAIL: ", label)


func near(a: float, b: float) -> bool:
	return absf(a - b) < 0.000001


func _init() -> void:
	_run()


func _run() -> void:
	check(InputMap.has_action("reset_cooldowns"),
		"reset_cooldowns exists")
	var bound = false
	for event in InputMap.action_get_events(
			"reset_cooldowns"):
		if event is InputEventKey \
				and event.physical_keycode \
					== KEY_R:
			bound = true
	check(bound, "reset_cooldowns bound to R")

	var cd = load("res://cooldown.gd").new()
	check(cd.validate_abilities() == OK,
		"abilities valid")
	check(cd.charges("dash") == 2
		and cd.charges("blink") == 3
		and cd.is_ready("fireball"),
		"starts full")
	cd.ability_used.connect(
		func(ability_id: String) -> void:
			log.append("used:" + ability_id))
	cd.charge_restored.connect(
		func(ability_id: String,
				charges: int) -> void:
			log.append("charge:%s:%d"
				% [ability_id, charges]))
	cd.ability_ready.connect(
		func(ability_id: String) -> void:
			log.append("ready:" + ability_id))
	cd.gcd_finished.connect(
		func() -> void: log.append("gcd_done"))

	# Use, GCD blocks others, self can chain.
	check(cd.use("dash") == OK, "dash used")
	check(cd.charges("dash") == 1
		and near(cd.remaining("dash"), 3.0)
		and near(cd.remaining_fraction("dash"),
			1.0), "dash recharge started")
	check(cd.use("fireball")
		== ERR_UNAVAILABLE, "GCD blocks other")
	check(cd.charges("fireball") == 1,
		"GCD refusal unchanged")
	check(cd.use("dash") == OK,
		"self chains during GCD")
	check(cd.charges("dash") == 0
		and cd.use("dash") == ERR_UNAVAILABLE,
		"no charges refused")
	check(cd.use("nope")
		== ERR_INVALID_PARAMETER,
		"unknown refused")

	# Exact timing: GCD ends at 1.0, first dash
	# charge back at 3.0, second at 6.0.
	cd.advance(1.0)
	check(near(cd.gcd_remaining(), 0.0)
		and log.has("gcd_done"), "GCD exact end")
	check(cd.use("fireball") == OK,
		"fireball after GCD")
	cd.advance(2.0)
	check(cd.charges("dash") == 1
		and log.has("charge:dash:1")
		and log.has("ready:dash"),
		"first charge at 3s")
	check(near(cd.remaining("dash"), 3.0),
		"second charge queued")
	cd.advance(3.0)
	check(cd.charges("dash") == 2
		and near(cd.remaining("dash"), 0.0)
		and near(cd.remaining_fraction("dash"),
			0.0), "full at 6s")
	check(cd.charges("fireball") == 0,
		"fireball still cooling at 6s")
	cd.advance(1.0)
	check(cd.charges("fireball") == 1,
		"fireball back at 7s")

	# Haste: 100% haste halves wall time.
	cd.reset()
	check(cd.set_haste(1.0) == OK, "haste set")
	check(cd.use("heal") == OK, "heal used")
	check(near(cd.remaining("heal"), 6.0),
		"haste remaining halved")
	cd.advance(0.5)
	check(near(cd.gcd_remaining(), 0.0),
		"haste GCD halved")
	cd.advance(5.0)
	cd.advance(0.5)
	check(cd.charges("heal") == 1,
		"heal back in 6s wall")
	check(cd.set_haste(-0.1)
		== ERR_INVALID_PARAMETER
		and cd.set_haste(2.1)
			== ERR_INVALID_PARAMETER
		and near(cd.haste(), 1.0),
		"haste refusals unchanged")
	check(cd.advance(0.0)
		== ERR_INVALID_PARAMETER
		and cd.advance(5.1)
			== ERR_INVALID_PARAMETER,
		"delta refusals")

	# Overshoot carries into the next charge.
	cd.reset()
	cd.use("blink")
	cd.use("blink")
	cd.use("blink")
	cd.advance(5.0)
	check(cd.charges("blink") == 1
		and near(cd.remaining("blink"), 5.0),
		"blink refill order")
	cd.advance(5.0)
	cd.advance(5.0)
	check(cd.charges("blink") == 3,
		"blink full again")

	# Demo scene loads idle and full.
	var scene = load("res://main.tscn") \
		.instantiate()
	root.add_child(scene)
	await process_frame
	check(scene._cd.charges("dash") == 2
		and scene._cd.is_ready("dash"),
		"demo idle full")
	scene.queue_free()

	if failures.is_empty():
		print("SAMPLE_COOLDOWN_PASS")
		quit(0)
	else:
		print("SAMPLE_COOLDOWN_FAIL ",
			failures.size())
		quit(1)
