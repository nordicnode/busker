extends RefCounted
## XP / level / stat-point progression. PROTOTYPE — NOT SHIPPED.
## Curve: reaching level L takes 50*L*(L-1) total XP
## (L2=100, L3=300, L4=600, L5=1000); next level from L costs
## 100*L. Level is derived from total XP, never stored apart.
## Cap MAX_LEVEL: XP past the cap threshold is discarded, and
## gain_xp returns the amount actually applied (0 = refused).
## Each level gained grants POINTS_PER_LEVEL stat points to spend
## on attack/defense/vitality; derived stats grow per level too.

signal xp_changed(total_xp: int, level: int)
signal level_up(new_level: int)
signal points_changed(unspent: int)

const MAX_LEVEL := 20
const POINTS_PER_LEVEL := 3
const STATS: Array[String] = ["attack", "defense", "vitality"]

var total_xp := 0
var spent: Dictionary = {"attack": 0, "defense": 0, "vitality": 0}


static func xp_for_level(target_level: int) -> int:
	var l := clampi(target_level, 1, MAX_LEVEL)
	return 50 * l * (l - 1)


func level() -> int:
	var l := 1
	while l < MAX_LEVEL and total_xp >= xp_for_level(l + 1):
		l += 1
	return l


func is_max_level() -> bool:
	return level() >= MAX_LEVEL


## XP accumulated inside the current level.
func xp_into_level() -> int:
	return total_xp - xp_for_level(level())


## XP still needed for the next level; 0 at the cap.
func xp_to_next() -> int:
	if is_max_level():
		return 0
	return xp_for_level(level() + 1) - total_xp


## Progress through the current level, 0..1 (1.0 at the cap).
func fraction() -> float:
	if is_max_level():
		return 1.0
	var span := xp_for_level(level() + 1) - xp_for_level(level())
	return float(xp_into_level()) / float(span)


func points_earned() -> int:
	return POINTS_PER_LEVEL * (level() - 1)


func points_spent() -> int:
	var sum := 0
	for stat in STATS:
		sum += int(spent[stat])
	return sum


func unspent_points() -> int:
	return points_earned() - points_spent()


## Derived stats: per-level growth plus spent points.
func max_health() -> int:
	return 100 + 10 * (level() - 1) + 5 * int(spent["vitality"])


func attack() -> int:
	return 10 + 2 * (level() - 1) + int(spent["attack"])


func defense() -> int:
	return 5 + (level() - 1) + int(spent["defense"])


## Add XP; returns amount actually applied. Non-positive amounts
## and gains at the cap apply 0 and emit nothing. A gain crossing
## several thresholds emits level_up once per level gained, in
## order, then xp_changed (and points_changed if points grew).
func gain_xp(amount: int) -> int:
	if amount <= 0:
		return 0
	var cap := xp_for_level(MAX_LEVEL)
	var applied := mini(amount, cap - total_xp)
	if applied <= 0:
		return 0
	var before_level := level()
	var before_points := unspent_points()
	total_xp += applied
	var after_level := level()
	for gained in range(before_level + 1, after_level + 1):
		level_up.emit(gained)
	xp_changed.emit(total_xp, after_level)
	if unspent_points() != before_points:
		points_changed.emit(unspent_points())
	return applied


## Spend one point. Unknown stat -> ERR_INVALID_PARAMETER, no
## points left -> ERR_UNAVAILABLE; refusals change nothing.
func spend_point(stat: String) -> Error:
	if not STATS.has(stat):
		return ERR_INVALID_PARAMETER
	if unspent_points() <= 0:
		return ERR_UNAVAILABLE
	spent[stat] = int(spent[stat]) + 1
	points_changed.emit(unspent_points())
	return OK


func reset() -> void:
	if total_xp == 0 and points_spent() == 0:
		return
	total_xp = 0
	for stat in STATS:
		spent[stat] = 0
	xp_changed.emit(total_xp, level())
	points_changed.emit(unspent_points())


func save(path: String) -> Error:
	var cfg := ConfigFile.new()
	cfg.set_value("progress", "total_xp", total_xp)
	for stat in STATS:
		cfg.set_value("spent", stat, int(spent[stat]))
	return cfg.save(path)


## Whole-file validation first: wrong types, negative or over-cap
## XP, unknown spent keys, or more points spent than the loaded
## level earned -> ERR_INVALID_DATA, live state untouched.
## Missing file -> ERR_FILE_NOT_FOUND. Missing spent entries
## default to 0; missing total_xp is invalid.
func load_from(path: String) -> Error:
	var cfg := ConfigFile.new()
	var err := cfg.load(path)
	if err != OK:
		return err
	for section in cfg.get_sections():
		if section != "progress" and section != "spent":
			return ERR_INVALID_DATA
	if not cfg.has_section_key("progress", "total_xp"):
		return ERR_INVALID_DATA
	var raw_xp: Variant = cfg.get_value("progress", "total_xp")
	if typeof(raw_xp) != TYPE_INT:
		return ERR_INVALID_DATA
	var new_xp := int(raw_xp)
	if new_xp < 0 or new_xp > xp_for_level(MAX_LEVEL):
		return ERR_INVALID_DATA
	var new_spent: Dictionary = {"attack": 0, "defense": 0, "vitality": 0}
	if cfg.has_section("spent"):
		for key in cfg.get_section_keys("spent"):
			if not STATS.has(key):
				return ERR_INVALID_DATA
			var raw: Variant = cfg.get_value("spent", key)
			if typeof(raw) != TYPE_INT or int(raw) < 0:
				return ERR_INVALID_DATA
			new_spent[key] = int(raw)
	var probe_level := 1
	while probe_level < MAX_LEVEL and new_xp >= xp_for_level(probe_level + 1):
		probe_level += 1
	var spent_sum := 0
	for stat in STATS:
		spent_sum += int(new_spent[stat])
	if spent_sum > POINTS_PER_LEVEL * (probe_level - 1):
		return ERR_INVALID_DATA
	total_xp = new_xp
	spent = new_spent
	xp_changed.emit(total_xp, level())
	points_changed.emit(unspent_points())
	return OK
