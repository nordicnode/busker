extends Node2D
## Day/night demo level. PROTOTYPE — NOT SHIPPED.
## Arrows move, Space jumps on a flat floor under the
## DayNight rig; the lamp's PointLight2D energy follows
## 1 - daylight, so it fades in at dusk and out at dawn.
## H advances one hour (scrub; does not count a day),
## T pauses/resumes time, F cycles speed 1x/10x/60x.
## Status label lives on a CanvasLayer, so the ambient
## tint never darkens it.

const SPEED := 300.0
const JUMP_VELOCITY := -420.0
const SPEEDS := [1.0, 10.0, 60.0]
const LAMP_MAX_ENERGY := 1.4

var _speed_index := 0


func _ready() -> void:
	_make_lamp_texture()
	_update_hud()


func _make_lamp_texture() -> void:
	# Radial falloff generated in code; no binary assets.
	var gradient := Gradient.new()
	gradient.set_color(0, Color(1, 1, 1, 1))
	gradient.set_color(1, Color(1, 1, 1, 0))
	var texture := GradientTexture2D.new()
	texture.gradient = gradient
	texture.fill = GradientTexture2D.FILL_RADIAL
	texture.fill_from = Vector2(0.5, 0.5)
	texture.fill_to = Vector2(1.0, 0.5)
	texture.width = 384
	texture.height = 384
	$LampLight.texture = texture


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
	var rig = $DayNight
	if event.is_action_pressed("advance_hour"):
		rig.set_time(rig.time_hours + 1.0)
	elif event.is_action_pressed("toggle_time"):
		rig.set_paused(not rig.paused)
	elif event.is_action_pressed("cycle_speed"):
		_speed_index = (_speed_index + 1) % SPEEDS.size()
		rig.set_speed(SPEEDS[_speed_index])


func _process(_delta: float) -> void:
	_update_hud()


func _update_hud() -> void:
	var rig = $DayNight
	$LampLight.energy = LAMP_MAX_ENERGY * (1.0 - rig.daylight())
	$HUD/Status.text = "Day %d  %s  %s  daylight %d%%  %s   " \
		% [rig.days_elapsed + 1, rig.clock_text(), rig.phase(),
			int(round(rig.daylight() * 100.0)),
			"paused" if rig.paused
				else "speed %gx" % rig.speed] \
		+ "Arrows move, Space jump, H +1h, T pause time, F speed"
