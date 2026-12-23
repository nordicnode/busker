extends Node2D
## Demo: 1 idle, 2 walk, 3 run, Space jump (lands to idle).
## Square speed follows the state; refused transitions are shown.
## PROTOTYPE — NOT SHIPPED.

const SPEEDS := {"idle": 0.0, "walk": 120.0, "run": 320.0, "jump": 160.0}
const JUMP_SECONDS := 0.6

var _jump_left: float = 0.0

@onready var machine: Node = $StateMachine
@onready var square: Polygon2D = $Square
@onready var status: Label = $Status


func _ready() -> void:
	machine.state_changed.connect(_on_state_changed)
	_refresh("ready")


func _process(delta: float) -> void:
	square.position.x = wrapf(
		square.position.x + SPEEDS[machine.current_state] * delta,
		0.0, 1152.0)
	if machine.current_state == "jump":
		_jump_left -= delta
		square.position.y = 300.0 - 120.0 * sin(
			PI * clampf(1.0 - _jump_left / JUMP_SECONDS, 0.0, 1.0))
		if _jump_left <= 0.0:
			square.position.y = 300.0
			machine.change_state("idle")


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("jump"):
		_try("jump")
	elif event is InputEventKey and event.pressed and not event.echo:
		match event.physical_keycode:
			KEY_1:
				_try("idle")
			KEY_2:
				_try("walk")
			KEY_3:
				_try("run")


func _try(to_state: String) -> void:
	var err: Error = machine.change_state(to_state)
	if err == OK and to_state == "jump":
		_jump_left = JUMP_SECONDS
	_refresh("-> %s : %s" % [to_state, error_string(err)])


func _on_state_changed(_from_state: String, _to_state: String) -> void:
	_refresh("changed")


func _refresh(note: String) -> void:
	status.text = "state=%s prev=%s history=%s (%s)  1 idle 2 walk 3 run Space jump" % [
		machine.current_state, machine.previous_state,
		">".join(machine.history), note]
