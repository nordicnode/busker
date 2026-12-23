extends RefCounted
## Cooking logic — PROTOTYPE, NOT SHIPPED.
## Pure logic, no rendering, no autoload, no RNG:
## six recipes as data, a pantry of ingredients,
## two burners. Starting a dish consumes its
## ingredients atomically. A dish becomes ready
## after its cook time; collecting within the
## perfect window (3 s) makes a perfect dish
## worth double, collecting before the burn time
## (ready + 15 s) makes a normal dish, and a
## dish left past that burns. Dishes can be eaten
## for satiety or sold for gold; ingredients can
## be bought. Refused actions change and emit
## nothing. The whole kitchen persists via
## ConfigFile, whole-file validated.

signal cooking_started(burner: int, recipe: String)
signal dish_ready(burner: int, recipe: String)
signal dish_burnt(burner: int, recipe: String)
signal dish_collected(burner: int, key: String,
		quality: String)
signal state_changed

const BURNERS := 2
const PERFECT_WINDOW := 3.0
const BURN_AFTER := 15.0
const START_GOLD := 100
const START_SATIETY := 50
const MAX_SATIETY := 100
const STATES := ["empty", "cooking", "ready",
	"burnt"]
# recipe: [cook_seconds, sell_value, satiety,
# ingredients as {name: count}]
const RECIPES := {
	"bread": [10.0, 12, 20, {"flour": 2}],
	"salad": [5.0, 15, 15,
		{"tomato": 1, "carrot": 1}],
	"omelette": [8.0, 18, 25,
		{"egg": 2, "milk": 1}],
	"grilled_fish": [15.0, 35, 40,
		{"fish": 1, "herb": 1}],
	"stew": [25.0, 45, 55,
		{"carrot": 2, "potato": 2, "meat": 1}],
	"pie": [30.0, 60, 50,
		{"flour": 2, "pumpkin": 1, "egg": 1}],
}
const RECIPE_ORDER := ["bread", "salad", "omelette",
	"grilled_fish", "stew", "pie"]
const PRICES := {"flour": 3, "egg": 4, "milk": 5,
	"tomato": 4, "carrot": 3, "potato": 3,
	"meat": 12, "pumpkin": 10, "fish": 9,
	"herb": 2}
const INGREDIENT_ORDER := ["flour", "egg", "milk",
	"tomato", "carrot", "potato", "meat",
	"pumpkin", "fish", "herb"]
const START_PANTRY := {"flour": 6, "egg": 4,
	"milk": 2, "tomato": 2, "carrot": 4,
	"potato": 4, "meat": 1, "pumpkin": 1,
	"fish": 1, "herb": 2}
const BURNT_KEY := "burnt_food"
const BURNT_VALUE := 1
const BURNT_SATIETY := 2

var _gold := START_GOLD
var _satiety := START_SATIETY
var _pantry := {}
var _dishes := {}
var _burners: Array = []
var _cooked_total := 0
var _perfect_total := 0
var _burnt_total := 0
var _eaten_total := 0
var _total_earned := 0


func _init() -> void:
	reset()


func reset() -> void:
	_gold = START_GOLD
	_satiety = START_SATIETY
	_pantry = START_PANTRY.duplicate()
	_dishes = {}
	_burners = []
	for i in BURNERS:
		_burners.append(_empty_burner())
	_cooked_total = 0
	_perfect_total = 0
	_burnt_total = 0
	_eaten_total = 0
	_total_earned = 0


func _empty_burner() -> Dictionary:
	return {"state": "empty", "recipe": "",
		"elapsed": 0.0}


func gold() -> int:
	return _gold


func satiety() -> int:
	return _satiety


func pantry(ingredient: String) -> int:
	return int(_pantry.get(ingredient, 0))


func dish_count(key: String) -> int:
	return int(_dishes.get(key, 0))


func burner_state(burner: int) -> String:
	if burner < 0 or burner >= BURNERS:
		return ""
	return _burners[burner]["state"]


func burner_recipe(burner: int) -> String:
	if burner < 0 or burner >= BURNERS:
		return ""
	return _burners[burner]["recipe"]


