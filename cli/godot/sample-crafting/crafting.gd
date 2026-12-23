extends RefCounted
## Minimal crafting: items, recipes as data, atomic crafting.
## PROTOTYPE — NOT SHIPPED.
## craft() checks every ingredient before consuming any, so a
## refused craft changes no item count. Recipes chain: planks
## and iron ingots are ingredients for sword and shield. No
## recipe consumes its own output, so crafting cannot loop.
## All recipes are known from the start; no unlocks or timers.

signal changed
signal crafted(recipe_id: String, quantity: int, output_id: String, produced: int)

const ITEMS := {
	"wood": {"name": "Wood", "start": 6},
	"stone": {"name": "Stone", "start": 4},
	"iron_ore": {"name": "Iron Ore", "start": 4},
	"herb": {"name": "Herb", "start": 4},
	"water": {"name": "Water", "start": 2},
	"plank": {"name": "Plank", "start": 0},
	"campfire": {"name": "Campfire", "start": 0},
	"iron_ingot": {"name": "Iron Ingot", "start": 0},
	"sword": {"name": "Sword", "start": 0},
	"shield": {"name": "Shield", "start": 0},
	"potion": {"name": "Potion", "start": 0},
}
const RECIPES := {
	"plank": {"name": "Planks", "ingredients": {"wood": 2},
		"output": "plank", "yield": 2},
	"campfire": {"name": "Campfire",
		"ingredients": {"wood": 3, "stone": 2},
		"output": "campfire", "yield": 1},
	"iron_ingot": {"name": "Iron Ingot",
		"ingredients": {"iron_ore": 2, "wood": 1},
		"output": "iron_ingot", "yield": 1},
	"sword": {"name": "Sword",
		"ingredients": {"iron_ingot": 2, "plank": 1},
		"output": "sword", "yield": 1},
	"shield": {"name": "Shield",
		"ingredients": {"plank": 3, "iron_ingot": 1},
		"output": "shield", "yield": 1},
	"potion": {"name": "Potion",
		"ingredients": {"herb": 2, "water": 1},
		"output": "potion", "yield": 1},
}

var _items: Dictionary = {}


func _init() -> void:
	for item_id in ITEMS:
		_items[item_id] = ITEMS[item_id]["start"]


func is_known_item(item_id: String) -> bool:
	return ITEMS.has(item_id)


func is_known_recipe(recipe_id: String) -> bool:
	return RECIPES.has(recipe_id)


func item_ids() -> Array[String]:
	var ids: Array[String] = []
	for item_id in ITEMS:
		ids.append(item_id)
	return ids


func recipe_ids() -> Array[String]:
	var ids: Array[String] = []
	for recipe_id in RECIPES:
		ids.append(recipe_id)
	return ids


func count(item_id: String) -> int:
	return _items.get(item_id, -1)


func item_name(item_id: String) -> String:
	if not is_known_item(item_id):
		return ""
	return ITEMS[item_id]["name"]


func recipe_name(recipe_id: String) -> String:
	if not is_known_recipe(recipe_id):
		return ""
	return RECIPES[recipe_id]["name"]


func ingredients(recipe_id: String) -> Dictionary:
	if not is_known_recipe(recipe_id):
		return {}
	return RECIPES[recipe_id]["ingredients"].duplicate()


func output_id(recipe_id: String) -> String:
	if not is_known_recipe(recipe_id):
		return ""
	return RECIPES[recipe_id]["output"]


func yield_amount(recipe_id: String) -> int:
	if not is_known_recipe(recipe_id):
		return -1
	return RECIPES[recipe_id]["yield"]


## Amount of one ingredient needed for quantity crafts; -1 when
## the recipe, ingredient, or quantity is invalid.
func required(recipe_id: String, item_id: String, quantity: int = 1) -> int:
	if not is_known_recipe(recipe_id) or quantity <= 0:
		return -1
	var needs: Dictionary = RECIPES[recipe_id]["ingredients"]
	if not needs.has(item_id):
		return -1
	return int(needs[item_id]) * quantity


