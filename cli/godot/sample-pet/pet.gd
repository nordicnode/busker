extends RefCounted
## Virtual-pet care logic — PROTOTYPE, NOT SHIPPED.
## Pure logic, no rendering, no autoload, no RNG:
## adopt a cat, dog or rabbit, then feed, play,
## groom, stroke and train it while satiety,
## happiness, cleanliness and energy decay over
## game hours. Sleeping restores energy; neglected
## needs damage health until the pet is sick (or
## fainted) and needs the vet. Bond XP from care
## raises level and unlocks tricks. Refused
## actions change and emit nothing. The whole pet
## persists via ConfigFile, whole-file validated.

signal fed(food: String, favourite: bool)
signal played(toy: String, favourite: bool)
signal groomed
signal stroked
signal trained(trick: String)
signal trick_performed(trick: String)
signal slept
signal woke
signal became_sick
signal recovered
signal fainted
signal bought(item: String, count: int)
signal vetted
signal level_up(level: int)
signal day_started(day: int, allowance: int)
signal state_changed

const START_GOLD := 60
const DAILY_ALLOWANCE := 20
const VET_COST := 30
const MAX_BUY := 99
const MAX_ADVANCE_HOURS := 24.0
const FULL_SATIETY := 95.0
const CLEAN_ENOUGH := 95.0
const SICK_BELOW := 40.0
const RECOVER_AT := 60.0
const LEVEL_XP := [0, 20, 50, 100, 180]
# species: [satiety, happiness, cleanliness,
#   energy decay multipliers, favourite food,
#   favourite toy]
const SPECIES := {
	"cat": [0.9, 1.0, 0.7, 1.1, "fish", "yarn"],
	"dog": [1.2, 1.2, 1.1, 1.0, "kibble", "ball"],
	"rabbit": [1.0, 0.8, 0.9, 0.8, "carrot",
		"tunnel"],
}
const SPECIES_ORDER := ["cat", "dog", "rabbit"]
# food: [price, satiety, happiness, cleanliness]
const FOODS := {
	"kibble": [5, 25.0, 2.0, 0.0],
	"fish": [8, 30.0, 4.0, 0.0],
	"carrot": [4, 20.0, 3.0, 0.0],
	"cake": [12, 15.0, 12.0, -5.0],
}
const FOOD_ORDER := ["kibble", "fish", "carrot",
	"cake"]
# toy: [price, happiness]
const TOYS := {
	"ball": [15, 12.0],
	"yarn": [10, 10.0],
	"feather": [12, 14.0],
	"tunnel": [25, 8.0],
}
const TOY_ORDER := ["ball", "yarn", "feather",
	"tunnel"]
# trick: [bond xp required, energy cost]
const TRICKS := {
	"sit": [0, 5.0],
	"spin": [20, 8.0],
	"jump": [50, 12.0],
}
const TRICK_ORDER := ["sit", "spin", "jump"]
const START_INVENTORY := {"kibble": 2, "fish": 1,
	"carrot": 1, "cake": 0, "ball": 1, "yarn": 1,
	"feather": 0, "tunnel": 0}

var _species = "cat"
var _name = "Mochi"
var _satiety = 70.0
var _happiness = 60.0
var _cleanliness = 70.0
var _energy = 80.0
var _health = 100.0
var _bond_xp = 0
var _gold = START_GOLD
var _age_hours = 0.0
var _sleeping = false
var _sick = false
var _fainted = false
var _inventory = {}
var _tricks: Array = []
var _fed_total = 0
var _played_total = 0
var _groomed_total = 0
var _trained_total = 0
var _vet_total = 0
var _bought_total = 0
var _spent_total = 0


func _init() -> void:
	reset()


func reset() -> void:
	_species = "cat"
	_name = "Mochi"
	_satiety = 70.0
	_happiness = 60.0
	_cleanliness = 70.0
	_energy = 80.0
	_health = 100.0
	_bond_xp = 0
	_gold = START_GOLD
	_age_hours = 0.0
	_sleeping = false
	_sick = false
	_fainted = false
	_inventory = START_INVENTORY.duplicate()
	_tricks = []
	_fed_total = 0
	_played_total = 0
	_groomed_total = 0
	_trained_total = 0
	_vet_total = 0
	_bought_total = 0
	_spent_total = 0


