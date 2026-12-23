extends CharacterBody2D
## Player aligned with the package fixture: gravity, ui_left/ui_right
## movement, Space-bound `jump`. Each jump increments Game.score and
## saves, so the save round-trip is visible across restarts.
## PROTOTYPE — NOT SHIPPED.

var speed := 100
var jump_velocity := -400


func _ready() -> void:
	if Game.load_game() == OK:
		global_position = Game.player_position


func _physics_process(delta: float) -> void:
	if not is_on_floor():
		velocity.y += get_gravity().y * delta
	var direction := Input.get_axis("ui_left", "ui_right")
	velocity.x = direction * speed
	if Input.is_action_just_pressed("jump") and is_on_floor():
		velocity.y = jump_velocity
		Game.score += 1
		save_progress()
	move_and_slide()


func save_progress() -> Error:
	Game.player_position = global_position
	return Game.save_game()
