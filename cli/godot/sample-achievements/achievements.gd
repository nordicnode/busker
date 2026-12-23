extends RefCounted
## Achievements core — PROTOTYPE, NOT SHIPPED.
## Achievements are data: each watches one integer stat and
## unlocks once when the stat reaches its target. The game
## reports what happened via record("coins") etc.; this
## never polls gameplay. Unlocks are permanent until reset,
## fire achievement_unlocked exactly once each (in
## definition order when one record crosses several), and
## queue a toast the UI drains with pop_toast(). Refused
## calls change and emit nothing.

signal state_changed
signal progress_changed(stat: String, value: int)
signal achievement_unlocked(id: String)
signal all_unlocked

const SAVE_SECTION := "achievements"
const STATS: Array[String] = ["coins", "jumps", "wins", "steps"]

# hidden achievements show as ??? until unlocked; their
# progress is still tracked like any other.
const ACHIEVEMENTS := [
    {"id": "first_coin", "stat": "coins", "target": 1,
        "points": 10, "hidden": false,
        "title": "First Coin",
        "description": "Collect your first coin."},
    {"id": "coin_collector", "stat": "coins", "target": 10,
        "points": 25, "hidden": false,
        "title": "Coin Collector",
        "description": "Collect 10 coins."},
    {"id": "coin_hoard", "stat": "coins", "target": 50,
        "points": 50, "hidden": false,
        "title": "Coin Hoard",
        "description": "Collect 50 coins."},
    {"id": "first_jump", "stat": "jumps", "target": 1,
        "points": 10, "hidden": false,
        "title": "First Jump",
        "description": "Jump for the first time."},
    {"id": "high_flyer", "stat": "jumps", "target": 25,
        "points": 25, "hidden": false,
        "title": "High Flyer",
        "description": "Jump 25 times."},
    {"id": "first_win", "stat": "wins", "target": 1,
        "points": 20, "hidden": false,
        "title": "First Win",
        "description": "Win for the first time."},
    {"id": "veteran", "stat": "wins", "target": 5,
        "points": 50, "hidden": true,
        "title": "Veteran",
        "description": "Win 5 times."},
    {"id": "explorer", "stat": "steps", "target": 100,
        "points": 25, "hidden": true,
        "title": "Explorer",
        "description": "Take 100 steps."},
]

var _stats := {"coins": 0, "jumps": 0, "wins": 0, "steps": 0}
var _unlocked: Array[String] = []  # in unlock order
var _toasts: Array[String] = []  # pending unlock ids, FIFO


func definitions() -> Array:
    return ACHIEVEMENTS.duplicate(true)


func ids() -> Array[String]:
    var out: Array[String] = []
    for a in ACHIEVEMENTS:
        out.append(a["id"])
    return out


func definition(id: String) -> Dictionary:
    for a in ACHIEVEMENTS:
        if a["id"] == id:
            return a.duplicate(true)
    return {}


func stat_value(stat: String) -> int:
    return int(_stats.get(stat, -1))


func is_unlocked(id: String) -> bool:
    return _unlocked.has(id)


func unlocked_ids() -> Array[String]:
    return _unlocked.duplicate()


func locked_ids() -> Array[String]:
    var out: Array[String] = []
    for a in ACHIEVEMENTS:
        if not _unlocked.has(a["id"]):
            out.append(a["id"])
    return out


func unlocked_count() -> int:
    return _unlocked.size()


func total_count() -> int:
    return ACHIEVEMENTS.size()


func all_are_unlocked() -> bool:
    return _unlocked.size() == ACHIEVEMENTS.size()


func points_earned() -> int:
    var total := 0
    for a in ACHIEVEMENTS:
        if _unlocked.has(a["id"]):
            total += int(a["points"])
    return total


func points_total() -> int:
    var total := 0
    for a in ACHIEVEMENTS:
        total += int(a["points"])
    return total


func completion_fraction() -> float:
    return float(_unlocked.size()) / float(ACHIEVEMENTS.size())


# Progress toward one achievement, clamped at the target so
# overshoot never shows as 60/50. Unknown id -> {}.
func progress(id: String) -> Dictionary:
    var a := definition(id)
    if a.is_empty():
        return {}
    var target := int(a["target"])
    return {"current": mini(stat_value(a["stat"]), target),
        "target": target,
        "fraction": clampf(
            float(stat_value(a["stat"])) / float(target),
            0.0, 1.0)}


