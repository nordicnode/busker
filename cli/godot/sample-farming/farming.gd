extends RefCounted
## Farming logic — PROTOTYPE, NOT SHIPPED.
## Pure logic, no rendering, no autoload, no RNG:
## a 4x3 field of plots, four seasonal crops as
## data, till / plant / water / harvest / clear,
## buy seeds, sell produce, and a day cycle with
## seasons (7 days each). A growing crop only grows
## on a day it was watered (or it rained); three
## dry days wither it, and a mature crop left more
## than three days overripens and withers. Refused
## actions change and emit nothing. The whole farm
## persists via ConfigFile, whole-file validated.

signal plot_changed(index: int)
signal day_advanced(day: int, season: String)
signal crop_mature(index: int, crop: String)
signal crop_withered(index: int, crop: String)
signal harvested(index: int, crop: String, count: int)
signal state_changed

const COLS := 4
const ROWS := 3
const PLOTS := 12
const SEASON_DAYS := 7
const DRY_LIMIT := 3
const RIPE_LIMIT := 3
const START_GOLD := 100
const SEASONS := ["spring", "summer", "autumn",
	"winter"]
const STATES := ["untilled", "tilled", "growing",
	"mature", "withered"]
# crop: [grow_days, seed_price, sell_price, yield,
# seasons it may be planted in]
const CROPS := {
	"wheat": [2, 5, 9, 3,
		["spring", "summer", "autumn"]],
	"carrot": [3, 8, 16, 2, ["spring", "autumn"]],
	"tomato": [5, 15, 28, 3, ["summer"]],
	"pumpkin": [8, 30, 110, 1, ["autumn"]],
}
const CROP_ORDER := ["wheat", "carrot", "tomato",
	"pumpkin"]
const START_SEEDS := {"wheat": 6, "carrot": 4,
	"tomato": 2, "pumpkin": 1}

var _day := 1
var _gold := START_GOLD
var _seeds := {}
var _produce := {}
var _plots: Array = []
var _harvested_total := 0
var _total_earned := 0


func _init() -> void:
	reset()


func reset() -> void:
	_day = 1
	_gold = START_GOLD
	_seeds = START_SEEDS.duplicate()
	_produce = {}
	for crop in CROP_ORDER:
		_produce[crop] = 0
	_plots = []
	for i in PLOTS:
		_plots.append(_empty_plot())
	_harvested_total = 0
	_total_earned = 0


func _empty_plot() -> Dictionary:
	return {"state": "untilled", "crop": "",
		"growth": 0, "watered": false, "dry": 0,
		"ripe": 0}


func day() -> int:
	return _day


func season() -> String:
	return SEASONS[((_day - 1) / SEASON_DAYS) % 4]


func gold() -> int:
	return _gold


func seeds(crop: String) -> int:
	return int(_seeds.get(crop, 0))


func produce(crop: String) -> int:
	return int(_produce.get(crop, 0))


func harvested_total() -> int:
	return _harvested_total


func total_earned() -> int:
	return _total_earned


func _valid_index(index: int) -> bool:
	return index >= 0 and index < PLOTS


func plot_state(index: int) -> String:
	if not _valid_index(index):
		return ""
	return String(_plots[index]["state"])


func plot_crop(index: int) -> String:
	if not _valid_index(index):
		return ""
	return String(_plots[index]["crop"])


func growth(index: int) -> int:
	if not _valid_index(index):
		return 0
	return int(_plots[index]["growth"])


func is_watered(index: int) -> bool:
	if not _valid_index(index):
		return false
	return bool(_plots[index]["watered"])


func grow_days(crop: String) -> int:
	if not CROPS.has(crop):
		return 0
	return int(CROPS[crop][0])


func _touch(index: int) -> void:
	plot_changed.emit(index)
	state_changed.emit()


func till(index: int) -> int:
	if not _valid_index(index):
		return ERR_INVALID_PARAMETER
	if _plots[index]["state"] != "untilled":
		return ERR_UNAVAILABLE
	_plots[index]["state"] = "tilled"
	_touch(index)
	return OK


func plant(index: int, crop: String) -> int:
	if not _valid_index(index) or not CROPS.has(crop):
		return ERR_INVALID_PARAMETER
	if _plots[index]["state"] != "tilled":
		return ERR_UNAVAILABLE
	if not (season() in CROPS[crop][4]):
		return ERR_UNAVAILABLE
	if seeds(crop) <= 0:
		return ERR_UNAVAILABLE
	_seeds[crop] = seeds(crop) - 1
	_plots[index] = {"state": "growing",
		"crop": crop, "growth": 0,
		"watered": false, "dry": 0, "ripe": 0}
	_touch(index)
	return OK