func species() -> String:
	return _species


func pet_name() -> String:
	return _name


func satiety() -> float:
	return _satiety


func happiness() -> float:
	return _happiness


func cleanliness() -> float:
	return _cleanliness


func energy() -> float:
	return _energy


func health() -> float:
	return _health


func bond_xp() -> int:
	return _bond_xp


func gold() -> int:
	return _gold


func age_hours() -> float:
	return _age_hours


func day() -> int:
	return int(_age_hours / 24.0) + 1


func is_sleeping() -> bool:
	return _sleeping


func is_sick() -> bool:
	return _sick


func is_fainted() -> bool:
	return _fainted


func owned(item: String) -> int:
	return int(_inventory.get(item, 0))


func tricks() -> Array:
	return _tricks.duplicate()


func knows(trick: String) -> bool:
	return _tricks.has(trick)


func fed_total() -> int:
	return _fed_total


func played_total() -> int:
	return _played_total


func groomed_total() -> int:
	return _groomed_total


func trained_total() -> int:
	return _trained_total


func vet_total() -> int:
	return _vet_total


func bought_total() -> int:
	return _bought_total


func spent_total() -> int:
	return _spent_total


func level() -> int:
	var result = 1
	for i in LEVEL_XP.size():
		if _bond_xp >= int(LEVEL_XP[i]):
			result = i + 1
	return result


func mood() -> String:
	if _fainted:
		return "fainted"
	if _sick:
		return "sick"
	if _sleeping:
		return "sleepy"
	var lowest = minf(minf(_satiety, _happiness),
		minf(_cleanliness, _energy))
	if lowest >= 70.0:
		return "delighted"
	if lowest >= 50.0:
		return "content"
	if lowest >= 30.0:
		return "grumpy"
	return "miserable"


static func price(item: String) -> int:
	if FOODS.has(item):
		return int(FOODS[item][0])
	if TOYS.has(item):
		return int(TOYS[item][0])
	return -1


static func valid_name(value: String) -> bool:
	var trimmed = value.strip_edges()
	return trimmed.length() >= 1 \
		and trimmed.length() <= 16 \
		and trimmed == value \
		and not value.contains("\n")


func _clamp_stats() -> void:
	_satiety = clampf(_satiety, 0.0, 100.0)
	_happiness = clampf(_happiness, 0.0, 100.0)
	_cleanliness = clampf(_cleanliness, 0.0, 100.0)
	_energy = clampf(_energy, 0.0, 100.0)
	_health = clampf(_health, 0.0, 100.0)


func _gain_bond(amount: int) -> void:
	var before = level()
	_bond_xp += amount
	if level() > before:
		level_up.emit(level())


func _awake_and_well() -> bool:
	return not _sleeping and not _fainted


func adopt(new_species: String,
		new_name: String) -> int:
	if not SPECIES.has(new_species):
		return ERR_INVALID_PARAMETER
	var trimmed = new_name.strip_edges()
	if not valid_name(trimmed):
		return ERR_INVALID_PARAMETER
	if _age_hours > 0.0 or _fed_total > 0 \
			or _played_total > 0 \
			or _groomed_total > 0 \
			or _trained_total > 0 \
			or _bond_xp > 0:
		return ERR_UNAVAILABLE
	_species = new_species
	_name = trimmed
	state_changed.emit()
	return OK


func buy(item: String, count: int = 1) -> int:
	if price(item) < 0 or count < 1 \
			or count > MAX_BUY:
		return ERR_INVALID_PARAMETER
	var cost = price(item) * count
	if cost > _gold:
		return ERR_UNAVAILABLE
	_gold -= cost
	_inventory[item] = owned(item) + count
	_bought_total += count
	_spent_total += cost
	bought.emit(item, count)
	state_changed.emit()
	return OK


