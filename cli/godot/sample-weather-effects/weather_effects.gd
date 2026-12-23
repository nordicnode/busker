extends RefCounted
## Weather gameplay effects. PROTOTYPE — NOT SHIPPED.
## Pure logic, no autoload, no RNG, no rendering: the
## game owns the sky (see sample-weather for states,
## blending and particles); this template owns what
## the weather does to gameplay. Seven conditions are
## data: per-minute wetness/chill/heat rates plus
## visibility, movement, stamina, detection, fire
## and crop factors, slipperiness and projectile
## drift. Intensity (0-1) scales positive rates and
## pulls every factor toward 1. Shelter cuts
## exposure rates to a tenth and doubles recovery;
## gear resists wet/chill/heat/slip multiplicatively.
## Wetness amplifies chill and blunts heat. Meters
## (wetness/chill/heat_stress, 0-100) have named
## stages; hypothermia/heatstroke drain health.
## Refusals change and emit nothing.

signal condition_changed(from_condition: String,
	to_condition: String)
signal stage_changed(meter: String, stage: String)
signal gear_changed(item: String, equipped: bool)

const CONDITION_ORDER := ["clear", "rain", "storm",
	"snow", "blizzard", "fog", "heatwave"]
# wet/chill/heat: per-minute meter rates at intensity
# 1 (negative = recovery). visibility/move/stamina/
# detection/fire/crop: factors at intensity 1.
# slip: 0-1. drift: projectile px/s sideways.
const CONDITIONS := {
	"clear": {"wet": -2.0, "chill": -1.5,
		"heat": -1.0, "visibility": 1.0,
		"move": 1.0, "stamina": 1.0,
		"detection": 1.0, "fire": 1.0,
		"crop": 1.0, "slip": 0.0, "drift": 0.0},
	"rain": {"wet": 4.0, "chill": 0.8,
		"heat": -2.0, "visibility": 0.7,
		"move": 0.95, "stamina": 1.1,
		"detection": 0.8, "fire": 0.3,
		"crop": 1.5, "slip": 0.2, "drift": 5.0},
	"storm": {"wet": 8.0, "chill": 1.5,
		"heat": -3.0, "visibility": 0.45,
		"move": 0.85, "stamina": 1.3,
		"detection": 0.55, "fire": 0.1,
		"crop": 1.2, "slip": 0.35, "drift": 30.0},
	"snow": {"wet": 1.5, "chill": 2.5,
		"heat": -3.0, "visibility": 0.6,
		"move": 0.8, "stamina": 1.4,
		"detection": 0.7, "fire": 0.4,
		"crop": 0.2, "slip": 0.6, "drift": 10.0},
	"blizzard": {"wet": 3.0, "chill": 5.0,
		"heat": -4.0, "visibility": 0.25,
		"move": 0.6, "stamina": 1.8,
		"detection": 0.4, "fire": 0.05,
		"crop": 0.0, "slip": 0.8, "drift": 45.0},
	"fog": {"wet": 0.5, "chill": 0.3,
		"heat": -0.5, "visibility": 0.3,
		"move": 0.95, "stamina": 1.0,
		"detection": 0.5, "fire": 0.8,
		"crop": 0.9, "slip": 0.05, "drift": 0.0},
	"heatwave": {"wet": -4.0, "chill": -3.0,
		"heat": 3.5, "visibility": 0.95,
		"move": 0.9, "stamina": 1.5,
		"detection": 1.0, "fire": 1.8,
		"crop": 0.6, "slip": 0.0, "drift": 0.0},
}
const GEAR_ORDER := ["umbrella", "coat", "boots",
	"sunhat", "scarf"]
# price; resistance 0-1 per meter/slip (missing = 0)
const GEAR := {
	"umbrella": {"price": 40, "wet": 0.8},
	"coat": {"price": 80, "wet": 0.3,
		"chill": 0.7},
	"boots": {"price": 50, "slip": 0.8},
	"sunhat": {"price": 35, "heat": 0.6},
	"scarf": {"price": 25, "chill": 0.4},
}
const START_GOLD := 120
const MAX_ADVANCE := 240.0
const SHELTER_EXPOSURE := 0.1
const SHELTER_RECOVERY := 2.0
const DANGER := 85.0
const SAVE_VERSION := 1

var _condition := "clear"
var _intensity := 1.0
var _sheltered := false
var _wetness := 0.0
var _chill := 0.0
var _heat := 0.0
var _health := 100.0
var _gold := START_GOLD
var _owned: Array[String] = []
var _equipped: Array[String] = []
var _minutes: Dictionary = {}
var _worst_chill := 0.0
var _worst_heat := 0.0
var _hypothermia := 0
var _heatstroke := 0


