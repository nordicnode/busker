extends SceneTree
## Headless particle-hit test. PROTOTYPE — NOT SHIPPED.
## Not run locally (no Godot on this VM); HAL run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_PARTICLES_PASS, exit 0.

var _failures: Array[String] = []


func _check(cond: bool, label: String) -> void:
	if not cond:
		_failures.append(label)
		printerr("FAIL: ", label)


func _init() -> void:
	_run()


func _run() -> void:
	var hit_events := InputMap.action_get_events("hit")
	_check(hit_events.size() == 1
		and hit_events[0] is InputEventKey
		and hit_events[0].physical_keycode == KEY_H,
		"hit = physical H")

	var scene: PackedScene = load("res://main.tscn")
	var main = scene.instantiate()
	root.add_child(main)
	await process_frame
	await process_frame
	var effects = main.get_node("HitEffects")

	# Pool is pre-built, idle, and counted.
	_check(effects.pool_size() == 8, "pool of 8 emitters")
	_check(effects.active_count() == 0, "pool starts idle")
	_check(effects.bursts_spawned == 0, "no bursts yet")

	# A valid burst takes one emitter.
	_check(effects.spawn_burst(Vector2(100, 100)) == OK,
		"spawn_burst OK")
	_check(effects.active_count() == 1, "one emitter busy")
	_check(effects.bursts_spawned == 1, "burst counted")

	# Refusals change nothing.
	_check(effects.spawn_burst(Vector2(NAN, 0))
		== ERR_INVALID_PARAMETER, "NaN position refused")
	_check(effects.spawn_burst(Vector2(0, INF))
		== ERR_INVALID_PARAMETER, "infinite position refused")
	_check(effects.spawn_burst(Vector2(0, 0), Color.WHITE, 0)
		== ERR_INVALID_PARAMETER, "zero amount refused")
	_check(effects.spawn_burst(Vector2(0, 0), Color.WHITE, 129)
		== ERR_INVALID_PARAMETER, "oversized amount refused")
	_check(effects.active_count() == 1
		and effects.bursts_spawned == 1,
		"refusals changed nothing")

	# Exhausting the pool steals the oldest, never drops.
	for i in 12:
		_check(effects.spawn_burst(Vector2(200 + i, 200)) == OK,
			"burst %d OK" % i)
	_check(effects.active_count() == 8, "pool capped at 8 busy")
	_check(effects.bursts_spawned == 13, "every burst counted")

	# Emitters finish after their 0.6 s lifetime and free up.
	await create_timer(1.5).timeout
	_check(effects.active_count() == 0,
		"all emitters finished and freed")

	# Hitting the dummy bursts, costs HP, and stops at death.
	_check(main.hit_dummy() == 25, "hit deals 25")
	_check(main.dummy_hp == 75, "dummy HP dropped")
	_check(effects.bursts_spawned == 14, "hit fired a burst")
	main.hit_dummy()
	main.hit_dummy()
	main.hit_dummy()
	_check(main.dummy_hp == 0, "dummy dead after 4 hits")
	var bursts_at_death: int = effects.bursts_spawned
	_check(main.hit_dummy() == 0, "dead dummy refuses hits")
	_check(effects.bursts_spawned == bursts_at_death,
		"refused hit fired no burst")
	main.reset_dummy()
	_check(main.dummy_hp == 100, "reset restores dummy")
	_check(main.hit_dummy() == 25, "hit works after reset")

	if _failures.is_empty():
		print("SAMPLE_PARTICLES_PASS")
		quit(0)
	else:
		printerr("SAMPLE_PARTICLES_FAIL ", _failures.size())
		quit(1)