func feed(food: String) -> int:
	if not FOODS.has(food):
		return ERR_INVALID_PARAMETER
	if not _awake_and_well() or owned(food) < 1 \
			or _satiety >= FULL_SATIETY:
		return ERR_UNAVAILABLE
	var data: Array = FOODS[food]
	var favourite: bool = \
		SPECIES[_species][4] == food
	_inventory[food] = owned(food) - 1
	_satiety += float(data[1])
	_happiness += (10.0 if favourite
		else float(data[2]))
	_cleanliness += float(data[3])
	_fed_total += 1
	_clamp_stats()
	_gain_bond(3 if favourite else 2)
	fed.emit(food, favourite)
	state_changed.emit()
	return OK


func play(toy: String) -> int:
	if not TOYS.has(toy):
		return ERR_INVALID_PARAMETER
	if not _awake_and_well() or owned(toy) < 1 \
			or _energy < 10.0:
		return ERR_UNAVAILABLE
	var favourite: bool = \
		SPECIES[_species][5] == toy
	_happiness += float(TOYS[toy][1]) \
		+ (6.0 if favourite else 0.0)
	_energy -= 10.0
	_satiety -= 5.0
	_cleanliness -= 5.0
	_played_total += 1
	_clamp_stats()
	_gain_bond(4 if favourite else 3)
	played.emit(toy, favourite)
	state_changed.emit()
	return OK


func groom() -> int:
	if not _awake_and_well() \
			or _cleanliness >= CLEAN_ENOUGH:
		return ERR_UNAVAILABLE
	_cleanliness += 30.0
	_happiness += 3.0
	_groomed_total += 1
	_clamp_stats()
	_gain_bond(2)
	groomed.emit()
	state_changed.emit()
	return OK


func stroke() -> int:
	if not _awake_and_well():
		return ERR_UNAVAILABLE
	_happiness += 2.0
	_clamp_stats()
	_gain_bond(1)
	stroked.emit()
	state_changed.emit()
	return OK


func train(trick: String) -> int:
	if not TRICKS.has(trick):
		return ERR_INVALID_PARAMETER
	var index = TRICK_ORDER.find(trick)
	if not _awake_and_well() or knows(trick) \
			or _bond_xp < int(TRICKS[trick][0]) \
			or _energy < float(TRICKS[trick][1]):
		return ERR_UNAVAILABLE
	if index > 0 and not knows(
			TRICK_ORDER[index - 1]):
		return ERR_UNAVAILABLE
	_energy -= float(TRICKS[trick][1])
	_happiness += 8.0
	_tricks.append(trick)
	_trained_total += 1
	_clamp_stats()
	_gain_bond(6)
	trained.emit(trick)
	state_changed.emit()
	return OK


func perform_trick(trick: String) -> int:
	if not TRICKS.has(trick):
		return ERR_INVALID_PARAMETER
	var cost = float(TRICKS[trick][1]) / 2.0
	if not _awake_and_well() or not knows(trick) \
			or _energy < cost:
		return ERR_UNAVAILABLE
	_energy -= cost
	_happiness += 5.0
	_clamp_stats()
	_gain_bond(2)
	trick_performed.emit(trick)
	state_changed.emit()
	return OK


func sleep() -> int:
	if _sleeping or _fainted:
		return ERR_UNAVAILABLE
	_sleeping = true
	slept.emit()
	state_changed.emit()
	return OK


func wake() -> int:
	if not _sleeping:
		return ERR_UNAVAILABLE
	_sleeping = false
	woke.emit()
	state_changed.emit()
	return OK


func vet() -> int:
	if not _sick and not _fainted \
			and _health >= RECOVER_AT:
		return ERR_UNAVAILABLE
	if _gold < VET_COST:
		return ERR_UNAVAILABLE
	_gold -= VET_COST
	_health = maxf(_health, RECOVER_AT)
	_satiety = maxf(_satiety, 40.0)
	_happiness = maxf(_happiness, 40.0)
	_cleanliness = maxf(_cleanliness, 40.0)
	_energy = maxf(_energy, 40.0)
	_sick = false
	_fainted = false
	_sleeping = false
	_vet_total += 1
	_clamp_stats()
	vetted.emit()
	state_changed.emit()
	return OK