func _init() -> void:
	reset()


func reset() -> void:
	_condition = "clear"
	_intensity = 1.0
	_sheltered = false
	_wetness = 0.0
	_chill = 0.0
	_heat = 0.0
	_health = 100.0
	_gold = START_GOLD
	_owned.clear()
	_equipped.clear()
	_minutes.clear()
	for name in CONDITION_ORDER:
		_minutes[name] = 0.0
	_worst_chill = 0.0
	_worst_heat = 0.0
	_hypothermia = 0
	_heatstroke = 0


# --- queries ---

func condition() -> String:
	return _condition


func intensity() -> float:
	return _intensity


func sheltered() -> bool:
	return _sheltered


func wetness() -> float:
	return _wetness


func chill() -> float:
	return _chill


func heat_stress() -> float:
	return _heat


func health() -> float:
	return _health


func gold() -> int:
	return _gold


func owns(item: String) -> bool:
	return _owned.has(item)


func is_equipped(item: String) -> bool:
	return _equipped.has(item)


func owned_gear() -> Array[String]:
	return _owned.duplicate()


func equipped_gear() -> Array[String]:
	return _equipped.duplicate()


func minutes_in(name: String) -> float:
	return float(_minutes.get(name, 0.0))


func worst_chill() -> float:
	return _worst_chill


func worst_heat() -> float:
	return _worst_heat


func hypothermia_count() -> int:
	return _hypothermia


func heatstroke_count() -> int:
	return _heatstroke


func collapsed() -> bool:
	return _health <= 0.0


func is_dangerous() -> bool:
	return _chill >= DANGER or _heat >= DANGER \
		or collapsed()


static func stage_for(meter: String,
		value: float) -> String:
	match meter:
		"wetness":
			if value < 10.0:
				return "dry"
			if value < 50.0:
				return "damp"
			if value < DANGER:
				return "wet"
			return "soaked"
		"chill":
			if value < 30.0:
				return "comfortable"
			if value < 60.0:
				return "chilly"
			if value < DANGER:
				return "freezing"
			return "hypothermic"
		"heat":
			if value < 30.0:
				return "comfortable"
			if value < 60.0:
				return "warm"
			if value < DANGER:
				return "overheated"
			return "heatstroke"
	return ""


func wetness_stage() -> String:
	return stage_for("wetness", _wetness)


func chill_stage() -> String:
	return stage_for("chill", _chill)


func heat_stage() -> String:
	return stage_for("heat", _heat)


func _factor(key: String) -> float:
	var base := float(CONDITIONS[_condition][key])
	return 1.0 + (base - 1.0) * _intensity


func _resistance(key: String) -> float:
	# Remaining fraction after equipped gear.
	var remaining := 1.0
	for item in _equipped:
		remaining *= 1.0 - float(
			GEAR[item].get(key, 0.0))
	return remaining


func slip() -> float:
	return float(CONDITIONS[_condition]["slip"]) \
		* _intensity * _resistance("slip")


func movement_factor() -> float:
	if collapsed():
		return 0.0
	var result := _factor("move") \
		* (1.0 - slip() * 0.5)
	if _chill >= DANGER or _heat >= DANGER:
		result *= 0.6
	elif _chill >= 60.0 or _heat >= 60.0:
		result *= 0.8
	return result


func visibility_factor() -> float:
	return _factor("visibility")


## -1.0 if base is not a positive finite radius.
func visibility_radius(base: float) -> float:
	if not is_finite(base) or base <= 0.0:
		return -1.0
	return base * visibility_factor()


func detection_factor() -> float:
	return _factor("detection")


func stamina_factor() -> float:
	return _factor("stamina") \
		* (1.0 + (_chill + _heat) / 200.0)


func fire_factor() -> float:
	return _factor("fire")


func crop_factor() -> float:
	return _factor("crop")


func projectile_drift() -> float:
	return float(CONDITIONS[_condition]["drift"]) \
		* _intensity


func status_text() -> String:
	return "%s x%.1f%s wet %.0f (%s) chill %.0f (%s)" \
		% [_condition, _intensity,
			" sheltered" if _sheltered else "",
			_wetness, wetness_stage(),
			_chill, chill_stage()] \
		+ " heat %.0f (%s) health %.0f gold %d" \
		% [_heat, heat_stage(), _health, _gold]


# --- changes ---

