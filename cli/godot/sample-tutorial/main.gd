extends Node2D
## Tutorial demo — PROTOTYPE, NOT SHIPPED.
## Arrows walk (moved after 120px), Space jumps, E collects
## the coin, Shift dashes, reaching the goal finishes.
## H hint (show_hint), K skip step, Esc skip all, R restart.
## Progress persists to user://tutorial.cfg; a finished or
## skipped tutorial stays done across runs until R.

const Tutorial := preload("res://tutorial.gd")
const SAVE_PATH := "user://tutorial.cfg"
const WALK_SPEED := 260.0
const DASH_SPEED := 720.0
const GRAVITY := 1400.0
const JUMP_VELOCITY := -560.0
const FLOOR_Y := 472.0
const MOVE_EVENT_DISTANCE := 120.0
const GOAL_X := 1000.0

var tutorial := Tutorial.new()
var _velocity_y := 0.0
var _dash_time := 0.0
var _facing := 1.0
var _walked := 0.0

@onready var player: ColorRect = $Player
@onready var coin: Label = $Coin
@onready var prompt_title: Label = $PromptTitle
@onready var prompt_body: Label = $PromptBody
@onready var prompt_hint: Label = $PromptHint
@onready var status: Label = $Status


func _ready() -> void:
    tutorial.load_from(SAVE_PATH)
    tutorial.state_changed.connect(func() -> void:
        tutorial.save_to(SAVE_PATH)
        _refresh())
    if tutorial.status() == "not_started":
        tutorial.start()
    _refresh()


func _refresh() -> void:
    if tutorial.is_active():
        prompt_title.text = "Tutorial %d/%d: %s" % [
            tutorial.current_index() + 1,
            tutorial.step_count(), tutorial.current_title()]
        prompt_body.text = tutorial.current_body()
        prompt_hint.text = tutorial.current_hint()
    elif tutorial.status() == "completed":
        prompt_title.text = "Tutorial complete"
        prompt_body.text = "Press R to run it again."
        prompt_hint.text = ""
    elif tutorial.status() == "skipped":
        prompt_title.text = "Tutorial skipped"
        prompt_body.text = "Press R to run it anyway."
        prompt_hint.text = ""
    else:
        prompt_title.text = "Tutorial"
        prompt_body.text = ""
        prompt_hint.text = ""
    coin.visible = tutorial.is_active() \
        and tutorial.current_index() <= 2
    status.text = tutorial.summary() \
        + "\nArrows walk  Space jump  E collect  Shift dash" \
        + "  H hint  K skip step  Esc skip all  R restart"


func _process(delta: float) -> void:
    tutorial.advance_time(delta)
    var direction := 0.0
    if Input.is_physical_key_pressed(KEY_LEFT):
        direction -= 1.0
    if Input.is_physical_key_pressed(KEY_RIGHT):
        direction += 1.0
    if direction != 0.0:
        _facing = direction
    var speed := WALK_SPEED
    if _dash_time > 0.0:
        _dash_time -= delta
        speed = DASH_SPEED
        direction = _facing
    if direction != 0.0:
        var moved := direction * speed * delta
        player.position.x = clampf(
            player.position.x + moved, 0.0, 1104.0)
        if _dash_time <= 0.0:
            _walked += absf(moved)
            if _walked >= MOVE_EVENT_DISTANCE:
                tutorial.notify("moved")
    _velocity_y += GRAVITY * delta
    player.position.y = minf(
        player.position.y + _velocity_y * delta, FLOOR_Y)
    if player.position.y >= FLOOR_Y:
        _velocity_y = 0.0
    if player.position.x >= GOAL_X:
        tutorial.notify("reached_goal")


func _unhandled_input(event: InputEvent) -> void:
    if event.is_action_pressed("show_hint"):
        tutorial.request_hint()
        return
    if not (event is InputEventKey and event.pressed
            and not event.echo):
        return
    match event.physical_keycode:
        KEY_SPACE:
            if player.position.y >= FLOOR_Y:
                _velocity_y = JUMP_VELOCITY
                tutorial.notify("jumped")
        KEY_E:
            coin.visible = false
            tutorial.notify("collected")
        KEY_SHIFT:
            _dash_time = 0.18
            tutorial.notify("dashed")
        KEY_K:
            tutorial.skip_step()
        KEY_ESCAPE:
            tutorial.skip_all()
        KEY_R:
            _walked = 0.0
            player.position = Vector2(100.0, FLOOR_Y)
            tutorial.restart()
