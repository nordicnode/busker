extends RefCounted
## Weighted loot tables + pity — PROTOTYPE,
## NOT SHIPPED. Pure logic, no rendering, no
## autoload: rarity tiers and weighted entries
## are data, randomness is an own 32-bit LCG
## (state = state * 1664525 + 1013904223,
## masked to 32 bits; never engine RNG), so a
## seed reproduces an exact drop sequence.
## Pity guarantees a legendary by roll 50 since
## the last legendary. Duplicate protection
## (on by default) excludes owned unique items
## from the pool; consumables always drop.
## Every roll draws twice (item, then count),
## even for fixed counts, keeping sequences
## stable. Refused rolls advance nothing.
## Pity/rolls/RNG state/owned persist via
## ConfigFile, whole-file validated.

signal rolled(result: Dictionary)
signal pity_triggered(item_id: String)
signal table_changed

const PITY_LIMIT := 50
const MAX_ROLL_MANY := 20
const TIERS := ["common", "uncommon", "rare",
	"epic", "legendary"]
const TOP_TIER := "legendary"
const DEFAULT_TABLE := [
	{"id": "rusty_sword", "title": "Rusty Sword",
		"tier": "common", "weight": 30,
		"count_min": 1, "count_max": 1,
		"unique": true},
	{"id": "wooden_shield",
		"title": "Wooden Shield",
		"tier": "common", "weight": 30,
		"count_min": 1, "count_max": 1,
		"unique": true},
	{"id": "health_potion",
		"title": "Health Potion",
		"tier": "common", "weight": 40,
		"count_min": 1, "count_max": 3,
		"unique": false},
	{"id": "iron_sword", "title": "Iron Sword",
		"tier": "uncommon", "weight": 20,
		"count_min": 1, "count_max": 1,
		"unique": true},
	{"id": "chainmail", "title": "Chainmail",
		"tier": "uncommon", "weight": 20,
		"count_min": 1, "count_max": 1,
		"unique": true},
	{"id": "mana_potion", "title": "Mana Potion",
		"tier": "uncommon", "weight": 20,
		"count_min": 1, "count_max": 3,
		"unique": false},
	{"id": "flame_blade", "title": "Flame Blade",
		"tier": "rare", "weight": 10,
		"count_min": 1, "count_max": 1,
		"unique": true},
	{"id": "frost_bow", "title": "Frost Bow",
		"tier": "rare", "weight": 10,
		"count_min": 1, "count_max": 1,
		"unique": true},
	{"id": "dragon_armor",
		"title": "Dragon Armor",
		"tier": "epic", "weight": 4,
		"count_min": 1, "count_max": 1,
		"unique": true},
	{"id": "storm_staff", "title": "Storm Staff",
		"tier": "epic", "weight": 4,
		"count_min": 1, "count_max": 1,
		"unique": true},
	{"id": "excalibur", "title": "Excalibur",
		"tier": "legendary", "weight": 1,
		"count_min": 1, "count_max": 1,
		"unique": true},
	{"id": "aegis", "title": "Aegis",
		"tier": "legendary", "weight": 1,
		"count_min": 1, "count_max": 1,
		"unique": true},
]

var _table: Array = []
var _rng_state: int = 1
var _pity: int = 0
var _total_rolls: int = 0
var _owned: Dictionary = {}
var _dup_protection: bool = true


func _init(seed_value: int = 1) -> void:
	_table = DEFAULT_TABLE.duplicate(true)
	_rng_state = seed_value & 0xFFFFFFFF


