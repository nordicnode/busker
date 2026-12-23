extends RefCounted
## Arcade top-down vehicle logic — PROTOTYPE, NOT SHIPPED.
## Pure logic: no rendering, no physics bodies, no RNG,
## no autoload. The game feeds throttle/steer/handbrake
## each frame via advance() and draws at position() /
## heading_degrees(). Velocity is a world vector split
## into forward and lateral parts; grip decays the
## lateral part, so handbrake / ice produce real drift
## instead of the car snapping to its heading.
## 1 px = 0.1 m, so speed_kmh() = px/s * 0.36.

signal skid_started
signal skid_ended(duration: float)
signal fuel_empty
signal gear_changed(gear: String)

const START_POS := Vector2(576, 520)
const START_HEADING := -90.0
const MAX_FORWARD := 420.0
const MAX_REVERSE := 140.0
const ENGINE_ACCEL := 280.0
const BRAKE_ACCEL := 560.0
const HANDBRAKE_DECEL := 380.0
const ROLL_DECEL := 60.0
const DRAG := 0.00025
const WHEELBASE := 64.0
const STEER_MAX_DEG := 34.0
const FUEL_CAPACITY := 100.0
const SKID_LATERAL := 55.0
const KMH_PER_PX := 0.36
const SURFACES := {
    "road": 1.0, "gravel": 0.55, "ice": 0.25}
const GEAR_LIMITS := [70.0, 140.0, 230.0, 330.0]

var _pos := START_POS
var _heading := START_HEADING
var _vel := Vector2.ZERO
var _fuel := FUEL_CAPACITY
var _fuel_latched := false
var _surface := "road"
var _steer_angle := 0.0
var _skidding := false
var _skid_time := 0.0
var _gear := "N"
var _odometer_m := 0.0
# Records (persisted; reset() keeps them).
var _top_speed_kmh := 0.0
var _total_distance_m := 0.0
var _best_drift_s := 0.0


func _forward() -> Vector2:
    var r := deg_to_rad(_heading)
    return Vector2(cos(r), sin(r))


func _right() -> Vector2:
    var r := deg_to_rad(_heading)
    return Vector2(-sin(r), cos(r))


func position() -> Vector2:
    return _pos


func heading_degrees() -> float:
    return _heading


func velocity() -> Vector2:
    return _vel


func speed_px() -> float:
    return _vel.dot(_forward())


func lateral_speed() -> float:
    return _vel.dot(_right())


func speed_kmh() -> float:
    return absf(speed_px()) * KMH_PER_PX


func steering_angle() -> float:
    return _steer_angle


func fuel() -> float:
    return _fuel


func surface() -> String:
    return _surface


func grip() -> float:
    return SURFACES[_surface]


func gear() -> String:
    return _gear


func is_skidding() -> bool:
    return _skidding


func skid_time() -> float:
    return _skid_time


func odometer_m() -> float:
    return _odometer_m


func top_speed_kmh() -> float:
    return _top_speed_kmh


func total_distance_m() -> float:
    return _total_distance_m


func best_drift_s() -> float:
    return _best_drift_s


func rpm() -> float:
    var s := speed_px()
    if _gear == "R":
        return 900.0 + 4200.0 * clampf(
            absf(s) / MAX_REVERSE, 0.0, 1.0)
    if _gear == "N":
        return 900.0
    var bands := [0.0, 70.0, 140.0, 230.0, 330.0,
        MAX_FORWARD]
    var i := int(_gear)
    var frac := clampf((s - bands[i - 1])
        / (bands[i] - bands[i - 1]), 0.0, 1.0)
    return 1800.0 + 4600.0 * frac


func _gear_for(s: float) -> String:
    if s < -5.0:
        return "R"
    if s <= 5.0:
        return "N"
    for i in GEAR_LIMITS.size():
        if s < GEAR_LIMITS[i]:
            return str(i + 1)
    return "5"


func set_surface(name: String) -> int:
    if not SURFACES.has(name):
        return ERR_INVALID_PARAMETER
    _surface = name
    return OK


func refuel(amount: float) -> int:
    if not is_finite(amount) or amount <= 0.0:
        return ERR_INVALID_PARAMETER
    _fuel = minf(FUEL_CAPACITY, _fuel + amount)
    if _fuel > 0.0:
        _fuel_latched = false
    return OK


func place(new_pos: Vector2, new_heading: float) -> int:
    if not is_finite(new_pos.x) \
            or not is_finite(new_pos.y) \
            or not is_finite(new_heading):
        return ERR_INVALID_PARAMETER
    _end_skid()
    _pos = new_pos
    _heading = wrapf(new_heading, -180.0, 180.0)
    _vel = Vector2.ZERO
    _steer_angle = 0.0
    _update_gear()
    return OK


func reset() -> void:
    place(START_POS, START_HEADING)
    _fuel = FUEL_CAPACITY
    _fuel_latched = false
    _surface = "road"
    _odometer_m = 0.0


func _update_gear() -> void:
    var g := _gear_for(speed_px())
    if g != _gear:
        _gear = g
        gear_changed.emit(g)


