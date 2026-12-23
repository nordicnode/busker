extends SceneTree
## Headless checkpoint/respawn test. PROTOTYPE — NOT SHIPPED.
## Not run locally (no Godot on this VM); HAL run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_CHECKPOINT_PASS, exit 0. Writes/deletes
## user://checkpoint.cfg in the copy's user dir.

const SAVE_PATH := "user://checkpoint.cfg"

var _failures: Array[String] = []


func _check(cond: bool, label: String) -> void:
	if not cond:
		_failures.append(label)
		printerr("FAIL: ", label)


func _init() -> void:
	_run()


func _run() -> void:
	# InputMap defaults.
	for action in ["jump", "hurt", "respawn"]:
		_check(InputMap.has_action(action), "action " + action)
	var hurt_events := InputMap.action_get_events("hurt")
	_check(hurt_events.size() == 1
		and hurt_events[0] is InputEventKey
		and hurt_events[0].physical_keycode == KEY_H, "hurt = physical H")

	DirAccess.remove_absolute(
		ProjectSettings.globalize_path(SAVE_PATH))
	var scene: PackedScene = load("res://main.tscn")
	var main = scene.instantiate()
	root.add_child(main)
	await physics_frame
	await physics_frame

	# Fresh start: no checkpoint, spawn is the start position.
	_check(main.current_id == "", "fresh start has no checkpoint")
	_check(main.respawn_position() == main.start_position,
		"fresh respawn is start")
	_check(main.deaths == 0 and main.health == 100, "fresh vitals")

	# Unknown id refused, nothing changes.
	_check(main.activate_checkpoint("nope") == ERR_INVALID_PARAMETER,
		"unknown id refused")
	_check(main.current_id == "", "unknown id changed nothing")

	# Touch cp1 for real: teleport the player into its area.
	var player: CharacterBody2D = main.get_node("Player")
	player.global_position = Vector2(400, 536)
	await physics_frame
	await physics_frame
	_check(main.current_id == "cp1", "touch activates cp1")
	_check(main.get_node("Checkpoints/Checkpoint1").is_active,
		"cp1 lit")
	_check(not main.get_node("Checkpoints/Checkpoint2").is_active,
		"cp2 dark")

	# Re-activating current is a no-op OK.
	_check(main.activate_checkpoint("cp1") == OK, "re-activate OK")
	_check(main.current_id == "cp1", "re-activate keeps cp1")

	# Lethal damage respawns at cp1, full health, one death.
	player.global_position = Vector2(600, 536)
	main.take_damage(34)
	_check(main.health == 66, "hurt deals 34")
	main.take_damage(1000)
	_check(main.deaths == 1, "death counted once")
	_check(main.health == 100, "respawn restores health")
	_check(player.global_position == main.respawn_position(),
		"respawned at cp1 spawn")
	_check(player.velocity == Vector2.ZERO, "respawn zeroes velocity")

	# cp2 takes over; only it stays lit. Manual respawn: no death.
	_check(main.activate_checkpoint("cp2") == OK, "activate cp2")
	_check(main.get_node("Checkpoints/Checkpoint2").is_active,
		"cp2 lit")
	_check(not main.get_node("Checkpoints/Checkpoint1").is_active,
		"cp1 dark after cp2")
	player.global_position = Vector2(100, 536)
	main.respawn(true)
	_check(main.deaths == 1, "manual respawn is not a death")
	_check(player.global_position == main.respawn_position(),
		"manual respawn lands at cp2")

	# Persisted id: a fresh instance resumes at cp2.
	_check(main.load_checkpoint_id() == "cp2", "cfg holds cp2")
	main.queue_free()
	await process_frame
	var main2 = scene.instantiate()
	root.add_child(main2)
	await physics_frame
	_check(main2.current_id == "cp2", "restart resumes cp2")
	_check(main2.get_node("Player").global_position
		== main2.respawn_position(), "restart starts at cp2 spawn")
	main2.queue_free()
	await process_frame

	# Corrupt cfg (unknown id) falls back to start.
	var cfg := ConfigFile.new()
	cfg.set_value("checkpoint", "id", "ghost")
	cfg.save(SAVE_PATH)
	var main3 = scene.instantiate()
	root.add_child(main3)
	await physics_frame
	_check(main3.current_id == "", "unknown saved id falls back")
	_check(main3.load_checkpoint_id() == "", "load rejects ghost id")
	main3.queue_free()

	DirAccess.remove_absolute(
		ProjectSettings.globalize_path(SAVE_PATH))
	if _failures.is_empty():
		print("SAMPLE_CHECKPOINT_PASS")
		quit(0)
	else:
		printerr("SAMPLE_CHECKPOINT_FAIL ", _failures.size())
		quit(1)