# What the UI may show: hidden + locked is masked, anything
# else shows the real text. Unknown id -> "".
func display_title(id: String) -> String:
    var a := definition(id)
    if a.is_empty():
        return ""
    if bool(a["hidden"]) and not is_unlocked(id):
        return "???"
    return a["title"]


func display_description(id: String) -> String:
    var a := definition(id)
    if a.is_empty():
        return ""
    if bool(a["hidden"]) and not is_unlocked(id):
        return "Hidden achievement."
    return a["description"]


# Report `amount` more of a stat. Unknown stat or a
# non-positive amount refuses unchanged. On success emits
# progress_changed, then achievement_unlocked once per new
# unlock in definition order, then all_unlocked if that was
# the last one, then state_changed.
func record(stat: String, amount: int = 1) -> Error:
    if not _stats.has(stat) or amount <= 0:
        return ERR_INVALID_PARAMETER
    _stats[stat] = int(_stats[stat]) + amount
    progress_changed.emit(stat, int(_stats[stat]))
    var newly: Array[String] = []
    for a in ACHIEVEMENTS:
        if a["stat"] == stat and not _unlocked.has(a["id"]) \
                and int(_stats[stat]) >= int(a["target"]):
            newly.append(a["id"])
    for id in newly:
        _unlocked.append(id)
        _toasts.append(id)
        achievement_unlocked.emit(id)
    if not newly.is_empty() and all_are_unlocked():
        all_unlocked.emit()
    state_changed.emit()
    return OK


# Next pending unlock toast, oldest first; "" when none.
# Session-only: loading a save never re-queues old unlocks.
func pop_toast() -> String:
    if _toasts.is_empty():
        return ""
    var id: String = _toasts[0]
    _toasts.remove_at(0)
    return id


func pending_toasts() -> int:
    return _toasts.size()


func reset() -> void:
    var was_default := _unlocked.is_empty() \
        and _toasts.is_empty()
    for stat in STATS:
        if int(_stats[stat]) != 0:
            was_default = false
        _stats[stat] = 0
    _unlocked.clear()
    _toasts.clear()
    if not was_default:
        state_changed.emit()


func summary() -> String:
    return "achievements %d/%d  points %d/%d" % [
        unlocked_count(), total_count(),
        points_earned(), points_total()]


func save_to(path: String) -> Error:
    var cfg := ConfigFile.new()
    for stat in STATS:
        cfg.set_value(SAVE_SECTION, "stat_" + stat,
            int(_stats[stat]))
    cfg.set_value(SAVE_SECTION, "unlocked",
        PackedStringArray(_unlocked))
    return cfg.save(path)


# Whole-file validated: unknown sections/keys, wrong types,
# negative stats, unknown/duplicate unlocks, an unlock the
# stats do not justify, or a target met but not unlocked
# all refuse with live state untouched. Missing keys take
# defaults (0 / none), so an empty file is a fresh start.
func load_from(path: String) -> Error:
    var cfg := ConfigFile.new()
    var err := cfg.load(path)
    if err != OK:
        return err
    for section in cfg.get_sections():
        if section != SAVE_SECTION:
            return ERR_INVALID_DATA
    var allowed := {"unlocked": true}
    for stat in STATS:
        allowed["stat_" + stat] = true
    var stats := {"coins": 0, "jumps": 0, "wins": 0,
        "steps": 0}
    var unlocked: Array[String] = []
    if cfg.has_section(SAVE_SECTION):
        for key in cfg.get_section_keys(SAVE_SECTION):
            if not allowed.has(key):
                return ERR_INVALID_DATA
        for stat in STATS:
            var value: Variant = cfg.get_value(
                SAVE_SECTION, "stat_" + stat, 0)
            if typeof(value) != TYPE_INT or int(value) < 0:
                return ERR_INVALID_DATA
            stats[stat] = int(value)
        var raw: Variant = cfg.get_value(
            SAVE_SECTION, "unlocked", PackedStringArray())
        if typeof(raw) != TYPE_PACKED_STRING_ARRAY:
            return ERR_INVALID_DATA
        for id in raw:
            if definition(id).is_empty() \
                    or unlocked.has(id):
                return ERR_INVALID_DATA
            unlocked.append(id)
    # Stats and unlocks must agree exactly: every unlock
    # justified, every met target unlocked.
    for a in ACHIEVEMENTS:
        var met := int(stats[a["stat"]]) >= int(a["target"])
        if met != unlocked.has(a["id"]):
            return ERR_INVALID_DATA
    _stats = stats
    _unlocked = unlocked
    _toasts.clear()
    state_changed.emit()
    return OK