static func validate_entries(
		entries: Array) -> int:
	if entries.is_empty():
		return ERR_INVALID_DATA
	var seen: Dictionary = {}
	var has_top: bool = false
	for raw in entries:
		if typeof(raw) != TYPE_DICTIONARY:
			return ERR_INVALID_DATA
		var entry: Dictionary = raw
		var keys: Array = entry.keys()
		keys.sort()
		if keys != ["count_max", "count_min",
				"id", "tier", "title",
				"unique", "weight"]:
			return ERR_INVALID_DATA
		if typeof(entry["id"]) != TYPE_STRING \
				or String(entry["id"]).is_empty() \
				or seen.has(entry["id"]):
			return ERR_INVALID_DATA
		seen[entry["id"]] = true
		if typeof(entry["title"]) != TYPE_STRING \
				or String(entry["title"]) \
					.is_empty():
			return ERR_INVALID_DATA
		if not TIERS.has(entry["tier"]):
			return ERR_INVALID_DATA
		if String(entry["tier"]) == TOP_TIER:
			has_top = true
		if typeof(entry["weight"]) != TYPE_INT \
				or int(entry["weight"]) < 1:
			return ERR_INVALID_DATA
		if typeof(entry["count_min"]) \
				!= TYPE_INT \
				or typeof(entry["count_max"]) \
					!= TYPE_INT \
				or int(entry["count_min"]) < 1 \
				or int(entry["count_max"]) \
					< int(entry["count_min"]) \
				or int(entry["count_max"]) > 99:
			return ERR_INVALID_DATA
		if typeof(entry["unique"]) != TYPE_BOOL:
			return ERR_INVALID_DATA
	if not has_top:
		return ERR_INVALID_DATA
	return OK


func validate_table() -> int:
	return validate_entries(_table)


func entries() -> Array:
	return _table.duplicate(true)


func total_weight() -> int:
	var total: int = 0
	for raw in _table:
		var entry: Dictionary = raw
		total += int(entry["weight"])
	return total


func set_table(entries_value: Array) -> int:
	var err: int = validate_entries(
		entries_value)
	if err != OK:
		return err
	_table = entries_value.duplicate(true)
	# Owned ids the new table does not know
	# (or knows as consumable) are dropped.
	var kept: Dictionary = {}
	for raw in _table:
		var entry: Dictionary = raw
		if bool(entry["unique"]) \
				and _owned.has(entry["id"]):
			kept[entry["id"]] = true
	_owned = kept
	table_changed.emit()
	return OK


func restore_default_table() -> void:
	set_table(DEFAULT_TABLE.duplicate(true))


func set_seed(seed_value: int) -> int:
	if seed_value < 0 \
			or seed_value > 0xFFFFFFFF:
		return ERR_INVALID_PARAMETER
	_rng_state = seed_value
	return OK


func reset(seed_value: int = 1) -> int:
	var err: int = set_seed(seed_value)
	if err != OK:
		return err
	_pity = 0
	_total_rolls = 0
	_owned.clear()
	_dup_protection = true
	return OK


func rng_state() -> int:
	return _rng_state


func pity_counter() -> int:
	return _pity


func total_rolls() -> int:
	return _total_rolls


func duplicate_protection() -> bool:
	return _dup_protection


func set_duplicate_protection(on: bool) -> void:
	_dup_protection = on


func is_owned(item_id: String) -> bool:
	return _owned.has(item_id)


func owned_ids() -> Array:
	var ids: Array = _owned.keys()
	ids.sort()
	return ids


func mark_owned(item_id: String) -> int:
	for raw in _table:
		var entry: Dictionary = raw
		if String(entry["id"]) == item_id:
			if not bool(entry["unique"]):
				return ERR_INVALID_PARAMETER
			_owned[item_id] = true
			return OK
	return ERR_INVALID_PARAMETER


func _next_int(bound: int) -> int:
	_rng_state = int((_rng_state * 1664525
		+ 1013904223) & 0xFFFFFFFF)
	return _rng_state % bound


func _pool(top_only: bool) -> Array:
	var pool: Array = []
	for raw in _table:
		var entry: Dictionary = raw
		if top_only and String(entry["tier"]) \
				!= TOP_TIER:
			continue
		if _dup_protection \
				and bool(entry["unique"]) \
				and _owned.has(entry["id"]):
			continue
		pool.append(entry)
	return pool


