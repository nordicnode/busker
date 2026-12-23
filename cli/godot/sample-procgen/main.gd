extends Node2D
## Procedural level demo — PROTOTYPE, NOT SHIPPED.
## G (regenerate) generates the next seed, R returns
## to the default seed, +/- change the room target,
## arrows/WASD walk the player on floor tiles only.
## Reaching the exit counts a clear and generates
## the next seed. Generation parameters persist to
## user://procgen.cfg; the level is re-derived from
## them, never saved. Drawing is plain rects here;
## a real game would paint a tile map from the grid.

const ProcGen := preload("res://procgen.gd")
const SAVE_PATH := "user://procgen.cfg"
const ORIGIN := Vector2(32, 110)

var procgen = ProcGen.new()
var player = Vector2i.ZERO
var clears = 0
var message = "Arrows walk, G next seed, R default."

@onready var message_label: Label = $Message
@onready var status_label: Label = $Status


func _ready() -> void:
    procgen.load_settings(SAVE_PATH)
    player = procgen.spawn()
    _refresh()


func _save() -> void:
    procgen.save_settings(SAVE_PATH)


func _tile_size() -> float:
    return minf(1088.0 / procgen.width(),
        470.0 / procgen.height())


func _draw() -> void:
    var size = _tile_size()
    for y in procgen.height():
        for x in procgen.width():
            var rect = Rect2(
                ORIGIN + Vector2(x, y) * size,
                Vector2(size, size))
            draw_rect(rect,
                Color(0.16, 0.18, 0.24)
                if procgen.is_floor(x, y)
                else Color(0.35, 0.38, 0.48))
    for p in procgen.pickups():
        draw_circle(ORIGIN
            + (Vector2(p) + Vector2(0.5, 0.5)) * size,
            size * 0.22, Color(0.95, 0.8, 0.3))
    for e in procgen.enemies():
        draw_circle(ORIGIN
            + (Vector2(e) + Vector2(0.5, 0.5)) * size,
            size * 0.3, Color(0.85, 0.3, 0.3))
    draw_rect(Rect2(ORIGIN
        + Vector2(procgen.exit_tile()) * size,
        Vector2(size, size)), Color(0.3, 0.85, 0.45))
    draw_circle(ORIGIN
        + (Vector2(player) + Vector2(0.5, 0.5)) * size,
        size * 0.34, Color(0.95, 0.95, 0.95))


func _refresh() -> void:
    message_label.text = message
    var s = procgen.stats()
    status_label.text = "seed %d  %dx%d  rooms %d/%d" \
        % [s["seed"], s["width"], s["height"],
            s["rooms_placed"], s["room_target"]] \
        + "  floor %d  pickups %d  enemies %d" \
        % [s["floor_count"], s["pickups"], s["enemies"]] \
        + "  clears %d" % clears
    queue_redraw()


func _new_level(result: Dictionary, what: String) -> void:
    if bool(result["ok"]):
        player = procgen.spawn()
        message = what
        _save()
    else:
        message = "Refused; level unchanged."
    _refresh()


func _step(step: Vector2i) -> void:
    var target = player + step
    if not procgen.is_floor(target.x, target.y):
        message = "Wall."
        _refresh()
        return
    player = target
    if player == procgen.exit_tile():
        clears += 1
        _new_level(procgen.regenerate_next(),
            "Exit reached; next seed.")
        return
    message = "Arrows walk, G next seed, R default."
    _refresh()


func _unhandled_input(event: InputEvent) -> void:
    if event.is_action_pressed("regenerate"):
        _new_level(procgen.regenerate_next(),
            "Seed %d." % (procgen.current_seed() + 1))
        return
    if not (event is InputEventKey) or not event.pressed \
            or event.echo:
        return
    match event.physical_keycode:
        KEY_LEFT, KEY_A:
            _step(Vector2i(-1, 0))
        KEY_RIGHT, KEY_D:
            _step(Vector2i(1, 0))
        KEY_UP, KEY_W:
            _step(Vector2i(0, -1))
        KEY_DOWN, KEY_S:
            _step(Vector2i(0, 1))
        KEY_R:
            _new_level(procgen.generate(
                ProcGen.DEFAULT_SEED, procgen.width(),
                procgen.height(), procgen.room_target()),
                "Default seed.")
        KEY_EQUAL, KEY_KP_ADD:
            _new_level(procgen.generate(
                procgen.current_seed(), procgen.width(),
                procgen.height(),
                procgen.room_target() + 1),
                "More rooms.")
        KEY_MINUS, KEY_KP_SUBTRACT:
            _new_level(procgen.generate(
                procgen.current_seed(), procgen.width(),
                procgen.height(),
                procgen.room_target() - 1),
                "Fewer rooms.")
