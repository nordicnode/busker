extends Node2D
## Paint demo for the autotile layer. PROTOTYPE — NOT SHIPPED.
## Left mouse paints (drag too), right mouse erases,
## C clears, R reloads the demo pattern.

const DEMO_PATTERN: Array[String] = [
	"....................................",
	"....#####...........###.............",
	"....#...#..........#####............",
	"....#...#.........#######...........",
	"....#####..........#####............",
	"....................###.............",
	"..########..........................",
	"..#......#......##......##..........",
	"..#......#.....####....####.........",
	"..########......##......##..........",
	"....................................",
	".....#######################........",
	"....................................",
]

@onready var layer = $Autotile  # autotile.gd (TileMapLayer)
@onready var status: Label = $Status

var _painting := 0  # 0 idle, 1 painting, -1 erasing


func _ready() -> void:
	layer.load_pattern(DEMO_PATTERN)
	layer.cell_changed.connect(_on_cell_changed)
	_update_status("Demo pattern loaded.")


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("clear_tiles"):
		layer.clear_all()
		_update_status("Cleared.")
		return
	if event.is_action_pressed("demo_pattern"):
		layer.load_pattern(DEMO_PATTERN)
		_update_status("Demo pattern loaded.")
		return
	if event is InputEventMouseButton:
		var button: InputEventMouseButton = event as InputEventMouseButton
		if button.pressed and button.button_index == MOUSE_BUTTON_LEFT:
			_painting = 1
			_apply_at(button.position)
		elif button.pressed \
				and button.button_index == MOUSE_BUTTON_RIGHT:
			_painting = -1
			_apply_at(button.position)
		elif not button.pressed:
			_painting = 0
	elif event is InputEventMouseMotion and _painting != 0:
		_apply_at((event as InputEventMouseMotion).position)


## Screen position -> grid cell -> paint/erase. Returns the
## layer's Error so tests can drive it without mouse events.
func apply_at_screen(screen_pos: Vector2, erase: bool) -> Error:
	var cell: Vector2i = screen_to_cell(screen_pos)
	if erase:
		return layer.erase_at(cell)
	return layer.paint_at(cell)


func screen_to_cell(screen_pos: Vector2) -> Vector2i:
	var local: Vector2 = screen_pos - layer.position
	return Vector2i(floori(local.x / layer.TILE_SIZE),
		floori(local.y / layer.TILE_SIZE))


func _apply_at(screen_pos: Vector2) -> void:
	var cell: Vector2i = screen_to_cell(screen_pos)
	var err: Error = apply_at_screen(screen_pos, _painting < 0)
	if err != OK:
		_update_status("Outside the grid: %s" % cell)


func _on_cell_changed(_cell: Vector2i, _filled: bool) -> void:
	_update_status("")


func _update_status(note: String) -> void:
	status.text = "Tiles %d   Left paint / right erase / C clear / R demo   %s" % [
		layer.filled_count(), note]