func set_condition(name: String,
		new_intensity: float = 1.0) -> Error:
	if not CONDITIONS.has(name) \
			or not is_finite(new_intensity) \
			or new_intensity < 0.0 \
			or new_intensity > 1.0:
		return ERR_INVALID_PARAMETER
	var from := _condition
	_condition = name
	_intensity = new_intensity
	if from != name:
		condition_changed.emit(from, name)
	return OK


func set_intensity(new_intensity: float) -> Error:
	if not is_finite(new_intensity) \
			or new_intensity < 0.0 \
			or new_intensity > 1.0:
		return ERR_INVALID_PARAMETER
	_intensity = new_intensity
	return OK


func set_sheltered(value: bool) -> Error:
	_sheltered = value
	return OK


func buy(item: String) -> Error:
	if not GEAR.has(item):
		return ERR_INVALID_PARAMETER
	if _owned.has(item):
		return ERR_UNAVAILABLE
	var price := int(GEAR[item]["price"])
	if _gold < price:
		return ERR_UNAVAILABLE
	_gold -= price
	_owned.append(item)
	return OK


func equip(item: String) -> Error:
	if not GEAR.has(item):
		return ERR_INVALID_PARAMETER
	if not _owned.has(item) \
			or _equipped.has(item):
		return ERR_UNAVAILABLE
	_equipped.append(item)
	gear_changed.emit(item, true)
	return OK


func unequip(item: String) -> Error:
	if not GEAR.has(item):
		return ERR_INVALID_PARAMETER
	if not _equipped.has(item):
		return ERR_UNAVAILABLE
	_equipped.erase(item)
	gear_changed.emit(item, false)
	return OK


func _rate(key: String) -> float:
	var rate := float(CONDITIONS[_condition][key])
	if rate > 0.0:
		rate *= _intensity * _resistance(key)
		if _sheltered:
			rate *= SHELTER_EXPOSURE
	elif _sheltered:
		rate *= SHELTER_RECOVERY
	return rate


## Advance exposure by game minutes (0 < m <= 240),
## stepped per minute so stage entries are counted
## and signalled in order. Refusals change nothing.
func advance(minutes: float) -> Error:
	if not is_finite(minutes) or minutes <= 0.0 \
			or minutes > MAX_ADVANCE:
		return ERR_INVALID_PARAMETER
	var remaining := minutes
	while remaining > 0.0:
		var dt := minf(1.0, remaining)
		remaining -= dt
		_step(dt)
	return OK


func _step(dt: float) -> void:
	var before := [wetness_stage(), chill_stage(),
		heat_stage()]
	_wetness = clampf(
		_wetness + _rate("wet") * dt, 0.0, 100.0)
	var chill_rate := _rate("chill")
	if chill_rate > 0.0:
		# Being wet makes the cold bite harder.
		chill_rate *= 1.0 + _wetness / 100.0
	_chill = clampf(
		_chill + chill_rate * dt, 0.0, 100.0)
	var heat_rate := _rate("heat")
	if heat_rate > 0.0:
		# Wet skin sheds heat.
		heat_rate *= 1.0 - 0.5 * _wetness / 100.0
	_heat = clampf(
		_heat + heat_rate * dt, 0.0, 100.0)
	if _chill >= DANGER or _heat >= DANGER:
		_health = clampf(
			_health - 1.0 * dt, 0.0, 100.0)
	elif _chill >= 60.0 or _heat >= 60.0:
		_health = clampf(
			_health - 0.5 * dt, 0.0, 100.0)
	elif _chill < 30.0 and _heat < 30.0:
		_health = clampf(
			_health + 0.2 * dt, 0.0, 100.0)
	if not _sheltered:
		_minutes[_condition] = float(
			_minutes[_condition]) + dt
	_worst_chill = maxf(_worst_chill, _chill)
	_worst_heat = maxf(_worst_heat, _heat)
	var after := [wetness_stage(), chill_stage(),
		heat_stage()]
	var meters := ["wetness", "chill", "heat"]
	for i in 3:
		if before[i] != after[i]:
			if after[i] == "hypothermic":
				_hypothermia += 1
			if after[i] == "heatstroke":
				_heatstroke += 1
			stage_changed.emit(meters[i], after[i])


# --- persistence ---

