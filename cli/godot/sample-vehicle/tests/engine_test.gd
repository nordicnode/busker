extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on
## authoring VM; E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> \
##       --script res://tests/engine_test.gd
## Expect SAMPLE_VEHICLE_PASS, exit 0. Verbatim output.

var failures: Array[String] = []
var log: Array = []


func check(cond: bool, label: String) -> void:
    if not cond:
        failures.append(label)
        print("FAIL: ", label)


func drive(car: RefCounted, seconds: float,
        throttle: float = 1.0, steer: float = 0.0,
        handbrake: bool = false) -> void:
    for i in int(round(seconds / 0.1)):
        car.advance(0.1, throttle, steer, handbrake)


func _init() -> void:
    _run()


func _run() -> void:
    check(InputMap.has_action("handbrake"),
        "handbrake exists")
    var bound := false
    for event in InputMap.action_get_events("handbrake"):
        if event is InputEventKey \
                and event.physical_keycode == KEY_SPACE:
            bound = true
    check(bound, "handbrake bound to physical Space")

    var car = load("res://vehicle.gd").new()
    car.skid_started.connect(
        func() -> void: log.append("skid_started"))
    car.skid_ended.connect(
        func(_d: float) -> void: log.append("skid_ended"))
    car.fuel_empty.connect(
        func() -> void: log.append("fuel_empty"))
    check(car.position() == Vector2(576, 520)
        and car.heading_degrees() == -90.0
        and car.gear() == "N" and car.fuel() == 100.0,
        "starts parked facing north")
    drive(car, 1.0, 0.0, 1.0)
    check(car.heading_degrees() == -90.0,
        "steering parked does nothing")
    check(car.advance(-0.1, 1.0, 0.0, false)
        == ERR_INVALID_PARAMETER, "negative delta refused")
    check(car.advance(0.1, 1.5, 0.0, false)
        == ERR_INVALID_PARAMETER, "throttle refused")
    check(car.advance(0.1, 0.0, -2.0, false)
        == ERR_INVALID_PARAMETER, "steer refused")
    check(car.set_surface("mud") == ERR_INVALID_PARAMETER,
        "unknown surface refused")
    check(car.speed_px() == 0.0 and car.fuel() == 100.0,
        "refusals changed nothing")

    drive(car, 10.0)
    check(car.speed_px() > 360.0
        and car.speed_px() <= 420.0
        and car.gear() == "5"
        and car.top_speed_kmh() > 130.0,
        "full throttle reaches gear 5")
    check(car.position().y < 520.0, "drove north")
    drive(car, 0.5, -1.0)
    check(car.speed_px() < 250.0, "brake bites hard")
    drive(car, 3.0, -1.0)
    check(car.speed_px() < -100.0
        and car.speed_px() >= -140.0
        and car.gear() == "R", "reverse capped, gear R")

    # Handbrake drift, then settle.
    car.reset()
    drive(car, 3.0)
    drive(car, 1.0, 1.0, 1.0, true)
    check(car.is_skidding()
        and log.has("skid_started")
        and absf(car.lateral_speed()) > 20.0,
        "handbrake turn drifts")
    drive(car, 3.0, 0.0)
    check(not car.is_skidding()
        and log.has("skid_ended")
        and car.best_drift_s() > 0.3,
        "drift ends, best recorded")

    # Ice slides further than road.
    var lat := {}
    for name in ["road", "ice"]:
        var c = load("res://vehicle.gd").new()
        drive(c, 3.0)
        c.set_surface(name)
        drive(c, 0.8, 1.0, 1.0, true)
        lat[name] = absf(c.lateral_speed())
    check(lat["ice"] > lat["road"],
        "ice lateral slide beats road")

    # Fuel: empty once, refuel caps.
    car.reset()
    car._fuel = 0.5
    drive(car, 2.0)
    check(car.fuel() == 0.0
        and log.count("fuel_empty") == 1,
        "fuel empties, signal once")
    check(car.refuel(0.0) == ERR_INVALID_PARAMETER,
        "zero refuel refused")
    check(car.refuel(250.0) == OK and car.fuel() == 100.0,
        "refuel caps at capacity")

    # Records save/load round-trip, corrupt, missing.
    var path := "user://vehicle_engine_test.cfg"
    check(car.save_records(path) == OK, "records save")
    var other = load("res://vehicle.gd").new()
    check(other.load_records(path) == OK
        and other.top_speed_kmh() == car.top_speed_kmh()
        and other.best_drift_s() == car.best_drift_s(),
        "records load round-trip")
    var bad := ConfigFile.new()
    bad.set_value("records", "top_speed_kmh", 999.0)
    bad.set_value("records", "total_distance_m", 0.0)
    bad.set_value("records", "best_drift_s", 0.0)
    bad.save(path)
    check(other.load_records(path) == ERR_INVALID_DATA
        and other.top_speed_kmh() == car.top_speed_kmh(),
        "corrupt records refused untouched")
    check(other.load_records(
        "user://vehicle_missing_xyz.cfg")
        == ERR_FILE_NOT_FOUND, "missing records")

    # Demo scene: real Space press is the handbrake;
    # car starts parked, scene loads clean.
    var scene = load("res://main.tscn").instantiate()
    root.add_child(scene)
    await process_frame
    check(scene.car.gear() == "N", "demo starts parked")
    var press := InputEventKey.new()
    press.physical_keycode = KEY_SPACE
    press.pressed = true
    Input.parse_input_event(press)
    await process_frame
    await process_frame
    check(Input.is_action_pressed("handbrake"),
        "Space press engages handbrake action")

    if failures.is_empty():
        print("SAMPLE_VEHICLE_PASS")
        quit(0)
    else:
        print("SAMPLE_VEHICLE_FAIL: ",
            failures.size(), " failures")
        quit(1)
