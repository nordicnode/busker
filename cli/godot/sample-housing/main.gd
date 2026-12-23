extends Node2D
## Housing demo — PROTOTYPE, NOT SHIPPED.
## Arrows move the cursor, 1-8 select furniture,
## Space places it at the cursor, T toggles
## rotation, X removes the piece under the
## cursor, B buys the selected piece, S sells
## one from inventory, R resets. The house
## persists to user://housing.cfg.

const Housing := preload("res://housing.gd")
const SAVE_PATH := "user://housing.cfg"
const CELL := 64.0
const ORIGIN := Vector2(96, 120)
const COLORS := {
	"rug": Color(0.55, 0.25, 0.35),
	"chair": Color(0.45, 0.32, 0.18),
	"table": Color(0.6, 0.42, 0.22),
	"sofa": Color(0.25, 0.4, 0.6),
	"bed": Color(0.35, 0.55, 0.45),
	"lamp": Color(0.9, 0.75, 0.3),
	"plant": Color(0.3, 0.65, 0.3),
	"bookshelf": Color(0.5, 0.3, 0.5),
}

var _house = Housing.new()
var _cursor = Vector2i(0, 0)
var _selected = 0
var _rotated = false
var _message = ""


func _ready() -> void:
	_house.load_house(SAVE_PATH)
	_refresh()


func _item() -> String:
	return Housing.ITEM_ORDER[_selected]


func _save() -> void:
	_house.save_house(SAVE_PATH)


func _refresh() -> void:
	$Message.text = _message
	$Status.text = "gold %d  comfort %d (%s)" \
		% [_house.gold(), _house.comfort(),
			_house.rating()] \
		+ "  selected %s x%d%s  cursor %d,%d" \
		% [_item(), _house.owned(_item()),
			" rotated" if _rotated else "",
			_cursor.x, _cursor.y]
	queue_redraw()


func _draw() -> void:
	for y in Housing.ROOM_H:
		for x in Housing.ROOM_W:
			var rect = Rect2(
				ORIGIN + Vector2(x, y) * CELL,
				Vector2(CELL, CELL))
			var door: bool = Housing.DOOR_TILES \
				.has([x, y])
			draw_rect(rect,
				Color(0.75, 0.6, 0.4) if door
				else Color(0.3, 0.26, 0.22))
			draw_rect(rect, Color(0.15, 0.13, 0.11),
				false, 1.0)
	for p in _house.placements():
		var fp = Housing.footprint(p["item"],
			p["rotated"])
		var rect = Rect2(
			ORIGIN + Vector2(p["x"], p["y"])
				* CELL + Vector2(3, 3),
			Vector2(fp[0], fp[1]) * CELL
				- Vector2(6, 6))
		draw_rect(rect, COLORS[p["item"]])
		draw_string(ThemeDB.fallback_font,
			rect.position + Vector2(6, 20),
			p["item"], HORIZONTAL_ALIGNMENT_LEFT,
			-1, 14, Color.WHITE)
	var fp2 = Housing.footprint(_item(), _rotated)
	draw_rect(Rect2(
		ORIGIN + Vector2(_cursor) * CELL,
		Vector2(fp2[0], fp2[1]) * CELL),
		Color(1, 1, 1, 0.8), false, 3.0)


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("place_furniture"):
		if _house.place(_item(), _cursor.x,
				_cursor.y, _rotated) == OK:
			_message = "Placed %s." % _item()
			_save()
		else:
			_message = "Cannot place %s there." \
				% _item()
	elif event is InputEventKey and event.pressed \
			and not event.echo:
		match event.physical_keycode:
			KEY_LEFT:
				_cursor.x = maxi(0, _cursor.x - 1)
			KEY_RIGHT:
				_cursor.x = mini(Housing.ROOM_W - 1,
					_cursor.x + 1)
			KEY_UP:
				_cursor.y = maxi(0, _cursor.y - 1)
			KEY_DOWN:
				_cursor.y = mini(Housing.ROOM_H - 1,
					_cursor.y + 1)
			KEY_T:
				_rotated = not _rotated
			KEY_X:
				var gone: String = _house.remove_at(
					_cursor.x, _cursor.y)
				_message = "Removed %s." % gone \
					if gone != "" else "Nothing there."
				if gone != "":
					_save()
			KEY_B:
				if _house.buy(_item()) == OK:
					_message = "Bought %s." % _item()
					_save()
				else:
					_message = "Cannot buy %s." \
						% _item()
			KEY_S:
				if _house.sell(_item()) == OK:
					_message = "Sold %s." % _item()
					_save()
				else:
					_message = "None to sell."
			KEY_R:
				_house.reset()
				_message = "House reset."
				_save()
			_:
				var n = event.physical_keycode \
					- KEY_1
				if n >= 0 and n < Housing \
						.ITEM_ORDER.size():
					_selected = n
	_refresh()