func save_effects(path: String) -> Error:
	var cfg := ConfigFile.new()
	cfg.set_value("weather_effects", "version",
		SAVE_VERSION)
	cfg.set_value("weather_effects", "condition",
		_condition)
	cfg.set_value("weather_effects", "intensity",
		_intensity)
	cfg.set_value("weather_effects", "sheltered",
		_sheltered)
	cfg.set_value("weather_effects", "wetness",
		_wetness)
	cfg.set_value("weather_effects", "chill", _chill)
	cfg.set_value("weather_effects", "heat", _heat)
	cfg.set_value("weather_effects", "health",
		_health)
	cfg.set_value("weather_effects", "gold", _gold)
	cfg.set_value("weather_effects", "owned",
		Array(_owned))
	cfg.set_value("weather_effects", "equipped",
		Array(_equipped))
	cfg.set_value("weather_effects", "minutes",
		_minutes.duplicate())
	cfg.set_value("weather_effects", "worst_chill",
		_worst_chill)
	cfg.set_value("weather_effects", "worst_heat",
		_worst_heat)
	cfg.set_value("weather_effects", "hypothermia",
		_hypothermia)
	cfg.set_value("weather_effects", "heatstroke",
		_heatstroke)
	return cfg.save(path)


static func _num(value: Variant) -> bool:
	return (value is int or value is float) \
		and is_finite(float(value))


static func _meter(value: Variant) -> bool:
	return _num(value) and float(value) >= 0.0 \
		and float(value) <= 100.0


static func _gear_list(value: Variant) -> bool:
	if not value is Array:
		return false
	var seen: Array = []
	for item in value:
		if not item is String or not GEAR.has(item) \
				or seen.has(item):
			return false
		seen.append(item)
	return true


## Whole-file validated: any bad field refuses with
## ERR_INVALID_DATA and leaves state untouched.
func load_effects(path: String) -> Error:
	var cfg := ConfigFile.new()
	var err := cfg.load(path)
	if err != OK:
		return err
	var s := "weather_effects"
	var version = cfg.get_value(s, "version", null)
	var name = cfg.get_value(s, "condition", null)
	var inten = cfg.get_value(s, "intensity", null)
	var shel = cfg.get_value(s, "sheltered", null)
	var wet = cfg.get_value(s, "wetness", null)
	var chill_v = cfg.get_value(s, "chill", null)
	var heat_v = cfg.get_value(s, "heat", null)
	var health_v = cfg.get_value(s, "health", null)
	var gold_v = cfg.get_value(s, "gold", null)
	var owned = cfg.get_value(s, "owned", null)
	var equipped = cfg.get_value(s, "equipped", null)
	var minutes = cfg.get_value(s, "minutes", null)
	var worst_c = cfg.get_value(s, "worst_chill",
		null)
	var worst_h = cfg.get_value(s, "worst_heat",
		null)
	var hypo = cfg.get_value(s, "hypothermia", null)
	var stroke = cfg.get_value(s, "heatstroke",
		null)
	if not version is int \
			or version != SAVE_VERSION \
			or not name is String \
			or not CONDITIONS.has(name) \
			or not _num(inten) \
			or float(inten) < 0.0 \
			or float(inten) > 1.0 \
			or not shel is bool \
			or not _meter(wet) \
			or not _meter(chill_v) \
			or not _meter(heat_v) \
			or not _meter(health_v) \
			or not gold_v is int or gold_v < 0 \
			or not _gear_list(owned) \
			or not _gear_list(equipped) \
			or not _meter(worst_c) \
			or not _meter(worst_h) \
			or not hypo is int or hypo < 0 \
			or not stroke is int or stroke < 0:
		return ERR_INVALID_DATA
	for item in equipped:
		if not owned.has(item):
			return ERR_INVALID_DATA
	if float(worst_c) < float(chill_v) \
			or float(worst_h) < float(heat_v) \
			or (float(worst_c) >= DANGER) != (hypo > 0) \
			or (float(worst_h) >= DANGER) \
				!= (stroke > 0):
		return ERR_INVALID_DATA
	if not minutes is Dictionary:
		return ERR_INVALID_DATA
	for key in minutes:
		if not key is String \
				or not CONDITIONS.has(key) \
				or not _num(minutes[key]) \
				or float(minutes[key]) < 0.0:
			return ERR_INVALID_DATA
	_condition = name
	_intensity = float(inten)
	_sheltered = shel
	_wetness = float(wet)
	_chill = float(chill_v)
	_heat = float(heat_v)
	_health = float(health_v)
	_gold = gold_v
	_owned.clear()
	for item in owned:
		_owned.append(item)
	_equipped.clear()
	for item in equipped:
		_equipped.append(item)
	_minutes.clear()
	for cond in CONDITION_ORDER:
		_minutes[cond] = float(minutes.get(cond, 0.0))
	_worst_chill = float(worst_c)
	_worst_heat = float(worst_h)
	_hypothermia = hypo
	_heatstroke = stroke
	return OK