func advance(hours: float) -> int:
	if not is_finite(hours) or hours <= 0.0 \
			or hours > MAX_ADVANCE_HOURS:
		return ERR_INVALID_PARAMETER
	var data: Array = SPECIES[_species]
	var remaining = hours
	while remaining > 0.0:
		var step = minf(1.0, remaining)
		remaining -= step
		var day_before = day()
		_age_hours += step
		var factor = (0.5 if _sleeping else 1.0)
		_satiety -= 4.0 * float(data[0]) \
			* factor * step
		_happiness -= 3.0 * float(data[1]) \
			* factor * step
		_cleanliness -= 2.0 * float(data[2]) \
			* factor * step
		if _sleeping:
			_energy += 12.0 * step
		else:
			_energy -= 3.0 * float(data[3]) * step
		_clamp_stats()
		var lowest = minf(minf(_satiety,
			_happiness),
			minf(_cleanliness, _energy))
		if lowest < 20.0:
			_health -= 3.0 * step
		elif lowest > 60.0:
			_health += 2.0 * step
		_clamp_stats()
		if day() > day_before:
			var allowance = DAILY_ALLOWANCE \
				* (day() - day_before)
			_gold += allowance
			day_started.emit(day(), allowance)
		if _health <= 0.0 and not _fainted:
			_fainted = true
			_sleeping = false
			_sick = true
			fainted.emit()
		elif _health < SICK_BELOW and not _sick:
			_sick = true
			became_sick.emit()
		elif _sick and not _fainted \
				and _health >= RECOVER_AT:
			_sick = false
			recovered.emit()
	state_changed.emit()
	return OK


func save_pet(path: String) -> int:
	var cfg = ConfigFile.new()
	cfg.set_value("pet", "species", _species)
	cfg.set_value("pet", "name", _name)
	cfg.set_value("pet", "satiety", _satiety)
	cfg.set_value("pet", "happiness", _happiness)
	cfg.set_value("pet", "cleanliness",
		_cleanliness)
	cfg.set_value("pet", "energy", _energy)
	cfg.set_value("pet", "health", _health)
	cfg.set_value("pet", "bond_xp", _bond_xp)
	cfg.set_value("pet", "gold", _gold)
	cfg.set_value("pet", "age_hours", _age_hours)
	cfg.set_value("pet", "sleeping", _sleeping)
	cfg.set_value("pet", "sick", _sick)
	cfg.set_value("pet", "fainted", _fainted)
	cfg.set_value("pet", "inventory",
		_inventory.duplicate())
	cfg.set_value("pet", "tricks", tricks())
	cfg.set_value("pet", "fed_total", _fed_total)
	cfg.set_value("pet", "played_total",
		_played_total)
	cfg.set_value("pet", "groomed_total",
		_groomed_total)
	cfg.set_value("pet", "trained_total",
		_trained_total)
	cfg.set_value("pet", "vet_total", _vet_total)
	cfg.set_value("pet", "bought_total",
		_bought_total)
	cfg.set_value("pet", "spent_total",
		_spent_total)
	return cfg.save(path)


func _stat_ok(value) -> bool:
	return (typeof(value) == TYPE_FLOAT \
		or typeof(value) == TYPE_INT) \
		and is_finite(float(value)) \
		and float(value) >= 0.0 \
		and float(value) <= 100.0


