extends Node2D
## Weather-effects demo — PROTOTYPE, NOT SHIPPED.
## 1-7 pick the condition, Space (toggle_shelter)
## toggles shelter, +/- adjust intensity, Q cycles
## the selected gear, B buys it, E equips/unequips
## it, arrows/WASD move the dot at
## movement_factor() speed (projectile drift shown
## as the leaning rain), R resets. One real second
## is one game minute of exposure. Persists to
## user://weather_effects.cfg.

const Effects := preload("res://weather_effects.gd")
const SAVE_PATH := "user://weather_effects.cfg"
const SKY := {
	"clear": Color(0.35, 0.55, 0.75),
	"rain": Color(0.3, 0.38, 0.48),
	"storm": Color(0.18, 0.2, 0.3),
	"snow": Color(0.7, 0.75, 0.82),
	"blizzard": Color(0.85, 0.88, 0.92),
	"fog": Color(0.6, 0.63, 0.65),
	"heatwave": Color(0.9, 0.65, 0.35),
}
const BARS := ["wetness", "chill", "heat", "health"]

var _fx = Effects.new()
var _selected := 0
var _message := ""
var _save_timer := 0.0
var _pos := Vector2(576, 360)


func _ready() -> void:
	_fx.load_effects(SAVE_PATH)
	_fx.stage_changed.connect(
		func(meter: String, stage: String) -> void:
			_message = "%s is now %s" % [meter, stage]
			_refresh())
	_refresh()


func _gear() -> String:
	return Effects.GEAR_ORDER[_selected]


func _save() -> void:
	_fx.save_effects(SAVE_PATH)


func _refresh() -> void:
	$Background.color = SKY[_fx.condition()]
	$Message.text = _message
	$Status.text = _fx.status_text() \
		+ "\nmove x%.2f vis x%.2f detect x%.2f" \
		% [_fx.movement_factor(),
			_fx.visibility_factor(),
			_fx.detection_factor()] \
		+ " stamina x%.2f fire x%.2f crop x%.2f" \
		% [_fx.stamina_factor(), _fx.fire_factor(),
			_fx.crop_factor()] \
		+ " drift %.0f slip %.2f  gear %s%s%s" \
		% [_fx.projectile_drift(), _fx.slip(),
			_gear(),
			" (owned)" if _fx.owns(_gear()) else "",
			" (equipped)"
				if _fx.is_equipped(_gear()) else ""]
	queue_redraw()


func _process(delta: float) -> void:
	# One real second = one game minute.
	if delta > 0.0:
		_fx.advance(delta)
	var dir := Input.get_vector("ui_left", "ui_right",
		"ui_up", "ui_down")
	if dir != Vector2.ZERO:
		_pos += dir * 220.0 \
			* _fx.movement_factor() * delta
		_pos.x = clampf(_pos.x, 40.0, 1112.0)
		_pos.y = clampf(_pos.y, 140.0, 520.0)
	_save_timer += delta
	if _save_timer >= 5.0:
		_save_timer = 0.0
		_save()
	_refresh()


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("toggle_shelter"):
		_fx.set_sheltered(not _fx.sheltered())
		_message = "sheltered" if _fx.sheltered() \
			else "out in the weather"
	elif event is InputEventKey and event.pressed \
			and not event.echo:
		var code := (event as InputEventKey) \
			.physical_keycode
		if code >= KEY_1 and code <= KEY_7:
			_fx.set_condition(
				Effects.CONDITION_ORDER[code - KEY_1],
				_fx.intensity())
			_message = _fx.condition()
		elif code == KEY_EQUAL or code == KEY_KP_ADD:
			_fx.set_intensity(
				minf(1.0, _fx.intensity() + 0.1))
		elif code == KEY_MINUS \
				or code == KEY_KP_SUBTRACT:
			_fx.set_intensity(
				maxf(0.0, _fx.intensity() - 0.1))
		elif code == KEY_Q:
			_selected = (_selected + 1) \
				% Effects.GEAR_ORDER.size()
		elif code == KEY_B:
			_message = "bought %s" % _gear() \
				if _fx.buy(_gear()) == OK \
				else "cannot buy %s" % _gear()
		elif code == KEY_E:
			if _fx.is_equipped(_gear()):
				_fx.unequip(_gear())
			else:
				_fx.equip(_gear())
		elif code == KEY_R:
			_fx.reset()
			_message = "reset"
		else:
			return
	else:
		return
	_save()
	_refresh()


func _draw() -> void:
	# Shelter roof.
	if _fx.sheltered():
		draw_rect(Rect2(476, 220, 200, 16),
			Color(0.45, 0.3, 0.2))
		draw_rect(Rect2(486, 236, 10, 180),
			Color(0.45, 0.3, 0.2))
		draw_rect(Rect2(656, 236, 10, 180),
			Color(0.45, 0.3, 0.2))
	# Precipitation streaks lean with the drift.
	var wet := _fx.condition() in ["rain", "storm"]
	var snowy := _fx.condition() in ["snow",
		"blizzard"]
	if wet or snowy:
		var count := int(60.0 * _fx.intensity())
		var lean := _fx.projectile_drift() * 0.4
		for i in count:
			var x := fmod(float(i) * 97.0, 1152.0)
			var y := 120.0 + fmod(
				float(i) * 61.0, 380.0)
			if wet:
				draw_line(Vector2(x, y),
					Vector2(x + lean, y + 22),
					Color(0.7, 0.8, 1.0, 0.7), 2.0)
			else:
				draw_circle(Vector2(x + lean, y),
					3.0, Color(1, 1, 1, 0.9))
	# Fog / darkness wash from visibility.
	var wash := 1.0 - _fx.visibility_factor()
	if wash > 0.05:
		draw_rect(Rect2(0, 110, 1152, 440),
			Color(0.85, 0.88, 0.9, wash * 0.55))
	# Player dot and visibility ring.
	draw_arc(_pos, 90.0 * _fx.visibility_factor(),
		0.0, TAU, 48, Color(1, 1, 1, 0.35), 2.0)
	draw_circle(_pos, 14.0,
		Color(0.9, 0.4, 0.3) if _fx.is_dangerous()
		else Color(0.25, 0.6, 0.35))
	# Meter bars.
	var values := [_fx.wetness(), _fx.chill(),
		_fx.heat_stress(), _fx.health()]
	for i in BARS.size():
		var y := 470.0 + float(i) * 20.0
		draw_rect(Rect2(32, y, 200, 12),
			Color(0.15, 0.15, 0.15, 0.6))
		draw_rect(Rect2(32, y,
			200.0 * values[i] / 100.0, 12),
			Color(0.4, 0.7, 1.0))
