extends RefCounted
## Ability cooldowns & charges — PROTOTYPE,
## NOT SHIPPED. Pure logic, no rendering, no
## autoload, no RNG: abilities are data
## (cooldown seconds, max charges), the game
## feeds advance(delta) / use(id) and draws
## from charges() / remaining_fraction().
## Charges refill one at a time, in order.
## Using an ability starts the global cooldown
## (GCD), which blocks every OTHER ability;
## the used ability itself is governed only by
## its own charges, so charge abilities can
## chain. Haste scales all recharge (and the
## GCD) by 1 + haste. Refused calls change
## and emit nothing. Cooldowns are session
## state by design: nothing persists.

signal ability_used(ability_id: String)
signal charge_restored(ability_id: String,
	charges: int)
signal ability_ready(ability_id: String)
signal gcd_finished
signal haste_changed(haste: float)

const GCD_SECONDS := 1.0
const MAX_HASTE := 2.0
const MAX_DELTA := 5.0
const EPSILON := 0.000000001
const ABILITY_ORDER := ["dash", "fireball",
	"heal", "blink"]
const ABILITIES := {
	"dash": {"title": "Dash",
		"cooldown": 3.0, "charges": 2},
	"fireball": {"title": "Fireball",
		"cooldown": 6.0, "charges": 1},
	"heal": {"title": "Heal",
		"cooldown": 12.0, "charges": 1},
	"blink": {"title": "Blink",
		"cooldown": 5.0, "charges": 3},
}

var _charges: Dictionary = {}
var _timer: Dictionary = {}
var _gcd: float = 0.0
var _gcd_source: String = ""
var _haste: float = 0.0


func _init() -> void:
	reset()


static func ability_ids() -> Array:
	return ABILITY_ORDER.duplicate()


static func validate_abilities() -> int:
	var seen: Dictionary = {}
	for ability_id in ABILITY_ORDER:
		if seen.has(ability_id):
			return ERR_INVALID_DATA
		seen[ability_id] = true
		if not ABILITIES.has(ability_id):
			return ERR_INVALID_DATA
		var def: Dictionary = ABILITIES[ability_id]
		if float(def["cooldown"]) <= 0.0:
			return ERR_INVALID_DATA
		if int(def["charges"]) < 1:
			return ERR_INVALID_DATA
	if seen.size() != ABILITIES.size():
		return ERR_INVALID_DATA
	return OK


func reset() -> void:
	_charges.clear()
	_timer.clear()
	for ability_id in ABILITY_ORDER:
		_charges[ability_id] = int(
			ABILITIES[ability_id]["charges"])
		_timer[ability_id] = 0.0
	_gcd = 0.0
	_gcd_source = ""
	_haste = 0.0


func has_ability(ability_id: String) -> bool:
	return ABILITIES.has(ability_id)


func title(ability_id: String) -> String:
	if not ABILITIES.has(ability_id):
		return ""
	return String(ABILITIES[ability_id]["title"])


func cooldown(ability_id: String) -> float:
	if not ABILITIES.has(ability_id):
		return -1.0
	return float(ABILITIES[ability_id]["cooldown"])


func max_charges(ability_id: String) -> int:
	if not ABILITIES.has(ability_id):
		return -1
	return int(ABILITIES[ability_id]["charges"])


func charges(ability_id: String) -> int:
	if not ABILITIES.has(ability_id):
		return -1
	return int(_charges[ability_id])


func remaining(ability_id: String) -> float:
	## Seconds until the next charge, at the
	## current haste. 0 when full.
	if not ABILITIES.has(ability_id):
		return -1.0
	return float(_timer[ability_id]) \
		/ (1.0 + _haste)


func remaining_fraction(
		ability_id: String) -> float:
	## 0 = a charge is ready / full recharge
	## done, 1 = just spent. For UI sweeps.
	if not ABILITIES.has(ability_id):
		return -1.0
	if int(_charges[ability_id]) >= int(
			ABILITIES[ability_id]["charges"]):
		return 0.0
	return clampf(float(_timer[ability_id])
		/ float(ABILITIES[ability_id]
			["cooldown"]), 0.0, 1.0)


func gcd_remaining() -> float:
	return _gcd / (1.0 + _haste)


func gcd_source() -> String:
	return _gcd_source


func haste() -> float:
	return _haste


func is_ready(ability_id: String) -> bool:
	if not ABILITIES.has(ability_id):
		return false
	if int(_charges[ability_id]) < 1:
		return false
	if _gcd > EPSILON \
			and _gcd_source != ability_id:
		return false
	return true


func set_haste(value: float) -> int:
	if is_nan(value) or value < 0.0 \
			or value > MAX_HASTE:
		return ERR_INVALID_PARAMETER
	if absf(value - _haste) <= EPSILON:
		return OK
	_haste = value
	haste_changed.emit(_haste)
	return OK


func use(ability_id: String) -> int:
	if not ABILITIES.has(ability_id):
		return ERR_INVALID_PARAMETER
	if _gcd > EPSILON \
			and _gcd_source != ability_id:
		return ERR_UNAVAILABLE
	if int(_charges[ability_id]) < 1:
		return ERR_UNAVAILABLE
	_charges[ability_id] = int(
		_charges[ability_id]) - 1
	if float(_timer[ability_id]) <= EPSILON:
		_timer[ability_id] = float(
			ABILITIES[ability_id]["cooldown"])
	_gcd = GCD_SECONDS
	_gcd_source = ability_id
	ability_used.emit(ability_id)
	return OK


func advance(delta: float) -> int:
	if is_nan(delta) or delta <= 0.0 \
			or delta > MAX_DELTA:
		return ERR_INVALID_PARAMETER
	var scaled: float = delta * (1.0 + _haste)
	if _gcd > EPSILON:
		_gcd -= scaled
		if _gcd <= EPSILON:
			_gcd = 0.0
			_gcd_source = ""
			gcd_finished.emit()
	for ability_id in ABILITY_ORDER:
		var timer: float = float(
			_timer[ability_id])
		if timer <= EPSILON:
			continue
		timer -= scaled
		var full: int = int(
			ABILITIES[ability_id]["charges"])
		var cd: float = float(
			ABILITIES[ability_id]["cooldown"])
		while timer <= EPSILON \
				and int(_charges[ability_id]) \
					< full:
			var was_empty: bool = int(
				_charges[ability_id]) < 1
			_charges[ability_id] = int(
				_charges[ability_id]) + 1
			charge_restored.emit(ability_id,
				int(_charges[ability_id]))
			if was_empty:
				ability_ready.emit(ability_id)
			if int(_charges[ability_id]) < full:
				timer += cd
			else:
				timer = 0.0
		if int(_charges[ability_id]) >= full:
			timer = 0.0
		_timer[ability_id] = maxf(timer, 0.0)
	return OK