func load_pet(path: String) -> int:
	var cfg = ConfigFile.new()
	var err = cfg.load(path)
	if err == ERR_FILE_NOT_FOUND:
		return ERR_FILE_NOT_FOUND
	if err != OK:
		return ERR_INVALID_DATA
	var species_v = cfg.get_value("pet",
		"species", null)
	var name_v = cfg.get_value("pet", "name", null)
	var stats = {}
	for key in ["satiety", "happiness",
			"cleanliness", "energy", "health"]:
		stats[key] = cfg.get_value("pet", key, null)
		if not _stat_ok(stats[key]):
			return ERR_INVALID_DATA
	var bond_v = cfg.get_value("pet", "bond_xp",
		null)
	var gold_v = cfg.get_value("pet", "gold", null)
	var age_v = cfg.get_value("pet", "age_hours",
		null)
	var sleeping_v = cfg.get_value("pet",
		"sleeping", null)
	var sick_v = cfg.get_value("pet", "sick", null)
	var fainted_v = cfg.get_value("pet",
		"fainted", null)
	var inv_v = cfg.get_value("pet", "inventory",
		null)
	var tricks_v = cfg.get_value("pet", "tricks",
		null)
	var totals = {}
	for key in ["fed_total", "played_total",
			"groomed_total", "trained_total",
			"vet_total", "bought_total",
			"spent_total"]:
		totals[key] = cfg.get_value("pet", key,
			null)
		if typeof(totals[key]) != TYPE_INT \
				or totals[key] < 0:
			return ERR_INVALID_DATA
	if typeof(species_v) != TYPE_STRING \
			or not SPECIES.has(species_v):
		return ERR_INVALID_DATA
	if typeof(name_v) != TYPE_STRING \
			or not valid_name(name_v):
		return ERR_INVALID_DATA
	if typeof(bond_v) != TYPE_INT or bond_v < 0:
		return ERR_INVALID_DATA
	if typeof(gold_v) != TYPE_INT or gold_v < 0:
		return ERR_INVALID_DATA
	if (typeof(age_v) != TYPE_FLOAT \
			and typeof(age_v) != TYPE_INT) \
			or not is_finite(float(age_v)) \
			or float(age_v) < 0.0:
		return ERR_INVALID_DATA
	if typeof(sleeping_v) != TYPE_BOOL \
			or typeof(sick_v) != TYPE_BOOL \
			or typeof(fainted_v) != TYPE_BOOL:
		return ERR_INVALID_DATA
	var health_f = float(stats["health"])
	if fainted_v != (health_f <= 0.0):
		return ERR_INVALID_DATA
	if health_f < SICK_BELOW and not sick_v:
		return ERR_INVALID_DATA
	if health_f >= RECOVER_AT and sick_v:
		return ERR_INVALID_DATA
	if fainted_v and sleeping_v:
		return ERR_INVALID_DATA
	if typeof(inv_v) != TYPE_DICTIONARY \
			or inv_v.size() \
				!= START_INVENTORY.size():
		return ERR_INVALID_DATA
	for item in START_INVENTORY:
		if not inv_v.has(item) \
				or typeof(inv_v[item]) != TYPE_INT \
				or inv_v[item] < 0:
			return ERR_INVALID_DATA
	if typeof(tricks_v) != TYPE_ARRAY \
			or tricks_v.size() > TRICK_ORDER.size():
		return ERR_INVALID_DATA
	for i in tricks_v.size():
		if typeof(tricks_v[i]) != TYPE_STRING \
				or tricks_v[i] != TRICK_ORDER[i]:
			return ERR_INVALID_DATA
		if bond_v < int(TRICKS[tricks_v[i]][0]):
			return ERR_INVALID_DATA
	if totals["trained_total"] != tricks_v.size():
		return ERR_INVALID_DATA
	_species = species_v
	_name = name_v
	_satiety = float(stats["satiety"])
	_happiness = float(stats["happiness"])
	_cleanliness = float(stats["cleanliness"])
	_energy = float(stats["energy"])
	_health = health_f
	_bond_xp = bond_v
	_gold = gold_v
	_age_hours = float(age_v)
	_sleeping = sleeping_v
	_sick = sick_v
	_fainted = fainted_v
	_inventory = inv_v.duplicate()
	_tricks = tricks_v.duplicate()
	_fed_total = totals["fed_total"]
	_played_total = totals["played_total"]
	_groomed_total = totals["groomed_total"]
	_trained_total = totals["trained_total"]
	_vet_total = totals["vet_total"]
	_bought_total = totals["bought_total"]
	_spent_total = totals["spent_total"]
	state_changed.emit()
	return OK
