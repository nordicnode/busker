extends Node2D
## Cooking demo — PROTOTYPE, NOT SHIPPED.
## 1-6 start bread/salad/omelette/grilled fish/
## stew/pie on a free burner, Space collects the
## first ready dish, Q/W collect burner 1/2,
## E eats the best dish, S sells all dishes,
## B buys flour, R resets. The kitchen persists
## to user://cooking.cfg.

const Cooking := preload("res://cooking.gd")
const SAVE_PATH := "user://cooking.cfg"

var _kitchen = Cooking.new()
var _message := ""


func _ready() -> void:
	_kitchen.load_kitchen(SAVE_PATH)
	_kitchen.dish_ready.connect(_on_dish_ready)
	_kitchen.dish_burnt.connect(_on_dish_burnt)
	_refresh()


func _process(delta: float) -> void:
	var before := _burner_text()
	_kitchen.advance(delta)
	if _burner_text() != before:
		_save()
		_refresh()
	queue_redraw()


func _on_dish_ready(burner: int, recipe: String) -> void:
	_message = "%s ready on burner %d — collect it!" \
		% [recipe, burner + 1]
	_save()
	_refresh()


func _on_dish_burnt(burner: int, recipe: String) -> void:
	_message = "%s burnt on burner %d." \
		% [recipe, burner + 1]
	_save()
	_refresh()


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("collect_dish"):
		for i in Cooking.BURNERS:
			if _kitchen.burner_state(i) \
					in ["ready", "burnt"]:
				_collect(i)
				return
		_message = "Nothing ready to collect."
		_refresh()
		return
	if not event is InputEventKey \
			or not event.pressed or event.echo:
		return
	match event.physical_keycode:
		KEY_1, KEY_2, KEY_3, KEY_4, KEY_5, KEY_6:
			var recipe: String = Cooking.RECIPE_ORDER[
				event.physical_keycode - KEY_1]
			var burner := _kitchen.start_cooking(recipe)
			if burner < 0:
				_message = "Cannot cook %s." % recipe
			else:
				_message = "Cooking %s on burner %d." \
					% [recipe, burner + 1]
		KEY_Q:
			_collect(0)
			return
		KEY_W:
			_collect(1)
			return
		KEY_E:
			_eat_best()
		KEY_S:
			var gained := _kitchen.sell_all()
			_message = "Sold dishes for %d gold." \
				% gained if gained > 0 \
				else "No dishes to sell."
		KEY_B:
			_message = "Bought flour." if \
				_kitchen.buy_ingredient("flour") == OK \
				else "Cannot buy flour."
		KEY_R:
			_kitchen.reset()
			_message = "Kitchen reset."
		_:
			return
	_save()
	_refresh()


func _collect(burner: int) -> void:
	var key := _kitchen.collect(burner)
	_message = "Collected %s." % key if key != "" \
		else "Burner %d has nothing ready." \
		% (burner + 1)
	_save()
	_refresh()


func _eat_best() -> void:
	var best := ""
	for key in _kitchen.dish_keys():
		if _kitchen.dish_count(key) > 0 and \
				(best == "" or _kitchen.dish_satiety(key)
				> _kitchen.dish_satiety(best)):
			best = key
	if best == "":
		_message = "No dish to eat."
	elif _kitchen.eat(best) == OK:
		_message = "Ate %s." % best
	else:
		_message = "Too full to eat."


func _save() -> void:
	_kitchen.save_kitchen(SAVE_PATH)


func _burner_text() -> String:
	var parts: Array = []
	for i in Cooking.BURNERS:
		var state := _kitchen.burner_state(i)
		if state == "empty":
			parts.append("burner %d: empty" % (i + 1))
		else:
			parts.append("burner %d: %s %s %.0fs"
				% [i + 1, _kitchen.burner_recipe(i),
				state, _kitchen.burner_elapsed(i)])
	return " | ".join(parts)


func _refresh() -> void:
	$Message.text = _message
	var pantry: Array = []
	for ingredient in Cooking.INGREDIENT_ORDER:
		pantry.append("%s %d" % [ingredient,
			_kitchen.pantry(ingredient)])
	var dishes: Array = []
	for key in _kitchen.dish_keys():
		if _kitchen.dish_count(key) > 0:
			dishes.append("%s x%d" % [key,
				_kitchen.dish_count(key)])
	$Status.text = "gold %d | satiety %d | %s\n%s\n%s" \
		% [_kitchen.gold(), _kitchen.satiety(),
		_burner_text(), " ".join(pantry),
		"dishes: " + (" ".join(dishes)
			if dishes else "none")]


func _draw() -> void:
	for i in Cooking.BURNERS:
		var origin := Vector2(180 + i * 420, 300)
		var state := _kitchen.burner_state(i)
		var color := Color(0.35, 0.35, 0.38)
		if state == "cooking":
			color = Color(0.85, 0.55, 0.2)
		elif state == "ready":
			color = Color(0.35, 0.8, 0.4)
		elif state == "burnt":
			color = Color(0.15, 0.12, 0.12)
		draw_circle(origin, 80.0, color)
		draw_circle(origin, 58.0, Color(0.2, 0.2, 0.22))
		if state != "empty":
			var recipe := _kitchen.burner_recipe(i)
			var total: float = Cooking.RECIPES[recipe][0] \
				+ Cooking.BURN_AFTER
			var fraction := clampf(
				_kitchen.burner_elapsed(i) / total,
				0.0, 1.0)
			draw_rect(Rect2(origin + Vector2(-80, 100),
				Vector2(160, 14)),
				Color(0.25, 0.25, 0.28))
			draw_rect(Rect2(origin + Vector2(-80, 100),
				Vector2(160 * fraction, 14)), color)
