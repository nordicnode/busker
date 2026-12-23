extends RefCounted
## Fishing logic — PROTOTYPE, NOT SHIPPED.
## Pure logic, no rendering, no autoload. Own 32-bit
## LCG (never engine RNG): same seed + same inputs =
## same fish everywhere. Flow: cast(power) -> waiting
## -> bite (0.9 s hook window) -> hook() -> reeling
## via advance(delta, reeling) -> caught / escaped.
## Reel while the fish is calm, ease off while it
## struggles: tension at 100 snaps the line, letting
## it run 15 m past the cast spools you out.

signal cast_done(distance_m: float, zone: String)
signal bite
signal hooked(quality: String)
signal missed
signal caught(species: String, weight_kg: float,
	value: int)
signal escaped(reason: String)
signal state_changed(state: String)

const HOOK_WINDOW := 0.9
const PERFECT_WINDOW := 0.25
const STRUGGLE_CYCLE := 3.0
const STRUGGLE_TIME := 1.2
const SPOOL_MARGIN := 15.0
const LAND_DISTANCE := 2.0
const DEFAULT_SEED := 101454

# Species as data, fixed order for weighted rolls.
const SPECIES := [
	{"id": "minnow", "min_kg": 0.05, "max_kg": 0.2,
		"strength": 0.6, "value": 2},
	{"id": "perch", "min_kg": 0.2, "max_kg": 0.8,
		"strength": 0.8, "value": 8},
	{"id": "trout", "min_kg": 0.4, "max_kg": 1.8,
		"strength": 1.0, "value": 18},
	{"id": "bass", "min_kg": 0.8, "max_kg": 3.5,
		"strength": 1.25, "value": 30},
	{"id": "catfish", "min_kg": 1.5, "max_kg": 8.0,
		"strength": 1.5, "value": 45},
	{"id": "koi", "min_kg": 0.5, "max_kg": 1.2,
		"strength": 0.9, "value": 150},
]
# Base weights per depth zone, aligned with SPECIES.
const ZONE_WEIGHTS := {
	"shallow": [50.0, 30.0, 10.0, 8.0, 2.0, 0.0],
	"mid": [20.0, 30.0, 25.0, 18.0, 6.0, 1.0],
	"deep": [5.0, 15.0, 20.0, 25.0, 33.0, 2.0],
}
# Bait: bite-delay factor + species multipliers.
const BAITS := {
	"worm": {"delay": 1.0, "boost": {
		"minnow": 1.5, "perch": 1.2, "catfish": 1.5}},
	"lure": {"delay": 0.8, "boost": {
		"bass": 1.8, "trout": 1.3, "perch": 1.2}},
	"fly": {"delay": 0.9, "boost": {
		"trout": 2.0, "minnow": 1.2}},
}

var _state = "idle"
var _rng_state = DEFAULT_SEED
var _bait = "worm"
var _distance = 0.0
var _cast_distance = 0.0
var _zone = ""
var _bite_in = 0.0
var _window_left = 0.0
var _tension = 0.0
var _reel_time = 0.0
var _fish: Dictionary = {}
var _weight = 0.0
# Session counters.
var _casts = 0
var _missed = 0
var _escaped = 0
# Records (persisted).
var _caught_count = 0
var _total_weight = 0.0
var _biggest_species = ""
var _biggest_weight = 0.0
var _total_value = 0


func _randf() -> float:
	_rng_state = int((_rng_state * 1664525
		+ 1013904223) & 0xFFFFFFFF)
	return float(_rng_state) / 4294967296.0


func state() -> String:
	return _state


func bait() -> String:
	return _bait


func zone() -> String:
	return _zone


func distance_m() -> float:
	return _distance


func cast_distance_m() -> float:
	return _cast_distance


func tension() -> float:
	return _tension


func bite_in_s() -> float:
	return _bite_in


func window_left_s() -> float:
	return _window_left


func is_struggling() -> bool:
	return _state == "reeling" and fmod(
		_reel_time, STRUGGLE_CYCLE) < STRUGGLE_TIME


func casts() -> int:
	return _casts


func missed_count() -> int:
	return _missed


func escaped_count() -> int:
	return _escaped


func caught_count() -> int:
	return _caught_count


