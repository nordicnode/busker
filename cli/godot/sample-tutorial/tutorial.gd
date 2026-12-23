extends RefCounted
## Tutorial / onboarding core — PROTOTYPE, NOT SHIPPED.
## Steps are data: each waits for one named game event, so the
## game reports what the player actually did (notify) instead
## of the tutorial polling input. Only the current step's
## event advances; other events are counted and, after three,
## surface the hint. Refused calls change and emit nothing.

signal state_changed
signal step_started(index: int, id: String)
signal step_completed(index: int, id: String)
signal step_skipped(index: int, id: String)
signal hint_shown(index: int, id: String)
signal tutorial_completed
signal tutorial_skipped

const STATUSES: Array[String] = [
    "not_started", "active", "completed", "skipped"]
const WRONG_EVENTS_FOR_HINT := 3
const SAVE_SECTION := "tutorial"

# hint_after is seconds on the step before the hint appears
# on its own; request_hint() shows it immediately.
const STEPS := [
    {"id": "move", "trigger": "moved", "hint_after": 8.0,
        "title": "Move",
        "body": "Walk with the arrow keys.",
        "hint": "Hold Right to walk toward the coin."},
    {"id": "jump", "trigger": "jumped", "hint_after": 8.0,
        "title": "Jump",
        "body": "Press Space to jump.",
        "hint": "Space jumps; you must be on the ground."},
    {"id": "collect", "trigger": "collected", "hint_after": 10.0,
        "title": "Collect",
        "body": "Pick up the coin with E.",
        "hint": "Stand by the coin and press E."},
    {"id": "dash", "trigger": "dashed", "hint_after": 10.0,
        "title": "Dash",
        "body": "Dash with Shift.",
        "hint": "Shift dashes in the direction you face."},
    {"id": "finish", "trigger": "reached_goal", "hint_after": 12.0,
        "title": "Reach the goal",
        "body": "Walk to the flag on the right.",
        "hint": "Keep walking right until you reach the flag."},
]

var _status := "not_started"
var _index := -1
var _completed_steps := 0
var _skipped_steps := 0
var _furthest := -1
var _elapsed_on_step := 0.0
var _wrong_events := 0
var _hint_visible := false


func status() -> String:
    return _status


func is_active() -> bool:
    return _status == "active"


## First-run gate: show the tutorial until it is finished
## or skipped, then never nag again.
func should_show() -> bool:
    return _status == "not_started" or _status == "active"


func has_finished() -> bool:
    return _status == "completed" or _status == "skipped"


func step_count() -> int:
    return STEPS.size()


func current_index() -> int:
    return _index


func completed_steps() -> int:
    return _completed_steps


func skipped_steps() -> int:
    return _skipped_steps


func furthest_index() -> int:
    return _furthest


func wrong_events() -> int:
    return _wrong_events


func hint_visible() -> bool:
    return _hint_visible


func elapsed_on_step() -> float:
    return _elapsed_on_step


## Copy of the current step, or {} when not active. Callers
## cannot mutate the step table through the copy.
func current_step() -> Dictionary:
    if not is_active():
        return {}
    return STEPS[_index].duplicate()


func current_title() -> String:
    var step := current_step()
    return step.get("title", "")


func current_body() -> String:
    var step := current_step()
    return step.get("body", "")


func current_hint() -> String:
    if not _hint_visible:
        return ""
    var step := current_step()
    return step.get("hint", "")


func progress_fraction() -> float:
    return float(_completed_steps + _skipped_steps) \
        / float(STEPS.size())


func summary() -> String:
    if is_active():
        return "step %d/%d %s  done %d  skipped %d  wrong %d" % [
            _index + 1, STEPS.size(), STEPS[_index]["id"],
            _completed_steps, _skipped_steps, _wrong_events]
    return "%s  done %d  skipped %d" % [
        _status, _completed_steps, _skipped_steps]


## Begin from not_started. Starting again while active is a
## silent no-op; a finished tutorial needs restart().
func start() -> Error:
    if is_active():
        return OK
    if has_finished():
        return ERR_UNAVAILABLE
    _begin_step(0)
    state_changed.emit()
    return OK


## Start over from step one, whatever the current status.
func restart() -> Error:
    _completed_steps = 0
    _skipped_steps = 0
    _furthest = -1
    _begin_step(0)
    state_changed.emit()
    return OK


## Back to the never-seen state (first-run gate reopens).
func reset() -> void:
    _status = "not_started"
    _index = -1
    _completed_steps = 0
    _skipped_steps = 0
    _furthest = -1
    _elapsed_on_step = 0.0
    _wrong_events = 0
    _hint_visible = false
    state_changed.emit()


func _begin_step(index: int) -> void:
    _status = "active"
    _index = index
    _furthest = maxi(_furthest, index)
    _elapsed_on_step = 0.0
    _wrong_events = 0
    _hint_visible = false
    step_started.emit(index, STEPS[index]["id"])


func _advance() -> void:
    if _index + 1 >= STEPS.size():
        _status = "completed"
        _index = STEPS.size()
        _elapsed_on_step = 0.0
        _wrong_events = 0
        _hint_visible = false
        tutorial_completed.emit()
    else:
        _begin_step(_index + 1)
    state_changed.emit()


