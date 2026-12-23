extends RefCounted
## Stealth guard logic — PROTOTYPE, NOT SHIPPED.
## Pure logic, no autoload, no rendering, no RNG, no
## physics. The game owns one Stealth guard, calls
## advance(delta, player_pos, line_of_sight, crouched,
## light) from _process, and reports noises (footsteps,
## thrown distractions) via report_noise(). Line of
## sight is the game's raycast result; this class only
## applies range, vision cone, crouch and light.
##
## States: patrol -> suspicious -> alert -> search ->
## return -> patrol. Awareness 0..100 rises while the
## player is seen (faster when close, lit, standing),
## decays while unseen. 35 = suspicious (investigate
## the stimulus), 100 = alert (chase last seen).
## Noise raises awareness to at least 60 and draws an
## investigation, but never alerts by itself. Touching
## the guard (<= 24 px) is caught in any state.
## Only records persist (spotted / caught / ghost
## clears), whole-file validated via ConfigFile.

signal state_changed(state: String)
signal spotted
signal lost_player
signal heard_noise(position: Vector2)
signal caught

const VIEW_RANGE := 260.0
const VIEW_HALF_ANGLE := 40.0
const PROXIMITY_RANGE := 36.0
const TOUCH_RANGE := 24.0
const SUSPICIOUS_AT := 35.0
const ALERT_AT := 100.0
const NOISE_AWARENESS := 60.0
const DECAY_PATROL := 10.0
const DECAY_SUSPICIOUS := 6.0
const LOSE_SECONDS := 3.0
const SUSPICIOUS_SCAN := 2.0
const SEARCH_SCAN := 4.0
const ARRIVE_RADIUS := 12.0
const SPEED_PATROL := 70.0
const SPEED_SUSPICIOUS := 95.0
const SPEED_ALERT := 150.0
const SPEED_RETURN := 95.0
const SCAN_TURN_RATE := 120.0
const DEFAULT_WAYPOINTS: Array[Vector2] = [
    Vector2(200, 160), Vector2(952, 160),
    Vector2(952, 488), Vector2(200, 488)]

var _state := "patrol"
var _waypoints: Array[Vector2] = []
var _waypoint_index := 0
var _pos := Vector2.ZERO
var _facing_deg := 0.0
var _awareness := 0.0
var _stimulus := Vector2.ZERO
var _last_seen := Vector2.ZERO
var _has_last_seen := false
var _scan_left := 0.0
var _lose_left := 0.0
var _alerted_this_run := false
var _times_spotted := 0
var _times_caught := 0
var _ghost_clears := 0


func _init() -> void:
    _waypoints = DEFAULT_WAYPOINTS.duplicate()
    _pos = _waypoints[0]
    _waypoint_index = 1
    _facing_deg = rad_to_deg(
        (_waypoints[1] - _waypoints[0]).angle())


func state() -> String:
    return _state


func awareness() -> float:
    return _awareness


func guard_position() -> Vector2:
    return _pos


func facing_deg() -> float:
    return _facing_deg


func last_seen() -> Vector2:
    return _last_seen


func has_last_seen() -> bool:
    return _has_last_seen


func alerted_this_run() -> bool:
    return _alerted_this_run


func times_spotted() -> int:
    return _times_spotted


func times_caught() -> int:
    return _times_caught


func ghost_clears() -> int:
    return _ghost_clears


func effective_range(crouched: bool, light: float) -> float:
    var r := VIEW_RANGE * (0.55 + 0.45 * light)
    if crouched:
        r *= 0.65
    return r


static func angle_diff_deg(a: float, b: float) -> float:
    var d := fmod(a - b + 180.0, 360.0)
    if d < 0.0:
        d += 360.0
    return d - 180.0


