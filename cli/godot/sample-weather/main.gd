extends Node2D
## Weather demo level. PROTOTYPE — NOT SHIPPED.
## Arrows move, Space jumps on a flat floor under the
## Weather rig. Keys 1-5 pick clear/cloudy/rain/storm/
## snow, W cycles to the next state, T toggles auto-cycle
## (a new state every 20 s). Transitions blend over 3 s,
## so watch precip % and wind ramp instead of snapping.
## Status label lives on a CanvasLayer, above the rig's
## darkness/fog/flash overlays.

const SPEED := 300.0
const JUMP_VELOCITY := -420.0
const TRANSITION := 3.0
const AUTO_INTERVAL := 20.0


func _ready() -> void:
	_update_hud()


func _physics_process(delta: float) -> void:
	var player: CharacterBody2D = $Player
	if not player.is_on_floor():
		player.velocity.y += ProjectSettings.get_setting(
			"physics/2d/default_gravity") * delta
	var dir: float = Input.get_axis("ui_left", "ui_right")
	player.velocity.x = dir * SPEED
	if Input.is_action_just_pressed("jump") \
			and player.is_on_floor():
		player.velocity.y = JUMP_VELOCITY
	player.move_and_slide()


func _unhandled_input(event: InputEvent) -> void:
	var rig = $Weather
	if event.is_action_pressed("cycle_weather"):
		rig.cycle_weather(TRANSITION)
	elif event.is_action_pressed("toggle_auto"):
		rig.set_auto_cycle(not rig.auto_cycle,
			AUTO_INTERVAL)
	elif event is InputEventKey and event.pressed \
			and not event.echo:
		var index: int = int(event.keycode) - int(KEY_1)
		if index >= 0 and index < rig.STATES.size():
			rig.set_weather(rig.STATES[index], TRANSITION)


func _process(_delta: float) -> void:
	_update_hud()


func _update_hud() -> void:
	var rig = $Weather
	$HUD/Status.text = rig.status_text() \
		+ ("  auto" if rig.auto_cycle else "") \
		+ "   Arrows move, Space jump, 1-5 weather," \
		+ " W cycle, T auto"
