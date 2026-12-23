extends Node2D
## Stealth demo — PROTOTYPE, NOT SHIPPED.
## Arrows/WASD move, C (crouch) toggles crouch (slow,
## silent, harder to see), Shift sprints (fast, loud),
## walking makes noise within 90 px, sprinting 220 px.
## Dark rectangles are shadow (light 0.2); walls block
## line of sight. Reach the green exit unseen for a
## ghost clear. R resets. Records persist to
## user://stealth.cfg.

const Stealth := preload("res://stealth.gd")
const SAVE_PATH := "user://stealth.cfg"
const ARENA := Rect2(32, 110, 1088, 460)
const EXIT := Rect2(1020, 300, 72, 84)
const WALLS: Array[Rect2] = [
    Rect2(360, 110, 28, 220),
    Rect2(640, 330, 28, 240),
    Rect2(820, 110, 28, 200)]
const SHADOWS: Array[Rect2] = [
    Rect2(420, 400, 190, 170),
    Rect2(700, 110, 110, 150)]
const SPEED_WALK := 170.0
const SPEED_CROUCH := 95.0
const SPEED_SPRINT := 260.0
const NOISE_WALK := 90.0
const NOISE_SPRINT := 220.0
const NOISE_EVERY := 0.5

var guard := Stealth.new()
var player_pos := Vector2(90, 342)
var crouched := false
var message := "Reach the exit. Stay out of the cone."
var _noise_left := 0.0
var _finished := false

@onready var message_label: Label = $Message
@onready var status_label: Label = $Status


func _ready() -> void:
    guard.load_records(SAVE_PATH)
    guard.spotted.connect(func() -> void:
        message = "SPOTTED! Break line of sight!")
    guard.lost_player.connect(func() -> void:
        message = "Lost you — searching...")
    guard.heard_noise.connect(
        func(_p: Vector2) -> void:
            message = "The guard heard something.")
    guard.caught.connect(_on_caught)
    guard.state_changed.connect(
        func(_s: String) -> void: queue_redraw())


func _on_caught() -> void:
    message = "CAUGHT! Resetting..."
    guard.save_records(SAVE_PATH)
    _reset_run()


func _reset_run() -> void:
    player_pos = Vector2(90, 342)
    crouched = false
    _finished = false
    guard.reset()
    queue_redraw()


func _unhandled_input(event: InputEvent) -> void:
    if event.is_action_pressed("crouch"):
        crouched = not crouched
        queue_redraw()
    elif event is InputEventKey and event.pressed \
            and not event.echo \
            and event.physical_keycode == KEY_R:
        message = "Reset."
        _reset_run()


func _process(delta: float) -> void:
    var dir := Input.get_vector(
        "ui_left", "ui_right", "ui_up", "ui_down")
    if dir == Vector2.ZERO:
        dir = Vector2(
            float(Input.is_physical_key_pressed(KEY_D))
                - float(Input.is_physical_key_pressed(
                    KEY_A)),
            float(Input.is_physical_key_pressed(KEY_S))
                - float(Input.is_physical_key_pressed(
                    KEY_W))).normalized()
    var sprinting := Input.is_physical_key_pressed(
        KEY_SHIFT) and not crouched
    var speed := SPEED_WALK
    if crouched:
        speed = SPEED_CROUCH
    elif sprinting:
        speed = SPEED_SPRINT
    if dir != Vector2.ZERO:
        var next := player_pos + dir * speed * delta
        next.x = clampf(next.x, ARENA.position.x + 14.0,
            ARENA.position.x + ARENA.size.x - 14.0)
        next.y = clampf(next.y, ARENA.position.y + 14.0,
            ARENA.position.y + ARENA.size.y - 14.0)
        if not _inside_wall(next):
            player_pos = next
        if not crouched:
            _noise_left -= delta
            if _noise_left <= 0.0:
                _noise_left = NOISE_EVERY
                guard.report_noise(player_pos,
                    NOISE_SPRINT if sprinting
                    else NOISE_WALK)
    guard.advance(delta, player_pos,
        _line_of_sight(guard.guard_position(),
            player_pos),
        crouched, _light_at(player_pos))
    if not _finished and EXIT.has_point(player_pos):
        _finished = true
        var result := guard.finish_run()
        guard.save_records(SAVE_PATH)
        message = "GHOST CLEAR — never spotted!" \
            if result["ghost"] else \
            "Escaped, but you were spotted."
        _reset_run()
    message_label.text = message
    status_label.text = \
        "guard %s  awareness %d%%  %s  spotted %d  " \
        % [guard.state(), int(guard.awareness()),
            "crouched" if crouched else "standing",
            guard.times_spotted()] \
        + "caught %d  ghost clears %d" \
        % [guard.times_caught(), guard.ghost_clears()]
    queue_redraw()


func _inside_wall(p: Vector2) -> bool:
    for wall in WALLS:
        if wall.grow(12.0).has_point(p):
            return true
    return false


func _light_at(p: Vector2) -> float:
    for shadow in SHADOWS:
        if shadow.has_point(p):
            return 0.2
    return 1.0


func _line_of_sight(a: Vector2, b: Vector2) -> bool:
    for wall in WALLS:
        if _segment_hits_rect(a, b, wall):
            return false
    return true


func _segment_hits_rect(a: Vector2, b: Vector2,
        rect: Rect2) -> bool:
    if rect.has_point(a) or rect.has_point(b):
        return true
    var corners: Array[Vector2] = [
        rect.position,
        rect.position + Vector2(rect.size.x, 0),
        rect.position + rect.size,
        rect.position + Vector2(0, rect.size.y)]
    for i in 4:
        if Geometry2D.segment_intersects_segment(
                a, b, corners[i],
                corners[(i + 1) % 4]) != null:
            return true
    return false


func _draw() -> void:
    draw_rect(ARENA, Color(0.13, 0.15, 0.2))
    for shadow in SHADOWS:
        draw_rect(shadow, Color(0.05, 0.06, 0.1))
    draw_rect(EXIT, Color(0.16, 0.45, 0.25))
    for wall in WALLS:
        draw_rect(wall, Color(0.45, 0.42, 0.4))
    var gp := guard.guard_position()
    var facing := deg_to_rad(guard.facing_deg())
    var cone := PackedVector2Array([gp])
    for i in 13:
        var ang := facing + deg_to_rad(
            -40.0 + 80.0 * float(i) / 12.0)
        cone.append(gp + Vector2(cos(ang), sin(ang))
            * Stealth.VIEW_RANGE)
    var cone_color := Color(1, 0.85, 0.3, 0.16)
    if guard.state() == "alert":
        cone_color = Color(1, 0.25, 0.2, 0.25)
    elif guard.state() == "suspicious" \
            or guard.state() == "search":
        cone_color = Color(1, 0.6, 0.2, 0.2)
    draw_colored_polygon(cone, cone_color)
    draw_circle(gp, 16.0, Color(0.85, 0.3, 0.25))
    draw_circle(player_pos, 12.0 if crouched else 14.0,
        Color(0.35, 0.75, 0.95))
    var bar := Rect2(gp.x - 30.0, gp.y - 34.0, 60.0, 7.0)
    draw_rect(bar, Color(0.2, 0.2, 0.2))
    draw_rect(Rect2(bar.position,
        Vector2(bar.size.x * guard.awareness() / 100.0,
            bar.size.y)), Color(1, 0.8, 0.25))