func can_see(player_pos: Vector2, line_of_sight: bool,
        crouched: bool, light: float) -> bool:
    if not line_of_sight:
        return false
    if not is_finite(player_pos.x) \
            or not is_finite(player_pos.y) \
            or not is_finite(light) \
            or light < 0.0 or light > 1.0:
        return false
    var dist := _pos.distance_to(player_pos)
    if dist > effective_range(crouched, light):
        return false
    if dist <= PROXIMITY_RANGE:
        return true
    var to_player := rad_to_deg(
        (player_pos - _pos).angle())
    return absf(angle_diff_deg(to_player, _facing_deg)) \
        <= VIEW_HALF_ANGLE


func detection_rate(player_pos: Vector2, crouched: bool,
        light: float) -> float:
    var r := effective_range(crouched, light)
    var dist := _pos.distance_to(player_pos)
    var rate := 15.0 + 55.0 * clampf(
        1.0 - dist / r, 0.0, 1.0)
    rate *= 0.5 + 0.5 * light
    if crouched:
        rate *= 0.6
    return rate


func set_waypoints(points: Array) -> int:
    if points.size() < 2:
        return ERR_INVALID_PARAMETER
    var cleaned: Array[Vector2] = []
    for p in points:
        if not (p is Vector2) or not is_finite(p.x) \
                or not is_finite(p.y):
            return ERR_INVALID_PARAMETER
        cleaned.append(p)
    _waypoints = cleaned
    _waypoint_index = 0
    return OK


func report_noise(position: Vector2, radius: float) -> int:
    if not is_finite(position.x) \
            or not is_finite(position.y) \
            or not is_finite(radius) or radius <= 0.0:
        return ERR_INVALID_PARAMETER
    if _state == "caught":
        return ERR_UNAVAILABLE
    if _pos.distance_to(position) > radius:
        return OK
    if _state == "alert":
        return OK
    _stimulus = position
    _scan_left = 0.0
    _awareness = maxf(_awareness, NOISE_AWARENESS)
    heard_noise.emit(position)
    if _state != "suspicious" and _state != "search":
        _set_state("suspicious")
    return OK


func advance(delta: float, player_pos: Vector2,
        line_of_sight: bool, crouched: bool,
        light: float) -> int:
    if not is_finite(delta) or delta < 0.0 \
            or not is_finite(player_pos.x) \
            or not is_finite(player_pos.y) \
            or not is_finite(light) \
            or light < 0.0 or light > 1.0:
        return ERR_INVALID_PARAMETER
    if _state == "caught":
        return OK
    var seen := can_see(player_pos, line_of_sight,
        crouched, light)
    if seen:
        _last_seen = player_pos
        _has_last_seen = true
        _stimulus = player_pos
        _lose_left = 0.0
        if _state == "alert":
            _awareness = ALERT_AT
        else:
            _awareness = minf(ALERT_AT, _awareness
                + detection_rate(player_pos, crouched,
                    light) * delta)
            if _awareness >= ALERT_AT:
                _enter_alert()
            elif _awareness >= SUSPICIOUS_AT \
                    and _state != "suspicious" \
                    and _state != "search":
                _scan_left = 0.0
                _set_state("suspicious")
    else:
        if _state == "alert":
            _lose_left += delta
            if _lose_left >= LOSE_SECONDS:
                _scan_left = 0.0
                _set_state("search")
                lost_player.emit()
        elif _state == "suspicious":
            _awareness = maxf(0.0,
                _awareness - DECAY_SUSPICIOUS * delta)
        elif _state == "patrol" or _state == "return":
            _awareness = maxf(0.0,
                _awareness - DECAY_PATROL * delta)
    _move(delta)
    if _pos.distance_to(player_pos) <= TOUCH_RANGE:
        _times_caught += 1
        _set_state("caught")
        caught.emit()
    return OK


func finish_run() -> Dictionary:
    var ghost := not _alerted_this_run
    if ghost:
        _ghost_clears += 1
    return {"ghost": ghost,
        "alerted": _alerted_this_run}


func reset() -> void:
    _state = "patrol"
    _pos = _waypoints[0]
    _waypoint_index = 1 % _waypoints.size()
    _facing_deg = rad_to_deg(
        (_waypoints[_waypoint_index] - _pos).angle())
    _awareness = 0.0
    _has_last_seen = false
    _scan_left = 0.0
    _lose_left = 0.0
    _alerted_this_run = false