func burner_elapsed(burner: int) -> float:
	if burner < 0 or burner >= BURNERS:
		return -1.0
	return _burners[burner]["elapsed"]


func cooked_total() -> int:
	return _cooked_total


func perfect_total() -> int:
	return _perfect_total


func burnt_total() -> int:
	return _burnt_total


func eaten_total() -> int:
	return _eaten_total


func total_earned() -> int:
	return _total_earned


func can_cook(recipe: String) -> bool:
	if not RECIPES.has(recipe):
		return false
	for ingredient in RECIPES[recipe][3]:
		if pantry(ingredient) \
				< RECIPES[recipe][3][ingredient]:
			return false
	return true


func free_burner() -> int:
	for i in BURNERS:
		if _burners[i]["state"] == "empty":
			return i
	return -1


## Returns the burner index, or -1 when refused
## (unknown recipe, missing ingredients, or both
## burners busy). Refusals change and emit
## nothing; ingredients are consumed atomically.
func start_cooking(recipe: String) -> int:
	if not RECIPES.has(recipe):
		return -1
	if not can_cook(recipe):
		return -1
	var burner := free_burner()
	if burner < 0:
		return -1
	for ingredient in RECIPES[recipe][3]:
		_pantry[ingredient] = pantry(ingredient) \
			- RECIPES[recipe][3][ingredient]
	_burners[burner] = {"state": "cooking",
		"recipe": recipe, "elapsed": 0.0}
	cooking_started.emit(burner, recipe)
	state_changed.emit()
	return burner


func _ready_at(recipe: String) -> float:
	return RECIPES[recipe][0]


func _burn_at(recipe: String) -> float:
	return RECIPES[recipe][0] + BURN_AFTER


## Advance every burner. Ready and burnt events
## fire in chronological order (ties by burner
## index), once each. Elapsed is capped at the
## burn time so a burnt dish stops ageing.
func advance(delta: float) -> int:
	if not is_finite(delta) or delta < 0.0:
		return ERR_INVALID_PARAMETER
	var remaining := delta
	while remaining > 0.0:
		var next_in := remaining
		var found := false
		for i in BURNERS:
			var b = _burners[i]
			if b["state"] == "cooking":
				next_in = minf(next_in,
					_ready_at(b["recipe"])
					- b["elapsed"])
				found = true
			elif b["state"] == "ready":
				next_in = minf(next_in,
					_burn_at(b["recipe"])
					- b["elapsed"])
				found = true
		if not found:
			break
		for i in BURNERS:
			var b = _burners[i]
			if b["state"] in ["cooking", "ready"]:
				b["elapsed"] = minf(
					b["elapsed"] + next_in,
					_burn_at(b["recipe"]))
		remaining -= next_in
		for i in BURNERS:
			var b = _burners[i]
			if b["state"] == "cooking" and \
					b["elapsed"] >= \
					_ready_at(b["recipe"]):
				b["state"] = "ready"
				dish_ready.emit(i, b["recipe"])
				state_changed.emit()
			elif b["state"] == "ready" and \
					b["elapsed"] >= \
					_burn_at(b["recipe"]):
				b["state"] = "burnt"
				_burnt_total += 1
				dish_burnt.emit(i, b["recipe"])
				state_changed.emit()
		if next_in <= 0.0:
			break
	return OK


## Collect a ready or burnt dish. Returns the
## dish key ("pie", "pie:perfect" or
## "burnt_food"), or "" when refused.
func collect(burner: int) -> String:
	if burner < 0 or burner >= BURNERS:
		return ""
	var b = _burners[burner]
	if b["state"] not in ["ready", "burnt"]:
		return ""
	var recipe: String = b["recipe"]
	var key := recipe
	var quality := "normal"
	if b["state"] == "burnt":
		key = BURNT_KEY
		quality = "burnt"
	elif b["elapsed"] <= _ready_at(recipe) \
			+ PERFECT_WINDOW:
		key = recipe + ":perfect"
		quality = "perfect"
		_perfect_total += 1
	_dishes[key] = dish_count(key) + 1
	_cooked_total += 1
	_burners[burner] = _empty_burner()
	dish_collected.emit(burner, key, quality)
	state_changed.emit()
	return key


