extends Node
## Minimal guarded finite state machine. PROTOTYPE — NOT SHIPPED.
##
## States and allowed transitions are data, not code paths:
##   idle -> walk, jump
##   walk -> idle, run, jump
##   run  -> idle, walk, jump
##   jump -> idle, walk, run   (landing)
## change_state() refuses unknown states and disallowed
## transitions, changing nothing. Re-entering the current state
## is a no-op OK with no signal. time_in_state resets on change.

signal state_changed(from_state: String, to_state: String)

const TRANSITIONS := {
	"idle": ["walk", "jump"],
	"walk": ["idle", "run", "jump"],
	"run": ["idle", "walk", "jump"],
	"jump": ["idle", "walk", "run"],
}

var current_state: String = "idle"
var previous_state: String = ""
var time_in_state: float = 0.0
var history: Array[String] = ["idle"]


func _process(delta: float) -> void:
	time_in_state += delta


func states() -> Array:
	return TRANSITIONS.keys()


func can_transition(to_state: String) -> bool:
	if to_state == current_state:
		return true
	return TRANSITIONS.get(current_state, []).has(to_state)


func change_state(to_state: String) -> Error:
	if not TRANSITIONS.has(to_state):
		return ERR_INVALID_PARAMETER
	if to_state == current_state:
		return OK
	if not can_transition(to_state):
		return ERR_UNAVAILABLE
	previous_state = current_state
	current_state = to_state
	time_in_state = 0.0
	history.append(to_state)
	state_changed.emit(previous_state, current_state)
	return OK
