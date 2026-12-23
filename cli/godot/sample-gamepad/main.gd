extends Node2D
## Controller-support demo — PROTOTYPE, NOT SHIPPED.
## Left stick (or arrows) moves the square through the radial
## deadzone; A/Cross/B or Space jumps and rumbles. P cycles
## prompt family, +/- deadzone, S sensitivity, I invert-Y,
## V rumble amount, R reset. Settings persist to
## user://gamepad.cfg. Pads hot-plug via joy_connection_changed;
## the last pad to produce input becomes active.

const Gamepad := preload("res://gamepad.gd")
const SAVE_PATH := "user://gamepad.cfg"
const SPEED := 320.0

var pad = Gamepad.new()
var jumps = 0

@onready var player: ColorRect = $Player
@onready var prompts: Label = $Prompts
@onready var pads_label: Label = $Pads
@onready var status: Label = $Status


func _ready() -> void:
	pad.load_from(SAVE_PATH)
	pad.changed.connect(func(_setting: String) -> void:
		pad.save_to(SAVE_PATH)
		_apply())
	pad.active_device_changed.connect(
		func(_id: int) -> void: _apply())
	for id in Input.get_connected_joypads():
		pad.register_device(id, Input.get_joy_name(id))
	Input.joy_connection_changed.connect(
		_on_joy_connection_changed)
	_apply()


func _on_joy_connection_changed(
		device: int, connected: bool) -> void:
	if connected:
		pad.register_device(device,
			Input.get_joy_name(device))
	else:
		pad.unregister_device(device)
	_apply()


func _apply() -> void:
	var lines: Array[String] = []
	for action in pad.prompt_actions():
		lines.append("%s: %s" % [action,
			pad.prompt_for(action)])
	prompts.text = "  ".join(lines)
	if pad.device_count() == 0:
		pads_label.text = "No pad connected (arrows + Space work)"
	else:
		pads_label.text = "Active pad %d: %s" % [
			pad.active_device(),
			pad.device_name(pad.active_device())]
	status.text = pad.summary() + "  jumps %d" % jumps \
		+ "\nStick/arrows move  jump rumbles  P prompts" \
		+ "  +/- deadzone  S sens  I invertY  V rumble  R reset"


func _process(delta: float) -> void:
	var v = Vector2.ZERO
	if pad.active_device() != -1:
		v = pad.process_stick(
			Input.get_joy_axis(pad.active_device(),
				JOY_AXIS_LEFT_X),
			Input.get_joy_axis(pad.active_device(),
				JOY_AXIS_LEFT_Y))
	if v == Vector2.ZERO:
		var kb = Vector2(
			float(Input.is_physical_key_pressed(KEY_RIGHT))
				- float(Input.is_physical_key_pressed(
					KEY_LEFT)),
			float(Input.is_physical_key_pressed(KEY_DOWN))
				- float(Input.is_physical_key_pressed(
					KEY_UP)))
		v = pad.process_stick(kb.x, kb.y)
	if v != Vector2.ZERO:
		player.position = (player.position
			+ v * SPEED * delta).clamp(
				Vector2.ZERO, Vector2(1104, 600))


func _unhandled_input(event: InputEvent) -> void:
	if event is InputEventJoypadButton and event.pressed:
		pad.note_input_from(event.device)
	if event.is_action_pressed("cycle_prompts"):
		pad.cycle_prompt_override()
		return
	if event.is_action_pressed("jump"):
		jumps += 1
		if pad.active_device() != -1:
			Input.start_joy_vibration(pad.active_device(),
				pad.rumble_strength(0.4),
				pad.rumble_strength(0.8), 0.25)
		_apply()
		return
	if not (event is InputEventKey and event.pressed
			and not event.echo):
		return
	match event.physical_keycode:
		KEY_EQUAL, KEY_KP_ADD:
			pad.adjust_deadzone(5)
		KEY_MINUS, KEY_KP_SUBTRACT:
			pad.adjust_deadzone(-5)
		KEY_S:
			var next = pad.sensitivity() + 0.5
			pad.set_sensitivity(
				0.5 if next > 3.0 else next)
		KEY_I:
			pad.set_invert_y(not pad.invert_y())
		KEY_V:
			pad.set_rumble_percent(
				(pad.rumble_percent() + 50) % 150)
		KEY_R:
			pad.reset_defaults()