func total_weight_kg() -> float:
	return _total_weight


func biggest_species() -> String:
	return _biggest_species


func biggest_weight_kg() -> float:
	return _biggest_weight


func total_value() -> int:
	return _total_value


func _set_state(next: String) -> void:
	_state = next
	state_changed.emit(next)


func reseed(seed_value: int) -> int:
	if _state != "idle" or seed_value < 0 \
			or seed_value > 4294967295:
		return ERR_INVALID_PARAMETER
	_rng_state = seed_value
	return OK


func set_bait(name: String) -> int:
	if _state != "idle" or not BAITS.has(name):
		return ERR_INVALID_PARAMETER
	_bait = name
	return OK


func cycle_bait() -> String:
	var names = ["worm", "lure", "fly"]
	var next: String = names[
		(names.find(_bait) + 1) % names.size()]
	set_bait(next)
	return _bait


func _pick_species() -> Dictionary:
	var weights: Array = ZONE_WEIGHTS[_zone]
	var boost: Dictionary = BAITS[_bait]["boost"]
	var total = 0.0
	var scaled: Array[float] = []
	for i in SPECIES.size():
		var w: float = weights[i] * float(
			boost.get(SPECIES[i]["id"], 1.0))
		scaled.append(w)
		total += w
	var roll = _randf() * total
	for i in SPECIES.size():
		roll -= scaled[i]
		if roll < 0.0:
			return SPECIES[i]
	return SPECIES[SPECIES.size() - 1]


func cast(power: float) -> int:
	if _state != "idle":
		return ERR_UNAVAILABLE
	if not is_finite(power) or power < 0.0 \
			or power > 1.0:
		return ERR_INVALID_PARAMETER
	_cast_distance = 10.0 + 40.0 * power
	_distance = _cast_distance
	if _cast_distance < 20.0:
		_zone = "shallow"
	elif _cast_distance < 35.0:
		_zone = "mid"
	else:
		_zone = "deep"
	# Roll order is part of the contract: species,
	# weight, then bite delay.
	_fish = _pick_species()
	_weight = float(_fish["min_kg"]) + _randf() * (
		float(_fish["max_kg"])
		- float(_fish["min_kg"]))
	_bite_in = (2.0 + 4.0 * _randf()) \
		* float(BAITS[_bait]["delay"])
	_tension = 0.0
	_reel_time = 0.0
	_casts += 1
	_set_state("waiting")
	cast_done.emit(_cast_distance, _zone)
	return OK


func hook() -> int:
	if _state != "bite":
		return ERR_UNAVAILABLE
	var waited = HOOK_WINDOW - _window_left
	var quality = "perfect" \
		if waited <= PERFECT_WINDOW else "good"
	_tension = 10.0 if quality == "perfect" else 25.0
	_reel_time = 0.0
	_set_state("reeling")
	hooked.emit(quality)
	return OK


func reel_in() -> int:
	# Give up on a waiting/bite cast, back to idle.
	if _state != "waiting" and _state != "bite":
		return ERR_UNAVAILABLE
	_fish = {}
	_zone = ""
	_set_state("idle")
	return OK


func _finish_escape(reason: String) -> void:
	_escaped += 1
	_fish = {}
	_zone = ""
	_set_state("idle")
	escaped.emit(reason)


func _finish_catch() -> void:
	_caught_count += 1
	_total_weight += _weight
	_total_value += int(_fish["value"])
	if _weight > _biggest_weight:
		_biggest_weight = _weight
		_biggest_species = String(_fish["id"])
	var species = String(_fish["id"])
	var weight = _weight
	var value = int(_fish["value"])
	_fish = {}
	_zone = ""
	_set_state("idle")
	caught.emit(species, weight, value)


func advance(delta: float, reeling: bool = false) -> int:
	if not is_finite(delta) or delta < 0.0:
		return ERR_INVALID_PARAMETER
	if delta == 0.0 or _state == "idle":
		return OK
	var steps = int(ceil(delta / (1.0 / 60.0)))
	var h = delta / float(steps)
	for i in steps:
		if _state == "idle":
			break
		_step(h, reeling)
	return OK


