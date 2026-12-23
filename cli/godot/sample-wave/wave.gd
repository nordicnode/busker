extends RefCounted
## Wave spawner schedule — PROTOTYPE, NOT
## SHIPPED. Pure logic, no rendering, no
## autoload, no RNG: waves are data (point
## budget, allowed enemy types, spawn interval,
## spawn-point count, intermission). Composition
## is deterministic: cycle the allowed types in
## listed order, buying one of each while the
## budget affords it; spawn order is purchase
## order, points round-robin. Spawns are
## records: spawn_requested tells the game to
## create the enemy; the game reports deaths
## back with notify_death(). A wave clears only
## when the queue is empty AND alive is 0.
## Calling the next wave early during
## intermission scores a bonus. Refused calls
## change and emit nothing. Best wave/score
## persist via ConfigFile, whole-file validated.

signal wave_started(wave: int, total: int)
signal spawn_requested(enemy_id: String,
	point: int, wave: int)
signal enemy_died(alive: int)
signal wave_cleared(wave: int)
signal intermission_started(next_wave: int,
	seconds: float)
signal early_called(bonus: int)
signal all_cleared(score: int)

const MAX_DELTA := 30.0
const EPSILON := 0.000000001
const EARLY_BONUS_PER_SECOND := 10
const ENEMY_ORDER := ["grunt", "runner",
	"spitter", "brute"]
const ENEMIES := {
	"grunt": {"title": "Grunt", "cost": 10},
	"runner": {"title": "Runner", "cost": 15},
	"spitter": {"title": "Spitter",
		"cost": 25},
	"brute": {"title": "Brute", "cost": 40},
}
const WAVES := [
	{"budget": 60, "allowed": ["grunt"],
		"interval": 1.0, "points": 2,
		"intermission": 0.0},
	{"budget": 120,
		"allowed": ["grunt", "runner"],
		"interval": 0.8, "points": 3,
		"intermission": 5.0},
	{"budget": 200,
		"allowed": ["grunt", "runner",
			"spitter"],
		"interval": 0.7, "points": 3,
		"intermission": 5.0},
	{"budget": 320,
		"allowed": ["grunt", "runner",
			"spitter", "brute"],
		"interval": 0.6, "points": 4,
		"intermission": 6.0},
	{"budget": 500,
		"allowed": ["grunt", "runner",
			"spitter", "brute"],
		"interval": 0.5, "points": 4,
		"intermission": 6.0},
]

var _state: String = "idle"
var _wave: int = 0
var _queue: Array = []
var _spawn_timer: float = 0.0
var _spawned_in_wave: int = 0
var _alive: int = 0
var _spawned_total: int = 0
var _killed_total: int = 0
var _score: int = 0
var _intermission: float = 0.0
var _best_wave: int = 0
var _best_score: int = 0


static func waves_total() -> int:
	return WAVES.size()


static func enemy_ids() -> Array:
	return ENEMY_ORDER.duplicate()


static func validate_waves() -> int:
	for enemy_id in ENEMY_ORDER:
		if not ENEMIES.has(enemy_id):
			return ERR_INVALID_DATA
		if int(ENEMIES[enemy_id]["cost"]) < 1:
			return ERR_INVALID_DATA
	if WAVES.is_empty():
		return ERR_INVALID_DATA
	for def in WAVES:
		var wave: Dictionary = def
		if int(wave["budget"]) < 1:
			return ERR_INVALID_DATA
		var allowed: Array = wave["allowed"]
		if allowed.is_empty():
			return ERR_INVALID_DATA
		var cheapest: int = -1
		for enemy_id in allowed:
			if not ENEMIES.has(enemy_id):
				return ERR_INVALID_DATA
			var cost: int = int(
				ENEMIES[enemy_id]["cost"])
			if cheapest < 0 or cost < cheapest:
				cheapest = cost
		if int(wave["budget"]) < cheapest:
			return ERR_INVALID_DATA
		if float(wave["interval"]) <= 0.0:
			return ERR_INVALID_DATA
		if int(wave["points"]) < 1:
			return ERR_INVALID_DATA
		if float(wave["intermission"]) < 0.0:
			return ERR_INVALID_DATA
	return OK


static func composition_order(
		wave_number: int) -> Array:
	## Deterministic purchase order for a wave:
	## cycle allowed types, buy if affordable,
	## stop when a full cycle buys nothing.
	if wave_number < 1 \
			or wave_number > WAVES.size():
		return []
	var def: Dictionary = WAVES[wave_number - 1]
	var budget: int = int(def["budget"])
	var allowed: Array = def["allowed"]
	var order: Array = []
	var bought: bool = true
	while bought:
		bought = false
		for enemy_id in allowed:
			var cost: int = int(
				ENEMIES[enemy_id]["cost"])
			if cost <= budget:
				budget -= cost
				order.append(enemy_id)
				bought = true
	return order


static func composition(
		wave_number: int) -> Dictionary:
	var counts: Dictionary = {}
	for enemy_id in composition_order(
			wave_number):
		counts[enemy_id] = int(
			counts.get(enemy_id, 0)) + 1
	return counts


