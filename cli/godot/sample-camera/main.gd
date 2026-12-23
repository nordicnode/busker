extends Node2D
## Camera-follow demo level. PROTOTYPE — NOT SHIPPED.
## A 3456-wide world (three 1152 screens) so following,
## deadzone, lookahead and limits are all visible: arrows
## move, Space jumps, S shakes, T toggles smoothing, Q/E
## zoom. Landmarks every 576 px are generated here so the
## scene stays small; the status label lives on a CanvasLayer
## so it does not scroll with the world.

const SPEED := 300.0
const JUMP_VELOCITY := -420.0
const WORLD_WIDTH := 3456.0


func _ready() -> void:
	_make_landmarks()
	$CameraRig.set_target($Player)
	$CameraRig.snap_to_target()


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
	var dir: float = Input.get_axis("ui_left", "ui_right")
	player.velocity.x = dir * SPEED
	if Input.is_action_just_pressed("jump") and player.is_on_floor():
		player.velocity.y = JUMP_VELOCITY
	player.move_and_slide()


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("shake"):
		$CameraRig.add_trauma(0.6)
	elif event.is_action_pressed("toggle_smoothing"):
		$CameraRig.smoothing_enabled = \
			not $CameraRig.smoothing_enabled
	elif event.is_action_pressed("zoom_in"):
		$CameraRig.set_zoom_level($CameraRig.zoom_level * 1.25)
	elif event.is_action_pressed("zoom_out"):
		$CameraRig.set_zoom_level($CameraRig.zoom_level / 1.25)


func _process(_delta: float) -> void:
	var rig = $CameraRig
	$HUD/Status.text = "Cam x %d   Zoom %.2f   Smoothing %s   " \
		% [int(rig.position.x), rig.zoom_level,
			"on" if rig.smoothing_enabled else "off"] \
		+ "Arrows move, Space jump, S shake, T smoothing, Q/E zoom"
