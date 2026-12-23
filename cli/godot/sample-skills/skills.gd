extends RefCounted
## Minimal skill tree: three branches, ranks, prerequisites,
## point costs, single-skill refund guarded by dependents,
## full respec, derived bonuses, validated save/load.
## PROTOTYPE — NOT SHIPPED. Local draft only; no publish/PR.
##
## The tree is data (SKILLS). A skill may be unlocked only
## when every prerequisite is at its required rank, it is
## below max rank, and enough points are available. Refused
## operations change nothing and emit nothing.
## unlock_blocker() says why, for UI text.

signal skill_unlocked(id: String, rank: int)
signal skill_refunded(id: String, rank: int)
signal points_changed(available: int)
signal respec_done(refunded_points: int)

const ORDER: Array[String] = [
	"power", "cleave", "whirlwind",
	"spark", "fireball", "meteor",
	"dash", "shadowstep",
]
const SKILLS := {
	"power": {"name": "Power", "branch": "might", "cost": 1,
		"max_rank": 3, "requires": {}},
	"cleave": {"name": "Cleave", "branch": "might", "cost": 2,
		"max_rank": 2, "requires": {"power": 1}},
	"whirlwind": {"name": "Whirlwind", "branch": "might", "cost": 3,
		"max_rank": 1, "requires": {"cleave": 1}},
	"spark": {"name": "Spark", "branch": "magic", "cost": 1,
		"max_rank": 3, "requires": {}},
	"fireball": {"name": "Fireball", "branch": "magic", "cost": 2,
		"max_rank": 2, "requires": {"spark": 2}},
	"meteor": {"name": "Meteor", "branch": "magic", "cost": 3,
		"max_rank": 1, "requires": {"fireball": 1}},
	"dash": {"name": "Dash", "branch": "agility", "cost": 1,
		"max_rank": 2, "requires": {}},
	"shadowstep": {"name": "Shadowstep", "branch": "agility", "cost": 2,
		"max_rank": 1, "requires": {"dash": 1}},
}

var total_points: int
var ranks: Dictionary = {}


func _init(starting_points: int = 6) -> void:
	total_points = maxi(starting_points, 0)
	for id in ORDER:
		ranks[id] = 0


func rank(id: String) -> int:
	return int(ranks.get(id, 0))


func is_unlocked(id: String) -> bool:
	return rank(id) > 0


func spent_points() -> int:
	var spent := 0
	for id in ORDER:
		spent += rank(id) * int(SKILLS[id]["cost"])
	return spent


func available_points() -> int:
	return total_points - spent_points()


## "" if unlockable now, else unknown/maxed/prerequisite/points.
func unlock_blocker(id: String) -> String:
	if not SKILLS.has(id):
		return "unknown"
	if rank(id) >= int(SKILLS[id]["max_rank"]):
		return "maxed"
	for req in SKILLS[id]["requires"]:
		if rank(req) < int(SKILLS[id]["requires"][req]):
			return "prerequisite"
	if available_points() < int(SKILLS[id]["cost"]):
		return "points"
	return ""


func can_unlock(id: String) -> bool:
	return unlock_blocker(id) == ""


func unlockable() -> Array[String]:
	var out: Array[String] = []
	for id in ORDER:
		if can_unlock(id):
			out.append(id)
	return out


func unlock(id: String) -> Error:
	if not SKILLS.has(id):
		return ERR_INVALID_PARAMETER
	if unlock_blocker(id) != "":
		return ERR_UNAVAILABLE
	ranks[id] = rank(id) + 1
	skill_unlocked.emit(id, rank(id))
	points_changed.emit(available_points())
	return OK


## Refund one rank. Refused if an unlocked dependent would
## lose its prerequisite; refund the dependent first, or
## respec. Refunds the skill's cost.
func refund_skill(id: String) -> Error:
	if not SKILLS.has(id):
		return ERR_INVALID_PARAMETER
	if rank(id) <= 0:
		return ERR_UNAVAILABLE
	for other in ORDER:
		if rank(other) > 0 and SKILLS[other]["requires"].has(id):
			if rank(id) - 1 < int(SKILLS[other]["requires"][id]):
				return ERR_UNAVAILABLE
	ranks[id] = rank(id) - 1
	skill_refunded.emit(id, rank(id))
	points_changed.emit(available_points())
	return OK


## Refund every rank. Returns points refunded (0 = nothing
## spent, no signal). Total points are kept.
func respec() -> int:
	var refunded := spent_points()
	if refunded == 0:
		return 0
	for id in ORDER:
		ranks[id] = 0
	respec_done.emit(refunded)
	points_changed.emit(available_points())
	return refunded


## Grant points (level-up, quest reward...). Returns amount
## applied; non-positive grants apply 0 and emit nothing.
func grant_points(amount: int) -> int:
	if amount <= 0:
		return 0
	total_points += amount
	points_changed.emit(available_points())
	return amount


func damage_bonus() -> int:
	return rank("power") * 2 + rank("cleave") * 3 + rank("whirlwind") * 8


func magic_bonus() -> int:
	return rank("spark") * 2 + rank("fireball") * 4 + rank("meteor") * 10


func speed_bonus() -> int:
	return rank("dash") * 5 + rank("shadowstep") * 10


func save(path: String) -> Error:
	var cfg := ConfigFile.new()
	cfg.set_value("points", "total", total_points)
	for id in ORDER:
		cfg.set_value("ranks", id, rank(id))
	return cfg.save(path)


## Whole-file validated: unknown sections/skills, wrong
## types, negative total, rank out of range, spent over
## total, or a rank whose prerequisite is unmet are refused
## with live state untouched. Missing rank entries default
## to 0; missing total is invalid.
func load_from(path: String) -> Error:
	var cfg := ConfigFile.new()
	var err := cfg.load(path)
	if err != OK:
		return err
	for section in cfg.get_sections():
		if section != "points" and section != "ranks":
			return ERR_INVALID_DATA
	if not cfg.has_section_key("points", "total"):
		return ERR_INVALID_DATA
	var new_total = cfg.get_value("points", "total")
	if typeof(new_total) != TYPE_INT or new_total < 0:
		return ERR_INVALID_DATA
	for key in cfg.get_section_keys("points"):
		if key != "total":
			return ERR_INVALID_DATA
	var new_ranks: Dictionary = {}
	for id in ORDER:
		new_ranks[id] = 0
	if cfg.has_section("ranks"):
		for key in cfg.get_section_keys("ranks"):
			if not SKILLS.has(key):
				return ERR_INVALID_DATA
			var value = cfg.get_value("ranks", key)
			if typeof(value) != TYPE_INT or value < 0 \
					or value > int(SKILLS[key]["max_rank"]):
				return ERR_INVALID_DATA
			new_ranks[key] = value
	var spent := 0
	for id in ORDER:
		spent += int(new_ranks[id]) * int(SKILLS[id]["cost"])
		if int(new_ranks[id]) > 0:
			for req in SKILLS[id]["requires"]:
				if int(new_ranks[req]) < int(SKILLS[id]["requires"][req]):
					return ERR_INVALID_DATA
	if spent > new_total:
		return ERR_INVALID_DATA
	total_points = new_total
	ranks = new_ranks
	points_changed.emit(available_points())
	return OK
