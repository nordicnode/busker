extends SceneTree
## Headless engine test: save round-trip + jump through real InputMap.
## NOT RUN locally (no Godot engine on this VM, E1/E2 owed).
## Run against a COPY so user:// writes stay disposable:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Prints SAMPLE_SAVE_PASS / SAMPLE_SAVE_FAIL, quits 0/1.


func _init() -> void:
	_run.call_deferred()


func _fail(msg: String) -> void:
	print("SAMPLE_SAVE_FAIL ", msg)
	quit(1)


func _run() -> void:
	# Autoloads are not instantiated for --script SceneTree runs in
	# some Godot versions; load game.gd directly instead of using Game.
	var game: Node = load("res://game.gd").new()
	game.name = "Game"  # satisfy player.gd's autoload reference
	root.add_child(game)

	# 1. Save round-trip: delete, missing, write, corrupt, restore.
	game.delete_save()
	if game.load_game() != ERR_FILE_NOT_FOUND:
		_fail("missing save not ERR_FILE_NOT_FOUND")
		return
	game.score = 7
	game.player_position = Vector2(12.5, -3.0)
	if game.save_game() != OK:
		_fail("save_game failed")
		return
	game.score = 0
	game.player_position = Vector2.ZERO
	if game.load_game() != OK or game.score != 7 \
			or game.player_position != Vector2(12.5, -3.0):
		_fail("round-trip mismatch score=%s pos=%s" % [game.score, game.player_position])
		return
	game.delete_save()
	if game.load_game() != ERR_FILE_NOT_FOUND:
		_fail("deleted save still loads")
		return

	# 2. InputMap: jump bound to physical Space (32).
	if not InputMap.has_action("jump"):
		_fail("no jump action")
		return
	var bound := false
	for ev in InputMap.action_get_events("jump"):
		if ev is InputEventKey and ev.physical_keycode == KEY_SPACE:
			bound = true
	if not bound:
		_fail("jump not bound to physical Space")
		return

	# 3. Scene loads (player _ready sees no save after delete),
	# settles on floor, Space press jumps and lands.
	var scene: PackedScene = load("res://main.tscn")
	if scene == null:
		_fail("main.tscn failed to load")
		return
	var main: Node = scene.instantiate()
	root.add_child(main)
	var player: CharacterBody2D = main.get_node("Player")
	for i in 10:
		await physics_frame
	if not player.is_on_floor():
		_fail("player not on floor at rest pos=%s" % player.position)
		return
	var rest_y := player.position.y
	var press := InputEventKey.new()
	press.physical_keycode = KEY_SPACE
	press.pressed = true
	Input.parse_input_event(press)
	var left_floor := false
	var min_y := rest_y
	var landed := false
	for i in 180:
		await physics_frame
		min_y = minf(min_y, player.position.y)
		if not player.is_on_floor():
			left_floor = true
		elif left_floor and i > 5:
			landed = true
			break
	if not left_floor or rest_y - min_y < 40.0 or not landed:
		_fail("jump left=%s rise=%.1f landed=%s" % [left_floor, rest_y - min_y, landed])
		return
	print("SAMPLE_SAVE_PASS rest_y=%.1f apex_rise=%.1f" % [rest_y, rest_y - min_y])
	quit(0)
