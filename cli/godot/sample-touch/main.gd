extends Node2D
## Touch-controls demo — PROTOTYPE, NOT SHIPPED.
## Drag on the left half for the joystick (mouse emulates
## touch on desktop), tap/hold the round buttons, T shows
## or hides the controls, M joystick mode, D deadzone,
## +/- opacity, R reset. Settings persist to user://touch.cfg.

const Touch := preload("res://touch.gd")
const SAVE_PATH := "user://touch.cfg"

var touch = Touch.new()
var player_pos = Vector2(576, 324)
var hop = 0.0
var last_gesture = "none"

@onready var status: Label = $Status


func _ready() -> void:
	touch.load_from(SAVE_PATH)
	touch.changed.connect(func(_setting: String) -> void:
		touch.save_to(SAVE_PATH)
		queue_redraw()
		_refresh())
	touch.button_pressed.connect(func(name: String) -> void:
		if name == "jump":
			hop = 1.0
		queue_redraw()
		_refresh())
	touch.button_released.connect(func(_name: String) -> void:
		queue_redraw()
		_refresh())
	touch.gesture.connect(func(kind: String,
			direction: String, _pos: Vector2) -> void:
		last_gesture = kind if direction == "" \
			else kind + " " + direction
		_refresh())
	_refresh()


func _process(delta: float) -> void:
	player_pos += touch.vector() * 320.0 * delta
	player_pos.x = clampf(player_pos.x, 24.0, 1128.0)
	player_pos.y = clampf(player_pos.y, 24.0, 624.0)
	hop = maxf(hop - delta * 2.0, 0.0)
	queue_redraw()


func _draw() -> void:
	var lift = sin(hop * PI) * 60.0
	draw_rect(Rect2(player_pos - Vector2(24, 24 + lift),
		Vector2(48, 48)), Color(0.35, 0.85, 0.45))
	if not touch.show_controls():
		return
	var alpha = touch.opacity_percent() / 100.0
	var ring = Color(1, 1, 1, alpha)
	var fill = Color(1, 1, 1, alpha * 0.25)
	draw_circle(touch.joystick_base(), Touch.JOYSTICK_RADIUS,
		fill)
	draw_arc(touch.joystick_base(), Touch.JOYSTICK_RADIUS,
		0.0, TAU, 48, ring, 3.0)
	draw_circle(touch.knob_position(), 36.0, ring)
	for name in Touch.BUTTONS:
		var spec: Dictionary = Touch.BUTTONS[name]
		var held = touch.is_button_pressed(name)
		draw_circle(spec["center"], spec["radius"],
			Color(0.35, 0.85, 0.45, alpha) if held else fill)
		draw_arc(spec["center"], spec["radius"], 0.0, TAU,
			48, ring, 3.0)
		draw_string(ThemeDB.fallback_font,
			spec["center"] + Vector2(-24, 6), name,
			HORIZONTAL_ALIGNMENT_LEFT, -1, 20, ring)


func _refresh() -> void:
	status.text = touch.summary() \
		+ "  touches %d  vector %s  held %s  gesture %s" \
		% [touch.active_touch_count(),
			str(touch.vector().snapped(Vector2(0.01, 0.01))),
			str(touch.pressed_buttons()), last_gesture] \
		+ "\ndrag left = joystick  buttons right  T show" \
		+ "  M mode  D deadzone  +/- opacity  R reset"


func _now() -> float:
	return Time.get_ticks_msec() / 1000.0


func _unhandled_input(event: InputEvent) -> void:
	if event is InputEventScreenTouch:
		if event.pressed:
			touch.press(event.index, event.position, _now())
		else:
			touch.release(event.index, event.position, _now())
		queue_redraw()
		_refresh()
		return
	if event is InputEventScreenDrag:
		touch.move(event.index, event.position)
		queue_redraw()
		_refresh()
		return
	if event.is_action_pressed("toggle_controls"):
		touch.set_show_controls(not touch.show_controls())
		return
	if event.is_action_pressed("jump"):
		hop = 1.0
		return
	if not (event is InputEventKey and event.pressed
			and not event.echo):
		return
	match event.physical_keycode:
		KEY_M:
			touch.cycle_mode()
		KEY_D:
			var next = touch.deadzone() + 0.05
			touch.set_deadzone(0.0 if next > 0.5 else next)
		KEY_EQUAL, KEY_KP_ADD:
			touch.set_opacity_percent(
				mini(touch.opacity_percent() + 10, 100))
		KEY_MINUS, KEY_KP_SUBTRACT:
			touch.set_opacity_percent(
				maxi(touch.opacity_percent() - 10, 20))
		KEY_R:
			touch.reset_defaults()


func _notification(what: int) -> void:
	if what == NOTIFICATION_APPLICATION_FOCUS_OUT:
		touch.cancel_all()
		queue_redraw()
		_refresh()
