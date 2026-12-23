extends Node2D
## Vehicle demo — PROTOTYPE, NOT SHIPPED.
## Arrows/WASD drive (up throttle, down brake/reverse,
## left/right steer), Space is the handbrake (InputMap
## `handbrake` = physical Space 32, deadzone 0.5) —
## hold it while turning at speed to drift. The tan
## strip on the right is gravel, the pale patch at the
## bottom is ice; grip changes under the car. Stop in
## the green pit box and press F to refuel. R resets.
## Records persist to user://vehicle.cfg.

const Vehicle := preload("res://vehicle.gd")
const SAVE_PATH := "user://vehicle.cfg"
const ARENA := Rect2(32, 110, 1088, 460)
const GRAVEL := Rect2(880, 110, 240, 460)
const ICE := Rect2(320, 470, 360, 100)
const PIT := Rect2(48, 470, 150, 84)
const CONES: Array[Vector2] = [
    Vector2(300, 220), Vector2(520, 220),
    Vector2(740, 220), Vector2(300, 400),
    Vector2(520, 400), Vector2(740, 400)]

var car := Vehicle.new()
var message := "Drive. Space + turn at speed = drift."
var skid_marks: Array[Vector2] = []

@onready var message_label: Label = $Message
@onready var status_label: Label = $Status


func _ready() -> void:
    car.load_records(SAVE_PATH)
    car.skid_started.connect(func() -> void:
        message = "Drifting!")
    car.skid_ended.connect(func(d: float) -> void:
        message = "Drift held %.1f s." % d
        car.save_records(SAVE_PATH))
    car.fuel_empty.connect(func() -> void:
        message = "Out of fuel! Coast to the pit, F.")


func _input_value(codes: Array) -> float:
    for code in codes:
        if Input.is_physical_key_pressed(code):
            return 1.0
    return 0.0


func _process(delta: float) -> void:
    if Input.is_physical_key_pressed(KEY_R):
        car.reset()
        skid_marks.clear()
        message = "Reset."
    var p := car.position()
    var zone := "road"
    if GRAVEL.has_point(p):
        zone = "gravel"
    elif ICE.has_point(p):
        zone = "ice"
    car.set_surface(zone)
    if Input.is_physical_key_pressed(KEY_F) \
            and PIT.has_point(p) \
            and car.speed_kmh() < 5.0:
        car.refuel(100.0)
        message = "Refuelled."
    var throttle := _input_value([KEY_UP, KEY_W]) \
        - _input_value([KEY_DOWN, KEY_S])
    var steer := _input_value([KEY_RIGHT, KEY_D]) \
        - _input_value([KEY_LEFT, KEY_A])
    car.advance(delta, throttle, steer,
        Input.is_action_pressed("handbrake"))
    p = car.position()
    var clamped := Vector2(
        clampf(p.x, ARENA.position.x + 20.0,
            ARENA.end.x - 20.0),
        clampf(p.y, ARENA.position.y + 20.0,
            ARENA.end.y - 20.0))
    if clamped != p:
        car.place(clamped, car.heading_degrees())
        message = "Wall. Momentum gone."
    if car.is_skidding():
        skid_marks.append(car.position())
        if skid_marks.size() > 600:
            skid_marks.pop_front()
    message_label.text = message
    status_label.text = "%d km/h  gear %s  %d rpm" \
        % [int(round(car.speed_kmh())), car.gear(),
            int(round(car.rpm()))] \
        + "  fuel %d  %s  trip %.0f m" \
        % [int(round(car.fuel())), car.surface(),
            car.odometer_m()] \
        + "  top %.0f km/h  best drift %.1f s" \
        % [car.top_speed_kmh(), car.best_drift_s()]
    queue_redraw()


func _draw() -> void:
    draw_rect(ARENA, Color(0.16, 0.17, 0.2), true)
    draw_rect(GRAVEL, Color(0.45, 0.38, 0.26), true)
    draw_rect(ICE, Color(0.65, 0.8, 0.9), true)
    draw_rect(PIT, Color(0.15, 0.4, 0.2), true)
    draw_rect(ARENA, Color(0.8, 0.8, 0.85), false, 3.0)
    for cone in CONES:
        draw_circle(cone, 9.0, Color(0.95, 0.5, 0.1))
    for mark in skid_marks:
        draw_circle(mark, 4.0, Color(0.05, 0.05, 0.06, 0.7))
    # Car body, nose toward heading.
    draw_set_transform(car.position(),
        deg_to_rad(car.heading_degrees()), Vector2.ONE)
    draw_rect(Rect2(-26, -13, 52, 26),
        Color(0.85, 0.25, 0.2), true)
    draw_rect(Rect2(-6, -10, 18, 20),
        Color(0.2, 0.25, 0.35), true)
    draw_rect(Rect2(20, -13, 6, 26),
        Color(0.95, 0.85, 0.4), true)
    for wheel in [Vector2(16, -15), Vector2(16, 15),
            Vector2(-16, -15), Vector2(-16, 15)]:
        draw_rect(Rect2(wheel - Vector2(7, 4), Vector2(14, 8)),
            Color(0.05, 0.05, 0.05), true)
    draw_set_transform(Vector2.ZERO, 0.0, Vector2.ONE)
