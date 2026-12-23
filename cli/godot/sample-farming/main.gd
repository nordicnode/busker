extends Node2D
## Farming demo — PROTOTYPE, NOT SHIPPED.
## Arrows move the plot cursor. T tills, 1-4 plant
## wheat/carrot/tomato/pumpkin (in season only),
## Space (`water_plot` InputMap = physical Space
## 32, deadzone 0.5) waters, H harvests, X clears
## a withered plot, Enter ends the day (Shift+Enter
## rains), B buys a wheat seed, S sells all
## produce, R resets. Farm persists to
## user://farming.cfg after every change.

const Farming := preload("res://farming.gd")
const SAVE_PATH := "user://farming.cfg"
const ORIGIN := Vector2(176, 140)
const CELL := Vector2(200, 130)
const GAP := 12.0
const CROP_KEYS := ["wheat", "carrot", "tomato",
	"pumpkin"]
const CROP_COLORS := {
	"wheat": Color(0.85, 0.7, 0.25),
	"carrot": Color(0.9, 0.45, 0.15),
	"tomato": Color(0.85, 0.2, 0.2),
	"pumpkin": Color(0.95, 0.55, 0.1),
}

var farm := Farming.new()
var cursor := 0
var message := "Till a plot (T), plant wheat (1), water (Space), end day (Enter)."

@onready var message_label: Label = $Message
@onready var status_label: Label = $Status


func _ready() -> void:
	farm.load_farm(SAVE_PATH)
	farm.crop_mature.connect(
		func(index: int, crop: String) -> void:
			message = "Plot %d: %s is mature — harvest (H)." \
				% [index + 1, crop])
	farm.crop_withered.connect(
		func(index: int, crop: String) -> void:
			message = "Plot %d: %s withered — clear (X)." \
				% [index + 1, crop])
	farm.harvested.connect(
		func(_index: int, crop: String,
				count: int) -> void:
			message = "Harvested %d %s. Sell with S." \
				% [count, crop])
	farm.day_advanced.connect(
		func(day: int, season: String) -> void:
			message = "Day %d, %s. Water growing crops." \
				% [day, season])
	_refresh()


func _save() -> void:
	farm.save_farm(SAVE_PATH)
	_refresh()


func _refresh() -> void:
	message_label.text = message
	status_label.text = "day %d %s  gold %d" \
		% [farm.day(), farm.season(), farm.gold()] \
		+ "  seeds w%d c%d t%d p%d" \
		% [farm.seeds("wheat"), farm.seeds("carrot"),
			farm.seeds("tomato"),
			farm.seeds("pumpkin")] \
		+ "  produce w%d c%d t%d p%d" \
		% [farm.produce("wheat"),
			farm.produce("carrot"),
			farm.produce("tomato"),
			farm.produce("pumpkin")] \
		+ "  plot %d %s %s" \
		% [cursor + 1, farm.plot_state(cursor),
			farm.plot_crop(cursor)]
	queue_redraw()


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("water_plot"):
		if farm.water(cursor) == OK:
			message = "Watered plot %d." % (cursor + 1)
		else:
			message = "Nothing to water there."
		_save()
		return
	if not (event is InputEventKey and event.pressed
			and not event.echo):
		return
	var key := (event as InputEventKey).physical_keycode
	var col := cursor % Farming.COLS
	var row := cursor / Farming.COLS
	match key:
		KEY_LEFT:
			col = maxi(0, col - 1)
		KEY_RIGHT:
			col = mini(Farming.COLS - 1, col + 1)
		KEY_UP:
			row = maxi(0, row - 1)
		KEY_DOWN:
			row = mini(Farming.ROWS - 1, row + 1)
		KEY_T:
			message = "Tilled." if farm.till(cursor) == OK \
				else "Cannot till that."
		KEY_1, KEY_2, KEY_3, KEY_4:
			var crop: String = CROP_KEYS[key - KEY_1]
			message = "Planted %s." % crop \
				if farm.plant(cursor, crop) == OK \
				else "Cannot plant %s (season, soil or seeds)." % crop
		KEY_H:
			if farm.harvest(cursor) != OK:
				message = "Nothing mature there."
		KEY_X:
			message = "Cleared." if farm.clear(cursor) == OK \
				else "Nothing withered there."
		KEY_ENTER, KEY_KP_ENTER:
			farm.advance_day(
				(event as InputEventKey).shift_pressed)
		KEY_B:
			message = "Bought a wheat seed." \
				if farm.buy_seed("wheat") == OK \
				else "Cannot afford a wheat seed."
		KEY_S:
			var gained := farm.sell_all()
			message = "Sold produce for %d gold." % gained \
				if gained > 0 else "No produce to sell."
		KEY_R:
			farm.reset()
			message = "Farm reset. Day 1, spring."
		_:
			return
	cursor = row * Farming.COLS + col
	_save()


func _draw() -> void:
	for index in Farming.PLOTS:
		var col := index % Farming.COLS
		var row := index / Farming.COLS
		var rect := Rect2(
			ORIGIN + Vector2(col, row) * (CELL
				+ Vector2(GAP, GAP)), CELL)
		var state := farm.plot_state(index)
		var fill := Color(0.25, 0.45, 0.2)
		match state:
			"tilled":
				fill = Color(0.4, 0.28, 0.16)
			"growing":
				fill = Color(0.3, 0.2, 0.12) \
					if farm.is_watered(index) \
					else Color(0.45, 0.33, 0.2)
			"mature":
				fill = Color(0.35, 0.25, 0.14)
			"withered":
				fill = Color(0.35, 0.3, 0.25)
		draw_rect(rect, fill, true)
		if state in ["growing", "mature", "withered"]:
			var crop := farm.plot_crop(index)
			var tint: Color = CROP_COLORS.get(crop,
				Color.WHITE)
			if state == "withered":
				tint = Color(0.45, 0.4, 0.35)
			var need := farm.grow_days(crop)
			var frac := 1.0 if state != "growing" \
				else float(farm.growth(index)) \
					/ float(maxi(1, need))
			for sprout in 5:
				var base := rect.position + Vector2(
					30 + sprout * 36, CELL.y - 24)
				var top := base - Vector2(0,
					24.0 + 56.0 * frac)
				draw_line(base, top,
					Color(0.3, 0.65, 0.3), 4.0)
				if state == "mature":
					draw_circle(top, 11, tint)
		draw_rect(rect,
			Color(1, 1, 1) if index == cursor
				else Color(0.1, 0.12, 0.08),
			false, 4.0 if index == cursor else 2.0)
