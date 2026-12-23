extends CharacterBody2D
## Coyote time + jump buffering, aligned with the package coyote
## task diff: 0.10 s windows, timers consumed on jump.
## PROTOTYPE — NOT SHIPPED.

var speed := 100
var jump_velocity := -400
var coyote_time := 0.10
var jump_buffer_time := 0.10
var coyote_timer := 0.0
var jump_buffer_timer := 0.0


func _physics_process(delta: float) -> void:
	if not is_on_floor():
		velocity.y += get_gravity().y * delta
	var direction := Input.get_axis("ui_left", "ui_right")
	velocity.x = direction * speed
	if is_on_floor():
		coyote_timer = coyote_time
	else:
		coyote_timer = maxf(coyote_timer - delta, 0.0)
	if Input.is_action_just_pressed("jump"):
		jump_buffer_timer = jump_buffer_time
	else:
		jump_buffer_timer = maxf(jump_buffer_timer - delta, 0.0)
	if jump_buffer_timer > 0.0 and coyote_timer > 0.0:
		velocity.y = jump_velocity
		coyote_timer = 0.0
		jump_buffer_timer = 0.0
	move_and_slide()
