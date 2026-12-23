extends RefCounted
## Status effects (buffs/debuffs). PROTOTYPE — NOT SHIPPED.
## Definitions are data (DEFS); runtime state is one active
## entry per effect id: stacks, remaining seconds, tick
## accumulator, power. Time only moves via advance(delta) —
## never wall-clock — so behaviour is deterministic and
## headless-assertable. Stacking modes:
##   stack     +1 stack up to max_stacks, duration refreshed;
##             at the cap, stacks stay and duration refreshes
##   refresh   stacks stay 1, duration refreshed, tick
##             accumulator preserved
##   ignore    re-apply while active refused
##             (ERR_UNAVAILABLE), state unchanged
##   strongest higher power replaces + refreshes; equal power
##             refreshes; weaker refused, state unchanged
## DoT/HoT: tick_amount HP per tick_interval, multiplied by
## stacks; ticks only accrue for time the effect is alive
## (advance past expiry does not over-tick). advance returns
## total tick HP (signed) and emits ticked per tick, expired
## once per effect. Processing order is sorted effect id.
## modifier(stat) sums power x stacks over active effects.
## Persistence: ConfigFile, whole-file validated.

signal applied(id: String, stacks: int)
signal ticked(id: String, amount: int)
signal expired(id: String)
signal dispelled(id: String)

const EPS := 0.000001
const DEFS: Dictionary = {
	"might": {"duration": 10.0, "max_stacks": 3, "mode": "stack",
		"tick_interval": 0.0, "tick_amount": 0, "stat": "attack",
		"power": 5, "tags": ["buff"]},
	"regen": {"duration": 6.0, "max_stacks": 1, "mode": "refresh",
		"tick_interval": 1.0, "tick_amount": 4, "stat": "",
		"power": 0, "tags": ["buff", "hot"]},
	"poison": {"duration": 4.0, "max_stacks": 5, "mode": "stack",
		"tick_interval": 0.5, "tick_amount": -3, "stat": "",
		"power": 0, "tags": ["debuff", "poison"]},
	"shield": {"duration": 8.0, "max_stacks": 1, "mode": "strongest",
		"tick_interval": 0.0, "tick_amount": 0, "stat": "defense",
		"power": 8, "tags": ["buff"]},
	"weaken": {"duration": 6.0, "max_stacks": 1, "mode": "ignore",
		"tick_interval": 0.0, "tick_amount": 0, "stat": "attack",
		"power": -4, "tags": ["debuff"]},
	"haste": {"duration": 5.0, "max_stacks": 2, "mode": "stack",
		"tick_interval": 0.0, "tick_amount": 0, "stat": "speed",
		"power": 10, "tags": ["buff"]},
}

var _active: Dictionary = {}


static func is_known(id: String) -> bool:
	return DEFS.has(id)


func is_active(id: String) -> bool:
	return _active.has(id)


func stacks(id: String) -> int:
	if not _active.has(id):
		return 0
	var entry: Dictionary = _active[id]
	return int(entry["stacks"])


func remaining(id: String) -> float:
	if not _active.has(id):
		return 0.0
	var entry: Dictionary = _active[id]
	return float(entry["remaining"])


func active_ids() -> Array[String]:
	var ids: Array[String] = []
	for id in _active.keys():
		ids.append(str(id))
	ids.sort()
	return ids


## Sum of power x stacks for one stat over active effects.
func modifier(stat: String) -> int:
	var total := 0
	for id in _active.keys():
		var def: Dictionary = DEFS[id]
		if str(def["stat"]) == stat and stat != "":
			var entry: Dictionary = _active[id]
			total += int(entry["power"]) * int(entry["stacks"])
	return total


## Apply an effect. power <= 0 uses the definition default
## (only meaningful for stat effects). Unknown id ->
## ERR_INVALID_PARAMETER; ignore/strongest refusals ->
## ERR_UNAVAILABLE; refusals change nothing.
func apply(id: String, power: int = 0) -> Error:
	if not DEFS.has(id):
		return ERR_INVALID_PARAMETER
	var def: Dictionary = DEFS[id]
	var use_power: int = power if power > 0 else int(def["power"])
	var duration: float = float(def["duration"])
	if not _active.has(id):
		_active[id] = {"stacks": 1, "remaining": duration,
			"tick_acc": 0.0, "power": use_power}
		applied.emit(id, 1)
		return OK
	var entry: Dictionary = _active[id]
	var mode: String = str(def["mode"])
	if mode == "ignore":
		return ERR_UNAVAILABLE
	if mode == "strongest":
		if use_power < int(entry["power"]):
			return ERR_UNAVAILABLE
		entry["power"] = use_power
		entry["remaining"] = duration
	elif mode == "stack":
		entry["stacks"] = mini(int(entry["stacks"]) + 1,
			int(def["max_stacks"]))
		entry["remaining"] = duration
		entry["power"] = use_power
	else:  # refresh: accumulator preserved on purpose
		entry["remaining"] = duration
		entry["power"] = use_power
	_active[id] = entry
	applied.emit(id, int(entry["stacks"]))
	return OK


