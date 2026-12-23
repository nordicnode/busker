extends Node2D
## Remap UI + proof square. PROTOTYPE — NOT SHIPPED.
##
## Click a Remap button, then press any key: that physical key
## becomes the action's only binding (persisted by Remap).
## Escape cancels capture. A key already used by another
## action is refused with a message, never stolen. The square
## moves/jumps with the live bindings so a remap is visible
## immediately. UI is built in code to keep main.tscn minimal.

const FLOOR_Y := 500.0
const SPEED := 300.0
const JUMP_VELOCITY := -520.0
const GRAVITY := 980.0

var _capturing := ""
var _status: Label
var _rows := {}  # action -> Label showing current key
var _square: Polygon2D
var _velocity_y := 0.0


func _ready() -> void:
	_square = $Square
	_square.position = Vector2(200, FLOOR_Y)
	var layer := CanvasLayer.new()
	add_child(layer)
	var box := VBoxContainer.new()
	box.position = Vector2(24, 24)
	layer.add_child(box)
	var title := Label.new()
	title.text = "Input remap (click Remap, press a key; Esc cancels)"
	box.add_child(title)
	for action in Remap.actions():
		var row := HBoxContainer.new()
		box.add_child(row)
		var name_label := Label.new()
		name_label.text = action
		name_label.custom_minimum_size.x = 110
		row.add_child(name_label)
		var key_label := Label.new()
		key_label.custom_minimum_size.x = 160
		row.add_child(key_label)
		_rows[action] = key_label
		var button := Button.new()
		button.text = "Remap"
		button.pressed.connect(_on_remap_pressed.bind(action))
		row.add_child(button)
	var reset := Button.new()
	reset.text = "Reset defaults"
	reset.pressed.connect(_on_reset_pressed)
	box.add_child(reset)
	_status = Label.new()
	box.add_child(_status)
	Remap.bindings_changed.connect(_refresh)
	_refresh()


func _refresh() -> void:
	for action in _rows:
		var code: int = Remap.bound_key(action)
		_rows[action].text = OS.get_keycode_string(code)


func _on_remap_pressed(action: String) -> void:
	_capturing = action
	_status.text = "Press a key for %s (Esc cancels)..." % action


func _on_reset_pressed() -> void:
	_capturing = ""
	var err := Remap.reset_defaults()
	_status.text = "Defaults restored." if err == OK \
			else "Reset failed: %d" % err


func _unhandled_input(event: InputEvent) -> void:
	if _capturing == "":
		return
	if not (event is InputEventKey and event.pressed and not event.echo):
		return
	var action := _capturing
	_capturing = ""
	get_viewport().set_input_as_handled()
	if event.physical_keycode == KEY_ESCAPE:
		_status.text = "Remap cancelled."
		return
	var err := Remap.remap(action, event.physical_keycode)
	match err:
		OK:
			_status.text = "%s -> %s" % [action,
					OS.get_keycode_string(event.physical_keycode)]
		ERR_ALREADY_EXISTS:
			_status.text = "%s already used by another action; unchanged." \
					% OS.get_keycode_string(event.physical_keycode)
		_:
			_status.text = "Remap failed: %d" % err


func _process(delta: float) -> void:
	if _capturing != "":
		return  # keys are being captured, not gameplay input
	var dir := Input.get_axis("move_left", "move_right")
	_square.position.x = clampf(
			_square.position.x + dir * SPEED * delta, 32.0, 1120.0)
	if _square.position.y >= FLOOR_Y:
		_square.position.y = FLOOR_Y
		_velocity_y = 0.0
		if Input.is_action_just_pressed("jump"):
			_velocity_y = JUMP_VELOCITY
	else:
		_velocity_y += GRAVITY * delta
	_square.position.y = minf(
			_square.position.y + _velocity_y * delta, FLOOR_Y)