func _end_skid() -> void:
    if _skidding:
        _skidding = false
        skid_ended.emit(_skid_time)
    _skid_time = 0.0


func advance(delta: float, throttle: float,
        steer: float, handbrake: bool) -> int:
    if not is_finite(delta) or delta < 0.0 \
            or not is_finite(throttle) \
            or throttle < -1.0 or throttle > 1.0 \
            or not is_finite(steer) \
            or steer < -1.0 or steer > 1.0:
        return ERR_INVALID_PARAMETER
    if delta == 0.0:
        return OK
    # Subdivide so large frame steps stay stable and
    # deterministic; the Python mirror does the same.
    var steps := int(ceil(delta / (1.0 / 60.0)))
    var h := delta / float(steps)
    for i in steps:
        _step(h, throttle, steer, handbrake)
    return OK


func _step(h: float, throttle: float, steer: float,
        handbrake: bool) -> void:
    var g := grip()
    var s := speed_px()
    # Speed-sensitive steering: full lock only when slow.
    var limit := STEER_MAX_DEG / (1.0 + absf(s) / 180.0)
    _steer_angle = steer * limit
    var turn := rad_to_deg(s / WHEELBASE
        * tan(deg_to_rad(_steer_angle)))
    _heading = wrapf(_heading + turn * h, -180.0, 180.0)
    # Re-decompose world velocity on the new heading;
    # the lateral remainder is what grip must kill.
    s = speed_px()
    var lat := lateral_speed()
    var traction := 0.45 + 0.55 * g
    if throttle != 0.0 and _fuel > 0.0:
        var accel: float
        if throttle * s < -5.0:
            accel = throttle * BRAKE_ACCEL * traction
        else:
            var cap := MAX_FORWARD if throttle > 0.0 \
                else MAX_REVERSE
            var taper := clampf(
                1.0 - throttle * s / cap, 0.0, 1.0)
            accel = throttle * ENGINE_ACCEL \
                * traction * taper
        s += accel * h
        _fuel = maxf(0.0, _fuel
            - (0.15 + 0.85 * absf(throttle)) * h)
        if _fuel == 0.0 and not _fuel_latched:
            _fuel_latched = true
            fuel_empty.emit()
    elif throttle == 0.0:
        s = move_toward(s, 0.0, ROLL_DECEL * h)
    if handbrake:
        s = move_toward(s, 0.0,
            HANDBRAKE_DECEL * (0.4 + 0.6 * g) * h)
    s -= s * absf(s) * DRAG * h
    s = clampf(s, -MAX_REVERSE, MAX_FORWARD)
    var lat_rate := (1.4 if handbrake else 9.0) * g
    lat *= exp(-lat_rate * h)
    _vel = _forward() * s + _right() * lat
    _pos += _vel * h
    var dist_m := _vel.length() * h * 0.1
    _odometer_m += dist_m
    _total_distance_m += dist_m
    _top_speed_kmh = maxf(_top_speed_kmh, speed_kmh())
    var skidding_now := absf(lat) > SKID_LATERAL \
        or (handbrake and absf(s) > 80.0)
    if skidding_now:
        if not _skidding:
            _skidding = true
            _skid_time = 0.0
            skid_started.emit()
        _skid_time += h
        _best_drift_s = maxf(_best_drift_s, _skid_time)
    elif _skidding:
        _end_skid()
    _update_gear()


func save_records(path: String) -> int:
    var cfg := ConfigFile.new()
    cfg.set_value("records", "top_speed_kmh",
        _top_speed_kmh)
    cfg.set_value("records", "total_distance_m",
        _total_distance_m)
    cfg.set_value("records", "best_drift_s",
        _best_drift_s)
    return cfg.save(path)


func load_records(path: String) -> int:
    if not FileAccess.file_exists(path):
        return ERR_FILE_NOT_FOUND
    var cfg := ConfigFile.new()
    if cfg.load(path) != OK:
        return ERR_INVALID_DATA
    if cfg.get_sections() != PackedStringArray(["records"]):
        return ERR_INVALID_DATA
    var keys := cfg.get_section_keys("records")
    keys.sort()
    if keys != PackedStringArray(["best_drift_s",
            "top_speed_kmh", "total_distance_m"]):
        return ERR_INVALID_DATA
    var top = cfg.get_value("records", "top_speed_kmh")
    var dist = cfg.get_value("records",
        "total_distance_m")
    var drift = cfg.get_value("records", "best_drift_s")
    for v in [top, dist, drift]:
        if typeof(v) != TYPE_FLOAT \
                and typeof(v) != TYPE_INT:
            return ERR_INVALID_DATA
        if not is_finite(float(v)) or float(v) < 0.0:
            return ERR_INVALID_DATA
    if float(top) > MAX_FORWARD * KMH_PER_PX + 0.001 \
            or float(drift) > 3600.0:
        return ERR_INVALID_DATA
    _top_speed_kmh = float(top)
    _total_distance_m = float(dist)
    _best_drift_s = float(drift)
    return OK
