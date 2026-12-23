extends Node2D
## Demo: 12x8 grid, ASCII map. P repath (pathfind InputMap =
## physical P), B toggle the wall gap blocked, D toggle
## diagonals, R reset. PROTOTYPE — NOT SHIPPED.

const Pathfind := preload("res://pathfind.gd")
const START := Vector2i(0, 4)
const GOAL := Vector2i(11, 4)
const GAP := Vector2i(6, 4)

var grid = Pathfind.new()
var last_result: Dictionary = {}

@onready var status: Label = $Status


func _ready() -> void:
	_reset_grid()
	repath("ready")


func _reset_grid() -> void:
	grid.setup(12, 8)
	grid.set_diagonal(false)
	for y in range(8):
		if y != GAP.y:
			grid.set_blocked(Vector2i(GAP.x, y), true)
	for x in range(2, 5):
		grid.set_cost(Vector2i(x, 4), 5)


func repath(note: String) -> void:
	last_result = grid.find_path(START, GOAL)
	_refresh(note)


func toggle_gap() -> void:
	grid.set_blocked(GAP, not grid.is_blocked(GAP))
	repath("gap %s" % ("blocked" if grid.is_blocked(GAP) else "open"))


func toggle_diagonal() -> void:
	grid.set_diagonal(not grid.allow_diagonal)
	repath("diagonals %s" % ("on" if grid.allow_diagonal else "off"))


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("pathfind"):
		repath("repath")
	elif event is InputEventKey and event.pressed and not event.echo:
		match event.physical_keycode:
			KEY_B:
				toggle_gap()
			KEY_D:
				toggle_diagonal()
			KEY_R:
				_reset_grid()
				repath("reset")


func _refresh(note: String) -> void:
	var on_path: Dictionary = {}
	if bool(last_result.get("ok", false)):
		var cells: Array = last_result["path"]
		for cell in cells:
			on_path[cell] = true
	var lines: Array[String] = []
	for y in range(grid.height):
		var row := ""
		for x in range(grid.width):
			var cell := Vector2i(x, y)
			if cell == START:
				row += "S"
			elif cell == GOAL:
				row += "G"
			elif grid.is_blocked(cell):
				row += "#"
			elif on_path.has(cell):
				row += "*"
			elif grid.cost_at(cell) > 1:
				row += "~"
			else:
				row += "."
		lines.append(row)
	var summary := "no path (%s)" % str(last_result.get("reason", "?"))
	if bool(last_result.get("ok", false)):
		var cells: Array = last_result["path"]
		summary = "path %d cells, cost %d" % [
			cells.size(), int(last_result["cost"])]
	status.text = "%s  diagonals %s  (%s)\n%s\nP repath  B gap  D diagonals  R reset" % [
		summary, "on" if grid.allow_diagonal else "off", note,
		"\n".join(lines)]