func water(index: int) -> int:
	if not _valid_index(index):
		return ERR_INVALID_PARAMETER
	if _plots[index]["state"] != "growing" \
			or bool(_plots[index]["watered"]):
		return ERR_UNAVAILABLE
	_plots[index]["watered"] = true
	_touch(index)
	return OK


func harvest(index: int) -> int:
	if not _valid_index(index):
		return ERR_INVALID_PARAMETER
	if _plots[index]["state"] != "mature":
		return ERR_UNAVAILABLE
	var crop := String(_plots[index]["crop"])
	var count := int(CROPS[crop][3])
	_produce[crop] = produce(crop) + count
	_harvested_total += 1
	_plots[index] = _empty_plot()
	_plots[index]["state"] = "tilled"
	harvested.emit(index, crop, count)
	_touch(index)
	return OK


func clear(index: int) -> int:
	if not _valid_index(index):
		return ERR_INVALID_PARAMETER
	if _plots[index]["state"] != "withered":
		return ERR_UNAVAILABLE
	_plots[index] = _empty_plot()
	_plots[index]["state"] = "tilled"
	_touch(index)
	return OK


func buy_seed(crop: String, count: int = 1) -> int:
	if not CROPS.has(crop) or count < 1 or count > 99:
		return ERR_INVALID_PARAMETER
	var cost := int(CROPS[crop][1]) * count
	if _gold < cost:
		return ERR_UNAVAILABLE
	_gold -= cost
	_seeds[crop] = seeds(crop) + count
	state_changed.emit()
	return OK


## Returns gold gained, or -1 if nothing to sell.
func sell_all() -> int:
	var gained := 0
	for crop in CROP_ORDER:
		gained += produce(crop) * int(CROPS[crop][2])
	if gained <= 0:
		return -1
	for crop in CROP_ORDER:
		_produce[crop] = 0
	_gold += gained
	_total_earned += gained
	state_changed.emit()
	return gained


## End the day. `rained` waters every growing crop
## for this day's growth. Growth, withering and
## overripening resolve before the day increments,
## so a crop planted and watered on day 1 with
## grow_days 2 is mature at the start of day 3.
func advance_day(rained: bool = false) -> int:
	for index in PLOTS:
		var plot: Dictionary = _plots[index]
		if plot["state"] == "growing":
			if bool(plot["watered"]) or rained:
				plot["growth"] = int(plot["growth"]) + 1
				plot["dry"] = 0
			else:
				plot["dry"] = int(plot["dry"]) + 1
			plot["watered"] = false
			if int(plot["dry"]) >= DRY_LIMIT:
				_wither(index)
			elif int(plot["growth"]) >= grow_days(
					String(plot["crop"])):
				plot["state"] = "mature"
				plot["ripe"] = 0
				crop_mature.emit(index,
					String(plot["crop"]))
				plot_changed.emit(index)
		elif plot["state"] == "mature":
			plot["ripe"] = int(plot["ripe"]) + 1
			if int(plot["ripe"]) > RIPE_LIMIT:
				_wither(index)
	_day += 1
	day_advanced.emit(_day, season())
	state_changed.emit()
	return OK


func _wither(index: int) -> void:
	var crop := String(_plots[index]["crop"])
	_plots[index]["state"] = "withered"
	_plots[index]["watered"] = false
	crop_withered.emit(index, crop)
	plot_changed.emit(index)


func save_farm(path: String) -> int:
	var cfg := ConfigFile.new()
	cfg.set_value("farm", "day", _day)
	cfg.set_value("farm", "gold", _gold)
	cfg.set_value("farm", "harvested_total",
		_harvested_total)
	cfg.set_value("farm", "total_earned",
		_total_earned)
	for crop in CROP_ORDER:
		cfg.set_value("seeds", crop, seeds(crop))
		cfg.set_value("produce", crop, produce(crop))
	var states: Array = []
	var crops: Array = []
	var growths: Array = []
	var watered: Array = []
	var drys: Array = []
	var ripes: Array = []
	for plot in _plots:
		states.append(plot["state"])
		crops.append(plot["crop"])
		growths.append(plot["growth"])
		watered.append(plot["watered"])
		drys.append(plot["dry"])
		ripes.append(plot["ripe"])
	cfg.set_value("plots", "states", states)
	cfg.set_value("plots", "crops", crops)
	cfg.set_value("plots", "growths", growths)
	cfg.set_value("plots", "watered", watered)
	cfg.set_value("plots", "drys", drys)
	cfg.set_value("plots", "ripes", ripes)
	return cfg.save(path)