func save_records(path: String) -> int:
    var cfg := ConfigFile.new()
    cfg.set_value("records", "times_spotted",
        _times_spotted)
    cfg.set_value("records", "times_caught",
        _times_caught)
    cfg.set_value("records", "ghost_clears",
        _ghost_clears)
    return cfg.save(path)


func load_records(path: String) -> int:
    var cfg := ConfigFile.new()
    var err := cfg.load(path)
    if err != OK:
        return err
    if cfg.get_sections() != PackedStringArray(["records"]):
        return ERR_INVALID_DATA
    var keys := cfg.get_section_keys("records")
    keys.sort()
    if keys != PackedStringArray(["ghost_clears",
            "times_caught", "times_spotted"]):
        return ERR_INVALID_DATA
    var spotted_v: Variant = cfg.get_value(
        "records", "times_spotted")
    var caught_v: Variant = cfg.get_value(
        "records", "times_caught")
    var ghost_v: Variant = cfg.get_value(
        "records", "ghost_clears")
    for v in [spotted_v, caught_v, ghost_v]:
        if not (v is int) or v < 0:
            return ERR_INVALID_DATA
    _times_spotted = spotted_v
    _times_caught = caught_v
    _ghost_clears = ghost_v
    return OK


func _enter_alert() -> void:
    _awareness = ALERT_AT
    _lose_left = 0.0
    _scan_left = 0.0
    if not _alerted_this_run:
        _alerted_this_run = true
    _times_spotted += 1
    _set_state("alert")
    spotted.emit()


func _set_state(next: String) -> void:
    if _state == next:
        return
    _state = next
    state_changed.emit(next)


func _move(delta: float) -> void:
    match _state:
        "patrol":
            if _step_toward(
                    _waypoints[_waypoint_index],
                    SPEED_PATROL, delta):
                _waypoint_index = (_waypoint_index + 1) \
                    % _waypoints.size()
        "suspicious":
            if _scan_left > 0.0:
                _scan(delta)
                if _scan_left <= 0.0:
                    _awareness = minf(_awareness, 30.0)
                    _set_state("return")
            elif _pos.distance_to(_stimulus) \
                    <= ARRIVE_RADIUS:
                _scan_left = SUSPICIOUS_SCAN
            else:
                _step_toward(_stimulus,
                    SPEED_SUSPICIOUS, delta)
        "alert":
            _step_toward(_last_seen, SPEED_ALERT, delta)
        "search":
            if _scan_left > 0.0:
                _scan(delta)
                if _scan_left <= 0.0:
                    _awareness = 30.0
                    _set_state("return")
            elif _pos.distance_to(_last_seen) \
                    <= ARRIVE_RADIUS:
                _scan_left = SEARCH_SCAN
            else:
                _step_toward(_last_seen,
                    SPEED_SUSPICIOUS, delta)
        "return":
            var nearest := 0
            var best := INF
            for i in _waypoints.size():
                var d := _pos.distance_to(_waypoints[i])
                if d < best:
                    best = d
                    nearest = i
            if _step_toward(_waypoints[nearest],
                    SPEED_RETURN, delta):
                _waypoint_index = (nearest + 1) \
                    % _waypoints.size()
                _set_state("patrol")


func _scan(delta: float) -> void:
    _scan_left -= delta
    _facing_deg = fmod(
        _facing_deg + SCAN_TURN_RATE * delta, 360.0)


func _step_toward(target: Vector2, speed: float,
        delta: float) -> bool:
    var dist := _pos.distance_to(target)
    var step := speed * delta
    if dist <= step:
        if dist > 0.0:
            _facing_deg = rad_to_deg(
                (target - _pos).angle())
        _pos = target
        return true
    var dir := (target - _pos) / dist
    _pos += dir * step
    _facing_deg = rad_to_deg(dir.angle())
    return false
