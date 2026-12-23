extends Node2D
## Achievements demo — PROTOTYPE, NOT SHIPPED.
## Arrows walk (a step every 40px), Space jumps, C collects
## a coin, W wins a round. A (show_achievements) toggles
## the panel, R resets. Unlocks toast one at a time from
## the queue; progress persists to user://achievements.cfg
## and loading never re-toasts old unlocks.

const Achievements := preload("res://achievements.gd")
const SAVE_PATH := "user://achievements.cfg"
const WALK_SPEED := 260.0
const GRAVITY := 1400.0
const JUMP_VELOCITY := -560.0
const FLOOR_Y := 472.0
const STEP_DISTANCE := 40.0
const TOAST_SECONDS := 3.0

var achievements := Achievements.new()
var panel_open := true
var _velocity_y := 0.0
var _walked := 0.0
var _toast_time := 0.0

@onready var player: ColorRect = $Player
@onready var toast: Label = $Toast
@onready var panel: Label = $Panel
@onready var status: Label = $Status


func _ready() -> void:
    achievements.load_from(SAVE_PATH)
    achievements.state_changed.connect(func() -> void:
        achievements.save_to(SAVE_PATH)
        _refresh())
    _refresh()


func _refresh() -> void:
    panel.visible = panel_open
    if panel_open:
        var lines: Array[String] = []
        for id in achievements.ids():
            var p := achievements.progress(id)
            var mark := "[x]" if achievements.is_unlocked(id) \
                else "[ ]"
            lines.append("%s %s — %s (%d/%d)" % [mark,
                achievements.display_title(id),
                achievements.display_description(id),
                int(p["current"]), int(p["target"])])
        panel.text = "\n".join(lines)
    status.text = achievements.summary() \
        + "\nArrows walk  Space jump  C coin  W win" \
        + "  A panel  R reset"


func _process(delta: float) -> void:
    if _toast_time > 0.0:
        _toast_time -= delta
        if _toast_time <= 0.0:
            toast.text = ""
    if toast.text == "":
        var id := achievements.pop_toast()
        if id != "":
            toast.text = "Achievement unlocked: %s (+%d)" % [
                achievements.display_title(id),
                int(achievements.definition(id)["points"])]
            _toast_time = TOAST_SECONDS
    var direction := 0.0
    if Input.is_physical_key_pressed(KEY_LEFT):
        direction -= 1.0
    if Input.is_physical_key_pressed(KEY_RIGHT):
        direction += 1.0
    if direction != 0.0:
        var moved := direction * WALK_SPEED * delta
        player.position.x = clampf(
            player.position.x + moved, 0.0, 1104.0)
        _walked += absf(moved)
        while _walked >= STEP_DISTANCE:
            _walked -= STEP_DISTANCE
            achievements.record("steps")
    _velocity_y += GRAVITY * delta
    player.position.y = minf(
        player.position.y + _velocity_y * delta, FLOOR_Y)
    if player.position.y >= FLOOR_Y:
        _velocity_y = 0.0


func _unhandled_input(event: InputEvent) -> void:
    if event.is_action_pressed("show_achievements"):
        panel_open = not panel_open
        _refresh()
        return
    if not (event is InputEventKey and event.pressed
            and not event.echo):
        return
    match event.physical_keycode:
        KEY_SPACE:
            if player.position.y >= FLOOR_Y:
                _velocity_y = JUMP_VELOCITY
                achievements.record("jumps")
        KEY_C:
            achievements.record("coins")
        KEY_W:
            achievements.record("wins")
        KEY_R:
            _walked = 0.0
            toast.text = ""
            _toast_time = 0.0
            player.position = Vector2(100.0, FLOOR_Y)
            achievements.reset()
            achievements.save_to(SAVE_PATH)
            _refresh()