## Shortfall per ingredient for quantity crafts. Empty when the
## craft is possible, and also empty for an invalid recipe or
## quantity — check is_known_recipe()/can_craft() to tell apart.
func missing_ingredients(recipe_id: String, quantity: int = 1) -> Dictionary:
	var missing: Dictionary = {}
	if not is_known_recipe(recipe_id) or quantity <= 0:
		return missing
	for item_id in RECIPES[recipe_id]["ingredients"]:
		var shortfall := required(recipe_id, item_id, quantity) - count(item_id)
		if shortfall > 0:
			missing[item_id] = shortfall
	return missing


func max_craftable(recipe_id: String) -> int:
	if not is_known_recipe(recipe_id):
		return 0
	var best := -1
	for item_id in RECIPES[recipe_id]["ingredients"]:
		var possible := count(item_id) / required(recipe_id, item_id)
		if best < 0 or possible < best:
			best = possible
	return maxi(0, best)


func can_craft(recipe_id: String, quantity: int = 1) -> bool:
	return is_known_recipe(recipe_id) and quantity > 0 \
		and missing_ingredients(recipe_id, quantity).is_empty()


## Atomic: all ingredients are checked before any is consumed,
## and the output is added only after consumption succeeds.
func craft(recipe_id: String, quantity: int = 1) -> Error:
	if not is_known_recipe(recipe_id) or quantity <= 0:
		return ERR_INVALID_PARAMETER
	if not missing_ingredients(recipe_id, quantity).is_empty():
		return ERR_UNAVAILABLE
	for item_id in RECIPES[recipe_id]["ingredients"]:
		_items[item_id] -= required(recipe_id, item_id, quantity)
	var produced := yield_amount(recipe_id) * quantity
	_items[output_id(recipe_id)] += produced
	crafted.emit(recipe_id, quantity, output_id(recipe_id), produced)
	changed.emit()
	return OK


## Gathering/loot entry point; refuses unknown or non-positive.
func add_item(item_id: String, quantity: int = 1) -> Error:
	if not is_known_item(item_id) or quantity <= 0:
		return ERR_INVALID_PARAMETER
	_items[item_id] += quantity
	changed.emit()
	return OK


## Using/drinking entry point; never takes the count negative.
func consume_item(item_id: String, quantity: int = 1) -> Error:
	if not is_known_item(item_id) or quantity <= 0:
		return ERR_INVALID_PARAMETER
	if count(item_id) < quantity:
		return ERR_UNAVAILABLE
	_items[item_id] -= quantity
	changed.emit()
	return OK


func save(path: String = "user://crafting.cfg") -> Error:
	var cfg := ConfigFile.new()
	for item_id in ITEMS:
		cfg.set_value("items", item_id, _items[item_id])
	return cfg.save(path)


## Whole-file validation first: unknown sections/items, wrong
## types, or negative counts return ERR_INVALID_DATA and change
## nothing. Missing item entries default to 0.
func load(path: String = "user://crafting.cfg") -> Error:
	var cfg := ConfigFile.new()
	var err := cfg.load(path)
	if err == ERR_FILE_NOT_FOUND:
		return ERR_FILE_NOT_FOUND
	if err != OK:
		return ERR_INVALID_DATA
	for section in cfg.get_sections():
		if section != "items":
			return ERR_INVALID_DATA
		for key in cfg.get_section_keys(section):
			if not is_known_item(key):
				return ERR_INVALID_DATA
			var value: Variant = cfg.get_value(section, key)
			if typeof(value) != TYPE_INT or value < 0:
				return ERR_INVALID_DATA
	for item_id in ITEMS:
		_items[item_id] = cfg.get_value("items", item_id, 0)
	changed.emit()
	return OK
