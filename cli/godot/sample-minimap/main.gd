extends Node2D
## Minimap demo level. PROTOTYPE — NOT SHIPPED.
## A 3456-wide world (three 1152 screens) with a plain
## clamped follow camera (see sample-camera for a real
## rig). The minimap lives on the HUD CanvasLayer, so it
## does not scroll; main feeds it the player position and
## camera viewport rectangle every frame and registers
## coin/enemy/goal markers once. Arrows move, Space
## jumps, M toggles FULL/FOLLOW minimap mode, N hides or
## shows the minimap. In FOLLOW the off-screen goal
## marker pins to the map edge until it enters the window.

const SPEED := 300.0
const JUMP_VELOCITY := -420.0
const WORLD_WIDTH := 3456.0
const CAMERA_MIN_X := 576.0
const CAMERA_MAX_X := 2880.0
const CAMERA_Y := 324.0
const VIEW_SIZE := Vector2(1152, 648)

# id -> [world position, marker colour, shape colour]
const MARKERS := {
	"coin1": [Vector2(900, 520), Color(1, 0.85, 0.2, 1)],
	"coin2": [Vector2(1700, 520), Color(1, 0.85, 0.2, 1)],
	"enemy": [Vector2(2300, 536), Color(0.9, 0.3, 0.3, 1)],
	"goal": [Vector2(3300, 500), Color(0.3, 0.95, 0.45, 1)],
}


func _ready() -> void:
	_make_landmarks()
	_make_marker_shapes()
	var minimap = $HUD/Minimap
	for id in MARKERS:
		minimap.add_marker(id, MARKERS[id][0], MARKERS[id][1])
	_update_camera()
	_update_minimap()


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


func _make_marker_shapes() -> void:
	for id in MARKERS:
		var at: Vector2 = MARKERS[id][0]
		var shape := Polygon2D.new()
		shape.color = MARKERS[id][1]
		shape.polygon = PackedVector2Array([
			at + Vector2(0, -16), at + Vector2(14, 0),
			at + Vector2(0, 16), at + Vector2(-14, 0)])
		add_child(shape)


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
	var minimap = $HUD/Minimap
	if event.is_action_pressed("toggle_minimap_mode"):
		# Mode enum: 0 = FULL, 1 = FOLLOW (minimap.gd).
		minimap.set_mode(1 - minimap.mode)
	elif event.is_action_pressed("toggle_minimap"):
		minimap.visible = not minimap.visible


func _process(_delta: float) -> void:
	_update_camera()
	_update_minimap()
	var minimap = $HUD/Minimap
	$HUD/Status.text = "Player x %d   Minimap %s %s   " \
		% [int($Player.position.x),
			"follow" if minimap.mode == 1 else "full",
			"shown" if minimap.visible else "hidden"] \
		+ "Arrows move, Space jump, M mode, N show/hide"


func _update_camera() -> void:
	var x: float = clampf($Player.position.x,
		CAMERA_MIN_X, CAMERA_MAX_X)
	$Camera2D.position = Vector2(x, CAMERA_Y)


func _update_minimap() -> void:
	var minimap = $HUD/Minimap
	minimap.set_player_position($Player.position)
	minimap.set_viewport_rect(Rect2(
		$Camera2D.position - VIEW_SIZE * 0.5, VIEW_SIZE))