## Report a game event. The current step's trigger completes
## it; any other event is counted (three surface the hint)
## and refused with ERR_UNAVAILABLE, step unchanged.
func notify(event: String) -> Error:
    if event.is_empty():
        return ERR_INVALID_PARAMETER
    if not is_active():
        return ERR_UNAVAILABLE
    if event != STEPS[_index]["trigger"]:
        _wrong_events += 1
        if _wrong_events >= WRONG_EVENTS_FOR_HINT:
            _show_hint()
        state_changed.emit()
        return ERR_UNAVAILABLE
    var done_index := _index
    _completed_steps += 1
    step_completed.emit(done_index, STEPS[done_index]["id"])
    _advance()
    return OK


## Skip just this step; skipping the last one completes the
## tutorial with skipped_steps recording how it ended.
func skip_step() -> Error:
    if not is_active():
        return ERR_UNAVAILABLE
    var skipped_index := _index
    _skipped_steps += 1
    step_skipped.emit(skipped_index, STEPS[skipped_index]["id"])
    _advance()
    return OK


## Skip the whole tutorial. Allowed before starting (the
## "skip tutorial" button on a first-run prompt); a finished
## tutorial refuses, unchanged.
func skip_all() -> Error:
    if has_finished():
        return ERR_UNAVAILABLE
    _status = "skipped"
    _index = STEPS.size()
    _elapsed_on_step = 0.0
    _wrong_events = 0
    _hint_visible = false
    tutorial_skipped.emit()
    state_changed.emit()
    return OK


func request_hint() -> Error:
    if not is_active():
        return ERR_UNAVAILABLE
    if _show_hint():
        state_changed.emit()
    return OK


func _show_hint() -> bool:
    if _hint_visible or not is_active():
        return false
    _hint_visible = true
    hint_shown.emit(_index, STEPS[_index]["id"])
    return true


## Feed frame time; the hint appears once the step's
## hint_after budget is spent. Inactive time is ignored.
func advance_time(delta: float) -> Error:
    if not is_finite(delta) or delta < 0.0:
        return ERR_INVALID_PARAMETER
    if not is_active() or delta == 0.0:
        return OK
    _elapsed_on_step += delta
    if _elapsed_on_step >= STEPS[_index]["hint_after"] \
            and _show_hint():
        state_changed.emit()
    return OK


func save_to(path: String) -> Error:
    var cfg := ConfigFile.new()
    cfg.set_value(SAVE_SECTION, "status", _status)
    cfg.set_value(SAVE_SECTION, "index", _index)
    cfg.set_value(SAVE_SECTION, "completed_steps",
        _completed_steps)
    cfg.set_value(SAVE_SECTION, "skipped_steps",
        _skipped_steps)
    cfg.set_value(SAVE_SECTION, "furthest", _furthest)
    return cfg.save(path)


## Whole-file validated, including status/index/count
## consistency; any corrupt value refuses untouched.
func load_from(path: String) -> Error:
    var cfg := ConfigFile.new()
    var err := cfg.load(path)
    if err != OK:
        return err
    var known := ["status", "index", "completed_steps",
        "skipped_steps", "furthest"]
    for section in cfg.get_sections():
        if section != SAVE_SECTION:
            return ERR_INVALID_DATA
        for key in cfg.get_section_keys(section):
            if key not in known:
                return ERR_INVALID_DATA
    var status_value: Variant = cfg.get_value(
        SAVE_SECTION, "status", "not_started")
    var index: Variant = cfg.get_value(
        SAVE_SECTION, "index", -1)
    var completed: Variant = cfg.get_value(
        SAVE_SECTION, "completed_steps", 0)
    var skipped: Variant = cfg.get_value(
        SAVE_SECTION, "skipped_steps", 0)
    var furthest: Variant = cfg.get_value(
        SAVE_SECTION, "furthest", -1)
    if typeof(status_value) != TYPE_STRING \
            or status_value not in STATUSES:
        return ERR_INVALID_DATA
    for value in [index, completed, skipped, furthest]:
        if typeof(value) != TYPE_INT:
            return ERR_INVALID_DATA
    var count := STEPS.size()
    if index < -1 or index > count \
            or completed < 0 or skipped < 0 \
            or completed + skipped > count \
            or furthest < -1 or furthest >= count:
        return ERR_INVALID_DATA
    match status_value:
        "not_started":
            if index != -1 or completed != 0 or skipped != 0:
                return ERR_INVALID_DATA
        "active":
            if index < 0 or index >= count \
                    or completed + skipped != index \
                    or furthest < index:
                return ERR_INVALID_DATA
        "completed":
            if index != count \
                    or completed + skipped != count \
                    or furthest != count - 1:
                return ERR_INVALID_DATA
        "skipped":
            if index != count \
                    or completed + skipped >= count:
                return ERR_INVALID_DATA
    _status = status_value
    _index = index
    _completed_steps = completed
    _skipped_steps = skipped
    _furthest = furthest
    _elapsed_on_step = 0.0
    _wrong_events = 0
    _hint_visible = false
    state_changed.emit()
    return OK
