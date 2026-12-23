extends Node2D
## Leaderboard demo — PROTOTYPE, NOT SHIPPED.
## Arrows walk, Space jumps (+5), C collects a coin (+25),
## W wins a round (+100). Enter submits the run score as
## YOU and starts a fresh run; L (show_leaderboard)
## toggles the panel; R resets board and run to the seed
## entries. The board persists to user://leaderboard.cfg;
## a missing save is seeded with five sample scores. This
## is a local board only — nothing leaves the machine.

const Leaderboard := preload("res://leaderboard.gd")
const SAVE_PATH := "user://leaderboard.cfg"
const PLAYER_NAME := "YOU"
const SEED := [["Ada", 500], ["Grace", 420], ["Lin", 350],
    ["Sam", 200], ["Jo", 100]]
const WALK_SPEED := 260.0
const GRAVITY := 1400.0
const JUMP_VELOCITY := -560.0
const FLOOR_Y := 472.0

var board := Leaderboard.new()
var run_score := 0
var panel_open := true
var message := ""
var _velocity_y := 0.0

@onready var player: ColorRect = $Player
@onready var message_label: Label = $Message
@onready var panel: Label = $Panel
@onready var status: Label = $Status


func _ready() -> void:
    if board.load_from(SAVE_PATH) == ERR_FILE_NOT_FOUND:
        _seed()
        board.save_to(SAVE_PATH)
    board.state_changed.connect(func() -> void:
        board.save_to(SAVE_PATH)
        _refresh())
    _refresh()


func _seed() -> void:
    board.clear()
    for pair in SEED:
        board.submit(pair[0], int(pair[1]))


func _refresh() -> void:
    panel.visible = panel_open
    if panel_open:
        var lines: Array[String] = []
        var rows := board.entries()
        if rows.is_empty():
            lines.append("(no scores yet)")
        for i in rows.size():
            lines.append("%2d. %-16s %d" % [i + 1,
                rows[i]["name"], int(rows[i]["score"])])
        panel.text = "\n".join(lines)
    message_label.text = message
    status.text = board.summary() \
        + "  run %d" % run_score \
        + "\nArrows walk  Space jump +5  C coin +25" \
        + "  W win +100  Enter submit  L panel  R reset"


func _process(delta: float) -> void:
    var direction := 0.0
    if Input.is_physical_key_pressed(KEY_LEFT):
        direction -= 1.0
    if Input.is_physical_key_pressed(KEY_RIGHT):
        direction += 1.0
    if direction != 0.0:
        player.position.x = clampf(
            player.position.x
                + direction * WALK_SPEED * delta,
            0.0, 1104.0)
    _velocity_y += GRAVITY * delta
    player.position.y = minf(
        player.position.y + _velocity_y * delta, FLOOR_Y)
    if player.position.y >= FLOOR_Y:
        _velocity_y = 0.0


func _unhandled_input(event: InputEvent) -> void:
    if event.is_action_pressed("show_leaderboard"):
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
                run_score += 5
                _refresh()
        KEY_C:
            run_score += 25
            _refresh()
        KEY_W:
            run_score += 100
            _refresh()
        KEY_ENTER, KEY_KP_ENTER:
            var result := board.submit(
                PLAYER_NAME, run_score)
            if bool(result["qualified"]):
                message = "Submitted %d — rank %d" % [
                    run_score, int(result["rank"])]
            else:
                message = "%d did not make the board" \
                    % run_score
            run_score = 0
            _refresh()
        KEY_R:
            run_score = 0
            message = ""
            player.position = Vector2(100.0, FLOOR_Y)
            _seed()
            board.save_to(SAVE_PATH)
            _refresh()