## Advance time. Non-positive delta applies nothing, returns
## 0, emits nothing. Returns total signed tick HP.
func advance(delta: float) -> int:
	if delta <= 0.0:
		return 0
	var total := 0
	for id in active_ids():
		if not _active.has(id):
			continue
		var def: Dictionary = DEFS[id]
		var entry: Dictionary = _active[id]
		var alive_for: float = minf(delta, float(entry["remaining"]))
		entry["remaining"] = float(entry["remaining"]) - delta
		var interval: float = float(def["tick_interval"])
		if interval > 0.0:
			var acc: float = float(entry["tick_acc"]) + alive_for
			while acc + EPS >= interval:
				acc -= interval
				var amount: int = int(def["tick_amount"]) \
					* int(entry["stacks"])
				total += amount
				ticked.emit(id, amount)
			entry["tick_acc"] = maxf(acc, 0.0)
		if float(entry["remaining"]) <= EPS:
			_active.erase(id)
			expired.emit(id)
		else:
			_active[id] = entry
	return total


## Remove every active effect carrying tag. Returns count
## removed; emits dispelled per effect, sorted-id order.
func dispel_tag(tag: String) -> int:
	var removed := 0
	for id in active_ids():
		var def: Dictionary = DEFS[id]
		var tags: Array = def["tags"]
		if tags.has(tag):
			_active.erase(id)
			removed += 1
			dispelled.emit(id)
	return removed


func clear() -> void:
	_active.clear()


func save(path: String) -> Error:
	var cfg := ConfigFile.new()
	for id in active_ids():
		var entry: Dictionary = _active[id]
		cfg.set_value("effects", id, [int(entry["stacks"]),
			float(entry["remaining"]), float(entry["tick_acc"]),
			int(entry["power"])])
	return cfg.save(path)


## Whole-file validation first: unknown ids/sections, wrong
## shapes/types, stacks outside 1..max, remaining outside
## (0, duration], tick accumulator outside [0, interval)
## (must be 0 for non-ticking effects), power outside
## -99..99 -> ERR_INVALID_DATA, live state untouched.
## Missing file -> ERR_FILE_NOT_FOUND (from ConfigFile).
func load_from(path: String) -> Error:
	var cfg := ConfigFile.new()
	var err := cfg.load(path)
	if err != OK:
		return err
	for section in cfg.get_sections():
		if section != "effects":
			return ERR_INVALID_DATA
	var new_active: Dictionary = {}
	if cfg.has_section("effects"):
		for id in cfg.get_section_keys("effects"):
			if not DEFS.has(id):
				return ERR_INVALID_DATA
			var def: Dictionary = DEFS[id]
			var raw: Variant = cfg.get_value("effects", id)
			if typeof(raw) != TYPE_ARRAY:
				return ERR_INVALID_DATA
			var row: Array = raw
			if row.size() != 4:
				return ERR_INVALID_DATA
			if typeof(row[0]) != TYPE_INT \
					or typeof(row[3]) != TYPE_INT \
					or (typeof(row[1]) != TYPE_FLOAT \
					and typeof(row[1]) != TYPE_INT) \
					or (typeof(row[2]) != TYPE_FLOAT \
					and typeof(row[2]) != TYPE_INT):
				return ERR_INVALID_DATA
			var row_stacks: int = int(row[0])
			var row_remaining: float = float(row[1])
			var row_acc: float = float(row[2])
			var row_power: int = int(row[3])
			var interval: float = float(def["tick_interval"])
			if row_stacks < 1 or row_stacks > int(def["max_stacks"]):
				return ERR_INVALID_DATA
			if row_remaining <= 0.0 \
					or row_remaining > float(def["duration"]) + EPS:
				return ERR_INVALID_DATA
			if interval > 0.0:
				if row_acc < 0.0 or row_acc >= interval:
					return ERR_INVALID_DATA
			elif row_acc != 0.0:
				return ERR_INVALID_DATA
			if row_power < -99 or row_power > 99:
				return ERR_INVALID_DATA
			new_active[id] = {"stacks": row_stacks,
				"remaining": row_remaining, "tick_acc": row_acc,
				"power": row_power}
	_active = new_active
	return OK