static func composition_cost(
		wave_number: int) -> int:
	var total: int = 0
	for enemy_id in composition_order(
			wave_number):
		total += int(ENEMIES[enemy_id]["cost"])
	return total


func state() -> String:
	return _state


func current_wave() -> int:
	return _wave


func queue_remaining() -> int:
	return _queue.size()


func alive() -> int:
	return _alive


func spawned_total() -> int:
	return _spawned_total


func killed_total() -> int:
	return _killed_total


func score() -> int:
	return _score


func intermission_remaining() -> float:
	return _intermission \
		if _state == "intermission" else 0.0


func best_wave() -> int:
	return _best_wave


func best_score() -> int:
	return _best_score


func start() -> int:
	if _state != "idle":
		return ERR_UNAVAILABLE
	_score = 0
	_alive = 0
	_spawned_total = 0
	_killed_total = 0
	_begin_wave(1)
	return OK


func reset() -> void:
	_state = "idle"
	_wave = 0
	_queue.clear()
	_spawn_timer = 0.0
	_spawned_in_wave = 0
	_alive = 0
	_spawned_total = 0
	_killed_total = 0
	_score = 0
	_intermission = 0.0


func reset_records() -> void:
	_best_wave = 0
	_best_score = 0


func call_early() -> int:
	if _state != "intermission":
		return ERR_UNAVAILABLE
	var bonus: int = int(ceil(_intermission)) \
		* EARLY_BONUS_PER_SECOND
	_score += bonus
	early_called.emit(bonus)
	_begin_wave(_wave + 1)
	return OK


func notify_spawned() -> int:
	## Extra alive enemy the game created itself
	## (a summon); it must also die for clear.
	if _state != "active":
		return ERR_UNAVAILABLE
	_alive += 1
	_spawned_total += 1
	return OK


func notify_death() -> int:
	if _state != "active" or _alive < 1:
		return ERR_UNAVAILABLE
	_alive -= 1
	_killed_total += 1
	enemy_died.emit(_alive)
	_check_clear()
	return OK


func advance(delta: float) -> int:
	if is_nan(delta) or delta <= 0.0 \
			or delta > MAX_DELTA:
		return ERR_INVALID_PARAMETER
	var left: float = delta
	while left > EPSILON:
		if _state == "intermission":
			var step: float = minf(left,
				_intermission)
			_intermission -= step
			left -= step
			if _intermission <= EPSILON:
				_intermission = 0.0
				_begin_wave(_wave + 1)
		elif _state == "active" \
				and not _queue.is_empty():
			var step2: float = minf(left,
				_spawn_timer)
			_spawn_timer -= step2
			left -= step2
			if _spawn_timer <= EPSILON:
				_spawn_next()
		else:
			break
	return OK


func _begin_wave(wave_number: int) -> void:
	_wave = wave_number
	_queue = composition_order(wave_number)
	_spawned_in_wave = 0
	_state = "active"
	_intermission = 0.0
	if wave_number > _best_wave:
		_best_wave = wave_number
	wave_started.emit(wave_number, WAVES.size())
	_spawn_next()


func _spawn_next() -> void:
	if _queue.is_empty():
		return
	var def: Dictionary = WAVES[_wave - 1]
	var enemy_id: String = String(_queue[0])
	_queue.remove_at(0)
	var point: int = _spawned_in_wave \
		% int(def["points"])
	_spawned_in_wave += 1
	_alive += 1
	_spawned_total += 1
	_spawn_timer = float(def["interval"]) \
		if not _queue.is_empty() else 0.0
	spawn_requested.emit(enemy_id, point, _wave)


func _check_clear() -> void:
	if _state != "active":
		return
	if not _queue.is_empty() or _alive > 0:
		return
	var cleared: int = _wave
	wave_cleared.emit(cleared)
	if cleared >= WAVES.size():
		_state = "finished"
		if _score > _best_score:
			_best_score = _score
		all_cleared.emit(_score)
	else:
		_state = "intermission"
		_intermission = float(
			WAVES[cleared]["intermission"])
		intermission_started.emit(cleared + 1,
			_intermission)


func save_wave(path: String) -> int:
	var cfg := ConfigFile.new()
	cfg.set_value("wave", "best_wave", _best_wave)
	cfg.set_value("wave", "best_score",
		_best_score)
	return cfg.save(path)


func load_wave(path: String) -> int:
	var cfg := ConfigFile.new()
	var err: int = cfg.load(path)
	if err != OK:
		return err
	if not cfg.has_section("wave"):
		return ERR_INVALID_DATA
	var keys: Array = cfg.get_section_keys("wave")
	keys.sort()
	if keys != ["best_score", "best_wave"]:
		return ERR_INVALID_DATA
	var best_wave_value = cfg.get_value(
		"wave", "best_wave")
	var best_score_value = cfg.get_value(
		"wave", "best_score")
	if typeof(best_wave_value) != TYPE_INT \
			or typeof(best_score_value) \
				!= TYPE_INT:
		return ERR_INVALID_DATA
	if int(best_wave_value) < 0 \
			or int(best_wave_value) \
				> WAVES.size() \
			or int(best_score_value) < 0:
		return ERR_INVALID_DATA
	_best_wave = int(best_wave_value)
	_best_score = int(best_score_value)
	return OK