## Discard a cooking dish; ingredients are lost.
## Ready or burnt dishes must be collected.
func cancel(burner: int) -> int:
	if burner < 0 or burner >= BURNERS:
		return ERR_INVALID_PARAMETER
	if _burners[burner]["state"] != "cooking":
		return ERR_UNAVAILABLE
	_burners[burner] = _empty_burner()
	state_changed.emit()
	return OK


func dish_value(key: String) -> int:
	if key == BURNT_KEY:
		return BURNT_VALUE
	if key.ends_with(":perfect"):
		var recipe := key.trim_suffix(":perfect")
		if RECIPES.has(recipe):
			return RECIPES[recipe][1] * 2
		return -1
	if RECIPES.has(key):
		return RECIPES[key][1]
	return -1


func dish_satiety(key: String) -> int:
	if key == BURNT_KEY:
		return BURNT_SATIETY
	if key.ends_with(":perfect"):
		var recipe := key.trim_suffix(":perfect")
		if RECIPES.has(recipe):
			return RECIPES[recipe][2] * 3 / 2
		return -1
	if RECIPES.has(key):
		return RECIPES[key][2]
	return -1


func eat(key: String) -> int:
	if dish_value(key) < 0:
		return ERR_INVALID_PARAMETER
	if dish_count(key) <= 0:
		return ERR_UNAVAILABLE
	if _satiety >= MAX_SATIETY:
		return ERR_UNAVAILABLE
	_dishes[key] = dish_count(key) - 1
	_satiety = mini(MAX_SATIETY,
		_satiety + dish_satiety(key))
	_eaten_total += 1
	state_changed.emit()
	return OK


func sell_dish(key: String) -> int:
	if dish_value(key) < 0:
		return ERR_INVALID_PARAMETER
	if dish_count(key) <= 0:
		return ERR_UNAVAILABLE
	_dishes[key] = dish_count(key) - 1
	_gold += dish_value(key)
	_total_earned += dish_value(key)
	state_changed.emit()
	return OK


## Returns gold gained, or -1 with nothing to sell.
func sell_all() -> int:
	var gained := 0
	for key in _dishes:
		gained += dish_count(key) * dish_value(key)
	if gained <= 0:
		return -1
	_dishes = {}
	_gold += gained
	_total_earned += gained
	state_changed.emit()
	return gained


func buy_ingredient(ingredient: String,
		count: int = 1) -> int:
	if not PRICES.has(ingredient) \
			or count < 1 or count > 99:
		return ERR_INVALID_PARAMETER
	var cost: int = PRICES[ingredient] * count
	if _gold < cost:
		return ERR_UNAVAILABLE
	_gold -= cost
	_pantry[ingredient] = pantry(ingredient) + count
	state_changed.emit()
	return OK


func dish_keys() -> Array:
	var keys: Array = []
	for recipe in RECIPE_ORDER:
		keys.append(recipe)
		keys.append(recipe + ":perfect")
	keys.append(BURNT_KEY)
	return keys


func save_kitchen(path: String) -> int:
	var cfg := ConfigFile.new()
	cfg.set_value("kitchen", "gold", _gold)
	cfg.set_value("kitchen", "satiety", _satiety)
	cfg.set_value("kitchen", "cooked_total",
		_cooked_total)
	cfg.set_value("kitchen", "perfect_total",
		_perfect_total)
	cfg.set_value("kitchen", "burnt_total",
		_burnt_total)
	cfg.set_value("kitchen", "eaten_total",
		_eaten_total)
	cfg.set_value("kitchen", "total_earned",
		_total_earned)
	for ingredient in INGREDIENT_ORDER:
		cfg.set_value("pantry", ingredient,
			pantry(ingredient))
	for key in dish_keys():
		cfg.set_value("dishes", key, dish_count(key))
	var states: Array = []
	var recipes: Array = []
	var elapsed: Array = []
	for b in _burners:
		states.append(b["state"])
		recipes.append(b["recipe"])
		elapsed.append(b["elapsed"])
	cfg.set_value("burners", "states", states)
	cfg.set_value("burners", "recipes", recipes)
	cfg.set_value("burners", "elapsed", elapsed)
	return cfg.save(path)


