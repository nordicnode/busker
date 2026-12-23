extends CharacterBody2D
## Patrolling enemy: walks between home_x +/- patrol_distance,
## pauses at each end, flips on walls, chases a target that
## comes within sight_range, and deals contact damage on a
## cooldown. PROTOTYPE — NOT SHIPPED.

signal turned(direction: int)
signal state_changed(state: String)
signal player_hit(damage: int)

const LOSE_SIGHT_FACTOR := 1.4
const SIGHT_HEIGHT := 80.0

@export var patrol_distance := 160.0
@export var speed := 80.0
@export var wait_time := 0.8
@export var sight_range := 220.0
@export var chase_speed := 130.0
@export var contact_damage := 20
@export var contact_cooldown := 1.0

var direction := 1
var state := "patrol"  # patrol | wait | chase
var home_x := 0.0
var target: Node2D = null

var _wait_left := 0.0
var _cooldown_left := 0.0


func _ready() -> void:
	home_x = global_position.x
	$Touch.body_entered.connect(_on_touch_body_entered)
	_update_facing()


## Reconfigure patrol bounds/speed/pause. Refusals change
## nothing: non-positive or non-finite distance/speed, or a
## negative/non-finite wait, return ERR_INVALID_PARAMETER.
func set_patrol(distance: float, new_speed: float,
		new_wait: float) -> Error:
	if not is_finite(distance) or distance <= 0.0 \
			or not is_finite(new_speed) or new_speed <= 0.0 \
			or not is_finite(new_wait) or new_wait < 0.0:
		return ERR_INVALID_PARAMETER
	patrol_distance = distance
	speed = new_speed
	wait_time = new_wait
	return OK


func set_target(node: Node2D) -> void:
	target = node


func clear_target() -> void:
	target = null
	if state == "chase":
		_set_state("patrol")


func patrol_left() -> float:
	return home_x - patrol_distance


func patrol_right() -> float:
	return home_x + patrol_distance


## Contact damage gate: returns the damage dealt (0 while the
## cooldown runs) and emits player_hit only on a real hit.
func try_contact() -> int:
	if _cooldown_left > 0.0:
		return 0
	_cooldown_left = contact_cooldown
	player_hit.emit(contact_damage)
	return contact_damage


func _physics_process(delta: float) -> void:
	if delta <= 0.0 or not is_finite(delta):
		return
	_cooldown_left = maxf(0.0, _cooldown_left - delta)
	if not is_on_floor():
		velocity.y += get_gravity().y * delta
	else:
		velocity.y = 0.0

	_update_state(delta)

	match state:
		"wait":
			velocity.x = 0.0
		"chase":
			velocity.x = direction * chase_speed
		_:
			velocity.x = direction * speed
	move_and_slide()

	if state == "patrol":
		if global_position.x <= patrol_left() and direction < 0:
			global_position.x = patrol_left()
			_turn(1)
		elif global_position.x >= patrol_right() and direction > 0:
			global_position.x = patrol_right()
			_turn(-1)
		elif is_on_wall():
			_turn(-direction)
	elif state == "chase" and is_on_wall():
		# Blocked while chasing: give up and resume patrol.
		_set_state("patrol")
		_turn(-direction, false)


func _update_state(delta: float) -> void:
	var sees := _sees_target()
	if state == "chase":
		if not _target_in_range(sight_range * LOSE_SIGHT_FACTOR):
			_set_state("patrol")
		else:
			_face_target()
		return
	if sees:
		_set_state("chase")
		_face_target()
		return
	if state == "wait":
		_wait_left -= delta
		if _wait_left <= 0.0:
			_set_state("patrol")


func _sees_target() -> bool:
	return _target_in_range(sight_range)


func _target_in_range(range_px: float) -> bool:
	if target == null or not is_instance_valid(target):
		return false
	var offset := target.global_position - global_position
	return absf(offset.x) <= range_px \
		and absf(offset.y) <= SIGHT_HEIGHT


func _face_target() -> void:
	if target == null:
		return
	var want := 1 if target.global_position.x \
		>= global_position.x else -1
	if want != direction:
		direction = want
		_update_facing()
		turned.emit(direction)


func _turn(new_direction: int, pause := true) -> void:
	direction = new_direction
	_update_facing()
	turned.emit(direction)
	if pause and wait_time > 0.0:
		_wait_left = wait_time
		_set_state("wait")


func _set_state(new_state: String) -> void:
	if state == new_state:
		return
	state = new_state
	state_changed.emit(state)


func _update_facing() -> void:
	# Eye sits on the facing side; body polygon is symmetric.
	$Eye.position.x = 8.0 * direction


func _on_touch_body_entered(body: Node2D) -> void:
	if body.is_in_group("player"):
		try_contact()
