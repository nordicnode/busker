extends Node2D
## Cooldown demo — PROTOTYPE, NOT SHIPPED.
## 1-4 use Dash/Fireball/Heal/Blink,
## H toggles haste 0%/50%, R (reset_cooldowns)
## resets. Bars show next-charge recharge;
## pips show stored charges.

const Cooldown := preload("res://cooldown.gd")
const KEYS := [KEY_1, KEY_2, KEY_3, KEY_4]
const BAR_X := 320.0
const BAR_W := 520.0
const ROW_Y := 170.0
const ROW_H := 84.0

var _cd = Cooldown.new()
var _message = "Press 1-4 to use an ability."


func _ready() -> void:
	_cd.ability_ready.connect(
		func(ability_id: String) -> void:
			_message = "%s ready." \
				% _cd.title(ability_id)
			_refresh())
	_refresh()


func _process(delta: float) -> void:
	_cd.advance(minf(delta, 0.05))
	_refresh()
	queue_redraw()


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("reset_cooldowns"):
		_cd.reset()
		_message = "Cooldowns reset."
		_refresh()
		queue_redraw()
		return
	if not event is InputEventKey or event.echo:
		return
	var key = event as InputEventKey
	if not key.pressed:
		return
	var index: int = KEYS.find(
		key.physical_keycode)
	if index >= 0:
		var ability_id: String = String(
			Cooldown.ability_ids()[index])
		var err: int = _cd.use(ability_id)
		if err == OK:
			_message = "Used %s." \
				% _cd.title(ability_id)
		elif _cd.gcd_remaining() > 0.0 \
				and _cd.gcd_source() \
					!= ability_id:
			_message = "Global cooldown."
		else:
			_message = "%s has no charges." \
				% _cd.title(ability_id)
	elif key.physical_keycode == KEY_H:
		var next: float = 0.5 \
			if _cd.haste() < 0.25 else 0.0
		_cd.set_haste(next)
		_message = "Haste %d%%." \
			% int(round(next * 100.0))
	_refresh()
	queue_redraw()


func _draw() -> void:
	var ids: Array = Cooldown.ability_ids()
	for i in ids.size():
		var ability_id: String = String(ids[i])
		var y: float = ROW_Y + i * ROW_H
		draw_rect(Rect2(BAR_X, y, BAR_W, 26),
			Color(1, 1, 1, 0.08))
		var done: float = 1.0 - _cd \
			.remaining_fraction(ability_id)
		var color: Color = Color(0.4, 0.85, 1.0) \
			if _cd.is_ready(ability_id) \
			else Color(0.45, 0.45, 0.55)
		draw_rect(Rect2(BAR_X, y,
			BAR_W * done, 26), color)
		for pip in _cd.max_charges(ability_id):
			var pip_color: Color = \
				Color(1.0, 0.85, 0.4) \
				if pip < _cd.charges(
					ability_id) \
				else Color(1, 1, 1, 0.15)
			draw_rect(Rect2(BAR_X + pip * 34.0,
				y + 36.0, 26, 14), pip_color)
	if _cd.gcd_remaining() > 0.0:
		draw_rect(Rect2(BAR_X, ROW_Y - 44.0,
			BAR_W * _cd.gcd_remaining()
				/ Cooldown.GCD_SECONDS, 12),
			Color(1.0, 0.55, 0.4))


func _refresh() -> void:
	$Message.text = _message
	var parts: Array[String] = []
	for ability_id in Cooldown.ability_ids():
		parts.append("%s %d/%d" % [
			_cd.title(ability_id),
			_cd.charges(ability_id),
			_cd.max_charges(ability_id)])
	$Status.text = " | ".join(parts) \
		+ " | GCD %.2fs | haste %d%%" % [
			_cd.gcd_remaining(),
			int(round(_cd.haste() * 100.0))]
	var lines: Array[String] = []
	for ability_id in Cooldown.ability_ids():
		lines.append(_cd.title(ability_id))
	$Names.text = "\n\n\n".join(lines)