func roll() -> Dictionary:
	var pool: Array = _pool(false)
	if pool.is_empty():
		return {"ok": false,
			"error": ERR_UNAVAILABLE,
			"item_id": "", "title": "",
			"tier": "", "count": 0,
			"pity_triggered": false,
			"roll_number": _total_rolls,
			"pity_counter": _pity}
	var triggered: bool = false
	if _pity + 1 >= PITY_LIMIT:
		var top_pool: Array = _pool(true)
		if not top_pool.is_empty():
			pool = top_pool
			triggered = true
	var total: int = 0
	for raw in pool:
		var entry: Dictionary = raw
		total += int(entry["weight"])
	var pick: int = _next_int(total)
	var chosen: Dictionary = pool[pool.size() - 1]
	var acc: int = 0
	for raw in pool:
		var entry2: Dictionary = raw
		acc += int(entry2["weight"])
		if pick < acc:
			chosen = entry2
			break
	var span: int = int(chosen["count_max"]) \
		- int(chosen["count_min"]) + 1
	var count: int = int(chosen["count_min"]) \
		+ _next_int(span)
	_total_rolls += 1
	if String(chosen["tier"]) == TOP_TIER:
		_pity = 0
	elif _pity + 1 >= PITY_LIMIT:
		# Pity was due but every legendary is
		# owned under duplicate protection:
		# stay due, retry the force next roll.
		_pity = PITY_LIMIT - 1
	else:
		_pity += 1
	if bool(chosen["unique"]):
		_owned[chosen["id"]] = true
	var result: Dictionary = {"ok": true,
		"error": OK,
		"item_id": String(chosen["id"]),
		"title": String(chosen["title"]),
		"tier": String(chosen["tier"]),
		"count": count,
		"pity_triggered": triggered,
		"roll_number": _total_rolls,
		"pity_counter": _pity}
	rolled.emit(result.duplicate())
	if triggered:
		pity_triggered.emit(
			String(chosen["id"]))
	return result


func roll_many(count: int) -> Array:
	if count < 1 or count > MAX_ROLL_MANY:
		return []
	var results: Array = []
	for i in count:
		var result: Dictionary = roll()
		if not bool(result["ok"]):
			break
		results.append(result)
	return results


func save_loot(path: String) -> int:
	var cfg := ConfigFile.new()
	cfg.set_value("loot", "pity", _pity)
	cfg.set_value("loot", "total_rolls",
		_total_rolls)
	cfg.set_value("loot", "rng_state",
		_rng_state)
	cfg.set_value("loot", "owned", owned_ids())
	cfg.set_value("loot", "dup_protection",
		_dup_protection)
	return cfg.save(path)


func load_loot(path: String) -> int:
	var cfg := ConfigFile.new()
	var err: int = cfg.load(path)
	if err != OK:
		return err
	if not cfg.has_section("loot"):
		return ERR_INVALID_DATA
	var keys: Array = cfg.get_section_keys("loot")
	keys.sort()
	if keys != ["dup_protection", "owned",
			"pity", "rng_state",
			"total_rolls"]:
		return ERR_INVALID_DATA
	var pity_value = cfg.get_value("loot", "pity")
	var rolls_value = cfg.get_value(
		"loot", "total_rolls")
	var rng_value = cfg.get_value(
		"loot", "rng_state")
	var owned_value = cfg.get_value(
		"loot", "owned")
	var dup_value = cfg.get_value(
		"loot", "dup_protection")
	if typeof(pity_value) != TYPE_INT \
			or typeof(rolls_value) != TYPE_INT \
			or typeof(rng_value) != TYPE_INT \
			or typeof(owned_value) != TYPE_ARRAY \
			or typeof(dup_value) != TYPE_BOOL:
		return ERR_INVALID_DATA
	if int(pity_value) < 0 \
			or int(pity_value) >= PITY_LIMIT \
			or int(rolls_value) < 0 \
			or int(rng_value) < 0 \
			or int(rng_value) > 0xFFFFFFFF:
		return ERR_INVALID_DATA
	var owned: Dictionary = {}
	for item_id in owned_value:
		if typeof(item_id) != TYPE_STRING \
				or owned.has(item_id):
			return ERR_INVALID_DATA
		var known: bool = false
		for raw in _table:
			var entry: Dictionary = raw
			if String(entry["id"]) \
					== String(item_id) \
					and bool(entry["unique"]):
				known = true
		if not known:
			return ERR_INVALID_DATA
		owned[item_id] = true
	_pity = int(pity_value)
	_total_rolls = int(rolls_value)
	_rng_state = int(rng_value)
	_owned = owned
	_dup_protection = bool(dup_value)
	return OK
