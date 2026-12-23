extends Node2D
## Loot demo — PROTOTYPE, NOT SHIPPED.
## Space (roll_loot) rolls, D toggles duplicate
## protection, R resets with seed 42. Drops are
## listed with tier colours; pity counter and
## owned uniques are shown. Auto-saves.

const Loot := preload("res://loot.gd")
const SAVE_PATH := "user://loot.cfg"
const TIER_COLORS := {
	"common": Color(0.85, 0.85, 0.85),
	"uncommon": Color(0.5, 1.0, 0.6),
	"rare": Color(0.4, 0.7, 1.0),
	"epic": Color(0.8, 0.5, 1.0),
	"legendary": Color(1.0, 0.8, 0.3),
}

var _loot = Loot.new(42)
var _message = "Space to roll for loot."
var _recent: Array = []


func _ready() -> void:
	if _loot.load_loot(SAVE_PATH) != OK:
		_loot.reset(42)
	_loot.pity_triggered.connect(
		func(item_id: String) -> void:
			_message = "Pity! Guaranteed " \
				+ "legendary: %s." % item_id)
	_refresh()


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("roll_loot"):
		var result: Dictionary = _loot.roll()
		if bool(result["ok"]):
			_recent.append(result)
			if _recent.size() > 10:
				_recent.remove_at(0)
			_message = "Rolled %s x%d (%s)%s" % [
				result["title"],
				result["count"],
				result["tier"],
				" — pity!" if bool(
					result["pity_triggered"])
					else ""]
			_loot.save_loot(SAVE_PATH)
		else:
			_message = "Pool empty — every " \
				+ "unique owned. D or R."
		_refresh()
		queue_redraw()
		return
	if not event is InputEventKey or event.echo:
		return
	var key = event as InputEventKey
	if not key.pressed:
		return
	match key.physical_keycode:
		KEY_D:
			_loot.set_duplicate_protection(
				not _loot.duplicate_protection())
			_message = "Duplicate protection " \
				+ ("on." if _loot
					.duplicate_protection()
					else "off.")
			_loot.save_loot(SAVE_PATH)
		KEY_R:
			_loot.reset(42)
			_recent.clear()
			_message = "Reset, seed 42."
			_loot.save_loot(SAVE_PATH)
	_refresh()
	queue_redraw()


func _draw() -> void:
	for i in _recent.size():
		var result: Dictionary = _recent[i]
		var color: Color = TIER_COLORS[
			String(result["tier"])]
		draw_rect(Rect2(120.0, 150.0 + i * 40.0,
			26, 26), color)
	# Pity bar.
	draw_rect(Rect2(120.0, 560.0, 500, 14),
		Color(1, 1, 1, 0.1))
	draw_rect(Rect2(120.0, 560.0,
		500.0 * _loot.pity_counter()
			/ Loot.PITY_LIMIT, 14),
		Color(1.0, 0.8, 0.3))


func _refresh() -> void:
	$Message.text = _message
	var lines: Array[String] = []
	for result in _recent:
		lines.append("%s x%d (%s)" % [
			result["title"], result["count"],
			result["tier"]])
	$Recent.text = "\n".join(lines)
	$Status.text = "rolls %d | pity %d/%d" % [
		_loot.total_rolls(),
		_loot.pity_counter(), Loot.PITY_LIMIT] \
		+ " | dup protection %s | owned %d" % [
			"on" if _loot.duplicate_protection()
				else "off",
			_loot.owned_ids().size()]
