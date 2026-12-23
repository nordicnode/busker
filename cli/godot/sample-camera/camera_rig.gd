extends Camera2D
## Camera-follow rig. PROTOTYPE — NOT SHIPPED.
## Manual follow math (Godot also has built-in smoothing,
## limits and drag margins; this spells the math out so it is
## testable): exponential smoothing toward a deadzone goal,
## horizontal lookahead from target velocity, centre clamped
## so the view stays inside world_limits, trauma-based shake
## on `offset` (follow position stays clean), clamped zoom.
## Refusals change nothing: null target, non-positive or
## non-finite trauma/zoom -> ERR_INVALID_PARAMETER; snap with
## no target -> ERR_UNAVAILABLE.

signal shake_finished

const DEADZONE := Vector2(64.0, 48.0)
const SMOOTH_RATE := 5.0  # 1/s; weight = 1 - exp(-rate * delta)
const LOOKAHEAD_TIME := 0.35
const MAX_LOOKAHEAD := 160.0
const MAX_SHAKE := 24.0
const TRAUMA_DECAY := 1.6  # trauma per second
const MIN_ZOOM := 0.5
const MAX_ZOOM := 2.0

@export var world_limits := Rect2(0, 0, 3456, 648)

var target: Node2D = null
var smoothing_enabled: bool = true
var trauma: float = 0.0
var zoom_level: float = 1.0
var view_size := Vector2(1152, 648)

var _shake_time: float = 0.0


func _ready() -> void:
	# Use configured viewport, not headless window size.
	view_size = Vector2(
		float(ProjectSettings.get_setting(
			"display/window/size/viewport_width", 1152)),
		float(ProjectSettings.get_setting(
			"display/window/size/viewport_height", 648)))
	enabled = true


func set_target(node: Node2D) -> int:
	if node == null:
		return ERR_INVALID_PARAMETER
	target = node
	return OK


func desired_position() -> Vector2:
	# Target position plus capped horizontal lookahead.
	# Vertical lookahead is deliberately zero: no jump bobbing.
	var lookahead: float = 0.0
	if target is CharacterBody2D:
		lookahead = clampf(target.velocity.x * LOOKAHEAD_TIME,
			-MAX_LOOKAHEAD, MAX_LOOKAHEAD)
	return target.global_position + Vector2(lookahead, 0.0)


func snap_to_target() -> int:
	if target == null:
		return ERR_UNAVAILABLE
	position = _clamp_centre(desired_position())
	return OK


func add_trauma(amount: float) -> int:
	if not is_finite(amount) or amount <= 0.0:
		return ERR_INVALID_PARAMETER
	trauma = clampf(trauma + amount, 0.0, 1.0)
	return OK


func set_zoom_level(level: float) -> int:
	if not is_finite(level) or level <= 0.0:
		return ERR_INVALID_PARAMETER
	zoom_level = clampf(level, MIN_ZOOM, MAX_ZOOM)
	zoom = Vector2.ONE * zoom_level
	position = _clamp_centre(position)
	return OK


func update_camera(delta: float) -> void:
	if target == null or not is_finite(delta) or delta <= 0.0:
		return
	var goal: Vector2 = _deadzone_goal(desired_position())
	if smoothing_enabled:
		var weight: float = 1.0 - exp(-SMOOTH_RATE * delta)
		position = position.lerp(goal, weight)
	else:
		position = goal
	position = _clamp_centre(position)
	_update_shake(delta)


func _deadzone_goal(desired: Vector2) -> Vector2:
	# Per axis: stay put while the desired point is inside the
	# deadzone, otherwise aim at its nearest deadzone edge.
	var goal: Vector2 = position
	var dx: float = desired.x - position.x
	if dx > DEADZONE.x:
		goal.x = desired.x - DEADZONE.x
	elif dx < -DEADZONE.x:
		goal.x = desired.x + DEADZONE.x
	var dy: float = desired.y - position.y
	if dy > DEADZONE.y:
		goal.y = desired.y - DEADZONE.y
	elif dy < -DEADZONE.y:
		goal.y = desired.y + DEADZONE.y
	return goal


func _clamp_centre(centre: Vector2) -> Vector2:
	# Keep the whole view inside world_limits. If the world is
	# smaller than the view on an axis, centre on the world.
	var half: Vector2 = view_size / (2.0 * zoom_level)
	var lo: Vector2 = world_limits.position + half
	var hi: Vector2 = world_limits.position + world_limits.size - half
	var out: Vector2 = centre
	out.x = world_limits.get_center().x if lo.x > hi.x \
		else clampf(centre.x, lo.x, hi.x)
	out.y = world_limits.get_center().y if lo.y > hi.y \
		else clampf(centre.y, lo.y, hi.y)
	return out


func _update_shake(delta: float) -> void:
	if trauma <= 0.0:
		offset = Vector2.ZERO
		return
	_shake_time += delta
	trauma = maxf(trauma - TRAUMA_DECAY * delta, 0.0)
	var strength: float = MAX_SHAKE * trauma * trauma
	offset = Vector2(sin(_shake_time * 127.1),
		cos(_shake_time * 311.7)) * strength
	if trauma == 0.0:
		offset = Vector2.ZERO
		shake_finished.emit()


func _process(delta: float) -> void:
	update_camera(delta)
