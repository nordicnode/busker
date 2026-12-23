extends SceneTree
## Headless engine test: coyote jump through real InputMap.
## NOT RUN locally (no Godot engine on this VM, E1/E2 owed).
## Run against a COPY:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Prints SAMPLE_COYOTE_PASS / SAMPLE_COYOTE_FAIL, quits 0/1.
## Flagged risk: Input.parse_input_event timing vs
## is_action_just_pressed; if the press is missed, that stderr/
## result is a finding — report which variant was run, do not
## silently switch to Input.action_press (proves mechanics,
## not the binding).


func _init() -> void:
	_run.call_deferred()


func _fail(msg: String) -> void:
	print("SAMPLE_COYOTE_FAIL ", msg)
	quit(1)


func _press_space() -> void:
	var press := InputEventKey.new()
	press.physical_keycode = KEY_SPACE
	press.pressed = true
	Input.parse_input_event(press)


func _run() -> void:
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

	# Coyote: teleport past the ledge edge (floor spans x 0..400),
	# wait 3 physics frames (~0.05 s, inside the 0.10 s window),
	# press Space — jump must fire (velocity.y turns negative).
	player.position = Vector2(450, 100)
	player.velocity = Vector2.ZERO
	for i in 3:
		await physics_frame
	if player.is_on_floor():
		_fail("player still on floor past ledge")
		return
	_press_space()
	var coyote_fired := false
	for i in 10:
		await physics_frame
		if player.velocity.y < -100.0:
			coyote_fired = true
			break
	if not coyote_fired:
		_fail("coyote jump did not fire vy=%.1f" % player.velocity.y)
		return

	# Expired window: reset onto the ledge, settle, teleport off,
	# wait 15 frames (~0.25 s > 0.10 s), press — must NOT fire.
	player.position = Vector2(100, 100)
	player.velocity = Vector2.ZERO
	for i in 10:
		await physics_frame
	if not player.is_on_floor():
		_fail("player did not resettle on floor")
		return
	player.position = Vector2(450, 100)
	player.velocity = Vector2.ZERO
	for i in 15:
		await physics_frame
	_press_space()
	for i in 10:
		await physics_frame
		if player.velocity.y < -100.0:
			_fail("jump fired after coyote window expired")
			return
	print("SAMPLE_COYOTE_PASS")
	quit(0)