func load_farm(path: String) -> int:
	var cfg := ConfigFile.new()
	var err := cfg.load(path)
	if err == ERR_FILE_NOT_FOUND:
		return ERR_FILE_NOT_FOUND
	if err != OK:
		return ERR_INVALID_DATA
	# Whole-file validation; nothing changes unless
	# every value is present, typed and consistent.
	var sections := cfg.get_sections()
	for section in sections:
		if section not in ["farm", "seeds",
				"produce", "plots"]:
			return ERR_INVALID_DATA
	var expected := {
		"farm": ["day", "gold", "harvested_total",
			"total_earned"],
		"seeds": CROP_ORDER,
		"produce": CROP_ORDER,
		"plots": ["states", "crops", "growths",
			"watered", "drys", "ripes"],
	}
	for section in expected:
		if not cfg.has_section(section):
			return ERR_INVALID_DATA
		var keys := cfg.get_section_keys(section)
		if keys.size() != expected[section].size():
			return ERR_INVALID_DATA
		for key in keys:
			if key not in expected[section]:
				return ERR_INVALID_DATA
	var new_day = cfg.get_value("farm", "day")
	var new_gold = cfg.get_value("farm", "gold")
	var new_harvested = cfg.get_value("farm",
		"harvested_total")
	var new_earned = cfg.get_value("farm",
		"total_earned")
	for value in [new_day, new_gold, new_harvested,
			new_earned]:
		if typeof(value) != TYPE_INT or value < 0:
			return ERR_INVALID_DATA
	if new_day < 1:
		return ERR_INVALID_DATA
	var new_seeds := {}
	var new_produce := {}
	for crop in CROP_ORDER:
		var s = cfg.get_value("seeds", crop)
		var p = cfg.get_value("produce", crop)
		if typeof(s) != TYPE_INT or s < 0 \
				or typeof(p) != TYPE_INT or p < 0:
			return ERR_INVALID_DATA
		new_seeds[crop] = s
		new_produce[crop] = p
	var states = cfg.get_value("plots", "states")
	var crops = cfg.get_value("plots", "crops")
	var growths = cfg.get_value("plots", "growths")
	var watered = cfg.get_value("plots", "watered")
	var drys = cfg.get_value("plots", "drys")
	var ripes = cfg.get_value("plots", "ripes")
	for arr in [states, crops, growths, watered,
			drys, ripes]:
		if typeof(arr) != TYPE_ARRAY \
				or arr.size() != PLOTS:
			return ERR_INVALID_DATA
	var new_plots: Array = []
	for i in PLOTS:
		var state = states[i]
		var crop = crops[i]
		var grow = growths[i]
		var wet = watered[i]
		var dry = drys[i]
		var ripe = ripes[i]
		if typeof(state) != TYPE_STRING \
				or state not in STATES \
				or typeof(crop) != TYPE_STRING \
				or typeof(grow) != TYPE_INT \
				or typeof(wet) != TYPE_BOOL \
				or typeof(dry) != TYPE_INT \
				or typeof(ripe) != TYPE_INT \
				or grow < 0 or dry < 0 or ripe < 0:
			return ERR_INVALID_DATA
		if state in ["untilled", "tilled"]:
			if crop != "" or grow != 0 or wet \
					or dry != 0 or ripe != 0:
				return ERR_INVALID_DATA
		else:
			if not CROPS.has(crop):
				return ERR_INVALID_DATA
			var need := grow_days(crop)
			if state == "growing" and grow >= need:
				return ERR_INVALID_DATA
			if state == "mature" and (grow != need
					or ripe > RIPE_LIMIT or wet):
				return ERR_INVALID_DATA
			if dry >= DRY_LIMIT \
					and state != "withered":
				return ERR_INVALID_DATA
		new_plots.append({"state": state,
			"crop": crop, "growth": grow,
			"watered": wet, "dry": dry,
			"ripe": ripe})
	_day = new_day
	_gold = new_gold
	_harvested_total = new_harvested
	_total_earned = new_earned
	_seeds = new_seeds
	_produce = new_produce
	_plots = new_plots
	state_changed.emit()
	return OK