func load_kitchen(path: String) -> int:
	var cfg := ConfigFile.new()
	var err := cfg.load(path)
	if err == ERR_FILE_NOT_FOUND:
		return ERR_FILE_NOT_FOUND
	if err != OK:
		return ERR_INVALID_DATA
	# Whole-file validation; nothing changes unless
	# every value is present, typed and consistent.
	var expected := {
		"kitchen": ["gold", "satiety",
			"cooked_total", "perfect_total",
			"burnt_total", "eaten_total",
			"total_earned"],
		"pantry": INGREDIENT_ORDER,
		"dishes": dish_keys(),
		"burners": ["states", "recipes", "elapsed"],
	}
	for section in cfg.get_sections():
		if section not in expected:
			return ERR_INVALID_DATA
	for section in expected:
		if not cfg.has_section(section):
			return ERR_INVALID_DATA
		var keys := cfg.get_section_keys(section)
		if keys.size() != expected[section].size():
			return ERR_INVALID_DATA
		for key in keys:
			if key not in expected[section]:
				return ERR_INVALID_DATA
	var numbers := {}
	for key in expected["kitchen"]:
		var value = cfg.get_value("kitchen", key)
		if typeof(value) != TYPE_INT or value < 0:
			return ERR_INVALID_DATA
		numbers[key] = value
	if numbers["satiety"] > MAX_SATIETY:
		return ERR_INVALID_DATA
	if numbers["perfect_total"] \
			> numbers["cooked_total"]:
		return ERR_INVALID_DATA
	var new_pantry := {}
	for ingredient in INGREDIENT_ORDER:
		var value = cfg.get_value("pantry",
			ingredient)
		if typeof(value) != TYPE_INT or value < 0:
			return ERR_INVALID_DATA
		new_pantry[ingredient] = value
	var new_dishes := {}
	for key in dish_keys():
		var value = cfg.get_value("dishes", key)
		if typeof(value) != TYPE_INT or value < 0:
			return ERR_INVALID_DATA
		if value > 0:
			new_dishes[key] = value
	var states = cfg.get_value("burners", "states")
	var recipes = cfg.get_value("burners", "recipes")
	var elapsed = cfg.get_value("burners", "elapsed")
	if typeof(states) != TYPE_ARRAY \
			or typeof(recipes) != TYPE_ARRAY \
			or typeof(elapsed) != TYPE_ARRAY:
		return ERR_INVALID_DATA
	if states.size() != BURNERS \
			or recipes.size() != BURNERS \
			or elapsed.size() != BURNERS:
		return ERR_INVALID_DATA
	var new_burners: Array = []
	for i in BURNERS:
		var state = states[i]
		var recipe = recipes[i]
		var time = elapsed[i]
		if typeof(state) != TYPE_STRING \
				or state not in STATES \
				or typeof(recipe) != TYPE_STRING \
				or typeof(time) not in \
				[TYPE_INT, TYPE_FLOAT] \
				or not is_finite(float(time)) \
				or float(time) < 0.0:
			return ERR_INVALID_DATA
		var t := float(time)
		if state == "empty":
			if recipe != "" or t != 0.0:
				return ERR_INVALID_DATA
		else:
			if not RECIPES.has(recipe):
				return ERR_INVALID_DATA
			if state == "cooking" and \
					t >= _ready_at(recipe):
				return ERR_INVALID_DATA
			if state == "ready" and \
					(t < _ready_at(recipe) or \
					t >= _burn_at(recipe)):
				return ERR_INVALID_DATA
			if state == "burnt" and \
					t != _burn_at(recipe):
				return ERR_INVALID_DATA
		new_burners.append({"state": state,
			"recipe": recipe, "elapsed": t})
	_gold = numbers["gold"]
	_satiety = numbers["satiety"]
	_cooked_total = numbers["cooked_total"]
	_perfect_total = numbers["perfect_total"]
	_burnt_total = numbers["burnt_total"]
	_eaten_total = numbers["eaten_total"]
	_total_earned = numbers["total_earned"]
	_pantry = new_pantry
	_dishes = new_dishes
	_burners = new_burners
	state_changed.emit()
	return OK
