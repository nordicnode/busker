extends SceneTree
## Headless enemy-patrol test. PROTOTYPE — NOT SHIPPED.
## Not run locally (no Godot on this VM); HAL run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_ENEMY_PASS, exit 0.

var _failures: Array[String] = []


func _check(cond: bool, label: String) -> void:
	if not cond:
		_failures.append(label)
		printerr("FAIL: ", label)


func _init() -> void:
	_run()


func _run() -> void:
	var jump_events := InputMap.action_get_events("jump")
	_check(jump_events.size() == 1
		and jump_events[0] is InputEventKey
		and jump_events[0].physical_keycode == KEY_SPACE,
		"jump = physical Space")

	var scene: PackedScene = load("res://main.tscn")
	var main = scene.instantiate()
	root.add_child(main)
	await physics_frame
	await physics_frame
	var enemy = main.get_node("Enemy")
	var player: CharacterBody2D = main.get_node("Player")

	# Patrol defaults: home is the placed x, bounds symmetric.
	_check(enemy.home_x == 620.0, "home_x is placed x")
	_check(enemy.patrol_left() == 460.0
		and enemy.patrol_right() == 780.0, "patrol bounds")
	_check(enemy.state == "patrol", "starts patrolling")
	_check(enemy.direction == 1, "starts facing right")

	# Config refusals change nothing.
	_check(enemy.set_patrol(0.0, 80.0, 0.8)
		== ERR_INVALID_PARAMETER, "zero distance refused")
	_check(enemy.set_patrol(160.0, -1.0, 0.8)
		== ERR_INVALID_PARAMETER, "negative speed refused")
	_check(enemy.set_patrol(160.0, 80.0, NAN)
		== ERR_INVALID_PARAMETER, "NaN wait refused")
	_check(enemy.patrol_distance == 160.0 and enemy.speed == 80.0,
		"refusals changed nothing")
	_check(enemy.set_patrol(120.0, 80.0, 0.0) == OK,
		"valid set_patrol OK")
	_check(enemy.patrol_right() == 740.0, "bounds follow config")

	# Patrol moves right, flips at the bound, waits if configured.
	enemy.set_patrol(120.0, 80.0, 0.8)
	enemy.global_position.x = 738.0
	enemy.direction = 1
	for i in 30:
		await physics_frame
	_check(enemy.direction == -1, "flips at right bound")
	_check(enemy.global_position.x <= 740.0, "never past bound")

	# Sight: player far away is ignored, near player is chased.
	player.global_position = Vector2(100, 536)
	enemy.global_position = Vector2(620, 542)
	enemy.clear_target()
	enemy.set_target(player)
	for i in 5:
		await physics_frame
	_check(enemy.state != "chase", "far player not chased")
	player.global_position = Vector2(500, 536)
	for i in 5:
		await physics_frame
	_check(enemy.state == "chase", "near player chased")
	_check(enemy.direction == -1, "chases toward player")

	# Losing sight past the hysteresis range resumes patrol.
	player.global_position = Vector2(100, 536)
	for i in 5:
		await physics_frame
	_check(enemy.state == "patrol", "lost sight resumes patrol")

	# Contact: first hit lands, cooldown blocks the second.
	_check(main.health == 100, "no damage yet")
	_check(enemy.try_contact() == 20, "contact deals 20")
	_check(main.health == 80, "HP dropped by contact")
	_check(enemy.try_contact() == 0, "cooldown blocks repeat")
	_check(main.health == 80, "blocked hit dealt nothing")

	# Lethal damage respawns the player at start, full HP.
	main.take_damage(1000, enemy.global_position.x)
	_check(main.deaths == 1, "death counted")
	_check(main.health == 100, "respawn restores HP")
	_check(player.global_position == main.start_position,
		"respawned at start")

	if _failures.is_empty():
		print("SAMPLE_ENEMY_PASS")
		quit(0)
	else:
		printerr("SAMPLE_ENEMY_FAIL ", _failures.size())
		quit(1)
