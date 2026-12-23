extends Node2D
## Pet demo — PROTOTYPE, NOT SHIPPED.
## Space strokes the pet, 1-4 select food, F feeds
## it, P plays with the favourite toy if owned
## (else the first owned toy), G grooms, T trains
## the next trick (or performs the best known),
## B buys the selected food, S toggles sleep/wake,
## V visits the vet, R resets. One real second is
## one game minute. Persists to user://pet.cfg.

const Pet := preload("res://pet.gd")
const SAVE_PATH := "user://pet.cfg"
const COLORS := {
	"cat": Color(0.85, 0.6, 0.35),
	"dog": Color(0.6, 0.45, 0.3),
	"rabbit": Color(0.8, 0.8, 0.85),
}
const BARS := ["satiety", "happiness",
	"cleanliness", "energy", "health"]

var _pet = Pet.new()
var _selected = 0
var _message = ""
var _save_timer = 0.0


func _ready() -> void:
	_pet.load_pet(SAVE_PATH)
	_refresh()


func _food() -> String:
	return Pet.FOOD_ORDER[_selected]


func _save() -> void:
	_pet.save_pet(SAVE_PATH)


func _refresh() -> void:
	$Message.text = _message
	$Status.text = "%s the %s  day %d  %s" \
		% [_pet.pet_name(), _pet.species(),
			_pet.day(), _pet.mood()] \
		+ "  level %d (bond %d)  gold %d" \
		% [_pet.level(), _pet.bond_xp(),
			_pet.gold()] \
		+ "  food %s x%d  tricks %s" \
		% [_food(), _pet.owned(_food()),
			", ".join(PackedStringArray(
					_pet.tricks()))
				if not _pet.tricks().is_empty()
				else "none"]
	queue_redraw()


func _process(delta: float) -> void:
	# One real second = one game minute.
	_pet.advance(delta / 60.0)
	_save_timer += delta
	if _save_timer >= 5.0:
		_save_timer = 0.0
		_save()
	_refresh()


func _draw() -> void:
	var centre = Vector2(360, 330)
	var colour: Color = COLORS[_pet.species()]
	if _pet.is_sick():
		colour = colour.lerp(Color(0.4, 0.6, 0.4),
			0.5)
	draw_circle(centre, 110.0, colour)
	draw_circle(centre + Vector2(-70, -95), 34.0,
		colour)
	draw_circle(centre + Vector2(70, -95), 34.0,
		colour)
	var eye = Color(0.1, 0.1, 0.1)
	if _pet.is_sleeping() or _pet.is_fainted():
		draw_line(centre + Vector2(-55, -20),
			centre + Vector2(-25, -20), eye, 5.0)
		draw_line(centre + Vector2(25, -20),
			centre + Vector2(55, -20), eye, 5.0)
	else:
		draw_circle(centre + Vector2(-40, -20),
			11.0, eye)
		draw_circle(centre + Vector2(40, -20),
			11.0, eye)
	draw_arc(centre + Vector2(0, 25), 38.0, 0.15,
		PI - 0.15, 24, eye, 5.0)
	var values = [_pet.satiety(),
		_pet.happiness(), _pet.cleanliness(),
		_pet.energy(), _pet.health()]
	for i in BARS.size():
		var top = 150.0 + i * 62.0
		draw_string(ThemeDB.fallback_font,
			Vector2(620, top + 18), BARS[i],
			HORIZONTAL_ALIGNMENT_LEFT, -1, 18,
			Color.WHITE)
		draw_rect(Rect2(620, top + 26, 400, 20),
			Color(0.25, 0.25, 0.25))
		var fill: float = clampf(values[i], 0.0,
			100.0) / 100.0
		var bar_colour = Color(0.85, 0.3, 0.3)
		if values[i] >= 50.0:
			bar_colour = Color(0.35, 0.75, 0.4)
		elif values[i] >= 25.0:
			bar_colour = Color(0.85, 0.55, 0.25)
		draw_rect(Rect2(620, top + 26,
			400.0 * fill, 20), bar_colour)


func _play_toy() -> String:
	var favourite: String = \
		Pet.SPECIES[_pet.species()][5]
	if _pet.owned(favourite) > 0:
		return favourite
	for toy in Pet.TOY_ORDER:
		if _pet.owned(toy) > 0:
			return toy
	return favourite


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("pet_pet"):
		if _pet.stroke() == OK:
			_message = "%s purrs happily." \
				% _pet.pet_name()
			_save()
		else:
			_message = "%s cannot be stroked now." \
				% _pet.pet_name()
	elif event is InputEventKey and event.pressed \
			and not event.echo:
		match event.physical_keycode:
			KEY_F:
				if _pet.feed(_food()) == OK:
					_message = "Fed %s %s." % [
						_pet.pet_name(), _food()]
					_save()
				else:
					_message = "Cannot feed %s." \
						% _food()
			KEY_P:
				var toy = _play_toy()
				if _pet.play(toy) == OK:
					_message = "Played with %s." \
						% toy
					_save()
				else:
					_message = "Cannot play now."
			KEY_G:
				if _pet.groom() == OK:
					_message = "Groomed %s." \
						% _pet.pet_name()
					_save()
				else:
					_message = "No grooming needed."
			KEY_T:
				_message = "No trick available."
				var next_trick = ""
				for trick in Pet.TRICK_ORDER:
					if not _pet.knows(trick):
						next_trick = trick
						break
				if next_trick != "":
					if _pet.train(next_trick) == OK:
						_message = "Learned %s!" \
							% next_trick
						_save()
				elif _pet.perform_trick("jump") == OK:
					_message = "%s jumps!" \
						% _pet.pet_name()
					_save()
			KEY_B:
				if _pet.buy(_food()) == OK:
					_message = "Bought %s." % _food()
					_save()
				else:
					_message = "Cannot buy %s." \
						% _food()
			KEY_S:
				if _pet.is_sleeping():
					_pet.wake()
					_message = "%s wakes up." \
						% _pet.pet_name()
				elif _pet.sleep() == OK:
					_message = "%s sleeps." \
						% _pet.pet_name()
				else:
					_message = "Cannot sleep now."
				_save()
			KEY_V:
				if _pet.vet() == OK:
					_message = "The vet helped %s." \
						% _pet.pet_name()
					_save()
				else:
					_message = "No vet visit possible."
			KEY_R:
				_pet.reset()
				_message = "A new pet arrives."
				_save()
			_:
				var n = event.physical_keycode \
					- KEY_1
				if n >= 0 and n < Pet \
						.FOOD_ORDER.size():
					_selected = n
	_refresh()