func _step(h: float, reeling: bool) -> void:
	match _state:
		"waiting":
			_bite_in -= h
			if _bite_in <= 0.0:
				_bite_in = 0.0
				_window_left = HOOK_WINDOW
				_set_state("bite")
				bite.emit()
		"bite":
			_window_left -= h
			if _window_left <= 0.0:
				_window_left = 0.0
				_missed += 1
				_fish = {}
				_zone = ""
				_set_state("idle")
				missed.emit()
		"reeling":
			var struggling = fmod(
				_reel_time, STRUGGLE_CYCLE) \
				< STRUGGLE_TIME
			_reel_time += h
			var strength = float(_fish["strength"])
			if reeling:
				_distance -= (1.5 if struggling
					else 6.0) * h
				_tension += (34.0 if struggling
					else 12.0) * strength * h
			else:
				_distance += (2.5 if struggling
					else 0.5) * h
				_tension -= 35.0 * h
			_tension = clampf(_tension, 0.0, 100.0)
			if _tension >= 100.0:
				_finish_escape("snapped")
			elif _distance <= LAND_DISTANCE:
				_finish_catch()
			elif _distance > _cast_distance \
					+ SPOOL_MARGIN:
				_finish_escape("spooled")


func reset() -> void:
	_state = "idle"
	_fish = {}
	_zone = ""
	_distance = 0.0
	_cast_distance = 0.0
	_tension = 0.0
	_casts = 0
	_missed = 0
	_escaped = 0
	# Records and bait/seed are kept.


func save_records(path: String) -> int:
	var cfg = ConfigFile.new()
	cfg.set_value("records", "caught_count",
		_caught_count)
	cfg.set_value("records", "total_weight_kg",
		_total_weight)
	cfg.set_value("records", "biggest_species",
		_biggest_species)
	cfg.set_value("records", "biggest_weight_kg",
		_biggest_weight)
	cfg.set_value("records", "total_value",
		_total_value)
	return cfg.save(path)


func load_records(path: String) -> int:
	var cfg = ConfigFile.new()
	var err = cfg.load(path)
	if err == ERR_FILE_NOT_FOUND:
		return ERR_FILE_NOT_FOUND
	if err != OK:
		return ERR_INVALID_DATA
	# Whole-file validation; refuse untouched.
	if cfg.get_sections() != PackedStringArray(["records"]):
		return ERR_INVALID_DATA
	var keys = cfg.get_section_keys("records")
	keys.sort()
	if keys != PackedStringArray(["biggest_species",
			"biggest_weight_kg", "caught_count",
			"total_value", "total_weight_kg"]):
		return ERR_INVALID_DATA
	var count = cfg.get_value("records",
		"caught_count")
	var total = cfg.get_value("records",
		"total_weight_kg")
	var species = cfg.get_value("records",
		"biggest_species")
	var biggest = cfg.get_value("records",
		"biggest_weight_kg")
	var value = cfg.get_value("records",
		"total_value")
	if typeof(count) != TYPE_INT or count < 0 \
			or typeof(value) != TYPE_INT \
			or value < 0 \
			or typeof(species) != TYPE_STRING:
		return ERR_INVALID_DATA
	if not (typeof(total) == TYPE_FLOAT
			or typeof(total) == TYPE_INT) \
			or not is_finite(float(total)) \
			or float(total) < 0.0 \
			or not (typeof(biggest) == TYPE_FLOAT
			or typeof(biggest) == TYPE_INT) \
			or not is_finite(float(biggest)) \
			or float(biggest) < 0.0:
		return ERR_INVALID_DATA
	var known = species == ""
	for entry in SPECIES:
		if entry["id"] == species:
			known = true
	if not known:
		return ERR_INVALID_DATA
	# Consistency: no catch means no weight/value/
	# biggest; biggest never exceeds the total.
	if count == 0 and (float(total) != 0.0
			or float(biggest) != 0.0
			or species != "" or value != 0):
		return ERR_INVALID_DATA
	if count > 0 and (species == ""
			or float(biggest) <= 0.0
			or float(biggest) > float(total)):
		return ERR_INVALID_DATA
	_caught_count = count
	_total_weight = float(total)
	_biggest_species = species
	_biggest_weight = float(biggest)
	_total_value = value
	return OK
