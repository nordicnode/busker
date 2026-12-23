extends Node2D
## Parallax demo level. PROTOTYPE — NOT SHIPPED.
## A 3456-wide world (three 1152 screens) with a plain
## clamped follow camera (see sample-camera for a real rig):
## arrows move, Space jumps, P toggles parallax on/off so
## the depth effect can be compared directly. Landmark
## pillars every 576 px are world-locked (factor 1) as a
## reference against the four parallax layers; the status
## label lives on a CanvasLayer so it does not scroll.

const SPEED := 300.0
const JUMP_VELOCITY := -420.0
const WORLD_WIDTH := 3456.0
const CAMERA_MIN_X := 576.0
const CAMERA_MAX_X := 2880.0
const CAMERA_Y := 324.0


func _ready() -> void:
	_make_landmarks()
	_update_camera()


func _make_landmarks() -> void:
	for i in 7:
		var x := i * 576.0
		var pillar := Polygon2D.new()
		pillar.color = Color(0.45, 0.4, 0.55, 1)
		pillar.polygon = PackedVector2Array([
			Vector2(x - 6, 360), Vector2(x + 6, 360),
			Vector2(x + 6, 560), Vector2(x - 6, 560)])
		add_child(pillar)
		var label := Label.new()
		label.position = Vector2(x - 24, 320)
		label.text = str(int(x))
		add_child(label)


func _physics_process(delta: float) -> void:
	var player: CharacterBody2D = $Player
	if not player.is_on_floor():
		player.velocity.y += ProjectSettings.get_setting(
			"physics/2d/default_gravity") * delta
	var dir := Input.get_axis("ui_left", "ui_right")
	player.velocity.x = dir * SPEED
	if Input.is_action_just_pressed("jump") and player.is_on_floor():
		player.velocity.y = JUMP_VELOCITY
	player.move_and_slide()


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("toggle_parallax"):
		var rig: Node2D = $ParallaxRig
		rig.set_parallax_enabled(not rig.parallax_enabled)


func _process(_delta: float) -> void:
	_update_camera()
	var rig: Node2D = $ParallaxRig
	$HUD/Status.text = "Cam x %d   Parallax %s   " \
		% [int($Camera2D.position.x),
			"on" if rig.parallax_enabled else "off"] \
		+ "Sky off %d  Hills off %d  Fore off %d   " \
		% [int(rig.get_node("Sky").position.x),
			int(rig.get_node("Hills").position.x),
			int(rig.get_node("Foreground").position.x)] \
		+ "Arrows move, Space jump, P toggle parallax"


func _update_camera() -> void:
	var x := clampf($Player.position.x,
		CAMERA_MIN_X, CAMERA_MAX_X)
	$Camera2D.position = Vector2(x, CAMERA_Y)
	$ParallaxRig.update_layers($Camera2D.position)
